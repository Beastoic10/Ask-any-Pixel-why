// layout.js: the physical chip. Decodes the placement and wiring, and knows the shape of
// every rectangle on it, from the diffusion of each transistor up to the bond pads.
//
// Units. Placement and wiring count in tracks (one routing pitch). Shapes inside a cell use
// twentieths of a track, U = 20, so that everything stays an integer.

export const U = 20;
export const LAYERS = ['nwell', 'ndiff', 'pdiff', 'poly', 'contact', 'm1', 'via1', 'm2', 'via2', 'm3', 'via3', 'm4', 'via4', 'm5'];

// The one cell this chip is built from: a CMOS NAND, 4 tracks wide and 10 high. Two p-type
// transistors in parallel pull Y up when either input is 0; two n-type in series pull it
// down when both are 1. Each entry is [layer, x0, y0, x1, y1, what it is connected to].
export const CELL = [
  ['nwell', 0, 112, 80, 200, 'vdd'],
  ['ndiff', 4, 28, 27, 56, 'gnd'], ['ndiff', 27, 28, 33, 56, 'chan.A'], ['ndiff', 33, 28, 47, 56, 'mid'], ['ndiff', 47, 28, 53, 56, 'chan.B'], ['ndiff', 53, 28, 76, 56, 'Y'],
  ['pdiff', 4, 130, 27, 172, 'vdd'], ['pdiff', 27, 130, 33, 172, 'chan.A'], ['pdiff', 33, 130, 47, 172, 'Y'], ['pdiff', 47, 130, 53, 172, 'chan.B'], ['pdiff', 53, 130, 76, 172, 'vdd'],
  ['poly', 27, 22, 33, 180, 'A'], ['poly', 25, 65, 35, 75, 'A'], ['poly', 47, 22, 53, 180, 'B'], ['poly', 45, 65, 55, 75, 'B'],
  ['contact', 11, 39, 17, 45, 'gnd'], ['contact', 63, 39, 69, 45, 'Y'], ['contact', 11, 148, 17, 154, 'vdd'], ['contact', 37, 148, 43, 154, 'Y'], ['contact', 63, 148, 69, 154, 'vdd'],
  ['contact', 27, 67, 33, 73, 'A'], ['contact', 47, 67, 53, 73, 'B'],
  ['m1', 0, -10, 80, 10, 'gnd'], ['m1', 8, 0, 20, 48, 'gnd'], ['m1', 0, 190, 80, 210, 'vdd'], ['m1', 8, 145, 20, 200, 'vdd'], ['m1', 60, 145, 72, 200, 'vdd'],
  ['m1', 34, 84, 46, 157, 'Y'], ['m1', 34, 84, 76, 96, 'Y'], ['m1', 64, 36, 76, 96, 'Y'], ['m1', 60, 36, 76, 48, 'Y'],
  ['m1', 23, 62, 37, 78, 'A'], ['m1', 43, 62, 57, 78, 'B'],
];
export const JUMPER = ['m1', 23, 62, 57, 78, 'A'];        // ties A to B when the gate is an inverter
export const PIN = { A: [1, 3], B: [2, 3], Y: [3, 4] };   // grid point of each pin inside the cell
const WIRE = 5, VIA = 3;                                   // half width of a wire and of a via, in units

export function bytesFrom64(s) { const b = atob(s), u = new Uint8Array(b.length); for (let i = 0; i < u.length; i++) u[i] = b.charCodeAt(i); return u; }

