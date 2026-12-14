#!/usr/bin/env node
// Movement and keyframing, tested the way Claude uses it: one or two tool calls per job, over the real MCP connection.
// T1–T12 are the acceptance checks of the "movement and keyframing issues" document (T5, the graph, is in the browser part).
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ROOT, startServer, launchBrowser, openStudio, makeReporter, assert, sleep } from './harness.mjs';
import { evaluateCameraAt, movesOf, peakMotion } from '../public/camera_engine.js';
import { evaluateObject } from '../public/object_engine.js';
import { evaluateClocks } from '../public/clocks.js';
import { handAt } from '../public/actions.js';
import { repairProject } from '../public/presets.js';

const PORT = Number(process.env.TEST_PORT || 5899), rep = makeReporter('test_motion'), srv = await startServer(PORT);
const client = new Client({ name: 'framezero-test', version: '1.0.0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'mcp.mjs')], env: { ...process.env, FRAMEZERO_PORT: String(PORT), FRAMEZERO_NO_OPEN: '1' }, stderr: 'pipe' }));
const raw = (name, args = {}) => client.callTool({ name, arguments: args });
const call = async (name, args = {}) => { const r = await raw(name, args), text = r.content?.[0]?.text ?? ''; if (r.isError) throw new Error(`${name} → ${text}`); const out = JSON.parse(text); out.pictures = r.content.filter(c => c.type === 'image').length; return out; };
const refused = async (name, args) => { const r = await raw(name, args); assert(r.isError, `${name} should have been refused`); return r.content[0].text; };
const live = async () => (await (await fetch(`${srv.base}/api/live`)).json());
const project = async () => repairProject((await live()).project);
const len = (a, b) => Math.hypot(...a.map((v, i) => v - b[i])), FPS = 24;
let last = null;
const load = async (p) => { const r = await (await fetch(`${srv.base}/api/live`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: p, source: 'test' }) })).json(); last = r.rev; await call('studio_get_state'); };

// A woman on a footbridge, a bottle, and two camera poses 2 m in front of her and just behind her right shoulder.
const key = (t, pos, aim, lens, easing = 'catmull') => ({ t, pos, aim, lens, roll: 0, aperture: 4, focusDist: null, easing });
const FRONT = key(0, [0.47, 1.26, 2.31], [0.47, 1.26, 0], 35, 'robo_snap'), BEHIND = key(2, [-0.17, 1.66, -0.34], [-0.04, 1.32, 1], 28, 'robo_snap');
const SPIRAL = [FRONT, key(0.167, [0.434, 1.262, 2.307], [0.463, 1.261, 0.008], 35), key(0.333, [0.225, 1.274, 2.276], [0.425, 1.268, 0.053], 34.8), key(0.5, [-0.209, 1.301, 2.142], [0.347, 1.282, 0.141], 34.3), key(0.667, [-0.763, 1.344, 1.786], [0.248, 1.301, 0.243], 33.5),
  key(0.833, [-1.196, 1.399, 1.168], [0.164, 1.318, 0.322], 32.6), key(1, [-1.294, 1.46, 0.446], [0.116, 1.326, 0.38], 31.5), key(1.167, [-1.059, 1.521, -0.116], [0.091, 1.326, 0.465], 30.4), key(1.333, [-0.697, 1.576, -0.383], [0.061, 1.323, 0.61], 29.5),
  key(1.5, [-0.404, 1.619, -0.423], [0.02, 1.321, 0.782], 28.7), key(1.667, [-0.241, 1.646, -0.38], [-0.017, 1.32, 0.92], 28.2), key(1.833, [-0.18, 1.658, -0.346], [-0.037, 1.32, 0.988], 28), BEHIND];
const CATCH = [{ t: 0, pos: [0.52, 1.13, 1.75], rot: [0, 0, 0], easing: 'linear' }, { t: 0.367, pos: [0.38, 1.3, 0.75], rot: [0, -3, 2], easing: 'ease' }, { t: 0.5, pos: [0.33, 1.35, 0.52], rot: [0, -5, 0], easing: 'ease' }, { t: 1, pos: [0.15, 1.38, 0.45], rot: [0, -70, 0], easing: 'ease' },
  { t: 1.533, pos: [-0.11, 1.37, 0.31], rot: [0, -150, 0], easing: 'ease' }, { t: 2, pos: [-0.11, 1.38, 0.31], rot: [0, -155, 0] }];
