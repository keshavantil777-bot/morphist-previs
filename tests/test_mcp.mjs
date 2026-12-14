#!/usr/bin/env node
// End-to-end MCP test: spawns mcp.mjs over REAL stdio JSON-RPC (official MCP client), keeps a headless
// studio tab open on an isolated test server, and calls every tool — asserting each change shows up
// live in the open Chrome page (and that UI edits flow back to studio_get_state).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ROOT, startServer, launchBrowser, openStudio, waitFor, makeReporter, assert, pngSize, sleep } from './harness.mjs';

const PORT = Number(process.env.TEST_PORT || 5899);
const EXPECTED_TOOLS = [
  'studio_set_object_keys', 'studio_import_model', 'studio_apply_scene', 'studio_fit_to_rig', 'studio_preview',
  'studio_open', 'studio_get_profile', 'studio_update_profile', 'studio_list_projects', 'studio_new_project',
  'studio_load_project', 'studio_save_project', 'studio_get_state', 'studio_set_objects', 'studio_set_camera',
  'studio_set_keyframes', 'studio_set_cuts', 'studio_set_optics', 'studio_apply_move', 'studio_camfix',
  'studio_set_rig_and_shake', 'studio_set_time_warp', 'studio_set_notes', 'studio_audit', 'studio_render',
  'studio_compile_prompt', 'studio_undo', 'studio_redo', 'studio_set_markers',
  'studio_move', 'studio_retime', 'studio_fix', 'studio_set_curve', 'studio_get_curves', 'studio_place', 'studio_match_frame',
  'studio_set_stills', 'studio_checkpoint', 'studio_action', 'studio_objfix',
];

const rep = makeReporter('test_mcp');
const srv = await startServer(PORT);
const browser = await launchBrowser();
let client;
const latencies = [];

