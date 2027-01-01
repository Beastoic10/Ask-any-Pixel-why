"""latch.py: are four cross-coupled NANDs really a latch, and does the chip use them correctly?

  s = NAND(d, es)   r = NAND(s, er)   q = NAND(s, qn)   qn = NAND(r, q)

The whole state space (3 inputs, 4 gate outputs: 128 states) is explored with arbitrary gate
delays: whenever gates disagree with their inputs, ANY non-empty subset of them may switch next.
That covers every assignment of delays, unit delay included. From every stable state (also the
ones a cold power-up can land in) every single input change is tried, so by induction every
sequence of input changes made one at a time, each after the cell has settled, is covered.

run() proves the cell and finds out which input changes it does NOT tolerate; discipline() then
checks on the real clock tree that none of those can happen, counting gate delays."""
import json
import sys
from itertools import combinations


def f(st):
    d, es, er, s, r, q, qn = st
    return (1 - (d & es), 1 - (s & er), 1 - (s & qn), 1 - (r & q))


def succ(st, may=lambda st, i: True):
    want = f(st)
    ex = [i for i in range(4) if want[i] != st[3 + i] and may(st, i)]
    for n in range(1, len(ex) + 1):
        for c in combinations(ex, n):
            t = list(st)
            for i in c:
                t[3 + i] = want[i]
            yield tuple(t)


def stable(st):
    return f(st) == st[3:]


ALL = [tuple((k >> b) & 1 for b in range(7)) for k in range(128)]


def explore(start, may=lambda st, i: True):
    """All states reachable from `start`; the stable ones; can it run forever?"""
    seen, st = {start}, [start]
    edges = {}
    while st:
        x = st.pop()
        edges[x] = list(succ(x, may))
        for y in edges[x]:
            if y not in seen:
                seen.add(y)
                st.append(y)
    color = {}

    def cyc(x):
        color[x] = 1
        for y in edges[x]:
            if color.get(y) == 1 or (y not in color and cyc(y)):
                return True
        color[x] = 2
        return False
    return seen, [x for x in seen if not edges[x]], cyc(start)


