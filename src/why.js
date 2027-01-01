// why.js: answers "why". Given any pixel, variable or register at any recorded moment, it
// finds the instruction that wrote it, the values that instruction used, the instructions
// that made those, and the branches that let them run, back to a key the player pressed.
//
// Nothing here knows about the program being explained. The answers come from the recorded
// run of the chip (history.js) and the map the compiler keeps (cc.js).

import { MAP, decode } from './cc.js';

const LOOPS = new Set(['while', 'for', 'do']), ARG0 = 10;

export class Why {
  constructor(history) {
    this.memo = new Map(); this.h = history; const p = this.p = history.prog; this.ins = Array.from(p.code, decode); this.ra = p.fns.map((f) => { for (let k = f.from; k < f.to && p.dbg[k].plumb; k++) if (p.dbg[k].plumb === 'save' && this.ins[k].b === 1) return { k, off: this.ins[k].imm }; return null; });
    // branches that decide whether a block runs, looking through loops to what started them
    const kindOf = (k) => p.stmts[p.dbg[k].st]?.k; this.cd = p.blocks.map(() => null);
    const close = (b, seen) => { const out = new Set(); for (const k of p.blocks[b].cd) { if (!LOOPS.has(kindOf(k))) out.add(k); else if (!seen.has(k)) { seen.add(k); for (const x of close(p.dbg[k].bk, seen)) out.add(x); } } return out; };
    p.blocks.forEach((b, i) => { this.cd[i] = close(i, new Set()); });
    this.counter = new Set(); for (const x of p.stmts) if (x && x.k === 'for') { const all = (y) => { if (!y) return; this.counter.add(y.id); (y.l || []).forEach(all); }; all(x.i); all(x.n); }
    this.selfcall = p.fns.map((f) => { for (let k = f.from; k < f.to; k++) if (p.dbg[k].call === f.name) return true; return false; });
    // code between the two ends of a backward jump runs again and again
    const jumps = p.fns.map((f) => { const l = []; for (let k = f.from; k < f.to; k++) { const i = this.ins[k], t = k + i.imm / 4; if ((i.kind === 'branch' || (i.kind === 'jal' && !i.d)) && t <= k) l.push([t, k]); } return l; });
    this.repeats = (k) => jumps[p.dbg[k].f].some(([a, b]) => a <= k && k <= b);
    // the statements of endless loops: the program at work, once it has set itself up
    this.endless = new Set(); const all = (x) => { if (Array.isArray(x)) x.forEach(all); else if (x?.k) { this.endless.add(x.id); [x.i, x.n, x.x, x.y, x.l].forEach(all); } };
    for (const x of p.stmts) if (x && (x.k === 'for' ? !x.c : (x.k === 'while' || x.k === 'do') && x.c.t === 'num' && x.c.v)) all(x);
    this.fixed = p.vars.filter((v) => v.constant);
  }

