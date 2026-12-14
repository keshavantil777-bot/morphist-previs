// FrameZero Studio — the panel at the top right: everything about the one thing that is picked (a camera move, a camera point,
// a thing in the scene, or what somebody does with it), in plain words. It runs the same operations as Claude's tools.
import { movesOf, limitsFor, rigAt, evaluateCameraAt, runPhysicsAudit } from './camera_engine.js';
import { PROFILE_NAMES, RAMPED, resolveProfile } from './profiles.js';
import { evaluateObject } from './object_engine.js';
import { evaluateClocks } from './clocks.js';
import { ACTION_NAMES, RULES, describeActions, solvedActions, actionProblems } from './actions.js';
import { moveName } from './shot_check.js';
import { cameraMove, applyFix, objfix, setActions, retimeRange, ACTION_FIELDS } from './shot_tools.js';

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]), n2 = (v) => +Number(v).toFixed(2);
const EASES = { catmull: 'Flows through', ease: 'Slow start and stop', ease_in: 'Slow start only', ease_out: 'Slow stop only', linear: 'Constant speed', robo_snap: 'Robot snap', hold: 'Holds still', custom: 'My own curve' };
const CHANNEL_EASES = { '': 'Like the move', linear: 'Evenly', ease: 'Soft both ends', ease_in: 'Slow start', ease_out: 'Slow stop', early: 'Early', late: 'Late' };
const ADDABLE = { hold: 'Hold it', catch: 'Catch it', toss: 'Toss it to the other hand', throw: 'Throw it', hand_off: 'Hand it over', place: 'Put it down', drop: 'Drop it', spin_reveal: 'Spin and show the front', float: 'Float' };

