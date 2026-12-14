#!/usr/bin/env node
// THE SHAPE LOCK. Hard-fails when anybody "improves" the blocking shapes. Do not loosen this file to make a change pass:
// read "SACRED SHAPE & PREVIS LAW" at the top of CLAUDE.md. Changing a limit here needs the owner's explicit request.
import fs from 'node:fs'; import path from 'node:path';
import * as THREE from 'three';
import { startServer, launchBrowser, openStudio, makeReporter, assert, ROOT } from './harness.mjs';
import { buildBody } from '../public/object_mesh.js';
import { OBJECT_KINDS, CUE_SHAPES, starterSize } from '../public/object_engine.js';
import { layers } from '../public/shape_law.js';
import { repairProject } from '../public/presets.js';
import { KITS, createStarterScene } from '../public/kits.js';
import { compilePrompt } from '../public/prompt_compiler.js';
import * as ops from '../lib/studio_ops.mjs';

// The contract is written out again on purpose: editing shape_law.js alone must not be able to unlock it.
const MAX = { pill: 2, box: 1, pillar: 1, cylinder: 1, cone: 1, sphere: 1, plane: 1, gap: 1, cue: 1, vehicle: 5, light: 1, mesh: 1 };
const GEO = { pill: ['CapsuleGeometry'], box: ['BoxGeometry'], pillar: ['CylinderGeometry'], cylinder: ['CylinderGeometry'], cone: ['ConeGeometry'], sphere: ['SphereGeometry'], plane: ['PlaneGeometry'], gap: ['BoxGeometry'], cue: ['SphereGeometry', 'BoxGeometry'], vehicle: ['BoxGeometry'], light: ['BoxGeometry'] };
const VERTICES = { BoxGeometry: 24, PlaneGeometry: 4, CylinderGeometry: 150, ConeGeometry: 120, SphereGeometry: 500, CapsuleGeometry: 1000 };
const FORBIDDEN = /hand|arm|leg|head|torso|foot|finger|humanoid|skeleton|rigged|mannequin|limb|neck|shoulder/i;
const STARTERS = ['alley_chase', 'product_tabletop', 'product_comp', 'dialogue_two', 'minimal_void', ...KITS.map(k => k.id)];
const rep = makeReporter('test_shapes'), read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function checkObject(where, kind, meshes) {
  assert(MAX[kind], `${where}: kind "${kind}" is not in the contract`);
  assert(meshes.length >= 1 && meshes.length <= MAX[kind], `${where}: ${kind} has ${meshes.length} meshes, the law allows ${MAX[kind]}`);
  for (const m of meshes) assert(!FORBIDDEN.test(m.name) && !m.instanced && !m.textured, `${where}: forbidden part "${m.name}"`);
  const bodies = meshes.filter(m => m.name === 'body'), extra = meshes.filter(m => m.name !== 'body'); assert(bodies.length === 1, `${where}: ${bodies.length} bodies`);
  const ok = { pill: 'facingDot', vehicle: 'wheel' }[kind]; assert(extra.every(m => m.name === ok && m.type === { facingDot: 'SphereGeometry', wheel: 'CylinderGeometry' }[ok]), `${where}: extra parts ${extra.map(m => m.name)}`);
  if (kind === 'mesh') return;   // the person's own imported file
  assert(GEO[kind].includes(bodies[0].type), `${where}: ${kind} is made of ${bodies[0].type}`);
  for (const m of meshes) assert(m.vertices <= VERTICES[m.type], `${where}: ${m.name} has ${m.vertices} vertices`);
}

