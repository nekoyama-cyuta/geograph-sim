export interface SeededRng {
  readonly seedKey: string;
  nextUint32(): number;
  nextFloat(): number;
  nextInt(min: number, maxExclusive: number): number;
  nextRange(min: number, max: number): number;
  nextGaussian(): number;
  fork(salt: string): SeededRng;
}

function fnv1a32(str: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function splitMix32(state: { value: number }): number {
  let z = (state.value = (state.value + 0x9e3779b9) >>> 0);
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
  return (z ^ (z >>> 16)) >>> 0;
}

function rotl(x: number, k: number): number {
  return ((x << k) | (x >>> (32 - k))) >>> 0;
}

export function createRng(seed: string | number): SeededRng {
  const seedKey = String(seed);
  const mixer = { value: fnv1a32(seedKey) ^ 0x6d2b79f5 };

  let s0 = splitMix32(mixer);
  let s1 = splitMix32(mixer);
  let s2 = splitMix32(mixer);
  let s3 = splitMix32(mixer);
  if ((s0 | s1 | s2 | s3) === 0) {
    s0 = 0x9e3779b9;
  }

  let spareGaussian: number | null = null;

  const nextUint32 = (): number => {
    const result = Math.imul(rotl(Math.imul(s1, 5) >>> 0, 7), 9) >>> 0;
    const t = (s1 << 9) >>> 0;

    s2 = (s2 ^ s0) >>> 0;
    s3 = (s3 ^ s1) >>> 0;
    s1 = (s1 ^ s2) >>> 0;
    s0 = (s0 ^ s3) >>> 0;

    s2 = (s2 ^ t) >>> 0;
    s3 = rotl(s3, 11);

    return result;
  };

  const nextFloat = (): number => nextUint32() / 4294967296;

  const nextInt = (min: number, maxExclusive: number): number => {
    const span = maxExclusive - min;
    if (span <= 1) return min;
    return min + Math.floor(nextFloat() * span);
  };

  const nextRange = (min: number, max: number): number => min + (max - min) * nextFloat();

  const nextGaussian = (): number => {
    if (spareGaussian !== null) {
      const val = spareGaussian;
      spareGaussian = null;
      return val;
    }
    let u = 0;
    let v = 0;
    while (u <= 1e-12) u = nextFloat();
    v = nextFloat();
    const mag = Math.sqrt(-2.0 * Math.log(u));
    const angle = 2.0 * Math.PI * v;
    spareGaussian = mag * Math.sin(angle);
    return mag * Math.cos(angle);
  };

  const fork = (salt: string): SeededRng => createRng(`${seedKey}::${salt}`);

  return {
    seedKey,
    nextUint32,
    nextFloat,
    nextInt,
    nextRange,
    nextGaussian,
    fork,
  };
}
