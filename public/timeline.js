// FrameZero Studio — Pro multi-track NLE timeline (single <canvas>, zero DOM churn, 60 fps drags).
//
// Tracks: SHOTS (cuts) · CAMERA KEYS · LENS / FOCUS (sparklines) · RIG / SHAKE · 3-CLOCK SPEED ·
//         SUBJECTS / VFX · BEATS / NOTES
// Zoom: Ctrl+wheel (or slider) around cursor · Pan: wheel / Shift+wheel / middle-drag · Snap to frames,
// cuts, keys and edges (toggle). Every mutation goes through host.commit(label) → undo + live sync.
import { RIGS, activeCuts } from './presets.js';
import { evaluateClocks } from './clocks.js';
import { hasObjectKeys, isAnimated, evaluateObject, playbackAtStory, upsertObjectKey, startObjectKeys } from './object_engine.js';

const LABEL_W = 124;
const RULER_H = 22;
const SCROLL_H = 9;
const TRACKS = [
  { id: 'shots',    label: 'Shots',          h: 28 },
  { id: 'keys',     label: 'Camera points',  h: 28 },
  { id: 'optics',   label: 'Lens and focus', h: 46, pro: true },
  { id: 'rig',      label: 'Camera style',   h: 22, pro: true },
  { id: 'speed',    label: 'Speed',          h: 40 },
  { id: 'subjects', label: 'People, effects', h: 34 },
  { id: 'notes',    label: 'Notes',          h: 28 },
];
const OBJ_ROW_H = 20, OBJ_ROWS_MAX = 4;   // one row per object that has movement points
export const TIMELINE_HEIGHT = RULER_H + TRACKS.reduce((s, t) => s + t.h, 0) + SCROLL_H + 1;

const RIG_COLORS = {
  gimbal: '#4f7cc9', steadicam: '#5aa0a8', handheld: '#c9844f', tripod: '#7b8394', dolly: '#6a9d6a',
  crane: '#9a7ac9', robo_arm: '#d05a7a', fpv_drone: '#d0b04a', car_mount: '#8a6f52', probe_macro: '#4fb3c9',
};
const EASING_LABELS = { catmull: 'Catmull-Rom (smooth)', ease: 'Ease In-Out', robo_snap: 'Robotic Arm Snap', linear: 'Linear', hold: 'Hold / Freeze' };
const OBJ_EASING_LABELS = { ease: 'Soft start and stop', linear: 'Steady speed', catmull: 'Flowing through the points', slam: 'Speeds up and slams', bounce: 'Falls and bounces', robo_snap: 'Very fast snap', hold: 'Stay, then jump' };
const WARP_PRESETS = [
  { name: 'Bullet Time', storyScale: 0.08, camScale: 1.0, len: 2.5 },
  { name: 'Hang Time', storyScale: 0.15, camScale: 0.6, len: 1.5 },
  { name: 'Slow-Mo 0.25x', storyScale: 0.25, camScale: 0.35, len: 2.0 },
  { name: 'Speed Burst', storyScale: 2.0, camScale: 1.6, len: 1.0 },
  { name: 'Hold Camera', storyScale: 1.0, camScale: 0.0, len: 2.0 },
];

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const r3 = (v) => +v.toFixed(3);

export function dialogueStats(text, t0, t1) {
  const quoted = (String(text || '').match(/["“]([^"”]+)["”]/g) || []).join(' ').replace(/["“”]/g, ' ');
  const words = quoted.split(/\s+/).filter(Boolean).length;
  const win = Math.max(0.1, t1 - t0);
  return { words, wps: words / win, needed: words / 2.5 };
}

