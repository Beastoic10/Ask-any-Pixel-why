"""mul.py: MUL, MULH, MULHSU and MULHU, proved on the gates.

No solver can multiply two 32-bit unknowns, so the array is taken apart at its own seams. Every
step works on the A/B arrays of the netlist; names are never used to decide anything.

  L1  operands   under a multiply instruction a = rs1, b = rs2, and as/bs are the sign bits the
                 instruction asks for (all encodings of the decoder's inputs enumerated)
  L2  cells      for every cell (i,j) of the 33-wide array, on all values of its inputs:
                 s + 2c = pp + s(i-1,j+1) + c(i-1,j), with pp = a_j*b_i, or 1 - b_i*as in the
                 sign column, or 1 - a_j*bs in the last row. The walk from a cell's outputs must
                 stop at exactly these nets, so this checks the wiring as well.
  L3  sum        the 1,121 cell equations, multiplied by 2^(i+j) and added up, cancel to
                 low + 2^32*(S + 2C + 2) = a*b - 2^32*(as*b + bs*a)   (mod 2^64)
                 i.e. the product of the sign-extended operands. Done on exact integers.
  L4  adder      the last adder computes ~(S + 2C + 2) as ~S + 2~C: z3, all 2^63 inputs
  L5  output     mul = low half for MUL, high half otherwise (all select values enumerated)
"""
import json
import random
import sys
import time

import z3


class Fail(Exception):
    pass


class Netlist:
    def __init__(self, path):
        d = json.load(open(path))
        self.A, self.B, self.kind = d['A'], d['B'], d['kind']
        self.names, self.probes, self.inputs = d['names'], d['probes'], d['inputs']
        self.isq = set()
        for l in d['latchCells']:
            self.isq.add(l['q'])
            self.isq.add(l['qn'])
        self.cls = {}
        self.table = {}

    def canon(self, x):
        """(representative, inverted): equal up to inverter pairs and duplicated gates."""
        st = [x]
        while st:
            n = st[-1]
            if n in self.cls:
                st.pop()
                continue
            if self.kind[n] != 2 or n in self.isq:
                self.cls[n] = (n, 0)
                st.pop()
                continue
            a, b = self.A[n], self.B[n]
            miss = [k for k in (a, b) if k not in self.cls]
            if miss:
                st.extend(miss)
                continue
            p, q = self.cls[a], self.cls[b]
            if p == q:
                self.cls[n] = (p[0], p[1] ^ 1)
            else:
                k = (min(p, q), max(p, q))
                r = self.table.setdefault(k, n)
                self.cls[n] = (r, 0)
            st.pop()
        return self.cls[x]

    def evaluate(self, targets, cut, ones, allow=None):
        """Values of `targets` (bit-vectors packed in ints) with the nets in `cut` given. Any net
        outside the cut that is not a gate makes this fail: the cone must stop at the cut."""
        val = {}
        for n, v in cut.items():
            r, i = self.canon(n)
            val[r] = v ^ ones if i else v
        used = set()
        st = [self.canon(t)[0] for t in targets]
        while st:
            n = st[-1]
            if n in val:
                used.add(n)
                st.pop()
                continue
            if self.kind[n] != 2 or n in self.isq:
                raise Fail(f'cone reaches {self.names[n]}, which is not an input of this lemma')
            p, q = self.canon(self.A[n]), self.canon(self.B[n])
            miss = [k for k in (p[0], q[0]) if k not in val]
            if miss:
                st.extend(miss)
                continue
            a = val[p[0]] ^ (ones if p[1] else 0)
            b = val[q[0]] ^ (ones if q[1] else 0)
            val[n] = (a & b) ^ ones
            st.pop()
        out = []
        for t in targets:
            r, i = self.canon(t)
            out.append(val[r] ^ (ones if i else 0))
        return out


def columns(n):
    """Truth-table columns of n variables."""
    size = 1 << n
    cols = []
    for k in range(n):
        v = 0
        block = ((1 << (1 << k)) - 1) << (1 << k)
        for p in range(0, size, 2 << k):
            v |= block << p
        cols.append(v)
    return cols, (1 << size) - 1


def prove(path):
    """All lemmas, or Fail with the lemma that broke and, if random inputs show one, a wrong product."""
    seen = {}
    try:
        facts = lemmas(path, seen)
    except Fail as e:
        raise Fail(str(e) + (', e.g. ' + seen['wrong'] if seen.get('wrong') else '')) from None
    if seen['wrong']:
        raise Fail('the lemmas hold but ' + seen['wrong'])
    return facts


