"""bmc.py: a small bounded model checker. Reads the AIGER file Yosys writes, unrolls it, and asks
CaDiCaL (through python-sat) whether any assertion can fail while every assumption holds. Its
verdicts are checked against yosys-smtbmc with Boolector, see run.py.

Same meaning as `yosys-smtbmc`: the assertions of step t are checked under the assumptions of
steps 0..t, flip-flops without a reset value start with an arbitrary value."""
import time
from pysat.solvers import Solver


class Aig:
    """Binary AIGER 1.9 (M I L O A B C J F)."""

    def __init__(self, path):
        raw = open(path, 'rb').read()
        nl = raw.index(b'\n')
        h = raw[:nl].split()
        assert h[0] == b'aig', path
        v = [int(x) for x in h[1:]] + [0] * 9
        self.M, self.I, self.L, self.O, self.A, self.B, self.C = v[:7]
        assert self.M == self.I + self.L + self.A
        pos = nl + 1

        def line():
            nonlocal pos
            e = raw.index(b'\n', pos)
            s = raw[pos:e]
            pos = e + 1
            return s
        self.latches = []
        for i in range(self.L):
            p = [int(x) for x in line().split()]
            cur = 2 * (self.I + i + 1)
            self.latches.append((cur, p[0], p[1] if len(p) > 1 else 0))
        self.outputs = [int(line()) for _ in range(self.O)]
        self.bad = [int(line()) for _ in range(self.B)]
        self.constraints = [int(line()) for _ in range(self.C)]
        self.ands = []
        lhs = 2 * (self.I + self.L + 1)

        def num():
            nonlocal pos
            x = s = 0
            while True:
                c = raw[pos]
                pos += 1
                x |= (c & 127) << s
                if not c & 128:
                    return x
                s += 7
        for _ in range(self.A):
            d0 = num()
            d1 = num()
            self.ands.append((lhs, lhs - d0, lhs - d0 - d1))
            lhs += 2
        self.names = {}
        for s in raw[pos:].split(b'\n'):
            if s[:1] == b'c':
                break
            if s[:1] in b'ilobc' and b' ' in s:
                k, n = s.split(b' ', 1)
                self.names[k.decode()] = n.decode(errors='replace')
        self.out = {self.names.get('o%d' % i, str(i)): l for i, l in enumerate(self.outputs)}


class Graph:
    """And-inverter graph with constant folding and structural hashing. Literal = 2*node+sign."""

    def __init__(self):
        self.a = [0]
        self.b = [0]
        self.h = {}

    def var(self):
        self.a.append(-1)
        self.b.append(-1)
        return 2 * (len(self.a) - 1)

    def land(self, x, y):
        if x > y:
            x, y = y, x
        if x == 0 or x ^ 1 == y:
            return 0
        if x == 1 or x == y:
            return y
        k = (x, y)
        r = self.h.get(k)
        if r is None:
            self.a.append(x)
            self.b.append(y)
            r = self.h[k] = 2 * (len(self.a) - 1)
        return r

    def lor(self, x, y):
        return self.land(x ^ 1, y ^ 1) ^ 1

    def lxor(self, x, y):
        return self.lor(self.land(x, y ^ 1), self.land(x ^ 1, y))

    def cnf(self, roots, solver, done):
        """Adds the definitions of everything below `roots`; `done` remembers what is in already."""
        a, b = self.a, self.b
        st = [r >> 1 for r in roots]
        while st:
            n = st.pop()
            if n in done:
                continue
            done.add(n)
            if n == 0:
                solver.add_clause([-1])
                continue
            x, y = a[n], b[n]
            if x < 0:
                continue
            v, p, q = n + 1, lit(x), lit(y)
            solver.add_clause([-v, p])
            solver.add_clause([-v, q])
            solver.add_clause([v, -p, -q])
            st.append(x >> 1)
            st.append(y >> 1)


