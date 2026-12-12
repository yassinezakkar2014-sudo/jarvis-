import { q } from './db.js';
import { broadcast, activity, log } from './bus.js';
import { complete, activeProvider, resolveModel } from './providers.js';
import { webSearch, fetchPageText } from './search.js';
import { recordUsage, systemPrompt, docText } from './context.js';

const running = new Map(); // id -> AbortController

export const TASK_TYPES = {
  research: { label: 'Web research', needs: ['query'] },
  document: { label: 'Generate document', needs: ['prompt'] },
  summarize: { label: 'Summarize document', needs: ['documentId'] },
};

export function getTask(id) {
  const t = q.get('SELECT * FROM tasks WHERE id = ?', id);
  if (!t) return null;
  t.input = JSON.parse(t.input || '{}');
  t.result = t.result ? JSON.parse(t.result) : null;
  t.history = q.all('SELECT * FROM task_events WHERE task_id = ? ORDER BY id', id);
  return t;
}

function emit(id) { broadcast('task', getTask(id)); }

function step(id, message, progress, level = 'info') {
  q.run('INSERT INTO task_events (task_id, message, level) VALUES (?, ?, ?)', id, message, level);
  if (progress != null) q.run('UPDATE tasks SET progress = ? WHERE id = ?', progress, id);
  emit(id);
}

export function createTask({ type, description, input }) {
  if (!TASK_TYPES[type]) throw new Error(`Unknown task type "${type}"`);
  for (const k of TASK_TYPES[type].needs) if (!input?.[k]) throw new Error(`Missing input "${k}"`);
  const provider = input.provider || activeProvider();
  if (!provider) throw new Error('No AI provider is configured. Add an API key in Integrations.');
  input.provider = provider;
  input.model = resolveModel(provider, input.model);
  const desc = description || `${TASK_TYPES[type].label}: ${input.query || input.prompt || `document #${input.documentId}`}`.slice(0, 200);
  const r = q.run('INSERT INTO tasks (type, description, input) VALUES (?, ?, ?)', type, desc, JSON.stringify(input));
  const id = Number(r.lastInsertRowid);
  step(id, 'Task queued', 0);
  activity('task', `Task started: ${desc}`);
  queueMicrotask(() => execute(id));
  return getTask(id);
}

export function cancelTask(id) {
  const t = q.get('SELECT status FROM tasks WHERE id = ?', id);
  if (!t) return false;
  if (!['queued', 'running'].includes(t.status)) return false;
  running.get(id)?.abort();
  q.run(`UPDATE tasks SET status='cancelled', finished_at=datetime('now') WHERE id = ?`, id);
  step(id, 'Cancelled by user', null, 'warn');
  activity('task', `Task cancelled: #${id}`);
  return true;
}

async function llm(id, input, prompt, signal, extraSystem) {
  const { text, usage } = await complete({
    provider: input.provider, model: input.model, signal,
    system: systemPrompt(extraSystem), messages: [{ role: 'user', content: prompt }], maxTokens: 8192,
  });
  if (usage) recordUsage({ provider: input.provider, model: usage.model, input: usage.input, output: usage.output, source: `task:${id}` });
  return text;
}

function saveDoc(name, content, origin) {
  const r = q.run('INSERT INTO documents (name, mime, size, origin, content) VALUES (?, ?, ?, ?, ?)',
    name, 'text/markdown', Buffer.byteLength(content), origin, content);
  broadcast('documents', { id: Number(r.lastInsertRowid) });
  return Number(r.lastInsertRowid);
}

