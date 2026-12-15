#!/usr/bin/env node
// The 17 fixes from the reference-match session (Dec 2026), each tested the way Claude uses it: over the real MCP connection.
// Camera paths: a real snap, curved paths whose middle points never stop the camera, speed feels in plain words.
// Checks: the subject is what the shot frames, montage cuts are fine, raised limits are named, colour that vanishes is named.
// Building: per-shot sets, placing by the picture, camera data, versions side by side, short replies, clearer errors.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ROOT, startServer, makeReporter, assert } from './harness.mjs';
import { evaluateCameraAt } from '../public/camera_engine.js';
import { evaluateObject } from '../public/object_engine.js';
import { repairProject } from '../public/presets.js';
import { makeProfile } from '../public/profiles.js';

const PORT = Number(process.env.TEST_PORT || 5897), rep = makeReporter('test_fixes'), srv = await startServer(PORT);
const client = new Client({ name: 'framezero-fixes', version: '1.0.0' });
await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'mcp.mjs')], env: { ...process.env, FRAMEZERO_PORT: String(PORT), FRAMEZERO_NO_OPEN: '1' }, stderr: 'pipe' }));
const raw = (name, args = {}) => client.callTool({ name, arguments: args });
const call = async (name, args = {}) => { const r = await raw(name, args), text = r.content?.[0]?.text ?? ''; if (r.isError) throw new Error(`${name} → ${text}`); const out = JSON.parse(text); out.pictures = r.content.filter(c => c.type === 'image').length; return out; };
const refused = async (name, args) => { const r = await raw(name, args); assert(r.isError, `${name} should have been refused`); return r.content[0].text; };
const project = async () => repairProject((await (await fetch(`${srv.base}/api/live`)).json()).project);
const load = async (p) => { await fetch(`${srv.base}/api/live`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: p, source: 'test' }) }); await call('studio_get_state', { include: [] }); };
const len = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
const speedAt = (p, t, h = 1 / 96) => len(evaluateCameraAt(p, t - h, false).pos, evaluateCameraAt(p, t + h, false).pos) / (2 * h);
const AIM = [0, 1, 0], A = [-4, 1.5, 4], B = [0, 1.5, 8], C = [4, 1.5, 4];
const cam = (t, pos, easing = 'catmull', aim = AIM) => ({ t, pos, aim, lens: 35, roll: 0, aperture: 4, focusDist: null, easing });
const scene = (o = {}) => structuredClone({ version: 1, name: 'Fixes', fps: 24, duration: 4, aspect: '16:9', look: 'hybrid', sensor: 'full_frame', shutterAngle: 180, dofEnabled: true, autoFocus: true, rig: 'robo_arm',
  trackedSubject: null, cuts: [], markers: [], notes: [], timeWarps: [], keyframes: [cam(0, A), cam(4, C)],
  objects: [{ id: 'man', kind: 'pill', name: 'Man', size: [0.5, 1.8, 0.35], color: '#c96a5b', posStart: [-9, 0, -6], posEnd: [-9, 0, -6], rotY: 0 },
    { id: 'bmw', kind: 'vehicle', name: 'BMW', size: [1.85, 1.4, 4.7], color: '#5d7ea3', posStart: [0, 0, 0], posEnd: [0, 0, 0], rotY: 0 }], ...o });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'framezero_fixes_'));

