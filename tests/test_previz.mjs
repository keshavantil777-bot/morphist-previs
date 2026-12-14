#!/usr/bin/env node
// Product previz: object animation, effect shapes, timed camera check, fit to rig, loops, 3D file import, pictures for Claude,
// and the same controls by hand in the studio window.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ROOT, startServer, launchBrowser, openStudio, makeReporter, assert, sleep } from './harness.mjs';
import * as ops from '../lib/studio_ops.mjs';
import { evaluateCameraAt, runPhysicsAudit, imageSpinAt } from '../public/camera_engine.js';
import { evaluateObject, evaluateObjectPos, renderStateAt, inExports, startObjectKeys } from '../public/object_engine.js';
import { buildGeometry } from '../public/object_mesh.js';

const PORT = Number(process.env.TEST_PORT || 5899) + 8;
const rep = makeReporter('test_previz');
const near = (a, b, e = 1e-3) => [].concat(a).every((v, i) => Math.abs(v - [].concat(b)[i]) <= e);
const throwsNaming = (fn, word) => { try { fn(); } catch (e) { assert(e.message.includes(word), `error does not name "${word}": ${e.message}`); return e.message; } throw new Error(`no error for "${word}"`); };
const table = (over = {}) => ops.normalizeProject({ ...ops.createStarterScene('product_tabletop'), ...over });
const cam = (t, pos, extra = {}) => ({ t, pos, aim: [0, 0.42, 0], lens: 50, roll: 0, aperture: 4, focusDist: null, easing: 'catmull', ...extra });

