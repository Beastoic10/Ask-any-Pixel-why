// floorplan.mjs: decides where things go. The register file and the multiplier are regular
// arrays laid out by construction, one tile per bit; everything else gets a region and is
// placed by annealing (pnr.cpp). Units: 1 track = 1 routing pitch; a NAND is 4 x 10 tracks.
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { buildCPU } from '../src/cpu.js';
const net = buildCPU();
const CW = 4, RH = 10, MARGIN = 54, PAD = 22;
const SPINE = 10, LEFT = 160 + SPINE, GAP = 6, RIGHT = 170, SITES = LEFT + GAP + RIGHT, ROWS = 87;
const W = MARGIN * 2 + SITES * CW, H = MARGIN * 2 + ROWS * RH;
const cells = new Map();                       // gate -> {site,row} fixed or {region}
const scopeOf = (n) => net.mods[net.mod[n]], groupOf = (n) => net.groups[net.grp[n]].name;
const gates = []; for (let n = 2; n < net.size; n++) if (net.kind[n] === 2) gates.push(n);

// ---- arrays: role -> slot is the same in every tile, chosen to minimise wire length --------
const tiles = { rf: [], mul: [], rfs: [], muls: [] };
const TILE = { rf: [5, 2], mul: [5, 2], rfs: [7, 2], muls: [4, 2], last: [5, 3] };
const rest = [];
// both read ports of a register row name their select drivers alike; tell them apart by what they drive from
const portOf = (n, g) => { if (!g.startsWith('drv.n')) return ''; let m = n; while (groupOf(m).startsWith('drv')) m = net.A[m]; return groupOf(m)[0] + ':'; };
for (const n of gates) {
  const s = scopeOf(n), g = groupOf(n), b = net.bit[n]; let m;
  if ((m = /^rf\.x(\d+)$/.exec(s))) {
    const r = Number(m[1]);
    if (/^(q|a|b)(\.(s~|r~|p|q))?$|^q~$/.test(g)) tiles.rf.push({ n, role: g, col: 31 - b + (b < 16 ? 0 : 0), row: r - 1, bit: b }); else tiles.rfs.push({ n, role: portOf(n, g) + (g.startsWith('drv') && !g.endsWith('~') ? g + b : g), row: r - 1 });
  } else if (s === 'rf.wr' && /^sel~?$/.test(g) && b > 0) tiles.rfs.push({ n, role: g, row: b - 1 });
  else if ((m = /^mul\.r(\d+)$/.exec(s)) && Number(m[1]) > 0) {
    const i = Number(m[1]), col = /^pps/.test(g) ? 32 : b; tiles.mul.push({ n, role: g, row: i - 1, bit: col });
  } else if (s === 'mul.in' && (m = /^(?:drv\.)?b(?:\[(\d+)\])?~?$/.exec(g)) && Number(m[1] ?? b) > 0) tiles.muls.push({ n, role: g.replace(/\[\d+\]/, '') + (g.startsWith('drv') && !g.endsWith('~') ? b : ''), row: Number(m[1] ?? b) - 1 });
  else rest.push(n);
}
const X = new Float64Array(net.size).fill(-1), Y = new Float64Array(net.size).fill(-1), fixed = new Uint8Array(net.size);
// pin positions inside a cell, in tracks from its left edge and from the GND side
export const PIN = { A: [1.5, 3.5], B: [2.5, 3.5], Y: [3.5, 4.5] };
const spineL = 80, spineM = 80;                // array tiles left of the driver column, in sites
const place = {
  rf: (t, slot) => ({ site: (t.bit >= 16 ? (31 - t.bit) * 5 : 16 * 5 + SPINE + (15 - t.bit) * 5) + (slot % 5), row: t.row * 2 + Math.floor(slot / 5) }),
  rfs: (t, slot) => ({ site: spineL + (slot % SPINE), row: t.row * 2 + Math.floor(slot / SPINE) }),
  mul: (t, slot) => ({ site: LEFT + GAP + (t.bit >= 17 ? (32 - t.bit) * 5 : 16 * 5 + 5 + (16 - t.bit) * 5) + (slot % 5), row: t.row * 2 + Math.floor(slot / 5) }),
  muls: (t, slot) => ({ site: LEFT + GAP + spineM + (slot % 5), row: t.row * 2 + Math.floor(slot / 5) }),
};
const slots = { rf: 10, rfs: 2 * SPINE, mul: 10, muls: 10 };
const perm = {};
for (const k of Object.keys(slots)) {
  const count = new Map(); for (const t of tiles[k]) count.set(t.role, (count.get(t.role) || 0) + 1);
  const roles = [...count.keys()]; perm[k] = new Map();
  if (k !== 'mul') { if (roles.length > slots[k]) throw new Error(k + ' has too many roles ' + roles); roles.forEach((r, i) => perm[k].set(r, i)); } else roles.filter((r) => r !== 'pps~' && r !== 'pps').forEach((r, i) => perm[k].set(r, i));
}
// the last multiplier row has 11 gates a bit and the sign column has odd ones: give them private slots
function slotOf(k, t) {
  if (k !== 'mul') return perm[k].get(t.role);
  return perm.mul.has(t.role) ? perm.mul.get(t.role) : null;
}
const at = (n, p) => { X[n] = p.site * CW; Y[n] = p.row * RH; fixed[n] = 1; };
function layArrays() {
  const used = new Set(), late = [];
  for (const k of Object.keys(slots)) for (const t of tiles[k]) { const s = slotOf(k, t); if (s === null || s > 9 && k === 'mul') { late.push(t); continue; } const p = place[k](t, s), key = p.site * 1000 + p.row; if (used.has(key)) { late.push(t); continue; } used.add(key); at(t.n, p); }
  for (const t of late) {                      // nearest free site inside the array
    const c = place.mul(t, 2); let best = null, bd = 1e9;
    for (let dr = -1; dr <= 3; dr++) for (let ds = -12; ds <= 12; ds++) { const s = c.site + ds, r = t.row * 2 + dr; if (s < LEFT + GAP || s >= SITES || r < 0 || r > 64 || used.has(s * 1000 + r)) continue; const d = Math.abs(ds) * CW + Math.abs(dr) * RH; if (d < bd) { bd = d; best = { site: s, row: r }; } }
    if (!best) throw new Error('no room for ' + net.nameOf(t.n)); used.add(best.site * 1000 + best.row); at(t.n, best);
  }
  return used;
}
// half-perimeter wire length over the nets that stay inside an array
const fan = net.fanout();
const pinAt = (g, pin) => [X[g] + PIN[pin][0], Y[g] + PIN[pin][1]];
function hpwl(list) { let sum = 0; for (const n of list) { let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, k = 0; const add = (p) => { if (p[0] < x0) x0 = p[0]; if (p[0] > x1) x1 = p[0]; if (p[1] < y0) y0 = p[1]; if (p[1] > y1) y1 = p[1]; k++; }; if (fixed[n]) add(pinAt(n, 'Y')); for (let i = fan.start[n]; i < fan.start[n + 1]; i++) { const g = fan.sink[i] >> 1; if (fixed[g]) add(pinAt(g, fan.sink[i] & 1 ? 'B' : 'A')); } if (k > 1) sum += x1 - x0 + y1 - y0; } return sum; }
layArrays();
let seed = 7; const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
for (const k of ['rf', 'rfs', 'mul', 'muls']) {
  const mids = tiles[k].filter((t) => (k === 'rf' || k === 'mul' ? t.row >= 9 && t.row <= 17 && t.bit >= 5 && t.bit <= 8 : t.row >= 8 && t.row <= 18)), sample = mids.map((t) => t.n), all = new Set(sample); for (const n of sample) { all.add(net.A[n]); all.add(net.B[n]); } const list = [...all];
  const near = tiles[k].filter((t) => (k === 'rf' || k === 'mul' ? t.row >= 4 && t.row <= 22 && t.bit >= 3 && t.bit <= 10 : true));
  const relay = () => { for (const t of near) { const s = slotOf(k, t); if (s !== null) at(t.n, place[k](t, s)); } };
  const roles = [...perm[k].keys()], S = slots[k]; let cur = hpwl(list), best = cur, keep = new Map(perm[k]); const start = cur;
  for (let it = 0, T = cur * 0.02; it < 2600; it++, T *= 0.9975) {
    const a = roles[Math.floor(rnd() * roles.length)], to = Math.floor(rnd() * S), old = perm[k].get(a), b = roles.find((r) => perm[k].get(r) === to); if (to === old) continue;
    perm[k].set(a, to); if (b) perm[k].set(b, old); relay(); const c = hpwl(list);
    if (c <= cur || rnd() < Math.exp((cur - c) / T)) { cur = c; if (c < best) { best = c; keep = new Map(perm[k]); } } else { perm[k].set(a, old); if (b) perm[k].set(b, to); }
  }
  perm[k] = keep; fixed.fill(0); layArrays(); console.log(`tile ${k}: ${roles.length} roles, sample wire ${start.toFixed(0)} -> ${best.toFixed(0)}`);
}
const used = layArrays();

