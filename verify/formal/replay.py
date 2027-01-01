"""replay.py: is the exported formal model the machine the page runs? Feeds the instruction stream
recorded by trace.mjs (FlatSim, gate by gate) to the AIGER model of the chip and compares every
pin, every read port and all 1,022 register bits after every clock."""
import json
import sys

from bmc import Aig


def replay(aig_path, map_path, trace_path):
    aig = Aig(aig_path)
    ins, outs, lat = {}, {}, {}
    for line in open(map_path):
        p = line.split()
        if p[0] == 'input':
            ins[(p[3], int(p[2]))] = int(p[1])
        elif p[0] == 'output':
            outs[(p[3], int(p[2]))] = int(p[1])
        elif p[0] == 'latch' and p[3] == 'n':
            lat[int(p[2])] = int(p[1])                 # net number -> latch number
    T = json.load(open(trace_path))
    assert set(T['q']) == set(lat), 'register bits differ'
    state = [0] * aig.L
    for q, b in zip(T['q'], T['start']):
        state[lat[q]] = int(b)
    compared = 0
    v = [0] * (2 * aig.M + 2)
    for k, st in enumerate(T['steps']):
        v[1] = 1
        for (name, bit), i in ins.items():
            b = {'reset': st['reset'], 'idata': st['idata'] >> bit, 'rdata': st['rdata'] >> bit, 'clock': 0}[name] & 1
            v[2 * i + 2], v[2 * i + 3] = b, b ^ 1
        for (cur, _, _), b in zip(aig.latches, state):
            v[cur], v[cur + 1] = b, b ^ 1
        for l, p, q in aig.ands:
            x = v[p] & v[q]
            v[l], v[l + 1] = x, x ^ 1
        for name, bits in st['out'].items():
            for j, b in enumerate(bits):
                if v[aig.outputs[outs[(name, j)]]] != int(b):
                    return {'status': 'FAIL', 'step': k, 'pin': f'{name}[{j}]'}
                compared += 1
        state = [v[n] for _, n, _ in aig.latches]
        for q, b in zip(T['q'], st['state']):
            if state[lat[q]] != int(b):
                return {'status': 'FAIL', 'step': k, 'register bit': q}
            compared += 1
    return {'status': 'PASS', 'cycles': len(T['steps']), 'bits_compared': compared}


if __name__ == '__main__':
    print(replay(*sys.argv[1:4]))
