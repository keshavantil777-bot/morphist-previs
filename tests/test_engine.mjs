#!/usr/bin/env node
// The engine on its own: no server, no MCP, no browser, no Three.js. Imports only the pure modules in public/ (plain ES modules),
// so a project that reuses them unchanged can run this file on its own copy:   ENGINE_DIR=path/to/engine node test_engine.mjs
// It covers what the window and Claude both rely on: speed feels, camera paths, the camera check, per-shot sets, framing,
// matching a still, hand actions, the built-in moves, the prompt, and that repairProject leaves sound projects alone.
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DIR = path.resolve(process.env.ENGINE_DIR || path.join(HERE, '..', 'public'));
const load = (f) => import(pathToFileURL(path.join(DIR, f)).href);

const { evaluateCameraAt, runPhysicsAudit, applyBuiltInMoveTo, movesOf } = await load('camera_engine.js');
const { repairProject, syncShotSets, createStarterScene, CAMERA_MOVES } = await load('presets.js');
const { makeProfile } = await load('profiles.js');
const { cameraMove, placeIt, matchFrame, setActions } = await load('shot_tools.js');
const { checkFraming } = await load('framing.js');
const { evaluateObject } = await load('object_engine.js');
const { anchorPoint } = await load('actions.js');
const { compilePrompt } = await load('prompt_compiler.js');
const { KITS } = await load('kits.js');

// ── tiny self-contained runner (no harness, so this file can be copied alone) ──
let passed = 0, failed = 0;
const assert = (ok, msg) => { if (!ok) throw new Error(msg || 'assertion failed'); };
async function step(name, fn) {
  try { const note = await fn(); passed++; console.log(`  ✓ ${name}${note ? `  — ${note}` : ''}`); }
  catch (e) { failed++; console.log(`  ✗ ${name}\n      ${e.message}`); }
}

const len = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
const speedAt = (p, t, h = 1 / 96) => len(evaluateCameraAt(p, t - h, false).pos, evaluateCameraAt(p, t + h, false).pos) / (2 * h);
const peak = (p, t0, t1) => Math.max(...Array.from({ length: 120 }, (_, i) => speedAt(p, t0 + 0.03 + (t1 - t0 - 0.06) * i / 119)));
const AIM = [0, 1, 0], A = [-4, 1.5, 4], B = [0, 1.5, 8], C = [4, 1.5, 4];
const cam = (t, pos, easing = 'catmull', aim = AIM) => ({ t, pos, aim, lens: 35, roll: 0, aperture: 4, focusDist: null, easing });
const scene = (o = {}) => repairProject(structuredClone({ version: 1, name: 'Engine', fps: 24, duration: 4, aspect: '16:9', look: 'hybrid', sensor: 'full_frame',
  shutterAngle: 180, dofEnabled: true, autoFocus: true, rig: 'gimbal', trackedSubject: null, cuts: [], markers: [], notes: [], timeWarps: [], rigRegions: [],
  keyframes: [cam(0, A), cam(4, C)],
  objects: [{ id: 'man', kind: 'pill', name: 'Man', size: [0.5, 1.8, 0.35], color: '#c96a5b', posStart: [-9, 0, -6], posEnd: [-9, 0, -6], rotY: 0, facingDot: true },
    { id: 'bmw', kind: 'vehicle', name: 'BMW', size: [1.85, 1.4, 4.7], color: '#5d7ea3', posStart: [0, 0, 0], posEnd: [0, 0, 0], rotY: 0 }], ...o }));
const visibleAt = (p, id, t) => evaluateObject(p.objects.find(o => o.id === id), t, p.duration).visible !== false;

console.log(`test_engine — engine in ${DIR}`);

await step('1 speed feels keep their own shapes', () => {
  const at = (n, x) => makeProfile(n, 1)(x);
  const snapStill = at('robo_snap', 0.75) > 0.995, whip = at('whip', 0.4) > 0.99, slow = at('slow_fast_stop', 0.4) < 0.1;
  const hit = Math.max(...Array.from({ length: 101 }, (_, i) => at('hit_and_settle', i / 100))), smooth = at('smooth', 0.5);
  assert(snapStill && whip && slow && hit > 1.03 && Math.abs(smooth - 0.5) < 0.05, JSON.stringify({ snapStill, whip, slow, hit, smooth }));
  for (const n of ['smooth', 'robo_snap', 'whip', 'slow_fast_stop', 'linear', 'ease_in', 'ease_out']) assert(Math.abs(at(n, 0)) < 1e-6 && Math.abs(at(n, 1) - 1) < 1e-3, `${n} must run 0 → 1`);
  return `hit and settle swings ${((hit - 1) * 100).toFixed(0)} % past the mark`;
});

