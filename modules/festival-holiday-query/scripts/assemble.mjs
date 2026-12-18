import { build } from 'esbuild';
import { copyFile, mkdir, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, '.build');

await rm(out, { recursive: true, force: true });
await mkdir(join(out, 'lib'), { recursive: true });

await build({
  entryPoints: [join(root, 'index.js')],
  outfile: join(out, 'index.js'),
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'esm',
  packages: 'bundle'
});

for (const file of ['module.json', 'package.json', 'README.md', 'LICENSE']) {
  await copyFile(join(root, file), join(out, file));
}
for (const file of ['lunar-data.js', 'solar-data.js']) {
  await copyFile(join(root, 'lib', file), join(out, 'lib', file));
}

console.log('festival-holiday-query built to .build/');
