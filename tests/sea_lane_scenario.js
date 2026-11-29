// A scripted two-island day, run the way firmware/main/main.cpp's sim_task runs a
// board (`history.md` 3.3). tests/cpp_parity_runner.cpp runs the identical scenario in
// C++ (run_sea_lane_scenario); the parity test compares the two.
import { SimEngine, ArchipelagoNode } from '../src/sim/index.js';
import { TapeRecordType } from '../src/ui/cobs.js';
import { BOARD_NODE_OPTIONS, CATCH_UP_CHUNK_TICKS } from '../src/ui/tape_file.js';

export const SCENARIO = Object.freeze({
  elder: { seed: 0xc0ffee01, boardId: 0xa3cd0e20 },
  young: { seed: 0x0badf00d, boardId: 0xd8cddd3c },
  aloneIterations: 1200, // the elder lives 10 hours before the young island appears
  pairedIterations: 900,
  apartIterations: 200, // out of range long enough for a sea-lane storm
  reunitedIterations: 300,
  noiseEvery: 12,
});

/**
 * One sim_task iteration: a pending catch-up runs a 50-tick chunk instead of a
 * regular tick; otherwise received packets, then noise, are recorded and applied,
 * then the world steps.
 */
export function boardIteration(b) {
  if (b.node.pendingCatchUpTicks > 0) {
    b.node.stepCatchUpChunk(CATCH_UP_CHUNK_TICKS);
    return;
  }
  const cur = b.engine.state.getTick();
  for (const bytes of b.radio.splice(0)) {
    b.tape.push({ type: TapeRecordType.PACKET, tick: cur, packetBytes: bytes });
    b.node.receivePacket(bytes);
  }
  if (cur % SCENARIO.noiseEvery === 0) {
    b.noise = (Math.imul(b.noise, 1664525) + 1013904223) >>> 0;
    b.tape.push({ type: TapeRecordType.NOISE, tick: cur, rfWord: b.noise });
    b.engine.mixEntropy(b.noise);
  }
  b.engine.step();
}

export function makeBoard(config, seed, boardId) {
  const engine = new SimEngine(config);
  engine.init(seed >>> 0, boardId >>> 0);
  const b = { seed: seed >>> 0, boardId: boardId >>> 0, engine, radio: [], tape: [], noise: seed >>> 0, peer: null };
  b.node = new ArchipelagoNode(engine, {
    ...BOARD_NODE_OPTIONS,
    transport: { send: (bytes) => b.peer?.radio.push(bytes) },
  });
  engine.attachArchipelago(b.node);
  return b;
}

export function runSeaLaneScenario(config) {
  const elder = makeBoard(config, SCENARIO.elder.seed, SCENARIO.elder.boardId);
  const young = makeBoard(config, SCENARIO.young.seed, SCENARIO.young.boardId);
  for (let i = 0; i < SCENARIO.aloneIterations; i++) boardIteration(elder);
  elder.peer = young;
  young.peer = elder;
  const both = (n) => {
    for (let i = 0; i < n; i++) {
      boardIteration(elder);
      boardIteration(young);
    }
  };
  both(SCENARIO.pairedIterations);
  elder.peer = null;
  young.peer = null;
  both(SCENARIO.apartIterations);
  elder.peer = young;
  young.peer = elder;
  both(SCENARIO.reunitedIterations);
  return { elder, young };
}
