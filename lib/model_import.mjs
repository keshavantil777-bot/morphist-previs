// FrameZero Studio — turns a GLB / glTF / OBJ file into a plain stand-in shape: triangles only, no materials, textures,
// bones or animation. The result fills a 1×1×1 box standing on the ground, so an object's `size` is simply its real size.
const MAX_TRIANGLES = 20000;

export function parseModel(filename, bytes, { upAxis = 'y' } = {}) {
  const ext = String(filename).toLowerCase().split('.').pop();
  let tris;
  if (ext === 'glb' || ext === 'gltf') tris = parseGltf(bytes, ext === 'glb');
  else if (ext === 'obj') tris = parseObj(bytes.toString('utf8'));
  else throw new Error(`Only .glb, .gltf and .obj models can be imported (got .${ext})`);
  if (tris.length < 9) throw new Error('The model contains no surfaces');
  if (!tris.every(Number.isFinite)) throw new Error('The model contains broken numbers');
  if (upAxis === 'z') for (let i = 0; i < tris.length; i += 3) { const y = tris[i + 1]; tris[i + 1] = tris[i + 2]; tris[i + 2] = -y; }
  const source = tris.length / 9;
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < tris.length; i++) { const c = i % 3; if (tris[i] < lo[c]) lo[c] = tris[i]; if (tris[i] > hi[c]) hi[c] = tris[i]; }
  const span = hi.map((v, c) => v - lo[c]), longest = Math.max(...span);
  if (!(longest > 0)) throw new Error('The model has no size');
  if (source > MAX_TRIANGLES) tris = simplify(tris, lo, longest);
  const out = new Float32Array(tris.length);
  for (let i = 0; i < tris.length; i++) { const c = i % 3, u = (tris[i] - lo[c]) / Math.max(span[c], longest * 1e-4); out[i] = c === 1 ? u : u - 0.5; }
  return { positions: out, proportions: span.map(v => Math.max(v / longest, 1e-3)), fileSize: span, triangles: out.length / 9, sourceTriangles: source };
}

/** Merges corners that share a grid cell, coarser until the shape is light enough. Plenty for a silhouette. */
function simplify(tris, lo, longest) {
  for (let grid = 160; ; grid = Math.floor(grid * 0.8)) {
    const cells = new Map(), key = (i) => [0, 1, 2].map(c => Math.floor((tris[i + c] - lo[c]) / longest * grid)).join();
    const ids = new Array(tris.length / 3);
    for (let v = 0; v < ids.length; v++) {
      const k = key(v * 3);
      let c = cells.get(k);
      if (!c) cells.set(k, c = [0, 0, 0, 0]);
      for (let a = 0; a < 3; a++) c[a] += tris[v * 3 + a];
      c[3]++; ids[v] = c;
    }
    const out = [], seen = new Set();
    let n = 0;
    for (const c of cells.values()) c.id = n++;
    for (let t = 0; t < ids.length; t += 3) {
      const [a, b, c] = [ids[t], ids[t + 1], ids[t + 2]];
      if (a === b || b === c || a === c) continue;
      const k = [a.id, b.id, c.id].sort((x, y) => x - y).join();
      if (seen.has(k)) continue;
      seen.add(k);
      for (const q of [a, b, c]) out.push(q[0] / q[3], q[1] / q[3], q[2] / q[3]);
    }
    if (out.length / 9 <= MAX_TRIANGLES || grid < 12) return out;
  }
}

function parseObj(text) {
  const v = [], out = [];
  for (const line of text.split('\n')) {
    const p = line.trim().split(/\s+/);
    if (p[0] === 'v') v.push([+p[1], +p[2], +p[3]]);
    else if (p[0] === 'f') {
      const ids = p.slice(1).map(s => { const n = parseInt(s, 10); return n < 0 ? v.length + n : n - 1; });
      for (let i = 1; i < ids.length - 1; i++) for (const id of [ids[0], ids[i], ids[i + 1]]) { if (!v[id]) throw new Error('The OBJ file points to a corner that does not exist'); out.push(...v[id]); }
    }
  }
  return out;
}

