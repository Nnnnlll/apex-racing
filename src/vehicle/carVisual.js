import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CG_OFFSET_Z, WHEEL_RADIUS, SUSP_REST } from './vehiclePhysics.js';

const _carAssetPromises = { full: null, lod: null };
const WHEEL_NAMES = new Set(['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr']);
let _shadowTex = null, _geos = null;

function getContactShadowTexture() {
  if (_shadowTex || typeof document === 'undefined') return _shadowTex;
  const c = document.createElement('canvas'); c.width = 256; c.height = 512;
  const ctx = c.getContext('2d'); if (!ctx) return null;
  const stamp = (x, y, sx, sy, r, stops) => {
    ctx.save(); ctx.translate(x, y); ctx.scale(sx, sy);
    const g = ctx.createRadialGradient(0, 0, r * 0.07, 0, 0, r);
    for (const [t, a] of stops) g.addColorStop(t, `rgba(0,0,0,${a})`);
    ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.fill(); ctx.restore();
  };
  stamp(128, 256, 1, 2, 110, [[0, 0.42], [0.45, 0.3], [0.72, 0.11], [0.88, 0.025], [1, 0]]);
  stamp(128, 256, 0.78, 1.65, 96, [[0, 0.48], [0.55, 0.34], [0.82, 0.1], [1, 0]]);
  for (const [wx, wy] of [[50, 130], [206, 130], [52, 388], [204, 388]]) stamp(wx, wy, 1, 1.65, 24, [[0, 0.32], [0.55, 0.14], [1, 0]]);
  _shadowTex = new THREE.CanvasTexture(c); _shadowTex.colorSpace = THREE.SRGBColorSpace;
  return _shadowTex;
}

function getSharedGeos() {
  if (_geos) return _geos;
  const merge = (list) => {
    const clean = list.map((g) => { const n = g.index ? g.toNonIndexed() : g; if (n !== g) g.dispose(); return n; });
    const out = mergeGeometries(clean, false); clean.forEach((g) => g.dispose()); return out;
  };
  const mkBeam = (sx) => new THREE.ConeGeometry(1.45, 18, 12, 1, true).rotateX(Math.PI / 2).translate(0, 0, -9).rotateX(-0.045).rotateY(sx < 0 ? 0.025 : -0.025).translate(sx, 0.63, -1.94);
  const mkFlame = (r, l) => merge([
    new THREE.ConeGeometry(r, l, 10, 1, true).rotateX(Math.PI / 2).translate(-0.12, 0, l * 0.5),
    new THREE.ConeGeometry(r, l, 10, 1, true).rotateX(Math.PI / 2).translate(0.12, 0, l * 0.5),
  ]);
  _geos = {
    tailGeo: merge([new THREE.CircleGeometry(0.095, 14).translate(-0.67, 0.80, 2.13), new THREE.CircleGeometry(0.095, 14).translate(0.67, 0.80, 2.13), new THREE.BoxGeometry(0.42, 0.04, 0.03).translate(0, 0.90, 2.09)]),
    headGeo: merge([new THREE.CircleGeometry(0.052, 10).rotateY(Math.PI + 0.18).rotateX(0.28).translate(-0.65, 0.64, -1.86), new THREE.CircleGeometry(0.052, 10).rotateY(Math.PI - 0.18).rotateX(0.28).translate(0.65, 0.64, -1.86)]),
    headBeamGeo: merge([mkBeam(-0.64), mkBeam(0.64)]),
    flameOuterGeo: mkFlame(0.052, 0.48),
    flameCoreGeo: mkFlame(0.028, 0.32),
    rotorGeo: new THREE.RingGeometry(0.11, 0.21, 14).rotateY(Math.PI / 2),
    shadowGeo: new THREE.PlaneGeometry(2.62, 5.2).rotateX(-Math.PI / 2),
    wingCarbonGeo: merge([new THREE.BoxGeometry(1.92, 0.06, 0.34).rotateX(0.14).translate(0, 1.18, 2.02), new THREE.BoxGeometry(0.05, 0.38, 0.18).translate(-0.46, 0.99, 1.98), new THREE.BoxGeometry(0.05, 0.38, 0.18).translate(0.46, 0.99, 1.98)]),
    wingEndGeo: merge([new THREE.BoxGeometry(0.04, 0.26, 0.42).translate(-0.96, 1.17, 2.02), new THREE.BoxGeometry(0.04, 0.26, 0.42).translate(0.96, 1.17, 2.02)]),
  };
  return _geos;
}

