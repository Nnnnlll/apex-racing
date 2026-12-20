import { formatTime } from '../game/raceManager.js';

const MODE_LABELS = { gp: '大奖赛', elimination: '淘汰赛', time_trial: '计时赛', free: '自由驾驶' };
const MAX_RPM = 9000, REDLINE_RPM = 7500, LED_N = 12;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function slipToColor(slip) {
  const s = clamp(slip || 0, 0, 1), t = s < 0.5 ? s * 2 : (s - 0.5) * 2;
  const h = s < 0.5 ? 145 - 107 * t : 38 - 30 * t;
  const sat = s < 0.5 ? 72 + 20 * t : 92 - 6 * t;
  return `hsl(${h.toFixed(0)},${sat.toFixed(0)}%,${(s < 0.5 ? 52 + 4 * t : 56 + 2 * t).toFixed(0)}%)`;
}

function setupCanvasDPR(cv, w, h, inline = true) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  if (inline) { cv.style.width = `${w}px`; cv.style.height = `${h}px`; }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}

export class GameHUD {
  constructor(container, trackData = null, isTouchDevice = false) {
    this.container = container;
    this.isTouchDevice = !!isTouchDevice;
    this._trackMapPoints = [];
    this._startLine = null;
    this._mapScale = 1;
    this._mapOX = this._mapOZ = this._gSmoothLat = this._gSmoothLong = 0;
    this._onTouch = this._toastTimer = null;
    this._actions = {};
    this._touchCleanup = [];
    this._touchScale = 1;
    this._returnRaf = 0;
    this._lastCameraLabel = '';
    this._gTrail = [];
    this._c = {};

    this.root = document.createElement('div');
    this.root.id = 'hud-root';
    this.root.className = `hud-root${this.isTouchDevice ? ' has-touch' : ''}`;
    this._buildDOM();
    this.container.appendChild(this.root);
    this._initCanvases();
    if (trackData) this.setTrack(trackData);
  }

  _haptic(ms = 10) { try { navigator?.vibrate?.(ms); } catch { /* ignore */ } }

