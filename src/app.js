// app.js: the page. It shows the screen, the timeline, the answers and the chip, and passes on
// what the visitor does to the computer itself, which runs in worker.js.

import { buildCPU } from './cpu.js';
import { decodeLayout } from './layout.js';
import { PALETTE, colorName } from './palette.js';
import { ChipView } from './render.js';

const PROGRAMS = { snake: 'Snake', bricks: 'Bricks', maze: 'Maze', mandelbrot: 'Mandelbrot', life: 'Life' }, W = 128, H = 96;
const HINTS = {
  snake: 'Steer the snake with the arrow keys, then ask about it. The reason may be a key you pressed.', bricks: 'Move the paddle with the left and right arrow keys, then ask about it. The reason may be a key you pressed.', maze: 'Walk through the maze with the arrow keys, then ask about a wall. The reason may be a key you pressed.',
  mandelbrot: 'This picture comes from a short piece of arithmetic, repeated for every dot. Ask about a dot to see how it got its colour.', life: 'Cells live or die by how many neighbours they have. Press an arrow key to drop in new ones, then ask about one of them.',
};
const KEYBITS = { ArrowLeft: 1, ArrowRight: 2, ArrowUp: 4, ArrowDown: 8 };
const S = { program: 'snake', playing: true, ready: false, busy: false, f: 0, first: 0, end: 0, marks: [], held: 0, tapped: 0, vars: [], values: [], screen: new Uint8Array(W * H), answer: null, back: [], step: -1, thread: null, asked: 0, slow: false, seeking: false, wanted: -1 };
const $ = (id) => document.getElementById(id), calm = matchMedia('(prefers-reduced-motion: reduce)'), night = matchMedia('(prefers-color-scheme: dark)'), wide = matchMedia('(min-width: 1100px)'), touch = matchMedia('(pointer: coarse)');
const put = (tag, set, ...kids) => { const e = document.createElement(tag); for (const [k, v] of Object.entries(set || {})) if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k.includes('-') || !(k in e)) e.setAttribute(k, v); else e[k] = v; e.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false)); return e; };
const num = (n) => n.toLocaleString('en-US'), ago = (s) => (s < 0.05 ? 'just now' : s < 60 ? `${s.toFixed(1)} s ago` : `${Math.floor(s / 60)} min ${Math.floor(s % 60)} s ago`), clip = (s, n) => (s.length > n ? s.slice(0, n - 1) + '\u2026' : s);

// ---- the computer, in a background thread; in this one if the browser does not allow that -------
function connect(receive) {
  const queue = []; let send = (m) => queue.push(m); const open = (f) => { send = f; queue.splice(0).forEach(f); };
  const here = async () => { const { startWorker } = await import('./worker.js'), inner = { postMessage: (m) => setTimeout(receive, 0, m) }; try { startWorker(inner); } catch (e) { S.failed = `The computer could not start (${e.message}).`; note(); return; } open((m) => setTimeout(() => inner.onmessage({ data: m }))); };
  try { const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }); let alive = false; w.onmessage = ({ data }) => { if (!alive) { alive = true; open((m) => w.postMessage(m)); } receive(data); }; w.onerror = () => { if (!alive) { w.terminate(); here(); } }; } catch { here(); }
  return (m) => send(m);
}
const send = connect((m) => on[m.type]?.(m));

// ---- the screen ------------------------------------------------------------------------------------
const LUT = Uint32Array.from(PALETTE, ([r, g, b]) => (255 << 24 | b << 16 | g << 8 | r) >>> 0), small = document.createElement('canvas'); small.width = W; small.height = H;
// Every pixel is drawn k times larger, and the browser then shrinks the result to fit. That way
// they all come out the same size, whatever the width of the page.
function paint(canvas, screen) {
  const c = small.getContext('2d', { willReadFrequently: true }), d = c.createImageData(W, H), p = new Uint32Array(d.data.buffer); for (let i = 0; i < p.length; i++) p[i] = LUT[screen[i]]; c.putImageData(d, 0, 0);
  const k = Math.max(1, Math.ceil((canvas.clientWidth || 172) * (devicePixelRatio || 1) / W - .01)); if (canvas.width !== W * k) { canvas.width = W * k; canvas.height = H * k; } const g = canvas.getContext('2d'); g.imageSmoothingEnabled = false; g.drawImage(small, 0, 0, W * k, H * k);
}
const changed = new Int32Array(W * H);            // the frame in which each pixel last changed
function show(screen) { S.screen = screen; paint($('screen'), screen); }
function sizeScreen() { paint($('screen'), S.screen); spot(); }
function over(e, x, y) { const s = $('screen'), k = s.clientWidth / W; e.style.left = `${s.offsetLeft + x * k}px`; e.style.top = `${s.offsetTop + y * k}px`; e.style.width = e.style.height = `${k}px`; }
function spot() { const q = S.answer; $('mark').hidden = !q || q.x === undefined; if (q && q.x !== undefined) over($('mark'), q.x, q.y); }
const pixelAt = (e) => { const r = $('screen').getBoundingClientRect(), x = Math.floor((e.clientX - r.left) / r.width * W), y = Math.floor((e.clientY - r.top) / r.height * H); return x >= 0 && y >= 0 && x < W && y < H ? [x, y] : null; };