await rep.step('object keys: rest, ease, slam, hold, carried fields, visibility', () => {
  const o = { id: 'A', kind: 'box', size: [1, 1, 1], posStart: [9, 9, 9], keyframes: [
    { t: 1, pos: [0, 0, 0], easing: 'ease' }, { t: 2, pos: [0, 1, 0], rot: [0, 90, 0], easing: 'slam' }, { t: 3, pos: [0, 0, 0], scale: 2, visible: false }] };
  const at = (t) => evaluateObject(o, t, 10);
  assert(near(at(0).pos, [0, 0, 0]) && near(at(1.5).pos, [0, 0.5, 0]), 'rest / ease');
  assert(at(2.5).pos[1] > 0.8 && near(at(3).pos, [0, 0, 0]), 'slam accelerates');
  assert(near(at(2.5).rot, [0, 90, 0]) && at(2.999).visible && !at(3).visible && near(at(3).scale, 2), 'carry / visible / scale');
  const line = { id: 'B', kind: 'box', size: [1, 1, 1], posStart: [0, 0, 0], posEnd: [4, 0, 0] }, was = [1, 3, 7].map(t => evaluateObjectPos(line, t, 10));
  startObjectKeys(line, 10);
  assert([1, 3, 7].every((t, i) => near(evaluateObjectPos(line, t, 10), was[i])), 'the first point changed the motion');
  return `slam at half time: ${at(2.5).pos[1].toFixed(2)} m of 1 m left`;
});
await rep.step('bullet time slows object keys like everything else', () => {
  let p = table(); p = ops.setObjectKeys(p, { id: 'HERO_PRODUCT', keyframes: [{ t: 0, pos: [0, 0, 0], easing: 'linear' }, { t: 10, pos: [10, 0, 0] }] }).project;
  const x = (q) => evaluateObjectPos(q.objects[0], evaluateCameraAt(q, 5, false).clocks.storyT, 10)[0];
  const normal = x(p), slow = x(ops.setTimeWarp(p, { add: [{ t0: 2, t1: 5, storyScale: 0.1, camScale: 1 }] }).project);
  assert(near(normal, 5, 0.01) && slow < 3, `${normal} / ${slow}`);
  return `${normal.toFixed(1)} m → ${slow.toFixed(1)} m`;
});
await rep.step('effect shapes have the documented sizes; lights and previz-only things stay out of exports', () => {
  const box = (o) => { const g = buildGeometry({ id: 'X', kind: 'cue', ...o }); g.computeBoundingBox(); const b = g.boundingBox; return [b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z, b.min.y]; };
  assert(near(box({ shape: 'strip', size: [1.2, 0.06, 0.06] }), [1.2, 0.06, 0.06, 0]), 'strip');
  assert(near(box({ shape: 'disc', size: [1, 0.02, 1] }).slice(0, 2), [1, 0.02], 0.01), 'disc');
  assert(near(box({ shape: 'cone', size: [1.2, 2, 1.2] }).slice(0, 2), [1.2, 2], 0.01), 'cone');
  const ring = { id: 'R', kind: 'cue', shape: 'ring', size: [0.1, 0.02, 0.4], cueStart: 4.85, cueEnd: 5.6, posStart: [0, 0, 0] };
  const s = (t) => renderStateAt(ring, t, t, 10, 'export');
  assert(!s(4.8).visible && s(4.9).opacity > 0.95 && s(5.4).opacity < 0.6 && !s(5.7).visible && s(5.225).progress > 0.49, 'ring life');
  const lamp = { id: 'L', kind: 'light', size: [1, 1, 1], posStart: [0, 0, 0] }, aid = { id: 'P', kind: 'box', renderIn: 'previz', size: [1, 1, 1], posStart: [0, 0, 0] };
  assert(!inExports(lamp) && !renderStateAt(lamp, 1, 1, 10, 'export').visible && renderStateAt(lamp, 1, 1, 10, 'director').visible, 'light');
  assert(!renderStateAt(aid, 1, 1, 10, 'export').visible && renderStateAt(aid, 1, 1, 10, 'final').visible, 'previz');
});
await rep.step('the camera check says when: peak time, key pair, value, limit', () => {
  const a = runPhysicsAudit(table({ keyframes: [cam(0, [0.8, 0.5, 0.8]), cam(4, [0.8, 0.5, 0.8]), cam(4.3, [-3, 0.5, 4]), cam(10, [-3, 0.5, 4])] }));
  const d = a.details.find(x => x.type === 'speed');
  assert(d && d.t >= 4 && d.t <= 4.3 && d.segment[0] === 4 && d.segment[1] === 4.3 && d.value > d.limit && d.limit === 8, JSON.stringify(d));
  return d.message;
});
await rep.step('fit_to_rig: within limits, same path, pinned keys stay', () => {
  const keys = [cam(0, [0.8, 0.5, 0.8]), cam(1, [1.2, 0.5, 0.5], { easing: 'robo_snap' }), cam(1.5, [-1.4, 0.6, 1.4], { easing: 'robo_snap' }), cam(6, [-1, 0.6, 1]), cam(10, [0.8, 0.5, 0.8])];
  const r = ops.fitRig(table({ keyframes: keys }), { pin: [6] });
  assert(r.before.maxSpeed > 8 && r.fits && r.after.maxSpeed <= 8 && r.after.maxRot <= 300, JSON.stringify([r.before, r.after, r.remaining]));
  assert(JSON.stringify(r.project.keyframes.map(k => k.pos)) === JSON.stringify(keys.map(k => k.pos)), 'positions moved');
  assert(r.project.keyframes[3].t === 6 && r.project.keyframes[0].t === 0 && r.project.keyframes[4].t === 10, 'pinned / end keys moved');
  return `${r.before.maxSpeed} → ${r.after.maxSpeed} m/s`;
});
await rep.step('loop: last frame = first frame, same speed through the seam, object mismatch is reported', () => {
  let p = ops.setOptics(table({ keyframes: [cam(0, [0.8, 0.5, 0.8]), cam(3, [-0.8, 0.6, 0.8]), cam(7, [-0.6, 0.5, -0.9]), cam(10, [2, 2, 2])] }), { loop: true }).project;
  const a = evaluateCameraAt(p, 0), b = evaluateCameraAt(p, 10), h = 1e-3, v = (x, y) => evaluateCameraAt(p, y, false).pos.map((q, i) => (q - evaluateCameraAt(p, x, false).pos[i]) / h);
  assert(near(a.pos, b.pos, 1e-6) && near(a.aim, b.aim, 1e-6) && near(v(0, h), v(10 - h, 10), 0.02), `${v(0, h)} / ${v(10 - h, 10)}`);
  assert(runPhysicsAudit(p).loop.clean, 'seam');
  p = ops.setObjectKeys(p, { id: 'HERO_PRODUCT', keyframes: [{ t: 0, pos: [0, 0.35, 0] }, { t: 9, pos: [0, 0.6, 0] }] }).project;
  const bad = runPhysicsAudit(p); assert(!bad.loop.clean && bad.issues.some(i => /Hero product/.test(i)), 'object jump missed');
});
await rep.step('a window that stops following eases away instead of jerking', () => {
  const p = ops.setRigAndShake(table({ keyframes: [cam(0, [0.8, 0.5, 0.8], { aim: [0.5, 0.2, -0.5] }), cam(10, [0.8, 0.5, 0.8], { aim: [0.5, 0.2, -0.5] })] }), { t0: 4, t1: 7, track: null }).project;
  const a = evaluateCameraAt(p, 3.99, false).aim, b = evaluateCameraAt(p, 4.01, false).aim, c = evaluateCameraAt(p, 5, false).aim;
  assert(Math.hypot(...a.map((v, i) => v - b[i])) < 0.03 && near(c, [0.5, 0.2, -0.5]), JSON.stringify([a, b, c]));
});
await rep.step('a held top-down shot does not turn', () => {
  const p = table({ trackedSubject: null, keyframes: [cam(0, [0.8, 0.6, 0.8]), cam(3, [0, 2, 0], { easing: 'hold' }), cam(5, [0, 2, 0]), cam(10, [0.8, 0.6, -0.8])] });
  assert(Math.abs(imageSpinAt(p, 4)) < 0.1, String(imageSpinAt(p, 4)));
});
await rep.step('ignored fields are errors that name the field', () => {
  const p = table(), up = (o) => () => ops.setObjects(p, { upsert: [o] });
  throwsNaming(up({ id: 'X', kind: 'box', size: [1, 1, 1], posStart: [0, 0, 0], sides: 6 }), 'sides');
  throwsNaming(up({ id: 'X', kind: 'pill', shape: 'ring' }), 'shape');
  throwsNaming(() => ops.setObjectKeys(p, { id: 'NOBODY', keyframes: [{ t: 0 }] }), 'NOBODY');
  const r = ops.setObjects(p, { upsert: [{ id: 'B', kind: 'box', size: [1, 1, 1], posStart: [0, 0, 0], cueStart: 2, cueEnd: 4 }] }).project.objects.find(o => o.id === 'B');
  assert(!evaluateObject(r, 1, 10).visible && evaluateObject(r, 3, 10).visible && !evaluateObject(r, 5, 10).visible, 'cueStart on a box');
  const atom = JSON.stringify(p); throwsNaming(() => ops.applyScene(p, { optics: { look: 'depth' }, objectKeys: [{ id: 'NOPE', keyframes: [{ t: 0 }] }] }), 'objectKeys'); assert(JSON.stringify(p) === atom, 'half-applied scene');
});

