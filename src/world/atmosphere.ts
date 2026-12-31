import * as THREE from 'three';
import { clamp, fbm, smoothstep } from '../core/math';

// ============================================================================
// PHYSICAL ATMOSPHERE (Rayleigh + a little Mie), shared by sky, fog and lights
// ============================================================================
//
// The sky is not a painted gradient any more. For every direction in a small
// lookup picture (96 x 48) we step along the view ray through the air, add the
// sunlight that is scattered toward the camera at every step (more blue than
// red: betaR is ~5.7x larger in blue than in red), and store the result.
// The picture is rebuilt when the sun moves or the aircraft climbs.
//
// The same picture is read by the aerial-perspective pass to decide how much
// sky light replaces an object's colour with distance, and by the lights so
// the sun turns orange when it is low.

export const ATMOS = {
  TOP: 60000, // top of the air, metres
  HR: 8000, // Rayleigh scale height
  HM: 1200, // Mie / aerosol scale height
  betaR: [5.8e-6, 13.5e-6, 33.1e-6] as [number, number, number], // 1/m (R, G, B)
  betaM: 2.6e-6, // Mie extinction (1/m), mostly a soft halo near the sun
  mieScatter: 0.85,
  g: 0.76, // Mie forward-peaked phase
  sunIntensity: 58,
  // Soft knee inside the picture itself: the long horizon path would
  // otherwise build up far more red than the eye (or multiple scattering) sees.
  lutCompress: 0.45,
  // Extra multiple-scattering boost: blue scatters again and again, so the
  // sky is bluer than a single-scatter integral says.
  msBoost: 1.9,
};

export const SKY_LUT_W = 96;
export const SKY_LUT_H = 48;

/** Air thickness for land, relative to real air. Six was too much and 1.2 made
 * the sky's bright haze wash nearby hills blue. 0.3 keeps close hills green
 * and only turns the far peaks hazy blue. */
export const LAND_AIR_SCALE = 0.3;

export function rayleighPhase(mu: number): number {
  return (3 / (16 * Math.PI)) * (1 + mu * mu);
}

export function miePhase(mu: number, g = ATMOS.g): number {
  const g2 = g * g;
  const denom = Math.pow(Math.max(1e-4, 1 + g2 - 2 * g * mu), 1.5);
  return ((1 - g2) / (4 * Math.PI * (2 + g2))) * ((1 + mu * mu) / denom);
}

/** Sunlight that survives the air on the way down, per channel. */
export function sunTransmittance(sunDir: THREE.Vector3): [number, number, number] {
  const airmass = 1 / Math.max(sunDir.y, 0.035);
  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const tau = ATMOS.betaR[c] * ATMOS.HR * airmass + ATMOS.betaM * ATMOS.HM * airmass;
    out[c] = Math.exp(-tau);
  }
  return out;
}

/**
 * Sun colour for lighting: white when high, orange when low. The red channel
 * is normalised and the warm bias fades out as the sun climbs.
 */
export function sunLightColor(sunDir: THREE.Vector3, out = new THREE.Color()): THREE.Color {
  const t = sunTransmittance(sunDir);
  const r = Math.max(1e-4, t[0]);
  const el = Math.asin(clamp(sunDir.y, -1, 1));
  const high = smoothstep(20 * (Math.PI / 180), 58 * (Math.PI / 180), el);
  const w = high * 0.62;
  const g = clamp(t[1] / r, 0, 1) * (1 - w) + w;
  const b = clamp(t[2] / r, 0, 1) * (1 - w) + w;
  return out.setRGB(1, g, b);
}

/** Sun light strength: a low sun is dimmer as well as warmer. */
export function sunLightStrength(sunDir: THREE.Vector3): number {
  const el = Math.asin(clamp(sunDir.y, -1, 1)) * (180 / Math.PI);
  return 0.78 + 0.22 * smoothstep(4, 34, el);
}

// ----------------------------------------------------------------------------
// City dusk
// ----------------------------------------------------------------------------

