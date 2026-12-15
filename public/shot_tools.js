// Morphist Previs — the operations behind the window's own buttons and behind studio_move, studio_retime, studio_fix, studio_action, studio_objfix, studio_match_frame,
// studio_place, studio_set_curve and studio_get_curves. Pure: a project goes in, a new project comes out.
import { RIGS, activeCuts, repairProject } from './presets.js';
import { evaluateCameraAt, movesOf, syncMoveKeys, rigAt, limitsFor, peakMotion, subjectDistance, isHero, sub3, len3, norm3, clamp, runPhysicsAudit } from './camera_engine.js';
import { MOVE_TYPES, sweepFor, yawOf, compileMove, spansOf } from './moves.js';
import { validCurve, PROFILE_TYPES, baseType } from './profiles.js';
import { evaluateObject, hasKeyedChannel, upsertObjectKey, startObjectKeys, objectSpeedAt } from './object_engine.js';
import { ACTION_KINDS, RULES, handRef, anchorPoint, anchorNames, solvedActions, describeActions, heldSpans, actionProblems, isDriven } from './actions.js';
import { evaluateClocks } from './clocks.js';
import { retime } from './retime.js';
import { solveFraming, placeCamera, projector, framingReport, placeInFrame } from './framing.js';
import { moveName } from './shot_check.js';

const r3 = (v) => +Number(v).toFixed(3), r4 = (v) => +Number(v).toFixed(4), clone = (o) => structuredClone(o), bad = (m) => { throw new Error(m); };
function normalizeProject(p) { const q = repairProject(clone(p)); for (const l of ['objects', 'keyframes', 'cuts', 'timeWarps', 'notes', 'markers', 'rigRegions']) q[l] ||= []; return q; }
function shotWindow(p, n) { const c = [0, ...activeCuts(p), p.duration]; if (!(n >= 1 && n < c.length)) bad(`Shot ${n} does not exist (project has ${c.length - 1} shots)`); return { t0: c[n - 1], t1: c[n] }; }
const halfFrame = (p) => 0.5 / (p.fps || 24);
const shotAt = (p, t) => { const cuts = [0, ...activeCuts(p)], i = cuts.findLastIndex(c => t >= c - 1e-4); return { i, t0: cuts[i], t1: cuts[i + 1] ?? p.duration, last: i === cuts.length - 1 }; };
const inShot = (s) => (k) => k.t >= s.t0 - 1e-4 && (s.last || k.t < s.t1 - 1e-4);
const storyAt = (p, t) => evaluateClocks(p, t).storyT;
export { framingReport };

const byId = (p, id) => p.objects.find(o => o.id === id) || bad(`There is no object "${id}". Objects: ${p.objects.map(o => o.id).join(', ') || 'none'}`);
/** "woman.head", "bottle", [x,y,z]: checks that it exists and says what would. */
function point(p, ref, t, what) {
  if (Array.isArray(ref)) return ref;
  const q = anchorPoint(p, ref, t); if (q) return q;
  const o = p.objects.find(x => x.id === String(ref).split('.')[0]);
  return bad(o ? `${what}: "${o.id}" has no part "${String(ref).split('.').slice(1).join('.')}" (it has: ${anchorNames(o).join(', ')})` : `${what}: there is no object "${ref}". Objects: ${p.objects.map(x => x.id).join(', ') || 'none'}`);
}

// ---------------------------------------------------------------------------
// Poses by name
// ---------------------------------------------------------------------------
const poseOf = (p, t) => { const s = evaluateCameraAt(p, t, false); return { pos: s.pos.map(r4), aim: s.aim.map(r4), lens: +s.lens.toFixed(2), aperture: +s.aperture.toFixed(2), roll: +s.keyRoll.toFixed(2), focusDist: p.autoFocus !== false ? null : +s.focusDist.toFixed(3) }; };
/** A saved pose, a marker or a still (exact name, or how it begins), a time, or the numbers themselves. Read from the project as it was before the edit. */
export function resolvePose(p, ref, what = 'pose') {
  if (typeof ref === 'number') return poseOf(p, ref);
  if (typeof ref === 'string') ref = { pose: ref };
  if (ref.t !== undefined) return { ...poseOf(p, ref.t), ...pick(ref) };
  if (ref.place) return { ...poseOf(p, 0), ...placeCamera(p, ref.at ?? 0, ref.place), ...pick(ref) };
  if (ref.pose === undefined) { if (!ref.pos) bad(`${what}: give a pose name, a time { t }, or pos [x, y, z]`); return { aperture: 2.8, roll: 0, focusDist: null, ...pick(ref) }; }
  const n = ref.pose.trim().toLowerCase(), hit = (l, k) => l.find(x => String(x[k]).toLowerCase() === n) || l.find(x => new RegExp(`^${n.replace(/[^\p{L}\p{N}]/gu, '\\$&')}\\b`, 'iu').test(String(x[k])));
  const saved = hit(p.poses || [], 'name'); if (saved) return { lens: 35, aperture: 2.8, roll: 0, focusDist: null, ...clone(saved), name: undefined, ...pick(ref) };
  const m = hit(p.markers || [], 'label') || hit((p.stills || []).filter(s => Number.isFinite(s.t)), 'name');
  if (m) return { ...poseOf(p, m.t), ...pick(ref) };
  return bad(`${what}: no pose, marker or still is called "${ref.pose}". Known: ${[...(p.poses || []).map(x => x.name), ...(p.markers || []).map(x => `${x.label} (marker)`), ...(p.stills || []).map(x => `${x.name} (still)`)].join(', ') || 'none'}. Or use { t: seconds }`);
}
const pick = (r) => Object.fromEntries(['pos', 'aim', 'lens', 'aperture', 'roll', 'focusDist', 'focusTarget'].filter(k => r[k] !== undefined).map(k => [k, clone(r[k])]));

export function setPoses(project, { save = [], remove = [] }) {
  const p = normalizeProject(project); p.poses = (p.poses || []).filter(x => !remove.includes(x.name));
  for (const s of save) { const pose = resolvePose(project, s.from ?? { t: s.t ?? 0, ...pick(s) }, `pose "${s.name}"`); p.poses = p.poses.filter(x => x.name !== s.name).concat({ name: s.name, ...Object.fromEntries(Object.entries(pose).filter(([, v]) => v !== undefined)) }); }
  if (!p.poses.length) delete p.poses;
  return { project: p, poses: (p.poses || []).map(x => x.name) };
}

// ---------------------------------------------------------------------------
// One gesture
// ---------------------------------------------------------------------------
const keyOf = (pose, t, extra = {}) => ({ t: r3(t), pos: pose.pos.map(r4), aim: pose.aim.map(r4), lens: pose.lens ?? 35, roll: pose.roll || 0, aperture: pose.aperture ?? 2.8, focusDist: pose.focusDist ?? null, ...(pose.focusTarget ? { focusTarget: pose.focusTarget } : {}), ...extra });
const yawDir = (d) => norm3([d[0], 0, d[2]]);