await rep.step('every kind is exactly its primitive, in real metres, and fills its size', () => {
  assert([...OBJECT_KINDS].sort().join() === Object.keys(MAX).sort().join(), `kinds: ${OBJECT_KINDS}`); assert([...CUE_SHAPES].sort().join() === 'box,sphere', `effects: ${CUE_SHAPES}`);
  for (const kind of OBJECT_KINDS) for (const shape of kind === 'cue' ? [undefined, ...CUE_SHAPES] : [undefined]) {
    const size = starterSize(kind, shape), grp = new THREE.Group(); buildBody({ id: 'X', kind, shape, size }, grp, new THREE.MeshBasicMaterial());
    checkObject(`${kind} ${shape || ''}`, kind, grp.children.map(m => ({ name: m.name, type: m.geometry.type, vertices: m.geometry.attributes.position.count, instanced: m.isInstancedMesh })));
    const b = new THREE.Box3(); for (const m of grp.children) if (m.name === 'body') { m.geometry.computeBoundingBox(); b.copy(m.geometry.boundingBox); }
    const s = b.getSize(new THREE.Vector3()); for (const [i, a] of ['x', 'y', 'z'].entries()) if (!['plane', 'mesh', 'vehicle'].includes(kind)) assert(Math.abs(s[a] - size[i]) < size[i] * 0.05 + 1e-3, `${kind}: ${a} is ${s[a].toFixed(3)}, should be ${size[i]}`);
  }
  assert(starterSize('pill').join() === '0.5,1.8,0.35' && starterSize('vehicle').join() === '1.85,1.45,4.3', 'real-world sizes');
  const bike = new THREE.Group(); buildBody({ id: 'B', kind: 'vehicle', size: [0.6, 1.1, 2] }, bike, new THREE.MeshBasicMaterial()); assert(bike.children.length === 3, 'a bike is a box and two wheels');
});