def run():
    res = {}
    together = [x for x in ALL if stable(x) and x[1] == x[2]]
    # every stable state is a proper latch state
    for x in together:
        d, e, _, s, r, q, qn = x
        assert qn == 1 - q and (not e or q == d), x
    res['stable_states'] = len(together)
    moves, dips, slowest = 0, [], 0
    for x in together:
        d, e = x[0], x[1]
        for what in ('d', 'en'):
            y = list(x)
            if what == 'd':
                y[0] ^= 1
            else:
                y[1] ^= 1
                y[2] ^= 1
            y = tuple(y)
            seen, ends, loops = explore(y)
            moves += 1
            assert not loops and len(ends) == 1, (x, what)
            z = ends[0]
            expect = z[0] if z[1] else x[5]
            assert z[5] == expect and z[6] == 1 - expect, (x, what, z)
            if what == 'en' and e == 1:               # closing: q must not even glitch
                assert all(t[5] == x[5] for t in seen), (x, 'glitch on closing')
            if what == 'd' and e == 0:                # shut: nothing in the cell moves
                assert seen == {y}, (x, 'shut latch moved')
            if what == 'en' and e == 0:
                # opening: always ends with q = d. On the way q may dip if d = q = 1, but only if
                # the s~ gate is slower than r~ and qn together; with equal delays it never does.
                if not all(t[5] in (x[5], expect) for t in seen):
                    dips.append((d, x[5]))
                swift, _, _ = explore(y, may=lambda st, i: i != 3 or f(st)[0] == st[3])
                assert all(t[5] in (x[5], expect) for t in swift), x
            t, qs = y, [y[5]]                         # the same move with equal gate delays
            while not stable(t):
                t = t[:3] + f(t)
                qs.append(t[5])
            assert sum(a != b for a, b in zip(qs, qs[1:])) <= 1, (x, what, qs)
            slowest = max(slowest, len(qs) - 1)
    res['input_changes_explored'] = moves
    res['settles_within_gate_delays'] = slowest
    assert set(dips) == {(1, 1)}
    res['hazard_on_opening'] = 'q may dip while settling if d = q = 1 and s~ is slower than r~ and qn together'

    # While the latch is open its input may change faster than the cell can follow. s~ and r~ only
    # look forward, so they take their final values one after the other whatever came before; from
    # there, and from any state of q and qn at all, the cell must end with q = d.
    for d in (0, 1):
        for q, qn in ((0, 0), (0, 1), (1, 0), (1, 1)):
            y = (d, 1, 1, 1 - d, d, q, qn)
            seen, ends, loops = explore(y)
            assert f(y)[:2] == y[3:5] and not loops and [t[5:] for t in ends] == [(d, 1 - d)], y
    res['while_open'] = 'ends with q = d from every internal state, however d moved before'
    # the two enable pins on different wires
    bad_fall = []
    for x in together:
        if x[1] != 1:
            continue
        for first in (1, 2):                          # which pin falls first; the other may lag for ever so long
            y = list(x); y[first] = 0; y = tuple(y)
            mid, _, _ = explore(y)
            for m in mid:
                z = list(m); z[3 - first] = 0; z = tuple(z)
                seen, ends, loops = explore(z)
                if loops or any(t[5] != x[0] for t in ends):
                    bad_fall.append(('s~ first' if first == 1 else 'r~ first', x[0]))
    res['losing_data_when_enables_split'] = sorted({f'{a}, d={b}' for a, b in bad_fall})
    assert set(a for a, _ in bad_fall) == {'s~ first'} and set(b for _, b in bad_fall) == {1}
    # ... but only if the s~ gate has already switched when er finally falls
    for x in together:
        if x[1] != 1:
            continue
        y = list(x); y[1] = 0; y = tuple(y)           # es has fallen, er has not
        mid, _, _ = explore(y, may=lambda st, i: i != 0)
        for m in mid:
            z = list(m); z[2] = 0; z = tuple(z)
            seen, ends, loops = explore(z)
            assert not loops and len(ends) == 1 and ends[0][5] == x[0] and all(t[5] == x[0] for t in seen)
    res['safe_if'] = 'er falls before the s~ gate answers the fall of es (skew < one gate delay)'
    # opening with split enables always ends correctly
    for x in together:
        if x[1] != 0:
            continue
        for first in (1, 2):
            y = list(x); y[first] = 1; y = tuple(y)
            mid, _, _ = explore(y)
            for m in mid:
                z = list(m); z[3 - first] = 1; z = tuple(z)
                seen, ends, loops = explore(z)
                assert not loops and len(ends) == 1 and ends[0][5] == x[0], (x, first)
    res['opening_with_split_enables'] = 'always ends with q = d'
    # d moving at the same moment as the closing edge is outside the contract: show why
    lost = 0
    for x in together:
        if x[1] != 1:
            continue
        y = list(x); y[0] ^= 1; y = tuple(y)
        for m in explore(y)[0]:                       # d has changed, the cell has not settled
            if stable(m):
                continue
            z = list(m); z[1] = z[2] = 0; z = tuple(z)
            seen, ends, loops = explore(z)
            lost += loops or len({t[5] for t in ends}) > 1 or any(t[5] != z[0] for t in ends)
    assert lost
    res['setup_violations_that_misbehave'] = lost
    return res


