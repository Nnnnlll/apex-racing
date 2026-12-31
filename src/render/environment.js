import * as THREE from 'three';

const TIME_PRESETS = {
  noon: {
    elev: 42, azim: 145, zenith: 0x1e509a, mid: 0x5c96d0, horizon: 0xc9dceb, sunGlow: 0xfff5e2, cloudCol: 0xf8fbff, cloudCover: 0.54,
    sunColor: 0xfff2da, sunInt: 2.02, hemiSky: 0x9bc0e0, hemiGnd: 0x5c5847, hemiInt: 0.88,
    fog: 0xc4cfd8, fogDens: 0.00024, exp: 0.90, bloom: 0.28, bloomThresh: 1.18, envInt: 0.60, isNight: false, stars: 0,
    atmoHorizon: 0xcdd6de, atmoMid: 0xbac6d2, atmoZenith: 0xa4b4c4, atmoMaxOpacity: 0.78,
    atmoDens: 0.00024, atmoFalloff: 0.013, mie: 0.16, aoColor: 0x1e2328, aoIntensity: 1.40,
    shadowTint: [0.985, 0.995, 1.015], hiTint: [1.03, 1.01, 0.97], sat: 1.03, contrast: 1.03, shoulder: 0.88,
  },
  dusk: {
    elev: 14.5, azim: 242, zenith: 0x102348, mid: 0x3e6296, horizon: 0xe28a4f, sunGlow: 0xffcf8a, cloudCol: 0xf3c396, cloudCover: 0.48,
    sunColor: 0xffb268, sunInt: 1.48, hemiSky: 0x7c95b4, hemiGnd: 0x554739, hemiInt: 0.82,
    fog: 0xb59e8c, fogDens: 0.00028, exp: 0.96, bloom: 0.34, bloomThresh: 1.12, envInt: 0.56, isNight: false, stars: 0.04,
    atmoHorizon: 0xc8aa90, atmoMid: 0xa29ea2, atmoZenith: 0x7e8896, atmoMaxOpacity: 0.78,
    atmoDens: 0.00032, atmoFalloff: 0.015, mie: 0.30, aoColor: 0x222024, aoIntensity: 1.32,
    shadowTint: [0.99, 0.99, 1.015], hiTint: [1.05, 1.00, 0.93], sat: 1.04, contrast: 1.03, shoulder: 0.88,
  },
  night: {
    elev: -8, azim: 210, zenith: 0x060a14, mid: 0x0d1726, horizon: 0x1a283b, sunGlow: 0x4b87b0, cloudCol: 0x182538, cloudCover: 0.28,
    sunColor: 0x7ea6e0, sunInt: 0.72, hemiSky: 0x28364a, hemiGnd: 0x16191f, hemiInt: 0.80,
    fog: 0x121820, fogDens: 0.00105, exp: 1.06, bloom: 0.48, bloomThresh: 1.04, envInt: 0.68, isNight: true, stars: 0.72,
    atmoHorizon: 0x1a212a, atmoMid: 0x131921, atmoZenith: 0x0d1219, atmoMaxOpacity: 0.82,
    atmoDens: 0.00082, atmoFalloff: 0.011, mie: 0.03, aoColor: 0x0e1218, aoIntensity: 1.25,
    shadowTint: [0.98, 0.99, 1.02], hiTint: [1.03, 1.00, 0.95], sat: 1.02, contrast: 1.02, shoulder: 0.88,
  },
};

const CLOUD_TEX_W = 1024;
const CLOUD_TEX_H = 512;
const CLOUD_Y_START = 32; // dy(32/512) = 0.011875 < 0.012 cutoff (rows 0..31 are always empty)
const CLOUD_BAND_H = 16;
const CLOUD_BANDS = (CLOUD_TEX_H - CLOUD_Y_START) / CLOUD_BAND_H; // 30 staggered bands
const CLOUD_SLICE_INTERVAL = 0.033; // ~30 bands/sec -> full dome refresh ~1.0s

