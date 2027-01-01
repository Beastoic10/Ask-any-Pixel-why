// gates.js: the same causes, one level down. why.js says which instruction made a value; here
// one bit of that value is followed backwards through the NAND gates that decided it, to a bit
// of the register or the pin it came from, and from there through the next older instruction.
//
// A NAND gate is easy to question. If its output is 0, both inputs were 1, and both were
// needed. If its output is 1, an input was 0, and that input alone was enough. So from any
// wire there is always a way back along gates whose inputs forced their output.

import { FlatSim } from './sim.js';

const NANDS = 2;                                 // the kind of net that a gate drives

export class Gates {
  constructor(net) {
    this.net = net; this.flat = new FlatSim(net); const n = net.size;
    this.stop = new Uint8Array(n); for (const l of net.latches) if (l.phase === 1) this.stop[l.q] = 1;   // the outputs of registers
    this.prev = new Int32Array(n); this.mark = new Uint32Array(n); this.round = 0; this.goal = new Uint32Array(n); this.queue = new Int32Array(n);
    // what each latch output and pin is called, for people
    this.regOf = new Int16Array(n).fill(-1); for (let r = 1; r < 32; r++) net.probes['x' + r].forEach((q, b) => { this.regOf[q] = r * 32 + b; });
  }
  // The value of every net while the chip carries out the instruction that machine m runs next.
  at(m) {
    const f = this.flat, { inputs, outputs, probes } = this.net; for (let r = 1; r < 32; r++) f.setBus(probes['x' + r], m.regs[r] >>> 0);
    f.setBus(probes.pc, m.pc >>> 2); f.setBus(inputs.reset, 0); f.setBus(inputs.idata, m.ram32[m.pc >> 2] >>> 0); f.v[0] = 0; f.v[1] = 1; f.settle();
    // the memory outside always answers with the word at the address it is given
    f.setBus(inputs.rdata, m.ram32[(f.getBus(outputs.daddr) & 0x1fffc) >> 2] >>> 0); f.settle(); return f.v.slice();
  }
  // The shortest way back from a net to any net in goal, along inputs that forced each output.
  // With v = null it ignores values and follows the wiring only. Returns nets, oldest first.
  back(v, from, goal) {
    const { A, B, kind } = this.net, { prev, mark, queue, stop } = this, t = ++this.round; let h = 0, e = 0; for (const g of goal) this.goal[g] = t; queue[e++] = from; mark[from] = t; prev[from] = -1;
    const go = (x, n) => { if (x > 1 && mark[x] !== t) { mark[x] = t; prev[x] = n; queue[e++] = x; } };
    while (h < e) { const n = queue[h++]; if (this.goal[n] === t) { const out = []; for (let x = n; x >= 0; x = prev[x]) out.push(x); return out; } if (kind[n] !== NANDS || (stop[n] && n !== from)) continue; const a = A[n], b = B[n]; if (!v || v[n] === 0) { go(a, n); go(b, n); } else { if (!v[a]) go(a, n); if (!v[b]) go(b, n); } }
    return null;
  }
  // Every gate that had a hand in forcing a net to its value, back to registers and pins.
  reasons(v, from) {
    const { A, B, kind } = this.net, { mark, queue, stop } = this, t = ++this.round; let h = 0, e = 0; queue[e++] = from; mark[from] = t; const go = (x) => { if (x > 1 && mark[x] !== t) { mark[x] = t; queue[e++] = x; } };
    while (h < e) { const n = queue[h++]; if (kind[n] !== NANDS || stop[n]) continue; const a = A[n], b = B[n]; if (v[n] === 0) { go(a); go(b); } else if (!v[a]) go(a); else go(b); } return Array.from(queue.subarray(0, e));
  }

