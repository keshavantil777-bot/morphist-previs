// Morphist Previs — the checks that understand moves and props: how long a move needs at least, whether the camera flies through
// somebody, whether a prop moves like a hand moves it and stays in that hand, and a suggested fix for everything that is wrong.
// Called by runPhysicsAudit (camera_engine.js).
import { movesOf, evaluateCameraAt, limitsFor, rigAt, isHero } from './camera_engine.js';
import { MOVE_TYPE_NAMES } from './moves.js';
import { evaluateObject, isAnimated, hasObjectKeys, objectPoint, playbackAtStory } from './object_engine.js';
import { actionProblems, heldSpans, solvedActions, handAt } from './actions.js';
import { PROFILE_NAMES } from './profiles.js';
import { evaluateClocks } from './clocks.js';
import { activeCuts } from './presets.js';

const r2 = (v) => +v.toFixed(2), len = (a) => Math.hypot(a[0], a[1], a[2]), sub = (a, b) => a.map((v, i) => v - b[i]);
const HAND = { maxSpeed: 6, maxAccel: 30 };   // what a hand can do with a small prop

export const moveName = (m) => m.key.move?.name || `${MOVE_TYPE_NAMES[m.compiled.type] || 'Move'}${Math.abs(m.compiled.sweep) > 1 && ['orbit', 'arc'].includes(m.compiled.type) ? ` ${Math.round(Math.abs(m.compiled.sweep))}°` : ''}`;

/** One entry per camera gesture: real peaks (from the same 48 Hz samples as the rest of the check) and the shortest time it could take. */
export function movesReport(project, samples) {
  return movesOf(project).map((m) => {
    const t0 = m.key.t, t1 = m.end.t, lim = limitsFor(project, rigAt(project, t0 + 1e-3).rigDef), own = samples.filter(s => s.keyT > t0 - 1e-3 && s.keyT <= t1 + 0.02);
    const spd = Math.max(0, ...own.map(s => s.spd)), rot = Math.max(0, ...own.map(s => Math.max(s.rot, s.spin)));
    const over = spd > lim.maxSpeed || rot > lim.maxDegPerS, p = m.compiled.profile, min = m.compiled.minDuration(p.maxDegPerS ? Math.min(p.maxDegPerS, lim.maxDegPerS) : lim.maxDegPerS, lim.maxSpeed);
    return { t0: r2(t0), t1: r2(t1), shot: m.shot, type: m.compiled.type, name: moveName(m), profile: p.type, duration: r2(t1 - t0), ...(m.compiled.sweep ? { sweepDeg: Math.round(m.compiled.sweep) } : {}),
      peakSpeed: r2(spd), peakDegPerS: Math.round(rot), minDuration: Math.ceil(min * 100 - 1e-6) / 100, fits: !over && m.compiled.fits, throughPoints: m.keys.length - 2,
      ...(m.key.allowOverLimit || m.key.move?.allowOverLimit ? { overLimitAllowed: true } : {}) };
  });
}
export const describeMove = (m) => `${m.name}, ${m.duration}s, ${PROFILE_NAMES[m.profile] || m.profile}: up to ${m.peakSpeed} m/s and ${m.peakDegPerS}°/s`;

/** Is a speed / rotation problem at camera time keyT allowed on purpose? */
export function overAllowed(project, keyT) {
  const ks = [...project.keyframes].sort((a, b) => a.t - b.t), i = ks.findLastIndex(k => k.t <= keyT + 0.02 && !k.through);
  return i >= 0 && Boolean(ks[i].allowOverLimit || ks[i].move?.allowOverLimit);
}

const size = (o) => Math.max(...(o.size || [1]));
const isProp = (o) => !['pill', 'cue', 'light', 'plane', 'gap', 'vehicle', 'cone', 'pillar'].includes(o.kind) && size(o) <= 0.6;

