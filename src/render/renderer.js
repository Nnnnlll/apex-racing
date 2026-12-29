import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { QUALITY_PRESETS } from '../core/settings.js';

const SpeedFXShader = {
  uniforms: { tDiffuse: { value: null }, uSpeedNorm: { value: 0 }, uBoost: { value: 0 }, uVignette: { value: 0.14 }, uTime: { value: 0 } },
  vertexShader: `varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
  fragmentShader: `uniform sampler2D tDiffuse;uniform float uSpeedNorm,uBoost,uVignette,uTime;varying vec2 vUv;
    float hash1(float n){return fract(sin(n)*43758.5453123);}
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
      float streakMask=max(smoothstep(.28,.95,uSpeedNorm)*.045,smoothstep(.08,1.,uBoost)*.07);
      if(streakMask>.002&&dist>.38){
        float ang=atan(c.y,c.x);
        float bin=floor((ang+3.14159265)*14.);
        float rnd=hash1(bin+floor(uTime*18.)*.17);
        float rad=smoothstep(.40,.72,dist);
        float line=smoothstep(.84,.98,fract(ang*22.+sin(bin*3.1)*2.))*step(.52,rnd);
        float pulse=.6+.4*sin(dist*24.-uTime*28.+rnd*6.28);
        col=mix(col,vec3(.86,.94,1.),line*rad*pulse*streakMask);
      }
      float luma=dot(col,vec3(.2126,.7152,.0722));
      col*=mix(vec3(.96,.99,1.05),vec3(1.04,1.00,.95),smoothstep(.05,.75,luma));
      col=max(mix(vec3(luma),col,1.08),vec3(0.));
      col*=1.-smoothstep(.48,1.08,dist*1.4)*(uVignette+uSpeedNorm*.07+uBoost*.06);
      gl_FragColor=vec4(col,1.);
    }`,
};

export class GameRenderer {
  constructor(canvas, scene, camera, qualityKey = 'high') {
    this.canvas = canvas; this.scene = scene; this.camera = camera;
    this.qualityKey = qualityKey;
    this.preset = QUALITY_PRESETS[qualityKey] || QUALITY_PRESETS.high;
    this.dynamicDprScale = 1.0;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, precision: 'highp', powerPreference: 'high-performance', stencil: false });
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
    this.renderer.shadowMap.type = THREE.PCFShadowMap;

    const { w, h } = this._getViewportSize();
    this.renderer.setPixelRatio(this._computePixelRatio(qualityKey, this.preset));
    this.renderer.setSize(w, h, false);

    const pw = this.preset.postMode === 'off' ? 1 : w, ph = this.preset.postMode === 'off' ? 1 : h;
    const gl = this.renderer.getContext();
    const hasHalfFloatRT = !!(this.renderer.capabilities.isWebGL2
      ? gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')
      : gl.getExtension('EXT_color_buffer_half_float'));
    const rt = new THREE.WebGLRenderTarget(pw, ph, { type: hasHalfFloatRT ? THREE.HalfFloatType : THREE.UnsignedByteType, samples: 0 });
    this.composer = new EffectComposer(this.renderer, rt);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.bloomPass = new UnrealBloomPass(new THREE.Vector2(pw, ph), 0.16, 0.28, 1.45);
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
    this.bloomPass.enabled = p.bloom !== undefined ? !!p.bloom : (p.postMode === 'full' || p.postMode === 'partial');
    this.speedPass.enabled = p.postMode === 'full';
    this.smaaPass.enabled = !!p.aa;
    this.resize();
  }

  setSceneCamera(scene, camera) {
    this.scene = scene; this.camera = camera;
    this.renderPass.scene = scene; this.renderPass.camera = camera;
  }

  setExposure(exp) { this.renderer.toneMappingExposure = exp; }
  setBloomStrength(str) { this.bloomPass.strength = str; }

  setSpeedFX(speedMs, boostFactor = 0, elapsed = 0) {
    this.speedPass.uniforms.uSpeedNorm.value = Math.max(0, Math.min(1, (speedMs - 36) / 56));
    this.speedPass.uniforms.uBoost.value = Math.max(0, Math.min(1, boostFactor));
    this.speedPass.uniforms.uTime.value = elapsed;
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
      if (this.bloomPass.enabled) this.bloomPass.setSize(Math.max(1, Math.round(w * dpr * 0.5)), Math.max(1, Math.round(h * dpr * 0.5)));
      if (this.smaaPass.enabled) this.smaaPass.setSize(Math.max(1, Math.round(w * dpr)), Math.max(1, Math.round(h * dpr)));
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
