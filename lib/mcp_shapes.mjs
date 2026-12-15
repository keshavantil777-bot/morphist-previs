// Morphist Previs — what Claude's tools accept. Every shape is strict: a misspelt or unknown field is an error that names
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

const unit = z.number().min(0).max(1);
/** [x1, y1, x2, y2] like CSS cubic-bezier, or points [[time, progress], …] from [0, 0] to [1, 1]. */
export const curve = z.union([z.array(z.number()).length(4), z.array(z.array(z.number()).length(2)).min(2)]);
const easeValue = z.union([z.enum(['linear', 'ease', 'ease_in', 'ease_out', 'early', 'late']), curve]).optional();
/** Rig names; common other names ("robotic_arm") are understood too. */
const rigName = z.preprocess((v) => (typeof v === 'string' ? ops.rigId(v) : v), z.enum(Object.keys(ops.RIGS)));

// --- objects ---------------------------------------------------------------
export const objectKey = z.object({
  t: z.number().min(0).describe('STORY-clock seconds (= playback without time warps)'),
  pos: vec3.optional().describe('Base of the object [x, y, z] in metres, y = height above the ground'),
  rot: vec3.optional().describe('Degrees [x tilt, y turn, z roll], around the object\'s middle'),
  scale: z.number().positive().optional(),
  visible: z.boolean().optional().describe('Switches exactly at this key'),
  opacity: z.number().min(0).max(1).optional().describe('Effects (kind cue) only'),
  emission: z.number().min(0).optional().describe('Effects only: brightness multiplier'),
  ease: z.object({ pos: easeValue, rot: easeValue, scale: easeValue, opacity: easeValue, emission: easeValue }).strict().optional().describe('Own easing per channel, e.g. {"rot":"linear"}'),
  curve: curve.optional().describe('Only with easing "custom"'),
  easing: z.enum(ops.OBJECT_EASINGS).optional().describe('From this key to the next (default ease). ease_in = only a slow start, ease_out = only a slow stop. hold = stay; slam = accelerate and stop dead on the next key; bounce = fall and bounce; robo_snap = fast whip'),
}).strict();

