// Side-by-side averages of every variant in a research run, each against a reference variant
// (paired by seed): the quick read for a handful of candidate rules.
//
//   node scripts/research/compare.mjs <tag> [reference variant, default "off:"] [--median]
// --median shows the median world instead of the mean (the star still tests paired means).
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const useMedian = argv.includes('--median');
const [tag, ref = 'off:'] = argv.filter((a) => a !== '--median');
const dir = path.join(root, 'worlds/research/results', tag);
const byVariant = new Map();
for (const f of readdirSync(dir).filter((x) => x.endsWith('.jsonl'))) {
  for (const l of readFileSync(path.join(dir, f), 'utf8').trim().split('\n')) {
    const w = JSON.parse(l);
    if (!byVariant.has(w.variant)) byVariant.set(w.variant, []);
    byVariant.get(w.variant).push(w);
  }
}
const ROWS = [
  ['realms alive', 'realms', 1], ['leader provinces', 'leader', 1], ['largest realm ever', 'leaderMax', 1],
  ['hours at half map', 'hoursOver24', 0], ['hegemons risen', 'hegemonsRisen', 1], ['hegemons fallen', 'hegemonsFallen', 1],
  ['ages', 'ages', 1], ['realm life (d)', 'realmLifeMedianD', 1], ['founders alive', 'foundersAliveFrac', 2],
  ['first empire (d)', 'firstEmpireD', 0], ['life of 10+ realms (d)', 'bigRealmLifeMedianD', 0], ['half-map, no loss (d)', 'quietDominanceMaxD', 1],
  ['leader decadence', 'leaderDecadence', 0], ['leader legitimacy', 'leaderLegitimacy', 0],
  ['map change / wk', 'weeklyMapChange', 2], ['owner changes / d', 'changesPerDay', 0], ['wars at once', 'warsAtOnce', 1],
  ['rebellions / d', 'rebellionsPerDay', 1], ['extinctions / d', 'extinctionsPerDay', 2], ['events / d', 'eventsPerDay', 0],
  ['coalitions / d', 'coalitionsPerDay', 2], ['partitions / d', 'partitionsPerDay', 2],
  ['held land truly owned', 'coreFrac', 2], ['separatism', 'separatism', 0], ['decadence', 'decadence', 1], ['legitimacy', 'legitimacy', 0],
  ['golden age', 'goldenFrac', 2], ['dark age', 'darkFrac', 2], ['heroic age', 'heroicFrac', 2],
  ['treasury (median)', 'treasuryMedian', 0], ['realms broke', 'brokeFrac', 3], ['manpower / cap', 'manpowerFrac', 2],
  ['inv2 no megastate', 'inv2NoMegastate', 2], ['inv2 no locked hegemon', 'inv2NoLockedHegemon', 2], ['inv5 story density', 'inv5StoryDensity', 2],
];
const val = (w, k) => (typeof w[k] === 'boolean' ? (w[k] ? 1 : 0) : w[k]);
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const refWorlds = byVariant.get(ref);
if (!refWorlds) throw new Error(`no reference variant ${ref} in ${tag}`);
const names = [ref, ...[...byVariant.keys()].filter((v) => v !== ref)];
const short = (v) => v.replace(/^off:\|?/, '').replace(/^on:/, '+').replace(/^$/, 'today') || 'today';
const W = 17;
console.log(`${useMedian ? '(median world) ' : ''}${tag}: ${names.map((v) => `${short(v)} (${byVariant.get(v).length})`).join(', ')}; "*" = paired |t| >= 3 vs ${short(ref)}\n`);
console.log(''.padEnd(22) + names.map((v) => short(v).slice(0, W - 1).padStart(W)).join(''));
for (const [label, key, d] of ROWS) {
  const cells = names.map((v) => {
    const ws = byVariant.get(v);
    const xs = ws.map((w) => val(w, key)).filter((x) => x != null);
    if (!xs.length) return '-';
    const m = useMedian ? [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)] : mean(xs);
    let star = '';
    if (v !== ref) {
      const bySeed = new Map(refWorlds.map((w) => [w.seed, w]));
      const diffs = ws.map((w) => [val(w, key), val(bySeed.get(w.seed) ?? {}, key)]).filter(([a, b]) => a != null && b != null).map(([a, b]) => a - b);
      if (diffs.length > 2) {
        const dm = mean(diffs);
        const sd = Math.sqrt(diffs.reduce((s, x) => s + (x - dm) ** 2, 0) / (diffs.length - 1));
        const t = sd > 0 ? dm / (sd / Math.sqrt(diffs.length)) : dm !== 0 ? 99 : 0;
        if (Math.abs(t) >= 3) star = '*';
      }
    }
    return `${m.toFixed(d)}${star}`;
  });
  console.log(label.padEnd(22) + cells.map((c) => c.padStart(W)).join(''));
}
