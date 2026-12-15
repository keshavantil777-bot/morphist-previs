#!/usr/bin/env node
/**
 * Morphist Previs — Local Server (127.0.0.1:5811)
 * Zero external npm dependencies required to run the full studio.
 *
 *  - Serves public/ UI (Three.js vendored in public/vendor → works 100% offline)
 *  - Projects / profile / exports REST API
 *  - LIVE SYNC BRIDGE: one authoritative "live project" shared by every open studio tab and the
 *    Claude MCP server (mcp.mjs). Changes arrive by POST /api/live and fan out over Server-Sent
 *    Events (GET /api/live/events) in milliseconds. Server-side undo/redo history covers BOTH
 *    UI edits and MCP edits.
 *  - Pictures (still / depth / sheet / preview) come from one hidden browser page that stays open
 *    (lib/picture_engine.mjs); MP4 renders spawn render.mjs (headless Chrome + FFmpeg).
 *  - /api/models: imported GLB / OBJ shapes (lib/model_import.mjs), stored in models/.
 *
 * Env: FRAMEZERO_IDLE_MIN (stop after N minutes without a window or a request; unset = run until stopped),
 *      PORT (default 5811), FRAMEZERO_DATA_DIR (projects/, exports/, studio.profile.json; default = here)
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import { claudeStatus } from './lib/claude_connect.mjs';
import { codeStamp, openFolder } from './lib/app_window.mjs';
import { takePicture, warmUp } from './lib/picture_engine.mjs';
import { parseModel } from './lib/model_import.mjs';
import { safeName, repairProject, ASPECTS } from './public/presets.js';   // dependency-free module shared with the browser

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5811);
const HOST = '127.0.0.1';

const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.resolve(process.env.FRAMEZERO_DATA_DIR || __dirname);
const PROJECTS_DIR = path.join(DATA_DIR, 'projects');
const TRASH_DIR = path.join(PROJECTS_DIR, '.trash');
const EXPORTS_DIR = path.join(DATA_DIR, 'exports');
const MODELS_DIR = path.join(DATA_DIR, 'models');       // imported 3D shapes, made on first import
const STILLS_DIR = path.join(DATA_DIR, 'stills');       // reference pictures pinned to a project
const TEMPLATES_DIR = path.join(DATA_DIR, 'templates'), THUMBS_DIR = path.join(DATA_DIR, '.thumbs');
const CHECKPOINTS_DIR = path.join(DATA_DIR, 'checkpoints');
const PROFILE_PATH = path.join(DATA_DIR, 'studio.profile.json');
const LIVE_PATH = path.join(DATA_DIR, '.live_session.json');
const APP_STATE_PATH = path.join(DATA_DIR, '.app_state.json');
const BUILD = codeStamp();

fs.mkdirSync(PROJECTS_DIR, { recursive: true });
fs.mkdirSync(EXPORTS_DIR, { recursive: true });
if (!fs.existsSync(PROFILE_PATH)) {
  const src = path.join(__dirname, 'studio.profile.json');
  fs.writeFileSync(PROFILE_PATH, fs.existsSync(src) ? fs.readFileSync(src, 'utf8') : '{}', 'utf8');
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.mjs':  'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.mp4':  'video/mp4',
  '.webm': 'video/webm',
  '.svg':  'image/svg+xml',
  '.ico':  'image/x-icon',
  '.glb':  'model/gltf-binary',
};

function readBody(req, limit = 200 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('Request body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function readJSON(req) {
  const txt = await readBody(req);
  const body = txt ? JSON.parse(txt) : {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw Object.assign(new Error('Expected a JSON object'), { status: 400 });
  return body;
}

function sendJSON(res, status, obj) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj, null, 2));
}

function writeFileAtomic(fp, text) {
  const tmp = `${fp}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, 'utf8');
  // OneDrive, antivirus and editors lock files for a moment on Windows: retry instead of failing the save
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, fp); return; } catch (err) {
      if (i >= 12 || !['EPERM', 'EACCES', 'EBUSY'].includes(err.code)) { fs.rmSync(tmp, { force: true }); throw err; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
    }
  }
}

// ============================================================================
// LIVE PROJECT STATE + HISTORY + SSE FAN-OUT
// ============================================================================
const live = {
  project: null,
  rev: 0,
  revs: [0],     // every revision number the current state has had (undo brings an old one back under a new number)
  source: 'none',
  label: '',
  updatedAt: 0,
  undo: [],      // [{project, label, source}]
  redo: [],
  lastPush: { source: '', label: '', clientId: '', at: 0 },
};
const activity = []; // [{at, source, text}]
const sseClients = new Map(); // id -> { res, clientId, kind }
let sseSeq = 0;

try {
  if (fs.existsSync(LIVE_PATH)) {
    const saved = JSON.parse(fs.readFileSync(LIVE_PATH, 'utf8'));
    if (saved?.project) { live.project = repairProject(saved.project); live.rev = 1; live.revs = [1]; live.source = 'restore'; }
  }
} catch (err) {   // start fresh, but keep the unreadable file: it may hold unsaved work
  const kept = path.join(DATA_DIR, `.live_session.corrupt_${Date.now()}.json`);
  try { fs.renameSync(LIVE_PATH, kept); console.error(`Last session unreadable (${err.message}); kept as ${kept}`); } catch { /* ignore */ }
}

