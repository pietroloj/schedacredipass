const assert = require('node:assert/strict');
const fs = require('node:fs');
const {createRequire} = require('node:module');
const test = require('node:test');
const vm = require('node:vm');
const {practiceProgress, progressBySource} = require('../functions/src/practice-progress');

test('distinguishes confirmed conversion, portfolio, current stage and recorded dates', () => {
  const practice = {id: 'p1', data_consulenza: '12/12/2026', stato_pratica: 'perizia_ok',
    tipo_fonte_pratica: 'AGENZIA_IMMOBILIARE', segnalatore_riferimento: 'Professionecasa (Mondragone)',
    attivita_interne: [{stato: 'caricato_banca', creato_il: '2026-03-31T23:30:00Z'},
      {stato: 'perizia_in_corso', creato_il: '2026-04-04T10:00:00Z'},
      {stato: 'perizia_ok', creato_il: '2026-05-04T10:00:00Z'}]};
  const lead = {source: 'Professionecasa Mondragone', date: '2026-03-15T12:00:00Z'};
  const linked = {...lead, practiceId: 'p1', progress: practiceProgress(practice), confirmedLink: true};
  const items = [linked, linked, {...lead, practiceId:'p2', progress: practiceProgress(practice)},
    {...lead, matchStatus:'da_verificare'}, {...lead, matchStatus:'diretta'}];
  const [total, group] = progressBySource(items, [practice, practice], new Map());
  assert.equal(total.leads, 4);
  assert.equal(total.confirmed.consultations, 1);
  assert.equal(group.leads, 4);
  assert.equal(group.estimated, 1);
  assert.equal(group.review, 1);
  assert.equal(group.confirmed.consultations, 1);
  assert.equal(group.portfolio.total, 1);
  assert.deepEqual(group.portfolio.current, {perizia_ok: 1});
  assert.deepEqual(group.portfolio.reached, {documents:0, bank:1, appraisal:1, stipulated:0});
  assert.deepEqual(group.portfolio.trends.appraisal, {'2026-04':1});
  assert.deepEqual(group.portfolio.trends.bank, {'2026-04':1});
});

test('legacy markers and import time do not create an unrecorded consultation or a historical month', () => {
  const imported = practiceProgress({stato_pratica: 'caricato_banca',
    report_origin:{key:'report'}, stato_pratica_aggiornato_il:'2026-12-13T10:00:00Z'});
  assert.equal(imported.consultation, false);
  assert.equal(imported.started, true);
  assert.deepEqual(imported.reached, ['bank']);
  assert.deepEqual(imported.firstReached, {});
  assert.equal(practiceProgress({stato_pratica:'chiamata_atto'}).reached.includes('stipulated'), false);
});

test('batch import dates do not become historical milestone dates', () => {
  const importedAt = '2026-12-13T10:00:00Z';
  const base = {stato_pratica:'caricato_banca', report_origin:{importedAt},
    stato_pratica_aggiornato_il:importedAt,
    attivita_interne:[{tipo:'stato_automatico', stato:'caricato_banca', creato_il:'2026-12-13T10:00:01Z'}]};
  const imported = practiceProgress(base);
  assert.deepEqual(imported.reached, ['bank']);
  assert.deepEqual(imported.firstReached, {});
  assert.equal(imported.updatedIsImport, true);
  const later = practiceProgress({...base, stato_pratica:'perizia_ok',
    stato_pratica_aggiornato_il:'2026-12-16T10:00:00Z'});
  assert.deepEqual(later.firstReached, {appraisal:'2026-12'});
});
test('keeps direct practices, named referrals and agencies distinct', () => {
  const {practiceAttribution} = require('../functions/src/practice-progress');
  const linked = new Map([['p1', 'Diretto']]);
  assert.equal(practiceAttribution({id:'p1'},linked).category,'direct');
  assert.equal(practiceAttribution({provenienza:{categoria:'altro',altroDettaglio:'Diretto'}},new Map()).category,'unknown');
  assert.equal(practiceAttribution({id:'p1',tipo_fonte_pratica:'DIRETTA'},linked).category,'direct');
  assert.equal(practiceAttribution({id:'p1',tipo_fonte_pratica:'DIRETTA',
    provenienza:{categoria:'agenzia_immobiliare',agenziaNome:'Altra agenzia'}},linked).category,'direct');
  assert.deepEqual(practiceAttribution({tipo_fonte_pratica:'SEGNALATORE',segnalatore_riferimento:'Referente demo'},linked),
    {source:'Referente demo',category:'referrer',referrer:'Referente demo'});
  assert.equal(practiceAttribution({provenienza:{categoria:'agenzia_immobiliare',agenziaNome:'Agenzia demo'}},linked).category,'agency');
});

