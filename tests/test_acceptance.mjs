#!/usr/bin/env node
// The "sneaker loop" acceptance test: a 10 s product loop (lift, float, slam, macro, seamless) built through Claude's tools
// only, in at most 8 calls. Each check prints its evidence. Pictures go to $ACCEPT_OUT when it is set.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { ROOT, startServer, makeReporter, assert } from './harness.mjs';

const PORT = Number(process.env.TEST_PORT || 5899) + 7, OUT = process.env.ACCEPT_OUT;
const rep = makeReporter('test_acceptance');
const srv = await startServer(PORT);
let client, calls = 0, picture = 0;
const call = async (name, args = {}) => {
  calls++;
  const r = await client.callTool({ name, arguments: args }, undefined, { timeout: 180000 });
  if (r.isError) throw new Error(`${name}: ${r.content[0].text}`);
  const img = r.content.find(c => c.type === 'image');
  if (img && OUT) { fs.mkdirSync(OUT, { recursive: true }); fs.writeFileSync(path.join(OUT, `${++picture}_${name}.jpg`), Buffer.from(img.data, 'base64')); }
  let data; try { data = JSON.parse(r.content[0].text); } catch { data = r.content[0].text; }
  return { data, img };
};
const key = (t, pos, lens, easing = 'catmull', extra = {}) => ({ t, pos, lens, easing, aperture: lens >= 85 ? 2.8 : 4, aim: [0, 0.42, 0], ...extra });

