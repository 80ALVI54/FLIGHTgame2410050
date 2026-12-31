import * as THREE from 'three';
import { RNG } from '../core/math';
import { CITY, terrainHeight, terrainNormal } from './terrain';
import type { SunShade } from './sunshade';

const CHUNK_SIZE = 760;
const CHUNK_RADIUS = 2;
const TREE_SPACING = 18;
const TREES_PER_FRAME = 1;

interface TreeInstance {
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  width: number;
  tint: number;
}

function createCanopyGeometry(sx: number, sy: number, sz: number, seed: number): THREE.BufferGeometry {
  const geometry = new THREE.SphereGeometry(1, 12, 8);
  const position = geometry.getAttribute('position');
  for (let i = 0; i < position.count; i++) {
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    const variation =
      1 +
      0.08 * Math.sin(x * 13 + y * 9 + seed) * Math.cos(z * 11 - y * 7 + seed * 1.7) +
      0.035 * Math.sin(z * 19 + x * 5 - seed * 0.6);
    position.setXYZ(i, x * sx * variation, y * sy * variation, z * sz * variation);
  }
  geometry.computeVertexNormals();
  return geometry;
}

function createTreeGeometry(): THREE.BufferGeometry {
  const parts = [
    { geometry: new THREE.CylinderGeometry(0.15, 0.38, 8.4, 8), x: 0, y: 4.2, z: 0, color: new THREE.Color(0x59412b) },
    { geometry: new THREE.CylinderGeometry(0.08, 0.14, 4.8, 6), x: -0.8, y: 7.1, z: 0, color: new THREE.Color(0x59412b), rz: -0.68 },
    { geometry: new THREE.CylinderGeometry(0.08, 0.14, 4.8, 6), x: 0.8, y: 7.3, z: 0, color: new THREE.Color(0x59412b), rz: 0.68 },
    { geometry: new THREE.CylinderGeometry(0.06, 0.12, 3.8, 6), x: 0.1, y: 8.8, z: 0.4, color: new THREE.Color(0x59412b), rz: 0.2 },
    ...[
      { x: 0, y: 10, z: 0, sx: 3.25, sy: 4.2, sz: 3.05, color: 0x235d38 },
      { x: -2.1, y: 8.6, z: 0.4, sx: 2.7, sy: 3.1, sz: 2.8, color: 0x2d7043 },
      { x: 2.15, y: 9.1, z: -0.65, sx: 2.8, sy: 3.35, sz: 2.6, color: 0x3b7a48 },
      { x: 0.25, y: 11.9, z: 0.65, sx: 2.65, sy: 3.2, sz: 2.55, color: 0x347549 },
      { x: -0.55, y: 7.4, z: -1.35, sx: 2.2, sy: 2.55, sz: 2.25, color: 0x27643d },
    ].map(({ x, y, z, sx, sy, sz, color }, index) => {
      const geometry = createCanopyGeometry(sx, sy, sz, index + 1);
      return { geometry, x, y, z, color: new THREE.Color(color) };
    }),
  ];
  const positions: number[] = [];
  const normals: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];

  for (const part of parts) {
    const geometry = part.geometry;
    if ('rz' in part && part.rz !== undefined) geometry.rotateZ(part.rz);
    geometry.translate(part.x, part.y, part.z);
    const position = geometry.getAttribute('position');
    const normal = geometry.getAttribute('normal');
    const start = positions.length / 3;
    const canopy = geometry.type === 'SphereGeometry';
    for (let i = 0; i < position.count; i++) {
      const x = position.getX(i);
      const y = position.getY(i);
      const z = position.getZ(i);
      positions.push(x, y, z);
      normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      const leafTone = canopy ? 0.86 + 0.18 * (0.5 + 0.5 * Math.sin(x * 13 + y * 9 + z * 17)) : 1;
      colors.push(part.color.r * leafTone, part.color.g * leafTone, part.color.b * leafTone);
    }
    const index = geometry.getIndex();
    for (let i = 0; i < (index?.count ?? position.count); i++) {
      indices.push(start + (index ? index.getX(i) : i));
    }
    geometry.dispose();
  }

  const combined = new THREE.BufferGeometry();
  combined.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  combined.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
  combined.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  combined.setIndex(indices);
  combined.computeBoundingSphere();
  return combined;
}

