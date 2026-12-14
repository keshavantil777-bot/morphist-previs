// FrameZero Studio — one camera gesture with one speed profile.
//
// A camera key with `move` starts a gesture that ends at the next key that is not `through: true`. The keys marked `through`
// only shape the path: the camera passes them without slowing down, and WHEN it passes follows from the profile (their `t` is
// kept in step with that for the timeline). An ordinary key followed by `through` keys is the same thing along a smooth curve.
//
// move: { type, name?, pivot?: objectId | [x,y,z], sweep?: signed degrees (+ = counter-clockwise from above), minRadius?,
//         ease?: { angle?, radius?, height? }, aimMode?: 'turn' | 'look_at' | 'path_tangent' | 'points', target?: objectId | [x,y,z],
//         profile: { type, accel?, brake?, overshoot?, settle?, maxDegPerS?, maxSpeed?, curve? } }
import { evaluateClocks } from './clocks.js';
import { evaluateObjectPos, objectPoint } from './object_engine.js';
import { makeProfile, limitedProfile, monotoneCurve, bezier, isBezier } from './profiles.js';

export const MOVE_TYPES = ['orbit', 'arc', 'dolly', 'truck', 'crane', 'push', 'pull', 'whip_pan', 'path'];
export const MOVE_TYPE_NAMES = { orbit: 'Orbit', arc: 'Arc', dolly: 'Dolly', truck: 'Truck', crane: 'Crane', push: 'Push in', pull: 'Pull back', whip_pan: 'Whip pan', path: 'Path' };
export const AIM_MODES = ['turn', 'look_at', 'path_tangent', 'points'];
const DEG = 180 / Math.PI;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], len = (a) => Math.hypot(a[0], a[1], a[2]);
const smooth = (u) => { u = clamp(u, 0, 1); return u * u * u * (u * (6 * u - 15) + 10); };
const near = (d) => ((d + 180) % 360 + 360) % 360 - 180;   // degrees, the short way

const CHANNEL_EASE = { linear: (u) => u, ease: smooth, smooth, ease_in: (u) => u * u, ease_out: (u) => 1 - (1 - u) ** 2, early: (u) => 1 - (1 - u) ** 3, late: (u) => u ** 3 };
export const CHANNEL_EASES = Object.keys(CHANNEL_EASE);
/** Progress of one channel (position, aim, lens…) with its own easing: a name, or a custom curve. */
export function channelEase(e, u) {
  if (Array.isArray(e)) return isBezier(e) ? bezier(e, u) : monotoneCurve(e)(u);
  return (CHANNEL_EASE[e] || smooth)(u);
}
const PROFILE_OF_EASING = { catmull: 'smooth', ease: 'smooth', robo_snap: 'robo_snap', linear: 'linear', ease_in: 'ease_in', ease_out: 'ease_out', custom: 'custom' };

export const yawOf = (d) => Math.atan2(d[0], d[2]) * DEG;
export const pitchOf = (d) => Math.atan2(d[1], Math.hypot(d[0], d[2])) * DEG;
const dirOf = (yaw, pitch) => { const y = yaw / DEG, p = pitch / DEG; return [Math.sin(y) * Math.cos(p), Math.sin(p), Math.cos(y) * Math.cos(p)]; };
const byId = (project, id) => (project.objects || []).find(o => o.id === id);

/** [{ a, b, keys }]: the gestures among the keys of one shot, as index pairs. */
export function spansOf(ks) {
  const out = [];
  for (let i = 0; i < ks.length - 1; i++) {
    if (ks[i].through) continue;
    let j = i + 1;
    while (j < ks.length - 1 && ks[j].through) j++;
    if (ks[j].through || (!ks[i].move && j === i + 1) || ks[i].easing === 'hold') continue;
    out.push({ a: i, b: j, keys: ks.slice(i, j + 1) });
  }
  return out;
}

/** Camera-clock time → story time, inside a shot that starts at playback time `start`. */
function storyClock(project, start) {
  if (!(project.timeWarps || []).length) return (t) => t;
  const c0 = start > 0 ? evaluateClocks(project, start).camT : 0;
  return (camT) => {
    let a = start, b = project.duration;
    for (let i = 0; i < 24; i++) { const m = (a + b) / 2; if (start + evaluateClocks(project, m).camT - c0 < camT) a = m; else b = m; }
    return evaluateClocks(project, (a + b) / 2).storyT;
  };
}

