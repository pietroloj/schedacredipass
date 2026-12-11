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
  pratiche_mutuo: {},
  acquisizione_lead: {
    duplicate: {leadId: '12345', consultantUid: 'one', name: 'Lead importato'},
    emailOnly: {consultantUid: 'one', name: 'Solo email',
      receivedAt: {toDate: () => new Date('2026-12-10T23:30:00Z')}},
  },
  crm_leads_2026: {
    12345: {owner_uid: 'one', name: 'Lead importato', createdKey: '2026-12-11T00:15:00'},
    manual_1: {owner_uid: 'manager', name: 'Lead manuale', created: '11/12/2026'},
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
  assert.equal(Object.values(manager.sources).reduce((sum, count) => sum + count, 0), 3);
  assert.equal(Array.from(manager.items, item => item.name).sort().join(','),
    'Lead importato,Lead manuale,Solo email');

  const own = (await call('one', period)).leadAcquisition;
  assert.equal(own.total, 2);
  assert.equal((await call('admin', period)).leadAcquisition.total, 4);
  assert.equal((await call('admin')).leadAcquisition.total, 5);
});