export class Inspector {
  constructor(root, host) {
    this.root = root; this.host = host; this.pick = null; this.sig = '';
    root.addEventListener('change', (e) => { const f = e.target.closest('[data-f]'); if (f) this.change(f.dataset.f, f.type === 'checkbox' ? f.checked : f.type === 'number' ? (f.value === '' ? null : Number(f.value)) : f.value, f); });
    root.addEventListener('click', (e) => { const b = e.target.closest('[data-do]'); if (b) this.act(b.dataset.do, b.dataset.v); });
    root.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) e.target.blur(); });
  }
  /** kind: 'move' (id = start time) | 'key' (time) | 'object' (id) | 'action' (id) | null */
  select(kind, id = null) { this.pick = kind ? { kind, id } : null; this.sig = ''; this.draw(); }
  draw() {
    const p = this.host.project(), live = this.pick?.kind === 'object' ? this.host.currentT().toFixed(2) : '', sig = `${this.host.version()}|${JSON.stringify(this.pick)}|${live}`;
    if (sig === this.sig || this.root.contains(document.activeElement) && document.activeElement.matches('input[type=number], input[type=text]')) return;
    this.sig = sig;
    const html = this.pick ? this[this.pick.kind]?.(p, this.pick.id) : null;
    this.root.style.display = html ? '' : 'none'; if (html && this.root.innerHTML !== html) this.root.innerHTML = html;
  }

  // --- building blocks
  num(f, label, v, unit = '', o = {}) { return `<label class="ins-row"><span>${label}</span><span class="ins-in"><input type="number" data-f="${f}" value="${v ?? ''}" step="${o.step ?? 0.05}" ${o.min !== undefined ? `min="${o.min}"` : ''} ${o.ph ? `placeholder="${o.ph}"` : ''}/><em>${unit}</em></span></label>`; }
  sel(f, label, v, opts) { return `<label class="ins-row"><span>${label}</span><select data-f="${f}">${Object.entries(opts).map(([k, n]) => `<option value="${esc(k)}"${k === String(v ?? '') ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`; }
  chk(f, label, on) { return `<label class="check ins-check"><input type="checkbox" data-f="${f}"${on ? ' checked' : ''}/> ${label}</label>`; }
  btn(d, label, v = '', cls = '') { return `<button class="btn btn-xs ${cls}" data-do="${d}" data-v="${esc(v)}">${label}</button>`; }
  vec(f, label, v) { return `<div class="ins-row ins-vec"><span>${label}</span><span class="xyz">${v.map((x, i) => `<input type="number" step="0.05" data-f="${f}.${i}" value="${+x.toFixed(3)}"/>`).join('')}</span></div>`; }
  head(title, sub) { return `<div class="section-title"><span>${esc(title)}</span></div>${sub ? `<p class="hint">${sub}</p>` : ''}`; }
  hands(p) { return Object.fromEntries(p.objects.filter(o => o.kind === 'pill' && o.size[1] > 0.9).flatMap(o => [[`${o.id}.hand_L`, `${o.name}: left hand`], [`${o.id}.hand_R`, `${o.name}: right hand`]])); }
  things(p, kinds) { return Object.fromEntries(p.objects.filter(o => !['light', 'plane', 'cove'].includes(o.kind) && (!kinds || kinds.includes(o.kind))).map(o => [o.id, o.name])); }

  // --- a camera move
  theMove(p = this.host.project()) { return movesOf(p).find(m => Math.abs(m.key.t - this.pick.id) < 2e-3); }
  move(p) {
    const m = this.theMove(p); if (!m) { this.pick = null; return null; }
    const mv = m.key.move || {}, T = m.end.t - m.key.t, r = resolveProfile(m.compiled.profile, T), rep = (this.host.audit()?.moves || []).find(x => Math.abs(x.t0 - m.key.t) < 0.02), lim = limitsFor(p, rigAt(p, m.key.t + 0.01).rigDef), round = ['orbit', 'arc'].includes(m.compiled.type);
    const pivot = typeof mv.pivot === 'string' ? p.objects.find(o => o.id === mv.pivot)?.name : null, ok = rep?.fits || rep?.overLimitAllowed;
    return this.head(`Camera move: ${moveName(m)}`, `${n2(m.key.t)}–${n2(m.end.t)}s${pivot ? `, around ${esc(pivot)}` : ''}. One movement with one speed curve.`)
      + this.sel('profile', 'Speed', m.compiled.profile.type || 'smooth', PROFILE_NAMES)
      + (RAMPED.includes(r.type) ? this.num('accel', 'Speeds up for', n2(r.accel), 's', { min: 0.02 }) + this.num('brake', 'Brakes for', n2(r.brake), 's', { min: 0.02 }) + this.num('overshoot', 'Swings past the end by', Math.round((r.overshoot || 0) * 100), '%', { step: 1, min: 0 }) : '')
      + this.num('duration', 'Length', n2(T), 's', { min: 0.1 }) + this.chk('together', 'People and things keep step when the length changes', this.together !== false)
      + (round ? this.num('minRadius', 'Never closer than', mv.minRadius ?? '', 'm', { min: 0, ph: '–' }) + this.sel('ease.radius', 'Comes closer', mv.ease?.radius || '', CHANNEL_EASES) : '')
      + this.sel('look', 'Looks', mv.aimMode === 'look_at' && typeof mv.target === 'string' ? mv.target : mv.aimMode === 'path_tangent' ? '*path' : '*turn', { '*turn': 'Turns evenly to the end view', '*path': 'Where it flies', ...Object.fromEntries(Object.entries(this.things(p, ['pill', 'vehicle', 'mesh', 'cylinder', 'box'])).slice(0, 30).map(([k, n]) => [k, `At ${n}`])) })
      + this.num('maxDegPerS', 'Turns at most', m.compiled.profile.maxDegPerS ?? '', '°/s', { step: 10, min: 10, ph: lim.maxDegPerS })
      + (rep ? `<div class="ins-box ${ok ? 'ok' : 'bad'}">Top speed <b>${rep.peakSpeed}</b> of ${lim.maxSpeed} m/s, turns <b>${rep.peakDegPerS}</b> of ${lim.maxDegPerS}°/s.<br>Shortest possible: <b>${rep.minDuration}s</b>.${rep.overLimitAllowed ? '<br>Allowed over the limit (AI shot only).' : ''}${ok ? '' : `<div class="ins-btns">${rep.minDuration > rep.duration ? this.btn('fix', `Make it ${rep.minDuration}s`, 'lengthen', 'btn-primary') + (round ? this.btn('fix', 'Turn less', 'reduce_sweep') : '') : this.btn('fix', 'Flatten the speed', 'soften', 'btn-primary')}${this.btn('fix', 'Allow it (AI only)', 'allow_overlimit')}</div>`}</div>` : '')
      + `<div class="ins-btns">${this.btn('seek', 'Start view', m.key.t)}${this.btn('seek', 'End view', m.end.t)}${round ? this.btn('flip', 'Other way round') : ''}${this.btn('loop', 'Play in a loop')}${this.btn('graph', 'Speed graph')}</div>`;
  }
  // --- a camera point
  key(p, t) {
    const i = p.keyframes.findIndex(k => Math.abs(k.t - t) < 2e-3), k = p.keyframes[i]; if (!k) { this.pick = null; return null; }
    const next = p.keyframes.slice(i + 1).find(q => !q.through), focus = { '': 'By itself', ...Object.fromEntries(Object.entries(this.things(p)).flatMap(([id, n]) => (p.objects.find(o => o.id === id).kind === 'pill' ? [[`${id}.face`, `${n}’s face`]] : [[id, n]]))) };
    return this.head(`Camera point at ${n2(k.t)}s`, k.through ? 'It shapes the path. The camera passes here without stopping.' : 'A view the camera reaches here.')
      + this.chk('through', 'Only shape the path, don’t stop here', k.through) + (k.through || k.move ? '' : this.sel('easing', 'Goes on', k.easing || 'catmull', EASES))
      + this.vec('pos', 'Camera at (m)', k.pos) + this.vec('aim', 'Looks at (m)', k.aim) + this.num('lens', 'Zoom (lens)', k.lens, 'mm', { step: 1, min: 8 }) + this.num('aperture', 'Blur (f-number)', k.aperture ?? 2.8, '', { step: 0.1, min: 1.2 })
      + this.sel('focusTarget', 'Keeps sharp', k.focusTarget || '', k.focusTarget && !focus[k.focusTarget] ? { ...focus, [k.focusTarget]: k.focusTarget } : focus)
      + (next && !k.through ? this.sel('ease.lens', 'Zoom until the next point', k.ease?.lens || '', CHANNEL_EASES) : '')
      + `<div class="ins-btns">${next && !k.move && !k.through ? `${this.btn('make', 'Make one move', 'path', 'btn-primary')}${this.host.roundable() ? this.btn('make', `Circle around ${esc(this.host.roundable().name)}`, 'orbit') : ''}` : ''}${this.btn('pose', 'Remember this view')}</div>`;
  }
  // --- a thing in the scene
  object(p, id) {
    const o = p.objects.find(x => x.id === id); if (!o) { this.pick = null; return null; }
    const s = evaluateObject(o, evaluateClocks(p, this.host.currentT()).storyT, p.duration), person = o.kind === 'pill' && o.size[1] > 0.9, prop = !person && ['cylinder', 'mesh', 'sphere', 'box', 'pill'].includes(o.kind), acts = (p.actions || []).filter(a => a.object === id), has = (r) => acts.some(a => a.action === r), hands = this.hands(p);
    const words = describeActions(p).filter(d => d.object === id), probs = actionProblems(p).filter(x => x.object === id);
    return this.head(o.name, `Now at ${s.pos.map(v => v.toFixed(2)).join(', ')} m, turned ${s.rot.map(v => `${Math.round(v)}°`).join(', ')}${s.visible === false ? ', hidden' : ''}.`)
      + (person ? this.sel('body', 'Figure', o.body || '', { '': 'Plain pill', mannequin: 'Jointed, with arms and hands' }) : '')
      + (prop ? `${words.length ? `<ul class="ins-list">${acts.filter(a => !RULES.includes(a.action)).map(a => `<li><button class="btn-link" data-do="action" data-v="${esc(a.id)}">${n2(a.t0)}s ${ACTION_NAMES[a.action]}</button> <button class="btn-link danger" data-do="delaction" data-v="${esc(a.id)}" title="Delete">✕</button></li>`).join('')}</ul>` : ''}${probs.map(x => `<div class="ins-box bad">${esc(x.text)}</div>`).join('')}
        ${Object.keys(hands).length ? `<div class="ins-add">${this.sel('newAction', 'At the red line', this.newAction || 'catch', ADDABLE)}${['place', 'drop', 'float', 'spin_reveal'].includes(this.newAction) ? '' : this.sel('newHand', 'Hand', this.newHand || Object.keys(hands)[0], hands)}${this.btn('add', 'Add', '', 'btn-primary')}</div>` : '<p class="hint">Add a person to have something caught, thrown or held.</p>'}
        ${this.chk('rule.face_camera', 'Front always towards the camera', has('face_camera'))}${this.chk('rule.keep_upright', 'Stays upright', has('keep_upright'))}${this.chk('rule.idle', 'Sways a little (natural)', has('idle'))}` : '')
      + this.sel('pivot', 'Tips around its', o.pivot === 0 ? '0' : o.pivot === 1 ? '1' : '0.5', { 0: 'base', 0.5: 'middle', 1: 'top' })
      + `<div class="ins-row"><span>Move 5 cm</span><span class="ins-nudge">${[['screen_left', '←'], ['screen_right', '→'], ['up', '↑'], ['down', '↓'], ['toward_camera', 'closer'], ['away_from_camera', 'away']].map(([d, l]) => this.btn('nudge', l, d)).join('')}</span></div>`;
  }
  // --- what somebody does with it
  action(p, id) {
    const a = (p.actions || []).find(x => x.id === id), o = a && p.objects.find(x => x.id === a.object); if (!a) { this.pick = null; return null; }
    const f = ACTION_FIELDS[a.action] || [], hands = this.hands(p), rule = RULES.includes(a.action), words = describeActions(p).find(d => d.object === a.object && Math.abs(d.t0 - a.t0) < 1e-3 && d.action === a.action), sol = solvedActions(p).find(x => x.id === id), place = { ...hands, ...Object.fromEntries(Object.entries(this.things(p, ['box', 'cylinder', 'mesh'])).filter(([k]) => k !== a.object).map(([k, n]) => [`on:${k}`, `On ${n}`])) };
    const toV = a.to?.attach || (a.to?.on ? `on:${a.to.on}` : a.to?.point ? '*point' : ''), prob = actionProblems(p).filter(x => x.action === id);
    return this.head(`${ACTION_NAMES[a.action]}: ${o?.name || a.object}`, words ? esc(words.text) + '.' : '')
      + this.num('t0', a.action === 'catch' ? 'In the hand at' : 'Starts at', n2(a.t0), 's', { min: 0 }) + (f.includes('spin') && rule || ['hold', 'place', 'hand_off', 'spin_reveal', 'float'].includes(a.action) || rule ? this.num('t1', 'Until', a.t1 ?? '', 's', { ph: 'the end' }) : '')
      + (f.includes('by') ? this.sel('by', 'Hand', a.by, hands) : '') + (f.includes('from') && a.action !== 'catch' ? this.sel('from', 'From', a.from?.attach || '', { '': 'Where it is', ...hands }) : '') + (f.includes('to') ? this.sel('to', 'To', toV, { ...(toV === '' ? { '': '…' } : {}), ...(a.to?.point ? { '*point': `A point (${a.to.point.join(', ')})` } : {}), ...place }) : '')
      + (f.includes('flightTime') ? this.num('flightTime', 'In the air for', a.flightTime ?? (sol?.flightTime || ''), 's', { min: 0.1 }) : '') + (f.includes('apexHeight') ? this.num('apexHeight', 'Rises by', a.apexHeight ?? (sol?.apexHeight !== undefined ? n2(sol.apexHeight) : ''), 'm', { min: 0 }) : '')
      + (f.includes('spin') ? this.num('turns', 'Turns round', a.spin?.turns ?? 0, 'times', { step: 0.5 }) + this.sel('axis', 'Turns', a.spin?.axis || 'end_over_end', { end_over_end: 'End over end', flat: 'Flat, like a disc', roll: 'Sideways roll', x: 'End over end (x)', y: 'Flat (y)', z: 'Roll (z)' }) : '') + (f.includes('endFacing') ? this.chk('endFacing', 'Front towards the camera at the end', a.endFacing === 'camera') : '')
      + (f.includes('hang') ? this.num('hang', 'Then hangs in the air', a.hang ?? '', 's', { min: 0, ph: '0' }) : '') + (f.includes('amount') ? this.num('amount', 'Strength', a.amount ?? '', '', { ph: 'normal' }) : '') + (f.includes('maxTurnRate') ? this.num('maxTurnRate', 'Turns at most', a.maxTurnRate ?? '', '°/s', { step: 10, ph: 'free' }) : '')
      + prob.map(x => `<div class="ins-box bad">${esc(x.text)}</div>`).join('') + `<div class="ins-btns">${this.btn('back', 'Back to ' + esc(o?.name || ''), a.object)}${this.btn('delaction', 'Delete', id, 'danger')}</div>`;
  }

  // --- changing things
  change(f, v) {
    const p = this.host.project(), H = this.host, { kind, id } = this.pick || {}; this.sig = '';
    if (kind === 'move') {
      const m = this.theMove(), k = m && p.keyframes.find(q => q.t === m.key.t); if (!k) return; if (f === 'together') { this.together = v; return; }
      const mv = k.move ||= { type: 'path', aimMode: 'points', profile: { type: 'smooth' } }, pr = mv.profile = typeof mv.profile === 'string' ? { type: mv.profile } : mv.profile || {};
      if (f === 'profile') { pr.type = v; for (const q of ['accel', 'brake', 'overshoot', 'settle']) if (!RAMPED.includes(v)) delete pr[q]; if (v !== 'custom') delete pr.curve; else { pr.curve ||= [[0, 0], [0.25, 0.1], [0.5, 0.5], [0.75, 0.9], [1, 1]]; H.graph('progress'); } }
      else if (f === 'overshoot') pr.overshoot = Math.max(0, Math.min(30, v || 0)) / 100; else if (f === 'accel' || f === 'brake') { if (v > 0) pr[f] = v; }
      else if (f === 'maxDegPerS') { if (v > 0) pr.maxDegPerS = v; else delete pr.maxDegPerS; } else if (f === 'minRadius') { if (v > 0) mv.minRadius = v; else delete mv.minRadius; }
      else if (f === 'ease.radius') { mv.ease = { ...(mv.ease || {}) }; if (v) mv.ease.radius = v; else delete mv.ease.radius; if (!Object.keys(mv.ease).length) delete mv.ease; }
      else if (f === 'look') { if (v === '*turn') { mv.aimMode = 'turn'; delete mv.target; } else if (v === '*path') { mv.aimMode = 'path_tangent'; delete mv.target; } else { mv.aimMode = 'look_at'; mv.target = v; } }
      else if (f === 'duration') { if (v > 0.1) H.apply((q) => retimeRange(q, { t0: m.key.t, t1: m.end.t, newDuration: v, scope: this.together === false ? 'camera' : 'all' }), `The move takes ${v}s`); return; }
      H.commit('Changed the camera move'); return;
    }
    if (kind === 'key') {
      const k = p.keyframes.find(q => Math.abs(q.t - id) < 2e-3); if (!k) return; const [g, i] = f.split('.');
      if (f === 'through') { if (v) k.through = true; else delete k.through; } else if (f === 'easing') { k.easing = v; if (v === 'custom') k.curve ||= [0.42, 0, 0.58, 1]; else delete k.curve; } else if (f === 'focusTarget') { if (v) k.focusTarget = v; else delete k.focusTarget; }
      else if (g === 'ease') { k.ease = { ...(k.ease || {}) }; if (v) k.ease[i] = v; else delete k.ease[i]; if (!Object.keys(k.ease).length) delete k.ease; } else if (i !== undefined) { if (Number.isFinite(v)) k[g][+i] = v; } else if (Number.isFinite(v)) k[f] = v;
      H.commit('Changed the camera point'); return;
    }
    if (kind === 'object') {
      const o = p.objects.find(x => x.id === id); if (!o) return; if (f === 'newAction' || f === 'newHand') { this[f] = v; this.draw(); return; }
      if (f.startsWith('rule.')) { const r = f.slice(5), old = (p.actions || []).find(a => a.object === id && a.action === r); H.apply((q) => (v ? setActions(q, { actions: [{ action: r, object: id, t0: 0 }] }) : setActions(q, { remove: [old.id] })), v ? ACTION_NAMES[r] : `No more: ${ACTION_NAMES[r]}`); return; }
      if (f === 'pivot') { H.apply((q) => objfix(q, { object: id, op: 'pivot', pivot: Number(v) }), 'Changed what it tips around'); return; } if (f === 'body') { if (v) o.body = v; else delete o.body; H.rebuild(); H.commit('Changed the figure'); }
      return;
    }
    if (kind === 'action') {
      const a = { ...(p.actions || []).find(x => x.id === id) }, old = { ...a };
      if (f === 'turns') { if (v) a.spin = { axis: a.spin?.axis || 'end_over_end', turns: v }; else delete a.spin; } else if (f === 'axis') a.spin = { turns: a.spin?.turns || 1, axis: v }; else if (f === 'endFacing') { if (v) a.endFacing = 'camera'; else delete a.endFacing; }
      else if (f === 'from') { if (v) a.from = { attach: v }; else delete a.from; } else if (f === 'to') { if (v === '*point') return; a.to = v.startsWith('on:') ? { on: v.slice(3) } : { attach: v }; } else if (v === null || v === '') delete a[f]; else a[f] = v;
      if (f === 'flightTime') delete a.apexHeight; if (f === 'apexHeight') delete a.flightTime;
      H.apply((q) => { const r = setActions(q, { remove: [old.id] }); return setActions(r.project, { actions: [a] }); }, `Changed: ${ACTION_NAMES[a.action]}`);
    }
  }
  act(d, v) {
    const p = this.host.project(), H = this.host, id = this.pick?.id; this.sig = '';
    if (d === 'seek') H.seek(Number(v)); else if (d === 'graph') H.graph('speed'); else if (d === 'loop') { const m = this.theMove(); if (m) H.loop(m.key.t, m.end.t); }
    else if (d === 'fix') H.apply((q) => applyFix(q, { how: v, t: id + 0.01 }), 'Fixed the speed', (r) => r.fixed);
    else if (d === 'flip') { const m = this.theMove(), k = p.keyframes.find(q => q.t === m.key.t), s = m.compiled.sweep; k.move.sweep = +(s - 360 * Math.sign(s || 1)).toFixed(2); H.commit('The other way round'); }
    else if (d === 'make') H.makeMove(id, v); else if (d === 'pose') H.savePose(id);
    else if (d === 'action') { this.select('action', v); H.pickAction(v); } else if (d === 'back') this.select('object', v);
    else if (d === 'delaction') { H.apply((q) => setActions(q, { remove: [v] }), 'Deleted an action'); if (this.pick?.kind === 'action') this.select('object', H.selectedObject()); }
    else if (d === 'nudge') H.apply((q) => objfix(q, { object: id, op: 'nudge', direction: v, amount: 0.05, ...(H.isMoving(id) ? { t: H.currentT() } : {}) }), 'Moved it 5 cm');
    else if (d === 'add') {
      const t0 = +evaluateClocks(p, H.currentT()).storyT.toFixed(3), act = this.newAction || 'catch', hands = Object.keys(this.hands(p)), hand = this.newHand && hands.includes(this.newHand) ? this.newHand : hands[0], other = hand.replace(/_([LR])$/, (_, s) => (s === 'L' ? '_R' : '_L')), o = p.objects.find(x => x.id === id), here = evaluateObject(o, t0, p.duration).pos.map(q => +q.toFixed(2));
      const a = { action: act, object: id, t0, ...(act === 'hold' || act === 'catch' ? { by: hand } : act === 'toss' ? { from: { attach: hand }, to: { attach: other }, apexHeight: 0.35, spin: { axis: 'end_over_end', turns: 1 } } : act === 'throw' ? { from: { attach: hand }, to: { point: [here[0], 1.2, +(here[2] + 1.2).toFixed(2)] }, flightTime: 0.5 } : act === 'hand_off' ? { to: { attach: hand }, t1: +(t0 + 0.5).toFixed(3) } : act === 'place' ? { to: { point: [here[0], 0, here[2]] }, t1: +(t0 + 0.7).toFixed(3) } : act === 'spin_reveal' ? { spin: { axis: 'flat', turns: 1 }, endFacing: 'camera', t1: +(t0 + 0.8).toFixed(3) } : {}) };
      H.apply((q) => setActions(q, { actions: [a] }), `Added: ${ADDABLE[act]}`, (r) => { this.select('action', r.set[0]); H.pickAction(r.set[0]); return null; });
    }
    this.draw();
  }
}
/** Turns points into one move. type: 'path' or 'orbit' (round pivot). */
export function movePoints(project, t0, t1, type, pivot) {
  const inner = project.keyframes.filter(k => k.t > t0 + 1e-3 && k.t < t1 - 1e-3).map(k => ({ pos: k.pos }));
  return cameraMove(project, { type, from: { t: t0 }, to: { t: t1 }, t0, t1, ...(type === 'orbit' ? { around: pivot } : {}), ...(inner.length ? { through: inner } : {}), profile: 'smooth' });
}
export { runPhysicsAudit, evaluateCameraAt };
