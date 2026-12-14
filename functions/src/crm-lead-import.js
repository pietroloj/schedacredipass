'use strict';

const admin = require('firebase-admin');
const {onCall, HttpsError} = require('firebase-functions/v2/https');
const XLSX = require('xlsx');
const {nameKey} = require('./lead-reconciliation');

const collection = 'crm_leads_2026';
const maxFileBytes = 4 * 1024 * 1024;
const maxRows = 25000;
const requiredHeaders = ['IdLead','CognomeNome','DataCreazione','ST_Stato','ST_DataUltimoCambioStato','Referente'];
const clean = value => String(value ?? '').trim();

function stamp(value, date1904 = false) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    const parsed = XLSX.SSF.parse_date_code(value,{date1904});
    if (!parsed) return '';
    const pad = part => String(part).padStart(2,'0');
    return `${parsed.y}-${pad(parsed.m)}-${pad(parsed.d)}T${pad(parsed.H)}:${pad(parsed.M)}:${pad(parsed.S)}`;
  }
  const text = clean(value);
  const compact = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})$/.exec(text);
  if (compact) return `${compact[1]}-${compact[2]}-${compact[3]}T${compact[4]}:${compact[5]}:${compact[6]}`;
  const italian = /^(\d{2})\/(\d{2})\/(\d{4})(?:[ T·]+(\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(text);
  if (italian) return `${italian[3]}-${italian[2]}-${italian[1]}T${italian[4] || '00'}:${italian[5] || '00'}:${italian[6] || '00'}`;
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(text) ? text : '';
}

function showDate(value) {
  return value.slice(0,10).split('-').reverse().join('/');
}

function parseExport(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > maxFileBytes) throw new Error('Il file supera 4 MB.');
  const book = XLSX.read(bytes,{type:'buffer',sheetRows:maxRows+2,cellFormula:false,cellHTML:false});
  const sheet = book.Sheets.Risultati || book.Sheets[book.SheetNames[0]];
  if (!sheet) throw new Error('Il file non contiene un foglio.');
  const rows = XLSX.utils.sheet_to_json(sheet,{header:1,defval:'',raw:true,blankrows:false});
  if (rows.length > maxRows+1) throw new Error('Il file supera 25.000 righe.');
  const header = (rows.shift() || []).map(clean);
  if (!requiredHeaders.every(key => header.includes(key))) throw new Error('Il file non corrisponde all’export Lead di Credipass.');
  const date1904 = Boolean(book.Workbook?.WBProps?.date1904);
  const leads = new Map();
  for (const row of rows) {
    const fields = Object.fromEntries(header.map((key,i)=>[key,row[i]]));
    const createdKey = stamp(fields.DataCreazione,date1904);
    const id = clean(fields.IdLead);
    if (!/^\d{1,20}$/.test(id) || !createdKey) throw new Error('ID lead o data di creazione non validi nel file.');
    if (!createdKey.startsWith('2026-')) continue;
    if (leads.has(id)) throw new Error('Il file contiene ID lead duplicati.');
    const changedAt = stamp(fields.ST_DataUltimoCambioStato,date1904);
    const recall = stamp(fields.REC_Data,date1904);
    const name = clean(fields.CognomeNome);
    if (!name || name.length>150 || !changedAt) throw new Error('Nominativo o data di cambio stato non validi.');
    leads.set(id,{
      id,createdKey,changedAt,name,rawState:clean(fields.ST_Stato),receivedBy:clean(fields.Referente),
      phone:clean(fields.Tel_Cellulare),email:clean(fields.Email),source:clean(fields.Canale)||'—',
      subchannel:clean(fields.Sottocanale)||'—',city:[fields.RES_Comune,fields.RES_Prov].map(clean).filter(Boolean).join(' ')||'—',
      product:clean(fields.TipoDiPratica)||'—',agency:clean(fields.Agenzia)||'—',network:clean(fields.Network)||'—',
      convention:clean(fields.Conv)||'—',amount:Number.isFinite(fields.RICH_Importo)?fields.RICH_Importo:null,
      when:recall?showDate(recall).slice(0,5)+', '+recall.slice(11,16):'',
      order:recall?(Date.parse(recall+'Z')-Date.UTC(2026,10,28))/28800000:null
    });
  }
  return [...leads.values()];
}

