import {
  REGION_COUNT,
  FACTION_COUNT,
  FactionAliveFlags,
} from '../sim/constants.js';
import { loadBalanceConfig, validateBalanceConfig } from '../sim/config.js';
import { SimEngine } from '../sim/engine.js';
import { ArchipelagoNode } from '../sim/archipelago.js';
import { computeMapDiff } from '../map/voronoi.js';
import { VirtualEspNow } from './virtual_espnow.js';

const TICKS_PER_DAY = 2880;
const HISTORY_RING_SLOTS = TICKS_PER_DAY + 1;
const MAX_TELEMETRY_SAMPLES = 240;
let _autoBoardCounter = 0;

function allocateDefaultBoardId() {
  _autoBoardCounter = (_autoBoardCounter + 1) >>> 0;
  if (
    typeof globalThis !== 'undefined' &&
    globalThis.crypto &&
    typeof globalThis.crypto.getRandomValues === 'function'
  ) {
    const arr = new Uint32Array(1);
    globalThis.crypto.getRandomValues(arr);
    return ((0x54430000 | (arr[0] & 0xFFFF)) >>> 0) || 0x54430001;
  }
  const mixed = (Date.now() ^ Math.imul(_autoBoardCounter, 2654435761)) >>> 0;
  return ((0x54430000 | (mixed & 0xFFFF)) >>> 0) || 0x54430001;
}

function deepCloneMutable(obj) {
  return JSON.parse(JSON.stringify(obj));
}

function defaultBalanceFallback() {
  return {
    meta: {
      schema_version: 1,
      default_tick_seconds: 30,
      ticks_per_day: 2880,
      num_regions: 48,
      max_factions: 16,
    },
    ai: {
      decision_pulse_ticks: 4,
      softmax_temp_min: 15,
      softmax_temp_base: 20,
      softmax_temp_max: 30,
      bandit_ewma_alpha_q8: 51,
      action_cooldown_base: 3,
    },
    anti_stagnation: {
      politics_pulse_ticks: 12,
      era_pulse_ticks: 120,
      season_duration_ticks: 400,
      governing_cap_base: 4,
      excess_region_loyalty_penalty: 20,
      hegemon_region_share_pct: 38,
      hegemon_ae_threshold: 50,
      hegemon_initial_lives: 3,
      partition_min_regions: 7,
      partition_max_legitimacy: 110,
      decadence_max_econ_penalty_pct: 66,
      decadence_max_combat_penalty_pct: 25,
      war_boredom_ticks: 40,
      peace_boredom_ticks: 60,
      post_war_truce_ticks: 40,
      razed_resettlement_lockout_ticks: 25,
      recent_uprising_cooldown_ticks: 48,
      phoenix_min_factions: 3,
      axelrod_mutation_permille: 12,
    },
    asymmetric_scaling: {
      home_turf_damage_bonus_pct: 10,
      reverse_engineering_quad_scale: 4,
      ocean_attrition_pct: 25,
      missed_beacons_for_storm: 3,
    },
    soak_invariants: {
      seeds: 100,
      ticks_per_seed: 20000,
      min_factions_95pct_floor: 3,
      max_megastate_share_pct: 75,
      max_megastate_consecutive_ticks: 500,
      max_global_peace_consecutive_ticks: 300,
      min_events_per_tick: 0.05,
      max_events_per_tick: 0.5,
    },
  };
}

/**
 * Abstract SimDriver interface shared by LocalSimDriver (Phase 2) and WebSerialDriver (Phase 4).
 */
export class SimDriver {
  constructor() {
    this._listeners = new Set();
    this.isRunning = false;
    this.speedMultiplier = 1;
    this.driverName = 'SimDriver';
    this.status = 'Uninitialized';
  }

  start() {
    throw new Error('SimDriver.start() must be implemented by subclass');
  }

  pause() {
    this.isRunning = false;
  }

