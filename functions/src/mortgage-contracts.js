'use strict';

const {day} = require('./dashboard-period');
const {norm, owner} = require('./lead-reconciliation');

const collection = 'dashboard_mortgage_contract_exports';
const snapshotId = 'mutui-stipulati';
const clean = value => String(value ?? '').trim();
const mortgageId = value => /^\d{4,20}$/.test(clean(value)) ? clean(value) : '';
const exactDate = value => /^\d{4}-\d{2}-\d{2}$/.test(clean(value)) && day(value) === value;

function prepare(input, profiles) {
  const {start, end, rows} = input;
  if (!exactDate(start) || !exactDate(end) || start > end
    || !Array.isArray(rows) || !rows.length || rows.length > 1000) throw new Error('Periodo o righe dell’export non validi.');
  const ids = new Set();
  const normalized = rows.map(row => {
    const id = mortgageId(row.id);
    const status = clean(row.status).toUpperCase();
    const reference = norm(row.owner);
    const ownerUid = clean(row.ownerUid);
    const matches = profiles.filter(profile => profile.active && profile.labels.includes(reference)
      && (!ownerUid || profile.uid === ownerUid));
    if (!id || ids.has(id) || !['CT','CT-L','CT-NL'].includes(status)
      || !exactDate(row.date) || row.date < start || row.date > end
      || !clean(row.name) || matches.length !== 1) {
      throw new Error('ID duplicato, stato, data o referente non validi per il mutuo ' + (id || 'senza ID') + '.');
    }
    ids.add(id);
    return {id,status,date:row.date,uid:matches[0].uid,name:clean(row.name).slice(0,160),
      bank:clean(row.bank).slice(0,100),source:clean(row.source).slice(0,120),agency:clean(row.agency).slice(0,120)};
  });
  return {start,end,rows:normalized};
}

function knownMortgageIds(practice) {
  return [practice.id, practice.IdMutuo, practice.idMutuo, practice.id_mutuo,
    practice.webapp_mutuo_id, practice.credipass_mutuo_id, practice.numero_pratica_webapp]
    .map(mortgageId).filter(Boolean);
}

function reconcile(snapshot, practices) {
  const indexed = new Map();
  for (const practice of practices) {
    for (const id of new Set(knownMortgageIds(practice))) {
      const key = owner(practice) + ':' + id;
      const matches = indexed.get(key) || [];
      matches.push(practice);
      indexed.set(key, matches);
    }
  }
  const claims = new Map();
  const entries = snapshot.rows.map(row => {
    const matches = indexed.get(row.uid + ':' + row.id) || [];
    if (matches.length !== 1) return {row, issue: matches.length ? 'ID presente su più fascicoli' : 'ID non trovato nei fascicoli'};
    const practice = matches[0];
    claims.set(practice.id, (claims.get(practice.id) || 0) + 1);
    return {row, practice};
  });
  return entries.map(item => item.practice && claims.get(item.practice.id) !== 1
    ? {row:item.row,issue:'Il fascicolo contiene più ID dell’export'} : item);
}

function inCoverage(snapshot, presentOwnerUids, practice, stateDay) {
  return presentOwnerUids.has(owner(practice)) && Boolean(stateDay && stateDay >= snapshot.start && stateDay <= snapshot.end);
}

module.exports = {collection, snapshotId, prepare, reconcile, inCoverage};