function details(row) {
  const {id,changedAt,rawState,receivedBy,createdKey, ...rest}=row;
  return rest;
}

function mergeLead(old,row,resolved,now,replaceRecalls = false) {
  const seenAt = old?.credipassStatusAt || stamp(old?.events?.find(e=>e.type==='Ultimo cambio stato da Credipass')?.date) || '';
  const event = (type,body,date) => ({type,body,author:'Import Credipass',date});
  const data = details(row);
  const externalState = row.rawState || 'Nuovo';
  if (!old) return {
    kind:'created', patch:{
      ...data,id:Number(row.id),external:row.id,imported:true,link:'',appointment:'—',preference:'—',
      owner_uid:resolved.id,received_uid:resolved.id,owner:resolved.label,receivedBy:resolved.label,
      rawState:row.rawState,created:showDate(row.createdKey),createdKey:row.createdKey,
      credipassStatusAt:row.changedAt,credipassSnapshot:data,
      events:[event('Stato iniziale da Credipass',externalState,showDate(row.changedAt)+' · '+row.changedAt.slice(11,16)),
        event('Lead ricevuto','Data di creazione da Credipass.',showDate(row.createdKey)+' · '+row.createdKey.slice(11,16))]
    }
  };
  if (row.changedAt<seenAt || (row.changedAt.slice(0,16)===seenAt.slice(0,16)&&!old.credipassStatusAt&&row.rawState!==old.rawState)) return {kind:'stale'};
  const patch={};
  if (row.changedAt>seenAt) patch.credipassStatusAt=row.changedAt;
  if (row.rawState!==old.rawState&&row.changedAt>seenAt) {
    patch.rawState=row.rawState;
    patch.crmState=null;
    patch.events=[event('Cambio stato Credipass',`${old.rawState||'Nuovo'} → ${externalState} · ${showDate(row.changedAt)} ${row.changedAt.slice(11,16)}`,now),...(old.events||[])];
  }
  let nextOwner=old.owner_uid;
  if (old.received_uid!==resolved.id&&row.changedAt>seenAt) {
    patch.received_uid=resolved.id;
    patch.receivedBy=resolved.label;
    if (old.owner_uid===old.received_uid) {
      nextOwner=resolved.id;
      patch.owner_uid=resolved.id;
      patch.owner=resolved.label;
    }
  }
  if (nextOwner!==old.owner_uid) {
    patch.practiceLink=null;
    patch.practiceCandidate=null;
    patch.practiceReview=false;
  }
  const recallUnchanged=old.credipassSnapshot&&old.when===old.credipassSnapshot.when&&old.order===old.credipassSnapshot.order;
  if (replaceRecalls || recallUnchanged || (!old.when&&old.credipassSnapshot===undefined)) {
    if(old.when!==data.when||old.order!==data.order)Object.assign(patch,{when:data.when,order:data.order});
  }
  for (const [key,value] of Object.entries(data)) {
    if(key==='when'||key==='order')continue;
    if (value!=='' && value!=='—' && value!==null && (old[key]===''||old[key]==='—'||old[key]===null||old[key]===undefined||old.credipassSnapshot?.[key]===old[key])) {
      if (old[key]!==value)patch[key]=value;
    }
  }
  const previous=old.credipassSnapshot;
  if (!previous||Object.entries(data).some(([key,value])=>previous[key]!==value))patch.credipassSnapshot=data;
  return Object.keys(patch).length?{kind:'updated',patch}:{kind:'unchanged'};
}

const importOptions = {region:'us-central1',timeoutSeconds:540,memory:'1GiB'};

