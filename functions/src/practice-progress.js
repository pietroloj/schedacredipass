'use strict';

const {norm, practiceStarted} = require('./lead-reconciliation');
const {isCredipassSource} = require('./lead-display');
const {consultationDay} = require('./dashboard-period');
const {ms} = require('./dashboard-metrics');
const romeDay = new Intl.DateTimeFormat('sv-SE', {timeZone:'Europe/Rome'});
const romeCalendar = new Intl.DateTimeFormat('sv-SE', {timeZone:'Europe/Rome', year:'numeric', month:'2-digit'});

const stages = {
  documents: ['attesa_documenti', 'raccolta_documentale'],
  bank: ['caricato_banca'],
  appraisal: ['attesa_perizia', 'perizia_in_corso', 'perizia_ok', 'perizia_ko'],
  stipulated: ['stipulato', 'stipulata'],
};

const stateAliases = {
  ct:'stipulato', ct_l:'stipulato', ct_nl:'stipulato', ref_ct:'stipulato',
  pratica_a_contratto:'stipulato', pratica_a_contratto_ct:'stipulato',
  pratica_a_contratto_ct_l:'stipulato', pratica_a_contratto_ct_nl:'stipulato',
  contratto_chiuso_ref_ct:'stipulato', stipulata:'stipulato', rogito_stipulato:'stipulato', atto_stipulato:'stipulato',
  in_istruttoria:'istruttoria', in_istruttoria_banca:'valutazione_reddituale',
  in_attesa_documenti:'attesa_documenti', attesa_documentazione:'attesa_documenti',
  in_raccolta_documenti:'raccolta_documentale', in_raccolta_documentale:'raccolta_documentale',
  caricata_in_banca:'caricato_banca', caricato_in_banca:'caricato_banca',
  delibera_approvata:'deliberata', deliberato:'deliberata', delibera_ok:'deliberata',
  pre_rogito:'pre_stipula', nonfin:'non_finanziabile', nofin:'non_finanziabile',
  rinunciato:'rinunciata', sospeso:'sospesa',
};

function normalizeState(value) {
  const key = norm(typeof value === 'string' ? value : '').replace(/ /g, '_');
  return Object.hasOwn(stateAliases,key) ? stateAliases[key] : key;
}

function currentPracticeState(practice) {
  const fields = [practice.stato_pratica, practice.stato, practice.workflowStatus, practice.stato_pratica_label];
  for (const value of fields) {
    const state = normalizeState(value);
    if (state && !['da_verificare', 'non_registrato', 'non_registrata', 'non_definito', 'sconosciuto'].includes(state)) return state;
  }
  return fields.some(value => normalizeState(value)) ? 'da_verificare' : 'da_istruire';
}

function lastStateDay(value) {
  const local = typeof value === 'string' && value.match(/^(\d{4}-\d{2}-\d{2})(?:T\d{2}:\d{2}(?::\d{2})?)?$/);
  if (local) return require('./dashboard-period').day(local[1]);
  const short = typeof value === 'string' && value.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2})$/);
  if (short) return require('./dashboard-period').day(`${short[1]}/${short[2]}/20${short[3]}`);
  const timestamp = ms(value);
  return timestamp ? romeDay.format(new Date(timestamp)) : '';
}

function contractLead(lead) {
  const state = lead.crmState ?? lead.rawState;
  if (normalizeState(state) !== 'stipulato') return null;
  if (lead.crmState != null) {
    const latest = (Array.isArray(lead.events) ? lead.events : []).find(event => event.type === 'Cambio stato CRM');
    const date = latest?.date?.split(',')[0].trim();
    if (date) return {stateDay: lastStateDay(date)};
    if (normalizeState(lead.rawState) !== 'stipulato') return {stateDay: ''};
  }
  return {stateDay: lastStateDay(lead.credipassStatusAt)};
}

