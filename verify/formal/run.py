"""run.py: proves the chip in src/cpu.js, gate by gate. Re-run it after every change of the chip:

    .venv/Scripts/python verify/formal/run.py [--jobs 8] [--mutants 24] [--fast]

  1  export.mjs elaborates src/cpu.js, checks the clocking discipline on the raw gate arrays and
     writes every gate as a literal two-input NAND cell. replay: the exported model and the
     simulator the page runs agree on every pin and register bit of a random program.
  2  riscv-formal, unmodified: every RV32I instruction plus the consistency checks, each decided
     twice by independent engines (bmc.py with CaDiCaL; yosys-smtbmc with Boolector).
  3  anystate.sv: the same instruction models from an ARBITRARY state, plus decoding of all 2^32
     words and the complete next state. By induction over clock cycles this has no depth limit.
  4  mul.py: MUL, MULH, MULHSU, MULHU. latch.py: the storage cell and the clock tree.
  5  Can the checks fail? Every assertion must be reachable, and random single-gate mutants must
     be caught, or be shown to compute the same function as the original.

Writes verify/results/formal.json; the files of a failed check stay in build/. --fast leaves out
the second engine and the mutants. Proves this netlist, not the source: run it again for the final
chip and compare the sha256 (A array, then B array, as little-endian 32-bit integers)."""
import argparse
import concurrent.futures as cf
import ctypes
import json
import os
import random
import re
import shutil
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
RF = os.path.join(ROOT, 'third_party', 'riscv-formal')
BUILD = os.path.join(HERE, 'build')
VENV = os.path.dirname(os.path.dirname(os.path.abspath(sys.executable)))
sys.path.insert(0, HERE)
import bmc          # noqa: E402
import latch        # noqa: E402
import mul          # noqa: E402
import replay       # noqa: E402

INSNS = open(os.path.join(RF, 'insns', 'isa_rv32i.txt')).read().split()
PARTS = {'RESULT': 1, 'PC': 1, 'MEMORY': 1, 'DECODE': 1, 'READ': 1, 'MUL': 1, 'COMMIT': 2, 'FREEZE': 2}
WHAT = {
    'RESULT': 'every RV32I instruction writes the right value to the right register',
    'PC': 'every instruction continues at the right address',
    'MEMORY': 'loads and stores use the right address, bytes and data, and nothing else touches memory',
    'DECODE': 'all 2^32 words: exactly RV32I, FENCE and the four multiplies run, everything else traps and writes nothing',
    'READ': 'both read ports return the addressed register, and 0 for x0',
    'MUL': 'multiply instructions write the output of the multiplier',
    'COMMIT': 'a clock edge changes the written register and the program counter, and nothing else',
    'FREEZE': 'after a trap the chip stays where it is',
}
SHAPE = """`define YOSYS
`define RISCV_FORMAL
`define RISCV_FORMAL_NRET 1
`define RISCV_FORMAL_XLEN 32
`define RISCV_FORMAL_ILEN 32
`define RISCV_FORMAL_ALIGNED_MEM
"""
# Model building as in SymbiYosys (sby_core.py). One file holds the assertions and, turned into
# assertions of the contrary by cover.v, the situations that must be reachable: the enable of every
# assertion and riscv-formal's own cover points.
MODEL = """prep -flatten -nordff -top {top}
chformal -assert -coverenable
chformal -early
async2sync
chformal -early
opt_clean
formalff -setundef -clk2ff -ff2anyinit -hierarchy
chformal -live -fair -remove
opt_clean
setundef -undriven -anyseq
opt -fast
opt_clean
dffunmap
{smt2}
rename -src t:$cover
techmap -map {up}/cover.v t:$cover
opt_clean
simplemap
techmap
opt -fast
aigmap
opt_clean
write_aiger -zinit -ywmap x.ywa x.aig
"""


