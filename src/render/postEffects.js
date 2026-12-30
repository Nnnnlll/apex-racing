import * as THREE from 'three';
import { Effect, EffectAttribute, BlendFunction } from 'postprocessing';

const AERIAL_FRAG = /* glsl */ `
uniform mat4 uInvProjection;
uniform mat4 uCameraWorld;
uniform vec3 uCameraPos;
uniform vec3 uSunDir;
uniform vec3 uHorizonColor;
uniform vec3 uMidColor;
uniform vec3 uZenithColor;
uniform vec3 uSunGlowColor;
uniform float uDensity;
uniform float uHeightFalloff;
uniform float uBaseHeight;
uniform float uMieStrength;
uniform float uMiePower;
uniform float uMaxOpacity;
uniform float uEnabled;

void mainImage(const in vec4 inputColor, const in vec2 uv, const in float depth, out vec4 outputColor) {
  if (uEnabled < 0.5 || depth >= 0.999998) {
    outputColor = inputColor;
    return;
  }

  vec4 clipPos = vec4(uv * 2.0 - 1.0, depth * 2.0 - 1.0, 1.0);
  vec4 viewPos = uInvProjection * clipPos;
  float wAbs = max(abs(viewPos.w), 1e-6);
  viewPos /= (viewPos.w < 0.0 ? -wAbs : wAbs);
  vec3 worldPos = (uCameraWorld * viewPos).xyz;

  vec3 ray = worldPos - uCameraPos;
  float dist = min(length(ray), 4500.0);
  vec3 rayDir = ray / max(dist, 1e-4);

  // Keep player car and immediate ~28m road surface completely crisp
  float effDist = max(0.0, dist - 28.0);
  if (effDist <= 0.001) {
    outputColor = inputColor;
    return;
  }

  // Analytical exponential height-fog optical depth
  float hCam = max(-20.0, uCameraPos.y - uBaseHeight);
  float b = uHeightFalloff;
  float by = b * rayDir.y * effDist;
  float heightIntegral = abs(by) > 0.001 ? (1.0 - exp(-by)) / by : (1.0 - 0.5 * by);
  float opticalDepth = uDensity * effDist * exp(-b * max(hCam, 0.0)) * clamp(heightIntegral, 0.05, 3.2);
  float fogAmt = clamp((1.0 - exp(-opticalDepth)) * uMaxOpacity, 0.0, uMaxOpacity);

  // Horizon-dominated natural Rayleigh/Mie atmospheric scatter with clamped elevation tinting & desaturated mist
  float elev = clamp(rayDir.y, 0.0, 1.0);
  vec3 skyScatter = mix(uHorizonColor, uMidColor, smoothstep(0.02, 0.42, elev) * 0.55);
  skyScatter = mix(skyScatter, uZenithColor, smoothstep(0.32, 0.92, elev) * 0.35);
  float scatterLuma = dot(skyScatter, vec3(0.2126, 0.7152, 0.0722));
  skyScatter = mix(skyScatter, vec3(scatterLuma), 0.28);

  float sunMu = max(0.0, dot(rayDir, uSunDir));
  vec3 mie = uSunGlowColor * pow(sunMu, uMiePower) * uMieStrength;
  mie = mie / (vec3(1.0) + mie * 1.4);
  vec3 fogCol = skyScatter + mie * smoothstep(60.0, 520.0, dist);

  outputColor = vec4(mix(inputColor.rgb, fogCol, fogAmt), inputColor.a);
}
`;

export class AerialPerspectiveEffect extends Effect {
  constructor() {
    super('AerialPerspectiveEffect', AERIAL_FRAG, {
      blendFunction: BlendFunction.NORMAL,
      attributes: EffectAttribute.DEPTH,
      uniforms: new Map([
        ['uInvProjection', new THREE.Uniform(new THREE.Matrix4())],
        ['uCameraWorld', new THREE.Uniform(new THREE.Matrix4())],
        ['uCameraPos', new THREE.Uniform(new THREE.Vector3())],
        ['uSunDir', new THREE.Uniform(new THREE.Vector3(0, 0.25, -1).normalize())],
        ['uHorizonColor', new THREE.Uniform(new THREE.Color(0xc8aa90))],
        ['uMidColor', new THREE.Uniform(new THREE.Color(0xa29ea2))],
        ['uZenithColor', new THREE.Uniform(new THREE.Color(0x7e8896))],
        ['uSunGlowColor', new THREE.Uniform(new THREE.Color(0xffcf8a))],
        ['uDensity', new THREE.Uniform(0.00032)],
        ['uHeightFalloff', new THREE.Uniform(0.015)],
        ['uBaseHeight', new THREE.Uniform(-2.0)],
        ['uMieStrength', new THREE.Uniform(0.30)],
        ['uMiePower', new THREE.Uniform(6.0)],
        ['uMaxOpacity', new THREE.Uniform(0.78)],
        ['uEnabled', new THREE.Uniform(1.0)],
      ]),
    });
  }

  syncCamera(camera) {
    if (!camera) return;
    camera.updateMatrixWorld();
    this.uniforms.get('uInvProjection').value.copy(camera.projectionMatrixInverse);
    this.uniforms.get('uCameraWorld').value.copy(camera.matrixWorld);
    camera.getWorldPosition(this.uniforms.get('uCameraPos').value);
  }
}

const EXPOSURE_FRAG = /* glsl */ `
uniform float uExposure;
void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  outputColor = vec4(max(inputColor.rgb, vec3(0.0)) * uExposure, inputColor.a);
}
`;

export class LinearExposureEffect extends Effect {
  constructor(exposure = 1.0) {
    super('LinearExposureEffect', EXPOSURE_FRAG, {
      blendFunction: BlendFunction.NORMAL,
      uniforms: new Map([['uExposure', new THREE.Uniform(exposure)]]),
    });
  }
}

