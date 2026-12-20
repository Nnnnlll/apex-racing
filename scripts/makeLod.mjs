import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { MeshoptSimplifier } from 'three/addons/libs/meshopt_simplifier.module.js';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const INPUT_GLB = path.join(PROJECT_ROOT, 'public/models/ferrari.glb');
const OUTPUT_GLB = path.join(PROJECT_ROOT, 'public/models/ferrari_lod.glb');
const DRACO_DIR = path.join(PROJECT_ROOT, 'public/draco');

async function initDraco() {
  const require = createRequire(import.meta.url);
  const wrapperCode = fs.readFileSync(path.join(DRACO_DIR, 'draco_wasm_wrapper.js'), 'utf8');
  const wasmBinary = fs.readFileSync(path.join(DRACO_DIR, 'draco_decoder.wasm'));
  const mod = { exports: {} };
  vm.runInNewContext(wrapperCode, {
    module: mod, exports: mod.exports, require, __dirname: DRACO_DIR,
    WebAssembly, console, process, Buffer, Uint8Array, Int8Array, Uint16Array,
    Int16Array, Uint32Array, Int32Array, Float32Array, Float64Array,
    ArrayBuffer, DataView, Math, TextDecoder, TextEncoder, performance,
    setTimeout, clearTimeout,
  });
  return mod.exports({ wasmBinary });
}

function parseGlb(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.readUInt32LE(0) !== 0x46546c67) throw new Error(`Invalid GLB magic in ${filePath}`);
  const jsonLen = buf.readUInt32LE(12);
  const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const binOff = 20 + jsonLen;
  const binLen = buf.readUInt32LE(binOff);
  return { gltf, binBuf: buf.subarray(binOff + 8, binOff + 8 + binLen) };
}

function decodeDracoPrimitive(draco, decoder, gltf, binBuf, prim) {
  const ext = prim.extensions?.KHR_draco_mesh_compression;
  if (!ext) throw new Error('Expected KHR_draco_mesh_compression primitive');
  const bv = gltf.bufferViews[ext.bufferView];
  const off = bv.byteOffset || 0;
  const slice = binBuf.subarray(off, off + bv.byteLength);

  const dbuf = new draco.DecoderBuffer();
  dbuf.Init(new Int8Array(slice.buffer, slice.byteOffset, slice.byteLength), slice.byteLength);
  const dmesh = new draco.Mesh();
  const status = decoder.DecodeBufferToMesh(dbuf, dmesh);
  if (!status.ok()) {
    draco.destroy(dmesh);
    draco.destroy(dbuf);
    throw new Error(`Draco decode failed: ${status.error_msg()}`);
  }

  const nVerts = dmesh.num_points();
  const nFaces = dmesh.num_faces();
  const posAttr = decoder.GetAttributeByUniqueId(dmesh, ext.attributes.POSITION);
  const posArr = new draco.DracoFloat32Array();
  decoder.GetAttributeFloatForAllPoints(dmesh, posAttr, posArr);
  const positions = new Float32Array(nVerts * 3);
  for (let i = 0; i < nVerts * 3; i++) positions[i] = posArr.GetValue(i);

  const indices = new Uint32Array(nFaces * 3);
  const ia = new draco.DracoInt32Array();
  for (let f = 0; f < nFaces; f++) {
    decoder.GetFaceFromMesh(dmesh, f, ia);
    indices[f * 3] = ia.GetValue(0);
    indices[f * 3 + 1] = ia.GetValue(1);
    indices[f * 3 + 2] = ia.GetValue(2);
  }
  draco.destroy(ia);
  draco.destroy(posArr);
  draco.destroy(dmesh);
  draco.destroy(dbuf);
  return { positions, indices };
}

function nodeLocalMatrix(node) {
  const m = new THREE.Matrix4();
  if (node.matrix) return m.fromArray(node.matrix);
  const t = node.translation ? new THREE.Vector3(...node.translation) : new THREE.Vector3();
  const q = node.rotation ? new THREE.Quaternion(...node.rotation) : new THREE.Quaternion();
  const s = node.scale ? new THREE.Vector3(...node.scale) : new THREE.Vector3(1, 1, 1);
  return m.compose(t, q, s);
}