await rep.step('no code builds anything else: geometry lives in one file, no particles, sprites, shadows or textures', () => {
  const files = fs.readdirSync(path.join(ROOT, 'public')).filter(f => f.endsWith('.js')), banned = /\b(Torus\w*|Lathe|Extrude|Shape|Icosahedron|Dodecahedron|Octahedron|Tube|Parametric|Text)Geometry\b|\b(InstancedMesh|SkinnedMesh|Skeleton|Bone|Sprite|Points|PointsMaterial|Fog|FogExp2|TextureLoader|CanvasTexture|AnimationMixer|GLTFLoader)\s*\(|castShadow\s*=\s*true|shadowMap\.enabled\s*=\s*true/;
  for (const f of files) {
    const s = read(`public/${f}`), hit = s.match(banned); assert(!hit, `${f} uses ${hit?.[0]}`);
    assert(!/mannequin|humanoid|poseArms|addArms|skeletal|walkCycle/i.test(f === 'shape_law.js' ? '' : s), `${f} mentions a figure with limbs`);
    const solids = [...s.matchAll(/new THREE\.(Capsule|Box|Cylinder|Cone|Sphere|Buffer|Plane)Geometry/g)].map(m => m[1]);
    const allowed = { 'object_mesh.js': null, 'app.js': ['Plane', 'Buffer', 'Buffer', 'Sphere'], 'optical_post.js': ['Plane'] }[f]; if (allowed !== null) assert(solids.sort().join() === (allowed || []).sort().join(), `${f} builds its own shapes: ${solids}`);   // ground, camera path, key markers, screen quad
  }
});

await rep.step('older shapes open as plain primitives; asking for them is refused', () => {
  const base = { posStart: [0, 0, 0], posEnd: [0, 0, 0], color: '#888888' }, p = repairProject({ name: 'x', duration: 5, keyframes: [], actions: [{ id: 'i', action: 'idle', object: 'a', t0: 0 }], objects: [
    { ...base, id: 'a', kind: 'pill', size: [0.5, 1.8, 0.35], body: 'mannequin' }, { ...base, id: 'b', kind: 'cove', size: [8, 3, 6] }, { ...base, id: 'c', kind: 'cylinder', size: [1, 1, 1], sides: 6 },
    ...['strip', 'disc', 'ring', 'burst', 'cone'].map(shape => ({ ...base, id: shape, kind: 'cue', shape, size: [0.4, 0.2, 0.6], cueStart: 1, cueEnd: 2 }))] }), o = (id) => p.objects.find(x => x.id === id);
  assert(!('body' in o('a')) && o('b').kind === 'box' && o('b').size[2] === 0.1 && Math.abs(o('b').posStart[2] + 2.95) < 1e-6 && !('sides' in o('c')), JSON.stringify(p.objects)); assert(o('burst').cueEnd === 1.125 && o('ring').cueEnd === 1.125, 'a flash lasts 3 frames'); assert(p.objects.filter(x => x.kind === 'cue').every(x => CUE_SHAPES.includes(x.shape)) && !p.actions.length, 'effects / sway');
  assert(JSON.stringify(repairProject(structuredClone(p))) === JSON.stringify(p), 'not stable');
  for (const bad of [{ id: 'q', kind: 'cove' }, { id: 'q', kind: 'humanoid' }]) { let no = false; try { ops.setObjects(p, { upsert: [bad] }); } catch { no = true; } assert(no, `${bad.kind} was accepted`); }
  const shapes = read('lib/mcp_shapes.mjs'); assert(!/\b(mannequin|cove|burst)\b/.test(shapes) && /THE SHAPE LAW/.test(shapes), 'the tools still offer banned shapes');
});

await rep.step('flat faces never share a plane (2 cm apart)', () => {
  const at = (id, kind, size, pos) => ({ id, kind, size, posStart: pos, posEnd: pos }), l = layers({ objects: [at('road', 'plane', [6, 0.002, 6], [0, 0, 0]), at('mat', 'plane', [2, 0.002, 2], [0, 0, 0]), at('table', 'box', [1, 0.8, 1], [0, 0, 0]), at('cloth', 'plane', [1, 0.002, 1], [0, 0.8, 0])] });
  assert(l.ground <= -0.0199 && Math.abs(l.lift.get('mat') - 0.02) < 1e-6 && Math.abs(l.lift.get('cloth') - 0.02) < 1e-6 && !l.lift.has('road'), JSON.stringify([l.ground, [...l.lift]]));
  assert(layers({ objects: [at('wall', 'box', [1, 2, 1], [0, 0, 0])] }).ground === 0, 'ground moved without a reason');
});

await rep.step('every shape type is translated to reality in the prompt, and primitive bleed is banned', () => {
  const p = createStarterScene('alley_chase'), add = (id, kind, name, more = {}) => ({ id, kind, name, size: starterSize(kind), color: '#888888', posStart: [0, 0, -5], posEnd: [0, 0, -5], ...more });
  p.objects.push(add('S', 'gap', 'Smoke'), add('R', 'plane', 'Road'), add('C', 'cylinder', 'Barrel'), add('P', 'sphere', 'Globe'));
  for (const mode of ['image', 'happywan', 'seedance']) { const t = compilePrompt(p, 1, mode); for (const re of [/capsule .*white dot.*No capsule/i, /pine trees \(never rocks/i, /bollards\/lamp posts \(never people/i, /cars with/i, /boxes and slabs .*architecture/i, /"Barrel", "Globe"/, /"Road".*real ground/i, /black gap "Smoke".*strictly inside/i, /glowing sphere/i, /PRIMITIVE BLEED BAN/]) assert(re.test(t), `${mode} prompt lacks ${re}`); }
});

await rep.step('the law stands at the top of CLAUDE.md and this test runs with npm test', () => {
  const c = read('CLAUDE.md'), i = c.indexOf('SACRED SHAPE & PREVIS LAW (NEVER VIOLATE)'); assert(i >= 0 && i < 200 && /NEVER enhance, beautify, sculpt/.test(c), 'the law is missing or not on top');
  assert(read('tests/run_all.mjs').includes("'test_shapes.mjs'") && /run_all/.test(JSON.parse(read('package.json')).scripts.test), 'not wired into npm test');
});

const srv = await startServer(Number(process.env.TEST_PORT || 5897)), browser = await launchBrowser();
try {
  const { page, problems } = await openStudio(browser, srv.base, { width: 1600, height: 900 });
  await rep.step(`all ${STARTERS.length} ready-made scenes, drawn: primitives only, hybrid look, black-and-white surroundings`, async () => {
    let n = 0;
    for (const id of STARTERS) {
      const p = createStarterScene(id); assert(p.look === 'hybrid', `${id} starts in ${p.look}`);
      const { shapes, world } = await page.evaluate((p) => { window.FRAMEZERO_API.loadProject(p); window.FRAMEZERO_API.renderFrameDataURL(0.5, 320, 180); return { shapes: window.FRAMEZERO_DEBUG.shapes(), world: window.FRAMEZERO_DEBUG.world() }; }, p);
      assert(shapes.length === p.objects.length && world.extra === 0 && !world.shadows, `${id}: something is in the scene that is not an object`);
      for (const o of shapes) {
        checkObject(`${id} / ${o.id}`, o.kind, o.meshes); n++; const src = p.objects.find(x => x.id === o.id), hero = ['pill', 'cue'].includes(o.kind) || src.highlight;
        for (const m of o.meshes) if (m.name !== 'facingDot' && o.kind !== 'light') assert(m.material === (o.kind === 'gap' ? 'gap' : hero ? m.material : 'depth') && (!hero || m.material !== 'depth'), `${id} / ${o.id}: ${m.name} is drawn as ${m.material}`);
      }
    }
    return `${n} objects`;
  });
  await rep.step('the finished picture: near white, far black, no colour outside the subject, no grid, overlay or light', async () => {
    const p = createStarterScene('minimal_void'); Object.assign(p, { dofEnabled: false, shutterAngle: 0, overlay: 'thirds' }); p.objects = [{ ...p.objects[0], posStart: [0, 0, 0], posEnd: [0, 0, 0] }]; p.trackedSubject = null; p.keyframes = [{ t: 0, pos: [0, 1.6, 4], aim: [0, 1, 0], lens: 28, roll: 0, aperture: 8, focusDist: 4, easing: 'linear' }];
    const px = (look, overlay, depth = false) => page.evaluate(async (p, depth) => {
      const A = window.FRAMEZERO_API; A.loadProject(p); const url = depth ? await A.renderDepthDataURL(0, 640, 360) : await A.renderFrameDataURL(0, 640, 360), im = new Image(); im.src = url; await im.decode(); const c = document.createElement('canvas'); c.width = 640; c.height = 360; const g = c.getContext('2d'); g.drawImage(im, 0, 0); return [...g.getImageData(0, 0, 640, 360).data];
    }, { ...p, look, overlay }, depth), at = (d, x, y) => d.slice((y * 640 + x) * 4, (y * 640 + x) * 4 + 3);
    const a = await px('hybrid', 'thirds'), b = await px('hybrid', 'none'), golden = await px('hybrid', 'safe'); assert(a.every((v, i) => v === b[i]) && golden.every((v, i) => v === b[i]), 'composition guides are in the picture');
    let colour = 0, outside = 0; for (let y = 0; y < 360; y++) for (let x = 0; x < 640; x++) { const [r, g, bl] = at(a, x, y); if (Math.max(r, g, bl) - Math.min(r, g, bl) > 6) { colour++; if (x < 240 || x > 400) outside++; } } assert(colour > 2000 && outside === 0, `${outside} coloured pixels outside the person`);
    const near = at(a, 100, 355)[0], mid = at(a, 100, 260)[0], sky = at(a, 100, 20)[0]; assert(near > mid && mid > sky && sky === 0, `near ${near}, middle ${mid}, sky ${sky}`);
    for (let y = 250; y < 359; y++) { const row = [...Array(200).keys()].map(x => at(a, x, y)[0]); assert(Math.max(...row) - Math.min(...row) <= 2, `lines or squares on the ground in row ${y}`); }   // a grid would break the even row
    const d = await px('hybrid', 'thirds', true); for (let i = 0; i < d.length; i += 4) assert(d[i] === d[i + 1] && d[i] === d[i + 2], 'colour in the depth map');
    return `ground ${near} → ${mid}, sky ${sky}`;
  });
  await rep.step('the add buttons only offer the contract', async () => {
    const kinds = await page.$$eval('[data-add]', l => l.map(b => b.dataset.add)); assert(kinds.every(k => MAX[k]), kinds.join()); const text = await page.evaluate(() => document.body.textContent); assert(!/shockwave|particle|hexagon|backdrop|mannequin|jointed/i.test(text), 'a banned shape is still offered');
  });
  await rep.step('no console or WebGL errors', () => assert(!problems.length, problems.join(' | ')));
} finally { await browser.close(); await srv.stop(); }
process.exit(rep.finish() ? 0 : 1);
