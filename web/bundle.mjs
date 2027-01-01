// Puts the whole page into one file that opens with a double click: node web/bundle.mjs
// A page opened from disk may not load modules or data from the files beside it, so they all
// travel inside it as plain text, and a few lines at the end turn them back into modules.
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = join(dirname(fileURLToPath(import.meta.url)), '..'), read = (p) => readFileSync(join(root, p), 'utf8');

// the modules the page needs, each after the ones it imports
const list = [], visit = (f) => { if (list.includes(f)) return; for (const m of read(`src/${f}`).matchAll(/(?:from |import\(|new URL\()'\.\/([\w-]+\.js)'/g)) visit(m[1]); list.push(f); };
visit('app.js');
const files = [...list.map((f) => [`src/${f}`, read(`src/${f}`)]), ...['snake', 'bricks', 'maze', 'mandelbrot', 'life'].map((k) => [`programs/${k}.c`, read(`programs/${k}.c`)]), ['layout.json', read('build/layout.json')]];
for (const [name, text] of files) if (/<\/script|<!--/i.test(text)) throw new Error(`${name} would end its own script element`);

function start() {
  const made = {}; for (const e of document.querySelectorAll('script[data-file^="src/"]')) made[e.dataset.file.slice(4)] = URL.createObjectURL(new Blob([e.textContent.replace(/'\.\/([\w-]+\.js)'/g, (all, f) => `'${made[f]}'`)], { type: 'text/javascript' }));
  import(made['app.js']);
}
const page = read('web/index.html'), swap = (s, a, b) => { if (s.split(a).length !== 2) throw new Error(`expected once: ${a}`); return s.replace(a, () => b); };
let out = swap(page, '<link rel="stylesheet" href="style.css">', `<style>\n${read('web/style.css')}</style>`);
out = swap(out, '<script type="module" src="src/app.js"></script>', `${files.map(([n, t]) => `<script type="text/plain" data-file="${n}">${t}</script>`).join('\n')}\n<script>${start}\nstart();</script>`);
writeFileSync(join(root, 'ask-any-pixel-why.html'), out); console.log(`ask-any-pixel-why.html: ${(out.length / 1e6).toFixed(2)} MB, ${list.length} modules (${list.join(', ')})`);
