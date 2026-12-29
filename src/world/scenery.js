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

function mkInstanced(geo, mat, mats) {
  const inst = new THREE.InstancedMesh(geo, mat, mats.length);
  for (let i = 0; i < mats.length; i++) inst.setMatrixAt(i, mats[i]);
  inst.instanceMatrix.needsUpdate = true;
  return inst;
}

function buildMountainRangeMesh(bounds, theme) {
  const isAlp = theme === 'alpine', seed = isAlp ? 7331 : 4159;
  const angSegs = 150, radSegs = 8, cols = radSegs + 1, vCnt = (angSegs + 1) * cols;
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
      const rM = ridgedFbm(wx * sc, wz * sc, seed + 41, 4), rS = ridgedFbm(wx * sc * 1.45 + 11.3, wz * sc * 1.45 - 7.9, seed + 83, 3);
      const fE = Math.exp(-Math.pow((u - 0.30) / 0.19, 2)), mE = Math.exp(-Math.pow((u - 0.62) / 0.24, 2));
      const edge = smoothstep(0, 0.14, u) * smoothstep(0, 0.16, 1 - u);
      const h = isAlp
        ? -22 + edge * Math.max(fE * (175 + 145 * rS) * (0.76 + 0.24 * macro), mE * (220 + 340 * rM * macro * sub))
        : -28 + edge * coastMask * Math.max(fE * (85 + 95 * rS) * (0.72 + 0.28 * macro), mE * (115 + 175 * rM * macro * sub));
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
  const cHi = new THREE.Color(isAlp ? 0xdde5ee : 0x948874), cClf = new THREE.Color(isAlp ? 0x4b555f : 0x827563);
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
  const mtnMat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.94, metalness: 0.0 });
  mtnMat.customProgramCacheKey = () => `apex_mtn_strata_${isAlp ? 'alp' : 'coast'}_v1`;
  mtnMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vMtnWp;\nvarying vec3 vMtnN;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvMtnWp = (modelMatrix * vec4(transformed, 1.0)).xyz;\nvMtnN = normalize(mat3(modelMatrix) * normal);');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vMtnWp;
