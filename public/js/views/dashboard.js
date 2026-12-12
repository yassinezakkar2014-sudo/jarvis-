import { h, icon, toast, fmtCompact, fmtNum, fmtBytes, stateLabel, stateClass, emptyState, spinner } from '../ui.js';
import { api, state, bus, loadTasks, loadActivity } from '../store.js';
import { session } from '../session.js';
import { voice } from '../voice.js';
import { Core } from '../core.js';
import { mountChat } from '../chat.js';
import { panel, taskCard, newTaskModal, promptModal, activityItem } from './shared.js';

export function coreWidget({ large = false } = {}) {
  const canvas = h('canvas', { class: 'core-canvas', 'aria-hidden': 'true' });
  const stateEl = h('div', { class: 'core-state' });
  const transcript = h('div', { class: 'core-transcript' });
  const mic = h('button', { class: 'core-mic', 'aria-label': 'Activate microphone', onclick: () => {
    if (voice.speaking) return voice.stopSpeaking();
    if (session.busy && !voice.listening) return session.stop();
    voice.toggle().catch(e => toast(e.message, 'error'));
  } });
  const el = h('div', { class: `core ${large ? 'core-lg' : ''}` }, canvas,
    h('div', { class: 'core-center' }, h('div', { class: 'core-logo' }, 'J.A.R.V.I.S'), stateEl),
    h('div', { class: 'core-controls' }, transcript, mic));
  const core = new Core(canvas);
  const LABEL = { idle: 'Standing by', listening: 'Listening', thinking: 'Thinking', speaking: 'Speaking' };
  function sync() {
    const m = voice.mode();
    el.dataset.mode = m;
    stateEl.textContent = LABEL[m];
    mic.replaceChildren(icon(voice.listening ? 'mic' : voice.speaking || session.busy ? 'stop' : 'mic', 22),
      h('span', {}, voice.listening ? 'Tap to send' : voice.speaking ? 'Stop speaking' : session.busy ? 'Stop' : 'Tap to speak'));
    mic.classList.toggle('on', voice.listening);
    mic.disabled = !voice.support.recognition && !session.busy && !voice.speaking;
    if (!voice.support.recognition) mic.title = 'Speech recognition is not supported in this browser';
    if (!voice.listening) transcript.textContent = voice.error || (session.busy ? (session.phase === 'searching' ? 'Searching the web…' : 'Processing your request…') : '');
    transcript.classList.toggle('err', !!voice.error && !voice.listening);
  }
  const offs = [voice.on('change', sync), session.on('phase', sync), voice.on('transcript', t => { transcript.textContent = t || 'Listening…'; })];
  sync();
  return { el, destroy: () => { core.destroy(); offs.forEach(f => f()); } };
}

