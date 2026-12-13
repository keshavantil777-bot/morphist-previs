// FrameZero Studio — "make this move possible": keeps every camera position and aim, and changes only WHEN the camera gets
// there (and, if that is enough, how it speeds up) until speed, turning and picture spin fit the rig. Used by the Claude tool
// studio_fit_to_rig and by the button in the camera check.
import { runPhysicsAudit, peakMotion, limitsFor, rigAt } from './camera_engine.js';
import { activeCuts } from './presets.js';

const TARGET = 0.95;   // aim a little under the limit
const r3 = (v) => +v.toFixed(3);

/** Worst use of the rig (1 = exactly at the limit) per gap between two neighbouring keys. */
function measure(project, keys, a, b) {
  const out = keys.slice(0, -1).map(() => 0);
  peakMotion(project, a, b, (t, spd, rot, spin, keyT) => {
    const lim = limitsFor(project, rigAt(project, t).rigDef), v = Math.max(spd / lim.maxSpeed, rot / lim.maxDegPerS, spin / lim.maxDegPerS);
    let i = keys.findIndex((k, n) => n && keyT <= k.t + 1e-6) - 1;
    if (i < 0) i = out.length - 1;
    out[i] = Math.max(out[i], v);
  });
  return out;
}

/**
 * Changes project IN PLACE. opts: { t0, t1, method: 'auto' | 'ease' | 'retime', pin: [times that must not move] }
 * The first and last key of every shot never move; cuts, notes, markers and objects are left alone.
 */
export function fitToRig(project, { t0 = 0, t1 = project.duration, method = 'auto', pin = [] } = {}) {
  project.keyframes.sort((a, b) => a.t - b.t);
  const before = runPhysicsAudit(project), cuts = [0, ...activeCuts(project), project.duration], changes = [], short = [];
  for (let s = 0; s < cuts.length - 1; s++) {
    const last = s === cuts.length - 2, a = cuts[s], b = cuts[s + 1];
    const keys = project.keyframes.filter(k => k.t >= a - 1e-4 && (last ? k.t <= b + 1e-4 : k.t < b - 1e-4) && k.t >= t0 - 1e-3 && k.t <= t1 + 1e-3);
    if (keys.length < 2) continue;
    const orig = keys.map(k => ({ t: k.t, easing: k.easing || 'catmull' })), lo = Math.max(a, keys[0].t), hi = Math.min(b, keys.at(-1).t + 0.01);
    const ratios = () => measure(project, keys, lo, hi);
    let r = ratios();
    if (Math.max(...r) <= 1) continue;
    // 1) the snap peaks at 4.2x its average speed, the soft curve at 1.9x: when that is enough, no timing has to move
    if (method !== 'retime') keys.slice(0, -1).forEach((k, i) => { if (r[i] > 1 && k.easing === 'robo_snap') { k.easing = 'ease'; delete k.snap; } });
    // 2) give fast gaps time taken from slow ones
    if (method !== 'ease') {
      const fixed = new Set([0, keys.length - 1]);
      keys.forEach((k, i) => { if (pin.some(p => Math.abs(p - k.t) < 0.5 / (project.fps || 24))) fixed.add(i); });
      const minGap = 2 / (project.fps || 24), start = keys.map(k => k.t);
      let best = null;
      for (let iter = 0; iter < 60; iter++) {
        r = ratios();
        const worst = Math.max(...r);
        if (!best || worst < best.worst) best = { worst, t: keys.map(k => k.t) };
        if (worst <= 1) break;
        const marks = [...fixed].sort((x, y) => x - y);
        let moved = false;
        for (let m = 0; m < marks.length - 1; m++) {
          const i0 = marks[m], i1 = marks[m + 1], d = [], need = [], spare = [];
          for (let i = i0; i < i1; i++) {
            const len = keys[i + 1].t - keys[i].t, was = start[i + 1] - start[i];
            d.push(len);
            need.push(r[i] > TARGET ? len * (Math.min(r[i] / TARGET, 1.5) - 1) : 0);
            // a pause is part of the direction: never cut a gap below half of what it was
            spare.push(r[i] > TARGET ? 0 : Math.max(0, len - Math.max(minGap, len * r[i] / TARGET * 1.04, was * (r[i] < 0.02 ? 0.5 : 0.25))));
          }
          const N = need.reduce((x, y) => x + y, 0), A = spare.reduce((x, y) => x + y, 0);
          if (N < 1e-5 || A < 1e-5) continue;
          const give = Math.min(N, A * 0.8);
          let t = keys[i0].t;
          d.forEach((len, n) => { t += len + need[n] * give / N - spare[n] * give / A; if (i0 + n + 1 < i1) keys[i0 + n + 1].t = t; });
          moved = true;
        }
        if (!moved) break;
      }
      best.t.forEach((t, i) => { keys[i].t = r3(t); });
      r = ratios();
      if (Math.max(...r) > 1) short.push({ shot: s + 1, extraSeconds: +keys.slice(0, -1).reduce((n, k, i) => n + (keys[i + 1].t - k.t) * Math.max(0, r[i] / TARGET - 1), 0).toFixed(2) });
    }
    keys.forEach((k, i) => {
      const c = { key: orig[i].t };
      if (Math.abs(k.t - orig[i].t) > 1e-3) c.movedTo = k.t;
      if ((k.easing || 'catmull') !== orig[i].easing) c.easing = `${orig[i].easing} → ${k.easing}`;
      if (c.movedTo !== undefined || c.easing) changes.push(c);
    });
  }
  project.keyframes.sort((a, b) => a.t - b.t);
  const after = runPhysicsAudit(project), kind = (d) => ['speed', 'rotation', 'image_spin'].includes(d.type) && d.t >= t0 - 0.1 && d.t <= t1 + 0.1;
  const remaining = after.details.filter(kind);
  return {
    fits: !remaining.length, changes, remaining,
    before: { maxSpeed: before.maxSpeed, maxRot: before.maxRot }, after: { maxSpeed: after.maxSpeed, maxRot: after.maxRot },
    ...(remaining.length ? { advice: short.length ? `Not enough time: ${short.map(x => `shot ${x.shot} needs about ${x.extraSeconds}s more`).join(', ')}. Make the take longer, let pinned keys move, or bring the keys closer together.` : 'The limit is broken by following a fast object or by keys outside the range; widen the range or soften that object\'s motion.' } : {}),
  };
}
