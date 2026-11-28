/**
 * 256-byte ROM-ready integer Boltzmann Softmax LUT: round(255 * exp(-x / 32)), x in 0..255.
 * Zero floating-point math and zero heap allocations.
 */

export const SOFTMAX_LUT_SHIFT = 5;
export const SOFTMAX_LUT_SCALE = 32;

export const EXP_LUT = new Uint8Array([
  255, 247, 240, 232, 225, 218, 211, 205, 199, 192, 187, 181, 175, 170, 165, 160,
  155, 150, 145, 141, 136, 132, 128, 124, 120, 117, 113, 110, 106, 103, 100, 97,
  94, 91, 88, 85, 83, 80, 78, 75, 73, 71, 69, 67, 64, 62, 61, 59,
  57, 55, 53, 52, 50, 49, 47, 46, 44, 43, 42, 40, 39, 38, 37, 36,
  35, 33, 32, 31, 30, 30, 29, 28, 27, 26, 25, 24, 24, 23, 22, 22,
  21, 20, 20, 19, 18, 18, 17, 17, 16, 16, 15, 15, 14, 14, 14, 13,
  13, 12, 12, 12, 11, 11, 11, 10, 10, 10, 9, 9, 9, 8, 8, 8,
  8, 7, 7, 7, 7, 7, 6, 6, 6, 6, 6, 5, 5, 5, 5, 5,
  5, 5, 4, 4, 4, 4, 4, 4, 4, 4, 3, 3, 3, 3, 3, 3,
  3, 3, 3, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2, 2,
  2, 2, 2, 2, 2, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
  1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1,
  1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
]);

/**
 * Compute integer Boltzmann weight in [0, 255] from score deficit (maxScore - score).
 */
export function softmaxWeightFromDelta(delta, temp) {
  const d = delta | 0;
  if (d <= 0) {
    return 255;
  }
  const t = temp < 1 ? 1 : (temp | 0);
  if (d >= (t << 3)) {
    return EXP_LUT[255];
  }
  const idx = ((d << SOFTMAX_LUT_SHIFT) / t) | 0;
  return EXP_LUT[idx > 255 ? 255 : idx];
}

/**
 * Populate outWeights[0..scores.length-1] with integer Boltzmann weights.
 * Arms with bit i set in vetoMask receive weight 0.
 * Returns total weight across all unvetoed arms (0 if all vetoed).
 */
export function computeSoftmaxWeights(scores, vetoMask, temp, outWeights) {
  const n = scores.length | 0;
  const mask = vetoMask | 0;
  let maxScore = -2147483648;
  let hasUnvetoed = false;

  for (let i = 0; i < n; i++) {
    if ((mask & (1 << i)) !== 0) {
      continue;
    }
    const s = scores[i] | 0;
    if (!hasUnvetoed || s > maxScore) {
      maxScore = s;
      hasUnvetoed = true;
    }
  }

  if (!hasUnvetoed) {
    for (let i = 0; i < n; i++) {
      outWeights[i] = 0;
    }
    return 0;
  }

  let totalWeight = 0;
  for (let i = 0; i < n; i++) {
    if ((mask & (1 << i)) !== 0) {
      outWeights[i] = 0;
    } else {
      const w = softmaxWeightFromDelta((maxScore - (scores[i] | 0)) | 0, temp);
      outWeights[i] = w;
      totalWeight = (totalWeight + w) | 0;
    }
  }
  return totalWeight;
}

/**
 * Sample an action index from integer scores using Boltzmann Softmax + Xoshiro128++.
 * Zero heap allocations; returns -1 if all arms are vetoed.
 */
export function sampleSoftmax(scores, vetoMask, temp, prng) {
  const n = scores.length | 0;
  const mask = vetoMask | 0;
  let maxScore = -2147483648;
  let hasUnvetoed = false;

  for (let i = 0; i < n; i++) {
    if ((mask & (1 << i)) !== 0) {
      continue;
    }
    const s = scores[i] | 0;
    if (!hasUnvetoed || s > maxScore) {
      maxScore = s;
      hasUnvetoed = true;
    }
  }

  if (!hasUnvetoed) {
    return -1;
  }

  let totalWeight = 0;
  for (let i = 0; i < n; i++) {
    if ((mask & (1 << i)) === 0) {
      totalWeight = (totalWeight + softmaxWeightFromDelta((maxScore - (scores[i] | 0)) | 0, temp)) | 0;
    }
  }

  if (totalWeight <= 0) {
    return -1;
  }

  const target = prng.nextBounded(totalWeight);
  let acc = 0;
  for (let i = 0; i < n; i++) {
    if ((mask & (1 << i)) !== 0) {
      continue;
    }
    acc = (acc + softmaxWeightFromDelta((maxScore - (scores[i] | 0)) | 0, temp)) | 0;
    if (target < acc) {
      return i;
    }
  }

  return -1;
}
