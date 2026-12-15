// Morphist Previs — Cinema Sensors, Rigs, Basic Palette, 13 Camera Moves & Starter Scenes
import { conformObject } from './shape_law.js';
import { OBJECT_KINDS, CUE_SHAPES, LIGHT_ROLES, RENDER_IN, OBJECT_EASINGS } from './object_engine.js';
import { MOVE_TYPES, AIM_MODES } from './moves.js';
import { PROFILE_TYPES, validCurve } from './profiles.js';
import { ACTION_KINDS } from './actions.js';
import { evaluateClocks } from './clocks.js';

export const SENSORS = {
  full_frame:    { name: 'Full Frame (36×24mm)',  width: 36.0,  height: 24.0,  squeeze: 1.0 },
  super35:       { name: 'Super 35 (24.9×14mm)',  width: 24.89, height: 14.0,  squeeze: 1.0 },
  medium_format: { name: 'Medium Format (44mm)',  width: 44.0,  height: 33.0,  squeeze: 1.0 },
  anamorphic_2x: { name: 'Anamorphic 2x (36mm)',  width: 36.0,  height: 15.0,  squeeze: 2.0 },
};

export const ASPECTS = {
  '16:9': { label: '16:9 Cinema',    ratio: 16 / 9,  w: 1280, h: 720  },
  '9:16': { label: '9:16 Vertical',  ratio: 9 / 16,  w: 720,  h: 1280 },
  '21:9': { label: '21:9 Scope',     ratio: 21 / 9,  w: 1680, h: 720  },
  '4:5':  { label: '4:5 Portrait',   ratio: 4 / 5,   w: 960,  h: 1200 },
  '3:2':  { label: '3:2 Photo',      ratio: 3 / 2,   w: 1200, h: 800  },
  '1:1':  { label: '1:1 Square',     ratio: 1,       w: 1024, h: 1024 },
};

// Muted basic colors ("Middle Gap" — clear subject isolation with zero neon color bleed)
export const BASIC_PALETTE = [
  { name: 'Muted Terracotta', hex: '#c96a5b' },
  { name: 'Warm Clay',        hex: '#c8a986' },
  { name: 'Slate Blue',       hex: '#5d7ea3' },
  { name: 'Ochre',            hex: '#c9a349' },
  { name: 'Muted Sage',       hex: '#6e9678' },
  { name: 'Signal Red',       hex: '#d63b36' },
  { name: 'Mustard',          hex: '#d9b526' },
  { name: 'Dusty Cyan',       hex: '#4aa3b5' },
];

/** Name + colour for a newly added pill: the first palette colour no other pill uses, because colour is the only
 *  thing that tells an AI model which placeholder maps to which reference image. */
export function nextPillIdentity(objects = []) {
  const pills = objects.filter(o => o.kind === 'pill');
  const used = new Set(pills.map(o => String(o.color || '').toLowerCase()));
  const free = BASIC_PALETTE.find(c => !used.has(c.hex.toLowerCase()));
  const names = new Set(pills.map(o => o.name));
  let name = 'Hero Pill';
  for (let n = 2; names.has(name); n++) name = `Hero Pill ${n}`;
  return { name, color: (free || BASIC_PALETTE[pills.length % BASIC_PALETTE.length]).hex };
}

export const RIGS = {
  gimbal: {
    name: 'Gimbal',
    note: 'Smooth flowing operator move; balanced rotation & speed.',
    maxDegPerS: 35, minDist: 1.8, maxSpeed: 4.0,
    shake: { enabled: false, intensity: 0.08, frequency: 0.9, breathing: 0.04, walkBob: 0.0 },
    defaultEasing: 'catmull', fpvBank: 0.0,
  },
  steadicam: {
    name: 'Steadicam',
    note: 'Heavier floating long-take feel with subtle breathing sway.',
    maxDegPerS: 25, minDist: 1.8, maxSpeed: 3.0,
    shake: { enabled: true, intensity: 0.07, frequency: 0.55, breathing: 0.07, walkBob: 0.03 },
    defaultEasing: 'catmull', fpvBank: 0.0,
  },
  handheld: {
    name: 'Handheld (Doc / Raw)',
    note: 'Organic human breathing, subtle micro-tremor & responsive corrections.',
    maxDegPerS: 55, minDist: 1.0, maxSpeed: 3.8,
    shake: { enabled: true, intensity: 0.28, frequency: 1.8, breathing: 0.14, walkBob: 0.12 },
    defaultEasing: 'ease', fpvBank: 0.0,
  },
  tripod: {
    name: 'Tripod (Locked / Pan)',
    note: 'Zero translation — pure pan/tilt/zoom precision.',
    maxDegPerS: 45, minDist: 1.5, maxSpeed: 0.05,
    shake: { enabled: false, intensity: 0.0, frequency: 0.5, breathing: 0.0, walkBob: 0.0 },
    defaultEasing: 'ease', fpvBank: 0.0,
  },
  dolly: {
    name: 'Cinema Dolly',
    note: 'Rail-smooth translation with dead-level horizon.',
    maxDegPerS: 22, minDist: 2.0, maxSpeed: 2.5,
    shake: { enabled: false, intensity: 0.0, frequency: 0.5, breathing: 0.0, walkBob: 0.0 },
    defaultEasing: 'ease', fpvBank: 0.0,
  },
  crane: {
    name: 'Technocrane / Jib',
    note: 'Sweeping vertical arcs with wide parallax coverage.',
    maxDegPerS: 28, minDist: 2.2, maxSpeed: 5.0,
    shake: { enabled: false, intensity: 0.0, frequency: 0.5, breathing: 0.0, walkBob: 0.0 },
    defaultEasing: 'catmull', fpvBank: 0.0,
  },
  robo_arm: {
    name: 'Robotic Arm (Bolt)',
    note: 'Snappy high-speed motion-control whips that slam in & stop dead.',
    maxDegPerS: 300, minDist: 0.5, maxSpeed: 8.0,   // MRMC Bolt spec: pan 350°/s, camera 7 m/s arc · 12 m/s on track
    shake: { enabled: false, intensity: 0.0, frequency: 0.5, breathing: 0.0, walkBob: 0.0 },
    defaultEasing: 'robo_snap', fpvBank: 0.0,
  },
  fpv_drone: {
    name: 'FPV Cinewhoop / Drone',
    note: 'High speed, proximity dives, ultra-wide lens & automatic turn banking.',
    maxDegPerS: 200, minDist: 0.9, maxSpeed: 25.0,
    shake: { enabled: true, intensity: 0.06, frequency: 3.5, breathing: 0.02, walkBob: 0.0 },
    defaultEasing: 'catmull', fpvBank: 0.45,
  },
  car_mount: {
    name: 'Car Mount / Russian Arm',
    note: 'High-speed tracking with slight road-surface vibration.',
    maxDegPerS: 25, minDist: 1.8, maxSpeed: 30.0,
    shake: { enabled: true, intensity: 0.12, frequency: 4.8, breathing: 0.02, walkBob: 0.05 },
    defaultEasing: 'catmull', fpvBank: 0.0,
  },
  probe_macro: {
    name: 'Probe Macro (Laowa)',
    note: 'Centimetre-close product snorkel lens with deep-focus precision.',
    maxDegPerS: 90, minDist: 0.08, maxSpeed: 1.8,
    shake: { enabled: false, intensity: 0.0, frequency: 0.5, breathing: 0.0, walkBob: 0.0 },
    defaultEasing: 'robo_snap', fpvBank: 0.0,
  },
};

