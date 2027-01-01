// hdl.js: a hardware description layer with exactly one primitive, the 2-input NAND gate.
//
// A "bus" is an array of net numbers, least significant bit first. Every operator below
// bottoms out in nand(), so whatever is built with this file is a list of NAND gates and
// wires. Latches are not primitives either: they are four NANDs with feedback.
//
// Net numbering: 0 is constant 0, 1 is constant 1, then primary inputs, then gate outputs.
// The same code runs in Node (to lay the chip out) and in the page (to simulate it), and it
// is deterministic, so net 12345 is the same wire everywhere.

export const KIND = { CONST: 0, INPUT: 1, GATE: 2 };
// roles of gates that belong to a storage cell
export const ROLE = { NONE: 0, SN: 1, RN: 2, Q: 3, QN: 4 };

export class Netlist {
  constructor() {
    this.A = [-1, -1];
    this.B = [-1, -1];
    this.kind = [KIND.CONST, KIND.CONST];
    this.mod = [0, 0];
    this.grp = [-1, -1];      // group a net belongs to
    this.bit = [0, 1];        // bit position inside that group
    this.role = [0, 0];
    this.mods = ['const'];
    this.modIndex = new Map([['const', 0]]);
    this.groups = [];         // {name, mod, nets:[...], pos:[...]}
    this.hash = new Map();
    this.invOf = new Map([[0, 1], [1, 0]]);
    this.inputs = {};
    this.outputs = {};
    this.probes = {};
    this.latches = [];        // {d, en, sn, rn, q, qn, phase}
    this.stack = ['top'];
    this.mod0 = this._mod('top');
    this.groups.push({ name: 'const', mod: 0, nets: [0, 1], pos: [0, 1] });
    this.grp[0] = this.grp[1] = 0;
  }

  get size() { return this.A.length; }

  _mod(path) {
    let m = this.modIndex.get(path);
    if (m === undefined) { m = this.mods.length; this.mods.push(path); this.modIndex.set(path, m); }
    return m;
  }
  scope(name, fn) {
    this.stack.push(name);
    const prev = this.mod0;
    this.mod0 = this._mod(this.stack.slice(1).join('.'));
    try { return fn(); } finally { this.stack.pop(); this.mod0 = prev; }
  }

  _net(kind, a, b, group, pos) {
    const id = this.A.length;
    this.A.push(a); this.B.push(b); this.kind.push(kind); this.mod.push(this.mod0);
    this.role.push(0);
    if (!group) { group = this._group(''); }
    if (group.id === undefined) { group.id = this.groups.length; this.groups.push(group); }
    this.grp.push(group.id); this.bit.push(pos);
    group.nets.push(id); group.pos.push(pos);
    return id;
  }
  _group(name) { return { name, mod: this.mod0, nets: [], pos: [] }; }

  input(name, width) {
    const bus = [];
    let g = this._group(name);
    for (let i = 0; i < width; i++) bus.push(this._net(KIND.INPUT, -1, -1, g, i));
    this.inputs[name] = bus;
    return bus;
  }
  output(name, bus) { this.outputs[name] = bus.slice(); return bus; }

  probe(name, bus) { this.probes[name] = bus.slice(); return bus; }

  // --- the one and only gate -------------------------------------------------------------
  _nand1(a, b, group, pos, keep) {
    if (!keep) {
      if (a === 0 || b === 0) return 1;
      if (a === 1 && b === 1) return 0;
      if (a === 1) a = b;
      if (b === 1) b = a;
      if (a > b) { const t = a; a = b; b = t; }
      if (a === b && this.invOf.has(a)) return this.invOf.get(a);
      if (a !== b && this.invOf.get(a) === b) return 1;          // x NAND (not x)
      const key = a * 4194304 + b;
      const hit = this.hash.get(key);
      if (hit !== undefined) return hit;
      const id = this._net(KIND.GATE, a, b, group, pos);
      this.hash.set(key, id);
      if (a === b) { this.invOf.set(a, id); if (!this.invOf.has(id)) this.invOf.set(id, a); }
      return id;
    }
    return this._net(KIND.GATE, a, b, group, pos);
  }

  // vector NAND; a 1-wide operand is broadcast
  nand(a, b, name = '', keep = false) {
    const w = Math.max(a.length, b.length);
    if ((a.length !== w && a.length !== 1) || (b.length !== w && b.length !== 1))
      throw new Error(`width mismatch ${a.length} vs ${b.length} in ${name}`);
    const out = new Array(w);
    for (let base = 0; base < w; base += 64) {
      const g = this._group(name);
      for (let i = base; i < Math.min(w, base + 64); i++) {
        out[i] = this._nand1(a.length === 1 ? a[0] : a[i], b.length === 1 ? b[0] : b[i], g, i - base, keep);
      }
    }
    return out;
  }