// ---- time ------------------------------------------------------------------------------------------
function play() {
  if (!S.ready) return; const back = S.f < S.end; S.playing = true; $('play').setAttribute('aria-label', 'Pause'); $('playicon').setAttribute('d', 'M5 3h4v14H5zM11 3h4v14h-4z');
  if (back) { S.busy = true; S.marks = S.marks.filter((m) => m.f < S.f); S.end = S.f; for (let i = 0; i < changed.length; i++) if (changed[i] > S.f) changed[i] = S.f; send({ type: 'rewind', f: S.f }); }
  clear(); steer();
}
// Inside another page, such as the one that shows an artifact, keys only arrive after a click.
function steer() { $('focus').hidden = document.hasFocus() || touch.matches || !S.playing || !/\bkeys\b/.test(source() || ''); }
function pause() { if (!S.playing) return; S.playing = false; steer(); S.f = S.end; $('play').setAttribute('aria-label', 'Play'); $('playicon').setAttribute('d', 'M6 3l11 7-11 7z'); }
function seek(f) { pause(); S.f = Math.max(S.first, Math.min(S.end, f)); S.wanted = S.f; if (!S.seeking) { S.seeking = true; send({ type: 'seek', f: S.f }); } timeline(); }
const late = () => S.end - S.f < 4;              // as good as now
function timeline() {
  const c = $('marks'), d = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight, ink = getComputedStyle(document.body).color, soft = getComputedStyle($('when')).color, cause = getComputedStyle($('mark')).outlineColor; if (!w) return; if (c.width !== Math.round(w * d)) { c.width = Math.round(w * d); c.height = Math.round(h * d); }
  const g = c.getContext('2d'), span = Math.max(600, S.end - S.first), at = (f) => 8 + (f - S.first) / span * (w - 16), y = 25; g.setTransform(d, 0, 0, d, 0, 0); g.clearRect(0, 0, w, h); g.fillStyle = soft; g.globalAlpha = .35; g.fillRect(8, y - 1, w - 16, 2); g.globalAlpha = 1; g.fillRect(8, y - 1, at(S.end) - 8, 2);
  // the keys: a bar as long as it was held, and an arrow where there is room for one
  let free = -99; S.marks.forEach((m) => { for (const bit of [1, 2, 4, 8]) if (m.keys & bit) { const a = at(m.f), b = at(m.to ?? S.end), on = S.answer?.said.end.bit === bit && S.answer.said.end.down >= m.f - 1 && S.answer.said.end.down < (m.to ?? S.end); g.fillStyle = on ? cause : ink; g.fillRect(a, y - 4, Math.max(2, b - a), 8); if (a > free + 13 || on) { free = a; const x = Math.min(w - 8, Math.max(8, a + 1)); g.save(); g.translate(x, 9); g.rotate({ 1: -Math.PI / 2, 2: Math.PI / 2, 4: 0, 8: Math.PI }[bit]); g.beginPath(); g.moveTo(0, -5); g.lineTo(5, 4); g.lineTo(-5, 4); g.fill(); g.restore(); } } });
  if (S.answer) { g.fillStyle = cause; for (const s of S.answer.said.steps) { g.beginPath(); g.arc(at(S.answer.said.at - s.ago * 60), y, 3.5, 0, 7); g.fill(); } }
  const x = at(S.f); g.fillStyle = ink; g.fillRect(x - 1, 4, 2, 32); g.beginPath(); g.arc(x, y, 6, 0, 7); g.fill();
  if ($('go')) $('go').textContent = late() ? 'Keep playing' : 'Play on from here'; const r = $('scrub'); r.min = S.first; r.max = S.first + span; r.value = S.f; $('when').textContent = late() ? 'now' : `\u2212${((S.end - S.f) / 60).toFixed(1)} s`; r.setAttribute('aria-valuetext', $('when').textContent);
}

// ---- asking -----------------------------------------------------------------------------------------
function ask(m, place = {}) {
  if (!S.ready) return; const f = S.playing ? S.end : S.f; pause(); S.f = f; S.thread = null; stopSlow(); view?.causes([]); S.pending = { ...place }; $('why').replaceChildren(put('h2', {}, 'Looking back through ' + num(S.cycles || 0) + ' ticks of the chip\u2026')); $('steps').hidden = true; S.step = -1;
  if (place.x !== undefined) { $('mark').hidden = false; over($('mark'), place.x, place.y); } send({ type: 'ask', f, ...m }); timeline();
}
const askPixel = (x, y) => { S.back = []; ask({ kind: 'pixel', x, y }, { x, y }); }, askVariable = (name) => { S.back = []; ask({ kind: 'variable', name }); };
// something on the screen that moved lately, and is not the background
function pickPixel() { const n = new Uint32Array(256); for (const c of S.screen) n[c]++; const ground = n.indexOf(Math.max(...n)), list = []; for (let i = 0; i < changed.length; i++) if (S.screen[i] !== ground) list.push(i); if (!list.length) return [64, 48]; list.sort((a, b) => changed[b] - changed[a]); const i = list[Math.floor(Math.random() * Math.min(list.length, 12))]; return [i % W, Math.floor(i / W)]; }
function clear() { S.answer = null; S.back = []; S.step = -1; S.thread = null; stopSlow(); if (view) { view.causes([]); view.step = -1; } $('mark').hidden = true; $('steps').hidden = true; line(0); start(); timeline(); note(); }

