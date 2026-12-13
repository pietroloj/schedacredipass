(function () {
  'use strict';
  const date = new Intl.DateTimeFormat('it-IT', {dateStyle:'short',timeStyle:'short',timeZone:'Europe/Rome'});
  const el = (tag, text, className) => {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  function mount(target, practiceId, api, stateLabel, draftNotes) {
    const timeline = el('section', '', 'progress-timeline');
    timeline.append(el('h4','Timeline interna'));
    target.append(timeline);
    if (!practiceId || !api) {
      timeline.append(el('p','Apri un fascicolo collegato per vedere la timeline.','empty'));
      return;
    }
    const list = el('ol','','progress-timeline-list');
    const status = el('p','Caricamento attività…','empty');
    status.setAttribute('role','status');
    const form = el('form');
    form.hidden = true;
    const label = el('label','Nota interna');
    const input = el('textarea');
    input.maxLength = 2000;
    input.rows = 3;
    input.required = true;
    input.placeholder = 'Scrivi un aggiornamento sulla pratica';
    input.value = draftNotes.get(practiceId)?.text || '';
    label.append(input);
    const save = el('button','Salva nota','progress-note-save');
    save.type = 'submit';
    form.append(label,save);
    timeline.append(list,form,status);

    function render(data) {
      list.replaceChildren(...data.entries.map(entry => {
        const row = el('li');
        row.append(el('strong',entry.title || 'Attività'),
          el('small',[entry.time ? date.format(entry.time) : '',entry.author].filter(Boolean).join(' · ')));
        if (entry.status) row.append(el('p',stateLabel(entry.status)));
        if (entry.description) row.append(el('p',entry.description));
        return row;
      }));
      form.hidden = !data.canWrite;
      status.textContent = data.entries.length ? '' : 'Nessuna attività registrata.';
    }

    input.oninput = () => {
      const current = draftNotes.get(practiceId);
      if (current?.text !== input.value) draftNotes.set(practiceId,{text:input.value,id:crypto.randomUUID()});
    };
    form.onsubmit = async event => {
      event.preventDefault();
      const value = input.value.trim();
      if (!value || save.disabled) return;
      const current = draftNotes.get(practiceId) || {text: input.value,id:crypto.randomUUID()};
      draftNotes.set(practiceId,current);
      save.disabled = true;
      input.disabled = true;
      status.textContent = 'Salvataggio…';
      try {
        const result = await api.add(practiceId,value,current.id);
        draftNotes.delete(practiceId);
        input.value = '';
        render(result);
        status.textContent = 'Nota salvata.';
      } catch (error) {
        status.textContent = error.message || 'Salvataggio non riuscito. Riprova.';
      } finally {
        save.disabled = false;
        input.disabled = false;
      }
    };
    api.read(practiceId).then(render).catch(error => {
      status.textContent = error.message || 'Timeline non disponibile.';
    });
  }
  window.CredipassPracticeTimeline = {mount};
})();