export const CAMERA_MOVES = [
  { id: 'push_in',          name: 'Push In',          rig: 'dolly',     desc: 'Glide slowly toward the person' },
  { id: 'pull_back',        name: 'Pull Back Reveal', rig: 'crane',     desc: 'Start close, back away and rise to show the place' },
  { id: 'orbit_180',        name: 'Orbit 180°',       rig: 'gimbal',    desc: 'Travel half a circle around the person' },
  { id: 'hero_arc',         name: 'Low Hero Arc',     rig: 'steadicam', desc: 'Sweep around from low down, looking up' },
  { id: 'vertigo',          name: 'Vertigo (Dolly Zoom)', rig: 'dolly', desc: 'The background stretches while the person stays the same size' },
  { id: 'crash_zoom',       name: 'Crash Zoom',       rig: 'robo_arm',  desc: 'Sudden fast zoom onto the person' },
  { id: 'bolt_whip',        name: 'Bolt Whip & Stop', rig: 'robo_arm',  desc: 'Fast swing that stops dead on the person' },
  { id: 'crane_up',         name: 'Crane Up',         rig: 'crane',     desc: 'Rise from eye level to high above' },
  { id: 'overhead',         name: 'Straight Overhead', rig: 'robo_arm', desc: 'Rise over the subject and look straight down' },
  { id: 'fpv_dive',         name: 'FPV Dive & Bank',  rig: 'fpv_drone', desc: 'Dive from above like a racing drone' },
  { id: 'bullet_time',      name: 'Bullet Time 180°', rig: 'robo_arm',  desc: 'People freeze while the camera circles them' },
  { id: 'low_chase',        name: 'Low-Angle Chase',  rig: 'handheld',  desc: 'Run along close to the ground' },
  { id: 'rack_two_shot',    name: 'Rack Focus Pull',  rig: 'dolly',     desc: 'Focus shifts softly while moving in a little' },
];

/**
 * Generates keyframes for a move preset between [tStart, tEnd] around target position getter.
 */
