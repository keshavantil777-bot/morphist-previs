#!/usr/bin/env node
/**
 * Morphist Previs — what Claude starts (stdio):  claude mcp add framezero -- node "<path>/mcp.mjs"
 *
 * The tools live in mcp_server.mjs. Claude keeps this process for as long as the Claude app is open, so after an update it would
 * keep offering the old tools. This thin relay therefore runs mcp_server.mjs as a child, restarts it when the code on disk
 * changes, repeats the handshake and tells Claude that the tool list changed. Keep this file small: only IT needs a Claude restart.
 */
import path from 'node:path';
import readline from 'node:readline';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { codeStamp } from './lib/app_window.mjs';

const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), 'mcp_server.mjs');
const REPLAY = 'framezero-replay';
const log = (...a) => console.error('[framezero-relay]', ...a);
const send = (msg) => process.stdout.write(`${JSON.stringify(msg)}\n`);
const stamp = () => { try { return codeStamp(); } catch { return null; } };   // a file is being replaced right now

let child = null, build = null, handshake = null, initialized = false, ready = true, closing = false;
const open = new Map(), waiting = [];   // requests Claude is waiting for · messages held back during a restart

function start(replay) {
  const c = child = spawn(process.execPath, [SERVER], { stdio: ['pipe', 'pipe', 'inherit'], env: process.env, windowsHide: true });
  build = stamp();
  c.stdin.on('error', () => {});
  readline.createInterface({ input: c.stdout }).on('line', (line) => {
    if (c !== child) return;
    let m; try { m = JSON.parse(line); } catch { return; }
    if (m.id === REPLAY) {
      if (initialized) c.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
      ready = true;
      for (const l of waiting.splice(0)) forward(l);
      send({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' });
      return log('updated to the new Morphist Previs version');
    }
    if (m.id !== undefined && !m.method) open.delete(m.id);
    process.stdout.write(`${line}\n`);
  });
  c.on('exit', (code) => {
    if (c !== child || closing) return;
    child = null; ready = true;
    log(`tools stopped (code ${code})`);
    for (const id of open.keys()) send({ jsonrpc: '2.0', id, error: { code: -32603, message: 'The Morphist Previs tools stopped unexpectedly. Try again.' } });
    open.clear(); waiting.length = 0;
  });
  if (replay && handshake) { ready = false; c.stdin.write(`${JSON.stringify({ ...handshake, id: REPLAY })}\n`); }
}
function refresh() {
  const now = stamp();
  if (child && (!ready || open.size || now === null || now === build)) return;
  const old = child;
  start(true);
  old?.kill();
}
function forward(line) {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === 'initialize') handshake = m;
  if (m.method === 'notifications/initialized') initialized = true;
  if (m.id !== undefined && m.method) open.set(m.id, true);
  child.stdin.write(`${line}\n`);
}

start(false);
readline.createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  refresh();
  if (ready) forward(line); else waiting.push(line);
}).on('close', () => { closing = true; child?.stdin.end(); setTimeout(() => { child?.kill(); process.exit(0); }, 400); });
setInterval(() => { if (handshake && child) refresh(); }, 4000).unref();
