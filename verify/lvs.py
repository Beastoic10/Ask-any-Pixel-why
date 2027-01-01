# lvs.py: an outside opinion on the layout. KLayout, an industry tool that shares no code with
# this project, reads the GDSII file, finds every transistor by looking for polysilicon that
# crosses diffusion, follows the metal to see what is connected to what, and compares the
# circuit it finds with the gate netlist. It also measures every width and gap.
# usage: python verify/lvs.py drc|lvs
import sys, time, json, os
import klayout.db as db
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'); t0 = time.time()
NAMES = ['nwell', 'ndiff', 'pdiff', 'poly', 'contact', 'm1', 'via1', 'm2', 'via2', 'm3', 'via3', 'm4', 'via4', 'm5']
ly = db.Layout(); ly.read(os.path.join(root, sys.argv[2] if len(sys.argv) > 2 else 'build/because.gds')); top = ly.top_cell(); um = lambda v: int(round(v / ly.dbu))
say = lambda *a: print(f'[{time.time() - t0:5.1f} s]', *a, flush=True)
idx = {n: ly.layer(i + 1, 0) for i, n in enumerate(NAMES)}

def drc():
    # the chip is checked in tiles, four at a time; each tile sees 6 um beyond its edge
    bad, out, tp = {}, {}, db.TilingProcessor(); tp.tile_size(120, 120); tp.tile_border(6, 6); tp.threads = 4; tp.dbu = ly.dbu; q = []
    for n, i in idx.items(): tp.input(n, db.RecursiveShapeIterator(ly, top, i))
    def rule(name, expr): k = f'o{len(out)}'; out[k] = (name, db.Region()); tp.output(k, out[k][1]); q.append(f'_output({k}, {expr});')
    for n, w, s in [('poly', .3, .5), ('ndiff', 1.4, .4), ('pdiff', 2.1, .4), ('m1', .5, .3), ('m2', .5, .5), ('m3', .5, .5), ('m4', .5, .5), ('m5', .5, .5)]:
        rule(f'{n} at least {w} um wide', f'{n}.merged.width_check({um(w)})'); rule(f'{n} at least {s} um apart', f'{n}.merged.space_check({um(s)})')
    for n in ['contact', 'via1', 'via2', 'via3', 'via4']:
        rule(f'{n} is exactly 0.3 x 0.3 um', f'{n}.merged - {n}.merged.rectangles.with_area({um(.3) ** 2}, false)'); rule(f'{n} at least 0.4 um apart', f'{n}.merged.space_check({um(.4)})')
    for v, lo, hi in [('via1', 'm1', 'm2'), ('via2', 'm2', 'm3'), ('via3', 'm3', 'm4'), ('via4', 'm4', 'm5')]:
        for m in (lo, hi): rule(f'{m} covers {v} by 0.1 um', f'{v}.merged.sized({um(.1)}) - {m}')
    rule('metal 1 covers contacts by 0.1 um', f'contact.merged.sized({um(.1)}) - m1'); rule('every contact lands on diffusion or poly', f'contact.merged.sized({um(.1)}) - (ndiff + pdiff + poly)')
    rule('contact to gate at least 0.2 um', f'(contact & (ndiff + pdiff)).separation_check(poly & (ndiff + pdiff), {um(.2)})')
    rule('poly passes the diffusion by 0.3 um', f'((ndiff + pdiff).merged & poly.merged).sized(0, {um(.3)}, 2) - poly'); rule('pdiff inside nwell by 0.5 um up and down', f'pdiff.merged.sized(0, {um(.5)}, 2) - nwell'); rule('ndiff outside nwell', 'ndiff & nwell')
    tp.queue(' '.join(q)); tp.execute('drc')
    for name, r in out.values(): bad[name] = r.count(); say(f'{"ok  " if not bad[name] else "FAIL"} {name}: {bad[name]}', '' if not bad[name] else str(r)[:160])
    return {'rules': len(bad), 'violations': sum(bad.values()), 'detail': bad}