function start() {
  $('why').replaceChildren(put('h2', {}, 'Curious about something you see?'), put('p', { class: 'because' }, `${touch.matches ? 'Tap' : 'Click'} any dot on the screen`), put('p', { class: 'plain' }, HINTS[S.program]),
    put('div', { class: 'row' }, put('button', { type: 'button', class: 'main', id: 'pick', onclick: () => askPixel(...pickPixel()) }, 'Pick one for me')), put('details', { id: 'peek', open: !!S.peek, hidden: !S.vars.length, ontoggle: (e) => { S.peek = e.target.open; } }, put('summary', {}, 'Look inside the program'), put('p', { class: 'quiet' }, 'These are the numbers it is keeping track of right now. Pick one to ask why it has that value.'),
    put('div', { class: 'vals', id: 'vars' }, S.vars.map((v, i) => put('button', { type: 'button', onclick: () => askVariable(v.name) }, `${v.name} = `, put('span', {}, String(S.values[i] ?? '')))))), links());
}
const links = () => put('div', { class: 'links' }, put('button', { type: 'button', onclick: openCode }, 'Read or change the program'), put('button', { type: 'button', onclick: () => $('proof').showModal() }, 'How it was checked'));
function values(list) { S.values = list; const box = $('vars'); if (box) list.forEach((v, i) => { const e = box.children[i]?.lastChild, t = String(v).replace('-', '\u2212'); if (e && e.textContent !== t) e.textContent = t; }); }