const createBeamMat = () => new THREE.ShaderMaterial({
  transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
  uniforms: { uOpacity: { value: 0.075 }, uColor: { value: new THREE.Color(0xffe9cc) } },
  vertexShader: `varying vec2 vUv;varying vec3 vN,vV;void main(){vUv=uv;vec4 mv=modelViewMatrix*vec4(position,1.);vN=normalize(normalMatrix*normal);vV=normalize(-mv.xyz);gl_Position=projectionMatrix*mv;}`,
  fragmentShader: `uniform float uOpacity;uniform vec3 uColor;varying vec2 vUv;varying vec3 vN,vV;void main(){float a=pow(clamp(vUv.y,0.,1.),2.2)*smoothstep(1.,.92,vUv.y);gl_FragColor=vec4(uColor,a*pow(abs(dot(normalize(vN),normalize(vV))),2.1)*uOpacity);}`,
});

export function loadCarBaseAsset(onProgress, options = {}) {
  const useLod = !!options.useLod, key = useLod ? 'lod' : 'full';
  if (_carAssetPromises[key]) return _carAssetPromises[key];
  _carAssetPromises[key] = new Promise((resolve, reject) => {
    const loader = new GLTFLoader();
    const base = import.meta.env?.BASE_URL || './';
    if (!useLod) { const d = new DRACOLoader(); d.setDecoderPath(base + 'draco/'); loader.setDRACOLoader(d); }
    loader.load(base + (useLod ? 'models/ferrari_lod.glb' : 'models/ferrari.glb'), (g) => resolve(g.scene),
      (xhr) => { if (onProgress && xhr.total) onProgress(xhr.loaded / xhr.total); }, reject);
  });
  return _carAssetPromises[key];
}

const inWheel = (obj) => { for (let c = obj; c; c = c.parent) if (WHEEL_NAMES.has(c.name)) return true; return false; };