/** Props near people: too violent for a hand, dead still in mid-air, or not in the hand that is meant to hold them. */
export function propChecks(project) {
  const out = [], dur = project.duration, people = (project.objects || []).filter(o => o.kind === 'pill' && (o.size?.[1] || 0) > 0.9);
  for (const b of actionProblems(project)) out.push({ ...b, message: b.text, t: r2(playbackAtStory(project, b.t)) });
  const held = heldSpans(project).map(h => {
    const o = project.objects.find(x => x.id === h.object); let gap = 0;
    for (let t = h.t0 + 0.02; t <= Math.min(h.t1, dur); t += 1 / 24) { const p = objectPoint(o, t, dur, 0.5); gap = Math.max(gap, len(sub(p, handAt(project, h.hand.person, h.hand.side, t)))); }
    return { object: h.object, hand: `${h.hand.person.id}.hand_${h.hand.side}`, t0: r2(playbackAtStory(project, h.t0)), t1: r2(playbackAtStory(project, Math.min(h.t1, dur))), maxGapCm: +(gap * 100).toFixed(1) };
  });
  if (project.sceneScale === 'tabletop' || !people.length) return { details: out, held };
  const acts = solvedActions(project), step = 1 / 48;
  for (const o of project.objects) {
    if (!isProp(o) || !(isAnimated(o) || o.highlight)) continue;
    const S = [];
    for (let t = 0; t <= dur + 1e-6; t += step) { const st = evaluateClocks(project, Math.min(t, dur)).storyT, s = evaluateObject(o, st, dur); S.push({ t, st, p: s.pos, r: s.rot, on: s.visible }); }
    const nearBody = (s, d) => people.some(q => { const a = evaluateObject(q, s.st, dur).pos; return Math.hypot(a[0] - s.p[0], a[2] - s.p[2]) < d && s.p[1] < a[1] + q.size[1] + 1; });
    const solved = (s) => acts.some(a => a.object === o.id && s.st >= a.t0 - 0.25);   // moved by an action: physics is already right
    // too violent: judged per stretch between two keys
    if (hasObjectKeys(o)) {
      const V = S.slice(1).map((s, i) => ({ s, v: sub(s.p, S[i].p).map(x => x / step) })), ks = o.keyframes.filter(k => k.pos);
      let worst = null;
      for (let i = 2; i < V.length; i++) {
        if (solved(V[i].s) || !nearBody(V[i].s, 1.2)) continue;
        const acc = len(sub(V[i].v, V[i - 2].v)) / (2 * step), spd = len(V[i].v), q = Math.max(acc / HAND.maxAccel, spd / HAND.maxSpeed);
        if (q > 1 && (!worst || q > worst.q)) worst = { q, acc, spd, s: V[i].s };
      }
      const j = worst ? ks.findIndex(k => k.t >= worst.s.st - 0.06) : -1;
      if (worst && j > 0) {
        // the whole flight counts, not only the piece between two keys: keys that are passed at speed belong to it
        const pace = (i) => len(sub(ks[i + 1].pos, ks[i].pos)) / Math.max(1e-3, ks[i + 1].t - ks[i].t); let i0 = j - 1, i1 = j;
        while (i0 > 0 && pace(i0 - 1) > 1) i0--; while (i1 < ks.length - 1 && pace(i1) > 1) i1++;
        let d = 0; for (let i = i0; i < i1; i++) d += len(sub(ks[i + 1].pos, ks[i].pos));
        const a = ks[i0], b = ks[i1], took = b.t - a.t, need = Math.max(Math.sqrt(5.77 * d / HAND.maxAccel), 1.875 * d / HAND.maxSpeed, d / 2);
        const longer = need > took * 1.05 ? `give it about ${r2(need)}s` : 'let it slow down into the point (easing "ease"), or make it a throw or catch action';
        out.push({ type: 'prop_too_fast', object: o.name, objectId: o.id, t: r2(worst.s.t), segment: [a.t, b.t], value: r2(worst.spd > HAND.maxSpeed ? worst.spd : worst.acc), limit: worst.spd > HAND.maxSpeed ? HAND.maxSpeed : HAND.maxAccel, unit: worst.spd > HAND.maxSpeed ? 'm/s' : 'm/s²', suggestedSeconds: r2(Math.max(need, took)),
          message: `"${o.name}" covers ${r2(d)}m in ${r2(took)}s and ${worst.spd > HAND.maxSpeed ? `reaches ${worst.spd.toFixed(1)}m/s` : `changes speed at ${worst.acc.toFixed(0)}m/s²`}: no hand moves like that. Suggestion: ${longer}` });
      }
    }
  }
  return { details: out, held };
}