  // ---- facts about single cycles ------------------------------------------------------------
  ev(c) { const t = this.h.trace(this.h.frameOf(c)), i = (c - t.start) * 4, pc = t.row[i], k = pc >> 2; return { c, k, pc, addr: t.row[i + 1], val: t.row[i + 2] | 0, strobe: t.row[i + 3] & 15, i: this.ins[k], d: this.p.dbg[k] }; }
  // the cycle that last wrote register r before cycle c (0: never, since power-on)
  lastReg(r, c) {
    const t = this.h.trace(this.h.frameOf(c)), rd = this.h.rdOf; for (let j = (c - t.start - 1) * 4; j >= 0; j -= 4) if (rd[t.row[j] >> 2] === r) return t.start + j / 4; return t.rst[r];
  }
  regVal(r, c) { if (!r) return 0; const w = this.lastReg(r, c), t = this.h.trace(this.h.frameOf(c)); return w >= t.start ? t.row[(w - t.start) * 4 + 2] | 0 : t.regs[r]; }
  // the cycle that last wrote any of `size` bytes at `a` before cycle c (0: never, -1: before the recording)
  lastMem(a, size, c) {
    const h = this.h; let f = h.frameOf(c), t = h.trace(f);
    const hit = (t, from) => { for (let j = from * 4; j >= 0; j -= 4) { const s = t.row[j + 3] & 15; if (!s) continue; const at = t.row[j + 1], n = s === 15 ? 4 : s === 3 || s === 12 ? 2 : 1; if (at < a + size && a < at + n) return t.start + j / 4; } return 0; };
    let w = hit(t, c - t.start - 1); if (w) return w;
    for (f--; f >= h.first; f--) { const { log } = h.frame(f); let lo = 0, hi = log.length; while (lo < hi) { const m = (lo + hi) >> 1; if ((log[m] & 0x1ffff) < a) lo = m + 1; else hi = m; } if (lo < log.length && (log[lo] & 0x1ffff) < a + size) { t = h.trace(f); w = hit(t, t.n - 1); if (w) return w; } }
    return h.first ? -1 : 0;
  }
  // The write that last changed what is at `a`. Writing the same value again does not explain
  // it. With coarse, only what was there from one video frame to the next counts, which is all
  // anybody can see of a pixel that is wiped and redrawn.
  lastChange(a, size, c, coarse = false) {
    const h = this.h, last = this.lastMem(a, size, c); if (last <= 0) return last; const in1 = (x) => x >= a && x < a + size;
    // the writes to these bytes in one frame, in order, with what was there before each
    const scan = (f, end, before) => { const t = h.trace(f), now = before.slice(); let found = 0; for (let j = 0, x = t.start; x < end; j += 4, x++) { const s = t.row[j + 3] & 15; if (!s) continue; const at = t.row[j + 1], n = s === 15 ? 4 : s === 3 || s === 12 ? 2 : 1; if (at >= a + size || at + n <= a) continue; for (let b = 0; b < n; b++) if (in1(at + b)) { const v = (t.row[j + 2] >>> (8 * b)) & 255; if (now[at + b - a] !== v) { now[at + b - a] = v; found = x; } } } return { found, now }; };
    const old = (f) => { const { log } = h.frame(f), out = new Array(size).fill(-1); let lo = 0, hi = log.length, any = false; while (lo < hi) { const m = (lo + hi) >> 1; if ((log[m] & 0x1ffff) < a) lo = m + 1; else hi = m; } for (; lo < log.length && (log[lo] & 0x1ffff) < a + size; lo++) { out[(log[lo] & 0x1ffff) - a] = log[lo] >>> 17; any = true; } return any ? out : null; };
    const here = h.frameOf(c - 1 > 0 ? c - 1 : c); let f = h.frameOf(last), traced = 0, value = null, newest = last;
    // what the bytes hold at c
    { const o = old(f); if (!o) return last; const r = scan(f, f === h.frameOf(c) ? c : h.frame(f).end, o.map((v) => (v < 0 ? 0 : v))); value = r.now.map((v, i) => (o[i] < 0 ? -1 : v)); if (r.found && (!coarse || f === here && f === h.frameOf(c))) { if (!coarse) return r.found; } if (coarse && o.some((v, i) => v >= 0 && v !== value[i])) return r.found; }
    for (f--; f >= h.first; f--) { const o = old(f); if (!o) continue; const moved = o.some((v, i) => v >= 0 && value[i] >= 0 && v !== value[i]); if (!moved && (coarse || traced++ > 6)) continue; const r = scan(f, h.frame(f).end, o.map((v) => (v < 0 ? 0 : v))); if (r.found) return r.found; }
    // it has held this value since power-on, although it was written again
    return h.first ? newest : 0;
  }
  sizeOf(e) { return e.i.name === 'lw' || e.i.name === 'sw' ? 4 : /^.h/.test(e.i.name) ? 2 : 1; }
  // the call that started the function cycle c is in
  callSite(c) { const e = this.ev(c), s = this.ra[e.d.f]; if (s && e.k > s.k) { const w = this.lastMem(this.regVal(2, c) + s.off, 4, c); if (w > 0) return this.lastReg(1, w); } return this.lastReg(1, c); }
  // the latest branch, in the same call, out of a given set of branch instructions. It stops
  // after 300,000 cycles: in Snake that is minutes back, in the maze a few frames.
  lastBranch(c, set) {
    if (!set.size) return 0; const site = this.callSite(c), rd = this.h.rdOf, { ins } = this; let f = this.h.frameOf(c), t = this.h.trace(f), depth = 0, back = 0;
    for (let x = c - 1; x > site; x--) { if (x < t.start) { if (--f < this.h.first || (back += t.n) > 3e5) return 0; t = this.h.trace(f); } const k = t.row[(x - t.start) * 4] >> 2, i = ins[k]; if (i.kind === 'jalr' && !i.d) depth++; else if (rd[k] === 1 && i.kind === 'jal') depth--; else if (!depth && set.has(k)) return x; }
    return 0;
  }
  // what a store leaves behind: a byte goes out on all four lanes, and the type gives its sign
  stored(e) { const z = e.strobe ? 32 - 8 * this.sizeOf(e) : 0; if (!z) return e.val; const n = this.p.nodes[e.d.n], t = n?.a?.ty || this.p.stmts[e.d.st]?.d?.ty; return t?.s ? (e.val << z) >> z : (e.val << z) >>> z; }
  // Did the branch at this cycle jump? The next pc shows it, unless the jump leads to the very
  // next instruction or the recording ends here. Then the two values it compared decide.
  jumped(e) { return e.i.imm !== 4 && e.c + 1 < this.h.frame(this.h.end - 1).end ? this.ev(e.c + 1).pc !== e.pc + 4 : this.compares(e); }
  compares(e) {
    const a = this.regVal(e.i.a, e.c), b = this.regVal(e.i.b, e.c);
    switch (e.i.name) { case 'beq': return a === b; case 'bne': return a !== b; case 'blt': return a < b; case 'bge': return a >= b; case 'bltu': return a >>> 0 < b >>> 0; default: return a >>> 0 >= b >>> 0; }
  }
  lui(q) { const a = this.ins[q.k - 1]; return a && a.kind === 'lui' && a.d === q.i.a && q.i.d === q.i.a && this.p.dbg[q.k - 1].st === q.d.st; }
  text(n) { const x = this.p.nodes[n]; return x ? this.p.src.slice(x.s, x.e) : ''; }

