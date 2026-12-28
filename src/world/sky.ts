import * as THREE from 'three';
import { clamp, DEG, smoothstep } from '../core/math';
import type { Quality } from '../core/settings';
import { Atmosphere, duskAt, SKY_LUT_GLSL, sunLightStrength } from './atmosphere';

export interface EnvPreset {
  sunElevation: number; // degrees above horizon
  sunAzimuth: number; // degrees clockwise from north (-Z)
  fogDensity: number;
  cloudCoverage: number;
  cloudBase: number;
  cloudWind: number;
  godRays: number;
  snowLine: number;
  exposure?: number;
  /** White ground mist amount. */
  mist?: number;
  /** Mountain shade amount (0 = everything stays in the sun). */
  shade?: number;
  /** City dusk factor (pink-orange sky, double exposure). */
  dusk?: number;
  fogWarmth?: number;
}

export const ENV_PRESETS: Record<string, EnvPreset> = {
  carrier: { sunElevation: 11, sunAzimuth: 82, fogDensity: 0.00007, cloudCoverage: 0.42, cloudBase: 3000, cloudWind: 9, godRays: 0.25, snowLine: 1500, mist: 0.55, shade: 1 },
  training: { sunElevation: 33, sunAzimuth: 115, fogDensity: 0.000052, cloudCoverage: 0.36, cloudBase: 4300, cloudWind: 8, godRays: 0.35, snowLine: 1500, mist: 0.45, shade: 1 },
  canyon: { sunElevation: 15, sunAzimuth: 238, fogDensity: 0.000042, cloudCoverage: 0.34, cloudBase: 3700, cloudWind: 10, godRays: 0.95, snowLine: 1420, mist: 0.75, shade: 1 },
  darkstar: { sunElevation: 52, sunAzimuth: 150, fogDensity: 0.000032, cloudCoverage: 0.5, cloudBase: 3400, cloudWind: 16, godRays: 0.1, snowLine: 1600, mist: 0.25, shade: 1 },
  strike: { sunElevation: 8, sunAzimuth: 286, fogDensity: 0.000055, cloudCoverage: 0.44, cloudBase: 3500, cloudWind: 12, godRays: 1.15, snowLine: 1380, mist: 0.6, shade: 1 },
  dogfight: { sunElevation: 47, sunAzimuth: 205, fogDensity: 0.00005, cloudCoverage: 0.4, cloudBase: 3900, cloudWind: 9, godRays: 0.15, snowLine: 1520, mist: 0.45, shade: 1 },
  freeCity: { sunElevation: 9, sunAzimuth: 224, fogDensity: 0.000052, cloudCoverage: 0.3, cloudBase: 3300, cloudWind: 8, godRays: 0.12, snowLine: 1500, exposure: 1.0, mist: 0.22, shade: 0 },
  freeMountains: { sunElevation: 24, sunAzimuth: 130, fogDensity: 0.000048, cloudCoverage: 0.4, cloudBase: 4100, cloudWind: 9, godRays: 0.12, snowLine: 2080, exposure: 1.0, mist: 0.3, shade: 1 },
  freeOcean: { sunElevation: 17, sunAzimuth: 95, fogDensity: 0.00006, cloudCoverage: 0.36, cloudBase: 2800, cloudWind: 8, godRays: 0.4, snowLine: 1500, mist: 0.35, shade: 1 },
  freeDesert: { sunElevation: 36, sunAzimuth: 210, fogDensity: 0.00004, cloudCoverage: 0.2, cloudBase: 4600, cloudWind: 11, godRays: 0.2, snowLine: 1700, mist: 0.2, shade: 1 },
  // The one Free Flight map: low golden sun; the dusk builds up near the city.
  world: { sunElevation: 26, sunAzimuth: 130, fogDensity: 0.00005, cloudCoverage: 0.28, cloudBase: 3800, cloudWind: 10, godRays: 0.12, snowLine: 2080, exposure: 0.86, mist: 0.10, shade: 1, dusk: 1 },
  menu: { sunElevation: 13, sunAzimuth: 246, fogDensity: 0.000044, cloudCoverage: 0.46, cloudBase: 3600, cloudWind: 10, godRays: 1.0, snowLine: 1420, mist: 0.7, shade: 1 },
};

