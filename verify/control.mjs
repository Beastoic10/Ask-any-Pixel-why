// Which branches decide whether a piece of code runs? The compiler works that out from its own
// blocks. This checks it against the definition, on a flow graph rebuilt from nothing but the
// machine code: code X depends on branch A if going one way at A makes X certain and going the
// other way does not. "Certain" is tested literally: take X out of the graph and see whether the
// end can still be reached. An endless loop counts as ending whenever it goes round again.
// usage: control.mjs seed programs
import { readFileSync } from 'node:fs';
import { compileC, decode } from '../src/cc.js';
import { generate } from './gen.mjs';
const seed = Number(process.argv[2] || 1), N = Number(process.argv[3] || 60), total = { programs: 0, blocks: 0, pairs: 0, wrong: 0, endless: 0 };
function check(p, tag) {
  total.programs++; const ins = Array.from(p.code, decode);
  p.fns.forEach((f, fi) => {
    if (f.name === '(start)') return; const E = f.to, next = new Map(); for (let k = f.from; k < f.to; k++) { const i = ins[k]; next.set(k, i.kind === 'branch' ? [k + 1, k + i.imm / 4] : i.kind === 'jal' && !i.d ? [k + i.imm / 4] : i.kind === 'jalr' && !i.d ? [E] : [k + 1]); }
    const ends = (from, without) => { const seen = new Set([from]), q = [from]; if (from === without) return false; while (q.length) { const k = q.pop(); if (k === E) return true; for (const t of next.get(k) || []) if (t !== without && !seen.has(t)) { seen.add(t); q.push(t); } } return false; };
    // the top of an endless loop: the first instruction that is jumped back to and never gets to the end
    for (;;) { let top = Infinity; for (const [k, l] of next) for (const t of l) if (t <= k && t < top && !ends(t, -1)) top = t; if (top === Infinity) break; for (const [k, l] of next) if (k >= top) next.set(k, l.map((t) => (t === top ? E : t))); total.endless++; }
    const sure = (from, x) => from === x || !ends(from, x), branches = []; for (let k = f.from; k < f.to; k++) if (ins[k].kind === 'branch' && ins[k].imm !== 4) branches.push(k);
    p.blocks.forEach((b) => { if (b.fn !== fi || b.from >= b.to) return; total.blocks++; const x = b.from, want = new Set(); for (const a of branches) { total.pairs++; const [s, t] = next.get(a); if (sure(s, x) !== sure(t, x)) want.add(a); } const got = new Set(b.cd.filter((k) => ins[k].kind === 'branch' && ins[k].imm !== 4)); if (want.size !== got.size || [...want].some((a) => !got.has(a))) { if (total.wrong++ < 5) console.log(`${tag} ${f.name}() line ${p.stmts[p.dbg[x].st]?.line}: compiler says ${[...got]}, definition says ${[...want]}`); } });
  });
}
if (seed === 1) for (const n of ['snake', 'bricks', 'maze', 'mandelbrot', 'life']) for (const optimize of [true, false]) check(compileC(readFileSync(`programs/${n}.c`, 'utf8'), { optimize }), n);
for (let i = 0; i < N; i++) for (const optimize of [true, false]) { const loop = i % 2 ? 'for (;;) { body(); if (keys & 1) sum(); wait(); if (keys & 2) { body(); if (ticks % 3) sum(); } }' : 'body(); sum(); return 0;'; check(compileC(generate(seed * 100003 + i) + `int main() { ${loop} }`, { optimize }), `program ${i}`); }
console.log(`seed ${seed}: ${total.programs} programs, ${total.blocks} blocks, ${total.pairs} block and branch pairs, ${total.endless} endless loops: ${total.wrong} blocks wrong`); process.exit(total.wrong ? 1 : 0);
