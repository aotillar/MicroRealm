// Long-run research bench: many single-island worlds per rule combination, run in parallel
// on the PC, measured over weeks or months. Nothing here touches the real sim or firmware.
//
//   node scripts/research/bench.mjs --variants base,briefOff --seeds 24 --days 60 --tag round1
//   node scripts/research/bench.mjs --plan ofat   --seeds 20 --days 90 --tag matrix-ofat
//   node scripts/research/bench.mjs --plan random --combos 256 --seeds 6 --days 90 --tag matrix-random
//
// Plans (rules are the factors in variants.mjs):
//   ofat    the sim as it is, every rule off, each rule off alone ("knock-out"), and each
//           rule on alone with all the others off ("knock-in")
//   random  N random on/off combinations of all the rules (a screening design), each on the
//           same seeds, for main effects and interactions (analyze.mjs)
//
// Results: worlds/research/results/<tag>/*.jsonl (one line per world); analyze.mjs reads them.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FACTOR_KEYS as V1_KEYS, FACTOR_KEYS_V2, factorsOff } from './variants.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');
const args = process.argv.slice(2);
const opt = (k, d) => (args.includes(k) ? args[args.indexOf(k) + 1] : d);

const nSeeds = Number(opt('--seeds', 24));
const days = Number(opt('--days', 60));
const plan = opt('--plan', null);
// --set v2 runs the plans on the reconnected rule set (variants.mjs FACTORS_V2).
const ruleSet = opt('--set', 'v1');
const FACTOR_KEYS = ruleSet === 'v2' ? FACTOR_KEYS_V2 : V1_KEYS;
const P = ruleSet === 'v2' ? 'v2:off:' : 'off:';
const tag = opt('--tag', `run-${Date.now()}`);
const jobs = Number(opt('--jobs', Math.max(1, os.cpus().length - 1)));

let variants;
if (plan === 'ofat') {
  variants = [P, `${P}*`];
  for (const k of FACTOR_KEYS) variants.push(`${P}${k}`);
  for (const k of FACTOR_KEYS) variants.push(`${P}${FACTOR_KEYS.filter((x) => x !== k).join('+')}`);
} else if (plan === 'random') {
  // A seeded random design: each rule is on or off with even odds in every combination.
  const combos = Number(opt('--combos', 128));
  let x = Number(opt('--design-seed', 0x2545f491)) >>> 0;
  const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
  const seen = new Set();
  variants = [];
  while (variants.length < combos) {
    const v = `${P}${FACTOR_KEYS.filter(() => rnd() < 0.5).join('+')}`;
    if (!seen.has(v)) { seen.add(v); variants.push(v); }
  }
} else {
  variants = opt('--variants', 'base').split(',');
}
for (const v of variants) factorsOff(v); // fail early on a bad name

// The same seeds for every variant, so each comparison is world against world.
const seeds = Array.from({ length: nSeeds }, (_, i) => (Math.imul(i + 1, 0x9e3779b1) ^ 0x5eed1234) >>> 0);
const outDir = path.join(root, 'worlds/research/results', tag);
mkdirSync(outDir, { recursive: true });
const fileFor = (v) => path.join(outDir, `${v.replace(/^(v2:)?off:(?=$|\|)/, '$1off_none').replace('off:*', 'off_ALL').replace(/[^A-Za-z0-9_+-]/g, '_').replace(/\+/g, '-').slice(0, 180)}.jsonl`);

// About two batches per core, so the slowest batch doesn't hold up the run.
const chunk = Math.max(1, Math.ceil((nSeeds * variants.length) / (jobs * 2)));
const queue = [];
for (const v of variants) {
  const out = fileFor(v);
  if (existsSync(out)) rmSync(out);
  for (let i = 0; i < seeds.length; i += Math.min(chunk, nSeeds)) queue.push({ v, out, seeds: seeds.slice(i, i + Math.min(chunk, nSeeds)) });
}
const total = queue.length;
let done = 0;
const t0 = Date.now();
console.log(`${tag}: ${variants.length} variants x ${nSeeds} worlds x ${days} days, ${total} batches on ${jobs} cores`);
await new Promise((resolve, reject) => {
  let running = 0;
  const next = () => {
    if (!queue.length && !running) return resolve();
    while (running < jobs && queue.length) {
      const job = queue.shift();
      running++;
      const p = spawn(process.execPath, [path.join(here, 'worker.mjs'), job.v, String(days), job.out, ...job.seeds.map(String)], { stdio: ['ignore', 'inherit', 'inherit'] });
      p.on('exit', (code) => {
        running--;
        if (code !== 0) return reject(new Error(`worker ${job.v} exited ${code}`));
        done++;
        if (done % 10 === 0 || done === total) console.log(`  ${done}/${total} batches, ${((Date.now() - t0) / 60000).toFixed(1)} min`);
        next();
      });
    }
  };
  next();
});
rmSync(path.join(root, 'worlds/research/build'), { recursive: true, force: true });
console.log(`done: node scripts/research/analyze.mjs ${tag}`);
