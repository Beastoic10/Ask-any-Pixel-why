// Writes what the outside layout check needs: the GDSII stream, and the gate netlist as SPICE.
import { readFileSync, writeFileSync } from 'node:fs';
import { buildCPU } from '../src/cpu.js';
import { decodeLayout } from '../src/layout.js';
import { writeGDS } from '../src/gds.js';
const net = buildCPU(), L = decodeLayout(JSON.parse(readFileSync('build/layout.json', 'utf8')), net), g = writeGDS(L); writeFileSync('build/because.gds', g);
const nm = (n) => (n === 0 ? 'gnd' : n === 1 ? 'vdd' : 'n' + n), io = L.io.map((p) => p);
let s = '* the netlist src/cpu.js describes: NAND gates only\n.SUBCKT NAND2 A B Y VDD GND\nM1 Y A VDD PMOS L=0.3U W=2.1U\nM2 Y B VDD PMOS L=0.3U W=2.1U\nM3 MID A GND NMOS L=0.3U W=1.4U\nM4 Y B MID NMOS L=0.3U W=1.4U\n.ENDS\n';
s += `.SUBCKT BECAUSE ${[...new Set(io.map((p) => nm(p.net)))].join(' ')} vdd gnd\n`; for (const n of L.cells) s += `X${n} ${nm(net.A[n])} ${nm(net.B[n])} n${n} vdd gnd NAND2\n`; writeFileSync('build/because.cir', s + '.ENDS\n');
writeFileSync('build/because_pins.txt', io.map((p) => `${p.name} ${nm(p.net)}`).join('\n'));
console.log(`because.gds ${(g.length / 1e6).toFixed(1)} MB, ${L.cells.length} cells`);