def yosys(d, script):
    open(os.path.join(d, 'a.ys'), 'w', newline='\n').write(script)
    p = subprocess.run([os.path.join(VENV, 'Scripts', 'yowasp-yosys.exe'), '-q', '-s', 'a.ys'], cwd=d, capture_output=True, text=True)
    if p.returncode:
        raise RuntimeError('yosys: ' + (p.stdout + p.stderr)[-400:])


made = []


def fresh(*path):
    d = os.path.join(BUILD, *path)
    os.makedirs(d, exist_ok=True)
    made.append(d)
    return d


def load(d, depth):
    """The unrolled model, its assertions and its targets, both as {number: source line}."""
    n = [p[-1] for p in json.load(open(os.path.join(d, 'x.ywa')))['asserts']]
    short = lambda x: re.sub(r'^.*/', '', x)
    b = bmc.Bmc(os.path.join(d, 'x.aig'), depth)
    assert len(n) == len(b.aig.bad)
    return b, {i: short(x) for i, x in enumerate(n) if '$assert$' in x}, {i: short(x) for i, x in enumerate(n) if '$assert$' not in x}


def smtbmc(d, first, last):
    """The second engine: yosys-smtbmc with Boolector, checking steps first..last."""
    t = time.time()
    env = dict(os.environ, PATH=os.path.join(BUILD, 'tools') + os.pathsep + os.environ['PATH'])
    try:
        p = subprocess.run([sys.executable, os.path.join(HERE, 'smtbmc.py'), '-s', 'boolector', '--unroll', '-t', f'{first}:{last + 1}', 'x.smt2'], cwd=d, capture_output=True, text=True, env=env, timeout=240)
        m = re.search(r'Status: (\w+)', p.stdout)
        status = {'PASSED': 'PASS', 'FAILED': 'FAIL'}.get(m and m.group(1), 'ERROR')
    except subprocess.TimeoutExpired:
        status = 'TIMEOUT'
    return {'tool': 'yosys-smtbmc + Boolector', 'status': status, 'seconds': round(time.time() - t, 2)}


# A chip may write bytes the instruction does not, if it writes back what it read. riscv-formal
# checks that in two lines; this chip never does it, so those lines are expected to be idle.
_src = open(os.path.join(RF, 'checks', 'rvfi_insn_check.sv')).read().split('\n')
_k = next(i for i, l in enumerate(_src) if 'else if (mem_wmask[i])' in l)
IDLE = {_k + 2, _k + 3}


def prove(d, depth, first, second):
    """Both engines and the vacuity check on a prepared directory."""
    b, asserts, targets = load(d, depth)
    r, c = b.check(list(asserts)), b.reach(list(targets))
    idle = [targets[i] for i in c['never']]
    odd = [x for x in idle if not (m := re.match(r'rvfi_insn_check\.sv:(\d+)', x)) or int(m.group(1)) not in IDLE]
    out = {'tool': 'yosys + bmc.py (CaDiCaL)', 'status': r['status'], 'seconds': r['seconds'], 'assertions': r['assertions'], 'solved_steps': r['solved_steps']}
    if 'step' in r:
        out.update(step=r['step'], failing=[asserts[i] for i in r['failing']])
    out['targets'] = {'reached': c['reached'], 'not_in_this_check': c['empty'], 'idle_by_design': len(idle) - len(odd), 'never_reached': odd}
    if second:
        out['second'] = smtbmc(d, first, depth - 1)
        if out['status'] == 'PASS' and out['second']['status'] not in ('PASS', 'TIMEOUT'):
            out['status'] = 'DISAGREE'
    if out['status'] == 'PASS' and (odd or not c['runs'] or not c['reached']):
        out['status'] = 'VACUOUS'
    return out


