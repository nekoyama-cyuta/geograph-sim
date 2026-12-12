import { createRng } from './prng';

export interface SphericalNoise {
  sample3D(x: number, y: number, z: number): number;
  fbm(
    x: number,
    y: number,
    z: number,
    octaves: number,
    baseFreq: number,
    persistence?: number,
    lacunarity?: number,
  ): number;
}

const GRAD3: ReadonlyArray<[number, number, number]> = [
  [1, 1, 0], [-1, 1, 0], [1, -1, 0], [-1, -1, 0],
  [1, 0, 1], [-1, 0, 1], [1, 0, -1], [-1, 0, -1],
  [0, 1, 1], [0, -1, 1], [0, 1, -1], [0, -1, -1],
];

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function lerp(a: number, b: number, t: number): number {
  return a + t * (b - a);
}

function gradDot(hash: number, x: number, y: number, z: number): number {
  const g = GRAD3[hash % 12];
  return g[0] * x + g[1] * y + g[2] * z;
}

export function createSphericalNoise(seed: string | number): SphericalNoise {
  const rng = createRng(seed);
  const p = new Uint8Array(256);
  for (let i = 0; i < 256; i++) p[i] = i;
  for (let i = 255; i > 0; i--) {
    const j = rng.nextInt(0, i + 1);
    const tmp = p[i];
    p[i] = p[j];
    p[j] = tmp;
  }
  const perm = new Uint8Array(512);
  for (let i = 0; i < 512; i++) perm[i] = p[i & 255];

  const ox = rng.nextRange(-100, 100);
  const oy = rng.nextRange(-100, 100);
  const oz = rng.nextRange(-100, 100);

  const sample3D = (x: number, y: number, z: number): number => {
    const px = x + ox;
    const py = y + oy;
    const pz = z + oz;

    const xi = Math.floor(px);
    const yi = Math.floor(py);
    const zi = Math.floor(pz);

    const X = xi & 255;
    const Y = yi & 255;
    const Z = zi & 255;

    const xf = px - xi;
    const yf = py - yi;
    const zf = pz - zi;

    const u = fade(xf);
    const v = fade(yf);
    const w = fade(zf);

    const A = perm[X] + Y;
    const AA = perm[A] + Z;
    const AB = perm[A + 1] + Z;
    const B = perm[X + 1] + Y;
    const BA = perm[B] + Z;
    const BB = perm[B + 1] + Z;

    const x00 = lerp(gradDot(perm[AA], xf, yf, zf), gradDot(perm[BA], xf - 1, yf, zf), u);
    const x10 = lerp(gradDot(perm[AB], xf, yf - 1, zf), gradDot(perm[BB], xf - 1, yf - 1, zf), u);
    const x01 = lerp(gradDot(perm[AA + 1], xf, yf, zf - 1), gradDot(perm[BA + 1], xf - 1, yf, zf - 1), u);
    const x11 = lerp(
      gradDot(perm[AB + 1], xf, yf - 1, zf - 1),
      gradDot(perm[BB + 1], xf - 1, yf - 1, zf - 1),
      u,
    );

    const y0 = lerp(x00, x10, v);
    const y1 = lerp(x01, x11, v);
    return lerp(y0, y1, w);
  };

  const fbm = (
    x: number,
    y: number,
    z: number,
    octaves: number,
    baseFreq: number,
    persistence = 0.5,
    lacunarity = 2.0,
  ): number => {
    let amp = 1.0;
    let freq = baseFreq;
    let sum = 0.0;
    let norm = 0.0;
    for (let o = 0; o < octaves; o++) {
      sum += sample3D(x * freq, y * freq, z * freq) * amp;
      norm += amp;
      amp *= persistence;
      freq *= lacunarity;
    }
    return norm > 0 ? sum / norm : 0;
  };

  return { sample3D, fbm };
}