  step(_ticks = 1) {
    throw new Error('SimDriver.step() must be implemented by subclass');
  }

  reset(_seed) {
    throw new Error('SimDriver.reset() must be implemented by subclass');
  }

  getStateView() {
    throw new Error('SimDriver.getStateView() must be implemented by subclass');
  }

  getEventPool() {
    throw new Error('SimDriver.getEventPool() must be implemented by subclass');
  }

  getBalanceConfig() {
    throw new Error('SimDriver.getBalanceConfig() must be implemented by subclass');
  }

  updateBalanceParam(_path, _value) {
    throw new Error('SimDriver.updateBalanceParam() must be implemented by subclass');
  }

  get24hMapDiff() {
    throw new Error('SimDriver.get24hMapDiff() must be implemented by subclass');
  }

  getTelemetryHistory() {
    throw new Error('SimDriver.getTelemetryHistory() must be implemented by subclass');
  }

  getArchipelagoStatus() {
    return {
      enabled: false,
      boardId: 0,
      peers: [],
      simStats: null,
      linkStats: null,
    };
  }

  subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  }

  _notify(reason = 'update') {
    for (const fn of this._listeners) {
      fn(this, reason);
    }
  }
}

/**
 * In-browser / Node.js local simulation driver wrapping SimEngine with a deep-cloned
 * balance config, 24h (2,880-tick) owner history ring, and live sparkline telemetry.
 */
export class LocalSimDriver extends SimDriver {
  constructor(options = {}) {
    super();
    this.driverName = 'LocalSimDriver';
    this.seed = (options.seed ?? 1337) >>> 0;
    this.boardId =
      options.boardId !== undefined
        ? (options.boardId >>> 0) || 0x54430001
        : allocateDefaultBoardId();
    this.ticksPerSec = options.ticksPerSec ?? 4;

    const baseCfg = options.config ?? defaultBalanceFallback();
    this._config = deepCloneMutable(baseCfg);
    this.engine = new SimEngine(this._config);

    // 24h circular owner_id snapshot ring (2881 slots x 48 bytes)
    this._ownerRing = new Uint8Array(HISTORY_RING_SLOTS * REGION_COUNT);
    this._prevOwnersScratch = new Uint8Array(REGION_COUNT);
    this._telemetry = {
      ticks: [],
      activeFactions: [],
      hegemonSharePct: [],
      eventsPerTick: [],
    };
    this._lastSampleTick = 0;
    this._lastSampleWritten = 0;
    this._timerId = null;

    this._archipelagoEnabled = false;
    this._archipelagoOptions = null;
    this._archipelagoTransport = null;
    this._archipelagoNode = null;
    this._archipelagoUnsub = null;

    if (options.autoInit !== false) {
      this.reset(this.seed);
    }
    this.status = 'Local simulation active';
  }

  /**
   * Async factory that loads balance.json, deep-clones it, and initializes the simulation.
   */
  static async create(options = {}) {
    let loadedConfig = options.config;
    if (!loadedConfig) {
      loadedConfig = await loadBalanceConfig(options.balanceUrl);
    }
    return new LocalSimDriver({ ...options, config: loadedConfig });
  }

  async loadRuntimeBalance(balanceUrl) {
    const frozenCfg = await loadBalanceConfig(balanceUrl);
    this._config = deepCloneMutable(frozenCfg);
    this.engine.config = this._config;
    this._notify('config');
    return this._config;
  }

  _recordOwnerSnapshot(tick) {
    const slot = tick % HISTORY_RING_SLOTS;
    const base = slot * REGION_COUNT;
    const state = this.engine.state;
    for (let r = 0; r < REGION_COUNT; r++) {
      this._ownerRing[base + r] = state.getRegionOwnerId(r);
    }
  }