  // ---- steps: one run of one statement ------------------------------------------------------
  // A step is rooted at the instruction that produced its result. Its reads are the variables
  // that went into the result, each with the value it had and the cycles it passed through.
  step(c, arg = -1) {
    const key = c * 16 + arg + 1; let s = this.memo.get(key); if (s) return s;
    const e = this.ev(c), { p } = this, call = e.i.kind === 'jal' && e.d.call, st = e.d.st, f = e.d.f, here = new Map();
    s = { c, arg, st, f, k: e.k, kind: e.i.kind === 'branch' ? 'if' : call ? 'call' : e.strobe ? 'store' : 'set', node: e.d.n, val: this.stored(e), addr: e.addr, name: e.d.vn, reads: [], from: here }; this.memo.set(key, s);
    const stmt = p.stmts[st]; if (s.kind === 'set' && stmt?.k === 'ret') s.kind = 'return';
    if (s.kind === 'if') s.truth = this.jumped(e) === e.d.taken;
    const site = this.callSite(c), seen = new Set(), told = new Set();
    const leaf = (r) => { const id = r.node ? this.text(r.node) + '|' + r.val : r.reg + '|' + r.val; if (told.has(id)) return; told.add(id); s.reads.push(r); };
    // values an instruction of this statement takes from registers
    const operands = (x, role) => {
      const q = this.ev(x), i = q.i, list = []; if (i.a && i.kind !== 'lui') list.push([i.a, q.d.an, i.kind === 'store' || i.kind === 'load' ? 'index' : role]); if (i.b && (i.kind === 'alu' || i.kind === 'store' || i.kind === 'branch')) list.push([i.b, q.d.bn, i.kind === 'store' ? 'data' : role]);
      if (i.kind === 'store') list.reverse(); for (const [r, node, ro] of list) if (r !== 2 && r !== 3) source(r, node, ro, x); conditions(x);
    };
    // The branches of the same statement (a ? b : c, a && b, !a) that led to cycle x. Within a
    // statement the code only runs forwards, so one further down is from an earlier round.
    const conditions = (x) => { const q = this.ev(x), set = new Set([...this.cd[q.d.bk]].filter((k) => p.dbg[k].st === q.d.st && k < q.k)); if (!set.size) return; const b = this.lastBranch(x, set); if (b > 0 && !seen.has(b)) { seen.add(b); here.set(b, x); operands(b, 'cond'); } };
    const source = (r, node, role, x) => {
      let w = this.lastReg(r, x); if (w <= 0) return; let q = this.ev(w);
      // look through the moves that put a value in an argument register or take it out of one
      while ((q.d.plumb === 'arg' || q.d.plumb === 'result') && q.i.a) { const v = this.lastReg(q.i.a, w); if (v <= 0) break; const y = this.ev(v); if (q.d.plumb === 'result' && !y.d.rt) break; here.set(w, x); x = w; w = v; q = y; }
      const d = q.d; if (d.plumb === 'start' || d.plumb === 'frame') return;
      // the chip cannot divide: a small routine did it, which counts as one operation here
      if (d.rt && !p.fns[f].runtime) { const at = this.callSite(w), n = p.nodes[this.ev(at).d.n]; if (!seen.has(at)) { seen.add(at); here.set(w, x); here.set(at, w); source(ARG0, n?.a?.id || 0, role, at); source(ARG0 + 1, n?.b?.id || 0, role, at); } return; }
      const mine = w > site && d.f === f && (!this.selfcall[f] || this.regVal(2, w) === this.regVal(2, x)), made = !d.vn && !d.plumb;
      // constants and the addresses of arrays have no history, but something may have picked them
      if (made && mine && !(d.st !== st && p.nodes[node]?.ref === 'variable') && (q.i.kind === 'lui' || (q.i.kind === 'alui' && (!q.i.a || q.i.a === 2 || q.i.a === 3 || this.lui(q))))) { if (d.st === st && !seen.has(w)) { seen.add(w); here.set(w, x); conditions(w); } return; }
      const inner = mine && made && d.st === st;
      if (inner && q.i.kind !== 'load') { if (!seen.has(w)) { seen.add(w); here.set(w, x); operands(w, role); } return; }
      if (inner) { here.set(w, x); leaf({ node: d.n || node, val: q.val, role, load: w, at: x, addr: q.addr, size: this.sizeOf(q) }); if (!seen.has(w)) { seen.add(w); operands(w, 'index'); } return; }
      leaf({ node: node || d.n, val: q.val, role, reg: r, wrote: w, at: x, name: d.vn });
    };
    if (call) { const call = p.nodes[e.d.n], n = call?.args ? call.args.length : 0, order = [...Array(n).keys()].sort((a, b) => (b === arg) - (a === arg)); for (const j of order) source(ARG0 + j, call.args[j].id, j === arg ? 'data' : 'other', c); conditions(c); } else if (e.i.kind === 'load') { here.set(c, 0); leaf({ node: e.d.n, val: e.val, role: 'data', load: c, at: c, addr: e.addr, size: this.sizeOf(e) }); operands(c, 'index'); } else operands(c, 'data');
    s.reads.forEach((r) => { r.text = this.text(r.node) || r.name || ''; }); return s;
  }

