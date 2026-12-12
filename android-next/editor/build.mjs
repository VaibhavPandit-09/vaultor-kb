import { createRequire } from 'node:module';
import { mkdir, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(path.join(here, '../../mobile/package.json'));
const { build } = require('esbuild');
const out = path.resolve(here, '../app/src/main/assets');
const nodeModules = path.resolve(here, '../../mobile/node_modules');

await mkdir(out, { recursive: true });
await build({
  entryPoints: [path.join(here, 'index.js')],
  bundle: true,
  minify: true,
  format: 'iife',
  nodePaths: [nodeModules],
  outfile: path.join(out, 'editor.js'),
});
await copyFile(path.join(here, 'index.html'), path.join(out, 'editor.html'));
await copyFile(path.join(here, 'editor.css'), path.join(out, 'editor.css'));
console.log('Built Vaultor Android Next Tiptap editor bundle in', out);