await step('2 a robot snap is a hard burst, then still at the mark', () => {
  const p = cameraMove(scene(), { type: 'path', t0: 0, t1: 3, from: { pos: A, aim: AIM }, to: { pos: C, aim: AIM }, profile: 'robo_snap', allowOverLimit: true }).project;
  const ratio = peak(p, 0, 3) / (len(A, C) / 3);
  assert(ratio > 2.2, `peak only ${ratio.toFixed(2)}× the average speed`);
  assert(speedAt(p, 2.6) < 0.05 && len(evaluateCameraAt(p, 2.6, false).pos, C) < 0.02, 'not still at the mark in the last part');
  return `peak ${ratio.toFixed(1)}× the average`;
});

await step('3 through points bend the path and never stop the camera; only positions is enough', () => {
  const p = cameraMove(scene(), { type: 'path', t0: 0, t1: 3, from: { pos: A }, to: { pos: C }, through: [{ pos: B }] }).project;
  let best = { d: 1e9, t: 0 }; for (let t = 0.02; t < 3; t += 0.01) { const d = len(evaluateCameraAt(p, t, false).pos, B); if (d < best.d) best = { d, t }; }
  assert(best.d < 0.15, `misses B by ${best.d.toFixed(2)} m`);
  assert(speedAt(p, best.t) > 0.5 * peak(p, 0, 3), `slows to ${speedAt(p, best.t).toFixed(2)} m/s at B`);
  assert(movesOf(p).length === 1, `${movesOf(p).length} moves instead of one`);
  const many = cameraMove(scene(), { type: 'path', t0: 0, t1: 3, from: { pos: A }, to: { pos: C }, through: [1, 2, 3, 4].map(i => ({ pos: [-4 + i * 1.6, 1.5, 6] })) });
  assert(/1–3/.test(many.note || ''), 'no note about too many through points');
  return `passes B at ${speedAt(p, best.t).toFixed(1)} m/s`;
});

await step('4 with nobody followed, the check names what the shot frames (a car too)', () => {
  const a = runPhysicsAudit(scene({ keyframes: [cam(0, [0, 1.2, 7], 'catmull', [0, 0.7, 0]), cam(4, [1, 1.2, 6], 'catmull', [0, 0.7, 0])] }));
  assert(a.shots[0].subject === 'BMW', `subject is ${a.shots[0].subject}`);
  return 'shot 1 is about BMW';
});

await step('5 short montage shots are a note, not a fault', () => {
  const a = runPhysicsAudit(scene({ duration: 2, cuts: [0.5, 1, 1.5], keyframes: [cam(0, A), cam(0.5, B), cam(1, C), cam(1.5, A), cam(2, B)] }));
  assert(!a.details.some(d => d.type === 'shot_length'), a.issues.join(' | '));
  assert(a.notes.some(n => n.type === 'montage_cuts'), 'no montage note');
});

await step('6 limits raised for the whole take are named, with the way back', () => {
  const a = runPhysicsAudit(scene({ rigLimits: { maxSpeed: 40, maxDegPerS: 900 } })), d = a.details.find(x => x.type === 'limits_raised');
  assert(d?.fix, 'not named, or no fix');
});

await step('7 a camera that flies through a car is caught, and the fix passes beside it', () => {
  const a = runPhysicsAudit(scene({ keyframes: [cam(0, [0, 0.8, 8], 'catmull', [0, 0.8, -8]), cam(3, [0, 0.8, -8], 'catmull', [0, 0.8, -20]), cam(4, [0, 0.8, -9], 'catmull', [0, 0.8, -20])] }));
  const d = a.details.find(x => x.type === 'path_through' || x.type === 'camera_inside');
  assert(d && d.fix && !/orbit/i.test(d.fix.text || ''), a.issues.join(' | '));
  return (d.fix.text || '').slice(0, 70);
});

await step('8 a subject that would vanish into the depth look is named', () => {
  const keys = [cam(0, [0, 1.2, 7], 'catmull', [0, 0.7, 0]), cam(4, [1, 1.2, 6], 'catmull', [0, 0.7, 0])];
  assert(runPhysicsAudit(scene({ keyframes: keys })).details.some(x => x.type === 'subject_colour'), 'a plain car is not named');
  const ok = scene({ keyframes: keys }); Object.assign(ok.objects[1], { highlight: true, color: '#5d7ea3' });
  assert(!runPhysicsAudit(ok).details.some(x => x.type === 'subject_colour'), 'a highlighted muted blue should be fine');
});

await step('9 per-shot sets: shots:[2] shows only in shot 2, and follows the cuts', () => {
  const p = scene({ cuts: [1.5, 3], keyframes: [cam(0, A), cam(1.5, B), cam(3, C), cam(4, C)] });
  p.objects.push({ id: 'wheel', kind: 'cylinder', name: 'Wheel', size: [0.7, 0.25, 0.7], color: '#888888', posStart: [2, 0.35, 0], posEnd: [2, 0.35, 0], rotY: 0, shots: [2] });
  syncShotSets(p);
  const vis = (q) => [0.5, 2, 3.5].map(t => (visibleAt(q, 'wheel', t) ? 'Y' : '-')).join('');
  assert(vis(p) === '-Y-', vis(p));
  p.cuts = [1, 2.5]; const q = repairProject(p);
  assert(!visibleAt(q, 'wheel', 0.9) && visibleAt(q, 'wheel', 1.1) && visibleAt(q, 'wheel', 2.4) && !visibleAt(q, 'wheel', 2.6), 'did not follow the cuts');
  return 'only in shot 2, before and after the cuts moved';
});

