const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const code=fs.readFileSync(path.join(__dirname,'../main/js/area-operativa.js'),'utf8');
async function boot(search='',deny=false,storage=new Map()){
 const nodes=new Map(),calls=[];const node=id=>{if(!nodes.has(id))nodes.set(id,{innerHTML:'',textContent:'',value:'',classList:{toggle(){}},disabled:false});return nodes.get(id)};
 const data={cliente_nome:'Test',cliente_cognome:'Cliente',consulente_nome:'Consulente',stato_pratica:'perizia',documenti_richiesti_portale:['cu',null],attivita_interne:[{titolo:'<script>evil</script>',creato_il:'2026-09-18',descrizione:'Nota reale'}]};
 const db = {collection: collection => ({
  where: (field, op, uid) => {
   calls.push({collection, field, op, uid});
   return {get: async () => ({docs: [{id: 'case', data: () => data}]})};
  }
 })};
 let denied=deny;
 const fn={httpsCallable:name=>async args=>{calls.push({name,args});if(name==='statoCollegamentoGmail')return {data:{connected:true,email:'test@example.com',lastSyncOk:false,lastError:'Errore simulato',lastSyncAt:'2026-09-18'}};if(denied)throw Error('Accesso negato');return {data:{practice:data,thread:[{id:args.threadAfter?'second':'first',oggetto:'Richiesta <img>',mittente:['bank@example.com'],data:'2026-09-18'}],threadNext:args.threadAfter?null:'first'}}}};
 const context={window:{CREDIPASS_FIREBASE:{db,functions:fn},localStorage:{getItem:key=>storage.get(key),setItem:(key,value)=>storage.set(key,value)}},document:{getElementById:node},location:{search},URLSearchParams,CredipassStudioVisibility:require('../main/js/studio-visibility'),CredipassAuth:{guard:async()=>({user:{uid:'owner'},profile:{nome:'Pietro'}})},console};
 vm.runInNewContext(code,context);await new Promise(r=>setImmediate(r));return {nodes,node,calls,setDenied:()=>denied=true};
}
test('home queries only assigned practices, filters real records',async()=>{const x=await boot();assert.equal(x.calls[0].uid,'owner');assert.equal(x.calls[0].field,'consulente_uid');assert.match(x.node('rows').innerHTML,/Test Cliente/);x.node('search').value='missing';x.node('search').oninput();assert.match(x.node('rows').innerHTML,/Nessuna pratica/)});
test('practice links preserve ID and existing actions; text escaped; pagination',async()=>{const x=await boot('?id=case');assert.equal(x.calls[0].args.practiceId,'case');assert.match(x.node('view').innerHTML,/dashboard-consulente.html\?id=case#selectIntegrazione/);assert.match(x.node('view').innerHTML,/&lt;script&gt;/);assert.match(x.node('mailRows').innerHTML,/emailId=first/);await x.node('more').onclick();assert.match(x.node('mailRows').innerHTML,/emailId=second/);assert.equal(x.node('more').hidden,true)});
test('denied reload removes previously rendered case',async()=>{const x=await boot('?id=case');x.setDenied();await x.node('refresh').onclick();assert.equal(x.node('view').innerHTML,'');assert.match(x.node('message').innerHTML,/Accesso negato/)});

test('home presents actual requests and honest Gmail failure',async()=>{const x=await boot();assert.match(x.node('view').innerHTML,/Il prossimo passo/);assert.match(x.node('view').innerHTML,/Avanzamento delle tue pratiche/);assert.match(x.node('syncState').innerHTML,/Ultimo tentativo non riuscito/);assert.match(x.node('syncState').innerHTML,/Errore simulato/)});
test('common consultant menu has separate operational entry and archive',()=>{const auth=fs.readFileSync(path.join(__dirname,'../main/auth-guard.js'),'utf8');assert.equal((auth.match(/href="\/main\/area-operativa.html"/g)||[]).length,1);assert.match(auth,/href="\/main\/ricerca-clienti.html"/);const archive=fs.readFileSync(path.join(__dirname,'../main/ricerca-clienti.html'),'utf8');assert(!archive.includes('Apri Area operativa'));});

test('il filtro attività mostra soltanto la categoria richiesta',async()=>{const x=await boot();x.node('taskFilter').value='docs';x.node('taskFilter').onchange();assert.match(x.node('taskRows').innerHTML,/Documenti da completare/);assert.match(x.node('taskRows').innerHTML,/1 mancanti/);x.node('taskFilter').value='today';x.node('taskFilter').onchange();assert.match(x.node('taskRows').innerHTML,/Nessuna attività/);});

test('un’attività svolta resta in Completate al ricaricamento e può essere riaperta', async () => {
  const storage=new Map();
  const x=await boot('',false,storage);
  const encoded=x.node('taskRows').innerHTML.match(/data-task-key="([^"]+)"/)[1];
  const key=encoded.replaceAll('&quot;','"');
  const event={target:{closest:()=>({dataset:{taskKey:key}})}};
  x.node('taskRows').onclick(event);
  assert.equal(x.node('openTaskCount').textContent,0);
  const y=await boot('',false,storage);
  assert.match(y.node('taskRows').innerHTML,/Nessuna attività/);
  y.node('taskFilter').value='done';
  y.node('taskFilter').onchange();
  assert.match(y.node('taskRows').innerHTML,/Riapri/);
  y.node('taskRows').onclick(event);
  assert.equal(y.node('openTaskCount').textContent,1);
});
