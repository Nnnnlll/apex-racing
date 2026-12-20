const TWO_PI = Math.PI * 2;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const safeNum = (v, fb = 0) => (typeof v === 'number' && Number.isFinite(v) ? v : fb);

function makeClipCurve(k = 2.8, n = 512) {
  const c = new Float32Array(n), norm = Math.tanh(k);
  for (let i = 0; i < n; i++) { const x = (i / (n - 1)) * 2 - 1; c[i] = Math.tanh(k * (x + 0.08 * x * x)) / norm; }
  return c;
}

function makeNoiseBuffer(ctx, sec = 2.0) {
  const len = Math.max(1, Math.floor(ctx.sampleRate * sec));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0;
  for (let i = 0; i < len; i++) {
    const w = Math.random() * 2 - 1;
    b0 = 0.997 * b0 + w * 0.029; b1 = 0.985 * b1 + w * 0.032; b2 = 0.95 * b2 + w * 0.048;
    d[i] = clamp(w * 0.65 + (b0 + b1 + b2) * 1.4, -1, 1);
  }
  return buf;
}

export class AudioEngine {
  constructor() {
    this._ctx = null; this._supported = true; this._initialized = false; this._disposed = false;
    this._masterVolume = 0.8; this._sfxVolume = 0.9; this._muted = false;
    this._sources = []; this._noiseBuffer = null;
    this._prevThrottle = 0; this._revPhase = 0; this._popCd = 0;
  }

  _ready() { return this._initialized && !this._disposed && this._ctx !== null; }
  _gain(ctx, v = 0) { const g = ctx.createGain(); g.gain.value = v; return g; }
  _filt(ctx, type, freq, q = 1) { const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = freq; f.Q.value = q; return f; }
  _osc(ctx, type, freq) { const o = ctx.createOscillator(); o.type = type; o.frequency.value = freq; o.start(); this._sources.push(o); return o; }
  _loopNoise(ctx, off = 0) {
    const s = ctx.createBufferSource(); s.buffer = this._noiseBuffer; s.loop = true;
    s.start(0, off % this._noiseBuffer.duration); this._sources.push(s); return s;
  }

  init() {
    if (this._initialized || this._disposed || !this._supported) return this._initialized;
    const AC = (typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext))
      || (typeof globalThis !== 'undefined' && (globalThis.AudioContext || globalThis.webkitAudioContext));
    if (!AC) { this._supported = false; return false; }
    try {
      const ctx = new AC(); this._ctx = ctx;
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -10; comp.knee.value = 18; comp.ratio.value = 6; comp.attack.value = 0.005; comp.release.value = 0.12;
      comp.connect(ctx.destination);
      this._masterGain = this._gain(ctx, this._muted ? 0 : this._masterVolume);
      this._sfxGain = this._gain(ctx, this._sfxVolume);
      this._sfxGain.connect(this._masterGain).connect(comp);
      this._noiseBuffer = makeNoiseBuffer(ctx, 2.2);

      // Dual-osc V8 growl + waveshaper + resonant lowpass
      const mix = this._gain(ctx, 1), shaper = ctx.createWaveShaper();
      shaper.curve = makeClipCurve(3.0); shaper.oversample = '2x';
      this._engOsc1 = this._osc(ctx, 'sawtooth', 80); this._engOsc2 = this._osc(ctx, 'square', 40);
      this._engOsc1.connect(this._gain(ctx, 0.58)).connect(mix);
      this._engOsc2.connect(this._gain(ctx, 0.42)).connect(mix);
      this._engFilter = this._filt(ctx, 'lowpass', 900, 1.5); this._engGain = this._gain(ctx, 0);
      mix.connect(shaper).connect(this._engFilter).connect(this._engGain).connect(this._sfxGain);

      // ERS / Nitro turbine jet whine
      this._ersOsc = this._osc(ctx, 'triangle', 1100);
      this._ersFilter = this._filt(ctx, 'bandpass', 1400, 3.2); this._ersGain = this._gain(ctx, 0);
      this._ersOsc.connect(this._gain(ctx, 0.45)).connect(this._ersFilter);
      this._loopNoise(ctx, 0.25).connect(this._gain(ctx, 0.65)).connect(this._ersFilter);
      this._ersFilter.connect(this._ersGain).connect(this._sfxGain);

      // Tire screech, grass/runoff gravel, wind rush
      this._squealFilter = this._filt(ctx, 'bandpass', 1100, 4.0); this._squealGain = this._gain(ctx, 0);
      this._loopNoise(ctx, 0.71).connect(this._squealFilter).connect(this._squealGain).connect(this._sfxGain);
      this._grassFilter = this._filt(ctx, 'lowpass', 180, 1.2); this._grassGain = this._gain(ctx, 0);
      this._loopNoise(ctx, 1.37).connect(this._grassFilter).connect(this._grassGain).connect(this._sfxGain);
      this._windFilter = this._filt(ctx, 'lowpass', 300, 0.7); this._windGain = this._gain(ctx, 0);
      this._loopNoise(ctx, 1.93).connect(this._windFilter).connect(this._windGain).connect(this._sfxGain);

      // Kerb thump (LFO-modulated low triangle)
      this._curbGain = this._gain(ctx, 0); const curbPulse = this._gain(ctx, 0.5);
      this._curbOsc = this._osc(ctx, 'triangle', 60);
      this._curbOsc.connect(this._gain(ctx, 0.85)).connect(curbPulse).connect(this._curbGain).connect(this._sfxGain);
      this._curbLfo = this._osc(ctx, 'sine', 14);
      this._curbLfo.connect(this._gain(ctx, 0.48)).connect(curbPulse.gain);

      // Spatialized nearest AI engine
      const panner = ctx.createPanner();
      panner.panningModel = 'equalpower'; panner.distanceModel = 'inverse';
      panner.refDistance = 8; panner.maxDistance = 160; panner.rolloffFactor = 1.15;
      panner.connect(this._sfxGain); this._aiPanner = panner;
      this._aiOsc1 = this._osc(ctx, 'sawtooth', 90); this._aiOsc2 = this._osc(ctx, 'square', 45);
      this._aiFilter = this._filt(ctx, 'lowpass', 900, 1.1); this._aiGain = this._gain(ctx, 0);
      this._aiOsc1.connect(this._gain(ctx, 0.55)).connect(this._aiFilter);
      this._aiOsc2.connect(this._gain(ctx, 0.35)).connect(this._aiFilter);
      this._aiFilter.connect(this._aiGain).connect(panner);

      this._initialized = true; return true;
    } catch { this._supported = false; this._safeClose(); return false; }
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

