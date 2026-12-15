// Morphist Previs — the start screen: recent projects with pictures, templates, a real "New project" dialog and the defaults
// every new project starts from. Opening or creating something never touches what was open before.
import { KITS, createStarterScene } from './kits.js';
import { retime } from './retime.js';
import { RIGS, SENSORS, BASIC_PALETTE, repairProject, setDuration } from './presets.js';

const $ = (id) => document.getElementById(id), esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
export const STARTER_CARDS = [
  { id: 'minimal_void', name: 'Empty stage', text: 'One person and nothing else. Build your own.' },
  ...KITS,
  { id: 'alley_chase', name: 'Chase scene', text: 'Someone runs through an alley. 3 shots with bullet time.' },
  { id: 'dialogue_two', name: 'Two people talking', text: 'A conversation, filmed over the shoulder.' },
  { id: 'product_tabletop', name: 'Product video', text: 'A product on a plinth, filmed up close. For ads and loops.' },
  { id: 'product_comp', name: 'Product photo', text: 'One object on a stand, for a picture or an ad.' },
];
const ASPECT_NAMES = { '16:9': '16:9 wide', '9:16': '9:16 phone', '4:5': '4:5 portrait', '1:1': '1:1 square', '21:9': '21:9 cinema', '3:2': '3:2 photo' };
const MODELS = { seedance: 'Seedance 2.5', happywan: 'HappyWan 4.0', image: 'A still picture' }, LOOKS = { hybrid: 'Hybrid (best for AI)', depth: 'Depth', greybox: 'Grey', sketch: 'Sketch' }, GUIDES = { thirds: 'Rule of thirds', golden: 'Golden ratio', cross: 'Centre cross', safe: 'Safe margins', none: 'None' };
const opts = (o, v) => Object.entries(o).map(([k, n]) => `<option value="${esc(k)}"${String(v) === k ? ' selected' : ''}>${esc(n)}</option>`).join('');

/** The scene, rig, lens, look and rules of a project, without its animation. */
export function asTemplate(p0) {
  const p = structuredClone(p0), k = { ...p.keyframes[0], t: 0 }; for (const f of ['move', 'through', 'ease', 'curve', 'snap', 'allowOverLimit']) delete k[f]; k.easing = 'ease'; p.keyframes = [k];
  for (const o of p.objects) { const first = (o.keyframes || []).find(q => q.pos)?.pos || o.posStart; o.posStart = [...first]; o.posEnd = [...first]; delete o.keyframes; }
  p.objects = p.objects.filter(o => !(o.kind === 'cue' && o.cueStart !== undefined)); Object.assign(p, { cuts: [], timeWarps: [], notes: [], markers: [], rigRegions: [] }); for (const f of ['actions', 'stills', 'poses', 'slowMoIntent']) delete p[f];
  return p;
}
/** Settings of the "New project" dialog (or of the preferences) on a fresh scene. */
export function applySettings(p, s) {
  if (s.duration && s.duration !== p.duration) { try { retime(p, { t0: 0, t1: p.duration, newDuration: s.duration }); } catch { /* keep the parts as they are */ } setDuration(p, s.duration); }
  for (const f of ['aspect', 'fps', 'sensor', 'look', 'overlay', 'targetModel']) if (s[f]) p[f] = s[f];
  if (s.rig && RIGS[s.rig] && s.rig !== p.rig) { p.rig = s.rig; p.shake = { ...p.shake, ...RIGS[s.rig].shake }; p.fpvBank = RIGS[s.rig].fpvBank; }
  if (s.scale === 'tabletop') p.sceneScale = 'tabletop'; else if (s.scale === 'human') delete p.sceneScale;
  if (s.lens && p.keyframes[0]) { const k = s.lens / p.keyframes[0].lens; for (const q of p.keyframes) q.lens = +(q.lens * k).toFixed(1); }
  if (s.heroColor) { const o = p.objects.find(x => x.kind === 'pill'); if (o) o.color = s.heroColor; }
  return p;
}

