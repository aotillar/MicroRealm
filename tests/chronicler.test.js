import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  REGION_COUNT,
  CauseTag,
  EventType,
  FactionAliveFlags,
  loadBalanceConfig,
  WorldStateView,
  HistEventPool,
  SimEngine,
} from '../src/sim/index.js';
import {
  buildIslandMesh,
  pointInPolygon,
  pickRegionAt,
  computeMapDiff,
} from '../src/map/voronoi.js';
import {
  StoryArchetype,
  extractEventsFromPool,
  siftMicrostories,
} from '../src/chronicler/sifter.js';
import {
  expandGrammar,
  createGazetteState,
  compileMorningGazette,
  formatGazetteText,
} from '../src/chronicler/gazette.js';
import { LocalSimDriver, WebSerialDriver } from '../src/ui/driver.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const BALANCE_JSON_PATH = path.join(ROOT_DIR, 'balance.json');

// ============================================================================
// 1. Centroid-Dual Voronoi Mesh & Map Diff (src/map/voronoi.js)
// ============================================================================
test('1. Centroid-dual Voronoi mesh: 48 closed cells, point-in-polygon, picking, rivers, and map diff', async () => {
  const config = await loadBalanceConfig();
  const engine = new SimEngine(config);

  for (const seed of [1001, 2026, 4242]) {
    engine.init(seed);
    const mesh = buildIslandMesh(engine.state);

    assert.equal(mesh.cells.length, REGION_COUNT, `seed ${seed}: expected 48 land cells`);
    assert.ok(mesh.dualEdges.length > 0, `seed ${seed}: expected non-empty dualEdges`);
    assert.ok(Array.isArray(mesh.rivers) && mesh.rivers.length >= 0);

    for (const cell of mesh.cells) {
      assert.ok(cell.polygon.length >= 3, `seed ${seed} cell ${cell.regionId} polygon < 3 vertices`);
      for (const pt of cell.polygon) {
        assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y), `seed ${seed} NaN/Inf polygon vertex`);
      }

      const rx = engine.state.getRegionCoordX(cell.regionId);
      const ry = engine.state.getRegionCoordY(cell.regionId);
      assert.equal(
        pointInPolygon(rx, ry, cell.polygon),
        true,
        `seed ${seed} region ${cell.regionId} seed (${rx},${ry}) not inside its own polygon`
      );
      assert.equal(
        pickRegionAt(mesh, rx, ry),
        cell.regionId,
        `seed ${seed} pickRegionAt(${rx},${ry}) mismatch`
      );
    }

    for (const river of mesh.rivers) {
      assert.ok(river.points.length >= 2);
      for (const pt of river.points) {
        assert.ok(Number.isFinite(pt.x) && Number.isFinite(pt.y));
      }
    }

    // Far ocean coordinates must return -1
    assert.equal(pickRegionAt(mesh, -500, -500), -1);
    assert.equal(pickRegionAt(mesh, 1500, 1500), -1);
  }

  // computeMapDiff before & after stepping
  engine.init(1001);
  const prevOwners = new Uint8Array(REGION_COUNT);
  for (let r = 0; r < REGION_COUNT; r++) {
    prevOwners[r] = engine.state.getRegionOwnerId(r);
  }

  const unchanged = computeMapDiff(prevOwners, engine.state);
  assert.equal(unchanged.flippedCount, 0);
  assert.equal(unchanged.changes.length, 0);

  engine.runTicks(2880);
  const after24h = computeMapDiff(prevOwners, engine.state);
  assert.ok(after24h.flippedCount > 0, 'expected at least 1 province flip over 2,880 ticks');
  assert.equal(after24h.changes.length, after24h.flippedCount);
  for (const ch of after24h.changes) {
    assert.notEqual(ch.prevOwner, ch.nextOwner);
    assert.equal(after24h.changedMask[ch.regionId], 1);
  }
});