const CLOUD_NOISE_GLSL = /* glsl */ `
  // Isotropic 2D Simplex Gradient Noise (triangular lattice -> ZERO square grid blocks!)
  vec3 mod289v3(vec3 x){ return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec2 mod289v2(vec2 x){ return x - floor(x * (1.0 / 289.0)) * 289.0; }
  vec3 permute3(vec3 x){ return mod289v3(((x * 34.0) + 1.0) * x); }

  float snoise(vec2 v){
    const vec4 C = vec4(0.211324865405187, 0.366025403784439, -0.577350269189626, 0.024390243902439);
    vec2 i = floor(v + dot(v, C.yy));
    vec2 x0 = v - i + dot(i, C.xx);
    vec2 i1 = (x0.x > x0.y) ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    vec4 x12 = x0.xyxy + C.xxzz;
    x12.xy -= i1;
    i = mod289v2(i);
    vec3 p = permute3(permute3(i.y + vec3(0.0, i1.y, 1.0)) + i.x + vec3(0.0, i1.x, 1.0));
    vec3 m = max(0.5 - vec3(dot(x0, x0), dot(x12.xy, x12.xy), dot(x12.zw, x12.zw)), 0.0);
    m = m * m;
    m = m * m;
    vec3 x = 2.0 * fract(p * C.www) - 1.0;
    vec3 h = abs(x) - 0.5;
    vec3 ox = floor(x + 0.5);
    vec3 a0 = x - ox;
    m *= 1.79284291400159 - 0.85373472095314 * (a0 * a0 + h * h);
    vec3 g;
    g.x = a0.x * x0.x + h.x * x0.y;
    g.yz = a0.yz * x12.xz + h.yz * x12.yw;
    return 0.5 + 0.5 * clamp(130.0 * dot(m, g), -1.0, 1.0);
  }

  const mat2 ROT_S = mat2(0.80, 0.60, -0.60, 0.80);

  float fbmCumulus(vec2 p){
    float v = 0.0, a = 0.50;
    for(int i = 0; i < 6; i++){
      v += a * snoise(p);
      p = ROT_S * p * 2.06 + vec2(13.7, 7.9);
      a *= 0.49;
    }
    return v;
  }

  // Billowy domain-warped cloud density: organic wisps & puffy cumulus heads
  float cloudField(vec2 p, vec2 drift){
    vec2 p0 = p + drift;
    vec2 warp = vec2(
      fbmCumulus(p0 * 0.55 + vec2(1.7, 9.2)),
      fbmCumulus(p0 * 0.55 + vec2(8.3, 2.8))
    );
    vec2 pw = p0 + (warp - 0.5) * 1.15;
    float base = fbmCumulus(pw * 0.72);
    // Subtle billowing turbulence for soft fluffy lobes
    float billow = 1.0 - abs(snoise(pw * 1.85 - drift * 1.4) * 2.0 - 1.0);
    float fine = snoise(pw * 4.2 + drift * 1.8);
    return clamp(base * 0.74 + billow * 0.18 + fine * 0.08, 0.0, 1.0);
  }

  // Curved spherical atmospheric cloud-shell intersection (no flat-plane stretching)
  vec2 projectCloudShell(vec3 dir, float alt){
    float R = 1.0;
    float h = max(dir.y, 0.001);
    float t = sqrt(R * R * h * h + 2.0 * R * alt + alt * alt) - R * h;
    return dir.xz * t;
  }
`;

function createCloudBakeMaterial() {
  return new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    fog: false,
    toneMapped: false,
    blending: THREE.NoBlending,
    uniforms: {
      uMid: { value: new THREE.Color(0x3e6296) },
      uHorizon: { value: new THREE.Color(0xe28a4f) },
      uSunGlow: { value: new THREE.Color(0xffcf8a) },
      uCloudCol: { value: new THREE.Color(0xf3c396) },
      uSunDir: { value: new THREE.Vector3(0, 0.2, -1) },
      uTime: { value: 0 },
      uCloudCover: { value: 0.48 },
      uShowSun: { value: 1 },
      uNightBand: { value: 0 },
    },
    vertexShader: `varying vec2 vUv;void main(){vUv=uv;gl_Position=vec4(position.xy,0.0,1.0);}`,
    fragmentShader: `uniform vec3 uMid,uHorizon,uSunGlow,uCloudCol,uSunDir;
      uniform float uTime,uCloudCover,uShowSun,uNightBand; varying vec2 vUv;
      ${CLOUD_NOISE_GLSL}

      void main(){
        float dy = 0.008 + vUv.y * vUv.y * 0.992;
        if(dy <= 0.012 || uCloudCover <= 0.01){
          gl_FragColor = vec4(0.0);
          return;
        }
        float phi = (vUv.x - 0.5) * 6.28318530718;
        float horiz = sqrt(max(0.0, 1.0 - dy * dy));
        vec3 d = vec3(cos(phi) * horiz, dy, sin(phi) * horiz);
        vec3 sd = normalize(uSunDir);
        float mu = max(0.0, dot(d, sd));

        // Layer 2: High-altitude wind-swept feathered cirrus streaks
        vec2 uvHi = projectCloudShell(d, 0.22) * 0.72;
        vec2 driftHi = vec2(uTime * 0.0024, uTime * 0.0011);
        vec2 cirWarp = vec2(snoise(uvHi * 0.9 + driftHi), snoise(uvHi * 0.9 + vec2(4.1, 6.3)));
        float cirrus = fbmCumulus(vec2((uvHi.x + cirWarp.x * 0.45) * 1.45, (uvHi.y + cirWarp.y * 0.35) * 0.52) + driftHi);
        float cirMask = smoothstep(0.55, 0.84, cirrus) * smoothstep(0.035, 0.22, d.y) * smoothstep(0.96, 0.28, d.y) * 0.40;
        vec3 cirCol = mix(uCloudCol * 1.03, uSunGlow * 1.08, pow(mu, 2.0) * 0.58);
        float a1 = cirMask * (1.0 - uNightBand * 0.65);

        vec3 premul = cirCol * a1;
        float alpha = a1;

        // Layer 1: Volumetric organic sunset stratocumulus / cumulus on curved shell
        vec2 uv = projectCloudShell(d, 0.10) * 1.25;
        vec2 drift = vec2(uTime * 0.0042, uTime * 0.0018);
        float dens = cloudField(uv, drift);
        float th = 1.0 - uCloudCover * 0.84;
        float covMask = smoothstep(th, th + 0.30, dens) * smoothstep(0.012, 0.13, d.y);

        if(covMask > 0.002){
          // 3-step sun-direction self-shadowing for 3D puffy volume
          vec2 sunStep = normalize(sd.xz + vec2(0.0001)) * 0.12;
          float dS1 = cloudField(uv + sunStep * 0.55, drift);
          float dS2 = cloudField(uv + sunStep * 1.35, drift);
          float dS3 = cloudField(uv + sunStep * 2.40, drift);
          float shadow = (dens - dS1) * 1.85 + (dens - dS2) * 1.15 + (dens - dS3) * 0.65;
          float sunLit = clamp(0.46 + shadow, 0.0, 1.0);

          // Soft golden/rose silver-lining on thin cloud rims near sun
          float edgeThin = (1.0 - covMask * 0.68) * smoothstep(th - 0.05, th + 0.14, dens);
          float rim = pow(mu, 3.8) * edgeThin;

          vec3 cloudDark = mix(uMid * 0.52, vec3(0.22, 0.20, 0.30), 0.38);
          vec3 cloudMid = mix(uCloudCol * 0.84, uHorizon * 0.98, 0.34);
          vec3 cloudBright = uCloudCol * 1.03 + uSunGlow * (0.14 + 0.28 * pow(mu, 2.4));
          vec3 cloudCol = mix(cloudDark, mix(cloudMid, cloudBright, sunLit), smoothstep(0.06, 0.92, sunLit));
          cloudCol += uSunGlow * rim * 0.54 * (0.28 + 0.72 * uShowSun);

          // Smooth atmospheric perspective blend near horizon
          cloudCol = mix(uHorizon * 0.96, cloudCol, smoothstep(0.012, 0.20, d.y));
          float a2 = covMask * 0.90;
          premul = premul * (1.0 - a2) + cloudCol * a2;
          alpha = 1.0 - (1.0 - alpha) * (1.0 - a2);
        }

        gl_FragColor = vec4(premul, alpha);
      }`,
  });
}