let persistTimer = null;
function persistLiveSoon() {
  if (persistTimer) return;   // throttle, not debounce: continuous edits must still reach the disk
  persistTimer = setTimeout(() => {
    persistTimer = null;
    try { writeFileAtomic(LIVE_PATH, JSON.stringify({ project: live.project, savedAt: Date.now() })); } catch { /* ignore */ }
  }, 600);
}

function persistLiveNow() {
  if (!persistTimer) return;
  clearTimeout(persistTimer); persistTimer = null;
  try { writeFileAtomic(LIVE_PATH, JSON.stringify({ project: live.project, savedAt: Date.now() })); } catch { /* ignore */ }
}

function broadcast(event, data, exceptClientId = null) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const [, c] of sseClients) {
    if (exceptClientId && c.clientId === exceptClientId) continue;
    try { c.res.write(payload); } catch { /* dropped */ }
  }
}

function logActivity(source, text) {
  const item = { at: Date.now(), source, text };
  activity.push(item);
  if (activity.length > 200) activity.shift();
  broadcast('activity', item);
  return item;
}

function liveSummary() {
  return {
    rev: live.rev,
    source: live.source,
    label: live.label,
    updatedAt: live.updatedAt,
    canUndo: live.undo.length > 0,
    canRedo: live.redo.length > 0,
    undoLabel: live.undo.at(-1)?.label || null,
    redoLabel: live.redo.at(-1)?.label || null,
    clients: [...sseClients.values()].filter(c => c.kind === 'studio').length,
  };
}

/** Replace the live project. Coalesces rapid same-gesture UI updates into one undo step. */
function setLiveProject(project, { source = 'ui', label = 'Edit', clientId = '', history = true } = {}) {
  const now = Date.now();
  const lp = live.lastPush;
  const coalesce = source === lp.source && label === lp.label && clientId === lp.clientId && now - lp.at < 1200 && source !== 'mcp';   // each of Claude's calls is its own step, so every rev it got can be undone to
  if (history && live.project && !coalesce) {
    live.undo.push({ project: live.project, label, source, revs: live.revs });
    if (live.undo.length > 150) live.undo.shift();
    live.redo = [];
  }
  live.lastPush = { source, label, clientId, at: now };
  live.project = project;
  live.rev += 1;
  live.revs = [live.rev];
  live.source = source;
  live.label = label;
  live.updatedAt = now;
  persistLiveSoon();
  broadcast('project', { rev: live.rev, project, source, label, clientId, ...liveSummary() });
  if (source !== 'ui') logActivity(source, label);
}

/** Back to exactly how the project was at revision `rev` (as returned by earlier edits). Null when that is no longer possible. */
function undoToRev(rev, source, clientId) {
  if (live.revs.includes(rev)) return [];
  const at = live.undo.findLastIndex(e => e.revs.includes(rev));
  if (at < 0) return null;
  const reverted = [];
  while (live.undo.length > at) reverted.push(stepHistory('undo', source, clientId).label);
  return reverted;
}

function stepHistory(dir, source, clientId) {
  const from = dir === 'undo' ? live.undo : live.redo;
  const to = dir === 'undo' ? live.redo : live.undo;
  const entry = from.pop();
  if (!entry) return null;
  to.push({ project: live.project, label: entry.label, source: entry.source, revs: live.revs });
  live.project = entry.project;
  live.rev += 1;
  live.revs = [...(entry.revs || []), live.rev];
  live.source = source;
  live.label = `${dir === 'undo' ? 'Undo' : 'Redo'}: ${entry.label}`;
  live.updatedAt = Date.now();
  live.lastPush = { source: '', label: '', clientId: '', at: 0 };
  persistLiveSoon();
  broadcast('project', { rev: live.rev, project: live.project, source, label: live.label, clientId, history: true, ...liveSummary() });
  logActivity(source, live.label);
  return entry;
}

// ============================================================================
// PROJECT FILES
// ============================================================================
function listProjects() {
  return fs.readdirSync(PROJECTS_DIR)
    .filter(f => f.endsWith('.json') && !f.startsWith('.'))
    .map(f => {
      const fp = path.join(PROJECTS_DIR, f);
      const st = fs.statSync(fp);
      let meta = {};
      try {
        const pj = JSON.parse(fs.readFileSync(fp, 'utf8'));
        meta = {
          duration: pj.duration, aspect: pj.aspect, look: pj.look,
          shots: (pj.cuts || []).length + 1, objects: (pj.objects || []).length,
          keyframes: (pj.keyframes || []).length, thumbnail: pj.thumbnail || null,
        };
      } catch { meta = { corrupt: true }; }
      return { name: f.replace(/\.json$/, ''), mtime: st.mtimeMs, ...meta };
    })
    .sort((a, b) => b.mtime - a.mtime);
}

