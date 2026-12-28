import * as THREE from 'three';
import { clamp, RNG, smoothstep } from '../core/math';
import { CITY } from './terrain';
import { solveWFC, type WFCTile } from './wfc';
import type { SkySystem } from './sky';
import type { SunShade } from './sunshade';

// ============================================================================
// WAVE FUNCTION COLLAPSE CITY LAYOUT
// ============================================================================

// Edge bits: N=1, E=2, S=4, W=8
const N_BIT = 1;
const E_BIT = 2;
const S_BIT = 4;
const W_BIT = 8;

interface TileDef {
  name: string;
  edges: number;
  kind: 'road' | 'office' | 'residential' | 'industrial' | 'park';
}

const TILES: TileDef[] = [
  { name: 'cross', edges: N_BIT | E_BIT | S_BIT | W_BIT, kind: 'road' },
  { name: 'straight_h', edges: E_BIT | W_BIT, kind: 'road' },
  { name: 'straight_v', edges: N_BIT | S_BIT, kind: 'road' },
  { name: 'corner_ne', edges: N_BIT | E_BIT, kind: 'road' },
  { name: 'corner_nw', edges: N_BIT | W_BIT, kind: 'road' },
  { name: 'corner_se', edges: S_BIT | E_BIT, kind: 'road' },
  { name: 'corner_sw', edges: S_BIT | W_BIT, kind: 'road' },
  { name: 'tee_new', edges: N_BIT | E_BIT | W_BIT, kind: 'road' },
  { name: 'tee_sew', edges: E_BIT | S_BIT | W_BIT, kind: 'road' },
  { name: 'tee_nsw', edges: N_BIT | S_BIT | W_BIT, kind: 'road' },
  { name: 'tee_nes', edges: N_BIT | E_BIT | S_BIT, kind: 'road' },
  { name: 'office', edges: 0, kind: 'office' },
  { name: 'residential', edges: 0, kind: 'residential' },
  { name: 'industrial', edges: 0, kind: 'industrial' },
  { name: 'park', edges: 0, kind: 'park' },
];
const TILE_COUNT = TILES.length;
const FULL_MASK = (1 << TILE_COUNT) - 1;
const T_OFFICE = 11;
const T_RESIDENTIAL = 12;
const T_INDUSTRIAL = 13;
const T_PARK = 14;
const T_STRAIGHT_H = 1;
const NONROAD_MASK = (1 << T_OFFICE) | (1 << T_RESIDENTIAL) | (1 << T_INDUSTRIAL) | (1 << T_PARK);
const ROAD_MASK = (1 << 11) - 1;

// Directions: N (-z), E (+x), S (+z), W (-x)
const DX = [0, 1, 0, -1];
const DZ = [-1, 0, 1, 0];
const BIT = [N_BIT, E_BIT, S_BIT, W_BIT];
const OPP_BIT = [S_BIT, W_BIT, N_BIT, E_BIT];

// compat[dir][tile] = bitmask of tiles allowed in the neighbouring cell in direction dir.
const COMPAT: number[][] = [];
for (let dir = 0; dir < 4; dir++) {
  const arr: number[] = [];
  for (let a = 0; a < TILE_COUNT; a++) {
    let mask = 0;
    for (let b = 0; b < TILE_COUNT; b++) {
      const aHas = (TILES[a].edges & BIT[dir]) !== 0;
      const bHas = (TILES[b].edges & OPP_BIT[dir]) !== 0;
      if (aHas === bHas) mask |= 1 << b;
    }
    arr.push(mask);
  }
  COMPAT.push(arr);
}

function popcount(m: number): number {
  let c = 0;
  while (m) {
    m &= m - 1;
    c++;
  }
  return c;
}

export interface CityLayout {
  N: number;
  cells: number[]; // pass 1: street/plot tile indices
  pass2: number[]; // pass 2: building massing profile indices
  pass3: number[]; // pass 3: facade style indices
  riverCol: number;
  roadCells: number;
  buildingCells: number;
  connectedRoads: number;
  removedIslands: number;
}

const WFC_TILES: WFCTile[] = TILES.map((t) => ({
  name: t.name,
  sockets: [
    (t.edges & N_BIT) ? 1 : 0,
    (t.edges & E_BIT) ? 1 : 0,
    (t.edges & S_BIT) ? 1 : 0,
    (t.edges & W_BIT) ? 1 : 0,
  ] as [number, number, number, number],
  weight: t.kind === 'road' ? 0.14 : t.kind === 'office' ? 1.2 : t.kind === 'residential' ? 1.0 : t.kind === 'industrial' ? 0.9 : 1.0,
}));

const MASSING_TILES: WFCTile[] = [
  { name: 'empty', sockets: [0, 0, 0, 0], weight: 0.5 },
  { name: 'low', sockets: [0, 0, 0, 0], weight: 1.0 },
  { name: 'mid', sockets: [0, 0, 0, 0], weight: 1.4 },
  { name: 'tall', sockets: [0, 0, 0, 0], weight: 1.1 },
  { name: 'tower', sockets: [0, 0, 0, 0], weight: 0.5 },
  { name: 'stepped', sockets: [0, 0, 0, 0], weight: 0.9 },
];

const FACADE_TILES: WFCTile[] = [
  { name: 'bronze', sockets: [0, 0, 0, 0], weight: 1.0 },
  { name: 'brick', sockets: [0, 0, 0, 0], weight: 1.0 },
  { name: 'stone', sockets: [0, 0, 0, 0], weight: 1.0 },
  { name: 'glass', sockets: [0, 0, 0, 0], weight: 1.0 },
  { name: 'white', sockets: [0, 0, 0, 0], weight: 0.8 },
  { name: 'metal', sockets: [0, 0, 0, 0], weight: 0.7 },
];

function chooseNonroad(x: number, z: number, N: number, rng: RNG): number {
  const cx = (N - 1) / 2;
  const d = Math.hypot((x - cx) / (N / 2), (z - cx) / (N / 2));
  const r = rng.next();
  if (d > 0.72 && r < 0.45) return T_INDUSTRIAL;
  if (d < 0.45 && r < 0.55) return T_OFFICE;
  if (r < 0.72) return T_RESIDENTIAL;
  if (r < 0.95) return T_PARK;
  return T_OFFICE;
}