function createSkyMaterial(cloudTex = null) {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      uZenith: { value: new THREE.Color(0x102348) }, uMid: { value: new THREE.Color(0x3e6296) },
      uHorizon: { value: new THREE.Color(0xe28a4f) }, uSunGlow: { value: new THREE.Color(0xffcf8a) },
      uCloudCol: { value: new THREE.Color(0xf3c396) }, uSunDir: { value: new THREE.Vector3(0, 0.2, -1) },
      uTime: { value: 0 }, uCloudCover: { value: 0.48 }, uShowSun: { value: 1 }, uNightBand: { value: 0 },
      uCloudMap: { value: cloudTex },
    },
    vertexShader: `varying vec3 vDir;void main(){vDir=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `uniform vec3 uZenith,uMid,uHorizon,uSunGlow,uCloudCol,uSunDir;
      uniform float uTime,uCloudCover,uShowSun,uNightBand;
      uniform sampler2D uCloudMap;
      varying vec3 vDir;

      void main(){
        vec3 d = normalize(vDir);
        vec3 sd = normalize(uSunDir);
        float h = clamp(d.y, 0.0, 1.0);

        // Physical Rayleigh twilight gradient: warm horizon -> deep azure mid -> rich indigo zenith
        vec3 col = mix(mix(uHorizon, uMid, smoothstep(0.0, 0.24, h)), uZenith, smoothstep(0.16, 0.80, h));
        // Opposite-sun Belt of Venus (soft dusty rose-violet twilight band)
        float antiSun = clamp(-dot(d.xz, sd.xz), 0.0, 1.0) * exp(-abs(d.y - 0.085) * 11.5) * (1.0 - uNightBand);
        col = mix(col, mix(uMid, vec3(0.50, 0.34, 0.48), 0.52), antiSun * 0.34);

        if(uNightBand > 0.01){
          float band = exp(-abs(d.y - 0.025) * 18.0);
          float az = 0.5 + 0.5 * sin(d.x * 3.0 + d.z * 2.5);
          col += mix(vec3(0.32, 0.18, 0.09), vec3(0.07, 0.24, 0.34), az) * band * 0.16 * uNightBand;
        }

        float mu = max(0.0, dot(d, sd));
        // Calibrated Mie atmospheric glow + warm horizon belt (anti-blowout)
        float horBand = exp(-abs(d.y) * 10.0);
        col += uSunGlow * horBand * (0.14 + 0.30 * pow(mu, 2.6)) * (0.30 + 0.70 * uShowSun) * 0.50;
        col += uSunGlow * (pow(mu, 5.2) * 0.14 + pow(mu, 26.0) * 0.22 + pow(mu, 150.0) * 0.36) * (0.22 + 0.78 * uShowSun);
        if(uShowSun > 0.5) col += uSunGlow * smoothstep(0.99935, 0.99986, mu) * 1.18;

        if(d.y > 0.012 && uCloudCover > 0.01){
          float u = (abs(d.x) + abs(d.z) > 1e-5) ? (atan(d.z, d.x) * 0.15915494309 + 0.5) : 0.5;
          float v = sqrt(clamp((d.y - 0.008) / 0.992, 0.0, 1.0));
          vec4 cloud = texture2D(uCloudMap, vec2(u, v));
          col = col * (1.0 - cloud.a) + cloud.rgb;
        }

        // Soft highlight shoulder to prevent hard white blowout around dusk sun
        vec3 over = max(vec3(0.0), col - vec3(1.10));
        col = min(col, vec3(1.10)) + over / (vec3(1.0) + over * 0.75);
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
}

