import { q } from './db.js';

const clients = new Set();

export function addClient(res) {
  clients.add(res);
  res.on('close', () => clients.delete(res));
}
export const clientCount = () => clients.size;

export function broadcast(type, data) {
  const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    try { res.write(payload); } catch { clients.delete(res); }
  }
}

setInterval(() => {
  for (const res of clients) { try { res.write(': ping\n\n'); } catch { clients.delete(res); } }
}, 25000).unref();

export function activity(kind, message) {
  const r = q.run('INSERT INTO activity (kind, message) VALUES (?, ?)', kind, message);
  const row = q.get('SELECT * FROM activity WHERE id = ?', r.lastInsertRowid);
  broadcast('activity', row);
  return row;
}

export function log(level, source, message) {
  const r = q.run('INSERT INTO logs (level, source, message) VALUES (?, ?, ?)', level, source, String(message));
  const row = q.get('SELECT * FROM logs WHERE id = ?', r.lastInsertRowid);
  broadcast('log', row);
  if (level === 'error') console.error(`[${source}] ${message}`);
  return row;
}