export function decodeLayout(data, net) {
  const { W, H, MARGIN, CW, RH } = data, L = { ...data, net };
  const site = new Uint16Array(net.size).fill(65535), row = new Uint8Array(net.size), cells = new Int32Array(net.gateCount);
  const raw = bytesFrom64(data.cells); let k = 0;
  for (let n = 0; n < net.size; n++) { if (net.kind[n] !== 2) continue; const v = raw[2 * k] | raw[2 * k + 1] << 8; site[n] = v & 511; row[n] = v >> 9; cells[k++] = n; }
  const w = bytesFrom64(data.wires); let p = 0;
  const num = () => { let v = 0, s = 0, b; do { b = w[p++]; v |= (b & 127) << s; s += 7; } while (b & 128); return v; }, zig = () => { const v = num(); return v & 1 ? -(v + 1) / 2 : v / 2; };
  const S = data.segments, seg = { n: S, net: new Int32Array(S), layer: new Uint8Array(S), x0: new Uint16Array(S), y0: new Uint16Array(S), x1: new Uint16Array(S), y1: new Uint16Array(S) }, first = new Int32Array(net.size + 1);
  let i = 0;
  for (let n = 0, x = 0, y = 0; n < net.size; n++) { first[n] = i; if (n < 2) continue; for (let c = num(); c > 0; c--) { const h = w[p++], l = h & 3; let len = h >> 2; if (len === 63) len = num(); x += zig(); y += zig(); seg.net[i] = n; seg.layer[i] = l; seg.x0[i] = x; seg.y0[i] = y; seg.x1[i] = l & 1 ? x + len : x; seg.y1[i] = l & 1 ? y : y + len; i++; } }
  first[net.size] = i; if (i !== S) throw new Error('layout data is damaged');
  L.site = site; L.row = row; L.cells = cells; L.seg = seg; L.first = first;
  L.cellX = (n) => MARGIN + site[n] * CW; L.cellY = (n) => MARGIN + row[n] * RH;
  // where a pin meets the wiring, in tracks (centre of the grid point)
  L.pin = (n, which) => { const [px, py] = PIN[which]; return [L.cellX(n) + px + 0.5, L.cellY(n) + (row[n] & 1 ? RH - 1 - py : py) + 0.5]; };
  L.via = findVias(L);
  return L;
}

// A via joins two layers wherever wires of the same net share a grid point on both. The
// wiring data therefore does not list vias: they follow from it.
function findVias(L) {
  const { seg, first, W } = L, out = { net: [], layer: [], x: [], y: [] };
  for (let n = 2; n < L.net.size; n++) {
    const a = first[n], b = first[n + 1]; if (b - a < 2) continue;
    for (let l = 0; l < 3; l++) {
      // l and l + 1 run at right angles, so each pair of segments meets in at most one point
      const V = [], Hz = []; for (let i = a; i < b; i++) { if (seg.layer[i] === (l & 1 ? l + 1 : l)) V.push(i); if (seg.layer[i] === (l & 1 ? l : l + 1)) Hz.push(i); }
      if (!V.length || !Hz.length) continue; const byX = new Map(); for (const i of V) { const x = seg.x0[i]; if (!byX.has(x)) byX.set(x, []); byX.get(x).push(i); }
      for (const h of Hz) { const y = seg.y0[h], put = (x, list) => { for (const v of list) if (seg.y0[v] <= y && y <= seg.y1[v]) { out.net.push(n); out.layer.push(l); out.x.push(x); out.y.push(y); break; } }; if (seg.x1[h] - seg.x0[h] < byX.size) { for (let x = seg.x0[h]; x <= seg.x1[h]; x++) { const q = byX.get(x); if (q) put(x, q); } } else for (const [x, q] of byX) if (x >= seg.x0[h] && x <= seg.x1[h]) put(x, q); }
    }
  }
  return { n: out.net.length, net: Int32Array.from(out.net), layer: Uint8Array.from(out.layer), x: Uint16Array.from(out.x), y: Uint16Array.from(out.y) };
}

// the metal layers of a power rectangle and the spots where it drops a via array
const METAL = ['m2', 'm3', 'm4', 'm5'];
const overlap = (a, b) => { const r = [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])]; return r[0] < r[2] && r[1] < r[3] ? r : null; };

