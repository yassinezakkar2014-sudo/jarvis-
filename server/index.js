import express from 'express';
import multer from 'multer';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY) {
  const undici = await import('undici');
  undici.setGlobalDispatcher(new undici.EnvHttpProxyAgent());
  globalThis.fetch = undici.fetch;
}

const { db, q, getSetting, setSetting, UPLOAD_DIR, dbPath } = await import('./db.js');
const { addClient, broadcast, activity, log } = await import('./bus.js');
const P = await import('./providers.js');
const { snapshot, runChecks, startMonitor } = await import('./status.js');
const { webSearch, searchConfig } = await import('./search.js');
const T = await import('./tasks.js');
const { recordUsage, systemPrompt, docText, docImage, isTextDoc } = await import('./context.js');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const ACCESS_TOKEN = process.env.JARVIS_ACCESS_TOKEN || null;

const app = express();
app.disable('x-powered-by');
if (process.env.RENDER || process.env.TRUST_PROXY) app.set('trust proxy', 1);
app.get('/healthz', (req, res) => res.json({ ok: true }));

app.use(express.json({ limit: '2mb' }));
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

/* ---------- Auth (optional) ---------- */
const cookieToken = req => (req.headers.cookie || '').split(/;\s*/).find(c => c.startsWith('jarvis_token='))?.slice(13);
const safeEq = (a, b) => a && b && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

const failures = new Map(); // ip -> { count, since }
app.post('/api/auth', (req, res) => {
  if (!ACCESS_TOKEN) return res.json({ ok: true, required: false });
  const f = failures.get(req.ip);
  if (f && Date.now() - f.since > 15 * 60_000) failures.delete(req.ip);
  if (failures.get(req.ip)?.count >= 10) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  if (!safeEq(String(req.body?.token || ''), ACCESS_TOKEN)) {
    const cur = failures.get(req.ip) || { count: 0, since: Date.now() };
    cur.count++; failures.set(req.ip, cur);
    log('warn', 'security', `Failed sign-in attempt from ${req.ip}`);
    return res.status(401).json({ error: 'Invalid access token' });
  }
  failures.delete(req.ip);
  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `jarvis_token=${encodeURIComponent(ACCESS_TOKEN)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=2592000${secure}`);
  log('info', 'security', `Signed in from ${req.ip}`);
  res.json({ ok: true });
});
app.use('/api', (req, res, next) => {
  if (!ACCESS_TOKEN) return next();
  const tok = req.headers['x-jarvis-token'] || decodeURIComponent(cookieToken(req) || '');
  if (safeEq(String(tok), ACCESS_TOKEN)) return next();
  res.status(401).json({ error: 'Authentication required', auth: true });
});

const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const intId = v => { const n = Number.parseInt(v, 10); return Number.isFinite(n) ? n : -1; };

/* ---------- Status & events ---------- */
app.get('/api/status', (req, res) => res.json(snapshot()));
app.post('/api/status/refresh', wrap(async (req, res) => res.json(await runChecks())));

app.get('/api/events', (req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
  res.write(`event: status\ndata: ${JSON.stringify(snapshot())}\n\n`);
  addClient(res);
});

