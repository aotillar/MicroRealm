import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  REGION_COUNT,
  FACTION_COUNT,
  PORTAL_UNPAIRED,
  EventType,
  DiplomacyTruceFlags,
  LandmarkKind,
  RegionBiomeFlags,
  FactionAliveFlags,
  loadBalanceConfig,
  WorldStateView,
  Xoshiro128PP,
  generateWorld,
  SimEngine,
} from '../src/sim/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const GOLDEN_SEEDS_PATH = path.join(ROOT_DIR, 'scripts', 'soak', 'golden_seeds.json');

function bfsReachableCount(state) {
  const visited = new Uint8Array(REGION_COUNT);
  const queue = [0];
  visited[0] = 1;
  let head = 0;
  while (head < queue.length) {
    const u = queue[head++];
    for (let v = 0; v < REGION_COUNT; v++) {
      if (!visited[v] && state.hasRegionNeighbor(u, v)) {
        visited[v] = 1;
        queue.push(v);
      }
    }
  }
  return queue.length;
}

test('1. Worldgen invariants: coords, symmetric Gabriel graph, 100% connectivity, portals, factions, CRC32', async () => {
  const config = await loadBalanceConfig();
  const state = new WorldStateView();
  const prng = new Xoshiro128PP(1);

  for (const seed of [1, 42, 1001, 2026, 4242, 7777, 9001]) {
    generateWorld(state, prng, config, seed);

    assert.equal(state.verifyCrc32(), true, `seed ${seed}: initial CRC32 invalid`);
    assert.equal(state.getWorldSeed(), seed >>> 0);
    assert.equal(state.getTick(), 0);

    let coastCount = 0;
    let portalCount = 0;

    for (let u = 0; u < REGION_COUNT; u++) {
      const x = state.getRegionCoordX(u);
      const y = state.getRegionCoordY(u);
      assert.ok(x >= 0 && x <= 1000 && x >= 75 && x <= 925, `seed ${seed} region ${u} coord_x=${x}`);
      assert.ok(y >= 0 && y <= 1000 && y >= 75 && y <= 925, `seed ${seed} region ${u} coord_y=${y}`);

      assert.equal(state.hasRegionNeighbor(u, u), false, `seed ${seed} region ${u} self-loop`);
      for (let v = 0; v < REGION_COUNT; v++) {
        assert.equal(
          state.hasRegionNeighbor(u, v),
          state.hasRegionNeighbor(v, u),
          `seed ${seed}: asymmetric edge (${u}, ${v})`
        );
      }

      const bf = state.getRegionBiomeFlags(u);
      if ((bf & RegionBiomeFlags.COAST) !== 0) {
        coastCount++;
      }
      if ((bf & RegionBiomeFlags.PORTAL) !== 0) {
        portalCount++;
        assert.notEqual(bf & RegionBiomeFlags.COAST, 0, `seed ${seed} portal ${u} must be coastal`);
        assert.equal(state.getRegionPortalPeerIdx(u), PORTAL_UNPAIRED);
      }

      for (let axis = 0; axis < 4; axis++) {
        const c = state.getRegionCulture(u, axis);
        assert.ok(c >= 0 && c <= 7, `seed ${seed} region ${u} culture[${axis}]=${c}`);
      }
    }

    assert.equal(bfsReachableCount(state), REGION_COUNT, `seed ${seed}: graph not fully connected`);
    assert.ok(coastCount >= 24, `seed ${seed}: expected >=24 coastal regions, got ${coastCount}`);
    assert.ok(portalCount >= 4 && portalCount <= 6, `seed ${seed}: expected 4..6 portals, got ${portalCount}`);

    const activeFactions = state.getActiveFactions();
    assert.ok(activeFactions >= 6 && activeFactions <= 10, `seed ${seed}: activeFactions=${activeFactions}`);

    let countedAlive = 0;
    for (let f = 0; f < FACTION_COUNT; f++) {
      const flags = state.getFactionAliveFlags(f);
      if ((flags & FactionAliveFlags.ALIVE) === 0) continue;
      countedAlive++;
      const cap = state.getFactionCapitalRegion(f);
      assert.ok(cap >= 0 && cap < REGION_COUNT, `seed ${seed} faction ${f} invalid capital ${cap}`);
      assert.equal(state.getRegionOwnerId(cap), f, `seed ${seed} faction ${f} does not own capital ${cap}`);
      assert.ok(state.getFactionNumRegions(f) >= 1);

      for (let t = 0; t < 8; t++) {
        const tr = state.getFactionTrait(f, t);
        assert.ok(tr >= -80 && tr <= 80, `seed ${seed} faction ${f} trait[${t}]=${tr}`);
      }
      for (let axis = 0; axis < 4; axis++) {
        const fc = state.getFactionCulture(f, axis);
        assert.ok(fc >= 0 && fc <= 7, `seed ${seed} faction ${f} culture[${axis}]=${fc}`);
      }
    }
    assert.equal(countedAlive, activeFactions);
  }
});

