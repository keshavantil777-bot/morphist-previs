// Morphist Previs — pure project operations shared by the MCP server (and tests).
// Every function takes a project JSON and returns a NEW project (never mutates the input).
// Uses the exact same engine modules the browser runs, so MCP edits and the UI never drift.
import {
  SENSORS, ASPECTS, RIGS, CAMERA_MOVES, BASIC_PALETTE, nextPillIdentity, buildMoveKeyframes, repairProject, applySavedMoveTo, captureMoveFrom, safeName, activeCuts, setDuration, syncShotSets,
} from '../public/presets.js';
import {
  evaluateCameraAt, movesOf, runPhysicsAudit, clamp, sub3, len3, norm3, rigAt, rigRegionAt, trackedIdAt, applyBuiltInMoveTo, isHero, framedSubject, imageSpinAt, syncMoveKeys, limitsFor,
} from '../public/camera_engine.js';
import {
  OBJECT_KINDS, CUE_SHAPES, LIGHT_ROLES, RENDER_IN, OBJECT_EASINGS, hasKeyedChannel, evaluateObject, objectPoint, hasChannel, hasObjectKeys, isAnimated, objectSpeedAt, upsertObjectKey, activityAt, starterSize,
} from '../public/object_engine.js';
import { evaluateClocks } from '../public/clocks.js';
import { anchorPoint } from '../public/actions.js';
import { rigId } from './shot_tools.mjs';
import { cameraMove, setActions } from './shot_tools.mjs';
export * from './shot_tools.mjs';
import { fitToRig } from '../public/fit_rig.js';
import { KITS, createStarterScene } from '../public/kits.js';
import { compilePrompt } from '../public/prompt_compiler.js';

export { SENSORS, ASPECTS, RIGS, CAMERA_MOVES, BASIC_PALETTE, createStarterScene, compilePrompt, runPhysicsAudit, evaluateCameraAt, safeName, setDuration };

const r3 = (v) => +Number(v).toFixed(3);
const clone = (o) => structuredClone(o);
export { OBJECT_KINDS, CUE_SHAPES, LIGHT_ROLES, RENDER_IN, OBJECT_EASINGS };
const bad = (msg) => { throw new Error(msg); };
/** Half a frame: two edits closer than this are the same key. */
const halfFrame = (p) => 0.5 / (p.fps || 24);
const shotIndexAt = (p, t) => activeCuts(p).filter(c => t >= c - 1e-4).length;
const EASINGS = ['catmull', 'ease', 'robo_snap', 'linear', 'hold', 'ease_in', 'ease_out', 'custom'];
const LOOKS = ['hybrid', 'depth', 'greybox', 'sketch'];

export const STARTERS = ['alley_chase', 'product_tabletop', 'product_comp', 'dialogue_two', 'minimal_void', ...KITS.map(k => k.id)];

/** Fill every optional field with its default so older / hand-written projects always load. */
export function normalizeProject(p) {
  const base = createStarterScene('minimal_void');
  const out = repairProject({ ...base, ...clone(p || {}) });
  out.name = String(out.name || 'untitled');
  out.fps = Number(out.fps) || 24;
  out.duration = clamp(Number(out.duration) || 12, 1, 120);
  if (!ASPECTS[out.aspect]) out.aspect = '16:9';
  if (!SENSORS[out.sensor]) out.sensor = 'full_frame';
  if (!LOOKS.includes(out.look)) out.look = 'hybrid';
  out.cuts = [...new Set((out.cuts || []).map(Number).filter(c => c > 0.05))].sort((a, b) => a - b);
  out.timeWarps = out.timeWarps || [];
  out.notes = out.notes || [];
  out.objects = out.objects || [];
  out.keyframes = (out.keyframes || []).slice().sort((a, b) => a.t - b.t);
  out.shake = { enabled: false, intensity: 0.14, frequency: 1.4, breathing: 0.08, walkBob: 0.05, seed: 42, ...(out.shake || {}) };
  out.rigRegions = out.rigRegions || [];
  out.markers = (out.markers || []).slice().sort((a, b) => a.t - b.t);
  return out;
}

// ---------------------------------------------------------------------------
// Shots / telemetry
// ---------------------------------------------------------------------------
export function shotList(project) {
  const cuts = [0, ...activeCuts(project), project.duration];
  const shots = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const t0 = cuts[i], t1 = cuts[i + 1];
    shots.push({
      index: i + 1, t0: r3(t0), t1: r3(t1), duration: r3(t1 - t0),
      rig: rigAt(project, t0 + 1e-3).rigId,
      keyframes: (project.keyframes || []).filter(k => k.t >= t0 - 1e-4 && (i === cuts.length - 2 ? k.t <= t1 + 1e-4 : k.t < t1 - 1e-4)).length,
    });
  }
  return shots;
}

export function shotWindow(project, shotIndex) {
  const s = shotList(project)[Number(shotIndex) - 1];
  if (!s) throw new Error(`Shot ${shotIndex} does not exist (project has ${shotList(project).length} shots)`);
  return s;
}

export function heroOf(project, t = null) {
  const id = t == null ? project.trackedSubject : trackedIdAt(project, t);
  if (t != null && !(project.objects || []).some(o => o.id === id)) return framedSubject(project, evaluateCameraAt(project, clamp(t, 0, project.duration), false));   // nothing chosen: what the frame is about
  return (project.objects || []).find(o => o.id === id) ||
         (project.objects || []).find(o => o.id === project.trackedSubject) ||
         (project.objects || []).find(o => o.kind === 'pill') || (project.objects || []).find(isHero) || null;
}

export function telemetryAt(project, t) {
  const dt = 1 / (project.fps || 24);
  const tt = clamp(t, 0, project.duration);
  const st = evaluateCameraAt(project, tt, false);
  // One-sided differences at hard cuts (never measure "speed" across a cut)
  let ta = clamp(tt - dt, 0, project.duration), tb = clamp(tt + dt, 0, project.duration);
  let prev = evaluateCameraAt(project, ta, false), next = evaluateCameraAt(project, tb, false);
  if (prev.shotIndex !== st.shotIndex) { prev = st; ta = tt; }
  if (next.shotIndex !== st.shotIndex) { next = st; tb = tt; }
  const span = Math.max(1e-6, tb - ta);
  const vel = len3(sub3(next.pos, prev.pos)) / span;
  const f0 = norm3(sub3(prev.aim, prev.pos)), f1 = norm3(sub3(next.aim, next.pos));
  const rotSpeed = Math.acos(clamp(f0[0] * f1[0] + f0[1] * f1[1] + f0[2] * f1[2], -1, 1)) * 180 / Math.PI / span;
  const hero = heroOf(project, tt);
  let distToHero = null;
  if (hero) {
    distToHero = r3(len3(sub3(st.pos, objectPoint(hero, st.clocks.storyT, project.duration, 0.5))));
  }
  const spin = imageSpinAt(project, tt), moving = {};
  for (const o of project.objects || []) {
    if (!isAnimated(o) || o.kind === 'light') continue;
    const s = evaluateObject(o, st.clocks.storyT, project.duration);
    moving[o.id] = { pos: s.pos.map(r3), speedMps: +objectSpeedAt(project, o, tt).toFixed(2), ...(hasChannel(o, 'rot') ? { rot: s.rot.map(v => +v.toFixed(1)) } : {}),
      ...(hasChannel(o, 'scale') ? { scale: +s.scale.toFixed(2) } : {}), ...(s.visible ? {} : { visible: false }) };
  }
  return {
    t: r3(tt),
    shot: st.shotIndex + 1,
    pos: st.pos.map(r3), aim: st.aim.map(r3),
    lensMM: +st.lens.toFixed(1), aperture: +st.aperture.toFixed(2), focusDist: +st.focusDist.toFixed(2),
    roll: +st.roll.toFixed(1), fovH: +st.fovH.toFixed(1), fovV: +st.fovV.toFixed(1), pitchDeg: +st.pitchDeg.toFixed(1),
    cameraHeight: +st.pos[1].toFixed(2),
    velocityMps: +vel.toFixed(2), rotationDegPerS: +rotSpeed.toFixed(1), ...(spin > 0.5 ? { imageSpinDegPerS: +spin.toFixed(1) } : {}), distToHero,
    ...(hero ? { tracked: hero.id } : {}), ...(Object.keys(moving).length ? { objects: moving } : {}),
    rig: st.rig,
    clocks: { storyT: r3(st.clocks.storyT), camT: r3(st.clocks.camT), storyScale: +st.clocks.storyScale.toFixed(3), camScale: +st.clocks.camScale.toFixed(3) },
  };
}