export function initHome(host) {
  let items = [], templates = [];
  const show = (on) => { $('welcome').style.display = on ? 'flex' : 'none'; }, isOpen = () => $('welcome').style.display !== 'none';
  const pane = (id) => { for (const x of ['homeMain', 'homeNew', 'homePrefs']) $(x).hidden = x !== id; document.querySelectorAll('#welcome [data-pane]').forEach(b => b.classList.toggle('active', b.dataset.pane === id)); };
  const profile = () => host.profile() || {}, defaults = () => profile().defaults || {};
  async function refresh() {
    $('btnWelcomeContinue').textContent = `Continue “${host.projectName()}”`;
    [items, templates] = await Promise.all(['/api/projects', '/api/templates'].map(u => fetch(u).then(r => r.json()).then(d => d.items || []).catch(() => [])));
    $('homeRecent').innerHTML = items.filter(i => !i.corrupt).slice(0, 12).map(i => `<button class="starter recent" data-open="${esc(i.name)}"><img loading="lazy" alt="" src="/api/thumbs/${encodeURIComponent(i.name)}?v=${Math.round(i.mtime)}" /><b>${esc(i.name)}</b><span>${i.duration}s · ${esc(i.aspect)} · ${new Date(i.mtime).toLocaleDateString([], { day: 'numeric', month: 'short' })}</span></button>`).join('') || '<p class="hint">Nothing here yet. Your projects appear here by themselves.</p>';
    $('homeRecent').querySelectorAll('img').forEach(im => im.addEventListener('error', () => im.classList.add('missing')));
    $('homeMine').innerHTML = templates.map(t => `<button class="starter" data-template="${esc(t.name)}"><img loading="lazy" alt="" src="/api/thumbs/${encodeURIComponent(t.name)}?template=1&v=${Math.round(t.mtime)}" /><b>${esc(t.name)}</b><span>My template <i class="btn-link danger" data-deltemplate="${esc(t.name)}">Delete</i></span></button>`).join(''); $('homeMineTitle').hidden = $('homeMine').hidden = !templates.length;
    if ($('newTemplate')) $('newTemplate').innerHTML = `<optgroup label="Templates">${STARTER_CARDS.map(s => `<option value="${s.id}">${esc(s.name)}</option>`).join('')}</optgroup>${templates.length ? `<optgroup label="My templates">${templates.map(t => `<option value="mine:${esc(t.name)}">${esc(t.name)}</option>`).join('')}</optgroup>` : ''}`;
  }
  $('welcomeStarters').innerHTML = STARTER_CARDS.map(s => `<button class="starter" data-starter="${s.id}"><img src="starters/${s.id}.jpg" alt="" /><b>${s.name}</b><span>${s.text}</span></button>`).join('');

  const FIELDS = (d, full) => `${full ? `<label class="field"><span>Name</span><input id="newName" type="text" placeholder="my_shot" maxlength="60" /></label><label class="field"><span>Start from</span><select id="newTemplate"></select></label>` : ''}
    <label class="field"><span>Picture shape</span><select data-s="aspect">${opts(ASPECT_NAMES, d.aspect || '16:9')}</select></label>
    ${full ? `<label class="field"><span>Length (seconds)</span><input data-s="duration" type="number" min="1" max="120" step="0.5" placeholder="as in the template" /></label>` : ''}
    <label class="field"><span>Frames per second</span><select data-s="fps">${opts({ 24: '24 (cinema)', 25: '25', 30: '30', 60: '60' }, d.fps || 24)}</select></label>
    ${full ? `<label class="field"><span>Size of the scene</span><select data-s="scale"><option value="">As in the template</option><option value="human">People and places</option><option value="tabletop">Things on a table</option></select></label>` : ''}
    <label class="field"><span>Camera moves like a…</span><select data-s="rig">${full ? '<option value="">As in the template</option>' : ''}${opts(Object.fromEntries(Object.entries(RIGS).map(([k, r]) => [k, r.name])), full ? '' : d.rig || 'gimbal')}</select></label>
    <label class="field"><span>Zoom (lens, mm)</span><input data-s="lens" type="number" min="8" max="300" step="1" ${full ? 'placeholder="as in the template"' : `value="${d.focalLength || 35}"`} /></label>
    ${full ? `<label class="field"><span>Made for</span><select data-s="targetModel">${opts(MODELS, d.targetModel || 'seedance')}</select></label><label class="field"><span>Reference pictures (optional)</span><input id="newStills" type="file" accept="image/png,image/jpeg,image/webp" multiple /></label>` : `
    <label class="field"><span>Camera sensor</span><select data-s="sensor">${opts(Object.fromEntries(Object.entries(SENSORS).map(([k, s]) => [k, s.name])), d.sensor || 'full_frame')}</select></label>
    <label class="field"><span>Look</span><select data-s="look">${opts(LOOKS, d.look || 'hybrid')}</select></label><label class="field"><span>Guide lines</span><select data-s="overlay">${opts(GUIDES, d.overlay || 'thirds')}</select></label>
    <label class="field"><span>Color of the first person</span><select data-s="heroColor">${opts(Object.fromEntries(BASIC_PALETTE.map(c => [c.hex, c.name])), d.heroColor || BASIC_PALETTE[0].hex)}</select></label>
    <label class="field"><span>When Morphist Previs opens</span><select id="prefStart">${opts({ home: 'Show this start screen', resume: 'Go on with the last project' }, profile().startWith || 'home')}</select></label>`}`;
  const read = (root) => Object.fromEntries([...root.querySelectorAll('[data-s]')].filter(e => e.value !== '').map(e => [e.dataset.s, ['fps', 'duration', 'lens'].includes(e.dataset.s) ? Number(e.value) : e.value]));

  async function build(id) {
    if (id.startsWith('mine:')) { const r = await fetch(`/api/templates/${encodeURIComponent(id.slice(5))}`); if (!r.ok) throw new Error('That template could not be read'); return repairProject(await r.json()); }
    return createStarterScene(id);
  }
  /** The defaults of the preferences, for a scene that says nothing about them itself. */
  const fresh = (p) => { const d = defaults(); return applySettings(p, { fps: d.fps, sensor: d.sensor, look: d.look, overlay: d.overlay, ...(p.objects.length < 3 ? { aspect: d.aspect, rig: d.rig, lens: d.rig || d.focalLength !== 35 ? d.focalLength : null, heroColor: d.heroColor } : {}) }); };
  async function create() {
    const b = $('btnNewCreate'); b.disabled = true;
    try {
      const id = $('newTemplate').value, s = read($('homeNew')), p = applySettings(fresh(await build(id)), s); p.name = $('newName').value.trim() || STARTER_CARDS.find(x => x.id === id)?.id || id.replace('mine:', '');
      const files = [...$('newStills').files], stills = [];
      for (const [i, f] of files.entries()) { const r = await host.uploadStill(f); stills.push({ name: f.name.replace(/\.[^.]+$/, '').slice(0, 40), file: r, t: +(files.length < 2 ? 0 : p.duration * i / (files.length - 1)).toFixed(3) }); }
      if (stills.length) p.stills = stills; close(); await host.open(p, `New project "${p.name}"`, 'new');
    } catch (e) { host.toast(e.message, 'warn'); }
    b.disabled = false;
  }
  function openNew(id = null) { $('homeNewFields').innerHTML = FIELDS(defaults(), true); refresh().then(() => { if (id) $('newTemplate').value = id; $('newName').focus(); }); pane('homeNew'); }
  function openPrefs() { $('homePrefFields').innerHTML = FIELDS(defaults(), false); pane('homePrefs'); }
  function close() { show(false); try { localStorage.setItem('framezero_welcomed', '1'); sessionStorage.setItem('framezero_home_seen', '1'); } catch { /* private window */ } }
  function open() { pane('homeMain'); show(true); refresh(); $('btnWelcomeContinue').focus(); }

  $('welcome').addEventListener('click', async (e) => {
    const del = e.target.closest('[data-deltemplate]'); if (del) { e.stopPropagation(); if (del.dataset.armed) { await fetch(`/api/templates/${encodeURIComponent(del.dataset.deltemplate)}`, { method: 'DELETE' }); refresh(); } else { del.dataset.armed = '1'; del.textContent = 'Sure?'; } return; }
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.starter) { close(); host.startFrom(b.dataset.starter, STARTER_CARDS.find(s => s.id === b.dataset.starter).name); }
    else if (b.dataset.open) { close(); host.openSaved(b.dataset.open); }
    else if (b.dataset.template) openNew(`mine:${b.dataset.template}`);
    else if (b.dataset.pane === 'homeNew') openNew(); else if (b.dataset.pane === 'homePrefs') openPrefs(); else if (b.dataset.pane) { pane(b.dataset.pane); refresh(); }
  });
  $('btnWelcomeContinue').addEventListener('click', close);
  $('btnWelcomeProjects').addEventListener('click', () => { close(); host.openProjects(); });
  $('btnNewCreate').addEventListener('click', create);
  $('homeNew').addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); create(); } });
  $('btnPrefsSave').addEventListener('click', async () => {
    const s = read($('homePrefs')), p = structuredClone(profile()); p.startWith = $('prefStart').value; p.defaults = { ...(p.defaults || {}), ...s, focalLength: s.lens || 35 }; delete p.defaults.lens;
    const r = await fetch('/api/profile', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(p) }).catch(() => null); host.toast(r?.ok ? 'Saved. New projects start with these settings' : 'Could not save the settings', r?.ok ? 'ok' : 'warn'); if (r?.ok) { host.setProfile(p); pane('homeMain'); }
  });
  $('btnSaveTemplate').addEventListener('click', async () => {
    const name = host.projectName(), r = await (await fetch(`/api/templates/${encodeURIComponent(name)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...asTemplate(host.project()), name }) })).json().catch(() => ({})); host.toast(r.ok ? `Saved as template “${esc(r.name)}”: the scene, rig, lens and look, without the movement. Find it on the start screen` : 'Could not save the template', r.ok ? 'ok' : 'warn');
  });
  return { open, close, isOpen, openNew: () => { show(true); openNew(); } };
}