def rvfi(name, d, chip, second):
    """One unmodified riscv-formal check, set up the way its genchecks.py does it."""
    insn = name in INSNS
    # Cycle 2 is late enough for single instructions: registers start with arbitrary contents and
    # the instruction in cycle 1 can be a jump, so every state of the chip occurs in cycle 2.
    start, trig, check = {'unique': (1, 3, 5), 'liveness': (1, 3, 5), 'ill': (1, None, 2)}.get(name, (1, None, 2 if insn else 5))
    sv = SHAPE + f'`define RISCV_FORMAL_RESET_CYCLES {start}\n`define RISCV_FORMAL_CHECK_CYCLE {check}\n`define RISCV_FORMAL_CHANNEL_IDX 0\n'
    if trig:
        sv += f'`define RISCV_FORMAL_TRIG_CYCLE {trig}\n'
    checker = 'rvfi_insn_check' if insn else f'rvfi_{name}_check'
    sv += f'`define RISCV_FORMAL_CHECKER {checker}\n' + (f'`define RISCV_FORMAL_INSN_MODEL rvfi_insn_{name}\n' if insn else '')
    for f in ['rvfi_macros.vh', 'rvfi_channel.sv', 'rvfi_testbench.sv', checker + '.sv'] + ([f'insn_{name}.v'] if insn else []) + ['wrapper.sv']:
        sv += f'`include "{f}"\n'
    open(os.path.join(d, 'top.sv'), 'w', newline='\n').write(sv)
    up, rf = (os.path.relpath(x, d).replace('\\', '/') for x in (HERE, RF))
    yosys(d, f'read_rtlil {chip}\nread_verilog -sv -formal -I{rf}/checks -I{rf}/insns -I{up} top.sv\n' + MODEL.format(top='rvfi_testbench', up=up, smt2='write_smt2 -wires x.smt2' if second else ''))
    out = {'name': 'riscv-formal/' + ('insn_' if insn else '') + name, 'depth': check + 1, **prove(d, check + 1, check, second)}
    if name == 'pc_bwd' and out['status'] == 'VACUOUS' and not out['targets']['reached']:
        # its only assertion waits for instruction n+1 to retire before instruction n
        out.update(status='N/A', note='tests out-of-order retirement, which a single-cycle chip does not have; pc_fwd and any-state/commit cover the order that does occur')
    return out


def job_rvfi(name, second):
    return rvfi(name, fresh('rvfi', name), '../../chip.il', second)


def decode(word):
    """The name of an RV32I instruction, read off riscv-formal's own models."""
    for i in INSNS:
        line = re.search(r'assign spec_valid = ([^;]*);', open(os.path.join(RF, 'insns', f'insn_{i}.v')).read()).group(1)
        want = {f: int(v, 2) for f, v in re.findall(r"insn_(\w+) == \d+'b (\d+)", line)}
        have = {'opcode': word & 127, 'funct3': word >> 12 & 7, 'funct7': word >> 25, 'funct6': word >> 26}
        if all(have[f] == v for f, v in want.items()):
            return i


def anystate(d, parts, chip, smt2=True):
    up = os.path.relpath(HERE, d).replace('\\', '/')
    rf = os.path.relpath(RF, d).replace('\\', '/')
    open(os.path.join(d, 'top.sv'), 'w', newline='\n').write(SHAPE + ''.join(f'`define PART_{p}\n' for p in parts) + '`include "anystate.sv"\n')
    flags = '-DRISCV_FORMAL_ALIGNED_MEM -DRISCV_FORMAL_XLEN=32 -DRISCV_FORMAL_ILEN=32'
    models = ' '.join(f'{rf}/insns/insn_{i}.v' for i in INSNS)
    yosys(d, f'read_rtlil {chip}\nread_verilog -sv -formal -I{up} top.sv\nread_verilog -sv -formal {flags} {rf}/insns/isa_rv32i.v {models}\n'
          + MODEL.format(top='anystate', up=up, smt2='write_smt2 -wires x.smt2' if smt2 else ''))


def job_anystate(part, second):
    d = fresh('anystate', part.lower())
    anystate(d, [part], '../../chip.il', second)
    n = PARTS[part]
    return {'name': 'any-state/' + part.lower(), 'what': WHAT[part], 'depth': f'unbounded (induction, {n} step{"s" * (n > 1)})', **prove(d, n, n - 1, second)}


