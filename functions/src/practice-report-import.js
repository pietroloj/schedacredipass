'use strict';

const admin = require('firebase-admin');
const {onCall, HttpsError} = require('firebase-functions/v2/https');
const {staff} = require('./operational-security');
const {nameKey, names, norm, owner, identityMatches, confirmedPracticeId} = require('./lead-reconciliation');

const {planReconciliation} = require('./report-reconciliation');

const options = {region: 'us-central1', timeoutSeconds: 120};
const allowedStates = new Set([
  'da_istruire', 'attesa_documenti', 'in_verifica', 'caricato_banca', 'valutazione_reddituale',
  'integrazione_banca', 'voucher_approvato', 'pre_stipula', 'rinunciata', 'sospesa',
]);
const clean = value => String(value ?? '').trim();
const cf = value => /^[A-Z]{6}[A-Z0-9]{10}$/.test(clean(value).toUpperCase()) ? clean(value).toUpperCase() : '';
const email = value => /^\S+@\S+\.\S+$/.test(clean(value)) ? clean(value).toLowerCase() : '';
const phone = value => clean(value).replace(/\D/g, '').replace(/^(?:0039|39)(?=\d{10}$)/, '');
const slug = value => clean(value).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/[^a-z0-9\s-]/g, '').replace(/\s+/g, '-').replace(/-+/g, '-');

function identity(person) {
  return {name: nameKey(person.name), cf: cf(person.cf), email: email(person.email), phone: phone(person.phone)};
}

function docsIdentity(practice) {
  const tokens = names(practice);
  for (const part of practice.id.split('_')) {
    if (nameKey(part)) tokens.push(nameKey(part));
  }
  return {
    names: [...new Set(tokens)],
    cf: [practice.cliente_cf, practice.cliente2_cf].map(cf).filter(Boolean),
    email: [practice.cliente_email, practice.cliente2_email, practice.email_cliente].map(email).filter(Boolean),
    phone: [practice.cliente_cell, practice.cliente2_cell, practice.cliente_telefono,
      practice.cliente2_telefono].map(phone).filter(value => value.length >= 8),
  };
}

function oneEdit(a, b) {
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 6) return false;
  if (a.length === b.length) return [...a].filter((letter, index) => letter !== b[index]).length <= 1;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  const index = [...short].findIndex((letter, position) => letter !== long[position]);
  return index < 0 || short.slice(index) === long.slice(index + 1);
}

function similarName(a, b) {
  if (!a || !b) return false;
  const x = a.split(' '), y = b.split(' ');
  return x.every(part => y.includes(part)) || y.every(part => x.includes(part))
    || x.some(part => part.length >= 4 && y.includes(part)) && oneEdit(a, b);
}

function classify(row, indexed, permittedOwners, profiles, reportNames) {
  const people = row.people.map(identity);
  const related = indexed.filter(({practice, details}) =>
    practice.report_origin?.key === row.key || people.some(person =>
      person.cf && details.cf.includes(person.cf)
      || person.email && details.email.includes(person.email)
      || person.phone.length >= 8 && details.phone.includes(person.phone)
      || details.names.some(displayName => similarName(person.name, displayName))));
  const certain = related.filter(({practice, details}) =>
    practice.report_origin?.key === row.key
    || people.length === details.names.length && people.every(person => person.name && details.names.includes(person.name))
    || people.length === 1 && people[0].cf && details.cf.includes(people[0].cf) && details.names.length === 1);
  if (related.length) {
    const exact = certain.length === 1 && permittedOwners.has(owner(certain[0].practice));
    return {state: exact ? 'present' : 'review',
      reason: exact ? 'Fascicolo già presente' : 'Possibile corrispondenza nel gestionale',
      candidates: (exact ? certain : related).filter(({practice}) => permittedOwners.has(owner(practice))).map(({practice}) => practice.id)};
  }
  if (row.reviewReason) return {state: 'review', reason: row.reviewReason};
  if (people.some(person => !person.name)) {
    return {state: 'review', reason: 'Verificare il nominativo completo di ogni richiedente'};
  }
  if (people.some(person => [person.name, person.cf, person.email, person.phone]
    .some((value, index) => value && reportNames.get(index + ':' + value) > 1))) {
    return {state: 'review', reason: 'Nominativo o recapito condiviso tra più righe del file'};
  }
  if (!allowedStates.has(row.state)) return {state: 'review', reason: 'Stato della pratica da verificare'};
  const assigned = profiles.filter(profile => profile.active && permittedOwners.has(profile.uid)
    && profile.labels.includes(norm(row.ownerName)));
  if (!assigned.length) return {state: 'review', reason: 'Referente da associare a un profilo autorizzato'};
  return {state: 'ready', reason: 'Inseribile', ownerUid: assigned.length === 1 ? assigned[0].uid : '',
    ownerCandidates: assigned.map(profile => profile.uid)};
}

