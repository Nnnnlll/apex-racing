const FORM_TAGS = new Set(['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON']);
const PREVENT_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space']);
const EDGE_MAP = { shiftUp: 'KeyE', shiftDown: 'KeyQ', camera: 'KeyC', reset: 'KeyR', pause: 'Escape' };

export class InputManager {
  constructor() {
    this.keys = new Set();
    this.edgePressed = new Set();
    this.touch = { left: false, right: false, steerValue: null, throttle: 0, brake: 0, handbrake: false, boost: false };
    this.tiltEnabled = false;
    this.tiltSteer = 0;
    this.gamepadIndex = null;
    this._prevButtons = {};
    this.state = {
      throttle: 0, brake: 0, steer: 0, rawSteerInput: 0, handbrake: false, boost: false,
      shiftUp: false, shiftDown: false, camera: false, reset: false, pause: false, lookBack: false, isKeyboardSteer: true,
    };

    this._onKeyDown = (e) => {
      if (!FORM_TAGS.has(document.activeElement?.tagName) && PREVENT_KEYS.has(e.code)) e.preventDefault();
      if (!this.keys.has(e.code)) this.edgePressed.add(e.code);
      this.keys.add(e.code);
    };
    this._onKeyUp = (e) => this.keys.delete(e.code);
    this._onBlur = () => {
      this.keys.clear();
      this.edgePressed.clear();
      Object.assign(this.touch, { left: false, right: false, steerValue: null, throttle: 0, brake: 0, handbrake: false, boost: false });
      this.tiltSteer = 0;
    };
    this._onDeviceOrientation = this._onDeviceOrientation.bind(this);
    this._onGPConn = (e) => { this.gamepadIndex = e.gamepad.index; };
    this._onGPDisconn = (e) => { if (this.gamepadIndex === e.gamepad.index) this.gamepadIndex = null; };

    window.addEventListener('keydown', this._onKeyDown);
    window.addEventListener('keyup', this._onKeyUp);
    window.addEventListener('blur', this._onBlur);
    window.addEventListener('gamepadconnected', this._onGPConn);
    window.addEventListener('gamepaddisconnected', this._onGPDisconn);

    const hasTouch = typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0);
    const mq = (q) => !!window?.matchMedia?.(q).matches;
    this.isCoarsePointer = mq('(pointer: coarse)');
    this.isTouchDevice = hasTouch && (this.isCoarsePointer || !mq('(pointer: fine)'));
  }

  _onDeviceOrientation(e) {
    if (!this.tiltEnabled) return;
    const angle = typeof screen !== 'undefined' && typeof screen.orientation?.angle === 'number'
      ? screen.orientation.angle : (typeof window.orientation === 'number' ? window.orientation : 90);
    const deg = angle === 90 ? -(e.beta || 0) : (angle === -90 || angle === 270) ? (e.beta || 0) : -(e.gamma || 0);
    const abs = Math.abs(deg);
    this.tiltSteer = abs < 3 ? 0 : Math.sign(deg) * Math.min(1, (abs - 3) / 26);
  }

  async setTiltEnabled(enabled) {
    if (!enabled) {
      this.tiltEnabled = false;
      this.tiltSteer = 0;
      window.removeEventListener('deviceorientation', this._onDeviceOrientation);
      return false;
    }
    if (typeof DeviceOrientationEvent === 'undefined') return false;
    try {
      if (typeof DeviceOrientationEvent.requestPermission === 'function' && (await DeviceOrientationEvent.requestPermission()) !== 'granted') return false;
      this.tiltEnabled = true;
      window.addEventListener('deviceorientation', this._onDeviceOrientation);
      return true;
    } catch {
      this.tiltEnabled = false;
      return false;
    }
  }

  setTouch(name, active) {
    if (name === 'steer') {
      this.touch.steerValue = active == null ? null : Math.max(-1, Math.min(1, Number(active) || 0));
    } else if (name === 'throttle' || name === 'brake') {
      this.touch[name] = typeof active === 'number' ? Math.max(0, Math.min(1, active)) : active ? 1 : 0;
    } else if (name === 'left' || name === 'right' || name === 'handbrake' || name === 'boost') {
      this.touch[name] = !!active;
    } else if (active && EDGE_MAP[name]) {
      this.edgePressed.add(EDGE_MAP[name]);
    }
  }

  _pollGamepad() {
    if (this.gamepadIndex === null || !navigator.getGamepads) return null;
    const gp = navigator.getGamepads()[this.gamepadIndex];
    if (!gp) return null;
    const raw = gp.axes[0] || 0;
    const steer = Math.abs(raw) < 0.08 ? 0 : Math.sign(raw) * ((Math.abs(raw) - 0.08) / 0.92);
    const edge = (i) => { const p = !!gp.buttons[i]?.pressed; const hit = p && !this._prevButtons[i]; this._prevButtons[i] = p; return hit; };
    return {
      steer, throttle: gp.buttons[7]?.value || 0, brake: gp.buttons[6]?.value || 0,
      boost: !!(gp.buttons[0]?.pressed || gp.buttons[2]?.pressed), handbrake: !!gp.buttons[10]?.pressed,
      lookBack: !!gp.buttons[3]?.pressed, shiftUp: edge(5), shiftDown: edge(4), camera: edge(1), pause: edge(9), reset: edge(8),
    };
  }

  update() {
    const k = this.keys;
    const kThr = k.has('KeyW') || k.has('ArrowUp') ? 1 : 0;
    const kBrk = k.has('KeyS') || k.has('ArrowDown') ? 1 : 0;
    const tThr = this.touch.throttle || 0, tBrk = this.touch.brake || 0;
    let throttle = Math.max(kThr, tThr), brake = Math.max(kBrk, tBrk);
    let isAnalogThrottle = tThr > kThr && tThr > 0, isAnalogBrake = tBrk > kBrk && tBrk > 0;
    let steer = 0, isKeyboardSteer = true;
    const kL = k.has('KeyA') || k.has('ArrowLeft'), kR = k.has('KeyD') || k.has('ArrowRight');
    if (kL || kR) steer = (kL ? 1 : 0) - (kR ? 1 : 0);
    else if (this.touch.steerValue !== null) { steer = this.touch.steerValue; isKeyboardSteer = false; }
    else if (this.touch.left || this.touch.right) steer = (this.touch.left ? 1 : 0) - (this.touch.right ? 1 : 0);
    else if (this.tiltEnabled && Math.abs(this.tiltSteer) > 0.01) { steer = this.tiltSteer; isKeyboardSteer = false; }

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
      if (Math.abs(gp.steer) > 0.01) { steer = -gp.steer; isKeyboardSteer = false; }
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
    Object.assign(this.state, { throttle, brake, steer, rawSteerInput: steer, handbrake, boost, shiftUp, shiftDown, camera, reset, pause, lookBack, isKeyboardSteer, isAnalogThrottle, isAnalogBrake });
    return this.state;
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