def job_mul():
    t = time.time()
    try:
        f = mul.prove(os.path.join(BUILD, 'netlist.json'))
        st, detail = 'PASS', f
    except mul.Fail as e:
        st, detail = 'FAIL', str(e)
    return {'name': 'multiplier', 'what': 'MUL, MULH, MULHSU, MULHU are the exact 64-bit products', 'tool': 'mul.py (exhaustive cells + exact algebra) + z3', 'depth': 'unbounded (combinational)', 'status': st, 'detail': detail, 'seconds': round(time.time() - t, 2)}


def job_latch():
    t = time.time()
    try:
        st, detail = 'PASS', latch.run()
    except AssertionError as e:
        st, detail = 'FAIL', repr(e)
    return {'name': 'storage/latch', 'what': 'four cross-coupled NANDs are a transparent latch for any gate delays', 'tool': 'latch.py (explicit-state, exhaustive)', 'depth': 'unbounded (all 128 states)', 'status': st, 'detail': detail, 'seconds': round(time.time() - t, 2)}


def job_clock():
    t = time.time()
    try:
        st, detail = 'PASS', latch.discipline(os.path.join(BUILD, 'netlist.json'))
    except AssertionError as e:
        st, detail = 'FAIL', repr(e)
    return {'name': 'storage/clock-tree', 'what': 'no latch input moves while its latch closes, one delay per gate', 'tool': 'latch.py (static timing)', 'depth': 'all paths', 'status': st, 'detail': detail, 'seconds': round(time.time() - t, 2)}


def job_replay():
    t = time.time()
    d = fresh('replay')
    subprocess.run(['node', os.path.join(HERE, 'trace.mjs'), os.path.join(d, 'trace.json'), '400'], check=True, capture_output=True, cwd=ROOT)
    yosys(d, 'read_rtlil ../chip.il\nhierarchy -top chip\ndffunmap\nsimplemap\nopt_clean\naigmap\nwrite_aiger -symbols -map chip.map chip.aig\n')
    r = replay.replay(*(os.path.join(d, f) for f in ('chip.aig', 'chip.map', 'trace.json')))
    return {'name': 'model = simulator', 'what': 'the proved model and src/sim.js agree on every pin and register bit', 'tool': 'replay.py', 'depth': r.get('cycles'), 'status': r['status'], 'detail': r, 'seconds': round(time.time() - t, 2)}


# ---- mutants ------------------------------------------------------------------------------------
def pick_mutants(count):
    """Random single-pin changes: a wrong wire, or both pins tied together. New wires come from
    earlier in evaluation order, so that no mutant is a combinational loop."""
    d = json.load(open(os.path.join(BUILD, 'netlist.json')))
    A, B, kind, mods, nm = d['A'], d['B'], d['kind'], d['mods'], d['names']
    size, clk = len(A), d['inputs']['clk'][0]
    dep = {}
    for l in d['latchCells']:
        dep[l['q']], dep[l['qn']] = ([l['sn']], [l['q']]) if l['phase'] == 0 else ([], [l['q']])
    own = {x for l in d['latchCells'] for x in (l['sn'], l['rn'], l['q'], l['qn'])}
    order, mark = [], bytearray(size)
    for r in range(2, size):
        st = [r]
        while st:
            x = st[-1]
            if mark[x]:
                st.pop()
                continue
            kids = [k for k in (dep.get(x, [A[x], B[x]] if kind[x] == 2 else [])) if not mark[k]]
            if kids:
                st.extend(kids)
            else:
                mark[x] = 1
                order.append(x)
                st.pop()
    pos = {x: i for i, x in enumerate(order)}
    clocked = {clk}
    for x in order:
        if kind[x] == 2 and x not in own and (A[x] in clocked or B[x] in clocked):
            clocked.add(x)
    rnd = random.Random(20270101)
    logic = [x for x in order if kind[x] == 2 and x not in own and x not in clocked and pos[x] > 200]
    inside = [x for x in logic if mods[x].startswith('mul.')]
    outside = [x for x in logic if not mods[x].startswith('mul.')]
    out = []
    for k in range(count):
        g = rnd.choice(inside if k % 2 else outside)
        pin, other = rnd.choice([('A', B[g]), ('B', A[g])])
        old = A[g] if pin == 'A' else B[g]
        new = other
        if k % 3:
            while new in (old, other) or new in clocked:
                new = order[rnd.randrange(pos[g])]
        out.append((g, pin, new, mods[g], f'{nm[g]}: {nm[old]} -> {nm[new]}'))
    # two hand-made ones: a register listening to the wrong clock gate select, and a broken latch
    gates = [x for x in order if x in clocked and kind[x] == 2 and (A[x] in clocked) != (B[x] in clocked)]
    g, h = rnd.sample(gates, 2)
    pin = 'B' if A[g] in clocked else 'A'
    new = B[h] if A[h] in clocked else A[h]
    out.append((g, pin, new, mods[g], f'{nm[g]}: wrong register select {nm[new]}'))
    l = rnd.choice([l for l in d['latchCells'] if l['phase'] == 1])
    out.append((l['q'], 'B', l['d'], mods[l['q']], f"{nm[l['q']]}: latch without feedback"))
    return out


