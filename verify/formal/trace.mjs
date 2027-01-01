// trace.mjs <out.json> [steps]: runs the gate-level simulator the page uses (FlatSim in
// src/sim.js) on random instructions from a random state. run.py replays the same inputs on the
// exported formal model and compares every register bit and every pin: the thing that is proved
// is the thing that runs.
import { readFileSync, writeFileSync } from 'node:fs';
import { buildCPU } from '../../src/cpu.js';
import { FlatSim } from '../../src/sim.js';
const [, , out, steps = '200'] = process.argv;
let s = 0x2545F491; const rnd = () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return s >>> 0; };
const net = buildCPU(), sim = new FlatSim(net), slaves = net.latches.filter((l) => l.phase === 1);
for (const l of slaves) sim.v[l.q] = rnd() >>> 7 & 1;
const ops = [0x33, 0x13, 0x03, 0x23, 0x63, 0x6f, 0x67, 0x37, 0x17, 0x0f];
const word = () => {                                       // mostly legal, sometimes noise
  const r = rnd(); if (r % 11 === 0) return rnd();
  const op = ops[r % 10]; let w = (rnd() & 0xffffff80 | op) >>> 0;
  if (op === 0x33) w = (w & 0x01ffffff | [0, 0, 0x40000000, 0x02000000][rnd() >>> 9 & 3]) >>> 0;
  if (op === 0x33 && (w >>> 25) === 1) w = (w & ~0x4000) >>> 0;
  return w;
};
const pins = { iaddr: net.outputs.iaddr, daddr: net.outputs.daddr, wdata: net.outputs.wdata, wstrb: net.outputs.wstrb, ren: net.outputs.ren, trap: net.outputs.trap, next_pc: net.outputs.next_pc, rd_data: net.outputs.rd_data, rd_we: net.outputs.rd_we, rs1: net.probes.rs1, rs2: net.probes.rs2, mul: net.probes.mul };
const state = () => slaves.map((l) => sim.v[l.q]).join('');
const T = { q: slaves.map((l) => l.q), start: state(), steps: [] };
for (let k = 0; k < +steps; k++) {
  const reset = k === 20 ? 1 : 0, idata = word(), rdata = rnd();
  sim.setBus(net.inputs.reset, reset); sim.setBus(net.inputs.idata, idata); sim.setBus(net.inputs.rdata, rdata);
  sim.settle();
  const o = {}; for (const [n, b] of Object.entries(pins)) o[n] = b.map((x) => sim.v[x]).join('');
  sim.clock();
  T.steps.push({ reset, idata, rdata, out: o, state: state() });
}
writeFileSync(out, JSON.stringify(T));
console.log(JSON.stringify({ steps: T.steps.length, traps: T.steps.filter((t) => t.out.trap === '1').length }));