  // --- everything else is made of it -----------------------------------------------------
  not(a, name = 'n') { return this.nand(a, a, name); }
  and(a, b, name = 'and') { return this.not(this.nand(a, b, name + '~'), name); }
  or(a, b, name = 'or') { return this.nand(this.not(a, name + '.a~'), this.not(b, name + '.b~'), name); }
  xor(a, b, name = 'xor') {
    const m = this.nand(a, b, name + '.m');
    return this.nand(this.nand(a, m, name + '.p'), this.nand(b, m, name + '.q'), name);
  }
  // s ? b : a
  mux(s, a, b, name = 'mux') {
    return this.nand(this.nand(a, this.not(s, name + '.s~'), name + '.p'), this.nand(b, s, name + '.q'), name);
  }
  // mux with explicitly buffered select lines
  mux2(sn, s, a, b, name = 'mux') {
    return this.nand(this.nand(a, sn, name + '.p'), this.nand(b, s, name + '.q'), name);
  }
  // a buffer is two inverters that the optimiser is told to leave alone
  buf(a, name = 'buf') { return this.nand1keep(this.nand1keep(a, name + '~'), name); }
  nand1keep(a, name) { return this.nand(a, a, name, true); }

  // nine NANDs: sum and carry of three bits
  fullAdder(a, b, c, name = 'fa') {
    const m1 = this.nand(a, b, name + '.m1');
    const x = this.nand(this.nand(a, m1, name + '.p1'), this.nand(b, m1, name + '.q1'), name + '.x');
    const m2 = this.nand(x, c, name + '.m2');
    const sum = this.nand(this.nand(x, m2, name + '.p2'), this.nand(c, m2, name + '.q2'), name + '.sum');
    const carry = this.nand(m1, m2, name + '.carry');
    return { sum, carry };
  }

  andAll(v, name = 'all') {
    while (v.length > 1) {
      const h = v.length >> 1;
      const t = this.and(v.slice(0, h), v.slice(h, 2 * h), name + v.length);
      v = v.length & 1 ? [...t, v[v.length - 1]] : t;
    }
    return v;
  }
  orAll(v, name = 'any') {
    while (v.length > 1) {
      const h = v.length >> 1;
      const t = this.or(v.slice(0, h), v.slice(h, 2 * h), name + v.length);
      v = v.length & 1 ? [...t, v[v.length - 1]] : t;
    }
    return v;
  }
  // AND of literals: pattern is a string over 0,1,- written most significant bit first
  match(bus, pattern, name = 'match') {
    const lits = [];
    for (let i = 0; i < pattern.length; i++) {
      const c = pattern[pattern.length - 1 - i];
      if (c === '-') continue;
      lits.push(c === '1' ? bus[i] : this.not([bus[i]], name + '~')[0]);
    }
    // pair neighbours first so that decoders share terms
    while (lits.length > 1) {
      const next = [];
      for (let i = 0; i + 1 < lits.length; i += 2) next.push(this.and([lits[i]], [lits[i + 1]], name)[0]);
      if (lits.length & 1) next.push(lits[lits.length - 1]);
      lits.length = 0; lits.push(...next);
    }
    return [lits[0]];
  }

