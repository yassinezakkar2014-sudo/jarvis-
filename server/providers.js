import { getSetting } from './db.js';

export const PROVIDERS = {
  openai: { label: 'OpenAI', env: 'OPENAI_API_KEY' },
  anthropic: { label: 'Anthropic', env: 'ANTHROPIC_API_KEY' },
  gemini: { label: 'Gemini', env: 'GEMINI_API_KEY' },
};

// Preferred defaults, used only when they appear in the provider's live model list.
const PREFERRED = {
  openai: ['gpt-5', 'gpt-4.1', 'gpt-4o', 'gpt-4o-mini'],
  anthropic: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5'],
  gemini: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.0-flash'],
};

export function getKey(provider) {
  const stored = getSetting(`key.${provider}`);
  if (stored) return { key: stored, source: 'settings' };
  const envName = PROVIDERS[provider]?.env;
  if (envName && process.env[envName]) return { key: process.env[envName], source: 'env' };
  if (provider === 'gemini' && process.env.GOOGLE_API_KEY) return { key: process.env.GOOGLE_API_KEY, source: 'env' };
  return { key: null, source: null };
}

const BASE = {
  openai: () => (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
  anthropic: () => (process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, ''),
  gemini: () => (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/$/, ''),
};

const modelCache = {}; // provider -> { at, models }

function timeoutSignal(ms, outer) {
  const signals = [AbortSignal.timeout(ms)];
  if (outer) signals.push(outer);
  return AbortSignal.any(signals);
}

async function errorText(res) {
  const body = await res.text().catch(() => '');
  try {
    const j = JSON.parse(body);
    return `${res.status}: ${j.error?.message || j.message || body.slice(0, 200)}`;
  } catch { return `${res.status}: ${body.slice(0, 200) || res.statusText}`; }
}

export async function listModels(provider, { force = false } = {}) {
  const { key } = getKey(provider);
  if (!key) throw new Error('No API key configured');
  const cached = modelCache[provider];
  if (!force && cached && Date.now() - cached.at < 10 * 60_000 && cached.key === key) return cached.models;
  let models = [];
  if (provider === 'openai') {
    const res = await fetch(`${BASE.openai()}/models`, {
      headers: { Authorization: `Bearer ${key}` }, signal: timeoutSignal(12000) });
    if (!res.ok) throw new Error(await errorText(res));
    const j = await res.json();
    models = j.data.map(m => m.id)
      .filter(id => /^(gpt|o\d|chatgpt)/.test(id) && !/(audio|realtime|tts|transcribe|image|search|embedding|instruct)/.test(id))
      .sort();
  } else if (provider === 'anthropic') {
    const res = await fetch(`${BASE.anthropic()}/v1/models?limit=100`, {
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, signal: timeoutSignal(12000) });
    if (!res.ok) throw new Error(await errorText(res));
    const j = await res.json();
    models = j.data.map(m => m.id);
  } else if (provider === 'gemini') {
    const res = await fetch(`${BASE.gemini()}/v1beta/models?pageSize=200`, {
      headers: { 'x-goog-api-key': key }, signal: timeoutSignal(12000) });
    if (!res.ok) throw new Error(await errorText(res));
    const j = await res.json();
    models = (j.models || [])
      .filter(m => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map(m => m.name.replace(/^models\//, ''))
      .filter(id => /^gemini/.test(id));
  } else throw new Error(`Unknown provider ${provider}`);
  modelCache[provider] = { at: Date.now(), models, key };
  return models;
}

export function cachedModels(provider) {
  return modelCache[provider]?.models || [];
}

export function resolveModel(provider, requested) {
  if (requested) return requested;
  return getSetting(`model.${provider}`) || autoModel(provider);
}

export function autoModel(provider) {
  const models = cachedModels(provider);
  for (const p of PREFERRED[provider] || []) if (models.includes(p)) return p;
  return models[0] || PREFERRED[provider]?.[0];
}

export function activeProvider() {
  const chosen = getSetting('provider');
  if (chosen && getKey(chosen).key) return chosen;
  return Object.keys(PROVIDERS).find(p => getKey(p).key) || null;
}

export async function checkProvider(provider) {
  const { key, source } = getKey(provider);
  if (!key) return { id: provider, label: PROVIDERS[provider].label, configured: false, connected: false, state: 'not_configured' };
  const t = performance.now();
  try {
    const models = await listModels(provider, { force: true });
    return { id: provider, label: PROVIDERS[provider].label, configured: true, connected: true, state: 'connected',
      keySource: source, latencyMs: Math.round(performance.now() - t), modelCount: models.length };
  } catch (e) {
    return { id: provider, label: PROVIDERS[provider].label, configured: true, connected: false, state: 'error',
      keySource: source, error: e.name === 'TimeoutError' ? 'Timed out' : e.cause?.code || e.cause?.message || e.message };
  }
}

/* ---------- Streaming ---------- */

async function* sseLines(res) {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    buf += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).replace(/\r$/, '');
      buf = buf.slice(idx + 1);
      if (line.startsWith('data:')) yield line.slice(5).trimStart();
    }
  }
  if (buf.startsWith('data:')) yield buf.slice(5).trimStart();
}

/**
 * Stream a completion. messages: [{ role: 'user'|'assistant', content: string, images?: [{mime, data}] }]
 * Yields { type: 'text', text } and finally { type: 'usage', input, output }.
 */
export async function* streamChat({ provider, model, system, messages, signal, maxTokens = 4096 }) {
  const { key } = getKey(provider);
  if (!key) throw new Error(`${PROVIDERS[provider]?.label || provider} is not configured. Add an API key in Integrations.`);
  model = resolveModel(provider, model);

  if (provider === 'openai') {
    const body = {
      model, stream: true, stream_options: { include_usage: true },
      messages: [
        ...(system ? [{ role: 'system', content: system }] : []),
        ...messages.map(m => m.images?.length ? {
          role: m.role,
          content: [{ type: 'text', text: m.content },
            ...m.images.map(i => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.data}` } }))],
        } : { role: m.role, content: m.content }),
      ],
    };
    const res = await fetch(`${BASE.openai()}/chat/completions`, {
      method: 'POST', signal,
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`OpenAI ${await errorText(res)}`);
    for await (const data of sseLines(res)) {
      if (data === '[DONE]') break;
      const j = JSON.parse(data);
      const t = j.choices?.[0]?.delta?.content;
      if (t) yield { type: 'text', text: t };
      if (j.usage) yield { type: 'usage', input: j.usage.prompt_tokens || 0, output: j.usage.completion_tokens || 0, model };
    }
  } else if (provider === 'anthropic') {
    const body = {
      model, max_tokens: maxTokens, stream: true,
      ...(system ? { system } : {}),
      messages: messages.map(m => ({
        role: m.role,
        content: m.images?.length
          ? [...m.images.map(i => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.data } })),
             { type: 'text', text: m.content }]
          : m.content,
      })),
    };
    const res = await fetch(`${BASE.anthropic()}/v1/messages`, {
      method: 'POST', signal,
      headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Anthropic ${await errorText(res)}`);
    let input = 0, output = 0;
    for await (const data of sseLines(res)) {
      const j = JSON.parse(data);
      if (j.type === 'message_start') input = j.message?.usage?.input_tokens || 0;
      else if (j.type === 'content_block_delta' && j.delta?.type === 'text_delta') yield { type: 'text', text: j.delta.text };
      else if (j.type === 'message_delta' && j.usage) output = j.usage.output_tokens || output;
      else if (j.type === 'error') throw new Error(`Anthropic: ${j.error?.message || 'stream error'}`);
    }
    yield { type: 'usage', input, output, model };
  } else if (provider === 'gemini') {
    const body = {
      ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
      contents: messages.map(m => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }, ...(m.images || []).map(i => ({ inlineData: { mimeType: i.mime, data: i.data } }))],
      })),
      generationConfig: { maxOutputTokens: maxTokens },
    };
    const res = await fetch(`${BASE.gemini()}/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, {
      method: 'POST', signal,
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Gemini ${await errorText(res)}`);
    let usage = null;
    for await (const data of sseLines(res)) {
      const j = JSON.parse(data);
      if (j.error) throw new Error(`Gemini: ${j.error.message}`);
      for (const p of j.candidates?.[0]?.content?.parts || []) if (p.text) yield { type: 'text', text: p.text };
      if (j.usageMetadata) usage = j.usageMetadata;
    }
    yield { type: 'usage', input: usage?.promptTokenCount || 0, output: usage?.candidatesTokenCount || 0, model };
  } else {
    throw new Error(`Unknown provider ${provider}`);
  }
}

/** Non-streaming helper that collects a full completion. */
export async function complete(opts) {
  let text = '', usage = null;
  for await (const ev of streamChat(opts)) {
    if (ev.type === 'text') text += ev.text;
    else if (ev.type === 'usage') usage = ev;
  }
  return { text, usage };
}