try {
  client = new Client({ name: 'framezero-acceptance', version: '1.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [path.join(ROOT, 'mcp.mjs')], env: { ...process.env, FRAMEZERO_PORT: String(PORT), FRAMEZERO_NO_OPEN: '1' }, stderr: 'ignore' }));

  let made, scene, fit, sheet, top, macro, prompt, state;
  await rep.step('1. product_tabletop starter with loop: true', async () => {
    made = (await call('studio_new_project', { name: 'sneaker_loop', starter: 'product_tabletop', duration: 10, loop: true })).data;
    assert(made.trackedSubject === 'HERO_PRODUCT', 'tracked subject');
    return made.objects.map(o => o.id).join(', ');
  });

  await rep.step('2. whole scene in one call (camera deliberately too fast)', async () => {
    scene = await call('studio_apply_scene', {
      optics: { look: 'hybrid' },
      objects: {
        upsert: [
          { id: 'SHOE', kind: 'box', name: 'Morphist sneaker', color: '#c96a5b', size: [0.11, 0.12, 0.30], highlight: true, posStart: [0, 0.35, 0], keyframes: [
            { t: 0, pos: [0, 0.35, 0], rot: [0, 0, 0], easing: 'hold' }, { t: 1.55, pos: [0, 0.35, 0], easing: 'ease' },
            { t: 2.2, pos: [0, 0.62, 0], rot: [0, 25, 8], easing: 'catmull' }, { t: 4.55, pos: [0, 0.66, 0], rot: [0, 40, 0], easing: 'slam' },
            { t: 4.85, pos: [0, 0.35, 0], rot: [0, 0, 0], easing: 'hold' }] },
          { id: 'PLINTH', name: 'Concrete plinth', size: [0.8, 0.35] },
          { id: 'ORANGE_STRIP', kind: 'light', light: 'strip', color: '#ff6a00', name: 'Orange strip', size: [0.04, 0.9, 0.04], posStart: [-0.8, 0.1, -0.7] },
          { id: 'DUST_RING', kind: 'cue', shape: 'box', name: 'Dust shockwave', color: '#b9b4ac', size: [0.54, 0.02, 0.54], posStart: [0, 0.35, 0], cueStart: 4.85, cueEnd: 5.6 },
          { id: 'SPARKS', kind: 'cue', shape: 'sphere', name: 'Orange debris spray', color: '#ff6a00', size: [0.25, 0.25, 0.25], posStart: [0, 0.35, 0], cueStart: 4.85, cueEnd: 5.6 },
        ],
        remove: ['HERO_PRODUCT'], trackedSubject: 'SHOE',
      },
      timeWarps: { slowMoIntent: [{ t0: 1.55, t1: 4.55, factor: 4, text: 'weightless, shot like high-speed footage' }, { t0: 4.85, t1: 6, factor: 5 }] },
      camera: { mode: 'replace', keyframes: [
        key(0, [0.82, 0.50, 0.75], 50), key(0.5, [0.75, 0.50, 0.85], 50, 'robo_snap'), key(0.7, [1.7, 1.0, 1.6], 35, 'robo_snap'), key(1.5, [0.28, 0.62, 0.50], 85, 'ease'),
        key(1.9, [0.40, 0.48, 0.72], 50), key(2.6, [0.80, 0.48, 0.14], 50), key(3.1, [0.64, 0.50, -0.52], 50), key(3.4, [0.40, 0.60, -0.70], 50), key(4.2, [0, 2.0, 0], 35, 'hold'), key(4.4, [0, 2.0, 0], 35),
        key(4.55, [0.08, 1.75, 0.20], 35), key(5.05, [0.62, 0.48, 0.62], 40), key(6.0, [0.58, 0.46, 0.46], 40, 'ease'),
        key(6.3, [0.32, 0.47, 0.22], 100, 'linear', { aim: [0, 0.41, 0.08] }), key(7.8, [0.32, 0.46, 0.02], 100, 'ease', { aim: [0, 0.41, -0.12] }), key(8.8, [0.95, 0.62, -0.10], 50), key(10, [0.82, 0.50, 0.75], 50)] },
      rig: [{ rig: 'robo_arm' }, { t0: 6.1, t1: 8, rig: 'robo_arm', track: null }],
      notes: [{ t0: 0, t1: 1.5, text: 'Hero, then a robotic snap back and in.' }, { t0: 6.2, t1: 7.8, text: 'Macro slide along the side.' }],
      markers: [{ t: 0, label: 'Seam' }, { t: 1.5, label: 'Dead stop' }, { t: 2.2, label: 'Floating' }, { t: 3.1, label: 'Orbit' }, { t: 4.3, label: 'Overhead' }, { t: 4.85, label: 'SLAM' }, { t: 5.1, label: 'Impact' }, { t: 7, label: 'Macro' }, { t: 10, label: 'Seam' }],
      preview: false, report: 'full',
    });
    const over = scene.data.audit.details.filter(d => ['speed', 'rotation'].includes(d.type));
    assert(over.length, 'the draft should be too fast');
    return over.map(d => `${d.value}${d.unit} at ${d.t}s between keys ${d.segment.join('–')}s (limit ${d.limit})`).join('; ');
  });

  await rep.step('3. fit_to_rig brings it within robotic-arm limits in one call', async () => {
    fit = (await call('studio_fit_to_rig', { pin: [4.2, 4.4] })).data;
    assert(fit.fits, JSON.stringify(fit.remaining));
    assert(!fit.audit.issues.length, fit.audit.issues.join(' | '));
    return `${fit.before.maxSpeed} → ${fit.after.maxSpeed} m/s, ${fit.before.maxRot} → ${fit.after.maxRot} °/s, ${fit.changes.length} keys`;
  });

  await rep.step('4. sheet at the marker times comes back inline', async () => {
    sheet = await call('studio_render', { mode: 'sheet', useMarkers: true });
    assert(sheet.img?.mimeType === 'image/jpeg' && sheet.data.panels.length === 9, 'inline sheet');
    assert(sheet.data.panels.every(p => p.rigOk), 'a panel breaks the rig limit');
    return `${sheet.data.panels.length} panels, ${Math.round(sheet.img.data.length * 0.75 / 1024)} KB`;
  });
  await rep.step('5. shoe rests, lifts to 0.62 m by 2.2 s, floats turning, slams at 4.85 s · orbit tracks it · overhead has no spin', async () => {
    state = (await call('studio_get_state', { times: [1, 1.55, 2.2, 3, 3.4, 4.2, 4.3, 4.55, 4.85, 5, 7] })).data;
    top = (await call('studio_preview', { t: 4.3 })).data;
    const at = Object.fromEntries(state.telemetry.map(t => [t.t, t])), y = (t) => at[t].objects.SHOE.pos[1];
    assert(y(1) === 0.35 && y(1.55) === 0.35 && y(2.2) === 0.62 && y(3) > 0.62 && y(4.85) === 0.35 && y(5) === 0.35, 'shoe path');
    assert(at[3.4].objects.SHOE.rot[1] > at[2.2].objects.SHOE.rot[1], 'slow rotation');
    for (const t of [2.2, 3, 3.4]) assert(at[t].tracked === 'SHOE' && Math.abs(at[t].aim[1] - (y(t) + 0.06)) < 0.005, `aim at ${t}s is ${at[t].aim}`);
    assert(at[4.3].pitchDeg < -89, `pitch ${at[4.3].pitchDeg}`);
    const spin = state.telemetry.map(t => t.imageSpinDegPerS || 0);
    assert((at[4.3].imageSpinDegPerS || 0) < 1 && Math.max(...spin) < 300, `spin ${spin}`);
    const rgb = (p) => spawnSync('ffmpeg', ['-v', 'error', '-i', p, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'], { maxBuffer: 1e8 }).stdout;
    const sheetPx = rgb(sheet.data.file); let orange = 0;   // the strip is #ff6a00, like the sparks: before the slam nothing may be that orange
    const width = sheet.data.width, third = Math.floor(sheet.data.height / 3) * width * 3;
    for (let i = 0; i < third; i += 3) if (sheetPx[i] > 235 && sheetPx[i + 1] > 80 && sheetPx[i + 1] < 130 && sheetPx[i + 2] < 30) orange++;
    assert(orange === 0, `${orange} strip-light pixels in the sheet`);
    return `pitch at 4.3 s: ${at[4.3].pitchDeg}°, picture turn ${at[4.3].imageSpinDegPerS || 0}°/s; strip light in the pictures: 0 pixels; peak shoe speed ${scene.data.objectPeaks.find(o => o.id === 'SHOE').maxSpeed} m/s`;
  });
  await rep.step('6. macro at 100 mm from 0.3–0.4 m · audit and loop seam are clean', async () => {
    const m = state.telemetry.find(t => t.t === 7);
    assert(Math.round(m.lensMM) === 100 && m.distToHero >= 0.3 && m.distToHero <= 0.4, `${m.lensMM}mm ${m.distToHero}m`);
    assert(state.audit.loop.clean && state.audit.pass, JSON.stringify(state.audit.loop));
    const depth = (await call('studio_render', { mode: 'depth', t: 7 })).data;
    const grey = spawnSync('ffmpeg', ['-v', 'error', '-i', depth.file, '-vf', 'scale=160:90', '-f', 'rawvideo', '-pix_fmt', 'gray', '-'], { maxBuffer: 1e7 }).stdout;
    const levels = new Set(grey).size, white = [...grey].filter(v => v > 250).length / grey.length;
    assert(levels > 25 && white < 0.1, `depth picture: ${levels} grey levels, ${Math.round(white * 100)}% white`);
    return `depth map: ${levels} grey levels, ${Math.round(white * 100)}% pure white; ${m.lensMM}mm at ${m.distToHero} m; seam: ${state.audit.loop.posGap} m, ${state.audit.loop.aimGapDeg}°, ${state.audit.loop.velocityGap} m/s`;
  });
  await rep.step('7. happywan prompt tells lift, slam, slow motion and impact from the data', async () => {
    prompt = (await call('studio_compile_prompt', { mode: 'happywan' })).data;
    for (const re of [/sneaker lifts up 27cm/i, /slams down 31cm/i, /SLOW-MOTION LOOK/, /shockwave/i, /debris/i, /orange strip light/i, /Seamless loop/]) assert(re.test(prompt), `prompt lacks ${re}`);
    if (OUT) fs.writeFileSync(path.join(OUT, 'prompt.txt'), prompt);
    return `${prompt.length} characters`;
  });
  await rep.step('8. at most 8 tool calls, MCP only', async () => { assert(calls <= 8, `${calls} calls`); return `${calls} calls`; });
} finally {
  await client?.close().catch(() => {});
  await srv.stop();
}
process.exit(rep.finish() ? 0 : 1);
