const {test}=require('node:test');const assert=require('node:assert/strict');const {metrics}=require('../functions/src/dashboard-metrics');
test('medie solo su passaggi datati e reminder effettivamente attivi',()=>{const p={data_consulenza:'01/01/2026',documentReminderAttivo:true,attivita_interne:[{stato:'attesa_documenti',creato_il:'2026-01-03T00:00:00Z'},{stato:'in_verifica',creato_il:'2026-01-06T00:00:00Z'}]};const r=metrics([p,{documentReminderAttivo:true,documentReminderPausa:true}]);assert.equal(r.reminders,1);assert.equal(r.intervals.collection.days,2);assert.equal(r.intervals.review.days,3);assert.equal(r.intervals.bank.days,null);});
test('date incoerenti non entrano nelle medie',()=>{const r=metrics([{data_consulenza:'2026-02-02',stato_pratica:'attesa_documenti',stato_pratica_aggiornato_il:'2026-02-01'}]);assert.equal(r.intervals.collection.count,0);});

test('misura dalla consulenza al primo esito e conserva i passaggi consecutivi', () => {
  const events = [
    {stato:'raccolta_documentale',creato_il:'2026-03-03T10:00:00Z'},
    {stato:'caricato_banca',creato_il:'2026-03-09T15:00:00Z'},
  ];
  const result = metrics([
    {data_consulenza:'2026-03-01',attivita_interne:events},
    {data_consulenza:'2026-03-02',attivita_interne:[{stato:'non_interessato',creato_il:'2026-03-03T10:00:00Z'}]},
    {createdAt:'2026-03-01',attivita_interne:events},
  ]);
  assert.equal(result.datedConsultations, 2);
  assert.deepEqual(result.transitions.find(t=>t.to==='non_interessato'),
    {from:'consulenza',to:'non_interessato',days:1,count:1,records:[{name:'',start:'2026-03-02',end:'2026-03-03',days:1}]});
  assert.deepEqual(result.transitions.find(t=>t.to==='caricato_banca'),
    {from:'raccolta_documentale',to:'caricato_banca',days:6,count:2,records:Array(2).fill({name:'',start:'2026-03-03',end:'2026-03-09',days:6})});
});