/** `want` if no project file has it yet, else want_2, want_3… (case-insensitive like the Windows file system). */
function freeProjectName(want) {
  const taken = new Set(fs.readdirSync(PROJECTS_DIR).map(f => f.toLowerCase()));
  const free = (n) => !taken.has(`${safeName(n)}.json`.toLowerCase());
  if (free(want)) return String(want);
  const stem = [...safeName(want)].slice(0, 58).join('');
  let i = 2;
  while (!free(`${stem}_${i}`)) i++;
  return `${stem}_${i}`;
}

function projectPath(name) {
  const raw = path.join(PROJECTS_DIR, `${name}.json`);   // files saved under the older ASCII-only rule keep their exact name
  if (/^[A-Za-z0-9_-]+$/.test(name) && fs.existsSync(raw)) return raw;
  return path.join(PROJECTS_DIR, `${safeName(name)}.json`);
}

// ============================================================================
// OFFLINE RENDER (render.mjs)
// ============================================================================
/** Long edge 2048 (stills) in the project's aspect, unless a size is given. */
function pictureSize(project, { width, height }, longEdge) {
  const ar = (ASPECTS[project.aspect] || ASPECTS['16:9']).ratio;
  if (width && height) return [width, height];
  if (width) return [width, Math.round(width / ar)];
  if (height) return [Math.round(height * ar), height];
  return ar >= 1 ? [longEdge, Math.round(longEdge / ar)] : [Math.round(longEdge * ar), longEdge];
}

async function runPicture(payload) {
  const project = payload.project || live.project, mode = payload.mode;
  if (!project) return { ok: false, error: 'No project to render (open the studio or load a project first).' };
  try {
    const [width, height] = pictureSize(project, payload, mode === 'preview' ? 640 : 2048), t = payload.t ?? payload.start ?? 0;
    const r = await takePicture(PORT, repairProject(structuredClone(project)), { mode, t, width, height, times: payload.times, inlineWidth: payload.inlineWidth, file: mode !== 'preview' });
    const out = { ok: true, mode, width: r.width, height: r.height, ...(r.panels ? { panels: r.panels } : {}), ...(r.jpeg ? { image: r.jpeg } : {}) };
    if (!r.png) return out;
    const tag = payload.tag ? `_${safeName(payload.tag)}` : '', outName = `${safeName(project.name || 'shot')}_${mode}${tag}_${Date.now()}.png`, outPath = path.join(EXPORTS_DIR, outName);
    fs.writeFileSync(outPath, Buffer.from(r.png, 'base64'));
    return { ...out, output: `exports/${outName}`, path: outPath, bytes: fs.statSync(outPath).size };
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
}

/** A stretch of the take to judge movement by: strip of moments, top view with trails, and a small looping GIF in exports/. */
async function runMotion(payload) {
  const project = payload.project || live.project;
  if (!project) return { ok: false, error: 'No project to render (open the studio or load a project first).' };
  try {
    const r = await takePicture(PORT, repairProject(structuredClone(project)), { mode: 'motion', t0: payload.t0, t1: payload.t1, panels: payload.panels, gif: payload.gif !== false, width: payload.width });
    const out = { ok: true, mode: 'motion', image: r.strip, map: r.map, times: r.times };
    if (r.frames?.length) {
      const name = `${safeName(project.name || 'shot')}_motion_${Date.now()}.gif`, file = path.join(EXPORTS_DIR, name);
      const done = await new Promise((resolve) => {
        const c = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'image2pipe', '-framerate', String(r.fps), '-c:v', 'mjpeg', '-i', '-', '-vf', 'split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer:bayer_scale=4', '-loop', '0', file], { windowsHide: true });
        c.on('error', () => resolve(false)); c.on('close', (code) => resolve(code === 0)); c.stdin.on('error', () => {});
        for (const f of r.frames) c.stdin.write(Buffer.from(f, 'base64')); c.stdin.end();
      });
      if (done && fs.existsSync(file)) Object.assign(out, { gif: file, output: `exports/${name}` });
    }
    return out;
  } catch (err) { return { ok: false, error: String(err?.message || err) }; }
}

/** Six frames from the finished video side by side, so it can be judged without opening it. */
function videoStrip(file, frames) {
  return new Promise((resolve) => {
    const picks = [...new Set([0, 1, 2, 3, 4, 5].map(i => Math.round(i * (frames - 1) / 5)))];
    const c = spawn('ffmpeg', ['-v', 'error', '-i', file, '-vf', `select='${picks.map(n => `eq(n,${n})`).join('+')}',scale=320:320:force_original_aspect_ratio=decrease,tile=${picks.length}x1:padding=4`, '-frames:v', '1', '-f', 'image2pipe', '-c:v', 'mjpeg', '-q:v', '4', '-'], { windowsHide: true });
    const parts = [];
    c.stdout.on('data', d => parts.push(d)); c.on('error', () => resolve(null));
    c.on('close', () => resolve(parts.length ? { image: Buffer.concat(parts).toString('base64'), frames: picks } : null));
  });
}