export class EnvironmentSystem {
  constructor(scene, renderer, shadowSize = 2048) {
    this.scene = scene; this.renderer = renderer;
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.pmrem.compileEquirectangularShader();
    this.pmrem.compileCubemapShader();
    this.envRT = null; this.showroomEnvRT = null;
    this._dynCubeRT = null; this._dynCubeCam = null; this._dynPmremRT = null;
    this._dynFaceIdx = 0; this._dynAccum = 0; this._dynFaceInterval = 0.040;
    this._dynEnabled = false; this._dynRes = 0;
    this._dynLastPos = new THREE.Vector3(); this._dynHasPos = false;
    this._dynLastPmremPos = new THREE.Vector3(); this._dynHasPmrem = false;
    this._dynLastNowMs = 0; this._lastDt = 0;
    this._probePrevVis = [];
    this._sunRight = new THREE.Vector3(1, 0, 0);
    this._sunUp = new THREE.Vector3(0, 1, 0);
    this._sunSnapPos = new THREE.Vector3();
    this.currentTime = 'dusk'; this.isNight = false; this.isRain = false;
    this.sunDir = new THREE.Vector3(0, 1, 0);

    // Cached upper-hemisphere cloud dome RT (HalfFloat HDR premultiplied RGBA, zero-seam wrapS)
    const gl = renderer.getContext();
    const hasHalfFloat = !!(renderer.capabilities.isWebGL2
      ? gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')
      : gl.getExtension('EXT_color_buffer_half_float'));
    this._cloudRT = new THREE.WebGLRenderTarget(CLOUD_TEX_W, CLOUD_TEX_H, {
      type: hasHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      generateMipmaps: false,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this._cloudMat = createCloudBakeMaterial();
    this._cloudGeo = new THREE.PlaneGeometry(2, 2);
    this._cloudMesh = new THREE.Mesh(this._cloudGeo, this._cloudMat);
    this._cloudMesh.frustumCulled = false;
    this._cloudScene = new THREE.Scene();
    this._cloudScene.add(this._cloudMesh);
    this._cloudCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this._cloudBand = 0;
    this._cloudAccum = 0;

    this.skyMat = createSkyMaterial(this._cloudRT.texture);
    this.skyDome = new THREE.Mesh(new THREE.SphereGeometry(9500, 48, 32), this.skyMat);
    this.skyDome.frustumCulled = false;
    this.skyDome.layers.enable(1);
    this.scene.add(this.skyDome);

    const starPos = new Float32Array(1100 * 3);
    for (let i = 0; i < 1100; i++) {
      const th = Math.random() * Math.PI * 2, ph = Math.acos(Math.random() * 0.92 + 0.08);
      starPos[i * 3] = 4500 * Math.sin(ph) * Math.cos(th);
      starPos[i * 3 + 1] = 4500 * Math.cos(ph);
      starPos[i * 3 + 2] = 4500 * Math.sin(ph) * Math.sin(th);
    }
    this.starMat = new THREE.PointsMaterial({ color: 0xdbe6f5, size: 5.5, transparent: true, opacity: 0.72, fog: false, depthWrite: false });
    this.stars = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(starPos, 3)), this.starMat);
    this.stars.layers.enable(1);
    this.scene.add(this.stars);

    this.sunLight = new THREE.DirectionalLight(0xffffff, 1.9);
    this.sunLight.castShadow = shadowSize > 0;
    const sSize = Math.max(512, shadowSize || 1024);
    this.sunLight.shadow.mapSize.set(sSize, sSize);
    Object.assign(this.sunLight.shadow.camera, { near: 10, far: 360, left: -42, right: 42, top: 42, bottom: -42 });
    this.sunLight.shadow.camera.layers.enable(2);
    this.sunLight.shadow.bias = -0.00028; this.sunLight.shadow.normalBias = 0.025;
    this.scene.add(this.sunLight, this.sunLight.target);
    this._updateShadowBasis();

    this.hemiLight = new THREE.HemisphereLight(0x6f95c9, 0x453a2f, 0.78);
    this.scene.add(this.hemiLight);
    this.scene.fog = new THREE.FogExp2(0xc0926e, 0.00030);
  }

  _updateShadowBasis() {
    const z = this.sunDir;
    // Match Three.js Matrix4.lookAt(eye = target + 180*sunDir, target, UP=(0,1,0))
    if (Math.abs(z.y) > 0.999) {
      this._sunRight.set(1, 0, 0);
    } else {
      // cross((0, 1, 0), z) = (z.z, 0, -z.x)
      this._sunRight.set(z.z, 0, -z.x).normalize();
    }
    this._sunUp.crossVectors(z, this._sunRight).normalize();
  }

  _syncCloudUniforms() {
    const su = this.skyMat.uniforms;
    const cu = this._cloudMat.uniforms;
    cu.uMid.value.copy(su.uMid.value);
    cu.uHorizon.value.copy(su.uHorizon.value);
    cu.uSunGlow.value.copy(su.uSunGlow.value);
    cu.uCloudCol.value.copy(su.uCloudCol.value);
    cu.uSunDir.value.copy(su.uSunDir.value);
    cu.uTime.value = su.uTime.value;
    cu.uCloudCover.value = su.uCloudCover.value;
    cu.uShowSun.value = su.uShowSun.value;
    cu.uNightBand.value = su.uNightBand.value;
  }