  _buildDOM() {
    this.root.innerHTML = `
      <div class="hud-tl-wrap">
        <div class="hud-box hud-top-left">
          <div class="hud-stat-cell hud-stat-pos"><span class="hud-cell-label">排名</span><div class="hud-pos-val" id="hud-pos">P1<span class="hud-val-denom">/6</span></div></div>
          <div class="hud-stat-cell"><span class="hud-cell-label">圈数</span><div class="hud-lap-val" id="hud-lap">1<span class="hud-val-denom">/3</span></div></div>
          <div class="hud-stat-cell hud-stat-score"><span class="hud-cell-label">得分</span><div class="hud-score-val" id="hud-score-val">0</div></div>
        </div>
        <div class="hud-replay-tag" id="hud-replay-tag"><span class="hud-replay-dot"></span><span>回放模式</span></div>
      </div>
      <div class="hud-tr-wrap">
        <div class="hud-box hud-top-right">
          <div class="hud-time-head"><span class="hud-mode-label" id="hud-mode-label">大奖赛</span><span class="hud-delta" id="hud-delta"></span></div>
          <div class="hud-lap-time" id="hud-lap-time">00:00.000</div>
          <div class="hud-best-row"><span>最快圈</span><span class="hud-best-val" id="hud-best-lap">--:--.---</span></div>
          <div class="hud-sectors" id="hud-sectors"><span class="hud-sector-bar"></span><span class="hud-sector-bar"></span><span class="hud-sector-bar"></span></div>
        </div>
        <div class="hud-quick-bar" id="hud-quick-bar" aria-label="快捷操作">
          <button type="button" class="touch-btn hud-quick-btn" id="hud-btn-cam" data-action="camera" aria-label="切换视角"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h2l1.4-1.8h4.2L15.5 6h2A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5z"/><circle cx="12" cy="12.5" r="3.2"/></svg></button>
          <button type="button" class="touch-btn hud-quick-btn" id="hud-btn-reset" data-action="reset" aria-label="复位车辆"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 1 0 2.3-5.6L4 8.5"/><path d="M4 4v4.5h4.5"/></svg></button>
          <button type="button" class="touch-btn hud-quick-btn" id="hud-btn-fs" data-action="fullscreen" aria-label="切换全屏"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M8 4H4v4M16 4h4v4M20 16v4h-4M4 16v4h4"/></svg></button>
          <button type="button" class="touch-btn hud-quick-btn" id="hud-btn-pause" data-action="pause" aria-label="暂停"><svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg></button>
        </div>
      </div>
      <div class="hud-box hud-minimap-panel"><canvas class="hud-minimap-canvas" id="hud-minimap-canvas"></canvas></div>
      <div class="hud-box hud-telemetry-panel">
        <div class="hud-tele-row">
          <div class="hud-tires"><div class="hud-tire" id="hud-tire-fl"></div><div class="hud-tire" id="hud-tire-fr"></div><div class="hud-tire" id="hud-tire-rl"></div><div class="hud-tire" id="hud-tire-rr"></div></div>
          <canvas class="hud-gforce-canvas" id="hud-gforce-canvas"></canvas>
          <div class="hud-pedals">
            <div class="hud-pedal-col hud-pedal-brake"><div class="hud-pedal-track"><div class="hud-pedal-fill" id="hud-bar-brake"></div></div><span class="hud-pedal-label">B</span></div>
            <div class="hud-pedal-col hud-pedal-throttle"><div class="hud-pedal-track"><div class="hud-pedal-fill" id="hud-bar-throttle"></div></div><span class="hud-pedal-label">T</span></div>
          </div>
        </div>
        <div class="hud-assists"><span class="hud-assist-flag" id="hud-flag-abs">ABS</span><span class="hud-assist-flag" id="hud-flag-tcs">TCS</span><span class="hud-assist-flag" id="hud-flag-esc">ESC</span></div>
      </div>
      <div class="hud-box hud-cluster-panel">
        <div class="hud-shift-strip" id="hud-shift-strip">${'<span class="hud-shift-led"></span>'.repeat(LED_N)}</div>
        <div class="hud-cluster-body">
          <div class="hud-cluster-micro" aria-hidden="true">
            <div class="hud-micro-tires"><span class="hud-micro-tire" id="hud-mtire-fl"></span><span class="hud-micro-tire" id="hud-mtire-fr"></span><span class="hud-micro-tire" id="hud-mtire-rl"></span><span class="hud-micro-tire" id="hud-mtire-rr"></span></div>
            <div class="hud-micro-assists"><span class="hud-micro-dot" id="hud-mflag-abs">A</span><span class="hud-micro-dot" id="hud-mflag-tcs">T</span><span class="hud-micro-dot" id="hud-mflag-esc">E</span></div>
          </div>
          <div class="hud-tach-wrap"><canvas class="hud-tach-canvas" id="hud-tach-canvas"></canvas>
            <div class="hud-cluster-readout">
              <div class="hud-speed-row"><span class="hud-speed-val" id="hud-speed-val">0</span><span class="hud-speed-unit" id="hud-speed-unit">km/h</span></div>
              <div class="hud-gear-row"><span class="hud-gear-badge" id="hud-gear-badge">N</span><span class="hud-rpm-text" id="hud-rpm-text">900 RPM</span></div>
            </div>
          </div>
        </div>
        <div class="hud-ers-row" id="hud-ers-row"><span class="hud-ers-label">ERS</span><div class="hud-ers-track"><div class="hud-ers-fill" id="hud-ers-fill"></div></div><span class="hud-ers-pct" id="hud-ers-pct">100%</span></div>
      </div>
      <div class="hud-center">
        <div class="hud-lights-gantry" id="hud-lights-gantry">${'<span class="hud-light-pod"></span>'.repeat(5)}</div>
        <div class="hud-go-flash" id="hud-go-flash">GO!</div>
        <div class="hud-elim-pill" id="hud-elim-pill"></div>
        <div class="hud-corner-alert" id="hud-corner-alert"></div>
        <div class="hud-callout-pill" id="hud-callout-pill"></div>
        <div class="hud-banner hud-banner-false-start" id="hud-banner-false">抢跑！</div>
        <div class="hud-banner hud-banner-best" id="hud-banner-best">最快圈速！</div>
        <div class="hud-banner hud-banner-wrong-way" id="hud-banner-wrong">逆行！请掉头</div>
      </div>
      <div class="hud-cam-toast" id="hud-cam-toast"></div>
      <div class="touch-controls" id="touch-controls">
        <div class="touch-left-group">
          <div class="touch-steer-pad" id="touch-steer-pad" role="slider" aria-label="滑动转向" aria-valuemin="-100" aria-valuemax="100" aria-valuenow="0">
            <div class="touch-steer-hint" aria-hidden="true"><span>滑动转向</span></div>
            <div class="touch-steer-track">
              <div class="touch-steer-center-mark"></div>
              <div class="touch-steer-fill" id="touch-steer-fill"></div>
              <div class="touch-steer-thumb" id="touch-steer-thumb"></div>
            </div>
          </div>
          <div class="touch-tilt-badge" id="touch-tilt-badge">陀螺仪转向</div>
        </div>
        <div class="touch-right-group">
          <div class="touch-shift-col" id="touch-shift-col">
            <button type="button" class="touch-btn touch-shift-btn" id="touch-shift-up" data-touch-edge="shiftUp" aria-label="升挡">+</button>
            <button type="button" class="touch-btn touch-shift-btn" id="touch-shift-down" data-touch-edge="shiftDown" aria-label="降挡">−</button>
          </div>
          <div class="touch-brake-col">
            <button type="button" class="touch-btn touch-handbrake-btn" id="touch-handbrake" data-touch="handbrake" aria-label="手刹"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="5.5"/><path d="M4.2 7.5a9.2 9.2 0 0 0 0 9M19.8 7.5a9.2 9.2 0 0 1 0 9"/><path d="M10.4 9.5h2a1.6 1.6 0 0 1 0 3.2h-2zm0 0V15" stroke-width="1.6"/></svg></button>
            <button type="button" class="touch-btn touch-pedal-btn touch-brake-btn" id="touch-brake" data-touch="brake" aria-label="刹车"><span class="touch-pedal-bar" id="touch-brake-bar"></span><svg class="touch-pedal-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M5 18h14M7 14h10M8 6h8l1 5H7z"/></svg><span class="touch-pedal-text">刹车</span></button>
          </div>
          <div class="touch-throttle-col">
            <button type="button" class="touch-btn touch-boost-btn" id="touch-boost" data-touch="boost" aria-label="氮气加速"><svg class="touch-boost-svg" viewBox="0 0 48 48" aria-hidden="true"><circle class="touch-boost-ring-bg" cx="24" cy="24" r="21"/><circle class="touch-boost-ring" id="touch-boost-ring" cx="24" cy="24" r="21" stroke-dasharray="131.95" stroke-dashoffset="0"/></svg><svg class="touch-boost-icon" viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><path d="M13.2 2.5L5.5 13h5.6l-1.3 8.5L18.5 10.6h-5.7z"/></svg></button>
            <button type="button" class="touch-btn touch-pedal-btn touch-throttle-btn" id="touch-throttle" data-touch="throttle" aria-label="油门"><span class="touch-pedal-bar" id="touch-throttle-bar"></span><svg class="touch-pedal-icon" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V6M7.5 10.5L12 6l4.5 4.5"/></svg><span class="touch-pedal-text">油门</span></button>
          </div>
        </div>
      </div>`;

    const q = (s) => this.root.querySelector(s);
    this.el = {
      pos: q('#hud-pos'), lap: q('#hud-lap'), score: q('#hud-score-val'), replay: q('#hud-replay-tag'),
      mode: q('#hud-mode-label'), lapTime: q('#hud-lap-time'), bestLap: q('#hud-best-lap'), delta: q('#hud-delta'),
      barB: q('#hud-bar-brake'), barT: q('#hud-bar-throttle'), speed: q('#hud-speed-val'), unit: q('#hud-speed-unit'),
      gear: q('#hud-gear-badge'), rpm: q('#hud-rpm-text'), ersRow: q('#hud-ers-row'), ersFill: q('#hud-ers-fill'),
      ersPct: q('#hud-ers-pct'), lights: q('#hud-lights-gantry'), go: q('#hud-go-flash'), elim: q('#hud-elim-pill'),
      corner: q('#hud-corner-alert'), callout: q('#hud-callout-pill'), bFalse: q('#hud-banner-false'),
      bBest: q('#hud-banner-best'), bWrong: q('#hud-banner-wrong'), toast: q('#hud-cam-toast'),
      tBarT: q('#touch-throttle-bar'), tBarB: q('#touch-brake-bar'), tBoost: q('#touch-boost'), tBoostRing: q('#touch-boost-ring'),
    };
    this.elSectors = Array.from(this.root.querySelectorAll('#hud-sectors .hud-sector-bar'));
    this.elTires = ['#hud-tire-fl', '#hud-tire-fr', '#hud-tire-rl', '#hud-tire-rr'].map(q);
    this.elMicroTires = ['#hud-mtire-fl', '#hud-mtire-fr', '#hud-mtire-rl', '#hud-mtire-rr'].map(q);
    this.elFlags = [['abs', q('#hud-flag-abs'), q('#hud-mflag-abs')], ['tcs', q('#hud-flag-tcs'), q('#hud-mflag-tcs')], ['esc', q('#hud-flag-esc'), q('#hud-mflag-esc')]];
    this.elLeds = Array.from(this.root.querySelectorAll('#hud-shift-strip .hud-shift-led'));
    this.elPods = Array.from(this.el.lights.querySelectorAll('.hud-light-pod'));
    this.minimapCanvas = q('#hud-minimap-canvas');
    this.gforceCanvas = q('#hud-gforce-canvas');
    this.tachCanvas = q('#hud-tach-canvas');
    this._bindTouchControls();
  }