/** The end pose when only an amount is given ("orbit 90°", "dolly 1.5 m"). */
function endPose(p, a, from, pivotAt) {
  const to = clone(from), f = norm3(sub3(from.aim, from.pos)), flat = yawDir(f), right = [-flat[2], 0, flat[0]], m = a.amount, lost = (u) => bad(`${a.type} needs "to", or amount (${u})`);
  if (['orbit', 'arc'].includes(a.type)) {
    const sweep = a.sweep ?? (m !== undefined ? m : lost('degrees')), sg = a.direction === 'clockwise' ? -1 : a.direction === 'counterclockwise' ? 1 : a.direction === 'left' || a.direction === 'right' ? null : Math.sign(sweep) || 1;
    const c = pivotAt, v = sub3(from.pos, c), A = yawOf(v), R = Math.hypot(v[0], v[2]), dir = sg ?? (Math.abs(((A - (a.faceYaw + (a.direction === 'left' ? 90 : -90)) + 540) % 360) - 180) > Math.abs(((A + 30 - (a.faceYaw + (a.direction === 'left' ? 90 : -90)) + 540) % 360) - 180) ? 1 : -1);
    const s = Math.abs(sweep) * dir, b = (A + s) * Math.PI / 180, r = a.endRadius ?? R; a.sweep = s;
    to.pos = [c[0] + Math.sin(b) * r, a.endHeight ?? from.pos[1], c[2] + Math.cos(b) * r];
    const turn = (q) => { const d = sub3(q, c), k = s * Math.PI / 180; return [c[0] + d[0] * Math.cos(k) + d[2] * Math.sin(k), q[1], c[2] - d[0] * Math.sin(k) + d[2] * Math.cos(k)]; };
    to.aim = Math.hypot(from.aim[0] - c[0], from.aim[2] - c[2]) < 0.35 ? [...from.aim] : turn(from.aim);
  } else if (a.type === 'push' || a.type === 'pull') { const d = len3(sub3(from.aim, from.pos)), x = clamp(m ?? d * 0.4, 0.01, a.type === 'push' ? d - 0.2 : 100) * (a.type === 'push' ? 1 : -1); to.pos = from.pos.map((v, i) => v + f[i] * x); }
  else if (a.type === 'dolly') { const x = m ?? lost('metres, negative = backwards'); to.pos = from.pos.map((v, i) => v + flat[i] * x); to.aim = from.aim.map((v, i) => v + flat[i] * x); }
  else if (a.type === 'truck') { const x = m ?? lost('metres, negative = left'); to.pos = from.pos.map((v, i) => v + right[i] * x); to.aim = from.aim.map((v, i) => v + right[i] * x); }
  else if (a.type === 'crane') { const x = m ?? lost('metres, negative = down'); to.pos = [from.pos[0], Math.max(0.1, from.pos[1] + x), from.pos[2]]; }
  else if (a.type === 'whip_pan') { const x = (m ?? a.sweep ?? lost('degrees, negative = left')) * -Math.PI / 180, d = sub3(from.aim, from.pos); to.aim = [from.pos[0] + d[0] * Math.cos(x) + d[2] * Math.sin(x), from.aim[1], from.pos[2] - d[0] * Math.sin(x) + d[2] * Math.cos(x)]; a.sweep = x * 180 / Math.PI; }
  else bad('path needs "to"');
  return to;
}

/** Peaks of the camera in a window, plus how close it comes to the subject. */
function measure(p, t0, t1, subject) {
  const peak = peakMotion(p, t0 + 1e-3, t1 - 1e-3); let dist = Infinity, when = t0;
  if (subject) for (let t = t0; t <= t1; t += 1 / 48) { const d = subjectDistance(p, subject, evaluateCameraAt(p, t, false)); if (d < dist) { dist = d; when = t; } }
  return { peakSpeed: +peak.spd.toFixed(2), peakDegPerS: Math.round(Math.max(peak.rot, peak.spin)), ...(subject ? { closest: { to: subject.name || subject.id, metres: +dist.toFixed(2), at: +when.toFixed(2) } } : {}) };
}

