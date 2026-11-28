/**
 * Browser- and Node-compatible balance.json config validator & loader.
 * Zero runtime dependencies.
 */

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function checkIntRange(errors, sectionName, obj, key, min, max) {
  const val = obj[key];
  if (typeof val !== 'number' || !Number.isInteger(val)) {
    errors.push(`${sectionName}.${key} must be an integer`);
    return;
  }
  if (val < min || val > max) {
    errors.push(`${sectionName}.${key} must be in [${min}, ${max}], got ${val}`);
  }
}

function checkFiniteRange(errors, sectionName, obj, key, min, max) {
  const val = obj[key];
  if (typeof val !== 'number' || !Number.isFinite(val)) {
    errors.push(`${sectionName}.${key} must be a finite number`);
    return;
  }
  if (val < min || val > max) {
    errors.push(`${sectionName}.${key} must be in [${min}, ${max}], got ${val}`);
  }
}

function deepFreeze(obj) {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }
  const keys = Object.keys(obj);
  for (let i = 0; i < keys.length; i++) {
    deepFreeze(obj[keys[i]]);
  }
  return Object.freeze(obj);
}

/**
 * Validate a parsed balance configuration object against Tiny Civilizations invariants.
 * @param {unknown} cfg
 * @returns {{ valid: boolean, errors: string[] }}
 */