/** Solve the city with three WFC passes: streets, massing, facades. */
export function generateCityLayout(N: number): CityLayout {
  if (N % 2 === 0) N += 1;
  const riverCol = (N - 1) / 2;
  const mid = (N - 1) / 2;

  const weightsFor = (x: number, z: number, t: number): number => {
    const cx = mid;
    const d = Math.hypot((x - cx) / (N / 2), (z - cx) / (N / 2));
    const tile = TILES[t];
    if (tile.kind === 'road') return 0.14;
    if (tile.kind === 'office') return 1.1 + 3.4 * Math.pow(1 - clamp(d, 0, 1), 2.0);
    if (tile.kind === 'residential') return 2.4 + 2.8 * clamp(d, 0, 1);
    if (tile.kind === 'industrial') return 0.9 + 3.2 * smoothstep(0.52, 1.02, d);
    return 1.3;
  };

  const pins: { x: number; z: number; mask: number }[] = [];
  const straightIdx = TILES.findIndex((t) => t.name === 'straight_v');
  const crossIdx = TILES.findIndex((t) => t.name === 'cross');
  for (let z = 1; z < N - 1; z++) {
    const isCross = (z % 6 === 0) || (z % 7 === 0) || z === 2 || z === N - 3;
    pins.push({ x: riverCol, z, mask: 1 << (isCross ? crossIdx : straightIdx) });
  }
  let cells: number[] | null = null;
  for (let attempt = 0; attempt < 40 && !cells; attempt++) {
    cells = solveWFC(N, WFC_TILES, 0x1f3a + attempt * 7919, {
      pins,
      maxBacktracks: 8000,
      weightFn: weightsFor,
    });
  }


  if (!cells) {
    // Deterministic fallback avenue.
    cells = new Array(N * N).fill(T_OFFICE);
    for (let z = 0; z < N; z++) for (let x = 0; x < N; x++) {
      if (x === riverCol) cells[z * N + x] = TILES.findIndex((t) => t.name === (z % 6 === 0 ? 'cross' : 'straight_v'));
    }
  }

  // Largest connected road component; islands become non-road.
  const comp = new Int32Array(N * N).fill(-1);
  const comps: number[][] = [];
  for (let idx = 0; idx < N * N; idx++) {
    const t = cells[idx];
    if (comp[idx] !== -1 || !(ROAD_MASK & (1 << t))) continue;
    const id = comps.length;
    const list: number[] = [];
    const stack = [idx];
    comp[idx] = id;
    while (stack.length) {
      const cur = stack.pop()!;
      list.push(cur);
      const cx = cur % N;
      const cz = (cur / N) | 0;
      const edges = TILES[cells[cur]].edges;
      for (let dir = 0; dir < 4; dir++) {
        if (!(edges & BIT[dir])) continue;
        const nx = cx + DX[dir];
        const nz = cz + DZ[dir];
        if (nx < 0 || nz < 0 || nx >= N || nz >= N) continue;
        const nIdx = nz * N + nx;
        if (comp[nIdx] !== -1) continue;
        if (!(TILES[cells[nIdx]].edges & OPP_BIT[dir])) continue;
        comp[nIdx] = id;
        stack.push(nIdx);
      }
    }
    comps.push(list);
  }
  let largest = 0;
  for (let i = 1; i < comps.length; i++) if (comps[i].length > comps[largest].length) largest = i;
  let removedIslands = 0;
  const rng = new RNG(0x55aa);
  for (let i = 0; i < comps.length; i++) {
    if (i === largest) continue;
    for (const idx of comps[i]) {
      cells[idx] = chooseNonroad(idx % N, (idx / N) | 0, N, rng);
      removedIslands++;
    }
  }
  // River/avenue column non-road -> park.
  for (let z = 0; z < N; z++) {
    const idx = z * N + riverCol;
    if (cells[idx] !== T_STRAIGHT_H && !(ROAD_MASK & (1 << cells[idx]))) cells[idx] = T_PARK;
  }

  // Pass 2: building massing (WFC). Bias centre to tall/tower profiles.
  const massWeights = (x: number, z: number, t: number): number => {
    const d = Math.hypot((x - mid) / (N / 2), (z - mid) / (N / 2));
    const central = 1 - clamp(d, 0, 1);
    const base = MASSING_TILES[t].weight;
    // tower/stepped more likely near centre, low more likely at edges.
    if (t === 4) return base * (0.4 + 1.6 * central);
    if (t === 5) return base * (0.6 + 1.2 * central);
    if (t === 3) return base * (0.7 + 0.9 * central);
    if (t === 1) return base * (1.4 - 0.9 * central);
    return base;
  };
  let pass2 = solveWFC(N, MASSING_TILES, 0x9e37 + 7, { maxBacktracks: 4000, weightFn: massWeights });
  if (!pass2) pass2 = new Array(N * N).fill(1);
  // Roads become 'empty' massing.
  for (let idx = 0; idx < N * N; idx++) {
    if (ROAD_MASK & (1 << cells[idx])) pass2[idx] = 0;
  }

  // Pass 3: facade styles (WFC).
  let pass3 = solveWFC(N, FACADE_TILES, 0x9e37 + 11, { maxBacktracks: 4000 });
  if (!pass3) pass3 = new Array(N * N).fill(0);
  for (let idx = 0; idx < N * N; idx++) {
    if (ROAD_MASK & (1 << cells[idx])) pass3[idx] = 0;
  }

  let roadCells = 0;
  let buildingCells = 0;
  let connectedRoads = 0;
  for (let idx = 0; idx < N * N; idx++) {
    if (ROAD_MASK & (1 << cells[idx])) {
      roadCells++;
    } else if (cells[idx] !== T_PARK) buildingCells++;
  }
  connectedRoads = roadCells;
  return { N, cells, pass2, pass3, riverCol, roadCells, buildingCells, connectedRoads, removedIslands };
}

// ============================================================================
// GEOMETRY BUILDERS
// ============================================================================

class FacadeBuilder {
  pos: number[] = [];
  nor: number[] = [];
  uv: number[] = [];
  info: number[] = [];
  idx: number[] = [];

  private quad(
    p: [number, number, number][],
    n: [number, number, number],
    uvs: [number, number][],
    info: [number, number, number, number],
  ): void {
    const base = this.pos.length / 3;
    for (let i = 0; i < 4; i++) {
      this.pos.push(p[i][0], p[i][1], p[i][2]);
      this.nor.push(n[0], n[1], n[2]);
      this.uv.push(uvs[i][0], uvs[i][1]);
      this.info.push(info[0], info[1], info[2], info[3]);
    }
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  addBox(cx: number, y0: number, cz: number, w: number, h: number, d: number, seed: number, kind: number): void {
    const x0 = cx - w / 2;
    const x1 = cx + w / 2;
    const z0 = cz - d / 2;
    const z1 = cz + d / 2;
    const y1 = y0 + h;
    // Large rooms, like the reference city: 8.5 m wide bays and 4.8 m storeys.
    void kind;
    const cellW = 8.5;
    const cellH = 4.8;
    const colsX = Math.max(1, Math.round(d / cellW));
    const colsZ = Math.max(1, Math.round(w / cellW));
    const rows = Math.max(1, Math.round(h / cellH));

    // +X face
    this.quad([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], [1, 0, 0], [[0, 0], [1, 0], [1, 1], [0, 1]], [colsX, rows, seed, kind]);
    // -X face
    this.quad([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], [[0, 0], [1, 0], [1, 1], [0, 1]], [colsX, rows, seed + 0.31, kind]);
    // +Z face
    this.quad([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], [[0, 0], [1, 0], [1, 1], [0, 1]], [colsZ, rows, seed + 0.62, kind]);
    // -Z face
    this.quad([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], [0, 0, -1], [[0, 0], [1, 0], [1, 1], [0, 1]], [colsZ, rows, seed + 0.93, kind]);
    // Roof (uv.x = -1 marks roof; uv.y packs local roof coordinates for noise)
    this.quad([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [0, 1, 0], [[-1, 0.25], [-1, 0.75], [-1, 0.5], [-1, 0.1]], [-1, 0, seed, kind]);
  }

  build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geo.setAttribute('aInfo', new THREE.Float32BufferAttribute(this.info, 4));
    geo.setIndex(this.idx);
    geo.computeBoundingSphere();
    return geo;
  }
}

class SolidBuilder {
  pos: number[] = [];
  nor: number[] = [];
  col: number[] = [];
  idx: number[] = [];

