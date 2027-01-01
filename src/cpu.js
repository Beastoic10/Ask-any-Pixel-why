// cpu.js: a single-cycle 32-bit RISC-V processor (RV32I + Zmmul), described so that it
// elaborates to nothing but 2-input NAND gates.
//
// Every instruction takes one clock. During the cycle the program counter addresses the
// instruction memory, the instruction steers the datapath, and the results wait at the
// inputs of the master latches. The rising edge of clk commits them all at once.

import { Netlist } from './hdl.js';

const bits = (b, hi, lo) => b.slice(lo, hi + 1);
const rep = (n, k) => new Array(k).fill(n);

export function buildCPU() {
  const h = new Netlist();
  const clk = h.input('clk', 1), reset = h.input('reset', 1);
  const I = h.input('idata', 32);      // instruction word from memory
  const M = h.input('rdata', 32);      // data word from memory
  const clkb = h.scope('clk', () => h.nand1keep(clk, 'clk~'));
  const run = h.scope('dec', () => h.not(reset, 'run'));

  // ---- decoder ---------------------------------------------------------------------------
  const op = bits(I, 6, 2), f3 = bits(I, 14, 12), f7 = bits(I, 31, 25);
  const rd = bits(I, 11, 7), rs1 = bits(I, 19, 15), rs2 = bits(I, 24, 20);
  const D = h.scope('dec', () => {
    const d = {};
    const is = (pat, nm) => h.match(op, pat, nm);
    d.lui = is('01101', 'lui'); d.auipc = is('00101', 'auipc');
    d.jal = is('11011', 'jal'); d.jalr = is('11001', 'jalr');
    d.branch = is('11000', 'branch'); d.load = is('00000', 'load'); d.store = is('01000', 'store');
    d.opimm = is('00100', 'opimm'); d.op = is('01100', 'op'); d.fence = is('00011', 'fence');
    const f = (pat) => h.match(f3, pat, 'f3');
    const f000 = f('000'), f001 = f('001'), f101 = f('101');
    const z7 = h.match(f7, '0000000', 'f7zero'), s7 = h.match(f7, '0100000', 'f7sub'), m7 = h.match(f7, '0000001', 'f7mul');
    const f31 = [f3[1]], f30 = [f3[0]], f32 = [f3[2]];
    d.mul = h.and(d.op, m7, 'mul');
    d.alu = h.or(d.op, d.opimm, 'alu');
    d.slt = h.and(d.alu, h.match(f3, '01-', 'f3slt'), 'slt');
    // subtract for SUB, for the comparisons, and for branches
    d.sub = h.or(h.or(h.and(h.and(d.op, [f7[5]], 'op30'), f000, 'subop'), d.slt, 'cmp'), d.branch, 'sub');
    d.useImm = h.nand(h.not(d.op, 'op~'), h.not(d.branch, 'branch~'), 'useReg');
    d.useImm = h.not(d.useImm, 'useImm');
    d.jump = h.or(d.jal, d.jalr, 'jump');
    // which encodings are real instructions
    const loadOk = h.and(h.nand(f31, f30, 'ld3'), h.nand(f32, f31, 'ld67'), 'loadOk');
    const storeOk = h.and(h.not(f32, 'f32~'), h.nand(f31, f30, 'ld3'), 'storeOk');
    const brOk = h.nand(f31, h.not(f32, 'f32~'), 'brOk');
    const zs = h.or(z7, s7, 'zs');
    const immOk = h.and(h.nand(f001, h.not(z7, 'z7~'), 'slliOk'), h.nand(f101, h.not(zs, 'zs~'), 'srliOk'), 'immOk');
    const opOk = h.or(h.or(z7, h.and(s7, h.or(f000, f101, 'f05'), 'subsra'), 'base'), h.and(m7, h.not(f32, 'f32~'), 'mulOk'), 'opOk');
    const any = h.orAll([
      ...d.lui, ...d.auipc, ...d.jal, ...h.and(d.jalr, f000, 'jalrOk'),
      ...h.and(d.branch, brOk, 'branchOk'), ...h.and(d.load, loadOk, 'loadOk2'), ...h.and(d.store, storeOk, 'storeOk2'), ...h.and(d.opimm, immOk, 'opimmOk'),
      ...h.and(d.op, opOk, 'opOk2'), ...h.and(d.fence, f000, 'fenceOk'),
    ], 'legal');
    d.legal = h.and(any, h.and([I[0]], [I[1]], 'low11'), 'legal');
    d.writes = h.orAll([...d.alu, ...d.load, ...d.jump, ...h.or(d.lui, d.auipc, 'upper')], 'writes');
    d.f000 = f000;
    return d;
  });

  // ---- immediates ------------------------------------------------------------------------
  const sign = [I[31]];
  const immA = h.scope('imm', () => [            // I and S formats, for the ALU
    ...h.mux(D.store, bits(I, 24, 20), bits(I, 11, 7), 'low'), ...bits(I, 30, 25), ...rep(I[31], 21)]);
  const immT = h.scope('imm', () => {            // B, J and U formats, for the target adder
    const isB = D.branch, isU = D.auipc, notU = h.not(isU, 'auipc~');
    const a = h.mux(isB, bits(I, 24, 21), bits(I, 11, 8), 'bj4_1');
    const b = bits(I, 30, 25);
    const c = h.mux(isB, [I[20]], [I[7]], 'bj11');
    const lo = h.and([...a, ...b, ...c], notU, 'lo');
    const mid = h.mux(isB, bits(I, 19, 12), rep(I[31], 8), 'mid');
    const hi = h.mux(isU, rep(I[31], 12), bits(I, 31, 20), 'hi');
    return [0, ...lo, ...mid, ...hi];
  });

  // ---- program counter -------------------------------------------------------------------
  const pcL = h.scope('pc', () => {
    const pcen = h.latch(null, clkb, 1, 0, 'go');               // frozen after a trap
    const m = h.latch(null, clkb, 30, 0, 'next');
    const ck = h.and(clk, pcen.q, 'ck');
    const s = h.latch(m.q, ck, 30, 1, 'pc');
    return { m, s, pcen };
  });
  const pc = [0, 0, ...pcL.s.q];
  const pc4 = h.scope('pc.inc', () => [0, 0, ...h.increment(pcL.s.q, 'inc')]);
  const target = h.scope('pc.add', () => {
    const r = h.adder(pcL.s.q, bits(immT, 31, 2), null, { style: 'bk', name: 'tgt' });
    return [0, immT[1], ...r.sum];
  });

  // ---- register file ---------------------------------------------------------------------
  const rf = h.scope('rf', () => {
    const wd = h.scope('wr', () => h.latch(null, clkb, 32, 0, 'd'));
    const wa = h.scope('wr', () => h.latch(null, clkb, 5, 0, 'rd'));
    const we = h.scope('wr', () => h.latch(null, clkb, 1, 0, 'we'));
    const dec = h.scope('wr', () => {
      const t = wa.q, n = wa.qn;
      const a43 = h.and([n[3], t[3], n[3], t[3]], [n[4], n[4], t[4], t[4]], 'a43');
      const a10 = h.and([n[0], t[0], n[0], t[0]], [n[1], n[1], t[1], t[1]], 'a10');
      const a2w = h.and([n[2], t[2]], rep(we.q[0], 2), 'a2w');
      const p8 = h.and([0, 0, 1, 1, 2, 2, 3, 3].map((i) => a43[i]), [0, 1, 0, 1, 0, 1, 0, 1].map((j) => a2w[j]), 'p8');
      const r = [...Array(32).keys()];
      return h.and(r.map((i) => p8[i >> 2]), r.map((i) => a10[i & 3]), 'sel');
    });
    const regs = [rep(0, 32)];
    for (let r = 1; r < 32; r++) {
      h.scope('x' + r, () => {
        const en = h.and([dec[r]], clk, 'en');
        regs.push(h.latch(wd.q, en, 32, 1, 'q').q);
      });
    }
    const port = (sel, tag) => {
      let level = regs;
      for (let lv = 0; lv < 5; lv++) {
        const next = [];
        for (let i = 0; i < level.length; i += 2) {
          const row = (i + 1) << lv;                            // in-order position in the tree
          next.push(h.scope('x' + row, () => {
            const sn = h.nand1keep([sel[lv]], tag + '.n'), s = h.nand1keep(sn, tag + '.s');
            return h.mux2(sn, s, level[i], level[i + 1], tag);
          }));
        }
        level = next;
      }
      return level[0];
    };
    const a = port(rs1, 'a'), b = port(rs2, 'b');
    return { wd, wa, we, regs, a, b };
  });
  const A = rf.a, B2 = rf.b;

  // ---- arithmetic ------------------------------------------------------------------------
  const opB = h.scope('alu.op', () => h.mux(D.useImm, B2, immA, 'b'));
  const add = h.scope('alu.add', () => {
    const y = h.xor(opB, D.sub, 'y');
    return h.adder(A, y, D.sub, { style: 'ks', name: 'add' });
  });
  const sum = add.sum;
  const cmp = h.scope('alu.cmp', () => {
    const eq = h.andAll(add.p, 'eq');
    const ltu = h.not(add.cout, 'ltu');
    const uns = h.mux(D.branch, [f3[0]], [f3[1]], 'uns');
    const differ = h.and(h.not([add.p[31]], 'differ'), h.not(uns, 'uns~'), 'flip');
    const lt = h.xor(ltu, differ, 'lt');
    const cond = h.xor(h.mux([f3[2]], eq, lt, 'sel'), [f3[0]], 'cond');
    const taken = h.and(cond, D.branch, 'taken');
    return { eq, lt, taken };
  });
  const logic = h.scope('alu.logic', () => {
    // and = g, xor = p, or = g|p: the adder's first row already made them
    const useP = h.not([f3[0]], 'useP'), useG = [f3[1]];
    return h.nand(h.nand(add.p, useP, 'p'), h.nand(add.g, useG, 'g'), 'out');
  });
  const shift = h.scope('alu.shift', () => {
    const right = [f3[2]], left = h.not(right, 'left');
    const fill = h.and([I[30]], [A[31]], 'fill');
    const n = h.xor(bits(opB, 4, 0), left, 'n');
    const lo = h.and(bits(A, 30, 0), right, 'lo');
    const mid = h.mux(left, [A[31]], [A[0]], 'mid');
    const hi = h.mux(left, rep(fill[0], 31), bits(A, 31, 1), 'hi');
    let z = [...lo, ...mid, ...hi];
    for (const k of [4, 3, 2, 1, 0]) {
      const d = 1 << k, w = 31 + d;
      z = h.mux([n[k]], z.slice(0, w), z.slice(d, w + d), 's' + d);
    }
    return z;
  });

  // ---- multiplier: a 33 x 32 carry-save array that works on complements -------------------
  const mul = h.scope('mul', () => {
    const a = h.scope('in', () => h.and(A, D.mul, 'a')), b = h.scope('in', () => h.and(B2, D.mul, 'b'));
    const as = h.scope('in', () => h.and([a[31]], h.nand([f3[0]], [f3[1]], 'sa'), 'as'));
    const bs = h.scope('in', () => h.and([b[31]], h.not([f3[1]], 'sb'), 'bs'));
    const pp = (i) => [...h.nand(a, [b[i]], 'pp'), ...h.and(as, [b[i]], 'pps')];
    let S = h.scope('r0', () => pp(0)), C = rep(1, 33);
    const low = [S[0]];
    for (let i = 1; i < 32; i++) {
      h.scope('r' + i, () => {
        const r = h.fullAdder(pp(i), [...S.slice(1), 1], C, 'fa');
        S = r.sum; C = r.carry;
      });
      low.push(S[0]);
    }
    const last = h.scope('r32', () => h.fullAdder(h.and(a, bs, 'pp'), S.slice(1), C.slice(0, 32), 'fa'));
    // ~(x + y + 1) = ~x + ~y, so the high half needs no carry-in and no inversions
    const high = h.scope('hi', () => h.adder(last.sum, [0, ...last.carry.slice(0, 31)], null, { style: 'bk', name: 'cpa' }).sum);
    return h.scope('out', () => h.not(h.mux(h.not(D.f000, 'high'), low, high, 'sel'), 'mul'));
  });

  // ---- load and store alignment -----------------------------------------------------------
  const off0 = [sum[0]], off1 = [sum[1]];
  const lsu = h.scope('lsu', () => {
    const byte = h.match(f3, '-00', 'byte'), word = [f3[1]], half = h.match(f3, '-01', 'half');
    const h16 = h.mux(off1, bits(M, 15, 0), bits(M, 31, 16), 'h');
    const b8 = h.mux(off0, h16.slice(0, 8), h16.slice(8, 16), 'b');
    const sgn = h.not([f3[2]], 'signed');
    const sb = h.and([b8[7]], sgn, 'sb'), sh = h.and(h.mux(byte, [h16[15]], [b8[7]], 'top'), sgn, 'sh');
    const load = [...b8, ...h.mux(byte, h16.slice(8, 16), rep(sb[0], 8), 'mid'), ...h.mux(word, rep(sh[0], 16), bits(M, 31, 16), 'hi')];
    const b0 = bits(B2, 7, 0), b1 = h.mux(byte, bits(B2, 15, 8), b0, 'w1');
    const b2 = h.mux(word, b0, bits(B2, 23, 16), 'w2'), b3 = h.mux(word, b1, bits(B2, 31, 24), 'w3');
    const no0 = h.not(off0, 'o0~'), no1 = h.not(off1, 'o1~');
    const hw = h.not(byte, 'byte~');
    const even = h.or(hw, no0, 'even'), odd = h.or(hw, off0, 'odd');
    const lo = h.or(word, no1, 'lo'), hi = h.or(word, off1, 'hi');
    const lanes = h.and([...even, ...odd, ...even, ...odd], [...lo, ...lo, ...hi, ...hi], 'lanes');
    const bad = h.or(h.and(h.not(byte, 'byte~'), off0, 'badhalf'), h.and(word, off1, 'badword'), 'bad');
    return { load, wdata: [...b0, ...b1, ...b2, ...b3], lanes, bad, half };
  });

  // ---- what happens next ------------------------------------------------------------------
  const ctl = h.scope('pc.ctl', () => {
    const toTarget = h.or(D.jal, cmp.taken, 'go');
    const badJump = h.or(h.and(toTarget, [target[1]], 'badt'), h.and(D.jalr, [sum[1]], 'badr'), 'badjump');
    const badMem = h.and(h.or(D.load, D.store, 'mem'), lsu.bad, 'badmem');
    const fault = h.or(h.or(badJump, badMem, 'misaligned'), h.not(D.legal, 'illegal'), 'fault');
    const trap = h.and(fault, run, 'trap');
    const ok = h.and(h.not(fault, 'fine'), run, 'ok');
    const n1 = h.mux(toTarget, bits(pc4, 31, 2), bits(target, 31, 2), 'n1');
    const n2 = h.mux(D.jalr, n1, bits(sum, 31, 2), 'n2');
    return { trap, ok, next: h.and(n2, run, 'next') };
  });
  h.scope('pc', () => { h.connect(pcL.m, ctl.next); h.connect(pcL.pcen, h.not(ctl.trap, 'hold~')); });

  // ---- result -----------------------------------------------------------------------------
  const result = h.scope('wb', () => {
    const arith = [...h.mux([f3[1]], [sum[0]], cmp.lt, 'slt'), ...h.and(sum.slice(1), h.not([f3[1]], 'f31~'), 'sum')];
    const r1 = h.mux([f3[2]], arith, logic, 'logic');
    const r2 = h.mux(h.match(f3, '-01', 'isShift'), r1, shift, 'shift');
    const r3 = h.mux(D.mul, r2, mul, 'mul');
    const r4 = h.mux(D.load, r3, lsu.load, 'load');
    const u = h.mux(D.auipc, pc4, target, 'pc');
    const v = h.mux(D.lui, u, [...rep(0, 12), ...bits(I, 31, 12)], 'lui');
    return h.mux(h.or(D.alu, D.load, 'data'), v, r4, 'rd');
  });
  const write = h.scope('wb', () => h.and(D.writes, ctl.ok, 'we'));
  h.scope('rf.wr', () => { h.connect(rf.wd, result); h.connect(rf.wa, rd); h.connect(rf.we, write); });

  // ---- pins -------------------------------------------------------------------------------
  h.scope('pins', () => {
    const st = h.and(D.store, ctl.ok, 'store');
    h.output('wstrb', h.and(lsu.lanes, st, 'wstrb'));
    h.output('ren', h.and(D.load, ctl.ok, 'ren'));
  });
  h.output('iaddr', pcL.s.q);
  h.output('daddr', sum);
  h.output('wdata', lsu.wdata);
  h.output('trap', ctl.trap);
  // architectural next-state functions, used by the fast simulator and by the proofs
  h.output('next_pc', ctl.next);
  h.output('rd_data', result);
  h.output('rd_we', write);

  Object.entries({
    pc: pcL.s.q, rs1: A, rs2: B2, opb: opB, sum, shift, logic, mul, load: lsu.load, result, target: target.slice(2), pc4: pc4.slice(2),
    taken: cmp.taken, eq: cmp.eq, lt: cmp.lt,
  }).forEach(([k, v]) => h.probe(k, v));
  for (let r = 1; r < 32; r++) h.probe('x' + r, rf.regs[r]);

  h.bufferize(32);
  const net = h.finish();
  net.name = 'RV32I+Zmmul';
  return net;
}
