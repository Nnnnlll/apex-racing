import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { QUALITY_PRESETS } from '../core/settings.js';

const SpeedFXShader = {
  uniforms: { tDiffuse: { value: null }, uSpeedNorm: { value: 0 }, uBoost: { value: 0 }, uVignette: { value: 0.14 } },
  vertexShader: `varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader: `uniform sampler2D tDiffuse;uniform float uSpeedNorm,uBoost,uVignette;varying vec2 vUv;
    void main(){
      vec2 c=vUv-.5; float dist=length(c); vec2 dir=dist>.0001?c/dist:vec2(0.);
      float warp=clamp(uSpeedNorm*uSpeedNorm+uBoost*.7,0.,1.2);
      float blur=warp*smoothstep(.24,.82,dist)*(.007+uBoost*.005);
      float ca=(.00018+uSpeedNorm*.00045+uBoost*.0008)*dist;
      vec3 col=vec3(texture2D(tDiffuse,vUv+dir*ca).r,texture2D(tDiffuse,vUv).g,texture2D(tDiffuse,vUv-dir*ca).b);
      if(blur>.0003){
        for(int i=1;i<5;i++) col+=texture2D(tDiffuse,vUv-dir*blur*(float(i)/4.)).rgb;
        col/=5.;
      }
      col*=1.-smoothstep(.48,1.08,dist*1.4)*(uVignette+uSpeedNorm*.07+uBoost*.06);
      gl_FragColor=vec4(col,1.);
    }`,
};

export class GameRenderer {
  constructor(canvas, scene, camera, qualityKey = 'high') {
    this.canvas = canvas; this.scene = scene; this.camera = camera;
    this.qualityKey = qualityKey;
    this.preset = QUALITY_PRESETS[qualityKey] || QUALITY_PRESETS.high;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: qualityKey !== 'low', powerPreference: 'high-performance', stencil: false });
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

    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = this.preset.shadowsEnabled;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    const { w, h } = this._getViewportSize();
    this.renderer.setPixelRatio(this._computePixelRatio(qualityKey, this.preset));
    this.renderer.setSize(w, h, false);

    const pw = this.preset.postMode === 'off' ? 1 : w, ph = this.preset.postMode === 'off' ? 1 : h;
    const rt = new THREE.WebGLRenderTarget(pw, ph, { type: THREE.HalfFloatType, samples: 0 });
    this.composer = new EffectComposer(this.renderer, rt);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(pw, ph), 0.16, 0.28, 1.18);
    this.speedPass = new ShaderPass(SpeedFXShader);
    this.outputPass = new OutputPass();
    this.smaaPass = new SMAAPass();
    for (const p of [this.renderPass, this.bloomPass, this.speedPass, this.outputPass, this.smaaPass]) this.composer.addPass(p);

    this.applyQuality(qualityKey);
    this._onResize = this.resize.bind(this);
    window.addEventListener('resize', this._onResize);
    window.addEventListener('orientationchange', this._onResize);
    window.visualViewport?.addEventListener('resize', this._onResize);
  }

  _getViewportSize() {
    return {
      w: Math.max(1, Math.round(window.visualViewport?.width || this.canvas?.clientWidth || window.innerWidth)),
      h: Math.max(1, Math.round(window.visualViewport?.height || this.canvas?.clientHeight || window.innerHeight)),
    };
  }

  _computePixelRatio(qualityKey, preset) {
    let dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, preset.pixelRatio);
    if (this.isSoftwareRenderer && qualityKey === 'low') dpr = Math.min(dpr, 0.72);
    else if (!this.isSoftwareRenderer && this.isCoarsePointer) dpr = Math.min(dpr, 1.5);
    return dpr;
  }

  get maxAnisotropy() { return Math.min(8, this.renderer.capabilities.getMaxAnisotropy()); }

  applyQuality(qualityKey) {
    this.qualityKey = qualityKey;
    const p = QUALITY_PRESETS[qualityKey] || QUALITY_PRESETS.high;
    this.preset = p;
    this.renderer.setPixelRatio(this._computePixelRatio(qualityKey, p));
    this.renderer.shadowMap.enabled = p.shadowsEnabled;
    this.renderer.shadowMap.needsUpdate = true;
    this.bloomPass.enabled = p.postMode === 'full' || p.postMode === 'partial';
    this.speedPass.enabled = p.postMode === 'full';
    this.smaaPass.enabled = p.aa;
    this.resize();
  }

  setSceneCamera(scene, camera) {
    this.scene = scene; this.camera = camera;
    this.renderPass.scene = scene; this.renderPass.camera = camera;
  }

  setExposure(exp) { this.renderer.toneMappingExposure = exp; }
  setBloomStrength(str) { this.bloomPass.strength = str; }

  setSpeedFX(speedMs, boostFactor = 0) {
    this.speedPass.uniforms.uSpeedNorm.value = Math.max(0, Math.min(1, (speedMs - 36) / 56));
    this.speedPass.uniforms.uBoost.value = Math.max(0, Math.min(1, boostFactor));
  }

  resize() {
    const { w, h } = this._getViewportSize();
    if (w <= 0 || h <= 0) return;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(w, h, false);
    if (this.preset.postMode !== 'off') {
      const dpr = this.renderer.getPixelRatio();
      this.composer.setPixelRatio(dpr);
      this.composer.setSize(w, h);
      if (this.bloomPass.enabled) this.bloomPass.setSize(w, h);
      if (this.smaaPass.enabled) this.smaaPass.setSize(w * dpr, h * dpr);
    }
  }

  render() {
    this.renderer.info.reset();
    if (this.preset.postMode === 'off') this.renderer.render(this.scene, this.camera);
    else this.composer.render();
  }

  getInfo() {
    const { render, memory } = this.renderer.info;
    return { calls: render.calls, triangles: render.triangles, geometries: memory.geometries, textures: memory.textures };
  }

  dispose() {
    window.removeEventListener('resize', this._onResize);
    window.removeEventListener('orientationchange', this._onResize);
    window.visualViewport?.removeEventListener('resize', this._onResize);
    this.composer.dispose(); this.renderer.dispose();
  }
}
