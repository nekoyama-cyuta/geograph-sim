import { describe, it, expect } from 'vitest';
import { getGeodesicGrid, getLocalTangentBasis } from '../src/sim-core/math/geodesicGrid';
import { createSphericalNoise } from '../src/sim-core/math/sphericalNoise';

describe('GeodesicGrid and SphericalNoise', () => {
  it('generates exact icosahedron subdivision counts and 5/6 neighbor topology', () => {
    const g2 = getGeodesicGrid(2, 6371);
    expect(g2.cellCount).toBe(162);
    const g4 = getGeodesicGrid(4, 6371);
    expect(g4.cellCount).toBe(2562);
    const g6 = getGeodesicGrid(6, 6371);
    expect(g6.cellCount).toBe(40962);

    let deg5 = 0;
    let deg6 = 0;
    for (let i = 0; i < g4.cellCount; i++) {
      const deg = g4.neighborOffsets[i + 1] - g4.neighborOffsets[i];
      if (deg === 5) deg5++;
      else if (deg === 6) deg6++;
      else throw new Error(`Unexpected vertex degree ${deg}`);
    }
    expect(deg5).toBe(12);
    expect(deg6).toBe(g4.cellCount - 12);
  });

  it('computes dual Voronoi cell areas summing to 4*pi*R^2 within 0.5% and symmetric edges', () => {
    const R = 6371;
    const g = getGeodesicGrid(4, R);
    let totalArea = 0;
    for (let i = 0; i < g.cellCount; i++) totalArea += g.cellAreasKm2[i];
    const sphereArea = 4 * Math.PI * R * R;
    expect(Math.abs(totalArea - sphereArea) / sphereArea).toBeLessThan(0.005);

    for (let i = 0; i < 20; i++) {
      for (let e = g.neighborOffsets[i]; e < g.neighborOffsets[i + 1]; e++) {
        const j = g.neighborIndices[e];
        const jNeighbors = g.neighborIndices.subarray(g.neighborOffsets[j], g.neighborOffsets[j + 1]);
        expect(jNeighbors.includes(i)).toBe(true);
        expect(g.edgeLengthsKm[e]).toBeGreaterThan(0);
      }
    }
  });

  it('produces finite orthonormal tangent basis at poles and points north toward +Y at equator (Review Focus #3)', () => {
    for (const ny of [1, -1]) {
      const { east, north } = getLocalTangentBasis(0, ny, 0);
      expect(east.every(Number.isFinite)).toBe(true);
      expect(north.every(Number.isFinite)).toBe(true);
      const eastLen = Math.hypot(...east);
      const northLen = Math.hypot(...north);
      expect(eastLen).toBeCloseTo(1, 5);
      expect(northLen).toBeCloseTo(1, 5);
    }

    // Non-polar points must have north pointing toward +Y (increasing latitude)
    const eq = getLocalTangentBasis(1, 0, 0);
    expect(eq.north[1]).toBeCloseTo(1, 5);
    const mid = getLocalTangentBasis(0, Math.SQRT1_2, Math.SQRT1_2);
    expect(mid.north[1]).toBeGreaterThan(0.5);
  });

  it('evaluates deterministic seamless spherical fBm noise', () => {
    const n1 = createSphericalNoise('seed-1');
    const n2 = createSphericalNoise('seed-1');
    expect(n1.fbm(0, 1, 0, 4, 2.0)).toBe(n2.fbm(0, 1, 0, 4, 2.0));
    const eps = 1e-4;
    const vPos = n1.fbm(-Math.cos(eps), 0, Math.sin(eps), 4, 2.0);
    const vNeg = n1.fbm(-Math.cos(eps), 0, -Math.sin(eps), 4, 2.0);
    expect(Math.abs(vPos - vNeg)).toBeLessThan(0.05);
  });
});
