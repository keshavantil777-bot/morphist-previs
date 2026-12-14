// FrameZero Studio — the graph above the timeline: how fast the camera travels and turns, with the limits of the rig as red
// lines, and handles to change how a move speeds up and brakes. It shares the time axis of the timeline below it.
import { evaluateCameraAt, peakMotion, movesOf, limitsFor, rigAt, subjectDistance, isHero, clamp, trackedIdAt } from './camera_engine.js';
import { RAMPED, resolveProfile } from './profiles.js';
import { activeCuts } from './presets.js';
import { objectSpeedAt } from './object_engine.js';

const C = { speed: '#5aa2ff', turn: '#ffb15a', limit: '#ff5d5d', grid: '#1c212c', text: '#aab3c7', knob: '#ffffff', curve: '#7ee2b8' };
const CHANNELS = { speed: 'Camera speed and turning', progress: 'Progress of the move', distance: 'Distance to the person', lens: 'Zoom (lens)', focus: 'Focus distance', height: 'Camera height', object: 'Speed of the selected thing' };
const UNIT = { distance: 'm', lens: 'mm', focus: 'm', height: 'm', object: 'm/s' };
const r3 = (v) => +v.toFixed(3);
const nice = (v) => { const p = 10 ** Math.floor(Math.log10(Math.max(v, 1e-3))); return [1, 2, 2.5, 5, 10].map(k => k * p).find(x => x >= v) || v; };

export class CurvePanel {
  constructor(wrap, host) {
    this.wrap = wrap; this.canvas = wrap.querySelector('canvas'); this.ctx = this.canvas.getContext('2d'); this.host = host; this.channel = 'speed'; this.cache = {}; this.hits = []; this.drag = null; this.sig = '';
    const sel = this.select = wrap.querySelector('select'); for (const [k, n] of Object.entries(CHANNELS)) sel.append(new Option(n, k));
    sel.addEventListener('change', () => { this.channel = sel.value; this.sig = ''; sel.blur(); host.wake(); });
    this.canvas.addEventListener('pointerdown', (e) => this.down(e)); window.addEventListener('pointermove', (e) => this.move(e)); window.addEventListener('pointerup', () => this.up());
    this.canvas.addEventListener('dblclick', (e) => this.dbl(e));
    this.canvas.addEventListener('contextmenu', (e) => { e.preventDefault(); const h = this.hit(e); if (h?.type === 'point' && h.i > 0 && h.i < h.n - 1) { const k = this.activeMove()?.key; if (k?.move?.profile?.curve) { k.move.profile.curve.splice(h.i, 1); host.commit('Removed a point of the speed curve'); } } });
  }
  get isOpen() { return !this.wrap.hidden; }
  open(on = true, channel = null) { if (channel) { this.channel = channel; this.select.value = channel; } this.wrap.hidden = !on; document.querySelector('.timeline-dock').style.setProperty('--graph', on ? '160px' : '0px'); this.sig = ''; this.host.onToggle?.(on); }

  /** The move under the red line, or the picked one, or the only one. */
  activeMove() { const l = movesOf(this.host.project()), t = this.host.currentT(), s = this.host.selectedMove(); return l.find(m => s != null && Math.abs(m.key.t - s) < 1e-3) || l.find(m => t >= m.key.t - 0.02 && t <= m.end.t + 0.02) || (l.length === 1 ? l[0] : null); }