// what comes out of an experiment: another colour or number, or the same
const light = (c) => PALETTE[c].reduce((t, v, i) => t + v * [.3, .6, .1][i], 0);
function outcome(q, w) {
  const { said } = q, name = said.subject === 'pixel' ? 'The pixel' : q.name; if (w.same) return `${name} comes out the same`; if (said.subject !== 'pixel') return `${name} comes out ${String(said.size === 4 ? w.is | 0 : w.is).replace('-', '\u2212')}`;
  const a = w.was & 255, b = w.is & 255, n = colorName(b); return `${name} comes out ${n !== colorName(a) ? n : light(b) < light(a) ? `a darker shade of ${n}` : `a lighter shade of ${n}`}`;
}
// the screen as it would have been, beside the result
function test(q, w, text) {
  const c = put('canvas', { role: 'img', 'aria-label': 'The screen as it would have been' }), px = q.said.subject === 'pixel', others = w.pixels - (px ? 1 : 0); paint(c, w.screen);
  return put('div', { class: 'test' }, put('figure', {}, c, q.x === undefined ? null : put('span', { class: 'spot', style: `left:${q.x / W * 100}%;top:${q.y / H * 100}%;width:${100 / W}%;height:${100 / H}%` })), put('p', { class: 'said' }, text, put('strong', {}, outcome(q, w)), others > 0 ? `, and ${num(others)} ${px ? 'others' : 'pixels'} change.` : '.'));
}
const press = (p) => `the ${p.key} you pressed ${ago(p.ago)}`;
// the tests that take longer: if no key press was named, did the keys make no difference?
const testable = ({ said }) => !said.without && !said.undecided && said.subject !== 'value', untested = (q) => q.said.opposite === undefined && testable(q) && S.marks.length > 0;
function opposite(q) {
  const w = q.said.opposite, key = q.said.end.key; if (untested(q)) return put('p', { class: 'said' }, `Checking: replaying the past without ${key ? 'that key press' : 'your key presses'}\u2026`);
  if (!w) return key && w === null && testable(q) ? put('p', { class: 'said' }, 'Not checked: that key press is too long ago to replay everything since then.') : null;
  if (w.named) return w.same ? put('p', { class: 'said' }, 'Replayed without that key press, ', put('strong', {}, 'it comes out the same'), '. Something else would have led here too.') : test(q, w, 'Checked by replaying the past without that key press. '); const last = w.whole || w.press ? '' : ` of the last ${w.since.toFixed(1)} s`;
  if (w.same) return put('p', { class: 'said' }, `Checked by replaying the past without ${w.count === 1 ? 'your key press' : `any of your ${w.count} key presses`}${last}. `, put('strong', {}, outcome(q, w)), '.');
  return test(q, w, w.press ? ['It does depend on you, though. Replayed without ', press(w.press), ': '] : `It does depend on you, though. Replayed without all ${w.count} of your key presses${last}: `);
}
const swatch = (c) => put('span', { class: 'swatch', style: `background:rgb(${PALETTE[c]})` });
function answer(q) {
  const { said } = q, { end, steps, without: w } = said, it = said.subject === 'pixel' ? 'this pixel' : q.name, oldest = steps[steps.length - 1], quote = oldest?.note ? ` \u201c${oldest.note}\u201d` : '', big = put('p', { class: 'because' }), more = [];
  const title = put('h2', {}, said.subject === 'pixel' ? [swatch(q.color), `Why is this pixel ${colorName(q.color)}?`] : ['Why ', said.subject === 'value' ? 'was ' : 'is ', put('code', {}, clip(q.name, 40)), ` ${String(q.val).replace('-', '\u2212')}?`]);
  if (end.kind === 'keys' && end.key) big.append('Because you pressed the ', put('b', {}, end.key), ` ${ago(end.ago)}`); else big.append({ keys: 'Because no key was pressed', ticks: 'Because time went by', choice: `Because the program decided it${quote ? ':' + quote : ''}`, start: steps.length ? `Because the program set it up like this${quote ? ':' + quote : ''}` : 'Because nothing has ever changed it', before: 'Because of something before this recording starts', deep: `The trail goes on beyond the ${num(said.tries)} steps I followed` }[end.kind]);
  if (w && !w.same) more.push(test(q, w, 'Checked by replaying the past without that key press. '));
  if (said.cleared) more.push(put('p', { class: 'said' }, `The trail first led to ${said.cleared.map(press).join(', then to ')}. Replayed without ${said.cleared.length > 1 ? 'them' : 'it'}, `, put('strong', {}, `${it} comes out the same`), ', so that was not the reason.'));
  if (said.together) more.push(put('p', { class: 'said' }, 'Replayed without that key press, ', put('strong', {}, `${it} comes out the same`), `: another of your key presses would have led here too. Without all ${said.together > 1 ? said.together : ''} of them, it changes.`));
  if (said.undecided) more.push(put('p', { class: 'said' }, 'Replayed without that key press, ', put('strong', {}, `${it} comes out the same`), '. Something else would have led here too.'));
  $('why').replaceChildren(title, big, ...more, put('div', { id: 'opposite' }, opposite(q)), put('div', { class: 'row' }, S.back.length ? put('button', { type: 'button', onclick: () => { const p = S.back.pop(); S.answer = null; take(p, true); } }, 'Back') : null, put('button', { type: 'button', class: 'main', id: 'go', onclick: play }, 'Keep playing')));

  // the trail, latest step first
  const chip = (r, index) => put('button', { type: 'button', class: r.main ? 'main' : '', title: `Why was ${r.text} ${r.val}?`, onclick: () => { S.back.push(q); ask({ kind: 'read', id: q.id, index, read: r.i }, q.x === undefined ? {} : { x: q.x, y: q.y }); } }, r.color >= 0 ? swatch(r.color) : null, `${clip(r.text, 34)} = ${r.val}`);
  $('steps').replaceChildren(put('h3', {}, steps.length ? 'How it came about, latest step first' : ''), steps.length ? put('p', { class: 'quiet' }, 'Each step is one line of the program. Pick a step to go back to that moment, or a value to ask about it.') : '', put('ol', {}, steps.map((s, i) => put('li', {}, put('button', { type: 'button', class: 'step', onclick: () => visit(i) }, put('span', { class: 't' }, ago(s.ago)), put('span', { class: 'say' }, s.say + (s.times > 1 ? `, ${s.times} times` : '')), s.note ? `: ${s.note}` : '', put('span', { class: 'src code' }, put('span', { class: 'no' }, `Line ${s.line}`), clip(s.code, 110)), s.test ? put('span', { class: 'src' }, 'because ', put('code', {}, clip(s.test.code, 80)), ` was ${s.test.truth}`) : null), put('div', { class: 'vals' }, s.reads.slice(0, 7).map((r) => chip(r, s.index)), (s.test?.reads || []).slice(0, 6).map((r) => chip(r, s.test.index))))), end.key ? put('li', { class: 'key' }, put('div', { class: 'step' }, put('span', { class: 't' }, ago(end.ago)), put('span', { class: 'say' }, `You pressed the ${end.key}`), put('span', { class: 'src' }, end.held < .1 ? 'just a tap' : `and held it for ${end.held.toFixed(1)} s`))) : null));
  $('steps').append(links()); $('side').scrollTop = 0; $('steps').hidden = false;
}
// an answer has arrived, or is being shown again
function take(q, again) { S.answer = q; S.step = -1; if (view) view.step = -1; if (again) { S.f = q.f; seek(q.f); } answer(q); spot(); timeline(); line(0); S.thread = null; note(); send({ type: 'thread', id: q.id }); if (untested(q)) send({ type: 'control', id: q.id }); }

