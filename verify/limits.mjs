// The compiler knows a part of C. What it does not know it must refuse with a clear message, and
// what it does accept must mean what C says it means. usage: node verify/limits.mjs
import { compileC } from '../src/cc.js';
import { machine, load, runToWait, EXIT } from './board.mjs';
const main = (body) => `int out; enum { A, B = 7, C };\nint main() {\n  ${body}\n  return 0;\n}`;
const REFUSED = [
  ['struct P { int x; };', 1, /'struct' is not supported/], ['union U { int x; };', 1, /'union' is not supported/], ['typedef int T;', 1, /'typedef' is not supported/], ['float f;', 1, /'float' is not supported/], [main('double d;'), 3, /'double' is not supported/],
  [main('switch (out) { }'), 3, /'switch' is not supported/], [main('goto end;'), 3, /'goto' is not supported/], ['#define SQ(x) ((x) * (x))', 1, /macros with parameters/], ['\n#if 1\n#endif', 2, /unknown directive/],
  ['long long a;', 1, /at most 32 bits/], [main('out = 5LL;'), 3, /at most 32 bits/], [main('out = 4294967296;'), 3, /at most 32 bits/], [main('out = 3000000000;'), 3, /write 3000000000u/], [main('out = 1.5;'), 3, /fraction/], [main('out = 089;'), 3, /bad number/], [main('out = 12ab;'), 3, /bad number/],
  [main("out = 'ab';"), 3, /one character/], [main("out = '';"), 3, /one character/], [main('out = missing;'), 3, /missing/], [main('out = missing(1);'), 3, /no function called 'missing'/], [main('out = 1'), 3, /expected ';'/], [main('enum { A };'), 3, /'enum' belongs outside/], ['int out;\nint f(int a, int b, int c, int d, int e, int g, int h, int i, int j) { return j; }\nint main() { return f(1, 2, 3, 4, 5, 6, 7, 8, 9); }', 0, /more than 8/],
];
const MEANS = [
  ['out = 010 + 0x10 + 0b101;', 29], ['out = 0;', 0], ['out = 3000000000u / 2;', 1500000000], ['out = 0xffffffff == -1;', 1], ['out = -7 / 2 * 10 + -7 % 3;', -31], ['unsigned a = -7; out = a / 2;', 2147483644], ['out = -7 >> 1;', -4], ['out = 0x80000000 >> 31;', 1], ['char c = 300; out = c;', 44], ['signed char c = 200; out = c;', -56], ['short s = 40000; out = s;', -25536], ['unsigned short s = 70000; out = s;', 4464],
  ["out = 'A' + '\\n';", 75], ['char *s = "chip"; while (s[out]) out++;', 4], ['out = 1 ? 2 : 3, 4;', 2], ['out = 5 & 3 == 3;', 1], ['out = 1 << 2 + 1;', 8], ['int i = 3; out = i++ + 10; out = out * 10 + i;', 134], ['int a[3][4]; a[2][3] = 9; int *p = a[2]; out = p[3] + (int)sizeof(int);', 13], ['out = A + B + C;', 15], ['out = -1 > 1u;', 1], ['out = !5 || ~0 && -1;', 1], ['do out += 3; while (out < 10);', 12], ['for (int i = 0; i < 9; i++) { if (i == 2) continue; if (i == 5) break; out += i; }', 8],
];
let bad = 0; const wrong = (...a) => { bad++; console.log('WRONG', ...a); };
for (const [src, line, want] of REFUSED) try { compileC(src.includes('main') ? src : `${src}\nint main() { return 0; }`); wrong('accepted:', src); } catch (e) { if (!want.test(e.message) || (line && e.line !== line)) wrong(`line ${e.line}: ${e.message}\n  for ${src}`); }
const m = machine(); for (const [body, want] of MEANS) for (const optimize of [true, false]) try { const p = compileC(main(body), { optimize }); load(m, p); const e = runToWait(m, 1e6), got = m.ram32[p.vars.find((v) => v.name === 'out').at >> 2] | 0; if (e !== EXIT.WAIT || got !== (want | 0)) wrong(`${body} gives ${got}, not ${want} (optimize ${optimize})`); } catch (e) { wrong(body, e.message); }
console.log(`${REFUSED.length} programs to refuse, ${MEANS.length} small ones to run twice, ${bad} wrong`); process.exit(bad ? 1 : 0);