  _bakeClouds(full = false) {
    const r = this.renderer;
    if (!r || !this._cloudRT) return;
    this._cloudMat.uniforms.uTime.value = this.skyMat.uniforms.uTime.value;

    const prevRT = r.getRenderTarget();
    const prevFace = r.getActiveCubeFace();
    const prevMip = r.getActiveMipmapLevel();
    const prevShadows = r.shadowMap.enabled;
    const prevXr = r.xr.enabled;
    const prevAutoClear = r.autoClear;
    const prevToneMapping = r.toneMapping;

    try {
      r.shadowMap.enabled = false;
      r.xr.enabled = false;
      r.autoClear = false;
      r.toneMapping = THREE.NoToneMapping;

      if (full) {
        this._cloudRT.scissorTest = false;
        this._cloudBand = 0;
        this._cloudAccum = 0;
      } else {
        const y0 = CLOUD_Y_START + this._cloudBand * CLOUD_BAND_H;
        this._cloudRT.scissorTest = true;
        this._cloudRT.scissor.set(0, y0, CLOUD_TEX_W, CLOUD_BAND_H);
        this._cloudBand = (this._cloudBand + 1) % CLOUD_BANDS;
      }

      r.setRenderTarget(this._cloudRT);
      r.render(this._cloudScene, this._cloudCam);
    } finally {
      this._cloudRT.scissorTest = false;
      r.shadowMap.enabled = prevShadows;
      r.xr.enabled = prevXr;
      r.autoClear = prevAutoClear;
      r.toneMapping = prevToneMapping;
      r.setRenderTarget(prevRT, prevFace, prevMip);
    }
  }

