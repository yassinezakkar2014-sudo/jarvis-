import fs from 'node:fs';
import { q, getSetting } from './db.js';
import { broadcast } from './bus.js';

export function recordUsage({ provider, model, input = 0, output = 0, source }) {
  q.run('INSERT INTO usage (provider, model, input_tokens, output_tokens, source) VALUES (?, ?, ?, ?, ?)',
    provider, model, input, output, source);
  broadcast('usage', { provider, model, input, output, source });
}

export function systemPrompt(extra = '') {
  const name = getSetting('userName');
  const persona = getSetting('persona') ||
    'You are JARVIS, a precise, calm and capable personal AI assistant. Be concise and helpful. Use Markdown for structure and fenced code blocks with language tags for code.';
  const memories = q.all('SELECT content, category FROM memories WHERE pinned = 1 ORDER BY id DESC LIMIT 50');
  const parts = [persona, `Current date and time: ${new Date().toString()}.`];
  if (name) parts.push(`The user's name is ${name}.`);
  if (memories.length) {
    parts.push('Long-term memory about the user (use when relevant, do not recite unprompted):\n' +
      memories.map(m => `- [${m.category}] ${m.content}`).join('\n'));
  }
  if (extra) parts.push(extra);
  return parts.join('\n\n');
}

const TEXT_MIME = /^(text\/|application\/(json|xml|javascript|x-yaml|yaml|csv|x-sh|sql|markdown))/;
const TEXT_EXT = /\.(txt|md|markdown|csv|json|xml|ya?ml|js|mjs|ts|tsx|jsx|py|rb|go|rs|java|c|cpp|h|cs|php|sh|sql|html|css|log|ini|toml|env\.example)$/i;
export const IMAGE_MIME = /^image\/(png|jpe?g|gif|webp)$/;

export function isTextDoc(doc) {
  return doc.content != null || TEXT_MIME.test(doc.mime || '') || TEXT_EXT.test(doc.name || '');
}

export function docText(doc, limit = 60000) {
  if (doc.content != null) return doc.content.slice(0, limit);
  if (doc.path && isTextDoc(doc)) return fs.readFileSync(doc.path, 'utf8').slice(0, limit);
  return null;
}

export function docImage(doc) {
  if (doc.path && IMAGE_MIME.test(doc.mime || '')) {
    return { mime: doc.mime === 'image/jpg' ? 'image/jpeg' : doc.mime, data: fs.readFileSync(doc.path).toString('base64') };
  }
  return null;
}
