#!/usr/bin/env node
// Stress variations A–E, blocked entirely through the REAL MCP server (stdio), exactly as Claude would.
// For each: builds the scene, audits it, renders a 2K still + depth + 12-panel sheet + an MP4 slice,
// and screenshots the live studio UI. Output → qa_screenshots/<QA_DIR or cycle_N>/var_<X>_*.
//   node tests/qa_variations.mjs [outDir] [--only A,C] [--no-mp4]
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ROOT, startServer, launchBrowser, openStudio, sleep } from './harness.mjs';

const args = process.argv.slice(2);
const OUT = path.resolve(ROOT, args.find(a => !a.startsWith('--')) || 'qa_screenshots/qa_latest');
const ONLY = (args.find(a => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
const NO_MP4 = args.includes('--no-mp4');
fs.mkdirSync(OUT, { recursive: true });

const PORT = Number(process.env.TEST_PORT || 5896);
const srv = await startServer(PORT);
const browser = await launchBrowser();
const { page, problems } = await openStudio(browser, srv.base);
const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'mcp.mjs')], env: { ...process.env, FRAMEZERO_PORT: String(PORT), FRAMEZERO_NO_OPEN: '1' }, stderr: 'pipe' });
const client = new Client({ name: 'framezero-qa', version: '1.0.0' });
await client.connect(transport);
const call = async (name, a = {}) => {
  const r = await client.callTool({ name, arguments: a }, undefined, { onprogress: () => {}, resetTimeoutOnProgress: true });
  const text = r.content?.[0]?.text ?? '';
  if (r.isError) throw new Error(`${name}: ${text}`);
  try { return JSON.parse(text); } catch { return text; }
};

const pillars = (n, z0, dz, x) => Array.from({ length: n }, (_, i) => ({
  id: `PIL_${x < 0 ? 'L' : 'R'}${i}`, kind: 'pillar', name: `Pillar ${x < 0 ? 'L' : 'R'}${i}`, color: '#888888',
  size: [1.1, 9, 1.1], posStart: [x, 0, z0 - i * dz], posEnd: [x, 0, z0 - i * dz],
}));

