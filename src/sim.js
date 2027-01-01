// sim.js: turns the NAND netlist into WebAssembly.
//
// There is no CPU emulator in here. The generator never looks at what the gates mean; it only
// packs NANDs that sit side by side into machine words, so that one AND + XOR evaluates up to
// 64 of them, and works out the shifts and masks that stand in for the wires between words.
//
// Two programs come out of the same netlist:
//   run(n)    evaluates every gate whose output can matter, sharing exact duplicates (buffers)
//   look(n)   evaluates every gate literally, on both clock phases, and counts how often each
//             one switches; the picture of the chip is drawn from it

import { KIND, ROLE } from './hdl.js';

export const RAM_BYTES = 0x20000;
export const PAGE = 1024;
export const MEM = {
  RAM: 0,
  STAMP: 0x20000,            // for every byte: the cycle that last wrote it
  REGS: 0xA0000, RSTAMP: 0xA0080,
  PC: 0xA0100, CYCLE: 0xA0104, FAULT: 0xA0108,
  DIRTY: 0xA0200,            // one flag per 1 KB page
  VAL: 0xA1000,              // look(): value words, 8 bytes per group
  PLANE: 0xA9000,            // look(): four bit-sliced counter planes of toggles
  TRACE: 0x100000,           // trace(): 16 bytes per cycle
  TRACE_MAX: 0x20000,
  END: 0x300000,
};
export const EXIT = { BUDGET: 0, WAIT: 1, TRAP: 2, BUS: 3 };
export const WAIT_ADDR = 0x1FFFC;    // a store here stops the clock until the next video frame

// --- ordering ------------------------------------------------------------------------------
// Returns gates in evaluation order with the clock low (slaves hold, masters are open).
export function levelize(net) {
  const { A, B, kind, role, size } = net;
  const order = new Int32Array(size); let n = 0;
  const state = new Uint8Array(size);              // 0 new, 1 open, 2 done
  const isSlaveQ = new Uint8Array(size);
  // a latch's outputs are simple functions once its clock phase is known:
  // open master q = NOT s~, closed slave q~ = NOT q (its r~ is 1)
  const snOf = new Int32Array(size).fill(-1);
  for (const l of net.latches) { if (l.phase === 1) { isSlaveQ[l.q] = 1; snOf[l.qn] = l.q; } else snOf[l.q] = l.sn; }
  const stack = [];
  const deps = (x) => {
    if (kind[x] !== KIND.GATE || isSlaveQ[x]) return [];
    if (snOf[x] >= 0) return [snOf[x]];
    return A[x] === B[x] ? [A[x]] : [A[x], B[x]];
  };
  for (let s = 0; s < size; s++) {
    if (state[s]) continue;
    stack.push(s);
    while (stack.length) {
      const x = stack[stack.length - 1];
      if (state[x] === 2) { stack.pop(); continue; }
      if (state[x] === 0) {
        state[x] = 1;
        for (const d of deps(x)) {
          if (state[d] === 1) throw new Error('combinational loop at ' + net.nameOf(d));
          if (state[d] === 0) stack.push(d);
        }
      } else { state[x] = 2; order[n++] = x; stack.pop(); }
    }
  }
  return { order, isSlaveQ, snOf };
}

// --- a plain, slow, obviously correct evaluator --------------------------------------------
// One array element per net, one NAND at a time. Everything faster is checked against it.
export class FlatSim {
  constructor(net) {
    this.net = net; this.lv = levelize(net); this.v = new Uint8Array(net.size); this.v[1] = 1;
    this.slaves = net.latches.filter((l) => l.phase === 1);
  }
  setBus(bus, value) { for (let i = 0; i < bus.length; i++) this.v[bus[i]] = Math.floor(value / 2 ** i) & 1; }
  getBus(bus) { let r = 0; for (let i = 0; i < bus.length; i++) r += this.v[bus[i]] * 2 ** i; return r; }
  settle() {                                         // clock low
    const { A, B, kind } = this.net, { order, isSlaveQ, snOf } = this.lv, v = this.v;
    this.setBus(this.net.inputs.clk, 0);
    for (let i = 0; i < order.length; i++) {
      const x = order[i];
      if (kind[x] !== KIND.GATE || isSlaveQ[x]) continue;
      v[x] = snOf[x] >= 0 ? v[snOf[x]] ^ 1 : (v[A[x]] & v[B[x]]) ^ 1;
    }
  }
  clock() {                                          // rising edge: enabled slaves copy their masters
    const { A, B } = this.net, v = this.v, m = this.lv;
    const val = (x, d = 0) => {                      // re-evaluate the clock tree with clk = 1
      if (x === this.net.inputs.clk[0]) return 1;
      if (this.net.kind[x] !== KIND.GATE || m.isSlaveQ[x] || m.snOf[x] >= 0 || d > 12) return v[x];
      return (val(A[x], d + 1) & val(B[x], d + 1)) ^ 1;
    };
    const en = new Map();
    const next = this.slaves.map((l) => {
      if (!en.has(l.en)) en.set(l.en, val(l.en));
      return en.get(l.en) ? v[l.d] : v[l.q];
    });
    this.slaves.forEach((l, i) => { v[l.q] = next[i]; });
  }
}

