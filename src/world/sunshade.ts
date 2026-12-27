import * as THREE from 'three';
import { clamp } from '../core/math';
import { terrainHeight } from './terrain';

// ============================================================================
// SUN SHADE: a 6 x 7 km map of how high the mountain shadow stands above ground
// ============================================================================
//
// Every cell of the map stores:
//   R = ground height (m)
//   G = top of the shadow at that spot: the ground plus the height of the
//       highest mountain shadow that falls on it (m). A point P is in shade
//       when P.y < G (and P.xz is inside the map).
//
// The map follows the camera. Terrain heights are sampled in chunks over a few
// frames (the analytic height function is not cheap), then the shadow tops are
// raymarched toward the sun.

export const SHADE_W = 128; // cells across X
export const SHADE_H = 148; // cells across Z
export const SHADE_SIZE_X = 6000; // metres covered in X
export const SHADE_SIZE_Z = 7000; // metres covered in Z
const HEIGHT_STEP = 64; // metres between terrain height samples in the job grid
const HEIGHT_BUDGET = 4200; // height samples computed per frame

/** GLSL shared by every surface that stands in the mountain shade. */
export const SHADE_GLSL = /* glsl */ `
uniform sampler2D uShadeTex;
uniform vec4 uShadeRect; // originX, originZ, 1/sizeX, 1/sizeZ
uniform float uShadeStrength;
float shadeVisibility(vec3 P, float soft) {
  vec2 uv = (P.xz - uShadeRect.xy) * uShadeRect.zw;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 1.0;
  float top = texture2D(uShadeTex, uv).g;
  float v = smoothstep(-soft * 0.2, soft, P.y - top + soft * 0.15);
  return mix(1.0, v, uShadeStrength);
}
float shadeTerrain(vec3 P) {
  vec2 uv = (P.xz - uShadeRect.xy) * uShadeRect.zw;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return 0.0;
  return texture2D(uShadeTex, uv).r;
}
`;

export class SunShade {
  readonly texture: THREE.DataTexture;
  readonly uniforms: {
    uShadeTex: { value: THREE.DataTexture };
    uShadeRect: { value: THREE.Vector4 };
    uShadeStrength: { value: number };
  };
  private data: Float32Array;
  /** Legacy path materials (MeshStandardMaterial) that read the map. */
  private materials = new Set<THREE.Material>();
  private glslVersion = 0;

  // Active map rectangle (the one currently in the texture).
  private activeX = 0;
  private activeZ = 0;

  // Job state (next map being prepared).
  private job: {
    centreX: number;
    centreZ: number;
    sunDir: THREE.Vector3;
    x0: number;
    z0: number;
    nx: number;
    nz: number;
    heights: Float32Array;
    cursor: number;
    heightsDone: boolean;
    tanEl: number;
    sunHX: number;
    sunHZ: number;
    maxLen: number;
    rowsDone: number;
  } | null = null;

  private builtKey = '';

  constructor() {
    this.data = new Float32Array(SHADE_W * SHADE_H * 4);
    for (let i = 0; i < SHADE_W * SHADE_H; i++) {
      this.data[i * 4] = 0;
      this.data[i * 4 + 1] = 1e6; // lit by default
      this.data[i * 4 + 3] = 1;
    }
    const tex = new THREE.DataTexture(this.data, SHADE_W, SHADE_H, THREE.RGBAFormat, THREE.FloatType);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    this.texture = tex;
    this.uniforms = {
      uShadeTex: { value: tex },
      uShadeRect: { value: new THREE.Vector4(-SHADE_SIZE_X / 2, -SHADE_SIZE_Z / 2, 1 / SHADE_SIZE_X, 1 / SHADE_SIZE_Z) },
      uShadeStrength: { value: 1 },
    };
  }

  setStrength(v: number): void {
    this.uniforms.uShadeStrength.value = v;
  }

