'use strict';
function ms(v){if(!v)return 0;if(typeof v.toMillis==='function')return v.toMillis();if(typeof v==='object'&&Number.isFinite(v._seconds))return v._seconds*1000;if(typeof v==='object'&&Number.isFinite(v.seconds))return v.seconds*1000;if(typeof v==='number')return v;const x=String(v),m=x.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);return Date.parse(m?`${m[3]}-${m[2].padStart(2,'0')}-${m[1].padStart(2,'0')}`:x)||0;}
const DAY_MS = 86400000;
const romeDay = new Intl.DateTimeFormat('sv-SE', {timeZone:'Europe/Rome'});
const calendarDay = time => Date.parse(romeDay.format(new Date(time)));

function metrics(practices, displayName = () => '') {
  const {normalizeState} = require('./practice-progress');
  const {consultationDay} = require('./dashboard-period');
  const intervals = {collection: [], review: [], bank: [], stipulation: []};
  const transitions = new Map();
  let reminders = 0;
  let datedConsultations = 0;
  let consultationsWithNextState = 0;
  const stage = value => {
    const key = normalizeState(value);
    return key === 'attesa_documenti' ? 'raccolta_documentale' : key;
  };
  const tracked = [
    ['collection', 'consulenza', 'raccolta_documentale'],
    ['review', 'raccolta_documentale', 'in_verifica'],
    ['bank', 'in_verifica', 'caricato_banca'],
    ['stipulation', 'pre_stipula', 'stipulato'],
  ];
  for (const practice of practices) {
    if (practice.documentReminderAttivo === true && !practice.documentReminderPausa) reminders++;
    const consultation = ms(consultationDay(practice));
    if (consultation) datedConsultations++;
    const imported = ms(practice.report_origin?.importedAt);
    const nearImport = time => imported && Math.abs(imported - time) < 15 * 60 * 1000;
    const timeline = [];
    const add = (value, time) => {
      const state = stage(value);
      if (time && (!consultation || time >= consultation)
        && state && !['da_istruire', 'da_avviare', 'da_verificare', 'non_registrata', 'non_registrato'].includes(state)) {
        timeline.push({state, time});
      }
    };
    for (const event of Array.isArray(practice.attivita_interne) ? practice.attivita_interne : []) {
      const time = ms(event.creato_il || event.data_ms || event.data);
      if (!(event.tipo === 'stato_automatico' && nearImport(time))) add(event.stato || event.meta?.stato, time);
    }
    const currentTime = ms(practice.stato_pratica_aggiornato_il);
    const alignment = ms(practice.report_alignment?.updatedAt);
    if ((!practice.report_origin || imported && currentTime > imported) && !nearImport(currentTime)
      && !(alignment > currentTime && stage(practice.report_alignment.state) === stage(practice.stato_pratica))) {
      // A contract date from the export belongs to the CRM state, not the last edit of the fascicolo.
      if (!(practice.crmContract && stage(practice.stato_pratica) === 'stipulato')) add(practice.stato_pratica, currentTime);
    }
    if (!practice.crmContractOnly) add('stipulato', ms(practice.crmContract?.stateDay));
    timeline.sort((a, b) => a.time - b.time);
    if (consultation && timeline.length) {
      consultationsWithNextState++;
      timeline.unshift({state:'consulenza', time:consultation});
    }
    const seen = new Set();
    let previous;
    for (const entry of timeline) {
      if (entry.state === previous?.state) continue;
      if (previous) {
        const key = previous.state + ':' + entry.state;
        if (!seen.has(key)) {
          const duration = (calendarDay(entry.time) - calendarDay(previous.time)) / DAY_MS;
          const values = transitions.get(key) || {from:previous.state, to:entry.state, durations:[], records:[]};
          values.durations.push(duration);
          values.records.push({name:displayName(practice), start:romeDay.format(new Date(previous.time)),
            end:romeDay.format(new Date(entry.time)), days:duration});
          transitions.set(key, values);
          const standard = tracked.find(([, from, to]) => from === previous.state && to === entry.state);
          if (standard) intervals[standard[0]].push(duration);
          seen.add(key);
        }
      }
      previous = entry;
    }
  }
  const average = values => ({count:values.length, days:values.length ? values.reduce((a,b) => a+b,0)/values.length : null});
  return {
    reminders, datedConsultations, consultationsWithNextState,
    intervals:Object.fromEntries(Object.entries(intervals).map(([key, values]) => [key, average(values)])),
    transitions:[...transitions.values()].map(({from, to, durations, records}) => ({from, to, ...average(durations), records})),
  };
}

module.exports={metrics,ms};
