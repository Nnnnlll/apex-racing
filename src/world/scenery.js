import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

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
  const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.96, metalness: 0 }));
  mesh.name = 'mountain_range';
  return mesh;
}

export function buildScenery(track, textures, density = 1.0, isNight = false) {
  const { def, samples, sampleCount, ds, halfWidth, wallOffset, terrainHeight, bounds } = track;
  const group = new THREE.Group(); group.name = `scenery_${def.id}`;
  const rand = seededRand(def.id === 'coastal_gp' ? 101 : def.id === 'alpine_ridge' ? 202 : 303);
  const dummy = new THREE.Object3D(), color = new THREE.Color(), mTmp = new THREE.Matrix4();

  // 1. Start/Finish Gantry (merged structure + instanced 10 bulbs + merged waving flags)
  const gantryGroup = new THREE.Group(), s0 = samples[0], gW = halfWidth * 2 + 6, gH = 7.4;
  const gantryMat = new THREE.MeshStandardMaterial({ color: 0x161a20, roughness: 0.56, metalness: 0.44 });
  const stripeMat = new THREE.MeshStandardMaterial({ color: 0xe63b1f, emissive: isNight ? 0x6e1a0d : 0x000000, roughness: 0.38 });
  const gParts = [
    new THREE.BoxGeometry(0.9, gH + 1.5, 1.3).translate(-gW * 0.5, gH * 0.5 - 0.5, 0),
    new THREE.BoxGeometry(0.9, gH + 1.5, 1.3).translate(gW * 0.5, gH * 0.5 - 0.5, 0),
    new THREE.BoxGeometry(gW + 1.2, 1.65, 1.5).translate(0, gH, 0),
  ];
  for (let i = 0; i < 5; i++) gParts.push(new THREE.BoxGeometry(0.85, 1.55, 0.4).translate((i - 2) * 1.35, gH - 0.9, 0.85));
  for (const sd of [-1, 1]) {
    gParts.push(new THREE.CylinderGeometry(0.055, 0.07, 3, 6).translate(sd * gW * 0.5, gH + 2.25, 0),
      new THREE.SphereGeometry(0.09, 6, 5).translate(sd * gW * 0.5, gH + 3.78, 0));
  }
  const startBulbInst = new THREE.InstancedMesh(new THREE.CircleGeometry(0.24, 14), new THREE.MeshBasicMaterial({ color: 0xffffff }), 10);
  for (let i = 0; i < 5; i++) for (let row = 0; row < 2; row++) {
    dummy.position.set((i - 2) * 1.35, gH - (row === 0 ? 0.55 : 1.15), 1.07);
    dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
    startBulbInst.setMatrixAt(i * 2 + row, dummy.matrix); startBulbInst.setColorAt(i * 2 + row, color.setRGB(0.16, 0.03, 0.03));
  }
  startBulbInst.instanceMatrix.needsUpdate = true;
  if (startBulbInst.instanceColor) startBulbInst.instanceColor.needsUpdate = true;

  const flagAnchors = [-gW * 0.5, gW * 0.5];
  const flagsMesh = new THREE.Mesh(
    mergeList(flagAnchors.map((px) => new THREE.PlaneGeometry(2.4, 1.4, 6, 3).translate(px + 1.22, gH + 2.95, 0))),
    new THREE.MeshStandardMaterial({ color: 0xd8dce0, map: textures.startFinishColor, side: THREE.DoubleSide, roughness: 0.78 })
  );
  const flagVertsPer = flagsMesh.geometry.attributes.position.count / 2;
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
  const winMat = new THREE.MeshStandardMaterial({ color: 0x162231, emissive: isNight ? 0xe6c89e : 0x000000, emissiveIntensity: isNight ? 0.48 : 0, roughness: 0.18, metalness: 0.8 });
  const gsSteelMat = new THREE.MeshStandardMaterial({ color: 0x1c2128, roughness: 0.54, metalness: 0.48 });

  const pitGroup = new THREE.Group();
  pitGroup.add(new THREE.Mesh(new THREE.BoxGeometry(16, 10, 110).translate(0, 5, 0), new THREE.MeshStandardMaterial({ color: 0x262b33, roughness: 0.62, metalness: 0.25 })),
    new THREE.Mesh(new THREE.BoxGeometry(0.4, 3.6, 102).translate(-8.1, 6.8, 0), winMat));
  pitGroup.position.copy(pitPos); pitGroup.quaternion.copy(trackQ); group.add(pitGroup);

  const concParts = [new THREE.BoxGeometry(0.6, 12.4, gsLen).translate(-12.35, 5.9, 0)];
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
  gsGroup.add(new THREE.Mesh(mergeList(concParts), new THREE.MeshStandardMaterial({ color: 0x333840, roughness: 0.82, metalness: 0.12 })),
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

  // 3. Instanced Sponsor Billboards (4 calls instead of ~30)
  const boardGeo = new THREE.BoxGeometry(10.5, 2.1, 0.25);
  const boardMats = textures.sponsorTextures.map((tex) => new THREE.MeshStandardMaterial({
    map: tex, roughness: 0.58, metalness: 0.08, emissiveMap: tex, emissive: new THREE.Color(isNight ? 0x555555 : 0x000000),
  }));
  const bBuckets = boardMats.map(() => []), bStride = Math.max(12, Math.floor(sampleCount / 34));
  for (let i = 10; i < sampleCount - 10; i += bStride) {
    const s = samples[i];
    if (Math.abs(s.curvature) < 1 / 380 && i % (bStride * 2) !== 0) continue;
    dummy.position.copy(s.pos).addScaledVector(s.right, (s.curvature >= 0 ? 1 : -1) * (wallOffset + 1));
    dummy.position.y = s.pos.y + 1.35; dummy.scale.set(1, 1, 1); dummy.lookAt(s.pos.x, dummy.position.y, s.pos.z); dummy.updateMatrix();
    bBuckets[i % boardMats.length].push(dummy.matrix.clone());
  }
  bBuckets.forEach((m, bi) => { if (m.length) group.add(mkInstanced(boardGeo, boardMats[bi], m)); });

  // 4. Instanced Corner Chevrons + 150m/100m/50m Brake Boards + Posts
  const chevList = [], brakeLists = [[], [], []], postList = [], chevT = 1 / 175;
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
        const s = samples[c], sP = samples[(c - 4 + sampleCount) % sampleCount];
        dummy.position.copy(s.pos).addScaledVector(s.right, outer * (wallOffset + 0.65));
        dummy.position.y = s.pos.y + 1.55; dummy.scale.set(1, 1, 1); dummy.lookAt(sP.pos.x, dummy.position.y, sP.pos.z);
        if (sign > 0) dummy.rotateZ(Math.PI);
        dummy.updateMatrix(); chevList.push(dummy.matrix.clone());
        dummy.rotation.set(0, 0, 0); dummy.position.y = s.pos.y + 0.75; dummy.updateMatrix(); postList.push(dummy.matrix.clone());
      }
      if (peak > 1 / 160) {
        [150, 100, 50].forEach((dm, bi) => {
          const bs = (st - Math.round(dm / ds) + sampleCount) % sampleCount;
          if (bs < 22 || bs > sampleCount - 12 || Math.abs(samples[bs].curvature) > chevT) return;
          const s = samples[bs], sP = samples[(bs - 5 + sampleCount) % sampleCount];
          dummy.position.copy(s.pos).addScaledVector(s.right, outer * (wallOffset + 0.55));
          dummy.position.y = s.pos.y + 1.45; dummy.scale.set(1, 1, 1); dummy.lookAt(sP.pos.x, dummy.position.y, sP.pos.z); dummy.updateMatrix();
          brakeLists[bi].push(dummy.matrix.clone());
          dummy.rotation.set(0, 0, 0); dummy.position.y = s.pos.y + 0.7; dummy.updateMatrix(); postList.push(dummy.matrix.clone());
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
    for (const sd of sides) lampList.push({ p: s.pos.clone().addScaledVector(s.right, sd * (wallOffset + 0.8)), s, sd });
  }
  const lampGeo = mergeList([new THREE.CylinderGeometry(0.11, 0.16, 8.2, 6).translate(0, 4, 0), new THREE.BoxGeometry(0.14, 0.14, 1.7).translate(0, 8.12, -0.72)]);
  const poles = new THREE.InstancedMesh(lampGeo, new THREE.MeshStandardMaterial({ color: 0x30363e, roughness: 0.52, metalness: 0.62 }), lampList.length);
  const nightLamp = new THREE.Color(1.08, 0.94, 0.74), dayLamp = new THREE.Color(0x8c95a0);
  const lampBulbMat = new THREE.MeshBasicMaterial({ color: (isNight ? nightLamp : dayLamp).clone() });
  const bulbs = new THREE.InstancedMesh(new THREE.BoxGeometry(1.3, 0.16, 0.42), lampBulbMat, lampList.length);
  lampList.forEach((lp, idx) => {
    const yaw = Math.atan2(lp.s.right.x * lp.sd, lp.s.right.z * lp.sd);
    dummy.position.set(lp.p.x, lp.s.pos.y, lp.p.z); dummy.rotation.set(0, yaw, 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
    poles.setMatrixAt(idx, dummy.matrix);
    const hd = lp.p.clone().addScaledVector(lp.s.right, -lp.sd * 1.45);
    dummy.position.set(hd.x, lp.s.pos.y + 8, hd.z); dummy.updateMatrix(); bulbs.setMatrixAt(idx, dummy.matrix);
  });
  poles.instanceMatrix.needsUpdate = bulbs.instanceMatrix.needsUpdate = true;
  group.add(poles, bulbs);

  // 6. Theme-specific environments
  if (def.theme === 'coastal') {
    const water = new THREE.Mesh(new THREE.PlaneGeometry(5500, 5500).rotateX(-Math.PI / 2),
      new THREE.MeshStandardMaterial({ color: 0x164a6b, roughness: 0.18, metalness: 0.65, transparent: true, opacity: 0.92 }));
    water.position.set(bounds.center.x, def.seaLevel ?? -3.2, bounds.center.z); group.add(water);
  }
  let buildingMat = null;
  if (def.theme === 'city') {
    const bCnt = Math.floor(240 * density);
    const cloneW = (t) => { const c = t.clone(); c.needsUpdate = true; c.wrapS = c.wrapT = THREE.RepeatWrapping; c.repeat.set(1, 2); return c; };
    buildingMat = new THREE.MeshStandardMaterial({
      color: 0x181e28, map: cloneW(textures.buildingWindowMap), emissiveMap: cloneW(textures.buildingWindowEmissive),
      emissive: new THREE.Color(isNight ? 0xd8c3a2 : 0x1c222b), emissiveIntensity: isNight ? 0.42 : 0.05, roughness: 0.36, metalness: 0.62,
    });
    const bld = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), buildingMat, bCnt);
    let placed = 0;
    for (let tr = 0; placed < bCnt && tr < bCnt * 14; tr++) {
      const s = samples[Math.floor(rand() * sampleCount)], sd = rand() > 0.5 ? 1 : -1, d = wallOffset + 18 + rand() * 240;
      const bx = s.pos.x + s.right.x * sd * d + (rand() - 0.5) * 40, bz = s.pos.z + s.right.z * sd * d + (rand() - 0.5) * 40;
      const bw = 18 + rand() * 34, bd = 18 + rand() * 34;
      if (Math.abs(track.project({ x: bx, y: 0, z: bz }, -1).lateral) < wallOffset + Math.max(bw, bd) * 0.68 + 6) continue;
      const bh = 24 + Math.pow(rand(), 1.5) * 145, tint = 0.72 + rand() * 0.32;
      dummy.position.set(bx, bh * 0.5 - 0.5, bz); dummy.rotation.set(0, Math.floor(rand() * 4) * (Math.PI / 2), 0); dummy.scale.set(bw, bh, bd); dummy.updateMatrix();
      bld.setMatrixAt(placed, dummy.matrix); bld.setColorAt(placed, color.setRGB(tint * 0.9, tint * 0.95, tint * 1.04)); placed++;
    }
    bld.count = placed; bld.instanceMatrix.needsUpdate = true; if (bld.instanceColor) bld.instanceColor.needsUpdate = true; group.add(bld);
  } else {
    const isAlp = def.theme === 'alpine', tCnt = Math.floor((isAlp ? 620 : 340) * density);
    const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.28, 0.42, 3.6, 5), new THREE.MeshStandardMaterial({ color: 0x4b382a, roughness: 0.95 }), tCnt);
    const crowns = new THREE.InstancedMesh(isAlp ? new THREE.ConeGeometry(2.6, 9.5, 6) : new THREE.DodecahedronGeometry(3.2, 0),
      new THREE.MeshStandardMaterial({ color: isAlp ? 0x2e4c32 : 0x3f6137, roughness: 0.9, flatShading: true }), tCnt);
    let placed = 0;
    for (let tr = 0; placed < tCnt && tr < tCnt * 12; tr++) {
      const s = samples[Math.floor(rand() * sampleCount)], sd = rand() > 0.5 ? 1 : -1, d = wallOffset + 10 + Math.pow(rand(), 1.3) * 260;
      const tx = s.pos.x + s.right.x * sd * d + (rand() - 0.5) * 30, tz = s.pos.z + s.right.z * sd * d + (rand() - 0.5) * 30;
      const th = terrainHeight(tx, tz);
      if ((!isAlp && th < -0.2) || (isAlp && th > 95) || Math.abs(track.project({ x: tx, y: 0, z: tz }, -1).lateral) < wallOffset + 6) continue;
      const sc = 0.78 + rand() * 0.95, sh = 0.78 + rand() * 0.36;
      dummy.position.set(tx, th + 1.5 * sc, tz); dummy.rotation.set(0, rand() * Math.PI * 2, 0); dummy.scale.setScalar(sc); dummy.updateMatrix();
      trunks.setMatrixAt(placed, dummy.matrix);
      dummy.position.set(tx, th + (isAlp ? 6.2 : 4.8) * sc, tz);
      dummy.scale.set(sc * (isAlp ? 1 : 1.15), sc * (isAlp ? 1.15 : 0.85), sc * (isAlp ? 1 : 1.15)); dummy.updateMatrix();
      crowns.setMatrixAt(placed, dummy.matrix); crowns.setColorAt(placed, color.setRGB(sh, sh * (0.95 + rand() * 0.1), sh)); placed++;
    }
    trunks.count = crowns.count = placed; trunks.instanceMatrix.needsUpdate = crowns.instanceMatrix.needsUpdate = true;
    if (crowns.instanceColor) crowns.instanceColor.needsUpdate = true;
    group.add(trunks, crowns, buildMountainRangeMesh(bounds, def.theme));
  }

  function setNightMode(night) {
    lampBulbMat.color.copy(night ? nightLamp : dayLamp);
    winMat.emissive.setHex(night ? 0xcab08c : 0x000000); winMat.emissiveIntensity = night ? 0.32 : 0;
    stripeMat.emissive.setHex(night ? 0x52140a : 0x000000);
    chevMat.emissive.setHex(night ? 0x6e4028 : 0x180c06);
    for (const m of boardMats) m.emissive.setHex(night ? 0x303030 : 0x000000);
    for (const m of brakeMats) m.emissive.setHex(night ? 0x3a3a3a : 0x000000);
    if (buildingMat) { buildingMat.emissive.setHex(night ? 0xd8c3a2 : 0x1c222b); buildingMat.emissiveIntensity = night ? 0.42 : 0.05; }
  }

  function setStartLights(litCount, isGo = false) {
    for (let k = 0; k < 5; k++) {
      if (isGo) color.setRGB(0.12, 1.15, 0.35);
      else if (k < litCount) color.setRGB(1.45, 0.14, 0.08);
      else color.setRGB(0.14, 0.03, 0.03);
      startBulbInst.setColorAt(k * 2, color); startBulbInst.setColorAt(k * 2 + 1, color);
    }
    if (startBulbInst.instanceColor) startBulbInst.instanceColor.needsUpdate = true;
  }

  function update(elapsed) {
    const pos = flagsMesh.geometry.attributes.position;
    for (let k = 0; k < pos.count; k++) {
      const f = k < flagVertsPer ? 0 : 1, lx = pos.getX(k) - flagAnchors[f];
      pos.setZ(k, Math.sin(elapsed * 5.2 + lx * 2.1 + f * 1.3) * 0.16 * (lx / 2.4));
    }
    pos.needsUpdate = true;
  }

  return { group, setNightMode, setStartLights, update };
}
