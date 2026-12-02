// Exports one rule-matrix study (a knock-out/knock-in tag and a random-combination tag) as the
// JSON the research pages embed. Used by build.mjs; can also run alone:
//   node scripts/research/pages/export.mjs <v1|v2> <ofat tag> <random tag> <out.json>
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const V = await import(pathToFileURL(path.join(ROOT, 'scripts/research/variants.mjs')).href);
const [SET = 'v1', OFAT_TAG = 'matrix-ofat', RAND_TAG = 'matrix-random', OUT = 'data.json'] = process.argv.slice(2);
const FACTORS = SET === 'v2' ? V.FACTORS_V2 : V.FACTORS;
const FACTOR_KEYS = SET === 'v2' ? V.FACTOR_KEYS_V2 : V.FACTOR_KEYS;
const load = (tag) => {
  const dir = path.join(ROOT, 'worlds/research/results', tag);
  return readdirSync(dir).filter((f) => f.endsWith('.jsonl')).flatMap((f) => readFileSync(path.join(dir, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
};
const ofat = load(OFAT_TAG);
const rand = load(RAND_TAG);

const METRICS = [
  ['shape', 'Realms alive', 'realms', 1, 'Average number of realms holding land'],
  ['shape', 'Effective realms', 'effRealms', 1, 'How many equal-sized realms the map is worth (1 / concentration)'],
  ['shape', 'Leader size', 'leader', 1, 'Provinces held by the largest realm, average hour (of 48)'],
  ['shape', 'Hours at half map', 'hoursOver24', 0, 'Hours a realm held 24+ of 48 provinces'],
  ['arcs', 'Hegemons risen', 'hegemonsRisen', 1, 'Realms that reached 19+ provinces'],
  ['arcs', 'Hegemons fallen', 'hegemonsFallen', 1, 'Of those, how many fell below 10 or died'],
  ['arcs', 'Ages', 'ages', 1, 'Ages in 90 days (a leader with 10+ provinces held 2+ days, or a fractured stretch)'],
  ['arcs', 'Realm life', 'realmLifeMedianD', 1, 'Typical realm lifespan, days'],
  ['arcs', 'Founders alive', 'foundersAliveFrac', 2, 'Share of the founding realms alive at day 90'],
  ['motion', 'Map change / week', 'weeklyMapChange', 2, 'Share of provinces with a different owner than a week before'],
  ['motion', 'Owner changes / day', 'changesPerDay', 0, 'Province ownership changes per day'],
  ['motion', 'Wars at once', 'warsAtOnce', 1, 'Average pairs of realms at war'],
  ['motion', 'Rebellions / day', 'rebellionsPerDay', 1, 'Separatist risings per day'],
  ['motion', 'Extinctions / day', 'extinctionsPerDay', 2, 'Realms wiped out per day'],
  ['inner', 'Land truly owned', 'coreFrac', 2, "Share of held provinces that are the holder's own (core), not conquered land"],
  ['inner', 'Separatism', 'separatism', 0, 'Average province separatism (0-255)'],
  ['inner', 'Unrest', 'unrest', 0, 'Average province unrest (0-255)'],
  ['inner', 'Decadence', 'decadence', 0, 'Average realm decadence (0-255)'],
  ['inner', 'Golden age', 'goldenFrac', 2, 'Share of realm-time in a golden age'],
  ['inner', 'Dark age', 'darkFrac', 2, 'Share of realm-time in a dark age'],
  ['story', 'Events / day', 'eventsPerDay', 0, 'Events the world records per day'],
  ['story', 'Event variety', 'eventEvenness', 2, 'How evenly events spread across kinds (1 = all kinds equally common)'],
  ['story', 'Longest peace', 'maxPeaceStreakTicks', 0, 'Longest island-wide peace, ticks (30 s each)'],
  ['brief', 'No extinction', 'inv1NoExtinction', 2, "Brief's invariant 1: never 0 realms, 3+ realms 95% of the time (share of worlds passing)"],
  ['brief', 'No megastate', 'inv2NoMegastate', 2, "Brief's invariant 2: no realm over 75% of the map for 500+ ticks"],
  ['brief', 'No hugbox', 'inv3NoHugbox', 2, "Brief's invariant 3: no island-wide peace longer than 300 ticks"],
  ['brief', 'No saturation', 'inv4NoSaturation', 2, "Brief's invariant 4: no maxed or empty treasury or population"],
  ['brief', 'Story density', 'inv5StoryDensity', 2, "Brief's invariant 5: 0.045-0.5 events per tick"],
];
const val = (w, k) => (typeof w[k] === 'boolean' ? (w[k] ? 1 : 0) : w[k]);
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const sd = (a) => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / Math.max(1, a.length - 1)); };
const offKey = (w) => [...w.off].sort().join('+');
const groups = new Map();
for (const w of ofat) { const k = offKey(w); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(w); }
const all = [...FACTOR_KEYS].sort().join('+');
const base = groups.get('');
const none = groups.get(all);
const without = (k) => FACTOR_KEYS.filter((x) => x !== k).sort().join('+');

// Scale for colour: the spread of each measure across every world in the study.
const allWorlds = [...ofat, ...rand];
const scale = Object.fromEntries(METRICS.map(([, , key]) => {
  const xs = allWorlds.map((w) => val(w, key)).filter((x) => x != null);
  return [key, sd(xs) || 1];
}));

function paired(a, b, key) {
  const bySeed = new Map(b.map((w) => [w.seed, w]));
  const d = [], xa = [], xb = [];
  for (const w of a) {
    const o = bySeed.get(w.seed);
    const x = val(w, key), y = o && val(o, key);
    if (x != null && y != null) { d.push(x - y); xa.push(x); xb.push(y); }
  }
  if (d.length < 3) return null;
  const m = mean(d), s = sd(d);
  return { e: m, t: s > 0 ? m / (s / Math.sqrt(d.length)) : m !== 0 ? 99 : 0, on: mean(xa), off: mean(xb), n: d.length };
}

const knockOut = {}, knockIn = {};
for (const k of FACTOR_KEYS) {
  knockOut[k] = METRICS.map(([, , key]) => paired(base, groups.get(k), key));
  knockIn[k] = METRICS.map(([, , key]) => paired(groups.get(without(k)), none, key));
}

// Random design: y = b0 + sum b_k x_k + sum b_jk x_j x_k, x = +1 on / -1 off.
const X = rand.map((w) => {
  const x = FACTOR_KEYS.map((k) => (w.off.includes(k) ? -1 : 1));
  const row = [1, ...x];
  for (let i = 0; i < x.length; i++) for (let j = i + 1; j < x.length; j++) row.push(x[i] * x[j]);
  return row;
});
const names = ['mean', ...FACTOR_KEYS];
const pairs = [];
for (let i = 0; i < FACTOR_KEYS.length; i++) for (let j = i + 1; j < FACTOR_KEYS.length; j++) { names.push(`${FACTOR_KEYS[i]}|${FACTOR_KEYS[j]}`); pairs.push([FACTOR_KEYS[i], FACTOR_KEYS[j]]); }
const p = names.length;
const XtX = Array.from({ length: p }, () => new Float64Array(p));
for (const row of X) for (let i = 0; i < p; i++) for (let j = 0; j < p; j++) XtX[i][j] += row[i] * row[j];
const A = XtX.map((r, i) => { const a = new Float64Array(2 * p); a.set(r); a[p + i] = 1; return a; });
for (let c = 0; c < p; c++) {
  let piv = c;
  for (let r = c + 1; r < p; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
  [A[c], A[piv]] = [A[piv], A[c]];
  const v = A[c][c];
  for (let j = 0; j < 2 * p; j++) A[c][j] /= v;
  for (let r = 0; r < p; r++) if (r !== c && A[r][c] !== 0) { const f = A[r][c]; for (let j = 0; j < 2 * p; j++) A[r][j] -= f * A[c][j]; }
}
const inv = A.map((r) => r.slice(p));
const screening = {};
const interactions = [];
METRICS.forEach(([, label, key], mi) => {
  const ys = rand.map((w) => val(w, key));
  if (ys.some((y) => y == null)) return;
  const Xty = new Float64Array(p);
  X.forEach((row, n) => { for (let i = 0; i < p; i++) Xty[i] += row[i] * ys[n]; });
  const b = inv.map((r) => r.reduce((s, v, j) => s + v * Xty[j], 0));
  let sse = 0;
  X.forEach((row, n) => { const yh = row.reduce((s, v, j) => s + v * b[j], 0); sse += (ys[n] - yh) ** 2; });
  const s2 = sse / Math.max(1, X.length - p);
  const tOf = (i) => { const t = b[i] / Math.sqrt(s2 * inv[i][i]); return Number.isFinite(t) ? t : 0; };
  FACTOR_KEYS.forEach((k, i) => { (screening[k] ??= [])[mi] = { e: 2 * b[i + 1], t: tOf(i + 1) }; });
  pairs.forEach(([a, c], j) => {
    const i = 1 + FACTOR_KEYS.length + j;
    const t = tOf(i);
    if (Math.abs(t) >= 5) interactions.push({ metric: mi, a, b: c, e: 2 * b[i], t });
  });
});
for (const k of FACTOR_KEYS) for (let mi = 0; mi < METRICS.length; mi++) screening[k][mi] ??= null;
interactions.sort((x, y) => Math.abs(y.t) - Math.abs(x.t));

const r = (x, d = 4) => (x == null ? null : Number(x.toFixed(d)));
const pack = (o) => Object.fromEntries(Object.entries(o).map(([k, arr]) => [k, arr.map((c) => (c == null ? null : Object.fromEntries(Object.entries(c).map(([kk, v]) => [kk, r(v)]))))]));
const out = {
  study: { ofatWorlds: ofat.length, randomWorlds: rand.length, combos: new Set(rand.map(offKey)).size, days: ofat[0].days, perVariant: base.length, variants: groups.size },
  metrics: METRICS.map(([group, label, key, digits, help]) => ({ group, label, key, digits, help, scale: r(scale[key]) })),
  factors: FACTOR_KEYS.map((k) => ({ key: k, label: FACTORS[k].label, brief: FACTORS[k].brief ?? null })),
  ends: METRICS.map(([, , key]) => { const avg = (ws) => { const xs = ws.map((w) => val(w, key)).filter((x) => x != null); return xs.length ? r(mean(xs)) : null; }; return { today: avg(base), off: avg(none) }; }),
  knockOut: pack(knockOut), knockIn: pack(knockIn), screening: pack(screening),
  interactions: interactions.slice(0, 40).map((x) => ({ ...x, e: r(x.e), t: r(x.t, 1) })),
};
mkdirSync(path.dirname(path.resolve(OUT)), { recursive: true });
writeFileSync(path.resolve(OUT), JSON.stringify(out));
console.log('ok', JSON.stringify(out).length, 'bytes', interactions.length, 'interactions');
