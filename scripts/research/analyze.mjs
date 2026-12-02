// What each rule does to the world, from a research bench run (bench.mjs).
//
//   node scripts/research/analyze.mjs matrix-ofat      knock-out / knock-in tables
//   node scripts/research/analyze.mjs matrix-random    main effects and interactions (regression)
//
// Writes worlds/research/results/<tag>/analysis.md and prints it.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FACTORS as V1, FACTOR_KEYS as V1_KEYS, FACTORS_V2, FACTOR_KEYS_V2 } from './variants.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tag = process.argv[2];
const dir = path.join(root, 'worlds/research/results', tag);
const worlds = readdirSync(dir)
  .filter((f) => f.endsWith('.jsonl'))
  .flatMap((f) => readFileSync(path.join(dir, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
const isV2 = worlds[0].variant.startsWith('v2:');
const FACTORS = isV2 ? FACTORS_V2 : V1;
const FACTOR_KEYS = isV2 ? FACTOR_KEYS_V2 : V1_KEYS;

// The measures, grouped by what they say about the world. `inv` ones are pass rates.
export const METRICS = [
  ['realms alive', 'realms', 1],
  ['effective realms', 'effRealms', 1],
  ['leader provinces', 'leader', 1],
  ['hours at half map', 'hoursOver24', 0],
  ['hegemons risen', 'hegemonsRisen', 1],
  ['hegemons fallen', 'hegemonsFallen', 1],
  ['ages', 'ages', 1],
  ['realm life (d)', 'realmLifeMedianD', 1],
  ['founders alive', 'foundersAliveFrac', 2],
  ['map change / wk', 'weeklyMapChange', 2],
  ['owner changes / d', 'changesPerDay', 0],
  ['wars at once', 'warsAtOnce', 1],
  ['rebellions / d', 'rebellionsPerDay', 1],
  ['extinctions / d', 'extinctionsPerDay', 2],
  ['events / d', 'eventsPerDay', 0],
  ['event evenness', 'eventEvenness', 2],
  ['longest peace (t)', 'maxPeaceStreakTicks', 0],
  ['unrest', 'unrest', 0],
  ['decadence', 'decadence', 0],
  ['golden age', 'goldenFrac', 2],
  ['dark age', 'darkFrac', 2],
  ['inv1 no extinction', 'inv1NoExtinction', 2],
  ['inv2 no megastate', 'inv2NoMegastate', 2], ['inv2 no locked hegemon', 'inv2NoLockedHegemon', 2],
  ['inv3 no hugbox', 'inv3NoHugbox', 2],
  ['inv4 no saturation', 'inv4NoSaturation', 2],
  ['inv5 story density', 'inv5StoryDensity', 2],
];
const val = (w, k) => (typeof w[k] === 'boolean' ? (w[k] ? 1 : 0) : w[k]);
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const fmt = (x, d) => (x == null || Number.isNaN(x) ? '-' : (x > 0 ? '+' : '') + x.toFixed(d));
const lines = [];
const out = (s = '') => lines.push(s);

const offKey = (w) => [...w.off].sort().join('+');
const groups = new Map();
for (const w of worlds) {
  const k = offKey(w);
  if (!groups.has(k)) groups.set(k, []);
  groups.get(k).push(w);
}
const days = worlds[0].days;

// A paired difference (same seeds): mean and t. Cells with |t| < 2 print as "·".
function paired(a, b, key) {
  const bySeed = new Map(b.map((w) => [w.seed, w]));
  const d = [];
  for (const w of a) {
    const o = bySeed.get(w.seed);
    const x = val(w, key), y = o && val(o, key);
    if (x != null && y != null) d.push(x - y);
  }
  if (d.length < 3) return { m: null, t: 0 };
  const m = mean(d);
  const sd = Math.sqrt(d.reduce((s, x) => s + (x - m) ** 2, 0) / (d.length - 1));
  return { m, t: sd > 0 ? m / (sd / Math.sqrt(d.length)) : m !== 0 ? 99 : 0 };
}
const cell = ({ m, t }, d) => (m == null ? '-' : Math.abs(t) < 2 ? '·' : `${fmt(m, d)}${Math.abs(t) >= 4 ? '' : '?'}`);

function table(head, rows) {
  out(`| ${head.join(' | ')} |`);
  out(`|${head.map(() => ' --- ').join('|')}|`);
  for (const r of rows) out(`| ${r.join(' | ')} |`);
  out();
}

const all = [...FACTOR_KEYS].sort().join('+');
if (groups.has('') && groups.has(all) && FACTOR_KEYS.every((k) => groups.has(k))) {
  // ---- knock-out / knock-in
  const base = groups.get('');
  const none = groups.get(all);
  out(`# Rule matrix: ${tag}`);
  out();
  out(`${base.length} worlds per variant, ${days} days each, one island alone. Each cell is the paired change (same seeds) caused by the rule being ON. "·" = no measurable change (|t| < 2), "?" = weak (2 <= |t| < 4).`);
  out();
  out('## The two ends: today\'s rules, and every rule off');
  out();
  table(['measure', 'today', 'every rule off'], METRICS.map(([label, key, d]) => [label, mean(base.map((w) => val(w, key) ?? 0)).toFixed(d), mean(none.map((w) => val(w, key) ?? 0)).toFixed(d)]));
  const show = METRICS.filter(([, k]) => !k.startsWith('inv'));
  for (const [title, ref, pick] of [
    ['Knock-out: what each rule does when all the others are on (today minus that rule off)', base, (k) => groups.get(k)],
    ['Knock-in: what each rule does alone (that rule on, every other off, minus every rule off)', none, (k) => groups.get(FACTOR_KEYS.filter((x) => x !== k).sort().join('+'))],
  ]) {
    out(`## ${title}`);
    out();
    table(['rule (brief aim)', ...show.map(([l]) => l)], FACTOR_KEYS.map((k) => {
      const g = pick(k);
      // knock-out: today - (k off); knock-in: (k on alone) - (all off)
      return [`${k}${FACTORS[k].brief ? ` (${FACTORS[k].brief})` : ''}`, ...show.map(([, key, d]) => cell(ref === base ? paired(base, g, key) : paired(g, none, key), d))];
    }));
  }
  out('## The brief\'s invariants: share of worlds that pass');
  out();
  const invs = METRICS.filter(([, k]) => k.startsWith('inv'));
  table(['variant', ...invs.map(([l]) => l)], [
    ['today', ...invs.map(([, k]) => mean(base.map((w) => val(w, k))).toFixed(2))],
    ['every rule off', ...invs.map(([, k]) => mean(none.map((w) => val(w, k))).toFixed(2))],
    ...FACTOR_KEYS.map((k) => [`${k} off`, ...invs.map(([, key]) => mean(groups.get(k).map((w) => val(w, key))).toFixed(2))]),
    ...FACTOR_KEYS.map((k) => [`only ${k} on`, ...invs.map(([, key]) => mean(groups.get(FACTOR_KEYS.filter((x) => x !== k).sort().join('+')).map((w) => val(w, key))).toFixed(2))]),
  ]);
} else {
  // ---- random design: y = b0 + sum b_k x_k + sum b_jk x_j x_k, x = +1 rule on, -1 off.
  const X = worlds.map((w) => {
    const x = FACTOR_KEYS.map((k) => (w.off.includes(k) ? -1 : 1));
    const row = [1, ...x];
    for (let i = 0; i < x.length; i++) for (let j = i + 1; j < x.length; j++) row.push(x[i] * x[j]);
    return row;
  });
  const names = ['(mean)', ...FACTOR_KEYS];
  for (let i = 0; i < FACTOR_KEYS.length; i++) for (let j = i + 1; j < FACTOR_KEYS.length; j++) names.push(`${FACTOR_KEYS[i]} x ${FACTOR_KEYS[j]}`);
  const p = names.length;
  const XtX = Array.from({ length: p }, () => new Float64Array(p));
  for (const row of X) for (let i = 0; i < p; i++) { const ri = row[i]; for (let j = 0; j < p; j++) XtX[i][j] += ri * row[j]; }
  // Invert X'X once (Gauss-Jordan).
  const A = XtX.map((r, i) => { const a = new Float64Array(2 * p); a.set(r); a[p + i] = 1; return a; });
  for (let c = 0; c < p; c++) {
    let piv = c;
    for (let r = c + 1; r < p; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]];
    const v = A[c][c];
    if (Math.abs(v) < 1e-9) throw new Error('design is singular: run more combinations');
    for (let j = 0; j < 2 * p; j++) A[c][j] /= v;
    for (let r = 0; r < p; r++) if (r !== c && A[r][c] !== 0) { const f = A[r][c]; for (let j = 0; j < 2 * p; j++) A[r][j] -= f * A[c][j]; }
  }
  const inv = A.map((r) => r.slice(p));
  const fit = (key) => {
    const rows = [], ys = [];
    worlds.forEach((w, i) => { const y = val(w, key); if (y != null) { rows.push(X[i]); ys.push(y); } });
    if (rows.length !== worlds.length) return null; // a measure missing in some worlds: skip
    const Xty = new Float64Array(p);
    rows.forEach((row, n) => { for (let i = 0; i < p; i++) Xty[i] += row[i] * ys[n]; });
    const b = inv.map((r) => r.reduce((s, v, j) => s + v * Xty[j], 0));
    let sse = 0;
    rows.forEach((row, n) => { const yh = row.reduce((s, v, j) => s + v * b[j], 0); sse += (ys[n] - yh) ** 2; });
    const s2 = sse / Math.max(1, rows.length - p);
    return b.map((bi, i) => {
      const t = bi / Math.sqrt(s2 * inv[i][i]);
      return { name: names[i], effect: i === 0 ? bi : 2 * bi, t: Number.isFinite(t) ? t : 0 }; // a constant measure has no effect
    });
  };
  const combos = groups.size;
  out(`# Rule screening: ${tag}`);
  out();
  out(`${combos} random on/off combinations of ${FACTOR_KEYS.length} rules, ${worlds.length} worlds, ${days} days each. Main effect = the average change from switching a rule ON, over every mix of the other rules (fitted with all two-rule interactions). "·" = |t| < 3; "?" = 3 <= |t| < 5.`);
  out();
  const show = METRICS;
  const fits = Object.fromEntries(show.map(([, k]) => [k, fit(k)]));
  table(['rule (brief aim)', ...show.map(([l]) => l)], FACTOR_KEYS.map((k, i) => [
    `${k}${FACTORS[k].brief ? ` (${FACTORS[k].brief})` : ''}`,
    ...show.map(([, key, d]) => { const f = fits[key]; if (!f) return '-'; const e = f[i + 1]; return Math.abs(e.t) < 3 ? '·' : `${fmt(e.effect, d)}${Math.abs(e.t) >= 5 ? '' : '?'}`; }),
  ]));
  out('## Strongest interactions (two rules that change each other\'s effect)');
  out();
  const inter = [];
  for (const [label, key, d] of show) {
    const f = fits[key];
    if (!f) continue;
    for (const e of f.slice(1 + FACTOR_KEYS.length)) if (Math.abs(e.t) >= 5) inter.push([label, e.name, fmt(e.effect, d), e.t.toFixed(1)]);
  }
  inter.sort((a, b) => Math.abs(Number(b[3])) - Math.abs(Number(a[3])));
  table(['measure', 'rules', 'interaction', 't'], inter.slice(0, 40));
}

const text = lines.join('\n');
writeFileSync(path.join(dir, 'analysis.md'), text + '\n');
console.log(text);