const GRADE_FRAG = /* glsl */ `
uniform vec3 uShadowTint;
uniform vec3 uHighlightTint;
uniform float uSaturation;
uniform float uContrast;
uniform float uVignette;
uniform float uSpeedNorm;
uniform float uBoost;
uniform float uShoulder;
uniform float uEnabled;

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  if (uEnabled < 0.5) {
    outputColor = inputColor;
    return;
  }

  // Operate in perceptual sRGB-like curve so split-tone & contrast behave identically to film grading
  vec3 lin = max(inputColor.rgb, vec3(0.0));
  vec3 col = pow(lin, vec3(1.0 / 2.2));

  float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
  // Warm sun highlights / cool shadows split toning
  col *= mix(uShadowTint, uHighlightTint, smoothstep(0.08, 0.72, luma));

  // Natural saturation
  float luma2 = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = max(mix(vec3(luma2), col, uSaturation), vec3(0.0));

  // Subtle toe-preserving filmic S-curve (keeps deep asphalt shadows open instead of shifting black downward)
  float sWeight = clamp((uContrast - 1.0) * 3.0, 0.0, 0.22);
  vec3 sCurve = col * col * (3.0 - 2.0 * col);
  float toeProtect = smoothstep(0.04, 0.30, luma2);
  col = mix(col, sCurve, sWeight * toeProtect);

  // Soft highlight shoulder prevents bright sky/sun/clearcoat glints from hard-clipping white
  vec3 over = max(col - vec3(uShoulder), vec3(0.0));
  col = min(col, vec3(uShoulder)) + over / (vec3(1.0) + over * 6.5);

  // Gentle cinematic vignette (intensifies slightly at speed / boost)
  float dist = length(uv - 0.5);
  col *= 1.0 - smoothstep(0.48, 1.08, dist * 1.4) * (uVignette + uSpeedNorm * 0.07 + uBoost * 0.06);

  // Return linear color for downstream SMAA / Output sRGB encoding
  outputColor = vec4(pow(max(col, vec3(0.0)), vec3(2.2)), inputColor.a);
}
`;

export class CinematicGradeEffect extends Effect {
  constructor() {
    super('CinematicGradeEffect', GRADE_FRAG, {
      blendFunction: BlendFunction.NORMAL,
      uniforms: new Map([
        ['uShadowTint', new THREE.Uniform(new THREE.Vector3(0.985, 0.995, 1.015))],
        ['uHighlightTint', new THREE.Uniform(new THREE.Vector3(1.04, 1.00, 0.94))],
        ['uSaturation', new THREE.Uniform(1.03)],
        ['uContrast', new THREE.Uniform(1.05)],
        ['uVignette', new THREE.Uniform(0.14)],
        ['uSpeedNorm', new THREE.Uniform(0.0)],
        ['uBoost', new THREE.Uniform(0.0)],
        ['uShoulder', new THREE.Uniform(0.88)],
        ['uEnabled', new THREE.Uniform(1.0)],
      ]),
    });
  }
}

const SPEED_FX_FRAG = /* glsl */ `
uniform float uSpeedNorm;
uniform float uBoost;
uniform float uTime;

void mainImage(const in vec4 inputColor, const in vec2 uv, out vec4 outputColor) {
  // Protect the entire central tunnel (player car + distant road + horizon vanishing point) so forward vision stays 100% tack-sharp
  vec2 focusDelta = vec2((uv.x - 0.5) * 1.25, (uv.y - 0.48) * 1.35);
  float edgeMask = smoothstep(0.34, 0.66, length(focusDelta));
  if (edgeMask <= 0.001) {
    outputColor = inputColor;
    return;
  }

  vec2 center = vec2(0.5, 0.52);
  vec2 c = uv - center;
  float dist = length(c);
  vec2 dir = dist > 0.0001 ? c / dist : vec2(0.0);

  float warp = clamp(uSpeedNorm * uSpeedNorm + uBoost * 0.65, 0.0, 1.2);
  float blur = warp * edgeMask * (0.0085 + uBoost * 0.006);
  float ca = (uSpeedNorm * 0.00028 + uBoost * 0.00045) * edgeMask;

  vec3 col = ca > 0.00005 ? vec3(
    texture2D(inputBuffer, clamp(uv + dir * ca, vec2(0.001), vec2(0.999))).r,
    inputColor.g,
    texture2D(inputBuffer, clamp(uv - dir * ca, vec2(0.001), vec2(0.999))).b
  ) : inputColor.rgb;

  if (blur > 0.00025) {
    // 6-sample Gaussian-weighted peripheral radial motion blur along vanishing-point rays
    vec3 acc = col * 0.28;
    float wSum = 0.28;
    const float weights[6] = float[6](0.20, 0.17, 0.14, 0.10, 0.07, 0.04);
    for (int i = 0; i < 6; i++) {
      float t = float(i + 1) / 6.0;
      vec2 suv = clamp(uv - dir * blur * t, vec2(0.001), vec2(0.999));
      acc += texture2D(inputBuffer, suv).rgb * weights[i];
      wSum += weights[i];
    }
    col = acc / wSum;
  }

  outputColor = vec4(col, inputColor.a);
}
`;

export class SpeedFXEffect extends Effect {
  constructor() {
    super('SpeedFXEffect', SPEED_FX_FRAG, {
      blendFunction: BlendFunction.NORMAL,
      uniforms: new Map([
        ['uSpeedNorm', new THREE.Uniform(0.0)],
        ['uBoost', new THREE.Uniform(0.0)],
        ['uTime', new THREE.Uniform(0.0)],
      ]),
    });
  }
}
