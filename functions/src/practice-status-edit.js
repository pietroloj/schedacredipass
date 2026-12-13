'use strict';

const {onCall, HttpsError} = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
const {staff, access} = require('./operational-security');
const {owner} = require('./lead-reconciliation');
const {currentPracticeState} = require('./practice-progress');

const labels = {
  da_istruire:'Da avviare', istruttoria:'In istruttoria', integrazione_documenti:'Integrazione documenti',
  attesa_documenti:'In attesa di documenti', raccolta_documentale:'In raccolta documentale', in_verifica:'In verifica',
  caricato_banca:'Caricata in banca', valutazione_reddituale:'In istruttoria banca',
  integrazione_banca:'In integrazione banca', deliberata:'Deliberata',
  delibera_reddituale_ok:'Delibera reddituale OK', delibera_reddituale_ko:'Delibera reddituale KO',
  voucher_approvato:'Voucher approvato', attesa_perizia:'In attesa di perizia', perizia_in_corso:'Perizia in corso',
  perizia_ok:'Perizia OK', perizia_ko:'Perizia KO', attesa_documentazione_notarile:'Attesa documentazione notarile',
  chiamata_atto:"Chiamata d’atto", pre_stipula:'Pre-stipula', stipulato:'Stipulata', sospesa:'Sospesa',
  non_finanziabile:'Non finanziabile', non_interessato:'Non interessato',
  rifiutata:'Rifiutata', declinata:'Declinata', annullata:'Annullata', rinunciata:'Rinunciata',
};
const reminderStates = new Set(['sospesa', 'attesa_documenti']);
const documentStates = new Set(['da_istruire','attesa_documenti','raccolta_documentale','istruttoria','integrazione_documenti','sospesa']);

exports.updateDashboardPracticeStatus = onCall({region:'us-central1'}, async request => {
  const {practiceId, state, expectedState, reminderAt, reason} = request.data || {};
  if (typeof practiceId !== 'string' || !practiceId || practiceId.length > 300 || practiceId.includes('/')
    || typeof state !== 'string' || !Object.hasOwn(labels, state) || typeof expectedState !== 'string') {
    throw new HttpsError('invalid-argument', 'Seleziona un fascicolo e uno stato validi.');
  }
  const note = typeof reason === 'string' ? reason.trim().slice(0, 1000) : '';
  const reminder = reminderStates.has(state);
  const deadline = typeof reminderAt === 'string' ? Date.parse(reminderAt) : NaN;
  if (reminder && (!note || !Number.isFinite(deadline) || deadline <= Date.now())) {
    throw new HttpsError('invalid-argument', 'Inserisci un motivo e una data futura per il promemoria.');
  }
  const [snapshot, profile] = await Promise.all([access(request, practiceId, 'cambia_stato'), staff(request)]);
  const value = admin.firestore.FieldValue;
  const author = String(profile.nome_completo || [profile.nome,profile.cognome].filter(Boolean).join(' ') || 'Operatore CRM').slice(0,150);
  return admin.firestore().runTransaction(async tx => {
    const current = await tx.get(snapshot.ref);
    const data = current.data();
    if (!data || owner(data) !== owner(snapshot.data()) || currentPracticeState(data) !== expectedState) {
      throw new HttpsError('failed-precondition', 'Il fascicolo è cambiato. Aggiorna i dati prima di salvare.');
    }
    if (state === expectedState) return {state, changed:false};
    const date = new Date();
    const update = {
      stato_pratica:state, stato_pratica_label:labels[state],
      stato_pratica_aggiornato_il:value.serverTimestamp(),
      stato_reminder_attivo:reminder, stato_reminder_inviato:false,
    };
    if (reminder) Object.assign(update, {
      stato_motivo:note, stato_reminder_stato:state,
      stato_reminder_data:admin.firestore.Timestamp.fromMillis(deadline),
      stato_reminder_creato_il:value.serverTimestamp(),
    });
    if (!documentStates.has(state)) update.documentReminderAttivo = false;
    if (state === 'sospesa') Object.assign(update, {
      documentReminderPausa:true, documentReminderPausaIl:value.serverTimestamp(),
    });
    else if (expectedState === 'sospesa') Object.assign(update, {
      documentReminderPausa:false, documentReminderUltimoInvioIl:value.serverTimestamp(),
    });
    update.attivita_interne = value.arrayUnion({
      tipo:'stato_dashboard', titolo:'Cambio stato pratica', stato:state, stato_precedente:expectedState,
      autore:author, creato_il:date.toISOString(),
      descrizione:note || labels[state],
      ...(reminder ? {meta:{reminder_data:new Date(deadline).toISOString()}} : {}),
    });
    tx.update(snapshot.ref, update);
    return {state, changed:true};
  });
});

exports.labels = labels;