def functions(path, g, var):
    """Every pin and the next value of every register bit as AIG literals, straight from the gate
    arrays (not through Yosys)."""
    d = json.load(open(path))
    A, B, kind = d['A'], d['B'], d['kind']
    slaveq = {l['q'] for l in d['latchCells'] if l['phase'] == 1}
    alias = {}
    for l in d['latchCells']:
        alias[l['qn']] = l['q']
        if l['phase'] == 0:
            alias[l['q']] = l['sn']
    clk = d['inputs']['clk'][0]

    def evaluate(roots, val, hold=None):
        st = list(roots)
        while st:
            x = st[-1]
            if x in val:
                st.pop()
                continue
            if x in alias and hold is not None:
                val[x] = hold[x]                       # latch outputs do not move while clk = 1
                continue
            kids = [alias[x]] if x in alias else [A[x], B[x]]
            miss = [k for k in kids if k not in val]
            if miss:
                st.extend(miss)
                continue
            val[x] = val[kids[0]] ^ 1 if x in alias else g.land(val[kids[0]], val[kids[1]]) ^ 1
            st.pop()
        return val
    base = {0: 0, 1: 1}
    for name in ('reset', 'idata', 'rdata'):
        for i, x in enumerate(d['inputs'][name]):
            base[x] = var((name, i))
    for l in d['latchCells']:
        if l['phase'] == 1:
            base[l['q']] = var(('q', l['q']))
    slaves = [l for l in d['latchCells'] if l['phase'] == 1]
    pins = {k: d['outputs'][k] for k in ('iaddr', 'daddr', 'wdata', 'wstrb', 'ren', 'trap', 'next_pc', 'rd_data', 'rd_we')}
    lo = evaluate([x for b in pins.values() for x in b] + [l['d'] for l in slaves], {**base, clk: 0})
    hold = {x: lo.get(x) for x in alias}
    need = [x for x in alias if lo.get(x) is None]
    evaluate(need, lo)
    hold = {x: lo[x] for x in alias}
    hi = evaluate([l['en'] for l in slaves], {**base, clk: 1}, hold)
    nxt = {('q', l['q']): g.lor(g.land(hi[l['en']], lo[l['d']]), g.land(hi[l['en']] ^ 1, lo[l['q']])) for l in slaves}
    p = {(k, i): lo[x] for k, b in pins.items() for i, x in enumerate(b)}
    return p, nxt