export function buildMoveKeyframes(moveId, tStart, tEnd, getTargetPos, baseLens = 35, baseAperture = 2.8) {
  const lerp = (a, b, u) => a + (b - a) * u;
  const tm = 0.5 * (tStart + tEnd);
  const s0 = getTargetPos(tStart);
  const sm = getTargetPos(tm);
  const s1 = getTargetPos(tEnd);
  const mk = (t, pos, aim, lens, roll = 0, aperture = baseAperture, easing = 'catmull', focusDist = null) => ({
    t: +t.toFixed(3),
    pos: pos.map(v => +v.toFixed(3)),
    aim: aim.map(v => +v.toFixed(3)),
    lens: +lens.toFixed(1),
    roll: +roll.toFixed(1),
    aperture: +aperture.toFixed(1),
    focusDist,
    easing,
  });

  const eye = (s, dz = 1.25) => [s[0], s[1] + dz, s[2]];
  let kfs = [];
  let extraWarp = null;
  /**
   * One continuous eased move: feathers in at the start and out at the end with NO stop in the middle
   * (per-segment 'ease' keys brake to 0 m/s at every interior key). Offsets are relative to the moving subject.
   * a / b: { off, y, dz, lens, ap, fd }  (off = camera offset from the subject in x / z, y = camera height)
   */
  const glide = (a, b, n = 6) => {
    for (let i = 0; i <= n; i++) {
      const u = i / n, e = u * u * (3 - 2 * u), tt = lerp(tStart, tEnd, u), s = getTargetPos(tt);
      const fd = a.fd != null ? +lerp(a.fd, b.fd, e).toFixed(2) : null;
      kfs.push(mk(tt, [s[0] + lerp(a.off[0], b.off[0], e), lerp(a.y, b.y, e), s[2] + lerp(a.off[1], b.off[1], e)],
        eye(s, lerp(a.dz, b.dz, e)), lerp(a.lens, b.lens, e), 0, lerp(a.ap, b.ap, e), 'catmull', fd));
    }
  };

  switch (moveId) {
    case 'push_in':
      glide({ off: [0.9, 6.0], y: 1.55, dz: 1.25, lens: baseLens, ap: baseAperture },
        { off: [0.2, 2.4], y: 1.45, dz: 1.35, lens: baseLens + 14, ap: Math.min(baseAperture, 2.2) });
      break;
    case 'pull_back':
      kfs = [
        mk(tStart, [s0[0] + 0.4, 1.45, s0[2] + 2.5], eye(s0, 1.35), 45, 0, 2.2, 'catmull'),
        mk(tm,     [sm[0] + 1.8, 2.50, sm[2] + 5.2], eye(sm, 1.2),  32, 0, 3.5, 'catmull'),
        mk(tEnd,   [s1[0] + 3.4, 4.40, s1[2] + 9.0], eye(s1, 1.0),  22, 0, 5.6, 'catmull'),
      ];
      break;
    case 'orbit_180':
    case 'bullet_time': {
      const r = 4.0;
      const steps = 7;
      for (let i = 0; i < steps; i++) {
        const u = i / (steps - 1);
        const tt = lerp(tStart, tEnd, u);
        const sp = getTargetPos(tt);
        const ang = u * Math.PI;
        kfs.push(mk(tt, [sp[0] + Math.sin(ang) * r, lerp(1.45, 1.65, u), sp[2] + Math.cos(ang) * r], eye(sp), baseLens, 0, baseAperture, 'catmull'));
      }
      if (moveId === 'bullet_time') {
        extraWarp = {
          id: 'warp_' + Date.now(),
          name: 'Bullet Time',
          t0: +(tStart + 0.2).toFixed(2),
          t1: +(tEnd - 0.2).toFixed(2),
          storyScale: 0.06,
          camScale: 1.0,
          blend: 0.25,
        };
      }
      break;
    }
    case 'hero_arc': {
      const r = 3.8;
      const steps = 5;
      for (let i = 0; i < steps; i++) {
        const u = i / (steps - 1);
        const tt = lerp(tStart, tEnd, u);
        const sp = getTargetPos(tt);
        const ang = -0.35 + u * 1.35;
        kfs.push(mk(tt, [sp[0] + Math.sin(ang) * r, lerp(0.65, 1.15, u), sp[2] + Math.cos(ang) * r], eye(sp, 1.32), lerp(28, 36, u), 0, 2.4, 'catmull'));
      }
      break;
    }
    case 'vertigo':
      glide({ off: [0.2, 2.6], y: 1.45, dz: 1.3, lens: 24, ap: 2.8 }, { off: [0.2, 8.0], y: 1.45, dz: 1.3, lens: 75, ap: 2.8 });
      break;
    case 'crash_zoom':
      kfs = [
        mk(tStart, [s0[0] + 0.5, 1.50, s0[2] + 5.4], eye(s0, 1.35), 24, 0, 4.0, 'robo_snap'),
        mk(tEnd,   [s1[0] + 0.4, 1.50, s1[2] + 5.1], eye(s1, 1.45), 95, 0, 1.8, 'robo_snap'),
      ];
      break;
    case 'bolt_whip':
      kfs = [
        mk(tStart,          [s0[0] + 4.8, 2.6, s0[2] + 3.2], eye(s0, 1.1), 24, 12, 3.2, 'robo_snap'),
        mk(lerp(tStart, tEnd, 0.55), [sm[0] + 0.3, 1.25, sm[2] + 2.1], eye(sm, 1.35), 50, -3, 1.8, 'robo_snap'),
        mk(tEnd,            [s1[0] + 0.3, 1.25, s1[2] + 2.1], eye(s1, 1.35), 50, 0, 1.8, 'hold'),
      ];
      break;
    case 'crane_up':
      kfs = [
        mk(tStart, [s0[0] + 1.4, 1.2, s0[2] + 4.0], eye(s0, 1.2), 32, 0, 2.8, 'catmull'),
        mk(tm,     [sm[0] + 2.2, 3.8, sm[2] + 5.4], eye(sm, 1.1), 28, 0, 4.0, 'catmull'),
        mk(tEnd,   [s1[0] + 3.0, 7.2, s1[2] + 7.2], eye(s1, 0.9), 24, 0, 5.6, 'catmull'),
      ];
      break;
    case 'overhead': {   // arrives exactly above and holds there for the last fifth
      const steps = 6, top = lerp(tStart, tEnd, 0.8);
      for (let i = 0; i <= steps; i++) {
        const u = i / steps, e = u * u * (3 - 2 * u), tt = lerp(tStart, top, u), s = getTargetPos(tt), tilt = lerp(0.2, Math.PI / 2, e), r = lerp(4.2, 4.6, e);
        kfs.push(mk(tt, [s[0] + Math.cos(tilt) * r * 0.35, 1.2 + Math.sin(tilt) * r, s[2] + Math.cos(tilt) * r], eye(s, lerp(1.2, 0.9, e)), lerp(baseLens, 35, e), 0, lerp(baseAperture, 4, e)));
      }
      kfs.push(mk(tEnd, [s1[0], 1.2 + 4.6, s1[2]], eye(s1, 0.9), 35, 0, 4));
      kfs[kfs.length - 2].easing = 'ease';
      break;
    }
    case 'fpv_dive':
      kfs = [
        mk(tStart, [s0[0] + 6.5, 9.5, s0[2] + 9.0], eye(s0, 1.0), 16, 22, 4.0, 'catmull'),
        mk(tm,     [sm[0] + 2.4, 3.8, sm[2] + 3.6], eye(sm, 1.2), 16, -16, 3.2, 'catmull'),
        mk(tEnd,   [s1[0] - 2.6, 1.2, s1[2] - 2.4], eye(s1, 1.2), 18, 10, 2.8, 'catmull'),
      ];
      break;
    case 'low_chase':
      kfs = [
        mk(tStart, [s0[0] + 1.3, 0.55, s0[2] + 3.8], eye(s0, 1.1), 24, -4, 2.4, 'catmull'),
        mk(tm,     [sm[0] + 1.1, 0.62, sm[2] + 3.1], eye(sm, 1.15), 26, 3, 2.4, 'catmull'),
        mk(tEnd,   [s1[0] + 0.9, 0.58, s1[2] + 2.5], eye(s1, 1.2), 28, -2, 2.0, 'catmull'),
      ];
      break;
    case 'rack_two_shot':
      glide({ off: [1.1, 3.4], y: 1.48, dz: 1.35, lens: 65, ap: 1.6, fd: 2.2 }, { off: [0.7, 2.8], y: 1.48, dz: 1.35, lens: 75, ap: 1.6, fd: 5.8 });
      break;
    default:
      kfs = [
        mk(tStart, [s0[0] + 1.0, 1.5, s0[2] + 5.0], eye(s0), baseLens),
        mk(tEnd,   [s1[0] + 1.0, 1.5, s1[2] + 3.2], eye(s1), baseLens),
      ];
  }
  return { keyframes: kfs, warp: extraWarp };
}

