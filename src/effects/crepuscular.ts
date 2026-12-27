import * as THREE from 'three';

const RAY_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const RAY_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D tDepth;
  uniform vec2 uSunPos;      // screen space [0,1]
  uniform float uAspect;
  uniform vec3 uSunColor;
  uniform float uStrength;
  uniform float uMist;
  uniform float uNear;
  uniform float uFar;
  uniform vec2 uTexel;
  const int SAMPLES = 56;
  void main() {
    vec2 uv = vUv;
    vec2 delta = (uv - uSunPos) / float(SAMPLES);
    vec2 texCoord = uv;
    float decay = 0.97;
    float illumination = 1.0;
    float occlusion = 0.0;
    float mist = exp(-uv.y * 1.6) * uMist; // thicker near ground (lower screen)
    for (int i = 0; i < SAMPLES; i++) {
      texCoord -= delta;
      if (texCoord.x < 0.0 || texCoord.x > 1.0 || texCoord.y < 0.0 || texCoord.y > 1.0) break;
      float d = texture2D(tDepth, texCoord).r;
      // convert depth to linear-ish: treat anything < 1 as occluder
      float occ = (d < 0.9999) ? 1.0 : 0.0;
      occlusion += occ * illumination;
      illumination *= decay;
    }
    occlusion /= float(SAMPLES);
    // glow most when looking toward the sun: brighter near sun pos
    float sunDist = distance(uv, uSunPos);
    float glow = exp(-sunDist * 2.2);
    float intensity = occlusion * uStrength * (0.4 + 0.6 * glow) * mist;
    gl_FragColor = vec4(uSunColor, clamp(intensity, 0.0, 1.0));
  }
`;

const BLUR_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D tInput;
  uniform vec2 uTexel;
  void main() {
    vec3 c = vec3(0.0);
    float w = 0.0;
    for (int x = -2; x <= 2; x++) {
      for (int y = -2; y <= 2; y++) {
        vec2 o = vec2(float(x), float(y)) * uTexel;
        float ww = exp(-(float(x*x + y*y)) * 0.5);
        c += texture2D(tInput, vUv + o).rgb * ww;
        w += ww;
      }
    }
    gl_FragColor = vec4(c / w, texture2D(tInput, vUv).a);
  }
`;

const COMP_FRAG = /* glsl */ `
  precision highp float;
  varying vec2 vUv;
  uniform sampler2D tScene;
  uniform sampler2D tRays;
  void main() {
    vec4 sc = texture2D(tScene, vUv);
    vec3 rays = texture2D(tRays, vUv).rgb;
    gl_FragColor = vec4(sc.rgb + rays, sc.a);
  }
`;

export class CrepuscularRays {
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.Camera;
  private rtScene: THREE.WebGLRenderTarget | null = null;
  private rtRays: THREE.WebGLRenderTarget | null = null;
  private rtBlur: THREE.WebGLRenderTarget | null = null;
  private rayMat: THREE.ShaderMaterial;
  private blurMat: THREE.ShaderMaterial;
  private compMat: THREE.ShaderMaterial;
  private quad: THREE.Mesh;
  private quadScene: THREE.Scene;
  private quadCamera: THREE.OrthographicCamera;
  private scale = 1 / 3;
  private enabled = true;