  _recordTelemetrySample(force = false) {
    const state = this.engine.state;
    const events = this.engine.events;
    const tick = state.getTick();
    const dt = tick - this._lastSampleTick;
    if (!force && dt < 4) return;

    const activeFactions = state.getActiveFactions();
    let maxRegs = 0;
    for (let f = 0; f < FACTION_COUNT; f++) {
      if ((state.getFactionAliveFlags(f) & FactionAliveFlags.ALIVE) === 0) continue;
      const n = state.getFactionNumRegions(f);
      if (n > maxRegs) maxRegs = n;
    }
    const hegemonSharePct = Number(((maxRegs * 100) / REGION_COUNT).toFixed(1));
    const deltaEv = events.totalWritten - this._lastSampleWritten;
    const eventsPerTick = dt > 0 ? Number((deltaEv / dt).toFixed(3)) : 0;

    this._lastSampleTick = tick;
    this._lastSampleWritten = events.totalWritten;

    const t = this._telemetry;
    t.ticks.push(tick);
    t.activeFactions.push(activeFactions);
    t.hegemonSharePct.push(hegemonSharePct);
    t.eventsPerTick.push(eventsPerTick);

    if (t.ticks.length > MAX_TELEMETRY_SAMPLES) {
      t.ticks.shift();
      t.activeFactions.shift();
      t.hegemonSharePct.shift();
      t.eventsPerTick.shift();
    }
  }

  reset(seed = this.seed) {
    this.pause();
    this.seed = (seed >>> 0) || 1;
    this.engine.init(this.seed, this.boardId);
    this._ownerRing.fill(0xFF);
    this._recordOwnerSnapshot(0);

    this._telemetry.ticks.length = 0;
    this._telemetry.activeFactions.length = 0;
    this._telemetry.hegemonSharePct.length = 0;
    this._telemetry.eventsPerTick.length = 0;
    this._lastSampleTick = 0;
    this._lastSampleWritten = this.engine.events.totalWritten;
    this._recordTelemetrySample(true);

    if (this._archipelagoEnabled && this._archipelagoTransport) {
      const opts = this._archipelagoOptions ?? {};
      const node = new ArchipelagoNode(this.engine, {
        transport: this._archipelagoTransport,
        beaconInterval: opts.beaconInterval,
        missionInterval: opts.missionInterval,
        allowCatchUp: opts.allowCatchUp,
        maxCatchUpTicks: opts.maxCatchUpTicks,
        portsOpen: opts.portsOpen,
      });
      if (this._archipelagoUnsub) {
        this._archipelagoUnsub();
      }
      this._archipelagoNode = node;
      this._archipelagoUnsub = this._archipelagoTransport.onReceive((bytes) => {
        node.receivePacket(bytes);
        this._notify('archipelago_rx');
      });
      this.engine.attachArchipelago(node);
      node.sendBeacon();
    }

    this._notify('reset');
  }

  step(ticks = 1) {
    const count = Math.max(0, ticks | 0);
    for (let i = 0; i < count; i++) {
      this.engine.step();
      const tick = this.engine.state.getTick();
      this._recordOwnerSnapshot(tick);
      if (tick % 12 === 0 || count <= 4) {
        this._recordTelemetrySample(count === 1);
      }
    }
    if (count > 0) {
      this._notify('step');
    }
    return this.engine.state.getTick();
  }

  fastForward24h(options = {}) {
    const total = options.ticks ?? TICKS_PER_DAY;
    if (!options.chunked) {
      this.step(total);
      this._recordTelemetrySample(true);
      this._notify('fastForward');
      return {
        tick: this.engine.state.getTick(),
        mapDiff: this.get24hMapDiff(),
      };
    }

    const chunkSize = options.chunkSize ?? 120;
    let remaining = total;
    return new Promise((resolve) => {
      const pump = () => {
        const n = Math.min(chunkSize, remaining);
        for (let i = 0; i < n; i++) {
          this.engine.step();
          const tick = this.engine.state.getTick();
          this._recordOwnerSnapshot(tick);
          if (tick % 24 === 0) {
            this._recordTelemetrySample(true);
          }
        }
        remaining -= n;
        if (remaining > 0) {
          if (typeof options.onProgress === 'function') {
            options.onProgress((total - remaining) / total);
          }
          setTimeout(pump, 0);
        } else {
          this._recordTelemetrySample(true);
          this._notify('fastForward');
          resolve({
            tick: this.engine.state.getTick(),
            mapDiff: this.get24hMapDiff(),
          });
        }
      };
      setTimeout(pump, 0);
    });
  }