def lit(x):
    return -((x >> 1) + 1) if x & 1 else (x >> 1) + 1


class Unroll:
    def __init__(self, aig):
        self.g = Graph()
        self.aig = aig
        self.steps = []
        self.state = []
        for cur, nxt, rst in aig.latches:
            self.state.append(rst if rst in (0, 1) else self.g.var())
            assert rst in (0, 1, cur)

    def step(self):
        g, aig = self.g, self.aig
        v = [0] * (2 * aig.M + 2)
        v[1] = 1
        for i in range(aig.I):
            x = g.var()
            v[2 * i + 2] = x
            v[2 * i + 3] = x ^ 1
        for (cur, _, _), s in zip(aig.latches, self.state):
            v[cur] = s
            v[cur + 1] = s ^ 1
        land = g.land
        for l, p, q in aig.ands:
            x = land(v[p], v[q])
            v[l] = x
            v[l + 1] = x ^ 1
        self.state = [v[n] for _, n, _ in aig.latches]
        self.steps.append(v)
        return v


class Bmc:
    """`depth` steps of an AIGER file. Bad-state literals are addressed by number, because run.py
    puts two kinds of them into one file: assertions, and situations that must be reachable."""

    def __init__(self, path, depth, solver='cadical195'):
        self.aig = Aig(path)
        u = Unroll(self.aig)
        self.g, self.depth, self.solver = u.g, depth, solver
        self.v = [u.step() for _ in range(depth)]

    def _assume(self, s, done, t):
        cons = [self.v[t][c] for c in self.aig.constraints]
        self.g.cnf(cons, s, done)
        for c in cons:
            s.add_clause([lit(c)])

    def check(self, which):
        """Can any of these assertions fail? `solved_steps` counts the steps that needed the
        solver; the others were decided by constant folding and structural hashing alone."""
        t0, g, res = time.time(), self.g, {'status': 'PASS', 'assertions': len(which), 'solved_steps': 0}
        with Solver(name=self.solver) as s:
            done = set()
            for t in range(self.depth):
                self._assume(s, done, t)
                lits = {i: self.v[t][self.aig.bad[i]] for i in which}
                bad = 0
                for x in lits.values():
                    bad = g.lor(bad, x)
                if bad == 0:
                    continue
                g.cnf([bad], s, done)
                res['solved_steps'] += 1
                if s.solve(assumptions=[lit(bad)]):
                    m = s.get_model()
                    self.model = m
                    res.update(status='FAIL', step=t, failing=[i for i, x in lits.items() if x and (m[x >> 1] > 0) ^ bool(x & 1)])
                    break
                s.add_clause([-lit(bad)])
        res['seconds'] = round(time.time() - t0, 2)
        return res

    def value(self, t, x):
        """Value of AIGER literal x at step t in the last counterexample."""
        x = self.v[t][x]
        return int((self.model[x >> 1] > 0) ^ bool(x & 1)) if x > 1 and x >> 1 < len(self.model) else x & 1

    def reach(self, which):
        """The opposite question, asked of every target on its own: can it happen at all, with all
        assumptions in force? `never`: possible in form, but cannot happen. `empty`: the constant
        0, i.e. a case this check does not have (an ADD has no memory mask)."""
        t0, left, live = time.time(), set(which), set()
        with Solver(name=self.solver) as s:
            done = set()
            for t in range(self.depth):
                self._assume(s, done, t)
            runs = bool(s.solve())
            for t in reversed(range(self.depth)):      # the last step is where the checks look
                for i in sorted(left):
                    x = self.v[t][self.aig.bad[i]]
                    if x == 0:
                        continue
                    live.add(i)
                    self.g.cnf([x], s, done)
                    if s.solve(assumptions=[lit(x)]):
                        left.discard(i)
        return {'runs': runs, 'reached': len(which) - len(left), 'empty': len(left - live), 'never': sorted(left & live), 'seconds': round(time.time() - t0, 2)}