function statusPanel() {
  const body = h('div', { class: 'status-list' });
  const refresh = h('button', { class: 'icon-btn', title: 'Re-check connections', 'aria-label': 'Re-check connections', onclick: async () => {
    refresh.classList.add('spinning');
    try { await api('/api/status/refresh', { method: 'POST' }); toast('Connections re-checked', 'success'); }
    catch (e) { toast(e.message, 'error'); }
    refresh.classList.remove('spinning');
  } }, icon('refresh', 16));
  function row(ic, label, value, sub, cls) {
    return h('div', { class: 'srow' }, h('span', { class: 'srow-ico' }, icon(ic, 15)),
      h('div', { class: 'srow-main' }, h('div', { class: 'srow-label' }, label), sub ? h('div', { class: 'srow-sub' }, sub) : null),
      h('div', { class: `srow-val ${cls || ''}` }, value));
  }
  function bar(pct) { return h('div', { class: 'mini-bar' }, h('span', { style: { width: `${Math.min(100, pct).toFixed(1)}%` } })); }
  function render(s) {
    if (!s) { body.replaceChildren(spinner('Contacting backend…')); return; }
    const p = s.provider, pc = p ? s.connections[p.id] : null;
    const u = s.usage, m = s.memory;
    const sysUsed = (m.systemTotal - m.systemFree) / m.systemTotal * 100;
    const maxDay = Math.max(1, ...u.last7.map(d => d.tokens));
    body.replaceChildren(
      row('cpu', 'Active AI provider', p ? p.label : 'None', p ? null : h('a', { href: '#/integrations' }, 'Configure a provider'), p ? 'ok' : 'idle'),
      row('sparkle', 'Selected model', p ? h('a', { href: '#/integrations', class: 'mono', title: 'Change model' }, p.model || '—') : '—'),
      row('plug', 'API connection', pc ? h('span', { class: `pill ${stateClass(pc.state)}` }, h('i'), stateLabel(pc.state)) : '—',
        pc?.error ? h('span', { class: 'bad-text', title: pc.error }, pc.error) : pc?.latencyMs != null ? `${pc.latencyMs} ms · ${pc.modelCount} models` : null),
      row('activity', 'Token usage', h('span', {}, fmtCompact(u.today.input + u.today.output), h('small', {}, ' today')),
        h('div', {}, h('div', { class: 'spark' }, u.last7.length ? u.last7.map(d => h('span', { title: `${d.day}: ${fmtNum(d.tokens)} tokens`, style: { height: `${8 + d.tokens / maxDay * 92}%` } })) : h('em', { class: 'muted' }, 'no requests yet')),
          `${fmtNum(u.total.input + u.total.output)} total · ${fmtNum(u.total.requests)} requests`)),
      row('brain', 'Memory utilization', fmtBytes(m.rss),
        h('div', {}, bar(sysUsed), `System ${sysUsed.toFixed(0)}% of ${fmtBytes(m.systemTotal)} · heap ${fmtBytes(m.heapUsed)} · ${fmtNum(s.counts.memories)} memories`)),
      row('database', 'Database', h('span', { class: `pill ${s.database.ok ? 'ok' : 'bad'}` }, h('i'), s.database.ok ? 'Online' : 'Error'),
        s.database.ok ? `SQLite · ${fmtBytes(s.database.sizeBytes)} · ${s.database.latencyMs} ms` : s.database.error),
      row('wifi', 'Internet connectivity', h('span', { class: `pill ${stateClass(s.internet.state)}` }, h('i'), stateLabel(s.internet.state)),
        s.internet.connected ? `${s.internet.latencyMs} ms via ${s.internet.probe}` : s.internet.error || null),
    );
  }
  render(state.status);
  const off = bus.on('status', render);
  return { el: panel('System Status', 'activity', [refresh], body), destroy: off };
}

function quickActions() {
  const actions = [
    { ic: 'chat', label: 'Intelligent Chat', sub: 'Open full chat', run: () => { location.hash = '#/chat'; } },
    { ic: 'globe', label: 'Internet Search', sub: 'Search the live web', run: async () => {
      const qy = await promptModal('Internet search', 'What do you want to find?', { placeholder: 'e.g. best practices for home network security', submit: 'Search' });
      if (qy) location.hash = `#/research?q=${encodeURIComponent(qy)}`;
    } },
    { ic: 'calendar', label: 'Calendar', sub: 'Events & schedule', run: () => { location.hash = '#/calendar'; } },
    { ic: 'file', label: 'Files', sub: 'Documents & uploads', run: () => { location.hash = '#/documents'; } },
    { ic: 'docPlus', label: 'Generate Document', sub: 'AI-written document', run: () => newTaskModal({ type: 'document' }) },
    { ic: 'mic', label: 'Start Voice Conversation', sub: 'Hands-free mode', run: async () => {
      try { voice.conversationMode = true; await voice.start(); toast('Voice conversation started — speak now', 'success'); }
      catch (e) { voice.conversationMode = false; toast(e.message, 'error'); }
    } },
  ];
  const grid = h('div', { class: 'qa-grid' }, actions.map(a => h('button', { class: 'qa', onclick: a.run },
    h('span', { class: 'qa-ico' }, icon(a.ic, 20)), h('span', { class: 'qa-label' }, a.label), h('span', { class: 'qa-sub' }, a.sub))));
  return { el: panel('Quick Actions', 'sparkle', null, grid), destroy: () => {} };
}