// ============================================================================
// 2. Story Sifter: Real 24h Run & All 4 Microstory Archetypes (src/chronicler/sifter.js)
// ============================================================================
test('2a. Story Sifter over 2,880-tick SimEngine run: causal chains & inverse archive frequency', async () => {
  const config = await loadBalanceConfig();
  const engine = new SimEngine(config);
  engine.init(2026);
  engine.runTicks(2880);

  const events = extractEventsFromPool(engine.events, 0);
  assert.ok(events.length > 0, 'expected events after 2,880 ticks');

  const sifted = siftMicrostories(events, engine.state, engine.events);
  assert.ok(sifted.stories.length > 0, 'expected ranked stories');

  // Ranked descending by score
  for (let i = 1; i < sifted.stories.length; i++) {
    assert.ok(sifted.stories[i - 1].score >= sifted.stories[i].score);
  }

  // Verify causal chains have parent.tick <= child.tick and no cycles
  let verifiedNonEmptyChain = false;
  for (const st of sifted.stories) {
    assert.ok(st.unexpectedness >= 1);
    assert.ok(st.archiveFrequency >= 1);
    let childTick = st.event.tick;
    const seenSlots = new Set();
    if (st.event.slot !== undefined) seenSlots.add(st.event.slot);

    if (st.causalChain.length > 0) {
      verifiedNonEmptyChain = true;
    }
    for (const parent of st.causalChain) {
      assert.ok(parent.tick <= childTick, `causal chain tick inversion: ${parent.tick} > ${childTick}`);
      assert.equal(seenSlots.has(parent.slot), false, `cycle detected at slot ${parent.slot}`);
      seenSlots.add(parent.slot);
      childTick = parent.tick;
    }
  }
  assert.equal(verifiedNonEmptyChain, true, 'expected at least one story with a non-empty causal chain');

  // Verify inverse archive frequency weighting gives higher unexpectedness to rarer archetypes
  const rareStory = sifted.stories.reduce((a, b) => (a.archiveFrequency <= b.archiveFrequency ? a : b));
  const commonStory = sifted.stories.reduce((a, b) => (a.archiveFrequency >= b.archiveFrequency ? a : b));
  if (rareStory.archiveFrequency < commonStory.archiveFrequency) {
    assert.ok(rareStory.unexpectedness > commonStory.unexpectedness);
  }
});

test('2b. Story Sifter detects all 4 microstory archetypes (Betrayal, Vengeance, Pyrrhic Victory, Giant-Slayer)', () => {
  const state = new WorldStateView();
  state.reset();
  state.setWorldSeed(7777);

  // Set up factions: 0..5 alive with distinct sizes and exhaustion for Pyrrhic / Giant-Slayer
  for (let f = 0; f <= 5; f++) {
    state.setFactionAliveFlags(f, FactionAliveFlags.ALIVE);
    state.setFactionNumRegions(f, 4);
    state.setFactionManpower(f, 800);
    state.setFactionWarExhaustion(f, 10);
  }
  // Faction 4 is an exhausted victor; Faction 5 is a Hegemon giant with 20 provinces; Faction 3 is an underdog with 2
  state.setFactionWarExhaustion(4, 90);
  state.setFactionManpower(4, 150);
  state.setFactionNumRegions(3, 2);
  state.setFactionNumRegions(5, 20);
  state.setFactionAliveFlags(5, FactionAliveFlags.ALIVE | FactionAliveFlags.HEGEMON);

  const pool = new HistEventPool();
  // 1. Betrayal: Faction 0 & 1 sign peace at tick 100, then Faction 0 declares war on Faction 1 at tick 250
  const peaceSlot = pool.pushEvent(100, EventType.PEACE_SIGNED, 6, CauseTag.WAR_EXHAUSTION, 0, 1, 5, 0, 0, 0, 0);
  pool.pushEvent(250, EventType.WAR_DECLARED, 9, CauseTag.GOLD_GREED, 0, 1, 5, 0, 0, 0, peaceSlot);

  // 2. Vengeance: Faction 2 captures province from Faction 1 at tick 300, then Faction 1 strikes back at tick 450
  const aggSlot = pool.pushEvent(300, EventType.PROVINCE_CAPTURED, 8, CauseTag.BORDER_FEAR, 2, 1, 10, 0, 2000, 3, 0);
  pool.pushEvent(450, EventType.CAPITAL_SACKED, 12, CauseTag.GRUDGE, 1, 2, 11, 0, 3000, 150, aggSlot);

  // 3. Pyrrhic Victory: Faction 4 wins a costly Decisive Battle (magA >= 45, exhausted & low manpower)
  pool.pushEvent(600, EventType.DECISIVE_BATTLE, 8, CauseTag.RECENT_WIN_BIAS, 4, 2, 20, 0, 65, 10, 0);

  // 4. Giant-Slayer: Underdog Faction 3 (2 regions) defeats Hegemon Faction 5 (20 regions)
  pool.pushEvent(750, EventType.PROVINCE_CAPTURED, 9, CauseTag.HEGEMON_THREAT, 3, 5, 30, 0, 2500, 3, 0);

  const events = extractEventsFromPool(pool, 0);
  const sifted = siftMicrostories(events, state, pool);
  const archetypes = new Set(sifted.stories.map((s) => s.archetype));

  assert.equal(archetypes.has(StoryArchetype.BETRAYAL), true, 'missing Betrayal archetype');
  assert.equal(archetypes.has(StoryArchetype.VENGEANCE), true, 'missing Vengeance archetype');
  assert.equal(archetypes.has(StoryArchetype.PYRRHIC_VICTORY), true, 'missing Pyrrhic Victory archetype');
  assert.equal(archetypes.has(StoryArchetype.GIANT_SLAYER), true, 'missing Giant-Slayer archetype');
});

