'use strict';

const admin = require('firebase-admin');
const {onCall, HttpsError} = require('firebase-functions/v2/https');
const {staff, access} = require('./operational-security');
const {identityMatches, confirmedPracticeId, owner} = require('./lead-reconciliation');

const options = {region: 'us-central1'};
const db = admin.firestore();

function leadOwners(profile, uid) {
  const others = ['responsabile', 'segreteria'].includes(profile.ruolo)
    && Array.isArray(profile.collaboratori_visibili) ? profile.collaboratori_visibili : [];
  return new Set(profile.ruolo === 'segreteria' ? others.filter(id => id !== uid) : [uid, ...others]);
}

exports.findConsultationLead = onCall(options, async request => {
  const profile = await staff(request, 'crea_pratiche');
  const uid = request.auth.uid;
  const collection = db.collection('crm_leads_2026');
  const snapshots = profile.ruolo === 'admin' ? [await collection.get()]
    : await Promise.all([...leadOwners(profile, uid)].map(id => collection.where('owner_uid', '==', id).get()));
  const matches = snapshots.flatMap(snapshot => snapshot.docs.flatMap(doc => {
    const lead = doc.data();
    const fields = identityMatches(lead, request.data || {});
    return fields.length && !confirmedPracticeId(lead)
      ? [{id: doc.id, name: lead.name, created: lead.created || '', fields}]
      : [];
  }));
  return {matches: matches.sort((a, b) => b.fields.length - a.fields.length)};
});

exports.linkConsultationLead = onCall(options, async request => {
  const uid = request.auth?.uid;
  const {leadId, practiceId} = request.data || {};
  if (![leadId, practiceId].every(id => typeof id === 'string' && id.length > 0 && id.length <= 300 && !id.includes('/'))) {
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
    if ((previous && previous !== practiceId) || (data.crm_lead_id && data.crm_lead_id !== leadId)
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