def reference():
    nl = db.Netlist(); cl = {}
    for n in ('NMOS', 'PMOS'): c = db.DeviceClassMOS3Transistor(); c.name = n; nl.add(c); cl[n] = c
    nand = db.Circuit(); nand.name = 'NAND2'; nl.add(nand); nn = {}
    for p in ['A', 'B', 'Y', 'VDD', 'GND']: nn[p] = nand.create_net(p); nand.connect_pin(nand.create_pin(p), nn[p])
    nn['MID'] = nand.create_net('MID')
    for name, kind, d, g, s, w in [('M1', 'PMOS', 'Y', 'A', 'VDD', 2.1), ('M2', 'PMOS', 'Y', 'B', 'VDD', 2.1), ('M3', 'NMOS', 'MID', 'A', 'GND', 1.4), ('M4', 'NMOS', 'Y', 'B', 'MID', 1.4)]:
        m = nand.create_device(cl[kind], name); m.connect_terminal('D', nn[d]); m.connect_terminal('G', nn[g]); m.connect_terminal('S', nn[s]); m.set_parameter('W', w); m.set_parameter('L', .3)
    c = db.Circuit(); c.name = 'BECAUSE'; nl.add(c); nets = {}
    def net(n):
        if n not in nets: nets[n] = c.create_net(n)
        return nets[n]
    pins = {}
    for l in open(os.path.join(root, 'build/because_pins.txt')):
        name, n = l.split(); pins[name] = n
    for l in open(os.path.join(root, 'build/because.cir')):
        if l[0] != 'X': continue
        f = l.split(); s = c.create_subcircuit(nand, f[0])
        for p, n in zip(['A', 'B', 'Y', 'VDD', 'GND'], f[1:6]): s.connect_pin(nand.pin_by_name(p), net(n))
    for name, n in list(pins.items()) + [('vdd', 'vdd'), ('gnd', 'gnd')]: net(n).name = name if n in ('vdd', 'gnd') or n not in done else net(n).name; done.add(n); c.connect_pin(c.create_pin(name), net(n)) if net(n).pin_count() == 0 else None
    return nl
done = set()

def lvs():
    x = db.LayoutToNetlist(db.RecursiveShapeIterator(ly, top, [])); x.threads = 4
    L = {n: x.make_layer(i, n) for n, i in idx.items()}; txt = x.make_text_layer(idx['m5'], 'names')
    ng, pg, ns, ps = L['ndiff'] & L['poly'], L['pdiff'] & L['poly'], L['ndiff'] - L['poly'], L['pdiff'] - L['poly']
    for r, n in [(ng, 'ngate'), (pg, 'pgate'), (ns, 'nsd'), (ps, 'psd')]: x.register(r, n)
    x.extract_devices(db.DeviceExtractorMOS3Transistor('NMOS'), {'SD': ns, 'G': ng, 'P': L['poly']}); x.extract_devices(db.DeviceExtractorMOS3Transistor('PMOS'), {'SD': ps, 'G': pg, 'P': L['poly']}); say('transistors found')
    for r in [L['poly'], ns, ps] + [L[n] for n in NAMES[4:]]: x.connect(r)
    for a, b in [(L['poly'], L['contact']), (ns, L['contact']), (ps, L['contact']), (L['contact'], L['m1'])] + [(L[NAMES[i]], L[NAMES[i + 1]]) for i in range(5, 13)] + [(L['m5'], txt)]: x.connect(a, b)
    x.extract_netlist(); nl = x.netlist(); nl.make_top_level_pins(); say('wiring followed')
    c = nl.circuit_by_name('BECAUSE'); nand = nl.circuit_by_name('NAND2'); dev = sum(1 for _ in nand.each_device()); subs = sum(1 for _ in c.each_subcircuit()); say(f'extracted {subs} cells of {dev} transistors, {sum(1 for _ in c.each_net())} nets'); 
    other = [d.name for d in c.each_device()]; say('devices outside cells:', len(other)); ref = reference()
    shorts = [n.expanded_name() for n in c.each_net() if ',' in n.expanded_name()]; say('labels shorted together:', shorts[:5])
    class Log(db.GenericNetlistCompareLogger):
        def __init__(self): super().__init__(); self.n = []; self.ok = {}
        def net_mismatch(self, a, b, msg=''): self.n.append(('net', a.expanded_name() if a else None, b.expanded_name() if b else None, msg))
        def subcircuit_mismatch(self, a, b, msg=''): self.n.append(('cell', a.expanded_name() if a else None, b.expanded_name() if b else None, msg))
        def device_mismatch(self, a, b, msg=''): self.n.append(('device', str(a), str(b), msg))
        def match_ambiguous_nets(self, a, b, msg=''): self.ok['ambiguous'] = self.ok.get('ambiguous', 0) + 1
        def match_nets(self, a, b): self.ok['nets'] = self.ok.get('nets', 0) + 1
        def match_subcircuits(self, a, b): self.ok['cells'] = self.ok.get('cells', 0) + 1
        def match_devices(self, a, b): self.ok['devices'] = self.ok.get('devices', 0) + 1
    log = Log(); cmp = db.NetlistComparer(log); cmp.max_depth = 20; cmp.max_branch_complexity = 200; same = cmp.compare(nl, ref); say('compare:', 'MATCH' if same else 'DIFFERENT', log.ok, log.n[:6])
    return {'match': bool(same), 'cells': subs, 'transistors': subs * dev, 'nets': sum(1 for _ in c.each_net()), 'mismatches': len(log.n), 'matched': log.ok}

what = sys.argv[1]; r = drc() if what == 'drc' else lvs(); r['tool'] = 'KLayout 0.30.14'; r['seconds'] = round(time.time() - t0, 1); say(what, {k: v for k, v in r.items() if k != 'detail'})
if len(sys.argv) < 3: json.dump(r, open(os.path.join(root, f'verify/results/{what}.json'), 'w'), indent=1)
sys.exit(0 if (r.get('match') or r.get('violations') == 0) else 1)