  data() {
    const p = this.host.project(), v = `${this.host.version()}|${this.channel}|${this.host.selectedObject()}`;
    if (this.cache.v === v) return this.cache;
    const out = { v, t: [], a: [], b: [] }, cuts = [0, ...activeCuts(p), p.duration], put = (t, a, b) => { out.t.push(t); out.a.push(a); out.b.push(b); };
    if (this.channel === 'speed') for (let i = 0; i < cuts.length - 1; i++) { if (i) put(cuts[i], null, null); peakMotion(p, cuts[i], cuts[i + 1], (t, s, r, spin) => put(t, s, Math.max(r, spin))); }
    else if (this.channel !== 'progress') {
      const hero = p.objects.find(o => o.id === trackedIdAt(p, 0)) || p.objects.find(isHero), obj = p.objects.find(o => o.id === this.host.selectedObject()), n = Math.min(400, Math.max(60, Math.round(p.duration * 24)));
      for (let i = 0; i <= n; i++) {
        const t = p.duration * i / n, st = evaluateCameraAt(p, t, false);
        put(t, this.channel === 'lens' ? st.lens : this.channel === 'focus' ? st.focusDist : this.channel === 'height' ? st.pos[1] : this.channel === 'object' ? (obj ? objectSpeedAt(p, obj, t) : 0) : hero ? subjectDistance(p, hero, st) : 0, null);
      }
    }
    return (this.cache = out);
  }
  /** Rig limits over time: [{ t0, t1, speed, deg }] (they can differ per shot and per move). */
  limits() {
    const p = this.host.project(), cuts = [0, ...activeCuts(p), p.duration], out = [];
    for (let i = 0; i < cuts.length - 1; i++) { const l = limitsFor(p, rigAt(p, cuts[i] + 0.01).rigDef); out.push({ t0: cuts[i], t1: cuts[i + 1], speed: l.maxSpeed, deg: l.maxDegPerS }); }
    return out.flatMap(s => { const ms = movesOf(p).filter(m => m.key.t >= s.t0 - 0.01 && m.end.t <= s.t1 + 0.01 && (m.compiled.profile.maxDegPerS || m.compiled.profile.maxSpeed)), segs = []; let t = s.t0; for (const m of ms) { if (m.key.t > t + 0.01) segs.push({ ...s, t0: t, t1: m.key.t }); segs.push({ t0: m.key.t, t1: m.end.t, speed: Math.min(s.speed, m.compiled.profile.maxSpeed || Infinity), deg: Math.min(s.deg, m.compiled.profile.maxDegPerS || Infinity) }); t = m.end.t; } if (t < s.t1 - 0.01) segs.push({ ...s, t0: t }); return segs; });
  }