// ============================================================================
// 4 Starter Scenes (Three.js right-handed Y-up coordinate system!)
// ============================================================================
export function createStarterScene(id = 'alley_chase') {
  const baseMeta = {
    version: 1,
    fps: 24,
    duration: 12,
    targetModel: 'happywan',
    aspect: '16:9',
    look: 'hybrid',
    sensor: 'full_frame',
    shutterAngle: 180,
    dofEnabled: true,
    motionBlurPreview: false,
    autoFocus: true,
    autoNormalizeDepth: true,
    depthNear: 0.6,
    depthFar: 28.0,
    overlay: 'thirds',
    rig: 'gimbal',
    shake: { enabled: false, intensity: 0.14, frequency: 1.4, breathing: 0.08, walkBob: 0.05, seed: 42 },
    fpvBank: 0.0,
    cuts: [],
    timeWarps: [],
    notes: [],
  };

  if (id === 'product_tabletop') {
    return {
      ...baseMeta, version: 2,
      name: 'product_tabletop',
      duration: 10,
      rig: 'robo_arm',
      sceneScale: 'tabletop',
      depthNear: 0.1, depthFar: 5.0,
      trackedSubject: 'HERO_PRODUCT',
      objects: [
        { id: 'HERO_PRODUCT', name: 'Hero product', kind: 'box', color: '#c96a5b', size: [0.11, 0.12, 0.30], highlight: true, posStart: [0, 0.35, 0], posEnd: [0, 0.35, 0], rotY: 0 },
        { id: 'PLINTH', name: 'Plinth', kind: 'cylinder', color: '#8a8a8c', size: [0.60, 0.35, 0.60], posStart: [0, 0, 0], posEnd: [0, 0, 0], rotY: 0 },
        { id: 'BACKDROP', name: 'Studio wall', kind: 'box', color: '#6c6f76', size: [8, 3, 0.1], posStart: [0, 0, -2.95], posEnd: [0, 0, -2.95], rotY: 0 },
        { id: 'KEY_LIGHT', name: 'Key light', kind: 'light', light: 'key', color: '#fff1dc', size: [0.4, 0.4, 0.05], posStart: [0.9, 1.3, 0.9], posEnd: [0.9, 1.3, 0.9], rotY: 0 },
        { id: 'RIM_LIGHT', name: 'Rim light', kind: 'light', light: 'rim', color: '#cfe0ff', size: [0.15, 0.6, 0.05], posStart: [-0.9, 0.7, -0.9], posEnd: [-0.9, 0.7, -0.9], rotY: 0 },
      ],
      keyframes: [
        { t: 0.0, pos: [0.72, 0.56, 0.86], aim: [0, 0.41, 0], lens: 50, roll: 0, aperture: 4.0, focusDist: null, easing: 'catmull' },
        { t: 5.0, pos: [0.08, 0.50, 0.92], aim: [0, 0.41, 0], lens: 70, roll: 0, aperture: 4.0, focusDist: null, easing: 'catmull' },
        { t: 10.0, pos: [-0.62, 0.54, 0.72], aim: [0, 0.41, 0], lens: 85, roll: 0, aperture: 4.0, focusDist: null, easing: 'catmull' },
      ],
      notes: [{ t0: 0, t1: 10, text: 'Slow arc around the product on its plinth, soft studio light.' }],
    };
  }

  if (id === 'product_comp') {
    return {
      ...baseMeta,
      name: 'product_still_comp',
      duration: 8,
      aspect: '4:5',
      rig: 'robo_arm',
      depthFar: 14.0,
      trackedSubject: 'HERO_PRODUCT',
      objects: [
        { id: 'HERO_PRODUCT', name: 'Hero Product', kind: 'pill', color: '#c96a5b', size: [0.32, 0.72, 0.32], facingDot: false,
          posStart: [0, 0.90, 0], posEnd: [0, 0.90, 0], rotY: 0 },
        { id: 'PEDESTAL', name: 'Pedestal Plinth', kind: 'box', color: '#888888', size: [1.3, 0.9, 1.3],
          posStart: [0, 0.0, 0], posEnd: [0, 0.0, 0], rotY: 0 },
        { id: 'ARCH_L', name: 'Background Pillar L', kind: 'pillar', color: '#888888', size: [0.7, 5.0, 0.7],
          posStart: [-2.6, 0.0, -3.5], posEnd: [-2.6, 0.0, -3.5], rotY: 0 },
        { id: 'ARCH_R', name: 'Background Pillar R', kind: 'pillar', color: '#888888', size: [0.7, 5.0, 0.7],
          posStart: [2.6, 0.0, -3.5], posEnd: [2.6, 0.0, -3.5], rotY: 0 },
        { id: 'BACK_WALL', name: 'Studio Wall', kind: 'box', color: '#888888', size: [16, 8, 0.4],
          posStart: [0, 0, -7.0], posEnd: [0, 0, -7.0], rotY: 0 },
      ],
      keyframes: [
        { t: 0.0, pos: [1.8, 1.75, 2.8], aim: [0, 1.25, 0], lens: 85, roll: 0, aperture: 1.8, focusDist: null, easing: 'robo_snap' },
        { t: 4.0, pos: [0.2, 1.38, 1.9], aim: [0, 1.25, 0], lens: 85, roll: 0, aperture: 1.6, focusDist: null, easing: 'robo_snap' },
        { t: 8.0, pos: [-1.4, 1.55, 2.3], aim: [0, 1.25, 0], lens: 65, roll: 0, aperture: 2.0, focusDist: null, easing: 'ease' },
      ],
      notes: [
        { t0: 0, t1: 8, text: 'Luxury perfume bottle resting on stone pedestal, soft architectural shadows, shallow f/1.8 bokeh.' },
      ],
    };
  }

  if (id === 'dialogue_two') {
    return {
      ...baseMeta,
      name: 'dialogue_two_shot',
      duration: 10,
      aspect: '16:9',
      rig: 'dolly',
      depthFar: 22.0,
      trackedSubject: null, // each shot keys its own aim: A in shot 1, B in the reverse angle
      objects: [
        { id: 'CHAR_A', name: 'Character A', kind: 'pill', color: '#c96a5b', size: [0.50, 1.78, 0.35], facingDot: true,
          posStart: [-1.1, 0, 0], posEnd: [-1.1, 0, 0], rotY: Math.PI / 2 },
        { id: 'CHAR_B', name: 'Character B', kind: 'pill', color: '#5d7ea3', size: [0.52, 1.82, 0.35], facingDot: true,
          posStart: [1.1, 0, 0], posEnd: [1.1, 0, 0], rotY: -Math.PI / 2 },
        { id: 'TABLE', name: 'Cafe Table', kind: 'box', color: '#888888', size: [1.2, 0.78, 0.9],
          posStart: [0, 0, 0], posEnd: [0, 0, 0], rotY: 0 },
        { id: 'WALL_BG', name: 'Back Wall', kind: 'box', color: '#888888', size: [16, 4.5, 0.4],
          posStart: [0, 0, -5.0], posEnd: [0, 0, -5.0], rotY: 0 },
        { id: 'COL_1', name: 'Column L', kind: 'pillar', color: '#888888', size: [0.5, 4.5, 0.5],
          posStart: [-4.0, 0, -3.2], posEnd: [-4.0, 0, -3.2], rotY: 0 },
        { id: 'COL_2', name: 'Column R', kind: 'pillar', color: '#888888', size: [0.5, 4.5, 0.5],
          posStart: [4.0, 0, -3.2], posEnd: [4.0, 0, -3.2], rotY: 0 },
      ],
      cuts: [4.5],
      keyframes: [
        { t: 0.0, pos: [2.6, 1.52, 2.0], aim: [-1.1, 1.42, 0], lens: 50, roll: 0, aperture: 2.0, focusDist: null, easing: 'ease' },
        { t: 4.45, pos: [2.2, 1.52, 1.7], aim: [-1.1, 1.42, 0], lens: 58, roll: 0, aperture: 1.8, focusDist: null, easing: 'hold' },
        { t: 4.5, pos: [-2.4, 1.55, 1.9], aim: [1.1, 1.45, 0], lens: 58, roll: 0, aperture: 1.8, focusDist: null, easing: 'ease' },
        { t: 10.0, pos: [-1.9, 1.55, 1.5], aim: [1.1, 1.45, 0], lens: 68, roll: 0, aperture: 1.6, focusDist: null, easing: 'ease' },
      ],
      notes: [
        { t0: 0, t1: 4.5, text: 'Over-the-shoulder on Character A speaking intensely across the cafe table.' },
        { t0: 4.5, t1: 10, text: 'Reverse angle tight push-in on Character B reacting quietly.' },
      ],
    };
  }

  if (id === 'minimal_void') {
    return {
      ...baseMeta,
      name: 'minimal_void',
      duration: 10,
      rig: 'gimbal',
      depthFar: 24.0,
      trackedSubject: 'HERO',
      objects: [
        { id: 'HERO', name: 'Hero Subject', kind: 'pill', color: '#c96a5b', size: [0.50, 1.80, 0.35], facingDot: true,
          posStart: [0, 0, 2], posEnd: [0, 0, -6], rotY: Math.PI },
      ],
      keyframes: [
        { t: 0.0, pos: [2.2, 1.55, 6.2], aim: [0, 1.25, 2], lens: 35, roll: 0, aperture: 2.8, focusDist: null, easing: 'catmull' },
        { t: 5.0, pos: [1.8, 1.45, 1.8], aim: [0, 1.25, -2], lens: 40, roll: 0, aperture: 2.4, focusDist: null, easing: 'catmull' },
        { t: 10.0, pos: [1.4, 1.20, -2.5], aim: [0, 1.30, -6], lens: 50, roll: 0, aperture: 2.0, focusDist: null, easing: 'catmull' },
      ],
      notes: [
        { t0: 0, t1: 10, text: 'Hero walks steadily forward while camera tracks smoothly at eye level.' },
      ],
    };
  }

  // Default: Night Alley Chase (3 shots + Bullet Time)
  const objects = [
    { id: 'HERO', name: 'Hero Runner', kind: 'pill', color: '#c96a5b', size: [0.52, 1.80, 0.35], facingDot: true,
      posStart: [0, 0, 6], posEnd: [0, 0, -14], rotY: Math.PI },
    { id: 'CHASER', name: 'Pursuer', kind: 'pill', color: '#5d7ea3', size: [0.54, 1.84, 0.38], facingDot: true,
      posStart: [-0.9, 0, 10.2], posEnd: [-0.7, 0, -10.5], rotY: Math.PI },
    { id: 'BLDG_L1', name: 'Alley Wall L1', kind: 'box', color: '#888888', size: [4, 14, 16], posStart: [-5.5, 0, 4], posEnd: [-5.5, 0, 4], rotY: 0 },
    { id: 'BLDG_L2', name: 'Alley Wall L2', kind: 'box', color: '#888888', size: [4, 16, 18], posStart: [-5.5, 0, -14], posEnd: [-5.5, 0, -14], rotY: 0 },
    { id: 'BLDG_R1', name: 'Alley Wall R1', kind: 'box', color: '#888888', size: [4, 13, 16], posStart: [5.5, 0, 4], posEnd: [5.5, 0, 4], rotY: 0 },
    { id: 'BLDG_R2', name: 'Alley Wall R2', kind: 'box', color: '#888888', size: [4, 15, 18], posStart: [5.5, 0, -14], posEnd: [5.5, 0, -14], rotY: 0 },
    { id: 'CAR_1',   name: 'Parked Car',    kind: 'vehicle', color: '#888888', size: [1.85, 1.45, 4.3], posStart: [2.5, 0, 3.5], posEnd: [2.5, 0, 3.5], rotY: 0 },
    { id: 'TREE_1',  name: 'Pine Tree L',   kind: 'cone', color: '#888888', size: [1.8, 5.2, 1.8], posStart: [-2.8, 0, -18], posEnd: [-2.8, 0, -18], rotY: 0 },
    { id: 'TREE_2',  name: 'Pine Tree R',   kind: 'cone', color: '#888888', size: [2.0, 5.8, 2.0], posStart: [2.9, 0, -20], posEnd: [2.9, 0, -20], rotY: 0 },
    { id: 'FLASH_1', name: 'Portal Flash Cue', kind: 'cue', color: '#f5a623', size: [0.7, 0.7, 0.7], posStart: [0, 1.6, -4.5], posEnd: [0, 1.6, -4.5], rotY: 0, cueStart: 5.2, cueEnd: 5.5 },
  ];

  // Add repeating street pillars for crisp depth parallax
  for (let i = 0; i < 6; i++) {
    const z = 8 - i * 5.2;
    objects.push({ id: `LAMP_L${i}`, name: `Bollard L${i+1}`, kind: 'pillar', color: '#888888', size: [0.22, 3.6, 0.22], posStart: [-3.2, 0, z], posEnd: [-3.2, 0, z], rotY: 0 });
    objects.push({ id: `LAMP_R${i}`, name: `Bollard R${i+1}`, kind: 'pillar', color: '#888888', size: [0.22, 3.6, 0.22], posStart: [3.2, 0, z], posEnd: [3.2, 0, z], rotY: 0 });
  }

  return {
    ...baseMeta,
    name: 'alley_chase_hybrid',
    duration: 12,
    rig: 'gimbal',
    depthFar: 26.0,
    trackedSubject: 'HERO',
    cuts: [4.0, 8.2],
    rigRegions: [
      { id: 'rig_chase', t0: 0.0, t1: 4.0, rig: 'handheld' },
      { id: 'rig_bullet', t0: 4.0, t1: 8.2, rig: 'robo_arm' },
      { id: 'rig_crane', t0: 8.2, t1: 12.0, rig: 'crane' },
    ],
    timeWarps: [
      { id: 'warp_bt', name: 'Bullet Time', t0: 4.3, t1: 7.8, storyScale: 0.08, camScale: 1.0, blend: 0.25 },
    ],
    objects,
    keyframes: [
      // Shot 1: Low-angle sprint chase
      { t: 0.0,  pos: [1.5, 0.65, 9.8],  aim: [0, 1.2, 6.0],  lens: 28, roll: 0,  aperture: 2.8, focusDist: null, easing: 'catmull' },
      { t: 2.0,  pos: [1.3, 0.62, 6.3],  aim: [0, 1.2, 2.7],  lens: 30, roll: 0,  aperture: 2.6, focusDist: null, easing: 'catmull' },
      { t: 3.95, pos: [1.1, 0.60, 2.8],  aim: [0, 1.2, -0.7], lens: 32, roll: 0,  aperture: 2.4, focusDist: null, easing: 'hold' },
      // Shot 2: Bullet-time 180° orbit (story clock nearly frozen!)
      { t: 4.0,  pos: [0.0, 1.45, 2.4],  aim: [0, 1.25, -1.0], lens: 35, roll: 0, aperture: 2.0, focusDist: null, easing: 'catmull' },
      { t: 5.4,  pos: [3.2, 1.55, -0.6], aim: [0, 1.25, -1.2], lens: 35, roll: 4, aperture: 1.8, focusDist: null, easing: 'catmull' },
      { t: 6.8,  pos: [2.1, 1.60, -4.1], aim: [0, 1.25, -1.4], lens: 35, roll: 0, aperture: 1.8, focusDist: null, easing: 'catmull' },
      { t: 8.15, pos: [-0.8, 1.55, -4.6],aim: [0, 1.25, -1.6], lens: 38, roll: -3,aperture: 2.0, focusDist: null, easing: 'hold' },
      // Shot 3: Crane pull-back reveal
      { t: 8.2,  pos: [2.2, 1.60, -6.6], aim: [0, 1.2, -2.4],  lens: 42, roll: 0, aperture: 2.8, focusDist: null, easing: 'catmull' },
      { t: 10.0, pos: [3.0, 3.20, -10.2], aim: [0, 1.1, -5.5], lens: 30, roll: 0, aperture: 4.0, focusDist: null, easing: 'catmull' },
      { t: 12.0, pos: [3.4, 5.40, -13.6], aim: [0, 1.0, -8.5], lens: 24, roll: 0, aperture: 5.6, focusDist: null, easing: 'ease' },
    ],
    notes: [
      { t0: 0.0, t1: 4.0, text: 'Low-angle chase: Hero sprints down rain-slicked alley ahead of Pursuer.' },
      { t0: 4.0, t1: 8.2, text: 'Bullet-time 180° orbit around Hero mid-stride; brief flash cue at 5.2s.' },
      { t0: 8.2, t1: 12.0, text: 'Time snaps back to 1x; crane pulls up and wide revealing open street and pine trees.' },
    ],
  };
}

