// Morphist Previs — Pure Camera, 3-Clock Time Warp, Shake & 6-Gate Physics Engine

import { RIGS, SENSORS, ASPECTS, CAMERA_MOVES, buildMoveKeyframes, activeCuts } from './presets.js';
import { evaluateClocks, smootherstep } from './clocks.js';
import { spansOf, compileMove, channelEase } from './moves.js';
import { bezier, isBezier, monotoneCurve } from './profiles.js';
import { setCameraProbe, anchorPoint } from './actions.js';
import { movesReport, propChecks, shotNotes, suggestFix, overAllowed } from './shot_check.js';
import { evaluateObject, evaluateObjectPos, objectPoint, hasObjectKeys, hasChannel, isAnimated, objectSpeedAt } from './object_engine.js';

export { evaluateClocks, smootherstep, evaluateObjectPos };
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const roboSnap = (x) => {
  // Exponential snappy robotic arm curve: whips fast, lands with zero overshoot. Peak speed = 4.2 × the segment's average
  const u = clamp(x, 0, 1);
  if (u === 0 || u === 1) return u;
  const v = u < 0.5 ? Math.pow(2, 12 * u - 6) / 2 : (2 - Math.pow(2, -12 * u + 6)) / 2;
  return (v - 1 / 128) / (1 - 1 / 64);   // the raw curve runs 1/128 → 127/128: without this it jumps 0.8% at both ends
};

/**
 * robo_snap with planned numbers. key.snap = { peakSpeed? (m/s), brakeTime? (s), settleOvershoot? (0..0.3) }.
 * Speeds up, cruises at peakSpeed, brakes to a stop within brakeTime, landing on the next key's time. With settleOvershoot
 * it runs past the target by about that fraction of the distance and eases back. dist = metres travelled, T = seconds.
 * If peakSpeed is too low to cover the distance in time, the camera goes as fast as it must (the audit then reports it).
 */
export function plannedSnap(u, T, dist, snap) {
  if (u <= 0 || u >= 1) return clamp(u, 0, 1);
  const over = clamp(snap.settleOvershoot || 0, 0, 0.3);
  const brake = clamp(snap.brakeTime ?? T * 0.35, 0.02, T * (over ? 0.4 : 0.9));
  const move = over ? T - brake : T;              // the settle gets its own time after the brake
  const avg = 1 / move;
  let peak = snap.peakSpeed && dist > 1e-6 ? snap.peakSpeed / dist : avg * 2;   // in "segments per second"
  // area under (ramp up, cruise, ramp down) = 1  →  ramp-up time
  let up = 2 * (move - 1 / Math.max(peak, 1e-9)) - brake;
  up = clamp(up, 0.02, Math.max(0.02, move - brake));
  peak = 1 / Math.max(move - up / 2 - brake / 2, 1e-6);
  const ramp = (x) => x * x * x - x * x * x * x / 2;   // integral of smoothstep: 0 → 0.5
  const t = u * T;
  let y;
  if (t < up) y = peak * up * ramp(t / up);
  else if (t < move - brake) y = peak * (up / 2 + (t - up));
  else y = t >= move ? 1 : 1 - peak * brake * ramp((move - t) / brake);
  if (over) {
    const s0 = move - brake * 0.5, x = clamp((t - s0) / (T - s0), 0, 1);
    y += over * Math.sin(Math.PI * x) ** 2;
  }
  return y;
}

