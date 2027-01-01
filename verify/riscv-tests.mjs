// The official RISC-V instruction tests, assembled by Clang and run on the NAND gates.
// usage: node verify/riscv-tests.mjs
import { execFile } from 'node:child_process';
import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { machine, EXIT } from './board.mjs';
const root = join(import.meta.dirname, '..'), rt = join(root, 'third_party/riscv-tests'), out = join(root, 'build/rvtests'), py = join(root, '.venv/Scripts/python.exe');
mkdirSync(out, { recursive: true });
// left out: what the chip does not implement (it is RV32I + Zmmul)
const skip = { ma_data: 'misaligned accesses trap on this chip, which the ISA allows', fence_i: 'FENCE.I belongs to the separate Zifencei extension; the chip traps on it', div: 'no divider', divu: 'no divider', rem: 'no divider', remu: 'no divider' };
const tests = ['rv32ui', 'rv32um'].flatMap((d) => readdirSync(join(rt, 'isa', d)).filter((f) => f.endsWith('.S')).map((f) => ({ set: d, name: f.slice(0, -2), src: join(rt, 'isa', d, f) }))).filter((t) => !skip[t.name]);
const build = (t) => new Promise((ok, no) => { t.elf = join(out, `${t.set}-${t.name}.elf`); execFile(py, ['-m', 'ziglang', 'cc', '-target', 'riscv32-freestanding-none', '-mcpu=generic_rv32+m', '-nostdlib', '-static', '-Wl,-T,' + join(root, 'verify/rvenv/link.ld'), '-I' + join(root, 'verify/rvenv'), '-I' + join(rt, 'isa/macros/scalar'), t.src, '-o', t.elf], (e, so, se) => (e ? no(new Error(t.name + ': ' + se)) : ok())); });
const queue = [...tests]; await Promise.all([1, 2, 3, 4].map(async () => { while (queue.length) await build(queue.shift()); }));
function loadElf(ram, file) {           // copy every loadable segment
  const b = readFileSync(file), d = new DataView(b.buffer, b.byteOffset, b.length), ph = d.getUint32(28, true), sz = d.getUint16(42, true), n = d.getUint16(44, true);
  for (let i = 0; i < n; i++) { const p = ph + i * sz; if (d.getUint32(p, true) !== 1) continue; const off = d.getUint32(p + 4, true), va = d.getUint32(p + 12, true), fs = d.getUint32(p + 16, true); ram.set(b.subarray(off, off + fs), va); }
}
const m = machine(); let bad = 0, cycles = 0; const line = [];
for (const t of tests) {
  m.reset(); m.ram.fill(0); loadElf(m.ram, t.elf); let e = EXIT.BUDGET; while (e === EXIT.BUDGET && m.cycle < 2e6) e = m.run(1e5);
  const gp = m.regs[3] | 0, at = m.ram32[m.pc >> 2] >>> 0, ok = e === EXIT.TRAP && at === 0x73 && gp === 1; cycles += m.cycle; line.push(`${ok ? 'ok  ' : 'FAIL'} ${t.set}-${t.name}`);
  if (!ok) { bad++; console.log(`FAIL ${t.set}-${t.name}: exit ${e}, pc ${m.pc.toString(16)}, instruction ${at.toString(16)}, gp ${gp} (test ${gp >> 1}), cycle ${m.cycle}`); }
}
console.log(line.join('\n')); console.log(`${tests.length - bad} of ${tests.length} official tests pass on the gates, ${cycles} cycles`);
console.log('left out: ' + Object.entries(skip).map(([k, v]) => `${k} (${v})`).join(', '));
writeFileSync(join(root, 'verify/results/riscv-tests.json'), JSON.stringify({ passed: tests.length - bad, total: tests.length, cycles, tests: tests.map((t) => `${t.set}-${t.name}`), skipped: skip }, null, 1));
process.exit(bad ? 1 : 0);