const objShape = z.object({
  id: z.string().optional().describe('Existing id to update, or new id'),
  kind: z.enum(ops.OBJECT_KINDS).optional().describe('pill (person), box, pillar, cone, vehicle, cylinder, sphere, plane (flat floor), gap (pure black box: the AI fills in smoke, fire, water or a crowd there; never model those), mesh (the user\'s own imported file only), light (marker only, never in exports), cue (a glowing ball or slab for a few frames). THE SHAPE LAW: every object is ONE plain primitive. Never build a person, car, tree or prop out of several objects to make it look real: the AI video model copies that silhouette'),
  name: z.string().optional(),
  color: z.string().optional().describe('Hex colour; pills should use muted basics (e.g. #c96a5b terracotta, #5d7ea3 slate blue)'),
  size: z.array(z.number().min(0)).min(1).max(3).optional().describe('Metres [width, height, depth]. sphere [diameter]; cylinder / pillar / cone [diameter, height]. Effects: sphere [diameter], box = slab [w, h, d]'),
  posStart: vec3.optional().describe('Position at story time 0: the middle of the underside [x, y, z], y = height above the ground'),
  posEnd: vec3.optional().describe('Shorthand for straight, even motion to this point by the end of the take. For anything else use keyframes'),
  rotY: z.number().optional().describe('Yaw in RADIANS (facing dot is local +Z). Keys use rot in degrees'),
  facingDot: z.boolean().optional().describe('pill only'),
  pivot: unit.optional().describe('Height it tips around: 0 = base, 0.5 = middle (default), 1 = top'),
  keyframes: z.array(objectKey).optional().describe('All animation keys of the object (replaces existing ones). Same as studio_set_object_keys'),
  highlight: z.boolean().optional().describe('Show in its own colour instead of grey, also in greybox and as a tint in the depth look. Use it for the product'),
  shape: z.enum(ops.CUE_SHAPES).optional().describe('cue only: sphere (flash) or box (flat glowing slab: portal, wipe)'),
  light: z.enum(ops.LIGHT_ROLES).optional().describe('light only: its role; colour and place go into the prompt\'s lighting line'),
  renderIn: z.enum(ops.RENDER_IN).optional().describe('previz = only in the studio window, export = only in stills and video, both (default)'),
  model: z.string().optional().describe('mesh only: name returned by studio_import_model'),
  cueStart: z.number().optional().describe('Visible from, PLAYBACK seconds. On ordinary objects this is turned into visible keys'),
  cueEnd: z.number().optional().describe('Visible until, PLAYBACK seconds (default: 0.3 s)'),
  keepMotion: z.boolean().optional().describe('When updating posStart only, keep the existing posEnd'),
  shots: z.array(z.number().int().min(1)).nullable().optional().describe('Per-shot sets: the object is there ONLY in these shots (1-based, the windows between cuts), e.g. [3] = a wheel that exists only in shot 3. Give every shot its own world this way instead of one shared scene. null = in every shot again'),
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
  through: z.boolean().optional().describe('true = pass-through point: shapes the path, never stops the camera and has no timing of its own'),
  focusTarget: z.string().nullable().optional().describe('What must be sharp here, independent of the aim: object id or id.part ("bottle", "woman.head"). Focus glides between keys. null removes it'),
  ease: z.object({ pos: easeValue, aim: easeValue, lens: easeValue, roll: easeValue }).strict().optional().describe('Own easing per channel'),
  curve: curve.optional().describe('Only with easing "custom"'),
  allowOverLimit: z.boolean().optional().describe('From this key on the rig limits are only a note (AI-only shots)'),
  pos: vec3.optional().describe('Camera position [x, y, z] in metres'),
  aim: vec3.optional().describe('Point the lens looks at; overridden while a subject is tracked'),
  lens: z.number().min(8).max(300).optional().describe('mm'),
  roll: z.number().optional().describe('degrees'),
  aperture: z.number().min(1.2).max(22).optional().describe('f-stop'),
  focusDist: z.number().nullable().optional().describe('metres, null = automatic'),
  easing: z.enum(['catmull', 'ease', 'robo_snap', 'linear', 'hold', 'ease_in', 'ease_out', 'custom']).optional().describe('From this key to the next. catmull = smooth curve through the keys; ease peaks at 1.9x and robo_snap at 4.2x the average speed of the segment'),
  snap: z.object({
    peakSpeed: z.number().positive().optional().describe('Cruise speed in m/s'),
    brakeTime: z.number().positive().optional().describe('Seconds to brake to a stop at the next key'),
    settleOvershoot: z.number().min(0).max(0.3).optional().describe('Overshoot as a fraction of the distance, then settle back (0.05 = 5 %)'),
  }).strict().optional().describe('Only with robo_snap: plan the whip in real numbers'),
};
export const keyframesShape = {
  mode: z.enum(['upsert', 'replace']).optional().describe('upsert (default) = add or change, every other key stays. replace = these are ALL camera keys of ALL shots, the others are deleted'),
  keyframes: z.array(z.object({ ...cameraKeyShape, t: cameraKeyShape.t.optional() }).strict()).optional().describe('A key without t is a pass-through point of the move it lies next to'),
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
  rig: rigName.optional(),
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
  object: z.string().optional().describe('Slow down only this object; people and camera go on at normal speed (e.g. a bottle that hangs in the air)'),
}).strict();
export const warpsShape = {
  add: z.array(warpShape).optional(), update: z.array(warpShape).optional(), remove: z.array(z.string()).optional(), clear: z.boolean().optional(),
  slowMoIntent: z.array(z.object({
    t0: z.number().min(0), t1: z.number(), factor: z.number().positive().optional().describe('4 = looks 4x slower than life'), text: z.string().optional(),
  }).strict()).optional().describe('Says "this stretch is meant to look like slow motion" in the video prompt WITHOUT changing any clock, for scenes whose keys are already timed slow. Full replacement list'),
};
export const noteShape = z.object({ t0: z.number(), t1: z.number().optional(), text: z.string() }).strict();
export const markerShape = z.object({ t: z.number(), label: z.string().optional(), color: z.string().optional() }).strict();

