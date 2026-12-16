(function () {
  'use strict';
  const ns = 'http://www.w3.org/2000/svg';
  const number = new Intl.NumberFormat('it-IT');
  const monthFormat = new Intl.DateTimeFormat('it-IT', {month:'long', year:'numeric', timeZone:'UTC'});
  let states = {da_verificare:'Stato da verificare'};
  const colors = ['#167879','#3467a7','#9662a4','#d57a4c','#386c5a','#aa526d','#647894','#b67722'];
  const date = value => /^\d{4}-\d{2}-\d{2}/.test(value || '') ? value.slice(0,10).split('-').reverse().join('/') : '';
  const keyOf = value => String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  const stateLabel = state => (Object.hasOwn(states, state) && states[state])
    || String(state || 'Stato da verificare').replaceAll('_',' ');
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

  const completeness = [
    ['Stato da verificare', 'Stato', row => row.current === 'da_verificare'],
    ['Provenienza da verificare', 'Provenienza', row => row.category === 'unknown'],
    ['Data consulenza mancante', 'Data consulenza', row => !row.crmContractOnly && !row.consultationDate],
    ['Lead da associare o verificare', 'Lead CRM', row => row.category !== 'direct' && !row.verifiedLead],
  ];
  const pending = row => row.id ? completeness.filter(([, , missing]) => missing(row)) : [];

  const draftNotes = new Map();
  function showRecords(segment, source, trigger, timelineApi) {
    const dialog = get('progress-records');
    const list = get('progress-record-list');
    const detail = get('progress-record-detail');
    get('progress-record-title').textContent = segment.label;
    get('progress-record-scope').textContent = `${source} · ${number.format(segment.rows.length)} ${segment.rows.length === 1 ? 'voce' : 'voci'}`;
    const buttons = [];
    function open(record, selected) {
      buttons.forEach(button => button.setAttribute('aria-pressed', String(button === selected)));
      const heading = node('h3', record.name || 'Nominativo non disponibile');
      const fields = [
        ['Provenienza', record.source], ['Consulente', record.consultant], ['Segnalatore', record.referrer],
        ['Stato', record.current ? stateLabel(record.current) : ''],
        ['Arrivo lead', date(record.date || record.linkedLeadDate)], ['Apertura fascicolo', date(record.createdDate)],
        ['Data consulenza', date(record.consultationDate)], ['Scadenza promemoria', date(record.reminderDate)],
        ['Lead CRM', record.verifiedLead ? record.linkedLeadId || 'Collegamento confermato' : record.category === 'direct' ? 'Diretta' : 'Da collegare o verificare'],
        ['Importo richiesto', record.amount],
        [record.updatedIsImport ? 'Data registrazione nel gestionale' : 'Ultimo aggiornamento stato', date(record.updated)],
        ['Finalità', record.purpose], ['Banca', record.bank], ['Numero pratica in banca', record.bankReference],
        ['ID Mutuo', record.mortgageId], ['Verifica fascicolo', record.mortgageReview],
      ].filter(([label, value]) => value || pending(record).some(([,field]) => field === label));
      const grid = node('dl', undefined, 'progress-record-fields');
      for (const [label, value] of fields) {
        const pair = node('div');
        const issue = pending(record).find(([,field]) => field === label);
        if (issue) pair.classList.add('progress-field-missing');
        pair.append(node('dt', issue ? label + ' *' : label), node('dd',value || 'Da compilare'));
        grid.append(pair);
      }
      detail.replaceChildren(heading, grid);
      if (pending(record).length) detail.append(node('p', 'Da completare: ' + pending(record).map(([,label]) => label).join(', '), 'progress-missing'));
      if (record.id && !record.demo) {
        const refreshDetail = () => {
          if (selected.getAttribute('aria-pressed') !== 'true' || !dialog.open) return;
          const previousScroll = detail.scrollTop;
          selected.querySelector('small').textContent = stateLabel(record.current);
          const issues = selected.querySelector('.progress-missing');
          if (issues && pending(record).length) issues.textContent = '* ' + pending(record).map(([,label]) => label).join(' · ');
          else issues?.remove();
          open(record, selected);
          detail.scrollTop = previousScroll;
        };
        mountActions(detail, record, timelineApi, refreshDetail);
        window.CredipassPracticeTimeline.mount(detail, record.id, timelineApi, stateLabel, draftNotes);
        const link = node('a', 'Apri fascicolo completo in un’altra scheda', 'progress-fascicolo-link');
        link.href = '/main/dashboard-consulente.html?clienteId=' + encodeURIComponent(record.id);
        link.target = '_blank';
        link.rel = 'noopener';
        detail.append(link);
      }
    }
    const items = [...segment.rows].map(row => ({...row})).sort((a,b) => (a.name || '').localeCompare(b.name || '', 'it'));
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
        if (pending(record).length) button.append(node('small', '* ' + pending(record).map(([,label]) => label).join(' · '), 'progress-missing'));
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
    return keyOf(sourceName(row)).replace(/^professione casa(?= |$)/, 'professionecasa');
  }
  function sourceName(row) {
    if (/^santucci tik ?tok$/.test(keyOf(row.source))) return 'Santucci TikTok';
    return String(row.source || '').replace(/^professione[ _-]*casa(?=\W|$)/i, 'Professionecasa');
  }

  function mountActions(detail, record, api, redraw) {
    const actions = node('div', undefined, 'progress-record-actions');
    const feedback = node('p', '', 'empty');
    feedback.setAttribute('role','status');
    if (record.canUpdate) {
      const form = node('form');
      const state = node('select');
      const stateField = node('label', 'Modifica stato');
      const save = node('button', 'Salva stato', 'btn light');
      const deadline = node('input');
      deadline.type = 'datetime-local';
      const reason = node('input');
      reason.maxLength = 1000;
      const deadlineLabel = node('label', 'Data e ora del promemoria');
      const reasonLabel = node('label', 'Motivo del promemoria');
      deadlineLabel.append(deadline);
      reasonLabel.append(reason);
      state.append(new Option(stateLabel(record.current), ''));
      for (const [key,label] of Object.entries(states)) {
        if (key !== record.current && key !== 'da_verificare') state.append(new Option(label,key));
      }
      stateField.append(state);
      function updateForm() {
        const reminder = ['attesa_documenti','sospesa'].includes(state.value);
        save.disabled = !state.value;
        deadlineLabel.hidden = reasonLabel.hidden = !reminder;
        deadline.required = reason.required = reminder;
      }
      state.onchange = updateForm;
      updateForm();
      form.append(stateField, deadlineLabel, reasonLabel, save);
      form.onsubmit = async event => {
        event.preventDefault();
        if (!state.value || save.disabled) return;
        const next = state.value;
        const reminder = deadline.required;
        const reminderAt = reminder ? new Date(deadline.value) : null;
        if (reminder && (!Number.isFinite(reminderAt.getTime()) || reminderAt <= new Date() || !reason.value.trim())) {
          feedback.textContent = 'Indica un motivo e una data futura.';
          return;
        }
        state.disabled = save.disabled = true;
        feedback.textContent = 'Salvataggio…';
        try {
          await api.update({practiceId:record.id,state:next,expectedState:record.current,
            reminderAt:reminderAt?.toISOString() || '',reason:reminder ? reason.value.trim() : ''});
          record.current = next;
          record.updated = new Date().toISOString();
          record.updatedIsImport = false;
          record.stateDate = record.updated.slice(0,10);
          record.reminderDate = reminder ? new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Rome'}).format(reminderAt) : '';
          redraw();
          api.refresh();
        } catch (error) {
          feedback.textContent = error.message || 'Salvataggio non riuscito.';
        } finally {
          state.disabled = save.disabled = false;
        }
      };
      actions.append(form);
    }
    if (record.canLink && !record.verifiedLead && record.category !== 'direct') {
      const picker = node('details');
      picker.open = pending(record).some(([,field]) => field === 'Lead CRM');
      picker.append(node('summary','Associa un lead esistente', 'progress-lead-toggle'));
      const form = node('form');
      const search = node('input');
      search.type = 'search';
      search.placeholder = 'Nome, cognome o ID del lead';
      const label = node('label','Ricerca nel CRM');
      label.append(search);
      const find = node('button', 'Cerca lead', 'btn light');
      const candidates = node('div');
      form.append(label,find);
      form.onsubmit = async event => {
        event.preventDefault();
        const query = search.value.trim();
        if (query && query.length < 3) {
          feedback.textContent = 'Scrivi almeno tre caratteri.';
          return;
        }
        find.disabled = true;
        candidates.replaceChildren();
        feedback.textContent = 'Ricerca nel CRM…';
        try {
          const result = await api.candidates(record.id,query);
          feedback.textContent = result.matches.length ? 'Seleziona il lead dall’elenco.' : 'Nessun lead trovato. Prova con il cognome o l’ID.';
          for (const match of result.matches) {
            const row = node('div', undefined, 'progress-link-candidate');
            const button = node('button', match.alreadyLinked ? 'Già associato' : 'Associa lead', 'btn light');
            button.type = 'button';
            button.disabled = match.alreadyLinked || !match.fields.length;
            button.onclick = async () => {
              if (button.disabled) return;
              button.disabled = true;
              feedback.textContent = 'Associazione in corso…';
              try {
                await api.link(record.id, match.id);
                record.verifiedLead = true;
                record.linkedLeadId = match.id;
                redraw();
                api.refresh();
              } catch (error) {
                feedback.textContent = error.message || 'Associazione non riuscita.';
                button.disabled = false;
              }
            };
            row.append(node('strong',match.name), node('small',[match.id,match.created,match.ownerName,match.source].filter(Boolean).join(' · ')),
              node('small',match.fields.length ? 'Corrispondenza: ' + match.fields.join(', ') : 'Verifica nominativo e recapiti nel fascicolo'),button);
            candidates.append(row);
          }
        } catch (error) {
          feedback.textContent = error.message || 'Ricerca non riuscita.';
        } finally {
          find.disabled = false;
        }
      };
      picker.append(form,candidates);
      actions.append(picker);
    }
    if (record.canUpdateFields) {
      const form = node('form');
      const dateInput = node('input');
      dateInput.type = 'date';
      const type = node('select');
      const source = node('select');
      const dateLabel = node('label','Data consulenza *','progress-missing');
      const typeLabel = node('label','Tipo di provenienza',record.category === 'unknown' ? 'progress-missing' : undefined);
      const sourceLabel = node('label','Nome agenzia, segnalatore o canale');
      const save = node('button','Salva dati fascicolo','btn light');
      type.append(new Option('Seleziona',''),new Option('Diretta','direct'),new Option('Agenzia immobiliare','agency'),
        new Option('Segnalatore','referrer'),new Option('Altro canale','other'));
      dateLabel.append(dateInput); typeLabel.append(type); sourceLabel.append(source);
      type.onchange = () => {
        const previous = source.value;
        const choices = api.sourceChoices?.get(type.value) || [];
        source.replaceChildren(new Option('Seleziona',''), ...choices.map(label => new Option(label,label)));
        if (choices.includes(previous)) source.value = previous;
        else if (type.value === record.category && choices.includes(sourceName(record))) source.value = sourceName(record);
        sourceLabel.hidden = !type.value || type.value === 'direct';
        source.required = !sourceLabel.hidden;
      };
      type.onchange();
      if (!record.consultationDate) form.append(dateLabel);
      form.append(typeLabel,sourceLabel);
      form.append(save);
      form.onsubmit = async event => {
        event.preventDefault();
        if (!dateInput.value && !type.value) {
          feedback.textContent = 'Compila almeno un campo.';
          return;
        }
        save.disabled = true;
        feedback.textContent = 'Salvataggio…';
        try {
          await api.complete({practiceId:record.id,consultationDate:dateInput.value,category:type.value,source:source.value.trim()});
          if (dateInput.value) record.consultationDate = dateInput.value;
          if (type.value) {
            record.category = type.value;
            record.source = type.value === 'direct' ? 'Diretto' : source.value.trim();
            record.referrer = type.value === 'referrer' ? record.source : '';
          }
          redraw();
          api.refresh();
        } catch (error) {
          feedback.textContent = error.message || 'Salvataggio non riuscito.';
        } finally {
          save.disabled = false;
        }
      };
      actions.prepend(form);
    }
    if (actions.childElementCount) {
      actions.append(feedback);
      detail.append(actions);
    }
  }

  function tableOrBars(target, segments, scope, api, bars) {
    const table = node('table', undefined, 'progress-data-table');
    const head = node('thead');
    const header = node('tr');
    for (const label of ['Voce', 'Totale', 'Quota']) header.append(node('th',label));
    head.append(header);
    const body = node('tbody');
    const total = segments.reduce((sum, segment) => sum + segment.rows.length, 0);
    for (const segment of segments) {
      const row = node('tr');
      const label = node('td');
      const button = node('button',segment.label);
      button.type = 'button';
      button.onclick = () => showRecords(segment, scope, button, api);
      label.append(button);
      const quota = total ? segment.rows.length / total : 0;
      const share = node('td',percentage(quota));
      if (bars) {
        const bar = node('meter');
        bar.min = 0;
        bar.max = 1;
        bar.value = quota;
        bar.setAttribute('aria-label',segment.label);
        share.append(bar);
      }
      row.append(label,node('td',number.format(segment.rows.length)),share);
      body.append(row);
    }
    table.append(head,body);
    target.replaceChildren(total ? table : node('p','Nessun dato con questi filtri.', 'empty'));
  }

  const percentage = value => value.toLocaleString('it-IT',{style:'percent',maximumFractionDigits:1});

  function populateOptions(id, placeholder, entries) {
    const select = get(id);
    const prior = select.value;
    select.replaceChildren(new Option(placeholder,''), ...[...entries]
      .sort((a,b) => a[1].localeCompare(b[1], 'it')).map(([key,label]) => new Option(label,key)));
    if (entries.has(prior)) select.value = prior;
  }

  const csvCell = value => {
    const raw = String(value ?? '');
    const safe = /^\s*[=+\-@\t\r]/.test(raw) ? "'" + raw : raw;
    return '"' + safe.replaceAll('"','""') + '"';
  };

  function download(name, body, type) {
    const url = URL.createObjectURL(new Blob([body], {type}));
    const anchor = node('a');
    anchor.href = url;
    anchor.download = name;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function saveCsv(name, headers, rows) {
    download(name + '.csv', '\uFEFF' + [headers,...rows].map(row => row.map(csvCell).join(';')).join('\r\n'), 'text/csv;charset=utf-8');
  }

  function saveGraphic(title, scope, format, segments) {
    const total = segments.reduce((sum, entry) => sum + entry.rows.length, 0);
    const height = Math.max(270, 120 + segments.length * 28);
    const chart = svg('svg',{xmlns:ns,width:1020,height,viewBox:`0 0 1020 ${height}`});
    const write = (value,x,y,size,weight='normal') => {
      const label = svg('text',{x,y,fill:'#172e3b','font-family':'Arial, sans-serif','font-size':size,'font-weight':weight});
      label.textContent = value;
      chart.append(label);
    };
    chart.append(svg('rect',{width:1020,height,fill:'#fff'}));
    write(title,24,36,23,'bold');
    write(scope.slice(0,140),24,61,12);
    write('Totale ' + number.format(total),24,82,13,'bold');
    const ring = format === 'donut';
    const radius = 70;
    const perimeter = 2 * Math.PI * radius;
    const x = ring ? 219 : 34;
    let offset = 0;
    segments.forEach((segment,index) => {
      const y = 110 + index * 28;
      const color = colors[index % colors.length];
      const share = total ? segment.rows.length / total : 0;
      if (ring) {
        const length = perimeter * share;
        chart.append(svg('circle',{cx:103,cy:177,r:radius,fill:'none',stroke:color,'stroke-width':24,
          'stroke-dasharray':`${length} ${perimeter}`,'stroke-dashoffset':-offset,transform:'rotate(-90 103 177)'}));
        offset += length;
      }
      if (format === 'bars') chart.append(svg('rect',{x:480,y:y-12,width:300*share,height:12,rx:3,fill:color}));
      if (format !== 'bars') chart.append(svg('rect',{x:x-10,y:y-10,width:6,height:9,fill:color}));
      const max = format === 'bars' ? 59 : 86;
      write(segment.label.length > max ? segment.label.slice(0,max-1) + '…' : segment.label,x,y,13);
      write(number.format(segment.rows.length),825,y,13,'bold');
      write(percentage(share),920,y,13);
    });
    if (!segments.length) write('Nessun dato con questi filtri.',24,116,14);
    download('credipass-grafico.svg', new XMLSerializer().serializeToString(chart), 'image/svg+xml;charset=utf-8');
  }

  function show(data, api) {
    const records = (data.practiceProgressRecords || []).map(row => groupOf(row) === 'santucci tiktok'
      ? {...row,source:'Santucci TikTok',referrer:'Santucci TikTok',category:'referrer'} : row);
    states = {
      ...Object.fromEntries(Object.entries(window.CredipassStates || {}).map(([key,state]) => [key,state.label])),
      ...data.practiceStatusOptions, da_verificare:'Stato da verificare',
    };
    const details = new Map(records.map(record => [record.id, record]));
    const allLeads = (data.leadAcquisition?.items || []).filter(lead => lead.matchStatus !== 'diretta')
      .map(lead => {
        const practice = lead.confirmedLink && details.get(lead.practiceId);
        const row = practice && practice.category !== 'unknown'
          ? {...lead,source:practice.source,category:practice.category}
          : {...lead,category:lead.sourceCategory || 'other'};
        return groupOf(row) === 'santucci tiktok' ? {...row,category:'referrer'} : row;
      });
    const all = [...records,...allLeads];
    api.sourceChoices = new Map(['direct','agency','referrer','other'].map(category => [
      category,[...new Set(all.filter(row => row.category === category).map(sourceName).filter(Boolean))]
        .sort((a,b)=>a.localeCompare(b,'it')),
    ]));
    const categories = {direct:'Dirette',agency:'Agenzie immobiliari',referrer:'Segnalatori',other:'Altri canali',unknown:'Da verificare'};
    const inventory = new Map();
    for (const [kind,list] of [['Fascicoli',records],['Lead',allLeads]]) for (const row of list) {
      const original = row.originalSource || row.source || 'Da verificare';
      const result = [categories[row.category] || 'Da verificare',original,sourceName(row),kind];
      const key = JSON.stringify(result);
      const entry = inventory.get(key);
      if (entry) entry[4]++;
      else inventory.set(key,[...result,1]);
    }
    const value = id => get('progress-' + id).value;
    const mapOf = (rows, key, label = key) => new Map(rows.filter(key).map(row => [key(row),label(row)]));
    populateOptions('progress-source','Tutte',mapOf(all,groupOf,sourceName));
    populateOptions('progress-consultant','Tutti',mapOf(all,row => row.consultantUid,row => row.consultant || 'Consulente'));
    populateOptions('progress-referrer','Tutti',mapOf(records,row => row.referrer));
    populateOptions('progress-state','Tutti',new Map([...Object.keys(states),...records.map(row => row.current)]
      .map(state => [state,stateLabel(state)])));
    populateOptions('progress-bank','Tutte',mapOf(records,row => row.bank));
    populateOptions('progress-purpose','Tutte',mapOf(records,row => row.purpose));
    const filters = ['attribution','source','consultant','referrer','state','bank','purpose','link','date-field','start','end','search'];
    const dateOf = (row, field) => field === 'arrival' ? row.createdDate || row.linkedLeadDate
      : field === 'stateDate' ? (row.updatedIsImport || !row.stateDate ? '' : row.stateDate) : row[field];
    function render() {
      const [start,end] = ['start','end'].map(value);
      if (start && end && start > end) {
        get('progress-content').hidden = true;
        get('progress-status').textContent = 'La data iniziale deve precedere quella finale.';
        return;
      }
      const dateField = value('date-field');
      const needle = keyOf(value('search'));
      const inPeriod = date => (!start && !end) || Boolean(date && (!start || date >= start) && (!end || date <= end));
      const basic = row => (!value('attribution') || row.category === value('attribution'))
        && (!value('source') || groupOf(row) === value('source'))
        && (!value('consultant') || row.consultantUid === value('consultant'));
      const textMatches = (...parts) => !needle || keyOf(parts.filter(Boolean).join(' ')).includes(needle);
      const filterPractice = row => (!value('referrer') || row.referrer === value('referrer'))
        && (!value('state') || row.current === value('state'))
        && (!value('bank') || row.bank === value('bank'))
        && (!value('purpose') || row.purpose === value('purpose'))
        && (!value('link') || (value('link') === 'linked' && row.verifiedLead)
          || (value('link') === 'direct' && row.category === 'direct')
          || (value('link') === 'unlinked' && row.category !== 'direct' && !row.verifiedLead));
      const matching = records.filter(row => basic(row) && filterPractice(row)
        && textMatches(row.name,row.bankReference,row.linkedLeadId,row.mortgageId));
      const portfolioDate = row => dateOf(row, row.current === 'stipulato' ? 'stateDate' : dateField);
      const portfolio = matching.filter(row => inPeriod(portfolioDate(row)));
      const constrainLeadPractice = ['referrer','state','bank','purpose'].some(id => value(id));
      const leads = allLeads.filter(row => {
        const practice = row.confirmedLink ? details.get(row.practiceId) : null;
        return basic(row) && inPeriod(row.date?.slice(0,10)) && textMatches(row.name,practice?.bankReference)
          && (!value('link') || (value('link') === 'linked' && row.confirmedLink) || (value('link') === 'unlinked' && !row.confirmedLink))
          && (!constrainLeadPractice || (practice && filterPractice(practice)));
      }).map(row => {
        const practice = row.confirmedLink ? details.get(row.practiceId) : null;
        return practice ? {...practice,source:row.source,category:row.category,leadId:row.leadId,date:row.date,confirmedLink:true,progress:row.progress,leadName:row.name,leadSource:row.source} : row;
      });
      const arrivals = matching.filter(row => dateOf(row,'arrival') && inPeriod(dateOf(row,'arrival')));
      const consults = matching.filter(row => row.consultation && inPeriod(row.consultationDate));
      const conversions = new Map(leads.filter(row => row.confirmedLink && row.progress?.started)
        .map(row => [row.practiceId || row.id,row]));
      const kpis = [
        ['Lead ricevuti', leads], ['Fascicoli arrivati con data', arrivals],
        ['Consulenze registrate', consults], ['Fascicoli nel filtro', portfolio],
        ['Da lead a pratica', [...conversions.values()]],
        ['In istruttoria', portfolio.filter(row => ['istruttoria','valutazione_reddituale'].includes(row.current))],
        ['In attesa o raccolta documenti', portfolio.filter(row => ['attesa_documenti','raccolta_documentale','integrazione_documenti'].includes(row.current))],
        ['Deliberate', portfolio.filter(row => ['deliberata','delibera_reddituale_ok'].includes(row.current))],
        ...['voucher_approvato','pre_stipula','stipulato','non_finanziabile','rinunciata'].map(state =>
          [stateLabel(state),portfolio.filter(row => row.current === state)]),
      ];
      const chosen = value('group');
      const title = get('progress-group').selectedOptions[0].textContent;
      const format = value('format');
      const activeLabels = ['attribution','source','consultant','referrer','state','bank','purpose','link']
        .filter(id => value(id)).map(id => get('progress-' + id).selectedOptions[0].textContent);
      const period = start || end ? [start && 'Dal ' + date(start),end && 'al ' + date(end)].filter(Boolean).join(' ') : 'Tutte le date';
      const scope = [period,...activeLabels,value('search')].filter(Boolean).join(' · ');
      get('progress-status').textContent = period + (start || end ? ' · Le stipulate usano la data dell’ultimo stato' : '');
      get('progress-content').hidden = false;
      get('progress-kpis').replaceChildren(...kpis.map(([label,rows]) => {
        const button = node('button');
        button.type = 'button';
        button.append(node('strong',number.format(rows.length)),node('span',label));
        button.onclick = () => showRecords({label,rows},scope,button,api);
        return button;
      }));
      let segments;
      if (chosen === 'funnel') segments = partition(leads, row => {
        if (!row.confirmedLink) return row.matchStatus === 'da_verificare' || row.practiceId
          ? 'Collegamento da verificare' : 'Lead senza collegamento';
        if (row.progress?.started) return 'Pratiche avviate';
        if (row.progress?.consultation) return 'Consulenze registrate';
        return 'Fascicoli collegati';
      });
      else if (chosen === 'monthly' || chosen === 'monthly-leads') {
        const month = row => (chosen === 'monthly-leads' ? row.date : portfolioDate(row))?.slice(0,7) || '';
        segments = partition(chosen === 'monthly-leads' ? leads : portfolio, month).sort((a,b) => b.label.localeCompare(a.label)).map(segment => ({
          ...segment,label:segment.label ? monthFormat.format(new Date(segment.label + '-01T12:00:00Z')) : 'Data da verificare',
        }));
      } else {
        const read = {current:row => stateLabel(row.current), consultant:row => row.consultant || 'Non indicato',
          source:row => sourceName(row) || 'Da verificare',bank:row => row.bank || 'Banca non indicata'};
        segments = partition(portfolio,read[chosen]);
      }
      get('progress-chart-heading').textContent = title;
      const sourceSummary = get('progress-source-summary');
      sourceSummary.hidden = chosen !== 'source';
      if (chosen === 'source') {
        const totals = new Map();
        const include = (row,key) => {
          const label = sourceName(row) || 'Da verificare';
          const group = groupOf(row) || 'da verificare';
          if (!totals.has(group)) totals.set(group,{label,leads:new Set(),converted:new Set(),direct:new Set(),review:new Set(),unique:new Set()});
          if (key !== 'unique') totals.get(group)[key].add(key === 'leads' ? row.leadId || row : row.id || row.mortgageId || row);
          const practiceId = row.confirmedLink ? row.practiceId || row.id : key !== 'leads' ? row.id : '';
          totals.get(group).unique.add(practiceId ? 'practice:'+practiceId : key === 'leads' && row.leadId ? 'lead:'+row.leadId : row.mortgageId ? 'mortgage:'+row.mortgageId : row);
        };
        for (const row of leads) include(row,'leads');
        for (const row of portfolio) {
          include(row,'unique');
          if (row.verifiedLead && !row.crmContractOnly && row.started) include(row,'converted');
          else if (row.category === 'direct' && !row.verifiedLead) include(row,'direct');
          else if (!row.verifiedLead) include(row,'review');
        }
        const table = node('table');
        const header = node('tr');
        for (const label of ['Provenienza','Percorsi unici','Lead ricevuti','Lead convertiti','Fascicoli diretti','Da collegare']) header.append(node('th',label));
        const head = node('thead');head.append(header);table.append(head);
        const tbody = node('tbody');
        for (const entry of [...totals.values()].sort((a,b)=>a.label.localeCompare(b.label,'it'))) {
          const line = node('tr');
          for (const val of [entry.label,entry.unique.size,entry.leads.size,entry.converted.size,entry.direct.size,entry.review.size]) line.append(node('td',String(val)));
          tbody.append(line);
        }
        table.append(tbody);sourceSummary.replaceChildren(table);
      }
      if (format === 'donut') donut(get('progress-chart'),segments,scope,['funnel','monthly-leads'].includes(chosen) ? 'lead' : 'fascicoli',api);
      else tableOrBars(get('progress-chart'),segments,scope,api,format === 'bars');
      const audit = completeness.map(([label,,missing]) => [label,portfolio.filter(missing)]);
      if (start || end) audit.push(['Fuori filtro perché senza data',matching.filter(row => !portfolioDate(row))]);
      const auditList = node('ul',undefined,'progress-coverage-list');
      for (const [label,rows] of audit) {
        const item = node('li');
        const button = node('button', rows.length ? '* ' + label : label, rows.length ? 'progress-missing' : undefined);
        button.type = 'button';
        button.append(node('strong',number.format(rows.length)));
        button.onclick = () => showRecords({label,rows},scope,button,api);
        item.append(button);
        auditList.append(item);
      }
      get('progress-coverage').replaceChildren(node('h3','Completezza dei dati'),auditList);
      get('progress-download').onclick = () => {
        const choice = value('export');
        if (choice === 'svg') saveGraphic(title,scope,format,segments);
        else if (choice === 'sources') saveCsv('credipass-inventario-provenienze',['Tipo','Provenienza originale','Provenienza nel cruscotto','Archivio','Totale'],
          [...inventory.values()].sort((a,b) => a[0].localeCompare(b[0],'it') || a[1].localeCompare(b[1],'it') || a[3].localeCompare(b[3],'it')));
        else if (choice === 'summary') saveCsv('credipass-riepilogo',['Indicatore','Filtri','Voce','Totale'],
          [...kpis.map(([label,rows]) => ['Contatori',scope,label,rows.length]), ...segments.map(item => [title,scope,item.label,item.rows.length])]);
        else if (choice === 'leads') saveCsv('credipass-lead',['Nominativo','Arrivo','Provenienza lead','Consulente','Fascicolo confermato','Stato fascicolo'],
          leads.map(row => [row.leadName || row.name,date(row.date),row.leadSource || row.source,row.consultant,
            row.confirmedLink ? row.id || row.practiceId : '',row.confirmedLink ? stateLabel(row.current || row.progress?.current) : '']));
        else saveCsv('credipass-fascicoli',['Nominativo','Stato attuale','Provenienza','Consulente','Segnalatore','Apertura fascicolo','Arrivo lead collegato','Consulenza','Cambio stato','Scadenza','Banca','Numero pratica banca','Finalità','Importo','Lead CRM confermato'],
          portfolio.map(row => [row.name,stateLabel(row.current),row.source,row.consultant,row.referrer,date(row.createdDate),
            date(row.linkedLeadDate),date(row.consultationDate),date(dateOf(row,'stateDate')),date(row.reminderDate),row.bank,row.bankReference,row.purpose,row.amount,
            row.verifiedLead ? row.linkedLeadId || 'Sì' : '']));
      };
    }
    for (const id of [...filters,'group','format']) {
      const input = get('progress-' + id);
      if (id === 'search') input.oninput = render;
      else input.onchange = render;
    }
    get('progress-all-period').onclick = () => {
      get('progress-start').value = get('progress-end').value = '';
      render();
    };
    get('progress-reset').onclick = () => {
      for (const id of filters) get('progress-' + id).value = id === 'date-field' ? 'arrival' : '';
      render();
    };
    render();
  }
  window.CredipassPracticeProgress = {show};
})();