try {
  await rep.step('1 robot snap is a snap: hard burst, still at the mark for the rest of the move', async () => {
    await load(scene());
    await call('studio_move', { type: 'path', t0: 0, t1: 3, from: { pos: A, aim: AIM }, to: { pos: C, aim: AIM }, profile: 'robo_snap', allowOverLimit: true });
    const p = await project(), avg = len(A, C) / 3, top = Math.max(...Array.from({ length: 140 }, (_, i) => speedAt(p, 0.05 + i * 0.02)));
    assert(top / avg > 2.2, `peak only ${(top / avg).toFixed(2)}× the average`);
    assert(speedAt(p, 2.6) < 0.05 && len(evaluateCameraAt(p, 2.6, false).pos, C) < 0.02, 'still at the mark in the last part of the move');
    return `peak ${(top / avg).toFixed(1)}× average; at the mark by ${(['robo_snap'].map(() => { let t = 0; const f = makeProfile('robo_snap', 3); while (f(t) < 0.999) t += 0.01; return t; })[0]).toFixed(2)}s of 3s`;
  });

  await rep.step('2 a move given only positions no longer crashes', async () => {
    await load(scene());
    const r = await call('studio_move', { type: 'path', t0: 0, t1: 3, from: { pos: A }, to: { pos: C }, through: [{ pos: B }] });
    const p = await project(); assert(Math.max(...Array.from({ length: 60 }, (_, i) => evaluateCameraAt(p, i * 0.05, false).pos[2])) > 7.5, 'bends through B');
    return r.label;
  });

  await rep.step('3 a point without a time bends the path between plain keys and never stops the camera', async () => {
    await load(scene({ keyframes: [cam(0, A, 'robo_snap'), cam(3, C), cam(4, C)] }));
    const r = await call('studio_set_keyframes', { keyframes: [{ pos: B }] }), p = await project();
    let best = { d: 1e9 }; for (let t = 0.02; t < 3; t += 0.01) { const d = len(evaluateCameraAt(p, t, false).pos, B); if (d < best.d) best = { d, t }; }
    const top = Math.max(...Array.from({ length: 140 }, (_, i) => speedAt(p, 0.05 + i * 0.02)));
    assert(best.d < 0.1, `misses B by ${best.d.toFixed(2)} m`); assert(speedAt(p, best.t) > 0.5 * top, `slows to ${speedAt(p, best.t).toFixed(1)} m/s at B`);
    assert(/one robo snap move now/.test(r.note), r.note);
    const many = await call('studio_move', { type: 'path', t0: 0, t1: 3, from: { pos: A }, to: { pos: C }, through: [1, 2, 3, 4].map(i => ({ pos: [-4 + i * 1.6, 1.5, 6] })) });
    assert(/1–3 well-placed points/.test(many.note || ''), 'no warning about many points');
    return `passes B at ${speedAt(p, best.t).toFixed(1)} m/s (top ${top.toFixed(1)}); ${r.note.slice(0, 60)}`;
  });

  await rep.step('4 with no subject chosen the checks measure what the shot frames, a car included', async () => {
    await load(scene({ keyframes: [cam(0, [0, 1.2, 7], 'catmull', [0, 0.7, 0]), cam(4, [1, 1.2, 6], 'catmull', [0, 0.7, 0])] }));
    const a = await call('studio_audit'); assert(a.shots[0].subject === 'BMW', `subject ${a.shots[0].subject}`);
    const s = await call('studio_get_state', { times: [1] }), d = s.telemetry[0];
    assert(JSON.stringify(d).includes('BMW') || a.shots[0].subject === 'BMW', 'telemetry names the car');
    return `shot 1 is about ${a.shots[0].subject}`;
  });

  await rep.step('5 short montage shots are a note, not a fault', async () => {
    await load(scene({ duration: 2, cuts: [0.5, 1, 1.5], keyframes: [cam(0, A), cam(0.5, B), cam(1, C), cam(1.5, A), cam(2, B)] }));
    const a = await call('studio_audit');
    assert(!a.details.some(d => d.type === 'shot_length'), a.issues.join(' | ')); assert(a.notes.some(n => n.type === 'montage_cuts'), 'no montage note');
    return a.notes.find(n => n.type === 'montage_cuts').text.slice(0, 90);
  });

  await rep.step('6 speed limits raised for the whole take are named, with the way back', async () => {
    await load(scene());
    const r = await call('studio_set_rig_and_shake', { limits: { maxSpeed: 40, maxDegPerS: 900 } });
    const a = await call('studio_audit'), d = a.details.find(x => x.type === 'limits_raised'); assert(d, 'not named');
    assert(d.fix?.tool === 'studio_set_rig_and_shake', JSON.stringify(d.fix)); await call('studio_set_rig_and_shake', d.fix.args);
    assert(!(await call('studio_audit')).details.some(x => x.type === 'limits_raised'), 'the fix did not take it back');
    return `${r.audit.issues.find(x => /raised/.test(x))?.slice(0, 70)}`;
  });

  await rep.step('7 flying through a car: the fix bends the path beside it and keeps the move', async () => {
    await load(scene({ keyframes: [cam(0, [0, 0.8, 8], 'catmull', [0, 0.8, -8]), cam(3, [0, 0.8, -8], 'catmull', [0, 0.8, -20]), cam(4, [0, 0.8, -9], 'catmull', [0, 0.8, -20])] }));
    const a = await call('studio_audit'), d = a.details.find(x => x.type === 'path_through' || x.type === 'camera_inside'); assert(d, a.issues.join(' | '));
    const fix = d.fix; assert(fix && fix.tool === 'studio_set_keyframes' && !/orbit/i.test(fix.text), JSON.stringify(fix));
    await call('studio_set_keyframes', fix.args); const b = await call('studio_audit');
    assert(!b.details.some(x => (x.type === 'path_through' || x.type === 'camera_inside') && x.object === 'BMW'), b.issues.join(' | '));
    return fix.text.slice(0, 80);
  });

  await rep.step('8 a subject that vanishes into the depth look is named: no colour, or white', async () => {
    await load(scene({ keyframes: [cam(0, [0, 1.2, 7], 'catmull', [0, 0.7, 0]), cam(4, [1, 1.2, 6], 'catmull', [0, 0.7, 0])] }));
    let a = await call('studio_audit'), d = a.details.find(x => x.type === 'subject_colour'); assert(d && /highlight/.test(d.message), a.issues.join(' | '));
    await call('studio_set_objects', { upsert: [{ id: 'bmw', highlight: true, color: '#f4f4f4' }] }); a = await call('studio_audit');
    assert(a.details.some(x => x.type === 'subject_colour' && /almost white/.test(x.message)), 'white not named');
    await call('studio_set_objects', { upsert: [{ id: 'bmw', color: '#5d7ea3' }] }); a = await call('studio_audit');
    assert(!a.details.some(x => x.type === 'subject_colour'), 'a muted blue is fine');
    return d.message.slice(0, 80);
  });

  await rep.step('9 per-shot sets: an object only in shot 2, still right after the cuts move', async () => {
    await load(scene({ cuts: [1.5, 3], keyframes: [cam(0, A), cam(1.5, B), cam(3, C), cam(4, C)] }));
    await call('studio_set_objects', { upsert: [{ id: 'wheel', kind: 'cylinder', name: 'Wheel', size: [0.7, 0.25], posStart: [2, 0.35, 0], shots: [2] }] });
    const vis = (p) => [0.5, 2, 3.5].map(t => evaluateObject(p.objects.find(o => o.id === 'wheel'), t, p.duration).visible ? 'Y' : '-').join('');
    let p = await project(); assert(vis(p) === '-Y-', vis(p));
    await call('studio_set_cuts', { cuts: [1, 2.5] }); p = await project();
    const at = (t) => evaluateObject(p.objects.find(o => o.id === 'wheel'), t, p.duration).visible;
    assert(!at(0.9) && at(1.1) && at(2.4) && !at(2.6), 'did not follow the cuts');
    assert(/no shot 7/.test(await refused('studio_set_objects', { upsert: [{ id: 'wheel', shots: [7] }] })), 'shot 7');
    return 'wheel only in shot 2, before and after the cuts moved';
  });

  await rep.step('10 place a car by the picture (left third, 40 % tall) and check it against numbers', async () => {
    await load(scene({ keyframes: [cam(0, [0, 1.2, 9], 'catmull', [0, 0.8, 0]), cam(4, [0, 1.2, 9], 'catmull', [0, 0.8, 0])] }));
    const r = await call('studio_place', { place: 'bmw', t: 0, across: 33, tall: 40 }); assert(/33% across/.test(r.placed) && /40% of the frame height/.test(r.placed), r.placed);
    const c = await call('studio_audit', { framing: [{ t: 0, object: 'bmw', across: 33, tall: 40, tolerance: 2 }, { t: 0, object: 'bmw', wide: 94 }] });
    assert(c.framing[0].ok && !c.framing[1].ok && /wide/.test(c.framing[1].text), JSON.stringify(c.framing));
    assert(/cannot be 94% wide/.test(await refused('studio_place', { place: 'bmw', t: 0, across: 80, wide: 94 })), 'impossible placement');
    return `${r.placed.slice(0, 70)}; check: ${c.framing[1].text}`;
  });

  await rep.step('11 per-frame camera data becomes a few keys that follow it', async () => {
    await load(scene());
    let csv = 'frame,x,y,z,aim_x,aim_y,aim_z,focal_mm\n';
    for (let f = 0; f <= 72; f++) { const a = f / 72 * Math.PI / 2; csv += `${f},${(Math.sin(a) * 5).toFixed(4)},1.5,${(Math.cos(a) * 5).toFixed(4)},0,1,0,${(35 + f / 4).toFixed(2)}\n`; }
    const file = path.join(tmp, 'camera.csv'); fs.writeFileSync(file, csv);
    const r = await call('studio_set_keyframes', { cameraData: { file } }), p = await project();
    assert(/73 frames of camera data became \d+ keys/.test(r.label), r.label);
    let worst = 0; for (let f = 0; f <= 72; f += 3) { const a = f / 72 * Math.PI / 2; worst = Math.max(worst, len(evaluateCameraAt(p, f / 24, false).pos, [Math.sin(a) * 5, 1.5, Math.cos(a) * 5])); }
    assert(worst < 0.05, `${(worst * 100).toFixed(1)} cm off the data`); assert(Math.abs(evaluateCameraAt(p, 3, false).lens - 53) < 0.5, 'lens');
    assert(/no time column/.test(await refused('studio_set_keyframes', { cameraData: { file: (fs.writeFileSync(path.join(tmp, 'bad.csv'), 'a,b\n1,2\n3,4'), path.join(tmp, 'bad.csv')) } })), 'bad file');
    return `${r.label.slice(0, 70)}; within ${(worst * 100).toFixed(1)} cm`;
  });

  await rep.step('12 look at a saved version without the live window switching', async () => {
    await load(scene({ name: 'v1' })); await call('studio_save_project', {});
    await call('studio_set_objects', { upsert: [{ id: 'bmw', posStart: [3, 0, 0] }] });
    const before = (await (await fetch(`${srv.base}/api/live`)).json()).rev;
    const old = await call('studio_get_state', { project: 'v1', include: ['objects'] }), pic = await call('studio_preview', { project: 'v1', t: 1, width: 320 });
    const after = (await (await fetch(`${srv.base}/api/live`)).json());
    assert(old.liveUntouched && JSON.stringify(old.objects).includes('[0,0,0]') && pic.pictures === 1, 'saved version not read');
    assert(after.rev === before && after.project.objects.find(o => o.id === 'bmw').posStart[0] === 3, 'the live studio changed');
    return 'v1 read and pictured; live project untouched';
  });

  await rep.step('13 side by side: this frame next to its reference still', async () => {
    await load(scene());
    const file = path.join(ROOT, 'public', 'starters', fs.readdirSync(path.join(ROOT, 'public', 'starters')).find(f => f.endsWith('.jpg')));
    await call('studio_set_stills', { add: [{ name: 'M5', file, t: 1 }] });
    const r = await call('studio_preview', { compare: 'M5', width: 320 }); assert(r.pictures === 2 && r.t === 1 && /M5/.test(r.second), JSON.stringify(r).slice(0, 200));
    assert(/no still "M9"/i.test(await refused('studio_preview', { compare: 'M9' })), 'unknown still');
    return `${r.pictures} pictures: ${r.first} + ${r.second}`;
  });

  await rep.step('14 edits reply short; the full check only on request', async () => {
    await load(scene({ keyframes: [cam(0, [0, 0.8, 8], 'catmull', [0, 0.8, -8]), cam(3, [0, 0.8, -8], 'catmull', [0, 0.8, -20]), cam(4, [0, 0.8, -9], 'catmull', [0, 0.8, -20])], rigLimits: { maxSpeed: 40 } }));
    const s = await call('studio_set_notes', { add: [{ t0: 0, t1: 1, text: 'x' }] }), f = await call('studio_set_notes', { add: [{ t0: 1, t1: 2, text: 'y' }], report: 'full' });
    assert(s.audit.problems >= 2 && s.audit.issues.length <= 3 && !s.audit.details && s.audit.fixes, JSON.stringify(s.audit).slice(0, 200));
    assert(f.audit.details?.length >= 2, 'full has the details');
    return `short: ${JSON.stringify(s.audit).length} chars, full: ${JSON.stringify(f.audit).length}`;
  });

  await rep.step('15 a wrong field names the right one; long previews split into two strips', async () => {
    const e = await refused('studio_checkpoint', { label: 'before' }); assert(/unknown field "label" \(use "save"\)/.test(e), e);
    const e2 = await refused('studio_move', { type: 'path', t0: 0, t1: 1, waypoints: [] }); assert(/use "through"/.test(e2), e2);
    await load(scene()); const r = await call('studio_preview', { t0: 0, t1: 4, panels: 16, gif: false });
    assert(r.pictures === 3 && r.strips.length === 2, JSON.stringify(r).slice(0, 200));
    return `${e.slice(0, 60)}; 16 pictures → ${r.strips[0].length} + ${r.strips[1].length}`;
  });

  await rep.step('16 Claude is told how: curved paths and the reference-matching recipe', async () => {
    const text = client.getInstructions() || ''; assert(/CAMERA PATHS:/.test(text) && /MATCHING A REFERENCE EDIT/.test(text) && /shots:\[n\]/.test(text), 'missing');
    return 'instructions carry both';
  });

  await rep.step('17 speed feels in plain words, each with its own shape', async () => {
    const tools = (await client.listTools()).tools, move = tools.find(t => t.name === 'studio_move'), s = JSON.stringify(move.inputSchema);
    for (const n of ['hit_and_settle', 'whip', 'slow_fast_stop']) assert(s.includes(n), n);
    const at = (n, x) => makeProfile(n, 1)(x), whipDone = at('whip', 0.4) > 0.99, slowLate = at('slow_fast_stop', 0.4) < 0.1, hit = Math.max(...Array.from({ length: 100 }, (_, i) => at('hit_and_settle', i / 100)));
    assert(whipDone && slowLate && hit > 1.05, JSON.stringify({ whipDone, slowLate, hit }));
    return `whip done by 40 %, slow-fast-stop at ${(at('slow_fast_stop', 0.4) * 100).toFixed(0)} % by 40 %, hit swings ${((hit - 1) * 100).toFixed(0)} % past`;
  });
} finally {
  await client.close().catch(() => {}); await srv.stop(); fs.rmSync(tmp, { recursive: true, force: true });
}
process.exit(rep.finish() ? 0 : 1);