const cache = new Map();
/** Everything needed to evaluate one gesture. `start` = playback time of the shot's beginning. */
export function compileMove(project, keys, start = 0) {
  const mv = keys[0].move || { type: 'path', profile: { type: PROFILE_OF_EASING[keys[0].easing || 'catmull'] || 'smooth', ...(keys[0].curve ? { curve: keys[0].curve } : {}) } };
  const refs = [mv.pivot, mv.target].filter(v => typeof v === 'string').map(id => byId(project, id));
  const sig = JSON.stringify([keys, refs, refs.length ? [project.timeWarps, project.duration, start, project.actions] : 0]);
  const hit = cache.get(sig);
  if (hit) return hit;
  const c = build(project, keys, mv, storyClock(project, start));
  if (cache.size > 60) cache.delete(cache.keys().next().value);
  cache.set(sig, c);
  return c;
}

function build(project, keys, mv, storyAt) {
  const n = keys.length, t0 = keys[0].t, T = Math.max(1e-3, keys[n - 1].t - t0), dur = project.duration;
  const ref = (r, point) => { const o = typeof r === 'string' ? byId(project, r) : null; return o ? (t) => (point ? objectPoint(o, storyAt(t), dur, o.kind === 'pill' ? 0.68 : 0.5) : evaluateObjectPos(o, storyAt(t), dur)) : Array.isArray(r) ? () => r : null; };
  const pivot = ref(mv.pivot, false), round = ['orbit', 'arc'].includes(mv.type) && pivot;
  let S, posAt, sweep = 0;   // S: progress at every key; posAt(s, t): place on the path
  if (round) {
    // Around a pivot: angle, distance and height each run evenly over the gesture, so every distance change is spread over the whole turn
    const P = keys.map((k, i) => { const c = pivot(i === 0 ? t0 : i === n - 1 ? t0 + T : t0 + T * i / (n - 1)), d = sub(k.pos, c); return { ang: yawOf(d), r: Math.hypot(d[0], d[2]), y: d[1] }; });
    sweep = Number.isFinite(mv.sweep) ? mv.sweep : near(P[n - 1].ang - P[0].ang);
    const full = near(P[n - 1].ang - P[0].ang);
    sweep = full + 360 * Math.round((sweep - full) / 360);          // the end key decides where it lands, sweep which way round
    const sg = sweep < 0 ? -1 : 1, ang = [0];
    for (let i = 1; i < n - 1; i++) { let d = (((P[i].ang - P[0].ang) * sg) % 360 + 360) % 360; if (d > Math.abs(sweep) + 90) d -= 360; ang.push(Math.max(ang[i - 1] + 1, d)); }
    ang.push(Math.max(Math.abs(sweep), ang[n - 2] + 1e-3));
    if (Math.abs(sweep) < 0.5) ang.forEach((_, i) => { ang[i] = i; });
    S = ang.map(a => a / ang[n - 1]);
    const rc = monotoneCurve(S.map((s, i) => [s, P[i].r])), yc = monotoneCurve(S.map((s, i) => [s, P[i].y])), e = mv.ease || {};
    const own = (name, s) => (e[name] && s > 0 && s < 1 ? channelEase(e[name], s) : s);
    posAt = (s, t) => {
      const c = pivot(t), a = (P[0].ang + sweep * own('angle', s)) / DEG, q = clamp(s, 0, 1), r = Math.max(rc(own('radius', q)), mv.minRadius || 0);
      return [c[0] + Math.sin(a) * r, c[1] + yc(own('height', q)), c[2] + Math.cos(a) * r];
    };
  } else {
    // Along a line, or a smooth curve through every point at even speed
    const pts = keys.map(k => k.pos), L = curveThrough(pts);
    S = L.length > 1e-4 ? L.at : keys.map((_, i) => i / (n - 1));
    posAt = (s) => L.point(clamp(s, 0, 1));
  }
  // Where it looks
  const D = keys.map(k => sub(k.aim, k.pos)), same = keys.every(k => len(sub(k.aim, keys[0].aim)) < 0.02), target = ref(mv.target, true);
  const mode = mv.aimMode || (mv.target ? 'look_at' : same && len(sub(keys[0].aim, keys[0].pos)) > 0.05 ? 'points' : 'turn');
  const yaws = D.map(yawOf), pitches = D.map(pitchOf), dists = D.map(len);
  for (let i = 1; i < n; i++) {   // the look turns the same way as the orbit (no spin the long way back)
    const want = round ? sweep * (S[i] - S[i - 1]) : 0, d = near(yaws[i] - yaws[i - 1]);
    yaws[i] = yaws[i - 1] + (round && Math.abs(want) > 90 ? d + 360 * Math.round((want - d) / 360) : d);
  }
  if (mv.type === 'whip_pan' && Number.isFinite(mv.sweep)) { const d = near(yaws[n - 1] - yaws[0]); const full = d + 360 * Math.round((mv.sweep - d) / 360); yaws[n - 1] = yaws[0] + full; }
  const curve = (v) => monotoneCurve(S.map((s, i) => [s, v[i]])), yc = curve(yaws), pc = curve(pitches), dc = curve(dists), A = [0, 1, 2].map(i => curve(keys.map(k => k.aim[i])));
  const look = (s, t, pos) => {
    const q = clamp(s, 0, 1);
    if (mode === 'points') return A.map(f => f(q));
    if (mode === 'turn') { const d = dirOf(yc(s, true), pc(q)), k = dc(q); return pos.map((v, i) => v + d[i] * k); }
    const toward = mode === 'look_at' && target ? (u, tt, p) => sub(target(tt), p) : (u, tt) => { const a = clamp(u, 0.002, 0.998); const v = sub(posAt(a + 0.002, tt), posAt(a - 0.002, tt)); return len(v) > 1e-6 ? v : D[0]; };
    const at = toward(q, t, pos), k = mode === 'look_at' ? len(at) : dc(q);
    if (mode === 'path_tangent') { const d = dirOf(yawOf(at), pitchOf(at)); return pos.map((v, i) => v + d[i] * k); }
    // lands on the exact framing of both end keys and watches the target in between
    const fix = (i, tt) => { const b = toward(i ? 1 : 0, tt, keys[i ? n - 1 : 0].pos), w = D[i ? n - 1 : 0]; return [near(yawOf(w) - yawOf(b)), pitchOf(w) - pitchOf(b)]; };
    const f0 = fix(0, t0), f1 = fix(1, t0 + T), w0 = 1 - smooth(q / 0.5), w1 = smooth((q - 0.5) / 0.5);
    const d = dirOf(yawOf(at) + f0[0] * w0 + f1[0] * w1, pitchOf(at) + f0[1] * w0 + f1[1] * w1);
    return pos.map((v, i) => v + d[i] * k);
  };
  // Speed
  const prof = mv.profile || { type: 'smooth' };
  const rates = () => {   // metres and degrees per unit of progress along the path (a moving pivot adds its own speed on top)
    const N = 240, m = [], g = [];
    let p = null, f = null;
    for (let i = 0; i <= N; i++) {
      const s = i / N, t = t0 + T * s, a = posAt(s, t), q = look(s, t, a), d = sub(q, a), l = len(d) || 1, u = d.map(v => v / l);
      if (p) { m.push(len(sub(a, p)) * N); g.push(Math.atan2(len([u[1] * f[2] - u[2] * f[1], u[2] * f[0] - u[0] * f[2], u[0] * f[1] - u[1] * f[0]]), u[0] * f[0] + u[1] * f[1] + u[2] * f[2]) * DEG * N); }
      p = a; f = u;
    }
    return { m, g };
  };
  const limiter = (maxDeg, maxSpeed) => { const { m, g } = rates(); const lim = m.map((v, i) => Math.min(maxSpeed ? maxSpeed / Math.max(v, 1e-9) : Infinity, maxDeg ? maxDeg / Math.max(g[i], 1e-9) : Infinity)); return (s) => lim[clamp(Math.floor(s * lim.length), 0, lim.length - 1)]; };
  let f, fits = true;
  if (prof.maxDegPerS || prof.maxSpeed) ({ f, fits } = limitedProfile(prof, T, limiter(prof.maxDegPerS && prof.maxDegPerS * 0.97, prof.maxSpeed && prof.maxSpeed * 0.97)));
  else f = makeProfile(prof, T);
  const scalar = (get) => { const c = curve(keys.map(get)); return (s) => c(clamp(s, 0, 1)); };
  const lens = scalar(k => Math.log(k.lens)), roll = scalar(k => k.roll || 0), ap = scalar(k => Math.log(k.aperture ?? 2.8)), fd = keys.some(k => k.focusDist != null) ? scalar(k => k.focusDist ?? len(sub(k.aim, k.pos))) : null;
  const ce = keys[0].ease || {};
  return {
    type: mv.type, mode, T, t0, fits, sweep, profile: prof, progress: f, S,
    /** Shortest duration that keeps the gesture under these limits, with the same kind of speed profile. */
    minDuration(maxDeg, maxSpeed) {
      const lim = limiter(maxDeg && maxDeg * 0.97, maxSpeed && maxSpeed * 0.97), shape = { ...prof };
      const ok = (d) => { const k = d / T; return limitedProfile({ ...shape, ...(shape.accel ? { accel: shape.accel * Math.min(1, k) } : {}), ...(shape.brake ? { brake: shape.brake * Math.min(1, k) } : {}) }, d, lim).fits; };
      let a = 0.02, b = Math.max(T, 0.1);
      while (!ok(b) && b < 600) { a = b; b *= 1.6; }
      for (let i = 0; i < 18; i++) { const m = (a + b) / 2; if (ok(m)) b = m; else a = m; }
      return b;
    },
    at(t) {
      const x = clamp(t - t0, 0, T), s = x >= T ? 1 : f(x), pos = posAt(s, t0 + x), one = (name, c) => c(ce[name] ? channelEase(ce[name], x / T) : s), L = fd ? fd(s) : null;
      return { pos, aim: look(s, t0 + x, pos), lens: Math.exp(one('lens', lens)), roll: one('roll', roll), aperture: Math.exp(ap(s)), focusDist: L, progress: s, u: x / T };
    },
    /** When the camera passes each key (seconds on the camera clock). */
    passTimes() {
      return S.map((s, i) => { if (!i) return t0; if (i === n - 1) return t0 + T; let a = 0, b = T; for (let k = 0; k < 30; k++) { const m = (a + b) / 2; if (f(m) < s) a = m; else b = m; } return t0 + (a + b) / 2; });
    },
  };
}

