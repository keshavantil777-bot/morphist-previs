// FrameZero Studio — what people do with props, as named actions instead of positions: hold, toss, catch, hand over, place, drop…
// plus rules a prop follows for a while (face the camera, stay upright, spin, sway). They are stored in project.actions on the
// STORY clock and turned into motion here: flights are real parabolas, hands wind up, give way on a catch and sway while holding.
//
// project.actions: [{ id, action, object, t0, t1?, by?: "woman.hand_L", from?: {attach|point}, to?: {attach|point|on}, flightTime?, apexHeight?,
//                     spin?: {axis, turns}, endFacing?: 'camera'|objectId, hang?, height?, amount?, maxTurnRate?, weight?, blend?, target? }]
import { personParts, elbow } from './body.js';
import { evaluateKeys, hasObjectKeys } from './object_engine.js';
import { evaluateClocks, smootherstep } from './clocks.js';

export const G = 9.81;
export const MOTIONS = ['hold', 'toss', 'throw', 'catch', 'hand_off', 'place', 'drop', 'spin_reveal', 'float'];
export const RULES = ['face_camera', 'face_object', 'keep_upright', 'spin', 'idle'];
export const ACTION_KINDS = [...MOTIONS, ...RULES];
export const ACTION_NAMES = { hold: 'Hold', toss: 'Toss', throw: 'Throw', catch: 'Catch', hand_off: 'Hand over', place: 'Put down', drop: 'Drop', spin_reveal: 'Spin reveal', float: 'Float', face_camera: 'Face camera', face_object: 'Face object', keep_upright: 'Stay upright', spin: 'Spin', idle: 'Sway' };
export const SPIN_AXES = { x: 0, y: 1, z: 2, end_over_end: 0, flat: 1, roll: 2 };
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k], sub = (a, b) => add(a, b, -1), len = (a) => Math.hypot(a[0], a[1], a[2]);
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x), near = (d) => ((d + 180) % 360 + 360) % 360 - 180, DEG = 180 / Math.PI;
const yawTo = (a, b) => Math.atan2(b[0] - a[0], b[2] - a[2]) * DEG;
const num = (v, d) => (Number.isFinite(v) ? v : d);

// ---------------------------------------------------------------------------
// Which project an object belongs to (objects are evaluated on their own all over the studio)
// ---------------------------------------------------------------------------
const owner = new WeakMap(), compiled = new WeakMap();
let cameraProbe = null;   // (project, storyT) => camera position; set by camera_engine.js
export const setCameraProbe = (fn) => { cameraProbe = fn; };

/** Called whenever a project is evaluated. Cheap when it has no actions. */
export function linkProject(p) {
  const now = compiled.get(p), any = p.actions?.length || (p.timeWarps || []).some(w => w.object);
  if (!any) { if (now) { for (const o of now.driven) if (owner.get(o) === p) owner.delete(o); compiled.delete(p); } return; }
  const ids = new Set(), list = p.actions || [];
  for (const a of list) for (const r of [a.object, a.by, a.from?.attach, a.to?.attach, a.to?.on, a.target]) if (typeof r === 'string') ids.add(r.split('.')[0]);
  let sig = JSON.stringify([list, p.duration, p.timeWarps]);
  for (const o of p.objects || []) if (ids.has(o.id)) sig += JSON.stringify(o);
  if (list.some(a => a.endFacing === 'camera' || a.action === 'face_camera')) sig += JSON.stringify(p.keyframes);
  if (now?.sig === sig && now.objects === p.objects && now.n === p.objects.length && now.driven.every(o => owner.get(o) === p)) return;
  if (now) for (const o of now.driven) owner.delete(o);
  const c = { sig, objects: p.objects, n: p.objects.length, driven: [], run: null };
  compiled.set(p, c);
  const moves = new Set(list.map(a => a.object)), slowed = new Set((p.timeWarps || []).map(w => w.object).filter(Boolean));
  c.run = compile(p);
  c.driven = p.objects.filter(o => moves.has(o.id) || slowed.has(o.id));
  for (const o of c.driven) owner.set(o, p);
}
const runOf = (p) => { linkProject(p); return compiled.get(p)?.run || null; };
/** Is this object moved by actions, rules or its own speed change? */
export const isDriven = (o) => { const p = owner.get(o); return Boolean(p && compiled.get(p)?.run?.tracks.has(o.id)); };
/** State of a driven object at a story time, or null. */
export function drivenState(o, storyT) {
  const p = owner.get(o), run = p && compiled.get(p)?.run;
  return run?.tracks.has(o.id) ? run.state(o, storyT) : null;
}
/** What the solver noticed: [{ t, object, type, text, value, limit }] */
export const actionProblems = (p) => runOf(p)?.problems || [];
/** Actions with everything filled in (end times, flight time, apex, landing point). */
export const solvedActions = (p) => runOf(p)?.actions || [];
/** When something is in a hand: [{ object, hand, t0, t1 }] */
export const heldSpans = (p) => runOf(p)?.held || [];