// ============================================================================
// Names and project repair (shared by the browser, serve.mjs, render.mjs and mcp.mjs)
// ============================================================================
/** Hard cuts inside the take, sorted. Cuts past the end (shortened take) are kept in the project but ignored. */
export function activeCuts(project) {
  return (project.cuts || []).filter(c => c > 0.05 && c < project.duration - 0.05).sort((a, b) => a - b);
}

/**
 * Change the take's length IN PLACE without changing what is already there: subjects travel posStart → posEnd over the
 * whole take, so posEnd is moved along to keep every speed, and a rig region that ran to the old end runs to the new one.
 */
export function setDuration(project, seconds) {
  const old = project.duration, next = Number(seconds);
  if (!(next > 0) || !(old > 0) || next === old) return project;
  for (const o of project.objects || []) {
    if (!o.posEnd || !o.posStart || o.posEnd.every((v, i) => v === o.posStart[i])) continue;
    o.posEnd = o.posEnd.map((v, i) => +(o.posStart[i] + (v - o.posStart[i]) * next / old).toFixed(4));
  }
  const regs = project.rigRegions || [];
  const tail = regs.find(r => Math.abs(r.t1 - old) < 0.05 && !regs.some(q => q !== r && q.t0 >= r.t1 - 0.05));
  if (tail && next > old) tail.t1 = next;
  project.duration = next;
  return project;
}