const bridge = (o = {}) => structuredClone({ version: 1, name: 'Bridge test', fps: FPS, duration: 2, aspect: '16:9', look: 'hybrid', sensor: 'full_frame', shutterAngle: 180, dofEnabled: true, autoFocus: true, rig: 'robo_arm', rigLimits: { minDist: 0.3 }, shake: { enabled: false, intensity: 0, frequency: 0.5, breathing: 0, walkBob: 0, seed: 42 }, cuts: [], timeWarps: [], notes: [], rigRegions: [], trackedSubject: null,
  markers: [{ t: 0, label: 'F0030 start', color: '#f5c542' }, { t: 0.5, label: 'catch', color: '#4fd1c5' }, { t: 2, label: 'F0020 end', color: '#f97373' }],
  objects: [{ id: 'woman', kind: 'pill', name: 'Woman', size: [0.45, 1.65, 0.3], color: '#c96a5b', facingDot: true, posStart: [0, 0, 0], posEnd: [0, 0, 0], rotY: 0 }, { id: 'bottle', kind: 'cylinder', name: 'Bottle', size: [0.075, 0.26, 0.075], color: '#e8692b', sides: 12, highlight: true, posStart: [0.52, 1.13, 1.75], posEnd: [0.52, 1.13, 1.75], rotY: 0, ...(o.catch === false ? {} : { keyframes: CATCH }) }], keyframes: SPIRAL, ...o, catch: undefined });
const bottle = (p, t) => { evaluateCameraAt(p, t, false); return evaluateObject(p.objects.find(o => o.id === 'bottle'), evaluateClocks(p, t).storyT, p.duration); };
const peaks = (l) => l.reduce((n, v, i) => n + (i && i < l.length - 1 && v > l[i - 1] + 0.05 && v >= l[i + 1] && v > Math.max(...l) * 0.15 ? 1 : 0), 0);
const speeds = (p, a, b, step = 1 / 48) => { const out = []; for (let t = a; t + step <= b + 1e-6; t += step) out.push(len(evaluateCameraAt(p, t, false).pos, evaluateCameraAt(p, t + step, false).pos) / step); return out; };
const SNAP = { type: 'orbit', from: 'F0030', to: 'F0020', around: 'woman', direction: 'right', t0: 0, duration: 1.2, profile: { type: 'robo_snap', overshoot: 0.04 }, clear: 'shot' };
let browser = null;

