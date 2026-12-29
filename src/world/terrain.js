import * as THREE from 'three';

export function createGrassSurfaceMaterial(textures, { hasSeam = false, gravelTintHex = 0xd8d0c0, isCoastal = false, seaLevel = -3.2 } = {}) {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.grassColor,
    normalMap: textures.grassNormal,
    roughnessMap: textures.grassRoughness,
    normalScale: new THREE.Vector2(1.18, 1.18),
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.22,
    vertexColors: true,
  });
  const gravelTint = new THREE.Color(gravelTintHex);
  mat.customProgramCacheKey = () => `apex_grass_pbr_${hasSeam ? 'seam' : 'macro'}_${isCoastal ? 'coast' : 'land'}_v3`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uGravelMap = { value: textures.gravelColor };
    shader.uniforms.uGravelNormal = { value: textures.gravelNormal };
    shader.uniforms.uGravelTint = { value: gravelTint };
    shader.uniforms.uSeaLevel = { value: seaLevel };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vApexWorldPos;
varying float vApexCamDist;
varying float vApexSlopeY;
${hasSeam ? 'attribute float aSeam;\nvarying float vApexSeam;' : ''}`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vec4 apexWp = modelMatrix * vec4( transformed, 1.0 );
vApexWorldPos = apexWp.xyz;
vApexCamDist = length( cameraPosition - apexWp.xyz );
vApexSlopeY = normalize( mat3( modelMatrix ) * normal ).y;
${hasSeam ? 'vApexSeam = aSeam;' : ''}`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vApexWorldPos;
varying float vApexCamDist;
varying float vApexSlopeY;
uniform sampler2D uGravelMap;
uniform sampler2D uGravelNormal;
uniform vec3 uGravelTint;
uniform float uSeaLevel;
const mat2 kGrassRot = mat2( 0.80, -0.60, 0.60, 0.80 );
const mat2 kGrassRotInv = mat2( 0.80, 0.60, -0.60, 0.80 );
float apexHash2( vec2 p ) {
  p = fract( p * vec2( 127.1, 311.7 ) );
  p += dot( p, p + 34.5 );
  return fract( p.x * p.y );
}
float apexNoise2( vec2 p ) {
  vec2 i = floor( p ), f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix(
    mix( apexHash2( i ), apexHash2( i + vec2( 1.0, 0.0 ) ), f.x ),
    mix( apexHash2( i + vec2( 0.0, 1.0 ) ), apexHash2( i + vec2( 1.0, 1.0 ) ), f.x ),
    f.y
  );
}
float apexFbm3( vec2 p ) {
  float v = 0.0, a = 0.52;
  for ( int i = 0; i < 3; i++ ) {
    v += a * apexNoise2( p );
    p = kGrassRot * p * 2.13 + vec2( 7.3, 11.9 );
    a *= 0.48;
  }
  return v;
}
${hasSeam ? `varying float vApexSeam;
float apexComputeSeam() {
  if ( vApexSeam <= 0.001 ) return 0.0;
  float nCoarse = apexFbm3( vApexWorldPos.xz * 0.24 );
  float nFine = apexNoise2( vApexWorldPos.xz * 1.45 + vec2( 4.3, 1.7 ) );
  float n = nCoarse * 0.68 + nFine * 0.32;
  float jitter = ( n - 0.5 ) * 0.96 * sin( clamp( vApexSeam, 0.0, 1.0 ) * 3.14159265 );
  return smoothstep( 0.12, 0.72, vApexSeam + jitter );
}` : ''}`
      )
      .replace(
        '#include <map_fragment>',
        `float apexFarMix = smoothstep( 22.0, 75.0, vApexCamDist );
