import * as THREE from 'three';

const TIME_PRESETS = {
  noon: {
    elev: 42, azim: 145, zenith: 0x2a60a6, mid: 0x6ba0d6, horizon: 0xcfe0ee, sunGlow: 0xfff6e5, cloudCol: 0xf7fbff, cloudCover: 0.32,
    sunColor: 0xfff4e2, sunInt: 1.85, hemiSky: 0x89bcf2, hemiGnd: 0x3e473b, hemiInt: 0.86,
    fog: 0x9bb8d4, fogDens: 0.00030, exp: 0.82, bloom: 0.08, envInt: 0.58, isNight: false, stars: 0,
  },
  dusk: {
    elev: 10.5, azim: 242, zenith: 0x223654, mid: 0x5d7490, horizon: 0xd9a176, sunGlow: 0xffe4bc, cloudCol: 0xebd4bc, cloudCover: 0.36,
    sunColor: 0xffc694, sunInt: 1.9, hemiSky: 0x8ea8c8, hemiGnd: 0x4b473e, hemiInt: 0.92,
    fog: 0xa2a5a8, fogDens: 0.00046, exp: 0.94, bloom: 0.12, envInt: 0.68, isNight: false, stars: 0.04,
  },
  night: {
    elev: -8, azim: 210, zenith: 0x060a14, mid: 0x0d1726, horizon: 0x1a283b, sunGlow: 0x4b87b0, cloudCol: 0x182538, cloudCover: 0.24,
    sunColor: 0x7ea6e0, sunInt: 0.72, hemiSky: 0x22324d, hemiGnd: 0x16191f, hemiInt: 0.80,
    fog: 0x0b121c, fogDens: 0.00115, exp: 0.96, bloom: 0.18, envInt: 0.68, isNight: true, stars: 0.72,
  },
};

function createSkyMaterial() {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      uZenith: { value: new THREE.Color(0x223654) }, uMid: { value: new THREE.Color(0x5d7490) },
      uHorizon: { value: new THREE.Color(0xd9a176) }, uSunGlow: { value: new THREE.Color(0xffe4bc) },
      uCloudCol: { value: new THREE.Color(0xebd4bc) }, uSunDir: { value: new THREE.Vector3(0, 0.2, -1) },
      uTime: { value: 0 }, uCloudCover: { value: 0.36 }, uShowSun: { value: 1 }, uNightBand: { value: 0 },
    },
    vertexShader: `varying vec3 vDir;void main(){vDir=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `uniform vec3 uZenith,uMid,uHorizon,uSunGlow,uCloudCol,uSunDir;
      uniform float uTime,uCloudCover,uShowSun,uNightBand; varying vec3 vDir;
      float h2(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
      float ns(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+vec2(1,1)),f.x),f.y);}
      float fbm(vec2 p){return ns(p)*.68+ns(p*2.15+3.1)*.32;}
      void main(){
        vec3 d=normalize(vDir); float h=clamp(d.y,0.,1.);
        vec3 col=mix(mix(uHorizon,uMid,smoothstep(0.,.28,h)),uZenith,smoothstep(.22,.85,h));
        if(uNightBand>.01){
          float band=exp(-abs(d.y-.025)*18.), az=.5+.5*sin(d.x*3.+d.z*2.5);
          col+=mix(vec3(.32,.18,.09),vec3(.07,.24,.34),az)*band*.16*uNightBand;
        }
        float mu=max(0.,dot(d,normalize(uSunDir)));
        col+=uSunGlow*(pow(mu,8.)*.20+pow(mu,48.)*.26)*(.3+.7*uShowSun);
        if(uShowSun>.5) col+=uSunGlow*smoothstep(.9986,.9997,mu)*1.05;
        if(d.y>.02&&uCloudCover>.01){
          float n=fbm(d.xz/(d.y+.16)*.72+vec2(uTime*.008,uTime*.003));
          float cl=smoothstep(1.-uCloudCover*.82,.94,n)*smoothstep(.02,.18,d.y);
          col=mix(col,mix(uCloudCol*.74,uCloudCol*1.04+uSunGlow*.12,pow(mu,3.)*.55+.2),cl*.58);
        }
        gl_FragColor=vec4(col,1.);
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
    this.skyDome = new THREE.Mesh(new THREE.SphereGeometry(9500, 20, 14), this.skyMat);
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
    Object.assign(this.sunLight.shadow.camera, { near: 10, far: 420, left: -82, right: 82, top: 82, bottom: -82 });
    this.sunLight.shadow.bias = -0.00035; this.sunLight.shadow.normalBias = 0.04;
    this.scene.add(this.sunLight, this.sunLight.target);

    this.hemiLight = new THREE.HemisphereLight(0x8ea8c8, 0x4b473e, 0.9);
    this.scene.add(this.hemiLight);
    this.scene.fog = new THREE.FogExp2(0xa2a5a8, 0.00046);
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
    const eGeo = new THREE.SphereGeometry(50, 16, 12), eMat = this.skyMat.clone();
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
