import * as THREE from 'three';
import { clamp, fbm, hash2, lerp, ridged, RNG, smoothstep, valueNoise } from '../core/math';
import type { Quality } from '../core/settings';
import { qualityParams } from '../core/settings';
import { MIST_GLSL } from './atmosphere';
import { SHADE_GLSL } from './sunshade';
import { sampleGeographicHeight } from './geodata';
import { GEOGRAPHIC_ORIGIN } from './georeference';

// ============================================================================
// WORLD LAYOUT
// ============================================================================

export const CITY = { x: GEOGRAPHIC_ORIGIN.worldX, z: GEOGRAPHIC_ORIGIN.worldZ, radius: 2850, baseY: 20, tile: 46, grid: 11 };
export const SALT_Y = 455;

export interface CorridorDef {
  name: string;
  xMin: number;
  xMax: number;
  zMin: number;
  zMax: number;
  wallWidth: number;
  halfBase: number;
  halfAmp: number;
  halfPhase: number;
  gapZ: number;
  gapDepth: number;
  gapSigma: number;
  gapTight: number;
  basinZ: number;
  basinW: number;
  basinSigma: number;
  floorBase: number;
  floorPhase: number;
  topBase: number;
  topAmp: number;
  seed: number;
}

/** Mission 03 / tight-gap canyon. South entry at z ~ +4500, exit basin at z ~ -16000. */
export const CANYON: CorridorDef = {
  name: 'canyon',
  xMin: 5000,
  xMax: 11000,
  zMin: -18500,
  zMax: 6200,
  wallWidth: 320,
  halfBase: 210,
  halfAmp: 26,
  halfPhase: 0.4,
  gapZ: -6400,
  gapDepth: 211,
  gapSigma: 220,
  gapTight: 0.62,
  basinZ: -16000,
  basinW: 340,
  basinSigma: 390,
  floorBase: 64,
  floorPhase: 1.1,
  topBase: 1880,
  topAmp: 440,
  seed: 101,
};

/** Mission 05 / final strike corridor in the northern range. South entry at z ~ +18500, target basin z ~ +32800. */
export const STRIKE: CorridorDef = {
  name: 'strike',
  xMin: -10200,
  xMax: -5600,
  zMin: 17600,
  zMax: 36000,
  wallWidth: 330,
  halfBase: 205,
  halfAmp: 24,
  halfPhase: 2.1,
  gapZ: 27000,
  gapDepth: 208,
  gapSigma: 230,
  gapTight: 0.62,
  basinZ: 32800,
  basinW: 370,
  basinSigma: 420,
  floorBase: 72,
  floorPhase: 0.2,
  topBase: 1920,
  topAmp: 470,
  seed: 307,
};

const CORRIDORS: CorridorDef[] = [CANYON, STRIKE];
let corridorTerrainEnabled = false;

export function setCorridorTerrainEnabled(enabled: boolean): boolean {
  if (corridorTerrainEnabled === enabled) return false;
  corridorTerrainEnabled = enabled;
  return true;
}

export function corridorCenterX(p: CorridorDef, z: number): number {
  if (p === CANYON) {
    return 8000 + 650 * Math.sin((z + 4000) * 0.00045) + 220 * Math.sin(z * 0.0013);
  }
  return -8000 + 480 * Math.sin((z - 19000) * 0.00055) + 160 * Math.sin(z * 0.0016);
}

export function corridorHalfWidth(p: CorridorDef, z: number): number {
  const gap = Math.exp(-Math.pow((z - p.gapZ) / p.gapSigma, 2));
  const basin = Math.exp(-Math.pow((z - p.basinZ) / p.basinSigma, 2));
  return p.halfBase + p.halfAmp * Math.sin(z * 0.0009 + p.halfPhase) - p.gapDepth * gap + p.basinW * basin;
}

export function corridorFloor(p: CorridorDef, z: number): number {
  return p.floorBase + 15 * Math.sin(z * 0.0021 + p.floorPhase) + 7 * Math.sin(z * 0.0057 + 0.5) - 8 * Math.exp(-Math.pow((z - p.basinZ) / p.basinSigma, 2));
}

function corridorMask(p: CorridorDef, x: number, z: number): number {
  const mx = smoothstep(p.xMin, p.xMin + 800, x) * (1 - smoothstep(p.xMax - 800, p.xMax, x));
  const mz = smoothstep(p.zMin, p.zMin + 900, z) * (1 - smoothstep(p.zMax - 900, p.zMax, z));
  return mx * mz;
}

// ============================================================================
// BASE HEIGHT FIELD
// ============================================================================

/** Analytic continental terrain before corridor sculpting and erosion. */
export function baseHeightRaw(x: number, z: number): number {
  const coast = smoothstep(-23500, -17000, x);
  if (coast <= 0.0001) {
    return -98 + 18 * fbm(x * 0.0006, z * 0.0006, 2, 3);
  }
  // Domain warp makes the ranges bend instead of repeating a grid-aligned pattern.
  const wx = x + (fbm(x * 0.00016 + 2.3, z * 0.00016 - 1.1, 2, 19) - 0.5) * 3200;
  const wz = z + (fbm(x * 0.00016 - 4.1, z * 0.00016 + 3.7, 2, 29) - 0.5) * 3200;
  const ranges = ridged(wx * 0.00021, wz * 0.00021, 5, 11) * 0.7 + ridged(wx * 0.00055 + 3.7, wz * 0.00055 - 1.2, 4, 37) * 0.3;
  const massif = fbm(wx * 0.00011 - 6.2, wz * 0.00011 + 2.8, 3, 113);
  const peakSharpness = lerp(0.82, 1.72, massif);
  const variedRelief = Math.pow(ranges, peakSharpness);
  const foothills = fbm(x * 0.0011, z * 0.0011, 4, 71);
  const detail = fbm(x * 0.006, z * 0.006, 2, 91);
  const inland = smoothstep(-16000, 9000, x);
  const broadRelief = (fbm(wx * 0.000075 + 4.4, wz * 0.000075 - 2.7, 3, 157) - 0.5) * 180;
  const elev = 70 + variedRelief * 2350 + broadRelief + foothills * 230 + detail * 24 + inland * 150;
  return -98 + (elev + 98) * coast;
}

