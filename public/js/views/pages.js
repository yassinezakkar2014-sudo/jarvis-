import { h, icon, toast, modal, confirmDialog, timeAgo, fmtDateTime, fmtBytes, emptyState, spinner, errorBox } from '../ui.js';
import { api, state, bus, loadTasks } from '../store.js';
import { session } from '../session.js';
import { voice } from '../voice.js';
import { mountChat } from '../chat.js';
import { renderMarkdown } from '../markdown.js';
import { coreWidget } from './dashboard.js';
import { panel, taskCard, newTaskModal } from './shared.js';

export function pageHead(title, sub, ...actions) {
  return h('div', { class: 'page-head' }, h('div', {}, h('h1', {}, title), sub ? h('p', { class: 'muted' }, sub) : null), h('div', { class: 'page-actions' }, actions));
}

/* ================= AI Chat ================= */
export function chatView(root) {
  const listEl = h('ul', { class: 'conv-list' });
  const filter = h('input', { class: 'input input-sm', placeholder: 'Filter conversations…', oninput: () => render() });
  let convs = null, error = null;
  async function load() {
    try { convs = await api('/api/conversations'); error = null; } catch (e) { error = e.message; }
    render();
  }
  function render() {
    if (error) return listEl.replaceChildren(errorBox(error, load));
    if (!convs) return listEl.replaceChildren(spinner());
    const f = filter.value.toLowerCase();
    const items = convs.filter(c => c.title.toLowerCase().includes(f));
    if (!items.length) return listEl.replaceChildren(emptyState('chat', convs.length ? 'No matches' : 'No conversations yet'));
    listEl.replaceChildren(...items.map(c => h('li', { class: `conv ${c.id === session.conversationId ? 'active' : ''}` },
      h('button', { class: 'conv-open', onclick: () => session.load(c.id).catch(e => toast(e.message, 'error')) },
        h('span', { class: 'conv-name' }, c.title), h('span', { class: 'muted small' }, `${c.message_count} msgs · ${timeAgo(c.updated_at)}`)),
      h('button', { class: 'icon-btn sm', title: 'Rename', 'aria-label': 'Rename conversation', onclick: async () => {
        const inp = h('input', { class: 'input', value: c.title });
        const ok = await modal('Rename conversation', inp, [{ label: 'Cancel', value: false }, { label: 'Save', primary: true, onClick: () => inp.value.trim() || false }]);
        if (ok) { await api(`/api/conversations/${c.id}`, { method: 'PATCH', body: { title: ok } }); if (session.conversationId === c.id) session.title = ok; load(); }
      } }, icon('settings', 13)),
      h('button', { class: 'icon-btn sm', title: 'Delete', 'aria-label': 'Delete conversation', onclick: async () => {
        if (!await confirmDialog('Delete conversation', `Delete “${c.title}” and all its messages?`, 'Delete')) return;
        try { await api(`/api/conversations/${c.id}`, { method: 'DELETE' }); if (session.conversationId === c.id) session.newChat(); toast('Conversation deleted', 'success'); load(); }
        catch (e) { toast(e.message, 'error'); }
      } }, icon('trash', 13)))));
  }
  // Provider / model override for this session
  const provSel = h('select', { class: 'input input-sm', 'aria-label': 'Provider' });
  const modelSel = h('select', { class: 'input input-sm', 'aria-label': 'Model' });
  async function fillProviders() {
    const conns = state.status?.connections || {};
    const avail = ['openai', 'anthropic', 'gemini'].filter(id => conns[id]?.configured);
    provSel.replaceChildren(h('option', { value: '' }, `Default (${state.status?.provider?.label || 'none'})`), ...avail.map(id => h('option', { value: id }, conns[id].label)));
    provSel.value = session.provider || '';
    await fillModels();
  }
  async function fillModels() {
    const id = provSel.value || state.status?.provider?.id;
    modelSel.replaceChildren(h('option', { value: '' }, 'Default model'));
    if (!id) return;
    try {
      const { models } = await api(`/api/providers/${id}/models`);
      modelSel.append(...models.map(m => h('option', { value: m }, m)));
      modelSel.value = models.includes(session.model) ? session.model : '';
    } catch { /* provider unreachable: default only */ }
  }
  provSel.onchange = () => { session.provider = provSel.value || null; session.model = null; fillModels(); session.emit('change'); };
  modelSel.onchange = () => { session.model = modelSel.value || null; session.emit('change'); };

  const chatHost = h('div', { class: 'chat-host' });
  const chat = mountChat(chatHost);
  root.append(pageHead('AI Chat', 'Streaming conversations with your connected models, memory and files.', provSel, modelSel,
    h('button', { class: 'btn btn-primary', onclick: () => { session.newChat(); chat.focus(); } }, icon('plus', 16), 'New chat')),
  h('div', { class: 'chat-layout' },
    h('aside', { class: 'panel glass conv-panel' }, h('div', { class: 'panel-body' }, filter, listEl)),
    h('section', { class: 'panel glass panel-chat' }, chatHost)));
  load(); fillProviders();
  const offs = [session.on('conversations', load), session.on('change', render), session.on('done', load)];
  chat.focus();
  return () => { chat.destroy(); offs.forEach(f => f()); };
}