/** Information, not errors: screen direction across cuts, and sizes that look wrong. */
export function shotNotes(project) {
  const notes = [], objs = project.objects || [], people = objs.filter(o => o.kind === 'pill'), cuts = activeCuts(project);
  if (project.sceneScale !== 'tabletop') for (const o of people) if (o.size[1] >= 1 && (o.size[1] < 1.4 || o.size[1] > 2.1)) notes.push({ type: 'scale', object: o.id, text: `"${o.name}" is ${o.size[1]}m tall; grown-ups are 1.5 to 2.0m` });
  for (const o of objs) if (/\b(bottle|can|cup|mug|glass|phone)\b/i.test(o.name || '') && !['pill', 'light', 'cue'].includes(o.kind) && size(o) > 0.5 && size(o) < 3) notes.push({ type: 'scale', object: o.id, text: `"${o.name}" is ${size(o)}m big; check its size` });
  for (const c of cuts) {
    const line = lineOfAction(project, c); if (!line) continue;
    const side = (t) => { const p = evaluateCameraAt(project, t, false).pos, L = lineOfAction(project, t) || line; return (p[0] - L.a[0]) * L.dir[1] - (p[2] - L.a[1]) * L.dir[0]; };
    const a = side(c - 0.02), b = side(c + 0.02);
    if (Math.abs(a) > 0.3 && Math.abs(b) > 0.3 && a * b < 0) notes.push({ type: 'crosses_line', t: r2(c), text: `The cut at ${r2(c)}s jumps across the line of action (${line.what}): left and right swap on screen. Fine if you want that; otherwise keep both cameras on the same side` });
  }
  return notes;
}
/** The line the camera should stay on one side of: between two people, or where a single person faces / walks. Top view. */
export function lineOfAction(project, t) {
  const st = evaluateClocks(project, t).storyT, dur = project.duration, people = (project.objects || []).filter(o => o.kind === 'pill');
  const at = (o, s = st) => evaluateObject(o, s, dur);
  if (people.length >= 2) {
    const a = at(people[0]).pos, b = at(people[1]).pos, l = Math.hypot(b[0] - a[0], b[2] - a[2]); if (l < 0.2) return null;
    return { a: [a[0], a[2]], b: [b[0], b[2]], dir: [(b[0] - a[0]) / l, (b[2] - a[2]) / l], what: `${people[0].name} and ${people[1].name}` };
  }
  const o = people[0] || null; if (!o || o.facingDot === false) return null;
  const s = at(o), y = s.rot[1] * Math.PI / 180, dir = [Math.sin(y), Math.cos(y)];
  return { a: [s.pos[0], s.pos[2]], b: [s.pos[0] + dir[0] * 2, s.pos[2] + dir[1] * 2], dir, what: `the way ${o.name} faces` };
}
export const subjectsOf = (project) => (project.objects || []).filter(isHero);