export class Timeline {
  constructor(canvas, host) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.host = host;
    this.pxPerSec = 0;        // 0 = fit
    this.viewStart = 0;
    this.snap = true;
    this.simple = false;      // Simple interface: hide the tracks marked `pro`
    this.selKeys = new Set(); // keyframe object refs
    this.selShot = -1;
    this.selObjKey = null;    // { id, t }: one movement point of an object
    this.objRowsH = 0;
    this.hits = [];
    this.drag = null;
    this.hover = null;
    this.dirty = true;
    this.curveCache = { version: -1 };
    this.clipboard = null;
    this.lastDrawSig = '';
    this._bind();
  }

  // ---------------------------------------------------------------- geometry
  get project() { return this.host.project(); }
  laneW() { return Math.max(50, this.canvas.clientWidth - LABEL_W); }
  fitPx() { return this.laneW() / Math.max(0.5, this.project.duration); }
  pps() { return Math.max(this.fitPx(), this.pxPerSec || 0); }
  maxStart() { return Math.max(0, this.project.duration - this.laneW() / this.pps()); }
  tToX(t) { return LABEL_W + (t - this.viewStart) * this.pps(); }
  xToT(x) { return this.viewStart + (x - LABEL_W) / this.pps(); }
  tracks() {
    const list = this.simple ? TRACKS.filter(t => !t.pro) : TRACKS.slice(), rows = this.objRows().length;
    if (rows) list.splice(list.findIndex(t => t.id === 'subjects') + 1, 0, { id: 'objects', h: rows * OBJ_ROW_H });
    return list;
  }
  /** Objects with movement points, at most OBJ_ROWS_MAX; the selected one is always among them. */
  objRows() {
    const all = (this.project.objects || []).filter(hasObjectKeys), shown = all.slice(0, OBJ_ROWS_MAX), sel = all.find(o => o.id === this.host.selectedObject?.());
    if (sel && !shown.includes(sel)) shown[OBJ_ROWS_MAX - 1] = sel;
    return shown;
  }
  objRowAt(y) { const tr = this.trackY('objects'); return this.objRows()[Math.floor((y - tr.y) / OBJ_ROW_H)]; }
  storyAt(t) { return evaluateClocks(this.project, t).storyT; }
  trackY(id) {
    let y = RULER_H;
    for (const t of this.tracks()) { if (t.id === id) return { y, h: t.h }; y += t.h; }
    return { y: 0, h: 0 };
  }
  trackAt(y) {
    if (y < RULER_H) return 'ruler';
    let yy = RULER_H;
    for (const t of this.tracks()) { if (y >= yy && y < yy + t.h) return t.id; yy += t.h; }
    return y >= yy ? 'scroll' : null;
  }
  fps() { return this.project.fps || 24; }

  setZoom(pxPerSec, anchorT = null) {
    const dur = this.project.duration;
    const anchor = anchorT ?? (this.viewStart + this.laneW() / this.pps() / 2);
    const ax = this.tToX(anchor);
    this.pxPerSec = clamp(pxPerSec, this.fitPx(), 600);
    if (this.pxPerSec <= this.fitPx() + 0.01) this.pxPerSec = 0;
    this.viewStart = clamp(anchor - (ax - LABEL_W) / this.pps(), 0, this.maxStart());
    if (this.viewStart > dur) this.viewStart = 0;
    this.dirty = true;
    this.host.onZoom?.(this.zoomLevel());
  }
  zoomLevel() { return this.pps() / this.fitPx(); }
  fit() { this.pxPerSec = 0; this.viewStart = 0; this.dirty = true; this.host.onZoom?.(1); }
  ensureVisible(t) {
    if (!this.pxPerSec) return;
    const span = this.laneW() / this.pps();
    if (t < this.viewStart || t > this.viewStart + span) {
      this.viewStart = clamp(t - span * 0.25, 0, this.maxStart());
      this.dirty = true;
    }
  }

  snapT(t, excludeRef = null) {
    const fps = this.fps();
    if (!this.snap) return r3(t);
    const p = this.project;
    const cands = [0, p.duration, this.host.currentT(), ...(p.cuts || [])];
    for (const k of p.keyframes) if (k !== excludeRef && !this.selKeys.has(k)) cands.push(k.t);
    for (const w of p.timeWarps || []) if (w !== excludeRef) cands.push(w.t0, w.t1);
    for (const n of p.notes || []) if (n !== excludeRef) cands.push(n.t0, n.t1);
    for (const m of p.markers || []) if (m !== excludeRef) cands.push(m.t);
    for (const o of this.objRows()) for (const k of o.keyframes) if (k !== excludeRef) cands.push(playbackAtStory(p, k.t));
    const tolT = 7 / this.pps();
    let best = null, bestD = tolT;
    for (const c of cands) { const d = Math.abs(c - t); if (d < bestD) { best = c; bestD = d; } }
    if (best != null) return r3(best);
    return r3(Math.round(t * fps) / fps);
  }

  // ---------------------------------------------------------------- curves
  curves() {
    const v = this.host.version();
    if (this.curveCache.version === v && this.curveCache.w === this.laneW()) return this.curveCache;
    const p = this.project;
    const n = Math.min(220, Math.max(60, Math.round(p.duration * 10)));
    const lens = [], ap = [], focus = [], story = [], cam = [];
    for (let i = 0; i <= n; i++) {
      const t = (i / n) * p.duration;
      const st = this.host.evalCam(t);
      lens.push([t, st.lens]); ap.push([t, st.aperture]); focus.push([t, st.focusDist]);
      story.push([t, st.clocks.storyScale]); cam.push([t, st.clocks.camScale]);
    }
    const maxFocus = Math.max(4, ...focus.map(f => f[1]));
    this.curveCache = { version: v, w: this.laneW(), lens, ap, focus, story, cam, maxFocus };
    return this.curveCache;
  }

  // ---------------------------------------------------------------- draw
  resize() {
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(200, this.canvas.clientWidth), h = Math.max(80, this.canvas.clientHeight);
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
      this.dirty = true;
    }
    this.dpr = dpr;
  }

  draw(force = false) {
    const rowsH = this.objRows().length * OBJ_ROW_H;
    if (rowsH !== this.objRowsH) { this.objRowsH = rowsH; this.canvas.closest('.timeline-dock')?.style.setProperty('--obj-rows', `${rowsH}px`); }
    this.resize();
    const sig = `${this.host.version()}|${this.host.currentT().toFixed(4)}|${this.viewStart}|${this.pxPerSec}|${this.selKeys.size}|${this.host.selectedKey?.()}|${this.host.selectedObject?.()}|${this.selObjKey?.id}${this.selObjKey?.t}|${this.hover?.type}|${this.hover?.idx}|${this.drag ? 1 : 0}|${this.canvas.width}`;
    if (!force && !this.dirty && sig === this.lastDrawSig) return;
    this.lastDrawSig = sig;
    this.dirty = false;

    const ctx = this.ctx, p = this.project, dpr = this.dpr;
    const W = this.canvas.width / dpr, H = this.canvas.height / dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0b0d12';
    ctx.fillRect(0, 0, W, H);
    this.hits = [];
    if (this.viewStart > this.maxStart()) this.viewStart = this.maxStart();

    // Track backgrounds
    let y = RULER_H;
    this.tracks().forEach((tr, i) => {
      ctx.fillStyle = i % 2 ? '#0d0f15' : '#0f1118';
      ctx.fillRect(LABEL_W, y, W - LABEL_W, tr.h);
      ctx.fillStyle = 'rgba(255,255,255,0.045)';
      ctx.fillRect(LABEL_W, y + tr.h - 1, W - LABEL_W, 1);
      y += tr.h;
    });

    // Shot shading
    const cuts = [0, ...activeCuts(p), p.duration];
    for (let i = 0; i < cuts.length - 1; i++) {
      if (i % 2 === 1) {
        ctx.fillStyle = 'rgba(255,255,255,0.018)';
        ctx.fillRect(this.tToX(cuts[i]), RULER_H, this.tToX(cuts[i + 1]) - this.tToX(cuts[i]), y - RULER_H);
      }
    }

    ctx.save();
    ctx.beginPath(); ctx.rect(LABEL_W, 0, W - LABEL_W, H); ctx.clip();
    this.drawRuler(ctx, W);
    this.drawShots(ctx, cuts);
    this.drawKeys(ctx);
    if (!this.simple) { this.drawOptics(ctx); this.drawRig(ctx, cuts); }
    this.drawSpeed(ctx);
    this.drawSubjects(ctx);
    if (rowsH) this.drawObjects(ctx);
    this.drawNotes(ctx);

    // Cut lines through all tracks
    for (const c of activeCuts(p)) {
      const x = Math.round(this.tToX(c)) + 0.5;
      ctx.strokeStyle = 'rgba(224,82,82,0.55)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x, RULER_H); ctx.lineTo(x, y); ctx.stroke();
    }
    // Markers / bookmarks: flag on the ruler + faint line through every track
    (p.markers || []).forEach((m, idx) => {
      const x = Math.round(this.tToX(m.t)) + 0.5;
      const col = m.color || '#f5c542';
      ctx.strokeStyle = col + '55'; ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(x, RULER_H); ctx.lineTo(x, y); ctx.stroke(); ctx.setLineDash([]);
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.moveTo(x - 5, 2); ctx.lineTo(x + 5, 2); ctx.lineTo(x + 5, 10); ctx.lineTo(x, 14); ctx.lineTo(x - 5, 10); ctx.closePath(); ctx.fill();
      if (m.label) {
        ctx.font = '700 11px Inter, Segoe UI, sans-serif'; ctx.textBaseline = 'middle';
        const tw = ctx.measureText(m.label).width;
        ctx.fillStyle = 'rgba(14,16,22,0.85)'; ctx.fillRect(x + 7, 3, tw + 6, 12);
        ctx.fillStyle = col; ctx.fillText(m.label, x + 10, 9.5);
      }
      this.hits.push({ type: 'marker', idx, ref: m, x0: x - 6, x1: x + 6, y0: 0, y1: RULER_H, z: 5 });
    });
    // Playhead
    const px = Math.round(this.tToX(this.host.currentT())) + 0.5;
    ctx.strokeStyle = '#ff4d4d'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, y); ctx.stroke();
    ctx.fillStyle = '#ff4d4d';
    ctx.beginPath(); ctx.moveTo(px - 6, 0); ctx.lineTo(px + 6, 0); ctx.lineTo(px, 9); ctx.closePath(); ctx.fill();
    ctx.restore();

    // Labels column
    ctx.fillStyle = '#12141b';
    ctx.fillRect(0, 0, LABEL_W, H);
    ctx.fillStyle = '#262a35'; ctx.fillRect(LABEL_W - 1, 0, 1, H);
    ctx.font = '700 11px Inter, Segoe UI, sans-serif';
    ctx.textBaseline = 'middle';
    y = RULER_H;
    for (const tr of this.tracks()) {
      ctx.fillStyle = '#b4bccf';
      if (tr.id === 'objects') this.objRows().forEach((o, i) => {
        ctx.fillStyle = o.id === this.host.selectedObject?.() ? '#ffffff' : '#b4bccf';
        ctx.fillText(fitText(ctx, o.name, LABEL_W - 18), 10, y + (i + 0.5) * OBJ_ROW_H);
      });
      else ctx.fillText(tr.label, 10, y + tr.h / 2);
      y += tr.h;
    }
    ctx.fillStyle = '#5d6478';
    ctx.font = '600 11px Consolas, monospace';
    ctx.fillText(this.snap ? 'Snap on' : 'Snap off', 10, RULER_H / 2);
    this.hits.push({ type: 'snapToggle', x0: 0, x1: LABEL_W, y0: 0, y1: RULER_H });

    // Horizontal scrollbar
    const sbY = y + 1;
    ctx.fillStyle = '#0a0b0f'; ctx.fillRect(LABEL_W, sbY, W - LABEL_W, SCROLL_H);
    const total = p.duration * this.pps();
    const thumbW = Math.max(30, (this.laneW() / total) * this.laneW());
    const thumbX = LABEL_W + (this.viewStart * this.pps() / total) * this.laneW();
    if (total > this.laneW() + 1) {
      ctx.fillStyle = this.drag?.type === 'scroll' ? '#58627a' : '#363c4c';
      roundRect(ctx, thumbX, sbY + 2, Math.min(thumbW, this.laneW()), SCROLL_H - 4, 3); ctx.fill();
      this.hits.push({ type: 'scroll', x0: thumbX, x1: thumbX + thumbW, y0: sbY, y1: sbY + SCROLL_H });
    }
  }

  drawRuler(ctx, W) {
    const p = this.project;
    ctx.fillStyle = '#0e1016'; ctx.fillRect(LABEL_W, 0, W - LABEL_W, RULER_H);
    const pps = this.pps();
    const steps = [1 / this.fps(), 0.25, 0.5, 1, 2, 5, 10, 15, 30];
    const major = steps.find(s => s * pps >= 60) || 30;
    const minor = steps.slice().reverse().find(s => s * pps <= major * pps / 4 && s * pps >= 6) || major;
    const t0 = Math.floor(this.viewStart / minor) * minor;
    const t1 = this.viewStart + this.laneW() / pps;
    // ruler times that would collide with a marker flag / name are skipped (the marker wins)
    ctx.font = '700 11px Inter, Segoe UI, sans-serif';
    const taken = (p.markers || []).map(m => { const x = this.tToX(m.t); return [x - 7, x + (m.label ? ctx.measureText(m.label).width + 14 : 7)]; });
    ctx.font = '11px Consolas, monospace'; ctx.textBaseline = 'top';
    for (let t = t0; t <= Math.min(t1, p.duration) + 1e-6; t += minor) {
      const x = Math.round(this.tToX(t)) + 0.5;
      const isMajor = Math.abs(t / major - Math.round(t / major)) < 1e-6;
      ctx.strokeStyle = isMajor ? '#3a4154' : '#232835';
      ctx.beginPath(); ctx.moveTo(x, isMajor ? 0 : RULER_H - 6); ctx.lineTo(x, RULER_H); ctx.stroke();
      if (isMajor) {
        ctx.fillStyle = '#8b92a6';
        const label = major < 1 ? `${t.toFixed(2)}s` : `${Math.round(t)}s`;
        const lx1 = x + 3 + ctx.measureText(label).width;
        if (!taken.some(([a, b]) => lx1 > a && x + 3 < b)) ctx.fillText(label, x + 3, 3);
      }
    }
    // frame ticks when zoomed far in
    if (pps / this.fps() >= 10) {
      ctx.strokeStyle = '#1b1f29';
      for (let f = Math.floor(this.viewStart * this.fps()); f / this.fps() <= t1; f++) {
        const x = Math.round(this.tToX(f / this.fps())) + 0.5;
        ctx.beginPath(); ctx.moveTo(x, RULER_H - 3); ctx.lineTo(x, RULER_H); ctx.stroke();
      }
    }
    ctx.fillStyle = '#262a35'; ctx.fillRect(LABEL_W, RULER_H - 1, W - LABEL_W, 1);
    this.hits.push({ type: 'ruler', x0: LABEL_W, x1: W, y0: 0, y1: RULER_H });
  }

  drawShots(ctx, cuts) {
    const { y, h } = this.trackY('shots');
    ctx.font = '600 11px Inter, Segoe UI, sans-serif'; ctx.textBaseline = 'middle';
    for (let i = 0; i < cuts.length - 1; i++) {
      const x0 = this.tToX(cuts[i]), x1 = this.tToX(cuts[i + 1]);
      const dur = cuts[i + 1] - cuts[i];
      const warn = cuts.length > 2 && dur < 2.0, bad = dur < 0.7;
      const sel = this.selShot === i;
      ctx.fillStyle = bad ? 'rgba(224,82,82,0.30)' : warn ? 'rgba(229,154,60,0.22)' : sel ? 'rgba(59,130,246,0.30)' : 'rgba(59,130,246,0.14)';
      roundRect(ctx, x0 + 1, y + 3, Math.max(2, x1 - x0 - 2), h - 6, 3); ctx.fill();
      ctx.strokeStyle = sel ? '#7fb0ff' : bad ? '#e05252' : warn ? '#e59a3c' : 'rgba(59,130,246,0.5)';
      ctx.lineWidth = 1; ctx.stroke();
      if (x1 - x0 > 46) {
        ctx.fillStyle = '#dbe6ff';
        ctx.fillText(`SHOT ${i + 1}`, x0 + 7, y + h / 2);
        const badge = `${dur.toFixed(2)}s${bad ? ' ⚠ <0.7' : warn ? ' ⚠ <2.0' : ''}`;
        const bw = ctx.measureText(badge).width;
        if (x1 - x0 > bw + 70) { ctx.fillStyle = bad ? '#ff9b9b' : warn ? '#f6c37a' : '#93a3c4'; ctx.fillText(badge, x1 - bw - 7, y + h / 2); }
      }
      this.hits.push({ type: 'shot', idx: i, x0, x1, y0: y, y1: y + h });
    }
    (this.project.cuts || []).forEach((c, idx) => {
      if (c >= this.project.duration - 0.05) return;   // past a shortened take
      const x = this.tToX(c);
      ctx.fillStyle = this.hover?.type === 'cut' && this.hover.idx === idx ? '#ff8080' : '#e05252';
      roundRect(ctx, x - 3, y + 1, 6, h - 2, 2); ctx.fill();
      this.hits.push({ type: 'cut', idx, x0: x - 6, x1: x + 6, y0: y, y1: y + h, z: 2 });
    });
  }

  drawKeys(ctx) {
    const { y, h } = this.trackY('keys');
    const cy = y + h / 2;
    const selIdx = this.host.selectedKey?.() ?? -1;
    this.project.keyframes.forEach((k, idx) => {
      const x = this.tToX(k.t);
      const sel = this.selKeys.has(k) || idx === selIdx;
      const s = 5.5;
      ctx.save(); ctx.translate(x, cy); ctx.rotate(Math.PI / 4);
      ctx.fillStyle = sel ? '#ffffff' : k.easing === 'hold' ? '#8b92a6' : k.easing === 'robo_snap' ? '#d05a7a' : k.easing === 'linear' ? '#4fb3c9' : '#e59a3c';
      ctx.fillRect(-s, -s, s * 2, s * 2);
      ctx.strokeStyle = sel ? '#e59a3c' : 'rgba(255,255,255,0.85)'; ctx.lineWidth = 1;
      ctx.strokeRect(-s, -s, s * 2, s * 2);
      ctx.restore();
      this.hits.push({ type: 'key', idx, ref: k, x0: x - 8, x1: x + 8, y0: y, y1: y + h, z: 3 });
    });
    if (this.drag?.type === 'marquee') {
      const d = this.drag;
      ctx.fillStyle = 'rgba(229,154,60,0.12)'; ctx.strokeStyle = 'rgba(229,154,60,0.7)';
      ctx.fillRect(Math.min(d.x0, d.x1), y + 2, Math.abs(d.x1 - d.x0), h - 4);
      ctx.strokeRect(Math.min(d.x0, d.x1) + 0.5, y + 2.5, Math.abs(d.x1 - d.x0), h - 5);
    }
  }

  drawOptics(ctx) {
    const { y, h } = this.trackY('optics');
    const c = this.curves();
    const lensY = (mm) => y + h - 4 - (Math.log(clamp(mm, 10, 220) / 10) / Math.log(22)) * (h - 8);
    const apY = (f) => y + h - 4 - (1 - (Math.log(clamp(f, 1.2, 22) / 1.2) / Math.log(22 / 1.2))) * (h - 8);
    const fY = (d) => y + h - 4 - clamp(d / c.maxFocus, 0, 1) * (h - 8);
    const line = (pts, fn, col, width = 1.3) => {
      ctx.strokeStyle = col; ctx.lineWidth = width; ctx.beginPath();
      pts.forEach(([t, v], i) => { const x = this.tToX(t), yy = fn(v); if (i) ctx.lineTo(x, yy); else ctx.moveTo(x, yy); });
      ctx.stroke();
    };
    line(c.focus, fY, 'rgba(82,227,150,0.75)');
    line(c.ap, apY, 'rgba(79,179,201,0.75)');
    line(c.lens, lensY, '#e59a3c', 1.6);
    this.project.keyframes.forEach((k, idx) => {
      const x = this.tToX(k.t), yy = lensY(k.lens);
      ctx.fillStyle = this.selKeys.has(k) ? '#fff' : '#e59a3c';
      ctx.beginPath(); ctx.arc(x, yy, 3.2, 0, Math.PI * 2); ctx.fill();
      this.hits.push({ type: 'lensDot', idx, ref: k, x0: x - 6, x1: x + 6, y0: yy - 6, y1: yy + 6, z: 3 });
    });
    // legend + live values
    const st = this.host.evalCam(this.host.currentT());
    ctx.font = '11px Consolas, monospace'; ctx.textBaseline = 'top';
    const lx = LABEL_W + 6;
    ctx.fillStyle = 'rgba(14,16,22,0.85)'; ctx.fillRect(lx - 3, y + 1, 132, 14);
    ctx.fillStyle = '#e59a3c'; ctx.fillText(`${Math.round(st.lens)}mm`, lx, y + 3);
    ctx.fillStyle = '#4fb3c9'; ctx.fillText(`f/${st.aperture.toFixed(1)}`, lx + 42, y + 3);
    ctx.fillStyle = '#52e396'; ctx.fillText(`${st.focusDist.toFixed(2)}m`, lx + 84, y + 3);
    this.hits.push({ type: 'opticsLane', x0: LABEL_W, x1: 1e6, y0: y, y1: y + h, z: 0 });
  }

  drawRig(ctx, cuts) {
    const { y, h } = this.trackY('rig');
    const p = this.project;
    ctx.font = '600 11px Inter, Segoe UI, sans-serif'; ctx.textBaseline = 'middle';
    // global rig background
    const gName = RIGS[p.rig]?.name || p.rig;
    ctx.fillStyle = 'rgba(139,146,166,0.10)';
    ctx.fillRect(this.tToX(0), y + 4, this.tToX(p.duration) - this.tToX(0), h - 8);
    ctx.fillStyle = '#6d7488';
    ctx.fillText(`GLOBAL: ${gName}${p.shake?.enabled ? ` · shake ${Math.round((p.shake.intensity || 0) * 100)}%` : ''}${(p.fpvBank || 0) > 0.01 ? ` · bank ${Math.round(p.fpvBank * 100)}%` : ''}`, this.tToX(0) + 6, y + h / 2);
    this.hits.push({ type: 'rigLane', x0: LABEL_W, x1: 1e6, y0: y, y1: y + h, z: 0 });
    (p.rigRegions || []).forEach((r, idx) => {
      const x0 = this.tToX(r.t0), x1 = this.tToX(r.t1);
      const col = RIG_COLORS[r.rig] || '#777';
      ctx.fillStyle = '#15171d';   // opaque base so the GLOBAL label never bleeds through
      roundRect(ctx, x0 + 1, y + 3, Math.max(3, x1 - x0 - 2), h - 6, 3); ctx.fill();
      ctx.fillStyle = col + 'cc';
      roundRect(ctx, x0 + 1, y + 3, Math.max(3, x1 - x0 - 2), h - 6, 3); ctx.fill();
      const sh = r.shake?.enabled ?? RIGS[r.rig]?.shake?.enabled;
      ctx.fillStyle = '#fff';
      if (x1 - x0 > 40) {
        ctx.save(); ctx.beginPath(); ctx.rect(x0 + 2, y, x1 - x0 - 6, h); ctx.clip();
        ctx.fillText(`${RIGS[r.rig]?.name || r.rig}${r.track ? ` → ${p.objects.find(o => o.id === r.track)?.name || r.track}` : ''}${sh ? ` ≈ ${Math.round((r.shake?.intensity ?? RIGS[r.rig]?.shake?.intensity ?? 0) * 100)}%` : ''}`, x0 + 6, y + h / 2);
        ctx.restore();
      }
      this.hits.push({ type: 'rigRegion', idx, ref: r, x0, x1, y0: y, y1: y + h, z: 2 });
      this.hits.push({ type: 'rigEdgeL', idx, ref: r, x0: x0 - 4, x1: x0 + 4, y0: y, y1: y + h, z: 3 });
      this.hits.push({ type: 'rigEdgeR', idx, ref: r, x0: x1 - 4, x1: x1 + 4, y0: y, y1: y + h, z: 3 });
    });
    void cuts;
  }

  drawSpeed(ctx) {
    const { y, h } = this.trackY('speed');
    const c = this.curves();
    const sY = (s) => y + h - 3 - clamp(s / 2, 0, 1) * (h - 6);
    // 1x reference
    ctx.strokeStyle = 'rgba(255,255,255,0.08)';
    ctx.beginPath(); ctx.moveTo(LABEL_W, sY(1)); ctx.lineTo(this.tToX(this.project.duration), sY(1)); ctx.stroke();
    this.hits.push({ type: 'speedLane', x0: LABEL_W, x1: 1e6, y0: y, y1: y + h, z: 0 });
    const warpLabels = [];
    (this.project.timeWarps || []).forEach((w, idx) => {
      const x0 = this.tToX(w.t0), x1 = this.tToX(w.t1);
      const bl = (w.blend ?? 0.25) * this.pps();
      ctx.fillStyle = 'rgba(139,92,246,0.12)';
      ctx.fillRect(x0 - bl, y + 2, x1 - x0 + 2 * bl, h - 4);
      ctx.fillStyle = 'rgba(139,92,246,0.30)';
      roundRect(ctx, x0, y + 2, Math.max(4, x1 - x0), h - 4, 3); ctx.fill();
      ctx.strokeStyle = 'rgba(167,139,250,0.95)'; ctx.lineWidth = 1; ctx.stroke();
      // handles
      ctx.fillStyle = '#c4b5fd';
      ctx.fillRect(x0, y + 2, 3, h - 4); ctx.fillRect(x1 - 3, y + 2, 3, h - 4);
      if (x1 - x0 > 50) warpLabels.push([w, x0, x1]);
      this.hits.push({ type: 'warp', idx, ref: w, x0, x1, y0: y, y1: y + h, z: 2 });
      this.hits.push({ type: 'warpEdgeL', idx, ref: w, x0: x0 - 4, x1: x0 + 5, y0: y, y1: y + h, z: 3 });
      this.hits.push({ type: 'warpEdgeR', idx, ref: w, x0: x1 - 5, x1: x1 + 4, y0: y, y1: y + h, z: 3 });
    });
    const line = (pts, col) => {
      ctx.strokeStyle = col; ctx.lineWidth = 1.4; ctx.beginPath();
      pts.forEach(([t, v], i) => { const x = this.tToX(t), yy = sY(v); if (i) ctx.lineTo(x, yy); else ctx.moveTo(x, yy); });
      ctx.stroke();
    };
    line(c.cam, 'rgba(96,165,250,0.85)');
    line(c.story, 'rgba(251,146,60,0.95)');
    // text goes on top of the curves, on an opaque plate, so no line runs through it
    for (const [w, x0, x1] of warpLabels) {
      ctx.save(); ctx.beginPath(); ctx.rect(x0, y, x1 - x0, h); ctx.clip(); ctx.textBaseline = 'top';
      ctx.font = '600 11px Inter, Segoe UI, sans-serif';
      const nameW = ctx.measureText(w.name).width, txt = `people ${w.storyScale}× · camera ${w.camScale}×`;
      ctx.font = '11px Consolas, monospace';
      const tw = ctx.measureText(txt).width, oneLine = x1 - x0 > nameW + tw + 26;
      ctx.fillStyle = '#33265c'; ctx.fillRect(x0 + 5, y + 3, (oneLine ? nameW + tw + 14 : Math.max(nameW, tw) + 5), oneLine ? 12 : 23);
      ctx.fillStyle = '#c9b8ff'; ctx.fillText(txt, oneLine ? x0 + nameW + 15 : x0 + 7, oneLine ? y + 5 : y + 15);
      ctx.font = '600 11px Inter, Segoe UI, sans-serif'; ctx.fillStyle = '#ede5ff'; ctx.fillText(w.name, x0 + 7, y + 4);
      ctx.restore();
    }
    // legend + scale (right edge of the visible lane) so the two curves read without a manual
    const xr = this.canvas.clientWidth - 8;
    ctx.font = '600 11px Inter, Segoe UI, sans-serif'; ctx.textBaseline = 'middle'; ctx.textAlign = 'right';
    const lg = [['camera', '#60a5fa'], ['people', '#fb923c']];
    let lx = xr;
    for (const [txt, col] of lg) {
      const w = ctx.measureText(txt).width;
      ctx.fillStyle = 'rgba(12,14,20,0.8)'; ctx.fillRect(lx - w - 16, y + 3, w + 16, 12);
      ctx.fillStyle = col; ctx.fillRect(lx - w - 13, y + 8, 8, 2);
      ctx.fillStyle = '#d6dbe8'; ctx.fillText(txt, lx - 1, y + 9);
      lx -= w + 20;
    }
    ctx.fillStyle = 'rgba(214,219,232,0.55)'; ctx.font = '10px Consolas, monospace';
    ctx.fillText('1×', xr, sY(1) + 6);
    ctx.textAlign = 'left';
  }

  drawSubjects(ctx) {
    const { y, h } = this.trackY('subjects');
    const p = this.project;
    this.hits.push({ type: 'subjectsLane', x0: LABEL_W, x1: 1e6, y0: y, y1: y + h, z: 0 });
    const movers = p.objects.filter(o => o.kind !== 'cue' && !hasObjectKeys(o) && o.posEnd && o.posStart && o.posEnd.some((v, i) => Math.abs(v - o.posStart[i]) > 1e-3));
    const laneH = Math.max(4, Math.min(7, (h - 14) / Math.max(1, movers.length)));
    const laneNames = [];
    movers.forEach((o, i) => {
      const yy = y + h - 4 - (i + 1) * laneH;
      const x0 = this.tToX(0), x1 = this.tToX(p.duration);
      ctx.fillStyle = (o.kind === 'pill' ? o.color : '#8b92a6') + 'aa';
      ctx.fillRect(x0, yy, x1 - x0, laneH - 1.5);
      laneNames.push([o.name, yy + (laneH - 1.5) / 2, x0]);
      this.hits.push({ type: 'mover', id: o.id, x0, x1, y0: yy, y1: yy + laneH, z: 1 });
    });
    // names staggered left→right on plates so thin lanes never overprint each other
    ctx.font = '600 10px Inter, Segoe UI, sans-serif'; ctx.textBaseline = 'middle';
    let nx = null;
    for (const [name, cy, x0] of laneNames) {
      if (nx === null) nx = x0 + 6;
      const tw = ctx.measureText(name).width;
      ctx.fillStyle = '#12151d'; ctx.fillRect(nx - 3, cy - 5, tw + 6, 10);
      ctx.fillStyle = '#e8ecf6'; ctx.fillText(name, nx, cy + 0.5);
      nx += tw + 14;
    }
    p.objects.filter(o => o.kind === 'cue').forEach((o) => {
      const t0 = o.cueStart ?? 0, t1 = o.cueEnd ?? t0 + 0.3;
      const x0 = this.tToX(t0), x1 = Math.max(x0 + 5, this.tToX(t1));
      ctx.fillStyle = 'rgba(245,166,35,0.85)';
      roundRect(ctx, x0, y + 2, x1 - x0, 11, 2); ctx.fill();
      ctx.font = '600 10px Inter, Segoe UI, sans-serif'; ctx.textBaseline = 'top'; ctx.fillStyle = '#1b1406';
      if (x1 - x0 > 26) ctx.fillText('VFX', x0 + 3, y + 3.5);
      ctx.fillStyle = '#f5a623';
      ctx.fillText(o.name, x1 + 3, y + 3.5);
      this.hits.push({ type: 'cue', id: o.id, ref: o, x0, x1, y0: y + 1, y1: y + 14, z: 2 });
      this.hits.push({ type: 'cueEdgeL', id: o.id, ref: o, x0: x0 - 3, x1: x0 + 3, y0: y + 1, y1: y + 14, z: 3 });
      this.hits.push({ type: 'cueEdgeR', id: o.id, ref: o, x0: x1 - 3, x1: x1 + 4, y0: y + 1, y1: y + 14, z: 3 });
    });
  }

  drawObjects(ctx) {
    const p = this.project, { y: y0 } = this.trackY('objects');
    ctx.font = '600 10px Inter, Segoe UI, sans-serif'; ctx.textBaseline = 'middle';
    this.objRows().forEach((o, row) => {
      const y = y0 + row * OBJ_ROW_H, cy = y + OBJ_ROW_H / 2, col = /^#[0-9a-f]{6}$/i.test(o.color || '') ? o.color : '#8b92a6';
      this.hits.push({ type: 'objRow', id: o.id, x0: LABEL_W, x1: 1e6, y0: y, y1: y + OBJ_ROW_H, z: 0 });
      ctx.fillStyle = '#1b1f2a'; ctx.fillRect(LABEL_W, y + OBJ_ROW_H - 1, 1e5, 1);
      const xs = o.keyframes.map(k => this.tToX(playbackAtStory(p, k.t)));
      let shown = o.keyframes[0].visible !== false;
      o.keyframes.forEach((k, i) => {
        if (k.visible !== undefined) shown = k.visible;
        if (i === o.keyframes.length - 1) return;
        const same = (f) => o.keyframes[i + 1][f] === undefined || JSON.stringify(o.keyframes[i + 1][f]) === JSON.stringify(o.keyframes.slice(0, i + 1).filter(q => q[f] !== undefined).pop()?.[f]);
        const still = ['pos', 'rot', 'scale', 'opacity', 'emission'].every(same) || k.easing === 'hold';
        ctx.fillStyle = col + (!shown ? '20' : still ? '50' : 'b0');   // thin = resting, bar = moving, faint = hidden
        const h = still || !shown ? 3 : 9, w = xs[i + 1] - xs[i];
        ctx.fillRect(xs[i], cy - h / 2, w, h);
        const label = shown && !still && OBJ_EASING_LABELS[k.easing || 'ease'];
        if (label && ctx.measureText(label).width < w - 20) { ctx.fillStyle = '#ffffff'; ctx.fillText(label, xs[i] + 9, cy + 0.5); }
      });
      o.keyframes.forEach((k, i) => {
        const on = this.selObjKey?.id === o.id && Math.abs(this.selObjKey.t - k.t) < 1e-4;
        ctx.save(); ctx.translate(xs[i], cy); ctx.rotate(Math.PI / 4);
        ctx.fillStyle = on ? '#ffffff' : col; ctx.strokeStyle = '#0b0d12'; ctx.lineWidth = 1.5;
        ctx.fillRect(-4.5, -4.5, 9, 9); ctx.strokeRect(-4.5, -4.5, 9, 9); ctx.restore();
        this.hits.push({ type: 'objKey', id: o.id, idx: i, ref: k, x0: xs[i] - 7, x1: xs[i] + 7, y0: cy - 8, y1: cy + 8, z: 3 });
      });
    });
  }

  drawNotes(ctx) {
    const { y, h } = this.trackY('notes');
    this.hits.push({ type: 'notesLane', x0: LABEL_W, x1: 1e6, y0: y, y1: y + h, z: 0 });
    (this.project.notes || []).forEach((n, idx) => {
      const x0 = this.tToX(n.t0), x1 = Math.max(x0 + 6, this.tToX(n.t1));
      const ds = dialogueStats(n.text, n.t0, n.t1);
      const over = ds.words && ds.wps > 3.0;
      ctx.fillStyle = over ? 'rgba(224,82,82,0.22)' : 'rgba(59,130,246,0.20)';
      roundRect(ctx, x0 + 1, y + 3, x1 - x0 - 2, h - 6, 3); ctx.fill();
      ctx.strokeStyle = over ? 'rgba(224,82,82,0.8)' : 'rgba(59,130,246,0.6)'; ctx.lineWidth = 1; ctx.stroke();
      ctx.save(); ctx.beginPath(); ctx.rect(x0 + 2, y, Math.max(0, x1 - x0 - 4), h); ctx.clip();
      ctx.font = '11px Inter, Segoe UI, sans-serif'; ctx.textBaseline = 'middle'; ctx.fillStyle = '#d7e5ff';
      let badge = '';
      if (ds.words) badge = ` 🗨 ${ds.words}w · ${ds.wps.toFixed(1)} w/s${over ? ' ⚠' : ' ✓'}`;
      ctx.fillText(n.text + badge, x0 + 6, y + h / 2);
      ctx.restore();
      this.hits.push({ type: 'note', idx, ref: n, x0, x1, y0: y, y1: y + h, z: 2 });
      this.hits.push({ type: 'noteEdgeL', idx, ref: n, x0: x0 - 3, x1: x0 + 4, y0: y, y1: y + h, z: 3 });
      this.hits.push({ type: 'noteEdgeR', idx, ref: n, x0: x1 - 4, x1: x1 + 3, y0: y, y1: y + h, z: 3 });
    });
  }

  // ---------------------------------------------------------------- hit test
  hitAt(x, y) {
    // Highest z wins; among equal z, the target whose centre is nearest the pointer (overlapping keys at cuts)
    let best = null, bestD = Infinity;
    for (const h of this.hits) {
      if (x >= h.x0 && x <= h.x1 && y >= h.y0 && y <= h.y1) {
        const z = h.z || 0, bz = best ? (best.z || 0) : -1;
        const d = Math.abs((h.x0 + h.x1) / 2 - x) + Math.abs((h.y0 + h.y1) / 2 - y) * 0.25;
        if (z > bz || (z === bz && d <= bestD)) { best = h; bestD = d; }
      }
    }
    return best;
  }

  /** For automated tests: screen-space centre of a hit target. */
  locate(type, idx = 0) {
    this.draw(true);
    const r = this.canvas.getBoundingClientRect();
    const h = this.hits.filter(x => x.type === type)[idx];
    if (!h) return null;
    return { x: r.left + (Math.max(h.x0, LABEL_W) + Math.min(h.x1, r.width)) / 2, y: r.top + (h.y0 + h.y1) / 2 };
  }
  laneXY(track, t) {
    const r = this.canvas.getBoundingClientRect();
    const { y, h } = this.trackY(track);
    return { x: r.left + this.tToX(t), y: r.top + (track === 'ruler' ? RULER_H / 2 : y + h / 2) };
  }

  // ---------------------------------------------------------------- events
  _bind() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this.onDown(e));
    window.addEventListener('pointermove', (e) => this.onMove(e));
    window.addEventListener('pointerup', (e) => this.onUp(e));
    c.addEventListener('dblclick', (e) => this.onDbl(e));
    c.addEventListener('contextmenu', (e) => { e.preventDefault(); this.onContext(e); });
    c.addEventListener('wheel', (e) => this.onWheel(e), { passive: false });
    c.addEventListener('pointerleave', () => { this.hover = null; c.style.cursor = 'default'; });
  }

  local(e) { const r = this.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

  onWheel(e) {
    e.preventDefault();
    const [x] = this.local(e);
    if (e.ctrlKey || e.metaKey) {
      const anchor = this.xToT(Math.max(LABEL_W, x));
      this.setZoom(this.pps() * (e.deltaY < 0 ? 1.18 : 1 / 1.18), anchor);
    } else {
      const d = (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY);
      this.viewStart = clamp(this.viewStart + d / this.pps() * 0.6, 0, this.maxStart());
      this.dirty = true;
    }
  }

  onDown(e) {
    closeFloating();
    const [x, y] = this.local(e);
    if (e.button === 1) { this.drag = { type: 'pan', x, start: this.viewStart }; e.preventDefault(); return; }
    if (e.button === 2) return;
    const hit = this.hitAt(x, y);
    const track = this.trackAt(y);
    const t = this.xToT(x);
    this.canvas.setPointerCapture?.(e.pointerId);

    if (hit?.type === 'snapToggle') { this.snap = !this.snap; this.dirty = true; this.host.toast?.(`Timeline snap ${this.snap ? 'ON' : 'OFF'}`); return; }
    if (hit?.type === 'scroll') { this.drag = { type: 'scroll', x, start: this.viewStart }; return; }
    if (x < LABEL_W) return;

    this.selObjKey = null;
    if (hit?.type === 'objKey') {
      this.selKeys.clear();
      this.selObjKey = { id: hit.id, t: hit.ref.t };
      const at = playbackAtStory(this.project, hit.ref.t);
      this.drag = { type: 'objKey', id: hit.id, ref: hit.ref, a: at, t0: t, moved: false };
      this.host.seek(at);
      this.host.selectObject?.(hit.id);
      this.dirty = true; return;
    }
    if (hit?.type === 'objRow') this.host.selectObject?.(hit.id);
    if (hit?.type === 'key' || hit?.type === 'lensDot') {
      const k = hit.ref;
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        if (this.selKeys.has(k)) this.selKeys.delete(k); else this.selKeys.add(k);
      } else if (!this.selKeys.has(k)) {
        this.selKeys = new Set([k]);
      }
      this.host.selectKey(this.project.keyframes.indexOf(k));
      this.host.seek(k.t);
      if (hit.type === 'lensDot') {
        this.drag = { type: 'lens', ref: k, y, lens0: k.lens, ap0: k.aperture ?? 2.8, shift: e.shiftKey, moved: false };
      } else {
        this.drag = { type: 'keys', x, t0: t, origin: [...this.selKeys].map(kk => [kk, kk.t]), moved: false };
      }
      this.dirty = true; return;
    }
    if (hit?.type === 'marker') {
      this.drag = { type: 'marker', ref: hit.ref, a: hit.ref.t, t0: t, moved: false };
      this.host.seek(hit.ref.t);
      return;
    }
    if (hit?.type === 'cut') {
      const cutT = this.project.cuts[hit.idx];
      const keyAtCut = this.project.keyframes.find(k => Math.abs(k.t - cutT) < 1e-3);
      this.drag = { type: 'cut', idx: hit.idx, orig: cutT, key: keyAtCut, moved: false };
      return;
    }
    for (const kind of ['warp', 'rig', 'note', 'cue']) {
      const L = kind === 'rig' ? 'rigEdgeL' : `${kind}EdgeL`, R = kind === 'rig' ? 'rigEdgeR' : `${kind}EdgeR`, B = kind === 'rig' ? 'rigRegion' : kind;
      if (hit?.type === L || hit?.type === R || hit?.type === B) {
        const ref = hit.ref;
        const k0 = kind === 'cue' ? 'cueStart' : 't0', k1 = kind === 'cue' ? 'cueEnd' : 't1';
        this.drag = { type: 'block', kind, ref, part: hit.type === L ? 'L' : hit.type === R ? 'R' : 'B', t0: t, a: ref[k0] ?? 0, b: ref[k1] ?? 0, k0, k1, moved: false };
        if (kind === 'cue') this.host.selectObject?.(ref.id);
        return;
      }
    }
    if (hit?.type === 'mover') { this.host.selectObject?.(hit.id); }
    if (hit?.type === 'shot') {
      this.selShot = hit.idx; this.dirty = true;
    }
    if (track === 'keys' && !hit) {
      if (!(e.shiftKey || e.ctrlKey)) this.selKeys.clear();
      this.drag = { type: 'marquee', x0: x, x1: x, additive: e.shiftKey || e.ctrlKey, base: new Set(this.selKeys) };
      this.dirty = true; return;
    }
    // Everything else scrubs
    this.drag = { type: 'scrub' };
    this.host.seek(this.snapScrub(t), { scrub: true });
  }

  snapScrub(t) {
    const fps = this.fps();
    let tt = clamp(t, 0, this.project.duration);
    if (this.snap) {
      const tol = 6 / this.pps();
      for (const c of [...(this.project.cuts || []), ...this.project.keyframes.map(k => k.t), ...(this.project.markers || []).map(m => m.t)]) if (Math.abs(c - tt) < tol) return c;
    }
    return clamp(Math.round(tt * fps) / fps, 0, this.project.duration);
  }

  onMove(e) {
    const [x, y] = this.local(e);
    const d = this.drag;
    if (!d) {
      if (e.target !== this.canvas) return;
      const hit = this.hitAt(x, y);
      const prev = this.hover;
      this.hover = hit ? { type: hit.type, idx: hit.idx } : null;
      const cur = !hit ? (this.trackAt(y) === 'ruler' ? 'ew-resize' : 'default')
        : /Edge|cut/.test(hit.type) ? 'ew-resize'
        : ['key', 'objKey', 'warp', 'rigRegion', 'note', 'cue'].includes(hit.type) ? 'grab'
        : hit.type === 'lensDot' ? 'ns-resize' : hit.type === 'scroll' ? 'grab' : 'default';
      this.canvas.style.cursor = cur;
      this.canvas.title = hit?.type === 'key' ? `Key @ ${hit.ref.t.toFixed(2)}s · ${hit.ref.lens}mm · f/${hit.ref.aperture ?? 2.8} · ${EASING_LABELS[hit.ref.easing || 'catmull']}\nDrag to retime · Double-click to edit · Right-click for easing`
        : hit?.type === 'objKey' ? `Movement point at ${hit.ref.t.toFixed(2)}s · then: ${OBJ_EASING_LABELS[hit.ref.easing || 'ease']}\nDrag to change the time · Double-click to edit · Right-click for more`
        : hit?.type === 'objRow' ? 'Double-click to add a movement point'
        : hit?.type === 'cut' ? 'Drag to move the cut · Double-click to merge shots'
        : hit?.type === 'warp' ? `${hit.ref.name}: people ${hit.ref.storyScale}× / camera ${hit.ref.camScale}×\nDrag edges to resize · Double-click to edit`
        : hit?.type === 'note' ? 'Double-click to edit beat / dialogue' : hit?.type === 'lensDot' ? 'Drag up/down: focal length · Shift+drag: aperture' : '';
      if (prev?.type !== this.hover?.type || prev?.idx !== this.hover?.idx) this.dirty = true;
      return;
    }
    const t = this.xToT(x);
    const p = this.project;
    if (d.type === 'pan') { this.viewStart = clamp(d.start - (x - d.x) / this.pps(), 0, this.maxStart()); this.dirty = true; return; }
    if (d.type === 'scroll') {
      const total = p.duration * this.pps();
      this.viewStart = clamp(d.start + ((x - d.x) / this.laneW()) * total / this.pps(), 0, this.maxStart()); this.dirty = true; return;
    }
    if (d.type === 'scrub') { this.host.seek(this.snapScrub(t), { scrub: true }); this.autoScroll(x); return; }
    if (d.type === 'marquee') {
      d.x1 = x;
      const ta = this.xToT(Math.min(d.x0, d.x1)), tb = this.xToT(Math.max(d.x0, d.x1));
      this.selKeys = new Set(d.base);
      for (const k of p.keyframes) if (k.t >= ta && k.t <= tb) this.selKeys.add(k);
      this.dirty = true; return;
    }
    if (d.type === 'keys') {
      let dt = t - d.t0;
      const lead = d.origin[0];
      if (lead) dt = this.snapT(lead[1] + dt, lead[0]) - lead[1];
      const minT = Math.min(...d.origin.map(o => o[1])), maxT = Math.max(...d.origin.map(o => o[1]));
      dt = clamp(dt, -minT, p.duration - maxT);
      for (const [k, t0] of d.origin) k.t = r3(t0 + dt);
      d.moved = Math.abs(dt) > 1e-4;
      p.keyframes.sort((a, b) => a.t - b.t);
      this.host.selectKey(p.keyframes.indexOf(lead[0]));
      this.host.seek(lead[0].t);
      this.host.live('Retimed keyframes');
      this.autoScroll(x); return;
    }
    if (d.type === 'objKey') {
      const o = p.objects.find(x => x.id === d.id), i = o ? o.keyframes.indexOf(d.ref) : -1;
      if (i < 0) return;
      const to = clamp(this.snapT(d.a + (t - d.t0), d.ref), 0, p.duration), gap = 0.5 / this.fps();   // points never pass each other
      d.ref.t = r3(clamp(this.storyAt(to), i ? o.keyframes[i - 1].t + gap : 0, i < o.keyframes.length - 1 ? o.keyframes[i + 1].t - gap : Infinity));
      this.selObjKey = { id: d.id, t: d.ref.t };
      d.moved = true;
      this.host.seek(playbackAtStory(p, d.ref.t));
      this.host.live('Moved movement point');
      this.autoScroll(x); return;
    }
    if (d.type === 'lens') {
      const dy = d.y - y;
      if (d.shift) d.ref.aperture = +clamp(d.ap0 * Math.pow(1.025, -dy), 1.2, 22).toFixed(1);
      else d.ref.lens = Math.round(clamp(d.lens0 * Math.pow(1.02, dy), 8, 300));
      d.moved = true;
      this.host.live(d.shift ? 'Aperture key' : 'Lens key');
      return;
    }
    if (d.type === 'cut') {
      const cuts = p.cuts.slice().sort((a, b) => a - b);
      const prevC = d.idx > 0 ? cuts[d.idx - 1] : 0, nextC = Math.min(p.duration, d.idx < cuts.length - 1 ? cuts[d.idx + 1] : p.duration);
      const nt = clamp(this.snapT(t, d.key), prevC + 0.1, nextC - 0.1);
      p.cuts[d.idx] = r3(nt);
      if (d.key) d.key.t = r3(nt);
      p.keyframes.sort((a, b) => a.t - b.t);
      d.moved = true;
      this.host.seek(nt);
      this.host.live('Moved cut');
      return;
    }
    if (d.type === 'marker') {
      d.ref.t = r3(clamp(this.snapT(d.a + (t - d.t0), d.ref), 0, p.duration));
      d.moved = true;
      this.host.seek(d.ref.t);
      this.host.live('Moved marker');
      this.autoScroll(x);
      return;
    }
    if (d.type === 'block') {
      const ref = d.ref, dt = t - d.t0;
      const minLen = d.kind === 'cue' ? 1 / this.fps() : 0.1;
      if (d.part === 'L') ref[d.k0] = r3(clamp(this.snapT(d.a + dt, ref), 0, ref[d.k1] - minLen));
      else if (d.part === 'R') ref[d.k1] = r3(clamp(this.snapT(d.b + dt, ref), ref[d.k0] + minLen, p.duration));
      else {
        const len = d.b - d.a;
        const na = clamp(this.snapT(d.a + dt, ref), 0, p.duration - len);
        ref[d.k0] = r3(na); ref[d.k1] = r3(na + len);
      }
      d.moved = true;
      this.host.live({ warp: 'Resized speed warp', rig: 'Moved rig region', note: 'Moved beat', cue: 'Retimed VFX cue' }[d.kind]);
      this.autoScroll(x);
    }
  }

  autoScroll(x) {
    if (!this.pxPerSec) return;
    const W = this.canvas.clientWidth;
    if (x > W - 20) this.viewStart = clamp(this.viewStart + 8 / this.pps(), 0, this.maxStart());
    else if (x < LABEL_W + 20) this.viewStart = clamp(this.viewStart - 8 / this.pps(), 0, this.maxStart());
    this.dirty = true;
  }

  onUp() {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    this.dirty = true;
    if (d.moved) {
      if (d.type === 'block' && d.kind === 'warp') this.project.timeWarps.sort((a, b) => a.t0 - b.t0);
      if (d.type === 'block' && d.kind === 'rig') this.project.rigRegions.sort((a, b) => a.t0 - b.t0);
      if (d.type === 'cut') this.project.cuts.sort((a, b) => a - b);
      if (d.type === 'marker') this.project.markers.sort((a, b) => a.t - b.t);
      const label = { marker: 'Moved marker', objKey: 'Moved movement point', keys: `Retimed ${d.origin?.length || 1} key${(d.origin?.length || 1) > 1 ? 's' : ''}`, lens: 'Edited lens key', cut: 'Moved cut',
        block: { warp: 'Resized speed warp', rig: 'Moved rig region', note: 'Moved beat', cue: 'Retimed VFX cue' }[d.kind] }[d.type];
      this.host.commit(label || 'Timeline edit');
    }
  }

  onDbl(e) {
    const [x, y] = this.local(e);
    const hit = this.hitAt(x, y);
    const track = this.trackAt(y);
    const t = clamp(this.xToT(x), 0, this.project.duration);
    const p = this.project;
    if (x < LABEL_W) return;
    if (hit?.type === 'key' || hit?.type === 'lensDot') return this.editKey(hit.ref, e.clientX, e.clientY);
    if (hit?.type === 'objKey') return this.editObjKey(hit.id, hit.ref, e.clientX, e.clientY);
    if (hit?.type === 'objRow') { this.addObjectPoint(hit.id, this.snapScrub(t)); return; }
    if (hit?.type === 'marker') return this.editMarker(hit.ref, e.clientX, e.clientY);
    if (track === 'ruler') { const m = this.addMarker(this.snapScrub(t)); return this.editMarker(m, e.clientX, e.clientY); }
    if (hit?.type === 'cut') {
      p.cuts.splice(hit.idx, 1);
      this.host.commit('Merged shots (removed cut)');
      return;
    }
    if (hit?.type === 'warp' || hit?.type === 'warpEdgeL' || hit?.type === 'warpEdgeR') return this.editWarp(hit.ref, e.clientX, e.clientY);
    if (hit?.type === 'note' || hit?.type === 'noteEdgeL' || hit?.type === 'noteEdgeR') return this.editNote(hit.ref, e.clientX, e.clientY);
    if (hit?.type?.startsWith('rig')) { if (hit.ref) return this.rigMenu(hit.ref, e.clientX, e.clientY); }
    if (hit?.type?.startsWith('cue')) return this.editCue(hit.ref, e.clientX, e.clientY);
    if (track === 'shots') { this.host.seek(this.snapScrub(t)); this.host.addCut?.(); return; }
    if (track === 'keys') { this.host.seek(this.snapScrub(t)); this.host.addKey(); return; }
    if (track === 'notes') {
      const n = { t0: r3(this.snapScrub(t)), t1: r3(Math.min(p.duration, this.snapScrub(t) + 2)), text: 'New beat' };
      p.notes = p.notes || []; p.notes.push(n); p.notes.sort((a, b) => a.t0 - b.t0);
      this.host.commit('Added beat');
      return this.editNote(n, e.clientX, e.clientY);
    }
    if (track === 'speed') return this.warpMenu(t, e.clientX, e.clientY);
    if (track === 'rig') {
      const { start, end } = this.host.shotBounds(t);
      const reg = { id: 'rig_' + Date.now(), t0: r3(start), t1: r3(end), rig: p.rig === 'handheld' ? 'gimbal' : 'handheld' };
      p.rigRegions = (p.rigRegions || []).filter(r => r.t1 <= start + 1e-3 || r.t0 >= end - 1e-3);
      p.rigRegions.push(reg); p.rigRegions.sort((a, b) => a.t0 - b.t0);
      this.host.commit(`Rig region: ${RIGS[reg.rig].name}`);
      return this.rigMenu(reg, e.clientX, e.clientY);
    }
  }

  onContext(e) {
    const [x, y] = this.local(e);
    const hit = this.hitAt(x, y);
    const p = this.project;
    const t = clamp(this.xToT(x), 0, p.duration);
    if (hit?.type === 'key' || hit?.type === 'lensDot') {
      const k = hit.ref;
      if (!this.selKeys.has(k)) { this.selKeys = new Set([k]); this.host.selectKey(p.keyframes.indexOf(k)); }
      const sel = [...this.selKeys];
      const items = Object.entries(EASING_LABELS).map(([id, label]) => ({
        label: `${sel.every(s => (s.easing || 'catmull') === id) ? '● ' : '   '}${label}`,
        action: () => { sel.forEach(s => { s.easing = id; }); this.host.commit(`Easing → ${label}`); },
      }));
      items.push({ sep: true });
      items.push({ label: 'Edit values…', action: () => this.editKey(k, e.clientX, e.clientY) });
      items.push({ label: `Copy ${sel.length} key${sel.length > 1 ? 's' : ''}  (Ctrl+C)`, action: () => this.copyKeys() });
      if (this.clipboard) items.push({ label: 'Paste at playhead  (Ctrl+V)', action: () => this.pasteKeys() });
      items.push({ label: `Delete ${sel.length} key${sel.length > 1 ? 's' : ''}  (Del)`, danger: true, action: () => this.deleteSelectedKeys() });
      return showMenu(items, e.clientX, e.clientY);
    }
    if (hit?.type === 'objKey') {
      const o = p.objects.find(x => x.id === hit.id), k = hit.ref;
      this.selObjKey = { id: o.id, t: k.t }; this.host.selectObject?.(o.id); this.dirty = true;
      return showMenu([
        { label: 'How it moves to the next point:', disabled: true },
        ...Object.entries(OBJ_EASING_LABELS).map(([id, label]) => ({ label: `${(k.easing || 'ease') === id ? '● ' : '   '}${label}`, action: () => { k.easing = id; this.host.commit(`${o.name}: ${label}`); } })),
        { sep: true },
        { label: 'Edit values…', action: () => this.editObjKey(o.id, k, e.clientX, e.clientY) },
        { label: 'Delete movement point  (Del)', danger: true, action: () => this.deleteObjectPoint() },
      ], e.clientX, e.clientY);
    }
    if (hit?.type === 'objRow' || hit?.type === 'mover') {
      const o = p.objects.find(x => x.id === hit.id);
      this.host.selectObject?.(o.id);
      return showMenu([
        { label: 'Add a movement point here', action: () => this.addObjectPoint(o.id, this.snapScrub(t)) },
        ...(hasObjectKeys(o) ? [{ label: 'Remove all its movement', danger: true, action: () => { this.clearObjectPoints(o.id); } }] : []),
      ], e.clientX, e.clientY);
    }
    if (hit?.type === 'warp' || hit?.type === 'warpEdgeL' || hit?.type === 'warpEdgeR') {
      const w = hit.ref;
      return showMenu([
        { label: 'Edit speed warp…', action: () => this.editWarp(w, e.clientX, e.clientY) },
        ...WARP_PRESETS.map(pr => ({ label: `Make ${pr.name}`, action: () => { Object.assign(w, { name: pr.name, storyScale: pr.storyScale, camScale: pr.camScale }); this.host.commit(`Warp → ${pr.name}`); } })),
        { sep: true },
        { label: 'Delete speed warp', danger: true, action: () => { p.timeWarps.splice(p.timeWarps.indexOf(w), 1); this.host.commit(`Removed ${w.name}`); } },
      ], e.clientX, e.clientY);
    }
    if (hit?.type?.startsWith('rig') && hit.ref) return this.rigMenu(hit.ref, e.clientX, e.clientY);
    if (hit?.type === 'note' || hit?.type?.startsWith('noteEdge')) {
      const n = hit.ref;
      return showMenu([
        { label: 'Edit beat…', action: () => this.editNote(n, e.clientX, e.clientY) },
        { label: 'Delete beat', danger: true, action: () => { p.notes.splice(p.notes.indexOf(n), 1); this.host.commit('Deleted beat'); } },
      ], e.clientX, e.clientY);
    }
    if (hit?.type?.startsWith('cue')) {
      const o = hit.ref;
      return showMenu([
        { label: 'Edit cue timing…', action: () => this.editCue(o, e.clientX, e.clientY) },
        { label: 'Move cue to playhead', action: () => { const len = (o.cueEnd ?? 0.3) - (o.cueStart ?? 0); o.cueStart = r3(this.host.currentT()); o.cueEnd = r3(o.cueStart + len); this.host.commit('Moved VFX cue'); } },
      ], e.clientX, e.clientY);
    }
    if (hit?.type === 'marker') {
      const m = hit.ref;
      return showMenu([
        { label: 'Rename / recolour marker…', action: () => this.editMarker(m, e.clientX, e.clientY) },
        { label: 'Move marker to playhead', action: () => { m.t = r3(this.host.currentT()); p.markers.sort((a, b) => a.t - b.t); this.host.commit('Moved marker'); } },
        { label: 'Delete marker', danger: true, action: () => { p.markers.splice(p.markers.indexOf(m), 1); this.host.commit('Deleted marker'); } },
      ], e.clientX, e.clientY);
    }
    if (this.trackAt(y) === 'ruler') {
      return showMenu([{ label: 'Add marker here  (M at playhead)', action: () => { const m = this.addMarker(this.snapScrub(t)); this.editMarker(m, e.clientX, e.clientY); } }], e.clientX, e.clientY);
    }
    if (hit?.type === 'cut') {
      return showMenu([{ label: 'Remove cut (merge shots)', danger: true, action: () => { p.cuts.splice(hit.idx, 1); this.host.commit('Merged shots (removed cut)'); } }], e.clientX, e.clientY);
    }
    if (hit?.type === 'shot') {
      const i = hit.idx;
      const { start, end } = this.host.shotBounds((p.cuts.slice().sort((a, b) => a - b)[i - 1] ?? 0) + 1e-3);
      return showMenu([
        { label: `Shot ${i + 1}: ${start.toFixed(2)}–${end.toFixed(2)}s`, disabled: true },
        { label: 'Split shot at playhead (C)', action: () => this.host.addCut?.() },
        ...(i < activeCuts(p).length ? [{ label: 'Merge with next shot', action: () => { p.cuts.sort((a, b) => a - b).splice(i, 1); this.host.commit('Merged shots'); } }] : []),
        { label: 'Select all keys in shot', action: () => { this.selKeys = new Set(p.keyframes.filter(k => k.t >= start - 1e-3 && k.t < end - 1e-3 || (end >= p.duration - 1e-3 && k.t >= start - 1e-3))); this.dirty = true; } },
        { label: 'Play shot from start', action: () => { this.host.seek(start); this.host.play?.(); } },
      ], e.clientX, e.clientY);
    }
    const track = this.trackAt(y);
    if (track === 'speed') return this.warpMenu(t, e.clientX, e.clientY);
    if (track === 'keys' && this.clipboard) return showMenu([{ label: 'Paste keys at playhead', action: () => this.pasteKeys() }], e.clientX, e.clientY);
  }

  // ---------------------------------------------------------------- movement points of objects
  /** Remembers where the object is at playback time t as a new point. */
  addObjectPoint(id, t) {
    const p = this.project, o = p.objects.find(x => x.id === id);
    if (!o) return;
    const storyT = r3(this.storyAt(t)), first = !hasObjectKeys(o), s = evaluateObject(o, storyT, p.duration);
    const i = first ? -1 : o.keyframes.filter(k => k.t <= storyT).length - 1;
    startObjectKeys(o, p.duration);
    const near = o.keyframes.find(k => Math.abs(k.t - storyT) <= 0.5 / this.fps());
    if (!near) upsertObjectKey(o, { t: storyT, pos: s.pos.map(r3), ...(o.keyframes.some(k => k.rot) ? { rot: s.rot.map(r3) } : {}), ...(o.keyframes.some(k => k.scale !== undefined) ? { scale: r3(s.scale) } : {}), ...(i >= 0 && o.keyframes[i].easing ? { easing: o.keyframes[i].easing } : {}) }, 1e-3);
    this.selKeys.clear(); this.selObjKey = { id, t: near ? near.t : storyT };
    this.host.seek(playbackAtStory(p, this.selObjKey.t));
    this.host.selectObject?.(id);
    this.host.commit(`${o.name}: added movement point`);
  }
  deleteObjectPoint() {
    const o = this.project.objects.find(x => x.id === this.selObjKey?.id), i = o?.keyframes?.findIndex(k => Math.abs(k.t - this.selObjKey.t) < 1e-4) ?? -1;
    this.selObjKey = null;
    if (i < 0) return false;
    if (o.keyframes.length === 1) { this.clearObjectPoints(o.id); return true; }
    o.keyframes.splice(i, 1);
    this.host.commit(`${o.name}: deleted movement point`);
    return true;
  }
  /** Back to a still object, standing where it is at the red line. */
  clearObjectPoints(id) {
    const p = this.project, o = p.objects.find(x => x.id === id), pos = evaluateObject(o, this.storyAt(this.host.currentT()), p.duration).pos.map(r3);
    if (o.keyframes.some(k => k.pos)) { o.posStart = [...pos]; o.posEnd = [...pos]; }
    delete o.keyframes; this.selObjKey = null;
    this.host.commit(`${o.name}: removed movement`);
  }
  editObjKey(id, k0, cx, cy) {
    const t0 = k0.t, o0 = this.project.objects.find(x => x.id === id), s = evaluateObject(o0, t0, this.project.duration), fx = o0.kind === 'cue';
    showForm(`${o0.name}: point at ${t0.toFixed(2)}s`, [
      { id: 't', label: 'Time (s)', value: t0, step: r3(1 / this.fps()) },
      { id: 'pos', label: 'Sideways, height, depth (m)', value: s.pos, vec: true },
      { id: 'rot', label: 'Turn: tilt, around, roll (°)', value: s.rot, vec: true },
      { id: 'scale', label: 'Size (1 = normal)', value: r3(s.scale), step: 0.05 },
      ...(fx ? [{ id: 'opacity', label: 'Strength (0 to 1)', value: r3(s.opacity), step: 0.05 }] : []),
      { id: 'visible', label: 'Visible from here', value: s.visible ? 'yes' : 'no', options: { yes: 'Yes', no: 'No' } },
      { id: 'easing', label: 'Moves to the next point', value: k0.easing || 'ease', options: OBJ_EASING_LABELS },
    ], (v) => {
      const o = this.project.objects.find(x => x.id === id), k = o?.keyframes?.find(x => Math.abs(x.t - t0) < 1e-4);
      if (!k) return this.host.toast?.('That point no longer exists');
      const num = (a) => a.every(Number.isFinite), changed = (a, b) => a.some((x, i) => Math.abs(x - b[i]) > 5e-4);
      // only what was changed is written: a key that leaves a field out keeps following the key before it
      if (num(v.pos) && changed(v.pos, s.pos)) { startObjectKeys(o, this.project.duration); k.pos = v.pos; }
      if (num(v.rot) && changed(v.rot, s.rot)) k.rot = v.rot;
      if (v.scale > 0 && Math.abs(v.scale - s.scale) > 5e-4) k.scale = v.scale;
      if (fx && Math.abs(v.opacity - s.opacity) > 5e-4) k.opacity = clamp(v.opacity, 0, 1);
      if ((v.visible === 'yes') !== s.visible) k.visible = v.visible === 'yes';
      k.easing = v.easing;
      if (Number.isFinite(v.t)) k.t = r3(clamp(v.t, 0, this.project.duration));
      o.keyframes = o.keyframes.filter(x => x === k || Math.abs(x.t - k.t) > 1e-3).sort((a, b) => a.t - b.t);
      this.selObjKey = { id, t: k.t };
      this.host.commit(`${o.name}: edited movement point`);
    }, cx, cy);
  }

  // ---------------------------------------------------------------- editors
  warpMenu(t, cx, cy) {
    const p = this.project;
    showMenu(WARP_PRESETS.map(pr => ({
      label: `+ ${pr.name}  (people ${pr.storyScale}× · camera ${pr.camScale}×)`,
      action: () => {
        const t0 = r3(clamp(this.snapScrub(t), 0, p.duration - 0.2));
        const w = { id: 'w_' + Date.now(), name: pr.name, t0, t1: r3(clamp(t0 + pr.len, t0 + 0.2, p.duration)), storyScale: pr.storyScale, camScale: pr.camScale, blend: 0.25 };
        p.timeWarps = p.timeWarps || []; p.timeWarps.push(w); p.timeWarps.sort((a, b) => a.t0 - b.t0);
        this.host.commit(`Added ${pr.name} ${w.t0}–${w.t1}s`);
      },
    })), cx, cy);
  }

  rigMenu(reg, cx, cy) {
    const p = this.project;
    const items = Object.entries(RIGS).map(([id, r]) => ({
      label: `${reg.rig === id ? '● ' : '   '}${r.name}`,
      action: () => { reg.rig = id; delete reg.shake; this.host.commit(`Rig region → ${r.name}`); },
    }));
    const sh = reg.shake?.enabled ?? RIGS[reg.rig]?.shake?.enabled;
    items.push({ sep: true });
    items.push({ label: sh ? 'Disable shake in region' : 'Enable shake in region', action: () => { reg.shake = { ...(reg.shake || {}), enabled: !sh, intensity: reg.shake?.intensity ?? Math.max(0.12, RIGS[reg.rig]?.shake?.intensity || 0.2) }; this.host.commit(`Shake ${!sh ? 'on' : 'off'} in region`); } });
    for (const v of [0.1, 0.25, 0.45]) items.push({ label: `   Shake intensity ${Math.round(v * 100)}%`, action: () => { reg.shake = { ...(reg.shake || {}), enabled: true, intensity: v }; this.host.commit(`Region shake ${Math.round(v * 100)}%`); } });
    items.push({ sep: true });
    const curTrack = Object.prototype.hasOwnProperty.call(reg, 'track') ? reg.track : undefined;
    items.push({ label: `${curTrack === undefined ? '✓ ' : '   '}Track: global setting`, action: () => { delete reg.track; this.host.commit('Region tracking → global'); } });
    items.push({ label: `${curTrack === null ? '✓ ' : '   '}Track: free aim (keys)`, action: () => { reg.track = null; this.host.commit('Region free aim'); } });
    for (const o of p.objects.filter(x => x.kind === 'pill')) {
      items.push({ label: `${curTrack === o.id ? '✓ ' : '   '}Track: ${o.name}`, action: () => { reg.track = o.id; this.host.commit(`Region tracks ${o.name}`); } });
    }
    items.push({ sep: true });
    items.push({ label: 'Remove rig region (use global rig)', danger: true, action: () => { p.rigRegions.splice(p.rigRegions.indexOf(reg), 1); this.host.commit('Removed rig region'); } });
    showMenu(items, cx, cy);
  }

  editKey(k0, cx, cy) {
    const t0 = k0.t;
    const fresh = () => this.project.keyframes.find(x => Math.abs(x.t - t0) < 1e-4) || (this.project.keyframes.includes(k0) ? k0 : null);
    const k = k0;
    showForm(`Camera key @ ${k.t.toFixed(3)}s`, [
      { id: 't', label: 'Time (s)', value: k.t, step: 1 / this.fps() },
      { id: 'pos', label: 'Position X Y Z', value: k.pos, vec: true },
      { id: 'aim', label: 'Aim X Y Z', value: k.aim, vec: true },
      { id: 'lens', label: 'Focal length (mm)', value: k.lens, step: 1 },
      { id: 'aperture', label: 'Aperture (f/)', value: k.aperture ?? 2.8, step: 0.1 },
      { id: 'focusDist', label: 'Focus (m, blank = auto)', value: k.focusDist ?? '', step: 0.05, allowBlank: true },
      { id: 'roll', label: 'Roll (°)', value: k.roll || 0, step: 1 },
      { id: 'easing', label: 'Easing → next key', value: k.easing || 'catmull', options: EASING_LABELS },
    ], (v) => {
      const k = fresh();
      if (!k) return this.host.toast?.('That key no longer exists');
      Object.assign(k, {
        t: r3(clamp(v.t, 0, this.project.duration)), pos: v.pos, aim: v.aim, lens: clamp(v.lens, 8, 300),
        aperture: clamp(v.aperture, 1.2, 22), focusDist: v.focusDist === '' || v.focusDist == null ? null : Math.max(0.15, v.focusDist),
        roll: clamp(v.roll, -180, 180), easing: v.easing,
      });
      this.project.keyframes.sort((a, b) => a.t - b.t);
      this.host.commit(`Edited key @ ${k.t.toFixed(2)}s`);
    }, cx, cy);
  }

  editWarp(w, cx, cy) {
    showForm('3-Clock speed warp', [
      { id: 'name', label: 'Name', value: w.name, text: true },
      { id: 't0', label: 'Start (s)', value: w.t0, step: 0.05 },
      { id: 't1', label: 'End (s)', value: w.t1, step: 0.05 },
      { id: 'storyScale', label: 'People speed ×', value: w.storyScale, step: 0.01 },
      { id: 'camScale', label: 'Camera speed ×', value: w.camScale, step: 0.01 },
      { id: 'blend', label: 'Ease in/out (s)', value: w.blend ?? 0.25, step: 0.05 },
    ], (v) => {
      w = this.project.timeWarps.find(x => x.id === w.id) || w;
      Object.assign(w, { name: v.name || w.name, t0: r3(clamp(v.t0, 0, this.project.duration)), t1: r3(clamp(Math.max(v.t1, v.t0 + 0.1), 0, this.project.duration)),
        storyScale: clamp(v.storyScale, 0, 8), camScale: clamp(v.camScale, 0, 8), blend: clamp(v.blend, 0, 2) });
      this.host.commit(`Edited ${w.name}`);
    }, cx, cy);
  }

  editNote(n, cx, cy) {
    showForm('Beat / dialogue note', [
      { id: 'text', label: 'Action / "quoted dialogue"', value: n.text, textarea: true, pacing: [n.t0, n.t1] },
      { id: 't0', label: 'Start (s)', value: n.t0, step: 0.05 },
      { id: 't1', label: 'End (s)', value: n.t1, step: 0.05 },
    ], (v) => {
      const ni = this.project.notes.findIndex(x => x.t0 === n.t0 && x.text === n.text);
      if (ni >= 0) n = this.project.notes[ni];
      Object.assign(n, { text: v.text, t0: r3(clamp(v.t0, 0, this.project.duration)), t1: r3(clamp(Math.max(v.t1, v.t0 + 0.1), 0, this.project.duration)) });
      this.project.notes.sort((a, b) => a.t0 - b.t0);
      this.host.commit('Edited beat');
    }, cx, cy);
  }

  editCue(o, cx, cy) {
    showForm(`VFX cue: ${o.name}`, [
      { id: 'cueStart', label: 'Visible from (s)', value: o.cueStart ?? 0, step: 1 / this.fps() },
      { id: 'cueEnd', label: 'Visible until (s)', value: o.cueEnd ?? 0.3, step: 1 / this.fps() },
    ], (v) => { o = this.project.objects.find(x => x.id === o.id) || o; o.cueStart = r3(v.cueStart); o.cueEnd = r3(Math.max(v.cueEnd, v.cueStart + 1 / this.fps())); this.host.commit('Retimed VFX cue'); }, cx, cy);
  }

  // ---------------------------------------------------------------- markers
  addMarker(t, label) {
    const p = this.project;
    p.markers = p.markers || [];
    const tt = r3(clamp(t, 0, p.duration));
    let m = p.markers.find(x => Math.abs(x.t - tt) < 1e-3);
    if (!m) {
      m = { t: tt, label: label ?? `M${p.markers.length + 1}`, color: MARKER_COLORS[p.markers.length % MARKER_COLORS.length] };
      p.markers.push(m); p.markers.sort((a, b) => a.t - b.t);
      this.host.commit(`Marker "${m.label}" @ ${tt.toFixed(2)}s`);
    }
    return m;
  }
  /** Jump to the previous (-1) / next (+1) marker from the playhead. Returns the marker or null. */
  jumpMarker(dir) {
    const ms = (this.project.markers || []).slice().sort((a, b) => a.t - b.t);
    const now = this.host.currentT();
    const m = dir > 0 ? ms.find(x => x.t > now + 1e-3) : ms.slice().reverse().find(x => x.t < now - 1e-3);
    if (m) { this.host.seek(m.t); this.ensureVisible(m.t); }
    return m || null;
  }
  editMarker(m0, cx, cy) {
    const t0 = m0.t;
    showForm('Marker / bookmark', [
      { id: 'label', label: 'Label', value: m0.label || '', text: true },
      { id: 't', label: 'Time (s)', value: m0.t, step: 1 / this.fps() },
      { id: 'color', label: 'Colour', value: m0.color || MARKER_COLORS[0], options: Object.fromEntries(MARKER_COLORS.map((c, i) => [c, MARKER_NAMES[i]])) },
    ], (v) => {
      const m = (this.project.markers || []).find(x => Math.abs(x.t - t0) < 1e-4) || m0;
      Object.assign(m, { label: v.label.slice(0, 40), t: r3(clamp(v.t, 0, this.project.duration)), color: v.color });
      this.project.markers.sort((a, b) => a.t - b.t);
      this.host.commit(`Edited marker "${m.label}"`);
    }, cx, cy);
  }

  // ---------------------------------------------------------------- key ops
  selectedOrPrimary() {
    if (this.selKeys.size) return [...this.selKeys].filter(k => this.project.keyframes.includes(k));
    const k = this.project.keyframes[this.host.selectedKey?.() ?? -1];
    return k ? [k] : [];
  }
  copyKeys() {
    const ks = this.selectedOrPrimary().sort((a, b) => a.t - b.t);
    if (!ks.length) return false;
    this.clipboard = ks.map(k => ({ ...structuredClone(k), t: k.t - ks[0].t }));
    this.host.toast?.(`Copied ${ks.length} key${ks.length > 1 ? 's' : ''}`);
    return true;
  }
  pasteKeys() {
    if (!this.clipboard) return false;
    const p = this.project, base = this.host.currentT();
    const added = [];
    for (const c of this.clipboard) {
      const t = r3(clamp(base + c.t, 0, p.duration));
      p.keyframes = p.keyframes.filter(k => Math.abs(k.t - t) > 1e-3);
      const k = { ...structuredClone(c), t };
      p.keyframes.push(k); added.push(k);
    }
    p.keyframes.sort((a, b) => a.t - b.t);
    this.selKeys = new Set(added);
    this.host.commit(`Pasted ${added.length} key${added.length > 1 ? 's' : ''}`);
    return true;
  }
  deleteSelectedKeys() {
    if (this.selObjKey) return this.deleteObjectPoint();
    const p = this.project;
    const ks = this.selectedOrPrimary();
    if (!ks.length) return false;
    if (p.keyframes.length - ks.length < 1) { this.host.toast?.('A shot needs at least one camera key'); return false; }
    p.keyframes = p.keyframes.filter(k => !ks.includes(k));
    this.selKeys.clear();
    this.host.selectKey(Math.max(0, Math.min(p.keyframes.length - 1, this.host.selectedKey?.() ?? 0)));
    this.host.commit(`Deleted ${ks.length} key${ks.length > 1 ? 's' : ''}`);
    return true;
  }
  resetSelection() { this.selKeys.clear(); this.selObjKey = null; this.selShot = -1; this.dirty = true; }
}

