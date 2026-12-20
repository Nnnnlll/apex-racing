import * as THREE from 'three';

export function buildTerrainMesh(trackData, textures) {
  const { bounds, terrainHeight, def } = trackData;
  const geo = new THREE.PlaneGeometry(3000, 3000, 96, 96).rotateX(-Math.PI / 2);
  const cx = bounds.center.x, cz = bounds.center.z;
  const pos = geo.attributes.position;

  for (let i = 0; i < pos.count; i++) {
    const wx = pos.getX(i) + cx;
    const wz = pos.getZ(i) + cz;
    pos.setXYZ(i, wx, terrainHeight(wx, wz), wz);
  }
  geo.computeVertexNormals();

  const norms = geo.attributes.normal;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color(), rock = new THREE.Color('#6b737b'), snow = new THREE.Color('#eef2f6');

  for (let i = 0; i < pos.count; i++) {
    const wx = pos.getX(i), h = pos.getY(i), wz = pos.getZ(i);
    const ny = Math.max(0, Math.min(1, norms.getY(i)));
    const steep = Math.max(0, Math.min(1, (0.86 - ny) * 3.5));

    if (def.theme === 'alpine') {
      c.set(h > 38 ? '#5e7350' : '#4a693b');
      if (h > 64) c.lerp(rock, Math.min(1, (h - 64) / 24));
      c.lerp(rock, steep * 0.65);
      if (h > 96) c.lerp(snow, Math.min(1, (h - 96) / 18) * (0.4 + 0.6 * ny));
    } else if (def.theme === 'coastal') {
      c.set(h < -0.7 ? '#baa57e' : h < 2.2 ? '#879e5c' : '#567542');
      if (h > 4) c.lerp(rock, steep * 0.45);
    } else {
      c.set('#30343a');
    }

    const v = 0.92 + 0.16 * Math.sin(wx * 0.031) * Math.cos(wz * 0.027);
    colors[i * 3] = Math.min(1, c.r * v);
    colors[i * 3 + 1] = Math.min(1, c.g * v);
    colors[i * 3 + 2] = Math.min(1, c.b * v);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  let mat;
  if (def.theme === 'city') {
    const map = textures.asphaltColor.clone();
    map.needsUpdate = true; map.wrapS = map.wrapT = THREE.RepeatWrapping; map.repeat.set(60, 60);
    mat = new THREE.MeshStandardMaterial({ color: 0x3b3f45, map, roughness: 0.78, metalness: 0.08, vertexColors: true });
  } else {
    const grassMap = textures.grassColor.clone();
    grassMap.needsUpdate = true; grassMap.wrapS = grassMap.wrapT = THREE.RepeatWrapping; grassMap.repeat.set(90, 90);
    mat = new THREE.MeshStandardMaterial({ map: grassMap, vertexColors: true, roughness: 0.96, metalness: 0.0 });
  }

  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'terrain';
  return mesh;
}