// ---- one step: the moment, the instruction and the wires it changed -----------------------------------
function visit(i) {
  const q = S.answer; stopSlow(); [...$('steps').querySelectorAll('li')].forEach((e, j) => e.classList.toggle('on', j === i && S.step !== i)); if (S.step === i) { S.step = -1; if (view) view.step = -1; line(0); seek(q.f); note(); return; }
  S.step = i; if (view) view.step = i; line(q.said.steps[i].line); send({ type: 'visit', c: q.said.steps[i].c, id: q.id });
}
function slow() { if (S.slow) { stopSlow(); note(); return; } if (!S.ready) return; const f = S.playing ? S.end : S.f; pause(); S.f = f; S.slow = true; $('slow').classList.add('on'); send({ type: 'wave', f, c: S.answer?.said.steps.length ? S.answer.said.steps[Math.max(0, S.step)].c : 0, id: 0 }); timeline(); }
function stopSlow() { if (!S.slow) return; S.slow = false; $('slow').classList.remove('on'); if (view) { view.wave = null; view.causes(S.thread?.legs || [], .01); } }

// what the chip is showing at the moment, in words
function note(text) {
  const t = text ?? (S.failed || (!view ? 'Loading the layout of the chip\u2026' : S.thread?.legs.length ? `The path of the cause: ${num(S.thread.instructions)} instructions, through ${num(S.thread.gates)} of the chip\u2019s switches, along the real wires` : S.playing ? 'Each colour is one layer of wires. The stronger the colour, the busier the wire is right now' : '')); $('note').replaceChildren(...(t ? [put('span', {}, t)] : []));
}

// ---- messages from the computer ------------------------------------------------------------------------
const on = {
  ready() { S.computer = true; if (source()) loadProgram(); if (layoutData) send({ type: 'layout', data: layoutData }); },
  loaded(m) { Object.assign(S, { ready: true, busy: false, vars: m.vars, values: [], marks: [], f: 0, end: 0, first: 0, playing: true, seeking: false }); changed.fill(0); $('stopped').hidden = true; if (!S.rescued) $('error').hidden = true; S.rescued = false; S.running = S.loading; play(); },
  // the text has a mistake in it: show where, and go on with what was running before
  refused(m) { if ($('code').hidden) openCode(); $('error').hidden = false; $('error').textContent = `Line ${m.line}: ${m.message}`; line(m.line, true); if (S.running === S.program) { S.ready = true; play(); } else { S.rescued = true; S.loading = S.program; send({ type: 'load', src: original[S.program] }); } },
  frame(m) {
    S.busy = false; const was = S.end; S.end = m.f; S.first = m.first; S.cycles = m.cycles; S.ran = m.ran; const last = S.marks[S.marks.length - 1]; if ((last && last.to === undefined ? last.keys : 0) !== m.keys) { if (last && last.to === undefined) last.to = was; if (m.keys) S.marks.push({ f: was, keys: m.keys }); } while (S.marks.length && S.marks[0].to < m.first) S.marks.shift();
    if (m.stopped) { pause(); $('stopped').hidden = false; $('stopped').textContent = m.stopped.trap ? `The chip stopped at line ${m.stopped.line}: this is something it cannot do.` : `The chip stopped at line ${m.stopped.line}: it used address 0x${(m.stopped.address >>> 0).toString(16)}, where there is no memory.`; line(m.stopped.line); S.ready = true; }
    if (!S.playing && !m.stopped) return; for (let i = 0; i < m.screen.length; i++) if (m.screen[i] !== S.screen[i]) changed[i] = m.f; S.f = m.f; show(m.screen); if (view) view.show(m.level); if (m.f % 6 < 1 || m.stopped) values(m.values); timeline(); if (m.f < 4) note();
  },
  moment(m) { S.seeking = false; if (S.wanted !== m.f && S.wanted >= 0) { S.seeking = true; send({ type: 'seek', f: S.wanted }); } if (S.playing || S.step >= 0) return; show(m.screen); values(m.values); },
  rewound() { S.busy = false; },
  answer(m) { if (S.playing) return; take({ ...m, x: m.x ?? S.pending.x, y: m.y ?? S.pending.y }); },
  thread(m) { if (!S.answer || m.id !== S.answer.id) return; S.thread = m; if (view) view.causes(m.legs, Math.min(6, 1.5 + m.legs.length * .18)); note(); },
  control(m) { const q = S.answer; if (!q || m.id !== q.id) return; q.said.opposite = m.result; const e = opposite(q); $('opposite')?.replaceChildren(...(e ? [e] : [])); },
  instruction(m) { if (S.step < 0 || !S.answer || m.id !== S.answer.id) return; show(m.screen); values(m.values); S.f = m.f; timeline(); if (view) view.show(m.level); note([put('code', {}, m.asm), ` This one instruction flipped ${num(m.moved)} of the chip\u2019s ${num(net.gateCount)} switches`]); },
  wave(m) { if (!S.slow || !view) return; view.fadeTo = 1; view.causes([]); view.play(m, calm.matches ? .01 : 9); S.cycle = m; },
  failed(m) { console.error(m.what, m.message); if (m.what === 'ask') $('why').replaceChildren(put('h2', {}, 'Sorry, something went wrong while looking for the cause.'), put('div', { class: 'row' }, put('button', { type: 'button', class: 'main', onclick: play }, 'Keep playing')), links()); S.busy = false; },
};

