import { getSetting } from './db.js';

export function searchConfig() {
  const tavily = getSetting('key.tavily') || process.env.TAVILY_API_KEY;
  const brave = getSetting('key.brave') || process.env.BRAVE_API_KEY;
  if (tavily) return { engine: 'tavily', label: 'Tavily', key: tavily };
  if (brave) return { engine: 'brave', label: 'Brave Search', key: brave };
  return { engine: 'duckduckgo', label: 'DuckDuckGo', key: null };
}

const decodeEntities = s => s
  .replace(/<[^>]+>/g, '')
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, ' ')
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n))
  .replace(/\s+/g, ' ').trim();

export async function webSearch(query, { max = 6, signal } = {}) {
  const cfg = searchConfig();
  const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000);
  if (cfg.engine === 'tavily') {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST', signal: sig,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.key}` },
      body: JSON.stringify({ query, max_results: max }),
    });
    if (!res.ok) throw new Error(`Tavily ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const j = await res.json();
    return { engine: cfg.label, results: j.results.map(r => ({ title: r.title, url: r.url, snippet: r.content })) };
  }
  if (cfg.engine === 'brave') {
    const res = await fetch(`https://api.search.brave.com/res/v1/web/search?count=${max}&q=${encodeURIComponent(query)}`, {
      signal: sig, headers: { Accept: 'application/json', 'X-Subscription-Token': cfg.key } });
    if (!res.ok) throw new Error(`Brave ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const j = await res.json();
    return { engine: cfg.label, results: (j.web?.results || []).map(r => ({ title: r.title, url: r.url, snippet: decodeEntities(r.description || '') })) };
  }
  const res = await fetch('https://html.duckduckgo.com/html/', {
    method: 'POST', signal: sig,
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'Mozilla/5.0 (JARVIS assistant)' },
    body: new URLSearchParams({ q: query }),
  });
  if (!res.ok) throw new Error(`DuckDuckGo ${res.status}`);
  const html = await res.text();
  const results = [];
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>)?/g;
  let m;
  while ((m = re.exec(html)) && results.length < max) {
    let url = m[1].replace(/&amp;/g, '&');
    const u = url.match(/[?&]uddg=([^&]+)/);
    if (u) url = decodeURIComponent(u[1]);
    if (url.startsWith('//')) url = 'https:' + url;
    if (/duckduckgo\.com\/y\.js/.test(url)) continue; // ads
    results.push({ title: decodeEntities(m[2]), url, snippet: decodeEntities(m[3] || '') });
  }
  return { engine: cfg.label, results };
}

export async function checkSearch() {
  const cfg = searchConfig();
  const t = performance.now();
  try {
    const r = await webSearch('weather', { max: 1 });
    return { id: 'search', label: 'Web Search', engine: cfg.label, configured: true, connected: true, state: 'connected',
      latencyMs: Math.round(performance.now() - t), resultCount: r.results.length };
  } catch (e) {
    return { id: 'search', label: 'Web Search', engine: cfg.label, configured: true, connected: false, state: 'error',
      error: e.name === 'TimeoutError' ? 'Timed out' : e.cause?.code || e.cause?.message || e.message };
  }
}

export async function fetchPageText(url, { signal, limit = 12000 } = {}) {
  const sig = signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000);
  const res = await fetch(url, { signal: sig, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (JARVIS assistant)' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const type = res.headers.get('content-type') || '';
  const raw = await res.text();
  if (!/html/.test(type)) return raw.slice(0, limit);
  return decodeEntities(raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<(nav|footer|header|noscript|svg)[\s\S]*?<\/\1>/gi, ' ')).slice(0, limit);
}
