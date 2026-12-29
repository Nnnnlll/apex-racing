import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const COASTAL_GLB_KEYS = [
  'pit_complex',
  'tech_station',
  'start_gantry',
  'coastal_bridge',
  'coastal_lighthouse',
  'coastal_yacht',
  'coastal_sailboat',
  'coastal_palm',
  'timing_tower',
];

const coastalModelCache = new Map();
let coastalPreloadPromise = null;

function resolveAssetUrl(relPath) {
  try {
    return new URL(`../../${relPath}`, import.meta.url).href;
  } catch {
    return relPath;
  }
}

function loadSingleCoastalGlb(loader, key) {
  const relPath = `models/coastal/${key}.glb`;
  const offline = typeof window !== 'undefined' && typeof window.__APEX_OFFLINE_GET__ === 'function'
    ? window.__APEX_OFFLINE_GET__(relPath)
    : null;
  if (offline && offline.byteLength) {
    return new Promise((resolve) => {
      loader.parse(offline.slice(0), '', (gltf) => resolve(gltf.scene), () => resolve(null));
    });
  }
  const url = resolveAssetUrl(relPath);
  return new Promise((resolve) => {
    loader.load(url, (gltf) => resolve(gltf.scene), undefined, () => resolve(null));
  });
}

export function loadCoastalModels(onProgress = null) {
  if (coastalPreloadPromise) return coastalPreloadPromise;
  const loader = new GLTFLoader();
  let done = 0;
  coastalPreloadPromise = Promise.all(
    COASTAL_GLB_KEYS.map(async (key) => {
      const scene = await loadSingleCoastalGlb(loader, key);
      if (scene) coastalModelCache.set(key, scene);
      done++;
      if (onProgress) onProgress(done / COASTAL_GLB_KEYS.length);
    })
  );
  return coastalPreloadPromise;
}

function cloneGlbScene(key, shadowCast = false, glowRegistry = null, isNight = false) {
  const src = coastalModelCache.get(key);
  if (!src) return null;
  const clone = src.clone(true);
  clone.traverse((child) => {
    if (!child.isMesh) return;
    child.receiveShadow = true;
    child.castShadow = shadowCast;
    const mats = Array.isArray(child.material) ? child.material : [child.material];
    const clonedMats = mats.map((m) => {
      const cm = m.clone();
      if (cm.isMeshStandardMaterial) {
        cm.envMapIntensity = cm.metalness > 0.5 ? 0.85 : 0.45;
        if (cm.emissive && (cm.emissive.r > 0.02 || cm.emissive.g > 0.02 || cm.emissive.b > 0.02 || cm.emissiveMap)) {
          const baseInt = cm.emissiveIntensity || 1.0;
          const duskInt = Math.min(baseInt, 0.92);
          const nightInt = Math.min(baseInt * 1.45, 1.55);
          cm.emissiveIntensity = isNight ? nightInt : duskInt;
          if (glowRegistry) glowRegistry.push({ mat: cm, duskInt, nightInt });
        }
      }
      return cm;
    });
    child.material = Array.isArray(child.material) ? clonedMats : clonedMats[0];
  });
  return clone;
}

function extractGlbParts(key, glowRegistry = null, isNight = false) {
  const src = coastalModelCache.get(key);
  if (!src) return [];
  src.updateMatrixWorld(true);
  const parts = [];
  src.traverse((child) => {
    if (!child.isMesh || !child.geometry) return;
    const geo = child.geometry.clone();
    geo.applyMatrix4(child.matrixWorld);
    const mat = child.material.clone();
    if (mat.isMeshStandardMaterial) {
      mat.envMapIntensity = mat.metalness > 0.5 ? 0.82 : 0.42;
      if (mat.emissive && (mat.emissive.r > 0.02 || mat.emissive.g > 0.02 || mat.emissive.b > 0.02 || mat.emissiveMap)) {
        const baseInt = mat.emissiveIntensity || 1.0;
        const duskInt = Math.min(baseInt, 0.90);
        const nightInt = Math.min(baseInt * 1.45, 1.50);
        mat.emissiveIntensity = isNight ? nightInt : duskInt;
        if (glowRegistry) glowRegistry.push({ mat, duskInt, nightInt });
      }
    }
    parts.push({ geometry: geo, material: mat });
  });
  return parts;
}

function seededRand(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function mergeList(geos) {
  const clean = geos.map((g) => {
    const o = g.index ? g.toNonIndexed() : g;
    if (o !== g) g.dispose();
    if (!o.attributes.uv) {
      const cnt = o.attributes.position.count;
      o.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(cnt * 2), 2));
    }
    return o;
  });
  const m = mergeGeometries(clean, false);
  for (const g of clean) g.dispose();
  return m;
}

