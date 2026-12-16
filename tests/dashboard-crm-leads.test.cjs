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
    if (name === 'firebase-admin') return {apps: [{}], firestore: () => ({collection: name => query(records[name] || {})})};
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
  const {recallClosed, recallClock, recallExpired, recallDate} = vm.runInNewContext(
    recall + '\n({recallClosed, recallClock, recallExpired, recallDate})'
  );
  for (const rawState of ['REF-NOINT', 'NOFIN', 'RICECC', 'IMPCON', 'DUPL', 'DUPL-A', 'DECL', 'LEAD2', 'FUORIZONA']) {
    assert(recallClosed({rawState, crmState: 'REF-REC'}), rawState);
  }
  assert(recallClosed({crmState: 'DECL', rawState: 'REF-REC'}));
  assert(!recallClosed({crmState: 'REF-REC', rawState: 'ASSREF'}));
  const now = recallClock(new Date('2026-12-11T12:25:00Z'));
  assert.equal(now.day, '2026-12-11');
  assert.equal(now.time, '13:25');
  assert(recallExpired(recallDate({when:'11/12, 12:57',order:39}), now));
  assert(!recallExpired(recallDate({when:'11/12, 13:30',order:39}), now));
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
    collection: name => ({
      doc: () => refs.lead,
      where: () => ({get: async () => ({docs: name === 'pratiche_mutuo' ? [] : [refs.lead.get()]})}),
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
        return {staff: async () => ({ruolo: 'consulente'}), access: async () => ({ref: refs.practice, data: () => practice})};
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

test('il riallineamento esplicito corregge i richiami precedenti e rispetta la protezione dai file vecchi', () => {
  const importFile = require.resolve('../functions/src/crm-lead-import');
  const crmImport = {exports: {}};
  vm.runInNewContext(fs.readFileSync(importFile, 'utf8'), {
    module: crmImport,
    exports: crmImport.exports,
    require: name => name === 'firebase-functions/v2/https' ? {onCall: (_, fn) => fn} : {},
  });
  const merge = crmImport.exports.mergeLead;
  const old = {
    rawState: 'REF-REC', credipassStatusAt: '2026-12-01T10:00:00',
    when: '28/11, 16:30', order: 2, owner_uid: 'one', received_uid: 'one',
  };
  const incoming = {
    id: '12345', rawState: 'REF-REC', changedAt: '2026-12-11T11:00:00',
    createdKey: '2026-11-01T00:00:00', when: '14/12, 11:01', order: 49,
  };
  const owner = {id: 'one', label: 'Consulente'};
  const normal = merge(old, incoming, owner, '11/12/2026');
  assert.equal(normal.patch.when, undefined);
  const updated = {...old, ...normal.patch};
  assert.equal(merge(updated, incoming, owner, '11/12/2026', true).patch.when, '14/12, 11:01');
  assert.equal(merge(updated, {...incoming, when: '', order: null}, owner, '11/12/2026', true).patch.order, null);
  assert.equal(merge(updated, {...incoming, changedAt: '2026-11-30T00:00:00'}, owner, '11/12/2026', true).kind, 'stale');
});

test('CT appears once as stipulated in the period of the last state', async () => {
  const identity = {name: 'Mario Contratto', email: 'person@example.test'};
  records.pratiche_mutuo.ct_test = {consulente_uid: 'one', cliente_nome_completo: identity.name,
    cliente_email: identity.email, data_consulenza: '01/08/2026', stato_pratica: 'caricato_banca'};
  records.crm_leads_2026.ct_test = {...identity, owner_uid: 'one', rawState: 'CT',
    credipassStatusAt: '2026-10-12T09:00:00', practiceLink: {id: 'ct_test', ...identity}};
  records.crm_leads_2026.ct_only = {owner_uid: 'one', name: 'Laura Contratto', rawState: 'Pratica a contratto - CT',
    credipassStatusAt: '2026-10-12T16:00:00'};
  try {
    const forDay = day => call('manager', {periodStart: day, periodEnd: day});
    const result = await forDay('2026-10-12');
    assert.equal(result.stipulated, 2);
    const practice = result.practiceProgressRecords.find(item => item.id === 'ct_test');
    assert.equal(practice.current, 'stipulato');
    assert.equal(practice.stateDate, '2026-10-12');
    assert.equal(practice.consultationDate, '2026-08-01');
    assert.equal((await forDay('2026-08-01')).stipulated, 0);
  } finally {
    delete records.pratiche_mutuo.ct_test;
    delete records.crm_leads_2026.ct_test;
    delete records.crm_leads_2026.ct_only;
  }
});

test('export Mutui prevale nel suo periodo, conta gli ID una volta e mantiene le altre annate', async () => {
  records.pratiche_mutuo.matched = {consulente_uid:'one',id_mutuo:123456,cliente_nome_completo:'Mario Contratto',
    stato_pratica:'stipulato',stato_pratica_aggiornato_il:'2026-10-09'};
  records.pratiche_mutuo.overlap = {consulente_uid:'one',cliente_nome_completo:'Laura Contratto',
    stato_pratica:'stipulato',stato_pratica_aggiornato_il:'2026-10-12'};
  records.pratiche_mutuo.prior = {consulente_uid:'one',cliente_nome_completo:'Pratica precedente',
    stato_pratica:'stipulato',stato_pratica_aggiornato_il:'2025-11-15'};
  records.dashboard_mortgage_contract_exports = {'mutui-stipulati':{start:'2026-01-01',end:'2026-12-15',rows:[
    {id:'123456',uid:'one',name:'Contratto M.',date:'2026-10-12',status:'CT-L'},
    {id:'123457',uid:'one',name:'Contratto L.',date:'2026-10-12',status:'CT-NL'},
  ]}};
  try {
    const result = await call('manager',{periodStart:'2026-10-12',periodEnd:'2026-10-12'});
    assert.equal(result.stipulated,2);
    assert.deepEqual(Array.from(result.practiceProgressRecords,r=>r.mortgageId),['123456','123457']);
    assert.equal(result.practiceProgressRecords.find(r=>r.id==='matched').stateDate,'2026-10-12');
    assert.equal(result.practiceProgressCoverage.mortgageCoverage.toReview,1);
    assert.equal((await call('manager')).stipulated,3);
  } finally {
    delete records.dashboard_mortgage_contract_exports;
    for (const key of ['matched','overlap','prior']) delete records.pratiche_mutuo[key];
  }
});

test('la Segreteria crea una sola scheda nel proprio perimetro e la riapre per ID', async () => {
  const file = require.resolve('../functions/src/lead-association');
  const handlers = {};
  const lead = {owner_uid:'owner',name:'Cliente Dimostrativo'};
  const data = new Map();
  let nextId = 0;
  let creates = 0;
  const ref = (collection,id) => ({collection,id});
  const get = target => {
    if (target.field) {
      const pairs = target.collection === 'pratiche_mutuo' ? [...data] : [['lead',lead]];
      const docs = pairs.filter(([,value])=>value[target.field]===target.value)
        .map(([id,value])=>({id,ref:ref(target.collection,id),exists:true,data:()=>value}));
      return {docs,size:docs.length};
    }
    const value = target.collection === 'pratiche_mutuo' ? data.get(target.id) : lead;
    return {id:target.id,ref:target,exists:Boolean(value),data:()=>value};
  };
  const db = {
    collection: collection => ({
      doc: id => ref(collection,id || 'practice-'+ ++nextId),
      where: (field,_,value) => ({collection,field,value,get:async()=>get({collection,field,value})}),
    }),
    runTransaction: handler => handler({
      get: async target => get(target),
      create: (target,value) => {creates++;data.set(target.id,value);},
      update: (target,patch) => Object.assign(get(target).data(),patch),
    }),
  };
  class HttpsError extends Error {
    constructor(code,message) {super(message);this.code=code;}
  }
  vm.runInNewContext(fs.readFileSync(file,'utf8'),{
    exports:handlers, require:name => {
      if (name==='firebase-functions/v2/https') return {onCall:(_,handler)=>handler,HttpsError};
      if (name==='firebase-admin') return {firestore:Object.assign(()=>db,{FieldValue:{serverTimestamp:()=>0}})};
      if (name==='./operational-security') return {
        staff:async (_,permission)=>{
          assert.ok(!permission||permission==='cambia_stato');
          return {ruolo:'segreteria',collaboratori_visibili:['owner']};
        },
        access:async (_,id)=>get(ref('pratiche_mutuo',id)),
      };
      return localRequire(name);
    },
  });
  const auth={uid:'segreteria'}, request={auth,data:{leadId:'lead'}};
  const first=await handlers.createConsultationFromLead(request);
  const reopened=await handlers.createConsultationFromLead(request);
  assert.equal(first.created,true);
  assert.equal(reopened.created,false);
  assert.equal(first.practiceId,reopened.practiceId);
  assert.equal(creates,1);
  assert.equal(data.get(first.practiceId).crm_lead_id,'lead');
  assert.equal((await handlers.findConsultationLead({auth,data:{practiceId:first.practiceId,linkedOnly:true}})).linkedLeadId,'lead');
  lead.owner_uid='outside';
  await assert.rejects(handlers.createConsultationFromLead(request),{code:'permission-denied'});
  assert.equal(creates,1);
});
