import { marked } from '/vendor/marked.js';
import DOMPurify from '/vendor/purify.js';
import hljs from '/vendor/highlight.js';
import { icon } from './ui.js';

marked.setOptions({ gfm: true, breaks: true });

export function renderMarkdown(el, text) {
  el.innerHTML = DOMPurify.sanitize(marked.parse(text || ''), { ADD_ATTR: ['target'] });
  for (const a of el.querySelectorAll('a[href]')) { a.target = '_blank'; a.rel = 'noopener noreferrer'; }
  for (const pre of el.querySelectorAll('pre')) {
    const code = pre.querySelector('code');
    if (!code) continue;
    const lang = (code.className.match(/language-([\w+-]+)/) || [])[1];
    try {
      if (lang && hljs.getLanguage(lang)) code.innerHTML = hljs.highlight(code.textContent, { language: lang }).value;
      else code.innerHTML = hljs.highlightAuto(code.textContent).value;
      code.classList.add('hljs');
    } catch { /* leave unhighlighted */ }
    const bar = document.createElement('div');
    bar.className = 'code-bar';
    bar.innerHTML = `<span>${lang || 'code'}</span>`;
    const btn = document.createElement('button');
    btn.className = 'code-copy'; btn.type = 'button'; btn.title = 'Copy code';
    btn.append(icon('copy', 14), document.createTextNode('Copy'));
    btn.onclick = async () => {
      await navigator.clipboard.writeText(code.textContent);
      btn.lastChild.textContent = 'Copied';
      setTimeout(() => { btn.lastChild.textContent = 'Copy'; }, 1500);
    };
    bar.append(btn);
    pre.prepend(bar);
  }
}

/** Plain text suitable for speech synthesis. */
export function speakable(md) {
  return (md || '')
    .replace(/```[\s\S]*?```/g, ' (code omitted) ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\d+\]/g, '')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/[*_~>|]/g, '')
    .replace(/^\s*[-+]\s+/gm, '')
    .replace(/\n{2,}/g, '. ')
    .replace(/\s+/g, ' ')
    .trim();
}