/* ================= Voice ================= */
export function voiceView(root) {
  const core = coreWidget({ large: true });
  const log = h('div', { class: 'voice-log' });
  const conv = h('input', { type: 'checkbox' });
  const auto = h('input', { type: 'checkbox' });
  const eng = h('div', { class: 'voice-engine' });
  function sync() {
    conv.checked = voice.conversationMode;
    auto.checked = state.settings?.voice?.autoSpeak !== false;
    const e = voice.engineState();
    eng.replaceChildren(
      h('div', { class: 'srow' }, h('div', { class: 'srow-main' }, h('div', { class: 'srow-label' }, 'Voice engine'), h('div', { class: 'srow-sub' }, e.detail)), h('span', { class: `pill ${e.state === 'ready' ? 'ok' : 'bad'}` }, h('i'), e.state)),
      h('div', { class: 'srow' }, h('div', { class: 'srow-main' }, h('div', { class: 'srow-label' }, 'Microphone permission')), h('span', { class: 'mono small' }, voice.micPermission)),
      h('div', { class: 'srow' }, h('div', { class: 'srow-main' }, h('div', { class: 'srow-label' }, 'Speech voices')), h('span', { class: 'mono small' }, String(voice.voices().length))),
      h('p', { class: 'muted small' }, 'Speech recognition uses your browser’s built-in engine; some browsers process audio on their vendor’s servers.'));
  }
  function renderLog() {
    const msgs = session.messages.slice(-8);
    if (!msgs.length) return log.replaceChildren(emptyState('mic', 'Say something', 'Tap the microphone and speak. Replies are read aloud.'));
    log.replaceChildren(...msgs.map(m => {
      const b = h('div', { class: 'md' }); renderMarkdown(b, m.content || (m.status === 'streaming' ? '…' : m.error || ''));
      return h('div', { class: `vmsg vmsg-${m.role}` }, h('strong', {}, m.role === 'user' ? 'You' : 'JARVIS'), b);
    }));
    log.scrollTop = log.scrollHeight;
  }
  root.append(pageHead('Voice Assistant', 'Hands-free conversation with JARVIS.'),
    h('div', { class: 'voice-layout' },
      h('section', { class: 'panel glass panel-core' }, core.el),
      h('div', { class: 'dash-col' },
        panel('Controls', 'settings', null,
          h('label', { class: 'switch' }, conv, h('span', {}, 'Conversation mode (keep listening after each reply)')),
          h('label', { class: 'switch' }, auto, h('span', {}, 'Read replies aloud')),
          h('div', { class: 'btn-row' },
            h('button', { class: 'btn btn-primary', onclick: () => voice.start().catch(e => toast(e.message, 'error')) }, icon('mic', 16), 'Start listening'),
            h('button', { class: 'btn', onclick: () => voice.cancel() }, icon('stop', 16), 'Stop all'),
            h('a', { class: 'btn', href: '#/settings' }, icon('settings', 16), 'Voice settings')), eng),
        panel('Transcript', 'chat', [h('button', { class: 'icon-btn', title: 'New conversation', onclick: () => session.newChat() }, icon('plus', 16))], log))));
  conv.onchange = () => { voice.conversationMode = conv.checked; if (conv.checked && !voice.listening && !session.busy) voice.start().catch(e => toast(e.message, 'error')); };
  auto.onchange = async () => {
    const { saveSettings } = await import('../store.js');
    await saveSettings({ voice: { ...(state.settings.voice || {}), autoSpeak: auto.checked } }).catch(e => toast(e.message, 'error'));
  };
  sync(); renderLog();
  let raf = 0;
  const offs = [voice.on('change', sync), voice.on('voices', sync), session.on('change', renderLog),
    session.on('delta', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(renderLog); })];
  return () => { core.destroy(); offs.forEach(f => f()); };
}

