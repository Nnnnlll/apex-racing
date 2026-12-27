import * as THREE from 'three';

export function createGrassSurfaceMaterial(textures, { hasSeam = false, gravelTintHex = 0xd8d0c0 } = {}) {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.grassColor,
    normalMap: textures.grassNormal,
    roughnessMap: textures.grassRoughness,
    normalScale: new THREE.Vector2(0.82, 0.82),
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.24,
    vertexColors: true,
  });
  const gravelTint = new THREE.Color(gravelTintHex);
  mat.customProgramCacheKey = () => (hasSeam ? 'apex_grass_pbr_seam_v1' : 'apex_grass_pbr_macro_v1');
  mat.onBeforeCompile = (shader) => {
    if (hasSeam) {
      shader.uniforms.uGravelMap = { value: textures.gravelColor };
      shader.uniforms.uGravelNormal = { value: textures.gravelNormal };
      shader.uniforms.uGravelTint = { value: gravelTint };
    }

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vApexWorldPos;
varying float vApexCamDist;
${hasSeam ? 'attribute float aSeam;\nvarying float vApexSeam;' : ''}`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vec4 apexWp = modelMatrix * vec4( transformed, 1.0 );
vApexWorldPos = apexWp.xyz;
vApexCamDist = length( cameraPosition - apexWp.xyz );
${hasSeam ? 'vApexSeam = aSeam;' : ''}`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vApexWorldPos;
varying float vApexCamDist;
const mat2 kGrassRot = mat2( 0.80, -0.60, 0.60, 0.80 );
const mat2 kGrassRotInv = mat2( 0.80, 0.60, -0.60, 0.80 );
${hasSeam ? `varying float vApexSeam;
uniform sampler2D uGravelMap;
uniform sampler2D uGravelNormal;
uniform vec3 uGravelTint;
float apexHash2( vec2 p ) {
  p = fract( p * vec2( 123.34, 456.21 ) );
  p += dot( p, p + 45.32 );
  return fract( p.x * p.y );
}
float apexNoise2( vec2 p ) {
  vec2 i = floor( p ), f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix(
    mix( apexHash2( i ), apexHash2( i + vec2( 1.0, 0.0 ) ) , f.x ),
    mix( apexHash2( i + vec2( 0.0, 1.0 ) ), apexHash2( i + vec2( 1.0, 1.0 ) ), f.x ),
    f.y
  );
}
float apexComputeSeam() {
  if ( vApexSeam <= 0.001 ) return 0.0;
  float n = apexNoise2( vApexWorldPos.xz * 0.72 ) * 0.64
          + apexNoise2( vApexWorldPos.xz * 1.95 + vec2( 4.3, 1.7 ) ) * 0.36;
  float jitter = ( n - 0.5 ) * 0.76 * sin( clamp( vApexSeam, 0.0, 1.0 ) * 3.14159265 );
  return smoothstep( 0.16, 0.68, vApexSeam + jitter );
}` : ''}`
      )
      .replace(
        '#include <map_fragment>',
        `float apexFarMix = smoothstep( 25.0, 80.0, vApexCamDist );
#ifdef USE_MAP
  vec4 nearGrass = texture2D( map, vMapUv );
  vec2 farGrassUv = kGrassRot * ( vMapUv * 0.21 ) + vec2( 0.19, 0.63 );
  vec4 farGrass = texture2D( map, farGrassUv );
  float farLuma = dot( farGrass.rgb, vec3( 0.3333 ) );
  vec3 antiTiledGrass = mix( nearGrass.rgb, farGrass.rgb, 0.54 ) * clamp( 1.0 + ( farLuma - 0.146 ) * 0.85, 0.86, 1.14 );
  vec4 sampledDiffuseColor = vec4( mix( nearGrass.rgb, antiTiledGrass, apexFarMix ), nearGrass.a );
  diffuseColor *= sampledDiffuseColor;
#endif`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
${hasSeam ? `float apexSeamMix = apexComputeSeam();
if ( apexSeamMix > 0.001 ) {
  vec3 gravelSample = texture2D( uGravelMap, vApexWorldPos.xz / 3.5 ).rgb * uGravelTint;
  float dirtFringe = apexSeamMix * ( 1.0 - apexSeamMix ) * 4.0;
  vec3 soilTintedGrass = diffuseColor.rgb * mix( vec3( 1.0 ), vec3( 0.86, 0.78, 0.66 ), dirtFringe * 0.68 );
  diffuseColor.rgb = mix( soilTintedGrass, gravelSample, apexSeamMix );
}` : ''}`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  float nearRgh = texture2D( roughnessMap, vRoughnessMapUv ).g;
  float farRgh = texture2D( roughnessMap, kGrassRot * ( vRoughnessMapUv * 0.21 ) + vec2( 0.19, 0.63 ) ).g;
  roughnessFactor *= mix( nearRgh, mix( nearRgh, farRgh, 0.50 ), apexFarMix );
#endif
${hasSeam ? 'roughnessFactor = mix( roughnessFactor, 0.88, apexSeamMix );' : ''}`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_NORMALMAP_TANGENTSPACE
  vec3 nearN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
  vec3 farN = texture2D( normalMap, kGrassRot * ( vNormalMapUv * 0.21 ) + vec2( 0.19, 0.63 ) ).xyz * 2.0 - 1.0;
  vec2 grassXY = mix( nearN.xy, mix( nearN.xy, kGrassRotInv * farN.xy, 0.50 ), apexFarMix );
  vec3 mapN = vec3( grassXY * normalScale, nearN.z );
  ${hasSeam ? `if ( apexSeamMix > 0.001 ) {
    vec3 gravN = texture2D( uGravelNormal, vApexWorldPos.xz / 3.5 ).xyz * 2.0 - 1.0;
    gravN.xy *= 0.80;
    mapN = normalize( mix( mapN, gravN, apexSeamMix ) );
  }` : ''}
  normal = normalize( tbn * mapN );
#else
  #include <normal_fragment_maps>
#endif`
      );
  };
  return mat;
}

