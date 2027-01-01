// render.js: draws the chip with WebGL2, from the real layout: 125,000 pieces of wire, and from
// close up every via and all 104,236 transistors. Colours are laid over each other like inks on
// film, as on the check plots that chips used to be proofed on. A wire's ink gets stronger the
// more it switches. One colour is kept apart, for the path of the cause that was asked about.

import { CELL, JUMPER, U, supplyShapes } from './layout.js';

const TEX = 256, SHAPES = [...CELL, JUMPER], BASE = ['nwell', 'ndiff', 'pdiff', 'poly', 'contact', 'm1'];
const INK = {
  light: { metal: [[.05, .33, .88], [.93, .12, .42], [0, .56, .33], [.96, .58, 0]], base: [[.95, .90, .62], [.25, .70, .42], [.80, .62, .25], [.88, .25, .25], [.05, .05, .05], [.35, .55, .80]], film: [1, 1, 1], cause: [.79, .2, 0], via: [.1, .12, .12], gate: [.03, .07, .12], rest: .34, gain: .66, supply: .1 },
  dark: { metal: [[.25, .52, 1], [1, .28, .55], [.10, .72, .45], [1, .68, .12]], base: [[.20, .18, .08], [.14, .50, .28], [.52, .40, .14], [.75, .18, .20], [.9, .9, .9], [.20, .38, .62]], film: [.063, .078, .075], cause: [1, .47, .24], via: [.85, .9, .9], gate: [.8, .94, 1], rest: .2, gain: .8, supply: .09 },
};