export const STATE_PARTS = ['telemetry', 'audit', 'objects', 'keyframes', 'notes'];
/** include: which of STATE_PARTS to return (default telemetry + audit); left-out parts come back as a count. */
export function stateSummary(project, times = null, include = ['telemetry', 'audit']) {
  const shots = shotList(project), has = (k) => include.includes(k);
  const ts = times && times.length ? times : shots.flatMap(s => [s.t0, r3((s.t0 + s.t1) / 2)]).concat([project.duration]);
  return {
    name: project.name, duration: project.duration, fps: project.fps, aspect: project.aspect, look: project.look,
    sensor: project.sensor, shutterAngle: project.shutterAngle, dofEnabled: project.dofEnabled !== false,
    autoFocus: project.autoFocus !== false, rig: project.rig, trackedSubject: project.trackedSubject || null,
    ...(project.sceneScale ? { sceneScale: project.sceneScale } : {}), ...(project.loop ? { loop: true } : {}), ...(project.rigLimits ? { rigLimits: project.rigLimits } : {}),
    shots,
    objects: has('objects') ? (project.objects || []).map(o => ({ rotY: 0, ...o })) : `${(project.objects || []).length} (ids: ${(project.objects || []).map(o => o.id).join(', ')})`,
    keyframes: has('keyframes') ? project.keyframes : `${project.keyframes.length} camera keys`,
    timeWarps: project.timeWarps || [],
    rigRegions: project.rigRegions || [],
    ...(project.actions?.length ? { actions: project.actions } : {}), ...(project.stills?.length ? { stills: project.stills.map(({ name, t, targets }) => ({ name, t, ...(targets ? { targets } : {}) })) } : {}), ...(project.poses?.length ? { poses: project.poses.map(x => x.name) } : {}),
    notes: has('notes') ? project.notes || [] : `${(project.notes || []).length} notes`,
    markers: project.markers || [],
    ...(project.slowMoIntent?.length ? { slowMoIntent: project.slowMoIntent } : {}),
    ...(has('telemetry') ? { telemetry: ts.map(t => telemetryAt(project, t)) } : {}),
    ...(has('audit') ? { audit: runPhysicsAudit(project) } : {}),
  };
}

// ---------------------------------------------------------------------------
// Keyframe helpers
// ---------------------------------------------------------------------------
function makeKeyAt(project, t, easing = null) {
  const st = evaluateCameraAt(project, t, false);
  const nearest = (project.keyframes || []).reduce((b, k) => (!b || Math.abs(k.t - t) < Math.abs(b.t - t) ? k : b), null);
  return {
    t: r3(t), pos: st.pos.map(r3), aim: st.aim.map(r3), lens: +st.lens.toFixed(1), roll: +st.keyRoll.toFixed(1),
    aperture: +st.aperture.toFixed(2), focusDist: project.autoFocus ? null : +st.focusDist.toFixed(2),
    easing: easing || (nearest?.easing === 'custom' ? 'ease' : nearest?.easing) || 'catmull',
  };
}

/** Ensures keys exist at t0 and t1 (sampled from the current curve) and returns indices of all keys in [t0, t1]. */
function keysInRange(p, t0, t1, ensureEnds = true) {
  const eps = 1e-3;
  if (ensureEnds) {
    for (const tt of [t0, t1]) {
      if (!p.keyframes.some(k => Math.abs(k.t - tt) < eps)) p.keyframes.push(makeKeyAt(p, tt));
    }
    p.keyframes.sort((a, b) => a.t - b.t);
  }
  return p.keyframes.map((k, i) => [k, i]).filter(([k]) => k.t >= t0 - eps && k.t <= t1 + eps).map(([, i]) => i);
}

function resolveRange(p, args) {
  if (args.shot != null) { const s = shotWindow(p, args.shot); return [s.t0, args.t1 ?? (s.t1 < p.duration ? s.t1 - 0.01 : s.t1)]; }
  const t0 = clamp(Number(args.t0 ?? args.t ?? 0), 0, p.duration);
  const t1 = clamp(Number(args.t1 ?? args.t ?? p.duration), t0, p.duration);
  return [t0, t1];
}

function camBasis(k) {
  const fwd = norm3(sub3(k.aim, k.pos));
  let right = [-fwd[2], 0, fwd[0]];
  const rl = Math.hypot(right[0], right[2]);
  right = rl < 1e-6 ? [1, 0, 0] : [right[0] / rl, 0, right[2] / rl];
  const up = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
  return { fwd, right, up };
}

function rotateAround(pivot, point, yawDeg, pitchDeg, rightAxis) {
  let v = sub3(point, pivot);
  if (yawDeg) {
    const a = yawDeg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
    v = [v[0] * c - v[2] * s, v[1], v[0] * s + v[2] * c];
  }
  if (pitchDeg) {
    // Rodrigues rotation around the camera's right axis
    const a = pitchDeg * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), k = rightAxis;
    const kv = k[0] * v[0] + k[1] * v[1] + k[2] * v[2];
    const cr = [k[1] * v[2] - k[2] * v[1], k[2] * v[0] - k[0] * v[2], k[0] * v[1] - k[1] * v[0]];
    v = [0, 1, 2].map(i => v[i] * c + cr[i] * s + k[i] * kv * (1 - c));
  }
  return [pivot[0] + v[0], pivot[1] + v[1], pivot[2] + v[2]];
}

// ---------------------------------------------------------------------------
// camfix — 10 deterministic camera operations over a time range
// ---------------------------------------------------------------------------
export const CAMFIX_OPS = ['closer', 'dolly', 'truck', 'rise', 'pan', 'tilt', 'roll', 'lens', 'zoom', 'look_at'];

