(function () {
  'use strict';
  const ns = 'http://www.w3.org/2000/svg';
  const number = new Intl.NumberFormat('it-IT');
  const monthFormat = new Intl.DateTimeFormat('it-IT', {month:'long', year:'numeric', timeZone:'UTC'});
  const stages = {documents:'Raccolta documentale', bank:'Caricate in banca', appraisal:'Perizia', stipulated:'Stipulate'};
  const states = {
    da_istruire:'Da avviare', attesa_documenti:'In raccolta documentale', in_verifica:'In verifica',
    caricato_banca:'Caricata in banca', attesa_perizia:'In attesa di perizia', perizia_in_corso:'Perizia in corso',
    perizia_ok:'Perizia OK', perizia_ko:'Perizia KO', valutazione_reddituale:'Valutazione reddituale',
    integrazione_banca:'Integrazioni banca', attesa_documentazione_notarile:'Attesa documentazione notarile',
    voucher_approvato:'Voucher approvato', pre_stipula:'Pre-stipula', stipulato:'Stipulata', stipulata:'Stipulata',
    rinunciata:'Rinunciata', sospesa:'Sospesa', da_verificare:'Stato da verificare',
  };
  const colors = ['#167879','#3467a7','#9662a4','#d57a4c','#386c5a','#aa526d','#647894','#b67722'];
  const date = value => String(value || '').slice(0,10).split('-').reverse().join('/');
  const keyOf = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  const stateLabel = state => states[state] || String(state || 'Stato da verificare').replaceAll('_',' ');
  const get = id => document.getElementById(id);
  function node(tag, value, className) {
    const element = document.createElement(tag);
    if (value !== undefined) element.textContent = value;
    if (className) element.className = className;
    return element;
  }
  function svg(tag, attrs) {
    const el = document.createElementNS(ns, tag);
    for (const [k,v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  }

  const draftNotes = new Map();
  function showRecords(segment, source, trigger, timelineApi) {
    const dialog = get('progress-records');
    const list = get('progress-record-list');
    const detail = get('progress-record-detail');
    get('progress-record-title').textContent = segment.label;
    get('progress-record-scope').textContent = `${source} · ${number.format(segment.rows.length)} voci`;
    const buttons = [];
    function open(record, selected) {
      buttons.forEach(button => button.setAttribute('aria-pressed', String(button === selected)));
      const heading = node('h3', record.name || 'Nominativo non disponibile');
      const fields = [
        ['Provenienza', record.source], ['Consulente', record.consultant], ['Segnalatore', record.referrer],
        ['Stato attuale', record.current ? stateLabel(record.current) : ''],
        ['Arrivo del lead', date(record.date)], ['Data consulenza', date(record.consultationDate)],
        [record.updatedIsImport ? 'Data registrazione nel gestionale' : 'Ultimo aggiornamento stato', date(record.updated)],
        ['Finalità', record.purpose], ['Banca', record.bank], ['Numero pratica in banca', record.bankReference],
        ['Tappe registrate', (record.reached || []).map(stage => stages[stage]).filter(Boolean).join(', ')],
      ].filter(([, value]) => value);
      const grid = node('dl', undefined, 'progress-record-fields');
      for (const [label, value] of fields) {
        const pair = node('div');
        pair.append(node('dt',label), node('dd',value));
        grid.append(pair);
      }
      detail.replaceChildren(heading, grid);
      window.CredipassPracticeTimeline.mount(detail, record.id, timelineApi, stateLabel, draftNotes);
      if (record.id && !record.demo) {
        const link = node('a', 'Apri fascicolo completo in un’altra scheda', 'progress-fascicolo-link');
        link.href = '/main/dashboard-consulente.html?clienteId=' + encodeURIComponent(record.id);
        link.target = '_blank';
        link.rel = 'noopener';
        detail.append(link);
      }
    }
    const items = [...segment.rows].sort((a,b) => (a.name || '').localeCompare(b.name || '', 'it'));
    const search = get('progress-record-search');
    const body = get('progress-record-items');
    let limit = 50;
    function populate() {
      const match = keyOf(search.value);
      const filtered = items.filter(record => !match || keyOf(record.name).includes(match));
      buttons.length = 0;
      const rows = document.createDocumentFragment();
      for (const record of filtered.slice(0, limit)) {
        const button = node('button', undefined, 'progress-record-row');
        button.type = 'button';
        button.append(node('strong', record.name || 'Nominativo non disponibile'),
          node('small', record.current ? stateLabel(record.current) : date(record.date) || 'Lead'));
        button.onclick = () => open(record, button);
        rows.append(button);
        buttons.push(button);
      }
      if (filtered.length > limit) {
        const more = node('button', 'Mostra altre 50 voci', 'progress-load-more');
        more.type = 'button';
        more.onclick = () => {
          const prior = buttons.findIndex(button => button.getAttribute('aria-pressed') === 'true');
          limit += 50;
          populate();
          if (prior >= 0) buttons[prior]?.click();
          buttons[limit - 50]?.focus();
        };
        rows.append(more);
      }
      body.replaceChildren(rows);
      if (!filtered.length) detail.replaceChildren(node('p', 'Nessuna voce corrispondente.', 'empty'));
      else open(filtered[0], buttons[0]);
    }
    search.value = '';
    search.oninput = () => {limit = 50; populate(); list.scrollTop = 0;};
    populate();
    list.scrollTop = 0;
    detail.scrollTop = 0;
    if (!dialog.open) dialog.showModal();
    dialog.onclose = () => trigger?.focus();
    if (buttons.length) buttons[0].focus();
  }

  function donut(target, segments, source, caption, timelineApi) {
    const present = segments.filter(segment => segment.rows.length > 0);
    const total = present.reduce((sum, segment) => sum + segment.rows.length, 0);
    const display = node('div', undefined, 'progress-donut');
    const chart = svg('svg', {viewBox:'0 0 160 160','aria-hidden':'true'});
    const radius = 61;
    const perimeter = 2 * Math.PI * radius;
    chart.append(svg('circle', {cx:80,cy:80,r:radius,fill:'none',stroke:'#e8edf1','stroke-width':20}));
    const legend = node('ul', undefined, 'progress-legend');
    let offset = 0;
    present.forEach((segment, index) => {
      const color = colors[index % colors.length];
      const width = perimeter * segment.rows.length / total;
      const slice = svg('circle', {cx:80,cy:80,r:radius,fill:'none',stroke:color,'stroke-width':20,
        'stroke-dasharray':`${Math.max(width - (present.length > 1 ? 2 : 0), 0.1)} ${perimeter}`,
        'stroke-dashoffset':-offset,transform:'rotate(-90 80 80)',class:'progress-slice'});
      offset += width;
      chart.append(slice);
      const button = node('button');
      button.type = 'button';
      button.setAttribute('aria-haspopup','dialog');
      const swatch = node('span', undefined, 'progress-swatch');
      swatch.style.backgroundColor = color;
      button.append(swatch,node('span',segment.label),node('strong',number.format(segment.rows.length)));
      button.onclick = () => showRecords(segment, source, button, timelineApi);
      slice.addEventListener('click', button.onclick);
      slice.addEventListener('pointerenter', () => button.classList.add('progress-highlight'));
      slice.addEventListener('pointerleave', () => button.classList.remove('progress-highlight'));
      const row = node('li');
      row.append(button);
      legend.append(row);
    });
    const center = node('div', undefined, 'progress-donut-center');
    center.append(node('strong',number.format(total)),node('span',caption));
    const graphic = node('div', undefined, 'progress-donut-graphic');
    graphic.append(chart, center);
    display.append(graphic, total ? legend : node('p','Nessun dato nel periodo.', 'empty'));
    target.replaceChildren(display);
  }

  function partition(rows, selector) {
    const grouped = new Map();
    for (const row of rows) {
      const label = selector(row);
      if (!grouped.has(label)) grouped.set(label, []);
      grouped.get(label).push(row);
    }
    return [...grouped].map(([label,rows]) => ({label,rows})).sort((a,b)=>b.rows.length-a.rows.length || a.label.localeCompare(b.label,'it'));
  }

  function groupOf(row) {
    return (row.sourceKey || keyOf(row.source)).replace(/^professione casa(?= |$)/, 'professionecasa');
  }
  function sourceName(row) {
    return String(row.source || '').replace(/^professione[ _-]*casa(?=\W|$)/i, 'Professionecasa');
  }

  function show(groups, leadItems = [], records = [], timelineApi, coverage = {}) {
    const selector = get('progress-source');
    const attribution = get('progress-attribution');
    const consultant = get('progress-consultant');
    const status = get('progress-status');
    const content = get('progress-content');
    const activeLeads = leadItems.filter(lead => lead.matchStatus !== 'diretta');
    const leadRecords = activeLeads.map(lead => ({...lead, category:lead.sourceCategory || lead.category || 'other'}));
    const allRecords = [...records, ...leadRecords];
    const labels = new Map();
    const priorConsultant = consultant.value;
    for (const record of allRecords) {
      if (record.consultantUid) labels.set(record.consultantUid, record.consultant || 'Consulente');
    }
    consultant.replaceChildren(new Option('Tutti i consulenti',''), ...[...labels]
      .sort((a,b) => a[1].localeCompare(b[1], 'it')).map(([id,label]) => new Option(label,id)));
    if (labels.has(priorConsultant)) consultant.value = priorConsultant;
    consultant.disabled = !labels.size;
    if (!groups?.length) {
      selector.disabled = true;
      content.hidden = true;
      status.textContent = groups ? 'Nessuna provenienza nel periodo.' : 'Statistiche per provenienza non disponibili.';
      return;
    }
    function inScope(row) {
      return (!attribution.value || row.category === attribution.value)
        && (!consultant.value || row.consultantUid === consultant.value);
    }
    function setSources() {
      const current = selector.value;
      const available = new Map();
      for (const row of allRecords.filter(inScope)) {
        if (groupOf(row)) available.set(groupOf(row), sourceName(row));
      }
      selector.replaceChildren(new Option('Tutte le provenienze',''), ...[...available]
        .sort((a,b) => (a[1] || '').localeCompare(b[1] || '', 'it'))
        .map(([key,label]) => new Option(label || 'Da verificare',key)));
      selector.value = available.has(current) ? current : '';
      selector.disabled = !available.size;
    }
    function render() {
      const sourceLabel = selector.selectedOptions?.[0]?.textContent || 'Tutte le provenienze';
      const scopeLabel = [sourceLabel, consultant.value && labels.get(consultant.value)].filter(Boolean).join(' · ');
      const inSelection = row => inScope(row) && (!selector.value || selector.value === groupOf(row));
      content.hidden = false;
      status.textContent = 'Dati aggiornati alle ' + new Date().toLocaleTimeString('it-IT',{timeZone:'Europe/Rome',hour:'2-digit',minute:'2-digit'});
      const portfolio = records.filter(inSelection);
      const leads = leadRecords.filter(inSelection);
      const details = new Map(records.map(record => [record.id, record]));
      const audit = get('progress-coverage');
      const coverageList = node('ul', undefined, 'progress-coverage-list');
      const missing = [
        ['Senza provenienza certa', portfolio.filter(record => record.category === 'unknown').length],
        ['Senza stato attuale registrato', portfolio.filter(record => record.current === 'da_verificare').length],
        ['Senza data di consulenza', portfolio.filter(record => !record.consultationDate).length],
        ['Senza lead confermato, escluse le dirette', portfolio.filter(record => record.category !== 'direct' && !record.verifiedLead).length],
        ['Con tappe registrate senza una data', portfolio.filter(record =>
          record.reached.some(stage => !record.firstReached[stage])).length],
        ['Con fase bancaria registrata e banca o numero mancanti', portfolio.filter(record =>
          record.reached.some(stage => ['bank','appraisal','stipulated'].includes(stage))
          && (!record.bank || !record.bankReference)).length],
      ];
      for (const [label, count] of [['Fascicoli nel filtro', portfolio.length], ...missing]) {
        const item = node('li');
        item.append(node('strong', number.format(count)), node('span', label));
        coverageList.append(item);
      }
      audit.replaceChildren(node('h3', 'Completezza dei dati'), coverageList);
      if (coverage.excludedUndated) {
        audit.append(node('p', `${number.format(coverage.excludedUndated)} fascicoli senza data esclusi dal periodo generale.`, 'empty'));
      }
      const leadRows = leads.map(lead => {
        if (!lead.confirmedLink || !lead.progress) return lead;
        return {...lead.progress, ...details.get(lead.practiceId), ...lead, id:lead.practiceId};
      });
      const funnel = partition(leadRows, lead => {
        if (!lead.confirmedLink) return lead.matchStatus === 'da_verificare' || lead.practiceId
          ? 'Collegamento da verificare' : 'Lead senza collegamento';
        if (lead.progress?.started) return 'Pratiche avviate';
        if (lead.progress?.consultation) return 'Consulenze registrate';
        return 'Fascicoli collegati';
      });
      const directMode = attribution.value === 'direct' || selector.value === 'diretto';
      const cohortChart = directMode ? partition(portfolio.filter(record => record.category === 'direct'), record =>
        record.started ? 'Pratiche dirette avviate' : record.consultation ? 'Consulenze dirette' : 'Fascicoli diretti da avviare') : funnel;
      get('progress-cohort-title').textContent = directMode ? 'Percorso delle pratiche dirette' : 'Dai lead alle pratiche';
      donut(get('progress-cohort'), cohortChart, scopeLabel, directMode ? 'fascicoli diretti' : 'lead', timelineApi);
      donut(get('progress-current'), partition(portfolio, record => stateLabel(record.current)), scopeLabel, 'fascicoli', timelineApi);
      const needsReview = leads.filter(item => item.matchStatus === 'da_verificare' || item.practiceId && !item.confirmedLink).length;
      const linkedConsultations = new Set(leadRows.filter(lead => lead.confirmedLink && lead.progress?.consultation).map(lead => lead.practiceId)).size;
      const started = new Set(leadRows.filter(lead => lead.confirmedLink && lead.progress?.started).map(lead => lead.practiceId)).size;
      get('progress-review').textContent = directMode ? 'Fascicoli con provenienza diretta registrata nel gestionale.'
        : `${number.format(linkedConsultations)} consulenze documentate · ${number.format(started)} pratiche avviate · ${number.format(needsReview)} collegamenti da verificare.`;

      const milestone = get('progress-milestone');
      function drawMilestone() {
        const stage = milestone.value;
        const reached = portfolio.filter(row => row.reached.includes(stage));
        const other = portfolio.filter(row => !row.reached.includes(stage));
        donut(get('progress-portfolio'), [{label:stages[stage],rows:reached},{label:'Tappa non registrata',rows:other}],scopeLabel,'fascicoli',timelineApi);
      }
      milestone.onchange = drawMilestone;
      drawMilestone();

      const trend = get('progress-trend');
      function drawTrend() {
        const key = trend.value;
        const rows = key === 'leads' ? leadRows : portfolio;
        const monthOf = row => key === 'leads' ? row.date?.slice(0,7) : row.firstReached?.[key];
        const dated = rows.filter(row => monthOf(row));
        donut(get('progress-months'), partition(dated, row => monthFormat.format(new Date(monthOf(row) + '-01T12:00:00Z'))),
          scopeLabel, key === 'leads' ? 'lead datati' : 'tappe datate',timelineApi);
      }
      trend.onchange = drawTrend;
      drawTrend();
    }
    selector.onchange = render;
    attribution.onchange = consultant.onchange = () => {setSources();render();};
    setSources();
    render();
  }
  window.CredipassPracticeProgress = {show};
})();