const VARIATIONS = {
  A: {
    title: 'FPV dive + barrel roll between pillars, 180° shutter',
    still: 3.4, mp4: [2.4, 4.4],
    async build() {
      await call('studio_new_project', { name: 'qa_A_fpv_barrel', starter: 'minimal_void', duration: 6, aspect: '16:9' });
      await call('studio_set_objects', {
        upsert: [
          { id: 'HERO', posStart: [0, 0, -14], posEnd: [0, 0, -22], rotY: Math.PI },
          ...pillars(5, -2, 5, -2.6), ...pillars(5, -2, 5, 2.6),
          { id: 'FLOOR_SLAB', kind: 'box', name: 'Causeway', color: '#888888', size: [9, 0.2, 40], posStart: [0, -0.1, -14], posEnd: [0, -0.1, -14] },
        ],
        trackedSubject: null,
      });
      await call('studio_set_keyframes', {
        mode: 'replace', keyframes: [
          { t: 0.0, pos: [0, 14, 12], aim: [0, 1, -6], lens: 18, roll: 0, aperture: 4, easing: 'ease' },
          { t: 1.6, pos: [0, 5.5, 2], aim: [0, 1, -12], lens: 18, roll: -12, aperture: 4, easing: 'catmull' },
          { t: 2.6, pos: [0.2, 1.8, -5], aim: [0, 1.4, -16], lens: 20, roll: 90, aperture: 2.8, easing: 'catmull' },
          { t: 3.4, pos: [0, 1.5, -9], aim: [0, 1.2, -18], lens: 22, roll: 200, aperture: 2.8, easing: 'catmull' },
          { t: 4.4, pos: [-0.2, 1.6, -12.5], aim: [0, 1.0, -21], lens: 24, roll: 330, aperture: 2.8, easing: 'ease' },
          { t: 6.0, pos: [0, 1.8, -14.6], aim: [0, 1.0, -22], lens: 28, roll: 360, aperture: 2.8, easing: 'ease' },
        ],
      });
      await call('studio_set_rig_and_shake', { rig: 'fpv_drone', fpvBank: 0.6, shake: { enabled: true, intensity: 0.12 } });
      await call('studio_set_optics', { shutterAngle: 180, look: 'hybrid' });
      await call('studio_set_notes', { notes: [{ t0: 0, t1: 2.6, text: 'FPV drops from the sky into the colonnade.' }, { t0: 2.6, t1: 4.4, text: 'Full barrel roll threading the pillars.' }, { t0: 4.4, t1: 6, text: 'Levels out behind the runner.' }] });
    },
  },
  B: {
    title: 'Bolt whip 18mm → 85mm f/1.4',
    still: 1.45, mp4: [0.6, 2.6],
    async build() {
      await call('studio_new_project', { name: 'qa_B_bolt_whip', starter: 'dialogue_two', duration: 4, aspect: '21:9' });
      await call('studio_set_cuts', { cuts: [] });
      await call('studio_set_keyframes', {
        mode: 'replace', keyframes: [
          { t: 0.0, pos: [0.4, 1.6, 4.8], aim: [2.6, 1.45, -1.2], lens: 18, aperture: 5.6, focusDist: null, easing: 'hold' },
          { t: 0.9, pos: [0.4, 1.6, 4.8], aim: [2.6, 1.45, -1.2], lens: 18, aperture: 5.6, focusDist: null, easing: 'robo_snap' },
          { t: 2.1, pos: [1.9, 1.55, 3.3], aim: [-1.1, 1.52, 0], lens: 85, aperture: 1.4, focusDist: null, easing: 'hold' },
          { t: 4.0, pos: [1.9, 1.55, 3.3], aim: [-1.1, 1.52, 0], lens: 85, aperture: 1.4, focusDist: null, easing: 'hold' },
        ],
      });
      await call('studio_set_objects', { trackedSubject: null });
      await call('studio_set_rig_and_shake', { rig: 'robo_arm', shake: { enabled: false } });
      await call('studio_set_optics', { shutterAngle: 180, autoFocus: true });
      await call('studio_set_notes', { notes: [{ t0: 0, t1: 0.9, text: 'Wide 18mm establishing; beat of stillness.' }, { t0: 0.9, t1: 2.1, text: 'Bolt whip — dead stop on A at 85mm f/1.4.' }, { t0: 2.1, t1: 4, text: 'A: "You came back."' }] });
    },
  },
  C: {
    title: 'Bullet time + vertigo, 2 pills + VFX cue',
    still: 2.6, mp4: [1.5, 3.5],
    async build() {
      await call('studio_new_project', { name: 'qa_C_bullet_vertigo', starter: 'minimal_void', duration: 9, aspect: '16:9' });
      await call('studio_set_objects', {
        upsert: [
          { id: 'HERO', posStart: [-1.0, 0, 2], posEnd: [-1.0, 0, -6], rotY: Math.PI },
          { id: 'RIVAL', kind: 'pill', name: 'Rival', color: '#5d7ea3', size: [0.52, 1.82, 0.36], facingDot: true, posStart: [1.2, 0, -6], posEnd: [1.2, 0, 1], rotY: 0 },
          { id: 'IMPACT', kind: 'cue', name: 'Impact Flash', posStart: [0.1, 1.4, -2.2], cueStart: 2.4, cueEnd: 2.9 },
          ...pillars(3, 2, 6, -5), ...pillars(3, 2, 6, 5),
        ],
        trackedSubject: 'HERO',
      });
      await call('studio_set_cuts', { cuts: [5] });
      await call('studio_apply_move', { move: 'bullet_time', shot: 1, subject: 'HERO', lens: 32 });
      await call('studio_apply_move', { move: 'vertigo', shot: 2, subject: 'RIVAL' });
      await call('studio_set_optics', { shutterAngle: 180 });
      await call('studio_set_notes', { notes: [{ t0: 0, t1: 5, text: 'Bullet time: the two runners collide mid-air, impact flash freezes.' }, { t0: 5, t1: 9, text: 'Vertigo on Rival as the world stretches.' }] });
    },
  },
  D: {
    title: '4:5 product f/1.6 rack focus',
    still: 3.6, mp4: [0.5, 3.5],
    async build() {
      await call('studio_new_project', { name: 'qa_D_product_rack', starter: 'product_comp', duration: 5, aspect: '4:5' });
      await call('studio_set_objects', { trackedSubject: null });
      const st = await call('studio_get_state', { times: [0] });
      const k0 = st.telemetry[0];
      // Foreground bottle placed on the lens axis, 38% of the way to the product, nudged frame-left
      const fwd = k0.aim.map((v, i) => v - k0.pos[i]); const L = Math.hypot(...fwd); const f = fwd.map(v => v / L);
      const right = [-f[2], 0, f[0]].map(v => v / Math.hypot(f[2], f[0]));
      const dNear = L * 0.38;
      const bottle = [0, 1, 2].map(i => k0.pos[i] + f[i] * dNear - right[i] * 0.16);
      await call('studio_set_objects', { upsert: [{ id: 'FG_PROP', kind: 'pill', name: 'Foreground Bottle', color: '#c9a25b', size: [0.14, 0.42, 0.14],
        posStart: [bottle[0], Math.max(0, bottle[1] - 0.3), bottle[2]], posEnd: [bottle[0], Math.max(0, bottle[1] - 0.3), bottle[2]], facingDot: false }] });
      const zNear = +(dNear * 0.995).toFixed(2), zFar = +(k0.distToHero).toFixed(2);
      await call('studio_set_keyframes', {
        mode: 'replace', keyframes: [
          { t: 0.0, pos: k0.pos, aim: k0.aim, lens: 65, aperture: 1.6, focusDist: zNear, easing: 'hold' },
          { t: 1.2, pos: k0.pos, aim: k0.aim, lens: 65, aperture: 1.6, focusDist: zNear, easing: 'ease' },
          { t: 3.0, pos: k0.pos, aim: k0.aim, lens: 65, aperture: 1.6, focusDist: zFar, easing: 'hold' },
          { t: 5.0, pos: k0.pos, aim: k0.aim, lens: 65, aperture: 1.6, focusDist: zFar, easing: 'hold' },
        ],
      });
      await call('studio_set_optics', { autoFocus: false, dofEnabled: true, aspect: '4:5', shutterAngle: 180 });
      await call('studio_set_rig_and_shake', { rig: 'tripod', shake: { enabled: false } });
      await call('studio_set_notes', { notes: [{ t0: 0, t1: 1.2, text: 'Hold on the foreground bottle, product soft.' }, { t0: 1.2, t1: 3, text: 'Rack focus to the hero product.' }] });
    },
  },
  E: {
    title: '45s HappyWan, 7 shots, mixed rigs',
    still: 21.0, mp4: [11.0, 13.5],
    async build() {
      await call('studio_new_project', { name: 'qa_E_happywan_45s', starter: 'alley_chase', duration: 45, aspect: '16:9' });
      await call('studio_set_time_warp', { clear: true });
      await call('studio_set_rig_and_shake', { clearRegions: true, rig: 'gimbal' });
      await call('studio_set_objects', { upsert: [
        { id: 'HERO', posStart: [0, 0, 6], posEnd: [0, 0, -28] },
        { id: 'CHASER', posStart: [0.6, 0, 11], posEnd: [0.6, 0, -24] },
        { id: 'FLASH_1', cueStart: 31.0, cueEnd: 31.4, posStart: [0, 1.6, -18] },
      ], trackedSubject: 'HERO' });
      await call('studio_set_cuts', { cuts: [6, 12, 18, 24, 30, 38] });
      const plan = [['low_chase', 1], ['orbit_180', 2], ['crash_zoom', 3], ['push_in', 4], ['fpv_dive', 5], ['bullet_time', 6], ['crane_up', 7]];
      for (const [move, shot] of plan) await call('studio_apply_move', { move, shot });
      await call('studio_set_notes', { notes: [
        { t0: 0, t1: 6, text: 'Low chase behind Hero through the wet alley.' },
        { t0: 6, t1: 12, text: 'Orbit reveals the Pursuer gaining.' },
        { t0: 12, t1: 18, text: 'Crash zoom on Hero: "Not today."' },
        { t0: 18, t1: 24, text: 'Push in as Hero vaults the car.' },
        { t0: 24, t1: 30, text: 'FPV dives over the rooftops and banks into the street.' },
        { t0: 30, t1: 38, text: 'Bullet time — portal flash at 31s freezes the chase.' },
        { t0: 38, t1: 45, text: 'Crane up: Hero escapes into the trees.' },
      ] });
    },
  },
};