function practiceProgress(practice) {
  const current = currentPracticeState(practice);
  const events = Array.isArray(practice.attivita_interne) ? practice.attivita_interne : [];
  const contractDate = practice.crmContract ? practice.crmContract.stateDay : undefined;
  const evidence = new Set([current, ...events.map(event =>
    normalizeState(event?.stato || event?.meta?.stato)
  )]);
  const started = [...evidence].some(stato_pratica => practiceStarted({stato_pratica}));
  const importedAt = ms(practice.report_origin?.importedAt);
  const updatedAt = ms(practice.stato_pratica_aggiornato_il);
  const alignmentAt = ms(practice.report_alignment?.updatedAt);
  const closeToImport = time => importedAt && time && Math.abs(time - importedAt) < 15 * 60 * 1000;
  const datedStates = events.flatMap(event => {
    const state = normalizeState(event?.stato || event?.meta?.stato);
    const date = ms(event?.creato_il || event?.data_ms || event?.data);
    if (event?.tipo === 'stato_automatico' && closeToImport(date)) return [];
    return [[state, date]];
  });
  const updatedIsImport = Boolean(closeToImport(updatedAt));
  const isReportState = alignmentAt && alignmentAt > updatedAt && normalizeState(practice.report_alignment.state) === current;
  if (!isReportState && (!practice.report_origin || (importedAt && updatedAt > importedAt && !updatedIsImport))) {
    datedStates.push([current, updatedAt]);
  }
  const stateDate = contractDate ?? (!isReportState && !updatedIsImport && updatedAt
    && (!practice.report_origin || importedAt) && current !== 'da_verificare'
    ? romeDay.format(new Date(updatedAt)) : '');
  const firstReached = Object.fromEntries(Object.entries(stages).flatMap(([key, states]) => {
    const dates = datedStates.filter(([state, date]) => date && states.includes(state)).map(([, date]) => date);
    if (key === 'stipulated' && current === 'stipulato') {
      return stateDate ? [[key, stateDate.slice(0,7)]] : [];
    }
    return dates.length ? [[key, romeCalendar.format(new Date(Math.min(...dates)))]] : [];
  }));
  return {
    consultation: Boolean(consultationDay(practice) || practice.ultimo_aggiornamento_scheda
      || practice.scheda_consulenza_pdf_path || practice.scheda_consulenza_pdf_url),
    started,
    updatedIsImport: contractDate === undefined && updatedIsImport,
    stateDate,
    firstReached,
    current: current || 'da_verificare',
    reached: Object.keys(stages).filter(stage => stages[stage].some(state => evidence.has(state))),
  };
}

function summarizePractices(items) {
  const current = new Map();
  const reached = Object.fromEntries(Object.keys(stages).map(key => [key, 0]));
  const trends = Object.fromEntries(Object.keys(stages).map(key => [key, {}]));
  let consultations = 0;
  let started = 0;
  let open = 0;
  const closed = new Set(['stipulato', 'stipulata', 'rinunciata', 'rifiutata', 'declinata', 'annullata']);
  for (const item of items) {
    current.set(item.current, (current.get(item.current) || 0) + 1);
    consultations += Number(item.consultation);
    started += Number(item.started);
    if (!closed.has(item.current)) open++;
    for (const stage of item.reached) reached[stage]++;
    for (const [stage, month] of Object.entries(item.firstReached)) {
      trends[stage][month] = (trends[stage][month] || 0) + 1;
    }
  }
  return {total: items.length, consultations, started, open, current: Object.fromEntries(current), reached, trends};
}

function sourceCategory(label) {
  const source = norm(label);
  if (/^santucci tik ?tok$/.test(source)) return 'referrer';
  if (!source || source.includes('da verificare')) return 'unknown';
  if (/^dirett[oa]( |$)/.test(source)) return 'direct';
  if (/^(professione ?casa|agenzia immobiliare)( |$)/.test(source)) return 'agency';
  if (/^(segnalator[ei]|passaparola)( |$)/.test(source)) return 'referrer';
  return 'other';
}