  _bindTouchControls() {
    const wrap = this.root.querySelector('#touch-controls');
    const prevent = (e) => e.preventDefault();
    const listen = (el, ev, fn, opt) => { el.addEventListener(ev, fn, opt); this._touchCleanup.push(() => el.removeEventListener(ev, fn)); };

    if (wrap) {
      for (const ev of ['contextmenu', 'selectstart', 'gesturestart', 'gesturechange']) listen(wrap, ev, prevent, { passive: false });

      const pad = wrap.querySelector('#touch-steer-pad');
      const thumb = wrap.querySelector('#touch-steer-thumb');
      const fill = wrap.querySelector('#touch-steer-fill');
      const rightTouchOwners = new Map();
      let steerTouchId = null, steerAnchorX = 0, steerVal = 0, lastTouchTs = 0, mouseSteer = false;

      const getMaxTravel = () => clamp(72 * (this._touchScale || 1), 62, 88);
      const findTouch = (list, id) => {
        if (!list) return null;
        for (let i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i];
        return null;
      };
      const cancelReturn = () => { if (this._returnRaf) { cancelAnimationFrame(this._returnRaf); this._returnRaf = 0; } };
      const setSteerVisual = (v, dragging) => {
        const pct = clamp(50 - v * 42, 8, 92);
        if (thumb) { thumb.style.left = `${pct}%`; thumb.classList.toggle('is-active', Math.abs(v) > 0.015); }
        if (fill) {
          const span = Math.min(42, Math.abs(v) * 42);
          fill.style.left = v > 0 ? `${50 - span}%` : '50%';
          fill.style.width = span > 0.2 ? `${span}%` : '0%';
        }
        pad?.classList.toggle('is-dragging', !!dragging);
        pad?.setAttribute('aria-valuenow', String(Math.round(-v * 100)));
      };
      const startSmoothReturn = () => {
        cancelReturn();
        if (Math.abs(steerVal) < 0.008) { steerVal = 0; setSteerVisual(0, false); this._onTouch?.('steer', null); return; }
        let lastTs = performance.now();
        const step = (now) => {
          const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
          lastTs = now;
          steerVal *= Math.exp(-18 * dt);
          if (Math.abs(steerVal) < 0.008) {
            steerVal = 0; this._returnRaf = 0;
            setSteerVisual(0, false); this._onTouch?.('steer', null);
          } else {
            setSteerVisual(steerVal, false); this._onTouch?.('steer', steerVal);
            this._returnRaf = requestAnimationFrame(step);
          }
        };
        this._returnRaf = requestAnimationFrame(step);
      };
      const applySteerX = (x) => {
        const maxT = getMaxTravel();
        const dx = x - steerAnchorX;
        if (dx > maxT) steerAnchorX = x - maxT;
        else if (dx < -maxT) steerAnchorX = x + maxT;
        steerVal = clamp((steerAnchorX - x) / maxT, -1, 1);
        setSteerVisual(steerVal, true);
        this._onTouch?.('steer', steerVal);
      };

      const onSteerStart = (e) => {
        e.preventDefault(); e.stopPropagation(); lastTouchTs = Date.now();
        if (steerTouchId !== null) return;
        const list = e.changedTouches;
        for (let i = 0; i < list.length; i++) {
          const t = list[i];
          if (rightTouchOwners.has(t.identifier)) continue;
          steerTouchId = t.identifier;
          steerAnchorX = t.clientX;
          cancelReturn();
          steerVal = 0;
          setSteerVisual(0, true);
          this._haptic(8);
          this._onTouch?.('steer', 0);
          break;
        }
      };
      const onSteerMove = (e) => {
        if (steerTouchId === null) return;
        const t = findTouch(e.changedTouches, steerTouchId) || findTouch(e.touches, steerTouchId);
        if (!t) return;
        e.preventDefault();
        applySteerX(t.clientX);
      };
      const onSteerEnd = (e) => {
        if (steerTouchId === null || !findTouch(e.changedTouches, steerTouchId)) return;
        if (e.currentTarget === pad) e.preventDefault();
        steerTouchId = null;
        startSmoothReturn();
      };
      for (const [el, ev, fn, o] of [
        [pad, 'touchstart', onSteerStart, { passive: false }],
        [pad, 'touchmove', onSteerMove, { passive: false }],
        [pad, 'touchend', onSteerEnd, { passive: false }],
        [pad, 'touchcancel', onSteerEnd, { passive: false }],
        [window, 'touchmove', onSteerMove, { passive: false }],
        [window, 'touchend', onSteerEnd, { passive: false }],
        [window, 'touchcancel', onSteerEnd, { passive: false }],
      ]) listen(el, ev, fn, o);

      // Mouse-only fallback for desktop ?touch=1 preview
      const onMouseSteerDown = (e) => {
        if (Date.now() - lastTouchTs <= 500 || e.button !== 0) return;
        e.preventDefault(); e.stopPropagation();
        mouseSteer = true; steerAnchorX = e.clientX; cancelReturn(); steerVal = 0;
        setSteerVisual(0, true); this._onTouch?.('steer', 0);
      };
      const onMouseSteerMove = (e) => { if (mouseSteer) { e.preventDefault(); applySteerX(e.clientX); } };
      const onMouseSteerUp = () => { if (mouseSteer) { mouseSteer = false; startSmoothReturn(); } };
      listen(pad, 'mousedown', onMouseSteerDown);
      listen(window, 'mousemove', onMouseSteerMove);
      listen(window, 'mouseup', onMouseSteerUp);

      const resetAll = () => {
        if (steerTouchId !== null || mouseSteer) { steerTouchId = null; mouseSteer = false; cancelReturn(); steerVal = 0; setSteerVisual(0, false); this._onTouch?.('steer', null); }
        for (const releaseAll of [...rightTouchOwners.values()]) releaseAll();
        rightTouchOwners.clear();
      };
      listen(window, 'blur', resetAll);

      wrap.querySelectorAll('[data-touch]').forEach((btn) => {
        const name = btn.dataset.touch, ids = new Set();
        let mouseDown = false;
        const sync = () => {
          const active = ids.size > 0 || mouseDown;
          btn.classList.toggle('is-pressed', active);
          this._onTouch?.(name, active ? 1 : 0);
        };
        const releaseId = (id) => { if (ids.delete(id)) { rightTouchOwners.delete(id); sync(); } };
        const clearBtn = () => { ids.clear(); mouseDown = false; sync(); };

        const onStart = (e) => {
          e.preventDefault(); e.stopPropagation(); lastTouchTs = Date.now();
          let added = false;
          for (let i = 0; i < e.changedTouches.length; i++) {
            const t = e.changedTouches[i];
            if (t.identifier === steerTouchId || rightTouchOwners.has(t.identifier)) continue;
            if (!ids.size && !mouseDown) this._haptic(name === 'boost' ? 14 : 10);
            ids.add(t.identifier); rightTouchOwners.set(t.identifier, clearBtn); added = true;
          }
          if (added) sync();
        };
        const onEnd = (e) => {
          let hit = false;
          for (let i = 0; i < e.changedTouches.length; i++) {
            if (ids.has(e.changedTouches[i].identifier)) { releaseId(e.changedTouches[i].identifier); hit = true; }
          }
          if (hit && e.currentTarget === btn) e.preventDefault();
        };
        for (const [el, ev, fn, o] of [
          [btn, 'touchstart', onStart, { passive: false }],
          [btn, 'touchmove', prevent, { passive: false }],
          [btn, 'touchend', onEnd, { passive: false }],
          [btn, 'touchcancel', onEnd, { passive: false }],
          [window, 'touchend', onEnd, { passive: false }],
          [window, 'touchcancel', onEnd, { passive: false }],
        ]) listen(el, ev, fn, o);

        const onMDown = (e) => {
          if (Date.now() - lastTouchTs <= 500 || e.button !== 0) return;
          e.preventDefault(); e.stopPropagation(); mouseDown = true; sync();
        };
        const onMUp = () => { if (mouseDown) { mouseDown = false; sync(); } };
        listen(btn, 'mousedown', onMDown);
        listen(window, 'mouseup', onMUp);
      });

      wrap.querySelectorAll('[data-touch-edge]').forEach((btn) => {
        const edgeName = btn.dataset.touchEdge, ids = new Set();
        const clearEdge = () => { ids.clear(); btn.classList.remove('is-pressed'); };
        const onStart = (e) => {
          e.preventDefault(); e.stopPropagation(); lastTouchTs = Date.now();
          let triggered = false;
          for (let i = 0; i < e.changedTouches.length; i++) {
            const t = e.changedTouches[i];
            if (t.identifier === steerTouchId || rightTouchOwners.has(t.identifier)) continue;
            if (!ids.size) { this._haptic(12); triggered = true; }
            ids.add(t.identifier); rightTouchOwners.set(t.identifier, clearEdge);
          }
          if (triggered) { btn.classList.add('is-pressed'); this._onTouch?.(edgeName, true); }
        };
        const onEnd = (e) => {
          for (let i = 0; i < e.changedTouches.length; i++) {
            const id = e.changedTouches[i].identifier;
            if (ids.delete(id)) rightTouchOwners.delete(id);
          }
          if (!ids.size) btn.classList.remove('is-pressed');
        };
        for (const [el, ev, fn, o] of [
          [btn, 'touchstart', onStart, { passive: false }],
          [btn, 'touchmove', prevent, { passive: false }],
          [btn, 'touchend', onEnd, { passive: false }],
          [btn, 'touchcancel', onEnd, { passive: false }],
          [window, 'touchend', onEnd, { passive: false }],
          [window, 'touchcancel', onEnd, { passive: false }],
        ]) listen(el, ev, fn, o);
        listen(btn, 'mousedown', (e) => {
          if (Date.now() - lastTouchTs <= 500 || e.button !== 0) return;
          e.preventDefault(); e.stopPropagation(); btn.classList.add('is-pressed'); this._onTouch?.(edgeName, true);
        });
        listen(window, 'mouseup', () => btn.classList.remove('is-pressed'));
      });
    }

    const actMap = { camera: 'onCamera', reset: 'onReset', fullscreen: 'onFullscreen', pause: 'onPause' };
    this.root.querySelectorAll('#hud-quick-bar [data-action]').forEach((btn) => {
      listen(btn, 'click', (e) => { e.preventDefault(); e.stopPropagation(); this._haptic(10); this._actions[actMap[btn.dataset.action]]?.(); });
    });
  }