export class CarVisual {
  constructor(baseModel, colorHex, options = {}) {
    this.isPlayer = !!options.isPlayer; this.isGhost = !!options.isGhost;
    this.isShowroom = !!options.isShowroom; this.lowMaterial = !!options.lowMaterial;
    this._fxPhase = Math.random() * 10;
    this.root = new THREE.Group();
    this.modelOffset = new THREE.Group(); this.modelOffset.position.set(0, -0.808, -CG_OFFSET_Z);
    this.root.add(this.modelOffset);

    const cloned = baseModel.clone(true); this.model = cloned; this.modelOffset.add(cloned);
    const gO = { transparent: this.isGhost, opacity: this.isGhost ? 0.36 : 1 };
    this.bodyMaterial = this.lowMaterial
      ? new THREE.MeshStandardMaterial({ color: new THREE.Color(colorHex), metalness: 0.78, roughness: 0.25, ...gO })
      : new THREE.MeshPhysicalMaterial({ color: new THREE.Color(colorHex), metalness: 0.92, roughness: 0.38, clearcoat: 1, clearcoatRoughness: 0.03, ...gO });
    this.glassMaterial = this.lowMaterial
      ? new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.35, roughness: 0.1, transparent: true, opacity: this.isGhost ? 0.22 : 0.52 })
      : new THREE.MeshPhysicalMaterial({ color: 0x0f172a, metalness: 0.25, roughness: 0.05, clearcoat: 1, clearcoatRoughness: 0.04, transparent: true, opacity: this.isGhost ? 0.22 : 0.48 });
    this.detailsMaterial = new THREE.MeshStandardMaterial({ color: 0xe6e8ec, metalness: 0.95, roughness: 0.22, transparent: this.isGhost, opacity: this.isGhost ? 0.32 : 1 });
    this.wheelVcMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, metalness: 0.14, roughness: 0.68, transparent: this.isGhost, opacity: this.isGhost ? 0.32 : 1 });
    this.wheelVcMaterial.customProgramCacheKey = () => 'wheel_vc_pbr';
    this.wheelVcMaterial.onBeforeCompile = (sh) => {
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n#ifdef USE_COLOR\nfloat _rim=smoothstep(0.12,0.55,vColor.r);roughnessFactor=mix(0.88,0.22,_rim);\n#endif')
        .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n#ifdef USE_COLOR\nmetalnessFactor=mix(0.03,0.88,smoothstep(0.12,0.55,vColor.r));\n#endif');
    };
    this.tireMaterial = new THREE.MeshStandardMaterial({ color: 0x181b20, roughness: 0.85, metalness: 0.04, transparent: this.isGhost, opacity: this.isGhost ? 0.3 : 1 });
    this.brakeGlowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.36, 0.03, 0.02) });
    this.headlightGlowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.98, 0.9) });

    const bodyObj = cloned.getObjectByName('body'); if (bodyObj) bodyObj.material = this.bodyMaterial;
    const glassObj = cloned.getObjectByName('glass'); if (glassObj) glassObj.material = this.glassMaterial;
    for (const n of ['rim_fl', 'rim_fr', 'rim_rl', 'rim_rr', 'trim']) {
      const o = cloned.getObjectByName(n);
      if (o) o.material = o.geometry?.attributes?.color ? this.wheelVcMaterial : this.detailsMaterial;
    }

    const owned = [this.bodyMaterial, this.detailsMaterial, this.wheelVcMaterial, this.glassMaterial, this.tireMaterial];
    cloned.traverse((ch) => {
      if (!ch.isMesh) return;
      const isB = ch.name === 'body', w = inWheel(ch), ext = isB || ch.name === 'trim' || w;
      if (w && !ch.name.startsWith('rim_') && (ch.name.startsWith('tire') || ch.material?.name === 'Tires')) ch.material = this.tireMaterial;
      ch.castShadow = !this.isGhost && (this.isPlayer || this.isShowroom ? ext : isB);
      ch.receiveShadow = !this.isGhost && ext;
      if (this.isGhost && ch.material) {
        if (!owned.includes(ch.material)) { ch.material = ch.material.clone(); ch.material.transparent = true; ch.material.opacity = 0.28; }
        ch.material.depthWrite = false;
      }
    });

    const geos = getSharedGeos();
    if (options.accentColor && options.hasWing) {
      const wc = new THREE.Mesh(geos.wingCarbonGeo, new THREE.MeshStandardMaterial({ color: 0x16181d, roughness: 0.35, metalness: 0.6 }));
      const we = new THREE.Mesh(geos.wingEndGeo, new THREE.MeshStandardMaterial({ color: new THREE.Color(options.accentColor), roughness: 0.35, metalness: 0.5 }));
      wc.castShadow = we.castShadow = !this.isGhost; this.modelOffset.add(wc, we);
    }

    const mkAdd = (r, g, b, op) => new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b), transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: true });
    this.wheelPivots = []; this.rotorMeshes = []; this.rotorGlowMat = mkAdd(1.4, 0.24, 0.04, 0);
    for (const wn of ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr']) {
      const wObj = cloned.getObjectByName(wn); if (!wObj || !wObj.parent) continue;
      const parent = wObj.parent, steerPivot = new THREE.Group(), spinPivot = new THREE.Group();
      steerPivot.position.copy(wObj.position); const baseY = wObj.position.y;
      steerPivot.add(spinPivot); wObj.position.set(0, 0, 0); spinPivot.add(wObj);
      if (!this.isGhost) {
        const rotor = new THREE.Mesh(geos.rotorGeo, this.rotorGlowMat);
        rotor.position.set(wn.endsWith('l') ? 0.02 : -0.02, 0, 0); rotor.visible = false;
        steerPivot.add(rotor); this.rotorMeshes.push(rotor);
      }
      parent.add(steerPivot);
      this.wheelPivots.push({ name: wn, steerPivot, spinPivot, baseY, isFront: wn === 'wheel_fl' || wn === 'wheel_fr' });
    }

    this.headlightMeshes = []; this.headBeamMesh = null; this.exhaustGroup = null;
    if (!this.isGhost) {
      const headPods = new THREE.Mesh(geos.headGeo, this.headlightGlowMat); headPods.visible = false;
      this.headlightMeshes.push(headPods);
      this.headBeamMat = createBeamMat();
      this.headBeamMesh = new THREE.Mesh(geos.headBeamGeo, this.headBeamMat);
      this.headBeamMesh.visible = false; this.headBeamMesh.renderOrder = 4;

      this.exhaustGroup = new THREE.Group(); this.exhaustGroup.position.set(0, 0.34, 2.18);
      this.flameOuterMat = mkAdd(0.15, 0.65, 1.35, 0.62); this.flameCoreMat = mkAdd(0.45, 1.1, 1.55, 0.72);
      this.flameOuter = new THREE.Mesh(geos.flameOuterGeo, this.flameOuterMat);
      this.flameCore = new THREE.Mesh(geos.flameCoreGeo, this.flameCoreMat);
      this.exhaustGroup.add(this.flameOuter, this.flameCore); this.exhaustGroup.visible = false;
      this.modelOffset.add(new THREE.Mesh(geos.tailGeo, this.brakeGlowMat), headPods, this.headBeamMesh, this.exhaustGroup);

      const sTex = getContactShadowTexture();
      if (sTex) {
        const sm = new THREE.Mesh(geos.shadowGeo, new THREE.MeshBasicMaterial({ map: sTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }));
        sm.position.set(0, 0.03, 0.14); sm.renderOrder = 2; this.modelOffset.add(sm);
      }
    }

    this.headlights = [];
    if (this.isPlayer) {
      for (const sx of [-0.62, 0.62]) {
        const spot = new THREE.SpotLight(0xfff4e0, 0, 85, Math.PI * 0.22, 0.7, 1.6);
        spot.position.set(sx, 0.66, -2.08);
        const tgt = new THREE.Object3D(); tgt.position.set(sx * 1.4, -0.35, -32);
        this.modelOffset.add(spot, tgt); spot.target = tgt; this.headlights.push(spot);
      }
    }
    this.steeringWheel = cloned.getObjectByName('steering_wheel');
  }

  setColor(hex) { this.bodyMaterial.color.set(hex); }

  setNightMode(isNight, isRain = false) {
    const on = !!(isNight || isRain);
    for (const s of this.headlights) s.intensity = isNight ? 4.8 : isRain ? 1.6 : 0;
    for (const m of this.headlightMeshes) m.visible = on;
    if (this.headBeamMesh) { this.headBeamMesh.visible = on && this.isPlayer && !this.isShowroom; this.headBeamMat.uniforms.uOpacity.value = isNight ? 0.075 : 0.035; }
    this.headlightGlowMat.color.setRGB(on ? 1.45 : 1, on ? 1.36 : 0.98, on ? 1.22 : 0.9);
  }

  syncFromPhysics(phys, alpha = 1.0) {
    this.root.position.lerpVectors(phys.prevPos, phys.pos, alpha);
    this.root.quaternion.slerpQuaternions(phys.prevQuat, phys.quat, alpha);
    for (let i = 0; i < this.wheelPivots.length; i++) {
      const wp = this.wheelPivots[i], w = phys.wheels[i]; if (!w) continue;
      if (wp.isFront) wp.steerPivot.rotation.y = phys.steerAngle;
      wp.spinPivot.rotation.x = -w.spinAngle;
      wp.steerPivot.position.y = wp.baseY + THREE.MathUtils.clamp(w.grounded ? w.compression - 0.06 : -(SUSP_REST - 0.06), -0.18, 0.16);
    }
    if (this.steeringWheel) this.steeringWheel.rotation.y = phys.steerAngle * 2.4;
    if (this.isGhost) return;

    const tel = phys.telemetry;
    if (tel.brake > 0.1) this.brakeGlowMat.color.setRGB(1.85, 0.14, 0.07);
    else this.brakeGlowMat.color.setRGB(0.36, 0.03, 0.02);

    const heat = tel.brakeHeat || 0, showR = heat > 0.08;
    if (showR) { this.rotorGlowMat.opacity = Math.min(0.45, heat * 0.45); this.rotorGlowMat.color.setRGB(1.0 + heat * 0.65, 0.12 + heat * 0.25, 0.02 + heat * 0.05); }
    for (let i = 0; i < this.rotorMeshes.length; i++) this.rotorMeshes[i].visible = showR;

    if (this.exhaustGroup) {
      const bf = tel.backfire || 0;
      if (tel.boosting) {
        this._fxPhase = (this._fxPhase + 0.55) % 62.83;
        const fl = 0.5 + 0.5 * Math.sin(this._fxPhase * 3.7) * Math.cos(this._fxPhase * 1.9);
        this.exhaustGroup.visible = true;
        this.flameOuterMat.color.setRGB(0.15, 0.65, 1.35); this.flameCoreMat.color.setRGB(0.45, 1.1, 1.55);
        this.flameOuterMat.opacity = 0.58 + fl * 0.12;
        this.flameOuter.scale.set(0.9 + fl * 0.18, 0.9 + fl * 0.18, 1.1 + fl * 0.35);
        this.flameCore.scale.set(0.85 + fl * 0.12, 0.85 + fl * 0.12, 1.0 + fl * 0.28);
      } else if (bf > 0.05) {
        this._fxPhase = (this._fxPhase + 0.8) % 62.83;
        const s = (0.55 + bf * 0.65) * (0.78 + 0.22 * Math.sin(this._fxPhase * 5.3));
        this.exhaustGroup.visible = true;
        this.flameOuterMat.color.setRGB(1.45, 0.58, 0.12); this.flameCoreMat.color.setRGB(1.6, 1.15, 0.45);
        this.flameOuterMat.opacity = Math.min(0.72, bf * 0.78);
        this.flameOuter.scale.set(0.75 + bf * 0.35, 0.75 + bf * 0.35, s * 1.1);
        this.flameCore.scale.set(0.7 + bf * 0.3, 0.7 + bf * 0.3, s);
      } else this.exhaustGroup.visible = false;
    }
  }

  setTransform(pos, quat) { this.root.position.copy(pos); this.root.quaternion.copy(quat); }
}

export const MEASURED_WHEEL_RADIUS = WHEEL_RADIUS;
