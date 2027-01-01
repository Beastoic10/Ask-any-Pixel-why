// Time travel must restore the past exactly. Saves the whole state while playing random games,
// then jumps around and compares memory, registers, pc and cycle; then rewinds, plays the same
// keys again and expects the same end. Also runs the page's worker through a short session.
import { readFileSync } from 'node:fs';
import { compileC, MAP } from '../src/cc.js';
import { History } from '../src/history.js';
import { startWorker } from '../src/worker.js';
import { machine } from './board.mjs';
let bad = 0; const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
for (const [name, N] of [['snake', 700], ['bricks', 700], ['maze', 90], ['life', 60]]) {
  const prog = compileC(readFileSync(`programs/${name}.c`, 'utf8')), h = new History(machine, prog), keys = [], saved = new Map(); let s = 99; const rnd = (n) => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return (s >>> 8) % n; }; let held = 0;
  const sample = { chunks: 10, gap: 300, take() {} }, host = new Set([0, 1, 2, 3, 4, 5, 6, 7].map((k) => MAP.KEYS + k)); for (let f = 0; f < N; f++) { if (!rnd(12)) held = rnd(2) ? 0 : 1 << rnd(4); keys.push(held); if (!rnd(14)) saved.set(f, { ram: h.live.ram.slice(), regs: h.live.regs.slice(), pc: h.live.pc, c: h.live.cycle }); h.advance(held, f & 1 ? sample : null); }
  const last = { ram: h.live.ram.slice(), regs: h.live.regs.slice(), pc: h.live.pc, c: h.live.cycle }, m = machine(); let checked = 0, wrong = 0; const list = [...saved].sort(() => rnd(3) - 1);
  for (const [f, z] of list) { h.seek(m, f); checked++; if (!same(m.regs, z.regs) || m.pc !== z.pc || m.cycle !== z.c || m.ram.some((v, i) => v !== z.ram[i] && !host.has(i))) wrong++; }
  const back = N >> 1; h.rewind(back); for (let f = back; f < N; f++) h.advance(keys[f]); const again = same(h.live.ram, last.ram) && same(h.live.regs, last.regs) && h.live.pc === last.pc && h.live.cycle === last.c;
  const r = h.replay(back, N); const replayed = same(r.ram, last.ram) && same(r.regs, last.regs); bad += wrong + !again + !replayed; console.log(`${name}: ${checked} jumps, ${wrong} wrong; rewound to frame ${back} and played on: ${again ? 'identical' : 'DIFFERENT'}; replayed on a spare chip: ${replayed ? 'identical' : 'DIFFERENT'}; ${(h.bytes / 1e6).toFixed(1)} MB for ${N} frames`);
}
// the worker, without a browser
const got = [], self = { postMessage: (m) => got.push(m) }, t0 = performance.now(); startWorker(self); const tell = (m) => { got.length = 0; const t = performance.now(); self.onmessage({ data: m }); for (const g of got) if (g.type === 'failed') { bad++; console.log('FAILED', g.what, g.message.slice(0, 400)); } return { got: got[0], ms: performance.now() - t }; };
console.log(`worker ready in ${(performance.now() - t0).toFixed(0)} ms`); console.log('layout', tell({ type: 'layout', data: JSON.parse(readFileSync('build/layout.json', 'utf8')) }).ms.toFixed(0), 'ms'); const l = tell({ type: 'load', src: readFileSync('programs/snake.c', 'utf8') }); console.log('load', l.got.words, 'words', l.ms.toFixed(0), 'ms');
let ms = 0; for (let f = 0; f < 300; f++) ms += tell({ type: 'tick', keys: f > 100 && f < 110 ? 4 : 0, frames: 1, sampled: true }).ms; console.log('tick', (ms / 300).toFixed(2), 'ms a frame');
const q = tell({ type: 'ask', kind: 'pixel', x: 60, y: 50, f: 300 }); console.log('ask', q.got.type, q.got.said.end.kind, q.got.said.steps.length, 'steps', q.ms.toFixed(0), 'ms'); const th = tell({ type: 'thread', id: q.got.id }); console.log('thread', th.got.legs.length, 'legs', th.got.gates, 'gates', th.ms.toFixed(0), 'ms');
const v = tell({ type: 'visit', c: q.got.said.steps[0].c, id: 1 }); console.log('visit', v.got.asm, v.got.moved, 'nets moved', v.ms.toFixed(0), 'ms'); const w = tell({ type: 'wave', c: q.got.said.steps[0].c, id: 2 }); console.log('wave', w.got.nets.length, 'switches', w.got.wrong, 'wrong', w.ms.toFixed(0), 'ms'); console.log('refused', tell({ type: 'load', src: 'int main() { x = 1; }' }).got.message);
process.exit(bad ? 1 : 0);