  setTouchLayout(layout = {}) {
    const offsetY = clamp(Number(layout.offsetY ?? 24), 0, 80);
    const insetX = clamp(Number(layout.insetX ?? 28), 8, 80);
    const scale = clamp(Number(layout.scale ?? 1.0), 0.8, 1.3);
    this._touchScale = scale;
    const wrap = this.root.querySelector('#touch-controls');
    if (wrap) {
      wrap.style.setProperty('--tc-bottom', `${Math.round(offsetY)}px`);
      wrap.style.setProperty('--tc-inset', `${Math.round(insetX)}px`);
      wrap.style.setProperty('--tc-scale', scale.toFixed(2));
    }
  }

  setTouchHandlers(fn) { this._onTouch = typeof fn === 'function' ? fn : null; }
  setActionHandlers(a = {}) { this._actions = a || {}; }
  setTouchEnabled(on) { this.isTouchDevice = !!on; this.root.classList.toggle('has-touch', this.isTouchDevice); }
  setTouchSteerMode(mode) { this.root.classList.toggle('touch-tilt-mode', mode === 'tilt'); }
  setManualShift(on) { this.root.classList.toggle('manual-shift', !!on); }
  show(visible) { this.root.classList.toggle('is-hidden', !visible); }

  _initCanvases() {
    this.minimapW = 154; this.minimapH = 124;
    this.minimapCtx = setupCanvasDPR(this.minimapCanvas, this.minimapW, this.minimapH, false);
    this.gforceSize = 68;
    this.gforceCtx = setupCanvasDPR(this.gforceCanvas, this.gforceSize, this.gforceSize);
    this.tachW = 224; this.tachH = 132;
    this.tachCtx = setupCanvasDPR(this.tachCanvas, this.tachW, this.tachH, false);
  }

