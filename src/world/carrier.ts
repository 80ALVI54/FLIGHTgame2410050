import * as THREE from 'three';
import { createAircraftModel } from '../aircraft/models';
import { AIRCRAFT_SPECS } from '../aircraft/specs';

export const CARRIER_POS = new THREE.Vector3(13100, 0, 115900);
export const CARRIER_DECK_Y = 22;
export const CATAPULT_LOCAL = { x: -6, z: 50 };
export const HANGAR_START_LOCAL = { x: 0, y: CARRIER_DECK_Y + 1.72, z: 158 };
export const HANGAR_BAY = { xMin: -18.5, xMax: 18.5, zMin: 121, zMax: 176 };

function markingMat(color: number, roughness = 0.7): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color, roughness, metalness: 0.05 });
}

function addDeckLine(group: THREE.Group, x1: number, z1: number, x2: number, z2: number, width: number, mat: THREE.Material, y = CARRIER_DECK_Y + 0.035): void {
  const dx = x2 - x1;
  const dz = z2 - z1;
  const len = Math.hypot(dx, dz);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, len), mat);
  mesh.rotation.order = 'YXZ';
  mesh.rotation.y = Math.atan2(dx, dz);
  mesh.rotation.x = -Math.PI / 2;
  mesh.position.set((x1 + x2) / 2, y, (z1 + z2) / 2);
  mesh.renderOrder = 1;
  group.add(mesh);
}

/**
 * Nimitz-style aircraft carrier: extruded flight deck and hull, island, hangar
 * bay at the stern, catapult track, arresting wires, parked aircraft, deck
 * markings and crew-area props.
 */
export class Carrier {
  readonly group = new THREE.Group();
  readonly position = CARRIER_POS.clone();
  readonly deckY = CARRIER_DECK_Y;
  readonly catapultStart = { x: CATAPULT_LOCAL.x, y: CARRIER_DECK_Y + AIRCRAFT_SPECS.fa18e.gearClearance, z: CATAPULT_LOCAL.z };
  readonly hangarStart = { ...HANGAR_START_LOCAL };
  readonly shuttle: THREE.Mesh;
  readonly jbd: THREE.Mesh;
  readonly wires: THREE.Mesh[] = [];
  readonly radar: THREE.Group;

