// npm run install-app → builds "FrameZero Studio.exe" and puts a shortcut on the desktop. Safe to run again.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXE = path.join(ROOT, 'FrameZero Studio.exe');
if (process.platform !== 'win32') { console.log('The desktop app is Windows only. Elsewhere run: node app/launch.mjs'); process.exit(0); }
if (!fs.existsSync(path.join(ROOT, 'node_modules', '@modelcontextprotocol'))) {
  console.log('Installing the parts Claude and MP4 export need…');
  spawnSync('npm', ['install'], { cwd: ROOT, stdio: 'inherit', shell: true });
}
const csc = ['Framework64', 'Framework'].map(f => path.join(process.env.WINDIR, 'Microsoft.NET', f, 'v4.0.30319', 'csc.exe')).find(f => fs.existsSync(f));
if (!csc) { console.error('The Windows C# compiler (.NET Framework 4) was not found.'); process.exit(1); }
const c = spawnSync(csc, ['/nologo', '/target:winexe', '/platform:anycpu', '/optimize+', `/win32icon:${path.join(ROOT, 'app', 'framezero.ico')}`,
  '/reference:System.Windows.Forms.dll', `/out:${EXE}`, path.join(ROOT, 'app', 'FrameZero.cs')], { encoding: 'utf8' });
if (c.status !== 0) { console.error(c.stdout || c.stderr); process.exit(1); }
console.log('Built', EXE);
const ps = `$d=[Environment]::GetFolderPath('Desktop');$s=(New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path $d 'FrameZero Studio.lnk'));$s.TargetPath=$env:FZ_EXE;$s.WorkingDirectory=$env:FZ_ROOT;$s.Description='FrameZero Studio';$s.Save();Write-Output (Join-Path $d 'FrameZero Studio.lnk')`;
const r = spawnSync('powershell.exe', ['-NoProfile', '-Command', ps], { encoding: 'utf8', env: { ...process.env, FZ_EXE: EXE, FZ_ROOT: ROOT } });
if (r.status !== 0) { console.error(r.stderr); process.exit(1); }
console.log('Desktop shortcut:', r.stdout.trim());