function applyMatrixToPositions(positions, matrix) {
  const out = new Float32Array(positions.length);
  const v = new THREE.Vector3();
  for (let i = 0; i < positions.length; i += 3) {
    v.set(positions[i], positions[i + 1], positions[i + 2]).applyMatrix4(matrix);
    out[i] = v.x; out[i + 1] = v.y; out[i + 2] = v.z;
  }
  return out;
}

function weldPositions(positions, indices, tolerance = 1e-3) {
  const inv = 1 / tolerance;
  const map = new Map();
  const outPos = [];
  const remap = new Uint32Array(positions.length / 3);
  for (let i = 0; i < positions.length / 3; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const key = `${Math.round(x * inv)},${Math.round(y * inv)},${Math.round(z * inv)}`;
    let idx = map.get(key);
    if (idx === undefined) {
      idx = outPos.length / 3;
      map.set(key, idx);
      outPos.push(x, y, z);
    }
    remap[i] = idx;
  }
  const outIdx = [];
  for (let i = 0; i < indices.length; i += 3) {
    const a = remap[indices[i]], b = remap[indices[i + 1]], c = remap[indices[i + 2]];
    if (a !== b && b !== c && a !== c) outIdx.push(a, b, c);
  }
  return { positions: new Float32Array(outPos), indices: new Uint32Array(outIdx) };
}

function compactIndexedMesh(positions, indices) {
  const [remap, uniqueVerts] = MeshoptSimplifier.compactMesh(indices);
  const newPos = new Float32Array(uniqueVerts * 3);
  for (let i = 0; i < positions.length / 3; i++) {
    const dst = remap[i];
    if (dst !== 0xffffffff && dst < uniqueVerts) {
      newPos[dst * 3] = positions[i * 3];
      newPos[dst * 3 + 1] = positions[i * 3 + 1];
      newPos[dst * 3 + 2] = positions[i * 3 + 2];
    }
  }
  return { positions: newPos, indices };
}

function reindexPosNormal(posArr, normArr) {
  const n = posArr.length / 3;
  const map = new Map();
  const outPos = [], outNorm = [];
  const outIdx = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    const px = posArr[i * 3], py = posArr[i * 3 + 1], pz = posArr[i * 3 + 2];
    let nx = normArr[i * 3], ny = normArr[i * 3 + 1], nz = normArr[i * 3 + 2];
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-6) { nx /= len; ny /= len; nz /= len; } else { nx = 0; ny = 1; nz = 0; }
    const key =
      `${Math.round(px * 1e4)},${Math.round(py * 1e4)},${Math.round(pz * 1e4)}|` +
      `${Math.round(nx * 1e3)},${Math.round(ny * 1e3)},${Math.round(nz * 1e3)}`;
    let idx = map.get(key);
    if (idx === undefined) {
      idx = outPos.length / 3;
      map.set(key, idx);
      outPos.push(px, py, pz);
      outNorm.push(nx, ny, nz);
    }
    outIdx[i] = idx;
  }
  return { positions: new Float32Array(outPos), normals: new Float32Array(outNorm), indices: outIdx };
}

function simplifyMesh(rawPositions, rawIndices, targetTris, { weldTol = 1e-3, maxError = 0.15, creaseDeg = 38, color = null } = {}) {
  const welded = weldPositions(rawPositions, rawIndices, weldTol);
  const targetIdx = Math.max(12, Math.min(welded.indices.length, Math.floor(targetTris) * 3));
  let simplifiedIdx = welded.indices;
  let error = 0;
  if (targetIdx < welded.indices.length) {
    [simplifiedIdx, error] = MeshoptSimplifier.simplify(welded.indices, welded.positions, 3, targetIdx, maxError);
  }
  const compacted = compactIndexedMesh(welded.positions, new Uint32Array(simplifiedIdx));
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(compacted.positions, 3));
  geo.setIndex(new THREE.BufferAttribute(compacted.indices, 1));
  const creased = toCreasedNormals(geo, THREE.MathUtils.degToRad(creaseDeg));
  geo.dispose();
  const indexed = reindexPosNormal(creased.getAttribute('position').array, creased.getAttribute('normal').array);
  creased.dispose();
  let colors = null;
  if (color) {
    const n = indexed.positions.length / 3;
    colors = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      colors[i * 3] = color[0];
      colors[i * 3 + 1] = color[1];
      colors[i * 3 + 2] = color[2];
    }
  }
  return { ...indexed, colors, error };
}

