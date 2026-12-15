// Morphist Previs — framing: where things sit in the picture (in % of the frame, and in words), and the other way round:
// which camera puts them there. Used by Claude's tools, the still overlay and the score in the window.
import { evaluateCameraAt, cameraUpAt, sensorGate, norm3, sub3, dot3, len3, isHero, clamp } from './camera_engine.js';
import { evaluateObject } from './object_engine.js';
import { evaluateClocks } from './clocks.js';
import { anchorPoint } from './actions.js';
import { personParts } from './body.js';

const DEG = 180 / Math.PI, cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const r1 = (v) => +v.toFixed(1);

/** Projector for a camera { pos, aim, lens, roll? }: world point → { x, y (% from the left / top), z (metres along the lens axis) } */
export function projector(project, cam, up = [0, 1, 0]) {
  const g = sensorGate(project), tx = g.width / (2 * cam.lens), ty = g.height / (2 * cam.lens), f = norm3(sub3(cam.aim, cam.pos));
  let r = norm3(cross(f, Math.abs(dot3(f, up)) > 0.9995 ? [0, 0, -1] : up)), u = cross(r, f);
  if (cam.roll) { const a = cam.roll / DEG, c = Math.cos(a), s = Math.sin(a); [r, u] = [r.map((v, i) => v * c + u[i] * s), u.map((v, i) => v * c - r[i] * s)]; }
  return (p) => { const d = sub3(p, cam.pos), z = dot3(d, f), k = Math.max(z, 1e-4); return { x: 50 + 50 * dot3(d, r) / (k * tx), y: 50 - 50 * dot3(d, u) / (k * ty), z }; };
}
export function projectorAt(project, t) { const st = evaluateCameraAt(project, t, false); return Object.assign(projector(project, st, cameraUpAt(project, t, st)), { st }); }

/** Points that span an object, in world space: its top and bottom (turning with it) and its sides. */
function spanPoints(o, s) {
  const [w, h, d] = (o.size || [1, 1, 1]).map(v => v * (s.scale ?? 1)), [rx, ry, rz] = s.rot.map(v => v / DEG), mid = [s.pos[0], s.pos[1] + (o.anchor === 'center' || (o.kind === 'cue' && !o.shape) ? 0 : h / 2), s.pos[2]], out = [];
  for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) {
    let x = a * w / 2, y = b * h / 2, z = c * d / 2, C = Math.cos(rz), S = Math.sin(rz);
    if (o.kind === 'pill' || o.kind === 'cylinder' || o.kind === 'sphere') { x *= 0.72; z *= 0.72; }
    [x, y] = [x * C - y * S, x * S + y * C]; C = Math.cos(rx); S = Math.sin(rx); [y, z] = [y * C - z * S, y * S + z * C]; C = Math.cos(ry); S = Math.sin(ry); [x, z] = [x * C + z * S, -x * S + z * C];
    out.push([mid[0] + x, mid[1] + y, mid[2] + z]);
  }
  return out;
}
/** Box of an object in the picture: { x, y (middle), w, h (% of the frame), z } or null when it is behind the camera. */
export function frameBox(project, o, s, proj) {
  const P = spanPoints(o, s).map(proj); if (P.some(p => p.z < 0.03)) return null;
  const xs = P.map(p => p.x), ys = P.map(p => p.y), a = Math.min(...xs), b = Math.max(...xs), c = Math.min(...ys), d = Math.max(...ys);
  return { x: (a + b) / 2, y: (c + d) / 2, w: b - a, h: d - c, z: proj([s.pos[0], s.pos[1] + (o.size?.[1] || 1) / 2, s.pos[2]]).z };
}

