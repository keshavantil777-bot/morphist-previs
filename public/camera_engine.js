// FrameZero Studio — Pure Camera, 3-Clock Time Warp, Shake & 6-Gate Physics Engine

import { RIGS, SENSORS, ASPECTS, CAMERA_MOVES, buildMoveKeyframes, activeCuts } from './presets.js';

export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const smootherstep = (x) => {
  const u = clamp(x, 0, 1);
  return u * u * u * (u * (6 * u - 15) + 10);
};
export const roboSnap = (x) => {
  // Exponential snappy robotic arm curve: whips fast, lands with zero overshoot
  const u = clamp(x, 0, 1);
  if (u === 0 || u === 1) return u;
  const v = u < 0.5 ? Math.pow(2, 12 * u - 6) / 2 : (2 - Math.pow(2, -12 * u + 6)) / 2;
  return (v - 1 / 128) / (1 - 1 / 64);   // the raw curve runs 1/128 → 127/128: without this it jumps 0.8% at both ends
};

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
// 3-Clock Time Warp Engine (Playback -> Story Clock & Camera Clock)
// ============================================================================
const CLOCK_STEP = 1 / 96;
let clockCache = { key: '', scaleAt: null, story: [0], cam: [0] };   // running integrals on a fixed grid, extended on demand

export function evaluateClocks(project, t) {
  const warps = project.timeWarps || [];
  if (!warps.length || t <= 0) return { playbackT: Math.max(0, t), storyT: Math.max(0, t), camT: Math.max(0, t), storyScale: 1, camScale: 1 };

  let key = '';
  for (const w of warps) key += `${w.t0},${w.t1},${w.blend},${w.storyScale},${w.camScale};`;
  if (key !== clockCache.key) clockCache = { key, scaleAt: makeScaleAt(warps.map(w => ({ ...w }))), story: [0], cam: [0] };
  const { scaleAt, story, cam } = clockCache;
  const i = Math.floor(t / CLOCK_STEP), area = (a, b, k) => 0.5 * (scaleAt(a, k) + scaleAt(b, k)) * (b - a);
  for (let n = story.length; n <= i; n++) {
    story.push(story[n - 1] + area((n - 1) * CLOCK_STEP, n * CLOCK_STEP, 'storyScale'));
    cam.push(cam[n - 1] + area((n - 1) * CLOCK_STEP, n * CLOCK_STEP, 'camScale'));
  }
  return {
    playbackT: t,
    storyT: story[i] + area(i * CLOCK_STEP, t, 'storyScale'),
    camT: cam[i] + area(i * CLOCK_STEP, t, 'camScale'),
    storyScale: scaleAt(t, 'storyScale'),
    camScale: scaleAt(t, 'camScale'),
  };
}

function makeScaleAt(warps) {
  return (tt, key) => {
    let s = 1.0;
    for (const w of warps) {
      const bl = w.blend ?? 0.25;
      const tgt = w[key] ?? 1.0;
      if (tt >= w.t0 - bl && tt <= w.t1 + bl) {
        if (tt < w.t0) {
          const u = smootherstep((tt - (w.t0 - bl)) / Math.max(bl, 1e-4));
          s *= 1.0 + (tgt - 1.0) * u;
        } else if (tt > w.t1) {
          const u = 1.0 - smootherstep((tt - w.t1) / Math.max(bl, 1e-4));
          s *= 1.0 + (tgt - 1.0) * u;
        } else {
          s *= tgt;
        }
      }
    }
    return Math.max(s, 0.0);
  };
}

// Evaluate any subject/object position at Story Time
export function evaluateObjectPos(obj, storyT, duration) {
  const u = clamp(storyT / Math.max(duration, 0.001), 0, 1);
  const p0 = obj.posStart || [0, 0, 0];
  const p1 = obj.posEnd || p0;
  return [
    p0[0] + (p1[0] - p0[0]) * u,
    p0[1] + (p1[1] - p0[1]) * u,
    p0[2] + (p1[2] - p0[2]) * u,
  ];
}

