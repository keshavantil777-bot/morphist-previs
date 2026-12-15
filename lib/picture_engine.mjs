// Morphist Previs — one hidden browser page kept open for stills, sheets and previews. Starting a browser takes seconds;
// with the page already open a preview takes a fraction of one. It closes by itself after a few quiet minutes, and with the
// studio (the browser is connected by a pipe and quits when that breaks).
import { findChrome, CHROME_ARGS } from './chrome.mjs';

const IDLE_MS = 4 * 60 * 1000;
let browser = null, ready = null, queue = Promise.resolve(), idle = null;

async function open(port) {
  let puppeteer;
  try { puppeteer = (await import('puppeteer-core')).default; } catch { throw new Error('puppeteer-core is not installed. Run "npm install" in the Morphist Previs folder once.'); }
  const b = browser = await puppeteer.launch({ executablePath: findChrome(), headless: true, pipe: true, args: CHROME_ARGS });
  b.on('disconnected', () => { if (browser === b) { browser = null; ready = null; } });
  const page = await b.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewport({ width: 1280, height: 720 });
  await page.goto(`http://127.0.0.1:${port}/?headless=1`, { waitUntil: 'networkidle0', timeout: 30000 });
  await page.waitForFunction(() => Boolean(window.FRAMEZERO_API), { timeout: 20000 }).catch(() => { throw new Error(`The studio page did not start: ${errors.join(' | ') || 'timeout'}`); });
  return page;
}
function page(port) { return (ready ||= open(port).catch((e) => { close(); throw e; })); }
function close() { const b = browser; browser = null; ready = null; b?.close().catch(() => {}); }

/** Starts the hidden page in the background, so the first picture is quick too. */
export function warmUp(port) { if (!ready) page(port).then(rest, () => {}); }
function rest() { clearTimeout(idle); idle = setTimeout(close, IDLE_MS); idle.unref(); }

/** job: { mode: 'still' | 'depth' | 'sheet' | 'preview', t, width, height, times, inlineWidth, file } → { png?, jpeg?, width, height, panels? } (base64) */
export function takePicture(port, project, job) {
  const run = async () => {
    clearTimeout(idle);
    for (let attempt = 0; ; attempt++) {
      try {
        const p = await page(port);
        return await withTimeout(p.evaluate((proj, j) => window.FRAMEZERO_API.takePicture(proj, j), project, job), 180000);
      } catch (e) {
        close();   // a crashed page or a lost graphics context: once more with a fresh one
        if (attempt || /not installed|not found/.test(e.message)) throw e;
      } finally { rest(); }
    }
  };
  const result = queue.then(run, run);
  queue = result.catch(() => {});
  return result;
}
const withTimeout = (p, ms) => { let timer; return Promise.race([p, new Promise((_, no) => { timer = setTimeout(() => no(new Error('The picture took too long')), ms); })]).finally(() => clearTimeout(timer)); };