function runRender(payload) {
  if (payload.mode === 'motion') return runMotion(payload);
  if (['still', 'depth', 'sheet', 'preview'].includes(payload.mode)) return runPicture(payload);
  return new Promise((resolve) => {
    const project = payload.project || live.project;
    if (!project) return resolve({ ok: false, error: 'No project to render (open the studio or load a project first).' });
    const mode = 'mp4';
    const name = safeName(project.name || 'shot');
    const tmpProj = path.join(os.tmpdir(), `framezero_render_${name}_${Date.now()}.json`);
    fs.writeFileSync(tmpProj, JSON.stringify(project, null, 2), 'utf8');
    const ext = 'mp4';
    const tag = payload.tag ? `_${safeName(payload.tag)}` : '';
    const outName = `${name}_${mode}${tag}_${Date.now()}.${ext}`;
    const outPath = path.join(EXPORTS_DIR, outName);
    const args = [
      path.join(__dirname, 'render.mjs'),
      '--project', tmpProj, '--out', outPath, '--mode', mode, '--port', String(PORT),
    ];
    if (payload.start != null) args.push('--start', String(payload.start));
    if (payload.end != null) args.push('--end', String(payload.end));
    if (payload.t != null) args.push('--start', String(payload.t));
    if (payload.width) args.push('--width', String(payload.width));
    if (payload.height) args.push('--height', String(payload.height));
    const child = spawn(process.execPath, args, { cwd: __dirname });
    let stdout = '', stderr = '';
    child.stdout.on('data', d => {
      stdout += d.toString();
      const m = [...d.toString().matchAll(/frame (\d+)\/(\d+)/g)].pop();   // render.mjs logs every 24 frames
      if (m && payload.renderId) broadcast('render', { id: payload.renderId, done: Number(m[1]), total: Number(m[2]) });
    });
    child.stderr.on('data', d => { stderr += d.toString(); });
    child.on('close', async code => {
      fs.rmSync(tmpProj, { force: true });
      if (code === 0 && fs.existsSync(outPath)) {
        const count = Number(/Rendering (\d+) frames/.exec(stdout)?.[1] || 0), strip = payload.strip && count ? await videoStrip(outPath, count) : null;
        resolve({ ...(strip ? { image: strip.image, stripFrames: strip.frames } : {}), ok: true, mode, output: `exports/${outName}`, path: outPath, bytes: fs.statSync(outPath).size, log: stdout.trim() });
      } else {
        resolve({ ok: false, error: (stderr || stdout || `render.mjs exited ${code}`).trim() });
      }
    });
  });
}

// ============================================================================
// APP LIFE CYCLE + CLAUDE CONNECTION
// ============================================================================
let lastUse = Date.now(), busy = 0, mcpSeenAt = 0;

function stopServer() {
  persistLiveNow();
  setTimeout(() => process.exit(0), 80);   // let the answer out first
}
const idleMin = Number(process.env.FRAMEZERO_IDLE_MIN || 0);
if (idleMin > 0) setInterval(() => { if (!sseClients.size && !busy && Date.now() - lastUse > idleMin * 60000) stopServer(); }, Math.min(15000, idleMin * 20000)).unref();

function claudeInfo() { return { ...claudeStatus(), mcpSeenAt }; }
let claudeJob = Promise.resolve();
/** Runs in a child process, one at a time: Claude's own CLI needs a second or two and the studio must stay responsive. */
function changeClaude(action) {
  claudeJob = claudeJob.then(() => new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(__dirname, 'lib', 'claude_connect.mjs'), action], { windowsHide: true });
    let out = '', err = '';
    c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { err += d; });
    c.on('error', (e) => { err += e.message; resolve({ errors: [err] }); });
    c.on('close', () => { try { resolve(JSON.parse(out)); } catch { resolve({ errors: [err.trim() || 'No answer'] }); } });
  }));
  return claudeJob;
}

// ============================================================================
// HTTP ROUTER
// ============================================================================
/** Only this machine's own pages may talk to the studio: blocks other websites (Origin) and DNS rebinding (Host). */
function isLocalRequest(req) {
  const host = req.headers.host || '';
  if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/i.test(host)) return false;
  const origin = req.headers.origin;
  return !origin || origin.toLowerCase() === `http://${host.toLowerCase()}`;
}