// ============================================================================
// Segment-Aware Keyframe Interpolation (Hard Cuts Never Interpolate!)
// ============================================================================
function catmullHermite(segKfs, idx, t, getter, dim) {
  const n = segKfs.length;
  const i0 = Math.max(idx - 1, 0);
  const i1 = idx;
  const i2 = Math.min(idx + 1, n - 1);
  const i3 = Math.min(idx + 2, n - 1);
  const t0 = segKfs[i0].t, t1 = segKfs[i1].t, t2 = segKfs[i2].t, t3 = segKfs[i3].t;
  const P0 = getter(segKfs[i0]), P1 = getter(segKfs[i1]), P2 = getter(segKfs[i2]), P3 = getter(segKfs[i3]);
  const dt = Math.max(t2 - t1, 1e-6);
  const s = clamp((t - t1) / dt, 0, 1);
  const out = [];
  for (let c = 0; c < dim; c++) {
    const m1 = (P2[c] - P0[c]) / Math.max(t2 - t0, 1e-6);
    const m2 = (P3[c] - P1[c]) / Math.max(t3 - t1, 1e-6);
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

  const allKfs = [...(project.keyframes || [])].sort((a, b) => a.t - b.t);
  if (!allKfs.length) {
    return {
      pos: [0, 1.5, 5], aim: [0, 1.2, 0], lens: 35, roll: 0, aperture: 2.8,
      focusDist: 5.0, distToAim: 5.0, shotIndex: 0, clocks, fovV: 37.8, fovH: 54.4, pitchDeg: 0, gateHeight: 20.25, keyRoll: 0,
    };
  }

  let { pos, aim, lens, roll, aperture, focusDist } = evaluateBase(project, allKfs, seg, tEval);

  // Subject tracking override (keeps tracked pill centered smoothly)
  let trackedObj = null;
  const trackId = trackedIdAt(project, t);
  if (trackId) {
    trackedObj = (project.objects || []).find(o => o.id === trackId);
    if (trackedObj) {
      const sp = evaluateObjectPos(trackedObj, clocks.storyT, project.duration);
      const h = (trackedObj.size?.[1] || 1.8) * 0.68;
      aim = [sp[0], sp[1] + h, sp[2]];
    }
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
    const sh = evaluateShake(rigNow.shake, t);
    pos = add3(pos, sh.dPos);
    aim = add3(aim, sh.dAim);
    roll += sh.dRoll;
  }

  // Auto-focus distance on tracked subject or aim point
  const distToAim = Math.max(0.15, len3(sub3(aim, pos)));
  const resolvedFocusDist = (project.autoFocus || focusDist == null) ? distToAim : Math.max(0.15, focusDist);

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
    clocks,
  };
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
  const segKfs = shotKeys(project, allKfs, seg);

  let pos, aim, lens, roll, aperture, focusDist;
  if (segKfs.length === 1 || tEval <= segKfs[0].t) {
    const k = segKfs[0];
    pos = [...k.pos]; aim = [...k.aim]; lens = k.lens; roll = k.roll || 0;
    aperture = k.aperture ?? 2.8; focusDist = k.focusDist ?? null;
  } else if (tEval >= segKfs[segKfs.length - 1].t) {
    const k = segKfs[segKfs.length - 1];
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

    if (mode === 'hold') {
      pos = [...k1.pos]; aim = [...k1.aim]; lens = k1.lens; roll = k1.roll || 0;
      aperture = k1.aperture ?? 2.8; focusDist = k1.focusDist ?? null;
    } else if (mode === 'catmull' && segKfs.length >= 3) {
      pos = catmullHermite(segKfs, idx, tEval, k => k.pos, 3);
      aim = catmullHermite(segKfs, idx, tEval, k => k.aim, 3);
      lens = Math.max(8, catmullHermite(segKfs, idx, tEval, k => [k.lens], 1)[0]);
      roll = catmullHermite(segKfs, idx, tEval, k => [k.roll || 0], 1)[0];
      aperture = clamp(catmullHermite(segKfs, idx, tEval, k => [k.aperture ?? 2.8], 1)[0], 1.2, 22);
      const fd1 = k1.focusDist ?? len3(sub3(k1.aim, k1.pos));
      const fd2 = k2.focusDist ?? len3(sub3(k2.aim, k2.pos));
      focusDist = (k1.focusDist != null || k2.focusDist != null) ? fd1 + (fd2 - fd1) * rawU : null;
    } else {
      const u = mode === 'linear' ? rawU : (mode === 'robo_snap' ? roboSnap(rawU) : smootherstep(rawU));
      pos = [0, 1, 2].map(c => k1.pos[c] + (k2.pos[c] - k1.pos[c]) * u);
      aim = [0, 1, 2].map(c => k1.aim[c] + (k2.aim[c] - k1.aim[c]) * u);
      lens = k1.lens + (k2.lens - k1.lens) * u;
      roll = (k1.roll || 0) + ((k2.roll || 0) - (k1.roll || 0)) * u;
      aperture = (k1.aperture ?? 2.8) + ((k2.aperture ?? 2.8) - (k1.aperture ?? 2.8)) * u;
      const fd1 = k1.focusDist ?? len3(sub3(k1.aim, k1.pos));
      const fd2 = k2.focusDist ?? len3(sub3(k2.aim, k2.pos));
      focusDist = (k1.focusDist != null || k2.focusDist != null) ? fd1 + (fd2 - fd1) * u : null;
    }
  }

  return { pos, aim, lens, roll, aperture, focusDist };
}