// ---- regions for the rest -------------------------------------------------------------------
const R = [                                     // name, pattern, site0, site1, row0, row1 (exclusive)
  ['write port', /^rf\.wr$/, 0, LEFT, 62, 65], ['adder', /^alu\.(op|add|logic|cmp)$/, 0, LEFT, 65, 75], ['shifter', /^alu\.shift$/, 0, LEFT, 75, 81], ['result', /^wb$/, 0, LEFT, 81, ROWS],
  ['multiplier output', /^mul\.(in|hi|out|r0)$/, LEFT + GAP, SITES, 65, 72], ['program counter', /^(pc(\..*)?|imm)$/, LEFT + GAP, SITES, 72, 82], ['decoder', /^(dec|clk|top|pins)$/, LEFT + GAP, LEFT + GAP + 84, 82, ROWS], ['load / store', /^lsu$/, LEFT + GAP + 84, SITES, 82, ROWS],
];
const regionOf = new Map(), load = R.map(() => 0);
for (const n of rest) { const i = R.findIndex((r) => r[1].test(scopeOf(n))); if (i < 0) throw new Error('no region for ' + net.nameOf(n)); regionOf.set(n, i); load[i]++; }
R.forEach((r, i) => { const sites = (r[3] - r[2]) * (r[5] - r[4]); console.log(`region ${r[0].padEnd(18)} ${load[i]} cells in ${sites} sites (${(100 * load[i] / sites).toFixed(0)}%)`); });
// starting guess: by bit position
for (const n of rest) { const r = R[regionOf.get(n)], b = net.groups[net.grp[n]].nets.length > 1 ? net.bit[n] & 31 : 16; const s = Math.round(r[2] + (31 - b) / 32 * (r[3] - r[2] - 6) + 2); let done = false; for (let d = 0; d < 400 && !done; d++) for (const ds of d ? [d, -d] : [0]) for (let row = r[4]; row < r[5] && !done; row++) { const q = s + ds; if (q < r[2] || q >= r[3] || used.has(q * 1000 + row)) continue; used.add(q * 1000 + row); X[n] = q * CW; Y[n] = row * RH; done = true; } if (!done) throw new Error('region full ' + r[0]); }

