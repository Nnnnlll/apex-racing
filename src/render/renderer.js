import * as THREE from 'three';
import {
  EffectComposer,
  RenderPass,
  EffectPass,
  BloomEffect,
  BlendFunction,
  ToneMappingEffect,
  ToneMappingMode,
  SMAAEffect,
  SMAAPreset,
  EdgeDetectionMode,
} from 'postprocessing';
import { N8AOPostPass } from 'n8ao';
import { QUALITY_PRESETS } from '../core/settings.js';
import {
  AerialPerspectiveEffect,
  LinearExposureEffect,
  CinematicGradeEffect,
  SpeedFXEffect,
} from './postEffects.js';

export class GameRenderer {
  constructor(canvas, scene, camera, qualityKey = 'high') {
    this.canvas = canvas;
    this.scene = scene;
    this.camera = camera;
    this.qualityKey = qualityKey;
    this.preset = QUALITY_PRESETS[qualityKey] || QUALITY_PRESETS.high;
    this.dynamicDprScale = 1.0;
    this._exposure = 0.88;
    this._bloomIntensity = 0.28;
    this._bloomThreshold = 1.15;
    this._aoIntensity = 1.4;
    this._showroomMode = false;
    this._savedGrade = null;
    this._savedAtmo = null;

    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: false,
      precision: 'highp',
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.info.autoReset = false;

    let rStr = '';
    try {
      const gl = this.renderer.getContext();
      const dbg = gl?.getExtension('WEBGL_debug_renderer_info');
      rStr = (dbg && gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) || gl?.getParameter(gl.RENDERER) || '';
    } catch { rStr = ''; }
    this.gpuRenderer = String(rStr || 'unknown');
    this.isSoftwareRenderer = /SwiftShader|llvmpipe|Software|Mesa OffScreen/i.test(this.gpuRenderer);
    this.isCoarsePointer = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;

    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.toneMappingExposure = this._exposure;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = this.preset.shadowsEnabled;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    const { w, h } = this._getViewportSize();
    this.renderer.setPixelRatio(this._computePixelRatio(qualityKey, this.preset));
    this.renderer.setSize(w, h, false);

    const db = this.renderer.getDrawingBufferSize(new THREE.Vector2());
    const pw = Math.max(1, db.x || w);
    const ph = Math.max(1, db.y || h);

    const gl = this.renderer.getContext();
    const hasHalfFloatRT = !!(this.renderer.capabilities.isWebGL2
      ? gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')
      : gl.getExtension('EXT_color_buffer_half_float'));

    this.composer = new EffectComposer(this.renderer, {
      frameBufferType: hasHalfFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType,
      multisampling: 0,
    });

    this.renderPass = new RenderPass(this.scene, this.camera);

    // Contact ambient occlusion (car underbody, guardrails, curbs, building bases)
    this.n8aoPass = new N8AOPostPass(this.scene, this.camera, pw, ph);
    // Prevent N8AO from auto-enabling transparencyAware triple-render + extra shadow passes
    this.n8aoPass.autoDetectTransparency = false;
    this.n8aoPass.configuration.transparencyAware = false;
    this.n8aoPass.configuration.aoRadius = 1.4;
    this.n8aoPass.configuration.distanceFalloff = 1.25;
    this.n8aoPass.configuration.intensity = this._aoIntensity;
    this.n8aoPass.configuration.color.setHex(0x1e2328);
    this.n8aoPass.configuration.halfRes = true;
    this.n8aoPass.configuration.screenSpaceRadius = false;
    this.n8aoPass.configuration.aoSamples = 12;
    this.n8aoPass.configuration.denoiseSamples = 4;
    this.n8aoPass.configuration.denoiseRadius = 8;
    this.n8aoPass.configuration.denoiseIterations = 2;

    // Pass 3: Aerial perspective + linear HDR exposure (runs before Bloom so Bloom sees true exposed/scattered HDR)
    this.aerialEffect = new AerialPerspectiveEffect();
    this.exposureEffect = new LinearExposureEffect(this._exposure);
    this.atmoPass = new EffectPass(this.camera, this.aerialEffect, this.exposureEffect);

    // Pass 4: Mipmap HDR Bloom + ACES Filmic Tone Mapping + split-tone color grading & highlight shoulder
    const initialBloomOn = this.preset.bloom !== undefined ? !!this.preset.bloom : this.preset.postMode === 'full';
    this.bloomEffect = new BloomEffect({
      blendFunction: initialBloomOn ? BlendFunction.SCREEN : BlendFunction.SKIP,
      mipmapBlur: true,
      luminanceThreshold: this._bloomThreshold,
      luminanceSmoothing: 0.22,
      intensity: this._bloomIntensity,
      radius: 0.68,
      levels: 5,
    });
    this.bloomEffect.luminancePass.resolution.scale = 0.5;
    const origBloomUpdate = this.bloomEffect.update.bind(this.bloomEffect);
    this.bloomEffect.update = (renderer, inputBuffer, deltaTime) => {
      if (this.bloomEffect.blendMode.blendFunction === BlendFunction.SKIP) return;
      origBloomUpdate(renderer, inputBuffer, deltaTime);
    };
    this.toneMappingEffect = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
    this.gradeEffect = new CinematicGradeEffect();
    this.postPass = new EffectPass(this.camera, this.bloomEffect, this.toneMappingEffect, this.gradeEffect);

    // Pass 5: SpeedFX (only enabled when speed/boost > 0 to save fill-rate when stationary/low-speed)
    this.speedEffect = new SpeedFXEffect();
    this.speedPass = new EffectPass(this.camera, this.speedEffect);
    this.speedPass.enabled = false;

    // Pass 6: SMAA anti-aliasing (also handles final linear -> sRGB output encoding)
    this.smaaEffect = new SMAAEffect({ preset: SMAAPreset.MEDIUM, edgeDetectionMode: EdgeDetectionMode.COLOR });
    this.smaaPass = new EffectPass(this.camera, this.smaaEffect);

    for (const p of [this.renderPass, this.n8aoPass, this.atmoPass, this.postPass, this.speedPass, this.smaaPass]) {
      this.composer.addPass(p);
    }

    this.applyQuality(qualityKey);
    this._onResize = this.resize.bind(this);
    window.addEventListener('resize', this._onResize);
    window.addEventListener('orientationchange', this._onResize);
    window.visualViewport?.addEventListener('resize', this._onResize);
  }

