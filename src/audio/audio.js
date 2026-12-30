const TWO_PI = Math.PI * 2;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a, b, t) => a + (b - a) * t;
const safeNum = (v, fb = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fb);
const NOISE_SPEED_MIN = 2.2;
const NOISE_SPEED_FULL = 5.5;
const smoothstep = (edge0, edge1, x) => {
  if (x <= edge0) return 0;
  if (x >= edge1) return 1;
  const t = (x - edge0) / (edge1 - edge0);
  return t * t * (3 - 2 * t);
};

const CAR_AUDIO_PROFILES = {
  rosso_gt: {
    harmonics: [0, 1.0, 0.52, 0.24, 0.11, 0.045, 0.015],
    osc2Type: 'sine', osc3Type: 'triangle',
    cylMult: 2.35, subRatio: 0.5, harmRatio: 1.5,
    mix: [0.46, 0.36, 0.10], drive: 1.25,
    baseLp: 260, throttleLp: 820, rpmLp: 0.075, maxLp: 1550, baseQ: 0.65,
    engLevel: 0.24, boostLevel: 0.27,
    whineType: 'none', whineLevel: 0, hasBov: false,
    shiftPop: 0.38, shiftThump: 0.18,
  },
  nero_gt3: {
    harmonics: [0, 1.0, 0.44, 0.30, 0.16, 0.065, 0.02],
    osc2Type: 'sine', osc3Type: 'triangle',
    cylMult: 2.65, subRatio: 0.5, harmRatio: 1.5,
    mix: [0.44, 0.32, 0.14], drive: 1.40,
    baseLp: 300, throttleLp: 960, rpmLp: 0.085, maxLp: 1650, baseQ: 0.72,
    engLevel: 0.25, boostLevel: 0.28,
    whineType: 'gearbox', whineLevel: 0.025, hasBov: false,
    shiftPop: 0.52, shiftThump: 0.21,
  },
  bianco_hyper: {
    harmonics: [0, 1.0, 0.62, 0.20, 0.09, 0.03, 0.01],
    osc2Type: 'sine', osc3Type: 'triangle',
    cylMult: 2.05, subRatio: 0.5, harmRatio: 1.333,
    mix: [0.48, 0.38, 0.10], drive: 1.32,
    baseLp: 240, throttleLp: 760, rpmLp: 0.07, maxLp: 1450, baseQ: 0.68,
    engLevel: 0.26, boostLevel: 0.29,
    whineType: 'turbo', whineLevel: 0.032, hasBov: true,
    shiftPop: 0.45, shiftThump: 0.19,
  },
};

function makeWarmWave(ctx, harmonics) {
  if (!ctx || typeof ctx.createPeriodicWave !== 'function' || !Array.isArray(harmonics)) return null;
  const real = new Float32Array(harmonics.length);
  const imag = new Float32Array(harmonics);
  return ctx.createPeriodicWave(real, imag);
}

function makeClipCurve(k = 1.3, n = 512) {
  const c = new Float32Array(n), norm = Math.tanh(k);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(k * (x + 0.025 * x * x)) / norm; }
  return c;
}

function makeNoiseBuffer(ctx, sec = 2.0) {
  const len = Math.max(1, Math.floor(ctx.sampleRate * sec));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.997 * b0 + w * 0.029; b1 = 0.985 * b1 + w * 0.032; b2 = 0.95 * b2 + w * 0.048;
    d[i] = clamp(w * 0.28 + (b0 + b1 + b2) * 1.9, -1, 1);
  }
  return buf;
}

export class AudioEngine {
  constructor() {
    this._ctx = null; this._supported = true; this._initialized = false; this._disposed = false;
    this._masterVolume = 0.8; this._sfxVolume = 0.9; this._muted = false;
    this._sources = []; this._noiseBuffer = null; this._engWaves = {};
    this._prevThrottle = 0; this._revPhase = 0; this._popCd = 0;
    this._carId = 'rosso_gt'; this._cameraMode = 'chase';
    this._wetFactor = 0; this._turboSpool = 0; this._bovCd = 0;
    this._gainStates = new WeakMap();
    this._drivingGains = [];
    this._carAudioAccum = Infinity;
    this._aiAudioAccum = Infinity;
    this._wasAboveNoiseMin = false;
    this._aiWasActive = false;
  }

  _ready() { return this._initialized && !this._disposed && this._ctx !== null; }
  _gain(ctx, v = 0) { const g = ctx.createGain(); g.gain.value = v; return g; }
  _filt(ctx, type, freq, q = 1) { const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q; return f; }
  _osc(ctx, type, freq) { const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq; o.start(); this._sources.push(o); return o; }
  _loopNoise(ctx, off = 0) {
    const s = ctx.createBufferSource(); s.buffer = this._noiseBuffer; s.loop = true;
    s.start(0, off % this._noiseBuffer.duration); this._sources.push(s); return s;
  }
  _profile() { return CAR_AUDIO_PROFILES[this._carId] || CAR_AUDIO_PROFILES.rosso_gt; }

  _holdParam(param, now) {
    try {
      if (typeof param.cancelAndHoldAtTime === 'function') {
        param.cancelAndHoldAtTime(now);
        return;
      }
    } catch { /* fallback below */ }
    const cur = safeNum(param.value, 0);
    param.cancelScheduledValues?.(now);
    param.setValueAtTime?.(cur, now);
  }

