#!/usr/bin/env node
// The app around the editor: first visit, Simple / Pro, help, Claude connection (on throw-away settings files), launcher.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { ROOT, startServer, launchBrowser, openStudio, waitFor, makeReporter, assert, sleep } from './harness.mjs';
import { codeStamp } from '../lib/app_window.mjs';

const PORT = Number(process.env.TEST_PORT || 5851);
const SHOTS = process.env.SHOTS_DIR;   // optional: save pictures of every screen
const rep = makeReporter('test_app');
const srv = await startServer(PORT);
const browser = await launchBrowser();
const post = (p, body) => fetch(srv.base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) }).then(r => r.json());
const claudeDir = path.join(srv.dataDir, 'claude'), cfgPath = path.join(claudeDir, 'claude_desktop_config.json');
const cfg = () => JSON.parse(fs.readFileSync(cfgPath, 'utf8'));

const ctx = await browser.createBrowserContext();   // empty storage = a real first visit
const { page, problems } = await openStudio(ctx, srv.base, { width: 1536, height: 820, ui: null });
const shot = async (name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); await sleep(250); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); } };
const shown = (sel) => page.$eval(sel, el => el.checkVisibility());
const proj = () => page.evaluate(() => window.FRAMEZERO_API.getProject());

await rep.step('First visit shows the start screen with pictures', async () => {
  assert(await shown('#welcome'), 'no start screen');
  const ok = await page.$$eval('#welcomeStarters .starter img', els => els.length === 12 && els.every(i => i.complete && i.naturalWidth > 0));
  assert(ok, 'starter pictures missing');
  await shot('1_welcome');
});
await rep.step('Choosing an example opens it and is remembered', async () => {
  await page.click('.starter[data-starter="dialogue_two"]');
  await waitFor(async () => (await proj()).name.includes('dialogue'), { label: 'example opened' });
  assert(!(await shown('#welcome')), 'start screen still open');
  await page.reload({ waitUntil: 'networkidle2' });
  assert(!(await shown('#welcome')), 'start screen came back');
  assert((await proj()).name.includes('dialogue'), 'example lost on reload');
  await shot('2_simple');
});
await rep.step('Simple hides expert controls, Pro shows them, and the choice sticks', async () => {
  assert(!(await shown('#selSensor')) && !(await shown('#sldFpvBank')) && await shown('#sldLens'), 'wrong controls in Simple');
  await page.click('[data-ui="pro"]');
  assert(await shown('#selSensor') && await shown('#btnAddHoldCam'), 'Pro controls missing');
  await page.reload({ waitUntil: 'networkidle2' });
  assert(await shown('#selSensor'), 'Pro not remembered');
  await shot('3_pro');
  await page.click('[data-ui="simple"]');
});
for (const ui of ['simple', 'pro']) {
  await rep.step(`Nothing is cut off at common window sizes (${ui})`, async () => {
    await page.click(`[data-ui="${ui}"]`);
    const bad = [];
    for (const [w, h] of [[1920, 1000], [1536, 820], [1440, 800], [1366, 700]]) {
      await page.setViewport({ width: w, height: h }); await sleep(120);
      bad.push(...await page.evaluate((W) => [...document.querySelectorAll('.topbar button, .topbar input, .tl-toolbar button, .tl-toolbar select, .vp-actions button')].filter(e => e.checkVisibility()).flatMap(e => {
        const r = e.getBoundingClientRect(), bar = e.closest('.topbar, .tl-toolbar, .vp-header').getBoundingClientRect();
        const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return r.right > bar.right + 0.5 || r.left < bar.left - 0.5 || !(hit === e || e.contains(hit)) ? [`${W}: ${e.id || e.textContent}`] : [];
      }), w));
      await shot(`size_${ui}_${w}`);
    }
    await page.setViewport({ width: 1536, height: 820 });
    assert(!bad.length, bad.join(', '));
  });
}
await page.click('[data-ui="simple"]');
await rep.step('Timeline in Simple: edits hit the right rows', async () => {
  const before = await proj();
  await page.click('#btnAddSlowMo'); await sleep(80);
  assert((await proj()).timeWarps.length === before.timeWarps.length + 1, 'slow motion not added');
  const ids = await page.evaluate(() => { const t = window.FRAMEZERO_API.timeline(); const out = t.tracks().map(x => x.id); return { out, hits: t.hits.map(h => h.type) }; });
  assert(!ids.out.includes('rig') && !ids.hits.includes('rigLane') && ids.hits.includes('speedLane'), JSON.stringify(ids));
});
await rep.step('All three tabs and a camera move work in Simple', async () => {
  await page.click('.tab[data-tab="moves"]'); await shot('4_camera');
  const before = JSON.stringify((await proj()).keyframes);
  await page.click('#moveList .move-item:nth-child(3)');
  await waitFor(async () => JSON.stringify((await proj()).keyframes) !== before, { label: 'move applied' });
  await page.click('.tab[data-tab="export"]'); await shot('5_export');
  assert(await shown('#btnExpOfflineMP4') && await shown('#btnOpenExports'), 'export buttons missing');
  assert((await post('/api/open-exports')).ok, 'open folder failed');
  await page.click('.tab[data-tab="scene"]');
});
await rep.step('After a camera move, the style menu and Follow act on the shot you see', async () => {
  const r0 = await page.evaluate(() => { const p = window.FRAMEZERO_API.getProject(); return { n: (p.rigRegions || []).length, rig: p.rig, shown: document.getElementById('selRig').value }; });
  assert(r0.n > 0 && r0.shown === 'gimbal', JSON.stringify(r0));
  await page.select('#selRig', 'handheld'); await sleep(80);
  let p = await proj();
  assert(p.rigRegions[0].rig === 'handheld' && p.rig === r0.rig, 'style not applied to the shot');
  assert(await page.$eval('#chkShake', e => e.checked), 'shake of the new style not shown');
  await page.click('#objectList .obj-item:nth-child(2)'); await page.click('#btnTrackSelected'); await sleep(80);
  assert((await page.$eval('#objectList .obj-item:nth-child(2)', e => e.textContent)).includes('🎯'), 'target mark did not move');
});
await rep.step('Help, camera check and prompt windows open and close with Esc', async () => {
  for (const [btn, win] of [['#btnHelp', '#helpModal'], ['#auditBadge', '#auditPanel'], ['#btnOpenPrompt', '#promptModal'], ['#mcpBadge', '#activityPanel']]) {
    await page.click(btn); assert(await shown(win), `${win} did not open`);
    await shot(`6_${win.slice(1)}`);
    await page.keyboard.press('Escape'); assert(!(await shown(win)), `${win} did not close`);
  }
});
await rep.step('Typing keys behind an open window does not edit the scene', async () => {
  await page.click('#btnHelp');
  const before = JSON.stringify(await proj());
  await page.keyboard.press('c'); await page.keyboard.press('Delete'); await sleep(80);
  assert(JSON.stringify(await proj()) === before, 'scene changed');
  await page.keyboard.press('Escape');
});
await rep.step('Claude: honest when it is not installed', async () => {
  const s = await (await fetch(`${srv.base}/api/claude`)).json();
  assert(!s.desktop.found && !s.connected, JSON.stringify(s));
});
await rep.step('Claude: connecting keeps every other setting and makes a backup', async () => {
  fs.mkdirSync(claudeDir, { recursive: true });
  const original = { preferences: { a: 1, name: 'é' }, mcpServers: { other: { command: 'x', args: ['1'] } } };
  fs.writeFileSync(cfgPath, JSON.stringify(original));
  await page.click('#mcpBadge');
  await waitFor(() => shown('#btnClaudeConnect'), { label: 'connect button' });
  await shot('7_claude_before');
  await page.click('#btnClaudeConnect');
  await waitFor(async () => (await page.$eval('#mcpBadge', e => e.textContent)) === 'Claude connected', { label: 'connected badge', timeout: 10000 });
  const c = cfg();
  assert(c.preferences.name === 'é' && c.mcpServers.other.command === 'x', 'other settings changed');
  assert(fs.existsSync(c.mcpServers.framezero.command) && fs.existsSync(c.mcpServers.framezero.args[0]), 'entry points nowhere');
  assert(JSON.parse(fs.readFileSync(`${cfgPath}.before-framezero`, 'utf8')).mcpServers.other, 'no backup');
  await shot('8_claude_after');
});
await rep.step('Claude: Disconnect removes only Morphist Previs and app start respects it', async () => {
  await page.click('#btnClaudeOff');
  await waitFor(async () => !cfg().mcpServers.framezero, { label: 'entry removed', timeout: 10000 });
  assert(cfg().mcpServers.other, 'other server removed');
  await post('/api/claude', { action: 'auto' });
  assert(!cfg().mcpServers.framezero, 'auto connect ignored the choice');
  await post('/api/claude', { action: 'connect' });
  const c = cfg(); delete c.mcpServers.framezero; fs.writeFileSync(cfgPath, JSON.stringify(c));
  await post('/api/claude', { action: 'auto' });
  assert(cfg().mcpServers.framezero, 'auto did not repair a lost entry');
});
await rep.step('Claude: a damaged settings file is reported, never replaced', async () => {
  fs.writeFileSync(cfgPath, '{ "mcpServers": ');
  const r = await post('/api/claude', { action: 'connect' });
  assert(!r.ok && r.errors.length, JSON.stringify(r));
  assert(fs.readFileSync(cfgPath, 'utf8') === '{ "mcpServers": ', 'file was replaced');
});
await rep.step('Other websites cannot stop the studio or change Claude', async () => {
  for (const p of ['/api/shutdown', '/api/claude', '/api/open-exports']) {
    const r = await fetch(srv.base + p, { method: 'POST', headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' }, body: '{"action":"disconnect"}' });
    assert(r.status === 403, `${p} answered ${r.status}`);
  }
});
const launch = (env) => new Promise((resolve) => {
  const c = spawn(process.execPath, [path.join(ROOT, 'app', 'launch.mjs'), '--no-window'], { env: { ...process.env, FRAMEZERO_DATA_DIR: srv.dataDir, FRAMEZERO_NO_OPEN: '1', FRAMEZERO_CLAUDE_DESKTOP_DIR: path.join(srv.dataDir, 'none'), FRAMEZERO_CLAUDE_JSON: path.join(srv.dataDir, 'none.json'), FRAMEZERO_CLAUDE_CLI: '', ...env } });
  let err = ''; c.stderr.on('data', d => { err += d; }); c.on('close', code => resolve({ code, err }));
});
const health = (port) => fetch(`http://127.0.0.1:${port}/api/health`).then(r => r.json()).catch(() => null);
await rep.step('Launcher starts the server, reuses it, and it stops by itself when unused', async () => {
  const port = PORT + 1, env = { FRAMEZERO_PORT: String(port), FRAMEZERO_IDLE_MIN: '0.08' };
  const a = await launch(env); assert(a.code === 0, a.err);
  const h = await health(port); assert(h?.ok && h.build === codeStamp(), 'server not up');
  const b = await launch(env); assert(b.code === 0, b.err);
  await waitFor(async () => { await sleep(7000); return !(await health(port)); }, { timeout: 40000, label: 'idle stop' });
});
await rep.step('Launcher explains a busy port instead of failing silently', async () => {
  const http = await import('node:http');
  const s = http.createServer((q, r) => r.end('something else')).listen(PORT + 2, '127.0.0.1');
  const r = await launch({ FRAMEZERO_PORT: String(PORT + 2) }); s.close();
  assert(r.code === 1 && /Another program/.test(r.err), r.err);
});
await rep.step('Stopping and starting the server: the window says so and reconnects', async () => {
  srv.child.kill();
  await waitFor(async () => (await page.$eval('#mcpBadge', e => e.textContent)) === 'Studio offline', { label: 'offline badge' });
  srv.child = spawn(process.execPath, [path.join(ROOT, 'serve.mjs')], { env: { ...process.env, PORT: String(PORT), FRAMEZERO_DATA_DIR: srv.dataDir, FRAMEZERO_NO_OPEN: '1', FRAMEZERO_CLAUDE_DESKTOP_DIR: claudeDir, FRAMEZERO_CLAUDE_JSON: path.join(claudeDir, 'none.json'), FRAMEZERO_CLAUDE_CLI: '' }, stdio: 'ignore' });
  await waitFor(async () => (await page.$eval('#mcpBadge', e => e.textContent)) !== 'Studio offline', { label: 'back online', timeout: 10000 });
});
await rep.step('No console errors', async () => {
  const real = problems.filter(p => !/ERR_CONNECTION|Failed to load resource|net::/.test(p));
  assert(!real.length, real.join('\n'));
});
await browser.close();
srv.child.kill(); await sleep(200);
fs.rmSync(srv.dataDir, { recursive: true, force: true });
process.exit(rep.finish() ? 0 : 1);