  usesAerialPerspective() {
    return this.preset.postMode !== 'off';
  }

  _getViewportSize() {
    return {
      w: Math.max(1, Math.round(window.visualViewport?.width || this.canvas?.clientWidth || window.innerWidth)),
      h: Math.max(1, Math.round(window.visualViewport?.height || this.canvas?.clientHeight || window.innerHeight)),
    };
  }

  _computePixelRatio(qualityKey, preset) {
    const native = Math.max(1, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);
    const { w, h } = this._getViewportSize();
    const longCss = Math.max(w, h);
    let cap = preset.pixelRatio;
    // Target crisp 1K+ long-edge resolution on mobile landscape screens without exceeding native DPR
    if (preset.targetLong && longCss > 0 && !this.isSoftwareRenderer) {
      const targetDpr = preset.targetLong / longCss;
      const maxCap = this.isCoarsePointer ? (qualityKey === 'ultra' ? 2.25 : qualityKey === 'high' ? 2.0 : 1.65) : 2.75;
      cap = Math.max(cap, Math.min(maxCap, targetDpr));
    }
    let dpr = Math.min(native, cap) * this.dynamicDprScale;
    const floor = this.isSoftwareRenderer && qualityKey === 'low' ? 0.72 : (preset.minDpr ?? 0.85);
    dpr = Math.max(Math.min(native, floor), dpr);
    if (this.isSoftwareRenderer && qualityKey === 'low') dpr = Math.min(dpr, 0.72);
    return Math.round(dpr * 100) / 100;
  }

  setDynamicDprScale(scale) {
    const s = Math.max(0.65, Math.min(1.0, Number(scale) || 1.0));
    if (Math.abs(s - this.dynamicDprScale) < 0.03) return;
    this.dynamicDprScale = s;
    this.renderer.setPixelRatio(this._computePixelRatio(this.qualityKey, this.preset));
    this.resize();
  }

  get maxAnisotropy() { return Math.min(16, this.renderer.capabilities.getMaxAnisotropy()); }

