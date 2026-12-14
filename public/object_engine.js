// FrameZero Studio — object evaluation: where a thing is, how it is turned, how big and how visible, at any time.
// One source of truth for the renderer, camera tracking, audit, telemetry, timeline and prompt compiler.
//
// An object without `keyframes` moves in a straight line posStart → posEnd over the whole take (story time).
// `keyframes: [{ t, pos?, rot?, scale?, visible?, opacity?, emission?, easing? }]` are on the STORY clock, so bullet time
// and slow motion slow them down like everything else. A field left out of a key keeps the value of the key before it.
import { evaluateClocks } from './clocks.js';
import { drivenState, isDriven } from './actions.js';
import { bezier, isBezier, monotoneCurve } from './profiles.js';

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

export const OBJECT_KINDS = ['pill', 'box', 'pillar', 'cone', 'vehicle', 'cue', 'cylinder', 'sphere', 'plane', 'cove', 'mesh', 'light'];
export const CUE_SHAPES = ['sphere', 'box', 'strip', 'disc', 'ring', 'burst', 'cone'];
export const LIGHT_ROLES = ['key', 'rim', 'strip', 'fill'];
export const RENDER_IN = ['both', 'previz', 'export'];
export const OBJECT_EASINGS = ['linear', 'ease', 'catmull', 'hold', 'robo_snap', 'slam', 'bounce', 'ease_in', 'ease_out', 'custom'];
export const OBJECT_KEY_FIELDS = ['t', 'pos', 'rot', 'scale', 'visible', 'opacity', 'emission', 'easing', 'ease', 'curve'];

// ---------------------------------------------------------------------------
// Easing curves (u, result in 0..1)
// ---------------------------------------------------------------------------
const smoother = (u) => u * u * u * (u * (6 * u - 15) + 10);
const snap = (u) => {
  if (u <= 0 || u >= 1) return clamp(u, 0, 1);
  const v = u < 0.5 ? Math.pow(2, 12 * u - 6) / 2 : (2 - Math.pow(2, -12 * u + 6)) / 2;
  return (v - 1 / 128) / (1 - 1 / 64);
};
/** Falls like a thrown weight (arrives at full speed), then 3 shrinking bounces. Contact at 36% of the segment. */
const bounce = (u) => {
  const n = 7.5625, d = 2.75;
  if (u < 1 / d) return n * u * u;
  if (u < 2 / d) return n * (u -= 1.5 / d) * u + 0.75;
  if (u < 2.5 / d) return n * (u -= 2.25 / d) * u + 0.9375;
  return n * (u -= 2.625 / d) * u + 0.984375;
};
export const OBJECT_CURVES = {
  linear: (u) => u, ease: smoother, catmull: (u) => u, hold: () => 0, robo_snap: snap,
  slam: (u) => u * u * u,   // keeps accelerating and stops dead on the key: the impact
  bounce, ease_in: (u) => u * u, ease_out: (u) => 1 - (1 - u) ** 2,
};
/** Easing name, or a custom curve ([x1,y1,x2,y2] handles, or [[t, value], …]), as a function of 0..1. */
const curveOf = (e, curve) => { const c = Array.isArray(e) ? e : e === 'custom' ? curve : null; return c ? (isBezier(c) ? (u) => bezier(c, u) : monotoneCurve(c)) : OBJECT_CURVES[e] || smoother; };

// ---------------------------------------------------------------------------
// Key evaluation
// ---------------------------------------------------------------------------
const keysOf = (o) => (Array.isArray(o?.keyframes) && o.keyframes.length ? o.keyframes : null);
export const hasObjectKeys = (o) => Boolean(keysOf(o));
/** Only keys placed by hand or by Claude, without actions. */
export const hasKeyedChannel = (o, field) => Boolean(keysOf(o)?.some(k => k[field] !== undefined && k[field] !== null));
/** Does this change by keys, or because an action moves the object? */
export const hasChannel = (o, field) => hasKeyedChannel(o, field) || ((field === 'pos' || field === 'rot') && isDriven(o));

/** Value of a channel at key i, carried forward from earlier keys when the key leaves it out. */
function carried(keys, i, field, base) {
  for (; i >= 0; i--) if (keys[i][field] !== undefined && keys[i][field] !== null) return keys[i][field];
  return base;
}
const modeOf = (k) => k.easing || 'ease';
const asVec = (v) => (Array.isArray(v) ? v : [v]);

