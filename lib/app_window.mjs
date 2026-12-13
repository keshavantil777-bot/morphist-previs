// Opens the studio window, and tells whether a running server still matches the code on disk.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const APP_EXE = path.join(ROOT, 'FrameZero Studio.exe');

/** Changes whenever the code changes: the launcher then replaces an outdated server, and open windows reload themselves. */
export function codeStamp() {
  const files = ['serve.mjs', 'mcp_server.mjs', ...['lib', 'public'].flatMap(d => fs.readdirSync(path.join(ROOT, d)).filter(f => /\.(m?js|html|css)$/.test(f)).map(f => `${d}/${f}`))];
  return String(Math.max(...files.map(f => Math.round(fs.statSync(path.join(ROOT, f)).mtimeMs))));
}

const detached = (exe, args) => new Promise((resolve) => {
  const c = spawn(exe, args, { detached: true, stdio: 'ignore' });
  c.once('error', () => resolve(false));
  c.once('spawn', () => { c.unref(); resolve(true); });
});

export function findBrowser() {
  const pf = process.env.ProgramFiles || 'C:\\Program Files', pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', la = process.env.LOCALAPPDATA || '';
  return [process.env.CHROME_PATH, `${pf}\\Google\\Chrome\\Application\\chrome.exe`, `${pf86}\\Google\\Chrome\\Application\\chrome.exe`,
    `${la}\\Google\\Chrome\\Application\\chrome.exe`, `${pf86}\\Microsoft\\Edge\\Application\\msedge.exe`, `${pf}\\Microsoft\\Edge\\Application\\msedge.exe`,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean).find(f => fs.existsSync(f)) || null;
}

/** Own window without tabs or address bar. Only the launcher calls this. */
export async function openAppWindow(url) {
  const browser = findBrowser();
  if (browser) return detached(browser, [`--app=${url}`, '--start-maximized']);
  return detached(process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open', [url]);
}

/** For the MCP server: start the app through the Windows shell, so the browser does not inherit Claude's app sandbox. */
export async function requestAppWindow(url) {
  if (process.env.FRAMEZERO_NO_OPEN) return false;
  if (process.platform === 'win32') return detached('explorer.exe', [fs.existsSync(APP_EXE) ? APP_EXE : url]);
  return openAppWindow(url);
}

export const openFolder = (dir) => detached(process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open', [dir]);