/** Corridor terrain: sheer walls, jagged strata, ridges on the shoulders. No erosion yet. */
export function corridorHeightRaw(p: CorridorDef, x: number, z: number): number {
  const cx = corridorCenterX(p, z);
  const hw = corridorHalfWidth(p, z);
  const d = Math.abs(x - cx);
  const floorY = corridorFloor(p, z);
  const ridge = ridged(x * 0.00046 + p.seed, z * 0.00046, 4, p.seed + 3);
  const shoulder = 150 * fbm(x * 0.0017, z * 0.0017, 3, p.seed + 13);
  const topY = p.topBase + p.topAmp * ridge + shoulder;
  // At the Tight Gap the walls close in to a near-vertical slot around the aircraft.
  const gapT = Math.exp(-Math.pow((z - p.gapZ) / p.gapSigma, 2));
  const wallW = p.wallWidth * (1 - p.gapTight * gapT);
  const t = clamp((d - hw) / wallW, 0, 1);
  const wall = t * t * (3 - 2 * t);
  let h = floorY + (topY - floorY) * wall;

  if (t > 0 && t < 1) {
    const enh = wall * (1 - wall) * 4;
    const crag = (ridged(x * 0.006 + p.seed, z * 0.006, 3, p.seed + 17) - 0.5) * 150 * enh;
    const flutes = (fbm(x * 0.015, z * 0.0045, 3, p.seed + 23) - 0.5) * 85 * enh;
    const approxH = floorY + (topY - floorY) * wall;
    const strata = Math.sin(approxH * 0.018 + fbm(x * 0.003, z * 0.003, 2, p.seed + 31) * 8) * 15 * enh;
    h += crag + flutes + strata;
  }
  // Floor detail: boulders and a shallow dry wash.
  const floorNoise = (fbm(x * 0.018, z * 0.018, 3, p.seed + 41) - 0.5) * 8 + Math.sin(z * 0.03 + x * 0.02) * 1.3;
  h += (1 - wall) * floorNoise;

  // Plateau: further ridge lines so the canyon sits inside a real mountain range.
  if (t >= 1) {
    h += (ridged(x * 0.0011 + 4.2, z * 0.0011 - 2.2, 4, p.seed + 53) - 0.35) * 360;
    h += (fbm(x * 0.004, z * 0.004, 3, p.seed + 61) - 0.5) * 50;
  }
  return h;
}

// ============================================================================
// HYDRAULIC EROSION
// ============================================================================

/**
 * Particle-based hydraulic erosion. Water droplets run downhill, erode material
 * where they are fast (steep) and deposit it when they slow down. The final
 * height delta is sampled bilinearly and added to the live terrain field, which
 * carves drainage gullies and alluvial fans into the canyon walls and floor.
 */
export class ErosionField {
  readonly nx: number;
  readonly nz: number;
  readonly x0: number;
  readonly z0: number;
  readonly dx: number;
  readonly dz: number;
  readonly delta: Float32Array;
  readonly droplets: number;
  readonly maxErosion: number;
  readonly maxDeposit: number;

  constructor(p: CorridorDef, nx: number, nz: number, droplets: number, seed: number) {
    this.nx = nx;
    this.nz = nz;
    this.x0 = p.xMin + 800;
    const x1 = p.xMax - 800;
    this.z0 = p.zMin + 900;
    const z1 = p.zMax - 900;
    this.dx = (x1 - this.x0) / (nx - 1);
    this.dz = (z1 - this.z0) / (nz - 1);
    this.droplets = droplets;

    const h = new Float32Array(nx * nz);
    const initial = new Float32Array(nx * nz);
    for (let j = 0; j < nz; j++) {
      const z = this.z0 + j * this.dz;
      for (let i = 0; i < nx; i++) {
        const x = this.x0 + i * this.dx;
        const v = corridorHeightRaw(p, x, z);
        h[j * nx + i] = v;
        initial[j * nx + i] = v;
      }
    }

    const rand = new RNG(seed);
    // Precompute a small erosion brush.
    const bOff: number[] = [];
    const bW: number[] = [];
    const radius = 1;
    for (let oz = -radius; oz <= radius; oz++) {
      for (let ox = -radius; ox <= radius; ox++) {
        const dist = Math.hypot(ox, oz);
        if (dist > radius + 0.01) continue;
        bOff.push(oz * nx + ox);
        bW.push(1 - dist / (radius + 0.8));
      }
    }
    const bSum = bW.reduce((a, b) => a + b, 0);
    for (let k = 0; k < bW.length; k++) bW[k] /= bSum;

    const sampleHeight = (px: number, pz: number): number => {
      const ix = clamp(Math.floor(px), 1, nx - 3);
      const iz = clamp(Math.floor(pz), 1, nz - 3);
      const fx = clamp(px - ix, 0, 1);
      const fz = clamp(pz - iz, 0, 1);
      const i00 = iz * nx + ix;
      const a = h[i00];
      const b = h[i00 + 1];
      const c = h[i00 + nx];
      const d = h[i00 + nx + 1];
      return lerp(lerp(a, b, fx), lerp(c, d, fx), fz);
    };
    const gradientAt = (px: number, pz: number, out: { h: number; gx: number; gz: number }): void => {
      const ix = clamp(Math.floor(px), 1, nx - 3);
      const iz = clamp(Math.floor(pz), 1, nz - 3);
      const fx = clamp(px - ix, 0, 1);
      const fz = clamp(pz - iz, 0, 1);
      const i00 = iz * nx + ix;
      const hNW = h[i00];
      const hNE = h[i00 + 1];
      const hSW = h[i00 + nx];
      const hSE = h[i00 + nx + 1];
      out.gx = lerp(hNE - hNW, hSE - hSW, fz);
      out.gz = lerp(hSW - hNW, hSE - hNE, fx);
      out.h = lerp(lerp(hNW, hNE, fx), lerp(hSW, hSE, fx), fz);
    };

    const sample = { h: 0, gx: 0, gz: 0 };
    const inertia = 0.08;
    const capacityFactor = 5.5;
    const minSlope = 0.012;
    const erodeSpeed = 0.26;
    const depositSpeed = 0.28;
    const evaporate = 0.022;
    const gravity = 5.0;
    const lifetime = 42;

    for (let dIdx = 0; dIdx < droplets; dIdx++) {
      let px = 2 + rand.next() * (nx - 5);
      let pz = 2 + rand.next() * (nz - 5);
      let dirX = 0;
      let dirZ = 0;
      let speed = 1;
      let water = 1;
      let sediment = 0;

      for (let life = 0; life < lifetime; life++) {
        const nodeX = Math.floor(px);
        const nodeZ = Math.floor(pz);
        gradientAt(px, pz, sample);
        const oldH = sample.h;
        dirX = dirX * inertia - sample.gx * (1 - inertia);
        dirZ = dirZ * inertia - sample.gz * (1 - inertia);
        const len = Math.hypot(dirX, dirZ);
        if (len < 1e-6) {
          const a = rand.next() * Math.PI * 2;
          dirX = Math.cos(a);
          dirZ = Math.sin(a);
        } else {
          dirX /= len;
          dirZ /= len;
        }
        const nxPos = px + dirX;
        const nzPos = pz + dirZ;
        if (nxPos < 2 || nxPos >= nx - 3 || nzPos < 2 || nzPos >= nz - 3) break;

        const newH = sampleHeight(nxPos, nzPos);
        const deltaH = newH - oldH;
        const capacity = Math.max(-deltaH, minSlope) * speed * water * capacityFactor;

        if (sediment > capacity || deltaH > 0) {
          const amount = deltaH > 0 ? Math.min(deltaH, sediment) : (sediment - capacity) * depositSpeed;
          sediment -= amount;
          // Deposit at the old node with bilinear weights.
          const fx = px - nodeX;
          const fz = pz - nodeZ;
          const base = nodeZ * nx + nodeX;
          h[base] += amount * (1 - fx) * (1 - fz);
          h[base + 1] += amount * fx * (1 - fz);
          h[base + nx] += amount * (1 - fx) * fz;
          h[base + nx + 1] += amount * fx * fz;
        } else {
          const amount = Math.min((capacity - sediment) * erodeSpeed, -deltaH);
          if (amount > 0) {
            sediment += amount;
            const base = nodeZ * nx + nodeX;
            for (let b = 0; b < bOff.length; b++) {
              const idx = base + bOff[b];
              h[idx] = Math.max(-150, h[idx] - amount * bW[b]);
            }
          }
        }
        speed = Math.sqrt(Math.max(0, speed * speed + Math.max(0, -deltaH) * gravity));
        water *= 1 - evaporate;
        px = nxPos;
        pz = nzPos;
        if (water < 0.02) break;
      }
    }

    this.delta = new Float32Array(nx * nz);
    let maxE = 0;
    let maxD = 0;
    for (let k = 0; k < h.length; k++) {
      const dlt = clamp(h[k] - initial[k], -45, 38);
      this.delta[k] = dlt;
      if (dlt < maxE) maxE = dlt;
      if (dlt > maxD) maxD = dlt;
    }
    this.maxErosion = -maxE;
    this.maxDeposit = maxD;
  }