function channelAt(keys, i, t, field, base) {
  const a = asVec(carried(keys, i, field, base));
  if (i >= keys.length - 1) return a;
  const b = asVec(carried(keys, i + 1, field, base));
  if (a.every((v, c) => v === b[c])) return a;
  const k = keys[i], mode = k.ease?.[field] || modeOf(k), dt = Math.max(keys[i + 1].t - k.t, 1e-6), u = clamp((t - k.t) / dt, 0, 1);
  if (mode === 'hold') return a;
  if (mode !== 'catmull') { const e = curveOf(mode, k.curve)(u); return a.map((v, c) => v + (b[c] - v) * e); }
  // Smooth curve through the keys. A neighbour segment that eases, holds or slams stops dead at the shared key, so the
  // curve must arrive there at rest too: otherwise it swings past the key (a shoe would dip into its plinth).
  const flows = (j) => j >= 0 && j < keys.length - 1 && ['catmull', 'linear'].includes(modeOf(keys[j]));
  const tangent = (j) => {
    if (!flows(j - 1) || !flows(j)) return a.map(() => 0);
    const p = asVec(carried(keys, j - 1, field, base)), n = asVec(carried(keys, j + 1, field, base));
    return p.map((v, c) => (n[c] - v) / Math.max(keys[j + 1].t - keys[j - 1].t, 1e-6));
  };
  const m1 = tangent(i), m2 = tangent(i + 1), s2 = u * u, s3 = s2 * u;
  return a.map((v, c) => (2 * s3 - 3 * s2 + 1) * v + (s3 - 2 * s2 + u) * dt * m1[c] + (-2 * s3 + 3 * s2) * b[c] + (s3 - s2) * dt * m2[c]);
}

function keyIndexAt(keys, t) {
  let i = 0;
  while (i < keys.length - 1 && t >= keys[i + 1].t - 1e-6) i++;
  return i;
}

/** Position only (metres). Cheap path used by camera tracking and the audit. */
export function evaluateObjectPos(obj, storyT, duration) {
  const s = drivenState(obj, storyT);
  return s ? s.pos : keysPos(obj, storyT, duration);
}
function keysPos(obj, storyT, duration) {
  const p0 = obj.posStart || [0, 0, 0];
  const keys = keysOf(obj);
  if (keys && hasKeyedChannel(obj, 'pos')) return [...channelAt(keys, keyIndexAt(keys, storyT), storyT, 'pos', p0)];
  const u = clamp(storyT / Math.max(duration, 0.001), 0, 1);
  const p1 = obj.posEnd || p0;
  return [p0[0] + (p1[0] - p0[0]) * u, p0[1] + (p1[1] - p0[1]) * u, p0[2] + (p1[2] - p0[2]) * u];
}

/**
 * Full state at story time: { pos [m], rot [deg x, y, z], scale, visible, opacity, emission }.
 * rot is yaw first (y), then pitch (x), then roll (z), turning around the object's middle. Without rot keys: rotY (radians).
 */
export function evaluateObject(obj, storyT, duration) { return drivenState(obj, storyT) || evaluateKeys(obj, storyT, duration); }
/** The same from its own keys only, before actions and rules. */
export function evaluateKeys(obj, storyT, duration) {
  const keys = keysOf(obj), pos = keysPos(obj, storyT, duration);
  const rest = { pos, rot: [0, (obj.rotY || 0) * 180 / Math.PI, 0], scale: 1, visible: true, opacity: defaultOpacity(obj), emission: 1 };
  if (!keys) return rest;
  const i = keyIndexAt(keys, storyT), before = storyT < keys[0].t - 1e-6;
  // before the first key everything is in its first-key state
  const visible = before ? carried(keys, 0, 'visible', true) : carried(keys, i, 'visible', true);
  return {
    pos,
    rot: hasKeyedChannel(obj, 'rot') ? [...channelAt(keys, i, storyT, 'rot', rest.rot)] : rest.rot,
    scale: Math.max(0.001, channelAt(keys, i, storyT, 'scale', 1)[0]),
    visible: visible !== false,
    opacity: clamp(channelAt(keys, i, storyT, 'opacity', rest.opacity)[0], 0, 1),
    emission: Math.max(0, channelAt(keys, i, storyT, 'emission', 1)[0]),
  };
}
const defaultOpacity = (o) => (o.kind === 'cue' && o.shape === 'cone' ? 0.35 : 1);

