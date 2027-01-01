// cc.js: a small optimising C compiler for the chip. Source text in, RV32I + Zmmul words out.
//
// Besides code it produces the map that lets the page answer "why": for every machine
// instruction the source expression it computes, the expressions its operands stand for, the
// statement it belongs to, and the branches that decide whether it runs at all.

export class CompileError extends Error {
  constructor(msg, pos, line) { super(msg); this.pos = pos; this.line = line; }
}

// ---- the machine the programs see ----------------------------------------------------------
export const SCREEN_W = 128, SCREEN_H = 96;
export const MAP = { SCREEN: 0x18000, STACK: 0x18000, KEYS: 0x1FF00, TICKS: 0x1FF04, WAIT: 0x1FFFC };

const WAIT_HI = (MAP.WAIT + 0x800) & ~0xfff, WAIT_LO = MAP.WAIT - WAIT_HI;

const T = {
  void: { k: 'void', size: 0 }, int: { k: 'int', size: 4, s: true }, uint: { k: 'int', size: 4, s: false },
  byte: { k: 'int', size: 1, s: false }, sbyte: { k: 'int', size: 1, s: true },
  short: { k: 'int', size: 2, s: true }, ushort: { k: 'int', size: 2, s: false },
};
const ptr = (to) => ({ k: 'ptr', to, size: 4 });
const arr = (of, n) => ({ k: 'arr', of, n, size: of.size * n });
const tyName = (t) => (t.k === 'ptr' ? tyName(t.to) + '*' : t.k === 'arr' ? `${tyName(t.of)}[${t.n}]` : t.k === 'void' ? 'void' : (t.s ? '' : 'unsigned ') + { 1: 'char', 2: 'short', 4: 'int' }[t.size]);

// ---- lexer ---------------------------------------------------------------------------------
const OPS = ['<<=', '>>=', '...', '==', '!=', '<=', '>=', '&&', '||', '<<', '>>', '++', '--', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '->',
  '+', '-', '*', '/', '%', '=', '<', '>', '!', '~', '&', '|', '^', '?', ':', ';', ',', '.', '(', ')', '[', ']', '{', '}'];
