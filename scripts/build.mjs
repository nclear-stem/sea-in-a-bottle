// Bundles src/main.js (+ three) and inlines CSS/JS into a single standalone index.html.
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dev = process.argv.includes('--dev');
const result = await build({
  entryPoints: [join(root, 'src/main.js')],
  bundle: true,
  format: 'iife',
  minify: !dev,
  write: false,
  target: ['chrome110'],
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' },
});
const js = result.outputFiles[0].text;
const css = readFileSync(join(root, 'src/style.css'), 'utf8');
let html = readFileSync(join(root, 'src/index.template.html'), 'utf8');
html = html.replace('/*__CSS__*/', () => css);
html = html.replace('/*__JS__*/', () => js.replace(/<\/script/gi, '<\\/script'));
const out = join(root, 'index.html');
writeFileSync(out, html);
console.log(`[build] index.html ${(Buffer.byteLength(html) / 1024).toFixed(1)} KB`);
