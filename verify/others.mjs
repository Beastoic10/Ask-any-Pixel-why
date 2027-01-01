// Prints answers for a program without a player in it, such as Life or Mandelbrot, or for any
// program and a few random pixels. usage: others.mjs program frames questions [key frame]
import { readFileSync } from 'node:fs';
import { compileC, MAP } from '../src/cc.js';
import { History } from '../src/history.js';
import { Why } from '../src/why.js';
import { Teller } from '../src/tell.js';
import { colorName } from '../src/palette.js';
import { machine } from './board.mjs';
const [, , name, frames, count, key = '0', when = '0'] = process.argv, prog = compileC(readFileSync(`programs/${name}.c`, 'utf8')), h = new History(machine, prog); for (let f = 0; f < +frames; f++) h.advance(+key && f >= +when && f < +when + 8 ? +key : 0);
const why = new Why(h), tell = new Teller(why), T = h.now, shown = h.live.ram.slice(MAP.SCREEN, MAP.SCREEN + 12288); let s = 77; const rnd = (n) => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return (s >>> 8) % n; }, colors = [...new Set(shown)]; let ms = 0; const all = (g) => { let r; do r = g.next(); while (!r.done); return r.value; };
for (let q = 0; q < +count; q++) {
  const want = colors[q % colors.length]; let a = rnd(12288); while (shown[a] !== want) a = (a + 1) % 12288; const addr = MAP.SCREEN + a, t = performance.now(), { ans, said } = tell.answer((how) => why.askMemory(addr, 1, T, how), { T, addr, size: 1 }), d = performance.now() - t, t1 = performance.now(), c = all(tell.control(said)); ms += d;
  console.log(`\n(${a & 127}, ${a >> 7}) ${colorName(want)}: ${said.end.kind}${said.end.key ? ' ' + said.end.key : ''}  [${ans.tries} steps, ${d.toFixed(0)} ms]${c ? `  control ${c.press ? `${c.press.key} ${c.press.ago.toFixed(1)} s ago: ${colorName(c.was & 255)} -> ${colorName(c.is & 255)}` : c.same ? `same without ${c.count}` : `differs without all ${c.count}`}, ${(performance.now() - t1).toFixed(0)} ms` : ''}`);
  for (const x of said.steps) console.log(`   ${x.ago.toFixed(1).padStart(5)} s  ${x.say}${x.times > 1 ? ` (x${x.times})` : ''}${x.note ? `  "${x.note}"` : ''}   ${x.reads.map((r) => `${r.text}=${r.val}${r.main ? '*' : ''}`).join(', ')}${x.test ? `\n           because ${x.test.code} was ${x.test.truth}: ${x.test.reads.map((r) => `${r.text}=${r.val}${r.main ? '*' : ''}`).join(', ')}` : ''}`);
}
console.log(`\n${(ms / +count).toFixed(0)} ms a question`);
