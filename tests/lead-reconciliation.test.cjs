const test=require('node:test');const assert=require('node:assert/strict');const r=require('../functions/src/lead-reconciliation');
test('incrocio nominativo completo, ordine inverso e stesso consulente',()=>{const leads=[{name:'Mario Rossi',consultantUid:'a'}],practices=[{id:'1',consulente_uid:'a',cliente_nome:'Mario',cliente_cognome:'Rossi',tipo_fonte_pratica:'DIRETTA'}];const result=r.reconcile(leads,practices);assert.equal(result.linked.get(0).id,'1');assert(result.linkedPracticeIds.has('1'));assert.equal(r.nameKey('ROSSI MARIO'),r.nameKey('Mario Rossi'));assert.equal(r.reconcile([{...leads[0],consultantUid:'b'}],practices).linked.size,0);});
test('omonimie o più schede restano da verificare',()=>{const l={name:'Mario Rossi',consultantUid:'a'},p={id:'1',consulente_uid:'a',cliente_nome:'Mario',cliente_cognome:'Rossi'};let x=r.reconcile([l,{...l}],[p]);assert.equal(x.linked.size,0);assert(x.ambiguous.has('1'));assert(x.ambiguousLeadIndices.has(0));x=r.reconcile([l],[p,{...p,id:'2'}]);assert.equal(x.linked.size,0);assert(x.ambiguous.has('2'));});
test('agenzia da sola non collega persone e conteggio agenzie rispetta il consulente',()=>{const leads=[{name:'Giulia Verdi',consultantUid:'a',source:'PROFESSIONECASA',partner:'ROTA PASQUALE (Mondragone)'}],p={id:'1',consulente_uid:'a',cliente_nome:'Mario',cliente_cognome:'Rossi',tipo_fonte_pratica:'AGENZIA_IMMOBILIARE',segnalatore_riferimento:'Professione Casa Mondragone'};assert.equal(r.reconcile(leads,[p]).linked.size,0);assert.equal(r.agencyCounts(leads,[p,{...p,id:'2',consulente_uid:'b'}])['Professionecasa Mondragone'],1);});
test('solo schede dichiarate dirette vengono considerate dirette',()=>{assert(r.explicitDirect({tipo_fonte_pratica:'DIRETTA'}));assert(r.explicitDirect({provenienza:{categoria:'diretto'}}));assert(!r.explicitDirect({}));assert(!r.explicitDirect({tipo_fonte_pratica:'AGENZIA_IMMOBILIARE'}));});
test('lead e consulenza di colleghi della stessa rete si incrociano una sola volta',()=>{const leads=[{name:'Mario Rossi',consultantUid:'responsabile'}],p={id:'p',consulente_uid:'collaboratore',cliente_nome:'Mario',cliente_cognome:'Rossi',tipo_fonte_pratica:'DIRETTA'},profiles={collaboratore:{responsabile_uid:'responsabile'}};const result=r.reconcile(leads,[p],profiles);assert.equal(result.linked.get(0).id,'p');assert(result.linkedPracticeIds.has('p'));assert.equal(r.reconcile(leads,[p],{}).linked.size,0);});
test('attribuzione esplicita al collega collega il lead e mantiene le ambiguità',()=>{const leads=[{name:'Mario Rossi',consultantUid:'b'}],p={id:'p',consulente_uid:'a',collega_segnalato_uid:'b',cliente_nome:'Mario',cliente_cognome:'Rossi'};assert.equal(r.reconcile(leads,[p]).linked.get(0).id,'p');const collision=r.reconcile(leads,[p,{...p,id:'p2'}]);assert(collision.ambiguousLeadIndices.has(0));assert.equal(collision.linked.size,0);});
test('conversione per provenienza esclude i casi ambigui dal numeratore',()=>{assert.deepEqual(r.conversions([{source:'Professionecasa',matchStatus:'collegata'},{source:'Professionecasa',matchStatus:'non_collegata'},{source:'Professionecasa',matchStatus:'da_verificare'},{source:'Diretto',matchStatus:'diretta'}]),{Professionecasa:{leads:3,consultations:1,ambiguous:1},Diretto:{leads:1,consultations:1,ambiguous:0}});});

test('un collegamento confermato prevale su un omonimo e resta nel perimetro del cruscotto', () => {
  const identity = {name: 'Maria Rossi', email: 'maria@example.test', phone: '3331234567'};
  const confirmed = {...identity, consultantUid: 'a', practiceLink: {id: 'p2', ...identity}};
  const practices = [
    {id: 'p1', consulente_uid: 'a', cliente_nome_completo: 'Maria Rossi'},
    {id: 'p2', consulente_uid: 'a', cliente_email: 'MARIA@example.test'},
  ];
  assert.equal(r.reconcile([confirmed], practices).linked.get(0).id, 'p2');
  assert.equal(r.reconcile([confirmed], practices.slice(0, 1)).linked.size, 0);
  assert.equal(r.confirmedPracticeId({...confirmed, email: 'changed@example.test'}), '');
});

test('più lead già confermati sullo stesso fascicolo contano una volta', () => {
  const identity = {name: 'Maria Rossi'};
  const lead = (id, day) => ({...identity, crmId: id,
    received: new Date(day), practiceLink: {id: 'p', ...identity}});
  const older = lead('old', '2026-01-01');
  const newer = lead('new', '2026-02-01');
  const practice = {id: 'p'};
  assert.deepEqual([...r.reconcile([older, newer], [practice]).linked.keys()], [1]);
  assert.deepEqual([...r.reconcile([older, newer], [{...practice, crm_lead_id: 'old'}]).linked.keys()], [0]);
  assert.equal(r.confirmedPracticeId({...newer, practiceReview: true}), '');
});

test('la sede Professionecasa usa la convenzione e conserva le provenienze senza sede', () => {
  const {displaySource} = require('../functions/src/lead-display');
  assert.equal(displaySource({source: 'PROFESSIONECASA', convention: 'FEOLA MARCO SRL (SanNicolaLaStrada)'}), 'Professionecasa San Nicola');
  assert.equal(displaySource({source: 'PROFESSIONECASA', convention: 'Astarita Maurizio (VITULAZIO)'}), 'Professionecasa Vitulazio');
  assert.equal(displaySource({source: 'PROFESSIONECASA', convention: 'PROFESSIONECASA SPA (NETWORK)'}), 'Professionecasa');
});