// ---------------------------------------------------------------------------
// Anchors and body
// ---------------------------------------------------------------------------
/** 'base' = pos is the middle of the underside (every kind); 'center' = older effect objects, whose pos is their middle. */
export const anchorOf = (o) => o.anchor || (o.kind === 'cue' && !o.shape ? 'center' : 'base');

/** Point inside the object at `frac` of its height (0 = underside, 1 = top). Cameras aim and focus on this. */
export function objectPoint(o, storyT, duration, frac = 0.5) {
  const p = evaluateObjectPos(o, storyT, duration);
  const scale = hasChannel(o, 'scale') ? evaluateObject(o, storyT, duration).scale : 1;
  return [p[0], p[1] + (o.size?.[1] || 1.8) * scale * frac, p[2]];
}

// ---------------------------------------------------------------------------
// Effects (cues): visible window and progress
// ---------------------------------------------------------------------------
/** Playback seconds [from, to] in which an effect shows. Both ends left out = the whole take. */
export function cueWindow(o, duration) {
  if (o.cueStart === undefined && o.cueEnd === undefined) return [0, duration];
  const a = o.cueStart ?? 0;
  return [a, o.cueEnd ?? duration];
}
/** 0..1 through the effect's life: rings grow and bursts spray with it. Uses visible keys when there is no cue window. */
export function cueProgress(o, t, storyT, duration) {
  let [a, b] = cueWindow(o, duration), now = t;
  if (o.cueStart === undefined && o.cueEnd === undefined && hasChannel(o, 'visible')) {
    const ks = o.keyframes, on = ks.filter(k => k.visible === true && k.t <= storyT + 1e-6).pop() || ks.find(k => k.visible === true);
    const off = on && ks.find(k => k.visible === false && k.t > on.t);
    a = on?.t ?? 0; b = off?.t ?? duration; now = storyT;
  }
  return clamp((now - a) / Math.max(b - a, 1e-3), 0, 1);
}

/** Everything the renderer needs at playback time t. `pass`: 'director' | 'final' (studio window) | 'export'. */
export function renderStateAt(o, t, storyT, duration, pass = 'final') {
  const s = evaluateObject(o, storyT, duration);
  if (o.kind === 'cue') {
    const [a, b] = cueWindow(o, duration);
    if (t < a || t > b) s.visible = false;
    s.progress = cueProgress(o, t, storyT, duration);
    // a shockwave or spray that never fades would simply vanish: fade it unless the opacity is keyed
    if ((o.shape === 'ring' || o.shape === 'burst') && !hasChannel(o, 'opacity')) s.opacity = 1 - s.progress * s.progress;
    if (s.opacity < 0.01) s.visible = false;
  }
  if (o.kind === 'light') { if (pass !== 'director') s.visible = false; }
  else if (o.renderIn === 'previz' && pass === 'export') s.visible = false;
  else if (o.renderIn === 'export' && pass !== 'export') s.visible = false;
  return s;
}
/** Does this object appear as geometry in stills, sheets and video? */
export const inExports = (o) => o.kind !== 'light' && o.renderIn !== 'previz';

// ---------------------------------------------------------------------------
// Motion over time
// ---------------------------------------------------------------------------
/**
 * Adds or changes one key of an object, in place. A key within `tol` seconds is updated (and takes the new time) instead of
 * getting a twin. Returns the key. `from` = the object before a batch edit, so new keys never swallow each other.
 */
export function upsertObjectKey(o, key, tol = 1 / 48, from = o) {
  const near = (from.keyframes || []).filter(k => Math.abs(k.t - key.t) <= tol + 1e-9).sort((a, b) => Math.abs(a.t - key.t) - Math.abs(b.t - key.t))[0];
  o.keyframes = o.keyframes || [];
  let k = near && o.keyframes.find(x => x.t === near.t) || o.keyframes.find(x => Math.abs(x.t - key.t) < 1e-3);
  if (k) Object.assign(k, key); else o.keyframes.push(k = { ...key });
  o.keyframes.sort((a, b) => a.t - b.t);
  return k;
}
/**
 * Makes an object ready for hand animation, in place: what it does now becomes its first keys, so nothing moves differently
 * until a key is changed. Already keyed objects only get the position they were missing.
 */
