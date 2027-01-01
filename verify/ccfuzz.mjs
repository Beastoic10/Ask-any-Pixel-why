// Differential test of the compiler: random C programs, compiled by Clang and run natively,
// and compiled by cc.js and run on the gates. Usage: node ccfuzz.mjs seed count
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compileC } from '../src/cc.js';
import { machine, load, runToWait, EXIT } from './board.mjs';
import { generate } from './gen.mjs';
const seed0 = Number(process.argv[2] || 1), N = Number(process.argv[3] || 300), dir = process.argv[4] || join(process.env.TEMP || '/tmp', 'ccfuzz' + seed0);
mkdirSync(dir, { recursive: true });

const srcs = [...Array(N).keys()].map((i) => generate(seed0 * 100003 + i));
let c = '#include <stdio.h>\ntypedef unsigned char byte;\n';
const names = ['g0', 'g1', 'g2', 'u0', 'u1', 'b0', 's0', 'ia', 'ba', 'sa', 'm2', 'ktab', 'out', 'swap', 'f0', 'f1', 'f2', 'body', 'mix', 'sum'];
srcs.forEach((s, i) => { c += s.replace(/\b(int|unsigned|byte|short|void|const)\b(?= [gfuobsimk]\w*)/g, '$1').replace(new RegExp('\\b(' + names.join('|') + ')\\b', 'g'), `$1_${i}`) + '\n'; });
c += 'int main() {\n' + srcs.map((_, i) => `body_${i}(); sum_${i}(); printf("%08x\\n", out_${i});`).join('\n') + '\nreturn 0; }\n';
writeFileSync(join(dir, 'all.c'), c);
const exe = join(dir, 'all.exe'), py = join(import.meta.dirname, '..', '.venv', 'Scripts', 'python.exe');
execFileSync(py, ['-m', 'ziglang', 'cc', '-O0', '-g0', '-fwrapv', '-fno-sanitize=undefined', '-w', join(dir, 'all.c'), '-o', exe], { stdio: 'inherit' });
const want = execFileSync(exe).toString().trim().split(/\s+/);
const m = machine(); let bad = 0, cycles = 0, words = 0;
for (let i = 0; i < N; i++) {
  const src = srcs[i] + 'int main() { body(); sum(); return 0; }';
  for (const optimize of [true, false]) {
    let got; try { const p = compileC(src, { optimize }); load(m, p); const e = runToWait(m, 6e7); const o = p.vars.find((v) => v.name === 'out'); got = e === EXIT.WAIT ? m.ram32[o.at >> 2] >>> 0 : 'exit ' + e; if (optimize) { cycles += m.cycle; words += p.code.length; } } catch (e) { got = e.stack; }
    if (got !== parseInt(want[i], 16)) { bad++; if (bad <= 3) { writeFileSync(join(dir, `bad${i}.c`), src); console.log(`program ${i} (optimize=${optimize}): want ${want[i]} got ${typeof got === 'number' ? got.toString(16) : got}`, join(dir, `bad${i}.c`)); } }
  }
}
console.log(`seed ${seed0}: ${N} programs x 2 settings, ${bad} mismatches; ${(cycles / 1e6).toFixed(1)}M gate-level cycles, ${words} instructions emitted`);
if (!bad && !process.argv[4]) rmSync(dir, { recursive: true, force: true }); // kept if something is wrong
process.exit(bad ? 1 : 0);
