import * as THREE from 'three';
import { DUSK_GLSL, LAND_AIR_SCALE, MIST_GLSL, SKY_LUT_GLSL } from '../world/atmosphere';
import { SHADE_GLSL } from '../world/sunshade';

// ============================================================================
// ATMOSPHERE POST PASS
// ============================================================================
//
// 1. The scene is rendered once into a linear HDR target (with depth).
// 2. Sun beams are marched at 1/3 size: 56 steps from the camera toward the
//    surface (at most 3.6 km). At every step the mist density is read from
//    mistAt() and the mountain shade map says whether that spot is in the sun.
//    Lit mist adds warm light; the result is strongest when looking near the sun.
// 3. The beams are smoothed with a depth-aware filter so they do not bleed
//    across jets and mountain edges.
// 4. The final pass adds aerial perspective (land air is 6x thicker than real
//    air; blue goes first and sky colour comes in), white ground mist, the
//    beams, exposure (the city dusk gets twice the valley exposure) and a soft
//    shoulder that maps brightness so nothing clips to white.

const QUAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const COMMON_RECONSTRUCT = /* glsl */ `
  uniform sampler2D tDepth;
  uniform mat4 uInvProj;
  uniform mat4 uCamWorld;
  uniform vec3 uCamPos;
  vec3 worldFromDepth(vec2 uv, float depth) {
    vec4 vp = uInvProj * vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
    vp /= vp.w;
    return (uCamWorld * vec4(vp.xyz, 1.0)).xyz;
  }
`;

const RAY_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  ${COMMON_RECONSTRUCT}
  uniform sampler2D uShadeTex;
  uniform vec4 uShadeRect;
  uniform float uShadeStrength;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform float uMist;
  uniform float uRayStrength;
  ${MIST_GLSL}
  const int STEPS = 56;
  void main() {
    float depth = texture2D(tDepth, vUv).r;
    vec3 world = worldFromDepth(vUv, depth);
    vec3 rd = normalize(world - uCamPos);
    float sceneDist = depth >= 0.99999 ? 3600.0 : min(3600.0, length(world - uCamPos));
    float dt = sceneDist / float(STEPS);
    vec3 sunDir = normalize(uSunDir);
    float mu = max(dot(rd, sunDir), 0.0);
    // Strong glow when looking toward the sun, with a soft wide lobe.
    float phase = 0.045 + 0.38 * pow(mu, 5.0) + 0.55 * pow(mu, 1.5);
    float jitter = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453);
    vec3 acc = vec3(0.0);
    float trans = 1.0;
    for (int i = 0; i < STEPS; i++) {
      float t = (float(i) + 0.25 + 0.5 * jitter) * dt;
      vec3 p = uCamPos + rd * t;
      vec2 suv = (p.xz - uShadeRect.xy) * uShadeRect.zw;
      float ground = 0.0;
      float sunVis = 1.0;
      if (suv.x >= 0.0 && suv.x <= 1.0 && suv.y >= 0.0 && suv.y <= 1.0) {
        vec4 s = texture2D(uShadeTex, suv);
        ground = max(s.r, 0.0);
        sunVis = mix(1.0, smoothstep(-3.0, 16.0, p.y - s.g), uShadeStrength);
      } else {
        // Outside the shade map: treat as open air above the local height.
        ground = max(p.y - 700.0, 0.0);
      }
      float agl = max(p.y - ground, 0.0);
      float dens = mistAt(agl, p.xz) * uMist;
      float a = 1.0 - exp(-dens * dt * 0.0023);
      acc += trans * a * sunVis * phase;
      trans *= 1.0 - a * 0.5;
      if (trans < 0.04) break;
    }
    gl_FragColor = vec4(uSunColor * acc * uRayStrength * 0.85, 1.0);
  }