  sample(x: number, z: number): number {
    const fx = (x - this.x0) / this.dx;
    const fz = (z - this.z0) / this.dz;
    if (fx < 0 || fz < 0 || fx > this.nx - 2 || fz > this.nz - 2) return 0;
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const tx = fx - ix;
    const tz = fz - iz;
    const d = this.delta;
    const i = iz * this.nx + ix;
    return lerp(lerp(d[i], d[i + 1], tx), lerp(d[i + this.nx], d[i + this.nx + 1], tx), tz);
  }
}

let canyonErosion: ErosionField | null = null;
let strikeErosion: ErosionField | null = null;

/** Build the erosion maps. Called once at startup (takes a few hundred ms). */
export function buildErosion(dropletsPerField = 26000): { canyon: ErosionField; strike: ErosionField } {
  if (!canyonErosion) canyonErosion = new ErosionField(CANYON, 96, 192, dropletsPerField, 0x51a7);
  if (!strikeErosion) strikeErosion = new ErosionField(STRIKE, 96, 192, dropletsPerField, 0x9e13);
  return { canyon: canyonErosion, strike: strikeErosion };
}

function corridorHeight(p: CorridorDef, x: number, z: number): number {
  let h = corridorHeightRaw(p, x, z);
  const field = p === CANYON ? canyonErosion : strikeErosion;
  if (field) h += field.sample(x, z);
  return h;
}

// ============================================================================
// LIVE TERRAIN HEIGHT
// ============================================================================

/** World-space terrain height in metres. Used for rendering, collision and missions. */
export function terrainHeight(x: number, z: number): number {
  const geographicHeight = sampleGeographicHeight(x, z);
  const baseHeight = geographicHeight ?? baseHeightRaw(x, z);
  let corrMask = 0;
  let corrY = 0;
  if (corridorTerrainEnabled) {
    for (let i = 0; i < CORRIDORS.length; i++) {
      const p = CORRIDORS[i];
      const m = corridorMask(p, x, z);
      if (m > corrMask) {
        corrMask = m;
        corrY = corridorHeight(p, x, z);
      }
    }
  }
  let h: number;
  if (corrMask >= 0.9995) {
    h = corrY;
  } else if (corrMask > 0.0005) {
    h = lerp(baseHeight, corrY, corrMask);
  } else {
    h = baseHeight;
  }

  // City basin: flatten a broad coastal plateau for the procedural city.
  const cdx = x - CITY.x;
  const cdz = z - CITY.z;
  const cd = Math.sqrt(cdx * cdx + cdz * cdz);
  if (cd < CITY.radius + 850) {
    const cm = 1 - smoothstep(CITY.radius, CITY.radius + 850, cd);
    const micro = (fbm(x * 0.007, z * 0.007, 2, 91) - 0.5) * 1.6;
    h = lerp(h, CITY.baseY + micro, cm);
  }

  // Keep the legacy test flat only outside the georeferenced corridor.
  if (geographicHeight === null && x > 22500) {
    const m1 = smoothstep(22500, 24500, x);
    const m2 = 1 - smoothstep(3600, 5200, Math.abs(z + 3500));
    const m = m1 * m2;
    if (m > 0) {
      const micro = (fbm(x * 0.005 + 9, z * 0.005, 2, 33) - 0.5) * 3.0 + Math.sin(z * 0.012 + x * 0.002) * 0.6;
      h = lerp(h, SALT_Y + micro, m);
    }
  }
  return h;
}

export function terrainNormal(x: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
  const e = 6;
  const hl = terrainHeight(x - e, z);
  const hr = terrainHeight(x + e, z);
  const hd = terrainHeight(x, z - e);
  const hu = terrainHeight(x, z + e);
  return out.set(hl - hr, 2 * e, hd - hu).normalize();
}

// ============================================================================
// TEXTURE SPLATTING MATERIAL
// ============================================================================