  // ---- a whole chain, bit by bit ------------------------------------------------------------
  // entries: from Why.thread(), newest first. Gives each one its legs: runs of nets from a
  // register or pin to a register or pin, each net feeding the gate that drives the next.
  thread(entries, why, { addr = 0, was = 0 } = {}) {
    const { inputs, outputs, probes } = this.net, h = why.h, byFrame = new Map(), state = new Map(); entries.forEach((x) => { const f = h.frameOf(x.c); if (!byFrame.has(f)) byFrame.set(f, new Set()); byFrame.get(f).add(x.c); });
    const m = h.probe; for (const [f, set] of byFrame) { h.seek(m, f); for (const c of [...set].sort((a, b) => a - b)) { if (c > m.cycle) m.run(c - m.cycle); state.set(c, this.at(m)); } }
    const legs = []; let want = null, loose = 0;            // want: the bit the newer instruction needs, as {bus, bit}
    const find = (v, targets, goal) => { for (const t of targets) { const p = this.back(v, t, goal); if (p) return p; } loose++; for (const t of targets) { const p = this.back(null, t, goal); if (p) return p; } return null; };
    const bits = (bus) => bus.map((_, b) => b);
    entries.forEach((x, i) => {
      const e = why.ev(x.c), v = state.get(x.c), ins = e.i, rd = h.rdOf[e.k], out = []; legs.push(out); let next = null;
      const reach = (bus, order, goal, name) => { const p = find(v, order.map((b) => bus[b]), goal); if (!p) return null; out.push({ nets: p, to: name }); return p; };
      const store = e.strobe !== 0, regs = x.by === 'reg' ? probes['x' + x.r] : null, source = regs || (ins.kind === 'load' ? inputs.rdata : inputs.idata);
      if (want?.bus === 'pc') {                             // a branch or call that led to the newer one
        const to = why.ev(entries[i - 1].c).pc >>> 2, fall = (e.pc + 4) >>> 2, diff = bits(probes.pc).filter((b) => (to ^ fall) >>> b & 1), order = diff.length ? diff : [0], p = reach(outputs.next_pc, order, source, 'next pc');
        if (p) { const b = outputs.next_pc.indexOf(p[p.length - 1]), q = probes.pc[b], w = this.back(null, q, [p[p.length - 1]]); if (w) out.push({ nets: w, to: 'pc' }); const n = legs[i - 1], a = this.back(null, outputs.iaddr[b], [q]); if (a) n.unshift({ nets: a, to: 'iaddr' }); next = p[0]; }
      } else if (store) {
        const address = regs && x.r === ins.a && x.r !== ins.b; let order;
        if (address) order = bits(outputs.daddr).filter((b) => (e.addr >>> b) & 1).concat(bits(outputs.daddr)); else if (want) order = [want.bit, ...bits(outputs.wdata).filter((b) => b !== want.bit && (b >> 3) === (want.bit >> 3))]; else { const lane = (addr & 3) * 8, d = ((e.val >>> (8 * (addr - e.addr))) ^ was) & 255; order = [...Array(8).keys()].sort((a, b) => (d >> b & 1) - (d >> a & 1)).map((b) => lane + b); }
        const p = reach(address ? outputs.daddr : outputs.wdata, order, source, address ? 'address' : 'data'); next = p && p[0];
      } else {
        const bit = want ? want.bit : 0, q = rd ? probes['x' + rd][bit] : 0;
        if (ins.kind === 'load' && regs) { const p = reach(outputs.daddr, bits(outputs.daddr).filter((b) => (e.addr >>> b) & 1), regs, 'address'); next = p && p[0]; reach(outputs.rd_data, [bit], inputs.rdata, 'result'); } else { const p = reach(outputs.rd_data, [bit], source, 'result'); next = p && p[0]; }
        if (q) { const w = this.back(null, q, [outputs.rd_data[bit]]); if (w) out.push({ nets: w, to: 'x' + rd }); }
      }
      // what the next older instruction has to explain
      if (x.by === 'reg') want = { bus: 'reg', bit: next ? Math.max(0, regs.indexOf(next)) : 0 }; else if (x.by === 'mem') want = { bus: 'ram', bit: next ? Math.max(0, inputs.rdata.indexOf(next)) : 0 }; else want = { bus: 'pc', bit: 0 };
    });
    return { legs, loose };
  }

  // ---- one clock cycle in slow motion ---------------------------------------------------------
  // Starts from the settled chip at cycle c - 1 and lets every gate switch in its own time: 16
  // ticks for a gate, up to 2 more for a long wire, and 192 for the memory outside. The clock
  // rises at 0 and falls once all is quiet. before and after: machines at cycles c - 1 and c.
  wave(before, after, length = null) {
    const { A, B, kind, inputs, outputs, size } = this.net, start = this.at(before), want = this.at(after), v = start.slice(), ram = after.ram32, fan = (this.fan = this.fan || this.net.fanout()), N = 256;
    const time = [], nets = [], plan = v.slice(), slots = Array.from({ length: N }, () => []), seen = new Uint32Array(size); let t = 0, left = 0, round = 0; const delay = this.delay || (this.delay = Uint8Array.from({ length: size }, (_, n) => 16 + (length ? Math.min(2, Math.round(length[n] / 250)) : 0)));
    const put = (n, x, d) => { if (plan[n] === x) return; plan[n] = x; slots[(t + d) % N].push(n * 2 + x); left++; }, bus = (b) => { let r = 0; for (let i = 0; i < b.length; i++) if (v[b[i]]) r |= 1 << i; return r >>> 0; };
    const isI = new Uint8Array(size), isD = new Uint8Array(size); for (const n of outputs.iaddr) isI[n] = 1; for (const n of outputs.daddr) isD[n] = 1; const polls = [[], []], fetch = (p, t1) => { const q = polls[p]; if (q[q.length - 1] !== t1) { q.push(t1); left++; } };
    const clk = inputs.clk[0]; let high = 0, edges = [];
    const settle = () => {
      while (left > 0) {
        const now = slots[t % N], touched = []; round++;
        if (polls[0][0] === t) { polls[0].shift(); left--; const w = ram[(bus(outputs.iaddr) * 4 & 0x1fffc) >> 2]; inputs.idata.forEach((n, b) => { const x = (w >>> b) & 1; if (v[n] !== x) { plan[n] = x; now.push(n * 2 + x); left++; } }); }
        if (polls[1][0] === t) { polls[1].shift(); left--; const w = ram[(bus(outputs.daddr) & 0x1fffc) >> 2]; inputs.rdata.forEach((n, b) => { const x = (w >>> b) & 1; if (v[n] !== x) { plan[n] = x; now.push(n * 2 + x); left++; } }); }
        for (const k of now) { left--; const n = k >> 1, x = k & 1; if (v[n] === x) continue; v[n] = x; time.push(t); nets.push(k); if (isI[n]) fetch(0, t + 192); if (isD[n]) fetch(1, t + 192); for (let j = fan.start[n]; j < fan.start[n + 1]; j++) { const g = fan.sink[j] >> 1; if (seen[g] !== round) { seen[g] = round; touched.push(g); } } }
        now.length = 0; for (const g of touched) put(g, (v[A[g]] & v[B[g]]) ^ 1, delay[g]); t++; if (t > 60000) throw new Error('the chip does not settle');
      }
    };
    put(clk, 1, 1); settle(); high = t; t += 16; put(clk, 0, 1); settle(); edges = [1, high + 17]; let wrong = 0; for (let n = 2; n < size; n++) if (kind[n] === NANDS && v[n] !== want[n]) wrong++;
    return { time: Uint16Array.from(time), nets: Uint32Array.from(nets), start, end: t, edges, wrong };
  }
}