const place = (x) => (x < 30 ? 'frame left' : x < 44 ? 'left of centre' : x <= 56 ? 'centre' : x <= 70 ? 'right of centre' : 'frame right');
/** What the viewer sees at t: [{ id, name, text, across, down, tall, headDown?, distance }], biggest first. */
export function framingReport(project, t) {
  const proj = projectorAt(project, t), st = proj.st, storyT = st.clocks.storyT, out = [];
  for (const o of project.objects || []) {
    if (!(isHero(o) || (o.kind === 'cylinder' && Math.max(...o.size) < 0.6)) || o.kind === 'light') continue;
    const s = evaluateObject(o, storyT, project.duration); if (!s.visible) continue;
    const b = frameBox(project, o, s, proj); if (!b) continue;
    const seen = b.x + b.w / 2 > 0 && b.x - b.w / 2 < 100 && b.y + b.h / 2 > 0 && b.y - b.h / 2 < 100;
    const e = { id: o.id, name: o.name, across: Math.round(b.x), down: Math.round(b.y), tall: Math.round(b.h), wide: Math.round(b.w), distance: +len3(sub3(s.pos.map((v, i) => v + (i === 1 ? o.size[1] / 2 : 0)), st.pos)).toFixed(2) };
    if (!seen) { out.push({ ...e, inFrame: false, text: `${o.name}: out of frame` }); continue; }
    if (o.kind === 'pill' && o.size[1] > 0.9) {
      const parts = personParts(o), y = s.rot[1] / DEG, at = (q) => [s.pos[0] + q[0] * Math.cos(y) + q[2] * Math.sin(y), s.pos[1] + q[1], s.pos[2] - q[0] * Math.sin(y) + q[2] * Math.cos(y)], h = proj(at(parts.points.face));
      const toCam = norm3([st.pos[0] - s.pos[0], 0, st.pos[2] - s.pos[2]]), face = Math.acos(clamp(toCam[0] * Math.sin(y) + toCam[2] * Math.cos(y), -1, 1)) * DEG;
      const view = face < 35 ? 'face to camera' : face < 75 ? 'three-quarter face' : face < 110 ? 'profile' : face < 150 ? 'three-quarter back' : 'from behind';
      Object.assign(e, { across: Math.round(h.x), headDown: Math.round(h.y), view });
      out.push({ ...e, inFrame: true, text: `${o.name}: ${place(h.x)}, ${Math.round(h.x)}% across, head at ${Math.round(h.y)}% down, ${view}` });
    } else out.push({ ...e, inFrame: true, text: `${o.name}: ${place(b.x)}, ${Math.round(b.x)}% across, ${Math.round(b.y)}% down, ${Math.round(b.h)}% of the frame height` });
  }
  return out.sort((a, b) => (b.inFrame ? b.tall : -1) - (a.inFrame ? a.tall : -1));
}

/**
 * Size and place in frame against wanted numbers (all % of the frame): [{ t, object, across?, down?, tall?, wide?, tolerance? }].
 * For checking a shot against the numbers of a reference analysis ("the car fills 94 % of the width").
 */
export function checkFraming(project, targets) {
  return targets.map(g => {
    const o = (project.objects || []).find(x => x.id === g.object); if (!o) return { ...g, ok: false, text: `there is no object "${g.object}"` };
    const proj = projectorAt(project, g.t ?? 0), s = evaluateObject(o, proj.st.clocks.storyT, project.duration), b = s.visible ? frameBox(project, o, s, proj) : null;
    if (!b) return { ...g, ok: false, text: `${o.name} is not in the picture at ${g.t ?? 0}s` };
    const tol = g.tolerance ?? 3, got = { across: b.x, down: b.y, tall: b.h, wide: b.w }, off = [];
    for (const k of ['across', 'down', 'tall', 'wide']) if (g[k] != null && Math.abs(got[k] - g[k]) > tol) off.push(`${k} ${Math.round(got[k])}% (wanted ${g[k]})`);
    const now = Object.fromEntries(Object.entries(got).map(([k, v]) => [k, Math.round(v)]));
    return { ...g, ok: !off.length, measured: now, text: off.length ? `${o.name} at ${g.t ?? 0}s: ${off.join(', ')}` : `${o.name} at ${g.t ?? 0}s: on target` };
  });
}

/**
 * Put an object where it should be in the picture, with the camera left alone: across % (left to right) and tall % of the
 * frame height; it keeps its height above the ground, so "down" follows from the camera. Returns the base position.
 */
