import * as THREE from 'three';

export interface AnimatedWaterUniforms {
  uTime: { value: number };
  uWorldMeters: { value: number };
}

/**
 * Creates a physical water material with:
 * - Calm multi-directional capillary waves on strictly horizontal oceans & lakes
 * - Dual-phase flow-map advected downstream currents & rapid streaks on flowing rivers
 * - Fast vertical downward-streaming whitewater curtains & aerated froth on waterfalls
 *
 * Expects per-vertex attribute `aWaterData` = vec4(flowDirX, flowDirZ, speed01, waterfall01).
 */
export function createAnimatedWaterMaterial(
  uniforms: AnimatedWaterUniforms,
  options: { opacity?: number; roughness?: number; clearcoat?: number; cacheKey?: string } = {},
): THREE.MeshPhysicalMaterial {
  const mat = new THREE.MeshPhysicalMaterial({
    vertexColors: true,
    roughness: options.roughness ?? 0.13,
    metalness: 0.05,
    clearcoat: options.clearcoat ?? 0.78,
    transparent: true,
    opacity: options.opacity ?? 0.80,
    depthWrite: false,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = uniforms.uTime;
    shader.uniforms.uWorldMeters = uniforms.uWorldMeters;

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        attribute vec4 aWaterData;
        varying vec4 vWaterData;
        varying vec3 vWaterWorldPos;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vWaterData = aWaterData;
        vWaterWorldPos = position;`,
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform float uTime;
        uniform float uWorldMeters;
        varying vec4 vWaterData;
        varying vec3 vWaterWorldPos;

        float tsWHash(vec2 p) {
          p = fract(p * vec2(127.1, 311.7));
          p += dot(p, p + 34.23);
          return fract(p.x * p.y);
        }
        float tsWNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(tsWHash(i), tsWHash(i + vec2(1.0, 0.0)), u.x),
            mix(tsWHash(i + vec2(0.0, 1.0)), tsWHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        float tsWFbm(vec2 p) {
          return tsWNoise(p) * 0.62 + tsWNoise(p * 2.13 + vec2(4.7, -2.9)) * 0.38;
        }`,
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
        {
          vec2 flowDir = vWaterData.xy;
          float speed01 = clamp(vWaterData.z, 0.0, 1.0);
          float fall01 = clamp(vWaterData.w, 0.0, 1.0);
          float scaleM = max(12.0, uWorldMeters);
          // Scale pattern frequency cleanly from 128m close-up up to 32km basin
          float freq = mix(0.32, 0.0085, smoothstep(128.0, 16000.0, scaleM));
          vec2 pM = vWaterWorldPos.xz * (scaleM * 0.5);

          float flowLen = length(flowDir);
          vec2 dir = flowLen > 0.01 ? (flowDir / flowLen) : vec2(0.707, 0.707);
          vec2 perp = vec2(-dir.y, dir.x);

          float ripple = 0.0;
          float streakFoam = 0.0;

          if (fall01 > 0.04) {
            // Fast vertical cascading waterfall curtain streaks + bright aerated froth
            float uAcross = dot(pM, perp) * freq * 2.4;
            float vDown = (vWaterWorldPos.y * scaleM * 0.5) * freq * 1.4 + uTime * (4.2 + speed01 * 3.5);
            float curtain1 = tsWFbm(vec2(uAcross * 2.1, vDown));
            float curtain2 = tsWNoise(vec2(uAcross * 4.8 + 3.1, vDown * 1.7 + uTime * 2.5));
            streakFoam = clamp((curtain1 * 0.65 + curtain2 * 0.55) * (0.65 + 0.55 * fall01), 0.0, 1.0);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.84, 0.95, 1.0), fall01 * 0.55);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.98, 0.995, 1.0), streakFoam * fall01 * 0.82);
            diffuseColor.a = clamp(diffuseColor.a + fall01 * 0.16, 0.0, 0.96);
          } else if (speed01 > 0.02 && flowLen > 0.05) {
            // Dual-phase advected river current flowing physically downstream along (flowDirX, flowDirZ)
            float advRate = 0.55 + speed01 * 2.1;
            float ph0 = fract(uTime * advRate * 0.45);
            float ph1 = fract(ph0 + 0.5);
            float blend = abs(2.0 * ph0 - 1.0);
            vec2 uv0 = vec2(dot(pM, perp) * freq * 1.9, dot(pM, dir) * freq * 0.85 - ph0 * 3.2);
            vec2 uv1 = vec2(dot(pM, perp) * freq * 1.9 + 5.3, dot(pM, dir) * freq * 0.85 - ph1 * 3.2);
            float n0 = tsWFbm(uv0);
            float n1 = tsWFbm(uv1);
            ripple = mix(n0, n1, blend);
            float rapidMask = smoothstep(0.42, 0.85, ripple) * smoothstep(0.22, 0.95, speed01);
            diffuseColor.rgb += vec3(0.06, 0.09, 0.11) * (ripple - 0.5);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.95, 0.98, 1.0), rapidMask * 0.52);
          } else {
            // Calm hydrostatic ocean / lake wave shimmer
            vec2 wUv1 = pM * freq * 0.85 + vec2(uTime * 0.28, uTime * 0.19);
            vec2 wUv2 = pM * freq * 1.35 + vec2(-uTime * 0.21, uTime * 0.24);
            ripple = tsWNoise(wUv1) * 0.55 + tsWNoise(wUv2) * 0.45;
            diffuseColor.rgb += vec3(0.04, 0.06, 0.08) * (ripple - 0.5);
          }
        }`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
        {
          vec2 flowDir = vWaterData.xy;
          float speed01 = clamp(vWaterData.z, 0.0, 1.0);
          float fall01 = clamp(vWaterData.w, 0.0, 1.0);
          float scaleM = max(12.0, uWorldMeters);
          float freq = mix(0.38, 0.010, smoothstep(128.0, 16000.0, scaleM));
          vec2 pM = vWaterWorldPos.xz * (scaleM * 0.5);
          vec2 drift = length(flowDir) > 0.05
            ? (-normalize(flowDir) * uTime * (1.2 + speed01 * 2.8))
            : vec2(uTime * 0.35, -uTime * 0.22);
          vec2 sampleP = pM * freq + drift;
          float nC = tsWNoise(sampleP);
          float nX = tsWNoise(sampleP + vec2(0.18, 0.0));
          float nZ = tsWNoise(sampleP + vec2(0.0, 0.18));
          float bumpAmp = mix(0.10, 0.28, max(speed01, fall01));
          vec3 wBump = vec3((nC - nX) * bumpAmp, 0.0, (nC - nZ) * bumpAmp);
          normal = normalize(normal + (viewMatrix * vec4(wBump, 0.0)).xyz);
        }`,
      );
  };

  mat.customProgramCacheKey = () => options.cacheKey ?? 'terrasim-animated-water-v1';
  return mat;
}