float apexMacroBiome = apexFbm3( vApexWorldPos.xz * 0.032 );
float apexMicroPatch = apexFbm3( vApexWorldPos.xz * 0.18 + vec2( 19.4, 5.1 ) );
float apexSoilPatch = smoothstep( 0.66, 0.84, apexMicroPatch * 0.72 + apexMacroBiome * 0.28 );
#ifdef USE_MAP
  vec4 nearGrass = texture2D( map, vMapUv );
  vec2 farGrassUv = kGrassRot * ( vMapUv * 0.19 ) + vec2( 0.19, 0.63 );
  vec4 farGrass = texture2D( map, farGrassUv );
  float farLuma = dot( farGrass.rgb, vec3( 0.3333 ) );
  vec3 antiTiledGrass = mix( nearGrass.rgb, farGrass.rgb, 0.52 ) * clamp( 1.0 + ( farLuma - 0.15 ) * 0.90, 0.82, 1.18 );
  vec3 grassRgb = mix( nearGrass.rgb, antiTiledGrass, apexFarMix );
  // Forza Horizon sunlit meadow breakup: golden sun-kissed straw drifts + lush olive turf + micro-blade grain + steep-slope soil
  float apexBladeGrain = apexNoise2( vApexWorldPos.xz * 2.35 ) * 0.55 + apexNoise2( vApexWorldPos.xz * 6.8 ) * 0.45;
  float apexGoldenDrift = smoothstep( 0.34, 0.78, apexMacroBiome * 0.72 + apexMicroPatch * 0.28 );
  vec3 dryTint = vec3( 1.22, 1.10, 0.76 );
  vec3 lushTint = vec3( 0.82, 0.98, 0.72 );
  grassRgb *= mix( lushTint, dryTint, apexGoldenDrift );
  grassRgb *= ( 0.86 + 0.24 * apexMicroPatch + ( apexBladeGrain - 0.5 ) * 0.16 );
  // Reveal natural rocky soil on steep hillside slopes + organic dry earth pockets
  float steepReveal = smoothstep( 0.90, 0.72, vApexSlopeY );
  float soilMix = clamp( apexSoilPatch * 0.46 + steepReveal * 0.58, 0.0, 0.78 );
  vec3 soilSample = texture2D( uGravelMap, vApexWorldPos.xz / 4.2 ).rgb * vec3( 0.76, 0.68, 0.56 );
  grassRgb = mix( grassRgb, soilSample, soilMix );
${isCoastal ? `  // Photorealistic Mediterranean golden sandy beach & wet dark tide-line at seaLevel!
  float beachNoise = ( apexMacroBiome - 0.5 ) * 0.85 + ( apexMicroPatch - 0.5 ) * 0.35;
  float hAboveSea = vApexWorldPos.y - uSeaLevel + beachNoise;
  float beachMask = 1.0 - smoothstep( 0.35, 1.55, hAboveSea );
  float wetSandMask = 1.0 - smoothstep( -0.15, 0.62, vApexWorldPos.y - uSeaLevel + ( apexMicroPatch - 0.5 ) * 0.25 );
  vec3 sandTex = texture2D( uGravelMap, vApexWorldPos.xz / 2.8 ).rgb;
  vec3 drySandCol = mix( vec3( 0.78, 0.69, 0.52 ), sandTex * vec3( 0.96, 0.88, 0.70 ), 0.68 );
  vec3 wetSandCol = drySandCol * vec3( 0.54, 0.52, 0.48 );
  vec3 shoreCol = mix( drySandCol, wetSandCol, wetSandMask );
  grassRgb = mix( grassRgb, shoreCol, beachMask * 0.94 );` : ''}
  diffuseColor *= vec4( grassRgb, nearGrass.a );
