/* Operational entry point. Uses existing authorization, records and write workflows. */
(()=>{'use strict';
const db=window.CREDIPASS_FIREBASE.db,fn=window.CREDIPASS_FIREBASE.functions;
let session,practices=[],selected=null,thread=[],threadNext=null,busy=false;
const $=id=>document.getElementById(id);
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const label=s=>window.CredipassStates?.[s]?.label||String(s||'Non indicato').replace(/_/g,' ');
const name=p=>p.cliente_nome_completo||[p.cliente_nome,p.cliente_cognome].filter(Boolean).join(' ')||p.nomeCliente||p.id;
const dashboard=(id,anchor='')=>'/main/dashboard-consulente.html?id='+encodeURIComponent(id)+(anchor?'#'+anchor:'');
const mail=(id,emailId)=>'/main/mail-view.html?practiceId='+encodeURIComponent(id)+'&emailId='+encodeURIComponent(emailId);
const date=value=>{try{const d=value?.toDate?value.toDate():new Date(value?._seconds!=null?value._seconds*1000:value?.seconds!=null?value.seconds*1000:value);return isNaN(d)?'Data non disponibile':d.toLocaleString('it-IT')}catch{return 'Data non disponibile'}};
const array=x=>Array.isArray(x)?x:[];
function error(e){$('message').innerHTML='<div class="note" style="color:#a13f32" role="alert">'+escape(e.message||'Caricamento non riuscito. Riprova.')+'</div>'}
async function load(){if(busy)return;busy=true;$('refresh').disabled=true;$('message').textContent='';try{
 session=session||await CredipassAuth.guard();if(!session?.user)throw Error('Accesso richiesto.');
 $('account').textContent=[session.profile?.nome,session.profile?.cognome].filter(Boolean).join(' ')||session.user.email||'Consulente';
 const id=new URLSearchParams(location.search).get('id');
 if(id){const result=await fn.httpsCallable('leggiEmailTimeline')({practiceId:id});selected={...result.data.practice,id};thread=result.data.thread||[];threadNext=result.data.threadNext;renderPractice();}
 else{selected=null;practices=await CredipassStudioVisibility.load(db,session);renderHome();}
 }catch(e){$('view').innerHTML='';selected=null;thread=[];error(e);$('subtitle').textContent='I dati non sono stati caricati. Premi Aggiorna dati per riprovare.';}finally{busy=false;$('refresh').disabled=false}}
function renderHome(){
 const requiring=practices.filter(p=>array(p.documenti_richiesti_portale).length),states={};
 practices.forEach(p=>{const key=label(p.stato_pratica);states[key]=(states[key]||0)+1});
 const storageKey='credipass:completed-tasks:'+session.user.uid;
 let completed={};
 try{completed=JSON.parse(window.localStorage?.getItem(storageKey)||'{}')||{};}catch{}
 const tasks=[];const now=Date.now();for(const p of practices){const missing=array(p.documenti_richiesti_portale).filter(x=>typeof x==='string'&&x.trim()).map(x=>x.replace(/^doc_/,'' )).filter(x=>x!=='ctc'&&p['doc_'+x]!==true);const versions=array(p.documenti_versione_richiesta);if((missing.length||versions.length)&&!['stipulato','rinunciata'].includes(p.stato_pratica))tasks.push({p,title:'Documenti da completare',description:`${missing.length} mancanti · ${versions.length} nuove versioni richieste. Verifica nel fascicolo.`,tag:'Documenti',key:JSON.stringify(['docs',missing.sort(),versions.map(v=>JSON.stringify(v)).sort()]),target:dashboard(p.id,'documentiArea'),priority:2});for(const appointment of array(p.appuntamenti_cliente_log)){const when=Number(appointment.data_ms)||0;const d=new Date(when),today=new Date(now);if(when&&appointment.stato!=='annullato'&&d.toDateString()===today.toDateString())tasks.push({p,title:'Appuntamento di oggi',description:[date(when),appointment.tipo,appointment.luogo].filter(Boolean).join(' · '),tag:'Oggi',key:JSON.stringify(['appointment',appointment.id||'',when,appointment.tipo,appointment.luogo]),target:dashboard(p.id,'appuntamentoClienteData'),priority:1});}const due=p.stato_reminder_data?.toMillis?.()||p.stato_reminder_data?.seconds*1000||Date.parse(p.stato_reminder_data)||0;if(p.stato_reminder_attivo&&due&&due<=now+86400000)tasks.push({p,title:due<now?'Promemoria scaduto':'Promemoria entro 24 ore',description:'Scadenza: '+date(due),tag:due<now?'Scaduto':'In scadenza',key:'reminder:'+due,target:dashboard(p.id,'statoPraticaSelect'),priority:0});const stamp=p.stato_pratica_aggiornato_il?.toMillis?.()||p.stato_pratica_aggiornato_il?.seconds*1000||0;if(stamp&&now-stamp>7*86400000&&!['stipulato','rinunciata'].includes(p.stato_pratica))tasks.push({p,title:'Verifica pratica senza cambio di stato',description:`Ultimo cambio stato: ${date(stamp)}. Controlla attività e prossimo passo.`,tag:'stale',key:'stale:'+stamp,target:dashboard(p.id),priority:3});if(p.stato_pratica==='da_istruire')tasks.push({p,title:'Avvia la pratica',description:'Verifica i dati e definisci il prossimo passo nel fascicolo.',tag:'Da avviare',key:'start:'+stamp,target:dashboard(p.id,'statoPraticaSelect'),priority:2});}tasks.sort((a,b)=>a.priority-b.priority);
 const taskKey=t=>JSON.stringify([t.p.id,t.key]);
 const pending=()=>tasks.filter(t=>!Object.hasOwn(completed,taskKey(t)));
 $('title').textContent='Buongiorno'+(session.profile?.nome?', '+session.profile.nome:'')+'.';
 $('subtitle').textContent='Le tue pratiche e i prossimi passi, nello stesso spazio.';
 $('view').innerHTML=`<div class="stats"><div class="stat"><span class="dot"></span><small>ATTIVITÀ DA VERIFICARE</small><strong id="openTaskCount">${pending().length}</strong><small>Scadenze e verifiche aperte</small></div><div class="stat"><small>PRATICHE ASSEGNATE</small><strong>${practices.length}</strong><small>Visibili per il tuo account</small></div><div class="stat"><small>DOCUMENTI RICHIESTI</small><strong>${practices.reduce((n,p)=>n+array(p.documenti_richiesti_portale).length,0)}</strong><small>La ricezione va verificata nel fascicolo</small></div><div class="stat"><small>EMAIL DA VERIFICARE</small><strong style="font-size:19px;margin:17px 0">Apri la coda</strong><a class="link" href="/main/email-da-associare.html">Vai ai messaggi →</a></div></div>
 <div class="grid"><section><div class="card"><div class="card-head"><h2>Il prossimo passo</h2><span class="pill gray" id="taskSummary">${pending().length} da fare</span></div><div class="tabs"><label for="taskFilter">Mostra</label><select id="taskFilter" aria-label="Filtra attività"><option value="all">Da fare</option><option value="urgent">Scadute e in scadenza</option><option value="today">Appuntamenti di oggi</option><option value="docs">Documenti</option><option value="stale">Pratiche ferme</option><option value="start">Da avviare</option><option value="done">Completate</option></select><a class="tab" href="/main/email-da-associare.html">Email da associare</a></div><div id="taskRows"></div></div>
 <div class="card"><div class="card-head"><h2>I tuoi fascicoli</h2><input id="search" class="search" placeholder="Cerca cliente o stato" aria-label="Cerca cliente o stato"></div><div class="tabs"><button class="tab active" id="all">Tutti</button><button class="tab" id="requested">Con richieste documentali</button></div><div id="rows"></div></div></section>
 <aside><div class="card"><div class="card-head"><h2>Avanzamento delle tue pratiche</h2><span class="pill gray">Dati reali</span></div>${Object.entries(states).map(([k,n])=>`<div class="minirow"><span>${escape(k)}</span><b>${n} pratiche</b></div><div class="line"><span style="width:${100*n/Math.max(practices.length,1)}%"></span></div>`).join('')||'<p class="sub">Nessuna pratica assegnata.</p>'}<a href="/main/ricerca-clienti.html" class="link">Apri archivio e visibilità di gruppo →</a></div>
 <div class="card"><h2>La tua posta</h2><div id="syncState" class="sync" role="status">Verifica del collegamento…</div><p class="sub" style="font-size:11px;margin-top:15px">Il pulsante Aggiorna dati rilegge questo riepilogo. La sincronizzazione Gmail è gestita sul server.</p><a class="btn wide" href="/main/gmail-connection.html">Impostazioni e collegamento Gmail</a></div></aside></div>`;
 const taskFilter=$('taskFilter');
 function renderTasks(){
   const choice=taskFilter.value||'all';
   const open=pending();
   $('openTaskCount').textContent=open.length;
   $('taskSummary').textContent=open.length+' da fare';
   const archived=choice==='done';
   const visible=archived ? Object.entries(completed).map(([key,t])=>{
     const practice=practices.find(p=>p.id===t.practiceId);
     return {...t,key,client:practice?name(practice):'',description:'Attività segnata come svolta'};
   }) : open
     .filter(t=>choice==='all'||choice==='urgent'&&t.priority===0||choice==='today'&&t.tag==='Oggi'
       ||choice==='docs'&&t.tag==='Documenti'||choice==='stale'&&t.tag==='stale'
       ||choice==='start'&&t.tag==='Da avviare')
     .map(t=>({...t,key:taskKey(t),practiceId:t.p.id,client:name(t.p),state:label(t.p.stato_pratica)}));
   const authorizedIds=new Set(practices.map(p=>p.id));
   $('taskRows').innerHTML=visible.filter(t=>authorizedIds.has(t.practiceId)).map(t=>`<div class="task">
     <div class="task-icon" aria-hidden="true">▤</div><div><h3>${escape(t.title)}</h3><p><strong>${escape(t.client)}</strong><br>${escape(t.description)}</p>
     <span class="pill amber">${escape(t.tag==='stale'?'Oltre 7 giorni':t.tag)}</span></div>
     <div class="task-actions"><a class="btn" href="${escape(dashboard(t.practiceId, String(t.target||'').split('#')[1]))}">Apri pratica →</a>
     <button type="button" class="btn done-action" data-task-key="${escape(t.key)}">${archived?'Riapri':'Segna svolta'}</button></div>
     </div>`).join('')||'<p class="empty">Nessuna attività per questo filtro.</p>';
 }
 $('taskRows').onclick=event=>{
   const button=event.target.closest('button[data-task-key]');
   if(!button)return;
   const key=button.dataset.taskKey;
   const next={...completed};
   if(Object.hasOwn(next,key))delete next[key];
   else{
     const item=tasks.find(t=>taskKey(t)===key);
     if(!item)return;
     // Keep only the task identity. The fascicolo remains the source of customer details.
     next[key]={practiceId:item.p.id,title:item.title,tag:item.tag,target:item.target};
   }
   try{
     if(!window.localStorage)throw Error('Archivio del browser non disponibile.');
     window.localStorage.setItem(storageKey,JSON.stringify(next));
     completed=next;
     renderTasks();
   }catch{error(Error('Impossibile salvare il completamento in questo browser.'));}
 };
 taskFilter.onchange=renderTasks;
 renderTasks();
 let onlyRequested=false;
 const render=()=>{const q=$('search').value.toLowerCase().trim();const list=practices.filter(p=>(!onlyRequested||array(p.documenti_richiesti_portale).length)&&(name(p)+' '+label(p.stato_pratica)).toLowerCase().includes(q));$('rows').innerHTML=list.map(p=>`<div class="task"><div class="task-icon">▤</div><div><h3>${escape(name(p))}</h3><p>${escape(label(p.stato_pratica))}</p><span class="pill gray">${array(p.documenti_richiesti_portale).length} richieste nel portale</span></div><a class="btn" href="/main/area-operativa.html?id=${encodeURIComponent(p.id)}">Apri fascicolo →</a></div>`).join('')||'<p class="empty">Nessuna pratica corrisponde alla selezione.</p>'};
 $('search').oninput=render;for(const [id,value]of [['all',false],['requested',true]])$(id).onclick=()=>{onlyRequested=value;$('all').classList.toggle('active',!value);$('requested').classList.toggle('active',value);render()};render();loadSync();
}
async function loadSync(){
 const box=$('syncState');if(!box)return;
 try{const r=await fn.httpsCallable('statoCollegamentoGmail')();const d=r.data||{};
 if(!d.connected){box.innerHTML='<strong>Collegamento da configurare</strong><p>'+escape(d.reconnectRequired?'È necessario ricollegare Gmail.':'Nessuna casella collegata.')+'</p>';return}
 box.innerHTML='<strong>'+escape(d.lastSyncOk===false?'Ultimo tentativo non riuscito':d.lastSyncOk===true?'Ultimo tentativo riuscito':'Casella collegata')+'</strong><p>'+escape(d.email||'')+'</p><p>Ultimo tentativo: '+escape(d.lastSyncAt?date(d.lastSyncAt):'non disponibile')+'</p>'+(d.lastSyncOk===false?'<p>'+escape(d.lastError||'Dettaglio errore non disponibile')+'</p>':'');
 }catch(e){box.textContent='Stato Gmail non disponibile: '+(e.message||'riprova aggiornando i dati.');}
}
function renderPractice(){const p=selected;$('title').textContent=name(p);$('subtitle').textContent='Stato, documentazione e conversazione della stessa pratica.';
 const requested=array(p.documenti_richiesti_portale),events=array(p.attivita_interne).slice().sort((a,b)=>String(b.creato_il||'').localeCompare(String(a.creato_il||''))).slice(0,30);
 $('view').innerHTML=`<div class="card"><div class="card-head"><h2>Fascicolo collegato</h2><span class="pill amber">${escape(label(p.stato_pratica))}</span></div><div class="facts"><div><small>CLIENTE</small><strong>${escape(name(p))}</strong></div><div><small>CONSULENTE</small><strong>${escape(p.consulente_nome||'Non indicato')}</strong></div><div><small>ULTIMO CAMBIO STATO</small><strong>${p.stato_pratica_aggiornato_il?escape(date(p.stato_pratica_aggiornato_il)):'Non disponibile'}</strong></div></div><a class="btn primary" href="${dashboard(p.id,'statoPraticaSelect')}">Aggiorna stato nella dashboard</a> <a class="btn" href="${dashboard(p.id)}">Apri dashboard completa</a> <a class="btn" href="/main/scheda-pratica.html?id=${encodeURIComponent(p.id)}">Scheda consulenza</a> <a class="btn" href="/main/scheda-pratica.html?id=${encodeURIComponent(p.id)}&download=1">Scarica scheda PDF</a></div><div class="grid"><section><div class="card"><div class="card-head"><h2>Documentazione del portale</h2><a class="link" href="${dashboard(p.id,'documentiArea')}">Verifica file →</a></div><p class="sub">Elenco richiesto al cliente. La presenza in questo elenco non indica se il file è già stato ricevuto o verificato.</p>${requested.map(d=>`<div class="doc"><strong>${escape(typeof d==='string'?label(d):d?.label||d?.nome||d?.id||'Documento')}</strong><span class="pill gray">Richiesto nel portale</span></div>`).join('')||'<p class="empty">Nessuna richiesta documentale salvata nel portale.</p>'}<a class="btn primary" href="${dashboard(p.id,'selectIntegrazione')}">Richiedi integrazioni al cliente</a></div><div class="card"><div class="card-head"><h2>Conversazione bancaria</h2><a class="link" href="${dashboard(p.id,'gmailIntegrationCard')}">Stato sync / sincronizza →</a></div><div id="mailRows"></div><button class="btn" id="more">Carica altre email</button></div></section><aside><div class="card"><div class="card-head"><h2>Storico interno</h2><a class="link" href="${dashboard(p.id,'notaInternaPratica')}">Aggiungi nota →</a></div>${events.map(e=>`<div class="event"><small>${escape(date(e.creato_il))}</small><p><strong>${escape(e.titolo||label(e.tipo))}</strong><br>${escape(e.descrizione||'')}</p></div>`).join('')||'<p class="sub">Nessuna attività interna registrata.</p>'}</div></aside></div>`;
 renderThread();$('more').onclick=async()=>{const b=$('more');b.disabled=true;try{const r=await fn.httpsCallable('leggiEmailTimeline')({practiceId:p.id,threadAfter:threadNext});thread.push(...(r.data.thread||[]));threadNext=r.data.threadNext;renderThread()}catch(e){error(e)}finally{b.disabled=false}};}
function renderThread(){$('mailRows').innerHTML=thread.map(m=>`<a class="message" href="${mail(selected.id,m.id)}"><b>${escape(m.oggetto||'(Senza oggetto)')}</b><small>${escape(array(m.mittente).join(', ')||m.direzione||'Email')} · ${escape(date(m.data))}</small><p>Leggi messaggio, allegati e analisi AI →</p></a>`).join('')||'<p class="empty">Nessuna email associata. Controlla lo stato della sincronizzazione nella dashboard.</p>';$('more').hidden=!threadNext;}
$('refresh').onclick=load;load();
})();
