// FrameZero Studio — builds the simple stand-in geometry for every object kind and effect shape, and applies an evaluated
// state (object_engine.js) to it. `size` in metres:
//   pill, box, vehicle, mesh, light [width, height, depth] · pillar, cylinder [diameter, height, depth diameter] · cone [diameter, height, -]
//   sphere [w, h, d] · plane [width, -, depth] flat · cove [width, wall height, floor depth], the wall rises on the -Z side
//   effects: sphere [diameter] · box, strip [w, h, d] · disc [diameter, thickness] · ring [start radius, thickness, end radius]
//            burst [spread diameter, spray height, particle size] · cone (light beam) [diameter at the bottom, height]
import * as THREE from 'three';
import { anchorOf } from './object_engine.js';
import { createBasicPillMaterial } from './optical_post.js';
import { personParts } from './body.js';

const PARTICLES = 60;

/** Fewer than 16 sides should read as flat faces (a hex plinth), not as a lumpy cylinder. */
const facet = (geo, sides) => { if (sides >= 16) return geo; const g = geo.toNonIndexed(); g.computeVertexNormals(); return g; };

function coveGeometry(w, h, d) {
  const r = Math.min(h, d) * 0.45, N = 24, top = 0.002, pts = [[d / 2, top], [-d / 2 + r, top]];
  for (let i = 1; i <= N; i++) { const a = (i / N) * Math.PI / 2; pts.push([-d / 2 + r - Math.sin(a) * r, top + r - Math.cos(a) * r]); }
  pts.push([-d / 2, h]);
  const pos = [], idx = [];
  for (const [z, y] of pts) pos.push(-w / 2, y, z, w / 2, y, z);
  for (let i = 0; i < pts.length - 1; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx); g.computeVertexNormals();
  return g;
}

/** One geometry out of several (positions and normals only). */
function merged(list) {
  const pos = [], nor = []; for (const g0 of list) { const g = g0.index ? g0.toNonIndexed() : g0; pos.push(...g.attributes.position.array); nor.push(...g.attributes.normal.array); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); return g;
}
/** Jointed stand-in figure: head, neck, chest, hips and legs. The arms are separate, they follow the hands. */
function mannequinGeometry(obj) {
  const p = personParts(obj), H = p.H, sx = p.shoulderW / 2, limb = (r, a, b) => { const A = new THREE.Vector3(...a), B = new THREE.Vector3(...b), L = A.distanceTo(B), g = new THREE.CapsuleGeometry(r, Math.max(0.01, L), 8, 16); g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), B.clone().sub(A).normalize())); return g.translate(...A.lerp(B, 0.5).toArray()); };
  const head = new THREE.SphereGeometry(0.5, 28, 20).scale(p.headW, p.headH, p.headW * 1.15).translate(0, H - p.headH / 2, 0.006 * H), chest = new THREE.CapsuleGeometry(0.5, 0.7, 10, 24).scale(sx * 1.72, 0.175 * H, 0.125 * H).translate(0, 0.715 * H, 0);
  const hips = new THREE.SphereGeometry(0.5, 24, 16).scale(sx * 1.5, 0.15 * H, 0.125 * H).translate(0, 0.525 * H, 0), waist = new THREE.CylinderGeometry(sx * 0.66, sx * 0.62, 0.12 * H, 24).scale(1, 1, 0.72).translate(0, 0.6 * H, 0);
  return merged([head, limb(0.027 * H, [0, 0.83 * H, 0], [0, 0.885 * H, 0]), chest, waist, hips, ...[-1, 1].flatMap(s => [limb(0.04 * H, [s * sx * 0.48, 0.5 * H, 0], [s * sx * 0.46, 0.28 * H, 0.005 * H]), limb(0.03 * H, [s * sx * 0.46, 0.28 * H, 0.005 * H], [s * sx * 0.45, 0.045 * H, -0.005 * H]), new THREE.SphereGeometry(0.5, 14, 10).scale(0.05 * H, 0.035 * H, 0.14 * H).translate(s * sx * 0.45, 0.0175 * H, 0.03 * H)])]);
}
/** Upper arm, forearm and hand for both sides: bone meshes placed by poseArms. */
function addArms(obj, grp, material) {
  const p = personParts(obj), H = p.H, bone = (r, L) => new THREE.CapsuleGeometry(r, L, 6, 14).translate(0, L / 2, 0), make = (g) => { const m = new THREE.Mesh(g, material); m.userData.objId = obj.id; grp.add(m); return m; };
  grp.userData.arms = Object.fromEntries(['L', 'R'].map(s => [s, { upper: make(bone(0.025 * H, p.upperArm)), fore: make(bone(0.02 * H, p.foreArm)), hand: make(new THREE.SphereGeometry(0.5, 14, 10).scale(0.045 * H, 0.055 * H, 0.05 * H)) }]));
}
const UP = new THREE.Vector3(0, 1, 0);
export function poseArms(grp, arms) {
  for (const s of ['L', 'R']) {
    const m = grp.userData.arms[s], a = arms[s], A = new THREE.Vector3(...a.shoulder), E = new THREE.Vector3(...a.elbow), B = new THREE.Vector3(...a.hand);
    m.upper.position.copy(A); m.upper.quaternion.setFromUnitVectors(UP, E.clone().sub(A).normalize()); m.fore.position.copy(E); m.fore.quaternion.setFromUnitVectors(UP, B.clone().sub(E).normalize()); m.hand.position.copy(B);
  }
}

