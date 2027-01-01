// palette.js: the 256 colours of the screen. The high four bits pick a hue, the low four how
// light it is, from 0 (black) to 15 (almost white), in even perceptual steps (OKLCH).
export const HUES = ['grey', 'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'teal', 'cyan', 'sky blue', 'blue', 'indigo', 'violet', 'magenta', 'pink', 'brown'];
const H = [0, 27, 48, 72, 98, 122, 146, 172, 200, 232, 262, 283, 302, 328, 2, 55], C = [0, .2, .17, .16, .165, .19, .19, .13, .13, .14, .19, .2, .2, .22, .17, .07];
export const PALETTE = Array.from({ length: 256 }, (_, i) => {
  const s = i & 15, h = i >> 4, L = s === 0 ? 0 : 0.14 + 0.84 * (s / 15) ** 0.9, c = s === 0 ? 0 : C[h] * Math.sin(Math.PI * Math.min(1, Math.max(0.08, (L - 0.02) * 0.94))) ** 0.75, a = H[h] * Math.PI / 180;
  const A = c * Math.cos(a), B = c * Math.sin(a), l = (L + .3963377774 * A + .2158037573 * B) ** 3, m = (L - .1055613458 * A - .0638541728 * B) ** 3, q = (L - .0894841775 * A - 1.291485548 * B) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + .2309699292 * q, -1.2684380046 * l + 2.6097574011 * m - .3413193965 * q, -.0041960863 * l - .7034186147 * m + 1.707614701 * q].map((v) => Math.round(255 * Math.min(1, Math.max(0, v <= .0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - .055))));
});
// what a person would call the colour
export function colorName(i) { const s = i & 15, h = i >> 4; if (s === 0) return 'black'; if (h === 0) return s < 4 ? 'almost black' : s < 7 ? 'dark grey' : s < 11 ? 'grey' : s < 15 ? 'light grey' : 'white'; return (s < 6 ? 'dark ' : s > 12 ? 'pale ' : '') + HUES[h]; }
