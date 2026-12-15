// Morphist Previs — per-frame camera data (CSV / TSV, e.g. from a reference analysis) turned into a few camera keys.
// Columns are found by name, case ignored:
//   time: t | time | seconds | sec   — or frame | f (with fps)
//   position: x y z | pos_x pos_y pos_z | cam_x cam_y cam_z  (metres)
//   look: aim_x aim_y aim_z | target_x … | look_x …   — or yaw pitch (degrees; yaw 0 looks along -Z, + turns right)
//   optional: roll (degrees), lens | focal | focal_mm (mm)
// The path is thinned to the keys it needs: a frame is kept only where leaving it out would move the camera more than
// `tolerance` metres or turn it more than 0.7°, so 200 frames of a smooth move become a handful of keys.
const DEG = 180 / Math.PI;
const num = (v) => { const n = Number(String(v).trim()); return Number.isFinite(n) ? n : null; };

export function parseCameraData(text, { fps = 24, scale = 1, offset = [0, 0, 0], startAt = null } = {}) {
  const lines = String(text).split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.startsWith('#'));
  if (lines.length < 3) throw new Error('The camera data needs a header line and at least two rows');
  const sep = lines[0].includes('\t') ? '\t' : lines[0].includes(';') && !lines[0].includes(',') ? ';' : ',';
  const head = lines[0].split(sep).map(h => h.trim().toLowerCase().replace(/[\s()[\]]+/g, '_').replace(/_+$/, ''));
  const col = (...names) => { for (const n of names) { const i = head.indexOf(n); if (i >= 0) return i; } return -1; };
  const trio = (prefixes) => { for (const p of prefixes) { const c = ['x', 'y', 'z'].map(a => col(`${p}${a}`, `${p}_${a}`)); if (c.every(i => i >= 0)) return c; } return null; };
  const tCol = col('t', 'time', 'seconds', 'sec', 'time_s'), fCol = col('frame', 'f', 'frame_number');
  const pos = trio(['', 'pos', 'cam', 'camera', 'position']), aim = trio(['aim', 'target', 'look', 'lookat', 'look_at']);
  const yaw = col('yaw', 'pan', 'yaw_deg'), pitch = col('pitch', 'tilt', 'pitch_deg'), roll = col('roll', 'roll_deg'), lens = col('lens', 'focal', 'focal_mm', 'focal_length', 'lens_mm');
  const missing = [];
  if (tCol < 0 && fCol < 0) missing.push('time column (t, time, seconds or frame)');
  if (!pos) missing.push('position columns (x, y, z)');
  if (!aim && (yaw < 0 || pitch < 0)) missing.push('look direction (aim_x, aim_y, aim_z, or yaw and pitch)');
  if (missing.length) throw new Error(`The camera data has no ${missing.join('; no ')}. Found columns: ${head.join(', ')}`);
  const rows = [];
  for (const line of lines.slice(1)) {
    const c = line.split(sep), get = (i) => (i >= 0 ? num(c[i]) : null);
    const t = tCol >= 0 ? get(tCol) : get(fCol) / fps;
    const p = pos.map(get); if (t == null || p.some(v => v == null)) continue;
    const P = p.map((v, i) => v * scale + offset[i]);
    let A;
    if (aim) { const a = aim.map(get); if (a.some(v => v == null)) continue; A = a.map((v, i) => v * scale + offset[i]); }
    else { const y = get(yaw) / DEG, q = get(pitch) / DEG; A = [P[0] + Math.sin(y) * Math.cos(q), P[1] + Math.sin(q), P[2] - Math.cos(y) * Math.cos(q)]; }
    rows.push({ t: +t.toFixed(4), pos: P, aim: A, ...(roll >= 0 && get(roll) != null ? { roll: get(roll) } : {}), ...(lens >= 0 && get(lens) > 0 ? { lens: get(lens) } : {}) });
  }
  if (rows.length < 2) throw new Error('Fewer than two usable rows in the camera data');
  rows.sort((a, b) => a.t - b.t);
  if (startAt != null) { const t0 = rows[0].t; for (const r of rows) r.t = +(r.t - t0 + startAt).toFixed(4); }   // otherwise the times stay as written
  return rows;
}

const lerp = (a, b, u) => a.map((v, i) => v + (b[i] - v) * u);
const dir = (r) => { const d = r.aim.map((v, i) => v - r.pos[i]), l = Math.hypot(...d) || 1; return d.map(v => v / l); };
const angle = (a, b) => Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1] + a[2] * b[2]))) * DEG;

/** The fewest rows that keep the path within tolerance (Douglas–Peucker in time). */
export function thinCameraRows(rows, tolerance = 0.03, maxAngle = 0.7) {
  const keep = new Set([0, rows.length - 1]);
  const split = (i, j) => {
    let worst = -1, at = -1;
    for (let k = i + 1; k < j; k++) {
      const u = (rows[k].t - rows[i].t) / (rows[j].t - rows[i].t || 1), p = lerp(rows[i].pos, rows[j].pos, u);
      const e = Math.max(Math.hypot(...p.map((v, n) => v - rows[k].pos[n])) / tolerance, angle(dir(rows[k]), lerp(dir(rows[i]), dir(rows[j]), u).map((v, _, a) => v / (Math.hypot(...a) || 1))) / maxAngle,
        rows[k].lens && rows[i].lens ? Math.abs(rows[k].lens - (rows[i].lens + (rows[j].lens - rows[i].lens) * u)) / 1 : 0, rows[k].roll != null && rows[i].roll != null ? Math.abs(rows[k].roll - (rows[i].roll + (rows[j].roll - rows[i].roll) * u)) / 1 : 0);
      if (e > worst) { worst = e; at = k; }
    }
    if (worst > 1) { keep.add(at); split(i, at); split(at, j); }
  };
  split(0, rows.length - 1);
  return [...keep].sort((a, b) => a - b).map(i => rows[i]);
}
