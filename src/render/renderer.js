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

    const coarseInit = typeof window !== 'undefined' && !!window.matchMedia?.('(pointer: coarse)').matches;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: coarseInit,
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

    // Mobile uses native hardware 4x MSAA direct rendering (1 forward pass instead of ~18 HalfFloat FBO passes)
    // for locked 120 FPS, low thermals, and razor-sharp distant lines; desktop keeps full EffectComposer pipeline.
    this._useDirectMobile = this.isCoarsePointer && !this.isSoftwareRenderer;
    this.composer = new EffectComposer(this.renderer, {
      frameBufferType: hasHalfFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType,
      multisampling: 0,
    });
    this._shadowFrame = 0;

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
    this.n8aoPass.configuration.neuralDenoise = false;
    this.n8aoPass.configuration.aoSamples = this.isCoarsePointer ? 6 : 12;
    this.n8aoPass.configuration.denoiseSamples = this.isCoarsePointer ? 3 : 4;
    this.n8aoPass.configuration.denoiseRadius = 8;
    this.n8aoPass.configuration.denoiseIterations = this.isCoarsePointer ? 1 : 2;

    // Shared effect instances (never duplicated)
    this.aerialEffect = new AerialPerspectiveEffect();
    this.exposureEffect = new LinearExposureEffect(this._exposure);
    const initialBloomOn = this.preset.bloom !== undefined ? !!this.preset.bloom : this.preset.postMode === 'full';
    const bloomScale = this.isCoarsePointer ? 0.35 : 0.5;
    this.bloomEffect = new BloomEffect({
      blendFunction: initialBloomOn ? BlendFunction.SCREEN : BlendFunction.SKIP,
      mipmapBlur: true,
      luminanceThreshold: this._bloomThreshold,
      luminanceSmoothing: 0.22,
      intensity: this._bloomIntensity,
      radius: 0.68,
      levels: this.isCoarsePointer ? 3 : 5,
      resolutionScale: bloomScale,
    });
    this.bloomEffect.luminancePass.resolution.scale = bloomScale;
    const origBloomUpdate = this.bloomEffect.update.bind(this.bloomEffect);
    this.bloomEffect.update = (renderer, inputBuffer, deltaTime) => {
      if (this.bloomEffect.blendMode.blendFunction === BlendFunction.SKIP) return;
      origBloomUpdate(renderer, inputBuffer, deltaTime);
    };
    this.toneMappingEffect = new ToneMappingEffect({ mode: ToneMappingMode.ACES_FILMIC });
    this.gradeEffect = new CinematicGradeEffect();

    // Bloom-enabled path (high / ultra): Aerial + Exposure runs before Bloom so Bloom sees true exposed HDR
    this.atmoPass = new EffectPass(this.camera, this.aerialEffect, this.exposureEffect);
    this.postPass = new EffectPass(this.camera, this.bloomEffect, this.toneMappingEffect, this.gradeEffect);

    // Merged single-pass path (medium / no-Bloom): eliminates an entire full-screen HalfFloat read/write!
    this.mergedPostPass = new EffectPass(
      this.camera,
      this.aerialEffect,
      this.exposureEffect,
      this.toneMappingEffect,
      this.gradeEffect
    );

    // SpeedFX (only enabled when speed/boost > 0 on full postMode to save fill-rate)
    this.speedEffect = new SpeedFXEffect();
    this.speedPass = new EffectPass(this.camera, this.speedEffect);
    this.speedPass.enabled = false;

    // SMAA anti-aliasing (MEDIUM + COLOR keeps distant thin lines, gantries & curbs sharp)
    this.smaaEffect = new SMAAEffect({
      preset: SMAAPreset.MEDIUM,
      edgeDetectionMode: EdgeDetectionMode.COLOR,
    });
    this.smaaPass = new EffectPass(this.camera, this.smaaEffect);

    for (const p of [
      this.renderPass,
      this.n8aoPass,
      this.atmoPass,
      this.postPass,
      this.mergedPostPass,
      this.speedPass,
      this.smaaPass,
    ]) {
      this.composer.addPass(p);
    }

    this.applyQuality(qualityKey);
    this._onResize = this.resize.bind(this);
    window.addEventListener('resize', this._onResize);
    window.addEventListener('orientationchange', this._onResize);
    window.visualViewport?.addEventListener('resize', this._onResize);
  }

  usesAerialPerspective() {
    return !this._useDirectMobile && this.preset.postMode !== 'off';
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
    // Mobile-tuned pixel caps save 30-45% fragment fill-rate & thermal throttling at 120Hz
    // while keeping desktop resolution caps unchanged.
    if (this.isCoarsePointer && !this.isSoftwareRenderer) {
      const mobileTargetLong = qualityKey === 'ultra' ? 2160 : qualityKey === 'high' ? 1920 : qualityKey === 'medium' ? 1600 : 1280;
      const mobileMaxCap = qualityKey === 'ultra' ? 2.25 : qualityKey === 'high' ? 2.0 : qualityKey === 'medium' ? 1.75 : 1.0;
      const mobileMinDpr = qualityKey === 'ultra' ? 1.5 : qualityKey === 'high' ? 1.35 : qualityKey === 'medium' ? 1.25 : 0.85;
      const targetDpr = longCss > 0 ? mobileTargetLong / longCss : cap;
      cap = Math.min(mobileMaxCap, Math.max(mobileMinDpr, targetDpr));
      let dpr = Math.min(native, cap) * this.dynamicDprScale;
      dpr = Math.max(Math.min(native, mobileMinDpr), dpr);
      return Math.round(dpr * 100) / 100;
    }

    if (preset.targetLong && longCss > 0 && !this.isSoftwareRenderer) {
      const targetDpr = preset.targetLong / longCss;
      cap = Math.max(cap, Math.min(2.75, targetDpr));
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
    this.renderer.shadowMap.autoUpdate = true;
    this.renderer.shadowMap.needsUpdate = true;

    const usePost = !this._useDirectMobile && p.postMode !== 'off';
    this.renderer.toneMapping = usePost ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = this._exposure;

    const isFull = usePost && p.postMode === 'full';
    const isUltra = qualityKey === 'ultra';
    this.n8aoPass.enabled = isFull;
    if (isFull) {
      this.n8aoPass.configuration.neuralDenoise = false;
      this.n8aoPass.configuration.aoSamples = isUltra ? 16 : 12;
      this.n8aoPass.configuration.denoiseSamples = isUltra ? 6 : 4;
      this.n8aoPass.configuration.denoiseIterations = 2;
      this.n8aoPass.configuration.intensity = this._showroomMode ? 1.45 : this._aoIntensity;
    }

    const bloomOn = usePost && (p.bloom !== undefined ? !!p.bloom : isFull);
    const targetBloomBlend = bloomOn ? BlendFunction.SCREEN : BlendFunction.SKIP;
    if (this.bloomEffect.blendMode.blendFunction !== targetBloomBlend) {
      this.bloomEffect.blendMode.blendFunction = targetBloomBlend;
    }
    this.bloomEffect.blendMode.opacity.value = bloomOn ? 1.0 : 0.0;
    this.bloomEffect.intensity = bloomOn ? this._bloomIntensity : 0.0;

    // Select split HDR Bloom path vs. merged single-pass path (desktop only; mobile uses direct 4x MSAA)
    this.atmoPass.enabled = usePost && bloomOn;
    this.postPass.enabled = usePost && bloomOn;
    this.mergedPostPass.enabled = usePost && !bloomOn;

    this.smaaPass.enabled = usePost && !!p.aa;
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
    // Keep subtle speed vignette in CinematicGradeEffect from ~108 km/h,
    // but only engage the fullscreen SpeedFX pass above ~220 km/h (61 m/s) or during boost.
    const gradeSpeedNorm = Math.max(0, Math.min(1, (speedMs - 30) / 55));
    const fxSpeedNorm = Math.max(0, Math.min(1, (speedMs - 61) / 34));
    const bNorm = Math.max(0, Math.min(1, boostFactor));
    this.gradeEffect.uniforms.get('uSpeedNorm').value = gradeSpeedNorm;
    this.gradeEffect.uniforms.get('uBoost').value = bNorm;
    const su = this.speedEffect.uniforms;
    su.get('uSpeedNorm').value = fxSpeedNorm;
    su.get('uBoost').value = bNorm;
    su.get('uTime').value = elapsed;
    this.speedPass.enabled = this.preset.postMode === 'full' && (fxSpeedNorm > 0.001 || bNorm > 0.001);
  }

  resize() {
    const { w, h } = this._getViewportSize();
    if (w <= 0 || h <= 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    if (!this._useDirectMobile && this.preset.postMode !== 'off') {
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

  prepareShadowStep(dt = 0.016) {
    if (!this.renderer.shadowMap.enabled) return false;
    if (this.renderer.shadowMap.autoUpdate) return true;
    this._shadowFrame = (this._shadowFrame + 1) & 1;
    // At >70 FPS on mobile, update shadows on alternating frames (~60Hz shadow refresh) to halve shadow GPU cost;
    // at <=60 FPS or showroom/warmup, update every frame.
    const shouldUpdate = this._showroomMode || !(dt > 0 && dt < 0.014) || this._shadowFrame === 0;
    if (shouldUpdate) this.renderer.shadowMap.needsUpdate = true;
    return shouldUpdate;
  }

  render() {
    this.renderer.info.reset();
    if (this._useDirectMobile || this.preset.postMode === 'off') {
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
