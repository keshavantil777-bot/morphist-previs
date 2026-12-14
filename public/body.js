// FrameZero Studio — where the parts of a person are. The plain pill and the jointed mannequin share these numbers, so "her left
// hand" is the same place for the picture, for a held prop, for the camera check and for Claude. Local space: the person faces +Z,
// stands on y = 0, and THEIR left is +X.
const RATIO = { eyes: 0.93, head: 0.93, chin: 0.87, neck: 0.85, shoulder: 0.815, chest: 0.72, waist: 0.6, hips: 0.53, knee: 0.28 };
export const HEAD_W = 0.095, HEAD_H = 0.135, SHOULDER_W = 0.25;   // fractions of the body height

export function personParts(o) {
  const H = o.size?.[1] || 1.75, sx = SHOULDER_W / 2 * H, y = (f) => f * H;
  return {
    H, armLen: 0.37 * H, upperArm: 0.175 * H, foreArm: 0.195 * H,
    headW: HEAD_W * H, headH: HEAD_H * H, shoulderW: SHOULDER_W * H,
    points: {
      head: [0, y(RATIO.head), 0], face: [0, y(0.92), 0.05 * H], eyes: [0, y(RATIO.eyes), 0.05 * H], neck: [0, y(RATIO.neck), 0], chest: [0, y(RATIO.chest), 0.06 * H],
      waist: [0, y(RATIO.waist), 0], hips: [0, y(RATIO.hips), 0], feet: [0, 0, 0], front: [0, y(RATIO.chest), 0.3 * H], back: [0, y(RATIO.chest), -0.1 * H],
      shoulder_L: [sx, y(RATIO.shoulder), 0], shoulder_R: [-sx, y(RATIO.shoulder), 0],
      rest_L: [sx * 1.25, y(0.47), 0.03 * H], rest_R: [-sx * 1.25, y(0.47), 0.03 * H],          // hands hanging down
      carry_L: [sx * 0.75, y(0.69), 0.24 * H], carry_R: [-sx * 0.75, y(0.69), 0.24 * H],         // hands holding something in front
    },
  };
}
/** Elbow of an arm from shoulder a to hand b (two equal-ish bones, elbow hangs down and back). */
export function elbow(a, b, l1, l2) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], L = Math.min(Math.hypot(...d) || 1e-6, l1 + l2 - 1e-4), k = L / (Math.hypot(...d) || 1e-6), u = d.map(v => v * k / L);
  const x = (l1 * l1 - l2 * l2 + L * L) / (2 * L), h = Math.sqrt(Math.max(0, l1 * l1 - x * x));
  let p = [0, -1, -0.45]; const q = p[0] * u[0] + p[1] * u[1] + p[2] * u[2]; p = p.map((v, i) => v - u[i] * q);
  const n = Math.hypot(...p) || 1;
  return { elbow: a.map((v, i) => v + u[i] * x + p[i] / n * h), hand: a.map((v, i) => v + u[i] * L) };
}
