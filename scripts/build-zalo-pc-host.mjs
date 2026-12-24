import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

if (process.platform !== 'win32') {
  console.log('Zalo PC window host helper is Windows-only; skipping build.');
  process.exit(0);
}

const root = resolve(import.meta.dirname, '..');
const source = join(root, 'electron', 'zaloPcWindowHost.cs');
const outputDir = join(root, 'dist-electron');
const output = join(outputDir, 'zaloPcWindowHost.exe');

if (!existsSync(source)) {
  console.error(`Missing helper source: ${source}`);
  process.exit(1);
}

if (
  existsSync(output) &&
  statSync(output).mtimeMs >= statSync(source).mtimeMs
) {
  console.log('Zalo PC window host helper is up to date.');
  process.exit(0);
}

mkdirSync(outputDir, { recursive: true });
const windir = process.env.WINDIR || process.env.SystemRoot || 'C:\\Windows';
const candidates = [
  join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  join(windir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
];
const csc = candidates.find((candidate) => existsSync(candidate));
if (!csc) {
  console.error(
    'Cannot find .NET Framework csc.exe (v4.x) to build electron/zaloPcWindowHost.cs.',
  );
  process.exit(1);
}

const references = ['/r:System.Drawing.dll'];
const wpfDir = join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'WPF');
for (const dll of ['UIAutomationClient.dll', 'UIAutomationTypes.dll', 'WindowsBase.dll']) {
  const full = join(wpfDir, dll);
  if (existsSync(full)) references.push(`/r:${full}`);
}

const result = spawnSync(
  csc,
  [
    '/nologo',
    '/optimize+',
    '/platform:x64',
    '/target:exe',
    ...references,
    `/out:${output}`,
    source,
  ],
  { stdio: 'inherit' },
);

if (result.error) {
  console.error('Failed to run csc.exe:', result.error.message);
  process.exit(1);
}
if (result.status !== 0) {
  process.exit(result.status ?? 1);
}
console.log('Zalo PC window host helper built successfully.');