// --- moves, actions, framing ----------------------------------------------------
const poseRef = z.union([z.string(), z.object({
  pose: z.string().optional().describe('Saved pose, marker or still by name (or how the name begins): "F0030"'), t: z.number().min(0).optional().describe('The camera as it is at this time'),
  pos: vec3.optional(), aim: vec3.optional(), lens: z.number().min(8).max(300).optional(), aperture: z.number().min(1.2).max(22).optional(), roll: z.number().optional(), focusTarget: z.string().optional(),
}).strict()]);
const ref = z.union([z.string(), vec3]);
export const moveShape = {
  type: z.enum(ops.MOVE_TYPES).describe('orbit / arc = round a pivot; push / pull = towards / away from the aim; dolly = forwards; truck = sideways; crane = up; whip_pan = turn on the spot; path = free curve through points'),
  shot: z.number().int().min(1).optional(), t0: z.number().min(0).optional().describe('Start, seconds (default 0 or the shot start)'), t1: z.number().min(0).optional(), duration: z.number().positive().optional().describe('Seconds (instead of t1)'),
  from: poseRef.optional().describe('Start pose: name, { t }, or numbers. Default: where the camera is at t0'), to: poseRef.optional().describe('End pose. Or leave it out and give amount'),
  amount: z.number().optional().describe('Instead of "to": degrees for orbit / arc / whip_pan (right +, left -), metres for the others'),
  around: ref.optional().describe('orbit / arc: object id or point. The camera follows it when it moves. Default: the followed subject'),
  direction: z.enum(['left', 'right', 'clockwise', 'counterclockwise', 'shortest']).optional().describe('left / right = round THAT side of the person (their own left / right hand side); clockwise as seen from above'),
  turns: z.number().int().min(0).max(5).optional().describe('Extra full circles'), endRadius: z.number().positive().optional(), endHeight: z.number().optional(), minRadius: z.number().positive().optional().describe('Never closer than this to the pivot, metres'),
  through: z.array(poseRef).max(12).optional().describe('Points the camera passes without stopping'),
  profile: z.union([z.enum(ops.PROFILE_TYPES), z.object({
    type: z.enum(ops.PROFILE_TYPES).optional(), accel: z.number().positive().optional().describe('Seconds to reach full speed'), brake: z.number().positive().optional().describe('Seconds to brake'),
    overshoot: z.number().min(0).max(0.3).optional().describe('0.04 = swings 4 % past the end pose and settles back'), settle: z.number().positive().optional().describe('Seconds for settling back'), curve: curve.optional(),
    share: z.number().min(0.15).max(1).optional().describe('Part of the move\'s time spent moving; the rest holds still at the end pose (robo_snap 0.6, whip 0.35)'), lead: z.number().min(0).optional().describe('Seconds it holds still before it starts'),
  }).strict()]).optional().describe('ONE speed curve for the whole move. smooth (default); robo_snap = still, hard kick off, hard brake, still; hit_and_settle = the same with a swing past the mark; whip = a very short, violent dash; slow_fast_stop; trapezoid, s_curve, linear, ease_in (keeps accelerating), ease_out, custom'),
  aimAt: ref.optional().describe('Keep looking at this object, part or point'), aimMode: z.enum(['turn', 'look_at', 'path_tangent', 'points']).optional().describe('turn (default) = the look turns evenly from start to end pose; look_at; path_tangent = looks where it flies'),
  ease: z.object({ angle: easeValue, radius: easeValue, height: easeValue }).strict().optional().describe('orbit / arc: e.g. {"radius":"late"} = come closer only at the end'),
  maxDegPerS: z.number().positive().optional().describe('Re-solves the speed to turn no faster than this'), maxSpeed: z.number().positive().optional(), lens: z.number().min(8).max(300).optional().describe('Lens at the end'), aperture: z.number().min(1.2).max(22).optional(), roll: z.number().optional(),
  rig: rigName.optional(), allowOverLimit: z.boolean().optional().describe('AI-only shot: rig limits become a note'), fit: z.boolean().optional().describe('false = do not flatten the speed to the rig limits'),
  clear: z.enum(['move', 'after', 'shot']).optional().describe('Which other camera keys of this shot go: those inside the move (default), also those after it, or all of them'),
  extendTake: z.boolean().optional(), name: z.string().max(40).optional(),
};
const spin = z.object({ axis: z.enum(['x', 'y', 'z', 'end_over_end', 'flat', 'roll']).optional().describe('end_over_end (default for throws) = x, flat = y'), turns: z.number().describe('1 = one full flip, 0.5 = half a turn') }).strict();
const place = z.union([z.string(), z.object({ attach: z.string().optional().describe('A hand: "woman.hand_L"'), point: vec3.optional().describe('Base of the object'), on: z.string().optional().describe('On top of this object') }).strict()]);
export const actionShape = z.object({
  id: z.string().optional().describe('An existing id changes that action'), action: z.enum(ops.ACTION_KINDS), object: z.string().describe('The prop'),
  t0: z.number().min(0).optional().describe('Start, seconds. For a catch: the moment it is in the hand'), t1: z.number().min(0).optional().describe('End (hold, place, hand_off, spin_reveal, float and the rules)'),
  by: z.string().optional().describe('hold / catch: the hand, e.g. "woman.hand_L"'), from: place.optional(), to: place.optional(),
  flightTime: z.number().positive().optional().describe('toss / throw: seconds in the air'), apexHeight: z.number().positive().optional().describe('toss / throw: metres above the release point'),
  spin: spin.optional(), endFacing: z.string().optional().describe('"camera" = label to the lens on arrival; or an object id'), hang: z.number().positive().optional().describe('Seconds it then hangs in mid-air while the camera goes on'),
  pose: vec3.optional().describe('Where the hand holds it, in the person\'s own space: [their left +, height, forwards +] metres'), height: z.number().optional(), amount: z.number().optional(),
  target: z.string().optional(), maxTurnRate: z.number().positive().optional().describe('°/s'), weight: unit.optional(), blend: z.number().min(0).optional(), offset: z.number().optional().describe('Extra degrees'),
}).strict();
export const targetShape = z.object({
  object: z.string().optional().describe('Object id, or id.part: "woman.face", "woman.hand_L", "bottle"'), point: vec3.optional(),
  x: z.number().optional().describe('% from the left edge'), y: z.number().optional().describe('% from the top edge'), heightPct: z.number().positive().optional().describe('How tall the object is, in % of the frame height'),
}).strict();
const range2 = z.union([z.number(), z.array(z.number()).length(2)]);
export const constraintShape = z.object({
  camHeight: range2.optional().describe('Metres above the ground, or [min, max]'), distance: range2.optional(), side: z.enum(ops.SIDES).optional().describe('Which side of the person the camera is on (their own left / right)'),
  mustSeeFace: z.union([z.boolean(), z.string()]).optional(), lens: range2.optional().describe('mm, or [min, max] to let it be solved. Default: keep the lens'), reach: z.string().optional().describe('The prop stays within reach of this hand'),
}).strict();