def lemmas(path, seen):
    net = Netlist(path)
    rs1, rs2, I, out = net.probes['rs1'], net.probes['rs2'], net.inputs['idata'], net.probes['mul']
    t0 = time.time()
    facts = {}

    # ---- find the seams: simulate random multiplies, match each expected signal to a net ----
    W = 512
    ones = (1 << W) - 1
    rnd = random.Random(7)
    f3 = [rnd.randrange(4) for _ in range(W)]
    on = [k % 5 != 2 for k in range(W)]               # one in five is not a multiply
    ra = [rnd.choice([rnd.getrandbits(32), 0xFFFFFFFF, 0x80000000, 0]) if k % 4 == 0 else rnd.getrandbits(32) for k in range(W)]
    rb = [rnd.choice([rnd.getrandbits(32), 0xFFFFFFFF, 0x80000000, 1]) if k % 4 == 1 else rnd.getrandbits(32) for k in range(W)]
    ins = [(0x02000033 if m else 0x00000033) | (f << 12) | (rnd.getrandbits(5) << 7) | (rnd.getrandbits(10) << 15) for f, m in zip(f3, on)]
    pack = lambda xs, b: sum(((x >> b) & 1) << k for k, x in enumerate(xs))
    src = {}
    for b in range(32):
        src[rs1[b]] = pack(ra, b)
        src[rs2[b]] = pack(rb, b)
        src[I[b]] = pack(ins, b)
    # every net in the cone of the output
    val, order, st = dict(), [], [net.canon(o)[0] for o in out]
    for n, v in src.items():
        r, i = net.canon(n)
        val[r] = v ^ ones if i else v
    while st:
        n = st[-1]
        if n in val:
            st.pop()
            continue
        if net.kind[n] != 2 or n in net.isq:
            raise Fail('multiplier depends on ' + net.names[n])
        p, q = net.canon(net.A[n]), net.canon(net.B[n])
        miss = [k for k in (p[0], q[0]) if k not in val]
        if miss:
            st.extend(miss)
            continue
        val[n] = ((val[p[0]] ^ (ones if p[1] else 0)) & (val[q[0]] ^ (ones if q[1] else 0))) ^ ones
        order.append(n)
        st.pop()
    # a reality check next to the proof: these random products against integer multiplication
    sgn = lambda v: v - (1 << 32) if v >> 31 else v
    seen['wrong'] = None
    for k in range(W):
        x, y = ra[k], rb[k]
        want = [x * y, (sgn(x) * sgn(y)) >> 32, (sgn(x) * y) >> 32, (x * y) >> 32][f3[k]] & 0xFFFFFFFF
        got = 0
        for j in range(32):
            r, inv = net.canon(out[j])
            got |= (((val[r] >> k) & 1) ^ inv) << j
        if on[k] and got != want:
            seen['wrong'] = f"{('MUL', 'MULH', 'MULHSU', 'MULHU')[f3[k]]} {x:#x}, {y:#x} gives {got:#x} instead of {want:#x}"
            break

    bysig = {}
    for n in order:
        bysig.setdefault(val[n], []).append((n, 0))
        bysig.setdefault(val[n] ^ ones, []).append((n, 1))

    def find(sig, what):
        c = bysig.get(sig)
        if not c:
            raise Fail('no net carries ' + what)
        return c[0]                      # (net, inverted)

    gate = pack(on, 0)
    a_sig = [src[rs1[j]] & gate for j in range(32)]
    b_sig = [src[rs2[j]] & gate for j in range(32)]
    as_sig = gate & pack([(x >> 31) & (0 if f == 3 else 1) for x, f in zip(ra, f3)], 0)
    bs_sig = gate & pack([(y >> 31) & (1 if f in (0, 1) else 0) for y, f in zip(rb, f3)], 0)

    # ---- L1 operands ------------------------------------------------------------------------
    a = [find(a_sig[j], f'a[{j}]') for j in range(32)]
    b = [find(b_sig[j], f'b[{j}]') for j in range(32)]
    sa, sb = find(as_sig, 'sign of a'), find(bs_sig, 'sign of b')
    bits_ = (0, 1, 2, 3, 4, 5, 6, 12, 13, 14, 25, 26, 27, 28, 29, 30, 31)     # all the decoder can see
    cols, tt1 = columns(len(bits_) + 1)
    base = dict(zip(bits_, cols))
    want_op = dict(zip(bits_, (1, 1, 0, 0, 1, 1, 0, None, None, 0, 1, 0, 0, 0, 0, 0, 0)))
    is_mul = tt1
    for k, w in want_op.items():
        if w is not None:
            is_mul &= base[k] if w else base[k] ^ tt1
    d, f0, f1 = cols[-1], base[12], base[13]
    base = {I[k]: v for k, v in base.items()}
    under = lambda net_inv, cut, want: ((net.evaluate([net_inv[0]], cut, tt1)[0] ^ (tt1 if net_inv[1] else 0)) ^ want) & is_mul
    for j in range(32):
        if under(a[j], {**base, rs1[j]: d}, d) or under(b[j], {**base, rs2[j]: d}, d):
            raise Fail(f'operand bit {j} is not rs1/rs2')
    if under(sa, {**base, rs1[31]: d}, d & ((f0 & f1) ^ tt1)) or under(sb, {**base, rs2[31]: d}, d & (f1 ^ tt1)):
        raise Fail('sign selection')
    facts['operand_lemmas'] = 66

    # ---- L2 cells ---------------------------------------------------------------------------
    poly = {}                                         # sum of 2^(i+j) * (cell equation)

    def add(coef, key):
        poly[key] = poly.get(key, 0) + coef
    nl = lambda ni, v, o: v ^ o if ni[1] else v      # value of the net itself from the signal's value
    S, C, Ssig, Csig, cells = [], [], [], [], 0
    for i in range(33):
        width = 33 if i < 32 else 32
        Si, Ci, Ss, Cs = [], [], [], []
        for j in range(width):
            # inputs of this cell, as (signal name, net) with their defining monomials
            inputs = []
            if i == 32:
                pp_terms, pv = [(1, ('1',)), (-1, ('a*bs', j))], (a_sig[j] & bs_sig) ^ ones
                inputs += [('a', a[j]), ('b', sb)]
            elif j == 32:
                pp_terms, pv = [(1, ('1',)), (-1, ('as*b', i))], (b_sig[i] & as_sig) ^ ones
                inputs += [('a', sa), ('b', b[i])]
            else:
                pp_terms, pv = [(1, ('a*b', j, i))], a_sig[j] & b_sig[i]
                inputs += [('a', a[j]), ('b', b[i])]
            negated_pp = i == 32 or j == 32
            sv = cv = None
            if i > 0 and j + 1 < 33:
                sv = Ssig[i - 1][j + 1]
                inputs.append(('s', S[i - 1][j + 1]))
            if i > 0 and C[i - 1][j] is not None:
                cv = Csig[i - 1][j]
                inputs.append(('c', C[i - 1][j]))
            # a cell with one input cannot carry; the carry of the last cell weighs 2^64 = 0
            lone, last = sv is None and cv is None, i == 32 and j == 31
            x, y, z = pv, sv or 0, cv or 0
            s_sig, c_sig = x ^ y ^ z, (x & y) | (x & z) | (y & z)
            snet = find(s_sig, f's({i},{j})')
            cnet = None if lone or last else find(c_sig, f'c({i},{j})')
            # exhaustive check of the cell
            tc, tt = columns(len(inputs))
            cut, v = {}, {}
            for (nm, ni), col in zip(inputs, tc):
                cut[ni[0]] = nl(ni, col, tt)
                v[nm] = col
            got = net.evaluate([snet[0]] + ([cnet[0]] if cnet else []), cut, tt)
            gs = nl(snet, got[0], tt)
            gc = nl(cnet, got[1], tt) if cnet else 0
            for m in range(1 << len(inputs)):
                bit = lambda w: (w >> m) & 1
                pp = bit(v['a']) * bit(v['b'])
                if negated_pp:
                    pp = 1 - pp
                total = pp + bit(v.get('s', 0)) + bit(v.get('c', 0))
                if bit(gs) + 2 * bit(gc) != (total & 1 if last else total):
                    raise Fail(f'cell ({i},{j}) does not add')
            cells += 1
            w = 1 << (i + j)
            add(w, ('s', i, j))
            if cnet:
                add(2 * w, ('c', i, j))
            for k, mono in pp_terms:
                add(-k * w, mono)
            if sv is not None:
                add(-w, ('s', i - 1, j + 1))
            if cv is not None:
                add(-w, ('c', i - 1, j))
            Si.append(snet); Ci.append(cnet); Ss.append(s_sig); Cs.append(c_sig)
        S.append(Si); C.append(Ci); Ssig.append(Ss); Csig.append(Cs)
    facts['cells_checked_exhaustively'] = cells

    # ---- L3 the sum of all cell equations is the product -------------------------------------
    claim = {}

    def addc(coef, key):
        claim[key] = claim.get(key, 0) + coef
    for i in range(32):
        addc(1 << i, ('s', i, 0))                     # low half
    for j in range(32):
        addc(1 << (32 + j), ('s', 32, j))             # high half = S + 2C + 2
        if j < 31:
            addc(1 << (33 + j), ('c', 32, j))
    addc(2 << 32, ('1',))
    for i in range(32):
        for j in range(32):
            addc(-(1 << (i + j)), ('a*b', j, i))      # minus (a - 2^32 as) * (b - 2^32 bs)
        addc(1 << (32 + i), ('as*b', i))
        addc(1 << (32 + i), ('a*bs', i))
    for k in set(claim) | set(poly):
        if (claim.get(k, 0) - poly.get(k, 0)) % (1 << 64):
            raise Fail(f'the cell equations do not add up to the product: {k}')
    facts['terms_cancelled'] = len(set(claim) | set(poly))

    # ---- L4 the final adder, by SMT ------------------------------------------------------------
    nS = [Ssig[32][j] ^ ones for j in range(32)]
    nC = [Csig[32][j] ^ ones for j in range(31)]
    hsig = []
    for k in range(W):
        x = sum(((nS[j] >> k) & 1) << j for j in range(32)) + 2 * sum(((nC[j] >> k) & 1) << j for j in range(31))
        hsig.append(x & 0xFFFFFFFF)
    h = [find(pack(hsig, j), f'high~[{j}]') for j in range(32)]
    zs, zc = z3.BitVec('S_n', 32), z3.BitVec('C_n', 31)
    known = {}
    bitof = lambda bv, j: z3.Extract(j, j, bv) == 1
    for j in range(32):
        r, inv = net.canon(S[32][j][0])
        e = bitof(zs, j)                              # value of NOT s
        known[r] = e if (S[32][j][1] ^ inv) else z3.Not(e)
    for j in range(31):
        r, inv = net.canon(C[32][j][0])
        e = bitof(zc, j)
        known[r] = e if (C[32][j][1] ^ inv) else z3.Not(e)

    def build(n):
        st = [n]
        while st:
            m = st[-1]
            if m in known:
                st.pop()
                continue
            if net.kind[m] != 2 or m in net.isq:
                raise Fail('final adder depends on ' + net.names[m])
            p, q = net.canon(net.A[m]), net.canon(net.B[m])
            miss = [k for k in (p[0], q[0]) if k not in known]
            if miss:
                st.extend(miss)
                continue
            f = lambda t: z3.Not(known[t[0]]) if t[1] else known[t[0]]
            known[m] = z3.Not(z3.And(f(p), f(q)))
            st.pop()
        return known[n]
    bits = []
    for ni in h:
        r, inv = net.canon(ni[0])
        e = build(r)
        bits.append(z3.If(z3.Not(e) if inv ^ ni[1] else e, z3.BitVecVal(1, 1), z3.BitVecVal(0, 1)))
    got = z3.Concat(*reversed(bits))
    s = z3.SolverFor('QF_BV')
    s.add(got != zs + z3.Concat(zc, z3.BitVecVal(0, 1)))
    if s.check() != z3.unsat:
        raise Fail('final adder is not an adder')
    x, y = z3.BitVecs('x y', 32)
    s = z3.Solver()                                   # ~x + 2~y as computed is ~(x + 2y + 2)
    s.add(~x + 2 * (~y) != ~(x + 2 * y + 2))
    if s.check() != z3.unsat:
        raise Fail('complement identity')
    facts['final_adder'] = 'z3 unsat'

    # ---- L5 output select --------------------------------------------------------------------
    tc, tt = columns(5)
    for k in range(32):
        cut = {I[12]: tc[0], I[13]: tc[1], I[14]: tc[2], S[k][0][0]: nl(S[k][0], tc[3], tt), h[k][0]: nl(h[k], tc[4], tt)}
        g = net.evaluate([out[k]], cut, tt)[0]
        zero = (tc[0] | tc[1] | tc[2]) ^ tt
        if g != (zero & tc[3]) | ((zero ^ tt) & (tc[4] ^ tt)):
            raise Fail(f'output bit {k}')
    facts['output_lemmas'] = 32

    facts['random_products_checked'] = sum(on)
    facts['seconds'] = round(time.time() - t0, 2)
    return facts


if __name__ == '__main__':
    try:
        print(prove(sys.argv[1] if len(sys.argv) > 1 else 'build/netlist.json'))
    except Fail as e:
        print('FAIL', e)
        sys.exit(1)