  private quad(p: number[][], n: [number, number, number], c: [number, number, number]): void {
    const base = this.pos.length / 3;
    for (let i = 0; i < 4; i++) {
      this.pos.push(p[i][0], p[i][1], p[i][2]);
      this.nor.push(n[0], n[1], n[2]);
      this.col.push(c[0], c[1], c[2]);
    }
    this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  addBox(cx: number, y0: number, cz: number, w: number, h: number, d: number, c: [number, number, number]): void {
    const x0 = cx - w / 2;
    const x1 = cx + w / 2;
    const z0 = cz - d / 2;
    const z1 = cz + d / 2;
    const y1 = y0 + h;
    this.quad([[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], [1, 0, 0], c);
    this.quad([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0], c);
    this.quad([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1], c);
    this.quad([[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], [0, 0, -1], c);
    this.quad([[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], [0, 1, 0], c);
  }

  addStripY(x1: number, z1: number, x2: number, z2: number, width: number, y: number, c: [number, number, number]): void {
    const dx = x2 - x1;
    const dz = z2 - z1;
    const len = Math.hypot(dx, dz);
    if (len < 1e-4) return;
    const px = (-dz / len) * width * 0.5;
    const pz = (dx / len) * width * 0.5;
    this.quad([[x1 - px, y, z1 - pz], [x1 + px, y, z1 + pz], [x2 + px, y, z2 + pz], [x2 - px, y, z2 - pz]], [0, 1, 0], c);
  }

  /** Sloped or flat quad given in CCW order viewed from the front. */
  addTopQuad(p: number[][], c: [number, number, number]): void {
    const ax = p[1][0] - p[0][0];
    const ay = p[1][1] - p[0][1];
    const az = p[1][2] - p[0][2];
    const bx = p[3][0] - p[0][0];
    const by = p[3][1] - p[0][1];
    const bz = p[3][2] - p[0][2];
    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l;
    ny /= l;
    nz /= l;
    this.quad(p, [nx, ny, nz], c);
  }

  build(): THREE.BufferGeometry {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    geo.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    geo.setIndex(this.idx);
    geo.computeBoundingSphere();
    return geo;
  }
}

// ============================================================================
// INTERIOR-MAPPING SHADER
// ============================================================================

const CITY_VERT = /* glsl */ `
  attribute vec4 aInfo;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec2 vUv;
  varying vec4 vInfo;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    vWorldNormal = normalize(mat3(modelMatrix) * normal);
    vUv = uv;
    vInfo = aInfo;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const CITY_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vWorldPos;
  varying vec3 vWorldNormal;
  varying vec2 vUv;
  varying vec4 vInfo;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uAmbient;
  uniform vec3 uFogColor;
  uniform float uFogDensity;
  uniform vec3 uSkyHorizon;
  uniform sampler2D uRoomsTex;
  uniform sampler2D uFurnitureTex;
  uniform float uHasRoomsTex;
  uniform float uHasFurnTex;

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float hash11(float n) { return fract(sin(n * 127.1 + 311.7) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + vec2(1.0, 1.0)), f.x), f.y);
  }

  vec3 interiorRoom(vec2 id, vec2 wuv, float seed, float kind, vec3 N, vec3 V) {
    float r1 = hash21(id + seed * 3.1 + 0.13);
    float r2 = hash21(id * 1.73 + seed + 0.71);
    float r3 = hash21(id * 0.37 + seed + 1.9);
    float r4 = hash21(id + seed * 5.2 + 2.7);
    float roomId = floor(r1 * 3.0);

    // Line of sight into an empty box as wide and high as the room (8.5 m x 4.8 m) and 7 m deep.
    vec3 o = vec3(wuv.x, wuv.y, 0.0);
    vec3 d = normalize(vec3((wuv.x - 0.5) * (0.95 + r2 * 0.55) + (r3 - 0.5) * 0.25, (wuv.y - 0.5) * (0.62 + r4 * 0.34) - 0.03, 1.0));
    float dep = 0.92 + r2 * 0.22;
    float tx = (d.x > 0.0 ? (1.0 - o.x) / d.x : (0.0 - o.x) / d.x);
    float ty = (d.y > 0.0 ? (0.97 - o.y) / d.y : (0.03 - o.y) / d.y);
    float tz = (dep - o.z) / d.z;
    float t = min(tx, min(ty, tz));
    vec3 hit = o + d * t;

    vec3 wallCol = roomId < 0.5 ? vec3(0.58, 0.52, 0.42) : roomId < 1.5 ? vec3(0.40, 0.50, 0.56) : (roomId < 2.5 ? vec3(0.52, 0.34, 0.25) : vec3(0.62, 0.62, 0.58));
    wallCol *= 0.8 + 0.25 * hash11(r3 * 91.0 + 1.0);
    vec3 roomCol = wallCol;
    float shade = 1.0;

    if (tz <= tx + 0.001 && tz <= ty + 0.001) {
      // Back wall: interior-mapped room from assets/tex/rooms.webp when present.
      shade = 0.74;
      vec2 hp = hit.xy;
      if (uHasRoomsTex > 0.5) {
        float roomIdx = floor(hash21(id + seed * 9.7 + 0.3) * 16.0);
        float mirror = step(0.5, hash21(id * 2.1 + seed * 3.3));
        float u = mirror > 0.5 ? (1.0 - hp.x) : hp.x;
        u = 0.25 + u * 0.5;
        float v = 0.25 + (1.0 - hp.y) * 0.5;
        vec2 roomUV = vec2(u, (roomIdx + v) / 16.0);
        // Texture is sRGB, so the GPU already returns linear colour here.
        // Explicit LOD keeps the room sharp up close; far away it fades to its average colour.
        vec3 texCol = textureLod(uRoomsTex, roomUV, 0.5).rgb;
        roomCol = texCol;
      }
      // A dark picture frame on the back wall (only the procedural fallback room draws furniture).
      float picture = step(abs(hp.x - 0.68 - r2 * 0.12), 0.09) * step(abs(hp.y - 0.64 - r3 * 0.05), 0.11);
      roomCol = mix(roomCol, vec3(0.10, 0.11, 0.14), picture * 0.82);
      // Wall panel seams.
      float seam = step(0.94, fract(hp.x * 6.0 + r2 * 3.0)) * 0.10;
      roomCol *= 1.0 - seam;
    } else if (tx <= ty + 0.001) {
      shade = 0.48;
      float band = step(0.92, fract(hit.z * 7.0 + r1 * 2.0));
      roomCol *= 1.0 - band * 0.25;
    } else if (d.y > 0.0) {
      shade = 1.3;
      roomCol = vec3(0.70, 0.68, 0.63);
      float lamp = step(length(hit.xz - vec2(0.5, dep * 0.5)), 0.18 + r3 * 0.07);
      roomCol += vec3(0.85, 0.7, 0.48) * lamp;
    } else {
      shade = 0.34;
      roomCol = wallCol * vec3(0.62, 0.44, 0.30);
      roomCol *= 0.8 + 0.2 * step(0.9, fract(hit.x * 14.0));
    }

    float litProb = kind < 0.5 ? 0.70 : (kind < 1.5 ? 0.56 : 0.36);
    float grp = hash21(floor(id / vec2(2.0, 1.0)) + seed + 4.2);
    float lit = step(hash21(id + seed * 2.3 + 5.1), litProb + (grp - 0.5) * 0.24);
    vec3 lightCol = mix(vec3(1.0, 0.66, 0.36), vec3(0.74, 0.86, 1.0), step(0.64, r2));
    if (kind > 1.5) lightCol = vec3(0.82, 0.92, 1.0);
    float depthFade = 1.0 - 0.30 * clamp(t / dep, 0.0, 1.0);
    vec3 litCol = roomCol * lightCol * shade * (0.92 + 0.28 * r3) * depthFade * 1.42;
    vec3 darkCol = roomCol * vec3(0.045, 0.06, 0.10) + vec3(0.006, 0.009, 0.016);
    vec3 col = mix(darkCol, litCol, lit);

    // Furniture cards (furniture.webp: 12 cut-outs, two per row, each 256 x 288).
    // One or two stand between the glass and the back wall, so they slide against the room as you pass.
    if (uHasFurnTex > 0.5) {
      for (int ci = 0; ci < 2; ci++) {
        float rr = ci == 0 ? r1 : r3;
        float zc = ci == 0 ? (0.30 + r2 * 0.14) : (0.50 + r4 * 0.16);
        float tc = zc / d.z;
        if (tc < t - 0.02) {
          vec3 fh = o + d * tc;
          float hm = (ci == 0 ? 1.15 : 0.95) + rr * 0.55; // piece height in metres
          float hy = hm / 4.8; // in room heights
          float hx = hm * (256.0 / 288.0) / 8.5; // in room widths
          float xc = (ci == 0 ? 0.30 : 0.68) + (rr - 0.5) * 0.22;
          float xf = (fh.x - (xc - hx * 0.5)) / hx;
          float yf = (fh.y - 0.035) / hy;
          if (xf > 0.0 && xf < 1.0 && yf > 0.0 && yf < 1.0) {
            float piece = floor(hash21(id + seed * (ci == 0 ? 6.1 : 8.3) + rr) * 12.0);
            float colm = mod(piece, 2.0);
            float row = 5.0 - floor(piece * 0.5); // flipped texture: rows count from the bottom
            float flip = step(0.5, hash21(id + seed * (ci == 0 ? 2.7 : 4.4)));
            float fx = flip > 0.5 ? 1.0 - xf : xf;
            vec2 fuv = vec2((colm + fx) * 0.5, (row + yf) / 6.0);
            vec4 fc = textureLod(uFurnitureTex, fuv, 0.5);
            vec3 cardCol = fc.rgb * lightCol * shade * 1.15;
            vec3 darkCard = fc.rgb * vec3(0.05, 0.06, 0.09) + vec3(0.004, 0.006, 0.010);
            col = mix(col, mix(darkCard, cardCol, lit), fc.a);
          }
        }
      }
    }

    // Curtains in one window of five, a half-lowered blind in some of the others.
    float kindC = hash21(id * 1.37 + seed * 4.9 + 11.0);
    float curtain = step(kindC, 0.20);
    float cn = sin(wuv.x * 92.0 + r2 * 6.0) * 0.10 + 0.90;
    float cMask = smoothstep(0.24, 0.30, abs(wuv.x - 0.5)) * curtain;
    vec3 curCol = (vec3(0.60, 0.54, 0.44) + vec3(0.14, 0.10, 0.06) * r3) * cn * mix(0.28, 1.0, lit) * (lightCol * 0.75 + 0.2);
    col = mix(col, curCol, cMask * 0.88);
    float blind = step(0.20, kindC) * step(kindC, 0.36) * smoothstep(0.60 - r4 * 0.14, 0.66 - r4 * 0.14, wuv.y);
    vec3 blindCol = vec3(0.62, 0.60, 0.55) * (0.72 + 0.28 * step(0.5, fract(wuv.y * 22.0))) * mix(0.22, 1.0, lit) * (lightCol * 0.6 + 0.25);
    col = mix(col, blindCol, blind * 0.86);

    // Glass reflection at grazing angles.
    float fres = pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 4.0);
    col = mix(col, uSkyHorizon * 0.62 + uSunColor * 0.12, fres * 0.42);
    // Window reveal shading.
    float edge = smoothstep(0.0, 0.10, wuv.x) * smoothstep(1.0, 0.90, wuv.x) * smoothstep(0.0, 0.10, wuv.y) * smoothstep(1.0, 0.90, wuv.y);
    col *= 0.55 + 0.45 * edge;

    // Far away, fade each room into its average colour so the city does not shimmer.
    float farFade = smoothstep(500.0, 1400.0, length(cameraPosition - vWorldPos));
    vec3 avg = mix(darkCol, roomCol * lightCol * shade * 1.05, litProb + (grp - 0.5) * 0.24);
    col = mix(col, avg, farFade * 0.9);
    return col;
  }

  void main() {
    vec3 N = normalize(vWorldNormal);
    vec3 P = vWorldPos;
    vec3 V = normalize(cameraPosition - P);
    float ndl = max(dot(N, normalize(uSunDir)), 0.0);
    vec3 col;

    if (vUv.x < -0.5) {
      // Roof surface. vInfo.w is the building style: 0 bronze, 1 brick, 2 stone, 3 dark glass, 4 white, 5 metal.
      float style = vInfo.w;
      vec3 roof = style < 0.5 ? vec3(0.22, 0.17, 0.14) : style < 1.5 ? vec3(0.26, 0.19, 0.16) : style < 2.5 ? vec3(0.34, 0.33, 0.31) : style < 3.5 ? vec3(0.16, 0.17, 0.21) : style < 4.5 ? vec3(0.38, 0.37, 0.35) : vec3(0.27, 0.29, 0.31);
      roof *= 0.72 + 0.42 * noise(vUv * 42.0 + vInfo.z);
      float gravel = 0.88 + 0.12 * step(0.5, fract((vUv.x + vUv.y) * 60.0));
      roof *= gravel;
      col = roof * (uAmbient * 0.9 + uSunColor * (0.28 + 0.72 * ndl));
    } else {
      float cols = vInfo.x;
      float rows = vInfo.y;
      float seed = vInfo.z;
      float kind = vInfo.w;
      vec2 cell = vec2(vUv.x * cols, vUv.y * rows);
      vec2 id = floor(cell);
      vec2 f = fract(cell);

      // Facade material palette: bronze, brick, pale stone, dark glass, white concrete, metal.
      float rnd = hash21(id * 1.13 + seed * 2.1);
      vec3 facade;
      vec2 win;
      if (kind < 0.5) {
        facade = vec3(0.26, 0.15, 0.105) * (0.8 + 0.35 * rnd);
        facade = mix(facade, vec3(0.33, 0.22, 0.16), step(0.7, rnd) * 0.5);
        win = vec2(0.40, 0.37);
      } else if (kind < 1.5) {
        facade = mix(vec3(0.17, 0.052, 0.036), vec3(0.29, 0.098, 0.066), rnd) * (0.85 + 0.25 * hash21(id * 0.7 + seed));
        win = vec2(0.30, 0.33);
      } else if (kind < 2.5) {
        facade = vec3(0.40, 0.372, 0.35) * (0.78 + 0.3 * rnd);
        win = vec2(0.34, 0.34);
      } else if (kind < 3.5) {
        facade = mix(vec3(0.055, 0.07, 0.11), vec3(0.10, 0.105, 0.12), rnd);
        win = vec2(0.44, 0.40);
      } else if (kind < 4.5) {
        facade = vec3(0.50, 0.485, 0.46) * (0.82 + 0.22 * rnd);
        win = vec2(0.28, 0.32);
      } else {
        facade = vec3(0.30, 0.32, 0.34) * (0.78 + 0.3 * rnd);
        win = vec2(0.43, 0.14);
      }
      float bandH = step(0.92, f.y) * 0.38 + step(0.94, f.x) * 0.18;
      facade *= (0.82 + 0.18 * hash21(id * 1.7 + seed)) * (1.0 - bandH * 0.6);

      float inW = step(abs(f.x - 0.5), win.x) * step(abs(f.y - 0.5), win.y);
      float mullion = clamp(step(abs(f.x - 0.5), 0.026) + step(abs(f.y - 0.5), 0.022) * step(win.x, 0.4), 0.0, 1.0);
      vec2 wuv = (f - (0.5 - win)) / (2.0 * win);
      vec3 winCol = interiorRoom(id, clamp(wuv, 0.0, 1.0), seed, kind, N, V);

      col = facade * (uAmbient * 0.9 + uSunColor * ndl * 0.95);
      col = mix(col, winCol, inW * (1.0 - mullion));
      col = mix(col, vec3(0.03, 0.035, 0.04), inW * mullion * 0.9);
    }

    float dist = length(cameraPosition - P);
    float fogF = 1.0 - exp(-dist * uFogDensity);
    vec3 haze = mix(uFogColor, vec3(0.42, 0.60, 0.86), 0.35 * (1.0 - exp(-dist * 0.000012)));
    col = mix(col, haze, clamp(fogF, 0.0, 0.96));

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

export function createCityMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: CITY_VERT,
    fragmentShader: CITY_FRAG,
    uniforms: {
      uSunDir: { value: new THREE.Vector3(0, 1, 0) },
      uSunColor: { value: new THREE.Color(1, 1, 1) },
      uAmbient: { value: new THREE.Color(0.3, 0.3, 0.4) },
      uFogColor: { value: new THREE.Color(0.6, 0.7, 0.9) },
      uFogDensity: { value: 0.00005 },
      uSkyHorizon: { value: new THREE.Color(0.6, 0.7, 0.9) },
      uRoomsTex: { value: null },
      uFurnitureTex: { value: null },
      uHasRoomsTex: { value: 0 },
      uHasFurnTex: { value: 0 },
    },
  });
}

// ============================================================================
// CITY MESH
// ============================================================================

export interface BuildingAABB {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  bottom: number;
  top: number;
}

/** Procedural city with WFC streets, shoebox towers and interior-mapped windows. */
export class City {
  readonly group = new THREE.Group();
  readonly layout: CityLayout;
    readonly material: THREE.ShaderMaterial;
  readonly buildings: BuildingAABB[] = [];
  readonly roundBuildings: { x: number; z: number; r: number; bottom: number; top: number }[] = [];

  readonly tile = CITY.tile;
  readonly baseY = CITY.baseY;
  readonly riverCol: number;
  readonly riverX: number;
  readonly stats: { boxes: number; trees: number; lamps: number; cars: number; bridges: number; towers: number };
  private shade?: SunShade;

  constructor(gridSize = 11, shade?: SunShade) {
    this.shade = shade;
    this.group.name = 'procedural-city';
    this.layout = generateCityLayout(gridSize);
    const N = this.layout.N;
    this.riverCol = this.layout.riverCol;
    const tile = this.tile;
    this.riverX = CITY.x + (this.riverCol - (N - 1) / 2) * tile;
    const baseY = this.baseY;
    const rng = new RNG(1977);
    const mid = (N - 1) / 2;
    // Landmark: two round towers on the canal at the centre, 13.5 m apart.
    const towerZ = CITY.z - tile * 0.5;
    const towerR = 36;
    const towerGap = 13.5;
    const towerH = 260;

    const facades = new FacadeBuilder();
    const ground = new SolidBuilder();
    const details = new SolidBuilder();
    const glass = new SolidBuilder();
    const glow = new SolidBuilder();
    const treePositions: { x: number; y: number; z: number; s: number }[] = [];
    let boxCount = 0;

    const cellToWorld = (i: number, j: number): [number, number] => [CITY.x + (i - (N - 1) / 2) * tile, CITY.z + (j - (N - 1) / 2) * tile];

    // ---- Roads -------------------------------------------------------------
    const asphalt: [number, number, number] = [0.045, 0.05, 0.057];
    const asphaltLight: [number, number, number] = [0.065, 0.07, 0.078];
    const lineCol: [number, number, number] = [0.62, 0.55, 0.33];
    const half = tile / 2;
    const roadW = 11.5;
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const t = TILES[this.layout.cells[j * N + i]];
        if (t.kind !== 'road') continue;
        const [cx, cz] = cellToWorld(i, j);
        const isBridge = i === this.riverCol && j % 2 === 0 && t.name === 'straight_h';
        if (isBridge) continue; // drawn as elevated span below
        const edges = t.edges;
        const y = baseY + 0.07;
        // Junction pad.
        ground.addStripY(cx - 5.75, cz, cx + 5.75, cz, 11.5, y, asphalt);
        if (edges & N_BIT) {
          ground.addStripY(cx, cz, cx, cz - half, roadW, y, asphalt);
          if (t.name === 'straight_v' || t.name === 'cross') {
            for (let d = 7; d < half; d += 6.8) ground.addStripY(cx, cz - d, cx, cz - Math.min(d + 2.6, half - 1), 0.22, y + 0.03, lineCol);
          }
        }
        if (edges & S_BIT) {
          ground.addStripY(cx, cz, cx, cz + half, roadW, y, asphalt);
          if (t.name === 'straight_v' || t.name === 'cross') {
            for (let d = 7; d < half; d += 6.8) ground.addStripY(cx, cz + d, cx, cz + Math.min(d + 2.6, half - 1), 0.22, y + 0.03, lineCol);
          }
        }
        if (edges & E_BIT) {
          ground.addStripY(cx, cz, cx + half, cz, roadW, y, asphalt);
          if (t.name === 'straight_h' || t.name === 'cross') {
            for (let d = 7; d < half; d += 6.8) ground.addStripY(cx + d, cz, cx + Math.min(d + 2.6, half - 1), cz, 0.22, y + 0.03, lineCol);
          }
        }
        if (edges & W_BIT) {
          ground.addStripY(cx, cz, cx - half, cz, roadW, y, asphalt);
          if (t.name === 'straight_h' || t.name === 'cross') {
            for (let d = 7; d < half; d += 6.8) ground.addStripY(cx - d, cz, cx - Math.min(d + 2.6, half - 1), cz, 0.22, y + 0.03, lineCol);
          }
        }
        // Sidewalk pads along the road edge (subtle raised curb).
        const side = (roadW / 2 + 0.9);
        if (edges & (N_BIT | S_BIT)) {
          ground.addStripY(cx - side + 0.3, cz, cx - side + 0.3, cz + (edges & S_BIT ? half : 0), 0.6, y + 0.08, asphaltLight);
          ground.addStripY(cx + side - 0.3, cz, cx + side - 0.3, cz + (edges & S_BIT ? half : 0), 0.6, y + 0.08, asphaltLight);
        }
      }
    }

    // ---- Canal and bridges -------------------------------------------------
    const zStart = CITY.z - (N / 2) * tile;
    const zEnd = CITY.z + (N / 2) * tile;
    const waterY = baseY + 0.22;
    const canalH = new SolidBuilder();
    // Water strip is rendered separately; add stone embankments here.
    ground.addBox(this.riverX - 12.8, baseY, (zStart + zEnd) / 2, 2.2, 0.55, zEnd - zStart, [0.40, 0.38, 0.34]);
    ground.addBox(this.riverX + 12.8, baseY, (zStart + zEnd) / 2, 2.2, 0.55, zEnd - zStart, [0.40, 0.38, 0.34]);
    // Elevated bridges across the canal on every second road row (none through the twin towers).
    for (let j = 0; j < N; j += 2) {
      const [cx, cz] = cellToWorld(this.riverCol, j);
      if (Math.abs(cz - towerZ) < towerR + 8) continue;
      const yEdge = baseY + 0.09;
      const yDeck = baseY + 4.3;
      const hw = 6.0;
      const xA = cx - half;
      const xB = cx - 12.5;
      const xC = cx + 12.5;
      const xD = cx + half;
      // Up ramp.
      ground.addTopQuad([[xA, yEdge, cz - hw], [xA, yEdge, cz + hw], [xB, yDeck, cz + hw], [xB, yDeck, cz - hw]], asphalt);
      // Flat deck.
      ground.addTopQuad([[xB, yDeck, cz - hw], [xB, yDeck, cz + hw], [xC, yDeck, cz + hw], [xC, yDeck, cz - hw]], asphalt);
      // Down ramp.
      ground.addTopQuad([[xC, yDeck, cz - hw], [xC, yDeck, cz + hw], [xD, yEdge, cz + hw], [xD, yEdge, cz - hw]], asphalt);
      // Ramps under-deck sides so it reads as a solid structure.
      for (const sz of [-hw, hw]) {
        const nz = sz > 0 ? 1 : -1;
        ground.addTopQuad(
          sz > 0
            ? [[xA, baseY + 0.05, cz + hw], [xD, baseY + 0.05, cz + hw], [xC, yDeck, cz + hw], [xB, yDeck, cz + hw]]
            : [[xD, baseY + 0.05, cz - hw], [xA, baseY + 0.05, cz - hw], [xB, yDeck, cz - hw], [xC, yDeck, cz - hw]],
          [0.16, 0.17, 0.19],
        );
        void nz;
      }
      // Piers and lamp posts.
      for (const px of [cx - 10.5, cx + 10.5]) {
        details.addBox(px, baseY - 0.2, cz, 1.5, yDeck - baseY + 0.1, 9.5, [0.32, 0.31, 0.30]);
      }
      // Lane dashes on the deck.
      for (const px of [-7.5, -2.5, 2.5, 7.5]) {
        const yy = px < -12.5 || px > 12.5 ? yEdge : yDeck + 0.025;
        ground.addStripY(cx + px - 1.1, cz, cx + px + 1.1, cz, 0.22, yDeck + 0.025, lineCol);
        void yy;
      }
      // Guard rails along the deck.
      for (const sz of [-hw + 0.25, hw - 0.25]) {
        ground.addBox(cx, yDeck, cz + sz, 25, 0.8, 0.35, [0.34, 0.31, 0.27]);
        ground.addBox(cx, yDeck + 0.9, cz + sz, 25, 0.14, 0.4, [0.46, 0.42, 0.34]);
      }
    }
    void canalH;
    void waterY;

    // ---- Buildings and parks ----------------------------------------------
    // Styles passed to the shader: 0 bronze, 1 brick, 2 pale stone, 3 dark glass, 4 white, 5 metal.
    const pickStyle = (kind: string, r: number): number => {
      if (kind === 'office') return r < 0.30 ? 0 : r < 0.54 ? 2 : r < 0.78 ? 3 : r < 0.92 ? 4 : 1;
      if (kind === 'residential') return r < 0.42 ? 1 : r < 0.70 ? 2 : r < 0.92 ? 4 : 0;
      return r < 0.65 ? 5 : 1;
    };
    const addBuilding = (bx: number, bz: number, w: number, d: number, y0: number, h: number, style: number): void => {
      const seed = Math.floor(rng.next() * 900) + 0.137;
      facades.addBox(bx, y0, bz, w, h, d, seed, style);
      this.buildings.push({ minX: bx - w / 2, maxX: bx + w / 2, minZ: bz - d / 2, maxZ: bz + d / 2, bottom: y0, top: y0 + h });
      boxCount++;
      const yt = y0 + h;
      // Rooftop air handlers.
      if (h > 20 && rng.next() < 0.82) {
        const acN = 1 + Math.floor(rng.next() * 2);
        for (let k = 0; k < acN; k++) {
          const aw = 2.5 + rng.next() * 3.5;
          const ad = 2.5 + rng.next() * 3.5;
          const ax = bx + (rng.next() - 0.5) * Math.max(1, w - aw - 3);
          const az = bz + (rng.next() - 0.5) * Math.max(1, d - ad - 3);
          details.addBox(ax, yt, az, aw, 1.8 + rng.next() * 2.2, ad, [0.30, 0.31, 0.33]);
        }
      }
      // Planted roof terrace with small trees.
      if (w > 9 && d > 9 && rng.next() < (style === 1 || style === 4 ? 0.4 : 0.18)) {
        const pw = w * 0.5;
        const pd = d * 0.5;
        details.addBox(bx + (rng.next() - 0.5) * (w - pw - 2), yt + 0.05, bz + (rng.next() - 0.5) * (d - pd - 2), pw, 0.5, pd, [0.10, 0.21, 0.11]);
        for (let k = 0; k < 3; k++) treePositions.push({ x: bx + (rng.next() - 0.5) * (w - 4), y: yt + 0.4, z: bz + (rng.next() - 0.5) * (d - 4), s: 0.34 + rng.next() * 0.2 });
      }
      // Spire mast with a red beacon on the tall towers.
      if (h > 170 && rng.next() < 0.75) {
        const ah = 16 + rng.next() * 26;
        details.addBox(bx, yt, bz, 0.5, ah, 0.5, [0.22, 0.23, 0.25]);
        glow.addBox(bx, yt + ah, bz, 0.7, 0.7, 0.7, [1.0, 0.25, 0.12]);
      }
    };

    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const idx = j * N + i;
        const def = TILES[this.layout.cells[idx]];
        const [cx, cz] = cellToWorld(i, j);
        if (i === this.riverCol) {
          // Canal corridor: trees only on the banks outside the water.
          if (def.kind === 'park') {
            for (let k = 0; k < 3; k++) {
              const side = k % 2 === 0 ? 1 : -1;
              treePositions.push({ x: cx + side * (15 + rng.next() * 4), y: baseY, z: cz + (rng.next() - 0.5) * tile * 0.8, s: 0.7 + rng.next() * 0.4 });
            }
          }
          continue;
        }
        if (def.kind === 'road') continue;
        // Keep the ground beside the twin towers open: a small plaza with trees.
        if (Math.abs(i - this.riverCol) <= 1 && Math.abs(cz - towerZ) < towerR + 12) {
          for (let k = 0; k < 4; k++) treePositions.push({ x: cx + (rng.next() - 0.5) * tile * 0.5, y: baseY, z: cz + (rng.next() - 0.5) * tile * 0.5, s: 0.6 + rng.next() * 0.3 });
          continue;
        }
        if (def.kind === 'park') {
          const count = 5 + Math.floor(rng.next() * 4);
          for (let k = 0; k < count; k++) {
            treePositions.push({ x: cx + (rng.next() - 0.5) * tile * 0.62, y: baseY, z: cz + (rng.next() - 0.5) * tile * 0.62, s: 0.75 + rng.next() * 0.6 });
          }
          continue;
        }

        const central = 1 - clamp(Math.hypot(i - mid, j - mid) / (N / 2), 0, 1);
        // Tall offices cluster around the centre; low sheds stay on the edge of the grid.
        let kind = def.kind;
        if (kind === 'industrial' && central > 0.2) kind = 'office';
        else if (kind === 'residential' && central > 0.5 && rng.next() < 0.4) kind = 'office';
        const profile = this.layout.pass2[idx];
        const style = this.layout.pass3[idx] ?? pickStyle(kind, rng.next());
        if (kind === 'office') {
          // Office towers: fronts 110 to 230 m tall, with towers up to 340 m near the centre.
          const maxH = (profile === 4 || profile === 5 || profile === 3) ? 340 : 230;
          let h = Math.min(maxH, 112 + central * 52 + Math.pow(rng.next(), 1.1) * (68 + central * 52));
          if (profile === 4 || rng.next() < 0.3 + 0.22 * central) h = Math.min(maxH, 252 + rng.next() * 88);
          if (rng.next() < 0.55) {
            const w = tile * (0.44 + rng.next() * 0.2);
            const d = tile * (0.44 + rng.next() * 0.2);
            const bx = cx + (rng.next() - 0.5) * (tile - 8 - w);
            const bz = cz + (rng.next() - 0.5) * (tile - 8 - d);
            if (h > 150 || profile === 5) {
              // A stepped-back tower: wide base, slimmer top.
              const h1 = h * (0.52 + rng.next() * 0.16);
              addBuilding(bx, bz, w, d, baseY, h1, style);
              const inset = 0.7 + rng.next() * 0.1;
              addBuilding(bx, bz, w * inset, d * inset, baseY + h1, h - h1, style);
            } else {
              addBuilding(bx, bz, w, d, baseY, h, style);
            }
          } else {
            const alongZ = rng.next() < 0.5;
            for (const s of [-1, 1]) {
              const w = alongZ ? tile * (0.34 + rng.next() * 0.06) : tile * (0.22 + rng.next() * 0.05);
              const d = alongZ ? tile * (0.22 + rng.next() * 0.05) : tile * (0.34 + rng.next() * 0.06);
              const off = s * (tile * 0.25);
              const hh = Math.max(70, h * (0.62 + rng.next() * 0.38));
              addBuilding(cx + (alongZ ? 0 : off), cz + (alongZ ? off : 0), w, d, baseY, hh, style);
            }
          }
        } else if (kind === 'residential') {
          // Brick, stone and concrete apartments: 2-3 blocks around a courtyard.
          const n = rng.next() < 0.5 ? 2 : 3;
          const quads: [number, number][] = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
          for (let q = quads.length - 1; q > 0; q--) {
            const r = Math.floor(rng.next() * (q + 1));
            [quads[q], quads[r]] = [quads[r], quads[q]];
          }
          for (let k = 0; k < n; k++) {
            const w = tile * (0.26 + rng.next() * 0.08);
            const d = tile * (0.24 + rng.next() * 0.08);
            const h = 42 + Math.pow(rng.next(), 1.3) * (60 + central * 30);
            const ox = quads[k][0] * tile * 0.235;
            const oz = quads[k][1] * tile * 0.235;
            addBuilding(cx + ox + (rng.next() - 0.5) * 2, cz + oz + (rng.next() - 0.5) * 2, w, d, baseY, h, style);
          }
        } else {
          // Industrial sheds and warehouses on the edge of the grid.
          const n = rng.next() < 0.6 ? 1 : 2;
          if (n === 1) {
            const w = tile * (0.56 + rng.next() * 0.14);
            const d = tile * (0.42 + rng.next() * 0.2);
            addBuilding(cx, cz, w, d, baseY, 11 + rng.next() * 10, style);
          } else {
            for (const s of [-1, 1]) {
              const w = tile * (0.25 + rng.next() * 0.045);
              const d = tile * (0.46 + rng.next() * 0.16);
              addBuilding(cx + s * tile * 0.24, cz, w, d, baseY, 10 + rng.next() * 9, style);
            }
          }
        }
      }
    }

    // ---- Glass skybridges over the streets, above 185 m --------------------
    let bridgeCount = 0;
    const skyY = baseY + 188;
    const addSkybridge = (x0: number, x1: number, z0: number, z1: number, y0: number): void => {
      glass.addBox((x0 + x1) / 2, y0, (z0 + z1) / 2, x1 - x0, 6.2, z1 - z0, [0.20, 0.28, 0.37]);
      details.addBox((x0 + x1) / 2, y0 - 0.55, (z0 + z1) / 2, x1 - x0 + 0.6, 0.6, Math.max(z1 - z0, 5.6) + 0.6, [0.20, 0.21, 0.23]);
      glow.addBox((x0 + x1) / 2, y0 - 0.9, (z0 + z1) / 2, Math.max(1.5, (x1 - x0) * 0.7), 0.22, Math.max(1.0, (z1 - z0) * 0.4), [1.0, 0.80, 0.52]);
      this.buildings.push({ minX: x0, maxX: x1, minZ: z0, maxZ: z1, bottom: y0 - 0.7, top: y0 + 6.3 });
      bridgeCount++;
    };
    const tall = this.buildings.map((b, i) => ({ b, i })).filter((e) => e.b.top >= skyY + 4).sort((a, b) => b.b.top - a.b.top);
    const bridged = new Set<number>();
    for (let a = 0; a < tall.length && bridgeCount < 14; a++) {
      if (bridged.has(tall[a].i)) continue;
      const A = tall[a].b;
      for (let b = a + 1; b < tall.length && bridgeCount < 14; b++) {
        if (bridged.has(tall[b].i)) continue;
        const B = tall[b].b;
        // Neighbours along X (overlap in Z): a bridge along X.
        const oz0 = Math.max(A.minZ, B.minZ);
        const oz1 = Math.min(A.maxZ, B.maxZ);
        if (oz1 - oz0 >= 5) {
          const gapX = A.maxX < B.minX ? B.minX - A.maxX : B.minX > A.maxX ? A.minX - B.maxX : -1;
          if (gapX >= 8 && gapX <= 30) {
            const x0 = A.maxX < B.minX ? A.maxX : B.maxX;
            const x1 = A.maxX < B.minX ? B.minX : A.minX;
            addSkybridge(x0 - 2, x1 + 2, (oz0 + oz1) / 2 - 2.8, (oz0 + oz1) / 2 + 2.8, skyY);
            bridged.add(tall[a].i);
            bridged.add(tall[b].i);
            break;
          }
        }
        // Neighbours along Z (overlap in X): a bridge along Z.
        const ox0 = Math.max(A.minX, B.minX);
        const ox1 = Math.min(A.maxX, B.maxX);
        if (ox1 - ox0 >= 5) {
          const gapZ = A.maxZ < B.minZ ? B.minZ - A.maxZ : B.minZ > A.maxZ ? A.minZ - B.maxZ : -1;
          if (gapZ >= 8 && gapZ <= 30) {
            const z0 = A.maxZ < B.minZ ? A.maxZ : B.maxZ;
            const z1 = A.maxZ < B.minZ ? B.minZ : A.minZ;
            addSkybridge((ox0 + ox1) / 2 - 2.8, (ox0 + ox1) / 2 + 2.8, z0 - 2, z1 + 2, skyY);
            bridged.add(tall[a].i);
            bridged.add(tall[b].i);
            break;
          }
        }
      }
    }

    // ---- Assemble facade mesh ---------------------------------------------
    this.material = createCityMaterial();
    // Load interior-mapping textures if present (assets/tex/rooms.webp).
    const loader = new THREE.TextureLoader();
    loader.load('assets/tex/rooms.webp', (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      tex.generateMipmaps = false;
      tex.minFilter = THREE.LinearFilter;
      this.material.uniforms.uRoomsTex.value = tex;
      this.material.uniforms.uHasRoomsTex.value = 1;
    }, undefined, () => { /* texture missing: keep procedural fallback */ });
    loader.load('assets/tex/furniture.webp', (tex) => {
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 4;
      tex.generateMipmaps = false;
      tex.minFilter = THREE.LinearFilter;
      this.material.uniforms.uFurnitureTex.value = tex;
      this.material.uniforms.uHasFurnTex.value = 1;
    }, undefined, () => { /* texture missing: no furniture cards */ });

    // ---- Landmark: two round towers with a 13.5 m gap and a glowing bridge at 205 m ----
    {
      const gapHalf = towerGap / 2;
      const capMat = new THREE.MeshStandardMaterial({ color: 0x2a2d33, roughness: 0.6, metalness: 0.5 });
      const ringMat = new THREE.MeshBasicMaterial({ color: 0xffb066, toneMapped: false });
      // Paved quay between the towers and the sea.
      ground.addBox(this.riverX, baseY + 0.05, towerZ + 46, 2 * (gapHalf + towerR + 12), 0.12, 92, [0.42, 0.40, 0.36]);
      ground.addBox(this.riverX, baseY + 0.06, towerZ + 46, 2 * (gapHalf + towerR + 8), 0.06, 84, [0.50, 0.48, 0.44]);
      for (const k of [-1, 1]) {
        const tx = this.riverX + k * (gapHalf + towerR);
        const geo = new THREE.CylinderGeometry(towerR, towerR, towerH, 40, 1, true);
        const n = geo.attributes.position.count;
        const cols = Math.round((2 * Math.PI * towerR) / 8.5);
        const rowsT = Math.round(towerH / 4.8);
        const inf = new Float32Array(n * 4);
        for (let i = 0; i < n; i++) inf.set([cols, rowsT, 300 + k * 7, 3], i * 4);
        geo.setAttribute('aInfo', new THREE.BufferAttribute(inf, 4));
        const round = new THREE.Mesh(geo, this.material);
        round.position.set(tx, baseY - 2 + towerH / 2, towerZ);
        round.name = 'city-round-tower';
        this.group.add(round);
        const cap = new THREE.Mesh(new THREE.CircleGeometry(towerR + 0.4, 40).rotateX(-Math.PI / 2), capMat);
        cap.position.set(tx, baseY + towerH - 0.4, towerZ);
        this.group.add(cap);
        const ring = new THREE.Mesh(new THREE.TorusGeometry(towerR + 0.5, 0.55, 6, 48).rotateX(Math.PI / 2), ringMat);
        ring.position.set(tx, baseY + towerH - 4, towerZ);
        this.group.add(ring);
        details.addBox(tx, baseY + towerH, towerZ, 20, 7, 20, [0.20, 0.21, 0.24]);
        details.addBox(tx, baseY + towerH + 7, towerZ, 0.7, 42, 0.7, [0.24, 0.25, 0.27]);
        glow.addBox(tx, baseY + towerH + 49, towerZ, 1.0, 1.0, 1.0, [1.0, 0.25, 0.12]);
        this.roundBuildings.push({ x: tx, z: towerZ, r: towerR, bottom: baseY - 2, top: baseY + towerH });
      }
      // Glass bridge across the gap at 205 m, with warm light strips underneath.
      const y = baseY + 205;
      const bx0 = this.riverX - gapHalf - 7;
      const bx1 = this.riverX + gapHalf + 7;
      glass.addBox((bx0 + bx1) / 2, y, towerZ, bx1 - bx0, 7.4, 6.5, [0.30, 0.36, 0.44]);
      details.addBox((bx0 + bx1) / 2, y - 1.6, towerZ, bx1 - bx0, 1.6, 7.5, [0.18, 0.19, 0.21]);
      details.addBox((bx0 + bx1) / 2, y + 7.4, towerZ, bx1 - bx0, 1.2, 7.5, [0.18, 0.19, 0.21]);
      glow.addBox((bx0 + bx1) / 2, y - 1.75, towerZ - 2.6, bx1 - bx0 - 1, 0.2, 0.5, [1.0, 0.78, 0.48]);
      glow.addBox((bx0 + bx1) / 2, y - 1.75, towerZ + 2.6, bx1 - bx0 - 1, 0.2, 0.5, [1.0, 0.78, 0.48]);
      this.buildings.push({ minX: bx0, maxX: bx1, minZ: towerZ - 3.75, maxZ: towerZ + 3.75, bottom: y - 1.75, top: y + 8.6 });
    }

    // ---- Street lamps and cars with white and red lights ------------------
    let lampCount = 0;
    let carCount = 0;
    const lampCol: [number, number, number] = [1.0, 0.78, 0.5];
    for (let j = 0; j < N; j++) {
      for (let i = 0; i < N; i++) {
        const t = TILES[this.layout.cells[j * N + i]];
        if (t.kind !== 'road') continue;
        const [cx, cz] = cellToWorld(i, j);
        const y = baseY + 0.1;
        const edges = t.edges;
        // Lamps on the kerb.
        if ((edges & (N_BIT | S_BIT)) && (t.name === 'straight_v' || t.name === 'cross')) {
          for (const oz of [-half * 0.5, half * 0.5]) for (const ox of [-7.0, 7.0]) {
            details.addBox(cx + ox, y, cz + oz, 0.2, 7.2, 0.2, [0.16, 0.17, 0.19]);
            glow.addBox(cx + ox - Math.sign(ox) * 0.7, y + 7.0, cz + oz, 1.5, 0.22, 0.55, lampCol);
            lampCount++;
          }
        }
        if ((edges & (E_BIT | W_BIT)) && (t.name === 'straight_h' || t.name === 'cross')) {
          for (const ox of [-half * 0.5, half * 0.5]) for (const oz of [-7.0, 7.0]) {
            details.addBox(cx + ox, y, cz + oz, 0.2, 7.2, 0.2, [0.16, 0.17, 0.19]);
            glow.addBox(cx + ox, y + 7.0, cz + oz - Math.sign(oz) * 0.7, 0.55, 0.22, 1.5, lampCol);
            lampCount++;
          }
        }
        // Cars along the lanes: white lights at the front, red at the back.
        if ((t.name === 'straight_v' || t.name === 'cross') && (edges & (N_BIT | S_BIT))) {
          const n = 1 + Math.floor(rng.next() * 2);
          for (let k = 0; k < n; k++) {
            const dir = rng.next() < 0.5 ? 1 : -1;
            const px = cx + dir * 2.6;
            const pz = cz + (rng.next() - 0.5) * tile * 0.7;
            const body = 0.25 + rng.next() * 0.3;
            details.addBox(px, y, pz, 1.85, 1.25, 4.3, [body, body * 1.03, body * 1.08]);
            glow.addBox(px, y + 0.36, pz + dir * 2.18, 1.5, 0.24, 0.14, [1.0, 0.96, 0.84]);
            glow.addBox(px, y + 0.4, pz - dir * 2.18, 1.5, 0.2, 0.14, [0.95, 0.12, 0.08]);
            carCount++;
          }
        } else if ((t.name === 'straight_h' || t.name === 'cross') && (edges & (E_BIT | W_BIT))) {
          const n = 1 + Math.floor(rng.next() * 2);
          for (let k = 0; k < n; k++) {
            const dir = rng.next() < 0.5 ? 1 : -1;
            const px = cx + (rng.next() - 0.5) * tile * 0.7;
            const pz = cz - dir * 2.6;
            const body = 0.25 + rng.next() * 0.3;
            details.addBox(px, y, pz, 4.3, 1.25, 1.85, [body, body * 1.03, body * 1.08]);
            glow.addBox(px + dir * 2.18, y + 0.36, pz, 0.14, 0.24, 1.5, [1.0, 0.96, 0.84]);
            glow.addBox(px - dir * 2.18, y + 0.4, pz, 0.14, 0.2, 1.5, [0.95, 0.12, 0.08]);
            carCount++;
          }
        }
      }
    }

    const cityMesh = new THREE.Mesh(facades.build(), this.material);
    cityMesh.name = 'city-buildings';
    cityMesh.castShadow = false;
    cityMesh.receiveShadow = true;
    this.group.add(cityMesh);

    // ---- Ground mesh (roads, embankments, bridges) ------------------------
    const groundMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0.04, envMapIntensity: 0.55 });
    this.shade?.applyToStandard(groundMat);
    const groundMesh = new THREE.Mesh(ground.build(), groundMat);
    groundMesh.name = 'city-ground';
    groundMesh.receiveShadow = true;
    this.group.add(groundMesh);

    const detailMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.74, metalness: 0.2, envMapIntensity: 0.6 });
    const detailMesh = new THREE.Mesh(details.build(), detailMat);
    detailMesh.name = 'city-rooftops';
    detailMesh.castShadow = true;
    this.group.add(detailMesh);

    // ---- Glass bridges and glowing lights (lamps, windows, beacons) -------
    const glassMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.16, metalness: 0.55, envMapIntensity: 1.1 });
    const glassMesh = new THREE.Mesh(glass.build(), glassMat);
    glassMesh.name = 'city-glass';
    this.group.add(glassMesh);
    const glowMat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false });
    const glowMesh = new THREE.Mesh(glow.build(), glowMat);
    glowMesh.name = 'city-lights';
    this.group.add(glowMesh);

    // ---- Canal water ------------------------------------------------------
    const waterMat = new THREE.MeshStandardMaterial({ color: 0x1d5c6c, roughness: 0.12, metalness: 0.55, envMapIntensity: 1.2, transparent: true, opacity: 0.88 });
    this.shade?.applyToStandard(waterMat);
    const water = new THREE.Mesh(new THREE.PlaneGeometry(22.5, zEnd - zStart), waterMat);
    water.rotation.x = -Math.PI / 2;
    water.position.set(this.riverX, baseY + 0.28, (zStart + zEnd) / 2);
    water.name = 'city-canal';
    this.group.add(water);

    // ---- Trees ------------------------------------------------------------
    const foliageGeo = new THREE.ConeGeometry(2.6, 7.6, 7);
    const trunkGeo = new THREE.CylinderGeometry(0.24, 0.32, 3.4, 6);
    const foliageMat = new THREE.MeshStandardMaterial({ color: 0x2c5630, roughness: 0.92, metalness: 0 });
    const trunkMat = new THREE.MeshStandardMaterial({ color: 0x3b2a1d, roughness: 0.95 });
    this.shade?.applyToStandard(foliageMat);
    this.shade?.applyToStandard(trunkMat);
    const foliage = new THREE.InstancedMesh(foliageGeo, foliageMat, treePositions.length);
    const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, treePositions.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3();
    for (let k = 0; k < treePositions.length; k++) {
      const t = treePositions[k];
      p.set(t.x, t.y + 3.8 * t.s, t.z);
      s.set(t.s, t.s, t.s);
      m.compose(p, q, s);
      foliage.setMatrixAt(k, m);
      p.set(t.x, t.y + 1.7 * t.s, t.z);
      m.compose(p, q, s);
      trunks.setMatrixAt(k, m);
    }
    foliage.instanceMatrix.needsUpdate = true;
    trunks.instanceMatrix.needsUpdate = true;
    foliage.name = 'city-trees';
    trunks.name = 'city-trunks';
    this.group.add(foliage, trunks);

    this.stats = { boxes: boxCount, trees: treePositions.length, lamps: lampCount, cars: carCount, bridges: bridgeCount, towers: this.roundBuildings.length };
  }

  /** True when a world-space point is inside a building (with radius margin). */
  collides(x: number, y: number, z: number, radius = 2): boolean {
    for (let i = 0; i < this.buildings.length; i++) {
      const b = this.buildings[i];
      if (x > b.minX - radius && x < b.maxX + radius && z > b.minZ - radius && z < b.maxZ + radius && y > b.bottom - 5 && y < b.top + radius) {
        return true;
      }
    }
    for (let i = 0; i < this.roundBuildings.length; i++) {
      const t = this.roundBuildings[i];
      const dx = x - t.x;
      const dz = z - t.z;
      const rr = t.r + radius;
      if (dx * dx + dz * dz < rr * rr && y > t.bottom - 5 && y < t.top + radius) return true;
    }
    return false;
  }

  syncSky(sky: SkySystem): void {
    sky.applyTo(this.material.uniforms);
  }

  dispose(): void {
    this.group.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.geometry.dispose();
        const mat = mesh.material as THREE.Material | THREE.Material[];
        if (Array.isArray(mat)) mat.forEach((mm) => mm.dispose());
        else mat.dispose();
      }
    });
    this.group.removeFromParent();
  }
}