varying vec3 vMtnN;
float mtnH(vec2 p){ p = fract(p * vec2(127.1, 311.7)); p += dot(p, p + 34.5); return fract(p.x * p.y); }
float mtnN(vec2 p){
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mtnH(i), mtnH(i + vec2(1.0, 0.0)), f.x), mix(mtnH(i + vec2(0.0, 1.0)), mtnH(i + vec2(1.0, 1.0)), f.x), f.y);
}`)
      .replace('#include <color_fragment>', `#include <color_fragment>
  float mN1 = mtnN(vMtnWp.xz * 0.0085);
  float mN2 = mtnN(vMtnWp.xz * 0.028 + vec2(5.1, 9.2));
  float strata = 0.5 + 0.5 * sin(vMtnWp.y * 0.16 + mN1 * 5.2 + mN2 * 1.8);
  float cliffMask = smoothstep(0.84, 0.56, vMtnN.y);
  // Exposed sunlit limestone/granite rock strata on steep faces + mottled olive-pine forest on gentler slopes
  vec3 rockCol = mix(vec3(0.46, 0.43, 0.38), vec3(0.66, 0.62, 0.55), strata * 0.72 + mN2 * 0.28);
  vec3 scrubCol = diffuseColor.rgb * (0.76 + 0.44 * (mN1 * 0.6 + mN2 * 0.4));
  diffuseColor.rgb = mix(scrubCol, rockCol, cliffMask * 0.68);`);
  };
  const mesh = new THREE.Mesh(geo, mtnMat);
  mesh.name = 'mountain_range';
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
  let coastalStart = null, coastalEnv = null, grassTimeRef = null;
  let winMat = null, stripeMat = null, startBulbInst = null, flagsMesh = null, flagAnchors = null, flagVertsPer = 0;
  let inBuildingZone = () => false;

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

  flagAnchors = [-gW * 0.5, gW * 0.5];
  flagsMesh = new THREE.Mesh(
    mergeList(flagAnchors.map((px) => new THREE.PlaneGeometry(2.4, 1.4, 6, 3).translate(px + 1.22, gH + 2.95, 0))),
    new THREE.MeshStandardMaterial({ color: 0xd8dce0, map: textures.startFinishColor, side: THREE.DoubleSide, roughness: 0.78 })
  );
  flagVertsPer = flagsMesh.geometry.attributes.position.count / 2;
  gantryGroup.add(new THREE.Mesh(mergeList(gParts), gantryMat),
    new THREE.Mesh(new THREE.BoxGeometry(gW, 0.22, 1.56).translate(0, gH + 0.65, 0), stripeMat), startBulbInst, flagsMesh);
  gantryGroup.position.copy(s0.pos);
  gantryGroup.quaternion.setFromRotationMatrix(mTmp.makeBasis(s0.right, s0.normal, s0.tangent.clone().negate()));
  group.add(gantryGroup);

  // 2. Pit Building & Grandstand (merged concrete, steel, shared roof + instanced crowd)
  const pitS = samples[Math.floor(sampleCount * 0.025)], gsLen = 96, tiers = 6;
  const trackQ = new THREE.Quaternion().setFromRotationMatrix(mTmp.makeBasis(pitS.right, new THREE.Vector3(0, 1, 0), pitS.tangent.clone().negate()));
  const pitPos = pitS.pos.clone().addScaledVector(pitS.right, wallOffset + 12); pitPos.y = pitS.pos.y - 0.1;
  const gsPos = pitS.pos.clone().addScaledVector(pitS.right, -(wallOffset + 14)); gsPos.y = pitS.pos.y - 0.2;
  const pitWinMap = textures.buildingWindowMap ? textures.buildingWindowMap.clone() : null;
  const pitWinEm = textures.buildingWindowEmissive ? textures.buildingWindowEmissive.clone() : null;
  if (pitWinMap) { pitWinMap.wrapS = pitWinMap.wrapT = THREE.RepeatWrapping; pitWinMap.repeat.set(7, 1); pitWinMap.needsUpdate = true; }
  if (pitWinEm) { pitWinEm.wrapS = pitWinEm.wrapT = THREE.RepeatWrapping; pitWinEm.repeat.set(7, 1); pitWinEm.needsUpdate = true; }
  winMat = new THREE.MeshStandardMaterial({
    color: 0x2a3848,
    map: pitWinMap,
    emissiveMap: pitWinEm,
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
  pitGroup.add(
    new THREE.Mesh(mergeList(pitArchConc), pitBodyMat),
    new THREE.Mesh(mergeList(pitArchSteel), gsSteelMat),
    new THREE.Mesh(mergeList(pitArchDark), pitBayDarkMat),
    new THREE.Mesh(mergeList(pitArchLeds), pitLedMat),
    new THREE.Mesh(new THREE.BoxGeometry(16.8, 18, 110.8).translate(0.4, -9, 0), pitPlinthMat),
    new THREE.Mesh(new THREE.BoxGeometry(0.4, 3.9, 102).translate(-8.02, 7.2, 0), winMat)
  );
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
  gsGroup.add(new THREE.Mesh(mergeList(concParts), new THREE.MeshStandardMaterial({ color: 0x676f78, roughness: 0.84, metalness: 0.08 })),
    new THREE.Mesh(mergeList(steelParts), gsSteelMat),
    new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.16, gsLen + 4.1).translate(2.56, tiers * 1.25 + 5.02, 0), stripeMat));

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
  gsGroup.add(crowdInst); gsGroup.position.copy(gsPos); gsGroup.quaternion.copy(trackQ); group.add(gsGroup);

  const oneV = new THREE.Vector3(1, 1, 1);
  group.add(new THREE.Mesh(mergeList([
    new THREE.BoxGeometry(20, 1.2, 114).translate(-1.5, 10.6, 0).applyMatrix4(mTmp.compose(pitPos, trackQ, oneV)),
    new THREE.BoxGeometry(16, 0.7, gsLen + 4).translate(-5.5, tiers * 1.25 + 4.8, 0).applyMatrix4(mTmp.compose(gsPos, trackQ, oneV)),
  ]), new THREE.MeshStandardMaterial({ color: 0xbcc3cc, roughness: 0.58, metalness: 0.18 })));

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

  // 5. Instanced Streetlamps (merged pole+arm + bulbs = 2 calls)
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
  const poles = new THREE.InstancedMesh(lampGeo, new THREE.MeshStandardMaterial({ color: 0x30363e, roughness: 0.52, metalness: 0.62 }), lampList.length);
  const nightLamp = new THREE.Color(1.08, 0.94, 0.74), dayLamp = isCoastalGP ? new THREE.Color(1.05, 0.84, 0.56) : new THREE.Color(0x8c95a0);
  const lampBulbMat = new THREE.MeshBasicMaterial({ color: (isNight ? nightLamp : dayLamp).clone() });
  const bulbs = new THREE.InstancedMesh(new THREE.BoxGeometry(1.3, 0.16, 0.42), lampBulbMat, lampList.length);
  lampList.forEach((lp, idx) => {
    const yaw = Math.atan2(lp.s.right.x * lp.sd, lp.s.right.z * lp.sd);
    const railY = lp.s.pos.y + lp.s.right.y * lp.sd * (wallOffset + 0.8);
    const poleY = Math.min(railY, terrainHeight(lp.p.x, lp.p.z)) - 0.35;
    const poleScaleY = Math.max(1.0, (railY + 8.12 - poleY) / 8.12);
    dummy.position.set(lp.p.x, poleY, lp.p.z); dummy.rotation.set(0, yaw, 0); dummy.scale.set(1, poleScaleY, 1); dummy.updateMatrix();
    poles.setMatrixAt(idx, dummy.matrix);
    const hd = lp.p.clone().addScaledVector(lp.s.right, -lp.sd * 1.45);
    dummy.position.set(hd.x, railY + 8.0, hd.z); dummy.rotation.set(0, yaw, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
    bulbs.setMatrixAt(idx, dummy.matrix);
  });
  poles.instanceMatrix.needsUpdate = bulbs.instanceMatrix.needsUpdate = true;
  group.add(poles, bulbs);

  // Soft warm radial ground light-pools under streetlamps (active in Night mode)
  let lampPools = null;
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
    lampPools = new THREE.InstancedMesh(new THREE.PlaneGeometry(poolSize, poolSize).rotateX(-Math.PI / 2), poolMat, lampList.length);
    lampList.forEach((lp, idx) => {
      const poolPos = lp.p.clone().addScaledVector(lp.s.right, -lp.sd * 3.8);
      const py = lp.s.pos.y + lp.s.right.y * lp.sd * Math.max(0, wallOffset - 3.0) + 0.08;
      dummy.position.set(poolPos.x, py, poolPos.z);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      lampPools.setMatrixAt(idx, dummy.matrix);
    });
    lampPools.instanceMatrix.needsUpdate = true;
    lampPools.visible = !!isNight;
    lampPools.renderOrder = 2;
    lampPools.name = 'streetlamp_light_pools';
    group.add(lampPools);
  }

  // 6. Theme-specific environments
  if (isCoastalGP) {
    coastalEnv = buildCoastalEnvironment(track, textures, density, isNight, isBlockedByProps, shadowCasters);
    group.add(coastalEnv.group);
  } else if (def.theme === 'coastal') {
    const water = new THREE.Mesh(new THREE.PlaneGeometry(5500, 5500).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x164a6b, roughness: 0.18, metalness: 0.65, transparent: true, opacity: 0.92 }));
    water.position.set(bounds.center.x, def.seaLevel ?? -3.2, bounds.center.z); group.add(water);
  }
  let buildingMat = null;
  if (def.theme === 'city') {
    const bCnt = Math.floor(240 * density);
    const setWrap = (t) => { t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(1, 2); t.needsUpdate = true; return t; };
    buildingMat = new THREE.MeshStandardMaterial({
      color: 0x181e28, map: setWrap(textures.buildingWindowMap), emissiveMap: setWrap(textures.buildingWindowEmissive),
      emissive: new THREE.Color(isNight ? 0xd8c3a2 : 0x1c222b), emissiveIntensity: isNight ? 0.42 : 0.05, roughness: 0.36, metalness: 0.62,
    });
    const bld = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), buildingMat, bCnt);
    let placed = 0;
    for (let tr = 0; placed < bCnt && tr < bCnt * 14; tr++) {
      const s = samples[Math.floor(rand() * sampleCount)], sd = rand() > 0.5 ? 1 : -1, d = wallOffset + 18 + rand() * 240;
      const bx = s.pos.x + s.right.x * sd * d + (rand() - 0.5) * 40, bz = s.pos.z + s.right.z * sd * d + (rand() - 0.5) * 40;
      const bw = 18 + rand() * 34, bd = 18 + rand() * 34;
      if (Math.abs(track.project({ x: bx, y: 0, z: bz }, -1).lateral) < wallOffset + Math.max(bw, bd) * 0.68 + 6) continue;
      if (inBuildingZone(bx, bz, Math.max(bw, bd) * 0.55 + 4)) continue;
      const bh = 24 + Math.pow(rand(), 1.5) * 145, tint = 0.72 + rand() * 0.32;
      dummy.position.set(bx, bh * 0.5 - 0.5, bz); dummy.rotation.set(0, Math.floor(rand() * 4) * (Math.PI / 2), 0); dummy.scale.set(bw, bh, bd); dummy.updateMatrix();
      bld.setMatrixAt(placed, dummy.matrix); bld.setColorAt(placed, color.setRGB(tint * 0.9, tint * 0.95, tint * 1.04)); placed++;
    }
    bld.count = placed; bld.instanceMatrix.needsUpdate = true; if (bld.instanceColor) bld.instanceColor.needsUpdate = true; group.add(bld);
  } else {
    const isAlp = def.theme === 'alpine';
    if (isAlp) {
      const tCnt = Math.floor(620 * density);
      const alpTrunkGeo = new THREE.CylinderGeometry(0.14, 0.36, 4.4, 7).translate(0, 2.0, 0);
      const alpTrunkMat = new THREE.MeshStandardMaterial({ map: textures.barkColor, color: 0x9e8872, roughness: 0.94, metalness: 0.0 });
      const trunks = new THREE.InstancedMesh(alpTrunkGeo, alpTrunkMat, tCnt);

      // Sculpted 4-tier drooping alpine spruce foliage with organic bough notches & baked vertex AO
      const tierSpecs = [
        { yBase: 2.0, h: 3.6, rBot: 2.85, rTop: 0.85, twist: 0.0, aoBot: 0.44, aoTop: 0.84 },
        { yBase: 4.3, h: 3.4, rBot: 2.35, rTop: 0.65, twist: 0.52, aoBot: 0.54, aoTop: 0.92 },
        { yBase: 6.5, h: 3.1, rBot: 1.78, rTop: 0.42, twist: 1.05, aoBot: 0.66, aoTop: 1.02 },
        { yBase: 8.5, h: 2.9, rBot: 1.18, rTop: 0.04, twist: 1.58, aoBot: 0.78, aoTop: 1.12 },
      ];
      const tierGeos = [];
      for (const ts of tierSpecs) {
        const segs = 14;
        const g = new THREE.CylinderGeometry(ts.rTop, ts.rBot, ts.h, segs, 2, false);
        g.translate(0, ts.yBase + ts.h * 0.5, 0);
        const pos = g.attributes.position;
        const cols = new Float32Array(pos.count * 3);
        for (let vi = 0; vi < pos.count; vi++) {
          let vx = pos.getX(vi), vy = pos.getY(vi), vz = pos.getZ(vi);
          const rr = Math.hypot(vx, vz);
          const t = Math.max(0, Math.min(1, (vy - ts.yBase) / ts.h));
          if (rr > 0.08) {
            const ang = Math.atan2(vz, vx) + ts.twist;
            const boughLobe = 0.76 + 0.24 * Math.cos(ang * 7.0) + 0.10 * Math.sin(ang * 3.0 + ts.yBase);
            const flare = 1.0 + (1.0 - t) * 0.14;
            const scaleR = boughLobe * flare;
            vx *= scaleR;
            vz *= scaleR;
            // Slight downward droop on outer lower bough tips
            vy -= (1.0 - t) * Math.max(0, boughLobe - 0.72) * 0.65;
            pos.setXYZ(vi, vx, vy, vz);
          }
          const ao = ts.aoBot + (ts.aoTop - ts.aoBot) * Math.pow(t, 0.85);
          // Alpine spruce deep pine green with subtle sunlit tip warmth
          cols[vi * 3] = ao * (0.18 + 0.08 * t);
          cols[vi * 3 + 1] = ao * (0.29 + 0.10 * t);
          cols[vi * 3 + 2] = ao * (0.14 + 0.04 * t);
        }
        g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
        g.computeVertexNormals();
        tierGeos.push(g);
      }
      const spruceCanopyGeo = mergeList(tierGeos);
      const spruceMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        vertexColors: true,
        roughness: 0.88,
        metalness: 0.0,
        envMapIntensity: 0.30,
      });
      const crowns = new THREE.InstancedMesh(spruceCanopyGeo, spruceMat, tCnt);
      let placed = 0;
      for (let tr = 0; placed < tCnt && tr < tCnt * 16; tr++) {
        const s = samples[Math.floor(rand() * sampleCount)], sd = rand() > 0.5 ? 1 : -1, d = wallOffset + 10 + Math.pow(rand(), 1.3) * 260;
        const tx = s.pos.x + s.right.x * sd * d + (rand() - 0.5) * 30, tz = s.pos.z + s.right.z * sd * d + (rand() - 0.5) * 30;
        const th = terrainHeight(tx, tz);
        if (th > 95 || Math.abs(track.project({ x: tx, y: 0, z: tz }, -1).lateral) < wallOffset + 8.0) continue;
        if (isBlockedByProps(tx, tz, 1.0, 2.2, 5.5)) continue;
        const sc = 0.78 + rand() * 0.92, yaw = rand() * Math.PI * 2, sh = 0.82 + rand() * 0.34;
        dummy.position.set(tx, th - 0.25, tz); dummy.rotation.set(0, yaw, 0); dummy.scale.set(sc, sc * (0.94 + rand() * 0.22), sc); dummy.updateMatrix();
        trunks.setMatrixAt(placed, dummy.matrix);
        crowns.setMatrixAt(placed, dummy.matrix);
        crowns.setColorAt(placed, color.setRGB(sh * (0.94 + rand() * 0.12), sh * (0.96 + rand() * 0.10), sh * (0.92 + rand() * 0.12)));
        placed++;
      }
      trunks.count = crowns.count = placed; trunks.instanceMatrix.needsUpdate = crowns.instanceMatrix.needsUpdate = true;
      if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
      trunks.receiveShadow = crowns.receiveShadow = true;
      group.add(trunks, crowns, buildMountainRangeMesh(bounds, def.theme));
    } else {
      const tCnt = Math.floor(340 * density), sCnt = Math.floor(190 * density);
      const trunkParts = [new THREE.CylinderGeometry(0.18, 0.38, 3.9, 7).translate(0, 1.75, 0)];
      const limbSpecs = [[0.2, 2.65], [2.3, 3.05], [4.4, 3.45]];
      for (const [az, ly] of limbSpecs) {
        const limb = new THREE.CylinderGeometry(0.07, 0.16, 2.2, 5);
        limb.translate(0, 1.0, 0).rotateZ(0.55).rotateY(az).translate(0, ly, 0);
        trunkParts.push(limb);
      }
      const trunkGeo = mergeList(trunkParts);
      const trunkMat = new THREE.MeshStandardMaterial({ map: textures.barkColor, color: 0xc8b5a0, roughness: 0.94, metalness: 0.0 });
      const trunks = new THREE.InstancedMesh(trunkGeo, trunkMat, tCnt);

      const bakeCanopyAO = (geo, cy, yMin, ySpan, baseAO, aoRange) => {
        const p = geo.attributes.position, n = geo.attributes.normal, cols = new Float32Array(p.count * 3);
        const vn = new THREE.Vector3();
        for (let i = 0; i < p.count; i++) {
          const px = p.getX(i), py = p.getY(i), pz = p.getZ(i);
          vn.set(px * 0.72, (py - cy) * 0.72 + 1.35, pz * 0.72).normalize();
          n.setXYZ(i, vn.x, vn.y, vn.z);
          const t = Math.max(0, Math.min(1, (py - yMin) / ySpan));
          const ao = baseAO + aoRange * t;
          cols[i * 3] = ao * (0.98 + 0.06 * t);
          cols[i * 3 + 1] = ao;
          cols[i * 3 + 2] = ao * (0.96 - 0.06 * t);
        }
        geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
        return geo;
      };

      const clusters = [[0, 5.4, 0, 3.8], [-1.55, 4.4, 0.85, 3.1], [1.6, 4.5, 0.7, 3.0], [0.25, 4.3, -1.55, 3.1], [-1.0, 5.8, -0.7, 2.7], [1.05, 5.7, 0.8, 2.6]];
      const cParts = [];
      for (const [cx, cy, cz, sz] of clusters) {
        const ang = rand() * Math.PI * 2;
        cParts.push(
          new THREE.PlaneGeometry(sz, sz).rotateY(ang).translate(cx, cy, cz),
          new THREE.PlaneGeometry(sz, sz).rotateY(ang + Math.PI * 0.5).translate(cx, cy, cz),
          new THREE.PlaneGeometry(sz, sz).rotateX(0.62).rotateY(rand() * Math.PI * 2).translate(cx, cy, cz)
        );
      }
      const canopyGeo = bakeCanopyAO(mergeList(cParts), 4.8, 2.6, 4.6, 0.66, 0.42);
      const foliageMat = new THREE.MeshStandardMaterial({
        map: textures.foliageColor, alphaTest: 0.42, side: THREE.DoubleSide,
        roughness: 0.86, metalness: 0.0, vertexColors: true, envMapIntensity: 0.35,
      });
      const foliageDepthMat = new THREE.MeshDepthMaterial({
        depthPacking: THREE.RGBADepthPacking, map: textures.foliageColor, alphaTest: 0.45,
      });
      const crowns = new THREE.InstancedMesh(canopyGeo, foliageMat, tCnt);
      crowns.customDepthMaterial = foliageDepthMat;

      let placed = 0;
      for (let tr = 0; placed < tCnt && tr < tCnt * 18; tr++) {
        const s = samples[Math.floor(rand() * sampleCount)], sd = rand() > 0.5 ? 1 : -1, d = wallOffset + 10 + Math.pow(rand(), 1.3) * 260;
        const tx = s.pos.x + s.right.x * sd * d + (rand() - 0.5) * 30, tz = s.pos.z + s.right.z * sd * d + (rand() - 0.5) * 30;
        const th = terrainHeight(tx, tz);
        if (th < -0.2 || Math.abs(track.project({ x: tx, y: 0, z: tz }, -1).lateral) < wallOffset + 8.0) continue;
        if (isBlockedByProps(tx, tz, 1.0, 2.2, 5.5)) continue;
        const sc = 0.78 + rand() * 0.85;
        const sx = sc * (0.85 + rand() * 0.40), sy = sc * (0.82 + rand() * 0.36);
        dummy.position.set(tx, th - 0.35, tz); dummy.rotation.set(0, rand() * Math.PI * 2, 0); dummy.scale.set(sx, sy, sx); dummy.updateMatrix();
        trunks.setMatrixAt(placed, dummy.matrix);
        crowns.setMatrixAt(placed, dummy.matrix);
        crowns.setColorAt(placed, color.setRGB(0.84 + rand() * 0.24, 0.92 + rand() * 0.14, 0.76 + rand() * 0.16));
        placed++;
      }
      trunks.count = crowns.count = placed;
      trunks.instanceMatrix.needsUpdate = crowns.instanceMatrix.needsUpdate = true;
      if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
      trunks.castShadow = crowns.castShadow = !!shadowsEnabled;
      trunks.receiveShadow = crowns.receiveShadow = true;
      trunks.computeBoundingSphere(); crowns.computeBoundingSphere();

      const shrubParts = [
        new THREE.PlaneGeometry(1.85, 1.25).translate(0, 0.55, 0),
        new THREE.PlaneGeometry(1.85, 1.25).rotateY(Math.PI / 3).translate(0, 0.55, 0),
        new THREE.PlaneGeometry(1.85, 1.25).rotateY(-Math.PI / 3).translate(0, 0.55, 0),
      ];
      const shrubGeo = bakeCanopyAO(mergeList(shrubParts), 0.5, 0.0, 1.25, 0.68, 0.34);
      const shrubs = new THREE.InstancedMesh(shrubGeo, foliageMat, sCnt);
      shrubs.customDepthMaterial = foliageDepthMat;
      let sPlaced = 0;
      for (let tr = 0; sPlaced < sCnt && tr < sCnt * 20; tr++) {
        const s = samples[Math.floor(rand() * sampleCount)], sd = rand() > 0.5 ? 1 : -1, d = wallOffset + 3.0 + Math.pow(rand(), 1.4) * 26;
        const tx = s.pos.x + s.right.x * sd * d + (rand() - 0.5) * 10, tz = s.pos.z + s.right.z * sd * d + (rand() - 0.5) * 10;
        const th = terrainHeight(tx, tz);
        if (th < -0.3 || Math.abs(track.project({ x: tx, y: 0, z: tz }, -1).lateral) < wallOffset + 2.8) continue;
        if (isBlockedByProps(tx, tz, 0.55, 1.5, 2.5)) continue;
        const sc = 0.75 + rand() * 0.70;
        dummy.position.set(tx, th - 0.15, tz); dummy.rotation.set(0, rand() * Math.PI * 2, 0); dummy.scale.set(sc * (0.9 + rand() * 0.3), sc * (0.85 + rand() * 0.25), sc * (0.9 + rand() * 0.3)); dummy.updateMatrix();
        shrubs.setMatrixAt(sPlaced, dummy.matrix);
        shrubs.setColorAt(sPlaced, color.setRGB(0.84 + rand() * 0.20, 0.90 + rand() * 0.14, 0.74 + rand() * 0.16));
        sPlaced++;
      }
      shrubs.count = sPlaced; shrubs.instanceMatrix.needsUpdate = true;
      if (shrubs.instanceColor) shrubs.instanceColor.needsUpdate = true;
      shrubs.castShadow = !!shadowsEnabled; shrubs.receiveShadow = true;
      shrubs.computeBoundingSphere();

      // Organic alpha-cutout multi-tiered Mediterranean Cypress foliage trees (ZERO low-poly geometric cones!)
      const cypCnt = Math.floor(130 * density);
      const cypCards = [];
      const tiers = [
        [2.2, 2.35, 2.45], [3.6, 2.25, 2.50], [5.1, 1.95, 2.35],
        [6.5, 1.55, 2.10], [7.8, 1.15, 1.80], [8.9, 0.78, 1.45],
      ];
      for (let ti = 0; ti < tiers.length; ti++) {
        const [ty, tw, th] = tiers[ti];
        const a0 = ti * 0.58;
        cypCards.push(
          new THREE.PlaneGeometry(tw, th).rotateY(a0).translate(0, ty, 0),
          new THREE.PlaneGeometry(tw, th).rotateY(a0 + Math.PI / 3).translate(0, ty, 0),
          new THREE.PlaneGeometry(tw, th).rotateY(a0 - Math.PI / 3).translate(0, ty, 0)
        );
      }
      const cypGeo = bakeCanopyAO(mergeList(cypCards), 5.2, 1.0, 8.8, 0.68, 0.36);
      const cypresses = new THREE.InstancedMesh(cypGeo, foliageMat, cypCnt);
      cypresses.customDepthMaterial = foliageDepthMat;
      let cPlaced = 0;
      for (let tr = 0; cPlaced < cypCnt && tr < cypCnt * 22; tr++) {
        const s = samples[Math.floor(rand() * sampleCount)], sd = rand() > 0.5 ? 1 : -1;
        const d = wallOffset + 12.0 + Math.pow(rand(), 1.25) * 180;
        const cx = s.pos.x + s.right.x * sd * d + (rand() - 0.5) * 26;
        const cz = s.pos.z + s.right.z * sd * d + (rand() - 0.5) * 26;
        const th = terrainHeight(cx, cz);
        if (th < 0.2 || Math.abs(track.project({ x: cx, y: 0, z: cz }, -1).lateral) < wallOffset + 10.0) continue;
        if (isBlockedByProps(cx, cz, 1.0, 2.5, 6.0)) continue;
        const sc = 0.85 + rand() * 0.72;
        dummy.position.set(cx, th - 0.25, cz);
        dummy.rotation.set((rand() - 0.5) * 0.05, rand() * Math.PI * 2, (rand() - 0.5) * 0.05);
        dummy.scale.set(sc * (0.88 + rand() * 0.24), sc * (0.92 + rand() * 0.32), sc * (0.88 + rand() * 0.24));
        dummy.updateMatrix();
        cypresses.setMatrixAt(cPlaced, dummy.matrix);
        cypresses.setColorAt(cPlaced, color.setRGB(0.76 + rand() * 0.22, 0.88 + rand() * 0.16, 0.72 + rand() * 0.16));
        cPlaced++;
      }
      cypresses.count = cPlaced;
      cypresses.instanceMatrix.needsUpdate = true;
      if (cypresses.instanceColor) cypresses.instanceColor.needsUpdate = true;
      cypresses.castShadow = !!shadowsEnabled;
      cypresses.receiveShadow = true;
      cypresses.name = 'mediterranean_cypresses';
      cypresses.computeBoundingSphere();

      shadowCasters.push(trunks, crowns, shrubs, cypresses);
      group.add(trunks, crowns, shrubs, cypresses, buildMountainRangeMesh(bounds, def.theme));
    }

    // Forza Horizon-style TRUE 3D curved-blade meadow carpet (linear RGB, slender arched blades, dense continuous turf)
    {
      const tuftRatio = density >= 0.85 ? 1.0 : density >= 0.50 ? 0.65 : 0.38;
      const tuftTarget = Math.max(500, Math.floor(16000 * tuftRatio));

      // Build a 1.75m organic patch of 40 slender curved 2-segment tapered 3D grass blades
      const bladesPerPatch = 40;
      const bPos = [], bNorm = [], bCol = [], bIdx = [];
      const upVec = new THREE.Vector3();
      for (let b = 0; b < bladesPerPatch; b++) {
        const frac = (b + 0.5) / bladesPerPatch;
        const rad = 0.88 * Math.sqrt(frac) * (0.76 + rand() * 0.46);
        const ang = b * 2.399963 + (rand() - 0.5) * 0.40;
        const bx = Math.cos(ang) * rad, bz = Math.sin(ang) * rad;
        const yaw = rand() * Math.PI * 2;
        const sx = Math.cos(yaw), sz = Math.sin(yaw);
        const fx = -sz, fz = sx;
        const h = 0.10 + Math.pow(rand(), 1.18) * 0.14;
        const w0 = 0.011 + rand() * 0.007;
        const bend = (0.34 + rand() * 0.36) * h;
        const isDry = rand() < 0.22;
        const base = bPos.length / 3;
        const mx = bx + fx * bend * 0.36, my = h * 0.54, mz = bz + fz * bend * 0.36;
        const tx = bx + fx * bend, ty = h, tz = bz + fz * bend;
        bPos.push(
          bx - sx * w0, -0.025, bz - sz * w0,
          bx + sx * w0, -0.025, bz + sz * w0,
          mx - sx * w0 * 0.52, my, mz - sz * w0 * 0.52,
          mx + sx * w0 * 0.52, my, mz + sz * w0 * 0.52,
          tx, ty, tz
        );
        upVec.set(fx * 0.22, 0.96, fz * 0.22).normalize();
        for (let k = 0; k < 5; k++) bNorm.push(upVec.x, upVec.y, upVec.z);
        // True LINEAR RGB matching the rich olive terrain shader (root AO -> lush mid -> sunlit tip)
        const rC = isDry ? [0.065, 0.068, 0.024] : [0.045, 0.068, 0.020];
        const mC = isDry ? [0.165, 0.155, 0.052] : [0.095, 0.145, 0.036];
        const tC = isDry ? [0.295, 0.255, 0.095] : [0.185, 0.255, 0.062];
        bCol.push(...rC, ...rC, ...mC, ...mC, ...tC);
        bIdx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2, base + 2, base + 3, base + 4);
      }
      const tuftGeo = new THREE.BufferGeometry();
      tuftGeo.setAttribute('position', new THREE.Float32BufferAttribute(bPos, 3));
      tuftGeo.setAttribute('normal', new THREE.Float32BufferAttribute(bNorm, 3));
      tuftGeo.setAttribute('color', new THREE.Float32BufferAttribute(bCol, 3));
      tuftGeo.setIndex(bIdx);

      const grassTimeUniform = { value: 0.0 };
      grassTimeRef = grassTimeUniform;
      const tuftMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        roughness: 0.82,
        metalness: 0.0,
        envMapIntensity: 0.22,
        vertexColors: true,
      });
      tuftMat.customProgramCacheKey = () => 'apex_forza_3d_blades_v5';
      tuftMat.onBeforeCompile = (shader) => {
        shader.uniforms.uGrassTime = grassTimeUniform;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nuniform float uGrassTime;\nvarying float vBladeTip;\nvarying vec2 vBladeXz;')
          .replace(
            '#include <begin_vertex>',
            `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec3 tuftOrigin = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