const server = http.createServer(async (req, res) => {
  lastUse = Date.now(); busy++;
  res.once('close', () => { busy--; lastUse = Date.now(); });
  try {
    if (!isLocalRequest(req)) return sendJSON(res, 403, { ok: false, error: 'Morphist Previs only answers its own pages on this computer' });
    const url = new URL(`http://${HOST}:${PORT}${req.url.startsWith('/') ? req.url : '/'}`);   // not new URL(url, base): "//" throws
    const p = url.pathname;
    if (req.headers['x-framezero-client'] === 'mcp') mcpSeenAt = Date.now();

    if (p === '/api/health') {
      return sendJSON(res, 200, { ok: true, studio: 'FrameZero', port: PORT, dataDir: DATA_DIR, build: BUILD, ...liveSummary() });
    }
    if (p === '/api/shutdown' && req.method === 'POST') { sendJSON(res, 200, { ok: true }); return stopServer(); }
    if (p === '/api/open-exports' && req.method === 'POST') return sendJSON(res, 200, { ok: process.env.FRAMEZERO_NO_OPEN ? true : await openFolder(EXPORTS_DIR) });

    // --- Claude connection ('auto' = on every app start, unless the user disconnected it) ---
    if (p === '/api/claude' && req.method === 'GET') return sendJSON(res, 200, claudeInfo());
    if (p === '/api/claude' && req.method === 'POST') {
      const { action } = await readJSON(req);
      if (!['auto', 'connect', 'disconnect'].includes(action)) return sendJSON(res, 400, { ok: false, error: 'Unknown action' });
      let off = false;
      try { off = Boolean(JSON.parse(fs.readFileSync(APP_STATE_PATH, 'utf8')).claudeOff); } catch { /* first run */ }
      if (action === 'auto' && off) return sendJSON(res, 200, { ok: true, ...claudeInfo() });
      if (action !== 'auto') writeFileAtomic(APP_STATE_PATH, JSON.stringify({ claudeOff: action === 'disconnect' }));   // first: an app start meanwhile must respect it
      const r = await changeClaude(action === 'disconnect' ? 'disconnect' : 'connect');
      broadcast('claude', claudeInfo());
      return sendJSON(res, 200, { ok: !r.errors?.length, added: r.added || [], errors: r.errors || [], ...claudeInfo() });
    }

    // --- Profile ---
    if (p === '/api/profile' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(fs.readFileSync(PROFILE_PATH, 'utf8'));
    }
    if (p === '/api/profile' && req.method === 'POST') {
      const body = await readJSON(req);
      writeFileAtomic(PROFILE_PATH, JSON.stringify(body, null, 2));
      broadcast('profile', body);
      return sendJSON(res, 200, { ok: true });
    }

    // --- Live sync bridge ---
    if (p === '/api/live' && req.method === 'GET') {
      return sendJSON(res, 200, { project: live.project, ...liveSummary() });
    }
    // Tools from before the update know none of today's fields: they would answer "ok" and drop them. Say what to do instead.
    if (req.headers['x-framezero-client'] === 'mcp' && !req.headers['x-framezero-tools'] && req.method === 'POST' && p.startsWith('/api/live') && p !== '/api/live/activity') {
      return sendJSON(res, 409, { ok: false, error: 'Nothing was changed: Morphist Previs was updated, but this Claude app still runs the old Morphist Previs tools it loaded when it was opened. The files and settings are fine. Ask the user to quit the Claude app completely (right-click the Claude icon near the clock, Quit; closing the window is not enough), open it again and start a new chat. The new version has the tool studio_set_object_keys.' });
    }
    if (p === '/api/live' && req.method === 'POST') {
      const body = await readJSON(req);
      if (!body.project || typeof body.project !== 'object') return sendJSON(res, 400, { ok: false, error: 'Missing project' });
      // A caller that worked from an older revision is told, instead of wiping what happened meanwhile
      if (body.ifRev !== undefined && live.project && Number(body.ifRev) !== live.rev) return sendJSON(res, 409, { ok: false, conflict: true, error: `The project changed meanwhile (it is at rev ${live.rev}, not ${body.ifRev})`, project: live.project, ...liveSummary() });
      let next;
      try { next = repairProject(body.project); } catch (err) { return sendJSON(res, 400, { ok: false, error: err.message }); }
      setLiveProject(next, {
        source: body.source || 'ui', label: body.label || 'Edit', clientId: body.clientId || '', history: body.history !== false,
      });
      if (body.source === 'mcp' && !process.env.FRAMEZERO_NO_WARMUP) warmUp(PORT);   // Claude usually looks at a picture next
      return sendJSON(res, 200, { ok: true, ...liveSummary() });
    }
    if ((p === '/api/live/undo' || p === '/api/live/redo') && req.method === 'POST') {
      const body = await readJSON(req);
      if (body.toRev !== undefined) {
        const reverted = undoToRev(Number(body.toRev), body.source || 'ui', body.clientId || '');
        return sendJSON(res, 200, { ok: Boolean(reverted), reverted, ...(reverted ? {} : { error: `Revision ${body.toRev} is not in the undo history (reachable: ${live.undo.slice(-20).flatMap(e => e.revs).join(', ') || 'none'})` }), ...liveSummary() });
      }
      const entry = stepHistory(p.endsWith('undo') ? 'undo' : 'redo', body.source || 'ui', body.clientId || '');
      return sendJSON(res, 200, { ok: Boolean(entry), reverted: entry?.label || null, project: live.project, ...liveSummary() });
    }
    if (p === '/api/live/activity' && req.method === 'GET') {
      return sendJSON(res, 200, { activity: activity.slice(-80) });
    }
    if (p === '/api/live/activity' && req.method === 'POST') {
      const body = await readJSON(req);
      return sendJSON(res, 200, { ok: true, item: logActivity(body.source || 'mcp', String(body.text || '').slice(0, 300)) });
    }
    if (p === '/api/live/events' && req.method === 'GET') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const id = ++sseSeq;
      const clientId = url.searchParams.get('clientId') || `anon_${id}`;
      const kind = url.searchParams.get('kind') || 'studio';
      sseClients.set(id, { res, clientId, kind });
      res.write(`retry: 1000\nevent: hello\ndata: ${JSON.stringify({ project: live.project, ...liveSummary(), activity: activity.slice(-30) })}\n\n`);
      const ping = setInterval(() => { try { res.write(`event: ping\ndata: {"t":${Date.now()}}\n\n`); } catch { /* */ } }, 15000);
      broadcast('presence', liveSummary());
      req.on('close', () => { clearInterval(ping); sseClients.delete(id); broadcast('presence', liveSummary()); });
      return;
    }

    // --- Projects ---
    if (p === '/api/projects' && req.method === 'GET') {
      const items = listProjects();
      return sendJSON(res, 200, { projects: items.map(i => i.name), items });
    }
    if (p === '/api/free-name' && req.method === 'GET') {
      return sendJSON(res, 200, { name: freeProjectName(url.searchParams.get('name') || 'untitled') });
    }
    const mDup = p.match(/^\/api\/projects\/([^/]+)\/duplicate$/);
    if (mDup && req.method === 'POST') {
      const src = projectPath(decodeURIComponent(mDup[1]));
      if (!fs.existsSync(src)) return sendJSON(res, 404, { ok: false, error: 'Not found' });
      const body = await readJSON(req);
      const newName = safeName(freeProjectName(body.newName || `${[...path.basename(src, '.json')].slice(0, 55).join('')}_copy`));
      const pj = JSON.parse(fs.readFileSync(src, 'utf8'));
      pj.name = newName;
      writeFileAtomic(projectPath(newName), JSON.stringify(pj, null, 2));
      return sendJSON(res, 200, { ok: true, name: newName, file: `projects/${newName}.json` });
    }
    if (p.startsWith('/api/projects/')) {
      const fp = projectPath(decodeURIComponent(p.slice('/api/projects/'.length)));
      const name = path.basename(fp, '.json');
      if (req.method === 'GET') {
        if (!fs.existsSync(fp)) return sendJSON(res, 404, { error: 'Not found' });
        res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(fs.readFileSync(fp, 'utf8'));
      }
      if (req.method === 'POST') {
        const body = await readJSON(req);
        if (!body || typeof body !== 'object' || !Array.isArray(body.keyframes)) {
          return sendJSON(res, 400, { ok: false, error: 'Not a Morphist Previs project (missing keyframes[])' });
        }
        writeFileAtomic(fp, JSON.stringify(body, null, 2));
        broadcast('projects', { changed: name });
        return sendJSON(res, 200, { ok: true, name, file: `projects/${name}.json`, savedAt: Date.now() });
      }
      if (req.method === 'DELETE') {
        if (!fs.existsSync(fp)) return sendJSON(res, 404, { ok: false, error: 'Not found' });
        fs.mkdirSync(TRASH_DIR, { recursive: true });
        fs.renameSync(fp, path.join(TRASH_DIR, `${name}_${Date.now()}.json`)); // recoverable, never hard-deleted
        broadcast('projects', { deleted: name });
        return sendJSON(res, 200, { ok: true, trashed: `projects/.trash/` });
      }
    }

    // --- My own templates: a project without its animation ---
    if (p === '/api/templates' && req.method === 'GET') {
      const items = fs.existsSync(TEMPLATES_DIR) ? fs.readdirSync(TEMPLATES_DIR).filter(f => f.endsWith('.json')).map(f => ({ name: path.basename(f, '.json'), mtime: fs.statSync(path.join(TEMPLATES_DIR, f)).mtimeMs })).sort((a, b) => b.mtime - a.mtime) : [];
      return sendJSON(res, 200, { items });
    }
    if (p.startsWith('/api/templates/')) {
      const name = safeName(decodeURIComponent(p.slice('/api/templates/'.length))), fp = path.join(TEMPLATES_DIR, `${name}.json`);
      if (req.method === 'POST') {
        const body = await readJSON(req); if (!Array.isArray(body?.keyframes)) return sendJSON(res, 400, { ok: false, error: 'Not a Morphist Previs project' });
        fs.mkdirSync(TEMPLATES_DIR, { recursive: true }); writeFileAtomic(fp, JSON.stringify(body, null, 2)); return sendJSON(res, 200, { ok: true, name });
      }
      if (!fs.existsSync(fp)) return sendJSON(res, 404, { ok: false, error: 'Not found' });
      if (req.method === 'DELETE') { fs.mkdirSync(TRASH_DIR, { recursive: true }); fs.renameSync(fp, path.join(TRASH_DIR, `template_${name}_${Date.now()}.json`)); return sendJSON(res, 200, { ok: true }); }
      return sendJSON(res, 200, JSON.parse(fs.readFileSync(fp, 'utf8')));
    }
    // --- Small pictures for the start screen, made when they are asked for and kept until the project changes ---
    if (p.startsWith('/api/thumbs/') && req.method === 'GET') {
      const name = safeName(decodeURIComponent(p.slice('/api/thumbs/'.length))), mine = url.searchParams.has('template'), src = mine ? path.join(TEMPLATES_DIR, `${name}.json`) : projectPath(name), out = path.join(THUMBS_DIR, `${mine ? 'template_' : ''}${name}.jpg`);
      if (!fs.existsSync(src)) return sendJSON(res, 404, { ok: false, error: 'Not found' });
      if (!fs.existsSync(out) || fs.statSync(out).mtimeMs < fs.statSync(src).mtimeMs) {
        try { const pj = repairProject(JSON.parse(fs.readFileSync(src, 'utf8'))), [width, height] = pictureSize(pj, {}, 384), r = await takePicture(PORT, pj, { mode: 'preview', t: pj.duration * 0.35, width, height, inlineWidth: 384, file: false }); fs.mkdirSync(THUMBS_DIR, { recursive: true }); fs.writeFileSync(out, Buffer.from(r.jpeg, 'base64')); }
        catch (err) { return sendJSON(res, 503, { ok: false, error: String(err?.message || err) }); }
      }
      res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=31536000' });
      return fs.createReadStream(out).on('error', () => res.destroy()).pipe(res);
    }

    // --- Reference stills (pictures only, kept on this computer) ---
    if (p === '/api/stills' && req.method === 'POST') {
      const { filename, data } = await readJSON(req), raw = Buffer.from(String(data || '').replace(/^data:[^,]*,/, ''), 'base64');
      const kind = raw.length > 12 && (raw[0] === 0x89 && raw[1] === 0x50 ? '.png' : raw[0] === 0xff && raw[1] === 0xd8 ? '.jpg' : raw.toString('latin1', 0, 4) === 'RIFF' && raw.toString('latin1', 8, 12) === 'WEBP' ? '.webp' : null);
      if (!kind) return sendJSON(res, 400, { ok: false, error: 'A reference still must be a PNG, JPG or WebP picture' });
      fs.mkdirSync(STILLS_DIR, { recursive: true });
      const stem = safeName(path.basename(String(filename || 'still'), path.extname(String(filename || '')))); let name = stem + kind;
      for (let n = 2; fs.existsSync(path.join(STILLS_DIR, name)) && !fs.readFileSync(path.join(STILLS_DIR, name)).equals(raw); n++) name = `${stem}_${n}${kind}`;
      fs.writeFileSync(path.join(STILLS_DIR, name), raw);
      return sendJSON(res, 200, { ok: true, file: name });
    }
    if (p.startsWith('/api/stills/') && req.method === 'GET') {
      const want = path.basename(decodeURIComponent(p.slice('/api/stills/'.length))), fp = path.join(STILLS_DIR, want);
      if (!/\.(png|jpe?g|webp)$/i.test(want) || !fs.existsSync(fp)) return sendJSON(res, 404, { ok: false, error: 'Not found' });
      res.writeHead(200, { 'Content-Type': MIME[path.extname(fp).toLowerCase()] || 'image/webp', 'Cache-Control': 'no-store' });
      return fs.createReadStream(fp).on('error', () => res.destroy()).pipe(res);
    }

    // --- Named checkpoints of the live project ---
    if (p === '/api/checkpoints') {
      const body = req.method === 'POST' ? await readJSON(req) : {}, proj = safeName(body.project?.name || url.searchParams.get('project') || live.project?.name || 'untitled'), dir = path.join(CHECKPOINTS_DIR, proj);
      if (req.method === 'POST') {
        const data = body.project || live.project; if (!data) return sendJSON(res, 400, { ok: false, error: 'Nothing to keep yet' });
        if (!String(body.name || '').trim()) return sendJSON(res, 400, { ok: false, error: 'A checkpoint needs a name' });
        fs.mkdirSync(dir, { recursive: true });
        writeFileAtomic(path.join(dir, `${safeName(body.name)}.json`), JSON.stringify({ name: String(body.name), savedAt: Date.now(), project: data }));
        return sendJSON(res, 200, { ok: true, name: String(body.name) });
      }
      const items = fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json')).map(f => { try { const c = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); return { name: c.name, savedAt: c.savedAt, project: c.project }; } catch { return null; } }).filter(Boolean).sort((a, b) => b.savedAt - a.savedAt) : [];
      const want = url.searchParams.get('name');
      if (want) { const c = items.find(i => i.name.toLowerCase() === want.toLowerCase()); return c ? sendJSON(res, 200, { ok: true, ...c }) : sendJSON(res, 404, { ok: false, error: `There is no checkpoint "${want}" (${items.map(i => i.name).join(', ') || 'none saved'})` }); }
      return sendJSON(res, 200, { ok: true, items: items.map(({ name, savedAt }) => ({ name, savedAt })) });
    }

    // --- Imported 3D shapes: raw triangles (Float32, 9 numbers each) in a 1x1x1 box ---
    if (p === '/api/models' && req.method === 'POST') {
      const { filename, data, upAxis } = await readJSON(req);
      let m;
      try { m = parseModel(filename, Buffer.from(String(data || ''), 'base64'), { upAxis }); } catch (err) { return sendJSON(res, 400, { ok: false, error: err instanceof SyntaxError || err instanceof RangeError ? 'The model file is damaged or incomplete' : err.message }); }
      fs.mkdirSync(MODELS_DIR, { recursive: true });
      const stem = safeName(path.basename(String(filename), path.extname(String(filename)))), raw = Buffer.from(m.positions.buffer);
      let name = stem;   // the same file again keeps its name; another file with that name gets its own
      for (let n = 2; fs.existsSync(path.join(MODELS_DIR, `${name}.bin`)) && !fs.readFileSync(path.join(MODELS_DIR, `${name}.bin`)).equals(raw); n++) name = `${stem}_${n}`;
      fs.writeFileSync(path.join(MODELS_DIR, `${name}.bin`), raw);
      return sendJSON(res, 200, { ok: true, model: name, proportions: m.proportions, fileSize: m.fileSize, triangles: m.triangles, sourceTriangles: m.sourceTriangles });
    }
    if (p.startsWith('/api/models/') && req.method === 'GET') {
      const fp = path.join(MODELS_DIR, `${safeName(decodeURIComponent(p.slice('/api/models/'.length)))}.bin`);
      if (!fs.existsSync(fp)) return sendJSON(res, 404, { ok: false, error: 'Not found' });
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
      return fs.createReadStream(fp).on('error', () => res.destroy()).pipe(res);
    }

    // --- Save client-rendered PNG/dataURL into exports/ ---
    if (p === '/api/export-file' && req.method === 'POST') {
      const { filename, dataUrl } = await readJSON(req);
      const given = path.extname(String(filename || '')), ext = /^\.[a-z0-9]{1,5}$/i.test(given) ? given : '.png';
      const stem = safeName(path.basename(String(filename || 'export'), given));
      let clean = stem + ext;   // never overwrite an earlier export
      for (let n = 2; fs.existsSync(path.join(EXPORTS_DIR, clean)); n++) clean = `${stem}_${n}${ext}`;
      const m = /^data:[^,]*;base64,/.exec(String(dataUrl || ''));   // the type may carry parameters (video/webm;codecs=vp9)
      const bytes = m ? Buffer.from(String(dataUrl).slice(m[0].length), 'base64') : null;
      if (!bytes?.length) return sendJSON(res, 400, { ok: false, error: 'Missing or empty dataUrl' });
      const outPath = path.join(EXPORTS_DIR, clean);
      fs.writeFileSync(outPath, bytes);
      return sendJSON(res, 200, { ok: true, path: `exports/${clean}`, abs: outPath });
    }

    // --- Offline headless render (mp4 | still | depth | sheet) ---
    if (p === '/api/render-offline' && req.method === 'POST') {
      const payload = await readJSON(req);
      // Long takes render for many minutes, but HTTP clients (Node fetch, so MCP: measured 306 s) drop a response that
      // stays silent for ~5 min. After 20 s, commit to 200 and trickle whitespace (valid before JSON); callers check `ok`.
      const beat = setInterval(() => {
        if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.write(' ');
      }, 20000);
      let out;
      try { out = await runRender(payload); } finally { clearInterval(beat); }
      if (out.ok && out.output) logActivity(payload.source || 'ui', `Rendered ${out.mode.toUpperCase()} → ${out.output}`);
      if (res.headersSent) return res.end(JSON.stringify(out));
      return sendJSON(res, out.ok ? 200 : 500, out);
    }

    // --- Exports listing (read-only) ---
    if (p === '/api/exports' && req.method === 'GET') {
      const items = fs.readdirSync(EXPORTS_DIR).map(f => ({ name: f, mtime: fs.statSync(path.join(EXPORTS_DIR, f)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime).slice(0, 100);
      return sendJSON(res, 200, { dir: EXPORTS_DIR, items });
    }

    // --- Static files from public/ ---
    const rel = p === '/' ? 'index.html' : decodeURIComponent(p).replace(/^\/+/, '');
    const filePath = path.resolve(PUBLIC_DIR, rel);
    if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      return res.end('Forbidden');
    }
    if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(filePath).on('error', () => res.destroy()).pipe(res);   // unhandled, a locked file would stop the server
  } catch (err) {
    if (!res.headersSent) sendJSON(res, err?.status || (err instanceof SyntaxError || err instanceof URIError ? 400 : 500), { ok: false, error: String(err?.message || err) });
    else res.end();
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is already in use — Morphist Previs may already be running at http://${HOST}:${PORT}`);
    process.exit(2);
  }
  throw err;
});

server.listen(PORT, HOST, () => {
  console.log(`\n  Morphist Previs running at  http://${HOST}:${PORT}`);
  console.log(`  Data folder:                 ${DATA_DIR}`);
  console.log(`  Live sync:                   SSE /api/live/events  (MCP: node mcp.mjs)\n`);
});
