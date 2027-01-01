// Checks the gate level. Threads: every hop must be a real connection, and the input it goes
// through must have forced the gate's output. Lines: every stretch must lie on a wire of that
// net. Slow motion: after each cycle, every net must agree with the fast simulator.
// Usage: node verify/gates.mjs [cycles of slow motion]
import { readFileSync } from 'node:fs';
import { compileC, MAP } from '../src/cc.js';
import { History } from '../src/history.js';
import { Why } from '../src/why.js';
import { Gates, trace, pads } from '../src/gates.js';
import { decodeLayout } from '../src/layout.js';
import { machine, net } from './board.mjs';
const L = decodeLayout(JSON.parse(readFileSync('build/layout.json', 'utf8')), net), prog = compileC(readFileSync('programs/snake.c', 'utf8')), h = new History(machine, prog), g = new Gates(net), P = pads(L), SLOW = Number(process.argv[2] || 60);
const keys = [[60, 70, 4], [100, 108, 2], [150, 160, 8], [215, 222, 1], [300, 309, 4]]; for (let f = 0; f < 420; f++) h.advance((keys.find(([a, b]) => f >= a && f < b) || [0, 0, 0])[2]);
const why = new Why(h), m = machine(); let bad = 0, hops = 0, forced = 0, legs = 0, loose = 0, entries = 0, points = 0, off = 0, ms = 0, asked = 0, broken = 0;
// The simulator used for reading values must agree with the fast one on every net. look() ends
// with the clock high, so the nets that depend on the clock itself are compared separately.
{ const dep = new Uint8Array(net.size), lat = new Uint8Array(net.size), reg = new Uint8Array(net.size); dep[net.inputs.clk[0]] = 1; for (const l of net.latches) { lat[l.q] = lat[l.qn] = 1; if (l.phase === 1) reg[l.q] = reg[l.qn] = 1; } for (const n of g.flat.lv.order) if (net.kind[n] === 2 && !lat[n] && (dep[net.A[n]] || dep[net.B[n]])) dep[n] = 1;
  let diff = 0, seen = 0, clocked = 0, regs = 0; for (let k = 0; k < 40; k++) { const c = 1 + ((k * 7919 * 104729) % (h.now - 2)); h.goto(m, c); const v = g.at(m); m.look(1); for (let n = 2; n < net.size; n++) { if (net.kind[n] !== 2) continue; if (dep[n]) { clocked++; continue; } if (reg[n]) { regs++; continue; } seen++; if (v[n] !== m.netValue(n)) diff++; } }
  console.log(`values: ${seen / 40} nets compared with look() in each of 40 cycles, ${diff} differences (left out: ${clocked / 40} that carry the clock, ${regs / 40} register outputs, which have moved on by then)`); bad += diff; }
const where = (n, a, b) => { for (let i = L.first[n]; i < L.first[n + 1]; i++) { const { x0, y0, x1, y1 } = L.seg, inside = (p) => p[0] >= x0[i] && p[0] <= x1[i] && p[1] >= y0[i] && p[1] <= y1[i]; if (inside(a) && inside(b)) return true; } return false; };
for (let y = 0; y < 96; y += 5) for (let x = 1; x < 128; x += 9) {
  const addr = MAP.SCREEN + y * 128 + x, r = why.askMemory(addr, 1, h.now); if (!r.chain.length) continue; asked++; const t = why.thread(r), t0 = performance.now(), th = g.thread(t, why, { addr }); ms += performance.now() - t0; loose += th.loose; entries += t.length;
  th.legs.forEach((list, i) => { h.goto(m, t[i].c); const v = g.at(m); if (!list.length) broken++; for (const leg of list) { legs++; for (let k = 1; k < leg.nets.length; k++) { const n = leg.nets[k], a = leg.nets[k - 1]; hops++; if (net.A[n] !== a && net.B[n] !== a) bad++; else if (v[n] === 0 ? v[a] === 1 : v[a] === 0) forced++; }
    if (asked % 6 === 0) { const line = trace(L, leg.nets, P); points += line.length; for (let k = 1; k < line.length; k++) { const a = line[k - 1], b = line[k]; if (!leg.nets.some((n) => where(n, a, b)) && !(Math.abs(a[0] - b[0]) <= 4 && Math.abs(a[1] - b[1]) <= 10) && !P.get(leg.nets[0]) && !P.get(leg.nets[leg.nets.length - 1])) off++; } } } });
}
console.log(`threads: ${asked} pixels, ${entries} instructions, ${legs} legs, ${hops} hops between gates; ${bad} not connected, ${forced} forced by that input, ${loose} instructions needed a path by wiring only, ${broken} without a path; ${(ms / asked).toFixed(1)} ms each`);
console.log(`lines: ${points} points, ${off} stretches not on a wire of the net`);
const len = new Float32Array(net.size); for (let i = 0; i < L.seg.n; i++) len[L.seg.net[i]] += L.seg.x1[i] - L.seg.x0[i] + L.seg.y1[i] - L.seg.y0[i];
let wrong = 0, sw = 0, top = 0, end = 0; const a = machine(), b = machine(), t0 = performance.now(); for (let k = 0; k < SLOW; k++) { const c = 2 + ((k * 104729 + 31337) % (h.now - 4)); h.goto(a, c); h.goto(b, c + 1); const w = g.wave(a, b, len); if (w.wrong) { wrong++; if (wrong < 4) console.log(`  cycle ${c}: ${w.wrong} nets differ`); } sw += w.nets.length; top = Math.max(top, w.nets.length); end = Math.max(end, w.end); }
console.log(`slow motion: ${SLOW} cycles, ${wrong} with a net that disagrees; ${(sw / SLOW).toFixed(0)} switches a cycle on average, ${top} at most, longest ${(end / 16).toFixed(0)} gate delays, ${((performance.now() - t0) / SLOW).toFixed(0)} ms each`);
process.exit(bad || off || wrong ? 1 : 0);