  // Where a value read by a step came from: another step, or something outside the program.
  // via lists the cycles that only carried the value along (saves, restores, moves).
  origin(r) {
    if (r.org) return r.org; const via = []; let c = r.load || r.wrote, x = r.at;
    const done = (o) => (r.org = { via, ...o });
    for (let guard = 0; guard < 200; guard++) {
      const e = this.ev(c);
      if (e.i.kind === 'load') {
        if (e.addr >= MAP.KEYS && e.addr < MAP.KEYS + 4) return done({ end: 'keys', c, val: e.val }); if (e.addr >= MAP.TICKS && e.addr < MAP.TICKS + 4) return done({ end: 'ticks', c, val: e.val });
        if (c !== (r.load || r.wrote)) via.push(c); const w = this.lastChange(e.addr, this.sizeOf(e), c); if (w <= 0) return done({ end: w ? 'before' : 'start', c, addr: e.addr, val: e.val });
        const q = this.ev(w); if (!q.d.plumb) return done({ step: w, arg: -1 }); via.push(w); if (q.d.plumb === 'param' && q.i.b >= ARG0) return done({ step: this.callSite(w), arg: q.i.b - ARG0 }); x = w; c = this.lastReg(q.i.b, w); if (c <= 0) return done({ end: 'start', c: w, val: 0 }); continue;
      }
      // a value made before the current call began was handed over as an argument
      const fx = this.ev(x).d.f; if (c < this.callSite(x) && !r.caller && (e.d.f !== fx || this.selfcall[fx]) && !e.d.plumb?.startsWith('re')) { const q = this.lastArg(x, c); if (q) return done(q); }
      if (e.d.plumb === 'param') { via.push(c); return done({ step: this.callSite(c), arg: e.i.a - ARG0 }); }
      // one return out of several is a step of its own: why this one?
      if (e.d.plumb === 'ret' && e.i.a && this.cd[e.d.bk].size) return done({ step: c, arg: -1 });
      if (['result', 'ret', 'arg', 'spill'].includes(e.d.plumb) && e.i.a) { via.push(c); x = c; c = this.lastReg(e.i.a, c); if (c <= 0) return done({ end: 'start', c: x, val: 0 }); continue; }
      return done({ step: c, arg: -1 });
    }
    return done({ end: 'start', c, val: r.val });
  }
  lastArg(x, w) { const s = this.callSite(x), e = this.ev(s), rd = this.ev(w).i.d; if (!e.d.call || rd < ARG0 || rd > ARG0 + 7) return null; const n = this.p.nodes[e.d.n]; return n?.args && rd - ARG0 < n.args.length ? { step: s, arg: rd - ARG0 } : null; }
  // does this step decide something, by comparing values?
  decides(s) {
    if (s.kind === 'if' || s.reads.some((r) => r.role === 'cond')) return true; const { p } = this, q = p.stmts[s.st]; let n = p.nodes[s.node]; if (n?.t === 'asg' && !n.op) n = n.b; else if (q?.k === 'decl') n = q.d.init; else if (q?.k === 'ret') n = q.x;
    return n?.t === 'bin' && /^([<>]=?|[!=]=|&&|\|\|)$/.test(n.op);
  }
  // Where the main loop was at cycle c: the cycle and place of the statement in it that was
  // running, through any number of calls. null while the program is still setting itself up.
  round(c) { for (let guard = 0; c > 0 && guard < 64; guard++) { const e = this.ev(c); if (this.endless.has(e.d.st)) return { c, k: e.k }; c = this.callSite(c); } return null; }
  // what let a step run: a branch outside its own statement, or the call of its function
  cause(s) {
    if (s.ctl !== undefined) return s.ctl; const e = this.ev(s.c), set = new Set(); let todo = [e.d.bk]; const been = new Set();
    while (todo.length) { const b = todo.pop(); if (been.has(b)) continue; been.add(b); for (const k of this.cd[b]) if (this.p.dbg[k].st === s.st) todo.push(this.p.dbg[k].bk); else set.add(k); }
    const b = this.lastBranch(s.c, set); if (b > 0) return (s.ctl = { step: b, arg: -1, how: 'branch' }); const c = this.callSite(s.c); if (c > 0 && this.ev(c).d.call && !this.ev(c).d.plumb) return (s.ctl = { step: c, arg: -1, how: 'call' }); return (s.ctl = null);
  }

