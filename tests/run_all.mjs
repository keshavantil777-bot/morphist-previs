#!/usr/bin/env node
// npm test → runs all suites sequentially (each boots its own isolated server + headless Chrome; test_engine needs neither).
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const dir = path.dirname(fileURLToPath(import.meta.url));
let ok = true;
for (const f of ['test_engine.mjs', 'test_shapes.mjs', 'test_app.mjs', 'test_robust.mjs', 'test_studio.mjs', 'test_mcp.mjs', 'test_previz.mjs', 'test_acceptance.mjs', 'test_motion.mjs', 'test_fixes.mjs', 'test_fields.mjs']) {
  console.log(`\n━━━ ${f} ━━━`);
  const r = spawnSync(process.execPath, [path.join(dir, f)], { stdio: 'inherit', env: process.env });
  if (r.status !== 0) ok = false;
}
console.log(ok ? '\nALL SUITES PASSED' : '\nSOME SUITES FAILED');
process.exit(ok ? 0 : 1);