export function buildTerrainMesh(trackData, textures) {
  const { bounds, terrainHeight, def, halfWidth, runoff } = trackData;
  const isCoastal = def.theme === 'coastal';
  const segs = 144;
  const geo = new THREE.PlaneGeometry(3000, 3000, segs, segs).rotateX(-Math.PI / 2);
  const cx = bounds.center.x, cz = bounds.center.z;
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  const uvDiv = def.theme === 'city' ? 45 : 7.0;
  const warp = (v) => { const u = v / 1500, a = Math.abs(u); return Math.sign(u) * (0.45 * a + 0.55 * Math.pow(a, 2.2)) * 1500; };

  for (let i = 0; i < pos.count; i++) {
    const wx = warp(pos.getX(i)) + cx;
    const wz = warp(pos.getZ(i)) + cz;
    pos.setXYZ(i, wx, terrainHeight(wx, wz), wz);
    uv.setXY(i, wx / uvDiv, wz / uvDiv);
  }
  uv.needsUpdate = true;
  geo.computeVertexNormals();

  const norms = geo.attributes.normal;
  const colors = new Float32Array(pos.count * 3);
  const c = new THREE.Color(), rock = new THREE.Color('#beb6aa'), snow = new THREE.Color('#f2f5f8');
  // Warm sunlit biome tint multipliers tailored to preserve real CC0 grass_albedo detail without dark-green crush
  const sand = new THREE.Color('#f0dfc2'), dryGrass = new THREE.Color('#ebe2c2');
  const lushGrass = new THREE.Color('#ced8be'), hillGrass = new THREE.Color('#b4c4a4');
  const shoulderLim = (halfWidth || 7) + (runoff || 3.5);
  const smoothstep = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

  for (let i = 0; i < pos.count; i++) {
    const wx = pos.getX(i), h = pos.getY(i), wz = pos.getZ(i);
    const ny = Math.max(0, Math.min(1, norms.getY(i)));
    const steep = Math.max(0, Math.min(1, (0.86 - ny) * 3.5));

    if (def.theme === 'alpine') {
      c.set(h > 38 ? '#bcc8b0' : '#acc0a2');
      if (h > 64) c.lerp(rock, Math.min(1, (h - 64) / 24));
      c.lerp(rock, steep * 0.65);
      if (h > 96) c.lerp(snow, Math.min(1, (h - 96) / 18) * (0.4 + 0.6 * ny));
    } else if (isCoastal) {
      const patch = 0.5 + 0.32 * Math.sin(wx * 0.017 + wz * 0.011) * Math.cos(wz * 0.019 - wx * 0.009)
        + 0.18 * Math.sin(wx * 0.047 - wz * 0.039);
      const tSand = smoothstep(-1.1, 0.9, h + (patch - 0.5) * 0.7);
      const tHill = smoothstep(2.4, 9.5, h);
      c.copy(sand).lerp(dryGrass, tSand);
      c.lerp(lushGrass, smoothstep(0.28, 0.78, patch) * tSand);
      c.lerp(hillGrass, tHill * 0.62);
      if (wx >= bounds.minX - 36 && wx <= bounds.maxX + 36 && wz >= bounds.minZ - 36 && wz <= bounds.maxZ + 36) {
        const absLat = Math.abs(trackData.project({ x: wx, y: 0, z: wz }, -1).lateral);
        const nearTrack = 1 - smoothstep(shoulderLim, shoulderLim + 5.5, absLat);
        if (nearTrack > 0.001) c.lerp(sand, nearTrack * 0.32);
      }
      c.lerp(rock, steep * (0.35 + 0.45 * smoothstep(2.0, 12.0, h)));
    } else {
      c.set('#30343a');
    }

    const v = 0.94 + 0.08 * Math.sin(wx * 0.031) * Math.cos(wz * 0.027) + 0.04 * Math.sin(wx * 0.083 + wz * 0.071);
    colors[i * 3] = Math.min(1, c.r * v);
    colors[i * 3 + 1] = Math.min(1, c.g * v);
    colors[i * 3 + 2] = Math.min(1, c.b * v);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));

  const mat = def.theme === 'city'
    ? new THREE.MeshStandardMaterial({
      color: 0x3b3f45,
      map: textures.asphaltColor,
      roughness: 0.78,
      metalness: 0.08,
      vertexColors: true,
    })
    : createGrassSurfaceMaterial(textures, { hasSeam: false });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'terrain';
  return mesh;
}