// ---- where a path runs on the chip --------------------------------------------------------------
// The way a signal takes along the wires of one net, from the gate that drives it to one of the
// gates it feeds. Points are [x, y, layer] in tracks, layer 0 to 3 for metal 2 to 5.
function along(L, n, P, Q) {
  const { seg, first } = L, a = first[n], k = first[n + 1] - a, on = (i, [x, y]) => x >= seg.x0[i] && x <= seg.x1[i] && y >= seg.y0[i] && y <= seg.y1[i]; if (!k) return [P, Q];
  const dist = new Float64Array(k).fill(Infinity), from = new Int32Array(k).fill(-1), at = new Array(k), done = new Uint8Array(k); for (let i = 0; i < k; i++) if (on(a + i, P)) { dist[i] = seg.layer[a + i]; at[i] = P; }
  const meet = (i, j) => { const d = Math.abs(seg.layer[i] - seg.layer[j]); if (d > 1) return null; const x0 = Math.max(seg.x0[i], seg.x0[j]), x1 = Math.min(seg.x1[i], seg.x1[j]), y0 = Math.max(seg.y0[i], seg.y0[j]), y1 = Math.min(seg.y1[i], seg.y1[j]); return x0 <= x1 && y0 <= y1 ? [x0, y0] : null; };
  for (;;) {
    let i = -1; for (let j = 0; j < k; j++) if (!done[j] && dist[j] < Infinity && (i < 0 || dist[j] < dist[i])) i = j; if (i < 0) return [P, Q]; done[i] = 1;
    if (on(a + i, Q)) { const pts = [Q]; for (let j = i; j >= 0; j = from[j]) pts.push([...at[j].slice(0, 2), seg.layer[a + j]]); pts.reverse(); pts[pts.length - 1] = [Q[0], Q[1], seg.layer[a + i]]; return pts; }
    for (let j = 0; j < k; j++) { if (done[j]) continue; const p = meet(a + i, a + j); if (!p) continue; const d = dist[i] + Math.abs(p[0] - at[i][0]) + Math.abs(p[1] - at[i][1]) + 1; if (d < dist[j]) { dist[j] = d; from[j] = i; at[j] = p; } }
  }
}
export function pads(L) { const m = new Map(); L.io.forEach((p, i) => { const [x, y, side] = L.slots[L.padSlot[i]], e = L.PAD + 4, q = [[x, e], [x, L.H - 1 - e], [e, y], [L.W - 1 - e, y]][side]; if (!m.has(p.net)) m.set(p.net, { name: p.name, dir: p.dir, x, y, side, q }); }); return m; }
// A leg as one line across the chip. names a pad or a gate at each end.
export function trace(L, nets, padOf = pads(L)) {
  const { A } = L.net, pts = [], pin = (n, w) => L.pin(n, w).map((c) => c - 0.5), add = (p) => { const q = pts[pts.length - 1]; if (!q || q[0] !== p[0] || q[1] !== p[1]) pts.push([p[0], p[1], p[2] ?? 0]); };
  nets.forEach((n, i) => {
    const isPad = L.net.kind[n] !== NANDS, next = nets[i + 1], pad = padOf.get(n); let P; if (isPad) { if (!pad) return; add([pad.x, pad.y, 3]); P = pad.q; } else P = pin(n, 'Y');
    if (next !== undefined) for (const p of along(L, n, P, pin(next, A[next] === n ? 'A' : 'B'))) add(p); else { add(P); if (pad && pad.dir === 'out') { for (const p of along(L, n, P, pad.q)) add(p); add([pad.x, pad.y, 3]); } }
  });
  return pts;
}
