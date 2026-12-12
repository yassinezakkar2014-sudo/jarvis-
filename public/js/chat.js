// Conversation panel bound to the shared chat session.
import { h, icon, toast, fmtBytes, emptyState } from './ui.js';
import { api, state, bus } from './store.js';
import { session } from './session.js';
import { voice } from './voice.js';
import { renderMarkdown } from './markdown.js';

export function mountChat(root, { compact = false } = {}) {
  const pending = []; // uploaded attachments waiting to be sent
  const list = h('div', { class: 'chat-list', 'aria-live': 'polite' });
  const fileInput = h('input', { type: 'file', multiple: true, hidden: true, onchange: () => uploadFiles(fileInput.files) });
  const chips = h('div', { class: 'attach-chips' });
  const ta = h('textarea', { class: 'chat-input', rows: 1, placeholder: 'Message JARVIS…  (Shift+Enter for a new line)', 'aria-label': 'Message' });
  const webBtn = h('button', { class: 'chip-toggle', type: 'button', title: 'Ground the answer in a live web search', onclick: () => { session.web = !session.web; sync(); } }, icon('globe', 14), 'Web');
  const attachBtn = h('button', { class: 'icon-btn', type: 'button', title: 'Attach files', 'aria-label': 'Attach files', onclick: () => fileInput.click() }, icon('clip'));
  const micBtn = h('button', { class: 'icon-btn', type: 'button', title: 'Voice input', 'aria-label': 'Voice input', onclick: () => voice.toggle().catch(e => toast(e.message, 'error')) }, icon('mic'));
  const sendBtn = h('button', { class: 'send-btn', type: 'submit', 'aria-label': 'Send' }, icon('send'));
  const modelTag = h('span', { class: 'model-tag' });
  const form = h('form', { class: 'chat-form', onsubmit: e => { e.preventDefault(); submit(); } },
    chips,
    h('div', { class: 'chat-row' }, attachBtn, ta, micBtn, sendBtn),
    h('div', { class: 'chat-meta' }, webBtn, modelTag), fileInput);

  root.classList.add('chat', compact ? 'chat-compact' : 'chat-full');
  root.append(list, form);

  ta.addEventListener('input', autosize);
  ta.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); } });
  root.addEventListener('dragover', e => { e.preventDefault(); root.classList.add('drag'); });
  root.addEventListener('dragleave', () => root.classList.remove('drag'));
  root.addEventListener('drop', e => { e.preventDefault(); root.classList.remove('drag'); if (e.dataTransfer.files.length) uploadFiles(e.dataTransfer.files); });
  root.addEventListener('paste', e => { const f = [...(e.clipboardData?.files || [])]; if (f.length) uploadFiles(f); });

  function autosize() { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, compact ? 120 : 220) + 'px'; }

  async function uploadFiles(files) {
    const fd = new FormData();
    for (const f of files) fd.append('files', f);
    const placeholder = h('span', { class: 'attach-chip loading' }, h('span', { class: 'spin sm' }), `Uploading ${files.length} file(s)…`);
    chips.append(placeholder);
    try {
      const docs = await api('/api/documents', { method: 'POST', form: fd });
      pending.push(...docs);
    } catch (e) { toast(`Upload failed: ${e.message}`, 'error'); }
    placeholder.remove(); fileInput.value = ''; renderChips();
  }
  function renderChips() {
    chips.replaceChildren(...pending.map((d, i) => h('span', { class: 'attach-chip' }, icon(d.image ? 'eye' : 'file', 13), d.name,
      h('small', {}, fmtBytes(d.size)),
      h('button', { type: 'button', 'aria-label': `Remove ${d.name}`, onclick: () => { pending.splice(i, 1); renderChips(); } }, icon('x', 12)))));
  }

  async function submit() {
    if (session.busy) { session.stop(); return; }
    const text = ta.value;
    if (!text.trim()) return;
    if (!state.status?.provider) { toast('No AI provider is connected. Add an API key in Integrations.', 'error'); location.hash = '#/integrations'; return; }
    ta.value = ''; autosize();
    const atts = pending.splice(0); renderChips();
    await session.send(text, { attachments: atts });
  }

  /* ---------- rendering ---------- */
  const nodes = new WeakMap();
  function msgNode(m) {
    const body = h('div', { class: 'msg-body md' });
    const el = h('div', { class: `msg msg-${m.role}` },
      h('div', { class: 'msg-avatar' }, m.role === 'user' ? (state.settings?.userName?.[0]?.toUpperCase() || 'U') : h('span', { class: 'avatar-core' })),
      h('div', { class: 'msg-main' }, body, h('div', { class: 'msg-foot' })));
    nodes.set(m, { el, body });
    fill(m);
    return el;
  }
  function fill(m) {
    const n = nodes.get(m); if (!n) return;
    const { el, body } = n;
    el.className = `msg msg-${m.role} ${m.status === 'streaming' ? 'streaming' : ''} ${m.status === 'error' ? 'msg-error' : ''}`;
    if (m.role === 'user') {
      body.replaceChildren(h('div', { class: 'pre' }, m.content));
      if (m.attachments?.length) body.append(h('div', { class: 'msg-atts' }, m.attachments.map(a =>
        h('a', { class: 'attach-chip', href: `/api/documents/${a.id}/download`, target: '_blank' }, icon('file', 12), a.name))));
    } else if (m.status === 'error' && m.error) {
      body.replaceChildren(h('div', { class: 'error-box' }, icon('x', 16), h('span', {}, m.error)));
      if (m.content) { const d = h('div'); renderMarkdown(d, m.content); body.prepend(d); }
    } else if (!m.content && m.status === 'streaming') {
      body.replaceChildren(h('div', { class: 'typing' }, h('i'), h('i'), h('i'),
        h('span', { class: 'muted small' }, session.phase === 'searching' ? 'Searching the web…' : 'Thinking…')));
    } else {
      renderMarkdown(body, m.content + (m.status === 'streaming' ? ' ▍' : ''));
    }
    if (m.notice) body.append(h('div', { class: 'notice small' }, m.notice));
    if (m.sources?.length) body.append(h('details', { class: 'sources' }, h('summary', {}, `${m.sources.length} web sources`),
      h('ol', {}, m.sources.map(s => h('li', {}, h('a', { href: s.url, target: '_blank', rel: 'noopener noreferrer' }, s.title))))));
    const foot = el.querySelector('.msg-foot');
    foot.replaceChildren();
    if (m.role === 'assistant' && m.status !== 'streaming') {
      if (m.model) foot.append(h('span', { class: 'muted small' }, `${m.provider} · ${m.model}`));
      if (m.status === 'stopped') foot.append(h('span', { class: 'badge warn' }, 'stopped'));
      if (m.usage) foot.append(h('span', { class: 'muted small' }, `${m.usage.input} in / ${m.usage.output} out tokens`));
      if (m.content) {
        const copy = h('button', { class: 'mini-btn', title: 'Copy response', onclick: async () => {
          await navigator.clipboard.writeText(m.content); copy.replaceChildren(icon('check', 13), 'Copied');
          setTimeout(() => copy.replaceChildren(icon('copy', 13), 'Copy'), 1500);
        } }, icon('copy', 13), 'Copy');
        foot.append(copy);
        if (voice.support.synthesis) foot.append(h('button', { class: 'mini-btn', title: 'Read aloud', onclick: () => voice.speaking ? voice.stopSpeaking() : voice.speak(m.content) }, icon('speaker', 13), 'Speak'));
      }
    }
  }

  function renderAll() {
    if (!session.messages.length) {
      list.replaceChildren(emptyState('sparkle', session.conversationId ? 'Empty conversation' : 'How can I help?',
        state.status?.provider ? `Connected to ${state.status.provider.label} · ${state.status.provider.model}` : 'Connect an AI provider in Integrations to start chatting.',
        state.status?.provider ? null : h('a', { class: 'btn btn-sm btn-primary', href: '#/integrations' }, 'Open Integrations')));
      return;
    }
    list.replaceChildren(...session.messages.map(msgNode));
    scroll(true);
  }
  let stick = true;
  list.addEventListener('scroll', () => { stick = list.scrollHeight - list.scrollTop - list.clientHeight < 60; });
  function scroll(force) { if (force || stick) list.scrollTop = list.scrollHeight; }

  let raf = 0;
  function sync() {
    webBtn.classList.toggle('on', session.web);
    sendBtn.replaceChildren(icon(session.busy ? 'stop' : 'send'));
    sendBtn.classList.toggle('stop', session.busy);
    sendBtn.setAttribute('aria-label', session.busy ? 'Stop generating' : 'Send');
    sendBtn.title = session.busy ? 'Stop generating' : 'Send';
    micBtn.classList.toggle('on', voice.listening);
    micBtn.hidden = !voice.support.recognition;
    const p = state.status?.provider;
    modelTag.textContent = p ? `${p.label} · ${session.model || p.model}` : 'No provider connected';
    modelTag.classList.toggle('bad', !p);
  }

  const offs = [
    session.on('change', () => { renderAll(); sync(); }),
    session.on('phase', () => { sync(); const last = session.messages.at(-1); if (last) fill(last); }),
    session.on('delta', m => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => { fill(m); scroll(); }); }),
    voice.on('change', sync),
    voice.on('transcript', t => { if (document.activeElement !== ta) ta.placeholder = t || 'Listening…'; }),
    voice.on('final', () => { ta.placeholder = 'Message JARVIS…  (Shift+Enter for a new line)'; }),
    bus.on('status', () => { sync(); if (!session.messages.length) renderAll(); }),
    session.on('attach', takeQueued),
  ];
  function takeQueued() { if (session.attachQueue.length) { pending.push(...session.attachQueue.splice(0)); renderChips(); ta.focus(); } }
  takeQueued();
  renderAll(); sync();
  return { destroy: () => offs.forEach(f => f()), focus: () => ta.focus(), setText: t => { ta.value = t; autosize(); ta.focus(); } };
}