// ---------------------------------------------------------------------------
// Line-of-sight helpers (object local space: base at y=0, yaw rotY, extents = size)
// ---------------------------------------------------------------------------
function toLocal(obj, storyT, dur, p) {
  const o = evaluateObjectPos(obj, storyT, dur);
  const dx = p[0] - o[0], dy = p[1] - o[1], dz = p[2] - o[2];
  const c = Math.cos(-(obj.rotY || 0)), s = Math.sin(-(obj.rotY || 0));
  return [dx * c + dz * s, dy, -dx * s + dz * c];
}
const SOLID_KINDS = new Set(['box', 'pillar', 'vehicle', 'cone', 'pill']);
/** Is world point p inside obj's bounds (shrunk slightly so grazing a surface is not "inside")? */
export function pointInsideObject(obj, storyT, dur, p, shrink = 0.04) {
  if (!SOLID_KINDS.has(obj.kind)) return false;
  const [w, h, d] = obj.size || [1, 1, 1];
  const l = toLocal(obj, storyT, dur, p);
  if (l[1] < shrink || l[1] > h - shrink) return false;
  if (obj.kind === 'pillar' || obj.kind === 'cone' || obj.kind === 'pill') {
    const r = (obj.kind === 'cone' ? (w * 0.5) * (1 - l[1] / h) : Math.min(w, d) * 0.5) - shrink;
    return Math.hypot(l[0], l[2]) < r;
  }
  return Math.abs(l[0]) < w / 2 - shrink && Math.abs(l[2]) < d / 2 - shrink;
}
/** Does the segment a→b pass through obj's bounding box (slab test in local space)? */
function segmentHitsObject(obj, storyT, dur, a, b) {
  if (!SOLID_KINDS.has(obj.kind)) return false;
  const [w, h, d] = obj.size || [1, 1, 1];
  const la = toLocal(obj, storyT, dur, a), lb = toLocal(obj, storyT, dur, b);
  // round shapes: use 80% of the box footprint so a glancing edge is not counted
  const k = obj.kind === 'box' || obj.kind === 'vehicle' ? 1 : 0.8;
  const mn = [-w / 2 * k, 0, -d / 2 * k], mx = [w / 2 * k, h * (obj.kind === 'cone' ? 0.85 : 1), d / 2 * k];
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
export function runPhysicsAudit(project) {
  const rig = RIGS[project.rig || 'gimbal'] || RIGS.gimbal;
  const fps = project.fps || 24;
  const dur = project.duration || 10;
  const cuts = [0, ...activeCuts(project), dur];
  const hero = (project.objects || []).find(o => o.id === project.trackedSubject) ||
               (project.objects || []).find(o => o.kind === 'pill');

  let maxRot = 0, maxSpeed = 0, minDist = Infinity;
  const issues = [];
  const rigViolations = new Map(); // rigName -> {rot, spd, dist}
  const shots = [];

  for (let s = 0; s < cuts.length - 1; s++) {
    const t0 = cuts[s], t1 = cuts[s + 1];
    const shotDur = t1 - t0;
    if (shotDur < 0.7) issues.push(`Shot ${s + 1} is ${shotDur.toFixed(2)}s (<0.7s too short)`);
    else if (shotDur < 2.0 && cuts.length > 2) issues.push(`Shot ${s + 1} is ${shotDur.toFixed(1)}s (<2.0s Seedance/HappyWan sweet spot)`);

    const step = 1 / 12;
    const peak = peakMotion(project, t0, t1, (t, spd, rot) => {
      const rr = rigAt(project, t).rigDef;
      const v = rigViolations.get(rr.name) || { rig: rr, rot: 0, spd: 0, dist: Infinity };
      v.rot = Math.max(v.rot, rot); v.spd = Math.max(v.spd, spd);
      rigViolations.set(rr.name, v);
    });
    const shotMaxRot = peak.rot, shotMaxSpeed = peak.spd;
    maxRot = Math.max(maxRot, peak.rot); maxSpeed = Math.max(maxSpeed, peak.spd);
    let samples = 0;
    const insideBy = new Map(), blockedBy = new Map();
    const blockedSeq = [];   // blocker name (or null) per sample, to catch a subject covered on the cut frames
    for (let t = t0 + 0.02; t < t1 - 0.02; t += step) {
      const st = evaluateCameraAt(project, t, false);
      // Proximity gate measures the subject actually being filmed: the tracked subject, otherwise the
      // pill nearest the aim point (so an intentional OTS foreground shoulder is not flagged).
      const tid = trackedIdAt(project, t);
      let subj = tid ? ((project.objects || []).find(o => o.id === tid) || hero) : hero;
      if (!tid) {
        let bestD = Infinity;
        for (const o of project.objects || []) {
          if (o.kind !== 'pill') continue;
          const op = evaluateObjectPos(o, st.clocks.storyT, dur);
          const d = len3(sub3(st.aim, [op[0], op[1] + (o.size?.[1] || 1.8) * 0.6, op[2]]));
          if (d < bestD) { bestD = d; subj = o; }
        }
      }
      samples++;
      let blocker = null;
      for (const o of project.objects || []) {
        if (o === subj) continue;
        if (pointInsideObject(o, st.clocks.storyT, dur, st.pos)) insideBy.set(o.name || o.id, (insideBy.get(o.name || o.id) || 0) + 1);
      }
      if (subj) {
        const sp = evaluateObjectPos(subj, st.clocks.storyT, dur);
        const sc = [sp[0], sp[1] + (subj.size?.[1] || 1.8) * 0.62, sp[2]];
        for (const o of project.objects || []) {
          if (o === subj || o.kind === 'cue') continue;
          if (pointInsideObject(o, st.clocks.storyT, dur, st.pos)) continue;   // already reported as "inside"
          if (segmentHitsObject(o, st.clocks.storyT, dur, st.pos, sc)) { blockedBy.set(o.name || o.id, (blockedBy.get(o.name || o.id) || 0) + 1); blocker = o.name || o.id; break; }
        }
      }
      blockedSeq.push(blocker);
      if (subj) {
        const hero = subj;
        const hp = evaluateObjectPos(hero, st.clocks.storyT, dur);
        const hc = [hp[0], hp[1] + (hero.size?.[1] || 1.8) * 0.5, hp[2]];
        const d = Math.max(0, len3(sub3(st.pos, hc)) - Math.max(hero.size?.[0] || 0.5, hero.size?.[2] || 0.5) * 0.5);
        if (d < minDist) minDist = d;
        const rr = rigAt(project, t).rigDef;
        const v = rigViolations.get(rr.name) || { rig: rr, rot: 0, spd: 0, dist: Infinity };
        v.dist = Math.min(v.dist, d);
        rigViolations.set(rr.name, v);
      }
    }
    const occlusion = [];
    for (const [name, n] of insideBy) {
      const secs = n * step;
      if (secs >= 0.15) issues.push(`Shot ${s + 1}: camera is inside "${name}" for ${secs.toFixed(1)}s`);
      occlusion.push({ type: 'inside', object: name, seconds: +secs.toFixed(2) });
    }
    for (const [name, n] of blockedBy) {
      const frac = n / Math.max(1, samples);
      const run = (seq) => { let c = 0; while (c < seq.length && seq[c]) c++; return seq[0] === name ? c * step : 0; };
      const head = run(blockedSeq), tail = run([...blockedSeq].reverse());
      if (frac >= 0.3) issues.push(`Shot ${s + 1}: subject hidden behind "${name}" for ${Math.round(frac * 100)}% of the shot`);
      else if (tail >= 0.2) issues.push(`Shot ${s + 1}: ends with the subject hidden behind "${name}" (last ${tail.toFixed(1)}s)`);
      else if (head >= 0.2) issues.push(`Shot ${s + 1}: opens with the subject hidden behind "${name}" (first ${head.toFixed(1)}s)`);
      occlusion.push({ type: 'blocked', object: name, fraction: +frac.toFixed(2) });
    }
    shots.push({ index: s + 1, t0: +t0.toFixed(3), t1: +t1.toFixed(3), duration: +shotDur.toFixed(3), occlusion,
      rig: rigAt(project, t0 + 0.01).rigId, maxRot: +shotMaxRot.toFixed(1), maxSpeed: +shotMaxSpeed.toFixed(2) });
  }

  for (const [, v] of rigViolations) {
    if (v.rot > v.rig.maxDegPerS) issues.push(`Rotation ${v.rot.toFixed(0)}°/s exceeds ${v.rig.name} limit (${v.rig.maxDegPerS}°/s)`);
    if (v.spd > v.rig.maxSpeed) issues.push(`Speed ${v.spd.toFixed(1)}m/s exceeds ${v.rig.name} limit (${v.rig.maxSpeed}m/s)`);
    if (v.dist < v.rig.minDist) issues.push(`Min subject distance ${v.dist.toFixed(2)}m < ${v.rig.name} min ${v.rig.minDist}m`);
  }
  void rig;

  // Dialogue pacing gate: quoted dialogue in notes must fit ~2.5 words/sec inside its window
  for (const n of project.notes || []) {
    const quoted = String(n.text || '').match(/["“]([^"”]+)["”]/g);
    if (!quoted) continue;
    const words = quoted.join(' ').split(/\s+/).filter(Boolean).length;
    const win = Math.max(0.1, (n.t1 ?? n.t0) - n.t0);
    if (words / win > 3.0) issues.push(`Dialogue at ${n.t0.toFixed(1)}s: ${words} words in ${win.toFixed(1)}s (${(words / win).toFixed(1)} w/s > 2.5 natural pace)`);
  }

  return {
    pass: issues.length === 0,
    maxRot: +maxRot.toFixed(1),
    maxSpeed: +maxSpeed.toFixed(2),
    minDist: Number.isFinite(minDist) ? +minDist.toFixed(2) : null,
    shots,
    issues,
  };
}

// ============================================================================
// Built-in move application (shared by the UI and the MCP server)
// ============================================================================
function subjectCenterAt(project, obj, t) {
  const st = evaluateCameraAt(project, t, false);
  const sp = evaluateObjectPos(obj, st.clocks.storyT, project.duration);
  return [sp[0], sp[1] + (obj.size?.[1] || 1.8) * 0.5, sp[2]];
}

/**
 * True peak speed (m/s) and rotation (°/s) inside one shot. 48 Hz: a snap move peaks for a few frames only, and 12 Hz
 * averaged that away (a 90° whip in 0.3 s read 822°/s instead of ~1490). `each(t, speed, rotation)` sees every sample.
 */
function peakMotion(project, t0, t1, each = null) {
  const step = 1 / 48;
  let prevPos = null, prevFwd = null, spd = 0, rot = 0;
  for (let t = t0 + 0.005; t < t1 - 0.005; t += step) {
    const st = evaluateCameraAt(project, t, false);
    const fwd = norm3(sub3(st.aim, st.pos));
    if (prevPos) {
      const s = len3(sub3(st.pos, prevPos)) / step;
      const c = [fwd[1] * prevFwd[2] - fwd[2] * prevFwd[1], fwd[2] * prevFwd[0] - fwd[0] * prevFwd[2], fwd[0] * prevFwd[1] - fwd[1] * prevFwd[0]];
      const r = Math.atan2(len3(c), dot3(fwd, prevFwd)) * (180 / Math.PI) / step;   // acos is too coarse for tiny angles
      spd = Math.max(spd, s); rot = Math.max(rot, r);
      each?.(t, s, r);
    }
    prevPos = st.pos; prevFwd = fwd;
  }
  return { spd, rot };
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
      const hp = evaluateObjectPos(subject, st.clocks.storyT, project.duration);
      const sc = [hp[0], hp[1] + (subject.size?.[1] || 1.8) * 0.62, hp[2]];
      last = false;
      for (const o of project.objects || []) {
        if (o === subject || o.kind === 'cue') continue;
        if (segmentHitsObject(o, st.clocks.storyT, project.duration, st.pos, sc)) { blocked++; last = true; break; }
      }
      if (first === null) first = last;
    }
    if (subject) {
      const hp = evaluateObjectPos(subject, st.clocks.storyT, project.duration);
      const hc = [hp[0], hp[1] + (subject.size?.[1] || 1.8) * 0.5, hp[2]];
      dist = Math.min(dist, Math.max(0, len3(sub3(st.pos, hc)) - Math.max(subject.size?.[0] || 0.5, subject.size?.[2] || 0.5) * 0.5));
    }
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
    (project.objects || []).find(o => o.kind === 'pill') || null;
  const rigDef = RIGS[move.rig] || RIGS.gimbal;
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
  let built = buildMoveKeyframes(move.id, t0, endT, target, lens, aperture);
  if (built.warp) {
    project.timeWarps = (project.timeWarps || []).filter(w => w.t1 < t0 || w.t0 > t1);
    project.timeWarps.push(built.warp);
    const warp = built.warp;
    built = buildMoveKeyframes(move.id, t0, endT, target, lens, aperture);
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
    const yFloor = 0.25;
    let best = null;
    const candidates = [];
    for (const lift of [0, 0.7, 1.5]) for (const radial of [1, 0.85, 0.7, 0.58, 0.46, 0.36]) for (const mir of ['none', 'x', 'z', 'xz']) candidates.push({ radial, mir, lift });
    for (const c of candidates) {
      const offs = offs0.map(o => [o[0] * (c.mir.includes('x') ? -1 : 1), o[1], o[2] * (c.mir.includes('z') ? -1 : 1)]);
      const ref = offs[offs.length - 1];
      let motion = 1, push = c.radial, m = null, trial = null;
      const make = () => keys.map((k, i) => {
        const o = offs[i].map((v, j) => (ref[j] + (v - ref[j]) * motion) * (j === 1 ? 1 : push) + (j === 1 ? c.lift : 0));
        const p = [0, 1, 2].map(j => +(centres[i][j] + o[j]).toFixed(3));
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
        + (1 - motion) * 0.5 + (1 - c.radial) * 0.6 + (c.mir === 'none' ? 0 : 0.2) + c.lift * 0.5;   // prefer the move as designed
      if (!best || score < best.score) best = { score, trial, motion, c };
      if (m.inside === 0 && m.blocked < 0.08 && !m.ends && score < 1) break;
    }
    keys = best.trial;
    fit = +best.motion.toFixed(2);
    variant = [best.c.mir !== 'none' ? `mirrored ${best.c.mir}` : '', best.c.radial < 1 ? `${Math.round(best.c.radial * 100)}% radius` : '', best.c.lift ? `raised ${best.c.lift}m` : ''].filter(Boolean).join(', ') || 'as designed';
  }
  project.keyframes = base.concat(keys).sort((a, b) => a.t - b.t);
  return { name: move.name, rig: move.rig, keys: keys.length, fit, variant };
}