/** File-safe name. Letters of every script are kept: "गली" and "रात" must not both become "___". */
export function safeName(name) {
  const s = [...String(name ?? '').normalize('NFC').trim().replace(/[^\p{L}\p{M}\p{N}\u200c\u200d_-]/gu, '_').replace(/^_+/, '')].slice(0, 64).join('') || 'untitled';
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s) ? `${s}_` : s;   // reserved device names on Windows
}

const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);

/**
 * Fix broken or missing fields IN PLACE so hand-edited / foreign JSON can never break the page. A sound project is
 * left untouched (live sync compares JSON snapshots). Throws when the input is not a project object at all.
 */
export function repairProject(p) {
  if (!isObj(p)) throw new Error('Not a Morphist Previs project');
  const num = (o, k, dflt, ok = () => true) => {
    if (typeof o[k] === 'number' && Number.isFinite(o[k]) && ok(o[k])) return;
    const v = typeof o[k] === 'string' && o[k].trim() ? Number(o[k]) : NaN;
    o[k] = Number.isFinite(v) && ok(v) ? v : dflt;
  };
  const vec = (o, k, dflt) => {
    if (Array.isArray(o[k]) && o[k].length >= 3 && o[k].slice(0, 3).every(Number.isFinite)) return;
    const v = Array.isArray(o[k]) ? o[k].slice(0, 3).map(Number) : [];
    o[k] = dflt.map((d, i) => (Number.isFinite(v[i]) ? v[i] : d));
  };
  const known = (k, table, dflt) => { if (!Object.hasOwn(table, p[k] ?? '')) p[k] = dflt; };
  const positive = (v) => v > 0;

  if (typeof p.name !== 'string') p.name = p.name == null ? 'untitled' : String(p.name);
  num(p, 'duration', 12, v => v >= 0.1 && v <= 600);
  if (p.fps !== undefined) num(p, 'fps', 24, v => v >= 1 && v <= 240);
  if (p.shutterAngle !== undefined) num(p, 'shutterAngle', 180, v => v >= 0);
  known('aspect', ASPECTS, '16:9');
  known('sensor', SENSORS, 'full_frame');
  known('rig', RIGS, 'gimbal');
  known('look', { hybrid: 1, depth: 1, greybox: 1, sketch: 1 }, 'hybrid');
  if (p.shake !== undefined && !isObj(p.shake)) delete p.shake;

  if (p.sceneScale !== undefined && !['human', 'tabletop'].includes(p.sceneScale)) delete p.sceneScale;
  for (const k of p.keyframes || []) if (isObj(k) && k.snap !== undefined) {
    if (!isObj(k.snap)) delete k.snap;
    else for (const f of Object.keys(k.snap)) if (!['peakSpeed', 'brakeTime', 'settleOvershoot'].includes(f) || !(k.snap[f] >= 0)) delete k.snap[f];
  }
  // gestures, pass-through keys, separate focus and easing per channel: anything unusable is dropped, sound data stays as it is
  for (const k of p.keyframes || []) if (isObj(k)) {
    if (k.move !== undefined) {
      if (!isObj(k.move) || !MOVE_TYPES.includes(k.move.type)) delete k.move;
      else {
        const m = k.move, okRef = (r) => typeof r === 'string' || (Array.isArray(r) && r.length === 3 && r.every(Number.isFinite));
        if (!isObj(m.profile) || !PROFILE_TYPES.includes(m.profile.type)) m.profile = { type: 'smooth' };
        if (m.profile.curve !== undefined && !validCurve(m.profile.curve)) { delete m.profile.curve; if (m.profile.type === 'custom') m.profile.type = 'smooth'; }
        for (const f of ['accel', 'brake', 'overshoot', 'settle', 'maxDegPerS', 'maxSpeed']) if (m.profile[f] !== undefined && !(m.profile[f] >= 0)) delete m.profile[f];
        for (const f of ['pivot', 'target']) if (m[f] !== undefined && !okRef(m[f])) delete m[f];
        if (m.aimMode !== undefined && !AIM_MODES.includes(m.aimMode)) delete m.aimMode;
        if (m.sweep !== undefined && !Number.isFinite(m.sweep)) delete m.sweep;
      }
    }
    if (k.through !== undefined && typeof k.through !== 'boolean') delete k.through;
    if (k.ease !== undefined && !isObj(k.ease)) delete k.ease;
    if (k.curve !== undefined && !validCurve(k.curve)) delete k.curve;
    if (k.focusTarget !== undefined && typeof k.focusTarget !== 'string') delete k.focusTarget;
  }
  for (const f of ['actions', 'stills', 'poses', 'checkpoints']) if (p[f] !== undefined && !Array.isArray(p[f])) delete p[f];
  if (p.actions && !p.actions.every(a => isObj(a) && ACTION_KINDS.includes(a.action) && typeof a.object === 'string' && Number.isFinite(a.t0))) p.actions = p.actions.filter(a => isObj(a) && ACTION_KINDS.includes(a.action) && typeof a.object === 'string' && Number.isFinite(a.t0));
  if (p.stills && !p.stills.every(s => isObj(s) && typeof s.name === 'string')) p.stills = p.stills.filter(s => isObj(s) && typeof s.name === 'string');
  if (p.poses && !p.poses.every(s => isObj(s) && typeof s.name === 'string' && Array.isArray(s.pos) && Array.isArray(s.aim))) p.poses = p.poses.filter(s => isObj(s) && typeof s.name === 'string' && Array.isArray(s.pos) && Array.isArray(s.aim));
  if (p.loop !== undefined && typeof p.loop !== 'boolean') p.loop = Boolean(p.loop);
  if (p.rigLimits !== undefined) {
    if (!isObj(p.rigLimits)) delete p.rigLimits;
    else for (const k of Object.keys(p.rigLimits)) if (!['maxSpeed', 'maxDegPerS', 'minDist'].includes(k) || !(p.rigLimits[k] > 0)) delete p.rigLimits[k];
  }
  if (p.slowMoIntent !== undefined) p.slowMoIntent = Array.isArray(p.slowMoIntent) ? p.slowMoIntent.filter(s => isObj(s) && Number.isFinite(s.t0) && Number.isFinite(s.t1) && s.t1 > s.t0) : [];
  for (const k of ['cuts', 'timeWarps', 'notes', 'rigRegions', 'objects', 'keyframes']) if (!Array.isArray(p[k])) p[k] = [];
  if (p.markers !== undefined && !Array.isArray(p.markers)) p.markers = [];
  const keep = (k, test) => { if (!p[k].every(test)) p[k] = p[k].filter(test); };
  keep('cuts', c => Number.isFinite(c) && c > 0);   // cuts past the end stay: a shortened take can be made longer again
  if (p.cuts.some((c, i) => i && c <= p.cuts[i - 1])) p.cuts = [...new Set(p.cuts)].sort((a, b) => a - b);
  const span = (o) => isObj(o) && Number.isFinite(o.t0) && Number.isFinite(o.t1) && o.t1 > o.t0;
  keep('timeWarps', span); keep('notes', span); keep('rigRegions', span);
  if (p.markers) keep('markers', m => isObj(m) && Number.isFinite(m.t));
  for (const w of p.timeWarps) { num(w, 'storyScale', 1, v => v >= 0); num(w, 'camScale', 1, v => v >= 0); }
  for (const n of p.notes) if (typeof n.text !== 'string') n.text = String(n.text ?? '');

  keep('objects', isObj);
  const ids = new Set();
  for (const o of p.objects) {
    if (o.id == null || o.id === '' || ids.has(String(o.id))) { let n = 1; while (ids.has(`OBJ_${n}`) || p.objects.some(x => x.id === `OBJ_${n}`)) n++; o.id = `OBJ_${n}`; }
    ids.add(String(o.id));
    if ('sides' in o || 'body' in o || o.kind === 'cove' || o.kind === 'cue' && o.shape) conformObject(o);   // THE SHAPE LAW
    if (!OBJECT_KINDS.includes(o.kind)) o.kind = 'box';
    if (typeof o.name !== 'string') o.name = String(o.name ?? o.id);
    if (o.color !== undefined && !/^#[0-9a-f]{6}$/i.test(o.color)) o.color = o.kind === 'pill' ? '#c96a5b' : '#888888';
    vec(o, 'size', [0.5, 1.8, 0.35]);
    if (o.size.some(v => !(v > 0))) o.size = o.size.map(v => (v > 0 ? v : 0.1));
    vec(o, 'posStart', [0, 0, 0]);
    vec(o, 'posEnd', o.posStart);
    if (o.rotY !== undefined) num(o, 'rotY', 0);
    if (o.shape !== undefined && !CUE_SHAPES.includes(o.shape)) delete o.shape;
    if (o.renderIn !== undefined && !RENDER_IN.includes(o.renderIn)) delete o.renderIn;
    if (o.light !== undefined && !LIGHT_ROLES.includes(o.light)) o.light = 'key';
    if (o.anchor !== undefined && !['base', 'center'].includes(o.anchor)) delete o.anchor;
    if (o.pivot !== undefined && !(o.pivot >= 0 && o.pivot <= 1)) delete o.pivot;
    if (o.model !== undefined && typeof o.model !== 'string') delete o.model;
    for (const k of ['cueStart', 'cueEnd']) if (o[k] !== undefined && !Number.isFinite(o[k])) delete o[k];
    if (o.keyframes !== undefined) repairObjectKeys(o);
    if (o.shots !== undefined && !(Array.isArray(o.shots) && o.shots.length && o.shots.every(n => Number.isInteger(n) && n >= 1))) delete o.shots;
  }

  keep('keyframes', k => isObj(k) && k.t !== null && k.t !== '' && Number.isFinite(Number(k.t)));
  for (const k of p.keyframes) {
    num(k, 't', 0);
    vec(k, 'pos', [2.2, 1.55, 6.2]); vec(k, 'aim', [0, 1.25, 0]);
    num(k, 'lens', 35, positive); num(k, 'aperture', 2.8, positive);
    if (k.roll !== undefined) num(k, 'roll', 0);
    if (k.focusDist != null) num(k, 'focusDist', null, positive);
  }
  if (!p.keyframes.length) p.keyframes.push({ t: 0, pos: [2.2, 1.55, 6.2], aim: [0, 1.25, 0], lens: 35, roll: 0, aperture: 2.8, focusDist: null, easing: 'catmull' });
  if (p.keyframes.some((k, i) => i && k.t < p.keyframes[i - 1].t)) p.keyframes.sort((a, b) => a.t - b.t);
  syncShotSets(p);
  return p;
}

/**
 * Per-shot sets: an object with shots: [2, 5] is there only in shots 2 and 5 (the windows between cuts), so every shot can
 * have its own world. Kept as visible keys marked auto: 'shot', made again from the cuts on every repair.
 */
export function syncShotSets(p) {
  const objs = (p.objects || []).filter(o => o.shots || o.keyframes?.some(k => k.auto === 'shot'));
  if (!objs.length) return p;
  const bounds = [0, ...activeCuts(p).filter(c => c > 0 && c < p.duration), p.duration];
  const story = (t) => +evaluateClocks(p, t).storyT.toFixed(4);
  for (const o of objs) {
    const own = (o.keyframes || []).filter(k => k.auto !== 'shot');
    if (!o.shots) { if (own.length) o.keyframes = own; else delete o.keyframes; continue; }
    const on = new Set(o.shots), auto = [];
    for (let i = 0; i < bounds.length - 1; i++) {
      const was = i > 0 && on.has(i), is = on.has(i + 1);
      if (i === 0 || was !== is) auto.push({ t: story(bounds[i]), visible: is, auto: 'shot' });
    }
    o.keyframes = [...own.filter(k => !auto.some(a => Math.abs(a.t - k.t) < 1e-4 && k.visible !== undefined && !k.pos && !k.rot && k.scale === undefined)), ...auto].sort((a, b) => a.t - b.t);
  }
  return p;
}

/** Object keys with a missing time or unusable values never reach the engine. Sound keys stay untouched. */
function repairObjectKeys(o) {
  if (!Array.isArray(o.keyframes)) { delete o.keyframes; return; }
  const okVec = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
  if (!o.keyframes.every(k => isObj(k) && Number.isFinite(k.t))) o.keyframes = o.keyframes.filter(k => isObj(k) && Number.isFinite(k.t));
  for (const k of o.keyframes) {
    for (const f of ['pos', 'rot']) if (k[f] !== undefined && !okVec(k[f])) delete k[f];
    for (const f of ['scale', 'opacity', 'emission']) if (k[f] !== undefined && !(Number.isFinite(k[f]) && k[f] >= 0)) delete k[f];
    if (k.visible !== undefined && typeof k.visible !== 'boolean') delete k.visible;
    if (k.easing !== undefined && !OBJECT_EASINGS.includes(k.easing)) delete k.easing;
    if (k.ease !== undefined && !isObj(k.ease)) delete k.ease;
    if (k.curve !== undefined && !validCurve(k.curve)) delete k.curve;
  }
  if (o.keyframes.some((k, i) => i && k.t < o.keyframes[i - 1].t)) o.keyframes.sort((a, b) => a.t - b.t);
  if (!o.keyframes.length) delete o.keyframes;
}

/** The camera keys, warps and rig inside [t0, t1], ready to store as a signature move. */
export function captureMoveFrom(project, t0, t1) {
  const last = t1 >= project.duration - 1e-3;
  const region = (project.rigRegions || []).find(r => r.t0 <= t0 + 0.05 && r.t1 > t0 + 0.05);
  return {
    rig: region?.rig || project.rig,
    keyframes: structuredClone(project.keyframes.filter(k => k.t >= t0 - 1e-3 && (last || k.t < t1 - 1e-3))),
    timeWarps: structuredClone((project.timeWarps || []).filter(w => w.t1 > t0 + 1e-3 && w.t0 < t1 - 1e-3)),
  };
}

/** Re-time a saved signature move into [t0, t1] (one shot, or the whole take). Only that window's keys and warps change. */
export function applySavedMoveTo(project, saved, t0, t1) {
  const keys = (saved.keyframes || []).slice().sort((a, b) => a.t - b.t);
  if (!keys.length) throw new Error(`Saved move "${saved.name}" has no camera keys`);
  const s0 = keys[0].t, span = Math.max(1e-3, keys.at(-1).t - s0);
  const r3 = (v) => +v.toFixed(3);
  const len = t1 - t0 - (t1 < project.duration ? 0.02 : 0);   // last key stays on this side of the cut
  const map = (t) => r3(t0 + Math.min(1, Math.max(0, (t - s0) / span)) * len);
  const retimed = keys.map(k => ({ ...structuredClone(k), t: map(k.t) }));
  const last = t1 >= project.duration - 1e-3;
  project.keyframes = project.keyframes.filter(k => k.t < t0 - 1e-3 || (!last && k.t > t1 - 1e-3)).concat(retimed).sort((a, b) => a.t - b.t);
  const warps = (saved.timeWarps || []).filter(w => w.t1 > s0 && w.t0 < s0 + span)
    .map((w, i) => ({ ...structuredClone(w), id: `w_${Math.round(t0 * 1000)}_${i}`, t0: map(w.t0), t1: map(w.t1) })).filter(w => w.t1 - w.t0 > 0.05);
  project.timeWarps = (project.timeWarps || []).filter(w => w.t1 <= t0 + 1e-3 || w.t0 >= t1 - 1e-3).concat(warps).sort((a, b) => a.t0 - b.t0);
  return retimed.length;
}
