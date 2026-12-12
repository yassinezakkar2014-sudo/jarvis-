import { h, icon, toast, modal, confirmDialog, fmtTime, fmtDateTime, emptyState, spinner, errorBox, stateLabel, stateClass, parseDate } from '../ui.js';
import { api, state, bus, loadSettings, saveSettings } from '../store.js';
import { voice } from '../voice.js';
import { pageHead } from './pages.js';
import { panel } from './shared.js';

/* ================= Calendar ================= */
const pad = n => String(n).padStart(2, '0');
const localInput = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

async function eventModal(ev, defaultDate) {
  const start = ev ? new Date(ev.start) : new Date(defaultDate || Date.now());
  if (!ev && defaultDate) start.setHours(9, 0, 0, 0);
  const end = ev?.end ? new Date(ev.end) : new Date(start.getTime() + 3600_000);
  const f = {
    title: h('input', { class: 'input', value: ev?.title || '', placeholder: 'Event title' }),
    desc: h('textarea', { class: 'input', rows: 3, placeholder: 'Notes (optional)' }, ev?.description || ''),
    start: h('input', { class: 'input', type: 'datetime-local', value: localInput(start) }),
    end: h('input', { class: 'input', type: 'datetime-local', value: localInput(end) }),
    allDay: h('input', { type: 'checkbox', checked: ev?.all_day ? true : null }),
  };
  const actions = [{ label: 'Cancel', value: null }];
  if (ev) actions.push({ label: 'Delete', danger: true, onClick: async () => {
    try { await api(`/api/calendar/${ev.id}`, { method: 'DELETE' }); toast('Event deleted', 'success'); return true; } catch (e) { toast(e.message, 'error'); return false; }
  } });
  actions.push({ label: ev ? 'Save' : 'Create', primary: true, onClick: async () => {
    if (!f.title.value.trim() || !f.start.value) { toast('Title and start are required', 'error'); return false; }
    const body = { title: f.title.value, description: f.desc.value, start: new Date(f.start.value).toISOString(),
      end: f.end.value ? new Date(f.end.value).toISOString() : null, all_day: f.allDay.checked };
    try {
      await api(ev ? `/api/calendar/${ev.id}` : '/api/calendar', { method: ev ? 'PATCH' : 'POST', body });
      toast(ev ? 'Event updated' : 'Event created', 'success'); return true;
    } catch (e) { toast(e.message, 'error'); return false; }
  } });
  return modal(ev ? 'Edit event' : 'New event', h('div', { class: 'form' },
    h('label', { class: 'field' }, h('span', {}, 'Title'), f.title),
    h('div', { class: 'field-row' }, h('label', { class: 'field' }, h('span', {}, 'Start'), f.start), h('label', { class: 'field' }, h('span', {}, 'End'), f.end)),
    h('label', { class: 'switch' }, f.allDay, h('span', {}, 'All day')),
    h('label', { class: 'field' }, h('span', {}, 'Notes'), f.desc)), actions);
}