const TERRAIN_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vNormal = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const TERRAIN_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vWorldPos;
  varying vec3 vNormal;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uAmbient;
  uniform vec3 uSkyZenith;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform vec2 uCloudOffset;
  uniform float uCloudCoverage;
  uniform float uTime;
  uniform float uSnowLine;
  uniform float uMistAmount;
  uniform sampler2D uGround;
  uniform sampler2D uRelief;
  uniform sampler2D uSatelliteMap;
  uniform vec4 uSatelliteRect;
  ${SHADE_GLSL}
  ${MIST_GLSL}

  float hash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float noise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float a = hash(i);
    float b = hash(i + vec2(1.0, 0.0));
    float c = hash(i + vec2(0.0, 1.0));
    float d = hash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
  }
  float fbm(vec2 p) {
    float s = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      s += a * noise(p);
      p = p * 2.03 + vec2(17.1, 9.2);
      a *= 0.5;
    }
    return s / 0.9375;
  }

  // One ground layer. p repeats every t metres, with a copy five times as large
  // mixed in so nobody sees tiles. k: 0 grass, 1 rock, 2 loose stone, 3 snow, 4 forest floor.
  // Returns colour in rgb and the height bump in a.
  vec4 lay(vec2 p, float k, float t) {
    vec2 q = p / t;
    vec2 uv = vec2(q.x, (4.0 - k + fract(q.y)) * 0.2);
    vec3 a = texture2D(uGround, uv).rgb;
    vec2 q2 = p.yx / (t * 5.0) + 0.37;
    vec2 uv2 = vec2(q2.x, (4.0 - k + fract(q2.y)) * 0.2);
    vec3 b = texture2D(uGround, uv2).rgb;
    vec3 m = textureLod(uGround, uv, 8.0).rgb;
    vec3 c = a * clamp(b / max(m, vec3(0.01)), 0.45, 1.9);
    float bump = texture2D(uRelief, uv).b * 0.7 + texture2D(uRelief, uv2).b * 0.3;
    return vec4(c, bump);
  }
  // Slope of one ground layer (red = slope to the right, green = slope up).
  vec2 rel(vec2 p, float k, float t) {
    vec2 q = p / t;
    return texture2D(uRelief, vec2(q.x, (4.0 - k + fract(q.y)) * 0.2)).rg * 2.0 - 1.0;
  }

  void main() {
    vec3 N = normalize(vNormal);
    vec3 P = vWorldPos;
    float h = P.y;
    float slope = clamp(1.0 - N.y, 0.0, 1.0);

    float n1 = fbm(P.xz * 0.0013);
    float n2 = fbm(P.xz * 0.012 + vec2(4.7, 1.3));
    float n3 = noise(P.xz * 0.11);
    float n4 = fbm(P.xz * 0.00045 + vec2(11.0, 3.0));

    // Biome masks
    float desert = smoothstep(21500.0, 24500.0, P.x) * (1.0 - smoothstep(4200.0, 5600.0, abs(P.z + 3500.0)));
    float cityArea = 1.0 - smoothstep(2700.0, 3500.0, length(P.xz - vec2(8500.0, 13500.0)));

    // ---- Ground paint: texture splatting ------------------------------------
    // ground.webp and relief.webp hold five squares, top to bottom:
    // 0 grass, 1 rock, 2 loose stone, 3 snow, 4 forest floor.
    vec2 q = P.xz;
    float ny = N.y + (n2 - 0.5) * 0.10;

    // Loose stone at the foot of the rock, sand along the coast and in the desert.
    float beach = (1.0 - smoothstep(3.0, 26.0 + n1 * 24.0, h)) * (1.0 - desert);
    float sandMask = clamp(max(beach, desert * (1.0 - smoothstep(0.10, 0.30, slope))), 0.0, 1.0);
    sandMask *= mix(0.65, 1.0, n2);
    // Rock on faces steeper than about 35 degrees and on high ridges.
    float rockMask = smoothstep(0.84, 0.72, ny);
    rockMask = max(rockMask, smoothstep(1050.0, 1550.0, h + n1 * 280.0) * 0.52 * (0.55 + 0.45 * n2));
    float scree = smoothstep(0.15, 0.50, rockMask + n2 * 0.2) * (1.0 - rockMask);
    // Forest floor in sheltered places below 400 metres.
    float forest = smoothstep(430.0, 330.0, h + (n1 - 0.5) * 120.0) * smoothstep(0.80, 0.92, N.y) * smoothstep(0.32, 0.60, n2 + n4 * 0.3);
    forest *= (1.0 - desert) * (1.0 - cityArea) * (1.0 - rockMask);
    // Snow and ice on high, gentler ground; exposed rock stays on steep faces.
    float snowLine = uSnowLine + n1 * 260.0 - desert * 520.0;
    float snow = smoothstep(snowLine, snowLine + 240.0, h + n2 * 110.0);
    snow *= 1.0 - smoothstep(0.36 + n2 * 0.1, 0.68, slope);
    snow *= 0.82 + 0.18 * n3;
    float ice = smoothstep(0.46, 0.70, slope) * smoothstep(snowLine + 140.0, snowLine + 520.0, h) * 0.7;

    vec4 g = lay(q, 0.0, 37.0);
    vec4 s = lay(q, 2.0, 31.0);
    vec4 f = lay(q, 4.0, 43.0);
    vec4 w = lay(q, 3.0, 64.0);
    vec3 bw = pow(abs(N), vec3(5.0));
    bw /= (bw.x + bw.y + bw.z);
    // Rock is laid on from the side on cliffs (triplanar), so it does not stretch.
    vec4 r = lay(vec2(q.y, P.y), 1.0, 68.0) * bw.x + lay(q, 1.0, 68.0) * bw.y + lay(vec2(P.x, P.y), 1.0, 68.0) * bw.z;

    // Where two grounds meet, the higher bumps win.
    vec3 albedo = g.rgb;
    vec2 ng = rel(q, 0.0, 37.0) * 0.45;
    float k;
    k = smoothstep(0.35, 0.65, max(scree, sandMask) + (s.a - g.a) * 0.55);
    albedo = mix(albedo, s.rgb, k);
    ng = mix(ng, rel(q, 2.0, 31.0) * 0.8, k);
    k = smoothstep(0.30, 0.70, forest + (f.a - 0.5) * 0.4);
    albedo = mix(albedo, f.rgb, k);
    ng = mix(ng, rel(q, 4.0, 43.0) * 0.9, k);
    k = smoothstep(0.35, 0.65, rockMask + (r.a - g.a) * 0.55);
    vec2 rx = rel(vec2(q.y, P.y), 1.0, 68.0) * 1.3 + rel(vec2(q.y, P.y), 1.0, 340.0) * 0.8;
    vec2 ry = rel(q, 1.0, 68.0) * 1.3 + rel(q.yx, 1.0, 340.0) * 0.8;
    vec2 rz = rel(vec2(P.x, P.y), 1.0, 68.0) * 1.3 + rel(vec2(P.y, P.x), 1.0, 340.0) * 0.8;
    vec3 rockN = normalize(N + vec3(0.0, -rx.y, -rx.x) * bw.x + vec3(-ry.x, 0.0, ry.y) * bw.y + vec3(-rz.x, -rz.y, 0.0) * bw.z);
    albedo = mix(albedo, r.rgb, k);
    vec3 Nb = normalize(mix(normalize(N + vec3(-ng.x, 0.0, ng.y) * 0.7), rockN, k));
    k = smoothstep(0.35, 0.62, snow + (w.a - 0.5) * 0.25);
    albedo = mix(albedo, w.rgb, k);
    Nb = normalize(mix(Nb, N, k * 0.9));
    albedo = mix(albedo, vec3(0.52, 0.68, 0.80), ice);

    // Desert ground reads warmer; the city floor is dusty.
    albedo = mix(albedo, albedo * vec3(1.28, 1.04, 0.74), desert * 0.8);
    albedo = mix(albedo, albedo * vec3(0.62, 0.64, 0.66), cityArea * 0.5);

    // Surface detail stays under the terrain lighting, river and atmosphere.
    vec2 satelliteUv = vec2(
      (P.x - uSatelliteRect.x) / uSatelliteRect.z,
      1.0 - (P.z - uSatelliteRect.y) / uSatelliteRect.w
    );
    float inSatelliteMap =
      step(0.0, satelliteUv.x) * step(satelliteUv.x, 1.0) *
      step(0.0, satelliteUv.y) * step(satelliteUv.y, 1.0);
    vec3 satelliteColor = texture2D(uSatelliteMap, clamp(satelliteUv, 0.001, 0.999)).rgb;
    // Low plains read as water in the satellite picture; let the ground
    // texture show through there so the land looks like land, not sea.
    float satBlend = inSatelliteMap * mix(0.35, 0.88, smoothstep(4.0, 40.0, h));
    albedo = mix(albedo, satelliteColor, satBlend);

    // ---- Lighting -----------------------------------------------------------
    float ndl = max(dot(Nb, normalize(uSunDir)), 0.0);
    // Moving cloud shadows; same noise field as the cloud deck.
    vec2 cp = P.xz * 0.00022 + uCloudOffset * 0.00022 + vec2(uTime * 0.000012, 0.0);
    float cloudField = fbm(cp * 2.4 + vec2(3.1, 7.7));
    float cloudShadow = smoothstep(0.46, 0.70, cloudField) * uCloudCoverage;
    float sunVis = 1.0 - cloudShadow * 0.62;
    // Mountain shade from the 6 x 7 km shadow-height map.
    float shadeV = shadeVisibility(P, 34.0);
    float groundY = shadeTerrain(P);

    // Simple bounce/sky ambient, stronger on upward faces. In shade the cool
    // sky light keeps the rock, snow and grass detail visible.
    vec3 ambient = uAmbient * (0.55 + 0.45 * Nb.y) * mix(1.25, 1.0, shadeV);
    vec3 lit = albedo * (ambient + uSunColor * ndl * sunVis * shadeV);
    // Slight specular glint on snow and ice.
    vec3 V = normalize(cameraPosition - P);
    vec3 H = normalize(V + normalize(uSunDir));
    float spec = pow(max(dot(Nb, H), 0.0), 48.0) * (snow * 0.35 + ice * 0.55 + 0.02) * sunVis;
    lit += uSunColor * spec;
    // ---- White mist near the ground (from mistAt) --------------------------
    float agl = max(P.y - groundY, 0.0);
    float mist = mistAt(agl, P.xz) * uMistAmount;
    lit = mix(lit, vec3(0.86, 0.91, 0.96) * (0.55 + 0.45 * shadeV), clamp(mist * 0.06, 0.0, 0.12));
    // Aerial perspective is applied once for everything in the atmosphere pass.

    gl_FragColor = vec4(lit, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function createTerrainMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0.4, 0.6, 0.3).normalize() },
      uSunColor: { value: new THREE.Color(1.0, 0.95, 0.86) },
      uAmbient: { value: new THREE.Color(0.32, 0.40, 0.52) },
      uSkyZenith: { value: new THREE.Color(0.1, 0.3, 0.65) },
      uFogColor: { value: new THREE.Color(0.62, 0.74, 0.9) },
      uFogDensity: { value: 0.00005 },
      uCloudOffset: { value: new THREE.Vector2() },
      uCloudCoverage: { value: 0.45 },
      uTime: { value: 0 },
      uSnowLine: { value: 1480 },
      uMistAmount: { value: 1 },
      uSatelliteMap: { value: null },
      uSatelliteRect: { value: new THREE.Vector4(0, 0, 1, 1) },
      uShadeTex: { value: null },
      uShadeRect: { value: new THREE.Vector4(0, 0, 1, 1) },
      uShadeStrength: { value: 1 },
      uGround: { value: PLACEHOLDER_GROUND },
      uRelief: { value: PLACEHOLDER_RELIEF },
    },
    vertexShader: TERRAIN_VERT,
    fragmentShader: TERRAIN_FRAG,
  });
}