/* ---------- Settings ---------- */
const mask = k => (k ? `${k.slice(0, 4)}…${k.slice(-4)}` : null);
function settingsView() {
  const keys = {};
  for (const id of [...Object.keys(P.PROVIDERS), 'tavily', 'brave']) {
    const info = P.PROVIDERS[id] ? P.getKey(id)
      : (getSetting(`key.${id}`) ? { key: getSetting(`key.${id}`), source: 'settings' }
        : process.env[`${id.toUpperCase()}_API_KEY`] ? { key: process.env[`${id.toUpperCase()}_API_KEY`], source: 'env' } : { key: null });
    keys[id] = { set: !!info.key, source: info.source || null, masked: mask(info.key) };
  }
  const models = {};
  for (const id of Object.keys(P.PROVIDERS)) models[id] = getSetting(`model.${id}`) || null;
  return {
    provider: getSetting('provider'), activeProvider: P.activeProvider(), models, keys,
    userName: getSetting('userName') || '', persona: getSetting('persona') || '',
    voice: getSetting('voice') || { autoSpeak: true, voiceURI: null, rate: 1, pitch: 1, lang: 'en-US' },
    searchEngine: searchConfig().label,
  };
}
app.get('/api/settings', (req, res) => res.json(settingsView()));
app.put('/api/settings', wrap(async (req, res) => {
  const b = req.body || {};
  let keysChanged = false;
  if ('provider' in b) {
    if (b.provider && !P.PROVIDERS[b.provider]) return res.status(400).json({ error: 'Unknown provider' });
    setSetting('provider', b.provider || null);
  }
  if (b.models) for (const [id, m] of Object.entries(b.models)) if (P.PROVIDERS[id]) setSetting(`model.${id}`, m || null);
  if (b.keys) for (const [id, k] of Object.entries(b.keys)) {
    if (![...Object.keys(P.PROVIDERS), 'tavily', 'brave'].includes(id)) continue;
    setSetting(`key.${id}`, typeof k === 'string' ? k.trim() : null);
    keysChanged = true;
    log('info', 'security', `API key for ${id} ${k ? 'updated' : 'removed'}`);
  }
  for (const k of ['userName', 'persona', 'voice']) if (k in b) setSetting(k, b[k]);
  activity('settings', keysChanged ? 'Integration credentials updated' : 'Settings updated');
  if (keysChanged) runChecks();
  else broadcast('status', snapshot());
  res.json(settingsView());
}));

app.get('/api/providers/:id/models', wrap(async (req, res) => {
  if (!P.PROVIDERS[req.params.id]) return res.status(404).json({ error: 'Unknown provider' });
  try {
    const models = await P.listModels(req.params.id, { force: req.query.refresh === '1' });
    res.json({ models, selected: P.resolveModel(req.params.id), automatic: P.autoModel(req.params.id) });
  } catch (e) { res.status(502).json({ error: e.message }); }
}));

/* ---------- Conversations & chat ---------- */
app.get('/api/conversations', (req, res) => {
  res.json(q.all(`SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count
                  FROM conversations c ORDER BY updated_at DESC LIMIT 200`));
});
function messagesFor(convId) {
  return q.all('SELECT * FROM messages WHERE conversation_id = ? ORDER BY id', convId)
    .map(m => ({ ...m, attachments: m.attachments ? JSON.parse(m.attachments) : [] }));
}
app.get('/api/conversations/:id', (req, res) => {
  const c = q.get('SELECT * FROM conversations WHERE id = ?', intId(req.params.id));
  if (!c) return res.status(404).json({ error: 'Conversation not found' });
  res.json({ ...c, messages: messagesFor(c.id) });
});
app.patch('/api/conversations/:id', (req, res) => {
  const title = String(req.body?.title || '').trim().slice(0, 120);
  if (!title) return res.status(400).json({ error: 'Title required' });
  q.run('UPDATE conversations SET title = ? WHERE id = ?', title, intId(req.params.id));
  res.json({ ok: true });
});
app.delete('/api/conversations/:id', (req, res) => {
  const r = q.run('DELETE FROM conversations WHERE id = ?', intId(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'Conversation not found' });
  activity('chat', `Conversation #${req.params.id} deleted`);
  res.json({ ok: true });
});

