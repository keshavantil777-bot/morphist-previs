// FrameZero Studio — Zero-Drift Prompt Compiler
// Reads exact evaluated camera telemetry & objects to compile copy-paste prompts for:
//   1. AI Image Composition (Nano Banana / Seedream / Flux / Midjourney)
//   2. HappyWan 4.0 / HappyWan Prime (up to 45s)
//   3. Seedance 2.5 (up to 30s)

import { SENSORS, RIGS, BASIC_PALETTE } from './presets.js';
import { evaluateCameraAt, evaluateObjectPos, len3, sub3, rigAt, trackedIdAt } from './camera_engine.js';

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
  let r = [-fw[2], 0, fw[0]]; const rl = Math.hypot(r[0], r[2]) || 1; r = [r[0] / rl, 0, r[2] / rl];
  const u = [r[1] * fw[2] - r[2] * fw[1], r[2] * fw[0] - r[0] * fw[2], r[0] * fw[1] - r[1] * fw[0]];
  const tanV = Math.tan((st.fovV * Math.PI / 180) / 2), tanH = Math.tan((st.fovH * Math.PI / 180) / 2);
  const out = [];
  for (const o of (project.objects || []).filter(x => x.kind === 'pill')) {
    const p = evaluateObjectPos(o, st.clocks.storyT, project.duration);
    const h = o.size?.[1] || 1.8;
    const c = [p[0], p[1] + h * 0.5, p[2]];
    const d = sub3(c, st.pos);
    const z = d[0] * fw[0] + d[1] * fw[1] + d[2] * fw[2];
    if (z < 0.2) continue;
    const x = (d[0] * r[0] + d[2] * r[2]) / (z * tanH);
    const y = (d[0] * u[0] + d[1] * u[1] + d[2] * u[2]) / (z * tanV);
    const frac = h / (2 * z * tanV);
    if (Math.abs(x) > 1.15 || Math.abs(y) > 1.6) continue;
    const size = frac > 2.6 ? 'extreme close-up' : frac > 1.6 ? 'close-up' : frac > 1.15 ? 'medium close-up'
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
  const aim0 = evaluateCameraAt(project, t0 + 0.02, false).aim;
  for (let i = 0; i <= N; i++) {
    const t = t0 + 0.02 + (t1 - t0 - 0.04) * (i / N);
    const st = evaluateCameraAt(project, t, false);
    const tid = trackedIdAt(project, t);
    const subj = (project.objects || []).find(o => o.id === tid) || freeSubj;
    const sp = subj ? evaluateObjectPos(subj, st.clocks.storyT, project.duration) : aim0;
    samples.push({ st, sp, subj });
  }
  const a = samples[0], b = samples[N];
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
  if (subjTravel > 1.0 && travel > 0.8 && !orbits) parts.push([subjTravel * 0.5, `travels ${travel.toFixed(1)}m with ${name}`]);
  if (orbits) parts.push([100, `orbits ${Math.round(Math.abs(orbit))}° ${orbit > 0 ? 'counter-clockwise' : 'clockwise'} around ${name}`]);
  if (Math.abs(dDist) > 0.6) parts.push([Math.abs(dDist), dDist < 0 ? `dollies in ${Math.abs(dDist).toFixed(1)}m${hasSubj ? ` toward ${name}` : ''}` : `dollies out ${dDist.toFixed(1)}m${hasSubj ? ` from ${name}` : ''}`]);
  if (Math.abs(dY) > 0.5) parts.push([Math.abs(dY) * 1.2, dY > 0 ? `cranes up ${dY.toFixed(1)}m` : `cranes down ${Math.abs(dY).toFixed(1)}m`]);
  if (!orbits && Math.abs(lateral) > 0.8) parts.push([Math.abs(lateral) * 0.8, `trucks ${lateral > 0 ? 'right' : 'left'} ${Math.abs(lateral).toFixed(1)}m`]);
  if (!orbits && Math.abs(pan) > 12) parts.push([peakPan > 90 ? 100 : Math.abs(pan) / 20, `${peakPan > 90 ? 'whip-pans' : 'pans'} ${pan > 0 ? 'right' : 'left'} ${Math.round(Math.abs(pan))}°`]);
  if (Math.abs(tilt) > 8) parts.push([Math.abs(tilt) / 20, `tilts ${tilt > 0 ? 'up' : 'down'} ${Math.round(Math.abs(tilt))}°`]);
  if (Math.abs(roll) > 90) parts.push([100, `${Math.abs(roll) >= 300 ? 'full barrel roll' : `rolls ${Math.round(Math.abs(roll))}°`}`]);
  else if (Math.abs(roll) > 6) parts.push([Math.abs(roll) / 30, `Dutch-rolls ${Math.round(roll)}°`]);
  const dl = b.st.lens - a.st.lens;
  if (Math.abs(dl) > 4) parts.push([Math.abs(dl) / 15, `${dl > 0 ? 'zooms in' : 'zooms out'} ${Math.round(a.st.lens)}→${Math.round(b.st.lens)}mm${travel > 0.5 && Math.sign(dDist) === Math.sign(dl) ? ' (dolly-zoom / vertigo)' : ''}`]);
  if (!parts.length) parts.push([0, travel < 0.08 ? (subjTravel > 0.5 ? `static, locked-off as ${name} moves through frame` : 'static, locked-off') : 'subtle drift, near-static']);
  parts.sort((x, y) => y[0] - x[0]);       // signature moves (orbit / whip / barrel roll) always survive the cut
  const spd = travel / Math.max(0.1, t1 - t0);
  const pace = spd > 4 ? ' — fast, energetic' : spd < 0.4 && travel > 0.08 ? ' — slow, deliberate' : '';
  return parts.slice(0, 4).map(p => p[1]).join(', ') + pace;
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

  const pills = (project.objects || []).filter(o => o.kind === 'pill');
  const props = (project.objects || []).filter(o => o.kind !== 'pill' && o.kind !== 'cue');
  const cues  = (project.objects || []).filter(o => o.kind === 'cue');

  const mappingLines = [];
  pills.forEach((p, idx) => {
    mappingLines.push(`- The ${colorLabel(p.color)} basic-colored capsule ("${p.name}"${p.facingDot !== false ? ', white dot = face/front direction' : ''}) is @Image${idx + 1} — one complete, real subject. No capsule/pill ever appears in the final output.`);
  });
  const byColor = new Map();
  pills.forEach(p => { const c = String(p.color || '').toLowerCase(); byColor.set(c, [...(byColor.get(c) || []), p.name]); });
  for (const [c, names] of byColor) if (names.length > 1) mappingLines.push(`!! WARNING: ${names.join(' and ')} share the same color (${c}) — give each subject its own color in FrameZero, or the model cannot tell them apart.`);
  const hasCones = props.some(p => p.kind === 'cone');
  const hasPillars = props.some(p => p.kind === 'pillar');
  const hasVehicles = props.some(p => p.kind === 'vehicle');
  if (hasCones)    mappingLines.push('- All pointed cone shapes in the background are real pine trees (never rocks, spikes, or crystals).');
  if (hasPillars)  mappingLines.push('- Upright vertical pillars/posts are real architectural bollards/lamp posts (never people).');
  if (hasVehicles) mappingLines.push('- Boxy vehicle shapes are realistic parked/moving cars with natural reflections.');
  cues.forEach(c => {
    mappingLines.push(`- Brief glowing sphere "${c.name}" (${c.cueStart ?? 0}s–${c.cueEnd ?? 0.3}s) is a practical light flash / transition pulse illuminating nearby surfaces — never a floating orb.`);
  });

  // --- MODE 1: HIGH-RES STILL IMAGE COMP ---
  if (mode === 'image') {
    const st = evaluateCameraAt(project, currentT, false);
    const note = (project.notes || []).find(n => currentT >= n.t0 && currentT <= n.t1)?.text || 'Photorealistic cinematic film still.';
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
      `- Camera Angle: ${classifyHeight(st.pos[1])} (height ${st.pos[1].toFixed(2)}m, pitch ${st.pitchDeg >= 0 ? '+' : ''}${st.pitchDeg.toFixed(0)}°${Math.abs(st.roll) > 1 ? `, Dutch roll ${st.roll.toFixed(0)}°` : ''})`,
      ``,
      `[SUBJECT & GEOMETRY MAPPING]`,
      ...(mappingLines.length ? mappingLines : ['- Replace every grey depth-mask shape with realistic architectural surfaces and natural materials.']),
      ``,
      `[SCENE DIRECTION & LIGHTING]`,
      note,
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
    const moveTxt = describeCameraMove(project, t0, t1);
    const shotRig = rigAt(project, (t0 + t1) / 2);
    const shotShake = shotRig.shake?.enabled ? ` + handheld shake ${Math.round((shotRig.shake.intensity || 0) * 100)}%` : '';
    const trackId = trackedIdAt(project, (t0 + t1) / 2);
    const trackName = (project.objects || []).find(o => o.id === trackId)?.name;

    const warps = (project.timeWarps || []).filter(w => w.t0 < t1 && w.t1 > t0);
    const warpTxt = warps.map(w => ` | SPEED RAMP [${fmtTC(Math.max(t0, w.t0))}–${fmtTC(Math.min(t1, w.t1))}]: ${w.name} (subjects ${w.storyScale}x, camera ${w.camScale}x)`).join('');
    const marks = (project.markers || []).filter(m => m.t >= t0 - 1e-3 && m.t < t1 - 1e-3);
    const rack = Math.abs(st1.focusDist - st0.focusDist) > 0.35;
    const focusTxt = `focus ${st0.focusDist.toFixed(2)}m${rack ? `→${st1.focusDist.toFixed(2)}m (${project.autoFocus !== false ? 'follow focus on subject' : 'rack focus'})` : ''}`;
    const apTxt = `f/${st0.aperture.toFixed(1)}${Math.abs(st1.aperture - st0.aperture) > 0.25 ? `→f/${st1.aperture.toFixed(1)}` : ''}`;
    // every beat inside the shot, timed when there is more than one (dialogue often lives in the later ones)
    const beats = (project.notes || []).filter(n => n.text && Math.min(n.t1, t1) - Math.max(n.t0, t0) > 0.1).sort((x, y) => x.t0 - y.t0);
    const note = beats.length > 1 ? beats.map(n => `[${fmtTC(Math.max(n.t0, t0))}–${fmtTC(Math.min(n.t1, t1))}] ${n.text}`).join(' ')
      : beats[0]?.text || 'Action continues seamlessly following the placeholder trajectory.';

    beatLines.push(
      `[${fmtTC(t0)}–${fmtTC(t1)}] Shot ${i + 1} (${(t1 - t0).toFixed(1)}s) — CAMERA: ${moveTxt}. Rig: ${RIGS[shotRig.rigId]?.name || shotRig.rigId}${shotShake}${trackName ? `, framing locked on ${trackName}` : ''}.\n  OPTICS: ` +
      `${Math.round(st0.lens)}mm${Math.abs(st1.lens - st0.lens) > 2 ? `→${Math.round(st1.lens)}mm` : ''} ${classifyLens(st0.lens)} ` +
      `(${st0.fovH.toFixed(0)}° H-FOV), ${apTxt}, ${focusTxt}, ${classifyHeight(st0.pos[1])} (camera height ${st0.pos[1].toFixed(2)}m, pitch ${st0.pitchDeg.toFixed(0)}°` +
      `${Math.abs(st0.roll) > 1.5 ? `, roll ${st0.roll.toFixed(0)}°` : ''}), ~${st0.distToAim.toFixed(1)}m from subject${warpTxt}.\n` +
      `  FRAMING: opens on ${framingText(project, t0 + 0.05)}${(() => { const a = framingText(project, t0 + 0.05), b = framingText(project, t1 - 0.05); return a !== b ? ` → ends on ${b}` : ''; })()}.\n` +
      `  ACTION: ${note}` +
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
    `- Film Aesthetic: Naturalistic 35mm cinematography, authentic skin texture, grounded practical lighting, zero synthetic gloss.`,
    ``,
    `4. TIMELINE BEATS & CAMERA MATH`,
    ...beatLines,
    ``,
    `5. SOUND`,
    ...soundLines(project, cues),
    ``,
    `6. HARD CONTINUITY & NEGATIVE LOCK`,
    `- Maintain exact subject count (${pills.length || 1}), wardrobe, hand/prop persistence, and screen direction across every cut.`,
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
  for (const c of cues) out.push(`- [${fmtTC(c.cueStart ?? 0)}] ${c.name}: sharp transient hit / whoosh synced exactly to the light flash.`);
  for (const w of project.timeWarps || []) {
    if (w.storyScale < 0.5) out.push(`- [${fmtTC(w.t0)}–${fmtTC(w.t1)}] ${w.name}: audio slows and stretches into a low, muffled drone; snaps back to real time at ${fmtTC(w.t1)}.`);
    else if (w.storyScale > 1.5) out.push(`- [${fmtTC(w.t0)}–${fmtTC(w.t1)}] ${w.name}: accelerated whoosh / pitch rise.`);
  }
  if ((project.cuts || []).length) out.push('- Hard cuts are clean picture cuts; ambience carries continuously across them.');
  return out;
}