// ---- pads -------------------------------------------------------------------------------------
const io = []; const slotsP = []; const addIO = (name, dir) => net[dir === 'in' ? 'inputs' : 'outputs'][name].forEach((n, i) => io.push({ name: net[dir === 'in' ? 'inputs' : 'outputs'][name].length > 1 ? `${name}[${i + (name === 'iaddr' ? 2 : 0)}]` : name, net: n, dir }));
['clk', 'reset', 'idata', 'rdata'].forEach((n) => addIO(n, 'in')); ['iaddr', 'daddr', 'wdata', 'wstrb', 'ren', 'trap'].forEach((n) => addIO(n, 'out'));
// pad slots around the edge; a few at fixed places carry power, the annealer hands out the rest
const powerPads = []; { const NP = io.length + 12, nx = Math.round(NP / 2 * (W - 3 * PAD) / (W + H - 6 * PAD)), ny = Math.ceil(NP / 2 - nx);
  const q = (n, f) => Math.round((n - 1) * f), px = { [q(nx, 0.3)]: 'vdd', [q(nx, 0.3) + 1]: 'gnd', [q(nx, 0.7)]: 'vdd', [q(nx, 0.7) + 1]: 'gnd' }, py = { [q(ny, 0.5)]: 'vdd', [q(ny, 0.5) + 1]: 'gnd' };
  const add = (s, name) => (name ? powerPads.push({ name, x: s[0], y: s[1], side: s[2] }) : slotsP.push(s));
  for (let i = 0; i < nx; i++) { const x = Math.round(PAD * 1.9 + (W - 3.8 * PAD) * (i + 0.5) / nx); add([x, PAD / 2 + 4, 0], px[i]); add([x, H - PAD / 2 - 4, 1], px[i]); }
  for (let i = 0; i < ny; i++) { const y = Math.round(PAD * 1.9 + (H - 3.8 * PAD) * (i + 0.5) / ny); add([PAD / 2 + 4, y, 2], py[i]); add([W - PAD / 2 - 4, y, 3], py[i]); } }