function mergeProcessedMeshes(parts) {
  let totalVerts = 0, totalIdx = 0;
  const hasColors = parts.some((p) => p.colors);
  for (const p of parts) {
    totalVerts += p.positions.length / 3;
    totalIdx += p.indices.length;
  }
  const positions = new Float32Array(totalVerts * 3);
  const normals = new Float32Array(totalVerts * 3);
  const colors = hasColors ? new Float32Array(totalVerts * 3) : null;
  const indices = new Uint32Array(totalIdx);

  let vOff = 0, iOff = 0;
  for (const p of parts) {
    const nv = p.positions.length / 3;
    positions.set(p.positions, vOff * 3);
    normals.set(p.normals, vOff * 3);
    if (colors) {
      if (p.colors) colors.set(p.colors, vOff * 3);
      else colors.fill(1.0, vOff * 3, (vOff + nv) * 3);
    }
    for (let k = 0; k < p.indices.length; k++) indices[iOff + k] = p.indices[k] + vOff;
    vOff += nv;
    iOff += p.indices.length;
  }
  return { positions, normals, colors, indices };
}

function buildGlb({ nodes, rootNodes, meshes, materials }) {
  const binChunks = [];
  let byteOffset = 0;
  const bufferViews = [];
  const accessors = [];
  const pad4 = (n) => (n + 3) & ~3;

  function pushTypedArray(typedArr, target) {
    const aligned = pad4(byteOffset);
    if (aligned > byteOffset) {
      binChunks.push(Buffer.alloc(aligned - byteOffset));
      byteOffset = aligned;
    }
    const buf = Buffer.from(typedArr.buffer, typedArr.byteOffset, typedArr.byteLength);
    const bvIdx = bufferViews.length;
    bufferViews.push({ buffer: 0, byteOffset, byteLength: buf.byteLength, ...(target ? { target } : {}) });
    binChunks.push(buf);
    byteOffset += buf.byteLength;
    return bvIdx;
  }

  const gltfMeshes = meshes.map((m) => {
    const vertCount = m.positions.length / 3;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < vertCount; i++) {
      for (let k = 0; k < 3; k++) {
        const v = m.positions[i * 3 + k];
        if (v < min[k]) min[k] = v;
        if (v > max[k]) max[k] = v;
      }
    }
    const posAcc = accessors.length;
    accessors.push({ bufferView: pushTypedArray(m.positions, 34962), componentType: 5126, count: vertCount, type: 'VEC3', min, max });
    const normAcc = accessors.length;
    accessors.push({ bufferView: pushTypedArray(m.normals, 34962), componentType: 5126, count: vertCount, type: 'VEC3' });

    const attributes = { POSITION: posAcc, NORMAL: normAcc };
    if (m.colors) {
      const colAcc = accessors.length;
      accessors.push({ bufferView: pushTypedArray(m.colors, 34962), componentType: 5126, count: vertCount, type: 'VEC3' });
      attributes.COLOR_0 = colAcc;
    }

    const useU16 = vertCount <= 65535;
    const idxArr = useU16 ? new Uint16Array(m.indices) : new Uint32Array(m.indices);
    const idxAcc = accessors.length;
    accessors.push({ bufferView: pushTypedArray(idxArr, 34963), componentType: useU16 ? 5123 : 5125, count: idxArr.length, type: 'SCALAR' });

    return { name: m.name, primitives: [{ attributes, indices: idxAcc, material: m.material }] };
  });

  const binAligned = pad4(byteOffset);
  if (binAligned > byteOffset) {
    binChunks.push(Buffer.alloc(binAligned - byteOffset));
    byteOffset = binAligned;
  }
  const binBuffer = Buffer.concat(binChunks);

  const gltfJson = {
    asset: { version: '2.0', generator: 'apex-racing makeLod.mjs v2 (MeshoptSimplifier)' },
    scene: 0,
    scenes: [{ name: 'Scene', nodes: rootNodes }],
    nodes, meshes: gltfMeshes, materials, bufferViews, accessors,
    buffers: [{ byteLength: binBuffer.byteLength }],
  };

  let jsonBytes = Buffer.from(JSON.stringify(gltfJson), 'utf8');
  const jsonAligned = pad4(jsonBytes.byteLength);
  if (jsonAligned > jsonBytes.byteLength) {
    jsonBytes = Buffer.concat([jsonBytes, Buffer.alloc(jsonAligned - jsonBytes.byteLength, 0x20)]);
  }

  const totalLen = 12 + 8 + jsonBytes.byteLength + 8 + binBuffer.byteLength;
  const out = Buffer.alloc(totalLen);
  let p = 0;
  out.writeUInt32LE(0x46546c67, p); p += 4;
  out.writeUInt32LE(2, p); p += 4;
  out.writeUInt32LE(totalLen, p); p += 4;
  out.writeUInt32LE(jsonBytes.byteLength, p); p += 4;
  out.writeUInt32LE(0x4e4f534a, p); p += 4;
  jsonBytes.copy(out, p); p += jsonBytes.byteLength;
  out.writeUInt32LE(binBuffer.byteLength, p); p += 4;
  out.writeUInt32LE(0x004e4942, p); p += 4;
  binBuffer.copy(out, p);
  return out;
}