function prepareRows(input) {
  if (!Array.isArray(input) || !input.length || input.length > 200) {
    throw new HttpsError('invalid-argument', 'Carica un elenco con un massimo di 200 pratiche.');
  }
  const keys = new Set();
  return input.map(row => {
    const key = clean(row?.key);
    const people = row?.people;
    if (!/^[a-z0-9_-]{1,120}$/.test(key) || keys.has(key) || !Array.isArray(people)
      || people.length < 1 || people.length > 2 || people.some(person => !clean(person?.name) || clean(person.name).length > 120)) {
      throw new HttpsError('invalid-argument', 'Elenco con riferimenti duplicati o nominativi non validi.');
    }
    keys.add(key);
    return {
      key, people: people.map(person => ({name: clean(person.name), cf: cf(person.cf),
        phone: phone(person.phone).slice(0, 15), email: email(person.email).slice(0, 254)})),
      state: clean(row.state).slice(0, 60), rawState: clean(row.rawState).slice(0, 100),
      ownerName: clean(row.ownerName).slice(0, 120), purpose: clean(row.purpose).slice(0, 120),
      reviewReason: clean(row.reviewReason).slice(0, 200),
      webLeads: (Array.isArray(row.webLeads) ? row.webLeads : []).slice(0, 20)
        .map(item => ({id:clean(item?.id), rawState:clean(item?.rawState).slice(0,30), ownerName:clean(item?.ownerName).slice(0,120), recall:clean(item?.recall).slice(0,19)}))
        .filter(item => /^\d{4,20}$/.test(item.id)),

    };
  });
}

