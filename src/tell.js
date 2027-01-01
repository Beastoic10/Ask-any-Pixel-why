// tell.js: puts an answer from why.js into words, and checks it by running the past again.
//
// The wording of a step comes from the program's own comments where there are any. The check
// is an experiment: replay the recording with that one key press left out, and look whether
// the thing that was asked about comes out different.

import { MAP, SCREEN_W, SCREEN_H } from './cc.js';
import { colorName } from './palette.js';

export const KEYS = { 1: 'left arrow', 2: 'right arrow', 4: 'up arrow', 8: 'down arrow', 16: 'space bar' };
const one = (s) => s.replace(/\s+/g, ' ').trim();
const onScreen = (a) => a >= MAP.SCREEN && a < MAP.SCREEN + SCREEN_W * SCREEN_H;

export class Teller {
  constructor(why) { this.why = why; this.h = why.h; this.p = why.p; }
  note(line) { const n = this.p.notes.get(line); return n && n.trailing ? n.text : ''; }
  // a number as it should be read: pointers as the place they point to
  show(r) {
    const n = this.p.nodes[r.node], t = n?.ty; if (t?.k === 'ptr') { const v = this.p.vars.find((q) => r.val >= q.at && r.val < q.at + q.size); if (v) { const z = v.t?.of?.size || v.size; return r.val === v.at ? v.name : `${v.name}[${Math.floor((r.val - v.at) / z)}]`; } }
    return String(r.val).replace('-', '\u2212');
  }
  // the variable a statement sets
  target(s) { const n = this.p.nodes[s.node]; if (n && (n.t === 'asg' || n.t === 'pre' || n.t === 'post')) return one(this.p.src.slice(n.a.s, n.a.e)); const q = this.p.stmts[s.st]; return q?.k === 'decl' ? q.d.name : s.name || ''; }
  sentence(s, asked) {
    const { p } = this, fn = p.fns[s.f].name, v = String(s.val).replace('-', '\u2212');
    switch (s.kind) {
      case 'if': return `${one(p.src.slice(p.nodes[s.node].s, p.nodes[s.node].e))} was ${s.truth ? 'true' : 'false'}`;
      case 'call': return `${p.nodes[s.node].fn}() was called`;
      case 'return': return `${fn}() gave back ${v}`;
      default: if (s.kind === 'store' && onScreen(s.addr)) return `${fn}() painted ${s.addr <= asked && asked < s.addr + 4 ? 'this' : 'a'} pixel ${colorName(s.val & 255)}`; return `${this.target(s) || 'it'} became ${v}`;
    }
  }
  // One answer as plain data. T is the cycle the question was asked at.
  tell(ans, { T, addr = -1, size = 1, subject = 'this' } = {}) {
    const { h, p } = this, at = h.frameOf(Math.max(1, T - 1)), ago = (c) => (at - h.frameOf(c)) / 60, steps = [];
    ans.chain.forEach((s, i) => {
      const last = steps[steps.length - 1], st = p.stmts[s.st], main = s.next?.read, own = s.next?.ctl;
      const reads = s.reads.filter((r) => r.text && !/^\d+$/.test(r.text)).map((r) => ({ i: s.reads.indexOf(r), text: one(r.text), val: this.show(r), main: r === main, color: s.kind === 'store' && onScreen(s.addr) && r.role === 'data' && r.val >= 0 && r.val < 256 ? r.val : -1 }));
      // the counting of a loop is no news; its start is where the value came from
      if (i && i < ans.chain.length - 1 && main && this.why.counter.has(s.st)) return;
      // the same instruction again and again: x += dx, seventeen times
      if (last && last.k === s.k && s.kind !== 'if') { last.times++; last.since = ago(s.c); last.from = s.c; return; }
      const step = { c: s.c, arg: s.arg, k: s.k, kind: s.kind, ago: ago(s.c), times: 1, fn: p.fns[s.f].name, line: st.line, s: st.s, e: Math.max(st.e, p.nodes[s.node]?.e || 0), code: one(p.src.slice(st.s, st.e)), say: this.sentence(s, addr), note: this.note(st.line), reads, truth: s.truth ?? null, own: own || null, index: i };
      // a constant and the test that let it through are one thought
      if (last && last.own === 'branch' && s.kind === 'if' && last.kind !== 'if' && !last.reads.length && !last.test) { last.test = { c: s.c, k: s.k, line: step.line, s: step.s, e: step.e, code: one(p.src.slice(p.nodes[s.node].s, p.nodes[s.node].e)), truth: s.truth, reads, index: i }; if (!last.note) last.note = step.note; last.own = own || null; return; }
      steps.push(step);
    });
    const e = ans.end, out = { subject, T, at, addr, size, steps, tries: ans.tries || 0, end: { kind: e.end, c: e.c || 0 } };
    if (e.end === 'keys' && e.val) Object.assign(out.end, { key: KEYS[e.bit], bit: e.bit, ago: (at - e.down) / 60, held: (e.up - e.down) / 60, down: e.down, up: e.up });
    return out;
  }
  // The whole answer, tested. search(how) asks the engine. If the answer names a key press,
  // the past is replayed without it. If that changes nothing, this press was not the reason,
  // however good the trail looked; it is cleared, and the search goes on without it.
  // Two presses can also cover for each other, so those cleared are left out together as well.
  answer(search, about) {
    const cleared = []; let first = null;
    for (let round = 0; ; round++) {
      const ans = search({ cleared, ms: round ? 350 : 700 }), said = this.tell(ans, about), { end } = said; if (!first) first = { ans, said };
      if (end.key) { const w = this.without(said, [end]); if (w) { said.without = w; if (w.same) { cleared.push({ bit: end.bit, down: end.down, up: end.up, key: end.key, ago: end.ago }); if (round < 3) continue; first.said.undecided = true; return first; } } }
      if (cleared.length) { const w = this.without(said, cleared); if (!w || !w.same) { first.said.together = cleared.length; return first; } said.cleared = cleared; if (!said.without) said.control = w; }
      return { ans, said };
    }
  }
  // every press of a key that began before frame `to`, latest first
  presses(from, to) {
    const { h } = this, list = [], down = {}; let was = from > h.first ? h.frame(from - 1).keys : 0;
    for (let f = from; f < to; f++) { const now = h.frame(f).keys; for (let bit = 1; bit < 32; bit *= 2) { if (now & bit && !(was & bit)) list.push(down[bit] = { bit, down: f, up: h.end }); else if (!(now & bit) && down[bit]) { down[bit].up = f; down[bit] = null; } } was = now; }
    return list.reverse();
  }
  // The slower tests, after the answer is out. A key press too far back for the quick test gets
  // it now, if it is not more than `named` cycles back; otherwise the result is null. An answer that names none gets the opposite test: leave out every press there was.
  // If that makes a difference after all, find the latest press that does so on its own.
  // It pauses now and then, so that the computer can do something else in between.
  *control(said, { cycles = 24e6, total = 50e6, named = 60e6 } = {}) {
    const { h } = this; if (said.addr < 0) return null; if (said.end.key) { const w = said.without || said.undecided ? null : yield* this.trial(said, [said.end], named); return w && { ...w, named: true }; } let from = said.at; while (from > h.first && h.frame(said.at).end - h.frame(from - 1).start < cycles) from--;
    const all = this.presses(from, said.at + 1), plain = (p) => ({ bit: p.bit, key: KEYS[p.bit], down: p.down, up: p.up, ago: (said.at - p.down) / 60 }); if (!all.length) return null;
    const w = yield* this.trial(said, all, cycles + 1e6); if (!w) return null; const out = { ...w, count: all.length, whole: from <= h.first, since: (said.at - from) / 60 }; if (w.same) return out; if (all.length === 1) return { ...out, press: plain(all[0]) };
    let spent = 0; for (const p of all) { spent += h.frame(said.at).end - h.frame(p.down).start; if (spent > total) break; yield; const one = yield* this.trial(said, [p], cycles + 1e6); if (one && !one.same) return { ...one, press: plain(p), count: 1 }; }
    return out;
  }
  // Replay without these key presses. What would have been there, and how much else changes?
  without(said, presses) { const g = this.trial(said, presses); let r; do r = g.next(); while (!r.done); return r.value; }
  *trial({ addr, size, at }, presses, most = 12e6) {
    const { h } = this, to = Math.min(h.end, at + 1), from = Math.min(...presses.map((p) => p.down)); if (addr < 0 || from < h.first || h.frame(to - 1).end - h.frame(from).start > most) return null;
    const t0 = performance.now(), word = (ram) => { let v = 0; for (let i = size - 1; i >= 0; i--) v = v * 256 + ram[addr + i]; return v; };
    h.seek(h.probe, to); const real = h.probe.ram.slice(MAP.SCREEN, MAP.SCREEN + SCREEN_W * SCREEN_H), was = word(h.probe.ram);
    const m = yield* h.replaying(from, to, { keys: (f, held) => { for (const p of presses) if (f >= p.down && f < p.up) held &= ~p.bit; return held; } }), screen = m.ram.slice(MAP.SCREEN, MAP.SCREEN + SCREEN_W * SCREEN_H), is = word(m.ram); let pixels = 0; for (let i = 0; i < screen.length; i++) if (screen[i] !== real[i]) pixels++;
    return { was, is, same: was === is, pixels, screen, frames: to - from, ms: performance.now() - t0 };
  }
}
