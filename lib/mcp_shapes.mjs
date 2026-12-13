// FrameZero Studio — what Claude's tools accept. Every shape is strict: a misspelt or unknown field is an error that names
// it. The same shapes serve the single-purpose tools and studio_apply_scene, so both always take the same fields.
import { z } from 'zod';
import * as ops from './studio_ops.mjs';

export const vec3 = z.array(z.number()).length(3);
export const CLOCKS = 'Clocks: PLAYBACK = seconds in the finished video; CAMERA and STORY (objects) run the same until a time warp slows one of them.';

export const rangeShape = {
  shot: z.number().int().min(1).optional().describe('1-based shot index (window between cuts). Overrides t0/t1.'),
  t0: z.number().min(0).optional().describe('Range start in seconds'),
  t1: z.number().min(0).optional().describe('Range end in seconds'),
};

// --- objects ---------------------------------------------------------------
export const objectKey = z.object({
  t: z.number().min(0).describe('STORY-clock seconds (= playback without time warps)'),
  pos: vec3.optional().describe('Base of the object [x, y, z] in metres, y = height above the ground'),
  rot: vec3.optional().describe('Degrees [x tilt, y turn, z roll], around the object\'s middle'),
  scale: z.number().positive().optional(),
  visible: z.boolean().optional().describe('Switches exactly at this key'),
  opacity: z.number().min(0).max(1).optional().describe('Effects (kind cue) only'),
  emission: z.number().min(0).optional().describe('Effects only: brightness multiplier'),
  easing: z.enum(ops.OBJECT_EASINGS).optional().describe('From this key to the next (default ease). hold = stay; slam = accelerate and stop dead on the next key; bounce = fall and bounce; robo_snap = fast whip'),
}).strict();

const objShape = z.object({
  id: z.string().optional().describe('Existing id to update, or new id'),
  kind: z.enum(ops.OBJECT_KINDS).optional().describe('pill (person), box, pillar, cone, vehicle, cylinder (round or with sides), sphere, plane (flat floor), cove (seamless curved studio backdrop, wall on the -Z side), mesh (imported model), light (marker only, never in exports), cue (glowing effect)'),
  name: z.string().optional(),
  color: z.string().optional().describe('Hex colour; pills should use muted basics (e.g. #c96a5b terracotta, #5d7ea3 slate blue)'),
  size: z.array(z.number().min(0)).min(1).max(3).optional().describe('Metres [width, height, depth]. sphere [diameter]; cylinder / pillar / cone [diameter, height]. Effects: ring [start radius, thickness, end radius], burst [spread diameter, spray height, particle size], disc [diameter, thickness], strip / box [w, h, d], cone = light beam [diameter at the bottom, height]'),
  posStart: vec3.optional().describe('Position at story time 0: the middle of the underside [x, y, z], y = height above the ground'),
  posEnd: vec3.optional().describe('Shorthand for straight, even motion to this point by the end of the take. For anything else use keyframes'),
  rotY: z.number().optional().describe('Yaw in RADIANS (facing dot is local +Z). Keys use rot in degrees'),
  facingDot: z.boolean().optional().describe('pill only'),
  keyframes: z.array(objectKey).optional().describe('All animation keys of the object (replaces existing ones). Same as studio_set_object_keys'),
  sides: z.number().int().min(3).max(96).optional().describe('cylinder only: 6 = hexagon, 48 = round'),
  highlight: z.boolean().optional().describe('Show in its own colour instead of grey, also in greybox and as a tint in the depth look. Use it for the product'),
  shape: z.enum(ops.CUE_SHAPES).optional().describe('cue only. ring expands from size[0] to size[2] and burst sprays outwards during cueStart–cueEnd, both fading out by themselves'),
  light: z.enum(ops.LIGHT_ROLES).optional().describe('light only: its role; colour and place go into the prompt\'s lighting line'),
  renderIn: z.enum(ops.RENDER_IN).optional().describe('previz = only in the studio window, export = only in stills and video, both (default)'),
  model: z.string().optional().describe('mesh only: name returned by studio_import_model'),
  cueStart: z.number().optional().describe('Visible from, PLAYBACK seconds. On ordinary objects this is turned into visible keys'),
  cueEnd: z.number().optional().describe('Visible until, PLAYBACK seconds (default: ring / burst 0.6 s, flash 0.3 s; other shapes without times show for the whole take)'),
  keepMotion: z.boolean().optional().describe('When updating posStart only, keep the existing posEnd'),
}).strict();

