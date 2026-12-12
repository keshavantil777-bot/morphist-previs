// FrameZero Studio — Zero-Drift Prompt Compiler
// Reads exact evaluated camera telemetry & objects to compile copy-paste prompts for:
//   1. AI Image Composition (Nano Banana / Seedream / Flux / Midjourney)
//   2. HappyWan 4.0 / HappyWan Prime (up to 45s)
//   3. Seedance 2.5 (up to 30s)

import { SENSORS, RIGS, BASIC_PALETTE } from './presets.js';
import { evaluateCameraAt, evaluateObjectPos, len3, sub3 } from './camera_engine.js';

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
    const distDelta = st1.distToAim - st0.distToAim;
    const dy = st1.pos[1] - st0.pos[1];
    let moveTxt = 'tracking / orbiting';
    if (len3(sub3(st1.pos, st0.pos)) < 0.08) moveTxt = Math.abs(st1.lens - st0.lens) > 5 ? 'locked position with optical zoom' : 'locked off';
    else if (distDelta < -0.5) moveTxt = 'pushing in';
    else if (distDelta > 0.5)  moveTxt = 'pulling back';
    else if (Math.abs(dy) > 0.6) moveTxt = dy > 0 ? 'craning up' : 'descending';

    const warps = (project.timeWarps || []).filter(w => w.t0 < t1 && w.t1 > t0);
    const warpTxt = warps.map(w => ` | SPEED RAMP ${w.t0.toFixed(1)}s–${w.t1.toFixed(1)}s: ${w.name} (story ${w.storyScale}x, camera ${w.camScale}x)`).join('');
    const rack = Math.abs(st1.focusDist - st0.focusDist) > 0.35;
    const focusTxt = `focus ${st0.focusDist.toFixed(2)}m${rack ? `→${st1.focusDist.toFixed(2)}m (${project.autoFocus !== false ? 'follow focus on subject' : 'rack focus'})` : ''}`;
    const apTxt = `f/${st0.aperture.toFixed(1)}${Math.abs(st1.aperture - st0.aperture) > 0.25 ? `→f/${st1.aperture.toFixed(1)}` : ''}`;
    const note = (project.notes || []).find(n => n.t0 <= t0 + 0.2 && n.t1 >= t0 + 0.2)?.text || 'Action continues seamlessly following the placeholder trajectory.';

    beatLines.push(
      `[${t0.toFixed(1)}s – ${t1.toFixed(1)}s | Shot ${i + 1}] ` +
      `${Math.round(st0.lens)}mm${Math.abs(st1.lens - st0.lens) > 2 ? `→${Math.round(st1.lens)}mm` : ''} ${classifyLens(st0.lens)} ` +
      `(${st0.fovH.toFixed(0)}° H-FOV), ${apTxt}, ${focusTxt}, ${classifyHeight(st0.pos[1])} (camera height ${st0.pos[1].toFixed(2)}m, pitch ${st0.pitchDeg.toFixed(0)}°` +
      `${Math.abs(st0.roll) > 1.5 ? `, roll ${st0.roll.toFixed(0)}°` : ''}), ~${st0.distToAim.toFixed(1)}m from subject, ${moveTxt}${warpTxt}.\n` +
      `  Action: ${note}`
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
    `- Rig Feel: ${rig.name} (${rig.note})${project.shake?.enabled ? ' with subtle organic handheld breathing/micro-sway' : ''}`,
    `- Sensor & Shutter: ${sensor.name}, ${project.shutterAngle}° shutter, ${fps}fps natural cinema motion blur`,
    `- Film Aesthetic: Naturalistic 35mm cinematography, authentic skin texture, grounded practical lighting, zero synthetic gloss.`,
    ``,
    `4. TIMELINE BEATS & CAMERA MATH`,
    ...beatLines,
    ``,
    `5. HARD CONTINUITY & NEGATIVE LOCK`,
    `- Maintain exact subject count (${pills.length || 1}), wardrobe, hand/prop persistence, and screen direction across every cut.`,
    `- ${negLock}`,
  ].join('\n');
}