const HEAD = `#version 300 es
precision highp float; precision highp int;
uniform vec4 uView; uniform float uPx, uDark;`;
// a thin wire is never drawn thinner than a pixel; it gets paler instead
const WIRES = [`${HEAD}
layout(location=0) in vec4 aBox; layout(location=1) in uint aNet; uniform sampler2D uLevel; uniform vec3 uInk[7]; uniform float uHalf, uMid, uRest, uGain, uFade; uniform int uPick; uniform vec3 uCause; out vec4 vInk;
void main() {
  uint n = aNet & 0xfffffu; int l = int(aNet >> 20); float lev = texelFetch(uLevel, ivec2(n & 255u, n >> 8u), 0).r, h = max(uHalf, .5 / uPx), thin = uHalf > 0. ? pow(min(1., uHalf * 2. * uPx), .62) : 1.;
  vec2 p = mix(aBox.xy + uMid - (uHalf > 0. ? h : 0.), aBox.zw + uMid + (uHalf > 0. ? h : 0.), vec2(gl_VertexID & 1, gl_VertexID >> 1)); gl_Position = vec4(p * uView.xy + uView.zw, 0, 1);
  bool pick = uPick > 1 && int(n) == uPick; vInk = pick ? vec4(uCause, 1) : vec4(uInk[l], (uRest + uGain * lev) * thin * uFade);
}`, `#version 300 es
precision highp float; uniform float uDark; in vec4 vInk; out vec4 o; void main() { o = uDark > .5 ? vec4(vInk.rgb * vInk.a, 1) : vec4(mix(vec3(1), vInk.rgb, vInk.a), 1); }`];
const CELLS = [`${HEAD}
layout(location=0) in uvec2 aAt; layout(location=1) in uvec4 aNets; uniform sampler2D uLevel; uniform vec4 uShape[${SHAPES.length}]; uniform ivec2 uWhat[${SHAPES.length}]; uniform vec3 uInk[6]; uniform float uFade, uRh, uRest; uniform int uPick; uniform vec3 uCause; out vec4 vInk;
const vec2 C[6] = vec2[6](vec2(0,0), vec2(1,0), vec2(0,1), vec2(0,1), vec2(1,0), vec2(1,1)); const float A[6] = float[6](.5, .55, .55, .55, .8, .32);
void main() {
  int i = gl_VertexID / 6; vec4 s = uShape[i]; ivec2 w = uWhat[i]; vec2 p = mix(s.xy, s.zw, C[gl_VertexID % 6]); if ((aNets.w & 1u) == 1u) p.y = uRh - p.y; p += vec2(aAt); if (i == ${SHAPES.length - 1} && (aNets.w & 2u) == 0u) p = vec2(-9);
  uint n = w.y == 0 ? aNets.x : w.y == 1 ? aNets.y : w.y == 2 ? aNets.z : 0u; float lev = w.y < 3 ? texelFetch(uLevel, ivec2(n & 255u, n >> 8u), 0).r : 0.; gl_Position = vec4(p * uView.xy + uView.zw, 0, 1);
  vInk = uPick > 1 && w.y < 3 && int(n) == uPick && w.x > 2 ? vec4(uCause, .9 * uFade) : vec4(uInk[w.x], A[w.x] * (w.y < 3 ? uRest * 2. + (1. - uRest * 2.) * lev : .5) * uFade);
}`, WIRES[1]];
const CAUSE = [`${HEAD}
layout(location=0) in vec4 aLine; layout(location=1) in vec3 aAlong; uniform vec2 uSize; uniform float uWide, uStep; out float vD; out float vOn; flat out float vS;
void main() { vec2 a = aLine.xy * uView.xy + uView.zw, b = aLine.zw * uView.xy + uView.zw, d = (b - a) * uSize, t = length(d) > 0. ? normalize(d) : vec2(1, 0), q = vec2(gl_VertexID & 1, gl_VertexID >> 1); vOn = uStep < 0. || abs(aAlong.z - uStep) < .5 ? 1. : 0.; float w = uWide * (vOn > .5 || uStep < 0. ? 1. : .6);
  vec2 p = mix(a * uSize - t * w, b * uSize + t * w, q.x) + vec2(-t.y, t.x) * (q.y * 2. - 1.) * w; gl_Position = vec4(p / uSize, 0, 1); vD = mix(aAlong.x, aAlong.y, q.x); vS = aAlong.z; }`, `#version 300 es
precision highp float; uniform vec4 uColor; uniform float uTo, uTail, uPulse; in float vD; in float vOn; out vec4 o; void main() { if (vD > uTo) discard; float head = uTail > 0. ? smoothstep(uTo - uTail, uTo, vD) : 0., pulse = uPulse >= 0. ? pow(max(0., cos((vD - uPulse) * .0042)), 24.) : 0.; float a = uColor.a * (vOn > .5 ? 1. : .3); o = vec4(mix(uColor.rgb, vec3(1), max(head, pulse) * .55), a); }`];

