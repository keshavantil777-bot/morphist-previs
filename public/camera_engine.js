// FrameZero Studio — Pure Camera, 3-Clock Time Warp, Shake & 6-Gate Physics Engine

import { RIGS, SENSORS, ASPECTS } from './presets.js';

export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const smootherstep = (x) => {
  const u = clamp(x, 0, 1);
  return u * u * u * (u * (6 * u - 15) + 10);
};
export const roboSnap = (x) => {
  // Exponential snappy robotic arm curve: whips fast, lands with zero overshoot
  const u = clamp(x, 0, 1);
  if (u === 0 || u === 1) return u;
  return u < 0.5 ? Math.pow(2, 12 * u - 6) / 2 : (2 - Math.pow(2, -12 * u + 6)) / 2;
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
export function evaluateClocks(project, t) {
  const warps = project.timeWarps || [];
  if (!warps.length || t <= 0) return { playbackT: Math.max(0, t), storyT: Math.max(0, t), camT: Math.max(0, t), storyScale: 1, camScale: 1 };

  const scaleAt = (tt, key) => {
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

  const steps = Math.max(12, Math.ceil(t * 48));
  const dt = t / steps;
  let storyT = 0, camT = 0;
  for (let i = 0; i < steps; i++) {
    const t0 = i * dt, t1 = (i + 1) * dt;
    storyT += 0.5 * (scaleAt(t0, 'storyScale') + scaleAt(t1, 'storyScale')) * dt;
    camT   += 0.5 * (scaleAt(t0, 'camScale')   + scaleAt(t1, 'camScale'))   * dt;
  }
  return {
    playbackT: t,
    storyT,
    camT,
    storyScale: scaleAt(t, 'storyScale'),
    camScale: scaleAt(t, 'camScale'),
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
  let start = 0, end = project.duration, shotIndex = 0;
  for (let i = 0; i < cuts.length; i++) {
    if (t >= cuts[i] - 1e-4) {
      start = cuts[i];
      shotIndex = i + 1;
    } else {
      end = cuts[i];
      break;
    }
  }
  return { start, end, shotIndex };
}

// ============================================================================
// Per-shot rig regions: optional project.rigRegions[{t0,t1,rig,shake?,fpvBank?}] override the global
// rig / shake / FPV banking inside their window (playback time). Backward compatible: none → global.
// ============================================================================
export function rigRegionAt(project, t) {
  const regs = project.rigRegions || [];
  for (let i = regs.length - 1; i >= 0; i--) {
    const r = regs[i];
    if (t >= r.t0 - 1e-4 && t < r.t1 - 1e-4) return r;
  }
  return null;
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
      focusDist: 5.0, distToAim: 5.0, shotIndex: 0, clocks, fovV: 37.8, fovH: 54.4, pitchDeg: 0, gateHeight: 20.25,
    };
  }

  let { pos, aim, lens, roll, aperture, focusDist } = evaluateBase(project, allKfs, seg, tEval);

  // Subject tracking override (keeps tracked pill centered smoothly)
  let trackedObj = null;
  if (project.trackedSubject) {
    trackedObj = (project.objects || []).find(o => o.id === project.trackedSubject);
    if (trackedObj) {
      const sp = evaluateObjectPos(trackedObj, clocks.storyT, project.duration);
      const h = (trackedObj.size?.[1] || 1.8) * 0.68;
      aim = [sp[0], sp[1] + h, sp[2]];
    }
  }

  const rigNow = rigAt(project, t);

  // FPV automatic turn banking (adds physical banking roll from lateral acceleration)
  if ((rigNow.fpvBank || 0) > 0.01 && t > 0.05 && t < project.duration - 0.05) {
    const dt = 0.04;
    const pPrev = evaluateBase(project, allKfs, seg, tEval - dt).pos;
    const pNext = evaluateBase(project, allKfs, seg, tEval + dt).pos;
    const vx0 = (pos[0] - pPrev[0]) / dt, vz0 = (pos[2] - pPrev[2]) / dt;
    const vx1 = (pNext[0] - pos[0]) / dt, vz1 = (pNext[2] - pos[2]) / dt;
    const crossY = vx0 * vz1 - vz0 * vx1;
    roll += clamp(crossY * 2.2 * rigNow.fpvBank, -38, 38);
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
function evaluateBase(project, allKfs, seg, tEval) {
  // Isolate keyframes belonging strictly to the current shot segment
  let segKfs = allKfs.filter(k => k.t >= seg.start - 1e-4 && k.t < seg.end - 1e-4);
  if (seg.end >= project.duration - 1e-4) {
    segKfs = allKfs.filter(k => k.t >= seg.start - 1e-4);
  }
  if (!segKfs.length) {
    // Fallback to nearest previous keyframe
    const prev = allKfs.filter(k => k.t <= seg.start + 1e-4);
    segKfs = [prev.length ? prev[prev.length - 1] : allKfs[0]];
  }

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

// ============================================================================
// Live 6-Gate Physics & Pacing Audit (Runs in <5ms inside the browser!)
// ============================================================================
export function runPhysicsAudit(project) {
  const rig = RIGS[project.rig || 'gimbal'] || RIGS.gimbal;
  const fps = project.fps || 24;
  const dur = project.duration || 10;
  const cuts = [0, ...(project.cuts || []).filter(c => c > 0.05 && c < dur - 0.05).sort((a, b) => a - b), dur];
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
    let prevPos = null, prevFwd = null;
    let shotMaxRot = 0, shotMaxSpeed = 0;
    for (let t = t0 + 0.02; t < t1 - 0.02; t += step) {
      const st = evaluateCameraAt(project, t, false);
      const fwd = norm3(sub3(st.aim, st.pos));
      if (prevPos) {
        const spd = len3(sub3(st.pos, prevPos)) / step;
        const rot = Math.acos(clamp(dot3(fwd, prevFwd), -1, 1)) * (180 / Math.PI) / step;
        if (spd > maxSpeed) maxSpeed = spd;
        if (rot > maxRot) maxRot = rot;
        if (spd > shotMaxSpeed) shotMaxSpeed = spd;
        if (rot > shotMaxRot) shotMaxRot = rot;
        const rr = rigAt(project, t).rigDef;
        const v = rigViolations.get(rr.name) || { rig: rr, rot: 0, spd: 0, dist: Infinity };
        v.rot = Math.max(v.rot, rot); v.spd = Math.max(v.spd, spd);
        rigViolations.set(rr.name, v);
      }
      // Proximity gate measures the subject actually being filmed: the tracked subject, otherwise the
      // pill nearest the aim point (so an intentional OTS foreground shoulder is not flagged).
      let subj = hero;
      if (!project.trackedSubject) {
        let bestD = Infinity;
        for (const o of project.objects || []) {
          if (o.kind !== 'pill') continue;
          const op = evaluateObjectPos(o, st.clocks.storyT, dur);
          const d = len3(sub3(st.aim, [op[0], op[1] + (o.size?.[1] || 1.8) * 0.6, op[2]]));
          if (d < bestD) { bestD = d; subj = o; }
        }
      }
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
      prevPos = st.pos; prevFwd = fwd;
    }
    shots.push({ index: s + 1, t0: +t0.toFixed(3), t1: +t1.toFixed(3), duration: +shotDur.toFixed(3),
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