  setTrack(td) {
    this._trackMapPoints = [];
    this._startLine = null;
    if (!td?.samples?.length || !td.bounds) return;
    const pad = 14, b = td.bounds;
    const sc = Math.min((this.minimapW - pad * 2) / Math.max(1, b.maxX - b.minX), (this.minimapH - pad * 2) / Math.max(1, b.maxZ - b.minZ));
    const ox = this.minimapW * 0.5 - b.center.x * sc, oz = this.minimapH * 0.5 - b.center.z * sc;
    this._mapScale = sc; this._mapOX = ox; this._mapOZ = oz;
    const step = Math.max(1, Math.floor(td.sampleCount / 180));
    for (let i = 0; i < td.sampleCount; i += step) this._trackMapPoints.push([td.samples[i].pos.x * sc + ox, td.samples[i].pos.z * sc + oz]);
    const s0 = td.samples[0];
    if (s0?.pos && s0.right) {
      const hw = Math.max(4, (td.halfWidth || 6) * 0.9);
      this._startLine = [(s0.pos.x - s0.right.x * hw) * sc + ox, (s0.pos.z - s0.right.z * hw) * sc + oz, (s0.pos.x + s0.right.x * hw) * sc + ox, (s0.pos.z + s0.right.z * hw) * sc + oz];
    }
  }