// words that mean something in C and nothing here; better said than misread
const ABSENT = new Set(['struct', 'union', 'typedef', 'switch', 'case', 'default', 'goto', 'float', 'double']);
function lex(src) {
  const toks = [], macros = new Map(), notes = new Map(), lineStart = [0];
  let i = 0, line = 1, codeOnLine = false;
  const fail = (m, p) => { throw new CompileError(m, p, line); };
  const scan = (end, out) => {
    while (i < end) {
      const c = src[i];
      if (c === '\n') { line++; i++; lineStart.push(i); codeOnLine = false; continue; }
      if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
      if (c === '/' && src[i + 1] === '/') {
        let e = src.indexOf('\n', i); if (e < 0) e = src.length;
        notes.set(line, { text: src.slice(i + 2, e).trim(), trailing: codeOnLine }); i = e; continue;
      }
      if (c === '/' && src[i + 1] === '*') {
        const e = src.indexOf('*/', i + 2); if (e < 0) fail('comment never ends', i);
        for (; i < e + 2; i++) if (src[i] === '\n') { line++; lineStart.push(i + 1); codeOnLine = false; }
        continue;
      }
      if (c === '#') {
        let e = src.indexOf('\n', i); if (e < 0) e = src.length;
        const d = /^#\s*define\s+([A-Za-z_]\w*)(\(?)/.exec(src.slice(i, e));
        if (d) {
          if (d[2]) fail('macros with parameters are not supported', i);
          i += d[0].length; const body = []; scan(e, body); macros.set(d[1], body);
        } else if (!/^#\s*(include|pragma)/.test(src.slice(i, e))) fail('unknown directive', i);
        i = e; continue;
      }
      codeOnLine = true;
      const s = i;
      if (/[A-Za-z_]/.test(c)) {
        while (i < end && /\w/.test(src[i])) i++;
        const v = src.slice(s, i);
        if (macros.has(v)) { for (const t of macros.get(v)) out.push({ ...t, s, e: i, line, macro: v }); } else if (ABSENT.has(v)) fail(`'${v}' is not supported`, s); else out.push({ t: 'id', v, s, e: i, line });
        continue;
      }
      if (/[0-9]/.test(c)) {
        const m = /^(0[xX][0-9a-fA-F]+|0[bB][01]+|\d+)([uUlL]*)/.exec(src.slice(i, i + 40));
        i += m[0].length; if (src[i] === '.') fail('numbers with a fraction are not supported', s); const octal = /^0\d/.test(m[1]), k = octal ? parseInt(m[1], 8) : Number(m[1]), uns = /u/i.test(m[2]);
        if (/[\w.]/.test(src[i] || '') || (octal && /[89]/.test(m[1]))) fail('bad number', s);
        if (k > 0xffffffff || /ll/i.test(m[2])) fail('numbers have at most 32 bits here', s); if (k > 0x7fffffff && !uns && /^[1-9]/.test(m[1])) fail(`too large for an int; write ${m[1]}u`, s);
        out.push({ t: 'num', v: k | 0, uns: uns || k > 0x7fffffff, s, e: i, line }); continue;
      }
      if (c === "'" || c === '"') {
        i++; const ch = [];
        while (src[i] !== c) {
          if (i >= end || src[i] === '\n') fail('unterminated ' + (c === '"' ? 'string' : 'character'), s);
          if (src[i] === '\\') { const x = src[i + 1], map = { n: 10, t: 9, 0: 0, '\\': 92, "'": 39, '"': 34 }; if (!(x in map)) fail('unknown escape', i); ch.push(map[x]); i += 2; } else ch.push(src.charCodeAt(i++) & 255);
        }
        i++; if (c === "'" && ch.length !== 1) fail('one character belongs between these quotes', s); out.push(c === "'" ? { t: 'num', v: ch[0], s, e: i, line } : { t: 'str', v: ch, s, e: i, line }); continue;
      }
      const o = OPS.find((x) => src.startsWith(x, i)); if (!o) fail(`unexpected character '${c}'`, i);
      i += o.length; out.push({ t: 'op', v: o, s, e: i, line });
    }
  };
  scan(src.length, toks);
  toks.push({ t: 'eof', v: 'end of file', s: src.length, e: src.length, line });
  return { toks, notes, lineStart };
}

// ---- parser --------------------------------------------------------------------------------
const TYPEWORDS = new Set(['int', 'unsigned', 'signed', 'char', 'short', 'long', 'void', 'byte', 'uint', 'const', 'volatile', 'static', 'extern', 'inline', 'register']);
const BIN = { '||': 1, '&&': 2, '|': 3, '^': 4, '&': 5, '==': 6, '!=': 6, '<': 7, '>': 7, '<=': 7, '>=': 7, '<<': 8, '>>': 8, '+': 9, '-': 9, '*': 10, '/': 10, '%': 10 };
const ASSIGN = new Set(['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>=']);

function parse(src) {
  const { toks, notes, lineStart } = lex(src);
  let p = 0; const nodes = [null], stmts = [null], enums = new Map();
  const peek = (v) => toks[p].v === v && toks[p].t !== 'str' && toks[p].t !== 'num';
  const fail = (m, t = toks[p]) => { throw new CompileError(m, t.s, t.line); };
  const eat = (v) => (peek(v) ? toks[p++] : null);
  // something missing at the end of a line belongs to that line, not to the next one
  const named = (t) => (t.t === 'eof' ? 'the end' : t.t === 'str' ? 'the text' : `'${t.v}'`), need = (v) => eat(v) || (p && toks[p - 1].line < toks[p].line ? fail(`expected '${v}' after ${named(toks[p - 1])}`, toks[p - 1]) : fail(`expected '${v}' before ${named(toks[p])}`));
  const mk = (t, a, o) => { const n = { t, id: nodes.length, s: a.s, e: toks[p - 1].e, line: a.line, ...o }; nodes.push(n); return n; };
  const isType = () => toks[p].t === 'id' && TYPEWORDS.has(toks[p].v);

  function baseType() {
    let w = [], q = {};
    while (isType()) { const v = toks[p++].v; if (['const', 'volatile', 'static', 'extern', 'inline', 'register'].includes(v)) q[v] = true; else w.push(v); }
    const has = (x) => w.includes(x); let t; if (w.filter((x) => x === 'long').length > 1) fail('numbers have at most 32 bits here');
    if (has('void')) t = T.void; else if (has('byte')) t = T.byte; else if (has('uint')) t = T.uint;
    else if (has('char')) t = has('signed') ? T.sbyte : T.byte; else if (has('short')) t = has('unsigned') ? T.ushort : T.short;
    else if (w.length) t = has('unsigned') ? T.uint : T.int; else if (q.const || q.static || q.extern) t = T.int; else fail('expected a type');
    return { t, q };
  }
  function stars(t) { while (eat('*')) { while (eat('const') || eat('volatile')); t = ptr(t); } return t; }
  function constExpr() {
    const e = ternary(); const v = foldConst(e);
    if (v === null) throw new CompileError('this must be a constant', e.s, e.line); return v;
  }
  // constant expressions follow C's typing: one unsigned operand makes the operation unsigned
  function foldTyped(e) {
    if (e.t === 'num') return { v: e.v, u: !!e.uns };
    if (e.t === 'un') { const a = foldTyped(e.a); if (!a) return null; return { v: { '-': -a.v, '~': ~a.v, '!': a.v ? 0 : 1, '+': a.v }[e.op] | 0, u: e.op === '!' ? false : a.u }; }
    if (e.t === 'bin') {
      const a = foldTyped(e.a); if (!a) return null; if (e.op === '&&' && !a.v) return { v: 0, u: false }; if (e.op === '||' && a.v) return { v: 1, u: false };
      const b = foldTyped(e.b); if (!b) return null; const shift = e.op === '<<' || e.op === '>>', u = shift ? a.u : a.u || b.u, v = evalBin(e.op, a.v, b.v, !u);
      return v === null ? null : { v, u: ['==', '!=', '<', '>', '<=', '>=', '&&', '||'].includes(e.op) ? false : u };
    }
    if (e.t === 'cond') { const c = foldTyped(e.c), a = foldTyped(e.a), b = foldTyped(e.b); return c && a && b ? { v: c.v ? a.v : b.v, u: a.u || b.u } : null; }
    return null;
  }
  function foldConst(e) { const r = foldTyped(e); return r && r.v; }
  function dims(t) { const d = []; while (eat('[')) { if (eat(']')) { d.push(-1); continue; } d.push(constExpr()); need(']'); } for (let i = d.length - 1; i >= 0; i--) { if (d[i] === 0) fail('array of size 0'); t = arr(t, d[i]); } return t; }

  function primary() {
    const t = toks[p];
    if (t.t === 'num') { p++; return mk('num', t, { v: t.v, uns: t.uns }); }
    if (t.t === 'str') { p++; const v = t.v.slice(); while (toks[p].t === 'str') v.push(...toks[p++].v); return mk('str', t, { v }); }
    if (t.t === 'id') {
      if (TYPEWORDS.has(t.v) || ['if', 'for', 'while', 'return', 'else', 'do', 'break', 'continue'].includes(t.v)) fail(`unexpected '${t.v}'`);
      p++;
      if (enums.has(t.v)) return mk('num', t, { v: enums.get(t.v), name: t.v });
      if (t.v === 'sizeof') { need('('); let n; if (isType()) { const b = baseType(); n = dims(stars(b.t)).size; } else fail('sizeof needs a type'); need(')'); return mk('num', t, { v: n, uns: true }); }
      return mk('id', t, { name: t.v });
    }
    if (eat('(')) { const e = expr(); need(')'); e.paren = true; return e; }
    return fail(`unexpected '${t.v}'`);
  }
  function postfix() {
    const a = toks[p]; let e = primary();
    for (;;) {
      if (eat('[')) { const i = expr(); need(']'); e = mk('idx', a, { a: e, i }); }
      else if (peek('(')) {
        if (e.t !== 'id') fail('only named functions can be called');
        p++; const args = []; if (!peek(')')) do args.push(assign()); while (eat(',')); need(')'); e = mk('call', a, { fn: e.name, args });
      } else if (peek('++') || peek('--')) { const o = toks[p++].v; e = mk('post', a, { op: o[0], a: e }); } else return e;
    }
  }
  function unary() {
    const a = toks[p];
    for (const o of ['-', '+', '!', '~', '*', '&']) if (peek(o)) { p++; const x = unary(); return o === '*' ? mk('deref', a, { a: x }) : o === '&' ? mk('addr', a, { a: x }) : mk('un', a, { op: o, a: x }); }
    if (peek('++') || peek('--')) { const o = toks[p++].v; const x = unary(); return mk('pre', a, { op: o[0], a: x }); }
    if (peek('(') && toks[p + 1].t === 'id' && TYPEWORDS.has(toks[p + 1].v)) { p++; const b = baseType(), t = stars(b.t); need(')'); const x = unary(); return mk('cast', a, { to: t, a: x }); }
    return postfix();
  }
  function binary(min) {
    const a = toks[p]; let l = unary();
    for (;;) { const o = toks[p], pr = o.t === 'op' ? BIN[o.v] : 0; if (!pr || pr < min) return l; p++; const r = binary(pr + 1); l = mk('bin', a, { op: o.v, a: l, b: r }); }
  }
  function ternary() { const a = toks[p], c = binary(1); if (!eat('?')) return c; const x = expr(); need(':'); const y = ternary(); return mk('cond', a, { c, a: x, b: y }); }
  function assign() { const a = toks[p], l = ternary(); if (toks[p].t === 'op' && ASSIGN.has(toks[p].v)) { const o = toks[p++].v, r = assign(); return mk('asg', a, { op: o.slice(0, -1), a: l, b: r }); } return l; }
  function expr() { const a = toks[p]; let l = assign(); while (eat(',')) { const r = assign(); l = mk('comma', a, { a: l, b: r }); } return l; }

  const stmt = (kind, a, o) => { const s = { k: kind, id: stmts.length, s: a.s, e: toks[p - 1].e, line: a.line, ...o }; stmts.push(s); return s; };
  function initializer() { if (!eat('{')) return assign(); const l = [], a = toks[p - 1]; while (!peek('}')) { l.push(initializer()); if (!eat(',')) break; } need('}'); return mk('list', a, { l }); }
  function decls(a) {
    const b = baseType(), out = [];
    do { const s = toks[p], t0 = stars(b.t), n = toks[p++]; if (n.t !== 'id') fail('expected a name', n); let t = dims(t0), init = null; if (eat('=')) init = initializer(); out.push({ name: n.v, ty: t, init, s: out.length ? s.s : a.s, e: toks[p - 1].e, line: n.line, at: n }); } while (eat(','));
    need(';'); return out;
  }
  function statement() {
    const a = toks[p];
    if (peek('enum')) fail("'enum' belongs outside the functions here"); if (eat('{')) { const l = []; while (!peek('}')) { if (toks[p].t === 'eof') fail("missing '}'"); l.push(statement()); } p++; return stmt('block', a, { l }); }
    if (isType()) { const d = decls(a); return stmt('block', a, { l: d.map((x) => stmt('decl', x, { d: x })), flat: true }); }
    if (eat('if')) { need('('); const c = expr(); need(')'); const head = toks[p - 1].e; const x = statement(), y = eat('else') ? statement() : null; const s = stmt('if', a, { c, x, y }); s.e = head; return s; }
    if (eat('while')) { need('('); const c = expr(); need(')'); const head = toks[p - 1].e; const x = statement(); const s = stmt('while', a, { c, x }); s.e = head; return s; }
    if (eat('do')) { const x = statement(); need('while'); need('('); const c = expr(); need(')'); need(';'); const s = stmt('do', a, { c, x }); s.s = c.s; s.line = c.line; return s; }
    if (eat('for')) {
      need('('); let i = null, c = null, n = null;
      if (!eat(';')) { if (isType()) { const q = toks[p], d = decls(q); i = stmt('block', q, { l: d.map((x) => stmt('decl', x, { d: x })), flat: true }); } else { const q = toks[p], e = expr(); need(';'); i = stmt('expr', q, { x: e }); } }
      if (!peek(';')) c = expr(); need(';'); if (!peek(')')) { const q = toks[p], e = expr(); n = stmt('expr', q, { x: e }); } need(')');
      const head = toks[p - 1].e, x = statement(), s = stmt('for', a, { i, c, n, x }); s.e = head; return s;
    }
    if (eat('return')) { const x = peek(';') ? null : expr(); need(';'); return stmt('ret', a, { x }); }
    if (eat('break')) { need(';'); return stmt('break', a, {}); }
    if (eat('continue')) { need(';'); return stmt('continue', a, {}); }
    if (eat(';')) return stmt('block', a, { l: [], flat: true });
    const e = expr(); need(';'); return stmt('expr', a, { x: e });
  }

  const globals = [], funcs = [];
  while (toks[p].t !== 'eof') {
    const a = toks[p];
    if (eat('enum')) { need('{'); let v = 0; while (!peek('}')) { const n = toks[p++]; if (n.t !== 'id') fail('expected a name', n); if (eat('=')) v = constExpr(); enums.set(n.v, v++); if (!eat(',')) break; } need('}'); need(';'); continue; }
    const b = baseType(); let first = true;
    for (;;) {
      const t0 = stars(b.t), n = toks[p++]; if (n.t !== 'id') fail('expected a name', n);
      if (first && eat('(')) {
        const ps = []; if (!(peek('void') && toks[p + 1].v === ')' && ++p) && !peek(')')) do { const pb = baseType(), pt = stars(pb.t), pn = toks[p++]; if (pn.t !== 'id') fail('expected a parameter name', pn); let ty = dims(pt); if (ty.k === 'arr') ty = ptr(ty.of); ps.push({ name: pn.v, ty, s: pn.s, e: pn.e, line: pn.line }); } while (eat(','));
        need(')'); const head = toks[p - 1].e;
        if (eat(';')) { funcs.push({ name: n.v, ret: t0, params: ps, body: null, s: a.s, e: head, line: n.line }); break; }
        if (!peek('{')) fail("expected '{'"); const body = statement(); funcs.push({ name: n.v, ret: t0, params: ps, body, s: a.s, e: head, line: n.line, close: toks[p - 1] }); break;
      }
      first = false; let t = dims(t0), init = null; if (eat('=')) init = initializer();
      globals.push({ name: n.v, ty: t, init, q: b.q, s: n.s, e: n.e, line: n.line });
      if (!eat(',')) { need(';'); break; }
    }
  }
  return { globals, funcs, nodes, stmts, notes, lineStart, foldConst };
}

function evalBin(op, a, b, signed) {
  const ua = a >>> 0, ub = b >>> 0;
  switch (op) {
    case '+': return (a + b) | 0; case '-': return (a - b) | 0; case '*': return Math.imul(a, b);
    case '/': return b === 0 ? null : signed ? (a / b) | 0 : Math.floor(ua / ub) | 0; case '%': return b === 0 ? null : signed ? (a % b) | 0 : (ua % ub) | 0;
    case '&': return a & b; case '|': return a | b; case '^': return a ^ b; case '<<': return a << (b & 31); case '>>': return signed ? a >> (b & 31) : (ua >>> (b & 31)) | 0;
    case '==': return +(a === b); case '!=': return +(a !== b); case '<': return +(signed ? a < b : ua < ub); case '>': return +(signed ? a > b : ua > ub);
    case '<=': return +(signed ? a <= b : ua <= ub); case '>=': return +(signed ? a >= b : ua >= ub); case '&&': return +(!!a && !!b); case '||': return +(!!a || !!b);
  } return null;
}

// ---- intermediate code ---------------------------------------------------------------------
// Three-address code over virtual registers (numbers >= 32; 0..31 are the real ones).
// i = {op, d, a, b, imm, ...; n: node computed, an/bn: node each operand stands for, st: statement}
const RUNTIME = `
int __div(int a, int b) { unsigned n = a < 0 ? -a : a, d = b < 0 ? -b : b, q = 0, r = 0; for (int i = 0; i < 32; i++) { r = r << 1 | n >> 31; n <<= 1; q <<= 1; if (r >= d) { r -= d; q |= 1; } } return (a ^ b) < 0 ? -(int)q : (int)q; }
int __mod(int a, int b) { unsigned n = a < 0 ? -a : a, d = b < 0 ? -b : b, r = 0; for (int i = 0; i < 32; i++) { r = r << 1 | n >> 31; n <<= 1; if (r >= d) r -= d; } return a < 0 ? -(int)r : (int)r; }
unsigned __udiv(unsigned n, unsigned d) { unsigned q = 0, r = 0; for (int i = 0; i < 32; i++) { unsigned c = r >> 31; r = r << 1 | n >> 31; n <<= 1; q <<= 1; if (c || r >= d) { r -= d; q |= 1; } } return q; }
unsigned __umod(unsigned n, unsigned d) { unsigned r = 0; for (int i = 0; i < 32; i++) { unsigned c = r >> 31; r = r << 1 | n >> 31; n <<= 1; if (c || r >= d) r -= d; } return r; }
`;
const PURE = new Set(['li', 'la', 'mv', 'add', 'sub', 'mul', 'mulh', 'mulhu', 'and', 'or', 'xor', 'sll', 'srl', 'sra', 'slt', 'sltu', 'slot', 'ld']);
const COMM = new Set(['add', 'mul', 'mulh', 'mulhu', 'and', 'or', 'xor']);

class Gen {
  constructor(unit, f, env) { this.u = unit; this.f = f; this.env = env; this.blocks = []; this.next = 32; this.slots = []; this.depth = 0; this.scopes = [new Map()]; this.st = 0; this.loops = []; this.vars = new Map(); this.cur = this.block(); }
  err(m, n) { throw new CompileError(m, n.s, n.line); }
  block() { const b = { id: this.blocks.length, ins: [], depth: this.depth, succ: [] }; this.blocks.push(b); return b; }
  use(b) { b.depth = this.depth; b.order = this.ord = (this.ord || 0) + 1; this.cur = b; }
  v() { return this.next++; }
  emit(i) { i.st = this.st; if (!this.cur.done) this.cur.ins.push(i); return i; }
  jmp(b) { if (!this.cur.done) { this.emit({ op: 'jmp', t: b }); this.cur.done = true; } }
  // operand helpers: {r} register or {c} constant, with ty and n (node id)
  reg(o) { if (o.r !== undefined) return o.r; if (o.c === 0) return 0; const d = this.v(); this.emit({ op: 'li', d, imm: o.c, n: o.n }); return d; }
  op(op, a, b, n, ty = T.int) {
    const d = this.v(), i = { op, d, n, an: a.n, bn: b.n };
    if (COMM.has(op) && a.c !== undefined && b.c === undefined) { const t = a; a = b; b = t; i.an = a.n; i.bn = b.n; }
    i.a = this.reg(a); if (b.c !== undefined && (b.c !== 0 || op !== 'sub')) { if (op === 'sub') { i.op = 'add'; i.imm = -b.c | 0; } else i.imm = b.c; } else i.b = this.reg(b);
    this.emit(i); return { r: d, ty, n };
  }
  find(name) { for (let i = this.scopes.length - 1; i >= 0; i--) if (this.scopes[i].has(name)) return this.scopes[i].get(name); return this.env.globals.get(name); }

  // --- lvalues: {reg} | {sym, off} | {base, off}
  lval(e) {
    if (e.t === 'id') {
      const v = this.find(e.name); if (!v) this.err(`'${e.name}' is not declared`, e); e.ref = v.ty.k === 'arr' ? 'array' : 'variable';
      if (v.reg !== undefined) return { reg: v.reg, ty: v.ty, v, n: e.id };
      if (v.slot !== undefined) { const d = this.v(); this.emit({ op: 'slot', d, slot: v.slot, n: e.id }); return { base: d, off: 0, ty: v.ty, n: e.id, vol: false }; }
      if (v.addr !== undefined) return { base: this.reg({ c: v.addr, n: e.id }), off: 0, ty: v.ty, n: e.id, vol: v.vol };
      return { sym: v, off: 0, ty: v.ty, n: e.id, vol: v.vol };
    }
    if (e.t === 'deref') { const a = this.val(e.a); if (a.ty.k !== 'ptr') this.err('this is not a pointer', e.a); return { base: this.reg(a), bn: a.n, off: 0, ty: a.ty.to, n: e.id }; }
    if (e.t === 'idx') {
      const at = this.typeOf(e.a); let of, l;
      if (at.k === 'arr') { l = this.lval(e.a); of = at.of; } else if (at.k === 'ptr') { const a = this.val(e.a); l = { base: this.reg(a), bn: a.n, off: 0 }; of = at.to; } else this.err('this cannot be indexed', e.a);
      const i = this.val(e.i); if (i.ty.k !== 'int') this.err('an index must be a number', e.i);
      if (i.c !== undefined) { if (at.k === 'arr' && (i.c < 0 || i.c >= at.n)) this.err(`index ${i.c} is outside [0, ${at.n})`, e.i); return { ...l, off: l.off + i.c * of.size, ty: of, n: e.id }; }
      const k = of.size === 1 ? i : this.scale(i, of.size);
      if (l.sym) { const b = this.v(); this.emit({ op: 'la', d: b, sym: l.sym, off: l.off, n: e.a.id }); l = { base: b, bn: e.a.id, off: 0, vol: l.vol }; }
      const d = this.v(); this.emit({ op: 'add', d, a: l.base, b: this.reg(k), n: e.id, an: l.bn || e.a.id, bn: i.n, address: true });
      return { base: d, off: l.off, ty: of, n: e.id, vol: l.vol };
    }
    return this.err('this cannot be assigned to', e);
  }
  scale(o, k) { if (k === 1) return o; if (o.c !== undefined) return { ...o, c: Math.imul(o.c, k) }; const s = Math.log2(k); return Number.isInteger(s) ? this.op('sll', o, { c: s }, o.n) : this.op('mul', o, { c: k }, o.n); }
  load(l, n) {
    if (l.ty.k === 'arr') return this.addrOf(l, n, ptr(l.ty.of));
    if (l.reg !== undefined) return { r: l.reg, ty: l.ty, n };
    const d = this.v(); this.emit({ op: 'ld', d, a: l.base, sym: l.sym, off: l.off, size: l.ty.size, sx: l.ty.k === 'int' && l.ty.s, vol: l.vol, n, an: l.bn || l.n });
    return { r: d, ty: l.ty, n, small: l.ty.size < 4 ? l.ty : null };
  }
  addrOf(l, n, ty) {
    if (l.sym) { const d = this.v(); this.emit({ op: 'la', d, sym: l.sym, off: l.off, n }); return { r: d, ty, n }; }
    if (!l.off) return { r: l.base, ty, n };
    return { ...this.op('add', { r: l.base, n: l.n }, { c: l.off }, n), ty };
  }
  // make a value fit its type
  fit(o, ty, n) {
    if (ty.k !== 'int' || ty.size === 4) return { ...o, ty };
    if (o.c !== undefined) return { ...o, c: ty.s ? (o.c << (32 - 8 * ty.size)) >> (32 - 8 * ty.size) : o.c & (2 ** (8 * ty.size) - 1), ty };
    if (o.small && o.small.size <= ty.size && o.small.s === ty.s) return { ...o, ty };
    if (!ty.s && ty.size === 1) return { ...this.op('and', o, { c: 255 }, n), ty, small: ty };
    const k = { c: 32 - 8 * ty.size }; return { ...this.op(ty.s ? 'sra' : 'srl', this.op('sll', o, k, n), k, n), ty, small: ty };
  }
  store(l, o, n) {
    if (l.ty.k === 'arr') this.err('an array cannot be assigned', this.u.nodes[n]);
    if (l.reg !== undefined) { const x = this.fit(o, l.ty, n); if (x.c !== undefined) this.emit({ op: 'li', d: l.reg, imm: x.c, n, an: o.n, vn: l.v }); else this.emit({ op: 'mv', d: l.reg, a: x.r, n, an: o.n, vn: l.v }); return { r: l.reg, ty: l.ty, n }; }
    this.emit({ op: 'st', a: l.base, sym: l.sym, off: l.off, b: this.reg(o), size: l.ty.size, vol: l.vol, n, an: l.bn || l.n, bn: o.n });
    return l.ty.size < 4 ? { ...this.fit(o, l.ty, n), n } : { ...o, ty: l.ty, n };
  }

  typeOf(e) {
    switch (e.t) {
      case 'id': { const v = this.find(e.name); if (!v) this.err(`'${e.name}' is not declared`, e); return v.ty; }
      case 'num': return e.uns ? T.uint : T.int; case 'str': return ptr(T.byte);
      case 'idx': { const a = this.typeOf(e.a); if (a.k === 'arr') return a.of; if (a.k === 'ptr') return a.to; return this.err('this cannot be indexed', e.a); }
      case 'deref': { const a = this.typeOf(e.a); return a.k === 'ptr' ? a.to : a.k === 'arr' ? a.of : this.err('this is not a pointer', e.a); }
      case 'addr': return ptr(this.typeOf(e.a)); case 'cast': return e.to;
      case 'asg': case 'pre': case 'post': return this.typeOf(e.a);
      case 'call': { const f = this.env.funcs.get(e.fn); return f ? f.ret : T.void; }
      case 'un': return e.op === '!' ? T.int : this.promote(this.typeOf(e.a)); case 'comma': return this.typeOf(e.b); case 'cond': { const a = this.decay(this.typeOf(e.a)), b = this.decay(this.typeOf(e.b)); return a.k === 'ptr' ? a : b.k === 'ptr' ? b : this.common(a, b); }
      case 'bin': { if (['==', '!=', '<', '>', '<=', '>=', '&&', '||'].includes(e.op)) return T.int; const a = this.decay(this.typeOf(e.a)), b = this.decay(this.typeOf(e.b)); if (e.op === '<<' || e.op === '>>') return this.promote(a); if (a.k === 'ptr' && b.k === 'ptr') return T.int; return a.k === 'ptr' ? a : b.k === 'ptr' ? b : this.common(a, b); }
    } return T.int;
  }
  decay(t) { return t.k === 'arr' ? ptr(t.of) : t; }
  promote(t) { return t.k === 'int' && t.size < 4 ? T.int : t; }
  common(a, b) { a = this.promote(a); b = this.promote(b); return (a.k === 'int' && !a.s) || (b.k === 'int' && !b.s) ? T.uint : T.int; }

  // --- rvalues
  val(e) {
    const n = e.id;
    switch (e.t) {
      case 'num': return { c: e.v, ty: e.uns ? T.uint : T.int, n };
      case 'str': return this.addrOf({ sym: this.env.string(e.v), off: 0 }, n, ptr(T.byte));
      case 'id': case 'idx': case 'deref': { const l = this.lval(e); e.ty = l.ty; return this.load(l, n); }
      case 'addr': { const l = this.lval(e.a); if (l.reg !== undefined) this.err('internal: address of a register', e); return this.addrOf(l, n, ptr(l.ty)); }
      case 'cast': { const o = this.val(e.a); if (e.to.k === 'void') return { c: 0, ty: T.void, n }; return { ...this.fit(o, e.to, n), ty: e.to, n: o.n }; }
      case 'comma': this.val(e.a); return this.val(e.b);
      case 'un': {
        if (e.op === '!') return this.bool(e);
        const a = this.val(e.a), ty = this.promote(a.ty);
        if (a.c !== undefined) return { c: e.op === '-' ? -a.c | 0 : e.op === '~' ? ~a.c : a.c, ty, n };
        if (e.op === '-') return { ...this.op('sub', { c: 0, n: 0 }, a, n), ty }; if (e.op === '~') return { ...this.op('xor', a, { c: -1, n: 0 }, n), ty }; return { ...a, ty };
      }
      case 'asg': {
        // right side first, as Clang and GCC do; C leaves the order open
        if (!e.op) { let o = this.val(e.b); if (o.r !== undefined && this.vars.has(o.r) && e.b.t !== 'id') { const d = this.v(); this.emit({ op: 'mv', d, a: o.r, n: o.n, an: o.n }); o = { ...o, r: d }; } const l = this.lval(e.a); e.a.ty = l.ty; this.check(l.ty, o, e); return this.store(l, o, n); }
        const l = this.lval(e.a), cur = this.load(l, e.a.id), b = this.val(e.b); e.a.ty = l.ty; return this.store(l, this.arith(e.op, cur, b, n, e), n);
      }
      case 'pre': { const l = this.lval(e.a), cur = this.load(l, e.a.id); e.a.ty = l.ty; return this.store(l, this.arith(e.op, cur, { c: 1, ty: T.int, n: 0 }, n, e), n); }
      case 'post': {
        const l = this.lval(e.a); let cur = this.load(l, e.a.id); e.a.ty = l.ty;
        if (l.reg !== undefined && e.wanted !== false) { const d = this.v(); this.emit({ op: 'mv', d, a: cur.r, n: e.a.id, an: e.a.id }); cur = { ...cur, r: d }; }
        this.store(l, this.arith(e.op, cur, { c: 1, ty: T.int, n: 0 }, n, e), n); return cur;
      }
      case 'call': return this.call(e);
      case 'cond': {
        const ty = this.typeOf(e), c = this.u.foldConst(e.c); if (c !== null) return { ...this.val(c ? e.a : e.b), ty };
        const d = this.v(), t = this.block(), f = this.block(), j = this.block();
        this.cond(e.c, t, f); this.use(t); let o = this.val(e.a); this.move(d, o, e.a.id, n); this.jmp(j); this.use(f); o = this.val(e.b); this.move(d, o, e.b.id, n); this.jmp(j); this.use(j);
        return { r: d, ty, n };
      }
      case 'bin': {
        if (e.op === '&&' || e.op === '||') return this.bool(e);
        const a = this.val(e.a), b = this.val(e.b); return this.arith(e.op, a, b, n, e);
      }
      case 'list': return this.err('a { list } can only initialise an array', e);
    } return this.err('unsupported expression', e);
  }
  move(d, o, an, n) { if (o.c !== undefined) this.emit({ op: 'li', d, imm: o.c, n, an }); else this.emit({ op: 'mv', d, a: o.r, n, an }); }
  check(ty, o, e) { if (o.ty && o.ty.k === 'void') this.err('this has no value', e); if (ty.k === 'ptr' && o.ty.k === 'int' && o.c !== 0) this.err('a pointer cannot be set to a number without a cast', e); }
  bool(e) { const k = this.u.foldConst(e); if (k !== null) return { c: k, ty: T.int, n: e.id }; const d = this.v(), t = this.block(), f = this.block(), j = this.block(); this.cond(e, t, f); this.use(t); this.emit({ op: 'li', d, imm: 1, n: e.id }); this.jmp(j); this.use(f); this.emit({ op: 'li', d, imm: 0, n: e.id }); this.jmp(j); this.use(j); return { r: d, ty: T.int, n: e.id }; }

  arith(op, a, b, n, e) {
    a = { ...a, ty: this.decay(a.ty) }; b = { ...b, ty: this.decay(b.ty) };
    if (a.ty.k === 'void' || b.ty.k === 'void') this.err('this has no value', e);
    if (a.ty.k === 'ptr' || b.ty.k === 'ptr') {
      if (op === '+' || op === '-') {
        if (a.ty.k === 'ptr' && b.ty.k === 'ptr' && op === '-') { const d = this.op('sub', a, b, n), k = Math.log2(a.ty.to.size); return Number.isInteger(k) ? (k ? this.op('sra', d, { c: k }, n) : d) : this.err('unsupported pointer difference', e); }
        if (b.ty.k === 'ptr') { const t = a; a = b; b = t; }
        return { ...this.op(op === '+' ? 'add' : 'sub', a, this.scale(b, a.ty.to.size), n), ty: a.ty };
      }
    }
    const shiftOp = op === '<<' || op === '>>', ty = shiftOp ? this.promote(a.ty) : this.common(a.ty, b.ty), signed = ty.k === 'int' ? ty.s : false;
    if (a.c !== undefined && b.c !== undefined) { const r = evalBin(op, a.c, b.c, signed); if (r === null) this.err('division by zero', e); return { c: r, ty: ['==', '!=', '<', '>', '<=', '>='].includes(op) ? T.int : ty, n }; }
    const o = (x, y, z) => ({ ...this.op(x, y, z, n), ty });
    switch (op) {
      case '+': return o('add', a, b); case '-': return o('sub', a, b); case '&': return { ...o('and', a, b), small: b.c !== undefined && b.c >= 0 && b.c < 256 ? T.byte : null }; case '|': return o('or', a, b); case '^': return o('xor', a, b);
      case '<<': return o('sll', a, b.c !== undefined ? { ...b, c: b.c & 31 } : b); case '>>': return o(signed ? 'sra' : 'srl', a, b.c !== undefined ? { ...b, c: b.c & 31 } : b);
      case '*': { if (a.c !== undefined) { const t = a; a = b; b = t; } if (b.c !== undefined) { if (b.c === 0) return { c: 0, ty, n }; const k = Math.log2(b.c); if (Number.isInteger(k) && b.c > 0) return k ? o('sll', a, { c: k, n: b.n }) : { ...a, ty, n }; } return o('mul', a, b); }
      case '/': case '%': return this.divide(op, a, b, signed, ty, n, e);
      case '<': return { ...this.op(signed ? 'slt' : 'sltu', a, b, n) }; case '>': return { ...this.op(signed ? 'slt' : 'sltu', b, a, n) };
      case '<=': return this.op('xor', this.op(signed ? 'slt' : 'sltu', b, a, n), { c: 1 }, n); case '>=': return this.op('xor', this.op(signed ? 'slt' : 'sltu', a, b, n), { c: 1 }, n);
      case '==': return this.op('sltu', b.c === 0 ? a : this.op('xor', a, b, n), { c: 1 }, n); case '!=': return this.op('sltu', { c: 0 }, b.c === 0 ? a : this.op('xor', a, b, n), n);
    } return this.err(`unsupported operator ${op}`, e);
  }
  divide(op, a, b, signed, ty, n, e) {
    const d = b.c; const o = (x, y, z) => ({ ...this.op(x, y, z, n), ty });
    if (d === 0) this.err('division by zero', e);
    if (d !== undefined && (d > 0 || !signed)) {
      const k = Math.log2(d >>> 0);
      if (Number.isInteger(k)) {
        if (!signed) return op === '/' ? o('srl', a, { c: k }) : o('and', a, { c: (d >>> 0) - 1 | 0 });
        if (k === 0) return op === '/' ? { ...a, ty } : { c: 0, ty, n };
        const bias = this.op('srl', this.op('sra', a, { c: 31 }, n), { c: 32 - k }, n), t = this.op('add', a, bias, n);
        return op === '/' ? o('sra', t, { c: k }) : o('sub', a, this.op('and', t, { c: -(2 ** k) | 0 }, n));
      }
      let q;
      if (signed) {                                                 // multiply by a scaled reciprocal
        const { m, s } = magicSigned(d); q = this.op('mulh', a, { c: m }, n); if (m < 0) q = this.op('add', q, a, n); if (s) q = this.op('sra', q, { c: s }, n); q = this.op('add', q, this.op('srl', a, { c: 31 }, n), n);
      } else {
        const { m, s, add } = magicUnsigned(d >>> 0); q = this.op('mulhu', a, { c: m }, n);
        if (add) { const t = this.op('srl', this.op('sub', a, q, n), { c: 1 }, n); q = this.op('srl', this.op('add', t, q, n), { c: s - 1 }, n); } else if (s) q = this.op('srl', q, { c: s }, n);
      }
      return op === '/' ? { ...q, ty } : o('sub', a, this.op('mul', q, { c: d }, n));
    }
    const f = signed ? (op === '/' ? '__div' : '__mod') : (op === '/' ? '__udiv' : '__umod'); this.env.want(f);
    const r = this.v(); this.emit({ op: 'call', d: r, fn: f, args: [this.reg(a), this.reg(b)], argn: [a.n, b.n], n }); return { r, ty, n };
  }
  call(e) {
    if (e.fn === 'wait') { if (e.args.length) this.err('wait() takes no arguments', e); this.emit({ op: 'st', a: this.reg({ c: WAIT_HI, n: 0 }), off: WAIT_LO, b: 0, size: 4, vol: true, n: e.id }); return { c: 0, ty: T.void, n: e.id }; }
    const f = this.env.funcs.get(e.fn); if (!f) this.err(`there is no function called '${e.fn}'`, e);
    if (f.params.length !== e.args.length) this.err(`${e.fn}() takes ${f.params.length} argument${f.params.length === 1 ? '' : 's'}, not ${e.args.length}`, e);
    if (e.args.length > 8) this.err('more than 8 arguments', e);
    e.ty = f.ret; const args = e.args.map((a, i) => { const o = this.val(a); this.check(f.params[i].ty, o, a); const x = this.fit(o, f.params[i].ty, a.id); return { r: this.reg(x), n: a.id }; });
    const d = f.ret.k === 'void' ? undefined : this.v(); this.emit({ op: 'call', d, fn: e.fn, args: args.map((a) => a.r), argn: args.map((a) => a.n), n: e.id });
    return d === undefined ? { c: 0, ty: T.void, n: e.id } : { r: d, ty: f.ret, n: e.id, small: f.ret.size < 4 ? f.ret : null };
  }
  // branch on a condition
  cond(e, t, f) {
    const k = this.u.foldConst(e); if (k !== null) { this.jmp(k ? t : f); return; }
    if (e.t === 'un' && e.op === '!') return this.cond(e.a, f, t);
    if (e.t === 'bin' && e.op === '&&') { const m = this.block(); this.cond(e.a, m, f); this.use(m); return this.cond(e.b, t, f); }
    if (e.t === 'bin' && e.op === '||') { const m = this.block(); this.cond(e.a, t, m); this.use(m); return this.cond(e.b, t, f); }
    let cc = 'ne', a, b;
    if (e.t === 'bin' && ['==', '!=', '<', '>', '<=', '>='].includes(e.op)) {
      a = this.val(e.a); b = this.val(e.b); const c = a.ty.k === 'int' && b.ty.k === 'int' ? this.common(a.ty, b.ty) : T.uint, s = c.s;
      if (a.c !== undefined && b.c !== undefined) { this.jmp(evalBin(e.op, a.c, b.c, s) ? t : f); return; }
      cc = { '==': 'eq', '!=': 'ne', '<': s ? 'lt' : 'ltu', '>=': s ? 'ge' : 'geu', '>': s ? 'lt' : 'ltu', '<=': s ? 'ge' : 'geu' }[e.op]; if (e.op === '>' || e.op === '<=') { const x = a; a = b; b = x; }
    } else { a = this.val(e); b = { c: 0, n: 0 }; if (a.ty.k === 'void') this.err('this has no value', e); if (a.c !== undefined) { this.jmp(a.c ? t : f); return; } }
    if (this.cur.done) return;
    this.emit({ op: 'br', cc, a: this.reg(a), b: this.reg(b), an: a.n, bn: b.n, t, f, n: e.id }); this.cur.done = true;
  }

  // --- statements
  declare(d, isParam) {
    const top = this.scopes[this.scopes.length - 1]; if (top.has(d.name)) this.err(`'${d.name}' is already declared here`, d);
    if (d.ty.k === 'void') this.err('a variable cannot be void', d);
    const inMem = d.ty.k === 'arr' || this.f.taken.has(d.name);
    if (d.ty.k === 'arr' && d.ty.n < 0) { if (d.init && d.init.t === 'list') d.ty = arr(d.ty.of, d.init.l.length); else this.err('array size missing', d); }
    const v = { name: d.name, ty: d.ty, local: true };
    if (inMem) { v.slot = this.slots.length; this.slots.push({ size: (d.ty.size + 3) & ~3, name: d.name }); } else { v.reg = this.v(); this.vars.set(v.reg, v); }
    top.set(d.name, v); return v;
  }
  stmt(s) {
    const outer = this.st; if (s.k !== 'block') this.st = s.id;
    switch (s.k) {
      case 'block': if (!s.flat) this.scopes.push(new Map()); s.l.forEach((x) => this.stmt(x)); if (!s.flat) this.scopes.pop(); break;
      case 'decl': {
        const v = this.declare(s.d); if (!s.d.init) break; const at = { s: s.d.s, line: s.d.line };
        if (v.ty.k === 'arr') { if (s.d.init.t !== 'list') this.err('initialise the array with { }', at); s.d.init.l.forEach((x, i) => { const d = this.v(); this.emit({ op: 'slot', d, slot: v.slot, n: x.id }); this.store({ base: d, off: i * v.ty.of.size, ty: v.ty.of, n: x.id }, this.val(x), x.id); }); break; }
        const o = this.val(s.d.init); this.check(v.ty, o, s.d.init); const n = s.d.init.id;
        if (v.reg !== undefined) this.store({ reg: v.reg, ty: v.ty, v, n }, o, n); else { const d = this.v(); this.emit({ op: 'slot', d, slot: v.slot, n }); this.store({ base: d, off: 0, ty: v.ty, n }, o, n); } break;
      }
      case 'expr': if (s.x.t === 'post') s.x.wanted = false; this.val(s.x); break;
      case 'if': { const t = this.block(), j = this.block(), f = s.y ? this.block() : j; this.cond(s.c, t, f); this.use(t); this.stmt(s.x); this.st = s.id; this.jmp(j); if (s.y) { this.use(f); this.stmt(s.y); this.st = s.id; this.jmp(j); } this.use(j); break; }
      case 'while': { const h = this.block(), b = this.block(), j = this.block(); this.jmp(h); this.depth++; this.use(h); this.cond(s.c, b, j); this.use(b); this.loops.push({ brk: j, cont: h }); this.stmt(s.x); this.loops.pop(); this.st = s.id; this.jmp(h); this.depth--; this.use(j); break; }
      case 'do': { const b = this.block(), h = this.block(), j = this.block(); this.jmp(b); this.depth++; this.use(b); this.loops.push({ brk: j, cont: h }); this.stmt(s.x); this.loops.pop(); this.st = s.id; this.jmp(h); this.use(h); this.cond(s.c, b, j); this.depth--; this.use(j); break; }
      case 'for': {
        this.scopes.push(new Map()); if (s.i) { this.stmt(s.i); this.st = s.id; } const b = this.block(), n = this.block(), h = this.block(), j = this.block();
        // test once on entry and again at the bottom, so each turn of the loop costs one branch
        if (s.c) this.cond(s.c, b, j); else this.jmp(b); this.depth++; this.use(b); this.loops.push({ brk: j, cont: n }); this.stmt(s.x); this.loops.pop(); this.st = s.id; this.jmp(n); this.use(n); if (s.n) { if (s.n.x.t === 'post') s.n.x.wanted = false; this.stmt(s.n); this.st = s.id; } this.jmp(h); this.use(h); if (s.c) this.cond(s.c, b, j); else this.jmp(b); this.depth--; this.use(j); this.scopes.pop(); break;
      }
      case 'ret': { if (s.x) { if (this.f.ret.k === 'void') this.err('this function returns nothing', s); const o = this.val(s.x), x = this.fit(o, this.f.ret, s.x.id); this.emit({ op: 'ret', a: this.reg(x), an: s.x.id, n: s.x.id }); } else { if (this.f.ret.k !== 'void') this.err('a value must be returned', s); this.emit({ op: 'ret' }); } this.cur.done = true; break; }
      case 'break': case 'continue': { const l = this.loops[this.loops.length - 1]; if (!l) this.err(`${s.k} outside a loop`, s); this.jmp(s.k === 'break' ? l.brk : l.cont); break; }
    }
    this.st = outer;
  }
}
function magicSigned(d) {
  const two31 = 2147483648n, D = BigInt(d), t = two31 + (d < 0 ? 1n : 0n), anc = t - 1n - t % D; let p = 31n, q1 = two31 / anc, r1 = two31 % anc, q2 = two31 / D, r2 = two31 % D, dl;
  do { p++; q1 *= 2n; r1 *= 2n; if (r1 >= anc) { q1++; r1 -= anc; } q2 *= 2n; r2 *= 2n; if (r2 >= D) { q2++; r2 -= D; } dl = D - r2; } while (q1 < dl || (q1 === dl && r1 === 0n));
  return { m: Number(BigInt.asIntN(32, q2 + 1n)), s: Number(p - 32n) };
}
function magicUnsigned(d) {
  const D = BigInt(d), l = 32 - Math.clz32(d - 1); const m = ((1n << BigInt(32 + l)) + D - 1n) / D; const small = l > 0 && (() => { const s = l - 1, m2 = ((1n << BigInt(32 + s)) + D - 1n) / D; return m2 * D - (1n << BigInt(32 + s)) <= (1n << BigInt(s)) && m2 < (1n << 32n) ? { m: Number(BigInt.asIntN(32, m2)), s, add: false } : null; })();
  return small || { m: Number(BigInt.asIntN(32, m - (1n << 32n))), s: l, add: true };
}

// ---- optimiser -----------------------------------------------------------------------------
const fits = (n) => n >= -2048 && n <= 2047;
const IMMOP = new Set(['add', 'and', 'or', 'xor', 'sll', 'srl', 'sra', 'slt', 'sltu']);
const FOLD = { add: '+', sub: '-', mul: '*', and: '&', or: '|', xor: '^', sll: '<<', srl: '>>', sra: '>>' };
function foldOp(op, a, b) { if (op === 'slt') return +(a < b); if (op === 'sltu') return +((a >>> 0) < (b >>> 0)); if (op === 'mulh') return Number((BigInt(a) * BigInt(b)) >> 32n) | 0; if (op === 'mulhu') return Number(BigInt.asIntN(32, (BigInt(a >>> 0) * BigInt(b >>> 0)) >> 32n)); return evalBin(FOLD[op], a, b, op !== 'srl'); }

function usesOf(i) { const u = []; if (i.a !== undefined) u.push(i.a); if (i.b !== undefined) u.push(i.b); if (i.args) u.push(...i.args); return u; }
function link(blocks) { for (const b of blocks) { const l = b.ins[b.ins.length - 1]; b.succ = !l ? [] : l.op === 'jmp' ? [l.t] : l.op === 'br' ? (l.t === l.f ? [l.t] : [l.t, l.f]) : []; } for (const b of blocks) b.pred = []; for (const b of blocks) for (const s of b.succ) s.pred.push(b); }

function optimise(g) {
  // constants held in registers that are written exactly once are constants everywhere
  // (parameters arrive already holding a value, which counts as a write)
  const defs = new Map(); for (const v of g.params) if (v.reg !== undefined) defs.set(v.reg, 1); for (const b of g.blocks) for (const i of b.ins) if (i.d !== undefined) defs.set(i.d, (defs.get(i.d) || 0) + 1);
  const K = new Map(); for (const b of g.blocks) for (const i of b.ins) if (i.op === 'li' && defs.get(i.d) === 1) K.set(i.d, i.imm);
  for (const b of g.blocks) {
    let vn = new Map(), nextV = 1; const val = new Map(), table = new Map(), holder = new Map(); let memEpoch = 0; const symEpoch = new Map();
    const num = (r) => { if (r === 0) { if (!vn.has(0)) { vn.set(0, nextV); val.set(nextV, { k: 0 }); nextV++; } return vn.get(0); } let v = vn.get(r); if (v === undefined) { v = nextV++; vn.set(r, v); if (K.has(r)) val.set(v, { k: K.get(r) }); holder.set(v, r); } return v; };
    const setv = (r, v) => { vn.set(r, v); const h = holder.get(v); if (h === undefined || vn.get(h) !== v) holder.set(v, r); };
    const hold = (v) => { const h = holder.get(v); return h !== undefined && vn.get(h) === v ? h : undefined; };
    const constNum = (k) => { const key = 'k' + k; let v = table.get(key); if (v === undefined) { v = k === 0 ? num(0) : nextV++; table.set(key, v); val.set(v, { k }); } return v; };
    const out = [];
    for (const i of b.ins) {
      const kOf = (r) => (r === undefined ? undefined : val.get(num(r))?.k);
      if (i.a !== undefined && i.op !== 'call') { const h = hold(num(i.a)); if (kOf(i.a) === 0) i.a = 0; else if (h !== undefined && h !== i.d) i.a = h; }
      if (i.b !== undefined) { const h = hold(num(i.b)); if (kOf(i.b) === 0) i.b = 0; else if (h !== undefined) i.b = h; }
      if (i.args) i.args = i.args.map((r) => { if (kOf(r) === 0) return 0; const h = hold(num(r)); return h === undefined ? r : h; });
      if (i.op === 'li') { const v = constNum(i.imm), h = hold(v); if (i.imm === 0) { i.op = 'mv'; i.a = 0; delete i.imm; } else if (h !== undefined && h !== i.d && !g.vars.has(h)) { i.op = 'mv'; i.a = h; delete i.imm; } setv(i.d, v); out.push(i); continue; }
      if (i.op === 'mv') { const v = num(i.a), k = val.get(v)?.k; if (k !== undefined && i.a !== 0) { i.op = 'li'; i.imm = k; delete i.a; } setv(i.d, v); out.push(i); continue; }
      if (FOLD[i.op] || i.op === 'slt' || i.op === 'sltu' || i.op === 'mulh' || i.op === 'mulhu') {
        let ka = kOf(i.a), kb = i.imm !== undefined ? i.imm : kOf(i.b);
        if (COMM.has(i.op) && ka !== undefined && kb === undefined) { const t = i.a; i.a = i.b; i.b = t; const q = i.an; i.an = i.bn; i.bn = q; kb = ka; ka = undefined; }
        if (ka !== undefined && kb !== undefined) { const k = foldOp(i.op, ka, kb); const x = { op: k ? 'li' : 'mv', d: i.d, n: i.n, st: i.st, vn: i.vn }; if (k) x.imm = k; else x.a = 0; setv(i.d, constNum(k)); out.push(x); continue; }
        if (kb !== undefined) {
          if (i.op === 'sub') { i.op = 'add'; kb = -kb | 0; }
          // (x + k1) + k2, within one statement: across two, the second would seem to read the old x
          const inner = val.get(num(i.a)); if (i.op === 'add' && inner?.base !== undefined && inner.st === i.st) { const h = hold(inner.base); if (h !== undefined && fits(inner.add + kb)) { i.a = h; i.an = inner.an; kb = inner.add + kb; } }
          if ((kb === 0 && ['add', 'or', 'xor', 'sll', 'srl', 'sra'].includes(i.op)) || (i.op === 'mul' && kb === 1) || (i.op === 'and' && kb === -1)) { const v = num(i.a); setv(i.d, v); out.push({ op: 'mv', d: i.d, a: i.a, n: i.n, an: i.an, st: i.st, vn: i.vn }); continue; }
          if (IMMOP.has(i.op) && fits(kb)) { i.imm = kb; delete i.b; } else { const c = constNum(kb); let h = hold(c); if (h === undefined) { h = g.v(); out.push({ op: 'li', d: h, imm: kb, n: i.bn, st: i.st }); setv(h, c); } i.b = h; delete i.imm; }
        }
        let x = num(i.a), y = i.imm !== undefined ? 'i' + i.imm : num(i.b); if (COMM.has(i.op) && typeof y === 'number' && x > y) { const t = x; x = y; y = t; }
        const key = `${i.st}|${i.op}|${x}|${y}`, have = table.get(key), h = have === undefined ? undefined : hold(have);
        if (h !== undefined) { setv(i.d, have); out.push({ op: 'mv', d: i.d, a: h, n: i.n, an: i.n, st: i.st, vn: i.vn }); continue; }
        const v = nextV++; table.set(key, v); if (i.op === 'add' && i.imm !== undefined) val.set(v, { base: x, add: i.imm, an: i.an, st: i.st }); vn.set(i.d, v); holder.set(v, i.d); out.push(i); continue;
      }
      if (i.op === 'la' || i.op === 'slot') { const key = i.op === 'la' ? `la|${i.sym.id}|${i.off}` : `sl|${i.slot}`, have = table.get(key), h = have === undefined ? undefined : hold(have); if (h !== undefined) { setv(i.d, have); out.push({ op: 'mv', d: i.d, a: h, n: i.n, st: i.st }); continue; } const v = nextV++; table.set(key, v); vn.set(i.d, v); holder.set(v, i.d); out.push(i); continue; }
      if (i.op === 'ld' || i.op === 'st') {
        if (i.a !== undefined) { const x = val.get(num(i.a)); if (x?.base !== undefined && x.st === i.st && fits(i.off + x.add)) { const h = hold(x.base); if (h !== undefined) { i.a = h; i.an = x.an; i.off += x.add; } } }
        const where = i.sym ? `s${i.sym.id}+${i.off}` : `r${num(i.a)}+${i.off}`, epoch = i.sym ? (symEpoch.get(where) || 0) + '/' + memEpoch : memEpoch;
        if (i.op === 'ld') {
          const key = `ld|${where}|${i.size}${i.sx}|${epoch}`, have = i.vol ? undefined : table.get(key), h = have === undefined ? undefined : hold(have);
          if (h !== undefined) { setv(i.d, have); out.push({ op: 'mv', d: i.d, a: h, n: i.n, an: i.n, st: i.st }); continue; }
          const v = nextV++; if (!i.vol) table.set(key, v); vn.set(i.d, v); holder.set(v, i.d); out.push(i); continue;
        }
        if (i.sym && i.sym.ty.k !== 'arr' && !i.sym.taken) symEpoch.set(where, (symEpoch.get(where) || 0) + 1); else memEpoch++;
        if (i.size === 4 && !i.vol && i.sym) table.set(`ld|${where}|4${i.sym.ty.k === 'int' && i.sym.ty.s}|${(symEpoch.get(where) || 0) + '/' + memEpoch}`, num(i.b));
        out.push(i); continue;
      }
      if (i.op === 'call') { memEpoch++; if (i.d !== undefined) { const v = nextV++; vn.set(i.d, v); holder.set(v, i.d); } out.push(i); continue; }
      if (i.op === 'br') { const ka = kOf(i.a), kb = kOf(i.b); if (ka !== undefined && kb !== undefined) { const t = { eq: ka === kb, ne: ka !== kb, lt: ka < kb, ge: ka >= kb, ltu: (ka >>> 0) < (kb >>> 0), geu: (ka >>> 0) >= (kb >>> 0) }[i.cc]; out.push({ op: 'jmp', t: t ? i.t : i.f, st: i.st }); continue; } }
      out.push(i);
    }
    b.ins = out;
  }
  // thread jumps to jumps, drop what cannot be reached
  const final = (b) => { const seen = new Set(); while (b.ins.length === 1 && b.ins[0].op === 'jmp' && !seen.has(b)) { seen.add(b); b = b.ins[0].t; } return b; };
  for (const b of g.blocks) { const l = b.ins[b.ins.length - 1]; if (!l) continue; if (l.op === 'jmp') l.t = final(l.t); if (l.op === 'br') { l.t = final(l.t); l.f = final(l.f); if (l.t === l.f) b.ins[b.ins.length - 1] = { op: 'jmp', t: l.t, st: l.st }; } }
  link(g.blocks); const live = new Set(), todo = [g.blocks[0]]; while (todo.length) { const b = todo.pop(); if (live.has(b)) continue; live.add(b); todo.push(...b.succ); }
  g.blocks = g.blocks.filter((b) => live.has(b));
  // merge straight-line blocks
  link(g.blocks); for (const b of g.blocks) { if (b.gone) continue; for (;;) { const l = b.ins[b.ins.length - 1]; if (!l || l.op !== 'jmp' || l.t === b || l.t.pred.length !== 1 || l.t === g.blocks[0]) break; const t = l.t; b.ins.pop(); b.ins.push(...t.ins); t.gone = true; b.succ = t.succ; for (const s of t.succ) s.pred = s.pred.map((x) => (x === t ? b : x)); } }
  g.blocks = g.blocks.filter((b) => !b.gone); link(g.blocks);
  dce(g);
}
function liveness(blocks, uses, defsOf) {
  for (const b of blocks) { b.use = new Set(); b.def = new Set(); for (const i of b.ins) { for (const u of uses(i)) if (!b.def.has(u)) b.use.add(u); for (const d of defsOf(i)) b.def.add(d); } b.in = new Set(b.use); b.out = new Set(); }
  for (let ch = true; ch;) { ch = false; for (let k = blocks.length - 1; k >= 0; k--) { const b = blocks[k]; for (const s of b.succ) for (const x of s.in) if (!b.out.has(x)) { b.out.add(x); if (!b.def.has(x) && !b.in.has(x)) { b.in.add(x); } ch = true; } } }
}
function dce(g) {
  for (let again = true; again;) {
    again = false; liveness(g.blocks, usesOf, (i) => (i.d !== undefined ? [i.d] : []));
    for (const b of g.blocks) { const live = new Set(b.out), keep = []; for (let k = b.ins.length - 1; k >= 0; k--) { const i = b.ins[k]; if (i.d !== undefined && PURE.has(i.op) && !live.has(i.d) && !i.vol) { again = true; continue; } if (i.op === 'mv' && i.a === i.d) { again = true; continue; } if (i.op === 'call' && i.d !== undefined && !live.has(i.d)) delete i.d; if (i.d !== undefined) live.delete(i.d); for (const u of usesOf(i)) live.add(u); keep.push(i); } b.ins = keep.reverse(); }
  }
}
// x = temp computed just above and used nowhere else: compute straight into x
function retarget(g) {
  const uses = new Map(), defs = new Map(); for (const b of g.blocks) for (const i of b.ins) { for (const u of usesOf(i)) uses.set(u, (uses.get(u) || 0) + 1); if (i.d !== undefined) defs.set(i.d, (defs.get(i.d) || 0) + 1); }
  for (const b of g.blocks) for (let k = 1; k < b.ins.length; k++) { const m = b.ins[k]; if (m.op !== 'mv' || m.a < 32 || uses.get(m.a) !== 1 || defs.get(m.a) !== 1) continue; const p = b.ins[k - 1]; if (p.d !== m.a || !(PURE.has(p.op) || p.op === 'call')) continue; p.d = m.d; p.vn = m.vn; p.dn = m.n; b.ins.splice(k, 1); k--; }
}

// ---- register allocation: iterated coalescing on an interference graph ---------------------
const ARG = [10, 11, 12, 13, 14, 15, 16, 17], CALLER = [5, 6, 7, 28, 29, 30, 31, ...ARG], CALLEE = [8, 9, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27];
const POOL = [...[15, 14, 13, 12, 11, 10, 16, 17], 5, 6, 7, 28, 29, 30, 31, ...CALLEE], KREG = POOL.length, INPOOL = new Set(POOL);

function lower(g, f) {                                   // calls and returns through the real registers
  for (const b of g.blocks) {
    const out = [];
    if (b === g.blocks[0]) f.params.forEach((p, k) => { const v = g.params[k]; if (v.reg !== undefined) out.push({ op: 'mv', d: v.reg, a: ARG[k], n: v.node, st: 0, plumb: 'param', vn: v }); else { const d = g.v(); out.push({ op: 'slot', d, slot: v.slot, st: 0, plumb: 'param' }); out.push({ op: 'st', a: d, off: 0, b: ARG[k], size: p.ty.size, st: 0, plumb: 'param', n: v.node, bn: v.node }); } });
    for (const i of b.ins) {
      if (i.op === 'call') { i.args.forEach((r, k) => out.push({ op: 'mv', d: ARG[k], a: r, n: i.argn[k], an: i.argn[k], st: i.st, plumb: 'arg', call: i.fn })); out.push({ op: 'call', fn: i.fn, n: i.n, st: i.st, nargs: i.args.length }); if (i.d !== undefined) out.push({ op: 'mv', d: i.d, a: 10, n: i.n, an: i.n, st: i.st, plumb: 'result', vn: i.vn }); } else if (i.op === 'ret') { if (i.a !== undefined) out.push({ op: 'mv', d: 10, a: i.a, n: i.n, an: i.an, st: i.st, plumb: 'ret' }); out.push({ op: 'ret', st: i.st, hasv: i.a !== undefined }); } else out.push(i);
    }
    b.ins = out;
  }
}
const mUses = (i) => { const u = []; if (i.a) u.push(i.a); if (i.b) u.push(i.b); if (i.op === 'call') for (let k = 0; k < i.nargs; k++) u.push(ARG[k]); if (i.op === 'ret' && i.hasv) u.push(10); return u; };
const mDefs = (i) => (i.op === 'call' ? CALLER : i.d ? [i.d] : []);

// A copy into a variable disappears when both sides get the same register. Then whatever made
// the value writes the variable, and the debug map has to say so.
function inherit(g, col) {
  const uses = new Map(), defs = new Map(), todo = [], gone = (i) => i.op === 'mv' && i.a >= 32 && col(i.d) === col(i.a);
  for (const b of g.blocks) for (const i of b.ins) { for (const u of mUses(i)) uses.set(u, (uses.get(u) || 0) + 1); if (i.d >= 32) { if (!defs.has(i.d)) defs.set(i.d, []); defs.get(i.d).push(i); } if (i.vn && gone(i)) todo.push(i); }
  while (todo.length) { const m = todo.pop(); if (uses.get(m.a) !== 1) continue; for (const p of defs.get(m.a) || []) if (!p.vn && !p.plumb) { p.vn = m.vn; p.dn = m.dn || m.n; if (gone(p)) todo.push(p); } }
}
function allocate(g) {
  for (let round = 0; ; round++) {
    if (round > 20) throw new Error('register allocation does not converge');
    link(g.blocks); liveness(g.blocks, mUses, mDefs);
    const adj = new Map(), deg = new Map(), moves = [], movesOf = new Map(), cost = new Map(), alias = new Map(), color = new Map();
    const node = (v) => { if (!adj.has(v)) { adj.set(v, new Set()); deg.set(v, v < 32 ? 1e9 : 0); } return adj.get(v); };
    const edge = (u, v) => { if (u === v || (u < 32 && v < 32)) return; if (u < 32 && !INPOOL.has(u)) return; if (v < 32 && !INPOOL.has(v)) return; const a = node(u), b = node(v); if (a.has(v)) return; a.add(v); b.add(u); if (u >= 32) deg.set(u, deg.get(u) + 1); if (v >= 32) deg.set(v, deg.get(v) + 1); };
    for (const b of g.blocks) {
      const live = new Set(b.out), w = 10 ** Math.min(b.depth, 6);
      for (let k = b.ins.length - 1; k >= 0; k--) {
        const i = b.ins[k], us = mUses(i), ds = mDefs(i);
        if (i.op === 'mv' && i.a) { live.delete(i.a); const m = { u: i.d, v: i.a, w }; if (i.d !== i.a && (i.d >= 32 || INPOOL.has(i.d)) && (i.a >= 32 || INPOOL.has(i.a))) { moves.push(m); for (const x of [i.d, i.a]) { if (!movesOf.has(x)) movesOf.set(x, []); movesOf.get(x).push(m); } } }
        for (const d of ds) live.add(d); for (const d of ds) for (const l of live) edge(l, d); for (const d of ds) live.delete(d); for (const u of us) live.add(u);
        for (const x of [...us, ...ds]) if (x >= 32) { node(x); cost.set(x, (cost.get(x) || 0) + w); }
      }
    }
    const find = (x) => { while (alias.has(x)) x = alias.get(x); return x; };
    const removed = new Set(), stack = [], frozen = new Set(); const nbr = (x) => [...adj.get(x)].filter((y) => !removed.has(y) && !alias.has(y));
    const active = new Set([...adj.keys()].filter((x) => x >= 32)); const movable = (x) => (movesOf.get(x) || []).some((m) => !m.done && !frozen.has(m) && find(m.u) !== find(m.v));
    const drop = (x) => { removed.add(x); active.delete(x); stack.push(x); for (const y of adj.get(x)) if (y >= 32 && !removed.has(y) && !alias.has(y)) deg.set(y, deg.get(y) - 1); };
    moves.sort((a, b) => b.w - a.w);
    for (;;) {
      let did = false;
      for (const x of [...active]) if (deg.get(x) < KREG && !movable(x)) { drop(x); did = true; } if (did) continue;
      for (const m of moves) {
        if (m.done) continue; let u = find(m.u), v = find(m.v); if (removed.has(u) || removed.has(v)) { m.done = true; continue; } if (u === v) { m.done = true; did = true; break; } if (v < 32) { const t = u; u = v; v = t; } if (v < 32 || adj.get(u)?.has(v)) { m.done = true; did = true; break; }
        node(u); const ok = u < 32 ? nbr(v).every((t) => t < 32 || deg.get(t) < KREG || adj.get(t).has(u)) : (() => { const s = new Set([...nbr(u), ...nbr(v)]); let k = 0; for (const t of s) if (t < 32 || deg.get(t) >= KREG) k++; return k < KREG; })();
        if (ok && !(u < 32 && g.noreg?.has(v))) { m.done = true; alias.set(v, u); active.delete(v); for (const t of adj.get(v)) { if (removed.has(t) || alias.has(t)) continue; if (adj.get(t).has(u)) { if (t >= 32) deg.set(t, deg.get(t) - 1); } else { adj.get(t).add(u); adj.get(u).add(t); if (u >= 32) deg.set(u, deg.get(u) + 1); } } if (movesOf.has(v)) movesOf.set(u, [...(movesOf.get(u) || []), ...movesOf.get(v)]); cost.set(u, (cost.get(u) || 0) + (cost.get(v) || 0)); did = true; break; }
      }
      if (did) continue;
      let low = null; for (const x of active) if (deg.get(x) < KREG) { low = x; break; } if (low !== null) { for (const m of movesOf.get(low) || []) frozen.add(m); continue; }
      let worst = null, wc = Infinity; for (const x of active) { const c = (cost.get(x) || 0) / deg.get(x) + (g.temps?.has(x) ? 1e9 : 0); if (c < wc) { wc = c; worst = x; } } if (worst === null) break; for (const m of movesOf.get(worst) || []) frozen.add(m); drop(worst);
    }
    const spilled = []; while (stack.length) { const x = stack.pop(), bad = new Set(); for (const y of adj.get(x)) { const z = find(y); if (z < 32) bad.add(z); else if (color.has(z)) bad.add(color.get(z)); } const c = POOL.find((r) => !bad.has(r)); if (c === undefined) spilled.push(x); else color.set(x, c); }
    if (!spilled.length) { const col = (v) => { if (v === undefined || v < 32) return v; const r = find(v); return r < 32 ? r : color.get(r) ?? 15; }; inherit(g, col); for (const b of g.blocks) { for (const i of b.ins) { if (i.d !== undefined) i.d = col(i.d); if (i.a !== undefined) i.a = col(i.a); if (i.b !== undefined) i.b = col(i.b); } b.ins = b.ins.filter((i) => !(i.op === 'mv' && i.d === i.a)); } return; }
    g.temps = g.temps || new Set();
    for (const s of spilled) { const slot = g.slots.length; g.slots.push({ size: 4, name: 'spill' }); for (const b of g.blocks) { const out = []; for (const i of b.ins) { const ru = (r) => r !== undefined && r >= 32 && find(r) === s; if (ru(i.a) || ru(i.b)) { const t = g.v(); g.temps.add(t); out.push({ op: 'ldslot', d: t, slot, st: i.st, plumb: 'spill', n: ru(i.a) ? i.an : i.bn }); if (ru(i.a)) i.a = t; if (ru(i.b)) i.b = t; } out.push(i); if (i.d !== undefined && i.d >= 32 && find(i.d) === s) { const t = g.v(); g.temps.add(t); i.d = t; out.push({ op: 'stslot', b: t, slot, st: i.st, plumb: 'spill', n: i.n }); } } b.ins = out; } }
  }
}

// ---- emitting machine code -----------------------------------------------------------------
const enc = {
  R: (f7, f3, d, a, b) => (f7 << 25) | (b << 20) | (a << 15) | (f3 << 12) | (d << 7) | 0x33,
  I: (f3, d, a, imm, op = 0x13) => ((imm & 0xfff) << 20) | (a << 15) | (f3 << 12) | (d << 7) | op,
  S: (f3, a, b, imm) => (((imm >> 5) & 127) << 25) | (b << 20) | (a << 15) | (f3 << 12) | ((imm & 31) << 7) | 0x23,
  B: (f3, a, b, o) => (((o >> 12) & 1) << 31) | (((o >> 5) & 63) << 25) | (b << 20) | (a << 15) | (f3 << 12) | (((o >> 1) & 15) << 8) | (((o >> 11) & 1) << 7) | 0x63,
  U: (d, imm, op) => (imm & 0xfffff000) | (d << 7) | op,
  J: (d, o) => (((o >> 20) & 1) << 31) | (((o >> 1) & 1023) << 21) | (((o >> 11) & 1) << 20) | (((o >> 12) & 255) << 12) | (d << 7) | 0x6f,
};
const F3 = { add: 0, sll: 1, slt: 2, sltu: 3, xor: 4, srl: 5, sra: 5, or: 6, and: 7, sub: 0, mul: 0, mulh: 1, mulhu: 3 }, BR = { eq: 0, ne: 1, lt: 4, ge: 5, ltu: 6, geu: 7 }, NOT = { eq: 'ne', ne: 'eq', lt: 'ge', ge: 'lt', ltu: 'geu', geu: 'ltu' };
const SP = 2, GP = 3, RA = 1;

export function compileC(src, { optimize = true } = {}) {
  const u = parse(src), globals = new Map(), funcs = new Map(), wanted = new Set(), strings = new Map();
  const fixed = { screen: { ty: arr(arr(T.byte, SCREEN_W), SCREEN_H), addr: MAP.SCREEN }, keys: { ty: T.int, addr: MAP.KEYS, vol: true }, ticks: { ty: T.int, addr: MAP.TICKS, vol: true } };
  for (const [k, v] of Object.entries(fixed)) globals.set(k, { name: k, ...v });
  let sid = 0; const symbols = [];
  const fail = (m, n) => { throw new CompileError(m, n.s, n.line); };
  for (const v of u.globals) {
    if (v.q.extern && fixed[v.name]) continue; if (globals.has(v.name)) fail(`'${v.name}' is already declared`, v); if (v.ty.k === 'void') fail('a variable cannot be void', v);
    if (v.ty.k === 'arr' && v.ty.n < 0) { const n = v.init ? (v.init.t === 'list' ? v.init.l.length : v.init.t === 'str' ? v.init.v.length + 1 : -1) : -1; if (n < 0) fail('array size missing', v); v.ty = arr(v.ty.of, n); }
    const s = { id: sid++, name: v.name, ty: v.ty, init: v.init, line: v.line, vol: !!v.q.volatile, decl: v, constant: !!v.q.const }; globals.set(v.name, s); symbols.push(s);
  }
  const rt = parse(RUNTIME); rt.funcs.forEach((f) => { f.runtime = true; });
  const addFns = (list) => { for (const f of list) { const o = funcs.get(f.name); if (o && o.body && f.body) fail(`'${f.name}' is already defined`, f); if (!o || f.body) funcs.set(f.name, f); } }; addFns(rt.funcs); addFns(u.funcs);
  const main = funcs.get('main'); if (!main || !main.body) throw new CompileError("there is no main()", 0, 1);
  const env = { globals, funcs, want: (n) => wanted.add(n), string: (v) => { const k = v.join(','); let s = strings.get(k); if (!s) { s = { id: sid++, name: 'string', ty: arr(T.byte, v.length + 1), str: v, constant: true }; strings.set(k, s); symbols.push(s); } return s; } };
  // strings have to exist before offsets are handed out
  for (const n of u.nodes) if (n && n.t === 'str') env.string(n.v);
  // small things first, so that they are one instruction away
  let off = 0; for (const s of [...symbols].sort((a, b) => a.ty.size - b.ty.size)) { const al = s.ty.size >= 4 ? 4 : s.ty.size === 2 ? 2 : 1; off = (off + al - 1) & -al; s.off = off; off += s.ty.size; } const dataSize = (off + 15) & ~15;
  const near = (s, o) => fits(s.off + o - 2048);
  const takenIn = (f) => { const t = new Set(); const walk = (x) => { if (!x || typeof x !== 'object') return; if (Array.isArray(x)) { x.forEach(walk); return; } if (x.t === 'addr' && x.a.t === 'id') { t.add(x.a.name); const g = globals.get(x.a.name); if (g) g.taken = true; } for (const k of ['a', 'b', 'c', 'i', 'l', 'x', 'y', 'n', 'd', 'init', 'args']) if (x[k]) walk(x[k]); }; walk(f.body); return t; };
  for (const f of [...u.funcs, ...rt.funcs]) if (f.body) f.taken = takenIn(f);

  // ---- functions, starting from main
  const code = [], dbg = [], fnInfo = [], fix = [], done = new Map(), queue = ['main'], blocksOut = [];
  const put = (w, i, extra) => { code.push(w | 0); dbg.push({ st: i?.st || 0, n: i?.n || 0, an: i?.an || 0, bn: i?.bn || 0, plumb: i?.plumb || null, vn: i?.vn ? i.vn.name : null, dn: i?.dn || 0, ...extra }); };
  // start-up: set the stack and data pointers, call main, and stop the clock if it returns
  const emitLi = (d, k, i, extra) => { if (fits(k)) put(enc.I(0, d, 0, k), i, extra); else { const hi = (k + 0x800) & 0xfffff000, lo = (k - hi) | 0; put(enc.U(d, hi, 0x37), lo ? { ...i, vn: undefined } : i, extra); if (lo) put(enc.I(0, d, d, lo), i, extra); } };
  put(enc.U(SP, MAP.STACK, 0x37), { plumb: 'start' }); const gpAt = code.length; put(0, { plumb: 'start' }); put(0, { plumb: 'start' });
  fix.push({ at: code.length, fn: 'main' }); put(0, { plumb: 'start' }, { call: 'main' }); const idle = code.length; emitLi(5, WAIT_HI, { plumb: 'start' }); put(enc.S(2, 5, 0, WAIT_LO), { plumb: 'start' }); put(enc.J(0, (idle - code.length) * 4), { plumb: 'start' });
  fnInfo.push({ name: '(start)', from: 0, to: code.length, line: 0 }); blocksOut.push({ fn: 0, from: 0, to: code.length, cd: [] }); for (const d of dbg) { d.f = 0; d.bk = 0; }

  while (queue.length) {
    const name = queue.shift(); if (done.has(name)) continue; const f = funcs.get(name); if (!f.body) fail(`'${name}' is declared but never defined`, f);
    const unit = f.runtime ? rt : u, g = new Gen(unit, f, env); g.st = 0;
    g.params = f.params.map((p) => { const v = g.declare(p); const nd = { t: 'id', id: unit.nodes.length, s: p.s, e: p.e, line: p.line, name: p.name }; unit.nodes.push(nd); v.node = f.runtime ? 0 : nd.id; return v; });
    g.use(g.blocks[0]); g.stmt(f.body); if (!g.cur.done) { g.emit({ op: 'ret' }); g.cur.done = true; }
    for (const b of g.blocks) { if (!b.ins.length || !['jmp', 'br', 'ret'].includes(b.ins[b.ins.length - 1].op)) b.ins.push({ op: 'ret', st: 0 }); }
    g.blocks.sort((a, b) => (a.order || 1e9) - (b.order || 1e9)); link(g.blocks);
    if (optimize) { optimise(g); optimise(g); retarget(g); dce(g); } else { for (const b of g.blocks) for (const i of b.ins) if (i.imm !== undefined && i.op !== 'li' && !(IMMOP.has(i.op) && fits(i.imm))) { i.big = i.imm; } for (const b of g.blocks) { const o = []; for (const i of b.ins) { if (i.big !== undefined) { const t = g.v(); o.push({ op: 'li', d: t, imm: i.big, st: i.st, n: i.bn }); i.b = t; delete i.imm; delete i.big; } o.push(i); } b.ins = o; } const live = new Set(), todo = [g.blocks[0]]; while (todo.length) { const b = todo.pop(); if (live.has(b)) continue; live.add(b); todo.push(...b.succ); } g.blocks = g.blocks.filter((b) => live.has(b)); }
    // loads and stores the addressing mode cannot reach
    for (const b of g.blocks) { const o = []; for (const i of b.ins) { if ((i.op === 'ld' || i.op === 'st') && ((i.sym && !near(i.sym, i.off)) || (!i.sym && !fits(i.off)))) { const t = g.v(); if (i.sym) { o.push({ op: 'la', d: t, sym: i.sym, off: i.off, st: i.st, n: i.an }); delete i.sym; i.off = 0; i.a = t; } else { const k = g.v(); o.push({ op: 'li', d: k, imm: i.off, st: i.st, n: 0 }, { op: 'add', d: t, a: i.a, b: k, st: i.st, n: i.an, an: i.an }); i.a = t; i.off = 0; } } if (i.op === 'slot') g.usesSlots = true; o.push(i); } b.ins = o; }
    lower(g, f); allocate(g);
    for (const b of g.blocks) for (const i of b.ins) if (i.op === 'call' && !done.has(i.fn)) queue.push(i.fn);
    // frame: saved registers, then locals
    let size = 0; g.slots.forEach((s) => { s.at = size; size += s.size; }); const used = new Set(); let calls = false; for (const b of g.blocks) for (const i of b.ins) { for (const d of i.op === 'call' ? [] : mDefs(i)) used.add(d); if (i.op === 'call') calls = true; }
    const save = CALLEE.filter((r) => used.has(r)); if (calls) save.push(RA); const frame = (size + 4 * save.length + 15) & ~15; if (frame > 2000) fail('too many local variables; make the big arrays global', f);
    const fi = fnInfo.length, from = code.length; done.set(name, from); const firstBlock = blocksOut.length; const mark = (k0, bk) => { for (let k = k0; k < code.length; k++) { dbg[k].f = fi; dbg[k].bk = bk; if (f.runtime) dbg[k].rt = true; } };
    g.blocks.forEach((b, bi) => { b.at = -1; b.out_ = firstBlock + bi; });
    const plumb = (k, r) => ({ plumb: k, st: 0, n: 0, reg: r });
    if (frame) { put(enc.I(0, SP, SP, -frame), plumb('frame')); save.forEach((r, k) => put(enc.S(2, SP, r, size + 4 * k), plumb('save', r))); }
    const local = [];
    g.blocks.forEach((b, bi) => {
      const k0 = bi ? code.length : from; b.at = code.length; const next = g.blocks[bi + 1];
      for (const i of b.ins) {
        switch (i.op) {
          case 'li': emitLi(i.d, i.imm, i); break;
          case 'mv': put(enc.I(0, i.d, i.a, 0), i); break;
          case 'la': if (near(i.sym, i.off)) put(enc.I(0, i.d, GP, i.sym.off + i.off - 2048), i); else { fix.push({ at: code.length, sym: i.sym, off: i.off }); put(enc.U(i.d, 0, 0x37), i); put(enc.I(0, i.d, i.d, 0), i); } break;
          case 'slot': put(enc.I(0, i.d, SP, g.slots[i.slot].at), i); break;
          case 'ldslot': put(enc.I(2, i.d, SP, g.slots[i.slot].at, 3), i); break; case 'stslot': put(enc.S(2, SP, i.b, g.slots[i.slot].at), i); break;
          case 'ld': { const f3 = { 1: i.sx ? 0 : 4, 2: i.sx ? 1 : 5, 4: 2 }[i.size]; put(i.sym ? enc.I(f3, i.d, GP, i.sym.off + i.off - 2048, 3) : enc.I(f3, i.d, i.a, i.off, 3), i); break; }
          case 'st': { const f3 = { 1: 0, 2: 1, 4: 2 }[i.size]; put(i.sym ? enc.S(f3, GP, i.b, i.sym.off + i.off - 2048) : enc.S(f3, i.a, i.b, i.off), i); break; }
          case 'call': fix.push({ at: code.length, fn: i.fn }); put(0, i, { call: i.fn }); break;
          case 'ret': if (frame) { save.forEach((r, k) => put(enc.I(2, r, SP, size + 4 * k, 3), plumb('restore', r))); put(enc.I(0, SP, SP, frame), plumb('frame')); } put(enc.I(0, 0, RA, 0, 0x67), { st: i.st, plumb: 'return' }, { ret: true }); break;
          case 'jmp': if (i.t !== next) { local.push({ at: code.length, t: i.t }); put(0, { st: i.st, plumb: 'jump' }); } break;
          case 'br': { let { cc, t, f: fl } = i; if (t === next) { cc = NOT[cc]; const x = t; t = fl; fl = x; } local.push({ at: code.length, t, cc, a: i.a, b: i.b }); put(0, i, { branch: true, taken: t === i.t }); if (fl !== next) { local.push({ at: code.length, t: fl }); put(0, { st: i.st, plumb: 'jump' }); } break; }
          default: { const imm = i.imm !== undefined; if (imm) put(enc.I(F3[i.op], i.d, i.a, i.op === 'sra' ? (i.imm & 31) | 0x400 : ['sll', 'srl'].includes(i.op) ? i.imm & 31 : i.imm), i); else put(enc.R(i.op === 'sub' || i.op === 'sra' ? 0x20 : /^mul/.test(i.op) ? 1 : 0, F3[i.op], i.d, i.a, i.b), i); }
        }
      }
      mark(k0, b.out_);
    });
    for (const x of local) { const d = (x.t.at - x.at) * 4; if (x.cc && (d < -4096 || d > 4094)) fail('a function is too long for its branches; split it up', f); code[x.at] = (x.cc ? enc.B(BR[x.cc], x.a, x.b, d) : enc.J(0, d)) | 0; }
    fnInfo.push({ name, from, to: code.length, line: f.runtime ? 0 : f.line, s: f.s, e: f.e, runtime: !!f.runtime, params: f.params.map((p) => p.name) });
    const cd = controlDependence(g.blocks); g.blocks.forEach((b, bi) => { const end = bi + 1 < g.blocks.length ? g.blocks[bi + 1].at : code.length; blocksOut.push({ fn: fi, from: bi ? b.at : from, to: end, cd: cd.get(b).map((c) => { let k = (c.out_ - firstBlock + 1 < g.blocks.length ? g.blocks[c.out_ - firstBlock + 1].at : code.length) - 1; while (k >= 0 && !dbg[k].branch) k--; return k; }).filter((k) => k >= 0) }); });
  }
  const dataAt = (code.length * 4 + 15) & ~15, gp = dataAt + 2048; if (dataAt + dataSize > MAP.STACK - 2048) throw new CompileError('the program does not fit in memory', 0, 1);
  { const hi = (gp + 0x800) & 0xfffff000; code[gpAt] = enc.U(GP, hi, 0x37) | 0; code[gpAt + 1] = enc.I(0, GP, GP, (gp - hi) | 0) | 0; }
  for (const x of fix) { if (x.fn) code[x.at] = enc.J(RA, (done.get(x.fn) - x.at) * 4) | 0; else { const a = dataAt + x.sym.off + x.off, hi = (a + 0x800) & 0xfffff000; code[x.at] |= hi; code[x.at + 1] |= ((a - hi) & 0xfff) << 20; } }
  // initial data
  const image = new Uint8Array(dataAt + dataSize); new Int32Array(image.buffer, 0, code.length).set(code);
  const poke = (at, size, v) => { for (let k = 0; k < size; k++) image[at + k] = v >> (8 * k); };
  const fill = (at, ty, init) => {
    if (init.t === 'list') { if (ty.k !== 'arr') fail('too many braces', init); if (init.l.length > ty.n) fail(`${init.l.length} values for ${ty.n} places`, init); init.l.forEach((x, k) => fill(at + k * ty.of.size, ty.of, x)); return; }
    if (init.t === 'str') { if (ty.k === 'arr') { if (init.v.length > ty.n) fail('string is too long', init); init.v.forEach((c, k) => poke(at + k, 1, c)); } else poke(at, 4, dataAt + env.string(init.v).off); return; }
    const k = u.foldConst(init); if (k === null) fail('this must be a constant', init); if (ty.k === 'arr') fail('initialise the array with { }', init); poke(at, ty.size, k);
  };
  for (const s of symbols) { s.at = dataAt + s.off; if (s.init) fill(s.at, s.ty, s.init); if (s.str) s.str.forEach((c, k) => poke(s.at + k, 1, c)); }
  const vars = symbols.filter((s) => s.name !== 'string').map((s) => ({ name: s.name, at: s.at, size: s.ty.size, ty: tyName(s.ty), t: s.ty, line: s.line, constant: s.constant }));
  for (const [k, v] of Object.entries(fixed)) vars.push({ name: k, at: v.addr, size: v.ty.size, ty: tyName(v.ty), t: v.ty, device: true });
  return { image, code: Int32Array.from(code), dbg, fns: fnInfo, blocks: blocksOut, vars, nodes: u.nodes, stmts: u.stmts, notes: u.notes, lineStart: u.lineStart, src, dataAt };
}

// Which branches decide whether a block runs (Ferrante, Ottenstein and Warren).
function controlDependence(blocks) {
  const N = blocks.length, EXIT = N, id = new Map(blocks.map((b, i) => [b, i])), succ = blocks.map((b) => (b.succ.length ? b.succ.map((s) => id.get(s)) : [EXIT])); succ.push([]);
  // An endless loop never gets to the end, so pretend that it could stop between two rounds.
  // The extra node sits on the way back to its top, where it makes nothing in the loop depend
  // on a branch that does not really decide it.
  for (;;) {
    const pred = succ.map(() => []); succ.forEach((l, i) => l.forEach((s) => pred[s].push(i))); const ok = new Set([EXIT]), q = [EXIT]; while (q.length) for (const p of pred[q.pop()]) if (!ok.has(p)) { ok.add(p); q.push(p); }
    let k = 0; while (k < N && (ok.has(k) || !pred[k].some((p) => p >= k && !ok.has(p)))) k++; if (k === N) break;
    const v = succ.push([k, EXIT]) - 1; for (const p of pred[k]) if (p >= k) succ[p] = succ[p].map((s) => (s === k ? v : s));
  }
  const all = new Set(succ.keys()), pd = succ.map((_, i) => (i === EXIT ? new Set([EXIT]) : new Set(all)));
  for (let ch = true; ch;) { ch = false; for (let i = succ.length - 1; i >= 0; i--) { if (i === EXIT) continue; let s = null; for (const x of succ[i]) s = s ? new Set([...s].filter((y) => pd[x].has(y))) : new Set(pd[x]); s.add(i); if (s.size !== pd[i].size) { pd[i] = s; ch = true; } } }
  const out = new Map(blocks.map((b) => [b, []])); for (let a = 0; a < N; a++) { if (succ[a].length < 2) continue; for (const b of succ[a]) for (const x of pd[b]) if (x < N && !(pd[a].has(x) && x !== a)) { const l = out.get(blocks[x]); if (!l.includes(blocks[a])) l.push(blocks[a]); } }
  return out;
}

// ---- disassembler --------------------------------------------------------------------------
export const REG = ['zero', 'ra', 'sp', 'gp', 'tp', 't0', 't1', 't2', 's0', 's1', 'a0', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 's2', 's3', 's4', 's5', 's6', 's7', 's8', 's9', 's10', 's11', 't3', 't4', 't5', 't6'];
export function decode(i) {
  const op = i & 127, d = (i >>> 7) & 31, f3 = (i >>> 12) & 7, a = (i >>> 15) & 31, b = (i >>> 20) & 31, f7 = i >>> 25, iI = i >> 20, iS = ((i >> 25) << 5) | d;
  const iB = ((i >> 31) << 12) | (((i >>> 7) & 1) << 11) | (((i >>> 25) & 63) << 5) | (((i >>> 8) & 15) << 1), iJ = ((i >> 31) << 20) | (((i >>> 12) & 255) << 12) | (((i >>> 20) & 1) << 11) | (((i >>> 21) & 1023) << 1);
  const r = { op, d: 0, a: 0, b: 0, imm: 0, kind: 'bad', name: '???' };
  if (op === 0x33) { r.kind = 'alu'; r.d = d; r.a = a; r.b = b; r.name = f7 === 1 ? ['mul', 'mulh', 'mulhsu', 'mulhu'][f3] || '???' : f7 === 32 ? { 0: 'sub', 5: 'sra' }[f3] : ['add', 'sll', 'slt', 'sltu', 'xor', 'srl', 'or', 'and'][f3]; } else if (op === 0x13) { r.kind = 'alui'; r.d = d; r.a = a; r.imm = f3 === 1 || f3 === 5 ? b : iI; r.name = ['addi', 'slli', 'slti', 'sltiu', 'xori', f7 === 32 ? 'srai' : 'srli', 'ori', 'andi'][f3]; } else if (op === 3) { r.kind = 'load'; r.d = d; r.a = a; r.imm = iI; r.name = ['lb', 'lh', 'lw', '???', 'lbu', 'lhu'][f3] || '???'; } else if (op === 0x23) { r.kind = 'store'; r.a = a; r.b = b; r.imm = iS; r.name = ['sb', 'sh', 'sw'][f3] || '???'; } else if (op === 0x63) { r.kind = 'branch'; r.a = a; r.b = b; r.imm = iB; r.name = ['beq', 'bne', '???', '???', 'blt', 'bge', 'bltu', 'bgeu'][f3]; } else if (op === 0x37) { r.kind = 'lui'; r.d = d; r.imm = i & 0xfffff000; r.name = 'lui'; } else if (op === 0x17) { r.kind = 'auipc'; r.d = d; r.imm = i & 0xfffff000; r.name = 'auipc'; } else if (op === 0x6f) { r.kind = 'jal'; r.d = d; r.imm = iJ; r.name = 'jal'; } else if (op === 0x67) { r.kind = 'jalr'; r.d = d; r.a = a; r.imm = iI; r.name = 'jalr'; }
  return r;
}
export function disasm(i, pc = 0) {
  const r = decode(i), R = REG, hex = (n) => '0x' + (n >>> 0).toString(16);
  switch (r.kind) {
    case 'alu': return `${r.name} ${R[r.d]}, ${R[r.a]}, ${R[r.b]}`; case 'alui': if (i === 0x13) return 'nop'; if (r.name === 'addi' && r.a === 0) return `li ${R[r.d]}, ${r.imm}`; if (r.name === 'addi' && r.imm === 0) return `mv ${R[r.d]}, ${R[r.a]}`; return `${r.name} ${R[r.d]}, ${R[r.a]}, ${r.imm}`;
    case 'load': return `${r.name} ${R[r.d]}, ${r.imm}(${R[r.a]})`; case 'store': return `${r.name} ${R[r.b]}, ${r.imm}(${R[r.a]})`; case 'branch': return `${r.name} ${R[r.a]}, ${R[r.b]}, ${hex(pc + r.imm)}`;
    case 'lui': case 'auipc': return `${r.name} ${R[r.d]}, ${hex(r.imm >>> 12)}`; case 'jal': return r.d ? `jal ${hex(pc + r.imm)}` : `j ${hex(pc + r.imm)}`; case 'jalr': return r.d === 0 && r.a === 1 && !r.imm ? 'ret' : `jalr ${R[r.d]}, ${r.imm}(${R[r.a]})`;
  } return '.word ' + hex(i);
}