#else
  vec3 tuftOrigin = ( modelMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
#endif
  float tuftDist = length( cameraPosition - tuftOrigin );
  float tuftFade = 1.0 - smoothstep( 46.0, 82.0, tuftDist );
  vBladeTip = clamp( transformed.y / 0.22, 0.0, 1.0 );
  vBladeXz = tuftOrigin.xz;
  float windWave = sin( uGrassTime * 2.10 + tuftOrigin.x * 0.14 + tuftOrigin.z * 0.11 ) * 0.068
                 + sin( uGrassTime * 3.70 + tuftOrigin.x * 0.33 - tuftOrigin.z * 0.25 ) * 0.024;
  transformed.x += windWave * vBladeTip * vBladeTip;
  transformed.z += windWave * 0.65 * vBladeTip * vBladeTip;
  transformed.y *= tuftFade;`
          );
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying float vBladeTip;\nvarying vec2 vBladeXz;')
          .replace(
            '#include <color_fragment>',
            `#include <color_fragment>
float mDrift = 0.5 + 0.5 * sin( vBladeXz.x * 0.045 + sin( vBladeXz.y * 0.038 ) * 1.4 );
vec3 meadowTint = mix( vec3( 0.88, 1.02, 0.82 ), vec3( 1.15, 1.04, 0.78 ), smoothstep( 0.25, 0.78, mDrift ) );
diffuseColor.rgb *= meadowTint;`
          )
          .replace(
            '#include <normal_fragment_begin>',
            '#include <normal_fragment_begin>\nnormal = normalize( vNormal );'
          );
      };

      const tufts = new THREE.InstancedMesh(tuftGeo, tuftMat, tuftTarget);
      const rOut = halfWidth + (track.runoff || 3.5);
      const minSea = (def.seaLevel ?? -3.2) + 0.55;
      const upAxis = new THREE.Vector3(0, 1, 0);
      const qAlign = new THREE.Quaternion(), qYaw = new THREE.Quaternion();
      let tPlaced = 0;
      for (let tr = 0; tPlaced < tuftTarget && tr < tuftTarget * 10; tr++) {
        const si = Math.floor(rand() * sampleCount), s = samples[si];
        const sd = rand() > 0.5 ? 1 : -1;
        const outerBand = rand() > 0.78;
        const innerSpan = Math.max(0.6, wallOffset - 0.30 - (rOut + 0.20));
        const d = outerBand
          ? wallOffset + 0.65 + Math.pow(rand(), 1.25) * 11.5
          : rOut + 0.20 + rand() * innerSpan;
        const jitterS = (rand() - 0.5) * ds * 1.4;
        const tx = s.pos.x + s.right.x * sd * d + s.tangent.x * jitterS;
        const tz = s.pos.z + s.right.z * sd * d + s.tangent.z * jitterS;
        const proj = track.project({ x: tx, y: 0, z: tz }, si);
        const absLat = Math.abs(proj.lateral);
        if (absLat < rOut + 0.18 || Math.abs(absLat - wallOffset) < 0.36) continue;
        if (outerBand && inBuildingZone(tx, tz, 2.0)) continue;
        const gnd = track.getGroundAt(tx, tz, proj.index);
        if (gnd.height < minSea || gnd.surface !== 'grass') continue;

        qAlign.setFromUnitVectors(upAxis, gnd.normal);
        qYaw.setFromAxisAngle(upAxis, rand() * Math.PI * 2);
        dummy.quaternion.multiplyQuaternions(qAlign, qYaw);
        dummy.position.set(tx, gnd.height - 0.01, tz);
        const sc = 0.88 + rand() * 0.55;
        dummy.scale.set(sc * (0.95 + rand() * 0.25), sc * (0.80 + rand() * 0.42), sc * (0.95 + rand() * 0.25));
        dummy.updateMatrix();
        tufts.setMatrixAt(tPlaced, dummy.matrix);
        const warm = rand();
        tufts.setColorAt(
          tPlaced,
          color.setRGB(0.86 + warm * 0.24, 0.88 + warm * 0.20, 0.84 + warm * 0.18)
        );
        tPlaced++;
      }
      tufts.count = tPlaced;
      tufts.instanceMatrix.needsUpdate = true;
      if (tufts.instanceColor) tufts.instanceColor.needsUpdate = true;
      tufts.castShadow = false;
      tufts.receiveShadow = true;
      tufts.name = 'roadside_grass_tufts';
      tufts.computeBoundingSphere();
      group.add(tufts);
    }
  }

  function setShadows(enabled) {
    const on = !!enabled;
    for (const m of shadowCasters) m.castShadow = on;
  }

  function setNightMode(night) {
    lampBulbMat.color.copy(night ? nightLamp : dayLamp);
    if (lampPools) lampPools.visible = !!night;
    if (winMat) { winMat.emissive.setHex(night ? 0xcab08c : 0x000000); winMat.emissiveIntensity = night ? 0.32 : 0; }
    if (stripeMat) stripeMat.emissive.setHex(night ? 0x52140a : 0x000000);
    chevMat.emissive.setHex(night ? 0x6e4028 : 0x180c06);
    for (const m of boardMats) m.emissive.setHex(night ? 0x303030 : (isCoastalGP ? 0x181410 : 0x000000));
    for (const m of brakeMats) m.emissive.setHex(night ? 0x3a3a3a : 0x000000);
    if (buildingMat) { buildingMat.emissive.setHex(night ? 0xd8c3a2 : 0x1c222b); buildingMat.emissiveIntensity = night ? 0.42 : 0.05; }
    if (coastalStart) coastalStart.setNightMode(night);
    if (coastalEnv) coastalEnv.setNightMode(night);
  }

  function setStartLights(litCount, isGo = false) {
    if (coastalStart) { coastalStart.setStartLights(litCount, isGo); return; }
    for (let k = 0; k < 5; k++) {
      if (isGo) color.setRGB(0.12, 1.15, 0.35);
      else if (k < litCount) color.setRGB(1.45, 0.14, 0.08);
      else color.setRGB(0.14, 0.03, 0.03);
      startBulbInst.setColorAt(k * 2, color); startBulbInst.setColorAt(k * 2 + 1, color);
    }
    if (startBulbInst.instanceColor) startBulbInst.instanceColor.needsUpdate = true;
  }

  function update(elapsed) {
    if (grassTimeRef) grassTimeRef.value = elapsed;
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
    if (coastalEnv && coastalEnv.syncEnvironment) coastalEnv.syncEnvironment(env);
  }

  return { group, setNightMode, syncEnvironment, setStartLights, setShadows, update };
}