  _setNoiseGain(gainNode, target, now, tau, rampOut = 0.03) {
    const param = gainNode?.gain;
    if (!param) return;
    const safeTarget = target > 0 ? target : 0;
    let st = this._gainStates.get(gainNode);
    if (!st) {
      st = { active: false, zeroEnd: -Infinity, zeroLocked: false };
      this._gainStates.set(gainNode, st);
    }
    if (safeTarget > 0) {
      if (!st.active) this._holdParam(param, now);
      param.setTargetAtTime(safeTarget, now, tau);
      st.active = true;
      st.zeroEnd = -Infinity;
      st.zeroLocked = false;
    } else if (st.active) {
      // Smoothly ramp to exact 0.0 (zero click, zero setTargetAtTime asymptotic tail)
      this._holdParam(param, now);
      if (typeof param.linearRampToValueAtTime === 'function') {
        param.linearRampToValueAtTime(0, now + rampOut);
        if (typeof param.setValueAtTime === 'function') param.setValueAtTime(0, now + rampOut + 0.001);
      } else if (typeof param.setValueAtTime === 'function') {
        param.setValueAtTime(0, now);
      } else {
        param.setTargetAtTime(0, now, 0.01);
      }
      st.active = false;
      st.zeroEnd = now + rampOut;
      st.zeroLocked = false;
    } else if (!st.zeroLocked && now >= st.zeroEnd) {
      if (safeNum(param.value, 0) !== 0 || st.zeroEnd === -Infinity) {
        param.cancelScheduledValues?.(now);
        if (typeof param.setValueAtTime === 'function') param.setValueAtTime(0, now);
        else param.value = 0;
        st.zeroEnd = now;
      }
      st.zeroLocked = true;
    }
  }

