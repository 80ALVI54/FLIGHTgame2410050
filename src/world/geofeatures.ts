import * as THREE from 'three';
import { corridorAssetUrl, fetchGzip } from './geodata';
import { CITY, terrainHeight } from './terrain';

interface OSMLine {
  c?: string;
  w: number;
  p: number[];
}

interface OSMBuilding {
  h: number;
  p: number[];
}

interface OSMChunk {
  roads: OSMLine[];
  rivers: OSMLine[];
  buildings: OSMBuilding[];
}

interface OSMIndex {
  version: number;
  tileSizeMeters: number;
  compression: string;
  chunks: string[];
  attribution: string;
}

const MAX_CONCURRENT_LOADS = 3;
const LOAD_RADIUS = 5_000;
const UNLOAD_RADIUS = 8_000;

function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function pathPoints(flat: number[]): THREE.Vector2[] {
  const points: THREE.Vector2[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) points.push(new THREE.Vector2(flat[i], flat[i + 1]));
  return points;
}

function pushQuad(
  positions: number[],
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  c: readonly [number, number, number],
  d: readonly [number, number, number],
): void {
  positions.push(...a, ...b, ...c, ...a, ...c, ...d);
}

function pushRibbon(positions: number[], line: OSMLine, yOffset: number): void {
  const points = pathPoints(line.p);
  const halfWidth = line.w * 0.5;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i];
    const b = points[i + 1];
    const dx = b.x - a.x;
    const dz = b.y - a.y;
    const length = Math.hypot(dx, dz);
    if (length < 0.1) continue;
    const nx = (-dz / length) * halfWidth;
    const nz = (dx / length) * halfWidth;
    const yA = terrainHeight(a.x, a.y) + yOffset;
    const yB = terrainHeight(b.x, b.y) + yOffset;
    pushQuad(
      positions,
      [a.x + nx, yA, a.y + nz],
      [b.x + nx, yB, b.y + nz],
      [b.x - nx, yB, b.y - nz],
      [a.x - nx, yA, a.y - nz],
    );
  }
}

function makeMesh(positions: number[], material: THREE.Material, name: string): THREE.Mesh | null {
  if (positions.length === 0) return null;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.computeVertexNormals();
  geometry.computeBoundingSphere();
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.frustumCulled = true;
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  return mesh;
}

function disposeChunk(group: THREE.Group): void {
  group.traverse((object) => {
    if (object instanceof THREE.Mesh) object.geometry.dispose();
  });
}

export class GeographicFeatureStream {
  readonly group = new THREE.Group();
  readonly attribution: string;
  private readonly tileSize: number;
  private readonly available: Set<string>;
  private readonly loaded = new Map<string, THREE.Group>();
  private readonly queued = new Set<string>();
  private readonly failures = new Set<string>();
  private readonly loadQueue: string[] = [];
  private readonly inFlight = new Set<string>();
  private readonly roads = new THREE.MeshBasicMaterial({ color: 0x363a3a, side: THREE.DoubleSide });
  private readonly rivers = new THREE.MeshBasicMaterial({ color: 0x416d83, side: THREE.DoubleSide });
  /** Same facade material as the procedural city, so every building has windows. */
  private buildingMaterial: THREE.Material;
  /** Half width of the procedural city square. Its own buildings cover this area. */
  private cityHalf: number;
  private readonly onError: (message: string) => void;
  private wanted = new Set<string>();

  private constructor(index: OSMIndex, onError: (message: string) => void, buildingMaterial: THREE.Material, cityHalf: number) {
    this.group.name = 'geographic-feature-stream';
    this.tileSize = index.tileSizeMeters;
    this.attribution = index.attribution;
    this.available = new Set(index.chunks);
    this.onError = onError;
    this.buildingMaterial = buildingMaterial;
    this.cityHalf = cityHalf;
  }

  static async create(scene: THREE.Scene, onError: (message: string) => void, buildingMaterial: THREE.Material, cityHalf: number): Promise<GeographicFeatureStream> {
    const response = await fetch(corridorAssetUrl('osm/index.json'));
    if (!response.ok) throw new Error(`Failed to load OpenStreetMap corridor index (${response.status} ${response.statusText}).`);
    const index = (await response.json()) as OSMIndex;
    if (index.version !== 1 || index.tileSizeMeters !== 2_000 || index.compression !== 'gzip' || !Array.isArray(index.chunks)) {
      throw new Error('OpenStreetMap corridor index is incompatible with this game build.');
    }
    const stream = new GeographicFeatureStream(index, onError, buildingMaterial, cityHalf);
    scene.add(stream.group);
    return stream;
  }