const DUSK_CENTER = { x: 8500, z: 13500, radius: 2850 };

/** 1 at the city, 0 well outside it. The city sits in a pink-orange dusk. */
export function duskAt(x: number, z: number): number {
  const d = Math.hypot(x - DUSK_CENTER.x, z - DUSK_CENTER.z);
  return 1 - smoothstep(DUSK_CENTER.radius + 1200, DUSK_CENTER.radius + 6500, d);
}

export const DUSK_GLSL = /* glsl */ `
float duskAt(vec2 xz) {
  float d = length(xz - vec2(8500.0, 13500.0));
  return 1.0 - smoothstep(4050.0, 9350.0, d);
}
`;

// ----------------------------------------------------------------------------
// Mist (white mist near the ground; thickest at the surface)
// ----------------------------------------------------------------------------

/** White-mist density 0..1. `agl` is height above the ground in metres. */
export function mistAt(agl: number, x = 0, z = 0): number {
  const h = Math.max(0, agl);
  const layer = Math.exp(-h / 260) * 0.8 + Math.exp(-h / 1100) * 0.2;
  const mistPatch = 0.55 + 0.45 * fbm(x * 0.0011 + 3.1, z * 0.0011 - 1.7, 2, 41);
  return clamp(layer * mistPatch, 0, 1);
}

/** GLSL twin of mistAt(). `agl` = height above the ground, `xz` = world xz. */
export const MIST_GLSL = /* glsl */ `
float mistHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float mistNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mistHash(i), mistHash(i + vec2(1.0, 0.0)), f.x), mix(mistHash(i + vec2(0.0, 1.0)), mistHash(i + vec2(1.0, 1.0)), f.x), f.y);
}
float mistAt(float agl, vec2 xz) {
  float h = max(agl, 0.0);
  float layer = exp(-h / 260.0) * 0.8 + exp(-h / 1100.0) * 0.2;
  float mistPatch = 0.55 + 0.45 * mix(mistNoise(xz * 0.0011 + vec2(3.1, -1.7)), mistNoise(xz * 0.0026 + vec2(-2.0, 4.0)), 0.5);
  return clamp(layer * mistPatch, 0.0, 1.0);
}
`;

// ----------------------------------------------------------------------------
// Sky lookup picture
// ----------------------------------------------------------------------------

/** Shared GLSL to read the sky picture. Needs uSkyLut and uSunDir uniforms. */
export const SKY_LUT_GLSL = /* glsl */ `
vec2 skyLutUV(vec3 dir, vec3 sunDir) {
  float el = asin(clamp(dir.y, -0.2, 1.0));
  float azS = atan(sunDir.x, -sunDir.z);
  float azD = atan(dir.x, -dir.z);
  float d = azD - azS;
  d = atan(sin(d), cos(d));
  float u = d / 6.2831853 + 0.5;
  float v = clamp(el / 1.5707963, 0.0, 1.0);
  return vec2(u, v);
}
vec3 skyRadiance(vec3 dir, sampler2D lut, vec3 sunDir) {
  vec3 d = normalize(dir);
  float sd = 0.001;
  if (d.y < sd) {
    vec3 hs = texture2D(lut, skyLutUV(vec3(d.x, sd, d.z), sunDir)).rgb;
    return hs * mix(0.35, 1.0, smoothstep(-0.16, sd, d.y));
  }
  return texture2D(lut, skyLutUV(d, sunDir)).rgb;
}
`;

export class Atmosphere {
  readonly texture: THREE.DataTexture;
  private data: Float32Array;
  private lastSun = new THREE.Vector3(NaN, NaN, NaN);
  private lastAlt = -1e9;
  private tmpDir = new THREE.Vector3();
  private tmpSunH = new THREE.Vector3();
  private tmpPerp = new THREE.Vector3();
  /** Sun radiance colour used by the lights and effects (white high, orange low). */
  readonly sunColor = new THREE.Color(1, 1, 1);
  /** Zenith/horizon samples of the current picture. */
  readonly zenith = new THREE.Color();
  readonly horizon = new THREE.Color();
  readonly fog = new THREE.Color();
  altitude = 0;
  revisions = 0;

