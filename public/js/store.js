// API client, server-sent event subscription and shared application state.

export class Emitter {
  #h = new Map();
  on(ev, fn) { (this.#h.get(ev) || this.#h.set(ev, new Set()).get(ev)).add(fn); return () => this.#h.get(ev)?.delete(fn); }
  emit(ev, data) { for (const fn of this.#h.get(ev) || []) { try { fn(data); } catch (e) { console.error(e); } } }
}

export const bus = new Emitter();

export async function api(path, { method = 'GET', body, form, signal } = {}) {
  const opts = { method, signal, headers: {} };
  if (form) opts.body = form;
  else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['Content-Type'] = 'application/json'; }
  let res;
  try { res = await fetch(path, opts); }
  catch (e) { if (e.name === 'AbortError') throw e; throw new Error('Cannot reach the JARVIS server'); }
  const ct = res.headers.get('content-type') || '';
  const data = ct.includes('json') ? await res.json() : await res.text();
  if (res.status === 401 && data?.auth) { bus.emit('auth-required'); }
  if (!res.ok) throw new Error(data?.error || `Request failed (${res.status})`);
  return data;
}

/** POST that returns an SSE stream; calls onEvent(event, data) for each message. */
export async function streamPost(path, body, onEvent, signal) {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    if (res.status === 401 && j.auth) bus.emit('auth-required');
    throw new Error(j.error || `Request failed (${res.status})`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const block = buf.slice(0, i); buf = buf.slice(i + 2);
      let ev = 'message', data = '';
      for (const line of block.split('\n')) {
        if (line.startsWith('event:')) ev = line.slice(6).trim();
        else if (line.startsWith('data:')) data += line.slice(5).trim();
      }
      if (data) onEvent(ev, JSON.parse(data));
    }
  }
}

export const state = {
  status: null,
  settings: null,
  live: false,         // SSE link to the backend
  tasks: [],
  activity: [],
};

let es;
export function connectEvents() {
  es?.close();
  es = new EventSource('/api/events');
  es.onopen = () => { state.live = true; bus.emit('live', true); };
  es.onerror = () => { state.live = false; bus.emit('live', false); };
  es.addEventListener('status', e => { state.status = JSON.parse(e.data); bus.emit('status', state.status); });
  es.addEventListener('task', e => {
    const t = JSON.parse(e.data);
    if (t.deleted) state.tasks = state.tasks.filter(x => x.id !== t.id);
    else {
      const i = state.tasks.findIndex(x => x.id === t.id);
      if (i >= 0) state.tasks[i] = t; else state.tasks.unshift(t);
    }
    bus.emit('tasks', state.tasks);
  });
  es.addEventListener('activity', e => {
    state.activity.unshift(JSON.parse(e.data));
    state.activity = state.activity.slice(0, 100);
    bus.emit('activity', state.activity);
  });
  for (const ev of ['log', 'usage', 'documents', 'memories', 'calendar']) {
    es.addEventListener(ev, e => bus.emit(ev, JSON.parse(e.data)));
  }
}

export async function loadSettings() {
  state.settings = await api('/api/settings');
  bus.emit('settings', state.settings);
  return state.settings;
}
export async function saveSettings(patch) {
  state.settings = await api('/api/settings', { method: 'PUT', body: patch });
  bus.emit('settings', state.settings);
  return state.settings;
}
export async function loadTasks() {
  state.tasks = await api('/api/tasks');
  bus.emit('tasks', state.tasks);
}
export async function loadActivity() {
  state.activity = await api('/api/activity?limit=50');
  bus.emit('activity', state.activity);
}
