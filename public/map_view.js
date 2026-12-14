// FrameZero Studio — what the map from above shows about movement: trails of the camera and the props with even time dots
// (far apart = fast), hands that hold something, the line of action. Shared by the window and the motion picture for Claude.
import { evaluateCameraAt, isHero, len3, sub3 } from './camera_engine.js';
import { evaluateObject, isAnimated } from './object_engine.js';
import { evaluateClocks } from './clocks.js';
import { activeCuts } from './presets.js';
import { lineOfAction } from './shot_check.js';
import { personParts } from './body.js';

export const MAP_COLOURS = { camera: '#3b82f6', cameraSlow: '#7fb0ff', dot: '#dbe7ff', line: '#e0577a', people: '#c96a5b' };

/** Even time steps that stay readable: about one dot per frame for short stretches, less for long ones. */
export const dotStep = (project, span) => Math.max(1 / (project.fps || 24), [1 / 24, 1 / 12, 0.25, 0.5, 1].find(s => span / s <= 60) || 2);

/** Trails for a stretch: { camera: [[{t, pos}]…per shot], objects: [{ o, pts }] } */
export function trailsOf(project, t0, t1, step) {
  const cuts = [0, ...activeCuts(project), project.duration], camera = [], objects = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const a = Math.max(t0, cuts[i]), b = Math.min(t1, cuts[i + 1] - (i < cuts.length - 2 ? 1e-3 : 0)); if (b - a < 1e-4) continue;
    const pts = []; for (let t = a; t < b + 1e-6; t += step) pts.push({ t, pos: evaluateCameraAt(project, t, false).pos });
    pts.push({ t: b, pos: evaluateCameraAt(project, b, false).pos }); camera.push(pts);
  }
  for (const o of project.objects || []) {
    if (o.kind === 'light' || (o.kind === 'cue' && !o.shape) || !(isAnimated(o) || project.actions?.some(a => a.object === o.id))) continue;
    const pts = []; for (let t = t0; t < t1 + 1e-6; t += step) { const s = evaluateObject(o, evaluateClocks(project, t).storyT, project.duration); if (s.visible !== false) pts.push({ t, pos: s.pos }); }
    if (pts.length > 1 && pts.some(p => len3(sub3(p.pos, pts[0].pos)) > 0.02)) objects.push({ o, pts });
  }
  return { camera, objects };
}

/** Bounds [minX, maxX, minZ, maxZ] of the action: where the camera goes, people and props; scenery counts only when nothing else is there. */
export function actionBounds(project, trails) {
  const xs = [], zs = [], add = (p) => { xs.push(p[0]); zs.push(p[2]); };
  for (const run of trails.camera) for (const s of run) add(s.pos);
  const acting = new Set((project.actions || []).map(a => a.object)), main = (o) => o.kind === 'pill' || o.kind === 'cue' || o.highlight || acting.has(o.id) || o.id === project.trackedSubject;
  for (const o of project.objects || []) if (main(o)) add(o.posStart || [0, 0, 0]);
  for (const x of trails.objects) if (main(x.o)) for (const s of x.pts) add(s.pos);
  if (xs.length) {   // other traffic counts only where it comes near: a far car must not shrink the shot to a dot
    const b = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)], r = Math.max(1.5, b[1] - b[0], b[3] - b[2]) * 0.6;
    for (const x of trails.objects) if (!main(x.o)) for (const { pos: p } of x.pts) if (p[0] > b[0] - r && p[0] < b[1] + r && p[2] > b[2] - r && p[2] < b[3] + r) add(p);
  } else for (const x of trails.objects) for (const s of x.pts) add(s.pos);
  if (!xs.length) return null;
  return [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
}

export function drawTrails(ctx, project, toScreen, trails, { t = null, dots = true, scale = 1 } = {}) {
  const loa = lineOfAction(project, t ?? 0);
  if (loa) {   // the 180° line: keep the camera on one side
    const A = toScreen(...loa.a), B = toScreen(...loa.b), dx = B[0] - A[0], dy = B[1] - A[1], l = Math.hypot(dx, dy) || 1, far = 2000;
    ctx.save(); ctx.setLineDash([7, 5]); ctx.strokeStyle = MAP_COLOURS.line + '88'; ctx.lineWidth = scale; ctx.beginPath(); ctx.moveTo(A[0] - dx / l * far, A[1] - dy / l * far); ctx.lineTo(B[0] + dx / l * far, B[1] + dy / l * far); ctx.stroke(); ctx.restore();
  }
  const run = (pts, colour, w) => {
    ctx.strokeStyle = colour; ctx.lineWidth = w * scale; ctx.beginPath(); pts.forEach((p, i) => { const q = toScreen(p.pos[0], p.pos[2]); if (i) ctx.lineTo(...q); else ctx.moveTo(...q); }); ctx.stroke();
    if (!dots) return; let last = null;
    ctx.fillStyle = colour; for (const p of pts) { const q = toScreen(p.pos[0], p.pos[2]); if (last && Math.hypot(q[0] - last[0], q[1] - last[1]) < 3 * scale) continue; last = q; ctx.beginPath(); ctx.arc(q[0], q[1], (w + 0.6) * scale, 0, 7); ctx.fill(); }
  };
  for (const { o, pts } of trails.objects) run(pts, o.color || '#9aa4bb', 1.3);
  for (const pts of trails.camera) run(pts, MAP_COLOURS.camera, 1.6);
}