// ============================================================================
// 3. Morning Gazette Compilation & Template Cooldowns (src/chronicler/gazette.js)
// ============================================================================
test('3. Morning Gazette compiles 3 consecutive 24h editions cleanly with working template cooldowns', async () => {
  const config = await loadBalanceConfig();
  const engine = new SimEngine(config);
  engine.init(4242);

  const gazetteState = createGazetteState();
  const editions = [];

  for (let day = 1; day <= 3; day++) {
    const prevOwners = new Uint8Array(REGION_COUNT);
    for (let r = 0; r < REGION_COUNT; r++) {
      prevOwners[r] = engine.state.getRegionOwnerId(r);
    }

    engine.runTicks(2880);
    const mapDiff = computeMapDiff(prevOwners, engine.state);
    const edition = compileMorningGazette(engine.state, engine.events, {
      gazetteState,
      mapDiff,
    });
    editions.push(edition);

    assert.equal(edition.editionNumber, day);
    assert.equal(edition.tick, day * 2880);
    assert.ok(edition.headline.length > 0);
    assert.ok(edition.subhead.length > 0);
    assert.ok(edition.leadStory.length > 0);
    assert.equal(edition.regionalBriefs.length, 3);
    assert.ok(edition.powerRankings.length > 0);
    assert.ok(Array.isArray(edition.relicsAndLandmarks));
    assert.ok(edition.relicsAndLandmarks.length > 0, `day ${day}: expected relicsAndLandmarks`);

    // Regional briefs within an edition cover 3 distinct provinces and 3 distinct slot template IDs
    const briefRegionIds = new Set(edition.regionalBriefs.map((b) => b.regionId));
    assert.equal(briefRegionIds.size, 3);

    const briefArchetypes = new Set(edition.regionalBriefs.map((b) => b.archetype));
    assert.ok(
      briefArchetypes.size >= 2,
      `day ${day}: expected diverse archetypes across regional briefs, got ${edition.regionalBriefs.map((b) => b.archetype).join(', ')}`
    );
    assert.equal(
      edition.regionalBriefs.every((b) => b.archetype === 'Relic Forged'),
      false,
      `day ${day}: regional briefs must not all be Relic Forged`
    );

    const briefTemplateIds = edition.usedTemplates.filter((t) =>
      /^brief_(slot_\d+:briefLine|syn_\d+:dispatch)#\d+$/.test(t)
    );
    assert.equal(briefTemplateIds.length, 3);
    assert.equal(new Set(briefTemplateIds).size, 3);

    const formatted = formatGazetteText(edition);
    assert.equal(/#[^#]*#/.test(formatted), false, `unexpanded Tracery token in edition ${day}`);
    assert.equal(/\bundefined\b/i.test(formatted), false, `"undefined" in edition ${day}`);
    assert.equal(/\bNaN\b/.test(formatted), false, `"NaN" in edition ${day}`);
  }

  // Consecutive editions do not repeat the same headline template ID
  const getHeadlineId = (ed) =>
    ed.usedTemplates.find((t) => /^lead_.*:headline#\d+$/.test(t));

  const hl1 = getHeadlineId(editions[0]);
  const hl2 = getHeadlineId(editions[1]);
  const hl3 = getHeadlineId(editions[2]);
  assert.ok(hl1 && hl2 && hl3);
  assert.notEqual(hl1, hl2);
  assert.notEqual(hl2, hl3);

  // Verify expandGrammar cooldown mechanism directly prevents back-to-back index reuse
  const cooldowns = { _lastUsed: [] };
  const g = {
    headline: ['Alpha #x#', 'Beta #x#', 'Gamma #x#', 'Delta #x#'],
    x: ['One', 'Two'],
  };
  const pickedIds = [];
  for (let i = 0; i < 4; i++) {
    cooldowns._lastUsed = [];
    expandGrammar(g, 'headline', 100 + i, cooldowns, 'test_hl');
    const hlTag = cooldowns._lastUsed.find((t) => t.startsWith('test_hl:headline#'));
    pickedIds.push(hlTag);
  }
  assert.equal(new Set(pickedIds).size, 4, 'cooldown should prevent repeating any of the 4 templates in 4 draws');
});

// ============================================================================
// 4. LocalSimDriver & WebSerialDriver Abstraction (src/ui/driver.js)
// ============================================================================
test('4. LocalSimDriver steps 24h, tracks map diff & telemetry, and clones config safely', async () => {
  const diskBefore = fs.readFileSync(BALANCE_JSON_PATH, 'utf8');
  const driver = await LocalSimDriver.create({ seed: 1001 });

  assert.equal(driver.driverName, 'LocalSimDriver');
  assert.ok(driver.getStateView() instanceof WorldStateView);
  assert.ok(driver.getEventPool() instanceof HistEventPool);

  const ffResult = driver.fastForward24h();
  assert.equal(ffResult.tick, 2880);
  assert.equal(driver.getStateView().getTick(), 2880);
  assert.ok(ffResult.mapDiff.flippedCount >= 0);
  assert.equal(ffResult.mapDiff.changes.length, ffResult.mapDiff.flippedCount);

  const tel = driver.getTelemetryHistory();
  assert.ok(tel.ticks.length > 0);
  assert.equal(tel.activeFactions.length, tel.ticks.length);
  assert.equal(tel.hegemonSharePct.length, tel.ticks.length);
  assert.equal(tel.eventsPerTick.length, tel.ticks.length);

  // Mutating runtime balance param updates runtime config without altering balance.json on disk
  const origTemp = driver.getBalanceConfig().ai.softmax_temp_base;
  const newTemp = origTemp === 25 ? 24 : 25;
  const updated = driver.updateBalanceParam('ai.softmax_temp_base', newTemp);
  assert.equal(updated, newTemp);
  assert.equal(driver.getBalanceConfig().ai.softmax_temp_base, newTemp);
  assert.equal(driver.engine.config.ai.softmax_temp_base, newTemp);

  const diskAfter = fs.readFileSync(BALANCE_JSON_PATH, 'utf8');
  assert.equal(diskAfter, diskBefore, 'balance.json on disk must never be mutated');

  // Stepping via step() advances tick cleanly
  const nextTick = driver.step(10);
  assert.equal(nextTick, 2890);

  // WebSerialDriver exposes shared SimDriver interface cleanly
  const serial = new WebSerialDriver();
  assert.equal(serial.driverName, 'WebSerialDriver');
  for (const method of [
    'start',
    'pause',
    'step',
    'reset',
    'getStateView',
    'getEventPool',
    'getBalanceConfig',
    'updateBalanceParam',
    'get24hMapDiff',
    'getTelemetryHistory',
    'subscribe',
  ]) {
    assert.equal(typeof serial[method], 'function', `WebSerialDriver missing ${method}()`);
  }
  assert.throws(() => serial.updateBalanceParam('ai.softmax_temp_base', 20));
});
