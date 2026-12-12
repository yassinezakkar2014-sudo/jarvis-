// A single shared chat session used by the dashboard panel, the AI Chat view and the voice assistant.
import { Emitter, api, streamPost } from './store.js';

class ChatSession extends Emitter {
  conversationId = null;
  title = null;
  messages = [];
  phase = 'idle'; // idle | searching | thinking | streaming
  web = false;
  provider = null; // null → backend default
  model = null;
  #ac = null;
  attachQueue = []; // documents queued from other views to attach to the next message

  queueAttachment(doc) { this.attachQueue.push(doc); this.emit('attach'); }

  get busy() { return this.phase !== 'idle'; }

  setPhase(p) { this.phase = p; this.emit('phase', p); }

  async load(id) {
    if (this.busy) this.stop();
    const c = await api(`/api/conversations/${id}`);
    this.conversationId = c.id; this.title = c.title;
    this.messages = c.messages;
    this.emit('change');
  }

  newChat() {
    if (this.busy) this.stop();
    this.conversationId = null; this.title = null; this.messages = [];
    this.emit('change');
  }

  async send(text, { attachments = [], source = 'text' } = {}) {
    text = text.trim();
    if (!text || this.busy) return null;
    const user = { role: 'user', content: text, attachments, created_at: new Date().toISOString() };
    const reply = { role: 'assistant', content: '', status: 'streaming', sources: null, created_at: new Date().toISOString() };
    this.messages.push(user, reply);
    this.emit('change');
    this.setPhase(this.web ? 'searching' : 'thinking');
    this.#ac = new AbortController();
    try {
      await streamPost('/api/chat', {
        conversationId: this.conversationId, message: text, attachments: attachments.map(a => a.id),
        web: this.web, provider: this.provider, model: this.model,
      }, (ev, data) => {
        if (ev === 'meta') {
          const isNew = !this.conversationId;
          this.conversationId = data.conversationId;
          reply.provider = data.provider; reply.model = data.model;
          if (isNew) { this.title = text.slice(0, 60); this.emit('conversations'); }
        } else if (ev === 'status') this.setPhase(data.phase);
        else if (ev === 'sources') { reply.sources = data; this.emit('change'); }
        else if (ev === 'notice') { reply.notice = data.message; this.emit('change'); }
        else if (ev === 'delta') {
          if (this.phase !== 'streaming') this.setPhase('streaming');
          reply.content += data.text;
          this.emit('delta', reply);
        } else if (ev === 'done') {
          reply.status = 'complete'; reply.id = data.messageId; reply.usage = data.usage;
        } else if (ev === 'error') {
          reply.status = 'error'; reply.error = data.message;
        }
      }, this.#ac.signal);
      if (reply.status === 'streaming') { reply.status = 'error'; reply.error = 'The connection closed before the reply finished.'; }
    } catch (e) {
      if (e.name === 'AbortError') reply.status = 'stopped';
      else { reply.status = 'error'; reply.error = e.message; }
    } finally {
      this.#ac = null;
      this.setPhase('idle');
      this.emit('change');
      this.emit('done', { reply, source });
    }
    return reply;
  }

  stop() { this.#ac?.abort(); }
}

export const session = new ChatSession();
