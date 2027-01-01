// gds.js: writes the chip as a GDSII stream, the file format layouts are exchanged in.
// One track is drawn as 1 micrometre. The design rules are generic, not any foundry's.
import { CELL, JUMPER, LAYERS, U, allShapes } from './layout.js';

const NM = 1000 / U;                                // database units (nm) per layout unit
export const GDS_LAYER = Object.fromEntries(LAYERS.map((l, i) => [l, i + 1]));

export function writeGDS(L, name = 'BECAUSE') {
  let buf = new Uint8Array(1 << 24), dv = new DataView(buf.buffer), p = 0;
  const room = (n) => { if (p + n <= buf.length) return; const b = new Uint8Array(buf.length * 2); b.set(buf); buf = b; dv = new DataView(buf.buffer); };
  const rec = (type, dt, n) => { room(n + 4); dv.setUint16(p, n + 4); buf[p + 2] = type; buf[p + 3] = dt; p += 4; };
  const i2 = (type, ...v) => { rec(type, 2, v.length * 2); for (const x of v) { dv.setInt16(p, x); p += 2; } }, i4 = (type, ...v) => { rec(type, 3, v.length * 4); for (const x of v) { dv.setInt32(p, x); p += 4; } };
  const str = (type, s) => { const n = s.length + (s.length & 1); rec(type, 6, n); for (let i = 0; i < n; i++) buf[p++] = i < s.length ? s.charCodeAt(i) : 0; };
  const real = (type, ...v) => { rec(type, 5, v.length * 8); for (const x of v) { let e = 64, m = x; while (m >= 1) { m /= 16; e++; } while (m < 1 / 16) { m *= 16; e--; } buf[p] = e; let f = m; for (let i = 1; i < 8; i++) { f *= 256; const d = Math.floor(f); buf[p + i] = d; f -= d; } p += 8; } };
  const none = (type) => rec(type, 0, 0), when = (type) => i2(type, 2027, 1, 1, 0, 0, 0, 2027, 1, 1, 0, 0, 0);
  const box = (layer, x0, y0, x1, y1) => { none(0x08); i2(0x0d, GDS_LAYER[layer]); i2(0x0e, 0); i4(0x10, x0 * NM, y0 * NM, x1 * NM, y0 * NM, x1 * NM, y1 * NM, x0 * NM, y1 * NM, x0 * NM, y0 * NM); none(0x11); };
  const ref = (cell, x, y, flip) => { none(0x0a); str(0x12, cell); if (flip) { rec(0x1a, 1, 2); dv.setUint16(p, 0x8000); p += 2; } i4(0x10, x * NM, y * NM); none(0x11); };
  const text = (layer, s, x, y) => { none(0x0c); i2(0x0d, GDS_LAYER[layer]); i2(0x16, 0); i4(0x10, x * NM, y * NM); str(0x19, s); none(0x11); };
  i2(0x00, 600); when(0x01); str(0x02, name); real(0x03, 1e-3, 1e-9);
  // the one cell
  when(0x05); str(0x06, 'NAND2'); { const wide = new Map(); for (const [layer, x0, y0, x1, y1] of CELL) { const k = `${layer} ${y0} ${y1}`; if (/diff/.test(layer)) { const r = wide.get(k); if (r) { r[0] = Math.min(r[0], x0); r[1] = Math.max(r[1], x1); } else wide.set(k, [x0, x1]); } else box(layer, x0, y0, x1, y1); } for (const [k, [a, b]] of wide) { const [layer, y0, y1] = k.split(' '); box(layer, a, Number(y0), b, Number(y1)); } } none(0x07);
  when(0x05); str(0x06, name);
  const { net } = L, h = L.RH * U; let skip = L.cells.length * CELL.length;
  for (let k = 0; k < L.cells.length; k++) { const n = L.cells[k], x = L.cellX(n) * U, y = L.cellY(n) * U, f = L.row[n] & 1; ref('NAND2', x, f ? y + h : y, f); if (net.A[n] === net.B[n]) { const [l, x0, y0, x1, y1] = JUMPER; box(l, x + x0, f ? y + h - y1 : y + y0, x + x1, f ? y + h - y0 : y + y1); skip++; } }
  allShapes(L, (layer, x0, y0, x1, y1) => { if (skip > 0) { skip--; return; } box(layer, x0, y0, x1, y1); });
  L.io.forEach((q, i) => { const [x, y] = L.slots[L.padSlot[i]]; text('m5', q.name, x * U + 10, y * U + 10); });
  for (const q of L.powerPads) text('m5', q.name, q.x * U + 10, q.y * U + 10);
  none(0x07); none(0x04); return buf.slice(0, p);
}