/**
 * Creates a lightweight rising waterfall mist/spray particle material (THREE.ShaderMaterial)
 * animated in vertex shader via uTime so zero CPU per-frame loop is needed.
 */
export function createWaterfallMistMaterial(uTime: { value: number }): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime,
    },
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    vertexShader: `
      uniform float uTime;
      attribute float aPhase;
      attribute float aSize;
      attribute float aRise;
      varying float vAlpha;
      void main() {
        float life = fract(uTime * 0.38 + aPhase);
        vec3 p = position;
        p.y += life * aRise;
        p.x += sin(life * 5.0 + aPhase * 12.0) * aRise * 0.28;
        p.z += cos(life * 4.3 + aPhase * 9.0) * aRise * 0.28;
        vec4 mvPos = modelViewMatrix * vec4(p, 1.0);
        gl_Position = projectionMatrix * mvPos;
        gl_PointSize = clamp(aSize * (0.9 + life * 1.1) / max(0.08, -mvPos.z), 2.0, 22.0);
        // Delicate wispy spray mist (never opaque white clouds!)
        vAlpha = sin(life * 3.14159265) * 0.24;
      }
    `,
    fragmentShader: `
      varying float vAlpha;
      void main() {
        vec2 c = gl_PointCoord - 0.5;
        float r2 = dot(c, c);
        if (r2 > 0.25) discard;
        float soft = exp(-r2 * 14.0);
        gl_FragColor = vec4(0.92, 0.97, 1.0, soft * vAlpha);
      }
    `,
  });
}
