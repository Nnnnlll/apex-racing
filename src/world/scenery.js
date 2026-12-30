import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildCoastalStartComplex, buildCoastalEnvironment } from './coastalProps.js';

function seededRand(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function noise2D(x, z, seed) {
  const hash = (ix, iz) => {
    let n = Math.imul(ix, 374761393) + Math.imul(iz, 668265263) + Math.imul(seed, 1442695041);
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967295;
  };
  const ix = Math.floor(x), iz = Math.floor(z), fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uz = fz * fz * (3 - 2 * fz);
  const a = hash(ix, iz), b = hash(ix + 1, iz), c = hash(ix, iz + 1), d = hash(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function ridgedFbm(x, z, seed, oct = 4) {
  let sum = 0, amp = 0.55, freq = 1, norm = 0, w = 1;
  for (let o = 0; o < oct; o++) {
    let r = 1 - Math.abs(noise2D(x * freq, z * freq, seed + o * 97) * 2 - 1);
    r = r * r * w; w = Math.max(0.25, Math.min(1, r * 1.6));
    sum += r * amp; norm += amp; freq *= 2.08; amp *= 0.48;
  }
  return sum / norm;
}

const smoothstep = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

function mergeList(geos) {
  const clean = geos.map((g) => { const o = g.index ? g.toNonIndexed() : g; if (o !== g) g.dispose(); return o; });
  const m = mergeGeometries(clean, false);
  for (const g of clean) g.dispose();
  return m;
}

const REFLECTION_LAYER = 1;

function enableReflectionLayer(obj) {
  if (!obj) return;
  obj.traverse((c) => {
    if (c.isMesh) c.layers.enable(REFLECTION_LAYER);
  });
}

function mkInstanced(geo, mat, mats, cols = null) {
  const inst = new THREE.InstancedMesh(geo, mat, mats.length);
  for (let i = 0; i < mats.length; i++) {
    inst.setMatrixAt(i, mats[i]);
    if (cols && cols[i]) inst.setColorAt(i, cols[i]);
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  inst.computeBoundingSphere();
  return inst;
}

function addQuadrantInstanced(group, geo, mat, matrices, colors, cx, cz, {
  name = '',
  castShadow = false,
  receiveShadow = false,
  reflection = false,
  shadowCasters = null,
  visible = true,
  renderOrder = 0,
  outMeshes = null,
} = {}) {
  const qMats = [[], [], [], []];
  const qCols = colors ? [[], [], [], []] : null;
  for (let i = 0; i < matrices.length; i++) {
    const m = matrices[i];
    const q = (m.elements[12] >= cx ? 1 : 0) | (m.elements[14] >= cz ? 2 : 0);
    qMats[q].push(m);
    if (qCols) qCols[q].push(colors[i]);
  }
  for (let q = 0; q < 4; q++) {
    if (!qMats[q].length) continue;
    const inst = mkInstanced(geo, mat, qMats[q], qCols ? qCols[q] : null);
    inst.castShadow = castShadow;
    inst.receiveShadow = receiveShadow;
    inst.visible = visible;
    if (renderOrder) inst.renderOrder = renderOrder;
    if (name) inst.name = `${name}_q${q}`;
    if (reflection) inst.layers.enable(REFLECTION_LAYER);
    group.add(inst);
    if (shadowCasters) shadowCasters.push(inst);
    if (outMeshes) outMeshes.push(inst);
  }
}

function freezeStaticMatrices(root, dynamicNodes = []) {
  root.updateMatrixWorld(true);
  const keepDynamic = new Set();
  for (let i = 0; i < dynamicNodes.length; i++) {
    const node = dynamicNodes[i];
    if (!node) continue;
    node.traverse((child) => keepDynamic.add(child));
  }
  root.traverse((obj) => {
    if (!keepDynamic.has(obj)) obj.matrixAutoUpdate = false;
  });
}

function buildMountainRangeMesh(bounds, theme, textures) {
  const isAlp = theme === 'alpine', seed = isAlp ? 7331 : 4159;
  const angSegs = 200, radSegs = 12, cols = radSegs + 1, vCnt = (angSegs + 1) * cols;
  const cx = bounds.center.x, cz = bounds.center.z;
  const pos = new Float32Array(vCnt * 3), col = new Float32Array(vCnt * 3);
  const heights = new Float32Array(vCnt), meta = new Float32Array(vCnt), idx = new Uint32Array(angSegs * radSegs * 6);

  for (let i = 0; i <= angSegs; i++) {
    const a = i === angSegs ? 0 : (i / angSegs) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
    const coastMask = isAlp ? 1 : 1 - smoothstep(-0.08, 0.42, ca);
    const macro = 0.46 + 0.54 * noise2D(ca * 3.1 + 1.7, sa * 3.1 + 5.2, seed + 23);
    const sub = 0.72 + 0.28 * Math.sin(a * 7 + 0.8) * Math.cos(a * 3 - 1.1);
    const meand = (noise2D(ca * 2.2 + 4.1, sa * 2.2 - 3.7, seed + 11) - 0.5) * 160;
    for (let j = 0; j <= radSegs; j++) {
      const u = j / radSegs, r = 1360 + 1280 * u + meand * Math.sin(u * Math.PI);
      const wx = cx + ca * r, wz = cz + sa * r, sc = isAlp ? 0.00145 : 0.00115;
      const rM = ridgedFbm(wx * sc, wz * sc, seed + 41, 4);
      const rS = ridgedFbm(wx * sc * 1.45 + 11.3, wz * sc * 1.45 - 7.9, seed + 83, 3);
      const rC = ridgedFbm(wx * sc * 3.1 - 5.4, wz * sc * 3.1 + 17.2, seed + 137, 3);
      const fE = Math.exp(-Math.pow((u - 0.30) / 0.19, 2)), mE = Math.exp(-Math.pow((u - 0.62) / 0.24, 2));
      const edge = smoothstep(0, 0.14, u) * smoothstep(0, 0.16, 1 - u);
      const crag = (rC - 0.45) * (isAlp ? 68 : 34);
      const h = isAlp
        ? -22 + edge * (Math.max(fE * (175 + 145 * rS) * (0.76 + 0.24 * macro), mE * (220 + 340 * rM * macro * sub)) + crag)
        : -28 + edge * coastMask * (Math.max(fE * (85 + 95 * rS) * (0.72 + 0.28 * macro), mE * (115 + 175 * rM * macro * sub)) + crag);
      const vi = i * cols + j;
      pos[vi * 3] = wx; pos[vi * 3 + 1] = h; pos[vi * 3 + 2] = wz; heights[vi] = h; meta[vi] = rS;
    }
  }
  let io = 0;
  for (let i = 0; i < angSegs; i++) for (let j = 0; j < radSegs; j++) {
    const a = i * cols + j, b = a + cols, c = a + 1, d = b + 1;
    idx[io++] = a; idx[io++] = b; idx[io++] = c; idx[io++] = b; idx[io++] = d; idx[io++] = c;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1)); geo.computeVertexNormals();
  const norms = geo.attributes.normal, cTmp = new THREE.Color();
  const cLow = new THREE.Color(isAlp ? 0x3d4e44 : 0x526056), cMid = new THREE.Color(isAlp ? 0x55606a : 0x7a7160);
  const cHi = new THREE.Color(isAlp ? 0xcfd7e0 : 0x948874), cClf = new THREE.Color(isAlp ? 0x4b555f : 0x827563);
  for (let i = 0; i < vCnt; i++) {
    const h = heights[i], ny = Math.max(0, Math.min(1, norms.getY(i))), v = meta[i];
    if (isAlp) {
      const tR = smoothstep(125, 230, h);
      cTmp.copy(cLow).lerp(cMid, tR).lerp(cClf, (1 - smoothstep(0.48, 0.82, ny)) * 0.45 * tR);
      const sl = 248 + (v - 0.5) * 68 - (ny - 0.65) * 110;
      cTmp.lerp(cHi, smoothstep(sl - 36, sl + 44, h) * smoothstep(0.42, 0.72, ny + smoothstep(325, 445, h) * 0.22));
    } else {
      cTmp.copy(cLow).lerp(cMid, smoothstep(50, 155, h)).lerp(cClf, (1 - smoothstep(0.58, 0.88, ny)) * smoothstep(25, 110, h) * 0.5)
        .lerp(cHi, smoothstep(160, 245, h) * 0.55);
    }
    const sh = 0.93 + v * 0.14;
    col[i * 3] = Math.min(1, cTmp.r * sh); col[i * 3 + 1] = Math.min(1, cTmp.g * sh); col[i * 3 + 2] = Math.min(1, cTmp.b * sh);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mtnMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0.0, envMapIntensity: 0.25 });
  mtnMat.customProgramCacheKey = () => `apex_mtn_triplanar_${isAlp ? 'alp' : 'coast'}_v2`;
  mtnMat.onBeforeCompile = (shader) => {
    shader.uniforms.uRockMap = { value: textures.gravelColor };
    shader.uniforms.uRockNormal = { value: textures.gravelNormal };
    shader.uniforms.uGrassMap = { value: textures.grassColor };
    shader.uniforms.uIsAlpine = { value: isAlp ? 1.0 : 0.0 };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMtnWp;\nvarying vec3 vMtnN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMtnWp = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvMtnN = normalize(mat3(modelMatrix) * normal);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
uniform sampler2D uRockMap;
uniform sampler2D uRockNormal;
uniform sampler2D uGrassMap;
uniform float uIsAlpine;
varying vec3 vMtnWp;
varying vec3 vMtnN;
float mtnH(vec2 p){ p = fract(p * vec2(127.1, 311.7)); p += dot(p, p + 34.5); return fract(p.x * p.y); }
float mtnN(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mtnH(i), mtnH(i + vec2(1.0, 0.0)), f.x), mix(mtnH(i + vec2(0.0, 1.0)), mtnH(i + vec2(1.0, 1.0)), f.x), f.y);
}
vec3 mtnTriW(vec3 n){
  vec3 w = pow(abs(n), vec3(4.0));
  return w / max(w.x + w.y + w.z, 1e-4);
}
vec3 mtnTriCol(sampler2D tex, vec3 wp, vec3 w, float sc){
  return texture2D(tex, wp.zy * sc).rgb * w.x + texture2D(tex, wp.xz * sc).rgb * w.y + texture2D(tex, wp.xy * sc).rgb * w.z;
}
vec3 mtnTriNorm(sampler2D ntex, vec3 wp, vec3 wn, vec3 w, float sc, float str){
  vec3 nx = texture2D(ntex, wp.zy * sc).xyz * 2.0 - 1.0;
  vec3 ny = texture2D(ntex, wp.xz * sc).xyz * 2.0 - 1.0;
  vec3 nz = texture2D(ntex, wp.xy * sc).xyz * 2.0 - 1.0;
  nx.xy *= str; ny.xy *= str; nz.xy *= str;
  vec3 wx = vec3(wn.x + nx.z * sign(wn.x), wn.y + nx.y, wn.z + nx.x);
  vec3 wy = vec3(wn.x + ny.x, wn.y + ny.z * sign(wn.y), wn.z + ny.y);
  vec3 wz = vec3(wn.x + nz.x, wn.y + nz.y, wn.z + nz.z * sign(wn.z));
  return normalize(wx * w.x + wy * w.y + wz * w.z);
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
  vec3 mWN = normalize(vMtnN);
  vec3 mTW = mtnTriW(mWN);
  float mN1 = mtnN(vMtnWp.xz * 0.0085);
  float mN2 = mtnN(vMtnWp.xz * 0.028 + vec2(5.1, 9.2));
  float mN3 = mtnN(vMtnWp.xz * 0.004 + vec2(12.3, 4.7));
  float strata = 0.5 + 0.5 * sin(vMtnWp.y * 0.14 + mN1 * 5.6 + mN2 * 2.1);
  float cliffMask = smoothstep(0.84, 0.54, mWN.y);
  // Dual-scale triplanar rock strata & crags (zero stretching on sheer alpine/coastal walls)
  vec3 rkMacro = mtnTriCol(uRockMap, vMtnWp, mTW, 1.0 / 48.0);
  vec3 rkDetail = mtnTriCol(uRockMap, vMtnWp, mTW, 1.0 / 16.0);
  vec3 rkTint = uIsAlpine > 0.5 ? vec3(0.58, 0.62, 0.68) : vec3(0.76, 0.69, 0.58);
  vec3 rockCol = mix(rkMacro, rkDetail, 0.45) * rkTint * (0.68 + 0.40 * strata + (mN2 - 0.5) * 0.24);
  // Lower/mid slope pine-forest canopy patches + sunlit meadow clearings
  vec3 grTex = mtnTriCol(uGrassMap, vMtnWp, mTW, 1.0 / 32.0);
  float forestMask = smoothstep(0.36, 0.72, mN3 * 0.65 + mN1 * 0.35) * (1.0 - smoothstep(130.0, 220.0, vMtnWp.y));
  vec3 pineCol = mix(vec3(0.08, 0.13, 0.07), vec3(0.14, 0.20, 0.11), mN2);
  vec3 meadowCol = grTex * (uIsAlpine > 0.5 ? vec3(0.92, 1.06, 0.78) : vec3(1.06, 1.04, 0.76)) * (0.80 + 0.38 * mN2);
  vec3 slopeCol = mix(mix(diffuseColor.rgb * (0.84 + 0.32 * mN1), meadowCol, 0.55), pineCol, forestMask * (uIsAlpine > 0.5 ? 0.68 : 0.48));
  vec3 mtnCol = mix(slopeCol, rockCol, clamp(cliffMask * 0.88 + smoothstep(155.0, 260.0, vMtnWp.y) * 0.45 * uIsAlpine, 0.0, 0.94));
  // Wind-scoured alpine snow caps modulated by slope & ridge crevices (capped <= 0.82 linear to prevent clipping)
  float mSnowMask = uIsAlpine * smoothstep(215.0 + (mN1 - 0.5) * 65.0, 285.0 + (mN1 - 0.5) * 45.0, vMtnWp.y)
    * smoothstep(0.42, 0.70, mWN.y) * smoothstep(0.28, 0.68, rkMacro.r * 0.5 + mN2 * 0.5);
  mtnCol = mix(mtnCol, vec3(0.66, 0.72, 0.78), mSnowMask * 0.88);
  diffuseColor.rgb = min(mtnCol, vec3(0.82));`)
      .replace('#include <roughnessmap_fragment>', `float roughnessFactor = roughness;
  roughnessFactor = mix(0.95, 0.86, clamp(cliffMask, 0.0, 1.0));
  roughnessFactor = mix(roughnessFactor, 0.68, mSnowMask);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
  vec3 mN_a = mtnTriNorm(uRockNormal, vMtnWp, mWN, mTW, 1.0 / 48.0, 1.35);
  vec3 mN_b = mtnTriNorm(uRockNormal, vMtnWp, mWN, mTW, 1.0 / 16.0, 0.95);
  vec3 mtnWorldN = normalize(mix(mN_a, mN_b, 0.42));
  normal = normalize(mat3(viewMatrix) * mtnWorldN);`);
  };
  const mesh = new THREE.Mesh(geo, mtnMat);
  mesh.name = 'mountain_range';
  mesh.layers.enable(REFLECTION_LAYER);
  return mesh;
}

export function buildScenery(track, textures, density = 1.0, isNight = false, shadowsEnabled = false) {
  const { def, samples, sampleCount, ds, halfWidth, wallOffset, terrainHeight, bounds } = track;
  const group = new THREE.Group(); group.name = `scenery_${def.id}`;
  const shadowCasters = [];
  const rand = seededRand(def.id === 'coastal_gp' ? 101 : def.id === 'alpine_ridge' ? 202 : 303);
  const dummy = new THREE.Object3D(), color = new THREE.Color(), mTmp = new THREE.Matrix4();
  const isCoastalGP = def.id === 'coastal_gp';
  const gsSteelMat = new THREE.MeshStandardMaterial({ color: 0x1c2128, roughness: 0.54, metalness: 0.48 });
  const propObstacles = [];
  let coastalStart = null, coastalEnv = null;
  let winMat = null, stripeMat = null, startBulbInst = null, flagsMesh = null, flagAnchors = null, flagVertsPer = 0;
  let inBuildingZone = () => false;

  const foliageUniforms = {
    uWindTime: { value: 0.0 },
    uSunDir: { value: new THREE.Vector3(0.4, 0.7, 0.5).normalize() },
    uSunCol: { value: new THREE.Color(0.95, 0.88, 0.76) },
  };
  const applyFoliageShader = (mat, cacheKey, { swayAmp = 0.12, swayHeight = 8.0, sssStrength = 0.22, sssTint = [0.62, 0.88, 0.32], dappleAmp = 0.12 } = {}) => {
    mat.customProgramCacheKey = () => cacheKey;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = foliageUniforms.uWindTime;
      shader.uniforms.uSunDir = foliageUniforms.uSunDir;
      shader.uniforms.uSunCol = foliageUniforms.uSunCol;
      shader.uniforms.uSwayAmp = { value: swayAmp };
      shader.uniforms.uSwayHeight = { value: swayHeight };
      shader.uniforms.uSssStrength = { value: sssStrength };
      shader.uniforms.uSssTint = { value: new THREE.Color().setRGB(sssTint[0], sssTint[1], sssTint[2]) };
      shader.uniforms.uDappleAmp = { value: dappleAmp };
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
uniform float uWindTime;
uniform float uSwayAmp;
uniform float uSwayHeight;
varying float vFolTip;
varying vec3 vFolWp;
varying vec3 vFolWorldN;`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec4 _folOrig = modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 );
  mat3 _folNMat = mat3( modelMatrix ) * mat3( instanceMatrix );
#else
  vec4 _folOrig = modelMatrix * vec4( 0.0, 0.0, 0.0, 1.0 );
  mat3 _folNMat = mat3( modelMatrix );
#endif
  vFolTip = clamp( transformed.y / uSwayHeight, 0.0, 1.0 );
  float _fW = sin( uWindTime * 1.40 + _folOrig.x * 0.09 + _folOrig.z * 0.07 ) * 0.72
            + sin( uWindTime * 2.55 + _folOrig.x * 0.21 - _folOrig.z * 0.17 + transformed.y * 0.26 ) * 0.28;
  float _fSw = _fW * uSwayAmp * vFolTip * vFolTip;
  transformed.x += _fSw;
  transformed.z += _fSw * 0.62;
#ifdef USE_INSTANCING
  vFolWp = ( modelMatrix * instanceMatrix * vec4( transformed, 1.0 ) ).xyz;
#else
  vFolWp = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;
#endif
  vFolWorldN = normalize( _folNMat * normal );`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>
uniform vec3 uSunDir;
uniform vec3 uSunCol;
uniform float uSssStrength;
uniform vec3 uSssTint;
uniform float uDappleAmp;
varying float vFolTip;
varying vec3 vFolWp;
varying vec3 vFolWorldN;
float folLeafDapple( vec3 p ) {
  float a = sin( p.x * 2.35 + p.z * 1.85 ) * cos( p.y * 2.65 - p.x * 1.55 );
  float b = sin( p.z * 5.20 - p.y * 4.40 + p.x * 3.10 );
  return a * 0.62 + b * 0.38;
}`)
        .replace('#include <color_fragment>', `#include <color_fragment>
  float folCamD = length( cameraPosition - vFolWp );
  float folNear = 1.0 - smoothstep( 36.0, 145.0, folCamD );
  float folDap = folLeafDapple( vFolWp * 0.85 );
  diffuseColor.rgb *= 1.0 + folDap * uDappleAmp * ( 0.32 + 0.68 * folNear );`)
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
  roughnessFactor = clamp( roughnessFactor - folDap * 0.05 * folNear, 0.76, 0.92 );`)
        .replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
  vec3 fViewDir = normalize( cameraPosition - vFolWp );
  vec3 fSunDir = normalize( uSunDir );
  vec3 fWN = normalize( vFolWorldN );
  float backTrans = pow( clamp( dot( fViewDir, -fSunDir ), 0.0, 1.0 ), 3.2 );
  float wrapSun = clamp( ( dot( fWN, fSunDir ) + 0.48 ) / 1.48, 0.0, 1.0 );
  float sssMask = clamp( 0.22 + 0.78 * vFolTip, 0.0, 1.0 );
  reflectedLight.directDiffuse += diffuseColor.rgb * uSssTint * uSunCol * ( backTrans * 0.72 + wrapSun * 0.26 ) * uSssStrength * sssMask;`);
    };
  };

  // Solid 3D sculpted multi-lobe organic foliage builder (zero flat cards, zero alpha-test overdraw!)
  // Baked Linear RGB AO: darker shaded inner crown/undersides -> rich mid canopy -> sunlit upper/outer lobes.
  const buildSculptedLobeCanopy = (lobes, {
    centerY = 4.6, yMin = 2.6, ySpan = 4.2, maxRad = 3.2,
    cDark = [0.022, 0.044, 0.016], cMid = [0.058, 0.104, 0.032], cTop = [0.118, 0.176, 0.052],
    normBlend = 0.48, displaceAmp = 0.17, flatBottom = 0.78, seedVal = 4242,
  } = {}) => {
    const parts = [];
    const gn = new THREE.Vector3(), vn = new THREE.Vector3();
    for (let li = 0; li < lobes.length; li++) {
      const [cx, cy, cz, rx, ry, rz, detail = 1] = lobes[li];
      const g = new THREE.IcosahedronGeometry(1.0, detail);
      g.deleteAttribute('uv');
      const pos = g.attributes.position;
      const ph = seedVal * 0.013 + li * 2.17;
      for (let v = 0; v < pos.count; v++) {
        const vx = pos.getX(v), vy = pos.getY(v), vz = pos.getZ(v);
        const tuft = 1.0
          + Math.sin(vx * 3.2 + ph + vz * 2.4) * Math.cos(vy * 3.1 - ph * 0.7) * displaceAmp
          + Math.sin(vz * 5.4 - vy * 4.3 + vx * 2.9 + li) * (displaceAmp * 0.44);
        const yFlat = vy < 0 ? flatBottom : 1.0;
        pos.setXYZ(v, cx + vx * rx * tuft, cy + vy * ry * tuft * yFlat, cz + vz * rz * tuft);
      }
      g.computeVertexNormals();
      const norm = g.attributes.normal;
      const cols = new Float32Array(pos.count * 3);
      for (let v = 0; v < pos.count; v++) {
        const px = pos.getX(v), py = pos.getY(v), pz = pos.getZ(v);
        gn.set(norm.getX(v), norm.getY(v), norm.getZ(v)).normalize();
        vn.set(px * 0.85, (py - centerY) * 0.75 + 0.55, pz * 0.85).normalize();
        gn.lerp(vn, normBlend).normalize();
        norm.setXYZ(v, gn.x, gn.y, gn.z);
        const hT = Math.max(0, Math.min(1, (py - yMin) / ySpan));
        const radT = Math.max(0, Math.min(1, Math.hypot(px, (py - centerY) * 0.75, pz) / maxRad));
        const upT = Math.max(0, Math.min(1, gn.y * 0.5 + 0.5));
        const shade = Math.max(0, Math.min(1, hT * 0.52 + radT * 0.28 + upT * 0.26 - 0.06));
        const k = shade < 0.5 ? shade * 2.0 : (shade - 0.5) * 2.0;
        const a = shade < 0.5 ? cDark : cMid;
        const b = shade < 0.5 ? cMid : cTop;
        cols[v * 3] = a[0] + (b[0] - a[0]) * k;
        cols[v * 3 + 1] = a[1] + (b[1] - a[1]) * k;
        cols[v * 3 + 2] = a[2] + (b[2] - a[2]) * k;
      }
      g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      parts.push(g);
    }
    return mergeList(parts);
  };

  // Solid 3D sculpted low Mediterranean / Alpine scrub bush (5 overlapping organic lobes, ~1.5m wide, ~0.9m tall)
  const buildSculptedShrubGeo = (palette, seedVal) => buildSculptedLobeCanopy([
    [0.0, 0.42, 0.0, 0.64, 0.44, 0.62, 1],
    [-0.48, 0.30, 0.24, 0.48, 0.34, 0.46, 1],
    [0.46, 0.32, 0.20, 0.46, 0.34, 0.44, 1],
    [0.08, 0.30, -0.46, 0.50, 0.36, 0.46, 1],
    [-0.18, 0.58, -0.10, 0.40, 0.30, 0.38, 0],
  ], {
    centerY: 0.34, yMin: 0.0, ySpan: 0.92, maxRad: 0.95,
    cDark: palette.dark, cMid: palette.mid, cTop: palette.top,
    normBlend: 0.42, displaceAmp: 0.19, flatBottom: 0.66, seedVal,
  });

  // Solid 3D sculpted tiered Alpine Spruce canopy (6 radially fluted star-lobed drooping bough whorls + fluted spire)
  const buildSculptedSpruceCanopyGeo = () => {
    const sRand = seededRand(9941);
    const parts = [];
    const cDark = [0.014, 0.034, 0.016];
    const cMid = [0.034, 0.076, 0.029];
    const cTop = [0.072, 0.138, 0.046];
    const mixC = (t, out, idx) => {
      const s = Math.max(0, Math.min(1, t));
      const a = s < 0.5 ? cDark : cMid;
      const b = s < 0.5 ? cMid : cTop;
      const k = s < 0.5 ? s * 2.0 : (s - 0.5) * 2.0;
      out[idx] = a[0] + (b[0] - a[0]) * k;
      out[idx + 1] = a[1] + (b[1] - a[1]) * k;
      out[idx + 2] = a[2] + (b[2] - a[2]) * k;
    };

    // [yBase, yTop, rBase, rTop, lobes, droop, twist]
    const whorls = [
      [1.45, 3.65, 2.75, 0.68, 7, 0.42, 0.00],
      [2.85, 5.05, 2.38, 0.58, 7, 0.36, 0.45],
      [4.25, 6.45, 2.00, 0.48, 7, 0.30, 0.92],
      [5.60, 7.75, 1.62, 0.40, 6, 0.25, 1.44],
      [6.90, 8.95, 1.24, 0.30, 6, 0.20, 1.98],
      [8.10, 9.95, 0.88, 0.20, 6, 0.14, 2.52],
    ];
    for (let wi = 0; wi < whorls.length; wi++) {
      const [yBase, yTop, rBase, rTop, lobes, droop, twist] = whorls[wi];
      const segs = lobes * 2;
      const hSpan = yTop - yBase;
      const tierFrac = wi / (whorls.length - 1);
      // 4 rings per whorl: 0=top inner collar, 1=mid draped shoulder, 2=outer star-lobed bough rim, 3=closed underside
      const pos = [], col = [], idx = [];
      const ringCount = 4;
      const lobeJitter = [];
      for (let i = 0; i < segs; i++) {
        lobeJitter.push({
          r: 0.91 + sRand() * 0.18,
          y: (sRand() - 0.5) * 0.16,
          a: (sRand() - 0.5) * 0.08,
        });
      }
      for (let r = 0; r < ringCount; r++) {
        for (let i = 0; i <= segs; i++) {
          const ii = i % segs;
          const isArm = ii % 2 === 0;
          const jit = lobeJitter[ii];
          const ang = twist + (ii / segs) * Math.PI * 2 + jit.a;
          let rad, yy, ao;
          if (r === 0) {
            rad = rTop * (isArm ? 1.04 : 0.92);
            yy = yTop;
            ao = 0.24 + tierFrac * 0.22;
          } else if (r === 1) {
            rad = (rTop * 0.34 + rBase * 0.66) * (isArm ? 1.12 : 0.80) * jit.r;
            yy = yTop - hSpan * 0.44 + (isArm ? 0.05 : -0.05) + jit.y * 0.5;
            ao = (isArm ? 0.58 : 0.34) + tierFrac * 0.26;
          } else if (r === 2) {
            rad = rBase * (isArm ? 1.20 : 0.66) * jit.r;
            yy = yBase + (isArm ? -droop : hSpan * 0.12) + jit.y;
            ao = (isArm ? 0.72 : 0.28) + tierFrac * 0.28;
          } else {
            rad = rBase * 0.22;
            yy = yBase + hSpan * 0.16;
            ao = 0.05 + tierFrac * 0.10;
          }
          pos.push(Math.cos(ang) * rad, yy, Math.sin(ang) * rad);
          const ci = col.length;
          col.push(0, 0, 0);
          mixC(ao, col, ci);
        }
      }
      const stride = segs + 1;
      for (let r = 0; r < ringCount - 1; r++) {
        for (let i = 0; i < segs; i++) {
          const a = r * stride + i, b = a + 1, c = a + stride, d = c + 1;
          idx.push(a, b, c, b, d, c);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      parts.push(g);
    }

    // Sculpted fluted 3D crown leader spire (y = 9.25..11.65m)
    const spSegs = 10;
    const spPos = [], spCol = [], spIdx = [];
    // Ring 0: mid spire, Ring 1: base rim, Ring 2: underside tuck
    const pushSpVert = (x, y, z, ao) => {
      spPos.push(x, y, z);
      const ci = spCol.length;
      spCol.push(0, 0, 0);
      mixC(ao, spCol, ci);
    };
    pushSpVert(0.03, 11.65, -0.02, 1.0); // tip idx 0
    for (let i = 0; i <= spSegs; i++) {
      const ii = i % spSegs;
      const isArm = ii % 2 === 0;
      const a = (ii / spSegs) * Math.PI * 2 + 0.3;
      const r1 = 0.28 * (isArm ? 1.18 : 0.78);
      pushSpVert(Math.cos(a) * r1, 10.45, Math.sin(a) * r1, isArm ? 0.90 : 0.68);
    }
    for (let i = 0; i <= spSegs; i++) {
      const ii = i % spSegs;
      const isArm = ii % 2 === 0;
      const a = (ii / spSegs) * Math.PI * 2 + 0.3;
      const r2 = 0.56 * (isArm ? 1.22 : 0.72);
      pushSpVert(Math.cos(a) * r2, 9.28 + (isArm ? -0.10 : 0.06), Math.sin(a) * r2, isArm ? 0.82 : 0.45);
    }
    for (let i = 0; i <= spSegs; i++) {
      const ii = i % spSegs;
      const a = (ii / spSegs) * Math.PI * 2 + 0.3;
      pushSpVert(Math.cos(a) * 0.14, 9.42, Math.sin(a) * 0.14, 0.20);
    }
    const s1 = 1, s2 = 1 + (spSegs + 1), s3 = s2 + (spSegs + 1);
    for (let i = 0; i < spSegs; i++) {
      spIdx.push(0, s1 + i + 1, s1 + i);
      spIdx.push(s1 + i, s1 + i + 1, s2 + i, s1 + i + 1, s2 + i + 1, s2 + i);
      spIdx.push(s2 + i, s2 + i + 1, s3 + i, s2 + i + 1, s3 + i + 1, s3 + i);
    }
    const spire = new THREE.BufferGeometry();
    spire.setAttribute('position', new THREE.Float32BufferAttribute(spPos, 3));
    spire.setAttribute('color', new THREE.Float32BufferAttribute(spCol, 3));
    spire.setIndex(spIdx);
    spire.computeVertexNormals();
    parts.push(spire);

    return mergeList(parts);
  };

  // Solid 3D sculpted Mediterranean Cypress (woody trunk + spirally fluted organic flame column + sculpted side tufts)
  const buildSculptedCypressGeo = () => {
    const parts = [];
    // Short visible woody lower trunk
    const trunk = new THREE.CylinderGeometry(0.14, 0.22, 1.55, 6);
    trunk.deleteAttribute('uv');
    trunk.translate(0, 0.48, 0);
    const tCols = new Float32Array(trunk.attributes.position.count * 3);
    for (let i = 0; i < trunk.attributes.position.count; i++) {
      const h = Math.max(0, Math.min(1, (trunk.attributes.position.getY(i) + 0.3) / 1.6));
      tCols[i * 3] = 0.055 + 0.025 * h;
      tCols[i * 3 + 1] = 0.039 + 0.018 * h;
      tCols[i * 3 + 2] = 0.025 + 0.011 * h;
    }
    trunk.setAttribute('color', new THREE.BufferAttribute(tCols, 3));
    parts.push(trunk);

    // 10-ring fluted flame column (y = 1.0..9.6m, 12 radial segs with 6 spiral ridges)
    const cDark = [0.015, 0.036, 0.015];
    const cMid = [0.036, 0.078, 0.025];
    const cTop = [0.068, 0.124, 0.038];
    const profile = [
      [9.25, 0.16], [8.55, 0.36], [7.65, 0.56], [6.65, 0.74], [5.55, 0.90],
      [4.45, 1.02], [3.35, 1.10], [2.35, 1.04], [1.55, 0.80], [1.05, 0.36],
    ];
    const segs = 12;
    const pos = [], col = [], idx = [];
    const pushV = (x, y, z, shade) => {
      pos.push(x, y, z);
      const s = Math.max(0, Math.min(1, shade));
      const a = s < 0.5 ? cDark : cMid;
      const b = s < 0.5 ? cMid : cTop;
      const k = s < 0.5 ? s * 2.0 : (s - 0.5) * 2.0;
      col.push(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k);
    };
    pushV(0.06, 9.75, -0.04, 0.96); // apex 0
    for (let r = 0; r < profile.length; r++) {
      const [py, pr] = profile[r];
      const hT = (py - 1.05) / 8.70;
      const bendX = Math.sin(hT * Math.PI * 0.85) * 0.12;
      const bendZ = Math.cos(hT * Math.PI * 1.15) * 0.07;
      for (let i = 0; i <= segs; i++) {
        const ii = i % segs;
        const a = (ii / segs) * Math.PI * 2;
        const flute = 1.0 + 0.15 * Math.sin(a * 6.0 + py * 0.65) + 0.08 * Math.cos(a * 3.0 - py * 1.15);
        const rad = pr * flute;
        const ridge = 0.5 + 0.5 * Math.sin(a * 6.0 + py * 0.65);
        const shade = Math.max(0.05, Math.min(1.0, hT * 0.58 + ridge * 0.34 + (r === profile.length - 1 ? -0.25 : 0.08)));
        pushV(bendX + Math.cos(a) * rad, py + (ridge - 0.5) * 0.12, bendZ + Math.sin(a) * rad, shade);
      }
    }
    const stride = segs + 1;
    const baseIdx = 1;
    for (let i = 0; i < segs; i++) idx.push(0, baseIdx + i + 1, baseIdx + i);
    for (let r = 0; r < profile.length - 1; r++) {
      const r0 = baseIdx + r * stride, r1 = r0 + stride;
      for (let i = 0; i < segs; i++) {
        const a = r0 + i, b = a + 1, c = r1 + i, d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
    }
    const colGeo = new THREE.BufferGeometry();
    colGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    colGeo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    colGeo.setIndex(idx);
    colGeo.computeVertexNormals();
    parts.push(colGeo);

    // 4 asymmetrical protruding sculpted foliage tufts along the column for organic Tuscan silhouette
    parts.push(buildSculptedLobeCanopy([
      [0.44, 3.0, 0.28, 0.68, 0.92, 0.62, 0],
      [-0.42, 4.3, -0.22, 0.62, 0.96, 0.58, 0],
      [0.24, 5.7, -0.36, 0.52, 0.88, 0.50, 0],
      [-0.22, 6.9, 0.26, 0.42, 0.74, 0.40, 0],
    ], {
      centerY: 4.8, yMin: 1.5, ySpan: 7.5, maxRad: 1.35,
      cDark, cMid, cTop, normBlend: 0.40, displaceAmp: 0.16, flatBottom: 0.84, seedVal: 6363,
    }));

    return mergeList(parts);
  };

  // 3-stone scattered pebble cluster (0.06–0.20m) with darkened root AO (sparse & lightweight)
  const buildPebbleClusterGeo = (seedVal) => {
    const pRand = seededRand(seedVal);
    const stones = [];
    for (let i = 0; i < 3; i++) {
      const g = new THREE.IcosahedronGeometry(1.0, 0);
      const sz = 0.06 + Math.pow(pRand(), 1.3) * 0.14;
      const ox = (pRand() - 0.5) * 0.58, oz = (pRand() - 0.5) * 0.58;
      const sx = sz * (0.85 + pRand() * 0.55), sy = sz * (0.48 + pRand() * 0.34), sZ = sz * (0.85 + pRand() * 0.55);
      const posAttr = g.attributes.position;
      const cols = new Float32Array(posAttr.count * 3);
      for (let v = 0; v < posAttr.count; v++) {
        const vx = posAttr.getX(v), vy = posAttr.getY(v), vz = posAttr.getZ(v);
        const jit = 0.84 + 0.30 * Math.sin(vx * 3.7 + i * 2.1 + vz * 2.9);
        const nvy = vy * sy * jit * (vy < 0 ? 0.65 : 1.0);
        posAttr.setXYZ(v, vx * sx * jit, nvy, vz * sZ * jit);
        const ao = Math.max(0.66, Math.min(1.04, 0.78 + vy * 0.28));
        cols[v * 3] = ao; cols[v * 3 + 1] = ao; cols[v * 3 + 2] = ao;
      }
      g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
      g.computeVertexNormals();
      g.rotateY(pRand() * Math.PI * 2).translate(ox, sy * 0.25, oz);
      stones.push(g);
    }
    return mergeList(stones);
  };

  if (isCoastalGP) {
    coastalStart = buildCoastalStartComplex(track, textures, density, isNight, shadowCasters);
    group.add(coastalStart.group);
    propObstacles.push(...coastalStart.extraObstacles);
    inBuildingZone = coastalStart.inStartBuildingZone;
  } else {
  // 1. Start/Finish Gantry (merged structure + instanced 10 bulbs + merged waving flags)
  const gantryGroup = new THREE.Group(), s0 = samples[0], gW = wallOffset * 2 + 2.8, gH = 7.6;
  const gantryMat = new THREE.MeshStandardMaterial({ color: 0x363f4a, roughness: 0.44, metalness: 0.54 });
  stripeMat = new THREE.MeshStandardMaterial({ color: 0xe63b1f, emissive: isNight ? 0x6e1a0d : 0x000000, roughness: 0.38 });
  const gParts = [
    new THREE.BoxGeometry(1.05, gH + 8.5, 1.4).translate(-gW * 0.5, (gH - 7.5) * 0.5, 0),
    new THREE.BoxGeometry(1.05, gH + 8.5, 1.4).translate(gW * 0.5, (gH - 7.5) * 0.5, 0),
    new THREE.BoxGeometry(gW + 1.4, 1.65, 1.5).translate(0, gH, 0),
  ];
  for (let i = 0; i < 5; i++) gParts.push(new THREE.BoxGeometry(0.85, 1.55, 0.4).translate((i - 2) * 1.35, gH - 0.9, 0.85));
  for (const sd of [-1, 1]) {
    gParts.push(new THREE.CylinderGeometry(0.055, 0.07, 3, 6).translate(sd * gW * 0.5, gH + 2.25, 0),
      new THREE.SphereGeometry(0.09, 6, 5).translate(sd * gW * 0.5, gH + 3.78, 0));
  }
  startBulbInst = new THREE.InstancedMesh(new THREE.CircleGeometry(0.24, 14), new THREE.MeshBasicMaterial({ color: 0xffffff }), 10);
  for (let i = 0; i < 5; i++) for (let row = 0; row < 2; row++) {
    dummy.position.set((i - 2) * 1.35, gH - (row === 0 ? 0.55 : 1.15), 1.07);
    dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
    startBulbInst.setMatrixAt(i * 2 + row, dummy.matrix); startBulbInst.setColorAt(i * 2 + row, color.setRGB(0.16, 0.03, 0.03));
  }
  startBulbInst.instanceMatrix.needsUpdate = true;
  if (startBulbInst.instanceColor) startBulbInst.instanceColor.needsUpdate = true;
  startBulbInst.computeBoundingSphere();

  flagAnchors = [-gW * 0.5, gW * 0.5];
  flagsMesh = new THREE.Mesh(
    mergeList(flagAnchors.map((px) => new THREE.PlaneGeometry(2.4, 1.4, 6, 3).translate(px + 1.22, gH + 2.95, 0))),
    new THREE.MeshStandardMaterial({ color: 0xd8dce0, map: textures.startFinishColor, side: THREE.DoubleSide, roughness: 0.78 })
  );
  flagVertsPer = flagsMesh.geometry.attributes.position.count / 2;
  const gantryStructMesh = new THREE.Mesh(mergeList(gParts), gantryMat);
  const gantryStripeMesh = new THREE.Mesh(new THREE.BoxGeometry(gW, 0.22, 1.56).translate(0, gH + 0.65, 0), stripeMat);
  gantryStructMesh.layers.enable(REFLECTION_LAYER);
  gantryStripeMesh.layers.enable(REFLECTION_LAYER);
  gantryGroup.add(gantryStructMesh, gantryStripeMesh, startBulbInst, flagsMesh);
  gantryGroup.position.copy(s0.pos);
  gantryGroup.quaternion.setFromRotationMatrix(mTmp.makeBasis(s0.right, s0.normal, s0.tangent.clone().negate()));
  group.add(gantryGroup);

  // 2. Pit Building & Grandstand (merged concrete, steel, shared roof + instanced crowd)
  const pitS = samples[Math.floor(sampleCount * 0.025)], gsLen = 96, tiers = 6;
  const trackQ = new THREE.Quaternion().setFromRotationMatrix(mTmp.makeBasis(pitS.right, new THREE.Vector3(0, 1, 0), pitS.tangent.clone().negate()));
  const pitPos = pitS.pos.clone().addScaledVector(pitS.right, wallOffset + 12); pitPos.y = pitS.pos.y - 0.1;
  const gsPos = pitS.pos.clone().addScaledVector(pitS.right, -(wallOffset + 14)); gsPos.y = pitS.pos.y - 0.2;
  // Share building window textures directly (no Texture.clone() leak) and scale box UVs by (7, 1)
  winMat = new THREE.MeshStandardMaterial({
    color: 0x2a3848,
    map: textures.buildingWindowMap || null,
    emissiveMap: textures.buildingWindowEmissive || null,
    emissive: isNight ? 0xe6cfa8 : 0x000000,
    emissiveIntensity: isNight ? 0.58 : 0,
    roughness: 0.22,
    metalness: 0.72,
  });

  const pitGroup = new THREE.Group();
  const pitBodyMat = new THREE.MeshStandardMaterial({ color: 0x646e7a, roughness: 0.70, metalness: 0.14 });
  const pitPlinthMat = new THREE.MeshStandardMaterial({ color: 0x7c838c, roughness: 0.86, metalness: 0.05 });
  const pitBayDarkMat = new THREE.MeshStandardMaterial({ color: 0x22272f, roughness: 0.82, metalness: 0.18 });
  const pitLedMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.90, 0.72) });
  const pitArchConc = [
    new THREE.BoxGeometry(14.0, 10.2, 110).translate(1.0, 5.1, 0),
    new THREE.BoxGeometry(18.2, 0.72, 112).translate(-1.2, 4.75, 0),
    new THREE.BoxGeometry(17.6, 0.75, 111.5).translate(-0.8, 10.2, 0),
  ];
  const pitArchSteel = [
    new THREE.BoxGeometry(0.10, 0.10, 111.0).translate(-10.1, 5.95, 0),
    new THREE.BoxGeometry(0.08, 0.08, 111.0).translate(-10.1, 5.45, 0),
  ];
  const pitArchDark = [];
  const pitArchLeds = [];
  const nBays = 6, bayStep = 16.5;
  for (let b = 0; b <= nBays; b++) {
    const bz = -49.5 + b * bayStep;
    pitArchConc.push(new THREE.BoxGeometry(2.6, 4.75, 1.35).translate(-7.2, 2.38, bz));
    pitArchSteel.push(new THREE.BoxGeometry(0.28, 4.3, 0.20).translate(-8.2, 7.25, bz));
    if (b < nBays) {
      const mz = bz + bayStep * 0.5;
      pitArchDark.push(new THREE.BoxGeometry(0.45, 3.85, bayStep - 1.5).translate(-6.2, 1.95, mz));
      pitArchSteel.push(new THREE.BoxGeometry(0.45, 0.55, bayStep - 1.3).translate(-8.05, 4.22, mz));
      pitArchLeds.push(new THREE.BoxGeometry(0.26, 0.12, bayStep - 3.0).translate(-8.8, 4.38, mz));
    }
  }
  for (let st = 0; st <= 22; st++) {
    const sz = -55.0 + st * 5.0;
    pitArchSteel.push(new THREE.CylinderGeometry(0.045, 0.045, 0.92, 6).translate(-10.1, 5.52, sz));
  }
  for (const hz of [-34, -10, 14, 38]) {
    pitArchConc.push(new THREE.BoxGeometry(3.2, 1.25, 4.4).translate(2.5, 11.4, hz));
  }
  const pitWinGeo = new THREE.BoxGeometry(0.4, 3.9, 102).translate(-8.02, 7.2, 0);
  const pitWinUv = pitWinGeo.attributes.uv;
  for (let i = 0; i < pitWinUv.count; i++) pitWinUv.setXY(i, pitWinUv.getX(i) * 7, pitWinUv.getY(i));
  pitWinUv.needsUpdate = true;
  pitGroup.add(
    new THREE.Mesh(mergeList(pitArchConc), pitBodyMat),
    new THREE.Mesh(mergeList(pitArchSteel), gsSteelMat),
    new THREE.Mesh(mergeList(pitArchDark), pitBayDarkMat),
    new THREE.Mesh(mergeList(pitArchLeds), pitLedMat),
    new THREE.Mesh(new THREE.BoxGeometry(16.8, 18, 110.8).translate(0.4, -9, 0), pitPlinthMat),
    new THREE.Mesh(pitWinGeo, winMat)
  );
  enableReflectionLayer(pitGroup);
  pitGroup.position.copy(pitPos); pitGroup.quaternion.copy(trackQ); group.add(pitGroup);

  const concParts = [
    new THREE.BoxGeometry(0.6, 12.4, gsLen).translate(-12.35, 5.9, 0),
    new THREE.BoxGeometry(14.8, 18.0, gsLen).translate(-6.2, -9.2, 0),
  ];
  for (let t = 0; t < tiers; t++) concParts.push(new THREE.BoxGeometry(2.4, 1.4, gsLen).translate(-t * 2.2, 0.7 + t * 1.25, 0));
  const sideSh = new THREE.Shape([[1.2, -0.4], [1.2, 1.7], [-11.8, 8.2], [-12.6, 12.15], [-13.45, 12.15], [-13.45, -0.4]].map(([x, y]) => new THREE.Vector2(x, y)));
  concParts.push(new THREE.ExtrudeGeometry(sideSh, { depth: 0.55, bevelEnabled: false }).translate(0, 0, gsLen * 0.5 - 0.05),
    new THREE.ExtrudeGeometry(sideSh, { depth: 0.55, bevelEnabled: false }).translate(0, 0, -gsLen * 0.5 - 0.5));
  const steelParts = [new THREE.BoxGeometry(0.28, 0.78, gsLen + 4.1).translate(2.54, tiers * 1.25 + 4.8, 0)];
  for (let i = 0; i < 6; i++) {
    const cz = -44 + (i / 5) * 88;
    steelParts.push(new THREE.BoxGeometry(0.65, 12.7, 0.65).translate(-12.75, 6, cz),
      new THREE.BoxGeometry(0.48, 12.5, 0.48).rotateZ(-0.118).translate(-13.5, 5.85, cz),
      new THREE.BoxGeometry(15.2, 0.46, 0.42).rotateZ(0.038).translate(-5.3, 11.78, cz),
      new THREE.BoxGeometry(5.1, 0.36, 0.36).rotateZ(0.67).translate(-10.5, 9.95, cz));
  }
  const gsGroup = new THREE.Group();
  const gsConcMesh = new THREE.Mesh(mergeList(concParts), new THREE.MeshStandardMaterial({ color: 0x676f78, roughness: 0.84, metalness: 0.08 }));
  const gsSteelMesh = new THREE.Mesh(mergeList(steelParts), gsSteelMat);
  const gsStripeMesh = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.16, gsLen + 4.1).translate(2.56, tiers * 1.25 + 5.02, 0), stripeMat);
  gsConcMesh.layers.enable(REFLECTION_LAYER);
  gsSteelMesh.layers.enable(REFLECTION_LAYER);
  gsStripeMesh.layers.enable(REFLECTION_LAYER);
  gsGroup.add(gsConcMesh, gsSteelMesh, gsStripeMesh);

  const crowdCount = Math.max(1, Math.floor(240 * density));
  const crowdInst = new THREE.InstancedMesh(new THREE.BoxGeometry(0.65, 1.05, 0.55), new THREE.MeshStandardMaterial({ roughness: 0.85 }), crowdCount);
  const crowdPal = [0xe63b1f, 0xf3f4f6, 0x2563eb, 0xf59e0b, 0x10b981, 0x374151, 0xdc2626];
  for (let i = 0; i < crowdCount; i++) {
    const t = Math.floor(rand() * tiers);
    dummy.position.set(-t * 2.2 + 0.3, 1.9 + t * 1.25, (rand() - 0.5) * (gsLen - 4));
    dummy.rotation.set(0, 0, 0); dummy.scale.setScalar(0.85 + rand() * 0.3); dummy.updateMatrix();
    crowdInst.setMatrixAt(i, dummy.matrix); crowdInst.setColorAt(i, color.setHex(crowdPal[Math.floor(rand() * 7)]));
  }
  crowdInst.instanceMatrix.needsUpdate = true; if (crowdInst.instanceColor) crowdInst.instanceColor.needsUpdate = true;
  crowdInst.computeBoundingSphere();
  gsGroup.add(crowdInst); gsGroup.position.copy(gsPos); gsGroup.quaternion.copy(trackQ); group.add(gsGroup);

  const oneV = new THREE.Vector3(1, 1, 1);
  const sharedRoofMesh = new THREE.Mesh(mergeList([
    new THREE.BoxGeometry(20, 1.2, 114).translate(-1.5, 10.6, 0).applyMatrix4(mTmp.compose(pitPos, trackQ, oneV)),
    new THREE.BoxGeometry(16, 0.7, gsLen + 4).translate(-5.5, tiers * 1.25 + 4.8, 0).applyMatrix4(mTmp.compose(gsPos, trackQ, oneV)),
  ]), new THREE.MeshStandardMaterial({ color: 0xbcc3cc, roughness: 0.58, metalness: 0.18 }));
  sharedRoofMesh.layers.enable(REFLECTION_LAYER);
  group.add(sharedRoofMesh);

  const pitRLen = Math.hypot(pitS.right.x, pitS.right.z) || 1;
  const pitRx = pitS.right.x / pitRLen, pitRz = pitS.right.z / pitRLen;
  const pitTLen = Math.hypot(pitS.tangent.x, pitS.tangent.z) || 1;
  const pitTx = pitS.tangent.x / pitTLen, pitTz = pitS.tangent.z / pitTLen;
  for (let lz = -52; lz <= 52; lz += 13) {
    propObstacles.push({ x: pitPos.x - pitRx * 1.5 + pitTx * lz, z: pitPos.z - pitRz * 1.5 + pitTz * lz, r: 11.0 });
  }
  for (let lz = -45; lz <= 45; lz += 15) {
    propObstacles.push({ x: gsPos.x - pitRx * 5.5 + pitTx * lz, z: gsPos.z - pitRz * 5.5 + pitTz * lz, r: 9.5 });
  }
  inBuildingZone = (x, z, pad) => {
    const pdx = x - pitPos.x, pdz = z - pitPos.z;
    const plx = pdx * pitRx + pdz * pitRz, plz = pdx * pitTx + pdz * pitTz;
    if (plx >= -11.5 - pad && plx <= 8.5 + pad && Math.abs(plz) <= 57 + pad) return true;
    const gdx = x - gsPos.x, gdz = z - gsPos.z;
    const glx = gdx * pitRx + gdz * pitRz, glz = gdx * pitTx + gdz * pitTz;
    return glx >= -13.7 - pad && glx <= 2.7 + pad && Math.abs(glz) <= 50 + pad;
  };
  }
  const isBlockedByProps = (x, z, rScale, pad, bldPad) => {
    if (inBuildingZone(x, z, bldPad)) return true;
    for (let j = 0; j < propObstacles.length; j++) {
      const o = propObstacles[j], lim = o.r * rScale + pad;
      const dx = x - o.x, dz = z - o.z;
      if (dx * dx + dz * dz < lim * lim) return true;
    }
    return false;
  };

  // 3. Instanced Sponsor Billboards (4 calls instead of ~30)
  const boardGeo = new THREE.BoxGeometry(8.6, 1.85, 0.22);
  const boardMats = textures.sponsorTextures.map((tex) => new THREE.MeshStandardMaterial({
    map: tex, roughness: 0.58, metalness: 0.08, emissiveMap: tex, emissive: new THREE.Color(isNight ? 0x555555 : 0x000000),
  }));
  const bBuckets = boardMats.map(() => []), postList = [], bStride = Math.max(12, Math.floor(sampleCount / 34));
  for (let i = 10; i < sampleCount - 10; i += bStride) {
    const s = samples[i];
    if (Math.abs(s.curvature) < 1 / 380 && i % (bStride * 2) !== 0) continue;
    const sd = s.curvature >= 0 ? 1 : -1, off = sd * (wallOffset + 2.35);
    const bx = s.pos.x + s.right.x * off, bz = s.pos.z + s.right.z * off;
    // Skip if either end of the 8.6m billboard encroaches on the curved guardrail
    const e1 = Math.abs(track.project({ x: bx + s.tangent.x * 4.3, y: 0, z: bz + s.tangent.z * 4.3 }, i).lateral);
    const e2 = Math.abs(track.project({ x: bx - s.tangent.x * 4.3, y: 0, z: bz - s.tangent.z * 4.3 }, i).lateral);
    if (e1 < wallOffset + 1.05 || e2 < wallOffset + 1.05) continue;
    const railY = s.pos.y + s.right.y * off;
    const gndY = terrainHeight(bx, bz);
    const boardY = Math.max(railY + 1.72, gndY + 1.15);
    dummy.position.set(bx, boardY, bz);
    dummy.scale.set(1, 1, 1); dummy.lookAt(s.pos.x, boardY, s.pos.z); dummy.updateMatrix();
    bBuckets[i % boardMats.length].push(dummy.matrix.clone());
    propObstacles.push(
      { x: bx, z: bz, r: 6.5 },
      { x: bx + s.tangent.x * 3.5, z: bz + s.tangent.z * 3.5, r: 6.5 },
      { x: bx - s.tangent.x * 3.5, z: bz - s.tangent.z * 3.5, r: 6.5 }
    );
    // Dual support legs reaching down into the slope
    const postH = Math.max(1.2, (boardY - 0.85) - Math.min(railY - 0.2, gndY - 0.5));
    for (const dx of [-3.1, 3.1]) {
      dummy.position.set(bx + s.tangent.x * dx, boardY - 0.85 - postH * 0.5, bz + s.tangent.z * dx);
      dummy.rotation.set(0, 0, 0); dummy.scale.set(1, postH / 1.5, 1); dummy.updateMatrix();
      postList.push(dummy.matrix.clone());
    }
  }
  bBuckets.forEach((m, bi) => { if (m.length) group.add(mkInstanced(boardGeo, boardMats[bi], m)); });

  // 4. Instanced Corner Chevrons + 150m/100m/50m Brake Boards + Posts
  const chevList = [], brakeLists = [[], [], []], chevT = 1 / 175;
  for (let i = 18; i < sampleCount - 18;) {
    if (Math.abs(samples[i].curvature) <= chevT) { i++; continue; }
    const sign = Math.sign(samples[i].curvature), st = i;
    let peak = Math.abs(samples[i].curvature);
    while (i < sampleCount - 12 && Math.sign(samples[i].curvature) === sign && Math.abs(samples[i].curvature) > chevT * 0.72) {
      peak = Math.max(peak, Math.abs(samples[i].curvature)); i++;
    }
    const en = i - 1;
    if (en - st >= 4) {
      const outer = sign > 0 ? 1 : -1, step = Math.max(4, Math.floor((en - st) / 5));
      for (let c = st; c <= en; c += step) {
        const s = samples[c], sP = samples[(c - 4 + sampleCount) % sampleCount], off = outer * (wallOffset + 1.05);
        const baseY = s.pos.y + s.right.y * off;
        const cx = s.pos.x + s.right.x * off, cz = s.pos.z + s.right.z * off;
        dummy.position.set(cx, baseY + 1.55, cz);
        dummy.scale.set(1, 1, 1); dummy.lookAt(sP.pos.x, dummy.position.y, sP.pos.z);
        if (sign > 0) dummy.rotateZ(Math.PI);
        dummy.updateMatrix(); chevList.push(dummy.matrix.clone());
        propObstacles.push({ x: cx, z: cz, r: 5.0 });
        dummy.rotation.set(0, 0, 0); dummy.position.set(cx, baseY + 0.5, cz); dummy.scale.set(1, 1.4, 1); dummy.updateMatrix(); postList.push(dummy.matrix.clone());
      }
      if (peak > 1 / 160) {
        [150, 100, 50].forEach((dm, bi) => {
          const bs = (st - Math.round(dm / ds) + sampleCount) % sampleCount;
          if (bs < 22 || bs > sampleCount - 12 || Math.abs(samples[bs].curvature) > chevT) return;
          const s = samples[bs], sP = samples[(bs - 5 + sampleCount) % sampleCount], off = outer * (wallOffset + 0.95);
          const baseY = s.pos.y + s.right.y * off;
          const bkx = s.pos.x + s.right.x * off, bkz = s.pos.z + s.right.z * off;
          dummy.position.set(bkx, baseY + 1.45, bkz);
          dummy.scale.set(1, 1, 1); dummy.lookAt(sP.pos.x, dummy.position.y, sP.pos.z); dummy.updateMatrix();
          brakeLists[bi].push(dummy.matrix.clone());
          propObstacles.push({ x: bkx, z: bkz, r: 4.5 });
          dummy.rotation.set(0, 0, 0); dummy.position.set(bkx, baseY + 0.4, bkz); dummy.scale.set(1, 1.4, 1); dummy.updateMatrix(); postList.push(dummy.matrix.clone());
        });
      }
    }
    i += 12;
  }
  const chevMat = new THREE.MeshStandardMaterial({ map: textures.chevronColor, roughness: 0.45, metalness: 0.1, emissiveMap: textures.chevronColor, emissive: new THREE.Color(isNight ? 0x6e4028 : 0x180c06) });
  if (chevList.length) group.add(mkInstanced(new THREE.BoxGeometry(2.6, 1.05, 0.14), chevMat, chevList));
  const brakeMats = (textures.brakeBoardTextures || []).map((tex) => new THREE.MeshStandardMaterial({ map: tex, roughness: 0.48, metalness: 0.08, emissiveMap: tex, emissive: new THREE.Color(isNight ? 0x3a3a3a : 0x000000) }));
  const brakeGeo = new THREE.BoxGeometry(1.15, 1.15, 0.12);
  brakeLists.forEach((m, bi) => { if (m.length && brakeMats[bi]) group.add(mkInstanced(brakeGeo, brakeMats[bi], m)); });
  if (postList.length) group.add(mkInstanced(new THREE.BoxGeometry(0.12, 1.5, 0.12), gsSteelMat, postList));

  // 5. Instanced Streetlamps (2x2 spatial quadrants for tight frustum culling)
  const qCx = bounds.center.x, qCz = bounds.center.z;
  const lampInt = def.theme === 'city' ? 24 : 48, lampList = [];
  for (let k = 0; k < sampleCount; k += lampInt) {
    const s = samples[k], sides = def.theme === 'city' ? [-1, 1] : [(k / lampInt) % 2 === 0 ? 1 : -1];
    for (const sd of sides) {
      const p = s.pos.clone().addScaledVector(s.right, sd * (wallOffset + 0.8));
      lampList.push({ p, s, sd });
      propObstacles.push({ x: p.x, z: p.z, r: 5.0 });
    }
  }
  const lampGeo = mergeList([new THREE.CylinderGeometry(0.11, 0.16, 8.3, 6).translate(0, 4.05, 0), new THREE.BoxGeometry(0.14, 0.14, 1.7).translate(0, 8.12, -0.72)]);
  const lampPoleMat = new THREE.MeshStandardMaterial({ color: 0x30363e, roughness: 0.52, metalness: 0.62 });
  const nightLamp = new THREE.Color(1.08, 0.94, 0.74), dayLamp = isCoastalGP ? new THREE.Color(1.05, 0.84, 0.56) : new THREE.Color(0x8c95a0);
  const lampBulbMat = new THREE.MeshBasicMaterial({ color: (isNight ? nightLamp : dayLamp).clone() });
  const lampBulbGeo = new THREE.BoxGeometry(1.3, 0.16, 0.42);
  const poleMats = [], bulbMats = [];
  lampList.forEach((lp) => {
    const yaw = Math.atan2(lp.s.right.x * lp.sd, lp.s.right.z * lp.sd);
    const railY = lp.s.pos.y + lp.s.right.y * lp.sd * (wallOffset + 0.8);
    const poleY = Math.min(railY, terrainHeight(lp.p.x, lp.p.z)) - 0.35;
    const poleScaleY = Math.max(1.0, (railY + 8.12 - poleY) / 8.12);
    dummy.position.set(lp.p.x, poleY, lp.p.z); dummy.rotation.set(0, yaw, 0); dummy.scale.set(1, poleScaleY, 1); dummy.updateMatrix();
    poleMats.push(dummy.matrix.clone());
    const hd = lp.p.clone().addScaledVector(lp.s.right, -lp.sd * 1.45);
    dummy.position.set(hd.x, railY + 8.0, hd.z); dummy.rotation.set(0, yaw, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
    bulbMats.push(dummy.matrix.clone());
  });
  addQuadrantInstanced(group, lampGeo, lampPoleMat, poleMats, null, qCx, qCz, { name: 'streetlamp_poles', reflection: true });
  addQuadrantInstanced(group, lampBulbGeo, lampBulbMat, bulbMats, null, qCx, qCz, { name: 'streetlamp_bulbs', reflection: true });

  // Soft warm radial ground light-pools under streetlamps (active in Night mode, 2x2 quadrants)
  const lampPoolMeshes = [];
  if (lampList.length) {
    const pCanvas = document.createElement('canvas');
    pCanvas.width = pCanvas.height = 128;
    const pCtx = pCanvas.getContext('2d');
    const isCity = def.theme === 'city';
    const pGrad = pCtx.createRadialGradient(64, 64, 2, 64, 64, 62);
    if (isCity) {
      pGrad.addColorStop(0.0, 'rgba(255, 232, 198, 0.42)');
      pGrad.addColorStop(0.34, 'rgba(255, 214, 162, 0.20)');
      pGrad.addColorStop(0.70, 'rgba(240, 188, 128, 0.05)');
      pGrad.addColorStop(1.0, 'rgba(230, 170, 108, 0.0)');
    } else {
      pGrad.addColorStop(0.0, 'rgba(255, 224, 168, 0.48)');
      pGrad.addColorStop(0.34, 'rgba(255, 204, 136, 0.24)');
      pGrad.addColorStop(0.68, 'rgba(255, 184, 102, 0.07)');
      pGrad.addColorStop(1.0, 'rgba(255, 170, 88, 0.0)');
    }
    pCtx.fillStyle = pGrad;
    pCtx.fillRect(0, 0, 128, 128);
    const poolTex = new THREE.CanvasTexture(pCanvas);
    poolTex.colorSpace = THREE.SRGBColorSpace;
    const poolMat = new THREE.MeshBasicMaterial({
      map: poolTex,
      transparent: true,
      opacity: isCity ? 0.46 : 0.60,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
    });
    const poolSize = isCity ? 13.0 : 15.8;
    const poolGeo = new THREE.PlaneGeometry(poolSize, poolSize).rotateX(-Math.PI / 2);
    const poolMats = [];
    lampList.forEach((lp) => {
      const poolPos = lp.p.clone().addScaledVector(lp.s.right, -lp.sd * 3.8);
      const py = lp.s.pos.y + lp.s.right.y * lp.sd * Math.max(0, wallOffset - 3.0) + 0.08;
      dummy.position.set(poolPos.x, py, poolPos.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      poolMats.push(dummy.matrix.clone());
    });
    addQuadrantInstanced(group, poolGeo, poolMat, poolMats, null, qCx, qCz, {
      name: 'streetlamp_light_pools',
      visible: !!isNight,
      renderOrder: 2,
      outMeshes: lampPoolMeshes,
    });
  }

  // 6. Theme-specific environments
  if (isCoastalGP) {
    coastalEnv = buildCoastalEnvironment(track, textures, density, isNight, isBlockedByProps, shadowCasters);
    group.add(coastalEnv.group);
  } else if (def.theme === 'coastal') {
    const water = new THREE.Mesh(new THREE.PlaneGeometry(5500, 5500).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x164a6b, roughness: 0.18, metalness: 0.65, transparent: true, opacity: 0.92 }));
    water.position.set(bounds.center.x, def.seaLevel ?? -3.2, bounds.center.z);
    water.layers.enable(REFLECTION_LAYER);
    group.add(water);
  }
  let buildingMat = null;
  if (def.theme === 'city') {
    const bCnt = Math.floor(240 * density);
    // Scale building box UVs by (1, 2) instead of mutating shared buildingWindowMap.repeat
    const bldGeo = new THREE.BoxGeometry(1, 1, 1);
    const bUv = bldGeo.attributes.uv;
    for (let i = 0; i < bUv.count; i++) bUv.setXY(i, bUv.getX(i), bUv.getY(i) * 2);
    bUv.needsUpdate = true;
    buildingMat = new THREE.MeshStandardMaterial({
      color: 0x181e28, map: textures.buildingWindowMap, emissiveMap: textures.buildingWindowEmissive,
      emissive: new THREE.Color(isNight ? 0xd8c3a2 : 0x1c222b), emissiveIntensity: isNight ? 0.42 : 0.05, roughness: 0.36, metalness: 0.62,
    });
    const bldMats = [], bldCols = [];
    for (let tr = 0; bldMats.length < bCnt && tr < bCnt * 14; tr++) {
      const s = samples[Math.floor(rand() * sampleCount)], sd = rand() > 0.5 ? 1 : -1, d = wallOffset + 18 + rand() * 240;
      const bx = s.pos.x + s.right.x * sd * d + (rand() - 0.5) * 40, bz = s.pos.z + s.right.z * sd * d + (rand() - 0.5) * 40;
      const bw = 18 + rand() * 34, bd = 18 + rand() * 34;
      if (Math.abs(track.project({ x: bx, y: 0, z: bz }, -1).lateral) < wallOffset + Math.max(bw, bd) * 0.68 + 6) continue;
      if (inBuildingZone(bx, bz, Math.max(bw, bd) * 0.55 + 4)) continue;
      const bh = 24 + Math.pow(rand(), 1.5) * 145, tint = 0.72 + rand() * 0.32;
      dummy.position.set(bx, bh * 0.5 - 0.5, bz); dummy.rotation.set(0, Math.floor(rand() * 4) * (Math.PI / 2), 0); dummy.scale.set(bw, bh, bd); dummy.updateMatrix();
      bldMats.push(dummy.matrix.clone());
      bldCols.push(color.setRGB(tint * 0.9, tint * 0.95, tint * 1.04).clone());
    }
    addQuadrantInstanced(group, bldGeo, buildingMat, bldMats, bldCols, qCx, qCz, { name: 'city_buildings', reflection: true });
  } else {
    const isAlp = def.theme === 'alpine';
    if (isAlp) {
      const tCnt = Math.floor(185 * density);
      // 3-segment slightly bowed spruce trunk (-0.4 -> 10.6m) + 4 visible lower branch stubs
      const alpTrunkParts = [];
      const segSpecs = [
        [0.34, 0.24, 4.0, 1.6, 0.0, 0.0, 0.0],
        [0.24, 0.14, 3.8, 5.4, 0.05, -0.02, 0.02],
        [0.14, 0.04, 3.2, 8.8, 0.09, -0.03, -0.015],
      ];
      for (const [rt, rb, h, cy, ox, rz, oz] of segSpecs) {
        const g = new THREE.CylinderGeometry(rb, rt, h, 7, 1);
        if (rz) g.rotateZ(rz);
        g.translate(ox, cy, oz);
        alpTrunkParts.push(g);
      }
      for (let li = 0; li < 4; li++) {
        const az = (li / 4) * Math.PI * 2 + 0.55;
        const limb = new THREE.CylinderGeometry(0.03, 0.068, 1.85, 5);
        limb.translate(0, 0.92, 0).rotateX(1.24).rotateY(az).translate(0, 1.75, 0);
        alpTrunkParts.push(limb);
      }
      const alpTrunkGeo = mergeList(alpTrunkParts);
      const alpTrunkMat = new THREE.MeshStandardMaterial({
        map: textures.barkColor,
        normalMap: textures.barkNormal,
        normalScale: new THREE.Vector2(1.2, 1.2),
        color: 0x8d7b69,
        roughness: 0.94,
        metalness: 0.0,
        envMapIntensity: 0.22,
      });

      // Solid 3D sculpted tiered Alpine Spruce canopy (zero flat cards, zero alpha-test overdraw)
      const spruceCanopyGeo = buildSculptedSpruceCanopyGeo();
      const spruceMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        side: THREE.FrontSide,
        roughness: 0.85,
        metalness: 0.0,
        vertexColors: true,
        envMapIntensity: 0.20,
      });
      applyFoliageShader(spruceMat, 'apex_spruce_solid3d_v1', {
        swayAmp: 0.14,
        swayHeight: 11.5,
        sssStrength: 0.20,
        sssTint: [0.56, 0.86, 0.30],
        dappleAmp: 0.13,
      });

      const spruceCoords = [], spruceMats = [], spruceCols = [];
      for (let tr = 0; spruceMats.length < tCnt && tr < tCnt * 30; tr++) {
        const s = samples[Math.floor(rand() * sampleCount)], sd = rand() > 0.5 ? 1 : -1;
        const d = wallOffset + 11.5 + Math.pow(rand(), 1.22) * 235;
        const tx = s.pos.x + s.right.x * sd * d + (rand() - 0.5) * 32, tz = s.pos.z + s.right.z * sd * d + (rand() - 0.5) * 32;
        // Organic grove clustering via noise2D so sunlit alpine meadows & mountain vistas stay open
        const grove = noise2D(tx * 0.015, tz * 0.015, 4049);
        if (grove < 0.40 && rand() > 0.16) continue;
        const th = terrainHeight(tx, tz);
        if (th > 95 || Math.abs(track.project({ x: tx, y: 0, z: tz }, -1).lateral) < wallOffset + 8.5) continue;
        if (isBlockedByProps(tx, tz, 1.0, 2.2, 5.5)) continue;
        let tooClose = false;
        for (let j = 0; j < spruceCoords.length; j++) {
          const dx = tx - spruceCoords[j][0], dz = tz - spruceCoords[j][1];
          if (dx * dx + dz * dz < 56.25) { tooClose = true; break; }
        }
        if (tooClose) continue;
        const sc = 0.84 + rand() * 0.86, yaw = rand() * Math.PI * 2, sh = 0.86 + rand() * 0.28;
        dummy.position.set(tx, th - 0.25, tz);
        dummy.rotation.set((rand() - 0.5) * 0.04, yaw, (rand() - 0.5) * 0.04);
        dummy.scale.set(sc * (0.92 + rand() * 0.16), sc * (0.92 + rand() * 0.24), sc * (0.92 + rand() * 0.16));
        dummy.updateMatrix();
        spruceMats.push(dummy.matrix.clone());
        spruceCols.push(color.setRGB(sh * (0.94 + rand() * 0.12), sh * (0.96 + rand() * 0.10), sh * (0.90 + rand() * 0.12)).clone());
        spruceCoords.push([tx, tz]);
      }
      addQuadrantInstanced(group, alpTrunkGeo, alpTrunkMat, spruceMats, null, qCx, qCz, {
        name: 'alpine_spruce_trunks', castShadow: !!shadowsEnabled, receiveShadow: true, reflection: true, shadowCasters,
      });
      addQuadrantInstanced(group, spruceCanopyGeo, spruceMat, spruceMats, spruceCols, qCx, qCz, {
        name: 'alpine_spruce_crowns', castShadow: !!shadowsEnabled, receiveShadow: true, reflection: true, shadowCasters,
      });

      // Secondary species: Solid 3D Mountain Birch / Alpine Larch accents at lower slopes & meadow edges
      const birchCnt = Math.floor(45 * density);
      const bTrunkParts = [new THREE.CylinderGeometry(0.10, 0.24, 5.0, 6).translate(0, 2.25, 0)];
      for (const [az, ly, len] of [[0.4, 2.7, 2.2], [2.5, 3.1, 2.0], [4.6, 3.4, 1.9]]) {
        const limb = new THREE.CylinderGeometry(0.045, 0.09, len, 5);
        limb.translate(0, len * 0.5, 0).rotateZ(0.48).rotateY(az).translate(0, ly, 0);
        bTrunkParts.push(limb);
      }
      const birchTrunkGeo = mergeList(bTrunkParts);
      const birchTrunkMat = new THREE.MeshStandardMaterial({
        map: textures.barkColor,
        normalMap: textures.barkNormal,
        normalScale: new THREE.Vector2(1.1, 1.1),
        color: 0xcbc2b4,
        roughness: 0.90,
        metalness: 0.0,
        envMapIntensity: 0.24,
      });
      const birchCanopyGeo = buildSculptedLobeCanopy([
        [0.0, 5.75, 0.0, 1.65, 1.40, 1.58, 1],
        [-1.30, 4.95, 0.65, 1.25, 1.08, 1.20, 1],
        [1.32, 5.05, 0.60, 1.22, 1.05, 1.18, 1],
        [0.15, 4.78, -1.28, 1.28, 1.06, 1.22, 1],
        [-0.85, 6.25, -0.58, 1.10, 1.00, 1.08, 1],
        [0.88, 6.18, 0.52, 1.08, 0.98, 1.04, 1],
        [-0.10, 6.95, 0.08, 0.96, 0.86, 0.92, 0],
      ], {
        centerY: 5.35, yMin: 3.4, ySpan: 4.4, maxRad: 2.85,
        cDark: [0.028, 0.050, 0.017], cMid: [0.072, 0.122, 0.035], cTop: [0.145, 0.205, 0.054],
        normBlend: 0.48, displaceAmp: 0.18, flatBottom: 0.80, seedVal: 3131,
      });
      const birchMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        side: THREE.FrontSide,
        roughness: 0.82,
        metalness: 0.0,
        vertexColors: true,
        envMapIntensity: 0.22,
      });
      applyFoliageShader(birchMat, 'apex_foliage_solid3d_alp_birch_v1', {
        swayAmp: 0.13,
        swayHeight: 7.5,
        sssStrength: 0.24,
        sssTint: [0.74, 0.90, 0.30],
        dappleAmp: 0.13,
      });
      const birchCoords = [], birchMats = [], birchCols = [];
      for (let tr = 0; birchMats.length < birchCnt && tr < birchCnt * 28; tr++) {
        const s = samples[Math.floor(rand() * sampleCount)], sd = rand() > 0.5 ? 1 : -1;
        const d = wallOffset + 11.0 + Math.pow(rand(), 1.25) * 145;
        const tx = s.pos.x + s.right.x * sd * d + (rand() - 0.5) * 22;
        const tz = s.pos.z + s.right.z * sd * d + (rand() - 0.5) * 22;
        const th = terrainHeight(tx, tz);
        if (th > 72 || Math.abs(track.project({ x: tx, y: 0, z: tz }, -1).lateral) < wallOffset + 8.5) continue;
        if (isBlockedByProps(tx, tz, 1.0, 2.4, 5.5)) continue;
        let tooClose = false;
        for (let j = 0; j < birchCoords.length; j++) {
          const dx = tx - birchCoords[j][0], dz = tz - birchCoords[j][1];
          if (dx * dx + dz * dz < 81.0) { tooClose = true; break; }
        }
        if (tooClose) continue;
        const sc = 0.78 + rand() * 0.58;
        dummy.position.set(tx, th - 0.28, tz);
        dummy.rotation.set((rand() - 0.5) * 0.05, rand() * Math.PI * 2, (rand() - 0.5) * 0.05);
        dummy.scale.set(sc * (0.88 + rand() * 0.22), sc * (0.90 + rand() * 0.26), sc * (0.88 + rand() * 0.22));
        dummy.updateMatrix();
        birchMats.push(dummy.matrix.clone());
        if (rand() > 0.66) birchCols.push(color.setRGB(1.22 + rand() * 0.16, 0.96 + rand() * 0.10, 0.56 + rand() * 0.10).clone());
        else birchCols.push(color.setRGB(0.88 + rand() * 0.18, 0.98 + rand() * 0.14, 0.78 + rand() * 0.14).clone());
        birchCoords.push([tx, tz]);
      }
      addQuadrantInstanced(group, birchTrunkGeo, birchTrunkMat, birchMats, null, qCx, qCz, {
        name: 'alpine_birch_trunks', castShadow: !!shadowsEnabled, receiveShadow: true, reflection: true, shadowCasters,
      });
      addQuadrantInstanced(group, birchCanopyGeo, birchMat, birchMats, birchCols, qCx, qCz, {
        name: 'alpine_birch_crowns', castShadow: !!shadowsEnabled, receiveShadow: true, reflection: true, shadowCasters,
      });

      // Alpine granite boulders nestled along outer slopes & tree lines (sparse, tasteful, 2x2 quadrants)
      const alpBoulderGeo = new THREE.IcosahedronGeometry(1.0, 2);
      const bPosAttr = alpBoulderGeo.attributes.position;
      for (let vi = 0; vi < bPosAttr.count; vi++) {
        const vx = bPosAttr.getX(vi), vy = bPosAttr.getY(vi), vz = bPosAttr.getZ(vi);
        const disp = 1.0 + Math.sin(vx * 3.4 + 2.1) * Math.cos(vy * 2.9 - 1.3) * 0.24 + Math.sin(vz * 4.5 + vx * 2.3) * 0.14;
        const flat = vy < -0.25 ? 0.62 : 1.0;
        bPosAttr.setXYZ(vi, vx * disp * 1.15, vy * disp * 0.72 * flat, vz * disp * 1.04);
      }
      alpBoulderGeo.computeVertexNormals();
      const alpBoulderMat = new THREE.MeshStandardMaterial({
        color: 0x7c828a,
        map: textures.gravelColor || null,
        normalMap: textures.gravelNormal || null,
        normalScale: new THREE.Vector2(1.45, 1.45),
        roughness: 0.90,
        metalness: 0.02,
        envMapIntensity: 0.24,
      });
      const targetAlpBoulders = Math.max(45, Math.floor(85 * density));
      const alpBoulderMats = [], alpBoulderCols = [];
      for (let tr = 0; alpBoulderMats.length < targetAlpBoulders && tr < targetAlpBoulders * 18; tr++) {
        const s = samples[Math.floor(rand() * sampleCount)], sd = rand() > 0.5 ? 1 : -1;
        const d = wallOffset + 3.8 + Math.pow(rand(), 1.3) * 42.0;
        const bx = s.pos.x + s.right.x * sd * d + (rand() - 0.5) * 8.0;
        const bz = s.pos.z + s.right.z * sd * d + (rand() - 0.5) * 8.0;
        if (Math.abs(track.project({ x: bx, y: 0, z: bz }, -1).lateral) < wallOffset + 2.8) continue;
        if (isBlockedByProps(bx, bz, 0.8, 2.0, 5.5)) continue;
        const by = terrainHeight(bx, bz);
        const sc = 0.58 + rand() * 1.90;
        dummy.position.set(bx, by - sc * 0.24, bz);
        dummy.rotation.set((rand() - 0.5) * 0.35, rand() * Math.PI * 2, (rand() - 0.5) * 0.35);
        dummy.scale.set(sc * (0.85 + rand() * 0.5), sc * (0.65 + rand() * 0.42), sc * (0.85 + rand() * 0.5));
        dummy.updateMatrix();
        alpBoulderMats.push(dummy.matrix.clone());
        const shade = 0.78 + rand() * 0.30;
        alpBoulderCols.push(color.setRGB(shade * 0.96, shade * 0.99, shade * 1.04).clone());
      }
      addQuadrantInstanced(group, alpBoulderGeo, alpBoulderMat, alpBoulderMats, alpBoulderCols, qCx, qCz, {
        name: 'alpine_boulders', receiveShadow: true,
      });

      group.add(buildMountainRangeMesh(bounds, def.theme, textures));
    } else {
      // Curated Mediterranean broadleaf / olive trees, low maquis shrubs, and Tuscan cypresses
      // 100% solid 3D sculpted volumetric foliage (zero flat PlaneGeometry cards, zero alpha-test overdraw)
      const tCnt = Math.floor(110 * density), sCnt = Math.floor(90 * density);
      const trunkParts = [new THREE.CylinderGeometry(0.18, 0.38, 3.9, 7).translate(0, 1.75, 0)];
      const limbSpecs = [[0.2, 2.65], [2.3, 3.05], [4.4, 3.45]];
      for (const [az, ly] of limbSpecs) {
        const limb = new THREE.CylinderGeometry(0.07, 0.16, 2.2, 5);
        limb.translate(0, 1.0, 0).rotateZ(0.55).rotateY(az).translate(0, ly, 0);
        trunkParts.push(limb);
      }
      const trunkGeo = mergeList(trunkParts);
      const trunkMat = new THREE.MeshStandardMaterial({
        map: textures.barkColor,
        normalMap: textures.barkNormal,
        normalScale: new THREE.Vector2(1.25, 1.25),
        color: 0xc8b5a0,
        roughness: 0.94,
        metalness: 0.0,
        envMapIntensity: 0.22,
      });

      const canopyGeo = buildSculptedLobeCanopy([
        [0.0, 5.45, 0.0, 2.10, 1.48, 2.02, 1],
        [-1.65, 4.45, 0.92, 1.56, 1.18, 1.48, 1],
        [1.68, 4.55, 0.78, 1.52, 1.14, 1.46, 1],
        [0.24, 4.38, -1.62, 1.56, 1.16, 1.50, 1],
        [-1.12, 5.85, -0.78, 1.38, 1.12, 1.34, 1],
        [1.15, 5.78, 0.84, 1.32, 1.08, 1.28, 1],
        [-0.35, 6.45, 0.35, 1.18, 0.92, 1.12, 0],
        [0.52, 4.82, 1.38, 1.22, 0.96, 1.16, 0],
      ], {
        centerY: 5.05, yMin: 3.1, ySpan: 4.3, maxRad: 3.45,
        cDark: [0.022, 0.044, 0.016], cMid: [0.058, 0.104, 0.032], cTop: [0.118, 0.176, 0.052],
        normBlend: 0.48, displaceAmp: 0.17, flatBottom: 0.76, seedVal: 4242,
      });
      const foliageMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        side: THREE.FrontSide,
        roughness: 0.83,
        metalness: 0.0,
        vertexColors: true,
        envMapIntensity: 0.22,
      });
      applyFoliageShader(foliageMat, 'apex_foliage_solid3d_coast_v1', {
        swayAmp: 0.11,
        swayHeight: 7.2,
        sssStrength: 0.22,
        sssTint: [0.66, 0.88, 0.32],
        dappleAmp: 0.13,
      });

      const treeCoords = [], treeMats = [], treeCols = [];
      for (let tr = 0; treeMats.length < tCnt && tr < tCnt * 32; tr++) {
        const s = samples[Math.floor(rand() * sampleCount)], sd = rand() > 0.5 ? 1 : -1;
        const d = wallOffset + 12 + Math.pow(rand(), 1.25) * 230;
        const tx = s.pos.x + s.right.x * sd * d + (rand() - 0.5) * 30, tz = s.pos.z + s.right.z * sd * d + (rand() - 0.5) * 30;
        // Natural Mediterranean hillside groves with open coastal sightlines to sea & cliffs
        const grove = noise2D(tx * 0.018, tz * 0.018, 3137);
        if (grove < 0.40 && rand() > 0.18) continue;
        const th = terrainHeight(tx, tz);
        if (th < 0.6 || Math.abs(track.project({ x: tx, y: 0, z: tz }, -1).lateral) < wallOffset + 9.0) continue;
        if (isBlockedByProps(tx, tz, 1.0, 2.5, 6.0)) continue;
        let tooClose = false;
        for (let j = 0; j < treeCoords.length; j++) {
          const dx = tx - treeCoords[j][0], dz = tz - treeCoords[j][1];
          if (dx * dx + dz * dz < 90.25) { tooClose = true; break; }
        }
        if (tooClose) continue;
        const sc = 0.82 + rand() * 0.78;
        const sx = sc * (0.86 + rand() * 0.36), sy = sc * (0.84 + rand() * 0.34);
        dummy.position.set(tx, th - 0.35, tz); dummy.rotation.set(0, rand() * Math.PI * 2, 0); dummy.scale.set(sx, sy, sx); dummy.updateMatrix();
        treeMats.push(dummy.matrix.clone());
        treeCols.push(color.setRGB(0.88 + rand() * 0.24, 0.92 + rand() * 0.18, 0.78 + rand() * 0.18).clone());
        treeCoords.push([tx, tz]);
      }
      addQuadrantInstanced(group, trunkGeo, trunkMat, treeMats, null, qCx, qCz, {
        name: 'coastal_tree_trunks', castShadow: !!shadowsEnabled, receiveShadow: true, reflection: true, shadowCasters,
      });
      addQuadrantInstanced(group, canopyGeo, foliageMat, treeMats, treeCols, qCx, qCz, {
        name: 'coastal_tree_crowns', castShadow: !!shadowsEnabled, receiveShadow: true, reflection: true, shadowCasters,
      });

      // Solid 3D sculpted low Mediterranean maquis shrubs clustered sparsely in groups of 1–3
      const shrubGeo = buildSculptedShrubGeo({
        dark: [0.024, 0.042, 0.015],
        mid: [0.062, 0.100, 0.034],
        top: [0.120, 0.164, 0.054],
      }, 5151);
      const shrubCoords = [], shrubMats = [], shrubCols = [];
      for (let tr = 0; shrubMats.length < sCnt && tr < sCnt * 22; tr++) {
        const s = samples[Math.floor(rand() * sampleCount)], sd = rand() > 0.5 ? 1 : -1;
        const d = wallOffset + 3.0 + Math.pow(rand(), 1.35) * 23;
        const cx = s.pos.x + s.right.x * sd * d + (rand() - 0.5) * 8, cz = s.pos.z + s.right.z * sd * d + (rand() - 0.5) * 8;
        const groupSize = 1 + Math.floor(rand() * 3);
        for (let gi = 0; gi < groupSize && shrubMats.length < sCnt; gi++) {
          const tx = cx + (gi === 0 ? 0 : (rand() - 0.5) * 4.4);
          const tz = cz + (gi === 0 ? 0 : (rand() - 0.5) * 4.4);
          const th = terrainHeight(tx, tz);
          if (th < 0.0 || Math.abs(track.project({ x: tx, y: 0, z: tz }, -1).lateral) < wallOffset + 2.2) continue;
          if (isBlockedByProps(tx, tz, 0.55, 1.5, 3.0)) continue;
          let tooClose = false;
          for (let j = 0; j < shrubCoords.length; j++) {
            const dx = tx - shrubCoords[j][0], dz = tz - shrubCoords[j][1];
            if (dx * dx + dz * dz < 5.76) { tooClose = true; break; }
          }
          if (tooClose) continue;
          const sc = 0.72 + rand() * 0.62;
          dummy.position.set(tx, th - 0.14, tz);
          dummy.rotation.set(0, rand() * Math.PI * 2, 0);
          dummy.scale.set(sc * (0.9 + rand() * 0.35), sc * (0.76 + rand() * 0.30), sc * (0.9 + rand() * 0.35));
          dummy.updateMatrix();
          shrubMats.push(dummy.matrix.clone());
          shrubCols.push(color.setRGB(0.86 + rand() * 0.24, 0.90 + rand() * 0.18, 0.76 + rand() * 0.18).clone());
          shrubCoords.push([tx, tz]);
        }
      }
      addQuadrantInstanced(group, shrubGeo, foliageMat, shrubMats, shrubCols, qCx, qCz, {
        name: 'roadside_low_shrubs', castShadow: !!shadowsEnabled, receiveShadow: true, shadowCasters,
      });

      // Solid 3D sculpted fluted Mediterranean Cypresses in iconic Tuscan clusters of 2–3 (zero PlaneGeometry!)
      const cypCnt = Math.floor(48 * density);
      const cypGeo = buildSculptedCypressGeo();
      const cypMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        side: THREE.FrontSide,
        roughness: 0.85,
        metalness: 0.0,
        vertexColors: true,
        envMapIntensity: 0.20,
      });
      applyFoliageShader(cypMat, 'apex_foliage_solid3d_cypress_v1', {
        swayAmp: 0.13,
        swayHeight: 9.6,
        sssStrength: 0.18,
        sssTint: [0.56, 0.84, 0.30],
        dappleAmp: 0.12,
      });
      const cypCoords = [], cypMats = [], cypCols = [];
      for (let tr = 0; cypMats.length < cypCnt && tr < cypCnt * 28; tr++) {
        const s = samples[Math.floor(rand() * sampleCount)], sd = rand() > 0.5 ? 1 : -1;
        const d = wallOffset + 14.0 + Math.pow(rand(), 1.25) * 165;
        const baseX = s.pos.x + s.right.x * sd * d + (rand() - 0.5) * 24;
        const baseZ = s.pos.z + s.right.z * sd * d + (rand() - 0.5) * 24;
        const clusterSz = 1 + Math.floor(rand() * 3);
        for (let ci = 0; ci < clusterSz && cypMats.length < cypCnt; ci++) {
          const cx = baseX + (ci === 0 ? 0 : (rand() - 0.5) * 9.0);
          const cz = baseZ + (ci === 0 ? 0 : (rand() - 0.5) * 9.0);
          const th = terrainHeight(cx, cz);
          if (th < 0.6 || Math.abs(track.project({ x: cx, y: 0, z: cz }, -1).lateral) < wallOffset + 10.5) continue;
          if (isBlockedByProps(cx, cz, 1.0, 2.5, 6.0)) continue;
          let tooClose = false;
          for (let j = 0; j < cypCoords.length; j++) {
            const dx = cx - cypCoords[j][0], dz = cz - cypCoords[j][1];
            if (dx * dx + dz * dz < 14.4) { tooClose = true; break; }
          }
          if (tooClose) continue;
          const sc = 0.88 + rand() * 0.68;
          dummy.position.set(cx, th - 0.25, cz);
          dummy.rotation.set((rand() - 0.5) * 0.05, rand() * Math.PI * 2, (rand() - 0.5) * 0.05);
          dummy.scale.set(sc * (0.88 + rand() * 0.22), sc * (0.94 + rand() * 0.30), sc * (0.88 + rand() * 0.22));
          dummy.updateMatrix();
          cypMats.push(dummy.matrix.clone());
          cypCols.push(color.setRGB(0.86 + rand() * 0.22, 0.92 + rand() * 0.16, 0.82 + rand() * 0.16).clone());
          cypCoords.push([cx, cz]);
        }
      }
      addQuadrantInstanced(group, cypGeo, cypMat, cypMats, cypCols, qCx, qCz, {
        name: 'mediterranean_cypresses', castShadow: !!shadowsEnabled, receiveShadow: true, reflection: true, shadowCasters,
      });

      group.add(buildMountainRangeMesh(bounds, def.theme, textures));
    }

    // === Curated roadside shrubs (Alpine) & sparse roadside pebbles (3D grass blades removed for high-FPS PBR turf) ===
    {
      const dROut = halfWidth + (track.runoff || 3.5);
      const dMinSea = (def.seaLevel ?? -3.2) + 0.55;
      const dUp = new THREE.Vector3(0, 1, 0);
      const dQAlign = new THREE.Quaternion(), dQYaw = new THREE.Quaternion();

      // 1. Solid 3D sculpted alpine low shrubs & heather clusters (zero flat cards, zero alpha-test, 2x2 quadrants)
      if (isAlp) {
        const alpShrubCnt = Math.floor(95 * density);
        const alpShrubGeo = buildSculptedShrubGeo({
          dark: [0.018, 0.036, 0.014],
          mid: [0.046, 0.084, 0.028],
          top: [0.092, 0.140, 0.046],
        }, 7171);
        const alpShrubMat = new THREE.MeshStandardMaterial({
          color: 0xffffff,
          side: THREE.FrontSide,
          roughness: 0.85,
          metalness: 0.0,
          vertexColors: true,
          envMapIntensity: 0.20,
        });
        applyFoliageShader(alpShrubMat, 'apex_foliage_solid3d_alp_shrub_v1', {
          swayAmp: 0.06,
          swayHeight: 1.4,
          sssStrength: 0.20,
          sssTint: [0.58, 0.84, 0.30],
          dappleAmp: 0.12,
        });
        const alpShrubCoords = [], alpShrubMats = [], alpShrubCols = [];
        for (let tr = 0; alpShrubMats.length < alpShrubCnt && tr < alpShrubCnt * 22; tr++) {
          const s = samples[Math.floor(rand() * sampleCount)], sd = rand() > 0.5 ? 1 : -1;
          const d = wallOffset + 2.8 + Math.pow(rand(), 1.35) * 24.0;
          const cx = s.pos.x + s.right.x * sd * d + (rand() - 0.5) * 8.0;
          const cz = s.pos.z + s.right.z * sd * d + (rand() - 0.5) * 8.0;
          const grp = 1 + Math.floor(rand() * 3);
          for (let gi = 0; gi < grp && alpShrubMats.length < alpShrubCnt; gi++) {
            const tx = cx + (gi === 0 ? 0 : (rand() - 0.5) * 4.2);
            const tz = cz + (gi === 0 ? 0 : (rand() - 0.5) * 4.2);
            if (Math.abs(track.project({ x: tx, y: 0, z: tz }, -1).lateral) < wallOffset + 2.2) continue;
            if (isBlockedByProps(tx, tz, 0.55, 1.5, 2.8)) continue;
            const th = terrainHeight(tx, tz);
            if (th > 92) continue;
            let tooClose = false;
            for (let j = 0; j < alpShrubCoords.length; j++) {
              const dx = tx - alpShrubCoords[j][0], dz = tz - alpShrubCoords[j][1];
              if (dx * dx + dz * dz < 5.76) { tooClose = true; break; }
            }
            if (tooClose) continue;
            const sc = 0.66 + rand() * 0.60;
            dummy.position.set(tx, th - 0.14, tz);
            dummy.rotation.set(0, rand() * Math.PI * 2, 0);
            dummy.scale.set(sc * (0.9 + rand() * 0.35), sc * (0.72 + rand() * 0.30), sc * (0.9 + rand() * 0.35));
            dummy.updateMatrix();
            alpShrubMats.push(dummy.matrix.clone());
            if (rand() < 0.22) {
              alpShrubCols.push(color.setRGB(1.12 + rand() * 0.18, 0.74 + rand() * 0.14, 0.84 + rand() * 0.14).clone());
            } else {
              alpShrubCols.push(color.setRGB(0.84 + rand() * 0.22, 0.92 + rand() * 0.18, 0.78 + rand() * 0.16).clone());
            }
            alpShrubCoords.push([tx, tz]);
          }
        }
        addQuadrantInstanced(group, alpShrubGeo, alpShrubMat, alpShrubMats, alpShrubCols, qCx, qCz, {
          name: 'roadside_low_shrubs', castShadow: !!shadowsEnabled, receiveShadow: true, shadowCasters,
        });
      }

      // 2. Sparse, tasteful roadside pebbles & loose rock chips along runoff edge & guardrail bases (2x2 quadrants)
      const pebCnt = Math.max(160, Math.floor(340 * density));
      const pebGeo = buildPebbleClusterGeo(7717);
      const pebMat = new THREE.MeshStandardMaterial({
        color: isAlp ? 0xaab0b8 : 0xd0c6b4,
        map: textures.gravelColor || null,
        normalMap: textures.gravelNormal || null,
        normalScale: new THREE.Vector2(1.35, 1.35),
        roughness: 0.90,
        metalness: 0.02,
        envMapIntensity: 0.22,
        vertexColors: true,
      });
      const pebMats = [], pebCols = [];
      for (let tr = 0; pebMats.length < pebCnt && tr < pebCnt * 10; tr++) {
        const si = Math.floor(rand() * sampleCount), s = samples[si];
        const sd = rand() > 0.5 ? 1 : -1;
        const zone = rand();
        let d;
        if (zone < 0.52) {
          d = dROut - 0.10 + rand() * 1.95;
        } else if (zone < 0.80) {
          d = wallOffset - 0.50 + rand() * 1.50;
        } else {
          d = wallOffset + 1.0 + Math.pow(rand(), 1.4) * 5.5;
        }
        const jS = (rand() - 0.5) * ds * 1.6;
        const px = s.pos.x + s.right.x * sd * d + s.tangent.x * jS;
        const pz = s.pos.z + s.right.z * sd * d + s.tangent.z * jS;
        const proj = track.project({ x: px, y: 0, z: pz }, si);
        const absLat = Math.abs(proj.lateral);
        if (absLat < dROut - 0.12) continue;
        if (absLat > wallOffset && inBuildingZone(px, pz, 2.2)) continue;
        const gnd = track.getGroundAt(px, pz, proj.index);
        if (gnd.height < dMinSea) continue;
        dQAlign.setFromUnitVectors(dUp, gnd.normal);
        dQYaw.setFromAxisAngle(dUp, rand() * Math.PI * 2);
        dummy.quaternion.multiplyQuaternions(dQAlign, dQYaw);
        dummy.position.set(px, gnd.height - 0.02, pz);
        const sc = 0.78 + rand() * 0.82;
        dummy.scale.set(sc * (0.9 + rand() * 0.3), sc * (0.75 + rand() * 0.35), sc * (0.9 + rand() * 0.3));
        dummy.updateMatrix();
        pebMats.push(dummy.matrix.clone());
        const shade = 0.82 + rand() * 0.28;
        pebCols.push(color.setRGB(shade, shade * (isAlp ? 1.0 : 0.98), shade * (isAlp ? 1.03 : 0.92)).clone());
      }
      addQuadrantInstanced(group, pebGeo, pebMat, pebMats, pebCols, qCx, qCz, {
        name: 'roadside_pebbles', castShadow: false, receiveShadow: true,
      });
    }
  }

  function setShadows(enabled) {
    const on = !!enabled;
    for (const m of shadowCasters) m.castShadow = on;
  }

  function setNightMode(night) {
    lampBulbMat.color.copy(night ? nightLamp : dayLamp);
    for (let i = 0; i < lampPoolMeshes.length; i++) lampPoolMeshes[i].visible = !!night;
    if (winMat) { winMat.emissive.setHex(night ? 0xcab08c : 0x000000); winMat.emissiveIntensity = night ? 0.32 : 0; }
    if (stripeMat) stripeMat.emissive.setHex(night ? 0x52140a : 0x000000);
    chevMat.emissive.setHex(night ? 0x6e4028 : 0x180c06);
    for (const m of boardMats) m.emissive.setHex(night ? 0x303030 : (isCoastalGP ? 0x181410 : 0x000000));
    for (const m of brakeMats) m.emissive.setHex(night ? 0x3a3a3a : 0x000000);
    if (buildingMat) { buildingMat.emissive.setHex(night ? 0xd8c3a2 : 0x1c222b); buildingMat.emissiveIntensity = night ? 0.42 : 0.05; }
    if (coastalStart) coastalStart.setNightMode(night);
    if (coastalEnv) coastalEnv.setNightMode(night);
  }

  let lastStartLit = -1;
  let lastStartGo = false;
  function setStartLights(litCount, isGo = false) {
    const lit = litCount | 0;
    const go = !!isGo;
    if (lit === lastStartLit && go === lastStartGo) return;
    lastStartLit = lit;
    lastStartGo = go;
    if (coastalStart) { coastalStart.setStartLights(lit, go); return; }
    for (let k = 0; k < 5; k++) {
      if (go) color.setRGB(0.12, 1.15, 0.35);
      else if (k < lit) color.setRGB(1.45, 0.14, 0.08);
      else color.setRGB(0.14, 0.03, 0.03);
      startBulbInst.setColorAt(k * 2, color); startBulbInst.setColorAt(k * 2 + 1, color);
    }
    if (startBulbInst.instanceColor) startBulbInst.instanceColor.needsUpdate = true;
  }

  function update(elapsed) {
    foliageUniforms.uWindTime.value = elapsed;
    if (coastalStart) coastalStart.update(elapsed);
    if (coastalEnv) coastalEnv.update(elapsed);
    if (flagsMesh) {
      const pos = flagsMesh.geometry.attributes.position;
      for (let k = 0; k < pos.count; k++) {
        const f = k < flagVertsPer ? 0 : 1, lx = pos.getX(k) - flagAnchors[f];
        pos.setZ(k, Math.sin(elapsed * 5.2 + lx * 2.1 + f * 1.3) * 0.16 * (lx / 2.4));
      }
      pos.needsUpdate = true;
    }
  }

  function syncEnvironment(env) {
    if (env) {
      if (env.sunDir) foliageUniforms.uSunDir.value.copy(env.sunDir).normalize();
      if (env.sunLight && env.sunLight.color) {
        const sScale = env.isNight ? 0.04 : (env.isRain ? 0.22 : Math.min(1.05, (env.sunLight.intensity || 1.6) * 0.48));
        foliageUniforms.uSunCol.value.copy(env.sunLight.color).multiplyScalar(sScale);
      }
    }
    if (coastalEnv && coastalEnv.syncEnvironment) coastalEnv.syncEnvironment(env);
  }

  // Freeze all static world matrices once while keeping dynamic animated objects & their parent chains updating
  const dynamicNodes = [];
  if (flagsMesh) dynamicNodes.push(flagsMesh);
  if (coastalStart?.flagsMesh) dynamicNodes.push(coastalStart.flagsMesh);
  if (coastalEnv?.dynamicNodes) dynamicNodes.push(...coastalEnv.dynamicNodes);
  freezeStaticMatrices(group, dynamicNodes);

  return { group, setNightMode, syncEnvironment, setStartLights, setShadows, update };
}