export const objectsShape = {
  upsert: z.array(objShape).optional(),
  remove: z.array(z.string()).optional(),
  trackedSubject: z.string().nullable().optional().describe('Object id the camera aims at and focuses on in every frame, also while it is animated (null = free aim)'),
};
export const objectKeysShape = {
  id: z.string(),
  keyframes: z.array(objectKey).optional().describe('A field left out of a key keeps the value of the key before it'),
  mode: z.enum(['upsert', 'replace']).optional().describe('upsert (default): add or change; replace: these are all the keys'),
  removeTimes: z.array(z.number()).optional().describe('Keys to delete, done before the upserts'),
};

// --- camera ------------------------------------------------------------------
export const cameraKeyShape = {
  t: z.number().min(0).describe('CAMERA-clock seconds (= playback without time warps)'),
  pos: vec3.optional().describe('Camera position [x, y, z] in metres'),
  aim: vec3.optional().describe('Point the lens looks at; overridden while a subject is tracked'),
  lens: z.number().min(8).max(300).optional().describe('mm'),
  roll: z.number().optional().describe('degrees'),
  aperture: z.number().min(1.2).max(22).optional().describe('f-stop'),
  focusDist: z.number().nullable().optional().describe('metres, null = automatic'),
  easing: z.enum(['catmull', 'ease', 'robo_snap', 'linear', 'hold']).optional().describe('From this key to the next. catmull = smooth curve through the keys; ease peaks at 1.9x and robo_snap at 4.2x the average speed of the segment'),
  snap: z.object({
    peakSpeed: z.number().positive().optional().describe('Cruise speed in m/s'),
    brakeTime: z.number().positive().optional().describe('Seconds to brake to a stop at the next key'),
    settleOvershoot: z.number().min(0).max(0.3).optional().describe('Overshoot as a fraction of the distance, then settle back (0.05 = 5 %)'),
  }).strict().optional().describe('Only with robo_snap: plan the whip in real numbers'),
};
export const keyframesShape = {
  mode: z.enum(['upsert', 'replace']).optional().describe('replace = these are all the camera keys'),
  keyframes: z.array(z.object(cameraKeyShape).strict()).optional(),
  removeTimes: z.array(z.number()).optional().describe('Done first'),
  clearRange: z.array(z.number()).length(2).optional().describe('Remove every key in [from, to], done before the upserts'),
};

// --- picture settings ----------------------------------------------------------
export const opticsShape = {
  ...rangeShape,
  aspect: z.enum(['16:9', '9:16', '21:9', '4:5', '3:2', '1:1']).optional(),
  sensor: z.enum(['full_frame', 'super35', 'medium_format', 'anamorphic_2x']).optional(),
  look: z.enum(['hybrid', 'depth', 'greybox', 'sketch']).optional(),
  shutterAngle: z.number().min(0).max(360).optional(),
  dofEnabled: z.boolean().optional(), autoFocus: z.boolean().optional(), motionBlurPreview: z.boolean().optional(),
  overlay: z.enum(['thirds', 'golden', 'cross', 'safe', 'none']).optional(),
  duration: z.number().min(1).max(120).optional(), fps: z.number().min(1).max(120).optional(),
  sceneScale: z.enum(['human', 'tabletop']).optional().describe('tabletop: products and macro. Closer camera limits, centimetre depth range, small starter sizes'),
  loop: z.boolean().optional().describe('Seamless loop: last camera key = first, with matching speed. The check then also tests the seam'),
  autoNormalizeDepth: z.boolean().optional().describe('true (default) = the white-to-black distance range follows the camera in every frame'),
  depthNear: z.number().positive().optional().describe('Distance in metres that is white. Setting it fixes the range (automatic off)'),
  depthFar: z.number().positive().optional().describe('Distance in metres that is black'),
  lens: z.number().min(8).max(300).optional(), aperture: z.number().min(1.2).max(22).optional(),
  focusDist: z.number().nullable().optional(), roll: z.number().optional(),
};