/** Smooth curve through points (centripetal, so no loops or overshoots), measured along its length. */
function curveThrough(P) {
  const n = P.length;
  if (n === 2) { const L = len(sub(P[1], P[0])); return { length: L, at: [0, 1], point: (s) => P[0].map((v, i) => v + (P[1][i] - v) * s) }; }
  const k = [0]; for (let i = 1; i < n; i++) k.push(k[i - 1] + Math.max(1e-4, Math.sqrt(len(sub(P[i], P[i - 1])))));
  const tan = P.map((p, i) => {
    if (i === 0 || i === n - 1) return null;
    const a = P[i - 1], b = P[i + 1], h0 = k[i] - k[i - 1], h1 = k[i + 1] - k[i];
    return p.map((v, c) => ((v - a[c]) / h0) * (h1 / (h0 + h1)) + ((b[c] - v) / h1) * (h0 / (h0 + h1)));
  });
  const chord = (i) => P[i].map((v, c) => (P[i + 1][c] - v) / (k[i + 1] - k[i]));
  tan[0] = chord(0).map((v, c) => 1.5 * v - 0.5 * tan[1][c]); tan[n - 1] = chord(n - 2).map((v, c) => 1.5 * v - 0.5 * tan[n - 2][c]);
  const raw = (i, u) => { const h = k[i + 1] - k[i], u2 = u * u, u3 = u2 * u; return P[i].map((v, c) => (2 * u3 - 3 * u2 + 1) * v + (u3 - 2 * u2 + u) * h * tan[i][c] + (-2 * u3 + 3 * u2) * P[i + 1][c] + (u3 - u2) * h * tan[i + 1][c]); };
  const M = 60, acc = [0]; let p = P[0];
  for (let i = 0; i < n - 1; i++) for (let j = 1; j <= M; j++) { const q = raw(i, j / M); acc.push(acc.at(-1) + len(sub(q, p))); p = q; }
  const L = acc.at(-1);
  return { length: L, at: P.map((_, i) => (L > 0 ? acc[i * M] / L : i / (n - 1))), point: (s) => {
    const want = s * L; let a = 0, b = acc.length - 1;
    while (b - a > 1) { const m = (a + b) >> 1; if (acc[m] <= want) a = m; else b = m; }
    const x = a + (acc[b] > acc[a] ? (want - acc[a]) / (acc[b] - acc[a]) : 0), i = Math.min(n - 2, Math.floor(x / M));
    return raw(i, x / M - i);
  } };
}

/** Sweep in degrees from camera position a to b around c. direction: 'left' | 'right' (of the pivot object), 'clockwise' | 'counterclockwise' (from above), 'shortest'. */
export function sweepFor(a, b, c, direction = 'shortest', faceYaw = 0, turns = 0) {
  const A = yawOf(sub(a, c)), d = near(yawOf(sub(b, c)) - A), other = d > 0 ? d - 360 : d + 360, full = (v) => v + Math.sign(v || 1) * 360 * turns;
  if (direction === 'clockwise') return full(d < 0 ? d : other);
  if (direction === 'counterclockwise') return full(d > 0 ? d : other);
  if (direction === 'left' || direction === 'right') {
    const side = faceYaw + (direction === 'left' ? 90 : -90), miss = (v) => Math.min(...[0.25, 0.5, 0.75].map(f => Math.abs(near(A + v * f - side))));
    return full(miss(d) <= miss(other) ? d : other);
  }
  return full(d);
}
