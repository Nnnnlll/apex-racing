import * as THREE from 'three';

export function createGrassSurfaceMaterial(textures, { hasSeam = false, gravelTintHex = 0xd8d0c0, gravelRoughness = 0.92, isCoastal = false, seaLevel = -3.2 } = {}) {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: textures.grassColor,
    normalMap: textures.grassNormal,
    roughnessMap: textures.grassRoughness,
    normalScale: new THREE.Vector2(1.36, 1.36),
    roughness: 1.0,
    metalness: 0.0,
    envMapIntensity: 0.20,
    vertexColors: true,
  });
  const gravelTint = new THREE.Color(gravelTintHex);
  mat.customProgramCacheKey = () => `apex_grass_pbr_${hasSeam ? 'seam' : 'macro'}_${isCoastal ? 'coast' : 'land'}_v7`;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uGravelMap = { value: textures.gravelColor };
    shader.uniforms.uGravelNormal = { value: textures.gravelNormal };
    shader.uniforms.uGravelTint = { value: gravelTint };
    shader.uniforms.uGravelRoughness = { value: gravelRoughness };
    shader.uniforms.uSeaLevel = { value: seaLevel };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vApexWorldPos;
varying vec3 vApexWorldNormal;
varying float vApexCamDist;
varying float vApexSlopeY;
${hasSeam ? 'attribute float aSeam;\nvarying float vApexSeam;' : ''}`
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
vec4 apexWp = modelMatrix * vec4( transformed, 1.0 );
vApexWorldPos = apexWp.xyz;
vApexWorldNormal = normalize( mat3( modelMatrix ) * normal );
vApexCamDist = length( cameraPosition - apexWp.xyz );
vApexSlopeY = vApexWorldNormal.y;
${hasSeam ? 'vApexSeam = aSeam;' : ''}`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vApexWorldPos;
varying vec3 vApexWorldNormal;
varying float vApexCamDist;
varying float vApexSlopeY;
uniform sampler2D uGravelMap;
uniform sampler2D uGravelNormal;
uniform vec3 uGravelTint;
uniform float uGravelRoughness;
uniform float uSeaLevel;
const mat2 kGrassRot = mat2( 0.80, -0.60, 0.60, 0.80 );
const mat2 kGrassRotInv = mat2( 0.80, 0.60, -0.60, 0.80 );
const mat2 kGrassRot2 = mat2( 0.60, 0.80, -0.80, 0.60 );
const mat2 kGrassRot2Inv = mat2( 0.60, -0.80, 0.80, 0.60 );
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
float apexTurfMicro( vec2 wp ) {
  vec2 a = vec2( wp.x * 5.2, wp.y * 2.1 );
  vec2 b = kGrassRot2 * wp * vec2( 2.6, 6.8 ) + vec2( 4.1, 8.7 );
  return apexNoise2( a ) * 0.48 + apexNoise2( b ) * 0.34 + apexNoise2( wp * 12.5 + vec2( 1.7, 3.3 ) ) * 0.18;
}
vec3 apexTriWeights( vec3 n ) {
  vec3 w = pow( abs( n ), vec3( 4.0 ) );
  return w / max( w.x + w.y + w.z, 1e-4 );
}
vec3 apexTriColor( sampler2D tex, vec3 wp, vec3 w, float sc ) {
  vec3 cx = texture2D( tex, wp.zy * sc ).rgb;
  vec3 cy = texture2D( tex, wp.xz * sc ).rgb;
  vec3 cz = texture2D( tex, wp.xy * sc ).rgb;
  return cx * w.x + cy * w.y + cz * w.z;
}
vec3 apexTriNormal( sampler2D ntex, vec3 wp, vec3 wn, vec3 w, float sc, float str ) {
  vec3 nx = texture2D( ntex, wp.zy * sc ).xyz * 2.0 - 1.0;
  vec3 ny = texture2D( ntex, wp.xz * sc ).xyz * 2.0 - 1.0;
  vec3 nz = texture2D( ntex, wp.xy * sc ).xyz * 2.0 - 1.0;
  nx.xy *= str; ny.xy *= str; nz.xy *= str;
  // Whiteout-style world-space triplanar normal blend
  vec3 wx = vec3( wn.x + nx.z * sign( wn.x ), wn.y + nx.y, wn.z + nx.x );
  vec3 wy = vec3( wn.x + ny.x, wn.y + ny.z * sign( wn.y ), wn.z + ny.y );
  vec3 wz = vec3( wn.x + nz.x, wn.y + nz.y, wn.z + nz.z * sign( wn.z ) );
  return normalize( wx * w.x + wy * w.y + wz * w.z );
}
${hasSeam ? `varying float vApexSeam;
float apexComputeSeam() {
  if ( vApexSeam <= 0.001 ) return 0.0;
  if ( vApexSeam >= 0.999 ) return 1.0;
  // Domain-warped multi-scale world-coordinate FBM (no sin(vApexSeam * PI) parallel-line attenuation!):
  // Centered at apexFbm3's true mean (~0.445) so low-freq waves (0.058) drive a bold 1.5-2.5m organic in/out meander.
  vec2 wp = vApexWorldPos.xz;
  vec2 domainShift = vec2(
    apexNoise2( wp * 0.055 + vec2( 3.1, 8.4 ) ) - 0.5,
    apexNoise2( wp * 0.055 + vec2( 17.2, 1.9 ) ) - 0.5
  ) * 6.5;
  float nWave = ( apexFbm3( ( wp + domainShift ) * 0.058 + vec2( 2.3, 7.1 ) ) - 0.445 ) * 2.85;
  float nClump = ( apexFbm3( wp * 0.28 + vec2( 6.4, 15.2 ) ) - 0.445 ) * 1.65;
  float nTuft = ( apexNoise2( wp * 1.80 + vec2( 4.3, 1.7 ) ) - 0.50 ) * 0.42
    + ( apexNoise2( wp * 5.20 + vec2( 9.1, 2.6 ) ) - 0.50 ) * 0.24;
  float warp = clamp( nWave + nClump + nTuft, -0.78, 0.78 );
  // Lock strictly at rOut (vApexSeam -> 1.0) so inner_verge matches runoff_surface 100%,
  // while immediately allowing deep organic bays & gravel tongues across the full 5.0m transition zone.
  float innerLock = smoothstep( 0.95, 0.998, vApexSeam );
  float outerFade = smoothstep( 0.0, 0.12, vApexSeam );
  float warped = vApexSeam + warp * ( 1.0 - innerLock ) * outerFade;
  return clamp( smoothstep( 0.26, 0.74, warped ), 0.0, 1.0 );
}` : ''}`
      )
      .replace(
        '#include <map_fragment>',
        `float apexFarMix = smoothstep( 18.0, 72.0, vApexCamDist );