export function camfix(project, args) {
  const p = normalizeProject(project);
  const op = String(args.op || '').toLowerCase();
  if (!CAMFIX_OPS.includes(op)) throw new Error(`Unknown camfix op "${op}". Use one of: ${CAMFIX_OPS.join(', ')}`);
  const [t0, t1] = resolveRange(p, args);
  const amount = Number(args.amount ?? 0);
  const uses = { lens: ['value', 'amount'], look_at: ['objectId', 'point', 'track'] }[op] || (op === 'rise' ? ['amount', 'keepAim'] : ['amount']);
  for (const f of ['amount', 'value', 'objectId', 'point', 'track']) if (args[f] !== undefined && !uses.includes(f)) bad(`"${f}" has no effect with op "${op}" (it uses: ${uses.join(', ')})`);
  const idxs = keysInRange(p, t0, t1, args.ensureEnds !== false);
  const changed = [];
  for (const i of idxs) {
    const k = p.keyframes[i];
    const { fwd, right } = camBasis(k);
    const before = { pos: [...k.pos], aim: [...k.aim], lens: k.lens, roll: k.roll || 0 };
    switch (op) {
      case 'closer': { // move toward aim by `amount` metres (negative = further), keeping >= 0.3 m
        const d = len3(sub3(k.aim, k.pos));
        const step = clamp(amount, -50, d - 0.3);
        k.pos = k.pos.map((v, c) => r3(v + fwd[c] * step));
        break;
      }
      case 'dolly': // move camera AND aim along view axis
        k.pos = k.pos.map((v, c) => r3(v + fwd[c] * amount));
        k.aim = k.aim.map((v, c) => r3(v + fwd[c] * amount));
        break;
      case 'truck':
        k.pos = k.pos.map((v, c) => r3(v + right[c] * amount));
        k.aim = k.aim.map((v, c) => r3(v + right[c] * amount));
        break;
      case 'rise':
        k.pos = [k.pos[0], r3(Math.max(0.1, k.pos[1] + amount)), k.pos[2]];
        if (args.keepAim === false) k.aim = [k.aim[0], r3(k.aim[1] + amount), k.aim[2]];
        break;
      case 'pan': k.aim = rotateAround(k.pos, k.aim, amount, 0, right).map(r3); break;
      case 'tilt': k.aim = rotateAround(k.pos, k.aim, 0, amount, right).map(r3); break;
      case 'roll': k.roll = +clamp((k.roll || 0) + amount, -180, 180).toFixed(1); break;
      case 'lens': k.lens = +clamp(Number(args.value ?? amount), 8, 300).toFixed(1); break;
      case 'zoom': k.lens = +clamp(k.lens * (amount || 1), 8, 300).toFixed(1); break;
      case 'look_at': {
        let target = args.point;
        if (!target && args.objectId) {
          const o = p.objects.find(x => x.id === args.objectId);
          if (!o) throw new Error(`Object "${args.objectId}" not found`);
          const st = evaluateCameraAt(p, k.t, false);
          target = objectPoint(o, st.clocks.storyT, p.duration, o.kind === 'pill' ? 0.68 : 0.5);
        }
        if (!target) throw new Error('look_at needs objectId or point [x,y,z]');
        k.aim = target.map(r3);
        break;
      }
    }
    changed.push({ t: k.t, before, after: { pos: k.pos, aim: k.aim, lens: k.lens, roll: k.roll || 0 } });
  }
  if (op === 'look_at' && args.track) {
    if (!args.objectId) bad('track needs objectId');
    if (t0 <= 1e-3 && t1 >= p.duration - 1e-3) p.trackedSubject = args.objectId;
    else if (t1 - t0 < 0.1) bad('track needs a time range (t0 and t1, or shot)');
    else {   // follow it only inside this window, easing in and out
      const cut = activeCuts(p).find(c => Math.abs(c - t1) < 0.02), w1 = cut ?? t1, now = rigRegionAt(p, (t0 + t1) / 2), rig = rigAt(p, (t0 + t1) / 2).rigId;
      carveRegions(p, t0, w1);
      p.rigRegions.push({ ...(now ? { shake: now.shake, fpvBank: now.fpvBank } : {}), id: 'rig_' + Math.round(t0 * 1000), t0: r3(t0), t1: r3(w1), rig, track: args.objectId, trackBlend: 0.25 });
      p.rigRegions = p.rigRegions.map(r => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== undefined))).sort((a, b) => a.t0 - b.t0);
    }
  }
  syncMoveKeys(p);
  return { project: p, changed, range: [r3(t0), r3(t1)] };
}

// ---------------------------------------------------------------------------
// Moves (built-in + saved)
// ---------------------------------------------------------------------------
export function applyMove(project, args, profile = null) {
  const p = normalizeProject(project);
  const [t0, t1Raw] = args.shot != null ? (() => { const s = shotWindow(p, args.shot); return [s.t0, s.t1]; })() : resolveRange(p, args);
  const t1 = t1Raw;
  const builtin = CAMERA_MOVES.find(m => m.id === args.move || m.name.toLowerCase() === String(args.move).toLowerCase());
  if (builtin) {
    if (args.subject && !p.objects.some(o => o.id === args.subject)) throw new Error(`subject "${args.subject}" not found`);
    const r = applyBuiltInMoveTo(p, builtin.id, t0, t1, {
      subjectId: args.subject || null,
      lens: Number(args.lens ?? evaluateCameraAt(p, t0, false).lens),
      aperture: Number(args.aperture ?? evaluateCameraAt(p, t0, false).aperture),
      scope: args.rigScope || null, track: args.track,
    });
    syncMoveKeys(p);
    return { project: p, applied: builtin.name, range: [r3(t0), r3(t1)], keys: r.keys, rigFit: r.fit, variant: r.variant };
  }
  const saved = (profile?.savedMoves || []).find(m => m.name.toLowerCase() === String(args.move).toLowerCase());
  if (!saved) throw new Error(`Unknown move "${args.move}". Built-ins: ${CAMERA_MOVES.map(m => m.id).join(', ')}; saved: ${(profile?.savedMoves || []).map(m => m.name).join(', ') || 'none'}`);
  // Saved moves are re-timed into the window, preserving relative timing.
  const count = applySavedMoveTo(p, saved, t0, t1);
  if (saved.rig) setRigWindow(p, saved.rig, t0, t1, p.cuts.length ? 'shot' : 'global');
  syncMoveKeys(p);
  return { project: p, applied: saved.name, range: [r3(t0), r3(t1)], keys: count };
}

/** Frees [t0, t1] of rig regions, keeping the parts of them outside it. */
function carveRegions(p, t0, t1) {
  p.rigRegions = (p.rigRegions || []).flatMap(r => {
    if (r.t1 <= t0 + 1e-3 || r.t0 >= t1 - 1e-3) return [r];
    return [[r.t0, t0], [t1, r.t1]].filter(([a, b]) => b - a >= 0.1).map(([a, b]) => ({ ...r, id: 'rig_' + Math.round(a * 1000), t0: r3(a), t1: r3(b) }));
  });
}

/** Signature move from the whole take, or from one shot (1-based index). */
export function captureMove(project, name, shot = null) {
  const p = normalizeProject(project);
  const w = shot == null ? { t0: 0, t1: p.duration } : shotWindow(p, shot);
  return { name, ...captureMoveFrom(p, w.t0, w.t1) };
}

function setRigWindow(p, rigId, t0, t1, scope, track) {
  if (!RIGS[rigId]) return;
  if (scope === 'global') {
    p.rig = rigId;
    p.shake = { ...p.shake, ...RIGS[rigId].shake };
    p.fpvBank = RIGS[rigId].fpvBank;
    return;
  }
  p.rigRegions = (p.rigRegions || []).filter(r => r.t1 <= t0 + 1e-3 || r.t0 >= t1 - 1e-3);
  const reg = { id: 'rig_' + Math.round(t0 * 1000), t0: r3(t0), t1: r3(t1), rig: rigId };
  if (track !== undefined) reg.track = track;
  p.rigRegions.push(reg);
  p.rigRegions.sort((a, b) => a.t0 - b.t0);
}

