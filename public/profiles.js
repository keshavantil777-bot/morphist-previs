// Morphist Previs — speed profiles: how far along a move the camera is (0..1) at every moment. One profile spans the whole
// move, however many points shape its path. Times (accel, brake, settle) are seconds.
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const smoother = (u) => u * u * u * (u * (6 * u - 15) + 10);
const smooth = (u) => u * u * (3 - 2 * u);

export const PROFILE_TYPES = ['smooth', 'robo_snap', 'hit_and_settle', 'whip', 'slow_fast_stop', 'trapezoid', 's_curve', 'linear', 'ease_in', 'ease_out', 'custom'];
export const PROFILE_NAMES = { smooth: 'Smooth', robo_snap: 'Robot snap', hit_and_settle: 'Hit and settle', whip: 'Whip (very short burst)', slow_fast_stop: 'Slow, fast, stop', trapezoid: 'Even acceleration', s_curve: 'Soft robot', linear: 'Constant speed', ease_in: 'Slow start', ease_out: 'Slow stop', custom: 'My own curve' };
/** Named feels, in plain words. Each is a base curve with its own numbers; anything given explicitly wins.
 *  share = part of the move's time spent moving (the rest holds still at the end pose), lead = seconds held before it starts. */
export const PROFILE_PRESETS = {
  // a robotic arm: still, a hard burst, a hard brake with a tiny swing past the mark, then still again
  robo_snap: { type: 'robo_snap', share: 0.6, accelShare: 0.14, brakeShare: 0.2, overshoot: 0.02 },
  hit_and_settle: { type: 'robo_snap', share: 0.55, accelShare: 0.12, brakeShare: 0.18, overshoot: 0.06 },
  whip: { type: 'robo_snap', share: 0.35, accelShare: 0.2, brakeShare: 0.25, overshoot: 0.03 },
  slow_fast_stop: { type: 'custom', curve: [[0, 0], [0.4, 0.08], [0.7, 0.45], [0.88, 0.94], [1, 1]] },
};
/** The base curve a type is made of (robo_snap, trapezoid, custom …). */
export const baseType = (type) => PROFILE_PRESETS[type]?.type || type;
/** Profiles made of "speed up, cruise, brake": their two ramps can be dragged. */
export const RAMPED = ['robo_snap', 'trapezoid', 's_curve'];

/** Every number the profile needs, for a move of T seconds. Missing ones get the profile's own feel. */
export function resolveProfile(profile, T) {
  let p = typeof profile === 'string' ? { type: profile } : { ...(profile || {}) };
  if (!PROFILE_TYPES.includes(p.type)) p.type = p.curve ? 'custom' : 'smooth';
  const named = PROFILE_PRESETS[p.type];
  if (named) { const given = Object.fromEntries(Object.entries(p).filter(([k, v]) => k !== 'type' && v !== undefined)); p = { ...named, ...given, feel: p.type, type: named.type }; }
  // the still parts: lead before the move, the rest of the window after it
  const lead = clamp(p.lead || 0, 0, 0.6 * T), share = clamp(p.share ?? 1, 0.15, 1), moving = Math.max(0.02, Math.min(T - lead, share * T));
  if (lead > 0 || moving < T - 1e-6) {
    const inner = resolveProfile({ ...p, type: p.type, lead: 0, share: 1 }, moving);
    return { ...inner, feel: p.feel, lead, moving, T };
  }
  if (p.accel === undefined && p.accelShare) p.accel = p.accelShare * T;
  if (p.brake === undefined && p.brakeShare) p.brake = p.brakeShare * T;
  const over = p.type === 'robo_snap' || p.type === 'trapezoid' || p.type === 's_curve' ? clamp(p.overshoot || 0, 0, 0.3) : 0;
  const settle = over ? clamp(p.settle ?? clamp(0.22 * T, 0.08, 0.4), 0.02, 0.4 * T) : 0, run = T - settle;
  const dflt = { robo_snap: [0.22, 0.12], trapezoid: [0.25, 0.25], s_curve: [0.4, 0.4] }[p.type] || [0.5, 0.5];
  let accel = p.accel ?? dflt[0] * run, brake = p.brake ?? dflt[1] * run;
  accel = Math.max(0.01, accel); brake = Math.max(0.01, brake);
  const k = Math.min(1, (run * 0.98) / (accel + brake));   // ramps longer than the move shrink together
  return { ...p, overshoot: over, settle, run, accel: accel * k, brake: brake * k, lead: 0, moving: T, T };
}
/** f over the whole window, made from a curve g over the moving part only. */
const framed = (r, g) => (r.lead > 0 || r.moving < r.T - 1e-6) ? (t) => (t <= r.lead ? 0 : g(t - r.lead)) : g;

