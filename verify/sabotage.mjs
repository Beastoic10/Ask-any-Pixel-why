// Damages the layout in known ways. The layout checks must catch every one of these.
import { readFileSync, writeFileSync } from 'node:fs';
import { buildCPU } from '../src/cpu.js';
import { decodeLayout } from '../src/layout.js';
import { writeGDS } from '../src/gds.js';
const net = buildCPU(), load = () => decodeLayout(JSON.parse(readFileSync('build/layout.json', 'utf8')), net);
{ const L = load(), s = L.seg; let i = 60000; while (s.layer[i] !== 1 || s.x1[i] - s.x0[i] < 12) i++; s.x1[i] = s.x0[i] + 5; writeFileSync('build/cut.gds', writeGDS(L)); console.log(`cut: net ${net.nameOf(s.net[i])}, metal 3, at ${s.x0[i]},${s.y0[i]}`); }
{ const L = load(), s = L.seg; let i = 90000; for (;; i++) { if (s.layer[i] !== 0) continue; const j = s.net.findIndex((n, j) => n !== s.net[i] && s.layer[j] === 0 && s.x0[j] === s.x0[i] && s.y0[j] === s.y1[i] + 2); if (j < 0) continue; s.y1[i] = s.y0[j]; console.log(`short: ${net.nameOf(s.net[i])} touches ${net.nameOf(s.net[j])}, metal 2, at ${s.x0[i]},${s.y1[i]}`); break; } writeFileSync('build/short.gds', writeGDS(L)); }
