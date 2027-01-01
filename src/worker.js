// worker.js: the computer itself, running beside the page. It holds the chip, the program, the
// recording and the why engine, and answers messages from app.js.

import { buildCPU } from './cpu.js';
import { compile, Machine, EXIT } from './sim.js';
import { compileC, CompileError, MAP, SCREEN_W, SCREEN_H, disasm } from './cc.js';
import { History } from './history.js';
import { Why } from './why.js';
import { Teller } from './tell.js';
import { Gates, trace, pads } from './gates.js';
import { decodeLayout } from './layout.js';

export function startWorker(self) {
  const post = (m, t) => self.postMessage(m, t || []);
  const built = buildCPU(), net = built.finish ? built.finish() : built, comp = compile(net), module = new WebAssembly.Module(comp.bytes), newMachine = () => new Machine(net, comp, module), gates = new Gates(net);
  let L = null, padOf = null, length = null, prog = null, h = null, why = null, tell = null, last = 4000, asked = new Map(), nextId = 1, a = null, b = null, job = 0;
  const heat = new Uint16Array(net.size), { grp, bit } = net, N = net.size;
  // how often each net switched in the sampled cycles: four bit-sliced planes per group
  const take = (m) => { const p = m.plane; for (let n = 2; n < N; n++) { const q = grp[n] * 8 + (bit[n] >> 5), s = bit[n] & 31; heat[n] += (p[q] >>> s & 1) + (p[q + 2] >>> s & 1) * 2 + (p[q + 4] >>> s & 1) * 4 + (p[q + 6] >>> s & 1) * 8; } };
  const screenOf = (m) => m.ram.slice(MAP.SCREEN, MAP.SCREEN + SCREEN_W * SCREEN_H);
  const plain = () => prog.vars.filter((v) => !v.constant && !v.device && v.size <= 4);      // the ordinary variables
  const values = (m) => plain().map((v) => { const w = m.ram32[v.at >> 2] >> (8 * (v.at & 3)); return v.size === 1 ? w & 255 : v.size === 2 ? (v.t.s ? (w << 16) >> 16 : w & 65535) : w; });

  function load(src) {
    let p; try { p = compileC(src); } catch (e) { if (!(e instanceof CompileError)) throw e; post({ type: 'refused', message: e.message, line: e.line, pos: e.pos }); return; }
    prog = p; h = new History(newMachine, prog); why = new Why(h); tell = new Teller(why); asked = new Map(); last = 4000;
    post({ type: 'loaded', words: prog.code.length, vars: plain().map((v) => ({ name: v.name, line: v.line })) });
  }
  function tick(keys, frames, sampled) {
    const t0 = performance.now(), c0 = h.now; let e = 0; heat.fill(0); for (let i = 0; i < frames && !h.stopped; i++) { const c = h.now; e = h.advance(keys, sampled && i === 0 ? { chunks: 10, gap: Math.max(0, Math.round(last / 10) - 16), take } : null); last = h.now - c; }
    const level = new Uint8Array(N); for (let n = 2; n < N; n++) level[n] = Math.min(255, heat[n] * 3.2);
    const s = screenOf(h.live), m = { type: 'frame', keys, screen: s, level, f: h.end, first: h.first, cycles: h.now, ran: h.now - c0, ms: performance.now() - t0, values: values(h.live) };
    if (h.stopped) { const k = h.live.pc >> 2, line = prog.dbg[k]?.st ? prog.stmts[prog.dbg[k].st].line : 0; m.stopped = { trap: e === EXIT.TRAP, line, pc: h.live.pc, address: h.live.ctl[2] }; }
    post(m, [s.buffer, level.buffer]);
  }
  // show the moment at the start of frame f
  function seek(f) { h.seek(h.probe, f); const s = screenOf(h.probe); post({ type: 'moment', f, screen: s, values: values(h.probe) }, [s.buffer]); }
  // show one instruction: what it was, and which wires changed because of it
  function visit(c, id) {
    a = a || newMachine(); b = b || newMachine(); h.goto(a, Math.max(1, c - 1)); h.goto(b, c); const v0 = gates.at(a), v = gates.at(b), level = new Uint8Array(N); let moved = 0; for (let n = 2; n < N; n++) { if (v[n] !== v0[n]) { level[n] = 230; moved++; } else if (v[n]) level[n] = 26; }
    const k = b.pc >> 2, d = prog.dbg[k], st = prog.stmts[d.st], s = screenOf(b); post({ type: 'instruction', id, c, f: h.frameOf(c), level, moved, asm: disasm(prog.code[k], k * 4), line: st?.line || 0, screen: s, values: values(b) }, [level.buffer, s.buffer]);
  }
  // one clock cycle, switch by switch; if none is given, the last one that painted something
  function wave(c, f, id) {
    c = c || Math.max(2, why.lastMem(MAP.SCREEN, SCREEN_W * SCREEN_H, moment(f))); a = a || newMachine(); b = b || newMachine(); h.goto(a, Math.max(1, c - 1)); h.goto(b, Math.max(2, c)); const w = gates.wave(a, b, length), k = b.pc >> 2, st = prog.stmts[prog.dbg[k].st], distinct = new Set(); for (const q of w.nets) distinct.add(q >> 1);
    post({ type: 'wave', id, c, time: w.time, nets: w.nets, start: w.start, end: w.end, edges: w.edges, wrong: w.wrong, gates: distinct.size, asm: disasm(prog.code[k], k * 4), line: st?.line || 0 }, [w.time.buffer, w.nets.buffer, w.start.buffer]);
  }

  function reply(search, about, extra = {}) {
    const id = nextId++, { ans, said } = tell.answer(search, about); asked.set(id, { ans, said, about }); if (asked.size > 40) asked.delete(asked.keys().next().value); post({ type: 'answer', id, said, ...extra });
  }
  const moment = (f) => (f >= h.end ? h.now : h.frame(f).start);
  const ask = {
    pixel({ x, y, f }) { const T = moment(f), addr = MAP.SCREEN + y * SCREEN_W + x; h.seek(h.probe, f); const color = h.probe.ram[addr]; reply((how) => why.askMemory(addr, 1, T, how), { T, addr, size: 1, subject: 'pixel' }, { x, y, color, f }); },
    variable({ name, f }) { const T = moment(f), list = plain(), v = list.find((q) => q.name === name); h.seek(h.probe, f); const val = values(h.probe)[list.indexOf(v)]; reply((how) => why.askMemory(v.at, v.size, T, how), { T, addr: v.at, size: v.size, subject: 'variable' }, { name, val, f }); },
    // one of the values in an answer already given
    read({ id, index, read, f }) { const q = asked.get(id); if (!q) return; const r = q.ans.chain[index].reads[read], o = why.origin(r); reply((how) => (o.step ? why.ask(o, how) : { chain: [], end: why.finish(o), tries: 1 }), { T: q.about.T, subject: 'value', addr: -1, size: 0 }, { name: r.text.replace(/\s+/g, ' ').trim(), val: tell.show(r), f, parent: id }); },
  };
  // the opposite test for an answer that names no key, in pieces; it stops when the past changes
  function control(id) {
    const q = asked.get(id), mine = ++job; if (!q) return; const run = tell.control(q.said);
    const next = () => { if (mine !== job) return; const r = run.next(); if (!r.done) { setTimeout(next); return; } post({ type: 'control', id, result: r.value || null }); }; setTimeout(next);
  }
  // the way through the chip as lines, in the order in which it happened
  function thread(id) {
    const q = asked.get(id); if (!q || !L || !q.ans.chain.length) { post({ type: 'thread', id, legs: [], instructions: 0, gates: 0 }); return; }
    const entries = why.thread(q.ans), t = gates.thread(entries, why, { addr: Math.max(0, q.about.addr) }), legs = [], used = new Set();
    // which step of the answer an instruction belongs to
    const stepOf = (c) => { let best = 0; q.said.steps.forEach((s, i) => { if (s.c >= c || s.test?.c >= c) best = i; }); return best; };
    for (let i = entries.length - 1; i >= 0; i--) for (const leg of t.legs[i]) { leg.nets.forEach((n) => used.add(n)); const pts = trace(L, leg.nets, padOf), flat = new Float32Array(pts.length * 3); pts.forEach((p, j) => flat.set(p, j * 3)); legs.push({ c: entries[i].c, step: stepOf(entries[i].c), pts: flat }); }
    post({ type: 'thread', id, legs, instructions: entries.length, gates: used.size }, legs.map((l) => l.pts.buffer));
  }

  self.onmessage = ({ data: m }) => {
    try {
      if (['load', 'tick', 'rewind', 'ask'].includes(m.type)) job++;
      switch (m.type) {
        case 'layout': L = decodeLayout(m.data, net); padOf = pads(L); length = new Float32Array(N); for (let i = 0; i < L.seg.n; i++) length[L.seg.net[i]] += L.seg.x1[i] - L.seg.x0[i] + L.seg.y1[i] - L.seg.y0[i]; break;
        case 'load': load(m.src); break;
        case 'tick': tick(m.keys, m.frames, m.sampled); break;
        case 'seek': seek(m.f); break;
        case 'rewind': if (m.f < h.end) h.rewind(m.f); post({ type: 'rewound', f: h.end }); break;
        case 'ask': ask[m.kind](m); break;
        case 'thread': thread(m.id); break;
        case 'control': control(m.id); break;
        case 'visit': visit(m.c, m.id); break;
        case 'wave': wave(m.c, m.f, m.id); break;
      }
    } catch (e) { post({ type: 'failed', what: m.type, message: String(e?.stack || e) }); }
  };
  post({ type: 'ready', gates: net.gateCount });
}

// loaded as a background thread, it starts by itself
if (typeof WorkerGlobalScope !== 'undefined' && self instanceof WorkerGlobalScope) startWorker(self);
