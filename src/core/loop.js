export const FIXED_DT = 1 / 240;
export const MAX_SUBSTEPS = 10;

export class GameLoop {
  constructor(onFixedStep, onRender) {
    this.onFixedStep = onFixedStep;
    this.onRender = onRender;
    this.running = false;
    this.rafId = this.lastTime = this.accumulator = this.elapsed = this.frameCount = 0;
    this.fps = 60;
    this.frameMs = 16.6;
    this.maxFps = 120;
    this._minFrameMs = 1000 / 120;
    this._frameEps = Math.min(1.5, this._minFrameMs * 0.25);
    this._lastRenderTime = 0;
    this._nextFrameTime = 0;
    this._fpsTimer = this._fpsFrames = 0;
    this._tick = this._tick.bind(this);
  }

  setMaxFps(fps) {
    const n = Number(fps);
    this.maxFps = Number.isFinite(n) && n >= 24 ? Math.min(240, n) : 120;
    this._minFrameMs = 1000 / this.maxFps;
    this._frameEps = Math.min(1.5, this._minFrameMs * 0.25);
    this._nextFrameTime = 0;
  }

  start() {
    if (this.running) return;
    this.running = true;
    const now = performance.now();
    this.lastTime = now;
    this._lastRenderTime = 0;
    this._nextFrameTime = 0;
    this.accumulator = 0;
    this.rafId = requestAnimationFrame(this._tick);
  }

  stop() {
    this.running = false;
    if (this.rafId) cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  _tick(now) {
    if (!this.running) return;
    this.rafId = requestAnimationFrame(this._tick);
    if (this._nextFrameTime > 0 && now < this._nextFrameTime - this._frameEps) return;
    if (this._nextFrameTime === 0 || now - this._nextFrameTime > this._minFrameMs * 1.5) {
      this._nextFrameTime = now + this._minFrameMs;
    } else {
      this._nextFrameTime = Math.max(now + this._minFrameMs * 0.5, this._nextFrameTime + this._minFrameMs);
    }
    const rawDt = (now - this.lastTime) * 0.001;
    this.lastTime = now;
    this._lastRenderTime = now;
    const dt = Math.min(Math.max(rawDt, 0), 0.1);
    this.frameMs = this.frameMs * 0.9 + rawDt * 100;
    this._fpsTimer += rawDt;
    if (++this._fpsFrames && this._fpsTimer >= 0.5) {
      this.fps = this._fpsFrames / this._fpsTimer;
      this._fpsTimer = this._fpsFrames = 0;
    }
    this.accumulator += dt;
    let steps = 0;
    while (this.accumulator >= FIXED_DT && steps < MAX_SUBSTEPS) {
      this.onFixedStep(FIXED_DT, this.elapsed);
      this.accumulator -= FIXED_DT;
      this.elapsed += FIXED_DT;
      steps++;
    }
    if (steps === MAX_SUBSTEPS && this.accumulator > FIXED_DT) this.accumulator = 0;
    this.onRender(dt, this.accumulator / FIXED_DT, this.elapsed);
    this.frameCount++;
  }
}