  apply(timeOfDay = 'dusk', isRain = false, gameRenderer = null) {
    const p = TIME_PRESETS[timeOfDay] || TIME_PRESETS.dusk;
    this.currentTime = timeOfDay; this.isNight = p.isNight; this.isRain = isRain;
    this.sunDir.setFromSphericalCoords(1, THREE.MathUtils.degToRad(90 - p.elev), THREE.MathUtils.degToRad(p.azim));

    const u = this.skyMat.uniforms;
    u.uZenith.value.setHex(p.zenith); u.uMid.value.setHex(p.mid); u.uHorizon.value.setHex(p.horizon);
    u.uSunGlow.value.setHex(p.sunGlow); u.uCloudCol.value.setHex(p.cloudCol); u.uSunDir.value.copy(this.sunDir);
    u.uCloudCover.value = isRain ? 0.82 : p.cloudCover;
    u.uShowSun.value = p.isNight || isRain ? 0 : 1;
    u.uNightBand.value = p.isNight ? 1 : 0;
    if (isRain && !p.isNight) {
      u.uZenith.value.lerp(new THREE.Color(0x28323e), 0.72);
      u.uMid.value.lerp(new THREE.Color(0x435060), 0.72);
      u.uHorizon.value.lerp(new THREE.Color(0x637282), 0.72);
      u.uCloudCol.value.setHex(0x6c7a88);
    }
    this._syncCloudUniforms();
    this._bakeClouds(true);

    this.stars.visible = p.stars > 0.02 && !isRain; this.starMat.opacity = p.stars;
    const sunC = new THREE.Color(p.sunColor), hemiC = new THREE.Color(p.hemiSky);
    if (isRain && !p.isNight) { sunC.lerp(new THREE.Color(0xcbd8e6), 0.52); hemiC.lerp(new THREE.Color(0x73879c), 0.55); }
    this.sunLight.color.copy(sunC); this.sunLight.intensity = p.sunInt * (isRain ? 0.42 : 1);
    this.hemiLight.color.copy(hemiC); this.hemiLight.groundColor.setHex(p.hemiGnd);
    this.hemiLight.intensity = p.hemiInt * (isRain ? 0.78 : 1);
    if (p.isNight) this.sunDir.set(0.35, 0.72, -0.58).normalize();
    this._updateShadowBasis();

    const fogC = new THREE.Color(p.fog);
    if (isRain) fogC.lerp(new THREE.Color(p.isNight ? 0x11161d : 0x848e98), 0.78);
    const usesAerial = !!(gameRenderer && gameRenderer.usesAerialPerspective && gameRenderer.usesAerialPerspective());
    const targetFogDens = p.fogDens * (isRain ? 2.0 : 1);
    this.scene.fog.color.copy(fogC);
    // Avoid double-fogging when AerialPerspectiveEffect handles height+distance scattering
    this.scene.fog.density = usesAerial ? targetFogDens * 0.16 : targetFogDens;

    const envScene = new THREE.Scene(), disp = [];
    const eGeo = new THREE.SphereGeometry(50, 24, 16);
    const eMat = createSkyMaterial(this._cloudRT.texture);
    const eu = eMat.uniforms;
    eu.uZenith.value.copy(u.uZenith.value);
    eu.uMid.value.copy(u.uMid.value);
    eu.uHorizon.value.copy(u.uHorizon.value);
    eu.uSunGlow.value.copy(u.uSunGlow.value);
    eu.uCloudCol.value.copy(u.uCloudCol.value);
    eu.uSunDir.value.copy(u.uSunDir.value);
    eu.uTime.value = u.uTime.value;
    eu.uCloudCover.value = u.uCloudCover.value;
    eu.uShowSun.value = 0;
    eu.uNightBand.value = u.uNightBand.value;
    disp.push(eGeo, eMat);
    envScene.add(new THREE.Mesh(eGeo, eMat));
    const gGeo = new THREE.CircleGeometry(48, 24), gMat = new THREE.MeshBasicMaterial({ color: p.isNight ? 0x11151b : 0x262d2a, side: THREE.DoubleSide });
    disp.push(gGeo, gMat);
    const gDisk = new THREE.Mesh(gGeo, gMat); gDisk.rotation.x = -Math.PI / 2; gDisk.position.y = -3;
    envScene.add(gDisk);
    if (p.isNight) {
      const sGeo = new THREE.PlaneGeometry(24, 2.2), cols = [0xb88b5a, 0x4b7fa0, 0x9c8e7a, 0x627c96];
      disp.push(sGeo);
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2, sm = new THREE.MeshBasicMaterial({ color: cols[i % 4], side: THREE.DoubleSide });
        disp.push(sm);
        const m = new THREE.Mesh(sGeo, sm); m.position.set(Math.cos(a) * 28, 7 + (i % 2) * 3, Math.sin(a) * 28); m.lookAt(0, 0, 0);
        envScene.add(m);
      }
    }
    if (this.envRT) this.envRT.dispose();
    this.envRT = this.pmrem.fromScene(envScene, p.isNight ? 0.04 : 0.025);
    for (const d of disp) d.dispose();
    this.scene.environment = this.envRT.texture;
    this.scene.environmentIntensity = p.envInt * (isRain ? 0.85 : 1);
    if (gameRenderer) {
      gameRenderer.setExposure(p.exp * (isRain ? 0.92 : 1));
      if (gameRenderer.setBloomConfig) {
        gameRenderer.setBloomConfig({
          intensity: p.bloom * (isRain ? 0.80 : 1),
          threshold: p.bloomThresh,
        });
      } else {
        gameRenderer.setBloomStrength(p.bloom * (isRain ? 0.80 : 1));
      }
      if (gameRenderer.setAtmosphere) {
        // Use dedicated desaturated atmospheric haze colors rather than vivid sky-dome cobalt/indigo
        const atmoHor = new THREE.Color(p.atmoHorizon ?? p.fog);
        const atmoMid = new THREE.Color(p.atmoMid ?? p.fog);
        const atmoZen = new THREE.Color(p.atmoZenith ?? p.fog);
        if (isRain) {
          atmoHor.lerp(new THREE.Color(p.isNight ? 0x161c24 : 0x8c959e), 0.82);
          atmoMid.lerp(new THREE.Color(p.isNight ? 0x11161d : 0x7c8690), 0.82);
          atmoZen.lerp(new THREE.Color(p.isNight ? 0x0c1016 : 0x6b7580), 0.82);
        }
        const rainAoColor = p.isNight ? 0x0d1117 : 0x1c2026;
        gameRenderer.setAtmosphere({
          sunDir: this.sunDir,
          horizonColor: atmoHor,
          midColor: atmoMid,
          zenithColor: atmoZen,
          sunGlowColor: u.uSunGlow.value,
          density: p.atmoDens * (isRain ? 1.85 : 1.0),
          heightFalloff: isRain ? 0.017 : p.atmoFalloff,
          baseHeight: -2.0,
          mieStrength: isRain ? 0.06 : p.mie,
          miePower: 6.0,
          maxOpacity: isRain ? 0.84 : (p.atmoMaxOpacity ?? 0.78),
          aoColor: isRain ? rainAoColor : p.aoColor,
          aoIntensity: isRain ? Math.max(1.18, p.aoIntensity - 0.14) : p.aoIntensity,
        });
      }
      if (gameRenderer.setColorGrade) {
        gameRenderer.setColorGrade({
          shadowTint: isRain ? (p.isNight ? [0.98, 0.99, 1.02] : [0.985, 0.995, 1.015]) : p.shadowTint,
          highlightTint: isRain ? [0.99, 1.00, 1.02] : p.hiTint,
          saturation: isRain ? 0.96 : p.sat,
          contrast: p.contrast,
          shoulder: p.shoulder,
          vignette: isRain ? 0.16 : 0.14,
        });
      }
    }
  }

  update(dt, elapsed) {
    this._lastDt = dt > 0 ? dt : 0;
    this.skyMat.uniforms.uTime.value = elapsed ?? (this.skyMat.uniforms.uTime.value + dt);
    if (dt > 0 && this.skyMat.uniforms.uCloudCover.value > 0.01) {
      this._cloudAccum += dt;
      if (this._cloudAccum >= CLOUD_SLICE_INTERVAL) {
        this._cloudAccum = 0;
        this._bakeClouds(false);
      }
    }
  }

  setShadowSize(size, isCoarse = false) {
    if (size <= 0) { this.sunLight.castShadow = false; return; }
    this.sunLight.castShadow = true;
    const effSize = isCoarse ? Math.min(size, 1024) : size;
    const halfSpan = isCoarse ? 34 : 42;
    const cam = this.sunLight.shadow.camera;
    if (cam.right !== halfSpan) {
      cam.left = -halfSpan; cam.right = halfSpan; cam.top = halfSpan; cam.bottom = -halfSpan;
      cam.updateProjectionMatrix();
    }
    if (this.sunLight.shadow.mapSize.x !== effSize) {
      this.sunLight.shadow.mapSize.set(effSize, effSize);
      if (this.sunLight.shadow.map) { this.sunLight.shadow.map.dispose(); this.sunLight.shadow.map = null; }
    }
  }

  followTarget(pos, updateShadow = true) {
    if (this.sunLight.castShadow) {
      if (updateShadow) {
        const shadowSize = this.sunLight.shadow.mapSize.x || 2048;
        const span = (this.sunLight.shadow.camera.right || 42) * 2;
      const texelSize = span / shadowSize;
        const rx = pos.dot(this._sunRight);
        const ry = pos.dot(this._sunUp);
        const dx = Math.round(rx / texelSize) * texelSize - rx;
        const dy = Math.round(ry / texelSize) * texelSize - ry;
        this._sunSnapPos.copy(pos)
          .addScaledVector(this._sunRight, dx)
          .addScaledVector(this._sunUp, dy);
        this.sunLight.target.position.copy(this._sunSnapPos);
        this.sunLight.position.copy(this._sunSnapPos).addScaledVector(this.sunDir, 180);
      }
    } else {
      this.sunLight.target.position.copy(pos);
      this.sunLight.position.copy(pos).addScaledVector(this.sunDir, 180);
    }
    this.skyDome.position.copy(pos); this.stars.position.copy(pos);
  }

  createShowroomEnv() {
    if (this.showroomEnvRT) return this.showroomEnvRT.texture;
    const studio = new THREE.Scene(), disp = [];
    studio.background = new THREE.Color(0x0c1017);
    const add = (geo, col, mul, pos, look = true) => {
      const mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(col).multiplyScalar(mul), side: THREE.DoubleSide, toneMapped: false });
      disp.push(geo, mat);
      const m = new THREE.Mesh(geo, mat); if (pos) m.position.set(...pos); if (look) m.lookAt(0, 0, 0);
      studio.add(m); return m;
    };
    add(new THREE.SphereGeometry(40, 20, 14), 0x0c1017, 1, null, false);
    add(new THREE.PlaneGeometry(24, 6.5), 0xfff4e2, 3.4, [0, 14, 0], false).rotation.x = Math.PI / 2;
    add(new THREE.PlaneGeometry(22, 4.5), 0xcce4ff, 2.1, [-18, 4.5, 4]);
    add(new THREE.PlaneGeometry(16, 2.5), 0xdbeafe, 1.25, [19, 3.2, 5]);
    add(new THREE.PlaneGeometry(14, 2.6), 0xe64823, 1.45, [2, 3.2, -18]);
    add(new THREE.CircleGeometry(38, 24), 0x07090e, 1, [0, -6, 0], false).rotation.x = -Math.PI / 2;
    this.showroomEnvRT = this.pmrem.fromScene(studio, 0.04);
    for (const d of disp) d.dispose();
    return this.showroomEnvRT.texture;
  }

  configureDynamicProbe(qualityKey = 'high', isCoarse = false) {
    const table = isCoarse ? {
      ultra: { enabled: true, res: 128, faceInterval: 0.075 },
      high: { enabled: true, res: 128, faceInterval: 0.075 },
      medium: { enabled: true, res: 128, faceInterval: 0.090 },
      low: { enabled: false, res: 0, faceInterval: 99 },
    } : {
      ultra: { enabled: true, res: 256, faceInterval: 0.040 },
      high: { enabled: true, res: 128, faceInterval: 0.040 },
      medium: { enabled: true, res: 128, faceInterval: 0.055 },
      low: { enabled: false, res: 0, faceInterval: 99 },
    };
    const cfg = table[qualityKey] || { enabled: true, res: 128, faceInterval: isCoarse ? 0.075 : 0.040 };

    this._dynEnabled = cfg.enabled;
    this._dynFaceInterval = cfg.faceInterval;
    if (!cfg.enabled) {
      if (this._dynCubeRT) { this._dynCubeRT.dispose(); this._dynCubeRT = null; }
      if (this._dynPmremRT) { this._dynPmremRT.dispose(); this._dynPmremRT = null; }
      this._dynCubeCam = null;
      this._dynRes = 0;
      this._dynHasPos = false;
      this._dynHasPmrem = false;
      return;
    }

    if (this._dynRes !== cfg.res || !this._dynCubeRT || !this._dynCubeCam) {
      if (this._dynCubeRT) { this._dynCubeRT.dispose(); this._dynCubeRT = null; }
      if (this._dynPmremRT) { this._dynPmremRT.dispose(); this._dynPmremRT = null; }
      const gl = this.renderer.getContext();
      const hasHalfFloat = !!(this.renderer.capabilities.isWebGL2
        ? gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')
        : gl.getExtension('EXT_color_buffer_half_float'));
      this._dynCubeRT = new THREE.WebGLCubeRenderTarget(cfg.res, {
        type: hasHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        magFilter: THREE.LinearFilter,
      });
      this._dynCubeCam = new THREE.CubeCamera(0.85, 1100, this._dynCubeRT);
      for (let f = 0; f < this._dynCubeCam.children.length; f++) {
        this._dynCubeCam.children[f].layers.set(1);
      }
      this._dynRes = cfg.res;
      this._dynFaceIdx = 0;
      this._dynAccum = 0;
      this._dynHasPos = false;
      this._dynHasPmrem = false;
    }
  }

  getDynamicEnvMap() {
    return this._dynEnabled && this._dynPmremRT ? this._dynPmremRT.texture : null;
  }

  updateDynamicProbe(carPos, hideObjects = [], forceFull = false, dt = 0) {
    if (!this._dynEnabled || !this._dynCubeCam || !this._dynCubeRT || !carPos) return null;

    if (!forceFull) {
      let stepDt = dt > 0 ? dt : this._lastDt;
      if (!(stepDt > 0)) {
        const now = typeof performance !== 'undefined' ? performance.now() : 0;
        stepDt = this._dynLastNowMs > 0 ? Math.min(0.1, Math.max(0, (now - this._dynLastNowMs) * 0.001)) : (1 / 60);
        this._dynLastNowMs = now;
      }
      // Skip starting a new 6-face cycle while stationary (< 0.25m moved)
      if (this._dynFaceIdx === 0 && this._dynHasPos && carPos.distanceToSquared(this._dynLastPos) < 0.0625) {
        return null;
      }
      this._dynAccum += stepDt;
      if (this._dynAccum < this._dynFaceInterval) return null;
      this._dynAccum = 0;
    }

    this._dynCubeCam.position.set(carPos.x, carPos.y + 0.95, carPos.z);
    this._dynCubeCam.updateMatrixWorld(true);
    if (this._dynCubeCam.coordinateSystem !== this.renderer.coordinateSystem) {
      this._dynCubeCam.coordinateSystem = this.renderer.coordinateSystem;
      this._dynCubeCam.updateCoordinateSystem();
    }

    const r = this.renderer;
    const prevRT = r.getRenderTarget();
    const prevFace = r.getActiveCubeFace();
    const prevMip = r.getActiveMipmapLevel();
    const prevShadows = r.shadowMap.enabled;
    const prevXr = r.xr.enabled;
    const prevToneMapping = r.toneMapping;
    const prevAutoClear = r.autoClear;
    const origMipAuto = this._dynCubeRT.texture.mipmapsAutoUpdate;
    const prevVis = this._probePrevVis;
    const hideLen = hideObjects.length;
    prevVis.length = hideLen;

    let bakeNow = false;
    try {
      for (let i = 0; i < hideLen; i++) {
        const obj = hideObjects[i];
        prevVis[i] = obj ? obj.visible : false;
        if (obj) obj.visible = false;
      }

      r.shadowMap.enabled = false;
      r.xr.enabled = false;
      r.toneMapping = THREE.NoToneMapping;
      r.autoClear = true;

      if (forceFull) {
        for (let f = 0; f < 6; f++) {
          this._dynCubeRT.texture.mipmapsAutoUpdate = (f === 5);
          r.setRenderTarget(this._dynCubeRT, f, 0);
          r.render(this.scene, this._dynCubeCam.children[f]);
        }
        this._dynFaceIdx = 0;
        this._dynAccum = 0;
        this._dynLastPos.copy(carPos);
        this._dynHasPos = true;
        bakeNow = true;
      } else {
        const f = this._dynFaceIdx;
        const shouldBake = f === 5 && (!this._dynHasPmrem || carPos.distanceToSquared(this._dynLastPmremPos) >= 4.0);
        this._dynCubeRT.texture.mipmapsAutoUpdate = shouldBake;
        r.setRenderTarget(this._dynCubeRT, f, 0);
        r.render(this.scene, this._dynCubeCam.children[f]);
        if (f === 5) {
          this._dynLastPos.copy(carPos);
          this._dynHasPos = true;
          bakeNow = shouldBake;
        }
        this._dynFaceIdx = (f + 1) % 6;
      }
      this._dynCubeRT.texture.mipmapsAutoUpdate = origMipAuto;

      if (bakeNow) {
        this._dynPmremRT = this.pmrem.fromCubemap(this._dynCubeRT.texture, this._dynPmremRT);
        this._dynLastPmremPos.copy(carPos);
        this._dynHasPmrem = true;
      }
    } finally {
      this._dynCubeRT.texture.mipmapsAutoUpdate = origMipAuto;
      r.shadowMap.enabled = prevShadows;
      r.xr.enabled = prevXr;
      r.toneMapping = prevToneMapping;
      r.autoClear = prevAutoClear;
      r.setRenderTarget(prevRT, prevFace, prevMip);
      for (let i = 0; i < hideLen; i++) {
        if (hideObjects[i]) hideObjects[i].visible = prevVis[i] ?? true;
      }
    }

    return bakeNow && this._dynPmremRT ? this._dynPmremRT.texture : null;
  }

  dispose() {
    if (this.envRT) this.envRT.dispose();
    if (this.showroomEnvRT) this.showroomEnvRT.dispose();
    if (this._cloudRT) this._cloudRT.dispose();
    if (this._cloudMat) this._cloudMat.dispose();
    if (this._cloudGeo) this._cloudGeo.dispose();
    if (this._dynCubeRT) this._dynCubeRT.dispose();
    if (this._dynPmremRT) this._dynPmremRT.dispose();
    this.pmrem.dispose();
  }
}