const summary = {};
const want = Object.keys(VARIATIONS).filter(k => !ONLY.length || ONLY.includes(k));
for (const key of want) {
  const v = VARIATIONS[key];
  const t0 = Date.now();
  const rec = { title: v.title };
  try {
    console.log(`\n[${key}] ${v.title}`);
    await v.build();
    const audit = await call('studio_audit', {});
    rec.audit = { pass: audit.pass, issues: audit.issues, shots: audit.shots?.length };
    console.log(`   audit ${audit.pass ? 'PASS' : 'FAIL'} ${audit.issues.join(' | ')}`);
    const cp = (r, name) => { const dst = path.join(OUT, `var_${key}_${name}${path.extname(r.file)}`); fs.copyFileSync(r.file, dst); return path.relative(ROOT, dst); };
    rec.still = cp(await call('studio_render', { mode: 'still', t: v.still }), 'still');
    rec.depth = cp(await call('studio_render', { mode: 'depth', t: v.still }), 'depth');
    rec.sheet = cp(await call('studio_render', { mode: 'sheet' }), 'sheet');
    if (!NO_MP4) rec.mp4 = cp(await call('studio_render', { mode: 'mp4', start: v.mp4[0], end: v.mp4[1] }), 'clip');
    rec.prompt = (await call('studio_compile_prompt', { mode: key === 'D' ? 'image' : key === 'E' ? 'happywan' : 'seedance', t: v.still }));
    fs.writeFileSync(path.join(OUT, `var_${key}_prompt.txt`), rec.prompt);
    // live UI view of the same moment
    await page.evaluate((t) => window.FRAMEZERO_API.setTime(t), v.still);
    await sleep(500);
    await page.screenshot({ path: path.join(OUT, `var_${key}_ui.png`) });
    rec.ui = path.relative(ROOT, path.join(OUT, `var_${key}_ui.png`));
    rec.seconds = ((Date.now() - t0) / 1000).toFixed(1);
    console.log(`   rendered in ${rec.seconds}s`);
  } catch (e) {
    rec.error = e.message;
    console.log(`   ERROR ${e.message}`);
  }
  summary[key] = rec;
}
summary.browserProblems = problems;
fs.writeFileSync(path.join(OUT, 'variations_summary.json'), JSON.stringify(summary, null, 2));
await client.close();
await browser.close();
await srv.stop();
console.log(`\nwrote ${OUT}`);
process.exit(Object.values(summary).some(r => r?.error) || problems.length ? 1 : 0);