float apexMicroFade = 1.0 - smoothstep( 10.0, 44.0, vApexCamDist );
float apexMacroBiome = apexFbm3( vApexWorldPos.xz * 0.028 );
float apexMicroPatch = apexFbm3( vApexWorldPos.xz * 0.16 + vec2( 19.4, 5.1 ) );
float apexWoodland = apexFbm3( vApexWorldPos.xz * 0.010 + vec2( 3.7, 11.2 ) );
float apexSoilPatch = smoothstep( 0.69, 0.87, apexMicroPatch * 0.72 + apexMacroBiome * 0.28 );
float apexBladeGrain = 0.5;
if ( apexMicroFade > 0.01 ) {
  apexBladeGrain = apexTurfMicro( vApexWorldPos.xz );
}
vec3 apexWN = normalize( vApexWorldNormal );
vec3 apexTW = apexTriWeights( apexWN );
float cliffMask = smoothstep( 0.90, 0.68, vApexSlopeY );
float screeMask = smoothstep( 0.94, 0.82, vApexSlopeY ) * ( 1.0 - cliffMask * 0.60 ) * smoothstep( 0.35, 0.75, apexMicroPatch );
#ifdef USE_MAP
  // 3-scale rotated grass albedo blend to completely eliminate repetitive tiling near & far
  vec4 nearGrass = texture2D( map, vMapUv );
  vec2 midGrassUv = kGrassRot2 * ( vMapUv * 0.43 ) + vec2( 0.53, 0.29 );
  vec3 midGrass = texture2D( map, midGrassUv ).rgb;
  vec3 nearBroken = mix( nearGrass.rgb, midGrass, 0.26 );
  vec3 grassRgb = nearBroken;
  if ( apexFarMix > 0.001 ) {
    vec2 farGrassUv = kGrassRot * ( vMapUv * 0.17 ) + vec2( 0.19, 0.63 );
    vec3 farGrass = texture2D( map, farGrassUv ).rgb;
    float farLuma = dot( farGrass, vec3( 0.3333 ) );
    vec3 farBroken = mix( nearBroken, farGrass, 0.54 ) * clamp( 1.0 + ( farLuma - 0.15 ) * 0.92, 0.82, 1.18 );
    grassRgb = mix( nearBroken, farBroken, apexFarMix );
  }
  // Multi-scale sunlit meadow, cool shaded turf, and close-range clover/dry-thatch micro-flecks
  float apexGoldenDrift = smoothstep( 0.30, 0.78, apexMacroBiome * 0.70 + apexMicroPatch * 0.30 );
  float apexDeepWood = smoothstep( 0.38, 0.78, apexWoodland );
  vec3 dryTint = vec3( 1.19, 1.10, 0.76 );
  vec3 lushTint = mix( vec3( 0.78, 0.99, 0.68 ), vec3( 0.65, 0.88, 0.58 ), apexDeepWood );
  grassRgb *= mix( lushTint, dryTint, apexGoldenDrift * ( 1.0 - apexDeepWood * 0.42 ) );
  grassRgb *= ( 0.84 + 0.28 * apexMicroPatch + ( apexBladeGrain - 0.5 ) * 0.24 * apexMicroFade );
  if ( apexMicroFade > 0.01 ) {
    float cloverFleck = smoothstep( 0.72, 0.88, apexNoise2( vApexWorldPos.xz * 3.8 + vec2( 6.1, 2.9 ) ) ) * ( 1.0 - apexGoldenDrift * 0.65 );
    float thatchFleck = smoothstep( 0.70, 0.87, apexNoise2( vApexWorldPos.xz * 4.6 + vec2( 13.7, 7.4 ) ) ) * ( 0.35 + 0.65 * apexGoldenDrift );
    grassRgb = mix( grassRgb, grassRgb * vec3( 0.76, 1.08, 0.68 ), cloverFleck * 0.32 * apexMicroFade );
    grassRgb = mix( grassRgb, grassRgb * vec3( 1.24, 1.12, 0.78 ), thatchFleck * 0.34 * apexMicroFade );
  }
  // Triplanar steep-slope bare rock + sedimentary strata + talus scree transitions (zero vertical UV stretching!)
  if ( cliffMask > 0.001 || screeMask > 0.001 || apexSoilPatch > 0.001 ) {
    ${isCoastal
      ? 'vec3 rockBaseTint = vec3( 0.84, 0.77, 0.66 );'
      : 'vec3 rockBaseTint = vec3( 0.64, 0.66, 0.68 );'}
    vec3 rockFine = apexTriColor( uGravelMap, vApexWorldPos, apexTW, 0.42 );
    float screeMix = clamp( apexSoilPatch * 0.40 + screeMask * 0.62, 0.0, 0.78 );
    if ( screeMix > 0.001 ) {
      vec3 screeCol = rockFine * rockBaseTint * vec3( 0.88, 0.84, 0.78 );
      grassRgb = mix( grassRgb, screeCol, screeMix );
    }
    if ( cliffMask > 0.001 ) {
      vec3 rockMacro = apexTriColor( uGravelMap, vApexWorldPos, apexTW, 0.14 );
      float strata = 0.5 + 0.5 * sin( vApexWorldPos.y * 0.85 + apexMacroBiome * 6.0 + apexMicroPatch * 2.2 );
      float crevice = smoothstep( 0.18, 0.62, rockFine.r * 0.6 + rockMacro.r * 0.4 );
      vec3 triRockCol = mix( rockMacro, rockFine, 0.45 ) * rockBaseTint * ( 0.72 + 0.34 * strata ) * ( 0.76 + 0.28 * crevice );
      ${!isCoastal ? `// Subtle alpine moss crevices at lower heights & snow dusting on flatter high ledges
      float mossM = ( 1.0 - smoothstep( 28.0, 58.0, vApexWorldPos.y ) ) * smoothstep( 0.55, 0.82, apexMicroPatch ) * 0.35;
      triRockCol = mix( triRockCol, vec3( 0.24, 0.30, 0.20 ), mossM );
      float snowDust = smoothstep( 78.0, 102.0, vApexWorldPos.y ) * smoothstep( 0.72, 0.90, vApexSlopeY ) * smoothstep( 0.35, 0.75, apexMacroBiome );
      triRockCol = mix( triRockCol, vec3( 0.72, 0.76, 0.80 ), snowDust * 0.65 );` : ''}
      grassRgb = mix( grassRgb, triRockCol, cliffMask * 0.92 );
    }
  }