// ---- the chip ----------------------------------------------------------------------------------------------
const net = (() => { const n = buildCPU(); return n.finish ? n.finish() : n; })(); let view = null, layoutData = null, labels = [];
const PARTS = [['rf.x', 'working memory (registers)'], ['rf', 'working memory (registers)'], ['alu.add', 'adding'], ['alu.cmp', 'comparing'], ['alu.logic', 'logic'], ['alu.shift', 'shifting digits'], ['alu.op', 'choosing what to work on'], ['mul', 'multiplying'], ['pc', 'place in the program (program counter)'], ['dec', 'reading instructions (decoder)'], ['imm', 'reading instructions (decoder)'], ['lsu', 'talking to memory (load and store)'], ['wb', 'choosing the result'], ['clk', 'clock'], ['pins', 'pins']];
const PINS = { clk: 'the clock', reset: 'reset', idata: 'the next instruction, from memory', rdata: 'data coming in from memory', wdata: 'data going out to memory', daddr: 'the memory address', iaddr: 'the address of the instruction', wstrb: 'write this byte', ren: 'read', trap: 'stop' };
// what each area is for, in everyday words
const TITLES = { registers: 'working memory', multiplier: 'multiplying', adder: 'adding', shifter: 'shifting digits', result: 'choosing the result', 'multiplier output': 'result of multiplying', 'program counter': 'place in the program', decoder: 'reading instructions', 'load / store': 'talking to memory', 'write port': 'saving to working memory' };
function chip(data) {
  layoutData = data; const L = decodeLayout(data, net); try { view = new ChipView($('chip'), L, net); } catch (e) { S.failed = 'This browser cannot draw the chip (it needs WebGL 2). Everything else works.'; note(); return; }
  view.calm = calm.matches; look(); inset(); view.fit(true); if (S.thread) view.causes(S.thread.legs);
  const areas = [{ name: 'registers', site0: 0, site1: 170, row0: 0, row1: 62 }, { name: 'multiplier', site0: 176, site1: 346, row0: 0, row1: 65 }, ...L.regions]; labels = areas.map((r) => { const e = put('span', {}, TITLES[r.name] || r.name); $('names').append(e); return { e, x0: L.MARGIN + r.site0 * L.CW, y0: L.MARGIN + r.row0 * L.RH, x1: L.MARGIN + r.site1 * L.CW, y1: L.MARGIN + r.row1 * L.RH, w: 0 }; }); labels.forEach((l) => { l.w = l.e.offsetWidth; l.h = l.e.offsetHeight; }); note();
}
// keep the drawing clear of what lies on top of it
function inset() { if (!view) return; const r = $('chip').getBoundingClientRect(), i = $('intro').getBoundingClientRect(), t = $('foot').getBoundingClientRect(), side = wide.matches ? 24 : 12; view.inset = [wide.matches ? Math.max(20, i.bottom - r.top + 18) : 12, side, r.bottom - t.top + 6, side]; }
function look() { const root = document.documentElement, set = root.dataset.theme, dark = set ? set === 'dark' : night.matches; view?.theme(dark); timeline(); }
function place() { const c = view.cam, k = `${c.x}|${c.y}|${c.s}|${view.w}|${view.h}|${view.inset}`; if (k === place.was) return; place.was = k; $('app').classList.toggle('near', c.s > view.fitted().s * 1.12); for (const l of labels) { const [x0, y0] = view.toPage(l.x0, l.y0), [x1, y1] = view.toPage(l.x1, l.y1), x = Math.max(x0, 6), y = Math.max(y0, 6), fits = Math.min(x1, view.w) - x > l.w && Math.min(y1, view.h) - y > l.h * .86; l.e.style.opacity = fits && c.s < 9 ? 1 : 0; l.e.style.transform = `translate(${Math.round(x)}px,${Math.round(y)}px)`; } }
function describe(hit) {
  const name = net.nameOf(hit.net); if (hit.pad) { const k = hit.pad.name.replace(/\[.*/, ''); return [`Pin ${hit.pad.name}`, `${hit.pad.dir === 'in' ? 'In' : 'Out'}: ${PINS[k] || k}`]; }
  const reg = /^rf\.x(\d+)\./.exec(name), part = reg ? `working memory (register x${reg[1]})` : (PARTS.find(([p]) => name.startsWith(p)) || [0, 'chip'])[1]; return [hit.wire ? `Wire, layer ${hit.wire} of 4` : hit.a === hit.b ? 'Switch that turns on into off (NAND gate)' : 'Switch (NAND gate)', `${part[0].toUpperCase()}${part.slice(1)}, ${name}`];
}

// ---- the program text ---------------------------------------------------------------------------------------
const original = {}, edited = {}; const source = () => edited[S.program] ?? original[S.program], keep = () => { try { localStorage.setItem('because.sources', JSON.stringify(edited)); } catch { /* not available */ } };
const WORDS = new Set('int byte char short unsigned signed void const enum if else for while do return break continue static'.split(' '));
function ink() {
  const src = $('source').value, out = []; let p = 0; for (const m of src.matchAll(/\/\/[^\n]*|\/\*[\s\S]*?\*\/|[A-Za-z_]\w*/g)) { const t = m[0], tag = t[0] === '/' ? 'i' : WORDS.has(t) ? 'b' : ''; if (!tag) continue; out.push(src.slice(p, m.index), put(tag, {}, t)); p = m.index + t.length; } out.push(src.slice(p) + '\n'); $('ink').replaceChildren(...out); const n = src.split('\n').length; if (n !== ink.n) { ink.n = n; $('lines').textContent = Array.from({ length: n }, (_, i) => i + 1).join('\n'); }
}
function openCode() { $('code').hidden = false; $('source').value = source(); ink(); if (S.step >= 0 && S.answer) line(S.answer.said.steps[S.step].line); $('closecode').focus({ preventScroll: true }); }
function line(n, jump) { const b = $('bar'); b.hidden = !n; if (!n) return; b.style.top = `${10 + (n - 1) * 21}px`; const e = $('editor'); if (!$('code').hidden || jump) e.scrollTo({ top: Math.max(0, n * 21 - e.clientHeight / 2), behavior: calm.matches ? 'auto' : 'smooth' }); }
function run(name) { S.program = name; for (const b of $('programs').children) b.setAttribute('aria-pressed', b.dataset.name === name); $('what').textContent = PROGRAMS[name]; S.ready = false; S.answer = null; S.back = []; if (!$('code').hidden) { $('source').value = source(); ink(); line(0); } if (S.computer) loadProgram(); }
function loadProgram() { S.loading = S.program; send({ type: 'load', src: source() }); }

// ---- what the visitor does -------------------------------------------------------------------------------------
function controls() {
  for (const [k, n] of Object.entries(PROGRAMS)) $('programs').append(put('button', { type: 'button', 'data-name': k, 'aria-pressed': k === S.program, onclick: () => run(k) }, n));
  const typing = (e) => /^(TEXTAREA|INPUT)$/.test(e.target.tagName) || $('proof').open;
  addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('code').hidden) { $('code').hidden = true; return; } if (typing(e) || e.ctrlKey || e.metaKey || e.altKey) return; const bit = KEYBITS[e.key]; if (bit) { e.preventDefault(); if (e.repeat) return; if (!S.playing && S.f >= S.end) play(); S.held |= bit; S.tapped |= bit; } else if (e.key === ' ' && !/^(BUTTON|A)$/.test(e.target.tagName)) { e.preventDefault(); S.playing ? halt() : play(); } });
  addEventListener('keyup', (e) => { const bit = KEYBITS[e.key]; if (bit) S.held &= ~bit; }); addEventListener('blur', () => { S.held = 0; steer(); }); addEventListener('focus', steer); $('focus').onclick = () => $('screen').focus({ preventScroll: true });
  for (const b of $('keys').children) { const bit = Number(b.dataset.key), up = () => { S.held &= ~bit; b.classList.remove('down'); }; b.addEventListener('pointerdown', (e) => { e.preventDefault(); if (!S.playing) play(); S.held |= bit; S.tapped |= bit; b.classList.add('down'); }); for (const t of ['pointerup', 'pointercancel', 'pointerleave']) b.addEventListener(t, up); b.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); S.tapped |= bit; } }); b.addEventListener('contextmenu', (e) => e.preventDefault()); }
  const halt = () => { pause(); note(); timeline(); }; $('play').onclick = () => (S.playing ? halt() : play());
  $('scrub').oninput = (e) => { if (S.answer) clear(); seek(Number(e.target.value)); note(''); };
  const sc = $('screen'); sc.addEventListener('pointermove', (e) => { const p = pixelAt(e), h = $('hover'); h.hidden = !p || e.pointerType === 'touch'; if (p) over(h, ...p); }); sc.addEventListener('pointerleave', () => { $('hover').hidden = true; }); sc.addEventListener('click', (e) => { const p = pixelAt(e); if (p) askPixel(...p); }); sc.addEventListener('keydown', (e) => { if (e.key === 'Enter') askPixel(...pickPixel()); });
  $('slow').onclick = slow; $('whole').onclick = () => view?.fit(); const mid = () => { const f = view.free(); return [f.cx, f.cy]; }; $('in').onclick = () => view?.zoomAt(...mid(), 1.6); $('out').onclick = () => view?.zoomAt(...mid(), 1 / 1.6);
  // the chip: drag to move, wheel or two fingers to zoom, point to ask what something is
  const ch = $('chip'), fingers = new Map(); let moved = 0; const local = (e) => { const r = ch.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  ch.addEventListener('pointerdown', (e) => { if (!view) return; fingers.set(e.pointerId, local(e)); moved = 0; ch.setPointerCapture(e.pointerId); ch.classList.add('drag'); $('tip').hidden = true; });
  ch.addEventListener('pointermove', (e) => { if (!view) return; const p = local(e), old = fingers.get(e.pointerId); if (!old) { if (e.pointerType !== 'touch') tip(p); return; } if (fingers.size === 1) { if (e.pointerType !== 'touch' || wide.matches) view.pan(p[0] - old[0], p[1] - old[1]); } else { const o = [...fingers].find(([k]) => k !== e.pointerId)[1], a = Math.hypot(old[0] - o[0], old[1] - o[1]), b = Math.hypot(p[0] - o[0], p[1] - o[1]); view.zoomAt((p[0] + o[0]) / 2, (p[1] + o[1]) / 2, b / Math.max(1, a)); view.pan((p[0] - old[0]) / 2, (p[1] - old[1]) / 2); } moved += Math.abs(p[0] - old[0]) + Math.abs(p[1] - old[1]); fingers.set(e.pointerId, p); });
  const up = (e) => { const p = fingers.get(e.pointerId); fingers.delete(e.pointerId); ch.classList.remove('drag'); if (e.type === 'pointerup' && p && moved < 6) { const hit = view.at(...p); view.pick = hit && hit.net !== view.pick ? hit.net : 0; tip(p); } }; ch.addEventListener('pointerup', up); ch.addEventListener('pointercancel', up); ch.addEventListener('pointerleave', () => { $('tip').hidden = true; });
  ch.addEventListener('wheel', (e) => { if (!view || !(wide.matches || e.ctrlKey)) return; e.preventDefault(); $('tip').hidden = true; view.zoomAt(...local(e), Math.exp(-e.deltaY * (e.deltaMode ? .05 : .0016))); }, { passive: false });
  function tip(p) { const hit = view.at(...p), t = $('tip'); t.hidden = !hit; if (!hit) return; const [a, b] = describe(hit); t.replaceChildren(put('b', {}, a), b); const r = ch.getBoundingClientRect(); t.style.left = `${Math.min(p[0] + 16, r.width - t.offsetWidth - 8)}px`; t.style.top = `${p[1] + 20 + t.offsetHeight > r.height ? p[1] - t.offsetHeight - 12 : p[1] + 20}px`; }
  const src = $('source'); src.addEventListener('input', () => { edited[S.program] = src.value; if (src.value === original[S.program]) delete edited[S.program]; ink(); keep(); line(0); $('error').hidden = true; });
  $('run').onclick = () => { run(S.program); if (!wide.matches) $('code').hidden = true; }; $('undo').onclick = () => { delete edited[S.program]; keep(); run(S.program); }; $('closecode').onclick = () => { $('code').hidden = true; }; $('closeproof').onclick = () => $('proof').close(); $('proof').addEventListener('click', (e) => { if (e.target === $('proof')) $('proof').close(); });
  const fit = () => { sizeScreen(); inset(); timeline(); }; addEventListener('resize', fit); new ResizeObserver(fit).observe($('app')); document.fonts?.ready.then(fit); night.addEventListener('change', look); calm.addEventListener('change', () => { if (view) view.calm = calm.matches; }); new MutationObserver(look).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] }); fit();
}