export function cameraMove(project, args) {
  const src = normalizeProject(project), p = clone(src), a = { ...args };
  const win = a.shot ? shotWindow(p, a.shot) : null, t0 = a.t0 ?? win?.t0 ?? 0, shot = shotAt(p, t0);
  const t1 = a.duration !== undefined ? t0 + a.duration : a.t1 ?? win?.t1 ?? shot.t1;
  if (!(t1 - t0 > 0.05)) bad('The move needs a duration (or t1 after t0)');
  if (t1 > shot.t1 + 1e-3) { if (!shot.last) bad(`The move ends at ${r3(t1)}s, after the cut at ${shot.t1}s. Shorten it, or move the cut`); if (a.extendTake) p.duration = src.duration = r3(t1); else bad(`The move ends at ${r3(t1)}s but the take is ${p.duration}s long. Shorten it, or add extendTake: true`); }
  const end = !shot.last && t1 >= shot.t1 - 1e-3 ? shot.t1 - 0.02 : t1;
  const round = ['orbit', 'arc'].includes(a.type), sT = storyAt(p, t0);
  const focus = p.objects.find(o => o.id === p.trackedSubject) || p.objects.find(o => o.kind === 'pill') || p.objects.find(isHero);
  let around = a.around ?? (round ? focus?.id : undefined);
  if (round && around === undefined) bad('orbit / arc needs around: an object id or a point [x, y, z]');
  let pivotObj = null;
  if (typeof around === 'string' && around.includes('.')) around = point(p, around, sT, 'around'); else if (typeof around === 'string') pivotObj = byId(p, around);
  const pivot = pivotObj ? evaluateObject(pivotObj, sT, p.duration).pos : around, pivotEnd = pivotObj ? evaluateObject(pivotObj, storyAt(p, end), p.duration).pos : around;
  a.faceYaw = pivotObj ? evaluateObject(pivotObj, sT, p.duration).rot[1] : 0;
  if (['left', 'right'].includes(a.direction) && !pivotObj) bad(`direction "${a.direction}" means around that side of a person or object; use clockwise or counterclockwise around a point`);
  const from = resolvePose(src, a.from ?? { t: t0 }, 'from'), to = a.to !== undefined ? resolvePose(src, a.to, 'to') : endPose(p, a, from, pivot);
  for (const k of ['lens', 'aperture', 'roll']) if (a[k] !== undefined) to[k] = a[k];
  if (a.aimAt !== undefined) { const q = point(p, a.aimAt, storyAt(p, end), 'aimAt'); if (a.to === undefined) to.aim = [...q]; if (a.from === undefined && !src.keyframes.some(k => Math.abs(k.t - t0) < halfFrame(p))) from.aim = [...point(p, a.aimAt, sT, 'aimAt')]; }
  // a point given only as a position looks where the move is told to look, otherwise where the camera already looks
  if (!from.aim || !to.aim) { const q = a.aimAt !== undefined ? point(p, a.aimAt, storyAt(p, end), 'aimAt') : null; if (!from.aim) from.aim = q ? [...q] : [...poseOf(src, t0).aim]; if (!to.aim) to.aim = q ? [...q] : [...from.aim]; }
  if (a.minRadius && round && Math.hypot(to.pos[0] - pivotEnd[0], to.pos[2] - pivotEnd[2]) < a.minRadius - 1e-3) bad(`minRadius ${a.minRadius}m is farther out than the end pose (${Math.hypot(to.pos[0] - pivotEnd[0], to.pos[2] - pivotEnd[2]).toFixed(2)}m). Use a smaller minRadius or another end`);
  let sweep; if (round) sweep = a.to === undefined ? a.sweep : a.sweep ?? sweepFor(from.pos, to.pos, pivot, a.direction || 'shortest', a.faceYaw, a.turns || 0);
  if (a.type === 'whip_pan') sweep = a.sweep;
  // speed
  const given = typeof a.profile === 'string' ? { type: a.profile } : { ...(a.profile || { type: a.type === 'whip_pan' ? 'robo_snap' : 'smooth' }) };
  if (given.curve && !given.type) given.type = 'custom';
  if (given.curve && !validCurve(given.curve)) bad('profile.curve: use [x1, y1, x2, y2] handles between 0 and 1, or points [[0, 0], …, [1, 1]] with rising times');
  if (given.type === 'custom' && !given.curve) bad('profile "custom" needs curve');
  for (const k of ['accel', 'brake', 'overshoot', 'settle']) if (given[k] !== undefined && !['robo_snap', 'trapezoid', 's_curve'].includes(baseType(given.type))) bad(`profile.${k} has no effect on "${given.type}"; it works on robo_snap, trapezoid and s_curve`);
  const move = { type: a.type, ...(a.name ? { name: a.name } : {}), ...(round ? { pivot: around, sweep: r3(sweep) } : sweep !== undefined && a.type === 'whip_pan' ? { sweep: r3(sweep) } : {}), ...(a.minRadius ? { minRadius: a.minRadius } : {}), ...(a.ease ? { ease: a.ease } : {}),
    aimMode: a.aimMode || (a.aimAt !== undefined ? 'look_at' : 'turn'), ...(a.aimAt !== undefined ? { target: a.aimAt } : {}), profile: { ...given, ...(a.maxDegPerS ? { maxDegPerS: a.maxDegPerS } : {}), ...(a.maxSpeed ? { maxSpeed: a.maxSpeed } : {}) } };
  if (typeof move.target === 'string' && move.target.includes('.')) { const o = byId(p, move.target.split('.')[0]); if (o.kind === 'pill' || !['center'].includes(move.target.split('.')[1])) move.target = point(p, move.target, sT, 'aimAt'); else move.target = o.id; }
  if (move.aimMode === 'look_at' && move.target === undefined) move.target = pivotObj ? pivotObj.id : to.aim;
  // keys: what is inside the window belongs to this move now
  const here = inShot(shot), edge = 1e-3, clear = a.clear || 'move';
  const gone = p.keyframes.filter(k => here(k) && (clear === 'shot' || (k.t >= t0 - halfFrame(p) && k.t <= (clear === 'after' ? Infinity : end + halfFrame(p)))));
  p.keyframes = p.keyframes.filter(k => !gone.includes(k));
  const through = (a.through || []).map((w, i, l) => { const q = resolvePose(src, w, `through[${i}]`); return { ...keyOf({ ...from, ...q, aim: q.aim ?? to.aim }, t0 + (end - t0) * (i + 1) / (l.length + 1)), through: true }; });
  const rest = src.keyframes.find(k => Math.abs(k.t - end) < halfFrame(p) && here(k));
  const first = keyOf(from, t0, { easing: 'ease', move }), last = keyOf(to, end, rest?.move && clear === 'move' ? { easing: rest.easing, move: clone(rest.move) } : { easing: rest?.easing && clear === 'move' ? rest.easing : 'ease' });
  p.keyframes.push(first, ...through, last); p.keyframes.sort((x, y) => x.t - y.t);
  if (shot.i > 0 && !p.keyframes.some(k => Math.abs(k.t - shot.t0) < edge)) p.keyframes.push(keyOf(from, shot.t0, { easing: 'hold' }));
  if (a.rig) setRig(p, a.rig, shot, src);
  p.keyframes.sort((x, y) => x.t - y.t);
  // keep to what the rig can do, when that is possible in this time
  const lim = limitsFor(p, rigAt(p, t0 + 0.01).rigDef), compiled = () => movesOf(p).find(m => m.key === first).compiled;
  if (a.allowOverLimit) first.allowOverLimit = true;
  else if (a.fit !== false) {
    const m = measure(p, t0, end);
    if (m.peakSpeed > lim.maxSpeed || m.peakDegPerS > lim.maxDegPerS) {
      const min = compiled().minDuration(Math.min(lim.maxDegPerS, a.maxDegPerS || Infinity), Math.min(lim.maxSpeed, a.maxSpeed || Infinity));
      if (min <= end - t0 + 1e-3) { move.profile.maxSpeed = Math.min(lim.maxSpeed, a.maxSpeed || Infinity); move.profile.maxDegPerS = Math.min(lim.maxDegPerS, a.maxDegPerS || Infinity); }
    }
  }
  syncMoveKeys(p);
  const c = compiled(), min = c.minDuration(Math.min(lim.maxDegPerS, a.maxDegPerS || Infinity), Math.min(lim.maxSpeed, a.maxSpeed || Infinity)), m = measure(p, t0, end, pivotObj || focus), fits = min <= end - t0 + 5e-3;
  const later = p.keyframes.filter(k => here(k) && k.t > end + edge).map(k => k.t);
  const gap = Math.abs(end - t0), lost = gone.filter(k => ![t0, end].some(t => Math.abs(t - k.t) < halfFrame(p))).map(k => k.t);
  const many = (a.through || []).length > 3 ? { note: `${a.through.length} points shape this move. 1–3 well-placed points give almost any curve; more make the path wobble and are hard to change` } : {};
  return { project: p, ...many, move: { type: a.type, name: moveName({ key: first, compiled: c }), t0: r3(t0), t1: r3(end), duration: r3(gap), ...(round ? { sweepDeg: Math.round(sweep), around: pivotObj?.id ?? around } : {}), profile: given.type, ...m, minDuration: Math.ceil(min * 100 - 1e-6) / 100, fitsRig: fits || Boolean(a.allowOverLimit) },
    ...(fits || a.allowOverLimit ? {} : { tooFast: `This move needs at least ${(Math.ceil(min * 100) / 100).toFixed(2)}s to stay under ${Math.min(lim.maxDegPerS, a.maxDegPerS || Infinity)}°/s and ${Math.min(lim.maxSpeed, a.maxSpeed || Infinity)}m/s; it has ${r3(gap)}s. Call studio_fix { t: ${r3(t0)}, how: "lengthen" } (or reduce_sweep, allow_overlimit)` }),
    removed: lost.length ? `removed ${lost.length} camera key${lost.length > 1 ? 's' : ''} that were inside: ${lost.map(t => `${t}s`).join(', ')}` : 'removed 0 camera keys',
    ...(later.length ? { laterKeys: later, hint: 'The camera goes on to these later keys after the move. Add clear: "after" if the move should be the end of the shot' } : {}) };
}
export const RIG_ALIASES = { robotic_arm: 'robo_arm', robot_arm: 'robo_arm', robot: 'robo_arm', bolt: 'robo_arm', drone: 'fpv_drone', fpv: 'fpv_drone', jib: 'crane', slider: 'dolly', hand_held: 'handheld', stabilizer: 'gimbal' };
export const rigId = (r) => { const s = String(r).trim().toLowerCase().replace(/[\s-]+/g, '_'); return RIGS[s] ? s : RIG_ALIASES[s] && RIGS[RIG_ALIASES[s]] ? RIG_ALIASES[s] : r; };
function setRig(p, rig, shot) {
  const id = rigId(rig); if (!RIGS[id]) bad(`Unknown rig "${rig}" (use ${Object.keys(RIGS).join(', ')})`);
  if (shot.i === 0 && shot.last) { p.rig = id; p.shake = { ...p.shake, ...RIGS[id].shake }; p.fpvBank = RIGS[id].fpvBank; return; }
  const was = (p.rigRegions || []).find(r => r.t0 <= shot.t0 + 0.02 && r.t1 >= shot.t1 - 0.02);
  if (was?.rig === id) return;
  p.rigRegions = (p.rigRegions || []).filter(r => r !== was && (r.t1 <= shot.t0 + 1e-3 || r.t0 >= shot.t1 - 1e-3));
  p.rigRegions.push({ ...(was && Object.hasOwn(was, 'track') ? { track: was.track } : {}), id: 'rig_' + Math.round(shot.t0 * 1000), t0: r3(shot.t0), t1: r3(shot.t1), rig: id }); p.rigRegions.sort((x, y) => x.t0 - y.t0);
}

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------
export function retimeRange(project, a) {
  const p = normalizeProject(project), w = a.shot ? shotWindow(p, a.shot) : null;
  if (a.object) { byId(p, a.object); if (a.scope && a.scope !== 'objects') bad('object only works with scope "objects"'); }
  const r = retime(p, { t0: a.t0 ?? w?.t0 ?? 0, t1: a.t1 ?? w?.t1 ?? p.duration, newDuration: a.newDuration, scale: a.scale, scope: a.object ? 'objects' : a.scope || 'all', object: a.object || null, ...(a.ripple !== undefined ? { ripple: a.ripple } : {}) });
  return { project: p, retimed: r };
}

