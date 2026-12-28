import * as THREE from 'three';
import { createAircraftModel, type AircraftModel } from '../aircraft/models';
import type { FlightSnapshot } from '../aircraft/physics';
import { DEG, clamp, damp, RNG } from '../core/math';
import { RibbonTrail } from '../effects/effects';
import { CANYON, CITY, STRIKE, corridorCenterX, corridorFloor, corridorHalfWidth, terrainHeight, type CorridorDef } from '../world/terrain';
import { DIFFICULTY_MULT, FREE_FLIGHT_MISSION, type FreeLocation, type MissionDef } from './missions';
import type { AIJet } from './ai-types';
import type { CharacterId, MissionHost, Objective, ObjectiveStatus } from './types';

interface Gate {
  index: number;
  pos: THREE.Vector3;
  radius: number;
  kind: 'gate' | 'gap' | 'target' | 'exit';
  label: string;
  passable: boolean;
  passed: boolean;
  group: THREE.Group;
  ring: THREE.Mesh;
  mats: THREE.MeshBasicMaterial[];
  beacon?: THREE.Mesh;
  corridor?: CorridorDef;
}

interface Missile {
  mesh: THREE.Group;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  speed: number;
  maxSpeed: number;
  accel: number;
  targetAI: AIJet | null;
  targetPlayer: boolean;
  owner: 'player' | 'enemy' | 'wingman';
  age: number;
  life: number;
  turnRate: number;
  trail: RibbonTrail;
  flareChecked: boolean;
  decoyed: boolean;
  speedToTarget: number;
}

interface Bomb {
  mesh: THREE.Group;
  pos: THREE.Vector3;
  quat: THREE.Quaternion;
  speed: number;
  target: THREE.Vector3;
  age: number;
  trail: RibbonTrail;
}

interface Checkpoint {
  snap: FlightSnapshot;
  gateIndex: number;
  gatePassed: boolean[];
  objectives: { id: string; status: ObjectiveStatus; progress?: string }[];
  score: number;
  targetDestroyed: boolean;
}

interface RadioItem {
  who: CharacterId;
  text: string;
  delay: number;
}

const Z_AXIS = new THREE.Vector3(0, 0, 1);
const WORLD_UP = new THREE.Vector3(0, 1, 0);

/**
 * Missions, objectives, wingmen, enemy pilots, weapons, gates, the Tight Gap
 * clearance meter and radio traffic. One runner exists for each flight.
 */
export class MissionRunner {
  readonly group = new THREE.Group();
  readonly def: MissionDef;
  readonly objectives: Objective[] = [];
  readonly gates: Gate[] = [];
  readonly wingmen: AIJet[] = [];
  readonly enemies: AIJet[] = [];
  readonly gapState = { active: false, left: 0, right: 0, center: 0, wingHalf: 0, hint: '' };
  lockState: { kind: 'none' | 'air' | 'ground'; name: string; lockTargetName: string; progress: number; locked: boolean; range: number } = { kind: 'none', name: '', lockTargetName: '', progress: 0, locked: false, range: 0 };
  navTarget: { pos: THREE.Vector3; label: string; kind: string } | null = null;
  missileWarning = false;
  checkpointAvailable = false;
  score = 0;
  stage: 'walk' | 'startup' | 'catapult' | 'flight' | 'complete' = 'flight';
  missionTime = 0;
  activeGateIndex = 0;
  gapGate: Gate | null = null;
  exitGate: Gate | null = null;
  targetGate: Gate | null = null;
  targetPoint: THREE.Vector3 | null = null;
  targetDestroyed = false;
  enemiesSpawned = false;
  allEnemiesDownHandled = false;
  landedOnCarrier = false;
  bolterCount = 0;
  readonly totalEnemiesInitial: number;
  readonly diffMult: number;

  private host: MissionHost;
  private rng = new RNG(0x7a11);
  private freeLocation?: FreeLocation;
  private missiles: Missile[] = [];
  private bombs: Bomb[] = [];
  private radioQueue: RadioItem[] = [];
  private radioCooldown = 0;
  private chatterTimer = 11;
  private stallTimer = 0;
  private lowAltCooldown = 0;
  private prevMissileWarning = false;
  private damageLineDone = false;
  private completed = false;
  private targetGateIndex = -1;
  private exitGateIndex = -1;
  private canyonGateCount = 0;
  private formHold = 0;
  private highGHold = 0;
  private machHold = 0;
  private lockTime = 1.1;
  private lockTargetAI: AIJet | null = null;
  private fireCooldown = 0;
  private flareCooldown = 0;
  private warningBeepTimer = 0;
  private preferredEnemy: AIJet | null = null;
  private preferredTimer = 0;
  private dogfightStart = new THREE.Vector3();
  private dogfightAlt = 0;
  private dogfightMode = false;

  // Temporaries
  private v1 = new THREE.Vector3();
  private v2 = new THREE.Vector3();
  private v3 = new THREE.Vector3();
  private v4 = new THREE.Vector3();
  private q1 = new THREE.Quaternion();
  private q2 = new THREE.Quaternion();
  private m1 = new THREE.Matrix4();
  private slotWorld = new THREE.Vector3();
  private aim = new THREE.Vector3();

  constructor(def: MissionDef, host: MissionHost, opts: { freeLocation?: FreeLocation } = {}) {
    this.def = def;
    this.host = host;
    this.freeLocation = opts.freeLocation;
    this.diffMult = DIFFICULTY_MULT[host.difficulty] ?? 1;
    this.group.name = `mission-${def.id}`;
    host.scene.add(this.group);
    if (def.kind === 'free') {
      this.initFree();
      this.totalEnemiesInitial = 0;
      return;
    }
    this.initMission();
    this.totalEnemiesInitial = this.enemies.length;
  }

  get towerRollRequested(): boolean {
    if (this.def.id !== 'free' || this.freeLocation?.id !== 'towers') return false;
    const p = this.host.player;
    const gapZ = CITY.z - CITY.tile * 0.5;
    const distance = p.position.z - gapZ;
    return (
      p.velocity.z < -40 &&
      distance > -180 &&
      distance < 480 &&
      Math.abs(p.position.x - CITY.x) < 15 &&
      p.position.y > CITY.baseY + 25 &&
      p.position.y < CITY.baseY + 245
    );
  }

  // ==========================================================================
  // INITIALISATION
  // ==========================================================================

  private setupObjectives(statuses?: ObjectiveStatus[]): void {
    this.objectives.length = 0;
    this.def.objectives.forEach((text, i) => {
      this.objectives.push({ id: this.objectiveIdForIndex(i), text, status: statuses ? statuses[i] ?? 'active' : 'active' });
    });
  }

  private objectiveIdForIndex(i: number): string {
    switch (this.def.id) {
      case 'carrier':
        return ['walk', 'engines', 'catapult', 'ocean', 'land'][i];
      case 'training':
        return ['form', 'gates', 'highg'][i];
      case 't_formation':
        return ['form', 'gates'][i];
      case 'canyon':
        return ['entry', 'gates', 'gap', 'basin'][i];
      case 'darkstar':
        return ['mach1', 'mach3', 'mach5', 'mach6'][i];
      case 'strike':
        return ['corridor', 'target', 'survive', 'egress'][i];
      case 'dogfight':
        return ['kills', 'rtb'][i];
      case 't_gap':
        return ['approach', 'gap', 'recover'][i];
      case 't_landing':
        return ['gear', 'hook', 'trap'][i];
      default:
        return `obj${i}`;
    }
  }

  private initMission(): void {
    switch (this.def.id) {
      case 'carrier':
        this.initCarrier();
        break;
      case 'training':
        this.initTrainingDay();
        break;
      case 't_formation':
        this.initFormationTraining();
        break;
      case 'canyon':
        this.initCanyon();
        break;
      case 't_gap':
        this.initGapTraining();
        break;
      case 'darkstar':
        this.initDarkstar();
        break;
      case 'strike':
        this.initStrike();
        break;
      case 'dogfight':
        this.initDogfight();
        break;
      case 't_landing':
        this.initLandingTraining();
        break;
      default:
        break;
    }
  }

  private initFree(): void {
    const loc = this.freeLocation ?? { id: 'ocean', x: -29000, z: 14000, altAGL: 600, heading: 0, airspeed: 160 } as FreeLocation;
    this.stage = 'flight';
    let x = loc.x;
    const z = loc.z;
    let y = terrainHeight(x, z) + loc.altAGL;
    if (loc.id === 'canyon') {
      x = corridorCenterX(CANYON, z);
      y = corridorFloor(CANYON, z) + loc.altAGL;
    }
    this.host.player.reset(new THREE.Vector3(x, y, z), loc.heading, loc.airspeed, {});
    this.objectives.length = 0;
    this.checkpointAvailable = false;
  }

  private initCarrier(): void {
    this.setupObjectives(['active', 'pending', 'pending', 'pending', 'pending']);
    const p = this.host.player;
    const c = this.host.carrier;
    const spec = p.spec;
    const start = c.localToWorld(c.catapultStart.x, c.catapultStart.y, c.catapultStart.z);
    p.reset(start, 0, 0, { gearDown: true });
    p.onDeck = true;
    p.deckY = c.deckY + spec.gearClearance + 0.03;
    p.position.y = p.deckY;
    p.velocity.set(0, 0, 0);
    p.engineOn = false;
    p.engineRPM = 0;
    p.throttle = 0;
    p.afterburnerLevel = 0;
    p.gearDown = true;
    p.hookDown = false;
    this.stage = 'walk';
    this.checkpointAvailable = false;
    this.scheduleRadio('Warlock', 'Maverick, Warlock. The deck is yours. Walk the hangar and find your Rhino on Cat One.', 1.0);
    this.scheduleRadio('Tower', 'Hangar crew, we have a pilot inbound. Clear the yellow line.', 6.0);
  }

  private setupCarrierGates(): void {
    this.gates.length = 0;
    this.gapGate = null;
    const c = this.host.carrier;
    const wps: [number, number, number, number][] = [
      [-200, 470, -3500, 150],
      [300, 640, -7000, 150],
      [100, 540, -10500, 150],
      [-400, 430, -13200, 150],
      [-100, 360, -15800, 150],
    ];
    wps.forEach(([lx, y, lz, r], i) => {
      this.addGate(new THREE.Vector3(c.position.x + lx, y, c.position.z + lz), r, 'gate', `WPT ${i + 1}`, true);
    });
    this.activeGateIndex = 0;
    this.refreshGateVisuals();
  }

  private initTrainingDay(): void {
    this.setupObjectives();
    const p = this.host.player;
    const sx = -7000;
    const sz = -2600;
    const baseAlt = terrainHeight(sx, sz) + 1500;
    p.reset(new THREE.Vector3(sx, baseAlt, sz), 0, 175, {});
    const defs: [number, number, number][] = [
      [-7000, -5000, -80],
      [-6200, -7700, -160],
      [-8500, -9900, -40],
      [-9500, -7400, -140],
      [-7200, -4800, -260],
    ];
    defs.forEach(([x, z, off], i) => {
      const y = Math.max(baseAlt + off, terrainHeight(x, z) + 430);
      this.addGate(new THREE.Vector3(x, y, z), 95, 'gate', `TRAIN ${i + 1}`, true);
    });
    this.spawnWingman('Maverick', 'Maverick', 72, 10, -8, 0xff6a1a, 0, 0);
    this.spawnWingman('Phoenix', 'Phoenix', -64, 7, 12, 0x62d8ff, 0, 0);
    this.spawnWingman('Rooster', 'Rooster', 38, 5, 58, 0xe0b23a, 0, 0);
    this.spawnWingman('Hangman', 'Hangman', -102, 15, 62, 0x8be27a, 0, 0);
    this.spawnWingman('Payback', 'Payback', 118, 12, -45, 0xb58cff, 0, 0);
    this.activeGateIndex = 0;
    this.refreshGateVisuals();
    this.saveCheckpoint();
    this.scheduleRadio('Maverick', 'Training flight, form up on me. Get close, hold it for four seconds, then we run the gates.', 1.0);
    this.scheduleRadio('Hangman', 'Four seconds? I will be there in two. Try to keep up, Rooster.', 6.5);
    this.scheduleRadio('Rooster', 'I am right here, Hangman. Fly your own jet.', 11.0);
  }