export const sceneShape = {
  optics: z.object(opticsShape).strict().optional().describe('Same as studio_set_optics (sceneScale, loop, duration, aspect, look, depth range…)'),
  timeWarps: z.object(warpsShape).strict().optional().describe('Same as studio_set_time_warp, including slowMoIntent'),
  objects: z.object(objectsShape).strict().optional().describe('Same as studio_set_objects; objects can carry keyframes'),
  objectKeys: z.array(z.object(objectKeysShape).strict()).optional().describe('Same as studio_set_object_keys, one entry per object'),
  cuts: z.array(z.number()).optional().describe('Full list of hard cuts, playback seconds'),
  camera: z.object(keyframesShape).strict().optional().describe('Same as studio_set_keyframes'),
  move: z.union([z.object(moveShape).strict(), z.array(z.object(moveShape).strict())]).optional().describe('Same as studio_move, one or several'),
  actions: z.array(actionShape).optional().describe('Same as studio_action'),
  rig: z.union([z.object(rigShape).strict(), z.array(z.object(rigShape).strict())]).optional().describe('Same as studio_set_rig_and_shake, one or several'),
  notes: z.array(noteShape).optional().describe('Full replacement list'),
  markers: z.array(markerShape).optional().describe('Full replacement list'),
  fitToRig: z.boolean().optional().describe('Finish with studio_fit_to_rig'),
};