// ---------------------------------------------------------------------------
// People's hands
// ---------------------------------------------------------------------------
/** "woman.hand_L" → { person, side, key } */
export function handRef(p, ref) {
  const m = /^(.+)\.(?:hand_?)?(l|r|left|right)(?:_?hand)?$/i.exec(String(ref || '')), person = m && (p.objects || []).find(o => o.id === m[1] && o.kind === 'pill');
  if (!person) return null;
  const side = /^l/i.test(m[2]) ? 'L' : 'R';
  return { person, side, key: `${person.id}.${side}` };
}
const bodyAt = (p, o, t) => { const s = evaluateKeys(o, t, p.duration); return { pos: s.pos, yaw: s.rot[1] / DEG }; };
const toWorld = (b, q) => { const c = Math.cos(b.yaw), s = Math.sin(b.yaw); return [b.pos[0] + q[0] * c + q[2] * s, b.pos[1] + q[1], b.pos[2] - q[0] * s + q[2] * c]; };
const turnOnly = (yaw, v) => { const c = Math.cos(yaw), s = Math.sin(yaw); return [v[0] * c - v[2] * s, v[1], v[0] * s + v[2] * c]; };   // world direction → the person's own
const toLocal = (b, w) => turnOnly(b.yaw, sub(w, b.pos));

/** World position of a hand at a story time: where its actions put it, else hanging at the side. */
export function handAt(p, person, side, storyT) {
  const q = p.actions?.length ? runOf(p)?.hand(`${person.id}.${side}`, storyT) : null;
  return toWorld(bodyAt(p, person, storyT), q || personParts(person).points[`rest_${side}`]);
}
/** Shoulder, elbow and hand of both arms in the person's own space (for the mannequin). */
export function armsAt(p, person, storyT) {
  const parts = personParts(person), b = bodyAt(p, person, storyT), out = {};
  for (const side of ['L', 'R']) { const a = parts.points[`shoulder_${side}`]; out[side] = { shoulder: a, ...elbow(a, toLocal(b, handAt(p, person, side, storyT)), parts.upperArm, parts.foreArm) }; }
  return out;
}

const PARTS = { top: [0, 1, 0], cap: [0, 1, 0], bottom: [0, 0, 0], base: [0, 0, 0], center: [0, 0.5, 0], front: [0, 0.5, 0.5], label: [0, 0.5, 0.5], back: [0, 0.5, -0.5], left: [0.5, 0.5, 0], right: [-0.5, 0.5, 0],
  // vehicles drive towards +Z
  driver: [0.22, 0.75, 0.05], bonnet: [0, 0.62, 0.36], roof: [0, 1, -0.05], wheel_FL: [0.45, 0.22, 0.32], wheel_FR: [-0.45, 0.22, 0.32], wheel_BL: [0.45, 0.22, -0.32], wheel_BR: [-0.45, 0.22, -0.32],
  door: [0, 0.4, 0.5], window: [0, 0.65, 0.5] };
/** Names usable after "objectId." for this object. */
export function anchorNames(o) {
  if (o.kind === 'pill') return ['head', 'face', 'eyes', 'neck', 'chest', 'waist', 'hips', 'feet', 'front', 'back', 'shoulder_L', 'shoulder_R', 'hand_L', 'hand_R'];
  const extra = { vehicle: ['driver', 'bonnet', 'roof', 'wheel_FL', 'wheel_FR', 'wheel_BL', 'wheel_BR'], box: ['door', 'window', 'label'], cylinder: ['label', 'cap', 'base'], mesh: ['label', 'cap', 'base'] }[o.kind] || [];
  return ['top', 'bottom', 'center', 'front', 'back', 'left', 'right', ...extra];
}
/** World point of "id" (its middle; a person's chest) or "id.part", at a story time. Null when there is no such thing. */
export function anchorPoint(p, ref, storyT) {
  const s = String(ref || ''), dot = s.lastIndexOf('.'), whole = (p.objects || []).find(o => o.id === s), o = whole || (dot > 0 && (p.objects || []).find(x => x.id === s.slice(0, dot)));
  if (!o) return null;
  const part = whole ? (o.kind === 'pill' ? 'chest' : 'center') : s.slice(dot + 1);
  if (!whole && handRef(p, s)) return handAt(p, o, handRef(p, s).side, storyT);
  if (!anchorNames(o).includes(part)) return null;
  if (o.kind === 'pill') return toWorld(bodyAt(p, o, storyT), personParts(o).points[part]);
  const f = PARTS[part], st = drivenState(o, storyT) || evaluateKeys(o, storyT, p.duration), z = (o.size || [1, 1, 1]).map(v => v * (st.scale ?? 1));
  const c = o.pivot ?? 0.5;
  return add(add(st.pos, [0, o.anchor === 'center' ? 0 : z[1] * c, 0]), rotate([f[0] * z[0], (f[1] - c) * z[1], f[2] * z[2]], st.rot));
}
/** Same order as the picture: roll, then tilt, then turn. */
function rotate(v, rot) {
  const [rx, ry, rz] = rot.map(a => a / DEG); let [x, y, z] = v, c = Math.cos(rz), s = Math.sin(rz);
  [x, y] = [x * c - y * s, x * s + y * c]; c = Math.cos(rx); s = Math.sin(rx); [y, z] = [y * c - z * s, y * s + z * c]; c = Math.cos(ry); s = Math.sin(ry); [x, z] = [x * c + z * s, -x * s + z * c];
  return [x, y, z];
}

