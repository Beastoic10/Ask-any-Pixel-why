// Plays random games and asks why about random pixels. Every answer that names a key press is
// tested by replaying the game without it; presses that turn out not to matter are cleared and
// the engine looks again. This counts how the answers end up. usage: told.mjs program seed games [-v]
import { readFileSync } from 'node:fs';
import { compileC, MAP } from '../src/cc.js';
import { History } from '../src/history.js';
import { Why } from '../src/why.js';
import { Teller } from '../src/tell.js';
import { colorName } from '../src/palette.js';
import { machine } from './board.mjs';
const [, , name = 'snake', seedA = '1', games = '6', verbose] = process.argv, prog = compileC(readFileSync(`programs/${name}.c`, 'utf8')); let s = Number(seedA) * 7919 + 13; const rnd = (n) => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return (s >>> 8) % n; };
const ends = {}, n = { asked: 0, keyed: 0, changed: 0, far: 0, together: 0, undecided: 0, cleared: 0, other: 0, none: 0, otherSame: 0, found: 0, rolled: 0 }, t0 = performance.now(); let ms = 0, slowest = 0, control = 0, controls = 0;
for (let g = 0; g < Number(games) && performance.now() - t0 < 45000; g++) {
  const h = new History(machine, prog); let held = 0, left = 0; const N = name === 'maze' || name === 'life' ? 150 : 400 + rnd(300);
  // now and then two keys are down at once, as when fingers roll from one to the next
  for (let f = 0; f < N; f++) { if (left-- <= 0) { held = rnd(3) ? (held && !rnd(3) ? held | 1 << rnd(4) : 0) : 1 << rnd(4); if (held & held - 1) n.rolled++; left = held ? 3 + rnd(12) : 10 + rnd(50); } h.advance(held); }
  const why = new Why(h), tell = new Teller(why), T = h.now, shown = h.live.ram.slice(MAP.SCREEN, MAP.SCREEN + 12288), common = {}; for (const c of shown) common[c] = (common[c] || 0) + 1;
  for (let q = 0; q < 14; q++) {
    // every colour on the screen is equally likely to be asked about
    const list = Object.keys(common), want = Number(list[rnd(list.length)]); let a = rnd(12288); while (shown[a] !== want) a = (a + 1) % 12288; const addr = MAP.SCREEN + a, t1 = performance.now(), { ans, said } = tell.answer((how) => why.askMemory(addr, 1, T, how), { T, addr, size: 1 }), d = performance.now() - t1; ms += d; slowest = Math.max(slowest, d); n.asked++;
    ends[said.end.kind] = (ends[said.end.kind] || 0) + 1; const w = said.without; if (said.cleared) n.cleared++; if (said.end.key) { n.keyed++; if (!w) n.far++; else if (!w.same) { n.changed++; const b = rnd(12288); controls++; if (w.screen[b] !== shown[b]) control++; } if (said.together) n.together++; if (said.undecided) n.undecided++; }
    // and the other way round: where no press is named, leave out every press there was
    else { const g = tell.control(said); let z; do z = g.next(); while (!z.done); z = z.value; n.other++; if (!z) n.none++; else if (z.same) n.otherSame++; else { said.missed = true; if (z.press) n.found++; } }
    if (verbose && (verbose === '-c' ? said.cleared || said.together || said.undecided : verbose === '-m' ? said.missed : q < 3 && g < 2)) { console.log(`\n(${a & 127}, ${a >> 7}) is ${colorName(shown[a])}: ${said.end.kind}${said.end.key ? ` ${said.end.key}, ${said.end.ago.toFixed(1)} s ago` : ''}${said.cleared ? `  CLEARED ${said.cleared.map((c) => `${c.key} ${c.ago.toFixed(1)}`)}` : ''}${said.together ? ' TOGETHER ' + said.together : ''}${said.undecided ? ' UNDECIDED' : ''}  [${ans.tries} steps, ${d.toFixed(0)} ms]`); for (const x of said.steps) console.log(`   ${x.ago.toFixed(1).padStart(5)} s  ${x.say}${x.times > 1 ? ` (x${x.times})` : ''}${x.note ? `  "${x.note}"` : ''}\n           ${x.line}: ${x.code}   ${x.reads.map((r) => `${r.text}=${r.val}${r.main ? '*' : ''}`).join(', ')}${x.test ? `\n           because ${x.test.code} was ${x.test.truth}: ${x.test.reads.map((r) => `${r.text}=${r.val}${r.main ? '*' : ''}`).join(', ')}` : ''}`); }
  }
}
console.log(`${name} seed ${seedA}: ${n.asked} questions, ends ${JSON.stringify(ends)}. ${n.keyed} name a key press: ${n.changed} change without it, ${n.together} only together with others, ${n.undecided} undecided, ${n.far} too far back. ${n.cleared} first suspected a press that was then cleared. ${n.other} name no press: ${n.none} had no presses to leave out, ${n.otherSame} stay the same without all of them, ${n.found} change without one single press, ${n.other - n.none - n.otherSame - n.found} only without several. Random pixel changes: ${control} of ${controls}. ${(ms / n.asked).toFixed(0)} ms each, slowest ${slowest.toFixed(0)}`);
