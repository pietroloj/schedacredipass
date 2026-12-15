'use strict';
const {subjects}=require('./mail-policy');
const {displaySource}=require('./lead-display');
function norm(value){return String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim().replace(/\s+/g,' ');}
function nameKey(value){const parts=norm(value).split(' ').filter(Boolean);return parts.length>=2?parts.sort().join(' '):'';}
function names(p){const result=subjects(p).map(x=>nameKey(`${x.n} ${x.c}`));for(const key of ['cliente_nome_completo','cliente2_nome_completo','nome_cognome','nomeCompleto','nominativo'])result.push(nameKey(p[key]));return [...new Set(result.filter(Boolean))];}
function owner(p){return String(p.consulente_uid||p.workspace_uid||p.owner_uid||p.assegnato_a_uid||'').trim();}
function sameNetwork(a,b,profiles={}){if(!a||!b)return false;if(a===b)return true;const x=profiles[a]||{},y=profiles[b]||{},xm=String(x.responsabile_uid||''),ym=String(y.responsabile_uid||'');return xm===b||ym===a||!!(xm&&xm===ym)||(Array.isArray(x.collaboratori_visibili)&&x.collaboratori_visibili.includes(b))||(Array.isArray(y.collaboratori_visibili)&&y.collaboratori_visibili.includes(a));}
function explicitDirect(p){return String(p.tipo_fonte_pratica||'').trim().toUpperCase()==='DIRETTA'||(!p.tipo_fonte_pratica&&String(p.provenienza?.categoria||'').trim().toLowerCase()==='diretto');}
function agencyKey(value){return norm(value).replace(/\s/g,'');}
function agency(p){const isAgency=String(p.tipo_fonte_pratica||'').toUpperCase()==='AGENZIA_IMMOBILIARE'||String(p.provenienza?.categoria||'').toLowerCase()==='agenzia_immobiliare';return isAgency?String(p.segnalatore_riferimento||p.provenienza?.agenziaNome||'').trim():'';}
function email(value) {
  const clean = String(value || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean) ? clean : '';
}
function phone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  const local = digits.replace(/^(?:0039|39)(?=\d{9,11}$)/, '');
  return /^\d{8,15}$/.test(local) ? local : '';
}
function leadIdentity(lead) {
  return [nameKey(lead.name), email(lead.email), phone(lead.phone)];
}
function practiceIdentity(practice) {
  return [
    names(practice),
    [practice.cliente_email, practice.cliente2_email, practice.email_cliente].map(email),
    [practice.cliente_cell, practice.cliente2_cell, practice.cliente_telefono, practice.cliente2_telefono].map(phone),
  ];
}
function identityMatches(lead, practice) {
  const identity = practiceIdentity(practice);
  const contact = leadIdentity(lead);
  return ['nome e cognome', 'email', 'telefono'].filter((_, index) => {
    const value = contact[index];
    return value && identity[index].includes(value);
  });
}
function confirmedPracticeId(lead) {
  const link = lead.practiceLink;
  return !lead.practiceReview && link?.id && ['name', 'email', 'phone'].every(key => (lead[key] ?? '') === (link[key] ?? '')) ? link.id : '';
}
const startedStates = new Set([
  'attesa_documenti', 'in_verifica', 'istruttoria', 'in_istruttoria', 'integrazione_documenti',
  'caricato_banca', 'in_lavorazione', 'valutazione_reddituale', 'integrazione_banca',
  'voucher_approvato', 'deliberata', 'delibera_reddituale_ok', 'delibera_reddituale_ko', 'attesa_perizia',
  'perizia_in_corso', 'perizia_ok', 'perizia_ko', 'attesa_documentazione_notarile',
  'pre_stipula', 'chiamata_atto', 'stipulato', 'stipulata',
]);
function practiceStarted(practice) {
  const bankNumber = String(practice?.numero_pratica_banca || '').trim();
  return startedStates.has(String(practice?.stato_pratica || '').trim().toLowerCase())
    || /\d/.test(bankNumber);
}
function reconcile(leads, practices, profiles = {}) {
  const practicesById = new Map(practices.map(practice => [practice.id, practice]));
  const confirmedIds = leads.map(confirmedPracticeId);
  const preferredConfirmed = new Map();
  confirmedIds.forEach((id, index) => {
    const practice = practicesById.get(id);
    if (!practice) return;
    const previous = preferredConfirmed.get(id);
    const lead = leads[index];
    const current = leads[previous];
    const savedId = practice.crm_lead_id;
    const isSaved = candidate => Boolean(savedId && (candidate?.crmId || candidate?.leadId) === savedId);
    if (!current || (isSaved(lead) && !isSaved(current))
      || (isSaved(lead) === isSaved(current)
        && (lead.received?.getTime?.() || 0) > (current.received?.getTime?.() || 0))) {
      preferredConfirmed.set(id, index);
    }
  });
  const reserved = new Set(preferredConfirmed.keys());
  const identities = [new Map(), new Map(), new Map()];
  for (const practice of practices) {
    if (reserved.has(practice.id)) continue;
    practiceIdentity(practice).forEach((values, index) => {
      for (const value of new Set(values.filter(Boolean))) {
        const entries = identities[index].get(value) || [];
        entries.push(practice);
        identities[index].set(value, entries);
      }
    });
  }
  const possible = leads.map((lead, index) => {
    if (confirmedIds[index]) return preferredConfirmed.get(confirmedIds[index]) === index
      ? [practicesById.get(confirmedIds[index])] : [];
    const uid = String(lead.consultantUid || '');
    if (!uid) return [];
    const candidates = new Set(leadIdentity(lead).flatMap((value, index) => identities[index].get(value) || []));
    return [...candidates].filter(practice =>
      sameNetwork(uid, owner(practice), profiles) || String(practice.collega_segnalato_uid || '') === uid
    );
  });
  const frequency = new Map();
  for (const list of possible) for (const practice of list) {
    frequency.set(practice.id, (frequency.get(practice.id) || 0) + 1);
  }
  const linked = new Map(), ambiguous = new Set(), ambiguousLeadIndices = new Set();
  possible.forEach((list, index) => {
    if (list.length === 1 && frequency.get(list[0].id) === 1) linked.set(index, list[0]);
    else if (list.length) {
      ambiguousLeadIndices.add(index);
      for (const practice of list) ambiguous.add(practice.id);
    }
  });
  const linkedPracticeIds = new Set([...linked.values()].map(practice => practice.id));
  return {linked, ambiguous, ambiguousLeadIndices, linkedPracticeIds};
}
function agencyCounts(leads,practices,profiles={}){const groups=new Map(),counts={};for(const lead of leads){const label=displaySource(lead),key=agencyKey(label);if(!key||label==='Da verificare'||!lead.consultantUid)continue;if(!groups.has(label))groups.set(label,new Set());groups.get(label).add(String(lead.consultantUid));}for(const [label,owners] of groups)counts[label]=practices.filter(p=>[...owners].some(uid=>sameNetwork(uid,owner(p),profiles)||String(p.collega_segnalato_uid||'')===uid)&&agencyKey(agency(p))===agencyKey(label)).length;return counts;}
function conversions(items){const result={};for(const item of items){const metric=result[item.source]||(result[item.source]={leads:0,consultations:0,ambiguous:0});metric.leads++;if(item.matchStatus==='collegata'||item.matchStatus==='diretta')metric.consultations++;if(item.matchStatus==='da_verificare')metric.ambiguous++;}return result;}
module.exports={norm,nameKey,names,owner,sameNetwork,explicitDirect,agency,reconcile,agencyCounts,conversions,identityMatches,confirmedPracticeId,practiceStarted};