const srv = await startServer(PORT);
let client, browser;
try {
  client = new Client({ name: 'framezero-previz', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [`${ROOT}/mcp.mjs`], env: { ...process.env, FRAMEZERO_PORT: String(PORT), FRAMEZERO_NO_OPEN: '1' }, stderr: 'ignore' }));
  const raw = (name, args = {}) => client.callTool({ name, arguments: args }, undefined, { timeout: 180000 });
  const call = async (name, args) => { const r = await raw(name, args); if (r.isError) throw new Error(`${name}: ${r.content[0].text}`); let d; try { d = JSON.parse(r.content[0].text); } catch { d = r.content[0].text; } return { d, img: r.content.find(c => c.type === 'image') }; };
  const live = async () => (await (await fetch(`${srv.base}/api/live`)).json()).project;

  await rep.step('MCP: a misspelt field is refused by name', async () => {
    await call('studio_new_project', { name: 'previz', starter: 'product_tabletop' });
    const r = await raw('studio_set_optics', { aperture: 4, blurr: 2 }).catch(e => ({ isError: true, content: [{ text: e.message }] }));
    assert(r.isError && r.content[0].text.includes('blurr'), JSON.stringify(r.content)); return 'blurr';
  });
  await rep.step('MCP: after an update the tools swap themselves, without restarting Claude', async () => {
    const { utimesSync } = await import('node:fs'), { ToolListChangedNotificationSchema } = await import('@modelcontextprotocol/sdk/types.js');
    let told = false; client.setNotificationHandler(ToolListChangedNotificationSchema, () => { told = true; });
    const now = new Date(); utimesSync(`${ROOT}/mcp_server.mjs`, now, now);
    const d = (await call('studio_get_state', {})).d;   // the next call already runs on the new code
    await sleep(100);
    assert(told && d.name && (await client.listTools()).tools.length === 40, `told: ${told}`);
  });
  await rep.step('Tools from before an update get an error that says what to do, never a silent ok', async () => {
    const before = JSON.stringify(await live());
    const r = await fetch(`${srv.base}/api/live`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-FrameZero-Client': 'mcp' }, body: JSON.stringify({ source: 'mcp', project: { name: 'x' } }) });
    assert(r.status === 409 && /quit the Claude app/.test((await r.json()).error) && JSON.stringify(await live()) === before, String(r.status));
  });
  await rep.step('MCP: OBJ file → 3D model in the scene', async () => {
    const { writeFileSync } = await import('node:fs'); const f = `${srv.dataDir}/wedge.obj`;
    writeFileSync(f, 'v 0 0 0\nv 2 0 0\nv 0 1 0\nv 0 0 1\nv 2 0 1\nv 0 1 1\nf 1 3 2\nf 4 5 6\nf 1 2 5 4\nf 2 3 6 5\nf 1 4 6 3\n');
    await call('studio_import_model', { file: f, id: 'WEDGE', longestSide: 0.4, pos: [0.4, 0, 0] });
    const o = (await live()).objects.find(x => x.id === 'WEDGE');
    assert(o.kind === 'mesh' && near(o.size, [0.4, 0.2, 0.2]), JSON.stringify(o)); return JSON.stringify(o.size);
  });
  await rep.step('MCP: preview picture comes back inline in under a second', async () => {
    await call('studio_preview', { t: 1 });
    const t = Date.now(), r = await call('studio_preview', { t: 2 }), ms = Date.now() - t;
    assert(r.img?.mimeType === 'image/jpeg' && r.img.data.length > 4000 && ms < 1000, `${ms} ms`); return `${ms} ms`;
  });
  await rep.step('MCP: undo straight back to an earlier state', async () => {
    const a = (await call('studio_set_optics', { aperture: 5.6 })).d.rev;
    await call('studio_set_markers', { markers: [{ t: 1, label: 'x' }] }); await call('studio_set_optics', { look: 'greybox' });
    await call('studio_undo', { toRev: a });
    const p = await live(); assert(p.look === 'hybrid' && !(p.markers || []).length && p.keyframes[0].aperture === 5.6, 'state'); return `rev ${a}`;
  });
  await rep.step('MCP: video comes with a strip of pictures and a path', async () => {
    const r = await call('studio_render', { mode: 'mp4', start: 0, end: 0.5, width: 320, height: 180 });
    assert(r.img && /\.mp4$/.test(r.d.file || r.d.path || ''), JSON.stringify(r.d)); return r.d.file || r.d.path;
  });

  // ------------------------------------------------------------------ by hand, in the window
  browser = await launchBrowser(1366, 768);
  const { page, problems } = await openStudio(browser, srv.base, { width: 1366, height: 768 });
  const ev = (f, ...a) => page.evaluate(f, ...a), hero = () => ev(() => FRAMEZERO_API.getProject().objects.find(o => o.id === 'HERO_PRODUCT'));
  const click = (id) => ev((i) => document.getElementById(i).click(), id), type = (id, v) => ev((i, x) => { const e = document.getElementById(i); e.value = x; e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })); }, id, v);
  const menu = async (text) => { await sleep(60); await ev((t) => [...document.querySelectorAll('.fz-menu-item')].find(x => x.textContent.includes(t)).click(), text); await sleep(60); };
  const load = async (p) => { await ev((q) => FRAMEZERO_API.loadProject(q), p); await sleep(250); await ev(() => FRAMEZERO_API.timeline().host.selectObject('HERO_PRODUCT')); };

  await rep.step('window: movement points: add, raise, drag on the timeline, easing, delete', async () => {
    await load(ops.createStarterScene('product_tabletop'));
    await ev(() => FRAMEZERO_API.setTime(2)); await click('btnObjPoint');
    await ev(() => FRAMEZERO_API.setTime(3)); await type('objKY', '0.62'); await sleep(200);
    assert(near((await hero()).keyframes.map(k => k.t), [0, 2, 3]) && near((await hero()).keyframes[2].pos, [0, 0.62, 0]), JSON.stringify((await hero()).keyframes));
    const a = await ev(() => FRAMEZERO_API.timeline().locate('objKey', 2)), b = await ev(() => FRAMEZERO_API.timeline().laneXY('objects', 5));
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x - 30, a.y, { steps: 4 }); await page.mouse.move(b.x, a.y); await page.mouse.up(); await sleep(120);
    assert(near((await hero()).keyframes[2].t, 5, 0.05), 'drag');
    await page.mouse.click(b.x, a.y, { button: 'right' }); await menu('slams');
    assert((await hero()).keyframes[2].easing === 'slam', 'easing');
    await page.keyboard.press('Delete'); await sleep(80); assert((await hero()).keyframes.length === 2, 'delete');
    await click('btnObjStill'); await sleep(80); assert(!(await hero()).keyframes, 'clear');
  });
  await rep.step('window: dragging on the map moves one point, not the whole path', async () => {
    const p = table(); await load(ops.setObjectKeys(p, { id: 'HERO_PRODUCT', keyframes: [{ t: 0, pos: [0, 0.35, 0] }, { t: 4, pos: [0, 0.35, 0.4] }] }).project);
    await ev(() => { FRAMEZERO_API.setTime(4); }); await sleep(350);
    const c = await ev(() => { const r = document.getElementById('planCanvas').getBoundingClientRect(); return FRAMEZERO_DEBUG.planScreenOfObject ? FRAMEZERO_DEBUG.planScreenOfObject('HERO_PRODUCT') : { x: r.left, y: r.top }; });
    await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(c.x + 25, c.y, { steps: 3 }); await page.mouse.up(); await sleep(100);
    const k = (await hero()).keyframes; assert(k.length === 2 && near(k[0].pos, [0, 0.35, 0]) && k[1].pos[0] > 0.05, JSON.stringify(k)); return `${k[1].pos[0]} m sideways`;
  });
  await rep.step('window: new shapes, effects, loop, tabletop; speed fixed with one button', async () => {
    const n = await ev(() => FRAMEZERO_API.getProject().objects.length);
    await click('btnAddShape'); await menu('Hexagon'); await click('btnAddEffect'); await menu('Shockwave');
    const p = await ev(() => FRAMEZERO_API.getProject()), [hex, ring] = p.objects.slice(n);
    assert(hex.kind === 'cylinder' && hex.sides === 6 && ring.shape === 'ring' && ring.size[2] < 1, JSON.stringify([hex, ring]));
    await click('chkLoop'); await sleep(60); const q = await ev(() => FRAMEZERO_API.getProject());
    assert(q.loop === true && near(q.keyframes[0].pos, q.keyframes.at(-1).pos), 'loop');
    await load({ ...table(), keyframes: [cam(0, [0.8, 0.5, 0.8]), cam(1, [1.2, 0.5, 0.5]), cam(1.3, [-1.4, 0.6, 1.4]), cam(10, [-0.8, 0.5, 0.8])] });
    await click('auditBadge'); await sleep(60); assert(await ev(() => /Show second/.test(document.getElementById('auditBody').textContent)), 'no times'); await click('btnFitRig'); await sleep(200);
    assert((await ev(() => document.getElementById('auditBadge').textContent)) === 'Camera OK', await ev(() => document.getElementById('auditBody').innerText));
  });
  await rep.step('no console or shader errors, layout fits 1366 px', async () => {
    assert(!problems.length, problems.slice(0, 4).join(' | ')); assert(await ev(() => document.documentElement.scrollWidth <= innerWidth), 'too wide');
  });
} finally {
  await client?.close().catch(() => {}); await browser?.close(); await srv.stop();
}
process.exit(rep.finish() ? 0 : 1);
