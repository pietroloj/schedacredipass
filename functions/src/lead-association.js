'use strict';

const admin = require('firebase-admin');
const {onCall, HttpsError} = require('firebase-functions/v2/https');
const {staff, access} = require('./operational-security');
const {identityMatches, confirmedPracticeId, owner} = require('./lead-reconciliation');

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
  const profile = await staff(request, practiceId ? 'modifica_scheda_consulenza' : 'crea_pratiche');
  const practice = practiceId ? (await access(request, practiceId, 'modifica_scheda_consulenza')).data() : request.data;
  const uid = request.auth.uid;
  const collection = db.collection('crm_leads_2026');
  const snapshots = profile.ruolo === 'admin' ? [await collection.get()]
    : await Promise.all([...leadOwners(profile, uid)].map(id => collection.where('owner_uid', '==', id).get()));
  const matches = snapshots.flatMap(snapshot => snapshot.docs.flatMap(doc => {
    const lead = doc.data();
    const fields = identityMatches(lead, practice || {});
    const linked = lead.practiceLink?.id;
    const available = practiceId
      ? (!linked || linked === practiceId) && (!practice.crm_lead_id || practice.crm_lead_id === doc.id)
      : !confirmedPracticeId(lead);
    return fields.length && available
      ? [{id: doc.id, name: lead.name || '', created: lead.created || '', source: lead.source || '',
        fields, alreadyLinked: Boolean(practiceId && confirmedPracticeId(lead) === practiceId && practice.crm_lead_id === doc.id)}]
      : [];
  }));
  return {matches: matches.sort((a, b) => b.fields.length - a.fields.length)};
});

exports.linkConsultationLead = onCall(options, async request => {
  const uid = request.auth?.uid;
  const {leadId, practiceId} = request.data || {};
  if (![leadId, practiceId].every(validId)) {
    throw new HttpsError('invalid-argument', 'Collegamento non valido.');
  }
  const profile = await staff(request, 'modifica_scheda_consulenza');
  const practice = await access(request, practiceId, 'modifica_scheda_consulenza');
  const ref = db.collection('crm_leads_2026').doc(leadId);
  await db.runTransaction(async tx => {
    const [leadSnapshot, practiceSnapshot] = await Promise.all([tx.get(ref), tx.get(practice.ref)]);
    const lead = leadSnapshot.data();
    const data = practiceSnapshot.data();
    if (!lead || !data || (profile.ruolo !== 'admin'
      && (!leadOwners(profile, uid).has(lead.owner_uid) || owner(data) !== uid))) {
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
    const name = clean(practice.cliente_nome_completo)
      || [clean(practice.cliente_nome), clean(practice.cliente_cognome)].filter(Boolean).join(' ');
    const email = clean(practice.cliente_email);
    const phone = clean(practice.cliente_cell);
    if (name.split(/\s+/).length < 2 || !identityMatches({name,email,phone}, practice).some(field => field !== 'nome e cognome')) {
      throw new HttpsError('failed-precondition', 'Verifica nominativo e almeno un recapito del primo richiedente.');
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
    const amountValue = typeof practice.importo_richiesto === 'number' ? practice.importo_richiesto
      : clean(practice.importo_richiesto).replace(/[.\s]/g, '').replace(',', '.');
    const amount = amountValue && Number.isFinite(Number(amountValue)) ? Number(amountValue) : null;
    tx.create(newRef, {
      id: newRef.id, name, email, phone, owner_uid: assigned, received_uid: assigned,
      owner: assignedName, receivedBy: assignedName,
      source: 'Scheda di consulenza', city: '', appointment: clean(practice.luogo_incontro),
      product: clean(practice.finalita), amount, rawState: '',
      preference: '', subchannel: '', agency: clean(practice.segnalatore_riferimento),
      created: `${parts.day}/${parts.month}/${parts.year}`,
      createdKey: `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}`,
      createdAt: timestamp, practiceLink: {id, name, email, phone}, practiceReview: false,
      practiceConfirmedBy: uid, practiceConfirmedAt: timestamp,
      events: [],
    });
    tx.update(practiceRef, {crm_lead_id: newRef.id});
    return {created: true, leadId: newRef.id};
  });
});
