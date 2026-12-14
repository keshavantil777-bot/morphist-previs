// FrameZero Studio — the three clocks.
//   playback : seconds on the timeline and in the finished video (cuts, notes, markers, cueStart/cueEnd, time warps)
//   camera   : what camera keys run on   (playback time slowed or sped up by camScale)
//   story    : what objects run on        (playback time slowed or sped up by storyScale)
// Without time warps all three are the same.
import { linkProject } from './actions.js';

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const smootherstep = (x) => {
  const u = clamp(x, 0, 1);
  return u * u * u * (u * (6 * u - 15) + 10);
};

// ============================================================================
// 3-Clock Time Warp Engine (Playback -> Story Clock & Camera Clock)
// ============================================================================
const CLOCK_STEP = 1 / 96;
const clockCaches = new Map();   // running integrals on a fixed grid, extended on demand

export function evaluateClocks(project, t) {
  if (project.objects) linkProject(project);
  let warps = project.timeWarps || [];
  if (warps.length && warps.some(w => w.object)) warps = warps.filter(w => !w.object);   // a warp for one object leaves everybody else alone
  if (!warps.length || t <= 0) return { playbackT: Math.max(0, t), storyT: Math.max(0, t), camT: Math.max(0, t), storyScale: 1, camScale: 1 };

  let key = '';
  for (const w of warps) key += `${w.t0},${w.t1},${w.blend},${w.storyScale},${w.camScale};`;
  let c = clockCaches.get(key);
  if (!c) { if (clockCaches.size > 12) clockCaches.delete(clockCaches.keys().next().value); clockCaches.set(key, c = { scaleAt: makeScaleAt(warps.map(w => ({ ...w }))), story: [0], cam: [0] }); }
  const { scaleAt, story, cam } = c;
  const i = Math.floor(t / CLOCK_STEP), area = (a, b, k) => 0.5 * (scaleAt(a, k) + scaleAt(b, k)) * (b - a);
  for (let n = story.length; n <= i; n++) {
    story.push(story[n - 1] + area((n - 1) * CLOCK_STEP, n * CLOCK_STEP, 'storyScale'));
    cam.push(cam[n - 1] + area((n - 1) * CLOCK_STEP, n * CLOCK_STEP, 'camScale'));
  }
  return {
    playbackT: t,
    storyT: story[i] + area(i * CLOCK_STEP, t, 'storyScale'),
    camT: cam[i] + area(i * CLOCK_STEP, t, 'camScale'),
    storyScale: scaleAt(t, 'storyScale'),
    camScale: scaleAt(t, 'camScale'),
  };
}

function makeScaleAt(warps) {
  return (tt, key) => {
    let s = 1.0;
    for (const w of warps) {
      const bl = w.blend ?? 0.25;
      const tgt = w[key] ?? 1.0;
      if (tt >= w.t0 - bl && tt <= w.t1 + bl) {
        if (tt < w.t0) {
          const u = smootherstep((tt - (w.t0 - bl)) / Math.max(bl, 1e-4));
          s *= 1.0 + (tgt - 1.0) * u;
        } else if (tt > w.t1) {
          const u = 1.0 - smootherstep((tt - w.t1) / Math.max(bl, 1e-4));
          s *= 1.0 + (tgt - 1.0) * u;
        } else {
          s *= tgt;
        }
      }
    }
    return Math.max(s, 0.0);
  };
}
