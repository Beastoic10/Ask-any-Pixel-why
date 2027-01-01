// export.mjs: writes the netlist elaborated from src/cpu.js as RTLIL made of $_NAND_ cells.
//
//   node export.mjs <outdir> [--mutate <gate>:<pin>:<net>]
//
// The storage model is the one src/sim.js uses (one formal step = one clock cycle):
//   * every combinational gate is a literal $_NAND_ cell, evaluated with clk = 0
//   * an open master (clk = 0) has q = NOT s~, which is its D input
//   * a slave is a flip-flop that loads D when its enable, re-evaluated with clk = 1, is 1
// Before writing anything, the structure that justifies this model is checked on the raw
// A/B arrays: see `discipline` below. A violated rule aborts the export.
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { buildCPU } from '../../src/cpu.js';
import { KIND } from '../../src/hdl.js';

const out = process.argv[2] || 'build';
mkdirSync(out, { recursive: true });
const net = buildCPU();
const { A, B, kind, size, latches, inputs, outputs, probes } = net;
const sha = createHash('sha256').update(Buffer.from(Int32Array.from(A).buffer)).update(Buffer.from(Int32Array.from(B).buffer)).digest('hex');

const mi = process.argv.indexOf('--mutate');
if (mi > 0) {
  const [g, pin, to] = process.argv[mi + 1].split(':');
  if (pin === 'A') A[+g] = +to; else B[+g] = +to;
}

