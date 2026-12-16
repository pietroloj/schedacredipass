'use strict';

const admin = require('firebase-admin');
const {onCall, HttpsError} = require('firebase-functions/v2/https');
const {staff, access} = require('./operational-security');
const {identityMatches, confirmedPracticeId, owner, norm} = require('./lead-reconciliation');

const options = {region: 'us-central1'};
const db = admin.firestore();
const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 300 && !id.includes('/');


function leadOwners(profile, uid) {
  const others = ['responsabile', 'segreteria'].includes(profile.ruolo)
    && Array.isArray(profile.collaboratori_visibili) ? profile.collaboratori_visibili : [];
  return new Set(profile.ruolo === 'segreteria' ? others.filter(id => id !== uid) : [uid, ...others]);
}

exports.findConsultationLead = onCall(options, async request => {
  const practiceId = request.data?.practiceId;
  if (practiceId !== undefined && !validId(practiceId)) {
    throw new HttpsError('invalid-argument', 'Fascicolo non valido.');
  }
  const profile = await staff(request);
  const permission = practiceId && profile.ruolo === 'segreteria' ? 'cambia_stato'
    : practiceId ? 'modifica_scheda_consulenza' : 'crea_pratiche';
  const practice = practiceId ? (await access(request, practiceId, permission)).data() : request.data;
  if (!practiceId) await staff(request, permission);
  const query = practiceId ? String(request.data?.query || '').trim().slice(0,160) : '';
  const tokens = norm(query).split(' ').filter(Boolean);
  if (query && (query.length < 3 || !tokens.length)) return {matches:[]};
  const uid = request.auth.uid;
  const collection = db.collection('crm_leads_2026');
  const snapshots = profile.ruolo === 'admin' ? [await collection.get()]
    : await Promise.all([...leadOwners(profile, uid)].map(id => collection.where('owner_uid', '==', id).get()));
  const scopedLeads = snapshots.flatMap(snapshot => snapshot.docs);
  const linkedLeadIds = practiceId ? scopedLeads
    .filter(doc => confirmedPracticeId(doc.data()) === practiceId
      || doc.id === practice.crm_lead_id && !doc.data().practiceReview && !doc.data().practiceLink?.id)
    .map(doc => doc.id) : [];
  if (request.data?.linkedOnly) return {linkedLeadId:linkedLeadIds.length === 1 ? linkedLeadIds[0] : null};
  const matches = snapshots.flatMap(snapshot => snapshot.docs.flatMap(doc => {
    const lead = doc.data();
    const fields = identityMatches(lead, practice || {});
    const linked = lead.practiceLink?.id;
    const available = practiceId
      ? (!linked || linked === practiceId) && (!practice.crm_lead_id || practice.crm_lead_id === doc.id)
      : !confirmedPracticeId(lead);
    const searchable = query && (query === doc.id || tokens.every(token => norm(lead.name).includes(token)));
    return (query ? searchable : fields.length) && available
      ? [{id: doc.id, name: lead.name || '', created: lead.created || '', source: lead.source || '', ownerName: lead.owner || '',
        fields, alreadyLinked: Boolean(practiceId && confirmedPracticeId(lead) === practiceId && practice.crm_lead_id === doc.id)}]
      : [];
  }));
  return {linkedLeadId:linkedLeadIds.length === 1 ? linkedLeadIds[0] : null, matches: matches.sort((a, b) => b.fields.length - a.fields.length).slice(0,50)};
});