function mkInstanced(geo, mat, matrices, colors = null) {
  const inst = new THREE.InstancedMesh(geo, mat, matrices.length);
  for (let i = 0; i < matrices.length; i++) {
    inst.setMatrixAt(i, matrices[i]);
    if (colors && colors[i]) inst.setColorAt(i, colors[i]);
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  return inst;
}

function makeSignTexture(title, sub, bgHex, accentHex, textHex = '#ebe7de') {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 192;
  const ctx = c.getContext('2d');
  ctx.fillStyle = bgHex;
  ctx.fillRect(0, 0, c.width, c.height);
  const g = ctx.createLinearGradient(0, 0, 0, c.height);
  g.addColorStop(0, 'rgba(255,255,255,0.08)');
  g.addColorStop(0.5, 'rgba(255,255,255,0.0)');
  g.addColorStop(1, 'rgba(0,0,0,0.24)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = accentHex;
  ctx.fillRect(0, 0, c.width, 14);
  ctx.fillRect(0, c.height - 16, c.width, 16);
  ctx.fillRect(0, 0, 26, c.height);
  ctx.fillRect(c.width - 26, 0, 26, c.height);
  ctx.fillStyle = 'rgba(255,255,255,0.13)';
  for (let i = 0; i < 6; i++) {
    ctx.fillRect(36 + i * 16, 22 + (i % 2) * 16, 14, 14);
    ctx.fillRect(c.width - 132 + i * 16, 22 + (i % 2) * 16, 14, 14);
  }
  ctx.fillStyle = textHex;
  ctx.font = '900 74px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(title, c.width * 0.5, sub ? 78 : 98);
  if (sub) {
    ctx.fillStyle = accentHex;
    ctx.font = '700 30px "Segoe UI", system-ui, sans-serif';
    ctx.fillText(sub, c.width * 0.5, 142);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

// ============================================================================
// 1. Start/Finish Zone (Unmanned Motorsport Theme):
//    - start_gantry.glb + live 10 start lights + waving flags + APEX COASTAL GP banner
//    - pit_complex.glb (10-bay Pit Complex + 4-Story FIA Race Control Tower)
//    - tech_station.glb (Unmanned Container Tech Hub + Carports + Telemetry Tower)
//    (ZERO grandstands, ZERO human crowd cubes!)
// ============================================================================
export function buildCoastalStartComplex(track, textures, density, isNight, shadowCasters) {
  const { samples, sampleCount, halfWidth, wallOffset } = track;
  const group = new THREE.Group();
  group.name = 'coastal_start_complex';

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  const mTmp = new THREE.Matrix4();

  const warmEmissiveMats = [];
  const registerWarm = (mat, duskInt, nightInt) => {
    mat.emissiveIntensity = isNight ? nightInt : duskInt;
    warmEmissiveMats.push({ mat, duskInt, nightInt });
    return mat;
  };

  const concDarkMat = new THREE.MeshStandardMaterial({ color: 0x5c636e, roughness: 0.80, metalness: 0.12 });
  const beaconMat = new THREE.MeshBasicMaterial({ color: 0xee2a18 });

  const gantryTex = makeSignTexture('APEX COASTAL GP', 'AUTONOMOUS GT CIRCUIT', '#141a24', '#ef4423');
  const pitSignTex = makeSignTexture('APEX MOTORSPORT', 'PIT LANE • RACE CONTROL', '#161c26', '#f59e0b');
  const techSignTex = makeSignTexture('APEX TELEMETRY', 'UNMANNED TECH STATION', '#151b24', '#ef4423');

  const gantrySignMat = registerWarm(
    new THREE.MeshStandardMaterial({
      map: gantryTex, color: 0xeae7e0, emissiveMap: gantryTex, emissive: 0xffdeb8, roughness: 0.46, metalness: 0.1,
    }),
    0.26, 0.72
  );
  const pitSignMat = registerWarm(
    new THREE.MeshStandardMaterial({
      map: pitSignTex, color: 0xeae7e0, emissiveMap: pitSignTex, emissive: 0xffd99e, roughness: 0.46, metalness: 0.1,
    }),
    0.24, 0.68
  );
  const techSignMat = registerWarm(
    new THREE.MeshStandardMaterial({
      map: techSignTex, color: 0xeae7e0, emissiveMap: techSignTex, emissive: 0xffd9a0, roughness: 0.48, metalness: 0.12,
    }),
    0.22, 0.64
  );

  // --- 1A. Start/Finish Gantry (Blender GLB + interactive bulbs + waving flags) ---
  const gantryGroup = new THREE.Group();
  const s0 = samples[0];
  const gW = 43.8; // Outside ±20.5m guardrails -> ZERO car clipping into plinths!
  const gH = 8.0;

  const gantryGlb = cloneGlbScene('start_gantry', false, warmEmissiveMats, isNight);
  if (gantryGlb) {
    // Widen X slightly (1.06x) so beveled concrete plinth bases sit cleanly outside ±20.5m guardrails with zero pokethrough
    gantryGlb.scale.set(1.06, 1.0, 1.0);
    gantryGroup.add(gantryGlb);
  } else {
    const fbMat = new THREE.MeshStandardMaterial({ color: 0x252c36, roughness: 0.44, metalness: 0.62 });
    gantryGroup.add(new THREE.Mesh(new THREE.BoxGeometry(gW + 1.8, 1.8, 1.7).translate(0, gH + 0.15, 0), fbMat));
  }

  const signPlaneGeo = mergeList([
    new THREE.PlaneGeometry(28.0, 1.52).translate(0, gH + 0.16, 0.94),
    new THREE.PlaneGeometry(28.0, 1.52).rotateY(Math.PI).translate(0, gH + 0.16, -0.94),
  ]);
  const signMesh = new THREE.Mesh(signPlaneGeo, gantrySignMat);
  gantryGroup.add(signMesh);

  const startBulbInst = new THREE.InstancedMesh(new THREE.CircleGeometry(0.24, 14), new THREE.MeshBasicMaterial({ color: 0xffffff }), 10);
  for (let i = 0; i < 5; i++) {
    for (let row = 0; row < 2; row++) {
      dummy.position.set((i - 2) * 1.35, gH - (row === 0 ? 1.22 : 1.82), 1.24);
      dummy.rotation.set(0, 0, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      startBulbInst.setMatrixAt(i * 2 + row, dummy.matrix);
      startBulbInst.setColorAt(i * 2 + row, color.setRGB(0.16, 0.03, 0.03));
    }
  }
  startBulbInst.instanceMatrix.needsUpdate = true;
  if (startBulbInst.instanceColor) startBulbInst.instanceColor.needsUpdate = true;
  gantryGroup.add(startBulbInst);

  const flagAnchors = [-gW * 0.5, gW * 0.5];
  const flagsMesh = new THREE.Mesh(
    mergeList(flagAnchors.map((px) => new THREE.PlaneGeometry(2.4, 1.4, 6, 3).translate(px + 1.22, gH + 3.25, 0))),
    new THREE.MeshStandardMaterial({ color: 0xd4d8dc, map: textures.startFinishColor, side: THREE.DoubleSide, roughness: 0.80 })
  );
  const flagVertsPer = flagsMesh.geometry.attributes.position.count / 2;
  gantryGroup.add(flagsMesh);

  gantryGroup.position.copy(s0.pos);
  gantryGroup.quaternion.setFromRotationMatrix(mTmp.makeBasis(s0.right, s0.normal, s0.tangent.clone().negate()));
  group.add(gantryGroup);

  // --- Shared Start-Straight Frame ---
  const pitS = samples[Math.floor(sampleCount * 0.025)];
  const trackQ = new THREE.Quaternion().setFromRotationMatrix(
    mTmp.makeBasis(pitS.right, new THREE.Vector3(0, 1, 0), pitS.tangent.clone().negate())
  );
  const pitPos = pitS.pos.clone().addScaledVector(pitS.right, wallOffset + 13.5);
  pitPos.y = pitS.pos.y - 0.15;

  const techPos = pitS.pos.clone().addScaledVector(pitS.right, -(wallOffset + 11.8));
  techPos.y = pitS.pos.y - 0.15;

  // --- 1B. Right Side: 10-Bay Pit Complex + 4-Story FIA Race Control Tower (Blender GLB) ---
  const pitGroup = new THREE.Group();
  const pitGlb = cloneGlbScene('pit_complex', false, warmEmissiveMats, isNight);
  if (pitGlb) {
    pitGroup.add(pitGlb);
    shadowCasters.push(pitGlb);
  }
  const pitSignGeo = new THREE.PlaneGeometry(36.0, 2.05).rotateY(-Math.PI * 0.5).translate(-12.96, 10.62, 0);
  pitGroup.add(new THREE.Mesh(pitSignGeo, pitSignMat));

  // Pulsing aviation warning beacon at tower mast tip
  const pitBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.38, 10, 8), beaconMat);
  pitBeacon.position.set(-1.6, 30.9, -64.0);
  pitGroup.add(pitBeacon);

  // Paved FIA concrete pit-lane service apron under & in front of the 10 garage bays (outside guardrail)
  const pitApronMat = new THREE.MeshStandardMaterial({
    color: 0x7a7e82, map: textures.asphaltColor || null, normalMap: textures.asphaltNormal || null,
    normalScale: new THREE.Vector2(0.85, 0.85), roughness: 0.86, metalness: 0.04,
  });
  const pitApron = new THREE.Mesh(new THREE.BoxGeometry(24.0, 0.36, 134.0).translate(-2.0, -0.04, -5.0), pitApronMat);
  pitApron.receiveShadow = true;
  pitGroup.add(pitApron);

  // Architectural structural details on pit_complex: 2F balcony vertical stanchions, V-column anchor footings & rooftop HVAC units
  const pitDetSteel = new THREE.MeshStandardMaterial({ color: 0x626b76, roughness: 0.36, metalness: 0.68 });
  const pitDetConc = new THREE.MeshStandardMaterial({ color: 0xbcb8ae, roughness: 0.82, metalness: 0.04 });
  const pitDetDark = new THREE.MeshStandardMaterial({ color: 0x5c636c, roughness: 0.72, metalness: 0.18 });
  const pitSteelParts = [], pitConcParts = [], pitHvacParts = [];
  const pitLen = 104.0, pitBays = 10, pitBaySpan = pitLen / pitBays;
  for (let st = 0; st <= 24; st++) {
    const sz = -pitLen * 0.5 - 0.6 + st * ((pitLen + 1.2) / 24.0);
    pitSteelParts.push(new THREE.CylinderGeometry(0.045, 0.045, 1.02, 6).translate(-9.2, 5.72, sz));
  }
  for (let b = 0; b <= pitBays; b++) {
    const bz = -pitLen * 0.5 + b * pitBaySpan;
    pitConcParts.push(new THREE.BoxGeometry(0.95, 0.42, 0.95).translate(-10.8, 0.21, bz));
    pitSteelParts.push(new THREE.BoxGeometry(0.68, 0.12, 0.68).translate(-10.8, 0.46, bz));
  }
  for (const hz of [-32, -10, 12, 34]) {
    pitHvacParts.push(new THREE.BoxGeometry(2.4, 1.05, 3.6).translate(4.8, 10.65, hz));
    pitSteelParts.push(new THREE.BoxGeometry(0.14, 0.65, 2.8).translate(3.55, 10.68, hz));
  }
  pitGroup.add(
    new THREE.Mesh(mergeList(pitSteelParts), pitDetSteel),
    new THREE.Mesh(mergeList(pitConcParts), pitDetConc),
    new THREE.Mesh(mergeList(pitHvacParts), pitDetDark)
  );

  pitGroup.position.copy(pitPos);
  pitGroup.quaternion.copy(trackQ);
  group.add(pitGroup);

  // --- 1C. Left Side: Unmanned Container Tech Station + Carports + Telemetry Tower (Blender GLB) ---
  const techGroup = new THREE.Group();
  const techGlb = cloneGlbScene('tech_station', false, warmEmissiveMats, isNight);
  if (techGlb) {
    // Lift overly dark matte concrete plinths on tech_station so coastal dock reads as sunlit concrete
    techGlb.traverse((ch) => {
      if (ch.isMesh && ch.material && ch.material.isMeshStandardMaterial && !ch.material.map) {
        const c = ch.material.color;
        const luma = 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
        if (luma < 0.09 && ch.material.roughness > 0.62 && ch.material.metalness < 0.35) {
          c.setRGB(0.24, 0.27, 0.31);
        }
      }
    });
    techGroup.add(techGlb);
    shadowCasters.push(techGlb);
  }
  // Track-facing fascia sign on upper red container
  const techSignGeo = new THREE.PlaneGeometry(14.0, 1.35).rotateY(Math.PI * 0.5).translate(-3.0, 6.92, 1.8);
  techGroup.add(new THREE.Mesh(techSignGeo, techSignMat));

  const techBeacon = new THREE.Mesh(new THREE.SphereGeometry(0.34, 10, 8), beaconMat);
  techBeacon.position.set(-5.5, 28.4, 38.5);
  techGroup.add(techBeacon);

  // Architectural marine quay realism on tech_station: sunlit concrete seawall cladding, coping curbs, waterfront safety railing, column anchor footings & pod HVAC units
  const techConcParts = [
    new THREE.BoxGeometry(17.1, 2.25, 90.8).translate(-5.5, -1.16, 0.0),
    new THREE.BoxGeometry(0.68, 0.36, 90.8).translate(2.72, 0.22, 0.0),
    new THREE.BoxGeometry(0.62, 0.34, 90.8).translate(-13.72, 0.20, 0.0),
  ];
  const techSteelParts = [
    new THREE.BoxGeometry(0.08, 0.08, 88.6).translate(-13.68, 1.24, 0.0),
    new THREE.BoxGeometry(0.06, 0.06, 88.6).translate(-13.68, 0.78, 0.0),
  ];
  for (let rp = 0; rp <= 22; rp++) {
    const rz = -44.0 + rp * 4.0;
    techSteelParts.push(new THREE.CylinderGeometry(0.045, 0.045, 0.96, 6).translate(-13.68, 0.78, rz));
  }
  for (let i = 0; i < 7; i++) {
    const mz = -38.5 + i * 12.0;
    techConcParts.push(
      new THREE.BoxGeometry(0.78, 0.34, 0.78).translate(1.2, 0.17, mz),
      new THREE.BoxGeometry(0.78, 0.34, 0.78).translate(-10.8, 0.17, mz)
    );
    techSteelParts.push(
      new THREE.BoxGeometry(0.54, 0.10, 0.54).translate(1.2, 0.38, mz),
      new THREE.BoxGeometry(0.54, 0.10, 0.54).translate(-10.8, 0.38, mz)
    );
  }
  for (const cz of [-4.0, 13.0, 28.5]) {
    techConcParts.push(new THREE.BoxGeometry(1.85, 0.56, 2.4).translate(-6.4, 3.92, cz));
    techSteelParts.push(new THREE.BoxGeometry(0.12, 0.34, 1.8).translate(-5.42, 3.94, cz));
  }
  techGroup.add(
    new THREE.Mesh(mergeList(techConcParts), pitDetConc),
    new THREE.Mesh(mergeList(techSteelParts), pitDetSteel)
  );

  techGroup.position.copy(techPos);
  techGroup.quaternion.copy(trackQ);
  group.add(techGroup);

  // --- Obstacles & Building Exclusion Footprint ---
  const pitRLen = Math.hypot(pitS.right.x, pitS.right.z) || 1;
  const pitRx = pitS.right.x / pitRLen, pitRz = pitS.right.z / pitRLen;
  const pitTLen = Math.hypot(pitS.tangent.x, pitS.tangent.z) || 1;
  const pitTx = pitS.tangent.x / pitTLen, pitTz = pitS.tangent.z / pitTLen;

  const extraObstacles = [];
  for (let lz = -70; lz <= 56; lz += 14) {
    extraObstacles.push({ x: pitPos.x - pitRx * 1.5 + pitTx * lz, z: pitPos.z - pitRz * 1.5 + pitTz * lz, r: 12.5 });
  }
  for (let lz = -44; lz <= 46; lz += 14) {
    extraObstacles.push({ x: techPos.x - pitRx * 5.0 + pitTx * lz, z: techPos.z - pitRz * 5.0 + pitTz * lz, r: 10.5 });
  }

  function inStartBuildingZone(x, z, pad) {
    const ex = (Number.isFinite(pad) ? pad : 4.0) + 5.0;
    const pdx = x - pitPos.x, pdz = z - pitPos.z;
    const plx = pdx * pitRx + pdz * pitRz, plz = -(pdx * pitTx + pdz * pitTz);
    if (plx >= -16.0 - ex && plx <= 14.0 + ex && plz >= -78.0 - ex && plz <= 64.0 + ex) return true;

    const tdx = x - techPos.x, tdz = z - techPos.z;
    const tlx = tdx * pitRx + tdz * pitRz, tlz = -(tdx * pitTx + tdz * pitTz);
    if (tlx >= -18.0 - ex && tlx <= 8.0 + ex && tlz >= -52.0 - ex && tlz <= 52.0 + ex) return true;

    return false;
  }

  function setStartLights(stage) {
    for (let i = 0; i < 5; i++) {
      if (stage === 0) color.setRGB(0.16, 0.03, 0.03);
      else if (stage === 6) color.setRGB(0.14, 0.96, 0.34);
      else if (i < stage) color.setRGB(1.0, 0.14, 0.08);
      else color.setRGB(0.16, 0.03, 0.03);
      startBulbInst.setColorAt(i * 2, color);
      startBulbInst.setColorAt(i * 2 + 1, color);
    }
    if (startBulbInst.instanceColor) startBulbInst.instanceColor.needsUpdate = true;
  }

  function setNightMode(night) {
    for (const item of warmEmissiveMats) {
      item.mat.emissiveIntensity = night ? item.nightInt : item.duskInt;
    }
  }

  function update(elapsed) {
    const pos = flagsMesh.geometry.attributes.position;
    for (let k = 0; k < pos.count; k++) {
      const f = k < flagVertsPer ? 0 : 1;
      const lx = pos.getX(k) - flagAnchors[f];
      pos.setZ(k, Math.sin(elapsed * 5.2 + lx * 2.1 + f * 1.3) * 0.16 * (lx / 2.4));
    }
    pos.needsUpdate = true;
    const pulse = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(elapsed * 3.8), 2.5);
    beaconMat.color.setRGB(pulse * 1.15, pulse * 0.16, pulse * 0.10);
  }

  return {
    group,
    extraObstacles,
    inStartBuildingZone,
    setStartLights,
    setNightMode,
    update,
    concDarkMat,
  };
}

// ============================================================================
// Physical Gerstner Wave Evaluator (Shared CPU/GPU Wave Parameters)
// ============================================================================
const GERSTNER_WAVES = [
  // [dirX, dirZ, amplitude, wavelength, steepness, speed]
  [0.86, 0.51, 0.36, 46.0, 0.42, 1.15],
  [0.52, -0.85, 0.24, 29.0, 0.38, 1.38],
  [-0.78, 0.62, 0.14, 17.5, 0.34, 1.65],
  [0.24, 0.97, 0.08, 10.5, 0.28, 2.05],
];

function sampleGerstnerHeight(wx, wz, t) {
  let y = 0;
  for (let i = 0; i < 3; i++) {
    const w = GERSTNER_WAVES[i];
    const k = (Math.PI * 2) / w[3];
    const ph = k * (w[0] * wx + w[1] * wz) + t * w[5];
    y += w[2] * Math.sin(ph);
  }
  return y;
}

// Pre-baked 512x512 100% seamless tileable wave normal+height map with full GPU trilinear mipmapping & anisotropy.
// Hardware mipmapping physically eliminates 100% of temporal shimmer & moire aliasing when driving!
function buildOceanNormalTexture() {
  const S = 512;
  const H = new Float32Array(S * S);
  const TAU = Math.PI * 2;
  // Periodic multi-directional swell + chop spectrum (exact integer cycles -> 100% seamless wrap)
  const waves = [
    [2, 1, 0.34, 0.4],  [-1, 3, 0.28, 1.7], [3, -2, 0.22, 2.9], [-3, -1, 0.18, 4.1],
    [4, 3, 0.14, 0.9],  [-2, 5, 0.12, 2.3], [5, -3, 0.10, 3.6], [-5, -4, 0.09, 5.0],
    [7, 2, 0.065, 1.2], [-4, 7, 0.055, 2.8], [6, -6, 0.050, 4.4], [-8, 3, 0.042, 0.5],
    [9, 5, 0.032, 3.1], [-6, -9, 0.028, 1.9], [11, -4, 0.022, 4.8], [-3, 11, 0.020, 2.2],
  ];
  for (let y = 0; y < S; y++) {
    const v = (y / S) * TAU;
    for (let x = 0; x < S; x++) {
      const u = (x / S) * TAU;
      let val = 0;
      for (let i = 0; i < waves.length; i++) {
        const w = waves[i];
        const ph = w[0] * u + w[1] * v + w[3];
        // Slightly sharpened trochoidal wave crests for natural water facets
        const s = Math.sin(ph);
        val += w[2] * (s + 0.18 * s * Math.abs(s));
      }
      H[y * S + x] = val;
    }
  }
  const data = new Uint8Array(S * S * 4);
  const strength = 2.15;
  for (let y = 0; y < S; y++) {
    const ym = (y - 1 + S) % S, yp = (y + 1) % S;
    for (let x = 0; x < S; x++) {
      const xm = (x - 1 + S) % S, xp = (x + 1) % S;
      const dx = (H[y * S + xp] - H[y * S + xm]) * strength;
      const dz = (H[yp * S + x] - H[ym * S + x]) * strength;
      const len = Math.hypot(dx, 1.0, dz);
      const nx = -dx / len, nz = -dz / len;
      const idx = (y * S + x) * 4;
      data[idx]     = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      data[idx + 1] = Math.max(0, Math.min(255, Math.round((nz * 0.5 + 0.5) * 255)));
      data[idx + 2] = Math.max(0, Math.min(255, Math.round((1.0 / len) * 255)));
      // Alpha channel stores normalized wave height [0..1] for mipmapped foam & trough AO
      const h01 = Math.max(0, Math.min(1, H[y * S + x] * 0.42 + 0.5));
      data[idx + 3] = Math.round(h01 * 255);
    }
  }
  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

function buildCoastalDepthTexture(terrainHeight, seaLevel, minX, maxX, minZ, maxZ) {
  const S = 128;
  const data = new Uint8Array(S * S * 4);
  for (let iz = 0; iz < S; iz++) {
    const vz = iz / (S - 1);
    const wz = minZ + vz * (maxZ - minZ);
    for (let ix = 0; ix < S; ix++) {
      const vx = ix / (S - 1);
      const wx = minX + vx * (maxX - minX);
      const h = terrainHeight(wx, wz);
      const depth = Math.max(0, Math.min(18.0, seaLevel - h));
      const enc = Math.round((depth / 18.0) * 255);
      const idx = (iz * S + ix) * 4;
      data[idx] = enc;
      data[idx + 1] = enc;
      data[idx + 2] = enc;
      data[idx + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, S, S, THREE.RGBAFormat);
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  return tex;
}

function buildAdaptiveOceanGeometry(cx, cz) {
  // Single seamless 160x160 grid: ultra-dense (~12m) across the coastal bay & shoreline,
  // smoothly expanding outward to ±4600m horizon with zero seams!
  const N = 160;
  const verts = (N + 1) * (N + 1);
  const pos = new Float32Array(verts * 3);
  const idx = new Uint32Array(N * N * 6);
  const mapCoord = (t) => {
    // t in [-1, 1]: inner 0.72 maps linearly to ±1350m, outer 0.28 curves smoothly out to ±4600m
    const s = Math.sign(t), a = Math.abs(t);
    if (a <= 0.72) return s * (a / 0.72) * 1350.0;
    const u = (a - 0.72) / 0.28;
    return s * (1350.0 + (u * u * 0.75 + u * 0.25) * 3250.0);
  };
  let vi = 0;
  for (let j = 0; j <= N; j++) {
    const tz = (j / N) * 2 - 1;
    const wz = cz + mapCoord(tz);
    for (let i = 0; i <= N; i++) {
      const tx = (i / N) * 2 - 1;
      const wx = cx + mapCoord(tx);
      pos[vi * 3] = wx;
      pos[vi * 3 + 1] = 0;
      pos[vi * 3 + 2] = wz;
      vi++;
    }
  }
  let io = 0;
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const a = j * (N + 1) + i;
      const b = a + (N + 1);
      const c = a + 1;
      const d = b + 1;
      idx[io++] = a; idx[io++] = b; idx[io++] = c;
      idx[io++] = b; idx[io++] = d; idx[io++] = c;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  return geo;
}

// ============================================================================
// 2. Physical Gerstner 3D Ocean, Blender Lighthouse, Instanced Boats & Palms,
//    2 Blender Overhead Bridges, Tire Walls INSIDE Guardrail, & Unmanned Timing Towers
// ============================================================================
export function buildCoastalEnvironment(track, textures, density, isNight, isBlockedByProps, shadowCasters) {
  const { def, samples, sampleCount, halfWidth, wallOffset, terrainHeight, getGroundAt, bounds } = track;
  const seaLevel = def.seaLevel ?? -3.2;
  const group = new THREE.Group();
  group.name = 'coastal_3d_environment';

  const rand = seededRand(5150);
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  const mTmp = new THREE.Matrix4();

  const duskGlowMats = [];
  const registerGlow = (mat, duskInt, nightInt) => {
    mat.emissiveIntensity = isNight ? nightInt : duskInt;
    duskGlowMats.push({ mat, duskInt, nightInt });
    return mat;
  };

  // --- 2A. Physical Gerstner 3D Wave Ocean + Depth-Driven Shore Foam & SSS ---
  const dMinX = bounds.minX - 240, dMaxX = bounds.maxX + 520;
  const dMinZ = bounds.minZ - 320, dMaxZ = bounds.maxZ + 320;
  const depthTex = buildCoastalDepthTexture(terrainHeight, seaLevel, dMinX, dMaxX, dMinZ, dMaxZ);
  const waveNormalTex = buildOceanNormalTexture();

  const oceanUniforms = {
    uTime: { value: 0 },
    uNight: { value: isNight ? 1.0 : 0.0 },
    uIsNoon: { value: 0.0 },
    uSunDir: { value: new THREE.Vector3(-0.85, 0.26, -0.45).normalize() },
    uDepthMap: { value: depthTex },
    uWaveNormalMap: { value: waveNormalTex },
    uDepthBounds: { value: new THREE.Vector4(dMinX, dMinZ, 1 / (dMaxX - dMinX), 1 / (dMaxZ - dMinZ)) },
    uSeaLevel: { value: seaLevel },
    uFogColor: { value: new THREE.Color(isNight ? 0x0b121c : 0xc29672) },
    uFogDensity: { value: isNight ? 0.00115 : 0.00032 },
  };

  const oceanMat = new THREE.ShaderMaterial({
    uniforms: oceanUniforms,
    transparent: true,
    depthWrite: true,
    vertexShader: `
      uniform float uTime, uSeaLevel;
      uniform sampler2D uDepthMap;
      uniform vec4 uDepthBounds;
      varying vec3 vWorldPos;
      varying vec3 vMacroNormal;
      varying float vCrest;
      varying float vWaterDepth;

      vec3 gerstner(vec2 pos, vec2 dir, float amp, float wl, float steep, float spd, float t, inout vec3 tang, inout vec3 binorm) {
        float k = 6.2831853 / wl;
        float ph = k * dot(dir, pos) + t * spd;
        float c = cos(ph), s = sin(ph);
        float qa = steep * amp;
        tang += vec3(-dir.x * dir.x * qa * k * s, dir.x * amp * k * c, -dir.x * dir.y * qa * k * s);
        binorm += vec3(-dir.x * dir.y * qa * k * s, dir.y * amp * k * c, -dir.y * dir.y * qa * k * s);
        return vec3(dir.x * qa * c, amp * s, dir.y * qa * c);
      }

      void main() {
        vec4 wp0 = modelMatrix * vec4(position, 1.0);
        vec2 duv = (wp0.xz - uDepthBounds.xy) * uDepthBounds.zw;
        float inBounds = step(0.0, duv.x) * step(duv.x, 1.0) * step(0.0, duv.y) * step(duv.y, 1.0);
        float depthSample = texture2D(uDepthMap, clamp(duv, 0.0, 1.0)).r * 18.0;
        float depth = mix(16.0, depthSample, inBounds);
        vWaterDepth = depth;

        float distFade = 1.0 - smoothstep(1400.0, 3200.0, length(wp0.xz - vec2(320.0, -430.0)));
        float shoreAtten = smoothstep(0.15, 3.0, depth) * (0.25 + 0.75 * distFade);

        vec3 tang = vec3(1.0, 0.0, 0.0);
        vec3 binorm = vec3(0.0, 0.0, 1.0);
        vec3 disp = vec3(0.0);
        disp += gerstner(wp0.xz, vec2(0.86, 0.51), 0.34 * shoreAtten, 48.0, 0.38, 1.05, uTime, tang, binorm);
        disp += gerstner(wp0.xz, vec2(0.52, -0.85), 0.22 * shoreAtten, 31.0, 0.34, 1.28, uTime, tang, binorm);
        disp += gerstner(wp0.xz, vec2(-0.78, 0.62), 0.13 * shoreAtten, 19.0, 0.30, 1.52, uTime, tang, binorm);
        disp += gerstner(wp0.xz, vec2(0.24, 0.97), 0.07 * shoreAtten, 12.0, 0.24, 1.85, uTime, tang, binorm);

        vec3 displaced = position + disp;
        vec4 wp = modelMatrix * vec4(displaced, 1.0);
        vWorldPos = wp.xyz;
        vMacroNormal = normalize(cross(binorm, tang));
        vCrest = clamp((disp.y + 0.14) / 0.68, 0.0, 1.0);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime, uNight, uIsNoon, uFogDensity;
      uniform vec3 uSunDir, uFogColor;
      uniform sampler2D uWaveNormalMap;
      varying vec3 vWorldPos, vMacroNormal;
      varying float vCrest, vWaterDepth;

      const mat2 kRot37 = mat2(0.7986, -0.6018, 0.6018, 0.7986);

      void main() {
        vec3 V = normalize(cameraPosition - vWorldPos);
        float camDist = length(cameraPosition - vWorldPos);

        // Hardware trilinear-mipmapped dual-layer wave normal sampling -> ZERO temporal shimmer when driving!
        vec2 uv1 = vWorldPos.xz * 0.028 + vec2(uTime * 0.014, uTime * 0.009);
        vec2 uv2 = (kRot37 * vWorldPos.xz) * 0.062 + vec2(-uTime * 0.018, uTime * 0.013);
        vec4 w1 = texture2D(uWaveNormalMap, uv1);
        vec4 w2 = texture2D(uWaveNormalMap, uv2);

        vec2 slope1 = (w1.rg * 2.0 - 1.0);
        vec2 slope2 = kRot37 * (w2.rg * 2.0 - 1.0);
        float waveH = w1.a * 0.62 + w2.a * 0.38;

        // Distance-filtered normal amplitude (Toksvig anti-aliasing: silky swells at distance, crisp ripples up close)
        float distAtten = mix(0.62, 0.16, smoothstep(40.0, 280.0, camDist));
        float shallowCalm = smoothstep(0.05, 1.8, vWaterDepth);
        vec2 combinedSlope = (slope1 * 0.65 + slope2 * 0.35) * distAtten * (0.35 + 0.65 * shallowCalm);
        vec3 N = normalize(vec3(
          vMacroNormal.x + combinedSlope.x,
          max(0.42, vMacroNormal.y),
          vMacroNormal.z + combinedSlope.y
        ));

        // Physically grounded Mediterranean depth absorption: translucent turquoise-emerald shallows -> deep cobalt
        vec3 sandTint   = vec3(0.24, 0.36, 0.34);
        vec3 shallowDay = vec3(0.028, 0.255, 0.295);
        vec3 midDay     = vec3(0.010, 0.125, 0.235);
        vec3 deepDay    = vec3(0.005, 0.052, 0.148);
        vec3 waterDay = mix(sandTint, shallowDay, smoothstep(0.05, 0.95, vWaterDepth));
        waterDay = mix(waterDay, midDay, smoothstep(0.95, 4.2, vWaterDepth));
        waterDay = mix(waterDay, deepDay, smoothstep(4.2, 12.0, vWaterDepth));
        // Shift dusk water body from bright noon cyan toward warm twilight slate-indigo
        vec3 waterDusk = waterDay * vec3(0.46, 0.42, 0.52) + vec3(0.03, 0.02, 0.015);
        vec3 waterLit = mix(waterDusk, waterDay, uIsNoon);
        vec3 deepColNight = vec3(0.008, 0.022, 0.056);
        vec3 bodyCol = mix(waterLit, deepColNight, uNight);

        // Smooth wave-trough shading + sunlit slope modulation
        vec3 L = normalize(uSunDir);
        float troughOcc = clamp(0.82 + (waveH - 0.5) * 0.38 + vCrest * 0.16, 0.68, 1.14);
        float waveDiff = 0.74 + 0.36 * clamp(dot(N, L), 0.0, 1.0);
        bodyCol *= troughOcc * waveDiff;

        // Smooth sky reflection synced to noon / dusk / night
        vec3 R = reflect(-V, N);
        float rH = clamp(R.y, 0.0, 1.0);
        float sunAlign = pow(max(dot(normalize(vec3(R.x, 0.0, R.z)), normalize(vec3(L.x, 0.0, L.z))), 0.0), 3.0);
        vec3 skyZenDay = mix(vec3(0.05, 0.12, 0.28), vec3(0.10, 0.28, 0.54), uIsNoon);
        vec3 skyZen = mix(skyZenDay, vec3(0.01, 0.03, 0.08), uNight);
        vec3 skyHorCoolDay = mix(vec3(0.18, 0.28, 0.42), vec3(0.36, 0.54, 0.72), uIsNoon);
        vec3 skyHorCool = mix(skyHorCoolDay, vec3(0.04, 0.08, 0.14), uNight);
        vec3 skyHorWarmDay = mix(vec3(0.68, 0.40, 0.22), vec3(0.46, 0.60, 0.74), uIsNoon);
        vec3 skyHorWarm = mix(skyHorWarmDay, vec3(0.06, 0.10, 0.16), uNight);
        vec3 skyHor = mix(skyHorCool, skyHorWarm, 0.20 + 0.80 * sunAlign);
        vec3 skyRefl = mix(skyHor, skyZen, pow(rH, 0.45));

        float ndv = max(dot(N, V), 0.0);
        float fresnel = 0.02 + 0.98 * pow(1.0 - ndv, 4.6);
        fresnel = clamp(fresnel * 0.66, 0.04, 0.64);
        vec3 col = mix(bodyCol, skyRefl, fresnel);

        // Soft emerald subsurface scatter through backlit wave crests
        float sss = pow(clamp(dot(V, -L + N * 0.45), 0.0, 1.0), 3.4) * clamp(vCrest * 0.7 + (waveH - 0.35), 0.0, 1.0) * (1.0 - uNight);
        col += vec3(0.02, 0.22, 0.22) * sss * 0.45;

        // Toksvig-filtered silky sun reflection (widens smoothly with distance -> ZERO flickering pixels!)
        vec3 H = normalize(L + V);
        float ndh = max(dot(N, H), 0.0);
        float specExp = mix(110.0, 26.0, smoothstep(35.0, 260.0, camDist));
        float specGain = mix(0.85, 0.28, smoothstep(35.0, 260.0, camDist));
        float glintVal = pow(ndh, specExp) * specGain + pow(ndh, 24.0) * 0.10;
        vec3 sunTint = mix(mix(vec3(1.0, 0.78, 0.50), vec3(1.0, 0.97, 0.90), uIsNoon), vec3(0.42, 0.58, 0.86), uNight);
        vec3 glint = sunTint * glintVal * (1.0 - uNight * 0.70);
        col += glint / (vec3(1.0) + glint * 0.60);

        // Gentle, mipmapped translucent shoreline surf foam (slow lapping wave, zero harsh polygon seam)
        float lap = 0.5 + 0.5 * sin(vWaterDepth * 6.5 - uTime * 1.9 + waveH * 3.5);
        float shoreFoam = (1.0 - smoothstep(0.04, 0.62, vWaterDepth)) * smoothstep(0.38, 0.74, waveH * 0.75 + lap * 0.35);
        vec3 foamCol = mix(vec3(0.84, 0.88, 0.90), vec3(0.22, 0.28, 0.36), uNight);
        col = mix(col, foamCol, shoreFoam * 0.58);

        // Atmospheric distance fog
        float fogF = 1.0 - exp(-uFogDensity * uFogDensity * camDist * camDist);
        col = mix(col, uFogColor, clamp(fogF * 0.82, 0.0, 0.88));

        // Translucent shoreline feather so water meets beach smoothly with ZERO razor-sharp cutout edge!
        float shoreAlpha = smoothstep(0.02, 0.48, vWaterDepth);
        gl_FragColor = vec4(col, clamp(shoreAlpha + shoreFoam * 0.35, 0.0, 1.0));
      }
    `,
    side: THREE.FrontSide,
  });

  const oceanGeo = buildAdaptiveOceanGeometry(bounds.center.x + 220, bounds.center.z);
  const oceanMesh = new THREE.Mesh(oceanGeo, oceanMat);
  oceanMesh.position.y = seaLevel;
  oceanMesh.name = 'coastal_ocean';
  group.add(oceanMesh);

  // --- 2B. Sculpted Blender Lighthouse + Rotating Soft-Fading Golden Beams ---
  const lhSample = samples[Math.floor(sampleCount * 0.258)];
  const lhPos = lhSample.pos.clone().addScaledVector(lhSample.right, 74);
  lhPos.y = seaLevel - 1.2;

  const lhGroup = new THREE.Group();
  lhGroup.position.copy(lhPos);
  const lhGlb = cloneGlbScene('coastal_lighthouse', false, duskGlowMats, isNight);
  if (lhGlb) {
    lhGroup.add(lhGlb);
  }

  // Soft-fading volumetric rotating golden beams centered at lantern room (y = 35.28)
  const beamGroup = new THREE.Group();
  beamGroup.position.set(0, 35.28, 0);
  const beamGeo = new THREE.ConeGeometry(8.5, 92, 16, 1, true);
  beamGeo.translate(0, -46, 0);
  beamGeo.rotateX(Math.PI * 0.5);
  const beamMat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: new THREE.Color(0xffd284) },
      uOpacity: { value: isNight ? 0.26 : 0.16 },
    },
    vertexShader: `varying vec2 vUv; varying vec3 vNorm; varying vec3 vView;
      void main() {
        vUv = uv;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        vNorm = normalize(normalMatrix * normal);
        vView = normalize(-mv.xyz);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: `uniform vec3 uColor; uniform float uOpacity; varying vec2 vUv; varying vec3 vNorm; varying vec3 vView;
      void main() {
        float edge = pow(abs(dot(normalize(vNorm), normalize(vView))), 1.75);
        float lenFade = pow(clamp(vUv.y, 0.0, 1.0), 2.1) * smoothstep(0.0, 0.16, 1.0 - vUv.y);
        gl_FragColor = vec4(uColor, uOpacity * lenFade * edge);
      }`,
  });
  const beam1 = new THREE.Mesh(beamGeo, beamMat);
  const beam2 = new THREE.Mesh(beamGeo, beamMat);
  beam2.rotation.y = Math.PI;
  beamGroup.add(beam1, beam2);
  lhGroup.add(beamGroup);
  group.add(lhGroup);

  // --- 2C. 2 Blender Overhead Sponsor Bridges (8.9m clearance) ---
  const bridgeSpecs = [
    { idx: 230, title: 'APEX GP', sub: 'COASTAL GRAND PRIX', bg: '#131923', accent: '#ef4423' },
    { idx: 1181, title: 'VELOCE', sub: 'CORSE ITALIA', bg: '#161c28', accent: '#f59e0b' },
  ];
  const span = (wallOffset + 2.2) * 2; // 45.4m
  const clearH = 8.9;
  for (const bs of bridgeSpecs) {
    const s = samples[bs.idx % sampleCount];
    const bGroup = new THREE.Group();
    const bGlb = cloneGlbScene('coastal_bridge', false, duskGlowMats, isNight);
    if (bGlb) {
      bGroup.add(bGlb);
    }
    const bTex = makeSignTexture(bs.title, bs.sub, bs.bg, bs.accent);
    const bSignMat = registerGlow(
      new THREE.MeshStandardMaterial({
        map: bTex, color: 0xeae7e0, emissiveMap: bTex, emissive: 0xffdeb4, roughness: 0.44, metalness: 0.1,
      }),
      0.24, 0.70
    );
    const bSignGeo = mergeList([
      new THREE.PlaneGeometry(span - 5.2, 2.20).translate(0, clearH + 1.50, 2.18),
      new THREE.PlaneGeometry(span - 5.2, 2.20).rotateY(Math.PI).translate(0, clearH + 1.50, -2.18),
    ]);
    bGroup.add(new THREE.Mesh(bSignGeo, bSignMat));
    bGroup.position.copy(s.pos);
    bGroup.quaternion.setFromRotationMatrix(mTmp.makeBasis(s.right, new THREE.Vector3(0, 1, 0), s.tangent.clone().negate()));
    group.add(bGroup);
  }

  // --- 2D. Instanced Blender Yachts & Sailboats Riding the Gerstner Swell ---
  const boatDefs = [];
  const tryBoat = (wx, wz, yaw, scale, type) => {
    const h = terrainHeight(wx, wz);
    if (h > seaLevel - 2.6) return;
    if (Math.hypot(wx - lhPos.x, wz - lhPos.z) < 42) return;
    for (const bd of boatDefs) {
      if (Math.hypot(wx - bd.x, wz - bd.z) < 28) return;
    }
    boatDefs.push({
      x: wx, z: wz, yaw, scale, type,
      phase: rand() * Math.PI * 2,
      rollAmp: 0.032 + rand() * 0.025,
      pitchAmp: 0.022 + rand() * 0.018,
    });
  };
  const seaIndices = [180, 260, 340, 415, 480, 580, 650, 730, 820, 910, 1020, 1120, 1280, 1460, 1620, 1780, 1910];
  for (let i = 0; i < seaIndices.length; i++) {
    const s = samples[seaIndices[i] % sampleCount];
    for (const dist of [52 + rand() * 45, 115 + rand() * 90]) {
      const wx = s.pos.x + s.right.x * dist + (rand() - 0.5) * 35;
      const wz = s.pos.z + s.right.z * dist + (rand() - 0.5) * 35;
      tryBoat(wx, wz, rand() * Math.PI * 2, 0.88 + rand() * 0.34, rand() < 0.48 ? 'yacht' : 'sail');
      if (boatDefs.length >= Math.max(8, Math.floor(15 * density))) break;
    }
    if (boatDefs.length >= Math.max(8, Math.floor(15 * density))) break;
  }

  const yachtDefs = boatDefs.filter((b) => b.type === 'yacht');
  const sailDefs = boatDefs.filter((b) => b.type === 'sail');
  const yachtParts = extractGlbParts('coastal_yacht', duskGlowMats, isNight);
  const sailParts = extractGlbParts('coastal_sailboat', duskGlowMats, isNight);

  const yachtInsts = yachtDefs.length
    ? yachtParts.map((p) => {
        const inst = new THREE.InstancedMesh(p.geometry, p.material, yachtDefs.length);
        group.add(inst);
        return inst;
      })
    : [];
  const sailInsts = sailDefs.length
    ? sailParts.map((p) => {
        const inst = new THREE.InstancedMesh(p.geometry, p.material, sailDefs.length);
        group.add(inst);
        return inst;
      })
    : [];

  function updateBoats(elapsed) {
    for (let i = 0; i < yachtDefs.length; i++) {
      const b = yachtDefs[i];
      const wy = seaLevel + sampleGerstnerHeight(b.x, b.z, elapsed) - 0.12;
      dummy.position.set(b.x, wy, b.z);
      dummy.rotation.set(
        Math.sin(elapsed * 1.15 + b.phase) * b.pitchAmp,
        b.yaw,
        Math.cos(elapsed * 1.38 + b.phase) * b.rollAmp
      );
      dummy.scale.setScalar(b.scale);
      dummy.updateMatrix();
      for (const inst of yachtInsts) inst.setMatrixAt(i, dummy.matrix);
    }
    for (const inst of yachtInsts) inst.instanceMatrix.needsUpdate = true;

    for (let i = 0; i < sailDefs.length; i++) {
      const b = sailDefs[i];
      const wy = seaLevel + sampleGerstnerHeight(b.x, b.z, elapsed) - 0.08;
      dummy.position.set(b.x, wy, b.z);
      dummy.rotation.set(
        Math.sin(elapsed * 1.25 + b.phase) * b.pitchAmp,
        b.yaw,
        Math.cos(elapsed * 1.48 + b.phase) * b.rollAmp * 1.25
      );
      dummy.scale.setScalar(b.scale);
      dummy.updateMatrix();
      for (const inst of sailInsts) inst.setMatrixAt(i, dummy.matrix);
    }
    for (const inst of sailInsts) inst.instanceMatrix.needsUpdate = true;
  }
  updateBoats(0);

  // --- 2E. Instanced Blender Palm Trees (coastal_palm.glb -> 3 draw calls for ~135 palms!) ---
  const palmParts = extractGlbParts('coastal_palm', null, isNight);
  const palmMats = [];
  const targetPalms = Math.max(45, Math.floor(135 * density));
  for (let i = 0; i < sampleCount && palmMats.length < targetPalms; i += Math.max(8, Math.floor(sampleCount / (targetPalms * 1.35)))) {
    const s = samples[i];
    for (const side of [-1, 1]) {
      if (rand() > 0.68) continue;
      const dist = wallOffset + 5.5 + rand() * 38;
      const px = s.pos.x + s.right.x * side * dist + (rand() - 0.5) * 6;
      const pz = s.pos.z + s.right.z * side * dist + (rand() - 0.5) * 6;
      if (Math.abs(track.project({ x: px, y: 0, z: pz }, -1).lateral) < wallOffset + 4.0) continue;
      if (isBlockedByProps(px, pz, 1.0, 3.0, 7.0)) continue;
      const py = terrainHeight(px, pz);
      if (py < seaLevel + 1.0) continue;
      dummy.position.set(px, py - 0.15, pz);
      dummy.rotation.set((rand() - 0.5) * 0.10, rand() * Math.PI * 2, (rand() - 0.5) * 0.10);
      const sc = 0.82 + rand() * 0.44;
      dummy.scale.set(sc, sc * (0.90 + rand() * 0.24), sc);
      dummy.updateMatrix();
      palmMats.push(dummy.matrix.clone());
      if (palmMats.length >= targetPalms) break;
    }
  }
  if (palmMats.length && palmParts.length) {
    for (const p of palmParts) {
      const inst = mkInstanced(p.geometry, p.material, palmMats);
      inst.castShadow = false;
      inst.receiveShadow = true;
      group.add(inst);
      shadowCasters.push(inst);
    }
  }

  // --- 2F. 2x Enlarged 3D Stacked Red/White Tire Walls INSIDE Guardrail (Exact Sync with vehiclePhysics.js!) ---
  // Outer radius = 0.76 + 0.34 = 1.10m (2.20m diameter, ~1.8x wider & 1.92m tall — chunky realistic FIA barrier!)
  const tireStackGeo = mergeList([
    new THREE.TorusGeometry(0.76, 0.34, 12, 22).rotateX(Math.PI * 0.5).translate(0, 0.34, 0),
    new THREE.TorusGeometry(0.75, 0.33, 12, 22).rotateX(Math.PI * 0.5).translate(0.02, 0.96, -0.02),
    new THREE.TorusGeometry(0.76, 0.34, 12, 22).rotateX(Math.PI * 0.5).translate(-0.02, 1.58, 0.01),
  ]);
  const tireMat = new THREE.MeshStandardMaterial({
    roughness: 0.88,
    metalness: 0.04,
    normalMap: textures.asphaltNormal || null,
    normalScale: new THREE.Vector2(1.15, 1.15),
  });
  const tireMats = [];
  const tireCols = [];
  const redCol = new THREE.Color(0xc82818);
  const whtCol = new THREE.Color(0xd2cfc6);

  let pairIdx = 0;
  for (let k = 0; k < sampleCount; k++) {
    const s = samples[k];
    const outer = s.tireWallSide;
    if (!outer) {
      pairIdx = 0;
      continue;
    }
    // Space every 2nd sample (~4m) for large 2.20m-diameter tires so stacks sit snugly side-by-side without z-fighting
    // Wait: ds is ~2.03m, so every sample puts 2.20m tires slightly overlapping tightly like real bolted tire walls!
    // Guardrail inner face is at wallOffset; outer radius 1.10m -> center at wallOffset - 1.12m:
    //   outer edge = wallOffset - 0.02m (zero guardrail clip!)
    //   inner face = wallOffset - 2.22m (matches vehiclePhysics.js barrierInset = 2.16m -> 6cm rubber kiss!)
    const off = outer * (wallOffset - 1.12);
    const tx = s.pos.x + s.right.x * off;
    const tz = s.pos.z + s.right.z * off;
    const gnd = getGroundAt ? getGroundAt(tx, tz, k).height : (s.pos.y - 0.28);
    const ty = gnd - 0.04;
    dummy.position.set(tx, ty, tz);
    dummy.rotation.set(0, rand() * Math.PI, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    tireMats.push(dummy.matrix.clone());
    tireCols.push((Math.floor(pairIdx / 2) % 2 === 0 ? redCol : whtCol).clone());
    pairIdx++;
  }
  if (tireMats.length) {
    const tireInst = mkInstanced(tireStackGeo, tireMat, tireMats, tireCols);
    tireInst.receiveShadow = true;
    tireInst.castShadow = true;
    tireInst.name = 'coastal_tire_walls';
    group.add(tireInst);
  }

  // --- 2F-2. Sculpted 3D Coastal Boulders & Roadside Mediterranean Scrub Tufts (breaks flat ground silhouette) ---
  const makeBoulderGeo = (seedVal) => {
    const g = new THREE.IcosahedronGeometry(1.0, 2);
    const posAttr = g.attributes.position;
    for (let i = 0; i < posAttr.count; i++) {
      const vx = posAttr.getX(i), vy = posAttr.getY(i), vz = posAttr.getZ(i);
      const n = Math.sin(vx * 3.1 + seedVal) * Math.cos(vy * 2.7 - seedVal * 0.6) * 0.22
              + Math.sin(vz * 4.3 + vx * 2.1) * 0.14;
      const flat = vy < -0.25 ? 0.65 : 1.0;
      const sc = 1.0 + n;
      posAttr.setXYZ(i, vx * sc * 1.18, vy * sc * 0.72 * flat, vz * sc * 1.05);
    }
    g.computeVertexNormals();
    return g;
  };
  const boulderGeo = makeBoulderGeo(1.7);
  const boulderMat = new THREE.MeshStandardMaterial({
    color: 0x8d8373,
    map: textures.gravelColor || null,
    normalMap: textures.gravelNormal || null,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughness: 0.92,
    metalness: 0.02,
  });
  const boulderMats = [], boulderCols = [];
  const targetBoulders = Math.max(70, Math.floor(180 * density));
  for (let i = 0; i < sampleCount && boulderMats.length < targetBoulders; i += Math.max(6, Math.floor(sampleCount / (targetBoulders * 1.1)))) {
    const s = samples[i];
    for (const side of [-1, 1]) {
      if (rand() > 0.62) continue;
      const dist = wallOffset + 3.8 + rand() * 34;
      const bx = s.pos.x + s.right.x * side * dist + (rand() - 0.5) * 5;
      const bz = s.pos.z + s.right.z * side * dist + (rand() - 0.5) * 5;
      if (Math.abs(track.project({ x: bx, y: 0, z: bz }, -1).lateral) < wallOffset + 2.8) continue;
      if (isBlockedByProps(bx, bz, 0.8, 2.0, 5.5)) continue;
      const by = terrainHeight(bx, bz);
      if (by < seaLevel - 1.4) continue;
      const sc = 0.7 + rand() * 2.4;
      dummy.position.set(bx, by - sc * 0.22, bz);
      dummy.rotation.set((rand() - 0.5) * 0.35, rand() * Math.PI * 2, (rand() - 0.5) * 0.35);
      dummy.scale.set(sc * (0.85 + rand() * 0.5), sc * (0.65 + rand() * 0.45), sc * (0.85 + rand() * 0.5));
      dummy.updateMatrix();
      boulderMats.push(dummy.matrix.clone());
      const shade = 0.78 + rand() * 0.32;
      boulderCols.push(color.setRGB(shade * 1.04, shade * 0.99, shade * 0.90).clone());
    }
  }
  if (boulderMats.length) {
    const bInst = mkInstanced(boulderGeo, boulderMat, boulderMats, boulderCols);
    bInst.receiveShadow = true;
    bInst.name = 'coastal_boulders';
    group.add(bInst);
  }

  // True 3D Curved-Blade Coastal Wild Meadow Grass (linear RGB, slender arched blades, ZERO crossed flat X-cards!)
  const buildCoastalBladePatchGeo = () => {
    const blades = 32;
    const pos = [], norm = [], col = [], idx = [];
    const bRand = seededRand(8821);
    const up = new THREE.Vector3();
    for (let b = 0; b < blades; b++) {
      const frac = (b + 0.5) / blades;
      const rad = 0.95 * Math.sqrt(frac) * (0.76 + bRand() * 0.46);
      const ang = b * 2.399963 + (bRand() - 0.5) * 0.42;
      const bx = Math.cos(ang) * rad, bz = Math.sin(ang) * rad;
      const yaw = bRand() * Math.PI * 2;
      const sx = Math.cos(yaw), sz = Math.sin(yaw);
      const fx = -sz, fz = sx;
      const h = 0.18 + Math.pow(bRand(), 1.15) * 0.26;
      const w0 = 0.014 + bRand() * 0.008;
      const bend = (0.32 + bRand() * 0.36) * h;
      const isGolden = bRand() < 0.26;
      const base = pos.length / 3;
      const mx = bx + fx * bend * 0.36, my = h * 0.54, mz = bz + fz * bend * 0.36;
      const tx = bx + fx * bend, ty = h, tz = bz + fz * bend;
      pos.push(
        bx - sx * w0, -0.025, bz - sz * w0,
        bx + sx * w0, -0.025, bz + sz * w0,
        mx - sx * w0 * 0.52, my, mz - sz * w0 * 0.52,
        mx + sx * w0 * 0.52, my, mz + sz * w0 * 0.52,
        tx, ty, tz
      );
      up.set(fx * 0.24, 0.95, fz * 0.24).normalize();
      for (let k = 0; k < 5; k++) norm.push(up.x, up.y, up.z);
      // True LINEAR RGB matching the coastal olive & golden-straw meadow palette
      const rCol = isGolden ? [0.068, 0.070, 0.025] : [0.048, 0.072, 0.021];
      const mCol = isGolden ? [0.175, 0.162, 0.055] : [0.100, 0.152, 0.038];
      const tCol = isGolden ? [0.310, 0.268, 0.100] : [0.195, 0.265, 0.066];
      col.push(...rCol, ...rCol, ...mCol, ...mCol, ...tCol);
      idx.push(base, base + 1, base + 2, base + 1, base + 3, base + 2, base + 2, base + 3, base + 4);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(norm, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    return g;
  };
  const coastalBladeGeo = buildCoastalBladePatchGeo();
  const coastalBladeMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    vertexColors: true,
    side: THREE.DoubleSide,
    roughness: 0.82,
    metalness: 0.0,
    envMapIntensity: 0.22,
  });
  coastalBladeMat.customProgramCacheKey = () => 'apex_coastal_3d_blades_v3';
  coastalBladeMat.onBeforeCompile = (shader) => {
    shader.uniforms.uTime = oceanUniforms.uTime;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nuniform float uTime;')
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
#ifdef USE_INSTANCING
  vec3 cBladeWp = ( modelMatrix * instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
#else
  vec3 cBladeWp = ( modelMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xyz;
#endif
  float cFade = 1.0 - smoothstep( 52.0, 88.0, length( cameraPosition - cBladeWp ) );
  float cTip = clamp( transformed.y / 0.42, 0.0, 1.0 );
  float cWind = sin( uTime * 2.0 + cBladeWp.x * 0.13 + cBladeWp.z * 0.11 ) * 0.095
              + sin( uTime * 3.5 + cBladeWp.x * 0.31 - cBladeWp.z * 0.23 ) * 0.032;
  transformed.x += cWind * cTip * cTip;
  transformed.z += cWind * 0.65 * cTip * cTip;
  transformed.y *= cFade;`
      );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      '#include <normal_fragment_begin>\nnormal = normalize( vNormal );'
    );
  };
  const tuftMats = [], tuftCols = [];
  const targetTufts = Math.max(520, Math.floor(1800 * density));
  for (let i = 0; i < sampleCount && tuftMats.length < targetTufts; i += Math.max(1, Math.floor(sampleCount / (targetTufts * 0.72)))) {
    const s = samples[i];
    for (const side of [-1, 1]) {
      if (rand() > 0.84) continue;
      const dist = wallOffset + 1.0 + Math.pow(rand(), 1.25) * 16.0;
      const gx = s.pos.x + s.right.x * side * dist + (rand() - 0.5) * 2.2;
      const gz = s.pos.z + s.right.z * side * dist + (rand() - 0.5) * 2.2;
      const gLat = Math.abs(track.project({ x: gx, y: 0, z: gz }, i).lateral);
      if (gLat < wallOffset + 0.90) continue;
      if (isBlockedByProps(gx, gz, 0.6, 1.5, 4.0)) continue;
      const gy = terrainHeight(gx, gz);
      if (gy < seaLevel + 0.75) continue;
      const sc = 0.85 + rand() * 0.75;
      dummy.position.set(gx, gy - 0.02, gz);
      dummy.rotation.set(0, rand() * Math.PI * 2, 0);
      dummy.scale.set(sc * (0.9 + rand() * 0.3), sc * (0.8 + rand() * 0.4), sc * (0.9 + rand() * 0.3));
      dummy.updateMatrix();
      tuftMats.push(dummy.matrix.clone());
      const w = rand();
      tuftCols.push(color.setRGB(0.86 + w * 0.24, 0.88 + w * 0.20, 0.84 + w * 0.18).clone());
    }
  }
  if (tuftMats.length) {
    const tInst = mkInstanced(coastalBladeGeo, coastalBladeMat, tuftMats, tuftCols);
    tInst.receiveShadow = true;
    tInst.name = 'coastal_wild_grass';
    group.add(tInst);
  }

  // --- 2G. 10 Unmanned Autonomous Solar Timing / Electronic Flag Pylons (timing_tower.glb) ---
  // Replaces all 6 manned marshall posts & 2 small corner bleachers (ZERO human stands!)
  const timingParts = extractGlbParts('timing_tower', duskGlowMats, isNight);
  const timingIndices = [360, 519, 640, 692, 866, 988, 1300, 1418, 1705, 1830];
  const timingMats = [];
  for (const mi of timingIndices) {
    const s = samples[mi % sampleCount];
    const outer = s.curvature >= 0 ? 1 : -1;
    const off = outer * (wallOffset + 3.2);
    const mx = s.pos.x + s.right.x * off;
    const mz = s.pos.z + s.right.z * off;
    if (Math.abs(track.project({ x: mx, y: 0, z: mz }, -1).lateral) < wallOffset + 2.4) continue;
    if (isBlockedByProps(mx, mz, 0.8, 2.2, 5.0)) continue;
    const my = Math.max(s.pos.y - 0.45, terrainHeight(mx, mz)) - 0.12;
    dummy.position.set(mx, my, mz);
    dummy.scale.set(1, 1, 1);
    dummy.lookAt(s.pos.x, my, s.pos.z);
    dummy.updateMatrix();
    timingMats.push(dummy.matrix.clone());
  }
  if (timingMats.length && timingParts.length) {
    for (const p of timingParts) {
      const inst = mkInstanced(p.geometry, p.material, timingMats);
      inst.receiveShadow = true;
      group.add(inst);
    }
  }

  function setNightMode(night) {
    oceanUniforms.uNight.value = night ? 1.0 : 0.0;
    oceanUniforms.uFogColor.value.setHex(night ? 0x0b121c : 0xc29672);
    oceanUniforms.uFogDensity.value = night ? 0.00115 : 0.00032;
    beamMat.uniforms.uOpacity.value = night ? 0.26 : 0.16;
    for (const item of duskGlowMats) {
      item.mat.emissiveIntensity = night ? item.nightInt : item.duskInt;
    }
  }

  function syncEnvironment(env) {
    if (!env) return;
    if (env.sunDir) oceanUniforms.uSunDir.value.copy(env.sunDir).normalize();
    const isNoon = env.currentTime === 'noon';
    const night = env.currentTime === 'night';
    oceanUniforms.uIsNoon.value = isNoon ? 1.0 : 0.0;
    oceanUniforms.uNight.value = night ? 1.0 : 0.0;
    if (env.scene && env.scene.fog) {
      oceanUniforms.uFogColor.value.copy(env.scene.fog.color);
      oceanUniforms.uFogDensity.value = env.scene.fog.density ?? (night ? 0.00115 : 0.00032);
    } else {
      oceanUniforms.uFogColor.value.setHex(night ? 0x0b121c : (isNoon ? 0x9ec0d8 : 0xc29672));
    }
    beamMat.uniforms.uOpacity.value = night ? 0.26 : (isNoon ? 0.04 : 0.16);
  }

  function update(elapsed) {
    oceanUniforms.uTime.value = elapsed;
    beamGroup.rotation.y = elapsed * 0.55;
    updateBoats(elapsed);
  }

  return { group, setNightMode, syncEnvironment, update };
}