export function startObjectKeys(o, duration) {
  if (hasKeyedChannel(o, 'pos')) return o;
  const a = [...(o.posStart || [0, 0, 0])], b = [...(o.posEnd || a)];
  if (isLinear(o)) { upsertObjectKey(o, { t: 0, pos: a, easing: 'linear' }, 1e-3); upsertObjectKey(o, { t: duration, pos: b }, 1e-3); }
  else upsertObjectKey(o, { t: 0, pos: a }, 1e-3);
  return o;
}
/** Short label of what an object is doing at story time t: "rest", "hidden", "robo_snap"… */
export function activityAt(o, storyT) {
  const keys = keysOf(o);
  if (!keys || isDriven(o)) return isAnimated(o) ? 'moving' : 'rest';
  const i = keyIndexAt(keys, storyT), f = (n) => JSON.stringify(['pos', 'rot', 'scale', 'opacity', 'emission'].map(c => carried(keys, n, c, null)));
  if (carried(keys, storyT < keys[0].t ? 0 : i, 'visible', true) === false) return 'hidden';
  if (storyT < keys[0].t || i >= keys.length - 1 || f(i) === f(i + 1)) return hasChannel(o, 'pos') || !isLinear(o) ? 'rest' : 'moving';
  return modeOf(keys[i]) === 'hold' ? 'rest' : modeOf(keys[i]);
}
const isLinear = (o) => Boolean(o.posEnd && o.posStart && o.posEnd.some((v, i) => Math.abs(v - o.posStart[i]) > 1e-4));

/** True when anything about the object changes during the take. */
export function isAnimated(o) {
  if (keysOf(o) || isDriven(o)) return true;
  return isLinear(o);
}
/** Speed in m/s of playback time (slow motion makes it slower). */
export function objectSpeedAt(project, o, t, dt = 1 / 48) {
  const a = Math.max(0, t - dt), b = Math.min(project.duration, t + dt);
  const p = evaluateObjectPos(o, evaluateClocks(project, a).storyT, project.duration), q = evaluateObjectPos(o, evaluateClocks(project, b).storyT, project.duration);
  return Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) / Math.max(b - a, 1e-6);
}
/** Playback time at which the story clock reads `storyT` (object keys are stored on the story clock). */
export function playbackAtStory(project, storyT) {
  if (!(project.timeWarps || []).length) return storyT;
  let a = 0, b = project.duration;
  if (evaluateClocks(project, b).storyT <= storyT) return b;
  for (let i = 0; i < 30; i++) { const m = (a + b) / 2; if (evaluateClocks(project, m).storyT < storyT) a = m; else b = m; }
  return (a + b) / 2;
}

// ---------------------------------------------------------------------------
// Starting sizes for new objects (shared by the studio window and Claude's tools)
// ---------------------------------------------------------------------------
const SIZES = { pill: [0.5, 1.8, 0.36], box: [3, 4, 3], pillar: [0.4, 4, 0.4], cone: [1.8, 5, 1.8], vehicle: [1.85, 1.45, 4.3], cue: [0.65, 0.65, 0.65],
  cylinder: [1, 1, 1], sphere: [1, 1, 1], plane: [6, 0.002, 6], cove: [12, 6, 10], mesh: [1, 1, 1], light: [0.8, 0.8, 0.1] };
const TABLETOP_SIZES = { pill: [0.12, 0.3, 0.12], box: [0.3, 0.2, 0.3], pillar: [0.06, 0.5, 0.06], cone: [0.2, 0.3, 0.2], vehicle: [0.08, 0.06, 0.18], cue: [0.15, 0.15, 0.15],
  cylinder: [0.4, 0.2, 0.4], sphere: [0.15, 0.15, 0.15], plane: [3, 0.002, 3], cove: [8, 3, 6], mesh: [0.3, 0.3, 0.3], light: [0.3, 0.3, 0.04] };
const CUE_SIZES = { sphere: [0.65, 0.65, 0.65], box: [0.5, 0.5, 0.5], strip: [1.2, 0.06, 0.06], disc: [1, 0.02, 1], ring: [0.3, 0.04, 2], burst: [2, 0.8, 0.04], cone: [1.2, 2, 1.2] };
export function starterSize(kind, shape = null, tabletop = false) {
  if (kind === 'cue' && shape) return CUE_SIZES[shape].map(v => +(v * (tabletop ? 0.2 : 1)).toFixed(4));
  return [...(tabletop ? TABLETOP_SIZES : SIZES)[kind]];
}