  applyQuality(qualityKey) {
    this.qualityKey = qualityKey;
    const p = QUALITY_PRESETS[qualityKey] || QUALITY_PRESETS.high;
    this.preset = p;
    this.dynamicDprScale = 1.0;
    this.renderer.setPixelRatio(this._computePixelRatio(qualityKey, p));
    this.renderer.shadowMap.enabled = p.shadowsEnabled;
    this.renderer.shadowMap.needsUpdate = true;

    const usePost = p.postMode !== 'off';
    this.renderer.toneMapping = usePost ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = this._exposure;

    const isFull = p.postMode === 'full';
    const isUltra = qualityKey === 'ultra';
    this.n8aoPass.enabled = isFull;
    if (isFull) {
      this.n8aoPass.configuration.aoSamples = isUltra ? 16 : 12;
      this.n8aoPass.configuration.denoiseSamples = isUltra ? 6 : 4;
      this.n8aoPass.configuration.intensity = this._showroomMode ? 1.45 : this._aoIntensity;
    }

    const bloomOn = p.bloom !== undefined ? !!p.bloom : isFull;
    const targetBloomBlend = bloomOn ? BlendFunction.SCREEN : BlendFunction.SKIP;
    if (this.bloomEffect.blendMode.blendFunction !== targetBloomBlend) {
      this.bloomEffect.blendMode.blendFunction = targetBloomBlend;
    }
    this.bloomEffect.blendMode.opacity.value = bloomOn ? 1.0 : 0.0;
    this.bloomEffect.intensity = bloomOn ? this._bloomIntensity : 0.0;

    this.smaaPass.enabled = !!p.aa;
    this.aerialEffect.uniforms.get('uEnabled').value = usePost && !this._showroomMode ? 1.0 : 0.0;
    this.speedPass.enabled = isFull && (this.speedEffect.uniforms.get('uSpeedNorm').value > 0.001 || this.speedEffect.uniforms.get('uBoost').value > 0.001);
    this.resize();
  }

  setSceneCamera(scene, camera) {
    this.scene = scene;
    this.camera = camera;
    this.composer.setMainScene(scene);
    this.composer.setMainCamera(camera);
    this.n8aoPass.scene = scene;
    this.n8aoPass.camera = camera;
  }

  setShowroomMode(on) {
    this._showroomMode = !!on;
    this.aerialEffect.uniforms.get('uEnabled').value = this.preset.postMode !== 'off' && !this._showroomMode ? 1.0 : 0.0;
    this.n8aoPass.configuration.intensity = this._showroomMode ? 1.45 : this._aoIntensity;
    if (this._showroomMode) {
      const gu = this.gradeEffect.uniforms;
      gu.get('uShadowTint').value.set(0.98, 0.99, 1.02);
      gu.get('uHighlightTint').value.set(1.02, 1.01, 0.99);
      gu.get('uSaturation').value = 1.04;
      gu.get('uContrast').value = 1.02;
      gu.get('uVignette').value = 0.08;
      gu.get('uShoulder').value = 0.90;
    } else if (this._savedGrade) {
      this.setColorGrade(this._savedGrade);
    }
  }

  setExposure(exp) {
    this._exposure = exp;
    this.exposureEffect.uniforms.get('uExposure').value = exp;
    this.renderer.toneMappingExposure = exp;
  }

  setBloomStrength(str) {
    this._bloomIntensity = str;
    const bloomOn = this.preset.bloom !== undefined ? !!this.preset.bloom : this.preset.postMode === 'full';
    this.bloomEffect.intensity = bloomOn ? str : 0.0;
  }

  setBloomConfig({ intensity, threshold } = {}) {
    if (intensity !== undefined) this.setBloomStrength(intensity);
    if (threshold !== undefined) {
      this._bloomThreshold = threshold;
      this.bloomEffect.luminanceMaterial.threshold = threshold;
    }
  }

