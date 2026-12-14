// FrameZero Studio — invisible reference points on a person, used for framing words, focus and where a prop is carried. NOTHING here
// is ever drawn: a person is one limbless capsule (THE SHAPE LAW). Local space: faces +Z, stands on y = 0, THEIR left is +X.
const RATIO = { eyes: 0.93, head: 0.93, chin: 0.87, neck: 0.85, shoulder: 0.815, chest: 0.72, waist: 0.6, hips: 0.53, knee: 0.28 };
const HEAD_W = 0.095, HEAD_H = 0.135, SHOULDER_W = 0.25;   // fractions of the body height

export function personParts(o) {
  const H = o.size?.[1] || 1.75, sx = SHOULDER_W / 2 * H, y = (f) => f * H;
  return {
    H, armLen: 0.37 * H,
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
