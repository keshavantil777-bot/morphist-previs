// Morphist Previs — Zero-Drift Prompt Compiler
// Reads exact evaluated camera telemetry & objects to compile copy-paste prompts for:
//   1. AI Image Composition (Nano Banana / Seedream / Flux / Midjourney)
//   2. HappyWan 4.0 / HappyWan Prime (up to 45s)
//   3. Seedance 2.5 (up to 30s)

import { SENSORS, RIGS, BASIC_PALETTE } from './presets.js';
import { evaluateCameraAt, evaluateObjectPos, len3, sub3, rigAt, trackedIdAt, cameraUpAt, isHero, movesOf } from './camera_engine.js';
import { describeActions, solvedActions, handRef, MOTIONS } from './actions.js';
import { evaluateObject, hasObjectKeys, hasChannel, cueWindow, inExports, objectPoint, playbackAtStory } from './object_engine.js';

/** m:ss or m:ss.s — one consistent timestamp style for every beat (video models key off it). */
export function fmtTC(t) {
  t = Math.round(t * 10) / 10;
  const m = Math.floor(t / 60), sec = t - m * 60;
  const whole = Math.abs(sec - Math.round(sec)) < 0.05;
  return `${m}:${whole ? String(Math.round(sec)).padStart(2, '0') : sec.toFixed(1).padStart(4, '0')}`;
}

/**
 * Projects every hero pill through the real lens at time t and names the framing like a script supervisor:
 * shot size from the fraction of frame height the subject fills, placement from its screen position.
 * Returns [{ name, size, place, frac }] for subjects in frame, largest first.
 */
export function describeFraming(project, t) {
  const st = evaluateCameraAt(project, t, false);
  const f = sub3(st.aim, st.pos); const fl = Math.hypot(...f) || 1; const fw = f.map(v => v / fl);
  const top = cameraUpAt(project, t, st);   // matters when looking straight down
  let r = [fw[1] * top[2] - fw[2] * top[1], fw[2] * top[0] - fw[0] * top[2], fw[0] * top[1] - fw[1] * top[0]]; const rl = Math.hypot(...r) || 1; r = r.map(v => v / rl);
  const u = [r[1] * fw[2] - r[2] * fw[1], r[2] * fw[0] - r[0] * fw[2], r[0] * fw[1] - r[1] * fw[0]];
  const tanV = Math.tan((st.fovV * Math.PI / 180) / 2), tanH = Math.tan((st.fovH * Math.PI / 180) / 2);
  const out = [];
  for (const o of (project.objects || []).filter(isHero)) {
    const s = hasObjectKeys(o) ? evaluateObject(o, st.clocks.storyT, project.duration) : null;
    if (s && !s.visible) continue;
    const h = (o.size?.[1] || 1.8) * (s?.scale || 1);
    const c = objectPoint(o, st.clocks.storyT, project.duration, 0.5);
    const d = sub3(c, st.pos);
    const z = d[0] * fw[0] + d[1] * fw[1] + d[2] * fw[2];
    if (z < (project.sceneScale === 'tabletop' ? 0.02 : 0.2)) continue;
    const x = (d[0] * r[0] + d[1] * r[1] + d[2] * r[2]) / (z * tanH);
    const y = (d[0] * u[0] + d[1] * u[1] + d[2] * u[2]) / (z * tanV);
    const isPill = o.kind === 'pill', wide = isPill ? 0 : Math.max(o.size?.[0] || 0, o.size?.[2] || 0) * (s?.scale || 1);
    const frac = Math.max(h / (2 * z * tanV), wide / (2 * z * tanH));   // a product is as big in frame as its longest side
    if (Math.abs(x) > 1.15 || Math.abs(y) > 1.6) continue;
    const size = !isPill ? (frac > 1.3 ? 'macro detail' : frac > 0.8 ? 'tight close-up' : frac > 0.45 ? 'close product shot' : frac > 0.2 ? 'product shot' : 'wide product shot')
      : frac > 2.6 ? 'extreme close-up' : frac > 1.6 ? 'close-up' : frac > 1.15 ? 'medium close-up'
      : frac > 0.8 ? 'medium shot' : frac > 0.55 ? 'medium-full shot' : frac > 0.3 ? 'full shot' : frac > 0.12 ? 'wide shot' : 'extreme wide shot';
    const place = x < -0.45 ? 'left third' : x > 0.45 ? 'right third' : Math.abs(x) < 0.15 ? 'dead center' : x < 0 ? 'left of center' : 'right of center';
    out.push({ id: o.id, x: +x.toFixed(3), name: o.name || o.id, size, place, frac: +frac.toFixed(2) });
  }
  return out.sort((a, b) => b.frac - a.frac);
}

function framingText(project, t) {
  const fr = describeFraming(project, t);
  if (!fr.length) return 'no hero subject in frame (environment / establishing frame)';
  return fr.slice(0, 3).map((f, i) => i === 0 ? `${f.size} of ${f.name}, ${f.place}` : `${f.name} ${f.place} (${f.size})`).join('; ');
}

/**
 * Measures what the camera actually does across [t0, t1] relative to the subject it is filming and
 * returns precise cinematography verbs, strongest first ("orbits 170° clockwise around Hero Runner,
 * craning up 1.4 m, zooming 24→35mm").
 */
