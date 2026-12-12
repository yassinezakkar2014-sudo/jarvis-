import { h, icon, toast, modal, timeAgo, fmtTime, fmtDateTime } from '../ui.js';
import { api, state } from '../store.js';

export function panel(title, iconName, actions, ...body) {
  return h('section', { class: 'panel glass' },
    h('header', { class: 'panel-head' }, h('div', { class: 'panel-title' }, icon(iconName, 16), h('h2', {}, title)),
      h('div', { class: 'panel-actions' }, actions || [])),
    h('div', { class: 'panel-body' }, ...body));
}

const STATUS_CLASS = { queued: 'idle', running: 'warn', completed: 'ok', failed: 'bad', cancelled: 'idle' };

export function taskCard(t, { expanded = false } = {}) {
  const active = ['queued', 'running'].includes(t.status);
  const hist = h('ol', { class: 'task-history' }, (t.history || []).map(e =>
    h('li', { class: `lvl-${e.level}` }, h('time', {}, fmtTime(e.created_at)), h('span', {}, e.message))));
  const details = h('details', { class: 'task-details', open: expanded || null }, h('summary', {}, `Execution history (${t.history?.length || 0})`), hist);
  const card = h('article', { class: `task task-${t.status}`, 'data-id': t.id },
    h('div', { class: 'task-top' },
      h('div', { class: 'task-desc', title: t.description }, t.description),
      h('span', { class: `badge ${STATUS_CLASS[t.status]}` }, t.status)),
    h('div', { class: 'progress', role: 'progressbar', 'aria-valuenow': t.progress, 'aria-valuemin': 0, 'aria-valuemax': 100 },
      h('span', { style: { width: `${t.progress}%` } })),
    h('div', { class: 'task-meta' },
      h('span', { class: 'muted small' }, `${t.progress}% · ${t.input?.provider || ''} · ${timeAgo(t.created_at)}`),
      h('div', { class: 'task-btns' },
        t.result?.documentId ? h('a', { class: 'mini-btn', href: `#/documents?open=${t.result.documentId}` }, icon('file', 13), 'Result') : null,
        active ? h('button', { class: 'mini-btn danger', onclick: async e => {
          e.target.closest('button').disabled = true;
          try { await api(`/api/tasks/${t.id}/cancel`, { method: 'POST' }); toast('Task cancelled', 'success'); }
          catch (err) { toast(err.message, 'error'); e.target.closest('button').disabled = false; }
        } }, icon('x', 13), 'Cancel') : null)),
    t.error ? h('div', { class: 'error-box small' }, t.error) : null,
    details);
  return card;
}

export async function newTaskModal(preset = {}) {
  const docs = await api('/api/documents').catch(() => []);
  const type = h('select', { class: 'input' },
    h('option', { value: 'research' }, 'Web research — search, read sources, write a cited brief'),
    h('option', { value: 'document' }, 'Generate document — write a full document from a prompt'),
    h('option', { value: 'summarize' }, 'Summarize document — digest an uploaded file'));
  type.value = preset.type || 'research';
  const text = h('textarea', { class: 'input', rows: 4, placeholder: '' }, preset.text || '');
  const docSel = h('select', { class: 'input' }, docs.filter(d => d.readable).map(d => h('option', { value: d.id }, d.name)));
  if (preset.documentId) docSel.value = preset.documentId;
  const textWrap = h('label', { class: 'field' }, h('span', {}, 'Instructions'), text);
  const docWrap = h('label', { class: 'field' }, h('span', {}, 'Document'), docs.some(d => d.readable) ? docSel : h('p', { class: 'muted small' }, 'No text documents uploaded yet.'));
  const sync = () => {
    const t = type.value;
    textWrap.hidden = t === 'summarize'; docWrap.hidden = t !== 'summarize';
    text.placeholder = t === 'research' ? 'What should I research? e.g. “Latest developments in solid-state batteries”' : 'Describe the document, e.g. “A one-page project proposal for a community garden”';
  };
  type.onchange = sync; sync();
  const providerNote = state.status?.provider
    ? h('p', { class: 'muted small' }, `Runs on ${state.status.provider.label} · ${state.status.provider.model}`)
    : h('p', { class: 'error-box small' }, 'No AI provider is connected — the task will be rejected. Configure one in Integrations.');
  return modal('New agent task', h('div', { class: 'form' }, h('label', { class: 'field' }, h('span', {}, 'Type'), type), textWrap, docWrap, providerNote), [
    { label: 'Cancel', value: null },
    { label: 'Start task', primary: true, onClick: async () => {
      const t = type.value;
      const input = t === 'summarize' ? { documentId: Number(docSel.value) } : t === 'research' ? { query: text.value.trim() } : { prompt: text.value.trim() };
      if (t !== 'summarize' && !text.value.trim()) { toast('Please enter instructions', 'error'); return false; }
      if (t === 'summarize' && !docSel.value) { toast('Choose a document', 'error'); return false; }
      try {
        const task = await api('/api/tasks', { method: 'POST', body: { type: t, input } });
        toast('Task started', 'success');
        return task;
      } catch (e) { toast(e.message, 'error'); return false; }
    } },
  ]);
}

export function promptModal(title, label, { placeholder = '', submit = 'Go', multiline = false } = {}) {
  const input = multiline ? h('textarea', { class: 'input', rows: 4, placeholder }) : h('input', { class: 'input', placeholder });
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !multiline) input.closest('.modal').querySelector('.btn-primary').click(); });
  return modal(title, h('label', { class: 'field' }, h('span', {}, label), input), [
    { label: 'Cancel', value: null },
    { label: submit, primary: true, onClick: () => input.value.trim() || false },
  ]);
}

const KIND_ICON = { chat: 'chat', task: 'agents', memory: 'brain', document: 'file', calendar: 'calendar', search: 'globe', settings: 'settings', security: 'shield' };
export function activityItem(a) {
  return h('li', { class: 'act' }, h('span', { class: `act-ico k-${a.kind}` }, icon(KIND_ICON[a.kind] || 'activity', 14)),
    h('div', { class: 'act-main' }, h('div', { class: 'act-msg' }, a.message), h('time', { class: 'muted small', title: fmtDateTime(a.created_at) }, timeAgo(a.created_at))));
}