export interface SkyColors {
  zenith: THREE.Color;
  horizon: THREE.Color;
  sun: THREE.Color;
  fog: THREE.Color;
  ambient: THREE.Color;
}

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize(position);
    vec4 pos = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    gl_Position = pos.xyww;
  }
`;

const SKY_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vDir;
  uniform vec3 uSunColor;
  uniform vec3 uFogColor;
  uniform float uTime;
  uniform float uCloudCoverage;
  uniform vec2 uCloudOffset;
  uniform float uSunset;
  uniform float uDusk;
  uniform sampler2D uSkyLut;
  uniform vec3 uSunDir;
  ${SKY_LUT_GLSL}

  float hash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float noise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float s = 0.0; float a = 0.5;
    for (int i = 0; i < 5; i++) { s += a * noise(p); p = p * 2.04 + vec2(11.3, 7.1); a *= 0.5; }
    return s / 0.96875;
  }

  void main() {
    vec3 dir = normalize(vDir);
    vec3 sunDir = normalize(uSunDir);
    float y = dir.y;

    // Real Rayleigh sky from the scattering picture (rebuilt as you fly).
    vec3 col = skyRadiance(dir, uSkyLut, sunDir);

    // ---- Sun halo and disc ---------------------------------------------------
    float mu = max(dot(dir, sunDir), 0.0);

    // ---- City dusk: pink belt above, orange band at the horizon -----------
    if (uDusk > 0.001) {
      float t = clamp(y, 0.0, 1.0);
      vec3 hcol = vec3(1.12, 0.56, 0.25);
      vec3 mcol = vec3(0.74, 0.38, 0.54);
      vec3 tcol = vec3(0.34, 0.30, 0.56);
      vec3 duskSky = mix(hcol, mcol, smoothstep(0.0, 0.26, t));
      duskSky = mix(duskSky, tcol, smoothstep(0.2, 0.78, t));
      duskSky += vec3(0.55, 0.26, 0.08) * pow(mu, 3.0);
      col = mix(col, duskSky, uDusk);
    }
    col += uSunColor * (pow(mu, 8.0) * 0.10 + pow(mu, 64.0) * 0.42 + pow(mu, 900.0) * 2.2) * (0.55 + 0.45 * uSunset);
    float disc = smoothstep(0.99965, 0.99988, dot(dir, sunDir));
    col += uSunColor * disc * 12.0;

    // ---- Thin high streaks (cirrus) -----------------------------------------
    if (y > 0.01) {
      float planeT = 9000.0 / (y + 0.04);
      vec2 pp = dir.xz * planeT * 0.000042;
      pp += uCloudOffset * 0.55 + vec2(uTime * 0.0000036, uTime * 0.0000014);
      // Stretch the noise into long, thin fibres across the wind.
      vec2 q = vec2(pp.x * 0.30 + pp.y * 0.20, pp.y * 1.75 - pp.x * 0.5);
      float warp = fbm(q * 1.2 + vec2(7.1, 2.3));
      vec2 qq = q + vec2(warp * 1.6, warp * 0.45);
      float fibre = fbm(vec2(qq.x * 0.85, qq.y * 6.2));
      float fine = fbm(vec2(qq.x * 2.6, qq.y * 19.0) + vec2(3.0, 1.0));
      float field = fibre * 0.76 + fine * 0.24;
      float cov = uCloudCoverage * 0.55;
      float c = smoothstep(0.60 - cov * 0.22, 0.84, field);
      float horizonFade = smoothstep(0.012, 0.17, y);
      float highFade = 1.0 - smoothstep(0.55, 0.98, y);
      float light = clamp((fibre - fbm(vec2(qq.x * 0.95, qq.y * 3.4) + vec2(1.7, 5.2))) * 5.0 + 0.62, 0.0, 1.0);
      vec3 cDark = mix(vec3(0.50, 0.60, 0.78), vec3(0.72, 0.46, 0.52), uDusk * 0.8 + uSunset * 0.25);
      vec3 cLit = mix(vec3(1.02, 1.06, 1.14), vec3(1.28, 0.80, 0.56), clamp(uSunset + uDusk, 0.0, 1.0));
      vec3 cc = mix(cDark, cLit, light) * 0.85;
      col = mix(col, cc, c * horizonFade * highFade * 0.18);
    }

    if (y < 0.0) {
      col = mix(uFogColor * 0.55, col, smoothstep(-0.07, 0.0, y));
    }

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Atmosphere: real Rayleigh-scattering sky picture (rebuilt as the sun moves
 * and the aircraft climbs), thin high cirrus streaks, PMREM environment for
 * image-based lighting and a sun light whose colour comes from the same air.
 */
export class SkySystem {
  readonly env: EnvPreset;
  colors: SkyColors;
  readonly atmo = new Atmosphere();
  sunDir = new THREE.Vector3(0, 1, 0);
  sunLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  cloudImmersion = 0;
  cloudOffset = new THREE.Vector2();

  // Per-frame atmosphere values shared with the post pass.
  exposure = 1.0;
  mist = 0.6;
  shade = 1.0;
  dusk = 0;
  rayStrength = 0.5;
  sunPower = 2.6;
  /** How much dusk shows at the camera; 1 near the city, 0.1 out in the ranges. */
  private duskLocal = 1;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private material: THREE.ShaderMaterial;
  private skyMesh: THREE.Mesh;
  private envScene: THREE.Scene;
  private envMat: THREE.ShaderMaterial;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private pmrem: THREE.PMREMGenerator;
  private time = 0;
  private preset: EnvPreset;
  private quality: Quality;
  private envDirty = true;
  private envCooldown = 0;

  constructor(scene: THREE.Scene, renderer: THREE.WebGLRenderer, quality: Quality) {
    this.scene = scene;
    this.renderer = renderer;
    this.quality = quality;
    this.env = ENV_PRESETS.training;
    this.preset = this.env;
    this.colors = { zenith: new THREE.Color(), horizon: new THREE.Color(), sun: new THREE.Color(), fog: new THREE.Color(), ambient: new THREE.Color() };

    this.material = new THREE.ShaderMaterial({
      vertexShader: SKY_VERT,
      fragmentShader: SKY_FRAG,
      depthWrite: false,
      depthTest: false,
      side: THREE.BackSide,
      uniforms: {
        uSkyLut: { value: this.atmo.texture },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color(1, 1, 1) },
        uFogColor: { value: new THREE.Color(0.6, 0.7, 0.9) },
        uTime: { value: 0 },
        uCloudCoverage: { value: 0.4 },
        uCloudOffset: { value: new THREE.Vector2() },
        uSunset: { value: 0.5 },
        uDusk: { value: 0 },
      },
    });
    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), this.material);
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -100;
    scene.add(this.skyMesh);

    // Environment scene for PMREM image-based lighting (sky + land colour).
    this.envScene = new THREE.Scene();
    this.envMat = this.material.clone();
    this.envMat.depthTest = false;
    this.envMat.uniforms = THREE.UniformsUtils.clone(this.material.uniforms);
    this.envMat.uniforms.uSkyLut.value = this.atmo.texture;
    const envSphere = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 20), this.envMat);
    envSphere.frustumCulled = false;
    this.envScene.add(envSphere);
    const groundMat = new THREE.MeshBasicMaterial({ color: 0x3a4a3a });
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(100, 100), groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.5;
    this.envScene.add(ground);
    for (let i = 0; i < 6; i++) {
      const h = new THREE.Mesh(new THREE.ConeGeometry(4 + i, 6 + i * 1.5, 8), new THREE.MeshBasicMaterial({ color: 0x4a5a4a }));
      h.position.set((i - 3) * 12, 2 + i * 0.5, -20 + i * 6);
      this.envScene.add(h);
    }
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();

    this.sunLight = new THREE.DirectionalLight(0xffffff, 3.0);
    this.sunLight.castShadow = quality !== 'low';
    this.sunLight.shadow.mapSize.set(1024, 1024);
    this.sunLight.shadow.camera.near = 20;
    this.sunLight.shadow.camera.far = 1400;
    this.sunLight.shadow.camera.left = -180;
    this.sunLight.shadow.camera.right = 180;
    this.sunLight.shadow.camera.top = 180;
    this.sunLight.shadow.camera.bottom = -180;
    this.sunLight.shadow.bias = -0.0004;
    this.sunLight.shadow.normalBias = 0.4;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);
    this.hemiLight = new THREE.HemisphereLight(0x9bbce8, 0x36322c, 0.6);
    scene.add(this.hemiLight);

    scene.fog = new THREE.FogExp2(0x9fb6d0, 0.00005);

    this.atmo.update(this.sunDir, 1000, true);
    this.setEnvironment(ENV_PRESETS.training);
  }

  /** Apply a lighting/weather preset. Rebuilds the scattering picture and environment map. */
  setEnvironment(preset: EnvPreset): void {
    this.preset = preset;
    const el = preset.sunElevation * DEG;
    const az = preset.sunAzimuth * DEG;
    this.sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();

    // Rebuild the Rayleigh sky picture for this sun and the current altitude.
    this.atmo.update(this.sunDir, this.atmo.altitude, true);
    this.refreshColors();

    const low = 1 - smoothstep(4, 32, preset.sunElevation);
    this.sunPower = 1.95 * sunLightStrength(this.sunDir);
    this.exposure = preset.exposure ?? 1.0;
    this.mist = preset.mist ?? 0.6;
    this.shade = preset.shade ?? 1.0;
    this.dusk = preset.dusk ?? 0;
    this.duskLocal = 1;
    this.rayStrength = (preset.godRays ?? 0.5) * (0.35 + 0.65 * low);

    this.sunLight.color.copy(this.atmo.sunColor);
    this.sunLight.intensity = this.sunPower;
    this.hemiLight.color.copy(this.atmo.zenith).lerp(new THREE.Color(0xffffff), 0.35);
    this.hemiLight.groundColor.copy(this.atmo.horizon).multiplyScalar(0.45);
    this.hemiLight.intensity = 0.7;

    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.copy(this.colors.fog);
      // Most of the aerial perspective is done in the atmosphere pass; keep
      // the built-in fog light so standard materials still melt into the haze.
      this.scene.fog.density = preset.fogDensity * 1.2;
    }

    // Sync the sky dome and the environment material.
    this.syncMaterial(this.material);
    this.syncMaterial(this.envMat);
    this.envMat.uniforms.uCloudCoverage.value = 0;
    this.envDirty = true;
    this.envCooldown = 0;
  }

  private refreshColors(): void {
    const a = this.atmo;
    this.colors.zenith.copy(a.zenith);
    this.colors.horizon.copy(a.horizon);
    this.colors.fog.copy(a.fog);
    this.colors.sun.copy(a.sunColor);
    this.colors.ambient.copy(a.zenith).multiplyScalar(0.62);
    this.colors.ambient.r += a.horizon.r * 0.13;
    this.colors.ambient.g += a.horizon.g * 0.13;
    this.colors.ambient.b += a.horizon.b * 0.13;
  }

  private syncMaterial(mat: THREE.ShaderMaterial): void {
    const u = mat.uniforms;
    u.uSkyLut.value = this.atmo.texture;
    u.uSunDir.value.copy(this.sunDir);
    u.uSunColor.value.copy(this.colors.sun).multiplyScalar(1.0);
    u.uFogColor.value.copy(this.colors.fog);
    u.uCloudCoverage.value = this.preset.cloudCoverage;
    u.uSunset.value = 1 - smoothstep(4, 32, this.preset.sunElevation);
    u.uDusk.value = this.dusk * this.duskLocal;
    u.uTime.value = this.time;
    u.uCloudOffset.value.copy(this.cloudOffset);
  }

  private updateEnvironmentMap(): void {
    const rt = this.pmrem.fromScene(this.envScene, 0.035, 0.1, 200);
    if (this.envRT) this.envRT.dispose();
    this.envRT = rt;
    this.scene.environment = rt.texture;
    this.scene.environmentIntensity = 0.9;
    void this.envDirty;
  }

  update(dt: number, camera: THREE.Camera, focus: THREE.Vector3 | null): number {
    this.time += dt;
    const cameraPos = camera.position;
    // One map, one sun: the pink-orange dusk lives around the city only.
    this.duskLocal = this.dusk > 0 ? 0.1 + 0.9 * duskAt(cameraPos.x, cameraPos.z) : 1;
    this.skyMesh.position.copy(cameraPos);
    const wind = this.preset.cloudWind;
    this.cloudOffset.x += wind * dt * 0.00021;
    this.cloudOffset.y += wind * dt * 0.00008;
    if (this.cloudOffset.x > 1000) this.cloudOffset.x -= 1000;
    if (this.cloudOffset.y > 1000) this.cloudOffset.y -= 1000;

    // Rebuild the scattering picture as the aircraft climbs or descends.
    const rebuilt = this.atmo.update(this.sunDir, cameraPos.y);
    if (rebuilt) {
      this.refreshColors();
      this.colors.sun.copy(this.atmo.sunColor);
      this.envDirty = true;
    }
    this.syncMaterial(this.material);
    this.syncMaterial(this.envMat);
    this.envMat.uniforms.uCloudCoverage.value = 0;
    this.mist = this.preset.mist ?? 0.6;

    // Sun shadow frustum follows the player/aircraft.
    if (focus) {
      this.sunLight.target.position.copy(focus);
      this.sunLight.position.copy(focus).addScaledVector(this.sunDir, 600);
      this.sunLight.target.updateMatrixWorld();
      this.sunLight.updateMatrixWorld();
    }
    this.sunLight.color.copy(this.atmo.sunColor);

    // Rebuild the PMREM environment now and then (throttled), not every frame.
    if (this.envDirty) {
      this.envCooldown -= dt;
      if (this.envCooldown <= 0) {
        this.updateEnvironmentMap();
        this.envDirty = false;
        this.envCooldown = 0.35;
      }
    }

    this.cloudImmersion = 0;
    return 0;
  }

  /** Apply sky colours and sun to the custom terrain / ocean / city shaders. */
  applyTo(uniforms: Record<string, THREE.IUniform>): void {
    if (uniforms.uSunDir) uniforms.uSunDir.value.copy(this.sunDir);
    if (uniforms.uSunColor) uniforms.uSunColor.value.copy(this.colors.sun).multiplyScalar(this.sunPower);
    if (uniforms.uFogColor) uniforms.uFogColor.value.copy(this.colors.fog);
    if (uniforms.uFogDensity) uniforms.uFogDensity.value = this.preset.fogDensity;
    if (uniforms.uAmbient) uniforms.uAmbient.value.copy(this.colors.ambient).multiplyScalar(0.8);
    if (uniforms.uCloudOffset) uniforms.uCloudOffset.value.copy(this.cloudOffset);
    if (uniforms.uCloudCoverage) uniforms.uCloudCoverage.value = this.preset.cloudCoverage;
    if (uniforms.uTime) uniforms.uTime.value = this.time;
    if (uniforms.uSnowLine) uniforms.uSnowLine.value = this.preset.snowLine;
    if (uniforms.uSkyZenith) uniforms.uSkyZenith.value.copy(this.colors.zenith);
    if (uniforms.uSkyHorizon) uniforms.uSkyHorizon.value.copy(this.colors.horizon);
    if (uniforms.uMistAmount) uniforms.uMistAmount.value = this.mist;
    if (uniforms.uDusk) uniforms.uDusk.value = this.dusk * (typeof uniforms.uDuskSky === 'undefined' ? 1 : 1);
  }

  getTime(): number {
    return this.time;
  }

  setQuality(q: Quality): void {
    if (q === this.quality) return;
    this.quality = q;
  }

  dispose(): void {
    if (this.envRT) this.envRT.dispose();
    this.pmrem.dispose();
  }
}
