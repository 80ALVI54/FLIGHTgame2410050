import * as THREE from 'three';
import { createAircraftModel, setAircraftShade, updateModelEffects, type AircraftModel } from './aircraft/models';
import { FlightModel } from './aircraft/physics';
import { AIRCRAFT_SPECS, isAircraftId, type AircraftId } from './aircraft/specs';
import type { AudioSystem } from './audio/audio';
import { Input, type FlightControls } from './core/input';
import { clamp, damp, DEG, lerp } from './core/math';
import { loadSettings, qualityParams, saveSettings, type Quality, type Settings } from './core/settings';
import { Effects } from './effects/effects';
import { CrepuscularRays, type PostParams } from './effects/crepuscular';
import { MissionRunner } from './gameplay/mission-runner';
import { CHARACTERS, FREE_FLIGHT_MISSION, FREE_LOCATIONS, type FreeLocation, type MissionDef } from './gameplay/missions';
import type { CharacterId, Difficulty, MissionHost, MissionResult } from './gameplay/types';
import type { HUD } from './ui/hud';
import { Carrier, HANGAR_BAY } from './world/carrier';
import { City, cityHalfExtent } from './world/city';
import { ENV_PRESETS, SkySystem } from './world/sky';
import { duskAt } from './world/atmosphere';
import { MountainForest } from './world/forest';
import { loadGeographicTerrain, loadSatelliteMap } from './world/geodata';
import { GeographicFeatureStream } from './world/geofeatures';
import { SunShade } from './world/sunshade';
import { buildErosion, createOcean, setCorridorTerrainEnabled, Terrain, terrainHeight, CITY, type ErosionField, type Ocean } from './world/terrain';

export interface GameCallbacks {
  onMissionStart?: () => void;
  onComplete?: (result: MissionResult) => void;
  onFail?: (result: MissionResult) => void;
  onPause?: (paused: boolean) => void;
}

export type CameraMode = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
const CAMERA_ORDER: CameraMode[] = [0, 1, 2, 3, 4, 5, 6, 7];
export const CAMERA_NAMES = ['COCKPIT', 'HUD CAMERA', 'CHASE', 'CINEMATIC', 'SIDE', 'REAR ENGINE', 'GROUND TRACK', 'SLOW-MO REPLAY'];

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

/**
 * Game shell: owns the renderer, world systems, player, cameras, pause/result
 * flow and the aircraft viewer. Implements MissionHost so mission code can
 * talk to it without importing the shell.
 */
export class Game implements MissionHost {
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  player!: FlightModel;
  playerModel!: AircraftModel;
  runner: MissionRunner | null = null;
  missionDef: MissionDef = FREE_FLIGHT_MISSION;
  difficulty: Difficulty = 'veteran';
  state: 'menu' | 'playing' | 'paused' | 'complete' | 'failed' = 'menu';
  settings: Settings;
  quality: Quality;
  callbacks: GameCallbacks = {};
  score = 0;

  // World systems (created in initWorld for the heavy parts).
  readonly sky: SkySystem;
  readonly ocean: Ocean;
  readonly carrier: Carrier;
  readonly effects: Effects;
  readonly crepuscular: CrepuscularRays;
  readonly shade = new SunShade();
  readonly audio: AudioSystem;
  readonly hud: HUD;
  readonly input: Input;
  terrain!: Terrain;
  private satelliteMap: Awaited<ReturnType<typeof loadSatelliteMap>> | null = null;
  city!: City;
  geographicFeatures: GeographicFeatureStream | null = null;
  forest: MountainForest | null = null;
  erosion!: { canyon: ErosionField; strike: ErosionField };

  // Runtime state.
  elapsed = 0;
  agl = 0;
  slowmo = false;
  timeScale = 1;
  cameraMode: CameraMode = 2;
  prevCameraMode: CameraMode = 2;
  private time = 0;
  private lastFrame = performance.now();
  private shake = 0;
  private fpsAccum = 0;
  private fpsFrames = 0;
  public fps = 60;
  // Adaptive render resolution: drops when the frame rate is low so the jet
  // stays responsive on slower GPUs, and recovers when there is headroom.
  private renderScale = 1;
  private perfCeiling = 1;
  private perfCooldown = 0;

  // Input / controls.
  private controls: FlightControls = { pitch: 0, roll: 0, yaw: 0, throttleUp: false, throttleDown: false, afterburner: false, brake: false };
  private releasingLock = false;
  private moonKey = 0;

  // Camera state.
  private camPos = new THREE.Vector3(0, 3000, 0);
  private camQuat = new THREE.Quaternion();
  private camUp = new THREE.Vector3(0, 1, 0);
  private cameraTargetQuat = new THREE.Quaternion();
  private cameraLevelQuat = new THREE.Quaternion();
  private cameraRelativeQuat = new THREE.Quaternion();
  private cameraBankQuat = new THREE.Quaternion();
  private cameraBasis = new THREE.Matrix4();
  private cameraForward = new THREE.Vector3();
  private cameraRight = new THREE.Vector3();
  private cameraLevelUp = new THREE.Vector3();
  private cameraBack = new THREE.Vector3();
  private cameraUp = new THREE.Vector3();
  private cameraRollAxis = new THREE.Vector3(0, 0, 1);
  private cameraRoll = 0;
  private snapCamera = true;
  private groundStation: THREE.Vector3 | null = null;
  private tmpA = new THREE.Vector3();
  private tmpB = new THREE.Vector3();
  private tmpC = new THREE.Vector3();
  private tmpQ = new THREE.Quaternion();

  // Carrier mission flow.
  private walk = { x: 0, z: 0, yaw: 0, pitch: -0.04, bob: 0 };
  private engineStarting = false;
  private engineStartTimer = 0;
  private catapultMoving = false;
  private catapultTime = 0;
  private abuild = 0;
  private arresting = false;
  private arrestDone = false;
  private actionPrompt: HTMLDivElement;
  private toastEl: HTMLDivElement;
  private toastTimer = 0;

  // Attract mode.
  readonly attractPos = new THREE.Vector3(9800, 2560, -5000);
  private attractModel: AircraftModel | null = null;
  private attractT = 0;
  private menuMode: 'attract' | 'aircraft' = 'attract';

  // Aircraft preview.
  private previewScene = new THREE.Scene();
  private previewCamera = new THREE.PerspectiveCamera(34, 16 / 9, 0.1, 500);
  private previewModel: AircraftModel | null = null;
  private previewYaw = 0.6;
  private previewYawTarget = 0.6;
  private previewPitch = 0.0;
  private previewPitchTarget = 0.0;
  private previewDragging = false;
  private previewLastX = 0;
  private previewLastY = 0;
  private previewPedestal: THREE.Mesh;
  private previewRing: THREE.Mesh;
  private previewLights: THREE.Object3D[] = [];

  private canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private vw = window.innerWidth;
  private vh = window.innerHeight;
  private lastMach = 0;
  lastResult: MissionResult | null = null;

