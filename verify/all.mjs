// Runs every check there is and keeps what it found in verify/results/all.json.
// usage: node verify/all.mjs [group ...]      groups: chip compiler steps answers layout page proof
// All of it takes about five minutes on six cores. What does not depend on each other runs side by side.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

process.chdir(join(import.meta.dirname, '..'));
const AT_ONCE = 8, OUT = 'verify/results/all.json', python = ['.venv/Scripts/python.exe', '.venv/bin/python'].find(existsSync) || 'python';
const node = (title, file, ...args) => ({ title: `${title}${args.length ? ' ' + args.join(' ') : ''}`, cmd: process.execPath, args: [`verify/${file}.mjs`, ...args.map(String)] }), py = (title, ...args) => ({ title, cmd: python, args });
const each = (list, f) => list.map(f), sum = (lines, results, re) => { const t = []; let found = 0; for (const l of lines) { const m = re.exec(l); if (m) { found++; m.slice(1).forEach((v, i) => { t[i] = (t[i] || 0) + Number(v); }); } } if (found !== results) throw new Error(`expected ${results} results and found ${found}`); return t; }, n = (v) => v.toLocaleString('en-US');

// each group is a list of rounds; a round starts when the one before it is done
const GROUPS = {
  chip: { rounds: [[node('random instructions, seed and count', 'quick', 1, 20000), { ...node('official RISC-V tests', 'riscv-tests'), show: /official tests pass/ }, { ...node('gate level, cycles', 'gates', 40), show: /./ }, { ...node('time travel', 'history'), show: /jumps/ }]] },
  compiler: {
    rounds: [[node('what it must refuse', 'limits'), ...each([201, 202, 203, 204, 205, 206, 207, 208], (s) => node('against Clang, seed and count', 'ccfuzz', s, 1250))]],
    total: (l) => { const [programs, bad] = sum(l, 8, /(\d+) programs x 2 settings, (\d+) mismatches/); return `${n(programs)} random programs, each compiled twice: ${bad} differences from Clang`; },
  },
  steps: {
    rounds: [[...each([31, 32, 33, 34, 35, 36], (s) => ({ ...node('steps of answers, seed, programs, samples', 'whyfuzz', s, 40, 200), show: /^seed / })), ...each([8, 9], (s) => node('what decides what runs, seed and programs', 'control', s, 40))]],
    total: (l) => { const [right, wrong, mixed, un, w, ww, o, oo, b, bb] = sum(l, 12, /steps (\d+) right (\d+) wrong (\d+) mixed (\d+) not checkable \| writers (\d+) right (\d+) wrong \| origins (\d+) right (\d+) wrong \| branches (\d+) right (\d+) wrong/); return `${n(right)} steps worked out again from the source text: ${wrong} wrong, ${mixed} that mix two moments, ${un} that cannot be checked this way. ${n(w)} times what wrote a value, ${n(o)} times where it came from, ${n(b)} times what let it run: ${ww + oo + bb} wrong`; },
  },
  answers: {
    rounds: [each([['snake', 1, 5], ['snake', 5, 5], ['snake', 3, 5], ['snake', 11, 5], ['bricks', 1, 5], ['bricks', 4, 5], ['maze', 2, 2], ['maze', 7, 2], ['life', 1, 1]], (a) => node('program, seed, games', 'told', ...a))],
    total: (l) => { const [asked, keyed, changed, together, open, far, , none, , same, one, many] = sum(l, 9, /(\d+) questions, .*?\. (\d+) name a key press: (\d+) change without it, (\d+) only together with others, (\d+) undecided, (\d+) too far back\. (\d+) first suspected.*?\. (\d+) name no press: (\d+) had no presses to leave out, (\d+) stay the same without all of them, (\d+) change without one single press, (\d+) only without several/); return `${asked} questions. ${keyed} answers name a key press: ${changed} change without it, ${together} only if more presses are left out, ${open} undecided, ${far} too far back. ${none} name none: ${same} stay the same without any key press, ${one} change without one, ${many} only without several`; },
  },
  layout: {
    rounds: [[node('write the layout as GDSII', 'gds'), node('and two damaged ones', 'sabotage')], [py('KLayout: 40 rules', 'verify/lvs.py', 'drc'), py('KLayout: same circuit', 'verify/lvs.py', 'lvs'), { ...py('KLayout: a cut wire must be found', 'verify/lvs.py', 'lvs', 'build/cut.gds'), fails: true }, { ...py('KLayout: a short circuit must be found', 'verify/lvs.py', 'lvs', 'build/short.gds'), fails: true }]],
    after: () => { for (const f of ['cut', 'short']) rmSync(`build/${f}.gds`, { force: true }); },
  },
  page: { rounds: [[{ title: 'build the single file', cmd: process.execPath, args: ['web/bundle.mjs'] }], [node('the page in Chrome (needs Playwright)', 'page'), { ...node('the single file, from disk', 'page'), env: { PAGE: new URL('../ask-any-pixel-why.html', import.meta.url).href } }]] },
  proof: { rounds: [[py('riscv-formal, and the proof for programs of any length', 'verify/formal/run.py')]] },
};

