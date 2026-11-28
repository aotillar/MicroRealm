/**
 * Pure integer saturating arithmetic and CRC-32 / CRC-16-CCITT routines.
 * Zero floating-point math, zero heap allocations in functions.
 */

// Precomputed IEEE 802.3 CRC-32 lookup table (reflected poly 0xEDB88320).
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i >>> 0;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? (0xEDB88320 ^ (c >>> 1)) >>> 0 : (c >>> 1);
  }
  CRC32_TABLE[i] = c >>> 0;
}

// Precomputed CRC-16-CCITT-FALSE lookup table (poly 0x1021, no reflection).
const CRC16_TABLE = new Uint16Array(256);
for (let i = 0; i < 256; i++) {
  let c = (i << 8) & 0xFFFF;
  for (let k = 0; k < 8; k++) {
    c = (c & 0x8000) !== 0 ? (((c << 1) ^ 0x1021) & 0xFFFF) : ((c << 1) & 0xFFFF);
  }
  CRC16_TABLE[i] = c;
}

export function clampInt(v, min, max) {
  const n = v | 0;
  const lo = min | 0;
  const hi = max | 0;
  return n < lo ? lo : (n > hi ? hi : n);
}

export function clampU8(v) {
  const n = v | 0;
  return n <= 0 ? 0 : (n >= 255 ? 255 : n);
}

export function clampU16(v) {
  const n = v | 0;
  return n <= 0 ? 0 : (n >= 65535 ? 65535 : n);
}

export function clampI8(v) {
  const n = v | 0;
  return n <= -128 ? -128 : (n >= 127 ? 127 : n);
}

export function clampI16(v) {
  const n = v | 0;
  return n <= -32768 ? -32768 : (n >= 32767 ? 32767 : n);
}

export function satAddU8(a, b) {
  const r = (a | 0) + (b | 0);
  return r <= 0 ? 0 : (r >= 255 ? 255 : r);
}

export function satSubU8(a, b) {
  const r = (a | 0) - (b | 0);
  return r <= 0 ? 0 : (r >= 255 ? 255 : r);
}

export function satAddU16(a, b) {
  const r = (a | 0) + (b | 0);
  return r <= 0 ? 0 : (r >= 65535 ? 65535 : r);
}

export function satSubU16(a, b) {
  const r = (a | 0) - (b | 0);
  return r <= 0 ? 0 : (r >= 65535 ? 65535 : r);
}

export function satAddI8(a, b) {
  const r = (a | 0) + (b | 0);
  return r <= -128 ? -128 : (r >= 127 ? 127 : r);
}

export function satSubI8(a, b) {
  const r = (a | 0) - (b | 0);
  return r <= -128 ? -128 : (r >= 127 ? 127 : r);
}

export function satAddI16(a, b) {
  const r = (a | 0) + (b | 0);
  return r <= -32768 ? -32768 : (r >= 32767 ? 32767 : r);
}

export function satSubI16(a, b) {
  const r = (a | 0) - (b | 0);
  return r <= -32768 ? -32768 : (r >= 32767 ? 32767 : r);
}

/**
 * Standard IEEE 802.3 CRC-32 (unsigned uint32).
 * Check vector: "123456789" -> 0xCBF43926.
 */
export function crc32(bytes, offset = 0, length = bytes.length - offset) {
  let crc = 0xFFFFFFFF;
  const start = offset | 0;
  const end = (start + (length | 0)) | 0;
  for (let i = start; i < end; i++) {
    crc = (CRC32_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/**
 * IEEE 802.3 CRC-32 over the full byte array, treating [zeroStart, zeroStart + zeroLen)
 * as 0x00 bytes without mutating or allocating.
 */
export function crc32WithZeroRange(bytes, zeroStart, zeroLen) {
  let crc = 0xFFFFFFFF;
  const len = bytes.length | 0;
  const zStart = zeroStart | 0;
  const zEnd = (zStart + (zeroLen | 0)) | 0;
  for (let i = 0; i < len; i++) {
    const b = i >= zStart && i < zEnd ? 0 : bytes[i];
    crc = (CRC32_TABLE[(crc ^ b) & 0xFF] ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/**
 * CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF, no reflection, xorout 0x0000).
 * Check vector: "123456789" -> 0x29B1.
 */
export function crc16Ccitt(bytes, offset = 0, length = bytes.length - offset) {
  let crc = 0xFFFF;
  const start = offset | 0;
  const end = (start + (length | 0)) | 0;
  for (let i = start; i < end; i++) {
    const idx = ((crc >>> 8) ^ bytes[i]) & 0xFF;
    crc = (((crc << 8) & 0xFFFF) ^ CRC16_TABLE[idx]) & 0xFFFF;
  }
  return crc & 0xFFFF;
}

/**
 * CRC-16/CCITT-FALSE over [0, length), treating [zeroStart, zeroStart + zeroLen)
 * as 0x00 bytes without mutating or allocating.
 */
export function crc16CcittWithZeroRange(bytes, length, zeroStart, zeroLen) {
  let crc = 0xFFFF;
  const len = length | 0;
  const zStart = zeroStart | 0;
  const zEnd = (zStart + (zeroLen | 0)) | 0;
  for (let i = 0; i < len; i++) {
    const b = i >= zStart && i < zEnd ? 0 : bytes[i];
    const idx = ((crc >>> 8) ^ b) & 0xFF;
    crc = (((crc << 8) & 0xFFFF) ^ CRC16_TABLE[idx]) & 0xFFFF;
  }
  return crc & 0xFFFF;
}
