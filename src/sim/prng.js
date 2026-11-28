/**
 * Deterministic PRNG: SplitMix32 seeder + Blackman & Vigna Xoshiro128++.
 * Pure 32-bit unsigned integer operations for bit-exact JS/C++ parity.
 */

export function rotl32(x, k) {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

/**
 * Single SplitMix32 mixing step.
 * @param {number} stateU32
 * @returns {number} Unsigned 32-bit mixed output
 */
export function splitMix32Step(stateU32) {
  let z = (stateU32 + 0x9E3779B9) >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x85EBCA6B) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xC2B2AE35) >>> 0;
  return (z ^ (z >>> 16)) >>> 0;
}

/**
 * Populate a 4-word Xoshiro128++ state from a 32-bit seed via SplitMix32.
 * Ensures the state is never all-zero (falls back to s0 = 0x9E3779B9).
 */
export function seedXoshiroFromU32(seed, outState) {
  let s = seed >>> 0;
  for (let i = 0; i < 4; i++) {
    outState[i] = splitMix32Step(s);
    s = (s + 0x9E3779B9) >>> 0;
  }
  if ((outState[0] | outState[1] | outState[2] | outState[3]) === 0) {
    outState[0] = 0x9E3779B9;
  }
  return outState;
}

export class Xoshiro128PP {
  constructor(seed = 1) {
    this.s = new Uint32Array(4);
    this.seedFromU32(seed);
  }

  seedFromU32(seed) {
    seedXoshiroFromU32(seed, this.s);
  }

  setState(s0, s1, s2, s3) {
    this.s[0] = s0 >>> 0;
    this.s[1] = s1 >>> 0;
    this.s[2] = s2 >>> 0;
    this.s[3] = s3 >>> 0;
    if ((this.s[0] | this.s[1] | this.s[2] | this.s[3]) === 0) {
      this.s[0] = 0x9E3779B9;
    }
  }

  getState(outUint32Array) {
    const out = outUint32Array ?? new Uint32Array(4);
    out[0] = this.s[0];
    out[1] = this.s[1];
    out[2] = this.s[2];
    out[3] = this.s[3];
    return out;
  }

  loadFromWorldState(worldStateView) {
    this.setState(
      worldStateView.getPrngState(0),
      worldStateView.getPrngState(1),
      worldStateView.getPrngState(2),
      worldStateView.getPrngState(3)
    );
  }

  saveToWorldState(worldStateView) {
    worldStateView.setPrngState(0, this.s[0]);
    worldStateView.setPrngState(1, this.s[1]);
    worldStateView.setPrngState(2, this.s[2]);
    worldStateView.setPrngState(3, this.s[3]);
  }

  nextU32() {
    const s = this.s;
    const s0 = s[0];
    let s1 = s[1];
    let s2 = s[2];
    let s3 = s[3];

    const result = (rotl32((s0 + s3) >>> 0, 7) + s0) >>> 0;
    const t = (s1 << 9) >>> 0;

    s2 = (s2 ^ s0) >>> 0;
    s3 = (s3 ^ s1) >>> 0;
    s1 = (s1 ^ s2) >>> 0;
    const nextS0 = (s0 ^ s3) >>> 0;

    s2 = (s2 ^ t) >>> 0;
    s3 = rotl32(s3, 11);

    s[0] = nextS0;
    s[1] = s1;
    s[2] = s2;
    s[3] = s3;

    return result;
  }

  /**
   * Unbiased uniform integer in [0, bound - 1] via Lemire/Java-style rejection sampling.
   */
  nextBounded(bound) {
    const b = bound >>> 0;
    if (b === 0) {
      throw new RangeError('nextBounded requires bound > 0');
    }
    if (b === 1) {
      return 0;
    }
    const threshold = (((-b) >>> 0) % b) >>> 0;
    for (;;) {
      const r = this.nextU32();
      if (r >= threshold) {
        return (r % b) >>> 0;
      }
    }
  }

  /**
   * Stir an external 32-bit entropy word into the PRNG state without breaking non-zero invariant.
   */
  mixEntropy(wordU32) {
    const w0 = splitMix32Step(wordU32 >>> 0);
    const w1 = splitMix32Step(((wordU32 >>> 0) + 0x9E3779B9) >>> 0);
    this.s[0] = (this.s[0] ^ w0) >>> 0;
    this.s[2] = (this.s[2] ^ w1) >>> 0;
    if ((this.s[0] | this.s[1] | this.s[2] | this.s[3]) === 0) {
      this.s[0] = 0x9E3779B9;
    }
    this.nextU32();
  }

  /**
   * Inclusive uniform signed integer in [min, max].
   */
  nextRange(min, max) {
    const lo = min | 0;
    const hi = max | 0;
    if (hi < lo) {
      throw new RangeError(`nextRange requires max >= min (got [${lo}, ${hi}])`);
    }
    const span = (hi - lo + 1) >>> 0;
    return (lo + this.nextBounded(span)) | 0;
  }
}
