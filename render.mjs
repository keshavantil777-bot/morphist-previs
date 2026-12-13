#!/usr/bin/env node
/**
 * FrameZero Studio — Offline Flipbook Renderer (Headless Chrome + FFmpeg)
 * Renders zero-dropped-frame 24fps H.264 MP4s (with full 9–64-sample sub-frame
 * shutter motion blur + physical DOF) or 4K PNG stills.
 *
 * Requires: Chrome/Chromium, FFmpeg on PATH, and `npm install` (puppeteer-core).
 * Usage:
 *   node render.mjs --project projects/my_shot.json --out exports/my_shot.mp4
 *   node render.mjs --project projects/my_shot.json --out exports/still.png --mode still --width 3840 --height 2160
 *   Modes: mp4 | still | depth (crisp B&W depth PNG) | sheet (12-panel frames sheet PNG).
 *   Without --width/--height, stills use a 2048px long edge in the project's aspect.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { repairProject } from './public/presets.js';

function arg(flag, fallback = null) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

function findChrome() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const candidates = [
    // Windows
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(os.homedir(), 'AppData\\Local\\Google\\Chrome\\Application\\chrome.exe'),
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    // macOS
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    // Linux
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  for (const c of candidates) if (fs.existsSync(c)) return c;
  throw new Error('Chrome/Chromium not found. Set CHROME_PATH env var or install Google Chrome.');
}

async function main() {
  let puppeteer;
  try {
    puppeteer = await import('puppeteer-core');
  } catch {
    console.error('puppeteer-core is not installed. Run `npm install` first (note: in-browser PNG, Frames Sheet & WebM exports work without it).');
    process.exit(1);
  }

  const projectPath = arg('--project');
  const outPath = arg('--out', 'exports/render.mp4');
  const mode = arg('--mode', 'mp4');
  const port = arg('--port', '5811');
  if (!projectPath || !fs.existsSync(projectPath)) {
    console.error('Missing --project <path.json>');
    process.exit(1);
  }

  const project = repairProject(JSON.parse(fs.readFileSync(projectPath, 'utf8')));
  const fps = project.fps || 24;
  const startS = Number(arg('--start', '0'));
  const endS = Number(arg('--end', String(project.duration || 10)));
  const ASPECT_SIZES = { '16:9': [1280, 720, 16 / 9], '9:16': [720, 1280, 9 / 16], '21:9': [1680, 720, 21 / 9],
    '4:5': [960, 1200, 4 / 5], '3:2': [1200, 800, 3 / 2], '1:1': [1024, 1024, 1] };
  const [aw, ah, ar] = ASPECT_SIZES[project.aspect] || ASPECT_SIZES['16:9'];
  const isImage = mode === 'still' || mode === 'depth';
  const defW = isImage ? (ar >= 1 ? 2048 : Math.round(2048 * ar)) : aw;
  const defH = isImage ? (ar >= 1 ? Math.round(2048 / ar) : 2048) : ah;
  const even = (v) => (isImage ? v : Math.max(2, Math.round(v / 2) * 2));   // H.264 yuv420p needs even sizes
  const width = even(Number(arg('--width', String(defW))));
  const height = even(Number(arg('--height', String(defH))));

  const browser = await puppeteer.default.launch({
    executablePath: findChrome(),
    headless: true,
    args: ['--use-gl=angle', '--enable-webgl', '--ignore-gpu-blocklist', '--no-sandbox'],
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'framezero_'));
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: Math.max(width, 1280), height: Math.max(height, 720) });
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push(e.message));
    try {
      await page.goto(`http://127.0.0.1:${port}/?headless=1`, { waitUntil: 'networkidle0', timeout: 30000 });
    } catch (e) {
      throw new Error(`Could not open the studio at http://127.0.0.1:${port} — is \`npm start\` running? (${e.message})`);
    }
    await page.waitForFunction(() => Boolean(window.FRAMEZERO_API), { timeout: 20000 })
      .catch(() => { throw new Error(`Studio failed to boot in headless Chrome: ${pageErrors.join(' | ') || 'timeout'}`); });
    await page.evaluate((proj) => window.FRAMEZERO_API.loadProject(proj), project);

    if (mode === 'still' || mode === 'depth' || mode === 'sheet') {
      const dataUrl = await page.evaluate((m, t, w, h) => {
        const api = window.FRAMEZERO_API;
        if (m === 'depth') return api.renderDepthDataURL(t, w, h);
        if (m === 'sheet') return api.renderSheetDataURL();
        return api.renderFrameDataURL(t, w, h, true);
      }, mode, startS, width, height);
      const b64 = dataUrl.replace(/^data:image\/png;base64,/, '');
      fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
      fs.writeFileSync(outPath, Buffer.from(b64, 'base64'));
      console.log(`Saved ${mode} -> ${outPath}`);
      return;
    }

    const totalFrames = Math.max(1, Math.round((endS - startS) * fps));
    console.log(`Rendering ${totalFrames} frames (${width}x${height} @ ${fps}fps)...`);
    for (let i = 0; i < totalFrames; i++) {
      const t = startS + i / fps;
      const dataUrl = await page.evaluate(
        (tt, w, h) => window.FRAMEZERO_API.renderFrameDataURL(tt, w, h, true),
        t, width, height
      );
      const b64 = dataUrl.replace(/^data:image\/(png|jpeg);base64,/, '');
      fs.writeFileSync(path.join(tmpDir, `frame_${String(i).padStart(5, '0')}.png`), Buffer.from(b64, 'base64'));
      if ((i + 1) % 24 === 0 || i + 1 === totalFrames) console.log(`  frame ${i + 1}/${totalFrames}`);
    }

    fs.mkdirSync(path.dirname(path.resolve(outPath)), { recursive: true });
    const ff = spawnSync('ffmpeg', [
      '-y', '-framerate', String(fps),
      '-i', path.join(tmpDir, 'frame_%05d.png'),
      '-c:v', 'libx264', '-crf', '14', '-preset', 'slow', '-pix_fmt', 'yuv420p',
      outPath,
    ], { stdio: 'inherit' });
    if (ff.status !== 0) throw new Error('FFmpeg failed — verify ffmpeg is on your PATH.');
    console.log(`Rendered MP4 -> ${outPath}`);
  } finally {
    await browser.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch(err => {
  console.error(err.message || err);
  process.exit(1);
});
