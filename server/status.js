import os from 'node:os';
import { q, dbHealth } from './db.js';
import { PROVIDERS, checkProvider, activeProvider, resolveModel, getKey } from './providers.js';
import { checkSearch } from './search.js';
import { broadcast, log, clientCount } from './bus.js';

let connections = {}; // id -> check result
let internet = { state: 'unknown' };
let lastCheckedAt = null;
let checking = null;

async function checkInternet() {
  const targets = ['https://www.gstatic.com/generate_204', 'https://cloudflare.com/cdn-cgi/trace'];
  const t = performance.now();
  for (const url of targets) {
    try {
      const res = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(6000) });
      if (res.status < 500) return { state: 'connected', connected: true, latencyMs: Math.round(performance.now() - t), probe: new URL(url).host };
    } catch { /* try next */ }
  }
  return { state: 'offline', connected: false, error: 'No probe host reachable' };
}

export function usageSummary() {
  const total = q.get(`SELECT COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(output_tokens),0) AS output, COUNT(*) AS requests FROM usage`);
  const today = q.get(`SELECT COALESCE(SUM(input_tokens),0) AS input, COALESCE(SUM(output_tokens),0) AS output, COUNT(*) AS requests FROM usage WHERE date(created_at) = date('now')`);
  const byProvider = q.all(`SELECT provider, model, SUM(input_tokens) AS input, SUM(output_tokens) AS output, COUNT(*) AS requests FROM usage GROUP BY provider, model ORDER BY (SUM(input_tokens)+SUM(output_tokens)) DESC`);
  const last7 = q.all(`SELECT date(created_at) AS day, SUM(input_tokens + output_tokens) AS tokens FROM usage WHERE created_at >= datetime('now','-6 days') GROUP BY day ORDER BY day`);
  return { total, today, byProvider, last7 };
}

export function snapshot() {
  const mem = process.memoryUsage();
  const provider = activeProvider();
  const db = dbHealth();
  const counts = db.ok ? {
    conversations: q.get('SELECT COUNT(*) c FROM conversations').c,
    messages: q.get('SELECT COUNT(*) c FROM messages').c,
    memories: q.get('SELECT COUNT(*) c FROM memories').c,
    documents: q.get('SELECT COUNT(*) c FROM documents').c,
    activeTasks: q.get(`SELECT COUNT(*) c FROM tasks WHERE status IN ('queued','running')`).c,
  } : {};
  const conns = {};
  for (const id of Object.keys(PROVIDERS)) {
    conns[id] = connections[id] || { id, label: PROVIDERS[id].label, configured: !!getKey(id).key, state: getKey(id).key ? 'checking' : 'not_configured' };
  }
  conns.search = connections.search || { id: 'search', label: 'Web Search', state: 'checking' };
  conns.database = { id: 'database', label: 'Database', configured: true, connected: db.ok, state: db.ok ? 'connected' : 'error', latencyMs: db.latencyMs, error: db.error };
  return {
    provider: provider ? { id: provider, label: PROVIDERS[provider].label, model: resolveModel(provider) } : null,
    connections: conns,
    internet,
    database: db,
    usage: usageSummary(),
    memory: {
      rss: mem.rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal,
      systemTotal: os.totalmem(), systemFree: os.freemem(),
    },
    counts,
    server: { uptimeSec: Math.round(process.uptime()), node: process.version, platform: `${os.platform()} ${os.arch()}`, sseClients: clientCount() },
    lastCheckedAt,
  };
}

export async function runChecks() {
  if (checking) return checking;
  checking = (async () => {
    const prev = JSON.stringify({ connections, internet: internet.state });
    const results = await Promise.all([
      ...Object.keys(PROVIDERS).map(checkProvider),
      checkSearch(),
      checkInternet(),
    ]);
    const inet = results.pop();
    const next = {};
    for (const r of results) next[r.id] = r;
    for (const r of results) {
      const before = connections[r.id]?.state;
      if (before && before !== r.state) log(r.state === 'error' ? 'warn' : 'info', 'status', `${r.label}: ${before} → ${r.state}${r.error ? ` (${r.error})` : ''}`);
    }
    if (internet.state !== 'unknown' && internet.state !== inet.state) log('warn', 'status', `Internet: ${internet.state} → ${inet.state}`);
    connections = next; internet = inet; lastCheckedAt = new Date().toISOString();
    const snap = snapshot();
    broadcast('status', snap);
    if (prev !== JSON.stringify({ connections, internet: internet.state })) log('debug', 'status', 'Connection checks completed');
    return snap;
  })().finally(() => { checking = null; });
  return checking;
}

export function startMonitor() {
  runChecks();
  setInterval(runChecks, 120_000).unref();
  // Cheap local metrics (memory, usage, db) refresh more often.
  setInterval(() => broadcast('status', snapshot()), 10_000).unref();
}
