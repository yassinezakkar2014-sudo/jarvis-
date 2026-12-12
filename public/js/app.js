import { h, icon, toast, stateLabel, stateClass, timeAgo, fmtDuration } from './ui.js';
import { api, state, bus, connectEvents, loadSettings } from './store.js';
import { voice } from './voice.js';
import { session } from './session.js';
import { dashboardView } from './views/dashboard.js';
import { chatView, voiceView, memoryView, agentsView, documentsView, researchView } from './views/pages.js';
import { calendarView, integrationsView, settingsView, securityView, logsView } from './views/pages2.js';

const ROUTES = [
  { path: 'dashboard', label: 'Dashboard', icon: 'dashboard', view: dashboardView },
  { path: 'chat', label: 'AI Chat', icon: 'chat', view: chatView },
  { path: 'voice', label: 'Voice Assistant', icon: 'mic', view: voiceView },
  { path: 'memory', label: 'Memory', icon: 'brain', view: memoryView },
  { path: 'agents', label: 'Agents & Tasks', icon: 'agents', view: agentsView, badge: () => state.tasks.filter(t => ['queued', 'running'].includes(t.status)).length },
  { path: 'documents', label: 'Documents', icon: 'file', view: documentsView },
  { path: 'research', label: 'Internet & Research', icon: 'globe', view: researchView },
  { path: 'calendar', label: 'Calendar', icon: 'calendar', view: calendarView },
  { path: 'integrations', label: 'Integrations', icon: 'plug', view: integrationsView },
  { path: 'settings', label: 'Settings', icon: 'settings', view: settingsView },
  { path: 'security', label: 'Security', icon: 'shield', view: securityView },
  { path: 'logs', label: 'System Logs', icon: 'logs', view: logsView },
];

/* ---------- sidebar ---------- */
const nav = document.getElementById('nav');
function renderNav() {
  const cur = currentPath();
  nav.replaceChildren(...ROUTES.map(r => {
    const n = r.badge?.() || 0;
    return h('a', { href: `#/${r.path}`, class: `nav-item ${cur === r.path ? 'active' : ''}`, 'aria-current': cur === r.path ? 'page' : null },
      icon(r.icon, 18), h('span', {}, r.label), n ? h('span', { class: 'nav-badge' }, n) : null);
  }));
}
document.getElementById('menu-btn').onclick = () => document.body.classList.toggle('nav-open');
document.getElementById('scrim').onclick = () => document.body.classList.remove('nav-open');

/* ---------- router ---------- */
const view = document.getElementById('view');
let cleanup = null;
const currentPath = () => (location.hash.replace(/^#\/?/, '').split('?')[0] || 'dashboard');
function route() {
  const path = currentPath();
  const r = ROUTES.find(x => x.path === path) || ROUTES[0];
  const params = new URLSearchParams(location.hash.split('?')[1] || '');
  try { cleanup?.(); } catch (e) { console.error(e); }
  view.replaceChildren();
  view.className = `view view-${r.path}`;
  document.title = `${r.label} · JARVIS`;
  try { cleanup = r.view(view, params) || null; }
  catch (e) { console.error(e); view.append(h('div', { class: 'error-box' }, `Failed to render ${r.label}: ${e.message}`)); }
  renderNav();
  document.body.classList.remove('nav-open');
  view.scrollTop = 0;
  view.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'ease-out' });
}
window.addEventListener('hashchange', route);

/* ---------- header ---------- */
const clock = document.getElementById('clock');
const greet = document.getElementById('greeting');
function tick() {
  const d = new Date();
  clock.textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  document.getElementById('date').textContent = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const hr = d.getHours();
  const name = state.settings?.userName;
  greet.textContent = `${hr < 5 ? 'Good evening' : hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening'}${name ? `, ${name}` : ''}`;
}
setInterval(tick, 1000);

document.getElementById('global-search').addEventListener('submit', e => {
  e.preventDefault();
  const v = e.target.q.value.trim();
  if (v) { location.hash = `#/research?q=${encodeURIComponent(v)}`; e.target.q.value = ''; }
});