  // Parallel-prefix adder. style 'ks' = Kogge-Stone, 'bk' = Brent-Kung.
  adder(a, b, cin, { style = 'ks', name = 'add' } = {}) {
    const w = a.length;
    const gn0 = this.nand(a, b, name + '.g~');
    const p0 = this.nand(this.nand(a, gn0, name + '.pa'), this.nand(b, gn0, name + '.pb'), name + '.p');
    const g0 = this.not(gn0, name + '.g');
    let G = g0.slice(), Gn = gn0.slice(), P = p0.slice();
    if (cin && cin[0] !== 0) {
      const t = this.nand([p0[0]], cin, name + '.c0t');
      G[0] = this.nand([gn0[0]], t, name + '.c0')[0];
      Gn[0] = this.not([G[0]], name + '.c0~')[0];
    }
    // combine positions idx[] with idx[]-d; bits keep their own position in the word
    const level = (idx, d, tag) => {
      const at = (v, off) => { const r = new Array(w).fill(1); for (const i of idx) r[i] = v[i - off]; return r; };
      const sel = (r, v) => { for (const i of idx) v[i] = r[i]; };
      const t = this._sparse(idx, at(P, 0), at(G, d), name + tag + '.t');
      const g = this._sparse(idx, at(Gn, 0), t, name + tag + '.G');
      const gn = this._sparse(idx, g, g, name + tag + '.G~');
      const pn = this._sparse(idx, at(P, 0), at(P, d), name + tag + '.P~');
      const p = this._sparse(idx, pn, pn, name + tag + '.P');
      sel(g, G); sel(gn, Gn); sel(p, P);
    };
    if (style === 'ks') {
      for (let d = 1; d < w; d <<= 1) {
        const idx = []; for (let i = d; i < w; i++) idx.push(i);
        level(idx, d, '.k' + d);
      }
    } else {
      let d = 1;
      for (; d < w; d <<= 1) {
        const idx = []; for (let i = 2 * d - 1; i < w; i += 2 * d) idx.push(i);
        if (idx.length) level(idx, d, '.u' + d);
      }
      for (d >>= 1; d >= 1; d >>= 1) {
        const idx = []; for (let i = 3 * d - 1; i < w; i += 2 * d) idx.push(i);
        if (idx.length) level(idx, d, '.d' + d);
      }
    }
    const carryIn = [cin ? cin[0] : 0, ...G.slice(0, w - 1)];
    const sum = this.xor(p0, carryIn, name + '.sum');
    return { sum, cout: [G[w - 1]], p: p0, g: g0, gn: gn0 };
  }
  _sparse(idx, a, b, name) {
    const out = new Array(a.length).fill(1);
    const g = this._group(name);
    for (const i of idx) out[i] = this._nand1(a[i], b[i], g, i, false);
    return out;
  }
  // x + 1 for a whole bus: prefix AND chain plus half adders
  increment(a, name = 'inc') {
    const w = a.length;
    const P = a.slice();
    const lvl = (idx, d, tag) => {
      const x = new Array(w).fill(1), y = new Array(w).fill(1);
      for (const i of idx) { x[i] = P[i]; y[i] = P[i - d]; }
      const n = this._sparse(idx, x, y, name + tag + '~');
      const r = this._sparse(idx, n, n, name + tag);
      for (const i of idx) P[i] = r[i];
    };
    let d = 1;
    for (; d < w; d <<= 1) { const idx = []; for (let i = 2 * d - 1; i < w; i += 2 * d) idx.push(i); if (idx.length) lvl(idx, d, '.u' + d); }
    for (d >>= 1; d >= 1; d >>= 1) { const idx = []; for (let i = 3 * d - 1; i < w; i += 2 * d) idx.push(i); if (idx.length) lvl(idx, d, '.d' + d); }
    return this.xor(a, [1, ...P.slice(0, w - 1)], name + '.sum');
  }

  // --- storage ---------------------------------------------------------------------------
  // Transparent latch, four NANDs per bit. phase 0: open while clk is low (a master),
  // phase 1: open while clk is high (a slave, its q is architectural state).
  // d may be null and connected later with connect().
  latch(d, en, width, phase, name = 'q', enIsBus = false) {
    const sn = this._raw(width, name + '.s~'), rn = this._raw(width, name + '.r~');
    const q = this._raw(width, name), qn = this._raw(width, name + '~');
    const cells = [];
    for (let i = 0; i < width; i++) {
      const e = enIsBus ? en[i] : en[0];
      this.B[sn[i]] = e;
      this.A[rn[i]] = sn[i]; this.B[rn[i]] = e;
      this.A[q[i]] = sn[i]; this.B[q[i]] = qn[i];
      this.A[qn[i]] = rn[i]; this.B[qn[i]] = q[i];
      this.role[sn[i]] = ROLE.SN; this.role[rn[i]] = ROLE.RN; this.role[q[i]] = ROLE.Q; this.role[qn[i]] = ROLE.QN;
      const cell = { d: -1, en: e, sn: sn[i], rn: rn[i], q: q[i], qn: qn[i], phase };
      cells.push(cell); this.latches.push(cell);
      this.invOf.set(q[i], qn[i]); this.invOf.set(qn[i], q[i]);
    }
    const l = { q, qn, cells };
    if (d) this.connect(l, d);
    return l;
  }
  _raw(width, name) {
    const g = this._group(name), out = [];
    for (let i = 0; i < width; i++) out.push(this._net(KIND.GATE, 0, 0, g, i));
    return out;
  }
  connect(l, d) {
    for (let i = 0; i < l.cells.length; i++) { l.cells[i].d = d[i]; this.A[l.cells[i].sn] = d[i]; }
  }

