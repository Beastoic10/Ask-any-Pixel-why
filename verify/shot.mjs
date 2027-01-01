// Helper: runs a program on the gates and saves what is on the screen as a PNG.
// usage: node verify/shot.mjs programs/snake.c out.png frames [scale] [columns]
import { readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { compileC, MAP } from '../src/cc.js';
import { PALETTE } from '../src/palette.js';
import { machine, load, EXIT } from './board.mjs';
export function png(w, h, rgb) {
  const crcT = Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n >>> 0; }), crc = (b) => { let c = ~0; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0; };
  const chunk = (t, d) => { const b = Buffer.alloc(12 + d.length); b.writeUInt32BE(d.length); b.write(t, 4, 'latin1'); d.copy(b, 8); b.writeUInt32BE(crc(b.subarray(4, 8 + d.length)), 8 + d.length); return b; }, head = Buffer.alloc(13); head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  const raw = Buffer.alloc(h * (1 + 3 * w)); for (let y = 0; y < h; y++) Buffer.from(rgb.buffer, rgb.byteOffset + y * 3 * w, 3 * w).copy(raw, y * (1 + 3 * w) + 1);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
if (process.argv[1].endsWith('shot.mjs')) {
  const [, , file, out, frames = '120', scale = '3', cols = '3'] = process.argv, prog = compileC(readFileSync(file, 'utf8')), m = load(machine(), prog), N = Number(frames), S = Number(scale), C = Number(cols), n = C * 2, w = 128 * S, h = 96 * S, W = (w + 6) * C, H = (h + 6) * 2, rgb = new Uint8Array(W * H * 3).fill(120); let max = 0, busy = 0, worst = 0; const t0 = performance.now();
  for (let f = 1, k = 0; f <= N; f++) { m.ram32[MAP.TICKS >> 2] = f; const c0 = m.cycle; const e = m.run(131000); const d = m.cycle - c0; busy += d; if (d > max) { max = d; worst = f; } if (e === EXIT.TRAP || e === EXIT.BUS) { console.log('stopped', e, 'pc', m.pc.toString(16), 'frame', f); break; }
    if (f >= Math.round((k + 1) * N / n)) { const ox = (k % C) * (w + 6) + 3, oy = Math.floor(k / C) * (h + 6) + 3; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) rgb.set(PALETTE[m.ram[MAP.SCREEN + ((y / S) | 0) * 128 + ((x / S) | 0)]], ((oy + y) * W + ox + x) * 3); k++; } }
  writeFileSync(out, png(W, H, rgb)); console.log(`${prog.code.length} instructions, ${N} frames in ${(performance.now() - t0).toFixed(0)} ms, ${(busy / N).toFixed(0)} cycles a frame on average, ${max} at most (frame ${worst})`);
}