const READ = { 5120: ['readInt8', 1, 127], 5121: ['readUInt8', 1, 255], 5122: ['readInt16LE', 2, 32767], 5123: ['readUInt16LE', 2, 65535], 5125: ['readUInt32LE', 4, 4294967295], 5126: ['readFloatLE', 4, 1] };

function parseGltf(bytes, binary) {
  let json, bin = null;
  if (binary) {
    if (bytes.length < 20 || bytes.readUInt32LE(0) !== 0x46546c67) throw new Error('This is not a valid GLB file');
    for (let at = 12; at + 8 <= bytes.length;) {
      const len = bytes.readUInt32LE(at), type = bytes.readUInt32LE(at + 4), data = bytes.subarray(at + 8, at + 8 + len);
      if (type === 0x4e4f534a) json = JSON.parse(data.toString('utf8')); else if (type === 0x004e4942 && !bin) bin = data;
      at += 8 + len;
    }
    if (!json) throw new Error('This GLB file has no content');
  } else json = JSON.parse(bytes.toString('utf8'));
  const packed = (json.extensionsRequired || []).filter(e => /draco|meshopt/i.test(e));
  if (packed.length) throw new Error('This model is compressed (Draco or Meshopt). Export it again without compression.');
  const buffers = (json.buffers || []).map((b, i) => {
    if (!b.uri) { if (i === 0 && bin) return bin; throw new Error('The model\'s data is missing'); }
    const m = /^data:[^,]*;base64,/.exec(b.uri);
    if (!m) throw new Error('This .gltf keeps its shape in a separate file. Export it as a single .glb instead.');
    return Buffer.from(b.uri.slice(m[0].length), 'base64');
  });
  const read = (index, width) => {
    const a = json.accessors[index], view = json.bufferViews?.[a.bufferView];
    if (!view) throw new Error('The model uses a storage format that is not supported (sparse data)');
    const [fn, size, max] = READ[a.componentType], buf = buffers[view.buffer], start = (view.byteOffset || 0) + (a.byteOffset || 0), stride = view.byteStride || size * width, out = new Array(a.count * width);
    for (let i = 0; i < a.count; i++) for (let c = 0; c < width; c++) { const n = buf[fn](start + i * stride + c * size); out[i * width + c] = a.normalized ? n / max : n; }
    return out;
  };
  const out = [];
  const visit = (id, parent, depth) => {
    if (depth > 64) throw new Error('The model nests objects in a circle');
    const n = json.nodes[id], m = multiply(parent, n.matrix || compose(n));
    if (n.mesh !== undefined) for (const prim of json.meshes[n.mesh].primitives) {
      const mode = prim.mode ?? 4;
      if (mode < 4 || prim.attributes?.POSITION === undefined) continue;
      const pos = read(prim.attributes.POSITION, 3), idx = prim.indices !== undefined ? read(prim.indices, 1) : pos.slice(0, pos.length / 3).map((_, i) => i);
      const put = (i) => { const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2]; out.push(m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]); };
      if (mode === 4) for (let i = 0; i + 2 < idx.length; i += 3) { put(idx[i]); put(idx[i + 1]); put(idx[i + 2]); }
      else for (let i = 1; i < idx.length - 1; i++) { if (mode === 6) { put(idx[0]); put(idx[i]); put(idx[i + 1]); } else { const o = i % 2; put(idx[i - 1]); put(idx[i + 1 - o]); put(idx[i + o]); } }
    }
    for (const c of n.children || []) visit(c, m, depth + 1);
  };
  const scene = json.scenes?.[json.scene ?? 0], kids = new Set((json.nodes || []).flatMap(n => n.children || []));
  for (const id of scene?.nodes || (json.nodes || []).map((_, i) => i).filter(i => !kids.has(i))) visit(id, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 0);
  return out;
}
function compose({ translation: t = [0, 0, 0], rotation: [x, y, z, w] = [0, 0, 0, 1], scale: s = [1, 1, 1] }) {
  return [(1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0, 2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
    2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0, t[0], t[1], t[2], 1];
}
function multiply(a, b) {
  const o = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o;
}