// --- WebAssembly generation ----------------------------------------------------------------
const OP = {
  get: 0x20, set: 0x21, tee: 0x22, load: 0x28, load64: 0x29, load8: 0x2d, store: 0x36, store64: 0x37, store8: 0x3a,
  c32: 0x41, c64: 0x42, eqz: 0x45, eq: 0x46, ne: 0x47, ltu: 0x49, geu: 0x4f,
  add: 0x6a, sub: 0x6b, mul: 0x6c, and: 0x71, or: 0x72, xor: 0x73, shl: 0x74, shrs: 0x75, shru: 0x76,
  and64: 0x83, or64: 0x84, xor64: 0x85, shl64: 0x86, shrs64: 0x87, shru64: 0x88, mul64: 0x7e, wrap: 0xa7, ext: 0xad,
  block: 0x02, loop: 0x03, if: 0x04, else: 0x05, end: 0x0b, br: 0x0c, brif: 0x0d, ret: 0x0f, void: 0x40,
};
const uleb = (out, n) => { n >>>= 0; do { let b = n & 127; n >>>= 7; out.push(n ? b | 128 : b); } while (n); };
const sleb = (out, n) => { n |= 0; for (;;) { const b = n & 127; n >>= 7; if ((n === 0 && !(b & 64)) || (n === -1 && b & 64)) { out.push(b); return; } out.push(b | 128); } };
const sleb64 = (out, n) => { n = BigInt.asIntN(64, n); for (;;) { const b = Number(n & 127n); n >>= 7n; if ((n === 0n && !(b & 64)) || (n === -1n && b & 64)) { out.push(b); return; } out.push(b | 128); } };

class Fn {
  constructor(nParams) { this.code = []; this.types = []; this.nParams = nParams; }
  local(type) { this.types.push(type); return this.nParams + this.types.length - 1; }
  op(...b) { for (const x of b) this.code.push(x); return this; }
  get(l) { this.code.push(OP.get); uleb(this.code, l); return this; }
  set(l) { this.code.push(OP.set); uleb(this.code, l); return this; }
  tee(l) { this.code.push(OP.tee); uleb(this.code, l); return this; }
  i32(n) { this.code.push(OP.c32); sleb(this.code, n); return this; }
  i64(n) { this.code.push(OP.c64); sleb64(this.code, BigInt(n)); return this; }
  mem(op, offset, align) { this.code.push(op, align); uleb(this.code, offset); return this; }
  load(off) { return this.mem(OP.load, off, 2); }
  store(off) { return this.mem(OP.store, off, 2); }
  br(d) { this.code.push(OP.br); uleb(this.code, d); return this; }
  brif(d) { this.code.push(OP.brif); uleb(this.code, d); return this; }
  body() {
    const out = [];
    const runs = [];
    for (const t of this.types) if (runs.length && runs[runs.length - 1][1] === t) runs[runs.length - 1][0]++; else runs.push([1, t]);
    uleb(out, runs.length);
    for (const [n, t] of runs) { uleb(out, n); out.push(t); }
    for (const b of this.code) out.push(b);
    out.push(OP.end);
    return out;
  }
}
const I32 = 0x7f, I64 = 0x7e;

function assembleModule(fns) {
  const out = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0];
  const section = (id, body) => { out.push(id); uleb(out, body.length); for (const b of body) out.push(b); };
  const str = (o, s) => { uleb(o, s.length); for (const c of s) o.push(c.charCodeAt(0)); };
  let b = []; uleb(b, 1); b.push(0x60, 1, I32, 1, I32); section(1, b);                       // type (i32) -> i32
  b = []; uleb(b, 1); str(b, 'e'); str(b, 'mem'); b.push(2, 0); uleb(b, Math.ceil(MEM.END / 65536)); section(2, b);
  b = []; uleb(b, fns.length); fns.forEach(() => b.push(0)); section(3, b);
  b = []; uleb(b, fns.length); fns.forEach((f, i) => { str(b, f.name); b.push(0); uleb(b, i); }); section(7, b);
  b = []; uleb(b, fns.length);
  for (const f of fns) { const c = f.fn.body(); uleb(b, c.length); for (const x of c) b.push(x); }
  section(10, b);
  return new Uint8Array(out);
}

