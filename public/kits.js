// FrameZero Studio — scene kits: small ready-made sets for common kinds of scenes, from the same plain shapes, with a camera
// move and the rig that suits them. The five older starters live in presets.js.
import { createStarterScene as builtIn, repairProject } from './presets.js';
import { cameraMove, setActions } from './shot_tools.js';

const thing = (id, name, kind, size, pos, more = {}) => ({ id, name, kind, color: '#888888', size, posStart: pos, posEnd: more.to || pos, rotY: 0, ...more, to: undefined });
const person = (id, name, color, pos, more = {}) => thing(id, name, 'pill', [0.45, 1.7, 0.3], pos, { color, facingDot: true, body: 'mannequin', ...more });
const key = (t, pos, aim, lens = 35, more = {}) => ({ t, pos, aim, lens, roll: 0, aperture: 2.8, focusDist: null, easing: 'ease', ...more });
const base = (name, more) => ({ ...builtIn('minimal_void'), name, notes: [], markers: [], cuts: [], timeWarps: [], rigRegions: [], trackedSubject: null, ...more });

const BUILD = {
  person_product() {
    let p = base('person_product', { duration: 5, rig: 'robo_arm', objects: [
      person('woman', 'Woman', '#c96a5b', [0, 0, 0], { size: [0.45, 1.65, 0.3] }),
      thing('product', 'Product', 'cylinder', [0.08, 0.24, 0.08], [0.2, 1.1, 0.4], { color: '#4f7cc9', highlight: true, sides: 24 }),
      thing('table', 'Side table', 'box', [0.6, 0.72, 0.5], [1.15, 0, 0.1]),
      thing('wall', 'Back wall', 'box', [26, 8, 0.2], [4, 0, -3.6]),
    ], keyframes: [key(0, [0.5, 1.35, 2.3], [0, 1.25, 0.1], 40)], notes: [{ t0: 0, t1: 5, text: 'She tosses the product from her right hand to her left and shows it to the camera.' }] });
    p = setActions(p, { actions: [{ action: 'hold', object: 'product', by: 'woman.hand_R', t0: 0 }, { action: 'toss', object: 'product', from: { attach: 'woman.hand_R' }, to: { attach: 'woman.hand_L' }, t0: 1.4, flightTime: 0.5, apexHeight: 0.35, spin: { axis: 'end_over_end', turns: 1 } }, { action: 'face_camera', object: 'product', t0: 2.4 }] }).project;
    return cameraMove(p, { type: 'arc', around: 'woman', amount: 55, direction: 'left', t0: 0, duration: 5, profile: 's_curve', endRadius: 1.95, aimAt: 'woman.chest', name: 'Hero arc' }).project;
  },
  walk_talk() {
    const walk = [0, 0, 8.4];
    return base('walk_and_talk', { duration: 7, rig: 'steadicam', objects: [
      person('anna', 'Anna', '#c96a5b', [-0.4, 0, 0], { to: [-0.4, 0, walk[2]] }), person('ben', 'Ben', '#4f7cc9', [0.4, 0, 0.1], { to: [0.4, 0, walk[2] + 0.1] }),
      thing('wall_L', 'Corridor wall left', 'box', [0.2, 3, 26], [-2, 0, 6]), thing('wall_R', 'Corridor wall right', 'box', [0.2, 3, 26], [2, 0, 6]),
      ...[0, 4, 8, 12].map((z, i) => thing(`door_${i + 1}`, 'Door', 'box', [0.08, 2.1, 0.95], [i % 2 ? 1.88 : -1.88, 0, z + 1])),
    ], keyframes: [key(0, [0.1, 1.5, 3.1], [0, 1.4, 0], 35, { easing: 'linear' }), key(7, [-0.15, 1.5, 3.1 + walk[2]], [0, 1.4, walk[2]], 35)], notes: [{ t0: 0, t1: 7, text: 'Anna and Ben walk and talk, the camera leads them down the corridor.' }] });
  },
  car_road() {
    return base('car_on_road', { duration: 6, rig: 'fpv_drone', trackedSubject: 'car', depthFar: 60, objects: [
      thing('car', 'Car', 'vehicle', [1.85, 1.45, 4.3], [0, 0, 0], { color: '#c96a5b', highlight: true, to: [0, 0, 48] }),
      thing('road', 'Road', 'plane', [9, 0.002, 160], [0, 0.002, 30]), thing('kerb_L', 'Kerb left', 'box', [0.3, 0.16, 160], [4.7, 0, 30]), thing('kerb_R', 'Kerb right', 'box', [0.3, 0.16, 160], [-4.7, 0, 30]),
      ...[0, 1, 2, 3].flatMap(i => [thing(`house_L${i}`, 'Building', 'box', [8, 9 + (i * 5) % 8, 13], [11.5, 0, -8 + i * 24]), thing(`house_R${i}`, 'Building', 'box', [8, 8 + (i * 7) % 9, 13], [-11.5, 0, 4 + i * 24])]),
      ...[0, 1, 2, 3].map(i => thing(`tree_${i}`, 'Tree', 'cone', [1.8, 4.5, 1.8], [-6, 0, -6 + i * 18])),
    ], keyframes: [key(0, [2.6, 1.1, -7.2], [0, 0.8, 0], 28, { easing: 'ease' }), key(3, [2.9, 1.9, 19.5], [0, 0.8, 24], 28, { easing: 'ease' }), key(6, [3.2, 1.2, 55], [0, 0.8, 48], 28)].map((k, i, l) => ({ ...k, easing: 'catmull', aim: l[i].aim })), notes: [{ t0: 0, t1: 6, text: 'The car drives through the city; the camera chases it, comes alongside and overtakes.' }] });
  },
  interior_room() {
    const p = base('interior_room', { duration: 7, rig: 'dolly', trackedSubject: null, objects: [
      person('host', 'Person', '#c96a5b', [0.6, 0, -2.4]),
      thing('wall_back', 'Back wall', 'box', [6, 2.7, 0.15], [0, 0, -4.2]), thing('wall_left', 'Left wall', 'box', [0.15, 2.7, 6], [-3, 0, -1.2]), thing('wall_right', 'Right wall', 'box', [0.15, 2.7, 6], [3, 0, -1.2]),
      thing('door_wall_L', 'Wall beside the door', 'box', [2.4, 2.7, 0.15], [-1.8, 0, 1.8]), thing('door_wall_R', 'Wall beside the door', 'box', [2.4, 2.7, 0.15], [1.8, 0, 1.8]), thing('door_top', 'Wall above the door', 'box', [1.2, 0.55, 0.15], [0, 2.15, 1.8]),
      thing('sofa', 'Sofa', 'box', [1.9, 0.75, 0.85], [-1.7, 0, -2.6]), thing('coffee_table', 'Low table', 'box', [1, 0.4, 0.55], [-1.3, 0, -1.3]), thing('lamp', 'Floor lamp', 'pillar', [0.12, 1.6, 0.12], [2.5, 0, -3.6]), thing('window', 'Window light', 'light', [1.4, 1.2, 0.05], [2.85, 1.2, -1.6], { light: 'key', color: '#fff1dc' }),
    ], keyframes: [key(0, [0, 1.5, 4.6], [0.2, 1.35, -2.4], 28)], notes: [{ t0: 0, t1: 7, text: 'The camera moves through the doorway and discovers the person in the room.' }] });
    return cameraMove(p, { type: 'push', t0: 0, duration: 7, to: { pos: [0.1, 1.45, -0.2], aim: [0.55, 1.4, -2.4], lens: 35 }, profile: 'smooth', name: 'Through the doorway' }).project;
  },
  street_bridge() {
    const p = base('street_bridge', { duration: 6, rig: 'crane', depthFar: 60, objects: [
      person('walker', 'Person', '#c96a5b', [0, 3, 0], {}),
      thing('deck', 'Footbridge', 'box', [2.6, 0.25, 22], [0, 2.75, 0]), thing('rail_L', 'Railing left', 'box', [0.06, 1.05, 22], [1.25, 3, 0]), thing('rail_R', 'Railing right', 'box', [0.06, 1.05, 22], [-1.25, 3, 0]),
      ...[-8, 8].flatMap((z, i) => [thing(`pier_${i}`, 'Bridge pier', 'pillar', [0.6, 2.75, 0.6], [0, 0, z])]),
      thing('road', 'Road', 'plane', [60, 0.002, 8], [0, 0.002, 0]), ...[-9, 9].map((x, i) => thing(`pole_${i}`, 'Street lamp', 'pillar', [0.14, 6, 0.14], [x, 0, 5])),
      ...[-13, -6, 7, 14].map((x, i) => thing(`tree_${i}`, 'Tree', 'cone', [2.2, 5, 2.2], [x, 0, -6.5])), ...[-20, 20].map((x, i) => thing(`block_${i}`, 'Building', 'box', [12, 16, 14], [x, 0, -17])),
    ], keyframes: [key(0, [0.5, 4.3, 3.4], [0, 4.3, 0], 35)], notes: [{ t0: 0, t1: 6, text: 'Close on the person on the footbridge, then the camera rises and shows the street.' }] });
    return cameraMove(p, { type: 'path', t0: 0, duration: 6, to: { pos: [4.4, 7.6, 9.5], aim: [0, 3.6, 0], lens: 28 }, aimAt: 'walker.chest', profile: 'smooth', name: 'Rise and reveal' }).project;
  },
  food_drink() {
    const p = base('food_and_drink', { duration: 6, rig: 'probe_macro', sceneScale: 'tabletop', depthNear: 0.05, depthFar: 2.5, objects: [
      thing('dish', 'Dish', 'cylinder', [0.17, 0.06, 0.17], [0, 0.015, 0], { color: '#c96a5b', highlight: true, sides: 32 }), thing('plate', 'Plate', 'cylinder', [0.27, 0.015, 0.27], [0, 0, 0], { sides: 48 }),
      thing('glass', 'Glass', 'cylinder', [0.07, 0.14, 0.07], [0.22, 0, -0.1], { color: '#4f7cc9', highlight: true, sides: 32 }), thing('counter', 'Counter', 'box', [1.6, 0.04, 0.9], [0, -0.04, -0.1]), thing('backdrop', 'Backdrop', 'cove', [4, 2, 3], [0, -0.04, 0]),
      thing('key_light', 'Key light', 'light', [0.4, 0.4, 0.05], [-0.7, 0.8, -0.4], { light: 'key', color: '#fff1dc' }),
    ], keyframes: [key(0, [-0.3, 0.1, 0.32], [0, 0.05, 0], 50, { aperture: 4 })], notes: [{ t0: 0, t1: 6, text: 'A slow macro slide past the dish, ending on the glass.' }] });
    return cameraMove(p, { type: 'arc', around: 'dish', amount: 60, t0: 0, duration: 6, to: { pos: [0.2, 0.13, 0.36], aim: [0.1, 0.06, -0.04], lens: 45, aperture: 4 }, direction: 'counterclockwise', profile: 'linear', name: 'Macro slide' }).project;
  },
  crowd_event() {
    const crowd = []; for (let r = 0; r < 6; r++) for (let c = 0; c < 7; c++) { const j = Math.sin(r * 12.9 + c * 78.2) * 0.22; crowd.push(thing(`guest_${r}_${c}`, 'Guest', 'pillar', [0.42, 1.62 + j * 0.4, 0.3], [(c - 3) * 1.05 + j, 0, 3.6 + r * 1.05 + j * 0.6])); }
    const p = base('crowd_event', { duration: 7, rig: 'fpv_drone', depthFar: 40, objects: [
      person('performer', 'Performer', '#c96a5b', [0, 0.9, -1.2]), thing('stage', 'Stage', 'box', [8, 0.9, 4], [0, 0, -2]), thing('screen', 'Screen', 'box', [7, 3.6, 0.2], [0, 0.9, -4.3]),
      ...[-4.6, 4.6].map((x, i) => thing(`tower_${i}`, 'Light tower', 'pillar', [0.4, 6, 0.4], [x, 0, -1])), ...crowd,
    ], keyframes: [key(0, [0, 3.2, 14], [0, 2, -1.2], 24)], notes: [{ t0: 0, t1: 7, text: 'The camera flies over the crowd towards the performer on stage.' }] });
    return cameraMove(p, { type: 'path', t0: 0, duration: 7, to: { pos: [1.2, 2.5, 2.2], aim: [0, 2.2, -1.2], lens: 28 }, through: [{ pos: [0.3, 3.4, 8] }], aimAt: 'performer.chest', profile: 'smooth', name: 'Fly over the crowd' }).project;
  },
};

/** For the start screen and Claude. */
export const KITS = [
  { id: 'person_product', name: 'Person with a product', text: 'She tosses it from hand to hand and shows it.', meta: '5 s, robot arm' },
  { id: 'walk_talk', name: 'Walk and talk', text: 'Two people in a corridor, the camera leads.', meta: '7 s, Steadicam' },
  { id: 'car_road', name: 'Car on a road', text: 'A drone chases, passes and looks back.', meta: '6 s, drone' },
  { id: 'interior_room', name: 'Room with a door', text: 'Through the doorway to the person.', meta: '7 s, dolly' },
  { id: 'street_bridge', name: 'Street and footbridge', text: 'Rises from the person to the street.', meta: '6 s, crane' },
  { id: 'food_drink', name: 'Food and drink', text: 'A macro slide past a dish and a glass.', meta: '6 s, close-up lens' },
  { id: 'crowd_event', name: 'Crowd and stage', text: 'Over the crowd to the performer.', meta: '7 s, drone' },
];
/** Any starter: a kit, or one of the five older scenes. */
export const createStarterScene = (id) => (BUILD[id] ? repairProject(JSON.parse(JSON.stringify(BUILD[id]()))) : builtIn(id));