def discipline(path):
    """The assumptions of run(), checked on the netlist with every gate taking one delay.

    capture = gates between the clock pin and the pin that closes the latch (must be quick)
    launch  = gates between the clock pin and the earliest possible change of the input that has
              to hold still (must be slow)
    Every race needs launch >= capture. launch/capture is how many times slower than another gate
    any gate may be before the race can be lost."""
    d = json.load(open(path))
    A, B, kind, names = d['A'], d['B'], d['kind'], d['names']
    cells, clk = d['latchCells'], d['inputs']['clk'][0]
    size, INF = len(A), 10 ** 9
    isq = {l['q'] for l in cells} | {l['qn'] for l in cells}
    inside = {l['sn'] for l in cells} | {l['rn'] for l in cells}
    # combinational gates in topological order
    order, mark = [], bytearray(size)
    for r in range(size):
        st = [r]
        while st:
            x = st[-1]
            if mark[x] == 2:
                st.pop()
                continue
            kids = [] if kind[x] != 2 or x in isq else [A[x], B[x]]
            if mark[x] == 0:
                mark[x] = 1
                st.extend(k for k in kids if not mark[k])
            else:
                mark[x] = 2
                if kids:
                    order.append(x)
                st.pop()
    lo, hi = {clk: 0}, {clk: 0}                       # shortest and longest way from the clock pin
    low = {clk: 0}                                    # value while clk = 0 (None: depends on data)
    for x in order:
        if x in inside:
            continue
        c = [k for k in (A[x], B[x]) if k in lo]
        if c:
            lo[x] = min(lo[k] for k in c) + 1
            hi[x] = max(hi[k] for k in c) + 1
            a, b = (low.get(k) for k in (A[x], B[x]))
            low[x] = 1 if a == 0 or b == 0 else 0 if a == 1 and b == 1 else None
    masters = [l for l in cells if l['phase'] == 0]
    slaves = [l for l in cells if l['phase'] == 1]

    def earliest(opening, pins):
        """Earliest change of every net after the latches in `opening` have been told to open."""
        e = [INF] * size
        for l in opening:
            e[l['q']] = e[l['qn']] = min(lo[B[l['sn']]], lo[B[l['rn']]]) + 2
        for _ in range(3):                            # memory answering in no time at all: the worst case
            for x in order:
                if x not in inside and x not in lo:
                    e[x] = min(e[A[x]], e[B[x]]) + 1
            if not pins:
                break
            for x in d['inputs']['idata']:
                e[x] = min(e[y] for y in d['outputs']['iaddr'])
            for x in d['inputs']['rdata']:
                e[x] = min(e[y] for y in d['outputs']['daddr'] + d['outputs']['ren'])
        return e
    races = []
    up, down = earliest(slaves, True), earliest(masters, False)
    for l in cells:
        es, er = B[l['sn']], B[l['rn']]
        races.append(('both enable pins of a cell fall together', lo[es] + 1, hi[er], l['q']))
        e, what = (up, 'masters shut before new register values arrive') if l['phase'] == 0 else (down, 'registers shut before the masters change')
        races.append((what, e[l['d']], hi[es], l['q']))
    gating = 0
    for x in order:
        if x in lo and x not in inside:
            c, m = [k for k in (A[x], B[x]) if k in lo], [k for k in (A[x], B[x]) if k not in lo]
            if c and m:
                gating += 1
                assert low[c[0]] == 0, 'clock gate passes while the clock is low: ' + names[x]
                races.append(('clock gates shut before their select lines change', down[m[0]], hi[c[0]], x))
    out = {'clock_gates': gating, 'races': {}}
    for what in dict.fromkeys(r[0] for r in races):
        rs = [r for r in races if r[0] == what]
        worst = min(rs, key=lambda r: (r[1] / max(r[2], 1e-9), r[1] - r[2]))
        out['races'][what] = {'count': len(rs), 'launch': worst[1] if worst[1] < INF else 'never', 'capture': worst[2], 'at': names[worst[3]]}
        bad = [r for r in rs if r[1] < r[2]]
        assert not bad, (what, len(bad), worst[1], worst[2], names[worst[3]])
    out['tolerated_delay_spread'] = round(min(r[1] / r[2] for r in races if r[2] > 0), 2)
    return out


if __name__ == '__main__':
    print(json.dumps(run(), indent=1))
    print(json.dumps(discipline(sys.argv[1] if len(sys.argv) > 1 else 'build/netlist.json'), indent=1))