  /** Request a new map centred near (cx, cz) for the current sun. */
  markDirty(cx: number, cz: number, sunDir: THREE.Vector3): void {
    const elev = Math.asin(clamp(sunDir.y, -1, 1));
    const tanEl = clamp(Math.tan(elev), 0.08, 4.0);
    const sunHX = sunDir.x;
    const sunHZ = sunDir.z;
    const hl = Math.hypot(sunHX, sunHZ) || 1;
    const hx = sunHX / hl;
    const hz = sunHZ / hl;
    const key = `${Math.round(sunDir.x * 1000)},${Math.round(sunDir.y * 1000)},${Math.round(sunDir.z * 1000)}`;
    const moved = Math.hypot(cx - this.activeX, cz - this.activeZ);
    if (this.job) {
      const jm = Math.hypot(cx - this.job.centreX, cz - this.job.centreZ);
      // Let a running job finish while the aircraft is still near its centre.
      if (jm < 2600 && key === this.builtKey) return;
    } else if (moved < 1600 && key === this.builtKey) {
      return;
    }
    this.builtKey = key;

    // Footprint and the margin toward the sun where shadows come from.
    const fx0 = cx - SHADE_SIZE_X / 2;
    const fz0 = cz - SHADE_SIZE_Z / 2;
    const fx1 = fx0 + SHADE_SIZE_X;
    const fz1 = fz0 + SHADE_SIZE_Z;
    const maxLen = Math.min(9000, 2300 / tanEl + 200);
    const mx = hx * maxLen;
    const mz = hz * maxLen;
    const xMin = Math.min(fx0, fx0 + mx) - HEIGHT_STEP;
    const xMax = Math.max(fx1, fx1 + mx) + HEIGHT_STEP;
    const zMin = Math.min(fz0, fz0 + mz) - HEIGHT_STEP;
    const zMax = Math.max(fz1, fz1 + mz) + HEIGHT_STEP;
    const nx = Math.ceil((xMax - xMin) / HEIGHT_STEP) + 1;
    const nz = Math.ceil((zMax - zMin) / HEIGHT_STEP) + 1;
    this.job = {
      centreX: cx,
      centreZ: cz,
      sunDir: sunDir.clone(),
      x0: xMin,
      z0: zMin,
      nx,
      nz,
      heights: new Float32Array(nx * nz),
      cursor: 0,
      heightsDone: false,
      tanEl,
      sunHX: hx,
      sunHZ: hz,
      maxLen,
      rowsDone: 0,
    };
  }

  /** Sample the job's height grid (bilinear), clamped to the grid. */
  private gridHeight(j: NonNullable<SunShade['job']>, x: number, z: number): number {
    const gx = clamp((x - j.x0) / HEIGHT_STEP, 0, j.nx - 1.001);
    const gz = clamp((z - j.z0) / HEIGHT_STEP, 0, j.nz - 1.001);
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    const tx = gx - ix;
    const tz = gz - iz;
    const i = iz * j.nx + ix;
    const h = j.heights;
    const a = h[i];
    const b = h[i + 1];
    const c = h[i + j.nx];
    const d = h[i + j.nx + 1];
    return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
  }

  /**
   * Advance the current job. Call once per frame. Returns true when a new map
   * was uploaded this frame.
   */
  update(forceAll = false): boolean {
    const j = this.job;
    if (!j) return false;
    // 1. Fill terrain heights in small chunks.
    if (!j.heightsDone) {
      const total = j.nx * j.nz;
      const end = forceAll ? total : Math.min(total, j.cursor + HEIGHT_BUDGET);
      for (let idx = j.cursor; idx < end; idx++) {
        const ix = idx % j.nx;
        const iz = (idx / j.nx) | 0;
        j.heights[idx] = terrainHeight(j.x0 + ix * HEIGHT_STEP, j.z0 + iz * HEIGHT_STEP);
      }
      j.cursor = end;
      if (end >= total) j.heightsDone = true;
      return false;
    }

    // 2. Compute the shadow top for the footprint rows and upload.
    const data = this.data;
    const ox = j.centreX - SHADE_SIZE_X / 2;
    const oz = j.centreZ - SHADE_SIZE_Z / 2;
    const cellX = SHADE_SIZE_X / SHADE_W;
    const cellZ = SHADE_SIZE_Z / SHADE_H;
    const stepD = HEIGHT_STEP;
    const steps = Math.max(1, Math.floor((j.maxLen + stepD) / stepD));
    // Process a block of rows per frame to keep the frame smooth.
    const rowsPerFrame = 40;
    const rowEnd = forceAll ? SHADE_H : Math.min(SHADE_H, j.rowsDone + rowsPerFrame);
    for (let r = j.rowsDone; r < rowEnd; r++) {
      const z = oz + (r + 0.5) * cellZ;
      for (let c = 0; c < SHADE_W; c++) {
        const x = ox + (c + 0.5) * cellX;
        const ground = this.gridHeight(j, x, z);
        let top = ground;
        // March away from this point toward the sun (horizontal projection).
        for (let s = 2; s <= steps; s++) {
          const d = s * stepD;
          const h = this.gridHeight(j, x + j.sunHX * d, z + j.sunHZ * d);
          const t = h - j.tanEl * d;
          if (t > top) top = t;
        }
        if (ground < 0) top = Math.max(top, 0.5);
        const o = (r * SHADE_W + c) * 4;
        data[o] = Math.max(ground, -100);
        data[o + 1] = top;
        data[o + 2] = 0;
        data[o + 3] = 1;
      }
    }
    j.rowsDone = rowEnd;
    if (rowEnd >= SHADE_H) {
      this.texture.needsUpdate = true;
      this.activeX = j.centreX;
      this.activeZ = j.centreZ;
      this.uniforms.uShadeRect.value.set(ox, oz, 1 / SHADE_SIZE_X, 1 / SHADE_SIZE_Z);
      this.job = null;
      // Refresh custom shaders (MeshStandardMaterial uniforms share objects).
      return true;
    }
    return false;
  }