test('2. Bit-exact determinism across two independent SimEngine instances over 2,000 ticks', async () => {
  const config = await loadBalanceConfig();
  const engineA = new SimEngine(config);
  const engineB = new SimEngine(config);

  engineA.init(2026);
  engineB.init(2026);

  const crcA = engineA.runTicks(2000);
  const crcB = engineB.runTicks(2000);

  assert.equal(crcA, crcB);
  assert.equal(engineA.state.verifyCrc32(), true);
  assert.equal(engineB.state.verifyCrc32(), true);
  assert.deepEqual(engineA.state.bytes, engineB.state.bytes);

  assert.equal(engineA.events.totalWritten, engineB.events.totalWritten);
  assert.equal(engineA.events.annalsCount, engineB.events.annalsCount);
  assert.equal(engineA.events.rollingHead, engineB.events.rollingHead);
  assert.equal(engineA.events.rollingCount, engineB.events.rollingCount);
  assert.deepEqual(engineA.events.bytes, engineB.events.bytes);
});

test('3. Snapshot save/resume bit-exactness (500 + 500 ticks == 1,000 continuous ticks)', async () => {
  const config = await loadBalanceConfig();
  const continuous = new SimEngine(config);
  continuous.init(4242);
  const continuousCrc = continuous.runTicks(1000);

  const part1 = new SimEngine(config);
  part1.init(4242);
  part1.runTicks(500);

  const snapshotBuffer = part1.state.buffer.slice(0);
  const resumed = new SimEngine(config);
  resumed.loadState(snapshotBuffer);
  const resumedCrc = resumed.runTicks(500);

  assert.equal(resumedCrc, continuousCrc);
  assert.equal(resumed.state.getTick(), 1000);
  assert.deepEqual(resumed.state.bytes, continuous.state.bytes);
});

test('4. Golden Replay Seed CRC32 parity at 10,000 ticks against golden_seeds.json', async () => {
  const config = await loadBalanceConfig();
  const goldenRaw = fs.readFileSync(GOLDEN_SEEDS_PATH, 'utf8');
  const golden = JSON.parse(goldenRaw);

  assert.equal(golden.ticks, 10000);
  assert.equal(golden.seeds.length, 5);
  assert.deepEqual(
    golden.seeds.map((s) => s.seed),
    [1001, 2026, 4242, 7777, 9001]
  );

  const engine = new SimEngine(config);
  for (const entry of golden.seeds) {
    engine.init(entry.seed);
    const crc = engine.runTicks(entry.ticks);
    const crcHex = `0x${crc.toString(16).toUpperCase().padStart(8, '0')}`;

    assert.equal(crcHex, entry.crc32, `seed ${entry.seed} hex CRC32 mismatch`);
    assert.equal(crc >>> 0, entry.crc32U32, `seed ${entry.seed} numeric CRC32 mismatch`);
    assert.equal(engine.events.totalWritten, entry.totalWritten, `seed ${entry.seed} totalWritten mismatch`);
    assert.equal(engine.events.annalsCount, entry.annalsCount, `seed ${entry.seed} annalsCount mismatch`);
    assert.equal(engine.state.getActiveFactions(), entry.activeFactions, `seed ${entry.seed} activeFactions mismatch`);
    assert.equal(engine.state.getEraId(), entry.eraId, `seed ${entry.seed} eraId mismatch`);
    assert.equal(engine.state.getGlobalSeason(), entry.globalSeason, `seed ${entry.seed} globalSeason mismatch`);
  }
});