// ---------------------------------------------------------------------------
// Objects, keyframes, cuts, optics, rig/shake, warps, notes
// ---------------------------------------------------------------------------
const OBJ_DEFAULTS = {
  pill:    { name: 'Hero Pill',  size: [0.5, 1.8, 0.35], color: '#c96a5b', facingDot: true },
  box:     { name: 'Wall / Box', size: [3, 4, 3],        color: '#888888' },
  pillar:  { name: 'Pillar',     size: [0.4, 4, 0.4],    color: '#888888' },
  cone:    { name: 'Pine Tree',  size: [1.8, 5, 1.8],    color: '#888888' },
  vehicle: { name: 'Vehicle',    size: [1.85, 1.45, 4.3], color: '#888888' },
  cue:     { name: 'VFX Flash',  size: [0.65, 0.65, 0.65], color: '#f5a623', cueStart: 0, cueEnd: 0.3 },
  cylinder: { name: 'Cylinder',  size: [1, 1, 1], color: '#888888' },
  sphere:  { name: 'Sphere',     size: [1, 1, 1],        color: '#888888' },
  plane:   { name: 'Floor plane', size: [6, 0.002, 6],   color: '#888888' },
  gap:     { name: 'Black gap',  size: [3, 2, 3],        color: '#000000' },
  mesh:    { name: '3D model',   size: [1, 1, 1],        color: '#c96a5b', highlight: true },
  light:   { name: 'Light',      size: [0.8, 0.8, 0.1],  color: '#fff1dc', light: 'key' },
};