function reconcileProvenance(old, row) {
  const patch = {};
  const snapshot = {...old.credipassSnapshot};
  for (const key of ['source','subchannel','convention','agency','network']) {
    const value = row[key];
    if (!value || value === '—') continue;
    if (!old[key] || old[key] === '—' || old.credipassSnapshot?.[key] === old[key]) {
      if (value !== old[key]) patch[key] = value;
    }
    snapshot[key] = value;
  }
  if (Object.keys(patch).length) patch.credipassSnapshot = snapshot;
  return patch;
}

async function importCredipassLeads(request, sourceOnly) {
  if (!request.auth?.uid) throw new HttpsError('unauthenticated','Accesso richiesto.');
  const db=admin.firestore(),uid=request.auth.uid;
  const profiles=await db.collection('consulenti').get();
  const caller=profiles.docs.find(doc=>doc.id===uid)?.data();
  if (!caller||caller.attivo===false||!['consulente','responsabile','segreteria', ...(sourceOnly ? ['admin'] : [])].includes(caller.ruolo)) {
    throw new HttpsError('permission-denied','Il profilo non è abilitato a importare lead.');
  }
  const replaceRecalls = !sourceOnly && request.data?.replaceRecalls === true;
  if (replaceRecalls && caller.permessi?.gestisce_reminder === false) {
    throw new HttpsError('permission-denied','Il profilo non è abilitato a modificare i richiami.');
  }
  const scope=new Set(caller.ruolo!=='consulente'&&Array.isArray(caller.collaboratori_visibili)?caller.collaboratori_visibili:[]);
  if(caller.ruolo!=='segreteria')scope.add(uid);
  else scope.delete(uid);
  const people=new Map();
  for(const doc of profiles.docs){
    const p=doc.data();
    if(!scope.has(doc.id)||p.attivo===false||!['consulente','responsabile'].includes(p.ruolo))continue;
    const label=[p.nome,p.cognome].filter(Boolean).join(' ');
    const key=nameKey(label);
    if(key)people.set(key,people.has(key)?null:{id:doc.id,label});
  }
  const file=request.data?.file;
  if(typeof file!=='string'||file.length>Math.ceil(maxFileBytes/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(file)){
    throw new HttpsError('invalid-argument','Seleziona un export XLS o XLSX fino a 4 MB.');
  }
  let rows;
  try{rows=parseExport(Buffer.from(file,'base64'))}catch(error){throw new HttpsError('invalid-argument',error.message);}
  const counts={created:0,updated:0,unchanged:0,stale:0,skipped:0};
  const now=new Intl.DateTimeFormat('it-IT',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Rome'}).format(new Date());
  for(let i=0;i<rows.length;i+=30){
    const processed=await Promise.all(rows.slice(i,i+30).map(async row=>{
      const resolved=people.get(nameKey(row.receivedBy));
      if(!sourceOnly && !resolved)return 'skipped';
      const ref=db.collection(collection).doc(row.id);
      return db.runTransaction(async tx=>{
        const old=(await tx.get(ref)).data();
        if(old && caller.ruolo !== 'admin' && !scope.has(old.owner_uid))return 'skipped';
        if (sourceOnly) {
          if (!old) return 'skipped';
          if (nameKey(old.name) !== nameKey(row.name)) return 'skipped';
          const patch = reconcileProvenance(old,row);
          if (!Object.keys(patch).length) return 'unchanged';
          tx.update(ref,patch);
          return 'updated';
        }
        const result=mergeLead(old,row,resolved,now,replaceRecalls);
        if(result.patch)tx.set(ref,result.patch,{merge:true});
        return result.kind;
      });
    }));
    for(const kind of processed)counts[kind]++;
  }
  return counts;
}
exports.importaLeadCredipass2026 = onCall(importOptions, request => importCredipassLeads(request,false));
exports.aggiornaProvenienzeLeadCredipass = onCall(importOptions, request => importCredipassLeads(request,true));
exports.reconcileProvenance = reconcileProvenance;

exports.parseExport=parseExport;
exports.mergeLead=mergeLead;