// Calls emit(layer, x0, y0, x1, y1, net) for every rectangle of the supply grid, the rails and
// the pads. net is 'vdd', 'gnd' or a net number. Units are U per track.
export function supplyShapes(L, emit) {
  const { W, H, MARGIN, CW, RH, ROWS, SITES, power, powerPads, io, slots } = L, t = (r) => r.map((v) => v * U);
  const vias = (layer, r, net, step = 20) => { const [x0, y0, x1, y1] = t(r); for (let y = y0 + 10; y < y1; y += step) for (let x = x0 + 10; x < x1; x += step) emit(layer, x - VIA, y - VIA, x + VIA, y + VIA, net); };
  // wide shapes stop a quarter track short of their edge, which leaves a full gap to the next wire
  const wide = (m, x0, y0, x1, y1, n) => emit(m, x0 + 5, y0 + 5, x1 - 5, y1 - 5, n);
  for (const p of power) { const r = t(p.r); for (const m of p.v ? ['m2', 'm4'] : ['m3', 'm5']) wide(m, ...r, p.name); }
  for (let i = 0; i < power.length; i++) for (let j = 0; j < power.length; j++) { const a = power[i], b = power[j]; if (!a.v || b.v || a.name !== b.name) continue; const o = overlap(a.r, b.r); if (o) for (const v of ['via2', 'via3', 'via4']) vias(v, o, a.name); }
  // metal-1 rails run under every row boundary and out to the ring on both sides
  for (let j = 0; j <= ROWS; j++) {
    const name = j & 1 ? 'vdd' : 'gnd', y = (MARGIN + j * RH) * U, ring = power.filter((p) => p.v && p.name === name && !p.feed), x0 = Math.min(...ring.map((p) => p.r[0])), x1 = Math.max(...ring.map((p) => p.r[2]));
    emit('m1', x0 * U, y - 10, x1 * U, y + 10, name); for (const p of ring) for (let x = p.r[0] * U + 10; x < p.r[2] * U; x += 20) emit('via1', x - VIA, y - VIA, x + VIA, y + VIA, name);
  }
  const pad = (x, y, side, net) => {
    const s = L.PAD / 2 - 1; for (const m of ['m4', 'm5']) wide(m, (x - s) * U, (y - s) * U, (x + s + 1) * U, (y + s + 1) * U, net); vias('via4', [x - s + 1, y - s + 1, x + s, y + s], net, 40);
    return s;
  };
  for (const p of powerPads) { const s = pad(p.x, p.y, p.side, p.name), f = L.PAD + 3; const r = [[p.x - 3, p.y, p.x + 4, f + 1], [p.x - 3, H - f - 1, p.x + 4, p.y], [p.x, p.y - 3, f + 1, p.y + 4], [W - f - 1, p.y - 3, p.x, p.y + 4]][p.side]; wide(p.side < 2 ? 'm4' : 'm5', ...t(r), p.name); void s; }
  io.forEach((p, i) => { const [x, y, side] = slots[L.padSlot[i]]; pad(x, y, side, p.net); const e = L.PAD + 4, q = [[x, y, e], [x, y, H - 1 - e], [x, y, e], [x, y, W - 1 - e]][side][2]; const c = (v) => v * U + 10; if (side < 2) emit('m4', c(x) - WIRE, Math.min(c(y), c(q) - WIRE), c(x) + WIRE, Math.max(c(y), c(q) + WIRE), p.net); else emit('m5', Math.min(c(x), c(q) - WIRE), c(y) - WIRE, Math.max(c(x), c(q) + WIRE), c(y) + WIRE, p.net); });
}

// every rectangle on the chip
export function allShapes(L, emit) {
  const { net, seg, via, CW, RH } = L;
  for (let k = 0; k < L.cells.length; k++) {
    const n = L.cells[k], ox = L.cellX(n) * U, oy = L.cellY(n) * U, f = L.row[n] & 1, h = RH * U, A = net.A[n], B = net.B[n], is = { A, B, Y: n };
    const put = ([layer, x0, y0, x1, y1, w]) => emit(layer, ox + x0, oy + (f ? h - y1 : y0), ox + x1, oy + (f ? h - y0 : y1), is[w] ?? w);
    for (const r of CELL) put(r); if (A === B) put(JUMPER);
  }
  const c = (v) => v * U + 10;
  for (let i = 0; i < seg.n; i++) emit(METAL[seg.layer[i]], c(seg.x0[i]) - WIRE, c(seg.y0[i]) - WIRE, c(seg.x1[i]) + WIRE, c(seg.y1[i]) + WIRE, seg.net[i]);
  for (let i = 0; i < via.n; i++) emit('via' + (via.layer[i] + 2), c(via.x[i]) - VIA, c(via.y[i]) - VIA, c(via.x[i]) + VIA, c(via.y[i]) + VIA, via.net[i]);
  // the via from metal 1 up to the wiring, at every pin that is used
  const drop = (n, pin, id) => { const [x, y] = L.pin(n, pin); emit('via1', x * U - VIA, y * U - VIA, x * U + VIA, y * U + VIA, id); };
  for (let k = 0; k < L.cells.length; k++) { const n = L.cells[k], A = net.A[n], B = net.B[n]; if (L.first[n + 1] > L.first[n]) drop(n, 'Y', n); if (A > 1) drop(n, 'A', A); if (B > 1 && B !== A) drop(n, 'B', B); }
  supplyShapes(L, emit);
}