let then = 0, owed = 0;
function loop(t) {
  requestAnimationFrame(loop); const dt = Math.min(.1, (t - then) / 1000); then = t;
  // sixty frames a second, whatever the display does; never more than three at a time
  if (S.playing && S.ready) { owed = Math.min(3, owed + dt * 60); if (!S.busy && owed >= .98) { const n = Math.max(1, Math.floor(owed + .02)); owed = Math.max(0, owed - n); S.busy = true; send({ type: 'tick', keys: S.held | S.tapped, frames: n, sampled: true }); S.tapped = 0; } }
  if (!view) return; view.draw(dt); place();
  if (S.slow && view.wave && S.cycle) { const w = view.wave, c = S.cycle; if (w.i !== S.told) { S.told = w.i; note([put('code', {}, c.asm), ` ${num(Math.min(w.i, c.nets.length))} changes in one tick${w.i >= c.nets.length ? `, in ${num(c.gates)} of the chip\u2019s switches, one setting off the next up to ${Math.round(c.end / 16)} deep` : '\u2026'}`]); } }
}

// the single-file version carries its files inside the page
async function load(path, kind) { const own = document.querySelector(`script[data-file="${path}"]`); if (own) return kind === 'json' ? JSON.parse(own.textContent) : own.textContent; const r = await fetch(path); if (!r.ok) throw new Error(`${path}: ${r.status}`); return r[kind](); }
async function begin(saved) {
  try { Object.assign(edited, JSON.parse(localStorage.getItem('because.sources') || '{}')); } catch { /* first visit, or not available */ }
  if (saved?.edited) Object.assign(edited, saved.edited); if (PROGRAMS[saved?.program]) S.program = saved.program; window.claude?.hot?.snapshot?.(() => ({ program: S.program, edited }));
  controls(); requestAnimationFrame(loop); note(); $('what').textContent = PROGRAMS[S.program];
  try { await Promise.all(Object.keys(PROGRAMS).map(async (k) => { original[k] = await load(`programs/${k}.c`, 'text'); })); if (S.computer) loadProgram(); } catch (e) { S.failed = `The programs could not be loaded (${e.message}).`; note(); return; }
  load('layout.json', 'json').then((d) => { chip(d); if (S.computer) send({ type: 'layout', data: d }); }).catch((e) => { S.failed = `The layout of the chip could not be loaded (${e.message}).`; note(); });
}
if (window.claude?.hot?.ready) window.claude.hot.ready(begin); else begin(window.claude?.hot?.data);