/* ================= Memory ================= */
export function memoryView(root) {
  const list = h('div', { class: 'mem-grid' });
  const content = h('textarea', { class: 'input', rows: 2, placeholder: 'Something JARVIS should remember, e.g. “I prefer metric units” or “My project deadline is March 3”' });
  const cat = h('select', { class: 'input' }, ['general', 'preference', 'personal', 'work', 'project'].map(c => h('option', { value: c }, c)));
  const filter = h('input', { class: 'input input-sm', placeholder: 'Search memories…', oninput: () => render() });
  let mems = null, error = null;
  async function load() { try { mems = await api('/api/memories'); error = null; } catch (e) { error = e.message; } render(); }
  function render() {
    if (error) return list.replaceChildren(errorBox(error, load));
    if (!mems) return list.replaceChildren(spinner());
    const f = filter.value.toLowerCase();
    const items = mems.filter(m => m.content.toLowerCase().includes(f) || m.category.includes(f));
    if (!items.length) return list.replaceChildren(emptyState('brain', mems.length ? 'No matches' : 'No memories stored', 'Pinned memories are included in every conversation.'));
    list.replaceChildren(...items.map(m => h('article', { class: `mem glass ${m.pinned ? 'pinned' : ''}` },
      h('div', { class: 'mem-top' }, h('span', { class: 'badge idle' }, m.category), h('span', { class: 'muted small' }, timeAgo(m.created_at))),
      h('p', {}, m.content),
      h('div', { class: 'mem-btns' },
        h('button', { class: `mini-btn ${m.pinned ? 'on' : ''}`, title: m.pinned ? 'Included in context — click to exclude' : 'Excluded — click to include', onclick: async () => {
          await api(`/api/memories/${m.id}`, { method: 'PATCH', body: { pinned: !m.pinned } }).catch(e => toast(e.message, 'error'));
        } }, icon('pin', 13), m.pinned ? 'Active' : 'Inactive'),
        h('button', { class: 'mini-btn', onclick: async () => {
          const ta = h('textarea', { class: 'input', rows: 4 }, m.content);
          const v = await modal('Edit memory', ta, [{ label: 'Cancel', value: false }, { label: 'Save', primary: true, onClick: () => ta.value.trim() || false }]);
          if (v) await api(`/api/memories/${m.id}`, { method: 'PATCH', body: { content: v } }).catch(e => toast(e.message, 'error'));
        } }, 'Edit'),
        h('button', { class: 'mini-btn danger', onclick: async () => {
          if (await confirmDialog('Forget memory', 'Permanently delete this memory?', 'Forget'))
            await api(`/api/memories/${m.id}`, { method: 'DELETE' }).then(() => toast('Memory forgotten', 'success')).catch(e => toast(e.message, 'error'));
        } }, icon('trash', 13))))));
  }
  const form = h('form', { class: 'mem-form', onsubmit: async e => {
    e.preventDefault();
    if (!content.value.trim()) return;
    try { await api('/api/memories', { method: 'POST', body: { content: content.value, category: cat.value } }); content.value = ''; toast('Memory stored', 'success'); }
    catch (err) { toast(err.message, 'error'); }
  } }, content, cat, h('button', { class: 'btn btn-primary', type: 'submit' }, icon('plus', 16), 'Remember'));
  root.append(pageHead('Memory', 'Long-term facts JARVIS uses to personalise every answer.', filter), h('section', { class: 'panel glass' }, h('div', { class: 'panel-body' }, form)), list);
  load();
  const off = bus.on('memories', load);
  return off;
}