test('5. mixEntropy stirs external hardware entropy deterministically without zeroing PRNG', async () => {
  const config = await loadBalanceConfig();
  const base = new SimEngine(config);
  const stirredA = new SimEngine(config);
  const stirredB = new SimEngine(config);

  base.init(1337);
  stirredA.init(1337);
  stirredB.init(1337);

  stirredA.mixEntropy(0xCAFEBABE);
  stirredB.mixEntropy(0xCAFEBABE);

  const crcBase = base.runTicks(250);
  const crcA = stirredA.runTicks(250);
  const crcB = stirredB.runTicks(250);

  assert.equal(crcA, crcB);
  assert.notEqual(crcA, crcBase);

  const prng = new Xoshiro128PP(1);
  prng.setState(0, 0, 0, 0);
  prng.mixEntropy(0);
  const s = prng.getState();
  assert.notEqual((s[0] | s[1] | s[2] | s[3]) >>> 0, 0);
});

test('6. Pocket simulation: 6-8 starting realms, bilateral war clock, landmarks, and temp bias', async () => {
  const config = await loadBalanceConfig();
  const engine = new SimEngine(config);

  for (const seed of [1001, 1337, 2026]) {
    engine.init(seed);
    const startAlive = engine.state.getActiveFactions();
    assert.ok(startAlive >= 6 && startAlive <= 8, `seed ${seed}: expected 6..8 starting realms, got ${startAlive}`);
  }

  engine.init(2026);
  // Set temp delta & verify clamped/stored without breaking determinism
  engine.setExternalTempDelta(8);
  assert.equal(engine.state.getTempDeltaC(), 8);

  // Force an AT_WAR pair and verify TRUCE_MASK counts up hours instead of decaying
  let a = -1;
  let b = -1;
  for (let f = 0; f < FACTION_COUNT; f++) {
    if ((engine.state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) !== 0) {
      if (a < 0) a = f;
      else if (b < 0) {
        b = f;
        break;
      }
    }
  }
  engine.state.setDiplomacyTruceFlags(a, b, DiplomacyTruceFlags.AT_WAR);
  engine.state.setDiplomacyTruceFlags(b, a, DiplomacyTruceFlags.AT_WAR);
  engine.runTicks(240); // 2 sim hours
  const flagsAb = engine.state.getDiplomacyTruceFlags(a, b);
  if ((flagsAb & DiplomacyTruceFlags.AT_WAR) !== 0) {
    assert.ok((flagsAb & DiplomacyTruceFlags.TRUCE_MASK) >= 1, 'bilateral war age should advance while AT_WAR');
  }

  // Run 2,880 ticks (1 simulated day) and verify landmark & equilibrium bounds
  engine.runTicks(2880);
  const alive1d = engine.state.getActiveFactions();
  assert.ok(alive1d >= 4 && alive1d <= 12, `expected balanced realm count after 1d, got ${alive1d}`);

  let foundedCount = 0;
  for (let slot = 0; slot < 4; slot++) {
    if (engine.state.getLandmarkKind(slot) !== LandmarkKind.NONE) {
      foundedCount++;
    }
  }
  assert.ok(foundedCount >= 1, 'expected at least 1 persistent WorldLandmark within 1 simulated day');
});