export function sub3(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
export function add3(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
export function len3(a)    { return Math.hypot(a[0], a[1], a[2]); }
export function dot3(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
export function norm3(a)   {
  const L = len3(a);
  return L > 1e-9 ? [a[0] / L, a[1] / L, a[2] / L] : [0, 0, -1];
}

// Effective sensor gate for the chosen frame aspect (like a real camera recording 16:9 on a 3:2 sensor:
// wide frames use the full sensor WIDTH, tall frames use the full HEIGHT). Anamorphic squeeze widens width.
export function sensorGate(project) {
  const sensor = SENSORS[project.sensor || 'full_frame'] || SENSORS.full_frame;
  const frameAspect = (ASPECTS[project.aspect] || ASPECTS['16:9']).ratio;
  const fullW = sensor.width * (sensor.squeeze || 1);
  const fullH = sensor.height;
  if (frameAspect >= fullW / fullH) return { sensor, width: fullW, height: fullW / frameAspect };
  return { sensor, width: fullH * frameAspect, height: fullH };
}

// ============================================================================
// Segment-Aware Keyframe Interpolation (Hard Cuts Never Interpolate!)
// ============================================================================
/** wrap (loops): { start, end } = the neighbour key across the seam as { key, t }, or 'stop' when that side is at rest. */
function catmullHermite(segKfs, idx, t, getter, dim, wrap = null) {
  const n = segKfs.length;
  const i0 = Math.max(idx - 1, 0);
  const i1 = idx;
  const i2 = Math.min(idx + 1, n - 1);
  const i3 = Math.min(idx + 2, n - 1);
  const before = idx === 0 ? wrap?.start : null, after = idx + 2 > n - 1 ? wrap?.end : null;
  const t0 = before?.t ?? segKfs[i0].t, t1 = segKfs[i1].t, t2 = segKfs[i2].t, t3 = after?.t ?? segKfs[i3].t;
  const P0 = getter(before?.key || segKfs[i0]), P1 = getter(segKfs[i1]), P2 = getter(segKfs[i2]), P3 = getter(after?.key || segKfs[i3]);
  const dt = Math.max(t2 - t1, 1e-6);
  const s = clamp((t - t1) / dt, 0, 1);
  const out = [];
  for (let c = 0; c < dim; c++) {
    const m1 = before === 'stop' ? 0 : (P2[c] - P0[c]) / Math.max(t2 - t0, 1e-6);
    const m2 = after === 'stop' ? 0 : (P3[c] - P1[c]) / Math.max(t3 - t1, 1e-6);
    out.push(
      (2 * s ** 3 - 3 * s ** 2 + 1) * P1[c] +
      (s ** 3 - 2 * s ** 2 + s) * dt * m1 +
      (-2 * s ** 3 + 3 * s ** 2) * P2[c] +
      (s ** 3 - s ** 2) * dt * m2
    );
  }
  return out;
}

function getShotSegment(project, t) {
  const cuts = [...(project.cuts || [])].sort((a, b) => a - b);
  let start = 0, end = project.duration, shotIndex = 0, last = true;
  for (let i = 0; i < cuts.length; i++) {
    if (t >= cuts[i] - 1e-4) {
      start = cuts[i];
      shotIndex = i + 1;
    } else {
      end = cuts[i];   // may lie past a shortened take: the shot's path then simply stops early
      last = false;
      break;
    }
  }
  return { start, end, shotIndex, last };
}

// ============================================================================
// Per-shot rig regions: optional project.rigRegions[{t0,t1,rig,shake?,fpvBank?}] override the global
// rig / shake / FPV banking inside their window (playback time). Backward compatible: none → global.
// ============================================================================
/** Open-shutter interval [a, b] for the frame at t. A frame belongs to ONE shot: near a cut (or the start / end of
 *  the take) the whole interval slides inside that shot, keeping its length, so blur never mixes two shots. */
export function shutterWindow(project, t, span) {
  const cuts = (project.cuts || []).filter(c => c > 0 && c < project.duration);
  const lo = Math.max(0, ...cuts.filter(c => c <= t + 1e-4));
  const hi = Math.min(project.duration, ...cuts.filter(c => c > t + 1e-4)) - 2e-4;
  const a = Math.max(lo, Math.min(t - span / 2, hi - span));
  return [a, Math.min(a + span, Math.max(hi, a))];
}

export function rigRegionAt(project, t) {
  const regs = project.rigRegions || [];
  // Regions are half-open [t0, t1), but the take's last instant (and blur sub-frames just past it) still
  // belongs to the final shot — otherwise the camera snaps to the global rig / subject for one frame.
  if (project.duration > 0) t = Math.min(t, project.duration - 1e-3);
  for (let i = regs.length - 1; i >= 0; i--) {
    const r = regs[i];
    if (t >= r.t0 - 1e-4 && t < r.t1 - 1e-4) return r;
  }
  return null;
}

/** Subject tracked at playback time t: a shot's rig region may override the global trackedSubject
 *  (region.track = object id, or null for free aim). Lets every shot follow its own subject. */
export function trackedIdAt(project, t) {
  const reg = rigRegionAt(project, t);
  if (reg && Object.prototype.hasOwnProperty.call(reg, 'track')) return reg.track || null;
  return project.trackedSubject || null;
}

/** What the rig may do in this project: its own limits, closer minimum distance on a tabletop, then the project's overrides. */
export function limitsFor(project, rigDef) {
  const o = project.rigLimits || {}, k = project.sceneScale === 'tabletop' ? 0.2 : 1;
  return { name: rigDef.name, maxDegPerS: o.maxDegPerS ?? rigDef.maxDegPerS, maxSpeed: o.maxSpeed ?? rigDef.maxSpeed, minDist: o.minDist ?? +(rigDef.minDist * k).toFixed(3) };
}

/**
 * What the shot is about when no subject is chosen: the solid thing nearest the middle of the frame (a car counts as much as
 * a person). Ground, walls and other big set pieces (longer than 8 m), effects and lights never do.
 */
export function framedSubject(project, st, dur = project.duration || 10) {
  const look = norm3(sub3(st.aim, st.pos)); let best = null;
  for (const o of project.objects || []) {
    if (!SOLID_KINDS.has(o.kind) || isHidden(o, st.clocks.storyT, dur) || Math.max(...(o.size || [1, 1, 1])) > 8) continue;
    const c = objectPoint(o, st.clocks.storyT, dur, aimFrac(o)), v = sub3(c, st.pos), d = len3(v); if (d < 0.05) continue;
    const off = Math.acos(clamp((v[0] * look[0] + v[1] * look[1] + v[2] * look[2]) / d, -1, 1));   // radians from the frame centre
    const score = off + d * 0.002;
    if (!best || score < best.score) best = { o, score };
  }
  return best?.o || null;
}
/** The thing the shot is about: pills, imported models and anything marked "highlight". */
export const isHero = (o) => o.kind === 'pill' || o.kind === 'mesh' || (o.highlight === true && o.kind !== 'cue' && o.kind !== 'light');
/** Pills are aimed at face / chest height, objects at their middle. */
const aimFrac = (o) => (o.kind === 'mesh' || o.highlight ? 0.5 : 0.68);

export function rigAt(project, t) {
  const reg = rigRegionAt(project, t);
  const rigId = reg?.rig || project.rig || 'gimbal';
  const rigDef = RIGS[rigId] || RIGS.gimbal;
  if (!reg) return { rigId, rigDef, shake: project.shake, fpvBank: project.fpvBank || 0, region: null };
  const shake = { ...(project.shake || {}), ...(rigDef.shake || {}), ...(reg.shake || {}) };
  if (shake.seed == null) shake.seed = project.shake?.seed ?? 42;
  return { rigId, rigDef, shake, fpvBank: reg.fpvBank ?? rigDef.fpvBank ?? 0, region: reg };
}

// ============================================================================
// Procedural Non-Destructive Handheld / Camera Shake Layer
// ============================================================================
function evaluateShake(shake, t) {
  if (!shake || !shake.enabled || shake.intensity <= 0) {
    return { dPos: [0, 0, 0], dAim: [0, 0, 0], dRoll: 0 };
  }
  const f = shake.frequency || 1.4;
  const amp = shake.intensity || 0.15;
  const breath = shake.breathing || 0.06;
  const bob = shake.walkBob || 0.04;
  const s = (shake.seed || 42) * 1.37;

  // Multi-octave organic handheld wave (zero ugly white-noise jitter)
  const swayX = Math.sin(t * f * 1.1 + s) * 0.55 + Math.sin(t * f * 2.7 + s * 2.1) * 0.25 + Math.sin(t * 0.45 + s) * 0.45;
  const swayY = Math.sin(t * 0.85 + s * 0.7) * breath + Math.abs(Math.sin(t * 3.1 + s)) * bob + Math.sin(t * f * 2.3 + s * 1.3) * 0.18;
  const swayZ = Math.cos(t * f * 0.9 + s * 1.7) * 0.35;
  const roll  = (Math.sin(t * f * 1.35 + s * 2.9) * 0.65 + Math.sin(t * 0.55 + s) * 0.45) * amp * 4.2;

  return {
    dPos: [swayX * amp * 0.16, swayY * amp * 0.18, swayZ * amp * 0.08],
    dAim: [swayX * amp * 0.22, swayY * amp * 0.22, swayZ * amp * 0.12],
    dRoll: roll,
  };
}

// ============================================================================
// Master Camera Evaluator at any playback time `t`
// ============================================================================
export function evaluateCameraAt(project, t, includeShake = true) {
  const clocks = evaluateClocks(project, clamp(t, 0, project.duration));
  const seg = getShotSegment(project, t);
  // The camera clock re-syncs at every hard cut: a warp's camera lag never leaks into later shots, so a
  // key placed at playback time T in a new shot is reached at T. (Story time still carries across cuts.)
  const camAtShotStart = seg.start > 0 ? evaluateClocks(project, seg.start).camT : 0;
  const tEval = clamp(seg.start + (clocks.camT - camAtShotStart), 0, project.duration);

  const allKfs = cameraKeys(project);
  if (!allKfs.length) {
    return {
      pos: [0, 1.5, 5], aim: [0, 1.2, 0], lens: 35, roll: 0, aperture: 2.8,
      focusDist: 5.0, distToAim: 5.0, shotIndex: 0, clocks, fovV: 37.8, fovH: 54.4, pitchDeg: 0, gateHeight: 20.25, keyRoll: 0,
    };
  }

  let { pos, aim, lens, roll, aperture, focusDist, focusKeys, ownAim, move } = evaluateBase(project, allKfs, seg, tEval);

  // Subject tracking override: the aim follows the tracked object's real position at this moment, keyframed or not
  const aimAt = (id) => { const o = id && (project.objects || []).find(x => x.id === id); return o ? objectPoint(o, clocks.storyT, project.duration, aimFrac(o)) : null; };
  const trackAim = aimAt(trackedIdAt(project, t));
  const reg = rigRegionAt(project, t), bl = reg?.trackBlend || 0, blends = bl > 0 && Object.hasOwn(reg, 'track');
  if ((trackAim || blends) && !ownAim) {   // a gesture that says where to look is not overruled by following
    if (blends) {   // ease into and out of following (also when the window stops following), except at a cut or the ends of the take
      const outer = aimAt(project.trackedSubject) || aim;
      const edge = (d, atShotEdge) => (atShotEdge ? 1 : smootherstep(d / bl));
      const w = Math.min(edge(t - reg.t0, reg.t0 <= seg.start + 1e-3), edge(reg.t1 - t, reg.t1 >= Math.min(seg.end, project.duration) - 1e-3));
      const inner = trackAim || aim;
      aim = outer.map((v, i) => v + (inner[i] - v) * w);
    } else aim = trackAim;
  }

  const rigNow = rigAt(project, t);

  // FPV automatic turn banking (adds physical banking roll from lateral acceleration)
  let bank = 0;
  if ((rigNow.fpvBank || 0) > 0.01) {
    // Turn rate over a short window that stays inside the keyed path: at the first / last frame of a shot a centred
    // window would see a camera that "has not moved yet", and the bank would pop in one frame later.
    const dt = 0.12;
    const ks = shotKeys(project, allKfs, seg), k0 = ks[0].t, k1 = ks[ks.length - 1].t;
    if (k1 - k0 > 2 * dt) {
      const tc = clamp(tEval, k0 + dt, k1 - dt);
      const at = (tt) => evaluateBase(project, allKfs, seg, tt).pos;
      const a = at(tc - dt), b = at(tc), c = at(tc + dt);
      const vx0 = (b[0] - a[0]) / dt, vz0 = (b[2] - a[2]) / dt;
      const vx1 = (c[0] - b[0]) / dt, vz1 = (c[2] - b[2]) / dt;
      const crossY = (vx0 * vz1 - vz0 * vx1) * (0.04 / dt);
      bank = clamp(crossY * 2.2 * rigNow.fpvBank, -38, 38);
      roll += bank;
    }
  }

  // Non-destructive handheld / camera shake overlay
  if (includeShake) {
    let sh = evaluateShake(rigNow.shake, t);
    if (project.loop) {   // fade into the shake of the first frames, so the last frame meets the first
      const w = smootherstep((t - (project.duration - 1)) / 1);
      if (w > 0) {
        const s0 = evaluateShake(rigNow.shake, t - project.duration), mix = (a, b) => a + (b - a) * w;
        sh = { dPos: sh.dPos.map((v, i) => mix(v, s0.dPos[i])), dAim: sh.dAim.map((v, i) => mix(v, s0.dAim[i])), dRoll: mix(sh.dRoll, s0.dRoll) };
      }
    }
    pos = add3(pos, sh.dPos);
    aim = add3(aim, sh.dAim);
    roll += sh.dRoll;
  }

  // Auto-focus distance on tracked subject or aim point
  const distToAim = Math.max(0.15, len3(sub3(aim, pos)));
  let resolvedFocusDist = (project.autoFocus || focusDist == null) ? distToAim : Math.max(0.15, focusDist);
  if (focusKeys) {   // a key that names what must be sharp beats automatic focus, and focus glides from one to the next
    const f = norm3(sub3(aim, pos)), of = (k) => { const p = focusPoint(project, k.focusTarget, clocks.storyT); return p ? dot3(sub3(p, pos), f) : (project.autoFocus || k.focusDist == null ? distToAim : k.focusDist); };
    const a = of(focusKeys.a), b = of(focusKeys.b);
    resolvedFocusDist = Math.max(0.1, a + (b - a) * smootherstep(focusKeys.u));
  }

  // Exact Cinema Sensor FOV calculations
  const gate = sensorGate(project);
  const fovV = (2 * Math.atan(gate.height / (2 * Math.max(lens, 8)))) * (180 / Math.PI);
  const fovH = (2 * Math.atan(gate.width / (2 * Math.max(lens, 8)))) * (180 / Math.PI);

  const fwd = norm3(sub3(aim, pos));
  const pitchDeg = Math.asin(clamp(fwd[1], -1, 1)) * (180 / Math.PI);

  return {
    pos, aim, lens, roll, aperture,
    keyRoll: roll - bank,   // what a key should store: banking is added on top at evaluation
    focusDist: resolvedFocusDist,
    distToAim,
    fovV, fovH, pitchDeg,
    gateHeight: gate.height,
    shotIndex: seg.shotIndex,
    rig: rigNow.rigId,
    keyT: tEval,   // camera-clock time, comparable with keyframes[].t
    ...(move ? { move } : {}),
    clocks,
  };
}

/** Camera-clock time of the last frame (a speed change that slows the camera ends it early). */
const loopEnd = (project) => Math.min(project.duration, evaluateClocks(project, project.duration).camT);
/** Writes into the project what a loop does anyway: the key on the last frame is a copy of the first. In place. */
export function syncLoopKeys(p) {
  if (!p.loop || activeCuts(p).length || (p.keyframes || []).length < 2) return p;
  const { snap: _s, move: _m, through: _t, ease: _e, ...first } = p.keyframes.sort((a, b) => a.t - b.t)[0], end = loopEnd(p);
  p.keyframes = [...p.keyframes.filter(k => k.t < end - 1e-3), { ...structuredClone(first), t: +end.toFixed(3) }];
  return p;
}

/** Gestures of the whole take: [{ key, end, keys, start (of its shot), compiled }]. */
export function movesOf(project) {
  const all = cameraKeys(project), cuts = [0, ...activeCuts(project)], out = [];
  if (!all.some(k => k.move || k.through)) return out;
  cuts.forEach((c, i) => {
    const ks = all.filter(k => k.t >= c - 1e-4 && (i === cuts.length - 1 || k.t < cuts[i + 1] - 1e-4));
    for (const s of spansOf(ks)) out.push({ shot: i + 1, key: s.keys[0], end: s.keys.at(-1), keys: s.keys, start: c, compiled: compileMove(project, s.keys, c) });
  });
  return out;
}
/** Puts the times of pass-through keys where the gesture's speed profile really passes them. In place; call it after changing camera keys. */
export function syncMoveKeys(p) {
  syncLoopKeys(p);
  if (!(p.keyframes || []).some(k => k.through)) return p;
  p.keyframes.sort((a, b) => a.t - b.t);
  for (const m of movesOf(p)) {
    if (m.keys.length < 3) continue;
    const ts = m.compiled.passTimes(), real = m.keys.map(k => p.keyframes.find(x => x === k) || p.keyframes.find(x => x.t === k.t));
    real.forEach((k, i) => { if (k && i && i < real.length - 1) k.t = +Math.max(real[i - 1].t + 0.001, Math.min(ts[i], m.end.t - 0.001 * (real.length - 1 - i))).toFixed(3); });
  }
  // a pass-through key with nothing before or after it has no gesture to shape: it is an ordinary key
  const cuts = [0, ...activeCuts(p), Infinity];
  for (let i = 0; i < cuts.length - 1; i++) { const ks = p.keyframes.filter(k => k.t >= cuts[i] - 1e-4 && k.t < cuts[i + 1] - 1e-4); if (ks[0]?.through) delete ks[0].through; if (ks.at(-1)?.through) delete ks.at(-1).through; if (ks.at(-1)?.move) delete ks.at(-1).move; }
  return p;
}
// Props that face the camera need its place. A camera that itself follows such a prop gets the plain keys instead of going round in circles.
let probing = false;
setCameraProbe((project, storyT) => {
  if (probing) return null;
  probing = true;
  try {
    let t = storyT;
    if ((project.timeWarps || []).some(w => !w.object)) { let a = 0, b = project.duration; for (let i = 0; i < 24; i++) { t = (a + b) / 2; if (evaluateClocks(project, t).storyT < storyT) a = t; else b = t; } }
    return evaluateCameraAt(project, t, false).pos;
  } finally { probing = false; }
});
/** World point of "objectId" or "objectId.part" at a story time, or null. */
export const focusPoint = (project, ref, storyT) => (ref ? anchorPoint(project, ref, storyT) : null);

/** Camera keys in order. In a loop the last frame IS the first frame: whatever is keyed at the end, it takes key 1's values. */
function cameraKeys(project) {
  const ks = [...(project.keyframes || [])].sort((a, b) => a.t - b.t);
  if (!project.loop || ks.length < 2 || activeCuts(project).length) return ks;   // with hard cuts the seam is one more cut
  const end = loopEnd(project), inner = ks.filter(k => k.t < end - 1e-3);
  if (!inner.length) return ks;
  const { move: _m, through: _t, snap: _s, ease: _e, ...first } = inner[0];
  return [...inner, { ...first, t: end }];
}

// ============================================================================
// Straight down / straight up: which way is the top of the picture?
// "Up = world up" has no answer there and the picture spins wildly near it. Wherever a shot passes within 8° of vertical,
// the turn between the heading before and after is spread over the steep part, in step with the camera's own movement
// (so a held top-down frame does not turn at all).
// ============================================================================
const STEEP = Math.sin(60 * Math.PI / 180), VERTICAL = Math.sin(82 * Math.PI / 180);
const poleCache = { key: '', spans: [] };
function overheadSpans(project) {
  const key = JSON.stringify([project.duration, project.loop, project.cuts, project.timeWarps, project.keyframes, project.trackedSubject, project.rigRegions,
    (project.objects || []).map(o => [o.id, o.posStart, o.posEnd, o.keyframes, o.size])]);
  if (key === poleCache.key) return poleCache.spans;
  const spans = [], step = 1 / 48;
  let cur = null;
  const close = () => { if (cur && cur.some(s => Math.abs(s.f[1]) > VERTICAL)) spans.push(makeSpan(cur)); cur = null; };
  for (let t = 0; t <= project.duration + 1e-6; t += step) {
    const st = evaluateCameraAt(project, Math.min(t, project.duration), false), f = norm3(sub3(st.aim, st.pos));
    if (cur && cur.at(-1).shot !== st.shotIndex) close();
    if (Math.abs(f[1]) > STEEP) (cur ||= []).push({ t, f, pos: st.pos, dist: st.distToAim, shot: st.shotIndex }); else close();
  }
  close();
  poleCache.key = key; poleCache.spans = spans;
  return spans;
}
function makeSpan(samples) {
  const heading = (s) => (Math.hypot(s.f[0], s.f[2]) > 0.03 ? Math.atan2(s.f[0], s.f[2]) : null);
  let a = heading(samples[0]), b = heading(samples.at(-1));
  if (a === null && b === null) a = b = Math.PI;   // a locked-off top shot: the top of the picture is -Z ("into the scene")
  a ??= b; b ??= a;
  const turn = Math.atan2(Math.sin(b - a), Math.cos(b - a));
  let sum = 0;
  const run = samples.map((s, i) => { if (i) { const p = samples[i - 1]; sum += Math.acos(clamp(dot3(s.f, p.f), -1, 1)) + len3(sub3(s.pos, p.pos)) / Math.max(0.1, s.dist); } return sum; });
  return { t0: samples[0].t, t1: samples.at(-1).t, ts: samples.map(s => s.t), heading: run.map(r => a + turn * (sum > 1e-6 ? r / sum : 0)) };
}
/** Unit vector that points to the top of the picture at time t (before roll). World up everywhere except near vertical. */
export function cameraUpAt(project, t, st = evaluateCameraAt(project, t, false)) {
  const f = norm3(sub3(st.aim, st.pos));
  if (Math.abs(f[1]) < STEEP - 0.02) return [0, 1, 0];
  const span = overheadSpans(project).find(s => t >= s.t0 - 1e-6 && t <= s.t1 + 1e-6);
  if (!span) return [0, 1, 0];
  const i = Math.min(span.ts.length - 1, Math.floor((t - span.t0) * 48 + 1e-6)), j = Math.min(i + 1, span.ts.length - 1);
  const u = j > i ? clamp((t - span.ts[i]) / (span.ts[j] - span.ts[i]), 0, 1) : 0, h = span.heading[i] + (span.heading[j] - span.heading[i]) * u;
  const cosP = Math.sqrt(Math.max(0, 1 - f[1] * f[1])), v = [-Math.sin(h) * f[1], cosP, -Math.cos(h) * f[1]], d = dot3(v, f);
  return norm3([v[0] - f[0] * d, v[1] - f[1] * d, v[2] - f[2] * d]);
}
/** How fast the picture turns around the lens axis at t (deg/s), from passing over the subject. Keyed roll is not included. */
export function imageSpinAt(project, t, dt = 1 / 48) {
  const a = evaluateCameraAt(project, Math.max(0, t - dt), false), b = evaluateCameraAt(project, Math.min(project.duration, t), false);
  const f0 = norm3(sub3(a.aim, a.pos)), f1 = norm3(sub3(b.aim, b.pos));
  if (Math.abs(f1[1]) < STEEP || a.shotIndex !== b.shotIndex || !overheadSpans(project).length) return 0;
  const square = (u, f) => { const d = dot3(u, f); return norm3(u.map((v, i) => v - f[i] * d)); };   // world up is not at right angles to the lens
  const u0 = square(cameraUpAt(project, Math.max(0, t - dt), a), f0), u1 = square(cameraUpAt(project, Math.min(project.duration, t), b), f1);
  // carry the old up vector along with the turn of the lens, then measure what is left
  const ax = [f0[1] * f1[2] - f0[2] * f1[1], f0[2] * f1[0] - f0[0] * f1[2], f0[0] * f1[1] - f0[1] * f1[0]], s = len3(ax), c = dot3(f0, f1);
  let up = u0;
  if (s > 1e-9) { const k = ax.map(v => v / s), kd = dot3(k, u0), cr = [k[1] * u0[2] - k[2] * u0[1], k[2] * u0[0] - k[0] * u0[2], k[0] * u0[1] - k[1] * u0[0]]; up = u0.map((v, i) => v * c + cr[i] * s + k[i] * kd * (1 - c)); }
  return Math.acos(clamp(dot3(up, u1), -1, 1)) * 180 / Math.PI / dt;
}

// Base keyframed camera (no tracking / banking / shake) at CAMERA-clock time tEval, strictly
// within one shot segment (hard cuts never interpolate).
/** Keys of the current shot only. The last shot also takes keys at / past the end of the take. */
function shotKeys(project, allKfs, seg) {
  const ks = allKfs.filter(k => k.t >= seg.start - 1e-4 && (seg.last || k.t < seg.end - 1e-4));
  if (ks.length) return ks;
  const prev = allKfs.filter(k => k.t <= seg.start + 1e-4);   // a shot without keys holds the nearest previous one
  return [prev.length ? prev[prev.length - 1] : allKfs[0]];
}

function evaluateBase(project, allKfs, seg, tEval) {
  let segKfs = shotKeys(project, allKfs, seg), sides = null;
  if (segKfs.some(k => k.move || k.through)) {
    const spans = spansOf(segKfs), on = spans.find(s => tEval >= s.keys[0].t && tEval < s.keys.at(-1).t);
    if (on) {
      const s = compileMove(project, on.keys, seg.start).at(tEval), k0 = on.keys[0];
      const i = on.keys.findIndex((k, n) => n && tEval < k.t) - 1, a = on.keys[Math.max(0, i)], b = on.keys[Math.max(0, i) + 1], fk = a.focusTarget || b.focusTarget;
      return { ...s, ownAim: Boolean(k0.move?.aimMode || k0.move?.target), move: { t: k0.t, progress: s.progress }, focusKeys: fk ? { a, b, u: clamp((tEval - a.t) / Math.max(1e-6, b.t - a.t), 0, 1) } : null };
    }
    // ordinary keys before, between and after gestures: the curve comes to rest where a gesture begins or ends
    const before = spans.filter(s => s.keys.at(-1).t <= tEval).pop(), after = spans.find(s => s.keys[0].t > tEval);
    segKfs = segKfs.slice(before ? before.b : 0, after ? after.a + 1 : undefined);
    sides = { start: before ? 'stop' : null, end: after ? 'stop' : null };
  }
  // Loop without cuts: the curve runs on through the seam, so the speed matches as well as the position
  let wrap = sides;
  if (project.loop && !sides && segKfs.length >= 3 && seg.start <= 0 && seg.last) {
    const n = segKfs.length, T = segKfs[n - 1].t - segKfs[0].t, flows = (k) => ['catmull', 'linear'].includes(k.easing || 'catmull');
    wrap = { start: flows(segKfs[n - 2]) ? { key: segKfs[n - 2], t: segKfs[n - 2].t - T } : 'stop', end: flows(segKfs[0]) ? { key: segKfs[1], t: segKfs[1].t + T } : 'stop' };
  }

  let pos, aim, lens, roll, aperture, focusDist, focusKeys = null;
  const still = (k) => { if (k.focusTarget) focusKeys = { a: k, b: k, u: 0 }; };
  if (segKfs.length === 1 || tEval <= segKfs[0].t) {
    const k = segKfs[0]; still(k);
    pos = [...k.pos]; aim = [...k.aim]; lens = k.lens; roll = k.roll || 0;
    aperture = k.aperture ?? 2.8; focusDist = k.focusDist ?? null;
  } else if (tEval >= segKfs[segKfs.length - 1].t) {
    const k = segKfs[segKfs.length - 1]; still(k);
    pos = [...k.pos]; aim = [...k.aim]; lens = k.lens; roll = k.roll || 0;
    aperture = k.aperture ?? 2.8; focusDist = k.focusDist ?? null;
  } else {
    let idx = 0;
    for (let i = 0; i < segKfs.length - 1; i++) {
      if (tEval >= segKfs[i].t && tEval <= segKfs[i + 1].t) { idx = i; break; }
    }
    const k1 = segKfs[idx], k2 = segKfs[idx + 1];
    const mode = k1.easing || 'catmull';
    const rawU = clamp((tEval - k1.t) / Math.max(k2.t - k1.t, 1e-6), 0, 1);

    if (k1.focusTarget || k2.focusTarget) focusKeys = { a: k1, b: k2, u: mode === 'hold' ? 0 : rawU };
    const zoom = (u) => Math.exp(Math.log(k1.lens) + (Math.log(k2.lens) - Math.log(k1.lens)) * u);   // even steps in picture size, like a real zoom

    if (mode === 'hold') {
      pos = [...k1.pos]; aim = [...k1.aim]; lens = k1.lens; roll = k1.roll || 0;
      aperture = k1.aperture ?? 2.8; focusDist = k1.focusDist ?? null;
    } else if (mode === 'catmull' && segKfs.length >= 3) {
      pos = catmullHermite(segKfs, idx, tEval, k => k.pos, 3, wrap);
      aim = catmullHermite(segKfs, idx, tEval, k => k.aim, 3, wrap);
      lens = Math.max(8, Math.exp(catmullHermite(segKfs, idx, tEval, k => [Math.log(k.lens)], 1, wrap)[0]));
      roll = catmullHermite(segKfs, idx, tEval, k => [k.roll || 0], 1, wrap)[0];
      aperture = clamp(catmullHermite(segKfs, idx, tEval, k => [k.aperture ?? 2.8], 1, wrap)[0], 1.2, 22);
      const fd1 = k1.focusDist ?? len3(sub3(k1.aim, k1.pos));
      const fd2 = k2.focusDist ?? len3(sub3(k2.aim, k2.pos));
      focusDist = (k1.focusDist != null || k2.focusDist != null) ? fd1 + (fd2 - fd1) * rawU : null;
    } else {
      const u = mode === 'linear' ? rawU : (mode === 'robo_snap' ? (k1.snap ? plannedSnap(rawU, k2.t - k1.t, len3(sub3(k2.pos, k1.pos)), k1.snap) : roboSnap(rawU)) : keyCurve(mode, rawU, k1.curve));
      pos = [0, 1, 2].map(c => k1.pos[c] + (k2.pos[c] - k1.pos[c]) * u);
      aim = [0, 1, 2].map(c => k1.aim[c] + (k2.aim[c] - k1.aim[c]) * u);
      lens = zoom(u);
      roll = (k1.roll || 0) + ((k2.roll || 0) - (k1.roll || 0)) * u;
      aperture = (k1.aperture ?? 2.8) + ((k2.aperture ?? 2.8) - (k1.aperture ?? 2.8)) * u;
      const fd1 = k1.focusDist ?? len3(sub3(k1.aim, k1.pos));
      const fd2 = k2.focusDist ?? len3(sub3(k2.aim, k2.pos));
      focusDist = (k1.focusDist != null || k2.focusDist != null) ? fd1 + (fd2 - fd1) * u : null;
    }
    if (k1.ease && mode !== 'hold') {   // channels with their own easing
      const e = k1.ease, mix = (a, b, c) => a + (b - a) * channelEase(c, rawU);
      if (e.pos) pos = [0, 1, 2].map(c => mix(k1.pos[c], k2.pos[c], e.pos));
      if (e.aim) aim = [0, 1, 2].map(c => mix(k1.aim[c], k2.aim[c], e.aim));
      if (e.lens) lens = zoom(channelEase(e.lens, rawU));
      if (e.roll) roll = mix(k1.roll || 0, k2.roll || 0, e.roll);
    }
  }

  return { pos, aim, lens, roll, aperture, focusDist, focusKeys };
}
/** Easings with one number in, one out (catmull, hold and robo_snap have their own code). */
function keyCurve(mode, u, curve) {
  if (mode === 'ease_in') return u * u;
  if (mode === 'ease_out') return 1 - (1 - u) ** 2;
  if (mode === 'custom' && curve) return isBezier(curve) ? bezier(curve, u) : monotoneCurve(curve)(u);
  return smootherstep(u);
}

// ---------------------------------------------------------------------------
// Line-of-sight helpers (object local space: base at y=0, yaw rotY, extents = size)
// ---------------------------------------------------------------------------
function toLocal(obj, storyT, dur, p) {
  if (hasChannel(obj, 'rot') || hasChannel(obj, 'scale')) return toLocalKeyed(obj, storyT, dur, p);
  const o = evaluateObjectPos(obj, storyT, dur);
  const dx = p[0] - o[0], dy = p[1] - o[1], dz = p[2] - o[2];
  const c = Math.cos(-(obj.rotY || 0)), s = Math.sin(-(obj.rotY || 0));
  return [dx * c + dz * s, dy, -dx * s + dz * c];
}
/** Same for an object with turn / size keys: undo yaw, pitch and roll around its middle, then the scale. */
function toLocalKeyed(obj, storyT, dur, p) {
  const s = evaluateObject(obj, storyT, dur), [rx, ry, rz] = s.rot.map(v => -v * Math.PI / 180), h = (obj.size?.[1] || 1) * s.scale * (obj.pivot ?? 0.5);
  let [x, y, z] = [p[0] - s.pos[0], p[1] - s.pos[1] - h, p[2] - s.pos[2]], c, n;
  c = Math.cos(ry); n = Math.sin(ry); [x, z] = [x * c + z * n, -x * n + z * c];
  c = Math.cos(rx); n = Math.sin(rx); [y, z] = [y * c - z * n, y * n + z * c];
  c = Math.cos(rz); n = Math.sin(rz); [x, y] = [x * c - y * n, x * n + y * c];
  return [x / s.scale, (y + h) / s.scale, z / s.scale];
}
const isHidden = (obj, storyT, dur) => hasChannel(obj, 'visible') && !evaluateObject(obj, storyT, dur).visible;
const SOLID_KINDS = new Set(['box', 'pillar', 'vehicle', 'cone', 'pill', 'cylinder', 'sphere', 'mesh']);
const ROUND_KINDS = new Set(['pillar', 'cone', 'pill', 'cylinder', 'sphere']);
/** Is world point p inside obj's bounds (shrunk slightly so grazing a surface is not "inside")? */
export function pointInsideObject(obj, storyT, dur, p, shrink = 0.04) {
  if (!SOLID_KINDS.has(obj.kind) || isHidden(obj, storyT, dur)) return false;
  const [w, h, d] = obj.size || [1, 1, 1];
  if (Math.min(w, h, d) < 0.15) shrink = Math.min(shrink, Math.min(w, h, d) * 0.08);
  const l = toLocal(obj, storyT, dur, p);
  if (l[1] < shrink || l[1] > h - shrink) return false;
  if (obj.kind === 'sphere') return Math.hypot(l[0] / w, (l[1] - h / 2) / h, l[2] / d) < 0.5 - shrink / Math.max(w, h, d);
  if (ROUND_KINDS.has(obj.kind)) {
    const r = (obj.kind === 'cone' ? (w * 0.5) * (1 - l[1] / h) : Math.min(w, d) * 0.5) - shrink;
    return Math.hypot(l[0], l[2]) < r;
  }
  return Math.abs(l[0]) < w / 2 - shrink && Math.abs(l[2]) < d / 2 - shrink;
}
/** Does the segment a→b pass through obj's bounding box (slab test in local space)? */
function segmentHitsObject(obj, storyT, dur, a, b) {
  if (!SOLID_KINDS.has(obj.kind) || isHidden(obj, storyT, dur)) return false;
  const [w, h, d] = obj.size || [1, 1, 1];
  const la = toLocal(obj, storyT, dur, a), lb = toLocal(obj, storyT, dur, b);
  // round shapes: use 80% of the box footprint so a glancing edge is not counted
  const k = ROUND_KINDS.has(obj.kind) ? 0.8 : 1;
  const mn = [-w / 2 * k, 0, -d / 2 * k], mx = [w / 2 * k, h * (obj.kind === 'cone' ? 0.85 : 1), d / 2 * k];
  return slab(mn, mx, la, lb);
}
function slab(mn, mx, la, lb) {
  let t0 = 0, t1 = 1;
  for (let i = 0; i < 3; i++) {
    const dir = lb[i] - la[i];
    if (Math.abs(dir) < 1e-9) { if (la[i] < mn[i] || la[i] > mx[i]) return false; continue; }
    let u0 = (mn[i] - la[i]) / dir, u1 = (mx[i] - la[i]) / dir;
    if (u0 > u1) [u0, u1] = [u1, u0];
    t0 = Math.max(t0, u0); t1 = Math.min(t1, u1);
    if (t0 > t1) return false;
  }
  return t1 > 0.02 && t0 < 0.98;
}

// ============================================================================
// Live 6-Gate Physics & Pacing Audit (Runs in <5ms inside the browser!)
// ============================================================================
/** Text for an issue's place in time: " at 2.31s (between the keys at 1.9s and 2.6s)". */
const whenText = (d) => (d.t == null ? '' : ` at ${d.t.toFixed(2)}s${d.segment ? ` (between the keys at ${d.segment[0]}s and ${d.segment[1]}s)` : ''}`);
/** Camera keys around a camera-clock time, as [tA, tB]. */
export function keySegmentAt(project, keyT, shot = null) {
  const ks = cameraKeys(project).map(k => k.t).filter(t => !shot || (t >= shot[0] - 1e-3 && t <= shot[1] + 1e-3));
  const a = ks.filter(t => t <= keyT + 1e-6).pop(), b = ks.find(t => t > keyT + 1e-6);
  return a == null || b == null ? null : [a, b];
}

/**
 * { pass, issues: [text], details: [{ type, message, t, segment: [tA, tB] | null, value, limit, unit, ... }], shots, objects, loop, ... }
 * details[i] belongs to issues[i]. t is playback seconds; segment holds the times of the camera keys on both sides.
 */
export function runPhysicsAudit(project) {
  const dur = project.duration || 10;
  const cuts = [0, ...activeCuts(project), dur];
  const hero = (project.objects || []).find(o => o.id === project.trackedSubject) ||
               (project.objects || []).find(o => o.kind === 'pill') || (project.objects || []).find(isHero);

  let maxRot = 0, maxSpeed = 0, minDist = Infinity, minDistT = null;
  const details = [], allowed = [], track = [], through = [];
  const add = (type, message, d = {}) => details.push({ type, message, ...d });
  const rigViolations = new Map(); // rigName -> {rot, spd, dist, spin} with the time of each peak
  const fresh = (rr) => ({ rig: limitsFor(project, rr), rot: 0, spd: 0, spin: 0, dist: Infinity });
  const shots = [], shortShots = [];

  for (let s = 0; s < cuts.length - 1; s++) {
    const t0 = cuts[s], t1 = cuts[s + 1];
    const shotDur = t1 - t0;
    // Short shots are normal in a fast montage: Seedance 2.5 makes them all inside one prompt with its cuts. Only a shot of
    // under two frames cannot be seen at all.
    const frames = shotDur * (project.fps || 24);
    if (frames < 2) add('shot_length', `Shot ${s + 1} is ${shotDur.toFixed(2)}s, under two frames: it cannot be seen`, { shot: s + 1, t: +t0.toFixed(3), value: +shotDur.toFixed(2), limit: +(2 / (project.fps || 24)).toFixed(3), unit: 's' });
    else if (shotDur < 2.0 && cuts.length > 2) shortShots.push({ s: s + 1, d: shotDur, t: t0 });

    const step = 1 / 12;
    const pass = new Map(); let was = null, count = 0;
    const peak = peakMotion(project, t0, t1, (t, spd, rot, spin, keyT, st) => {
      track.push({ t, spd, rot, spin, keyT }); count++;
      for (const o of project.objects || []) {   // 96 looks a second, so even a whip through somebody is seen
        const mid = was && was.map((v, i) => (v + st.pos[i]) / 2), room = o.kind === 'pill' && o.size?.[1] > 0.9 ? -0.1 : 0.04;   // a camera has a body: 10 cm from a person is through them
        const n = (pointInsideObject(o, st.clocks.storyT, dur, st.pos, room) ? 1 : 0) + (mid && pointInsideObject(o, st.clocks.storyT, dur, mid, room) ? 1 : 0);
        if (n) { const e = pass.get(o) || { n: 0, t, keyT }; e.n += n; pass.set(o, e); }
      }
      was = st.pos;
      const rr = rigAt(project, t).rigDef;
      const v = rigViolations.get(rr.name) || fresh(rr);
      const at = { t: t - 1 / 96, keyT, shot: [t0, t1] };   // a sample measures the step that ends at t
      const free = overAllowed(project, keyT);   // allowed on purpose (AI-only shot): a note, not a problem
      const over = v.rig; if (free && (rot > over.maxDegPerS || spd > over.maxSpeed || spin > over.maxDegPerS)) { const n = allowed.find(x => x.rig === over.name && x.s === s) || (allowed.push({ rig: over.name, s, t, rot: 0, spd: 0 }), allowed.at(-1)); n.rot = Math.max(n.rot, rot, spin); n.spd = Math.max(n.spd, spd); }
      if (rot > v.rot && !free) { v.rot = rot; v.rotAt = at; }
      if (spd > v.spd && !free) { v.spd = spd; v.spdAt = at; }
      if (spin > v.spin && !free) { v.spin = spin; v.spinAt = at; }
      rigViolations.set(rr.name, v);
    });
    // Flying through a person or a thing. A camera that sits inside somebody for (nearly) the whole shot is a point-of-view shot.
    for (const [o, e] of pass) if (e.n / (2 * count) < 0.8) through.push({ o, shot: s + 1, t: e.t, keyT: e.keyT, seconds: e.n / 96, range: [t0, t1] });
    const shotMaxRot = peak.rot, shotMaxSpeed = peak.spd;
    maxRot = Math.max(maxRot, peak.rot); maxSpeed = Math.max(maxSpeed, peak.spd);
    let samples = 0;
    const insideBy = new Map(), blockedBy = new Map(), firstInside = new Map(), subjCount = new Map();
    const blockedSeq = [];   // blocker name (or null) per sample, to catch a subject covered on the cut frames
    for (let t = t0 + 0.02; t < t1 - 0.02; t += step) {
      const st = evaluateCameraAt(project, t, false);
      // Proximity gate measures the subject actually being filmed: the tracked subject, otherwise the
      // pill nearest the aim point (so an intentional OTS foreground shoulder is not flagged).
      const tid = trackedIdAt(project, t);
      let subj = tid ? (project.objects || []).find(o => o.id === tid) : null;
      if (!subj) subj = framedSubject(project, st, dur);
      if (subj) subjCount.set(subj.name || subj.id, (subjCount.get(subj.name || subj.id) || 0) + 1);
      samples++;
      let blocker = null;
      for (const o of project.objects || []) {
        if (o === subj) continue;
        if (pointInsideObject(o, st.clocks.storyT, dur, st.pos)) { if (!insideBy.has(o.name || o.id)) firstInside.set(o.name || o.id, +t.toFixed(2)); insideBy.set(o.name || o.id, (insideBy.get(o.name || o.id) || 0) + 1); }
      }
      if (subj) {
        const sc = objectPoint(subj, st.clocks.storyT, dur, 0.62);
        for (const o of project.objects || []) {
          if (o === subj || o.kind === 'cue') continue;
          if (pointInsideObject(o, st.clocks.storyT, dur, st.pos)) continue;   // already reported as "inside"
          if (segmentHitsObject(o, st.clocks.storyT, dur, st.pos, sc)) { blockedBy.set(o.name || o.id, (blockedBy.get(o.name || o.id) || 0) + 1); blocker = o.name || o.id; break; }
        }
      }
      blockedSeq.push(blocker);
      if (subj) {
        const d = subjectDistance(project, subj, st);
        if (d < minDist) { minDist = d; minDistT = t; }
        const rr = rigAt(project, t).rigDef;
        const v = rigViolations.get(rr.name) || fresh(rr);
        if (d < v.dist) { v.dist = d; v.distAt = { t, keyT: st.keyT, shot: [t0, t1] }; }
        rigViolations.set(rr.name, v);
      }
    }
    const occlusion = [];
    for (const [name, n] of insideBy) {
      const secs = n * step;
      if (secs >= 0.15) add('camera_inside', `Shot ${s + 1}: camera is inside "${name}" for ${secs.toFixed(1)}s`, { shot: s + 1, t: firstInside.get(name), object: name, value: +secs.toFixed(2), limit: 0.15, unit: 's' });
      occlusion.push({ type: 'inside', object: name, seconds: +secs.toFixed(2) });
    }
    for (const [name, n] of blockedBy) {
      const frac = n / Math.max(1, samples);
      const run = (seq) => { let c = 0; while (c < seq.length && seq[c]) c++; return seq[0] === name ? c * step : 0; };
      const head = run(blockedSeq), tail = run([...blockedSeq].reverse());
      const hid = { shot: s + 1, object: name, unit: 'fraction of shot', value: +frac.toFixed(2), limit: 0.3 };
      if (frac >= 0.3) add('subject_hidden', `Shot ${s + 1}: subject hidden behind "${name}" for ${Math.round(frac * 100)}% of the shot`, { ...hid, t: +(t0 + 0.02 + blockedSeq.indexOf(name) * step).toFixed(2) });
      else if (tail >= 0.2) add('subject_hidden', `Shot ${s + 1}: ends with the subject hidden behind "${name}" (last ${tail.toFixed(1)}s)`, { ...hid, t: +(t1 - tail).toFixed(2), value: +tail.toFixed(2), limit: 0.2, unit: 's' });
      else if (head >= 0.2) add('subject_hidden', `Shot ${s + 1}: opens with the subject hidden behind "${name}" (first ${head.toFixed(1)}s)`, { ...hid, t: +t0.toFixed(2), value: +head.toFixed(2), limit: 0.2, unit: 's' });
      occlusion.push({ type: 'blocked', object: name, fraction: +frac.toFixed(2) });
    }
    const subject = [...subjCount].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    shots.push({ index: s + 1, t0: +t0.toFixed(3), t1: +t1.toFixed(3), duration: +shotDur.toFixed(3), occlusion, subject,
      rig: rigAt(project, t0 + 0.01).rigId, maxRot: +shotMaxRot.toFixed(1), maxSpeed: +shotMaxSpeed.toFixed(2) });
  }

  for (const h of through) {
    const name = h.o.name || h.o.id; if (details.some(d => d.type === 'camera_inside' && d.object === name && d.shot === h.shot)) continue;
    const seg = keySegmentAt(project, h.keyT, h.range), d = { shot: h.shot, t: +h.t.toFixed(2), segment: seg, object: name, objectId: h.o.id, value: +h.seconds.toFixed(2), limit: 0, unit: 's' };
    add('path_through', `Shot ${h.shot}: the camera flies through "${name}"${whenText(d)}`, d);
  }

  for (const [, v] of rigViolations) {
    const report = (type, at, value, limit, unit, text) => { const d = { t: +at.t.toFixed(2), segment: keySegmentAt(project, at.keyT, at.shot), value: +value.toFixed(unit === 'deg/s' ? 0 : 2), limit, unit, rig: v.rig.name }; add(type, text + whenText(d), d); };
    if (v.rot > v.rig.maxDegPerS) report('rotation', v.rotAt, v.rot, v.rig.maxDegPerS, 'deg/s', `Rotation ${v.rot.toFixed(0)}°/s exceeds ${v.rig.name} limit (${v.rig.maxDegPerS}°/s)`);
    if (v.spd > v.rig.maxSpeed) report('speed', v.spdAt, v.spd, v.rig.maxSpeed, 'm/s', `Speed ${v.spd.toFixed(1)}m/s exceeds ${v.rig.name} limit (${v.rig.maxSpeed}m/s)`);
    if (v.spin > v.rig.maxDegPerS) report('image_spin', v.spinAt, v.spin, v.rig.maxDegPerS, 'deg/s', `Passing over the subject turns the picture ${v.spin.toFixed(0)}°/s, over the ${v.rig.name} limit (${v.rig.maxDegPerS}°/s)`);
    if (v.dist < v.rig.minDist) report('distance', v.distAt, v.dist, v.rig.minDist, 'm', `Min subject distance ${v.dist.toFixed(2)}m < ${v.rig.name} min ${v.rig.minDist}m`);
  }

  // Dialogue pacing gate: quoted dialogue in notes must fit ~2.5 words/sec inside its window
  for (const n of project.notes || []) {
    const quoted = String(n.text || '').match(/["“]([^"”]+)["”]/g);
    if (!quoted) continue;
    const words = quoted.join(' ').split(/\s+/).filter(Boolean).length;
    const win = Math.max(0.1, (n.t1 ?? n.t0) - n.t0);
    if (words / win > 3.0) add('dialogue', `Dialogue at ${n.t0.toFixed(1)}s: ${words} words in ${win.toFixed(1)}s (${(words / win).toFixed(1)} w/s > 2.5 natural pace)`, { t: n.t0, value: +(words / win).toFixed(1), limit: 3, unit: 'words/s' });
  }

  // Can the subject be seen in the depth look? Only pills and things marked highlight keep a colour there; everything else is
  // drawn as distance, so near it turns as white as the floor around it. A pale or grey colour vanishes the same way.
  if ((project.look || 'hybrid') === 'hybrid') {
    const told = new Set(), hsl = (hex) => { const n = parseInt(hex.slice(1), 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255, mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2; return { s: mx === mn ? 0 : (mx - mn) / (1 - Math.abs(2 * l - 1)), l }; };
    for (const sh of shots) {
      const o = (project.objects || []).find(x => (x.name || x.id) === sh.subject); if (!o || told.has(o.id)) continue;
      const own = o.kind === 'pill' || o.highlight === true;
      if (!own) { told.add(o.id); add('subject_colour', `Shot ${sh.index} is about "${sh.subject}", which has no colour of its own in the depth look: it turns the same white or grey as the ground around it. Mark it highlight so it keeps its colour`, { shot: sh.index, t: sh.t0, object: sh.subject, objectId: o.id, value: 0, limit: 1, unit: 'colour' }); continue; }
      const c = /^#[0-9a-f]{6}$/i.test(o.color || '') ? hsl(o.color) : null;
      if (c && (c.s < 0.18 || c.l > 0.85 || c.l < 0.12)) { told.add(o.id); add('subject_colour', `Shot ${sh.index}: "${sh.subject}" is ${c.l > 0.85 ? 'almost white' : c.l < 0.12 ? 'almost black' : 'grey'} (${o.color}), so it vanishes into the black-and-white depth look. Give it a muted colour (e.g. #c96a5b, #5d7ea3, #5f8f6a)`, { shot: sh.index, t: sh.t0, object: sh.subject, objectId: o.id, value: +c.s.toFixed(2), limit: 0.18, unit: 'saturation' }); }
    }
  }
  // Limits raised for the whole take hide every speed problem everywhere: say so, once
  if (project.rigLimits && (project.rigLimits.maxSpeed != null || project.rigLimits.maxDegPerS != null)) {
    const own = rigAt(project, 0).rigDef, o = project.rigLimits, up = [];
    if (o.maxSpeed != null && o.maxSpeed > own.maxSpeed * 1.05) up.push(`${o.maxSpeed} m/s instead of ${own.maxSpeed}`);
    if (o.maxDegPerS != null && o.maxDegPerS > own.maxDegPerS * 1.05) up.push(`${o.maxDegPerS}°/s instead of ${own.maxDegPerS}`);
    if (up.length) add('limits_raised', `Speed limits are raised for the whole take (${up.join(', ')}), so speed problems are hidden in every shot. Raise them only where the fast moment is`, { t: 0, value: o.maxSpeed ?? o.maxDegPerS, limit: own.maxSpeed, unit: 'm/s' });
  }

  const props = propChecks(project);
  for (const { type, message, ...d } of props.details) add(type, message, d);
  const moves = movesReport(project, track), notes = shotNotes(project);
  if (shortShots.length) {
    const quick = shortShots.filter(x => x.d < 0.7);
    notes.push({ type: 'montage_cuts', t: +shortShots[0].t.toFixed(2), text: `${shortShots.length} shot${shortShots.length > 1 ? 's are' : ' is'} under 2 s${quick.length ? ` (${quick.length} under 0.7 s: ${quick.map(x => x.s).join(', ')})` : ''}. Fine for a fast montage: Seedance 2.5 makes every cut inside one prompt. A single short shot on its own is better generated longer and cut down in the edit` });
  }
  for (const n of allowed) notes.push({ type: 'over_limit_allowed', t: +n.t.toFixed(2), text: `Over the ${n.rig} limit on purpose (up to ${n.spd.toFixed(1)}m/s, ${n.rot.toFixed(0)}°/s): fine for an AI shot, not for a real rig` });

  const loop = project.loop ? loopSeam(project) : null;
  if (loop && !loop.clean) add('loop_seam', `Loop seam: ${loop.problems.join('; ')}`, { t: +dur.toFixed(3), value: loop.problems.length, limit: 0, unit: 'mismatches' });

  // Peak speed of everything that moves by keys or in a straight line (information, not a limit)
  const movers = (project.objects || []).filter(o => isAnimated(o) && o.kind !== 'light').map(o => {
    let best = 0, at = 0;
    if (hasChannel(o, 'pos') || !hasObjectKeys(o)) for (let t = 0; t <= dur; t += hasObjectKeys(o) ? 1 / 48 : 0.25) { const v = objectSpeedAt(project, o, t); if (v > best + 1e-6) { best = v; at = t; } }
    return { id: o.id, maxSpeed: +best.toFixed(2), t: +at.toFixed(2) };
  });
  const issues = details.map(d => d.message);
  for (const d of details) { const fix = suggestFix(project, d, moves); if (fix) d.fix = fix; }

  return {
    pass: issues.length === 0,
    maxRot: +maxRot.toFixed(1),
    maxSpeed: +maxSpeed.toFixed(2),
    minDist: Number.isFinite(minDist) ? +minDist.toFixed(2) : null,
    ...(Number.isFinite(minDist) ? { minDistT: +minDistT.toFixed(2) } : {}),
    shots,
    issues,
    details,
    objects: movers,
    ...(moves.length ? { moves } : {}), ...(props.held.length ? { held: props.held } : {}), ...(notes.length ? { notes } : {}),
    ...(loop ? { loop } : {}),
  };
}

/** Metres from the lens to the surface of the subject (its width, not its exact outline). */
export function subjectDistance(project, subj, st) {
  const s = hasChannel(subj, 'scale') ? evaluateObject(subj, st.clocks.storyT, project.duration).scale : 1;
  return Math.max(0, len3(sub3(st.pos, objectPoint(subj, st.clocks.storyT, project.duration, 0.5))) - Math.max(subj.size?.[0] || 0.5, subj.size?.[2] || 0.5) * 0.5 * s);
}

/** Does the last frame run into the first? Position, aim, lens, roll, speed and direction, and every object. */
export function loopSeam(project) {
  const dur = project.duration, dt = 1 / 240, problems = [];
  const a = evaluateCameraAt(project, 0, true), b = evaluateCameraAt(project, dur, true);
  const vel = (p, q) => sub3(q.pos, p.pos).map(v => v / dt);
  const vIn = vel(evaluateCameraAt(project, dur - dt, true), b), vOut = vel(a, evaluateCameraAt(project, dt, true));
  const fa = norm3(sub3(a.aim, a.pos)), fb = norm3(sub3(b.aim, b.pos));
  const posGap = len3(sub3(a.pos, b.pos)), aimGapDeg = Math.acos(clamp(dot3(fa, fb), -1, 1)) * 180 / Math.PI, velocityGap = len3(sub3(vIn, vOut));
  const hard = activeCuts(project).length > 0;   // with cuts the seam is simply one more cut: nothing has to flow through it
  if (!hard) {
    if (posGap > 0.005 * Math.max(0.2, a.distToAim)) problems.push(`the camera ends ${posGap.toFixed(3)}m away from where it starts`);
    if (aimGapDeg > 0.3) problems.push(`the camera ends ${aimGapDeg.toFixed(1)}° off the first frame's direction`);
    if (Math.abs(a.lens - b.lens) > 0.5) problems.push(`the lens ends at ${b.lens.toFixed(0)}mm but starts at ${a.lens.toFixed(0)}mm`);
    if (Math.abs(a.roll - b.roll) > 0.5) problems.push(`the camera tilt ends ${Math.abs(a.roll - b.roll).toFixed(1)}° off`);
    const top = Math.max(len3(vIn), len3(vOut));
    if (velocityGap > Math.max(0.1 * Math.max(0.5, a.distToAim), 0.3 * top)) problems.push(`the camera speed jumps from ${len3(vIn).toFixed(2)} to ${len3(vOut).toFixed(2)}m/s`);
  }
  const sEnd = b.clocks.storyT;
  for (const o of project.objects || []) {
    if (hard || !isAnimated(o) || o.kind === 'cue' || o.kind === 'light') continue;
    const p = evaluateObject(o, 0, dur), q = evaluateObject(o, sEnd, dur), n = o.name || o.id;
    const turn = Math.max(...p.rot.map((v, i) => Math.abs(((q.rot[i] - v + 540) % 360 + 360) % 360 - 180)));
    if (p.visible !== q.visible) problems.push(`"${n}" is ${q.visible ? 'visible' : 'hidden'} at the end but ${p.visible ? 'visible' : 'hidden'} at the start`);
    else if (!p.visible) continue;
    if (len3(sub3(p.pos, q.pos)) > 0.005) problems.push(`"${n}" ends ${len3(sub3(p.pos, q.pos)).toFixed(3)}m away from where it starts`);
    if (turn > 1) problems.push(`"${n}" ends turned ${turn.toFixed(0)}° away from its start`);
    if (Math.abs(p.scale - q.scale) > 0.01) problems.push(`"${n}" ends at a different size`);
  }
  return { clean: !problems.length, posGap: +posGap.toFixed(4), aimGapDeg: +aimGapDeg.toFixed(2), velocityGap: +velocityGap.toFixed(3), problems };
}

/** What breaks a rig limit right at this moment (for storyboard panels). */
export function momentStatus(project, t) {
  const step = 1 / 48, cuts = [0, ...activeCuts(project)], lo = cuts.filter(c => c <= t + 1e-4).pop(), hi = [...activeCuts(project), project.duration].find(c => c > t + 1e-4) ?? project.duration;
  const lim = limitsFor(project, rigAt(project, t).rigDef), bad = [], r = peakMotion(project, Math.max(lo, t - 2 * step) - 0.005, Math.min(hi, t + 2 * step) + 0.005);
  if (r.spd > lim.maxSpeed) bad.push(`${r.spd.toFixed(1)}m/s`);
  if (Math.max(r.rot, r.spin) > lim.maxDegPerS) bad.push(`${Math.max(r.rot, r.spin).toFixed(0)}°/s`);
  return { ok: !bad.length, speed: +r.spd.toFixed(2), rotation: +Math.max(r.rot, r.spin).toFixed(0), over: bad };
}

// ============================================================================
// Built-in move application (shared by the UI and the MCP server)
// ============================================================================
function subjectCenterAt(project, obj, t) {
  return objectPoint(obj, evaluateClocks(project, t).storyT, project.duration, 0.5);
}

/**
 * True peak speed (m/s) and rotation (°/s) inside one shot. 48 Hz: a snap move peaks for a few frames only, and 12 Hz
 * averaged that away (a 90° whip in 0.3 s read 822°/s instead of ~1490). `each(t, speed, rotation, imageSpin, keyT)` sees every sample.
 */
export function peakMotion(project, t0, t1, each = null) {
  const step = 1 / 48;
  let prevPos = null, prevFwd = null, spd = 0, rot = 0, spin = 0;
  for (let t = t0 + 0.005; t < t1 - 0.005; t += step) {
    const st = evaluateCameraAt(project, t, false);
    const fwd = norm3(sub3(st.aim, st.pos));
    if (prevPos) {
      const s = len3(sub3(st.pos, prevPos)) / step;
      const c = [fwd[1] * prevFwd[2] - fwd[2] * prevFwd[1], fwd[2] * prevFwd[0] - fwd[0] * prevFwd[2], fwd[0] * prevFwd[1] - fwd[1] * prevFwd[0]];
      const r = Math.atan2(len3(c), dot3(fwd, prevFwd)) * (180 / Math.PI) / step;   // acos is too coarse for tiny angles
      const sp = Math.abs(fwd[1]) > STEEP ? imageSpinAt(project, t, step) : 0;
      spd = Math.max(spd, s); rot = Math.max(rot, r); spin = Math.max(spin, sp);
      each?.(t, s, r, sp, st.keyT, st);
    }
    prevPos = st.pos; prevFwd = fwd;
  }
  return { spd, rot, spin };
}

/** Measures the camera inside [t0, t1] exactly like the audit. */
function measureWindow(project, t0, t1, subject) {
  const step = 1 / 12;
  const { spd, rot } = peakMotion(project, t0, t1);
  let dist = Infinity, inside = 0, blocked = 0, n = 0, first = null, last = false;
  for (let t = t0 + 0.02; t < t1 - 0.02; t += step) {
    const st = evaluateCameraAt(project, t, false);
    n++;
    for (const o of project.objects || []) {
      if (o === subject) continue;
      if (pointInsideObject(o, st.clocks.storyT, project.duration, st.pos)) { inside++; break; }
    }
    if (subject) {
      const sc = objectPoint(subject, st.clocks.storyT, project.duration, 0.62);
      last = false;
      for (const o of project.objects || []) {
        if (o === subject || o.kind === 'cue') continue;
        if (segmentHitsObject(o, st.clocks.storyT, project.duration, st.pos, sc)) { blocked++; last = true; break; }
      }
      if (first === null) first = last;
    }
    if (subject) dist = Math.min(dist, subjectDistance(project, subject, st));
  }
  return { spd, rot, dist, inside, blocked: blocked / Math.max(1, n), ends: (first ? 1 : 0) + (last ? 1 : 0) };   // ends: subject covered on the first / last frame
}

/**
 * Applies a built-in move to [t0, t1] of `project` IN PLACE and makes it physically plausible for its rig:
 *  - keys are built against the subject's real (warped) story clock, so a bullet-time orbit stays centred;
 *  - the camera's travel *relative to the subject* is scaled down until speed / rotation sit inside the
 *    rig's limits, and pushed out if it gets closer than the rig's minimum distance (landing framing kept).
 * Returns { name, rig, keys, fit } where fit = 1 means untouched.
 */
export function applyBuiltInMoveTo(project, moveId, t0, t1, { subjectId = null, lens = 35, aperture = 2.8, scope = null, track } = {}) {
  const move = CAMERA_MOVES.find(m => m.id === moveId);
  if (!move) throw new Error(`Unknown move ${moveId}`);
  const dur = project.duration;
  const atEnd = t1 >= dur - 1e-3;
  const endT = atEnd ? t1 : t1 - 0.02;
  const subject = (project.objects || []).find(o => o.id === subjectId) ||
    (project.objects || []).find(o => o.id === trackedIdAt(project, (t0 + t1) / 2)) ||
    (project.objects || []).find(o => o.kind === 'pill') || (project.objects || []).find(isHero) || null;
  const rigDef = { ...(RIGS[move.rig] || RIGS.gimbal), ...limitsFor(project, RIGS[move.rig] || RIGS.gimbal) };
  // Moves are written for a 1.8 m person. On a tabletop they shrink to the size of the product.
  const mini = project.sceneScale === 'tabletop' && subject ? Math.max(0.05, Math.max(...(subject.size || [0.3])) / 1.8) : 1;
  const resize = (b) => { if (mini !== 1) for (const key of b.keyframes) { const s = target(key.t); for (const f of ['pos', 'aim']) key[f] = [s[0] + (key[f][0] - s[0]) * mini, s[1] + (f === 'aim' ? key[f][1] - s[1] : key[f][1]) * mini, s[2] + (key[f][2] - s[2]) * mini].map(v => +v.toFixed(4)); if (key.focusDist) key.focusDist = +(key.focusDist * mini).toFixed(3); } return b; };
  scope = scope || ((project.cuts || []).length ? 'shot' : 'global');

  // 1) rig / tracking for the window
  if (scope === 'global') {
    project.rig = move.rig;
    project.shake = { ...project.shake, ...rigDef.shake };
    project.fpvBank = rigDef.fpvBank;
    if (subject && track !== false) project.trackedSubject = subject.id;
  } else {
    const prev = rigRegionAt(project, (t0 + t1) / 2);
    project.rigRegions = (project.rigRegions || []).filter(r => r.t1 <= t0 + 1e-3 || r.t0 >= t1 - 1e-3);
    const reg = { id: 'rig_' + Math.round(t0 * 1000), t0: +t0.toFixed(3), t1: +t1.toFixed(3), rig: move.rig };
    if (subject && track !== false) reg.track = subject.id;
    else if (prev && Object.prototype.hasOwnProperty.call(prev, 'track')) reg.track = prev.track;
    project.rigRegions.push(reg);
    project.rigRegions.sort((a, b) => a.t0 - b.t0);
  }
  // 2) clear the window's keys, then build (twice when the move adds a warp, so targets see the warp)
  project.keyframes = (project.keyframes || []).filter(k => k.t < t0 - 1e-3 || (!atEnd && k.t >= t1 - 1e-3));
  const target = (tt) => (subject ? evaluateObjectPos(subject, evaluateCameraAt(project, tt, false).clocks.storyT, dur) : [0, 0, 0]);
  let built = resize(buildMoveKeyframes(move.id, t0, endT, target, lens, aperture));
  if (built.warp) {
    project.timeWarps = (project.timeWarps || []).filter(w => w.t1 < t0 || w.t0 > t1);
    project.timeWarps.push(built.warp);
    const warp = built.warp;
    built = resize(buildMoveKeyframes(move.id, t0, endT, target, lens, aperture));
    built.warp = warp;
  }
  const base = project.keyframes;
  let keys = built.keyframes;
  // 3) fit to the rig AND the set: try the move as designed, mirrored, and tighter, then scale its
  //    travel until speed / rotation / distance fit the rig, the camera stays out of walls and the subject
  //    stays in clear line of sight. The first clean candidate wins; otherwise the least-bad one.
  let fit = 1, variant = 'as designed';
  if (subject) {
    const merged = (ks) => ({ ...project, keyframes: base.concat(ks).sort((x, y) => x.t - y.t) });
    const centres = keys.map(k => subjectCenterAt(merged(keys), subject, k.t));
    const offs0 = keys.map((k, i) => sub3(k.pos, centres[i]));
    const yFloor = 0.25 * mini;
    let best = null;
    const candidates = [];
    for (const lift of [0, 0.7 * mini, 1.5 * mini]) for (const radial of [1, 0.85, 0.7, 0.58, 0.46, 0.36]) for (const mir of ['none', 'x', 'z', 'xz']) candidates.push({ radial, mir, lift });
    for (const c of candidates) {
      const offs = offs0.map(o => [o[0] * (c.mir.includes('x') ? -1 : 1), o[1], o[2] * (c.mir.includes('z') ? -1 : 1)]);
      const ref = offs[offs.length - 1];
      let motion = 1, push = c.radial, m = null, trial = null;
      const make = () => keys.map((k, i) => {
        const o = offs[i].map((v, j) => (ref[j] + (v - ref[j]) * motion) * (j === 1 ? 1 : push) + (j === 1 ? c.lift : 0));
        const p = [0, 1, 2].map(j => +(centres[i][j] + o[j]).toFixed(mini === 1 ? 3 : 4));
        p[1] = Math.max(yFloor, p[1]);
        return { ...k, pos: p };
      });
      for (let iter = 0; iter < 10; iter++) {
        trial = make();
        m = measureWindow(merged(trial), t0, t1, subject);
        const tooFast = m.spd > rigDef.maxSpeed * 0.95 || m.rot > rigDef.maxDegPerS * 0.95;
        const tooClose = m.dist < rigDef.minDist * 1.03;
        if (!tooFast && !tooClose) break;
        if (tooClose) push *= 1.12;
        if (tooFast) motion *= Math.max(0.5, Math.min(0.9, 0.95 * Math.min(rigDef.maxSpeed / Math.max(m.spd, 1e-6), rigDef.maxDegPerS / Math.max(m.rot, 1e-6))));
      }
      const score = m.inside * 10 + (m.blocked >= 0.08 ? m.blocked * 40 : 0) + m.ends * 3
        + (m.spd > rigDef.maxSpeed ? 5 : 0) + (m.rot > rigDef.maxDegPerS ? 5 : 0) + (m.dist < rigDef.minDist ? 5 : 0)
        + (1 - motion) * 0.5 + (1 - c.radial) * 0.6 + (c.mir === 'none' ? 0 : 0.2) + c.lift / mini * 0.5;   // prefer the move as designed
      if (!best || score < best.score) best = { score, trial, motion, c };
      if (m.inside === 0 && m.blocked < 0.08 && !m.ends && score < 1) break;
    }
    keys = best.trial;
    fit = +best.motion.toFixed(2);
    variant = [best.c.mir !== 'none' ? `mirrored ${best.c.mir}` : '', best.c.radial < 1 ? `${Math.round(best.c.radial * 100)}% radius` : '', best.c.lift ? `raised ${+best.c.lift.toFixed(2)}m` : ''].filter(Boolean).join(', ') || 'as designed';
  }
  project.keyframes = base.concat(keys).sort((a, b) => a.t - b.t);
  return { name: move.name, rig: move.rig, keys: keys.length, fit, variant };
}
