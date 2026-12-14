// FrameZero Studio — reference stills over the final shot: see how close the framing is, mark what should sit where, and let the
// camera be solved for it.
import { matchScore, projectorAt } from './framing.js';
import { anchorPoint } from './actions.js';
import { matchFrame } from './shot_tools.js';

const $ = (id) => document.getElementById(id), esc = (s) => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

export function initReference(host) {
  const s = { on: false, opacity: 0.5, pin: false };
  const still = () => { const l = host.project().stills || [], t = host.currentT(); return l.length ? l.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a)) : null; };
  const targets = (p) => p.objects.filter(o => !['light', 'plane', 'cove'].includes(o.kind)).flatMap(o => (o.kind === 'pill' && o.size[1] > 0.9 ? [[`${o.id}.face`, `${o.name}’s face`], [`${o.id}.hand_L`, `${o.name}’s left hand`], [`${o.id}.hand_R`, `${o.name}’s right hand`]] : [[o.id, o.name]]));
  let sig = '';
  function bar() {
    const p = host.project(), r = still(), list = targets(p), score = r ? matchScore(p, r, host.currentT()) : null, now = [s.on, s.pin, r?.name, r?.t, r?.targets?.length, score, list.length, host.currentT().toFixed(2)].join('|'); if (now === sig) return; sig = now;
    $('btnReference').classList.toggle('active', s.on); $('refBar').style.display = s.on ? '' : 'none'; if (!s.on) return;
    const keep = $('refWhat')?.value; $('refInfo').innerHTML = r ? `<b>${esc(r.name)}</b>${Math.abs(r.t - host.currentT()) > 0.04 ? ` <button class="btn-link" data-ref="go">go to ${r.t.toFixed(2)}s</button>` : ''}${score !== null ? ` <span class="ref-score ${score > 90 ? 'good' : ''}">${score}% match</span>` : ''}` : 'No reference picture yet';
    $('refPins').style.display = r ? '' : 'none'; if (document.activeElement !== $('refWhat')) { $('refWhat').innerHTML = list.map(([k, n]) => `<option value="${esc(k)}">${esc(n)}</option>`).join(''); if (keep && list.some(x => x[0] === keep)) $('refWhat').value = keep; }
    $('refPin').classList.toggle('active', s.pin); $('refMatch').disabled = !r?.targets?.length; $('refClear').style.display = r?.targets?.length ? '' : 'none'; $('refRemove').style.display = r ? '' : 'none';
  }
  function toggle(on = !s.on) { s.on = on; s.pin = false; if (on && !still()) host.toast('Add a picture to compare the shot with. It stays on this computer'); bar(); host.wake(); }
  async function add(file) {
    try { const name = await host.uploadStill(file), p = host.project(), label = file.name.replace(/\.[^.]+$/, '').slice(0, 40); p.stills = [...(p.stills || []).filter(x => x.name !== label), { name: label, file: name, t: +host.currentT().toFixed(3) }].sort((a, b) => a.t - b.t); s.on = true; host.commit(`Pinned the still "${label}"`); bar(); } catch (e) { host.toast(e.message, 'warn'); }
  }
  $('btnReference').addEventListener('click', () => toggle());
  $('refFile').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) add(f); });
  $('refOpacity').addEventListener('input', (e) => { s.opacity = Number(e.target.value); host.wake(); });
  $('refPin').addEventListener('click', () => { s.pin = !s.pin; if (s.pin) host.toast(`Click in the picture where “${$('refWhat').selectedOptions[0]?.textContent}” should be`); bar(); });
  $('refClear').addEventListener('click', () => { const r = still(); delete r.targets; host.commit('Removed the pins'); });
  $('refRemove').addEventListener('click', () => { const p = host.project(), r = still(); p.stills = p.stills.filter(x => x !== r); if (!p.stills.length) delete p.stills; host.commit('Removed the still'); });
  $('refInfo').addEventListener('click', (e) => { if (e.target.dataset.ref === 'go') host.seek(still().t); });
  $('refMatch').addEventListener('click', () => { const r = still(), p = host.project(); host.seek(r.t); host.apply((q) => matchFrame(q, { t: r.t, targets: r.targets, constraints: r.targets.some(t => /\.face$/.test(t.object)) ? { mustSeeFace: r.targets.find(t => /\.face$/.test(t.object)).object.split('.')[0] } : {} }), `Matched "${r.name}"`, (x) => (x.withinTwoPercent ? `The camera now matches “${r.name}”${x.prop ? `. “${p.objects.find(o => o.id === x.prop.id)?.name}” moved a little too` : ''}` : `As close as possible: ${x.worstErrorPct}% off`)); });
  return {
    toggle, isOn: () => s.on, update: bar, add,
    /** A click in the picture while pinning. Returns true when it was used. */
    click(fx, fy) {
      if (!s.on || !s.pin || !still()) return false; const r = still(), id = $('refWhat').value; r.targets = [...(r.targets || []).filter(t => t.object !== id), { object: id, x: +(fx * 100).toFixed(1), y: +(fy * 100).toFixed(1) }]; s.pin = false; host.commit(`Pinned ${$('refWhat').selectedOptions[0].textContent}`); return true;
    },
    draw(ctx, x, y, w, h) {
      if (!s.on) return; const p = host.project(), r = still(); if (!r) return; const img = r.file && host.picture(r.file);
      if (img?.width) { const k = Math.min(w / img.width, h / img.height), iw = img.width * k, ih = img.height * k; ctx.save(); ctx.globalAlpha = s.opacity; ctx.drawImage(img, x + (w - iw) / 2, y + (h - ih) / 2, iw, ih); ctx.restore(); }
      if (!r.targets?.length) return; const proj = projectorAt(p, host.currentT());
      ctx.save(); ctx.font = '600 12px Segoe UI, sans-serif'; ctx.textBaseline = 'middle';
      for (const t of r.targets) {
        const q = [x + t.x / 100 * w, y + t.y / 100 * h], a = t.point || anchorPoint(p, t.object, proj.st.clocks.storyT), n = a && proj(a); ctx.strokeStyle = '#f5c542'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(...q, 9, 0, 7); ctx.moveTo(q[0] - 14, q[1]); ctx.lineTo(q[0] + 14, q[1]); ctx.moveTo(q[0], q[1] - 14); ctx.lineTo(q[0], q[1] + 14); ctx.stroke();
        if (n && n.z > 0) { const m = [x + n.x / 100 * w, y + n.y / 100 * h]; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(...q); ctx.lineTo(...m); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = '#f5c542'; ctx.beginPath(); ctx.arc(...m, 3.5, 0, 7); ctx.fill(); }
        const label = targets(p).find(z => z[0] === t.object)?.[1] || t.object || 'point', tw = ctx.measureText(label).width; ctx.fillStyle = 'rgba(11,13,18,0.8)'; ctx.fillRect(q[0] + 14, q[1] - 20, tw + 8, 17); ctx.fillStyle = '#f5d987'; ctx.fillText(label, q[0] + 18, q[1] - 11);
      }
      ctx.restore();
    },
  };
}