await step('10 place a car by the picture, check it against numbers, refuse the impossible', () => {
  const p = placeIt(scene({ keyframes: [cam(0, [0, 1.2, 9], 'catmull', [0, 0.8, 0]), cam(4, [0, 1.2, 9], 'catmull', [0, 0.8, 0])] }), { place: 'bmw', t: 0, across: 33, tall: 40 }).project;
  const c = checkFraming(p, [{ t: 0, object: 'bmw', across: 33, tall: 40, tolerance: 2 }]);
  assert(c[0].ok, JSON.stringify(c));
  let refused = ''; try { placeIt(p, { place: 'bmw', t: 0, across: 80, wide: 94 }); } catch (e) { refused = e.message; }
  assert(/cannot be 94% wide/.test(refused), `not refused: ${refused}`);
});

await step('11 match the camera to a still: targets land within 2 %', () => {
  const p = scene({ keyframes: [cam(0, [0, 1.6, 9], 'catmull', [0, 0.8, 0]), cam(4, [0, 1.6, 9], 'catmull', [0, 0.8, 0])] });
  const r = matchFrame(p, { t: 0, targets: [{ object: 'bmw', x: 40, y: 60 }] });
  assert(r.withinTwoPercent, `worst error ${r.worstErrorPct} %`);
  return `worst error ${r.worstErrorPct} %`;
});

await step('12 a toss: the product leaves one hand and ends in the other', () => {
  let p = scene({ objects: [{ id: 'woman', kind: 'pill', name: 'Woman', size: [0.5, 1.8, 0.35], color: '#c96a5b', posStart: [0, 0, 0], posEnd: [0, 0, 0], rotY: 0, facingDot: true },
    { id: 'can', kind: 'cylinder', name: 'Can', size: [0.066, 0.12, 0.066], color: '#5d7ea3', highlight: true, posStart: [0.3, 1, 0.2], posEnd: [0.3, 1, 0.2], rotY: 0 }] });
  p = setActions(p, { actions: [{ action: 'hold', object: 'can', by: 'woman.hand_R', t0: 0 }, { action: 'toss', object: 'can', from: { attach: 'woman.hand_R' }, to: { attach: 'woman.hand_L' }, t0: 1.4, flightTime: 0.5 }] }).project;
  const at = (t) => evaluateObject(p.objects.find(o => o.id === 'can'), t, p.duration).pos;
  const dR = len(at(1), anchorPoint(p, 'woman.hand_R', 1)), dL = len(at(3), anchorPoint(p, 'woman.hand_L', 3));
  assert(dR < 0.15 && dL < 0.15, `right hand ${dR.toFixed(2)} m, left hand ${dL.toFixed(2)} m`);
});

await step('13 every built-in one-click move builds and plays', () => {
  const bad = [];
  for (const m of CAMERA_MOVES) {
    const p = createStarterScene('minimal_void'); applyBuiltInMoveTo(p, m.id, 0, Math.min(4, p.duration));
    const ok = p.keyframes.length >= 2 && [0, 1, 2, 3].every(t => evaluateCameraAt(p, t, false).pos.every(Number.isFinite));
    if (!ok) bad.push(m.id);
  }
  assert(!bad.length, `broken: ${bad.join(', ')}`);
  return `${CAMERA_MOVES.length} moves`;
});

await step('14 the prompt quotes the real lens and bans the blocking shapes', () => {
  const p = repairProject(createStarterScene('alley_chase'));
  const img = compilePrompt(p, 1, 'image', {}), sd = compilePrompt(p, 1, 'seedance', {}), hw = compilePrompt(p, 1, 'happywan', {});
  assert(/H-FOV/.test(img) && /PRIMITIVE BLEED BAN/.test(img), 'image prompt');
  assert(/SEEDANCE 2\.5/.test(sd) && /@Video1/.test(sd), 'seedance prompt');
  assert(hw.length > 200, 'happywan prompt');
});

await step('15 repairProject leaves sound projects unchanged (starters and templates)', () => {
  const ids = ['alley_chase', 'product_comp', 'dialogue_two', 'minimal_void', 'product_tabletop'], changed = [];
  for (const id of ids) { const p = repairProject(createStarterScene(id)), q = repairProject(structuredClone(p)); if (JSON.stringify(p) !== JSON.stringify(q)) changed.push(id); }
  assert(!changed.length, `changed on a second repair: ${changed.join(', ')}`);
  return `${ids.length} starters, ${KITS.length} templates listed`;
});

console.log(`\ntest_engine: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