// Emits word-level code for a set of nets. `home` maps a net to {local, type, bit}.
class Packer {
  constructor(net, fn) { this.net = net; this.fn = fn; this.home = new Map(); this.cache = new Map(); this.words = 0; }
  place(net, local, type, bit) { this.home.set(net, { local, type, bit }); }
  flush() { this.cache.clear(); }

  broadcast(n, type) {
    const key = 'b' + type + ':' + n, f = this.fn;
    let l = this.cache.get(key);
    if (l !== undefined) { f.get(l); return; }
    const s = this.home.get(n);
    f.get(s.local);
    if (s.type === I64) { f.i64(63 - s.bit).op(OP.shl64).i64(63).op(OP.shrs64); if (type === I32) f.op(OP.wrap); }
    else { if (s.bit !== 31) f.i32(31 - s.bit).op(OP.shl); f.i32(31).op(OP.shrs); if (type === I64) f.op(0xac); }
    l = f.local(type); f.tee(l); this.cache.set(key, l);
  }
  // leaves on the stack a word whose bit k is the value of net list[i].n for each {k, n}
  operand(list, type) {
    const f = this.fn;
    const key = type + '|' + list.map((e) => e.k + ':' + e.n).join(',');
    const hit = this.cache.get(key);
    if (hit !== undefined) { f.get(hit); return; }
    const count = new Map();
    for (const e of list) count.set(e.n, (count.get(e.n) || 0) + 1);
    const parts = new Map();
    for (const e of list) {
      const s = this.home.get(e.n);
      if (!s && e.n > 1) throw new Error('no home for net ' + e.n + ' ' + this.net.nameOf(e.n));
      let pk, part;
      if (e.n <= 1) { if (e.n === 0) { pk = 'zero'; part = { zero: 1 }; } else { pk = 'one'; part = { one: 1 }; } }
      else if (count.get(e.n) > 2 || count.size === 1) { pk = 'b' + e.n; part = { bc: e.n }; }
      else { pk = s.local + '/' + (s.bit - e.k); part = { s, d: s.bit - e.k }; }
      if (!parts.has(pk)) { part.mask = 0n; parts.set(pk, part); }
      parts.get(pk).mask |= 1n << BigInt(e.k);
    }
    const ps = [...parts.values()].filter((p) => !p.zero);
    if (!ps.length) { type === I64 ? f.i64(0) : f.i32(0); return; }
    const masked = parts.size > 1;
    let cost = 0;
    ps.forEach((p, i) => {
      if (p.one) { type === I64 ? f.i64(BigInt.asIntN(64, p.mask)) : f.i32(Number(BigInt.asIntN(32, p.mask))); }
      else {
        if (p.bc !== undefined) this.broadcast(p.bc, type);
        else {
          f.get(p.s.local);
          if (p.s.type === type) { if (p.d) { cost++; type === I64 ? f.i64(Math.abs(p.d)).op(p.d > 0 ? OP.shru64 : OP.shl64) : f.i32(Math.abs(p.d)).op(p.d > 0 ? OP.shru : OP.shl); } }
          else if (type === I64) { cost++; if (p.d > 0) f.i32(p.d).op(OP.shru); f.op(OP.ext); if (p.d < 0) f.i64(-p.d).op(OP.shl64); }
          else { cost++; if (p.d > 0) f.i64(p.d).op(OP.shru64); f.op(OP.wrap); if (p.d < 0) f.i32(-p.d).op(OP.shl); }
        }
        if (masked) { cost += 2; type === I64 ? f.i64(BigInt.asIntN(64, p.mask)).op(OP.and64) : f.i32(Number(BigInt.asIntN(32, p.mask))).op(OP.and); }
      }
      if (i) f.op(type === I64 ? OP.or64 : OP.or);
    });
    this.words += cost;
    if (cost) { const l = f.local(type); f.tee(l); this.cache.set(key, l); }
  }
  // evaluate the NANDs in gates = [{k, a, b, out}] as one word
  nand(gates, type) {
    const f = this.fn;
    const la = gates.map((g) => ({ k: g.k, n: g.a })), lb = gates.map((g) => ({ k: g.k, n: g.b }));
    const same = gates.every((g) => g.a === g.b);
    this.operand(la, type);
    if (!same) { this.operand(lb, type); f.op(type === I64 ? OP.and64 : OP.and); }
    type === I64 ? f.i64(-1).op(OP.xor64) : f.i32(-1).op(OP.xor);
    const l = f.local(type);
    f.set(l);
    this.words += same ? 1 : 2;
    for (const g of gates) this.place(g.out, l, type, g.k);
    return l;
  }
}

