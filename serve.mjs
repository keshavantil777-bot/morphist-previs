#!/usr/bin/env node
/**
 * FrameZero Studio — Local Server (127.0.0.1:5811)
 * Zero external npm dependencies required to run the full studio!
 * Serves public/ UI, saves/loads projects/ & studio.profile.json,
 * and triggers render.mjs for offline headless flipbook MP4 exports.
 *
 * Designed so Phase 2 (MCP server) drops straight alongside this file.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5811);
const HOST = '127.0.0.1';

const PUBLIC_DIR = path.join(__dirname, 'public');
const PROJECTS_DIR = path.join(__dirname, 'projects');
const EXPORTS_DIR = path.join(__dirname, 'exports');
const PROFILE_PATH = path.join(__dirname, 'studio.profile.json');

fs.mkdirSync(PROJECTS_DIR, { recursive: true });
fs.mkdirSync(EXPORTS_DIR, { recursive: true });

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css':  'text/css; charset=utf-8',
  '.js':   'application/javascript; charset=utf-8',
  '.mjs':  'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.mp4':  'video/mp4',
  '.svg':  'image/svg+xml',
};

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function sendJSON(res, status, obj) {
  const data = JSON.stringify(obj, null, 2);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(data);
}

function safeName(name) {
  return String(name || 'untitled').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'untitled';
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${HOST}:${PORT}`);
  const p = url.pathname;

  try {
    // --- API: Profile ---
    if (p === '/api/profile' && req.method === 'GET') {
      const txt = fs.existsSync(PROFILE_PATH) ? fs.readFileSync(PROFILE_PATH, 'utf8') : '{}';
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(txt);
    }
    if (p === '/api/profile' && req.method === 'POST') {
      const body = JSON.parse(await readBody(req));
      fs.writeFileSync(PROFILE_PATH, JSON.stringify(body, null, 2), 'utf8');
      return sendJSON(res, 200, { ok: true });
    }

    // --- API: Projects list / load / save ---
    if (p === '/api/projects' && req.method === 'GET') {
      const list = fs.readdirSync(PROJECTS_DIR)
        .filter(f => f.endsWith('.json'))
        .map(f => f.replace(/\.json$/, ''))
        .sort();
      return sendJSON(res, 200, { projects: list });
    }
    if (p.startsWith('/api/projects/') && req.method === 'GET') {
      const name = safeName(decodeURIComponent(p.slice('/api/projects/'.length)));
      const fp = path.join(PROJECTS_DIR, `${name}.json`);
      if (!fs.existsSync(fp)) return sendJSON(res, 404, { error: 'Not found' });
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      return res.end(fs.readFileSync(fp, 'utf8'));
    }
    if (p.startsWith('/api/projects/') && req.method === 'POST') {
      const name = safeName(decodeURIComponent(p.slice('/api/projects/'.length)));
      const body = JSON.parse(await readBody(req));
      const fp = path.join(PROJECTS_DIR, `${name}.json`);
      fs.writeFileSync(fp, JSON.stringify(body, null, 2), 'utf8');
      return sendJSON(res, 200, { ok: true, file: `projects/${name}.json` });
    }

    // --- API: Save client-rendered PNG/dataURL directly into exports/ ---
    if (p === '/api/export-file' && req.method === 'POST') {
      const { filename, dataUrl } = JSON.parse(await readBody(req));
      const clean = safeName(path.basename(filename, path.extname(filename))) + (path.extname(filename) || '.png');
      const base64 = String(dataUrl).replace(/^data:[^;]+;base64,/, '');
      const outPath = path.join(EXPORTS_DIR, clean);
      fs.writeFileSync(outPath, Buffer.from(base64, 'base64'));
      return sendJSON(res, 200, { ok: true, path: `exports/${clean}` });
    }

    // --- API: Trigger offline headless Chrome + FFmpeg render.mjs ---
    if (p === '/api/render-offline' && req.method === 'POST') {
      const payload = JSON.parse(await readBody(req));
      const name = safeName(payload.project?.name || 'shot');
      // Temp copy outside projects/ so a render never overwrites the user's saved project file
      const tmpProj = path.join(os.tmpdir(), `framezero_render_${name}_${Date.now()}.json`);
      fs.writeFileSync(tmpProj, JSON.stringify(payload.project, null, 2), 'utf8');
      const outName = `${name}_${payload.mode || 'mp4'}_${Date.now()}.${payload.mode === 'still' ? 'png' : 'mp4'}`;
      const outPath = path.join(EXPORTS_DIR, outName);

      const args = [
        path.join(__dirname, 'render.mjs'),
        '--project', tmpProj,
        '--out', outPath,
        '--mode', payload.mode || 'mp4',
        '--port', String(PORT),
      ];
      if (payload.start != null) args.push('--start', String(payload.start));
      if (payload.end != null) args.push('--end', String(payload.end));
      if (payload.width) args.push('--width', String(payload.width));
      if (payload.height) args.push('--height', String(payload.height));

      const child = spawn(process.execPath, args, { cwd: __dirname });
      let stdout = '', stderr = '';
      child.stdout.on('data', d => { stdout += d.toString(); });
      child.stderr.on('data', d => { stderr += d.toString(); });
      child.on('close', code => {
        fs.rmSync(tmpProj, { force: true });
        if (code === 0) sendJSON(res, 200, { ok: true, output: `exports/${outName}`, log: stdout });
        else sendJSON(res, 500, { ok: false, error: stderr || stdout || `render.mjs exited ${code}` });
      });
      return;
    }

    // --- Static files from public/ ---
    const rel = p === '/' ? 'index.html' : p.replace(/^\/+/, '');
    const filePath = path.resolve(PUBLIC_DIR, rel);
    if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      return res.end('Not found');
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(filePath).pipe(res);
  } catch (err) {
    sendJSON(res, 500, { error: String(err?.message || err) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n  FrameZero Studio running at  http://${HOST}:${PORT}`);
  console.log(`  Projects folder:             ${PROJECTS_DIR}`);
  console.log(`  Exports folder:              ${EXPORTS_DIR}\n`);
});
