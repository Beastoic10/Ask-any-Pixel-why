# Because

![Snake running on the small computer, with its chip drawn beside it](docs/screenshot.png)

**A small computer that lives inside a web page and can explain itself.** Play Snake on it, then click
any dot on its screen and ask: why does it look like that? It follows the reason back, step by step, often
to a key you pressed. Then it checks its own answer by replaying the past without that key press.

You do not need to know how computers work to use it. Beside the game you can watch the computer's chip
at work, down to single wires.

## For the technically curious


- The processor is 26,059 NAND gates and nothing else. A NAND gate is a tiny switch with two inputs that
  is off only when both inputs are on. The processor is a 32-bit RISC-V
  (RV32I with multiplication).
- The drawing of the chip is its real layout: 104,236 transistors and 125,255 pieces of wire on
  four layers of metal, placed and connected by a program in this folder.
- The page simulates those gates. There is no processor emulator in it.
- The programs are compiled in the page, by a C compiler in this folder. You can change them.

## Open it

- **`because.html`**: double-click it. The whole page is in this one file. It works without a
  network, in a plainer typeface.
- **Online**: https://claude.ai/artifact/Q8h3hH7azeqafoBJhApxNd (private until its owner shares it)
- **While working on it**: `node web/serve.mjs`, then open http://127.0.0.1:8123

It needs a browser with WebAssembly, and WebGL2 for the drawing of the chip. It was tested in Chrome 159,
Edge 159 and Firefox 162, the first two automatically.

## Things to try

1. Steer the snake, then click its head. The answer names your key press, and the small picture shows
   the same moment without it.
2. Leave the keys alone for a few seconds and ask again. Now the program steers, and the answer says so.
3. Click a value inside a step to follow that one instead. "Look inside the program" shows more of them. Drag the timeline to ask about the past.
4. In the maze, ask about a wall. In Life, ask why a cell is alive.
5. Press "Watch one tick in slow motion" and see the switches flip, one after another.
6. Open "Read or change the program", change something, run it and ask about that.

## How it was checked

`node verify/all.mjs` runs every check, in about five minutes on six cores. Name groups to run only
those: `chip compiler steps answers layout page proof`. The results are kept in `verify/results/`.

| Group | What it compares | Result |
|---|---|---|
| `proof` | The gates with the RISC-V standard, using [riscv-formal](https://github.com/YosysHQ/riscv-formal) and 12 checks of my own | 56 of 57 checks hold. The other one is about finishing instructions out of order, which this chip never does. Each of 26 chips with one damaged gate was caught, or proved to compute the same. |
| `chip` | The gates with the official [RISC-V tests](https://github.com/riscv-software-src/riscv-tests), and the fast simulation with a literal one of every gate | 45 of 45 tests pass, 6 are left out (below). No difference in 29.5 million comparisons. |
| `layout` | The drawn shapes with the circuit, using [KLayout](https://www.klayout.de) | The same circuit, and no violation of 40 rules. A cut wire and a short circuit put in on purpose were both found. |
| `compiler` | The compiler with Clang, on random programs | 10,000 programs, each compiled twice, with and without the optimiser: no differences. |
| `steps` | Steps of answers in random programs with the source text, worked out again separately | 75,240 steps: none wrong. 292 could not be checked this way. |
| `answers` | Answers with the same game played again without the key | See below. |
| `page` | The page itself, in a real browser | 72 checks right. |

**How good are the answers?** In random games, 490 questions about random pixels gave this:

- 171 answers named a key press. Without it, the pixel changed 160 times. In 9 more it changed only when
  other presses were left out too. In 2, nothing that was tried made a difference.
- 319 answers named no key. Of these, 276 stayed the same without any key presses. The other 43 did
  depend on them: 35 on a single press, 8 only on several together.

The page runs the same test on its answers while you read them and says how it came out, also when it
does not support the answer. The next section says where that stops.

## What is not covered

- **Memory.** The 128 KB of memory, the screen and the keys sit beside the chip. They are not made of
  gates, and the proof assumes that memory does its job.
- **Division.** The chip has no divide instruction. The compiler uses a routine instead. Four official
  tests need the instruction and are left out. Two more need unaligned access to memory or programs that
  change themselves, which this chip refuses.
- **Timing.** The simulation counts every gate as equally fast. Slow motion adds a little for long wires.
  The proof that the storage cells work together assumes equal gates too.
- **Manufacturing.** The 40 rules are typical ones, not those of a particular factory. Nobody has made
  this chip.
- **The ink on the chip** is a sample: how often each wire switched in up to 160 clock cycles of a
  video frame.
- **Tests of an answer** reach back only so far: 60 million clock cycles for a key the answer names, 24
  million otherwise. In Snake and Bricks that is the whole recording, which holds the last two minutes. In
  Life, which keeps the chip busiest, it is 12 and 5 seconds. If a named key is further back, the page
  says that it did not test it. Values inside a step are not tested at all.
- **C.** The compiler refuses `struct`, `switch`, `typedef`, `goto`, fractions, 64-bit numbers, function
  pointers and macros with parameters, among others. `node verify/limits.mjs` checks that it does.

## What is where

```
src/       the computer and the page
  hdl.js cpu.js            the processor, described so that it becomes NAND gates only
  sim.js                   turns the gates into WebAssembly
  cc.js                    the C compiler, and the map from instructions back to source text
  history.js               remembers the past, so that any moment can be visited again
  why.js tell.js           finds the cause, puts it into words, and tests it
  gates.js                 follows the cause through the gates, and the slow motion
  layout.js gds.js         the shapes on the chip, and the same as a GDSII file
  render.js palette.js     draws the chip; the colours of the screen
  worker.js app.js         the computer in the background; the page
programs/  Snake, Bricks, the maze, Mandelbrot and Life, in C
pnr/       places the gates and connects them
verify/    the checks
web/       the page, its style, a small server, and the script that makes because.html
build/     the finished layout (layout.json, because.gds) and files the checks make
```

## Setting up the checks

The page needs nothing installed. The checks were run on Windows with Node 26 and Python 3.12. On another
system, `.venv/Scripts` in the scripts has to become `.venv/bin`. They need:

```
python -m venv .venv
.venv/Scripts/python -m pip install ziglang==0.17.1 yowasp-yosys==0.72.0.0.post1310 yowasp-boolector==3.2.3.6.post31.dev0 z3-solver==5.5.0.0 python-sat==1.9.dev28 klayout==0.30.14
git clone https://github.com/YosysHQ/riscv-formal third_party/riscv-formal
git -C third_party/riscv-formal checkout c992aa61fdfe
git clone https://github.com/riscv-software-src/riscv-tests third_party/riscv-tests
git -C third_party/riscv-tests checkout 7cd98fb4c6c9
```

The folders `.venv` and `third_party` are not part of the repository; these commands make them. The `page` group also needs Playwright. If it is installed
somewhere else, set `PLAYWRIGHT` to the address of its `index.mjs`.

To make the single file again after a change: `node web/bundle.mjs`. To lay the chip out again after
changing the processor:

```
node pnr/floorplan.mjs
.venv/Scripts/python -m ziglang c++ -O3 -march=native -std=c++20 pnr/pnr.cpp -o build/pnr.exe
build/pnr.exe build/place_in.txt build/pnr_out.txt 4 3000
node pnr/export.mjs
node verify/all.mjs layout proof
```
