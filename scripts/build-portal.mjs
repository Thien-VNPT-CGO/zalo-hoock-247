import { cpSync, existsSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const source = join(root, 'portal');
const output = join(root, 'dist-portal');

if (!existsSync(source)) {
  console.error(`Missing portal static folder: ${source}`);
  process.exit(1);
}

rmSync(output, { recursive: true, force: true });
cpSync(source, output, { recursive: true });
console.log('Portal static assets copied to dist-portal.');