export class ChipView {
  constructor(canvas, L, net) {
    const gl = (this.gl = canvas.getContext('webgl2', { alpha: false, antialias: false, powerPreference: 'high-performance' })); if (!gl) throw new Error('WebGL 2 is not available');
    Object.assign(this, { canvas, L, net, cam: { x: L.W / 2, y: L.H / 2, s: 1 }, aim: null, inset: [0, 0, 0, 0], pick: 0, step: -1, fade: 1, fadeTo: 1, lines: 0, total: 0, drawn: 0, drawing: 0, calm: false, wave: null, dpr: 1 });
    this.level = new Float32Array(net.size); this.want = new Float32Array(net.size); this.bytes = new Uint8Array(TEX * Math.ceil(net.size / TEX)); this.rows = this.bytes.length / TEX;
    const make = ([v, f]) => { const p = gl.createProgram(); for (const [t, s] of [[gl.VERTEX_SHADER, v], [gl.FRAGMENT_SHADER, f]]) { const h = gl.createShader(t); gl.shaderSource(h, s); gl.compileShader(h); if (!gl.getShaderParameter(h, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(h)); gl.attachShader(p, h); } gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p)); const u = {}; for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) { const a = gl.getActiveUniform(p, i).name; u[a.replace('[0]', '')] = gl.getUniformLocation(p, a); } return { p, u }; };
    this.pw = make(WIRES); this.pc = make(CELLS); this.pt = make(CAUSE);
    this.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.tex); for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.NEAREST); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, TEX, this.rows, 0, gl.RED, gl.UNSIGNED_BYTE, this.bytes);
    // boxes: four 16-bit coordinates and a word with the net and the layer
    const boxes = (n, get) => { const b = new ArrayBuffer(n * 12), p = new Uint16Array(b), w = new Uint32Array(b); for (let i = 0; i < n; i++) { const [x0, y0, x1, y1, k] = get(i); p[i * 6] = x0; p[i * 6 + 1] = y0; p[i * 6 + 2] = x1; p[i * 6 + 3] = y1; w[i * 3 + 2] = k; } return this._vao(b, n, (s) => { gl.vertexAttribPointer(0, 4, gl.UNSIGNED_SHORT, false, 12, 0); gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, 12, 8); void s; }); };
    const { seg, via } = L; this.wires = boxes(seg.n, (i) => [seg.x0[i], seg.y0[i], seg.x1[i], seg.y1[i], (seg.net[i] | seg.layer[i] << 20) >>> 0]); this.vias = boxes(via.n, (i) => [via.x[i], via.y[i], via.x[i], via.y[i], (via.net[i] | 4 << 20) >>> 0]);
    this.gates = boxes(L.cells.length, (i) => { const n = L.cells[i], x = L.cellX(n), y = L.cellY(n); return [x, y + 1, x + L.CW, y + L.RH - 1, (n | 6 << 20) >>> 0]; });
    const sup = []; supplyShapes(L, (l, x0, y0, x1, y1, n) => { const k = { m1: 5, m2: 0, m3: 1, m4: 2, m5: 3 }[l]; if (k !== undefined) sup.push([x0 / U, y0 / U, x1 / U, y1 / U, typeof n === 'number' ? n : 0, k]); });
    { const b = new ArrayBuffer(sup.length * 20), f = new Float32Array(b), w = new Uint32Array(b); sup.forEach((r, i) => { f.set(r.slice(0, 4), i * 5); w[i * 5 + 4] = (r[4] | r[5] << 20) >>> 0; }); this.supply = this._vao(b, sup.length, () => { gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 20, 0); gl.vertexAttribIPointer(1, 1, gl.UNSIGNED_INT, 20, 16); }); }
    // cells in the order of their rows, so that the ones in view are quick to collect
    this.grid = new Int32Array(L.ROWS * L.SITES); for (const n of L.cells) this.grid[L.row[n] * L.SITES + L.site[n]] = n; this.cellData = new Uint32Array(6 * 30000); this.cells = this._vao(this.cellData.byteLength, 0, () => { gl.vertexAttribIPointer(0, 2, gl.UNSIGNED_INT, 24, 0); gl.vertexAttribIPointer(1, 4, gl.UNSIGNED_INT, 24, 8); }, gl.DYNAMIC_DRAW);
    gl.useProgram(this.pc.p); gl.uniform4fv(this.pc.u.uShape, SHAPES.flatMap((r) => r.slice(1, 5).map((v) => v / U))); gl.uniform2iv(this.pc.u.uWhat, SHAPES.flatMap((r) => [BASE.indexOf(r[0]), { A: 0, B: 1, Y: 2 }[r[5]] ?? 3])); gl.uniform1f(this.pc.u.uRh, L.RH);
    this.thread = this._vao(0, 0, () => { gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 28, 0); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 16); }, gl.DYNAMIC_DRAW); this.theme(false); this.resize();
  }
  _vao(data, n, attrs, use) { const { gl } = this, vao = gl.createVertexArray(), buf = gl.createBuffer(); gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data, use || gl.STATIC_DRAW); for (const i of [0, 1]) { gl.enableVertexAttribArray(i); gl.vertexAttribDivisor(i, 1); } attrs(); gl.bindVertexArray(null); return { vao, buf, n }; }
  theme(dark) { this.dark = dark; this.ink = INK[dark ? 'dark' : 'light']; }

  // ---- camera: the point of the chip in the middle of the free area, and pixels per track ----------
  resize() { const r = this.canvas.getBoundingClientRect(), d = Math.min(2, window.devicePixelRatio || 1); this.w = Math.max(1, r.width); this.h = Math.max(1, r.height); this.dpr = d; const W = Math.round(this.w * d), H = Math.round(this.h * d); if (this.canvas.width !== W || this.canvas.height !== H) { this.canvas.width = W; this.canvas.height = H; } }
  free() { const [t, r, b, l] = this.inset; return { w: Math.max(40, this.w - l - r), h: Math.max(40, this.h - t - b), cx: l + Math.max(40, this.w - l - r) / 2, cy: t + Math.max(40, this.h - t - b) / 2 }; }
  fitted() { const f = this.free(); return { x: this.L.W / 2, y: this.L.H / 2, s: Math.min(f.w / this.L.W, f.h / this.L.H) }; }
  fit(now) { if (now || this.calm) { this.cam = this.fitted(); this.aim = null; } else this.aim = this.fitted(); this.home = true; }
  toChip(px, py) { const f = this.free(), c = this.cam; return [c.x + (px - f.cx) / c.s, c.y + (py - f.cy) / c.s]; }
  toPage(x, y) { const f = this.free(), c = this.cam; return [(x - c.x) * c.s + f.cx, (y - c.y) * c.s + f.cy]; }
  zoomAt(px, py, k) { const c = this.cam, [x, y] = this.toChip(px, py), s = Math.min(60, Math.max(this.fitted().s * .8, c.s * k)), f = this.free(); this.cam = { s, x: x - (px - f.cx) / s, y: y - (py - f.cy) / s }; this.aim = null; this.home = false; this._keep(); }
  pan(dx, dy) { this.cam.x -= dx / this.cam.s; this.cam.y -= dy / this.cam.s; this.aim = null; this.home = false; this._keep(); }
  look(x0, y0, x1, y1) { const f = this.free(), s = Math.min(30, f.w / (x1 - x0), f.h / (y1 - y0)), t = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, s }; if (this.calm) this.cam = t; else this.aim = t; this.home = false; }
  _keep() { const c = this.cam; c.x = Math.min(this.L.W, Math.max(0, c.x)); c.y = Math.min(this.L.H, Math.max(0, c.y)); }

  // ---- what is under a point -------------------------------------------------------------------------
  at(px, py) {
    const { L, net, cam } = this, [x, y] = this.toChip(px, py), near = Math.max(.5, 4 / cam.s);
    for (let i = 0; i < L.io.length; i++) { const [sx, sy] = L.slots[L.padSlot[i]]; if (Math.abs(sx - x) < 11 && Math.abs(sy - y) < 11) return { net: L.io[i].net, pad: L.io[i] }; }
    if (cam.s > 3) { if (!this.bins) { this.bins = new Map(); for (let i = 0; i < L.seg.n; i++) for (let a = L.seg.x0[i] >> 4; a <= L.seg.x1[i] >> 4; a++) for (let b = L.seg.y0[i] >> 4; b <= L.seg.y1[i] >> 4; b++) { const k = a * 4096 + b; if (!this.bins.has(k)) this.bins.set(k, []); this.bins.get(k).push(i); } } let best = -1, score = near; for (const i of this.bins.get((x >> 4) * 4096 + (y >> 4)) || []) { const { x0, y0, x1, y1, layer } = L.seg, dx = Math.max(x0[i] + .5 - x, 0, x - x1[i] - .5), dy = Math.max(y0[i] + .5 - y, 0, y - y1[i] - .5), d = Math.max(dx, dy) - layer[i] * .01; if (d < Math.min(.3, score)) { score = d; best = i; } } if (best >= 0) return { net: L.seg.net[best], wire: L.seg.layer[best] + 2 }; }
    const r = Math.floor((y - L.MARGIN) / L.RH), c = Math.floor((x - L.MARGIN) / L.CW); if (r < 0 || c < 0 || r >= L.ROWS || c >= L.SITES) return null; const n = this.grid[r * L.SITES + c]; return n ? { net: n, gate: true, a: net.A[n], b: net.B[n] } : null;
  }

  // ---- what it shows -----------------------------------------------------------------------------------
  show(levels, soft = true) { this.wave = null; for (let i = 0; i < levels.length; i++) this.want[i] = levels[i] / 255; if (!soft) this.level.set(this.want); }
  play(wave, seconds) { this.wave = { ...wave, i: 0, t: 0, rate: wave.end / seconds }; this.want.fill(0); for (let n = 2; n < this.level.length; n++) this.level[n] = wave.start[n] ? .04 : 0; }
  // the path of the cause: lines in the order in which it happened
  causes(legs, seconds = 5) {
    const { gl } = this, data = []; let d = 0; for (const l of legs) { const p = l.pts; for (let i = 3; i < p.length; i += 3) { const k = Math.abs(p[i] - p[i - 3]) + Math.abs(p[i + 1] - p[i - 2]); data.push(p[i - 3] + .5, p[i - 2] + .5, p[i] + .5, p[i + 1] + .5, d, d + k, l.step); d += k; } }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.thread.buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.DYNAMIC_DRAW); this.thread.n = data.length / 7; this.total = d; this.drawn = this.calm ? d : 0; this.drawing = d / seconds; this.fadeTo = d ? .42 : 1; this.step = -1;
  }

  draw(dt) {
    const { gl, cam, ink, L, level, want, bytes } = this; if (gl.isContextLost()) return; this.resize();
    if (this.aim) { const k = 1 - Math.exp(-dt * 7), a = this.aim, f = Math.pow(a.s / cam.s, k); cam.s *= f; cam.x += (a.x - cam.x) * k; cam.y += (a.y - cam.y) * k; if (Math.abs(Math.log(a.s / cam.s)) < .002 && Math.hypot(a.x - cam.x, a.y - cam.y) * cam.s < .3) { this.cam = { ...a }; this.aim = null; } } else if (this.home) this.cam = this.fitted();
    const c = this.cam; this.fade += (this.fadeTo - this.fade) * Math.min(1, dt * 5);
    const w = this.wave; if (w) { w.t += dt * w.rate; const k = Math.exp(-dt * w.rate / 130); for (let n = 2; n < level.length; n++) level[n] = level[n] > .16 ? .16 + (level[n] - .16) * k : level[n]; while (w.i < w.nets.length && w.time[w.i] <= w.t) { level[w.nets[w.i] >> 1] = 1; w.i++; } if (w.t > w.end + 200 && !w.done) { w.done = true; w.finished?.(); } } else { const k = Math.min(1, dt * 9); for (let n = 2; n < level.length; n++) level[n] += (want[n] - level[n]) * k; }
    for (let n = 2; n < level.length; n++) bytes[n] = level[n] * 255; gl.bindTexture(gl.TEXTURE_2D, this.tex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, TEX, this.rows, gl.RED, gl.UNSIGNED_BYTE, bytes);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height); gl.clearColor(...ink.film, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.BLEND); if (this.dark) gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR); else gl.blendFunc(gl.DST_COLOR, gl.ZERO);
    const f = this.free(), sx = 2 * c.s / this.w, sy = -2 * c.s / this.h, ox = -1 + 2 * f.cx / this.w - c.x * sx, oy = 1 - 2 * f.cy / this.h - c.y * sy, px = c.s * this.dpr; const use = (q) => { gl.useProgram(q.p); gl.uniform4f(q.u.uView, sx, sy, ox, oy); gl.uniform1f(q.u.uPx, px); gl.uniform1f(q.u.uDark, this.dark ? 1 : 0); gl.uniform1i(q.u.uPick, this.pick); gl.uniform3fv(q.u.uCause, ink.cause); return q.u; };
    // transistors, from close up
    const near = Math.min(1, Math.max(0, (c.s - 2.4) / 1.6)); if (near > 0) { const [x0, y0] = this.toChip(0, 0), [x1, y1] = this.toChip(this.w, this.h), r0 = Math.max(0, Math.floor((y0 - L.MARGIN) / L.RH)), r1 = Math.min(L.ROWS - 1, Math.floor((y1 - L.MARGIN) / L.RH)), s0 = Math.max(0, Math.floor((x0 - L.MARGIN) / L.CW)), s1 = Math.min(L.SITES - 1, Math.floor((x1 - L.MARGIN) / L.CW)), D = this.cellData; let k = 0;
      for (let r = r0; r <= r1; r++) for (let s = s0; s <= s1; s++) { const n = this.grid[r * L.SITES + s]; if (!n) continue; const a = this.net.A[n], b = this.net.B[n]; D[k] = L.MARGIN + s * L.CW; D[k + 1] = L.MARGIN + r * L.RH; D[k + 2] = a; D[k + 3] = b; D[k + 4] = n; D[k + 5] = (r & 1) | (a === b ? 2 : 0); k += 6; }
      if (k) { const u = use(this.pc); gl.uniform3fv(u.uInk, ink.base.flat()); gl.uniform1f(u.uFade, near * (.35 + .65 * this.fade)); gl.uniform1f(u.uRest, ink.rest); gl.bindVertexArray(this.cells.vao); gl.bindBuffer(gl.ARRAY_BUFFER, this.cells.buf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, D, 0, k); gl.drawArraysInstanced(gl.TRIANGLES, 0, SHAPES.length * 6, k / 6); } }
    { const u = use(this.pw); gl.uniform3fv(u.uInk, [...ink.metal.flat(), ...ink.via, ...ink.base[5], ...ink.gate]); gl.uniform1f(u.uHalf, 0); gl.uniform1f(u.uMid, 0); gl.uniform1f(u.uRest, ink.supply); gl.uniform1f(u.uGain, .5); gl.uniform1f(u.uFade, .6 + .4 * this.fade); gl.bindVertexArray(this.supply.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.supply.n);
      // from far away a gate is a small box that lights up when it switches
      if (near < 1) { gl.uniform1f(u.uRest, .05); gl.uniform1f(u.uGain, .8); gl.uniform1f(u.uFade, this.fade * (1 - near)); gl.bindVertexArray(this.gates.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.gates.n); }
      gl.uniform1f(u.uHalf, .25); gl.uniform1f(u.uMid, .5); gl.uniform1f(u.uRest, ink.rest); gl.uniform1f(u.uGain, ink.gain); gl.uniform1f(u.uFade, this.fade); gl.bindVertexArray(this.wires.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.wires.n); if (c.s > 4) { gl.uniform1f(u.uHalf, .15); gl.uniform1f(u.uRest, .35); gl.uniform1f(u.uFade, this.fade * Math.min(1, (c.s - 4) / 3)); gl.bindVertexArray(this.vias.vao); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.vias.n); } }
    if (this.thread.n) { if (this.drawn < this.total) this.drawn = Math.min(this.total, this.drawn + dt * this.drawing); else if (!this.calm) this.pulse = ((this.pulse || 0) + dt * 420) % 1e7;
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); const u = use(this.pt), q = (wide, color, tail) => { gl.uniform1f(u.uWide, wide * this.dpr); gl.uniform4f(u.uColor, ...color); gl.uniform1f(u.uTail, tail); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.thread.n); }; gl.uniform2f(u.uSize, this.canvas.width, this.canvas.height); gl.uniform1f(u.uStep, this.step); gl.uniform1f(u.uTo, this.drawn + .01); gl.uniform1f(u.uPulse, this.drawn < this.total || this.calm ? -1 : this.pulse || 0); gl.bindVertexArray(this.thread.vao);
      const k = Math.min(2.2, Math.max(1, c.s / 5)); q(4.2 * k, [...ink.film, .8], 0); q(1.9 * k, [...ink.cause, 1], this.drawn < this.total ? this.total * .05 : 0); }
    gl.bindVertexArray(null);
  }
}
