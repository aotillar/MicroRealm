// How empires fell in a research run: for every realm that reached 19 provinces and later fell
// (back under 10, or gone), which routes took its provinces and what state it was in when it
// lost them. Reads the `empires` field written by worker.mjs.
//
//   node scripts/research/falls.mjs <tag>
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const [tag] = process.argv.slice(2);
const dir = path.join(root, 'worlds/research/results', tag);
const ROUTES = ['war', 'coalition', 'rebellion', 'succession', 'split', 'other'];
const STATES = [['lowLegit', 'legitimacy <= 165'], ['broke', 'treasury <= 20'], ['exhausted', 'exhaustion >= 160'], ['decadent', 'decadence >= 96']];
const pct = (x) => `${Math.round(x * 100)}%`.padStart(5);

for (const f of readdirSync(dir).filter((x) => x.endsWith('.jsonl')).sort()) {
  const worlds = readFileSync(path.join(dir, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  if (!worlds[0].empires) { console.log(`${worlds[0].variant}: no empire data (older run)\n`); continue; }
  const all = worlds.flatMap((w) => w.empires);
  const fallen = all.filter((e) => e.fell && e.n > 0);
  const lost = Object.fromEntries(ROUTES.map((r) => [r, fallen.reduce((a, e) => a + e.loss[r], 0)]));
  const lostN = Object.values(lost).reduce((a, b) => a + b, 0) || 1;
  const main = Object.fromEntries(ROUTES.map((r) => [r, 0]));
  let multi = 0;
  for (const e of fallen) {
    const top = ROUTES.reduce((b, r) => (e.loss[r] > e.loss[b] ? r : b), ROUTES[0]);
    main[top]++;
    if (ROUTES.filter((r) => e.loss[r] >= 0.2 * e.n).length >= 2) multi++;
  }
  const fn = fallen.length || 1;
  console.log(`${worlds[0].variant}  (${worlds.length} worlds)`);
  console.log(`  empires ${all.length}, fell ${fallen.length}, of which died ${fallen.filter((e) => e.died).length}; ${pct(multi / fn)} of falls had 2+ routes each taking 20%+ of the losses`);
  console.log(`  provinces lost, by route:  ${ROUTES.map((r) => `${r} ${pct(lost[r] / lostN)}`).join('  ')}`);
  console.log(`  main route of each fall:   ${ROUTES.map((r) => `${r} ${pct(main[r] / fn)}`).join('  ')}`);
  console.log(`  state of the empire at each loss: ${STATES.map(([k, label]) => `${label} ${pct(fallen.reduce((a, e) => a + e[k], 0) / lostN)}`).join('  ')}`);
  console.log('');
}