`;

const BLUR_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D tInput;
  uniform sampler2D tDepth;
  uniform vec2 uTexel;
  uniform float uNear;
  uniform float uFar;
  float linDepth(float d) {
    float z = d * 2.0 - 1.0;
    return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear));
  }
  void main() {
    float zc = linDepth(texture2D(tDepth, vUv).r);
    vec3 sum = vec3(0.0);
    float wsum = 0.0;
    for (int y = -2; y <= 2; y++) {
      for (int x = -2; x <= 2; x++) {
        vec2 uv = vUv + vec2(float(x), float(y)) * uTexel;
        float zn = linDepth(texture2D(tDepth, uv).r);
        float dz = abs(zn - zc);
        float wDepth = exp(-dz / (0.035 * zc + 2.0));
        float wSpat = exp(-float(x * x + y * y) * 0.22);
        float w = wDepth * wSpat;
        sum += texture2D(tInput, uv).rgb * w;
        wsum += w;
      }
    }
    gl_FragColor = vec4(sum / max(wsum, 1e-4), 1.0);
  }
`;

const COMP_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  ${COMMON_RECONSTRUCT}
  uniform sampler2D tScene;
  uniform sampler2D tRays;
  uniform sampler2D uSkyLut;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  uniform float uExposure;
  uniform float uMist;
  uniform float uDusk;
  uniform float uDuskSky;
  uniform float uAerial;
  ${SKY_LUT_GLSL}
  ${DUSK_GLSL}
  ${MIST_GLSL}
  ${SHADE_GLSL}
  const vec3 BETA_R = vec3(5.8e-6, 13.5e-6, 33.1e-6);
  void main() {
    float depth = texture2D(tDepth, vUv).r;
    vec3 scene = texture2D(tScene, vUv).rgb;
    bool isSky = depth >= 0.99999;
    vec3 col = scene;
    float duskW = uDusk * uDuskSky;
    if (!isSky) {
      vec3 P = worldFromDepth(vUv, depth);
      vec3 toP = P - uCamPos;
      float dist = length(toP);
      vec3 dir = toP / max(dist, 1e-4);

      // ---- Aerial perspective --------------------------------------------
      // Real air, but six times as thick for the land. Blue is removed first
      // and replaced by the sky's own colour along the horizon.
      if (uAerial > 0.001) {
        float altDensity = exp(-max(P.y, 0.0) / 9000.0);
        float airMass = ${LAND_AIR_SCALE.toFixed(1)} * dist * mix(0.5, 1.0, altDensity) * uAerial;
        vec3 T = exp(-BETA_R * airMass);
        vec3 hazeDir = normalize(vec3(dir.x, 0.02, dir.z) + vec3(1e-5));
        vec3 skyC = skyRadiance(hazeDir, uSkyLut, uSunDir) * 0.55;
        // Pink/orange haze in the city dusk.
        float duskPix = uDusk * duskAt(P.xz) * (1.0 - smoothstep(900.0, 3200.0, P.y));
        skyC = mix(skyC, vec3(0.86, 0.46, 0.32) * 0.68, duskPix);
        col = col * T + skyC * (1.0 - T);
      }

      // ---- White mist near the ground -------------------------------------
      float ground = shadeTerrain(P);
      float agl = max(P.y - ground, 0.0);
      float mist = mistAt(agl, P.xz) * uMist;
      float mistF = 1.0 - exp(-dist * 0.00016 * mist);
      vec3 mistCol = mix(skyRadiance(normalize(vec3(dir.x, 0.02, dir.z) + vec3(1e-5)), uSkyLut, uSunDir), vec3(0.86, 0.90, 0.94), 0.55);
      col = mix(col, mistCol * 0.8, clamp(mistF, 0.0, 0.38));

      duskW = max(duskW, uDusk * duskAt(P.xz));
    } else {
      duskW = max(duskW, uDusk * uDuskSky);
    }

    // ---- Sun beams ---------------------------------------------------------
    col += texture2D(tRays, vUv).rgb;

    // ---- Exposure and soft highlight mapping -------------------------------
    // The city dusk gets about twice the valley exposure.
    float expo = uExposure * mix(1.0, 2.0, clamp(duskW, 0.0, 1.0));
    col = max(col, 0.0) * expo;
    // Reinhard shoulder compresses highlights without hard clipping.
    col = col / (1.0 + col);

    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

export interface PostParams {
  sunDir: THREE.Vector3;
  sunColor: THREE.Color;
  skyLut: THREE.Texture;
  shadeTex: THREE.Texture;
  shadeRect: THREE.Vector4;
  shadeStrength: number;
  exposure: number;
  mist: number;
  dusk: number;
  duskSky: number;
  rayStrength: number;
  aerial: number;
}

export class CrepuscularRays {
  private rtScene: THREE.WebGLRenderTarget | null = null;
  private rtRays: THREE.WebGLRenderTarget | null = null;
  private rtBlur: THREE.WebGLRenderTarget | null = null;
  private rtDepthSmall: THREE.WebGLRenderTarget | null = null;
  private rayMat: THREE.ShaderMaterial;
  private blurMat: THREE.ShaderMaterial;
  private compMat: THREE.ShaderMaterial;
  private quad: THREE.Mesh;
  private quadScene: THREE.Scene;
  private quadCamera: THREE.OrthographicCamera;
  private scale = 1 / 3;
  private enabled = true;
  private width = 0;
  private height = 0;
  private tmpMat = new THREE.Matrix4();

  constructor() {
    this.rayMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: RAY_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tDepth: { value: null },
        uInvProj: { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() },
        uCamPos: { value: new THREE.Vector3() },
        uShadeTex: { value: null },
        uShadeRect: { value: new THREE.Vector4() },
        uShadeStrength: { value: 1 },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color(1, 1, 1) },
        uMist: { value: 1 },
        uRayStrength: { value: 0.4 },
      },
    });
    this.blurMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: BLUR_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tInput: { value: null },
        tDepth: { value: null },
        uTexel: { value: new THREE.Vector2(1, 1) },
        uNear: { value: 0.25 },
        uFar: { value: 280000 },
      },
    });
    this.compMat = new THREE.ShaderMaterial({
      vertexShader: QUAD_VERT,
      fragmentShader: COMP_FRAG,
      depthTest: false,
      depthWrite: false,
      uniforms: {
        tScene: { value: null },
        tRays: { value: null },
        tDepth: { value: null },
        uInvProj: { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() },
        uCamPos: { value: new THREE.Vector3() },
        uSkyLut: { value: null },
        uSunDir: { value: new THREE.Vector3(0, 1, 0) },
        uSunColor: { value: new THREE.Color(1, 1, 1) },
        uExposure: { value: 1 },
        uMist: { value: 1 },
        uDusk: { value: 0 },
        uDuskSky: { value: 0 },
        uAerial: { value: 1 },
        uShadeTex: { value: null },
        uShadeRect: { value: new THREE.Vector4() },
        uShadeStrength: { value: 1 },
      },
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.rayMat);
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene();
    this.quadScene.add(this.quad);
    this.quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  setEnabled(v: boolean): void {
    this.enabled = v;
  }

  private ensureTargets(renderer: THREE.WebGLRenderer): void {
    const w = renderer.domElement.width || 1280;
    const h = renderer.domElement.height || 720;
    if (this.rtScene && this.width === w && this.height === h) return;
    this.width = w;
    this.height = h;
    if (this.rtScene) this.rtScene.dispose();
    if (this.rtRays) this.rtRays.dispose();
    if (this.rtBlur) this.rtBlur.dispose();
    if (this.rtDepthSmall) this.rtDepthSmall.dispose();
    const rw = Math.max(64, Math.floor(w * this.scale));
    const rh = Math.max(64, Math.floor(h * this.scale));
    this.rtScene = new THREE.WebGLRenderTarget(w, h, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType,
      depthTexture: new THREE.DepthTexture(w, h),
    });
    this.rtScene.texture.colorSpace = THREE.NoColorSpace;
    this.rtRays = new THREE.WebGLRenderTarget(rw, rh, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType,
      depthBuffer: false,
    });
    this.rtBlur = new THREE.WebGLRenderTarget(rw, rh, {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType,
      depthBuffer: false,
    });
    this.rayMat.uniforms.tDepth.value = this.rtScene.depthTexture;
    this.blurMat.uniforms.tInput.value = this.rtRays.texture;
    this.blurMat.uniforms.tDepth.value = this.rtScene.depthTexture;
    this.blurMat.uniforms.uTexel.value.set(1 / rw, 1 / rh);
    this.compMat.uniforms.tScene.value = this.rtScene.texture;
    this.compMat.uniforms.tRays.value = this.rtBlur.texture;
    this.compMat.uniforms.tDepth.value = this.rtScene.depthTexture;
  }

  /**
   * Render `scene` through the atmosphere pass to the screen.
   * `scene` is normally the game world; the hangar viewer passes its own
   * preview scene with aerial perspective and beams turned off.
   */
  render(scene: THREE.Scene, camera: THREE.Camera, p: PostParams, renderer: THREE.WebGLRenderer): void {
    this.ensureTargets(renderer);
    const w = this.width;
    const h = this.height;
    if (!this.enabled) {
      renderer.setRenderTarget(null);
      renderer.render(scene, camera);
      return;
    }

    // Keep the scene render linear; tone mapping happens in the last pass.
    const prevTone = renderer.toneMapping;
    renderer.toneMapping = THREE.NoToneMapping;

    // 1. Scene into the HDR target with depth.
    renderer.setRenderTarget(this.rtScene!);
    renderer.setClearColor(0x000000, 1);
    renderer.clear();
    renderer.render(scene, camera);

    camera.updateMatrixWorld();
    const invProj = this.tmpMat.copy(camera.projectionMatrix).invert();
    const camWorld = camera.matrixWorld;
    const camPos = camera.position;

    // 2. Sun beams at 1/3 size.
    const ru = this.rayMat.uniforms;
    (ru.uInvProj.value as THREE.Matrix4).copy(invProj);
    (ru.uCamWorld.value as THREE.Matrix4).copy(camWorld);
    (ru.uCamPos.value as THREE.Vector3).copy(camPos);
    (ru.uSunDir.value as THREE.Vector3).copy(p.sunDir);
    (ru.uSunColor.value as THREE.Color).copy(p.sunColor);
    ru.uMist.value = p.mist;
    ru.uRayStrength.value = p.rayStrength;
    ru.uShadeTex.value = p.shadeTex;
    (ru.uShadeRect.value as THREE.Vector4).copy(p.shadeRect);
    ru.uShadeStrength.value = p.shadeStrength;
    this.quad.material = this.rayMat;
    renderer.setRenderTarget(this.rtRays!);
    renderer.clear();
    renderer.render(this.quadScene, this.quadCamera);

    // 3. Depth-aware blur.
    const bu = this.blurMat.uniforms;
    bu.tInput.value = this.rtRays!.texture;
    bu.uNear.value = (camera as THREE.PerspectiveCamera).near ?? 0.25;
    bu.uFar.value = (camera as THREE.PerspectiveCamera).far ?? 280000;
    this.quad.material = this.blurMat;
    renderer.setRenderTarget(this.rtBlur!);
    renderer.clear();
    renderer.render(this.quadScene, this.quadCamera);

    // 4. Composite to the screen.
    const cu = this.compMat.uniforms;
    (cu.uInvProj.value as THREE.Matrix4).copy(invProj);
    (cu.uCamWorld.value as THREE.Matrix4).copy(camWorld);
    (cu.uCamPos.value as THREE.Vector3).copy(camPos);
    cu.uSkyLut.value = p.skyLut;
    (cu.uSunDir.value as THREE.Vector3).copy(p.sunDir);
    (cu.uSunColor.value as THREE.Color).copy(p.sunColor);
    cu.uExposure.value = p.exposure;
    cu.uMist.value = p.mist;
    cu.uDusk.value = p.dusk;
    cu.uDuskSky.value = p.duskSky;
    cu.uAerial.value = p.aerial;
    cu.uShadeTex.value = p.shadeTex;
    (cu.uShadeRect.value as THREE.Vector4).copy(p.shadeRect);
    cu.uShadeStrength.value = p.shadeStrength;
    cu.tRays.value = this.rtBlur!.texture;
    cu.tScene.value = this.rtScene!.texture;
    cu.tDepth.value = this.rtScene!.depthTexture;
    this.quad.material = this.compMat;
    renderer.setRenderTarget(null);
    renderer.clear();
    renderer.render(this.quadScene, this.quadCamera);
    renderer.toneMapping = prevTone;
    void w;
    void h;
  }

  resize(w: number, h: number): void {
    void w;
    void h;
    if (w !== this.width || h !== this.height) this.width = -1;
  }

  dispose(): void {
    this.rtScene?.dispose();
    this.rtRays?.dispose();
    this.rtBlur?.dispose();
    this.rtDepthSmall?.dispose();
  }
}
