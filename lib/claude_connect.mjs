// Connects / disconnects the Morphist Previs MCP server in Claude on this computer.
//  - Claude desktop app (chats): mcpServers in claude_desktop_config.json, the file Claude documents for this
//  - Claude Code: the official `claude mcp add --scope user`; ~/.claude.json is only read here
// Only the "framezero" entry is ever touched, and the desktop file is backed up before its first change.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NAME = 'framezero';
const entry = () => ({ command: process.execPath, args: [path.join(ROOT, 'mcp.mjs')] });
const samePath = (a, b) => Boolean(a && b) && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const isOurs = (e) => Boolean(e) && samePath(e.args?.[0], entry().args[0]) && fs.existsSync(e.command || '');

/** {} when missing; throws when unreadable, so a damaged settings file is never replaced. */
function readJSON(fp) {
  if (!fs.existsSync(fp)) return {};
  const txt = fs.readFileSync(fp, 'utf8').replace(/^\uFEFF/, '');
  return txt.trim() ? JSON.parse(txt) : {};
}

/** Every data folder a Claude desktop app uses here (newer versions moved it from %APPDATA% to %LOCALAPPDATA%\Claude-Data). */
function desktopDirs() {
  if (process.env.FRAMEZERO_CLAUDE_DESKTOP_DIR) return [process.env.FRAMEZERO_CLAUDE_DESKTOP_DIR].filter(d => fs.existsSync(d));
  const home = os.homedir();
  if (process.platform === 'darwin') return [path.join(home, 'Library', 'Application Support', 'Claude')].filter(d => fs.existsSync(d));
  const moved = path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Claude-Data');
  const dirs = fs.existsSync(moved)
    ? fs.readdirSync(moved, { withFileTypes: true }).filter(d => d.isDirectory() && /^claude/i.test(d.name)).map(d => path.join(moved, d.name)) : [];
  const old = path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude');
  if (fs.existsSync(old) && !fs.readdirSync(old).some(f => f.startsWith('.user-data-left'))) dirs.push(old);
  return dirs;
}
const desktopFile = (dir) => path.join(dir, 'claude_desktop_config.json');

const codeFile = () => process.env.FRAMEZERO_CLAUDE_JSON || path.join(process.env.CLAUDE_CONFIG_DIR || os.homedir(), '.claude.json');

function findCli() {
  if (process.env.FRAMEZERO_CLAUDE_CLI != null) return process.env.FRAMEZERO_CLAUDE_CLI || null;
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const found = [path.join(os.homedir(), '.local', 'bin', exe), ...(process.env.PATH || '').split(path.delimiter).map(d => path.join(d, exe))]
    .filter(f => fs.existsSync(f));
  if (found.length) return found[0];
  const bundled = [];   // the copy inside the desktop app: claude-code/<version>/<build>/claude.exe
  for (const dir of desktopDirs()) {
    const base = path.join(dir, 'claude-code');
    if (!fs.existsSync(base)) continue;
    for (const v of fs.readdirSync(base)) {
      const vd = path.join(base, v);
      if (!/^\d/.test(v) || !fs.statSync(vd).isDirectory()) continue;
      for (const f of [path.join(vd, exe), ...fs.readdirSync(vd).map(b => path.join(vd, b, exe))]) if (fs.existsSync(f)) bundled.push({ v, f });
    }
  }
  bundled.sort((a, b) => b.v.localeCompare(a.v, undefined, { numeric: true }));
  return bundled[0]?.f || null;
}

export function claudeStatus() {
  const out = { desktop: { found: false, connected: false }, code: { found: false, connected: false } };
  for (const dir of desktopDirs()) {
    out.desktop.found = true;
    try { if (isOurs(readJSON(desktopFile(dir)).mcpServers?.[NAME])) out.desktop.connected = true; } catch (err) { out.desktop.error = `Claude's settings file could not be read (${err.message})`; }
  }
  if (fs.existsSync(codeFile())) {
    out.code.found = true;
    try { out.code.connected = isOurs(readJSON(codeFile()).mcpServers?.[NAME]); } catch (err) { out.code.error = err.message; }
  }
  out.connected = out.desktop.connected || out.code.connected;
  return out;
}

function editDesktop(fp, change) {
  const cfg = readJSON(fp);
  change(cfg);
  if (fs.existsSync(fp) && !fs.existsSync(`${fp}.before-framezero`)) fs.copyFileSync(fp, `${fp}.before-framezero`);
  const tmp = `${fp}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cfg, null, 2), 'utf8');
  for (let i = 0; ; i++) {
    try { fs.renameSync(tmp, fp); return; } catch (err) {
      if (i >= 12) { fs.rmSync(tmp, { force: true }); throw err; }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40);
    }
  }
}

function cli(args) {
  const exe = findCli();
  if (!exe) return { ok: false, error: 'Claude Code was not found' };
  const r = spawnSync(exe, args, { encoding: 'utf8', timeout: 25000, windowsHide: true, cwd: os.homedir() });
  return { ok: r.status === 0, error: (r.stderr || r.stdout || r.error?.message || '').trim() };
}

/** Adds Morphist Previs wherever it is missing. Safe to call on every start. */
export function connectClaude() {
  const before = claudeStatus(), errors = [], added = [];
  for (const dir of desktopDirs()) {
    try {
      if (isOurs(readJSON(desktopFile(dir)).mcpServers?.[NAME])) continue;
      editDesktop(desktopFile(dir), (cfg) => { cfg.mcpServers = { ...(cfg.mcpServers || {}), [NAME]: entry() }; });
      if (!added.includes('desktop')) added.push('desktop');
    } catch (err) { errors.push(`Claude app: ${err.message}`); }
  }
  if (before.code.found && !before.code.connected && !before.code.error) {
    let exists = false;
    try { exists = Boolean(readJSON(codeFile()).mcpServers?.[NAME]); } catch { /* reported by status */ }
    if (exists) cli(['mcp', 'remove', '--scope', 'user', NAME]);   // an older entry pointing somewhere else
    const e = entry(), r = cli(['mcp', 'add', '--scope', 'user', NAME, '--', e.command, ...e.args]);
    if (r.ok) added.push('code'); else errors.push(`Claude Code: ${r.error}`);
  }
  return { ...claudeStatus(), added, errors };
}

export function disconnectClaude() {
  const errors = [];
  for (const dir of desktopDirs()) {
    try {
      if (readJSON(desktopFile(dir)).mcpServers?.[NAME]) editDesktop(desktopFile(dir), (cfg) => { delete cfg.mcpServers[NAME]; });
    } catch (err) { errors.push(`Claude app: ${err.message}`); }
  }
  let inCode = false;
  try { inCode = Boolean(readJSON(codeFile()).mcpServers?.[NAME]); } catch { /* unreadable: leave it */ }
  if (inCode) { const r = cli(['mcp', 'remove', '--scope', 'user', NAME]); if (!r.ok) errors.push(`Claude Code: ${r.error}`); }
  return { ...claudeStatus(), errors };
}

// `node lib/claude_connect.mjs connect|disconnect|status` (the server runs it this way, so the studio never waits for Claude's CLI)
if (process.argv[1] && samePath(process.argv[1], fileURLToPath(import.meta.url))) {
  const act = process.argv[2];
  console.log(JSON.stringify(act === 'connect' ? connectClaude() : act === 'disconnect' ? disconnectClaude() : claudeStatus()));
}