  /** Quality change: the city is rebuilt with a new material and grid size. */
  setCity(buildingMaterial: THREE.Material, cityHalf: number): void {
    if (this.buildingMaterial === buildingMaterial && this.cityHalf === cityHalf) return;
    this.buildingMaterial = buildingMaterial;
    this.cityHalf = cityHalf;
    // Loaded tiles still hold the old look; drop them and load again.
    for (const group of this.loaded.values()) {
      this.group.remove(group);
      disposeChunk(group);
    }
    this.loaded.clear();
  }

  update(x: number, z: number): void {
    const centerTileX = Math.floor(x / this.tileSize);
    const centerTileZ = Math.floor(z / this.tileSize);
    const desired: { key: string; distance: number }[] = [];
    const reach = Math.ceil(UNLOAD_RADIUS / this.tileSize) + 1;
    for (let tz = centerTileZ - reach; tz <= centerTileZ + reach; tz++) {
      for (let tx = centerTileX - reach; tx <= centerTileX + reach; tx++) {
        const key = `${tx}_${tz}`;
        if (!this.available.has(key)) continue;
        const minX = tx * this.tileSize;
        const minZ = tz * this.tileSize;
        const dx = Math.max(minX - x, 0, x - (minX + this.tileSize));
        const dz = Math.max(minZ - z, 0, z - (minZ + this.tileSize));
        const distance = Math.hypot(dx, dz);
        if (distance <= LOAD_RADIUS) desired.push({ key, distance });
      }
    }
    desired.sort((a, b) => a.distance - b.distance);
    this.wanted = new Set(desired.map((tile) => tile.key));

    for (const [key, group] of this.loaded) {
      const [tx, tz] = key.split('_').map(Number);
      const dx = Math.max(tx * this.tileSize - x, 0, x - (tx + 1) * this.tileSize);
      const dz = Math.max(tz * this.tileSize - z, 0, z - (tz + 1) * this.tileSize);
      if (Math.hypot(dx, dz) > UNLOAD_RADIUS) {
        this.group.remove(group);
        disposeChunk(group);
        this.loaded.delete(key);
      }
    }

    for (const tile of desired) {
      if (this.loaded.has(tile.key) || this.queued.has(tile.key) || this.inFlight.has(tile.key) || this.failures.has(tile.key)) continue;
      this.queued.add(tile.key);
      this.loadQueue.push(tile.key);
    }
    this.pump();
  }

  loadedChunkCount(): number {
    return this.loaded.size;
  }

  loadingChunkCount(): number {
    return this.inFlight.size + this.loadQueue.length;
  }

  private pump(): void {
    while (this.inFlight.size < MAX_CONCURRENT_LOADS && this.loadQueue.length > 0) {
      const key = this.loadQueue.shift()!;
      this.queued.delete(key);
      if (!this.wanted.has(key) || this.loaded.has(key)) continue;
      this.inFlight.add(key);
      void this.loadChunk(key)
        .catch((error: unknown) => {
          this.failures.add(key);
          const message = error instanceof Error ? error.message : String(error);
          console.error(`Unable to stream map tile ${key}: ${message}`);
          this.onError(`Map detail could not be loaded for tile ${key}.`);
        })
        .finally(() => {
          this.inFlight.delete(key);
          this.pump();
        });
    }
  }

  private async loadChunk(key: string): Promise<void> {
    const buffer = await fetchGzip(corridorAssetUrl(`osm/chunks/${key}.dat`));
    const chunk = JSON.parse(new TextDecoder().decode(buffer)) as OSMChunk;
    const group = await this.buildChunk(key, chunk);
    if (!this.wanted.has(key)) {
      disposeChunk(group);
      return;
    }
    this.group.add(group);
    this.loaded.set(key, group);
  }

