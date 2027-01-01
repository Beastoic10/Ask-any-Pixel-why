// Checks the "why" engine on random programs, compiled with and without the optimiser.
//  1. Steps: at random moments, take the step the engine reports (this statement ran, and these
//     variables had these values), evaluate the statement again from the source text with nothing
//     but those values, and compare with what the chip really produced.
//  2. Writers: scan the whole run forwards, noting who wrote each register and byte last, and
//     compare with the engine, which searches backwards through the recording.
//  3. Origins: the step a value is said to come from must have produced exactly that value.
//     A variable cannot have two values within one statement; if the engine reports two, it has
//     mixed in another run of the same statement (calls and ++ aside), which counts as an error.
//  4. Branches: the way the chip went must follow from the two values the engine reports.
// Usage: node verify/whyfuzz.mjs seed programs samples
import { compileC } from '../src/cc.js';
import { History } from '../src/history.js';
import { Why } from '../src/why.js';
import { machine } from './board.mjs';
import { generate } from './gen.mjs';
const seed0 = Number(process.argv[2] || 1), N = Number(process.argv[3] || 40), K = Number(process.argv[4] || 200);
const conv = (v, t) => (!t || t.k !== 'int' || t.size === 4 ? v | 0 : t.s ? (v << (32 - 8 * t.size)) >> (32 - 8 * t.size) : v & (2 ** (8 * t.size) - 1)), uns = (t) => t?.k === 'int' && t.size === 4 && !t.s;
class Missing extends Error {}
function evaluate(e, src, env, arrays) {
  const leaf = (x) => { const t = src.slice(x.s, x.e); if (x.t === 'id' && arrays.has(t)) { const q = arrays.get(t); return { v: q.at, u: false, p: q.t.of.size }; } if (!env.has(t)) throw new Missing(t); const v = env.get(t); if (v === null) throw new Missing('two values for ' + t); return { v, u: uns(x.ty), p: x.ty?.k === 'ptr' ? x.ty.to.size : x.ty?.k === 'arr' ? x.ty.of.size : 0 }; };
  const go = (x) => {
    switch (x.t) {
      case 'num': return { v: x.v, u: !!x.uns };
      case 'id': case 'idx': case 'deref': case 'call': return leaf(x);
      case 'cast': { const a = go(x.a); return { v: conv(a.v, x.to), u: uns(x.to) }; }
      case 'un': { const a = go(x.a); return x.op === '!' ? { v: +!a.v, u: false } : { v: (x.op === '-' ? -a.v : x.op === '~' ? ~a.v : a.v) | 0, u: a.u }; }
      case 'cond': { const t = typeU(x.a) || typeU(x.b), r = go(go(x.c).v ? x.a : x.b); return { v: r.v, u: t }; }
      case 'bin': {
        if (x.op === '&&') return { v: +(!!go(x.a).v && !!go(x.b).v), u: false }; if (x.op === '||') return { v: +(!!go(x.a).v || !!go(x.b).v), u: false };
        return arith(x.op, go(x.a), go(x.b));
      }
    } throw new Missing('unsupported ' + x.t);
  };
  const typeU = (x) => (x.t === 'num' ? !!x.uns : x.t === 'cast' ? uns(x.to) : x.t === 'un' ? x.op !== '!' && typeU(x.a) : x.t === 'cond' ? typeU(x.a) || typeU(x.b) : x.t === 'bin' ? (['<<', '>>'].includes(x.op) ? typeU(x.a) : ['+', '-', '*', '/', '%', '&', '|', '^'].includes(x.op) && (typeU(x.a) || typeU(x.b))) : uns(x.ty));
  const arith = (op, a, b) => {
    if ((op === '+' || op === '-') && (a.p || b.p)) { const z = a.p || b.p; if (a.p && b.p) return { v: ((a.v - b.v) / z) | 0, u: false }; const x = a.p ? a.v : Math.imul(a.v, z), y = a.p ? Math.imul(b.v, z) : b.v; return { v: (op === '+' ? x + y : x - y) | 0, u: false, p: z }; }
    const u = op === '<<' || op === '>>' ? a.u : a.u || b.u, x = BigInt(u ? a.v >>> 0 : a.v), y = BigInt(u ? b.v >>> 0 : b.v), w = (q) => ({ v: Number(BigInt.asIntN(32, q)), u }), t = (q) => ({ v: +q, u: false });
    switch (op) { case '+': return w(x + y); case '-': return w(x - y); case '*': return w(x * y); case '/': if (!y) throw new Missing('/0'); return w(x / y); case '%': if (!y) throw new Missing('%0'); return w(x % y); case '&': return w(x & y); case '|': return w(x | y); case '^': return w(x ^ y); case '<<': return w(x << BigInt(b.v & 31)); case '>>': return w(x >> BigInt(b.v & 31)); case '==': return t(x === y); case '!=': return t(x !== y); case '<': return t(x < y); case '>': return t(x > y); case '<=': return t(x <= y); case '>=': return t(x >= y); }
    throw new Missing(op);
  };
  if (e.t === 'asg') { const r = e.op ? arith(e.op, leaf(e.a), go(e.b)) : go(e.b); return conv(r.v, e.a.ty); }
  if (e.t === 'pre' || e.t === 'post') return conv(arith(e.op, leaf(e.a), { v: 1, u: false }).v, e.a.ty);
  return go(e).v;
}
const tally = () => ({ twice: 0, steps: 0, wrong: 0, missing: 0, writers: 0, writersWrong: 0, origins: 0, originsWrong: 0, branches: 0, branchesWrong: 0 }), total = { true: tally(), false: tally() }, shown = [], lost = new Map();
const narrow = (v, i) => (i.name === 'lb' || i.name === 'sb' ? (v << 24) >> 24 : i.name === 'lbu' ? v & 255 : i.name === 'lh' || i.name === 'sh' ? (v << 16) >> 16 : i.name === 'lhu' ? v & 65535 : v | 0), say = (x) => { if (shown.length < 8) shown.push(x); };
for (let i = 0; i < N; i++) for (const optimize of [true, false]) {
  const src = generate(seed0 * 100003 + i) + 'int main() { body(); sum(); return 0; }', p = compileC(src, { optimize }), h = new History(machine, p), arrays = new Map(p.vars.filter((v) => v.t?.k === 'arr').map((v) => [v.name, v])), T = total[optimize], tag = `program ${i}${optimize ? '' : ' (not optimised)'}`; for (let f = 0; f < 6 && (!f || h.frame(h.end - 1).exit === 0); f++) h.advance(0); const w = new Why(h), last = h.frame(h.end - 1).end - 1;
  let s = seed0 * 7919 + i; const rand = (n) => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return (s >>> 4) % n; };
  // 2. who wrote what last, found by a plain forward scan
  const picks = [...Array(K)].map(() => 1 + rand(last)).sort((a, b) => a - b), regW = new Uint32Array(32), memW = new Uint32Array(0x20000); let at = 0;
  for (let f = h.first; f < h.end && at < picks.length; f++) { const t = h.trace(f); for (let c = t.start; c < t.start + t.n; c++) {
    for (; at < picks.length && picks[at] === c; at++) { const r = 1 + rand(31), a = 4 * (rand(0x1ff00) >> 2), b = p.dataAt + rand(600), sp = (w.regVal(2, c) + 4 * rand(24)) & 0x1fffc; T.writers += 4; const got = [w.lastReg(r, c), w.lastMem(a, 4, c), w.lastMem(b, 1, c), w.lastMem(sp, 4, c)], want = [regW[r], Math.max(...memW.subarray(a, a + 4)), memW[b], Math.max(...memW.subarray(sp, sp + 4))]; got.forEach((g, k) => { if (g !== want[k]) { T.writersWrong++; say(`${tag} cycle ${c}: last writer ${['of x' + r, 'at ' + a, 'at ' + b, 'at ' + sp][k]} is ${want[k]}, engine says ${g}`); } }); }
    const j = (c - t.start) * 4, d = h.rdOf[t.row[j] >> 2], st = t.row[j + 3] & 15; if (d) regW[d] = c; if (st) { const n = st === 15 ? 4 : st === 3 || st === 12 ? 2 : 1; for (let q = 0; q < n; q++) memW[t.row[j + 1] + q] = c; } } }
  for (let k = 0, got = 0; k < K * 8 && got < K; k++) {
    const c = 1 + rand(last - 1), e = w.ev(c), d = e.d; if (!d || d.rt || d.plumb || !d.st || !(e.strobe || d.vn || d.branch) || p.fns[d.f].runtime) continue; got++;
    if (d.branch && e.i.imm !== 4) { T.branches++; if (w.jumped(e) !== w.compares(e)) { T.branchesWrong++; say(`${tag} cycle ${c}: the branch went the other way`); } }
    const st = w.step(c), node = p.nodes[d.n], env = new Map(); if (!node) continue; for (const r of st.reads) { const t = r.text; env.set(t, env.has(t) && env.get(t) !== r.val ? null : r.val); }
    // 3. the value a step read is the value its origin made
    for (const r of st.reads) { const o = w.origin(r); if (!o.step) continue; T.origins++; const q = w.ev(o.step), v = o.arg >= 0 ? w.regVal(10 + o.arg, o.step) : q.val, l = r.load ? w.ev(r.load).i : null, ok = l ? narrow(v, l) === narrow(r.val, l) : v === r.val || narrow(v, q.i) === r.val || (q.i.name === 'sb' && (v & 255) === r.val) || (q.i.name === 'sh' && (v & 65535) === r.val); if (!ok) { T.originsWrong++; say(`${tag} cycle ${c}: ${r.text}=${r.val} is said to come from cycle ${o.step}, which made ${v}`); } }
    // 1. the statement, evaluated again
    let v; try { v = evaluate(node, src, env, arrays); } catch (x) { if (!(x instanceof Missing)) throw x; T.missing++; if (/^two values/.test(x.message) && !/\bf\d\(|\+\+|--/.test(src.slice(node.s, node.e))) { T.twice++; say(`${tag} cycle ${c}: ${x.message} in ${src.slice(node.s, node.e)}  reads ${st.reads.map((r) => r.text + '=' + r.val).join(', ')}`); } const m = (optimize ? '' : 'not optimised: ') + x.message.replace(/[0-9]+/g, 'N'); lost.set(m, (lost.get(m) || 0) + 1); continue; }
    const s1 = p.stmts[d.st]; if (s1.k === 'decl' && s1.d.init?.id === d.n) v = conv(v, s1.d.ty);
    const size = w.sizeOf(e) * 8, m = e.strobe && size < 32 ? 2 ** size - 1 : -1, ok = st.kind === 'if' ? !!v === st.truth : (v & m) === (st.val & m);
    if (ok) T.steps++; else { T.wrong++; say(`${tag} cycle ${c} [${st.kind}] ${src.slice(node.s, node.e)}  reads ${st.reads.map((r) => r.text + '=' + r.val).join(', ')}  recomputed ${v}, chip ${st.kind === 'if' ? st.truth : st.val}`); }
  }
}
let bad = 0; for (const o of [true, false]) { const T = total[o]; bad += T.twice + T.wrong + T.writersWrong + T.originsWrong + T.branchesWrong; console.log(`seed ${seed0} ${o ? 'optimised    ' : 'not optimised'}: steps ${T.steps} right ${T.wrong} wrong ${T.twice} mixed ${T.missing} not checkable | writers ${T.writers - T.writersWrong} right ${T.writersWrong} wrong | origins ${T.origins - T.originsWrong} right ${T.originsWrong} wrong | branches ${T.branches - T.branchesWrong} right ${T.branchesWrong} wrong`); }
console.log('  not checkable: ' + [...lost].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${k} x${v}`).join('; ')); shown.forEach((x) => console.log('  ' + x.slice(0, 420))); process.exit(bad ? 1 : 0);