${isCoastal ? `  // Photorealistic Mediterranean golden sandy beach & wet dark tide-line at seaLevel!
  float beachNoise = ( apexMacroBiome - 0.5 ) * 0.85 + ( apexMicroPatch - 0.5 ) * 0.35;
  float hAboveSea = vApexWorldPos.y - uSeaLevel + beachNoise;
  float beachMask = 1.0 - smoothstep( 0.35, 1.55, hAboveSea );
  if ( beachMask > 0.001 ) {
    float wetSandMask = 1.0 - smoothstep( -0.15, 0.62, vApexWorldPos.y - uSeaLevel + ( apexMicroPatch - 0.5 ) * 0.25 );
    vec3 sandTex = texture2D( uGravelMap, vApexWorldPos.xz / 2.8 ).rgb;
    vec3 drySandCol = mix( vec3( 0.78, 0.69, 0.52 ), sandTex * vec3( 0.96, 0.88, 0.70 ), 0.68 );
    vec3 wetSandCol = drySandCol * vec3( 0.54, 0.52, 0.48 );
    vec3 shoreCol = mix( drySandCol, wetSandCol, wetSandMask );
    grassRgb = mix( grassRgb, shoreCol, beachMask * 0.94 );
  }` : ''}
  diffuseColor *= vec4( grassRgb, nearGrass.a );