function tasksPanel() {
  const body = h('div', { class: 'task-list' });
  const add = h('button', { class: 'icon-btn', title: 'New task', 'aria-label': 'New task', onclick: () => newTaskModal() }, icon('plus', 16));
  let loaded = false, failed = null;
  function render() {
    if (failed) { body.replaceChildren(h('div', { class: 'error-box' }, failed)); return; }
    if (!loaded) { body.replaceChildren(spinner()); return; }
    const active = state.tasks.filter(t => ['queued', 'running'].includes(t.status));
    const recent = state.tasks.filter(t => !['queued', 'running'].includes(t.status)).slice(0, Math.max(0, 4 - active.length));
    if (!active.length && !recent.length) {
      body.replaceChildren(emptyState('agents', 'No agent tasks', 'Start a research or document task.', h('button', { class: 'btn btn-sm btn-primary', onclick: () => newTaskModal() }, 'New task')));
      return;
    }
    const openIds = new Set([...body.querySelectorAll('details[open]')].map(d => d.closest('.task').dataset.id));
    body.replaceChildren(...[...active, ...recent].map(t => taskCard(t, { expanded: openIds.has(String(t.id)) })),
      h('a', { class: 'panel-link', href: '#/agents' }, `View all tasks →`));
  }
  loadTasks().then(() => { loaded = true; render(); }).catch(e => { failed = e.message; render(); });
  render();
  const off = bus.on('tasks', () => { loaded = true; render(); });
  return { el: panel('Active Tasks', 'agents', [add], body), destroy: off };
}

function activityPanel() {
  const list = h('ul', { class: 'act-list' });
  let loaded = false;
  function render() {
    if (!loaded) { list.replaceChildren(spinner()); return; }
    if (!state.activity.length) { list.replaceChildren(emptyState('activity', 'No activity yet', 'Actions you take will appear here.')); return; }
    list.replaceChildren(...state.activity.slice(0, 12).map(activityItem));
  }
  loadActivity().then(() => { loaded = true; render(); }).catch(e => list.replaceChildren(h('div', { class: 'error-box' }, e.message)));
  render();
  const offs = [bus.on('activity', render)];
  const iv = setInterval(render, 30000); // keep relative times fresh
  return { el: panel('Recent Activity', 'activity', null, list), destroy: () => { offs.forEach(f => f()); clearInterval(iv); } };
}

function conversationPanel() {
  const box = h('div', { class: 'chat-host' });
  const chat = mountChat(box, { compact: true });
  const title = h('span', { class: 'muted small conv-title' });
  const syncTitle = () => { title.textContent = session.title || 'New conversation'; };
  const off = session.on('change', syncTitle); syncTitle();
  const el = panel('Conversation', 'chat', [title,
    h('button', { class: 'icon-btn', title: 'New conversation', 'aria-label': 'New conversation', onclick: () => session.newChat() }, icon('plus', 16)),
    h('a', { class: 'icon-btn', href: '#/chat', title: 'Open in AI Chat', 'aria-label': 'Open in AI Chat' }, icon('chevR', 16))], box);
  el.classList.add('panel-chat');
  return { el, destroy: () => { chat.destroy(); off(); } };
}

export function dashboardView(root) {
  const parts = { status: statusPanel(), qa: quickActions(), core: coreWidget(), conv: conversationPanel(), tasks: tasksPanel(), act: activityPanel() };
  const corePanel = h('section', { class: 'panel glass panel-core' }, parts.core.el);
  root.append(h('div', { class: 'dash' },
    h('div', { class: 'dash-col dash-left' }, parts.status.el, parts.qa.el),
    h('div', { class: 'dash-col dash-center' }, corePanel, parts.conv.el),
    h('div', { class: 'dash-col dash-right' }, parts.tasks.el, parts.act.el)));
  return () => Object.values(parts).forEach(p => p.destroy());
}