  init() {
    if (this._initialized || this._disposed || !this._supported) return this._initialized;
    const AC = (typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext))
      || (typeof globalThis !== 'undefined' && (globalThis.AudioContext || globalThis.webkitAudioContext));
    if (!AC) { this._supported = false; return false; }
    try {
      const ctx = new AC(); this._ctx = ctx;
      this._gainStates = new WeakMap();
      const comp = ctx.createDynamicsCompressor();
      // Gentle peak-safety glue: keeps idle engine clean without pumping micro-level noise floors
      comp.threshold.value = -6; comp.knee.value = 12; comp.ratio.value = 3; comp.attack.value = 0.008; comp.release.value = 0.18;
      comp.connect(ctx.destination);
      this._compressor = comp;
      this._masterGain = this._gain(ctx, this._muted ? 0 : this._masterVolume);
      this._sfxGain = this._gain(ctx, this._sfxVolume);
      this._sfxGain.connect(this._masterGain).connect(comp);

      // Driving bus: deeper anti-harsh presence dip + smooth top-end rolloff + warm lowshelf body
      this._cabinFilter = this._filt(ctx, 'lowpass', 3600, 0.60);
      this._antiHarsh = this._filt(ctx, 'peaking', 2800, 0.85);
      this._antiHarsh.gain.value = -6.5;
      this._cabinBass = this._filt(ctx, 'lowshelf', 130, 0.7);
      this._cabinBass.gain.value = 4.0;
      this._cabinFilter.connect(this._antiHarsh).connect(this._cabinBass).connect(this._sfxGain);

      this._noiseBuffer = makeNoiseBuffer(ctx, 2.2);
      this._engWaves = {};
      for (const [id, prof] of Object.entries(CAR_AUDIO_PROFILES)) {
        const w = makeWarmWave(ctx, prof.harmonics);
        if (w) this._engWaves[id] = w;
      }

      // Warm band-limited harmonic engine synth + gentle waveshaper + cascaded -24dB/oct lowpass
      const mix = this._gain(ctx, 1);
      this._engShaper = ctx.createWaveShaper();
      this._engShaper.curve = makeClipCurve(1.25); this._engShaper.oversample = '2x';
      this._engOsc1 = this._osc(ctx, 'triangle', 60);
      this._engOsc2 = this._osc(ctx, 'sine', 30);
      this._engOsc3 = this._osc(ctx, 'triangle', 90);
      this._engMix1 = this._gain(ctx, 0.46);
      this._engMix2 = this._gain(ctx, 0.36);
      this._engMix3 = this._gain(ctx, 0.10);
      this._engOsc1.connect(this._engMix1).connect(mix);
      this._engOsc2.connect(this._engMix2).connect(mix);
      this._engOsc3.connect(this._engMix3).connect(mix);

      // Warm low-mid exhaust airflow / rumble layer
      this._engNoiseFilter = this._filt(ctx, 'bandpass', 240, 0.85);
      this._engNoiseGain = this._gain(ctx, 0);
      this._loopNoise(ctx, 0.17).connect(this._engNoiseFilter).connect(this._engNoiseGain).connect(mix);

      this._engFilter = this._filt(ctx, 'lowpass', 360, 0.65);
      this._engFilter2 = this._filt(ctx, 'lowpass', 420, 0.60);
      this._engGain = this._gain(ctx, 0);
      mix.connect(this._engShaper).connect(this._engFilter).connect(this._engFilter2).connect(this._engGain).connect(this._cabinFilter);

      // Subtle mechanical / turbo / reverse whine branch
      this._whineOsc = this._osc(ctx, 'triangle', 480);
      this._whineOscGain = this._gain(ctx, 0.50);
      this._whineNoiseGain = this._gain(ctx, 0);
      this._whineFilter = this._filt(ctx, 'bandpass', 960, 1.9);
      this._whineGain = this._gain(ctx, 0);
      this._whineOsc.connect(this._whineOscGain).connect(this._whineFilter);
      this._loopNoise(ctx, 0.41).connect(this._whineNoiseGain).connect(this._whineFilter);
      this._whineFilter.connect(this._whineGain).connect(this._cabinFilter);

      // ERS / Nitro smooth turbine hum (noise branch strictly speed-gated & initialized to 0.0)
      this._ersOsc = this._osc(ctx, 'sine', 780);
      this._ersFilter = this._filt(ctx, 'bandpass', 980, 1.6);
      this._ersNoiseGain = this._gain(ctx, 0);
      this._ersGain = this._gain(ctx, 0);
      this._ersOsc.connect(this._gain(ctx, 0.32)).connect(this._ersFilter);
      this._loopNoise(ctx, 0.25).connect(this._ersNoiseGain).connect(this._ersFilter);
      this._ersFilter.connect(this._ersGain).connect(this._cabinFilter);

      // Warm rubber tire scrub, grass/runoff gravel, wind rush
      this._squealFilter = this._filt(ctx, 'bandpass', 820, 1.9); this._squealGain = this._gain(ctx, 0);
      this._loopNoise(ctx, 0.71).connect(this._squealFilter).connect(this._squealGain).connect(this._cabinFilter);
      this._grassFilter = this._filt(ctx, 'lowpass', 165, 1.0); this._grassGain = this._gain(ctx, 0);
      this._loopNoise(ctx, 1.37).connect(this._grassFilter).connect(this._grassGain).connect(this._cabinFilter);
      this._windFilter = this._filt(ctx, 'lowpass', 260, 0.65); this._windGain = this._gain(ctx, 0);
      this._loopNoise(ctx, 1.93).connect(this._windFilter).connect(this._windGain).connect(this._cabinFilter);

      // Rain ambience & softened wet tire spray
      this._rainFilter = this._filt(ctx, 'bandpass', 1150, 0.45); this._rainGain = this._gain(ctx, 0);
      this._loopNoise(ctx, 0.53).connect(this._rainFilter).connect(this._rainGain).connect(this._cabinFilter);
      this._sprayFilter = this._filt(ctx, 'bandpass', 1550, 0.7); this._sprayGain = this._gain(ctx, 0);
      this._loopNoise(ctx, 1.11).connect(this._sprayFilter).connect(this._sprayGain).connect(this._cabinFilter);

      // Guardrail scrape (smoothed triangle + lower bandpass)
      this._scrapeFilter = this._filt(ctx, 'bandpass', 1050, 1.7); this._scrapeGain = this._gain(ctx, 0);
      this._loopNoise(ctx, 1.63).connect(this._scrapeFilter);
      this._scrapeOsc = this._osc(ctx, 'triangle', 320);
      this._scrapeOsc.connect(this._gain(ctx, 0.12)).connect(this._scrapeFilter);
      this._scrapeFilter.connect(this._scrapeGain).connect(this._cabinFilter);

      // Kerb thump (LFO-modulated low triangle)
      this._curbGain = this._gain(ctx, 0); const curbPulse = this._gain(ctx, 0.5);
      this._curbOsc = this._osc(ctx, 'triangle', 58);
      this._curbOsc.connect(this._gain(ctx, 0.85)).connect(curbPulse).connect(this._curbGain).connect(this._cabinFilter);
      this._curbLfo = this._osc(ctx, 'sine', 14);
      this._curbLfo.connect(this._gain(ctx, 0.48)).connect(curbPulse.gain);

      // Spatialized nearest AI engine (warm triangle+sine + Doppler)
      const panner = ctx.createPanner();
      panner.panningModel = 'equalpower'; panner.distanceModel = 'inverse';
      panner.refDistance = 8; panner.maxDistance = 160; panner.rolloffFactor = 1.15;
      panner.connect(this._cabinFilter); this._aiPanner = panner;
      this._aiOsc1 = this._osc(ctx, 'triangle', 74); this._aiOsc2 = this._osc(ctx, 'sine', 37);
      this._aiFilter = this._filt(ctx, 'lowpass', 520, 0.72); this._aiGain = this._gain(ctx, 0);
      this._aiOsc1.connect(this._gain(ctx, 0.45)).connect(this._aiFilter);
      this._aiOsc2.connect(this._gain(ctx, 0.35)).connect(this._aiFilter);
      this._aiFilter.connect(this._aiGain).connect(panner);

      this._drivingGains = [
        this._engGain, this._engNoiseGain, this._whineGain, this._whineNoiseGain,
        this._ersGain, this._ersNoiseGain, this._squealGain, this._grassGain,
        this._windGain, this._sprayGain, this._scrapeGain, this._curbGain, this._aiGain,
      ];
      this._carAudioAccum = Infinity;
      this._aiAudioAccum = Infinity;
      this._wasAboveNoiseMin = false;
      this._aiWasActive = false;

      this._initialized = true;
      this.setCarProfile(this._carId);
      this.setCameraMode(this._cameraMode);
      return true;
    } catch { this._supported = false; this._safeClose(); return false; }
  }

  setCarProfile(carId) {
    this._carId = CAR_AUDIO_PROFILES[carId] ? carId : 'rosso_gt';
    this._turboSpool = 0;
    if (!this._ready()) return;
    const prof = this._profile(), now = this._ctx.currentTime;
    const wave = this._engWaves[this._carId];
    if (wave && typeof this._engOsc1.setPeriodicWave === 'function') this._engOsc1.setPeriodicWave(wave);
    else this._engOsc1.type = 'triangle';
    this._engOsc2.type = prof.osc2Type;
    this._engOsc3.type = prof.osc3Type;
    this._engMix1.gain.setTargetAtTime(prof.mix[0], now, 0.02);
    this._engMix2.gain.setTargetAtTime(prof.mix[1], now, 0.02);
    this._engMix3.gain.setTargetAtTime(prof.mix[2], now, 0.02);
    this._engShaper.curve = makeClipCurve(prof.drive);
  }

  setCameraMode(mode) {
    this._cameraMode = mode || 'chase';
    if (!this._ready()) return;
    const now = this._ctx.currentTime, isCockpit = this._cameraMode === 'cockpit';
    const nyq = this._ctx.sampleRate * 0.45;
    this._cabinFilter.frequency.setTargetAtTime(isCockpit ? Math.min(920, nyq) : Math.min(3600, nyq), now, 0.06);
    this._cabinFilter.Q.setTargetAtTime(isCockpit ? 0.78 : 0.60, now, 0.06);
    this._cabinBass.gain.setTargetAtTime(isCockpit ? 5.5 : 4.0, now, 0.06);
  }

  setWeather(wetFactor) {
    this._wetFactor = clamp(safeNum(wetFactor, 0), 0, 1);
  }

  resume() {
    if (this._disposed) return;
    if (!this._initialized) this.init();
    if (this._ctx?.state === 'suspended') { try { this._ctx.resume()?.catch?.(() => {}); } catch { /* ignore */ } }
  }

  setVolumes(master, sfx) {
    if (master !== undefined) this._masterVolume = clamp(safeNum(master, this._masterVolume), 0, 1);
    if (sfx !== undefined) this._sfxVolume = clamp(safeNum(sfx, this._sfxVolume), 0, 1);
    if (!this._ready()) return;
    const now = this._ctx.currentTime;
    this._masterGain.gain.setTargetAtTime(this._muted ? 0 : this._masterVolume, now, 0.03);
    this._sfxGain.gain.setTargetAtTime(this._sfxVolume, now, 0.03);
  }

  mute(muted) {
    this._muted = Boolean(muted);
    if (this._ready()) this._masterGain.gain.setTargetAtTime(this._muted ? 0 : this._masterVolume, this._ctx.currentTime, 0.025);
  }

  silenceDriving() {
    if (!this._ready()) return;
    const now = this._ctx.currentTime;
    const gains = this._drivingGains;
    for (let i = 0; i < gains.length; i++) this._setNoiseGain(gains[i], 0, now, 0.04, 0.04);
    this._setNoiseGain(this._rainGain, 0, now, 0.06, 0.06);
    this._prevThrottle = 0;
    this._turboSpool = 0;
    this._carAudioAccum = Infinity;
    this._aiAudioAccum = Infinity;
    this._wasAboveNoiseMin = false;
    this._aiWasActive = false;
  }

  updateCar(tel, surface = 'asphalt', dt = 1 / 60, extra = {}) {
    if (!this._ready() || !tel) return;
    if (extra && extra.cameraMode && extra.cameraMode !== this._cameraMode) this.setCameraMode(extra.cameraMode);
    const frameDt = clamp(safeNum(dt, 1 / 60), 0.001, 0.2);
    const speed = Math.max(0, safeNum(tel.speedAbs ?? Math.abs(safeNum(tel.speed, 0)), 0));
    const isFirst = !Number.isFinite(this._carAudioAccum);
    const enteringIdle = speed <= NOISE_SPEED_MIN && this._wasAboveNoiseMin;
    if (!isFirst) this._carAudioAccum += frameDt;
    if (!isFirst && !enteringIdle && this._carAudioAccum < 1 / 62) return;
    const safeDt = isFirst ? frameDt : clamp(this._carAudioAccum, 0.001, 0.2);
    this._carAudioAccum = 0;
    this._wasAboveNoiseMin = speed > NOISE_SPEED_MIN;

    const ctx = this._ctx, now = ctx.currentTime, nyq = ctx.sampleRate * 0.45;
    const prof = this._profile();
    const rpm = clamp(safeNum(tel.rpm, 0), 0, 20000), maxRpm = Math.max(1000, safeNum(tel.maxRpm, 9000));
    const throttle = clamp(safeNum(tel.throttle, 0), 0, 1);
    const maxSlip = Math.max(0, safeNum(tel.maxSlip, 0));
    const gear = safeNum(tel.gear, 1);
    const onGrass = Boolean(tel.onGrass) || surface === 'grass';
    const onCurb = Boolean(tel.onCurb) || surface === 'curb';
    const boosting = Boolean(tel.boosting), backfire = safeNum(tel.backfire, 0);
    const wet = extra && extra.wetFactor !== undefined
      ? clamp(safeNum(extra.wetFactor, 0), 0, 1)
      : (extra && extra.rain !== undefined ? clamp(safeNum(extra.rain, 0), 0, 1) : this._wetFactor);
    const wallScrape = extra && extra.wallScrape !== undefined ? clamp(safeNum(extra.wallScrape, 0), 0, 1) : 0;

    // Strict low-speed mute gate: strictly 0.0 for speed <= 2.2 m/s (~8 km/h), smoothstep to 1.0 at 5.5 m/s
    const speedGate = smoothstep(NOISE_SPEED_MIN, NOISE_SPEED_FULL, speed);

    // Warm band-limited harmonic engine synth
    if (rpm < 50) {
      this._setNoiseGain(this._engGain, 0, now, 0.06);
      this._setNoiseGain(this._engNoiseGain, 0, now, 0.04);
    } else {
      const f = clamp((Math.max(300, rpm) / 60) * prof.cylMult, 20, nyq * 0.45);
      const rpmNorm = clamp(rpm / maxRpm, 0, 1);
      this._engOsc1.frequency.setTargetAtTime(f, now, 0.018);
      this._engOsc2.frequency.setTargetAtTime(clamp(f * prof.subRatio, 20, nyq), now, 0.018);
      this._engOsc3.frequency.setTargetAtTime(clamp(f * prof.harmRatio, 20, nyq), now, 0.018);
      const lpFreq = clamp(prof.baseLp + throttle * prof.throttleLp + rpm * prof.rpmLp, 140, Math.min(prof.maxLp, nyq));
      this._engFilter.frequency.setTargetAtTime(lpFreq, now, 0.03);
      this._engFilter.Q.setTargetAtTime(prof.baseQ + throttle * 0.22 + rpmNorm * 0.12, now, 0.045);
      this._engFilter2.frequency.setTargetAtTime(clamp(lpFreq * 1.15, 180, Math.min(prof.maxLp + 200, nyq)), now, 0.03);
      this._engFilter2.Q.setTargetAtTime(0.60, now, 0.045);
      // Strictly speed-gated airflow/intake texture: exact 0.0 for speed <= 2.2 m/s
      const speedAir = speedGate > 0 ? clamp((speed - NOISE_SPEED_MIN) / 35, 0, 1) : 0;
      const engNoiseLvl = speedGate > 0
        ? speedGate * speedAir * speedAir * (0.004 + throttle * 0.026) * (0.35 + 0.65 * rpmNorm)
        : 0;
      this._engNoiseFilter.frequency.setTargetAtTime(clamp(115 + speed * 5.2 + rpmNorm * 190 + throttle * 55, 110, 620), now, 0.045);
      this._setNoiseGain(this._engNoiseGain, engNoiseLvl, now, 0.045);
      const rpmTame = 1 - 0.12 * clamp((rpm - 6200) / 2800, 0, 1);
      let lvl = (0.38 + 0.62 * throttle) * (boosting ? prof.boostLevel : prof.engLevel) * rpmTame * (tel.shifting ? 0.52 : 1);
      if (tel.revLimiter) {
        this._revPhase += safeDt * 18 * TWO_PI;
        lvl *= (Math.sin(this._revPhase) > -0.15 ? 1.0 : 0.42) * (0.92 + Math.random() * 0.14);
      }
      this._setNoiseGain(this._engGain, lvl, now, tel.revLimiter ? 0.012 : 0.035);
    }

    // Subtle mechanical straight-cut gearbox / turbo spool / reverse whine
    this._bovCd = Math.max(0, this._bovCd - safeDt);
    if (prof.whineType === 'turbo') {
      const spoolTarget = throttle > 0.25 && rpm > 2600
        ? clamp(throttle * clamp((rpm - 2200) / 5200, 0, 1.15) + (boosting ? 0.25 : 0), 0, 1.2)
        : 0;
      const rate = spoolTarget > this._turboSpool ? 4.5 : 3.2;
      this._turboSpool = lerp(this._turboSpool, spoolTarget, clamp(safeDt * rate, 0, 1));
    } else {
      this._turboSpool = 0;
    }

    if (gear === -1 && speed > 0.8) {
      const rF = clamp(300 + speed * 18, 260, Math.min(1150, nyq));
      this._whineOsc.frequency.setTargetAtTime(rF, now, 0.035);
      this._whineFilter.frequency.setTargetAtTime(rF, now, 0.035);
      this._whineFilter.Q.setTargetAtTime(1.9, now, 0.045);
      this._setNoiseGain(this._whineNoiseGain, 0, now, 0.03);
      this._setNoiseGain(this._whineGain, clamp(speed / 24, 0.016, 0.048), now, 0.04);
    } else if (prof.whineType === 'gearbox' && speedGate > 0) {
      const gF = clamp(380 + speed * 12 + rpm * 0.025, 340, Math.min(1450, nyq));
      this._whineOsc.frequency.setTargetAtTime(gF, now, 0.035);
      this._whineFilter.frequency.setTargetAtTime(gF, now, 0.035);
      this._whineFilter.Q.setTargetAtTime(1.9, now, 0.045);
      this._setNoiseGain(this._whineNoiseGain, 0.03 * speedGate * clamp((speed - NOISE_SPEED_MIN) / 32, 0, 1), now, 0.04);
      this._setNoiseGain(this._whineGain, prof.whineLevel * speedGate * clamp(speed / 45, 0.2, 1.05) * (0.45 + 0.55 * throttle), now, 0.045);
    } else if (prof.whineType === 'turbo' && this._turboSpool > 0.05) {
      const tF = clamp(920 + this._turboSpool * 820 + rpm * 0.04, 800, Math.min(2100, nyq));
      this._whineOsc.frequency.setTargetAtTime(tF, now, 0.04);
      this._whineFilter.frequency.setTargetAtTime(tF, now, 0.04);
      this._whineFilter.Q.setTargetAtTime(1.7, now, 0.045);
      const turboNoise = speedGate > 0
        ? 0.14 * speedGate * clamp((speed - NOISE_SPEED_MIN) / 28, 0, 1) * clamp(this._turboSpool, 0, 1)
        : 0;
      this._setNoiseGain(this._whineNoiseGain, turboNoise, now, 0.045);
      this._setNoiseGain(this._whineGain, prof.whineLevel * clamp(this._turboSpool, 0, 1.05), now, 0.045);
    } else {
      this._setNoiseGain(this._whineNoiseGain, 0, now, 0.03);
      this._setNoiseGain(this._whineGain, 0, now, 0.04);
    }

    if (prof.hasBov && this._turboSpool > 0.32 && this._prevThrottle > 0.45 && throttle < 0.20 && this._bovCd <= 0) {
      this._playBovFlutter(this._turboSpool);
      this._bovCd = 0.28;
    }

    // ERS / Nitro smooth turbine (noise branch strictly speed-gated)
    if (boosting) {
      const jetF = clamp(680 + speed * 8 + rpm * 0.045, 620, Math.min(1750, nyq));
      this._ersOsc.frequency.setTargetAtTime(jetF * 0.62, now, 0.045);
      this._ersFilter.frequency.setTargetAtTime(jetF, now, 0.045);
      this._setNoiseGain(this._ersNoiseGain, 0.48 * speedGate, now, 0.045);
      this._setNoiseGain(this._ersGain, 0.075, now, 0.045);
    } else {
      this._setNoiseGain(this._ersNoiseGain, 0, now, 0.04);
      this._setNoiseGain(this._ersGain, 0, now, 0.05);
    }

    if (this._popCd > 0) this._popCd -= safeDt;
    if ((backfire > 0.75 || (this._prevThrottle > 0.38 && throttle < 0.18 && rpm > 6000)) && this._popCd <= 0) {
      this._playBackfirePop(backfire > 0.75 ? 0.72 : 0.48); this._popCd = 0.19;
    }

    // Dry vs wet rubber tire scrub (strictly 0.0 for speed <= 2.2 m/s)
    const onRunoff = surface === 'runoff' || surface === 'gravel' || surface === 'dirt';
    const sqAmt = !onGrass && maxSlip > 0.6 && speedGate > 0
      ? speedGate * clamp((maxSlip - 0.6) / 0.65, 0, 1)
      : 0;
    const sqBaseF = lerp(780 + sqAmt * 160, 540 + sqAmt * 120, wet) - (onRunoff ? 90 : 0);
    const sqQ = lerp(1.9, 1.3, wet);
    const sqMaxG = lerp(0.085, 0.058, wet) * (onRunoff ? 0.65 : 1.0);
    this._squealFilter.frequency.setTargetAtTime(clamp(sqBaseF, 240, nyq), now, 0.045);
    this._squealFilter.Q.setTargetAtTime(sqQ, now, 0.055);
    this._setNoiseGain(this._squealGain, sqAmt * sqMaxG, now, 0.045);

    // Grass / runoff gravel rumble: strictly 0.0 for speed <= 2.2 m/s (no fixed idle/slip floor)
    const gLvl = speedGate > 0
      ? (onGrass
        ? speedGate * clamp((speed / 45) * 0.22 + Math.min(maxSlip, 1) * 0.05, 0, 0.28)
        : onRunoff
          ? speedGate * clamp((speed / 50) * 0.12, 0, 0.15)
          : 0)
      : 0;
    this._grassFilter.frequency.setTargetAtTime(clamp((onGrass ? 115 : 185) + speed * 2.2, 85, 380), now, 0.06);
    this._setNoiseGain(this._grassGain, gLvl, now, 0.055);

    // Wind rush: strictly 0.0 for speed <= 2.2 m/s, smoothly ramps pitch & level with real vehicle speed
    const vN = speedGate > 0 ? clamp((speed - NOISE_SPEED_MIN) / 82, 0, 1.35) : 0;
    const windLvl = speedGate > 0
      ? speedGate * clamp(Math.pow(vN, 2.1) * 0.13 + (boosting && speed > 10 ? 0.025 : 0), 0, 0.18)
      : 0;
    this._windFilter.frequency.setTargetAtTime(clamp(175 + speed * 14.5, 160, Math.min(1850, nyq)), now, 0.085);
    this._setNoiseGain(this._windGain, windLvl, now, 0.085);

    // Rain ambience & softened wet tire spray (strictly 0.0 for speed <= 2.2 m/s)
    const rainG = wet > 0.05 && speedGate > 0 ? wet * speedGate * 0.042 : 0;
    this._setNoiseGain(this._rainGain, rainG, now, 0.09);
    const sprayG = wet > 0.05 && speedGate > 0
      ? wet * speedGate * clamp((speed / 48) * 0.08 + sqAmt * 0.025, 0, 0.105)
      : 0;
    this._sprayFilter.frequency.setTargetAtTime(clamp(1250 + speed * 18, 950, Math.min(2650, nyq)), now, 0.065);
    this._setNoiseGain(this._sprayGain, sprayG, now, 0.065);

    // Continuous guardrail scrape (strictly 0.0 for speed <= 2.2 m/s)
    if (wallScrape > 0.02 && speedGate > 0) {
      this._scrapeOsc.frequency.setTargetAtTime(clamp(260 + speed * 5.5, 220, Math.min(920, nyq)), now, 0.035);
      this._scrapeFilter.frequency.setTargetAtTime(clamp(780 + speed * 15, 620, Math.min(1950, nyq)), now, 0.035);
      this._setNoiseGain(this._scrapeGain, speedGate * clamp(wallScrape * clamp(speed / 28, 0.3, 1.0) * 0.09, 0, 0.10), now, 0.03);
    } else {
      this._setNoiseGain(this._scrapeGain, 0, now, 0.035);
    }

    // Kerb thump (strictly 0.0 for speed <= 2.2 m/s)
    if (onCurb && speedGate > 0) {
      this._curbLfo.frequency.setTargetAtTime(clamp(speed * 0.85, 5, 42), now, 0.03);
      this._curbOsc.frequency.setTargetAtTime(clamp(48 + speed * 0.55, 45, 92), now, 0.03);
      this._setNoiseGain(this._curbGain, speedGate * clamp((speed / 45) * 0.19, 0.04, 0.21), now, 0.025);
    } else {
      this._setNoiseGain(this._curbGain, 0, now, 0.035);
    }
    this._prevThrottle = throttle;
  }

  _playBovFlutter(intensity = 0.7) {
    if (!this._ready() || !this._noiseBuffer) return;
    const ctx = this._ctx, now = ctx.currentTime, amp = clamp(safeNum(intensity, 0.7), 0.2, 1.1);
    const n = ctx.createBufferSource(); n.buffer = this._noiseBuffer;
    const bp = this._filt(ctx, 'bandpass', 2150, 1.8);
    bp.frequency.setValueAtTime(Math.min(2150, ctx.sampleRate * 0.45), now);
    bp.frequency.exponentialRampToValueAtTime(880, now + 0.22);
    const g = this._gain(ctx, 0.0001);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, 0.072 * amp), now + 0.012);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.022 * amp), now + 0.055);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, 0.052 * amp), now + 0.095);
    g.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.016 * amp), now + 0.14);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.22);
    n.connect(bp).connect(g).connect(this._cabinFilter);
    n.start(now, Math.random() * 1.4, 0.25);
  }

  _playBackfirePop(intensity = 0.7) {
    if (!this._ready() || !this._noiseBuffer) return;
    const ctx = this._ctx, now = ctx.currentTime, amp = clamp(intensity, 0.15, 1);
    const n = ctx.createBufferSource(); n.buffer = this._noiseBuffer;
    const ng = this._gain(ctx, 0.0001);
    ng.gain.linearRampToValueAtTime(Math.max(0.0002, 0.09 * amp), now + 0.006);
    ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
    n.connect(this._filt(ctx, 'bandpass', 320 + Math.random() * 300, 1.1)).connect(ng).connect(this._cabinFilter);
    n.start(now, Math.random() * 1.5, 0.1);
    this._tone(115 + Math.random() * 22, 40, 0.09, 0.12 * amp, 'triangle', 0, this._cabinFilter);
  }

  updateNearestAI(localPos, rpm = 0, speed = 0, closingSpeed = 0, aiCarId = 'rosso_gt', dt = 1 / 60) {
    if (!this._ready()) return;
    const frameDt = clamp(safeNum(dt, 1 / 60), 0.001, 0.2);
    const isFirst = !Number.isFinite(this._aiAudioAccum);
    const droppingOut = !localPos && this._aiWasActive;
    if (!isFirst) this._aiAudioAccum += frameDt;
    if (!isFirst && !droppingOut && this._aiAudioAccum < 1 / 62) return;
    this._aiAudioAccum = 0;

    const now = this._ctx.currentTime, nyq = this._ctx.sampleRate * 0.45;
    if (!localPos) { this._aiWasActive = false; this._setNoiseGain(this._aiGain, 0, now, 0.06); return; }
    const x = Array.isArray(localPos) ? safeNum(localPos[0]) : safeNum(localPos.x);
    const y = Array.isArray(localPos) ? safeNum(localPos[1]) : safeNum(localPos.y);
    const z = Array.isArray(localPos) ? safeNum(localPos[2]) : safeNum(localPos.z);
    const safeRpm = clamp(safeNum(rpm), 0, 20000);
    if (safeRpm < 50 || Math.hypot(x, y, z) > 180) { this._aiWasActive = false; this._setNoiseGain(this._aiGain, 0, now, 0.06); return; }
    this._aiWasActive = true;
    if (this._aiPanner.positionX) {
      this._aiPanner.positionX.setTargetAtTime(x, now, 0.04);
      this._aiPanner.positionY.setTargetAtTime(y, now, 0.04);
      this._aiPanner.positionZ.setTargetAtTime(z, now, 0.04);
    } else this._aiPanner.setPosition?.(x, y, z);
    const doppler = clamp(343 / Math.max(120, 343 - clamp(safeNum(closingSpeed, 0), -95, 95) * 1.35), 0.78, 1.30);
    const cylMult = CAR_AUDIO_PROFILES[aiCarId]?.cylMult ?? 2.35;
    const f = clamp((Math.max(300, safeRpm) / 60) * cylMult * doppler, 20, nyq * 0.45);
    this._aiOsc1.frequency.setTargetAtTime(f, now, 0.03);
    this._aiOsc2.frequency.setTargetAtTime(clamp(f * 0.5, 20, nyq), now, 0.03);
    this._aiFilter.frequency.setTargetAtTime(clamp(280 + safeRpm * 0.09 + Math.max(0, safeNum(speed)) * 2.5, 160, Math.min(1400, nyq)), now, 0.05);
    this._setNoiseGain(this._aiGain, 0.045 + 0.055 * clamp(safeRpm / 9000, 0, 1.1), now, 0.06);
  }

  _tone(f0, f1, dur, vol, type = 'sine', delay = 0, dest = null) {
    if (!this._ready()) return;
    const ctx = this._ctx, t0 = ctx.currentTime + delay, o = ctx.createOscillator(), g = this._gain(ctx, 0.0001);
    o.type = type; o.frequency.setValueAtTime(Math.max(20, f0), t0);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur * 0.9);
    g.gain.linearRampToValueAtTime(Math.max(0.0002, vol), t0 + Math.min(0.012, dur * 0.22));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(dest || this._sfxGain); o.start(t0); o.stop(t0 + dur + 0.02);
  }

  playImpact(intensity = 0.5) {
    if (!this._ready() || !this._noiseBuffer) return;
    const ctx = this._ctx, now = ctx.currentTime, amp = clamp(safeNum(intensity, 0.5), 0.05, 1);
    this._tone(125 + amp * 42, 34, 0.18 + amp * 0.14, 0.28 * amp, 'sine', 0, this._cabinFilter);
    const n = ctx.createBufferSource(); n.buffer = this._noiseBuffer;
    const lp = this._filt(ctx, 'lowpass', 620 + amp * 1150, 0.9);
    lp.frequency.exponentialRampToValueAtTime(190, now + 0.18 + amp * 0.12);
    const ng = this._gain(ctx, 0.0001);
    ng.gain.linearRampToValueAtTime(Math.max(0.0002, 0.18 * amp), now + 0.006);
    ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.2 + amp * 0.15);
    n.connect(lp).connect(ng).connect(this._cabinFilter); n.start(now, Math.random() * 1.2, 0.38);
  }

  playGearShift(isUp = true) {
    if (!this._ready()) return;
    const prof = this._profile();
    if (isUp) {
      const f0 = this._carId === 'nero_gt3' ? 205 : 175;
      const f1 = this._carId === 'nero_gt3' ? 54 : 48;
      this._tone(f0, f1, 0.075, prof.shiftThump, 'triangle', 0, this._cabinFilter);
      if (this._carId === 'bianco_hyper' && this._bovCd <= 0) {
        this._playBovFlutter(Math.max(0.5, this._turboSpool));
        this._bovCd = 0.24;
      }
      this._playBackfirePop(prof.shiftPop);
    } else {
      this._tone(140, 50, 0.07, prof.shiftThump * 0.85, 'triangle', 0, this._cabinFilter);
      this._tone(165, 290, 0.095, 0.09, 'triangle', 0.01, this._cabinFilter);
    }
  }

  playCountdownBeep(isGo = false) {
    if (!this._ready()) return;
    this._tone(isGo ? 784 : 440, isGo ? 784 : 440, isGo ? 0.48 : 0.2, isGo ? 0.16 : 0.13, 'sine');
    if (isGo) this._tone(523.25, 523.25, 0.46, 0.09, 'sine');
  }

  playUiClick() { this._tone(860, 460, 0.025, 0.065, 'sine'); }

  playLapComplete(isBest = false) {
    (isBest ? [523.25, 659.25, 783.99, 1046.5] : [523.25, 783.99])
      .forEach((f, i) => this._tone(f, f, isBest ? 0.42 : 0.32, isBest ? 0.10 : 0.09, 'sine', i * 0.085));
  }

  playCallout(kind = 'primary') {
    if (kind === 'danger' || kind === 'elim') { this._tone(290, 210, 0.18, 0.13, 'triangle', 0); this._tone(220, 160, 0.24, 0.13, 'triangle', 0.12); }
    else if (kind === 'cyan') { this._tone(587.3, 587.3, 0.14, 0.09, 'sine', 0); this._tone(880, 880, 0.2, 0.10, 'sine', 0.07); }
    else if (kind === 'amber') { this._tone(523.25, 523.25, 0.14, 0.09, 'sine', 0); this._tone(659.25, 659.25, 0.2, 0.09, 'sine', 0.065); }
    else { this._tone(493.88, 493.88, 0.12, 0.09, 'sine', 0); this._tone(659.25, 659.25, 0.2, 0.10, 'sine', 0.06); }
  }

  _safeClose() {
    if (!this._ctx) return;
    try { if (this._ctx.state !== 'closed') this._ctx.close()?.catch?.(() => {}); } catch { /* ignore */ }
    this._ctx = null;
  }

  dispose() {
    if (this._disposed) return;
    this._disposed = true; this._initialized = false;
    for (const s of this._sources) { try { s.stop(); } catch {} try { s.disconnect(); } catch {} }
    this._sources.length = 0; this._safeClose();
  }
}
