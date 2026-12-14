// FrameZero Studio — what changed between two versions of a project, in words. Used to tell Claude what a write removed and to
// stop it from overwriting work the user did in the window since Claude last looked.
const s2 = (t) => `${+Number(t).toFixed(2)}s`;

/** Every separately editable thing of a project: Map(words → JSON). */
export function parts(p) {
  const m = new Map(), put = (name, v) => { let n = name, i = 2; while (m.has(n)) n = `${name} (${i++})`; m.set(n, JSON.stringify(v)); };
  for (const k of p.keyframes || []) put(`camera key at ${s2(k.t)}`, k);
  for (const o of p.objects || []) {
    const { keyframes, ...rest } = o, n = `"${o.id}"`;
    put(`object ${n}`, rest);
    for (const k of keyframes || []) put(`movement key of ${n} at ${s2(k.t)}`, k);
  }
  for (const a of p.actions || []) put(`action ${a.action} of "${a.object}" at ${s2(a.t0)}`, a);
  for (const c of p.cuts || []) put(`cut at ${s2(c)}`, c);
  for (const n of p.notes || []) put(`note "${String(n.text).slice(0, 40)}"`, n);
  for (const x of p.markers || []) put(`marker "${x.label}"`, x);
  for (const w of p.timeWarps || []) put(`speed change "${w.name || w.id}"`, w);
  for (const r of p.rigRegions || []) put(`camera style from ${s2(r.t0)} to ${s2(r.t1)}`, r);
  for (const x of p.stills || []) put(`reference still "${x.name}"`, x);
  for (const x of p.poses || []) put(`saved camera pose "${x.name}"`, x);
  const lists = ['keyframes', 'objects', 'actions', 'cuts', 'notes', 'markers', 'timeWarps', 'rigRegions', 'stills', 'poses'];
  for (const [k, v] of Object.entries(p)) if (!lists.includes(k) && v !== undefined) put(`setting ${k}`, v);
  return m;
}

/** { added, removed, changed }: lists of words. */
export function diffProjects(a, b) {
  const x = parts(a), y = parts(b), out = { added: [], removed: [], changed: [] };
  for (const [n, v] of y) if (!x.has(n)) out.added.push(n); else if (x.get(n) !== v) out.changed.push(n);
  for (const n of x.keys()) if (!y.has(n)) out.removed.push(n);
  return out;
}

/** Things the user touched between `seen` and `live` that going from `live` to `next` would change or remove again. */
export function overwritten(seen, live, next) {
  const u = diffProjects(seen, live), w = diffProjects(live, next), mine = new Set([...w.changed, ...w.removed, ...w.added]);
  return { changes: u, lost: [...u.added, ...u.changed, ...u.removed].filter(n => mine.has(n)) };
}

export const shortList = (list, max = 12) => (list.length > max ? [...list.slice(0, max), `and ${list.length - max} more`] : list);
