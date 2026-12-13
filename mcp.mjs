#!/usr/bin/env node
/**
 * FrameZero Studio — Claude MCP server (stdio).
 *
 *   claude mcp add framezero -- node "<path>/mcp.mjs"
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
import { requestAppWindow } from './lib/app_window.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.FRAMEZERO_PORT || process.env.PORT || 5811);
const BASE = `http://127.0.0.1:${PORT}`;
const VERSION = '2.0.0';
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
      headers: { 'X-FrameZero-Client': 'mcp', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const txt = await res.text();
    let data; try { data = JSON.parse(txt); } catch { data = { raw: txt }; }
    if (!res.ok && data && data.ok !== false) data.ok = false;
    return { status: res.status, data };
  } finally { clearTimeout(timer); }
}

async function isUp() {
  try { const r = await api('/api/health', { timeoutMs: 1500 }); return r.status === 200 && r.data.studio === 'FrameZero'; }
  catch { return false; }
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
  throw new Error(`Could not start FrameZero studio server on ${BASE}`);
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

async function pushLive(project, label) {
  const { data } = await api('/api/live', { method: 'POST', body: { project, source: 'mcp', label, clientId: 'mcp' } });
  if (!data.ok) throw new Error(data.error || 'Live sync failed');
  if (!data.clients) showStudio().catch(err => log('open window:', err.message));   // not awaited: edits never wait for a window
  return data;
}

/** A project name no saved file uses yet (so nothing is ever overwritten). */
async function freeName(name) { return (await api(`/api/free-name?name=${encodeURIComponent(name)}`)).data.name; }

async function getProfile() {
  await ensureServer();
  return (await api('/api/profile')).data || {};
}

// ---------------------------------------------------------------------------
// Tool helpers
// ---------------------------------------------------------------------------
const ok = (obj) => ({ content: [{ type: 'text', text: typeof obj === 'string' ? obj : JSON.stringify(obj, null, 2) }] });
const fail = (err) => ({ isError: true, content: [{ type: 'text', text: `Error: ${err?.message || err}` }] });

function tool(server, name, description, shape, handler) {
  server.registerTool(name, { description, inputSchema: shape }, async (args, extra) => {
    try { return ok(await handler(args || {}, extra)); } catch (e) { log(name, 'failed:', e.message); return fail(e); }
  });
}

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

/** Standard mutate → push → compact report. */
async function mutate(label, fn) {
  const { project } = await getLive();
  const result = await fn(project);
  const next = result.project;
  const live = await pushLive(next, typeof label === 'function' ? label(result) : label);
  const audit = ops.runPhysicsAudit(next);
  const { project: _drop, ...rest } = result;
  return { ok: true, label: typeof label === 'function' ? label(result) : label, rev: live.rev, liveClients: live.clients,
    ...rest, audit: { pass: audit.pass, issues: audit.issues } };
}

const vec3 = z.array(z.number()).length(3);
const rangeShape = {
  shot: z.number().int().min(1).optional().describe('1-based shot index (window between cuts). Overrides t0/t1.'),
  t0: z.number().min(0).optional().describe('Range start in playback seconds'),
  t1: z.number().min(0).optional().describe('Range end in playback seconds'),
};