  private initFormationTraining(): void {
    this.setupObjectives();
    const p = this.host.player;
    const sx = -7000;
    const sz = -2600;
    const baseAlt = terrainHeight(sx, sz) + 1500;
    p.reset(new THREE.Vector3(sx, baseAlt, sz), 0, 170, {});
    const defs: [number, number, number][] = [
      [-6600, -5000, -80],
      [-5700, -7400, -150],
      [-7600, -9400, -50],
      [-8100, -6000, -280],
    ];
    defs.forEach(([x, z, off], i) => {
      const y = Math.max(baseAlt + off, terrainHeight(x, z) + 430);
      this.addGate(new THREE.Vector3(x, y, z), 105, 'gate', `FORM ${i + 1}`, true);
    });
    this.spawnWingman('Maverick', 'Maverick', 68, 9, 0, 0xff6a1a, 0, 0);
    this.activeGateIndex = 0;
    this.refreshGateVisuals();
    this.saveCheckpoint();
    this.scheduleRadio('Maverick', 'Form on my wing. When you are steady, I will lead us through four gates. Small corrections.', 1.0);
  }

  private initCanyon(): void {
    this.setupObjectives();
    const p = this.host.player;
    const z0 = 4550;
    p.reset(new THREE.Vector3(corridorCenterX(CANYON, z0), corridorFloor(CANYON, z0) + 118, z0), 0, 165, {});
    const zs = [2600, 200, -2300, -4700, CANYON.gapZ, -9300, -12300, CANYON.basinZ];
    zs.forEach((z, i) => {
      const x = corridorCenterX(CANYON, z);
      const isGap = z === CANYON.gapZ;
      const isLast = i === zs.length - 1;
      const y = corridorFloor(CANYON, z) + (isGap ? 95 : 96);
      const g = this.addGate(new THREE.Vector3(x, y, z), isGap ? 30 : isLast ? 86 : 78, isGap ? 'gap' : 'gate', isLast ? 'BASIN' : isGap ? 'THE GAP' : `CANYON ${i + 1}`, true, isGap ? CANYON : undefined, CANYON);
      if (isGap) this.gapGate = g;
    });
    this.activeGateIndex = 0;
    this.refreshGateVisuals();
    this.saveCheckpoint();
    this.scheduleRadio('Rooster', 'You are cleared into the canyon, Maverick. Gates are on the floor. Keep it low and smooth.', 1.0);
    this.scheduleRadio('Maverick', 'I see them. Stay off the radio unless something is on fire.', 6.5);
  }

  private initGapTraining(): void {
    this.setupObjectives();
    const p = this.host.player;
    const z0 = 1100;
    p.reset(new THREE.Vector3(corridorCenterX(CANYON, z0), corridorFloor(CANYON, z0) + 116, z0), 0, 165, {});
    const defs: [number, number, number, boolean][] = [
      [-1500, 76, 95, false],
      [-4300, 58, 95, false],
      [CANYON.gapZ, 30, 95, true],
      [-9000, 76, 96, false],
    ];
    defs.forEach(([z, radius, dy, gap], i) => {
      const g = this.addGate(new THREE.Vector3(corridorCenterX(CANYON, z), corridorFloor(CANYON, z) + dy, z), radius, gap ? 'gap' : 'gate', gap ? 'THE GAP' : i === 3 ? 'EXIT' : `GATE ${i + 1}`, true, gap ? CANYON : undefined, CANYON);
      if (gap) {
        this.gapGate = g;
      }
      if (i === 3) {
        g.kind = 'exit';
        this.exitGate = g;
        this.exitGateIndex = g.index;
      }
    });
    this.activeGateIndex = 0;
    this.refreshGateVisuals();
    this.saveCheckpoint();
    this.scheduleRadio('Maverick', 'Two gates, then the gap. Center the jet and keep both clearance numbers green.', 1.0);
  }

  private initLandingTraining(): void {
    this.setupObjectives();
    const p = this.host.player;
    const c = this.host.carrier;
    const start = c.localToWorld(13.5, 345, 4300);
    p.reset(start, 0, 86, { gearDown: false, hookDown: false });
    p.throttle = 0.55;
    this.stage = 'flight';
    this.saveCheckpoint();
    this.scheduleRadio('Tower', 'Rhino, Tower. Cleared Case One approach. Check gear down, hook down. Call the ball.', 1.0);
    this.scheduleRadio('Maverick', 'Keep eighty to ninety metres per second on the ball. Do not chase the deck.', 7.0);
  }

  private initDarkstar(): void {
    this.setupObjectives();
    const p = this.host.player;
    const x = 25000;
    const z = -3500;
    const y = terrainHeight(x, z) + 3000;
    p.reset(new THREE.Vector3(x, y, z), 90, 190, {});
    p.throttle = 1;
    this.lockTime = 1.1;
    this.saveCheckpoint();
    this.scheduleRadio('Rooster', 'Darkstar is clean off the tanker. Telemetry is live. Light the burner and let her run.', 1.2);
    this.scheduleRadio('Cyclone', 'You are cleared supersonic. Bring back data, Maverick, not a hole in the desert.', 8.0);
    this.scheduleRadio('Maverick', 'Copy. Pushing through Mach one now.', 14.0);
  }

  private initStrike(): void {
    this.setupObjectives();
    const p = this.host.player;
    const z0 = 18600;
    // The strike corridor runs south (+Z); the return leg turns north again.
    p.reset(new THREE.Vector3(corridorCenterX(STRIKE, z0), corridorFloor(STRIKE, z0) + 140, z0), 180, 168, {});
    const zs = [21200, 24000, STRIKE.gapZ, 29600, STRIKE.basinZ];
    zs.forEach((z, i) => {
      const x = corridorCenterX(STRIKE, z);
      const isGap = z === STRIKE.gapZ;
      const isTarget = i === zs.length - 1;
      if (isTarget) {
        const floor = corridorFloor(STRIKE, z);
        this.targetPoint = new THREE.Vector3(x, floor + 10, z);
        const g = this.addGate(new THREE.Vector3(x, floor + 48, z), 72, 'target', 'TGT ANVIL', false, undefined, STRIKE);
        this.targetGate = g;
        this.targetGateIndex = g.index;
      } else {
        const y = corridorFloor(STRIKE, z) + 95;
        const g = this.addGate(new THREE.Vector3(x, y, z), isGap ? 30 : 78, isGap ? 'gap' : 'gate', isGap ? 'THE GAP' : `INGRESS ${i + 1}`, true, isGap ? STRIKE : undefined, STRIKE);
        if (isGap) this.gapGate = g;
      }
    });
    // Hidden egress gate just north of the gap, activated after the strike.
    const ez = 28050;
    const eg = this.addGate(new THREE.Vector3(corridorCenterX(STRIKE, ez), corridorFloor(STRIKE, ez) + 160, ez), 86, 'exit', 'EGRESS', true, undefined, STRIKE);
    this.exitGate = eg;
    this.exitGateIndex = eg.index;
    eg.group.visible = false;
    this.spawnWingman('Rooster', 'Rooster', -36, 7, 20, 0xe0b23a, this.difficulty() === 'ace' ? 11 : this.difficulty() === 'recruit' ? 7 : 9, 14);
    this.spawnWingman('Hangman', 'Hangman', 36, 7, 20, 0x8be27a, this.difficulty() === 'ace' ? 16 : this.difficulty() === 'recruit' ? 10 : 13, 16);
    this.activeGateIndex = 0;
    this.refreshGateVisuals();
    this.saveCheckpoint();
    this.scheduleRadio('Rooster', 'Two ship with you, Maverick. Corridor is ahead. We keep the bandits off your tail.', 1.0);
    this.scheduleRadio('Hangman', 'Target basin is at the far end. Try not to miss. I would hate to have to do it myself.', 7.0);
  }

  private initDogfight(): void {
    this.setupObjectives();
    const p = this.host.player;
    const sx = 18000;
    const sz = 24000;
    const baseAlt = terrainHeight(sx, sz) + 2200;
    this.dogfightStart.set(sx, baseAlt, sz);
    this.dogfightAlt = baseAlt;
    this.dogfightMode = true;
    p.reset(new THREE.Vector3(sx, baseAlt, sz), 0, 195, {});
    const exitPos = new THREE.Vector3(sx, terrainHeight(sx, sz) + 1750, sz);
    const g = this.addGate(exitPos, 150, 'exit', 'RTB', true);
    this.exitGate = g;
    this.exitGateIndex = g.index;
    g.group.visible = false;
    this.spawnWingman('Phoenix', 'Phoenix', -44, 5, 38, 0x62d8ff, this.difficulty() === 'ace' ? 17 : this.difficulty() === 'recruit' ? 9 : 12, this.difficulty() === 'ace' ? 20 : this.difficulty() === 'recruit' ? 12 : 15);
    this.spawnDogfightWave();
    this.activeGateIndex = 0;
    this.refreshGateVisuals();
    this.saveCheckpoint();
    this.scheduleRadio('Phoenix', 'Three aggressors, twelve miles north. Phoenix is with you. Pick a target and get your lock tone.', 1.0);
    this.scheduleRadio('Bob', 'They are flying loose line abreast. Turn into them one at a time and we can roll them up.', 7.0);
  }

  // ==========================================================================
  // GATES AND WORLD OBJECTS
  // ==========================================================================

