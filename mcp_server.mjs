#!/usr/bin/env node
/**
 * Morphist Previs — Claude MCP server (stdio).
 *
 * Claude starts mcp.mjs, a small relay that runs this file and swaps it for the new one after an update.
 *
 * Every tool edits the ONE live project held by serve.mjs (auto-started on 127.0.0.1:5811 if needed).
 * serve.mjs fans each change out to every open studio tab over SSE, so the Chrome viewport updates
 * within milliseconds, and manual UI edits flow back so studio_get_state always sees them.
 * Undo history is shared between Claude and the UI (studio_undo / Ctrl+Z).
 *
 * stdout is reserved for JSON-RPC — log only to stderr.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import * as ops from './lib/studio_ops.mjs';
import { moveShape, actionShape, targetShape, constraintShape, curve, CLOCKS, rangeShape, vec3, objectsShape, objectKeysShape, cameraKeyShape, keyframesShape, opticsShape, rigShape, warpsShape, noteShape, markerShape, sceneShape } from './lib/mcp_shapes.mjs';
import { requestAppWindow, codeStamp } from './lib/app_window.mjs';
import { checkFraming, matchScore } from './public/framing.js';
import { parseCameraData, thinCameraRows } from './lib/camera_import.mjs';
import { diffProjects, overwritten, shortList } from './lib/project_diff.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.FRAMEZERO_PORT || process.env.PORT || 5811);
const BASE = `http://127.0.0.1:${PORT}`;
const VERSION = '3.0.0', BUILD = codeStamp();
const log = (...a) => console.error('[framezero-mcp]', ...a);

// ---------------------------------------------------------------------------
// Studio server connection
// ---------------------------------------------------------------------------
async function api(pathname, { method = 'GET', body, timeoutMs = 15000 } = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetch(BASE + pathname, {
      method, signal: ctl.signal,
      headers: { 'X-FrameZero-Client': 'mcp', 'X-FrameZero-Tools': '3', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const txt = await res.text();
    let data; try { data = JSON.parse(txt); } catch { data = { raw: txt }; }
    if (!res.ok && data && data.ok !== false) data.ok = false;
    return { status: res.status, data };
  } finally { clearTimeout(timer); }
}

async function isUp() {
  try {
    const r = await api('/api/health', { timeoutMs: 1500 });
    if (r.status !== 200 || r.data.studio !== 'FrameZero') return false;
    if (r.data.build !== BUILD && path.resolve(r.data.dataDir) === __dirname) {   // the studio still runs the version from before an update
      log('studio is outdated, restarting it');
      await api('/api/shutdown', { method: 'POST' }).catch(() => {});
      await new Promise(done => setTimeout(done, 500));
      return false;
    }
    return true;
  } catch { return false; }
}

let startedChild = false;
async function ensureServer() {
  if (await isUp()) return { started: false };
  log(`studio not running — starting serve.mjs on ${BASE}`);
  const child = spawn(process.execPath, [path.join(__dirname, 'serve.mjs')], {
    cwd: __dirname, detached: true, stdio: 'ignore', env: { ...process.env, PORT: String(PORT), FRAMEZERO_IDLE_MIN: process.env.FRAMEZERO_IDLE_MIN || '15' }, windowsHide: true,
  });
  child.unref();
  startedChild = true;
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 150));
    if (await isUp()) return { started: true };
  }
  throw new Error(`Could not start Morphist Previs studio server on ${BASE}`);
}

async function getLive() {
  await ensureServer();
  const { data } = await api('/api/live');
  if (data.project) return { project: ops.normalizeProject(data.project), summary: data };
  // No studio tab has published a project yet → seed with the default starter
  const p = ops.normalizeProject(ops.createStarterScene('alley_chase'));
  await api('/api/live', { method: 'POST', body: { project: p, source: 'mcp', label: 'Loaded starter: alley_chase', history: false } });
  return { project: p, summary: data };
}

let windowAsked = false;
/** The user should see Claude's edits: open the studio window if none is open (once per session, so closing it is respected). */
async function showStudio(force = false) {
  const open = (await api('/api/health')).data.clients > 0;
  if (open && !force) return { open };
  if (windowAsked && !force) return { open };
  windowAsked = true;
  const asked = await requestAppWindow(`${BASE}/`);
  for (let i = 0; asked && !open && i < 40; i++) {
    await new Promise(r => setTimeout(r, 250));
    if ((await api('/api/health')).data.clients > 0) return { open: true };
  }
  return { open };
}

/** What Claude last saw (or wrote): { rev, project }. Anything newer in the studio is the user's work. */
let seen = null;
const saw = (rev, project) => { seen = { rev, project: structuredClone(project) }; };

async function pushLive(project, label, ifRev) {
  const { data } = await api('/api/live', { method: 'POST', body: { project, source: 'mcp', label, clientId: 'mcp', ...(ifRev !== undefined ? { ifRev } : {}) } });
  if (data.conflict) return data;
  if (!data.ok) throw new Error(data.error || 'Live sync failed');
  saw(data.rev, project);
  if (!data.clients) showStudio().catch(err => log('open window:', err.message));   // not awaited: edits never wait for a window
  return data;
}

/** A project name no saved file uses yet (so nothing is ever overwritten). */
async function freeName(name) { return (await api(`/api/free-name?name=${encodeURIComponent(name)}`)).data.name; }

/** After undo / redo: what is in the studio now is what Claude asked for. */
async function look() { const { project, summary } = await getLive(); if (summary.rev) saw(summary.rev, project); }

async function getProfile() {
  await ensureServer();
  return (await api('/api/profile')).data || {};
}

// ---------------------------------------------------------------------------
// Tool helpers
// ---------------------------------------------------------------------------
/** A handler may return `_image` (base64 JPEG): it is sent as a picture next to the text. */
const ok = (obj) => {
  if (typeof obj === 'string') return { content: [{ type: 'text', text: obj }] };
  const { _image, _images, ...rest } = obj;
  return { content: [{ type: 'text', text: JSON.stringify(rest, null, 2) }, ...[_image, ...(_images || [])].filter(Boolean).map(x => (typeof x === 'string' ? { type: 'image', data: x, mimeType: 'image/jpeg' } : { type: 'image', data: x.data, mimeType: x.mimeType }))] };
};
const fail = (err) => ({ isError: true, content: [{ type: 'text', text: `Error: ${err?.message || err}` }] });

/** Words Claude reaches for that mean a field with another name. */
const SAME_AS = { label: 'save', name: 'save', title: 'name', time: 't', start: 't0', end: 't1', from_t: 't0', to_t: 't1', object_id: 'id', objectId: 'id', position: 'pos', target: 'aim', focal: 'lens', focalLength: 'lens', fstop: 'aperture', duration_s: 'duration', points: 'through', waypoints: 'through', speed: 'profile', easing: 'profile', frames: 'panels', count: 'panels' };
const distance = (a, b) => { a = a.toLowerCase(); b = b.toLowerCase(); const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) d[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return d[a.length][b.length]; };
/** A refused call in plain words: which field, what it probably should be, and the fields there are. */
function explainInput(error, known) {
  const out = [];
  for (const i of error.issues) {
    const where = i.path.length ? `${i.path.join('.')}: ` : '';
    if (i.code === 'unrecognized_keys') for (const k of i.keys) {
      const pool = i.path.length ? [] : known, guess = SAME_AS[k] && (!pool.length || pool.includes(SAME_AS[k])) ? SAME_AS[k] : pool.map(n => [n, distance(k, n)]).filter(([, d]) => d <= 2).sort((a, b) => a[1] - b[1])[0]?.[0];
      out.push(`${where}unknown field "${k}"${guess ? ` (use "${guess}")` : ''}`);
    } else out.push(`${where}${i.message}`);
  }
  return `${out.join('; ')}. Fields: ${known.join(', ')}`;
}

function tool(server, name, description, shape, handler) {
  // strict: a misspelt or unknown field is an error that names the field, never silently dropped
  const writes = WRITERS.has(name);
  const full = writes ? { ...shape, ...writeShape } : shape, strict = z.object(full).strict(), known = Object.keys(full);
  // checked here, not by the SDK, so a wrong field gets an answer that names the right one
  server.registerTool(name, { description, inputSchema: z.object(full).passthrough() }, (raw, extra) => {
    const parsed = strict.safeParse(raw || {});
    if (!parsed.success) { log(name, 'refused input'); return fail(new Error(explainInput(parsed.error, known))); }
    const args = parsed.data;
    const run = async () => {
      const { dryRun, ifRev, report, ...rest } = args || {};
      write = writes ? { dryRun, ifRev, report } : {};
      try { return ok(await handler(writes ? rest : args || {}, extra)); } catch (e) { log(name, 'failed:', e.message); return fail(e); } finally { if (writes) write = {}; }
    };
    if (!writes) return run();
    const r = turn.then(run, run); turn = r.catch(() => {}); return r;   // one write at a time: each starts from the result of the one before
  });
}
let turn = Promise.resolve();
const WRITERS = new Set(['studio_set_objects', 'studio_set_object_keys', 'studio_import_model', 'studio_set_camera', 'studio_set_keyframes', 'studio_set_cuts', 'studio_set_optics', 'studio_apply_move',
  'studio_move', 'studio_retime', 'studio_fix', 'studio_action', 'studio_objfix', 'studio_match_frame', 'studio_place', 'studio_set_curve', 'studio_set_stills',
  'studio_camfix', 'studio_set_rig_and_shake', 'studio_set_time_warp', 'studio_set_notes', 'studio_set_markers', 'studio_apply_scene', 'studio_fit_to_rig']);