  // Split the load of any net that drives more than `max` gate inputs.
  bufferize(max, skip = () => false) {
    const n0 = this.size;
    const loads = this.fanout();
    for (let n = 2; n < n0; n++) {
      const total = loads.start[n + 1] - loads.start[n];
      if (total <= max || skip(n)) continue;
      const sinks = loads.sink.slice(loads.start[n], loads.start[n + 1]); // gate id * 2 + pin
      this.mod0 = this.mod[n];
      const chunks = Math.ceil(sinks.length / max);
      const label = this.nameOf(n).replace(/^.*\./, '');
      const root = this.nand1keep([n], 'drv.' + label + '~');
      const g = this._group('drv.' + label);
      const per = Math.ceil(sinks.length / chunks);
      for (let c = 0; c < chunks; c++) {
        const leaf = this._nand1(root[0], root[0], g, c % 64, true);
        for (let k = c * per; k < Math.min(sinks.length, (c + 1) * per); k++) {
          const gate = sinks[k] >> 1;
          if (sinks[k] & 1) this.B[gate] = leaf; else this.A[gate] = leaf;
        }
      }
    }
    this.mod0 = 0;
  }

  // compressed fan-out table: sink = gate*2 + (0 for input A, 1 for input B)
  fanout() {
    const n = this.size, start = new Int32Array(n + 1);
    for (let i = 2; i < n; i++) if (this.kind[i] === KIND.GATE) { start[this.A[i] + 1]++; start[this.B[i] + 1]++; }
    for (let i = 0; i < n; i++) start[i + 1] += start[i];
    const fill = start.slice(0, n), sink = new Int32Array(start[n]);
    for (let i = 2; i < n; i++) if (this.kind[i] === KIND.GATE) { sink[fill[this.A[i]]++] = i * 2; sink[fill[this.B[i]]++] = i * 2 + 1; }
    return { start, sink };
  }

  // Remove gates nothing depends on and renumber. Returns a fresh, frozen netlist object.
  finish() {
    const n = this.size, live = new Uint8Array(n);
    const todo = [];
    const mark = (x) => { if (x >= 0 && !live[x]) { live[x] = 1; todo.push(x); } };
    live[0] = live[1] = 1;
    for (const b of Object.values(this.inputs)) b.forEach((x) => { live[x] = 1; });
    for (const b of Object.values(this.outputs)) b.forEach(mark);
    while (todo.length) { const x = todo.pop(); if (this.kind[x] === KIND.GATE) { mark(this.A[x]); mark(this.B[x]); } }
    const map = new Int32Array(n).fill(-1);
    let k = 0;
    for (let i = 0; i < n; i++) if (live[i]) map[i] = k++;
    const pick = (arr, f = (v) => v) => { const r = new Int32Array(k); for (let i = 0; i < n; i++) if (live[i]) r[map[i]] = f(arr[i]); return r; };
    const net = {
      size: k,
      A: pick(this.A, (v) => (v < 0 ? -1 : map[v])), B: pick(this.B, (v) => (v < 0 ? -1 : map[v])),
      kind: Uint8Array.from(pick(this.kind)), role: Uint8Array.from(pick(this.role)),
      mod: pick(this.mod), grp: pick(this.grp), bit: pick(this.bit), mods: this.mods,
      inputs: {}, outputs: {}, probes: {}, latches: [], groups: [],
    };
    for (const [nm, b] of Object.entries(this.inputs)) net.inputs[nm] = b.map((x) => map[x]);
    for (const [nm, b] of Object.entries(this.outputs)) net.outputs[nm] = b.map((x) => map[x]);
    for (const [nm, b] of Object.entries(this.probes)) net.probes[nm] = b.map((x) => map[x]);
    for (const l of this.latches) if (live[l.q]) net.latches.push({ d: map[l.d], en: map[l.en], sn: map[l.sn], rn: map[l.rn], q: map[l.q], qn: map[l.qn], phase: l.phase });
    net.groups = this.groups.map((g) => {
      const nets = [], pos = [];
      g.nets.forEach((x, i) => { if (live[x]) { nets.push(map[x]); pos.push(g.pos[i]); } });
      return { name: g.name, mod: g.mod, nets, pos };
    });
    net.nameOf = nameOf; net.fanout = this.fanout;
    net.gateCount = 0;
    for (let i = 0; i < k; i++) if (net.kind[i] === KIND.GATE) net.gateCount++;
    return net;
  }
}

function nameOf(n) {
  const g = this.groups[this.grp[n]];
  const m = this.mods[g.mod];
  const wide = g.nets.length > 1 || this.bit[n] > 0;
  return (m === 'top' || m === 'const' ? '' : m + '.') + (g.name || 'n' + n) + (wide ? `[${this.bit[n]}]` : '');
}
Netlist.prototype.nameOf = nameOf;