/** One suggested fix per problem: words for people, tool + args for Claude and the button in the studio. */
export function suggestFix(project, d, moves) {
  const inMove = d.t != null && moves.find(m => d.t >= m.t0 - 0.03 && d.t <= m.t1 + 0.03), seg = d.segment;
  if (['rotation', 'speed', 'image_spin'].includes(d.type)) {
    if (inMove) {
      d.needSeconds = inMove.minDuration;
      if (inMove.minDuration <= inMove.duration) return { text: `The move fits in its ${inMove.duration}s when it keeps under the limit`, tool: 'studio_fix', args: { t: inMove.t0, how: 'soften' } };
      return { text: `The ${inMove.name} needs at least ${inMove.minDuration}s (it has ${inMove.duration}s): make it longer, or allow it for an AI-only shot`, tool: 'studio_fix', args: { t: inMove.t0, how: 'lengthen' }, other: ['reduce_sweep', 'allow_overlimit'] };
    }
    const need = seg ? r2((seg[1] - seg[0]) * d.value / d.limit * 1.03) : null;
    if (need) d.needSeconds = need;
    return { text: `${need ? `This stretch needs about ${need}s (it has ${r2(seg[1] - seg[0])}s). ` : ''}Change the timing, or make it one move with studio_move`, tool: 'studio_fit_to_rig', args: {}, other: ['allow_overlimit'] };
  }
  if (d.type === 'path_through' || d.type === 'camera_inside') {
    // keep the move, its timing and speed: bend the path out beside the thing, on the side the camera already leans to
    const o = (project.objects || []).find(x => x.id === d.objectId) || (project.objects || []).find(x => (x.name || x.id) === d.object), t = d.t ?? 0;
    if (o) {
      const st = evaluateCameraAt(project, t, false), sT = evaluateClocks(project, t).storyT, c = objectPoint(o, sT, project.duration, 0.5);
      const a = evaluateCameraAt(project, Math.max(0, t - 0.1), false).pos, b = evaluateCameraAt(project, Math.min(project.duration, t + 0.1), false).pos;
      let dir = [b[0] - a[0], 0, b[2] - a[2]]; const dl = Math.hypot(dir[0], dir[2]) || 1; dir = [dir[0] / dl, 0, dir[2] / dl];
      let side = [-dir[2], 0, dir[0]]; if ((st.pos[0] - c[0]) * side[0] + (st.pos[2] - c[2]) * side[2] < 0) side = side.map(v => -v);
      const [w, , dd] = o.size || [1, 1, 1], out = Math.hypot(w, dd) / 2 + 0.6;
      const pos = [r2(c[0] + side[0] * out), r2(Math.max(0.2, st.pos[1])), r2(c[2] + side[2] * out)];
      return { text: `Pass beside "${d.object}" instead: one point ${r2(out)}m out to the side bends the path round it and keeps the move's timing and speed. If flying through it is the idea (a gap, a window), ignore this`, tool: 'studio_set_keyframes', args: { keyframes: [{ pos }] } };
    }
    return { text: `Bend the path beside "${d.object}" with one point without a time (studio_set_keyframes)`, tool: 'studio_set_keyframes', args: {} };
  }
  if (d.type === 'subject_colour') return { text: d.unit === 'colour' ? `Mark "${d.object}" highlight` : `Give "${d.object}" a muted colour`, tool: 'studio_set_objects', args: { upsert: [{ id: d.objectId, ...(d.unit === 'colour' ? { highlight: true } : { color: '#5d7ea3' }) }] } };
  if (d.type === 'limits_raised') return { text: 'Put the whole-take limits back to the rig\'s own and raise them only for the fast moment: a faster rig for t0–t1, or allowOverLimit on that one move', tool: 'studio_set_rig_and_shake', args: { limits: { maxSpeed: null, maxDegPerS: null } } };
  if (d.type === 'prop_too_fast') return { text: `Give it ${d.suggestedSeconds}s, or use a throw / catch action`, tool: 'studio_fix', args: { t: d.t, object: d.objectId, how: 'slow_prop' } };
  if (d.type === 'prop_not_in_hand') return { text: 'Move the catch or the person closer, or change the time', tool: 'studio_action', args: { action: 'catch', object: d.object } };
  if (d.type === 'distance') return { text: `Keep the camera at least ${d.limit}m away (minRadius on an orbit), or set rigLimits.minDist for this shot`, tool: 'studio_camfix', args: { op: 'closer', amount: -r2(Math.max(0.05, d.limit - d.value + 0.05)), ...(seg ? { t0: seg[0], t1: seg[1] } : { t: d.t }) } };
  return null;
}