export function placeInFrame(project, o, t, { across = 50, tall = null, wide = null }) {
  const proj = projectorAt(project, t), st = proj.st, sT = st.clocks.storyT, s0 = evaluateObject(o, sT, project.duration), y0 = s0.pos[1];
  const f = norm3(sub3(st.aim, st.pos)), flat = norm3([f[0], 0, f[2]]), side = [-flat[2], 0, flat[0]];
  let depth = Math.max(0.5, len3(sub3(s0.pos, st.pos))), lat = 0;
  const at = () => [st.pos[0] + flat[0] * depth + side[0] * lat, y0, st.pos[2] + flat[2] * depth + side[2] * lat];
  for (let i = 0; i < 60; i++) {
    const b = frameBox(project, o, { ...s0, pos: at() }, proj); if (!b) { depth *= 1.15; continue; }
    const size = tall != null ? b.h / tall : wide != null ? b.w / wide : 1;
    depth = clamp(depth * size ** 0.7, 0.3, 400);
    lat -= ((b.x - across) / 50) * Math.max(0.1, b.z) * sensorGate(project).width / (2 * st.lens);   // screen % back to metres at that depth
    if (Math.abs(b.x - across) < 0.3 && Math.abs(size - 1) < 0.004) break;
  }
  const pos = at(), b = frameBox(project, o, { ...s0, pos }, proj);
  const miss = !b || Math.abs(b.x - across) > 2 || (tall != null && Math.abs(b.h - tall) > 2) || (wide != null && Math.abs(b.w - wide) > 2);
  return { pos, reached: !miss, across: b ? Math.round(b.x) : null, down: b ? Math.round(b.y) : null, tall: b ? Math.round(b.h) : null, wide: b ? Math.round(b.w) : null };
}

// ---------------------------------------------------------------------------
// The other way round: solve the camera
// ---------------------------------------------------------------------------
const aimOf = (v) => { const p = v[4] / DEG, y = v[3] / DEG; return [v[0] + Math.sin(y) * Math.cos(p), v[1] + Math.sin(p), v[2] + Math.cos(y) * Math.cos(p)]; };
const SIDES = { front: [0, 60], back: [180, 60], left: [90, 80], right: [-90, 80], 'front-left': [45, 45], 'front-right': [-45, 45], 'back-left': [135, 45], 'back-right': [-135, 45] };
export const SIDE_NAMES = Object.keys(SIDES);
const near = (d) => ((d + 180) % 360 + 360) % 360 - 180;

/**
 * targets: [{ object | point, x, y, heightPct? }] in % of the frame (object = id or "id.part"; heightPct = how tall the whole object is).
 * opts: { camHeight: [min, max], distance: [min, max], side, mustSeeFace: personId, lens: mm | [min, max], moveProp: objectId, reach: "person.hand_L", start: camera }
 * Returns { camera, prop?, errors: [{ target, x, y, heightPct, off }], worst, ok }.
 */