function choices(rows, docs, profiles, permitted) {
  const indexed = docs.map(practice => ({practice, details: docsIdentity(practice)}));
  const counts = new Map();
  for (const row of rows) {
    const keys = new Set(row.people.flatMap(person => Object.values(identity(person))
      .map((value, index) => value ? index + ':' + value : '').filter(Boolean)));
    for (const key of keys) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return rows.map(row => ({key: row.key, ...classify(row, indexed, permitted, profiles, counts)}));
}

function practiceData(row, uid, timestamp) {
  const primary = row.people[0];
  const second = row.people[1];
  return {
    cliente_nome_completo: primary.name, cliente_cf: primary.cf, cliente_cell: primary.phone, cliente_email: primary.email,
    ...(second ? {cliente2_nome_completo: second.name, cliente2_cf: second.cf,
      cliente2_cell: second.phone, cliente2_email: second.email} : {}),
    consulente_uid: uid, workspace_uid: uid, finalita: row.purpose, stato_pratica: row.state,
    stato_pratica_aggiornato_il: timestamp,
    report_origin: {key: row.key, state: row.rawState, importedAt: timestamp},
    documentReminderAttivo: false,
  };
}

function planImport(rows, docs, leads, profiles, permitted) {
  const byId = new Map(docs.map(doc => [doc.id, doc]));
  const rowsByKey = new Map(rows.map(row => [row.key, row]));
  const results = choices(rows, docs, profiles, permitted);
  const review = (result, reason) => Object.assign(result, {state: 'review', reason});
  const claims = new Map();
  for (const result of results) {
    if (!['ready', 'present'].includes(result.state)) continue;
    const row = rowsByKey.get(result.key);
    const existing = result.state === 'present';
    const id = existing ? result.candidates[0] : row.people.map(person => slug(person.name)).join('_');
    if (!id || (!existing && byId.has(id))) {
      review(result, 'Verificare il fascicolo presente nel gestionale');
      continue;
    }
    const practice = existing ? byId.get(id) : practiceData(row, result.ownerUid, null);
    result.practiceId = id;
    const linked = leads.filter(lead => lead.practiceLink?.id === id || lead.id === practice.crm_lead_id);
    if (linked.length === 1 && confirmedPracticeId(linked[0]) === id && practice.crm_lead_id === linked[0].id) {
      Object.assign(result, {state: 'present', reason: 'Fascicolo e lead già collegati'});
      continue;
    }
    const candidates = leads.map(lead => ({lead, fields: identityMatches(lead, practice)}))
      .filter(candidate => candidate.fields.length);
    if (!candidates.length && !linked.length) {
      if (!existing && !result.ownerUid) {
        review(result, 'Più profili con lo stesso nome. Verificare il referente');
      } else if (!existing && row.people.some(person => !person.cf)) {
        review(result, 'Verificare il codice fiscale dei richiedenti o individuare un lead corrispondente');
      }
      continue;
    }
    const [match] = candidates;
    const lead = match?.lead;
    if (linked.length > 1 || (linked.length && lead?.id !== linked[0].id)
      || (practice.crm_lead_id && practice.crm_lead_id !== lead?.id)) {
      review(result, 'Collegamento precedente da verificare');
      continue;
    }
    const exact = match?.fields.includes('nome e cognome') && match.fields.length >= 2;
    if (candidates.length !== 1 || !exact
      || (lead.practiceLink?.id && lead.practiceLink.id !== id)
      || docs.some(doc => doc.id !== id && (doc.crm_lead_id === lead.id || identityMatches(lead, doc).length))) {
      review(result, 'Corrispondenza con il lead da verificare');
      continue;
    }
    if (!existing && !result.ownerUid) {
      if (!result.ownerCandidates.includes(lead.owner_uid)) {
        review(result, 'Più profili con lo stesso nome. Verificare il referente');
        continue;
      }
      result.ownerUid = lead.owner_uid;
    }
    result.leadId = lead.id;
    result.reason = existing ? 'Collega il lead al fascicolo esistente' : 'Crea e collega al lead';
    if (existing) result.state = 'linkable';
    const group = claims.get(lead.id) || [];
    group.push(result);
    claims.set(lead.id, group);
  }
  for (const group of claims.values()) {
    if (group.length > 1) group.forEach(result => review(result, 'Lo stesso lead compare in più righe del report'));
  }
  return results;
}

exports.importPracticeReport = onCall(options, async request => {
  const caller = await staff(request, 'crea_pratiche');
  const uid = request.auth.uid;
  if (caller.ruolo !== 'admin') {
    throw new HttpsError('permission-denied', 'Importazione riservata all’amministratore.');
  }
  const db = admin.firestore();
  if (request.data?.mode === 'mortgage-contracts') {
    const contracts = require('./mortgage-contracts');
    const [profiles, documents] = await Promise.all([
      db.collection('consulenti').get(), db.collection('pratiche_mutuo').get(),
    ]);
    const activeProfiles = profiles.docs.map(doc => {
      const p = doc.data();
      return {uid:doc.id,active:p.attivo !== false,labels:[p.nome_completo,
        [p.nome,p.cognome].filter(Boolean).join(' '),[p.cognome,p.nome].filter(Boolean).join(' ')].map(norm)};
    });
    let snapshot;
    try {
      snapshot = contracts.prepare(request.data, activeProfiles);
    } catch (error) {
      throw new HttpsError('invalid-argument', error.message);
    }
    const results = contracts.reconcile(snapshot, documents.docs.map(doc => ({...doc.data(), id:doc.id})))
      .map(({row,practice,issue}) => ({id:row.id,status:row.status,date:row.date,name:row.name,linked:Boolean(practice),issue:issue || ''}));
    if (request.data.apply === true) {
      const ref = db.collection(contracts.collection).doc(contracts.snapshotId);
      await db.runTransaction(async tx => {
        const previous = (await tx.get(ref)).data();
        if (previous && (previous.start !== snapshot.start || previous.end > snapshot.end)) {
          throw new HttpsError('failed-precondition', 'Il periodo pubblicato non può essere sostituito da un periodo più breve o diverso.');
        }
        tx.set(ref, {...snapshot, importedBy:uid,importedAt:admin.firestore.FieldValue.serverTimestamp()});
      });
    }
    return {results,applied:request.data.apply === true};
  }
  const reconcile = request.data?.mode === 'reconcile';
  const rows = prepareRows(request.data?.rows);
  const practices = db.collection('pratiche_mutuo');
  const leads = db.collection('crm_leads_2026');
  const profileSnap = await db.collection('consulenti').get();
  const profiles = profileSnap.docs.map(doc => {
    const p = doc.data();
    return {uid: doc.id, active: p.attivo !== false && ['consulente', 'responsabile', 'admin'].includes(p.ruolo),
      manager: p.responsabile_uid, labels: [p.nome_completo, `${p.nome || ''} ${p.cognome || ''}`,
        `${p.cognome || ''} ${p.nome || ''}`].map(norm).filter(Boolean)};
  });
  const selected = request.data?.selected;
  const direct = new Set(Array.isArray(caller.collaboratori_visibili) ? caller.collaboratori_visibili : []);
  const permitted = new Set(profiles.filter(p => p.active && (caller.ruolo === 'admin'
    || (caller.ruolo !== 'segreteria' && p.uid === uid)
    || (['segreteria','responsabile'].includes(caller.ruolo)
      && (direct.has(p.uid) || p.manager && (p.manager === uid || direct.has(p.manager)))))).map(p => p.uid));
  function evaluate(practiceSnapshot, leadSnapshot) {
    const docs = practiceSnapshot.docs.map(doc => ({...doc.data(), id: doc.id}));
    const leadDocs = leadSnapshot.docs.map(doc => ({...doc.data(), id: doc.id}));
    const plan = planImport(rows, docs, leadDocs, profiles, reconcile ? new Set([...permitted, '']) : permitted);
    if (!reconcile) return plan;
    const records = new Map(docs.map(doc => [doc.id, doc]));
    const inputs = new Map(rows.map(row => [row.key, row]));
    const byPractice = new Map();
    for (const result of plan) {
      if (result.practiceId) byPractice.set(result.practiceId, (byPractice.get(result.practiceId) || 0) + 1);
    }
    const now = new Date();
    return plan.map(result => byPractice.get(result.practiceId) > 1
      ? {...result, state:'review', reason:'Lo stesso fascicolo compare in più righe del report'}
      : planReconciliation(result, inputs.get(result.key), records.get(result.practiceId), leadDocs, profiles, allowedStates, now));

  }
  const publicResult = ({key,state,reason,actions}) => ({key,state,reason,...(actions ? {actions} : {})});
  if (selected === undefined) {
    const [practiceSnapshot, leadSnapshot] = await Promise.all([practices.get(), leads.get()]);
    const results = evaluate(practiceSnapshot, leadSnapshot);
    return {results: reconcile ? results.map(publicResult) : results};
  }
  if (!Array.isArray(selected) || !selected.length || selected.length > 20 || new Set(selected).size !== selected.length
    || selected.some(key => !rows.some(row => row.key === key))) {
    throw new HttpsError('invalid-argument', 'Seleziona fino a 20 pratiche da inserire.');
  }
  return db.runTransaction(async tx => {
    const [practiceSnapshot, leadSnapshot] = await Promise.all([tx.get(practices), tx.get(leads)]);
    const live = evaluate(practiceSnapshot, leadSnapshot);
    const leadsById = new Map(leadSnapshot.docs.map(doc => [doc.id, doc.data()]));
    const selectedRows = rows.filter(row => selected.includes(row.key));
    const shortlisted = new Map(live.map(item => [item.key, item]));
    const timestamp = admin.firestore.FieldValue.serverTimestamp();
    for (const row of selectedRows) {
      const result = shortlisted.get(row.key);
      if (reconcile ? result.state !== 'alignable' : !['ready', 'linkable'].includes(result.state)) continue;
      if (reconcile) {
        const practiceRef = practices.doc(result.practiceId);
        const practicePatch = {...result.practicePatch};
        const leadPatch = {...result.leadPatch};
        if (practicePatch.report_alignment) {
          practicePatch.report_alignment.updatedAt = timestamp;
        }
        if (result.link) {
          const lead = leadsById.get(result.leadId);
          practicePatch.crm_lead_id = lead.id;
          Object.assign(leadPatch, {
            practiceLink: {id: practiceRef.id, name: lead.name || '', email: lead.email || '', phone: lead.phone || ''},
            practiceReview:false, practiceConfirmedBy:uid, practiceConfirmedAt:timestamp,
          });
        }
        if (Object.keys(practicePatch).length) tx.update(practiceRef, practicePatch);
        if (Object.keys(leadPatch).length) tx.update(leads.doc(result.leadId), leadPatch);
        result.state = 'aligned';
        continue;
      }
      const practiceRef = practices.doc(result.practiceId);
      const creating = result.state === 'ready';
      const link = result.leadId ? {crm_lead_id: result.leadId} : {};
      if (creating) {
        tx.create(practiceRef, {...practiceData(row, result.ownerUid, timestamp), ...link});
      } else {
        tx.update(practiceRef, link);
      }
      if (result.leadId) {
        const lead = leadsById.get(result.leadId);
        tx.update(leads.doc(result.leadId), {
          practiceLink: {id: practiceRef.id, name: lead.name || '', email: lead.email || '', phone: lead.phone || ''},
          practiceReview: false,
          practiceConfirmedBy: uid,
          practiceConfirmedAt: timestamp,
        });
      }
      result.state = creating ? 'inserted' : 'linked';
      result.reason = creating
        ? (result.leadId ? 'Fascicolo creato e collegato' : 'Fascicolo creato senza lead corrispondente')
        : 'Lead collegato al fascicolo esistente';
    }
    return {results: reconcile ? live.map(publicResult) : live};
  });
});

exports.choices = choices;
exports.prepareRows = prepareRows;

exports.planImport = planImport;