  setTicksPerSec(tps) {
    this.ticksPerSec = Math.max(1, Number(tps) || 1);
    if (this.isRunning) {
      this.pause();
      this.start();
    }
  }

  start() {
    if (this.isRunning) return;
    this.isRunning = true;
    this.status = `Running (${this.ticksPerSec} ticks/s)`;

    const intervalMs = Math.max(16, Math.round(1000 / Math.min(this.ticksPerSec, 60)));
    const stepsPerInterval = Math.max(1, Math.round((this.ticksPerSec * intervalMs) / 1000));

    this._timerId = setInterval(() => {
      if (!this.isRunning) return;
      this.step(stepsPerInterval);
    }, intervalMs);

    this._notify('start');
  }

  pause() {
    super.pause();
    if (this._timerId !== null) {
      clearInterval(this._timerId);
      this._timerId = null;
    }
    this.status = 'Paused';
    this._notify('pause');
  }

  getStateView() {
    return this.engine.state;
  }

  getEventPool() {
    return this.engine.events;
  }

  getBalanceConfig() {
    return this._config;
  }

  /**
   * Mutate a runtime balance parameter by dot-path (e.g. 'ai.softmax_temp_base')
   * without ever touching balance.json on disk.
   */
  updateBalanceParam(path, value) {
    const parts = String(path).split('.');
    if (parts.length !== 2) {
      throw new Error(`Expected "section.key" path, got "${path}"`);
    }
    const [sec, key] = parts;
    if (!this._config[sec] || !(key in this._config[sec])) {
      throw new Error(`Unknown balance parameter "${path}"`);
    }

    const prev = this._config[sec][key];
    const nextVal = typeof prev === 'number' && Number.isInteger(prev) ? Math.round(value) : Number(value);
    this._config[sec][key] = nextVal;

    // Keep softmax_temp_min <= base <= max valid if adjusted via slider
    if (sec === 'ai') {
      if (key === 'softmax_temp_min' && this._config.ai.softmax_temp_base < nextVal) {
        this._config.ai.softmax_temp_base = nextVal;
      }
      if (key === 'softmax_temp_max' && this._config.ai.softmax_temp_base > nextVal) {
        this._config.ai.softmax_temp_base = nextVal;
      }
      if (key === 'softmax_temp_base') {
        if (nextVal < this._config.ai.softmax_temp_min) {
          this._config.ai.softmax_temp_min = nextVal;
        }
        if (nextVal > this._config.ai.softmax_temp_max) {
          this._config.ai.softmax_temp_max = nextVal;
        }
      }
    }

    const check = validateBalanceConfig(this._config);
    if (!check.valid) {
      this._config[sec][key] = prev;
      throw new Error(`Invalid value for ${path}: ${check.errors.join('; ')}`);
    }

    this._notify('config');
    return this._config[sec][key];
  }

  get24hMapDiff() {
    const tick = this.engine.state.getTick();
    const refTick = tick >= TICKS_PER_DAY ? tick - TICKS_PER_DAY : 0;
    const slot = refTick % HISTORY_RING_SLOTS;
    const base = slot * REGION_COUNT;
    this._prevOwnersScratch.set(this._ownerRing.subarray(base, base + REGION_COUNT));
    return computeMapDiff(this._prevOwnersScratch, this.engine.state);
  }

  getTelemetryHistory() {
    return this._telemetry;
  }

