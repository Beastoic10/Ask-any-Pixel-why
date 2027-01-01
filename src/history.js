// history.js: remembers everything the chip has done, so that any past moment can be
// revisited. The chip is deterministic: its state at the start of a video frame plus the
// keys held during that frame give back every one of its clock cycles. So per frame it is
// enough to keep the registers, the keys, and the old contents of each byte it overwrote.

import { MAP } from './cc.js';
import { EXIT, MEM, PAGE, RAM_BYTES } from './sim.js';

export const FRAME_CYCLES = 120000;              // a frame that takes longer is cut here
const KEYFRAME = 128;                            // a full copy of memory every so many frames

export class History {
  constructor(newMachine, prog, { maxFrames = 7200, maxBytes = 64 << 20 } = {}) {
    Object.assign(this, { newMachine, prog, maxFrames, maxBytes });
    this.live = newMachine(); this.probe = newMachine(); this.shadow = new Uint8Array(RAM_BYTES);
    this.rdOf = Uint8Array.from(prog.code, (w) => { const op = w & 127; return op === 0x23 || op === 0x63 || op === 0x0f ? 0 : (w >>> 7) & 31; });
    this.restart();
  }
  restart() {
    const m = this.live; m.reset(); m.ram.set(this.prog.image); m.cycle = 1; m.dirty.fill(0); this.shadow.set(m.ram);
    this.frames = []; this.first = 0; this.bytes = 0; this.ticks = 0; this.cache = new Map(); this.stopped = 0;
  }
  get end() { return this.first + this.frames.length; }              // one past the last frame
  get now() { return this.live.cycle; }
  frame(f) { return this.frames[f - this.first]; }

  // ---- recording -------------------------------------------------------------------------
  // Runs one video frame on the live chip. sample, if given, is {chunks, gap, take(machine)}:
  // that many times it evaluates 16 cycles gate by gate, hands over the counts, then runs on.
  advance(keys, sample = null) {
    if (this.stopped) return this.stopped;
    const m = this.live, r = { start: m.cycle, pc: m.pc, regs: m.regs.slice(), rst: m.rstamp.slice(), keys, ticks: ++this.ticks, end: 0, exit: 0, log: null, copy: this.end % KEYFRAME === 0 ? this.shadow.slice() : null };
    m.ram32[MAP.KEYS >> 2] = keys; m.ram32[MAP.TICKS >> 2] = r.ticks; let e = EXIT.BUDGET; const left = () => FRAME_CYCLES - (m.cycle - r.start);
    if (sample) for (let i = 0; i < sample.chunks && e === EXIT.BUDGET && left() > 0; i++) { m.plane.fill(0); e = m.look(Math.min(16, left())); sample.take(m); if (e === EXIT.BUDGET && left() > 0) e = m.run(Math.min(sample.gap, left())); }
    if (e === EXIT.BUDGET && left() > 0) e = m.run(left());
    r.end = m.cycle; r.exit = e; r.log = this._changes(r.start); this.frames.push(r);
    this.bytes += r.log.byteLength + 400 + (r.copy ? RAM_BYTES : 0);
    while (this.frames.length > 2 && (this.frames.length > this.maxFrames || this.bytes > this.maxBytes)) { const o = this.frames.shift(); this.first++; this.bytes -= o.log.byteLength + 400 + (o.copy ? RAM_BYTES : 0); }
    if (e === EXIT.TRAP || e === EXIT.BUS) this.stopped = e; return e;
  }
  // every byte written since a cycle: address in the low 17 bits, what it held before above them
  _changes(since) {
    const m = this.live, { ram, stamp, dirty } = m, old = this.shadow, out = [];
    for (let p = 0; p < dirty.length; p++) { if (!dirty[p]) continue; dirty[p] = 0; for (let a = p * PAGE, e = a + PAGE; a < e; a++) if (stamp[a] >= since) { out.push(a | old[a] << 17); old[a] = ram[a]; } }
    return Uint32Array.from(out);
  }

