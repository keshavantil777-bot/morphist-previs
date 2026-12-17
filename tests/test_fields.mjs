#!/usr/bin/env node
// A promise to apps that reuse the engine: fields Morphist Previs does not know are KEPT, on the project, on objects, on camera
// points and on notes. They survive repair, every engine and Claude operation, the server (live sync, save, load) and edits in
// the window. Example: another app stores { ref: 'cast_1' } on a stand-in to tie it to a cast picture.
// If this test fails, a change started dropping somebody else's data: fix the change, never this test.
import fs from 'node:fs';
import { startServer, launchBrowser, openStudio, makeReporter, assert } from './harness.mjs';
import { repairProject, syncShotSets, setDuration, createStarterScene } from '../public/presets.js';
import { applyBuiltInMoveTo } from '../public/camera_engine.js';
import { cameraMove, placeIt, matchFrame, setActions, objfix, setCurve, retimeRange } from '../public/shot_tools.js';
import { setObjects, setObjectKeys, setKeyframes, setCuts, setOptics, setRigAndShake, setTimeWarp, setNotes, setMarkers, camfix, applyMove, fitRig, setStills } from '../lib/studio_ops.mjs';

const PORT = Number(process.env.TEST_PORT || 5894), rep = makeReporter('test_fields');
const EXTRA = { ref: 'cast_1', prodstage: { castPicture: 'anna.jpg', locked: true, tags: ['hero'] } };

/** A sound project with foreign fields on every level. */
function tagged() {
  const p = repairProject(createStarterScene('minimal_void'));
  p.prodstage = { projectId: 'ps_42', version: 3 };
  const hero = p.objects.find(o => o.kind === 'pill');
  Object.assign(hero, structuredClone(EXTRA));
  p.objects.push({ id: 'can', kind: 'cylinder', name: 'Can', size: [0.066, 0.12, 0.066], color: '#5d7ea3', highlight: true, posStart: [0.6, 0, 0.6], posEnd: [0.6, 0, 0.6], rotY: 0, ref: 'prop_7' });
  for (const k of p.keyframes) k.prodstage = { take: 1 };
  p.notes = [{ t0: 0, t1: 2, text: 'Anna looks up', prodstage: { line: 12 } }];
  return { p, heroId: hero.id };
}

/** Every foreign field still there? Camera points are checked only where the operation keeps the points. */
function kept(p, heroId, where, { keys = false } = {}) {
  const hero = p.objects.find(o => o.id === heroId), can = p.objects.find(o => o.id === 'can');
  assert(p.prodstage?.projectId === 'ps_42', `${where}: project.prodstage was dropped`);
  assert(hero && hero.ref === 'cast_1' && JSON.stringify(hero.prodstage) === JSON.stringify(EXTRA.prodstage), `${where}: the person's ref / prodstage was dropped`);
  assert(can?.ref === 'prop_7', `${where}: the can's ref was dropped`);
  assert(p.notes.find(n => n.text === 'Anna looks up')?.prodstage?.line === 12, `${where}: the note's prodstage was dropped`);
  if (keys) assert(p.keyframes.some(k => k.prodstage?.take === 1), `${where}: camera point fields were dropped`);
}

