import * as THREE from 'three';
import { RNG } from '../core/math';
import { CITY, terrainHeight, terrainNormal } from './terrain';
import type { SunShade } from './sunshade';

const CHUNK_SIZE = 760;
const CHUNK_RADIUS = 2;
const TREE_SPACING = 24;
const TREES_PER_FRAME = 2;

interface TreeInstance {
  x: number;
  y: number;
  z: number;
  yaw: number;
  scale: number;
  width: number;
  tint: number;
}

function createTreeGeometry(): THREE.BufferGeometry {
  const parts = [
    { geometry: new THREE.CylinderGeometry(0.22, 0.42, 7.2, 7), x: 0, y: 3.6, z: 0, color: new THREE.Color(0x59412b) },
    { geometry: new THREE.CylinderGeometry(0.1, 0.18, 3.8, 5), x: -0.8, y: 6.2, z: 0, color: new THREE.Color(0x59412b), rz: -0.72 },
    { geometry: new THREE.CylinderGeometry(0.1, 0.18, 3.8, 5), x: 0.8, y: 6.2, z: 0, color: new THREE.Color(0x59412b), rz: 0.72 },
    { geometry: new THREE.IcosahedronGeometry(3.1, 1), x: 0, y: 8.5, z: 0, color: new THREE.Color(0x2d6240) },
    { geometry: new THREE.IcosahedronGeometry(2.35, 1), x: -1.75, y: 7.7, z: 0.35, color: new THREE.Color(0x347549) },
    { geometry: new THREE.IcosahedronGeometry(2.15, 1), x: 1.7, y: 8.0, z: -0.5, color: new THREE.Color(0x3d8050) },
    { geometry: new THREE.IcosahedronGeometry(2.0, 1), x: -0.25, y: 10.6, z: 0.2, color: new THREE.Color(0x347549) },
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
    for (let i = 0; i < position.count; i++) {
      positions.push(position.getX(i), position.getY(i), position.getZ(i));
      normals.push(normal.getX(i), normal.getY(i), normal.getZ(i));
      colors.push(part.color.r, part.color.g, part.color.b);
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

    for (let built = 0; built < TREES_PER_FRAME && this.queued.length > 0; built++) {
      const key = this.queued.shift()!;
      if (!this.desired.has(key) || this.chunks.has(key)) continue;
      const [tx, tz] = key.split(',').map(Number);
      this.chunks.set(key, this.buildChunk(tx, tz));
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
        if (rng.next() > 0.76) continue;
        const x = x0 + (ix + rng.next()) * spacing;
        const z = z0 + (iz + rng.next()) * spacing;
        if (Math.hypot(x - CITY.x, z - CITY.z) < CITY.radius + 850) continue;
        if (x > 22500 && Math.abs(z + 3500) < 5200) continue;

        const y = terrainHeight(x, z);
        if (y < 80 || y > 1880) continue;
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
