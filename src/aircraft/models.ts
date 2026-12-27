import * as THREE from 'three';
import type { AircraftId } from './specs';
import { AIRCRAFT_SPECS } from './specs';

export interface AircraftModel {
  id: AircraftId;
  group: THREE.Group;
  flames: THREE.Mesh[];
  flameMaterials: THREE.MeshBasicMaterial[];
  glowMaterials: THREE.MeshBasicMaterial[];
  wingtipL: THREE.Object3D;
  wingtipR: THREE.Object3D;
  engineL: THREE.Object3D;
  engineR: THREE.Object3D;
  cockpit: THREE.Object3D;
  gear: THREE.Group;
  visual: THREE.Group;
}

import type { SunShade } from '../world/sunshade';

export interface ModelOptions {
  livery?: number;
  accent?: number;
  enemy?: boolean;
}

// Mountain shade for every aircraft surface (set once by the game shell).
let activeShade: SunShade | null = null;
export function setAircraftShade(shade: SunShade): void {
  activeShade = shade;
}

function std(color: number, metalness = 0.6, roughness = 0.38, extra: Partial<THREE.MeshStandardMaterialParameters> = {}): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, metalness, roughness, envMapIntensity: 1.05, ...extra });
}

let paintDetail: { map: THREE.CanvasTexture; rough: THREE.CanvasTexture } | null = null;

/**
 * Shared procedural paint detail for airframes, generated once on a canvas:
 * panel seams, rivet rows, grime, airflow wear streaks, scratches, and a matching
 * roughness map so the paint is not a single flat gloss value.
 */
