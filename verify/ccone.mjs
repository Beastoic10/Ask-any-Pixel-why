import { readFileSync } from 'node:fs';
import { compileC } from '../src/cc.js';
import { machine, load, EXIT } from './board.mjs';
const src = readFileSync(process.argv[2], 'utf8'), m = machine();
for (const optimize of [true, false]) { let t = performance.now(); const p = compileC(src, { optimize }); const ms = performance.now() - t; load(m, p); t = performance.now(); let e = 0; while (!e && m.cycle < 5e6) e = m.run(1e6); const o = p.vars.find((v) => v.name === 'out'); console.log({ optimize, ms: +ms.toFixed(0), run: +(performance.now() - t).toFixed(0), exit: e, cycles: m.cycle, out: (m.ram32[o.at >> 2] >>> 0).toString(16), pc: m.pc.toString(16), fn: p.fns.find((f) => m.pc / 4 >= f.from && m.pc / 4 < f.to)?.name }); }
