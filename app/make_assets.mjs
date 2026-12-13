// Developer tool: node app/make_assets.mjs → app/framezero.ico (from public/icon.svg) and the starter pictures on the welcome screen.
import fs from 'node:fs';
import path from 'node:path';
import { startServer, launchBrowser, openStudio, ROOT } from '../tests/harness.mjs';
import { createStarterScene } from '../public/presets.js';

const srv = await startServer(5896), browser = await launchBrowser();
const page = await browser.newPage();
const pngs = [];
for (const n of [16, 24, 32, 48, 64, 256]) {
  await page.setViewport({ width: n, height: n });
  await page.setContent(`<body style="margin:0"><img src="data:image/svg+xml;base64,${fs.readFileSync(path.join(ROOT, 'public/icon.svg')).toString('base64')}" width="${n}" height="${n}" style="display:block"></body>`);
  pngs.push({ n, b: Buffer.from(await page.screenshot({ omitBackground: true })) });
}
const head = Buffer.alloc(6 + 16 * pngs.length);
head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
let off = head.length;
pngs.forEach(({ n, b }, i) => {
  const o = 6 + 16 * i;
  head[o] = head[o + 1] = n % 256; head.writeUInt16LE(1, o + 4); head.writeUInt16LE(32, o + 6);
  head.writeUInt32LE(b.length, o + 8); head.writeUInt32LE(off, o + 12); off += b.length;
});
fs.writeFileSync(path.join(ROOT, 'app/framezero.ico'), Buffer.concat([head, ...pngs.map(p => p.b)]));

const { page: studio } = await openStudio(browser, srv.base);
fs.mkdirSync(path.join(ROOT, 'public/starters'), { recursive: true });
for (const [id, t] of [['alley_chase', 1.2], ['product_comp', 2], ['product_tabletop', 2.5], ['dialogue_two', 1.5], ['minimal_void', 1]]) {
  const scene = createStarterScene(id); scene.aspect = '16:9';
  const url = await studio.evaluate((p, at) => { window.FRAMEZERO_API.loadProject(p); return window.FRAMEZERO_API.renderFrameDataURL(at, 480, 270); }, scene, t);
  const jpg = await studio.evaluate(async (u) => { const i = new Image(); i.src = u; await i.decode(); const c = document.createElement('canvas'); c.width = 480; c.height = 270; c.getContext('2d').drawImage(i, 0, 0); return c.toDataURL('image/jpeg', 0.85); }, url);
  fs.writeFileSync(path.join(ROOT, `public/starters/${id}.jpg`), Buffer.from(jpg.split(',')[1], 'base64'));
}
await browser.close(); await srv.stop();
console.log('icon + starter pictures written');
