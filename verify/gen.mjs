// Random C programs that always terminate and never do anything C leaves undefined.
export function generate(seed) {
  let s = (seed * 2654435761 + 12345) >>> 0 || 1; const r = (n) => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s % n; }, pick = (a) => a[r(a.length)];
  const num = () => pick([() => r(10), () => r(256), () => -r(100), () => r(65536), () => (r(2 ** 31)) | 0, () => 1 << r(31), () => 0, () => 1, () => -1])();
  const lit = (n) => (n === -2147483648 ? '(-2147483647 - 1)' : n < 0 ? `(${n})` : String(n));
  const G = ['g0', 'g1', 'g2'], U = ['u0', 'u1'], B = ['b0'], S = ['s0'];
  let vars = [];
  const leaf = () => pick([() => lit(num()), () => pick([...G, ...U, ...B, ...S]), () => (vars.length ? pick(vars) : lit(num())), () => (vars.length ? pick(vars) : pick(G)), () => `ia[${pick([r(16), idx()])}]`, () => `ba[${idx(31)}]`, () => `sa[${idx(7)}]`, () => `m2[${idx(3)}][${idx(7)}]`, () => `ktab[${idx(7)}]`])();
  const idx = (m = 15) => (r(2) ? r(m + 1) : `(${vars.length ? pick(vars) : pick(G)} & ${m})`);
  const ex = (d) => {
    if (d <= 0) return leaf();
    return pick([
      () => `(${ex(d - 1)} ${pick(['+', '-', '*', '&', '|', '^'])} ${ex(d - 1)})`, () => `(${ex(d - 1)} ${pick(['+', '-', '*', '&', '|', '^'])} ${ex(d - 1)})`, () => `(${ex(d - 1)} ${pick(['+', '-', '*'])} ${lit(num())})`,
      () => `(${ex(d - 1)} ${pick(['<<', '>>'])} ${r(2) ? r(32) : `(${ex(d - 2)} & 31)`})`, () => `(${ex(d - 1)} ${pick(['==', '!=', '<', '>', '<=', '>='])} ${ex(d - 1)})`,
      () => `(${ex(d - 1)} ${pick(['&&', '||'])} ${ex(d - 1)})`, () => `(${pick(['-', '~', '!'])}${ex(d - 1)})`, () => `(${ex(d - 1)} ? ${ex(d - 1)} : ${ex(d - 1)})`,
      () => `(${ex(d - 1)} ${pick(['/', '%'])} ${pick([2, 3, 5, 7, 8, 10, 16, 100, 1000, 641, 65535, 12345, 1073741824])}${r(3) ? '' : 'u'})`, () => `(${ex(d - 1)} ${pick(['/', '%'])} ((${ex(d - 2)} & 1023) + 1))`,
      () => `((${pick(['byte', 'short', 'int', 'unsigned', 'signed char', 'unsigned short'])})${ex(d - 1)})`,
    ])();
  };
  const lhs = () => pick([() => pick([...G, ...U, ...B, ...S]), () => (vars.length ? pick(vars.filter((v) => v[0] !== 'i')) || 'g0' : 'g1'), () => `ia[${idx()}]`, () => `ba[${idx(31)}]`, () => `sa[${idx(7)}]`, () => `m2[${idx(3)}][${idx(7)}]`])();
  let loop = 0;
  const st = (d, inLoop, fns) => pick([
    () => `${lhs()} = ${ex(3)};`, () => `${lhs()} = ${ex(2)};`, () => `${lhs()} ${pick(['+=', '-=', '^=', '|=', '&=', '*='])} ${ex(2)};`, () => `${pick([...G, ...U, ...B, ...S])}${pick(['++', '--'])};`,
    () => (d > 0 ? `if (${ex(2)}) { ${body(d - 1, inLoop, fns)} }${r(2) ? ` else { ${body(d - 1, inLoop, fns)} }` : ''}` : `g1 ^= ${ex(1)};`),
    () => { if (d <= 0) return `u0 += ${ex(1)};`; const v = 'i' + loop++; vars.push(v); const t = `for (int ${v} = 0; ${v} < ${1 + r(9)}; ${v}++) { ${body(d - 1, true, fns)} }`; vars = vars.filter((x) => x !== v); return t; },
    () => { if (d <= 0) return `b0 = ${ex(1)};`; const v = 'i' + loop++; vars.push(v); const t = `{ int ${v} = ${1 + r(7)}; while (${v} > 0) { ${v}--; ${body(d - 1, true, fns)} } }`; vars = vars.filter((x) => x !== v); return t; },
    () => (inLoop && r(3) === 0 ? `if (${ex(1)}) ${pick(['break', 'continue'])};` : `s0 = ${ex(2)};`),
    () => (fns.length ? (() => { const f = pick(fns); return `${lhs()} = ${f.n}(${f.p.map(() => ex(1)).join(', ')});`; })() : `g2 = ${ex(2)};`),
    () => `swap(&${pick(['g0', 'g1'])}, &ia[${idx()}]);`, () => `{ int *p = ia + ${r(8)}; p[${r(8)}] ${pick(['=', '+=', '^='])} ${ex(1)}; *p++ = ${ex(1)}; *p -= ${ex(1)}; }`,
  ])();
  const body = (d, l, f) => { const n = 1 + r(3); let o = '', keep = vars.slice(); for (let i = 0; i < n; i++) { if (r(4) === 0) { const v = 'v' + loop++; o += `${pick(['int', 'int', 'unsigned', 'byte', 'short'])} ${v} = ${ex(2)}; `; vars.push(v); } o += st(d, l, f) + ' '; } vars = keep; return o; };
  let src = 'int g0, g1 = 7, g2 = -3; unsigned u0 = 5, u1; byte b0 = 200; short s0 = -5;\nint ia[16] = {1, -2, 3, 40000}; byte ba[32] = "hello, gates"; short sa[8] = {-1, 2, -300}; int m2[4][8] = {{1, 2}, {3}, {-4, 5, 6}};\nconst int ktab[8] = {3, 1, 4, 1, 5, 9, 2, 6}; unsigned out;\nvoid swap(int *a, int *b) { int t = *a; *a = *b; *b = t; }\n';
  const fns = [];
  for (let k = 0; k < 3; k++) { const p = [...Array(1 + r(5)).keys()].map((i) => 'p' + i); vars = p.slice(); const ty = pick(['int', 'int', 'unsigned', 'byte', 'short']); src += `${ty} f${k}(${p.map((x) => pick(['int', 'int', 'byte', 'unsigned', 'short']) + ' ' + x).join(', ')}) { ${body(2, false, fns)} ${r(2) ? `if (${ex(1)}) return ${ex(2)}; ` : ''}return ${ex(2)}; }\n`; fns.push({ n: 'f' + k, p }); }
  vars = [];
  src += `void body() { ${body(3, false, fns)} ${body(3, false, fns)} ${body(3, false, fns)} }\nvoid mix(unsigned x) { out = (out ^ x) * 16777619u; out ^= out >> 13; }\nvoid sum() { mix(g0); mix(g1); mix(g2); mix(u0); mix(u1); mix(b0); mix(s0); for (int i = 0; i < 16; i++) mix(ia[i]); for (int i = 0; i < 32; i++) mix(ba[i]); for (int i = 0; i < 8; i++) mix(sa[i]); for (int i = 0; i < 4; i++) for (int j = 0; j < 8; j++) mix(m2[i][j]); }\n`;
  return src;
}
