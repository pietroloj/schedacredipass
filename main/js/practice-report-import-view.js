(function () {
  'use strict';
  function mount(call, reload) {
    const dialog = document.getElementById('practice-report-dialog');
    const file = document.getElementById('practice-report-file');
    const result = document.getElementById('practice-report-result');
    const table = document.getElementById('practice-report-rows');
    const preview = document.getElementById('practice-report-preview');
    const commit = document.getElementById('practice-report-commit');
    const audit = document.getElementById('practice-report-audit');
    let rows = [];
    let mode = '';
    let mortgageExport;
    let lastResults = [];
    const applied = new Map();
    let approved = new Set();

    document.getElementById('practice-report-open').onclick = () => dialog.showModal();
    file.onchange = () => {
      rows = [];
      lastResults = [];
      mode = '';
      mortgageExport = undefined;
      applied.clear();
      audit.hidden = true;
      approved.clear();
      commit.disabled = true;
      table.replaceChildren();
      result.textContent = '';
    };

    function render(results) {
      lastResults = results;
      if (mode === 'reconcile') {
        audit.hidden = false;
        for (const item of results.filter(item => item.state === 'aligned')) applied.set(item.key, item.actions || []);
      }
      approved = new Set(results.filter(item => ['ready', 'linkable', 'alignable'].includes(item.state)).map(item => item.key));
      const labels = {ready: 'Inseribile', review: 'Da verificare', present: 'Già presente', inserted: 'Inserita', linkable: 'Da collegare', linked: 'Collegata', alignable:'Aggiornabile', aligned:'Aggiornata'};
      const keys = mode === 'reconcile' ? ['alignable','aligned','review','present'] : ['ready','review','present','inserted','linkable','linked'];
      const counts = keys.map(key => `${labels[key]} ${results.filter(item => item.state === key).length}`);
      result.textContent = counts.join(' · ');
      const tbody = document.createDocumentFragment();
      for (const item of results) {
        const row = rows.find(source => source.key === item.key);
        const tr = document.createElement('tr');
        for (const text of [row.people.map(person => person.name).join(' / '), row.ownerName,
          row.rawState, labels[item.state], [...(item.actions || []),item.reason].filter(Boolean).join(' · ')]) {
          const td = document.createElement('td');
          td.textContent = text;
          tr.append(td);
        }
        tbody.append(tr);
      }
      table.replaceChildren(tbody);
      commit.disabled = !approved.size;
      commit.textContent = `Applica ${Math.min(20, approved.size)} aggiornamenti`;
    }

    function renderMortgageExport(response) {
      const confirmed = response.results.filter(item => item.linked).length;
      const total = response.results.length;
      result.textContent = `${response.applied ? 'Conteggio aggiornato' : 'Verifica completata'} · ${total} ID Mutuo distinti · ${confirmed} associati per ID · ${total - confirmed} fascicoli da verificare`;
      table.replaceChildren(...response.results.map(item => {
        const tr = document.createElement('tr');
        for (const value of [item.name, 'ID Mutuo ' + item.id, item.status, item.date.split('-').reverse().join('/'),
          item.linked ? 'Fascicolo associato per ID' : item.issue]) {
          const td = document.createElement('td');
          td.textContent = value;
          tr.append(td);
        }
        return tr;
      }));
      approved = new Set(response.applied ? [] : response.results.map(item => item.id));
      commit.textContent = 'Aggiorna conteggio stipulate';
    }

    async function run(action) {
      preview.disabled = true;
      commit.disabled = true;
      file.disabled = true;
      try {
        await action();
      } catch (error) {
        approved.clear();
        result.textContent = error.message || 'Operazione non riuscita. Esegui di nuovo la verifica.';
      } finally {
        preview.disabled = false;
        file.disabled = false;
        commit.disabled = !approved.size;
      }
    }

    preview.onclick = () => run(async () => {
      const input = file.files[0];
      if (!input || input.size > 512000) throw Error('Seleziona il file del report, fino a 500 KB.');
      const parsed = JSON.parse(await input.text());
      rows = parsed.rows;
      if (parsed.mode === 'mortgage-contracts') {
        mode = parsed.mode;
        mortgageExport = {mode,start:parsed.start,end:parsed.end,rows};
        const response = await call(mortgageExport);
        renderMortgageExport(response.data);
        return;
      }
      mode = parsed.mode === 'reconcile' ? 'reconcile' : '';
      const response = await call({rows, mode});
      render(response.data.results);
    });
    audit.onclick = () => {
      const byKey = new Map(rows.map(row => [row.key,row]));
      const markdown = value => String(value || '').replaceAll('|','/').replace(/\r?\n/g,' ');
      const line = columns => '| ' + columns.map(markdown).join(' | ') + ' |';
      const counts = new Map();
      for (const actions of applied.values()) {
        for (const action of actions) counts.set(action,(counts.get(action) || 0) + 1);
      }
      const totals = [...counts].map(([name,count]) => name + ' ' + count).join(' · ');
      const lines = [
        '# Riconciliazione del report Santa Maria Capua Vetere',
        '', 'Fascicoli aggiornati in questa sessione ' + applied.size + (totals ? ' · ' + totals : ''),
        '', '| Riga | Richiedenti | Referente nel report | Esito | Aggiornamenti applicati | Riscontro |',
        '| --- | --- | --- | --- | --- | --- |',
      ];
      for (const item of lastResults) {
        const row = byKey.get(item.key);
        const outcome = {alignable:'Aggiornabile',aligned:'Aggiornata',review:'Da verificare',present:'Verificata'}[item.state];
        lines.push(line([item.key.split('-r').at(-1), row.people.map(person => person.name).join(' / '),
          row.ownerName, outcome, (applied.get(item.key) || []).join(' · '), item.reason]));
      }
      const url = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], {type:'text/markdown;charset=utf-8'}));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'Santa Maria Capua Vetere - esito riconciliazione.md';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    };
    commit.onclick = () => run(async () => {
      if (mode === 'mortgage-contracts' && mortgageExport) {
        const response = await call({...mortgageExport,apply:true});
        renderMortgageExport(response.data);
        await reload();
        return;
      }
      const response = await call({rows, mode, selected: [...approved].slice(0, 20)});
      render(response.data.results);
      await reload();
    });
  }
  window.CredipassPracticeReport = {mount};
})();