#endif`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
${hasSeam ? `float apexSeamMix = apexComputeSeam();
if ( apexSeamMix > 0.001 ) {
  // Exact UV scale (1/2.6), rotated far blend (0.16), and tonal modulation matching runoffMat in track.js
  vec2 gUv = vApexWorldPos.xz / 2.6;
  vec3 gravelNear = texture2D( uGravelMap, gUv ).rgb;
  vec2 gFarUv = vec2( gUv.x * 0.27 - gUv.y * 0.19, gUv.x * 0.19 + gUv.y * 0.27 );
  vec3 gravelFar = texture2D( uGravelMap, gFarUv ).rgb;
  float macroG = apexNoise2( vApexWorldPos.xz * 0.08 ) * 0.6 + apexNoise2( vApexWorldPos.xz * 0.32 ) * 0.4;
  float fineG = apexNoise2( vApexWorldPos.xz * 1.65 ) * 0.6 + apexNoise2( vApexWorldPos.xz * 4.4 ) * 0.4;
  float tireRut = smoothstep( 0.66, 0.84, apexNoise2( vApexWorldPos.xz * vec2( 0.18, 0.55 ) ) ) * 0.22;
  float pebbleGrain = ( apexNoise2( vApexWorldPos.xz * 7.5 ) - 0.5 ) * 0.24 + ( fineG - 0.5 ) * 0.18;
  vec3 gravelSample = mix( gravelNear, gravelFar, 0.16 ) * uGravelTint
    * ( 0.78 + macroG * 0.36 ) * ( 1.0 - tireRut ) * ( 1.0 + pebbleGrain );

  // Organic multi-layer transition: lush grass -> sun-parched dry grass -> dry dirt -> pebble/tuft interlock -> matched gravel
  float clumpN = apexFbm3( vApexWorldPos.xz * 0.34 + vec2( 11.2, 3.8 ) );
  float tuftN = apexNoise2( vApexWorldPos.xz * 2.4 + vec2( 1.9, 6.7 ) ) * 0.60
    + apexNoise2( vApexWorldPos.xz * 6.4 + vec2( 8.3, 4.1 ) ) * 0.40;
  float dryGrassMask = smoothstep( 0.01, 0.34, apexSeamMix + ( clumpN - 0.5 ) * 0.22 )
    * ( 1.0 - smoothstep( 0.52, 0.90, apexSeamMix ) );
  vec3 dryGrassCol = mix( diffuseColor.rgb * vec3( 1.18, 1.04, 0.72 ), gravelSample * vec3( 0.86, 0.82, 0.64 ), 0.34 );
  vec3 transCol = mix( diffuseColor.rgb, dryGrassCol, clamp( dryGrassMask * ( 0.55 + 0.45 * clumpN ), 0.0, 0.82 ) );

  float dirtMask = smoothstep( 0.14, 0.56, apexSeamMix + ( clumpN - 0.5 ) * 0.28 + ( tuftN - 0.5 ) * 0.16 )
    * ( 1.0 - smoothstep( 0.64, 0.96, apexSeamMix ) );
  float rootGrain = 0.84 + 0.32 * tuftN;
  vec3 dryDirtCol = gravelSample * vec3( 0.72, 0.63, 0.50 ) * rootGrain;
  transCol = mix( transCol, dryDirtCol, clamp( dirtMask * 0.86, 0.0, 0.90 ) );

  float gravelMask = smoothstep( 0.38, 0.92, apexSeamMix + ( tuftN - 0.5 ) * 0.24 * ( 1.0 - smoothstep( 0.88, 0.99, apexSeamMix ) ) );
  gravelMask = mix( gravelMask, 1.0, smoothstep( 0.94, 0.995, apexSeamMix ) );
  diffuseColor.rgb = mix( transCol, gravelSample, clamp( gravelMask, 0.0, 1.0 ) );
}` : ''}`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `float roughnessFactor = roughness;
#ifdef USE_ROUGHNESSMAP
  float nearRgh = texture2D( roughnessMap, vRoughnessMapUv ).g;
  float rghSample = nearRgh;
  if ( apexFarMix > 0.001 ) {
    float farRgh = texture2D( roughnessMap, kGrassRot * ( vRoughnessMapUv * 0.17 ) + vec2( 0.19, 0.63 ) ).g;
    rghSample = mix( nearRgh, mix( nearRgh, farRgh, 0.48 ), apexFarMix );
  }
  roughnessFactor *= rghSample;
