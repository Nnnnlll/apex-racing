import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { CG_OFFSET_Z, WHEEL_RADIUS, SUSP_REST } from './vehiclePhysics.js';

const _carAssetPromises = { full: null, lod: null };
const _bakedProtos = new WeakSet();
const _shadowProxyGeoCache = new WeakMap();
const WHEEL_NAMES = new Set(['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr']);
const MAIN_KEEP_NAMES = new Set(['body', 'trim', 'glass']);
const MAIN_INTERIOR_NAMES = new Set(['interior_light', 'interior_dark', 'leather', 'carpet']);
export const SHADOW_PROXY_LAYER = 2;
const CABIN_CULL_DIST_SQ = 18 * 18;
const LOD_ON_DIST_SQ = 42 * 42;
const LOD_OFF_DIST_SQ = 36 * 36;

const OPAQUE_MAT_FLAGS = {
  transparent: false,
  opacity: 1.0,
  depthWrite: true,
  depthTest: true,
  alphaTest: 0,
  colorWrite: true,
};

function createWheelVcMaterial(isGhost = false) {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    metalness: 0.14,
    roughness: 0.68,
    ...(isGhost
      ? { transparent: true, opacity: 0.32, depthWrite: false, depthTest: true, alphaTest: 0 }
      : OPAQUE_MAT_FLAGS),
  });
  mat.customProgramCacheKey = () => 'wheel_vc_pbr';
  mat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n#ifdef USE_COLOR\nfloat _rim=smoothstep(0.12,0.55,vColor.r);roughnessFactor=mix(0.88,0.22,_rim);\n#endif')
      .replace('#include <metalnessmap_fragment>', '#include <metalnessmap_fragment>\n#ifdef USE_COLOR\nmetalnessFactor=mix(0.03,0.88,smoothstep(0.12,0.55,vColor.r));\n#endif');
  };
  return mat;
}

const SHARED_STATIC_VC_MAT = new THREE.MeshStandardMaterial({
  color: 0xffffff,
  vertexColors: true,
  metalness: 0.2,
  roughness: 0.8,
  ...OPAQUE_MAT_FLAGS,
});

const SHARED_TIRE_MAT = new THREE.MeshStandardMaterial({
  color: 0x181b20,
  roughness: 0.85,
  metalness: 0.04,
  ...OPAQUE_MAT_FLAGS,
});

const SHARED_WHEEL_VC_MAT = createWheelVcMaterial(false);

const SHARED_LOD_CHASSIS_MAT = new THREE.MeshStandardMaterial({
  color: 0xffffff,
  vertexColors: true,
  metalness: 0.12,
  roughness: 0.74,
  ...OPAQUE_MAT_FLAGS,
});

const SHARED_WING_CARBON_MAT = new THREE.MeshStandardMaterial({
  color: 0x16181d,
  roughness: 0.35,
  metalness: 0.6,
  ...OPAQUE_MAT_FLAGS,
});

const SHARED_SHADOW_PROXY_MAT = new THREE.MeshBasicMaterial({
  color: 0x000000,
  ...OPAQUE_MAT_FLAGS,
});

let _shadowTex = null, _contactShadowMat = null, _tailGlowTex = null, _geos = null;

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
  stamp(128, 256, 1.0, 1.98, 112, [[0, 0.62], [0.48, 0.42], [0.74, 0.16], [0.90, 0.035], [1, 0]]);
  stamp(128, 256, 0.76, 1.62, 92, [[0, 0.78], [0.58, 0.56], [0.82, 0.18], [1, 0]]);
  for (const [wx, wy] of [[50, 128], [206, 128], [52, 388], [204, 388]]) stamp(wx, wy, 1.05, 1.65, 28, [[0, 0.65], [0.52, 0.30], [1, 0]]);
  _shadowTex = new THREE.CanvasTexture(c); _shadowTex.colorSpace = THREE.SRGBColorSpace;
  return _shadowTex;
}