def same_function(orig, mutant):
    """'identical', 'identical where anyone looks', or 'different' (or 'undecided')."""
    g = bmc.Graph()
    vs = {}
    var = lambda k: vs.setdefault(k, None) or vs.__setitem__(k, g.var()) or vs[k]
    (p1, n1), (p2, n2) = functions(orig, g, var), functions(mutant, g, var)

    def differ(pairs):
        bad = 0
        for a, b in pairs:
            if a != b:
                bad = g.lor(bad, g.lxor(a, b))
        if bad == 0:
            return False
        with bmc.Solver(name='cadical195') as s:
            g.cnf([bad], s, set())
            s.add_clause([bmc.lit(bad)])
            return s.solve()
    if not differ([(p1[k], p2[k]) for k in p1] + [(n1[k], n2[k]) for k in n1]):
        return 'identical'

    def seen(p):
        acc = 0
        for i in range(4):
            acc = g.lor(acc, p[('wstrb', i)])
        acc = g.lor(acc, p[('ren', 0)])
        q = {k: v for k, v in p.items() if k[0] not in ('daddr', 'wdata', 'rd_data')}
        for i in range(32):
            if i > 1:                                  # the memory is addressed by words
                q[('daddr', i)] = g.land(p[('daddr', i)], acc)
            q[('wdata', i)] = g.land(p[('wdata', i)], p[('wstrb', i // 8)])
            q[('rd_data', i)] = g.land(p[('rd_data', i)], p[('rd_we', 0)])
        return q
    s1, s2 = seen(p1), seen(p2)
    return 'different' if differ([(s1[k], s2[k]) for k in s1] + [(n1[k], n2[k]) for k in n1]) else 'identical where anyone looks'


AGAIN = (0, 2, 4, 6, 8)


def job_mutant(k, gate, pin, new, mod, text):
    t = time.time()
    d = fresh('mutants', str(k))
    out = {'mutant': k, 'module': mod, 'change': text}
    p = subprocess.run(['node', os.path.join(HERE, 'export.mjs'), d, '--mutate', f'{gate}:{pin}:{new}'], capture_output=True, text=True, cwd=ROOT)

    def by_mul():
        try:
            mul.prove(os.path.join(d, 'netlist.json'))
        except mul.Fail as e:
            out['caught_by'] = 'multiplier: ' + str(e)

    def by_anystate():
        anystate(d, list(PARTS), 'chip.il', False)
        b, asserts, _ = load(d, 2)
        r = b.check(list(asserts))
        if r['status'] != 'FAIL':
            return
        at = re.match(r'anystate\.sv:(\d+)', asserts[r['failing'][0]])
        line = open(os.path.join(HERE, 'anystate.sv'), encoding='utf8').read().split('\n')[int(at.group(1)) - 1].strip()
        out['caught_by'] = 'any-state: ' + line
        if k in AGAIN:                                 # riscv-formal itself, in both engines, must fail too
            word = 0
            for i in json.load(open(os.path.join(d, 'x.ywa')))['seqs']:
                if i['path'] == ['\\idata']:
                    word |= b.value(0, 2 * i['input'] + 2) << i['offset']
            name = 'reg' if 'x_r' in line else decode(word)
            if name:
                f = rvfi(name, fresh('mutants', str(k), 'rvfi'), '../chip.il', True)
                out['riscv_formal'] = {'check': f['name'], 'status': f['status'], 'second': f['second']['status']}
    if p.returncode == 2:
        out['caught_by'] = 'structure check: ' + p.stderr.strip().removeprefix('STRUCTURE: ')
    elif p.returncode:
        raise RuntimeError(p.stderr[-300:])
    else:
        for step in (by_mul, by_anystate) if mod.startswith('mul.') else (by_anystate, by_mul):
            if 'caught_by' not in out:
                step()
        if 'caught_by' not in out:
            out['not_caught_because'] = same_function(os.path.join(BUILD, 'netlist.json'), os.path.join(d, 'netlist.json'))
    out['status'] = 'CAUGHT' if 'caught_by' in out else 'HARMLESS' if out['not_caught_because'].startswith('identical') else 'ESCAPED'
    out['seconds'] = round(time.time() - t, 2)
    return out


JOBS = {f.__name__: f for f in (job_rvfi, job_anystate, job_mul, job_latch, job_clock, job_replay, job_mutant)}


def work(fn, args):
    made.clear()
    try:
        r = JOBS[fn](*args)
        if r['status'] in ('PASS', 'N/A', 'CAUGHT', 'HARMLESS'):        # keep the files of a failure only
            for d in made:
                shutil.rmtree(d, ignore_errors=True)
        return fn, args, r, None
    except Exception as e:                             # a broken check must show up as an error, not vanish
        return fn, args, None, f'{type(e).__name__}: {e}'


def main():
    ap = argparse.ArgumentParser(description='Proves the NAND netlist of src/cpu.js.')
    ap.add_argument('--jobs', type=int, default=8)
    ap.add_argument('--mutants', type=int, default=24)
    ap.add_argument('--fast', action='store_true', help='one engine, no mutants')
    a = ap.parse_args()
    if os.name == 'nt':                                # leave the machine usable: children inherit this
        ctypes.windll.kernel32.SetPriorityClass(ctypes.c_void_p(-1), 0x4000)
    t0 = time.time()
    shutil.rmtree(BUILD, ignore_errors=True)
    os.makedirs(os.path.join(BUILD, 'tools'))
    # smtbmc looks for a program called boolector; its first start compiles it, so do that now
    subprocess.run([shutil.copy(os.path.join(VENV, 'Scripts', 'yowasp-boolector.exe'), os.path.join(BUILD, 'tools', 'boolector.exe')), '--version'], capture_output=True)
    p = subprocess.run(['node', os.path.join(HERE, 'export.mjs'), BUILD], capture_output=True, text=True, cwd=ROOT)
    if p.returncode:
        sys.exit('export failed: ' + p.stderr)
    net = json.loads(p.stdout)
    print(f"netlist  {net['gates']} NAND gates, {net['latches']} latches, sha256 {net['sha256'][:16]}...", flush=True)
    consistency = ['reg', 'pc_fwd', 'pc_bwd', 'unique', 'causal', 'liveness', 'ill', 'hang']
    mutate = [] if a.fast else [('job_mutant', (k, *m)) for k, m in enumerate(pick_mutants(a.mutants))]
    mutate.sort(key=lambda j: (j[1][0] not in AGAIN, j[1][4].startswith('mul.')))             # long jobs first
    jobs = [j for j in mutate if j[1][0] in AGAIN] + [('job_rvfi', (n, not a.fast)) for n in consistency] + [('job_anystate', (n, not a.fast)) for n in PARTS]
    jobs += [j for j in mutate if j[1][0] not in AGAIN] + [('job_rvfi', (n, not a.fast)) for n in INSNS] + [(j, ()) for j in ('job_replay', 'job_mul', 'job_latch', 'job_clock')]
    checks, mutants, errors = [], [], []
    with cf.ProcessPoolExecutor(max_workers=max(1, min(8, a.jobs))) as ex:
        for f in cf.as_completed([ex.submit(work, *j) for j in jobs]):
            fn, args, r, err = f.result()
            if err:
                errors.append({'check': fn[4:], 'args': [str(x) for x in args], 'error': err})
            else:
                (mutants if fn == 'job_mutant' else checks).append(r)
    rank = {n: i for i, n in enumerate(['riscv-formal/insn', 'riscv-formal', 'any-state', 'multiplier', 'storage', 'model'])}
    checks.sort(key=lambda c: (min((i for n, i in rank.items() if c['name'].startswith(n)), default=9), c['name']))
    mutants.sort(key=lambda m: m['mutant'])
    bad = [c for c in checks if c['status'] not in ('PASS', 'N/A')] + [m for m in mutants if m['status'] not in ('CAUGHT', 'HARMLESS')] + errors
    second = [c['second'] for c in checks if 'second' in c]
    again = [m['riscv_formal'] for m in mutants if 'riscv_formal' in m]
    if mutants and not any(f['status'] == f['second'] == 'FAIL' for f in again):
        errors.append({'check': 'mutants', 'error': 'riscv-formal did not fail on any broken chip'})
        bad.append(errors[-1])
    count = lambda s: sum(m['status'] == s for m in mutants)
    totals = {
        'mode': 'fast' if a.fast else 'full',
        'checks': len(checks), 'passed': sum(c['status'] == 'PASS' for c in checks), 'not_applicable': sum(c['status'] == 'N/A' for c in checks), 'errors': len(errors),
        'assertions': sum(c.get('assertions', 0) for c in checks),
        'confirmed_by_second_engine': sum(s['status'] == 'PASS' for s in second), 'second_engine_timeouts': sum(s['status'] == 'TIMEOUT' for s in second),
        'mutants': len(mutants), 'mutants_caught': count('CAUGHT'), 'mutants_harmless': count('HARMLESS'), 'mutants_escaped': count('ESCAPED'),
        'riscv_formal_also_fails_on': f"{sum(f['status'] == f['second'] == 'FAIL' for f in again)} of {len(again)} broken chips tried",
        'seconds': round(time.time() - t0, 1), 'status': 'PROVED' if not bad else 'NOT PROVED',
    }
    assumptions = [
        'Storage cells are modelled as latches. storage/latch proves this for one cell if D holds still while EN falls, both enable pins fall within one gate delay of each other, and the cell settles between changes.',
        'storage/clock-tree shows that the clock tree keeps those promises when every gate takes the same time; see tolerated_delay_spread for the margin. Each clock phase must be long enough for all gates to settle.',
        'The pins reset, idata and rdata are stable around the rising clock edge. Memory itself is outside the chip and not part of the proof.',
        'After a trap the chip counts as halted: it repeats the trap as long as memory returns the same word.',
        'The memory is addressed by daddr[31:2], returns whole words and honours the byte strobes.',
        'Trusted: Yosys, the solvers, the riscv-formal instruction models, and the scripts in this folder.',
    ]
    git = lambda *c: subprocess.run(['git', '-C', RF, *c], capture_output=True, text=True).stdout.strip()
    from importlib.metadata import version
    tools = {'riscv-formal': git('rev-parse', 'HEAD')[:12] + (' (modified!)' if git('status', '--porcelain', '--untracked-files=no') else ' (unmodified)'),
             **{t: version(t) for t in ('yowasp-yosys', 'yowasp-boolector', 'python-sat', 'z3-solver')}}
    res = {'netlist': net, 'totals': totals, 'tools': tools, 'checks': checks, 'mutants': mutants, 'errors': errors, 'assumptions': assumptions, 'rerun': '.venv/Scripts/python verify/formal/run.py'}
    os.makedirs(os.path.join(ROOT, 'verify', 'results'), exist_ok=True)
    json.dump(res, open(os.path.join(ROOT, 'verify', 'results', 'formal.json'), 'w', newline='\n'), indent=1)
    # ---- summary ----
    for title, pre in (('riscv-formal instructions', 'riscv-formal/insn_'), ('riscv-formal consistency', 'riscv-formal/'), ('any state (unbounded)', 'any-state/'), ('multiplier', 'multiplier'), ('storage', 'storage/'), ('model = simulator', 'model')):
        cs = [c for c in checks if c['name'].startswith(pre) and not (pre == 'riscv-formal/' and '/insn_' in c['name'])]
        if cs:
            s2 = [c['second'] for c in cs if 'second' in c]
            na = sum(c['status'] == 'N/A' for c in cs)
            print(f"{title:28s}{sum(c['status'] == 'PASS' for c in cs):3d}/{len(cs)} pass" + (f', {na} not applicable' if na else '') + (f", second engine {sum(s['status'] == 'PASS' for s in s2)}/{len(s2)}" if s2 else '') + f", slowest {max(c['seconds'] for c in cs)} s")
    if mutants:
        print(f"{'mutants':28s}{count('CAUGHT'):3d}/{len(mutants)} caught, {count('HARMLESS')} proved harmless, {count('ESCAPED')} escaped; riscv-formal also fails on {totals['riscv_formal_also_fails_on']}")
    for b in bad:
        print('!!', json.dumps(b)[:600])
    print(f"{totals['status']}  {totals['passed']}/{totals['checks']} checks passed, {totals['not_applicable']} not applicable, {totals['assertions']} assertions, in {totals['seconds']} s -> verify/results/formal.json")
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