  updateCar(tel, surface = 'asphalt', dt = 1 / 60) {
    if (!this._ready() || !tel) return;
    const ctx = this._ctx, now = ctx.currentTime, nyq = ctx.sampleRate * 0.45;
    const safeDt = clamp(safeNum(dt, 1 / 60), 0.001, 0.2);
    const rpm = clamp(safeNum(tel.rpm, 0), 0, 20000), maxRpm = Math.max(1000, safeNum(tel.maxRpm, 9000));
    const throttle = clamp(safeNum(tel.throttle, 0), 0, 1);
    const speed = Math.max(0, safeNum(tel.speedAbs ?? Math.abs(safeNum(tel.speed, 0)), 0));
    const maxSlip = Math.max(0, safeNum(tel.maxSlip, 0));
    const onGrass = Boolean(tel.onGrass) || surface === 'grass';
    const onCurb = Boolean(tel.onCurb) || surface === 'curb';
    const boosting = Boolean(tel.boosting), backfire = safeNum(tel.backfire, 0);

    if (rpm < 50) {
      this._engGain.gain.setTargetAtTime(0, now, 0.08);
    } else {
      const f = Math.max(20, (Math.max(300, rpm) / 60) * 4);
      this._engOsc1.frequency.setTargetAtTime(f, now, 0.018);
      this._engOsc2.frequency.setTargetAtTime(f * 0.5, now, 0.018);
      this._engFilter.frequency.setTargetAtTime(clamp(750 + throttle * 4200 + rpm * 0.34, 140, nyq), now, 0.025);
      this._engFilter.Q.setTargetAtTime(1.2 + throttle * 1.2 + (rpm / maxRpm) * 0.6, now, 0.04);
      let lvl = (0.36 + 0.64 * throttle) * (boosting ? 0.27 : 0.23) * (tel.shifting ? 0.46 : 1);
      if (tel.revLimiter) {
        this._revPhase += safeDt * 24 * TWO_PI;
        lvl *= (Math.sin(this._revPhase) > -0.15 ? 1.0 : 0.22) * (0.88 + Math.random() * 0.24);
      }
      this._engGain.gain.setTargetAtTime(lvl, now, tel.revLimiter ? 0.008 : 0.03);
    }

    if (boosting) {
      const jetF = clamp(1050 + speed * 14 + rpm * 0.08, 900, Math.min(3400, nyq));
      this._ersOsc.frequency.setTargetAtTime(jetF * 0.65, now, 0.04);
      this._ersFilter.frequency.setTargetAtTime(jetF, now, 0.04);
      this._ersGain.gain.setTargetAtTime(0.16, now, 0.04);
    } else this._ersGain.gain.setTargetAtTime(0, now, 0.07);

    if (this._popCd > 0) this._popCd -= safeDt;
    if ((backfire > 0.75 || (this._prevThrottle > 0.38 && throttle < 0.18 && rpm > 6000)) && this._popCd <= 0) {
      this._playBackfirePop(backfire > 0.75 ? 0.85 : 0.55); this._popCd = 0.16;
    }

    const onRunoff = surface === 'runoff';
    const sqAmt = !onGrass && maxSlip > 0.6 && speed > 2.5 ? clamp((maxSlip - 0.6) / 0.65, 0, 1) : 0;
    this._squealFilter.frequency.setTargetAtTime(1100 + sqAmt * 150 - (onRunoff ? 120 : 0), now, 0.04);
    this._squealGain.gain.setTargetAtTime(sqAmt * (onRunoff ? 0.10 : 0.17), now, 0.04);

    const gLvl = onGrass && speed > 0.5 ? clamp((speed / 45) * 0.25 + Math.min(maxSlip, 1) * 0.06, 0, 0.32)
      : onRunoff && speed > 1.0 ? clamp((speed / 50) * 0.14, 0, 0.18) : 0;
    this._grassFilter.frequency.setTargetAtTime(clamp((onGrass ? 120 : 200) + speed * 2.5, 90, 420), now, 0.06);
    this._grassGain.gain.setTargetAtTime(gLvl, now, 0.05);

    const vN = clamp(speed / 95, 0, 1.35);
    this._windFilter.frequency.setTargetAtTime(clamp(240 + speed * 14, 180, nyq), now, 0.08);
    this._windGain.gain.setTargetAtTime(clamp(vN * vN * 0.16 + (boosting ? 0.05 : 0), 0, 0.26), now, 0.08);

    if (onCurb && speed > 1.5) {
      this._curbLfo.frequency.setTargetAtTime(clamp(speed * 0.85, 5, 42), now, 0.03);
      this._curbOsc.frequency.setTargetAtTime(clamp(48 + speed * 0.55, 45, 95), now, 0.03);
      this._curbGain.gain.setTargetAtTime(clamp((speed / 45) * 0.22, 0.05, 0.24), now, 0.025);
    } else this._curbGain.gain.setTargetAtTime(0, now, 0.035);
    this._prevThrottle = throttle;
  }

