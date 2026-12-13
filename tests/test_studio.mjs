#!/usr/bin/env node
// Full studio UI test in headless Chrome against an isolated server. Exercises every panel, timeline
// gesture, gizmo, save/autosave, project manager, Image Comp mode, all looks and all exports, and asserts
// ZERO console / page / WebGL errors. Set QA_DIR=<folder> to also save UI screenshots there.
import fs from 'node:fs';
import path from 'node:path';
import { startServer, launchBrowser, openStudio, waitFor, makeReporter, assert, pngSize, sleep } from './harness.mjs';

const PORT = Number(process.env.TEST_PORT || 5898);
const QA_DIR = process.env.QA_DIR || '';
if (QA_DIR) fs.mkdirSync(QA_DIR, { recursive: true });

const rep = makeReporter('test_studio');
const srv = await startServer(PORT);
const browser = await launchBrowser();

const shot = async (page, name) => { if (QA_DIR) await page.screenshot({ path: path.join(QA_DIR, `${name}.png`) }); };

try {
  const { page, problems } = await openStudio(browser, srv.base);
  const api = (fn, ...args) => page.evaluate(fn, ...args);
  const proj = () => api(() => window.FRAMEZERO_API.getProject());
  const state = () => api(() => { const s = window.FRAMEZERO_API.getState(); delete s.camera.clocks; return s; });
  const loc = (type, idx = 0) => api((t, i) => window.FRAMEZERO_API.timeline().locate(t, i), type, idx);
  const lane = (track, t) => api((tr, tt) => window.FRAMEZERO_API.timeline().laneXY(tr, tt), track, t);
  const key = async (combo) => {
    const parts = combo.split('+');
    for (const p of parts.slice(0, -1)) await page.keyboard.down(p);
    await page.keyboard.press(parts.at(-1));
    for (const p of parts.slice(0, -1).reverse()) await page.keyboard.up(p);
  };
  const settle = () => api(() => window.FRAMEZERO_API.flushSync());
  const undo = async () => { await settle(); await key('Control+KeyZ'); await sleep(250); };
  const frameStats = (look) => api(async (lk) => {
    const url = window.FRAMEZERO_API.renderFrameDataURL(6.0, 320, 180, false);
    void lk;
    const img = new Image(); img.src = url; await img.decode();
    const c = document.createElement('canvas'); c.width = 320; c.height = 180;
    const x = c.getContext('2d'); x.drawImage(img, 0, 0);
    const d = x.getImageData(0, 0, 320, 180).data;
    let s = 0, sat = 0; for (let i = 0; i < d.length; i += 4) { s += d[i] + d[i + 1] + d[i + 2]; sat += Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]); }
    return { mean: s / (d.length / 4) / 3, sat: sat / (d.length / 4) };
  }, look);

  await rep.step('Boots clean: live sync connected, Three.js served locally', async () => {
    const s = await state();
    assert(s.live, 'live sync not connected');
    const three = await api(() => performance.getEntriesByType('resource').filter(r => /three/.test(r.name)).map(r => r.name));
    assert(three.length && three.every(u => u.includes('/vendor/three/')), `Three.js not vendored: ${three.join(', ')}`);
    assert(!problems.length, problems.join('\n'));
    await shot(page, 'ui_3view_1080p');
    return `${three.length} local three.js modules`;
  });

  // ---------------------------------------------------------------- optics invariants
  await rep.step('Optics: shutter 0°/180°/360° keep identical brightness on a static frame', async () => {
    const means = await api(async () => {
      const A = window.FRAMEZERO_API;
      const p = A.getProject();
      const out = [];
      for (const sh of [0, 180, 360]) {
        A.loadProject({ ...p, shutterAngle: sh, timeWarps: [], keyframes: [p.keyframes[0]], objects: p.objects.map(o => ({ ...o, posEnd: o.posStart })), trackedSubject: null });
        const url = A.renderFrameDataURL(1.0, 256, 144, true);
        const img = new Image(); img.src = url; await img.decode();
        const c = document.createElement('canvas'); c.width = 256; c.height = 144;
        const x = c.getContext('2d'); x.drawImage(img, 0, 0);
        const d = x.getImageData(0, 0, 256, 144).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2];
        out.push(s / (d.length / 4) / 3);
      }
      A.loadProject(p);
      return out;
    });
    const spread = Math.max(...means) - Math.min(...means);
    assert(spread < 0.6, `brightness drifts with shutter: ${means.map(m => m.toFixed(2)).join(' / ')}`);
    return means.map(m => m.toFixed(2)).join(' / ');
  });

  await rep.step('Optics: #c96a5b pill reads back as (201,106,91) flat-on', async () => {
    const rgb = await api(async () => {
      const A = window.FRAMEZERO_API;
      const p = A.getProject();
      A.loadProject({ ...p, look: 'hybrid', dofEnabled: false, shutterAngle: 0, timeWarps: [], trackedSubject: null, shake: { ...p.shake, enabled: false }, rigRegions: [],
        objects: [{ id: 'P', kind: 'pill', color: '#c96a5b', size: [2, 4, 2], posStart: [0, 0, 0], posEnd: [0, 0, 0], facingDot: false, rotY: 0 }],
        keyframes: [{ t: 0, pos: [0, 2, 6], aim: [0, 2, 0], lens: 50, roll: 0, aperture: 8, focusDist: null, easing: 'hold' }] });
      const url = A.renderFrameDataURL(0, 64, 36, false);
      const img = new Image(); img.src = url; await img.decode();
      const c = document.createElement('canvas'); c.width = 64; c.height = 36;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0);
      const d = x.getImageData(32, 18, 1, 1).data;
      A.loadProject(p);
      return [d[0], d[1], d[2]];
    });
    const err = Math.max(Math.abs(rgb[0] - 201), Math.abs(rgb[1] - 106), Math.abs(rgb[2] - 91));
    assert(err <= 3, `got ${rgb}`);
    return rgb.join(',');
  });

  await rep.step('Optics: in-focus pill has a clean edge over a blurred background (no colour leak)', async () => {
    const r = await api(async () => {
      const A = window.FRAMEZERO_API;
      const p = A.getProject();
      const W = 960, H = 540;
      A.loadProject({ ...p, aspect: '16:9', look: 'hybrid', dofEnabled: true, autoFocus: false, shutterAngle: 0, timeWarps: [], trackedSubject: null, shake: { ...p.shake, enabled: false }, rigRegions: [], cuts: [],
        objects: [{ id: 'P', kind: 'pill', color: '#c96a5b', size: [0.6, 3, 0.6], posStart: [0, 0, 0], posEnd: [0, 0, 0], facingDot: false, rotY: 0 }],
        keyframes: [{ t: 0, pos: [0, 1.5, 6], aim: [0.03, 1.5, 0], lens: 90, roll: 2, aperture: 1.4, focusDist: 5.75, easing: 'hold' }] });
      const img = new Image(); img.src = A.renderFrameDataURL(0, W, H, false); await img.decode();
      const c = document.createElement('canvas'); c.width = W; c.height = H;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0);
      let leak = 0, rows = 0, widest = 0;
      for (let y = 20; y < 180; y++) {          // rows where the background is pure black
        const d = x.getImageData(0, y, W, 1).data, red = (i) => d[i * 4] - d[i * 4 + 2];
        let l = 0; while (l < W && red(l) < 60) l++;
        let q = W - 1; while (q > 0 && red(q) < 60) q--;
        if (q <= l) continue;
        rows++; widest = Math.max(widest, q - l);
        for (let k = 3; k <= 14; k++) leak = Math.max(leak, red(l - k), red(q + k));
      }
      A.loadProject(p);
      return { leak, rows, widest };
    });
    assert(r.rows > 100 && r.widest > 60, 'pill not found ' + JSON.stringify(r));
    assert(r.leak <= 4, `pill colour leaks ${r.leak}/255 into the background 3-14 px outside its edge`);
    return `leak ${r.leak}/255 over ${r.rows} rows`;
  });

  await rep.step('Optics: a blurred foreground edge is soft over a sharp subject AND over the background', async () => {
    const r = await api(async () => {
      const A = window.FRAMEZERO_API, p = A.getProject(), W = 960, H = 540;
      const pill = (id, color, w, x, z) => ({ id, kind: 'pill', color, size: [w, 6, w], posStart: [x, -1.5, z], posEnd: [x, -1.5, z], facingDot: false, rotY: 0 });
      const line = async (objects, dof) => {
        A.loadProject({ ...p, aspect: '16:9', look: 'hybrid', dofEnabled: dof, autoFocus: false, shutterAngle: 0, timeWarps: [], trackedSubject: null, shake: { ...p.shake, enabled: false }, rigRegions: [], cuts: [], objects,
          keyframes: [{ t: 0, pos: [0, 1.5, 6], aim: [0, 1.5, 0], lens: 85, roll: 0, aperture: 1.4, focusDist: 6, easing: 'hold' }] });
        const img = new Image(); img.src = A.renderFrameDataURL(0, W, H, false); await img.decode();
        const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d'); x.drawImage(img, 0, 0);
        const d = x.getImageData(0, H / 2, W, 1).data; const lin = (v) => ((v / 255 + 0.055) / 1.055) ** 2.4 * 255;   // blur is linear light, so judge it there
        return Array.from({ length: W }, (_, i) => [lin(d[i * 4]), lin(d[i * 4 + 1]), lin(d[i * 4 + 2])]);
      };
      // blue foreground (left) overlapping a sharp red subject in the middle
      const near = pill('N', '#5b7fa8', 0.5, -0.3, 3), subj = pill('S', '#c96a5b', 1.6, 0, 0);
      const hard = await line([near, subj], false), soft = await line([near, subj], true), open = await line([near], true);
      let e = 0; for (let i = 1; i < W; i++) if (hard[i - 1][2] > hard[i - 1][0] && hard[i][0] > hard[i][2]) e = i;   // blue → red
      const ramp = (px, ch, sgn) => { const a = px[e - 40][ch], b = px[e + 40][ch]; let n = 0, worst = 0;
        for (let i = e - 40; i < e + 40; i++) { const u = (px[i][ch] - a) / (b - a); if (u > 0.1 && u < 0.9) n++; worst = Math.max(worst, Math.abs(px[i + 1][ch] - px[i][ch]) / Math.abs(b - a)); }
        return { n, step: +worst.toFixed(2) }; };
      // the subject itself must stay perfectly sharp on its far side
      const sharp = []; for (let i = e + 60; i < W - 1; i++) sharp.push(Math.abs(soft[i + 1][0] - soft[i][0]));
      A.loadProject(p);
      return { e, overSubject: ramp(soft, 0), overBackground: ramp(open, 2), subjectEdge: Math.max(...sharp) };
    });
    assert(r.e > 100, 'edge not found ' + JSON.stringify(r));
    for (const k of ['overSubject', 'overBackground']) assert(r[k].n >= 8 && r[k].step < 0.2, `${k}: hard edge ${JSON.stringify(r)}`);
    assert(Math.abs(r.overSubject.n - r.overBackground.n) <= 6, 'blur width differs ' + JSON.stringify(r));
    assert(r.subjectEdge > 60, 'in-focus subject lost its sharp edge ' + JSON.stringify(r));
    return JSON.stringify(r);
  });

  await rep.step('Optics: motion blur never samples across a hard cut (no double exposure on cut frames)', async () => {
    const r = await api(async () => {
      const A = window.FRAMEZERO_API, p = A.getProject();
      const k = (t, aim, easing = 'hold') => ({ t, pos: [0, 1.5, 6], aim, lens: 50, roll: 0, aperture: 8, focusDist: null, easing });
      const reds = async (cut, shutterAngle, t) => {
        // shot 1 looks at a red pill, shot 2 looks the other way: any red in shot 2 (or loss in shot 1) is a leak
        A.loadProject({ ...p, aspect: '16:9', look: 'hybrid', duration: 4, cuts: [cut], dofEnabled: false, shutterAngle, timeWarps: [], trackedSubject: null, shake: { ...p.shake, enabled: false }, rigRegions: [],
          objects: [{ id: 'P', kind: 'pill', color: '#c96a5b', size: [2, 4, 2], posStart: [0, 0, 0], posEnd: [0, 0, 0], facingDot: false, rotY: 0 }],
          keyframes: [k(0, [0, 1.5, 0]), k(cut, [0, 1.5, 12])] });
        const img = new Image(); img.src = A.renderFrameDataURL(t, 96, 54, true); await img.decode();
        const c = document.createElement('canvas'); c.width = 96; c.height = 54; const x = c.getContext('2d'); x.drawImage(img, 0, 0);
        const d = x.getImageData(48, 27, 1, 1).data; return d[0] - d[2];
      };
      const out = {};
      for (const sh of [180, 360]) out[sh] = [await reds(2, sh, 47 / 24), await reds(2, sh, 2), await reds(2, sh, 49 / 24), await reds(2.005, sh, 2)];
      A.loadProject(p);
      return out;
    });
    for (const [sh, [before, at, after, offGrid]] of Object.entries(r)) {
      assert(at <= 2 && after <= 2, `${sh}°: previous shot ghosts into the first frame(s) of the next (${at}, ${after})`);
      assert(before > 105 && offGrid > 105, `${sh}°: next shot bleeds into the last frame (${before}, ${offGrid})`);
    }
    return JSON.stringify(r);
  });

  await rep.step('All 4 looks render distinct images (hybrid / depth / greybox / sketch)', async () => {
    const stats = {};
    for (const look of ['hybrid', 'depth', 'greybox', 'sketch']) {
      await page.click(`#lookBtns .seg[data-look="${look}"]`);
      await sleep(120);
      stats[look] = await frameStats(look);
      assert(stats[look].mean > 3, `${look} is black`);
    }
    assert(stats.depth.sat < 1.5, `depth look has colour (sat ${stats.depth.sat.toFixed(2)})`);
    assert(stats.hybrid.sat > stats.depth.sat + 1, 'hybrid pill colour missing');
    assert(stats.sketch.mean > 150, 'sketch should be bright paper');
    await page.click('#lookBtns .seg[data-look="hybrid"]');
    return Object.entries(stats).map(([k, v]) => `${k} ${v.mean.toFixed(0)}`).join(' · ');
  });

  // ---------------------------------------------------------------- timeline
  await rep.step('Timeline: drag a key diamond retimes it; Ctrl+Z restores', async () => {
    const before = (await proj()).keyframes[1].t;
    const p = await loc('key', 1);
    await page.mouse.move(p.x, p.y); await page.mouse.down();
    for (let i = 1; i <= 8; i++) await page.mouse.move(p.x + i * 6, p.y);
    await page.mouse.up();
    await sleep(80);
    const after = (await proj()).keyframes[1].t;
    assert(after > before + 0.1, `key did not move (${before} → ${after})`);
    await undo();
    await waitFor(async () => Math.abs((await proj()).keyframes[1].t - before) < 1e-3, { label: 'undo key drag' });
    return `${before}s → ${after}s → undo`;
  });

  await rep.step('Timeline: marquee-select keys + Delete, then undo', async () => {
    const n0 = (await proj()).keyframes.length;
    const a = await lane('keys', 0.5), b = await lane('keys', 3.5);
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 6 }); await page.mouse.up();
    const sel = await api(() => window.FRAMEZERO_API.timeline().selKeys.size);
    assert(sel >= 1, 'marquee selected nothing');
    await key('Delete'); await sleep(100);
    const n1 = (await proj()).keyframes.length;
    assert(n1 === n0 - sel, `deleted ${n0 - n1}, expected ${sel}`);
    await undo();
    await waitFor(async () => (await proj()).keyframes.length === n0, { label: 'undo delete' });
    return `${sel} keys`;
  });

  await rep.step('Timeline: copy/paste keys at playhead', async () => {
    const n0 = (await proj()).keyframes.length;
    const k = await loc('key', 0);
    await page.mouse.click(k.x, k.y);
    await key('Control+KeyC');
    await api(() => window.FRAMEZERO_API.setTime(2.75));
    await key('Control+KeyV'); await sleep(80);
    const p = await proj();
    assert(p.keyframes.length === n0 + 1 && p.keyframes.some(x => Math.abs(x.t - 2.75) < 1e-3), 'paste failed');
    await undo();
  });

  await rep.step('Timeline: right-click key → easing menu → Robotic Arm Snap', async () => {
    const k = await loc('key', 1);
    await page.mouse.click(k.x, k.y, { button: 'right' });
    await page.waitForSelector('.fz-menu');
    const items = await page.$$('.fz-menu-item');
    let clicked = false;
    for (const it of items) { if ((await it.evaluate(e => e.textContent)).includes('Robotic Arm Snap')) { await it.click(); clicked = true; break; } }
    assert(clicked, 'menu item missing');
    assert((await proj()).keyframes[1].easing === 'robo_snap', 'easing not applied');
    await undo();
  });

  await rep.step('Timeline: double-click key opens exact-value editor', async () => {
    const k = await loc('key', 2);
    await page.mouse.click(k.x, k.y, { clickCount: 2 });
    await page.waitForSelector('.fz-form');
    await page.$eval('.fz-form [data-field="lens"]', el => { el.value = '77'; });
    await page.click('.fz-form button[type="submit"]');
    assert((await proj()).keyframes[2].lens === 77, `lens not applied: ${(await proj()).keyframes.map(k => k.lens)} form=${Boolean(await page.$('.fz-form'))} title=${await page.$eval('.fz-form-title', el => el.textContent).catch(() => '-')}`);
    await undo();
  });

  await rep.step('Timeline: C adds a hard cut, drag moves it, double-click merges', async () => {
    await api(() => window.FRAMEZERO_API.setTime(2.0));
    await page.focus('body');
    await key('KeyC'); await sleep(80);
    let p = await proj();
    assert(p.cuts.some(c => Math.abs(c - 2) < 0.01), `cuts ${p.cuts}`);
    const idx = p.cuts.findIndex(c => Math.abs(c - 2) < 0.01);
    const c = await loc('cut', idx);
    await page.mouse.move(c.x, c.y); await page.mouse.down(); await page.mouse.move(c.x + 30, c.y, { steps: 5 }); await page.mouse.up();
    p = await proj();
    const moved = p.cuts[idx];
    assert(moved > 2.1, `cut did not move (${moved})`);
    assert(p.keyframes.some(k => Math.abs(k.t - moved) < 1e-3), 'shot key did not follow the cut');
    const c2 = await loc('cut', idx);
    await page.mouse.click(c2.x, c2.y, { clickCount: 2 }); await sleep(60);
    assert(!(await proj()).cuts.some(x => Math.abs(x - moved) < 1e-3), 'double-click did not remove cut');
    return `cut 2.00s → ${moved.toFixed(2)}s → merged`;
  });

  await rep.step('Timeline: add Slow-Mo from speed lane, resize right edge, edit values', async () => {
    const n0 = (await proj()).timeWarps.length;
    const s = await lane('speed', 1.0);
    await page.mouse.click(s.x, s.y, { button: 'right' });
    await page.waitForSelector('.fz-menu');
    const items = await page.$$('.fz-menu-item');
    for (const it of items) { if ((await it.evaluate(e => e.textContent)).includes('Slow-Mo')) { await it.click(); break; } }
    let p = await proj();
    assert(p.timeWarps.length === n0 + 1, 'warp not added');
    const w = p.timeWarps.find(x => x.name.startsWith('Slow-Mo'));
    const widx = p.timeWarps.indexOf(w);
    const e = await loc('warpEdgeR', widx);
    await page.mouse.move(e.x - 2, e.y); await page.mouse.down(); await page.mouse.move(e.x + 40, e.y, { steps: 5 }); await page.mouse.up();
    p = await proj();
    const w2 = p.timeWarps.find(x => x.id === w.id);
    assert(w2.t1 > w.t1 + 0.1, `edge resize failed ${w.t1} → ${w2.t1}`);
    const body = await loc('warp', widx);
    await page.mouse.click(body.x, body.y, { clickCount: 2 });
    await page.waitForSelector('.fz-form');
    await page.$eval('.fz-form [data-field="storyScale"]', el => { el.value = '0.4'; });
    await page.click('.fz-form button[type="submit"]');
    assert((await proj()).timeWarps.find(x => x.id === w.id).storyScale === 0.4, 'storyScale not applied');
    return `t1 ${w.t1} → ${w2.t1}`;
  });

  await rep.step('Timeline: rig lane double-click creates per-shot rig region → FPV', async () => {
    const r = await lane('rig', 1.0);
    await page.mouse.click(r.x, r.y, { clickCount: 2 });
    await page.waitForSelector('.fz-menu');
    const items = await page.$$('.fz-menu-item');
    for (const it of items) { if ((await it.evaluate(e => e.textContent)).includes('FPV')) { await it.click(); break; } }
    const p = await proj();
    assert(p.rigRegions.some(x => x.rig === 'fpv_drone' && x.t0 <= 1 && x.t1 > 1), JSON.stringify(p.rigRegions));
  });

  await rep.step('Timeline: notes lane double-click creates a beat with pacing badge', async () => {
    const n = await lane('notes', 11.2);
    await page.mouse.click(n.x, n.y, { clickCount: 2 });
    await page.waitForSelector('.fz-form textarea');
    await page.$eval('.fz-form textarea', el => { el.value = 'Hero: "We go now."'; el.dispatchEvent(new Event('input')); });
    const badge = await page.$eval('.fz-pace', el => el.textContent);
    assert(/3 spoken words/.test(badge), badge);
    await page.click('.fz-form button[type="submit"]');
    assert((await proj()).notes.some(x => x.text.includes('We go now')), 'note not saved');
    return badge;
  });

  await rep.step('Timeline: Ctrl+wheel zoom, scroll, Fit; scrub snaps to frames', async () => {
    const c = await lane('keys', 6);
    await page.mouse.move(c.x, c.y);
    await page.keyboard.down('Control');
    for (let i = 0; i < 6; i++) await page.mouse.wheel({ deltaY: -120 });
    await page.keyboard.up('Control');
    const z = await api(() => window.FRAMEZERO_API.timeline().zoomLevel());
    assert(z > 2, `zoom ${z}`);
    await shot(page, 'ui_timeline_zoomed');
    await page.mouse.wheel({ deltaY: 200 });
    const vs = await api(() => window.FRAMEZERO_API.timeline().viewStart);
    assert(vs > 0, 'wheel did not scroll');
    await page.click('#btnTlFit');
    assert(Math.abs(await api(() => window.FRAMEZERO_API.timeline().zoomLevel()) - 1) < 1e-6, 'fit');
    const r = await lane('ruler', 6.52);
    await page.mouse.click(r.x, r.y);
    const t = (await state()).t;
    assert(Math.abs(t * 24 - Math.round(t * 24)) < 1e-3 && Math.abs(t - 6.52) < 0.05, `scrub not frame-snapped: ${t}`);
    return `zoom ${z.toFixed(1)}×`;
  });

  await rep.step('Transport: Space play/pause, J/L shuttle, arrows step frames', async () => {
    await api(() => window.FRAMEZERO_API.setTime(1));
    await page.focus('body');
    await key('Space'); await sleep(300); await key('Space');
    const t1 = (await state()).t;
    assert(t1 > 1.1, `did not play (${t1})`);
    await key('KeyL'); await key('KeyL'); await sleep(250);
    const s = await state(); assert(s.playing, 'L did not shuttle');
    await key('KeyK'); await sleep(50);
    assert(!(await state()).playing, 'K did not stop');
    const t2 = (await state()).t;
    await key('ArrowRight');
    const t3 = (await state()).t;
    assert(Math.abs((t3 - t2) * 24 - 1) < 1e-3, `ArrowRight stepped ${(t3 - t2) * 24} frames`);
    return `t ${t1.toFixed(2)} → ${t3.toFixed(3)}`;
  });

  await rep.step('Markers: M adds, [ ] jump, ruler double-click names one, drag retimes', async () => {
    await page.focus('body');
    await api(() => window.FRAMEZERO_API.setTime(1.5)); await key('KeyM');
    await api(() => window.FRAMEZERO_API.setTime(7.25)); await key('KeyM');
    let p = await proj();
    assert(p.markers.length === 2 && p.markers[0].t === 1.5 && p.markers[1].t === 7.25, JSON.stringify(p.markers));
    await api(() => window.FRAMEZERO_API.setTime(4)); await key('BracketRight');
    assert(Math.abs((await state()).t - 7.25) < 1e-3, 'jump next');
    await key('BracketLeft'); await key('BracketLeft');
    assert(Math.abs((await state()).t - 1.5) < 1e-3, 'jump prev');
    const r = await lane('ruler', 10.0);
    await page.mouse.click(r.x, r.y, { clickCount: 2 });
    await page.waitForSelector('.fz-form');
    await page.$eval('.fz-form [data-field="label"]', el => { el.value = 'IMPACT'; });
    await page.click('.fz-form button[type="submit"]');
    p = await proj();
    const imp = p.markers.find(m => m.label === 'IMPACT');
    assert(imp && Math.abs(imp.t - 10) < 0.1, JSON.stringify(p.markers));
    const m = await loc('marker', p.markers.indexOf(imp));
    await page.mouse.move(m.x, m.y); await page.mouse.down(); await page.mouse.move(m.x - 40, m.y, { steps: 5 }); await page.mouse.up();
    const moved = (await proj()).markers.find(x => x.label === 'IMPACT');
    assert(moved.t < imp.t - 0.2, `marker drag ${imp.t} → ${moved.t}`);
    await shot(page, 'ui_timeline_markers');
    return `3 markers · IMPACT ${imp.t.toFixed(2)}s → ${moved.t.toFixed(2)}s`;
  });

  await rep.step('Onion skin (O) ghosts neighbouring frames into the Final view', async () => {
    await api(() => window.FRAMEZERO_API.setTime(9.0));
    await page.focus('body');
    const grab = () => api(() => { const c = document.getElementById('finalCanvas'); const f = c._frameRect; const d = c.getContext('2d').getImageData(f.ox, f.oy, f.rw, f.rh).data; let s = 0; for (let i = 0; i < d.length; i += 16) s += Math.abs(d[i] - d[i + 1]); return s; });
    await sleep(150);
    const before = await grab();
    await key('KeyO'); await sleep(250);
    assert((await state()).onion, 'onion state');
    const after = await grab();
    await shot(page, 'ui_onion_skin');
    await key('KeyO'); await sleep(100);
    assert(after !== before && Math.abs(after - before) / Math.max(1, before) > 0.01, `onion changed nothing (${before} vs ${after})`);
    return `tint delta ${((after - before) / Math.max(1, before) * 100).toFixed(1)}%`;
  });

  // ---------------------------------------------------------------- viewports
  const finalRect = () => api(() => { const c = document.getElementById('finalCanvas'); const r = c.getBoundingClientRect(); const f = c._frameRect; return { x: r.left + (f.ox + f.rw / 2) * r.width / c.width, y: r.top + (f.oy + f.rh / 2) * r.height / c.height, w: f.rw * r.width / c.width, h: f.rh * r.height / c.height }; });

  await rep.step('Final Shot: Alt+click focuses on the hero (view-Z), disables auto-focus', async () => {
    await api(() => window.FRAMEZERO_API.setTime(1.0));
    const fr = await finalRect();
    await page.keyboard.down('Alt'); await page.mouse.click(fr.x, fr.y); await page.keyboard.up('Alt');
    await sleep(80);
    const p = await proj();
    assert(p.autoFocus === false, 'autoFocus still on');
    const st = await state();
    assert(st.camera.focusDist > 0.3 && st.camera.focusDist < 20, `focus ${st.camera.focusDist}`);
    await undo();
    return `${st.camera.focusDist.toFixed(2)}m`;
  });

  await rep.step('Final Shot: drag pans, wheel dollies, Shift+wheel zooms the lens', async () => {
    await api(() => window.FRAMEZERO_API.setTime(9.0));
    const fr = await finalRect();
    const c0 = (await state()).camera;
    await page.mouse.move(fr.x, fr.y); await page.mouse.wheel({ deltaY: -100 }); await sleep(40);
    const c1 = (await state()).camera;
    assert(Math.hypot(c1.pos[0] - c0.pos[0], c1.pos[1] - c0.pos[1], c1.pos[2] - c0.pos[2]) > 0.2, `dolly did nothing ${JSON.stringify([c0.pos, c1.pos, await api((x, y) => { const e = document.elementFromPoint(x, y); return e.id || e.className; }, fr.x, fr.y)])}`);
    await page.keyboard.down('Shift'); await page.mouse.wheel({ deltaY: -100 }); await page.keyboard.up('Shift'); await sleep(40);
    const c2 = (await state()).camera;
    assert(c2.lens > c1.lens + 1, `lens ${c1.lens} → ${c2.lens}`);
    await settle();
    return `lens ${c1.lens.toFixed(0)} → ${c2.lens.toFixed(0)}mm`;
  });

  await rep.step('Director 3D: click selects a pill; gizmo drags the camera; W/E modes', async () => {
    await page.evaluate(() => window.FRAMEZERO_DEBUG.frameDirectorOn('HERO'));
    await sleep(100);
    const scr = await page.evaluate(() => window.FRAMEZERO_DEBUG.directorScreenOf('object', 'HERO'));
    await page.mouse.click(scr.x, scr.y);
    await sleep(60);
    const s1 = await state();
    assert(s1.selectedObjId === 'HERO', `selected ${s1.selectedObjId}`);
    await page.click('#btnGizmoCam');
    await page.focus('body');
    await key('KeyW');
    await page.click('#btnFrameSel');
    await sleep(100);
    const cam = await page.evaluate(() => window.FRAMEZERO_DEBUG.directorScreenOf('camera'));
    const k0 = JSON.stringify((await proj()).keyframes);
    await page.mouse.move(cam.x, cam.y); await page.mouse.down();
    await page.mouse.move(cam.x + 25, cam.y - 15, { steps: 6 }); await page.mouse.up();
    await sleep(80);
    assert(JSON.stringify((await proj()).keyframes) !== k0, 'camera gizmo drag changed nothing');
    await key('KeyE');
    assert(await page.$eval('#btnGizmoRot', el => el.classList.contains('active')), 'E mode');
    await key('KeyW');
    await undo();
    return 'pill picked · camera moved by gizmo';
  });

  await rep.step('Plan view: drag a camera key, wheel-zoom, Fit', async () => {
    const k0 = (await proj()).keyframes[0].pos.slice();
    const p = await page.evaluate(() => window.FRAMEZERO_DEBUG.planScreenOfKey(0));
    await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x + 20, p.y + 10, { steps: 4 }); await page.mouse.up();
    const k1 = (await proj()).keyframes[0].pos;
    assert(Math.abs(k1[0] - k0[0]) > 0.05, 'plan drag did nothing');
    await page.mouse.wheel({ deltaY: -200 });
    await page.click('#btnPlanFit');
    await undo();
  });

  // ---------------------------------------------------------------- panels
  await rep.step('Right panel: rig, shake, sensor, aspect, overlay, aperture, focus, shutter, roll', async () => {
    // the panel edits the style in effect at the playhead: the shot's own one if it has one
    const at = await api(() => window.FRAMEZERO_API.getState().t);
    const styleOf = (p) => (p.rigRegions || []).find(r => at >= r.t0 - 1e-6 && at < r.t1) || p;
    await page.select('#selRig', 'handheld');
    assert(styleOf(await proj()).rig === 'handheld' && await page.$eval('#chkShake', el => el.checked), 'handheld rig did not enable shake');
    await page.select('#selSensor', 'anamorphic_2x');
    await page.select('#selAspect', '9:16');
    await page.select('#selOverlay', 'golden');
    for (const [id, v] of [['sldAperture', 1.4], ['sldFocusDist', 3.2], ['sldRoll', 12], ['sldShakeInt', 0.4], ['sldFpvBank', 0.3], ['sldDepthFar', 30]]) {
      await page.$eval(`#${id}`, (el, val) => { el.value = String(val); el.dispatchEvent(new Event('input', { bubbles: true })); }, v);
    }
    await page.click('#shutterChips .chip[data-shutter="360"]');
    const p = await proj();
    assert(p.sensor === 'anamorphic_2x' && p.aspect === '9:16' && p.overlay === 'golden' && p.shutterAngle === 360 && styleOf(p).fpvBank === 0.3 && styleOf(p).shake.intensity === 0.4, 'panel bindings');
    await shot(page, 'ui_panels_9x16_anamorphic');
    await settle();
    for (let i = 0; i < 12; i++) await undo();
  });

  await rep.step('Left panel: add every object kind, edit, delete', async () => {
    const n0 = (await proj()).objects.length;
    for (const k of ['pill', 'box', 'pillar', 'cone', 'vehicle', 'cue']) await page.click(`[data-add="${k}"]`);
    let p = await proj();
    assert(p.objects.length === n0 + 6, `objects ${p.objects.length}`);
    await page.$eval('#objName', el => { el.value = 'Renamed Cue'; el.dispatchEvent(new Event('input', { bubbles: true })); });
    p = await proj();
    assert(p.objects.some(o => o.name === 'Renamed Cue'), 'rename failed');
    await page.click('#btnDeleteObj');
    assert((await proj()).objects.length === n0 + 5, 'delete failed');
  });

  await rep.step('Moves tab: apply every built-in move without errors', async () => {
    await page.click('.tab[data-tab="moves"]');
    const n = await page.$$eval('#moveList .move-item', els => els.length);
    for (let i = 0; i < n; i++) {
      await api(() => window.FRAMEZERO_API.setTime(1.0));
      await page.click(`#moveList .move-item:nth-child(${i + 1})`);
    }
    assert(!problems.length, problems.join('\n'));
    await page.click('.tab[data-tab="scene"]');
    return `${n} moves`;
  });

  // ---------------------------------------------------------------- persistence
  await rep.step('Save (Ctrl+S) writes projects/<name>.json; edits auto-save', async () => {
    await page.focus('body');
    await key('Control+KeyS');
    const name = (await proj()).name;
    const fp = path.join(srv.dataDir, 'projects', `${name}.json`);
    await waitFor(() => fs.existsSync(fp), { label: 'save file' });
    await waitFor(async () => /Saved/.test((await state()).saveState), { label: 'Saved state' });
    await page.click('#primeChips .chip[data-mm="24"]');
    await waitFor(async () => /Unsaved/.test((await state()).saveState), { label: 'dirty state' });
    await waitFor(async () => /Auto-saved/.test((await state()).saveState), { timeout: 7000, label: 'auto-save' });
    const disk = JSON.parse(fs.readFileSync(fp, 'utf8'));
    assert(JSON.stringify(disk) === JSON.stringify(await proj()), 'disk != live');
    return (await state()).saveState;
  });

  await rep.step('Own undo is not reported as "Other tab"; added pills get distinct colours + names', async () => {
    const n0 = (await proj()).objects.length;
    await api(() => { document.getElementById('toasts').innerHTML = ''; document.querySelector('[data-add="pill"]').click(); });
    await waitFor(async () => (await proj()).objects.length === n0 + 1, { label: 'pill 1' });
    await sleep(30);
    await api(() => document.querySelector('[data-add="pill"]').click());
    const pills = (await proj()).objects.filter(o => o.kind === 'pill');
    const last2 = pills.slice(-2), cols = pills.map(o => o.color.toLowerCase());
    assert(last2[0].color !== last2[1].color && last2[0].name !== last2[1].name, 'new pills identical: ' + JSON.stringify(last2.map(o => [o.name, o.color])));
    assert(cols.indexOf(last2[1].color.toLowerCase()) === cols.length - 1, 'new pill reuses a colour already in the scene');
    await sleep(1600);
    await undo(); await sleep(400);
    const txt = await page.$eval('#toasts', el => el.textContent);
    assert(/Undo/.test(txt) && !/Other tab/.test(txt), 'toasts: ' + txt);
    assert((await proj()).objects.length < n0 + 2, 'undo did not apply');
    while ((await proj()).objects.length > n0) { await undo(); await sleep(250); }
    return last2.map(o => o.name + ' ' + o.color).join(' / ');
  });

  await rep.step('Render MP4 button: shows progress, ignores double clicks, rejects an empty range, saves the file', async () => {
    const set = (a, b) => api((a, b) => { document.getElementById('expStart').value = a; document.getElementById('expEnd').value = b; }, a, b);
    const click = () => api(() => document.getElementById('btnExpOfflineMP4').click());
    const status = () => page.$eval('#exportStatus', el => el.textContent);
    const end0 = await page.$eval('#expEnd', el => el.value);
    await set('3', '2'); await click();
    assert(/Nothing to render/.test(await status()), 'empty range: ' + await status());
    await set('0', '2.5'); await api(() => {
      window.__st = []; new MutationObserver(() => window.__st.push(document.getElementById('exportStatus').textContent)).observe(document.getElementById('exportStatus'), { childList: true, characterData: true, subtree: true });
    });
    await click(); await click();
    assert(await page.$eval('#btnExpOfflineMP4', el => el.disabled), 'button stays clickable while rendering');
    await waitFor(async () => /Video ready|Error|could not/.test(await status()), { timeout: 60000, label: 'mp4' });
    const seen = await api(() => window.__st);
    assert(/Video ready/.test(seen.at(-1)), seen.at(-1));
    assert(seen.some(s => /picture \d+ of 60/.test(s)), 'no progress shown: ' + seen.join(' | '));
    assert(seen.filter(s => /Preparing/.test(s)).length === 1, 'double click started two renders');
    assert(!(await page.$eval('#btnExpOfflineMP4', el => el.disabled)), 'button not re-enabled');
    await set('0', end0);
    return seen.at(-1);
  });

  await rep.step('Project Manager: new, duplicate, delete-to-trash, open', async () => {
    await key('KeyP');
    await page.waitForSelector('#projectDrawer .proj-card');
    await page.type('#newProjName', 'qa_new_proj');
    await page.select('#newProjStarter', 'product_comp');
    await page.click('#btnNewProject');
    await waitFor(async () => (await proj()).name === 'qa_new_proj', { label: 'new project' });
    await waitFor(() => fs.existsSync(path.join(srv.dataDir, 'projects', 'qa_new_proj.json')), { label: 'new file' });
    await key('KeyP');
    await waitFor(async () => (await page.$$('#projectList .proj-card')).length >= 2, { label: 'list' });
    await shot(page, 'ui_project_manager');
    const cardIdx = await page.$$eval('#projectList .proj-card', els => els.findIndex(e => e.textContent.includes('qa_new_proj')));
    await page.click(`#projectList .proj-card:nth-child(${cardIdx + 1}) [data-a="dup"]`);
    await waitFor(() => fs.existsSync(path.join(srv.dataDir, 'projects', 'qa_new_proj_copy.json')), { label: 'dup' });
    await waitFor(async () => (await page.$$eval('#projectList .proj-card', els => els.some(e => e.textContent.includes('qa_new_proj_copy')))), { label: 'dup listed' });
    const dupIdx = await page.$$eval('#projectList .proj-card', els => els.findIndex(e => e.querySelector('.pname').textContent === 'qa_new_proj_copy'));
    const delSel = `#projectList .proj-card:nth-child(${dupIdx + 1}) [data-a="del"]`;
    await page.click(delSel); await page.click(delSel);
    await waitFor(() => !fs.existsSync(path.join(srv.dataDir, 'projects', 'qa_new_proj_copy.json')), { label: 'trash' });
    assert(fs.readdirSync(path.join(srv.dataDir, 'projects', '.trash')).length === 1, 'not in trash');
    await waitFor(async () => !(await page.$$eval('#projectList .proj-card .pname', els => els.some(e => e.textContent === 'qa_new_proj_copy'))), { label: 'deleted card gone from list' });
    const otherIdx = await page.$$eval('#projectList .proj-card', els => els.findIndex(e => !e.textContent.includes('qa_new_proj')));
    await page.click(`#projectList .proj-card:nth-child(${otherIdx + 1}) [data-a="open"]`);
    await waitFor(async () => (await proj()).name !== 'qa_new_proj', { label: 'open other' });
    return `now on "${(await proj()).name}"`;
  });

  // ---------------------------------------------------------------- modes & modals
  await rep.step('Image Comp mode (I): distraction-free, aspect buttons, prompt copy', async () => {
    await page.focus('body');
    await key('KeyI');
    assert((await state()).imageComp, 'not in image comp');
    const hidden = await api(() => getComputedStyle(document.querySelector('.timeline-dock')).display === 'none');
    assert(hidden, 'timeline still visible');
    await page.click('#compAspects .seg[data-asp="4:5"]');
    assert((await proj()).aspect === '4:5', 'comp aspect');
    await page.click('#compPrompt');
    await waitFor(() => page.$eval('#toasts', el => /prompt copied/i.test(el.textContent)), { label: 'copy toast' });
    assert(await page.$eval('#compAspects .seg[data-asp="4:5"]', el => el.classList.contains('active')), 'active aspect not highlighted');
    const n0 = fs.readdirSync(path.join(srv.dataDir, 'exports')).length;
    await page.click('#compStill2K');
    await waitFor(() => fs.readdirSync(path.join(srv.dataDir, 'exports')).length > n0, { timeout: 15000, label: 'comp 2K export' });
    await waitFor(() => page.$eval('#toasts', el => /rendering 2K/i.test(el.textContent)), { label: 'comp export toast' });
    await sleep(150);
    await shot(page, 'ui_image_comp_4x5');
    await key('Escape');
    assert(!(await state()).imageComp, 'Esc did not exit');
    await undo();
  });

  await rep.step('Layouts 3-View / Split / Final and the Prompt Compiler modal (3 modes)', async () => {
    for (const k of ['Digit2', 'Digit3', 'Digit1']) { await key(k); await sleep(80); }
    await page.click('#btnOpenPrompt');
    for (const m of ['image', 'happywan', 'seedance']) {
      await page.click(`#promptModeBtns .seg[data-pmode="${m}"]`);
      const txt = await page.$eval('#promptOutput', el => el.value);
      assert(txt.length > 400, `${m} prompt short`);
    }
    await shot(page, 'ui_prompt_modal');
    await page.click('#btnClosePrompt');
  });

  await rep.step('Live MCP activity panel opens', async () => {
    await page.click('#mcpBadge');
    assert(await page.$eval('#activityPanel', el => el.style.display !== 'none'), 'panel hidden');
    await shot(page, 'ui_live_activity');
    await page.click('#btnCloseActivity');
  });

  // ---------------------------------------------------------------- exports
  const exportsDir = path.join(srv.dataDir, 'exports');
  const newest = (re) => fs.readdirSync(exportsDir).filter(f => re.test(f)).map(f => path.join(exportsDir, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];

  await rep.step('Export: 2K still, Pure Depth, 12-panel sheet (buttons)', async () => {
    await page.click('.tab[data-tab="export"]');
    await page.click('#btnExpStill2K');
    await waitFor(() => newest(/_hybrid_\d+x\d+\.png$/), { timeout: 15000, label: '2K png' });
    await page.click('#btnExpPureDepth');
    await waitFor(() => newest(/_depth_\d+x\d+\.png$/), { timeout: 15000, label: 'depth png' });
    await page.click('#btnExpSheet');
    await waitFor(() => newest(/frames_sheet_12\.png$/), { timeout: 20000, label: 'sheet' });
    const a = pngSize(newest(/_hybrid_\d+x\d+\.png$/)), b = pngSize(newest(/frames_sheet_12\.png$/));
    return `still ${a.w}×${a.h} · sheet ${b.w}×${b.h}`;
  });

  await rep.step('Export: a second still never overwrites the first; a failed save is reported as failed', async () => {
    const list = () => fs.readdirSync(path.join(srv.dataDir, 'exports')).filter(f => /_hybrid_\d+x\d+(_\d+)?\.png$/.test(f));
    const n0 = list().length, status = () => page.$eval('#exportStatus', el => el.textContent);
    for (const [i, t] of [1, 2, 2].entries()) {
      await api((t) => window.FRAMEZERO_API.setTime(t), t);
      await page.click('#btnExpStill2K');
      await waitFor(() => list().length === n0 + i + 1, { timeout: 15000, label: `still ${i + 1} as its own file` });
      await waitFor(async () => /^Saved exports/.test(await status()), { label: 'saved status' });
    }
    await api(() => { const f = window.fetch; window.fetch = (u, o) => String(u).includes('/api/export-file') ? (window.fetch = f, Promise.reject(new Error('disk'))) : f(u, o); });
    await page.click('#btnExpStill2K');
    await waitFor(async () => /could not save/.test(await status()), { timeout: 15000, label: 'failure message' });
    return list().slice(-3).join(', ');
  });

  await rep.step('Export: in-browser WebM (0.5s window)', async () => {
    await page.$eval('#expStart', el => { el.value = '0'; });
    await page.$eval('#expEnd', el => { el.value = '0.5'; });
    await page.click('#btnExpWebM');
    await waitFor(() => page.$eval('#exportStatus', el => /Saved .*\.webm/.test(el.textContent)), { timeout: 60000, label: 'webm' });
  });

  await rep.step('Export: headless MP4 via render.mjs (0.5s window)', async () => {
    await page.click('#btnExpOfflineMP4');
    await waitFor(() => page.$eval('#exportStatus', el => /Video ready/.test(el.textContent)), { timeout: 120000, label: 'mp4' });
    const f = newest(/\.mp4$/);
    assert(fs.statSync(f).size > 5000, 'mp4 empty');
    return path.basename(f);
  });

  await rep.step('Exports never bake overlays / HUD (thirds lines absent in still)', async () => {
    const f = newest(/_hybrid_\d+x\d+\.png$/);
    const dataUrl = 'data:image/png;base64,' + fs.readFileSync(f).toString('base64');
    const lineHits = await api(async (u) => {
      const img = new Image(); img.src = u; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const x = c.getContext('2d'); x.drawImage(img, 0, 0);
      // A thirds overlay would add a near-constant bright column at w/3 — compare against neighbours
      const col = (cx) => { const d = x.getImageData(cx, 0, 1, img.height).data; let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i]; return s / img.height; };
      const w3 = Math.round(img.width / 3);
      return col(w3) - (col(w3 - 3) + col(w3 + 3)) / 2;
    }, dataUrl);
    assert(lineHits < 8, `overlay line detected (${lineHits.toFixed(1)})`);
  });

  // ---------------------------------------------------------------- layout robustness
  await rep.step('Responsive: 1440p and 1366×768 with no overflow, canvases sized', async () => {
    for (const [w, h, name] of [[2560, 1440, 'ui_3view_1440p'], [1366, 768, 'ui_3view_768p']]) {
      await page.setViewport({ width: w, height: h });
      await sleep(400);
      const m = await api(() => ({ sw: document.documentElement.scrollWidth, iw: innerWidth, sh: document.documentElement.scrollHeight, ih: innerHeight,
        fc: document.getElementById('finalCanvas').width, tl: document.getElementById('tlCanvas').clientWidth }));
      assert(m.sw <= m.iw + 1 && m.sh <= m.ih + 1, `overflow at ${w}×${h}: ${JSON.stringify(m)}`);
      assert(m.fc > 200 && m.tl > 400, `canvas sizes ${JSON.stringify(m)}`);
      await shot(page, name);
    }
    await page.setViewport({ width: 1920, height: 1080 });
  });

  await rep.step('Zero console / page / WebGL errors for the whole session', async () => {
    assert(!problems.length, problems.join('\n'));
  });
} catch (e) {
  console.error('FATAL', e);
  rep.results.push({ name: 'fatal', ok: false, error: e.message });
} finally {
  await browser.close();
  await srv.stop();
}
process.exit(rep.finish() ? 0 : 1);
