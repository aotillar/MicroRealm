#!/usr/bin/env node
// Tiny Civilizations — every realm of a world: its family tree, dynasties and
// biography (tasks.md 2.8, 2.9), rebuilt from a tape (a board dock, a base pull or
// npm run world).
//
//   npm run realms -- worlds/NAME.json            family tree + every biography
//   npm run realms -- worlds/NAME.json --tree     the family tree only
//   npm run realms -- worlds/NAME.json --realm "Khanate of Myrunford"
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const sim = await imp('src/sim/index.js');
const TF = await imp('src/ui/tape_file.js');
const { buildWorldHistory } = await imp('src/ui/history.js');
const { buildLineage, formatLineageText } = await imp('src/chronicler/lineage_tree.js');
const { buildBiography, formatBiographyText } = await imp('src/chronicler/biography.js');
const { buildClockMapper } = await imp('src/chronicler/chronicle.js');

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
if (!file) {
  console.error('usage: npm run realms -- <tape.json> [--tree] [--realm NAME]');
  process.exit(2);
}
const ri = args.indexOf('--realm');
const only = ri >= 0 ? args[ri + 1] : null;
const tape = TF.readTapeFile(JSON.parse(readFileSync(file, 'utf8')));
const config = await sim.loadBalanceConfig(pathToFileURL(path.join(root, 'balance.json')));
const nowMs = (tape.epochSec || Math.floor(Date.now() / 1000)) * 1000;
const history = await buildWorldHistory({ config, seed: tape.seed, boardId: tape.boardId, records: tape.records, targetTick: tape.tick, nowEpochMs: nowMs });
const lineage = buildLineage({ ledger: history.ledger, events: history.events, stateView: history.state });
const clock = buildClockMapper(tape.records, history.tick, nowMs, 30, history.catchUps);
const fmt = (t) => clock.formatTickTime(t);

console.log(`== Family tree (${lineage.realms.size} realms)\n`);
console.log(formatLineageText(lineage, fmt));
if (args.includes('--tree')) process.exit(0);
for (const r of lineage.realms.values()) {
  if (only && r.name !== only) continue;
  console.log('\n' + formatBiographyText(buildBiography(r.key, history, lineage, { fmtTick: fmt })));
}