// ---------------------------------------------------------------------------
// Server definition
// ---------------------------------------------------------------------------
export function buildServer() {
  const server = new McpServer(
    { name: 'framezero-studio', version: VERSION },
    { instructions:
      'FrameZero Studio is a local 3D camera/optical previs studio (Hybrid Depth environment + basic-colour pill subjects + real lens DOF & shutter motion blur) for AI image comps and HappyWan 4.0 (≤45s) / Seedance 2.5 (≤30s) video previs. ' +
      'Use these tools whenever the user talks about their scene, shot, camera or FrameZero, even in casual words ("make the camera circle the person"). ' +
      'All tools edit ONE live project that is mirrored instantly into the studio window on the user\'s screen. The user is usually not a 3D expert: describe results in plain words, not coordinates. ' +
      'Start with studio_open + studio_get_state. Coordinates: metres, Y-up, -Z is "into the scene". Times are playback seconds. ' +
      'Prefer studio_camfix / studio_apply_move for camera changes, check studio_audit, then studio_compile_prompt and studio_render. studio_undo reverts the last change (yours or the user\'s).' },
  );

  // 1. open ------------------------------------------------------------------
  tool(server, 'studio_open', 'Start FrameZero Studio if needed and show its window on the user\'s screen (opens it, or brings it to the front). Use it when the user asks to see or open the studio; the first edit of a session also opens the window by itself. Returns the URL and how many studio windows are connected.', {
    openBrowser: z.boolean().optional().describe('Show the window on screen (default true); false only checks the connection'),
  }, async ({ openBrowser = true }) => {
    const s = await ensureServer();
    let health = (await api('/api/health')).data;
    let opened = false;
    if (openBrowser) { opened = (await showStudio(true)).open; health = (await api('/api/health')).data; }
    return { url: `${BASE}/`, serverStarted: s.started, browserOpened: opened, liveClients: health.clients, rev: health.rev, dataDir: health.dataDir,
      ...(health.clients ? {} : { hint: 'No studio window is open. Ask the user to open "FrameZero Studio" from the desktop.' }) };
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
    starter: z.enum(['alley_chase', 'product_comp', 'dialogue_two', 'minimal_void']).optional(),
    duration: z.number().min(1).max(120).optional(),
    aspect: z.enum(['16:9', '9:16', '21:9', '4:5', '3:2', '1:1']).optional(),
    save: z.boolean().optional().describe('Also write projects/<name>.json now (default true)'),
  }, async ({ name: wanted, starter = 'minimal_void', duration, aspect, save = true }) => {
    await ensureServer();
    const name = await freeName(wanted);
    const p = ops.normalizeProject({ ...ops.createStarterScene(starter), name, ...(aspect ? { aspect } : {}) });
    if (duration) {
      ops.setDuration(p, duration);   // subjects keep their speed
      p.keyframes = p.keyframes.filter(k => k.t <= duration);
      p.cuts = p.cuts.filter(c => c < duration - 0.05);
    }
    if (!p.keyframes.length) p.keyframes = ops.createStarterScene('minimal_void').keyframes.slice(0, 1);
    const live = await pushLive(p, `New project "${name}" (${starter})`);
    let file = null;
    if (save) file = (await api(`/api/projects/${encodeURIComponent(name)}`, { method: 'POST', body: p })).data.file;
    return { ok: true, name: p.name, file, rev: live.rev, shots: ops.shotList(p) };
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
  tool(server, 'studio_get_state', 'Return the live project (including the user\'s latest manual edits), per-shot list, evaluated camera telemetry (position, aim, lens, f-stop, focus, FOV, velocity m/s, rotation °/s, distance to hero, 3-clock state) and the physics audit.', {
    times: z.array(z.number()).optional().describe('Playback times to evaluate telemetry at (default: start + middle of every shot + end)'),
    full: z.boolean().optional().describe('Return the complete raw project JSON too (default false)'),
  }, async ({ times, full }) => {
    const { project, summary } = await getLive();
    const out = { rev: summary.rev, lastChange: { source: summary.source, label: summary.label }, liveClients: summary.clients, canUndo: summary.canUndo, ...ops.stateSummary(project, times) };
    if (full) out.project = project;
    return out;
  });

  // 5. objects ---------------------------------------------------------------
  const objShape = z.object({
    id: z.string().optional().describe('Existing id to update, or new id'),
    kind: z.enum(['pill', 'box', 'pillar', 'cone', 'vehicle', 'cue']).optional(),
    name: z.string().optional(),
    color: z.string().optional().describe('Hex colour; pills should use muted basics (e.g. #c96a5b terracotta, #5d7ea3 slate blue)'),
    size: vec3.optional().describe('[width, height, depth] metres'),
    posStart: vec3.optional().describe('Position at story time 0 ([x, y, z], y = ground)'),
    posEnd: vec3.optional().describe('Position at the end of story time (linear motion)'),
    rotY: z.number().optional().describe('Yaw in radians (facing dot is local +Z)'),
    facingDot: z.boolean().optional(),
    cueStart: z.number().optional().describe('VFX cue visible from (playback s)'),
    cueEnd: z.number().optional(),
    keepMotion: z.boolean().optional().describe('When updating posStart only, keep the existing posEnd'),
  });
  tool(server, 'studio_set_objects', 'Add, update or remove scene objects: hero pills (subjects), boxes/walls, pillars, cones (trees), vehicles and timed emissive VFX cues. Also sets the tracked subject the camera aims/focuses on.', {
    upsert: z.array(objShape).optional(),
    remove: z.array(z.string()).optional(),
    trackedSubject: z.string().nullable().optional().describe('Object id to track (null = free aim)'),
  }, async (a) => mutate(
    (r) => `Objects: ${r.touched.length ? 'set ' + r.touched.join(', ') : ''}${r.removed.length ? ' removed ' + r.removed.join(', ') : ''}${a.trackedSubject !== undefined ? ` · tracking ${a.trackedSubject || 'off'}` : ''}`.trim(),
    (p) => ops.setObjects(p, a)));

  // 6. camera / keyframes / cuts / optics -------------------------------------
  tool(server, 'studio_set_camera', 'Set (or create) one camera keyframe at time t. Unspecified fields keep the value the camera currently has at t.', {
    t: z.number().min(0),
    pos: vec3.optional(), aim: vec3.optional(),
    lens: z.number().min(8).max(300).optional(), roll: z.number().optional(),
    aperture: z.number().min(1.2).max(22).optional(), focusDist: z.number().nullable().optional(),
    easing: z.enum(['catmull', 'ease', 'robo_snap', 'linear', 'hold']).optional(),
  }, async (a) => mutate(`Camera key @ ${a.t.toFixed(2)}s${a.lens ? ` · ${a.lens}mm` : ''}${a.aperture ? ` f/${a.aperture}` : ''}`,
    (p) => ops.setKeyframes(p, { keyframes: [a] })));

  tool(server, 'studio_set_keyframes', 'Bulk edit camera keyframes: upsert by time, replace all, remove times, or clear a range.', {
    mode: z.enum(['upsert', 'replace']).optional(),
    keyframes: z.array(z.object({ t: z.number(), pos: vec3.optional(), aim: vec3.optional(), lens: z.number().optional(), roll: z.number().optional(),
      aperture: z.number().optional(), focusDist: z.number().nullable().optional(), easing: z.enum(['catmull', 'ease', 'robo_snap', 'linear', 'hold']).optional() })).optional(),
    removeTimes: z.array(z.number()).optional(),
    clearRange: z.array(z.number()).length(2).optional(),
  }, async (a) => mutate((r) => `Keyframes ${a.mode === 'replace' ? 'replaced' : 'edited'} (${r.count} total)`, (p) => ops.setKeyframes(p, a)));

  tool(server, 'studio_set_cuts', 'Set / add / remove hard cuts (playback seconds). Each new shot automatically gets its own starting key so cuts never interpolate.', {
    cuts: z.array(z.number()).optional().describe('Full replacement list'),
    add: z.array(z.number()).optional(), remove: z.array(z.number()).optional(),
  }, async (a) => mutate((r) => `Cuts: ${r.cuts.map(c => c.toFixed(2) + 's').join(', ') || 'none'} (${r.shots.length} shots)`, (p) => ops.setCuts(p, a)));

  tool(server, 'studio_set_optics', 'Set framing & optics. Global: aspect, sensor, look (hybrid|depth|greybox|sketch), shutterAngle, dofEnabled, autoFocus, overlay, duration (subjects keep their speed: posEnd moves along), fps. Per-key over a shot/range (or whole timeline): lens mm, aperture f-stop, focusDist (m, null = auto), roll.', {
    ...rangeShape,
    aspect: z.enum(['16:9', '9:16', '21:9', '4:5', '3:2', '1:1']).optional(),
    sensor: z.enum(['full_frame', 'super35', 'medium_format', 'anamorphic_2x']).optional(),
    look: z.enum(['hybrid', 'depth', 'greybox', 'sketch']).optional(),
    shutterAngle: z.number().min(0).max(360).optional(),
    dofEnabled: z.boolean().optional(), autoFocus: z.boolean().optional(), motionBlurPreview: z.boolean().optional(),
    overlay: z.enum(['thirds', 'golden', 'cross', 'safe', 'none']).optional(),
    duration: z.number().min(1).max(120).optional(), fps: z.number().min(1).max(120).optional(),
    lens: z.number().min(8).max(300).optional(), aperture: z.number().min(1.2).max(22).optional(),
    focusDist: z.number().nullable().optional(), roll: z.number().optional(),
  }, async (a) => mutate(() => {
    const parts = Object.entries(a).filter(([k, v]) => v !== undefined && !['t0', 't1'].includes(k)).map(([k, v]) => k === 'lens' ? `${v}mm` : k === 'aperture' ? `f/${v}` : `${k}=${v}`);
    return `Optics: ${parts.join(' · ')}`;
  }, (p) => ops.setOptics(p, a)));

  // 7. moves -----------------------------------------------------------------
  tool(server, 'studio_apply_move', `Apply a built-in or saved signature camera move to a shot or time window (replaces keys in that window, sets the rig for that shot). Built-ins: ${ops.CAMERA_MOVES.map(m => `${m.id} (${m.desc})`).join('; ')}.`, {
    move: z.string().describe('Built-in move id or saved move name'),
    ...rangeShape,
    subject: z.string().optional().describe('Object id the move is built around (default tracked subject / first pill)'),
    lens: z.number().optional(), aperture: z.number().optional(),
  }, async (a) => mutate((r) => `Applied ${r.applied} ${r.range[0].toFixed(2)}–${r.range[1].toFixed(2)}s`, async (p) => ops.applyMove(p, a, await getProfile())));

  // 8. camfix ----------------------------------------------------------------
  tool(server, 'studio_camfix', 'Deterministic camera fix over a shot / range / single time, with an undo snapshot. ops: closer (m toward aim), dolly (m along view axis, camera+aim), truck (m sideways), rise (m up), pan (deg yaw), tilt (deg pitch), roll (deg), lens (set mm via value), zoom (multiply focal length by amount), look_at (objectId or point). Keys are created at the range ends if missing.', {
    op: z.enum(['closer', 'dolly', 'truck', 'rise', 'pan', 'tilt', 'roll', 'lens', 'zoom', 'look_at']),
    ...rangeShape,
    t: z.number().optional().describe('Single time instead of a range'),
    amount: z.number().optional(), value: z.number().optional(),
    objectId: z.string().optional(), point: vec3.optional(), track: z.boolean().optional(),
  }, async (a) => mutate((r) => `Camfix ${a.op}${a.amount != null ? ' ' + a.amount : ''}${a.value != null ? ' ' + a.value : ''}${a.objectId ? ' → ' + a.objectId : ''} on ${r.range[0].toFixed(2)}–${r.range[1].toFixed(2)}s (${r.changed.length} keys)`,
    (p) => ops.camfix(p, a)));

  // 9. rig & shake -----------------------------------------------------------
  tool(server, 'studio_set_rig_and_shake', `Set the camera rig (${Object.keys(ops.RIGS).join(', ')}), handheld shake (enabled, intensity 0–1, frequency Hz, breathing, walkBob, seed) and FPV turn banking (0–1). With shot/t0-t1 it creates a per-shot rig region; otherwise it sets the global rig.`, {
    ...rangeShape,
    rig: z.string().optional(),
    shake: z.object({ enabled: z.boolean().optional(), intensity: z.number().optional(), frequency: z.number().optional(), breathing: z.number().optional(), walkBob: z.number().optional(), seed: z.number().optional() }).optional(),
    fpvBank: z.number().min(0).max(1).optional(),
    clear: z.boolean().optional().describe('Remove the rig region in that window'),
    clearRegions: z.boolean().optional().describe('Remove all per-shot rig regions'),
  }, async (a) => mutate(`Rig ${a.rig || ''}${a.shot ? ` on shot ${a.shot}` : ''}${a.shake ? ' · shake ' + JSON.stringify(a.shake) : ''}${a.fpvBank != null ? ` · FPV bank ${a.fpvBank}` : ''}`.trim(),
    (p) => ops.setRigAndShake(p, a)));

  // 10. time warps -----------------------------------------------------------
  const warpShape = z.object({
    id: z.string().optional(), name: z.string().optional(),
    preset: z.enum(['bullet_time', 'slow_mo', 'hang_time', 'speed_burst', 'hold_camera']).optional(),
    t0: z.number().optional(), t1: z.number().optional(),
    storyScale: z.number().optional().describe('Subject/story clock speed (0.08 = near-frozen bullet time)'),
    camScale: z.number().optional().describe('Camera clock speed (1 = camera keeps moving)'),
    blend: z.number().optional().describe('Ease in/out seconds'),
  });
  tool(server, 'studio_set_time_warp', '3-clock speed ramps: add / update / remove Bullet Time, Slow-Mo, Hang Time, Speed Burst, Hold Camera blocks (storyScale = subjects, camScale = camera).', {
    add: z.array(warpShape).optional(), update: z.array(warpShape).optional(), remove: z.array(z.string()).optional(), clear: z.boolean().optional(),
  }, async (a) => mutate((r) => `Time warps: ${r.timeWarps.map(w => `${w.name} ${w.t0}–${w.t1}s`).join(', ') || 'none'}`, (p) => ops.setTimeWarp(p, a)));

  // 11. notes ----------------------------------------------------------------
  tool(server, 'studio_set_notes', 'Timestamped action beats / dialogue notes (quoted text counts as dialogue; pacing is checked at ~2.5 words/sec).', {
    notes: z.array(z.object({ t0: z.number(), t1: z.number().optional(), text: z.string() })).optional().describe('Full replacement list'),
    add: z.array(z.object({ t0: z.number(), t1: z.number().optional(), text: z.string() })).optional(),
    removeAt: z.array(z.number()).optional(),
  }, async (a) => mutate((r) => `Notes: ${r.notes.length} beats`, (p) => ops.setNotes(p, a)));

  tool(server, 'studio_set_markers', 'Timeline markers / bookmarks: named moments (e.g. "impact", "logo reveal") shown as flags on the ruler; the user jumps between them with [ and ].', {
    markers: z.array(z.object({ t: z.number(), label: z.string().optional(), color: z.string().optional() })).optional().describe('Full replacement list'),
    add: z.array(z.object({ t: z.number(), label: z.string().optional(), color: z.string().optional() })).optional(),
    removeAt: z.array(z.number()).optional(),
  }, async (a) => mutate((r) => `Markers: ${r.markers.length}`, (p) => ops.setMarkers(p, a)));

  // 12. audit ----------------------------------------------------------------
  tool(server, 'studio_audit', 'Run the full audit: rig rotation/speed limits, subject proximity, shot pacing (<0.7s / <2.0s), dialogue pace and model duration ceilings.', {}, async () => {
    const { project } = await getLive();
    const a = ops.runPhysicsAudit(project);
    const model = [];
    if (project.duration > 30) model.push(`Timeline ${project.duration}s exceeds Seedance 2.5 max (30s)`);
    if (project.duration > 45) model.push(`Timeline ${project.duration}s exceeds HappyWan 4.0 max (45s)`);
    return { ...a, modelLimits: model, pass: a.pass && !model.some(m => m.includes('HappyWan')) };
  });

  // 13. render ---------------------------------------------------------------
  tool(server, 'studio_render', 'Render via headless Chrome (+FFmpeg for MP4) from the live project. modes: still (2K PNG, DOF + adaptive 9–64-sample motion blur), still4k, depth (crisp B&W depth PNG), sheet (12-panel frames sheet), mp4 (full take or start/end slice). Returns the absolute file path.', {
    mode: z.enum(['still', 'still4k', 'depth', 'sheet', 'mp4']),
    t: z.number().optional().describe('Time for still/depth (default 0)'),
    start: z.number().optional(), end: z.number().optional(),
    width: z.number().int().optional(), height: z.number().int().optional(),
  }, async ({ mode, t = 0, start, end, width, height }, extra) => {
    const { project } = await getLive();
    const ar = ({ '16:9': 16 / 9, '9:16': 9 / 16, '21:9': 21 / 9, '4:5': 4 / 5, '3:2': 3 / 2, '1:1': 1 })[project.aspect] || 16 / 9;
    let w = width, h = height;
    if (mode === 'still4k' && !w) { w = ar >= 1 ? 3840 : Math.round(3840 * ar); h = ar >= 1 ? Math.round(3840 / ar) : 3840; }
    const payload = { project, source: 'mcp', mode: mode === 'still4k' ? 'still' : mode, width: w, height: h,
      start: mode === 'mp4' ? (start ?? 0) : t, end: mode === 'mp4' ? (end ?? project.duration) : undefined, tag: mode === 'still4k' ? '4k' : undefined };
    await api('/api/live/activity', { method: 'POST', body: { source: 'mcp', text: `Rendering ${mode.toUpperCase()}…` } });
    const r = await withRenderProgress(extra, (renderId) => api('/api/render-offline', { method: 'POST', body: { ...payload, renderId }, timeoutMs: 30 * 60 * 1000 }));
    if (!r.data.ok) throw new Error(r.data.error || 'Render failed');
    return { ok: true, mode, file: r.data.path, relative: r.data.output, bytes: r.data.bytes };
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
  tool(server, 'studio_undo', 'Undo the last change to the live project (Claude\'s or the user\'s). steps > 1 undoes several.', {
    steps: z.number().int().min(1).max(50).optional(),
  }, async ({ steps = 1 }) => {
    await ensureServer();
    const reverted = [];
    let last = null;
    for (let i = 0; i < steps; i++) {
      last = (await api('/api/live/undo', { method: 'POST', body: { source: 'mcp' } })).data;
      if (!last.ok) break;
      reverted.push(last.reverted);
    }
    return { ok: reverted.length > 0, reverted, rev: last?.rev, canUndo: last?.canUndo, canRedo: last?.canRedo };
  });

  tool(server, 'studio_redo', 'Redo the last undone change.', {}, async () => {
    await ensureServer();
    const r = (await api('/api/live/redo', { method: 'POST', body: { source: 'mcp' } })).data;
    return { ok: r.ok, restored: r.reverted, rev: r.rev };
  });

  // Resources ---------------------------------------------------------------
  server.registerResource('studio-profile', 'framezero://profile', {
    title: 'FrameZero studio profile', description: 'studio.profile.json — personal defaults, saved moves, prompt rules', mimeType: 'application/json',
  }, async (uri) => ({ contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(await getProfile(), null, 2) }] }));

  server.registerResource('live-project', 'framezero://project/live', {
    title: 'Live FrameZero project', description: 'The project currently open in the studio (includes manual UI edits)', mimeType: 'application/json',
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