export function solveFraming(project, t, targets, opts = {}) {
  const storyT = evaluateClocks(project, t).storyT, dur = project.duration, objs = project.objects || [];
  const now = opts.start || evaluateCameraAt(project, t, false), T = targets.map((g) => {
    const id = typeof g.object === 'string' ? g.object : null, o = id && (objs.find(x => x.id === id) || objs.find(x => id.startsWith(`${x.id}.`))), p = g.point || (id && anchorPoint(project, id, storyT));
    if (!p) throw new Error(`There is nothing called "${g.object}" in the scene`);
    const whole = o && o.id === id && o.kind !== 'pill' ? null : p;   // a whole prop is judged by its box, a person or a part by a point
    return { ...g, o, p, whole, s: o ? evaluateObject(o, storyT, dur) : null, base: p };
  });
  const mover = opts.moveProp ? objs.find(o => o.id === opts.moveProp) : null, [l0, l1] = Array.isArray(opts.lens) ? opts.lens : opts.lens ? [opts.lens, opts.lens] : [null, null], freeLens = Array.isArray(opts.lens) && l1 - l0 > 0.01;
  const who = objs.find(o => o.id === opts.mustSeeFace) || (opts.side && (T.find(g => g.o?.kind === 'pill')?.o || objs.find(o => o.kind === 'pill'))) || T.find(g => g.o?.kind === 'pill')?.o || null, body = who ? evaluateObject(who, storyT, dur) : null;
  const hand = opts.reach ? anchorPoint(project, opts.reach.replace(/hand_?/i, 'shoulder_'), storyT) : null, arm = opts.reach ? personParts(objs.find(o => opts.reach.startsWith(`${o.id}.`)) || {}).armLen : 0;
  const lensOf = (v) => (freeLens ? Math.exp(v[5]) : opts.lens && !Array.isArray(opts.lens) ? opts.lens : l0 ?? now.lens), off = (v) => (mover ? v.slice(freeLens ? 6 : 5, freeLens ? 9 : 8) : [0, 0, 0]);
  const shifted = (g, d) => (mover && g.o === mover ? g.p.map((v, i) => v + d[i]) : g.p);
  const measure = (v) => {
    const proj = projector(project, { pos: v.slice(0, 3), aim: aimOf(v), lens: lensOf(v) }), d = off(v);
    return T.map((g) => {
      const q = proj(shifted(g, d)), s = g.s && (mover && g.o === mover ? { ...g.s, pos: g.s.pos.map((x, i) => x + d[i]) } : g.s), b = g.o && (g.heightPct || !g.whole) ? frameBox(project, g.o, s, proj) : null;
      return { x: !g.whole && b ? b.x : q.x, y: !g.whole && b ? b.y : q.y, z: q.z, h: b?.h ?? null };
    });
  };
  const residuals = (v) => {
    const out = [];
    measure(v).forEach((m, i) => {
      const g = T[i], behind = m.z < 0.1 ? (0.1 - m.z) * 100 + 60 : 0;
      out.push(g.x == null ? 0 : behind || (m.x - g.x), g.y == null ? 0 : behind || (m.y - g.y), g.heightPct ? (m.h === null ? 60 : (m.h - g.heightPct) * 1.0) : 0);
    });
    const band = (x, a, b, k) => (x < a ? (x - a) * k : x > b ? (x - b) * k : 0), pos = v.slice(0, 3);
    if (opts.camHeight) out.push(band(pos[1], opts.camHeight[0] + 0.004, opts.camHeight[1] - 0.004, 250)); else out.push(band(pos[1], 0.08, 60, 100));
    const c = T[0].p; if (opts.distance) out.push(band(len3(sub3(pos, c)), opts.distance[0], opts.distance[1], 120));
    if (body) {
      const az = near(Math.atan2(pos[0] - body.pos[0], pos[2] - body.pos[2]) * DEG - body.rot[1]);
      if (opts.side && SIDES[opts.side]) { const d = near(az - SIDES[opts.side][0]); out.push(band(d, -SIDES[opts.side][1], SIDES[opts.side][1], 1.5)); }
      if (opts.mustSeeFace) out.push(band(az, -72, 72, 1.5));
      const gap = Math.hypot(pos[0] - body.pos[0], pos[2] - body.pos[2]); if (pos[1] < who.size[1] + 0.2) out.push(band(gap, 0.4, 1e9, 120));
    }
    if (freeLens) out.push(band(Math.exp(v[5]), l0, l1, 10), (v[5] - Math.log(now.lens)) * 0.02);
    if (mover) { const d = off(v); out.push(d[0] * 0.15, d[1] * 0.15, d[2] * 0.15); if (hand) { const q = shifted({ o: mover, p: anchorPoint(project, mover.id, storyT) }, d); out.push(band(len3(sub3(q, hand)), 0.12, arm * 0.97, 250)); if (body) { const ry = -body.rot[1] / DEG, e = sub3(q, body.pos), fz = -e[0] * Math.sin(-ry) * -1 + e[2] * Math.cos(ry); out.push(band(fz, 0.08, 9, 60)); } } }
    out.push((v[4]) * 0.004);   // of two equal answers, the more level one
    return out;
  };
  const cost = (r) => r.reduce((s, x) => s + x * x, 0);
  const solve = (v0) => {   // damped least squares with a numeric slope
    let v = [...v0], r = residuals(v), c = cost(r), lam = 1e-2;
    const step = [1e-4, 1e-4, 1e-4, 1e-3, 1e-3, ...(freeLens ? [1e-4] : []), ...(mover ? [1e-4, 1e-4, 1e-4] : [])], n = v.length;
    for (let it = 0; it < 60 && c > 1e-6; it++) {
      const J = step.map((h, j) => { const w = [...v]; w[j] += h; return residuals(w).map((x, i) => (x - r[i]) / h); });
      const A = J.map((a) => J.map((b) => a.reduce((s, x, i) => s + x * b[i], 0))), g = J.map((a) => a.reduce((s, x, i) => s + x * r[i], 0));
      let better = false;
      for (let k = 0; k < 8 && !better; k++) {
        const d = linear(A.map((row, i) => row.map((x, j) => (i === j ? x * (1 + lam) + 1e-9 : x))), g);
        if (!d) { lam *= 10; continue; }
        const w = v.map((x, i) => x - d[i]), rw = residuals(w), cw = cost(rw);
        if (cw < c) { const gain = c - cw; v = w; r = rw; c = cw; lam = Math.max(1e-9, lam / 5); better = true; if (gain < 1e-10) it = 1e9; } else lam *= 6;
      }
      if (!better) break;
    }
    return { v, c, n };
  };
  const centre = [0, 1, 2].map(i => T.reduce((s, g) => s + g.p[i], 0) / T.length), gate = sensorGate(project), starts = [], L0 = l0 ? Math.sqrt(l0 * l1) : now.lens;
  const ruler = T.find(g => g.heightPct && g.o), dist = ruler ? ruler.o.size[1] / (ruler.heightPct / 100 * gate.height / L0) : opts.distance ? (opts.distance[0] + opts.distance[1]) / 2 : Math.max(0.5, len3(sub3(now.pos, centre)));
  const from = (pos, aim, lens) => { const d = sub3(aim, pos); return [...pos, Math.atan2(d[0], d[2]) * DEG, Math.atan2(d[1], Math.hypot(d[0], d[2])) * DEG, ...(freeLens ? [Math.log(lens)] : []), ...(mover ? [0, 0, 0] : [])]; };
  starts.push(from(now.pos, now.aim, clamp(now.lens, l0 ?? 8, l1 ?? 300)));
  const heights = opts.camHeight ? [(opts.camHeight[0] + opts.camHeight[1]) / 2] : [centre[1], centre[1] - dist * 0.4, centre[1] + dist * 0.4];
  for (let a = 0; a < 360; a += 30) for (const y of heights) for (const k of [0.8, 1.3]) starts.push(from([centre[0] + Math.sin(a / DEG) * dist * k, Math.max(0.1, y), centre[2] + Math.cos(a / DEG) * dist * k], centre, L0));
  let best = null;
  for (const s of starts) { const r = solve(s); const far = len3(sub3(r.v.slice(0, 3), now.pos)) * 1e-4; if (!best || r.c + far < best.c + best.far - 1e-9) best = { ...r, far }; }
  const m = measure(best.v), d = off(best.v), errors = T.map((g, i) => {
    const e = { target: g.object || g.point, ...(g.x != null ? { x: r1(m[i].x), wantedX: g.x } : {}), ...(g.y != null ? { y: r1(m[i].y), wantedY: g.y } : {}), ...(g.heightPct ? { heightPct: r1(m[i].h ?? 0), wantedHeightPct: g.heightPct } : {}) };
    return { ...e, off: r1(Math.max(g.x != null ? Math.abs(m[i].x - g.x) : 0, g.y != null ? Math.abs(m[i].y - g.y) : 0, g.heightPct ? Math.abs((m[i].h ?? 0) - g.heightPct) : 0)) };
  });
  const pos = best.v.slice(0, 3), worst = Math.max(...errors.map(e => e.off)), dir = sub3(aimOf(best.v), pos), k = Math.max(0.3, len3(sub3(centre, pos))), broken = residuals(best.v).slice(T.length * 3).some(x => Math.abs(x) > 2.5);
  return { camera: { pos: pos.map(v => +v.toFixed(4)), aim: pos.map((v, i) => +(v + dir[i] * k).toFixed(4)), lens: +lensOf(best.v).toFixed(1) }, ...(mover ? { prop: { id: mover.id, moveBy: d.map(v => +v.toFixed(4)) } } : {}), errors, worst, constraintsMet: !broken, ok: worst <= 2 && !broken };
}
function linear(A, b) {   // Gauss with pivoting
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let i = 0; i < n; i++) {
    let p = i; for (let j = i + 1; j < n; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j;
    if (Math.abs(M[p][i]) < 1e-14) return null; [M[i], M[p]] = [M[p], M[i]];
    for (let j = i + 1; j < n; j++) { const f = M[j][i] / M[i][i]; for (let k = i; k <= n; k++) M[j][k] -= f * M[i][k]; }
  }
  const x = new Array(n); for (let i = n - 1; i >= 0; i--) { let s = M[i][n]; for (let k = i + 1; k < n; k++) s -= M[i][k] * x[k]; x[i] = s / M[i][i]; }
  return x;
}