  private async buildChunk(key: string, chunk: OSMChunk): Promise<THREE.Group> {
    const group = new THREE.Group();
    group.name = `osm-${key}`;
    const roadPositions: number[] = [];
    const riverPositions: number[] = [];
    for (const line of chunk.roads) pushRibbon(roadPositions, line, 0.35);
    for (const line of chunk.rivers) pushRibbon(riverPositions, line, 0.55);

    // Buildings use the city facade shader: position, normal, uv and aInfo
    // (cols, rows, seed, style) per vertex, like the procedural city blocks.
    const bPos: number[] = [];
    const bNor: number[] = [];
    const bUv: number[] = [];
    const bInfo: number[] = [];
    const bIdx: number[] = [];

    for (let i = 0; i < chunk.buildings.length; i++) {
      const building = chunk.buildings[i];
      const points = pathPoints(building.p);
      if (points.length > 1 && points[0].distanceTo(points[points.length - 1]) < 0.5) points.pop();
      if (points.length < 3) continue;
      let centerX = 0;
      let centerZ = 0;
      for (const point of points) {
        centerX += point.x;
        centerZ += point.y;
      }
      centerX /= points.length;
      centerZ /= points.length;
      // Inside the procedural city square the city makes its own buildings.
      if (Math.abs(centerX - CITY.x) <= this.cityHalf && Math.abs(centerZ - CITY.z) <= this.cityHalf) continue;

      const bottom = terrainHeight(centerX, centerZ);
      const height = Math.max(3, Math.min(building.h, 55));
      const top = bottom + height;

      // Deterministic style and seed from the footprint centre.
      const roll = Math.abs(Math.sin(centerX * 12.9898 + centerZ * 78.233) * 43758.5453) % 1;
      const style = roll < 0.34 ? 1 : roll < 0.60 ? 2 : roll < 0.80 ? 4 : roll < 0.92 ? 5 : 0;
      const seed = (Math.abs(Math.sin(centerX * 39.346 + centerZ * 11.135) * 24634.6345) % 1) * 900 + 0.137;
      const rows = Math.max(1, Math.round(height / 4.8));

      // Walls must face outward: walk the outline clockwise in the (x, z) plane.
      let area2 = 0;
      for (let j = 0; j < points.length; j++) {
        const a = points[j];
        const b = points[(j + 1) % points.length];
        area2 += a.x * b.y - b.x * a.y;
      }
      if (area2 > 0) points.reverse();
      for (let j = 0; j < points.length; j++) {
        const a = points[j];
        const b = points[(j + 1) % points.length];
        const dx = b.x - a.x;
        const dz = b.y - a.y;
        const len = Math.hypot(dx, dz);
        if (len < 0.5) continue;
        const cols = Math.max(1, Math.round(len / 8.5));
        const nx = -dz / len;
        const nz = dx / len;
        const base = bPos.length / 3;
        bPos.push(a.x, bottom, a.y, b.x, bottom, b.y, b.x, top, b.y, a.x, top, a.y);
        for (let k = 0; k < 4; k++) {
          bNor.push(nx, 0, nz);
          bInfo.push(cols, rows, seed, style);
        }
        bUv.push(0, 0, 1, 0, 1, 1, 0, 1);
        bIdx.push(base, base + 1, base + 2, base, base + 2, base + 3);
      }

      // Roof (uv.x = -1 tells the shader this is a roof, not a facade).
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (const point of points) {
        minX = Math.min(minX, point.x);
        maxX = Math.max(maxX, point.x);
        minZ = Math.min(minZ, point.y);
        maxZ = Math.max(maxZ, point.y);
      }
      const spanX = Math.max(maxX - minX, 0.5);
      const spanZ = Math.max(maxZ - minZ, 0.5);
      const triangles = THREE.ShapeUtils.triangulateShape(points, []);
      for (const triangle of triangles) {
        const a = points[triangle[0]];
        const b = points[triangle[1]];
        const c = points[triangle[2]];
        // Face up: y part of (b - a) x (c - a) must be positive.
        const up = (b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y);
        const tri = up < 0 ? [a, c, b] : [a, b, c];
        const base = bPos.length / 3;
        for (const p of tri) {
          bPos.push(p.x, top, p.y);
          bNor.push(0, 1, 0);
          bUv.push(-1, 0.15 + 0.6 * 0.5 * ((p.x - minX) / spanX + (p.y - minZ) / spanZ));
          bInfo.push(-1, 0, seed, style);
        }
        bIdx.push(base, base + 1, base + 2);
      }
      if (i > 0 && i % 500 === 0) await nextFrame();
    }

    const roadMesh = makeMesh(roadPositions, this.roads, 'osm-roads');
    const riverMesh = makeMesh(riverPositions, this.rivers, 'osm-rivers');
    if (roadMesh) group.add(roadMesh);
    if (riverMesh) group.add(riverMesh);
    if (bPos.length > 0) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(bPos, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(bNor, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(bUv, 2));
      geo.setAttribute('aInfo', new THREE.Float32BufferAttribute(bInfo, 4));
      geo.setIndex(new THREE.BufferAttribute(new Uint32Array(bIdx), 1));
      geo.computeBoundingSphere();
      const buildingMesh = new THREE.Mesh(geo, this.buildingMaterial);
      buildingMesh.name = 'osm-buildings';
      buildingMesh.frustumCulled = true;
      buildingMesh.receiveShadow = true;
      group.add(buildingMesh);
    }
    return group;
  }

  dispose(): void {
    for (const group of this.loaded.values()) disposeChunk(group);
    this.loaded.clear();
    this.group.removeFromParent();
    this.roads.dispose();
    this.rivers.dispose();
  }
}