try {
  await rep.step('T1 snap orbit in one call: one speed peak, no stop, 4% overshoot, keeps its distance', async () => {
    await load(bridge());
    const r = await call('studio_move', SNAP), p = await project(), v = speeds(p, 0, 1.2), top = v.indexOf(Math.max(...v)), near = [];
    for (let t = 0; t <= 2; t += 1 / 96) near.push(Math.hypot(evaluateCameraAt(p, t, false).pos[0], evaluateCameraAt(p, t, false).pos[2]));
    assert(p.keyframes.length === 2, `keys: ${p.keyframes.length}`);
    const brake = v.findIndex((x, i) => i > top && x < 0.35); assert(peaks(v.slice(0, brake + 1)) <= 1, `speed peaks: ${v.map(x => x.toFixed(1)).join(' ')}`);
    assert(v.slice(4, top).every(x => x > 0.2), 'stops on the way');
    assert(Math.min(...near) > 0.35, `closest ${Math.min(...near).toFixed(2)} m`);
    assert(Math.abs(r.move.sweepDeg) > 150 && evaluateCameraAt(p, 0.6, false).pos[0] < -0.3, 'round her right side (-X)');
    const m = movesOf(p)[0].compiled, prog = []; for (let t = 0; t <= 1.2; t += 1 / 200) prog.push(m.progress(t)); assert(Math.abs(Math.max(...prog) - 1.04) < 0.006, `overshoot ${Math.max(...prog).toFixed(3)}`);
    assert(len(evaluateCameraAt(p, 1.2, false).pos, BEHIND.pos) < 1e-3, 'lands on the end pose');
    assert(r.framing && r.move.peakSpeed <= 8.05 && r.removed.startsWith('removed 1'), JSON.stringify([r.move, r.removed]));
    return `${r.move.peakSpeed} m/s, ${r.move.peakDegPerS}°/s, shortest ${r.move.minDuration}s`;
  });
  await rep.step('T2 smooth orbit in one call is within 2 cm of the hand-made 13-key spiral', async () => {
    const ref = repairProject(bridge()); await load(bridge());
    await call('studio_move', { ...SNAP, duration: 2, profile: 'smooth' });
    const p = await project(); let worst = 0; for (let f = 0; f <= 48; f++) worst = Math.max(worst, len(evaluateCameraAt(p, f / 24, false).pos, evaluateCameraAt(ref, f / 24, false).pos));
    assert(worst < 0.02, `${(worst * 100).toFixed(2)} cm`); return `${(worst * 100).toFixed(2)} cm`;
  });
  await rep.step('T3 maxDegPerS either fits or names the shortest time; studio_fix lengthens it', async () => {
    await load(bridge());
    const r = await call('studio_move', { ...SNAP, maxDegPerS: 300 });
    const top = (p, a, b) => { const x = peakMotion(p, a, b); return Math.max(x.rot, x.spin); };
    if (r.move.fitsRig) assert(top(await project(), 0, 1.2) <= 303, `peak ${r.move.peakDegPerS}°/s`); else assert(/at least [\d.]+s/.test(r.tooFast), JSON.stringify(r));
    const s = await call('studio_move', { ...SNAP, duration: 0.5, maxDegPerS: 300 }); assert(!s.move.fitsRig && /at least/.test(s.tooFast), JSON.stringify(s.move));
    const f = await call('studio_fix', { how: 'lengthen', t: 0.2 }), p = await project(), m = movesOf(p)[0];
    assert(top(p, m.key.t, m.end.t) <= 303, `after the fix ${top(p, m.key.t, m.end.t)}°/s`); return `${r.move.fitsRig ? `fits in 1.2s at ${r.move.peakDegPerS}°/s` : r.tooFast.slice(0, 60)}; ${f.fixed.slice(0, 50)}`;
  });
  await rep.step('T4 a 3 s orbit and catch becomes 2 s in one call and stays in step', async () => {
    await load(bridge({ duration: 3, keyframes: [{ ...FRONT }], markers: [{ t: 0, label: 'F0030', color: '#fff' }, { t: 0.75, label: 'catch', color: '#fff' }] }));
    await call('studio_apply_scene', { move: { type: 'orbit', around: 'woman', direction: 'right', to: { pos: BEHIND.pos, aim: BEHIND.aim, lens: 28 }, t0: 0, duration: 3 }, actions: [{ action: 'catch', object: 'bottle', by: 'woman.hand_L', t0: 0.75 }] });
    const a = await project(), before = Array.from({ length: 31 }, (_, i) => [evaluateCameraAt(a, i / 10, false).pos, bottle(a, i / 10).pos]);
    const r = await call('studio_retime', { newDuration: 2 }), p = await project(); let cam = 0, prop = 0;
    before.forEach(([c, b], i) => { const t = i / 10 * 2 / 3; cam = Math.max(cam, len(c, evaluateCameraAt(p, t, false).pos)); prop = Math.max(prop, len(b, bottle(p, t).pos)); });
    assert(p.duration === 2 && Math.abs(p.markers[1].t - 0.5) < 1e-3 && Math.abs(p.actions[0].t0 - 0.5) < 1e-3, JSON.stringify([p.duration, p.markers, p.actions]));
    assert(cam < 0.01 && prop < 0.05, `camera ${cam.toFixed(3)} m, bottle ${prop.toFixed(3)} m off`); return `${r.retimed.scale}×; camera ${(cam * 1000).toFixed(0)} mm, bottle ${(prop * 1000).toFixed(0)} mm off`;
  });
  await rep.step('T6 hand-to-hand toss: 0.45 m high, one flip, caught 0.5 s later, then follows her hand', async () => {
    await load(bridge({ catch: false }));
    const r = await call('studio_action', { actions: [{ action: 'hold', object: 'bottle', by: 'woman.hand_R', t0: 0 }, { action: 'toss', object: 'bottle', t0: 0.6, from: { attach: 'woman.hand_R' }, to: { attach: 'woman.hand_L' }, apexHeight: 0.45, flightTime: 0.5, spin: { axis: 'end_over_end', turns: 1 } }] });
    const p = await project(), woman = p.objects[0], mid = (t) => { const s = bottle(p, t); return [s.pos[0], s.pos[1] + 0.13, s.pos[2]]; };
    const rel = mid(0.6)[1]; let top = 0; for (let t = 0.6; t <= 1.1; t += 1 / 96) top = Math.max(top, mid(t)[1]);
    assert(Math.abs(top - rel - 0.45) < 0.03, `apex ${(top - rel).toFixed(2)} m`);
    for (const t of [1.1, 1.3, 1.6, 2]) assert(len(mid(t), handAt(p, woman, 'L', t)) < 0.06, `${t}s: ${len(mid(t), handAt(p, woman, 'L', t)).toFixed(3)} m from her hand`);
    assert(len(mid(0.3), handAt(p, woman, 'R', 0.3)) < 0.06, 'not in the right hand first');
    const turn = Math.abs(bottle(p, 1.1).rot[0] - bottle(p, 0.6).rot[0]); assert(Math.abs(turn - 360) < 25 || turn < 25, `turned ${turn}°`); assert(!r.problems, JSON.stringify(r.problems));
    return r.inWords.join(' | ').slice(0, 150);
  });
  await rep.step('T7 throw, half turn, label to the lens, hangs 0.8 s while the camera goes on', async () => {
    await load(bridge({ catch: false }));
    const r = await call('studio_action', { actions: [{ action: 'hold', object: 'bottle', by: 'woman.hand_L', t0: 0 }, { action: 'throw', object: 'bottle', t0: 0.3, from: { attach: 'woman.hand_L' }, to: { point: [0.52, 1.13, 1.75] }, flightTime: 0.5, spin: { axis: 'flat', turns: 0.5 }, endFacing: 'camera', hang: 0.8 }] });
    const p = await project(), s = bottle(p, 0.8), c = evaluateCameraAt(p, 0.8, false).pos, want = Math.atan2(c[0] - s.pos[0], c[2] - s.pos[2]) * 57.2958, off = Math.abs(((s.rot[1] - want + 540) % 360) - 180);
    assert(len(s.pos, [0.52, 1.13, 1.75]) < 0.05, `arrives at ${s.pos}`); assert(off < 8, `label ${off.toFixed(0)}° off`);
    assert(len(bottle(p, 1.55).pos, s.pos) < 0.08, 'does not hang'); assert(len(evaluateCameraAt(p, 1.55, false).pos, c) > 0.3, 'camera stopped'); return r.inWords.join(' | ').slice(0, 150);
  });
  await rep.step('T8 match_frame puts face and bottle where the still has them, in front of her', async () => {
    await load(bridge());
    const targets = [{ object: 'woman.face', x: 58, y: 30 }, { object: 'bottle', x: 35, y: 31, heightPct: 44 }];
    const r = await call('studio_match_frame', { t: 0.5, targets, constraints: { camHeight: [0.9, 1.1], mustSeeFace: true } });
    const p = await project(), s = evaluateCameraAt(p, 0.5, false); assert(r.worstErrorPct <= 2 && r.withinTwoPercent, JSON.stringify(r.matched)); assert(s.pos[1] >= 0.9 && s.pos[1] <= 1.1 && s.pos[2] > 0, `camera ${s.pos}`);
    return `${r.matched.join('; ')}${r.prop ? ' (bottle moved within reach)' : ''}`;
  });
  await rep.step('T9 nothing is lost silently', async () => {
    await load(bridge({ duration: 6, cuts: [2, 4], keyframes: [...SPIRAL, key(2.02, [3, 1.5, 3], [0, 1, 0], 35), key(3.9, [2, 1.5, 3], [0, 1, 0], 35), key(4.02, [-3, 1.5, 3], [0, 1, 0], 50), key(5.8, [-2, 1.5, 3], [0, 1, 0], 50)], objects: bridge({ catch: false }).objects }));
    const was = (await project()).keyframes.filter(k => k.t < 2.01 || k.t > 4); await call('studio_set_keyframes', { keyframes: [{ t: 2.02, pos: [3, 2, 3] }, { t: 3.9, pos: [1, 1.5, 3] }] });
    const now = (await project()).keyframes; assert(was.every(k => now.some(x => JSON.stringify(x) === JSON.stringify(k))), 'other shots changed'); assert(now.length === 17, `${now.length} keys`);
    const p = await project(); p.keyframes.find(k => k.t === 2.02).lens = 85;   // the person at the window
    await fetch(`${srv.base}/api/live`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: p, source: 'ui' }) });
    const msg = await refused('studio_set_keyframes', { keyframes: [{ t: 2.02, pos: [3, 2, 3], lens: 24 }] }); assert((await project()).keyframes.find(k => k.t === 2.02).lens === 85, 'the edit is gone'); return msg.slice(0, 140);
  });
  await rep.step('T10 a straight snap through her body is flagged with time and object', async () => {
    await load(bridge({ catch: false, keyframes: [FRONT, { ...BEHIND, t: 1.2 }] }));
    const a = await call('studio_audit'), d = a.details.find(x => x.type === 'path_through'); assert(d && d.objectId === 'woman' && d.t > 0.2 && d.t < 1.2, JSON.stringify(a.issues)); return `${d.message || d.text} at ${d.t}s`.slice(0, 140);
  });
  await rep.step('T11 a too fast catch and a frozen prop are flagged with a way out', async () => {
    await load(bridge()); let a = await call('studio_audit'); const fast = a.details.find(x => x.type === 'prop_too_fast'); assert(fast?.suggestedSeconds > 0.4 && fast.objectId === 'bottle', JSON.stringify(a.issues));
    const f = await call('studio_fix', { how: 'slow_prop', object: 'bottle' }); assert(!f.audit.details?.some(x => x.type === 'prop_too_fast' && x.t < 0.6), JSON.stringify(f.audit.issues));
    await load(bridge({ duration: 4, objects: [bridge().objects[0], { ...bridge({ catch: false }).objects[1], keyframes: [{ t: 0, pos: [0.4, 1.2, 0.8] }, { t: 1, pos: [0.3, 1.3, 0.5] }, { t: 4, pos: [0.3, 1.3, 0.5] }] }] }));
    a = await call('studio_audit'); const still = a.details.find(x => x.type === 'prop_frozen'); assert(still && JSON.stringify(still.fix).includes('idle'), JSON.stringify(a.issues));
    const g = await call('studio_fix', { how: 'idle', object: 'bottle' }); assert(!g.audit.details?.some(x => x.type === 'prop_frozen'), JSON.stringify(g.audit.issues)); return `give it ${fast.suggestedSeconds}s; ${g.fixed}`;
  });
  await rep.step('T12 catch and hold as actions: stays in her hand, and the prompt says so', async () => {
    await load(bridge());
    await call('studio_action', { actions: [{ action: 'catch', object: 'bottle', by: 'woman.hand_L', t0: 0.5 }, { action: 'hold', object: 'bottle', by: 'woman.hand_L', t0: 0.5 }] });
    const a = await call('studio_audit'); assert(a.held?.length && !a.details.some(d => d.type === 'prop_not_in_hand'), JSON.stringify(a.held || a.issues));
    const text = (await raw('studio_compile_prompt', { mode: 'seedance' })).content[0].text; assert(/catches the (\w+ )?bottle in her left hand/i.test(text), text.slice(0, 1200)); return text.match(/[^.]*catches the[^.]*\./i)[0].slice(0, 140);
  });

  // --- the rest of the toolbox -------------------------------------------------------------
  await rep.step('a point added inside a move shapes it without stopping it; through: false splits', async () => {
    await load(bridge()); await call('studio_move', { ...SNAP, duration: 2, profile: 'smooth' });
    const r = await call('studio_set_keyframes', { keyframes: [{ t: 1, pos: [-1.6, 1.5, 0.4] }] }), p = await project(); assert(p.keyframes[1].through === true && /shapes the path/.test(r.note), JSON.stringify(r.note));
    const v = speeds(p, 0.2, 1.8); assert(Math.min(...v) > 0.15, `stops: ${Math.min(...v)}`); let d = 9; for (let t = 0; t <= 2; t += 1 / 96) d = Math.min(d, len(evaluateCameraAt(p, t, false).pos, [-1.6, 1.5, 0.4])); assert(d < 0.03, `passes ${d.toFixed(2)} m away`);
    await call('studio_set_keyframes', { keyframes: [{ t: 1, through: false }] }); assert(speeds(await project(), 0.98, 1.02)[0] < 0.25, 'through: false should stop the camera');
  });
  await rep.step('dry run, checkpoint and going back', async () => {
    await load(bridge()); const rev = (await live()).rev, d = await call('studio_move', { ...SNAP, dryRun: true }); assert((await live()).rev === rev && d.pictures >= 1, 'a dry run must not change anything');
    await call('studio_checkpoint', { save: 'before snap' }); await call('studio_move', SNAP); assert((await project()).keyframes.length === 2);
    const r = await call('studio_checkpoint', { restore: 'before snap' }); assert((await project()).keyframes.length === 13, JSON.stringify(r)); assert((await call('studio_checkpoint', { list: true })).checkpoints.includes('before snap')); return r.changed?.toString().slice(0, 100);
  });
  await rep.step('curves: faster middle in one call, and numbers like a graph', async () => {
    await load(bridge()); await call('studio_move', { ...SNAP, duration: 2, profile: 'smooth' });
    await call('studio_set_curve', { channel: 'speed', curve: [[0, 0], [0.3, 0.08], [0.6, 0.9], [1, 1]] }); const p = await project(), v = speeds(p, 0, 2), i = v.indexOf(Math.max(...v)) / v.length; assert(i > 0.3 && i < 0.6, `fastest at ${i}`);
    const c = await call('studio_get_curves', { samples: 12 }); assert(c.speedMps.length === 12 && c.limits.turnDegPerS > 0 && c.peaks.speedMps > 1); return `${c.peaks.speedMps} m/s of ${c.limits.speedMps}`;
  });
  await rep.step('place by words: MCU, over the shoulder, insert, object on an object', async () => {
    await load(bridge()); const a = await call('studio_place', { on: 'woman', size: 'MCU', side: 'front-left', t: 0.5 }), text = Object.values(a.framing)[0].join(' | '); assert(/Woman: (centre|left of centre|right of centre)/.test(text) && a.camera.pos[0] > 0.2, text);
    const o = await call('studio_place', { setup: 'OTS', over: 'woman.shoulder_R', on: 'bottle', lens: 28, t: 1.5 }); assert(/from behind|three-quarter back/.test(Object.values(o.framing)[0].join()), JSON.stringify(o.framing));
    await call('studio_set_objects', { upsert: [{ id: 'table', kind: 'box', size: [0.8, 0.75, 0.5], posStart: [1, 0, 1] }, { id: 'cup', kind: 'cylinder', size: [0.08, 0.1, 0.08], posStart: [3, 0, 3] }] });
    await call('studio_place', { place: 'cup', rel: 'table.top' }); assert(Math.abs((await project()).objects.find(x => x.id === 'cup').posStart[1] - 0.75) < 1e-3, 'not on the table'); return text;
  });
  await rep.step('objfix: nudge toward the camera, pivot, rules', async () => {
    await load(bridge()); const p0 = await project(), cam = evaluateCameraAt(p0, 1, false).pos, d0 = len(bottle(p0, 1).pos, cam);
    await call('studio_objfix', { object: 'bottle', op: 'nudge', direction: 'toward_camera', amount: 0.1, t: 1 }); const p1 = await project(); assert(Math.abs(len(bottle(p1, 1).pos, cam) - d0 + 0.1) < 0.02, 'distance'); assert(len(bottle(p1, 0).pos, bottle(p0, 0).pos) < 1e-6, 'the start moved too');
    await call('studio_objfix', { object: 'bottle', op: 'pivot', pivot: 'base' }); assert((await project()).objects[1].pivot === 0);
    await call('studio_objfix', { object: 'bottle', op: 'face_camera' }); const p2 = await project(); assert(p2.actions[0].action === 'face_camera'); const m = await refused('studio_objfix', { object: 'bottle', op: 'nudge', direction: 'sideways', amount: 0.1, t: 1 }); return m.slice(0, 80);
  });
  await rep.step('slow only one object: hang time without slowing people or camera', async () => {
    await load(bridge()); await call('studio_set_time_warp', { add: [{ t0: 0.1, t1: 0.9, storyScale: 0.2, object: 'bottle' }] }); const p = await project(), q = repairProject(bridge());
    assert(len(evaluateCameraAt(p, 0.6, false).pos, evaluateCameraAt(q, 0.6, false).pos) < 1e-6, 'camera changed'); assert(len(bottle(p, 0.4).pos, bottle(q, 0.4).pos) > 0.15, 'bottle not slowed');
  });
  await rep.step('a movement preview: strip, map, GIF', async () => {
    await load(bridge()); const r = await call('studio_preview', { t0: 0, t1: 2 }); assert(r.pictures === 2 && fs.existsSync(r.gif) && fs.readFileSync(r.gif).toString('latin1', 0, 3) === 'GIF', JSON.stringify(r)); return `${Math.round(fs.statSync(r.gif).size / 1024)} kB GIF, ${r.strip.length} moments`;
  });
  await rep.step('stills: pin a picture, match to it, named poses', async () => {
    await load(bridge()); const png = path.join(srv.dataDir, 'ref.png'); fs.writeFileSync(png, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    const r = await call('studio_set_stills', { add: [{ name: 'F0020', file: png, targets: [{ object: 'bottle', x: 50, y: 50 }] }], savePoses: [{ name: 'wide', t: 0 }] }); assert(r.stills[0].t === 2 && r.poses.includes('wide'), JSON.stringify(r));
    const p = await project(); assert((await fetch(`${srv.base}/api/stills/${p.stills[0].file}`)).ok, 'picture not served'); const m = await call('studio_match_frame', { image: 'F0020' }); assert(m.withinTwoPercent && m.t === 2, JSON.stringify(m)); await refused('studio_set_stills', { add: [{ name: 'x', file: path.join(ROOT, 'package.json') }] });
  });
  await rep.step('other rig names work; wrong ones are named', async () => { await call('studio_set_rig_and_shake', { rig: 'robotic_arm' }); assert((await project()).rig === 'robo_arm'); return (await refused('studio_move', { type: 'push', amount: 0.4, rig: 'banana', duration: 1 })).slice(0, 80); });

  // --- in the window -----------------------------------------------------------------------
  if (fs.existsSync(path.join(ROOT, 'public', 'curve_panel.js'))) {
    browser = await launchBrowser();
    await rep.step('T5 speed graph: one peak, the limit line, dragging the brake handle', async () => {
      await load(bridge()); await call('studio_move', { ...SNAP, maxDegPerS: 300 }); const { page, problems } = await openStudio(browser, srv.base);
      await page.evaluate(() => window.FRAMEZERO_API.graph.open()); await sleep(300);
      const g = await page.evaluate(() => window.FRAMEZERO_API.graph.read()); assert(peaks(g.speed) <= 1, `peaks: ${g.speed.map(v => v.toFixed(1)).join(' ')}`); assert(g.limits.deg === 300, `limit line at ${g.limits.deg}`);
      const before = await page.evaluate(() => ({ p: window.FRAMEZERO_API.getProject(), h: window.FRAMEZERO_API.graph.handle('brake') })); assert(before.h, 'no brake handle');
      await page.mouse.move(before.h.x, before.h.y); await page.mouse.down(); await page.mouse.move(before.h.x - 30, before.h.y, { steps: 4 }); await page.mouse.move(before.h.x - 60, before.h.y, { steps: 4 }); await page.mouse.up(); await sleep(300);
      const after = await page.evaluate(() => window.FRAMEZERO_API.getProject()), a = movesOf(repairProject(before.p))[0].compiled.profile, b = movesOf(repairProject(after))[0].compiled.profile; assert((b.brake ?? 0) > (a.brake ?? 0.12) + 0.03, `brake ${a.brake} → ${b.brake}`);
      assert(JSON.stringify(before.p.keyframes.at(-1)) === JSON.stringify(after.keyframes.at(-1)), 'the end pose moved'); assert(!problems.length, problems.join(' | ')); return `brake ${a.brake ?? 0.12} → ${b.brake}s`;
    });
    const win = await browser.createBrowserContext(), { page, problems } = await openStudio(win, srv.base, { width: 1600, height: 900, ui: null }), P = () => page.evaluate(() => window.FRAMEZERO_API.getProject());
    const at = (t, track) => page.evaluate((t, track) => { const T = window.FRAMEZERO_API.timeline(), r = T.canvas.getBoundingClientRect(), y = T.trackY(track); return [r.left + T.tToX(t), r.top + y.y + y.h / 2, r.top + y.y + 4]; }, t, track);
    await rep.step('start screen: a new project with its own length and picture shape', async () => {
      await page.click('[data-pane="homeNew"]'); await sleep(500); await page.type('#newName', 'window_test'); await page.select('#newTemplate', 'person_product'); await page.type('[data-s="duration"]', '4'); await page.select('[data-s="aspect"]', '9:16'); await page.click('#btnNewCreate'); await sleep(1000);
      const p = await P(); assert(p.name === 'window_test' && p.duration === 4 && p.aspect === '9:16' && Math.abs(p.keyframes.at(-1).t - 4) < 0.05, `${p.name} ${p.duration} ${p.aspect}`);
    });
    await rep.step('a move is one block: picking it shows it in words, Shift + drag retimes everything', async () => {
      let [x, y] = await at(1.7, 'keys'); await page.mouse.click(x, y); await sleep(300); assert((await page.$eval('#inspector', e => e.innerText)).includes('Camera move'), 'panel'); const before = await P();
      const [ex, , ey] = await at(4, 'keys'); await page.keyboard.down('Shift'); await page.mouse.move(ex - 2, ey); await page.mouse.down(); await page.mouse.move(ex - 200, ey, { steps: 6 }); await page.mouse.up(); await page.keyboard.up('Shift'); await sleep(400); const p = await P(), k = p.duration / 4;
      assert(k < 0.95 && Math.abs(p.keyframes.at(-1).t - p.duration) < 0.03, `length ${p.duration}`); assert(Math.abs(p.actions.at(-1).t0 - before.actions.at(-1).t0 * k) < 0.03, 'the product fell out of step'); return `4s → ${p.duration}s`;
    });
    await rep.step('add an action from the panel; undo takes it back', async () => {
      const n = (await P()).actions.length; await page.evaluate(() => { const T = window.FRAMEZERO_API; T.setTime(0.2); [...document.querySelectorAll('#objectList .obj-item')].find(e => e.innerText.includes('Product')).click(); }); await sleep(300);
      await page.select('#inspector [data-f="newAction"]', 'hold'); await page.click('#inspector [data-do="add"]'); await sleep(400); assert((await P()).actions.length === n + 1 && (await page.$eval('#inspector', e => e.innerText)).includes('Hold'), 'not added');
      await page.evaluate(() => document.activeElement.blur()); await sleep(500); await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control'); await sleep(700); assert((await P()).actions.length === n, 'undo');
    });
    await rep.step('reference picture: pin a face, match the camera to it', async () => {
      await page.keyboard.press('r'); await (await page.$('#refFile')).uploadFile(path.join(ROOT, 'public', 'starters', 'person_product.jpg')); await sleep(700); assert((await P()).stills?.length === 1, 'still');
      await page.select('#refWhat', 'woman.face'); await page.click('#refPin'); const r = await page.evaluate(() => { const c = [...document.querySelectorAll('canvas')].find(c => c._frameRect), b = c.getBoundingClientRect(), f = c._frameRect, k = b.width / c.width; return [b.left + (f.ox + f.rw * 0.6) * k, b.top + (f.oy + f.rh * 0.4) * k]; }); await page.mouse.click(...r); await sleep(300);
      assert((await P()).stills[0].targets?.length === 1, 'pin'); await page.click('#refMatch'); await sleep(600); const s = await page.$eval('#refInfo', e => e.innerText); assert(/9\d% match|100% match/.test(s), s); await page.keyboard.press('r'); return s.split('\n')[0];
    });
    await rep.step('a change by Claude is announced and can be listed', async () => {
      await page.evaluate(() => window.FRAMEZERO_API.flushSync?.()); await sleep(500); await call('studio_get_state', { include: ['keyframes', 'objects'] }); await call('studio_set_objects', { upsert: [{ id: 'woman', name: 'Anna' }] }); await sleep(600); await page.click('#btnChangeShow'); const s = await page.$eval('#changeBar', e => e.innerText); assert(/Claude/.test(s) && /woman|Anna/.test(s), s);
    });
    await rep.step('save the scene as my template; it starts a new project without the movement', async () => {
      await page.evaluate(() => document.getElementById('btnSaveTemplate').click()); await sleep(500); const l = await (await fetch(`${srv.base}/api/templates`)).json(); assert(l.items.length === 1, 'not saved'); const t = await (await fetch(`${srv.base}/api/templates/${l.items[0].name}`)).json(); assert(t.keyframes.length === 1 && !t.actions && t.objects.length > 2, 'content');
      assert((await fetch(`${srv.base}/api/thumbs/${l.items[0].name}?template=1`)).headers.get('content-type') === 'image/jpeg', 'thumbnail'); assert(!problems.length, problems.join(' | '));
    });
  }
} finally {
  await client.close().catch(() => {}); await browser?.close(); await srv.stop();
}
process.exit(rep.finish() ? 0 : 1);