/** Monotone curve through [[t, s], …] (both 0..1): passes every point and never swings past one. */
export function monotoneCurve(points) {
  const n = points.length, xs = points.map(p => p[0]), ys = points.map(p => p[1]), d = [], m = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / Math.max(1e-9, xs[i + 1] - xs[i]));
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) continue;
    const w1 = 2 * (xs[i + 1] - xs[i]) + (xs[i] - xs[i - 1]), w2 = (xs[i + 1] - xs[i]) + 2 * (xs[i] - xs[i - 1]);
    m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
  }
  if (n > 1) { m[0] = points[0][2] ?? d[0]; m[n - 1] = points[n - 1][2] ?? d[n - 2]; }
  return (x, beyond = false) => {
    if (n === 1) return ys[0];
    if (x <= xs[0]) return beyond ? ys[0] + (x - xs[0]) * m[0] : ys[0];
    if (x >= xs[n - 1]) return beyond ? ys[n - 1] + (x - xs[n - 1]) * m[n - 1] : ys[n - 1];
    let i = 0; while (i < n - 2 && x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], u = (x - xs[i]) / h, u2 = u * u, u3 = u2 * u;
    return (2 * u3 - 3 * u2 + 1) * ys[i] + (u3 - 2 * u2 + u) * h * m[i] + (-2 * u3 + 3 * u2) * ys[i + 1] + (u3 - u2) * h * m[i + 1];
  };
}
/** CSS-like cubic bezier [x1, y1, x2, y2]: two handles between (0,0) and (1,1). */
export function bezier([x1, y1, x2, y2], x) {
  if (x <= 0 || x >= 1) return clamp(x, 0, 1);
  const c = (a, b, t) => 3 * (1 - t) * (1 - t) * t * a + 3 * (1 - t) * t * t * b + t * t * t;
  let lo = 0, hi = 1;
  for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (c(x1, x2, m) < x) lo = m; else hi = m; }
  return c(y1, y2, (lo + hi) / 2);
}
export const isBezier = (c) => Array.isArray(c) && c.length === 4 && c.every(Number.isFinite) && c[0] >= 0 && c[0] <= 1 && c[2] >= 0 && c[2] <= 1;
const isPoints = (c) => Array.isArray(c) && c.length >= 2 && c.every(p => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]));
export const validCurve = (c) => isBezier(c) || (isPoints(c) && c[0][0] === 0 && c.at(-1)[0] === 1 && c.every((p, i) => !i || p[0] > c[i - 1][0]));

const rampArea = { hard: (x) => x * x / 2, soft: (x) => x * x * x - x * x * x * x / 2 };   // area under the speed ramp up to x
const rampSpeed = { hard: (x) => x, soft: smooth };

