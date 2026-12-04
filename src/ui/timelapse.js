import { REGION_COUNT, FactionAliveFlags, EventType } from '../sim/constants.js';
import { SimEngine } from '../sim/engine.js';
import { TapeRecordType } from './cobs.js';
import { TapeReplay } from './tape_file.js';
import { computeSimMetrics } from './archive.js';

/**
 * Reconstruct tick-by-tick map snapshots deterministically from worldSeed + downloaded tape inputs
 * (`NOISE`, `ENV`, `PACKET`, `LONG_NIGHT`; see TapeReplay) for the Pocket Day Timelapse scrubber.
 */
export function buildTimelapseFrames({
  worldSeed,
  boardId = 0x54430001,
  targetTick,
  tapeRecords = [],
  balanceConfig,
  maxFrames = 60,
}) {
  if (!balanceConfig) {
    throw new Error('buildTimelapseFrames requires balanceConfig');
  }
  const endTick = Math.max(0, targetTick | 0);
  const engine = new SimEngine(balanceConfig);
  engine.init(worldSeed >>> 0, boardId >>> 0);

  // Also index significant events by tick window for frame captions
  const milestones = [];
  if (Array.isArray(tapeRecords)) {
    for (let i = 0; i < tapeRecords.length; i++) {
      const rec = tapeRecords[i];
      if (rec && rec.type === TapeRecordType.EVENT && rec.event && rec.event.salience >= 10) {
        milestones.push(rec.event);
      }
    }
  }

  const stride = Math.max(1, Math.ceil(Math.max(1, endTick) / Math.max(2, maxFrames - 1)));
  const frames = [];

  function captureFrame() {
    const owners = new Uint8Array(REGION_COUNT);
    for (let r = 0; r < REGION_COUNT; r++) {
      owners[r] = engine.state.getRegionOwnerId(r);
    }
    const factionColors = new Uint8Array(16);
    const factionFlags = new Uint8Array(16);
    for (let f = 0; f < 16; f++) {
      factionColors[f] = engine.state.getFactionColorHue(f);
      factionFlags[f] = engine.state.getFactionAliveFlags(f);
    }
    const m = computeSimMetrics(engine.state, engine.events);
    let hegemonFactionId = -1;
    for (let f = 0; f < 16; f++) {
      if ((factionFlags[f] & FactionAliveFlags.HEGEMON) !== 0) {
        hegemonFactionId = f;
        break;
      }
    }
    frames.push({
      tick: m.tick,
      day: m.day,
      eraId: m.eraId,
      seasonId: m.seasonId,
      activeFactions: m.activeFactions,
      warsActive: m.warsActive,
      hegemonSharePct: m.hegemonSharePct,
      hegemonFactionId,
      owners,
      factionColors,
      factionFlags,
    });
  }

  captureFrame();

  // Same order as the board lived it, sea lanes and Genesis catch-up included.
  const replay = new TapeReplay(engine, Array.isArray(tapeRecords) ? tapeRecords.filter(Boolean) : []);
  let nextFrameTick = stride;
  while (replay.tick < endTick) {
    const cur = replay.advanceOne();
    if (cur >= nextFrameTick || cur >= endTick) {
      captureFrame();
      nextFrameTick = (Math.floor(cur / stride) + 1) * stride;
    }
  }

  return {
    frames,
    finalState: engine.state,
    milestonesCount: milestones.length,
  };
}

/**
 * Lightweight WorldStateView-compatible wrapper for rendering a historical timelapse frame
 * through `renderIslandMap()` without mutating live driver state.
 */
export function createTimelapseStateProxy(baseStateView, frame) {
  return {
    getWorldSeed: () => baseStateView.getWorldSeed(),
    getTick: () => frame.tick,
    getEraId: () => frame.eraId,
    getGlobalSeason: () => frame.seasonId,
    getRegionOwnerId: (r) => frame.owners[r],
    getRegionBiomeFlags: (r) => baseStateView.getRegionBiomeFlags(r),
    getRegionCoordX: (r) => baseStateView.getRegionCoordX(r),
    getRegionCoordY: (r) => baseStateView.getRegionCoordY(r),
    getRegionPopulation: (r) => baseStateView.getRegionPopulation(r),
    getRegionPlagueLoad: (r) => baseStateView.getRegionPlagueLoad(r),
    getRegionResourceType: (r) => baseStateView.getRegionResourceType(r),
    getRegionUnrest: (r) => baseStateView.getRegionUnrest(r),
    getFactionAliveFlags: (f) => frame.factionFlags[f] ?? 0,
    getFactionColorHue: (f) => frame.factionColors[f] ?? 0,
    getFactionCapitalRegion: (f) => (frame.factionCapitals ? frame.factionCapitals[f] : baseStateView.getFactionCapitalRegion(f)),
    getFactionNameSeed: (f) => (frame.nameSeeds ? frame.nameSeeds[f] : baseStateView.getFactionNameSeed(f)),
    getFactionIdeology: (f) => baseStateView.getFactionIdeology(f),
  };
}