function practiceAttribution(practice, linkedSources) {
  const legacy = practice.provenienza || {};
  const agencySource = source => isCredipassSource(source)
    ? {source:'Credipass',category:'other',referrer:''} : {source,category:'agency',referrer:''};
  const canonical = source => /^santucci tik ?tok$/.test(norm(source)) ? 'Santucci TikTok' : source;
  const type = String(practice.tipo_fonte_pratica || '').trim().toUpperCase();
  const who = canonical(String(practice.segnalatore_riferimento || legacy.segnalatoDa || '').trim());
  if (type === 'AGENZIA_IMMOBILIARE' || (!type && legacy.categoria === 'agenzia_immobiliare')) {
    return agencySource(String(practice.segnalatore_riferimento || legacy.agenziaNome || 'Agenzia non specificata').trim());
  }
  if (type === 'SEGNALATORE' || (!type && legacy.categoria === 'passaparola')) {
    return isCredipassSource(who) ? {source:'Credipass',category:'other',referrer:''}
      : {source: who || 'Segnalatore non specificato', category:'referrer', referrer:who};
  }
  if (type === 'DIRETTA' || (!type && legacy.categoria === 'diretto')) {
    return {source:'Diretto', category:'direct', referrer:''};
  }
  const confirmedSource = linkedSources.get(practice.id);
  const source = (type === 'ALTRO' && who) || confirmedSource
    || (legacy.categoria === 'web' && legacy.canaleWeb)
    || (legacy.categoria === 'altro' && legacy.altroDettaglio)
    || 'Provenienza da verificare';
  if (isCredipassSource(source)) return {source:'Credipass', category:'other', referrer:''};
  const category = sourceCategory(source);
  return {source:canonical(source), category:category === 'direct' && source !== confirmedSource ? 'unknown' : category, referrer:category === 'referrer' ? (who || source) : ''};
}

function practiceSource(practice, linkedSources) {
  return practiceAttribution(practice, linkedSources).source;
}

function progressBySource(leadItems, portfolio, linkedSources) {
  const sources = new Map();
  function group(label) {
    const key = norm(label) || 'da verificare';
    if (!sources.has(key)) {
      sources.set(key, {key, label: label || 'Da verificare', leads: 0, review: 0,
        estimated: 0, confirmed: new Map(), portfolio: new Map(), months: new Map()});
    }
    return sources.get(key);
  }

  for (const item of leadItems) {
    if (item.matchStatus === 'diretta') continue;
    const source = group(item.source);
    source.leads++;
    const month = String(item.date || '').slice(0, 7);
    if (month) source.months.set(month, (source.months.get(month) || 0) + 1);
    if (item.matchStatus === 'da_verificare') source.review++;
    if (item.practiceId && item.progress) {
      if (item.confirmedLink) source.confirmed.set(item.practiceId, item.progress);
      else source.estimated++;
    }
  }

  for (const practice of portfolio) {
    group(practiceSource(practice, linkedSources)).portfolio.set(practice.id, practiceProgress(practice));
  }

  const total = {key: '', label:'Tutte le provenienze', leads:0, review:0, estimated:0,
    confirmed:new Map(), portfolio:new Map(), months:new Map()};
  for (const item of sources.values()) {
    total.leads += item.leads;
    total.review += item.review;
    total.estimated += item.estimated;
    for (const [id, progress] of item.confirmed) total.confirmed.set(id, progress);
    for (const [id, progress] of item.portfolio) total.portfolio.set(id, progress);
    for (const [month, count] of item.months) total.months.set(month, (total.months.get(month) || 0) + count);
  }
  const groups = sources.size ? [total, ...[...sources.values()].sort((a, b) => a.label.localeCompare(b.label, 'it'))] : [];
  return groups.map(item => ({
    key: item.key, label: item.label, leads: item.leads, review: item.review, estimated: item.estimated,
    confirmed: summarizePractices([...item.confirmed.values()]),
    portfolio: summarizePractices([...item.portfolio.values()]),
    months: Object.fromEntries([...item.months.entries()].sort()),
  }));
}

module.exports = {contractLead, lastStateDay, currentPracticeState, normalizeState, practiceProgress, practiceAttribution, sourceCategory, progressBySource};
