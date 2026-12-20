import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createTrackData } from './trackMath.js';

function buildRibbon(samples, sampleCount, getLR, uvLenScale, step = 1) {
  const idxs = [];
  for (let i = 0; i < sampleCount; i += step) idxs.push(i);
  idxs.push(0);
  const count = idxs.length;
  const pos = new Float32Array(count * 6), norm = new Float32Array(count * 6);
  const uv = new Float32Array(count * 4), idx = new Uint32Array((count - 1) * 6);

  for (let k = 0; k < count; k++) {
    const si = idxs[k], s = samples[si], [lO, rO, yL = 0, yR = 0] = getLR(s, si);
    const p = k * 6, u = k * 4;
    pos[p] = s.pos.x + s.right.x * lO; pos[p + 1] = s.pos.y + s.right.y * lO + yL; pos[p + 2] = s.pos.z + s.right.z * lO;
    pos[p + 3] = s.pos.x + s.right.x * rO; pos[p + 4] = s.pos.y + s.right.y * rO + yR; pos[p + 5] = s.pos.z + s.right.z * rO;
    norm[p] = norm[p + 3] = s.normal.x; norm[p + 1] = norm[p + 4] = s.normal.y; norm[p + 2] = norm[p + 5] = s.normal.z;
    const v = (k === count - 1 ? sampleCount : si) * uvLenScale;
    uv[u] = 0; uv[u + 1] = v; uv[u + 2] = 1; uv[u + 3] = v;
  }
  for (let k = 0; k < count - 1; k++) {
    const a = k * 2, o = k * 6;
    idx[o] = a; idx[o + 1] = a + 1; idx[o + 2] = a + 2;
    idx[o + 3] = a + 1; idx[o + 4] = a + 3; idx[o + 5] = a + 2;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

function buildRoadWithGroove(samples, sampleCount, halfWidth, uvLenScale) {
  const cols = [0, 0.24, 0.5, 0.76, 1.0], nc = cols.length, rows = sampleCount + 1;
  const pos = new Float32Array(rows * nc * 3), norm = new Float32Array(rows * nc * 3);
  const col = new Float32Array(rows * nc * 3), uv = new Float32Array(rows * nc * 2);
  const idx = new Uint32Array(sampleCount * (nc - 1) * 6);

  for (let i = 0; i < rows; i++) {
    const si = i % sampleCount, s = samples[si], k = s.curvature;
    const brakeZ = Math.max(0, Math.abs(samples[(si + 14) % sampleCount].curvature) - Math.abs(k)) * 110;
    const uLine = THREE.MathUtils.clamp(0.5 - k * 42, 0.2, 0.8);
    const load = Math.min(1, Math.abs(k) * 145 + brakeZ * 0.75);
    for (let c = 0; c < nc; c++) {
      const u = cols[c], lat = (u * 2 - 1) * halfWidth, vi = i * nc + c, p3 = vi * 3, u2 = vi * 2;
      pos[p3] = s.pos.x + s.right.x * lat; pos[p3 + 1] = s.pos.y + s.right.y * lat; pos[p3 + 2] = s.pos.z + s.right.z * lat;
      norm[p3] = s.normal.x; norm[p3 + 1] = s.normal.y; norm[p3 + 2] = s.normal.z;
      uv[u2] = u; uv[u2 + 1] = i * uvLenScale;
      const d = u - uLine, groove = Math.exp(-(d * d) / 0.0576) * (0.13 + 0.19 * load);
      const dust = (c === 0 || c === nc - 1) ? 0.045 : 0;
      const sh = THREE.MathUtils.clamp(1 - groove + dust, 0.66, 1.05);
      col[p3] = sh * (1 + dust * 0.35); col[p3 + 1] = sh; col[p3 + 2] = sh * (1 - dust * 0.2);
    }
  }
  let io = 0;
  for (let i = 0; i < sampleCount; i++) for (let c = 0; c < nc - 1; c++) {
    const a = i * nc + c, b = a + 1, cc = a + nc, d = cc + 1;
    idx[io++] = a; idx[io++] = b; idx[io++] = cc; idx[io++] = b; idx[io++] = d; idx[io++] = cc;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

function buildCurbGeometry(samples, sampleCount, halfWidth, curbW) {
  const pos = [], norm = [], uv = [], idx = [];
  let vCnt = 0;
  for (const side of [-1, 1]) {
    let uRun = 0;
    for (let i = 0; i < sampleCount; i++) {
      const s0 = samples[i], s1 = samples[(i + 1) % sampleCount];
      if (!(side < 0 ? s0.curbLeft : s0.curbRight)) continue;
      const inner = side * (halfWidth - 0.05), outer = side * (halfWidth + curbW);
      const lo = side < 0 ? outer : inner, hi = side < 0 ? inner : outer;
      const yL = side < 0 ? 0.055 : 0.02, yR = side < 0 ? 0.02 : 0.055;
      const push = (smp, off, yO, u, v) => {
        pos.push(smp.pos.x + smp.right.x * off, smp.pos.y + smp.right.y * off + yO, smp.pos.z + smp.right.z * off);
        norm.push(smp.normal.x, smp.normal.y, smp.normal.z); uv.push(u, v);
      };
      const base = vCnt, u1 = uRun + 0.16;
      push(s0, lo, yL, uRun, 0); push(s0, hi, yR, uRun, 1); push(s1, lo, yL, u1, 0); push(s1, hi, yR, u1, 1);
      idx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
      vCnt += 4; uRun = u1;
    }
  }
  if (!vCnt) return null;
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

function buildWallGeo(samples, sampleCount, offset, height, thick, step = 2) {
  const idxs = [];
  for (let i = 0; i < sampleCount; i += step) idxs.push(i);
  idxs.push(0);
  const count = idxs.length, sign = Math.sign(offset), outOff = offset + sign * thick;
  const pos = new Float32Array(count * 12), uv = new Float32Array(count * 8), idx = new Uint32Array((count - 1) * 18);

  for (let k = 0; k < count; k++) {
    const si = idxs[k], s = samples[si], p = k * 12, u = k * 8;
    const ix = s.pos.x + s.right.x * offset, iy = s.pos.y + s.right.y * offset - 0.15, iz = s.pos.z + s.right.z * offset;
    const ox = s.pos.x + s.right.x * outOff, oy = s.pos.y + s.right.y * outOff - 0.15, oz = s.pos.z + s.right.z * outOff;
    pos[p] = ix; pos[p + 1] = iy; pos[p + 2] = iz;
    pos[p + 3] = ix; pos[p + 4] = iy + height; pos[p + 5] = iz;
    pos[p + 6] = ox; pos[p + 7] = oy + height; pos[p + 8] = oz;
    pos[p + 9] = ox; pos[p + 10] = oy; pos[p + 11] = oz;
    const vc = (k === count - 1 ? sampleCount : si) * 0.45;
    uv[u] = vc; uv[u + 1] = 0; uv[u + 2] = vc; uv[u + 3] = 1; uv[u + 4] = vc; uv[u + 5] = 0; uv[u + 6] = vc; uv[u + 7] = 1;
  }
  let io = 0;
  for (let k = 0; k < count - 1; k++) {
    const a = k * 4, b = a + 4;
    for (let f = 0; f < 3; f++) {
      if (sign > 0) {
        idx[io++] = a + f; idx[io++] = a + f + 1; idx[io++] = b + f;
        idx[io++] = b + f; idx[io++] = a + f + 1; idx[io++] = b + f + 1;
      } else {
        idx[io++] = a + f; idx[io++] = b + f; idx[io++] = a + f + 1;
        idx[io++] = b + f; idx[io++] = b + f + 1; idx[io++] = a + f + 1;
      }
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeVertexNormals();
  return geo;
}

const mergeTwo = (g1, g2) => { const m = mergeGeometries([g1, g2], false); g1.dispose(); g2.dispose(); return m; };

export function buildTrack(def, textures, options = {}) {
  const trackData = createTrackData(def);
  const { samples, sampleCount, ds, halfWidth, runoff, wallOffset, totalLength } = trackData;
  const group = new THREE.Group(); group.name = `track_${def.id}`;
  const isWet = !!(options.isRain || def.theme === 'city');
  const cloneTex = (t) => { const c = t.clone(); c.needsUpdate = true; c.wrapS = c.wrapT = THREE.RepeatWrapping; c.repeat.set(1, 1); return c; };

  const roadMat = new THREE.MeshStandardMaterial({
    color: isWet ? 0x9aa2ad : 0xd0d0d0, map: cloneTex(textures.asphaltColor),
    roughnessMap: cloneTex(isWet && textures.wetAsphaltRoughness ? textures.wetAsphaltRoughness : textures.asphaltRoughness),
    normalMap: cloneTex(textures.asphaltNormal), normalScale: new THREE.Vector2(0.52, 0.52),
    roughness: options.isRain ? 0.58 : def.theme === 'city' ? 0.68 : 0.90, metalness: isWet ? 0.08 : 0.03, vertexColors: true,
  });
  const roadMesh = new THREE.Mesh(buildRoadWithGroove(samples, sampleCount, halfWidth, ds / def.width), roadMat);
  roadMesh.receiveShadow = true; roadMesh.name = 'road_surface';
  group.add(roadMesh);

  const rOut = halfWidth + runoff;
  const runoffMesh = new THREE.Mesh(
    mergeTwo(buildRibbon(samples, sampleCount, () => [-rOut, -halfWidth + 0.1, -0.04, -0.015], ds / 6, 2),
      buildRibbon(samples, sampleCount, () => [halfWidth - 0.1, rOut, -0.015, -0.04], ds / 6, 2)),
    new THREE.MeshStandardMaterial({
      map: cloneTex(textures.gravelColor), color: def.theme === 'city' ? 0x4b5159 : 0xb8b2a6,
      roughness: isWet ? 0.62 : 0.94, metalness: 0.02, polygonOffset: true, polygonOffsetFactor: 1, polygonOffsetUnits: 1,
    })
  );
  runoffMesh.receiveShadow = true; group.add(runoffMesh);

  const curbGeo = buildCurbGeometry(samples, sampleCount, halfWidth, 1.25);
  if (curbGeo) {
    const cm = new THREE.Mesh(curbGeo, new THREE.MeshStandardMaterial({
      map: textures.curbColor, normalMap: textures.curbNormal, roughness: isWet ? 0.50 : 0.78,
      metalness: 0.04, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    }));
    cm.receiveShadow = true; group.add(cm);
  }

  const edgeMesh = new THREE.Mesh(
    mergeTwo(buildRibbon(samples, sampleCount, () => [-halfWidth + 0.25, -halfWidth + 0.49, 0.01, 0.01], 0.1, 2),
      buildRibbon(samples, sampleCount, () => [halfWidth - 0.49, halfWidth - 0.25, 0.01, 0.01], 0.1, 2)),
    new THREE.MeshStandardMaterial({ color: 0xeae8e1, roughness: 0.7, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })
  );
  edgeMesh.receiveShadow = true; group.add(edgeMesh);

  const s0 = samples[0], tmpM = new THREE.Matrix4();
  const sfMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(def.width - 0.5, 4.5).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: textures.startFinishColor, roughness: isWet ? 0.44 : 0.75, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 })
  );
  sfMesh.position.copy(s0.pos).addScaledVector(s0.normal, 0.02);
  sfMesh.quaternion.setFromRotationMatrix(tmpM.makeBasis(s0.right, s0.normal, s0.tangent.clone().negate()));
  sfMesh.receiveShadow = true; group.add(sfMesh);

  const gridInst = new THREE.InstancedMesh(
    new THREE.PlaneGeometry(2.6, 5.4).rotateX(-Math.PI / 2),
    new THREE.MeshStandardMaterial({ map: textures.gridBoxColor, transparent: true, roughness: 0.75, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 }),
    6
  );
  const dummy = new THREE.Object3D(), tmpR = new THREE.Vector3(), tmpB = new THREE.Vector3();
  for (let i = 0; i < 6; i++) {
    const slot = trackData.getStartGridSlot(i), smp = samples[slot.index];
    dummy.position.copy(smp.pos).addScaledVector(smp.right, slot.lateral).addScaledVector(slot.normal, 0.025);
    tmpB.copy(slot.tangent).negate(); tmpR.crossVectors(slot.tangent, slot.normal).normalize();
    dummy.quaternion.setFromRotationMatrix(tmpM.makeBasis(tmpR, slot.normal, tmpB));
    dummy.updateMatrix(); gridInst.setMatrixAt(i, dummy.matrix);
  }
  gridInst.instanceMatrix.needsUpdate = true; gridInst.receiveShadow = true; group.add(gridInst);

  const wallH = def.theme === 'city' ? 1.55 : 1.05;
  const barrierMesh = new THREE.Mesh(
    mergeTwo(buildWallGeo(samples, sampleCount, -wallOffset, wallH, 0.45, 2), buildWallGeo(samples, sampleCount, wallOffset, wallH, 0.45, 2)),
    new THREE.MeshStandardMaterial({ map: textures.barrierColor, color: def.theme === 'city' ? 0xd0d6de : 0xc4cbd4, roughness: 0.48, metalness: 0.5 })
  );
  barrierMesh.receiveShadow = true; group.add(barrierMesh);

  if (def.theme === 'city') {
    group.add(
      new THREE.Mesh(buildRibbon(samples, sampleCount, () => [-wallOffset - 0.02, -wallOffset + 0.04, wallH - 0.11, wallH - 0.33], 0.1, 2),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(0.16, 0.58, 0.74) })),
      new THREE.Mesh(buildRibbon(samples, sampleCount, () => [wallOffset - 0.04, wallOffset + 0.02, wallH - 0.33, wallH - 0.11], 0.1, 2),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(0.84, 0.46, 0.18) }))
    );
  }

  const tvCameras = [], camCount = Math.max(4, Math.floor(totalLength / 180));
  const tvDist = Math.min(halfWidth + 13, wallOffset - 0.8);
  for (let i = 0; i < camCount; i++) {
    const sVal = (58 + i * (totalLength / camCount)) % totalLength, smp = trackData.getSampleAtS(sVal);
    const p = smp.pos.clone().addScaledVector(smp.right, (i % 2 === 0 ? 1 : -1) * tvDist);
    p.y = Math.max(smp.pos.y + 5.2, trackData.terrainHeight(p.x, p.z) + 4.8);
    tvCameras.push({ pos: p, s: sVal });
  }

  function setWetness(wet) {
    const useWet = wet || def.theme === 'city';
    roadMat.roughness = wet ? 0.58 : def.theme === 'city' ? 0.68 : 0.90;
    roadMat.metalness = useWet ? 0.08 : 0.03;
    roadMat.roughnessMap = (useWet && textures.wetAsphaltRoughness) ? textures.wetAsphaltRoughness : textures.asphaltRoughness;
    roadMat.color.setHex(useWet ? 0x9aa2ad : 0xd0d0d0); roadMat.needsUpdate = true;
  }

  return { ...trackData, group, roadMat, tvCameras, setWetness };
}