  private addGate(pos: THREE.Vector3, radius: number, kind: Gate['kind'], label: string, passable: boolean, gapCorridor?: CorridorDef, corridor?: CorridorDef): Gate {
    const color = kind === 'gap' ? 0xffb14a : kind === 'target' ? 0xff533e : kind === 'exit' ? 0x9dffd9 : 0x77f7e4;
    const group = new THREE.Group();
    group.position.copy(pos);
    const mats: THREE.MeshBasicMaterial[] = [];
    const mkMat = (opacity = 0.9) => {
      const m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, fog: false });
      mats.push(m);
      return m;
    };
    const tube = Math.max(0.75, radius * 0.032);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(radius, tube, 8, 64), mkMat(0.9));
    group.add(ring);
    // Inner tick marks at cardinals.
    for (let i = 0; i < 4; i++) {
      const a = i * Math.PI * 0.5 + Math.PI * 0.25;
      const tick = new THREE.Mesh(new THREE.SphereGeometry(Math.max(0.8, radius * 0.045), 8, 6), mkMat(0.95));
      tick.position.set(Math.cos(a) * radius, Math.sin(a) * radius, 0);
      group.add(tick);
    }
    // Outer chevron ticks for style.
    for (const a of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
      const outer = new THREE.Mesh(new THREE.TorusGeometry(radius * 1.08, tube * 0.32, 6, 10, 0.22), mkMat(0.55));
      outer.rotation.z = a - 0.11;
      group.add(outer);
    }
    let beacon: THREE.Mesh | undefined;
    if (kind === 'target') {
      ring.rotation.x = -Math.PI / 2;
      for (const child of group.children) if (child !== ring) child.rotation.x = -Math.PI / 2;
      const beamMat = new THREE.MeshBasicMaterial({ color: 0xff5a3c, transparent: true, opacity: 0.3, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, fog: false });
      mats.push(beamMat);
      beacon = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, 420, 8, 1, true), beamMat);
      beacon.position.y = 210;
      group.add(beacon);
      const groundRing = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.55, tube * 0.6, 6, 40), mkMat(0.7));
      groundRing.rotation.x = -Math.PI / 2;
      groundRing.position.y = -46;
      group.add(groundRing);
    } else {
      const dir = gapCorridor ? new THREE.Vector3(corridorCenterX(gapCorridor, pos.z - 20) - corridorCenterX(gapCorridor, pos.z + 20), 0, -40).normalize() : new THREE.Vector3(0, 0, -1);
      group.quaternion.setFromUnitVectors(Z_AXIS, dir);
    }
    group.visible = false;
    this.group.add(group);
    const gate: Gate = { index: this.gates.length, pos: pos.clone(), radius, kind, label, passable, passed: false, group, ring, mats, beacon, corridor };
    this.gates.push(gate);
    return gate;
  }

  private refreshGateVisuals(): void {
    for (const g of this.gates) {
      const active = g.index === this.activeGateIndex && !g.passed;
      const next = g.index === this.activeGateIndex + 1 && !g.passed && g.kind === 'gate';
      let visible = active || next;
      let op = active ? 0.92 : 0.16;
      if (g.kind === 'target' && this.targetDestroyed) {
        visible = true;
        op = 0.25;
        g.ring.material = g.mats[0];
        g.mats[0].color.setHex(0x7dff9b);
        if (g.beacon) g.beacon.visible = false;
      } else if (g.kind === 'target' && active) {
        g.mats[0].color.setHex(0xff533e);
        if (g.beacon) g.beacon.visible = true;
      }
      if (g.kind === 'exit' && !active) visible = false;
      g.group.visible = visible;
      g.group.scale.setScalar(1);
      for (let i = 0; i < g.mats.length; i++) {
        g.mats[i].opacity = i === 0 ? op : op * 0.55;
      }
    }
  }

  private updateGateVisuals(dt: number): void {
    this.missionTime += dt;
    const g = this.gates[this.activeGateIndex];
    if (g && !g.passed) {
      const s = 1 + Math.sin(this.missionTime * 4.2) * 0.022;
      g.group.scale.setScalar(s);
      g.mats[0].opacity = 0.82 + Math.sin(this.missionTime * 4.2) * 0.12;
    }
  }

  private updateGates(): void {
    const g = this.gates[this.activeGateIndex];
    if (!g || g.passed || !g.passable) return;
    const d = this.host.player.position.distanceTo(g.pos);
    if (d < g.radius * 1.02) {
      this.onGatePassed(g);
    }
  }

  private updateGapMeter(): void {
    const g = this.gapGate;
    const p = this.host.player;
    if (!g || g.passed || !g.corridor || this.activeGateIndex !== g.index) {
      this.gapState.active = false;
      return;
    }
    const dist = p.position.distanceTo(g.pos);
    if (dist > 1900) {
      this.gapState.active = false;
      return;
    }
    const corridor = g.corridor;
    const z = p.position.z;
    const py = p.position.y;
    const cx = corridorCenterX(corridor, z);
    const floor = corridorFloor(corridor, z);
    const top = corridor.topBase + corridor.topAmp * 0.55;
    // True wall half-width at this point of the corridor. The gap meter shows
    // wingtip-to-wall distance, so it must not add a safety margin.
    const wallHalf = corridorHalfWidth(corridor, z);
    const off = p.position.x - cx;
    const halfSpan = p.spec.wingspan * 0.5;
    this.gapState.active = true;
    this.gapState.center = off;
    this.gapState.wingHalf = halfSpan;
    this.gapState.left = wallHalf + off - halfSpan;
    this.gapState.right = wallHalf - off - halfSpan;
    const dy = py - g.pos.y;
    let hint = 'ON THE LINE — HOLD IT';
    if (this.gapState.left < 8 || this.gapState.right < 8) hint = 'ROLL! WALLS CLOSING';
    else if (Math.abs(off) > 15) hint = 'CENTER THE AIRCRAFT';
    else if (dy > 35) hint = 'DESCEND TO THE RING';
    else if (dy < -35) hint = 'CLIMB TO THE RING';
    this.gapState.hint = hint;
  }

  private onGatePassed(g: Gate): void {
    g.passed = true;
    const id = this.def.id;
    const speedBonus = Math.min(140, Math.round(this.host.player.speed * 0.3));
    if (g.kind === 'gap') {
      const clearance = this.gapState.active ? Math.max(0, Math.min(this.gapState.left, this.gapState.right)) : 0;
      this.host.notify(`TIGHT GAP CLEARED — WINGTIP CLEARANCE ${clearance.toFixed(1)} m`);
      this.award(Math.round((300 + Math.max(0, 240 - clearance * 4.5)) * this.diffMult), 'TIGHT GAP');
    } else {
      this.award(Math.round((180 + speedBonus) * this.diffMult), 'GATE');
    }

    if (id === 'carrier') {
      const o = this.obj('ocean');
      o.progress = `WAYPOINT ${g.index + 1}/5`;
      if (g.index === 4) {
        this.setObj('ocean', 'done');
        this.setObj('land', 'active');
        this.activeGateIndex = 5;
        this.say('Warlock', 'All waypoints complete, Maverick. Bring her home. Hook down, gear down, and find the wires.');
        this.scheduleRadio('Tower', 'Rhino, Tower. Cleared to land. Check gear down and hook down.', 4.5);
      } else {
        this.activeGateIndex++;
      }
    } else if (id === 'training' || id === 't_formation') {
      const total = this.gates.length;
      const passedCount = this.gates.filter((gg) => gg.passed).length;
      const o = this.obj('gates');
      o.progress = `GATES ${passedCount}/${total}`;
      if (passedCount >= total) {
        this.setObj('gates', 'done');
        this.say('Maverick', 'Gates complete. Good flying. Check your score and bring it home.');
      } else if (g.index === 2 && id === 'training') {
        this.scheduleRadio('Maverick', 'Halfway. Now show me you can pull. Roll in and give me five G.', 1.0);
      }
      this.activeGateIndex++;
    } else if (id === 'canyon') {
      if (g.index === 0) this.setObj('entry', 'done');
      else if (g.kind === 'gap') {
        this.setObj('gap', 'done');
        this.say('Rooster', 'He is through the gap! That was beautiful, Maverick. Keep it coming.');
      } else {
        this.canyonGateCount++;
        this.obj('gates').progress = `GATES ${this.canyonGateCount}/6`;
      }
      if (g.index === this.gates.length - 1) {
        this.setObj('gates', 'done');
        this.setObj('basin', 'done');
        this.say('Warlock', 'Target basin reached. Radar never saw a thing. Outstanding run, Maverick.');
      }
      this.activeGateIndex++;
    } else if (id === 't_gap') {
      if (g.index === 0) this.setObj('approach', 'done');
      else if (g.kind === 'gap') {
        this.setObj('gap', 'done');
        this.say('Maverick', 'Clean through the slot. Now roll wings level and recover.');
      } else if (g.index === this.exitGateIndex) {
        this.setObj('recover', 'done');
        this.say('Rooster', 'Recovered and clear. That is how you measure a gap.');
      }
      this.activeGateIndex++;
    } else if (id === 'strike') {
      if (g.kind === 'exit') {
        this.setObj('egress', 'done');
        this.setObj('survive', 'done');
        this.say('Warlock', 'Egress gate crossed. You are clear of the threat ring, Maverick. Come home.');
      } else if (g.kind === 'gap') {
        this.say('Rooster', 'Through the gap! Target basin is ahead. Get ready to acquire.');
        this.obj('corridor').progress = `GATES ${g.index + 1}/4`;
      } else if (g.index < this.targetGateIndex) {
        this.obj('corridor').progress = `GATES ${g.index + 1}/4`;
      }
      if (g.index === this.targetGateIndex - 1) {
        this.setObj('corridor', 'done');
        this.say('Cyclone', 'Corridor clear. Target is in the basin ahead. Put the pipper on it and wait for the release cue.');
      }
      this.activeGateIndex++;
    } else if (id === 'dogfight') {
      if (g.kind === 'exit') {
        this.setObj('rtb', 'done');
        this.say('Tower', 'Welcome home, Rhino. Great fight.');
      }
      this.activeGateIndex++;
    }

    this.refreshGateVisuals();
    this.updateNavTarget();
    this.saveCheckpoint();
    this.checkComplete();
  }

  // ==========================================================================
  // CARRIER SEQUENCE CALLBACKS
  // ==========================================================================

  onBoarded(): void {
    if (this.def.id !== 'carrier' || this.stage !== 'walk') return;
    this.stage = 'startup';
    this.setObj('walk', 'done');
    this.setObj('engines', 'active');
    this.say('Tower', 'Rhino, Tower. You are strapped in on Cat One. Start engines and give me a ready call.');
  }

  onEnginesStarted(): void {
    if (this.def.id !== 'carrier' || this.stage !== 'startup') return;
    this.stage = 'catapult';
    this.setObj('engines', 'done');
    this.setObj('catapult', 'active');
    this.say('Tower', 'Engines up. Catapult is charged. Hold the brakes, select afterburner, and take the shuttle when you are ready.');
  }

  onCatapultRelease(): void {
    if (this.def.id !== 'carrier' || this.stage === 'flight') return;
    this.stage = 'flight';
    this.setObj('catapult', 'done');
    this.setObj('ocean', 'active');
    this.setupCarrierGates();
    this.host.audio.playSonicBoom();
    this.scheduleRadio('Warlock', 'Good shot. Cat One complete. Proceed to waypoint one.', 1.0);
    this.scheduleRadio('Tower', 'Positive climb. Gear up. Have a good flight, Rhino.', 5.0);
    this.saveCheckpoint();
    this.updateNavTarget();
  }

  onCarrierLanding(arrested: boolean): void {
    if (!arrested) return;
    this.landedOnCarrier = true;
    if (this.def.id === 'carrier') {
      const land = this.obj('land');
      if (land && land.status !== 'done' && this.obj('ocean')?.status === 'done') {
        this.setObj('land', 'done');
        this.award(Math.round(650 * this.diffMult), 'CARRIER TRAP');
        this.say('Tower', 'Three wire! Welcome aboard, Maverick. That is a keeper.');
        this.checkComplete();
      } else if (this.obj('ocean')?.status !== 'done') {
        this.say('Tower', 'Rhino is aboard, but you still have waypoints to fly. Taxi forward and take the cat when ready.');
      }
    } else if (this.def.id === 't_landing') {
      this.setObj('gear', 'done');
      this.setObj('hook', 'done');
      this.setObj('trap', 'done');
      this.award(Math.round(650 * this.diffMult), 'CARRIER TRAP');
      this.say('Tower', 'Three wire! Outstanding approach. You are aboard.');
      this.checkComplete();
    }
  }

  onCarrierBolter(): void {
    this.bolterCount++;
    if (this.def.id === 't_landing') {
      this.say('Tower', 'Bolter, bolter. Wave off and go around. Reset your gear and hook and try it again.');
    } else if (this.def.id === 'carrier') {
      this.say('Tower', 'No wire. Bolter, bolter. Climb away and set up another approach.');
    }
  }

  // ==========================================================================
  // CHECKPOINTS
  // ==========================================================================

  private saveCheckpoint(): void {
    if (this.def.kind === 'free' || this.stage !== 'flight') return;
    const p = this.host.player;
    this.checkpointAvailable = true;
    (this as unknown as { _cp: Checkpoint })._cp = {
      snap: p.snapshot(),
      gateIndex: this.activeGateIndex,
      gatePassed: this.gates.map((g) => g.passed),
      objectives: this.objectives.map((o) => ({ id: o.id, status: o.status, progress: o.progress })),
      score: this.score,
      targetDestroyed: this.targetDestroyed,
    };
  }

  private getCheckpoint(): Checkpoint | null {
    return (this as unknown as { _cp?: Checkpoint })._cp ?? null;
  }

  restoreCheckpoint(): boolean {
    const cp = this.getCheckpoint();
    if (!this.checkpointAvailable || !cp) return false;
    this.clearMissiles();
    this.clearBombs();
    this.clearEnemies();
    this.host.effects.reset();
    this.host.audio.suspendSpeech();
    this.stage = 'flight';
    this.completed = false;
    const p = this.host.player;
    p.restore(cp.snap);
    p.onDeck = false;
    this.score = cp.score;
    this.activeGateIndex = cp.gateIndex;
    this.gates.forEach((g, i) => (g.passed = !!cp.gatePassed[i]));
    this.objectives.forEach((o) => {
      const s = cp.objectives.find((x) => x.id === o.id);
      if (s) {
        o.status = s.status;
        o.progress = s.progress;
      }
    });
    this.targetDestroyed = cp.targetDestroyed;
    this.enemiesSpawned = false;
    this.allEnemiesDownHandled = false;
    this.landedOnCarrier = false;
    this.formHold = 0;
    this.highGHold = 0;
    this.machHold = 0;
    this.canyonGateCount = this.gates.filter((g) => g.passed && g.kind === 'gate' && g.index !== 0 && g.index !== this.gates.length - 1).length;
    this.lockState = { kind: 'none', name: '', lockTargetName: '', progress: 0, locked: false, range: 0 };
    this.lockTargetAI = null;
    this.preferredEnemy = null;
    this.preferredTimer = 0;
    this.missileWarning = false;
    this.prevMissileWarning = false;
    this.gapState.active = false;
    this.radioQueue = [];
    this.bolterCount = 0;
    this.damageLineDone = p.health < 65;

    if (this.targetGate) {
      (this.targetGate.mats[0] as THREE.MeshBasicMaterial).color.setHex(0xff533e);
      if (this.targetGate.beacon) this.targetGate.beacon.visible = true;
    }
    this.repositionWingmen();
    if (this.def.id === 'dogfight') {
      this.spawnDogfightWave();
    }
    this.refreshGateVisuals();
    this.updateNavTarget();
    this.say('Maverick', 'Checkpoint. I have the jet. Let us go again.');
    return true;
  }

  private repositionWingmen(): void {
    const p = this.host.player;
    for (const ai of this.wingmen) {
      if (!ai.alive || !ai.slot) continue;
      this.slotWorld.copy(ai.slot).applyQuaternion(p.quaternion).add(p.position);
      ai.pos.copy(this.slotWorld);
      ai.quat.copy(p.quaternion);
      ai.speed = p.speed;
      ai.autoTimer = ai.autoInit;
      ai.model.group.position.copy(ai.pos);
      ai.model.group.quaternion.copy(ai.quat);
    }
  }

  // ==========================================================================
  // WINGMEN, ENEMIES, STEERING
  // ==========================================================================

  private spawnWingman(callsign: string, character: CharacterId, sx: number, sy: number, sz: number, accent: number, autoFirst: number, autoNext: number): AIJet {
    const p = this.host.player;
    const model = createAircraftModel('fa18e', { livery: 0x929ca6, accent });
    model.gear.visible = false;
    const slot = new THREE.Vector3(sx, sy, sz);
    const pos = slot.clone().applyQuaternion(p.quaternion).add(p.position);
    const ai: AIJet = {
      id: callsign,
      callsign,
      character,
      role: 'wingman',
      model,
      pos,
      quat: p.quaternion.clone(),
      speed: p.speed,
      alive: true,
      hp: 1,
      slot,
      stateTimer: 0,
      maneuverSign: 1,
      verticalBias: 0,
      fireCooldown: 99,
      autoTimer: autoFirst,
      autoNext,
      autoInit: autoFirst,
    };
    this.wingmen.push(ai);
    this.positionAI(ai);
    this.group.add(model.group);
    return ai;
  }

  private spawnEnemy(callsign: string, x: number, y: number, z: number, headingDeg: number, speed: number, fireDelay = 4): AIJet {
    const model = createAircraftModel('fa18e', { livery: 0x3b4046, accent: 0xb62a24, enemy: true });
    model.gear.visible = false;
    const pos = new THREE.Vector3(x, y, z);
    const quat = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, -headingDeg * DEG, 0, 'YXZ'));
    const ai: AIJet = {
      id: `${callsign}-${this.enemies.length}-${Math.floor(this.rng.next() * 1e6)}`,
      callsign,
      character: 'Tower',
      role: 'enemy',
      model,
      pos,
      quat,
      speed,
      alive: true,
      hp: 1,
      slot: null,
      stateTimer: this.rng.range(2.5, 5.5),
      maneuverSign: this.rng.next() < 0.5 ? -1 : 1,
      verticalBias: this.rng.range(-0.2, 0.5),
      fireCooldown: fireDelay + this.rng.range(0, 2.5),
      autoTimer: 0,
      autoNext: 0,
      autoInit: 0,
    };
    this.enemies.push(ai);
    this.positionAI(ai);
    this.group.add(model.group);
    return ai;
  }

  private spawnDogfightWave(): void {
    this.dogfightMode = true;
    const sx = this.dogfightStart.x;
    const baseAlt = this.dogfightAlt;
    const sz = this.dogfightStart.z;
    const names = ['Viper 1', 'Viper 2', 'Viper 3'];
    const offs = [-780, 40, 820];
    for (let i = 0; i < 3; i++) {
      this.spawnEnemy(names[i], sx + offs[i], baseAlt + 260 + i * 110, sz - 2900 - i * 160, 180, 205, 5 + i * 1.5);
    }
    this.updateKillsObjective();
    this.enemiesSpawned = true;
  }

  private spawnStrikePursuers(): void {
    const targetZ = STRIKE.basinZ;
    const cx = corridorCenterX(STRIKE, targetZ + 1500);
    const alt = corridorFloor(STRIKE, targetZ) + 1150;
    this.spawnEnemy('Bandit 1', cx - 45, alt, targetZ + 1500, 0, 205, 3.5);
    this.spawnEnemy('Bandit 2', cx + 55, alt + 90, targetZ + 1750, 0, 205, 5.5);
    this.enemiesSpawned = true;
  }

  private positionAI(ai: AIJet): void {
    ai.model.group.position.copy(ai.pos);
    ai.model.group.quaternion.copy(ai.quat);
  }

  private updateWingmen(dt: number): void {
    const p = this.host.player;
    const aliveEnemies = this.aliveEnemies();
    for (const ai of this.wingmen) {
      if (!ai.alive || !ai.slot) continue;
      // Desired slot point in world space: formation relative to player, with a little pursuit lead.
      this.slotWorld.copy(ai.slot).applyQuaternion(p.quaternion).add(p.position).addScaledVector(p.velocity, 0.2);
      const groundAhead = terrainHeight(this.slotWorld.x, this.slotWorld.z);
      if (this.slotWorld.y < groundAhead + 120) this.slotWorld.y = groundAhead + 120;
      const dist = ai.pos.distanceTo(this.slotWorld);
      if (dist > 3200 && ai.callsign !== 'Maverick') {
        // Rejoin after a long separation (e.g. player uses afterburner to leave the formation).
        ai.pos.copy(this.slotWorld);
        ai.quat.copy(p.quaternion);
        ai.speed = p.speed;
      }
      const desiredSpeed = clamp(p.speed + (dist - 40) * 0.38, 75, 340);
      const upQ = p.quaternion;
      const maxturn = ai.callsign === 'Maverick' ? 2.6 : 2.2;
      this.steerAI(ai, this.slotWorld, dt, desiredSpeed, maxturn, upQ, 95);
      // Wingman automatic missile support in combat missions.
      if (ai.autoNext > 0 && aliveEnemies.length > 0) {
        ai.autoTimer -= dt;
        if (ai.autoTimer <= 0) {
          const target = this.pickEnemyForWingman();
          if (target) {
            this.spawnWingmanMissile(ai, target);
            ai.autoTimer = ai.autoNext;
            this.queueWingmanCallout(ai);
          } else {
            ai.autoTimer = 2.0;
          }
        }
      }
    }
  }

  private pickEnemyForWingman(): AIJet | null {
    const alive = this.aliveEnemies();
    if (!alive.length) return null;
    let best: AIJet | null = null;
    let bestIncoming = 99;
    for (const e of alive) {
      let incoming = 0;
      for (const m of this.missiles) if (m.targetAI === e && (m.owner === 'wingman' || m.owner === 'player')) incoming++;
      if (incoming < bestIncoming) {
        bestIncoming = incoming;
        best = e;
      }
    }
    return bestIncoming === 0 ? best : null;
  }

  private queueWingmanCallout(ai: AIJet): void {
    const lines: Record<string, string[]> = {
      Phoenix: ['Phoenix has a lock. Fox two!', 'Splash one, Maverick. Keep turning!', 'Fox two! He is trying to break.'],
      Rooster: ['Rooster, Fox two!', 'Missile away. Get your head on a swivel, Maverick.', 'Fox two! Stay low and keep flying.'],
      Hangman: ['Hangman, Fox two. Watch how it is done.', 'Splash one. You are welcome, Maverick.', 'Fox two! Too easy.'],
    };
    const pool = lines[ai.callsign] ?? ['Fox two!'];
    this.scheduleRadio(ai.character, pool[Math.floor(this.rng.next() * pool.length)], 0.6);
  }

  private updateEnemies(dt: number): void {
    const p = this.host.player;
    const alive = this.aliveEnemies();
    const incomingLimit = this.difficulty() === 'recruit' ? 1 : this.difficulty() === 'ace' ? 3 : 2;
    for (const e of alive) {
      const dist = this.v1.copy(p.position).sub(e.pos).length();
      e.stateTimer -= dt;
      if (e.stateTimer <= 0) {
        e.maneuverSign *= -1;
        e.stateTimer = this.rng.range(3.0, 6.2);
        e.verticalBias = this.rng.range(-0.35, 0.7);
      }
      // Lead pursuit with an alternating break so the fight has dynamics.
      const pRight = this.tmpRight(p);
      const pUp = this.tmpUp(p);
      const closeFactor = dist > 600 ? 1 : 0.35;
      this.aim
        .copy(p.position)
        .addScaledVector(p.velocity, dist > 1200 ? 0.8 : 0.55)
        .addScaledVector(pRight, e.maneuverSign * 270 * closeFactor)
        .addScaledVector(pUp, e.verticalBias * 320 * closeFactor);
      if (dist < 330) {
        this.aim.copy(p.position).addScaledVector(p.velocity, 0.8).addScaledVector(pUp, 420).addScaledVector(pRight, e.maneuverSign * 140);
      }
      const aimGround = terrainHeight(this.aim.x, this.aim.z);
      if (this.aim.y < aimGround + 330) this.aim.y = aimGround + 330;
      const speedBonus = this.difficulty() === 'ace' ? 12 : this.difficulty() === 'recruit' ? -10 : 0;
      const desiredSpeed = clamp(p.speed + (dist > 1700 ? 55 : dist < 480 ? -10 : 16) + speedBonus, 150, 275);
      this.steerAI(e, this.aim, dt, desiredSpeed, this.difficulty() === 'ace' ? 1.65 : this.difficulty() === 'recruit' ? 1.25 : 1.45, null, 220);

      // Missile launch: only when the nose is reasonably on the target.
      e.fireCooldown -= dt;
      const toP = this.v2.copy(p.position).sub(e.pos);
      const d2 = toP.length();
      toP.multiplyScalar(1 / Math.max(1, d2));
      const eFwd = this.v3.set(0, 0, -1).applyQuaternion(e.quat);
      if (d2 < 3300 && d2 > 180 && eFwd.dot(toP) > 0.42 && e.fireCooldown <= 0) {
        let incoming = 0;
        for (const m of this.missiles) if (m.owner === 'enemy' && m.targetPlayer && m.age < 2.5) incoming++;
        if (incoming < incomingLimit) {
          this.spawnEnemyMissile(e);
          const base = this.difficulty() === 'recruit' ? 14 : this.difficulty() === 'ace' ? 8.0 : 10.5;
          e.fireCooldown = base + this.rng.range(0, 3.0);
        }
      }
    }
  }

  private tmpRight(p = this.host.player): THREE.Vector3 {
    return this.v4.set(1, 0, 0).applyQuaternion(p.quaternion);
  }
  private tmpUp(p = this.host.player): THREE.Vector3 {
    // Use a separate temporary because this.v3 may be used for the enemy's forward vector.
    return new THREE.Vector3(0, 1, 0).applyQuaternion(p.quaternion);
  }

  /**
   * Kinematic AI steering: the jet turns toward the aim point with a limited
   * angular rate and banks into the turn. It never goes below the ground.
   */
  private steerAI(ai: AIJet, targetPos: THREE.Vector3, dt: number, desiredSpeed: number, maxTurn: number, bankFrom: THREE.Quaternion | null, minAGL: number): void {
    const dir = this.v1.copy(targetPos).sub(ai.pos);
    const dist = dir.length();
    if (dist < 1e-3) return;
    dir.multiplyScalar(1 / dist);
    const lookAhead = Math.max(150, ai.speed * 1.5);
    const gAhead = terrainHeight(ai.pos.x + dir.x * lookAhead, ai.pos.z + dir.z * lookAhead);
    const floorAhead = gAhead + minAGL + 140;
    const yAhead = ai.pos.y + dir.y * lookAhead;
    if (yAhead < floorAhead) {
      dir.y += clamp((floorAhead - yAhead) / Math.max(110, ai.speed * 0.8), 0, 1.4);
      dir.normalize();
    }
    if (dir.y > 0.72) dir.y = 0.72;
    if (dir.y < -0.72) dir.y = -0.72;
    dir.normalize();

    const up = this.v2.copy(WORLD_UP);
    if (bankFrom) {
      up.set(0, 1, 0).applyQuaternion(bankFrom);
      const d = up.dot(dir);
      if (d > 0.93 || d < -0.93) up.set(0, 1, 0);
    } else {
      const curF = this.v3.set(0, 0, -1).applyQuaternion(ai.quat);
      const crossY = curF.x * dir.z - curF.z * dir.x;
      const turnRight = -crossY;
      up.applyAxisAngle(dir, clamp(-turnRight * 1.5, -1.05, 1.05));
    }
    this.m1.lookAt(ai.pos, this.v4.copy(ai.pos).add(dir), up);
    this.q1.setFromRotationMatrix(this.m1);
    ai.quat.rotateTowards(this.q1, maxTurn * dt);

    ai.speed = damp(ai.speed, desiredSpeed, 1.25, dt);
    const fwd = this.v3.set(0, 0, -1).applyQuaternion(ai.quat);
    ai.pos.addScaledVector(fwd, ai.speed * dt);
    const ground = terrainHeight(ai.pos.x, ai.pos.z);
    if (ai.pos.y < ground + minAGL) {
      ai.pos.y = ground + minAGL;
      ai.speed = Math.max(ai.speed, 155);
    }
    this.positionAI(ai);
  }

  private aliveEnemies(): AIJet[] {
    return this.enemies.filter((e) => e.alive);
  }

  private updateKillsObjective(): void {
    if (this.def.id !== 'dogfight') return;
    const total = Math.max(3, this.enemies.length);
    const dead = this.enemies.filter((e) => !e.alive).length;
    const o = this.obj('kills');
    if (o) o.progress = `${dead}/${total}`;
  }

  // ==========================================================================
  // WEAPONS
  // ==========================================================================

  private createMissileMesh(enemy: boolean): THREE.Group {
    const g = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: enemy ? 0x5c6168 : 0xe2e6ea, roughness: 0.42, metalness: 0.55, envMapIntensity: 0.8 });
    const darkMat = new THREE.MeshStandardMaterial({ color: 0x1c1f23, roughness: 0.55, metalness: 0.5 });
    const bandMat = new THREE.MeshStandardMaterial({ color: enemy ? 0xb62a24 : 0xff6a1a, roughness: 0.5, metalness: 0.3 });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 2.6, 8).rotateX(Math.PI / 2), bodyMat);
    g.add(body);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.12, 0.55, 8).rotateX(-Math.PI / 2), bodyMat);
    nose.position.z = -1.57;
    g.add(nose);
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.126, 0.126, 0.18, 8).rotateX(Math.PI / 2), bandMat);
    band.position.z = -0.75;
    g.add(band);
    for (let i = 0; i < 4; i++) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.035, 0.38), darkMat);
      fin.position.z = 1.05;
      fin.rotation.z = i * Math.PI * 0.5 + Math.PI * 0.25;
      g.add(fin);
    }
    const glow = new THREE.Mesh(new THREE.SphereGeometry(0.23, 8, 6), new THREE.MeshBasicMaterial({ color: 0xffb050, toneMapped: false, transparent: true, opacity: 0.9 }));
    glow.position.z = 1.42;
    g.add(glow);
    return g;
  }

  private spawnPlayerMissile(target: AIJet): void {
    const p = this.host.player;
    const fwd = p.getForward(new THREE.Vector3());
    const right = p.getRight(new THREE.Vector3());
    const up = p.getUp(new THREE.Vector3());
    const pos = p.position.clone().addScaledVector(fwd, 3).addScaledVector(right, 3.2).addScaledVector(up, -0.85);
    const quat = p.quaternion.clone();
    const mesh = this.createMissileMesh(false);
    mesh.position.copy(pos);
    mesh.quaternion.copy(quat);
    this.group.add(mesh);
    const trail = new RibbonTrail(this.host.scene, { maxPoints: 26, maxAge: 2.0, startWidth: 0.35, growth: 1.5, step: 4.0, color: 0xe8edf2, opacity: 0.55 });
    this.missiles.push({
      mesh,
      pos,
      quat,
      speed: p.speed + 40,
      maxSpeed: 590,
      accel: 360,
      targetAI: target,
      targetPlayer: false,
      owner: 'player',
      age: 0,
      life: 8.0,
      turnRate: 2.3,
      trail,
      flareChecked: false,
      decoyed: false,
      speedToTarget: 0,
    });
    this.host.audio.playMissile();
    this.host.requestCameraShake(0.18);
  }

  private spawnWingmanMissile(ai: AIJet, target: AIJet): void {
    const fwd = this.v1.set(0, 0, -1).applyQuaternion(ai.quat).clone();
    const pos = ai.pos.clone().addScaledVector(fwd, 7).add(new THREE.Vector3(0, -1.2, 0));
    const quat = ai.quat.clone();
    const mesh = this.createMissileMesh(false);
    mesh.position.copy(pos);
    mesh.quaternion.copy(quat);
    this.group.add(mesh);
    const trail = new RibbonTrail(this.host.scene, { maxPoints: 24, maxAge: 1.8, startWidth: 0.32, growth: 1.4, step: 5.0, color: 0xe4e9ee, opacity: 0.5 });
    this.missiles.push({
      mesh,
      pos,
      quat,
      speed: ai.speed + 60,
      maxSpeed: 570,
      accel: 340,
      targetAI: target,
      targetPlayer: false,
      owner: 'wingman',
      age: 0,
      life: 8.5,
      turnRate: 2.0,
      trail,
      flareChecked: false,
      decoyed: false,
      speedToTarget: 0,
    });
    if (ai.pos.distanceTo(this.host.player.position) < 2000) this.host.audio.playMissile();
  }

  private spawnEnemyMissile(e: AIJet): void {
    const fwd = this.v1.set(0, 0, -1).applyQuaternion(e.quat).clone();
    const pos = e.pos.clone().addScaledVector(fwd, 8).add(new THREE.Vector3(0, -1.5, 0));
    const mesh = this.createMissileMesh(true);
    mesh.position.copy(pos);
    mesh.quaternion.copy(e.quat);
    this.group.add(mesh);
    const trail = new RibbonTrail(this.host.scene, { maxPoints: 26, maxAge: 2.2, startWidth: 0.45, growth: 1.8, step: 5.0, color: 0x8d9096, opacity: 0.5 });
    const baseRate = this.difficulty() === 'recruit' ? 0.95 : this.difficulty() === 'ace' ? 2.0 : 1.45;
    this.missiles.push({
      mesh,
      pos,
      quat: e.quat.clone(),
      speed: e.speed + 80,
      maxSpeed: this.difficulty() === 'ace' ? 520 : 465,
      accel: 280,
      targetAI: null,
      targetPlayer: true,
      owner: 'enemy',
      age: 0,
      life: 7.5,
      turnRate: baseRate,
      trail,
      flareChecked: false,
      decoyed: false,
      speedToTarget: 0,
    });
    this.host.audio.playMissile();
  }

  private spawnBomb(): void {
    const p = this.host.player;
    const fwd = p.getForward(new THREE.Vector3());
    const pos = p.position.clone().addScaledVector(fwd, 4).add(new THREE.Vector3(0, -1.6, 0));
    const g = new THREE.Group();
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x4e5a52, roughness: 0.55, metalness: 0.45, envMapIntensity: 0.7 });
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 2.6, 10).rotateX(Math.PI / 2), bodyMat);
    g.add(body);
    const nose = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.7, 10).rotateX(-Math.PI / 2), bodyMat);
    nose.position.z = -1.65;
    g.add(nose);
    for (let i = 0; i < 4; i++) {
      const fin = new THREE.Mesh(new THREE.BoxGeometry(0.8, 0.05, 0.55), bodyMat);
      fin.position.z = 1.05;
      fin.rotation.z = i * Math.PI * 0.5 + Math.PI * 0.25;
      g.add(fin);
    }
    g.position.copy(pos);
    g.quaternion.copy(p.quaternion);
    this.group.add(g);
    const trail = new RibbonTrail(this.host.scene, { maxPoints: 30, maxAge: 2.4, startWidth: 0.4, growth: 1.6, step: 5.0, color: 0xd8dde2, opacity: 0.36 });
    this.bombs.push({ mesh: g, pos, quat: p.quaternion.clone(), speed: Math.max(160, p.speed * 0.9), target: this.targetPoint!.clone(), age: 0, trail });
    this.host.audio.playMissile();
    this.host.requestCameraShake(0.2);
  }

  firePlayerWeapon(): void {
    if (this.stage !== 'flight' || this.completed) return;
    const p = this.host.player;
    if (this.def.id === 'free' || this.def.id === 'darkstar' || this.def.id === 'canyon' || this.def.id === 't_gap' || this.def.id === 'carrier' || this.def.id === 't_landing' || this.def.id === 't_formation') {
      if (p.spec.weaponType === 'none') this.host.notify('DARKSTAR CARRIES NO WEAPONS');
      else this.host.notify('NO TARGET IN THIS PHASE');
      return;
    }
    if (this.fireCooldown > 0) return;
    // Ground strike.
    if (this.lockState.kind === 'ground') {
      if (!this.lockState.locked) {
        this.host.notify('TARGET NOT LOCKED — HOLD THE MARKER IN THE CENTRE');
        return;
      }
      if (p.weapons <= 0) {
        this.host.notify('NO WEAPONS REMAINING');
        return;
      }
      p.weapons--;
      this.fireCooldown = 1.2;
      this.spawnBomb();
      this.lockState = { kind: 'none', name: '', lockTargetName: '', progress: 0, locked: false, range: 0 };
      this.host.audio.playRadioBlip();
      return;
    }
    // Air-to-air missile.
    if (p.spec.weaponType === 'none') {
      this.host.notify('NO WEAPONS ON THIS AIRFRAME');
      return;
    }
    if (!this.lockState.locked || !this.lockTargetAI || !this.lockTargetAI.alive) {
      this.host.notify('NO LOCK — KEEP THE TARGET INSIDE THE RETICLE');
      return;
    }
    if (p.weapons <= 0) {
      this.host.notify('MISSILES EMPTY');
      return;
    }
    p.weapons--;
    this.fireCooldown = 0.75;
    this.spawnPlayerMissile(this.lockTargetAI);
    this.lockState.progress = 0;
    this.lockState.locked = false;
  }

  deployFlares(): void {
    if (this.stage !== 'flight' || this.completed) return;
    const p = this.host.player;
    if (this.flareCooldown > 0) return;
    if (p.flares <= 0) {
      this.host.notify('FLARES EMPTY');
      return;
    }
    if (p.spec.maxFlares <= 0) return;
    p.flares--;
    this.flareCooldown = 0.9;
    const back = p.getForward(new THREE.Vector3()).multiplyScalar(-1);
    const pos = p.position.clone().addScaledVector(back, 5).add(new THREE.Vector3(0, -1, 0));
    this.host.effects.spawnFlares(pos, p.velocity.clone().addScaledVector(back, 45));
    this.host.audio.playFlare();
    this.host.requestCameraShake(0.08);
  }

  cycleTarget(): void {
    const alive = this.aliveEnemies();
    if (!alive.length) return;
    const cur = alive.indexOf(this.preferredEnemy ?? this.lockTargetAI ?? (null as unknown as AIJet));
    this.preferredEnemy = alive[(cur + 1 + alive.length) % alive.length];
    this.preferredTimer = 4.0;
    this.host.audio.playWarning('lock');
  }

  // ==========================================================================
  // LOCK AND MISSILE UPDATES
  // ==========================================================================

  private updateLock(dt: number): void {
    const p = this.host.player;
    const fwd = p.getForward(this.v1);
    this.fireCooldown = Math.max(0, this.fireCooldown - dt);
    this.flareCooldown = Math.max(0, this.flareCooldown - dt);
    if (this.preferredTimer > 0) this.preferredTimer -= dt;

    // Ground target lock (strike mission).
    if (this.def.id === 'strike' && !this.targetDestroyed && this.targetGate && this.activeGateIndex === this.targetGate.index && this.targetPoint) {
      const to = this.v2.copy(this.targetPoint).sub(p.position);
      const dist = to.length();
      to.multiplyScalar(1 / Math.max(1, dist));
      const dot = fwd.dot(to);
      const inCone = dist < 3200 && dot > 0.975;
      if (inCone) this.lockState.progress = clamp(this.lockState.progress + dt / 1.6, 0, 1);
      else this.lockState.progress = Math.max(0, this.lockState.progress - dt * 0.8);
      this.lockTargetAI = null;
      this.lockState.kind = 'ground';
      this.lockState.name = 'TGT ANVIL';
      this.lockState.lockTargetName = '';
      this.lockState.range = dist;
      this.lockState.locked = this.lockState.progress >= 1;
      const o = this.obj('target');
      if (o && o.status !== 'done') {
        o.progress = this.lockState.locked ? 'LOCKED — PRESS ENTER TO RELEASE' : `ACQUIRING ${Math.round(this.lockState.progress * 100)}% · ${Math.round(dist)} m`;
      }
      if (this.lockState.locked) this.host.audio.playWarning('lock');
      return;
    }

    const alive = this.aliveEnemies();
    let candidate: AIJet | null = null;
    if (this.preferredEnemy && this.preferredEnemy.alive) {
      const to = this.v2.copy(this.preferredEnemy.pos).sub(p.position);
      const dist = to.length();
      if (dist < 5200 && fwd.dot(to.multiplyScalar(1 / Math.max(1, dist))) > 0.82) candidate = this.preferredEnemy;
    }
    if (!candidate) {
      let bestDot = 0.93;
      for (const e of alive) {
        const to = this.v2.copy(e.pos).sub(p.position);
        const dist = to.length();
        if (dist > 5200) continue;
        const dot = fwd.dot(to.multiplyScalar(1 / Math.max(1, dist)));
        if (dot > bestDot) {
          bestDot = dot;
          candidate = e;
        }
      }
    }
    if (candidate) {
      const dist = candidate.pos.distanceTo(p.position);
      if (this.lockTargetAI !== candidate) {
        this.lockTargetAI = candidate;
        this.lockState.progress = 0;
      }
      const lockTime = this.difficulty() === 'recruit' ? 0.9 : this.difficulty() === 'ace' ? 1.35 : 1.1;
      this.lockState.progress = clamp(this.lockState.progress + dt / lockTime, 0, 1);
      this.lockState.kind = 'air';
      this.lockState.name = candidate.callsign;
      this.lockState.lockTargetName = candidate.callsign;
      this.lockState.range = dist;
      this.lockState.locked = this.lockState.progress >= 1;
      if (this.lockState.locked) {
        this.warningBeepTimer -= dt;
        if (this.warningBeepTimer <= 0) {
          this.host.audio.playWarning('lock');
          this.warningBeepTimer = 0.35;
        }
      }
    } else {
      this.lockTargetAI = null;
      this.lockState = { kind: 'none', name: '', lockTargetName: '', progress: 0, locked: false, range: 0 };
    }
  }

  private updateMissiles(dt: number): void {
    const p = this.host.player;
    const camera = this.host.camera;
    let warning = false;
    for (let i = this.missiles.length - 1; i >= 0; i--) {
      const m = this.missiles[i];
      m.age += dt;
      m.speed = Math.min(m.maxSpeed, m.speed + m.accel * dt);
      const fwd = this.v1.set(0, 0, -1).applyQuaternion(m.quat);
      let desired: THREE.Vector3 | null = null;
      if (m.owner === 'enemy') {
        if (m.targetPlayer && !m.decoyed) {
          desired = this.v2.copy(p.position).addScaledVector(p.velocity, 0.22).sub(m.pos);
          warning = true;
        }
      } else if (m.targetAI && m.targetAI.alive) {
        desired = this.v2.copy(m.targetAI.pos).addScaledVector(this.v3.set(0, 0, -1).applyQuaternion(m.targetAI.quat), m.targetAI.speed * 0.28).sub(m.pos);
      }
      if (desired) {
        const len = desired.length();
        if (len > 1e-3) {
          desired.multiplyScalar(1 / len);
          this.m1.lookAt(m.pos, this.v3.copy(m.pos).add(desired), WORLD_UP);
          this.q1.setFromRotationMatrix(this.m1);
          m.quat.rotateTowards(this.q1, m.turnRate * dt);
        }
      }
      fwd.set(0, 0, -1).applyQuaternion(m.quat);
      m.pos.addScaledVector(fwd, m.speed * dt);
      m.mesh.position.copy(m.pos);
      m.mesh.quaternion.copy(m.quat);
      m.trail.update(dt, this.v3.copy(m.pos).addScaledVector(fwd, -2.8), true, 0.95, camera);

      let remove = false;
      const ground = terrainHeight(m.pos.x, m.pos.z);

      if (m.owner === 'enemy') {
        if (m.age > 0.65 && !m.flareChecked) {
          if (this.host.effects.flareDecoy(m.pos, 240)) {
            m.flareChecked = true;
            const chance = this.difficulty() === 'recruit' ? 0.82 : this.difficulty() === 'ace' ? 0.5 : 0.66;
            if (this.rng.next() < chance) {
              m.decoyed = true;
              m.targetPlayer = false;
              m.turnRate *= 0.25;
              this.host.notify('MISSILE DECOYED');
            }
          }
        }
        if (m.targetPlayer && !m.decoyed && m.age > 0.55) {
          const d = m.pos.distanceTo(p.position);
          const hitR = this.difficulty() === 'recruit' ? 13 : this.difficulty() === 'ace' ? 22 : 17;
          if (d < hitR) {
            const dmg = this.difficulty() === 'recruit' ? 25 : this.difficulty() === 'ace' ? 48 : 35;
            const dead = p.applyDamage(dmg);
            this.host.effects.spawnExplosion(p.position.clone(), 0.7);
            this.host.audio.playHit();
            this.host.requestCameraShake(0.85);
            this.host.notify('MISSILE HIT — HULL DAMAGE');
            if (dead) {
              this.host.failMission('Your aircraft was destroyed by an enemy missile.');
              remove = true;
              this.removeMissile(i, m);
              continue;
            } else if (!this.damageLineDone) {
              this.damageLineDone = true;
              const speaker: CharacterId = this.def.id === 'dogfight' ? 'Phoenix' : 'Rooster';
              this.say(speaker, 'You are hit! Check your engine and keep flying.');
            } else {
              this.say('Maverick', 'Still flying. That one left a mark.');
            }
            remove = true;
          }
        }
        if (m.decoyed && m.age > 2.2) remove = true;
      } else {
        // Player or wingman missile: check all live enemies.
        if (m.age > 0.2) {
          for (const e of this.aliveEnemies()) {
            if (m.pos.distanceTo(e.pos) < 85) {
              this.killEnemy(e, m.owner === 'player' ? 'player' : 'wingman');
              remove = true;
              break;
            }
          }
        }
      }
      if (!remove && (m.age > m.life || m.pos.y < ground + 1.5 || Math.abs(m.pos.x) > 90000 || Math.abs(m.pos.z) > 90000)) {
        if (m.owner !== 'enemy' || m.targetPlayer) {
          this.host.effects.spawnExplosion(m.pos.clone(), 0.35);
        }
        remove = true;
      }
      if (remove) this.removeMissile(i, m);
    }
    this.missileWarning = warning;
    if (warning) {
      this.warningBeepTimer -= dt;
      if (this.warningBeepTimer <= 0) {
        this.host.audio.playWarning('missile');
        this.warningBeepTimer = 0.42;
      }
      this.host.requestCameraShake(0.05);
      if (!this.prevMissileWarning) {
        const speaker: CharacterId = this.def.id === 'dogfight' ? 'Phoenix' : this.def.id === 'strike' ? 'Hangman' : 'Rooster';
        this.say(speaker, 'Missile inbound! Break and deploy flares!');
      }
    }
    this.prevMissileWarning = warning;
  }

  private removeMissile(index: number, m: Missile): void {
    m.trail.dispose();
    m.mesh.removeFromParent();
    m.mesh.traverse((o) => {
      const mesh = o as THREE.Mesh;
      if (mesh.isMesh) {
        mesh.geometry.dispose();
        const mat = mesh.material as THREE.Material | THREE.Material[];
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat.dispose();
      }
    });
    this.missiles.splice(index, 1);
  }

  private clearMissiles(): void {
    for (const m of this.missiles) {
      m.trail.dispose();
      m.mesh.removeFromParent();
    }
    this.missiles = [];
    this.missileWarning = false;
    this.prevMissileWarning = false;
  }

  private updateBombs(dt: number): void {
    const camera = this.host.camera;
    for (let i = this.bombs.length - 1; i >= 0; i--) {
      const b = this.bombs[i];
      b.age += dt;
      b.speed = Math.min(310, b.speed + 240 * dt);
      const desired = this.v1.copy(b.target).sub(b.pos);
      const dist = desired.length();
      if (dist > 0.01) {
        desired.multiplyScalar(1 / dist);
        this.m1.lookAt(b.pos, this.v2.copy(b.pos).add(desired), WORLD_UP);
        this.q1.setFromRotationMatrix(this.m1);
        b.quat.rotateTowards(this.q1, 1.8 * dt);
      }
      const fwd = this.v2.set(0, 0, -1).applyQuaternion(b.quat);
      b.pos.addScaledVector(fwd, b.speed * dt);
      b.mesh.position.copy(b.pos);
      b.mesh.quaternion.copy(b.quat);
      b.trail.update(dt, this.v3.copy(b.pos).addScaledVector(fwd, -2.6), true, 0.8, camera);
      if (dist < 70 || b.age > 14) {
        this.onBombImpact(this.targetPoint ?? b.target);
        b.trail.dispose();
        b.mesh.removeFromParent();
        this.bombs.splice(i, 1);
      }
    }
  }

  private clearBombs(): void {
    for (const b of this.bombs) {
      b.trail.dispose();
      b.mesh.removeFromParent();
    }
    this.bombs = [];
  }

  private onBombImpact(point: THREE.Vector3): void {
    if (this.targetDestroyed) return;
    this.targetDestroyed = true;
    this.host.effects.spawnExplosion(point.clone().add(new THREE.Vector3(0, 4, 0)), 2.6);
    this.host.effects.spawnExplosion(point.clone().add(new THREE.Vector3(42, 8, 20)), 1.3);
    this.host.effects.spawnExplosion(point.clone().add(new THREE.Vector3(-36, 6, -24)), 1.2);
    const dist = this.host.player.position.distanceTo(point);
    this.host.audio.playExplosion(dist, 1.6);
    this.host.requestCameraShake(clamp(1.3 - dist / 1500, 0.15, 0.9));
    this.award(Math.round(800 * this.diffMult), 'TARGET DESTROYED');
    this.setObj('target', 'done');
    const targetObj = this.obj('target');
    if (targetObj) targetObj.progress = '';
    this.host.notify('DIRECT HIT — TARGET ANVIL DESTROYED');
    this.say('Rooster', 'Direct hit! Target is down. Now let us get out of here!');
    this.scheduleRadio('Cyclone', 'Good effect on target. Bandits launching from the north. Egress through the gate and get home.', 4.0);
    this.spawnStrikePursuers();
    this.setObj('survive', 'active');
    this.setObj('egress', 'active');
    if (this.exitGate) {
      this.activeGateIndex = this.exitGate.index;
      this.exitGate.group.visible = true;
    }
    this.refreshGateVisuals();
    this.updateNavTarget();
  }

  private killEnemy(e: AIJet, by: 'player' | 'wingman'): void {
    if (!e.alive) return;
    e.alive = false;
    const boomPos = e.pos.clone();
    this.host.effects.spawnExplosion(boomPos, 1.8);
    const dist = boomPos.distanceTo(this.host.player.position);
    this.host.audio.playExplosion(dist, 1.3);
    this.host.requestCameraShake(clamp(0.9 - dist / 1800, 0.05, 0.6));
    e.model.group.visible = false;
    this.award(Math.round((by === 'player' ? 480 : 320) * this.diffMult), by === 'player' ? 'AIR-TO-AIR KILL' : 'WINGMAN KILL');
    this.host.notify(by === 'player' ? `SPLASH ONE — ${e.callsign} DESTROYED` : `WINGMAN KILL — ${e.callsign} DOWN`);

    if (by === 'player') {
      const lines: Record<string, string[]> = {
        dogfight: ['Phoenix: Splash one! Beautiful shot, Maverick.', 'Phoenix: He is down! Keep your eyes on the others.', 'Phoenix: Good kill! Two more to go.'],
        strike: ['Rooster: Splash one! Nice shooting, Maverick.', 'Hangman: Did you see that? Even I am impressed.', 'Rooster: Bandit down. Keep turning!'],
      };
      const pool = lines[this.def.id] ?? ['Rooster: Splash one!'];
      this.say((this.def.id === 'dogfight' ? 'Phoenix' : this.rng.next() < 0.5 ? 'Rooster' : 'Hangman') as CharacterId, pool[Math.floor(this.rng.next() * pool.length)].replace(/^[A-Za-z]+: /, ''));
    } else if (this.def.id === 'strike') {
      const speakers: CharacterId[] = ['Rooster', 'Hangman'];
      const who = this.wingmen.find((w) => w.callsign === 'Rooster');
      this.say(this.rng.next() < 0.5 ? 'Rooster' : 'Hangman', this.rng.next() < 0.5 ? 'Splash one. That is how you cover a wingman.' : 'Bandit down. You are welcome.');
      void speakers;
      void who;
    }

    const remaining = this.aliveEnemies().length;
    if (this.def.id === 'dogfight') {
      this.updateKillsObjective();
      if (remaining === 0 && !this.allEnemiesDownHandled) {
        this.allEnemiesDownHandled = true;
        this.setObj('kills', 'done');
        this.setObj('rtb', 'active');
        this.scheduleRadio('Phoenix', 'All aggressors down. Great fight, Maverick. Form up and let us go home.', 0.8);
        this.scheduleRadio('Tower', 'Rhino flight, cleared to return. The ball is waiting for you.', 5.0);
        if (this.exitGate) {
          this.exitGate.group.visible = true;
          this.activeGateIndex = this.exitGate.index;
        }
        this.refreshGateVisuals();
        this.updateNavTarget();
      }
    } else if (this.def.id === 'strike') {
      if (remaining === 0) {
        this.setObj('survive', 'done');
      }
    }
    this.lockState = { kind: 'none', name: '', lockTargetName: '', progress: 0, locked: false, range: 0 };
    this.lockTargetAI = null;
    this.preferredEnemy = null;
    if (remaining === 0 && this.def.id === 'strike') this.say('Rooster', 'Skies are clear. Get through that egress gate, Maverick.');
    this.updateNavTarget();
  }

  private clearEnemies(): void {
    for (const e of this.enemies) {
      e.model.group.removeFromParent();
      disposeModel(e.model);
    }
    this.enemies.length = 0;
  }

  private damagePlayerIfNeeded(): void {
    // Reserved for future collisions; HP damage arrives from missiles / Game collisions.
  }

  // ==========================================================================
  // OBJECTIVES & NAVIGATION
  // ==========================================================================

  private obj(id: string): Objective {
    return this.objectives.find((o) => o.id === id) ?? this.objectives[0];
  }

  private setObj(id: string, status: ObjectiveStatus, progress?: string): void {
    const o = this.objectives.find((x) => x.id === id);
    if (!o) return;
    o.status = status;
    if (progress !== undefined) o.progress = progress;
  }

  private award(points: number, label?: string): void {
    if (points === 0) return;
    this.score += Math.round(points);
    this.host.addScore(Math.round(points), label);
  }

  private updateNavTarget(): void {
    const p = this.host.player;
    void p;
    if (this.stage !== 'flight' || this.completed) {
      this.navTarget = null;
      return;
    }
    if (this.def.id === 'free' || this.def.id === 'darkstar') {
      this.navTarget = null;
      return;
    }
    if (this.def.id === 'carrier') {
      if (this.obj('ocean')?.status === 'done' && this.obj('land')?.status !== 'done') {
        const c = this.host.carrier;
        this.navTarget = { pos: c.localToWorld(13.5, c.deckY + 75, 330), label: 'CARRIER APPROACH', kind: 'carrier' };
        return;
      }
      const g = this.gates[this.activeGateIndex];
      this.navTarget = g && !g.passed ? { pos: g.pos, label: g.label, kind: g.kind } : null;
      return;
    }
    if (this.def.id === 't_landing') {
      const c = this.host.carrier;
      this.navTarget = this.obj('trap')?.status === 'done' ? null : { pos: c.localToWorld(13.5, c.deckY + 60, 330), label: 'CARRIER APPROACH', kind: 'carrier' };
      return;
    }
    if (this.def.id === 'dogfight' && !this.allEnemiesDownHandled) {
      this.navTarget = null;
      return;
    }
    const g = this.gates[this.activeGateIndex];
    this.navTarget = g && !g.passed ? { pos: g.pos, label: g.label, kind: g.kind } : null;
  }

  private updateObjectivesPlay(dt: number): void {
    const p = this.host.player;
    const id = this.def.id;
    const mult = this.diffMult;

    // Formation objective (training day + formation training).
    if (id === 'training' || id === 't_formation') {
      const formObj = this.obj('form');
      if (formObj.status !== 'done') {
        const mav = this.wingmen.find((w) => w.callsign === 'Maverick');
        if (mav) {
          const d = mav.pos.distanceTo(p.position);
          const joinDist = this.difficulty() === 'recruit' ? 110 : this.difficulty() === 'ace' ? 68 : 88;
          if (d < joinDist && p.speed > 60) this.formHold += dt;
          else this.formHold = Math.max(0, this.formHold - dt * 1.5);
          formObj.progress = `RANGE ${Math.round(d)} m · HOLD ${Math.min(this.formHold, 4).toFixed(1)} / 4.0 s`;
          if (this.formHold >= 4) {
            this.setObj('form', 'done');
            this.award(Math.round(220 * mult), 'CLOSE FORMATION');
            this.host.notify('FORMATION ESTABLISHED');
            this.say('Maverick', 'That is a solid formation. Stay with me and fly the gates.');
          }
        }
      }
      if (id === 'training') {
        const hg = this.obj('highg');
        if (hg.status !== 'done') {
          if (p.gForce > 4.5 && p.speed > 80) this.highGHold += dt;
          else this.highGHold = Math.max(0, this.highGHold - dt * 2);
          hg.progress = `LOAD ${Math.max(0, p.gForce).toFixed(1)} G · HOLD ${Math.min(this.highGHold, 1.5).toFixed(1)} / 1.5 s`;
          if (this.highGHold >= 1.5) {
            this.setObj('highg', 'done');
            this.award(Math.round(280 * mult), 'HIGH-G TEST');
            this.host.notify('HIGH-G TEST COMPLETE');
            this.say('Maverick', 'There it is. Five G and still flying. Now fly the jet home.');
          }
        }
      }
    }

    if (id === 't_landing') {
      if (p.gearDown) {
        if (this.obj('gear').status !== 'done') {
          this.setObj('gear', 'done');
          this.host.notify('GEAR DOWN');
        }
      }
      if (p.hookDown) {
        if (this.obj('hook').status !== 'done') {
          this.setObj('hook', 'done');
          this.host.notify('TAILHOOK DOWN');
        }
      }
      if (!p.gearDown && this.obj('gear').status === 'done' && p.position.y > 150 && this.obj('trap').status !== 'done') {
        this.setObj('gear', 'active');
      }
      if (!p.hookDown && this.obj('hook').status === 'done' && p.position.y > 150 && this.obj('trap').status !== 'done') {
        this.setObj('hook', 'active');
      }
    }

    if (id === 'darkstar') {
      const mach = p.mach;
      if (this.obj('mach1').status !== 'done' && mach >= 1.0) {
        this.setObj('mach1', 'done');
        this.award(Math.round(160 * mult), 'MACH 1');
        this.host.notify('MACH 1.0 — SUPERSONIC');
        this.say('Rooster', 'Mach one! The shockwave is beautiful. Keep the burner lit.');
        this.saveCheckpoint();
      }
      if (this.obj('mach1').status === 'done' && this.obj('mach3').status !== 'done' && mach >= 3.0) {
        this.setObj('mach3', 'done');
        this.award(Math.round(260 * mult), 'MACH 3');
        this.host.notify('MACH 3.0 — TELEMETRY NOMINAL');
        this.say('Cyclone', 'Mach three. Airframe is holding. Do not get comfortable, Maverick.');
        this.saveCheckpoint();
      }
      if (this.obj('mach3').status === 'done' && this.obj('mach5').status !== 'done' && mach >= 5.0) {
        this.setObj('mach5', 'done');
        this.award(Math.round(360 * mult), 'MACH 5');
        this.host.notify('MACH 5.0 — EDGE OF THE ENVELOPE');
        this.say('Hangman', 'Mach five. Okay. I will admit it, that is fast.');
        this.saveCheckpoint();
      }
      const m6 = this.obj('mach6');
      if (this.obj('mach5').status === 'done' && m6.status !== 'done') {
        if (mach >= 6.0) this.machHold += dt;
        else this.machHold = Math.max(0, this.machHold - dt * 2.5);
        m6.progress = `MACH ${mach.toFixed(2)} · HOLD ${Math.min(this.machHold, 1.2).toFixed(1)} / 1.2 s`;
        if (this.machHold >= 1.2) {
          this.setObj('mach6', 'done');
          this.machHold = 1.2;
          this.award(Math.round(600 * mult), 'MACH 6');
          this.host.notify('MACH 6.0 — AIRFRAME LIMIT REACHED');
          this.say('Rooster', 'Maverick, you are at Mach six! The data is gold. Bring her down gently.');
          this.checkComplete();
        }
      }
      if (this.obj('mach5').status !== 'done') {
        const next = this.obj(this.obj('mach3').status === 'done' ? 'mach5' : this.obj('mach1').status === 'done' ? 'mach3' : 'mach1');
        next.progress = `MACH ${mach.toFixed(2)}`;
      }
    }

    if (id === 'strike') {
      const tgt = this.obj('target');
      if (!this.targetDestroyed && tgt.status !== 'done' && this.activeGateIndex !== this.targetGateIndex) {
        tgt.progress = 'REACH THE TARGET BASIN';
      }
      const corr = this.obj('corridor');
      if (corr.status !== 'done' && !corr.progress) {
        let maxGate = -1;
        for (const g of this.gates) if (g.passed && g.index < this.targetGateIndex) maxGate = Math.max(maxGate, g.index);
        corr.progress = `GATES ${Math.max(0, maxGate + 1)}/4`;
      }
    }
  }

  private checkComplete(): void {
    if (this.completed || this.def.kind === 'free') return;
    if (this.objectives.length === 0) return;
    if (!this.objectives.every((o) => o.optional || o.status === 'done')) return;
    this.completed = true;
    this.award(Math.round(450 * this.diffMult), 'MISSION COMPLETE');
    this.stage = 'complete';
    this.navTarget = null;
    this.host.audio.playRadioBlip();
    this.host.completeMission();
  }

  // ==========================================================================
  // RADIO
  // ==========================================================================

  private say(who: CharacterId, text: string): void {
    this.host.radio(who, text);
  }

  private scheduleRadio(who: CharacterId, text: string, delay: number): void {
    this.radioQueue.push({ who, text, delay });
    if (this.radioQueue.length > 16) this.radioQueue.shift();
  }

  private tickRadio(dt: number): void {
    if (this.radioCooldown > 0) this.radioCooldown -= dt;
    for (const item of this.radioQueue) item.delay -= dt;
    while (this.radioQueue.length && this.radioQueue[0].delay <= 0) {
      if (this.radioCooldown > 0) break;
      const item = this.radioQueue.shift()!;
      this.say(item.who, item.text);
      this.radioCooldown = 4.2;
      break;
    }
  }

  private updateChatter(dt: number): void {
    const p = this.host.player;
    const agl = p.position.y - terrainHeight(p.position.x, p.position.z);
    this.stallTimer = p.stalled ? this.stallTimer + dt : 0;
    this.lowAltCooldown = Math.max(0, this.lowAltCooldown - dt);

    if (p.stalled && this.stallTimer > 0.5 && this.stallTimer < 0.8 && this.radioCooldown <= 0) {
      this.say('Maverick', 'You are stalled. Nose down, power up, recover the wing.');
      this.radioCooldown = 4.5;
    }
    if ((this.def.id === 'canyon' || this.def.id === 'strike' || this.def.id === 't_gap') && agl < 42 && p.speed > 75 && this.lowAltCooldown <= 0) {
      this.lowAltCooldown = 7;
      this.say(this.def.id === 'strike' ? 'Hangman' : 'Rooster', 'Rocks! You are too low, Maverick. Climb!');
      this.radioCooldown = Math.max(this.radioCooldown, 0.5);
    }
    if (p.gForce > 7.5 && this.radioCooldown <= 0 && this.rng.next() < 0.02) {
      this.say('Maverick', 'Easy on the pull. The jet has a limit.');
    }
    if (p.health < 65 && !this.damageLineDone) {
      this.damageLineDone = true;
      this.say('Rooster', 'You are losing hydraulic pressure, Maverick. Get out of the fight.');
    }
    if (p.health > 70) this.damageLineDone = false;

    this.chatterTimer -= dt;
    if (this.chatterTimer > 0) return;
    this.chatterTimer = 12 + this.rng.next() * 7;
    if (this.radioCooldown > 0 || this.radioQueue.length > 0 || this.stage !== 'flight') return;

    const id = this.def.id;
    const alive = this.aliveEnemies().length;
    let line: [CharacterId, string] | null = null;
    const pick = <T>(arr: T[]): T => arr[Math.floor(this.rng.next() * arr.length)];

    if (id === 'training' || id === 't_formation') {
      const options: [CharacterId, string][] = [
        ['Maverick', 'Small corrections. Do not chase the slot.'],
        ['Hangman', 'Is that the best the stick can do? I could hold this with my eyes closed.'],
        ['Phoenix', 'Phoenix has your wing. Nice and steady.'],
        ['Rooster', 'I am with Maverick. Keep it smooth.'],
        ['Maverick', 'Watch your energy. Speed is life.'],
      ];
      line = pick(options);
    } else if (id === 'canyon' || id === 't_gap') {
      const options: [CharacterId, string][] = [
        ['Rooster', 'Stay inside the walls. Let the canyon come to you.'],
        ['Maverick', 'Do not fight the stick. Guide it.'],
        ['Hangman', 'I would have been through the gap already. Just saying.'],
        ['Rooster', 'Keep your eyes down the canyon, not on the nose.'],
        ['Maverick', 'Smooth hands. The mountain wins every argument.'],
      ];
      line = pick(options);
    } else if (id === 'strike') {
      const options: [CharacterId, string][] = [
        ['Rooster', 'Corridor is tight ahead. Stay low and fast.'],
        ['Hangman', 'I am counting on you to leave something for the rest of us.'],
        ['Cyclone', 'Radar is sweeping. Keep terrain between you and the site.'],
        ['Maverick', 'One pass. Breathe, aim, squeeze.'],
      ];
      line = pick(options);
    } else if (id === 'dogfight') {
      const options: [CharacterId, string][] = [
        ['Phoenix', alive > 1 ? 'Two more aggressors in the fight. Keep your speed up.' : 'Last one. He is trying to drag you into a turning fight.'],
        ['Bob', 'He is on your six, Maverick. Break hard!'],
        ['Maverick', 'Lose sight, lose the fight. Keep your head on a swivel.'],
        ['Phoenix', 'I have a shot. Keep him turning.'],
      ];
      line = pick(options);
    } else if (id === 'darkstar') {
      const options: [CharacterId, string][] = [
        ['Rooster', 'Telemetry is clean. Keep the nose steady.'],
        ['Cyclone', 'How is the engine temperature, Maverick?'],
        ['Hangman', 'That thing is still accelerating. I am impressed. Do not tell anyone I said that.'],
      ];
      line = pick(options);
    } else if (id === 'carrier') {
      const options: [CharacterId, string][] = [
        ['Warlock', 'Weather is clear all the way up the lane. Enjoy the view.'],
        ['Rooster', 'The boat looks small from up there, does it not?'],
        ['Maverick', 'I could do this all day.'],
      ];
      line = pick(options);
    }
    if (line) {
      this.say(line[0], line[1]);
      this.radioCooldown = 4.0;
    }
  }

  // ==========================================================================
  // MAIN UPDATE
  // ==========================================================================

  update(dt: number): void {
    this.tickRadio(dt);
    if (this.stage !== 'flight' || this.completed) {
      this.updateGateVisuals(0);
      if (this.stage === 'walk' || this.stage === 'startup' || this.stage === 'catapult') this.navTarget = null;
      return;
    }
    this.updateGateVisuals(dt);
    this.updateObjectivesPlay(dt);
    this.updateGapMeter();
    this.updateWingmen(dt);
    this.updateEnemies(dt);
    this.updateLock(dt);
    this.updateMissiles(dt);
    this.updateBombs(dt);
    this.updateGates();
    this.updateChatter(dt);
    this.updateNavTarget();
    if (this.completed) return;
    this.checkComplete();
  }

  // ==========================================================================
  // CLEANUP
  // ==========================================================================

  disposeModelHelper(model: AircraftModel): void {
    disposeModel(model);
  }

  destroy(): void {
    this.clearMissiles();
    this.clearBombs();
    this.clearEnemies();
    for (const w of this.wingmen) {
      w.model.group.removeFromParent();
      disposeModel(w.model);
    }
    this.wingmen.length = 0;
    for (const g of this.gates) {
      g.group.traverse((o) => {
        const mesh = o as THREE.Mesh;
        if (mesh.isMesh) {
          mesh.geometry.dispose();
          const mat = mesh.material as THREE.Material | THREE.Material[];
          if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
          else mat.dispose();
        }
      });
    }
    this.gates.length = 0;
    this.group.removeFromParent();
    this.group.clear();
    this.completed = true;
    this.radioQueue = [];
  }

  private difficulty() {
    return this.host.difficulty;
  }
}

function disposeModel(model: AircraftModel): void {
  model.group.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[];
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat.dispose();
    }
  });
}