/** People from above: shoulders, and a nose that shows where they look. */
export function drawPerson(ctx, o, s, toScreen, px) {
  const [x, y] = toScreen(s.pos[0], s.pos[2]), a = s.rot[1] * Math.PI / 180, r = Math.max(5, (o.size?.[0] || 0.45) * px * 0.5);
  ctx.save(); ctx.translate(x, y); ctx.rotate(-a); ctx.fillStyle = o.color || MAP_COLOURS.people; ctx.strokeStyle = '#fff'; ctx.lineWidth = 1;
  const sh = personParts(o).points.shoulder_L, w = Math.max(r, Math.abs(sh[0]) * px);
  ctx.beginPath(); ctx.ellipse(0, 0, w * 1.15, r * 0.7, 0, 0, 7); ctx.fill(); ctx.stroke();
  ctx.beginPath(); ctx.arc(0, r * 0.05, r * 0.55, 0, 7); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.moveTo(-r * 0.28, r * 0.6); ctx.lineTo(r * 0.28, r * 0.6); ctx.lineTo(0, r * 1.25); ctx.fill(); ctx.restore();
}

/** A finished picture of the map for a stretch. */
export function motionMap(canvas, project, t0, t1) {
  const ctx = canvas.getContext('2d'), w = canvas.width, h = canvas.height, step = dotStep(project, t1 - t0), trails = trailsOf(project, t0, t1, step), b = actionBounds(project, trails) || [-2, 2, -2, 2];
  const pad = Math.max(0.6, Math.max(b[1] - b[0], b[3] - b[2]) * 0.22), px = Math.min(w / (b[1] - b[0] + pad * 2), (h - 46) / (b[3] - b[2] + pad * 2)), cx = (b[0] + b[1]) / 2, cz = (b[2] + b[3]) / 2, to = (x, z) => [w / 2 + (x - cx) * px, 34 + (h - 46) / 2 + (z - cz) * px];
  ctx.fillStyle = '#0b0e13'; ctx.fillRect(0, 0, w, h);
  const g = [0.1, 0.25, 0.5, 1, 2, 5, 10].find(v => v * px > 34) || 20; ctx.strokeStyle = '#1b212c'; ctx.lineWidth = 1;
  for (let x = Math.ceil((cx - w / px / 2) / g) * g; x < cx + w / px / 2; x += g) { const q = to(x, 0)[0]; ctx.beginPath(); ctx.moveTo(q, 0); ctx.lineTo(q, h); ctx.stroke(); }
  for (let z = Math.ceil((cz - h / px / 2 - 1) / g) * g; z < cz + h / px / 2 + 1; z += g) { const q = to(0, z)[1]; ctx.beginPath(); ctx.moveTo(0, q); ctx.lineTo(w, q); ctx.stroke(); }
  const at = (o, t) => evaluateObject(o, evaluateClocks(project, t).storyT, project.duration);
  for (const o of project.objects || []) {
    const s = at(o, t1), q = to(s.pos[0], s.pos[2]), bw = Math.max(4, (o.size?.[0] || 0.3) * px), bd = Math.max(4, (o.size?.[2] || 0.3) * px);
    if (o.kind === 'light') continue;
    if (o.kind === 'pill') { drawPerson(ctx, o, s, to, px); }
    else { ctx.save(); ctx.translate(...q); ctx.rotate(-s.rot[1] * Math.PI / 180); ctx.fillStyle = isHero(o) || o.kind === 'cylinder' || o.kind === 'cue' ? (o.color || '#e59a3c') : 'rgba(130,140,160,.22)'; ctx.strokeStyle = 'rgba(200,210,230,.55)'; ctx.fillRect(-bw / 2, -bd / 2, bw, bd); ctx.strokeRect(-bw / 2, -bd / 2, bw, bd); ctx.restore(); }
  }
  drawTrails(ctx, project, to, trails, { t: t0, scale: 1.3 });
  for (const [t, c, l] of [[t0, '#58c98b', 'start'], [t1, '#ff5d5d', 'end']]) {
    const s = evaluateCameraAt(project, t, false), [x, y] = to(s.pos[0], s.pos[2]), a = Math.atan2(s.aim[2] - s.pos[2], s.aim[0] - s.pos[0]), f = s.fovH / 2 * Math.PI / 180, L = 70;
    ctx.fillStyle = c + '2e'; ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + Math.cos(a - f) * L, y + Math.sin(a - f) * L); ctx.lineTo(x + Math.cos(a + f) * L, y + Math.sin(a + f) * L); ctx.fill();
    ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x, y, 6, 0, 7); ctx.fill(); ctx.font = 'bold 14px Segoe UI, sans-serif'; ctx.fillText(l, x + 9, y - 8);
  }
  ctx.fillStyle = 'rgba(11,14,19,.88)'; ctx.fillRect(0, 0, w, 30); ctx.font = '13px Segoe UI, sans-serif'; ctx.fillStyle = '#cfd6e4';
  ctx.fillText(`From above, ${t0.toFixed(2)}–${t1.toFixed(2)}s. Blue: camera. Other trails: props. A dot every ${Math.round(step * 1000)} ms. Squares ${g < 1 ? `${g * 100} cm` : `${g} m`}`, 10, 20);
}