#endif`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
${hasSeam ? `float apexSeamMix = apexComputeSeam();
if ( apexSeamMix > 0.001 ) {
  vec2 gUv = vApexWorldPos.xz / 3.4;
  vec3 gravelNear = texture2D( uGravelMap, gUv ).rgb;
  vec3 gravelFar = texture2D( uGravelMap, kGrassRot * ( gUv * 0.28 ) + vec2( 0.31, 0.57 ) ).rgb;
  vec3 gravelSample = mix( gravelNear, gravelFar, 0.38 ) * uGravelTint;
  // Irregular muddy/sandy dirt fringe + scattered pebbles at the verge transition
  float dirtFringe = smoothstep( 0.02, 0.45, apexSeamMix ) * ( 1.0 - smoothstep( 0.50, 0.96, apexSeamMix ) );
  float pebbleScatter = smoothstep( 0.58, 0.80, apexNoise2( vApexWorldPos.xz * 2.4 ) ) * dirtFringe;
  vec3 soilCol = gravelSample * vec3( 0.68, 0.60, 0.49 );
  vec3 soilTintedGrass = mix( diffuseColor.rgb, soilCol, clamp( dirtFringe * 0.72 + pebbleScatter * 0.35, 0.0, 0.88 ) );
  diffuseColor.rgb = mix( soilTintedGrass, gravelSample, smoothstep( 0.25, 0.92, apexSeamMix ) );
}` : ''}`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  float nearRgh = texture2D( roughnessMap, vRoughnessMapUv ).g;
  float farRgh = texture2D( roughnessMap, kGrassRot * ( vRoughnessMapUv * 0.19 ) + vec2( 0.19, 0.63 ) ).g;
  roughnessFactor *= mix( nearRgh, mix( nearRgh, farRgh, 0.48 ), apexFarMix );
#endif
roughnessFactor = mix( roughnessFactor, 0.93, apexSoilPatch * 0.45 );
${isCoastal ? `float wetRghMask = 1.0 - smoothstep( -0.15, 0.58, vApexWorldPos.y - uSeaLevel );
roughnessFactor = mix( roughnessFactor, 0.26, wetRghMask * 0.85 );` : ''}
${hasSeam ? 'roughnessFactor = mix( roughnessFactor, 0.91, apexSeamMix );' : ''}`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_NORMALMAP_TANGENTSPACE
  vec3 nearN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
  vec3 farN = texture2D( normalMap, kGrassRot * ( vNormalMapUv * 0.19 ) + vec2( 0.19, 0.63 ) ).xyz * 2.0 - 1.0;
  vec2 grassXY = mix( nearN.xy, mix( nearN.xy, kGrassRotInv * farN.xy, 0.48 ), apexFarMix );
  vec3 mapN = vec3( grassXY * normalScale, nearN.z );
  if ( apexSoilPatch > 0.05 ) {
    vec3 soilN = texture2D( uGravelNormal, vApexWorldPos.xz / 4.2 ).xyz * 2.0 - 1.0;
    mapN = normalize( mix( mapN, vec3( soilN.xy * 1.05, soilN.z ), apexSoilPatch * 0.55 ) );
  }
  ${hasSeam ? `if ( apexSeamMix > 0.001 ) {
    vec3 gravN = texture2D( uGravelNormal, vApexWorldPos.xz / 3.4 ).xyz * 2.0 - 1.0;
    gravN.xy *= 1.15;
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
  const uvDiv = def.theme === 'city' ? 45 : 6.2;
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
  const c = new THREE.Color(), rock = new THREE.Color('#a89e8f'), snow = new THREE.Color('#f2f5f8');
  const sand = new THREE.Color('#e6d2b0'), dryGrass = new THREE.Color('#ddd0a8');
  const lushGrass = new THREE.Color('#b6c69e'), hillGrass = new THREE.Color('#9cb08c');
  const shoulderLim = (halfWidth || 7) + (runoff || 3.5);
  const smoothstep = (e0, e1, x) => { const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };

  for (let i = 0; i < pos.count; i++) {
    const wx = pos.getX(i), h = pos.getY(i), wz = pos.getZ(i);
    const ny = Math.max(0, Math.min(1, norms.getY(i)));
    const steep = Math.max(0, Math.min(1, (0.86 - ny) * 3.8));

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
        const nearTrack = 1 - smoothstep(shoulderLim, shoulderLim + 6.5, absLat);
        if (nearTrack > 0.001) c.lerp(sand, nearTrack * 0.38);
      }
      c.lerp(rock, steep * (0.45 + 0.45 * smoothstep(1.6, 10.0, h)));
    } else {
      c.set('#30343a');
    }

    const v = 0.92 + 0.10 * Math.sin(wx * 0.031) * Math.cos(wz * 0.027) + 0.05 * Math.sin(wx * 0.083 + wz * 0.071);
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
    : createGrassSurfaceMaterial(textures, { hasSeam: false, isCoastal, seaLevel: def.seaLevel ?? -3.2 });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.receiveShadow = true;
  mesh.name = 'terrain';
  return mesh;
}