// Order whole groups; split one only when its bits depend on each other.
function scheduleGroups(groupsOfGates, isReady, done) {
  const out = []; let pending = groupsOfGates.slice();
  while (pending.length) {
    const rest = []; let progress = false;
    for (const g of pending) {
      const ready = g.gates.filter((x) => isReady(x.a) && isReady(x.b));
      if (ready.length === g.gates.length) { out.push(g); g.gates.forEach((x) => done(x.out)); progress = true; }
      else rest.push(g);
    }
    if (!progress) {
      let best = null;
      for (const g of rest) { const r = g.gates.filter((x) => isReady(x.a) && isReady(x.b)); if (r.length && (!best || r.length > best.r.length)) best = { g, r }; }
      if (!best) throw new Error('schedule stuck on ' + rest[0].name);
      out.push({ ...best.g, gates: best.r }); best.r.forEach((x) => done(x.out));
      const left = new Set(best.r.map((x) => x.out));
      best.g.gates = best.g.gates.filter((x) => !left.has(x.out));
    }
    pending = rest;
  }
  return out;
}

export function compile(net) {
  const { A, B, kind, role, size, inputs, outputs, groups, grp, bit } = net;
  const lv = levelize(net);
  const modName = (n) => net.mods[net.mod[n]];

  // ---- logic classes: nets that are provably the same function of the state --------------
  const rep = new Int32Array(size), defA = new Int32Array(size).fill(-1), defB = new Int32Array(size).fill(-1);
  const inv = new Map(), seen = new Map();
  for (const x of lv.order) {
    if (kind[x] !== KIND.GATE || lv.isSlaveQ[x]) { rep[x] = x; continue; }
    let a, b;
    if (lv.snOf[x] >= 0) a = b = rep[lv.snOf[x]];
    else { a = rep[A[x]]; b = rep[B[x]]; }
    if (a > b) { const t = a; a = b; b = t; }
    if (a === b && inv.has(a)) { rep[x] = inv.get(a); continue; }
    const key = a * 4194304 + b, h = seen.get(key);
    if (h !== undefined) { rep[x] = h; continue; }
    seen.set(key, x); rep[x] = x; defA[x] = a; defB[x] = b;
    if (a === b) { inv.set(a, x); if (!inv.has(x)) inv.set(x, a); }
  }

  const roots = [...outputs.next_pc, ...outputs.rd_data, ...outputs.rd_we, ...outputs.daddr, ...outputs.wdata, ...outputs.wstrb, ...outputs.ren, ...outputs.trap];
  const need = new Uint8Array(size), todo = [];
  const want = (n) => { n = rep[n]; if (!need[n]) { need[n] = 1; todo.push(n); } return n; };
  roots.forEach(want);
  while (todo.length) { const x = todo.pop(); if (defA[x] >= 0) { want(defA[x]); want(defB[x]); } }

  // what has to wait for the data memory, and what belongs to the multiplier
  const late = new Uint8Array(size), inMul = new Uint8Array(size);
  const rset = new Set(inputs.rdata);
  for (const x of lv.order) {
    if (rset.has(x)) late[x] = 1;
    if (defA[x] < 0) continue;
    if (/^mul\b/.test(modName(x))) inMul[x] = 1;
    const a = defA[x], b = defB[x];
    if (late[a] || late[b]) late[x] = 1;
    if (!inMul[x] && (inMul[a] || inMul[b] || late[a] || late[b])) late[x] = 1;
  }
  const buckets = [[], [], []];
  groups.forEach((g) => {
    const part = [[], [], []];
    g.nets.forEach((n, i) => { if (need[n] && defA[n] >= 0) part[inMul[n] ? 1 : late[n] ? 2 : 0].push({ k: g.pos[i], a: defA[n], b: defB[n], out: n }); });
    part.forEach((p, i) => { if (p.length) buckets[i].push({ name: g.name, gates: p }); });
  });
  const ready = new Uint8Array(size);
  for (let i = 0; i < size; i++) if (kind[i] !== KIND.GATE || lv.isSlaveQ[i]) ready[i] = 1;
  const sched = buckets.map((b) => scheduleGroups(b, (n) => ready[n], (n) => { ready[n] = 1; }));
  const typeOf = (gates) => (gates.some((g) => g.k > 31) ? I64 : I32);
  let evaluated = 0; buckets.forEach((b) => b.forEach((g) => { evaluated += g.gates.length; }));

  const regNets = []; for (let r = 0; r < 32; r++) regNets.push(net.probes['x' + r] || null);
  const mulNet = [...net.groups.find((g) => g.name === 'mul' && net.mods[g.mod] === 'dec').nets][0];

  // ---- shared pieces ---------------------------------------------------------------------
  function prologue(f, p, c) {
    c.idata = f.local(I32); c.rdata = f.local(I32); c.pc = f.local(I32); c.cycle = f.local(I32); c.left = f.local(I32);
    c.addr = f.local(I32); c.strb = f.local(I32); c.wd = f.local(I32); c.rd = f.local(I32); c.t = f.local(I32); c.m = f.local(I32); c.cc = f.local(I64); c.ex = f.local(I32);
    inputs.idata.forEach((n, i) => p.place(n, c.idata, I32, i));
    inputs.rdata.forEach((n, i) => p.place(n, c.rdata, I32, i));
    net.probes.pc.forEach((n, i) => p.place(n, c.pc, I32, i + 2));   // home word is the byte address
    c.zero = f.local(I32); c.one = f.local(I32);
    p.place(inputs.reset[0], c.zero, I32, 0); p.place(inputs.clk[0], c.zero, I32, 0);
  }
  const loadRegs = (f, p, c) => {
    c.x = c.x || regNets.map((r) => (r ? f.local(I32) : -1));
    regNets.forEach((r, i) => { if (!r) return; f.i32(0).load(MEM.REGS + 4 * i).set(c.x[i]); r.forEach((n, b) => p.place(n, c.x[i], I32, b)); });
  };
  const word = (p, bus, mapNet = (n) => rep[n], shift = 0) => p.operand(bus.map((n, k) => ({ k: k + shift, n: mapNet(n) })), I32);

  // store wdata through the byte strobes and remember which cycle did it
  function memWrite(f, c) {
    f.get(c.strb).op(OP.if, OP.void);
    f.get(c.addr).i32(-4).op(OP.and).set(c.addr);
    f.get(c.strb).i32(15).op(OP.eq).op(OP.if, OP.void);
    f.get(c.addr).get(c.wd).store(MEM.RAM);
    f.get(c.cycle).op(OP.ext).i64(0x100000001n).op(OP.mul64).set(c.cc);
    f.get(c.addr).i32(2).op(OP.shl).get(c.cc).mem(OP.store64, MEM.STAMP, 3);
    f.get(c.addr).i32(2).op(OP.shl).get(c.cc).mem(OP.store64, MEM.STAMP + 8, 3);
    f.op(OP.else);
    for (let k = 0; k < 4; k++) {
      f.get(c.strb).i32(1 << k).op(OP.and).op(OP.if, OP.void);
      f.get(c.addr).get(c.wd); if (k) f.i32(8 * k).op(OP.shru); f.mem(OP.store8, MEM.RAM + k, 0);
      f.get(c.addr).i32(2).op(OP.shl).get(c.cycle).store(MEM.STAMP + 4 * k);
      f.op(OP.end);
    }
    f.op(OP.end);
    f.get(c.addr).i32(10).op(OP.shru).i32(1).mem(OP.store8, MEM.DIRTY, 0);
    f.op(OP.end);
  }

  // ---- run(n) and trace(n) ---------------------------------------------------------------
  function buildRun(trace) {
    const f = new Fn(1), p = new Packer(net, f), c = {};
    prologue(f, p, c);
    f.i32(0).load(MEM.PC).set(c.pc).i32(0).load(MEM.CYCLE).set(c.cycle).get(0).set(c.left);
    f.op(OP.block, OP.void).op(OP.loop, OP.void);
    f.get(c.left).op(OP.eqz).brif(1);
    f.get(c.pc).i32(RAM_BYTES - 4).op(OP.and).load(MEM.RAM).set(c.idata);
    loadRegs(f, p, c);
    for (const g of sched[0]) p.nand(g.gates, typeOf(g.gates));
    // the multiplier's inputs are gated to zero unless the instruction is a multiply
    const snapshot = new Map(p.cache);
    f.get(p.home.get(rep[mulNet]).local).i32(p.home.get(rep[mulNet]).bit).op(OP.shru).i32(1).op(OP.and).op(OP.if, OP.void);
    for (const g of sched[1]) p.nand(g.gates, typeOf(g.gates));
    f.op(OP.end);
    p.cache = snapshot;
    // address pins, then the memory answers
    word(p, outputs.daddr); f.set(c.addr);
    word(p, [...outputs.wstrb, ...outputs.ren, ...outputs.trap]); f.i32(63).op(OP.and).tee(c.strb);
    f.op(OP.if, OP.void);
    f.get(c.strb).i32(32).op(OP.and).op(OP.if, OP.void).i32(EXIT.TRAP).set(c.ex).br(3).op(OP.end);
    f.get(c.addr).i32(RAM_BYTES).op(OP.geu).op(OP.if, OP.void).i32(0).get(c.addr).store(MEM.FAULT).i32(EXIT.BUS).set(c.ex).br(3).op(OP.end);
    f.op(OP.end);
    f.get(c.addr).i32(RAM_BYTES - 4).op(OP.and).load(MEM.RAM).set(c.rdata);
    word(p, outputs.wdata); f.set(c.wd);
    for (const g of sched[2]) p.nand(g.gates, typeOf(g.gates));
    word(p, outputs.rd_data); f.set(c.m);
    if (trace) {
      const at = f.local(I32);
      f.get(0).get(c.left).op(OP.sub).i32(4).op(OP.shl).set(at);
      f.get(at).get(c.pc).store(MEM.TRACE);
      f.get(at).get(c.addr).store(MEM.TRACE + 4);
      f.get(at).get(c.strb).i32(15).op(OP.and).op(OP.if, I32).get(c.wd).op(OP.else).get(c.m).op(OP.end).store(MEM.TRACE + 8);
      f.get(at).get(c.strb).store(MEM.TRACE + 12);
    }
    // commit: register file, program counter, memory
    f.get(p.home.get(rep[outputs.rd_we[0]]).local).i32(p.home.get(rep[outputs.rd_we[0]]).bit).op(OP.shru).i32(1).op(OP.and);
    f.get(c.idata).i32(7).op(OP.shru).i32(31).op(OP.and).tee(c.rd).i32(0).op(OP.ne).op(OP.and).op(OP.if, OP.void);
    f.get(c.rd).i32(2).op(OP.shl).get(c.m).store(MEM.REGS);
    f.get(c.rd).i32(2).op(OP.shl).get(c.cycle).store(MEM.RSTAMP);
    f.op(OP.end);
    word(p, outputs.next_pc, undefined, 2); f.i32(-4).op(OP.and).set(c.pc);
    f.get(c.strb).i32(15).op(OP.and).set(c.strb);
    memWrite(f, c);
    f.get(c.cycle).i32(1).op(OP.add).set(c.cycle).get(c.left).i32(1).op(OP.sub).set(c.left);
    f.get(c.strb).op(OP.if, OP.void).get(c.addr).i32(WAIT_ADDR).op(OP.eq).op(OP.if, OP.void).i32(EXIT.WAIT).set(c.ex).br(3).op(OP.end).op(OP.end);
    f.br(0).op(OP.end).op(OP.end);
    f.i32(0).get(c.pc).store(MEM.PC).i32(0).get(c.cycle).store(MEM.CYCLE);
    f.get(c.ex);
    return { fn: f, words: p.words };
  }

  // ---- look(n): every gate, both phases, counting transitions ----------------------------
  function buildLook() {
    const f = new Fn(1), p = new Packer(net, f), c = {};
    prologue(f, p, c);
    c.vone = f.local(I32); f.i32(1).set(c.vone);
    // schedule: all gates, literally
    const rd = new Uint8Array(size);
    for (let i = 0; i < size; i++) if (kind[i] !== KIND.GATE || lv.isSlaveQ[i]) rd[i] = 1;
    const lateL = new Uint8Array(size);
    for (const x of lv.order) { if (rset.has(x)) lateL[x] = 1; if (kind[x] === KIND.GATE && !lv.isSlaveQ[x]) { const a = lv.snOf[x] >= 0 ? lv.snOf[x] : A[x], b = lv.snOf[x] >= 0 ? a : B[x]; if (lateL[a] || lateL[b]) lateL[x] = 1; } }
    const mk = (flag) => groups.map((g, gi) => ({ name: g.name, gi, gates: g.nets.map((n, i) => ({ k: g.pos[i], a: lv.snOf[n] >= 0 ? lv.snOf[n] : A[n], b: lv.snOf[n] >= 0 ? lv.snOf[n] : B[n], out: n })).filter((e) => kind[e.out] === KIND.GATE && !lv.isSlaveQ[e.out] && lateL[e.out] === flag) })).filter((g) => g.gates.length);
    const s0 = scheduleGroups(mk(0), (n) => rd[n], (n) => { rd[n] = 1; }), s1 = scheduleGroups(mk(1), (n) => rd[n], (n) => { rd[n] = 1; });
    // gates that see the clock without a latch in between
    const clocked = new Uint8Array(size); clocked[inputs.clk[0]] = 1;
    for (const x of lv.order) if (kind[x] === KIND.GATE && !lv.isSlaveQ[x] && role[x] !== ROLE.Q && role[x] !== ROLE.QN && (clocked[A[x]] || clocked[B[x]])) clocked[x] = 1;

    f.i32(0).load(MEM.PC).set(c.pc).i32(0).load(MEM.CYCLE).set(c.cycle).get(0).set(c.left);
    f.op(OP.block, OP.void).op(OP.loop, OP.void);
    f.get(c.left).op(OP.eqz).brif(1);
    f.get(c.pc).i32(RAM_BYTES - 4).op(OP.and).load(MEM.RAM).set(c.idata);
    loadRegs(f, p, c);
    for (const g of s0) p.nand(g.gates, typeOf(g.gates));
    const same = (n) => n;
    word(p, outputs.daddr, same); f.set(c.addr);
    word(p, [...outputs.wstrb, ...outputs.ren, ...outputs.trap], same); f.i32(63).op(OP.and).tee(c.strb);
    f.op(OP.if, OP.void);
    f.get(c.strb).i32(32).op(OP.and).op(OP.if, OP.void).i32(EXIT.TRAP).set(c.ex).br(3).op(OP.end);
    f.get(c.addr).i32(RAM_BYTES).op(OP.geu).op(OP.if, OP.void).i32(0).get(c.addr).store(MEM.FAULT).i32(EXIT.BUS).set(c.ex).br(3).op(OP.end);
    f.op(OP.end);
    f.get(c.addr).i32(RAM_BYTES - 4).op(OP.and).load(MEM.RAM).set(c.rdata);
    word(p, outputs.wdata, same); f.set(c.wd);
    for (const g of s1) p.nand(g.gates, typeOf(g.gates));
    word(p, outputs.rd_data, same); f.set(c.m);

    // record values and count transitions, one word per group
    const wide = groups.map((g) => g.pos.some((k) => k > 31));
    const x64 = f.local(I64), a64 = f.local(I64), b64 = f.local(I64);
    const count = (gi) => {                       // x64 holds the bits that changed
      const at = MEM.PLANE + gi * 32;
      f.i32(0).i32(0).mem(OP.load64, at, 3).tee(a64).get(x64).op(OP.xor64).mem(OP.store64, at, 3);
      f.get(a64).get(x64).op(OP.and64).set(x64);
      f.i32(0).i32(0).mem(OP.load64, at + 8, 3).tee(a64).get(x64).op(OP.xor64).mem(OP.store64, at + 8, 3);
      f.get(a64).get(x64).op(OP.and64).set(x64);
      f.i32(0).i32(0).mem(OP.load64, at + 16, 3).tee(a64).get(x64).op(OP.xor64).mem(OP.store64, at + 16, 3);
      f.get(a64).get(x64).op(OP.and64).set(x64);
      f.i32(0).i32(0).mem(OP.load64, at + 24, 3).get(x64).op(OP.or64).mem(OP.store64, at + 24, 3);
    };
    const gather = (gi, sel) => {                 // group word as i64 on the stack
      const g = groups[gi], t = wide[gi] ? I64 : I32;
      const list = g.nets.map((n, i) => ({ k: g.pos[i], n })).filter((e) => sel(e.n));
      p.operand(list, t); if (t === I32) f.op(OP.ext);
      let mask = 0n; for (const e of list) mask |= 1n << BigInt(e.k);
      f.i64(BigInt.asIntN(64, mask)).op(OP.and64);
      return mask;
    };
    groups.forEach((g, gi) => {
      if (!g.nets.length || gi === 0) return;
      const at = MEM.VAL + gi * 8;
      gather(gi, () => true); f.set(b64);
      f.i32(0).mem(OP.load64, at, 3).get(b64).op(OP.xor64).set(x64);
      f.i32(0).get(b64).mem(OP.store64, at, 3);
      count(gi);
    });
    // the rising edge: clk = 1, masters shut, the selected slaves open
    const keep = new Map(p.cache), keepHome = new Map(p.home);
    p.cache = new Map();
    p.place(inputs.clk[0], c.vone, I32, 0);
    const rd2 = new Uint8Array(size).fill(1); for (let i = 0; i < size; i++) if (clocked[i] && kind[i] === KIND.GATE) rd2[i] = 0;
    const hot = groups.map((g, gi) => ({ name: g.name, gi, gates: g.nets.map((n, i) => ({ k: g.pos[i], a: A[n], b: B[n], out: n })).filter((e) => clocked[e.out] && kind[e.out] === KIND.GATE) })).filter((g) => g.gates.length);
    for (const g of scheduleGroups(hot, (n) => rd2[n], (n) => { rd2[n] = 1; })) p.nand(g.gates, typeOf(g.gates));
    groups.forEach((g, gi) => {
      if (!g.nets.some((n) => clocked[n])) return;
      gather(gi, (n) => clocked[n]); f.set(b64);
      let mask = 0n; g.nets.forEach((n, i) => { if (clocked[n]) mask |= 1n << BigInt(g.pos[i]); });
      f.i32(0).mem(OP.load64, MEM.VAL + gi * 8, 3).i64(BigInt.asIntN(64, mask)).op(OP.and64).get(b64).op(OP.xor64).set(x64);
      count(gi);
    });
    p.home = keepHome; p.cache = keep;

    f.get(p.home.get(outputs.rd_we[0]).local).i32(p.home.get(outputs.rd_we[0]).bit).op(OP.shru).i32(1).op(OP.and);
    f.get(c.idata).i32(7).op(OP.shru).i32(31).op(OP.and).tee(c.rd).i32(0).op(OP.ne).op(OP.and).op(OP.if, OP.void);
    f.get(c.rd).i32(2).op(OP.shl).get(c.m).store(MEM.REGS);
    f.get(c.rd).i32(2).op(OP.shl).get(c.cycle).store(MEM.RSTAMP);
    f.op(OP.end);
    word(p, outputs.next_pc, same, 2); f.i32(-4).op(OP.and).set(c.pc);
    f.get(c.strb).i32(15).op(OP.and).set(c.strb);
    memWrite(f, c);
    f.get(c.cycle).i32(1).op(OP.add).set(c.cycle).get(c.left).i32(1).op(OP.sub).set(c.left);
    f.get(c.strb).op(OP.if, OP.void).get(c.addr).i32(WAIT_ADDR).op(OP.eq).op(OP.if, OP.void).i32(EXIT.WAIT).set(c.ex).br(3).op(OP.end).op(OP.end);
    f.br(0).op(OP.end).op(OP.end);
    f.i32(0).get(c.pc).store(MEM.PC).i32(0).get(c.cycle).store(MEM.CYCLE);
    f.get(c.ex);
    return { fn: f, words: p.words };
  }

  const run = buildRun(false), trace = buildRun(true), look = buildLook();
  const bytes = assembleModule([{ name: 'run', fn: run.fn }, { name: 'trace', fn: trace.fn }, { name: 'look', fn: look.fn }]);
  return { bytes, stats: { evaluated, wordOps: run.words, lookOps: look.words, bytes: bytes.length }, lv };
}