// ============================================================================
// Floating UI (context menu + mini forms) — no blocking alert/prompt/confirm
// ============================================================================
let floating = null;
export function closeFloating() { if (floating) { floating.remove(); floating = null; } }
window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeFloating(); });
window.addEventListener('pointerdown', (e) => { if (floating && !floating.contains(e.target)) closeFloating(); }, true);

function place(el, cx, cy) {
  document.body.appendChild(el);
  const r = el.getBoundingClientRect();
  el.style.left = `${clamp(cx, 4, window.innerWidth - r.width - 4)}px`;
  el.style.top = `${clamp(cy - (cy + r.height > window.innerHeight - 4 ? r.height : 0), 4, window.innerHeight - r.height - 4)}px`;
}

export function showMenu(items, cx, cy) {
  closeFloating();
  const m = document.createElement('div');
  m.className = 'fz-menu';
  for (const it of items) {
    if (it.sep) { const s = document.createElement('div'); s.className = 'fz-menu-sep'; m.appendChild(s); continue; }
    const b = document.createElement('button');
    b.className = 'fz-menu-item' + (it.danger ? ' danger' : '') + (it.disabled ? ' disabled' : '');
    b.textContent = it.label;
    if (!it.disabled) b.addEventListener('click', () => { closeFloating(); it.action(); });
    m.appendChild(b);
  }
  floating = m;
  place(m, cx, cy);
  return m;
}