function paintDetailMaps(): { map: THREE.CanvasTexture; rough: THREE.CanvasTexture } {
  if (paintDetail) return paintDetail;
  const S = 256;
  let seed = 0x5eed1234;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  // Colour map: near white, so it adds seams and grime without changing the livery colour.
  const a = document.createElement('canvas');
  a.width = a.height = S;
  const ca = a.getContext('2d')!;
  ca.fillStyle = '#fafafa';
  ca.fillRect(0, 0, S, S);
  for (let i = 0; i < 90; i++) {
    const x = rnd() * S, y = rnd() * S, r = 8 + rnd() * 28, v = 222 + Math.floor(rnd() * 30);
    const g = ca.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${v},${v},${v + 3},0.12)`);
    g.addColorStop(1, `rgba(${v},${v},${v},0)`);
    ca.fillStyle = g;
    ca.fillRect(x - r, y - r, r * 2, r * 2);
  }
  for (let i = 0; i < 64; i++) {
    const x = rnd() * S, y = rnd() * S, len = 18 + rnd() * 70;
    ca.strokeStyle = `rgba(255,255,255,${(0.05 + rnd() * 0.08).toFixed(2)})`;
    ca.lineWidth = 1 + rnd() * 1.6;
    ca.beginPath();
    ca.moveTo(x, y);
    ca.lineTo(x + (rnd() - 0.5) * 5, y + len);
    ca.stroke();
  }
  for (let i = 0; i < 26; i++) {
    const x = rnd() * S, y = rnd() * S, ang = rnd() * 6.283, len = 6 + rnd() * 18;
    ca.strokeStyle = `rgba(112,116,122,${(0.22 + rnd() * 0.3).toFixed(2)})`;
    ca.lineWidth = 0.7;
    ca.beginPath();
    ca.moveTo(x, y);
    ca.lineTo(x + Math.cos(ang) * len, y + Math.sin(ang) * len);
    ca.stroke();
  }
  // Panel seams at the tile edges (1 m panels on the airframe).
  ca.strokeStyle = 'rgba(70,74,80,0.42)';
  ca.lineWidth = 1.3;
  ca.strokeRect(0.65, 0.65, S - 1.3, S - 1.3);
  // Rivet rows beside the seams.
  ca.fillStyle = 'rgba(64,68,74,0.34)';
  for (let i = 5; i < S; i += 9) {
    for (const d of [4.5, S - 4.5]) {
      ca.beginPath();
      ca.arc(i, d, 1.05, 0, 6.283);
      ca.fill();
      ca.beginPath();
      ca.arc(d, i, 1.05, 0, 6.283);
      ca.fill();
    }
  }
  // Roughness map: 1.0 = base gloss, darker = rougher grime in seams, lighter = polished wear.
  const b = document.createElement('canvas');
  b.width = b.height = S;
  const cb = b.getContext('2d')!;
  cb.fillStyle = '#ececec';
  cb.fillRect(0, 0, S, S);
  for (let i = 0; i < 80; i++) {
    const x = rnd() * S, y = rnd() * S, r = 10 + rnd() * 30, v = 216 + Math.floor(rnd() * 38);
    const g = cb.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, `rgba(${v},${v},${v},0.30)`);
    g.addColorStop(1, `rgba(${v},${v},${v},0)`);
    cb.fillStyle = g;
    cb.fillRect(x - r, y - r, r * 2, r * 2);
  }
  cb.strokeStyle = 'rgba(150,150,150,0.75)';
  cb.lineWidth = 3.2;
  cb.strokeRect(1.6, 1.6, S - 3.2, S - 3.2);
  const make = (c: HTMLCanvasElement, srgb: boolean) => {
    const t = new THREE.CanvasTexture(c);
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    return t;
  };
  paintDetail = { map: make(a, true), rough: make(b, false) };
  return paintDetail;
}

/** Apply per-vertex material attribute modulation to an existing mesh.
 *  Reads vertex attributes from geometry.userData.vertexAttrs (set in latheBody/wingGeometry)
 *  and modulates the material's metalness based on crevice shade and edge wear.
 *  Meant to be called right after the mesh is created with the material. */
const modulatedMaterials = new WeakSet<THREE.MeshStandardMaterial>();
function applyVertexModulation(mat: THREE.MeshStandardMaterial, mesh: THREE.Mesh): void {
  if (modulatedMaterials.has(mat)) return;
  const attr = mesh.geometry.getAttribute('aMaterialAttrs') as THREE.BufferAttribute | undefined;
  if (!attr || attr.count === 0) return;
  let wear = 0;
  let crevice = 0;
  for (let i = 0; i < attr.count; i++) {
    crevice += attr.getY(i);
    wear += attr.getZ(i);
  }
  wear = Math.max(0, Math.min(1, wear / attr.count));
  crevice = Math.max(0, Math.min(1, crevice / attr.count));
  // Reduce metalness slightly on worn, shaded average surfaces. Each material is
  // shared between meshes, so apply the adjustment once per material.
  mat.metalness = Math.max(0.1, mat.metalness - wear * 0.15 - crevice * 0.1);
  modulatedMaterials.add(mat);
}

/** Painted airframe surface: metallic paint with the shared panel-line / wear detail maps. */
function paint(color: number, metalness = 0.6, roughness = 0.38, extra: Partial<THREE.MeshStandardMaterialParameters> = {}): THREE.MeshStandardMaterial {
  const d = paintDetailMaps();
  return new THREE.MeshStandardMaterial({ color, metalness, roughness, envMapIntensity: 1.05, map: d.map, roughnessMap: d.rough, ...extra });
}

/** Thin lifting surface from a planform polygon [x, z]. */
function wingGeometry(points: [number, number][], thickness: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) shape.lineTo(points[i][0], points[i][1]);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: true, bevelThickness: thickness * 0.22, bevelSize: thickness * 0.3, bevelSegments: 1, steps: 1, curveSegments: 1 });
  geo.rotateX(Math.PI / 2);
  // Add per-vertex material attributes: panel index, crevice shade, edge wear.
  // Panel index goes from 0 at root to 1 at tip; crevice shade increases toward trailing edge;
  // edge wear increases toward tip.
  const pa = new THREE.BufferAttribute(new Float32Array(3 * geo.attributes.position.count), 3);
  for (let i = 0; i < geo.attributes.position.count; i++) {
    const x = geo.attributes.position.getX(i);
    const z = geo.attributes.position.getZ(i);
    // panel index: 0 at root, 1 at tip (based on x position)
    const panelIdx = Math.min(1, Math.abs(x) / (thickness * 0.5 + 0.1));
    // crevice shade: stronger where |z| is larger (more "bent" / edge-on)
    const crevice = 0.3 + 0.4 * Math.abs(z) / (thickness * 0.5 + 0.2);
    // edge wear: increases toward tip
    const wear = Math.min(1, (Math.abs(x) + 0.1) / (thickness * 2 + 0.2));
    pa.setXYZ(i, panelIdx, crevice, wear);
  }
  geo.setAttribute('aMaterialAttrs', pa);
  return geo;
}

/** Vertical fin from polygon [z, y], extruded across X and centred on X. */
function finGeometry(points: [number, number][], thickness: number): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(points[0][0], points[0][1]);
  for (let i = 1; i < points.length; i++) shape.lineTo(points[i][0], points[i][1]);
  shape.closePath();
  const geo = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: true, bevelThickness: thickness * 0.25, bevelSize: thickness * 0.3, bevelSegments: 1, steps: 1, curveSegments: 1 });
  geo.rotateY(-Math.PI / 2);
  geo.translate(thickness / 2, 0, 0);
  return geo;
}

function latheBody(profile: [number, number][], length: number, radial = 22, yScale = 0.78): THREE.BufferGeometry {
  const pts = profile.map(([t, r]) => new THREE.Vector2(Math.max(r, 0.015), t));
  const geo = new THREE.LatheGeometry(pts, radial);
  geo.rotateX(Math.PI / 2);
  geo.translate(0, 0, -length / 2);
  geo.scale(1, yScale, 1);
  // Scale the lathe UVs to about one detail-texture tile per metre, so panel
  // seams and rivets have the same size on the fuselage as on the wings.
  const uv = geo.attributes.uv as THREE.BufferAttribute;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 6, uv.getY(i) * Math.max(1, Math.round(length)));

  // Add per-vertex material attributes: panel index, crevice shade, edge wear.
  // Panel index varies around the ring (0 at front, 1 at rear), crevice shade
  // increases toward the trailing edge (higher V), and edge wear increases toward tips.
  const pa = new THREE.BufferAttribute(new Float32Array(3 * uv.count), 3);
  for (let i = 0; i < uv.count; i++) {
    const ring = Math.floor(i / radial) % radial;
    const v = uv.getY(i);
    const crevice = (v > 0.5 ? 0.5 + v * 0.5 : 0.25) * 0.8; // darker toward trailing edge
    // Use angular position for wear – outer rings get more wear
    const ringIdx = i % radial;
    const wear = (ringIdx / radial) * 0.5;
    pa.setXYZ(i, ring / radial, crevice, wear);
  }
  geo.setAttribute('aMaterialAttrs', pa);
  return geo;
}

function cylinder(radiusTop: number, radiusBottom: number, length: number, radial = 14): THREE.BufferGeometry {
  const geo = new THREE.CylinderGeometry(radiusTop, radiusBottom, length, radial);
  geo.rotateX(Math.PI / 2);
  return geo;
}

function makeNozzle(x: number, y: number, zExit: number, radius: number, flameLength: number, mats: { dark: THREE.Material; glow: THREE.MeshBasicMaterial }, result: AircraftModel): void {
  const group = new THREE.Group();
  group.position.set(x, y, zExit);
  const shell = new THREE.Mesh(cylinder(radius * 1.06, radius * 0.82, 1.5, 18), mats.dark);
  shell.position.z = -0.75;
  group.add(shell);
  const ring = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.98, radius * 0.1, 8, 20), mats.dark);
  ring.position.z = 0.03;
  group.add(ring);
  const inner = new THREE.Mesh(new THREE.CircleGeometry(radius * 0.86, 20), mats.glow);
  inner.position.z = -0.08;
  group.add(inner);

  // Afterburner plume: layered cones with additive blending.
  const mkFlame = (r: number, len: number, color: number, opacity: number) => {
    const geo = new THREE.ConeGeometry(r, len, 14, 1, true);
    geo.rotateX(Math.PI / 2);
    geo.translate(0, 0, len / 2);
    const m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false });
    const mesh = new THREE.Mesh(geo, m);
    mesh.position.z = 0.1;
    mesh.frustumCulled = false;
    result.flameMaterials.push(m);
    result.flames.push(mesh);
    return mesh;
  };
  group.add(mkFlame(radius * 0.72, flameLength, 0x6aa8ff, 0.42));
  group.add(mkFlame(radius * 0.5, flameLength * 0.72, 0xffa040, 0.62));
  group.add(mkFlame(radius * 0.28, flameLength * 0.42, 0xfff2cf, 0.85));
  result.group.add(group);
}

const decalCache = new Map<string, THREE.CanvasTexture>();
function textTexture(text: string, color: string): THREE.CanvasTexture {
  const key = text + color;
  const cached = decalCache.get(key);
  if (cached) return cached;
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, 512, 128);
  ctx.font = 'italic 900 86px Arial Black, Impact, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 4;
  ctx.strokeStyle = 'rgba(0,0,0,.35)';
  ctx.strokeText(text, 256, 68);
  ctx.fillStyle = color;
  ctx.fillText(text, 256, 68);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  decalCache.set(key, tex);
  return tex;
}

function makeDecal(text: string, color: string, width: number, height: number): THREE.Mesh {
  const mat = new THREE.MeshBasicMaterial({ map: textTexture(text, color), transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: true });
  return new THREE.Mesh(new THREE.PlaneGeometry(width, height), mat);
}

function addGear(result: AircraftModel, noseZ: number, mainZ: number, track: number, clearance: number, wheelR: number): void {
  const gear = new THREE.Group();
  const strutMat = std(0x30363d, 0.8, 0.35);
  const wheelMat = std(0x0c0d0f, 0.1, 0.85);
  const strut = (x: number, z: number, topY: number) => {
    const bar = new THREE.Mesh(new THREE.CylinderGeometry(0.075, 0.075, topY - (-clearance + wheelR), 8), strutMat);
    bar.position.set(x, (topY + (-clearance + wheelR)) / 2, z);
    gear.add(bar);
    const wheel = new THREE.Mesh(new THREE.CylinderGeometry(wheelR, wheelR, 0.22, 14), wheelMat);
    wheel.rotation.z = Math.PI / 2;
    wheel.position.set(x, -clearance + wheelR, z);
    gear.add(wheel);
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(wheelR * 0.42, wheelR * 0.42, 0.25, 10), strutMat);
    hub.rotation.z = Math.PI / 2;
    hub.position.copy(wheel.position);
    gear.add(hub);
  };
  const topY = -0.35;
  strut(0, noseZ, topY);
  strut(-track, mainZ, topY);
  strut(track, mainZ, topY);
  const doorMat = paint(result.group.userData.bodyColor ?? 0x8d969f, 0.5, 0.5, { side: THREE.DoubleSide });
  const door = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.04, 1.3), doorMat);
  door.position.set(-track - 0.42, -0.48, mainZ);
  gear.add(door);
  gear.visible = false;
  result.gear = gear;
  result.visual.add(gear);
}

function buildF18(id: 'fa18e' | 'fa18f', opts: ModelOptions): AircraftModel {
  const spec = AIRCRAFT_SPECS[id];
  const enemy = !!opts.enemy;
  const bodyColor = opts.livery ?? (enemy ? 0x3d4248 : spec.color);
  const accent = opts.accent ?? (enemy ? 0xb62822 : spec.accent);
  const group = new THREE.Group();
  group.userData.bodyColor = bodyColor;
  const visual = new THREE.Group();
  group.add(visual);

  const bodyMat = paint(bodyColor, 0.58, 0.4);
  const darkMat = std(0x272c32, 0.72, 0.42);
  const panelMat = paint(enemy ? 0x2e3338 : 0x737d87, 0.55, 0.45);
  const glassMat = new THREE.MeshPhysicalMaterial({ color: 0x0a1620, metalness: 0.92, roughness: 0.06, transparent: true, opacity: 0.8, envMapIntensity: 2.1, clearcoat: 1, clearcoatRoughness: 0.05 });
  const blackMat = std(0x050607, 0.25, 0.8);
  const accentMat = paint(accent, 0.45, 0.42);

  // Fuselage
  const L = 17.2;
  const body = new THREE.Mesh(latheBody([[0, 0.035], [0.55, 0.19], [1.7, 0.37], [3.2, 0.6], [4.8, 0.84], [6.6, 0.96], [8.8, 1.02], [11.2, 0.98], [13.4, 0.88], [15.4, 0.72], [17.2, 0.55]], L, 24, 0.76), bodyMat);
  visual.add(body);
  // Dorsal spine
  const spine = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.38, 6.4), panelMat);
  spine.position.set(0, 0.62, 2.4);
  visual.add(spine);

  // LERX
  const lerxGeo = wingGeometry([[0.55, -5.6], [1.6, -2.2], [1.74, 0.8], [0.82, 0.8]], 0.22);
  const lerxR = new THREE.Mesh(lerxGeo, bodyMat);
  lerxR.position.set(0, 0.1, 0);
  visual.add(lerxR);
  const lerxGeo2 = wingGeometry([[-0.55, -5.6], [-0.82, 0.8], [-1.74, 0.8], [-1.6, -2.2]], 0.22);
  const lerxL = new THREE.Mesh(lerxGeo2, bodyMat);
  lerxL.position.set(0, 0.1, 0);
  visual.add(lerxL);

  // Wings
  const wingR = new THREE.Mesh(wingGeometry([[0.82, -2.7], [6.75, 0.35], [6.82, 1.28], [0.86, 2.55]], 0.17), bodyMat);
  wingR.position.y = -0.12;
  visual.add(wingR);
  const wingL = new THREE.Mesh(wingGeometry([[-0.82, -2.7], [-0.86, 2.55], [-6.82, 1.28], [-6.75, 0.35]], 0.17), bodyMat);
  wingL.position.y = -0.12;
  visual.add(wingL);
  // Wing fold / flap panels
  for (const s of [-1, 1]) {
    const flap = new THREE.Mesh(new THREE.BoxGeometry(3.2, 0.05, 0.5), panelMat);
    flap.position.set(s * 4.0, -0.05, 1.3);
    flap.rotation.y = s * 0.19;
    visual.add(flap);
  }

  // Tailplanes
  const tailR = new THREE.Mesh(wingGeometry([[0.62, 5.4], [2.85, 6.75], [2.95, 7.75], [0.68, 8.35]], 0.11), bodyMat);
  tailR.position.y = 0.02;
  visual.add(tailR);
  const tailL = new THREE.Mesh(wingGeometry([[-0.62, 5.4], [-0.68, 8.35], [-2.95, 7.75], [-2.85, 6.75]], 0.11), bodyMat);
  tailL.position.y = 0.02;
  visual.add(tailL);

  // Twin vertical tails
  const finShape: [number, number][] = [[4.85, 0], [8.25, 0], [8.35, 2.9], [7.02, 3.15], [6.1, 2.15]];
  for (const s of [-1, 1]) {
    const fin = new THREE.Mesh(finGeometry(finShape, 0.15), bodyMat);
    fin.position.set(s * 1.42, 0.38, 0);
    fin.rotation.z = -s * 0.21;
    visual.add(fin);
    const finAccent = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.3, 1.4), accentMat);
    finAccent.position.set(s * 1.86, 2.88, 7.38);
    finAccent.rotation.z = -s * 0.21;
    visual.add(finAccent);
    const decal = makeDecal(enemy ? 'AGGRS' : id === 'fa18f' ? 'VFA-2' : 'VFA-31', enemy ? '#ffd7d2' : '#f4f6f8', 2.3, 0.58);
    decal.position.set(s * 1.82, 2.15, 7.25);
    decal.rotation.y = s * Math.PI / 2 - s * 0.21;
    decal.rotation.z = -s * 0.21;
    visual.add(decal);
  }

  // Intakes
  for (const s of [-1, 1]) {
    const intake = new THREE.Mesh(new THREE.BoxGeometry(0.74, 0.72, 3.3), panelMat);
    intake.position.set(s * 1.02, -0.46, -2.9);
    intake.rotation.x = -0.04;
    visual.add(intake);
    const lip = new THREE.Mesh(new THREE.BoxGeometry(0.64, 0.62, 0.08), blackMat);
    lip.position.set(s * 1.02, -0.42, -4.58);
    visual.add(lip);
  }

  // Canopy (single or tandem)
  const twoSeat = id === 'fa18f';
  const canopyLen = twoSeat ? 2.35 : 1.8;
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(1, 22, 14), glassMat);
  canopy.scale.set(0.5, 0.56, canopyLen);
  canopy.position.set(0, 0.72, twoSeat ? -4.15 : -4.55);
  visual.add(canopy);
  const canopyFrame = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.045, 8, 20), darkMat);
  canopyFrame.position.set(0, 0.72, twoSeat ? -4.15 : -4.55);
  canopyFrame.scale.set(1, 1.05, 1);
  visual.add(canopyFrame);
  if (twoSeat) {
    const divider = new THREE.Mesh(new THREE.TorusGeometry(0.49, 0.04, 8, 20), darkMat);
    divider.position.set(0, 0.72, -4.15);
    visual.add(divider);
  }
  const cockpit = new THREE.Object3D();
  cockpit.position.set(0, 0.98, twoSeat ? -3.35 : -3.45);
  visual.add(cockpit);

  // Nose probe & antenna
  const probe = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 1.0, 6), darkMat);
  probe.rotation.x = Math.PI / 2;
  probe.position.set(0, 0, -9.15);
  visual.add(probe);
  const antenna = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.5, 0.45), darkMat);
  antenna.position.set(0, 0.96, 1.2);
  antenna.rotation.x = -0.25;
  visual.add(antenna);

  // Fuselage markings
  const navy = makeDecal(enemy ? 'AGGRESSOR' : 'NAVY', enemy ? '#e8d9d7' : '#1a2027', 2.5, 0.62);
  navy.position.set(0.885, 0.22, 1.8);
  navy.rotation.y = Math.PI / 2;
  visual.add(navy);
  const navy2 = makeDecal(enemy ? 'AGGRESSOR' : 'NAVY', enemy ? '#e8d9d7' : '#1a2027', 2.5, 0.62);
  navy2.position.set(-0.885, 0.22, 1.8);
  navy2.rotation.y = -Math.PI / 2;
  visual.add(navy2);

  // Wing pylons and inert missile shapes
  const missileMat = paint(0xd8dde2, 0.5, 0.4);
  for (const s of [-1, 1]) {
    for (let i = 0; i < 2; i++) {
      const px = s * (2.6 + i * 1.45);
      const pz = -0.9 + i * 0.85;
      const msl = new THREE.Mesh(cylinder(0.085, 0.085, 2.9, 8), missileMat);
      msl.position.set(px, -0.48, pz);
      visual.add(msl);
      const nose = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.42, 8), missileMat);
      nose.rotation.x = -Math.PI / 2;
      nose.position.set(px, -0.48, pz - 1.66);
      visual.add(nose);
      const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.28, 1.1), darkMat);
      pylon.position.set(px, -0.27, pz);
      visual.add(pylon);
    }
    // Wingtip rail
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.14, 2.2), missileMat);
    rail.position.set(s * 6.8, -0.02, 0.4);
    visual.add(rail);
  }

  const result = {
    id,
    group,
    visual,
    flames: [] as THREE.Mesh[],
    flameMaterials: [] as THREE.MeshBasicMaterial[],
    glowMaterials: [] as THREE.MeshBasicMaterial[],
    wingtipL: new THREE.Object3D(),
    wingtipR: new THREE.Object3D(),
    engineL: new THREE.Object3D(),
    engineR: new THREE.Object3D(),
    cockpit,
    gear: new THREE.Group(),
  } as AircraftModel;
  result.wingtipL.position.set(-6.85, 0.05, 0.8);
  result.wingtipR.position.set(6.85, 0.05, 0.8);
  result.engineL.position.set(-0.6, 0, 9.2);
  result.engineR.position.set(0.6, 0, 9.2);
  visual.add(result.wingtipL, result.wingtipR, result.engineL, result.engineR);

  const darkNozzle = std(0x1a1410, 0.4, 0.72);
  for (const s of [-1, 1]) {
    const glow = new THREE.MeshBasicMaterial({ color: 0xff8a3c, toneMapped: false, transparent: true, opacity: 0.35 });
    result.glowMaterials.push(glow);
    makeNozzle(s * 0.6, 0, 8.95, 0.45, 7.5, { dark: darkNozzle, glow }, result);
  }
  addGear(result, -4.15, 1.25, 1.25, spec.gearClearance, 0.3);
  finalize(result);
  return result;
}

function buildF14(opts: ModelOptions): AircraftModel {
  const spec = AIRCRAFT_SPECS.f14;
  const enemy = !!opts.enemy;
  const bodyColor = opts.livery ?? (enemy ? 0x454a50 : spec.color);
  const accent = opts.accent ?? (enemy ? 0xb62822 : spec.accent);
  const group = new THREE.Group();
  group.userData.bodyColor = bodyColor;
  const visual = new THREE.Group();
  group.add(visual);
  const bodyMat = paint(bodyColor, 0.56, 0.42);
  const panelMat = paint(enemy ? 0x30353a : 0x5e6b78, 0.6, 0.42);
  const darkMat = std(0x20252b, 0.75, 0.4);
  const glassMat = new THREE.MeshPhysicalMaterial({ color: 0x0b1722, metalness: 0.92, roughness: 0.06, transparent: true, opacity: 0.8, envMapIntensity: 2.1, clearcoat: 1 });
  const blackMat = std(0x040506, 0.25, 0.85);
  const accentMat = paint(accent, 0.45, 0.4);

  // Main fuselage from sharp nose to wing glove
  const L = 17.0;
  const body = new THREE.Mesh(latheBody([[0, 0.03], [0.5, 0.12], [1.5, 0.25], [2.6, 0.42], [4.2, 0.72], [6.0, 1.02], [8.0, 1.22], [10.2, 1.3], [12.2, 1.25], [14.0, 1.08], [15.8, 0.92], [17.0, 0.8]], L, 26, 0.72), bodyMat);
  visual.add(body);

  // Wide lifting glove / fuselage blend
  const glove = new THREE.Mesh(new THREE.BoxGeometry(3.0, 1.15, 7.3), bodyMat);
  glove.position.set(0, -0.05, 1.0);
  visual.add(glove);

  // Variable-sweep wings, shown in the swept attack position
  const wingR = new THREE.Mesh(wingGeometry([[1.35, -2.25], [8.55, 1.05], [8.55, 2.65], [1.35, 2.55]], 0.19), bodyMat);
  wingR.position.y = -0.24;
  visual.add(wingR);
  const wingL = new THREE.Mesh(wingGeometry([[-1.35, -2.25], [-1.35, 2.55], [-8.55, 2.65], [-8.55, 1.05]], 0.19), bodyMat);
  wingL.position.y = -0.24;
  visual.add(wingL);
  // Wing gloves (fixed inboard panels)
  const wn = new THREE.Mesh(wingGeometry([[1.05, -4.3], [2.9, -2.8], [3.05, 1.2], [1.1, 2.4]], 0.24), panelMat);
  wn.position.y = -0.05;
  visual.add(wn);
  const wn2 = new THREE.Mesh(wingGeometry([[-1.05, -4.3], [-1.1, 2.4], [-3.05, 1.2], [-2.9, -2.8]], 0.24), panelMat);
  wn2.position.y = -0.05;
  visual.add(wn2);

  // All-moving tailplanes
  const tailR = new THREE.Mesh(wingGeometry([[0.75, 6.2], [3.5, 7.55], [3.55, 8.55], [0.85, 9.15]], 0.12), bodyMat);
  tailR.position.y = 0.05;
  visual.add(tailR);
  const tailL = new THREE.Mesh(wingGeometry([[-0.75, 6.2], [-0.85, 9.15], [-3.55, 8.55], [-3.5, 7.55]], 0.12), bodyMat);
  tailL.position.y = 0.05;
  visual.add(tailL);

  // Twin canted tails
  const finShape: [number, number][] = [[5.0, 0], [9.0, 0], [9.05, 2.75], [7.65, 3.35], [6.25, 2.15]];
  for (const s of [-1, 1]) {
    const fin = new THREE.Mesh(finGeometry(finShape, 0.17), bodyMat);
    fin.position.set(s * 1.95, 0.36, 0);
    fin.rotation.z = -s * 0.2;
    visual.add(fin);
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.38, 1.55), accentMat);
    tip.position.set(s * 2.62, 3.02, 8.32);
    tip.rotation.z = -s * 0.2;
    visual.add(tip);
    const decal = makeDecal(enemy ? 'AGGRS' : 'VF-1', enemy ? '#ffd7d2' : '#161b21', 2.2, 0.58);
    decal.position.set(s * 2.4, 2.0, 7.95);
    decal.rotation.y = s * Math.PI / 2 - s * 0.2;
    decal.rotation.z = -s * 0.2;
    visual.add(decal);
  }

  // Twin engine nacelles
  const nozzleMat = std(0x1a1410, 0.4, 0.72);
  const result = {
    id: 'f14',
    group,
    visual,
    flames: [] as THREE.Mesh[],
    flameMaterials: [] as THREE.MeshBasicMaterial[],
    glowMaterials: [] as THREE.MeshBasicMaterial[],
    wingtipL: new THREE.Object3D(),
    wingtipR: new THREE.Object3D(),
    engineL: new THREE.Object3D(),
    engineR: new THREE.Object3D(),
    cockpit: new THREE.Object3D(),
    gear: new THREE.Group(),
  } as AircraftModel;
  for (const s of [-1, 1]) {
    const nac = new THREE.Mesh(cylinder(0.58, 0.74, 8.2, 16), panelMat);
    nac.position.set(s * 1.02, -0.56, 3.6);
    visual.add(nac);
    const intake = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.8, 2.8), panelMat);
    intake.position.set(s * 1.08, -0.68, -2.6);
    visual.add(intake);
    const lip = new THREE.Mesh(new THREE.BoxGeometry(0.82, 0.68, 0.08), blackMat);
    lip.position.set(s * 1.08, -0.64, -4.02);
    visual.add(lip);
    const glow = new THREE.MeshBasicMaterial({ color: 0xff8a3c, toneMapped: false, transparent: true, opacity: 0.35 });
    result.glowMaterials.push(glow);
    makeNozzle(s * 1.02, -0.56, 8.85, 0.56, 8.2, { dark: nozzleMat, glow }, result);
  }
  result.engineL.position.set(-1.02, -0.56, 9.1);
  result.engineR.position.set(1.02, -0.56, 9.1);
  result.wingtipL.position.set(-8.58, -0.1, 2.0);
  result.wingtipR.position.set(8.58, -0.1, 2.0);
  visual.add(result.engineL, result.engineR, result.wingtipL, result.wingtipR);

  // Big two-seat canopy
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 14), glassMat);
  canopy.scale.set(0.55, 0.6, 2.35);
  canopy.position.set(0, 0.58, -4.55);
  visual.add(canopy);
  const frame = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.05, 8, 22), darkMat);
  frame.position.set(0, 0.58, -4.55);
  frame.scale.set(1, 1.05, 1);
  visual.add(frame);
  const divider = new THREE.Mesh(new THREE.TorusGeometry(0.54, 0.04, 8, 20), darkMat);
  divider.position.set(0, 0.58, -4.7);
  visual.add(divider);
  result.cockpit.position.set(0, 1.1, -4.05);
  visual.add(result.cockpit);

  // Probe, antenna and markings
  const probe = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 1.2, 6), darkMat);
  probe.rotation.x = Math.PI / 2;
  probe.position.set(0, -0.02, -9.4);
  visual.add(probe);
  const navy = makeDecal(enemy ? 'AGGRESSOR' : 'NAVY', enemy ? '#e8d9d7' : '#161b21', 2.4, 0.6);
  navy.position.set(1.245, 0.18, 4.0);
  navy.rotation.y = Math.PI / 2;
  visual.add(navy);
  const navy2 = makeDecal(enemy ? 'AGGRESSOR' : 'NAVY', enemy ? '#e8d9d7' : '#161b21', 2.4, 0.6);
  navy2.position.set(-1.245, 0.18, 4.0);
  navy2.rotation.y = -Math.PI / 2;
  visual.add(navy2);

  // Phoenix missiles under the glove
  const mslMat = paint(0xd7dce1, 0.5, 0.4);
  for (const s of [-1, 1]) {
    for (let i = 0; i < 2; i++) {
      const msl = new THREE.Mesh(cylinder(0.11, 0.11, 3.4, 8), mslMat);
      msl.position.set(s * (2.25 + i * 0.62), -0.7, 0.2);
      visual.add(msl);
      const nose = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.5, 8), mslMat);
      nose.rotation.x = -Math.PI / 2;
      nose.position.set(msl.position.x, -0.7, -1.98);
      visual.add(nose);
    }
  }

  addGear(result, -4.5, 1.5, 1.55, spec.gearClearance, 0.36);
  finalize(result);
  return result;
}

let splinterCamo: THREE.CanvasTexture | null = null;
/** Blue digital splinter camouflage for the MiG-29 airframe (tileable canvas texture). */
function blueSplinterCamo(): THREE.CanvasTexture {
  if (splinterCamo) return splinterCamo;
  const S = 512;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#5f9fd0';
  ctx.fillRect(0, 0, S, S);
  const cols = ['#8cc0e2', '#2e6fae', '#173a6b', '#4fb2cf', '#1f4f8a', '#6fb6dd'];
  let seed = 0x29c0ffee;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const cell = 16;
  // Draw with wrap copies so the texture tiles on the fuselage and wings.
  const block = (color: string, x: number, y: number, w: number, h: number) => {
    ctx.fillStyle = color;
    for (const ox of [-S, 0, S]) for (const oy of [-S, 0, S]) ctx.fillRect(x + ox, y + oy, w, h);
  };
  for (let i = 0; i < 150; i++) {
    const col = cols[Math.floor(rnd() * cols.length)];
    const w = cell * (2 + Math.floor(rnd() * 5));
    const h = cell * (1 + Math.floor(rnd() * 3));
    block(col, Math.floor(rnd() * (S / cell)) * cell, Math.floor(rnd() * (S / cell)) * cell, w, h);
  }
  // Small pixel steps on the block edges for the digital splinter look.
  for (let i = 0; i < 190; i++) {
    const col = cols[Math.floor(rnd() * cols.length)];
    block(col, Math.floor(rnd() * (S / cell)) * cell, Math.floor(rnd() * (S / cell)) * cell, cell * (1 + Math.floor(rnd() * 2)), cell);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  splinterCamo = tex;
  return tex;
}

/** Twin-tail, twin-engine fighter in blue splinter camouflage (MiG-29 look-alike). */
function buildMig29(opts: ModelOptions): AircraftModel {
  const spec = AIRCRAFT_SPECS.mig29;
  const enemy = !!opts.enemy;
  const bodyColor = opts.livery ?? (enemy ? 0x3d4248 : spec.color);
  const accent = opts.accent ?? (enemy ? 0xb62822 : spec.accent);
  const group = new THREE.Group();
  group.userData.bodyColor = bodyColor;
  const visual = new THREE.Group();
  group.add(visual);

  const bodyMat = paint(bodyColor, 0.42, 0.42, { map: blueSplinterCamo() });
  const panelMat = paint(enemy ? 0x2e3338 : 0x8fa3b5, 0.55, 0.45);
  const darkMat = std(0x232a31, 0.75, 0.4);
  const accentMat = paint(accent, 0.45, 0.4);
  const glassMat = new THREE.MeshPhysicalMaterial({ color: 0x0a1620, metalness: 0.92, roughness: 0.06, transparent: true, opacity: 0.8, envMapIntensity: 2.1, clearcoat: 1, clearcoatRoughness: 0.05 });
  const blackMat = std(0x040506, 0.25, 0.85);

  // Fuselage
  const L = 17.3;
  const body = new THREE.Mesh(latheBody([[0, 0.03], [0.5, 0.16], [1.4, 0.34], [2.8, 0.55], [4.4, 0.72], [6.2, 0.86], [8.2, 0.95], [10.5, 0.98], [13.0, 0.95], [15.2, 0.84], [17.3, 0.66]], L, 26, 0.82), bodyMat);
  visual.add(body);
  // Blended wing-body centre section
  const centre = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.85, 6.2), bodyMat);
  centre.position.set(0, -0.06, 1.1);
  visual.add(centre);

  // Nose probe, radome tip and IRST ball
  const probe = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.028, 1.25, 6), darkMat);
  probe.rotation.x = Math.PI / 2;
  probe.position.set(0, 0, -9.25);
  visual.add(probe);
  const irst = new THREE.Mesh(new THREE.SphereGeometry(0.17, 14, 10), glassMat);
  irst.position.set(0.3, 0.36, -5.55);
  visual.add(irst);

  // Leading-edge root extensions beside the cockpit
  const lerxR = new THREE.Mesh(wingGeometry([[0.62, -4.7], [1.55, -0.4], [1.65, 2.4], [0.88, 2.4]], 0.2), bodyMat);
  lerxR.position.y = 0.08;
  visual.add(lerxR);
  const lerxL = new THREE.Mesh(wingGeometry([[-0.62, -4.7], [-0.88, 2.4], [-1.65, 2.4], [-1.55, -0.4]], 0.2), bodyMat);
  lerxL.position.y = 0.08;
  visual.add(lerxL);

  // Swept wings with clipped tips
  const wingR = new THREE.Mesh(wingGeometry([[0.9, -1.6], [5.6, 2.35], [5.65, 3.55], [0.95, 3.1]], 0.15), bodyMat);
  wingR.position.y = -0.13;
  visual.add(wingR);
  const wingL = new THREE.Mesh(wingGeometry([[-0.9, -1.6], [-0.95, 3.1], [-5.65, 3.55], [-5.6, 2.35]], 0.15), bodyMat);
  wingL.position.y = -0.13;
  visual.add(wingL);
  for (const s of [-1, 1]) {
    const flap = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.05, 0.42), panelMat);
    flap.position.set(s * 3.3, -0.08, 2.85);
    flap.rotation.y = s * 0.34;
    visual.add(flap);
  }

  // Tailplanes
  const tailR = new THREE.Mesh(wingGeometry([[0.6, 5.9], [3.45, 7.05], [3.5, 8.05], [0.66, 8.6]], 0.1), bodyMat);
  tailR.position.y = 0.04;
  visual.add(tailR);
  const tailL = new THREE.Mesh(wingGeometry([[-0.6, 5.9], [-0.66, 8.6], [-3.5, 8.05], [-3.45, 7.05]], 0.1), bodyMat);
  tailL.position.y = 0.04;
  visual.add(tailL);

  // Twin canted vertical tails
  const finShape: [number, number][] = [[5.5, 0], [9.3, 0], [9.4, 2.85], [8.15, 3.3], [6.75, 2.05]];
  for (const s of [-1, 1]) {
    const fin = new THREE.Mesh(finGeometry(finShape, 0.16), bodyMat);
    fin.position.set(s * 1.32, 0.44, 0);
    fin.rotation.z = -s * 0.2;
    visual.add(fin);
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.34, 1.2), accentMat);
    tip.position.set(s * 1.9, 3.02, 8.55);
    tip.rotation.z = -s * 0.2;
    visual.add(tip);
    const decal = makeDecal(enemy ? 'AGGRS' : 'FULCRUM', enemy ? '#ffd7d2' : '#eaf4fb', 2.0, 0.5);
    decal.position.set(s * 1.72, 2.1, 8.1);
    decal.rotation.y = s * Math.PI / 2 - s * 0.2;
    decal.rotation.z = -s * 0.2;
    visual.add(decal);
  }

  // Engine nacelles under the rear fuselage and twin nozzles
  const result = {
    id: 'mig29',
    group,
    visual,
    flames: [] as THREE.Mesh[],
    flameMaterials: [] as THREE.MeshBasicMaterial[],
    glowMaterials: [] as THREE.MeshBasicMaterial[],
    wingtipL: new THREE.Object3D(),
    wingtipR: new THREE.Object3D(),
    engineL: new THREE.Object3D(),
    engineR: new THREE.Object3D(),
    cockpit: new THREE.Object3D(),
    gear: new THREE.Group(),
  } as AircraftModel;
  const nozzleMat = std(0x1a1410, 0.4, 0.72);
  for (const s of [-1, 1]) {
    const nac = new THREE.Mesh(cylinder(0.5, 0.6, 6.4, 16), panelMat);
    nac.position.set(s * 0.76, -0.36, 4.9);
    visual.add(nac);
    const glow = new THREE.MeshBasicMaterial({ color: 0xff8a3c, toneMapped: false, transparent: true, opacity: 0.35 });
    result.glowMaterials.push(glow);
    makeNozzle(s * 0.74, -0.36, 8.7, 0.5, 7.2, { dark: nozzleMat, glow }, result);
  }
  result.engineL.position.set(-0.74, -0.36, 9.0);
  result.engineR.position.set(0.74, -0.36, 9.0);
  result.wingtipL.position.set(-5.65, 0.1, 3.1);
  result.wingtipR.position.set(5.65, 0.1, 3.1);
  visual.add(result.engineL, result.engineR, result.wingtipL, result.wingtipR);

  // Bubble canopy
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(1, 22, 14), glassMat);
  canopy.scale.set(0.48, 0.54, 1.75);
  canopy.position.set(0, 0.72, -4.45);
  visual.add(canopy);
  const frame = new THREE.Mesh(new THREE.TorusGeometry(0.48, 0.045, 8, 20), darkMat);
  frame.position.set(0, 0.72, -4.45);
  frame.scale.set(1, 1.05, 1);
  visual.add(frame);
  result.cockpit.position.set(0, 0.98, -3.55);
  visual.add(result.cockpit);

  // Tail sting antenna
  const antenna = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.42, 0.5), darkMat);
  antenna.position.set(0, 0.9, 1.4);
  antenna.rotation.x = -0.25;
  visual.add(antenna);

  // Fuselage markings
  const label = makeDecal(enemy ? 'AGGRESSOR' : 'FULCRUM', enemy ? '#e8d9d7' : '#0f2440', 2.4, 0.6);
  label.position.set(0.9, 0.2, 0.6);
  label.rotation.y = Math.PI / 2;
  visual.add(label);
  const label2 = makeDecal(enemy ? 'AGGRESSOR' : 'FULCRUM', enemy ? '#e8d9d7' : '#0f2440', 2.4, 0.6);
  label2.position.set(-0.9, 0.2, 0.6);
  label2.rotation.y = -Math.PI / 2;
  visual.add(label2);

  // Fuel tanks: one centreline, one under each wing
  const tankMat = paint(0x7fb6d8, 0.35, 0.45);
  const tank = (x: number, y: number, z: number, r: number, len: number) => {
    const t = new THREE.Mesh(cylinder(r, r, len, 14), tankMat);
    t.position.set(x, y, z);
    visual.add(t);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(r, r * 1.7, 14), tankMat);
    nose.rotation.x = -Math.PI / 2;
    nose.position.set(x, y, z - len / 2 - r * 0.85);
    visual.add(nose);
    const tail = new THREE.Mesh(new THREE.ConeGeometry(r, r * 1.5, 14), tankMat);
    tail.rotation.x = Math.PI / 2;
    tail.position.set(x, y, z + len / 2 + r * 0.75);
    visual.add(tail);
  };
  tank(0, -0.98, -0.6, 0.34, 4.4);
  for (const s of [-1, 1]) tank(s * 2.75, -0.66, 0.5, 0.32, 4.0);

  // Wingtip rails and air-to-air missiles
  const mslMat = paint(0xd8dde2, 0.5, 0.4);
  for (const s of [-1, 1]) {
    for (let i = 0; i < 2; i++) {
      const px = s * (1.75 + i * 1.0);
      const pz = -0.3 + i * 0.7;
      if (i === 0) {
        const msl = new THREE.Mesh(cylinder(0.085, 0.085, 2.7, 8), mslMat);
        msl.position.set(px, -0.48, pz);
        visual.add(msl);
        const nose = new THREE.Mesh(new THREE.ConeGeometry(0.085, 0.4, 8), mslMat);
        nose.rotation.x = -Math.PI / 2;
        nose.position.set(px, -0.48, pz - 1.55);
        visual.add(nose);
        const pylon = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.26, 1.0), darkMat);
        pylon.position.set(px, -0.28, pz);
        visual.add(pylon);
      }
    }
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.14, 2.0), mslMat);
    rail.position.set(s * 5.72, 0.06, 2.9);
    visual.add(rail);
    const tipMsl = new THREE.Mesh(cylinder(0.08, 0.08, 2.4, 8), mslMat);
    tipMsl.position.set(s * 5.9, -0.16, 2.7);
    visual.add(tipMsl);
    const tipNose = new THREE.Mesh(new THREE.ConeGeometry(0.08, 0.36, 8), mslMat);
    tipNose.rotation.x = -Math.PI / 2;
    tipNose.position.set(s * 5.9, -0.16, 1.32);
    visual.add(tipNose);
  }

  addGear(result, -3.7, 2.3, 1.6, spec.gearClearance, 0.34);
  finalize(result);
  return result;
}

function buildDarkstar(opts: ModelOptions): AircraftModel {
  const spec = AIRCRAFT_SPECS.darkstar;
  const bodyColor = opts.livery ?? spec.color;
  const accent = opts.accent ?? spec.accent;
  const group = new THREE.Group();
  group.userData.bodyColor = bodyColor;
  const visual = new THREE.Group();
  group.add(visual);
  const bodyMat = paint(bodyColor, 0.78, 0.3);
  const panelMat = paint(0x2a3038, 0.82, 0.3);
  const edgeMat = paint(accent, 0.65, 0.3);
  const darkMat = std(0x14171b, 0.8, 0.35);
  const glassMat = new THREE.MeshPhysicalMaterial({ color: 0x071018, metalness: 0.95, roughness: 0.05, transparent: true, opacity: 0.86, envMapIntensity: 2.2, clearcoat: 1 });
  const blackMat = std(0x030405, 0.3, 0.8);

  // Long needle fuselage
  const L = 27.5;
  const body = new THREE.Mesh(latheBody([[0, 0.02], [1.0, 0.1], [2.5, 0.25], [4.5, 0.46], [7.0, 0.72], [10.0, 0.98], [13.0, 1.2], [16.0, 1.34], [19.0, 1.38], [22.0, 1.3], [24.8, 1.08], [27.5, 0.82]], L, 26, 0.64), bodyMat);
  visual.add(body);

  // Huge blended delta wings
  const wingR = new THREE.Mesh(wingGeometry([[0.95, -2.6], [9.1, 6.4], [9.1, 8.5], [1.2, 8.3]], 0.16), bodyMat);
  wingR.position.y = -0.1;
  visual.add(wingR);
  const wingL = new THREE.Mesh(wingGeometry([[-0.95, -2.6], [-1.2, 8.3], [-9.1, 8.5], [-9.1, 6.4]], 0.16), bodyMat);
  wingL.position.y = -0.1;
  visual.add(wingL);
  for (const s of [-1, 1]) {
    const edge = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.07, 6.4), edgeMat);
    edge.position.set(s * 4.7, -0.01, 4.4);
    edge.rotation.y = s * -0.918;
    visual.add(edge);
  }

  // Strakes along the forward fuselage
  const strakeR = new THREE.Mesh(wingGeometry([[0.55, -8.2], [1.95, 0.8], [1.2, 0.9], [0.55, -3.0]], 0.12), panelMat);
  visual.add(strakeR);
  const strakeL = new THREE.Mesh(wingGeometry([[-0.55, -8.2], [-0.55, -3.0], [-1.2, 0.9], [-1.95, 0.8]], 0.12), panelMat);
  visual.add(strakeL);

  // Canted twin fins
  const finShape: [number, number][] = [[8.6, 0], [14.0, 0], [14.2, 2.5], [12.5, 2.9], [10.4, 1.9]];
  for (const s of [-1, 1]) {
    const fin = new THREE.Mesh(finGeometry(finShape, 0.16), bodyMat);
    fin.position.set(s * 1.15, 0.48, 0);
    fin.rotation.z = -s * 0.38;
    visual.add(fin);
    const tip = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.3, 1.8), edgeMat);
    tip.position.set(s * 2.2, 2.98, 13.3);
    tip.rotation.z = -s * 0.38;
    visual.add(tip);
  }

  // Canopy
  const canopy = new THREE.Mesh(new THREE.SphereGeometry(1, 22, 14), glassMat);
  canopy.scale.set(0.46, 0.48, 1.65);
  canopy.position.set(0, 0.52, -8.35);
  visual.add(canopy);
  const frame = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.04, 8, 20), darkMat);
  frame.position.set(0, 0.52, -8.35);
  visual.add(frame);
  const cockpit = new THREE.Object3D();
  cockpit.position.set(0, 1.05, -7.35);
  visual.add(cockpit);

  // Intakes under the wing roots
  for (const s of [-1, 1]) {
    const intake = new THREE.Mesh(new THREE.BoxGeometry(1.0, 0.7, 5.2), panelMat);
    intake.position.set(s * 1.55, -0.52, 1.3);
    visual.add(intake);
    const lip = new THREE.Mesh(new THREE.BoxGeometry(0.86, 0.58, 0.08), blackMat);
    lip.position.set(s * 1.55, -0.5, -1.31);
    visual.add(lip);
    const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.22, 12.5), edgeMat);
    stripe.position.set(s * 1.38, 0.12, 2.0);
    visual.add(stripe);
  }

  const result = {
    id: 'darkstar',
    group,
    visual,
    flames: [] as THREE.Mesh[],
    flameMaterials: [] as THREE.MeshBasicMaterial[],
    glowMaterials: [] as THREE.MeshBasicMaterial[],
    wingtipL: new THREE.Object3D(),
    wingtipR: new THREE.Object3D(),
    engineL: new THREE.Object3D(),
    engineR: new THREE.Object3D(),
    cockpit,
    gear: new THREE.Group(),
  } as AircraftModel;
  result.wingtipL.position.set(-9.15, 0, 7.4);
  result.wingtipR.position.set(9.15, 0, 7.4);
  result.engineL.position.set(-0.85, -0.18, 13.6);
  result.engineR.position.set(0.85, -0.18, 13.6);
  visual.add(result.wingtipL, result.wingtipR, result.engineL, result.engineR);

  const nozzleMat = std(0x14100c, 0.4, 0.72);
  for (const s of [-1, 1]) {
    const glow = new THREE.MeshBasicMaterial({ color: 0x8fc4ff, toneMapped: false, transparent: true, opacity: 0.3 });
    result.glowMaterials.push(glow);
    makeNozzle(s * 0.85, -0.18, 13.85, 0.62, 15, { dark: nozzleMat, glow }, result);
  }

  addGear(result, -8.0, 3.2, 1.9, spec.gearClearance, 0.4);
  finalize(result);
  return result;
}

function finalize(result: AircraftModel): void {
  result.group.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) {
      const mesh = o as THREE.Mesh;
      // Apply per-vertex material attribute modulation (panel wear, crevice shade)
      if (mesh.material instanceof THREE.MeshStandardMaterial && !result.flameMaterials.includes(mesh.material as unknown as THREE.MeshBasicMaterial)) {
        applyVertexModulation(mesh.material, mesh);
        activeShade?.applyToStandard(mesh.material);
      }
      if (mesh.material !== result.flameMaterials[0] && !result.flameMaterials.includes(mesh.material as THREE.MeshBasicMaterial)) {
        mesh.castShadow = true;
        mesh.receiveShadow = true;
      }
    }
  });
  result.flames.forEach((f) => (f.visible = false));
}

export function createAircraftModel(id: AircraftId, opts: ModelOptions = {}): AircraftModel {
  if (id === 'fa18e' || id === 'fa18f') return buildF18(id, opts);
  if (id === 'f14') return buildF14(opts);
  if (id === 'mig29') return buildMig29(opts);
  return buildDarkstar(opts);
}

/** Update afterburner plume visuals from the smoothed afterburner level. */
export function updateModelEffects(model: AircraftModel, ab: number, throttle: number, heat = 0): void {
  const visible = ab > 0.02;
  for (let i = 0; i < model.flames.length; i++) {
    const f = model.flames[i];
    f.visible = visible;
    if (visible) {
      const layer = i % 3;
      const flicker = 0.9 + 0.1 * Math.sin(performance.now() * 0.048 + i * 2.1) + 0.05 * Math.sin(performance.now() * 0.113 + i);
      const len = (0.45 + ab * 1.15) * flicker * (layer === 0 ? 1.0 : layer === 1 ? 0.82 : 0.62);
      f.scale.set(0.8 + ab * 0.28, 0.8 + ab * 0.28, len);
      const m = model.flameMaterials[i];
      m.opacity = (layer === 0 ? 0.34 : layer === 1 ? 0.62 : 0.86) * Math.min(1, ab * 1.25);
      if (layer === 0 && heat > 90) m.color.setHex(0xff7a66);
    }
  }
  for (let i = 0; i < model.glowMaterials.length; i++) {
    model.glowMaterials[i].opacity = 0.28 + ab * 0.65 * (0.9 + 0.1 * Math.sin(performance.now() * 0.03 + i));
    model.glowMaterials[i].color.setHex(heat > 95 ? 0xffdf8a : ab > 0.6 ? 0xffb24a : 0xff7a35);
  }
}