  setAtmosphere(cfg = {}) {
    this._savedAtmo = cfg;
    const u = this.aerialEffect.uniforms;
    if (cfg.sunDir) u.get('uSunDir').value.copy(cfg.sunDir).normalize();
    if (cfg.horizonColor !== undefined) u.get('uHorizonColor').value.copy(cfg.horizonColor);
    if (cfg.midColor !== undefined) u.get('uMidColor').value.copy(cfg.midColor);
    if (cfg.zenithColor !== undefined) u.get('uZenithColor').value.copy(cfg.zenithColor);
    if (cfg.sunGlowColor !== undefined) u.get('uSunGlowColor').value.copy(cfg.sunGlowColor);
    if (cfg.density !== undefined) u.get('uDensity').value = cfg.density;
    if (cfg.heightFalloff !== undefined) u.get('uHeightFalloff').value = cfg.heightFalloff;
    if (cfg.baseHeight !== undefined) u.get('uBaseHeight').value = cfg.baseHeight;
    if (cfg.mieStrength !== undefined) u.get('uMieStrength').value = cfg.mieStrength;
    if (cfg.miePower !== undefined) u.get('uMiePower').value = cfg.miePower;
    if (cfg.maxOpacity !== undefined) u.get('uMaxOpacity').value = cfg.maxOpacity;
    if (cfg.aoColor !== undefined) this.n8aoPass.configuration.color.setHex(cfg.aoColor);
    if (cfg.aoIntensity !== undefined) {
      this._aoIntensity = cfg.aoIntensity;
      if (!this._showroomMode) this.n8aoPass.configuration.intensity = cfg.aoIntensity;
    }
    u.get('uEnabled').value = this.preset.postMode !== 'off' && !this._showroomMode ? 1.0 : 0.0;
  }

  setColorGrade(cfg = {}) {
    this._savedGrade = cfg;
    if (this._showroomMode) return;
    const u = this.gradeEffect.uniforms;
    if (cfg.shadowTint) u.get('uShadowTint').value.set(cfg.shadowTint[0], cfg.shadowTint[1], cfg.shadowTint[2]);
    if (cfg.highlightTint) u.get('uHighlightTint').value.set(cfg.highlightTint[0], cfg.highlightTint[1], cfg.highlightTint[2]);
    if (cfg.saturation !== undefined) u.get('uSaturation').value = cfg.saturation;
    if (cfg.contrast !== undefined) u.get('uContrast').value = cfg.contrast;
    if (cfg.vignette !== undefined) u.get('uVignette').value = cfg.vignette;
    if (cfg.shoulder !== undefined) u.get('uShoulder').value = cfg.shoulder;
  }

  setSpeedFX(speedMs, boostFactor = 0, elapsed = 0) {
    const sNorm = Math.max(0, Math.min(1, (speedMs - 30) / 55));
    const bNorm = Math.max(0, Math.min(1, boostFactor));
    this.gradeEffect.uniforms.get('uSpeedNorm').value = sNorm;
    this.gradeEffect.uniforms.get('uBoost').value = bNorm;
    const su = this.speedEffect.uniforms;
    su.get('uSpeedNorm').value = sNorm;
    su.get('uBoost').value = bNorm;
    su.get('uTime').value = elapsed;
    this.speedPass.enabled = this.preset.postMode === 'full' && (sNorm > 0.001 || bNorm > 0.001);
  }

  resize() {
    const { w, h } = this._getViewportSize();
    if (w <= 0 || h <= 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    if (this.preset.postMode !== 'off') {
      this.composer.setSize(w, h, false);
    }
  }

  warmup(scene = this.scene, camera = this.camera) {
    if (!scene || !camera) return;
    if (scene !== this.scene || camera !== this.camera) {
      this.setSceneCamera(scene, camera);
    }
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    try {
      this.renderer.compile(scene, camera);
    } catch {
      // ignore driver-specific compile warnings
    }
    this.render();
  }

  render() {
    this.renderer.info.reset();
    if (this.preset.postMode === 'off') {
      this.renderer.render(this.scene, this.camera);
    } else {
      this.aerialEffect.syncCamera(this.camera);
      this.composer.render();
    }
  }

  getInfo() {
    const { render, memory } = this.renderer.info;
    return { calls: render.calls, triangles: render.triangles, geometries: memory.geometries, textures: memory.textures };
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('orientationchange', this._onResize);
    window.visualViewport?.removeEventListener('resize', this._onResize);
    this.composer.dispose();
    this.renderer.dispose();
  }
}
