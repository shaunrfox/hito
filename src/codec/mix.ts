// Mixing: changing one letter of a name changes about half of all the bits.
// Old prints are read back with this, so it is frozen once a print has sold.

const ROUNDS = 6;

const roundBits = (half: number[], count: number, round: number, length: number, key: number) => {
  let a = key ^ Math.imul(round + 1, 0x9e3779b1) ^ Math.imul(length, 0x85ebca77);
  let b = 0xbb67ae85 ^ Math.imul(length + round, 0xc2b2ae3d);
  for (const bit of half) {
    a = Math.imul(a ^ (bit + 1), 0x01000193);
    a ^= a >>> 14;
    b = Math.imul(b + bit + 0x3c6ef372, 0x27d4eb2f);
    b ^= b >>> 15;
  }
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    a = (a + 0x9e3779b9) | 0;
    let t = a ^ b;
    t = Math.imul(t ^ (t >>> 16), 0x85ebca6b);
    t = Math.imul(t ^ (t >>> 13), 0xc2b2ae35);
    out.push((t ^ (t >>> 16)) & 1);
  }
  return out;
};

const xor = (a: number[], b: number[]) => a.map((x, i) => x ^ b[i]);

/** A different scramble for each kind of print, so one can never be misread as another. */
export type Scramble = 'hito' | 'running' | 'dots';
const KEYS: Record<Scramble, number> = { hito: 0x6a09e667, running: 0x1f83d9ab, dots: 0x5be0cd19 };

export const mix = (bits: number[], kind: Scramble) => {
  const cut = bits.length >> 1;
  let left = bits.slice(0, cut);
  let right = bits.slice(cut);
  for (let r = 0; r < ROUNDS; r++) {
    if (r % 2 === 0) left = xor(left, roundBits(right, left.length, r, bits.length, KEYS[kind]));
    else right = xor(right, roundBits(left, right.length, r, bits.length, KEYS[kind]));
  }
  return [...left, ...right];
};

export const unmix = (bits: number[], kind: Scramble) => {
  const cut = bits.length >> 1;
  let left = bits.slice(0, cut);
  let right = bits.slice(cut);
  for (let r = ROUNDS - 1; r >= 0; r--) {
    if (r % 2 === 0) left = xor(left, roundBits(right, left.length, r, bits.length, KEYS[kind]));
    else right = xor(right, roundBits(left, right.length, r, bits.length, KEYS[kind]));
  }
  return [...left, ...right];
};

export const toBits = (x: bigint, length: number) =>
  Array.from({ length }, (_, i) => Number((x >> BigInt(i)) & 1n));
export const fromBits = (bits: number[]) =>
  bits.reduceRight((x, bit) => (x << 1n) | BigInt(bit), 0n);
