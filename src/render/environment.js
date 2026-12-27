import * as THREE from 'three';

const TIME_PRESETS = {
  noon: {
    elev: 42, azim: 145, zenith: 0x2a60a6, mid: 0x6ba0d6, horizon: 0xcfe0ee, sunGlow: 0xfff6e5, cloudCol: 0xf7fbff, cloudCover: 0.32,
    sunColor: 0xfff2da, sunInt: 2.02, hemiSky: 0x88bef6, hemiGnd: 0x5c5847, hemiInt: 0.88,
    fog: 0x9bb8d4, fogDens: 0.00030, exp: 0.85, bloom: 0.08, envInt: 0.60, isNight: false, stars: 0,
  },
  dusk: {
    elev: 16.5, azim: 242, zenith: 0x182f59, mid: 0x5275a4, horizon: 0xeb9e62, sunGlow: 0xffe0a6, cloudCol: 0xf7cfa8, cloudCover: 0.38,
    sunColor: 0xffb76e, sunInt: 2.04, hemiSky: 0x6b95cf, hemiGnd: 0x5a4c3d, hemiInt: 0.84,
    fog: 0xcda37d, fogDens: 0.00035, exp: 0.98, bloom: 0.09, envInt: 0.68, isNight: false, stars: 0.03,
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
      uZenith: { value: new THREE.Color(0x182f59) }, uMid: { value: new THREE.Color(0x5275a4) },
      uHorizon: { value: new THREE.Color(0xeb9e62) }, uSunGlow: { value: new THREE.Color(0xffe0a6) },
      uCloudCol: { value: new THREE.Color(0xf7cfa8) }, uSunDir: { value: new THREE.Vector3(0, 0.2, -1) },
      uTime: { value: 0 }, uCloudCover: { value: 0.38 }, uShowSun: { value: 1 }, uNightBand: { value: 0 },
    },
    vertexShader: `varying vec3 vDir;void main(){vDir=normalize(position);gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader: `uniform vec3 uZenith,uMid,uHorizon,uSunGlow,uCloudCol,uSunDir;
      uniform float uTime,uCloudCover,uShowSun,uNightBand; varying vec3 vDir;
      float h2(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
      float ns(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+vec2(1,1)),f.x),f.y);}
      float fbm3(vec2 p){return ns(p)*.56+ns(p*2.13+3.7)*.29+ns(p*4.41+8.3)*.15;}
      void main(){
        vec3 d=normalize(vDir); vec3 sd=normalize(uSunDir); float h=clamp(d.y,0.,1.);
        vec3 col=mix(mix(uHorizon,uMid,smoothstep(0.,.26,h)),uZenith,smoothstep(.20,.84,h));
        if(uNightBand>.01){
          float band=exp(-abs(d.y-.025)*18.), az=.5+.5*sin(d.x*3.+d.z*2.5);
          col+=mix(vec3(.32,.18,.09),vec3(.07,.24,.34),az)*band*.16*uNightBand;
        }
        float mu=max(0.,dot(d,sd));
        // Warm golden horizon atmospheric perspective & multi-lobe Mie sun corona
        float horBand=exp(-abs(d.y)*9.5);
        col+=uSunGlow*horBand*(.16+.34*pow(mu,3.0))*(.35+.65*uShowSun)*.62;
        col+=uSunGlow*(pow(mu,6.)*.18+pow(mu,26.)*.28+pow(mu,180.)*.55)*(.25+.75*uShowSun);
        if(uShowSun>.5) col+=uSunGlow*smoothstep(.99935,.99985,mu)*1.85;
        if(d.y>.018&&uCloudCover>.01){
          vec2 uv=d.xz/(d.y+.17);
          vec2 drift=vec2(uTime*.006,uTime*.0025);
          float baseN=fbm3(uv*.68+drift);
          float wispN=fbm3(uv*1.55-drift*1.4+vec2(4.2,1.9));
          float dens=mix(baseN,baseN*.72+wispN*.28,.65);
          float th=1.-uCloudCover*.88;
          float cl=smoothstep(th,th+.36,dens)*smoothstep(.018,.15,d.y);
          // Fake directional self-shadowing along sun vector for golden sunset rim lighting
          vec2 sunStep=sd.xz/(max(.18,sd.y)+.25)*.11;
          float densSun=fbm3((uv+sunStep)*.68+drift);
          float sunLit=clamp(.55+(dens-densSun)*2.4,0.,1.);
          float rim=pow(mu,5.)*(1.-cl*.65)*smoothstep(th-.06,th+.16,dens);
          vec3 cloudDark=mix(uMid*.68,uCloudCol*.58,.45);
          vec3 cloudBright=uCloudCol*1.08+uSunGlow*(.18+.38*pow(mu,3.));
          vec3 cloudCol=mix(cloudDark,cloudBright,sunLit*.78+.22)+uSunGlow*rim*.72*(.3+.7*uShowSun);
          // Soft aerial blend into horizon haze
          cloudCol=mix(uHorizon*1.02,cloudCol,smoothstep(.018,.22,d.y));
          col=mix(col,cloudCol,cl*.74);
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
    Object.assign(this.sunLight.shadow.camera, { near: 10, far: 360, left: -42, right: 42, top: 42, bottom: -42 });
    this.sunLight.shadow.bias = -0.00028; this.sunLight.shadow.normalBias = 0.025;
    this.scene.add(this.sunLight, this.sunLight.target);

    this.hemiLight = new THREE.HemisphereLight(0x6f95c9, 0x453a2f, 0.78);
    this.scene.add(this.hemiLight);
    this.scene.fog = new THREE.FogExp2(0xc9a17e, 0.00038);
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