  constructor() {
    this.group.name = 'aircraft-carrier';
    this.group.position.copy(this.position);

    // ---- Hull and flight deck ---------------------------------------------
    const shape = new THREE.Shape();
    const outline: [number, number][] = [
      [0, -176],
      [9, -158],
      [21, -126],
      [32, -88],
      [37, -30],
      [37, 95],
      [36, 170],
      [-36, 170],
      [-37, 95],
      [-37, -30],
      [-33, -88],
      [-23, -126],
      [-10, -158],
    ];
    shape.moveTo(outline[0][0], outline[0][1]);
    for (let i = 1; i < outline.length; i++) shape.lineTo(outline[i][0], outline[i][1]);
    shape.closePath();
    const extrude = new THREE.ExtrudeGeometry(shape, { depth: 21, bevelEnabled: false, steps: 1, curveSegments: 1 });
    extrude.rotateX(Math.PI / 2);
    // After rotation, extrusion goes downward from y = 0. Put the deck at CARRIER_DECK_Y.
    extrude.translate(0, CARRIER_DECK_Y, 0);
    const deckMat = new THREE.MeshStandardMaterial({ color: 0x3c4147, roughness: 0.86, metalness: 0.12, envMapIntensity: 0.5 });
    const hullMat = new THREE.MeshStandardMaterial({ color: 0x555d66, roughness: 0.72, metalness: 0.3, envMapIntensity: 0.6 });
    const hull = new THREE.Mesh(extrude, [deckMat, hullMat]);
    hull.receiveShadow = true;
    hull.castShadow = true;
    this.group.add(hull);

    // Lower hull skirt for a taller silhouette at the waterline.
    const skirtShape = new THREE.Shape();
    skirtShape.moveTo(-30, -150);
    skirtShape.lineTo(26, -150);
    skirtShape.lineTo(35, 90);
    skirtShape.lineTo(34, 170);
    skirtShape.lineTo(-34, 170);
    skirtShape.lineTo(-35, 90);
    skirtShape.closePath();
    const skirt = new THREE.ExtrudeGeometry(skirtShape, { depth: 8, bevelEnabled: false });
    skirt.rotateX(Math.PI / 2);
    skirt.translate(0, 3, 0);
    this.group.add(new THREE.Mesh(skirt, hullMat));

    // ---- Deck markings -----------------------------------------------------
    const white = markingMat(0xd9dde1, 0.75);
    const yellow = markingMat(0xd8ad3c, 0.75);
    const dark = markingMat(0x1d2126, 0.6);
    const red = markingMat(0xb6322a, 0.75);
    // Catapult track (player uses the port-side bow catapult at x = -6).
    addDeckLine(this.group, -7.2, 66, -7.2, -150, 0.32, dark);
    addDeckLine(this.group, -4.8, 66, -4.8, -150, 0.32, dark);
    addDeckLine(this.group, -6, 66, -6, -150, 0.22, yellow, CARRIER_DECK_Y + 0.04);
    // Second catapult.
    addDeckLine(this.group, -18, 30, -15, -120, 0.28, yellow);
    addDeckLine(this.group, -16.5, 30, -13.5, -120, 0.28, dark);
    // Landing area centreline and edge lines (angled deck, starboard side).
    for (let z = 150; z > -70; z -= 16) {
      addDeckLine(this.group, 13.5, z, 13.5, z - 8.5, 0.55, white, CARRIER_DECK_Y + 0.042);
    }
    addDeckLine(this.group, 5.5, 158, 5.5, -50, 0.28, white);
    addDeckLine(this.group, 21.5, 158, 21.5, -50, 0.28, white);
    addDeckLine(this.group, -28, 158, -28, -40, 0.3, white);
    addDeckLine(this.group, -29.4, 158, -29.4, -40, 0.3, red);
    // Bow foul lines.
    addDeckLine(this.group, -30, -96, 30, -96, 0.35, white);
    addDeckLine(this.group, -28, -128, 20, -128, 0.35, yellow);
    // Elevator outlines, starboard side.
    for (const ez of [-20, 55]) {
      addDeckLine(this.group, 29, ez - 11, 29, ez + 11, 0.3, yellow);
      addDeckLine(this.group, 29, ez - 11, 36, ez - 11, 0.3, yellow);
      addDeckLine(this.group, 29, ez + 11, 36, ez + 11, 0.3, yellow);
    }
    // Large deck number.
    addDeckLine(this.group, 23, 144, 23, 143.9, 9, markingMat(0xe5e8eb, 0.8), CARRIER_DECK_Y + 0.045);

    // ---- Catapult shuttle and jet blast deflector -------------------------
    this.shuttle = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.28, 2.2), markingMat(0x22262b, 0.55));
    this.shuttle.position.set(CATAPULT_LOCAL.x, CARRIER_DECK_Y + 0.16, CATAPULT_LOCAL.z - 0.5);
    this.group.add(this.shuttle);
    this.jbd = new THREE.Mesh(new THREE.BoxGeometry(13, 5.4, 0.5), new THREE.MeshStandardMaterial({ color: 0x4a4f55, roughness: 0.7, metalness: 0.45, side: THREE.DoubleSide }));
    this.jbd.position.set(CATAPULT_LOCAL.x, CARRIER_DECK_Y + 2.0, CATAPULT_LOCAL.z + 11.5);
    this.jbd.rotation.x = -0.85;
    this.jbd.castShadow = true;
    this.group.add(this.jbd);

    // ---- Arresting wires ---------------------------------------------------
    const wireMat = new THREE.MeshStandardMaterial({ color: 0x16191d, roughness: 0.5, metalness: 0.7 });
    for (const wz of [92, 106, 120]) {
      const wire = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 50, 6), wireMat);
      wire.rotation.z = Math.PI / 2;
      wire.position.set(10, CARRIER_DECK_Y + 0.2, wz);
      this.group.add(wire);
      this.wires.push(wire);
      for (const sx of [-15, 35]) {
        const post = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.4, 0.9), markingMat(0x2a2e33));
        post.position.set(sx, CARRIER_DECK_Y + 0.2, wz);
        this.group.add(post);
      }
    }
    // White dashed wire markers on the deck edge.
    for (const wz of [92, 106, 120]) addDeckLine(this.group, 5.5, wz, 21.5, wz, 0.16, yellow, CARRIER_DECK_Y + 0.05);

    // ---- Island superstructure --------------------------------------------
    const islandMat = new THREE.MeshStandardMaterial({ color: 0x737b84, roughness: 0.65, metalness: 0.32, envMapIntensity: 0.65 });
    const glassMat = new THREE.MeshStandardMaterial({ color: 0x0e1a25, roughness: 0.12, metalness: 0.85, envMapIntensity: 1.6 });
    const island = new THREE.Group();
    island.position.set(26, CARRIER_DECK_Y, 8);
    const base = new THREE.Mesh(new THREE.BoxGeometry(13, 8.5, 44), islandMat);
    base.position.set(0, 4.25, 0);
    base.castShadow = true;
    island.add(base);
    const bridge = new THREE.Mesh(new THREE.BoxGeometry(11.5, 6.2, 25), islandMat);
    bridge.position.set(0.5, 11.6, 4);
    bridge.castShadow = true;
    island.add(bridge);
    const bridgeWindows = new THREE.Mesh(new THREE.BoxGeometry(11.75, 1.45, 25.2), glassMat);
    bridgeWindows.position.set(0.5, 12.6, 4);
    island.add(bridgeWindows);
    const upper = new THREE.Mesh(new THREE.BoxGeometry(8.6, 4.6, 13), islandMat);
    upper.position.set(0.5, 17.0, 3.5);
    island.add(upper);
    const upperWindows = new THREE.Mesh(new THREE.BoxGeometry(8.85, 1.0, 13.2), glassMat);
    upperWindows.position.set(0.5, 17.3, 3.5);
    island.add(upperWindows);
    // Funnel.
    const funnel = new THREE.Mesh(new THREE.BoxGeometry(5.5, 8.5, 10), new THREE.MeshStandardMaterial({ color: 0x626a72, roughness: 0.7, metalness: 0.35 }));
    funnel.position.set(0.2, 17.5, -12);
    island.add(funnel);
    const funnelCap = new THREE.Mesh(new THREE.BoxGeometry(5.9, 1.0, 10.4), markingMat(0x191c20, 0.7));
    funnelCap.position.set(0.2, 22.0, -12);
    island.add(funnelCap);
    // Mast and rotating radar.
    const mastMat = new THREE.MeshStandardMaterial({ color: 0x8a929a, roughness: 0.5, metalness: 0.55 });
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.28, 0.48, 20, 8), mastMat);
    mast.position.set(0.5, 27.5, 6);
    island.add(mast);
    const yard = new THREE.Mesh(new THREE.BoxGeometry(9, 0.3, 0.3), mastMat);
    yard.position.set(0.5, 35, 6);
    island.add(yard);
    this.radar = new THREE.Group();
    this.radar.position.set(0.5, 32.5, 6);
    const dish = new THREE.Mesh(new THREE.BoxGeometry(6.8, 1.5, 0.35), mastMat);
    dish.position.y = 0.9;
    this.radar.add(dish);
    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.16, 2.0, 6), mastMat);
    post.position.y = -0.1;
    this.radar.add(post);
    island.add(this.radar);
    // Island number and deck-edge lights.
    const numMat = new THREE.MeshBasicMaterial({ color: 0xf2f4f6, toneMapped: true });
    for (let i = 0; i < 2; i++) {
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(2.4, 4.0), numMat);
      plate.position.set(0.5 + (i === 0 ? 5.86 : -5.86), 12.0, 7 - i * 2);
      plate.rotation.y = i === 0 ? -Math.PI / 2 : Math.PI / 2;
      plate.visible = false;
      island.add(plate);
    }
    this.group.add(island);

    // Deck-edge navigation lights.
    const lightGeo = new THREE.SphereGeometry(0.22, 6, 4);
    const redL = new THREE.MeshBasicMaterial({ color: 0xff3b2f, toneMapped: false });
    const greenL = new THREE.MeshBasicMaterial({ color: 0x4dff78, toneMapped: false });
    for (let z = -100; z <= 150; z += 25) {
      const r = new THREE.Mesh(lightGeo, redL);
      r.position.set(-36.5, CARRIER_DECK_Y + 0.35, z);
      this.group.add(r);
      const g = new THREE.Mesh(lightGeo, greenL);
      g.position.set(36.5, CARRIER_DECK_Y + 0.35, z);
      this.group.add(g);
    }

    // ---- Hangar bay (stern, open toward the bow) --------------------------
    const hangarFloorMat = new THREE.MeshStandardMaterial({ color: 0x2d3238, roughness: 0.82, metalness: 0.25, envMapIntensity: 0.5 });
    const hangarWallMat = new THREE.MeshStandardMaterial({ color: 0x7d858d, roughness: 0.72, metalness: 0.25, envMapIntensity: 0.5 });
    const hangarDark = new THREE.MeshStandardMaterial({ color: 0x1d2126, roughness: 0.85, metalness: 0.2 });
    const hangar = new THREE.Group();
    const bx0 = HANGAR_BAY.xMin;
    const bx1 = HANGAR_BAY.xMax;
    const bz0 = HANGAR_BAY.zMin;
    const bz1 = HANGAR_BAY.zMax;
    const roofY = CARRIER_DECK_Y + 9.5;
    const wrap = new THREE.Mesh(new THREE.BoxGeometry(bx1 - bx0, 0.4, bz1 - bz0), hangarDark);
    wrap.position.set(0, roofY + 0.2, (bz0 + bz1) / 2);
    hangar.add(wrap);
    // Back wall and side walls.
    for (const sx of [bx0 - 0.3, bx1 + 0.3]) {
      const wall = new THREE.Mesh(new THREE.BoxGeometry(0.6, 9.6, bz1 - bz0), hangarWallMat);
      wall.position.set(sx, CARRIER_DECK_Y + 4.8, (bz0 + bz1) / 2);
      hangar.add(wall);
    }
    const back = new THREE.Mesh(new THREE.BoxGeometry(bx1 - bx0, 9.6, 0.6), hangarWallMat);
    back.position.set(0, CARRIER_DECK_Y + 4.8, bz1 + 0.3);
    hangar.add(back);
    // Portal frame at the bow end of the hangar.
    const frameMat = new THREE.MeshStandardMaterial({ color: 0x9a6a24, roughness: 0.65, metalness: 0.35 });
    for (const sx of [bx0 + 0.4, bx1 - 0.4]) {
      const col = new THREE.Mesh(new THREE.BoxGeometry(0.8, 9.6, 0.9), frameMat);
      col.position.set(sx, CARRIER_DECK_Y + 4.8, bz0);
      hangar.add(col);
    }
    const lintel = new THREE.Mesh(new THREE.BoxGeometry(bx1 - bx0, 1.1, 0.9), frameMat);
    lintel.position.set(0, CARRIER_DECK_Y + 9.1, bz0);
    hangar.add(lintel);
    // Roof beams.
    for (let z = bz0 + 5; z < bz1; z += 9) {
      const beam = new THREE.Mesh(new THREE.BoxGeometry(bx1 - bx0, 0.45, 0.5), hangarDark);
      beam.position.set(0, roofY - 0.35, z);
      hangar.add(beam);
    }
    // Ceiling light strips.
    const lightStripMat = new THREE.MeshBasicMaterial({ color: 0xfff1d6, toneMapped: true });
    for (let z = bz0 + 8; z < bz1; z += 15) {
      const strip = new THREE.Mesh(new THREE.BoxGeometry(9, 0.16, 0.5), lightStripMat);
      strip.position.set(0, roofY - 0.7, z);
      hangar.add(strip);
      const pl = new THREE.PointLight(0xffe8c8, 380, 46, 2);
      pl.position.set(0, roofY - 2.2, z);
      hangar.add(pl);
    }
    // Hangar floor marking stripe toward the exit.
    addDeckLine(hangar, -1.2, bz1 - 6, -1.2, bz0 + 3, 0.22, markingMat(0xd8ad3c, 0.8), CARRIER_DECK_Y + 0.06);
    addDeckLine(hangar, 1.2, bz1 - 6, 1.2, bz0 + 3, 0.22, markingMat(0xd8ad3c, 0.8), CARRIER_DECK_Y + 0.06);
    // Wall stripe.
    for (const sx of [bx0 + 0.02, bx1 - 0.02]) {
      const stripe = new THREE.Mesh(new THREE.PlaneGeometry(bz1 - bz0 - 3, 0.7), markingMat(0xc77a24, 0.8));
      stripe.position.set(sx, CARRIER_DECK_Y + 2.4, (bz0 + bz1) / 2);
      stripe.rotation.y = sx > 0 ? -Math.PI / 2 : Math.PI / 2;
      hangar.add(stripe);
    }
    // Crates, tool chests and a tow tractor silhouette.
    const crateMat = new THREE.MeshStandardMaterial({ color: 0x4a4f3c, roughness: 0.85, metalness: 0.15 });
    const crateMat2 = new THREE.MeshStandardMaterial({ color: 0x5c4030, roughness: 0.85, metalness: 0.1 });
    const cratePos: [number, number, number, number, number, number, THREE.MeshStandardMaterial][] = [
      [13, 0, 165, 4.2, 2.2, 3.0, crateMat],
      [13, 2.2, 165.5, 2.6, 1.8, 2.2, crateMat2],
      [-14.5, 0, 127, 3.6, 2.4, 3.2, crateMat2],
      [14.2, 0, 136, 2.2, 1.5, 4.4, crateMat],
      [-14.8, 0, 160, 2.8, 1.6, 2.6, crateMat],
      [8.5, 0, 124.5, 3.0, 1.2, 1.8, crateMat2],
    ];
    for (const [cx, cy, cz, w, h, d, mat] of cratePos) {
      const crate = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      crate.position.set(cx, CARRIER_DECK_Y + cy + h / 2, cz);
      crate.castShadow = true;
      crate.receiveShadow = true;
      hangar.add(crate);
    }
    this.group.add(hangar);

    // ---- Parked aircraft ---------------------------------------------------
    const parkSpec = AIRCRAFT_SPECS.fa18e.gearClearance;
    const parked: { x: number; z: number; rot: number; id: 'fa18e' | 'fa18f'; livery: number; accent: number }[] = [
      { x: 28.5, z: 132, rot: -0.2, id: 'fa18f', livery: 0x8b959f, accent: 0xe0b23a },
      { x: 29, z: 32, rot: 0.12, id: 'fa18e', livery: 0x89939d, accent: 0xd7dde2 },
      { x: 29.2, z: -46, rot: 0.22, id: 'fa18e', livery: 0x7f8b96, accent: 0xff6a1a },
      { x: -13.2, z: 150, rot: 0.05, id: 'fa18e', livery: 0x8c96a0, accent: 0xff6a1a },
      { x: -21.5, z: 92, rot: -0.35, id: 'fa18f', livery: 0x8f99a2, accent: 0x62d8ff },
    ];
    for (const p of parked) {
      const model = createAircraftModel(p.id, { livery: p.livery, accent: p.accent });
      model.gear.visible = true;
      model.group.position.set(p.x, CARRIER_DECK_Y + parkSpec + 0.03, p.z);
      model.group.rotation.y = p.rot;
      model.group.scale.setScalar(1.0);
      model.flames.forEach((f) => (f.visible = false));
      this.group.add(model.group);
    }

    // ---- Foam ring at the waterline ---------------------------------------
    const foamTex = this.makeFoamTexture();
    const foamMat = new THREE.MeshBasicMaterial({ map: foamTex, transparent: true, opacity: 0.68, depthWrite: false });
    const foam = new THREE.Mesh(new THREE.PlaneGeometry(420, 540), foamMat);
    foam.rotation.x = -Math.PI / 2;
    foam.position.set(0, 0.18, 4);
    foam.renderOrder = 2;
    this.group.add(foam);
  }

  private makeFoamTexture(): THREE.CanvasTexture {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 256, 256);
    // Ship-shaped foam halo in white with soft edges.
    ctx.filter = 'blur(9px)';
    ctx.fillStyle = 'rgba(225,240,248,0.75)';
    ctx.beginPath();
    ctx.ellipse(128, 128, 72, 112, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.filter = 'blur(3px)';
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.ellipse(128, 128, 76, 116, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.filter = 'none';
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  }

  update(dt: number, elapsed: number): void {
    this.radar.rotation.y += dt * 1.3;
    void elapsed;
  }

  /** Convert a world XZ position to carrier-local coordinates. */
  toLocal(worldX: number, worldZ: number): { x: number; z: number } {
    return { x: worldX - this.position.x, z: worldZ - this.position.z };
  }

  localToWorld(lx: number, ly: number, lz: number, out = new THREE.Vector3()): THREE.Vector3 {
    return out.set(this.position.x + lx, ly, this.position.z + lz);
  }

  /** True when a world XZ point lies over the flight deck landing area. */
  isOverDeck(worldX: number, worldZ: number): boolean {
    const l = this.toLocal(worldX, worldZ);
    return l.x > -33 && l.x < 35 && l.z > -150 && l.z < 170;
  }

  /** Deck zone used for trap/landing detection. */
  isInLandingZone(worldX: number, worldZ: number): boolean {
    const l = this.toLocal(worldX, worldZ);
    return l.x > -24 && l.x < 35 && l.z > -110 && l.z < 160;
  }
}
