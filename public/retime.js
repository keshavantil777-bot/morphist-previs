// FrameZero Studio — retiming: a stretch of the take becomes longer or shorter, and everything in it keeps step (camera, props,
// actions, cuts, notes, markers, speed changes). Used by Claude's tool and by Shift + drag in the timeline.
import { evaluateClocks } from './clocks.js';
import { activeCuts } from './presets.js';
import { playbackAtStory, startObjectKeys, upsertObjectKey, evaluateObjectPos, isAnimated, hasObjectKeys } from './object_engine.js';
import { syncMoveKeys } from './camera_engine.js';

const r3 = (v) => +v.toFixed(3);

/** Playback time of a camera key (the camera clock starts again at every cut). */
export function playbackAtCamera(project, camT, shotStart = null) {
  if (!(project.timeWarps || []).some(w => !w.object)) return camT;
  const start = shotStart ?? [0, ...activeCuts(project)].filter(c => c <= camT + 1e-4).pop(), c0 = start > 0 ? evaluateClocks(project, start).camT : 0;
  let a = start, b = project.duration;
  if (start + evaluateClocks(project, b).camT - c0 <= camT) return b + (camT - (start + evaluateClocks(project, b).camT - c0));
  for (let i = 0; i < 40; i++) { const m = (a + b) / 2; if (start + evaluateClocks(project, m).camT - c0 < camT) a = m; else b = m; }
  return (a + b) / 2;
}
const cameraAtPlayback = (project, t, start) => { const c0 = start > 0 ? evaluateClocks(project, start).camT : 0; return start + evaluateClocks(project, t).camT - c0; };

/** Gives every move and action inside the changed stretch its new seconds. */
function scaleProfile(k, f) {
  const p = k.move?.profile; if (p) for (const n of ['accel', 'brake', 'settle']) if (p[n]) p[n] = +(p[n] * f).toFixed(4);
  if (k.snap) { if (k.snap.brakeTime) k.snap.brakeTime = +(k.snap.brakeTime * f).toFixed(4); if (k.snap.peakSpeed) k.snap.peakSpeed = +(k.snap.peakSpeed / f).toFixed(3); }
}

/**
 * Changes project IN PLACE. opts: { t0, t1, newDuration | scale, scope: 'all' | 'camera' | 'objects', object?, ripple? } in playback seconds.
 * all: what comes after moves along and the take gets longer / shorter. camera / objects: what comes after stays, unless ripple.
 */