/** How well the camera at t matches the targets pinned to a still: 0–100, or null without targets. */
export function matchScore(project, still, t) {
  if (!still?.targets?.length) return null;
  const proj = projectorAt(project, t), storyT = proj.st.clocks.storyT; let sum = 0, n = 0;
  for (const g of still.targets) {
    const o = (project.objects || []).find(x => x.id === g.object), p = g.point || anchorPoint(project, g.object, storyT); if (!p) continue;
    const b = o && o.kind !== 'pill' ? frameBox(project, o, evaluateObject(o, storyT, project.duration), proj) : null, q = b || proj(p);
    if (g.x != null) { sum += Math.abs(q.x - g.x); n++; } if (g.y != null) { sum += Math.abs(q.y - g.y); n++; } if (g.heightPct) { const h = b || (o && frameBox(project, o, evaluateObject(o, storyT, project.duration), proj)); sum += h ? Math.abs(h.h - g.heightPct) : 50; n++; }
  }
  return n ? Math.max(0, Math.round(100 - sum / n * 2)) : null;
}

// ---------------------------------------------------------------------------
// Placing the camera in film words
// ---------------------------------------------------------------------------
/** Part of a person (fraction of the height) that fills the frame, and how much of the frame it fills. */
export const SHOT_SIZES = { ECU: [0.86, 0.99, 0.95], CU: [0.8, 1, 0.8], MCU: [0.68, 1, 0.82], MS: [0.52, 1, 0.85], MLS: [0.25, 1, 0.88], FS: [0, 1, 0.85], WS: [0, 1, 0.45], EWS: [0, 1, 0.15] };
const THING_SIZES = { ECU: 1.5, CU: 0.85, MCU: 0.65, MS: 0.45, MLS: 0.33, FS: 0.6, WS: 0.2, EWS: 0.08 };
export const ANGLES = { eye: 0, low: -22, 'very low': -40, high: 25, 'very high': 50, overhead: 86, dutch: 0 };

