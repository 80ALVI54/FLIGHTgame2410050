export const DEG = Math.PI / 180;
export const RAD = 180 / Math.PI;

export function clamp(v: number, a: number, b: number): number {
  return v < a ? a : v > b ? b : v;
}

export function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

export function smoothstep(a: number, b: number, x: number): number {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
}

/** Frame-rate independent exponential smoothing. */
export function damp(current: number, target: number, lambda: number, dt: number): number {
  return lerp(current, target, 1 - Math.exp(-lambda * dt));
}

export function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

export function wrap360(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

/** Deterministic 32-bit hash -> [0,1). */
export function hash2(ix: number, iz: number, seed = 0): number {
  let h = Math.imul(ix | 0, 374761393) ^ Math.imul(iz | 0, 668265263) ^ Math.imul(seed | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function fade(t: number): number {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Smooth value noise, range [0,1]. */
export function valueNoise(x: number, z: number, seed = 0): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fade(fx);
  const v = fade(fz);
  const a = hash2(ix, iz, seed);
  const b = hash2(ix + 1, iz, seed);
  const c = hash2(ix, iz + 1, seed);
  const d = hash2(ix + 1, iz + 1, seed);
  return lerp(lerp(a, b, u), lerp(c, d, u), v);
}

/** Fractal brownian motion, range [0,1]. */
export function fbm(x: number, z: number, octaves = 4, seed = 0, lacunarity = 2.03, gain = 0.5): number {
  let amp = 0.5;
  let sum = 0;
  let norm = 0;
  let px = x;
  let pz = z;
  for (let i = 0; i < octaves; i++) {
    sum += amp * valueNoise(px, pz, seed + i * 131);
    norm += amp;
    px = px * lacunarity + 13.7;
    pz = pz * lacunarity - 7.3;
    amp *= gain;
  }
  return sum / norm;
}

/** Ridged multifractal, range [0,1]; high sharp ridges. */
export function ridged(x: number, z: number, octaves = 4, seed = 0, lacunarity = 2.07, gain = 0.52): number {
  let amp = 0.5;
  let sum = 0;
  let norm = 0;
  let px = x;
  let pz = z;
  let weight = 1;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(valueNoise(px, pz, seed + i * 171) * 2 - 1);
    const r = n * n * weight;
    weight = clamp(r * 1.7, 0, 1);
    sum += r * amp;
    norm += amp;
    px = px * lacunarity + 5.1;
    pz = pz * lacunarity + 9.7;
    amp *= gain;
  }
  return sum / norm;
}

export class RNG {
  private state: number;
  constructor(seed = 1337) {
    this.state = (seed >>> 0) || 1;
  }
  next(): number {
    // Mulberry32
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  range(a: number, b: number): number {
    return a + (b - a) * this.next();
  }
  int(a: number, b: number): number {
    return Math.floor(this.range(a, b + 1));
  }
  pick<T>(arr: T[]): T {
    return arr[Math.floor(this.next() * arr.length) % arr.length];
  }
}

export function randomUnitVector(rand: () => number): [number, number, number] {
  const u = rand() * 2 - 1;
  const a = rand() * Math.PI * 2;
  const s = Math.sqrt(1 - u * u);
  return [s * Math.cos(a), u, s * Math.sin(a)];
}
