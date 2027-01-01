import { buildCPU } from '../src/cpu.js';
import { compile, Machine, MEM } from '../src/sim.js';
const net = buildCPU(), c = compile(net), mod = new WebAssembly.Module(c.bytes), m = new Machine(net, c, mod);
const R = (f7, rs2, rs1, f3, rd, op = 0x33) => ((f7 << 25) | (rs2 << 20) | (rs1 << 15) | (f3 << 12) | (rd << 7) | op) | 0;
const Ii = (imm, rs1, f3, rd, op = 0x13) => ((imm << 20) | (rs1 << 15) | (f3 << 12) | (rd << 7) | op) | 0;
const S = (imm, rs2, rs1, f3) => (((imm >> 5) << 25) | (rs2 << 20) | (rs1 << 15) | (f3 << 12) | ((imm & 31) << 7) | 0x23) | 0;
const Bb = (imm, rs2, rs1, f3) => ((((imm >> 12) & 1) << 31) | (((imm >> 5) & 63) << 25) | (rs2 << 20) | (rs1 << 15) | (f3 << 12) | (((imm >> 1) & 15) << 8) | (((imm >> 11) & 1) << 7) | 0x63) | 0;
const progs = {
  'alu+mem loop': [Ii(0x400, 0, 0, 5), Ii(0, 0, 0, 6), /*loop*/ Ii(0, 5, 2, 7, 3), R(0, 6, 7, 0, 7), S(0, 7, 5, 2), Ii(3, 6, 0, 6), R(0, 6, 7, 4, 8), Ii(5, 8, 5, 9), Bb(-24, 0, 6, 1)],
  'multiply loop': [Ii(0x400, 0, 0, 5), Ii(1, 0, 0, 6), R(1, 6, 6, 0, 7), Ii(3, 7, 0, 6), R(1, 6, 7, 1, 8), Ii(5, 8, 5, 9), Bb(-16, 0, 6, 1)],
};
for (const [name, p] of Object.entries(progs)) {
  m.reset(); m.load(p);
  for (let i = 0; i < 30; i++) m.run(20000);
  const t = performance.now(); let n = 0; while (performance.now() - t < 700) { m.run(50000); n += 50000; }
  const hz = n / (performance.now() - t) * 1000;
  for (let i = 0; i < 20; i++) m.look(1000);
  const t2 = performance.now(); let k = 0; while (performance.now() - t2 < 400) { m.look(1000); k += 1000; }
  console.log(name.padEnd(14), 'run', (hz / 1e6).toFixed(2), 'MHz =', (hz * net.gateCount / 1e9).toFixed(0), 'G gate values/s;  look', (k / (performance.now() - t2)).toFixed(0), 'kHz');
}