/* ================= Agents & Tasks ================= */
export function agentsView(root) {
  const list = h('div', { class: 'task-grid' });
  const filter = h('select', { class: 'input input-sm', onchange: () => render() },
    ['all', 'running', 'queued', 'completed', 'failed', 'cancelled'].map(s => h('option', { value: s }, s)));
  let loaded = false, error = null;
  function render() {
    if (error) return list.replaceChildren(errorBox(error, () => loadTasks().then(() => { error = null; loaded = true; render(); }).catch(e => { error = e.message; render(); })));
    if (!loaded) return list.replaceChildren(spinner());
    const items = state.tasks.filter(t => filter.value === 'all' || t.status === filter.value);
    if (!items.length) return list.replaceChildren(emptyState('agents', 'No tasks', 'Agents research the web, write documents and summarise files in the background.',
      h('button', { class: 'btn btn-primary btn-sm', onclick: () => newTaskModal() }, 'New task')));
    const open = new Set([...list.querySelectorAll('details[open]')].map(d => d.closest('.task').dataset.id));
    list.replaceChildren(...items.map(t => {
      const c = taskCard(t, { expanded: open.has(String(t.id)) });
      if (!['queued', 'running'].includes(t.status)) c.querySelector('.task-btns').append(h('button', { class: 'mini-btn', title: 'Delete', onclick: () => api(`/api/tasks/${t.id}`, { method: 'DELETE' }).catch(e => toast(e.message, 'error')) }, icon('trash', 13)));
      return c;
    }));
  }
  root.append(pageHead('Agents & Tasks', 'Background agents with live progress and execution history.', filter,
    h('button', { class: 'btn btn-primary', onclick: () => newTaskModal() }, icon('plus', 16), 'New task')), list);
  loadTasks().then(() => { loaded = true; render(); }).catch(e => { error = e.message; render(); });
  render();
  return bus.on('tasks', () => { loaded = true; render(); });
}

/* ================= Documents ================= */
export function documentsView(root, params) {
  const list = h('div', { class: 'doc-table' });
  const input = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => upload(input.files) });
  const drop = h('div', { class: 'dropzone', tabindex: 0, role: 'button', onclick: () => input.click(), onkeydown: e => { if (e.key === 'Enter') input.click(); } },
    icon('upload', 26), h('div', {}, h('strong', {}, 'Drop files here'), ' or click to upload'), h('div', { class: 'muted small' }, 'Text, code, Markdown, CSV, JSON and images · up to 25 MB each'), input);
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('drag'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('drag'); upload(e.dataTransfer.files); });
  let docs = null, error = null;
  async function upload(files) {
    if (!files.length) return;
    const fd = new FormData(); for (const f of files) fd.append('files', f);
    drop.classList.add('busy');
    try { const r = await api('/api/documents', { method: 'POST', form: fd }); toast(`Uploaded ${r.length} file(s)`, 'success'); }
    catch (e) { toast(`Upload failed: ${e.message}`, 'error'); }
    drop.classList.remove('busy'); input.value = '';
  }
  async function load() { try { docs = await api('/api/documents'); error = null; } catch (e) { error = e.message; } render(); }
  async function preview(id) {
    const body = h('div', { class: 'doc-preview' }, spinner());
    modal('Document', body, [{ label: 'Close', value: true }]);
    try {
      const d = await api(`/api/documents/${id}`);
      body.closest('.modal').querySelector('h3').textContent = d.name;
      if (d.image) body.replaceChildren(h('img', { src: `/api/documents/${id}/download?inline=1`, alt: d.name }));
      else if (d.text == null) body.replaceChildren(h('p', { class: 'muted' }, 'This file type cannot be previewed.'));
      else if (/markdown/.test(d.mime) || /\.md$/i.test(d.name)) { const m = h('div', { class: 'md' }); renderMarkdown(m, d.text); body.replaceChildren(m); }
      else body.replaceChildren(h('pre', { class: 'plain' }, d.text));
    } catch (e) { body.replaceChildren(errorBox(e.message)); }
  }
  function render() {
    if (error) return list.replaceChildren(errorBox(error, load));
    if (!docs) return list.replaceChildren(spinner());
    if (!docs.length) return list.replaceChildren(emptyState('file', 'No documents', 'Uploaded files and AI-generated documents appear here.'));
    list.replaceChildren(h('table', {}, h('thead', {}, h('tr', {}, ['Name', 'Origin', 'Size', 'Added', ''].map(c => h('th', {}, c)))),
      h('tbody', {}, docs.map(d => h('tr', {},
        h('td', {}, h('button', { class: 'link', onclick: () => preview(d.id) }, icon(d.image ? 'eye' : 'file', 14), d.name)),
        h('td', {}, h('span', { class: 'badge idle' }, d.origin)), h('td', { class: 'mono small' }, fmtBytes(d.size)),
        h('td', { class: 'muted small' }, fmtDateTime(d.created_at)),
        h('td', { class: 'row-btns' },
          (d.readable || d.image) ? h('button', { class: 'mini-btn', title: 'Attach to chat', onclick: () => { session.queueAttachment(d); location.hash = '#/chat'; } }, icon('chat', 13), 'Ask') : null,
          d.readable ? h('button', { class: 'mini-btn', title: 'Summarize with an agent', onclick: () => newTaskModal({ type: 'summarize', documentId: d.id }) }, icon('agents', 13), 'Summarize') : null,
          h('a', { class: 'mini-btn', href: `/api/documents/${d.id}/download`, title: 'Download' }, icon('download', 13)),
          h('button', { class: 'mini-btn danger', title: 'Delete', onclick: async () => {
            if (await confirmDialog('Delete document', `Delete “${d.name}”?`, 'Delete'))
              api(`/api/documents/${d.id}`, { method: 'DELETE' }).then(() => toast('Deleted', 'success')).catch(e => toast(e.message, 'error'));
          } }, icon('trash', 13))))))));
  }
  root.append(pageHead('Documents', 'Files you upload and documents your agents produce.',
    h('button', { class: 'btn btn-primary', onclick: () => newTaskModal({ type: 'document' }) }, icon('docPlus', 16), 'Generate document')),
  drop, h('section', { class: 'panel glass' }, h('div', { class: 'panel-body' }, list)));
  load();
  if (params.get('open')) preview(params.get('open'));
  return bus.on('documents', load);
}

