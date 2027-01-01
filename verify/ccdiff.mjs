// Show which variables differ between Clang and cc.js for given programs.
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { compileC } from '../src/cc.js';
import { machine, load, EXIT } from './board.mjs';
const py = join(import.meta.dirname, '..', '.venv', 'Scripts', 'python.exe'), m = machine();
for (const file of process.argv.slice(2)) {
  const src = readFileSync(file, 'utf8'), dir = dirname(file);
  const dump = ['g0', 'g1', 'g2', 'u0', 'u1', 'b0', 's0'].map((v) => `printf("${v} %d\\n", (int)${v});`).join('') + [['ia', 16], ['ba', 32], ['sa', 8]].map(([v, n]) => `for (int i = 0; i < ${n}; i++) printf("${v}[%d] %d\\n", i, (int)${v}[i]);`).join('') + 'for (int i = 0; i < 4; i++) for (int j = 0; j < 8; j++) printf("m2[%d][%d] %d\\n", i, j, m2[i][j]);';
  writeFileSync(join(dir, 'd.c'), '#include <stdio.h>\ntypedef unsigned char byte;\n' + src.replace('int main() { body(); sum(); return 0; }', `int main() { body(); ${dump} return 0; }`));
  execFileSync(py, ['-m', 'ziglang', 'cc', '-O0', '-g0', '-fwrapv', '-fno-sanitize=undefined', '-w', join(dir, 'd.c'), '-o', join(dir, 'd.exe')]);
  const want = new Map(execFileSync(join(dir, 'd.exe')).toString().trim().split(/\r?\n/).map((l) => l.split(' ')));
  for (const optimize of [true, false]) {
    const p = compileC(src.replace('body(); sum();', 'body();'), { optimize }); load(m, p); while (!m.run(1e6) && m.cycle < 5e6);
    const rd = (at, t) => { const d = new DataView(m.memory.buffer, 0); return t.size === 4 ? d.getInt32(at, true) : t.size === 2 ? (t.s ? d.getInt16(at, true) : d.getUint16(at, true)) : d.getUint8(at); }, diff = [];
    for (const [k, w] of want) { const [, n, i, j] = /^(\w+)(?:\[(\d+)\])?(?:\[(\d+)\])?/.exec(k), v = p.vars.find((x) => x.name === n); let at = v.at, t = v.t; if (i !== undefined) { at += i * t.of.size; t = t.of; } if (j !== undefined) { at += j * t.of.size; t = t.of; } const g = rd(at, t); if (g !== Number(w)) diff.push(`${k}: clang ${w} mine ${g}`); }
    console.log(file.split(/[\\/]/).slice(-2).join('/'), optimize ? 'opt' : 'plain', diff.slice(0, 6).join(' | ') || 'same');
  }
}
