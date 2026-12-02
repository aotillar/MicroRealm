// Builds the two research pages from finished bench runs (tasks.md 1.18):
//   worlds/research/pages/rule-matrix.html    one study (the sim as built: v1)
//   worlds/research/pages/before-after.html   v1 and v2 side by side
//
//   node scripts/research/pages/build.mjs [v1 ofat tag] [v1 random tag] [v2 ofat tag] [v2 random tag]
// Defaults are the 2026-12-01 studies: matrix-ofat, matrix-random, matrix2-ofat, matrix2-random.
// The built pages are what was published as the "ESPCiv Rule Matrix" and "ESPCiv Rules Before
// and After" artifacts; republish a rebuilt page to the same artifact URL to update it.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const out = path.join(root, 'worlds/research/pages');
const [o1 = 'matrix-ofat', r1 = 'matrix-random', o2 = 'matrix2-ofat', r2 = 'matrix2-random'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });

const exportSet = (set, ofat, rand) => {
  const file = path.join(out, `data-${set}.json`);
  execFileSync(process.execPath, [path.join(here, 'export.mjs'), set, ofat, rand, file], { stdio: 'inherit' });
  return readFileSync(file, 'utf8');
};
const esc = (json) => json.replace(/<\//g, '<\\/'); // safe inside a <script> tag
const v1 = exportSet('v1', o1, r1);
const v2 = exportSet('v2', o2, r2);

const matrix = readFileSync(path.join(here, 'rule-matrix.template.html'), 'utf8').replace('__DATA__', esc(v1));
writeFileSync(path.join(out, 'rule-matrix.html'), matrix);

const metricsN = JSON.parse(v2).metrics.length;
const compare = readFileSync(path.join(here, 'before-after.template.html'), 'utf8')
  .replace('__DATA_V1__', esc(v1))
  .replace('__DATA_V2__', esc(v2))
  .replace('${METRICS_N}', String(metricsN));
writeFileSync(path.join(out, 'before-after.html'), compare);
console.log(`built ${path.relative(root, out)}/rule-matrix.html and before-after.html`);