  // ---- the question ------------------------------------------------------------------------
  // why is the byte (or word) at this address what it is, at cycle c?
  askMemory(addr, size, c, how) { const w = this.lastChange(addr, size, c, addr >= MAP.SCREEN && addr < MAP.SCREEN + 12288); return w > 0 ? this.ask({ step: w, arg: -1 }, how) : { chain: [], end: { end: w ? 'before' : 'start', addr } }; }
  askRegister(r, c) { const w = this.lastReg(r, c); if (w <= 0) return { chain: [], end: { end: 'start' } }; const x = { val: this.regVal(r, c), role: 'data', reg: r, wrote: w, at: c, caller: true }, o = this.origin(x); return o.step ? this.ask(o) : { chain: [], end: o }; }

  // The cheapest way back to something outside the program. Every hop has a price, so the
  // search prefers few, direct steps: values first, then conditions, then who called whom.
  // cleared is a list of key presses {bit, down} that an experiment has already ruled out.
  ask(from, { budget = 500, ms = 700, cleared = [] } = {}) {
    this.memo = new Map(); const t0 = performance.now(), best = new Map(), heap = [], done = new Set(); let goal = null, spare = null, tries = 0;
    const id = (o) => o.step * 16 + o.arg + 1, push = (o, cost, prev, how) => { const k = id(o), b = best.get(k); if (b && b.cost <= cost) return; const n = { o, cost, prev, how }; best.set(k, n); let i = heap.push(n) - 1; while (i) { const j = (i - 1) >> 1; if (heap[j].cost <= heap[i].cost) break; [heap[i], heap[j]] = [heap[j], heap[i]]; i = j; } };
    const pop = () => { const r = heap[0], l = heap.pop(); if (heap.length) { heap[0] = l; for (let i = 0; ;) { let j = 2 * i + 1; if (j >= heap.length) break; if (j + 1 < heap.length && heap[j + 1].cost < heap[j].cost) j++; if (heap[i].cost <= heap[j].cost) break; [heap[i], heap[j]] = [heap[j], heap[i]]; i = j; } } return r; };
    const end = (node, cost, what) => { if (!goal || cost < goal.cost) goal = { node, cost, what }; };
    // A trail that ends at a constant in the main loop, or in a table that never changes, says
    // little. Then the last thing the program decided on the way, in that same round of its
    // loop, says more: in Life, that three neighbours make a new cell.
    const dull = (c) => this.round(c) !== null, table = (o) => o.end === 'start' && this.fixed.some((v) => o.addr >= v.at && o.addr < v.at + v.size);
    const decision = (n, s) => {
      // it has to be on the way of the value itself, or be the reason for one return or constant
      const up = n.prev, old = n.last = up?.last || null; n.free = !up || (up.free && (!!n.how.read || up.s.kind === 'return' || !up.other)); if (!n.free || !this.decides(s)) return;
      const r = this.round(s.c); if (!r || (old && r.c !== old.r.c && !(r.c < old.r.c && r.k < old.r.k) && up !== old.n)) { n.free = false; return; } for (let m = old; m; m = m.up) if (m.k === s.k) return;
      n.last = { r, k: s.k, up: old, rank: (old?.rank || 0) + 1, n, cost: n.cost }; if (!spare || n.last.rank > spare.rank || (n.last.rank === spare.rank && n.cost < spare.cost)) spare = n.last;
    };
    push(from, 0, null, null);
    while (heap.length && tries < budget) {
      const n = pop(); if (goal && n.cost >= goal.cost) break; if (best.get(id(n.o)) !== n || done.has(id(n.o))) continue; done.add(id(n.o)); tries++; const spent = performance.now() - t0; if (spent > ms || (spare && spent > 300 && n.cost > spare.cost + 4)) break;
      const s = (n.s = this.step(n.o.step, n.o.arg)), fr = this.h.frameOf(s.c), reads = s.reads.filter((r) => r.role !== 'other'); let fresh = false, old = 0, other = 0, fixed = false; decision(n, s);
      for (const r of reads) {
        const o = this.origin(r), st = o.step ? this.ev(o.step).d.st : 0, self = o.step && (st === s.st || (s.name && r.name === s.name) || (r.addr === s.addr && r.load && s.kind === 'store'));
        if (r.role !== 'index' && !self) other++; if (o.step && this.p.stmts[st]?.k !== 'ret') { if (this.h.frameOf(o.step) === fr) fresh = true; else old++; }
        // a value looked up in a table that never changes was chosen by its index
        if (r.load && o.end === 'start') fixed = true;
        let price = { data: 1, cond: 1.1, index: fixed ? 1 : 1.3 }[r.role] + (n.o.arg >= 0 ? -0.3 : 0); if (self) price += 0.4; if (o.step && this.h.frameOf(o.step) !== fr) price += 0.15; if (this.counter.has(st)) price += 2; if (r.val === 0 && reads.length > 1 && r.role === 'data') price += 0.8;
        if (o.end === 'keys' && o.val && cleared.length && !this.finish(o, cleared)) continue;
        if (o.step) push(o, n.cost + price, n, { read: r }); else end(n, n.cost + price + (o.end === 'keys' ? (o.val ? 0 : 13) : o.end === 'ticks' ? 7 : o.end === 'before' ? 9 : 14), { ...o, read: r, dull: (table(o) || (o.end === 'start' && !r.val)) && dull(s.c) });
      }
      // a constant, or a plain n++, says nothing about why: what let the statement run does.
      // And something that runs on every round of the main loop explains least of all.
      n.other = other; const ctl = this.cause(s), bare = s.arg >= 0 && !reads.length; if (ctl) push(ctl, n.cost + (other ? (s.kind === 'return' && ctl.how === 'branch' ? 1.2 : 2.4) : bare ? 1.3 : 0.5), n, { ctl: ctl.how }); else end(n, n.cost + (this.repeats(s.k) ? 23 : 14), { end: 'start', c: s.c, dull: dull(s.c) });
      // a decision taken on values that were already there is a good place to stop
      if (s.kind === 'if' && old && !fresh) end(n, n.cost + 5.5, { end: 'choice', c: s.c });
    }
    if (spare && (!goal || goal.what.dull)) goal = { node: spare.n, what: { end: 'choice', c: spare.n.s.c } };
    if (!goal) { let n = null; for (const x of best.values()) if (x.s && (!n || x.cost > n.cost)) n = x; goal = { node: n, what: { end: 'deep', c: n.o.step } }; }
    const chain = []; for (let n = goal.node, next = null; n; next = n, n = n.prev) chain.push({ ...n.s, next: next ? next.how : goal.what.read ? { read: goal.what.read } : null }); chain.reverse();
    return { chain, end: this.finish(goal.what, cleared) || goal.what, tries, ms: performance.now() - t0 };
  }
  // Every instruction on the way, newest first: [{c, by, r}] where by says how the next older
  // one feeds it: 'reg' (register r), 'mem' or 'ctl' (it was the branch or call that led here).
  thread(ans) {
    const seq = []; const add = (c) => { if (c > 0 && seq[seq.length - 1] !== c) seq.push(c); };
    for (const s of ans.chain) { const r = s.next?.read; if (r) { const up = []; for (let x = r.load && s.from.has(r.load) ? s.from.get(r.load) : r.at; x; x = s.from.get(x)) { up.push(x); if (x === s.c) break; } for (const x of up.reverse()) if (!(s.kind === 'call' && s.arg >= 0 && x === s.c)) add(x); if (r.load) add(r.load); else if (r.wrote) add(r.wrote); for (const v of this.origin(r).via) add(v); } else if (!(s.kind === 'call' && s.arg >= 0)) add(s.c); }
    return seq.map((c, i) => { const e = this.ev(c), n = seq[i + 1]; if (!n) return { c, by: e.i.kind === 'load' ? 'mem' : null, r: 0 }; const q = this.ev(n), d = this.h.rdOf[q.k]; if (d && e.i.kind !== 'load' && (e.i.a === d || e.i.b === d) && this.lastReg(d, c) === n) return { c, by: 'reg', r: d }; if (e.i.kind === 'load' && q.strobe) return { c, by: 'mem', r: 0 }; if (d && (e.i.a === d || e.i.b === d) && this.lastReg(d, c) === n) return { c, by: 'reg', r: d }; return { c, by: 'ctl', r: 0 }; });
  }
  // for a key: when it went down and how long it was held. Of several keys held at once it
  // names the one pressed last, unless that press has been cleared; null if all have been.
  finish(w, cleared = []) {
    if (w.end !== 'keys' || !w.val) return w; const h = this.h, f = h.frameOf(w.c), held = [];
    for (let bit = 1; bit <= w.val; bit *= 2) if (w.val & bit) { let a = f, b = f; while (a > h.first && h.frame(a - 1).keys & bit) a--; while (b + 1 < h.end && h.frame(b + 1).keys & bit) b++; if (!cleared.some((x) => x.bit === bit && x.down === a)) held.push({ ...w, bit, down: a, up: b + 1 }); }
    return held.sort((p, q) => q.down - p.down)[0] || null;
  }
}