try {
  const { page, problems } = await openStudio(browser, srv.base);
  const pageProject = () => page.evaluate(() => window.FRAMEZERO_API.getProject());

  const transport = new StdioClientTransport({
    command: process.execPath, args: [path.join(ROOT, 'mcp.mjs')],
    env: { ...process.env, FRAMEZERO_PORT: String(PORT), FRAMEZERO_NO_OPEN: '1' }, stderr: 'pipe',
  });
  client = new Client({ name: 'framezero-test', version: '1.0.0' });
  await client.connect(transport);

  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = r.content?.[0]?.text ?? '';
    if (r.isError) throw new Error(`${name} → ${text}`);
    try { return JSON.parse(text); } catch { return text; }
  };
  /** call a mutating tool, then measure how fast the open Chrome tab reflects it */
  const callLive = async (name, args, check) => {
    const t0 = Date.now();
    const out = await call(name, args);
    const { ms } = await waitFor(async () => check(await pageProject()), { timeout: 4000, label: `${name} to reach the browser` });
    latencies.push(Date.now() - t0);
    return { out, ms: Date.now() - t0, pollMs: ms };
  };

  await rep.step('tools/list exposes all 40 tools', async () => {
    const { tools } = await client.listTools();
    const names = tools.map(t => t.name);
    const missing = EXPECTED_TOOLS.filter(n => !names.includes(n));
    assert(!missing.length, `missing: ${missing.join(', ')}`);
    return `${names.length} tools`;
  });

  await rep.step('resources: profile + live project readable', async () => {
    const { resources } = await client.listResources();
    assert(resources.some(r => r.uri === 'framezero://profile') && resources.some(r => r.uri === 'framezero://project/live'), 'resources missing');
    const prof = JSON.parse((await client.readResource({ uri: 'framezero://profile' })).contents[0].text);
    assert(prof.studio === 'FrameZero', 'profile content');
    const live = JSON.parse((await client.readResource({ uri: 'framezero://project/live' })).contents[0].text);
    assert(Array.isArray(live.keyframes), 'live project content');
    return `live project "${live.name}"`;
  });

  await rep.step('studio_open sees the live browser tab', async () => {
    const r = await call('studio_open', { openBrowser: false });
    assert(r.liveClients >= 1, `liveClients=${r.liveClients}`);
    return `${r.url} · ${r.liveClients} tab`;
  });

  await rep.step('studio_new_project → browser switches live', async () => {
    const { ms } = await callLive('studio_new_project', { name: 'mcp_e2e', starter: 'alley_chase' }, p => p.name === 'mcp_e2e');
    assert(fs.existsSync(path.join(srv.dataDir, 'projects', 'mcp_e2e.json')), 'project file not written');
    const toast = await page.$eval('#toasts', el => el.textContent);
    assert(/^Claude:/.test(toast.trim()), `no MCP toast shown (got "${toast}")`);
    return `${ms}ms to browser`;
  });

  await rep.step('studio_get_state returns shots, telemetry, audit', async () => {
    const s = await call('studio_get_state', { times: [1, 5, 10] });
    assert(s.shots.length === 3, `shots=${s.shots.length}`);
    assert(s.telemetry.length === 3 && s.telemetry[0].velocityMps >= 0 && s.telemetry[0].fovH > 0, 'telemetry');
    assert(typeof s.audit.pass === 'boolean', 'audit');
    return `audit ${s.audit.pass ? 'PASS' : s.audit.issues.length + ' issues'} · t=5 ${s.telemetry[1].lensMM}mm`;
  });

  await rep.step('studio_set_objects adds a pill + timed VFX cue live', async () => {
    const { ms } = await callLive('studio_set_objects', {
      upsert: [
        { id: 'VILLAIN', kind: 'pill', name: 'Villain', color: '#6e9678', posStart: [1.5, 0, -6], posEnd: [1.5, 0, -6] },
        { id: 'SPARK', kind: 'cue', name: 'Spark', posStart: [0, 1.5, -3], cueStart: 2.0, cueEnd: 2.4 },
      ],
    }, p => p.objects.some(o => o.id === 'VILLAIN') && p.objects.some(o => o.id === 'SPARK'));
    return `${ms}ms`;
  });

  await rep.step('studio_set_camera keys 50mm f/1.8 at t=1.0', async () => {
    const { ms } = await callLive('studio_set_camera', { t: 1.0, lens: 50, aperture: 1.8 },
      p => p.keyframes.some(k => Math.abs(k.t - 1) < 1e-3 && k.lens === 50 && k.aperture === 1.8));
    return `${ms}ms`;
  });

  await rep.step('studio_set_keyframes upsert + remove', async () => {
    await callLive('studio_set_keyframes', { keyframes: [{ t: 2.5, easing: 'linear' }] }, p => p.keyframes.some(k => Math.abs(k.t - 2.5) < 1e-3));
    const { ms } = await callLive('studio_set_keyframes', { removeTimes: [2.5] }, p => !p.keyframes.some(k => Math.abs(k.t - 2.5) < 1e-3));
    return `${ms}ms`;
  });

  await rep.step('studio_set_cuts adds a cut (new shot gets its own key)', async () => {
    const { out, ms } = await callLive('studio_set_cuts', { add: [10.4] }, p => p.cuts.includes(10.4));
    assert(out.shots.length === 4, `shots=${out.shots.length}`);
    const p = await pageProject();
    assert(p.keyframes.some(k => Math.abs(k.t - 10.4) < 1e-3), 'no key at new cut');
    return `${ms}ms · 4 shots`;
  });

  await rep.step('studio_set_optics: shot 2 → 50mm f/1.8, global 21:9 + 90°', async () => {
    const { ms } = await callLive('studio_set_optics', { shot: 2, lens: 50, aperture: 1.8, aspect: '21:9', shutterAngle: 90 },
      p => p.aspect === '21:9' && p.shutterAngle === 90);
    const st = await call('studio_get_state', { times: [6.0] });
    assert(Math.abs(st.telemetry[0].lensMM - 50) < 0.6, `lens at 6s = ${st.telemetry[0].lensMM}`);
    assert(await page.$eval('#selAspect', el => el.value) === '21:9', 'aspect dropdown not synced');
    return `${ms}ms`;
  });

  await rep.step('studio_apply_move vertigo on shot 3 (+rig region)', async () => {
    const { out, ms } = await callLive('studio_apply_move', { move: 'vertigo', shot: 3 },
      p => p.rigRegions?.some(r => r.rig === 'dolly' && Math.abs(r.t0 - 8.2) < 1e-3));
    assert(/Vertigo/.test(out.label), out.label);
    return `${ms}ms`;
  });

  let beforeCamfix;
  await rep.step('studio_camfix closer 0.6m on shot 1', async () => {
    beforeCamfix = await pageProject();
    const { out, ms } = await callLive('studio_camfix', { op: 'closer', shot: 1, amount: 0.6 },
      p => JSON.stringify(p.keyframes) !== JSON.stringify(beforeCamfix.keyframes));
    assert(out.changed.length >= 2, `changed=${out.changed.length}`);
    return `${ms}ms · ${out.changed.length} keys`;
  });

  await rep.step('studio_undo reverts camfix exactly (browser too)', async () => {
    const t0 = Date.now();
    const r = await call('studio_undo', {});
    assert(r.ok && /Camfix/.test(r.reverted[0]), JSON.stringify(r));
    await waitFor(async () => JSON.stringify((await pageProject()).keyframes) === JSON.stringify(beforeCamfix.keyframes), { label: 'undo in browser' });
    return `${Date.now() - t0}ms`;
  });

  await rep.step('studio_redo re-applies, undo again', async () => {
    const r = await call('studio_redo', {});
    assert(r.ok, 'redo failed');
    await waitFor(async () => JSON.stringify((await pageProject()).keyframes) !== JSON.stringify(beforeCamfix.keyframes), { label: 'redo in browser' });
    await call('studio_undo', {});
    await waitFor(async () => JSON.stringify((await pageProject()).keyframes) === JSON.stringify(beforeCamfix.keyframes), { label: 'undo 2' });
  });

  await rep.step('studio_camfix: all 10 ops are deterministic', async () => {
    const ops = [['dolly', { amount: 0.3 }], ['truck', { amount: 0.2 }], ['rise', { amount: 0.1 }], ['pan', { amount: 3 }], ['tilt', { amount: -2 }],
      ['roll', { amount: 4 }], ['lens', { value: 40 }], ['zoom', { amount: 1.1 }], ['look_at', { objectId: 'HERO' }], ['closer', { amount: 0.1 }]];
    for (const [op, a] of ops) {
      const r = await call('studio_camfix', { op, t0: 0.5, t1: 1.5, ...a });
      assert(r.ok && r.changed.length >= 1, `${op} failed`);
    }
    await call('studio_undo', { steps: ops.length });
    await waitFor(async () => JSON.stringify((await pageProject()).keyframes) === JSON.stringify(beforeCamfix.keyframes), { label: 'multi-undo' });
    return '10 ops + 10-step undo restored';
  });

  await rep.step('studio_set_rig_and_shake: per-shot handheld + global shake', async () => {
    await callLive('studio_set_rig_and_shake', { shot: 1, rig: 'handheld', shake: { enabled: true, intensity: 0.3 } },
      p => p.rigRegions.some(r => r.rig === 'handheld' && r.t0 === 0 && r.shake?.intensity === 0.3));
    const { ms } = await callLive('studio_set_rig_and_shake', { fpvBank: 0.2 }, p => p.fpvBank === 0.2);
    return `${ms}ms`;
  });

  await rep.step('studio_set_time_warp add + update + remove', async () => {
    const { out } = await callLive('studio_set_time_warp', { add: [{ preset: 'slow_mo', t0: 1.0, t1: 2.0, id: 'w_test' }] }, p => p.timeWarps.some(w => w.id === 'w_test'));
    assert(out.added.includes('w_test'), 'not added');
    await callLive('studio_set_time_warp', { update: [{ id: 'w_test', storyScale: 0.4 }] }, p => p.timeWarps.find(w => w.id === 'w_test')?.storyScale === 0.4);
    const { ms } = await callLive('studio_set_time_warp', { remove: ['w_test'] }, p => !p.timeWarps.some(w => w.id === 'w_test'));
    return `${ms}ms`;
  });

  await rep.step('studio_set_notes with dialogue pacing', async () => {
    const { out, ms } = await callLive('studio_set_notes', { add: [{ t0: 11, t1: 12, text: 'Hero: "Run, run, now, before they close the gate on us!"' }] },
      p => p.notes.some(n => n.t0 === 11));
    const pc = out.pacing.find(x => x.t0 === 11);
    assert(pc.dialogueWords === 10 && !pc.fitsPace, JSON.stringify(pc));
    return `${ms}ms · ${pc.wordsPerSec} w/s flagged`;
  });

  await rep.step('studio_set_markers shows flags live', async () => {
    const { ms } = await callLive('studio_set_markers', { add: [{ t: 5.2, label: 'FLASH' }, { t: 8.2, label: 'CRANE' }] },
      p => (p.markers || []).length === 2 && p.markers[0].label === 'FLASH');
    const s = await call('studio_get_state', { times: [0] });
    assert(s.markers?.length === 2, 'markers missing from get_state');
    return `${ms}ms`;
  });

  await rep.step('studio_audit flags the rushed dialogue', async () => {
    const a = await call('studio_audit', {});
    assert(a.issues.some(i => /Dialogue/.test(i)), a.issues.join('; '));
    return `${a.issues.length} issues`;
  });

  await rep.step('UI → MCP: manual browser edit is visible to studio_get_state', async () => {
    await page.evaluate(() => window.FRAMEZERO_API.setTime(3.0));
    await page.click('#primeChips .chip[data-mm="85"]');
    await page.evaluate(() => window.FRAMEZERO_API.flushSync());
    const { ms } = await waitFor(async () => {
      const s = await call('studio_get_state', { times: [3.0] });
      return Math.abs(s.telemetry[0].lensMM - 85) < 0.6 && s.lastChange.source === 'ui';
    }, { timeout: 4000, interval: 50, label: 'UI edit at server' });
    return `${ms}ms`;
  });

  await rep.step('Ctrl+Z in browser undoes the UI edit (shared history)', async () => {
    await page.keyboard.down('Control'); await page.keyboard.press('KeyZ'); await page.keyboard.up('Control');
    await waitFor(async () => {
      const s = await call('studio_get_state', { times: [3.0] });
      return Math.abs(s.telemetry[0].lensMM - 85) > 1;
    }, { timeout: 4000, label: 'browser undo' });
  });

  await rep.step('Final frame keeps its shot rig + subject; subject covered at a shot end is flagged', async () => {
    const o = await import('../lib/studio_ops.mjs');
    const { evaluateCameraAt, trackedIdAt } = await import('../public/camera_engine.js');
    const pill = (id, x, z) => ({ id, name: id, kind: 'pill', color: '#5d7ea3', size: [0.52, 1.8, 0.36], posStart: [x, 0, z], posEnd: [x, 0, z] });
    const base = { ...o.createStarterScene('minimal_void'), duration: 6, cuts: [3], timeWarps: [], objects: [pill('A', -2, 0), pill('B', 2, 0)], trackedSubject: 'A', shake: { enabled: false } };
    const p = o.applyMove(base, { move: 'push_in', shot: 2, subject: 'B' }).project;
    const aim = (t) => evaluateCameraAt(p, t, false).aim[0];
    assert(trackedIdAt(p, 6) === 'B' && Math.abs(aim(6) - aim(5.95)) < 0.1, `final frame jumps: aim x ${aim(5.95).toFixed(2)} -> ${aim(6).toFixed(2)}`);
    const k = (t, x) => ({ t, pos: [x, 1.5, 6], aim: [0, 1.1, 0], lens: 35, roll: 0, aperture: 4, focusDist: null, easing: 'linear' });
    const cross = { ...base, cuts: [], rigRegions: [], rig: 'gimbal', objects: [pill('A', 0, 0), { ...pill('Wall', 0, 3), kind: 'box', size: [1, 3, 0.3] }], keyframes: [k(0, 5), k(6, 0)] };
    const iss = o.runPhysicsAudit(cross).issues.join(' | ');
    assert(/ends with the subject hidden behind "Wall"/.test(iss), 'covered ending not flagged: ' + iss);
    return 'ok';
  });

  await rep.step('Built-in moves never stop dead at an interior key', async () => {
    const o = await import('../lib/studio_ops.mjs');
    const { CAMERA_MOVES } = await import('../public/presets.js');
    const { evaluateCameraAt } = await import('../public/camera_engine.js');
    const still = { ...o.createStarterScene('minimal_void').shake, enabled: false }, slow = [];
    for (const mv of CAMERA_MOVES) {
      if (mv.id === 'bolt_whip') continue;   // "Whip & Stop": landing dead still on the subject is the move
      const p = { ...o.createStarterScene('minimal_void'), duration: 6, cuts: [], timeWarps: [] };
      p.objects = p.objects.map(x => ({ ...x, posEnd: x.posStart }));   // static subject: world speed = speed relative to it
      const q = o.applyMove(p, { move: mv.id, shot: 1 }).project;
      q.shake = still; q.rigRegions = (q.rigRegions || []).map(r => ({ ...r, shake: still }));
      const sp = (t) => { const a = evaluateCameraAt(q, t - 0.02, false).pos, b = evaluateCameraAt(q, t + 0.02, false).pos; return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) / 0.04; };
      let sum = 0, n = 0; for (let t = 0.1; t < 5.9; t += 0.05) { sum += sp(t); n++; }
      for (const k of q.keyframes) if (k.t > 0.1 && k.t < 5.9 && sp(k.t) < 0.1 * sum / n) slow.push(mv.id + '@' + k.t);
    }
    assert(!slow.length, 'camera stalls mid-move: ' + slow.join(', '));
    return CAMERA_MOVES.length + ' moves';
  });

  await rep.step('Prompt verbs: whip ≠ orbit, barrel roll kept, pace from path length, all beats kept', async () => {
    const { compilePrompt, createStarterScene } = await import('../lib/studio_ops.mjs');
    const { fmtTC } = await import('../public/prompt_compiler.js');
    const base = { ...createStarterScene('dialogue_two'), cuts: [], timeWarps: [], rigRegions: [], trackedSubject: null, duration: 4, rig: 'robo_arm' };
    const key = (t, pos, aim, x = {}) => ({ t, pos, aim, lens: 35, aperture: 2.8, focusDist: null, easing: 'linear', roll: 0, ...x });
    const cam = (p) => compilePrompt(p, 0, 'seedance', null).split('\n').filter(l => /CAMERA:/.test(l)).join('\n');
    const whip = { ...base, notes: [{ t0: 0, t1: 1.5, text: 'First beat.' }, { t0: 1.5, t1: 4, text: 'A: "You came back."' }],
      keyframes: [key(0, [0, 1.6, 5], [4, 1.5, 0], { easing: 'hold' }), key(1, [0, 1.6, 5], [4, 1.5, 0]), key(1.5, [0, 1.6, 5], [-4, 1.5, 0]), key(4, [0, 1.6, 5], [-4, 1.5, 0])] };
    assert(/whip-pans left/.test(cam(whip)) && !/orbits/.test(cam(whip)), 'whip pan: ' + cam(whip));
    assert(/First beat\./.test(compilePrompt(whip, 0, 'seedance', null)) && /You came back/.test(compilePrompt(whip, 0, 'seedance', null)), 'later beat dropped');
    const roll = { ...base, keyframes: [key(0, [0, 12, 20], [0, 1, 0]), key(4, [0, 1.5, 4], [0, 1, 0], { roll: 360, lens: 50 })] };
    assert(/barrel roll/.test(cam(roll)), 'barrel roll dropped: ' + cam(roll));
    const A = base.objects.find(o => o.kind === 'pill'), c = A.posStart;
    const orb = { ...base, trackedSubject: A.id, keyframes: Array.from({ length: 9 }, (_, i) => { const a = i / 8 * Math.PI; return key(i / 2, [c[0] + 4 * Math.sin(a), 1.5, c[2] + 4 * Math.cos(a)], [c[0], 1.2, c[2]]); }) };
    assert(/orbits 1[78]\d° counter-clockwise/.test(cam(orb)) && !/slow/.test(cam(orb)), 'orbit: ' + cam(orb));
    assert(fmtTC(59.97) === '1:00' && fmtTC(8.2) === '0:08.2', 'timecode rounding ' + fmtTC(59.97));
    return cam(whip).slice(cam(whip).indexOf('CAMERA'), 110);
  });

  await rep.step('studio_compile_prompt: image / happywan / seedance', async () => {
    const img = await call('studio_compile_prompt', { mode: 'image', t: 6 });
    const hw = await call('studio_compile_prompt', { mode: 'happywan' });
    const sd = await call('studio_compile_prompt', { mode: 'seedance' });
    assert(/50mm|50 mm/.test(img), 'image prompt lacks 50mm');
    assert(/21:9/.test(hw) && /SEEDANCE/i.test(sd), 'video prompts');
    assert(/Bullet Time/i.test(hw), 'speed ramp missing from HappyWan prompt');
    assert(/CAMERA: [a-z]/.test(sd) && /FRAMING: opens on/.test(sd) && /\[0:00–0:0\d/.test(sd), 'beats lack camera verbs / framing / timestamps');
    assert(/orbits \d+°/.test(hw), 'bullet-time orbit not described');
    assert(/5\. SOUND/.test(hw) && /Framing: /.test(img), 'sound / framing sections');
    return `${img.length}/${hw.length}/${sd.length} chars`;
  });

  await rep.step('studio_save_project / list / load', async () => {
    const s = await call('studio_save_project', { name: 'mcp_e2e_saved' });
    assert(s.ok && fs.existsSync(path.join(srv.dataDir, 'projects', 'mcp_e2e_saved.json')), 'save');
    const l = await call('studio_list_projects', {});
    assert(l.saved.some(x => x.name === 'mcp_e2e_saved') && l.starters.length === 12, 'list');
    await callLive('studio_load_project', { name: 'mcp_e2e' }, p => p.name === 'mcp_e2e');
    await callLive('studio_load_project', { name: 'mcp_e2e_saved' }, p => p.name === 'mcp_e2e_saved');
    return `${l.saved.length} saved`;
  });

  await rep.step('studio_get_profile / update_profile + saved move reuse', async () => {
    const p0 = await call('studio_get_profile', {});
    assert(p0.defaults, 'profile defaults');
    const u = await call('studio_update_profile', { patch: { defaults: { focalLength: 40 } }, saveMoveName: 'TestSignature' });
    assert(u.savedMoves.includes('TestSignature') && u.defaults.focalLength === 40, 'profile update');
    const m = await call('studio_apply_move', { move: 'TestSignature', shot: 1 });
    assert(/TestSignature/.test(m.label), m.label);
    await call('studio_update_profile', { removeMoveName: 'TestSignature' });
  });

  const exportsDir = path.join(srv.dataDir, 'exports');
  await rep.step('studio_render still (2K PNG, 21:9)', async () => {
    const r = await call('studio_render', { mode: 'still', t: 6 });
    const s = pngSize(r.file);
    assert(s.w === 2048 && s.h === Math.round(2048 / (21 / 9)), `${s.w}x${s.h}`);
    assert(r.file.startsWith(exportsDir), 'wrong dir');
    return `${s.w}×${s.h} ${(s.bytes / 1024).toFixed(0)}KB`;
  });
  await rep.step('studio_render depth PNG', async () => {
    const r = await call('studio_render', { mode: 'depth', t: 2 });
    const s = pngSize(r.file);
    return `${s.w}×${s.h}`;
  });
  await rep.step('studio_render 12-panel frames sheet', async () => {
    const r = await call('studio_render', { mode: 'sheet' });
    const s = pngSize(r.file);
    assert(s.w > 1900, `${s.w}`);
    return `${s.w}×${s.h}`;
  });
  await rep.step('studio_render MP4 slice (1.0s) via FFmpeg', async () => {
    const r = await call('studio_render', { mode: 'mp4', start: 4.5, end: 5.5 });
    assert(fs.statSync(r.file).size > 10000, 'mp4 too small');
    const pr = spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_frames,width,height,codec_name', '-of', 'csv=p=0', r.file], { encoding: 'utf8' });
    assert(pr.status === 0, 'ffprobe failed');
    const [codec, w, h, frames] = pr.stdout.trim().split(',');
    assert(codec === 'h264' && Number(frames) === 24, `ffprobe: ${pr.stdout}`);
    return `${codec} ${w}×${h} ${frames} frames`;
  });

  await rep.step('studio_render reports progress, so clients with a short timeout survive long renders', async () => {
    const got = [];
    // the render takes far longer than this timeout; only progress keeps the call alive
    const r = await client.callTool({ name: 'studio_render', arguments: { mode: 'mp4', start: 0, end: 4, width: 640 , height: 274 } }, undefined,
      { timeout: 6500, resetTimeoutOnProgress: true, onprogress: p => got.push(p) });
    assert(!r.isError, r.content?.[0]?.text);
    assert(got.some(p => p.total === 96 && p.progress >= 24), 'no frame counts: ' + JSON.stringify(got));
    assert(got.every((p, i) => !i || p.progress > got[i - 1].progress), 'progress must increase');
    return got.filter(p => p.total).map(p => p.message).slice(-2).join(', ');
  });

  await rep.step('New project / save-as never overwrite; a move saved from one shot is reusable', async () => {
    const file = (n) => path.join(srv.dataDir, 'projects', `${n}.json`);
    const first = fs.readFileSync(file('mcp_e2e'), 'utf8');
    const a = await call('studio_new_project', { name: 'mcp_e2e', starter: 'alley_chase' });
    assert(a.name === 'mcp_e2e_2' && fs.existsSync(file('mcp_e2e_2')), JSON.stringify(a));
    const b = await call('studio_save_project', { name: 'mcp_e2e' });
    assert(b.name === 'mcp_e2e_3', JSON.stringify(b));
    const c = await call('studio_save_project', { name: 'mcp_e2e_3' });
    assert(c.name === 'mcp_e2e_3', 'saving under its own name must stay in place');
    assert(fs.readFileSync(file('mcp_e2e'), 'utf8') === first, 'existing project overwritten');
    await call('studio_update_profile', { saveMoveName: 'qa orbit', saveMoveShot: 2 });
    const m = (await call('studio_get_profile')).savedMoves.find(x => x.name === 'qa orbit');
    assert(m.keyframes.length === 4 && m.rig === 'robo_arm' && m.timeWarps.length === 1, JSON.stringify(m).slice(0, 200));
    await call('studio_update_profile', { removeMoveName: 'qa orbit' });
  });

  await rep.step('Browser stayed error-free during the whole MCP session', async () => {
    await sleep(200);
    assert(!problems.length, problems.join('\n'));
    const act = await page.$$eval('#activityList .act-item', els => els.length);
    assert(act >= 10, `activity log only has ${act} entries`);
    return `${act} activity entries`;
  });
} catch (e) {
  console.error('FATAL', e);
  rep.results.push({ name: 'fatal', ok: false, error: e.message });
} finally {
  if (latencies.length) {
    const s = latencies.slice().sort((a, b) => a - b);
    console.log(`\n  MCP → browser live-sync latency: median ${s[Math.floor(s.length / 2)]}ms, max ${s.at(-1)}ms over ${s.length} tool calls`);
  }
  await client?.close().catch(() => {});
  await browser.close();
  await srv.stop();
}
process.exit(rep.finish() ? 0 : 1);