  constructor(scene: THREE.Scene, camera: THREE.Camera, renderer: THREE.WebGLRenderer) {
    this.scene = scene;
    this.camera = camera;
    this.renderer = renderer;
    // Lazy: render targets are created on first render() to save memory when disabled.

    this.rayMat = new THREE.ShaderMaterial({
      vertexShader: RAY_VERT,
      fragmentShader: RAY_FRAG,
      uniforms: {
        tDepth: { value: null },
        uSunPos: { value: new THREE.Vector2(0.5, 0.5) },
        uAspect: { value: 1.0 },
        uSunColor: { value: new THREE.Color(0xffc37a) },
        uStrength: { value: 0.6 },
        uMist: { value: 1.0 },
        uNear: { value: 0.1 },
        uFar: { value: 10000 },
        uTexel: { value: new THREE.Vector2(1, 1) },
      },
    });
    this.blurMat = new THREE.ShaderMaterial({
      vertexShader: RAY_VERT,
      fragmentShader: BLUR_FRAG,
      uniforms: {
        tInput: { value: null },
        uTexel: { value: new THREE.Vector2(1, 1) },
      },
    });
    this.compMat = new THREE.ShaderMaterial({
      vertexShader: RAY_VERT,
      fragmentShader: COMP_FRAG,
      uniforms: {
        tScene: { value: null },
        tRays: { value: null },
      },
    });

    const geo = new THREE.PlaneGeometry(2, 2);
    this.quad = new THREE.Mesh(geo, this.rayMat);
    this.quad.frustumCulled = false;
    this.quadScene = new THREE.Scene();
    this.quadScene.add(this.quad);
    this.quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  render(sunDirWorld: THREE.Vector3, sunColor: THREE.Color, strength: number, mist: number): void {
    if (!this.enabled) return;
    if (!this.rtScene!) {
      const w = this.renderer.domElement.width || 1280;
      const h = this.renderer.domElement.height || 720;
      const rw = Math.max(64, Math.floor(w * this.scale));
      const rh = Math.max(64, Math.floor(h * this.scale));
      this.rtScene = new THREE.WebGLRenderTarget(w, h, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, format: THREE.RGBAFormat, depthTexture: new THREE.DepthTexture(w, h) });
      this.rtRays = new THREE.WebGLRenderTarget(rw, rh, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, format: THREE.RGBAFormat });
      this.rtBlur = new THREE.WebGLRenderTarget(rw, rh, { minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, format: THREE.RGBAFormat });
      this.rayMat.uniforms.tDepth.value = this.rtScene!.depthTexture;
      this.rayMat.uniforms.uAspect.value = w / h;
      this.rayMat.uniforms.uTexel.value.set(1 / rw, 1 / rh);
      this.blurMat.uniforms.tInput.value = this.rtRays!.texture;
      this.blurMat.uniforms.uTexel.value.set(1 / rw, 1 / rh);
      this.compMat.uniforms.tScene.value = this.rtScene!.texture;
      this.compMat.uniforms.tRays.value = this.rtBlur!.texture;
    }
    const renderer = this.renderer;
    const w = renderer.domElement.width;
    const h = renderer.domElement.height;

    // 1. Render scene to rtScene (with depth).
    renderer.setRenderTarget(this.rtScene!);
    renderer.clear();
    renderer.render(this.scene, this.camera);

    // 2. Compute sun screen position.
    const sunPos = sunDirWorld.clone().multiplyScalar(1000).add(this.camera.position);
    const proj = sunPos.clone().project(this.camera);
    const sx = (proj.x * 0.5 + 0.5);
    const sy = (proj.y * 0.5 + 0.5);
    this.rayMat.uniforms.uSunPos.value.set(sx, sy);
    this.rayMat.uniforms.uSunColor.value.copy(sunColor);
    this.rayMat.uniforms.uStrength.value = strength;
    this.rayMat.uniforms.uMist.value = mist;

    // 3. Render rays at 1/3.
    this.quad.material = this.rayMat;
    renderer.setRenderTarget(this.rtRays!);
    renderer.clear();
    renderer.render(this.quadScene, this.quadCamera);

    // 4. Blur.
    this.quad.material = this.blurMat;
    this.blurMat.uniforms.tInput.value = this.rtRays!.texture;
    renderer.setRenderTarget(this.rtBlur!);
    renderer.clear();
    renderer.render(this.quadScene, this.quadCamera);

    // 5. Composite to screen.
    this.quad.material = this.compMat;
    this.compMat.uniforms.tScene.value = this.rtScene!.texture;
    this.compMat.uniforms.tRays.value = this.rtBlur!.texture;
    renderer.setRenderTarget(null);
    renderer.clear();
    renderer.render(this.quadScene, this.quadCamera);
  }

  resize(w: number, h: number): void {
    const rw = Math.max(64, Math.floor(w * this.scale));
    const rh = Math.max(64, Math.floor(h * this.scale));
    this.rtScene?.setSize(w, h);
    this.rtRays?.setSize(rw, rh);
    this.rtBlur?.setSize(rw, rh);
    this.rayMat.uniforms.uTexel.value.set(1 / rw, 1 / rh);
    this.blurMat.uniforms.uTexel.value.set(1 / rw, 1 / rh);
  }

  dispose(): void {
    this.rtScene?.dispose();
    this.rtRays?.dispose();
    this.rtBlur?.dispose();
  }
}