// The chip plus its memory: what sits on the circuit board.
export class Machine {
  constructor(net, compiled, module) {
    this.net = net;
    this.memory = new WebAssembly.Memory({ initial: Math.ceil(MEM.END / 65536) });
    this.fn = new WebAssembly.Instance(module, { e: { mem: this.memory } }).exports;
    const b = this.memory.buffer;
    this.ram = new Uint8Array(b, MEM.RAM, RAM_BYTES);
    this.ram32 = new Int32Array(b, MEM.RAM, RAM_BYTES / 4);
    this.stamp = new Uint32Array(b, MEM.STAMP, RAM_BYTES);
    this.regs = new Int32Array(b, MEM.REGS, 32);
    this.rstamp = new Uint32Array(b, MEM.RSTAMP, 32);
    this.ctl = new Uint32Array(b, MEM.PC, 3);
    this.dirty = new Uint8Array(b, MEM.DIRTY, RAM_BYTES / PAGE);
    this.val = new Uint32Array(b, MEM.VAL, net.groups.length * 2);
    this.plane = new Uint32Array(b, MEM.PLANE, net.groups.length * 8);
    this.tr = new Uint32Array(b, MEM.TRACE, MEM.TRACE_MAX * 4);
  }
  get pc() { return this.ctl[0]; } set pc(v) { this.ctl[0] = v; }
  get cycle() { return this.ctl[1]; } set cycle(v) { this.ctl[1] = v; }
  reset() { this.ram.fill(0); this.stamp.fill(0); this.regs.fill(0); this.rstamp.fill(0); this.ctl.fill(0); this.dirty.fill(1); this.val.fill(0); this.plane.fill(0); }
  load(words, at = 0) { this.ram32.set(words, at >> 2); }
  run(n) { return this.fn.run(n); }
  trace(n) { return this.fn.trace(Math.min(n, MEM.TRACE_MAX)); }
  look(n) { return this.fn.look(n); }
  netValue(n) { const g = this.net.grp[n], b = this.net.bit[n]; return (this.val[g * 2 + (b >> 5)] >>> (b & 31)) & 1; }
}