export function calendarView(root) {
  let cursor = new Date(); cursor.setDate(1);
  let selected = new Date();
  let events = null, error = null;
  const title = h('h2', { class: 'cal-title' });
  const grid = h('div', { class: 'cal-grid' });
  const side = h('div', { class: 'cal-side' });
  async function load() {
    const from = new Date(cursor); from.setDate(from.getDate() - 7);
    const to = new Date(cursor); to.setMonth(to.getMonth() + 1); to.setDate(to.getDate() + 7);
    try { events = await api(`/api/calendar?from=${from.toISOString()}&to=${to.toISOString()}`); error = null; } catch (e) { error = e.message; }
    render();
  }
  const eventsOn = d => (events || []).filter(e => dayKey(new Date(e.start)) === dayKey(d) ||
    (e.end && new Date(e.start) < d && new Date(e.end) >= d));
  function render() {
    title.textContent = cursor.toLocaleDateString([], { month: 'long', year: 'numeric' });
    if (error) { grid.replaceChildren(errorBox(error, load)); return; }
    if (!events) { grid.replaceChildren(spinner()); return; }
    const first = new Date(cursor); first.setDate(1 - ((first.getDay() + 6) % 7)); // Monday start
    const today = dayKey(new Date());
    const cells = [];
    for (const n of ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']) cells.push(h('div', { class: 'cal-dow' }, n));
    for (let i = 0; i < 42; i++) {
      const d = new Date(first); d.setDate(first.getDate() + i);
      const evs = eventsOn(d);
      cells.push(h('button', { class: `cal-day ${d.getMonth() !== cursor.getMonth() ? 'out' : ''} ${dayKey(d) === today ? 'today' : ''} ${dayKey(d) === dayKey(selected) ? 'sel' : ''}`,
        onclick: () => { selected = d; render(); }, ondblclick: () => eventModal(null, d) },
        h('span', { class: 'cal-num' }, d.getDate()),
        evs.slice(0, 3).map(e => h('span', { class: 'cal-ev' }, e.all_day ? '' : fmtTime(e.start) + ' ', e.title)),
        evs.length > 3 ? h('span', { class: 'muted small' }, `+${evs.length - 3} more`) : null));
    }
    grid.replaceChildren(...cells);
    const evs = eventsOn(selected);
    side.replaceChildren(
      h('div', { class: 'cal-side-head' }, h('h3', {}, selected.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' })),
        h('button', { class: 'btn btn-sm btn-primary', onclick: () => eventModal(null, selected) }, icon('plus', 14), 'Add')),
      evs.length ? h('ul', { class: 'cal-list' }, evs.map(e => h('li', {}, h('button', { class: 'cal-item', onclick: () => eventModal(e) },
        h('span', { class: 'cal-time mono' }, e.all_day ? 'All day' : `${fmtTime(e.start)}${e.end ? ' – ' + fmtTime(e.end) : ''}`),
        h('strong', {}, e.title), e.description ? h('span', { class: 'muted small' }, e.description) : null))))
        : emptyState('calendar', 'Nothing scheduled', 'Double-click a day or press Add.'));
  }
  const move = n => { cursor.setMonth(cursor.getMonth() + n); events = null; render(); load(); };
  root.append(pageHead('Calendar', 'Your schedule, stored locally in the JARVIS database.',
    h('button', { class: 'btn', onclick: () => { cursor = new Date(); cursor.setDate(1); selected = new Date(); load(); } }, 'Today'),
    h('button', { class: 'btn btn-primary', onclick: () => eventModal(null, selected) }, icon('plus', 16), 'New event')),
  h('div', { class: 'cal-layout' },
    h('section', { class: 'panel glass' }, h('div', { class: 'cal-head' },
      h('button', { class: 'icon-btn', 'aria-label': 'Previous month', onclick: () => move(-1) }, icon('chevL')), title,
      h('button', { class: 'icon-btn', 'aria-label': 'Next month', onclick: () => move(1) }, icon('chevR'))), grid),
    h('section', { class: 'panel glass' }, side)));
  render(); load();
  return bus.on('calendar', load);
}

/* ================= Integrations ================= */
export function integrationsView(root) {
  const wrap = h('div', { class: 'int-grid' });
  const modelLists = {};
  function statusPill(c) {
    return h('span', { class: `pill ${stateClass(c?.state)}` }, h('i'), stateLabel(c?.state || 'unknown'));
  }
  function providerCard(id) {
    const c = state.status?.connections?.[id];
    const k = state.settings?.keys?.[id];
    const keyIn = h('input', { class: 'input', type: 'password', autocomplete: 'off', placeholder: k?.set ? `Saved (${k.masked}) — enter to replace` : 'Paste API key' });
    const save = async () => {
      if (!keyIn.value.trim()) return toast('Enter a key first', 'error');
      try { await saveSettings({ keys: { [id]: keyIn.value.trim() } }); keyIn.value = ''; toast('Key saved — verifying…', 'success'); }
      catch (e) { toast(e.message, 'error'); }
    };
    const modelSel = h('select', { class: 'input' }, h('option', { value: '' }, 'Automatic'));
    if (c?.connected) {
      const fill = (models, auto) => {
        modelSel.replaceChildren(h('option', { value: '' }, auto ? `Automatic (${auto})` : 'Automatic'), ...models.map(m => h('option', { value: m }, m)));
        modelSel.value = state.settings?.models?.[id] || '';
      };
      if (modelLists[id]) fill(modelLists[id].models, modelLists[id].auto);
      else api(`/api/providers/${id}/models`).then(r => { modelLists[id] = { models: r.models, auto: r.automatic }; fill(r.models, r.automatic); }).catch(() => {});
      modelSel.onchange = () => saveSettings({ models: { [id]: modelSel.value || null } }).then(() => toast('Model updated', 'success')).catch(e => toast(e.message, 'error'));
    } else modelSel.disabled = true;
    const isActive = state.status?.provider?.id === id;
    return h('article', { class: `int-card glass ${isActive ? 'active' : ''}` },
      h('div', { class: 'int-head' }, h('h3', {}, c?.label || id), statusPill(c)),
      h('div', { class: 'int-meta muted small' },
        c?.error ? h('span', { class: 'bad-text' }, c.error) : c?.connected ? `${c.latencyMs} ms · ${c.modelCount} models available` : k?.set ? 'Verifying…' : 'No API key configured',
        k?.source ? h('span', {}, ` · key from ${k.source === 'env' ? 'environment variable' : 'settings'}`) : null),
      h('form', { class: 'key-row', onsubmit: e => { e.preventDefault(); save(); } }, keyIn, h('button', { class: 'btn', type: 'submit' }, icon('key', 14), 'Save')),
      h('label', { class: 'field' }, h('span', {}, 'Model'), modelSel),
      h('div', { class: 'btn-row' },
        h('button', { class: `btn btn-sm ${isActive ? 'btn-primary' : ''}`, disabled: !c?.configured || isActive ? true : null,
          onclick: () => saveSettings({ provider: id }).then(() => toast(`${c.label} is now the active provider`, 'success')).catch(e => toast(e.message, 'error')) },
          isActive ? 'Active provider' : 'Use as active'),
        k?.source === 'settings' ? h('button', { class: 'btn btn-sm btn-danger', onclick: async () => {
          if (await confirmDialog('Remove key', `Remove the stored ${c?.label} API key?`, 'Remove')) saveSettings({ keys: { [id]: null } }).then(() => toast('Key removed', 'success'));
        } }, 'Remove key') : null));
  }
  function searchCard() {
    const c = state.status?.connections?.search;
    const row = (id, label) => {
      const k = state.settings?.keys?.[id];
      const inp = h('input', { class: 'input', type: 'password', autocomplete: 'off', placeholder: k?.set ? `Saved (${k.masked})` : `${label} API key (optional)` });
      return h('form', { class: 'key-row', onsubmit: e => { e.preventDefault(); if (inp.value.trim()) saveSettings({ keys: { [id]: inp.value.trim() } }).then(() => toast(`${label} key saved`, 'success')).catch(er => toast(er.message, 'error')); } },
        inp, h('button', { class: 'btn', type: 'submit' }, 'Save'),
        k?.source === 'settings' ? h('button', { class: 'btn btn-danger', type: 'button', onclick: () => saveSettings({ keys: { [id]: null } }) }, icon('trash', 14)) : null);
    };
    return h('article', { class: 'int-card glass' },
      h('div', { class: 'int-head' }, h('h3', {}, 'Web Search'), statusPill(c)),
      h('div', { class: 'int-meta muted small' }, `Engine: ${c?.engine || state.settings?.searchEngine || '—'}`, c?.error ? h('span', { class: 'bad-text' }, ` · ${c.error}`) : c?.latencyMs ? ` · ${c.latencyMs} ms` : ''),
      h('p', { class: 'muted small' }, 'DuckDuckGo works without a key. Add a Tavily or Brave key for higher-quality results (Tavily takes priority).'),
      row('tavily', 'Tavily'), row('brave', 'Brave'));
  }
  function voiceCard() {
    const e = voice.engineState();
    return h('article', { class: 'int-card glass' },
      h('div', { class: 'int-head' }, h('h3', {}, 'Voice Engine'), h('span', { class: `pill ${e.state === 'ready' ? 'ok' : 'bad'}` }, h('i'), e.state)),
      h('div', { class: 'int-meta muted small' }, e.detail),
      h('p', { class: 'muted small' }, `Recognition: ${voice.support.recognition ? 'available' : 'unavailable'} · Synthesis: ${voice.support.synthesis ? `${voice.voices().length} voices` : 'unavailable'} · Mic: ${voice.micPermission}`),
      h('a', { class: 'btn btn-sm', href: '#/voice' }, 'Open Voice Assistant'));
  }
  function dbCard() {
    const d = state.status?.database;
    return h('article', { class: 'int-card glass' },
      h('div', { class: 'int-head' }, h('h3', {}, 'Database'), h('span', { class: `pill ${d?.ok ? 'ok' : 'bad'}` }, h('i'), d?.ok ? 'Online' : 'Error')),
      h('div', { class: 'int-meta muted small' }, d?.ok ? `SQLite · ${d.latencyMs} ms` : d?.error || ''),
      h('p', { class: 'mono small muted', style: { wordBreak: 'break-all' } }, d?.path || ''));
  }
  function render() {
    if (!state.status || !state.settings) return wrap.replaceChildren(spinner());
    wrap.replaceChildren(providerCard('openai'), providerCard('anthropic'), providerCard('gemini'), searchCard(), voiceCard(), dbCard());
  }
  const refresh = h('button', { class: 'btn', onclick: async () => {
    refresh.disabled = true;
    try { await api('/api/status/refresh', { method: 'POST' }); toast('All connections re-checked', 'success'); } catch (e) { toast(e.message, 'error'); }
    refresh.disabled = false;
  } }, icon('refresh', 16), 'Test all');
  root.append(pageHead('Integrations', 'Connect AI providers and services. Keys are stored in your local database and never sent to the browser.', refresh), wrap);
  render();
  // Re-render on status changes, but never while the user is typing a key.
  const safe = () => { if (!wrap.contains(document.activeElement) || document.activeElement.tagName !== 'INPUT') render(); };
  const offs = [bus.on('status', safe), bus.on('settings', render), voice.on('change', safe), voice.on('voices', safe)];
  return () => offs.forEach(f => f());
}

/* ================= Settings ================= */
export function settingsView(root) {
  const s = state.settings;
  if (!s) { root.append(spinner()); loadSettings().then(() => { root.replaceChildren(); settingsView(root); }); return; }
  const v = s.voice || {};
  const f = {
    name: h('input', { class: 'input', value: s.userName, placeholder: 'How should JARVIS address you?' }),
    persona: h('textarea', { class: 'input', rows: 4, placeholder: 'Default: a precise, calm and capable personal assistant…' }, s.persona),
    provider: h('select', { class: 'input' }, h('option', { value: '' }, 'Automatic (first connected)'),
      ...['openai', 'anthropic', 'gemini'].map(id => h('option', { value: id, disabled: !s.keys[id]?.set ? true : null }, `${{ openai: 'OpenAI', anthropic: 'Anthropic', gemini: 'Gemini' }[id]}${s.keys[id]?.set ? '' : ' (no key)'}`))),
    lang: h('input', { class: 'input', value: v.lang || 'en-US', placeholder: 'en-US' }),
    voiceSel: h('select', { class: 'input' }),
    rate: h('input', { type: 'range', min: 0.5, max: 2, step: 0.1, value: v.rate || 1 }),
    pitch: h('input', { type: 'range', min: 0.5, max: 2, step: 0.1, value: v.pitch || 1 }),
    auto: h('input', { type: 'checkbox', checked: v.autoSpeak !== false ? true : null }),
  };
  f.provider.value = s.provider || '';
  const fillVoices = () => {
    const vs = voice.voices();
    f.voiceSel.replaceChildren(h('option', { value: '' }, vs.length ? 'System default' : 'No voices available'), ...vs.map(x => h('option', { value: x.voiceURI }, `${x.name} (${x.lang})`)));
    f.voiceSel.value = v.voiceURI || '';
  };
  fillVoices();
  const off = voice.on('voices', fillVoices);
  const rateOut = h('output', { class: 'mono small' }, f.rate.value), pitchOut = h('output', { class: 'mono small' }, f.pitch.value);
  f.rate.oninput = () => { rateOut.textContent = f.rate.value; };
  f.pitch.oninput = () => { pitchOut.textContent = f.pitch.value; };
  const saveBtn = h('button', { class: 'btn btn-primary', type: 'submit' }, icon('check', 16), 'Save settings');
  const form = h('form', { class: 'settings-grid', onsubmit: async e => {
    e.preventDefault(); saveBtn.disabled = true;
    try {
      await saveSettings({ userName: f.name.value.trim(), persona: f.persona.value.trim(), provider: f.provider.value || null,
        voice: { lang: f.lang.value.trim() || 'en-US', voiceURI: f.voiceSel.value || null, rate: +f.rate.value, pitch: +f.pitch.value, autoSpeak: f.auto.checked } });
      toast('Settings saved', 'success');
    } catch (err) { toast(err.message, 'error'); }
    saveBtn.disabled = false;
  } },
  panel('Profile & Assistant', 'settings', null,
    h('label', { class: 'field' }, h('span', {}, 'Your name'), f.name),
    h('label', { class: 'field' }, h('span', {}, 'Default provider'), f.provider),
    h('label', { class: 'field' }, h('span', {}, 'Assistant persona (system prompt)'), f.persona)),
  panel('Voice', 'mic', null,
    h('label', { class: 'field' }, h('span', {}, 'Recognition language'), f.lang),
    h('label', { class: 'field' }, h('span', {}, 'Speech voice'), f.voiceSel),
    h('label', { class: 'field' }, h('span', {}, 'Rate '), h('div', { class: 'range-row' }, f.rate, rateOut)),
    h('label', { class: 'field' }, h('span', {}, 'Pitch'), h('div', { class: 'range-row' }, f.pitch, pitchOut)),
    h('label', { class: 'switch' }, f.auto, h('span', {}, 'Read voice replies aloud')),
    h('button', { class: 'btn btn-sm', type: 'button', onclick: async () => {
      const prev = state.settings.voice;
      state.settings.voice = { ...prev, voiceURI: f.voiceSel.value || null, rate: +f.rate.value, pitch: +f.pitch.value, lang: f.lang.value };
      voice.speak('Good day. All systems are operating within normal parameters.');
      state.settings.voice = prev;
    } }, icon('speaker', 14), 'Test voice')),
  h('div', { class: 'settings-save' }, saveBtn));
  root.append(pageHead('Settings', 'Personalise JARVIS.'), form);
  return off;
}

/* ================= Security ================= */
export function securityView(root) {
  const body = h('div', { class: 'sec-grid' }, spinner());
  async function load() {
    try {
      const s = await api('/api/security');
      const purge = (what, label) => h('button', { class: 'btn btn-danger btn-sm', onclick: async () => {
        if (!await confirmDialog(`Purge ${label}`, `This permanently deletes all ${label}. Continue?`, 'Purge')) return;
        try { await api('/api/security/purge', { method: 'POST', body: { what } }); toast(`${label} purged`, 'success'); load(); loadSettings(); }
        catch (e) { toast(e.message, 'error'); }
      } }, icon('trash', 14), `Purge ${label}`);
      body.replaceChildren(
        panel('Access', 'shield', null,
          h('div', { class: 'srow' }, h('div', { class: 'srow-main' }, h('div', { class: 'srow-label' }, 'Access token'), h('div', { class: 'srow-sub' }, s.authRequired ? 'Required for every API call' : 'Disabled — set JARVIS_ACCESS_TOKEN to require sign-in')), h('span', { class: `pill ${s.authRequired ? 'ok' : 'warn'}` }, h('i'), s.authRequired ? 'Enabled' : 'Off')),
          h('div', { class: 'srow' }, h('div', { class: 'srow-main' }, h('div', { class: 'srow-label' }, 'Network binding'), h('div', { class: 'srow-sub mono' }, `${s.host}:${s.port}`)), h('span', { class: `pill ${s.localOnly ? 'ok' : s.authRequired ? 'warn' : 'bad'}` }, h('i'), s.localOnly ? 'Local only' : 'Network exposed')),
          h('div', { class: 'srow' }, h('div', { class: 'srow-main' }, h('div', { class: 'srow-label' }, 'Failed sign-ins (24h)')), h('span', { class: 'mono' }, String(s.failedLogins)))),
        panel('Credentials', 'key', null, Object.entries(s.keys).map(([id, k]) => h('div', { class: 'srow' },
          h('div', { class: 'srow-main' }, h('div', { class: 'srow-label' }, id), h('div', { class: 'srow-sub mono' }, k.set ? `${k.masked} · ${k.source}` : 'not set')),
          h('span', { class: `pill ${k.set ? 'ok' : 'idle'}` }, h('i'), k.set ? 'Stored' : 'None'))),
          h('p', { class: 'muted small' }, 'Keys are kept server-side and only shown masked. Keys from environment variables cannot be removed here.')),
        panel('Data controls', 'database', null, h('p', { class: 'muted small mono' }, s.database),
          h('div', { class: 'btn-row wrap' }, purge('conversations', 'conversations'), purge('memories', 'memories'), purge('activity', 'activity'), purge('keys', 'stored keys'))),
        panel('Security events', 'logs', null, s.events.length
          ? h('ul', { class: 'log-mini' }, s.events.map(e => h('li', { class: `lvl-${e.level}` }, h('time', { class: 'mono small' }, fmtDateTime(e.created_at)), h('span', {}, e.message))))
          : emptyState('shield', 'No security events')));
    } catch (e) { body.replaceChildren(errorBox(e.message, load)); }
  }
  root.append(pageHead('Security', 'Access control, credentials and data management.'), body);
  load();
  return bus.on('log', l => { if (l.source === 'security') load(); });
}

/* ================= System Logs ================= */
export function logsView(root) {
  const level = h('select', { class: 'input input-sm', onchange: () => load() }, ['all', 'error', 'warn', 'info', 'debug'].map(l => h('option', { value: l }, l)));
  const pause = h('input', { type: 'checkbox' });
  const table = h('div', { class: 'log-table mono' });
  let rows = null;
  async function load() {
    table.replaceChildren(spinner());
    try { rows = await api(`/api/logs?limit=500${level.value !== 'all' ? `&level=${level.value}` : ''}`); render(); }
    catch (e) { table.replaceChildren(errorBox(e.message, load)); }
  }
  const line = l => h('div', { class: `log-line lvl-${l.level}` }, h('time', {}, parseDate(l.created_at).toLocaleString()), h('span', { class: 'log-lvl' }, l.level), h('span', { class: 'log-src' }, l.source || ''), h('span', { class: 'log-msg' }, l.message));
  function render() { table.replaceChildren(...(rows.length ? rows.map(line) : [emptyState('logs', 'No log entries')])); }
  root.append(pageHead('System Logs', 'Live backend events, connection changes and errors.',
    h('label', { class: 'switch' }, pause, h('span', {}, 'Pause live')), level,
    h('button', { class: 'btn', onclick: load }, icon('refresh', 16), 'Reload'),
    h('button', { class: 'btn btn-danger', onclick: async () => { if (await confirmDialog('Clear logs', 'Delete all system log entries?', 'Clear')) { await api('/api/logs', { method: 'DELETE' }); load(); } } }, icon('trash', 16), 'Clear')),
  h('section', { class: 'panel glass' }, table));
  load();
  return bus.on('log', l => {
    if (pause.checked || !rows || (level.value !== 'all' && l.level !== level.value)) return;
    rows.unshift(l);
    if (rows.length === 1) render(); else table.prepend(line(l));
  });
}