test('practice timeline enforces permissions and does not duplicate a retried note', async () => {
  const filename = require.resolve('../functions/src/practice-timeline');
  const use = createRequire(filename);
  const api = {};
  const data = {consulente_uid:'owner', attivita_interne:[{tipo:'stato_registrato',stato:'attesa_documenti',creato_il:'2026-03-10T12:00:00Z'}]};
  const snapshot = {exists:true,ref:{},data:()=>({...data,attivita_interne:[...data.attivita_interne]})};
  const permissions = [];
  const admin={firestore:()=>({runTransaction:handler=>handler({
    get:async()=>snapshot,
    update:(_, patch)=>data.attivita_interne.push(patch.attivita_interne),
  })})};
  admin.firestore.FieldValue={arrayUnion:entry=>entry,serverTimestamp:()=>0};
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),{exports:api,require:name=>{
    if (name==='firebase-functions/v2/https') return {onCall:(_,handler)=>handler,HttpsError:Error};
    if (name==='firebase-admin') return admin;
    if (name==='./operational-security') return {
      access:async(req,id,permission)=>{permissions.push(permission);if (req.denied) throw Error('Accesso non consentito');return snapshot;},
      staff:async()=>({ruolo:'consulente',nome_completo:'Consulente demo'}),
    };
    return use(name);
  }},{filename});
  const request = {auth:{uid:'owner'},data:{practiceId:'p1',note:'Nota interna di prova',requestId:'richiesta-stabile-1'}};
  await assert.rejects(api.addPracticeTimelineNote({...request,denied:true}), /Accesso non consentito/);
  const first = await api.addPracticeTimelineNote(request);
  const second = await api.addPracticeTimelineNote(request);
  assert.equal(first.entries.length,2);
  assert.equal(second.entries.length,2);
  assert.equal(second.entries[0].description,request.data.note);
  assert.equal((await api.readPracticeTimeline(request)).canWrite,true);
  assert(permissions.includes('modifica_timeline') && permissions.includes('vede_timeline'));
});

test('uses the saved current state even without a recorded historical step', () => {
  const {currentPracticeState} = require('../functions/src/practice-progress');
  for (const practice of [{stato_pratica:'Stipulata'}, {stato:'STIPULATO'},
    {stato_pratica:'non registrata',workflowStatus:'Rogito stipulato'}, {stato_pratica_label:'Stipulata'}]) {
    const progress = practiceProgress(practice);
    assert.equal(progress.current,'stipulato');
    assert.equal(progress.stateDate,'');
    assert.deepEqual(progress.firstReached,{});
  }
  assert.equal(currentPracticeState({stato_pratica:'pre_stipula',stato:'stipulato'}),'pre_stipula');
  assert.equal(currentPracticeState({stato_pratica:'non registrata'}),'da_verificare');
  assert.equal(currentPracticeState({stato_pratica:'NOFIN'}),'non_finanziabile');
});

test('excludes report alignment dates and uses the Rome day for recorded changes', () => {
  const update = '2026-03-31T23:15:00Z';
  assert.equal(practiceProgress({stato_pratica:'stipulato',stato_pratica_aggiornato_il:update}).stateDate,'2026-04-01');
  assert.equal(practiceProgress({stato_pratica:'stipulato',stato_pratica_aggiornato_il:update,
    report_alignment:{state:'stipulato',updatedAt:'2026-04-01T10:00:00Z'}}).stateDate,'');
});

test('counts CT as stipulated and groups Credipass while retaining the original lead label', () => {
  const {currentPracticeState, practiceAttribution} = require('../functions/src/practice-progress');
  const {displaySource} = require('../functions/src/lead-display');
  assert.equal(currentPracticeState({stato_pratica:'CT'}),'stipulato');
  for (const stato_pratica of ['CT-L', 'CT-NL', 'Pratica a contratto - CT-L', 'Pratica a contratto - CT-NL']) {
    assert.equal(currentPracticeState({stato_pratica}),'stipulato');
  }
  assert.equal(currentPracticeState({stato_pratica:'pre_stipula',stato:'CT'}),'pre_stipula');
  assert.equal(displaySource({source:'Sito Credipass Cqs',subchannel:'Adv'}),'Credipass');
  assert.equal(displaySource({source:'Sito Credipass Cqs',subchannel:'Adv'},{raw:true}),'Sito Credipass Cqs / Adv');
  assert.equal(practiceAttribution({provenienza:{categoria:'web',canaleWeb:'Web App Credipass'}},new Map()).source,'Credipass');
});

test('a CRM CT uses the latest manual status date before the imported date', () => {
  const {contractLead} = require('../functions/src/practice-progress');
  assert.deepEqual(contractLead({crmState:'CT', rawState:'CT', credipassStatusAt:'2026-10-12T09:00:00',
    events:[{type:'Nota interna',date:'15/12/26, 13:15'}, {type:'Cambio stato CRM',date:'14/12/26, 18:20'}]}),
  {stateDay:'2026-12-14'});
  assert.equal(contractLead({crmState:'PRA',rawState:'CT'}),null);
});