  enableArchipelago(options = {}) {
    if (this._archipelagoEnabled) {
      this.disableArchipelago();
    }

    const transport = new VirtualEspNow({
      bus: options.bus ?? null,
      channelName: options.channelName ?? 'espciv-archipelago-v1',
      boardId: this.boardId,
      dropRate: options.dropRate ?? 0.03,
      minLatencyMs: options.minLatencyMs ?? 50,
      maxLatencyMs: options.maxLatencyMs ?? 300,
      rngSeed:
        options.rngSeed !== undefined
          ? options.rngSeed
          : ((this.seed ^ this.boardId) >>> 0) || 1,
      useBroadcastChannel: options.useBroadcastChannel ?? !options.bus,
    });

    const node = new ArchipelagoNode(this.engine, {
      transport,
      beaconInterval: options.beaconInterval,
      missionInterval: options.missionInterval,
      allowCatchUp: options.allowCatchUp,
      maxCatchUpTicks: options.maxCatchUpTicks,
      portsOpen: options.portsOpen,
    });

    this._archipelagoEnabled = true;
    this._archipelagoOptions = { ...options };
    this._archipelagoTransport = transport;
    this._archipelagoNode = node;
    this._archipelagoUnsub = transport.onReceive((bytes) => {
      node.receivePacket(bytes);
      this._notify('archipelago_rx');
    });

    this.engine.attachArchipelago(node);
    node.sendBeacon();
    this._notify('archipelago');
    return this.getArchipelagoStatus();
  }

  disableArchipelago() {
    this.engine.detachArchipelago();
    if (this._archipelagoUnsub) {
      this._archipelagoUnsub();
      this._archipelagoUnsub = null;
    }
    if (this._archipelagoTransport) {
      this._archipelagoTransport.close();
      this._archipelagoTransport = null;
    }
    this._archipelagoNode = null;
    this._archipelagoEnabled = false;
    this._archipelagoOptions = null;
    this._notify('archipelago');
  }

  getArchipelagoStatus() {
    if (!this._archipelagoEnabled || !this._archipelagoNode || !this._archipelagoTransport) {
      return {
        enabled: false,
        boardId: this.boardId,
        peers: [],
        simStats: null,
        linkStats: null,
      };
    }
    const interval = this._archipelagoNode.beaconInterval || 24;
    const peers = this._archipelagoNode.getPeers().map((p) => ({
      ...p,
      missedBeacons: Math.floor(p.ticksSinceLastRx / interval),
    }));
    return {
      enabled: true,
      boardId: this.boardId,
      peers,
      simStats: this._archipelagoNode.getStats(),
      linkStats: this._archipelagoTransport.getStats(),
    };
  }
}

/**
 * Phase 4 WebSerial COBS + CRC-16 Driver Stub.
 * Allows the UI driver switcher to preview hardware mode cleanly.
 */
export class WebSerialDriver extends SimDriver {
  constructor() {
    super();
    this.driverName = 'WebSerialDriver';
    this.status = 'WebSerial COBS/CRC-16 driver activates in Phase 4 (T4.3)';
  }

  isSupported() {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  async connect() {
    throw new Error(this.status);
  }

  start() {
    this._notify('status');
    return false;
  }

  pause() {
    super.pause();
  }

  step() {
    return 0;
  }

  reset() {
    this._notify('status');
  }

  getStateView() {
    return null;
  }

  getEventPool() {
    return null;
  }

  getBalanceConfig() {
    return null;
  }

  updateBalanceParam() {
    throw new Error(this.status);
  }

  get24hMapDiff() {
    return {
      flippedCount: 0,
      changes: [],
      changedMask: new Uint8Array(REGION_COUNT),
    };
  }

  getTelemetryHistory() {
    return {
      ticks: [],
      activeFactions: [],
      hegemonSharePct: [],
      eventsPerTick: [],
    };
  }
}