  draw() {
    if (!this.isOpen) return;
    const tl = this.host.timeline, dpr = Math.min(2, window.devicePixelRatio || 1), W = this.canvas.clientWidth, H = this.canvas.clientHeight, sig = [this.host.version(), this.host.currentT().toFixed(3), tl.viewStart, tl.pps(), W, H, this.channel, this.host.selectedMove(), this.host.selectedObject(), this.drag?.x, this.over].join('|');
    if (sig === this.sig) return; this.sig = sig;
    if (this.canvas.width !== Math.round(W * dpr) || this.canvas.height !== Math.round(H * dpr)) { this.canvas.width = Math.round(W * dpr); this.canvas.height = Math.round(H * dpr); }
    const ctx = this.ctx, p = this.host.project(), L = tl.tToX(tl.viewStart), top = 26, bot = H - 8, X = (t) => tl.tToX(t), d = this.data(), m = this.activeMove(); this.hits = [];
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.fillStyle = '#0b0d12'; ctx.fillRect(0, 0, W, H); ctx.font = '11px Segoe UI, sans-serif'; ctx.textBaseline = 'middle';
    const line = (ts, vs, Y, col, w = 2) => { ctx.strokeStyle = col; ctx.lineWidth = w; ctx.beginPath(); let up = true; vs.forEach((v, i) => { if (v === null) { up = true; return; } const x = X(ts[i]), y = Y(v); if (up) ctx.moveTo(x, y); else ctx.lineTo(x, y); up = false; }); ctx.stroke(); };
    const scale = (max, col, right, unit) => { const step = nice(max / 4), Y = (v) => bot - clamp(v / max, 0, 1.04) * (bot - top); for (let v = 0; v <= max + 1e-6; v += step) { if (!right) { ctx.fillStyle = C.grid; ctx.fillRect(L, Math.round(Y(v)), W - L, 1); } ctx.fillStyle = col; ctx.textAlign = right ? 'right' : 'right'; ctx.fillText(`${+v.toFixed(2)}${v + step > max + 1e-6 ? ` ${unit}` : ''}`, right ? W - 6 : L - 6, clamp(Y(v), top, bot - 4)); } ctx.textAlign = 'left'; return Y; };
    ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.clip();
    if (m) { ctx.fillStyle = 'rgba(90,162,255,0.07)'; ctx.fillRect(X(m.key.t), top - 4, X(m.end.t) - X(m.key.t), bot - top + 8); }
    for (const c of activeCuts(p)) { ctx.fillStyle = 'rgba(224,82,82,0.5)'; ctx.fillRect(Math.round(X(c)), top - 4, 1, bot - top + 8); }
    if (this.channel === 'speed') {
      const lim = this.limits(), seen = (x) => x !== null, ms = Math.max(...d.a.filter(seen), 0.1), md = Math.max(...d.b.filter(seen), 5), ls = Math.max(...lim.map(l => l.speed)), ld = Math.max(...lim.map(l => l.deg));
      const Ys = scale(nice(Math.max(ms, ls < ms * 4 ? ls : 0) * 1.06), C.speed, false, 'm/s'), Yd = scale(nice(Math.max(md, ld < md * 4 ? ld : 0) * 1.06), C.turn, true, '°/s');
      ctx.setLineDash([6, 4]);
      for (const l of lim) { if (ls < ms * 4) { ctx.strokeStyle = C.limit; ctx.lineWidth = 1.3; ctx.beginPath(); ctx.moveTo(X(l.t0), Ys(l.speed)); ctx.lineTo(X(l.t1), Ys(l.speed)); ctx.stroke(); tag(ctx, X(l.t0) + 6, Ys(l.speed) - 7, `limit ${l.speed} m/s`, C.speed); } if (ld < md * 4) { ctx.strokeStyle = '#ff8a5d'; ctx.lineWidth = 1.3; ctx.beginPath(); ctx.moveTo(X(l.t0), Yd(l.deg)); ctx.lineTo(X(l.t1), Yd(l.deg)); ctx.stroke(); tag(ctx, X(l.t1) - 92, Yd(l.deg) - 7, `limit ${l.deg}°/s`, C.turn); } }
      ctx.setLineDash([]); line(d.t, d.b, Yd, C.turn, 1.8); line(d.t, d.a, Ys, C.speed, 2.4);
      const over = d.t.map((t, i) => { const l = lim.find(q => t >= q.t0 && t <= q.t1) || lim[0]; return d.a[i] > l.speed * 1.005 ? i : null; }).filter(seen); ctx.fillStyle = C.limit; for (const i of over) { ctx.beginPath(); ctx.arc(X(d.t[i]), Ys(d.a[i]), 2.2, 0, 7); ctx.fill(); }
      if (m) this.knobs(ctx, m, X, top, bot);
      if (!m) { ctx.fillStyle = C.text; ctx.fillText(movesOf(p).length ? 'Click a move in the timeline to change how it speeds up and brakes.' : 'This shot has no named move yet. Pick a camera point below and press “Make one move”.', L + 240, 13); }
    } else if (this.channel === 'progress') {
      const Y = scale(100, C.curve, false, '%');
      if (m) {
        const N = 120, T = m.end.t - m.key.t, ts = Array.from({ length: N + 1 }, (_, i) => m.key.t + T * i / N); line(ts, ts.map(t => m.compiled.progress(t - m.key.t) * 100), Y, C.curve, 2.2);
        const pts = this.points(m); pts.forEach((q, i) => { const x = X(m.key.t + q[0] * T), y = Y(q[1] * 100); ctx.fillStyle = C.knob; ctx.strokeStyle = C.curve; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, 5.5, 0, 7); ctx.fill(); ctx.stroke(); this.hits.push({ type: 'point', i, n: pts.length, x, y, r: 11 }); });
        ctx.fillStyle = C.text; ctx.fillText('Drag the points: steep = fast, flat = slow. Double-click adds a point, right-click removes one.', L + 240, 13);
      } else { ctx.fillStyle = C.text; ctx.fillText('Put the red line inside a camera move to shape its speed.', L + 240, 13); }
    } else {
      const lo0 = Math.min(...d.a), hi0 = Math.max(...d.a), room = Math.max((hi0 - lo0) * 0.15, hi0 * 0.02, 0.05), lo = Math.max(0, lo0 - room), hi = hi0 + room, Y = (v) => bot - (v - lo) / (hi - lo) * (bot - top); ctx.textAlign = 'right';
      for (let i = 0; i <= 4; i++) { const v = lo + (hi - lo) * i / 4; ctx.fillStyle = C.grid; ctx.fillRect(L, Math.round(Y(v)), W - L, 1); ctx.fillStyle = C.speed; ctx.fillText(`${v >= 20 ? Math.round(v) : v.toFixed(2)}${i === 4 ? ` ${UNIT[this.channel]}` : ''}`, L - 6, clamp(Y(v), top, bot - 4)); } ctx.textAlign = 'left';
      line(d.t, d.a, Y, C.speed, 2.2);
      if (this.channel !== 'object') for (const k of p.keyframes) { const i = d.t.findIndex(t => t >= k.t - 1e-6); if (i < 0) continue; ctx.fillStyle = k.through ? '#0b0d12' : C.knob; ctx.strokeStyle = C.speed; ctx.beginPath(); ctx.arc(X(k.t), Y(d.a[i]), 3.5, 0, 7); ctx.fill(); ctx.stroke(); }
      if (this.channel === 'object') { const o = p.objects.find(x => x.id === this.host.selectedObject()); ctx.fillStyle = C.text; ctx.fillText(o ? o.name : 'Click a thing in the scene first.', L + 240, 13); }
    }
    ctx.restore();
    const px = Math.round(X(this.host.currentT())) + 0.5; if (px >= L) { ctx.strokeStyle = '#ff4d4d'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(px, top - 6); ctx.lineTo(px, H); ctx.stroke(); this.value(ctx, px, d, top); }
  }
  value(ctx, px, d, top) {
    if (!d.t.length) return; const t = this.host.currentT(); let i = d.t.findIndex(x => x >= t); if (i < 0) i = d.t.length - 1; if (d.a[i] === null) i = Math.min(d.t.length - 1, i + 1);
    tag(ctx, px + 7, top + 4, this.channel === 'speed' ? `${d.a[i].toFixed(1)} m/s · ${Math.round(d.b[i])}°/s` : `${d.a[i].toFixed(this.channel === 'lens' ? 0 : 2)} ${UNIT[this.channel]}`, '#ffffff');
  }
  /** Where the two ramps end, as seconds after the start of the move. */
  ramps(m) {
    const T = m.end.t - m.key.t, r = resolveProfile(m.compiled.profile, T);
    if (RAMPED.includes(r.type)) return { T, run: r.run, accel: r.accel, brake: r.brake };
    const k = { smooth: [0.42, 0.42], linear: [0.02, 0.02], ease_in: [0.95, 0.04], ease_out: [0.04, 0.95] }[r.type] || [0.4, 0.4]; return { T, run: T, accel: k[0] * T, brake: k[1] * T };
  }
  knobs(ctx, m, X, top, bot) {
    const r = this.ramps(m), at = { accel: m.key.t + r.accel, brake: m.key.t + r.run - r.brake };
    for (const [type, label] of [['accel', 'speeds up until here'], ['brake', 'brakes from here']]) {
      const x = X(at[type]), y = type === 'accel' ? top + 22 : top + 42, on = this.drag?.type === type || this.over === type; ctx.strokeStyle = on ? '#ffffff' : 'rgba(255,255,255,0.45)'; ctx.lineWidth = 1; ctx.setLineDash([2, 3]); ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bot); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = on ? '#ffffff' : '#dfe7f7'; ctx.strokeStyle = C.speed; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(x, y, 6, 0, 7); ctx.fill(); ctx.stroke(); this.hits.push({ type, x, y, r: 12 });
      if (on) tag(ctx, x + 10, y, `${label} · ${(type === 'accel' ? r.accel : r.brake).toFixed(2)}s`, '#ffffff');
    }
  }
  points(m) { const c = m.compiled.profile.curve; if (Array.isArray(c?.[0])) return c; const T = m.end.t - m.key.t; return [0, 0.25, 0.5, 0.75, 1].map(u => [u, r3(clamp(m.compiled.progress(u * T), 0, 1))]); }

  local(e) { const r = this.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }
  hit(e) { const [x, y] = this.local(e); return this.hits.map(h => ({ ...h, d: Math.hypot(h.x - x, h.y - y) })).filter(h => h.d < h.r).sort((a, b) => a.d - b.d)[0] || null; }
  down(e) {
    if (e.button !== 0) return; const h = this.hit(e), m = this.activeMove(); this.canvas.setPointerCapture?.(e.pointerId);
    if (h && m) { this.drag = { ...h, keyT: m.key.t, pts: h.type === 'point' ? this.points(m).map(q => q.slice(0, 2)) : null, x: 0, moved: false }; this.host.selectMove(m.key.t); return; }
    this.drag = { type: 'scrub', x: 0 }; this.host.seek(clamp(this.host.timeline.xToT(this.local(e)[0]), 0, this.host.project().duration));
  }
  move(e) {
    const d = this.drag; if (!d) { if (e.target === this.canvas) { const h = this.hit(e); this.over = h?.type; this.canvas.style.cursor = h ? (h.type === 'point' ? 'move' : 'ew-resize') : 'default'; } return; }
    const [x, y] = this.local(e), t = this.host.timeline.xToT(x), p = this.host.project(); d.x = x;
    if (d.type === 'scrub') { this.host.seek(clamp(t, 0, p.duration)); return; }
    const m = movesOf(p).find(q => Math.abs(q.key.t - d.keyT) < 1e-3), k = m && p.keyframes.find(q => q.t === m.key.t); if (!k) return; d.moved = true;
    k.move ||= { type: 'path', aimMode: 'points', profile: { ...m.compiled.profile } };
    if (d.type === 'point') {
      const T = m.end.t - m.key.t, H = this.canvas.clientHeight, v = clamp((H - 8 - y) / (H - 8 - 26), 0, 1), q = d.pts; if (d.i > 0 && d.i < q.length - 1) q[d.i] = [r3(clamp((t - m.key.t) / T, q[d.i - 1][0] + 0.02, q[d.i + 1][0] - 0.02)), r3(clamp(v, q[d.i - 1][1], q[d.i + 1][1]))];
      const { maxDegPerS, maxSpeed } = k.move.profile || {}; k.move.profile = { type: 'custom', curve: q.map(a => [...a]), ...(maxDegPerS ? { maxDegPerS } : {}), ...(maxSpeed ? { maxSpeed } : {}) };
    } else {
      const r = this.ramps(m), pr = k.move.profile ||= {}; if (!RAMPED.includes(pr.type)) { pr.type = 's_curve'; delete pr.curve; } const other = d.type === 'accel' ? r.brake : r.accel, v = clamp(d.type === 'accel' ? t - m.key.t : m.key.t + r.run - t, 0.02, r.run * 0.98 - Math.min(other, r.run * 0.9));
      pr.accel = r3(d.type === 'accel' ? v : r.accel); pr.brake = r3(d.type === 'brake' ? v : r.brake);
    }
    this.host.live(d.type === 'brake' ? 'Changed the braking' : d.type === 'accel' ? 'Changed the start' : 'Changed the speed curve');
  }
  up() { const d = this.drag; this.drag = null; this.sig = ''; if (d?.moved) this.host.commit(d.type === 'brake' ? 'Changed the braking' : d.type === 'accel' ? 'Changed the start' : 'Changed the speed curve'); }
  dbl(e) {
    if (this.channel !== 'progress') return; const m = this.activeMove(), k = m && this.host.project().keyframes.find(q => q.t === m.key.t); if (!k || this.hit(e)) return;
    const T = m.end.t - m.key.t, u = (this.host.timeline.xToT(this.local(e)[0]) - m.key.t) / T; if (u <= 0.02 || u >= 0.98) return; const q = [...this.points(m).map(a => a.slice(0, 2)), [r3(u), r3(clamp(m.compiled.progress(u * T), 0, 1))]].sort((a, b) => a[0] - b[0]);
    if (q.some((a, i) => i && a[0] - q[i - 1][0] < 0.02)) return; k.move ||= { type: 'path', aimMode: 'points', profile: {} }; k.move.profile = { ...k.move.profile, type: 'custom', curve: q }; for (const f of ['accel', 'brake', 'overshoot', 'settle']) delete k.move.profile[f]; this.host.commit('Added a point to the speed curve');
  }
  /** For tests and Claude: the drawn numbers. */
  read() { const d = this.data(), l = this.limits(), m = this.activeMove(), q = m && l.find(x => Math.abs(x.t0 - m.key.t) < 0.02) || l[0]; return { t: d.t, speed: d.a.filter(v => v !== null), deg: d.b.filter(v => v !== null), limits: { speed: q.speed, deg: q.deg } }; }
  handle(type) { this.sig = ''; this.draw(); const h = this.hits.find(x => x.type === type), r = this.canvas.getBoundingClientRect(); return h ? { x: r.left + h.x, y: r.top + h.y } : null; }
}
function tag(ctx, x, y, text, col) { const w = ctx.measureText(text).width; ctx.fillStyle = 'rgba(11,13,18,0.86)'; ctx.fillRect(x - 3, y - 8, w + 6, 16); ctx.fillStyle = col; ctx.fillText(text, x, y + 0.5); }