export function describeCameraMove(project, t0, t1) {
  const N = 24, samples = [];
  // Free aim: the aim point is NOT a subject (a whip pan would read as an orbit). Only use a pill that is
  // the main framed subject at both ends of the shot; otherwise describe the move in camera terms.
  let freeSubj = null;
  if (!trackedIdAt(project, (t0 + t1) / 2)) {
    const fa = describeFraming(project, t0 + 0.05), fb = describeFraming(project, t1 - 0.05);
    const hit = fb.find(f => Math.abs(f.x) < 0.45 && fa.some(g => g.id === f.id && Math.abs(g.x) < 0.45));
    freeSubj = hit ? (project.objects || []).find(o => o.id === hit.id) : null;
  }
  // a move that runs round somebody is about that person, whatever the lens points at
  const around = movesOf(project).find(m => typeof m.key.move?.pivot === 'string' && Math.min(t1, m.end.t) - Math.max(t0, m.key.t) > (t1 - t0) * 0.45)?.key.move.pivot, pivotSubj = around ? (project.objects || []).find(o => o.id === around) : null;
  const aim0 = evaluateCameraAt(project, t0 + 0.02, false).aim;
  for (let i = 0; i <= N; i++) {
    const t = t0 + 0.02 + (t1 - t0 - 0.04) * (i / N);
    const st = evaluateCameraAt(project, t, false);
    const tid = trackedIdAt(project, t);
    const subj = pivotSubj || (project.objects || []).find(o => o.id === tid) || freeSubj;
    const sp = subj ? evaluateObjectPos(subj, st.clocks.storyT, project.duration) : aim0;
    samples.push({ st, sp, subj });
  }
  const a = samples[0], b = samples[N], k = project.sceneScale === 'tabletop' ? 0.15 : 1;   // small sets move by centimetres
  const fwd = (st) => { const d = sub3(st.aim, st.pos); const l = Math.hypot(d[0], d[1], d[2]) || 1; return d.map(v => v / l); };
  const yaw = (st) => Math.atan2(fwd(st)[0], -fwd(st)[2]) * 180 / Math.PI;
  const pitch = (st) => Math.asin(Math.max(-1, Math.min(1, fwd(st)[1]))) * 180 / Math.PI;
  const wrap = (d) => ((d + 540) % 360) - 180;
  // orbit: signed angle swept by the camera around the subject (top view)
  let orbit = 0, pan = 0;
  for (let i = 1; i <= N; i++) {
    const p = samples[i - 1], q = samples[i];
    const a0 = Math.atan2(p.st.pos[0] - p.sp[0], p.st.pos[2] - p.sp[2]), a1 = Math.atan2(q.st.pos[0] - q.sp[0], q.st.pos[2] - q.sp[2]);
    orbit += wrap((a1 - a0) * 180 / Math.PI);
    pan += wrap(yaw(q.st) - yaw(p.st));
  }
  const dist = (s) => Math.hypot(s.st.pos[0] - s.sp[0], s.st.pos[2] - s.sp[2]);
  const dDist = dist(b) - dist(a);
  const dY = (b.st.pos[1] - b.sp[1]) - (a.st.pos[1] - a.sp[1]);
  let travel = 0, roll = 0, peakPan = 0;   // path length, not start-to-end distance
  for (let i = 1; i <= N; i++) {
    const p = samples[i - 1].st, q = samples[i].st;
    travel += len3(sub3(q.pos, p.pos));
    roll += (q.roll || 0) - (p.roll || 0);
    peakPan = Math.max(peakPan, Math.abs(wrap(yaw(q) - yaw(p))) / ((t1 - t0 - 0.04) / N));
  }
  const hasSubj = !!a.subj;
  const right = (() => { const f = fwd(a.st); const r = [-f[2], 0, f[0]]; const l = Math.hypot(r[0], r[2]) || 1; return [r[0] / l, 0, r[2] / l]; })();
  // truck / crane are measured RELATIVE to the subject (a camera running beside a runner is not "trucking")
  const relVec = sub3(sub3(b.st.pos, b.sp), sub3(a.st.pos, a.sp));
  const lateral = relVec[0] * right[0] + relVec[2] * right[2];
  const subjTravel = len3(sub3(b.sp, a.sp));
  const tilt = pitch(b.st) - pitch(a.st);
  const name = a.subj?.name || 'the subject';
  const orbits = hasSubj && Math.abs(orbit) > 35;
  const parts = [];
  if (subjTravel > 1.0 * k && travel > 0.8 * k && !orbits) parts.push([subjTravel * 0.5 / k, `travels ${metres(travel)} with ${name}`]);
  if (orbits) parts.push([100, `orbits ${Math.round(Math.abs(orbit))}° ${orbit > 0 ? 'counter-clockwise' : 'clockwise'} around ${name}`]);
  if (Math.abs(dDist) > 0.6 * k) parts.push([Math.abs(dDist) / k, dDist < 0 ? `dollies in ${metres(Math.abs(dDist))}${hasSubj ? ` toward ${name}` : ''}` : `dollies out ${metres(dDist)}${hasSubj ? ` from ${name}` : ''}`]);
  if (Math.abs(dY) > 0.5 * k) parts.push([Math.abs(dY) * 1.2 / k, dY > 0 ? `cranes up ${metres(dY)}` : `cranes down ${metres(Math.abs(dY))}`]);
  if (!orbits && Math.abs(lateral) > 0.8 * k) parts.push([Math.abs(lateral) * 0.8 / k, `trucks ${lateral > 0 ? 'right' : 'left'} ${metres(Math.abs(lateral))}`]);
  if (!orbits && Math.abs(pan) > 12) parts.push([peakPan > 90 ? 100 : Math.abs(pan) / 20, `${peakPan > 90 ? 'whip-pans' : 'pans'} ${pan > 0 ? 'right' : 'left'} ${Math.round(Math.abs(pan))}°`]);
  if (Math.abs(tilt) > 8) parts.push([Math.abs(tilt) / 20, `tilts ${tilt > 0 ? 'up' : 'down'} ${Math.round(Math.abs(tilt))}°`]);
  if (Math.abs(roll) > 90) parts.push([100, `${Math.abs(roll) >= 300 ? 'full barrel roll' : `rolls ${Math.round(Math.abs(roll))}°`}`]);
  else if (Math.abs(roll) > 6) parts.push([Math.abs(roll) / 30, `Dutch-rolls ${Math.round(roll)}°`]);
  const dl = b.st.lens - a.st.lens;
  if (Math.abs(dl) > 4) parts.push([Math.abs(dl) / 15, `${dl > 0 ? 'zooms in' : 'zooms out'} ${Math.round(a.st.lens)}→${Math.round(b.st.lens)}mm${!orbits && travel > 0.5 && Math.sign(dDist) === Math.sign(dl) ? ' (dolly-zoom / vertigo)' : ''}`]);
  if (!parts.length) parts.push([0, travel < 0.08 * k ? (subjTravel > 0.5 * k ? `static, locked-off as ${name} moves through frame` : 'static, locked-off') : 'subtle drift, near-static']);
  parts.sort((x, y) => y[0] - x[0]);       // signature moves (orbit / whip / barrel roll) always survive the cut
  const spd = travel / Math.max(0.1, t1 - t0);
  const pace = spd > 4 * k ? ' — fast, energetic' : spd < 0.4 * k && travel > 0.08 * k ? ' — slow, deliberate' : '';
  return parts.slice(0, 4).map(p => p[1]).join(', ') + pace;
}