export const FIXES = ['lengthen', 'reduce_sweep', 'soften', 'allow_overlimit', 'slow_prop'];
/** One suggested fix of the check, applied. */
export function applyFix(project, { how, t, object, amount }) {
  let p = normalizeProject(project);
  const move = () => { const l = movesOf(p); if (!l.length) bad('There is no camera move in this project. Use studio_fit_to_rig for ordinary keys'); return t === undefined ? l[0] : l.find(m => t >= m.key.t - 0.03 && t <= m.end.t + 0.03) || bad(`There is no camera move at ${t}s (moves: ${l.map(m => `${m.key.t}–${m.end.t}s`).join(', ')})`); };
  const real = (k) => p.keyframes.find(x => x === k || x.t === k.t);
  if (how === 'lengthen' || how === 'reduce_sweep' || how === 'soften') {
    const m = move(), lim = limitsFor(p, rigAt(p, m.key.t + 0.01).rigDef), pr = m.compiled.profile, deg = Math.min(lim.maxDegPerS, pr.maxDegPerS || Infinity), spd = Math.min(lim.maxSpeed, pr.maxSpeed || Infinity), min = m.compiled.minDuration(deg, spd), have = m.end.t - m.key.t;
    const limits = (k) => { k.move ||= { type: 'path', aimMode: 'turn', profile: { type: 'smooth' } }; Object.assign(k.move.profile, { maxDegPerS: deg, maxSpeed: spd }); };
    if (how === 'soften') { if (min > have + 0.005) bad(`That is not enough: the move needs at least ${min.toFixed(2)}s and has ${r3(have)}s. Use how: "lengthen" or "reduce_sweep"`); limits(real(m.key)); return { project: p, fixed: `The speed is limited to ${deg}°/s and ${spd}m/s` }; }
    if (how === 'lengthen') {
      const want = amount ?? Math.ceil(min * 100) / 100; if (want <= have) { limits(real(m.key)); return { project: p, fixed: 'It already fits; only the speed limit was set' }; }
      const r = retime(p, { t0: m.key.t, t1: m.end.t, newDuration: want, scope: 'all' }); limits(p.keyframes.find(k => Math.abs(k.t - m.key.t) < 2e-3)); syncMoveKeys(p);
      return { project: p, fixed: `The move is now ${r3(want)}s instead of ${r3(have)}s; props, notes and markers moved along`, duration: r.duration };
    }
    if (!['orbit', 'arc', 'whip_pan'].includes(m.compiled.type)) bad('Only an orbit, arc or whip pan has a sweep to reduce. Use how: "lengthen"');
    const f = amount ? amount / Math.abs(m.compiled.sweep) : clamp(have / min, 0.1, 1), at = compileMove(p, m.keys, m.start), k0 = real(m.key), k1 = real(m.end), T = m.end.t - m.key.t;
    // the pose the gesture passes after that part of the sweep becomes its end
    let lo = 0, hi = T; for (let i = 0; i < 30; i++) { const x = (lo + hi) / 2; if (at.progress(x) < f) lo = x; else hi = x; } const s = at.at(m.key.t + lo);
    Object.assign(k1, { pos: s.pos.map(r4), aim: s.aim.map(r4), lens: +s.lens.toFixed(2) }); k0.move.sweep = r3(m.compiled.sweep * f);
    p.keyframes = p.keyframes.filter(k => !(k.through && k.t > k0.t && k.t < k1.t)); limits(k0); syncMoveKeys(p);
    return { project: p, fixed: `The sweep is now ${Math.round(Math.abs(m.compiled.sweep * f))}° instead of ${Math.round(Math.abs(m.compiled.sweep))}°. The end pose moved with it` };
  }
  if (how === 'allow_overlimit') {
    const ks = p.keyframes.filter(k => !k.through), k = t === undefined ? (movesOf(p)[0] ? real(movesOf(p)[0].key) : ks[0]) : ks.filter(x => x.t <= t + 0.03).at(-1) || ks[0];
    k.allowOverLimit = true; return { project: p, fixed: `From the key at ${k.t}s the rig limits are only a note now: good for an AI shot, not for a real rig` };
  }
  if (!object) bad(`how "${how}" needs object`);
  const o = byId(p, object);
  const d = runPhysicsAudit(p).details.find(x => x.type === 'prop_too_fast' && x.objectId === o.id && (t === undefined || Math.abs(x.t - t) < 0.3)); if (!d) bad(`"${o.name}" does not move too fast${t === undefined ? '' : ` near ${t}s`}`);
  const want = amount ?? Math.max(d.suggestedSeconds, 0.1), ks = o.keyframes, i = ks.findIndex(k => Math.abs(k.t - d.segment[0]) < 1e-3), b = ks.find(k => Math.abs(k.t - d.segment[1]) < 1e-3), add = want - (b.t - ks[i].t);
  // one flowing movement: the keys passed at speed in between made it stop and start
  const between = ks.splice(i + 1, ks.indexOf(b) - i - 1).length; ks[i].easing = i === 0 || len3(sub3(ks[i].pos || b.pos, ks[i - 1].pos || b.pos)) > 0.05 ? 'ease_out' : 'ease';
  if (add > 1e-3) { const room = storyAt(p, p.duration) - ks.at(-1).t; for (const k of ks.slice(i + 1)) k.t = r3(Math.min(k.t + add, k.t + Math.max(add, room))); const end = storyAt(p, p.duration); if (ks.at(-1).t > end + 1e-3) { const over = ks.at(-1).t - end, base = b.t, span = ks.at(-1).t - base; if (span <= over) bad(`There is no room for ${r3(want)}s before the take ends. Make the take longer first`); for (const k of ks.slice(i + 1)) k.t = r3(base + (k.t - base) * (span - over) / span); } }
  return { project: p, fixed: `"${o.name}" now takes ${r3(b.t - ks[i].t)}s there and slows down into the point${between ? `; ${between} in-between key${between > 1 ? 's were' : ' was'} joined into that one movement` : ''}; its later keys moved along` };
}