if (slotsP.length < io.length) throw new Error('not enough pad slots');
console.log(`die ${W} x ${H} tracks, ${gates.length} gates, ${io.length} signal pads in ${slotsP.length} slots`);

const hash = createHash('sha256').update(Buffer.from(net.A.buffer)).update(Buffer.from(net.B.buffer)).digest('hex').slice(0, 16);
let o = `${W} ${H} ${MARGIN} ${CW} ${RH} ${ROWS} ${SITES} ${PAD}\n${net.size} ${gates.length} ${R.length} ${io.length} ${slotsP.length}\n`;
// power: a VDD and a GND ring between the pads and the core, and a pair of straps in the gap
// between the arrays. Vertical pieces sit on M2+M4, horizontal ones on M3+M5.
const RING = { vdd: [29, 35], gnd: [37, 43] }, gx = MARGIN + LEFT * CW, power = [];
for (const [name, [a, b]] of Object.entries(RING)) { power.push({ name, v: 1, r: [a, a, b, H - a] }, { name, v: 1, r: [W - b, a, W - a, H - a] }, { name, v: 0, r: [a, a, W - a, b] }, { name, v: 0, r: [a, H - b, W - a, H - a] }); }
power.push({ name: 'vdd', v: 1, strap: 1, r: [gx + 3, RING.vdd[0], gx + 9, H - RING.vdd[0]] }, { name: 'gnd', v: 1, strap: 1, r: [gx + 15, RING.gnd[0], gx + 21, H - RING.gnd[0]] });
for (const p of powerPads) { const [a, b] = RING[p.name], e = PAD + 3, r = [[p.x - 3, e, p.x + 4, b], [p.x - 3, H - b, p.x + 4, H - e], [e, p.y - 3, b, p.y + 4], [W - b, p.y - 3, W - e, p.y + 4]][p.side]; power.push({ name: p.name, v: p.side < 2 ? 1 : 0, feed: 1, r }); }
// keep wires out of: the supply shapes (on their own layers) and the strip the pads stand in (on all)
const edge = PAD + 4, strip = [[0, 0, W, edge], [0, H - edge, W, H], [0, 0, edge, H], [W - edge, 0, W, H]], keep = [...power.map((p) => [p.r, p.v ? 0 : 1]), ...strip.flatMap((r) => [[r, 0], [r, 1]])];
o += `${keep.length}\n` + keep.map((k) => k[0].join(' ')).join('\n') + '\n' + keep.map((k) => k[1]).join(' ') + '\n';
for (const r of R) o += `${r[2]} ${r[3]} ${r[4]} ${r[5]}\n`;
for (const n of gates) o += `${n} ${net.A[n]} ${net.B[n]} ${fixed[n] ? -1 : regionOf.get(n)} ${X[n] / CW} ${Y[n] / RH}\n`;
for (const p of io) o += `${p.net} ${p.dir === 'in' ? 0 : 1}\n`;
for (const s of slotsP) o += s.join(' ') + '\n';
writeFileSync('build/place_in.txt', o);
writeFileSync('build/floorplan.json', JSON.stringify({ W, H, MARGIN, CW, RH, ROWS, SITES, PAD, LEFT, GAP, SPINE, hash, power, powerPads, io, slots: slotsP, regions: R.map((r) => ({ name: r[0], site0: r[2], site1: r[3], row0: r[4], row1: r[5] })) }));