function copyTransform(srcNode) {
  const out = {};
  if (srcNode.translation) out.translation = [...srcNode.translation];
  if (srcNode.rotation) out.rotation = [...srcNode.rotation];
  if (srcNode.scale) out.scale = [...srcNode.scale];
  if (srcNode.matrix) out.matrix = [...srcNode.matrix];
  return out;
}

async function main() {
  await MeshoptSimplifier.ready;
  const draco = await initDraco();
  const decoder = new draco.Decoder();
  const { gltf, binBuf } = parseGlb(INPUT_GLB);

  const findNodeIndex = (name, parentIdx = null) => {
    if (parentIdx !== null) {
      for (const ci of gltf.nodes[parentIdx].children || []) {
        if (gltf.nodes[ci].name === name) return ci;
      }
      return -1;
    }
    return gltf.nodes.findIndex((n) => n.name === name);
  };

  function decodeAndSimplifyChild(nodeIdx, targetTris, opts = {}, bakeLocalTransform = true) {
    const node = gltf.nodes[nodeIdx];
    const prim = gltf.meshes[node.mesh].primitives[0];
    const raw = decodeDracoPrimitive(draco, decoder, gltf, binBuf, prim);
    const positions = bakeLocalTransform ? applyMatrixToPositions(raw.positions, nodeLocalMatrix(node)) : raw.positions;
    return simplifyMesh(positions, raw.indices, targetTris, opts);
  }

  const materials = [
    { name: 'Body_Color', pbrMetallicRoughness: { baseColorFactor: [0.68, 0.03, 0.04, 1], metallicFactor: 0.75, roughnessFactor: 0.28 } },
    { name: 'Glass_Gray', alphaMode: 'BLEND', pbrMetallicRoughness: { baseColorFactor: [0.06, 0.09, 0.16, 0.48], metallicFactor: 0.3, roughnessFactor: 0.08 } },
    { name: 'Trim_Alloy', pbrMetallicRoughness: { baseColorFactor: [0.85, 0.87, 0.9, 1], metallicFactor: 0.9, roughnessFactor: 0.24 } },
    { name: 'Chassis_Dark', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0.12, roughnessFactor: 0.74 } },
    { name: 'Wheel_VC', pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0.58, roughnessFactor: 0.42 } },
  ];
  const MAT = { BODY: 0, GLASS: 1, TRIM: 2, CHASSIS: 3, WHEEL: 4 };

  const outNodes = [];
  const outMeshes = [];
  const pushMesh = (name, data, material) => {
    const idx = outMeshes.length;
    outMeshes.push({ name, ...data, material });
    return idx;
  };
  const pushNode = (nodeObj) => {
    const idx = outNodes.length;
    outNodes.push(nodeObj);
    return idx;
  };

  // --- 1. MAIN CHASSIS GROUP (4 meshes: body, glass, trim, chassis_dark) ---
  const srcMainIdx = findNodeIndex('main');
  const mainChildren = [];

  // 1a. body (~4.4k tris — razor-sharp Ferrari 458 silhouette)
  const bodyData = decodeAndSimplifyChild(findNodeIndex('body', srcMainIdx), 4400, { weldTol: 1e-3, maxError: 0.08, creaseDeg: 36 });
  mainChildren.push(pushNode({ name: 'body', mesh: pushMesh('body', bodyData, MAT.BODY) }));

  // 1b. glass (+ headlight lens 'lights')
  const glassParts = [
    decodeAndSimplifyChild(findNodeIndex('glass', srcMainIdx), 360, { weldTol: 1e-3, maxError: 0.1, creaseDeg: 40 }),
    decodeAndSimplifyChild(findNodeIndex('lights', srcMainIdx), 70, { weldTol: 1.5e-3, maxError: 0.12, creaseDeg: 40 }),
  ];
  mainChildren.push(pushNode({ name: 'glass', mesh: pushMesh('glass', mergeProcessedMeshes(glassParts), MAT.GLASS) }));

  // 1c. trim (trim + chrome + metal exhaust/badges merged into 1 shiny alloy mesh)
  const trimSpecs = [['trim', 240], ['chrome', 260], ['metal', 140]];
  const trimParts = trimSpecs
    .map(([n, t]) => { const ci = findNodeIndex(n, srcMainIdx); return ci >= 0 ? decodeAndSimplifyChild(ci, t, { weldTol: 1.2e-3, maxError: 0.14, creaseDeg: 38 }) : null; })
    .filter(Boolean);
  mainChildren.push(pushNode({ name: 'trim', mesh: pushMesh('trim', mergeProcessedMeshes(trimParts), MAT.TRIM) }));

  // 1d. chassis_dark (ALL non-wheel dark exterior + interior + taillight housings in ONE vertex-colored mesh)
  const chassisSpecs = [
    ['plastic_gray', 420, [0.022, 0.025, 0.032]],
    ['grills', 140, [0.018, 0.020, 0.026]],
    ['wipers', 60, [0.016, 0.018, 0.022]],
    ['carbon_fibre_trim', 160, [0.028, 0.030, 0.036]],
    ['carbon fibre', 60, [0.028, 0.030, 0.036]],
    ['interior_light', 360, [0.055, 0.050, 0.052]],
    ['leather', 260, [0.036, 0.036, 0.042]],
    ['interior_dark', 220, [0.024, 0.026, 0.032]],
    ['carpet', 60, [0.020, 0.020, 0.024]],
    ['lights_red', 180, [0.58, 0.02, 0.02]],
    ['leds', 60, [0.65, 0.03, 0.03]],
  ];
  const chassisParts = chassisSpecs
    .map(([n, t, color]) => {
      const ci = findNodeIndex(n, srcMainIdx);
      return ci >= 0 ? decodeAndSimplifyChild(ci, t, { weldTol: 1.8e-3, maxError: 0.18, creaseDeg: 44, color }) : null;
    })
    .filter(Boolean);
  mainChildren.push(pushNode({ name: 'chassis_dark', mesh: pushMesh('chassis_dark', mergeProcessedMeshes(chassisParts), MAT.CHASSIS) }));

  const outMainIdx = pushNode({ name: 'main', ...copyTransform(gltf.nodes[srcMainIdx]), children: mainChildren });

  // --- 2. FOUR WHEELS (1 vertex-colored mesh per wheel named rim_* -> 4 meshes total!) ---
  const wheelGroupOutIndices = [];
  for (const wn of ['wheel_rr', 'wheel_rl', 'wheel_fl', 'wheel_fr']) {
    const srcWIdx = findNodeIndex(wn);
    const rimName = wn.replace('wheel', 'rim');
    const tireData = decodeAndSimplifyChild(findNodeIndex('tire', srcWIdx), 260, {
      weldTol: 1.2e-3, maxError: 0.12, creaseDeg: 42, color: [0.013, 0.015, 0.019],
    });
    const rimData = decodeAndSimplifyChild(findNodeIndex(rimName, srcWIdx), 300, {
      weldTol: 1.2e-3, maxError: 0.14, creaseDeg: 38, color: [0.84, 0.87, 0.91],
    });
    const barrelData = decodeAndSimplifyChild(findNodeIndex('wheel', srcWIdx), 150, {
      weldTol: 1.8e-3, maxError: 0.18, creaseDeg: 42, color: [0.16, 0.18, 0.21],
    });
    const mergedWheel = mergeProcessedMeshes([tireData, rimData, barrelData]);
    wheelGroupOutIndices.push(
      pushNode({
        name: wn,
        ...copyTransform(gltf.nodes[srcWIdx]),
        children: [pushNode({ name: rimName, mesh: pushMesh(rimName, mergedWheel, MAT.WHEEL) })],
      })
    );
  }

  // --- 3. STEERING WHEEL (1 mesh) ---
  const srcSwIdx = findNodeIndex('steering_wheel');
  const swParts = [['steering_leather', 100], ['steering_carbon', 50], ['steering_column', 40]]
    .map(([n, t]) => {
      const ci = findNodeIndex(n, srcSwIdx);
      return ci >= 0 ? decodeAndSimplifyChild(ci, t, { weldTol: 1.8e-3, maxError: 0.2, creaseDeg: 45, color: [0.03, 0.032, 0.038] }) : null;
    })
    .filter(Boolean);
  const outSwIdx = pushNode({
    name: 'steering_wheel',
    ...copyTransform(gltf.nodes[srcSwIdx]),
    children: [pushNode({ name: 'steering_rim', mesh: pushMesh('steering_rim', mergeProcessedMeshes(swParts), MAT.CHASSIS) })],
  });

  // --- 4. ROOT NODE ---
  const srcRootIdx = findNodeIndex('RootNode');
  const outRootIdx = pushNode({
    name: 'RootNode',
    ...copyTransform(gltf.nodes[srcRootIdx]),
    children: [outMainIdx, ...wheelGroupOutIndices, outSwIdx],
  });

  const glbBytes = buildGlb({ nodes: outNodes, rootNodes: [outRootIdx], meshes: outMeshes, materials });
  fs.writeFileSync(OUTPUT_GLB, glbBytes);
  draco.destroy(decoder);

  // --- 5. VERIFY WITH THREE.JS GLTFLoader ---
  const loader = new GLTFLoader();
  const ab = glbBytes.buffer.slice(glbBytes.byteOffset, glbBytes.byteOffset + glbBytes.byteLength);
  const loaded = await new Promise((resolve, reject) => loader.parse(ab, '', resolve, reject));
  const model = loaded.scene;
  model.updateMatrixWorld(true);

  let totalTris = 0, totalVerts = 0, meshCount = 0;
  console.log('\n=== Generated public/models/ferrari_lod.glb (v2) ===');
  model.traverse((obj) => {
    if (!obj.isMesh) return;
    meshCount++;
    const g = obj.geometry;
    const tris = g.index ? g.index.count / 3 : g.attributes.position.count / 3;
    const verts = g.attributes.position.count;
    totalTris += tris;
    totalVerts += verts;
    console.log(`  ${obj.name.padEnd(18)} verts: ${String(verts).padStart(5)}  tris: ${String(tris).padStart(5)}  mat: ${obj.material?.name}`);
  });

  const box = new THREE.Box3().setFromObject(model);
  const size = new THREE.Vector3();
  box.getSize(size);
  console.log(`\nTotal meshes: ${meshCount} (original: 51, target <= 9)`);
  console.log(`Total tris:   ${totalTris} (original: 358858 -> ${(358858 / totalTris).toFixed(1)}x reduction)`);
  console.log(`Total verts:  ${totalVerts}`);
  console.log(`File size:    ${(glbBytes.byteLength / 1024).toFixed(1)} KB`);
  console.log(`Bounds size:  [${size.toArray().map((v) => v.toFixed(3)).join(', ')}]`);

  const requiredNames = [
    'body', 'trim', 'glass', 'steering_wheel',
    'wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr',
    'rim_fl', 'rim_fr', 'rim_rl', 'rim_rr',
  ];
  for (const req of requiredNames) {
    if (!model.getObjectByName(req)) throw new Error(`Missing required node in LOD GLB: ${req}`);
  }
  for (const wn of ['wheel_fl', 'wheel_fr', 'wheel_rl', 'wheel_rr']) {
    const wObj = model.getObjectByName(wn);
    const wp = new THREE.Vector3();
    wObj.getWorldPosition(wp);
    const wBox = new THREE.Box3().setFromObject(wObj);
    const wSize = new THREE.Vector3();
    wBox.getSize(wSize);
    console.log(`  ${wn}: pos=[${wp.toArray().map((v) => v.toFixed(3)).join(', ')}]  diam=[${wSize.y.toFixed(3)}, ${wSize.z.toFixed(3)}]  minY=${wBox.min.y.toFixed(4)}`);
  }

  if (meshCount > 9) throw new Error(`Mesh count ${meshCount} exceeds <= 9 target`);
  if (totalTris < 8500 || totalTris > 11500) throw new Error(`LOD tri count ${totalTris} outside 8.5k-11.5k target`);
  console.log('\nLOD v2 VERIFICATION PASSED!');
}

main().catch((err) => { console.error(err); process.exit(1); });