/** Flight under gravity from a to b. Give time, or apex (metres above a), or both (then, when `free`, the landing height follows from them). */
export function solveFlight(a, b, { flightTime, apexHeight, free = false }) {
  let T = flightTime, c = [...b];
  if (apexHeight > 0) {
    const v = Math.sqrt(2 * G * apexHeight);
    if (T > 0 && free) c = [b[0], a[1] + v * T - G * T * T / 2, b[2]];
    else if (!(T > 0)) T = v / G + Math.sqrt(2 * Math.max(0.001, apexHeight - (b[1] - a[1])) / G);
  }
  if (!(T > 0)) T = clamp(len(sub(b, a)) / 3, 0.35, 0.9);
  const v0 = [(c[0] - a[0]) / T, (c[1] - a[1]) / T + G * T / 2, (c[2] - a[2]) / T];
  return { T, to: c, v0, v1: [v0[0], v0[1] - G * T, v0[2]], apex: v0[1] > 0 ? v0[1] * v0[1] / (2 * G) : 0, at: (t) => [a[0] + v0[0] * t, a[1] + v0[1] * t - G * t * t / 2, a[2] + v0[2] * t] };
}

// ---------------------------------------------------------------------------
// Turning the list of actions into motion
// ---------------------------------------------------------------------------
const Z = [0, 0, 0];
const sideWord = (h) => (h.side === 'L' ? 'left' : 'right');
function compile(p) {
  const clockOnly = { timeWarps: (p.timeWarps || []).filter(w => !w.object) }, dur = Math.max(p.duration, evaluateClocks(clockOnly, p.duration).storyT);
  const all = (p.actions || []).map(a => ({ ...a })).filter(a => ACTION_KINDS.includes(a.action) && Number.isFinite(a.t0)).sort((x, y) => x.t0 - y.t0);
  const hands = new Map(), tracks = new Map(), rules = new Map(), problems = [], held = [], byObj = new Map();
  const obj = (id) => (p.objects || []).find(o => o.id === id);
  const half = (o) => (o.anchor === 'center' ? 0 : (o.size?.[1] || 0.2) / 2);
  const say = (a, type, text, extra = {}) => problems.push({ t: a.t0, object: a.object, action: a.id, type, text, ...extra });

  // --- hands: cubic curves through { t, p (the person's own space), v }; with `follow` the hand goes along with something until `until` ---
  const handKeys = (k) => { if (!hands.has(k)) hands.set(k, []); return hands.get(k); };
  const handLocal = (k, t) => {
    const ks = hands.get(k); if (!ks?.length) return null;
    if (t < ks[0].t) return ks[0].p;
    let i = 0; while (i < ks.length - 1 && t >= ks[i + 1].t) i++;
    const a = ks[i], b = ks[i + 1];
    if (a.follow && t <= a.until) return a.follow(t);
    if (!b) return a.p;
    const h = b.t - a.t, u = (t - a.t) / h, u2 = u * u, u3 = u2 * u;
    return a.p.map((v, c) => (2 * u3 - 3 * u2 + 1) * v + (u3 - 2 * u2 + u) * h * a.v[c] + (-2 * u3 + 3 * u2) * b.p[c] + (u3 - u2) * h * b.v[c]);
  };
  const pushHand = (k, t, q, v = Z) => { const ks = handKeys(k); while (ks.length && ks.at(-1).t >= t - 0.015) ks.pop(); ks.push({ t, p: q, v }); };
  const followHand = (h, t0, t1, path) => {   // path: world point at a time
    const ks = handKeys(h.key), at = (t) => toLocal(bodyAt(p, h.person, t), path(t));
    while (ks.length && ks.at(-1).t >= t0 - 1e-3) ks.pop();
    ks.push({ t: t0, p: at(t0), v: Z, follow: at, until: t1 }, { t: t1 + 1e-3, p: at(t1), v: Z });
  };
  const restOf = (h) => personParts(h.person).points[`rest_${h.side}`], carryOf = (h) => personParts(h.person).points[`carry_${h.side}`];
  /** The hand gets moving `lead` seconds before it has to be somewhere. */
  const approach = (h, t, lead = 0.35) => {
    const ks = handKeys(h.key), from = Math.max(0, t - lead);
    if (!ks.length) { if (t > 0.02) pushHand(h.key, from, restOf(h)); return; }
    if (from > ks[0].t) { const q = handLocal(h.key, from), f = ks.findLast(k => k.t <= from); if (f?.follow && f.until > from) f.until = from; pushHand(h.key, from + 1e-3, q); }
  };
  const reachOf = (h, w, t) => { const parts = personParts(h.person); return len(sub(w, toWorld(bodyAt(p, h.person, t), parts.points[`shoulder_${h.side}`]))) - parts.armLen; };
  const sway = (t, a = 1) => [Math.sin(t * 1.9) * 0.004 * a, Math.sin(t * 1.45 + 1) * 0.006 * a, Math.sin(t * 1.15 + 2) * 0.003 * a];
  const handPos = (h, t) => toWorld(bodyAt(p, h.person, t), handLocal(h.key, t) || restOf(h));

  // --- per object: stretches of motion, one after the other. Positions are the MIDDLE of the object ---
  const segs = (id) => { if (!byObj.has(id)) byObj.set(id, []); return byObj.get(id); };
  const base = (o) => ({ t0: -1, base: true, pos: (t) => add(evaluateKeys(o, t, p.duration).pos, [0, half(o), 0]), rot: (t) => evaluateKeys(o, t, p.duration).rot });
  const segAt = (o, t) => { const l = byObj.get(o.id) || []; for (let i = l.length - 1; i >= 0; i--) if (t >= l[i].t0 - 1e-6) return l[i]; return base(o); };
  const push = (o, s) => segs(o.id).push(s);
  const movesLater = (o, t) => hasObjectKeys(o) && o.keyframes.some(k => k.pos && k.t > t + 0.02);

  const inHand = (a, o, h, t0, { wobble = false } = {}) => {
    const prev = segAt(o, t0 - 1e-4), follow = movesLater(o, t0) && prev.base && reachOf(h, base(o).pos(t0), t0) < 0.05;
    const r0 = prev.rot(t0), yaw0 = bodyAt(p, h.person, t0).yaw * DEG, shake = (t) => (wobble ? 9 * Math.exp(-(t - t0) / 0.13) * Math.sin((t - t0) * 30) : 0), grow = (t) => smootherstep((t - t0) / 0.4);
    const rot = (t) => { const r = follow ? base(o).rot(t) : [r0[0], r0[1] + bodyAt(p, h.person, t).yaw * DEG - yaw0, r0[2]]; return [r[0], r[1], r[2] + shake(t) + Math.sin(t * 1.3) * 0.6 * grow(t)]; };
    if (follow) {   // the prop has its own path from here on: the hand goes with it
      const last = Math.min(o.keyframes.filter(k => k.pos).at(-1).t, num(a.t1, dur)); let worst = 0, when = t0;
      followHand(h, t0, last, base(o).pos);
      for (let t = t0; t <= last; t += 1 / 24) { const r = reachOf(h, base(o).pos(t), t); if (r > worst) { worst = r; when = t; } }
      if (worst > 0.05) say(a, 'prop_not_in_hand', `"${o.name}" moves ${Math.round(worst * 100)} cm out of reach of the ${sideWord(h)} hand that holds it`, { t: when, value: +worst.toFixed(2), limit: 0.05, unit: 'm' });
    }
    push(o, { t0, hand: h, pos: (t) => add(handPos(h, t), sway(t), grow(t)), rot });
    held.push({ object: o.id, hand: h, t0, t1: dur });
    return follow;
  };
  const letGo = (o, t) => { const x = held.filter(s => s.object === o.id).at(-1); if (x && x.t1 > t) x.t1 = t; };
  const giveWay = (h, t, v, then = carryOf(h)) => {   // the hand rides the momentum for a moment, then settles
    const q = handLocal(h.key, t), vl = turnOnly(bodyAt(p, h.person, t).yaw, v), k = Math.min(1, 4 / (len(vl) || 1));
    pushHand(h.key, t + 0.11, add(q, vl, 0.03 * k)); pushHand(h.key, t + 0.5, then);
  };
  const facing = (who, t, c) => { const q = who === 'camera' ? cameraProbe?.(p, t) : anchorPoint(p, who, t); return q ? yawTo(c, q) : null; };
  const spinner = (a, r0, t0, T, endAt) => {   // constant turning rate, like anything in free flight; ends facing the lens when asked
    const ax = SPIN_AXES[a.spin?.axis ?? 'x'] ?? 0, total = 360 * num(a.spin?.turns, 0); let end = null;
    const target = () => {
      if (end) return end;
      const e = [...r0]; e[ax] += total;
      if (a.endFacing) {
        const y = facing(a.endFacing, t0 + T, endAt); if (y === null) return e;   // the camera is being worked out right now: ask again next time
        e[1] += near(y - e[1]);
        for (const i of [0, 2]) e[i] = 360 * Math.round(e[i] / 360);   // label upright
      }
      return (end = e);
    };
    return (t) => { const u = clamp((t - t0) / T, 0, 1), e = target(); return r0.map((v, i) => v + (e[i] - v) * u); };
  };

  for (let n = 0; n < all.length; n++) {
    const a = all[n], o = obj(a.object);
    if (!o || RULES.includes(a.action)) continue;
    const next = all.slice(n + 1).find(b => b.object === a.object && MOTIONS.includes(b.action)), first = all.findIndex(b => b.object === a.object && MOTIONS.includes(b.action)) === n, t0 = a.t0;
    const cur = segAt(o, t0 + 1e-4), c0 = cur.pos(t0), r0 = cur.rot(t0);
    if (a.action === 'hold' || a.action === 'catch') {
      const h = handRef(p, a.by || a.to?.attach); if (!h) { say(a, 'action', `${ACTION_NAMES[a.action]} "${o.name}": there is no hand "${a.by}"`); continue; }
      const b0 = bodyAt(p, h.person, t0), pose = a.pose || carryOf(h);
      if (a.action === 'catch' && a.from?.point) {   // comes flying in from somewhere
        const T = num(a.flightTime, 0.5), C = toWorld(b0, pose), f = solveFlight(add(a.from.point, [0, half(o), 0]), C, { flightTime: T });
        push(o, { t0: t0 - T, pos: (t) => f.at(Math.max(0, t - t0 + T)), rot: spinner(a, r0, t0 - T, T, C) });
        approach(h, t0); pushHand(h.key, t0, pose, turnOnly(b0.yaw, f.v1).map(v => v * 0.4));
        inHand(a, o, h, t0, { wobble: true }); giveWay(h, t0, f.v1, pose); a.flightTime = T; continue;
      }
      if (cur.hand?.key === h.key) { if (a.pose) { approach(h, t0 + 0.4, 0.4); pushHand(h.key, t0 + 0.4, a.pose); } continue; }   // a toss already put it there
      const far = reachOf(h, c0, t0), v = sub(c0, cur.pos(Math.max(0, t0 - 1 / 60))).map(x => x * 60);
      if (far > 0.05 && a.action === 'catch') say(a, 'prop_not_in_hand', `"${o.name}" is ${Math.round(far * 100)} cm out of reach of the ${sideWord(h)} hand when it should be caught`, { value: +far.toFixed(2), limit: 0.05, unit: 'm' });
      if (a.action === 'hold' && (far > 0.05 || (first && !hasObjectKeys(o)))) { approach(h, t0); pushHand(h.key, t0, pose); inHand(a, o, h, t0); continue; }
      approach(h, t0); pushHand(h.key, t0, toLocal(b0, c0), turnOnly(b0.yaw, v).map(x => x * 0.4));
      if (!inHand(a, o, h, t0, { wobble: a.action === 'catch' && len(v) > 0.8 })) { if (a.action === 'catch') giveWay(h, t0, v, pose); else pushHand(h.key, t0 + 0.5, pose); }
    } else if (a.action === 'toss' || a.action === 'throw') {
      const h = handRef(p, a.from?.attach) || cur.hand;
      if (h && cur.hand?.key !== h.key) { if (cur.hand) say(a, 'action', `"${o.name}" is in the ${sideWord(cur.hand)} hand, not in the ${sideWord(h)} one, when it is thrown`); approach(h, Math.max(0.03, t0 - 0.25)); pushHand(h.key, Math.max(0, t0 - 0.25), a.pose || carryOf(h)); }
      const R = h ? handPos(h, t0) : a.from?.point ? add(a.from.point, [0, half(o), 0]) : c0;
      const catcher = handRef(p, a.to?.attach || (next?.action === 'catch' && !a.to ? next.by : null));
      let T = a.flightTime, C; if (!(T > 0) && next?.action === 'catch' && !a.to?.point) T = next.t0 - t0;
      const up = !a.to && !catcher && h && a.action === 'toss';   // straight up, back into the same hand
      if (catcher) C = toWorld(bodyAt(p, catcher.person, t0 + num(T, 0.5)), a.catchPose || carryOf(catcher));
      else if (a.to?.point) C = add(a.to.point, [0, half(o), 0]);
      else if (a.to?.on) C = add(anchorPoint(p, `${a.to.on}.top`, t0) || c0, [0, half(o), 0]);
      else C = up ? [...R] : [R[0], half(o), R[2] + 1.5];
      const home = up ? h : catcher, f = solveFlight(R, C, { flightTime: T, apexHeight: a.apexHeight, free: Boolean(home) && !a.catchPose }), t1 = t0 + f.T;
      Object.assign(a, { flightTime: +f.T.toFixed(3), apexHeight: +f.apex.toFixed(3), t1, releaseSpeed: +len(f.v0).toFixed(2), landing: f.to.map((v, i) => +(v - (i === 1 ? half(o) : 0)).toFixed(3)) });
      if (h) {   // wind up against the throw, release at the speed of the throw, follow through
        const b0 = bodyAt(p, h.person, t0), q = toLocal(b0, R), vl = turnOnly(b0.yaw, f.v0), v = vl.map(x => x * Math.min(1, 4.5 / (len(vl) || 1)));
        if (t0 > 0.12) { const d = Math.min(0.18, t0 * 0.6); approach(h, t0, Math.min(t0, 0.5)); pushHand(h.key, t0 - d, add(q, v, -d * 0.45)); }
        pushHand(h.key, t0, q, v); pushHand(h.key, t0 + 0.14, add(q, v, 0.05)); pushHand(h.key, t0 + 0.6, restOf(h));
      }
      letGo(o, t0);
      const turn = spinner(a, r0, t0, f.T, f.to); push(o, { t0, flight: true, pos: (t) => f.at(clamp(t - t0, 0, f.T)), rot: turn });
      if (home) {
        const far = reachOf(home, f.to, t1), b1 = bodyAt(p, home.person, t1);
        if (far > 0.05) say(a, 'prop_not_in_hand', `"${o.name}" lands ${Math.round(far * 100)} cm out of reach of the ${sideWord(home)} hand`, { t: t1, value: +far.toFixed(2), limit: 0.05, unit: 'm' });
        approach(home, t1, Math.min(0.35, f.T * 0.6)); pushHand(home.key, t1, toLocal(b1, f.to), turnOnly(b1.yaw, f.v1).map(v => v * 0.4));
        inHand(a, o, home, t1, { wobble: true }); giveWay(home, t1, f.v1);
      } else {   // arrives in the open: hangs there, or lies where it landed
        const hang = num(a.hang, 0); if (hang) a.t1 = t1 + hang;
        push(o, { t0: t1, pos: (t) => add(f.to, [0, hang ? Math.sin((t - t1) * 2.6) * 0.012 * smootherstep((t - t1) / 0.25) : 0, 0]), rot: (t) => { const r = turn(t1); return [r[0], r[1] + (hang ? Math.sin((t - t1) * 1.7) * 2.5 : 0), r[2]]; } });
      }
    } else if (a.action === 'hand_off') {
      const A = handRef(p, a.from?.attach) || cur.hand, B = handRef(p, a.to?.attach), T = Math.max(0.2, num(a.t1, t0 + 0.6) - t0), tm = t0 + T / 2; a.t1 = t0 + T;
      if (!A || !B) { say(a, 'action', `Hand over "${o.name}": say from which hand and to which hand`); continue; }
      if (cur.hand?.key !== A.key) { approach(A, t0); pushHand(A.key, t0, toLocal(bodyAt(p, A.person, t0), c0)); push(o, { t0, hand: A, pos: (t) => handPos(A, t), rot: () => r0 }); held.push({ object: o.id, hand: A, t0, t1: tm }); }
      const mid = (h) => toWorld(bodyAt(p, h.person, tm), [0, carryOf(h)[1], carryOf(h)[2]]), M = add(mid(A), sub(mid(B), mid(A)), 0.5);
      for (const h of [A, B]) { approach(h, tm, T / 2); pushHand(h.key, tm, toLocal(bodyAt(p, h.person, tm), M)); const far = reachOf(h, M, tm); if (far > 0.05) say(a, 'prop_not_in_hand', `The ${sideWord(h)} hand of "${h.person.name}" is ${Math.round(far * 100)} cm short of the handover of "${o.name}"`, { t: tm, value: +far.toFixed(2), limit: 0.05, unit: 'm' }); }
      letGo(o, tm); inHand({ ...a, t1: undefined }, o, B, tm);
      for (const h of [A, B]) pushHand(h.key, tm + 0.12, toLocal(bodyAt(p, h.person, tm + 0.12), M));
      pushHand(A.key, tm + 0.55, restOf(A)); pushHand(B.key, tm + T / 2 + 0.25, carryOf(B));
    } else if (a.action === 'place' || a.action === 'drop') {
      const under = () => { let y = 0; for (const s of p.objects) { if (s === o || ['cue', 'light', 'pill'].includes(s.kind)) continue; const q = bodyAt(p, s, t0), l = toLocal(q, c0), top = q.pos[1] + (s.kind === 'plane' || s.kind === 'cove' ? 0 : s.size[1]); if (Math.abs(l[0]) <= s.size[0] / 2 && Math.abs(l[2]) <= s.size[2] / 2 && top <= c0[1] + 0.01) y = Math.max(y, top); } return y; };
      if (a.action === 'drop') {
        const floor = under() + half(o), fall = Math.max(0.001, c0[1] - floor), T = Math.sqrt(2 * fall / G), hop = Math.min(0.05, fall * 0.06), th = 2 * Math.sqrt(2 * hop / G); a.t1 = t0 + T + th;
        letGo(o, t0); if (cur.hand) { pushHand(cur.hand.key, t0 + 0.001, handLocal(cur.hand.key, t0)); pushHand(cur.hand.key, t0 + 0.5, restOf(cur.hand)); }
        push(o, { t0, pos: (t) => { const x = t - t0, u = (x - T) / th; return [c0[0], x < T ? c0[1] - G * x * x / 2 : floor + (u < 1 ? hop * 4 * u * (1 - u) : 0), c0[2]]; }, rot: () => r0 });
      } else {
        const T = Math.max(0.2, num(a.t1, t0 + 0.7) - t0), on = a.to?.on && anchorPoint(p, `${a.to.on}.top`, t0 + T), h = cur.hand; a.t1 = t0 + T;
        const C = a.to?.point ? add(a.to.point, [0, half(o), 0]) : on ? add(on, [0, half(o), 0]) : [c0[0], under() + half(o), c0[2]], lift = Math.min(0.08, len(sub(C, c0)) * 0.12);
        const path = (t) => { const s = smootherstep((t - t0) / T); return add(add(c0, sub(C, c0), s), [0, lift * Math.sin(Math.PI * s), 0]); };
        letGo(o, t0 + T);
        if (h) {
          followHand(h, t0, t0 + T, path); pushHand(h.key, t0 + T + 0.18, add(toLocal(bodyAt(p, h.person, t0 + T), C), [0, 0.05, 0])); pushHand(h.key, t0 + T + 0.65, restOf(h));
          const far = reachOf(h, C, t0 + T); if (far > 0.05) say(a, 'prop_not_in_hand', `"${h.person.name}" is ${Math.round(far * 100)} cm short of the place where "${o.name}" is put down`, { t: t0 + T, value: +far.toFixed(2), limit: 0.05, unit: 'm' });
        }
        push(o, { t0, pos: path, rot: (t) => { const s = smootherstep((t - t0) / T); return [near(r0[0]) * (1 - s), r0[1], near(r0[2]) * (1 - s)]; } });
      }
    } else if (a.action === 'spin_reveal') {
      const T = Math.max(0.1, num(a.t1, t0 + 1) - t0); a.t1 = t0 + T; if (!a.spin) a.spin = { axis: 'y', turns: 1 };
      const turn = spinner(a, r0, t0, T, c0);
      push(o, { ...cur, base: false, t0, rot: (t) => turn(t0 + T * smootherstep((t - t0) / T)) });
    } else if (a.action === 'float') {
      const T = Math.max(0.1, num(a.t1, dur) - t0), amt = num(a.amount, 0.015), rise = num(a.height, 0); a.t1 = t0 + T; letGo(o, t0);
      push(o, { t0, pos: (t) => { const x = t - t0, k = smootherstep(x / Math.min(0.5, T / 3)); return add(c0, [Math.sin(x * 1.3) * amt * 0.4 * k, rise * smootherstep(x / Math.min(1.2, T)) + Math.sin(x * 2.4) * amt * k, 0]); }, rot: (t) => [r0[0], r0[1] + Math.sin((t - t0) * 1.1) * 3, r0[2]] });
    }
  }
  // a hold with an end: after it the prop follows its own movement points again, or stays where it was let go
  for (const a of all) {
    const o = obj(a.object); if (a.action !== 'hold' || !o || !(a.t1 < dur - 0.02) || segs(o.id).some(s => s.t0 > a.t0 + 1e-6)) continue;
    const s = segAt(o, a.t1), c = s.pos(a.t1), r = s.rot(a.t1); letGo(o, a.t1);
    push(o, movesLater(o, a.t1) ? { ...base(o), t0: a.t1 } : { t0: a.t1, pos: () => c, rot: () => r });
    if (s.hand) { pushHand(s.hand.key, a.t1 + 0.05, toLocal(bodyAt(p, s.hand.person, a.t1), c)); pushHand(s.hand.key, a.t1 + 0.55, restOf(s.hand)); }
  }
  for (const a of all) if (RULES.includes(a.action) && obj(a.object)) { if (!rules.has(a.object)) rules.set(a.object, []); rules.get(a.object).push(a); }
  for (const id of [...byObj.keys(), ...rules.keys()]) tracks.set(id, true);
  const clock = new Map();
  for (const w of p.timeWarps || []) if (w.object && obj(w.object)) { tracks.set(w.object, true); clock.set(w.object, { timeWarps: [...(clock.get(w.object)?.timeWarps || []), { ...w, object: undefined }] }); }

  const turns = new Map();
  /** Yaw towards the lens / an object. With maxTurnRate it trails behind, like a hand that cannot twist any faster. */
  const faceYaw = (a, o, t, c) => {
    const who = a.action === 'face_camera' ? 'camera' : a.target;
    if (!a.maxTurnRate) return facing(who, t, c);
    const dt = 1 / 48; let m = turns.get(a);
    if (!m) { const y = facing(who, a.t0, segAt(o, a.t0).pos(a.t0)); if (y === null) return null; turns.set(a, m = [y]); }
    const n = Math.max(0, (t - a.t0) / dt), i = Math.floor(n);
    while (m.length <= i + 1) { const tt = a.t0 + m.length * dt, want = facing(who, tt, segAt(o, tt).pos(tt)), last = m.at(-1); if (want === null) return last; m.push(last + clamp(near(want - last), -a.maxTurnRate * dt, a.maxTurnRate * dt)); }
    return m[i] + (m[i + 1] - m[i]) * (n - i);
  };
  const state = (o, time) => {
    const t = clock.has(o.id) ? evaluateClocks(clock.get(o.id), time).storyT : time, s = segAt(o, t), whole = evaluateKeys(o, t, p.duration);
    if (s.base && !rules.has(o.id)) return whole;
    let c = s.pos(t), r = [...s.rot(t)];
    for (const a of rules.get(o.id) || []) {
      const t1 = num(a.t1, Infinity), bl = Math.max(1e-3, num(a.blend, 0.2));
      if (a.action === 'spin' && t > t1) { r[SPIN_AXES[a.spin?.axis ?? 'y'] ?? 1] += 360 * num(a.spin?.turns, 1); continue; }   // it stays as it was turned
      const w = num(a.weight, 1) * (a.t0 <= 1e-3 ? 1 : smootherstep((t - a.t0) / bl)) * (t1 >= dur - 1e-3 ? 1 : smootherstep((t1 - t) / bl));
      if (t < a.t0 || t > t1 || w <= 0) continue;
      if (a.action === 'idle') { const m = num(a.amount, 1) * w; c = add(c, sway(t, m * 2)); r = [r[0] + Math.sin(t * 1.6) * 1.2 * m, r[1] + Math.sin(t * 1.1) * 1.8 * m, r[2]]; }
      else if (a.action === 'keep_upright') { r[0] = near(r[0]) * (1 - w); r[2] = near(r[2]) * (1 - w); }
      else if (a.action === 'spin') r[SPIN_AXES[a.spin?.axis ?? 'y'] ?? 1] += 360 * num(a.spin?.turns, 1) * clamp((t - a.t0) / Math.max(0.05, Math.min(t1, dur) - a.t0), 0, 1);
      else { const y = faceYaw(a, o, t, c); if (y !== null) r[1] += near(y + num(a.offset, 0) - r[1]) * w; }
    }
    return { ...whole, pos: add(c, [0, -half(o), 0]), rot: r };
  };
  return { tracks, state, problems, held, actions: all, hand: handLocal };
}