/** Fields that only mean something for some kinds. Anything else would be stored and silently ignored, so it is refused by name. */
const ONLY_FOR = { facingDot: ['pill'], shape: ['cue'], light: ['light'], model: ['mesh'] };
const KEY_ONLY_FOR = { opacity: ['cue'], emission: ['cue'] };
function checkObjectFields(raw, kind) {
  const id = raw.id ? `"${raw.id}"` : `this ${kind}`;
  for (const [f, kinds] of Object.entries(ONLY_FOR)) if (raw[f] !== undefined && raw[f] !== false && !kinds.includes(kind)) bad(`${f} has no effect on ${id} (kind ${kind}); it only works on: ${kinds.join(', ')}`);
  if (raw.highlight && ['cue', 'light', 'gap'].includes(kind)) bad(`highlight has no effect on ${id} (kind ${kind})`);
  if (raw.renderIn && kind === 'light') bad(`renderIn has no effect on ${id}: light objects are markers and never appear in exports`);
  if (raw.color !== undefined && !/^(#([0-9a-f]{3}|[0-9a-f]{6})|[a-z]+)$/i.test(raw.color)) bad(`color "${raw.color}" is not a colour like #c96a5b`);
}
/** size may be shorter for round things: [diameter] or [diameter, height]. Always stored as three numbers. */
function fullSize(size, kind, shape) {
  if (size.length === 3) return kind === 'plane' ? [size[0], 0.002, size[2]] : size;
  const [a, b] = size, round = kind === 'cue' ? shape || 'sphere' : kind;
  if (size.length === 1 && round === 'sphere') return [a, a, a];
  if (size.length === 2 && ['cylinder', 'pillar', 'cone'].includes(round)) return [a, b, a];
  if (size.length === 2 && round === 'plane') return [a, 0.002, b];
  return bad(`size of a ${round} needs three numbers`);
}
function checkObjectKey(p, o, k) {
  const id = `"${o.id}"`, end = Math.max(p.duration, evaluateClocks(p, p.duration).storyT);
  if (!Number.isFinite(k.t) || k.t < 0) bad(`${id}: a key needs t (seconds on the story clock)`);
  if (k.t > end + 1e-3) bad(`${id}: key at ${k.t}s is after the end of the take (${end.toFixed(2)}s on the story clock)`);
  if (k.easing && !OBJECT_EASINGS.includes(k.easing)) bad(`${id}: easing "${k.easing}" does not exist (use ${OBJECT_EASINGS.join(', ')})`);
  for (const [f, kinds] of Object.entries(KEY_ONLY_FOR)) if (k[f] !== undefined && !kinds.includes(o.kind)) bad(`${f} keys have no effect on ${id} (kind ${o.kind}); they only work on effects (kind cue)`);
  if (k.scale !== undefined && !(k.scale > 0)) bad(`${id}: scale must be above 0 (use visible:false to hide)`);
  if (Object.keys(k).every(f => ['t', 'easing'].includes(f)) && !o.keyframes?.length) bad(`${id}: the key at ${k.t}s sets nothing (pos, rot, scale, visible${o.kind === 'cue' ? ', opacity, emission' : ''})`);
}
/** cueStart / cueEnd on an ordinary object: the same thing written as visible keys. */
function windowToKeys(p, o) {
  const toStory = (t) => r3(evaluateClocks(p, clamp(t, 0, p.duration)).storyT), a = o.cueStart, b = o.cueEnd;
  delete o.cueStart; delete o.cueEnd;
  if (a > 0) upsertObjectKey(o, { t: 0, visible: false });
  upsertObjectKey(o, { t: toStory(a ?? 0), visible: true });
  if (b !== undefined && b < p.duration) upsertObjectKey(o, { t: toStory(b), visible: false });
}

/**
 * Keyframes of one object. Removals first, then upserts; a key within half a frame of an existing one updates it.
 * Key times are STORY seconds (the same as playback seconds unless there is a time warp).
 */
export function setObjectKeys(project, { id, keyframes = [], mode = 'upsert', removeTimes = [] } = {}) {
  const p = normalizeProject(project), o = p.objects.find(x => x.id === id);
  if (!o) bad(`Object "${id}" not found (ids: ${p.objects.map(x => x.id).join(', ') || 'none'})`);
  applyObjectKeys(p, o, { keyframes, mode, removeTimes });
  let peak = 0, at = 0;
  if (hasChannel(o, 'pos')) for (let t = 0; t <= p.duration; t += 1 / 48) { const v = objectSpeedAt(p, o, t); if (v > peak) { peak = v; at = t; } }
  return { project: p, id, keyframes: o.keyframes || [], peakSpeedMps: +peak.toFixed(2), peakAt: +at.toFixed(2) };
}
function applyObjectKeys(p, o, { keyframes = [], mode = 'upsert', removeTimes = [] }) {
  if (mode === 'replace') delete o.keyframes;
  const tol = halfFrame(p), missing = [];
  for (const t of removeTimes) {
    const n = o.keyframes?.length || 0;
    o.keyframes = (o.keyframes || []).filter(k => Math.abs(k.t - t) > tol);
    if (o.keyframes.length === n) missing.push(t);
  }
  if (missing.length) bad(`"${o.id}" has no key at ${missing.join('s, ')}s (keys: ${(o.keyframes || []).map(k => k.t).join(', ') || 'none'})`);
  const from = { keyframes: clone(o.keyframes || []) };
  for (const raw of keyframes) { checkObjectKey(p, o, raw); upsertObjectKey(o, { ...clone(raw), t: r3(raw.t) }, tol, from); }
  if (!o.keyframes?.length) delete o.keyframes;
}


export function setObjects(project, { upsert = [], remove = [], trackedSubject } = {}) {
  const p = normalizeProject(project);
  const removed = [];
  for (const id of remove) {
    const before = p.objects.length;
    p.objects = p.objects.filter(o => o.id !== id);
    if (p.objects.length < before) removed.push(id);
    if (p.trackedSubject === id) p.trackedSubject = null;
    if (p.actions) { p.actions = p.actions.filter(a => a.object !== id && ![a.by, a.from?.attach, a.to?.attach, a.to?.on, a.target].some(r => typeof r === 'string' && (r === id || r.startsWith(`${id}.`)))); if (!p.actions.length) delete p.actions; }
  }
  const touched = [];
  for (const raw of upsert) {
    const existing = raw.id ? p.objects.find(o => o.id === raw.id) : null;
    const { keyframes: newKeys, ...rawFields } = raw, kindNow = raw.kind ?? existing?.kind ?? 'pill';
    if (raw.kind && !OBJECT_KINDS.includes(raw.kind)) bad(`kind "${raw.kind}" does not exist (use ${OBJECT_KINDS.join(', ')})`);
    checkObjectFields(raw, kindNow);
    if (rawFields.size) rawFields.size = fullSize(rawFields.size, kindNow, raw.shape || existing?.shape);
    const finish = (o) => {
      if (o.kind !== 'cue' && (raw.cueStart !== undefined || raw.cueEnd !== undefined)) windowToKeys(p, o);
      if (newKeys) applyObjectKeys(p, o, { keyframes: newKeys, mode: 'replace' });
      if (raw.shots !== undefined) { if (raw.shots === null) delete o.shots; else { const n = shotList(p).length, over = raw.shots.filter(s => s > n); if (over.length) bad(`shots: the project has ${n} shot${n > 1 ? 's' : ''}; there is no shot ${over.join(', ')}`); } syncShotSets(p); }
      if (o.kind === 'mesh' && !o.model) bad(`"${o.id}": a mesh needs an imported model; use studio_import_model`);
      touched.push(o.id);
    };
    if (existing) {
      if (!newKeys) for (const [f, ch] of [['posStart', 'pos'], ['posEnd', 'pos'], ['rotY', 'rot']]) if (raw[f] !== undefined && !hasKeyedChannel(existing, ch) && hasChannel(existing, ch)) bad(`${f} has no effect on "${existing.id}": actions move it (${(p.actions || []).filter(x => x.object === existing.id).map(x => x.id).join(', ') || 'none'}). Change those with studio_action.`);
        else if (raw[f] !== undefined && hasChannel(existing, ch)) bad(`${f} has no effect on "${existing.id}": it has ${ch} keys. Change those with studio_set_object_keys.`);
      Object.assign(existing, clone(rawFields));
      if (raw.posStart && !raw.posEnd && existing.posEnd && raw.keepMotion !== true) existing.posEnd = clone(raw.posStart);
      delete existing.keepMotion;
      finish(existing);
    } else {
      const kind = OBJECT_KINDS.includes(raw.kind) ? raw.kind : 'pill';
      const id = raw.id || `${kind.toUpperCase()}_${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
      const small = p.sceneScale === 'tabletop', shape = kind === 'cue' ? raw.shape : null;
      const posStart = raw.posStart || [0, kind === 'cue' && !shape ? (small ? 0.3 : 1.5) : 0, 0];
      const o = { id, kind, rotY: 0, ...clone(OBJ_DEFAULTS[kind]), ...(kind === 'pill' ? nextPillIdentity(p.objects) : {}), size: starterSize(kind, shape, small), ...clone(rawFields), posStart, posEnd: raw.posEnd || clone(posStart) };
      delete o.keepMotion;
      if (kind === 'cue') {   // when does it show? cueStart/cueEnd, else its visible keys, else a moment (flash) or the whole take (shape)
        const timed = raw.cueStart !== undefined || raw.cueEnd !== undefined, keyed = newKeys?.some(k => k.visible !== undefined);
        if (!timed && keyed) { delete o.cueStart; delete o.cueEnd; }
        else if (raw.cueStart !== undefined && raw.cueEnd === undefined) o.cueEnd = r3(raw.cueStart + 0.3);
      }
      p.objects.push(o);
      finish(o);
    }
  }
  if (trackedSubject !== undefined) {
    if (trackedSubject && !p.objects.some(o => o.id === trackedSubject)) throw new Error(`trackedSubject "${trackedSubject}" not found`);
    p.trackedSubject = trackedSubject || null;
  }
  return { project: p, touched, removed };
}

/**
 * Removals first, then upserts. A key within half a frame of an existing key of the same shot updates it (and takes the new time).
 * Without mode nothing is ever removed; `removed` always lists the times of the keys that are gone.
 */
export function setKeyframes(project, args = {}) {
  const loose = (args.keyframes || []).filter(k => k.t === undefined);
  if (!loose.length) return setKeyframesTimed(project, args);
  loose.forEach((raw, i) => { if (raw.through === false || !raw.pos) bad(`Camera point ${i + 1} has no t. Only a path-shaping point may leave it out, and that needs pos`); });
  // the timed keys first, then every untimed point bends the stretch of path it lies closest to
  const r = setKeyframesTimed(project, { ...args, keyframes: (args.keyframes || []).filter(k => k.t !== undefined) });
  let q = r.project; const notes = r.note ? [r.note] : [];
  const spans = () => {
    const ms = movesOf(q), ks = [...q.keyframes].sort((a, b) => a.t - b.t), out = ms.map(m => ({ t0: m.key.t, t1: m.end.t, move: m }));
    for (let i = 0; i < ks.length - 1; i++) {
      const a = ks[i], b = ks[i + 1];
      if (a.easing === 'hold' || b.t - a.t < 0.1 || shotIndexAt(q, a.t + 1e-3) !== shotIndexAt(q, b.t - 1e-3) || ms.some(m => a.t >= m.key.t - 1e-3 && b.t <= m.end.t + 1e-3)) continue;
      out.push({ t0: a.t, t1: b.t, key: a });
    }
    return out;
  };
  const near = (s, pos) => { let best = null; for (let n = 1; n < 48; n++) { const t = s.t0 + (s.t1 - s.t0) * n / 48, d = len3(sub3(evaluateCameraAt(q, t, false).pos, pos)); if (!best || d < best.d) best = { d, t }; } return best; };
  const groups = new Map();
  for (const raw of loose) {
    const l = spans(); if (!l.length) bad('A point without t bends the path between two camera keys, and there are not two keys yet. Give the keys first (or use studio_move with "through")');
    const hit = l.map(s => ({ s, ...near(s, raw.pos) })).sort((a, b) => a.d - b.d)[0];
    const id = `${hit.s.t0}-${hit.s.t1}`; if (!groups.has(id)) groups.set(id, { s: hit.s, pts: [] }); groups.get(id).pts.push({ raw, t: hit.t });
  }
  const FEEL = { robo_snap: 'robo_snap', linear: 'linear', ease_in: 'ease_in', ease_out: 'ease_out', custom: 'smooth' };
  for (const { s, pts } of groups.values()) {
    pts.sort((a, b) => a.t - b.t);
    if (s.move) { q = setKeyframesTimed(q, { keyframes: pts.map(x => ({ ...x.raw, through: true, t: r3(x.t) })) }).project; notes.push(`${pts.length} point${pts.length > 1 ? 's' : ''} now bend${pts.length > 1 ? '' : 's'} the camera move ${s.t0}–${s.t1}s without stopping it`); continue; }
    // two plain keys + shaping points = one move: one speed from A to C, B only bends the way
    const feel = FEEL[s.key.easing] || 'smooth';
    const m = cameraMove(q, { type: 'path', t0: s.t0, t1: s.t1, from: { t: s.t0 }, to: { t: s.t1 }, through: pts.map(x => ({ pos: x.raw.pos, ...(x.raw.aim ? { aim: x.raw.aim } : {}) })), profile: feel, fit: false, clear: 'move', ...(s.key.allowOverLimit ? { allowOverLimit: true } : {}) });
    q = m.project; notes.push(`the keys at ${s.t0}s and ${s.t1}s are one ${feel.replace('_', ' ')} move now; ${pts.length} point${pts.length > 1 ? 's' : ''} bend${pts.length > 1 ? '' : 's'} its path without stopping the camera`);
  }
  return { ...r, project: q, count: q.keyframes.length, ...(notes.length ? { note: notes.join('; ') } : {}) };
}

function setKeyframesTimed(project, { mode = 'upsert', keyframes = [], removeTimes = [], clearRange = null } = {}) {
  const p = normalizeProject(project), tol = halfFrame(p), had = p.keyframes.map(k => k.t), kept = new Set(), notes = [];
  // a key without a time only shapes the path: it goes where the move passes closest to it
  keyframes = keyframes.map((raw, i) => {
    if (raw.t !== undefined) return raw;
    if (raw.through === false || !raw.pos) bad(`Camera key ${i + 1} has no t. Only a pass-through point may leave it out, and that needs pos`);
    const moves = movesOf(p); if (!moves.length) bad('A point without t shapes a camera move, and there is none yet. Make one with studio_move (its "through" takes the points), or give t');
    let best = null; for (const m of moves) for (let n = 1; n < 60; n++) { const t = m.key.t + (m.end.t - m.key.t) * n / 60, d = len3(sub3(m.compiled.at(t).pos, raw.pos)); if (!best || d < best.d) best = { d, t }; }
    return { ...raw, through: true, t: r3(best.t) };
  });
  if (mode === 'replace') p.keyframes = [];
  if (clearRange) p.keyframes = p.keyframes.filter(k => k.t < clearRange[0] - 1e-3 || k.t > clearRange[1] + 1e-3);
  for (const t of removeTimes) p.keyframes = p.keyframes.filter(k => Math.abs(k.t - t) > tol);
  const old = new Set(p.keyframes);   // only keys that were there before can be "the same key"
  for (const raw of keyframes) {
    const t = clamp(Number(raw.t), 0, p.duration);
    const existing = p.keyframes.find(k => Math.abs(k.t - t) < 1e-3) ||
      p.keyframes.filter(k => old.has(k) && Math.abs(k.t - t) <= tol && shotIndexAt(p, k.t) === shotIndexAt(p, t)).sort((x, y) => Math.abs(x.t - t) - Math.abs(y.t - t))[0];
    if (existing) { old.delete(existing); kept.add(existing.t); }
    const base = existing || makeKeyAt(p, t), within = !existing && movesOf(p).find(m => t > m.key.t + tol && t < m.end.t - tol);
    const k = { ...base, ...clone(raw), t: r3(t) };
    if (within && raw.through === undefined) {
      if (raw.easing === undefined && !raw.move) { k.through = true; notes.push(`the point at ${r3(t)}s lies inside a camera move: it shapes the path without stopping the camera (through: true). Send through: false to make the camera stop there`); }
      else notes.push(`the key at ${r3(t)}s splits the camera move that ran from ${within.key.t}s to ${within.end.t}s`);
    }
    if (k.through === false) delete k.through;
    if (existing?.through && raw.easing !== undefined && raw.through === undefined) { delete k.through; delete existing.through; }
    if (raw.focusTarget === null) { delete k.focusTarget; if (existing) delete existing.focusTarget; } else if (raw.focusTarget && !anchorPoint(p, raw.focusTarget, 0)) bad(`focusTarget "${raw.focusTarget}" does not exist (use an object id, or id.part such as woman.head)`);
    if (raw.allowOverLimit === false) { delete k.allowOverLimit; if (existing) delete existing.allowOverLimit; }
    if (k.easing === 'custom' && !k.curve) bad(`easing "custom" needs curve (key at ${t}s)`);
    if (raw.curve && k.easing !== 'custom') bad(`curve only works with easing "custom" (key at ${t}s)`);
    if (raw.easing && raw.easing !== 'custom') { delete k.curve; if (existing) delete existing.curve; }
    if (raw.easing && existing?.move) { delete k.move; delete existing.move; notes.push(`the camera move that started at ${r3(t)}s is an ordinary key now, because it got its own easing. Change the speed of a move with studio_move or studio_set_curve`); }
    if (k.easing && !EASINGS.includes(k.easing)) throw new Error(`Bad easing "${k.easing}" (use ${EASINGS.join(', ')})`);
    if (raw.snap && k.easing !== 'robo_snap') bad(`snap only works with easing "robo_snap" (key at ${t}s has "${k.easing}")`);
    if (k.snap && k.easing !== 'robo_snap') { delete k.snap; if (existing) delete existing.snap; }
    if (existing) Object.assign(existing, k); else p.keyframes.push(k);
  }
  p.keyframes.sort((a, b) => a.t - b.t);
  if (!p.keyframes.length) throw new Error('A project needs at least one camera keyframe');
  if (p.loop && !activeCuts(p).length) {   // the last frame is the first frame: an edit of either goes to both
    const end = keyframes.find(k => k.t >= p.duration - 1e-3), start = keyframes.some(k => k.t <= tol);
    if (end && !start) { const { t: _t, ...v } = p.keyframes.at(-1); Object.assign(p.keyframes[0], clone(v)); }
    syncMoveKeys(p);
  } else syncMoveKeys(p);
  const now = p.keyframes.map(k => k.t), removed = had.filter(t => !kept.has(t) && !now.some(n => Math.abs(n - t) <= tol));
  return { project: p, count: p.keyframes.length, removed: removed.length ? `removed ${removed.length} camera key${removed.length > 1 ? 's' : ''}: ${removed.map(t => `${t}s`).join(', ')}` : 'removed 0 camera keys', ...(notes.length ? { note: notes.join('; ') } : {}) };
}

export function setCuts(project, { cuts, add = [], remove = [] } = {}) {
  const p = normalizeProject(project);
  let list = cuts ? cuts.map(Number) : [...p.cuts];
  list = list.filter(c => !remove.some(r => Math.abs(r - c) < 0.05)).concat(add.map(Number));
  p.cuts = [...new Set(list.map(r3))].filter(c => c > 0.05 && (c < p.duration - 0.05 || p.cuts.includes(c))).sort((a, b) => a - b);
  // Guarantee each new shot starts with its own key so the cut is a real hard cut
  for (const c of activeCuts(p)) {
    if (!p.keyframes.some(k => Math.abs(k.t - c) < 1e-3)) p.keyframes.push(makeKeyAt(p, c));
  }
  p.keyframes.sort((a, b) => a.t - b.t);
  syncShotSets(p);
  return { project: p, cuts: activeCuts(p), shots: shotList(p) };
}

export function setOptics(project, args = {}) {
  const p = normalizeProject(project);
  const g = ['aspect', 'sensor', 'look', 'shutterAngle', 'dofEnabled', 'autoFocus', 'overlay', 'motionBlurPreview', 'autoNormalizeDepth', 'depthFar', 'depthNear', 'fps', 'name', 'sceneScale', 'loop'];
  const keyed = ['lens', 'aperture', 'focusDist', 'roll'].some(k => args[k] !== undefined);
  for (const k of ['shot', 't0', 't1']) if (args[k] !== undefined && !keyed) bad(`${k} only applies to lens, aperture, focusDist and roll; the other settings are for the whole take`);
  if (args.depthNear !== undefined || args.depthFar !== undefined) {
    if (args.autoNormalizeDepth) bad('depthNear / depthFar are ignored while autoNormalizeDepth is on; send one or the other');
    p.autoNormalizeDepth = false;
    const n = args.depthNear ?? p.depthNear ?? 0.6, f = args.depthFar ?? p.depthFar ?? 26;
    if (!(n > 0 && f > n)) bad(`depthNear (${n}) must be above 0 and smaller than depthFar (${f})`);
  }
  if (args.duration !== undefined) setDuration(p, args.duration);
  for (const k of g) if (args[k] !== undefined) p[k] = args[k];
  if (args.aspect && !ASPECTS[args.aspect]) throw new Error(`Bad aspect ${args.aspect} (use ${Object.keys(ASPECTS).join(', ')})`);
  if (args.sensor && !SENSORS[args.sensor]) throw new Error(`Bad sensor ${args.sensor} (use ${Object.keys(SENSORS).join(', ')})`);
  if (args.look && !LOOKS.includes(args.look)) throw new Error(`Bad look ${args.look} (use ${LOOKS.join(', ')})`);
  if (args.shutterAngle !== undefined) p.shutterAngle = clamp(Number(args.shutterAngle), 0, 360);
  // Per-key optics over a range / shot
  const keyFields = {};
  if (args.lens !== undefined) keyFields.lens = clamp(Number(args.lens), 8, 300);
  if (args.aperture !== undefined) keyFields.aperture = clamp(Number(args.aperture), 1.2, 22);
  if (args.focusDist !== undefined) keyFields.focusDist = args.focusDist === null ? null : clamp(Number(args.focusDist), 0.15, 200);
  if (args.roll !== undefined) keyFields.roll = clamp(Number(args.roll), -180, 180);
  if (keyFields.focusDist !== undefined && keyFields.focusDist !== null && args.autoFocus === undefined) p.autoFocus = false;
  let touched = 0;
  if (Object.keys(keyFields).length) {
    const [t0, t1] = (args.shot != null || args.t0 != null || args.t != null) ? resolveRange(p, args) : [0, p.duration];
    const idxs = keysInRange(p, t0, t1, args.shot != null || args.t0 != null || args.t != null);
    for (const i of idxs) { Object.assign(p.keyframes[i], keyFields); touched++; }
  }
  if (p.sceneScale === 'human') delete p.sceneScale;
  if (p.loop === false) delete p.loop;
  const out = syncMoveKeys(normalizeProject(p));
  return { project: out, keysTouched: touched, ...(args.depthNear !== undefined || args.depthFar !== undefined ? { depth: { near: out.depthNear, far: out.depthFar, automatic: false } } : {}) };
}

export function setRigAndShake(project, args = {}) {
  const p = normalizeProject(project);
  if (args.rig) args = { ...args, rig: rigId(args.rig) };
  if (args.rig && !RIGS[args.rig]) throw new Error(`Unknown rig ${args.rig} (use ${Object.keys(RIGS).join(', ')})`);
  if (args.limits !== undefined) {
    if (args.limits === null) delete p.rigLimits;
    else p.rigLimits = { ...(p.rigLimits || {}), ...args.limits };
    for (const k of Object.keys(p.rigLimits || {})) if (p.rigLimits[k] == null) delete p.rigLimits[k];
    if (p.rigLimits && !Object.keys(p.rigLimits).length) delete p.rigLimits;
  }
  const scoped = args.shot != null || args.t0 != null;
  if (args.track !== undefined && !scoped) bad('track needs a shot or t0/t1; for the whole take use trackedSubject in studio_set_objects');
  if (args.track && !p.objects.some(o => o.id === args.track)) bad(`track: object "${args.track}" not found`);
  if (args.clear && !scoped) bad('clear needs a shot or t0/t1; use clearRegions to remove every per-shot rig');
  if (scoped) {
    const [t0, t1] = args.shot != null ? (() => { const s = shotWindow(p, args.shot); return [s.t0, s.t1]; })() : resolveRange(p, args);
    const was = (p.rigRegions || []).find(r => Math.abs(r.t0 - t0) < 0.02 && Math.abs(r.t1 - t1) < 0.02);
    p.rigRegions = (p.rigRegions || []).filter(r => r.t1 <= t0 + 1e-3 || r.t0 >= t1 - 1e-3);
    if (!args.clear) {
      const reg = { id: 'rig_' + Math.round(t0 * 1000), t0: r3(t0), t1: r3(t1), rig: args.rig || rigAt(p, t0).rigId };
      if (was && Object.hasOwn(was, 'track')) { reg.track = was.track; if (was.trackBlend) reg.trackBlend = was.trackBlend; }   // a new rig does not stop the tracking
      if (args.track !== undefined) { reg.track = args.track; reg.trackBlend = 0.25; }
      if (args.shake) reg.shake = clone(args.shake);
      if (args.fpvBank !== undefined) reg.fpvBank = clamp(Number(args.fpvBank), 0, 1);
      p.rigRegions.push(reg);
    }
    p.rigRegions.sort((a, b) => a.t0 - b.t0);
  } else {
    if (args.rig) {
      p.rig = args.rig;
      if (args.applyRigDefaults !== false) { p.shake = { ...p.shake, ...RIGS[args.rig].shake }; p.fpvBank = RIGS[args.rig].fpvBank; }
    }
    if (args.shake) p.shake = { ...p.shake, ...args.shake };
    if (args.fpvBank !== undefined) p.fpvBank = clamp(Number(args.fpvBank), 0, 1);
    if (args.clearRegions) p.rigRegions = [];
  }
  return { project: p, rig: p.rig, rigRegions: p.rigRegions, shake: p.shake, fpvBank: p.fpvBank, limits: limitsFor(p, RIGS[p.rig] || RIGS.gimbal) };
}

const WARP_PRESETS = {
  bullet_time: { name: 'Bullet Time', storyScale: 0.08, camScale: 1.0 },
  slow_mo: { name: 'Slow-Mo 0.25x', storyScale: 0.25, camScale: 0.35 },
  hang_time: { name: 'Hang Time', storyScale: 0.15, camScale: 0.6 },
  speed_burst: { name: 'Speed Burst', storyScale: 2.0, camScale: 1.6 },
  hold_camera: { name: 'Hold Camera', storyScale: 1.0, camScale: 0.0 },
};
/** slowMoIntent: [{ t0, t1, factor?, text? }] = "make this look slow" for the video model only. Changes no clock. */
export function setTimeWarp(project, { add = [], update = [], remove = [], clear = false, slowMoIntent } = {}) {
  const p = normalizeProject(project);
  if (slowMoIntent !== undefined) {
    p.slowMoIntent = (slowMoIntent || []).map(s => {
      if (!(s.t1 > s.t0)) bad(`slowMoIntent: t1 (${s.t1}) must be after t0 (${s.t0})`);
      return { ...s, t0: r3(s.t0), t1: r3(Math.min(s.t1, p.duration)) };
    });
    if (!p.slowMoIntent.length) delete p.slowMoIntent;
  }
  if (clear) p.timeWarps = [];
  p.timeWarps = p.timeWarps.filter(w => !remove.includes(w.id) && !remove.includes(w.name));
  for (const u of update) {
    const w = p.timeWarps.find(x => x.id === u.id);
    if (!w) throw new Error(`Time warp "${u.id}" not found`);
    const { preset, ...rest } = u;
    Object.assign(w, clone(WARP_PRESETS[preset] || {}), clone(rest));
  }
  const added = [];
  for (const a of [...add, ...update]) if (a.object) { if (!p.objects.some(o => o.id === a.object)) bad(`object "${a.object}" not found`); if (a.camScale !== undefined) bad('camScale has no effect on a speed change for one object'); }
  for (const a of add) {
    const preset = WARP_PRESETS[a.preset] || {};
    const t0 = clamp(Number(a.t0), 0, p.duration);
    const t1 = clamp(Number(a.t1 ?? t0 + 2), t0 + 0.1, p.duration);
    const w = { id: a.id || `warp_${Math.round(t0 * 1000)}_${p.timeWarps.length}`, name: a.name || preset.name || 'Speed Warp',
      t0: r3(t0), t1: r3(t1), storyScale: Number(a.storyScale ?? preset.storyScale ?? 1), camScale: Number(a.camScale ?? preset.camScale ?? 1),
      blend: Number(a.blend ?? 0.25), ...(a.object ? { object: a.object } : {}) };
    if (a.object) { w.camScale = 1; w.name = a.name || `${preset.name || 'Own speed'} (${a.object})`; }
    p.timeWarps.push(w);
    added.push(w.id);
  }
  p.timeWarps.sort((a, b) => a.t0 - b.t0);
  syncShotSets(p);
  return { project: p, timeWarps: p.timeWarps, added, ...(p.slowMoIntent ? { slowMoIntent: p.slowMoIntent } : {}) };
}

export function setNotes(project, { notes, add = [], removeAt = [] } = {}) {
  const p = normalizeProject(project);
  if (notes) p.notes = notes.map(n => ({ t0: r3(n.t0), t1: r3(n.t1 ?? n.t0 + 1), text: String(n.text || '') }));
  p.notes = p.notes.filter(n => !removeAt.some(t => Math.abs(n.t0 - t) < 1e-3));
  for (const n of add) p.notes.push({ t0: r3(n.t0), t1: r3(n.t1 ?? n.t0 + 1), text: String(n.text || '') });
  p.notes.sort((a, b) => a.t0 - b.t0);
  const pacing = p.notes.filter(n => /["“][^"”]+["”]/.test(n.text)).map(n => {   // only spoken lines have a pace
    const quoted = (n.text.match(/["“]([^"”]+)["”]/g) || []).join(' ');
    const words = quoted ? quoted.split(/\s+/).filter(Boolean).length : 0;
    const win = Math.max(0.1, n.t1 - n.t0);
    return { t0: n.t0, t1: n.t1, dialogueWords: words, wordsPerSec: +(words / win).toFixed(2), fitsPace: words / win <= 3.0 };
  });
  return { project: p, notes: p.notes, pacing };
}

const MARKER_COLORS = ['#f5c542', '#4fd1c5', '#f97373', '#a78bfa', '#7ee2b8', '#ffffff'];
/** Timeline markers / bookmarks (named beats such as "impact", "title card"). */
export function setMarkers(project, { markers, add = [], removeAt = [] } = {}) {
  const p = normalizeProject(project);
  const mk = (m, i) => ({ t: r3(clamp(Number(m.t), 0, p.duration)), label: String(m.label ?? `M${i + 1}`).slice(0, 40), color: m.color || MARKER_COLORS[i % MARKER_COLORS.length] });
  if (markers) p.markers = markers.map(mk);
  p.markers = p.markers.filter(m => !removeAt.some(t => Math.abs(m.t - t) < 1e-3));
  for (const m of add) {
    p.markers = p.markers.filter(x => Math.abs(x.t - m.t) > 1e-3);
    p.markers.push(mk(m, p.markers.length));
  }
  p.markers.sort((a, b) => a.t - b.t);
  return { project: p, markers: p.markers };
}

// ---------------------------------------------------------------------------
// Fit to rig, whole scene in one call, storyboard times
// ---------------------------------------------------------------------------
/** Re-times (and if that is enough, only re-eases) the camera so the rig can really do it. Positions and aims stay. */
export function fitRig(project, args = {}) {
  const p = normalizeProject(project);
  const [t0, t1] = args.shot != null ? (() => { const s = shotWindow(p, args.shot); return [s.t0, s.t1]; })() : [args.t0 ?? 0, args.t1 ?? p.duration];
  const r = fitToRig(p, { t0, t1, method: args.method, pin: args.pin });
  syncMoveKeys(p);
  // a marker that sat on a key which moved now points at something else
  const adrift = (p.markers || []).flatMap(m => r.changes.filter(c => c.movedTo !== undefined && Math.abs(c.key - m.t) <= halfFrame(p)).map(c => `"${m.label}" at ${m.t}s: its camera key is now at ${c.movedTo}s`));
  return { project: p, range: [r3(t0), r3(t1)], ...r, ...(adrift.length ? { markersToCheck: adrift, hint: 'Use pin to keep such keys in place, or move the markers.' } : {}) };
}

/** Puts an imported shape (answer of /api/models) into the scene, or swaps the shape of an existing object. */
export function placeModel(project, { model, proportions }, { id, name, longestSide, pos, rotY, color, track } = {}) {
  const L = longestSide ?? (project.sceneScale === 'tabletop' ? 0.3 : 1), size = proportions.map(v => +(v * L).toFixed(4));
  const key = id || model.toUpperCase().replace(/[^A-Z0-9_]+/g, '_'), known = (project.objects || []).some(o => o.id === key);
  const r = setObjects(project, { upsert: [{ id: key, kind: 'mesh', model, size, ...(known ? {} : { name: name || model }), ...(pos ? { posStart: pos } : {}), ...(rotY !== undefined ? { rotY } : {}), ...(color ? { color } : {}) }], ...(track ? { trackedSubject: key } : {}) });
  return { ...r, size };
}

const pack = (fn) => (p, list) => fn(p, { actions: list });
const SCENE_STEPS = [
  ['optics', setOptics], ['timeWarps', setTimeWarp], ['objects', setObjects],
  ['objectKeys', (p, list) => list.reduce((acc, k) => ({ project: setObjectKeys(acc.project, k).project }), { project: p })],
  ['cuts', (p, cuts) => setCuts(p, { cuts })], ['camera', setKeyframes], ['move', (p, list) => [].concat(list).reduce((acc, m) => cameraMove(acc.project, m), { project: p })], ['actions', pack(setActions)],
  ['rig', (p, list) => [].concat(list).reduce((acc, r) => ({ project: setRigAndShake(acc.project, r).project }), { project: p })],
  ['notes', (p, notes) => setNotes(p, { notes })], ['markers', (p, markers) => setMarkers(p, { markers })],
];
/** Everything at once, all or nothing: an error in any part names the part and leaves the project untouched. */
export function applyScene(project, spec = {}) {
  let p = normalizeProject(project);
  const done = [];
  for (const [part, fn] of SCENE_STEPS) {
    if (spec[part] === undefined) continue;
    try { p = fn(p, spec[part]).project; } catch (e) { bad(`${part}: ${e.message} (nothing was changed)`); }
    done.push(part);
  }
  let fit = null;
  if (spec.fitToRig) { const r = fitRig(p); p = r.project; const { project: _p, ...rest } = r; fit = rest; done.push('fitToRig'); }
  return { project: p, applied: done, ...(fit ? { fit } : {}) };
}

/** Adds, changes or removes reference stills. The picture files themselves live in stills/. */
export function setStills(project, { add = [], remove = [] } = {}) {
  const p = normalizeProject(project), known = (n) => (p.stills || []).find(s => s.name.toLowerCase() === String(n).toLowerCase());
  for (const n of remove) if (!known(n)) bad(`There is no still "${n}"`);
  p.stills = (p.stills || []).filter(s => !remove.some(n => n.toLowerCase() === s.name.toLowerCase()));
  for (const s of add) {
    const old = known(s.name), mark = p.markers.find(m => m.label.toLowerCase().startsWith(String(s.name).toLowerCase()));
    const next = { ...(old || {}), ...clone(s), t: r3(clamp(Number(s.t ?? old?.t ?? mark?.t ?? 0), 0, p.duration)) };
    if (!next.file && !next.targets) bad(`Still "${s.name}" needs a picture file`);
    p.stills = p.stills.filter(x => x !== old).concat(next);
  }
  p.stills.sort((a, b) => a.t - b.t);
  if (!p.stills.length) delete p.stills;
  return { project: p, stills: (p.stills || []).map(s => ({ name: s.name, t: s.t, ...(s.targets ? { targets: s.targets.length } : {}) })) };
}

/** What is going on at t, for a storyboard label. */
export function activeObjects(project, t) {
  const storyT = evaluateClocks(project, t).storyT;
  return (project.objects || []).filter(o => isAnimated(o) && hasObjectKeys(o)).map(o => `${o.id}: ${activityAt(o, storyT)}`);
}
