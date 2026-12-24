import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const hostBuild = spawnSync(
  process.execPath,
  [join(import.meta.dirname, 'build-zalo-pc-host.mjs')],
  { stdio: 'inherit' },
);
if (hostBuild.status !== 0) {
  process.exit(hostBuild.status ?? 1);
}

const portalBuild = spawnSync(
  process.execPath,
  [join(import.meta.dirname, 'build-portal.mjs')],
  { stdio: 'inherit' },
);
if (portalBuild.status !== 0) {
  process.exit(portalBuild.status ?? 1);
}

mkdirSync('dist-electron', { recursive: true });
cpSync('assets/icon.png', 'dist-electron/icon.png');
cpSync('assets/icon.ico', 'dist-electron/icon.ico');

await Promise.all([
  build({
    entryPoints: ['electron/main.ts'],
    outfile: 'dist-electron/main.cjs',
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron'],
    sourcemap: true,
  }),
  build({
    entryPoints: ['electron/preload.ts'],
    outfile: 'dist-electron/preload.cjs',
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['electron'],
    sourcemap: true,
  }),
]);

console.log('Electron main and preload built successfully.');