// ---------------------------------------------------------------------------
// In words
// ---------------------------------------------------------------------------
export function pronoun(o) {
  if (o.pronoun) return o.pronoun;
  const n = o.name || '';
  return /\b(woman|girl|lady|mother|sister|her|she|queen|actress|waitress|bride)\b/i.test(n) ? 'her' : /\b(man|boy|guy|father|brother|his|he|king|waiter|groom)\b/i.test(n) ? 'his' : 'their';
}
const plain = (o) => String(o.name || o.id).replace(/\s*\(.*?\)\s*/g, ' ').trim();
const the = (o) => (/^(the|a|an)\b/i.test(plain(o)) ? plain(o) : `the ${/^(Woman|Man|Girl|Boy|Person)$/.test(plain(o)) ? plain(o).toLowerCase() : plain(o)}`), cap = (s) => s[0].toUpperCase() + s.slice(1);
/** [{ t0, t1, text }] in story seconds: what happens with every prop, in plain English. */
export function describeActions(p) {
  const out = [], obj = (id) => (p.objects || []).find(o => o.id === id), solved = solvedActions(p);
  const holder = (id, t) => heldSpans(p).find(h => h.object === id && h.t0 <= t + 1e-3 && h.t1 >= t - 1e-3 && h.t0 < t)?.hand || null;
  for (const a of solved) {
    const o = obj(a.object); if (!o) continue;
    const by = handRef(p, a.by || a.from?.attach) || (['toss', 'throw', 'hand_off', 'place', 'drop'].includes(a.action) ? holder(a.object, a.t0) : null), to = handRef(p, a.to?.attach);
    const hand = (h) => `${pronoun(h.person)} ${sideWord(h)} hand`, who = by ? cap(the(by.person)) : null, it = the(o), n = num(a.spin?.turns, 0);
    const spin = n ? `, ${Math.abs(n) === 0.5 ? 'turning half way round' : `flipping ${Math.abs(n) === 1 ? 'once' : `${Math.abs(n)} times`}${SPIN_AXES[a.spin.axis ?? 'x'] === 0 ? ' end over end' : ''}`}` : '', face = a.endFacing === 'camera' ? ', its front facing the camera' : '';
    const push = (text, t1 = a.t1 ?? a.t0) => out.push({ t0: a.t0, t1, text, action: a.action, object: a.object });
    if (a.action === 'hold' && who) push(`${who} holds ${it} in ${hand(by)}`, a.t1 ?? solved.find(b => b.object === a.object && b.t0 > a.t0 && MOTIONS.includes(b.action))?.t0 ?? p.duration);
    else if (a.action === 'catch' && by) push(`${who} catches ${it} in ${hand(by)}, the hand giving slightly with its weight${face}`);
    else if (['toss', 'throw'].includes(a.action)) {
      const up = a.apexHeight > 0.05 ? ` in a natural arc about ${Math.round(a.apexHeight * 100)} cm high` : '', hang = a.hang ? `, and it hangs suspended in mid-air for ${a.hang}s` : '';
      const landing = to && by ? (to.person === by.person ? `, and catches it in ${hand(to)}` : `, and ${the(to.person)} catches it in ${hand(to)}`) : '';
      push(who ? `${who} ${a.action === 'toss' ? 'tosses' : 'throws'} ${it} from ${hand(by)}${up}${spin}${landing}${face}${hang}` : `${cap(it)} flies${up}${spin}${face}${hang}`);
    } else if (a.action === 'hand_off' && who && to) push(to.person === by.person ? `${who} passes ${it} from ${hand(by)} to ${hand(to)}` : `${who} hands ${it} to ${the(to.person)}, who takes it in ${hand(to)}`);
    else if (a.action === 'place') push(`${who ? `${who} puts ${it} down` : `${cap(it)} is set down`}${a.to?.on && obj(a.to.on) ? ` on ${the(obj(a.to.on))}` : ''} gently`);
    else if (a.action === 'drop') push(`${who ? `${who} drops ${it}` : `${cap(it)} drops`}; it falls under its own weight and comes to rest`);
    else if (a.action === 'spin_reveal') push(`${cap(it)} turns ${n ? `${Math.round(Math.abs(n) * 360)}°` : 'round'} to reveal its front${face}`);
    else if (a.action === 'float') push(`${cap(it)} floats weightlessly, bobbing slightly`);
    else if (a.action === 'face_camera') push(`${cap(it)} keeps its front towards the camera`, a.t1 ?? p.duration);
    else if (a.action === 'face_object' && a.target) { const g = obj(String(a.target).split('.')[0]); if (g) push(`${cap(it)} keeps facing ${the(g)}`, a.t1 ?? p.duration); }
    else if (a.action === 'spin') push(`${cap(it)} spins ${Math.round(Math.abs(num(a.spin?.turns, 1)) * 360)}°`, a.t1 ?? p.duration);
  }
  return out;
}