/** Unit-box geometry of an imported model (see lib/model_import.mjs), or null while it is loading. */
const models = new Map();   // name -> { geo, promise }
export function loadModel(name, onReady) {
  let m = models.get(name);
  if (!m) {
    m = { geo: null, error: null };
    m.promise = fetch(`/api/models/${encodeURIComponent(name)}`).then(async (r) => {
      if (!r.ok) throw new Error(`Model "${name}" is missing`);
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(await r.arrayBuffer()), 3));
      g.computeVertexNormals();
      m.geo = g;
    }).catch((e) => { m.error = e.message; models.delete(name); });   // asked for again after the next change
    models.set(name, m);
  }
  if (!m.geo && onReady) m.promise.then(() => { if (m.geo) onReady(); });
  return m.geo;
}
export const modelsReady = () => Promise.all([...models.values()].map(m => m.promise));

export function buildGeometry(obj, onModel) {
  const [w, h, d] = obj.size || [1, 1, 1];
  const up = (g, y = h * 0.5) => g.translate(0, y, 0);
  switch (obj.kind) {
    case 'pill': if (obj.body === 'mannequin') return mannequinGeometry(obj); else { const r = Math.max(obj.size && Math.min(w, d) < 0.1 ? 0.005 : 0.05, Math.min(w, d) * 0.5); return up(new THREE.CapsuleGeometry(r, Math.max(0.02, h - 2 * r), 16, 48)); }
    case 'pillar': return up(new THREE.CylinderGeometry(w * 0.5, w * 0.5, h, 40));
    case 'cylinder': { const n = obj.sides || 48; return facet(up(new THREE.CylinderGeometry(w * 0.5, w * 0.5, h, n)).scale(1, 1, d / w), n); }
    case 'cone': return up(new THREE.ConeGeometry(w * 0.5, h, 40));
    case 'sphere': return up(new THREE.SphereGeometry(0.5, 48, 32).scale(w, h, d));
    case 'plane': return new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2).translate(0, 0.002, 0);
    case 'cove': return coveGeometry(w, h, d);
    case 'mesh': { const g = obj.model && loadModel(obj.model, onModel); return g ? g.clone().scale(w, h, d) : up(new THREE.BoxGeometry(w, h, d)); }
    case 'light': return up(new THREE.BoxGeometry(w, h, d));
    case 'cue':
      switch (obj.shape) {
        case 'box': case 'strip': return up(new THREE.BoxGeometry(w, h, d));
        case 'disc': return up(new THREE.CylinderGeometry(w * 0.5, w * 0.5, h, 64));
        case 'ring': return new THREE.TorusGeometry(1, 0.5, 12, 96).rotateX(Math.PI / 2);   // unit ring, shaped per frame
        case 'burst': return new THREE.IcosahedronGeometry(0.5, 1);
        case 'cone': return up(new THREE.ConeGeometry(w * 0.5, h, 48, 1, true));
        case 'sphere': return anchorOf(obj) === 'center' ? new THREE.SphereGeometry(w * 0.5, 40, 28) : up(new THREE.SphereGeometry(w * 0.5, 40, 28), w * 0.5);
        default: return new THREE.SphereGeometry(w * 0.5, 40, 28);
      }
    default: return up(new THREE.BoxGeometry(w, h, d));
  }
}

