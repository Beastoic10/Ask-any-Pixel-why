// Helper: a chip on a board, ready to take a program.
import { buildCPU } from '../src/cpu.js';
import { compile, Machine, EXIT } from '../src/sim.js';
const net = buildCPU(), compiled = compile(net), module = new WebAssembly.Module(compiled.bytes);
export { net, compiled, module, EXIT };
export const machine = () => new Machine(net, compiled, module);
export function load(m, prog) { m.reset(); m.ram.set(prog.image); return m; }
export function runToWait(m, budget = 50_000_000) { const from = m.cycle; while (m.cycle - from < budget) { const e = m.run(1_000_000); if (e) return e; } return EXIT.BUDGET; }