// ---- structure -----------------------------------------------------------------------------
const fail = (m) => { console.error('STRUCTURE: ' + m); process.exit(2); };
const discipline = {};
{
  for (let i = 0; i < size; i++) {
    if (kind[i] === KIND.GATE) { if (A[i] < 2 || B[i] < 2 || A[i] >= size || B[i] >= size) fail('gate ' + i + ' has a constant or missing input'); }
    else if (A[i] !== -1 || B[i] !== -1) fail('non-gate ' + i + ' has inputs');
  }
  discipline.two_input_nands_only = true;
  // Trust the gate arrays, not the metadata: the buffer pass may have moved the data and enable
  // pins of a cell to buffer outputs. Those must still carry the same function. The feedback
  // inside the cell must be direct: a buffer in the loop makes it a different, unproved cell.
  const lit = new Map();                                   // net -> [class, inverted]
  const strash = new Map();
  const isQ0 = new Uint8Array(size); for (const l of latches) { isQ0[l.q] = 1; isQ0[l.qn] = 1; }
  const canon = (x) => {
    if (lit.has(x)) return lit.get(x);
    let r;
    if (kind[x] !== KIND.GATE || isQ0[x]) r = [x, 0];
    else {
      const a = canon(A[x]), b = canon(B[x]);
      if (a[0] === b[0] && a[1] === b[1]) r = [a[0], a[1] ^ 1];
      else { const k = [a, b].map((v) => v[0] * 2 + v[1]).sort((p, q) => p - q).join(','); if (!strash.has(k)) strash.set(k, x); r = [strash.get(k), 0]; }
    }
    lit.set(x, r); return r;
  };
  const same = (x, y) => { const p = canon(x), q = canon(y); return p[0] === q[0] && p[1] === q[1]; };
  let split = 0;
  for (const l of latches) {
    const enS = B[l.sn], enR = B[l.rn];
    if (!(A[l.rn] === l.sn && A[l.q] === l.sn && B[l.q] === l.qn && A[l.qn] === l.rn && B[l.qn] === l.q)) fail('latch ' + net.nameOf(l.q) + ' is not the 4-NAND cell' + (same(B[l.qn], l.q) && same(B[l.q], l.qn) ? ': its feedback runs through a buffer (Netlist.bufferize must not move the pins inside a latch)' : ''));
    if (!same(enS, enR)) fail('latch ' + net.nameOf(l.q) + ' has two different enables');
    if (!same(A[l.sn], l.d)) fail('latch ' + net.nameOf(l.q) + ' does not load its data net');
    if (enS !== enR) split++;
    l.en = enS; l.enR = enR; l.d = A[l.sn];
  }
  net.canon = canon;
  discipline.latch_cells_are_the_4_nand_cell = latches.length;
  discipline.latches_whose_two_enable_pins_sit_on_different_buffers = split;
  // with the slaves shut and the masters transparent (clk = 0) the netlist must be acyclic
  const isQ = new Uint8Array(size); for (const l of latches) { isQ[l.q] = 1; isQ[l.qn] = 1; }
  const through = new Map(latches.flatMap((l) => (l.phase === 0 ? [[l.q, [l.sn]], [l.qn, [l.q]]] : [[l.q, []], [l.qn, [l.q]]])));
  const color = new Uint8Array(size);
  for (let s = 0; s < size; s++) {
    if (color[s]) continue;
    const st = [s];
    while (st.length) {
      const x = st[st.length - 1];
      if (color[x] === 2) { st.pop(); continue; }
      if (color[x] === 1) { color[x] = 2; st.pop(); continue; }
      color[x] = 1;
      if (kind[x] === KIND.GATE) for (const d of through.get(x) ?? [A[x], B[x]]) { if (color[d] === 1) fail('combinational loop through ' + net.nameOf(d)); if (!color[d]) st.push(d); }
    }
  }
  discipline.acyclic_between_latches = true;
  // three-valued evaluation of the clock tree: everything but clk unknown
  const clk = inputs.clk[0], X = 2;
  const clocked = new Uint8Array(size); clocked[clk] = 1;
  let grew = true;
  while (grew) { grew = false; for (let i = 0; i < size; i++) if (kind[i] === KIND.GATE && !isQ[i] && !clocked[i] && (clocked[A[i]] || clocked[B[i]])) { clocked[i] = 1; grew = true; } }
  const val3 = (c) => { const memo = new Map([[clk, c]]); const f = (x) => { if (memo.has(x)) return memo.get(x); if (!clocked[x]) return X; const a = f(A[x]), b = f(B[x]); const r = a === 0 || b === 0 ? 1 : a === 1 && b === 1 ? 0 : X; memo.set(x, r); return r; }; return f; };
  const lo = val3(0), hi = val3(1);
  const masterQ = new Set(latches.filter((l) => l.phase === 0).flatMap((l) => [l.q, l.qn]));
  const cone = (x, seen = new Set()) => { if (seen.has(x)) return seen; seen.add(x); if (kind[x] === KIND.GATE && !isQ[x]) { cone(A[x], seen); cone(B[x], seen); } return seen; };
  const enables = new Set(latches.flatMap((l) => [l.en, l.enR]));
  for (const l of latches) {
    if (l.phase === 0) { if (lo(l.en) !== 1 || hi(l.en) !== 0 || lo(l.enR) !== 1 || hi(l.enR) !== 0) fail('master ' + net.nameOf(l.q) + ' is not open exactly while clk = 0'); }
    else {
      if (lo(l.en) !== 0 || lo(l.enR) !== 0) fail('slave ' + net.nameOf(l.q) + ' may be open while clk = 0');
      for (const x of new Set([...cone(l.en), ...cone(l.enR)])) if (kind[x] !== KIND.GATE ? x !== clk : isQ[x] && !masterQ.has(x)) fail('slave enable of ' + net.nameOf(l.q) + ' depends on ' + net.nameOf(x));
      if (!masterQ.has(net.canon(l.d)[0])) fail('slave ' + net.nameOf(l.q) + ' does not load from a master');
    }
  }
  discipline.masters_open_iff_clk_low = latches.filter((l) => l.phase === 0).length;
  discipline.slaves_shut_while_clk_low_and_enables_and_data_held_by_masters_while_high = latches.filter((l) => l.phase === 1).length;
  // the clock reaches storage cells only: no data gate sees it
  const onlyEnable = new Uint8Array(size); const stack = [...enables]; for (const e of enables) onlyEnable[e] = 1;
  while (stack.length) { const x = stack.pop(); if (kind[x] === KIND.GATE && !isQ[x]) for (const d of [A[x], B[x]]) if (!onlyEnable[d]) { onlyEnable[d] = 1; stack.push(d); } }
  const cell = new Map(); for (const l of latches) { cell.set(l.sn, l); cell.set(l.rn, l); }
  for (let i = 0; i < size; i++) if (kind[i] === KIND.GATE && clocked[i] && !onlyEnable[i] && !cell.has(i)) fail('clock leaks into data gate ' + net.nameOf(i));
  for (const b of Object.values(outputs)) for (const x of b) if (clocked[x]) fail('output depends on clk');
  discipline.clock_feeds_latch_enables_only = true;
  // a trap repeats as long as registers, program counter and instruction word stay the same
  const pinsOf = new Set(inputs.rdata), seen = new Set(), todo = [...outputs.trap];
  while (todo.length) { const x = todo.pop(); if (seen.has(x)) continue; seen.add(x); if (pinsOf.has(x)) fail('trap depends on rdata'); if (kind[x] === KIND.GATE && !(isQ[x] && through.get(x).length === 0)) todo.push(...(through.get(x) ?? [A[x], B[x]])); }
  discipline.trap_ignores_read_data = true;
  net.clocked = clocked; net.isQ = isQ;
}