  showCameraToast(label) {
    if (!label) return;
    this.el.toast.textContent = label;
    this.el.toast.classList.add('visible');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => { this.el.toast.classList.remove('visible'); this._toastTimer = null; }, 1650);
  }

  update(state) {
    if (!state?.racer?.car) return;
    const { racer, racers = [], raceManager: rm, units = 'kmh', cameraLabel, isReplay = false, upcomingCorner = null } = state;
    const tel = racer.car.telemetry, c = this._c, el = this.el;
    if (cameraLabel && cameraLabel !== this._lastCameraLabel) { if (this._lastCameraLabel) this.showCameraToast(cameraLabel); this._lastCameraLabel = cameraLabel; }

    const setT = (k, node, v) => { if (c[k] !== v) { c[k] = v; node.textContent = v; } };
    const setH = (k, node, v) => { if (c[k] !== v) { c[k] = v; node.innerHTML = v; } };
    const setC = (k, node, cls, on) => { if (c[k] !== on) { c[k] = on; node.classList.toggle(cls, on); } };

    setC('replay', el.replay, 'visible', !!isReplay);
    const activeN = rm?.mode === 'elimination' ? racers.filter((r) => !r.eliminated).length : racers.length;
    setH('pos', el.pos, `P${racer.place || 1}<span class="hud-val-denom">/${activeN || 1}</span>`);
    const totalLaps = rm ? rm.totalLaps : 3, isFree = rm?.mode === 'free' || rm?.mode === 'elimination' || totalLaps >= 900;
    setH('lap', el.lap, `${Math.min(racer.lap || 1, isFree ? 999 : totalLaps)}<span class="hud-val-denom">/${isFree ? '∞' : totalLaps}</span>`);
    setT('score', el.score, String(Math.round(rm?.score || 0)));

    setT('mode', el.mode, isReplay ? '回放' : MODE_LABELS[rm?.mode] || '大奖赛');
    setT('lapTime', el.lapTime, racer.currentLapTime > 0 ? formatTime(racer.currentLapTime) : '00:00.000');
    const bestVal = Number.isFinite(racer.bestLap) && racer.bestLap > 0 ? racer.bestLap : rm?.savedBestLap || null;
    setT('bestLap', el.bestLap, bestVal ? formatTime(bestVal) : '--:--.---');

    const delta = racer.deltaBest || 0;
    const dStr = Math.abs(delta) > 0.005 ? `${delta > 0 ? '+' : '-'}${Math.abs(delta).toFixed(3)}` : '';
    const dCls = dStr ? (delta <= 0 ? 'hud-delta is-faster' : 'hud-delta is-slower') : 'hud-delta';
    if (c.delta !== dStr || c.deltaCls !== dCls) { c.delta = dStr; c.deltaCls = dCls; el.delta.textContent = dStr; el.delta.className = dCls; }

    const refSec = bestVal ? bestVal / 3 : null;
    for (let i = 0; i < 3; i++) {
      const st = racer.sectorTimes?.[i];
      this.elSectors[i].className = 'hud-sector-bar' + (i === (racer.sector || 0) && (!rm || rm.phase === 'racing') ? ' is-active' : st != null && Number.isFinite(st) ? (refSec === null || st <= refSec ? ' is-fast' : ' is-slow') : '');
    }

    const wheels = tel.wheels || [];
    for (let i = 0; i < 4; i++) {
      const w = wheels[i], col = slipToColor((w ? Math.max(Math.abs(w.slip || 0), Math.abs(w.kappa || 0) * 1.4, Math.abs(w.alpha || 0) * 1.8) : 0) * 0.9);
      this.elTires[i].style.backgroundColor = this.elMicroTires[i].style.backgroundColor = col;
    }
    const tPct = `${Math.round(clamp(tel.throttle || 0, 0, 1) * 100)}%`, bPct = `${Math.round(clamp(tel.brake || 0, 0, 1) * 100)}%`;
    el.barT.style.height = el.tBarT.style.height = tPct;
    el.barB.style.height = el.tBarB.style.height = bPct;
    for (const [k, a, m] of this.elFlags) { const on = !!tel[`${k}Active`]; if (c[k] !== on) { c[k] = on; a.classList.toggle('active', on); m.classList.toggle('active', on); } }

    const isMph = units === 'mph', rpm = clamp(tel.rpm || 0, 0, MAX_RPM);
    setT('speed', el.speed, String(Math.round(Math.abs(tel.speedAbs || 0) * (isMph ? 2.23694 : 3.6))));
    setT('unit', el.unit, isMph ? 'mph' : 'km/h');
    setT('gear', el.gear, tel.gear === -1 ? 'R' : tel.gear === 0 ? 'N' : String(tel.gear));
    setC('redline', el.gear, 'is-redline', rpm >= REDLINE_RPM || !!tel.revLimiter);
    setT('rpm', el.rpm, `${Math.round(rpm / 50) * 50} RPM`);

    const ers = clamp(tel.ers ?? 1, 0, 1), ersPct = Math.round(ers * 100), boosting = !!tel.boosting, ready = ers >= 0.12;
    el.ersFill.style.width = `${ersPct}%`;
    setT('ersPct', el.ersPct, `${ersPct}%`);
    setC('ersR', el.ersRow, 'is-ready', ready);
    setC('ersB', el.ersRow, 'is-boosting', boosting);
    if (el.tBoostRing) el.tBoostRing.style.strokeDashoffset = (131.95 * (1 - ers)).toFixed(2);
    el.tBoost.classList.toggle('is-ready', ready);
    el.tBoost.classList.toggle('is-boosting', boosting);

    this._updateShiftLeds(rpm, !!tel.revLimiter);
    this._drawTachometer(rpm);
    this._drawGForce(tel.gLat || 0, tel.gLong || 0);
    this._drawMinimap(racers, racer);

    if (rm) {
      const lightsVis = rm.phase === 'countdown';
      setC('lVis', el.lights, 'visible', lightsVis);
      if (lightsVis && c.lit !== rm.litLights) { c.lit = rm.litLights; this.elPods.forEach((p, i) => p.classList.toggle('on', i < rm.litLights)); }
      setC('goVis', el.go, 'visible', rm.goFlashTimer > 0);
      setC('fStart', el.bFalse, 'visible', !!rm.falseStart && (lightsVis || rm.goFlashTimer > 0));
      setC('bBest', el.bBest, 'visible', rm.bestLapBannerTimer > 0);
      setC('wWay', el.bWrong, 'visible', !!rm.showWrongWay);

      const showElim = rm.mode === 'elimination' && rm.phase === 'racing' && Number.isFinite(rm.elimTimer);
      setC('elVis', el.elim, 'visible', showElim);
      if (showElim) { setT('elTxt', el.elim, `淘汰倒计时 ${Math.max(0, rm.elimTimer).toFixed(1)}s`); setC('elUrg', el.elim, 'is-urgent', rm.elimTimer <= 5); }

      const co = rm.callout?.timer > 0 ? rm.callout : null;
      setC('coVis', el.callout, 'visible', !!co);
      if (co) {
        const key = `${co.text}|${co.accent || ''}`;
        if (c.coKey !== key) { c.coKey = key; el.callout.textContent = co.text; el.callout.className = `hud-callout-pill visible accent-${co.accent || 'amber'}`; }
      }
    }

    const showCorner = !!upcomingCorner && (!rm || rm.phase === 'racing') && !isReplay;
    setC('cVis', el.corner, 'visible', showCorner);
    if (showCorner) {
      const txt = `${upcomingCorner.dir < 0 ? '◀' : '▶'} ${upcomingCorner.label} · ${upcomingCorner.gear}挡 · ${Math.round(upcomingCorner.dist)}m`;
      const sev = upcomingCorner.severity || 2;
      if (c.cTxt !== txt || c.cSev !== sev) { c.cTxt = txt; c.cSev = sev; el.corner.textContent = txt; el.corner.className = `hud-corner-alert visible sev-${sev}`; }
    }
  }

  _updateShiftLeds(rpm, revLimiter) {
    const lit = Math.round(clamp((rpm - 4200) / 4650, 0, 1) * LED_N);
    const flash = (revLimiter || rpm >= 8600) && Math.floor(performance.now() / 65) % 2 === 0;
    for (let i = 0; i < LED_N; i++) this.elLeds[i].className = flash ? 'hud-shift-led lit-flash' : i < lit ? `hud-shift-led ${i < 4 ? 'lit-green' : i < 8 ? 'lit-amber' : 'lit-red'}` : 'hud-shift-led';
  }

  _drawTachometer(rpm) {
    const ctx = this.tachCtx, w = this.tachW, h = this.tachH, cx = w * 0.5, cy = h * 0.82, r = Math.min(w * 0.44, h * 0.72);
    const a0 = Math.PI * 0.94, a1 = Math.PI * 2.06, sweep = a1 - a0, redA = a0 + (REDLINE_RPM / MAX_RPM) * sweep, rpmA = a0 + clamp(rpm / MAX_RPM, 0, 1) * sweep;
    ctx.clearRect(0, 0, w, h);
    const arc = (s, e, col) => { ctx.beginPath(); ctx.arc(cx, cy, r, s, e); ctx.strokeStyle = col; ctx.lineWidth = 8; ctx.stroke(); };
    arc(a0, a1, 'rgba(255,255,255,0.1)');
    arc(redA, a1, 'rgba(242,76,39,0.34)');
    if (rpm > 100) {
      if (Math.min(rpmA, redA) > a0) arc(a0, Math.min(rpmA, redA), rpm >= 6800 ? '#f59e0b' : '#f4f1ea');
      if (rpmA > redA) arc(redA, rpmA, '#f24c27');
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = '600 10px "Chakra Petch",sans-serif';
    for (let i = 0; i <= 18; i++) {
      const val = i * 500, maj = i % 2 === 0, a = a0 + (val / MAX_RPM) * sweep, co = Math.cos(a), si = Math.sin(a);
      ctx.beginPath(); ctx.moveTo(cx + co * (r - 6), cy + si * (r - 6)); ctx.lineTo(cx + co * (maj ? r - 14 : r - 10), cy + si * (maj ? r - 14 : r - 10));
      ctx.strokeStyle = val >= REDLINE_RPM ? '#f24c27' : maj ? 'rgba(244,241,234,0.78)' : 'rgba(244,241,234,0.28)';
      ctx.lineWidth = maj ? 1.8 : 1; ctx.stroke();
      if (maj) { ctx.fillStyle = val >= REDLINE_RPM ? '#f24c27' : 'rgba(244,241,234,0.78)'; ctx.fillText(String(i / 2), cx + co * (r - 25), cy + si * (r - 25)); }
    }
    ctx.beginPath(); ctx.moveTo(cx + Math.cos(rpmA) * (r - 12), cy + Math.sin(rpmA) * (r - 12)); ctx.lineTo(cx + Math.cos(rpmA) * (r + 5), cy + Math.sin(rpmA) * (r + 5));
    ctx.strokeStyle = rpm >= REDLINE_RPM ? '#f24c27' : '#f4f1ea'; ctx.lineWidth = 2.2; ctx.stroke();
  }

  _drawGForce(gLat, gLong) {
    const ctx = this.gforceCtx, s = this.gforceSize, half = s * 0.5, maxR = half - 5;
    this._gSmoothLat += (gLat - this._gSmoothLat) * 0.28;
    this._gSmoothLong += (gLong - this._gSmoothLong) * 0.28;
    ctx.clearRect(0, 0, s, s);
    ctx.beginPath(); ctx.arc(half, half, maxR, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,0.03)'; ctx.fill(); ctx.strokeStyle = 'rgba(255,255,255,0.14)'; ctx.lineWidth = 1; ctx.stroke();
    let gx = (this._gSmoothLat / 2.2) * maxR, gy = (this._gSmoothLong / 2.2) * maxR, mag = Math.hypot(gx, gy);
    if (mag > maxR - 3) { gx *= (maxR - 3) / mag; gy *= (maxR - 3) / mag; }
    const px = half + gx, py = half + gy;
    this._gTrail.push([px, py]); if (this._gTrail.length > 6) this._gTrail.shift();
    for (let i = 0; i < this._gTrail.length - 1; i++) {
      ctx.beginPath(); ctx.arc(this._gTrail[i][0], this._gTrail[i][1], 2.2, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(242,76,39,${(((i + 1) / this._gTrail.length) * 0.28).toFixed(2)})`; ctx.fill();
    }
    ctx.beginPath(); ctx.arc(px, py, 3.6, 0, Math.PI * 2); ctx.fillStyle = '#f24c27'; ctx.fill(); ctx.strokeStyle = '#f4f1ea'; ctx.lineWidth = 1; ctx.stroke();
  }

  _drawMinimap(racers, player) {
    const ctx = this.minimapCtx, pts = this._trackMapPoints;
    ctx.clearRect(0, 0, this.minimapW, this.minimapH);
    if (pts.length < 3) return;
    ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath(); ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = 7.5; ctx.stroke();
    ctx.strokeStyle = 'rgba(244,241,234,0.34)'; ctx.lineWidth = 4; ctx.stroke();
    if (this._startLine) { ctx.beginPath(); ctx.moveTo(this._startLine[0], this._startLine[1]); ctx.lineTo(this._startLine[2], this._startLine[3]); ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 2.4; ctx.stroke(); }
    for (const r of racers) {
      if (!r?.car || r === player || r.eliminated) continue;
      ctx.beginPath(); ctx.arc(r.car.pos.x * this._mapScale + this._mapOX, r.car.pos.z * this._mapScale + this._mapOZ, 3, 0, Math.PI * 2);
      ctx.fillStyle = r.color || 'rgba(244,241,234,0.78)'; ctx.fill();
    }
    if (player?.car) {
      ctx.beginPath(); ctx.arc(player.car.pos.x * this._mapScale + this._mapOX, player.car.pos.z * this._mapScale + this._mapOZ, 4.6, 0, Math.PI * 2);
      ctx.fillStyle = '#f24c27'; ctx.fill(); ctx.strokeStyle = '#f4f1ea'; ctx.lineWidth = 1.6; ctx.stroke();
    }
  }

  dispose() { clearTimeout(this._toastTimer); if (this._returnRaf) { cancelAnimationFrame(this._returnRaf); this._returnRaf = 0; } for (const fn of this._touchCleanup) fn(); this._touchCleanup = []; this._onTouch = null; this.root?.remove(); }
}