async function execute(id) {
  const ac = new AbortController();
  running.set(id, ac);
  const { signal } = ac;
  const task = getTask(id);
  if (task.status !== 'queued') return;
  q.run(`UPDATE tasks SET status='running', started_at=datetime('now') WHERE id = ?`, id);
  step(id, `Running with ${task.input.provider} / ${task.input.model}`, 5);
  const input = task.input;
  try {
    let result;
    if (task.type === 'research') {
      step(id, `Searching the web for “${input.query}”`, 10);
      const { engine, results } = await webSearch(input.query, { max: 6, signal });
      if (!results.length) throw new Error(`${engine} returned no results`);
      step(id, `${engine}: ${results.length} results`, 25);
      const sources = [];
      const top = results.slice(0, 3);
      for (const [i, r] of top.entries()) {
        signal.throwIfAborted();
        try {
          const text = await fetchPageText(r.url, { signal, limit: 8000 });
          sources.push({ ...r, text });
          step(id, `Read ${new URL(r.url).host}`, 25 + Math.round(((i + 1) / top.length) * 35));
        } catch (e) {
          if (signal.aborted) throw e;
          sources.push({ ...r, text: r.snippet });
          step(id, `Could not read ${r.url}: ${e.message} — using snippet`, null, 'warn');
        }
      }
      for (const r of results.slice(3)) sources.push({ ...r, text: r.snippet });
      step(id, 'Synthesizing findings', 65);
      const material = sources.map((s, i) => `[${i + 1}] ${s.title}\nURL: ${s.url}\n${s.text}`).join('\n\n---\n\n');
      const report = await llm(id, input,
        `Research question: ${input.query}\n\nSources:\n\n${material}\n\nWrite a well-structured Markdown research brief answering the question. Cite sources inline as [n] and end with a "Sources" list of the URLs you used.`,
        signal);
      signal.throwIfAborted();
      const docId = saveDoc(`Research — ${input.query.slice(0, 60)}.md`, report, 'research');
      step(id, `Saved report as document #${docId}`, 95);
      result = { documentId: docId, summary: report.slice(0, 400), sources: results.map(r => ({ title: r.title, url: r.url })) };
    } else if (task.type === 'document') {
      step(id, 'Generating document', 20);
      const doc = await llm(id, input,
        `${input.prompt}\n\nProduce the complete document in Markdown. Start with a level-1 heading title.`, signal);
      signal.throwIfAborted();
      const title = input.title || (doc.match(/^#\s+(.+)$/m)?.[1] || input.prompt).slice(0, 80);
      const docId = saveDoc(`${title.replace(/[\\/:*?"<>|]/g, '')}.md`, doc, 'generated');
      step(id, `Saved as document #${docId}`, 95);
      result = { documentId: docId, summary: doc.slice(0, 400) };
    } else if (task.type === 'summarize') {
      const doc = q.get('SELECT * FROM documents WHERE id = ?', input.documentId);
      if (!doc) throw new Error(`Document #${input.documentId} not found`);
      const text = docText(doc);
      if (!text) throw new Error(`“${doc.name}” is not a text document`);
      step(id, `Read “${doc.name}” (${text.length.toLocaleString()} chars)`, 20);
      const summary = await llm(id, input,
        `Summarize the following document. Give a short overview, key points as bullets, and any action items.\n\n<document name="${doc.name}">\n${text}\n</document>`, signal);
      signal.throwIfAborted();
      const docId = saveDoc(`Summary — ${doc.name}.md`, summary, 'summary');
      step(id, `Saved summary as document #${docId}`, 95);
      result = { documentId: docId, summary: summary.slice(0, 400) };
    }
    q.run(`UPDATE tasks SET status='completed', progress=100, result=?, finished_at=datetime('now') WHERE id = ? AND status='running'`,
      JSON.stringify(result), id);
    step(id, 'Completed', 100, 'success');
    activity('task', `Task completed: ${task.description}`);
  } catch (e) {
    if (signal.aborted) return; // cancelTask already recorded it
    q.run(`UPDATE tasks SET status='failed', error=?, finished_at=datetime('now') WHERE id = ?`, e.message, id);
    step(id, `Failed: ${e.message}`, null, 'error');
    activity('task', `Task failed: ${task.description}`);
    log('error', 'tasks', `Task #${id} failed: ${e.message}`);
  } finally {
    running.delete(id);
  }
}
