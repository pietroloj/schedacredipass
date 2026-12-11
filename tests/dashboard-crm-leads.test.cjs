const assert = require('node:assert/strict');
const fs = require('node:fs');
const {createRequire} = require('node:module');
const test = require('node:test');
const vm = require('node:vm');

const sourceFile = require.resolve('../functions/src/practice-source');
const localRequire = createRequire(sourceFile);
const records = {
  consulenti: {
    admin: {ruolo: 'admin'},
    manager: {ruolo: 'responsabile', collaboratori_visibili: ['one']},
    one: {ruolo: 'consulente', responsabile_uid: 'manager'},
    other: {ruolo: 'consulente', responsabile_uid: 'manager'},
  },
  pratiche_mutuo: {
    archived: {consulente_uid: 'one', cliente_nome_completo: 'Lead importato', stato_pratica: 'da_istruire'},
    started: {consulente_uid: 'manager', cliente_cell: '+39 333 1234567', stato_pratica: 'caricato_banca'},
  },
  acquisizione_lead: {
    duplicate: {leadId: '12345', consultantUid: 'one', name: 'Lead importato'},
    emailOnly: {consultantUid: 'one', name: 'Solo email',
      receivedAt: {toDate: () => new Date('2026-12-10T23:30:00Z')}},
  },
  crm_leads_2026: {
    12345: {owner_uid: 'one', name: 'Lead importato', source: 'PROFESSIONECASA', convention: 'Partner (Mondragone)', createdKey: '2026-12-11T00:15:00'},
    manual_1: {owner_uid: 'manager', name: 'Lead manuale', phone: '0039 333 1234567', created: '11/12/2026'},
    manual_old: {owner_uid: 'one', name: 'Lead precedente', createdKey: '2026-12-10T15:00:00'},
    manual_hidden: {owner_uid: 'other', name: 'Lead riservato', createdKey: '2026-12-11T15:00:00'},
  },
};

function snapshot(id, record) {
  return {id, exists: Boolean(record), data: () => record};
}
function query(entries) {
  return {
    doc: id => ({get: async () => snapshot(id, entries[id])}),
    get: async () => ({docs: Object.entries(entries).map(([id, record]) => snapshot(id, record))}),
    where: (field, operator, value) => {
      assert.equal(operator, '==');
      return query(Object.fromEntries(Object.entries(entries).filter(([, record]) => record[field] === value)));
    },
    limit: () => query(entries),
  };
}
const moduleExports = {exports: {}};
vm.runInNewContext(fs.readFileSync(sourceFile, 'utf8'), {
  require: name => {
    if (name === 'firebase-functions/v2/https') return {onCall: (_, handler) => handler};
    if (name === 'firebase-admin') return {apps: [{}], firestore: () => ({collection: name => query(records[name])})};
    return localRequire(name);
  },
  module: moduleExports,
}, {filename: sourceFile});

const {dashboardGestionaleDati} = moduleExports.exports;
const call = (uid, data = {}) => dashboardGestionaleDati({auth: {uid}, data});

test('counts existing CRM leads once, alongside mail leads, in the Rome calendar and CRM access scope', async () => {
  const period = {periodStart: '2026-12-11', periodEnd: '2026-12-11'};
  const manager = (await call('manager', period)).leadAcquisition;
  assert.equal(manager.total, 3);
  assert.equal(manager.funnel.consultations, 2);
  assert.equal(manager.funnel.practices, 1);
  assert.equal(manager.sources['Professionecasa Mondragone'], 1);
  assert.equal(Object.values(manager.sources).reduce((sum, count) => sum + count, 0), 3);
  assert.equal(Array.from(manager.items, item => item.name).sort().join(','),
    'Lead importato,Lead manuale,Solo email');

  const own = (await call('one', period)).leadAcquisition;
  assert.equal(own.total, 2);
  assert.equal((await call('admin', period)).leadAcquisition.total, 4);
  assert.equal((await call('admin')).leadAcquisition.total, 5);
});

test('i richiami escludono gli stati chiusi e usano lo stato CRM effettivo', () => {
  const crm = fs.readFileSync(require.resolve('../main/crm-lead-2026.html'), 'utf8');
  const recall = crm.slice(crm.indexOf('const closedRecallStates'), crm.indexOf('function recallRow'));
  const recallDate = vm.runInNewContext(recall + '\nrecallDate');
  const scheduled = {when: '11/12, 10:00', order: 39};
  for (const rawState of ['REF-NOINT', 'NOFIN', 'RICECC', 'IMPCON', 'DUPL', 'DUPL-A', 'DECL', 'LEAD2', 'FUORIZONA']) {
    assert.equal(recallDate({...scheduled, rawState}), null, rawState);
  }
  assert.equal(recallDate({...scheduled, crmState: 'DECL', rawState: 'REF-REC'}), null);
  assert(recallDate({...scheduled, crmState: 'REF-REC', rawState: 'DECL'}));
});

test('la conferma collega lead e scheda insieme e rifiuta una seconda associazione', async () => {
  const associationFile = require.resolve('../functions/src/lead-association');
  const association = {exports: {}};
  const lead = {owner_uid: 'one', name: 'Maria Rossi', email: 'maria@example.test'};
  const practice = {consulente_uid: 'one', cliente_email: 'MARIA@example.test'};
  const refs = {
    lead: {get: () => snapshot('l1', lead)},
    practice: {get: () => snapshot('p1', practice)},
  };
  const db = {
    collection: () => ({
      doc: () => refs.lead,
      where: () => ({get: async () => ({docs: [refs.lead.get()]})}),
    }),
    runTransaction: async handler => {
      const updates = [];
      await handler({
        get: ref => ref.get(),
        update: (ref, patch) => updates.push([ref, patch]),
      });
      for (const [ref, patch] of updates) Object.assign(ref === refs.lead ? lead : practice, patch);
    },
  };
  class HttpsError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }
  vm.runInNewContext(fs.readFileSync(associationFile, 'utf8'), {
    module: association,
    exports: association.exports,
    require: name => {
      if (name === 'firebase-functions/v2/https') return {onCall: (_, handler) => handler, HttpsError};
      if (name === 'firebase-admin') {
        return {firestore: Object.assign(() => db, {FieldValue: {serverTimestamp: () => 'timestamp'}})};
      }
      if (name === './operational-security') {
        return {staff: async () => ({ruolo: 'consulente'}), access: async () => ({ref: refs.practice})};
      }
      return localRequire(name);
    },
  }, {filename: associationFile});
  const auth = {uid: 'one'};
  const preview = await association.exports.findConsultationLead({auth, data: practice});
  assert.equal(preview.matches[0].fields.join(), 'email');
  assert.equal(preview.matches[0].id, 'l1');
  const data = {leadId: 'l1', practiceId: 'p1'};
  await association.exports.linkConsultationLead({auth, data});
  assert.equal(practice.crm_lead_id, 'l1');
  assert.equal(lead.practiceLink.id, 'p1');
  await association.exports.linkConsultationLead({auth, data});
  await assert.rejects(association.exports.linkConsultationLead({auth, data: {...data, practiceId: 'p2'}}),
    {code: 'failed-precondition'});
  assert.equal(lead.practiceLink.id, 'p1');
});