// ---------------------------------------------------------------------------
// Props: actions, and camfix for objects
// ---------------------------------------------------------------------------
const newId = (p, kind) => { let n = 1; while ((p.actions || []).some(a => a.id === `${kind}_${n}`)) n++; return `${kind}_${n}`; };
const USES = {
  hold: ['by', 'pose'], catch: ['by', 'from', 'flightTime', 'pose', 'spin', 'endFacing'], toss: ['from', 'to', 'flightTime', 'apexHeight', 'spin', 'endFacing', 'hang'], throw: ['from', 'to', 'flightTime', 'apexHeight', 'spin', 'endFacing', 'hang'],
  hand_off: ['from', 'to'], place: ['to'], drop: [], spin_reveal: ['spin', 'endFacing'], float: ['height'], face_camera: ['maxTurnRate', 'weight', 'blend', 'offset'], face_object: ['target', 'maxTurnRate', 'weight', 'blend', 'offset'], keep_upright: ['weight', 'blend'], spin: ['spin'] };
export const ACTION_FIELDS = USES;
export function setActions(project, { actions = [], remove = [], replace = false } = {}) {
  const p = normalizeProject(project); let list = replace ? [] : [...(p.actions || [])];
  for (const id of remove) { const n = list.length; list = list.filter(a => a.id !== id); if (list.length === n) bad(`There is no action "${id}" (actions: ${list.map(a => a.id).join(', ') || 'none'})`); }
  const set = [];
  for (const raw of actions) {
    const a = { ...(raw.id ? list.find(x => x.id === raw.id) || {} : {}), ...clone(raw) };
    if (!ACTION_KINDS.includes(a.action)) bad(`action "${a.action}" does not exist (use ${ACTION_KINDS.join(', ')})`);
    const o = a.object ? byId(p, a.object) : bad(`${a.action}: say which object`), at = `${a.action} of "${o.id}"`;
    if (o.kind === 'pill' && !RULES.includes(a.action)) bad(`${at}: "${o.name}" is a person; actions move props. Use object keys for people`);
    for (const f of Object.keys(raw)) if (!['id', 'action', 'object', 't0', 't1'].includes(f) && !USES[a.action].includes(f)) bad(`${f} has no effect on ${a.action} (it uses: t0, t1, ${USES[a.action].join(', ')})`);
    a.t0 ??= 0; if (a.t1 !== undefined && a.t1 <= a.t0) bad(`${at}: t1 must be after t0`); if (a.t0 > p.duration) bad(`${at}: ${a.t0}s is after the end of the take (${p.duration}s)`);
    const hand = (r, f) => { const h = handRef(p, r); if (!h) bad(`${at}: ${f} "${r}" is not a hand. Use a person's id and the hand, e.g. "${p.objects.find(x => x.kind === 'pill')?.id || 'person'}.hand_L"`); return `${h.person.id}.hand_${h.side}`; };
    for (const f of ['by']) if (a[f]) a[f] = hand(a[f], f);
    for (const f of ['from', 'to']) { if (typeof a[f] === 'string') a[f] = handRef(p, a[f]) ? { attach: a[f] } : { on: a[f] }; if (a[f]?.attach) a[f].attach = hand(a[f].attach, `${f}.attach`); if (a[f]?.on) byId(p, a[f].on); }
    if (['hold', 'catch'].includes(a.action) && !a.by) bad(`${at} needs by: the hand, e.g. "woman.hand_L"`);
    if (a.action === 'hand_off' && !a.to?.attach) bad(`${at} needs to: { attach: "person.hand_L" }`);
    if (a.action === 'face_object') point(p, a.target ?? bad(`${at} needs target`), 0, 'target');
    if (a.endFacing && a.endFacing !== 'camera') point(p, a.endFacing, 0, 'endFacing');
    a.id ||= newId(p, a.action); list = list.filter(x => x.id !== a.id).concat(a); set.push(a.id);
  }
  list.sort((x, y) => x.t0 - y.t0); if (list.length) p.actions = list; else delete p.actions;
  return { project: p, set, ...actionReport(p) };
}
/** What the actions really do, in words and in numbers. */
export function actionReport(p) {
  evaluateClocks(p, 0);
  const solved = solvedActions(p).map(a => ({ id: a.id, action: a.action, object: a.object, t0: r3(a.t0), ...(a.t1 !== undefined ? { t1: r3(a.t1) } : {}), ...(a.flightTime ? { flightTime: a.flightTime } : {}), ...(a.apexHeight ? { apexHeight: a.apexHeight } : {}), ...(a.releaseSpeed ? { releaseSpeedMps: a.releaseSpeed } : {}), ...(a.landing ? { lands: a.landing } : {}) }));
  return { actions: solved, inWords: describeActions(p).map(d => `${r3(d.t0)}s: ${d.text}`), inHand: heldSpans(p).map(h => `${h.object}: ${h.hand.person.id}.hand_${h.hand.side} ${r3(h.t0)}–${r3(Math.min(h.t1, p.duration))}s`), ...(actionProblems(p).length ? { problems: actionProblems(p).map(x => x.text) } : {}) };
}