// ---- RTLIL ---------------------------------------------------------------------------------
const L = [];
const ports = [];
let pid = 1;
const port = (name, width, dir) => { ports.push(name); L.push(`  wire width ${width} ${dir} ${pid++} \\${name}`); };
const regs = []; for (let r = 1; r < 32; r++) regs.push(...probes['x' + r]);
const wantOut = { iaddr: outputs.iaddr, daddr: outputs.daddr, wdata: outputs.wdata, wstrb: outputs.wstrb, ren: outputs.ren, trap: outputs.trap, next_pc: outputs.next_pc, rd_data: outputs.rd_data, rd_we: outputs.rd_we, rs1: probes.rs1, rs2: probes.rs2, mul: probes.mul, xregs: regs };
L.push('module \\chip');
port('clock', 1, 'input'); port('reset', 1, 'input'); port('idata', 32, 'input'); port('rdata', 32, 'input');
for (const [k, b] of Object.entries(wantOut)) port(k, b.length, 'output');
L.push(`  wire width ${size} \\n`, `  wire width ${size} \\h`);
const N = (x) => (x === 0 ? "1'0" : x === 1 ? "1'1" : `\\n [${x}]`);
const slaveQ = new Set(latches.filter((l) => l.phase === 1).map((l) => l.q)), masterSn = new Map(latches.filter((l) => l.phase === 0).map((l) => [l.q, l.sn])), slaveQn = new Map(latches.filter((l) => l.phase === 1).map((l) => [l.qn, l.q]));
const cell2 = (type, name, a, b, y) => { L.push(`  cell ${type} $${name}`, `    connect \\A ${a}`); if (b !== null) L.push(`    connect \\B ${b}`); L.push(`    connect \\Y ${y}`, '  end'); };
let nands = 0;
for (let i = 2; i < size; i++) {
  if (kind[i] !== KIND.GATE || slaveQ.has(i)) continue;
  if (masterSn.has(i)) cell2('$_NOT_', 'q' + i, N(masterSn.get(i)), null, N(i));
  else if (slaveQn.has(i)) cell2('$_NOT_', 'qn' + i, N(slaveQn.get(i)), null, N(i));
  else { cell2('$_NAND_', 'g' + i, N(A[i]), N(B[i]), N(i)); nands++; }
}
// clock tree once more, with clk = 1
const clk = inputs.clk[0];
const H = (x) => (x === clk ? "1'1" : net.clocked[x] ? `\\h [${x}]` : N(x));
const hot = new Set(); const addHot = (x) => { if (!net.clocked[x] || x === clk || hot.has(x)) return; hot.add(x); addHot(A[x]); addHot(B[x]); };
for (const l of latches) if (l.phase === 1) addHot(l.en);
for (const i of hot) cell2('$_NAND_', 'h' + i, H(A[i]), H(B[i]), `\\h [${i}]`);
for (const l of latches) if (l.phase === 1) L.push(`  cell $_DFFE_PP_ $ff${l.q}`, '    connect \\C \\clock', `    connect \\D ${N(l.d)}`, `    connect \\E ${H(l.en)}`, `    connect \\Q ${N(l.q)}`, '  end');
const sig = (b) => `{ ${b.slice().reverse().map(N).join(' ')} }`;
L.push(`  connect ${N(clk)} 1'0`, `  connect ${N(inputs.reset[0])} \\reset`);
inputs.idata.forEach((x, i) => L.push(`  connect ${N(x)} \\idata [${i}]`));
inputs.rdata.forEach((x, i) => L.push(`  connect ${N(x)} \\rdata [${i}]`));
for (const [k, b] of Object.entries(wantOut)) L.push(`  connect \\${k} ${sig(b)}`);
L.push('end');
writeFileSync(join(out, 'chip.il'), L.join('\n') + '\n');
writeFileSync(join(out, 'netlist.json'), JSON.stringify({
  sha256: sha, nets: size, gates: net.gateCount, nandCells: nands, hotCells: hot.size, latches: latches.length, discipline,
  A: [...A], B: [...B], kind: [...kind], latchCells: latches, inputs, outputs, probes,
  names: Array.from({ length: size }, (_, i) => net.nameOf(i)), mods: Array.from({ length: size }, (_, i) => net.mods[net.mod[i]]),
}));
console.log(JSON.stringify({ sha256: sha, gates: net.gateCount, latches: latches.length, discipline }));
