#!/usr/bin/env node
// Robustness: hostile / malformed requests, broken project files, and every way one project could overwrite another.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { ROOT, startServer, launchBrowser, openStudio, waitFor, makeReporter, assert, sleep } from './harness.mjs';
import { repairProject, createStarterScene, safeName, captureMoveFrom, applySavedMoveTo, setDuration } from '../public/presets.js';
import { evaluateCameraAt, evaluateClocks, runPhysicsAudit, roboSnap, len3, sub3 } from '../public/camera_engine.js';
import { shotList, setCuts } from '../lib/studio_ops.mjs';

const PORT = Number(process.env.TEST_PORT || 5896);
const rep = makeReporter('test_robust');
const srv = await startServer(PORT);
const browser = await launchBrowser();
const files = () => fs.readdirSync(path.join(srv.dataDir, 'projects')).filter(f => f.endsWith('.json')).sort();
const onDisk = (n) => JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'projects', `${n}.json`), 'utf8'));
const write = (n, text) => fs.writeFileSync(path.join(srv.dataDir, 'projects', `${n}.json`), text);
const raw = (text) => new Promise(resolve => {
  const s = net.connect(PORT, '127.0.0.1', () => s.write(text));
  let out = '';
  s.on('data', d => { out += d; }); s.on('error', () => {}); s.on('close', () => resolve(out));
  setTimeout(() => s.destroy(), 700);
});
const status = (text) => Number(/^HTTP\/1\.1 (\d+)/.exec(text)?.[1] || 0);
const post = async (u, body, headers = {}) => (await fetch(srv.base + u, { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) })).status;
const alive = async () => { await sleep(150); assert(srv.child.exitCode === null, 'server process died'); assert((await fetch(`${srv.base}/api/health`)).ok, 'server not answering'); };

