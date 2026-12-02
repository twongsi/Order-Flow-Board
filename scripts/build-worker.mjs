import { readFile, readdir, mkdir, writeFile, rm, copyFile } from 'node:fs/promises';
import { join, extname } from 'node:path';
import { build } from 'esbuild';

const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8', '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon' };
await rm('dist/server', { recursive: true, force: true });
const assets = {};
async function collect(directory, prefix = '') {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'server') continue;
    const path = join(directory, entry.name), key = `${prefix}/${entry.name}`;
    if (entry.isDirectory()) await collect(path, key);
    else assets[key] = { body: (await readFile(path)).toString('base64'), type: types[extname(path)] ?? 'application/octet-stream' };
  }
}
await collect('dist');
if (!assets['/index.html']) throw new Error('Vite output missing index.html');
await mkdir('.cache', { recursive: true });
await writeFile('.cache/site-assets.mjs', `export default ${JSON.stringify(assets)};\n`);
await mkdir('dist/server', { recursive: true });
await build({ entryPoints: ['server/worker.ts'], outfile: 'dist/server/index.js', bundle: true, format: 'esm', platform: 'browser', target: 'es2022', minify: true, legalComments: 'eof' });
await mkdir('dist/.openai', { recursive: true });
await copyFile('.openai/hosting.json', 'dist/.openai/hosting.json');
console.log(`Worker built with ${Object.keys(assets).length} embedded assets.`);
