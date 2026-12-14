// FrameZero Studio — THE SHAPE LAW. Read "SACRED SHAPE & PREVIS LAW" in CLAUDE.md before touching this file.
// A 3D reference carries two signals, the camera and the silhouette, and AI models copy BOTH. So every object is one plain
// primitive: a camera and a depth map to follow, and nobody to copy. tests/test_shapes.mjs hard-fails when this drifts.

/** The most meshes one object of a kind may have. */
export const MAX_MESHES = { pill: 2, box: 1, pillar: 1, cylinder: 1, cone: 1, sphere: 1, plane: 1, gap: 1, cue: 1, vehicle: 5, light: 1, mesh: 1 };
/** The only geometry a built-in kind may be made of. 'mesh' is the person's own imported file and the only exception. */
export const GEOMETRY = { pill: 'CapsuleGeometry', box: 'BoxGeometry', pillar: 'CylinderGeometry', cylinder: 'CylinderGeometry', cone: 'ConeGeometry', sphere: 'SphereGeometry', plane: 'PlaneGeometry', gap: 'BoxGeometry', cue: ['SphereGeometry', 'BoxGeometry'], vehicle: 'BoxGeometry', light: 'BoxGeometry' };
export const SEGMENTS = { cylinder: 16, cone: 12, wheel: 16, dot: 12 };
export const FORBIDDEN_PARTS = /hand|arm|leg|head|torso|foot|finger|humanoid|skeleton|rigged|mannequin|limb|neck|shoulder/i;
/** Faces that would lie on the same plane are kept this far apart (metres), so nothing flickers. */
export const SEPARATION = 0.02;

const R = (v) => +v.toFixed(4);
/** Older projects may hold shapes that are no longer allowed: each becomes the plain primitive that marks the same thing. In place. */
export function conformObject(o) {
  const [w, h, d] = Array.isArray(o.size) ? o.size.map(Number) : [1, 1, 1];
  delete o.body; delete o.sides;
  if (o.kind === 'cove') {   // a curved backdrop: one flat wall at its back; the ground is already there
    const back = -d / 2 + 0.05, y = o.rotY || 0, move = (p) => [R(p[0] + Math.sin(y) * back), p[1], R(p[2] + Math.cos(y) * back)];
    o.kind = 'box'; o.size = [w, h, 0.1];
    for (const f of ['posStart', 'posEnd']) if (Array.isArray(o[f])) o[f] = move(o[f]);
    if (Array.isArray(o.keyframes)) for (const k of o.keyframes) if (Array.isArray(k?.pos)) k.pos = move(k.pos);
  }
  if (o.kind === 'cue') {
    if (['ring', 'burst'].includes(o.shape) && Number.isFinite(o.cueStart)) o.cueEnd = R(Math.min(o.cueEnd ?? Infinity, o.cueStart + 0.125));   // they grew and faded; a plain flash lasts 3 frames
    if (o.shape === 'strip') o.shape = 'box';
    else if (o.shape === 'disc') { o.shape = 'box'; o.size = [w, h, w]; }
    else if (o.shape === 'ring') { o.shape = 'box'; o.size = [R(w + d), h, R(w + d)]; }
    else if (o.shape === 'cone') { o.shape = 'box'; o.size = [R(w / 2), h, R(Math.max(0.01, w * 0.04))]; }
    else if (o.shape === 'burst') { const k = R(Math.max(0.01, Math.min(w, h) * 0.4)); o.shape = 'sphere'; o.size = [k, k, k]; }
  }
  return o;
}

/**
 * Keeps flat faces apart. Returns { ground, lift }: how low the endless ground is drawn, and how far a flat surface is raised
 * (object id -> metres). Only drawing moves; the project keeps its numbers.
 */
export function layers(project) {
  const lift = new Map(), solid = (project.objects || []).filter(o => ['box', 'cylinder', 'pillar'].includes(o.kind)), planes = (project.objects || []).filter(o => o.kind === 'plane');
  const at = (o) => o.keyframes?.find(k => k.pos)?.pos || o.posStart || [0, 0, 0], over = (a, b) => [0, 2].every(i => Math.abs(at(a)[i] - at(b)[i]) < (Math.max(a.size[0], a.size[2]) + Math.max(b.size[0], b.size[2])) / 2);
  const tops = solid.map(o => ({ o, y: at(o)[1] + o.size[1] })), near = (y) => Math.abs(y) < SEPARATION - 1e-6;
  for (const o of planes) {
    const y0 = at(o)[1]; let y = y0, hit = true;
    for (let n = 0; hit && n < 50; n++) { hit = tops.find(t => over(o, t.o) && Math.abs(t.y - y) < SEPARATION - 1e-6); if (hit) y = hit.y + SEPARATION; }
    tops.push({ o, y }); if (y !== y0) lift.set(o.id, y - y0);
  }
  return { ground: tops.some(t => near(t.y)) ? Math.min(...tops.filter(t => near(t.y)).map(t => t.y)) - SEPARATION : 0, lift };
}
