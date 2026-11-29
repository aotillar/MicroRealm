import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadBalanceConfig, SimEngine } from '../src/sim/index.js';
import { runSeaLaneScenario } from './sea_lane_scenario.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SIM_CORE_DIR = path.join(ROOT_DIR, 'firmware', 'components', 'sim_core');
const GOLDEN_PATH = path.join(ROOT_DIR, 'scripts', 'soak', 'golden_seeds.json');

function resolveGxx() {
  const candidates = [
    'g++',
    path.join(
      process.env.LOCALAPPDATA || '',
      'Microsoft',
      'WinGet',
      'Packages',
      'BrechtSanders.WinLibs.POSIX.UCRT_Microsoft.Winget.Source_8wekyb3d8bbwe',
      'mingw64',
      'bin',
      'g++.exe'
    ),
  ];
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'ignore' });
      return bin;
    } catch {
      // try next
    }
  }
  throw new Error('g++ not found on PATH or WinLibs location');
}

test('1. C++17 sim_core static invariant scan (zero float/double/cmath/heap allocs)', async () => {
  const dirs = [path.join(SIM_CORE_DIR, 'include', 'sim_core'), path.join(SIM_CORE_DIR, 'src')];
  const forbidden = [
    { name: 'float keyword', re: /\bfloat\b/ },
    { name: 'double keyword', re: /\bdouble\b/ },
    { name: '<cmath>', re: /<cmath>|<math\.h>|"math\.h"/ },
    { name: 'expf/cosf/sinf', re: /\b(expf|cosf|sinf|sqrtf|powf)\b/ },
    { name: 'malloc/calloc/realloc', re: /\b(malloc|calloc|realloc|free)\s*\(/ },
    { name: 'heap new/delete', re: /\b(new\s+[A-Za-z_]|delete\s+|std::vector|std::string|std::map)\b/ },
  ];

  for (const dir of dirs) {
    const entries = await fs.readdir(dir);
    for (const file of entries) {
      if (!file.endsWith('.hpp') && !file.endsWith('.cpp')) continue;
      const content = await fs.readFile(path.join(dir, file), 'utf8');
      for (const rule of forbidden) {
        assert.equal(
          rule.re.test(content),
          false,
          `Forbidden ${rule.name} found in ${file}`
        );
      }
    }
  }
});

test('2. C++17 sim_core bit-exact CRC32 parity against all 5 Golden Replay Seeds at 10,000 ticks', async () => {
  const gxx = resolveGxx();
  const golden = JSON.parse(await fs.readFile(GOLDEN_PATH, 'utf8'));

  const srcDir = path.join(SIM_CORE_DIR, 'src');
  const cppFiles = (await fs.readdir(srcDir))
    .filter((f) => f.endsWith('.cpp'))
    .map((f) => path.join(srcDir, f));

  const runnerCpp = path.join(ROOT_DIR, 'tests', 'cpp_parity_runner.cpp');
  const outExe = path.join(
    ROOT_DIR,
    'tests',
    process.platform === 'win32' ? '.cpp_parity_runner.exe' : '.cpp_parity_runner'
  );

  try {
    execFileSync(
      gxx,
      [
        '-std=c++17',
        '-O2',
        '-Wall',
        '-Wextra',
        '-Werror',
        `-I${path.join(SIM_CORE_DIR, 'include')}`,
        runnerCpp,
        ...cppFiles,
        '-o',
        outExe,
      ],
      { stdio: 'pipe' }
    );

    const args = [String(golden.ticks), ...golden.seeds.map((s) => String(s.seed))];
    const raw = execFileSync(outExe, args, { encoding: 'utf8' });
    const parsed = JSON.parse(raw);

    assert.equal(parsed.crcVectorsOk, true);
    assert.equal(parsed.snapshotParityOk, true);
    assert.equal(parsed.archipelagoSmokeOk, true);
    assert.equal(parsed.chronicleCursorOk, true, 'resume with the chronicle cursor keeps ring slots and aux_refs (3.7)');
    assert.equal(parsed.results.length, golden.seeds.length);

    // Verify mixEntropy() parity between JS and C++17 (T5.1)
    const cfg = await loadBalanceConfig();
    const jsMix = new SimEngine(cfg);
    jsMix.init(1001, 0x54430001);
    jsMix.mixEntropy(0xDEADBEEF);
    const jsMixHex = `0x${jsMix.runTicks(200).toString(16).toUpperCase().padStart(8, '0')}`;
    assert.equal(parsed.mixEntropyCrc32, jsMixHex, 'mixEntropy JS/C++ CRC32 mismatch');

    // Sea lanes (`history.md` 3.3): the same scripted two-island day in both engines.
    const sea = runSeaLaneScenario(cfg);
    for (const name of ['elder', 'young']) {
      const b = sea[name];
      const cpp = parsed.seaLanes[name];
      const crcHex = `0x${(b.engine.state.computeCrc32() >>> 0).toString(16).toUpperCase().padStart(8, '0')}`;
      const js = {
        tick: b.engine.state.getTick(),
        crc32: crcHex,
        packets: b.tape.filter((r) => r.packetBytes).length,
        catchUps: b.node.stats.catchUpCount,
        catchUpTicks: b.node.stats.catchUpTicksApplied,
        missionsSent: b.node.stats.missionsSent,
        beaconsReceived: b.node.stats.beaconsReceived,
        storms: b.node.stats.stormsTriggered,
        totalWritten: b.engine.events.totalWritten,
      };
      assert.deepEqual(cpp, js, `sea-lane ${name}: C++ vs JS`);
    }
    assert.ok(parsed.seaLanes.young.catchUps >= 1 && parsed.seaLanes.elder.missionsSent > 0, 'scenario exercises catch-up and missions');
    assert.ok(parsed.seaLanes.elder.storms >= 1 && parsed.seaLanes.young.storms >= 1, 'scenario exercises a storm and a reunion');

    for (let i = 0; i < golden.seeds.length; i++) {
      const exp = golden.seeds[i];
      const act = parsed.results[i];
      assert.equal(act.seed, exp.seed);
      assert.equal(act.ticks, exp.ticks);
      assert.equal(
        act.crc32,
        exp.crc32,
        `Seed ${exp.seed} CRC32 mismatch: C++ ${act.crc32} vs JS ${exp.crc32}`
      );
      assert.equal(act.crc32U32, exp.crc32U32);
      assert.equal(act.totalWritten, exp.totalWritten);
      assert.equal(act.annalsCount, exp.annalsCount);
      assert.equal(act.activeFactions, exp.activeFactions);
      assert.equal(act.eraId, exp.eraId);
      assert.equal(act.globalSeason, exp.globalSeason);
      assert.equal(act.worldAgeHr, exp.worldAgeHr);
    }
  } finally {
    await fs.rm(outExe, { force: true });
  }
});