export const OBJFIX_OPS = ['nudge', 'turn', 'scale', 'shift_keys', 'copy_keys', 'mirror_keys', 'pivot', 'face_camera', 'face_object', 'keep_upright', 'spin', 'remove_rules'];
export function objfix(project, a) {
  let p = normalizeProject(project); const o = byId(p, a.object), st = (t) => storyAt(p, clamp(t, 0, p.duration));
  const ranged = a.t !== undefined || a.t0 !== undefined || a.t1 !== undefined, t0 = a.t ?? a.t0 ?? 0, t1 = a.t ?? a.t1 ?? p.duration;
  if (RULES.includes(a.op)) {
    const r = setActions(p, { actions: [{ action: a.op, object: o.id, t0: a.t0 ?? 0, ...(a.t1 !== undefined ? { t1: a.t1 } : {}), ...(a.maxTurnRate ? { maxTurnRate: a.maxTurnRate } : {}), ...(a.target ? { target: a.target } : {}), ...(a.weight !== undefined ? { weight: a.weight } : {}), ...(a.op === 'spin' ? { spin: { axis: a.axis || 'y', turns: a.turns ?? 1 } } : {}), ...(a.op === 'idle' && a.amount ? { amount: a.amount } : {}) }] });
    return r;
  }
  if (a.op === 'remove_rules') { const n = (p.actions || []).length; p.actions = (p.actions || []).filter(x => !(x.object === o.id && RULES.includes(x.action))); const gone = n - p.actions.length; if (!p.actions.length) delete p.actions; return { project: p, changed: `${gone} rules removed` }; }
  if (a.op === 'pivot') { const f = { base: 0, middle: 0.5, center: 0.5, top: 1 }[a.pivot] ?? a.pivot; if (!(f >= 0 && f <= 1)) bad('pivot: base, middle, top, or a number from 0 (base) to 1 (top)'); if (f === 0.5) delete o.pivot; else o.pivot = f; return { project: p, changed: `"${o.name}" now tips around ${f === 0 ? 'its base' : f === 1 ? 'its top' : `${Math.round(f * 100)}% of its height`}` }; }
  if (['shift_keys', 'copy_keys', 'mirror_keys'].includes(a.op)) {
    const ids = a.objects?.length ? a.objects : [o.id], out = [];
    for (const id of ids) {
      const x = byId(p, id), ks = (x.keyframes || []).filter(k => k.t >= st(t0) - 1e-3 && k.t <= st(t1) + 1e-3); if (!ks.length) bad(`"${id}" has no movement keys there`);
      if (a.op === 'shift_keys') { const d = a.by ?? bad('shift_keys needs by (seconds)'), move = a.ripple ? x.keyframes.filter(k => k.t >= ks[0].t) : ks; const others = x.keyframes.filter(k => !move.includes(k)); for (const k of move) { const n = r3(k.t + d); if (n < -1e-6 || others.some(q => Math.abs(q.t - n) < 2e-3)) bad(`"${id}": the key at ${k.t}s cannot move to ${n}s`); k.t = Math.max(0, n); } x.keyframes.sort((m, n) => m.t - n.t); out.push(`${id}: ${move.length} keys moved by ${d}s`); }
      else if (a.op === 'mirror_keys') { const ax = a.axis === 'z' ? 2 : 0, c = a.about ?? 0; for (const k of ks) { if (k.pos) k.pos[ax] = r4(2 * c - k.pos[ax]); if (k.rot) { k.rot[1] = r3(ax ? 180 - k.rot[1] : -k.rot[1]); k.rot[2] = r3(-k.rot[2]); } } out.push(`${id}: ${ks.length} keys mirrored`); }
      else { const to = byId(p, a.to ?? bad('copy_keys needs to: another object id')), d = a.by ?? 0, off = a.offset || [0, 0, 0]; startObjectKeys(to, p.duration); for (const k of ks) upsertObjectKey(to, { ...clone(k), t: r3(Math.max(0, k.t + d)), ...(k.pos ? { pos: k.pos.map((v, i) => r4(v + off[i])) } : {}) }, 1e-3); out.push(`${ks.length} keys copied to ${to.id}`); }
    }
    return { project: p, changed: out.join('; ') };
  }
  // nudge / turn / scale: the keys in the range, or the point at t
  if (isDriven(o) && (p.actions || []).some(x => x.object === o.id && !RULES.includes(x.action) && x.t0 <= st(t1))) bad(`"${o.name}" is moved by actions there (${p.actions.filter(x => x.object === o.id).map(x => x.id).join(', ')}). Change the action instead (studio_action)`);
  const keyed = hasKeyedChannel(o, a.op === 'nudge' ? 'pos' : a.op === 'turn' ? 'rot' : 'scale') || ranged || a.op === 'scale', cam = evaluateCameraAt(p, t0, false);
  const dir = (t) => {
    const s = evaluateObject(o, st(t), p.duration), c = evaluateCameraAt(p, t, false), q = s.pos, f = norm3(sub3(c.aim, c.pos)), R = norm3([-f[2], 0, f[0]]), flat = yawDir(sub3(c.pos, q)), y = s.rot[1] * Math.PI / 180, m = a.amount ?? bad(`${a.op} needs amount`);
    const D = { toward_camera: norm3(sub3(c.pos, q)), away_from_camera: norm3(sub3(q, c.pos)), up: [0, 1, 0], down: [0, -1, 0], screen_left: R.map(v => -v), screen_right: R, forward: [Math.sin(y), 0, Math.cos(y)], back: [-Math.sin(y), 0, -Math.cos(y)], own_left: [Math.cos(y), 0, -Math.sin(y)], own_right: [-Math.cos(y), 0, Math.sin(y)], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }[a.direction];
    if (!D) bad('nudge needs direction: toward_camera, away_from_camera, up, down, screen_left, screen_right, forward, back, own_left, own_right, x, y, z'); void flat; return D.map(v => v * m);
  };
  if (!keyed) {
    if (a.op === 'nudge') { const d = dir(0); o.posStart = o.posStart.map((v, i) => r4(v + d[i])); o.posEnd = o.posEnd.map((v, i) => r4(v + d[i])); }
    else { if ((a.axis || 'y') !== 'y') { upsertObjectKey(o, { t: 0, rot: turned(evaluateObject(o, 0, p.duration).rot, a) }, 1e-3); } else o.rotY = r4((o.rotY || 0) + (a.amount ?? bad('turn needs amount (degrees)')) * Math.PI / 180); }
    return { project: p, changed: `"${o.name}" ${a.op === 'nudge' ? 'moved' : 'turned'} for the whole take` };
  }
  const ch = a.op === 'nudge' ? 'pos' : a.op === 'turn' ? 'rot' : 'scale', patch = (t) => { const s = evaluateObject(o, st(t), p.duration); return ch === 'pos' ? s.pos.map((v, i) => r4(v + dir(t)[i])) : ch === 'rot' ? turned(s.rot, a) : r4(s.scale * (a.amount > 0 ? a.amount : bad('scale needs amount above 0'))); };
  const here = (o.keyframes || []).filter(k => k[ch] !== undefined && k.t >= st(t0) - 1e-3 && k.t <= st(t1) + 1e-3).map(k => k.t), times = here.length ? here : [st(t0)];
  const vals = times.map(t => [t, patch(t)]); if (ch === 'pos') startObjectKeys(o, p.duration);
  for (const [t, v] of vals) upsertObjectKey(o, { t: r3(t), [ch]: v }, halfFrame(p)); void cam;
  return { project: p, changed: `"${o.name}": ${vals.length} movement key${vals.length > 1 ? 's' : ''} changed at ${vals.map(v => `${r3(v[0])}s`).join(', ')}`, peakSpeedMps: r3(Math.max(...Array.from({ length: 49 }, (_, i) => objectSpeedAt(p, o, p.duration * i / 48)))) };
}
const turned = (rot, a) => { const i = { x: 0, tilt: 0, y: 1, turn: 1, z: 2, roll: 2 }[a.axis || 'y']; if (i === undefined) bad('axis: x (tilt), y (turn) or z (roll)'); return rot.map((v, j) => r3(j === i ? v + (a.amount ?? bad('turn needs amount (degrees)')) : v)); };