const sysChip = document.getElementById('sys-chip');
function renderSysChip() {
  const s = state.status;
  if (!state.live) { sysChip.className = 'sys-chip bad'; sysChip.innerHTML = '<i></i>Backend unreachable'; return; }
  if (!s) { sysChip.className = 'sys-chip warn'; sysChip.innerHTML = '<i></i>Connecting…'; return; }
  const errs = Object.values(s.connections).filter(c => c.state === 'error').length + (s.internet.connected ? 0 : 1);
  const ok = s.provider && s.connections[s.provider.id]?.connected;
  sysChip.className = `sys-chip ${ok && !errs ? 'ok' : ok ? 'warn' : 'bad'}`;
  sysChip.innerHTML = `<i></i>${ok ? (errs ? `Online · ${errs} issue${errs > 1 ? 's' : ''}` : 'All systems online') : s.provider ? 'AI provider unreachable' : 'No AI provider'}`;
  sysChip.title = `Server uptime ${fmtDuration(s.server.uptimeSec)} · Node ${s.server.node}`;
}

/* ---------- bottom connection bar ---------- */
const bar = document.getElementById('conn-bar');
function renderBar() {
  const s = state.status;
  const items = [
    ['openai', 'OpenAI'], ['anthropic', 'Anthropic'], ['gemini', 'Gemini'], ['database', 'Database'], ['search', 'Web Search'],
  ].map(([id, label]) => {
    const c = s?.connections?.[id];
    const st = !state.live ? 'unknown' : c?.state || 'checking';
    const detail = c?.error || (c?.latencyMs != null ? `${c.latencyMs} ms` : stateLabel(st));
    return h('a', { class: `conn ${stateClass(st)}`, href: '#/integrations', title: `${label}: ${stateLabel(st)}${c?.error ? ` — ${c.error}` : ''}` },
      h('i', { class: 'dot' }), h('span', { class: 'conn-label' }, label), h('span', { class: 'conn-detail' }, detail.length > 22 ? stateLabel(st) : detail));
  });
  const ve = voice.engineState();
  items.push(h('a', { class: `conn ${stateClass(ve.state)}`, href: '#/voice', title: `Voice Engine: ${ve.detail}` },
    h('i', { class: 'dot' }), h('span', { class: 'conn-label' }, 'Voice Engine'), h('span', { class: 'conn-detail' }, voice.listening ? 'Listening' : voice.speaking ? 'Speaking' : stateLabel(ve.state))));
  const refresh = h('button', { class: 'icon-btn sm', title: 'Re-check all connections', 'aria-label': 'Re-check all connections', onclick: async () => {
    refresh.classList.add('spinning');
    try { await api('/api/status/refresh', { method: 'POST' }); } catch (e) { toast(e.message, 'error'); }
    refresh.classList.remove('spinning');
  } }, icon('refresh', 14));
  bar.replaceChildren(h('div', { class: 'conn-items' }, items),
    h('div', { class: 'conn-right' }, h('span', { class: 'muted small' }, s?.lastCheckedAt ? `Checked ${timeAgo(s.lastCheckedAt)}` : state.live ? 'Checking…' : 'Offline'), refresh));
}

/* ---------- auth gate ---------- */
bus.on('auth-required', () => {
  if (document.getElementById('auth-gate')) return;
  const inp = h('input', { class: 'input', type: 'password', placeholder: 'Access token', autocomplete: 'current-password' });
  const err = h('div', { class: 'bad-text small' });
  const gate = h('div', { id: 'auth-gate', class: 'modal-wrap show' }, h('form', { class: 'modal glass', onsubmit: async e => {
    e.preventDefault();
    try { await api('/api/auth', { method: 'POST', body: { token: inp.value } }); location.reload(); }
    catch (x) { err.textContent = x.message; }
  } }, h('div', { class: 'modal-head' }, h('h3', {}, 'JARVIS — Authentication required')), h('div', { class: 'modal-body' }, inp, err),
  h('div', { class: 'modal-actions' }, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Unlock'))));
  document.body.append(gate); inp.focus();
});

/* ---------- boot ---------- */
bus.on('status', () => { renderBar(); renderSysChip(); });
bus.on('live', () => { renderBar(); renderSysChip(); });
bus.on('tasks', renderNav);
bus.on('settings', tick);
voice.on('change', renderBar);
let lastTaskStatus = new Map();
bus.on('tasks', tasks => {
  for (const t of tasks) {
    const prev = lastTaskStatus.get(t.id);
    if (prev && prev !== t.status) {
      if (t.status === 'completed') toast(`Task complete: ${t.description}`, 'success', 5000);
      if (t.status === 'failed') toast(`Task failed: ${t.error}`, 'error', 6000);
    }
    lastTaskStatus.set(t.id, t.status);
  }
});
session.on('done', ({ reply }) => { if (reply.status === 'error') toast(reply.error, 'error', 6000); });
setInterval(renderBar, 15000);

tick(); renderBar(); renderSysChip();
loadSettings().catch(() => {});
connectEvents();
route();
