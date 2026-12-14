// FrameZero Studio — builds THE plain primitive of every object and puts an evaluated state (object_engine.js) on it.
// SACRED SHAPE LAW (shape_law.js, CLAUDE.md): one primitive per object. Never add a limb, bevel, label, ornament or particle.
// `size` in metres: [width, height, depth]; round things use width as their diameter. pos = middle of the underside.
import * as THREE from 'three';
import { anchorOf } from './object_engine.js';
import { createBasicPillMaterial } from './optical_post.js';
import { SEGMENTS } from './shape_law.js';

/** Unit-box geometry of the person's own imported model (see lib/model_import.mjs), or null while it is loading. */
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

const wheelRadius = (h, d) => Math.min(0.32, h * 0.25, d * 0.2);
export function buildGeometry(obj, onModel) {
  const [w, h, d] = obj.size || [1, 1, 1];
  const up = (g, y = h * 0.5) => g.translate(0, y, 0), ball = () => new THREE.SphereGeometry(0.5, 28, 16);
  switch (obj.kind) {
    case 'pill': { const r = Math.min(w, h) / 2; return up(new THREE.CapsuleGeometry(r, Math.max(1e-4, h - 2 * r), 8, 28).scale(w / (2 * r), 1, d / (2 * r))); }   // one limbless capsule
    case 'pillar': case 'cylinder': return up(new THREE.CylinderGeometry(w * 0.5, w * 0.5, h, SEGMENTS.cylinder).scale(1, 1, d / w));
    case 'cone': return up(new THREE.ConeGeometry(w * 0.5, h, SEGMENTS.cone));
    case 'sphere': return up(ball().scale(w, h, d));
    case 'plane': return new THREE.PlaneGeometry(w, d).rotateX(-Math.PI / 2);
    case 'vehicle': { const c = wheelRadius(h, d); return new THREE.BoxGeometry(w, h - c, d).translate(0, c + (h - c) / 2, 0); }   // the body sits on its wheels
    case 'mesh': { const g = obj.model && loadModel(obj.model, onModel); return g ? g.clone().scale(w, h, d) : up(new THREE.BoxGeometry(w, h, d)); }
    case 'cue': return obj.shape === 'box' ? up(new THREE.BoxGeometry(w, h, d)) : anchorOf(obj) === 'center' ? ball().scale(w, w, w) : up(ball().scale(w, w, w), w * 0.5);
    default: return up(new THREE.BoxGeometry(w, h, d));   // box, gap, light
  }
}

/** Adds the object's primitive to its group, plus the only two extras the law allows: the facing dot and plain wheels. */
export function buildBody(obj, grp, material, onModel) {
  const [w, h, d] = obj.size || [1, 1, 1], body = new THREE.Mesh(buildGeometry(obj, onModel), material);
  if (obj.kind === 'plane') body.userData.thin = true;
  body.name = 'body'; body.userData.objId = obj.id; grp.add(body);
  if (obj.kind === 'pill' && obj.facingDot !== false) {   // at eye level, on the surface of the capsule
    const r = Math.min(w, d) * 0.13, y = h * 0.92, R = Math.min(w, h) / 2, over = Math.max(0, y - (h - R)) / R;
    const dot = new THREE.Mesh(new THREE.SphereGeometry(r, SEGMENTS.dot * 2, SEGMENTS.dot), new THREE.MeshBasicMaterial({ color: 0xffffff }));
    dot.name = 'facingDot'; dot.position.set(0, y, d / 2 * Math.sqrt(1 - over * over)); grp.add(dot);
  }
  if (obj.kind === 'vehicle') {   // four wheels, two for a bike
    const r = wheelRadius(h, d), bike = w < 1 && w < d * 0.45 && d > 1.2, t = bike ? w * 0.4 : w * 0.13, geo = new THREE.CylinderGeometry(r, r, t, SEGMENTS.wheel).rotateZ(Math.PI / 2);
    for (const sx of bike ? [0] : [-1, 1]) for (const sz of [-1, 1]) { const m = new THREE.Mesh(geo, material); m.name = 'wheel'; m.position.set(sx * w * 0.48, r, sz * d * (bike ? 0.5 : 0.33)); grp.add(m); }
  }
  return body;
}

export function cueMaterial(obj) {
  const m = createBasicPillMaterial(obj.color || '#f5a623', true);
  m.userData.base = m.color.clone();
  return m;
}

/** Puts an evaluated state (renderStateAt) on the object's group. */
export function poseObject(grp, obj, s) {
  const h = anchorOf(obj) === 'center' ? 0 : (obj.size?.[1] || 1) * s.scale, lift = grp.userData.lift || 0;
  const [rx, ry, rz] = s.rot.map(v => v * Math.PI / 180);
  grp.rotation.set(rx, ry, rz, 'YXZ');
  grp.scale.setScalar(s.scale);
  grp.position.set(s.pos[0], s.pos[1] + lift, s.pos[2]);
  grp.userData.pivot = [0, lift, 0];
  if (rx || rz) {   // turn around the middle (or the object's own pivot), not around the base
    const c = h * (obj.pivot ?? 0.5), v = new THREE.Vector3(0, c, 0).applyEuler(grp.rotation);
    grp.userData.pivot = [-v.x, c - v.y + lift, -v.z];
    grp.position.x -= v.x; grp.position.y += c - v.y; grp.position.z -= v.z;
  }
  grp.visible = s.visible;
  if (obj.kind === 'cue') {
    const m = grp.userData.basicMat;
    m.color.copy(m.userData.base).multiplyScalar(s.emission);
    m.opacity = s.opacity;
    if (m.transparent !== s.opacity < 0.999) { m.transparent = s.opacity < 0.999; m.needsUpdate = true; }
    m.depthWrite = s.opacity > 0.5;   // a faint veil must not decide what is in focus
    grp.userData.opacity = s.opacity;
  }
}