  constructor() {
    this.data = new Float32Array(SKY_LUT_W * SKY_LUT_H * 4);
    const tex = new THREE.DataTexture(this.data, SKY_LUT_W, SKY_LUT_H, THREE.RGBAFormat, THREE.FloatType);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    this.texture = tex;
  }

  /** Rebuild the picture if the sun or the altitude changed enough. */
  update(sunDir: THREE.Vector3, altitude: number, force = false): boolean {
    const alt = clamp(altitude, 0, 16000);
    const sunMoved =
      force ||
      this.lastSun.distanceToSquared(sunDir) > 1e-8 ||
      Math.abs(alt - this.lastAlt) > 140;
    if (!sunMoved) {
      if (force) this.rebuild(sunDir, alt);
      return false;
    }
    this.lastSun.copy(sunDir);
    this.lastAlt = alt;
    this.rebuild(sunDir, alt);
    return true;
  }

  /** Must be called after a rebuild to refresh the JS-side colour samples. */
  private rebuild(sunDir: THREE.Vector3, alt: number): void {
    const W = SKY_LUT_W;
    const H = SKY_LUT_H;
    const data = this.data;
    const sd = sunDir.clone().normalize();
    const sunH = this.tmpSunH.set(sd.x, 0, sd.z);
    if (sunH.lengthSq() < 1e-6) sunH.set(1, 0, 0);
    sunH.normalize();
    const perp = this.tmpPerp.set(-sunH.z, 0, sunH.x);
    const br = ATMOS.betaR;
    const bm = ATMOS.betaM;
    const bms = bm * ATMOS.mieScatter;
    const g = ATMOS.g;
    const sunAir = 1 / Math.max(sd.y, 0.05);
    const S = { R: 0, G: 0, B: 0 };
    const dir = this.tmpDir;
    const N = 18;

    for (let j = 0; j < H; j++) {
      const el = ((j + 0.5) / H) * (Math.PI / 2);
      const ce = Math.cos(el);
      const se = Math.sin(el);
      for (let i = 0; i < W; i++) {
        const dAz = ((i + 0.5) / W - 0.5) * Math.PI * 2;
        const ca = Math.cos(dAz);
        const sa = Math.sin(dAz);
        dir.set(sunH.x * ca + perp.x * sa, 0, sunH.z * ca + perp.z * sa).multiplyScalar(ce);
        dir.y = se;
        const mu = clamp(dir.x * sd.x + dir.y * sd.y + dir.z * sd.z, -1, 1);
        const pR = rayleighPhase(mu);
        const pM = miePhase(mu, g);
        const tmax = Math.min(260000, (ATMOS.TOP - alt) / Math.max(dir.y, 0.02));
        let tPrev = 0;
        let trR = 1;
        let trG = 1;
        let trB = 1;
        S.R = 0;
        S.G = 0;
        S.B = 0;
        for (let k = 1; k <= N; k++) {
          const t = tmax * Math.pow(k / N, 2.6);
          const ds = t - tPrev;
          const tm = tPrev + ds * 0.5;
          tPrev = t;
          const h = Math.max(0, alt + dir.y * tm);
          const dR = Math.exp(-h / ATMOS.HR);
          const dM = Math.exp(-h / ATMOS.HM);
          // Sunlight reaching this point along the sun direction.
          const sR = Math.exp(-(br[0] * ATMOS.HR * dR + bm * ATMOS.HM * dM) * sunAir);
          const sG = Math.exp(-(br[1] * ATMOS.HR * dR + bm * ATMOS.HM * dM) * sunAir);
          const sB = Math.exp(-(br[2] * ATMOS.HR * dR + bm * ATMOS.HM * dM) * sunAir);
          // Scattering source (Rayleigh by channel, Mie grey).
          const scR = br[0] * dR * pR + bms * dM * pM;
          const scG = br[1] * dR * pR + bms * dM * pM;
          const scB = br[2] * dR * pR + bms * dM * pM;
          S.R += trR * scR * sR * ds;
          S.G += trG * scG * sG * ds;
          S.B += trB * scB * sB * ds;
          // View transmittance to the next step (mid-point).
          trR *= Math.exp(-(br[0] * dR + bm * dM) * ds);
          trG *= Math.exp(-(br[1] * dR + bm * dM) * ds);
          trB *= Math.exp(-(br[2] * dR + bm * dM) * ds);
        }
        // Rough multiple-scattering correction: blue scatters repeatedly.
        const kMs = ATMOS.msBoost;
        const o = (j * W + i) * 4;
        const kc = ATMOS.lutCompress;
        let cr = S.R * ATMOS.sunIntensity * (1 + kMs * 0.046);
        let cg = S.G * ATMOS.sunIntensity * (1 + kMs * 0.108);
        let cb = S.B * ATMOS.sunIntensity * (1 + kMs * 0.265);
        cr /= 1 + cr * kc;
        cg /= 1 + cg * kc;
        cb /= 1 + cb * kc;
        data[o] = cr;
        data[o + 1] = cg;
        data[o + 2] = cb;
        data[o + 3] = 1;
      }
    }
    this.texture.needsUpdate = true;
    this.revisions++;
    this.altitude = alt;

    // Sample colours for lights, fog and effects.
    this.sunColor.copy(sunLightColor(sd));
    this.sampleDir(0, 1, 0, this.zenith);
    // Horizon away from the sun (average of both sides) so fog is not blown
    // out by the forward Mie glow that lives only around the sun.
    const hzA = this.sampleDir(perp.x, 0.03, perp.z, new THREE.Color());
    const hzB = this.sampleDir(-perp.x, 0.03, -perp.z, new THREE.Color());
    this.horizon.copy(hzA).add(hzB).multiplyScalar(0.5);
    this.fog.copy(this.horizon);
  }