export const MARKER_COLORS = ['#f5c542', '#4fd1c5', '#f97373', '#a78bfa', '#7ee2b8', '#ffffff'];
const MARKER_NAMES = ['Amber', 'Teal', 'Red', 'Violet', 'Mint', 'White'];

export function showForm(title, fields, onApply, cx, cy) {
  closeFloating();
  const f = document.createElement('form');
  f.className = 'fz-form';
  f.noValidate = true;   // step attrs are nudge hints only — never block Apply on 'step mismatch'
  f.innerHTML = '<div class="fz-form-title"></div>';
  f.firstChild.textContent = title;   // may hold user text
  const inputs = {};
  for (const fd of fields) {
    const row = document.createElement('label');
    row.className = 'fz-form-row' + (fd.textarea ? ' wide' : '');
    row.innerHTML = `<span>${fd.label}</span>`;
    let el;
    if (fd.options) {
      el = document.createElement('select');
      for (const [v, l] of Object.entries(fd.options)) { const o = document.createElement('option'); o.value = v; o.textContent = l; el.appendChild(o); }
      el.value = fd.value;
    } else if (fd.textarea) {
      el = document.createElement('textarea'); el.value = fd.value; el.rows = 3;
    } else if (fd.vec) {
      el = document.createElement('div'); el.className = 'fz-vec';
      el._inputs = fd.value.map((v) => { const i = document.createElement('input'); i.type = 'number'; i.step = '0.05'; i.value = +(+v).toFixed(3); el.appendChild(i); return i; });
    } else {
      el = document.createElement('input');
      el.type = fd.text ? 'text' : 'number';
      if (!fd.text) el.step = String(fd.step ?? 0.1);
      el.value = fd.value;
    }
    el.dataset.field = fd.id;
    row.appendChild(el);
    if (fd.pacing) {
      const badge = document.createElement('em'); badge.className = 'fz-pace';
      const upd = () => {
        const t0 = Number(inputs.t0?.value ?? fd.pacing[0]), t1 = Number(inputs.t1?.value ?? fd.pacing[1]);
        const ds = dialogueStats(el.value, t0, t1);
        badge.textContent = ds.words ? `${ds.words} spoken words · ${ds.wps.toFixed(1)} w/s (natural ≈ 2.5) · needs ≥ ${ds.needed.toFixed(1)}s` : 'Put dialogue in "quotes" to check pacing (~2.5 words/sec)';
        badge.classList.toggle('bad', ds.words > 0 && ds.wps > 3.0);
      };
      el.addEventListener('input', upd); setTimeout(upd, 0);
      f._paceUpd = upd;
      row.appendChild(badge);
    }
    inputs[fd.id] = el;
    f.appendChild(row);
  }
  const bar = document.createElement('div');
  bar.className = 'fz-form-bar';
  bar.innerHTML = '<button type="button" class="btn btn-xs" data-act="cancel">Cancel</button><button type="submit" class="btn btn-primary btn-xs">Apply</button>';
  f.appendChild(bar);
  bar.querySelector('[data-act=cancel]').addEventListener('click', closeFloating);
  for (const k of ['t0', 't1']) inputs[k]?.addEventListener('input', () => f._paceUpd?.());
  f.addEventListener('submit', (e) => {
    e.preventDefault();
    const v = {};
    for (const fd of fields) {
      const el = inputs[fd.id];
      if (fd.vec) v[fd.id] = el._inputs.map(i => +(+i.value).toFixed(3));
      else if (fd.text || fd.textarea || fd.options) v[fd.id] = el.value;
      else if (fd.allowBlank && el.value.trim() === '') v[fd.id] = '';
      else v[fd.id] = Number(el.value);
    }
    closeFloating();
    onApply(v);
  });
  f.addEventListener('keydown', (e) => { e.stopPropagation(); if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); f.requestSubmit(); return; } if (e.key === 'Escape') closeFloating(); });
  floating = f;
  place(f, cx, cy);
  setTimeout(() => f.querySelector('input,textarea,select')?.focus(), 0);
  return f;
}

function fitText(ctx, text, w) {
  let s = String(text);
  if (ctx.measureText(s).width <= w) return s;
  while (s.length > 1 && ctx.measureText(s + '…').width > w) s = s.slice(0, -1);
  return s + '…';
}
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