#endif
// Authentic matte turf roughness variation across lush cool grass (~0.80) vs dry warm meadow (~0.92)
float turfBaseRgh = mix( 0.80, 0.92, smoothstep( 0.28, 0.78, apexMacroBiome * 0.68 + apexMicroPatch * 0.32 ) );
turfBaseRgh += ( 0.5 - apexBladeGrain ) * 0.06 * apexMicroFade;
roughnessFactor = clamp( turfBaseRgh * clamp( 0.86 + roughnessFactor * 0.16, 0.90, 1.04 ), 0.78, 0.94 );
float rRockVar = 0.82 + 0.10 * apexMicroPatch;
roughnessFactor = mix( roughnessFactor, 0.93, apexSoilPatch * 0.52 );
roughnessFactor = mix( roughnessFactor, rRockVar, clamp( cliffMask * 0.9 + screeMask * 0.5, 0.0, 1.0 ) );
${isCoastal ? `float wetRghMask = 1.0 - smoothstep( -0.15, 0.58, vApexWorldPos.y - uSeaLevel );
roughnessFactor = mix( roughnessFactor, 0.26, wetRghMask * 0.85 );` : ''}
${hasSeam ? 'roughnessFactor = mix( roughnessFactor, uGravelRoughness, smoothstep( 0.18, 0.96, apexSeamMix ) );' : ''}`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#ifdef USE_NORMALMAP_TANGENTSPACE
  vec3 nearN = texture2D( normalMap, vNormalMapUv ).xyz * 2.0 - 1.0;
  vec2 grassXY = nearN.xy;
  if ( apexFarMix > 0.001 ) {
    vec3 farN = texture2D( normalMap, kGrassRot * ( vNormalMapUv * 0.17 ) + vec2( 0.19, 0.63 ) ).xyz * 2.0 - 1.0;
    grassXY = mix( nearN.xy, mix( nearN.xy, kGrassRotInv * farN.xy, 0.48 ), apexFarMix );
  }
  // Close-to-medium mipmapped micro-turf normal detail + directional grass-blade fiber relief (zero far shimmer!)
  if ( apexMicroFade > 0.01 ) {
    vec3 detailN = texture2D( normalMap, kGrassRot2 * ( vNormalMapUv * 2.65 ) + vec2( 0.41, 0.17 ) ).xyz * 2.0 - 1.0;
    grassXY = mix( grassXY, grassXY + kGrassRot2Inv * detailN.xy * 0.52, 0.68 * apexMicroFade );
    float bladeFade = ( 1.0 - smoothstep( 5.0, 24.0, vApexCamDist ) ) * ( 1.0 - cliffMask );
    if ( bladeFade > 0.01 ) {
      float h0 = apexBladeGrain;
      float hx = apexTurfMicro( vApexWorldPos.xz + vec2( 0.045, 0.0 ) );
      float hz = apexTurfMicro( vApexWorldPos.xz + vec2( 0.0, 0.045 ) );
      grassXY += clamp( vec2( h0 - hx, h0 - hz ) * 1.85, vec2( -0.28 ), vec2( 0.28 ) ) * bladeFade;
    }
  }
  vec2 attenScale = normalScale * mix( 1.0, 0.68, apexFarMix );
  vec3 mapN = normalize( vec3( grassXY * attenScale, max( 0.35, nearN.z ) ) );
  if ( apexSoilPatch > 0.05 ) {
    vec3 soilN = texture2D( uGravelNormal, vApexWorldPos.xz / 4.2 ).xyz * 2.0 - 1.0;
    mapN = normalize( mix( mapN, vec3( soilN.xy * 1.10, soilN.z ), apexSoilPatch * 0.58 ) );
  }
  ${hasSeam ? `if ( apexSeamMix > 0.001 ) {
    vec3 gravN = texture2D( uGravelNormal, vApexWorldPos.xz / 2.6 ).xyz * 2.0 - 1.0;
    gravN = normalize( vec3( gravN.xy * 1.65, gravN.z ) );
    mapN = normalize( mix( mapN, gravN, smoothstep( 0.18, 0.96, apexSeamMix ) ) );
  }` : ''}
  normal = normalize( tbn * mapN );
  float triRockNBlend = clamp( cliffMask * 0.92 + screeMask * 0.42, 0.0, 0.92 );
  if ( triRockNBlend > 0.02 ) {
    vec3 triN1 = apexTriNormal( uGravelNormal, vApexWorldPos, apexWN, apexTW, 0.14, 1.35 );
    vec3 triN2 = apexTriNormal( uGravelNormal, vApexWorldPos, apexWN, apexTW, 0.42, 1.05 );
    vec3 triWorldN = normalize( mix( triN1, triN2, 0.42 ) );
    vec3 triViewN = normalize( mat3( viewMatrix ) * triWorldN );
    normal = normalize( mix( normal, triViewN, triRockNBlend ) );
  }
#else
  #include <normal_fragment_maps>
#endif`
      );
  };
  return mat;
}

