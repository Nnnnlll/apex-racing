const EDGE_CODES = new Set(['KeyC', 'KeyR', 'Escape', 'KeyP', 'KeyE', 'KeyQ']);
const EDGE_MAP = { shiftUp: 'KeyE', shiftDown: 'KeyQ', camera: 'KeyC', reset: 'KeyR', pause: 'Escape' };

export class InputManager {
  constructor() {
    this.keys = new Set();
    this.edgePressed = new Set();
    this.gamepadIndex = null;
    this._prevButtons = [];
    this.touch = { steerDir: 0, throttle: 0, brake: 0, handbrake: false, boost: false };
    this.touchSteerSensitivity = 1.0;
    this.isTouchDevice = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
    this.tiltEnabled = false;
    this.tiltSteer = 0;

    this.state = {
      throttle: 0, brake: 0, steer: 0, rawSteerInput: 0,
      handbrake: false, boost: false, shiftUp: false, shiftDown: false,
      camera: false, reset: false, pause: false, lookBack: false,
      isKeyboardSteer: true, isAnalogThrottle: false, isAnalogBrake: false,
      steerSensitivity: 1.0,
    };

    this._onKeyDown = (e) => {
      if (e.code === 'Space' || e.code.startsWith('Arrow')) e.preventDefault();
      if (!this.keys.has(e.code) && EDGE_CODES.has(e.code)) this.edgePressed.add(e.code);
      this.keys.add(e.code);
    };
    this._onKeyUp = (e) => { this.keys.delete(e.code); };
    this._onBlur = () => {
      this.keys.clear();
      this.edgePressed.clear();
      this.touch.steerDir = 0;
      this.touch.throttle = 0;
      this.touch.brake = 0;
      this.touch.handbrake = false;
      this.touch.boost = false;
    };
    this._onGPConn = (e) => { if (this.gamepadIndex === null) this.gamepadIndex = e.gamepad.index; };
    this._onGPDisconn = (e) => { if (this.gamepadIndex === e.gamepad.index) { this.gamepadIndex = null; this._prevButtons = []; } };
    this._onDeviceOrientation = (e) => {
      if (!this.tiltEnabled) return;
      const isLandscape = window.innerWidth >= window.innerHeight;
      let raw = isLandscape ? (e.beta ?? 0) : (e.gamma ?? 0);
      if (isLandscape && screen.orientation?.angle === 270) raw = -raw;
      if (Math.abs(raw) < 3.5) { this.tiltSteer = 0; return; }
      const s = Math.sign(raw) * Math.min(1, (Math.abs(raw) - 3.5) / 26);
      this.tiltSteer = -s;
    };

    window.addEventListener('keydown', this._onKeyDown, { passive: false });
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onBlur);
    window.addEventListener('gamepadconnected', this._onGPConn);
    window.addEventListener('gamepaddisconnected', this._onGPDisconn);
    window.addEventListener('deviceorientation', this._onDeviceOrientation);
  }

  async setTiltEnabled(on) {
    this.tiltEnabled = !!on;
    if (!on) { this.tiltSteer = 0; return; }
    if (typeof DeviceOrientationEvent !== 'undefined' && typeof DeviceOrientationEvent.requestPermission === 'function') {
      try {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res !== 'granted') this.tiltEnabled = false;
      } catch { this.tiltEnabled = false; }
    }
  }

  setTouchSteerSensitivity(v) {
    const n = Number(v);
    this.touchSteerSensitivity = Number.isFinite(n) ? Math.max(0.6, Math.min(1.6, n)) : 1.0;
  }

  setTouch(name, active) {
    if (name === 'steer') {
      const n = Number(active) || 0;
      this.touch.steerDir = active == null || Math.abs(n) < 0.1 ? 0 : (n > 0 ? 1 : -1);
    } else if (name === 'throttle' || name === 'brake') {
      this.touch[name] = typeof active === 'number' ? Math.max(0, Math.min(1, active)) : active ? 1 : 0;
    } else if (name === 'handbrake' || name === 'boost') {
      this.touch[name] = !!active;
    } else if (active && EDGE_MAP[name]) {
      this.edgePressed.add(EDGE_MAP[name]);
    }
  }

  _gpEdge(gp, i) {
    const p = !!gp.buttons[i]?.pressed;
    const hit = p && !this._prevButtons[i];
    this._prevButtons[i] = p;
    return hit;
  }

  _pollGamepad() {
    if (this.gamepadIndex === null || !navigator.getGamepads) return null;
    const gp = navigator.getGamepads()[this.gamepadIndex];
    if (!gp) return null;
    const raw = gp.axes[0] || 0;
    const steer = Math.abs(raw) < 0.08 ? 0 : Math.sign(raw) * ((Math.abs(raw) - 0.08) / 0.92);
    const out = this._gpState || (this._gpState = {
      steer: 0, throttle: 0, brake: 0, boost: false, handbrake: false,
      lookBack: false, shiftUp: false, shiftDown: false, camera: false, pause: false, reset: false,
    });
    out.steer = steer;
    out.throttle = gp.buttons[7]?.value || 0;
    out.brake = gp.buttons[6]?.value || 0;
    out.boost = !!(gp.buttons[0]?.pressed || gp.buttons[2]?.pressed);
    out.handbrake = !!gp.buttons[10]?.pressed;
    out.lookBack = !!gp.buttons[3]?.pressed;
    out.shiftUp = this._gpEdge(gp, 5);
    out.shiftDown = this._gpEdge(gp, 4);
    out.camera = this._gpEdge(gp, 1);
    out.pause = this._gpEdge(gp, 9);
    out.reset = this._gpEdge(gp, 8);
    return out;
  }

  update() {
    const k = this.keys;
    const kThr = k.has('KeyW') || k.has('ArrowUp') ? 1 : 0;
    const kBrk = k.has('KeyS') || k.has('ArrowDown') ? 1 : 0;
    const tThr = this.touch.throttle || 0, tBrk = this.touch.brake || 0;
    let throttle = Math.max(kThr, tThr), brake = Math.max(kBrk, tBrk);
    let isAnalogThrottle = tThr > kThr && tThr > 0 && tThr < 1, isAnalogBrake = tBrk > kBrk && tBrk > 0 && tBrk < 1;
    let steer = 0, isKeyboardSteer = true, steerSensitivity = 1.0;
    const kL = k.has('KeyA') || k.has('ArrowLeft'), kR = k.has('KeyD') || k.has('ArrowRight');
    if (kL || kR) {
      steer = (kL ? 1 : 0) - (kR ? 1 : 0);
    } else if (this.touch.steerDir !== 0) {
      steer = this.touch.steerDir;
      isKeyboardSteer = true;
      steerSensitivity = this.touchSteerSensitivity;
    } else if (this.tiltEnabled && Math.abs(this.tiltSteer) > 0.01) {
      steer = this.tiltSteer;
      isKeyboardSteer = false;
    }

    let handbrake = k.has('Space') || this.touch.handbrake;
    let boost = k.has('ShiftLeft') || k.has('ShiftRight') || k.has('KeyN') || this.touch.boost;
    let lookBack = k.has('KeyB');
    let shiftUp = this.edgePressed.delete('KeyE');
    let shiftDown = this.edgePressed.delete('KeyQ');
    let camera = this.edgePressed.delete('KeyC');
    let reset = this.edgePressed.delete('KeyR');
    let pause = this.edgePressed.delete('Escape') || this.edgePressed.delete('KeyP');

    const gp = this._pollGamepad();
    if (gp) {
      if (gp.throttle > throttle) { throttle = gp.throttle; isAnalogThrottle = true; }
      if (gp.brake > brake) { brake = gp.brake; isAnalogBrake = true; }
      if (Math.abs(gp.steer) > 0.01) { steer = -gp.steer; isKeyboardSteer = false; steerSensitivity = 1.0; }
      handbrake ||= gp.handbrake;
      boost ||= gp.boost;
      lookBack ||= gp.lookBack;
      shiftUp ||= gp.shiftUp;
      shiftDown ||= gp.shiftDown;
      camera ||= gp.camera;
      reset ||= gp.reset;
      pause ||= gp.pause;
    }

    this.edgePressed.clear();
    const st = this.state;
    st.throttle = throttle;
    st.brake = brake;
    st.steer = steer;
    st.rawSteerInput = steer;
    st.handbrake = handbrake;
    st.boost = boost;
    st.shiftUp = shiftUp;
    st.shiftDown = shiftDown;
    st.camera = camera;
    st.reset = reset;
    st.pause = pause;
    st.lookBack = lookBack;
    st.isKeyboardSteer = isKeyboardSteer;
    st.isAnalogThrottle = isAnalogThrottle;
    st.isAnalogBrake = isAnalogBrake;
    st.steerSensitivity = steerSensitivity;
    return st;
  }

  consumeTransient() {
    this.state.shiftUp = this.state.shiftDown = this.state.camera = this.state.reset = this.state.pause = false;
  }

  dispose() {
    window.removeEventListener('keydown', this._onKeyDown);
    window.removeEventListener('keyup', this._onKeyUp);
    window.removeEventListener('blur', this._onBlur);
    window.removeEventListener('deviceorientation', this._onDeviceOrientation);
    window.removeEventListener('gamepadconnected', this._onGPConn);
    window.removeEventListener('gamepaddisconnected', this._onGPDisconn);
  }
}