  _playBackfirePop(intensity = 0.7) {
    if (!this._ready() || !this._noiseBuffer) return;
    const ctx = this._ctx, now = ctx.currentTime, amp = clamp(intensity, 0.15, 1);
    const n = ctx.createBufferSource(); n.buffer = this._noiseBuffer;
    const ng = this._gain(ctx, 0.0001);
    ng.gain.linearRampToValueAtTime(0.16 * amp, now + 0.004);
    ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.075);
    n.connect(this._filt(ctx, 'bandpass', 580 + Math.random() * 750, 1.5)).connect(ng).connect(this._sfxGain);
    n.start(now, Math.random() * 1.5, 0.09);
    this._tone(125 + Math.random() * 30, 42, 0.085, 0.14 * amp, 'triangle');
  }

  updateNearestAI(relPos, rpm = 0, speed = 0) {
    if (!this._ready()) return;
    const now = this._ctx.currentTime;
    if (!relPos) { this._aiGain.gain.setTargetAtTime(0, now, 0.08); return; }
    const x = Array.isArray(relPos) ? safeNum(relPos[0]) : safeNum(relPos.x);
    const y = Array.isArray(relPos) ? safeNum(relPos[1]) : safeNum(relPos.y);
    const z = Array.isArray(relPos) ? safeNum(relPos[2]) : safeNum(relPos.z);
    const safeRpm = clamp(safeNum(rpm), 0, 20000);
    if (safeRpm < 50 || Math.hypot(x, y, z) > 180) { this._aiGain.gain.setTargetAtTime(0, now, 0.08); return; }
    if (this._aiPanner.positionX) {
      this._aiPanner.positionX.setTargetAtTime(x, now, 0.04);
      this._aiPanner.positionY.setTargetAtTime(y, now, 0.04);
      this._aiPanner.positionZ.setTargetAtTime(z, now, 0.04);
    } else this._aiPanner.setPosition?.(x, y, z);
    const f = Math.max(20, (Math.max(300, safeRpm) / 60) * 4) * 1.03;
    this._aiOsc1.frequency.setTargetAtTime(f, now, 0.03);
    this._aiOsc2.frequency.setTargetAtTime(f * 0.5, now, 0.03);
    this._aiFilter.frequency.setTargetAtTime(clamp(650 + safeRpm * 0.22 + Math.max(0, safeNum(speed)) * 6, 180, this._ctx.sampleRate * 0.45), now, 0.05);
    this._aiGain.gain.setTargetAtTime(0.045 + 0.065 * clamp(safeRpm / 9000, 0, 1.1), now, 0.06);
  }

  _tone(f0, f1, dur, vol, type = 'sine', delay = 0) {
    if (!this._ready()) return;
    const ctx = this._ctx, t0 = ctx.currentTime + delay, o = ctx.createOscillator(), g = this._gain(ctx, 0.0001);
    o.type = type; o.frequency.setValueAtTime(f0, t0);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur * 0.9);
    g.gain.linearRampToValueAtTime(vol, t0 + Math.min(0.01, dur * 0.2));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(this._sfxGain); o.start(t0); o.stop(t0 + dur + 0.02);
  }

  playImpact(intensity = 0.5) {
    if (!this._ready() || !this._noiseBuffer) return;
    const ctx = this._ctx, now = ctx.currentTime, amp = clamp(safeNum(intensity, 0.5), 0.05, 1);
    this._tone(140 + amp * 50, 34, 0.18 + amp * 0.14, 0.32 * amp, 'sine');
    const n = ctx.createBufferSource(); n.buffer = this._noiseBuffer;
    const lp = this._filt(ctx, 'lowpass', 900 + amp * 2600, 1);
    lp.frequency.exponentialRampToValueAtTime(220, now + 0.18 + amp * 0.12);
    const ng = this._gain(ctx, 0.0001);
    ng.gain.linearRampToValueAtTime(0.24 * amp, now + 0.004);
    ng.gain.exponentialRampToValueAtTime(0.0001, now + 0.2 + amp * 0.15);
    n.connect(lp).connect(ng).connect(this._sfxGain); n.start(now, Math.random() * 1.2, 0.38);
  }

  playGearShift(isUp = true) {
    if (!this._ready()) return;
    this._tone(isUp ? 195 : 145, 52, 0.075, 0.16, 'triangle');
    if (isUp) this._playBackfirePop(0.5); else this._tone(170, 310, 0.1, 0.09, 'sawtooth', 0.01);
  }

  playCountdownBeep(isGo = false) {
    if (!this._ready()) return;
    this._tone(isGo ? 880 : 440, isGo ? 880 : 440, isGo ? 0.52 : 0.22, isGo ? 0.24 : 0.18, isGo ? 'triangle' : 'sine');
    if (isGo) this._tone(1320, 1320, 0.5, 0.09, 'sine');
  }

  playUiClick() { this._tone(1650, 920, 0.03, 0.11, 'sine'); }

  playLapComplete(isBest = false) {
    (isBest ? [523.25, 659.25, 783.99, 1046.5] : [523.25, 783.99])
      .forEach((f, i) => this._tone(f, f, isBest ? 0.45 : 0.34, isBest ? 0.14 : 0.12, 'sine', i * 0.085));
  }

  playCallout(kind = 'primary') {
    if (kind === 'danger' || kind === 'elim') { this._tone(310, 220, 0.18, 0.18, 'triangle', 0); this._tone(230, 165, 0.24, 0.18, 'triangle', 0.12); }
    else if (kind === 'cyan') { this._tone(660, 660, 0.14, 0.12, 'sine', 0); this._tone(990, 990, 0.22, 0.13, 'sine', 0.07); }
    else if (kind === 'amber') { this._tone(587.3, 587.3, 0.14, 0.11, 'triangle', 0); this._tone(740, 740, 0.2, 0.11, 'triangle', 0.065); }
    else { this._tone(523.25, 523.25, 0.12, 0.12, 'sine', 0); this._tone(783.99, 783.99, 0.2, 0.13, 'sine', 0.06); }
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
