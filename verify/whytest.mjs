import { readFileSync } from 'node:fs';
import { compileC, MAP } from '../src/cc.js';
import { colorName } from '../src/palette.js';
import { History } from '../src/history.js';
import { Why } from '../src/why.js';
import { machine } from './board.mjs';
const prog = compileC(readFileSync(process.argv[2] || 'programs/snake.c', 'utf8')), h = new History(machine, prog), KEY = { 1: 'left', 2: 'right', 4: 'up', 8: 'down' };
// a short human game: a few key presses, then hands off
const script = [[60, 70, 4], [100, 108, 2], [150, 160, 8], [215, 222, 1], [300, 309, 4]]; const t0 = performance.now();
for (let f = 0; f < Number(process.argv[3] || 420); f++) h.advance((script.find(([a, b]) => f >= a && f < b) || [0, 0, 0])[2]); console.log(`${h.end} frames in ${(performance.now() - t0).toFixed(0)} ms, history ${(h.bytes / 1024).toFixed(0)} KB`);
const why = new Why(h), T = h.now, scr = (x, y) => h.live.ram[MAP.SCREEN + y * 128 + x];
const show = (name, r) => { console.log(`\n== ${name}   (${r.tries} steps looked at, ${r.ms?.toFixed(0)} ms)`); for (const s of r.chain) { const st = prog.stmts[s.st], ago = ((h.end - 1 - h.frameOf(s.c)) / 60).toFixed(1), line = prog.src.slice(st.s, st.e).replace(/\s+/g, ' '); console.log(`  -${ago}s ${prog.fns[s.f].name}:${st.line} [${s.kind}] ${line}   ${s.reads.map((q) => `${q.text}=${q.val}${s.next?.read === q ? '*' : ''}`).join(' ')}${s.kind === 'if' ? ' -> ' + s.truth : ''}${s.next?.ctl ? '   (because of ' + s.next.ctl + ')' : ''}`); } const e = r.end; console.log('  END', e.end, e.end === 'keys' && e.val ? `you pressed ${KEY[e.bit]} ${((h.end - 1 - e.down) / 60).toFixed(1)} s ago` : e.end === 'keys' ? 'no key was down' : ''); };
const find = (v) => { for (let y = 8; y < 96; y++) for (let x = 0; x < 128; x++) if (scr(x, y) === v) return [x, y]; return null; };
for (const [name, v] of [['head', 0x6c], ['body', 0x68], ['food', 0x1a], ['wall', 0x06], ['floor', 0x02]]) { const q = find(v); if (q) show(`${name} pixel ${q} is ${colorName(scr(...q))}`, why.askMemory(MAP.SCREEN + q[1] * 128 + q[0], 1, T)); }
{ let q = null; for (let x = 122; x < 125 && !q; x++) for (let y = 1; y < 6; y++) if (scr(x, y) === 13) { q = [x, y]; break; } show(`score pixel ${q}`, why.askMemory(MAP.SCREEN + q[1] * 128 + q[0], 1, T)); }
for (const n of ['dx', 'score', 'fx']) { const v = prog.vars.find((x) => x.name === n); show(`variable ${n}`, why.askMemory(v.at, 4, T)); }