const srv = await startServer(PORT);
let browser;
try {
  await rep.step('1 repair keeps foreign fields on every level, and changes nothing twice', async () => {
    const { p, heroId } = tagged(), once = repairProject(structuredClone(p)), twice = repairProject(structuredClone(once));
    kept(once, heroId, 'repairProject', { keys: true });
    assert(JSON.stringify(once) === JSON.stringify(twice), 'a second repair changed the project');
    return 'project, objects, camera points and notes';
  });

  await rep.step('2 every engine operation keeps them', async () => {
    const { p, heroId } = tagged(), ops = {
      cameraMove: (q) => cameraMove(q, { type: 'orbit', around: heroId, amount: 90, t0: 0, duration: 3 }).project,
      placeIt: (q) => placeIt(q, { place: 'can', t: 0, across: 60, tall: 10 }).project,
      matchFrame: (q) => matchFrame(q, { t: 0, targets: [{ object: heroId, x: 45, y: 55 }] }).project,
      setActions: (q) => setActions(q, { actions: [{ action: 'hold', object: 'can', by: `${heroId}.hand_R`, t0: 0 }] }).project,
      objfix: (q) => objfix(q, { op: 'nudge', object: heroId, direction: 'screen_left', amount: 0.1 }).project,
      setCurve: (q) => setCurve(cameraMove(q, { type: 'push', t0: 0, duration: 3 }).project, { channel: 'speed', t: 1, preset: 'robo_snap' }).project,
      retimeRange: (q) => retimeRange(q, { t0: 0, t1: q.duration, newDuration: q.duration + 2 }).project,
      syncShotSets: (q) => { const r = structuredClone(q); r.cuts = [2]; r.objects.find(o => o.id === 'can').shots = [2]; syncShotSets(r); return r; },
      setDuration: (q) => { const r = structuredClone(q); setDuration(r, 9); return r; },
      builtInMove: (q) => { const r = structuredClone(q); applyBuiltInMoveTo(r, 'orbit_180', 0, 4); return r; },
    }, done = [];
    for (const [name, op] of Object.entries(ops)) { kept(repairProject(op(structuredClone(p))), heroId, name); done.push(name); }
    return `${done.length} operations`;
  });

  await rep.step('3 every operation Claude uses keeps them, including edits of that very object', async () => {
    const { p, heroId } = tagged(), ops = {
      setObjects_edit: (q) => setObjects(q, { upsert: [{ id: heroId, color: '#4f7cc9', posStart: [0.2, 0, 0] }] }).project,
      setObjects_add: (q) => setObjects(q, { upsert: [{ id: 'box1', kind: 'box', name: 'Box', size: [1, 1, 1], posStart: [3, 0, 0] }] }).project,
      setObjectKeys: (q) => setObjectKeys(q, { id: heroId, keyframes: [{ t: 0, pos: [0, 0, 0] }, { t: 2, pos: [1, 0, 0] }] }).project,
      setKeyframes: (q) => setKeyframes(q, { keyframes: [{ pos: [2, 1.6, 4] }] }).project,
      setCuts: (q) => setCuts(q, { cuts: [2] }).project,
      setOptics: (q) => setOptics(q, { look: 'sketch', lens: 50, t: 0 }).project,
      setRigAndShake: (q) => setRigAndShake(q, { rig: 'handheld' }).project,
      setTimeWarp: (q) => setTimeWarp(q, { add: [{ t0: 1, t1: 2, storyScale: 0.2 }] }).project,
      setNotes: (q) => setNotes(q, { add: [{ t0: 2, t1: 3, text: 'more' }] }).project,
      setMarkers: (q) => setMarkers(q, { add: [{ t: 1, label: 'hit' }] }).project,
      camfix: (q) => camfix(q, { op: 'closer', amount: 0.3, t: 0 }).project,
      applyMove: (q) => applyMove(q, { move: 'push_in', t0: 0, t1: 3 }).project,
      fitRig: (q) => fitRig(q, {}).project,
      setStills: (q) => setStills(q, { add: [] }).project,
    }, done = [];
    for (const [name, op] of Object.entries(ops)) {
      let out; try { out = op(structuredClone(p)); } catch (e) { throw new Error(`${name} failed to run: ${e.message}`); }
      kept(repairProject(out), heroId, name); done.push(name);
    }
    return `${done.length} operations`;
  });

  const { p: live, heroId } = tagged();

  await rep.step('4 the server keeps them: live sync, saving and opening again', async () => {
    let r = await fetch(`${srv.base}/api/live`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: live, source: 'test' }) });
    assert(r.ok, `live POST ${r.status}`);
    kept((await (await fetch(`${srv.base}/api/live`)).json()).project, heroId, 'live sync', { keys: true });
    r = await fetch(`${srv.base}/api/projects/fields_kept`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(live) });
    assert(r.ok, `save ${r.status}`);
    kept(await (await fetch(`${srv.base}/api/projects/fields_kept`)).json(), heroId, 'save and open', { keys: true });
    const onDisk = JSON.parse(fs.readFileSync(`${srv.dataDir}/projects/fields_kept.json`, 'utf8'));
    kept(onDisk, heroId, 'the file on disk', { keys: true });
    return 'live, saved, file on disk';
  });

  await rep.step('5 the window keeps them while you edit and it syncs back', async () => {
    browser = await launchBrowser();
    const { page } = await openStudio(browser, srv.base);
    await page.waitForFunction(() => window.FRAMEZERO_API?.getProject?.()?.prodstage?.projectId === 'ps_42', { timeout: 15000 });
    await page.evaluate(() => { window.FRAMEZERO_API.setTime(1.5); });
    await page.click('#btnAddKey');                                     // + Camera point
    await page.click('[data-look="sketch"], button[data-look="sketch"]').catch(() => {});
    await page.evaluate(() => window.FRAMEZERO_API.flushSync?.());
    await new Promise(r => setTimeout(r, 800));
    const back = (await (await fetch(`${srv.base}/api/live`)).json()).project;
    assert(back.keyframes.length > live.keyframes.length, 'the window edit did not reach the server');
    kept(back, heroId, 'window edit', { keys: true });
    return `${back.keyframes.length} camera points after the edit`;
  });
} finally {
  await browser?.close().catch(() => {});
  await srv.stop();
}
process.exit(rep.finish() ? 0 : 1);
