// End-to-end API tests against a local fake provider (no network or real keys needed).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PORT = 3900 + Math.floor(Math.random() * 90);
const BASE = `http://127.0.0.1:${PORT}`;
let fake, app, dataDir;
const seen = [];

function sse(res, events) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream' });
  for (const e of events) res.write(`data: ${JSON.stringify(e)}\n\n`);
  res.end();
}

before(async () => {
  fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', () => {
      seen.push({ url: req.url, headers: req.headers, body: body ? JSON.parse(body) : null });
      if (req.url.startsWith('/v1/models') && req.headers['x-api-key']) return res.end(JSON.stringify({ data: [{ id: 'claude-test' }] }));
      if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'gpt-test' }, { id: 'whisper-1' }] }));
      if (req.url === '/v1/messages') return sse(res, [
        { type: 'message_start', message: { usage: { input_tokens: 11 } } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: '# Report\n' } },
        { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello from Claude' } },
        { type: 'message_delta', usage: { output_tokens: 7 } },
      ]);
      if (req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Hi ' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'there' } }] })}\n\n`);
        res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 5, completion_tokens: 2 } })}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(404); res.end('{}');
    });
  }).listen(0);
  await new Promise(r => fake.once('listening', r));
  const fp = `http://127.0.0.1:${fake.address().port}`;
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-'));
  const env = { ...process.env, PORT: String(PORT), JARVIS_DATA_DIR: dataDir,
    OPENAI_BASE_URL: `${fp}/v1`, ANTHROPIC_BASE_URL: fp, OPENAI_API_KEY: 'sk-test-openai', ANTHROPIC_API_KEY: 'sk-ant-test' };
  for (const k of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'GEMINI_API_KEY', 'GOOGLE_API_KEY']) delete env[k];
  app = spawn(process.execPath, ['--no-warnings', 'server/index.js'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    app.stdout.on('data', d => { if (String(d).includes('JARVIS online')) resolve(); });
    app.once('exit', c => reject(new Error(`server exited ${c}`)));
  });
});
after(() => { app?.kill(); fake?.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

const j = async (p, opts = {}) => {
  const r = await fetch(BASE + p, { ...opts, headers: { 'Content-Type': 'application/json', ...opts.headers } });
  return { status: r.status, body: await r.json() };
};
async function chat(body) {
  const r = await fetch(`${BASE}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await r.text();
  return text.split('\n\n').filter(Boolean).map(b => {
    const ev = b.match(/^event: (.+)$/m)?.[1]; const data = b.match(/^data: (.+)$/m)?.[1];
    return { ev, data: data && JSON.parse(data) };
  });
}

test('status reports real provider checks', async () => {
  await j('/api/status/refresh', { method: 'POST' });
  const { body } = await j('/api/status');
  assert.equal(body.connections.openai.state, 'connected');
  assert.equal(body.connections.anthropic.state, 'connected');
  assert.equal(body.connections.gemini.state, 'not_configured');
  assert.equal(body.connections.database.state, 'connected');
  assert.ok(body.provider, 'an active provider is chosen');
});

test('model list filters non-chat models', async () => {
  const { body } = await j('/api/providers/openai/models');
  assert.deepEqual(body.models, ['gpt-test']);
});

test('chat streams, persists and records usage (OpenAI)', async () => {
  const evs = await chat({ message: 'Hello', provider: 'openai' });
  assert.equal(evs[0].ev, 'meta');
  const text = evs.filter(e => e.ev === 'delta').map(e => e.data.text).join('');
  assert.equal(text, 'Hi there');
  const done = evs.find(e => e.ev === 'done');
  assert.deepEqual([done.data.usage.input, done.data.usage.output], [5, 2]);
  const conv = await j(`/api/conversations/${evs[0].data.conversationId}`);
  assert.equal(conv.body.messages.length, 2);
  assert.equal(conv.body.messages[1].content, 'Hi there');
  const sent = seen.findLast(s => s.url === '/v1/chat/completions').body;
  assert.equal(sent.messages[0].role, 'system');
  assert.equal(sent.stream_options.include_usage, true);
});

test('memories are injected into the system prompt (Anthropic)', async () => {
  await j('/api/memories', { method: 'POST', body: JSON.stringify({ content: 'User prefers metric units', category: 'preference' }) });
  const evs = await chat({ message: 'Distance?', provider: 'anthropic' });
  assert.ok(evs.some(e => e.ev === 'done'));
  const sent = seen.findLast(s => s.url === '/v1/messages');
  assert.match(sent.body.system, /metric units/);
  assert.equal(sent.headers['anthropic-version'], '2023-06-01');
  const { body } = await j('/api/status');
  assert.equal(body.usage.total.input, 16);
  assert.equal(body.usage.total.output, 9);
});

test('text attachments are passed to the model', async () => {
  const fd = new FormData();
  fd.append('files', new Blob(['secret plan: build a suit'], { type: 'text/plain' }), 'plan.txt');
  const up = await (await fetch(`${BASE}/api/documents`, { method: 'POST', body: fd })).json();
  await chat({ message: 'Summarize', provider: 'anthropic', attachments: [up[0].id] });
  const sent = seen.findLast(s => s.url === '/v1/messages').body;
  assert.match(JSON.stringify(sent.messages.at(-1)), /build a suit/);
});

test('document task runs to completion and saves a document', async () => {
  const { body: t } = await j('/api/tasks', { method: 'POST', body: JSON.stringify({ type: 'document', input: { prompt: 'Write a report', provider: 'anthropic' } }) });
  let task;
  for (let i = 0; i < 50; i++) {
    task = (await j('/api/tasks')).body.find(x => x.id === t.id);
    if (!['queued', 'running'].includes(task.status)) break;
    await new Promise(r => setTimeout(r, 50));
  }
  assert.equal(task.status, 'completed', task.error);
  assert.equal(task.progress, 100);
  assert.ok(task.history.length >= 3);
  const doc = await j(`/api/documents/${task.result.documentId}`);
  assert.match(doc.body.text, /Hello from Claude/);
});

test('invalid inputs are rejected', async () => {
  assert.equal((await j('/api/tasks', { method: 'POST', body: JSON.stringify({ type: 'nope', input: {} }) })).status, 400);
  assert.equal((await j('/api/chat', { method: 'POST', body: JSON.stringify({ message: '' }) })).status, 400);
  assert.equal((await j('/api/calendar', { method: 'POST', body: JSON.stringify({ title: 'x', start: 'bad' }) })).status, 400);
});

test('calendar CRUD and activity feed', async () => {
  const start = new Date().toISOString();
  const { body: ev } = await j('/api/calendar', { method: 'POST', body: JSON.stringify({ title: 'Stand-up', start }) });
  const list = await j(`/api/calendar?from=${new Date(Date.now() - 864e5).toISOString()}&to=${new Date(Date.now() + 864e5).toISOString()}`);
  assert.ok(list.body.some(e => e.id === ev.id));
  assert.equal((await j(`/api/calendar/${ev.id}`, { method: 'DELETE' })).status, 200);
  const act = await j('/api/activity');
  assert.ok(act.body.some(a => a.message.includes('Stand-up')));
});

test('settings never expose raw keys', async () => {
  const { body } = await j('/api/settings', { method: 'PUT', body: JSON.stringify({ keys: { gemini: 'AIzaSECRETVALUE1234' } }) });
  assert.equal(body.keys.gemini.set, true);
  assert.ok(!JSON.stringify(body).includes('SECRETVALUE'));
});