/** Same spray every time for the same object, so every frame and every re-render match. */
function particles(id) {
  let s = 2166136261;
  for (const ch of String(id)) s = Math.imul(s ^ ch.charCodeAt(0), 16777619) >>> 0;
  const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
  return Array.from({ length: PARTICLES }, () => ({ a: rnd() * Math.PI * 2, r: 0.35 + 0.65 * rnd(), h: 0.25 + 0.75 * rnd(), s: 0.5 + rnd() }));
}

/** Adds the body to the group. Effects that change shape over time register grp.userData.animate(progress). */
export function buildBody(obj, grp, material, onModel) {
  const geo = buildGeometry(obj, onModel), [w, h, d] = obj.size || [1, 1, 1];
  let body;
  if (obj.kind === 'cue' && obj.shape === 'burst') {
    body = new THREE.InstancedMesh(geo, material, PARTICLES);
    body.frustumCulled = false;
    const ps = particles(obj.id), m = new THREE.Matrix4();
    grp.userData.animate = (u) => {
      const out = 1 - (1 - u) ** 2.2;
      ps.forEach((p, i) => {
        const r = w * 0.5 * p.r * out, y = Math.max(d * 0.5, h * p.h * 4 * u * (1 - u)), k = d * p.s * (1 - 0.6 * u);
        m.makeScale(k, k, k).setPosition(Math.cos(p.a) * r, y, Math.sin(p.a) * r);
        body.setMatrixAt(i, m);
      });
      body.instanceMatrix.needsUpdate = true;
    };
  } else {
    body = new THREE.Mesh(geo, material);
    if (obj.kind === 'cue' && obj.shape === 'ring') grp.userData.animate = (u) => {
      const r = w + (d - w) * (1 - (1 - u) ** 2);
      const thick = Math.max(0.002, h);
      // the tube keeps its thickness while the ring grows: rebuild the two radii instead of scaling them together
      const pos = body.geometry.attributes.position, base = (body.userData.base ||= pos.array.slice());
      for (let i = 0; i < pos.count; i++) {
        const x = base[i * 3], y = base[i * 3 + 1], z = base[i * 3 + 2], q = Math.hypot(x, z) || 1;
        const R = Math.max(0.001, r + (q - 1) * thick);
        pos.setXYZ(i, x / q * R, y * thick + thick * 0.5, z / q * R);
      }
      pos.needsUpdate = true; body.geometry.computeBoundingSphere();
    };
  }
  if (obj.kind === 'pill' && obj.body === 'mannequin') addArms(obj, grp, material);
  if (obj.kind === 'cove' || obj.kind === 'plane') body.userData.thin = true;
  body.name = 'body';
  body.userData.objId = obj.id;
  grp.userData.animate?.(0);
  return body;
}

export function cueMaterial(obj) {
  const m = createBasicPillMaterial(obj.color || '#f5a623', true);
  m.userData.base = m.color.clone();
  if (obj.shape === 'cone' || obj.shape === 'disc') m.side = THREE.DoubleSide;
  return m;
}

/** Puts an evaluated state (renderStateAt) on the object's group. */
export function poseObject(grp, obj, s) {
  const h = anchorOf(obj) === 'center' ? 0 : (obj.size?.[1] || 1) * s.scale;
  const [rx, ry, rz] = s.rot.map(v => v * Math.PI / 180);
  grp.rotation.set(rx, ry, rz, 'YXZ');
  grp.scale.setScalar(s.scale);
  grp.position.set(s.pos[0], s.pos[1], s.pos[2]);
  grp.userData.pivot = [0, 0, 0];
  if (rx || rz) {   // turn around the middle (or the object's own pivot), not around the foot
    const c = h * (obj.pivot ?? 0.5), v = new THREE.Vector3(0, c, 0).applyEuler(grp.rotation);
    grp.userData.pivot = [-v.x, c - v.y, -v.z];
    grp.position.x -= v.x; grp.position.y += c - v.y; grp.position.z -= v.z;
  }
  grp.visible = s.visible;
  if (s.progress !== undefined) grp.userData.animate?.(s.progress);
  if (obj.kind === 'cue') {
    const m = grp.userData.basicMat;
    m.color.copy(m.userData.base).multiplyScalar(s.emission);
    m.opacity = s.opacity;
    if (m.transparent !== s.opacity < 0.999) { m.transparent = s.opacity < 0.999; m.needsUpdate = true; }
    m.depthWrite = s.opacity > 0.5;   // a faint veil must not decide what is in focus
    grp.userData.opacity = s.opacity;
  }
}
