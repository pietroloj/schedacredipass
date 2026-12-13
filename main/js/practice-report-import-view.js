(function () {
  'use strict';
  function mount(call, reload) {
    const dialog = document.getElementById('practice-report-dialog');
    const file = document.getElementById('practice-report-file');
    const result = document.getElementById('practice-report-result');
    const table = document.getElementById('practice-report-rows');
    const preview = document.getElementById('practice-report-preview');
    const commit = document.getElementById('practice-report-commit');
    let rows = [];
    let approved = new Set();

    document.getElementById('practice-report-open').onclick = () => dialog.showModal();
    file.onchange = () => {
      rows = [];
      approved.clear();
      commit.disabled = true;
      table.replaceChildren();
      result.textContent = '';
    };

    function render(results) {
      approved = new Set(results.filter(item => ['ready', 'linkable'].includes(item.state)).map(item => item.key));
      const labels = {ready: 'Inseribile', review: 'Da verificare', present: 'Già presente', inserted: 'Inserita', linkable: 'Da collegare', linked: 'Collegata'};
      const counts = Object.keys(labels).map(key => `${labels[key]} ${results.filter(item => item.state === key).length}`);
      result.textContent = counts.join(' · ');
      const tbody = document.createDocumentFragment();
      for (const item of results) {
        const row = rows.find(source => source.key === item.key);
        const tr = document.createElement('tr');
        for (const text of [row.people.map(person => person.name).join(' / '), row.ownerName,
          row.rawState, labels[item.state], item.reason]) {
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
      rows = JSON.parse(await input.text()).rows;
      const response = await call({rows});
      render(response.data.results);
    });
    commit.onclick = () => run(async () => {
      const response = await call({rows, selected: [...approved].slice(0, 20)});
      render(response.data.results);
      await reload();
    });
  }
  window.CredipassPracticeReport = {mount};
})();