/** args: { on, size?, angle?, side?, setup? ('OTS' | 'POV' | 'two_shot' | 'insert'), over?, lens?, distance?, height?, look?, across?, down? } → camera { pos, aim, lens, roll } */
export function placeCamera(project, t, a) {
  const storyT = evaluateClocks(project, t).storyT, objs = project.objects || [], own = (r) => objs.find(o => o.id === r) || objs.find(o => String(r).startsWith(`${o.id}.`)), st = (o) => evaluateObject(o, storyT, project.duration);
  const need = (r, what) => { const p = anchorPoint(project, r, storyT); if (!p) throw new Error(`${what} "${r}" does not exist. Use an object id, or id.part such as woman.head`); return p; };
  const on = [].concat(a.on || a.rel || objs.find(isHero)?.id), lead = own(on[0]); if (!lead) throw new Error(`"${on[0]}" does not exist`);
  const gate = sensorGate(project), person = lead.kind === 'pill' && lead.size[1] > 0.9, roll = a.angle === 'dutch' ? 12 : 0;
  let lens = a.lens || ({ ECU: 85, CU: 65, MCU: 50 }[a.size] || (a.setup === 'OTS' ? 50 : a.setup === 'insert' ? 65 : 35));
  const tanV = () => gate.height / (2 * lens), tanH = () => gate.width / (2 * lens);
  let pos, aim, across = a.across, down = a.down;
  if (a.setup === 'POV') {
    const w = own(a.over || on[0]); if (!w || w.kind !== 'pill') throw new Error('POV needs over: the person whose eyes we look through');
    pos = need(`${w.id}.eyes`, 'Person'); aim = a.over && own(on[0]) !== w ? need(on[0], 'Target') : (() => { const y = st(w).rot[1] / DEG; return [pos[0] + Math.sin(y) * 3, pos[1], pos[2] + Math.cos(y) * 3]; })();
    const d = norm3(sub3(aim, pos)); pos = pos.map((v, i) => v + d[i] * 0.16); if (!a.lens) lens = 28;
  } else if (a.setup === 'OTS') {
    const w = own(a.over); if (!w || w.kind !== 'pill') throw new Error('OTS needs over: the person in the foreground, e.g. "woman.shoulder_R"');
    aim = need(on[0], 'Target'); const sh = need(/shoulder/.test(a.over) ? a.over : `${w.id}.shoulder_${a.side === 'left' ? 'L' : 'R'}`, 'Shoulder'), neck = need(`${w.id}.neck`, 'Person'), dir = norm3([aim[0] - sh[0], 0, aim[2] - sh[2]]), out = norm3([sh[0] - neck[0], 0, sh[2] - neck[2]]);
    const back = a.distance || 0.55; pos = [sh[0] - dir[0] * back + out[0] * 0.14, sh[1] + 0.14, sh[2] - dir[2] * back + out[2] * 0.14];
    if (across == null) across = dot3(cross(dir, [0, 1, 0]), out) > 0 ? 42 : 58;
  } else if (a.setup === 'two_shot') {
    if (on.length < 2) throw new Error('two_shot needs two ids in on'); const A = need(on[0], 'Person'), B = need(on[1], 'Person'), m = A.map((v, i) => (v + B[i]) / 2), w = Math.hypot(A[0] - B[0], A[2] - B[2]), n = norm3([B[2] - A[2], 0, A[0] - B[0]]), now = evaluateCameraAt(project, t, false).pos;
    const s = (a.side ? a.side === 'left' : dot3(sub3(now, m), n) >= 0) ? 1 : -1, d = a.distance || (w / 2 + 0.45) / (tanH() * 0.78), p = ANGLES[a.angle] ?? 0;
    pos = [m[0] + n[0] * s * d, m[1] + 0.15 + Math.tan(p / DEG) * d, m[2] + n[2] * s * d]; aim = [m[0], m[1] + 0.12, m[2]];
  } else {
    const [lo, hi, fill] = SHOT_SIZES[a.size || (a.setup === 'insert' ? 'CU' : 'MS')] || [], s = st(lead), z = lead.size.map(v => v * (s.scale ?? 1)), named = on[0] !== lead.id || Boolean(a.rel && a.distance);
    const span = person ? (hi - lo) * z[1] : Math.max(z[1], Math.max(z[0], z[2]) * tanV() / tanH()), full = person ? fill : THING_SIZES[a.size || (a.setup === 'insert' ? 'CU' : 'MS')];
    aim = named ? need(on[0], 'Target') : person ? [s.pos[0], s.pos[1] + z[1] * (lo + hi) / 2, s.pos[2]] : need(lead.id, 'Target');
    if (a.side && !SIDES[a.side]) throw new Error(`side "${a.side}" does not exist (use ${SIDE_NAMES.join(', ')})`);
    const d = a.distance || span / (2 * tanV() * full) + (person ? 0.05 : z[2] / 2), yaw = (s.rot[1] + (SIDES[a.side || 'front'][0])) / DEG, pitch = (ANGLES[a.angle] ?? 0) / DEG;
    const H = { low: person ? s.pos[1] + z[1] * 0.55 : Math.max(0.1, aim[1] - d * 0.35), floor: 0.15, eye: person ? s.pos[1] + z[1] * 0.93 : aim[1], high: aim[1] + d * 0.6 };
    const y = a.height == null ? Math.max(0.08, aim[1] + Math.sin(pitch) * d) : typeof a.height === 'number' ? a.height : H[a.height] ?? aim[1], flat = a.height == null ? Math.cos(pitch) * d : a.distance ? d : Math.sqrt(Math.max(0.04, d * d - (y - aim[1]) ** 2));
    pos = [aim[0] + Math.sin(yaw) * flat, y, aim[2] + Math.cos(yaw) * flat];
  }
  const look = a.look != null ? Number(String(a.look).replace(/up\s*/i, '').replace(/down\s*/i, '-').replace(/[^\d.-]/g, '')) : null;
  if (Number.isFinite(look)) { const d = sub3(aim, pos), f = Math.hypot(d[0], d[2]); aim = [aim[0], pos[1] + Math.tan(look / DEG) * f, aim[2]]; }
  // put what we look at somewhere else than the middle: turn the camera, do not move it
  if (across != null || down != null) {
    const mark = aim; let d = sub3(aim, pos), yaw = Math.atan2(d[0], d[2]), pitch = Math.atan2(d[1], Math.hypot(d[0], d[2])); const L = len3(d);
    for (let i = 0; i < 12; i++) { const q = projector(project, { pos, aim, lens })(mark); yaw -= Math.atan((q.x - (across ?? 50)) / 50 * tanH()); pitch -= Math.atan((q.y - (down ?? 50)) / 50 * tanV()) * 1; aim = [pos[0] + Math.sin(yaw) * Math.cos(pitch) * L, pos[1] + Math.sin(pitch) * L, pos[2] + Math.cos(yaw) * Math.cos(pitch) * L]; const e = projector(project, { pos, aim, lens })(mark); if (Math.abs(e.x - (across ?? 50)) + Math.abs(e.y - (down ?? 50)) < 0.02) break; }
  }
  return { pos: pos.map(v => +v.toFixed(4)), aim: aim.map(v => +v.toFixed(4)), lens, roll };
}
