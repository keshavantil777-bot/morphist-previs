// FrameZero Studio — the friendly shell around the editor: Simple / Pro interface, start screen, help,
// Claude connection panel and camera check. Editing itself lives in app.js.
const $ = (id) => document.getElementById(id);
const store = {   // private windows can refuse storage; the studio must still open
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

const CLAUDE_EXAMPLES = [
  'In FrameZero, make a slow orbit around the person and blur the background.',
  'In FrameZero, create a 10 second chase with 3 shots and bullet time at the end.',
  'In FrameZero, make the camera move calmer and check that a real camera could do it.',
  'In FrameZero, start a product video: the sneaker lifts off the plinth, floats, then slams down with dust.',
  'In FrameZero, save the video and give me the Seedance prompt.',
];

const SHORTCUTS = [
  ['Space', 'Play or pause'], ['K', 'Save the camera position'], ['C', 'Cut to a new shot'], ['Del', 'Delete selected points'],
  ['← →', 'One frame back or forward'], ['↑ ↓', 'Previous or next camera point'], ['Ctrl Z', 'Undo (also Claude’s changes)'], ['Ctrl Shift Z', 'Redo'],
  ['W / E', 'Move or turn in the 3D view'], ['T', 'Aim the camera at the person'], ['M', 'Add a marker'], ['I', 'Photo mode'],
  ['1 2 3', 'Change the views'], ['P', 'Projects'],
  ['G', 'Speed graph'], ['R', 'Reference picture over the shot'], ['F', 'Find the picked thing on the map'], ['Shift F', 'Show the whole timeline'],
  ['Shift drag', 'On the time ruler: loop a part. On the end of that part or of a move: change its length'],
];

/**
 * host: { toast, copyText, escapeHtml, startFrom(starterId, name), openProjects, audit(), timeline }
 * Returns { onServer(on, info), onClaude(info), onAudit(audit), closeAll() } for app.js to report into.
 */
export function initEasyUI(host) {
  // ---------------------------------------------------------------- Simple / Pro
  function setUiMode(mode, save = true) {
    const simple = mode !== 'pro';
    document.body.classList.toggle('simple', simple);
    document.querySelectorAll('#uiModeBtns .seg').forEach(b => {
      const on = (b.dataset.ui === 'simple') === simple;
      b.classList.toggle('active', on); b.setAttribute('aria-pressed', on);
    });
    host.timeline.simple = simple;
    host.timeline.dirty = true;
    if (save) store.set('framezero_ui', simple ? 'simple' : 'pro');
  }
  document.querySelectorAll('#uiModeBtns .seg').forEach(b => b.addEventListener('click', () => setUiMode(b.dataset.ui)));
  setUiMode(store.get('framezero_ui') || 'simple', false);

  // ---------------------------------------------------------------- windows (Esc and a click outside close them)
  const show = (id, on) => { $(id).style.display = on ? 'flex' : 'none'; };
  const isOpen = (id) => $(id).style.display !== 'none';
  const closeWelcome = () => host.home.close();
  function openWelcome() { show('helpModal', false); host.home.open(); }
  function openHelp() { show('helpModal', true); $('btnCloseHelp').focus(); }
  function closeAll() {
    const any = ['welcome', 'helpModal', 'promptModal', 'activityPanel', 'auditPanel'].some(isOpen);
    if (isOpen('welcome')) closeWelcome();
    for (const id of ['helpModal', 'promptModal', 'activityPanel', 'auditPanel']) show(id, false);
    return any;
  }
  for (const id of ['helpModal', 'promptModal']) $(id).addEventListener('pointerdown', (e) => { if (e.target.id === id) closeAll(); });
  window.addEventListener('keydown', (e) => {
    const inWindow = ['welcome', 'helpModal', 'promptModal'].some(isOpen);
    if (e.key === 'Escape' && closeAll()) { e.stopImmediatePropagation(); return; }
    if (inWindow && !e.ctrlKey && !e.metaKey) e.stopImmediatePropagation();   // no editing behind an open window
    else if (e.key === '?' && !/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) openHelp();
  }, true);

  // ---------------------------------------------------------------- help
  $('helpBody').innerHTML = `
    <ol>
      <li><b>Scene.</b> Add people, walls and trees. Drag them on the map, or pick one and type where it starts and ends.</li>
      <li><b>Camera.</b> Click a camera move. To change it, move the red line on the timeline and drag in the final shot. Every change is remembered as a camera point.</li>
      <li><b>Export.</b> Save a picture, a video or a storyboard, or press “Get AI prompt” for the matching text.</li>
    </ol>
    <p style="margin-bottom:18px;">Your work saves by itself. If something goes wrong, press Ctrl Z. Buttons explain themselves when you hold the mouse over them.</p>
    <h2>Keyboard shortcuts</h2>
    <dl>${SHORTCUTS.map(([k, t]) => `<dt>${k}</dt><dd>${t}</dd>`).join('')}</dl>`;
  $('btnHelp').addEventListener('click', openHelp);
  $('btnCloseHelp').addEventListener('click', () => show('helpModal', false));
  $('btnHelpWelcome').addEventListener('click', openWelcome);

  // ---------------------------------------------------------------- Claude
  let claude = null, serverOn = false, working = false;
  for (const text of CLAUDE_EXAMPLES) {
    const b = document.createElement('button');
    b.textContent = text;
    b.addEventListener('click', () => host.copyText(text, 'Copied. Paste it in a Claude chat'));
    $('claudeExamples').appendChild(b);
  }
  function drawClaude(error = '') {
    const b = $('mcpBadge');
    const [cls, txt] = !serverOn ? ['off', 'Studio offline'] : working ? ['live', 'Claude: working…'] : !claude ? ['live', 'Claude']
      : claude.connected ? ['live', 'Claude connected'] : ['idle', 'Connect Claude'];
    b.className = `mcp-badge ${cls}${b.classList.contains('pulse') ? ' pulse' : ''}`;
    b.textContent = txt;
    const row = (ok, t) => `<div class="row${ok ? ' ok' : ''}"><i></i><span>${t}</span></div>`;
    let html = '';
    if (!serverOn) html = row(false, 'The studio is not running. Open “FrameZero Studio” from the desktop again; this window then reconnects by itself.');
    else if (claude) {
      if (claude.desktop.found) html += row(claude.desktop.connected, claude.desktop.connected ? 'Added to the Claude app' : 'Not added to the Claude app yet');
      if (claude.code.found) html += row(claude.code.connected, claude.code.connected ? 'Added to Claude Code' : 'Not added to Claude Code yet');
      if (!claude.desktop.found && !claude.code.found) html += row(false, 'Claude was not found on this computer. Install the Claude app from claude.ai/download, then press Connect.');
      if (claude.mcpSeenAt) html += row(true, `Claude last used the studio at ${new Date(claude.mcpSeenAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
      else if (claude.connected) html += '<div class="note">Claude has not used the studio yet. If you just connected it, quit Claude completely and open it again, then start a new chat.</div>';
      const err = error || claude.desktop.error || claude.code.error;
      if (err) html += `<div class="err">${host.escapeHtml(err)}</div>`;
    }
    $('claudeState').innerHTML = html;
    $('btnClaudeConnect').style.display = serverOn && claude && (!claude.connected || (claude.desktop.found && !claude.desktop.connected) || (claude.code.found && !claude.code.connected)) ? '' : 'none';
    $('btnClaudeOff').style.display = serverOn && claude?.connected ? '' : 'none';
  }
  async function refreshClaude() {
    try { claude = await (await fetch('/api/claude')).json(); } catch { /* offline: shown by the badge */ }
    drawClaude();
  }
  async function changeClaude(action) {
    const b = $('btnClaudeConnect'), off = $('btnClaudeOff');
    b.disabled = off.disabled = true; b.textContent = 'Working…';
    let error = '';
    try {
      const d = await (await fetch('/api/claude', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action }) })).json();
      if (d.desktop) claude = d;
      error = (d.errors || []).join(' · ') || d.error || '';
      if (d.ok && action === 'disconnect') host.toast('Claude is disconnected', 'ok');
    } catch { error = 'The studio did not answer. Try again.'; }
    b.disabled = off.disabled = false; b.textContent = 'Connect Claude';
    drawClaude(error);
  }
  $('btnClaudeConnect').addEventListener('click', () => changeClaude('connect'));
  $('btnClaudeOff').addEventListener('click', () => changeClaude('disconnect'));
  $('mcpBadge').addEventListener('click', () => { show('auditPanel', false); const on = !isOpen('activityPanel'); show('activityPanel', on); if (on) refreshClaude(); });
  $('btnCloseActivity').addEventListener('click', () => show('activityPanel', false));

  // ---------------------------------------------------------------- camera check
  let audit = null;
  /** The check speaks in limits and units; say what to do about it instead. */
  const plain = (t) => t.replace(/ at [\d.]+s( \((between|at) .*\))?$/, '')
    .replace(/^Shot (\d+) is ([\d.]+)s \(<0\.7s too short\)/, 'Shot $1 lasts only $2 s, too short to see. Make it longer.')
    .replace(/^Shot (\d+) is ([\d.]+)s \(<2\.0s.*/, 'Shot $1 lasts $2 s. AI video tools do better with 2 s or more.')
    .replace(/^Rotation (\d+)°\/s exceeds (.+) limit \((\d+)°\/s\)/, 'The camera turns too fast for “$2” ($1° per second, the limit is $3°). Give the move more time.')
    .replace(/^Speed ([\d.]+)m\/s exceeds (.+) limit \(([\d.]+)m\/s\)/, 'The camera travels too fast for “$2” ($1 m per second, the limit is $3). Give the move more time.')
    .replace(/^Min subject distance ([\d.]+)m < (.+) min ([\d.]+)m/, 'The camera comes closer ($1 m) than “$2” can ($3 m). Move it back a little.')
    .replace(/^Passing over the subject turns the picture (\d+)°\/s.*/, 'Passing straight above turns the whole picture too fast ($1° per second). Give that part more time.')
    .replace(/^(?:Shot (\d+): )?the camera flies through "(.+)"/, 'The camera flies straight through “$2”. Let it go around.')
    .replace(/^"(.+)" covers ([\d.]+)m in ([\d.]+)s and .*/, '“$1” travels $2 m in $3 s. No hand moves that fast, it would look wrong.')
    .replace(/^"(.+)" hangs perfectly still.*/, '“$1” hangs perfectly still. Real hands always move a little.')
    .replace(/^Loop seam: /, 'The end does not flow into the start: ').replace(/;/g, ',')
    .replace(/with the subject hidden/, 'with the main subject hidden').replace(/(^|: )subject hidden behind/, '$1the main subject is hidden behind')
    .replace(/: (\d+) words in ([\d.]+)s \(.*\)/, ': $1 words in $2 s is faster than people talk. Give it more time or fewer words.');
  const FIX_NAMES = { lengthen: 'Give it more time', reduce_sweep: 'Turn less', soften: 'Flatten the speed', allow_overlimit: 'Allow it (AI only)', slow_prop: 'Slow it down', idle: 'Let it sway a little' };
  const fixes = (d, i) => { const f = d.fix; if (!f) return ''; const list = f.tool === 'studio_fix' ? [f.args.how, ...(f.other || [])] : f.tool === 'studio_move' && f.args.around ? ['around'] : f.other || []; return list.length ? `<div class="audit-fix">${list.map(h => `<button class="btn btn-xs" data-fix="${h}" data-i="${i}">${h === 'around' ? 'Go around it' : FIX_NAMES[h] || h}</button>`).join('')}</div>` : ''; };
  function drawAudit() {
    if (!audit) return;
    const b = $('auditBadge'), n = audit.issues.length;
    b.className = `audit-badge ${audit.pass ? 'pass' : 'warn'}`;
    b.textContent = audit.pass ? 'Camera OK' : `${n} camera note${n === 1 ? '' : 's'}`;
    if (!isOpen('auditPanel')) return;
    $('auditBody').innerHTML = (audit.pass
      ? '<p>A real camera could make this move, and the person stays visible.</p>'
      : `<p>You can still save everything. These are the spots a real camera crew would struggle with:</p><ul class="audit-list">${audit.details.map((d, i) => `<li${Number.isFinite(d.t) ? ` data-seek="${+d.t}"` : ''}>${host.escapeHtml(plain(d.message))}${Number.isFinite(d.t) ? ` <button class="btn-link" data-seek="${+d.t}">Show second ${(+d.t).toFixed(1)}</button>` : ''}${fixes(d, i)}</li>`).join('')}</ul>${audit.details.some(d => ['rotation', 'speed', 'image_spin'].includes(d.type)) ? '<button id="btnFitRig" class="btn btn-primary btn-sm" title="Keeps every camera position and only changes the timing">Fix the speed for me</button>' : '<p>Giving the move more time, or choosing it again from “2 Camera”, usually fixes it.</p>'}`)
      + `<p style="color:var(--muted);margin-top:8px;">Fastest turn ${audit.maxRot}° per second, top speed ${audit.maxSpeed} m per second${audit.minDist != null ? `, closest distance ${audit.minDist} m` : ''}.</p>`;
  }
  $('auditBadge').addEventListener('click', () => { show('activityPanel', false); show('auditPanel', !isOpen('auditPanel')); drawAudit(); });
  $('auditBody').addEventListener('click', (e) => {
    if (e.target.dataset.fix) host.fixIssue(audit.details[+e.target.dataset.i], e.target.dataset.fix);
    else if (e.target.id === 'btnFitRig') host.toast(host.fitRig(), 'ok');
    else if (e.target.dataset.seek) host.seek(+e.target.dataset.seek);
  });
  // hovering a note already shows the moment it is about
  $('auditBody').addEventListener('pointerover', (e) => { const li = e.target.closest('li[data-seek]'); if (li && !li.contains(e.relatedTarget)) host.seek(+li.dataset.seek); });
  $('btnCloseAudit').addEventListener('click', () => show('auditPanel', false));

  // ---------------------------------------------------------------- saved files
  $('btnOpenExports').addEventListener('click', async () => {
    try { if (!(await (await fetch('/api/open-exports', { method: 'POST' })).json()).ok) throw new Error(); }
    catch { host.toast('Could not open the folder. Your files are in the “exports” folder inside framezero-studio', 'warn'); }
  });

  let workTimer = null;
  return {
    closeAll,
    audit: () => audit,
    onAudit(a) { audit = a; drawAudit(); },
    onServer(on) {
      const changed = on !== serverOn;
      serverOn = on;
      if (changed && on) refreshClaude(); else if (changed) drawClaude();
    },
    onClaudeInfo(info) {
      const addedNow = info.connected && claude && !claude.connected;
      claude = info; drawClaude();
      if (addedNow) host.toast('FrameZero was added to Claude. Restart the Claude app once to finish', 'ok');
    },
    onClaudeWork() {
      working = true;
      if (claude) claude.mcpSeenAt = Date.now();
      drawClaude();
      clearTimeout(workTimer);
      workTimer = setTimeout(() => { working = false; drawClaude(); }, 2500);
    },
    /** The start screen comes first, unless the settings say otherwise or this window only reloaded itself. */
    maybeWelcome(startWith) { let seen = null; try { seen = sessionStorage.getItem('framezero_home_seen'); } catch { /* private window */ } if (!store.get('framezero_welcomed') || (startWith !== 'resume' && !seen)) openWelcome(); },
  };
}