/** Returns f(seconds) → progress 0..1 (a little above 1 while it overshoots). */
export function makeProfile(profile, T) {
  const r = resolveProfile(profile, T);
  return framed(r, plainProfile(r, r.moving));
}
function plainProfile(p, T) {
  if (T <= 0) return () => 1;
  if (p.type === 'linear') return (t) => clamp(t / T, 0, 1);
  if (p.type === 'ease_in') return (t) => clamp(t / T, 0, 1) ** 2;
  if (p.type === 'ease_out') return (t) => 1 - (1 - clamp(t / T, 0, 1)) ** 2;
  if (p.type === 'smooth') return (t) => smoother(clamp(t / T, 0, 1));
  if (p.type === 'custom') {
    if (isBezier(p.curve)) return (t) => bezier(p.curve, t / T);
    const f = monotoneCurve(isPoints(p.curve) ? p.curve : [[0, 0], [1, 1]]);
    return (t) => f(clamp(t / T, 0, 1));
  }
  const shape = p.type === 'trapezoid' ? 'hard' : 'soft', top = (1 + p.overshoot) / (p.run - (p.accel + p.brake) / 2), area = rampArea[shape];
  return (t) => {
    if (t <= 0) return 0;
    if (t >= T) return 1;
    if (t < p.accel) return top * p.accel * area(t / p.accel);
    if (t < p.run - p.brake) return top * (p.accel / 2 + (t - p.accel));
    if (t < p.run) return 1 + p.overshoot - top * p.brake * area((p.run - t) / p.brake);
    return 1 + p.overshoot * (1 - smooth((t - p.run) / p.settle));
  };
}

/**
 * The same profile kept under a top speed that may differ along the path. limitAt(s) = highest progress per second at s.
 * Returns { f, fits }. When even the fastest possible run is too slow for T, every limit is stretched by the same factor.
 */
export function limitedProfile(profile, T, limitAt) {
  const r = resolveProfile(profile, T);
  if (r.lead > 0 || r.moving < T - 1e-6) {
    // a snap that is too fast for the rig first takes more of its window (shorter hold after it) before it is slowed down
    const given = typeof profile === 'string' ? { type: profile } : { ...(profile || {}) }, base = r.moving / Math.max(1e-6, T - r.lead);
    for (const share of [base, ...[0.7, 0.8, 0.9, 1].filter(s => s > base + 1e-6)]) {
      const rr = resolveProfile({ ...given, share: share * (T - r.lead) / T, lead: r.lead }, T), inner = limitedInner(rr, rr.moving, limitAt);
      if (inner.fits || share >= 1) return { fits: inner.fits, f: framed(rr, inner.f) };
    }
  }
  return limitedInner(r, T, limitAt);
}
function limitedInner(p, T, limitAt) {
  const plain = plainProfile(p, T), N = 360, dt = T / N;
  const ok = () => { for (let i = 1; i <= N; i++) { const a = plain((i - 1) * dt), b = plain(i * dt); if (Math.abs(b - a) / dt > limitAt((a + b) / 2) * 1.002) return false; } return true; };
  if (ok()) return { f: plain, fits: true };
  if (!RAMPED.includes(p.type)) p = { ...p, type: 's_curve', overshoot: 0, settle: 0, run: T, accel: T * 0.3, brake: T * 0.3 };
  const up = rampSpeed[p.type === 'trapezoid' ? 'hard' : 'soft'], goal = 1 + p.overshoot, M = Math.max(60, Math.round(N * p.run / T)), h = p.run / M;
  const run = (cap, loose) => {
    const s = [0]; let x = 0;
    for (let i = 0; i < M; i++) {
      const t = (i + 0.5) * h, env = Math.min(1, up(clamp(t / p.accel, 0, 1)), up(clamp((p.run - t) / p.brake, 0, 1)));
      x += h * env * Math.min(cap, limitAt(Math.min(x, 1)) * loose); s.push(x);
    }
    return s;
  };
  const search = (f) => { let lo = 0, hi = 1; while (f(hi).at(-1) < goal && hi < 1e6) { lo = hi; hi *= 2; } for (let i = 0; i < 50; i++) { const m = (lo + hi) / 2; if (f(m).at(-1) < goal) lo = m; else hi = m; } return f(hi); };
  const fits = run(1e6, 1).at(-1) >= goal, s = fits ? search(c => run(c, 1)) : search(k => run(1e6, k)), k = goal / s.at(-1);
  const at = (t) => { const x = clamp(t / h, 0, M), i = Math.min(M - 1, Math.floor(x)); return (s[i] + (s[i + 1] - s[i]) * (x - i)) * k; };
  return { fits, f: (t) => (t <= 0 ? 0 : t >= T ? 1 : t < p.run ? at(t) : 1 + p.overshoot * (1 - smooth((t - p.run) / p.settle))) };
}