  constructor(canvas: HTMLCanvasElement, hud: HUD, audio: AudioSystem) {
    this.canvas = canvas;
    this.hud = hud;
    this.audio = audio;
    this.settings = loadSettings();
    this.quality = this.settings.quality;
    const qp = qualityParams(this.quality);
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: qp.antialias, powerPreference: 'high-performance', alpha: false });
    this.applyRenderScale();
    this.renderer.shadowMap.enabled = qp.shadow > 0;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    // Tone mapping and exposure happen at the end of the atmosphere pass.
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.setClearColor(0x060a10, 1);

    this.camera = new THREE.PerspectiveCamera(62, this.vw / this.vh, 0.25, 280000);
    this.scene.add(this.camera);

    this.sky = new SkySystem(this.scene, this.renderer, this.quality);
    this.ocean = createOcean(this.scene);
    setAircraftShade(this.shade);
    this.carrier = new Carrier();
    this.scene.add(this.carrier.group);
    this.effects = new Effects(this.scene, this.sky, this.renderer);
    this.crepuscular = new CrepuscularRays();

    this.actionPrompt = document.getElementById('action-prompt') as HTMLDivElement;
    this.toastEl = document.getElementById('toast') as HTMLDivElement;

    this.input = new Input(canvas, {
      getInvertPitch: () => this.settings.invertPitch,
      getSensitivity: () => this.settings.sensitivity,
    });
    this.input.onLockLost = () => this.handleLockLost();

    this.bindGlobalEvents();
    this.setupPreviewScene();
    this.previewPedestal = new THREE.Mesh(
      new THREE.CircleGeometry(14, 64).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x121b25, roughness: 0.32, metalness: 0.65, envMapIntensity: 0.8 }),
    );
    this.previewScene.add(this.previewPedestal);
    this.previewRing = new THREE.Mesh(new THREE.TorusGeometry(13.6, 0.05, 8, 96).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xff6a1a, toneMapped: false }));
    this.previewScene.add(this.previewRing);

    this.setMenuMode('attract');
    requestAnimationFrame((t) => this.loop(t));
    void nextFrame;
  }

  // ==========================================================================
  // WORLD INITIALISATION
  // ==========================================================================

  async initWorld(progress: (status: string, pct: number) => void): Promise<void> {
    progress('LOADING COX’S BAZAR–CHATTOGRAM TERRAIN & SENTINEL-2 SURFACE DATA', 5);
    await nextFrame();
    const [, satelliteMap] = await Promise.all([loadGeographicTerrain(), loadSatelliteMap(this.renderer.capabilities.maxTextureSize)]);
    this.satelliteMap = satelliteMap;
    const qp = qualityParams(this.quality);
    progress('CUTTING RIVER CHANNELS · HYDRAULIC EROSION', 14);
    await nextFrame();
    this.erosion = buildErosion(qp.baseSpacing <= 14 ? 22000 : 14000);
    progress('BUILDING RIVER-CUT TERRAIN CLIPMAPS', 42);
    await nextFrame();
    this.terrain = new Terrain(this.scene, this.quality, this.erosion);
    this.forest = new MountainForest(this.scene, this.shade);
    progress('GENERATING STREETS & TOWERS · WAVE FUNCTION COLLAPSE', 64);
    await nextFrame();
    this.city = new City(qp.cityGrid, this.shade);
    this.scene.add(this.city.group);
    this.geographicFeatures = await GeographicFeatureStream.create(
      this.scene,
      (message) => this.notify(message),
      this.city.material,
      cityHalfExtent(qp.cityGrid),
    );
    progress('DRAWING INTERIOR ROOMS & LIGHTING THE DECK', 82);
    await nextFrame();
    this.applyEnvShaders();
    this.enterMenuInternal(true);
    progress('READY ON THE CATAPULT', 100);
    await nextFrame();
  }

  private bindShade(uniforms: Record<string, THREE.IUniform>): void {
    if (!uniforms) return;
    if (uniforms.uShadeTex) uniforms.uShadeTex = this.shade.uniforms.uShadeTex;
    if (uniforms.uShadeRect) uniforms.uShadeRect = this.shade.uniforms.uShadeRect;
    if (uniforms.uShadeStrength) uniforms.uShadeStrength = this.shade.uniforms.uShadeStrength;
  }

  private applyEnvShaders(): void {
    if (this.terrain) {
      this.sky.applyTo(this.terrain.material.uniforms);
      this.bindShade(this.terrain.material.uniforms);
      if (this.satelliteMap) {
        this.terrain.material.uniforms.uSatelliteMap.value = this.satelliteMap.texture;
        (this.terrain.material.uniforms.uSatelliteRect.value as THREE.Vector4).copy(this.satelliteMap.worldRect);
      }
    }
    this.sky.applyTo(this.ocean.material.uniforms);
    this.bindShade(this.ocean.material.uniforms);
    if (this.city) this.city.syncSky(this.sky);
    if (this.previewScene) this.previewScene.environment = this.scene.environment;
  }

  setEnvironment(key: string): void {
    const preset = ENV_PRESETS[key] ?? ENV_PRESETS.training;
    this.sky.setEnvironment(preset);
    this.applyEnvShaders();
    this.shade.setStrength(this.sky.shade);
    const c = this.state === 'menu' ? this.attractPos : this.player ? this.player.position : this.camera.position;
    this.shade.markDirty(c.x, c.z, this.sky.sunDir);
    this.shade.completeNow();
  }

  /** Atmosphere parameters for the post pass (sky, fog, shade, exposure). */
  private postParams(camera: THREE.Camera): PostParams {
    return {
      sunDir: this.sky.sunDir,
      sunColor: this.sky.colors.sun,
      skyLut: this.sky.atmo.texture,
      shadeTex: this.shade.texture,
      shadeRect: this.shade.uniforms.uShadeRect.value,
      shadeStrength: this.shade.uniforms.uShadeStrength.value,
      exposure: this.sky.exposure,
      mist: this.sky.mist,
      dusk: 1,
      duskSky: duskAt(camera.position.x, camera.position.z),
      rayStrength: this.sky.rayStrength,
      aerial: 1,
    };
  }

  /** Render the world through the atmosphere pass (aerial perspective, beams, exposure). */
  private renderScene(): void {
    this.crepuscular.render(this.scene, this.camera, this.postParams(this.camera), this.renderer);
  }

  /** Hangar viewer: same filmic finishing, no fog and no sun beams. */
  private renderHangarPreview(): void {
    const p = this.postParams(this.previewCamera);
    p.aerial = 0;
    p.mist = 0;
    p.rayStrength = 0;
    p.dusk = 0;
    p.duskSky = 0;
    p.exposure = 1.0;
    this.crepuscular.render(this.previewScene, this.previewCamera, p, this.renderer);
  }

  // ==========================================================================
  // EVENT WIRING
  // ==========================================================================

  private bindGlobalEvents(): void {
    window.addEventListener('resize', () => {
      this.vw = window.innerWidth;
      this.vh = window.innerHeight;
      this.renderer.setSize(this.vw, this.vh, false);
      this.camera.aspect = this.vw / this.vh;
      this.camera.updateProjectionMatrix();
      this.previewCamera.aspect = Math.max(0.5, this.vw / this.vh);
      this.previewCamera.updateProjectionMatrix();
    });

    window.addEventListener('keydown', (e) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.code === 'KeyP' || (e.code === 'Escape' && !this.input.mouseLocked)) {
        if (this.state === 'playing') {
          e.preventDefault();
          this.pause();
        } else if (this.state === 'paused') {
          e.preventDefault();
          this.resume();
        }
      }
    });

    document.addEventListener('visibilitychange', () => {
      if (document.hidden && this.state === 'playing') this.pause();
    });

    // Aircraft viewer drag-to-rotate.
    this.canvas.addEventListener('pointerdown', (e) => {
      if (this.state === 'menu' && this.menuMode === 'aircraft' && e.button === 0) {
        this.previewDragging = true;
        this.previewLastX = e.clientX;
        this.previewLastY = e.clientY;
      }
    });
    window.addEventListener('pointermove', (e) => {
      if (!this.previewDragging) return;
      const dx = e.clientX - this.previewLastX;
      const dy = e.clientY - this.previewLastY;
      this.previewLastX = e.clientX;
      this.previewLastY = e.clientY;
      this.previewYawTarget += dx * 0.008;
      this.previewPitchTarget = clamp(this.previewPitchTarget + dy * 0.004, -0.22, 0.34);
    });
    window.addEventListener('pointerup', () => {
      this.previewDragging = false;
    });

    // First gesture starts the synthesized audio engine.
    const kick = () => {
      this.audio.init(this.settings);
      window.removeEventListener('pointerdown', kick);
      window.removeEventListener('keydown', kick);
    };
    window.addEventListener('pointerdown', kick);
    window.addEventListener('keydown', kick);
  }

  private handleLockLost(): void {
    if (this.releasingLock) {
      this.releasingLock = false;
      return;
    }
    if (this.state === 'playing' && this.runner?.stage === 'flight') this.pause();
  }

  // ==========================================================================
  // MENU / ATTRACT / PREVIEW
  // ==========================================================================

  enterMenu(): void {
    if (this.state === 'playing' || this.state === 'paused') this.audio.suspendSpeech();
    this.enterMenuInternal(false);
  }

  private enterMenuInternal(initial: boolean): void {
    this.state = 'menu';
    this.menuMode = 'attract';
    this.input.lockEnabled = false;
    this.releasingLock = false;
    this.input.releaseLock();
    this.input.clearPressed();
    this.input.clearKeys();
    if (this.runner) {
      this.runner.destroy();
      this.runner = null;
    }
    if (this.playerModel) this.playerModel.group.visible = false;
    this.hud.show(false);
    this.hud.setWalk(false);
    this.setActionPrompt(null);
    this.effects.reset();
    this.setEnvironment('menu');
    this.ensureAttractModel();
    this.attractT = 0;
    this.slowmo = false;
    this.timeScale = 1;
    this.cameraMode = 2;
    this.snapCamera = true;
    this.audio.setMusicMode('menu');
    this.updateAttract(0);
    if (this.terrain) {
      const focus = this.camera.position;
      this.terrain.prime(focus.x, focus.z);
    }
    if (initial) {
      this.audio.init(this.settings);
    }
  }

  private ensureAttractModel(): void {
    if (!this.attractModel) {
      this.attractModel = createAircraftModel('fa18e', { livery: 0x8d98a3, accent: 0xff6a1a });
      this.attractModel.gear.visible = false;
      this.scene.add(this.attractModel.group);
    }
    this.attractModel.group.visible = true;
  }

  setMenuMode(mode: 'attract' | 'aircraft'): void {
    this.menuMode = mode;
    if (mode === 'aircraft') {
      const id: AircraftId = isAircraftId(this.settings.aircraft) ? this.settings.aircraft : 'fa18e';
      this.setPreviewAircraft(id);
    }
  }

  private setupPreviewScene(): void {
    this.previewScene.background = new THREE.Color(0x08111a);
    this.previewScene.fog = new THREE.FogExp2(0x0a1520, 0.008);
    const hemi = new THREE.HemisphereLight(0xa9c8ff, 0x1a1612, 0.75);
    const key = new THREE.DirectionalLight(0xffe0bc, 3.2);
    key.position.set(-7, 9, 7);
    const fill = new THREE.DirectionalLight(0x6fa9ff, 2.1);
    fill.position.set(8, 4, 3);
    const rim = new THREE.DirectionalLight(0xff7b2e, 2.4);
    rim.position.set(2, 3, -8);
    this.previewScene.add(hemi, key, fill, rim);
    this.previewLights.push(hemi, key, fill, rim);
  }

  private setPreviewAircraft(id: AircraftId): void {
    if (this.previewModel && this.previewModel.id === id) return;
    if (this.previewModel) {
      disposeObject(this.previewModel.group);
      this.previewScene.remove(this.previewModel.group);
    }
    const spec = AIRCRAFT_SPECS[id];
    const model = createAircraftModel(id);
    model.gear.visible = true;
    model.group.position.set(0, 0, 0);
    this.previewScene.add(model.group);
    this.previewModel = model;
    const pedestalY = -spec.gearClearance - 0.08;
    this.previewPedestal.position.y = pedestalY;
    const scale = spec.id === 'darkstar' ? 1.25 : 1.0;
    this.previewPedestal.scale.setScalar(scale);
    this.previewRing.position.y = pedestalY + 0.02;
    this.previewRing.scale.setScalar(scale);
    this.previewYawTarget = 0.7;
    this.previewYaw = 0.7;
    this.previewPitchTarget = 0.06;
    this.previewPitch = 0.06;
    this.previewModel.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        m.castShadow = false;
        m.receiveShadow = false;
      }
    });
    this.previewScene.environment = this.scene.environment;
    this.updatePreview(0);
  }

  private updatePreview(dt: number): void {
    if (!this.previewModel) return;
    const id: AircraftId = isAircraftId(this.settings.aircraft) ? this.settings.aircraft : 'fa18e';
    if (this.previewModel.id !== id) this.setPreviewAircraft(id);
    if (!this.previewDragging) this.previewYawTarget += dt * 0.22;
    this.previewYaw = damp(this.previewYaw, this.previewYawTarget, 5, dt);
    this.previewPitch = damp(this.previewPitch, this.previewPitchTarget, 5, dt);
    if (this.previewModel) {
      this.previewModel.group.rotation.set(this.previewPitch, this.previewYaw, Math.sin(this.time * 0.4) * 0.015);
    }
    const spec = AIRCRAFT_SPECS[id];
    const aspect = Math.max(0.5, this.vw / this.vh);
    const dist = spec.id === 'darkstar' ? 44 : spec.id === 'f14' ? 29 : 26;
    const camY = spec.gearClearance + (spec.id === 'darkstar' ? 8.0 : 4.6);
    this.previewCamera.position.set(0, camY, dist);
    this.previewCamera.lookAt(-2.05 * aspect, 0.2, 0);
    this.previewCamera.fov = 34;
    this.previewCamera.updateProjectionMatrix();
    this.previewScene.environment = this.scene.environment;
    this.renderHangarPreview();
  }

  private updateAttract(dt: number): void {
    if (!this.terrain) return;
    this.attractT += dt;
    const t = this.attractT;
    const cx = 6800;
    const cz = -5200;
    const rx = 2500;
    const rz = 3800;
    const a = t * 0.052;
    const pos = this.attractPos;
    pos.set(cx + Math.cos(a) * rx, 2640 + Math.sin(t * 0.17) * 150, cz + Math.sin(a) * rz);
    // Future point for heading.
    const a2 = a + 0.02;
    const nx = cx + Math.cos(a2) * rx;
    const nz = cz + Math.sin(a2) * rz;
    const ny = 2640 + Math.sin((t + 0.3) * 0.17) * 150;
    const dir = this.tmpA.set(nx - pos.x, ny - pos.y, nz - pos.z).normalize();
    const right = this.tmpB.crossVectors(dir, new THREE.Vector3(0, 1, 0)).normalize();
    const up = this.tmpC.crossVectors(right, dir).normalize();
    const m = new THREE.Matrix4().makeBasis(right, up, dir.clone().negate());
    this.tmpQ.setFromRotationMatrix(m);
    // Bank into the left-hand orbit.
    const bank = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), 0.5);
    this.tmpQ.multiply(bank);
    if (this.attractModel) {
      this.attractModel.group.position.copy(pos);
      this.attractModel.group.quaternion.copy(this.tmpQ);
      this.attractModel.group.visible = true;
      updateModelEffects(this.attractModel, 0.32 + 0.1 * Math.sin(t * 0.6), 1, 0);
    }
    // Cinematic camera slowly orbiting the aircraft.
    const orbit = t * 0.09 + 0.6;
    const localCam = new THREE.Vector3(Math.sin(orbit) * 17, 2.0 + Math.sin(t * 0.13) * 2.2, Math.cos(orbit) * 19);
    localCam.applyQuaternion(this.tmpQ);
    this.camera.position.copy(pos).add(localCam);
    const minY = Math.max(0, terrainHeight(this.camera.position.x, this.camera.position.z)) + 12;
    if (this.camera.position.y < minY) this.camera.position.y = minY;
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(pos.x, pos.y + 0.5, pos.z);
    if (Math.abs(this.camera.fov - 50) > 0.01) {
      this.camera.fov = 50;
      this.camera.updateProjectionMatrix();
    }
    this.sky.update(dt, this.camera, pos);
    this.sky.applyTo(this.terrain.material.uniforms);
    this.sky.applyTo(this.ocean.material.uniforms);
    this.city?.syncSky(this.sky);
    this.shade.setStrength(this.sky.shade);
    this.shade.markDirty(pos.x, pos.z, this.sky.sunDir);
    this.shade.update();
    this.carrier.update(dt, t);
    const camGround = terrainHeight(this.camera.position.x, this.camera.position.z);
    this.terrain.update(this.camera.position.x, this.camera.position.z, qualityParams(this.quality).budget, Math.max(0, this.camera.position.y - camGround));
    this.geographicFeatures?.update(this.camera.position.x, this.camera.position.z);
  }

  // ==========================================================================
  // MISSION START / END
  // ==========================================================================

  startMission(_missionId: string, opts: { difficulty?: Difficulty; aircraft?: string; freeLocation?: FreeLocation } = {}): void {
    // The game is free roaming only: every launch uses the single Free Flight map.
    const def = FREE_FLIGHT_MISSION;
    this.audio.init(this.settings);
    this.audio.applySettings(this.settings);
    // Clean up a previous flight.
    if (this.runner) {
      this.runner.destroy();
      this.runner = null;
    }
    this.effects.reset();
    this.audio.suspendSpeech();
    this.hud.clearRadio();
    if (this.toastTimer) {
      window.clearTimeout(this.toastTimer);
      this.toastTimer = 0;
    }
    this.toastEl.classList.remove('show');
    this.toastEl.textContent = '';
    if (this.playerModel) {
      disposeObject(this.playerModel.group);
      this.scene.remove(this.playerModel.group);
    }
    if (this.attractModel) this.attractModel.group.visible = false;

    this.missionDef = def;
    this.difficulty = opts.difficulty ?? 'veteran';
    this.score = 0;
    const loc = def.kind === 'free' ? opts.freeLocation ?? FREE_LOCATIONS[0] : undefined;
    if (setCorridorTerrainEnabled(loc?.id === 'canyon')) this.terrain.clearBlocks();
    // Free Flight is one map with one sky; missions keep their own time of day.
    const envKey = def.kind === 'free' ? 'world' : def.env;
    this.setEnvironment(envKey);

    // Resolve airframe.
    let id: AircraftId;
    if (def.aircraft === 'select') {
      const want = opts.aircraft ?? this.settings.aircraft;
      id = isAircraftId(want) ? want : 'fa18e';
      if (id === 'darkstar' && def.id !== 'free') id = 'fa18e';
    } else {
      id = def.aircraft;
    }
    if (def.kind === 'free' && opts.aircraft && isAircraftId(opts.aircraft)) id = opts.aircraft;
    const spec = AIRCRAFT_SPECS[id];

    this.player = new FlightModel(spec);
    this.playerModel = createAircraftModel(id);
    this.scene.add(this.playerModel.group);
    this.playerModel.gear.visible = false;

    this.state = 'playing';
    this.stage='';
    this.elapsed = 0;
    this.slowmo = false;
    this.timeScale = 1;
    this.cameraMode = 2;
    this.prevCameraMode = 2;
    this.snapCamera = true;
    this.shake = 0;
    this.arresting = false;
    this.arrestDone = false;
    this.engineStarting = false;
    this.engineStartTimer = 0;
    this.catapultMoving = false;
    this.catapultTime = 0;
    this.abuild = 0;
    this.groundStation = null;
    this.lastMach = 0;
    this.controls = { pitch: 0, roll: 0, yaw: 0, throttleUp: false, throttleDown: false, afterburner: false, brake: false };

    this.runner = new MissionRunner(def, this, { freeLocation: loc });
    this.input.clearKeys();
    this.input.clearPressed();
    this.input.lockEnabled = true;
    this.releasingLock = false;
    this.lastFrame = performance.now();
    this.audio.setMusicMode('mission');

    if (def.id === 'carrier') {
      this.enterWalk();
    } else {
      this.hud.setWalk(false);
      this.hud.show(true);
      this.hud.setCockpit(false);
      this.hud.setMissionTitle(`${def.index} · ${def.title}`, 0);
      this.setActionPrompt(null);
      this.resetCameraForPlayer();
      this.terrain.prime(this.player.position.x, this.player.position.z);
      this.shade.markDirty(this.player.position.x, this.player.position.z, this.sky.sunDir);
      this.shade.completeNow();
    }
    this.callbacks.onMissionStart?.();
  }

  private enterWalk(): void {
    this.walk.x = this.carrier.hangarStart.x;
    this.walk.z = this.carrier.hangarStart.z;
    this.walk.yaw = 0;
    this.walk.pitch = -0.04;
    this.walk.bob = 0;
    this.hud.show(false);
    this.hud.setCockpit(false);
    this.hud.setWalk(true, 'Walk through the hangar bay toward the open deck. Your Rhino waits on Cat One.', 'Follow the yellow line. Hold <kbd>SHIFT</kbd> to jog. Drag or click to look around.');
    this.setActionPrompt(null);
    this.terrain.prime(this.carrier.position.x, this.carrier.position.z);
    this.shade.markDirty(this.carrier.position.x, this.carrier.position.z, this.sky.sunDir);
    this.shade.completeNow();
    this.placePlayerModelOnDeck();
    this.updateWalkCamera(0);
  }

  private placePlayerModelOnDeck(): void {
    if (!this.playerModel) return;
    this.playerModel.group.position.copy(this.player.position);
    this.playerModel.group.quaternion.copy(this.player.quaternion);
    this.playerModel.gear.visible = true;
    this.playerModel.group.visible = true;
    updateModelEffects(this.playerModel, 0, 0, 0);
  }

  private resetCameraForPlayer(): void {
    const p = this.player;
    const spec = p.spec;
    this.cameraMode = 2;
    this.prevCameraMode = 2;
    this.snapCamera = true;
    this.groundStation = null;
    this.camPos.copy(p.position);
    const off = new THREE.Vector3(spec.chase.x, spec.chase.y, spec.chase.z).applyQuaternion(p.quaternion);
    this.camPos.copy(p.position).add(off);
    this.updateCameraFlight(0);
  }

  private buildResult(success: boolean, reason?: string): MissionResult {
    const runner = this.runner!;
    return {
      missionId: runner.def.id,
      title: runner.def.title,
      success,
      reason,
      score: runner.score,
      time: runner.missionTime,
      maxG: this.player.maxG,
      maxMach: this.player.maxMach,
      difficulty: this.difficulty,
      aircraftId: this.player.spec.id,
      checkpointAvailable: runner.checkpointAvailable,
    };
  }

  completeMission(): void {
    if (this.state !== 'playing' || !this.runner) return;
    this.state = 'complete';
    this.input.lockEnabled = false;
    this.releasePointerForOverlay();
    const result = this.buildResult(true);
    this.lastResult = result;
    this.audio.setMusicMode('menu');
    this.audio.suspendSpeech();
    this.callbacks.onComplete?.(result);
  }

  failMission(reason: string): void {
    if (this.state !== 'playing' || !this.runner) return;
    this.state = 'failed';
    this.input.lockEnabled = false;
    this.releasePointerForOverlay();
    if (this.player) {
      this.effects.spawnExplosion(this.player.position.clone(), 1.8);
      this.audio.playExplosion(20, 1.4);
    }
    const result = this.buildResult(false, reason);
    this.lastResult = result;
    this.audio.setMusicMode('silent');
    this.audio.suspendSpeech();
    this.callbacks.onFail?.(result);
  }

  private crash(reason: string): void {
    if (this.player.invulnerable) return;
    this.failMission(reason);
  }

  private releasePointerForOverlay(): void {
    if (this.input.mouseLocked) this.releasingLock = true;
    this.input.releaseLock();
  }

  loadCheckpoint(): boolean {
    if (!this.runner) return false;
    if (!this.runner.restoreCheckpoint()) return false;
    this.audio.init(this.settings);
    this.audio.applySettings(this.settings);
    this.audio.setMusicMode('mission');
    this.state = 'playing';
    this.stage = 'flight';
    this.hud.show(true);
    this.hud.setWalk(false);
    this.hud.setCockpit(false);
    this.setActionPrompt(null);
    this.input.clearKeys();
    this.input.clearPressed();
    this.input.lockEnabled = true;
    this.releasingLock = false;
    this.slowmo = false;
    this.timeScale = 1;
    this.arresting = false;
    this.arrestDone = false;
    this.catapultMoving = false;
    this.engineStarting = false;
    this.shake = 0.5;
    this.lastMach = this.player.mach;
    this.groundStation = null;
    this.terrain.prime(this.player.position.x, this.player.position.z);
    this.resetCameraForPlayer();
    this.lastFrame = performance.now();
    return true;
  }

  pause(): void {
    if (this.state !== 'playing') return;
    this.state = 'paused';
    this.audio.suspendSpeech();
    this.audio.update(0.02, { active: false, engineOn: false, rpm: 0, throttle: 0, ab: 0, speed: 0, stalled: false, onGround: true, damage: 0 });
    if (this.input.mouseLocked) {
      this.releasingLock = true;
      this.input.releaseLock();
    }
    this.input.lockEnabled = false;
    this.input.clearKeys();
    this.callbacks.onPause?.(true);
  }

  resume(): void {
    if (this.state !== 'paused') return;
    this.state = 'playing';
    this.input.clearPressed();
    this.input.clearKeys();
    this.input.lockEnabled = true;
    this.releasingLock = false;
    this.lastFrame = performance.now();
    this.callbacks.onPause?.(false);
  }

  // ==========================================================================
  // MISSION HOST METHODS
  // ==========================================================================

  radio(who: CharacterId, text: string): void {
    this.hud.radio(who, text);
    this.audio.playRadioBlip();
    const c = CHARACTERS[who];
    if (this.runner?.stage === 'walk') this.notify(`[${c ? c.callsign : who}] ${text}`);
    this.audio.speak(c ? c.callsign : who, text);
  }

  notify(text: string): void {
    if (!this.toastEl) return;
    this.toastEl.textContent = text;
    this.toastEl.classList.add('show');
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove('show'), 2400);
  }

  addScore(points: number, label?: string): void {
    void points;
    void label;
    // runner.score is the authoritative mission score; the HUD reads it directly.
  }

  requestCameraShake(amount: number): void {
    this.shake = clamp(this.shake + amount, 0, 1.6);
  }

  currentMissionId(): string {
    return this.runner?.def.id ?? this.missionDef.id;
  }

  setActionPrompt(html: string | null): void {
    if (!html) {
      this.actionPrompt.classList.add('hidden');
      this.actionPrompt.innerHTML = '';
    } else {
      this.actionPrompt.classList.remove('hidden');
      this.actionPrompt.innerHTML = html;
    }
  }

  /** Public helper for the HUD. */
  private _stage = 'flight';
  set stage(v: string) {
    this._stage = v;
  }
  get stage(): string {
    return this.runner ? this.runner.stage : this._stage;
  }

  // ==========================================================================
  // MAIN LOOP
  // ==========================================================================

  private loop(now: number): void {
    requestAnimationFrame((t) => this.loop(t));
    const realDt = Math.min(0.5, Math.max(0.001, (now - this.lastFrame) / 1000));
    // Keep the simulation in real time down to 5 fps. The flight model and the
    // mission logic run in fixed sub-steps (see updatePlaying), so a low frame
    // rate no longer turns the jet into slow motion or makes it jump.
    const rawDt = Math.min(0.2, realDt);
    this.lastFrame = now;
    this.fpsAccum += realDt;
    this.fpsFrames++;
    if (this.fpsAccum >= 0.5) {
      this.fps = this.fpsFrames / this.fpsAccum;
      this.fpsAccum = 0;
      this.fpsFrames = 0;
      this.autoScaleResolution();
    }
    if (!this.terrain || !this.city) return;
    this.time += rawDt;

    if (this.toastTimer) {
      /* timeout handles hiding */
    }

    this.input.poll(rawDt);

    switch (this.state) {
      case 'menu':
        if (this.menuMode === 'aircraft') {
          this.updatePreview(rawDt);
        } else {
          this.updateAttract(rawDt);
          this.renderScene();
        }
        break;
      case 'paused':
      case 'complete':
      case 'failed':
        this.renderScene();
        break;
      case 'playing':
        this.updatePlaying(rawDt);
        break;
    }
  }

  private updatePlaying(rawDt: number): void {
    const runner = this.runner;
    const p = this.player;
    if (!runner || !p) return;
    let dt = rawDt * this.timeScale;
    this.elapsed += dt;

    // Pause/restart via gamepad start button.
    if (this.input.consume('Pad9')) {
      this.pause();
      return;
    }

    // ------------------------------------------------------------------ walk
    if (runner.stage === 'walk') {
      this.updateWalk(rawDt);
      runner.update(rawDt);
      this.hud.tick(rawDt);
      this.updateVisualWorld(rawDt, this.camera.position, this.carrier.position, 0);
      this.audio.update(rawDt, { active: false, engineOn: false, rpm: 0, throttle: 0, ab: 0, speed: 0, stalled: false, onGround: true, damage: 0 });
      this.input.clearPressed();
      this.renderScene();
      return;
    }

    // ------------------------------------------------- startup / catapult
    if (runner.stage === 'startup' || runner.stage === 'catapult') {
      this.updateCarrierLaunch(rawDt);
      if ((runner.stage as string) !== 'flight') {
        runner.update(rawDt);
        this.hud.update(rawDt, this);
        this.updatePlayerModelVisuals();
        this.effects.update(rawDt, this.camera, p, this.playerModel, this.sky.cloudImmersion, this.cameraMode === 0 || this.cameraMode === 1);
        this.updateVisualWorld(rawDt, p.position, p.position, Math.max(0, p.position.y - this.carrier.deckY));
        this.audio.update(rawDt, {
          active: runner.stage === 'catapult' || this.engineStarting,
          engineOn: p.engineOn,
          rpm: p.engineRPM,
          throttle: p.throttle,
          ab: p.afterburnerLevel,
          speed: p.velocity.length(),
          stalled: false,
          onGround: true,
          damage: 0,
        });
        this.updateActionPrompt();
        this.input.clearPressed();
        this.renderScene();
        return;
      }
      // Just released from the catapult: continue into the flight update this frame.
      dt = rawDt;
      this.timeScale = 1;
      this.elapsed += dt;
    }

    // --------------------------------------------------------------- flight
    const controls = this.input.getFlightControls();
    if (runner.towerRollRequested) controls.roll = 1;
    this.controls = controls;

    // One-shot controls.
    if (this.input.consume('KeyV', 'Pad3')) this.cycleCamera();
    if (this.input.consume('KeyT')) this.toggleSlowmo();
    if (this.input.consume('KeyG', 'Pad8')) {
      if (!p.onDeck) {
        p.gearDown = !p.gearDown;
        this.audio.playGear();
        this.notify(p.gearDown ? 'LANDING GEAR DOWN' : 'LANDING GEAR UP');
      }
    }
    if (this.input.consume('KeyH', 'Pad5')) {
      p.hookDown = !p.hookDown;
      this.audio.playGear();
      this.notify(p.hookDown ? 'TAILHOOK DOWN' : 'TAILHOOK UP');
    }
    if (this.input.consume('KeyF', 'Pad1')) runner.deployFlares();
    if (this.input.consume('Tab')) runner.cycleTarget();
    if (this.input.consume('Enter', 'NumpadEnter', 'Mouse0', 'Pad0')) {
      if (this.cameraMode === 0 || this.cameraMode === 1) {
        runner.firePlayerWeapon();
      } else if (!this.input.mouseLocked && this.playerModel) {
        runner.firePlayerWeapon();
      } else {
        runner.firePlayerWeapon();
      }
    }

    // Arresting gear cuts the throttle and stands on the brakes.
    const ctrl: FlightControls = { ...controls };
    if (p.onDeck && this.arresting && !this.arrestDone) {
      ctrl.throttleUp = false;
      ctrl.throttleDown = true;
      ctrl.afterburner = false;
      ctrl.brake = true;
      p.throttle = 0;
      p.afterburnerLevel = 0;
    }

    // Integrate flight model, deck handling, collisions and mission logic in
    // fixed sub-steps of at most 20 ms. At 60 fps this is one step. When the
    // frame rate drops, the jet still moves at real-time speed and the
    // dynamics stay stable instead of jumping in large jumps.
    const frameDt = Math.max(0.0001, dt);
    const steps = clamp(Math.ceil(frameDt / 0.02), 1, 10);
    const h = frameDt / steps;
    for (let i = 0; i < steps && this.state === 'playing'; i++) {
      p.step(h, ctrl);
      this.agl = p.position.y - terrainHeight(p.position.x, p.position.z);

      // Carrier deck / landing / take-off handling.
      this.updateCarrierOps(h);

      // Collisions only if the flight is still running and not parked on deck.
      if (this.state === 'playing' && !p.onDeck) {
        const x = p.position.x;
        const y = p.position.y;
        const z = p.position.z;
        const ground = terrainHeight(x, z);
        if (ground < 0) {
          if (y < 2.0) {
            this.crash('DITCHED IN THE OCEAN');
          }
        } else {
          const fwd = p.getForward(this.tmpA);
          const right = p.getRight(this.tmpB);
          const halfSpan = p.spec.wingspan * 0.46;
          const pts: [number, number][] = [
            [x, z],
            [x + fwd.x * 2.2, z + fwd.z * 2.2],
            [x + fwd.x * 1.2 + right.x * halfSpan, z + fwd.z * 1.2 + right.z * halfSpan],
            [x + fwd.x * 1.2 - right.x * halfSpan, z + fwd.z * 1.2 - right.z * halfSpan],
          ];
          for (const [px, pz] of pts) {
            const g = terrainHeight(px, pz);
            if (g > y - 0.55) {
              this.crash('TERRAIN IMPACT — YOU FLEW INTO THE MOUNTAIN');
              break;
            }
          }
          if (this.state === 'playing' && Math.hypot(x - CITY.x, z - CITY.z) < CITY.radius + 450) {
            const halfSpan = p.spec.wingspan * 0.5;
            const hit = this.city.collides(x, y, z, 4.5) ||
              this.city.collides(x + right.x * halfSpan, y + right.y * halfSpan, z + right.z * halfSpan, 1.2) ||
              this.city.collides(x - right.x * halfSpan, y - right.y * halfSpan, z - right.z * halfSpan, 1.2);
            if (hit) this.crash('COLLISION WITH A BUILDING');
          }
        }
      }
      if (this.state !== 'playing') break;

      // Mission logic (gates, objectives, AI, weapons, radio).
      runner.update(h);
    }
    if (this.state !== 'playing') {
      this.input.clearPressed();
      this.renderScene();
      return;
    }

    // Sonic boom when crossing Mach 1 (audio).
    if (this.lastMach < 1.0 && p.mach >= 1.02 && p.speed > 300) {
      this.audio.playSonicBoom();
      this.shake = Math.max(this.shake, 0.55);
    }
    this.lastMach = p.mach;

    // Visuals.
    this.updatePlayerModelVisuals();
    const cockpitView = (this.cameraMode === 0 || this.cameraMode === 1) && !p.onDeck;
    this.playerModel.group.visible = !cockpitView;
    this.hud.setCockpit(cockpitView);
    this.updateCameraFlight(dt);
    this.effects.update(dt, this.camera, p, this.playerModel, this.humidity(), cockpitView);
    this.updateVisualWorld(rawDt, this.camera.position, p.position, this.agl * 0.6);
    this.hud.update(rawDt, this);
    this.audio.update(dt, {
      active: true,
      engineOn: p.engineOn,
      rpm: p.engineRPM,
      throttle: p.throttle,
      ab: p.afterburnerLevel,
      speed: p.speed,
      stalled: p.stalled,
      onGround: p.onDeck,
      damage: 100 - p.health,
    });
    this.updateActionPrompt();
    this.input.clearPressed();
    this.renderScene();
  }

  private humidity(): number {
    const id = this.runner?.def.id ?? '';
    if (id === 'carrier' || id === 't_landing') return 0.86;
    if (id === 'canyon' || id === 't_gap') return 0.72;
    if (id === 'strike') return 0.68;
    if (id === 'dogfight') return 0.66;
    if (id === 'darkstar') return 0.3;
    return 0.62;
  }

  private updatePlayerModelVisuals(): void {
    if (!this.playerModel) return;
    const p = this.player;
    this.playerModel.group.position.copy(p.position);
    this.playerModel.group.quaternion.copy(p.quaternion);
    this.playerModel.gear.visible = p.gearDown;
    updateModelEffects(this.playerModel, p.afterburnerLevel, p.throttle, p.heat);
  }

  private updateVisualWorld(dt: number, cameraFocus: THREE.Vector3, lightFocus: THREE.Vector3, aglEstimate: number): void {
    const immersion = this.sky.update(dt, this.camera, lightFocus);
    this.sky.applyTo(this.terrain.material.uniforms);
    this.sky.applyTo(this.ocean.material.uniforms);
    this.ocean.material.uniforms.uTime.value = this.time;
    // Waves are computed in world space, so the plane can follow the camera without visible sliding.
    this.ocean.mesh.position.set(cameraFocus.x, 0, cameraFocus.z);
    const budget = qualityParams(this.quality).budget;
    const camGround = terrainHeight(cameraFocus.x, cameraFocus.z);
    const agl = Math.max(aglEstimate, cameraFocus.y - camGround);
    this.terrain.update(cameraFocus.x, cameraFocus.z, budget, agl);
    this.geographicFeatures?.update(cameraFocus.x, cameraFocus.z);
    this.forest?.update(cameraFocus.x, cameraFocus.z);
    this.shade.setStrength(this.sky.shade);
    this.shade.markDirty(lightFocus.x, lightFocus.z, this.sky.sunDir);
    this.shade.update();
    this.carrier.update(dt, this.time);
    // Distance culling: the city and the carrier are big static groups. Do not
    // build draw calls for them when the camera is far away.
    const cityVisible = Math.hypot(cameraFocus.x - CITY.x, cameraFocus.z - CITY.z) < CITY.radius + 6000;
    if (this.city.group.visible !== cityVisible) this.city.group.visible = cityVisible;
    const carrierPos = this.carrier.position;
    const carrierVisible = Math.hypot(cameraFocus.x - carrierPos.x, cameraFocus.z - carrierPos.z) < 9000;
    if (this.carrier.group.visible !== carrierVisible) this.carrier.group.visible = carrierVisible;
    void immersion;
  }

  // ==========================================================================
  // WALKING ON THE CARRIER
  // ==========================================================================

  private updateWalk(dt: number): void {
    const inp = this.input;
    const sens = this.settings.sensitivity;
    // Look: pointer-lock mouse, drag, or Q/E / arrow keys.
    this.walk.yaw -= inp.lookDX * 0.0022 * sens;
    this.walk.pitch = clamp(this.walk.pitch - inp.lookDY * 0.0022 * sens, -1.05, 1.0);
    if (inp.isDown('KeyQ', 'ArrowLeft')) this.walk.yaw += 1.7 * dt;
    if (inp.isDown('KeyE', 'ArrowRight')) this.walk.yaw -= 1.7 * dt;

    let moveF = 0;
    let moveS = 0;
    if (inp.isDown('KeyW', 'ArrowUp')) moveF += 1;
    if (inp.isDown('KeyS', 'ArrowDown')) moveF -= 1;
    if (inp.isDown('KeyA')) moveS -= 1;
    if (inp.isDown('KeyD')) moveS += 1;
    const sprint = inp.isDown('ShiftLeft', 'ShiftRight');
    const speed = sprint ? 7.4 : 4.2;
    const len = Math.hypot(moveF, moveS);
    if (len > 0) {
      moveF /= len;
      moveS /= len;
      const sinY = Math.sin(this.walk.yaw);
      const cosY = Math.cos(this.walk.yaw);
      // Forward when yaw = 0 is -Z.
      const fx = -sinY;
      const fz = -cosY;
      const rx = cosY;
      const rz = -sinY;
      const nx = this.walk.x + (fx * moveF + rx * moveS) * speed * dt;
      const nz = this.walk.z + (fz * moveF + rz * moveS) * speed * dt;
      this.applyWalkCollision(nx, nz);
      this.walk.bob += dt * (sprint ? 11 : 8);
    } else {
      this.walk.bob = damp(this.walk.bob, 0, 6, dt);
    }

    // Distance to the parked Rhino on Cat One.
    const targetX = this.carrier.catapultStart.x;
    const targetZ = this.carrier.catapultStart.z;
    const dist = Math.hypot(this.walk.x - targetX, this.walk.z - targetZ);
    if (dist < 8.5) {
      this.hud.setWalk(true, 'Your Rhino is on Cat One.', 'Press <kbd>F</kbd> to climb into the cockpit');
      if (inp.consume('KeyF', 'Pad0')) {
        this.beginStartup();
        return;
      }
    } else if (this.walk.z > HANGAR_BAY.zMin + 1) {
      this.hud.setWalk(true, 'Walk through the hangar bay toward the open deck. Your Rhino waits on Cat One.', 'Follow the yellow line out through the portal. Hold <kbd>SHIFT</kbd> to jog.');
    } else {
      this.hud.setWalk(true, `Cross the flight deck to Cat One. Rhino is ${Math.round(dist)} m away.`, 'Click to capture the mouse for looking, or use <kbd>Q</kbd> / <kbd>E</kbd>.');
    }
    this.updateWalkCamera(dt);
  }

  private applyWalkCollision(nx: number, nz: number): void {
    const bay = HANGAR_BAY;
    // Inside hangar bay, stay between walls and the back wall.
    if (this.walk.z >= bay.zMin) {
      if (nz < bay.zMin) {
        // Trying to leave through the portal: only allowed within the opening.
        if (Math.abs(nx) < 17.3) {
          this.walk.x = nx;
          this.walk.z = Math.max(bay.zMin - 0.4, nz);
        }
        return;
      }
      this.walk.x = clamp(nx, bay.xMin + 1.0, bay.xMax - 1.0);
      this.walk.z = clamp(nz, bay.zMin, bay.zMax - 1.0);
      return;
    }
    // Outside hangar on deck: if trying to enter hangar through a wall, block.
    if (nz > bay.zMin && nz < bay.zMin + 0.8 && Math.abs(nx) > 17.3) return;
    // Deck limits.
    this.walk.x = clamp(nx, -31, 31);
    this.walk.z = clamp(nz, -112, bay.zMax - 1.0);
  }

  private nearJetDistance(): number {
    return Math.hypot(this.walk.x - this.carrier.catapultStart.x, this.walk.z - this.carrier.catapultStart.z);
  }

  private updateWalkCamera(dt: number): void {
    const bob = Math.sin(this.walk.bob) * 0.035 * (this.nearJetDistance() > 8 ? 1 : 0);
    const eyeY = this.carrier.hangarStart.y + bob;
    this.carrier.localToWorld(this.walk.x, eyeY, this.walk.z, this.tmpA);
    this.camera.position.copy(this.tmpA);
    this.camera.quaternion.setFromEuler(new THREE.Euler(this.walk.pitch, this.walk.yaw, 0, 'YXZ'));
    this.camera.up.set(0, 1, 0);
    if (Math.abs(this.camera.fov - 72) > 0.01) {
      this.camera.fov = 72;
      this.camera.updateProjectionMatrix();
    }
    void dt;
  }

  private beginStartup(): void {
    const runner = this.runner!;
    this.hud.setWalk(false);
    this.hud.show(true);
    this.hud.setCockpit(true);
    this.cameraMode = 0;
    this.engineStarting = false;
    this.engineStartTimer = 0;
    this.placePlayerModelOnDeck();
    runner.onBoarded();
    this.updateStartupCamera(0);
  }

  private updateStartupCamera(dt: number): void {
    const p = this.player;
    const spec = p.spec;
    const local = new THREE.Vector3(spec.cockpit.x, spec.cockpit.y + Math.sin(this.time * 1.6) * 0.006, spec.cockpit.z);
    this.camera.position.copy(local.applyQuaternion(p.quaternion).add(p.position));
    if (this.snapCamera) {
      this.camQuat.copy(p.quaternion);
      this.snapCamera = false;
    }
    this.camQuat.slerp(p.quaternion, 1 - Math.exp(-14 * dt));
    this.camera.quaternion.copy(this.camQuat);
    this.camera.up.set(0, 1, 0);
    if (Math.abs(this.camera.fov - 74) > 0.01) {
      this.camera.fov = 74;
      this.camera.updateProjectionMatrix();
    }
  }

  private updateCarrierLaunch(dt: number): void {
    const p = this.player;
    const runner = this.runner!;
    const startPos = this.carrier.localToWorld(this.carrier.catapultStart.x, this.carrier.catapultStart.y, this.carrier.catapultStart.z);
    if (runner.stage === 'startup') {
      if (this.engineStarting) {
        this.engineStartTimer += dt;
        const k = clamp(this.engineStartTimer / 3.2, 0, 1);
        p.engineRPM = k * k * (3 - 2 * k);
        p.engineOn = k > 0.3;
        p.throttle = 0;
        p.afterburnerLevel = 0;
        if (this.engineStartTimer >= 3.2) {
          p.engineRPM = 1;
          p.engineOn = true;
          this.engineStarting = false;
          this.notify('ENGINES RUNNING — CATAPULT ARMED');
          runner.onEnginesStarted();
        }
      } else if (this.input.consume('KeyE', 'Pad0')) {
        this.engineStarting = true;
        this.engineStartTimer = 0;
        this.audio.playEngineStart();
      }
      p.position.copy(startPos);
      p.velocity.set(0, 0, 0);
      this.snapCamera = false;
      this.updateStartupCamera(dt);
      this.playerModel.group.visible = false;
      this.hud.setCockpit(true);
      return;
    }

    // Catapult stage.
    if (!this.catapultMoving) {
      const abHeld = this.input.isDown('Space') || this.input.padDown(2);
      if (abHeld && !this.engineStarting) {
        this.abuild += dt;
        p.throttle = 1;
        p.engineOn = true;
        p.engineRPM = 1;
        p.afterburnerLevel = clamp(this.abuild / 1.5, 0, 1);
        this.shake = Math.max(this.shake, this.abuild * 0.28);
        if (this.abuild >= 1.5) {
          this.catapultMoving = true;
          this.catapultTime = 0;
          this.abuild = 1.5;
          this.audio.playCatapultShot();
          this.shake = 1.0;
          this.notify('CATAPULT LAUNCH');
        }
      } else {
        this.abuild = Math.max(0, this.abuild - dt * 1.6);
        p.afterburnerLevel = clamp(this.abuild / 1.5, 0, 1);
        p.throttle = 0;
      }
      p.gearDown = true;
      p.hookDown = false;
      p.position.copy(startPos);
      p.quaternion.setFromEuler(new THREE.Euler(0, 0, 0, 'YXZ'));
      p.velocity.set(0, 0, 0);
      this.snapCamera = false;
      this.updateStartupCamera(dt);
      this.playerModel.group.visible = false;
      this.hud.setCockpit(true);
      this.updateModelEffectsOnDeck();
      return;
    }

    // Launch run down the catapult track.
    this.catapultTime += dt;
    const T = 2.4;
    const t = Math.min(this.catapultTime, T);
    const a = (2 * 88) / T;
    const dist = 0.5 * a * t * t;
    const sx = this.carrier.catapultStart.x;
    const sy = this.carrier.catapultStart.y;
    const sz = this.carrier.catapultStart.z;
    p.position.copy(this.carrier.localToWorld(sx, sy, sz - dist));
    p.quaternion.setFromEuler(new THREE.Euler(-0.012 + 0.052 * (t / T), 0, 0, 'YXZ'));
    p.gearDown = true;
    p.throttle = 1;
    p.engineOn = true;
    p.engineRPM = 1;
    p.afterburnerLevel = 1;
    p.velocity.set(0, 0, -a * t).applyQuaternion(p.quaternion);
    p.speed = p.velocity.length();
    p.forwardSpeed = p.speed;
    p.alpha = 0.03;
    p.gForce = 1 + (a * 0.6) / 9.81;
    this.carrier.shuttle.position.z = sz - dist - 0.5;
    this.hud.setCockpit(false);
    this.playerModel.group.visible = true;
    this.playerModel.gear.visible = true;
    // Deck-side launch camera.
    const camX = sx - 19;
    const camZ = Math.max(-58, sz - 78);
    this.carrier.localToWorld(camX, this.carrier.deckY + 4.2 + Math.sin(this.time * 13) * 0.03, camZ, this.tmpA);
    this.camera.position.copy(this.tmpA);
    this.tmpB.copy(p.position).add(this.tmpC.set(0, 0.4, 0));
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(this.tmpB);
    if (Math.abs(this.camera.fov - 52) > 0.01) {
      this.camera.fov = 52;
      this.camera.updateProjectionMatrix();
    }
    this.shake = Math.max(this.shake, 0.4 + 0.45 * (1 - t / T));
    this.agl = p.position.y - this.carrier.deckY;
    this.hud.setCockpit(false);

    if (this.catapultTime >= T) {
      // Release from the shuttle.
      p.onDeck = false;
      p.gearDown = false;
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(p.quaternion);
      p.velocity.copy(fwd).multiplyScalar(89);
      p.velocity.y = 8.5;
      p.omega.set(0.05, 0, 0);
      p.alpha = 0.05;
      p.onDeck = false;
      this.carrier.shuttle.position.z = sz - 0.5;
      this.catapultMoving = false;
      this.abuild = 0;
      this.arresting = false;
      this.arrestDone = false;
      this.cameraMode = 2;
      this.prevCameraMode = 2;
      this.slowmo = false;
      this.timeScale = 1;
      this.groundStation = null;
      this.snapCamera = true;
      this.hud.setCockpit(false);
      this.audio.playRadioBlip();
      runner.onCatapultRelease();
      this.lastMach = p.mach;
    }
  }

  private updateModelEffectsOnDeck(): void {
    updateModelEffects(this.playerModel, this.player.afterburnerLevel, this.player.throttle, 0);
    this.playerModel.group.position.copy(this.player.position);
    this.playerModel.group.quaternion.copy(this.player.quaternion);
  }

  private updateActionPrompt(): void {
    const runner = this.runner;
    if (!runner) {
      this.setActionPrompt(null);
      return;
    }
    if (runner.def.id !== 'carrier' || this.state !== 'playing') {
      this.setActionPrompt(null);
      return;
    }
    if (runner.stage === 'startup') {
      if (this.engineStarting) {
        const pct = Math.round(clamp(this.engineStartTimer / 3.2, 0, 1) * 100);
        this.setActionPrompt(`ENGINE START SEQUENCE · <b>${pct}%</b>`);
      } else {
        this.setActionPrompt('PRESS <kbd>E</kbd> TO START ENGINES');
      }
    } else if (runner.stage === 'catapult') {
      if (this.catapultMoving) {
        this.setActionPrompt('CATAPULT LAUNCH — HOLD ON');
      } else if (this.abuild > 0.03) {
        this.setActionPrompt(`AFTERBURNER ${Math.round(clamp(this.abuild / 1.5, 0, 1) * 100)}% — KEEP HOLDING <kbd>SPACE</kbd>`);
      } else {
        this.setActionPrompt('HOLD <kbd>SPACE</kbd> TO LIGHT AFTERBURNER · CATAPULT ARMED');
      }
    } else {
      this.setActionPrompt(null);
    }
  }

  // ==========================================================================
  // CARRIER DECK OPERATIONS IN FLIGHT
  // ==========================================================================

  private updateCarrierOps(dt: number): void {
    const p = this.player;
    const c = this.carrier;
    const spec = p.spec;
    const restY = c.deckY + spec.gearClearance + 0.03;
    const loc = c.toLocal(p.position.x, p.position.z);
    const overDeck = c.isOverDeck(p.position.x, p.position.z);

    if (p.onDeck) {
      p.deckY = restY;
      if (this.arresting) {
        p.throttle = 0;
        if (p.speed < 6 && !this.arrestDone) {
          this.arrestDone = true;
          this.notify('ARRESTED — THREE WIRE');
          const wasCarrierMission = this.runner?.def.id === 'carrier';
          this.runner?.onCarrierLanding(true);
          if (wasCarrierMission && this.state === 'playing') {
            this.notify('TAXI CLEAR — THROTTLE UP TO TAKE THE CAT AGAIN');
          }
        }
        return;
      }
      // Rolled off the bow?
      if (loc.z < -151) {
        p.onDeck = false;
        this.agl = p.position.y - this.carrier.deckY;
        return;
      }
      // Take-off roll: rotate once there is enough speed.
      if (p.speed > 72 && this.controls.pitch > 0.2) {
        p.onDeck = false;
        p.position.y = restY + 0.7;
        p.velocity.y = 2.4;
        p.omega.x = Math.max(p.omega.x, 0.16);
        this.arresting = false;
        this.arrestDone = false;
        this.notify('AIRBORNE — GEAR UP');
      }
      return;
    }

    // Hull / island collision only when very near the ship.
    if (loc.x > -36 && loc.x < 36 && loc.z > -176 && loc.z < 170) {
      if (p.position.y < c.deckY + 0.25) {
        this.crash('COLLISION WITH THE CARRIER HULL');
        return;
      }
      if (loc.x > 18 && loc.x < 34 && loc.z > -15 && loc.z < 31 && p.position.y < c.deckY + 25) {
        this.crash('COLLISION WITH THE CARRIER ISLAND');
        return;
      }
    }
    if (!overDeck) return;
    if (p.position.y > restY + 2.0) return;

    // Touchdown check.
    if (p.position.y <= restY + 0.32) {
      if (!c.isInLandingZone(p.position.x, p.position.z)) {
        this.crash('MISSED THE LANDING AREA');
        return;
      }
      if (!p.gearDown) {
        this.crash('GEAR-UP LANDING ON THE CARRIER');
        return;
      }
      const sink = -p.velocity.y;
      if (sink > 9 || Math.abs(p.rollDeg) > 28) {
        this.crash('HARD LANDING — THE FLIGHT DECK');
        return;
      }
      p.onDeck = true;
      p.deckY = restY;
      p.position.y = restY;
      p.velocity.y = 0;
      p.omega.set(0, 0, 0);
      this.shake = Math.max(this.shake, 0.38);
      this.audio.playGear();
      if (p.hookDown) {
        this.arresting = true;
        this.arrestDone = false;
        p.throttle = 0;
        p.afterburnerLevel = 0;
        this.notify('TOUCHDOWN — ARRESTING WIRE CAUGHT');
      } else {
        this.arresting = false;
        this.notify('TOUCHDOWN — NO HOOK! THROTTLE UP TO BOLTER');
        this.runner?.onCarrierBolter();
      }
      void dt;
    }
  }

  // ==========================================================================
  // CAMERAS
  // ==========================================================================

  private cycleCamera(): void {
    const idx = CAMERA_ORDER.indexOf(this.cameraMode);
    const next = CAMERA_ORDER[(idx + 1) % CAMERA_ORDER.length];
    this.setCameraModeInternal(next);
  }

  private toggleSlowmo(): void {
    if (this.cameraMode === 7) {
      this.setCameraModeInternal(this.prevCameraMode === 7 ? 2 : this.prevCameraMode);
    } else {
      this.prevCameraMode = this.cameraMode;
      this.setCameraModeInternal(7);
    }
  }

  private setCameraModeInternal(mode: CameraMode): void {
    if (mode === 7 && this.cameraMode !== 7) this.prevCameraMode = this.cameraMode;
    this.cameraMode = mode;
    this.slowmo = mode === 7;
    this.timeScale = mode === 7 ? 0.28 : 1;
    this.snapCamera = true;
    this.groundStation = null;
    this.notify(`CAMERA: ${CAMERA_NAMES[mode]}`);
  }

  private updateCameraFlight(dt: number): void {
    const p = this.player;
    const spec = p.spec;
    const mode = this.cameraMode;
    const cockpit = mode === 0 || mode === 1;
    const cameraAttitude = this.flightCameraAttitude(p, this.cameraTargetQuat);

    if (cockpit && !p.onDeck) {
      const gShift = clamp(p.gForce * 0.011, -0.075, 0.11);
      const local = this.tmpA.set(
        spec.cockpit.x + gShift + Math.sin(this.time * 37) * 0.003,
        spec.cockpit.y - 0.02 + Math.sin(this.time * 1.7) * 0.006 - clamp(Math.abs(p.gForce) * 0.003, 0, 0.035),
        spec.cockpit.z + (mode === 1 ? -0.22 : 0),
      );
      this.camera.position.copy(local).applyQuaternion(p.quaternion).add(p.position);
      if (this.snapCamera) {
        this.camQuat.copy(cameraAttitude);
        this.snapCamera = false;
      }
      this.camQuat.slerp(cameraAttitude, 1 - Math.exp(-15 * dt));
      this.camera.quaternion.copy(this.camQuat);
      this.camera.up.set(0, 1, 0);
      this.setCameraFov(mode === 0 ? 72 : 88);
      this.applyCameraShake(true);
      return;
    }

    const fwd = this.tmpA.set(0, 0, -1).applyQuaternion(p.quaternion);
    const acUp = new THREE.Vector3(0, 1, 0).applyQuaternion(p.quaternion);
    const lookTarget = new THREE.Vector3();
    let desired = new THREE.Vector3();
    let up = new THREE.Vector3(0, 1, 0);
    let smooth = 9;
    let fov = 60;
    let instant = false;

    switch (mode) {
      case 0:
      case 1: {
        // Cockpit mode while rolling on the deck: sit behind the canopy.
        desired.copy(p.position).addScaledVector(fwd, -18).addScaledVector(acUp, 5.5);
        lookTarget.copy(p.position).addScaledVector(fwd, 26);
        up = new THREE.Vector3(0, 1, 0).lerp(acUp, 0.25).normalize();
        smooth = 6;
        fov = 62;
        break;
      }
      case 2: {
        const speedStretch = clamp((p.speed - 90) * 0.018, 0, 7.5) + p.afterburnerLevel * 3;
        desired.set(spec.chase.x, spec.chase.y, spec.chase.z + speedStretch).applyQuaternion(p.quaternion).add(p.position);
        const agl = Math.max(0, p.position.y - terrainHeight(p.position.x, p.position.z));
        const terrainFocus = clamp(agl, 0, 1200);
        lookTarget
          .copy(p.position)
          .addScaledVector(fwd, 46 + terrainFocus * 0.12)
          .addScaledVector(acUp, 1.4);
        lookTarget.y -= clamp(8 + terrainFocus * 0.035, 8, 50);
        up.copy(this.flightCameraUp(0.25, this.cameraUp));
        smooth = 10;
        fov = 62 + clamp((p.speed - 110) * 0.018, 0, 8) + p.afterburnerLevel * 3.5;
        break;
      }
      case 3: {
        const ang = this.elapsed * 0.22 + 0.4;
        const radius = spec.length * 1.25 + 8;
        const off = new THREE.Vector3(Math.sin(ang) * radius, 2.2 + Math.sin(ang * 0.6) * 2.3, -Math.cos(ang) * radius * 0.9);
        desired.copy(p.position).add(off.applyQuaternion(p.quaternion));
        lookTarget.copy(p.position).addScaledVector(fwd, 1.5).addScaledVector(acUp, 0.5);
        up.copy(this.flightCameraUp(0.2, this.cameraUp));
        smooth = 3.5;
        fov = 46;
        break;
      }
      case 4: {
        const radius = spec.wingspan * 1.2 + 7;
        desired.set(radius, 1.8, -1.6).applyQuaternion(p.quaternion).add(p.position);
        lookTarget.copy(p.position).addScaledVector(fwd, 1.2);
        up.copy(this.flightCameraUp(0.55, this.cameraUp));
        smooth = 8;
        fov = 48;
        break;
      }
      case 5: {
        desired.set(0.0, 2.6, spec.length * 0.5 + 10).applyQuaternion(p.quaternion).add(p.position);
        lookTarget.copy(p.position).addScaledVector(fwd, 6);
        up.copy(this.flightCameraUp(0.85, this.cameraUp));
        smooth = 16;
        fov = 58;
        break;
      }
      case 6: {
        if (!this.groundStation || this.groundStation.distanceTo(p.position) > 1000 || this.groundStation.distanceTo(p.position) < 40) {
          const right = new THREE.Vector3(1, 0, 0).applyQuaternion(p.quaternion);
          this.groundStation = p.position.clone().addScaledVector(right, 250).addScaledVector(fwd, 170);
          const gy = terrainHeight(this.groundStation.x, this.groundStation.z);
          this.groundStation.y = Math.max(gy + 6, 6);
          if (this.groundStation.y > p.position.y - 12) this.groundStation.y = Math.max(4, p.position.y - 40);
        }
        desired.copy(this.groundStation);
        lookTarget.copy(p.position);
        up.set(0, 1, 0);
        instant = true;
        fov = clamp(42 + (p.position.distanceTo(desired) - 200) * 0.02, 30, 55);
        break;
      }
      case 7:
      default: {
        const ang = this.elapsed * 0.36 + 0.9;
        const radius = spec.length * 1.15 + 10;
        desired.set(Math.sin(ang) * radius, 2.0 + Math.sin(this.elapsed * 0.5) * 2.6, Math.cos(ang) * radius).applyQuaternion(p.quaternion).add(p.position);
        lookTarget.copy(p.position).addScaledVector(acUp, 0.3);
        up.copy(this.flightCameraUp(0.22, this.cameraUp));
        smooth = 5;
        fov = 42;
        break;
      }
    }

    if (this.snapCamera || instant) {
      this.camPos.copy(desired);
      this.snapCamera = false;
    } else {
      this.camPos.lerp(desired, 1 - Math.exp(-smooth * dt));
    }
    // Keep the camera above terrain and water.
    const ground = terrainHeight(this.camPos.x, this.camPos.z);
    const minY = Math.max(ground, 0) + 2.4;
    if (this.camPos.y < minY) this.camPos.y = minY;
    this.camera.position.copy(this.camPos);
    this.camera.up.copy(up);
    this.camera.lookAt(lookTarget.x, lookTarget.y, lookTarget.z);
    this.setCameraFov(fov);
    this.applyCameraShake(false);
  }

  private setCameraFov(fov: number): void {
    if (Math.abs(this.camera.fov - fov) > 0.02) {
      this.camera.fov = fov;
      this.camera.updateProjectionMatrix();
    }
  }

  private flightCameraAttitude(p: FlightModel, out: THREE.Quaternion): THREE.Quaternion {
    this.cameraForward.set(0, 0, -1).applyQuaternion(p.quaternion).normalize();
    this.cameraLevelUp.set(0, 1, 0).addScaledVector(this.cameraForward, -this.cameraForward.y);
    if (this.cameraLevelUp.lengthSq() < 1e-6) {
      this.cameraLevelUp.set(1, 0, 0).addScaledVector(this.cameraForward, -this.cameraForward.x);
    }
    this.cameraLevelUp.normalize();
    this.cameraRight.crossVectors(this.cameraForward, this.cameraLevelUp).normalize();
    this.cameraLevelUp.crossVectors(this.cameraRight, this.cameraForward).normalize();
    this.cameraBack.copy(this.cameraForward).negate();
    this.cameraBasis.makeBasis(this.cameraRight, this.cameraLevelUp, this.cameraBack);
    this.cameraLevelQuat.setFromRotationMatrix(this.cameraBasis);
    this.cameraRelativeQuat.copy(this.cameraLevelQuat).invert().multiply(p.quaternion);
    const q = this.cameraRelativeQuat;
    const roll = Math.atan2(2 * (q.w * q.z + q.x * q.y), 1 - 2 * (q.y * q.y + q.z * q.z));
    this.cameraRoll = roll * 0.25;
    this.cameraBankQuat.setFromAxisAngle(this.cameraRollAxis, this.cameraRoll);
    return out.copy(this.cameraLevelQuat).multiply(this.cameraBankQuat).normalize();
  }

  private flightCameraUp(pitchBlend: number, out: THREE.Vector3): THREE.Vector3 {
    return out
      .set(0, 1, 0)
      .lerp(this.cameraLevelUp, pitchBlend)
      .applyAxisAngle(this.cameraForward, this.cameraRoll)
      .normalize();
  }

  private applyCameraShake(cockpit: boolean): void {
    const p = this.player;
    const strength = this.settings.shake;
    const base = 0.0025 + p.afterburnerLevel * 0.022 + (p.stalled ? 0.05 : 0) + this.sky.cloudImmersion * 0.02 + Math.min(0.03, p.speed * 0.00006);
    const amp = (base + this.shake * 0.11) * strength * (cockpit ? 0.55 : 1.0);
    if (amp <= 0.0001) {
      this.shake = Math.max(0, this.shake - 0.02);
      return;
    }
    const t = this.time;
    const nx = Math.sin(t * 41.3 + 1.7) * 0.6 + Math.sin(t * 73.1) * 0.4;
    const ny = Math.sin(t * 47.9 + 0.3) * 0.6 + Math.sin(t * 67.7) * 0.4;
    const nz = Math.sin(t * 53.3 + 2.1) * 0.6 + Math.sin(t * 79.9) * 0.4;
    this.camera.rotateX(nx * amp);
    this.camera.rotateY(ny * amp);
    this.camera.rotateZ(nz * amp * 0.7);
    if (cockpit) this.camera.position.y += nx * amp * 0.6;
    this.shake = Math.max(0, this.shake - (0.018 + this.shake * 4.2) * 0.016);
  }

  // ==========================================================================
  // SETTINGS
  // ==========================================================================

  onSettingsChanged(next?: Settings): void {
    if (next) this.settings = next;
    this.audio.applySettings(this.settings);
    if (this.settings.quality !== this.quality) {
      this.applyQuality(this.settings.quality);
    }
    if (this.state === 'menu' && this.menuMode === 'aircraft') {
      const id: AircraftId = isAircraftId(this.settings.aircraft) ? this.settings.aircraft : 'fa18e';
      this.setPreviewAircraft(id);
    }
  }

  private applyRenderScale(): void {
    const qp = qualityParams(this.quality);
    this.renderer.setPixelRatio(Math.max(0.35, qp.pixelRatio * this.renderScale));
    this.renderer.setSize(this.vw, this.vh, false);
  }

  /** Lower the internal render resolution when the frame rate is low; raise it back when there is headroom. */
  private autoScaleResolution(): void {
    if (!this.terrain || !this.city) return;
    if (this.perfCooldown > 0) {
      this.perfCooldown--;
      return;
    }
    if (this.fps < 32 && this.renderScale > 0.3) {
      this.perfCeiling = this.renderScale;
      this.renderScale = Math.max(0.3, this.renderScale * 0.78);
      this.perfCooldown = 2;
      this.applyRenderScale();
    } else if (this.fps > 56 && this.renderScale < Math.min(1, this.perfCeiling) - 0.01) {
      this.renderScale = Math.min(Math.min(1, this.perfCeiling), this.renderScale * 1.08);
      this.perfCooldown = 6;
      this.applyRenderScale();
    }
  }

  private applyQuality(q: Quality): void {
    this.quality = q;
    const qp = qualityParams(q);
    this.renderScale = 1;
    this.perfCeiling = 1;
    this.perfCooldown = 0;
    this.applyRenderScale();
    this.renderer.shadowMap.enabled = qp.shadow > 0;
    this.sky.setQuality(q);
    this.sky.sunLight.castShadow = qp.shadow > 0;
    if (qp.shadow > 0) {
      this.sky.sunLight.shadow.mapSize.set(qp.shadow, qp.shadow);
      if (this.sky.sunLight.shadow.map) {
        this.sky.sunLight.shadow.map.dispose();
        (this.sky.sunLight.shadow as unknown as { map: THREE.WebGLRenderTarget | null }).map = null;
      }
    }
    if (!this.erosion) return;
    // Rebuild terrain and city at the new quality.
    if (this.terrain) this.terrain.dispose();
    this.terrain = new Terrain(this.scene, q, this.erosion);
    if (this.city) this.city.dispose();
    this.city = new City(qp.cityGrid, this.shade);
    this.scene.add(this.city.group);
    this.geographicFeatures?.setCity(this.city.material, cityHalfExtent(qp.cityGrid));
    this.applyEnvShaders();
    const focus = this.state === 'menu' && this.menuMode === 'attract' ? this.attractPos : this.player ? this.player.position : this.camera.position;
    this.terrain.prime(focus.x, focus.z);
    saveSettings(this.settings);
  }

  // ==========================================================================
  // DEBUG / TEST HOOKS (safe, read-only helpers for automated checks)
  // ==========================================================================

  debugSetPlayer(pos: { x: number; y: number; z: number }, headingDeg: number, speed: number): void {
    if (!this.runner) return;
    this.player.position.set(pos.x, pos.y, pos.z);
    this.player.quaternion.setFromEuler(new THREE.Euler(0, -headingDeg * DEG, 0, 'YXZ'));
    this.player.velocity.set(0, 0, -speed).applyQuaternion(this.player.quaternion);
    this.player.onDeck = false;
    this.snapCamera = true;
    this.shade.markDirty(pos.x, pos.z, this.sky.sunDir);
    this.shade.completeNow();
  }

  debugInfo(): Record<string, unknown> {
    return {
      state: this.state,
      stage: this.stage,
      fps: Math.round(this.fps * 10) / 10,
      renderScale: Math.round(this.renderScale * 100) / 100,
      pixelRatio: Math.round(this.renderer.getPixelRatio() * 100) / 100,
      mission: this.runner?.def.id ?? 'menu',
      position: this.player ? this.player.position.toArray().map((v) => Math.round(v * 10) / 10) : null,
      speed: this.player ? Math.round(this.player.speed * 10) / 10 : null,
      mach: this.player ? Math.round(this.player.mach * 100) / 100 : null,
      altitude: this.player ? Math.round(this.player.position.y) : null,
      agl: Math.round(this.agl),
      gForce: this.player ? Math.round(this.player.gForce * 10) / 10 : null,
      throttle: this.player ? Math.round(this.player.throttle * 100) : null,
      ab: this.player ? Math.round(this.player.afterburnerLevel * 100) : null,
      alpha: this.player ? Math.round(this.player.alpha * 57.3 * 10) / 10 : null,
      rollDeg: this.player ? Math.round(this.player.rollDeg * 10) / 10 : null,
      health: this.player ? Math.round(this.player.health) : null,
      weaponLocks: this.runner?.lockState ?? null,
      objectives: this.runner?.objectives.map((o) => `${o.id}:${o.status}:${o.progress ?? ''}`) ?? [],
      score: this.runner?.score ?? 0,
      cameraMode: this.cameraMode,
      slowmo: this.slowmo,
      terrainBlocks: this.terrain?.blockCount() ?? 0,
      terrainTriangles: this.terrain?.triangleCount() ?? 0,
      geographicTiles: this.geographicFeatures?.loadedChunkCount() ?? 0,
      geographicTilesLoading: this.geographicFeatures?.loadingChunkCount() ?? 0,
      city: this.city?.stats ?? null,
      cityLayout: this.city ? { roads: this.city.layout.roadCells, buildings: this.city.layout.buildingCells, connected: this.city.layout.connectedRoads, islandsRemoved: this.city.layout.removedIslands } : null,
      drawCalls: this.renderer.info.render.calls,
      triangles: this.renderer.info.render.triangles,
      enemiesAlive: this.runner?.enemies.filter((e) => e.alive).length ?? 0,
      aiCount: this.runner ? this.runner.wingmen.length + this.runner.enemies.length : 0,
      cloudImmersion: Math.round(this.sky.cloudImmersion * 100) / 100,
    };
  }
}

function disposeObject(root: THREE.Object3D): void {
  root.removeFromParent();
  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh) {
      mesh.geometry.dispose();
      const mat = mesh.material as THREE.Material | THREE.Material[];
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat.dispose();
    }
  });
}

void lerp;