try {
  await rep.step('Server survives malformed URLs and bodies, answers 4xx', async () => {
    for (const u of ['//', '//x', '/%', '/%zz', '/..%2f..%2fserve.mjs', 'nonsense']) await raw(`GET ${u} HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nConnection: close\r\n\r\n`);
    await alive();
    const got = [await post('/api/live', '{oops'), await post('/api/live', 'null'), await post('/api/live', { project: [] }), await post('/api/profile', '[]'),
      await post('/api/projects/x', 'null'), await post('/api/export-file', {}), await post('/api/export-file', { filename: 'a.png', dataUrl: 'data:image/png;base64,' })];
    assert(got.every(s => s === 400), `statuses ${got}`);
    assert(!fs.readdirSync(path.join(srv.dataDir, 'exports')).length, 'junk written to exports/');
    assert(JSON.parse(fs.readFileSync(path.join(srv.dataDir, 'studio.profile.json'), 'utf8')).studio, 'profile clobbered');
    await alive();
  });

  await rep.step('Other websites cannot read or write (Origin + Host check)', async () => {
    const p = createStarterScene('minimal_void');
    assert(await post('/api/projects/hack', p, { Origin: 'https://evil.example', 'Content-Type': 'text/plain' }) === 403, 'cross-site write accepted');
    assert(await post('/api/projects/hack', p, { Origin: 'null' }) === 403, 'sandboxed-frame write accepted');
    assert(status(await raw('GET /api/projects HTTP/1.1\r\nHost: evil.example\r\nConnection: close\r\n\r\n')) === 403, 'DNS rebinding read accepted');
    assert(!files().length, 'file written');
    assert(await post('/api/live/activity', { text: 'hi' }, { Origin: srv.base }) === 200, 'own page blocked');
    assert(status(await raw(`GET / HTTP/1.1\r\nHost: localhost:${PORT}\r\nConnection: close\r\n\r\n`)) === 200, 'localhost blocked');
  });

  await rep.step('Video exports with codec parameters decode to the exact bytes', async () => {
    const bytes = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3]);
    const r = await (await fetch(`${srv.base}/api/export-file`, { method: 'POST', body: JSON.stringify({ filename: 'v.webm', dataUrl: `data:video/webm;codecs=vp9;base64,${bytes.toString('base64')}` }) })).json();
    assert(fs.readFileSync(r.abs).equals(bytes), 'bytes differ');
    fs.rmSync(r.abs);
  });

  await rep.step('Names: every script stays distinct, reserved names are safe', async () => {
    const p = createStarterScene('minimal_void');
    for (const n of ['गली', 'रात', 'CON', '夜の路地']) assert(await post(`/api/projects/${encodeURIComponent(n)}`, { ...p, name: n }) === 200, `save ${n}`);
    for (const n of ['गली', 'रात', 'CON', '夜の路地']) {
      const got = await (await fetch(`${srv.base}/api/projects/${encodeURIComponent(n)}`)).json();
      assert(got.name === n, `${n} read back as ${got.name}`);
    }
    assert(safeName('a/b:c') === 'a_b_c' && safeName('  ') === 'untitled' && safeName('../x') === 'x', 'safeName rules');
    assert(files().length === 4, files().join());
    files().forEach(f => fs.rmSync(path.join(srv.dataDir, 'projects', f)));
  });

  await rep.step('repairProject: sound projects stay byte-identical, broken ones become usable', async () => {
    for (const id of ['alley_chase', 'product_comp', 'dialogue_two', 'minimal_void', 'product_tabletop']) {
      const a = JSON.stringify(createStarterScene(id)), b = JSON.parse(a);
      repairProject(b);
      assert(JSON.stringify(b) === JSON.stringify(repairProject(JSON.parse(JSON.stringify(b)))), `${id}: not idempotent`);
      for (const [k, v] of Object.entries(JSON.parse(a))) assert(JSON.stringify(b[k]) === JSON.stringify(v), `${id}.${k} changed`);
    }
    const p = repairProject({ duration: '8', keyframes: [{ t: 5, pos: ['1', 2, null] }, { t: 1 }, null, { t: 'x' }], objects: [{ id: 'A', size: [0, 1, 1] }, { id: 'A' }, 3], cuts: [9, 'a', 4, 2] });
    assert(p.duration === 8 && p.cuts.join() === '2,4,9' && p.keyframes.map(k => k.t).join() === '1,5', JSON.stringify(p));
    assert(new Set(p.objects.map(o => o.id)).size === 2 && p.objects[0].size[0] > 0, 'objects');
    for (const bad of [null, 5, 'x', []]) { let threw = false; try { repairProject(bad); } catch { threw = true; } assert(threw, `accepted ${JSON.stringify(bad)}`); }
  });

  await rep.step('Saved move: captured from one shot, re-timed into another, other shots untouched', async () => {
    const p = createStarterScene('alley_chase');
    const move = { name: 'm', ...captureMoveFrom(p, 4, 8.2) };
    assert(move.rig === 'robo_arm' && move.keyframes.length === 4 && move.timeWarps.length === 1, JSON.stringify(move).slice(0, 200));
    const before = JSON.stringify(p.keyframes.filter(k => k.t < 8.2));
    applySavedMoveTo(p, move, 8.2, 12);
    const inShot = p.keyframes.filter(k => k.t >= 8.2);
    assert(inShot.length === 4 && inShot[0].t === 8.2 && inShot.at(-1).t === 12, inShot.map(k => k.t).join());
    assert(JSON.stringify(p.keyframes.filter(k => k.t < 8.2)) === before, 'earlier shots changed');
    assert(p.timeWarps.length === 2 && p.timeWarps[1].t0 >= 8.2 && p.timeWarps[1].t1 <= 12, JSON.stringify(p.timeWarps));
  });

  await rep.step('Changing the take length: existing frames stay identical, nothing is lost', async () => {
    const p = createStarterScene('alley_chase'), c = structuredClone(p);
    setDuration(c, 6);
    for (let t = 0; t < 5.95; t += 1 / 24) {
      const a = evaluateCameraAt(p, t), b = evaluateCameraAt(c, t);
      assert(len3(sub3(a.pos, b.pos)) < 1e-6 && len3(sub3(a.aim, b.aim)) < 1e-4, `frame at ${t.toFixed(2)}s changed`);
    }
    const saved = repairProject(JSON.parse(JSON.stringify(c)));
    setDuration(saved, 12);
    assert(JSON.stringify(saved) === JSON.stringify(p), 'shorten + save + lengthen does not restore the take');
    setDuration(c, 20);
    assert(c.rigRegions.at(-1).t1 === 12, 'a cropped-away region must not grow');
    setDuration(saved, 6);
    assert(shotList(saved).map(s => s.t1).join() === '4,6', JSON.stringify(shotList(saved)));
    assert(setCuts(saved, { add: [2] }).project.cuts.join() === '2,4,8.2', 'adding a cut dropped the hidden one');
    const d = createStarterScene('alley_chase'); setDuration(d, 20);
    assert(d.rigRegions.at(-1).t1 === 20, 'last rig must cover the added time');
  });

  await rep.step('Physics audit sees the true peak of a short whip; snap curve has no jump at its ends', async () => {
    const k = (t, aim, easing) => ({ t, pos: [0, 1.5, 5], aim, lens: 35, aperture: 4, easing });
    const p = repairProject({ duration: 4, rig: 'robo_arm', keyframes: [k(0, [0, 1.5, 0], 'hold'), k(1, [0, 1.5, 0], 'robo_snap'), k(1.3, [5, 1.5, 5], 'hold'), k(4, [5, 1.5, 5], 'hold')] });
    const a = runPhysicsAudit(p);
    assert(a.maxRot > 1100 && !a.pass, `read ${a.maxRot}°/s`);
    assert(roboSnap(1e-4) < 1e-4 && roboSnap(1 - 1e-4) > 1 - 1e-4 && Math.abs(roboSnap(0.5) - 0.5) < 1e-9, 'snap curve');
    return `${a.maxRot}°/s`;
  });

  await rep.step('FPV banking: no roll pop at shot starts / ends, never baked into keys', async () => {
    const k = (t, a) => ({ t, pos: [Math.cos(a) * 14, 3, Math.sin(a) * 14], aim: [0, 1, 0], lens: 20, aperture: 4, easing: 'catmull' });
    const p = repairProject({ duration: 6, rig: 'fpv_drone', fpvBank: 0.45, cuts: [3], keyframes: [k(0, 0), k(1, 0.8), k(2, 1.6), k(2.96, 2.4), k(3, 0), k(4, -0.8), k(5, -1.6), k(6, -2.4)] });
    let worst = 0;
    const roll = (f) => evaluateCameraAt(p, f / 24, false).roll;
    for (let f = 0; f < 144; f++) if (f !== 71) worst = Math.max(worst, Math.abs(roll(f + 1) - roll(f)));
    assert(worst < 1.2 && Math.abs(roll(0)) > 1, `roll steps ${worst.toFixed(1)}° in one frame`);
    assert(Math.abs(evaluateCameraAt(p, 1.5, false).keyRoll) < 0.01, 'bank would be stored in a new key and applied twice');
    return `largest step ${worst.toFixed(1)}°`;
  });

  await rep.step('Clock solver: matches direct integration and stays fast on long takes', async () => {
    const p = createStarterScene('alley_chase');
    p.duration = 45; p.timeWarps = [0, 1, 2, 3].map(i => ({ t0: 5 + i * 9, t1: 8 + i * 9, storyScale: 0.1, camScale: 0.5, blend: 0.25 }));
    const full = evaluateClocks(p, 45).storyT;                  // 33 s at 1× and 12 s at 0.1×, minus the blends (8 × 0.25 s × 0.45)
    assert(Math.abs(full - (33 + 1.2 - 0.9)) < 0.01, `story clock ${full}`);
    const t0 = performance.now();
    for (let i = 0; i < 400; i++) evaluateCameraAt(p, 40 + i / 200);
    const ms = (performance.now() - t0) / 400;
    assert(ms < 0.15, `${ms.toFixed(3)} ms per camera evaluation`);
    return `${ms.toFixed(3)} ms each`;
  });

  // ---------------------------------------------------------------- in the browser
  const mine = createStarterScene('alley_chase');
  mine.notes = [{ t0: 0, t1: 1, text: 'MY HOURS OF WORK' }];
  write('alley_chase_hybrid', JSON.stringify(mine));
  const { page, problems } = await openStudio(browser, srv.base);
  const proj = () => page.evaluate(() => window.FRAMEZERO_API.getProject());
  const toasts = () => page.$eval('#toasts', el => el.textContent);
  const nameIs = (n) => waitFor(async () => (await proj()).name === n, { label: `name "${n}"` });
  const rename = async (text) => { await page.click('#projectName', { clickCount: 3 }); await page.keyboard.type(text); };
  const openCard = async (name) => {
    await page.evaluate(() => document.getElementById('btnProjects').click());
    const sel = () => page.$$eval('#projectList .proj-card', (els, n) => els.findIndex(e => e.querySelector('.pname').textContent === n), name);
    await waitFor(async () => (await sel()) >= 0, { label: `card ${name}` });
    // by element, not by position: an autosave may re-sort the list in between
    await page.evaluate((n) => [...document.querySelectorAll('#projectList .proj-card')].find(e => e.querySelector('.pname').textContent === n).querySelector('[data-a="open"]').click(), name);
  };
  const safe = () => assert(onDisk('alley_chase_hybrid').notes[0]?.text === 'MY HOURS OF WORK', 'saved project was OVERWRITTEN');

  await rep.step('First launch, a starter and a new project never overwrite a saved one', async () => {
    await nameIs('alley_chase_hybrid_2');
    await page.evaluate(() => window.FRAMEZERO_API.save());
    safe();
    await page.evaluate(() => document.getElementById('btnProjects').click());
    await page.click('#starterList .proj-card');
    await nameIs('alley_chase_hybrid_3');
    await page.evaluate(() => window.FRAMEZERO_API.save());
    await page.evaluate(() => document.getElementById('btnProjects').click());
    await page.type('#newProjName', 'alley_chase_hybrid');
    await page.keyboard.press('Enter');
    await nameIs('alley_chase_hybrid_4');
    await waitFor(() => files().includes('alley_chase_hybrid_4.json'), { label: 'new file' });
    safe();
    return files().join(', ');
  });

  await rep.step('An untouched starter leaves no file; the first edit saves it', async () => {
    const before = files().join();
    for (const i of [2, 3]) {
      await page.evaluate((n) => { document.getElementById('btnProjects').click(); document.querySelectorAll('#starterList .proj-card')[n - 1].click(); }, i);
      await sleep(2900);
    }
    assert(files().join() === before, `browsing starters left files: ${files()}`);
    await page.evaluate(() => { const el = document.getElementById('selDuration'); el.value = '8'; el.dispatchEvent(new Event('change', { bubbles: true })); });
    const n = (await proj()).name;
    await waitFor(() => files().includes(`${n}.json`), { label: 'autosave after the first edit' });
    await page.evaluate(() => { const p = window.FRAMEZERO_API.getProject(); p.duration = 7.5; window.FRAMEZERO_API.loadProject(p); });
    assert(await page.$eval('#selDuration', el => el.value === '7.5' && el.selectedOptions[0].textContent === '7.5s'), 'unlisted length shown blank');
  });

  await rep.step('Renaming: no half-typed files, taken names step aside, Ctrl+S inside the field saves', async () => {
    const n0 = files().length;
    await rename('alley');
    await sleep(3000);                          // longer than the autosave delay
    assert(files().length === n0, `half-typed name was saved: ${files()}`);
    await page.keyboard.type('_final');
    await page.keyboard.down('Control'); await page.keyboard.press('KeyS'); await page.keyboard.up('Control');
    await waitFor(() => files().includes('alley_final.json'), { label: 'Ctrl+S with the new name' });
    assert(onDisk('alley_final').name === 'alley_final', 'name inside file');
    await rename('alley_chase_hybrid');
    await page.keyboard.press('Enter');
    await waitFor(async () => /^alley_chase_hybrid_\d$/.test((await proj()).name), { label: 'free name' });
    assert(/already a saved project/.test(await toasts()), 'no explanation shown');
    safe();
  });

  await rep.step('Switching projects during a save keeps the last edit', async () => {
    const from = (await proj()).name;
    await page.evaluate(async () => {
      const orig = window.fetch;
      window.fetch = async (u, o) => { if (String(u).startsWith('/api/projects/') && o?.method === 'POST') await new Promise(r => setTimeout(r, 500)); return orig(u, o); };
      window.__unslow = () => { window.fetch = orig; };
      window.FRAMEZERO_API.save();                                   // save in flight…
      await new Promise(r => setTimeout(r, 100));
      const el = document.getElementById('sldLens');
      el.value = '88'; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true }));   // …then one more edit
    });
    await openCard('alley_chase_hybrid');
    await nameIs('alley_chase_hybrid');
    await page.evaluate(() => window.__unslow());
    assert(onDisk(from).keyframes.some(k => k.lens === 88), 'last edit before switching was lost');
    safe();
  });

  await rep.step('Damaged and hand-written files: clear message or repaired, page keeps working', async () => {
    write('broken', '{"name":"broken","keyframes":[');
    write('copied_by_hand', JSON.stringify({ name: 'alley_chase_hybrid', keyframes: [{ t: 0 }] }));
    await openCard('broken');
    await waitFor(async () => /Could not open "broken"/.test(await toasts()), { label: 'damage message' });
    assert(fs.readFileSync(path.join(srv.dataDir, 'projects', 'broken.json'), 'utf8').length === 30, 'damaged file was touched');
    await page.click('#btnCloseDrawer');
    await openCard('copied_by_hand');
    await nameIs('copied_by_hand');              // must not save back over the project it was copied from
    await sleep(300);
    assert((await page.evaluate(() => window.FRAMEZERO_API.renderFrameDataURL(1, 160, 90).length)) > 200, 'does not render');
    const imp = path.join(srv.dataDir, 'import.json');
    fs.writeFileSync(imp, 'hello');
    await (await page.$('#fileImportJSON')).uploadFile(imp);
    await waitFor(async () => /not a Morphist Previs project/.test(await toasts()), { label: 'import message' });
    fs.writeFileSync(imp, JSON.stringify({ ...createStarterScene('minimal_void'), name: 'alley_chase_hybrid' }));
    await (await page.$('#fileImportJSON')).uploadFile(imp);
    await waitFor(async () => /^alley_chase_hybrid_\d$/.test((await proj()).name), { label: 'import under a free name' });
    safe();
  });

  await rep.step('Shortcuts still work after using a slider, list or checkbox with the mouse', async () => {
    const playing = () => page.evaluate(() => window.FRAMEZERO_API.getState().playing);
    const t = () => page.evaluate(() => window.FRAMEZERO_API.getState().t);
    await page.evaluate(() => window.FRAMEZERO_API.setTime(1));
    await page.click('#sldLens');
    assert(await page.evaluate(() => document.activeElement.id === 'sldLens'), 'slider not focused');
    await page.keyboard.press('Space'); assert(await playing(), 'Space dead after slider');
    await page.keyboard.press('Space'); assert(!(await playing()), 'Space does not stop');
    const t0 = await t();
    await page.keyboard.press('ArrowRight');
    assert(await t() === t0, 'arrow should move the focused slider, not the playhead');
    const lens = (await proj()).keyframes.map(k => k.lens).join();
    await page.evaluate(() => window.FRAMEZERO_API.flushSync());
    await page.keyboard.down('Control'); await page.keyboard.press('KeyZ'); await page.keyboard.up('Control');
    await waitFor(async () => (await proj()).keyframes.map(k => k.lens).join() !== lens, { label: 'Ctrl+Z after slider' });
    await page.click('#chkDof');
    const dof = (await proj()).dofEnabled;
    await page.keyboard.press('Space');
    assert(await playing() && (await proj()).dofEnabled === dof, 'Space toggled the checkbox instead of playing');
    await page.keyboard.press('Space');
    await page.keyboard.press('Tab'); await page.keyboard.down('Shift'); await page.keyboard.press('Tab'); await page.keyboard.up('Shift');
    await page.keyboard.press('Space');
    assert((await proj()).dofEnabled !== dof && !(await playing()), 'keyboard users cannot toggle a checkbox');
    await page.keyboard.press('Space');
  });

  await rep.step('Names are shown as text, never run as HTML', async () => {
    const evil = '<img src=x onerror="window.__pwned=1">';
    const p = createStarterScene('minimal_void');
    p.objects[0].name = evil; p.markers = [{ t: 1, label: evil, color: '#ffffff' }];
    await page.evaluate((x) => window.FRAMEZERO_API.loadProject(x), p);
    const prof = await (await fetch(`${srv.base}/api/profile`)).json();
    prof.savedMoves = [{ name: evil, rig: 'gimbal', keyframes: p.keyframes }];
    await post('/api/profile', prof);
    await waitFor(() => page.$eval('#savedMoveList', el => el.textContent.includes('<img')), { label: 'saved move listed' });
    await page.evaluate(() => document.querySelector('#savedMoveList .move-item').click());
    await sleep(400);
    assert(!(await page.evaluate(() => window.__pwned)), 'script in a name was executed');
    assert((await page.$eval('#objectList', el => el.textContent)).includes('<img'), 'name not shown as text');
  });

  await rep.step('No console or page errors during all of this', async () => {
    const real = problems.filter(x => !/40[034]/.test(x));
    assert(!real.length, real.join('\n'));
  });

  await rep.step('Unreadable last session: studio still starts and keeps the file', async () => {
    const dir = fs.mkdtempSync(path.join(srv.dataDir, 'second_'));
    fs.writeFileSync(path.join(dir, '.live_session.json'), '{"project":{"na');
    const child = spawn(process.execPath, [path.join(ROOT, 'serve.mjs')], { env: { ...process.env, PORT: String(PORT + 40), FRAMEZERO_DATA_DIR: dir }, stdio: 'ignore' });
    try {
      await waitFor(async () => { try { return (await fetch(`http://127.0.0.1:${PORT + 40}/api/health`)).ok; } catch { return false; } }, { label: 'second server' });
      assert(fs.readdirSync(dir).some(f => f.startsWith('.live_session.corrupt_')), 'unreadable session not kept');
    } finally { child.kill(); await sleep(150); }
  });

  await rep.step('MP4 at an odd size (853×479) still encodes', async () => {
    const pj = path.join(srv.dataDir, 'odd.json'), out = path.join(srv.dataDir, 'odd.mp4');
    fs.writeFileSync(pj, JSON.stringify(createStarterScene('minimal_void')));
    const r = spawnSync(process.execPath, [path.join(ROOT, 'render.mjs'), '--project', pj, '--out', out, '--port', String(PORT), '--start', '0', '--end', '0.2', '--width', '853', '--height', '479'], { encoding: 'utf8' });
    assert(r.status === 0 && fs.statSync(out).size > 1000, (r.stderr || r.stdout).slice(-300));
  });
} catch (e) {
  console.error('FATAL', e);
  rep.results.push({ name: 'fatal', ok: false, error: e.message });
} finally {
  await browser.close();
  await srv.stop();
}
process.exit(rep.finish() ? 0 : 1);