/** Streams low-poly, shaded broadleaf stands around the active flight area. */
export class MountainForest {
  readonly group = new THREE.Group();
  private readonly geometry = createTreeGeometry();
  private readonly material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    roughness: 0.94,
    metalness: 0,
  });
  private readonly chunks = new Map<string, THREE.InstancedMesh | null>();
  private readonly desired = new Set<string>();
  private readonly dummy = new THREE.Object3D();
  private readonly normal = new THREE.Vector3();
  private readonly tint = new THREE.Color();
  private queued: string[] = [];
  private centerKey = '';

  constructor(scene: THREE.Scene, shade: SunShade) {
    this.group.name = 'mountain-forest';
    scene.add(this.group);
    shade.applyToStandard(this.material);
  }

  update(x: number, z: number): void {
    const cx = Math.floor(x / CHUNK_SIZE);
    const cz = Math.floor(z / CHUNK_SIZE);
    const center = `${cx},${cz}`;
    if (center !== this.centerKey) {
      this.centerKey = center;
      this.desired.clear();
      for (let dz = -CHUNK_RADIUS; dz <= CHUNK_RADIUS; dz++) {
        for (let dx = -CHUNK_RADIUS; dx <= CHUNK_RADIUS; dx++) {
          this.desired.add(`${cx + dx},${cz + dz}`);
        }
      }
      for (const [key, mesh] of this.chunks) {
        if (this.desired.has(key)) continue;
        if (mesh) this.group.remove(mesh);
        this.chunks.delete(key);
      }
      this.queued = [...this.desired].filter((key) => !this.chunks.has(key));
    }

    const start = performance.now();
    let built = 0;
    while (this.queued.length > 0 && built < TREES_PER_FRAME && (built === 0 || performance.now() - start < 3)) {
      const key = this.queued.shift()!;
      if (!this.desired.has(key) || this.chunks.has(key)) continue;
      const [tx, tz] = key.split(',').map(Number);
      this.chunks.set(key, this.buildChunk(tx, tz));
      built++;
    }
  }

  private buildChunk(cx: number, cz: number): THREE.InstancedMesh | null {
    const trees: TreeInstance[] = [];
    const cells = Math.ceil(CHUNK_SIZE / TREE_SPACING);
    const spacing = CHUNK_SIZE / cells;
    const rng = new RNG((Math.imul(cx, 374761393) ^ Math.imul(cz, 668265263) ^ 0x5a17) >>> 0);
    const x0 = cx * CHUNK_SIZE;
    const z0 = cz * CHUNK_SIZE;

    for (let iz = 0; iz < cells; iz++) {
      for (let ix = 0; ix < cells; ix++) {
        const x = x0 + (ix + rng.next()) * spacing;
        const z = z0 + (iz + rng.next()) * spacing;
        if (Math.hypot(x - CITY.x, z - CITY.z) < CITY.radius + 850) continue;
        if (x > 22500 && Math.abs(z + 3500) < 5200) continue;

        const y = terrainHeight(x, z);
        const lowland = y < 80;
        if (y < 2.5 || y > 1880 || rng.next() > (lowland ? 0.62 : 0.8)) continue;
        if (terrainNormal(x, z, this.normal).y < 0.72) continue;
        trees.push({
          x,
          y,
          z,
          yaw: rng.next() * Math.PI * 2,
          scale: 0.68 + rng.next() * 0.82,
          width: 0.78 + rng.next() * 0.42,
          tint: 0.88 + rng.next() * 0.12,
        });
      }
    }

    if (trees.length === 0) return null;
    const mesh = new THREE.InstancedMesh(this.geometry, this.material, trees.length);
    mesh.name = `forest-${cx}-${cz}`;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    for (let i = 0; i < trees.length; i++) {
      const tree = trees[i];
      this.dummy.position.set(tree.x, tree.y, tree.z);
      this.dummy.rotation.set(0, tree.yaw, 0);
      this.dummy.scale.set(tree.scale * tree.width, tree.scale, tree.scale * tree.width);
      this.dummy.updateMatrix();
      mesh.setMatrixAt(i, this.dummy.matrix);
      this.tint.setScalar(tree.tint);
      mesh.setColorAt(i, this.tint);
    }
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    mesh.computeBoundingSphere();
    this.group.add(mesh);
    return mesh;
  }

  dispose(): void {
    this.group.removeFromParent();
    this.chunks.clear();
    this.geometry.dispose();
    this.material.dispose();
  }
}