const metres = (v) => (v < 0.995 && v < 0.6 ? `${Math.round(v * 100)}cm` : `${v.toFixed(1)}m`);

// ---------------------------------------------------------------------------
// What keyframed objects and effects do, in words a video model understands
// ---------------------------------------------------------------------------
/** [{ t0, t1, text }] in playback seconds, one entry per stretch of movement. */
export function describeObjectMotion(project, o) {
  if (!hasObjectKeys(o) || !inExports(o)) return [];
  const first = solvedActions(project).find(a => a.object === o.id && MOTIONS.includes(a.action));   // from here on the action says it
  if (first) {
    const by = first.action === 'catch' ? handRef(project, first.by) : null, start = o.keyframes.find(k => k.pos)?.t ?? 0;
    return first.t0 - start > 0.08 ? [{ t0: playbackAtStory(project, start), t1: playbackAtStory(project, first.t0), text: `${o.name || o.id} ${by ? `flies in towards ${by.person.name}'s ${by.side === 'L' ? 'left' : 'right'} hand` : 'moves into position'}` }] : [];
  }
  const out = [], ks = o.keyframes, at = (t) => evaluateObject(o, t, project.duration), n = o.name || o.id;
  for (let i = 0; i < ks.length - 1; i++) {
    const a = at(ks[i].t), b = at(ks[i + 1].t - 1e-4), c = at(ks[i + 1].t), mode = ks[i].easing || 'ease';
    const t0 = playbackAtStory(project, ks[i].t), t1 = playbackAtStory(project, ks[i + 1].t), secs = Math.max(0.05, t1 - t0);
    if (a.visible !== c.visible) out.push({ t0: t1, t1, text: `${n} ${c.visible ? 'appears' : 'disappears'}` });
    if (!a.visible || o.kind === 'cue' || mode === 'hold') continue;
    const dy = b.pos[1] - a.pos[1], flat = Math.hypot(b.pos[0] - a.pos[0], b.pos[2] - a.pos[2]), v = Math.hypot(dy, flat) / secs, hit = mode === 'slam' || mode === 'robo_snap';
    const turn = b.rot.map((r, j) => r - a.rot[j]), bits = [];
    if (dy < -0.01 && mode === 'bounce') bits.push(`drops ${metres(-dy)} and bounces to rest`);
    else if (dy < -0.01) bits.push(`${hit || v > 0.9 ? 'slams down' : v < 0.1 ? 'sinks slowly' : 'lowers'} ${metres(-dy)}`);
    else if (dy > 0.01) bits.push(`${v > 1.2 || hit ? 'shoots up' : v < 0.1 ? 'floats, drifting up' : 'lifts up'} ${metres(dy)}`);
    if (flat > 0.01) bits.push(`${v > 1.2 ? 'shoots' : 'slides'} ${metres(flat)} sideways`);
    const yaw = Math.abs(turn[1]), tip = Math.max(Math.abs(turn[0]), Math.abs(turn[2]));
    if (!bits.length && (yaw > 3 || tip > 3)) bits.push('stays in place');
    if (yaw > 3) bits.push(`rotating ${Math.round(yaw)}°${yaw / secs < 25 ? ' slowly' : ''}`);
    if (tip > 3) bits.push(`tilting ${Math.round(tip)}°`);
    if (Math.abs(b.scale - a.scale) > 0.02) bits.push(`${b.scale > a.scale ? 'growing' : 'shrinking'} to ${(b.scale / a.scale).toFixed(1)}× size`);
    if (bits.length) out.push({ t0, t1, text: `${n} ${bits.join(', ')} in ${secs.toFixed(1)}s${hit && dy < -0.01 ? ', stopping dead on impact' : ''}` });
  }
  return out;
}

/** What people do with props: [{ t0, t1, text }] in playback seconds. */
const actionLines = (project) => describeActions(project).map(a => ({ ...a, t0: playbackAtStory(project, a.t0), t1: Math.min(project.duration, playbackAtStory(project, a.t1)) }));
const MOVE_FEEL = { robo_snap: 'a robotic snap: instant acceleration, then a hard, precise stop and a still hold', hit_and_settle: 'a robotic hit: a hard burst, a hard stop that swings a touch past the mark and settles back, then a still hold', whip: 'a whip: a very short violent burst and an instant stop', slow_fast_stop: 'creeps, then accelerates hard and stops dead', trapezoid: 'quick start, steady speed, quick stop', s_curve: 'soft start, steady speed, soft landing', smooth: 'soft start and soft landing, no pause on the way', linear: 'one constant speed', ease_in: 'slow start, getting faster', ease_out: 'fast start, slowing into the last frame' };
/** "one uninterrupted move …" for the camera gestures inside a shot. */
function gestureText(project, t0, t1) {
  const l = movesOf(project).filter(m => m.key.t >= t0 - 0.02 && m.end.t <= t1 + 0.05); if (!l.length) return '';
  return l.map(m => `${l.length > 1 || m.end.t < t1 - 0.1 || m.key.t > t0 + 0.1 ? `[${fmtTC(m.key.t)}–${fmtTC(m.end.t)}] ` : ''}one uninterrupted move, ${MOVE_FEEL[m.compiled.profile.type] || 'one flowing speed change'}`).join('; ');
}

/** Playback [from, to] of an effect, from its window or its visible keys. */
function cueTimes(project, c) {
  if (c.cueStart === undefined && c.cueEnd === undefined && hasChannel(c, 'visible')) {
    const on = c.keyframes.find(k => k.visible === true), off = on && c.keyframes.find(k => k.visible === false && k.t > on.t);
    return [on ? playbackAtStory(project, on.t) : 0, off ? playbackAtStory(project, off.t) : project.duration];
  }
  return cueWindow(c, project.duration);
}
const CUE_TEXT = {
  box: (c) => `The flat glowing slab "${c.name}" marks where and when a real ${c.name} happens, with natural light spill; never a solid panel`,
  sphere: (c) => `The glowing sphere "${c.name}" marks where and when a real ${c.name} happens, lighting nearby surfaces; never a floating orb`,
};

function colourWord(hex) {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || '');
  if (!m) return String(hex || 'white');
  const [r, g, b] = m.slice(1).map(x => parseInt(x, 16) / 255), hi = Math.max(r, g, b), lo = Math.min(r, g, b), d = hi - lo;
  if (d < 0.22) return hi < 0.35 ? 'dim' : Math.abs(r - b) < 0.03 ? 'neutral white' : r > b ? 'warm white' : 'cool white';
  const h = ((hi === r ? (g - b) / d : hi === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60 + 360) % 360;
  return [[15, 'red'], [42, 'orange'], [68, 'yellow'], [165, 'green'], [200, 'cyan'], [255, 'blue'], [290, 'violet'], [340, 'magenta'], [361, 'red']].find(x => h < x[0])[1];
}
/** "orange strip light from behind left, low" for every light object, as seen from the first frame. */
function lightingLine(project) {
  const lights = (project.objects || []).filter(o => o.kind === 'light');
  if (!lights.length) return null;
  const st = evaluateCameraAt(project, 0, false), hero = (project.objects || []).find(o => o.id === project.trackedSubject) || (project.objects || []).find(isHero);
  const c = hero ? objectPoint(hero, 0, project.duration, 0.5) : st.aim, f = sub3(c, st.pos), l = Math.hypot(f[0], f[2]) || 1, fx = f[0] / l, fz = f[2] / l;
  const role = { key: 'key light', rim: 'rim light', strip: 'strip light', fill: 'soft fill light' };
  return `Lighting: ${lights.map(o => {
    const d = sub3(objectPoint(o, 0, project.duration, 0.5), c), ahead = d[0] * fx + d[2] * fz, side = -d[0] * fz + d[2] * fx, flat = Math.hypot(ahead, side) || 1e-6;
    const where = [ahead > flat * 0.4 ? 'behind the subject' : ahead < -flat * 0.4 ? 'the camera side' : '', side > flat * 0.4 ? 'right' : side < -flat * 0.4 ? 'left' : ''].filter(Boolean).join(', ');
    const steep = Math.atan2(d[1], flat) * 180 / Math.PI;
    return `${colourWord(o.color)} ${role[o.light] || 'light'} from ${where || 'above'}${steep > 25 ? ', high' : steep < -15 ? ', low' : ''}`;
  }).join('; ')}. The fixtures themselves are never visible in frame.`;
}

/**
 * A take that wanders and comes back (a loop, a long product move) has no single description: start and end look alike.
 * Returns "[0:00–0:01.5] …; [0:01.5–…] …", split at the markers, or at the camera keys when there are none.
 */
function cameraPath(project, t0, t1) {
  if (!project.loop && project.sceneScale !== 'tabletop') return null;
  const inside = (t) => t > t0 + 0.25 && t < t1 - 0.25;
  let at = (project.markers || []).map(m => m.t).filter(inside);
  if (!at.length) at = project.keyframes.map(k => k.t).filter(inside);
  at = at.sort((a, b) => a - b).filter((t, i, l) => !i || t - l[i - 1] > 0.25);
  while (at.length > 9) at = at.filter((_, i) => i % 2);
  if (!at.length) return null;
  const ts = [t0, ...at, t1];
  return ts.slice(1).map((b, i) => `[${fmtTC(ts[i])}–${fmtTC(b)}] ${describeCameraMove(project, ts[i], b)}`).join('; ');
}

function viewAngle(project, st) {
  if (project.sceneScale !== 'tabletop') return classifyHeight(st.pos[1]);
  return st.pitchDeg < -70 ? 'straight overhead, top-down' : st.pitchDeg < -25 ? 'high-angle' : st.pitchDeg < -6 ? 'slightly above product level' : st.pitchDeg <= 6 ? 'product-level' : 'low-angle';
}

function classifyHeight(y) {
  if (y < 0.55) return "worm's-eye / floor-level";
  if (y < 1.15) return 'low-angle';
  if (y <= 1.85) return 'eye-level';
  if (y <= 3.80) return 'high-angle';
  return "aerial / bird's-eye";
}

function classifyLens(mm) {
  if (mm < 20) return 'ultra-wide';
  if (mm < 32) return 'wide';
  if (mm < 55) return 'standard';
  if (mm < 85) return 'portrait medium-telephoto';
  return 'compressed telephoto';
}

function describeLook(look) {
  if (look === 'hybrid') return 'a hybrid depth-mask composition (black-and-white depth map environment where near is white and far is black, with solid basic-colored placeholder pills marking the hero subjects, including optical depth of field and shutter motion blur)';
  if (look === 'depth')  return 'a pure black-and-white depth-mask previs (near is white, far is black)';
  if (look === 'sketch') return 'a minimal architectural ink-line sketch composition with basic-colored hero placeholders';
  return 'a clean untextured greybox 3D blockout with colored hero placeholders';
}

const MODEL_MAX_SECONDS = { happywan: 45, seedance: 30 };

function colorLabel(hex) {
  const hit = BASIC_PALETTE.find(c => c.hex.toLowerCase() === String(hex || '').toLowerCase());
  return hit ? `${hit.name.toLowerCase()} (${hit.hex})` : String(hex);
}

export function compilePrompt(project, currentT, mode = 'image', profile = null) {
  const sensor = SENSORS[project.sensor || 'full_frame'] || SENSORS.full_frame;
  const rig = RIGS[project.rig || 'gimbal'] || RIGS.gimbal;
  const negLock = profile?.promptRules?.negativeLock ||
    'No CGI, no 3D render, no depth map, no wireframe, no sketch, no cartoon, no plastic skin, no video game.';

  const shown = (project.objects || []).filter(inExports);   // planning helpers (renderIn: previz) and light markers are not in the video
  const pills = shown.filter(o => o.kind === 'pill');
  const products = shown.filter(o => o.kind !== 'pill' && isHero(o));
  const props = shown.filter(o => o.kind !== 'pill' && o.kind !== 'cue' && !products.includes(o));
  const cues  = shown.filter(o => o.kind === 'cue');
  const lighting = lightingLine(project);

  const mappingLines = [];
  pills.forEach((p, idx) => {
    mappingLines.push(`- The ${colorLabel(p.color)} basic-colored capsule ("${p.name}"${p.facingDot !== false ? ', white dot = face/front direction' : ''}) is @Image${idx + 1} — one complete, real subject. No capsule/pill ever appears in the final output.`);
  });
  products.forEach((p, i) => mappingLines.push(`- The ${colorLabel(p.color)} ${p.kind === 'mesh' ? 'stand-in model' : p.kind} "${p.name}" is @Image${pills.length + i + 1} — the one real product, with its true shape, materials and logo. No plain ${p.kind === 'mesh' ? 'untextured' : 'block'} shape ever appears in the final output.`));
  const byColor = new Map();
  [...pills, ...products].forEach(p => { const c = String(p.color || '').toLowerCase(); byColor.set(c, [...(byColor.get(c) || []), p.name]); });
  for (const [c, names] of byColor) if (names.length > 1) mappingLines.push(`!! WARNING: ${names.join(' and ')} share the same color (${c}) — give each subject its own color in Morphist Previs, or the model cannot tell them apart.`);
  const hasCones = props.some(p => p.kind === 'cone');
  const hasPillars = props.some(p => p.kind === 'pillar');
  const hasVehicles = props.some(p => p.kind === 'vehicle');
  if (hasCones)    mappingLines.push('- All pointed cone shapes in the background are real pine trees (never rocks, spikes, or crystals).');
  if (hasPillars)  mappingLines.push('- Upright vertical pillars/posts are real architectural bollards/lamp posts (never people).');
  if (hasVehicles) mappingLines.push('- Boxy vehicle shapes are realistic parked/moving cars with natural reflections.');
  const names = (k) => [...new Set(props.filter(p => k.includes(p.kind)).map(p => `"${p.name}"`))].slice(0, 10).join(', ');
  if (names(['box'])) mappingLines.push(`- Plain grey boxes and slabs (${names(['box'])}) are real architecture, furniture and surfaces with true materials and detail, never bare blocks.`);
  if (names(['cylinder', 'sphere'])) mappingLines.push(`- The plain round shapes (${names(['cylinder', 'sphere'])}) are real solid objects / display plinths with clean natural surfaces.`);
  if (names(['plane'])) mappingLines.push(`- The flat surface (${names(['plane'])}) is real ground, floor or road with natural texture.`);
  props.filter(p => p.kind === 'gap').forEach(p => mappingLines.push(`- The pure black gap "${p.name}" (about ${p.size.map(v => +v.toFixed(1)).join(' × ')} m) is where real ${p.name.toLowerCase()} goes. Keep it strictly inside that volume; no black box ever appears.`));
  mappingLines.push('- PRIMITIVE BLEED BAN: no capsule, pill, white dot, box, cylinder, cone or black volume from the reference may be visible in the result; they only mark position, size and timing.');
  cues.forEach(c => {
    if (CUE_TEXT[c.shape]) { const [a, b] = cueTimes(project, c); mappingLines.push(`- ${CUE_TEXT[c.shape](c)} (${+a.toFixed(2)}s–${+b.toFixed(2)}s).`); return; }
    mappingLines.push(`- Brief glowing sphere "${c.name}" (${c.cueStart ?? 0}s–${c.cueEnd ?? 0.3}s) is a practical light flash / transition pulse illuminating nearby surfaces — never a floating orb.`);
  });

  // --- MODE 1: HIGH-RES STILL IMAGE COMP ---
  if (mode === 'image') {
    const st = evaluateCameraAt(project, currentT, false);
    const note = (project.notes || []).find(n => currentT >= n.t0 && currentT <= n.t1)?.text || 'Photorealistic cinematic film still.', doing = actionLines(project).filter(a => currentT >= a.t0 - 0.05 && currentT <= a.t1 + 0.05).map(a => `${a.text}.`);
    return [
      `[IMAGE REFERENCE LOCK]`,
      `Use the attached reference frame as ${describeLook(project.look)}. Lock the exact camera framing, horizon, lens perspective, depth-of-field blur falloff, and subject scale/placement 1:1. Do NOT inherit the black-and-white depth look, flat shading, or capsule shapes.`,
      ``,
      `[CAMERA & OPTICS — MEASURED FROM FRAMEZERO]`,
      `- Aspect Ratio: ${project.aspect} | Sensor: ${sensor.name}`,
      `- Lens: ${Math.round(st.lens)}mm ${classifyLens(st.lens)} (${st.fovH.toFixed(0)}° H-FOV × ${st.fovV.toFixed(0)}° V-FOV)`,
      `- Aperture & Focus: f/${st.aperture.toFixed(1)}, focused at ${st.focusDist.toFixed(2)}m (${project.dofEnabled ? 'matching exact shallow bokeh falloff in reference' : 'deep focus'})`,
      `- Shutter / Motion Blur: ${project.shutterAngle}° shutter angle`,
      `- Framing: ${framingText(project, currentT)}`,
      `- Camera Angle: ${viewAngle(project, st)} (height ${st.pos[1].toFixed(2)}m, pitch ${st.pitchDeg >= 0 ? '+' : ''}${st.pitchDeg.toFixed(0)}°${Math.abs(st.roll) > 1 ? `, Dutch roll ${st.roll.toFixed(0)}°` : ''})`,
      ``,
      `[SUBJECT & GEOMETRY MAPPING]`,
      ...(mappingLines.length ? mappingLines : ['- Replace every grey depth-mask shape with realistic architectural surfaces and natural materials.']),
      ``,
      `[SCENE DIRECTION & LIGHTING]`,
      note,
      ...doing,
      ...(lighting ? [lighting] : []),
      `Natural cinematic lighting, rich micro-textures, authentic film grain, realistic skin pores and fabric physics.`,
      ``,
      `[NEGATIVE LOCK]`,
      negLock,
    ].join('\n');
  }

  // --- MODE 2 & 3: VIDEO (HappyWan 4.0 / Seedance 2.5) ---
  const isHW = mode === 'happywan';
  const fps = project.fps || 24;
  const maxS = MODEL_MAX_SECONDS[isHW ? 'happywan' : 'seedance'];
  const cuts = [0, ...(project.cuts || []).filter(c => c > 0.05 && c < project.duration - 0.05).sort((a, b) => a - b), project.duration];
  const beatLines = [];

  for (let i = 0; i < cuts.length - 1; i++) {
    const t0 = cuts[i], t1 = cuts[i + 1];
    const st0 = evaluateCameraAt(project, t0 + 0.02, false);
    const st1 = evaluateCameraAt(project, t1 - 0.02, false);
    const path = cameraPath(project, t0, t1), moveTxt = path ? `one continuous move in stages: ${path}` : describeCameraMove(project, t0, t1);
    const shotRig = rigAt(project, (t0 + t1) / 2);
    const shotShake = shotRig.shake?.enabled ? ` + handheld shake ${Math.round((shotRig.shake.intensity || 0) * 100)}%` : '';
    const trackId = trackedIdAt(project, (t0 + t1) / 2);
    const trackName = (project.objects || []).find(o => o.id === trackId)?.name;

    const warps = (project.timeWarps || []).filter(w => w.t0 < t1 && w.t1 > t0);
    const slow = (project.slowMoIntent || []).filter(w => w.t0 < t1 && w.t1 > t0);
    const inShot = (m) => m.t0 < t1 - 1e-3 && (m.t1 > t0 + 1e-3 || m.t0 >= t0);
    const motion = (project.objects || []).flatMap(o => describeObjectMotion(project, o)).filter(inShot).sort((x, y) => x.t0 - y.t0);
    const acts = actionLines(project).filter(inShot), feel = gestureText(project, t0, t1);
    const effects = cues.filter(c => c.shape).map(c => { const [x, y] = cueTimes(project, c); return { t0: x, t1: y, text: `${c.name} (${c.shape})` }; }).filter(e => e.t1 - e.t0 < project.duration - 0.1 && inShot(e));
    const warpTxt = warps.map(w => ` | SPEED RAMP [${fmtTC(Math.max(t0, w.t0))}–${fmtTC(Math.min(t1, w.t1))}]: ${w.name} (subjects ${w.storyScale}x, camera ${w.camScale}x)`).join('');
    const marks = (project.markers || []).filter(m => m.t >= t0 - 1e-3 && m.t < t1 - 1e-3);
    const rack = Math.abs(st1.focusDist - st0.focusDist) > 0.35;
    const focusTxt = `focus ${st0.focusDist.toFixed(2)}m${rack ? `→${st1.focusDist.toFixed(2)}m (${project.autoFocus !== false ? 'follow focus on subject' : 'rack focus'})` : ''}`;
    const apTxt = `f/${st0.aperture.toFixed(1)}${Math.abs(st1.aperture - st0.aperture) > 0.25 ? `→f/${st1.aperture.toFixed(1)}` : ''}`;
    // every beat inside the shot, timed when there is more than one (dialogue often lives in the later ones)
    const beats = (project.notes || []).filter(n => n.text && Math.min(n.t1, t1) - Math.max(n.t0, t0) > 0.1).sort((x, y) => x.t0 - y.t0);
    const said = acts.length ? acts.map(a => `[${fmtTC(Math.max(t0, a.t0))}${a.t1 > a.t0 + 0.05 ? `–${fmtTC(Math.min(t1, a.t1))}` : ''}] ${a.text}.`).join(' ') : '';
    const note = beats.length > 1 ? beats.map(n => `[${fmtTC(Math.max(n.t0, t0))}–${fmtTC(Math.min(n.t1, t1))}] ${n.text}`).join(' ')
      : beats[0]?.text || said && ' ' || 'Action continues seamlessly following the placeholder trajectory.';

    beatLines.push(
      `[${fmtTC(t0)}–${fmtTC(t1)}] Shot ${i + 1} (${(t1 - t0).toFixed(1)}s) — CAMERA: ${moveTxt}${feel ? ` — ${feel}` : ''}. Rig: ${RIGS[shotRig.rigId]?.name || shotRig.rigId}${shotShake}${trackName ? `, framing locked on ${trackName}` : ''}.\n  OPTICS: ` +
      `${Math.round(st0.lens)}mm${Math.abs(st1.lens - st0.lens) > 2 ? `→${Math.round(st1.lens)}mm` : ''} ${classifyLens(st0.lens)} ` +
      `(${st0.fovH.toFixed(0)}° H-FOV), ${apTxt}, ${focusTxt}, ${viewAngle(project, st0)} (camera height ${st0.pos[1].toFixed(2)}m, pitch ${st0.pitchDeg.toFixed(0)}°` +
      `${Math.abs(st0.roll) > 1.5 ? `, roll ${st0.roll.toFixed(0)}°` : ''}), ~${st0.distToAim.toFixed(1)}m from subject${warpTxt}.\n` +
      `  FRAMING: opens on ${framingText(project, t0 + 0.05)}${(() => { const a = framingText(project, t0 + 0.05), b = framingText(project, t1 - 0.05); return a !== b ? ` → ends on ${b}` : ''; })()}.\n` +
      `  ACTION: ${[note.trim(), said].filter(Boolean).join(' ')}` +
      (motion.length ? `\n  OBJECT MOTION: ${motion.map(m => `[${fmtTC(m.t0)}${m.t1 > m.t0 + 0.05 ? `–${fmtTC(m.t1)}` : ''}] ${m.text}`).join('; ')}.` : '') +
      (effects.length ? `\n  EFFECTS: ${effects.map(e => `[${fmtTC(e.t0)}–${fmtTC(e.t1)}] ${e.text}`).join('; ')}.` : '') +
      slow.map(w => `\n  SLOW-MOTION LOOK [${fmtTC(Math.max(t0, w.t0))}–${fmtTC(Math.min(t1, w.t1))}]: ${w.text || 'shot like high-speed footage'}${w.factor ? ` (about ${w.factor}× slower than real life)` : ''}. The timing in @Video1 is already final; do not slow it down further.`).join('') +
      marks.map(m => `\n  MARK [${fmtTC(m.t)}] ${m.label}`).join('')
    );
  }

  return [
    isHW ? `[HAPPYWAN 4.0 / PRIME — 3D OPTICAL PREVIS BRIEF (${project.duration}s, ${project.aspect})]`
         : `[SEEDANCE 2.5 — COARSE-BLOCKOUT OPTICAL BRIEF (${project.duration}s, ${project.aspect})]`,
    ...(project.duration > maxS ? [`!! WARNING: timeline is ${project.duration}s but ${isHW ? 'HappyWan 4.0' : 'Seedance 2.5'} generates at most ${maxS}s — split this into multiple generations.`] : []),
    ``,
    `1. REFERENCE AUTHORITY`,
    `@Video1 is ${describeLook(project.look)}. Follow @Video1 camera trajectory, hard cuts, lens focal length, bokeh depth of field, shutter motion blur (${project.shutterAngle}°), speed ramps, and exact timing 1:1 frame-aligned. If text and @Video1 ever disagree, @Video1 wins. Do NOT inherit the B&W depth look or capsule geometry.`,
    `Photo references (@Image1, @Image2...) define appearance/identity ONLY — never camera angle, framing, or studio backdrop.`,
    ``,
    `2. SUBJECT & SET TRANSLATION`,
    ...(mappingLines.length ? mappingLines : ['- Replace all grey depth geometry with photorealistic location surfaces.']),
    ``,
    `3. CAMERA RIG & OPTICAL PROFILE`,
    rigSummaryLine(project, rig, cuts),
    `- Sensor & Shutter: ${sensor.name}, ${project.shutterAngle}° shutter, ${fps}fps natural cinema motion blur`,
    ...(lighting ? [`- ${lighting}`] : []),
    `- Film Aesthetic: Naturalistic 35mm cinematography, authentic skin texture, grounded practical lighting, zero synthetic gloss.`,
    ``,
    `4. TIMELINE BEATS & CAMERA MATH`,
    ...beatLines,
    ``,
    `5. SOUND`,
    ...soundLines(project, cues),
    ``,
    `6. HARD CONTINUITY & NEGATIVE LOCK`,
    `- Maintain exact subject count (${pills.length + products.length || 1}), wardrobe, hand/prop persistence, and screen direction across every cut.`,
    ...(project.loop ? ['- Seamless loop: the last frame must match the first frame exactly (same camera, same object position, same light), so the clip can repeat without a visible jump.'] : []),
    `- ${negLock}`,
  ].join('\n');
}

function rigSummaryLine(project, rig, cuts) {
  const per = [];
  for (let i = 0; i < cuts.length - 1; i++) {
    const r = rigAt(project, (cuts[i] + cuts[i + 1]) / 2);
    const nm = RIGS[r.rigId]?.name || r.rigId;
    if (!per.length || per[per.length - 1].nm !== nm) per.push({ nm, shots: [i + 1] }); else per[per.length - 1].shots.push(i + 1);
  }
  if (per.length <= 1) return `- Rig Feel: ${rig.name} (${rig.note})${project.shake?.enabled ? ' with subtle organic handheld breathing/micro-sway' : ''}`;
  return `- Rig Feel per shot: ${per.map(p => `${p.nm} (shot${p.shots.length > 1 ? 's' : ''} ${p.shots.join(', ')})`).join(' → ')} — each shot must keep its own rig's motion character.`;
}

function soundLines(project, cues) {
  const out = ['- Natural diegetic location ambience; footsteps and movement synced to the subjects on screen.'];
  for (const c of cues) if (!c.shape || c.shape === 'sphere') out.push(`- [${fmtTC(cueTimes(project, c)[0])}] ${c.name}: sharp transient hit / whoosh synced exactly to the light flash.`);
  for (const w of project.timeWarps || []) {
    if (w.storyScale < 0.5) out.push(`- [${fmtTC(w.t0)}–${fmtTC(w.t1)}] ${w.name}: audio slows and stretches into a low, muffled drone; snaps back to real time at ${fmtTC(w.t1)}.`);
    else if (w.storyScale > 1.5) out.push(`- [${fmtTC(w.t0)}–${fmtTC(w.t1)}] ${w.name}: accelerated whoosh / pitch rise.`);
  }
  if ((project.cuts || []).length) out.push('- Hard cuts are clean picture cuts; ambience carries continuously across them.');
  return out;
}
