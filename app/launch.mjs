// What "Morphist Previs.exe" runs: make sure the studio server is up, connect Claude, open the window.
//   node app/launch.mjs [--no-window]      exit 0 = fine · anything else = the last stderr line is shown to the user
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.FRAMEZERO_PORT || process.env.PORT || 5811);
const BASE = `http://127.0.0.1:${PORT}`;
const LOG = path.join(ROOT, 'studio.log');
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const fail = (msg) => { console.error(msg); process.exit(1); };

if (Number(process.versions.node.split('.')[0]) < 20) fail(`Morphist Previs needs Node.js 20 or newer (this is ${process.versions.node}). Get it from nodejs.org.`);
const { codeStamp, openAppWindow } = await import('../lib/app_window.mjs');

/** null = nothing there · {studio:'FrameZero', …} = our server · {other:true} = a different program */
async function health() {
  try {
    const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(2500) });
    const d = await r.json().catch(() => ({}));
    return d.studio === 'FrameZero' ? d : { other: true };
  } catch (err) { return err.cause?.code === 'ECONNREFUSED' ? null : { other: true }; }
}
const otherProgram = () => fail(`Another program is using port ${PORT}, which Morphist Previs needs. Close that program (or restart the computer) and try again.`);

let h = await health();
if (h?.other) { await sleep(1500); h = await health(); }
if (h?.other) otherProgram();
if (h && h.build !== codeStamp()) {   // Morphist Previs was updated while its old server kept running
  await fetch(`${BASE}/api/shutdown`, { method: 'POST' }).catch(() => {});
  for (let i = 0; i < 30 && h; i++) { await sleep(100); h = await health(); }
  if (h) fail('An older Morphist Previs is still running. Restart the computer, then open Morphist Previs again.');
}
if (!h) {
  const out = fs.openSync(LOG, 'w');
  const child = spawn(process.execPath, [path.join(ROOT, 'serve.mjs')], {
    cwd: ROOT, detached: true, windowsHide: true, stdio: ['ignore', out, out], env: { ...process.env, PORT: String(PORT), FRAMEZERO_IDLE_MIN: process.env.FRAMEZERO_IDLE_MIN || '15' },
  });
  let died = false;
  child.once('exit', () => { died = true; });
  child.unref();
  for (let i = 0; i < 100 && !h?.ok && !died; i++) { await sleep(100); h = await health(); }
  if (!h?.ok) fail(`The studio could not start. Details are in ${LOG}`);
}
if (!process.argv.includes('--no-window') && !(await openAppWindow(`${BASE}/`))) fail('No browser could be opened. Install Google Chrome and try again.');
await fetch(`${BASE}/api/claude`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'auto' }), signal: AbortSignal.timeout(60000) }).catch(() => {});