const run = (p) => new Promise((done) => {
  const t = performance.now(), c = spawn(p.cmd, p.args, { env: { ...process.env, ...p.env } }); let text = ''; c.stdout.on('data', (d) => { text += d; }); c.stderr.on('data', (d) => { text += d; });
  c.on('error', (e) => done({ title: p.title, ok: false, seconds: 0, lines: [e.message] }));
  c.on('close', (code) => { const lines = text.trim().split(/\r?\n/).filter((l) => !/^ok  /.test(l)), ok = p.fails ? code === 1 && /compare: DIFFERENT/.test(text) : code === 0; done({ title: p.title, ok, seconds: +((performance.now() - t) / 1000).toFixed(1), lines: ok ? (p.show ? lines.filter((l) => p.show.test(l)) : lines.slice(-1)) : lines.slice(-25) }); });
});
async function pool(parts) { const left = [...parts], got = new Map(); await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let p; (p = left.shift());) got.set(p, await run(p)); })); return parts.map((p) => got.get(p)); }

const wanted = process.argv.slice(2), unknown = wanted.filter((g) => !GROUPS[g]); if (unknown.length) { console.log(`no such group: ${unknown.join(', ')}. There is ${Object.keys(GROUPS).join(', ')}.`); process.exit(2); }
const all = {}; let bad = 0;
for (const name of wanted.length ? wanted : Object.keys(GROUPS)) {
  const g = GROUPS[name], t = performance.now(), parts = []; for (const r of g.rounds) { const got = await pool(r); parts.push(...got); if (got.some((x) => !x.ok)) break; } g.after?.();
  let ok = parts.every((x) => x.ok), total; if (ok && g.total) try { total = g.total(parts.flatMap((x) => x.lines)); } catch (e) { ok = false; total = e.message; } if (!ok) bad++;
  all[name] = { ok, when: new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC', seconds: +((performance.now() - t) / 1000).toFixed(1), total, parts };
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}, ${all[name].seconds} s${total ? `\n      ${total}` : ''}`); for (const x of parts) if (!total || !x.ok) console.log(`      ${x.ok ? 'ok  ' : 'FAIL'} ${x.title}${x.lines.map((l) => `\n           ${l.slice(0, 240)}`).join('')}`);
}
// groups that were not run now keep their last result
let before = {}; try { before = JSON.parse(readFileSync(OUT, 'utf8')); } catch { /* the first time */ }
mkdirSync('verify/results', { recursive: true }); writeFileSync(OUT, JSON.stringify(Object.fromEntries(Object.keys(GROUPS).map((k) => [k, all[k] || before[k]])), null, 1) + '\n'); process.exit(bad ? 1 : 0);