exports.linkConsultationLead = onCall(options, async request => {
  const uid = request.auth?.uid;
  const {leadId, practiceId} = request.data || {};
  if (![leadId, practiceId].every(validId)) {
    throw new HttpsError('invalid-argument', 'Collegamento non valido.');
  }
  const profile = await staff(request);
  const permission = profile.ruolo === 'segreteria' ? 'cambia_stato' : 'modifica_scheda_consulenza';
  const practice = await access(request, practiceId, permission);
  const ref = db.collection('crm_leads_2026').doc(leadId);
  await db.runTransaction(async tx => {
    const [leadSnapshot, practiceSnapshot] = await Promise.all([tx.get(ref), tx.get(practice.ref)]);
    const lead = leadSnapshot.data();
    const data = practiceSnapshot.data();
    if (!lead || !data || (profile.ruolo !== 'admin'
      && (!leadOwners(profile, uid).has(lead.owner_uid) || owner(data) !== owner(practice.data()) || (profile.ruolo !== 'segreteria' && owner(data) !== uid)))) {
      throw new HttpsError('permission-denied', 'Collegamento non autorizzato.');
    }
    const previous = confirmedPracticeId(lead);
    if (previous === practiceId && data.crm_lead_id === leadId) return;
    const [claimedPractices, claimedLeads] = await Promise.all([
      tx.get(db.collection('pratiche_mutuo').where('crm_lead_id', '==', leadId)),
      tx.get(db.collection('crm_leads_2026').where('practiceLink.id', '==', practiceId)),
    ]);
    if (claimedPractices.docs.some(doc => doc.id !== practiceId) || claimedLeads.docs.some(doc => doc.id !== leadId)
      || (lead.practiceLink?.id && lead.practiceLink.id !== practiceId) || (data.crm_lead_id && data.crm_lead_id !== leadId)
      || !identityMatches(lead, data).length) {
      throw new HttpsError('failed-precondition', 'Il lead o la scheda sono cambiati. Verifica la corrispondenza.');
    }
    tx.update(practice.ref, {crm_lead_id: leadId});
    tx.update(ref, {
      practiceLink: {id: practiceId, name: lead.name || '', email: lead.email || '', phone: lead.phone || ''},
      practiceReview: false,
      practiceConfirmedBy: uid,
      practiceConfirmedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
  });
  return {ok: true};
});


exports.createLeadFromConsultation = onCall(options, async request => {
  const profile = await staff(request, 'modifica_scheda_consulenza');
  if (profile.ruolo !== 'admin') {
    throw new HttpsError('permission-denied', 'Operazione riservata all’amministratore.');
  }
  const uid = request.auth.uid;
  const id = request.data?.practiceId;
  if (typeof id !== 'string' || !id || id.length > 300 || id.includes('/')) {
    throw new HttpsError('invalid-argument', 'Fascicolo non valido.');
  }
  const practices = db.collection('pratiche_mutuo');
  const practiceRef = practices.doc(id);
  const leads = db.collection('crm_leads_2026');
  const newRef = leads.doc('manual_' + leads.doc().id);
  const timestamp = admin.firestore.FieldValue.serverTimestamp();
  const clean = value => String(value ?? '').trim();
  return db.runTransaction(async tx => {
    const practice = (await tx.get(practiceRef)).data();
    if (!practice) throw new HttpsError('not-found', 'Fascicolo non trovato.');
    const assigned = owner(practice);
    if (!assigned) throw new HttpsError('failed-precondition', 'Assegna prima il fascicolo.');
    const person = (await tx.get(db.collection('consulenti').doc(assigned))).data();
    if (!person || person.attivo === false || !['consulente', 'responsabile'].includes(person.ruolo)) {
      throw new HttpsError('failed-precondition', 'Il referente del fascicolo non è attivo come consulente o responsabile.');
    }
    const firstName = clean(practice.cliente_nome);
    const surname = clean(practice.cliente_cognome);
    const name = firstName && surname ? `${firstName} ${surname}` : clean(practice.cliente_nome_completo);
    const email = clean(practice.cliente_email);
    const phone = clean(practice.cliente_cell);
    if (!identityMatches({name}, practice).includes('nome e cognome')) {
      throw new HttpsError('failed-precondition', 'Verifica nome e cognome del primo richiedente.');
    }
    const snapshot = await tx.get(leads);
    const possible = snapshot.docs.filter(doc => doc.id === practice.crm_lead_id
      || doc.data().practiceLink?.id === id || identityMatches(doc.data(), practice).length);
    if (possible.length) {
      const [existing] = possible;
      const lead = existing.data();
      if (possible.length === 1 && practice.crm_lead_id === existing.id && confirmedPracticeId(lead) === id) {
        return {created: false, alreadyLinked: true, leadId: existing.id};
      }
      const fields = identityMatches(lead, {
        cliente_nome_completo: name, cliente_email: email, cliente_cell: phone,
      });
      if (possible.length === 1 && lead.owner_uid === assigned
        && fields.includes('nome e cognome') && fields.length >= 2
        && (!practice.crm_lead_id || practice.crm_lead_id === existing.id)
        && (!lead.practiceLink?.id || lead.practiceLink.id === id)) {
        const linkedPractices = await tx.get(practices.where('crm_lead_id', '==', existing.id));
        if (linkedPractices.docs.every(doc => doc.id === id)) {
          tx.update(practiceRef, {crm_lead_id: existing.id});
          tx.update(existing.ref, {
            practiceLink: {id, name: lead.name || '', email: lead.email || '', phone: lead.phone || ''},
            practiceReview: false, practiceConfirmedBy: uid, practiceConfirmedAt: timestamp,
          });
          return {created: false, alreadyLinked: false, leadId: existing.id};
        }
      }
      throw new HttpsError('failed-precondition', 'Esiste già un lead o un collegamento candidato. Verificalo prima di continuare.');
    }
    if (practice.crm_lead_id) throw new HttpsError('failed-precondition', 'Il fascicolo contiene un collegamento precedente da verificare.');
    const now = new Date();
    const parts = Object.fromEntries(new Intl.DateTimeFormat('it-IT', {
      timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    }).formatToParts(now).filter(part => part.type !== 'literal').map(part => [part.type, part.value]));
    const assignedName = [person.nome, person.cognome].map(clean).filter(Boolean).join(' ');
    tx.create(newRef, {
      id: newRef.id, name, email: '', phone: '', owner_uid: assigned, received_uid: assigned,
      owner: assignedName, receivedBy: assignedName,
      source: 'Scheda di consulenza', city: '', appointment: '',
      product: '', amount: null, rawState: '',
      preference: '', subchannel: '', agency: '',
      created: `${parts.day}/${parts.month}/${parts.year}`,
      createdKey: `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`,
      createdAt: timestamp, practiceLink: {id, name, email: '', phone: ''}, practiceReview: false,
      practiceConfirmedBy: uid, practiceConfirmedAt: timestamp,
      events: [],
    });
    tx.update(practiceRef, {crm_lead_id: newRef.id});
    return {created: true, leadId: newRef.id};
  });
});

exports.createConsultationFromLead = onCall(options, async request => {
  const {leadId} = request.data || {};
  if (!validId(leadId)) throw new HttpsError('invalid-argument', 'Lead non valido.');
  const profile = await staff(request);
  await staff(request, profile.ruolo === 'segreteria' ? 'cambia_stato' : 'crea_pratiche');
  const uid = request.auth.uid;
  const leadRef = db.collection('crm_leads_2026').doc(leadId);
  const practices = db.collection('pratiche_mutuo');
  const newRef = practices.doc();
  return db.runTransaction(async tx => {
    const lead = (await tx.get(leadRef)).data();
    const ownerUid = lead?.owner_uid;
    if (!lead || !validId(ownerUid) || (profile.ruolo !== 'admin' && !leadOwners(profile, uid).has(ownerUid))) {
      throw new HttpsError('permission-denied', 'Lead non disponibile per questo account.');
    }
    const name = String(lead.name || '').trim().slice(0,160);
    if (!name) throw new HttpsError('failed-precondition', 'Inserisci il nominativo del lead.');
    const knownId = confirmedPracticeId(lead);
    const claims = await tx.get(practices.where('crm_lead_id', '==', leadId));
    if (knownId && claims.docs.every(doc => doc.id === knownId)) {
      const known = await tx.get(practices.doc(knownId));
      if (known.exists && (profile.ruolo === 'admin' || leadOwners(profile, uid).has(owner(known.data())))
        && (!known.data().crm_lead_id || known.data().crm_lead_id === leadId)) {
        if (!known.data().crm_lead_id) tx.update(known.ref,{crm_lead_id:leadId});
        return {practiceId:knownId,created:false};
      }
    }
    if (lead.practiceLink?.id || lead.practiceReview || claims.size > 1) {
      throw new HttpsError('failed-precondition', 'Verifica il collegamento esistente prima di creare una scheda.');
    }
    if (!claims.size) {
      const owners = new Set([ownerUid,...leadOwners(profile, uid)]);
      const candidates = await Promise.all([...owners].map(id => tx.get(practices.where('consulente_uid', '==', id))));
      if (candidates.some(snapshot => snapshot.docs.some(doc => identityMatches(lead,doc.data()).length))) {
        throw new HttpsError('failed-precondition', 'Esiste un fascicolo candidato. Aprilo dall’archivio e associa il lead esistente.');
      }
    }
    const existing = claims.docs[0];
    if (existing && profile.ruolo !== 'admin' && !leadOwners(profile, uid).has(owner(existing.data()))) {
      throw new HttpsError('failed-precondition', 'Il lead risulta già associato a un fascicolo da verificare.');
    }
    const ref = existing?.ref || newRef;
    const timestamp = admin.firestore.FieldValue.serverTimestamp();
    if (!existing) tx.create(ref, {
      cliente_nome_completo:name, cliente_email:String(lead.email || '').trim(), cliente_cell:String(lead.phone || '').trim(),
      consulente_uid:ownerUid, workspace_uid:ownerUid, crm_lead_id:leadId, stato_pratica:'da_istruire',
      createdAt:timestamp, stato_pratica_aggiornato_il:timestamp, documentReminderAttivo:false,
    });
    tx.update(leadRef, {
      practiceLink:{id:ref.id,name:lead.name || '',email:lead.email || '',phone:lead.phone || ''},
      practiceReview:false,practiceConfirmedBy:uid,practiceConfirmedAt:timestamp,
    });
    return {practiceId:ref.id,created:!existing};
  });
});