// One-pixel stand-ins until the real ground pictures have loaded.
const PLACEHOLDER_GROUND = new THREE.DataTexture(new Uint8Array([112, 118, 96, 255]), 1, 1);
PLACEHOLDER_GROUND.needsUpdate = true;
const PLACEHOLDER_RELIEF = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
PLACEHOLDER_RELIEF.needsUpdate = true;

// ============================================================================
// PINE FOREST
// ============================================================================

const PINE_BLOCK = 300;
const PINE_KEEP = 1350;

const PINE_VERT = /* glsl */ `
  attribute vec3 color;
  varying vec3 vColor;
  varying vec3 vNormalW;
  void main() {
    vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
    vNormalW = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal);
    vColor = color;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const PINE_FRAG = /* glsl */ `
  precision highp float;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uAmbient;
  varying vec3 vColor;
  varying vec3 vNormalW;
  void main() {
    vec3 N = normalize(vNormalW);
    if (!gl_FrontFacing) N = -N;
    float ndl = max(dot(N, normalize(uSunDir)), 0.0);
    vec3 col = vColor * (uAmbient * (0.60 + 0.40 * N.y) + uSunColor * (0.22 + 0.78 * ndl));
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/** Simple pine: a short trunk and three open cones. One unit is one tree height. */
function makePineGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const paint = (g: THREE.BufferGeometry, c: [number, number, number]): THREE.BufferGeometry => {
    const n = g.attributes.position.count;
    const col = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.set(c, i * 3);
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    return g;
  };
  const trunk = paint(new THREE.CylinderGeometry(0.022, 0.034, 0.30, 4, 1, true).toNonIndexed(), [0.085, 0.055, 0.032]);
  trunk.translate(0, 0.15, 0);
  parts.push(trunk);
  const tiers: [number, number, number, [number, number, number]][] = [
    [0.235, 0.46, 0.10, [0.030, 0.072, 0.026]],
    [0.195, 0.42, 0.36, [0.038, 0.086, 0.032]],
    [0.150, 0.36, 0.62, [0.050, 0.104, 0.038]],
  ];
  for (const [r, hgt, y, col] of tiers) {
    const c = paint(new THREE.ConeGeometry(r, hgt, 6, 1, true).toNonIndexed(), col);
    c.translate(0, y + hgt / 2, 0);
    parts.push(c);
  }
  let total = 0;
  for (const p of parts) total += p.attributes.position.count;
  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  const col = new Float32Array(total * 3);
  let off = 0;
  for (const p of parts) {
    pos.set(p.attributes.position.array as Float32Array, off * 3);
    nor.set(p.attributes.normal.array as Float32Array, off * 3);
    col.set(p.attributes.color.array as Float32Array, off * 3);
    off += p.attributes.position.count;
    p.dispose();
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return geo;
}

/**
 * Chance that a pine stands at (x, z). Pines grow on forest floor: gentle ground
 * below 400 m, away from the city, the desert and the canyon slot.
 */
export function pineSpot(x: number, z: number): number {
  if (x > 19500) return 0; // desert
  if (Math.hypot(x - CITY.x, z - CITY.z) < CITY.radius + 850) return 0; // city
  const h = terrainHeight(x, z);
  if (h < 8 || h > 430) return 0;
  const n = valueNoise(x * 0.0035, z * 0.0035, 7) * 0.65 + valueNoise(x * 0.014, z * 0.014, 11) * 0.35;
  if (n < 0.44) return 0;
  const e = 6;
  const dx = terrainHeight(x + e, z) - terrainHeight(x - e, z);
  const dz = terrainHeight(x, z + e) - terrainHeight(x, z - e);
  const ny = 1 / Math.hypot(dx / (2 * e), dz / (2 * e), 1);
  if (ny < 0.85) return 0;
  return Math.min(0.85, (n - 0.40) * 1.7) * smoothstep(0.85, 0.93, ny);
}

// ============================================================================
// GEOMETRY CLIPMAPS
// ============================================================================

interface ClipLevel {
  spacing: number;
  cells: number;
  blockSize: number;
  half: number;
  blocks: Map<string, THREE.Mesh>;
  skipBelow: number;
}

interface TerrainBlockJob {
  level: number;
  bx: number;
  bz: number;
  dist: number;
}

/**
 * Geometry clipmap terrain.
 *
 * Vertex spacing grows toward the horizon, with extra samples on distant rings
 * to preserve regional ridgelines. Each level is a set of independently
 * generated blocks centred on the aircraft, so only a few blocks are rebuilt
 * when the aircraft crosses a block boundary. Coarser levels are drawn under
 * finer ones with a depth bias; the outer rings cover the loaded corridor DEM.
 */
export class Terrain {
  readonly group = new THREE.Group();
  readonly material: THREE.ShaderMaterial;
  readonly baseSpacing: number;
  readonly levels: ClipLevel[] = [];
  private scene: THREE.Scene;
  private pending = new Set<string>();
  private pineMat: THREE.ShaderMaterial;
  private pineGeo: THREE.BufferGeometry;
  private pineBlocks = new Map<string, THREE.InstancedMesh>();
  private buildQueue: TerrainBlockJob[] = [];
  private buildScheduled = false;
  private currentX = 0;
  private currentZ = 0;
  private disposed = false;

  constructor(scene: THREE.Scene, quality: Quality = 'medium', erosion?: { canyon: ErosionField; strike: ErosionField }) {
    this.scene = scene;
    this.group.name = 'terrain-clipmaps';
    scene.add(this.group);
    if (erosion) {
      canyonErosion = erosion.canyon;
      strikeErosion = erosion.strike;
    }
    const params = qualityParams(quality);
    this.material = createTerrainMaterial();
    this.baseSpacing = params.baseSpacing;

    // Ground and bump pictures for the splatting shader.
    const texLoader = new THREE.TextureLoader();
    texLoader.load('assets/tex/ground.webp', (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = 8;
      this.material.uniforms.uGround.value = tex;
    }, undefined, () => { /* missing picture: keep the stand-in */ });
    texLoader.load('assets/tex/relief.webp', (tex) => {
      tex.colorSpace = THREE.NoColorSpace;
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = 8;
      this.material.uniforms.uRelief.value = tex;
    }, undefined, () => { /* missing picture: keep the stand-in */ });

    // Pines share the sun and ambient uniforms with the land.
    this.pineGeo = makePineGeometry();
    this.pineMat = new THREE.ShaderMaterial({
      uniforms: {
        uSunDir: this.material.uniforms.uSunDir,
        uSunColor: this.material.uniforms.uSunColor,
        uAmbient: this.material.uniforms.uAmbient,
      },
      vertexShader: PINE_VERT,
      fragmentShader: PINE_FRAG,
      side: THREE.DoubleSide,
    });
    // Vertex spacings: base * 2^level.
    // Keep block footprints fixed while refining distant rings to preserve ridgelines.
    for (let l = 0; l < params.levels; l++) {
      const blockSize = this.baseSpacing * Math.pow(2, l) * 12;
      const cells =
        l === params.levels - 1 ? 64 : l === params.levels - 2 ? 32 : l >= params.levels - 3 ? 24 : 12;
      const spacing = blockSize / cells;
      const level: ClipLevel = {
        spacing,
        cells,
        blockSize,
        half: 2,
        blocks: new Map(),
        skipBelow: l === 0 ? 0 : l === 1 ? 0 : l === 2 ? 1 : l === 3 ? 2 : 3,
      };
      this.levels.push(level);
    }
  }

  private makeBlock(levelIndex: number, bx: number, bz: number): THREE.Mesh {
    const level = this.levels[levelIndex];
    const n = level.cells + 1;
    const spacing = level.spacing;
    const wx = bx * level.blockSize;
    const wz = bz * level.blockSize;
    const positions = new Float32Array(n * n * 3);
    for (let j = 0; j < n; j++) {
      const z = wz + j * spacing;
      for (let i = 0; i < n; i++) {
        const idx = (j * n + i) * 3;
        const x = wx + i * spacing;
        positions[idx] = i * spacing;
        const height =
          levelIndex === this.levels.length - 1 ? sampleGeographicHeight(x, z) : terrainHeight(x, z);
        // Keep sea-level DEM samples and uncovered far-field vertices below
        // the ocean plane; coplanar terrain causes large clipmap-shaped z-fights.
        positions[idx + 1] = height === null || height <= 0.25 ? -2 : height;
        positions[idx + 2] = j * spacing;
      }
    }
    const indices = new Uint16Array(level.cells * level.cells * 6);
    let p = 0;
    for (let j = 0; j < level.cells; j++) {
      for (let i = 0; i < level.cells; i++) {
        const a = j * n + i;
        const b = a + 1;
        const c = a + n;
        const d = c + 1;
        indices[p++] = a;
        indices[p++] = c;
        indices[p++] = b;
        indices[p++] = b;
        indices[p++] = c;
        indices[p++] = d;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setIndex(new THREE.BufferAttribute(indices, 1));
    geo.computeVertexNormals();
    geo.computeBoundingSphere();
    const mat = this.material.clone();
    mat.uniforms = this.material.uniforms;
    mat.polygonOffset = true;
    mat.polygonOffsetFactor = 1.0 + levelIndex * 1.2;
    mat.polygonOffsetUnits = 1.0 + levelIndex * 1.6;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(wx, 0, wz);
    mesh.name = `clip-${levelIndex}-${bx}-${bz}`;
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.frustumCulled = true;
    mesh.renderOrder = 10 - levelIndex;
    mesh.receiveShadow = false;
    mesh.castShadow = false;
    return mesh;
  }

  private wanted(levelIndex: number, cx: number, cz: number): string[] {
    const level = this.levels[levelIndex];
    const cbx = Math.floor(cx / level.blockSize);
    const cbz = Math.floor(cz / level.blockSize);
    const out: string[] = [];
    for (let oz = -level.half; oz <= level.half; oz++) {
      for (let ox = -level.half; ox <= level.half; ox++) {
        const bx = cbx + ox;
        const bz = cbz + oz;
        const key = `${bx},${bz}`;
        if (!level.blocks.has(key)) out.push(key);
      }
    }
    // Prioritise blocks closest to the aircraft.
    out.sort((a, b) => {
      const [ax, az] = a.split(',').map(Number);
      const [bx2, bz2] = b.split(',').map(Number);
      return Math.abs(ax - cbx) + Math.abs(az - cbz) - (Math.abs(bx2 - cbx) + Math.abs(bz2 - cbz));
    });
    return out;
  }

  /**
   * Stream clipmap blocks around the camera.
   * @param agl height above ground; levels smaller than the height are skipped.
   * @param budget maximum number of new blocks generated this call.
   */
  update(x: number, z: number, budget = 12, agl = 0): void {
    this.currentX = x;
    this.currentZ = z;
    const skippedBelow = agl > 2600 ? 3 : agl > 1300 ? 2 : agl > 500 ? 1 : 0;
    const queue: TerrainBlockJob[] = [];
    for (let l = 0; l < this.levels.length; l++) {
      const level = this.levels[l];
      const cbx = Math.floor(x / level.blockSize);
      const cbz = Math.floor(z / level.blockSize);
      // Remove blocks only once they are well outside the window, so a fresh
      // ring is built before the old one disappears (no holes during fast flight).
      for (const [key, mesh] of level.blocks) {
        const [bx, bz] = key.split(',').map(Number);
        if (Math.abs(bx - cbx) > level.half + 2 || Math.abs(bz - cbz) > level.half + 2) {
          this.group.remove(mesh);
          mesh.geometry.dispose();
          (mesh.material as THREE.Material).dispose();
          level.blocks.delete(key);
        }
      }
      if (l < skippedBelow && l < level.skipBelow + skippedBelow - (skippedBelow - level.skipBelow > 0 ? 0 : 0)) {
        // When high above the ground, the fine rings are far outside the view
        // and are skipped until the aircraft descends again.
        if (l < skippedBelow) continue;
      }
      for (const key of this.wanted(l, x, z)) {
        const [bx, bz] = key.split(',').map(Number);
        queue.push({ level: l, bx, bz, dist: Math.abs(bx - cbx) + Math.abs(bz - cbz) });
      }
    }
    queue.sort((a, b) => a.level - b.level || a.dist - b.dist);
    this.buildQueue = this.buildQueue.filter((job) => {
      const level = this.levels[job.level];
      const centerX = Math.floor(x / level.blockSize);
      const centerZ = Math.floor(z / level.blockSize);
      const keep =
        job.level >= skippedBelow &&
        Math.abs(job.bx - centerX) <= level.half + 2 &&
        Math.abs(job.bz - centerZ) <= level.half + 2;
      if (!keep) this.pending.delete(`${job.level}:${job.bx},${job.bz}`);
      return keep;
    });
    for (const job of queue) {
      const key = `${job.level}:${job.bx},${job.bz}`;
      if (!this.pending.has(key)) {
        this.pending.add(key);
        this.buildQueue.push(job);
      }
    }
    this.buildQueue.sort((a, b) => a.level - b.level || a.dist - b.dist);
    // Build the nearest blocks right away so the ground under and ahead of the
    // aircraft is never missing while the async queue catches up.
    let syncBuilt = 0;
    const syncBudget = Math.min(budget, 6);
    while (this.buildQueue.length > 0 && syncBuilt < syncBudget) {
      const job = this.buildQueue[0];
      const level = this.levels[job.level];
      const centerX = Math.floor(x / level.blockSize);
      const centerZ = Math.floor(z / level.blockSize);
      if (Math.abs(job.bx - centerX) > level.half + 2 || Math.abs(job.bz - centerZ) > level.half + 2) {
        this.buildQueue.shift();
        this.pending.delete(`${job.level}:${job.bx},${job.bz}`);
        continue;
      }
      const blockKey = `${job.bx},${job.bz}`;
      if (level.blocks.has(blockKey)) {
        this.buildQueue.shift();
        this.pending.delete(`${job.level}:${job.bx},${job.bz}`);
        continue;
      }
      this.buildQueue.shift();
      this.pending.delete(`${job.level}:${job.bx},${job.bz}`);
      const mesh = this.makeBlock(job.level, job.bx, job.bz);
      this.group.add(mesh);
      level.blocks.set(blockKey, mesh);
      syncBuilt++;
    }
    this.scheduleBuilds();
    // Plant pine blocks near the aircraft, but only a couple per frame so the
    // height queries do not stall the frame.
    this.updatePines(x, z, 1);
  }

  /** Stream pine blocks around the aircraft: build those near, drop those far. */
  private updatePines(x: number, z: number, budget: number): void {
    const cbx = Math.floor(x / PINE_BLOCK);
    const cbz = Math.floor(z / PINE_BLOCK);
    const R = Math.ceil(PINE_KEEP / PINE_BLOCK);
    for (const [key, mesh] of this.pineBlocks) {
      const [bx, bz] = key.split(',').map(Number);
      if (Math.abs(bx - cbx) > R + 1 || Math.abs(bz - cbz) > R + 1) {
        this.group.remove(mesh);
        mesh.dispose();
        this.pineBlocks.delete(key);
      }
    }
    const todo: { bx: number; bz: number; d: number }[] = [];
    for (let oz = -R; oz <= R; oz++) {
      for (let ox = -R; ox <= R; ox++) {
        const bx = cbx + ox;
        const bz = cbz + oz;
        const cx = (bx + 0.5) * PINE_BLOCK;
        const cz = (bz + 0.5) * PINE_BLOCK;
        const d = Math.hypot(cx - x, cz - z);
        if (d > PINE_KEEP) continue;
        const key = `${bx},${bz}`;
        if (!this.pineBlocks.has(key)) todo.push({ bx, bz, d });
      }
    }
    todo.sort((a, b) => a.d - b.d);
    const start = performance.now();
    let built = 0;
    const limit = Math.min(todo.length, budget);
    for (let i = 0; i < limit && (built === 0 || performance.now() - start < 3); i++) {
      const t = todo[i];
      const mesh = this.buildPineBlock(t.bx, t.bz);
      if (mesh) {
        this.group.add(mesh);
        this.pineBlocks.set(`${t.bx},${t.bz}`, mesh);
      }
      built++;
    }
  }

  private buildPineBlock(bx: number, bz: number): THREE.InstancedMesh | null {
    const x0 = bx * PINE_BLOCK;
    const z0 = bz * PINE_BLOCK;
    const step = 7.5;
    const n = Math.round(PINE_BLOCK / step);
    // Small fixed-seed generator, so the same block always holds the same trees.
    let s = (Math.imul(bx, 73856093) ^ Math.imul(bz, 19349663) ^ 0x9e3779b9) >>> 0;
    const rnd = (): number => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const xs: number[] = [];
    const ys: number[] = [];
    const zs: number[] = [];
    const rot: number[] = [];
    const scaleW: number[] = [];
    const scaleH: number[] = [];
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const x = x0 + (i + rnd()) * step;
        const z = z0 + (j + rnd()) * step;
        const r1 = rnd();
        const r2 = rnd();
        const r3 = rnd();
        const p = pineSpot(x, z);
        if (p <= 0 || r1 > p) continue;
        const y = terrainHeight(x, z);
        const shrink = 1 - 0.35 * clamp((y - 250) / 180, 0, 1);
        const hgt = (9 + r2 * 11) * shrink;
        xs.push(x);
        ys.push(y - 0.4);
        zs.push(z);
        rot.push(r3 * 6.2832);
        scaleW.push(hgt * (0.72 + 0.35 * r2));
        scaleH.push(hgt);
      }
    }
    const countTrees = xs.length;
    if (countTrees === 0) return null;
    const mesh = new THREE.InstancedMesh(this.pineGeo, this.pineMat, countTrees);
    mesh.name = `pines-${bx}-${bz}`;
    mesh.frustumCulled = true;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    const m = new THREE.Matrix4();
    const quat = new THREE.Quaternion();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const up = new THREE.Vector3(0, 1, 0);
    for (let i = 0; i < countTrees; i++) {
      pos.set(xs[i], ys[i], zs[i]);
      quat.setFromAxisAngle(up, rot[i]);
      scl.set(scaleW[i], scaleH[i], scaleW[i]);
      m.compose(pos, quat, scl);
      mesh.setMatrixAt(i, m);
    }
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingSphere();
    return mesh;
  }

  private scheduleBuilds(): void {
    if (this.buildScheduled || this.disposed || this.buildQueue.length === 0) return;
    this.buildScheduled = true;
    requestAnimationFrame(() => {
      this.buildScheduled = false;
      if (this.disposed) return;
      let built = 0;
      // Spend only a short slice of the frame, so fast machines fill every ring
      // at once and slow machines still finish at least one block per frame.
      const slice = 8;
      const start = performance.now();
      while (this.buildQueue.length > 0 && (built === 0 || performance.now() - start < slice)) {
        const job = this.buildQueue.shift()!;
        const key = `${job.level}:${job.bx},${job.bz}`;
        this.pending.delete(key);
        const level = this.levels[job.level];
        const cbx = Math.floor(this.currentX / level.blockSize);
        const cbz = Math.floor(this.currentZ / level.blockSize);
        if (Math.abs(job.bx - cbx) > level.half + 2 || Math.abs(job.bz - cbz) > level.half + 2) continue;
        const blockKey = `${job.bx},${job.bz}`;
        if (level.blocks.has(blockKey)) continue;
        const mesh = this.makeBlock(job.level, job.bx, job.bz);
        this.group.add(mesh);
        level.blocks.set(blockKey, mesh);
        built++;
      }
      this.scheduleBuilds();
    });
  }

  private buildBlockImmediately(levelIndex: number, bx: number, bz: number): void {
    const level = this.levels[levelIndex];
    const key = `${bx},${bz}`;
    const queueKey = `${levelIndex}:${key}`;
    if (level.blocks.has(key)) return;
    this.pending.delete(queueKey);
    this.buildQueue = this.buildQueue.filter((job) => `${job.level}:${job.bx},${job.bz}` !== queueKey);
    const mesh = this.makeBlock(levelIndex, bx, bz);
    this.group.add(mesh);
    level.blocks.set(key, mesh);
  }

  /** Prime nearby detail and a coarse far-field backdrop, then stream the rest. */
  prime(x: number, z: number): void {
    this.update(x, z, 12, 0);
    const farLevelIndex = this.levels.length - 1;
    const farLevel = this.levels[farLevelIndex];
    const farX = Math.floor(x / farLevel.blockSize);
    const farZ = Math.floor(z / farLevel.blockSize);
    for (let dz = -farLevel.half; dz <= farLevel.half; dz++) {
      for (let dx = -farLevel.half; dx <= farLevel.half; dx++) {
        this.buildBlockImmediately(farLevelIndex, farX + dx, farZ + dz);
      }
    }
    for (let l = 0; l < farLevelIndex; l++) {
      const level = this.levels[l];
      const centerX = Math.floor(x / level.blockSize);
      const centerZ = Math.floor(z / level.blockSize);
      // Build every ring the window holds, not only the nearest blocks. A
      // missing ring shows the sea plane between the trees and the hills.
      for (let dz = -level.half; dz <= level.half; dz++) {
        for (let dx = -level.half; dx <= level.half; dx++) {
          this.buildBlockImmediately(l, centerX + dx, centerZ + dz);
        }
      }
    }
    // A first ring of pines near the start point; the rest stream in as you fly.
    this.updatePines(x, z, 6);
  }

  /** Number of terrain triangles currently resident (for debug / performance UI). */
  triangleCount(): number {
    let tris = 0;
    for (const level of this.levels) tris += level.blocks.size * level.cells * level.cells * 2;
    return tris;
  }

  blockCount(): number {
    let n = 0;
    for (const level of this.levels) n += level.blocks.size;
    return n;
  }

  clearBlocks(): void {
    this.buildQueue = [];
    this.pending.clear();
    for (const level of this.levels) {
      for (const mesh of level.blocks.values()) {
        this.group.remove(mesh);
        mesh.geometry.dispose();
        (mesh.material as THREE.Material).dispose();
      }
      level.blocks.clear();
    }
    for (const mesh of this.pineBlocks.values()) {
      this.group.remove(mesh);
      mesh.dispose();
    }
    this.pineBlocks.clear();
  }

  dispose(): void {
    this.disposed = true;
    this.clearBlocks();
    this.pineGeo.dispose();
    this.pineMat.dispose();
    this.scene.remove(this.group);
    this.material.dispose();
  }
}

// ============================================================================
// OCEAN
// ============================================================================

const OCEAN_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;
const OCEAN_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vWorldPos;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uSkyZenith;
  uniform vec3 uSkyHorizon;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform float uTime;
  ${SHADE_GLSL}

  float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float noise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1,0)), f.x), mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y);
  }
  float waves(vec2 p, float t) {
    return noise(p * 0.001 + vec2(t * 0.004, t * 0.002)) * 0.55 +
           noise(p * 0.0025 + vec2(-t * 0.006, t * 0.003)) * 0.3 +
           noise(p * 0.005 + vec2(t * 0.009, -t * 0.005)) * 0.15;
  }
  float waterShade(vec3 P) {
    vec3 dx = vec3(58.0, 0.0, 0.0);
    vec3 dz = vec3(0.0, 0.0, 58.0);
    return shadeVisibility(P, 28.0) * 0.4 +
      (shadeVisibility(P + dx, 28.0) + shadeVisibility(P - dx, 28.0) +
       shadeVisibility(P + dz, 28.0) + shadeVisibility(P - dz, 28.0)) * 0.15;
  }
  void main() {
    vec3 P = vWorldPos;
    vec2 p = P.xz;
    float t = uTime;
    float oceanDist = length(cameraPosition - P);
    // Calm the small wave normals with distance so the far sea does not sparkle.
    float e = 4.0 + oceanDist * 0.0025;
    float h0 = waves(p, t);
    float hx = waves(p + vec2(e, 0.0), t);
    float hz = waves(p + vec2(0.0, e), t);
    float waveAmp = 0.48 * exp(-oceanDist * 0.00022);
    vec3 N = normalize(vec3((h0 - hx) * waveAmp, 1.0, (h0 - hz) * waveAmp));
    vec3 V = normalize(cameraPosition - P);
    vec3 L = normalize(uSunDir);
    float fres = pow(1.0 - max(dot(N, V), 0.0), 4.0);
    fres = clamp(0.06 + fres * 0.86, 0.0, 1.0);
    float crest = smoothstep(0.58, 0.82, h0);
    vec3 deep = mix(vec3(0.012, 0.07, 0.11), vec3(0.025, 0.16, 0.20), h0);
    vec3 shallow = vec3(0.06, 0.30, 0.34);
    deep = mix(deep, shallow, crest * 0.35);
    vec3 R = reflect(-V, N);
    float ry = clamp(R.y, 0.0, 1.0);
    vec3 skyRef = mix(uSkyHorizon, uSkyZenith, pow(ry, 0.55));
    skyRef *= mix(0.60, 0.86, smoothstep(2500.0, 30000.0, oceanDist));
    vec3 col = mix(deep, skyRef, fres);
    vec3 H = normalize(L + V);
    float spec = pow(max(dot(N, H), 0.0), 72.0) * 0.30 + pow(max(dot(N, H), 0.0), 18.0) * 0.045;
    // Water falls into the mountain shade like the land around it.
    // The shade map is sampled at roughly 47 m per texel. A small cross-filter
    // keeps mountain shadows on water without exposing the map's grid.
    float shadeV = waterShade(vec3(P.x, 0.0, P.z));
    col += uSunColor * spec * shadeV;
    col = mix(col * vec3(0.82, 0.88, 0.96), col, mix(0.65, 1.0, shadeV));
    float foam = smoothstep(0.88, 0.98, h0) * (0.3 + 0.7 * noise(p * 0.008 + t * 0.004)) * exp(-oceanDist * 0.00020);
    col = mix(col, vec3(0.82, 0.90, 0.94), foam * 0.045 * (0.4 + 0.6 * shadeV));
    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export interface Ocean {
  mesh: THREE.Mesh;
  material: THREE.ShaderMaterial;
}

export function createOcean(scene: THREE.Scene): Ocean {
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0.4, 0.6, 0.3).normalize() },
      uSunColor: { value: new THREE.Color(1, 0.95, 0.86) },
      uSkyZenith: { value: new THREE.Color(0.1, 0.3, 0.65) },
      uSkyHorizon: { value: new THREE.Color(0.65, 0.8, 0.95) },
      uFogColor: { value: new THREE.Color(0.62, 0.74, 0.9) },
      uFogDensity: { value: 0.00005 },
      uTime: { value: 0 },
      uShadeTex: { value: null },
      uShadeRect: { value: new THREE.Vector4(0, 0, 1, 1) },
      uShadeStrength: { value: 1 },
    },
    vertexShader: OCEAN_VERT,
    fragmentShader: OCEAN_FRAG,
  });
  const geo = new THREE.PlaneGeometry(260000, 260000, 1, 1);
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.y = 0;
  mesh.name = 'ocean';
  mesh.renderOrder = -5;
  mesh.frustumCulled = false;
  scene.add(mesh);
  return { mesh, material };
}