  // ---- going back ------------------------------------------------------------------------
  // Puts machine m in the exact state the chip was in at the start of frame f.
  seek(m, f) {
    let j = f; while (j < this.end && !this.frame(j).copy) j++;
    m.ram.set(j < this.end ? this.frame(j).copy : this.shadow);
    for (let k = j - 1; k >= f; k--) { const { log } = this.frame(k); for (let i = 0; i < log.length; i++) m.ram[log[i] & 0x1ffff] = log[i] >>> 17; }
    if (f >= this.end) { const l = this.live; m.regs.set(l.regs); m.pc = l.pc; m.cycle = l.cycle; m.ram32[MAP.KEYS >> 2] = l.ram32[MAP.KEYS >> 2]; m.ram32[MAP.TICKS >> 2] = l.ram32[MAP.TICKS >> 2]; return; }
    const r = this.frame(f); m.regs.set(r.regs); m.pc = r.pc; m.cycle = r.start; m.ram32[MAP.KEYS >> 2] = r.keys; m.ram32[MAP.TICKS >> 2] = r.ticks;
  }
  // Puts machine m at any recorded cycle.
  goto(m, c) { const f = this.frameOf(c); this.seek(m, f); const n = c - this.frame(f).start; if (n > 0) m.run(n); return f; }
  // the frame a cycle belongs to
  frameOf(c) { let a = this.first, b = this.end - 1; while (a < b) { const k = (a + b + 1) >> 1; if (this.frame(k).start <= c) a = k; else b = k - 1; } return a; }
  // the log of one frame, cycle by cycle: pc, address, value, flags
  trace(f) {
    let t = this.cache.get(f); if (t) { this.cache.delete(f); this.cache.set(f, t); return t; }
    const r = this.frame(f), m = this.probe, n = r.end - r.start; this.seek(m, f); m.trace(n); t = { f, start: r.start, n, row: m.tr.slice(0, n * 4), regs: r.regs, rst: r.rst };
    this.cache.set(f, t); let sz = 0; for (const x of this.cache.values()) sz += x.n * 16; for (const [k, x] of this.cache) { if (sz < 96e6 || k === f) break; sz -= x.n * 16; this.cache.delete(k); } return t;
  }
  // Continue from the start of frame f, forgetting what came after it.
  rewind(f) {
    const m = this.live; this.seek(m, f); const r = this.frame(f); m.rstamp.set(r.rst); m.stamp.fill(0); m.dirty.fill(0); this.shadow.set(m.ram); this.ticks = r.ticks - 1;
    for (const o of this.frames.splice(f - this.first)) this.bytes -= o.log.byteLength + 400 + (o.copy ? RAM_BYTES : 0); for (const k of [...this.cache.keys()]) if (k >= f) this.cache.delete(k); this.stopped = 0;
    // the two host words are not in the undo log; leave them as the last kept frame had them
    const l = this.frames[this.frames.length - 1]; m.ram32[MAP.KEYS >> 2] = l ? l.keys : 0; m.ram32[MAP.TICKS >> 2] = l ? l.ticks : 0; for (const a of [MAP.KEYS, MAP.TICKS]) for (let k = 0; k < 4; k++) this.shadow[a + k] = m.ram[a + k];
  }

  // ---- what if ---------------------------------------------------------------------------
  // Replays frames from..to on a spare chip with something changed: keys(f, held) may return
  // other keys, and poke(m) runs when the clock reaches cycle `at`. Returns the spare chip.
  replay(from, to, how) { const g = this.replaying(from, to, how); let r; do r = g.next(); while (!r.done); return r.value; }
  // the same, with a pause after every million cycles or so
  *replaying(from, to, { keys = null, at = -1, poke = null } = {}) {
    const m = (this.spare = this.spare || this.newMachine()); this.seek(m, from); let over = 0, ran = 0;
    for (let f = from; f < to && !over; f++) {
      const r = this.frame(f); m.ram32[MAP.KEYS >> 2] = keys ? keys(f, r.keys) : r.keys; m.ram32[MAP.TICKS >> 2] = r.ticks; const c0 = m.cycle; let e = EXIT.BUDGET;
      if (poke && f === from) { e = m.run(at - c0); poke(m); } if (e === EXIT.BUDGET) e = m.run(FRAME_CYCLES - (m.cycle - c0)); if (e === EXIT.TRAP || e === EXIT.BUS) over = e; if ((ran += m.cycle - c0) > 1e6) { ran = 0; yield; }
    } return m;
  }
}