function getContactShadowMaterial() {
  if (_contactShadowMat) return _contactShadowMat;
  const sTex = getContactShadowTexture();
  if (!sTex) return null;
  _contactShadowMat = new THREE.MeshBasicMaterial({
    map: sTex,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  return _contactShadowMat;
}

function getTailGlowTexture() {
  if (_tailGlowTex || typeof document === 'undefined') return _tailGlowTex;
  const tCan = document.createElement('canvas');
  tCan.width = tCan.height = 128;
  const tCtx = tCan.getContext('2d');
  if (!tCtx) return null;
  const tGrad = tCtx.createRadialGradient(64, 48, 4, 64, 64, 60);
  tGrad.addColorStop(0.0, 'rgba(255, 42, 24, 0.85)');
  tGrad.addColorStop(0.42, 'rgba(220, 20, 14, 0.36)');
  tGrad.addColorStop(1.0, 'rgba(180, 10, 8, 0.0)');
  tCtx.fillStyle = tGrad;
  tCtx.fillRect(0, 0, 128, 128);
  _tailGlowTex = new THREE.CanvasTexture(tCan);
  _tailGlowTex.colorSpace = THREE.SRGBColorSpace;
  return _tailGlowTex;
}

let _wheelBlurTex = null;
function getWheelBlurTexture() {
  if (_wheelBlurTex || typeof document === 'undefined') return _wheelBlurTex;
  const S = 256, cx = 128, cy = 128;
  const c = document.createElement('canvas'); c.width = c.height = S;
  const ctx = c.getContext('2d'); if (!ctx) return null;
  ctx.clearRect(0, 0, S, S);

  // Rich dark inner brake-well backing disc so sharp static spokes melt cleanly into motion blur
  const bg = ctx.createRadialGradient(cx, cy, 10, cx, cy, 120);
  bg.addColorStop(0.0, 'rgba(18, 22, 28, 0.96)');
  bg.addColorStop(0.35, 'rgba(34, 38, 46, 0.92)');
  bg.addColorStop(0.74, 'rgba(58, 63, 72, 0.86)');
  bg.addColorStop(0.90, 'rgba(98, 106, 118, 0.62)');
  bg.addColorStop(1.0, 'rgba(98, 106, 118, 0.0)');
  ctx.fillStyle = bg;
  ctx.beginPath(); ctx.arc(cx, cy, 120, 0, Math.PI * 2); ctx.fill();

  // Dense concentric brushed alloy radial motion streaks (shutter-integrated 5-twin-spoke smear)
  ctx.save();
  ctx.translate(cx, cy);
  for (let i = 0; i < 90; i++) {
    const a = (i / 90) * Math.PI * 2;
    const wave = 0.5 + 0.5 * Math.cos(a * 5.0);
    const wave2 = 0.5 + 0.5 * Math.cos(a * 10.0 + 0.35);
    const bright = 140 + Math.round(88 * wave + 24 * wave2);
    const alpha = 0.42 + 0.46 * wave;
    ctx.strokeStyle = `rgba(${bright},${bright + 4},${Math.min(255, bright + 10)},${alpha.toFixed(3)})`;
    ctx.lineWidth = 6.2;
    ctx.beginPath();
    ctx.arc(0, 0, 44 + (i % 6) * 11, a, a + 0.38);
    ctx.stroke();
  }
  // Crisp outer machined rim barrel & inner hub highlight rings
  for (const [r, w, col] of [
    [104, 13, 'rgba(220,226,236,0.82)'],
    [92, 6, 'rgba(130,138,148,0.68)'],
    [52, 7, 'rgba(182,190,202,0.74)'],
  ]) {
    ctx.strokeStyle = col; ctx.lineWidth = w;
    ctx.beginPath(); ctx.arc(0, 0, r, 0, Math.PI * 2); ctx.stroke();
  }
  // Subtle brake caliper shadow crescent peeking through spinning spokes
  ctx.strokeStyle = 'rgba(14,16,20,0.48)';
  ctx.lineWidth = 22;
  ctx.beginPath(); ctx.arc(0, 0, 74, -0.55, 0.55); ctx.stroke();

  // Center lug-nut cap dark ring
  const cap = ctx.createRadialGradient(0, 0, 3, 0, 0, 26);
  cap.addColorStop(0.0, 'rgba(218,180,72,0.96)');
  cap.addColorStop(0.45, 'rgba(58,62,70,0.95)');
  cap.addColorStop(0.75, 'rgba(24,28,34,0.92)');
  cap.addColorStop(1.0, 'rgba(120,126,136,0.0)');
  ctx.fillStyle = cap;
  ctx.beginPath(); ctx.arc(0, 0, 26, 0, Math.PI * 2); ctx.fill();
  ctx.restore();

  // Soft outer circular alpha feather mask so disc blends seamlessly into tire sidewall
  ctx.globalCompositeOperation = 'destination-in';
  const mask = ctx.createRadialGradient(cx, cy, 94, cx, cy, 125);
  mask.addColorStop(0.0, 'rgba(255,255,255,1)');
  mask.addColorStop(0.80, 'rgba(255,255,255,0.96)');
  mask.addColorStop(1.0, 'rgba(255,255,255,0)');
  ctx.fillStyle = mask;
  ctx.fillRect(0, 0, S, S);
  ctx.globalCompositeOperation = 'source-over';

  _wheelBlurTex = new THREE.CanvasTexture(c);
  _wheelBlurTex.colorSpace = THREE.SRGBColorSpace;
  return _wheelBlurTex;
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
    tailGeo: merge([
      new THREE.RingGeometry(0.052, 0.076, 24).rotateX(-0.12).rotateY(-0.14).translate(-0.755, 0.878, 2.092),
      new THREE.RingGeometry(0.052, 0.076, 24).rotateX(-0.12).rotateY(0.14).translate(0.755, 0.878, 2.092),
      new THREE.BoxGeometry(0.42, 0.032, 0.028).translate(0, 0.90, 2.095),
    ]),
    headGeo: merge([new THREE.CircleGeometry(0.052, 10).rotateY(Math.PI + 0.18).rotateX(0.28).translate(-0.65, 0.64, -1.86), new THREE.CircleGeometry(0.052, 10).rotateY(Math.PI - 0.18).rotateX(0.28).translate(0.65, 0.64, -1.86)]),
    headBeamGeo: merge([mkBeam(-0.64), mkBeam(0.64)]),
    flameOuterGeo: mkFlame(0.052, 0.48),
    flameCoreGeo: mkFlame(0.028, 0.32),
    rotorGeo: new THREE.RingGeometry(0.11, 0.21, 14).rotateY(Math.PI / 2),
    shadowGeo: new THREE.PlaneGeometry(2.62, 5.2).rotateX(-Math.PI / 2),
    tailGlowGeo: new THREE.PlaneGeometry(2.9, 2.7).rotateX(-Math.PI / 2),
    wheelBlurGeoL: new THREE.CircleGeometry(1, 28).rotateY(-Math.PI * 0.5),
    wheelBlurGeoR: new THREE.CircleGeometry(1, 28).rotateY(Math.PI * 0.5),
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

function _copyVec3AttrToFloat32(attr) {
  const count = attr.count;
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const o = i * 3;
    out[o] = attr.getX(i);
    out[o + 1] = attr.getY(i);
    out[o + 2] = attr.getZ(i);
  }
  return new THREE.BufferAttribute(out, 3);
}

function _prepareGeometryForMerge(srcGeo, relMat, linearRgb) {
  const raw = srcGeo.index ? srcGeo.toNonIndexed() : srcGeo;
  const posAttr = raw.attributes.position;
  if (!posAttr || posAttr.count === 0) {
    if (raw !== srcGeo) raw.dispose();
    return null;
  }
  const clean = new THREE.BufferGeometry();
  clean.setAttribute('position', _copyVec3AttrToFloat32(posAttr));
  const normAttr = raw.attributes.normal;
  if (normAttr) clean.setAttribute('normal', _copyVec3AttrToFloat32(normAttr));
  if (raw !== srcGeo) raw.dispose();

  if (relMat) clean.applyMatrix4(relMat);
  if (!clean.attributes.normal) clean.computeVertexNormals();

  if (linearRgb) {
    const count = clean.attributes.position.count;
    const colors = new Float32Array(count * 3);
    const r = linearRgb[0], g = linearRgb[1], b = linearRgb[2];
    for (let i = 0; i < count; i++) {
      const o = i * 3;
      colors[o] = r;
      colors[o + 1] = g;
      colors[o + 2] = b;
    }
    clean.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  return clean;
}

function _isStaticVcCandidate(mesh) {
  if (!mesh || !mesh.isMesh || !mesh.geometry || !mesh.geometry.attributes?.position) return false;
  if (mesh.geometry.attributes.color) return false;
  const mat = mesh.material;
  if (!mat || Array.isArray(mat)) return false;
  if (mat.map || mat.normalMap || mat.roughnessMap || mat.metalnessMap || mat.emissiveMap || mat.alphaMap || mat.aoMap) return false;
  return true;
}

function _mergeStaticMeshesUnderPivot(pivot, meshes, mergedName) {
  if (!pivot || meshes.length === 0) return null;
  pivot.updateMatrixWorld(true);
  const invPivot = new THREE.Matrix4().copy(pivot.matrixWorld).invert();
  const relMat = new THREE.Matrix4();
  const parts = [];
  for (let i = 0; i < meshes.length; i++) {
    const m = meshes[i];
    const col = m.material?.color;
    const rgb = col ? [col.r, col.g, col.b] : [1, 1, 1];
    relMat.multiplyMatrices(invPivot, m.matrixWorld);
    const part = _prepareGeometryForMerge(m.geometry, relMat, rgb);
    if (part) parts.push(part);
  }
  if (parts.length === 0) return null;
  const merged = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
  if (parts.length > 1) {
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
  }
  if (!merged) {
    throw new Error(`CarVisual: mergeGeometries returned null for ${mergedName}`);
  }
  merged.computeBoundingBox();
  merged.computeBoundingSphere();

  for (let i = 0; i < meshes.length; i++) {
    const m = meshes[i];
    if (m.parent) m.parent.remove(m);
    if (m.geometry) m.geometry.dispose();
  }

  const outMesh = new THREE.Mesh(merged, SHARED_STATIC_VC_MAT);
  outMesh.name = mergedName;
  outMesh.userData._isStaticVc = true;
  pivot.add(outMesh);
  return outMesh;
}

export function bakeCarPrototype(proto) {
  if (!proto || _bakedProtos.has(proto)) return proto;
  _bakedProtos.add(proto);
  proto.updateMatrixWorld(true);

  const mainNode = proto.getObjectByName('main');
  if (mainNode) {
    const extList = [];
    const intList = [];
    mainNode.traverse((ch) => {
      if (ch === mainNode || !ch.isMesh) return;
      if (MAIN_KEEP_NAMES.has(ch.name)) return;
      if (!_isStaticVcCandidate(ch)) return;
      if (MAIN_INTERIOR_NAMES.has(ch.name)) intList.push(ch);
      else extList.push(ch);
    });
    if (extList.length > 0) _mergeStaticMeshesUnderPivot(mainNode, extList, 'main_ext_vc');
    if (intList.length > 0) _mergeStaticMeshesUnderPivot(mainNode, intList, 'main_int_vc');
  }

  for (const wn of WHEEL_NAMES) {
    const wNode = proto.getObjectByName(wn);
    if (!wNode) continue;
    const wheelStatic = [];
    wNode.traverse((ch) => {
      if (ch === wNode || !ch.isMesh) return;
      if (ch.name.startsWith('rim_')) return;
      if (ch.name.startsWith('tire') || ch.material?.name === 'Tires') return;
      if (!_isStaticVcCandidate(ch)) return;
      wheelStatic.push(ch);
    });
    if (wheelStatic.length > 0) _mergeStaticMeshesUnderPivot(wNode, wheelStatic, 'wheel_vc');
  }

  const swNode = proto.getObjectByName('steering_wheel');
  if (swNode) {
    const swStatic = [];
    swNode.traverse((ch) => {
      if (ch === swNode || !ch.isMesh) return;
      if (!_isStaticVcCandidate(ch)) return;
      swStatic.push(ch);
    });
    if (swStatic.length > 0) _mergeStaticMeshesUnderPivot(swNode, swStatic, 'steering_vc');
  }

  return proto;
}

function _isLodPrototype(proto) {
  if (!proto) return false;
  return !!proto.getObjectByName('chassis_dark') && !proto.getObjectByName('main_ext_vc') && !proto.getObjectByName('lights_red');
}

function getShadowProxyGeo(lodModel, includeWheels) {
  if (!lodModel) return null;
  let entry = _shadowProxyGeoCache.get(lodModel);
  if (!entry) {
    entry = { full: null, bodyOnly: null };
    _shadowProxyGeoCache.set(lodModel, entry);
  }
  const key = includeWheels ? 'full' : 'bodyOnly';
  if (entry[key]) return entry[key];

  lodModel.updateMatrixWorld(true);
  const invRoot = new THREE.Matrix4().copy(lodModel.matrixWorld).invert();
  const relMat = new THREE.Matrix4();
  const names = includeWheels ? ['body', 'rim_fl', 'rim_fr', 'rim_rl', 'rim_rr'] : ['body'];
  const parts = [];
  for (let i = 0; i < names.length; i++) {
    const obj = lodModel.getObjectByName(names[i]);
    if (!obj || !obj.isMesh || !obj.geometry) continue;
    relMat.multiplyMatrices(invRoot, obj.matrixWorld);
    const part = _prepareGeometryForMerge(obj.geometry, relMat, null);
    if (part) parts.push(part);
  }
  if (parts.length === 0) return null;
  const merged = parts.length === 1 ? parts[0] : mergeGeometries(parts, false);
  if (parts.length > 1) {
    for (let i = 0; i < parts.length; i++) parts[i].dispose();
  }
  if (!merged) {
    throw new Error(`CarVisual: failed to merge Layer-2 shadow proxy (${key})`);
  }
  merged.computeBoundingBox();
  merged.computeBoundingSphere();
  entry[key] = merged;
  return merged;
}

let _dracoWorkerOkPromise = null;

function _canUseDracoWorker() {
  if (_dracoWorkerOkPromise) return _dracoWorkerOkPromise;
  _dracoWorkerOkPromise = new Promise((resolve) => {
    if (typeof Worker === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function' || typeof WebAssembly !== 'object') {
      resolve(false);
      return;
    }
    let settled = false, worker = null, url = '';
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (worker) { try { worker.terminate(); } catch {} }
      if (url) { try { URL.revokeObjectURL(url); } catch {} }
      resolve(ok);
    };
    const timer = setTimeout(() => finish(false), 1500);
    try {
      url = URL.createObjectURL(new Blob(['self.postMessage(1);'], { type: 'text/javascript' }));
      worker = new Worker(url);
      worker.onmessage = () => finish(true);
      worker.onerror = () => finish(false);
    } catch {
      finish(false);
    }
  });
  return _dracoWorkerOkPromise;
}

function _loadGlb(url, assetKey, useDraco, onProgress) {
  return new Promise((resolve, reject) => {
    let settled = false, draco = null, timer = null;
    const done = (fn, val) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (fn === reject && draco) { try { draco.dispose(); } catch {} }
      fn(val);
    };
    const loader = new GLTFLoader();
    const base = import.meta.env?.BASE_URL || './';
    if (useDraco) {
      draco = new DRACOLoader();
      draco.setDecoderPath(base + 'draco/');
      loader.setDRACOLoader(draco);
      timer = setTimeout(() => done(reject, new Error('DRACOLoader timeout')), 12000);
    }
    const offlineBuf = typeof window !== 'undefined' && typeof window.__APEX_OFFLINE_GET__ === 'function'
      ? window.__APEX_OFFLINE_GET__(assetKey)
      : null;
    if (offlineBuf) {
      try {
        if (onProgress) onProgress(1);
        loader.parse(offlineBuf, '', (g) => done(resolve, g.scene), (err) => done(reject, err));
      } catch (err) {
        done(reject, err);
      }
      return;
    }
    loader.load(
      url,
      (g) => done(resolve, g.scene),
      (xhr) => { if (onProgress && xhr.total) onProgress(xhr.loaded / xhr.total); },
      (err) => done(reject, err)
    );
  });
}

export function loadCarBaseAsset(onProgress, options = {}) {
  const useLod = !!options.useLod, key = useLod ? 'lod' : 'full';
  if (_carAssetPromises[key]) return _carAssetPromises[key];
  const base = import.meta.env?.BASE_URL || './';
  if (useLod) {
    _carAssetPromises[key] = _loadGlb(base + 'models/ferrari_lod.glb', 'models/ferrari_lod.glb', false, onProgress)
      .then((scene) => bakeCarPrototype(scene));
  } else {
    _carAssetPromises[key] = _canUseDracoWorker().then((ok) => {
      if (!ok) return loadCarBaseAsset(onProgress, { useLod: true });
      return _loadGlb(base + 'models/ferrari.glb', 'models/ferrari.glb', true, onProgress)
        .then((scene) => bakeCarPrototype(scene))
        .catch(() => loadCarBaseAsset(onProgress, { useLod: true }));
    });
  }
  return _carAssetPromises[key];
}

const inWheel = (obj) => { for (let c = obj; c; c = c.parent) if (WHEEL_NAMES.has(c.name)) return true; return false; };

export class CarVisual {
  constructor(baseModel, colorHex, options = {}) {
    bakeCarPrototype(baseModel);
    const lodModel = options.lodModel || null;
    if (lodModel) bakeCarPrototype(lodModel);

    this.isPlayer = !!options.isPlayer; this.isGhost = !!options.isGhost;
    this.isShowroom = !!options.isShowroom; this.lowMaterial = !!options.lowMaterial;
    this._fxPhase = Math.random() * 10;
    this._lastFxTime = 0;
    this._cabinHidden = false;
    this._usingLod = false;
    this.root = new THREE.Group();
    this.modelOffset = new THREE.Group(); this.modelOffset.position.set(0, -0.808, -CG_OFFSET_Z);
    this.root.add(this.modelOffset);

    const cloned = baseModel.clone(true); this.model = cloned; this.modelOffset.add(cloned);
    const opaqueFlags = this.isGhost
      ? { transparent: true, opacity: 0.36, depthWrite: false, depthTest: true, alphaTest: 0, colorWrite: true }
      : OPAQUE_MAT_FLAGS;
    const initEnvMap = options.envMap || null;
    this._dynEnvMap = initEnvMap;
    this.bodyMaterial = this.lowMaterial
      ? new THREE.MeshStandardMaterial({ color: new THREE.Color(colorHex), metalness: 0.60, roughness: 0.38, envMap: initEnvMap, envMapIntensity: 0.72, ...opaqueFlags })
      : new THREE.MeshPhysicalMaterial({ color: new THREE.Color(colorHex), metalness: 0.56, roughness: 0.24, clearcoat: 0.96, clearcoatRoughness: 0.08, envMap: initEnvMap, envMapIntensity: 1.18, ...opaqueFlags });
    this.glassMaterial = this.lowMaterial
      ? new THREE.MeshStandardMaterial({ color: 0x0f172a, metalness: 0.22, roughness: 0.22, envMap: initEnvMap, envMapIntensity: 0.72, transparent: true, opacity: this.isGhost ? 0.22 : 0.56, depthWrite: false, depthTest: true })
      : new THREE.MeshPhysicalMaterial({ color: 0x0c1524, metalness: 0.22, roughness: 0.14, clearcoat: 0.92, clearcoatRoughness: 0.07, envMap: initEnvMap, envMapIntensity: 1.25, transparent: true, opacity: this.isGhost ? 0.22 : 0.54, depthWrite: false, depthTest: true });
    this.detailsMaterial = new THREE.MeshStandardMaterial({
      color: 0xe6e8ec,
      metalness: 0.95,
      roughness: 0.20,
      envMap: initEnvMap,
      envMapIntensity: this.lowMaterial ? 0.78 : 1.10,
      ...(this.isGhost
        ? { transparent: true, opacity: 0.32, depthWrite: false, depthTest: true, alphaTest: 0, colorWrite: true }
        : OPAQUE_MAT_FLAGS),
    });
    this.wheelVcMaterial = this.isGhost ? createWheelVcMaterial(true) : SHARED_WHEEL_VC_MAT;
    this.tireMaterial = this.isGhost
      ? new THREE.MeshStandardMaterial({ color: 0x181b20, roughness: 0.85, metalness: 0.04, transparent: true, opacity: 0.3, depthWrite: false, depthTest: true, alphaTest: 0 })
      : SHARED_TIRE_MAT;
    const staticVcMat = this.isGhost
      ? new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, metalness: 0.2, roughness: 0.8, transparent: true, opacity: 0.28, depthWrite: false, depthTest: true, alphaTest: 0 })
      : SHARED_STATIC_VC_MAT;
    const lodChassisMat = this.isGhost
      ? new THREE.MeshStandardMaterial({ color: 0xffffff, vertexColors: true, metalness: 0.12, roughness: 0.74, transparent: true, opacity: 0.28, depthWrite: false, depthTest: true, alphaTest: 0 })
      : SHARED_LOD_CHASSIS_MAT;
    this.brakeGlowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.95, 0.025, 0.02), ...OPAQUE_MAT_FLAGS });
    this.headlightGlowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1, 0.98, 0.9), ...OPAQUE_MAT_FLAGS });

    // Layer-2 shadow proxy: single merged low-poly silhouette casts sun/showroom shadow while layer-0 meshes skip shadow pass
    this.shadowProxyMesh = null;
    if (!this.isGhost && lodModel) {
      const proxyGeo = getShadowProxyGeo(lodModel, this.isPlayer || this.isShowroom);
      if (proxyGeo) {
        this.shadowProxyMesh = new THREE.Mesh(proxyGeo, SHARED_SHADOW_PROXY_MAT);
        this.shadowProxyMesh.name = 'shadow_proxy';
        this.shadowProxyMesh.layers.set(SHADOW_PROXY_LAYER);
        this.shadowProxyMesh.castShadow = true;
        this.shadowProxyMesh.receiveShadow = false;
        this.modelOffset.add(this.shadowProxyMesh);
      }
    }
    const hasShadowProxy = !!this.shadowProxyMesh;

    const owned = new Set([this.bodyMaterial, this.detailsMaterial, this.wheelVcMaterial, this.glassMaterial, this.tireMaterial, staticVcMat, lodChassisMat]);
    const clonedRawMats = new Map();
    const normalizeRawMat = (rawMat) => {
      if (!rawMat) return rawMat;
      if (owned.has(rawMat)) return rawMat;
      let m = clonedRawMats.get(rawMat.uuid);
      if (!m) {
        m = rawMat.clone();
        if (this.isGhost) {
          m.transparent = true;
          m.opacity = 0.28;
          m.depthWrite = false;
        } else {
          // Force opaque state on all non-glass GLB sub-meshes (e.g. Taillight_Glass, Projector_Glass, interior)
          m.transparent = false;
          m.opacity = 1.0;
          m.depthWrite = true;
          m.depthTest = true;
          m.alphaTest = 0;
          m.colorWrite = true;
        }
        clonedRawMats.set(rawMat.uuid, m);
      }
      return m;
    };

    const configureModelTree = (rootObj) => {
      const bodyObj = rootObj.getObjectByName('body'); if (bodyObj) bodyObj.material = this.bodyMaterial;
      const glassObj = rootObj.getObjectByName('glass'); if (glassObj) { glassObj.material = this.glassMaterial; glassObj.renderOrder = 1; }
      for (const n of ['rim_fl', 'rim_fr', 'rim_rl', 'rim_rr', 'trim']) {
        const o = rootObj.getObjectByName(n);
        if (o) o.material = o.geometry?.attributes?.color ? this.wheelVcMaterial : this.detailsMaterial;
      }

      rootObj.traverse((ch) => {
        if (!ch.isMesh) return;
        const isB = ch.name === 'body', isG = ch.name === 'glass', w = inWheel(ch), ext = isB || ch.name === 'trim' || w;
        if (isG) {
          ch.material = this.glassMaterial;
          ch.renderOrder = 1;
        } else {
          if (ch.userData._isStaticVc) {
            ch.material = staticVcMat;
          } else if (ch.geometry?.attributes?.color && (ch.name === 'chassis_dark' || ch.name === 'steering_rim' || ch.material?.name === 'Chassis_Dark')) {
            ch.material = lodChassisMat;
          } else if (w && !ch.name.startsWith('rim_') && (ch.name.startsWith('tire') || ch.material?.name === 'Tires')) {
            ch.material = this.tireMaterial;
          }
          ch.renderOrder = 0;
        }
        ch.visible = true;
        ch.castShadow = !this.isGhost && !hasShadowProxy && (this.isPlayer || this.isShowroom ? ext : isB);
        ch.receiveShadow = !this.isGhost && ext;
        if (Array.isArray(ch.material)) {
          ch.material = ch.material.map((m) => normalizeRawMat(m));
        } else if (ch.material && !isG) {
          ch.material = normalizeRawMat(ch.material);
        }
        if (this.isGhost && ch.material && !Array.isArray(ch.material)) {
          ch.material.depthWrite = false;
        }
      });
    };

    configureModelTree(cloned);

    // Optional distance LOD group for AI cars (shares body/glass/details materials & shared wheel pivots)
    const canSwapLod = !this.isPlayer && !this.isShowroom && !this.isGhost && !!lodModel && lodModel !== baseModel && !_isLodPrototype(baseModel);
    this._lodGroup = null;
    if (canSwapLod) {
      const lodCloned = lodModel.clone(true);
      const lodSw = lodCloned.getObjectByName('steering_wheel');
      if (lodSw && lodSw.parent) lodSw.parent.remove(lodSw);
      configureModelTree(lodCloned);
      lodCloned.visible = false;
      this._lodGroup = lodCloned;
      this.modelOffset.add(lodCloned);
    }

    const geos = getSharedGeos();
    if (options.accentColor && options.hasWing) {
      const wcMat = this.isGhost
        ? new THREE.MeshStandardMaterial({ color: 0x16181d, roughness: 0.35, metalness: 0.6, transparent: true, opacity: 0.32, depthWrite: false, depthTest: true, alphaTest: 0 })
        : SHARED_WING_CARBON_MAT;
      const weMat = new THREE.MeshStandardMaterial({
        color: new THREE.Color(options.accentColor),
        roughness: 0.35,
        metalness: 0.5,
        ...(this.isGhost ? { transparent: true, opacity: 0.32, depthWrite: false, depthTest: true, alphaTest: 0 } : OPAQUE_MAT_FLAGS),
      });
      const wc = new THREE.Mesh(geos.wingCarbonGeo, wcMat);
      const we = new THREE.Mesh(geos.wingEndGeo, weMat);
      wc.renderOrder = we.renderOrder = 0;
      wc.castShadow = we.castShadow = !this.isGhost; this.modelOffset.add(wc, we);
    }

    const mkAdd = (r, g, b, op) => new THREE.MeshBasicMaterial({ color: new THREE.Color(r, g, b), transparent: true, opacity: op, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: true });
    this.wheelPivots = []; this.rotorMeshes = []; this.rotorGlowMat = mkAdd(1.4, 0.24, 0.04, 0);
    this.wheelBlurMeshes = []; this.wheelBlurMat = null;
    if (!this.isGhost) {
      const bTex = getWheelBlurTexture();
      if (bTex) {
        this.wheelBlurMat = new THREE.MeshStandardMaterial({
          map: bTex,
          transparent: true,
          opacity: 0,
          depthWrite: false,
          metalness: 0.80,
          roughness: 0.24,
          envMap: initEnvMap,
          envMapIntensity: 1.05,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
        });
      }
    }
    const _wBox = new THREE.Box3(), _wSize = new THREE.Vector3();
    for (const wn of ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr']) {
      const wObj = cloned.getObjectByName(wn); if (!wObj || !wObj.parent) continue;
      const isLeft = wn.endsWith('l');
      const steerPivot = new THREE.Group(), spinPivot = new THREE.Group();
      steerPivot.position.copy(wObj.position); const baseY = wObj.position.y;
      wObj.position.set(0, 0, 0);
      let outerX = isLeft ? -0.115 : 0.115;
      let rimR = 0.23;
      if (!this.isGhost && this.wheelBlurMat) {
        wObj.updateMatrixWorld(true);
        _wBox.setFromObject(wObj);
        _wBox.getSize(_wSize);
        if (Number.isFinite(_wBox.min.x) && _wSize.x > 0.05 && _wSize.y > 0.25) {
          outerX = isLeft ? (_wBox.min.x - 0.006) : (_wBox.max.x + 0.006);
          rimR = Math.max(0.20, Math.min(0.255, _wSize.y * 0.365));
        }
      }
      steerPivot.add(spinPivot); spinPivot.add(wObj);
      let lodWheel = null;
      if (this._lodGroup) {
        const lw = this._lodGroup.getObjectByName(wn);
        if (lw) {
          lw.position.set(0, 0, 0);
          lw.visible = false;
          spinPivot.add(lw);
          lodWheel = lw;
        }
      }
      if (!this.isGhost) {
        const rotor = new THREE.Mesh(geos.rotorGeo, this.rotorGlowMat);
        rotor.position.set(isLeft ? 0.02 : -0.02, 0, 0); rotor.visible = false;
        steerPivot.add(rotor); this.rotorMeshes.push(rotor);
        if (this.wheelBlurMat) {
          const bGeo = isLeft ? geos.wheelBlurGeoL : geos.wheelBlurGeoR;
          const bMesh = new THREE.Mesh(bGeo, this.wheelBlurMat);
          bMesh.position.set(outerX, 0, 0);
          bMesh.scale.setScalar(rimR);
          bMesh.visible = false;
          bMesh.renderOrder = 2;
          spinPivot.add(bMesh);
          this.wheelBlurMeshes.push({ mesh: bMesh, sign: isLeft ? 1 : -1 });
        }
      }
      this.modelOffset.add(steerPivot);
      this.wheelPivots.push({ name: wn, steerPivot, spinPivot, baseY, isFront: wn === 'wheel_fl' || wn === 'wheel_fr', hiWheel: wObj, lodWheel });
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

      const csMat = getContactShadowMaterial();
      if (csMat) {
        const sm = new THREE.Mesh(geos.shadowGeo, csMat);
        sm.position.set(0, 0.025, 0.14); sm.renderOrder = 2; this.modelOffset.add(sm);
      }

      // Soft red taillight / brake-light ground reflection decal behind rear bumper
      const tailGlowTex = getTailGlowTexture();
      if (tailGlowTex) {
        this.tailGlowMat = new THREE.MeshBasicMaterial({
          map: tailGlowTex,
          transparent: true,
          opacity: 0.0,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -3,
          polygonOffsetUnits: -3,
        });
        this.tailGlowMesh = new THREE.Mesh(geos.tailGlowGeo, this.tailGlowMat);
        this.tailGlowMesh.position.set(0, 0.045, 2.55);
        this.tailGlowMesh.renderOrder = 3;
        this.tailGlowMesh.visible = false;
        this.modelOffset.add(this.tailGlowMesh);
      }
    }
    this._isNight = false;
    this._isRain = false;

    this.headlights = [];
    if (this.isPlayer) {
      for (const sx of [-0.62, 0.62]) {
        const spot = new THREE.SpotLight(0xfff4e0, 0, 85, Math.PI * 0.22, 0.7, 1.6);
        spot.position.set(sx, 0.66, -2.08);
        const tgt = new THREE.Object3D(); tgt.position.set(sx * 1.4, -0.35, -32);
        this.modelOffset.add(spot, tgt); spot.target = tgt; this.headlights.push(spot);
      }
    }
    this._interiorMesh = cloned.getObjectByName('main_int_vc') || null;
    this.steeringWheel = cloned.getObjectByName('steering_wheel') || null;
  }

  updateLod(camDistSq) {
    if (this.isPlayer || this.isShowroom || this.isGhost || !Number.isFinite(camDistSq)) return;
    if (this._lodGroup) {
      const nextLod = this._usingLod ? camDistSq >= LOD_OFF_DIST_SQ : camDistSq > LOD_ON_DIST_SQ;
      if (nextLod !== this._usingLod) {
        this._usingLod = nextLod;
        this.model.visible = !nextLod;
        this._lodGroup.visible = nextLod;
        for (let i = 0; i < this.wheelPivots.length; i++) {
          const wp = this.wheelPivots[i];
          if (wp.hiWheel) wp.hiWheel.visible = !nextLod;
          if (wp.lodWheel) wp.lodWheel.visible = nextLod;
        }
      }
    }
    const hideCabin = camDistSq > CABIN_CULL_DIST_SQ;
    if (hideCabin !== this._cabinHidden) {
      this._cabinHidden = hideCabin;
      if (this._interiorMesh) this._interiorMesh.visible = !hideCabin;
      if (this.steeringWheel) this.steeringWheel.visible = !hideCabin;
    }
  }

  setColor(hex) { this.bodyMaterial.color.set(hex); }

  setDynamicEnvMap(tex) {
    const next = tex || null;
    if (next === this._dynEnvMap) return;
    const toggle = (next === null) !== (this._dynEnvMap === null);
    this._dynEnvMap = next;
    for (const mat of [this.bodyMaterial, this.glassMaterial, this.detailsMaterial, this.wheelBlurMat]) {
      if (!mat) continue;
      mat.envMap = next;
      if (toggle) mat.needsUpdate = true;
    }
  }

  setNightMode(isNight, isRain = false) {
    this._isNight = !!isNight;
    this._isRain = !!isRain;
    const on = !!(isNight || isRain);
    for (const s of this.headlights) s.intensity = isNight ? 4.8 : isRain ? 1.6 : 0;
    for (const m of this.headlightMeshes) m.visible = on;
    if (this.headBeamMesh) { this.headBeamMesh.visible = on && this.isPlayer && !this.isShowroom; this.headBeamMat.uniforms.uOpacity.value = isNight ? 0.075 : 0.035; }
    this.headlightGlowMat.color.setRGB(on ? 1.45 : 1, on ? 1.36 : 0.98, on ? 1.22 : 0.9);
  }

  syncFromPhysics(phys, alpha = 1.0, dt = -1) {
    this.root.position.lerpVectors(phys.prevPos, phys.pos, alpha);
    this.root.quaternion.slerpQuaternions(phys.prevQuat, phys.quat, alpha);
    let maxOmega = 0;
    for (let i = 0; i < this.wheelPivots.length; i++) {
      const wp = this.wheelPivots[i], w = phys.wheels[i]; if (!w) continue;
      if (wp.isFront) wp.steerPivot.rotation.y = phys.steerAngle;
      wp.spinPivot.rotation.x = -w.spinAngle;
      wp.steerPivot.position.y = wp.baseY + THREE.MathUtils.clamp(w.grounded ? w.compression - 0.06 : -(SUSP_REST - 0.06), -0.18, 0.16);
      const om = Math.abs(w.omega ?? (phys.telemetry.speedAbs / WHEEL_RADIUS));
      if (om > maxOmega) maxOmega = om;
    }
    if (this.wheelBlurMat && this.wheelBlurMeshes.length) {
      const blurAmt = THREE.MathUtils.smoothstep(maxOmega, 24, 98);
      const showBlur = blurAmt > 0.02 && !this.isGhost;
      this.wheelBlurMat.opacity = blurAmt * 0.94;
      for (let i = 0; i < this.wheelBlurMeshes.length; i++) {
        const bm = this.wheelBlurMeshes[i];
        bm.mesh.visible = showBlur;
        if (showBlur) {
          const w = phys.wheels[i];
          bm.mesh.rotation.x = (w ? w.spinAngle * 0.37 : 0) * bm.sign;
        }
      }
    }
    if (this.steeringWheel) this.steeringWheel.rotation.y = -phys.steerAngle * 2.4;
    if (this.isGhost) return;

    const tel = phys.telemetry;
    const braking = tel.brake > 0.1;
    if (braking) this.brakeGlowMat.color.setRGB(2.25, 0.09, 0.03);
    else this.brakeGlowMat.color.setRGB(0.95, 0.025, 0.02);

    if (this.tailGlowMesh && this.tailGlowMat) {
      const baseOp = this._isNight ? 0.34 : this._isRain ? 0.22 : 0.0;
      const brakeOp = braking ? (this._isNight ? 0.78 : this._isRain ? 0.64 : 0.28) : baseOp;
      this.tailGlowMesh.visible = brakeOp > 0.01 && !this.isShowroom;
      this.tailGlowMat.opacity = brakeOp;
    }

    const heat = tel.brakeHeat || 0, showR = heat > 0.08;
    if (showR) { this.rotorGlowMat.opacity = Math.min(0.62, heat * 0.62); this.rotorGlowMat.color.setRGB(1.15 + heat * 0.75, 0.15 + heat * 0.32, 0.02 + heat * 0.06); }
    for (let i = 0; i < this.rotorMeshes.length; i++) this.rotorMeshes[i].visible = showR;

    if (this.exhaustGroup) {
      let fxDt;
      if (dt >= 0) {
        fxDt = Math.min(0.05, dt);
      } else {
        const nowSec = (typeof performance !== 'undefined' ? performance.now() : Date.now()) * 0.001;
        fxDt = this._lastFxTime > 0 ? Math.min(0.05, Math.max(0, nowSec - this._lastFxTime)) : (1 / 60);
        this._lastFxTime = nowSec;
      }
      const bf = tel.backfire || 0;
      if (tel.boosting) {
        this._fxPhase = (this._fxPhase + 57.0 * fxDt) % 62.831853;
        const flick = 0.86 + 0.14 * Math.sin(this._fxPhase * 6.7) + 0.08 * Math.cos(this._fxPhase * 11.3);
        const kick = 1.0 + bf * 0.45;
        this.exhaustGroup.visible = true;
        this.flameOuterMat.color.setRGB(0.15, 0.68, 1.55); this.flameCoreMat.color.setRGB(0.55, 1.25, 1.85);
        this.flameOuterMat.opacity = 0.72; this.flameCoreMat.opacity = 0.85;
        this.flameOuter.scale.set(1.05 * flick, 1.05 * flick, 1.35 * kick * flick);
        this.flameCore.scale.set(0.95 * flick, 0.95 * flick, 1.25 * kick * flick);
      } else if (bf > 0.05) {
        this._fxPhase = (this._fxPhase + 48.0 * fxDt) % 62.831853;
        const s = (0.55 + bf * 0.65) * (0.78 + 0.22 * Math.sin(this._fxPhase * 5.3));
        this.exhaustGroup.visible = true;
        this.flameOuterMat.color.setRGB(1.45, 0.58, 0.12); this.flameCoreMat.color.setRGB(1.6, 1.15, 0.45);
        this.flameOuterMat.opacity = Math.min(0.72, bf * 0.78); this.flameCoreMat.opacity = Math.min(0.8, bf * 0.85);
        this.flameOuter.scale.set(0.75 + bf * 0.35, 0.75 + bf * 0.35, s * 1.1);
        this.flameCore.scale.set(0.7 + bf * 0.3, 0.7 + bf * 0.3, s);
      } else this.exhaustGroup.visible = false;
    }
  }

  setTransform(pos, quat) { this.root.position.copy(pos); this.root.quaternion.copy(quat); }
}

export const MEASURED_WHEEL_RADIUS = WHEEL_RADIUS;