// --- rig, time, text -------------------------------------------------------------
export const rigShape = {
  ...rangeShape,
  rig: z.string().optional(),
  track: z.string().nullable().optional().describe('With shot or t0/t1: follow this object only in that window; null = free aim there, although trackedSubject is set'),
  shake: z.object({ enabled: z.boolean().optional(), intensity: z.number().optional(), frequency: z.number().optional(), breathing: z.number().optional(), walkBob: z.number().optional(), seed: z.number().optional() }).strict().optional(),
  fpvBank: z.number().min(0).max(1).optional(),
  limits: z.object({
    maxSpeed: z.number().positive().nullable().optional().describe('m/s'),
    maxDegPerS: z.number().positive().nullable().optional().describe('degrees per second'),
    minDist: z.number().positive().nullable().optional().describe('closest distance to the subject, metres'),
  }).strict().nullable().optional().describe('Overrides of the rig limits for this whole project; null removes them'),
  clear: z.boolean().optional().describe('Remove the rig region in that window'),
  clearRegions: z.boolean().optional().describe('Remove all per-shot rig regions'),
};
const warpShape = z.object({
  id: z.string().optional(), name: z.string().optional(),
  preset: z.enum(['bullet_time', 'slow_mo', 'hang_time', 'speed_burst', 'hold_camera']).optional(),
  t0: z.number().optional(), t1: z.number().optional(),
  storyScale: z.number().optional().describe('Subject/story clock speed (0.08 = near-frozen bullet time)'),
  camScale: z.number().optional().describe('Camera clock speed (1 = camera keeps moving)'),
  blend: z.number().optional().describe('Ease in/out seconds'),
}).strict();
export const warpsShape = {
  add: z.array(warpShape).optional(), update: z.array(warpShape).optional(), remove: z.array(z.string()).optional(), clear: z.boolean().optional(),
  slowMoIntent: z.array(z.object({
    t0: z.number().min(0), t1: z.number(), factor: z.number().positive().optional().describe('4 = looks 4x slower than life'), text: z.string().optional(),
  }).strict()).optional().describe('Says "this stretch is meant to look like slow motion" in the video prompt WITHOUT changing any clock, for scenes whose keys are already timed slow. Full replacement list'),
};
export const noteShape = z.object({ t0: z.number(), t1: z.number().optional(), text: z.string() }).strict();
export const markerShape = z.object({ t: z.number(), label: z.string().optional(), color: z.string().optional() }).strict();

export const sceneShape = {
  optics: z.object(opticsShape).strict().optional().describe('Same as studio_set_optics (sceneScale, loop, duration, aspect, look, depth range…)'),
  timeWarps: z.object(warpsShape).strict().optional().describe('Same as studio_set_time_warp, including slowMoIntent'),
  objects: z.object(objectsShape).strict().optional().describe('Same as studio_set_objects; objects can carry keyframes'),
  objectKeys: z.array(z.object(objectKeysShape).strict()).optional().describe('Same as studio_set_object_keys, one entry per object'),
  cuts: z.array(z.number()).optional().describe('Full list of hard cuts, playback seconds'),
  camera: z.object(keyframesShape).strict().optional().describe('Same as studio_set_keyframes'),
  rig: z.union([z.object(rigShape).strict(), z.array(z.object(rigShape).strict())]).optional().describe('Same as studio_set_rig_and_shake, one or several'),
  notes: z.array(noteShape).optional().describe('Full replacement list'),
  markers: z.array(markerShape).optional().describe('Full replacement list'),
  fitToRig: z.boolean().optional().describe('Finish with studio_fit_to_rig'),
};
