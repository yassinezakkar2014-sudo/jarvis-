// Holographic AI core rendered on a canvas. Reacts to voice.level / voice.spectrum and the assistant mode.
import { voice } from './voice.js';

const PALETTE = {
  idle:      { a: [34, 211, 238], b: [59, 130, 246] },
  listening: { a: [45, 255, 220], b: [34, 211, 238] },
  thinking:  { a: [129, 140, 248], b: [59, 130, 246] },
  speaking:  { a: [125, 233, 255], b: [56, 189, 248] },
};
const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
const rgba = (c, a) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
const mix = (x, y, t) => x.map((v, i) => v + (y[i] - v) * t);

export class Core {
  constructor(canvas) {
    this.c = canvas; this.x = canvas.getContext('2d');
    this.t = 0; this.speed = 1; this.col = { a: [...PALETTE.idle.a], b: [...PALETTE.idle.b] };
    this.particles = Array.from({ length: 70 }, () => ({ r: 0.55 + Math.random() * 0.45, a: Math.random() * Math.PI * 2, s: (Math.random() - 0.5) * 0.004, z: Math.random() }));
    this.visible = true; this.running = true;
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(canvas);
    this.io = new IntersectionObserver(([e]) => { this.visible = e.isIntersecting; }); this.io.observe(canvas);
    this.resize();
    this.loop = this.loop.bind(this);
    requestAnimationFrame(this.loop);
  }
  destroy() { this.running = false; this.ro.disconnect(); this.io.disconnect(); }
  resize() {
    const r = this.c.getBoundingClientRect(), d = Math.min(devicePixelRatio || 1, 2);
    this.w = r.width; this.h = r.height;
    this.c.width = Math.max(1, r.width * d); this.c.height = Math.max(1, r.height * d);
    this.x.setTransform(d, 0, 0, d, 0, 0);
  }
  loop() {
    if (!this.running) return;
    requestAnimationFrame(this.loop);
    if (!this.visible || document.hidden || !this.w) return;
    const mode = voice.mode();
    const target = { idle: 1, listening: 1.4, thinking: 3.2, speaking: 1.8 }[mode];
    this.speed += (target - this.speed) * 0.04;
    const p = PALETTE[mode];
    this.col.a = mix(this.col.a, p.a, 0.06); this.col.b = mix(this.col.b, p.b, 0.06);
    this.t += 0.008 * this.speed * (reduced ? 0.3 : 1);
    this.draw(mode, voice.level);
  }
  draw(mode, level) {
    const { x, w, h, t } = this; const { a, b } = this.col;
    const cx = w / 2, cy = h / 2, R = Math.min(w, h) * 0.46;
    x.clearRect(0, 0, w, h);

    // ambient glow
    const g = x.createRadialGradient(cx, cy, 0, cx, cy, R * 1.15);
    g.addColorStop(0, rgba(a, 0.18 + level * 0.25)); g.addColorStop(0.45, rgba(b, 0.07)); g.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = g; x.fillRect(0, 0, w, h);

    x.save(); x.translate(cx, cy);
    x.globalCompositeOperation = 'lighter';

    // outer tick ring
    x.save(); x.rotate(t * 0.15);
    for (let i = 0; i < 120; i++) {
      const ang = (i / 120) * Math.PI * 2, long = i % 10 === 0;
      x.strokeStyle = rgba(a, long ? 0.55 : 0.18); x.lineWidth = long ? 1.6 : 1;
      x.beginPath(); x.moveTo(Math.cos(ang) * R, Math.sin(ang) * R);
      x.lineTo(Math.cos(ang) * (R - (long ? 10 : 5)), Math.sin(ang) * (R - (long ? 10 : 5))); x.stroke();
    }
    x.restore();

    // segmented energy rings
    const rings = [
      { r: 0.88, w: 2, segs: 3, gap: 0.5, sp: -0.4, al: 0.7 },
      { r: 0.80, w: 6, segs: 6, gap: 0.35, sp: 0.6, al: 0.25 },
      { r: 0.74, w: 1.2, segs: 1, gap: 0, sp: 0, al: 0.35 },
      { r: 0.68, w: 3, segs: 4, gap: 0.7, sp: -1.1, al: 0.6 },
      { r: 0.60, w: 1, segs: 24, gap: 0.5, sp: 0.3, al: 0.45 },
    ];
    for (const ring of rings) {
      const rr = R * ring.r * (1 + level * 0.03);
      x.strokeStyle = rgba(ring.r > 0.7 ? a : b, ring.al + level * 0.25); x.lineWidth = ring.w;
      x.shadowColor = rgba(a, 0.8); x.shadowBlur = ring.w > 2 ? 12 : 4;
      const seg = (Math.PI * 2) / ring.segs;
      for (let i = 0; i < ring.segs; i++) {
        const s = i * seg + t * ring.sp;
        x.beginPath(); x.arc(0, 0, rr, s, s + seg * (1 - ring.gap)); x.stroke();
      }
    }
    x.shadowBlur = 0;

    // circular spectrum waveform
    const bins = voice.spectrum, n = 72, base = R * 0.47;
    x.lineWidth = 2.2; x.lineCap = 'round';
    for (let i = 0; i < n; i++) {
      const mirrored = i < n / 2 ? i : n - i;
      const v = bins[Math.min(bins.length - 1, 2 + mirrored)] / 255;
      const idleWave = mode === 'idle' ? 0.05 + 0.04 * Math.sin(t * 4 + i * 0.5) : mode === 'thinking' ? 0.08 + 0.08 * Math.sin(t * 6 + i * 0.9) : 0.03;
      const len = R * 0.2 * Math.max(idleWave, v);
      const ang = (i / n) * Math.PI * 2 - Math.PI / 2;
      x.strokeStyle = rgba(mix(b, a, Math.min(1, v * 1.5)), 0.45 + v * 0.55);
      x.beginPath(); x.moveTo(Math.cos(ang) * base, Math.sin(ang) * base);
      x.lineTo(Math.cos(ang) * (base + len), Math.sin(ang) * (base + len)); x.stroke();
    }

    // thinking orbit arcs
    if (mode === 'thinking') {
      for (let k = 0; k < 3; k++) {
        x.strokeStyle = rgba(a, 0.8); x.lineWidth = 2; x.shadowColor = rgba(a, 1); x.shadowBlur = 10;
        const s = t * (2 + k) + k * 2;
        x.beginPath(); x.arc(0, 0, R * (0.52 + k * 0.05), s, s + 0.6); x.stroke();
      }
      x.shadowBlur = 0;
    }

    // particles
    for (const p of this.particles) {
      p.a += p.s * this.speed * (reduced ? 0.3 : 1);
      const pr = R * p.r * (1 + Math.sin(t * 2 + p.z * 6) * 0.02);
      x.fillStyle = rgba(a, 0.25 + p.z * 0.5);
      x.beginPath(); x.arc(Math.cos(p.a) * pr, Math.sin(p.a) * pr, 0.6 + p.z * 1.2, 0, Math.PI * 2); x.fill();
    }

    // inner core
    const cr = R * (0.36 + level * 0.06 + Math.sin(t * 3) * 0.006);
    const cg = x.createRadialGradient(0, 0, 0, 0, 0, cr);
    cg.addColorStop(0, rgba([230, 252, 255], 0.55 + level * 0.3)); cg.addColorStop(0.25, rgba(a, 0.35 + level * 0.3));
    cg.addColorStop(0.75, rgba(b, 0.12)); cg.addColorStop(1, 'rgba(0,0,0,0)');
    x.fillStyle = cg; x.beginPath(); x.arc(0, 0, cr, 0, Math.PI * 2); x.fill();
    x.strokeStyle = rgba(a, 0.8); x.lineWidth = 1.5; x.shadowColor = rgba(a, 1); x.shadowBlur = 18;
    x.beginPath(); x.arc(0, 0, R * 0.4, 0, Math.PI * 2); x.stroke();
    x.shadowBlur = 0;

    // hex grid hint inside core
    x.strokeStyle = rgba(a, 0.08); x.lineWidth = 1;
    for (let i = -3; i <= 3; i++) { x.beginPath(); x.moveTo(-R * 0.38, i * R * 0.1); x.lineTo(R * 0.38, i * R * 0.1); x.stroke(); }
    x.restore();
  }
}