// ---------------------------------------------------------------------------
// Match a still, place by words
// ---------------------------------------------------------------------------
function writeKey(p, t, cam, keepEasing = true) {
  const shot = shotAt(p, t), near = p.keyframes.filter(k => inShot(shot)(k) && Math.abs(k.t - t) <= halfFrame(p))[0], now = evaluateCameraAt(p, t, false);
  const v = { pos: cam.pos.map(r4), aim: cam.aim.map(r4), lens: cam.lens, ...(cam.roll !== undefined ? { roll: cam.roll } : {}) };
  if (near) { Object.assign(near, v); delete near.through; } else p.keyframes.push({ t: r3(t), aperture: +now.aperture.toFixed(2), roll: 0, focusDist: null, easing: keepEasing ? 'ease' : 'catmull', ...v });
  p.keyframes.sort((a, b) => a.t - b.t); syncMoveKeys(p);
}
export function matchFrame(project, a) {
  let p = normalizeProject(project); const c = a.constraints || {}, still = a.image ? (p.stills || []).find(s => s.name.toLowerCase() === a.image.toLowerCase()) || bad(`There is no still "${a.image}" (stills: ${(p.stills || []).map(s => s.name).join(', ') || 'none'}). Add it with studio_set_stills`) : null;
  const t = a.t ?? still?.t ?? 0, targets = a.targets?.length ? a.targets : still?.targets?.length ? still.targets : bad('match_frame needs targets: what should be where, in % of the frame');
  for (const g of targets) { if (!g.object && !g.point) bad('Every target needs object or point'); if (g.object) point(p, g.object, storyAt(p, t), 'target'); if (g.x == null && g.y == null && g.heightPct == null) bad(`The target "${g.object || g.point}" needs x, y or heightPct`); }
  const face = c.mustSeeFace === true ? (p.objects.find(o => o.kind === 'pill')?.id ?? bad('mustSeeFace: there is no person in the scene')) : c.mustSeeFace || undefined;
  const arr = (v, slack) => (v === undefined ? undefined : Array.isArray(v) ? v : [v - slack, v + slack]);
  const opts = { camHeight: arr(c.camHeight, 0.05), distance: arr(c.distance, 0.05), side: c.side, mustSeeFace: face, lens: c.lens };
  let r = solveFraming(p, t, targets, opts), movedProp = null;
  const prop = targets.find(g => g.object && p.objects.some(o => o.id === g.object && o.kind !== 'pill')), may = a.moveProp !== false && prop && (a.moveProp || targets.length > 1);
  if (!r.ok && may) {   // the picture cannot be made with the prop where it is: let it move too, within reach
    const person = p.objects.find(o => o.kind === 'pill'), reach = c.reach || (person ? `${person.id}.hand_${evaluateObject(byId(p, prop.object), storyAt(p, t), p.duration).pos[0] - evaluateObject(person, storyAt(p, t), p.duration).pos[0] >= 0 ? 'L' : 'R'}` : undefined);
    if (reach && !handRef(p, reach)) bad(`reach "${reach}" is not a hand (e.g. "woman.hand_L")`);
    const q = solveFraming(p, t, targets, { ...opts, moveProp: a.moveProp && a.moveProp !== true ? a.moveProp : prop.object, reach });
    if (q.worst < r.worst - 0.2) { r = q; movedProp = q.prop; }
  }
  if (movedProp) {
    const o = byId(p, movedProp.id), st = storyAt(p, t), s = evaluateObject(o, st, p.duration), pos = s.pos.map((v, i) => r4(v + movedProp.moveBy[i]));
    if (isDriven(o) && p.actions.some(x => x.object === o.id && !RULES.includes(x.action))) movedProp.note = 'The prop is moved by an action here, so it was NOT moved. Set the action so that it passes this place';
    else if (hasKeyedChannel(o, 'pos')) upsertObjectKey(o, { t: r3(st), pos }, halfFrame(p)); else { o.posEnd = o.posEnd.map((v, i) => r4(v + movedProp.moveBy[i])); o.posStart = pos.map((v, i) => (t < 1e-3 ? v : r4(o.posStart[i] + movedProp.moveBy[i]))); }
    movedProp.pos = pos;
  }
  if (a.apply !== false) { writeKey(p, t, { ...r.camera, roll: 0 }); if (still) still.targets = clone(targets); } else p = normalizeProject(project);
  if (a.savePose) p.poses = (p.poses || []).filter(x => x.name !== a.savePose).concat({ name: a.savePose, ...r.camera, aperture: 2.8, roll: 0 });
  return { project: p, t: r3(t), camera: r.camera, matched: r.errors.map(e => `${e.target}: ${[e.wantedX != null ? `${e.x}% across (wanted ${e.wantedX})` : '', e.wantedY != null ? `${e.y}% down (wanted ${e.wantedY})` : '', e.wantedHeightPct ? `${e.heightPct}% tall (wanted ${e.wantedHeightPct})` : ''].filter(Boolean).join(', ')}`),
    worstErrorPct: r.worst, withinTwoPercent: r.worst <= 2, constraintsMet: r.constraintsMet, ...(movedProp ? { prop: movedProp } : {}), ...(r.ok ? {} : { advice: 'No camera meets every target and rule. Loosen camHeight or side, let the lens move with constraints.lens: [24, 70], or let the prop move with moveProp' }) };
}

export function placeIt(project, a) {
  const p = normalizeProject(project), t = a.t ?? 0, st = storyAt(p, t);
  if (a.place === undefined || a.place === 'camera') {
    for (const f of ['on', 'over', 'rel']) for (const r of [].concat(a[f] ?? [])) point(p, r, st, f);
    const cam = placeCamera(p, t, a); if (a.apply !== false) writeKey(p, t, cam);
    if (a.savePose) p.poses = (p.poses || []).filter(x => x.name !== a.savePose).concat({ name: a.savePose, ...cam, aperture: 2.8 });
    return { project: p, t: r3(t), camera: cam };
  }
  const o = byId(p, a.place);
  if (!a.rel && (a.across != null || a.tall != null || a.wide != null)) {   // by the picture: where and how big, camera unchanged
    if (a.tall == null && a.wide == null) bad('Placing an object in the picture needs tall or wide (% of the frame) as well as across');
    const r = placeInFrame(p, o, t, { across: a.across ?? 50, tall: a.tall ?? null, wide: a.wide ?? null }), pos = r.pos.map(r4);
    if (isDriven(o) || hasKeyedChannel(o, 'pos')) upsertObjectKey(o, { t: r3(st), pos }, halfFrame(p)); else { const d = sub3(pos, o.posStart); o.posStart = pos; o.posEnd = o.posEnd.map((v, i) => r4(v + d[i])); }
    if (!r.reached) bad(`"${o.name}" cannot be ${a.tall != null ? `${a.tall}% tall` : `${a.wide}% wide`} at ${a.across ?? 50}% across from this camera (closest: ${r.across}% across, ${r.tall}% tall, ${r.wide}% wide). Something that big has to sit nearer the middle of the frame, or move the camera instead (studio_match_frame)`);
    return { project: p, placed: `"${o.name}" now sits ${r.across}% across, ${r.down}% down, ${r.tall}% of the frame height, ${r.wide}% of its width (camera unchanged)`, frame: { across: r.across, down: r.down, tall: r.tall, wide: r.wide } };
  }
  if (!a.rel) bad('Placing an object needs rel (what it is placed next to, on, or in front of), or across with tall / wide to place it in the picture');
  const base = point(p, a.rel, st, 'rel'), ref = byId(p, String(a.rel).split('.')[0]), s = evaluateObject(ref, st, p.duration), on = /\.(top|roof|bonnet)$/.test(a.rel) && !a.side;
  let pos;
  if (on) pos = [...base];
  else { const yaw = (s.rot[1] + ({ front: 0, 'front-left': 45, left: 90, 'back-left': 135, back: 180, 'back-right': -135, right: -90, 'front-right': -45 }[a.side || 'front'] ?? bad(`side "${a.side}" does not exist`))) * Math.PI / 180, d = a.distance ?? (Math.max(ref.size[0], ref.size[2]) + Math.max(o.size[0], o.size[2])) / 2 + 0.3; pos = [base[0] + Math.sin(yaw) * d, typeof a.height === 'number' ? a.height : String(a.rel).includes('.') ? base[1] - o.size[1] / 2 : s.pos[1], base[2] + Math.cos(yaw) * d]; }
  pos = pos.map(r4);
  if (isDriven(o) || hasKeyedChannel(o, 'pos')) { if (a.t === undefined) bad(`"${o.name}" is animated: say at which time with t`); upsertObjectKey(o, { t: r3(st), pos }, halfFrame(p)); } else { const d = sub3(pos, o.posStart); o.posStart = pos; o.posEnd = o.posEnd.map((v, i) => r4(v + d[i])); }
  if (a.facing) { const q = a.facing === 'camera' ? evaluateCameraAt(p, t, false).pos : point(p, a.facing, st, 'facing'), y = Math.atan2(q[0] - pos[0], q[2] - pos[2]); if (hasKeyedChannel(o, 'rot')) upsertObjectKey(o, { t: r3(st), rot: [0, r3(y * 180 / Math.PI), 0] }, halfFrame(p)); else o.rotY = r4(y); }
  return { project: p, placed: `"${o.name}" stands at [${pos.join(', ')}]${a.facing ? `, facing ${a.facing === 'camera' ? 'the camera' : a.facing}` : ''}` };
}