  /** CPU sample of the current sky picture (linear radiance). */
  sampleDir(dx: number, dy: number, dz: number, out = new THREE.Color()): THREE.Color {
    const len = Math.hypot(dx, dy, dz) || 1;
    dx /= len;
    dy = clamp(dy / len, 0, 1);
    dz /= len;
    const sd = this.lastSun;
    const azS = Math.atan2(sd.x, -sd.z);
    const azD = Math.atan2(dx, -dz);
    let d = azD - azS;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    const el = Math.asin(clamp(dy, -1, 1));
    let u = d / (Math.PI * 2) + 0.5;
    u = u - Math.floor(u);
    const v = clamp(el / (Math.PI / 2), 0, 1);
    const fx = u * SKY_LUT_W - 0.5;
    const fy = v * (SKY_LUT_H - 1);
    const x0 = Math.floor(fx);
    const y0 = clamp(Math.floor(fy), 0, SKY_LUT_H - 1);
    const y1 = clamp(y0 + 1, 0, SKY_LUT_H - 1);
    const tx = fx - x0;
    const ty = fy - y0;
    const data = this.data;
    const W = SKY_LUT_W;
    const H = SKY_LUT_H;
    const at = (xx: number, yy: number, c: number) => data[(yy * W + ((xx % W) + W) % W) * 4 + c];
    const r = (at(x0, y0, 0) * (1 - tx) + at(x0 + 1, y0, 0) * tx) * (1 - ty) + (at(x0, y1, 0) * (1 - tx) + at(x0 + 1, y1, 0) * tx) * ty;
    const g = (at(x0, y0, 1) * (1 - tx) + at(x0 + 1, y0, 1) * tx) * (1 - ty) + (at(x0, y1, 1) * (1 - tx) + at(x0 + 1, y1, 1) * tx) * ty;
    const b = (at(x0, y0, 2) * (1 - tx) + at(x0 + 1, y0, 2) * tx) * (1 - ty) + (at(x0, y1, 2) * (1 - tx) + at(x0 + 1, y1, 2) * tx) * ty;
    return out.setRGB(r, g, b);
  }
}