export function validateBalanceConfig(cfg) {
  const errors = [];
  if (!isPlainObject(cfg)) {
    errors.push('config root must be a plain object');
    return { valid: false, errors };
  }

  const requiredSections = [
    'meta',
    'ai',
    'anti_stagnation',
    'asymmetric_scaling',
    'soak_invariants',
  ];

  for (let i = 0; i < requiredSections.length; i++) {
    const sec = requiredSections[i];
    if (!isPlainObject(cfg[sec])) {
      errors.push(`missing or invalid section "${sec}"`);
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  const { meta, ai, anti_stagnation: anti, asymmetric_scaling: asym, soak_invariants: soak } = cfg;

  // meta
  checkIntRange(errors, 'meta', meta, 'schema_version', 1, 0x7FFFFFFF);
  checkIntRange(errors, 'meta', meta, 'default_tick_seconds', 1, 0x7FFFFFFF);
  checkIntRange(errors, 'meta', meta, 'ticks_per_day', 1, 0x7FFFFFFF);
  checkIntRange(errors, 'meta', meta, 'num_regions', 48, 48);
  checkIntRange(errors, 'meta', meta, 'max_factions', 16, 16);

  // ai
  checkIntRange(errors, 'ai', ai, 'decision_pulse_ticks', 1, 0x7FFFFFFF);
  checkIntRange(errors, 'ai', ai, 'softmax_temp_min', 1, 0x7FFFFFFF);
  checkIntRange(errors, 'ai', ai, 'softmax_temp_base', 1, 0x7FFFFFFF);
  checkIntRange(errors, 'ai', ai, 'softmax_temp_max', 1, 0x7FFFFFFF);
  if (
    Number.isInteger(ai.softmax_temp_min) &&
    Number.isInteger(ai.softmax_temp_base) &&
    Number.isInteger(ai.softmax_temp_max)
  ) {
    if (ai.softmax_temp_min > ai.softmax_temp_base || ai.softmax_temp_base > ai.softmax_temp_max) {
      errors.push('ai.softmax_temp_min <= ai.softmax_temp_base <= ai.softmax_temp_max must hold');
    }
  }
  checkIntRange(errors, 'ai', ai, 'bandit_ewma_alpha_q8', 0, 256);
  checkIntRange(errors, 'ai', ai, 'action_cooldown_base', 0, 255);

  // anti_stagnation
  checkIntRange(errors, 'anti_stagnation', anti, 'politics_pulse_ticks', 1, 0x7FFFFFFF);
  checkIntRange(errors, 'anti_stagnation', anti, 'era_pulse_ticks', 1, 0x7FFFFFFF);
  checkIntRange(errors, 'anti_stagnation', anti, 'season_duration_ticks', 1, 0x7FFFFFFF);
  checkIntRange(errors, 'anti_stagnation', anti, 'governing_cap_base', 1, 48);
  checkIntRange(errors, 'anti_stagnation', anti, 'excess_region_loyalty_penalty', 0, 255);
  checkIntRange(errors, 'anti_stagnation', anti, 'hegemon_region_share_pct', 1, 100);
  checkIntRange(errors, 'anti_stagnation', anti, 'hegemon_ae_threshold', 0, 255);
  checkIntRange(errors, 'anti_stagnation', anti, 'hegemon_initial_lives', 1, 255);
  checkIntRange(errors, 'anti_stagnation', anti, 'partition_min_regions', 1, 48);
  checkIntRange(errors, 'anti_stagnation', anti, 'partition_max_legitimacy', 0, 255);
  checkIntRange(errors, 'anti_stagnation', anti, 'decadence_max_econ_penalty_pct', 0, 100);
  checkIntRange(errors, 'anti_stagnation', anti, 'decadence_max_combat_penalty_pct', 0, 100);
  checkIntRange(errors, 'anti_stagnation', anti, 'war_boredom_ticks', 1, 0x7FFFFFFF);
  checkIntRange(errors, 'anti_stagnation', anti, 'peace_boredom_ticks', 1, 0x7FFFFFFF);
  checkIntRange(errors, 'anti_stagnation', anti, 'post_war_truce_ticks', 0, 0x7FFFFFFF);
  checkIntRange(errors, 'anti_stagnation', anti, 'razed_resettlement_lockout_ticks', 0, 255);
  checkIntRange(errors, 'anti_stagnation', anti, 'recent_uprising_cooldown_ticks', 0, 255);
  checkIntRange(errors, 'anti_stagnation', anti, 'phoenix_min_factions', 1, 16);
  checkIntRange(errors, 'anti_stagnation', anti, 'axelrod_mutation_permille', 0, 1000);

  // asymmetric_scaling
  checkIntRange(errors, 'asymmetric_scaling', asym, 'home_turf_damage_bonus_pct', 0, 100);
  checkIntRange(errors, 'asymmetric_scaling', asym, 'reverse_engineering_quad_scale', 1, 0x7FFFFFFF);
  checkIntRange(errors, 'asymmetric_scaling', asym, 'ocean_attrition_pct', 0, 100);
  checkIntRange(errors, 'asymmetric_scaling', asym, 'missed_beacons_for_storm', 1, 255);

  // soak_invariants
  checkIntRange(errors, 'soak_invariants', soak, 'seeds', 1, 0x7FFFFFFF);
  checkIntRange(errors, 'soak_invariants', soak, 'ticks_per_seed', 1, 0x7FFFFFFF);
  checkIntRange(errors, 'soak_invariants', soak, 'min_factions_95pct_floor', 0, 16);
  checkIntRange(errors, 'soak_invariants', soak, 'max_megastate_share_pct', 1, 100);
  checkIntRange(errors, 'soak_invariants', soak, 'max_megastate_consecutive_ticks', 1, 0x7FFFFFFF);
  checkIntRange(errors, 'soak_invariants', soak, 'max_global_peace_consecutive_ticks', 1, 0x7FFFFFFF);
  checkFiniteRange(errors, 'soak_invariants', soak, 'min_events_per_tick', 0, 1000);
  checkFiniteRange(errors, 'soak_invariants', soak, 'max_events_per_tick', 0, 1000);
  if (
    typeof soak.min_events_per_tick === 'number' &&
    typeof soak.max_events_per_tick === 'number' &&
    Number.isFinite(soak.min_events_per_tick) &&
    Number.isFinite(soak.max_events_per_tick)
  ) {
    if (soak.max_events_per_tick <= 0) {
      errors.push('soak_invariants.max_events_per_tick must be > 0');
    }
    if (soak.min_events_per_tick > soak.max_events_per_tick) {
      errors.push('soak_invariants.min_events_per_tick must be <= soak_invariants.max_events_per_tick');
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Assert that a balance config is valid, throwing a descriptive Error if not.
 * @template T
 * @param {T} cfg
 * @returns {T}
 */
export function assertValidBalanceConfig(cfg) {
  const result = validateBalanceConfig(cfg);
  if (!result.valid) {
    throw new Error(`Invalid balance configuration: ${result.errors.join('; ')}`);
  }
  return cfg;
}

/**
 * Load, validate, and deep-freeze balance.json in Node.js or browser.
 * @param {string | URL} [pathOrUrl]
 * @returns {Promise<Readonly<Record<string, any>>>}
 */
export async function loadBalanceConfig(pathOrUrl = new URL('../../balance.json', import.meta.url)) {
  let rawText;
  const isNode =
    typeof process !== 'undefined' &&
    process.versions != null &&
    typeof process.versions.node === 'string';

  const isHttpUrl =
    (typeof pathOrUrl === 'string' && (pathOrUrl.startsWith('http://') || pathOrUrl.startsWith('https://'))) ||
    (pathOrUrl instanceof URL && (pathOrUrl.protocol === 'http:' || pathOrUrl.protocol === 'https:'));

  if (isNode && !isHttpUrl) {
    const { readFile } = await import('node:fs/promises');
    rawText = await readFile(pathOrUrl, 'utf8');
  } else {
    const res = await fetch(pathOrUrl);
    if (!res.ok) {
      throw new Error(`Failed to load balance config (${res.status} ${res.statusText})`);
    }
    rawText = await res.text();
  }

  const parsed = JSON.parse(rawText);
  assertValidBalanceConfig(parsed);
  return deepFreeze(parsed);
}