export function retime(project, { t0 = 0, t1 = project.duration, newDuration, scale, scope = 'all', object = null, ripple = scope === 'all' } = {}) {
  const span = t1 - t0, dur = project.duration;
  if (!(span > 0.02)) throw new Error('The stretch to retime needs t1 after t0');
  const f = newDuration !== undefined ? newDuration / span : scale;
  if (!(f > 0.05 && f < 20)) throw new Error('Say the new length with newDuration (seconds) or scale (0.5 = twice as fast)');
  const shift = span * (f - 1), M = (t) => (t <= t0 + 1e-6 ? t : t <= t1 + 1e-6 ? t0 + (t - t0) * f : ripple ? t + shift : t), inside = (t) => t >= t0 - 1e-6 && t <= t1 + 1e-6;
  const whole = t0 <= 1e-3 && t1 >= dur - 1e-3, all = scope === 'all', cam = all || scope === 'camera', obj = all || scope === 'objects', changed = { cameraKeys: 0, objectKeys: 0, actions: 0 };
  const cuts0 = [0, ...activeCuts(project)], shotOf = (t) => cuts0.filter(c => c <= t + 1e-4).pop();
  // 1) where everything is in the video now
  const camPlan = cam ? project.keyframes.map(k => { const start = shotOf(k.t); return { k, start, p: playbackAtCamera(project, k.t, start) }; }) : [];
  const movers = obj ? (project.objects || []).filter(o => (!object || o.id === object)) : [];
  if (all && !whole) for (const o of movers) if (o.kind !== 'light' && !hasObjectKeys(o) && isAnimated(o) && !(project.actions || []).some(a => a.object === o.id)) {
    // even motion over the whole take: pin it at both ends of the stretch, so only the stretch changes speed
    const st = (t) => evaluateClocks(project, t).storyT, at = [t0, t1].filter(t => t > 0.01 && t < dur - 0.01).map(t => ({ t: r3(st(t)), pos: evaluateObjectPos(o, st(t), dur).map(r3) }));
    startObjectKeys(o, dur); for (const k of at) upsertObjectKey(o, { ...k, easing: 'linear' }, 1e-3);
  }
  const objPlan = movers.flatMap(o => (o.keyframes || []).map(k => ({ k, p: playbackAtStory(project, k.t) })));
  const acts = obj ? (project.actions || []).filter(a => !object || a.object === object).map(a => ({ a, p0: playbackAtStory(project, a.t0), p1: a.t1 !== undefined ? playbackAtStory(project, a.t1) : null })) : [];
  const cues = all ? (project.objects || []).filter(o => o.cueStart !== undefined || o.cueEnd !== undefined) : [];
  // 2) collisions: a longer stretch may not run over what stays where it is
  if (!ripple && f > 1) {
    const hit = [...camPlan, ...objPlan].find(x => x.p > t1 + 1e-3 && x.p <= t0 + span * f + 1e-3);
    if (hit) throw new Error(`The longer stretch would run over the ${hit.k.aim ? 'camera' : 'movement'} key at ${r3(hit.p)}s. Add ripple: true to push everything after it, or use scope "all"`);
  }
  // 3) the take, cuts, speed changes and everything on the video clock
  if (all) {
    project.duration = r3(dur + (whole ? span * f - span : shift));
    project.cuts = (project.cuts || []).map(c => r3(M(c)));
    for (const w of project.timeWarps || []) { const b = w.blend ?? 0.25; if (inside(w.t0) && inside(w.t1)) w.blend = +(b * f).toFixed(3); w.t0 = r3(M(w.t0)); w.t1 = r3(M(w.t1)); }
    for (const l of ['notes', 'rigRegions', 'slowMoIntent']) for (const x of project[l] || []) { x.t0 = r3(M(x.t0)); x.t1 = r3(M(x.t1)); }
    for (const m of project.markers || []) m.t = r3(M(m.t));
    for (const s of project.stills || []) if (Number.isFinite(s.t)) s.t = r3(M(s.t));
    for (const o of cues) for (const c of ['cueStart', 'cueEnd']) if (o[c] !== undefined) o[c] = r3(M(o[c]));
  } else {
    const end = Math.max(...[...camPlan, ...objPlan].map(x => M(x.p)), 0); if (end > project.duration + 1e-3) project.duration = r3(end);
  }
  // 4) keys and actions, back onto their own clocks
  for (const { k, start, p } of camPlan) { const q = M(p); if (Math.abs(q - p) > 1e-6) changed.cameraKeys++; k.t = r3(cameraAtPlayback(project, q, all ? M(start) : start)); }
  const keyed = [...camPlan].sort((a, b) => a.p - b.p);
  keyed.forEach((x, i) => { const end = keyed.slice(i + 1).find(y => !y.k.through); if (end && inside(x.p) && inside(end.p)) scaleProfile(x.k, f); });
  const story = (p) => r3(evaluateClocks(project, p).storyT);
  for (const { k, p } of objPlan) { const q = M(p); if (Math.abs(q - p) > 1e-6) changed.objectKeys++; k.t = story(q); }
  for (const { a, p0, p1 } of acts) {
    const q = M(p0); if (Math.abs(q - p0) > 1e-6 || inside(p0)) changed.actions++;
    a.t0 = story(q); if (p1 !== null) a.t1 = story(M(p1));
    if (inside(p0)) { for (const n of ['flightTime', 'hang']) if (a[n]) a[n] = +(a[n] * f).toFixed(3); if (a.apexHeight && !a.flightTime) a.apexHeight = +(a.apexHeight * f * f).toFixed(3); else if (a.apexHeight && a.flightTime) delete a.apexHeight; }
  }
  project.keyframes.sort((a, b) => a.t - b.t);
  if (project.actions) project.actions.sort((a, b) => a.t0 - b.t0);
  syncMoveKeys(project);
  return { from: [r3(t0), r3(t1)], to: [r3(t0), r3(t0 + span * f)], scale: +f.toFixed(4), duration: project.duration, ...changed };
}
