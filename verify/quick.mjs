// Random single-instruction tests: flat netlist, wasm run(), wasm look() and the spec must agree.
import { buildCPU } from '../src/cpu.js';
import { compile, FlatSim, Machine, MEM, RAM_BYTES, EXIT } from '../src/sim.js';
import { step } from './spec.js';
const net = buildCPU();
let t = performance.now();
const c = compile(net);
console.log('compile', (performance.now() - t).toFixed(0), 'ms', c.stats);
t = performance.now();
const mod = new WebAssembly.Module(c.bytes);
console.log('wasm module', (performance.now() - t).toFixed(0), 'ms');
const seed = Number(process.argv[2] || 1), N = Number(process.argv[3] || 20000);
let s = (seed * 2654435761) >>> 0 || 1;
const rnd = () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s; };
const pick = (a) => a[rnd() % a.length];
const val = () => pick([() => rnd() | 0, () => rnd() & 255, () => -(rnd() & 255), () => 0, () => -1, () => 0x7fffffff, () => -0x80000000, () => 1 << (rnd() & 31), () => rnd() % RAM_BYTES])();
const ops = [0x37, 0x17, 0x6f, 0x67, 0x63, 0x03, 0x23, 0x13, 0x33, 0x33, 0x0f, 0x73];
const m = new Machine(net, c, mod), m2 = new Machine(net, c, mod), flat = new FlatSim(net);
let traps = 0, bus = 0, flatN = 0, gateChecks = 0;
for (let k = 0; k < N; k++) {
  let ins = rnd();
  if (rnd() % 16) { ins = (ins & ~127) | pick(ops); if ((ins & 127) === 0x33 || ((ins & 127) === 0x13 && ((ins >> 12) & 3) === 1)) if (rnd() % 8) ins = (ins & 0x01ffffff) | (pick([0, 0, 0x20, 1, 1]) << 25); }
  ins >>>= 0;
  const x = new Int32Array(32); for (let i = 1; i < 32; i++) x[i] = val();
  const rs1 = (ins >>> 15) & 31;
  if (((ins & 127) === 3 || (ins & 127) === 0x23) && rs1 && rnd() % 8) x[rs1] = 2048 + rnd() % (RAM_BYTES - 4096);
  const pc = (rnd() % (RAM_BYTES / 4)) * 4, data = rnd();
  // spec
  const sp = { x: x.slice(), pc }; let wr = null, raddr = -1;
  const r = step(sp, { fetch: () => ins | 0, read: (a) => { raddr = a >>> 0; return data | 0; }, write: (a, n, v) => { wr = { a: a >>> 0, n, v }; } });
  const outside = (raddr >= RAM_BYTES) || (wr && wr.a >= RAM_BYTES);
  for (const mm of [m, m2]) {
    mm.regs.set(x); mm.pc = pc; mm.cycle = k + 1; mm.ram32.fill(data, 0, 0); mm.ram32[pc >> 2] = ins;
    if (raddr >= 0 && !outside) { if ((raddr >> 2) === (pc >> 2)) { mm.skip = true; } else mm.skip = false; mm.ram32[raddr >> 2] = mm.skip ? ins : data; }
    else mm.skip = false;
  }
  if (m.skip) continue;
  const before = wr && !outside ? m.ram32[wr.a >> 2] : 0;
  const e1 = m.run(1), e2 = m2.look(1);
  const bad = (why) => { console.log('MISMATCH', why, 'ins', ins.toString(16).padStart(8, '0'), 'pc', pc.toString(16), { r, e1, e2, spec: [...sp.x].map((v) => v >>> 0), got: [...m.regs].map((v) => v >>> 0), gotpc: m.pc, specpc: sp.pc }); process.exit(1); };
  if (r.trap) { traps++; if (e1 !== EXIT.TRAP || e2 !== EXIT.TRAP) bad('trap'); }
  else if (outside) { bus++; if (e1 !== EXIT.BUS || e2 !== EXIT.BUS) bad('bus'); }
  else {
    if (e1 === EXIT.TRAP || e1 === EXIT.BUS) bad('unexpected exit');
    for (let i = 0; i < 32; i++) if (m.regs[i] !== sp.x[i] || m2.regs[i] !== sp.x[i]) bad('x' + i);
    if (m.pc !== sp.pc || m2.pc !== sp.pc) bad('pc');
    if (wr) {
      let want = before; const sh = 8 * (wr.a & 3), mask = wr.n === 4 ? -1 : ((1 << (8 * wr.n)) - 1) << sh;
      want = (want & ~mask) | ((wr.v << sh) & mask);
      if (m.ram32[wr.a >> 2] !== (want | 0) || m2.ram32[wr.a >> 2] !== (want | 0)) bad('memory');
    }
  }
  // literal one-gate-at-a-time evaluation, every net compared with look()
  if (k % 8 === 0 && !r.trap && !outside) {
    flatN++;
    flat.setBus(net.inputs.reset, 0); flat.setBus(net.inputs.idata, ins);
    flat.setBus(net.probes.pc, pc / 4); for (let i = 1; i < 32; i++) flat.setBus(net.probes['x' + i], x[i] >>> 0);
    flat.setBus(net.inputs.rdata, 0); flat.settle();
    const at = flat.getBus(net.outputs.daddr); flat.setBus(net.inputs.rdata, at < RAM_BYTES ? ((at >> 2) === (pc >> 2) ? ins : (wr && (wr.a >> 2) === (at >> 2)) ? before >>> 0 : m.ram32[at >> 2] >>> 0) : m2.ram32[((at & (RAM_BYTES - 4)) >> 2)] >>> 0); flat.settle();
    for (let n = 2; n < net.size; n++) { gateChecks++; if (m2.netValue(n) !== flat.v[n]) bad('net ' + net.nameOf(n) + ' look=' + m2.netValue(n) + ' flat=' + flat.v[n]); }
    flat.clock();
    for (let i = 1; i < 32; i++) if ((flat.getBus(net.probes['x' + i]) | 0) !== sp.x[i]) bad('flat x' + i);
    if (flat.getBus(net.probes.pc) * 4 !== sp.pc) bad('flat pc');
  }
}
console.log('ok', N, 'random instructions,', traps, 'traps,', bus, 'bus faults;', flatN, 'checked gate by gate (', gateChecks, 'net comparisons)');
