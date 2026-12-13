'use strict';

const {onCall, HttpsError} = require('firebase-functions/v2/https');
const admin = require('firebase-admin');
const {staff, access} = require('./operational-security');
const {mergePermissions} = require('./config/permissions');
const {ms} = require('./dashboard-metrics');
const {owner} = require('./lead-reconciliation');

const options = {region: 'us-central1'};
const history = data => Array.isArray(data.attivita_interne) ? data.attivita_interne : [];
const text = (value, length) => String(value ?? '').trim().slice(0, length);

function timeline(data) {
  return history(data).filter(entry => entry && typeof entry === 'object')
    .map(entry => ({
      id: text(entry.id || entry.creata_da_evento, 150),
      type: text(entry.tipo, 60), title: text(entry.titolo, 150),
      description: text(entry.descrizione, 3000), status: text(entry.stato || entry.meta?.stato, 100),
      author: text(entry.autore, 150), time: ms(entry.creato_il || entry.data_ms || entry.data) || null,
    }))
    .sort((a,b) => Number(b.time) - Number(a.time)).slice(0,250);
}

function inputId(value) {
  if (typeof value !== 'string' || !value || value.length > 300 || value.includes('/')) {
    throw new HttpsError('invalid-argument', 'Fascicolo non valido.');
  }
  return value;
}

exports.readPracticeTimeline = onCall(options, async request => {
  const snapshot = await access(request, inputId(request.data?.practiceId), 'vede_timeline');
  const profile = await staff(request);
  return {entries: timeline(snapshot.data()),
    canWrite: profile.ruolo === 'admin' || Boolean(mergePermissions(profile.ruolo, profile.permessi).modifica_timeline)};
});

exports.addPracticeTimelineNote = onCall(options, async request => {
  const practiceId = inputId(request.data?.practiceId);
  const note = typeof request.data?.note === 'string' ? request.data.note.trim() : '';
  const token = request.data?.requestId;
  if (!note || note.length > 2000 || typeof token !== 'string' || !/^[a-zA-Z0-9_-]{16,80}$/.test(token)) {
    throw new HttpsError('invalid-argument', 'Scrivi una nota fino a 2.000 caratteri e riprova.');
  }
  const [snapshot, profile] = await Promise.all([
    access(request, practiceId, 'modifica_timeline'), staff(request, 'vede_timeline'),
  ]);
  const uid = request.auth.uid;
  const author = text(profile.nome_completo || [profile.nome,profile.cognome].filter(Boolean).join(' '), 150) || 'Operatore CRM';
  const event = {id: `dashboard_${uid}_${token}`, tipo:'nota', titolo:'Nota interna',
    descrizione:note, autore:author, creato_il:new Date().toISOString()};
  return admin.firestore().runTransaction(async tx => {
    const current = await tx.get(snapshot.ref);
    if (!current.exists || owner(current.data()) !== owner(snapshot.data())) {
      throw new HttpsError('failed-precondition', 'Il fascicolo è cambiato. Riaprilo prima di salvare.');
    }
    const data = current.data();
    const previous = history(data).find(entry => entry?.id === event.id);
    if (previous && previous.descrizione !== note) {
      throw new HttpsError('failed-precondition', 'La richiesta è già stata usata per un’altra nota.');
    }
    if (previous) return {entries:timeline(data), canWrite:true};
    tx.update(snapshot.ref, {
      attivita_interne:admin.firestore.FieldValue.arrayUnion(event),
      attivita_interna_aggiornata_il:admin.firestore.FieldValue.serverTimestamp(),
    });
    return {entries:timeline({...data, attivita_interne:[...history(data),event]}), canWrite:true};
  });
});

exports.timeline = timeline;