app.post('/api/chat', wrap(async (req, res) => {
  const { message, attachments = [], web = false } = req.body || {};
  if (!message?.trim()) return res.status(400).json({ error: 'Message is required' });
  const provider = req.body.provider || P.activeProvider();
  if (!provider) return res.status(400).json({ error: 'No AI provider is configured. Add an API key in Integrations.' });
  if (!P.PROVIDERS[provider]) return res.status(400).json({ error: 'Unknown provider' });
  const model = P.resolveModel(provider, req.body.model);

  let convId = req.body.conversationId ? intId(req.body.conversationId) : null;
  if (convId && !q.get('SELECT id FROM conversations WHERE id = ?', convId)) return res.status(404).json({ error: 'Conversation not found' });
  if (!convId) {
    convId = Number(q.run('INSERT INTO conversations (title) VALUES (?)', message.trim().slice(0, 60)).lastInsertRowid);
    activity('chat', `New conversation: ${message.trim().slice(0, 60)}`);
  }
  const attIds = attachments.map(intId).filter(n => n > 0);
  const attMeta = attIds.map(id => q.get('SELECT id, name, mime, size FROM documents WHERE id = ?', id)).filter(Boolean);
  const userMsgId = Number(q.run('INSERT INTO messages (conversation_id, role, content, attachments) VALUES (?, ?, ?, ?)',
    convId, 'user', message, JSON.stringify(attMeta)).lastInsertRowid);
  q.run(`UPDATE conversations SET updated_at = datetime('now') WHERE id = ?`, convId);

  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
  const send = (event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  send('meta', { conversationId: convId, userMessageId: userMsgId, provider, model });

  const ac = new AbortController();
  let finished = false;
  res.on('close', () => { if (!finished) ac.abort(); });

  // Build provider-neutral history from the stored conversation.
  const history = messagesFor(convId).filter(m => m.status !== 'error').slice(-30).map(m => {
    const out = { role: m.role, content: m.content, images: [] };
    for (const a of m.attachments || []) {
      const doc = q.get('SELECT * FROM documents WHERE id = ?', a.id);
      if (!doc) continue;
      const img = docImage(doc);
      if (img) out.images.push(img);
      else if (isTextDoc(doc)) out.content += `\n\n<attachment name="${doc.name}">\n${docText(doc, 40000)}\n</attachment>`;
      else out.content += `\n\n[Attached file "${doc.name}" (${doc.mime}) cannot be read as text]`;
    }
    return out;
  });

  let extra = '';
  if (web) {
    try {
      send('status', { phase: 'searching' });
      const r = await webSearch(message, { max: 6, signal: ac.signal });
      send('sources', r.results);
      extra = `Live web search results (${r.engine}) for the user's latest message. Use them and cite as [n] with links when relevant:\n` +
        r.results.map((s, i) => `[${i + 1}] ${s.title} — ${s.url}\n${s.snippet}`).join('\n');
    } catch (e) {
      if (ac.signal.aborted) return;
      send('notice', { message: `Web search failed: ${e.message}` });
    }
  }

  send('status', { phase: 'thinking' });
  let text = '';
  let usage = null;
  try {
    for await (const ev of P.streamChat({ provider, model, system: systemPrompt(extra), messages: history, signal: ac.signal })) {
      if (ev.type === 'text') { text += ev.text; send('delta', { text: ev.text }); }
      else if (ev.type === 'usage') usage = ev;
    }
    const id = Number(q.run('INSERT INTO messages (conversation_id, role, content, provider, model) VALUES (?, ?, ?, ?, ?)',
      convId, 'assistant', text, provider, model).lastInsertRowid);
    if (usage) recordUsage({ provider, model: usage.model, input: usage.input, output: usage.output, source: 'chat' });
    finished = true;
    send('done', { messageId: id, usage });
    res.end();
  } catch (e) {
    if (ac.signal.aborted) {
      if (text) q.run(`INSERT INTO messages (conversation_id, role, content, provider, model, status) VALUES (?, ?, ?, ?, ?, 'stopped')`,
        convId, 'assistant', text, provider, model);
      return;
    }
    log('error', `chat:${provider}`, e.message);
    q.run(`INSERT INTO messages (conversation_id, role, content, provider, model, status) VALUES (?, ?, ?, ?, ?, 'error')`,
      convId, 'assistant', text || e.message, provider, model);
    finished = true;
    send('error', { message: e.message });
    res.end();
  }
}));

/* ---------- Memory ---------- */
app.get('/api/memories', (req, res) => res.json(q.all('SELECT * FROM memories ORDER BY id DESC')));
app.post('/api/memories', (req, res) => {
  const content = String(req.body?.content || '').trim();
  if (!content) return res.status(400).json({ error: 'Content required' });
  const r = q.run('INSERT INTO memories (content, category, pinned) VALUES (?, ?, ?)', content.slice(0, 2000),
    String(req.body.category || 'general').slice(0, 40), req.body.pinned === false ? 0 : 1);
  activity('memory', `Memory stored: ${content.slice(0, 60)}`);
  broadcast('memories', {});
  res.json(q.get('SELECT * FROM memories WHERE id = ?', r.lastInsertRowid));
});
app.patch('/api/memories/:id', (req, res) => {
  const m = q.get('SELECT * FROM memories WHERE id = ?', intId(req.params.id));
  if (!m) return res.status(404).json({ error: 'Memory not found' });
  const b = req.body || {};
  q.run('UPDATE memories SET content = ?, category = ?, pinned = ? WHERE id = ?',
    b.content ?? m.content, b.category ?? m.category, b.pinned === undefined ? m.pinned : (b.pinned ? 1 : 0), m.id);
  broadcast('memories', {});
  res.json(q.get('SELECT * FROM memories WHERE id = ?', m.id));
});
app.delete('/api/memories/:id', (req, res) => {
  const r = q.run('DELETE FROM memories WHERE id = ?', intId(req.params.id));
  if (!r.changes) return res.status(404).json({ error: 'Memory not found' });
  activity('memory', `Memory #${req.params.id} forgotten`);
  broadcast('memories', {});
  res.json({ ok: true });
});

/* ---------- Documents ---------- */
const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, crypto.randomUUID() + path.extname(file.originalname).slice(0, 12)),
  }),
  limits: { fileSize: 25 * 1024 * 1024, files: 10 },
});
const docView = d => ({ id: d.id, name: d.name, mime: d.mime, size: d.size, origin: d.origin, created_at: d.created_at, readable: isTextDoc(d), image: /^image\//.test(d.mime || '') });
app.get('/api/documents', (req, res) => res.json(q.all('SELECT * FROM documents ORDER BY id DESC').map(docView)));
app.post('/api/documents', upload.array('files', 10), (req, res) => {
  const out = [];
  for (const f of req.files || []) {
    const name = Buffer.from(f.originalname, 'latin1').toString('utf8');
    const r = q.run('INSERT INTO documents (name, mime, size, path, origin) VALUES (?, ?, ?, ?, ?)', name, f.mimetype, f.size, f.path, 'upload');
    out.push(docView(q.get('SELECT * FROM documents WHERE id = ?', r.lastInsertRowid)));
  }
  if (!out.length) return res.status(400).json({ error: 'No files received' });
  activity('document', `Uploaded ${out.length === 1 ? out[0].name : `${out.length} files`}`);
  broadcast('documents', {});
  res.json(out);
});
app.get('/api/documents/:id', (req, res) => {
  const d = q.get('SELECT * FROM documents WHERE id = ?', intId(req.params.id));
  if (!d) return res.status(404).json({ error: 'Document not found' });
  res.json({ ...docView(d), text: docText(d, 200000) });
});
app.get('/api/documents/:id/download', (req, res) => {
  const d = q.get('SELECT * FROM documents WHERE id = ?', intId(req.params.id));
  if (!d) return res.status(404).json({ error: 'Document not found' });
  const disp = req.query.inline === '1' && /^image\//.test(d.mime) ? 'inline' : 'attachment';
  res.setHeader('Content-Disposition', `${disp}; filename*=UTF-8''${encodeURIComponent(d.name)}`);
  if (d.content != null) { res.type(d.mime || 'text/plain'); return res.send(d.content); }
  res.type(d.mime || 'application/octet-stream');
  res.sendFile(d.path);
});
app.delete('/api/documents/:id', (req, res) => {
  const d = q.get('SELECT * FROM documents WHERE id = ?', intId(req.params.id));
  if (!d) return res.status(404).json({ error: 'Document not found' });
  if (d.path) fs.rmSync(d.path, { force: true });
  q.run('DELETE FROM documents WHERE id = ?', d.id);
  activity('document', `Deleted ${d.name}`);
  broadcast('documents', {});
  res.json({ ok: true });
});

/* ---------- Tasks ---------- */
app.get('/api/tasks', (req, res) => {
  const rows = q.all('SELECT id FROM tasks ORDER BY id DESC LIMIT ?', Math.min(intId(req.query.limit) > 0 ? intId(req.query.limit) : 50, 200));
  res.json(rows.map(r => T.getTask(r.id)));
});
app.post('/api/tasks', (req, res) => {
  try { res.json(T.createTask(req.body || {})); }
  catch (e) { res.status(400).json({ error: e.message }); }
});
app.post('/api/tasks/:id/cancel', (req, res) => {
  if (!T.cancelTask(intId(req.params.id))) return res.status(409).json({ error: 'Task is not running' });
  res.json(T.getTask(intId(req.params.id)));
});
app.delete('/api/tasks/:id', (req, res) => {
  const t = q.get('SELECT status FROM tasks WHERE id = ?', intId(req.params.id));
  if (!t) return res.status(404).json({ error: 'Task not found' });
  if (['queued', 'running'].includes(t.status)) return res.status(409).json({ error: 'Cancel the task first' });
  q.run('DELETE FROM tasks WHERE id = ?', intId(req.params.id));
  broadcast('task', { id: intId(req.params.id), deleted: true });
  res.json({ ok: true });
});

/* ---------- Search ---------- */
app.get('/api/search', wrap(async (req, res) => {
  const query = String(req.query.q || '').trim();
  if (!query) return res.status(400).json({ error: 'Query required' });
  try {
    const r = await webSearch(query, { max: 10 });
    activity('search', `Searched: ${query.slice(0, 80)}`);
    res.json(r);
  } catch (e) {
    log('error', 'search', e.message);
    res.status(502).json({ error: e.message });
  }
}));

/* ---------- Calendar ---------- */
const validDate = s => typeof s === 'string' && !Number.isNaN(Date.parse(s));
app.get('/api/calendar', (req, res) => {
  const from = validDate(req.query.from) ? req.query.from : '0000';
  const to = validDate(req.query.to) ? req.query.to : '9999';
  res.json(q.all('SELECT * FROM events WHERE start < ? AND COALESCE(end, start) >= ? ORDER BY start', to, from));
});
app.post('/api/calendar', (req, res) => {
  const { title, description = '', start, end = null, all_day = false } = req.body || {};
  if (!title?.trim() || !validDate(start)) return res.status(400).json({ error: 'Title and a valid start are required' });
  if (end && (!validDate(end) || Date.parse(end) < Date.parse(start))) return res.status(400).json({ error: 'End must be after start' });
  const r = q.run('INSERT INTO events (title, description, start, end, all_day) VALUES (?, ?, ?, ?, ?)', title.trim(), description, start, end, all_day ? 1 : 0);
  activity('calendar', `Event scheduled: ${title.trim()}`);
  broadcast('calendar', {});
  res.json(q.get('SELECT * FROM events WHERE id = ?', r.lastInsertRowid));
});
app.patch('/api/calendar/:id', (req, res) => {
  const e = q.get('SELECT * FROM events WHERE id = ?', intId(req.params.id));
  if (!e) return res.status(404).json({ error: 'Event not found' });
  const n = { ...e, ...req.body };
  if (!String(n.title).trim() || !validDate(n.start)) return res.status(400).json({ error: 'Title and a valid start are required' });
  q.run('UPDATE events SET title = ?, description = ?, start = ?, end = ?, all_day = ? WHERE id = ?',
    String(n.title).trim(), n.description || '', n.start, n.end || null, n.all_day ? 1 : 0, e.id);
  broadcast('calendar', {});
  res.json(q.get('SELECT * FROM events WHERE id = ?', e.id));
});
app.delete('/api/calendar/:id', (req, res) => {
  const e = q.get('SELECT * FROM events WHERE id = ?', intId(req.params.id));
  if (!e) return res.status(404).json({ error: 'Event not found' });
  q.run('DELETE FROM events WHERE id = ?', e.id);
  activity('calendar', `Event removed: ${e.title}`);
  broadcast('calendar', {});
  res.json({ ok: true });
});

/* ---------- Activity & logs ---------- */
const lim = (v, d, max) => Math.min(intId(v) > 0 ? intId(v) : d, max);
app.get('/api/activity', (req, res) => res.json(q.all('SELECT * FROM activity ORDER BY id DESC LIMIT ?', lim(req.query.limit, 30, 500))));
app.get('/api/logs', (req, res) => {
  const level = ['debug', 'info', 'warn', 'error'].includes(req.query.level) ? req.query.level : null;
  res.json(level
    ? q.all('SELECT * FROM logs WHERE level = ? ORDER BY id DESC LIMIT ?', level, lim(req.query.limit, 200, 2000))
    : q.all('SELECT * FROM logs ORDER BY id DESC LIMIT ?', lim(req.query.limit, 200, 2000)));
});
app.delete('/api/logs', (req, res) => { q.run('DELETE FROM logs'); log('info', 'security', 'System logs cleared'); res.json({ ok: true }); });

/* ---------- Security ---------- */
app.get('/api/security', (req, res) => {
  const s = settingsView();
  res.json({
    authRequired: !!ACCESS_TOKEN, host: HOST, port: PORT, localOnly: ['127.0.0.1', 'localhost', '::1'].includes(HOST),
    keys: s.keys, database: dbPath,
    failedLogins: q.get(`SELECT COUNT(*) c FROM logs WHERE source='security' AND message LIKE 'Failed sign-in%' AND created_at >= datetime('now','-1 day')`).c,
    events: q.all(`SELECT * FROM logs WHERE source='security' ORDER BY id DESC LIMIT 20`),
  });
});
app.post('/api/security/purge', (req, res) => {
  const what = req.body?.what;
  if (what === 'conversations') q.run('DELETE FROM conversations');
  else if (what === 'keys') q.run(`DELETE FROM settings WHERE key LIKE 'key.%'`);
  else if (what === 'memories') q.run('DELETE FROM memories');
  else if (what === 'activity') q.run('DELETE FROM activity');
  else return res.status(400).json({ error: 'Unknown purge target' });
  log('warn', 'security', `Purged ${what}`);
  activity('security', `Purged ${what}`);
  if (what === 'keys') runChecks(); else broadcast('status', snapshot());
  res.json({ ok: true });
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  log('error', 'http', `${req.method} ${req.path}: ${err.message}`);
  if (res.headersSent) return res.end();
  res.status(err.status || (err.code === 'LIMIT_FILE_SIZE' ? 413 : 500)).json({ error: err.message });
});

/* ---------- Static ---------- */
const nm = p => path.join(ROOT, 'node_modules', p);
app.get('/vendor/marked.js', (req, res) => res.sendFile(nm('marked/lib/marked.esm.js')));
app.get('/vendor/purify.js', (req, res) => res.sendFile(nm('dompurify/dist/purify.es.mjs')));
app.get('/vendor/highlight.js', (req, res) => res.sendFile(nm('@highlightjs/cdn-assets/es/highlight.min.js')));
app.get('/vendor/highlight.css', (req, res) => res.sendFile(nm('@highlightjs/cdn-assets/styles/tokyo-night-dark.min.css')));
app.use(express.static(path.join(ROOT, 'public'), { index: 'index.html' }));
app.get(/^\/(?!api|vendor).*/, (req, res) => res.sendFile(path.join(ROOT, 'public', 'index.html')));

const server = app.listen(PORT, HOST, () => {
  log('info', 'server', `JARVIS online at http://${HOST}:${PORT}`);
  console.log(`JARVIS online → http://${HOST}:${PORT}`);
  startMonitor();
});
const shutdown = () => { server.close(); db.close(); process.exit(0); };
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
