import * as THREE from 'three';
import type { AircraftModel } from '../aircraft/models';
import type { FlightModel } from '../aircraft/physics';
import { clamp, lerp, RNG, smoothstep } from '../core/math';
import type { SkySystem } from '../world/sky';
import { terrainHeight } from '../world/terrain';

// Vapour cone geometry (aircraft local space, axis +Z pointing aft).
const CONE_LEN = 15; // metres from apex to base
const CONE_RAD = 14; // metres, radius at the base
const CONE_APEX_Z = -4; // starts just ahead of the wing leading edge

// Water spray walls.
const SPRAY_MAX = 512;
const SPRAY_RISE = 30; // metres
// Constant deceleration that sends a spray puff up to SPRAY_RISE and back to
// the water in 2 s: apex at 1 s, height = v0^2 / (2 a) = 30 m.
const SPRAY_V0 = 2 * SPRAY_RISE; // 60 m/s upward
const SPRAY_DECEL = 2 * SPRAY_RISE; // 60 m/s^2 downward

const TRAIL_VERT = /* glsl */ `
  attribute float aAlpha;
  attribute float aUv;
  varying float vAlpha;
  varying float vUv;
  varying vec3 vWorldPos;
  void main() {
    vAlpha = aAlpha;
    vUv = aUv;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;
const TRAIL_FRAG = /* glsl */ `
  precision highp float;
  varying float vAlpha;
  varying float vUv;
  varying vec3 vWorldPos;
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform vec3 uSunDir;
  void main() {
    float edge = sin(clamp(vUv, 0.0, 1.0) * 3.14159265);
    edge = pow(edge, 0.8);
    float a = vAlpha * edge * uOpacity;
    // Fade out just in front of the camera.
    float camDist = length(cameraPosition - vWorldPos);
    a *= smoothstep(0.0, 8.0, camDist);
    // Glow when between camera and sun; dim otherwise.
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    float backlit = clamp(dot(normalize(uSunDir), viewDir), 0.0, 1.0);
    vec3 col = uColor * (0.7 + 0.8 * backlit);
    if (a < 0.003) discard;
    gl_FragColor = vec4(col, a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

interface TrailPoint {
  p: THREE.Vector3;
  age: number;
  strength: number;
}

/** Camera-facing ribbon that samples a moving world-space point. */
export class RibbonTrail {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.ShaderMaterial;
  points: TrailPoint[] = [];
  private positions: Float32Array;
  private alphas: Float32Array;
  private uvs: Float32Array;
  private geo: THREE.BufferGeometry;
  private maxPoints: number;
  private maxAge: number;
  private startWidth: number;
  private growth: number;
  private step: number;
  private emitting = false;

  constructor(scene: THREE.Scene, opts: { maxPoints: number; maxAge: number; startWidth: number; growth: number; step: number; color: number; opacity: number; additive?: boolean }) {
    this.maxPoints = opts.maxPoints;
    this.maxAge = opts.maxAge;
    this.startWidth = opts.startWidth;
    this.growth = opts.growth;
    this.step = opts.step;
    this.positions = new Float32Array(opts.maxPoints * 2 * 3);
    this.alphas = new Float32Array(opts.maxPoints * 2);
    this.uvs = new Float32Array(opts.maxPoints * 2);
    const indices: number[] = [];
    for (let i = 0; i < opts.maxPoints - 1; i++) {
      const a = i * 2;
      indices.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('aUv', new THREE.BufferAttribute(this.uvs, 1).setUsage(THREE.DynamicDrawUsage));
    this.geo.setIndex(indices);
    this.geo.setDrawRange(0, 0);
    this.material = new THREE.ShaderMaterial({
      vertexShader: TRAIL_VERT,
      fragmentShader: TRAIL_FRAG,
      uniforms: { uColor: { value: new THREE.Color(opts.color) }, uOpacity: { value: opts.opacity }, uSunDir: { value: new THREE.Vector3(0, 1, 0) } },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: opts.additive ? THREE.AdditiveBlending : THREE.NormalBlending,
    });
    this.mesh = new THREE.Mesh(this.geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 8;
    scene.add(this.mesh);
  }

  update(dt: number, head: THREE.Vector3, emitting: boolean, strength: number, camera: THREE.Camera, forceStep = false): void {
    this.emitting = emitting;
    for (const pt of this.points) pt.age += dt;
    while (this.points.length && this.points[this.points.length - 1].age > this.maxAge) this.points.pop();

    if (emitting) {
      const last = this.points[0];
      if (!last || last.p.distanceToSquared(head) > this.step * this.step || forceStep) {
        this.points.unshift({ p: head.clone(), age: 0, strength: clamp(strength, 0, 1.2) });
        if (this.points.length > this.maxPoints) this.points.pop();
      } else {
        // Keep the newest tip glued to the wing/engine while it is emitting.
        last.p.copy(head);
        last.strength = lerp(last.strength, clamp(strength, 0, 1.2), 0.35);
      }
    }

    const n = this.points.length;
    if (n < 2) {
      this.geo.setDrawRange(0, 0);
      return;
    }
    const camPos = camera.position;
    const dir = new THREE.Vector3();
    const toCam = new THREE.Vector3();
    const side = new THREE.Vector3();
    for (let i = 0; i < n; i++) {
      const cur = this.points[i];
      const older = this.points[Math.min(i + 1, n - 1)];
      const newer = this.points[Math.max(i - 1, 0)];
      dir.copy(older.p).sub(newer.p);
      if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1);
      toCam.copy(camPos).sub(cur.p);
      side.crossVectors(dir, toCam);
      if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
      side.normalize();
      // Curl the ribbon as it ages.
      const ndir = dir.clone();
      if (ndir.lengthSq() > 1e-6) { ndir.normalize(); side.applyAxisAngle(ndir, cur.age * 0.5); }
      const halfW = (this.startWidth + cur.age * this.growth) * 0.5;
      const k = i * 6;
      this.positions[k] = cur.p.x + side.x * halfW;
      this.positions[k + 1] = cur.p.y + side.y * halfW;
      this.positions[k + 2] = cur.p.z + side.z * halfW;
      this.positions[k + 3] = cur.p.x - side.x * halfW;
      this.positions[k + 4] = cur.p.y - side.y * halfW;
      this.positions[k + 5] = cur.p.z - side.z * halfW;
      const fade = Math.pow(clamp(1 - cur.age / this.maxAge, 0, 1), 1.35);
      const a = fade * cur.strength * (i === 0 && this.emitting ? 0.85 : 1);
      this.alphas[i * 2] = a;
      this.alphas[i * 2 + 1] = a;
      this.uvs[i * 2] = 0;
      this.uvs[i * 2 + 1] = 1;
    }
    this.geo.setDrawRange(0, n * 2);
    (this.geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
    (this.geo.getAttribute('aUv') as THREE.BufferAttribute).needsUpdate = true;
  }

  clear(): void {
    this.points = [];
    this.geo.setDrawRange(0, 0);
  }

  dispose(): void {
    this.mesh.removeFromParent();
    this.geo.dispose();
    this.material.dispose();
  }
}

const CONE_VERT = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

// Ray-marched vapour shell. The proxy box gives the entry point; the shader
// steps the view ray through the hollow cone in aircraft-local space and
// integrates density and cloud lighting (sun + sky).
const CONE_FRAG = /* glsl */ `
  precision highp float;
  varying vec3 vWorldPos;
  uniform mat4 uAnchorInv;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform float uApexZ;
  uniform float uOpacity;
  uniform float uDensity;
  uniform float uTime;
  uniform float uRush;
  uniform float uLen;
  uniform float uRad;

  float hash13(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.zyx + 31.32);
    return fract((p.x + p.y) * p.z);
  }
  float noise3(vec3 p) {
    vec3 i = floor(p);
    vec3 f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    float n000 = hash13(i);
    float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
    float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
    float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
    float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
    float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
    float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
    float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
    return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y), mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
  }
  float fbm3(vec3 p) {
    float s = 0.0;
    float a = 0.5;
    for (int i = 0; i < 3; i++) {
      s += a * noise3(p);
      p = p * 2.07 + vec3(1.7, 9.2, 3.1);
      a *= 0.5;
    }
    return s * 1.14;
  }

  // Density of the mist at local point q. The cone surface is at radius
  // uRad * zf; mist is dense at the rim, thins toward the axis (the jet stays
  // clear inside) and is cut off outside the cone and at the back.
  float field(vec3 q) {
    float zf = (q.z - uApexZ) / uLen;
    if (zf <= 0.0 || zf >= 1.0) return 0.0;
    float rc = uRad * zf;
    float r = length(q.xy);
    float d = rc - r;
    if (d < 0.0) return 0.0;
    float shell = exp(-d / 0.9) * smoothstep(0.0, 0.25, d);
    float ang = atan(q.y, q.x);
    vec3 np = vec3(cos(ang) * 3.4, sin(ang) * 3.4, q.z * 0.55 - uTime * uRush + d * 0.5);
    float tear = smoothstep(0.42, 0.66, fbm3(np));
    float ends = smoothstep(0.0, 0.05, zf) * (1.0 - smoothstep(0.92, 0.985, zf));
    return shell * (0.05 + 0.95 * tear) * ends;
  }

  void main() {
    vec3 ro = (uAnchorInv * vec4(cameraPosition, 1.0)).xyz;
    vec3 hit = (uAnchorInv * vec4(vWorldPos, 1.0)).xyz;
    vec3 rd = hit - ro;
    float segLen = length(rd);
    if (segLen < 1e-4) discard;
    rd /= segLen;
    float za = uApexZ;
    float zb = uApexZ + uLen;
    float t0 = 0.0;
    float t1 = segLen;
    if (abs(rd.z) > 1e-5) {
      float ta = (za - ro.z) / rd.z;
      float tb = (zb - ro.z) / rd.z;
      t0 = max(t0, min(ta, tb));
      t1 = min(t1, max(ta, tb));
    } else if (ro.z < za || ro.z > zb) {
      discard;
    }
    if (t1 <= t0) discard;

    vec3 sunL = normalize(uSunDir);
    float cosT = dot(rd, sunL);
    float phase = 0.16 + 0.84 * pow(max(cosT, 0.0), 3.0);

    const int STEPS = 28;
    float dt = (t1 - t0) / float(STEPS);
    float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    vec3 acc = vec3(0.0);
    float trans = 1.0;
    for (int i = 0; i < STEPS; i++) {
      vec3 q = ro + rd * (t0 + (float(i) + jitter) * dt);
      float dens = field(q);
      if (dens > 0.002) {
        float a = 1.0 - exp(-dens * uDensity * dt);
        // Cheap self-shadowing toward the sun, plus sky ambient from above.
        float shadow = field(q + sunL * 2.4);
        float sunVis = exp(-shadow * uDensity * 2.4);
        vec2 dir2 = q.xy / max(length(q.xy), 1e-3);
        vec3 amb = mix(uHorizon, uZenith, clamp(0.5 + 0.5 * dir2.y, 0.0, 1.0));
        vec3 light = amb * 0.92 + uSunColor * sunVis * phase * 1.55;
        acc += trans * a * light;
        trans *= 1.0 - a;
        if (trans < 0.02) break;
      }
    }
    float alpha = 1.0 - trans;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(acc / alpha, alpha * uOpacity);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const SPRAY_VERT = /* glsl */ `
  attribute float aAlpha;
  attribute float aSize;
  uniform float uProj;
  varying float vAlpha;
  void main() {
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mv;
    gl_PointSize = clamp(aSize * uProj / max(-mv.z, 1.0), 1.0, 480.0);
    vAlpha = aAlpha;
  }
`;
const SPRAY_FRAG = /* glsl */ `
  precision highp float;
  varying float vAlpha;
  uniform vec3 uColor;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    if (d > 1.0 || vAlpha < 0.003) discard;
    float soft = pow(1.0 - d, 1.7);
    gl_FragColor = vec4(uColor, soft * vAlpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const HEAT_VERT = /* glsl */ `
  varying vec2 vUvH;
  void main() { vUvH = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
`;
const HEAT_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUvH;
  uniform float uOpacity;
  uniform float uTime;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
  float noise(vec2 p) { vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hash(i), hash(i + vec2(1,0)), f.x), mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y); }
  void main() {
    float x = vUvH.x;
    float y = vUvH.y;
    float wav = noise(vec2(x * 9.0, y * 3.0 - uTime * 2.2)) * 0.55 + noise(vec2(x * 22.0 + 3.0, y * 6.0 - uTime * 3.6)) * 0.45;
    float mask = smoothstep(0.0, 0.2, x) * smoothstep(1.0, 0.7, x) * smoothstep(0.0, 0.3, y) * smoothstep(1.0, 0.6, y);
    float streak = smoothstep(0.35, 0.8, wav) * mask;
    gl_FragColor = vec4(vec3(0.82, 0.86, 0.95), streak * uOpacity * 0.36);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

function makeGlowTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.22, 'rgba(255,240,190,0.95)');
  g.addColorStop(0.5, 'rgba(255,140,50,0.55)');
  g.addColorStop(1, 'rgba(255,80,10,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface ExplosionSprite {
  sprite: THREE.Sprite;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  startScale: number;
  endScale: number;
}

interface Explosion {
  sprites: ExplosionSprite[];
  ring: THREE.Mesh;
  life: number;
  maxLife: number;
  ringScale: number;
}

export interface Flare {
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  sprite: THREE.Sprite;
}

interface BoomRing {
  mesh: THREE.Mesh;
  life: number;
  maxLife: number;
  speed: number;
}

/**
 * Aerodynamic and combat effects. All trails are driven by live flight data
 * (G load, angle of attack, Mach number, afterburner level, health, humidity).
 */
export class Effects {
  readonly group = new THREE.Group();
  readonly flares: Flare[] = [];
  private scene: THREE.Scene;
  private vortexL: RibbonTrail;
  private vortexR: RibbonTrail;
  private smoke: RibbonTrail;
  private sheetMesh: THREE.Mesh;
  private sheetMat: THREE.MeshBasicMaterial;
  private anchor = new THREE.Group();
  private cone: THREE.Mesh;
  private coneMat: THREE.ShaderMaterial;
  private sky: SkySystem | null;
  private renderer: THREE.WebGLRenderer | null;
  private sprayMat: THREE.ShaderMaterial;
  private sprayPoints: THREE.Points;
  private sprayGeo: THREE.BufferGeometry;
  private sprayP = new Float32Array(SPRAY_MAX * 3);
  private sprayV = new Float32Array(SPRAY_MAX * 3);
  private sprayAge = new Float32Array(SPRAY_MAX);
  private sprayLife = new Float32Array(SPRAY_MAX);
  private sprayAmp = new Float32Array(SPRAY_MAX);
  private sprayOutPos = new Float32Array(SPRAY_MAX * 3);
  private sprayOutAlpha = new Float32Array(SPRAY_MAX);
  private sprayOutSize = new Float32Array(SPRAY_MAX);
  private sprayHead = 0;
  private sprayEmit = 0;
  private sprayActive = 0;
  private tmpR = new THREE.Vector3();
  private tmpF = new THREE.Vector3();
  private tmpColor = new THREE.Color();
  private tmpColor2 = new THREE.Color();
  private tmpVec2 = new THREE.Vector2();
  private diamonds: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; z: number; col: number; idx: number }[] = [];
  private heatPlanes: { mesh: THREE.Mesh; mat: THREE.ShaderMaterial; engine: 'L' | 'R'; off: number }[] = [];
  private abLight: THREE.PointLight;
  private booms: BoomRing[] = [];
  private explosions: Explosion[] = [];
  private glowTex: THREE.CanvasTexture;
  private rng = new RNG(7719);
  private time = 0;
  private lastMach = 0;
  private wasSupersonic = false;
  private tmp = new THREE.Vector3();
  private tmp2 = new THREE.Vector3();
  private tmpQ = new THREE.Quaternion();
  private zAxis = new THREE.Vector3(0, 0, 1);

  constructor(scene: THREE.Scene, sky: SkySystem | null = null, renderer: THREE.WebGLRenderer | null = null) {
    this.scene = scene;
    this.sky = sky;
    this.renderer = renderer;
    this.group.name = 'aerodynamic-effects';
    scene.add(this.group);
    this.vortexL = new RibbonTrail(scene, { maxPoints: 45, maxAge: 1.2, startWidth: 0.2, growth: 1.0, step: 1.2, color: 0xf2f7ff, opacity: 0.85, additive: true });
    this.vortexR = new RibbonTrail(scene, { maxPoints: 45, maxAge: 1.2, startWidth: 0.2, growth: 1.0, step: 1.2, color: 0xf2f7ff, opacity: 0.85, additive: true });
    // Torn sheet of cloud on top of the wings above 5 g.
    this.sheetMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false });
    this.sheetMesh = new THREE.Mesh(new THREE.PlaneGeometry(12, 6), this.sheetMat);
    this.sheetMesh.visible = false;
    this.sheetMesh.renderOrder = 7;
    scene.add(this.sheetMesh);
    this.smoke = new RibbonTrail(scene, { maxPoints: 44, maxAge: 4.0, startWidth: 0.9, growth: 2.2, step: 3.0, color: 0x2a2c31, opacity: 0.72 });
    this.glowTex = makeGlowTexture();

    // ---- Mach vapour cone (attached to an FX anchor that follows the aircraft) ----
    this.anchor = new THREE.Group();
    this.anchor.matrixAutoUpdate = true;
    scene.add(this.anchor);
    this.coneMat = new THREE.ShaderMaterial({
      vertexShader: CONE_VERT,
      fragmentShader: CONE_FRAG,
      uniforms: {
        uAnchorInv: { value: new THREE.Matrix4() },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color(1, 1, 1) },
        uZenith: { value: new THREE.Color(0.05, 0.15, 0.45) },
        uHorizon: { value: new THREE.Color(0.55, 0.68, 0.85) },
        uApexZ: { value: CONE_APEX_Z },
        uOpacity: { value: 0 },
        uDensity: { value: 0.3 },
        uTime: { value: 0 },
        uRush: { value: 14 },
        uLen: { value: CONE_LEN },
        uRad: { value: CONE_RAD },
      },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.BackSide,
      blending: THREE.NormalBlending,
    });
    // Proxy box around the cone volume. It is not drawn; the fragment shader
    // marches the view ray through the cone in anchor space.
    const coneGeo = new THREE.BoxGeometry(CONE_RAD * 2 + 4, CONE_RAD * 2 + 4, CONE_LEN + 2);
    this.cone = new THREE.Mesh(coneGeo, this.coneMat);
    this.cone.position.set(0, 0, CONE_APEX_Z + CONE_LEN / 2);
    this.cone.frustumCulled = false;
    this.cone.visible = false;
    this.cone.renderOrder = 9;
    this.anchor.add(this.cone);

    // ---- Surface spray walls (pooled point puffs) --------------------------
    this.sprayGeo = new THREE.BufferGeometry();
    this.sprayGeo.setAttribute('position', new THREE.BufferAttribute(this.sprayOutPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.sprayGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.sprayOutAlpha, 1).setUsage(THREE.DynamicDrawUsage));
    this.sprayGeo.setAttribute('aSize', new THREE.BufferAttribute(this.sprayOutSize, 1).setUsage(THREE.DynamicDrawUsage));
    this.sprayMat = new THREE.ShaderMaterial({
      vertexShader: SPRAY_VERT,
      fragmentShader: SPRAY_FRAG,
      uniforms: { uProj: { value: 700 }, uColor: { value: new THREE.Color(0.9, 0.94, 1.0) } },
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
    });
    this.sprayPoints = new THREE.Points(this.sprayGeo, this.sprayMat);
    this.sprayPoints.frustumCulled = false;
    this.sprayPoints.renderOrder = 8;
    this.group.add(this.sprayPoints);

    // ---- Shock diamonds (two engine columns × six cells) -------------------
    const diaGeo = new THREE.OctahedronGeometry(0.3, 0);
    for (let engine = 0; engine < 2; engine++) {
      for (let i = 0; i < 7; i++) {
        const mat = new THREE.MeshBasicMaterial({ color: i % 2 === 0 ? 0xfff1cf : 0xff9b46, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
        const mesh = new THREE.Mesh(diaGeo, mat);
        mesh.visible = false;
        mesh.frustumCulled = false;
        mesh.renderOrder = 9;
        this.diamonds.push({ mesh, mat, z: 0, col: engine, idx: i });
        this.anchor.add(mesh);
      }
    }

    // ---- Engine heat-haze billboards ---------------------------------------
    for (let i = 0; i < 2; i++) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: HEAT_VERT,
        fragmentShader: HEAT_FRAG,
        uniforms: { uOpacity: { value: 0 }, uTime: { value: 0 } },
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(8, 8), mat);
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.renderOrder = 7;
      scene.add(mesh);
      this.heatPlanes.push({ mesh, mat, engine: i === 0 ? 'L' : 'R', off: 8.5 });
    }
    this.abLight = new THREE.PointLight(0xff9a52, 0, 90, 2);
    scene.add(this.abLight);

    const boomGeo = new THREE.RingGeometry(0.86, 1.0, 72);
    // Prime the pools with reusable geometry; rings are created on demand.
    void boomGeo;
  }

  /** Call every frame while flying. */
  update(dt: number, camera: THREE.Camera, flight: FlightModel, model: AircraftModel | null, humidity: number, modelHidden: boolean): void {
    this.time += dt;
    const cameraPos = camera.position;

    // ---- Anchor follows aircraft attitude --------------------------------
    this.anchor.position.copy(flight.position);
    this.anchor.quaternion.copy(flight.quaternion);
    this.anchor.updateMatrixWorld(true);

    // ---- Wingtip vortices --------------------------------------------------
    if (model) {
      model.group.updateMatrixWorld(true);
      const wl = model.wingtipL.getWorldPosition(this.tmp).clone();
      const wr = model.wingtipR.getWorldPosition(this.tmp2).clone();
      const gLoad = Math.abs(flight.gForce);
      const speedK = smoothstep(70, 150, flight.speed);
      let vortexStrength = 0.15 + clamp((gLoad - 1.0) / 5.0, 0, 0.85) + clamp((flight.alpha - 0.105) * 2.8, 0, 0.5);
      vortexStrength *= (0.38 + 0.62 * clamp(humidity, 0, 1));
      vortexStrength += clamp((flight.speed - 180) / 260, 0, 0.35) * humidity * 0.35;
      vortexStrength *= speedK;
      if (flight.stalled) vortexStrength = Math.max(vortexStrength, 0.45 * humidity);
      const emit = vortexStrength > 0.1 && flight.speed > 65;
      this.vortexL.update(dt, wl, emit, vortexStrength, camera, false);
      this.vortexR.update(dt, wr, emit, vortexStrength, camera, false);
      if (this.sky) {
        this.vortexL.material.uniforms.uSunDir.value.copy(this.sky.sunDir);
        this.vortexR.material.uniforms.uSunDir.value.copy(this.sky.sunDir);
      }
      // Torn cloud sheet on top of the wings above 5 g.
      const sheetOn = gLoad > 5 && flight.speed > 65;
      this.sheetMesh.visible = sheetOn;
      if (sheetOn) {
        this.sheetMat.opacity = clamp((gLoad - 5) / 2, 0, 0.6);
        this.sheetMesh.position.copy(flight.position);
        this.sheetMesh.quaternion.copy(flight.quaternion);
        this.sheetMesh.position.y += 1.5;
        this.sheetMesh.scale.set(1 + clamp((flight.speed - 100) / 200, 0, 1), 1, 1);
      }
    } else {
      this.vortexL.update(dt, this.tmp.set(0, -9999, 0), false, 0, camera);
      this.vortexR.update(dt, this.tmp.set(0, -9999, 0), false, 0, camera);
      this.sheetMesh.visible = false;
    }

    // ---- Damage smoke -------------------------------------------------------
    const smokeStrength = flight.health < 55 ? clamp((55 - flight.health) / 40, 0.25, 1) * 0.9 : 0;
    if (model) {
      const tsm = model.engineL.getWorldPosition(this.tmp).clone().lerp(model.engineR.getWorldPosition(this.tmp2), 0.5);
      this.smoke.update(dt, tsm, smokeStrength > 0.05, smokeStrength, camera);
    } else {
      this.smoke.update(dt, this.tmp.set(0, -9999, 0), false, 0, camera);
    }

    // ---- Vapour cone (player only; Effects only ever sees the player jet) ---
    // Nothing below Mach 0.88, complete at Mach 0.95.
    const mach = flight.mach;
    const gate = smoothstep(0.88, 0.95, mach);
    const cu = this.coneMat.uniforms;
    cu.uOpacity.value = gate;
    cu.uTime.value = this.time;
    cu.uRush.value = 12 + flight.speed * 0.014;
    (cu.uAnchorInv.value as THREE.Matrix4).copy(this.anchor.matrixWorld).invert();
    if (this.sky) {
      this.tmpQ.copy(flight.quaternion).invert();
      (cu.uSunDir.value as THREE.Vector3).copy(this.sky.sunDir).applyQuaternion(this.tmpQ).normalize();
      (cu.uSunColor.value as THREE.Color).copy(this.sky.colors.sun);
      (cu.uZenith.value as THREE.Color).copy(this.sky.colors.zenith);
      (cu.uHorizon.value as THREE.Color).copy(this.sky.colors.horizon);
      // Damp air makes the mist denser.
      cu.uDensity.value = 1.0 + 0.4 * clamp(humidity, 0, 1);
    }
    this.cone.visible = gate > 0.001;

    // ---- Surface spray walls -------------------------------------------------
    // Faster than 255 m/s and lower than 95 m over water: two walls of spray,
    // one on each side of the track, rising to ~30 m and falling back in 2 s.
    const overWater = flight.position.y < 95 && terrainHeight(flight.position.x, flight.position.z) <= 0;
    const spraying = overWater && flight.speed > 255 && !flight.onDeck;
    if (spraying) {
      this.tmpF.set(0, 0, -1).applyQuaternion(flight.quaternion);
      this.tmpR.set(1, 0, 0).applyQuaternion(flight.quaternion);
      const halfSpan = flight.spec.wingspan * 0.5;
      const behind = flight.spec.length * 0.42;
      // Emitter pairs per second; at ~270 m/s this is one pair every ~4 m.
      this.sprayEmit += dt * 64;
      const pairs = Math.min(4, Math.floor(this.sprayEmit));
      this.sprayEmit -= Math.floor(this.sprayEmit);
      for (let e = 0; e < pairs; e++) {
        for (let side = -1; side <= 1; side += 2) {
          const i = this.sprayHead;
          this.sprayHead = (this.sprayHead + 1) % SPRAY_MAX;
          const k = i * 3;
          // Just behind the jet, at the water surface, one on each side.
          const lateral = halfSpan + 1.0 + this.rng.next() * 3.0;
          this.sprayP[k] = flight.position.x + this.tmpR.x * side * lateral - this.tmpF.x * behind + (this.rng.next() - 0.5) * 3;
          this.sprayP[k + 1] = 0.4;
          this.sprayP[k + 2] = flight.position.z + this.tmpR.z * side * lateral - this.tmpF.z * behind + (this.rng.next() - 0.5) * 3;
          // The spray keeps most of the jet's forward speed, so the wall stays
          // beside and behind the aircraft instead of vanishing at once.
          const along = flight.speed * 0.86;
          this.sprayV[k] = this.tmpF.x * along + this.tmpR.x * side * (6 + this.rng.next() * 9) + (this.rng.next() - 0.5) * 4;
          this.sprayV[k + 1] = SPRAY_V0 * (0.94 + this.rng.next() * 0.1);
          this.sprayV[k + 2] = this.tmpF.z * along + this.tmpR.z * side * (6 + this.rng.next() * 9) + (this.rng.next() - 0.5) * 4;
          this.sprayAge[i] = 0;
          this.sprayLife[i] = 2.0;
          this.sprayAmp[i] = 0.75 + this.rng.next() * 0.35;
        }
      }
    }
    if (spraying || this.sprayActive > 0) {
      const g = SPRAY_DECEL * dt;
      const drag = Math.exp(-0.15 * dt);
      let active = 0;
      for (let i = 0; i < SPRAY_MAX; i++) {
        const life = this.sprayLife[i];
        const age = this.sprayAge[i];
        if (life <= 0 || age >= life) {
          this.sprayOutAlpha[i] = 0;
          this.sprayOutSize[i] = 0;
          continue;
        }
        const k = i * 3;
        let a = age + dt;
        if (a >= life) {
          this.sprayOutAlpha[i] = 0;
          this.sprayOutSize[i] = 0;
          continue;
        }
        active++;
        this.sprayV[k + 1] -= g;
        this.sprayV[k] *= drag;
        this.sprayV[k + 2] *= drag;
        this.sprayP[k] += this.sprayV[k] * dt;
        this.sprayP[k + 1] = Math.max(0.2, this.sprayP[k + 1] + this.sprayV[k + 1] * dt);
        this.sprayP[k + 2] += this.sprayV[k + 2] * dt;
        this.sprayAge[i] = a;
        const t = a / life;
        this.sprayOutPos[k] = this.sprayP[k];
        this.sprayOutPos[k + 1] = this.sprayP[k + 1];
        this.sprayOutPos[k + 2] = this.sprayP[k + 2];
        const grow = Math.pow(t, 0.55);
        this.sprayOutSize[i] = lerp(2.4, 10.5, grow);
        const env = smoothstep(0, 0.06, t) * Math.pow(1 - t, 1.25);
        this.sprayOutAlpha[i] = 0.5 * env * this.sprayAmp[i];
      }
      this.sprayActive = active;
      (this.sprayGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.sprayGeo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
      (this.sprayGeo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
    }
    // Point size scale and spray lighting follow the camera and the sky.
    const drawH = this.renderer ? this.renderer.getDrawingBufferSize(this.tmpVec2).y : 720;
    this.sprayMat.uniforms.uProj.value = camera.projectionMatrix.elements[5] * 0.5 * drawH;
    if (this.sky) {
      this.tmpColor.copy(this.sky.colors.sun).multiplyScalar(0.78);
      this.tmpColor2.copy(this.sky.colors.horizon).lerp(this.sky.colors.zenith, 0.35);
      this.tmpColor.add(this.tmpColor2.multiplyScalar(0.42));
      (this.sprayMat.uniforms.uColor.value as THREE.Color).copy(this.tmpColor);
    }

    // ---- Shock diamonds, heat haze, engine light ---------------------------
    const ab = flight.afterburnerLevel;
    const flick = 0.88 + 0.12 * Math.sin(this.time * 61.0);
    if (model) {
      const exitZ = model.engineL.position.z;
      const engineL = model.engineL.position;
      const engineR = model.engineR.position;
      const spacing = flight.spec.id === 'darkstar' ? 1.9 : flight.spec.id === 'f14' ? 1.35 : 1.15;
      const size = flight.spec.id === 'darkstar' ? 1.9 : flight.spec.id === 'f14' ? 1.2 : 1.0;
      for (const d of this.diamonds) {
        const e = d.col === 0 ? engineL : engineR;
        d.mesh.position.set(e.x, e.y, exitZ + spacing * 0.9 + d.idx * spacing);
        const k = clamp(ab * 1.25 - d.idx * 0.09, 0, 1) * flick;
        d.mat.opacity = k * (d.idx === 0 ? 0.95 : 0.8);
        d.mesh.visible = k > 0.03;
        d.mesh.scale.set(size * (1 - d.idx * 0.07), size * (1 - d.idx * 0.07), size * 1.7);
        d.mat.color.setHex(d.idx % 2 === 0 ? (flight.heat > 95 ? 0xffd9a0 : 0xfff3d6) : (d.col === 0 ? 0xff9a46 : 0x8fc0ff));
      }
      for (const hp of this.heatPlanes) {
        const e = hp.engine === 'L' ? engineL : engineR;
        hp.mesh.position.copy(e).applyMatrix4(this.anchor.matrixWorld);
        // Move back along the engine exhaust axis.
        this.tmp.set(0, 0, 1).applyQuaternion(this.anchor.quaternion);
        hp.mesh.position.addScaledVector(this.tmp, hp.off);
        hp.mesh.quaternion.copy(camera.quaternion);
        const k = ab > 0.06 ? clamp(ab * 0.9, 0, 1) * (flight.spec.id === 'darkstar' ? 1.25 : 0.8) : 0;
        hp.mat.uniforms.uOpacity.value = k;
        hp.mat.uniforms.uTime.value = this.time;
        hp.mesh.visible = k > 0.02 && !modelHidden;
        const s = flight.spec.id === 'darkstar' ? 1.5 : 1.0;
        hp.mesh.scale.set(s * (0.85 + ab * 0.4), s * (0.9 + ab * 0.7), 1);
      }
      this.tmp.set(0, 0.1, exitZ + 5).applyMatrix4(this.anchor.matrixWorld);
      this.abLight.position.copy(this.tmp);
      this.abLight.intensity = ab * (flight.spec.id === 'darkstar' ? 380 : 210);
      this.abLight.color.setHex(flight.spec.id === 'darkstar' ? 0x9fc8ff : 0xff9a52);
    } else {
      for (const d of this.diamonds) d.mesh.visible = false;
      for (const hp of this.heatPlanes) hp.mesh.visible = false;
      this.abLight.intensity = 0;
    }

    // ---- Sonic boom rings on Mach 1 crossing --------------------------------
    const supersonic = mach > 1.02 && flight.speed > 300;
    if (supersonic && !this.wasSupersonic) {
      const fwd = flight.getForward(new THREE.Vector3());
      this.spawnBoomRing(flight.position.clone(), fwd, flight.spec.id === 'darkstar' ? 0.85 : 0.55);
      this.spawnBoomRing(flight.position.clone().addScaledVector(fwd, -18), fwd, 0.4);
    }
    this.wasSupersonic = supersonic;
    this.lastMach = mach;

    // ---- Boom rings ---------------------------------------------------------
    for (let i = this.booms.length - 1; i >= 0; i--) {
      const b = this.booms[i];
      b.life += dt;
      const k = b.life / b.maxLife;
      b.mesh.scale.setScalar(8 + k * b.speed);
      (b.mesh.material as THREE.MeshBasicMaterial).opacity = 0.62 * Math.pow(1 - k, 1.6);
      if (k >= 1) {
        this.scene.remove(b.mesh);
        b.mesh.geometry.dispose();
        (b.mesh.material as THREE.Material).dispose();
        this.booms.splice(i, 1);
      }
    }

    // ---- Explosions ---------------------------------------------------------
    for (let i = this.explosions.length - 1; i >= 0; i--) {
      const ex = this.explosions[i];
      ex.life += dt;
      for (const s of ex.sprites) {
        s.life += dt;
        const k = clamp(s.life / s.maxLife, 0, 1);
        s.sprite.position.addScaledVector(s.vel, dt);
        s.vel.multiplyScalar(Math.exp(-1.8 * dt));
        s.vel.y -= 2.0 * dt;
        s.sprite.scale.setScalar(lerp(s.startScale, s.endScale, Math.pow(k, 0.55)));
        (s.sprite.material as THREE.SpriteMaterial).opacity = Math.pow(1 - k, 1.2) * 0.95;
      }
      const kr = clamp(ex.life / ex.maxLife, 0, 1);
      ex.ring.scale.setScalar(6 + kr * ex.ringScale);
      (ex.ring.material as THREE.MeshBasicMaterial).opacity = 0.5 * Math.pow(1 - kr, 1.5);
      ex.ring.lookAt(cameraPos);
      if (ex.life >= ex.maxLife) {
        for (const s of ex.sprites) {
          this.scene.remove(s.sprite);
          (s.sprite.material as THREE.SpriteMaterial).dispose();
        }
        this.scene.remove(ex.ring);
        ex.ring.geometry.dispose();
        (ex.ring.material as THREE.Material).dispose();
        this.explosions.splice(i, 1);
      }
    }

    // ---- Flares -------------------------------------------------------------
    for (let i = this.flares.length - 1; i >= 0; i--) {
      const f = this.flares[i];
      f.life += dt;
      f.vel.multiplyScalar(Math.exp(-1.1 * dt));
      f.vel.y -= 5.0 * dt;
      f.pos.addScaledVector(f.vel, dt);
      f.sprite.position.copy(f.pos);
      const k = f.life / f.maxLife;
      const flicker = 0.75 + 0.25 * Math.sin(this.time * 42 + i * 2.3);
      f.sprite.scale.setScalar(lerp(15, 6, k) * flicker);
      (f.sprite.material as THREE.SpriteMaterial).opacity = Math.pow(1 - k, 0.9) * 0.95;
      if (k >= 1) {
        this.scene.remove(f.sprite);
        (f.sprite.material as THREE.SpriteMaterial).dispose();
        this.flares.splice(i, 1);
      }
    }
  }

  spawnBoomRing(position: THREE.Vector3, forward: THREE.Vector3, maxLife: number): void {
    const geo = new THREE.RingGeometry(0.86, 1.0, 72);
    const mat = new THREE.MeshBasicMaterial({ color: 0xeaf4ff, transparent: true, opacity: 0.62, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(position);
    mesh.quaternion.setFromUnitVectors(this.zAxis, forward.clone().normalize());
    mesh.scale.setScalar(8);
    mesh.renderOrder = 9;
    this.scene.add(mesh);
    this.booms.push({ mesh, life: 0, maxLife: maxLife, speed: 170 + this.rng.next() * 90 });
  }

  spawnExplosion(position: THREE.Vector3, scale = 1): void {
    const sprites: ExplosionSprite[] = [];
    const count = 11;
    for (let i = 0; i < count; i++) {
      const mat = new THREE.SpriteMaterial({ map: this.glowTex, color: i < 4 ? 0xfff2cf : 0xff8a3c, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
      const sp = new THREE.Sprite(mat);
      sp.position.copy(position);
      sp.renderOrder = 11;
      const dir = new THREE.Vector3(this.rng.range(-1, 1), this.rng.range(-0.8, 1), this.rng.range(-1, 1)).normalize();
      const speed = this.rng.range(8, 44) * scale;
      const maxLife = this.rng.range(0.65, 1.5);
      const startScale = this.rng.range(4, 9) * scale;
      const endScale = this.rng.range(18, 36) * scale;
      sp.scale.setScalar(startScale);
      sp.userData.ignoreFog = true;
      this.scene.add(sp);
      sprites.push({ sprite: sp, vel: dir.multiplyScalar(speed), life: 0, maxLife, startScale, endScale });
    }
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xfff0d8, transparent: true, opacity: 0.5, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
    const ring = new THREE.Mesh(new THREE.RingGeometry(0.86, 1.0, 48), ringMat);
    ring.position.copy(position);
    ring.scale.setScalar(6);
    this.scene.add(ring);
    this.explosions.push({ sprites, ring, life: 0, maxLife: 1.25 * Math.max(0.8, maxLifeFactor(sprites)), ringScale: 95 * scale });
  }

  spawnFlares(position: THREE.Vector3, baseVelocity: THREE.Vector3): void {
    for (let i = 0; i < 6; i++) {
      const mat = new THREE.SpriteMaterial({ map: this.glowTex, color: 0xfff0cf, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false });
      const sp = new THREE.Sprite(mat);
      const p = position.clone().add(new THREE.Vector3(this.rng.range(-3, 3), this.rng.range(-2, 2), this.rng.range(-3, 3)));
      sp.position.copy(p);
      sp.scale.setScalar(13);
      sp.renderOrder = 12;
      this.scene.add(sp);
      const v = baseVelocity.clone().multiplyScalar(0.45).add(new THREE.Vector3(this.rng.range(-32, 32), this.rng.range(-8, 26), this.rng.range(-32, 32)));
      this.flares.push({ pos: p, vel: v, life: 0, maxLife: this.rng.range(1.7, 2.6), sprite: sp });
    }
  }

  /** True when a hostile missile near `pos` is within range of a burning flare. */
  flareDecoy(pos: THREE.Vector3, radius: number): boolean {
    for (const f of this.flares) {
      if (f.life > 0.08 && f.life < 1.5 && f.pos.distanceTo(pos) < radius) return true;
    }
    return false;
  }

  reset(): void {
    this.vortexL.clear();
    this.vortexR.clear();
    this.smoke.clear();
    this.cone.visible = false;
    this.sprayAge.fill(0);
    this.sprayLife.fill(0);
    this.sprayOutAlpha.fill(0);
    this.sprayOutSize.fill(0);
    this.sprayHead = 0;
    this.sprayEmit = 0;
    this.sprayActive = 0;
    (this.sprayGeo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
    (this.sprayGeo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
    for (const d of this.diamonds) d.mesh.visible = false;
    for (const hp of this.heatPlanes) hp.mesh.visible = false;
    this.abLight.intensity = 0;
    for (const b of this.booms) {
      this.scene.remove(b.mesh);
      b.mesh.geometry.dispose();
      (b.mesh.material as THREE.Material).dispose();
    }
    this.booms = [];
    for (const ex of this.explosions) {
      for (const s of ex.sprites) {
        this.scene.remove(s.sprite);
        (s.sprite.material as THREE.SpriteMaterial).dispose();
      }
      this.scene.remove(ex.ring);
    }
    this.explosions = [];
    for (const f of this.flares) {
      this.scene.remove(f.sprite);
      (f.sprite.material as THREE.SpriteMaterial).dispose();
    }
    this.flares.length = 0;
    this.wasSupersonic = false;
    this.lastMach = 0;
  }
}

function maxLifeFactor(sprites: ExplosionSprite[]): number {
  let m = 0.8;
  for (const s of sprites) m = Math.max(m, s.maxLife);
  return m;
}