/* ================= Internet & Research ================= */
export function researchView(root, params) {
  const qIn = h('input', { class: 'input input-lg', placeholder: 'Search the web…', value: params.get('q') || '', 'aria-label': 'Search query' });
  const results = h('div', { class: 'results' });
  const engine = h('span', { class: 'muted small' }, `Engine: ${state.settings?.searchEngine || '…'}`);
  async function run() {
    const qv = qIn.value.trim(); if (!qv) return;
    history.replaceState(null, '', `#/research?q=${encodeURIComponent(qv)}`);
    results.replaceChildren(spinner('Searching…'));
    try {
      const r = await api(`/api/search?q=${encodeURIComponent(qv)}`);
      engine.textContent = `Engine: ${r.engine} · ${r.results.length} results`;
      if (!r.results.length) return results.replaceChildren(emptyState('search', 'No results', 'Try different keywords.'));
      results.replaceChildren(
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn btn-primary', onclick: () => { session.web = true; session.newChat(); location.hash = '#/chat'; setTimeout(() => session.send(qv), 50); } }, icon('sparkle', 16), 'Ask JARVIS with web context'),
          h('button', { class: 'btn', onclick: () => api('/api/tasks', { method: 'POST', body: { type: 'research', input: { query: qv } } }).then(() => { toast('Research agent started', 'success'); location.hash = '#/agents'; }).catch(e => toast(e.message, 'error')) }, icon('agents', 16), 'Deep research agent')),
        ...r.results.map(x => h('article', { class: 'result glass' },
          h('a', { href: x.url, target: '_blank', rel: 'noopener noreferrer', class: 'result-title' }, x.title),
          h('div', { class: 'result-url mono small' }, x.url), h('p', { class: 'muted' }, x.snippet))));
    } catch (e) { results.replaceChildren(errorBox(e.message, run)); }
  }
  root.append(pageHead('Internet & Research', 'Live web search and autonomous research agents.', engine),
    h('form', { class: 'search-bar', onsubmit: e => { e.preventDefault(); run(); } }, icon('search', 20), qIn, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Search')),
    results);
  if (qIn.value) run(); else results.replaceChildren(emptyState('globe', 'Search the internet', 'Results come from the configured search engine (Integrations).'));
  qIn.focus();
}