const REFLECTION_LAYER = 1;

export function buildTerrainMesh(trackData, textures) {
  const { bounds, terrainHeight, def, halfWidth, runoff } = trackData;
  const isCoastal = def.theme === 'coastal';
  const segs = 144;
  const gridDim = segs + 1;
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
  // Compute normals on the full 145x145 grid BEFORE splitting so patch borders share bit-exact normals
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
        const trackWarp = Math.sin(wx * 0.052 + wz * 0.037) * 2.2 + Math.cos(wz * 0.068 - wx * 0.041) * 1.4;
        const nearTrack = 1 - smoothstep(shoulderLim - 1.0, shoulderLim + 7.5, absLat + trackWarp);
        if (nearTrack > 0.001) c.lerp(sand, nearTrack * 0.34);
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

  const mat = def.theme === 'city'
    ? new THREE.MeshStandardMaterial({
      color: 0x3b3f45,
      map: textures.asphaltColor,
      roughness: 0.78,
      metalness: 0.08,
      vertexColors: true,
    })
    : createGrassSurfaceMaterial(textures, { hasSeam: false, isCoastal, seaLevel: def.seaLevel ?? -3.2 });

  // Split 144x144 terrain into a 4x4 grid of 16 seam-free 36x36 patches for tight camera & probe frustum culling
  const patchesPerSide = 4;
  const patchSegs = segs / patchesPerSide; // 36
  const pStride = patchSegs + 1; // 37
  const pVerts = pStride * pStride;
  const sharedPatchIndices = new Uint16Array(patchSegs * patchSegs * 6);
  let io = 0;
  for (let lz = 0; lz < patchSegs; lz++) {
    for (let lx = 0; lx < patchSegs; lx++) {
      const a = lz * pStride + lx;
      const b = a + pStride;
      const cIdx = b + 1;
      const d = a + 1;
      sharedPatchIndices[io++] = a; sharedPatchIndices[io++] = b; sharedPatchIndices[io++] = d;
      sharedPatchIndices[io++] = b; sharedPatchIndices[io++] = cIdx; sharedPatchIndices[io++] = d;
    }
  }
  const sharedIndexAttr = new THREE.BufferAttribute(sharedPatchIndices, 1);

  const posArr = pos.array;
  const normArr = norms.array;
  const uvArr = uv.array;
  const group = new THREE.Group();
  group.name = 'terrain';

  for (let pz = 0; pz < patchesPerSide; pz++) {
    const z0 = pz * patchSegs;
    for (let px = 0; px < patchesPerSide; px++) {
      const x0 = px * patchSegs;
      const pPos = new Float32Array(pVerts * 3);
      const pNorm = new Float32Array(pVerts * 3);
      const pUv = new Float32Array(pVerts * 2);
      const pCol = new Float32Array(pVerts * 3);
      for (let lz = 0; lz <= patchSegs; lz++) {
        const srcRow = (z0 + lz) * gridDim + x0;
        const dstRow = lz * pStride;
        for (let lx = 0; lx <= patchSegs; lx++) {
          const si = srcRow + lx;
          const di = dstRow + lx;
          const s3 = si * 3, d3 = di * 3;
          const s2 = si * 2, d2 = di * 2;
          pPos[d3] = posArr[s3]; pPos[d3 + 1] = posArr[s3 + 1]; pPos[d3 + 2] = posArr[s3 + 2];
          pNorm[d3] = normArr[s3]; pNorm[d3 + 1] = normArr[s3 + 1]; pNorm[d3 + 2] = normArr[s3 + 2];
          pUv[d2] = uvArr[s2]; pUv[d2 + 1] = uvArr[s2 + 1];
          pCol[d3] = colors[s3]; pCol[d3 + 1] = colors[s3 + 1]; pCol[d3 + 2] = colors[s3 + 2];
        }
      }
      const pGeo = new THREE.BufferGeometry();
      pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
      pGeo.setAttribute('normal', new THREE.BufferAttribute(pNorm, 3));
      pGeo.setAttribute('uv', new THREE.BufferAttribute(pUv, 2));
      pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
      pGeo.setIndex(sharedIndexAttr);
      pGeo.computeBoundingSphere();

      const patchMesh = new THREE.Mesh(pGeo, mat);
      patchMesh.receiveShadow = true;
      patchMesh.name = `terrain_${px}_${pz}`;
      patchMesh.layers.enable(REFLECTION_LAYER);
      group.add(patchMesh);
    }
  }
  geo.dispose();

  group.updateMatrixWorld(true);
  group.matrixAutoUpdate = false;
  for (let i = 0; i < group.children.length; i++) {
    group.children[i].matrixAutoUpdate = false;
  }
  return group;
}

