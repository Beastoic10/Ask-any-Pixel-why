// export.mjs: turns the router's output into the compact file the page loads, and checks
// that decoding it gives back exactly what the router produced.
import { readFileSync, writeFileSync } from 'node:fs';
import { buildCPU } from '../src/cpu.js';
import { decodeLayout } from '../src/layout.js';
const net = buildCPU(), fp = JSON.parse(readFileSync('build/floorplan.json')), t = readFileSync('build/pnr_out.txt', 'utf8').split(/\s+/); let p = 0; const I = () => Number(t[p++]);
if (I() !== 0) throw new Error('the router left overlaps'); const NG = I(), pos = new Map(); for (let i = 0; i < NG; i++) { const n = I(); pos.set(n, [I(), I()]); } const padSlot = fp.io.map(() => I());
const cells = Buffer.alloc(NG * 2); let k = 0; for (let n = 0; n < net.size; n++) if (net.kind[n] === 2) { const [s, r] = pos.get(n); cells.writeUInt16LE(s | r << 9, 2 * k++); }
const routes = new Map(); let viaCount = 0; for (;;) { const n = I(), s = I(), v = I(); if (n < 0) break; const segs = [], vias = []; for (let i = 0; i < s; i++) segs.push([I(), I(), I(), I(), I()]); for (let i = 0; i < v; i++) vias.push([I(), I(), I()]); routes.set(n, { segs, vias }); viaCount += v; }
const out = []; const num = (v) => { while (v > 127) { out.push(v & 127 | 128); v = Math.floor(v / 128); } out.push(v); }, zig = (v) => num(v < 0 ? -v * 2 - 1 : v * 2);
let segments = 0, x = 0, y = 0, wire = 0;
for (let n = 2; n < net.size; n++) { const r = routes.get(n); if (!r) { num(0); continue; } num(r.segs.length); for (const [l, x0, y0, x1, y1] of r.segs) { const len = x1 - x0 + y1 - y0; out.push(l | Math.min(len, 63) << 2); if (len >= 63) num(len); zig(x0 - x); zig(y0 - y); x = x0; y = y0; segments++; wire += len; } }
const data = { ...fp, regions: fp.regions, padSlot, segments, wire, cells: cells.toString('base64'), wires: Buffer.from(out).toString('base64') };
writeFileSync('build/layout.json', JSON.stringify(data));
// round trip
const L = decodeLayout(JSON.parse(readFileSync('build/layout.json', 'utf8')), net); let i = 0, bad = 0;
for (let n = 2; n < net.size; n++) for (const [l, x0, y0, x1, y1] of routes.get(n)?.segs || []) { if (L.seg.net[i] !== n || L.seg.layer[i] !== l || L.seg.x0[i] !== x0 || L.seg.y0[i] !== y0 || L.seg.x1[i] !== x1 || L.seg.y1[i] !== y1) bad++; i++; }
const have = new Set(); for (let j = 0; j < L.via.n; j++) have.add(`${L.via.net[j]} ${L.via.layer[j]} ${L.via.x[j]} ${L.via.y[j]}`); let missing = 0; for (const [n, r] of routes) for (const v of r.vias) if (!have.has(`${n} ${v.join(' ')}`)) missing++;
console.log(`layout.json: ${(JSON.stringify(data).length / 1024).toFixed(0)} KB, ${segments} segments, ${wire} tracks of wire, ${L.via.n} vias (router asked for ${viaCount}, ${missing} missing), ${bad} decoding errors`);
if (bad || missing) process.exit(1);