/**
 * Progress notifications while fn(renderId) runs. Many MCP clients give up on a call after 60 s unless progress arrives,
 * and a clip with heavy blur takes longer than that. Frame counts come from the server's SSE `render` events; a heartbeat
 * fills the gaps (start-up, FFmpeg). No-op when the client did not ask for progress.
 */
async function withRenderProgress(extra, fn) {
  const progressToken = extra?._meta?.progressToken;
  if (progressToken === undefined) return fn(undefined);
  const renderId = `mcp_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const ctl = new AbortController();
  let done = 0, total, sent = 0;
  const send = () => {
    sent = Math.max(sent + 0.001, done);   // must always increase
    extra.sendNotification({ method: 'notifications/progress', params: { progressToken, progress: sent, ...(total ? { total, message: `frame ${done} / ${total}` } : { message: 'Rendering…' }) } }).catch(() => {});
  };
  const beat = setInterval(send, 5000);
  (async () => {
    const res = await fetch(`${BASE}/api/live/events?kind=mcp`, { signal: ctl.signal });
    const dec = new TextDecoder();
    let buf = '';
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      const parts = buf.split('\n\n');
      buf = parts.pop();
      for (const p of parts) {
        const m = /^event: render\ndata: (.*)$/m.exec(p);
        if (!m) continue;
        const d = JSON.parse(m[1]);
        if (d.id === renderId) { done = d.done; total = d.total; send(); }
      }
    }
  })().catch(() => {});   // progress is a courtesy: never fail a render over it
  try { return await fn(renderId); } finally { clearInterval(beat); ctl.abort(); }
}

/** Every writing tool also takes these. */
const writeShape = {
  dryRun: z.boolean().optional().describe('true = only show what would happen (picture, framing, check); nothing is changed'),
  ifRev: z.number().int().optional().describe('The rev you worked from. If the studio is at another rev the write is refused and you get the differences'),
  report: z.enum(['short', 'full']).optional().describe('short (default) = what changed, the framing and the first problems with their fix; full = every check detail'),
};
let write = {};   // dryRun / ifRev of the call that is running (calls run one after another, see tool())

/**
 * Standard mutate → push → compact report. Edits go on top of the LIVE project, so the user's work in the window survives. A
 * write that would change or remove something the user touched since Claude last looked is refused, with a list of those things.
 */
async function mutate(label, fn) {
  const { dryRun, ifRev, report: depth } = write;
  for (let attempt = 0; ; attempt++) {
    const { project, summary } = await getLive();
    if (ifRev !== undefined && summary.rev !== undefined && ifRev !== summary.rev) {
      const d = seen && seen.rev === ifRev ? diffProjects(seen.project, project) : null;
      throw new Error(`Nothing was changed: the studio is at rev ${summary.rev}, you sent ifRev ${ifRev}.${d ? ` Changed since then: ${shortList([...d.added.map(x => `new ${x}`), ...d.changed, ...d.removed.map(x => `removed ${x}`)]).join('; ') || 'nothing visible'}.` : ''} Call studio_get_state, then repeat with ifRev ${summary.rev}.`);
    }
    const result = await fn(project), next = result.project;
    const base = seen && seen.rev !== summary.rev ? seen.project : null, u = base ? overwritten(base, project, next) : null;
    if (u?.lost.length && !dryRun && ifRev === undefined) {
      throw new Error(`Nothing was changed, because the user edited the project in the studio since you last read it (rev ${seen.rev} → ${summary.rev}) and this write would overwrite: ${shortList(u.lost).join('; ')}. Call studio_get_state (include: ["keyframes","objects"]) and work from that, or repeat with ifRev ${summary.rev} if the user wants these replaced.`);
    }
    const { project: _drop, ...rest } = result, text = typeof label === 'function' ? label(result) : label, gone = diffProjects(project, next).removed;
    const mine = u ? shortList([...u.changes.added.map(x => `new ${x}`), ...u.changes.changed, ...u.changes.removed.map(x => `removed ${x}`)]) : [];
    const audit = ops.runPhysicsAudit(next), at = result.move ? [result.move.t0, result.move.t1] : result.t !== undefined ? [result.t] : [0, next.duration];
    const report = { ...rest, framing: Object.fromEntries(at.map(t => [`${+t.toFixed(2)}s`, ops.framingReport(next, t).slice(0, 4).map(f => f.text)])), ...(gone.length && !rest.removed?.length ? { removed: shortList(gone, 20) } : {}), ...(mine.length ? { userEditedMeanwhile: mine } : {}),
      audit: depth === 'full'
        ? { pass: audit.pass, issues: audit.issues, ...(audit.details.length ? { details: audit.details.map(({ message: _m, ...d }) => d) } : {}), ...(audit.held ? { held: audit.held } : {}), ...(audit.notes ? { notes: audit.notes.map(n => n.text) } : {}) }
        : { pass: audit.pass, problems: audit.issues.length, issues: audit.issues.slice(0, 3), ...(audit.details.length ? { fixes: audit.details.slice(0, 3).map(d => d.fix?.text || null) } : {}), ...(audit.issues.length > 3 ? { more: `${audit.issues.length - 3} more: studio_audit, or report "full"` } : {}), ...(audit.notes?.length ? { notes: audit.notes.slice(0, 2).map(n => n.text) } : {}) } };
    if (dryRun) {
      let img; try { img = await picture({ project: next, mode: 'sheet', times: [0, 0.2, 0.4, 0.6, 0.8, 1].map(f => f * next.duration) }); } catch { /* no picture */ }
      return { ok: true, dryRun: 'nothing was changed', label: text, rev: summary.rev, ...report, _image: img?.image };
    }
    const live = await pushLive(next, text, summary.rev);
    if (live.conflict) { if (attempt < 4) continue; throw new Error('The project keeps changing in the studio. Wait a moment and try again.'); }   // somebody edited in this very moment: start again from that
    return { ok: true, label: text, rev: live.rev, liveClients: live.clients, ...report };
  }
}

/** The live project, or a saved version by name read straight from its file (the live window is not touched). */
async function projectFor(name) {
  if (!name) return (await getLive()).project;
  await ensureServer();
  const r = await api(`/api/projects/${encodeURIComponent(name)}`);
  if (r.status !== 200) throw new Error(`There is no saved project "${name}"`);
  return ops.normalizeProject(r.data);
}
/** A pinned reference still as a picture: { data, mimeType }. */
async function stillPicture(project, name) {
  const s = (project.stills || []).find(x => x.name.toLowerCase() === String(name).toLowerCase());
  if (!s) throw new Error(`There is no still "${name}" (stills: ${(project.stills || []).map(x => x.name).join(', ') || 'none; pin one with studio_set_stills'})`);
  if (!s.file) throw new Error(`The still "${s.name}" has framing targets but no picture`);
  const res = await fetch(`${BASE}/api/stills/${encodeURIComponent(s.file)}`);
  if (!res.ok) throw new Error(`The picture of still "${s.name}" is missing (${s.file})`);
  return { still: s, image: { data: Buffer.from(await res.arrayBuffer()).toString('base64'), mimeType: res.headers.get('content-type') || 'image/png' } };
}

/** A picture of a project: file in exports/ (not for previews) plus a small copy to look at. */
async function picture(payload, inline = true) {
  const r = await api('/api/render-offline', { method: 'POST', body: { source: 'mcp', ...payload, ...(inline ? { inlineWidth: payload.mode === 'sheet' ? 1280 : 960 } : {}) }, timeoutMs: 10 * 60 * 1000 });
  if (!r.data.ok) throw new Error(r.data.error || 'Render failed');
  return r.data;
}


// ---------------------------------------------------------------------------
// Server definition
// ---------------------------------------------------------------------------
export function buildServer() {
  const server = new McpServer(
    { name: 'framezero-studio', version: VERSION },
    { instructions:
      'Morphist Previs (formerly FrameZero Studio) is a local 3D camera/optical previs studio (Hybrid Depth environment + basic-colour pill subjects + real lens DOF & shutter motion blur) for AI image comps and HappyWan 4.0 (≤45s) / Seedance 2.5 (≤30s) video previs. ' +
      'Use these tools whenever the user talks about their scene, shot, camera, Morphist Previs or FrameZero, even in casual words ("make the camera circle the person"). ' +
      'All tools edit ONE live project that is mirrored instantly into the studio window on the user\'s screen. The user is usually not a 3D expert: describe results in plain words, not coordinates. ' +
      'Start with studio_open + studio_get_state. Units: metres, degrees, seconds. Axes: +Y up, -Z is "into the scene", an object faces local +Z (its white dot). A position is the middle of an object\'s underside (its base), so y = 0 stands on the ground. ' + CLOCKS + ' ' +
      'ORDER OF WORK: 1 set up the scene (studio_new_project with a starter kit, or ONE studio_apply_scene call; products: starter product_tabletop, a person with a prop: person_product). 2 Pin reference stills or framing targets (studio_set_stills). 3 Lock the key poses: studio_match_frame for "this must look like the still", studio_place for film words (MCU, OTS, POV, low angle); keep them with savePose. ' +
      '4 Connect the poses with studio_move, then the props with studio_action. 5 Read the check that every write returns; repair with the suggested fix (studio_fix), never by nudging numbers by hand. 6 studio_preview with t0 and t1 to see the movement, then studio_compile_prompt and studio_render. ' +
      'TOOL MAP: go round somebody, snap, whip, push, crane = studio_move (one call, one speed curve; built-in looks = studio_apply_move). Too long / too short = studio_retime. Faster middle = studio_set_curve channel speed. Too fast for the rig = studio_fix (moves) or studio_fit_to_rig (ordinary keys). Small camera correction = studio_camfix; small object correction = studio_objfix. Somebody holds, throws, catches, passes or puts down something = studio_action. Label to the lens = studio_action face_camera or endFacing. Something hangs in the air = throw with hang, or studio_set_time_warp with object. Sharp on one thing while aiming at another = focusTarget. Try first = dryRun. Keep a version = studio_checkpoint. ' +
      'CAMERA PATHS: a path between two poses is CURVED when the shot needs it: orbit / arc round the subject, or a path with 1–3 "through" points that only bend the way (B between A and C never stops the camera; in studio_set_keyframes a point without t does the same). One move = one speed curve. Speed feels (profile): robo_snap = still, hard burst, hard brake, still (a robotic arm); hit_and_settle = the same with a visible swing past the mark; whip = a very short burst; slow_fast_stop; ease_in = keeps accelerating through the end; smooth. ' +
      'MATCHING A REFERENCE EDIT (a video, frame analysis, camera data): 1 pin every reference frame first (studio_set_stills) and load camera data if there is any (studio_set_keyframes cameraData). 2 Cut it into shots (studio_set_cuts) and give EVERY SHOT ITS OWN WORLD: objects that belong to one shot get shots:[n] in studio_set_objects, so a close-up of one car shows only that car and its own surroundings, never the whole lineup. 3 Per shot: lens and framing first (studio_match_frame to the still, or studio_place; objects into the picture with studio_place place+across+tall), then the move with studio_move. 4 Check each shot against its still side by side (studio_preview compare) and against the analysis numbers (studio_audit framing); report a shot as matching only after that. 5 Raise speed limits only for the fast moment (a rig region or allowOverLimit on that move), never for the whole take. 9:16 references in a 16:9 take: re-frame each shot (subject size and place), do not just widen the view. Short montage shots are fine: Seedance 2.5 makes them in one prompt. ' +
      'DON\'T: build an orbit from many studio_set_keyframes keys (it stutters or goes through the person); put robo_snap on every key (it brakes at each one); fake a hand with object positions; answer "over the limit" by shifting keys around; use mode "replace" to change one key; guess coordinates for a framing you can name. ' +
      'Every write says in words what is in frame and returns rev; if the user changed something meanwhile, a write that would overwrite it is refused: read the state again. left / right of a person are their OWN left and right. studio_undo reverts the last change (yours or the user\'s).' },
  );

  // 1. open ------------------------------------------------------------------
  tool(server, 'studio_open', 'Start Morphist Previs if needed and show its window on the user\'s screen (opens it, or brings it to the front). Use it when the user asks to see or open the studio; the first edit of a session also opens the window by itself. Returns the URL and how many studio windows are connected.', {
    openBrowser: z.boolean().optional().describe('Show the window on screen (default true); false only checks the connection'),
  }, async ({ openBrowser = true }) => {
    const s = await ensureServer();
    let health = (await api('/api/health')).data;
    let opened = false;
    if (openBrowser) { opened = (await showStudio(true)).open; health = (await api('/api/health')).data; }
    return { url: `${BASE}/`, serverStarted: s.started, browserOpened: opened, liveClients: health.clients, rev: health.rev, dataDir: health.dataDir,
      ...(health.clients ? {} : { hint: 'No studio window is open. Ask the user to open "Morphist Previs" from the desktop.' }) };
  });

  // 2. profile ---------------------------------------------------------------
  tool(server, 'studio_get_profile', 'Read studio.profile.json (personal defaults, saved signature moves, prompt rules).', {}, async () => getProfile());

  tool(server, 'studio_update_profile', 'Deep-merge changes into studio.profile.json (defaults, promptRules) and/or save the live camera keys as a named signature move.', {
    patch: z.record(z.any()).optional().describe('Object deep-merged into the profile, e.g. {"defaults":{"focalLength":40}}'),
    saveMoveName: z.string().optional().describe('Save the live project keyframes + warps as a reusable signature move with this name'),
    saveMoveShot: z.number().int().min(1).optional().describe('With saveMoveName: save only this shot (recommended when the project has hard cuts)'),
    removeMoveName: z.string().optional(),
  }, async ({ patch, saveMoveName, saveMoveShot, removeMoveName }) => {
    const prof = await getProfile();
    const merge = (a, b) => { for (const [k, v] of Object.entries(b || {})) { if (v && typeof v === 'object' && !Array.isArray(v)) a[k] = merge(a[k] && typeof a[k] === 'object' ? a[k] : {}, v); else a[k] = v; } return a; };
    if (patch) merge(prof, patch);
    prof.savedMoves = prof.savedMoves || [];
    if (saveMoveName) {
      const { project } = await getLive();
      prof.savedMoves = prof.savedMoves.filter(m => m.name !== saveMoveName);
      prof.savedMoves.push(ops.captureMove(project, saveMoveName, saveMoveShot));
    }
    if (removeMoveName) prof.savedMoves = prof.savedMoves.filter(m => m.name !== removeMoveName);
    const r = await api('/api/profile', { method: 'POST', body: prof });
    if (!r.data.ok) throw new Error('Profile write failed');
    await api('/api/live/activity', { method: 'POST', body: { source: 'mcp', text: saveMoveName ? `Saved signature move "${saveMoveName}"` : 'Updated studio profile' } });
    return { ok: true, savedMoves: prof.savedMoves.map(m => m.name), defaults: prof.defaults };
  });

  // 3. projects --------------------------------------------------------------
  tool(server, 'studio_list_projects', 'List saved projects in projects/ (newest first) plus built-in starter scenes.', {}, async () => {
    await ensureServer();
    const { data } = await api('/api/projects');
    return { saved: data.items, starters: ops.STARTERS };
  });

  tool(server, 'studio_new_project', 'Create a new live project (optionally from a starter scene) and show it in the studio. Never overwrites a saved project: if the name is taken it becomes name_2, name_3… (see `name` in the result).', {
    name: z.string().describe('Project name (letters, digits, _ and -)'),
    starter: z.enum(ops.STARTERS).optional().describe('product_tabletop = 30 cm product on a plinth with backdrop and light markers, tabletop scale. Default minimal_void (human scale)'),
    duration: z.number().min(1).max(120).optional(),
    loop: z.boolean().optional().describe('Seamless loop: the last camera key becomes a copy of the first'),
    aspect: z.enum(['16:9', '9:16', '21:9', '4:5', '3:2', '1:1']).optional(),
    save: z.boolean().optional().describe('Also write projects/<name>.json now (default true)'),
  }, async ({ name: wanted, starter = 'minimal_void', duration, aspect, loop, save = true }) => {
    await ensureServer();
    const name = await freeName(wanted);
    let p = ops.normalizeProject({ ...ops.createStarterScene(starter), name, ...(aspect ? { aspect } : {}) });
    if (duration) {
      ops.setDuration(p, duration);   // subjects keep their speed
      p.keyframes = p.keyframes.filter(k => k.t <= duration);
      p.cuts = p.cuts.filter(c => c < duration - 0.05);
    }
    if (!p.keyframes.length) p.keyframes = ops.createStarterScene('minimal_void').keyframes.slice(0, 1);
    if (loop) p = ops.setOptics(p, { loop: true }).project;
    const live = await pushLive(p, `New project "${name}" (${starter})`);
    let file = null;
    if (save) file = (await api(`/api/projects/${encodeURIComponent(name)}`, { method: 'POST', body: p })).data.file;
    return { ok: true, name: p.name, file, rev: live.rev, shots: ops.shotList(p), objects: p.objects.map(o => ({ id: o.id, kind: o.kind, size: o.size, pos: o.posStart })), ...(p.trackedSubject ? { trackedSubject: p.trackedSubject } : {}) };
  });

  tool(server, 'studio_load_project', 'Load projects/<name>.json into the live studio.', {
    name: z.string(),
  }, async ({ name }) => {
    await ensureServer();
    const r = await api(`/api/projects/${encodeURIComponent(name)}`);
    if (r.status !== 200) throw new Error(`Project "${name}" not found`);
    const p = ops.normalizeProject(r.data);
    if (ops.safeName(p.name) !== ops.safeName(name)) p.name = name;   // file copied by hand: save back to the file that was loaded
    const live = await pushLive(p, `Loaded project "${name}"`);
    return { ok: true, name: p.name, rev: live.rev, shots: ops.shotList(p), objects: p.objects.length, keyframes: p.keyframes.length };
  });

  tool(server, 'studio_save_project', 'Save the live project to projects/<name>.json (defaults to its own name). Saving under a name that belongs to another project picks the next free one (name_2) instead of overwriting it.', {
    name: z.string().optional(),
  }, async ({ name: wanted }) => {
    const { project } = await getLive();
    const own = !wanted || ops.safeName(wanted).toLowerCase() === ops.safeName(project.name).toLowerCase();
    const name = own ? wanted : await freeName(wanted);
    const nm = name || project.name;
    if (name && name !== project.name) { project.name = name; await pushLive(project, `Renamed project to "${name}"`); }
    const r = await api(`/api/projects/${encodeURIComponent(nm)}`, { method: 'POST', body: project });
    if (!r.data.ok) throw new Error(r.data.error || 'Save failed');
    await api('/api/live/activity', { method: 'POST', body: { source: 'mcp', text: `Project saved → ${r.data.file}` } });
    return { ok: true, name: nm, file: r.data.file };
  });

  // 4. state -----------------------------------------------------------------
  tool(server, 'studio_get_state', 'Return the live project (including the user\'s latest manual edits), per-shot list, evaluated camera telemetry (position, aim, lens, f-stop, focus, FOV, velocity m/s, rotation °/s, distance to the tracked subject, position and speed of every moving object, the three clocks) and the camera check. Short by default; ask for more with include.', {
    include: z.array(z.enum(ops.STATE_PARTS)).optional().describe('Parts to return in full (default ["telemetry","audit"]); the others come back as a count'),
    times: z.array(z.number()).optional().describe('Playback times to evaluate telemetry at (default: start + middle of every shot + end)'),
    full: z.boolean().optional().describe('Return the complete raw project JSON too (default false)'),
    project: z.string().optional().describe('A saved version by name: read it without loading it, so the live studio window stays as it is'),
  }, async ({ times, full, include, project: other }) => {
    if (other) { const project = await projectFor(other); return { savedVersion: other, liveUntouched: true, ...ops.stateSummary(project, times, include), ...(full ? { project } : {}) }; }
    const { project, summary } = await getLive();
    if (summary.rev) saw(summary.rev, project);
    const out = { rev: summary.rev, lastChange: { source: summary.source, label: summary.label }, liveClients: summary.clients, canUndo: summary.canUndo, ...ops.stateSummary(project, times, include) };
    if (full) out.project = project;
    return out;
  });

  // 4b. camera as gestures, time, fixes ---------------------------------------
  tool(server, 'studio_move', 'THE tool for camera moves: one gesture from a start pose to an end pose with ONE speed curve, however far it goes. orbit / arc run round a person or object (never through it); robo_snap = fast start, hard brake; overshoot swings past and settles. Poses can be names ("F0030" finds a saved pose, marker or still). Example, a snap orbit round her right side: {type:"orbit", from:"F0030", to:"F0020", around:"woman", direction:"right", t0:0, duration:1.2, profile:{type:"robo_snap",overshoot:0.04}, clear:"shot"}. Returns peak m/s and °/s, the shortest time it could take, the closest distance, and what is in frame at both ends.', {
    ...moveShape,
  }, async (a) => mutate((r) => `${r.move.name} ${r.move.t0}–${r.move.t1}s`, (p) => ops.cameraMove(p, a)));

  tool(server, 'studio_retime', 'Make a stretch of the take longer or shorter in one call. scope all (default): camera, props, actions, cuts, notes, markers and speed changes keep step, and what comes after moves along, so the take gets longer / shorter. camera / objects: only those, the rest stays. To speed up only the middle of a move, use studio_set_curve with channel speed.', {
    ...rangeShape, newDuration: z.number().positive().optional().describe('New length of the stretch in seconds'), scale: z.number().positive().optional().describe('Instead: 0.5 = half as long = twice as fast'),
    scope: z.enum(['all', 'camera', 'objects']).optional(), object: z.string().optional().describe('Only this object'), ripple: z.boolean().optional().describe('camera / objects: also push their later keys along'),
  }, async (a) => mutate((r) => `Retimed ${r.retimed.from.join('–')}s → ${r.retimed.to.join('–')}s`, (p) => ops.retimeRange(p, a)));

  tool(server, 'studio_fix', 'Apply one fix the check suggests. lengthen = give a too-fast move the time it needs (everything moves along); reduce_sweep = shorter turn in the same time; soften = flatten its speed to the rig limits; allow_overlimit = AI-only shot, the limits become a note; slow_prop = give a too-fast prop enough time; idle = let a frozen prop sway a little.', {
    how: z.enum(ops.FIXES), t: z.number().min(0).optional().describe('A time inside the move / problem'), object: z.string().optional().describe('slow_prop: the prop'), amount: z.number().positive().optional().describe('Own value: seconds (lengthen, slow_prop), degrees (reduce_sweep)'),
  }, async (a) => mutate((r) => `Fix: ${r.fixed}`, (p) => ops.applyFix(p, a)));

  tool(server, 'studio_set_curve', 'Shape how something speeds up and slows down between two keys. channel "speed" = the one speed curve of a whole camera move (e.g. points [[0,0],[0.3,0.1],[0.6,0.85],[1,1]] = fast middle). Also lens, roll, pos, aim for ordinary keys; angle, radius, height for an orbit; pos, rot, scale, opacity, emission for an object.', {
    channel: z.enum(ops.CURVE_CHANNELS), t: z.number().min(0).optional().describe('Time of the key (or move) where it starts; default the first'), object: z.string().optional(), curve: curve.optional().describe('[x1, y1, x2, y2] handles, or points [[time, progress], …] from [0,0] to [1,1]'), preset: z.string().optional().describe('linear, ease, ease_in, ease_out, early, late, none; for speed: smooth, robo_snap, trapezoid, s_curve, linear, ease_in, ease_out'),
  }, async (a) => mutate((r) => `Curve: ${r.set}`, (p) => ops.setCurve(p, a)));

  tool(server, 'studio_get_curves', 'Numbers over time, like a graph: camera speed (m/s) and turning (°/s) with the rig limits and peaks, distance to the subject, lens, focus, roll, position; or with object: its position, rotation and speed.', {
    t0: z.number().min(0).optional(), t1: z.number().min(0).optional(), samples: z.number().int().min(2).max(240).optional().describe('Default 25'), object: z.string().optional(),
  }, async (a) => ops.getCurves((await getLive()).project, a));

  // 4c. placing and matching ---------------------------------------------------
  tool(server, 'studio_place', 'Put the camera (or an object) somewhere in film words instead of coordinates, as a key at t. Camera examples: {on:"woman", size:"MCU", side:"front-left", angle:"low"}; {setup:"OTS", over:"woman.shoulder_R", on:"bottle", lens:28}; {setup:"POV", over:"woman", on:"bottle"}; {setup:"two_shot", on:["anna","ben"]}; {rel:"woman.head", side:"front-left", distance:1, height:"low", look:"up 20"}. across / down put the target elsewhere in the frame (%). Object examples: {place:"bottle", rel:"table.top"}; in the picture, camera unchanged: {place:"bmw", across:33, tall:40} = left third, 40 % of the frame height. left / right are always the person\'s OWN left and right. Parts: person head, face, eyes, chest, shoulder_L, hand_R…; objects top, front, label…; cars driver, bonnet, wheel_FL….', {
    place: z.string().optional().describe('"camera" (default) or an object id'), t: z.number().min(0).optional(),
    on: z.union([z.string(), z.array(z.string()).length(2)]).optional().describe('What to film'), size: z.enum(Object.keys(ops.SHOT_SIZES)).optional().describe('ECU, CU, MCU, MS, MLS, FS (full), WS (wide), EWS'),
    angle: z.enum(Object.keys(ops.ANGLES)).optional(), side: z.enum(ops.SIDES).optional(), setup: z.enum(['OTS', 'POV', 'two_shot', 'insert']).optional(), over: z.string().optional().describe('OTS: whose shoulder; POV: whose eyes'),
    rel: z.string().optional().describe('Place it relative to this object or part'), distance: z.number().positive().optional(), height: z.union([z.number(), z.enum(['floor', 'low', 'eye', 'high'])]).optional(), look: z.union([z.string(), z.number()]).optional().describe('Tilt: "up 20" or -10'),
    lens: z.number().min(8).max(300).optional(), across: z.number().optional(), down: z.number().optional(), tall: z.number().positive().max(400).optional().describe('Object in the picture: % of the frame height it fills (with across; the camera stays)'), wide: z.number().positive().max(400).optional().describe('Object in the picture: % of the frame width it fills'), facing: z.string().optional().describe('Objects: "camera" or an object id'), savePose: z.string().optional().describe('Also keep it as a named pose for studio_move'),
  }, async (a) => mutate((r) => (r.camera ? `Placed the camera at ${r.t}s` : r.placed), (p) => ops.placeIt(p, a)));

  tool(server, 'studio_match_frame', 'Solve the camera so that things sit exactly where you want them in the picture, for example like in a reference still: {t:0.5, targets:[{object:"woman.face",x:58,y:30},{object:"bottle",x:35,y:31,heightPct:44}], constraints:{camHeight:[0.9,1.1], mustSeeFace:true}}. x / y in % from the left / top, heightPct = height of the object in % of the frame. If no camera can do it with the prop where it is, the prop is moved within arm\'s reach (moveProp:false forbids that). Writes the camera key and returns what was reached per target.', {
    t: z.number().min(0).optional(), image: z.string().optional().describe('Name of a pinned still: uses its time, and keeps the targets with it for the score in the window'), targets: z.array(targetShape).max(8).optional(), constraints: constraintShape.optional(),
    moveProp: z.union([z.boolean(), z.string()]).optional(), apply: z.boolean().optional().describe('false = only solve'), savePose: z.string().optional(),
  }, async (a) => mutate((r) => `Matched the frame at ${r.t}s (${r.worstErrorPct}% off at most)`, (p) => ops.matchFrame(p, a)));

  tool(server, 'studio_set_stills', 'Pin reference pictures (PNG, JPG, WebP on this computer) to moments of the take. The user sees them over the shot (key R) with a match score. Only use files the user named. Also saves named camera poses.', {
    add: z.array(z.object({ name: z.string().max(40).describe('e.g. "F0030"'), file: z.string().optional().describe('Full path of the picture'), t: z.number().min(0).optional().describe('Default: the marker with that name'), targets: z.array(targetShape).optional() }).strict()).optional(),
    remove: z.array(z.string()).optional(), savePoses: z.array(z.object({ name: z.string().max(40), t: z.number().min(0) }).strict()).optional().describe('Keep the camera at time t as a named pose'), removePoses: z.array(z.string()).optional(),
  }, async ({ add = [], remove, savePoses, removePoses }) => {
    await ensureServer(); const list = [];
    for (const s of add) {
      if (!s.file) { list.push(s); continue; }
      if (!fs.existsSync(s.file)) throw new Error(`File not found: ${s.file}`); if (fs.statSync(s.file).size > 40 * 1024 * 1024) throw new Error(`${path.basename(s.file)} is larger than 40 MB`);
      const r = (await api('/api/stills', { method: 'POST', body: { filename: path.basename(s.file), data: fs.readFileSync(s.file).toString('base64') }, timeoutMs: 60000 })).data; if (!r.ok) throw new Error(r.error);
      list.push({ ...s, file: r.file });
    }
    return mutate((r) => `Stills: ${r.stills.map(s => s.name).join(', ') || 'none'}`, (p) => { let r = ops.setStills(p, { add: list, remove }); if (savePoses || removePoses) r = { ...r, ...ops.setPoses(r.project, { save: savePoses || [], remove: removePoses || [] }), stills: r.stills }; return r; });
  });

  tool(server, 'studio_checkpoint', 'Keep the project as it is now under a name ("before snap orbit"), list the kept ones, or go back to one. Going back is itself one undo step.', {
    save: z.string().max(60).optional(), restore: z.string().optional(), list: z.boolean().optional(),
  }, async ({ save, restore }) => {
    const { project, summary } = await getLive();
    if (save && restore) throw new Error('Use save or restore, not both in one call');
    if (save) { const r = (await api('/api/checkpoints', { method: 'POST', body: { name: save, project } })).data; if (!r.ok) throw new Error(r.error); return { ok: true, saved: save, rev: summary.rev }; }
    if (restore) { const r = (await api(`/api/checkpoints?project=${encodeURIComponent(project.name)}&name=${encodeURIComponent(restore)}`)).data; if (!r.ok) throw new Error(r.error); const next = ops.normalizeProject(r.project), d = diffProjects(project, next), live = await pushLive(next, `Back to checkpoint "${restore}"`); return { ok: true, restored: restore, rev: live.rev, changed: shortList([...d.added.map(x => `brought back ${x}`), ...d.changed, ...d.removed.map(x => `removed ${x}`)], 15) }; }
    return { checkpoints: (await api(`/api/checkpoints?project=${encodeURIComponent(project.name)}`)).data.items.map(i => i.name) };
  });

  // 4d. props ------------------------------------------------------------------
  tool(server, 'studio_action', 'THE tool for what people do with props: hold, toss, throw, catch, hand_off, place, drop, spin_reveal, float, plus rules (face_camera, face_object, keep_upright, spin). People stay limbless pills: "hand_L" is an invisible point the prop is carried at. Flights are real parabolas, props stay rigid, and the video prompt says it in words. Example, catch and keep: [{action:"catch",object:"bottle",by:"woman.hand_L",t0:0.5},{action:"hold",object:"bottle",by:"woman.hand_L",t0:0.5}]. Right hand to left hand with a flip: [{action:"hold",object:"bottle",by:"woman.hand_R",t0:0},{action:"toss",object:"bottle",t0:0.6,from:{attach:"woman.hand_R"},to:{attach:"woman.hand_L"},apexHeight:0.45,flightTime:0.5,spin:{axis:"end_over_end",turns:1}}]. Actions add up; send an id to change one. A prop that has its own movement keys up to a catch keeps them.', {
    actions: z.array(actionShape).optional(), remove: z.array(z.string()).optional().describe('Action ids'), replace: z.boolean().optional().describe('true = these are all the actions of the project'),
  }, async (a) => mutate((r) => `Actions: ${r.set.join(', ') || 'removed'}`, (p) => ops.setActions(p, a)));

  tool(server, 'studio_objfix', 'Nudge objects like camfix nudges the camera. nudge (amount metres, direction toward_camera, away_from_camera, up, down, screen_left, screen_right, forward, back, own_left, own_right, x, y, z), turn (amount degrees, axis), scale, shift_keys (by seconds, objects:[…], ripple), copy_keys (to), mirror_keys, pivot (base | middle | top), and rules: face_camera, face_object, keep_upright, spin, idle, remove_rules. With t or t0 / t1 only the keys there change; without, the whole take.', {
    object: z.string(), op: z.enum(ops.OBJFIX_OPS), t: z.number().min(0).optional(), t0: z.number().min(0).optional(), t1: z.number().min(0).optional(), amount: z.number().optional(), direction: z.string().optional(), axis: z.enum(['x', 'y', 'z']).optional(),
    by: z.number().optional().describe('Seconds'), objects: z.array(z.string()).optional(), ripple: z.boolean().optional(), to: z.string().optional(), offset: vec3.optional(), about: z.number().optional().describe('mirror_keys: the line to mirror at, metres'), pivot: z.union([z.string(), z.number()]).optional(),
    target: z.string().optional(), turns: z.number().optional(), maxTurnRate: z.number().positive().optional(), weight: z.number().min(0).max(1).optional(),
  }, async (a) => mutate((r) => `Object fix: ${r.changed || a.op}`, (p) => ops.objfix(p, a)));

  // 5. objects ---------------------------------------------------------------
  tool(server, 'studio_set_objects', 'Add, update or remove scene objects: hero pills (people), boxes, pillars, cones, vehicles, cylinders, spheres, planes, black gaps, imported models, light markers and timed flashes (cues). THE SHAPE LAW: one plain primitive per thing, real metres; never assemble limbs, car details, foliage, furniture detail, particles, fluids or crowds. Use ONE gap where smoke, water, fire or a crowd belongs. Also sets the tracked subject. Every position is the middle of the underside. A field that does nothing for that kind is refused by name.', {
    ...objectsShape,
  }, async (a) => mutate(
    (r) => `Objects: ${r.touched.length ? 'set ' + r.touched.join(', ') : ''}${r.removed.length ? ' removed ' + r.removed.join(', ') : ''}${a.trackedSubject !== undefined ? ` · tracking ${a.trackedSubject || 'off'}` : ''}`.trim(),
    (p) => ops.setObjects(p, a)));

  tool(server, 'studio_set_object_keys', 'Animate one object with keyframes: lift, float, turn, slam, grow, appear, disappear; effects also fade. Example, a shoe that rests, lifts and slams: [{t:0,pos:[0,0.35,0],easing:"hold"},{t:1.55,pos:[0,0.35,0],easing:"ease"},{t:2.2,pos:[0,0.62,0],rot:[0,25,8],easing:"catmull"},{t:4.55,pos:[0,0.66,0],rot:[0,40,0],easing:"slam"},{t:4.85,pos:[0,0.35,0],rot:[0,0,0],easing:"hold"}]. Times are STORY seconds. removeTimes happen first; a key within half a frame of an existing one updates it. Returns all keys and the peak speed.', {
    ...objectKeysShape,
  }, async (a) => mutate((r) => `Animated ${a.id} (${r.keyframes.length} keys)`, (p) => ops.setObjectKeys(p, a)));

  tool(server, 'studio_import_model', 'Import a .glb, .gltf or .obj file from this computer as a plain untextured stand-in shape (kind mesh): fitted to the given size, standing on the ground, shown in one colour. Only use a file the user named.', {
    file: z.string().describe('Full path of the model file'),
    id: z.string().optional().describe('Object id (default from the file name); an existing object with this id takes the new shape and keeps its animation'),
    longestSide: z.number().positive().optional().describe('Real length of the longest side in metres (default 0.3 in tabletop scenes, else 1)'),
    upAxis: z.enum(['y', 'z']).optional().describe('z when the model lies on its back'),
    pos: vec3.optional().describe('Where it stands (middle of the underside)'), rotY: z.number().optional().describe('Yaw in radians'), color: z.string().optional(),
    track: z.boolean().optional().describe('Make it the tracked subject'),
  }, async ({ file, id, longestSide, upAxis, pos, rotY, color, track }) => {
    if (!fs.existsSync(file)) throw new Error(`File not found: ${file}`);
    if (fs.statSync(file).size > 120 * 1024 * 1024) throw new Error('The file is larger than 120 MB. Export a lighter version.');
    await ensureServer();
    const r = (await api('/api/models', { method: 'POST', body: { filename: path.basename(file), data: fs.readFileSync(file).toString('base64'), upAxis }, timeoutMs: 120000 })).data;
    if (!r.ok) throw new Error(r.error);
    return mutate(`Imported ${path.basename(file)}`, (p) => ({ ...ops.placeModel(p, r, { id, longestSide, pos, rotY, color, track, name: path.parse(file).name }), triangles: r.triangles }));
  });

  // 6. camera / keyframes / cuts / optics -------------------------------------
  tool(server, 'studio_set_camera', 'Set (or create) one camera keyframe at time t (CAMERA-clock seconds). Unspecified fields keep the value the camera currently has at t. A key within half a frame in the same shot is updated instead of doubled.', {
    ...cameraKeyShape,
  }, async (a) => mutate(`Camera key @ ${a.t.toFixed(2)}s${a.lens ? ` · ${a.lens}mm` : ''}${a.aperture ? ` f/${a.aperture}` : ''}`,
    (p) => ops.setKeyframes(p, { keyframes: [a] })));

  tool(server, 'studio_set_keyframes', 'Bulk edit camera keyframes. Order: clearRange and removeTimes first, then the upserts. Times are CAMERA-clock seconds and match existing keys of the same shot within half a frame. In a loop the last key always equals the first. A point WITHOUT t only bends the path between the keys around it (B between A and C): the camera never stops there and the speed stays one curve from A to C. cameraData loads per-frame camera data from a CSV file (columns t or frame, x y z, aim_x aim_y aim_z or yaw pitch, optional roll and lens) and keeps only the keys the path needs.', {
    ...keyframesShape,
    cameraData: z.object({
      file: z.string().describe('Full path of a .csv / .tsv / .txt file on this computer'), fps: z.number().positive().optional().describe('With a frame column (default the project fps)'),
      startAt: z.number().min(0).optional().describe('Timeline second where the data begins (default: the times as written in the file)'), scale: z.number().positive().optional().describe('Multiply positions, e.g. 0.01 for centimetres'),
      offset: vec3.optional().describe('Added to every position after scaling'), tolerance: z.number().positive().optional().describe('Metres the thinned path may leave the data (default 0.03)'),
    }).strict().optional(),
  }, async ({ cameraData, ...a }) => {
    let extra = null;
    if (cameraData) {
      const f = path.resolve(cameraData.file);
      if (!/\.(csv|tsv|txt)$/i.test(f)) throw new Error('cameraData.file must be a .csv, .tsv or .txt file');
      if (!fs.existsSync(f)) throw new Error(`There is no file at ${f}`);
      if (fs.statSync(f).size > 8e6) throw new Error('The camera data file is over 8 MB');
      const { project } = await getLive();
      const rows = parseCameraData(fs.readFileSync(f, 'utf8'), { fps: cameraData.fps || project.fps || 24, startAt: cameraData.startAt ?? null, scale: cameraData.scale || 1, offset: cameraData.offset || [0, 0, 0] });
      const tol = cameraData.tolerance || 0.03; let kept = thinCameraRows(rows, tol);
      if (kept.at(-1).t > project.duration + 1e-3) throw new Error(`The data runs to ${kept.at(-1).t}s, past the end of the take (${project.duration}s). Lengthen the take or set startAt`);
      const build = (l) => ({ ...a, clearRange: a.clearRange || [l[0].t, l.at(-1).t], keyframes: [...l.map(r => ({ ...r, easing: 'catmull' })), ...(a.keyframes || [])] });
      // the smooth curve through the keys may swing off the data between them: add the frame that is furthest off until it is not
      for (let i = 0; i < 80; i++) {
        const q = ops.setKeyframes(project, build(kept)).project; let worst = null;
        for (const r of rows) { const e = Math.hypot(...ops.evaluateCameraAt(q, r.t, false).pos.map((v, n) => v - r.pos[n])); if (!worst || e > worst.e) worst = { e, r }; }
        if (worst.e <= tol || kept.includes(worst.r)) break;
        kept = [...kept, worst.r].sort((x, y) => x.t - y.t);
      }
      a = build(kept);
      extra = `${rows.length} frames of camera data became ${kept.length} keys (${kept[0].t}–${kept.at(-1).t}s, within ${cameraData.tolerance || 0.03} m)`;
    }
    return mutate((r) => `${extra ? extra + '. ' : ''}Keyframes ${a.mode === 'replace' ? 'replaced' : 'edited'} (${r.count} total)`, (p) => ops.setKeyframes(p, a));
  });

  tool(server, 'studio_set_cuts', 'Set / add / remove hard cuts (PLAYBACK seconds). Each new shot automatically gets its own starting key so cuts never interpolate.', {
    cuts: z.array(z.number()).optional().describe('Full replacement list'),
    add: z.array(z.number()).optional(), remove: z.array(z.number()).optional(),
  }, async (a) => mutate((r) => `Cuts: ${r.cuts.map(c => c.toFixed(2) + 's').join(', ') || 'none'} (${r.shots.length} shots)`, (p) => ops.setCuts(p, a)));

  tool(server, 'studio_set_optics', 'Set framing & optics. Global: aspect, sensor, look (hybrid|depth|greybox|sketch), shutterAngle, dofEnabled, autoFocus, overlay, duration (subjects keep their speed: posEnd moves along), fps, sceneScale, loop, depth range. Per-key over a shot/range (or whole timeline): lens mm, aperture f-stop, focusDist (m, null = auto), roll; their t0 / t1 are CAMERA-clock seconds.', {
    ...opticsShape,
  }, async (a) => mutate(() => {
    const parts = Object.entries(a).filter(([k, v]) => v !== undefined && !['t0', 't1'].includes(k)).map(([k, v]) => k === 'lens' ? `${v}mm` : k === 'aperture' ? `f/${v}` : `${k}=${v}`);
    return `Optics: ${parts.join(' · ')}`;
  }, (p) => ops.setOptics(p, a)));

  // 7. moves -----------------------------------------------------------------
  tool(server, 'studio_apply_move', `Apply a built-in or saved signature camera move to a shot or time window (replaces keys in that window, sets the rig for that shot; times are PLAYBACK seconds; sizes follow the subject in tabletop scenes). Built-ins: ${ops.CAMERA_MOVES.map(m => `${m.id} (${m.desc})`).join('; ')}.`, {
    move: z.string().describe('Built-in move id or saved move name'),
    ...rangeShape,
    subject: z.string().optional().describe('Object id the move is built around (default tracked subject / first pill)'),
    lens: z.number().optional(), aperture: z.number().optional(),
  }, async (a) => mutate((r) => `Applied ${r.applied} ${r.range[0].toFixed(2)}–${r.range[1].toFixed(2)}s`, async (p) => ops.applyMove(p, a, await getProfile())));

  // 8. camfix ----------------------------------------------------------------
  tool(server, 'studio_camfix', 'Deterministic camera fix over a shot / range / single time, with an undo snapshot. ops: closer (m toward aim), dolly (m along view axis, camera+aim), truck (m sideways), rise (m up), pan (deg yaw), tilt (deg pitch), roll (deg), lens (set mm via value), zoom (multiply focal length by amount), look_at (objectId or point). Keys are created at the range ends if missing. look_at with track:true keeps following the object through the whole range (easing in and out), not just at the keys. Times are CAMERA-clock seconds.', {
    op: z.enum(['closer', 'dolly', 'truck', 'rise', 'pan', 'tilt', 'roll', 'lens', 'zoom', 'look_at']),
    ...rangeShape,
    t: z.number().optional().describe('Single time instead of a range'),
    amount: z.number().optional(), value: z.number().optional(),
    objectId: z.string().optional(), point: vec3.optional(), track: z.boolean().optional().describe('look_at only: keep following objectId in this range'),
  }, async (a) => mutate((r) => `Camfix ${a.op}${a.amount != null ? ' ' + a.amount : ''}${a.value != null ? ' ' + a.value : ''}${a.objectId ? ' → ' + a.objectId : ''} on ${r.range[0].toFixed(2)}–${r.range[1].toFixed(2)}s (${r.changed.length} keys)`,
    (p) => ops.camfix(p, a)));

  // 9. rig & shake -----------------------------------------------------------
  tool(server, 'studio_set_rig_and_shake', `Set the camera rig (${Object.keys(ops.RIGS).join(', ')}), handheld shake (enabled, intensity 0–1, frequency Hz, breathing, walkBob, seed) and FPV turn banking (0–1). With shot/t0-t1 (PLAYBACK seconds) it creates a per-shot rig region; otherwise it sets the global rig. limits overrides what the check allows in this project.`, {
    ...rigShape,
  }, async (a) => mutate(`Rig ${a.rig || ''}${a.shot ? ` on shot ${a.shot}` : ''}${a.shake ? ' · shake ' + JSON.stringify(a.shake) : ''}${a.fpvBank != null ? ` · FPV bank ${a.fpvBank}` : ''}`.trim(),
    (p) => ops.setRigAndShake(p, a)));

  // 10. time warps -----------------------------------------------------------
  tool(server, 'studio_set_time_warp', '3-clock speed ramps: add / update / remove Bullet Time, Slow-Mo, Hang Time, Speed Burst, Hold Camera blocks (storyScale = subjects, camScale = camera). t0 / t1 are PLAYBACK seconds. After a warp, object keys (STORY clock) and camera keys (CAMERA clock) happen later in the video than their number says; telemetry shows all three clocks. If the motion is already keyed slow and only the prompt should say so, use slowMoIntent instead.', {
    ...warpsShape,
  }, async (a) => mutate((r) => `Time warps: ${r.timeWarps.map(w => `${w.name} ${w.t0}–${w.t1}s`).join(', ') || 'none'}`, (p) => ops.setTimeWarp(p, a)));

  // 11. notes ----------------------------------------------------------------
  tool(server, 'studio_set_notes', 'Timestamped action beats / dialogue notes in PLAYBACK seconds (quoted text counts as dialogue; only those notes get a pacing check at ~2.5 words/sec).', {
    notes: z.array(noteShape).optional().describe('Full replacement list'),
    add: z.array(noteShape).optional(),
    removeAt: z.array(z.number()).optional(),
  }, async (a) => mutate((r) => `Notes: ${r.notes.length} beats`, (p) => ops.setNotes(p, a)));

  tool(server, 'studio_set_markers', 'Timeline markers / bookmarks in PLAYBACK seconds: named moments (e.g. "impact", "logo reveal") shown as flags on the ruler; the user jumps between them with [ and ].', {
    markers: z.array(markerShape).optional().describe('Full replacement list'),
    add: z.array(markerShape).optional(),
    removeAt: z.array(z.number()).optional(),
  }, async (a) => mutate((r) => `Markers: ${r.markers.length}`, (p) => ops.setMarkers(p, a)));

  // everything in one call -----------------------------------------------------
  tool(server, 'studio_apply_scene', 'Build or change a whole scene in ONE step, all or nothing: settings, objects, their animation, camera keys, rig, notes and markers. Parts you leave out stay as they are. Returns the camera check and a storyboard picture (at the markers if there are any). An error names the part and the field, and nothing is changed. Positions are the middle of an object\'s underside, in metres. ' + CLOCKS, {
    ...sceneShape,
    preview: z.boolean().optional().describe('false = no storyboard picture'),
    label: z.string().optional().describe('Name of this step in the undo history'),
  }, async ({ preview = true, label, ...spec }) => {
    let next; const dry = write.dryRun;
    const out = await mutate((r) => label || `Scene: ${r.applied.join(', ') || 'no change'}`, (p) => { const r = ops.applyScene(p, spec); next = r.project; return r; });
    const { objects, loop } = ops.runPhysicsAudit(next);
    Object.assign(out, { objectPeaks: objects, ...(loop ? { loop } : {}) });
    if (!preview || dry) return out;
    try {
      const d = await picture({ project: next, mode: 'sheet', times: next.markers.length ? next.markers.slice(0, 24).map(m => m.t) : undefined });
      return { ...out, sheet: d.path, panels: d.panels, _image: d.image };
    } catch (e) { return { ...out, sheet: `No picture: ${e.message}` }; }   // the scene itself is in place
  });

  tool(server, 'studio_fit_to_rig', 'Makes a too-fast camera possible in one call: keeps every camera position and aim, softens robo_snap where that is enough, and otherwise moves keys in time (fast stretches borrow time from slow ones; the first and last key of each shot stay). Cuts, notes, markers and objects do not move. Returns every change and whatever still does not fit.', {
    ...rangeShape,
    method: z.enum(['auto', 'ease', 'retime']).optional().describe('ease = only soften; retime = only move keys; auto (default) = both'),
    pin: z.array(z.number()).optional().describe('Key times that must not move, e.g. a top-down that has to land on an impact'),
  }, async (a) => mutate((r) => `Fitted the camera to the rig (${r.changes.length} keys)`, (p) => ops.fitRig(p, a)));

  // 12. audit ----------------------------------------------------------------
  tool(server, 'studio_audit', 'Run the full check: rig rotation/speed limits, picture spin when passing over the subject, subject proximity, shot pacing (<0.7s / <2.0s), dialogue pace, loop seam and model duration ceilings. details[] gives every issue with t (PLAYBACK seconds), segment [tA, tB] (times of the camera keys around it), value and limit; objects[] gives the peak speed of everything that moves. framing checks size and place in the picture against numbers from a reference analysis, e.g. [{t:9.9, object:"lineup", wide:94}]; tolerance in % (default 3).', {
    framing: z.array(z.object({ t: z.number().min(0), object: z.string(), across: z.number().optional(), down: z.number().optional(), tall: z.number().optional(), wide: z.number().optional(), tolerance: z.number().positive().optional() }).strict()).max(40).optional(),
  }, async ({ framing } = {}) => {
    const { project } = await getLive();
    const a = ops.runPhysicsAudit(project);
    if (framing?.length) { const f = checkFraming(project, framing); return { framing: f, framingOk: f.every(x => x.ok), pass: a.pass, issues: a.issues.length }; }
    const model = [];
    if (project.duration > 30) model.push(`Timeline ${project.duration}s exceeds Seedance 2.5 max (30s)`);
    if (project.duration > 45) model.push(`Timeline ${project.duration}s exceeds HappyWan 4.0 max (45s)`);
    return { ...a, modelLimits: model, pass: a.pass && !model.some(m => m.includes('HappyWan')) };
  });

  // 13. render ---------------------------------------------------------------
  tool(server, 'studio_preview', 'Look at the live project. t = one moment (a small picture, no file). t0 + t1 = a stretch of movement: a strip of moments, the map from above with the trails of camera and props (dots = even time steps: far apart = fast), and a small looping GIF in exports/. Use it after every visual change; use t0 / t1 for moves, throws and catches. Also says in words what is in frame.', {
    t: z.number().min(0).optional().describe('PLAYBACK seconds'), t0: z.number().min(0).optional().describe('With t1: look at a whole stretch instead'), t1: z.number().min(0).optional(), panels: z.number().int().min(3).max(24).optional().describe('With t0 / t1: pictures in the strip (default 8; over 12 come as two strips)'), gif: z.boolean().optional().describe('With t0 / t1: false = no GIF file'),
    width: z.number().int().min(160).max(1280).optional().describe('Pixels (default 640)'),
    look: z.enum(['hybrid', 'depth', 'greybox', 'sketch']).optional().describe('Only for this picture'),
    project: z.string().optional().describe('A saved version by name: look at it without loading it (the live window stays as it is)'),
    compare: z.string().optional().describe('Side by side: the name of a pinned reference still. Its picture comes back next to this frame, at the still\'s time unless t is given, with how far the framing is off'),
  }, async ({ t, t0, t1, panels, gif, width = 640, look, project: other, compare }) => {
    if (compare) {
      const project = await projectFor(other), { still, image } = await stillPicture(project, compare), at = Math.min(t ?? still.t ?? 0, project.duration);
      const r = await picture({ project: look ? { ...project, look } : project, mode: 'preview', t: at, width });
      const score = still.targets?.length ? matchScore(project, still, at) : null;
      return { ok: true, t: at, first: 'this frame', second: `reference still "${still.name}"`, framing: ops.framingReport(project, at).slice(0, 6).map(f => f.text), ...(score ? { match: score } : { hint: 'Give the still framing targets (studio_match_frame) to get numbers for how far off the frame is' }), _image: r.image, _images: [image] };
    }
    if (t0 !== undefined || t1 !== undefined) {
      const project = await projectFor(other), a = t0 ?? 0, b = Math.min(t1 ?? project.duration, project.duration); if (!(b > a + 0.05)) throw new Error('t1 must be after t0');
      if (panels > 12) {   // more than one strip holds: two strips, each half of the stretch
        const m = +((a + b) / 2).toFixed(3), src = look ? { ...project, look } : project, n1 = Math.ceil(panels / 2);
        const r1 = await picture({ project: src, mode: 'motion', t0: a, t1: m, panels: n1, gif: false }, false), r2 = await picture({ project: src, mode: 'motion', t0: m, t1: b, panels: panels - n1, gif: false }, false);
        return { ok: true, from: a, to: b, strips: [r1.times, r2.times], note: `${panels} pictures came as two strips (${a}–${m}s and ${m}–${+b.toFixed(2)}s)`, pictures: 'first strip, second strip, then the map from above', _images: [r1.image, r2.image, r1.map] };
      }
      const r = await picture({ project: look ? { ...project, look } : project, mode: 'motion', t0: a, t1: b, panels, gif }, false), au = ops.runPhysicsAudit(project);
      return { ok: true, from: a, to: b, strip: r.times, framing: { [`${a}s`]: ops.framingReport(project, a).slice(0, 4).map(f => f.text), [`${+b.toFixed(2)}s`]: ops.framingReport(project, b).slice(0, 4).map(f => f.text) }, moves: au.moves?.filter(m => m.t1 > a && m.t0 < b), ...(r.gif ? { gif: r.gif } : {}), pictures: 'first the strip, then the map from above', _images: [r.image, r.map] };
    }
    if (t === undefined) throw new Error('Give t for one moment, or t0 and t1 for a stretch');
    const project = await projectFor(other), r = await picture({ project: look ? { ...project, look } : project, mode: 'preview', t: Math.min(t, project.duration), width });
    return { ok: true, t, width: r.width, height: r.height, now: ops.activeObjects(project, t), framing: ops.framingReport(project, Math.min(t, project.duration)).slice(0, 6).map(f => f.text), _image: r.image };
  });

  tool(server, 'studio_render', 'Render the live project. The picture comes back inline and as a file in exports/. modes: still (2K PNG, DOF + adaptive 9–64-sample motion blur), still4k, depth (crisp B&W depth PNG), sheet (storyboard: 12 even steps, or times[], or useMarkers; each panel shows its time, what the objects are doing, and a red border when the camera breaks a rig limit), mp4 (full take or start/end slice; the inline picture is 6 frames from the finished file). Times are PLAYBACK seconds.', {
    mode: z.enum(['still', 'still4k', 'depth', 'sheet', 'mp4']),
    t: z.number().optional().describe('Time for still/depth (default 0)'),
    start: z.number().optional(), end: z.number().optional(),
    times: z.array(z.number().min(0)).min(1).max(24).optional().describe('sheet only: one panel per time'),
    useMarkers: z.boolean().optional().describe('sheet only: one panel per timeline marker'),
    inline: z.boolean().optional().describe('false = only the file path, no picture'),
    width: z.number().int().optional(), height: z.number().int().optional(),
  }, async ({ mode, t = 0, start, end, width, height, times, useMarkers, inline = true }, extra) => {
    if (mode !== 'sheet' && (times || useMarkers)) throw new Error(`times and useMarkers only work with mode sheet (got ${mode})`);
    if (mode === 'sheet' && (width || height)) throw new Error('width and height have no effect on a sheet');
    const { project } = await getLive();
    const ar = ({ '16:9': 16 / 9, '9:16': 9 / 16, '21:9': 21 / 9, '4:5': 4 / 5, '3:2': 3 / 2, '1:1': 1 })[project.aspect] || 16 / 9;
    let w = width, h = height;
    if (mode === 'still4k' && !w) { w = ar >= 1 ? 3840 : Math.round(3840 * ar); h = ar >= 1 ? Math.round(3840 / ar) : 3840; }
    const payload = { project, source: 'mcp', mode: mode === 'still4k' ? 'still' : mode, width: w, height: h,
      start: mode === 'mp4' ? (start ?? 0) : t, end: mode === 'mp4' ? (end ?? project.duration) : undefined, tag: mode === 'still4k' ? '4k' : undefined };
    await api('/api/live/activity', { method: 'POST', body: { source: 'mcp', text: `Rendering ${mode.toUpperCase()}…` } });
    if (mode !== 'mp4') {
      if (useMarkers && !project.markers.length) throw new Error('useMarkers: the project has no markers (add them with studio_set_markers)');
      const d = await withRenderProgress(extra, () => picture({ ...payload, times: useMarkers ? project.markers.slice(0, 24).map(m => m.t) : times }, inline));
      return { ok: true, mode, file: d.path, relative: d.output, bytes: d.bytes, width: d.width, height: d.height, ...(d.panels ? { panels: d.panels } : {}), _image: d.image };
    }
    const r = await withRenderProgress(extra, (renderId) => api('/api/render-offline', { method: 'POST', body: { ...payload, renderId, strip: inline }, timeoutMs: 30 * 60 * 1000 }));
    if (!r.data.ok) throw new Error(r.data.error || 'Render failed');
    return { ok: true, mode, file: r.data.path, relative: r.data.output, bytes: r.data.bytes, ...(r.data.stripFrames ? { pictureShowsTimes: r.data.stripFrames.map(n => +((payload.start || 0) + n / (project.fps || 24)).toFixed(2)) } : {}), _image: r.data.image };
  });

  // 14. prompt ---------------------------------------------------------------
  tool(server, 'studio_compile_prompt', 'Compile the zero-drift prompt from the exact live camera: image (Nano Banana / Seedream / Flux comp at time t), happywan (HappyWan 4.0 ≤45s), or seedance (Seedance 2.5 ≤30s).', {
    mode: z.enum(['image', 'happywan', 'seedance']),
    t: z.number().optional(),
  }, async ({ mode, t = 0 }) => {
    const { project } = await getLive();
    const prof = await getProfile();
    return ops.compilePrompt(project, t, mode, prof);
  });

  // 15. undo / redo ----------------------------------------------------------
  tool(server, 'studio_undo', 'Undo the last change to the live project (Claude\'s or the user\'s). steps > 1 undoes several; toRev goes back to exactly how the project was after the call that returned that rev.', {
    steps: z.number().int().min(1).max(50).optional(),
    toRev: z.number().int().optional().describe('The rev number an earlier tool call returned'),
  }, async ({ steps = 1, toRev }) => {
    await ensureServer();
    if (toRev !== undefined) {
      const d = (await api('/api/live/undo', { method: 'POST', body: { source: 'mcp', toRev } })).data;
      if (!d.ok) throw new Error(d.error);
      await look();
      return { ok: true, reverted: d.reverted, rev: d.rev, canUndo: d.canUndo, canRedo: d.canRedo };
    }
    const reverted = [];
    let last = null;
    for (let i = 0; i < steps; i++) {
      last = (await api('/api/live/undo', { method: 'POST', body: { source: 'mcp' } })).data;
      if (!last.ok) break;
      reverted.push(last.reverted);
    }
    await look();
    return { ok: reverted.length > 0, reverted, rev: last?.rev, canUndo: last?.canUndo, canRedo: last?.canRedo };
  });

  tool(server, 'studio_redo', 'Redo the last undone change.', {}, async () => {
    await ensureServer();
    const r = (await api('/api/live/redo', { method: 'POST', body: { source: 'mcp' } })).data;
    await look();
    return { ok: r.ok, restored: r.reverted, rev: r.rev };
  });

  // Resources ---------------------------------------------------------------
  server.registerResource('studio-profile', 'framezero://profile', {
    title: 'Morphist Previs studio profile', description: 'studio.profile.json — personal defaults, saved moves, prompt rules', mimeType: 'application/json',
  }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(await getProfile(), null, 2) }] }));

  server.registerResource('live-project', 'framezero://project/live', {
    title: 'Live Morphist Previs project', description: 'The project currently open in the studio (includes manual UI edits)', mimeType: 'application/json',
  }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify((await getLive()).project, null, 2) }] }));

  return server;
}

// ---------------------------------------------------------------------------
async function main() {
  const server = buildServer();
  await server.connect(new StdioServerTransport());
  log(`ready (studio ${BASE})`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main().catch((e) => { log('fatal', e); process.exit(1); });
void fs; void startedChild;
