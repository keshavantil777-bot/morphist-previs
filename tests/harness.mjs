// Shared test harness: isolated studio server (own port + temp data dir) + headless Chrome.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function findChrome() {
  const c = [process.env.CHROME_PATH,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(os.homedir(), 'AppData\\Local\\Google\\Chrome\\Application\\chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean);
  const hit = c.find(p => fs.existsSync(p));
  if (!hit) throw new Error('Chrome not found (set CHROME_PATH)');
  return hit;
}

export async function startServer(port, env = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'framezero_test_'));
  fs.copyFileSync(path.join(ROOT, 'studio.profile.json'), path.join(dataDir, 'studio.profile.json'));
  const child = spawn(process.execPath, [path.join(ROOT, 'serve.mjs')], {
    cwd: ROOT, env: { ...process.env, PORT: String(port), FRAMEZERO_DATA_DIR: dataDir, FRAMEZERO_NO_OPEN: '1', FRAMEZERO_CLAUDE_DESKTOP_DIR: path.join(dataDir, 'claude'), FRAMEZERO_CLAUDE_JSON: path.join(dataDir, 'claude', '.claude.json'), FRAMEZERO_CLAUDE_CLI: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout.on('data', d => { log += d; });
  child.stderr.on('data', d => { log += d; });
  for (let i = 0; i < 80; i++) {
    await sleep(100);
    let health = null;
    try { const r = await fetch(`http://127.0.0.1:${port}/api/health`); if (r.ok) health = await r.json(); } catch { /* booting */ }
    // another run on the same port would answer too, and tests would silently mix data dirs
    if (health && path.resolve(health.dataDir) !== path.resolve(dataDir)) { child.kill(); throw new Error(`port ${port} is used by another studio server — set TEST_PORT`); }
    if (health) break;
    if (i === 79) throw new Error(`test server failed to start:\n${log}`);
  }
  return {
    port, dataDir, base: `http://127.0.0.1:${port}`, child,
    async stop() { child.kill(); await sleep(150); fs.rmSync(dataDir, { recursive: true, force: true }); },
  };
}

export async function launchBrowser(width = 1920, height = 1080) {
  const puppeteer = (await import('puppeteer-core')).default;
  return puppeteer.launch({
    executablePath: findChrome(), headless: true,
    args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox', `--window-size=${width},${height}`],
  });
}

/** Opens the studio and collects every console error / warning / page error / failed request. */
export async function openStudio(browser, base, { width = 1920, height = 1080, query = '', ui = 'pro' } = {}) {
  const page = await browser.newPage();
  // ui: 'pro' = every control, no welcome screen · null = a first visit
  if (ui) await page.evaluateOnNewDocument((m) => { localStorage.setItem('framezero_ui', m); localStorage.setItem('framezero_welcomed', '1'); sessionStorage.setItem('framezero_home_seen', '1'); }, ui);
  await page.setViewport({ width, height });
  const problems = [];
  page.on('console', m => {
    const t = m.type();
    if (t === 'error' || t === 'warning' || /GL_|WebGL|shader|X3595/i.test(m.text())) problems.push(`${t}: ${m.text()}`);
  });
  page.on('pageerror', e => problems.push(`pageerror: ${e.message}`));
  page.on('requestfailed', r => { if (!r.url().includes('/api/live/events')) problems.push(`requestfailed: ${r.url()}`); });
  page.on('dialog', d => { problems.push(`unexpected dialog: ${d.message()}`); d.dismiss(); });
  await page.goto(`${base}/${query}`, { waitUntil: 'networkidle2', timeout: 30000 });
  await page.waitForFunction(() => window.FRAMEZERO_API && window.FRAMEZERO_API.getState().live === true, { timeout: 15000 }).catch(() => {});
  await sleep(400);
  return { page, problems };
}

export const sleep = (ms) => new Promise(r => setTimeout(r, ms));

export async function waitFor(fn, { timeout = 5000, interval = 25, label = 'condition' } = {}) {
  const t0 = Date.now();
  let last;
  while (Date.now() - t0 < timeout) {
    last = await fn();
    if (last) return { value: last, ms: Date.now() - t0 };
    await sleep(interval);
  }
  throw new Error(`Timed out waiting for ${label}`);
}

// Tiny assertion / reporting kit
export function makeReporter(suite) {
  const results = [];
  const t0 = Date.now();
  return {
    results,
    async step(name, fn) {
      const s = Date.now();
      try {
        const note = await fn();
        results.push({ name, ok: true, ms: Date.now() - s, note: note ?? '' });
        console.log(`  ✓ ${name}${note ? `  — ${note}` : ''}  (${Date.now() - s}ms)`);
      } catch (e) {
        results.push({ name, ok: false, ms: Date.now() - s, error: e.message });
        console.log(`  ✗ ${name}\n      ${String(e.message).split('\n').join('\n      ')}`);
      }
    },
    finish() {
      const failed = results.filter(r => !r.ok);
      console.log(`\n${suite}: ${results.length - failed.length}/${results.length} passed in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      return failed.length === 0;
    },
  };
}

export function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }

export function pngSize(file) {
  const b = fs.readFileSync(file);
  assert(b.slice(1, 4).toString() === 'PNG', `${file} is not a PNG`);
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), bytes: b.length };
}