  /** Finish the pending map immediately (used at mission start). */
  completeNow(): void {
    let guard = 0;
    while (this.job && guard++ < 4) {
      this.update(true);
    }
  }

  /** True when no job is running and the uploaded map covers (x, z). */
  isReadyAt(x: number, z: number): boolean {
    return this.job === null && this.covers(x, z);
  }

  /** True when the terrain shade map currently covers (x, z). */
  covers(x: number, z: number): boolean {
    const r = this.uniforms.uShadeRect.value;
    const u = (x - r.x) * r.z;
    const v = (z - r.y) * r.w;
    return u >= 0 && u <= 1 && v >= 0 && v <= 1;
  }

  /** Footprint centre of the map in the texture. */
  get centreX(): number {
    return this.activeX;
  }
  get centreZ(): number {
    return this.activeZ;
  }

  /**
   * Inject the mountain shade into a MeshStandardMaterial / MeshPhysicalMaterial
   * (trees, aircraft, jets). Direct sun light is multiplied by visibility;
   * sky/ambient light and reflections stay, so shade keeps its detail.
   */
  applyToStandard(mat: THREE.Material): void {
    if (this.materials.has(mat)) return;
    const std = mat as THREE.MeshStandardMaterial;
    if (!(std as unknown as { isMeshStandardMaterial?: boolean }).isMeshStandardMaterial) return;
    this.materials.add(mat);
    const self = this;
    const key = `sunshade-${++this.glslVersion}`;
    std.onBeforeCompile = (shader) => {
      shader.uniforms.uShadeTex = self.uniforms.uShadeTex;
      shader.uniforms.uShadeRect = self.uniforms.uShadeRect;
      shader.uniforms.uShadeStrength = self.uniforms.uShadeStrength;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vShadeWorld;')
        .replace(
          '#include <project_vertex>',
          `#include <project_vertex>
          {
            vec4 shadePos = vec4(transformed, 1.0);
            #ifdef USE_INSTANCING
              shadePos = instanceMatrix * shadePos;
            #endif
            shadePos = modelMatrix * shadePos;
            vShadeWorld = shadePos.xyz;
          }`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vShadeWorld;
          ${SHADE_GLSL}`,
        )
        .replace(
          '#include <opaque_fragment>',
          `{
            float shadeV = shadeVisibility(vShadeWorld, 3.0);
            reflectedLight.directDiffuse *= mix(0.10, 1.0, shadeV);
            reflectedLight.directSpecular *= shadeV;
            // A little sky fill keeps shaded jets easy to see.
            reflectedLight.indirectDiffuse *= mix(1.0, 1.18, 1.0 - shadeV);
          }
          #include <opaque_fragment>`,
        );
    };
    std.customProgramCacheKey = () => key;
    std.needsUpdate = true;
  }
}
