// spec.js: RV32I + Zmmul as the manual states it, one instruction at a time. It shares no code
// with the chip, the compiler or the simulator: it exists so that they can be wrong against it.
export function step(s, mem) {
  const i = mem.fetch(s.pc), x = s.x, op = i & 127, rd = (i >>> 7) & 31, f3 = (i >>> 12) & 7, rs1 = (i >>> 15) & 31, rs2 = (i >>> 20) & 31, f7 = i >>> 25;
  const a = x[rs1] | 0, b = x[rs2] | 0, iI = i >> 20, iS = ((i >> 25) << 5) | rd, iU = i & 0xfffff000;
  const iB = ((i >> 31) << 12) | (((i >>> 7) & 1) << 11) | (((i >>> 25) & 63) << 5) | (((i >>> 8) & 15) << 1);
  const iJ = ((i >> 31) << 20) | (((i >>> 12) & 255) << 12) | (((i >>> 20) & 1) << 11) | (((i >>> 21) & 1023) << 1);
  let w = null, next = (s.pc + 4) >>> 0;
  const trap = { trap: true };
  const jump = (t) => { if (t & 2) return false; next = t >>> 0; return true; };
  switch (op) {
    case 0x37: w = iU; break;
    case 0x17: w = s.pc + iU; break;
    case 0x6f: w = next; if (!jump(s.pc + iJ)) return trap; break;
    case 0x67: if (f3) return trap; w = next; if (!jump((a + iI) & ~1)) return trap; break;
    case 0x63: {
      let t;
      if (f3 === 0) t = a === b; else if (f3 === 1) t = a !== b; else if (f3 === 4) t = a < b; else if (f3 === 5) t = a >= b;
      else if (f3 === 6) t = (a >>> 0) < (b >>> 0); else if (f3 === 7) t = (a >>> 0) >= (b >>> 0); else return trap;
      if (t && !jump(s.pc + iB)) return trap;
      break;
    }
    case 0x03: {
      const at = (a + iI) >>> 0, v = () => mem.read(at & ~3) >>> (8 * (at & 3));
      if (f3 === 0) w = (v() << 24) >> 24; else if (f3 === 4) w = v() & 255;
      else if (f3 === 1 || f3 === 5) { if (at & 1) return trap; w = f3 === 1 ? (v() << 16) >> 16 : v() & 65535; }
      else if (f3 === 2) { if (at & 3) return trap; w = v() | 0; } else return trap;
      break;
    }
    case 0x23: {
      const at = (a + iS) >>> 0;
      if (f3 === 0) mem.write(at, 1, b); else if (f3 === 1) { if (at & 1) return trap; mem.write(at, 2, b); } else if (f3 === 2) { if (at & 3) return trap; mem.write(at, 4, b); } else return trap;
      break;
    }
    case 0x13: case 0x33: {
      const r = op === 0x33, y = r ? b : iI, sh = y & 31;
      if (r && f7 === 1) {
        const A = BigInt(a), B = BigInt(b), ua = BigInt(a >>> 0), ub = BigInt(b >>> 0);
        if (f3 === 0) w = Number(BigInt.asIntN(32, A * B)); else if (f3 === 1) w = Number(BigInt.asIntN(32, (A * B) >> 32n));
        else if (f3 === 2) w = Number(BigInt.asIntN(32, (A * ub) >> 32n)); else if (f3 === 3) w = Number(BigInt.asIntN(32, (ua * ub) >> 32n)); else return trap;
        break;
      }
      const alt = f7 === 0x20;
      if (r ? !(f7 === 0 || (alt && (f3 === 0 || f3 === 5))) : ((f3 === 1 && f7 !== 0) || (f3 === 5 && f7 !== 0 && !alt))) return trap;
      if (f3 === 0) w = r && alt ? a - b : a + y; else if (f3 === 1) w = a << sh; else if (f3 === 2) w = a < y ? 1 : 0; else if (f3 === 3) w = (a >>> 0) < (y >>> 0) ? 1 : 0;
      else if (f3 === 4) w = a ^ y; else if (f3 === 5) w = alt ? a >> sh : a >>> sh; else if (f3 === 6) w = a | y; else w = a & y;
      break;
    }
    case 0x0f: if (f3) return trap; break;
    default: return trap;
  }
  if (w !== null && rd) x[rd] = w | 0;
  s.pc = next;
  return { trap: false, rd: w !== null ? rd : 0 };
}
