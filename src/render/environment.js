import * as THREE from 'three';

const TIME_PRESETS = {
  noon: {
    elev: 42, azim: 145, zenith: 0x1e509a, mid: 0x5c96d0, horizon: 0xc9dceb, sunGlow: 0xfff5e2, cloudCol: 0xf8fbff, cloudCover: 0.54,
    sunColor: 0xfff2da, sunInt: 2.02, hemiSky: 0x88bef6, hemiGnd: 0x5c5847, hemiInt: 0.88,
    fog: 0x9bb8d4, fogDens: 0.00028, exp: 0.85, bloom: 0.075, envInt: 0.60, isNight: false, stars: 0,
  },
  dusk: {
    elev: 14.5, azim: 242, zenith: 0x102348, mid: 0x3e6296, horizon: 0xe28a4f, sunGlow: 0xffcf8a, cloudCol: 0xf3c396, cloudCover: 0.48,
    sunColor: 0xffb268, sunInt: 1.48, hemiSky: 0x6690ca, hemiGnd: 0x554739, hemiInt: 0.82,
    fog: 0xc0926e, fogDens: 0.00030, exp: 0.84, bloom: 0.042, envInt: 0.56, isNight: false, stars: 0.04,
  },
  night: {
    elev: -8, azim: 210, zenith: 0x060a14, mid: 0x0d1726, horizon: 0x1a283b, sunGlow: 0x4b87b0, cloudCol: 0x182538, cloudCover: 0.28,
    sunColor: 0x7ea6e0, sunInt: 0.72, hemiSky: 0x22324d, hemiGnd: 0x16191f, hemiInt: 0.80,
    fog: 0x0b121c, fogDens: 0.00115, exp: 0.96, bloom: 0.18, envInt: 0.68, isNight: true, stars: 0.72,
  },
};

function createSkyMaterial() {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      uZenith: { value: new THREE.Color(0x102348) }, uMid: { value: new THREE.Color(0x3e6296) },
      uHorizon: { value: new THREE.Color(0xe28a4f) }, uSunGlow: { value: new THREE.Color(0xffcf8a) },
      uCloudCol: { value: new THREE.Color(0xf3c396) }, uSunDir: { value: new THREE.Vector3(0, 0.2, -1) },
      uTime: { value: 0 }, uCloudCover: { value: 0.48 }, uShowSun: { value: 1 }, uNightBand: { value: 0 },
    },
    vertexShader: `varying vec3 vDir;void main(){vDir=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `uniform vec3 uZenith,uMid,uHorizon,uSunGlow,uCloudCol,uSunDir;
      uniform float uTime,uCloudCover,uShowSun,uNightBand; varying vec3 vDir;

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
          // Layer 2: High-altitude wind-swept feathered cirrus streaks
          vec2 uvHi = projectCloudShell(d, 0.22) * 0.72;
          vec2 driftHi = vec2(uTime * 0.0024, uTime * 0.0011);
          vec2 cirWarp = vec2(snoise(uvHi * 0.9 + driftHi), snoise(uvHi * 0.9 + vec2(4.1, 6.3)));
          float cirrus = fbmCumulus(vec2((uvHi.x + cirWarp.x * 0.45) * 1.45, (uvHi.y + cirWarp.y * 0.35) * 0.52) + driftHi);
          float cirMask = smoothstep(0.55, 0.84, cirrus) * smoothstep(0.035, 0.22, d.y) * smoothstep(0.96, 0.28, d.y) * 0.40;
          vec3 cirCol = mix(uCloudCol * 1.03, uSunGlow * 1.08, pow(mu, 2.0) * 0.58);
          col = mix(col, cirCol, cirMask * (1.0 - uNightBand * 0.65));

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
            col = mix(col, cloudCol, covMask * 0.90);
          }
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
    this.envRT = null; this.showroomEnvRT = null;
    this.currentTime = 'dusk'; this.isNight = false; this.isRain = false;
    this.sunDir = new THREE.Vector3(0, 1, 0);

    this.skyMat = createSkyMaterial();
    this.skyDome = new THREE.Mesh(new THREE.SphereGeometry(9500, 48, 32), this.skyMat);
    this.skyDome.frustumCulled = false;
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
    this.scene.add(this.stars);

    this.sunLight = new THREE.DirectionalLight(0xffffff, 1.9);
    this.sunLight.castShadow = shadowSize > 0;
    const sSize = Math.max(512, shadowSize || 1024);
    this.sunLight.shadow.mapSize.set(sSize, sSize);
    Object.assign(this.sunLight.shadow.camera, { near: 10, far: 360, left: -42, right: 42, top: 42, bottom: -42 });
    this.sunLight.shadow.bias = -0.00028; this.sunLight.shadow.normalBias = 0.025;
    this.scene.add(this.sunLight, this.sunLight.target);

    this.hemiLight = new THREE.HemisphereLight(0x6f95c9, 0x453a2f, 0.78);
    this.scene.add(this.hemiLight);
    this.scene.fog = new THREE.FogExp2(0xc0926e, 0.00030);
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

    this.stars.visible = p.stars > 0.02 && !isRain; this.starMat.opacity = p.stars;
    const sunC = new THREE.Color(p.sunColor), hemiC = new THREE.Color(p.hemiSky);
    if (isRain && !p.isNight) { sunC.lerp(new THREE.Color(0xcbd8e6), 0.52); hemiC.lerp(new THREE.Color(0x73879c), 0.55); }
    this.sunLight.color.copy(sunC); this.sunLight.intensity = p.sunInt * (isRain ? 0.42 : 1);
    this.hemiLight.color.copy(hemiC); this.hemiLight.groundColor.setHex(p.hemiGnd);
    this.hemiLight.intensity = p.hemiInt * (isRain ? 0.78 : 1);
    if (p.isNight) this.sunDir.set(0.35, 0.72, -0.58).normalize();

    const fogC = new THREE.Color(p.fog);
    if (isRain) fogC.lerp(new THREE.Color(p.isNight ? 0x0c1420 : 0x4f5f70), 0.72);
    this.scene.fog.color.copy(fogC); this.scene.fog.density = p.fogDens * (isRain ? 2.1 : 1);

    const envScene = new THREE.Scene(), disp = [];
    const eGeo = new THREE.SphereGeometry(50, 24, 16), eMat = this.skyMat.clone();
    eMat.uniforms.uShowSun.value = 0; disp.push(eGeo, eMat);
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
      gameRenderer.setExposure(p.exp * (isRain ? 0.84 : 1));
      gameRenderer.setBloomStrength(p.bloom * (isRain ? 0.85 : 1));
    }
  }

  update(dt, elapsed) { this.skyMat.uniforms.uTime.value = elapsed ?? (this.skyMat.uniforms.uTime.value + dt); }

  setShadowSize(size) {
    if (size <= 0) { this.sunLight.castShadow = false; return; }
    this.sunLight.castShadow = true;
    if (this.sunLight.shadow.mapSize.x !== size) {
      this.sunLight.shadow.mapSize.set(size, size);
      if (this.sunLight.shadow.map) { this.sunLight.shadow.map.dispose(); this.sunLight.shadow.map = null; }
    }
  }

  followTarget(pos) {
    this.sunLight.target.position.copy(pos);
    this.sunLight.position.copy(pos).addScaledVector(this.sunDir, 180);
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

  dispose() {
    if (this.envRT) this.envRT.dispose();
    if (this.showroomEnvRT) this.showroomEnvRT.dispose();
    this.pmrem.dispose();
  }
}
