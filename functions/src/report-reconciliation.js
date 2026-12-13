'use strict';

const {identityMatches, confirmedPracticeId, owner, norm} = require('./lead-reconciliation');
const closed = new Set(['REF-NOINT','NOFIN','RICECC','IMPCON','LEAD2','DUPL','DUPL-A','DECL','FUORIZONA']);
const inactivePractice = new Set(['sospesa','rinunciata','stipulato','stipulata','declinata','annullata']);
const localDateTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone:'Europe/Rome', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
});
const status = value => String(value || '').trim().toUpperCase();
const validDay = (value) => {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2}):(\d{2})$/.exec(value);
  return match && Number.isFinite(Date.parse(value + 'Z'))
    && new Date(value + 'Z').toISOString().slice(0,19) === value;
};
function leadSchedule(lead, rows, practiceState, now) {
  if ([lead.crmState,lead.rawState].some(value => closed.has(status(value)))
    || inactivePractice.has(practiceState)) return {note:'Recall escluso per stato'};
  if (lead.when && Number.isFinite(lead.order)) return {note:'Recall CRM già registrato'};
  const exportRow = rows.find(row => row.id === lead.id);
  if (!exportRow?.recall || !validDay(exportRow.recall)) return {note:'Data di recall da verificare'};
  if (closed.has(status(exportRow.rawState))) return {note:'Recall escluso per stato Web App'};
  if (status(lead.rawState) !== status(exportRow.rawState) && (lead.rawState || lead.crmState)) {
    return {note:'Stato CRM e Web App divergenti: verificare il recall'};
  }
  if (exportRow.recall < localDateTime.format(now).replace(' ','T')) {
    return {note:'Recall Web App già trascorso: verificare la prossima azione'};
  }
  if (lead.when || lead.credipassSnapshot?.when) return {note:'Recall precedente da verificare'};
  const day = exportRow.recall.slice(0, 10), time = exportRow.recall.slice(11, 16);
  return {note:'Recall Web App da completare', patch: {
    when:day.slice(8) + '/' + day.slice(5,7) + ', ' + time,
    order:(Date.parse(day + 'T' + time + 'Z') - Date.UTC(2026,10,28)) / 28800000,
  }};
}
function planReconciliation(result, row, practice, leads, profiles, states, now) {
  if (!practice || !['present','linkable','review'].includes(result.state)) {
    return {key:row.key,state:'review', reason:result.state === 'review' ? result.reason : 'Fascicolo esistente da identificare'};
  }
  const current = practice.stato_pratica || '';
  const review = [];
  const actions = [];
  const practicePatch = {};
  const history = Array.isArray(practice.attivita_interne) ? practice.attivita_interne : [];
  const defaultFromRecovery = current === 'da_istruire'
    && /ricostruzione dalla scheda di consulenza originale|report santa maria capua vetere, riga 132/i.test(String(practice.note_consulenza || ''))
    && !history.some(event => event?.stato && event.stato !== 'da_istruire');
  if ((!current || defaultFromRecovery) && states.has(row.state) && row.state !== current) {
    Object.assign(practicePatch, {stato_pratica:row.state, report_alignment:{row:row.key,state:row.state}});
    actions.push('Stato del report');
  } else if (current && row.state && current !== row.state) review.push('Stato CRM e report divergenti');
  else if (!current) review.push('Stato da verificare');

  const assigned = owner(practice);
  const owners = profiles.filter(profile => profile.active && profile.labels.includes(norm(row.ownerName)));
  const currentLead = leads.find(item => item.id === (result.leadId || practice.crm_lead_id));
  const webLead = row.webLeads.find(item => item.id === currentLead?.id);
  if (!assigned) {
    if (owners.length === 1 && owners[0].uid === currentLead?.owner_uid
      && owners[0].labels.includes(norm(webLead?.ownerName))
      && (result.state === 'linkable' || (confirmedPracticeId(currentLead) === practice.id
        && practice.crm_lead_id === currentLead.id))) {
      practicePatch.consulente_uid = owners[0].uid;
      practicePatch.workspace_uid = owners[0].uid;
      actions.push('Referente verificato');
    } else review.push(owners.length === 1 ? 'Confermare l’assegnazione al referente del report' : 'Referente da individuare');
  } else {
    const currentProfile = profiles.find(profile => profile.uid === assigned && profile.active);
    if (!currentProfile) review.push('Profilo del referente da verificare');
    else if (row.ownerName && !currentProfile.labels.includes(norm(row.ownerName))) review.push('Referente CRM e report divergenti');
  }
  let leadPatch;
  const lead = currentLead;
  const leadLinked = lead && (result.state === 'linkable' ||
    (practice.crm_lead_id === lead.id && confirmedPracticeId(lead) === practice.id));
  const effectiveState = practicePatch.stato_pratica || current;
  if (leadLinked) {
    const recall = leadSchedule(lead, row.webLeads, effectiveState, now);
    if (recall.patch) {
      leadPatch = recall.patch;
      actions.push('Recall Web App');
    } else if (!['Recall escluso per stato','Recall escluso per stato Web App','Recall CRM già registrato'].includes(recall.note)) review.push(recall.note);
    if (result.state === 'linkable') actions.push('Collegamento al lead');
  } else if (!inactivePractice.has(effectiveState) && !['DIRETTA','DIRETTO'].includes(status(practice.tipo_fonte_pratica))
    && practice.provenienza?.categoria !== 'diretto') {
    review.push(result.state === 'review' ? result.reason : 'Lead CRM univoco non trovato');
  }
  return {
    ...result,
    state:actions.length ? 'alignable' : review.length ? 'review' : 'present',
    reason:review.join(' · ') || (actions.length ? 'Aggiornamenti verificati' : 'Dati verificati'),
    actions, practicePatch, leadPatch, leadId:leadLinked ? lead.id : undefined,
    link:result.state === 'linkable',
  };
}
module.exports={planReconciliation,leadSchedule};
