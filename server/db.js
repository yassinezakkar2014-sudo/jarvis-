import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = process.env.JARVIS_DATA_DIR || path.resolve('data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const DB_PATH = process.env.JARVIS_DB || path.join(DATA_DIR, 'jarvis.db');
export const db = new DatabaseSync(DB_PATH);
export const dbPath = DB_PATH;

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')), updated_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL, content TEXT NOT NULL, provider TEXT, model TEXT,
  attachments TEXT, status TEXT DEFAULT 'complete',
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS usage (
  id INTEGER PRIMARY KEY AUTOINCREMENT, provider TEXT, model TEXT,
  input_tokens INTEGER DEFAULT 0, output_tokens INTEGER DEFAULT 0, source TEXT,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT, content TEXT NOT NULL, category TEXT DEFAULT 'general',
  pinned INTEGER DEFAULT 1, created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, mime TEXT, size INTEGER,
  path TEXT, origin TEXT DEFAULT 'upload', content TEXT,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, description TEXT NOT NULL,
  input TEXT, status TEXT DEFAULT 'queued', progress INTEGER DEFAULT 0, result TEXT, error TEXT,
  created_at TEXT DEFAULT (datetime('now')), started_at TEXT, finished_at TEXT);
CREATE TABLE IF NOT EXISTS task_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  message TEXT NOT NULL, level TEXT DEFAULT 'info', created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, description TEXT,
  start TEXT NOT NULL, end TEXT, all_day INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, message TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, level TEXT NOT NULL, source TEXT, message TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')));
`);

// Tasks left running by a previous process can never finish.
db.prepare(`UPDATE tasks SET status='failed', error='Server restarted while task was running', finished_at=datetime('now')
            WHERE status IN ('queued','running')`).run();

export const q = {
  all: (sql, ...p) => db.prepare(sql).all(...p),
  get: (sql, ...p) => db.prepare(sql).get(...p),
  run: (sql, ...p) => db.prepare(sql).run(...p),
};

export function getSetting(key, fallback = null) {
  const row = q.get('SELECT value FROM settings WHERE key = ?', key);
  if (!row) return fallback;
  try { return JSON.parse(row.value); } catch { return row.value; }
}
export function setSetting(key, value) {
  if (value === null || value === undefined || value === '') {
    q.run('DELETE FROM settings WHERE key = ?', key);
  } else {
    q.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      key, JSON.stringify(value));
  }
}

export function dbHealth() {
  const t = performance.now();
  try {
    const r = q.get('SELECT 1 AS ok');
    const size = fs.existsSync(DB_PATH) ? fs.statSync(DB_PATH).size : 0;
    return { ok: r.ok === 1, latencyMs: +(performance.now() - t).toFixed(2), sizeBytes: size, path: DB_PATH };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}
