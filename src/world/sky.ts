import * as THREE from 'three';
import { clamp, damp, DEG, RNG, smoothstep } from '../core/math';
import type { Quality } from '../core/settings';
import { qualityParams } from '../core/settings';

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
  fogWarmth?: number;
}

export const ENV_PRESETS: Record<string, EnvPreset> = {
  carrier: { sunElevation: 11, sunAzimuth: 82, fogDensity: 0.00007, cloudCoverage: 0.42, cloudBase: 3000, cloudWind: 9, godRays: 0.25, snowLine: 1500 },
  training: { sunElevation: 33, sunAzimuth: 115, fogDensity: 0.000052, cloudCoverage: 0.36, cloudBase: 4300, cloudWind: 8, godRays: 0.35, snowLine: 1500 },
  canyon: { sunElevation: 15, sunAzimuth: 238, fogDensity: 0.000042, cloudCoverage: 0.34, cloudBase: 3700, cloudWind: 10, godRays: 0.95, snowLine: 1420 },
  darkstar: { sunElevation: 52, sunAzimuth: 150, fogDensity: 0.000032, cloudCoverage: 0.5, cloudBase: 3400, cloudWind: 16, godRays: 0.1, snowLine: 1600 },
  strike: { sunElevation: 8, sunAzimuth: 286, fogDensity: 0.000055, cloudCoverage: 0.44, cloudBase: 3500, cloudWind: 12, godRays: 1.15, snowLine: 1380 },
  dogfight: { sunElevation: 47, sunAzimuth: 205, fogDensity: 0.00005, cloudCoverage: 0.4, cloudBase: 3900, cloudWind: 9, godRays: 0.15, snowLine: 1520 },
  freeCity: { sunElevation: 9, sunAzimuth: 224, fogDensity: 0.000052, cloudCoverage: 0.3, cloudBase: 3300, cloudWind: 8, godRays: 0.5, snowLine: 1500, exposure: 2.0, fogWarmth: 1.0 },
  freeMountains: { sunElevation: 24, sunAzimuth: 130, fogDensity: 0.000048, cloudCoverage: 0.4, cloudBase: 4100, cloudWind: 9, godRays: 0.6, snowLine: 1460 },
  freeOcean: { sunElevation: 17, sunAzimuth: 95, fogDensity: 0.00006, cloudCoverage: 0.36, cloudBase: 2800, cloudWind: 8, godRays: 0.4, snowLine: 1500 },
  freeDesert: { sunElevation: 36, sunAzimuth: 210, fogDensity: 0.00004, cloudCoverage: 0.2, cloudBase: 4600, cloudWind: 11, godRays: 0.2, snowLine: 1700 },
  menu: { sunElevation: 13, sunAzimuth: 246, fogDensity: 0.000044, cloudCoverage: 0.46, cloudBase: 3600, cloudWind: 10, godRays: 1.0, snowLine: 1420 },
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
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform float uTime;
  uniform float uCloudCoverage;
  uniform vec2 uCloudOffset;
  uniform float uCloudBase;
  uniform float uCameraAlt;
  uniform float uRayStrength;
  uniform float uSunset;
  uniform vec3 uFogColor;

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
    float y = max(dir.y, 0.0);
    vec3 flatDir = normalize(vec3(dir.x, 0.0, dir.z) + vec3(1e-5));
    vec3 flatSun = normalize(vec3(sunDir.x, 0.0, sunDir.z) + vec3(1e-5));
    float mu = max(dot(dir, sunDir), 0.0);
    float muFlat = max(dot(flatDir, flatSun), 0.0);

    // Rayleigh-like zenith-to-horizon gradient.
    float t = pow(1.0 - y, 3.4);
    vec3 col = mix(uZenith, uHorizon, t);
    col = mix(col, col * vec3(0.8, 0.9, 1.12), smoothstep(0.15, 0.9, dir.y) * 0.45);

    // Warm scattering band around the sun near the horizon.
    float lowBand = 1.0 - smoothstep(0.0, 0.32, y);
    col += vec3(1.0, 0.40, 0.16) * pow(muFlat, 5.0) * lowBand * uSunset * 0.42;

    // Mie halo and solar disc.
    col += uSunColor * (pow(mu, 6.0) * 0.16 + pow(mu, 40.0) * 0.46 + pow(mu, 360.0) * 1.7) * (0.55 + 0.45 * uSunset);
    float disc = smoothstep(0.99962, 0.99986, dot(dir, sunDir));
    col += uSunColor * disc * 9.0;

    if (dir.y > 0.008) {
      // Project the view ray onto a flat cloud deck.
      float planeT = max(uCloudBase - uCameraAlt, 320.0) / dir.y;
      vec2 cloudUv = (cameraPosition.xz + dir.xz * planeT) * 0.000082 + uCloudOffset + vec2(uTime * 0.0000042, uTime * 0.0000018);
      cloudUv.x *= 0.35;
      cloudUv.y *= 2.4;
      float base = fbm(cloudUv * 2.15);
      float detail = fbm(cloudUv * 6.2 + vec2(4.2, 1.7));
      float field = base * 0.78 + detail * 0.22;
      float cov = uCloudCoverage;
      float cloud = smoothstep(1.0 - cov - 0.03, 1.0 - cov + 0.24, field + 0.1);

      vec2 sunOffset = flatSun.xz * 0.085;
      float litField = fbm((cloudUv + sunOffset) * 2.15) * 0.78 + detail * 0.22;
      float light = clamp((field - litField) * 7.0 + 0.56, 0.0, 1.0);
      vec3 cloudDark = mix(vec3(0.19, 0.25, 0.35), vec3(0.33, 0.27, 0.31), uSunset);
      vec3 cloudLit = mix(vec3(0.90, 0.93, 0.98), vec3(1.0, 0.69, 0.46), uSunset * 0.72);
      vec3 cCol = mix(cloudDark, cloudLit, light);
      cCol += uSunColor * pow(mu, 8.0) * 0.42 * (1.0 - 0.55 * cloud);

      float horizonFade = smoothstep(0.008, 0.11, dir.y);
      // Distance fade softens cloud detail at the horizon (aerial perspective).
      float distFade = exp(-planeT * 0.0000135);
      cCol = mix(mix(uHorizon, uFogColor, 0.35), cCol, clamp(0.25 + distFade, 0.0, 1.0));
      col = mix(col, cCol, cloud * horizonFade * 0.95);

      // Crepuscular shafts: cone-sampled gaps in the cloud field toward the sun.
      float gapSum = 0.0;
      for (int i = 1; i <= 4; i++) {
        float s = float(i) * 0.045;
        vec2 q = cloudUv - flatSun.xz * s;
        float f = fbm(q * 2.15) * 0.78 + fbm(q * 6.2 + vec2(4.2, 1.7)) * 0.22;
        gapSum += smoothstep(1.0 - cov + 0.06, 1.0 - cov + 0.28, f);
      }
      gapSum /= 4.0;
      float ray = (1.0 - gapSum) * pow(mu, 4.0) * uRayStrength * (1.0 - smoothstep(0.0, 0.6, dir.y));
      col += vec3(1.0, 0.70, 0.40) * ray * 0.62;
    }

    if (dir.y < 0.0) {
      col = mix(uFogColor * 0.82, col, smoothstep(-0.07, 0.0, dir.y));
    }

    gl_FragColor = vec4(col, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const RAY_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const RAY_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform vec3 uColor;
  uniform float uTime;
  uniform float uOpacity;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
  float noise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1,0)), f.x), mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y);
  }
  void main() {
    float x = vUv.x;
    float band = smoothstep(0.0, 0.24, x) * smoothstep(1.0, 0.76, x);
    float streak = 0.45 + 0.55 * noise(vec2(x * 11.0 + uTime * 0.015, 2.0));
    float fine = 0.55 + 0.45 * noise(vec2(x * 31.0, 7.0));
    float vertical = smoothstep(0.0, 0.3, vUv.y) * (0.35 + 0.65 * vUv.y);
    float a = band * streak * fine * vertical * uOpacity;
    gl_FragColor = vec4(uColor, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

interface RayShaft {
  mesh: THREE.Mesh;
  dist: number;
  offset: number;
  yOffset: number;
  width: number;
  height: number;
  phase: number;
}

function cloudPuffTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  const rng = new RNG(4471);
  ctx.clearRect(0, 0, 256, 256);
  for (let i = 0; i < 46; i++) {
    const a = rng.next() * Math.PI * 2;
    const rad = Math.pow(rng.next(), 0.65) * 86;
    const x = 128 + Math.cos(a) * rad * 1.05;
    const y = 132 + Math.sin(a) * rad * 0.58;
    const r = 22 + rng.next() * 44;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    g.addColorStop(0, 'rgba(255,255,255,0.22)');
    g.addColorStop(0.55, 'rgba(255,255,255,0.09)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Atmosphere: Rayleigh-style sky scattering, HDRI environment generation via
 * PMREM for image-based lighting, a moving cloud deck, billboard cloud banks,
 * low-sun crepuscular shafts and cloud-shadow/whiteout state.
 */
export class SkySystem {
  readonly env: EnvPreset;
  colors: SkyColors;
  sunDir = new THREE.Vector3(0, 1, 0);
  sunLight: THREE.DirectionalLight;
  hemiLight: THREE.HemisphereLight;
  cloudImmersion = 0;
  cloudOffset = new THREE.Vector2();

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

  private cloudMesh: THREE.InstancedMesh | null = null;
  private cloudMat: THREE.MeshBasicMaterial | null = null;
  private cloudData: { x: number; y: number; z: number; scale: number; rot: number; shade: number }[] = [];
  private cloudRange = 9500;
  private cloudHalf = 620;
  private tmpMat = new THREE.Matrix4();
  private tmpQuat = new THREE.Quaternion();
  private tmpPos = new THREE.Vector3();
  private tmpScale = new THREE.Vector3();
  private tmpColor = new THREE.Color();

  private rayGroup = new THREE.Group();
  private envGroundMat: THREE.MeshBasicMaterial | null = null;
  private rays: RayShaft[] = [];
  private rayMat: THREE.ShaderMaterial;
  public rayOpacity = 0;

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
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color(1, 1, 1) },
        uZenith: { value: new THREE.Color() },
        uHorizon: { value: new THREE.Color() },
        uFogColor: { value: new THREE.Color() },
        uTime: { value: 0 },
        uCloudCoverage: { value: 0.4 },
        uCloudOffset: { value: new THREE.Vector2() },
        uCloudBase: { value: 3500 },
        uCameraAlt: { value: 0 },
        uRayStrength: { value: 0.5 },
        uSunset: { value: 0.5 },
      },
    });
    this.skyMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 32), this.material);
    this.skyMesh.frustumCulled = false;
    this.skyMesh.renderOrder = -100;
    scene.add(this.skyMesh);

    // Environment scene for PMREM image-based lighting.
    this.envScene = new THREE.Scene();
    this.envMat = this.material.clone();
    this.envMat.depthTest = false;
    this.envMat.uniforms = THREE.UniformsUtils.clone(this.material.uniforms);
    const envSphere = new THREE.Mesh(new THREE.SphereGeometry(50, 32, 20), this.envMat);
    envSphere.frustumCulled = false;
    this.envScene.add(envSphere);
    // Ground representation so reflections show land colour, not only sky.
    const groundMat = new THREE.MeshBasicMaterial({ color: 0x3a4a3a });
    this.envGroundMat = groundMat;
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(100, 100), groundMat);
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.5;
    this.envScene.add(ground);
    // A few hills.
    for (let i = 0; i < 6; i++) {
      const h = new THREE.Mesh(new THREE.ConeGeometry(4 + i, 6 + i * 1.5, 8), new THREE.MeshBasicMaterial({ color: 0x4a5a4a }));
      h.position.set((i - 3) * 12, 2 + i * 0.5, -20 + i * 6);
      this.envScene.add(h);
    }
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();

    this.sunLight = new THREE.DirectionalLight(0xffffff, 3.2);
    this.sunLight.castShadow = quality !== 'low';
    const qp = qualityParams(quality);
    this.sunLight.shadow.mapSize.set(qp.shadow || 512, qp.shadow || 512);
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

    // Crepuscular shaft planes.
    this.rayMat = new THREE.ShaderMaterial({
      vertexShader: RAY_VERT,
      fragmentShader: RAY_FRAG,
      uniforms: { uColor: { value: new THREE.Color(0xffc37a) }, uTime: { value: 0 }, uOpacity: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      toneMapped: true,
    });
    const rng = new RNG(8812);
    const nRays = quality === 'low' ? 5 : 10;
    for (let i = 0; i < nRays; i++) {
      const mat = this.rayMat.clone();
      mat.uniforms = { uColor: this.rayMat.uniforms.uColor, uTime: this.rayMat.uniforms.uTime, uOpacity: { value: 0 } };
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = 4;
      mesh.visible = false;
      this.rayGroup.add(mesh);
      this.rays.push({
        mesh,
        dist: 620 + rng.next() * 1500,
        offset: (rng.next() - 0.5) * 2200,
        yOffset: -420 + rng.next() * 620,
        width: 70 + rng.next() * 150,
        height: 1100 + rng.next() * 900,
        phase: rng.next() * Math.PI * 2,
      });
    }
    scene.add(this.rayGroup);

    this.setEnvironment(ENV_PRESETS.training);
  }

  /** Apply a lighting/weather preset. Rebuilds clouds and the environment map. */
  setEnvironment(preset: EnvPreset): void {
    this.preset = preset;
    const el = preset.sunElevation * DEG;
    const az = preset.sunAzimuth * DEG;
    this.sunDir.set(Math.sin(az) * Math.cos(el), Math.sin(el), -Math.cos(az) * Math.cos(el)).normalize();

    // Palette warms as the sun drops toward the horizon.
    const low = 1 - smoothstep(4, 32, preset.sunElevation);
    const zenith = new THREE.Color().setHex(0x1c58b4).lerp(new THREE.Color().setHex(0x1b3c7e), low);
    const horizon = new THREE.Color().setHex(0xb7d0ee).lerp(new THREE.Color().setHex(0xf29a62), low);
    const sun = new THREE.Color().setHex(0xfff3e2).lerp(new THREE.Color().setHex(0xffb06a), low);
    const fog = horizon.clone().lerp(new THREE.Color().setHex(0xd9e5f2), 0.35 * (1 - low));
    const ambient = new THREE.Color().setHex(0x7d9cc4).lerp(new THREE.Color().setHex(0x817188), low * 0.65);
    this.colors = { zenith, horizon, sun, fog, ambient };

    const u = this.material.uniforms;
    u.uSunDir.value.copy(this.sunDir);
    u.uSunColor.value.copy(sun);
    u.uZenith.value.copy(zenith);
    u.uHorizon.value.copy(horizon);
    u.uFogColor.value.copy(fog);
    u.uCloudCoverage.value = preset.cloudCoverage;
    u.uCloudBase.value = preset.cloudBase;
    u.uRayStrength.value = preset.godRays;
    u.uSunset.value = low;

    const eu = this.envMat.uniforms;
    eu.uSunDir.value.copy(this.sunDir);
    eu.uSunColor.value.copy(sun);
    eu.uZenith.value.copy(zenith);
    eu.uHorizon.value.copy(horizon);
    eu.uFogColor.value.copy(fog);
    eu.uCloudCoverage.value = 0;
    eu.uRayStrength.value = 0;
    eu.uSunset.value = low;
    eu.uCloudBase.value = preset.cloudBase;

    this.sunLight.color.copy(sun);
    this.sunLight.intensity = 2.4 + (1 - low) * 1.1;
    this.hemiLight.color.copy(zenith).lerp(new THREE.Color(0xffffff), 0.35);
    this.hemiLight.groundColor.copy(new THREE.Color(0x4a4037).lerp(new THREE.Color(0x2c2a33), low * 0.5));
    this.hemiLight.intensity = 0.5 + low * 0.25;

    if (this.scene.fog instanceof THREE.FogExp2) {
      this.scene.fog.color.copy(fog);
      this.scene.fog.density = preset.fogDensity * 6.0;
    }
    this.rayMat.uniforms.uColor.value.copy(sun).lerp(new THREE.Color(0xffb060), 0.45);
    this.rayOpacity = preset.godRays * (0.3 + 0.7 * low);

    this.rebuildClouds();
    this.updateEnvironmentMap();
    this.renderer.toneMappingExposure = preset.exposure ?? (1.0 - low * 0.06);
  }

  private updateEnvironmentMap(): void {
    if (this.envGroundMat) {
      this.envGroundMat.color.copy(this.colors.horizon).lerp(new THREE.Color(0x3a4a3a), 0.6);
    }
    const rt = this.pmrem.fromScene(this.envScene, 0.035, 0.1, 200);
    if (this.envRT) this.envRT.dispose();
    this.envRT = rt;
    this.scene.environment = rt.texture;
    this.scene.environmentIntensity = 0.9;
  }

  /** Rebuild the low-altitude billboard cloud bank around the player. */
  rebuildClouds(): void {
    if (this.cloudMesh) {
      this.scene.remove(this.cloudMesh);
      this.cloudMesh.geometry.dispose();
      (this.cloudMesh.material as THREE.Material).dispose();
      this.cloudMesh.dispose();
      this.cloudMesh = null;
    }
    const count = qualityParams(this.quality).clouds;
    const geo = new THREE.PlaneGeometry(1, 1);
    const mat = new THREE.MeshBasicMaterial({
      map: cloudPuffTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.86,
      color: 0xffffff,
      side: THREE.DoubleSide,
      fog: true,
      toneMapped: true,
    });
    const mesh = new THREE.InstancedMesh(geo, mat, count);
    mesh.frustumCulled = false;
    mesh.renderOrder = 6;
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    const rng = new RNG(5091);
    this.cloudData = [];
    this.cloudRange = 9800;
    this.cloudHalf = 780;
    for (let i = 0; i < count; i++) {
      const x = (rng.next() * 2 - 1) * this.cloudRange;
      const z = (rng.next() * 2 - 1) * this.cloudRange;
      const y = this.preset.cloudBase + (rng.next() - 0.5) * 2 * this.cloudHalf;
      const scale = 520 + rng.next() * 820;
      const rot = rng.next() * Math.PI * 2;
      const shade = 0.78 + rng.next() * 0.22;
      this.cloudData.push({ x, y, z, scale, rot, shade });
      this.tmpColor.setRGB(shade, shade, shade);
      mesh.setColorAt(i, this.tmpColor);
    }
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
    this.cloudMat = mat;
    this.cloudMesh = mesh;
    this.scene.add(mesh);
  }

  update(dt: number, camera: THREE.Camera, focus: THREE.Vector3 | null): number {
    this.time += dt;
    const cameraPos = camera.position;
    this.skyMesh.position.copy(cameraPos);
    // Cloud deck drifts with the wind; keep the offset bounded.
    const wind = this.preset.cloudWind;
    this.cloudOffset.x += wind * dt * 0.00021;
    this.cloudOffset.y += wind * dt * 0.00008;
    if (this.cloudOffset.x > 1000) this.cloudOffset.x -= 1000;
    if (this.cloudOffset.y > 1000) this.cloudOffset.y -= 1000;

    const u = this.material.uniforms;
    u.uTime.value = this.time;
    u.uCloudOffset.value.copy(this.cloudOffset);
    u.uCameraAlt.value = cameraPos.y;

    // Sun shadow frustum follows the player/aircraft.
    if (focus) {
      this.sunLight.target.position.copy(focus);
      this.sunLight.position.copy(focus).addScaledVector(this.sunDir, 600);
      this.sunLight.target.updateMatrixWorld();
      this.sunLight.updateMatrixWorld();
    }

    // ---- Cloud billboards --------------------------------------------------
    this.cloudImmersion = 0;
    const aircraft = focus ?? cameraPos;
    if (this.cloudMesh) {
      const drift = this.time * this.preset.cloudWind;
      const range = this.cloudRange;
      const camQ = camera.quaternion;
      let nearest = 1e9;
      for (let i = 0; i < this.cloudData.length; i++) {
        const c = this.cloudData[i];
        // Wrapped drift around the camera.
        let cx = c.x + drift - cameraPos.x;
        let cz = c.z - cameraPos.z;
        cx = ((((cx + range) % (range * 2)) + range * 2) % (range * 2)) - range;
        cz = ((((cz + range) % (range * 2)) + range * 2) % (range * 2)) - range;
        const wx = cameraPos.x + cx;
        const wz = cameraPos.z + cz;
        this.tmpPos.set(wx, c.y, wz);
        this.tmpQuat.copy(camQ).multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), c.rot));
        this.tmpScale.set(c.scale, c.scale * 0.5, 1);
        this.tmpMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
        this.cloudMesh.setMatrixAt(i, this.tmpMat);
        // Whiteout proximity: use distance to the flattened billboard volume.
        const dx = aircraft.x - wx;
        const dy = (aircraft.y - c.y) * 1.6;
        const dz = aircraft.z - wz;
        const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const r = c.scale * 0.3;
        if (d < r) {
          const k = 1 - d / r;
          if (k > nearest) nearest = k;
          if (k > this.cloudImmersion) this.cloudImmersion = k;
        }
      }
      this.cloudMesh.instanceMatrix.needsUpdate = true;
      if (this.cloudMat) {
        const low = 1 - smoothstep(4, 32, this.preset.sunElevation);
        this.cloudMat.color.copy(new THREE.Color(0xffffff)).lerp(new THREE.Color(0xffd6b0), low * 0.55);
        this.cloudMat.opacity = 0.82;
      }
    }

    // ---- Crepuscular shafts -------------------------------------------------
    const sunFlat = new THREE.Vector3(this.sunDir.x, 0, this.sunDir.z);
    if (sunFlat.lengthSq() < 1e-5) sunFlat.set(0, 0, -1);
    sunFlat.normalize();
    const perpX = -sunFlat.z;
    const perpZ = sunFlat.x;
    this.rayMat.uniforms.uTime.value = this.time;
    const active = this.rayOpacity > 0.02 && this.preset.sunElevation < 36;
    this.rayGroup.visible = active;
    for (let i = 0; i < this.rays.length; i++) {
      const r = this.rays[i];
      r.mesh.visible = active;
      if (!active) continue;
      const sway = Math.sin(this.time * 0.05 + r.phase) * 70;
      const px = cameraPos.x + sunFlat.x * r.dist + perpX * (r.offset + sway);
      const pz = cameraPos.z + sunFlat.z * r.dist + perpZ * (r.offset + sway);
      const py = cameraPos.y + r.yOffset;
      r.mesh.position.set(px, py, pz);
      const yaw = Math.atan2(cameraPos.x - px, cameraPos.z - pz);
      // Slight lean toward the camera's vertical so the shafts feel volumetric.
      r.mesh.rotation.set(0, yaw, Math.sin(this.time * 0.04 + r.phase) * 0.08);
      r.mesh.scale.set(r.width, r.height, 1);
      const mat = r.mesh.material as THREE.ShaderMaterial;
      const flicker = 0.68 + 0.32 * Math.sin(this.time * 0.11 + r.phase);
      mat.uniforms.uOpacity.value = this.rayOpacity * flicker * 0.36;
    }

    this.cloudImmersion = clamp(this.cloudImmersion, 0, 1);
    return this.cloudImmersion;
  }

  /** Apply sky colours to the custom terrain / ocean shaders. */
  applyTo(uniforms: Record<string, THREE.IUniform>): void {
    const u = this.material.uniforms;
    if (uniforms.uSunDir) uniforms.uSunDir.value.copy(this.sunDir);
    if (uniforms.uSunColor) uniforms.uSunColor.value.copy(this.colors.sun);
    if (uniforms.uFogColor) uniforms.uFogColor.value.copy(this.colors.fog);
    if (uniforms.uFogDensity) uniforms.uFogDensity.value = this.preset.fogDensity * 6.0 + this.cloudImmersion * 0.025;
    if (uniforms.uAmbient) uniforms.uAmbient.value.copy(this.colors.ambient).multiplyScalar(0.72);
    if (uniforms.uCloudOffset) uniforms.uCloudOffset.value.copy(this.cloudOffset);
    if (uniforms.uCloudCoverage) uniforms.uCloudCoverage.value = this.preset.cloudCoverage;
    if (uniforms.uTime) uniforms.uTime.value = this.time;
    if (uniforms.uSnowLine) uniforms.uSnowLine.value = this.preset.snowLine;
    if (uniforms.uSkyZenith) uniforms.uSkyZenith.value.copy(this.colors.zenith);
    if (uniforms.uSkyHorizon) uniforms.uSkyHorizon.value.copy(this.colors.horizon);
    void u;
  }

  getTime(): number {
    return this.time;
  }

  /** Change cloud density (quality setting) without rebuilding the sky. */
  setQuality(q: Quality): void {
    if (q === this.quality) return;
    this.quality = q;
    this.rebuildClouds();
  }

  dispose(): void {
    if (this.envRT) this.envRT.dispose();
    this.pmrem.dispose();
  }
}
