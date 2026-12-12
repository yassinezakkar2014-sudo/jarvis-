// Voice engine: browser speech recognition + synthesis, with a live microphone analyser for the AI core.
import { Emitter, state as appState } from './store.js';
import { session } from './session.js';
import { speakable } from './markdown.js';

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;

class Voice extends Emitter {
  support = { recognition: !!SR, synthesis: 'speechSynthesis' in window, mic: !!navigator.mediaDevices?.getUserMedia };
  listening = false;
  speaking = false;
  conversationMode = false;
  interim = '';
  error = null;
  micPermission = 'unknown';
  level = 0;                       // 0..1 smoothed audio level for animation
  spectrum = new Uint8Array(64);   // frequency bins from the mic analyser
  #rec = null; #stream = null; #ctx = null; #analyser = null; #pulse = 0; #final = '';

  constructor() {
    super();
    navigator.permissions?.query({ name: 'microphone' }).then(p => {
      this.micPermission = p.state;
      p.onchange = () => { this.micPermission = p.state; this.emit('change'); };
      this.emit('change');
    }).catch(() => {});
    if (this.support.synthesis) {
      speechSynthesis.onvoiceschanged = () => this.emit('voices', this.voices());
    }
    session.on('phase', () => this.emit('change'));
    session.on('done', ({ reply, source }) => {
      if (source !== 'voice') return;
      if (reply.status === 'complete' && this.settings().autoSpeak !== false) this.speak(reply.content);
      else if (this.conversationMode && reply.status !== 'complete') this.conversationMode = false;
    });
    this.#tick();
  }

  settings() { return appState.settings?.voice || {}; }
  voices() { return this.support.synthesis ? speechSynthesis.getVoices() : []; }

  /** Overall engine state for status displays. */
  engineState() {
    if (!this.support.recognition && !this.support.synthesis) return { state: 'unsupported', detail: 'This browser has no speech APIs' };
    if (this.micPermission === 'denied') return { state: 'blocked', detail: 'Microphone permission denied' };
    if (this.error) return { state: 'error', detail: this.error };
    const parts = [this.support.recognition ? 'recognition' : null, this.support.synthesis ? 'synthesis' : null].filter(Boolean);
    return { state: 'ready', detail: `Browser ${parts.join(' + ')}${this.support.recognition ? '' : ' (no recognition)'}` };
  }

  /** Core visual state. */
  mode() {
    if (this.listening) return 'listening';
    if (this.speaking) return 'speaking';
    if (session.busy) return 'thinking';
    return 'idle';
  }

  async #openMic() {
    if (this.#stream || !this.support.mic) return;
    try {
      this.#stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      this.#ctx = new AudioContext();
      const src = this.#ctx.createMediaStreamSource(this.#stream);
      this.#analyser = this.#ctx.createAnalyser();
      this.#analyser.fftSize = 128;
      this.#analyser.smoothingTimeConstant = 0.75;
      src.connect(this.#analyser);
      this.micPermission = 'granted';
    } catch (e) {
      this.micPermission = e.name === 'NotAllowedError' ? 'denied' : this.micPermission;
      throw new Error(e.name === 'NotAllowedError' ? 'Microphone access was denied' : `Microphone unavailable: ${e.message}`);
    }
  }
  #closeMic() {
    this.#stream?.getTracks().forEach(t => t.stop());
    this.#ctx?.close();
    this.#stream = this.#ctx = this.#analyser = null;
  }

  async start() {
    if (this.listening) return;
    this.error = null;
    if (!this.support.recognition) { this.error = 'Speech recognition is not supported in this browser (try Chrome or Edge)'; this.emit('change'); throw new Error(this.error); }
    if (session.busy) session.stop();
    this.stopSpeaking();
    try { await this.#openMic(); } catch (e) { this.error = e.message; this.emit('change'); throw e; }
    const rec = new SR();
    rec.lang = this.settings().lang || navigator.language || 'en-US';
    rec.interimResults = true;
    rec.continuous = false;
    this.#final = ''; this.interim = '';
    rec.onresult = e => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) this.#final += r[0].transcript; else interim += r[0].transcript;
      }
      this.interim = (this.#final + ' ' + interim).trim();
      this.emit('transcript', this.interim);
    };
    rec.onerror = e => {
      if (e.error !== 'no-speech' && e.error !== 'aborted') this.error = `Recognition error: ${e.error}`;
      if (e.error === 'not-allowed') this.micPermission = 'denied';
    };
    rec.onend = () => {
      this.listening = false; this.#rec = null;
      this.#closeMic();
      const text = this.#final.trim();
      this.interim = '';
      this.emit('change');
      if (text) { this.emit('final', text); session.send(text, { source: 'voice' }); }
      else if (this.conversationMode && !this.error) this.conversationMode = false;
    };
    this.#rec = rec;
    this.listening = true;
    rec.start();
    this.emit('change');
  }

  stop() { this.#rec?.stop(); }
  cancel() { this.conversationMode = false; this.#final = ''; this.#rec?.abort(); this.stopSpeaking(); }
  toggle() { return this.listening ? this.stop() : this.start(); }

  speak(markdown) {
    if (!this.support.synthesis) return;
    const text = speakable(markdown);
    if (!text) return;
    speechSynthesis.cancel();
    const s = this.settings();
    // Chrome cuts long utterances; speak sentence chunks.
    const chunks = text.match(/[^.!?]+[.!?]*\s*/g)?.reduce((acc, part) => {
      if (acc.length && (acc[acc.length - 1] + part).length < 220) acc[acc.length - 1] += part; else acc.push(part);
      return acc;
    }, []) || [text];
    const voice = this.voices().find(v => v.voiceURI === s.voiceURI);
    chunks.forEach((c, i) => {
      const u = new SpeechSynthesisUtterance(c);
      if (voice) u.voice = voice;
      u.rate = s.rate || 1; u.pitch = s.pitch || 1; u.lang = voice?.lang || s.lang || 'en-US';
      u.onstart = () => { this.speaking = true; this.#pulse = 1; this.emit('change'); };
      u.onboundary = () => { this.#pulse = 1; };
      u.onerror = ev => { if (ev.error !== 'interrupted' && ev.error !== 'canceled') this.error = `Speech error: ${ev.error}`; };
      if (i === chunks.length - 1) u.onend = () => {
        this.speaking = false; this.emit('change');
        if (this.conversationMode) setTimeout(() => this.start().catch(() => {}), 350);
      };
      speechSynthesis.speak(u);
    });
  }
  stopSpeaking() {
    if (this.support.synthesis && (speechSynthesis.speaking || speechSynthesis.pending)) speechSynthesis.cancel();
    if (this.speaking) { this.speaking = false; this.emit('change'); }
  }

  #tick() {
    let target = 0;
    if (this.#analyser) {
      this.#analyser.getByteFrequencyData(this.spectrum);
      let sum = 0;
      for (let i = 2; i < 40; i++) sum += this.spectrum[i];
      target = Math.min(1, (sum / 38 / 255) * 2.2);
    } else if (this.speaking) {
      this.#pulse *= 0.92;
      target = 0.25 + this.#pulse * 0.6;
      const t = performance.now() / 1000;
      for (let i = 0; i < this.spectrum.length; i++) {
        this.spectrum[i] = Math.max(0, 255 * target * (0.55 + 0.45 * Math.sin(t * 9 + i * 0.7)) * (1 - i / this.spectrum.length));
      }
    } else {
      this.spectrum.fill(0);
    }
    this.level += (target - this.level) * 0.25;
    requestAnimationFrame(() => this.#tick());
  }
}

export const voice = new Voice();