// ---------------------------------------------------------------------------
// Curves
// ---------------------------------------------------------------------------
const EASE_NAMES = ['linear', 'ease', 'ease_in', 'ease_out', 'early', 'late'];
export const CURVE_CHANNELS = ['speed', 'pos', 'aim', 'lens', 'roll', 'rot', 'scale', 'opacity', 'emission', 'angle', 'radius', 'height'];
/** How one channel goes from a key to the next. channel 'speed' = the one speed curve of a whole camera move. */
export function setCurve(project, { channel, t = 0, object, curve, preset }) {
  const p = normalizeProject(project); if ((curve === undefined) === (preset === undefined)) bad('Give curve or preset, one of the two');
  if (curve !== undefined && !validCurve(curve)) bad('curve: [x1, y1, x2, y2] handles (x between 0 and 1), or points [[0, 0], …, [1, 1]] with rising times');
  if (object) {
    const o = byId(p, object); if (!['pos', 'rot', 'scale', 'opacity', 'emission'].includes(channel)) bad(`Objects have the channels pos, rot, scale, opacity, emission (not "${channel}")`);
    const ks = (o.keyframes || []).filter(k => k[channel] !== undefined), k = ks.filter(x => x.t <= storyAt(p, t) + 0.02).at(-1); if (!k || k === ks.at(-1)) bad(`"${object}" has no ${channel} movement that starts at or before ${t}s`);
    if (preset === 'none') { if (k.ease) { delete k.ease[channel]; if (!Object.keys(k.ease).length) delete k.ease; } } else k.ease = { ...(k.ease || {}), [channel]: curve ?? preset };
    return { project: p, set: `${object} ${channel} from ${k.t}s` };
  }
  const shot = shotAt(p, t), ks = p.keyframes.filter(inShot(shot)), k = ks.filter(x => !x.through && x.t <= t + 0.02).at(-1); if (!k || k === ks.at(-1)) bad(`No camera movement starts at or before ${t}s`);
  if (channel === 'speed') {
    const span = spansOf(ks).find(s => s.keys[0] === k);
    if (preset !== undefined && !PROFILE_TYPES.includes(preset)) bad(`Speed presets: ${PROFILE_TYPES.filter(x => x !== 'custom').join(', ')}`);
    if (k.move || span) { k.move ||= { type: 'path', aimMode: 'points', profile: {} }; k.move.profile = curve ? { type: 'custom', curve } : { type: preset }; } else { k.easing = curve ? 'custom' : { smooth: 'ease', s_curve: 'ease', trapezoid: 'ease' }[preset] || preset; if (curve) k.curve = curve; else delete k.curve; delete k.snap; }
  } else if (['angle', 'radius', 'height'].includes(channel)) { if (!['orbit', 'arc'].includes(k.move?.type)) bad(`${channel} is a channel of an orbit or arc; there is none at ${t}s`); const e = { ...(k.move.ease || {}) }; if (preset === 'none') delete e[channel]; else e[channel] = curve ?? preset; if (Object.keys(e).length) k.move.ease = e; else delete k.move.ease; }
  else { if (!['pos', 'aim', 'lens', 'roll'].includes(channel)) bad(`The camera has the channels speed, pos, aim, lens, roll, and angle, radius, height on an orbit`); if (k.move && ['pos', 'aim'].includes(channel)) bad(`Inside a move, ${channel} follows the one speed curve. Change channel "speed"${k.move.pivot ? ', or angle / radius / height' : ''}`); const e = { ...(k.ease || {}) }; if (preset === 'none') delete e[channel]; else e[channel] = curve ?? preset; if (Object.keys(e).length) k.ease = e; else delete k.ease; }
  if (preset !== undefined && preset !== 'none' && channel !== 'speed' && !EASE_NAMES.includes(preset)) bad(`Presets: ${EASE_NAMES.join(', ')}, none`);
  syncMoveKeys(p);
  return { project: p, set: `${channel} from ${k.t}s` };
}

/** Samples for graphs: camera speed, turning, distance, lens, focus… and any object. */
export function getCurves(project, { t0 = 0, t1, samples = 25, object } = {}) {
  const p = normalizeProject(project), end = t1 ?? p.duration, n = clamp(Math.round(samples), 2, 240), ts = Array.from({ length: n }, (_, i) => r3(t0 + (end - t0) * i / (n - 1))), rows = {}, put = (k, v) => (rows[k] ||= []).push(v);
  if (object) { const o = byId(p, object); for (const t of ts) { const s = evaluateObject(o, storyAt(p, t), p.duration); s.pos.forEach((v, i) => put(`pos_${'xyz'[i]}`, r3(v))); s.rot.forEach((v, i) => put(`rot_${'xyz'[i]}`, +v.toFixed(1))); put('speedMps', +objectSpeedAt(p, o, t).toFixed(2)); if (s.scale !== 1) put('scale', r3(s.scale)); } return { t: ts, ...rows }; }
  const fine = []; for (const s of [0, ...activeCuts(p)].map((c, i, l) => [c, l[i + 1] ?? p.duration])) peakMotion(p, s[0], s[1], (t, spd, rot, spin) => fine.push([t, spd, Math.max(rot, spin)]));
  const subj = p.objects.find(o => o.id === p.trackedSubject) || p.objects.find(isHero), peakIn = (t, i) => { const w = (end - t0) / (n - 1) / 2, f = fine.filter(x => Math.abs(x[0] - t) <= Math.max(w, 1 / 48)); return f.length ? Math.max(...f.map(x => x[i])) : 0; };
  for (const t of ts) { const s = evaluateCameraAt(p, t, false); put('speedMps', +peakIn(t, 1).toFixed(2)); put('turnDegPerS', Math.round(peakIn(t, 2))); if (subj) put('distance', +subjectDistance(p, subj, s).toFixed(2)); s.pos.forEach((v, i) => put(`pos_${'xyz'[i]}`, r3(v))); put('lens', +s.lens.toFixed(1)); put('focus', +s.focusDist.toFixed(2)); put('roll', +s.roll.toFixed(1)); }
  const lim = limitsFor(p, rigAt(p, t0 + 0.01).rigDef);
  return { t: ts, ...rows, limits: { speedMps: lim.maxSpeed, turnDegPerS: lim.maxDegPerS, rig: lim.name }, peaks: { speedMps: +Math.max(...fine.filter(x => x[0] >= t0 && x[0] <= end).map(x => x[1])).toFixed(2), turnDegPerS: Math.round(Math.max(...fine.filter(x => x[0] >= t0 && x[0] <= end).map(x => x[2]))) } };
}
export { projector };
export { MOVE_TYPES } from './moves.js';
export { PROFILE_TYPES } from './profiles.js';
export { ACTION_KINDS } from './actions.js';
export { SIDE_NAMES as SIDES, SHOT_SIZES, ANGLES } from './framing.js';
