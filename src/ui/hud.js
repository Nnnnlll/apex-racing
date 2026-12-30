import { formatTime } from '../game/raceManager.js';
import { DEFAULT_TOUCH_LAYOUT, TOUCH_BUTTON_KEYS, clampTouchLayout } from '../core/settings.js';

const MODE_LABELS = { gp: '大奖赛', elimination: '淘汰赛', time_trial: '计时赛', free: '自由驾驶' };
const MAX_RPM = 9000, REDLINE_RPM = 7500, LED_N = 12;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

const BTN_LABELS = {
  steerLeft: '左转',
  steerRight: '右转',
  throttle: '油门',
  brake: '刹车',
  handbrake: '手刹',
  boost: '氮气',
  shiftUp: '升挡',
  shiftDown: '降挡',
};

function slipToColor(slip) {
  const s = clamp(slip || 0, 0, 1), t = s < 0.5 ? s * 2 : (s - 0.5) * 2;
  const h = s < 0.5 ? 145 - 107 * t : 38 - 30 * t;
  const sat = s < 0.5 ? 72 + 20 * t : 92 - 6 * t;
  return `hsl(${h.toFixed(0)},${sat.toFixed(0)}%,${(s < 0.5 ? 52 + 4 * t : 56 + 2 * t).toFixed(0)}%)`;
}

const SLIP_COLORS = Array.from({ length: 101 }, (_, i) => slipToColor(i / 100));
const SECTOR_CLASSES = ['hud-sector-bar', 'hud-sector-bar is-active', 'hud-sector-bar is-fast', 'hud-sector-bar is-slow'];
const LED_LIT_CLASSES = Array.from({ length: LED_N }, (_, i) => (i < 4 ? 'hud-shift-led lit-green' : i < 8 ? 'hud-shift-led lit-amber' : 'hud-shift-led lit-red'));
const G_TRAIL_MAX = 6;
const G_TRAIL_PAL = Array.from({ length: G_TRAIL_MAX + 1 }, (_, len) =>
  Array.from({ length: Math.max(0, len - 1) }, (_, i) => `rgba(242,76,39,${(((i + 1) / len) * 0.28).toFixed(2)})`)
);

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
    this._disposed = false;
    this._trackMapPoints = [];
    this._startLine = null;
    this._mapScale = 1;
    this._mapOX = this._mapOZ = this._gSmoothLat = this._gSmoothLong = 0;
    this._onTouch = this._toastTimer = null;
    this._actions = {};
    this._touchCleanup = [];
    this._resetTouchInputs = null;
    this._touchLayout = clampTouchLayout(DEFAULT_TOUCH_LAYOUT);
    this._editingLayout = false;
    this._editorSnapshot = null;
    this._editorDraft = null;
    this._editorCallbacks = null;
    this._selectedBtnKey = 'steerLeft';
    this._lastCameraLabel = '';
    this._showFps = false;
    this._fpsUpdateAt = 0;
    this._lastFpsText = '';
    this._gTrailX = new Float32Array(G_TRAIL_MAX);
    this._gTrailY = new Float32Array(G_TRAIL_MAX);
    this._gTrailHead = 0;
    this._gTrailLen = 0;
    this._tachBgCanvas = null;
    this._mapBgCanvas = null;
    this._gfBgCanvas = null;
    this._lastTachRpm = -1;
    this._lastTachBand = -1;
    this._lastLedMask = -1;
    this._mapAccum = Infinity;
    this._gfAccum = Infinity;
    this._cSecState = [-1, -1, -1];
    this._cTireBucket = [-1, -1, -1, -1];
    this._cLedCls = new Array(LED_N).fill('');
    this._c = {};

    this.root = document.createElement('div');
    this.root.id = 'hud-root';
    this.root.className = `hud-root${this.isTouchDevice ? ' has-touch' : ''}`;
    this._buildDOM();
    this.container.appendChild(this.root);
    this._initCanvases();
    this.setTouchLayout(this._touchLayout);
    if (trackData) this.setTrack(trackData);
  }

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
      <div class="hud-fps-badge is-hidden" id="hud-fps-badge" aria-label="帧率">-- FPS</div>
      <div class="hud-tr-wrap">
        <div class="hud-box hud-top-right">
          <div class="hud-time-head"><span class="hud-mode-label" id="hud-mode-label">大奖赛</span><span class="hud-delta" id="hud-delta"></span></div>
          <div class="hud-lap-time" id="hud-lap-time">00:00.000</div>
          <div class="hud-best-row"><span>最快圈</span><span class="hud-best-val" id="hud-best-lap">--:--.---</span></div>
          <div class="hud-sectors" id="hud-sectors"><span class="hud-sector-bar"></span><span class="hud-sector-bar"></span><span class="hud-sector-bar"></span></div>
        </div>
        <div class="hud-quick-bar" id="hud-quick-bar" aria-label="快捷操作">
          <button type="button" class="touch-btn hud-quick-btn" id="hud-btn-cam" data-action="camera" aria-label="切换视角"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 8.5A2.5 2.5 0 0 1 6.5 6h2l1.4-1.8h4.2L15.5 6h2A2.5 2.5 0 0 1 20 8.5v8A2.5 2.5 0 0 1 17.5 19h-11A2.5 2.5 0 0 1 4 16.5z"/><circle cx="12" cy="12.5" r="3.2"/></svg></button>
          <button type="button" class="touch-btn hud-quick-btn" id="hud-btn-reset" data-action="reset" aria-label="复位车辆"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12a8 8 0 1 0 2.3-5.6L4 8.5"/><path d="M4 4v4.5h4.5"/></svg></button>
          <button type="button" class="touch-btn hud-quick-btn" id="hud-btn-fs" data-action="fullscreen" aria-label="切换全屏"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M8 4H4v4M16 4h4v4M20 16v4h-4M4 16v4h4"/></svg></button>
          <button type="button" class="touch-btn hud-quick-btn" id="hud-btn-pause" data-action="pause" aria-label="暂停"><svg viewBox="0 0 24 24" width="15" height="15" fill="currentColor"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg></button>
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
      <div class="hud-replay-bar" id="hud-replay-bar" aria-label="回放控制">
        <button type="button" class="hud-replay-btn" id="hud-replay-toggle" data-replay-action="toggle" aria-label="暂停或继续回放">暂停</button>
        <button type="button" class="hud-replay-btn" id="hud-replay-restart" data-replay-action="restart" aria-label="重新播放回放">重播</button>
        <div class="hud-replay-progress"><div class="hud-replay-track"><div class="hud-replay-fill" id="hud-replay-fill"></div></div><span class="hud-replay-time" id="hud-replay-time">00:00 / 00:00</span></div>
        <button type="button" class="hud-replay-btn is-exit" id="hud-replay-exit" data-replay-action="exit" aria-label="退出回放">退出回放</button>
      </div>
      <div class="touch-controls" id="touch-controls">
        <div class="touch-tilt-badge" id="touch-tilt-badge">陀螺仪转向</div>
        <button type="button" class="touch-btn touch-free-btn touch-steer-btn touch-steer-left" id="touch-steer-left" data-btn-key="steerLeft" data-steer="left" aria-label="左转">
          <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15.5 5.5L9 12l6.5 6.5"/></svg>
        </button>
        <button type="button" class="touch-btn touch-free-btn touch-steer-btn touch-steer-right" id="touch-steer-right" data-btn-key="steerRight" data-steer="right" aria-label="右转">
          <svg viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M8.5 5.5L15 12l-6.5 6.5"/></svg>
        </button>
        <button type="button" class="touch-btn touch-free-btn touch-shift-btn touch-shift-up" id="touch-shift-up" data-btn-key="shiftUp" data-touch-edge="shiftUp" aria-label="升挡">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 15l6-6 6 6"/></svg>
        </button>
        <button type="button" class="touch-btn touch-free-btn touch-shift-btn touch-shift-down" id="touch-shift-down" data-btn-key="shiftDown" data-touch-edge="shiftDown" aria-label="降挡">
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>
        </button>
        <button type="button" class="touch-btn touch-free-btn touch-handbrake-btn" id="touch-handbrake" data-btn-key="handbrake" data-touch="handbrake" aria-label="手刹">
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="5.5"/><path d="M4.2 7.5a9.2 9.2 0 0 0 0 9M19.8 7.5a9.2 9.2 0 0 1 0 9"/><path d="M10.4 9.5h2a1.6 1.6 0 0 1 0 3.2h-2zm0 0V15" stroke-width="1.7"/></svg>
        </button>
        <button type="button" class="touch-btn touch-free-btn touch-pedal-btn touch-brake-btn" id="touch-brake" data-btn-key="brake" data-touch="brake" aria-label="刹车">
          <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="6" y="4.5" width="12" height="15" rx="2.5"/><path d="M8.5 9h7M8.5 12.5h7M8.5 16h7"/></svg>
        </button>
        <button type="button" class="touch-btn touch-free-btn touch-boost-btn" id="touch-boost" data-btn-key="boost" data-touch="boost" aria-label="氮气加速">
          <svg class="touch-boost-svg" viewBox="0 0 48 48" aria-hidden="true"><circle class="touch-boost-ring-bg" cx="24" cy="24" r="21"/><circle class="touch-boost-ring" id="touch-boost-ring" cx="24" cy="24" r="21" stroke-dasharray="131.95" stroke-dashoffset="0"/></svg>
          <svg class="touch-boost-icon" viewBox="0 0 24 24" width="21" height="21" fill="currentColor"><path d="M13.2 2.5L5.5 13h5.6l-1.3 8.5L18.5 10.6h-5.7z"/></svg>
        </button>
        <button type="button" class="touch-btn touch-free-btn touch-pedal-btn touch-throttle-btn" id="touch-throttle" data-btn-key="throttle" data-touch="throttle" aria-label="油门">
          <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2.0" stroke-linecap="round" stroke-linejoin="round"><path d="M7 15.5L12 10.5l5 5"/><path d="M7 10.5L12 5.5l5 5"/><path d="M8.5 19h7"/></svg>
        </button>
      </div>
      <div class="touch-editor-toolbar" id="touch-editor-toolbar" aria-label="自定义按键布局工具栏">
        <div class="editor-head">
          <span class="editor-badge" id="editor-selected-label">正在调整：左转</span>
          <span class="editor-tip">拖动任意按键调整位置</span>
        </div>
        <div class="editor-sliders">
          <label class="editor-slider-item">
            <span>按键大小 <strong id="editor-val-scale">100%</strong></span>
            <input id="editor-btn-scale" class="slider" type="range" min="70" max="150" step="5" value="100" />
          </label>
          <label class="editor-slider-item">
            <span>整体透明度 <strong id="editor-val-opacity">55%</strong></span>
            <input id="editor-opacity" class="slider" type="range" min="25" max="100" step="5" value="55" />
          </label>
        </div>
        <div class="editor-actions">
          <button type="button" id="editor-btn-reset" class="btn btn-sm btn-ghost">重置默认</button>
          <button type="button" id="editor-btn-cancel" class="btn btn-sm">取消</button>
          <button type="button" id="editor-btn-save" class="btn btn-sm btn-primary">保存布局</button>
        </div>
      </div>`;

    const q = (s) => this.root.querySelector(s);
    this.el = {
      pos: q('#hud-pos'), lap: q('#hud-lap'), score: q('#hud-score-val'), replay: q('#hud-replay-tag'),
      fpsBadge: q('#hud-fps-badge'),
      mode: q('#hud-mode-label'), lapTime: q('#hud-lap-time'), bestLap: q('#hud-best-lap'), delta: q('#hud-delta'),
      barB: q('#hud-bar-brake'), barT: q('#hud-bar-throttle'), speed: q('#hud-speed-val'), unit: q('#hud-speed-unit'),
      gear: q('#hud-gear-badge'), rpm: q('#hud-rpm-text'), ersRow: q('#hud-ers-row'), ersFill: q('#hud-ers-fill'),
      ersPct: q('#hud-ers-pct'), lights: q('#hud-lights-gantry'), go: q('#hud-go-flash'), elim: q('#hud-elim-pill'),
      corner: q('#hud-corner-alert'), callout: q('#hud-callout-pill'), bFalse: q('#hud-banner-false'),
      bBest: q('#hud-banner-best'), bWrong: q('#hud-banner-wrong'), toast: q('#hud-cam-toast'),
      replayBar: q('#hud-replay-bar'), replayToggle: q('#hud-replay-toggle'),
      replayFill: q('#hud-replay-fill'), replayTime: q('#hud-replay-time'),
      tBoost: q('#touch-boost'), tBoostRing: q('#touch-boost-ring'),
      touchWrap: q('#touch-controls'),
      edLabel: q('#editor-selected-label'),
      edScale: q('#editor-btn-scale'),
      edScaleVal: q('#editor-val-scale'),
      edOpacity: q('#editor-opacity'),
      edOpacityVal: q('#editor-val-opacity'),
      edReset: q('#editor-btn-reset'),
      edCancel: q('#editor-btn-cancel'),
      edSave: q('#editor-btn-save'),
    };
    this.touchBtns = {};
    for (const key of TOUCH_BUTTON_KEYS) {
      const node = this.root.querySelector(`[data-btn-key="${key}"]`);
      if (node) this.touchBtns[key] = node;
    }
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
    this._bindLayoutEditor();
  }

  _bindTouchControls() {
    const wrap = this.el.touchWrap;
    const prevent = (e) => { if (!this._editingLayout) e.preventDefault(); };
    const listen = (el, ev, fn, opt) => { el.addEventListener(ev, fn, opt); this._touchCleanup.push(() => el.removeEventListener(ev, fn)); };

    if (wrap) {
      for (const ev of ['contextmenu', 'selectstart', 'gesturestart', 'gesturechange']) listen(wrap, ev, (e) => e.preventDefault(), { passive: false });

      const btnL = this.touchBtns.steerLeft;
      const btnR = this.touchBtns.steerRight;
      const rightTouchOwners = new Map();
      const steerTouches = new Map(); // touchId -> +1 (left) | -1 (right) | 0 (outside)
      const steerOrder = [];
      let lastTouchTs = 0;
      let mouseSteerActive = false;
      let mouseSteerDir = 0;

      const hitTestSteer = (clientX, clientY) => {
        if (!btnL || !btnR) return 0;
        const rL = btnL.getBoundingClientRect();
        const rR = btnR.getBoundingClientRect();
        const pad = 20;
        const inL = clientX >= rL.left - pad && clientX <= rL.right + pad && clientY >= rL.top - pad && clientY <= rL.bottom + pad;
        const inR = clientX >= rR.left - pad && clientX <= rR.right + pad && clientY >= rR.top - pad && clientY <= rR.bottom + pad;
        const cLx = (rL.left + rL.right) * 0.5, cLy = (rL.top + rL.bottom) * 0.5;
        const cRx = (rR.left + rR.right) * 0.5, cRy = (rR.top + rR.bottom) * 0.5;
        const dL = Math.hypot(clientX - cLx, clientY - cLy);
        const dR = Math.hypot(clientX - cRx, clientY - cRy);
        if (inL && inR) return dL <= dR ? 1 : -1;
        if (inL) return 1;
        if (inR) return -1;
        // Seamless corridor between Left & Right buttons so thumb slide never drops mid-gap
        const gapX = Math.max(0, Math.max(rL.left, rR.left) - Math.min(rL.right, rR.right));
        const gapY = Math.max(0, Math.max(rL.top, rR.top) - Math.min(rL.bottom, rR.bottom));
        if (gapX < 200 && gapY < 120) {
          const minX = Math.min(rL.left, rR.left) - pad;
          const maxX = Math.max(rL.right, rR.right) + pad;
          const minY = Math.min(rL.top, rR.top) - pad;
          const maxY = Math.max(rL.bottom, rR.bottom) + pad;
          if (clientX >= minX && clientX <= maxX && clientY >= minY && clientY <= maxY) {
            return dL <= dR ? 1 : -1;
          }
        }
        return 0;
      };

      const syncSteer = () => {
        let dir = 0;
        for (let i = steerOrder.length - 1; i >= 0; i--) {
          const d = steerTouches.get(steerOrder[i]);
          if (d) { dir = d; break; }
        }
        if (dir === 0 && mouseSteerActive) dir = mouseSteerDir;
        btnL?.classList.toggle('is-pressed', dir > 0);
        btnR?.classList.toggle('is-pressed', dir < 0);
        this._onTouch?.('steer', dir);
      };

      const onSteerStart = (initialDir) => (e) => {
        if (this._editingLayout) return;
        e.preventDefault(); e.stopPropagation(); lastTouchTs = Date.now();
        let changed = false;
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (rightTouchOwners.has(t.identifier) || steerTouches.has(t.identifier)) continue;
          steerTouches.set(t.identifier, initialDir);
          steerOrder.push(t.identifier);
          changed = true;
        }
        if (changed) syncSteer();
      };

      const onSteerMove = (e) => {
        if (this._editingLayout || steerTouches.size === 0) return;
        let changed = false;
        for (let i = 0; i < e.changedTouches.length; i++) {
          const t = e.changedTouches[i];
          if (!steerTouches.has(t.identifier)) continue;
          e.preventDefault();
          const nextDir = hitTestSteer(t.clientX, t.clientY);
          if (steerTouches.get(t.identifier) !== nextDir) {
            steerTouches.set(t.identifier, nextDir);
            changed = true;
          }
        }
        if (changed) syncSteer();
      };

      const onSteerEnd = (e) => {
        if (steerTouches.size === 0) return;
        let changed = false;
        for (let i = 0; i < e.changedTouches.length; i++) {
          const id = e.changedTouches[i].identifier;
          if (steerTouches.delete(id)) {
            const idx = steerOrder.indexOf(id);
            if (idx >= 0) steerOrder.splice(idx, 1);
            changed = true;
          }
        }
        if (changed) {
          if (e.currentTarget === btnL || e.currentTarget === btnR) e.preventDefault();
          syncSteer();
        }
      };

      for (const [btn, dir] of [[btnL, 1], [btnR, -1]]) {
        if (!btn) continue;
        listen(btn, 'touchstart', onSteerStart(dir), { passive: false });
        listen(btn, 'touchmove', onSteerMove, { passive: false });
        listen(btn, 'touchend', onSteerEnd, { passive: false });
        listen(btn, 'touchcancel', onSteerEnd, { passive: false });
        listen(btn, 'mousedown', (e) => {
          if (this._editingLayout || Date.now() - lastTouchTs <= 500 || e.button !== 0) return;
          e.preventDefault(); e.stopPropagation();
          mouseSteerActive = true;
          mouseSteerDir = dir;
          syncSteer();
        });
      }
      listen(window, 'touchmove', onSteerMove, { passive: false });
      listen(window, 'touchend', onSteerEnd, { passive: false });
      listen(window, 'touchcancel', onSteerEnd, { passive: false });
      listen(window, 'mousemove', (e) => {
        if (!mouseSteerActive || this._editingLayout) return;
        e.preventDefault();
        const nextDir = hitTestSteer(e.clientX, e.clientY);
        if (nextDir !== mouseSteerDir) { mouseSteerDir = nextDir; syncSteer(); }
      });
      listen(window, 'mouseup', () => {
        if (mouseSteerActive) { mouseSteerActive = false; mouseSteerDir = 0; syncSteer(); }
      });

      const resetAll = () => {
        if (steerTouches.size > 0 || mouseSteerActive) {
          steerTouches.clear();
          steerOrder.length = 0;
          mouseSteerActive = false;
          mouseSteerDir = 0;
          syncSteer();
        }
        for (const releaseAll of [...rightTouchOwners.values()]) releaseAll();
        rightTouchOwners.clear();
      };
      this._resetTouchInputs = resetAll;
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
          if (this._editingLayout) return;
          e.preventDefault(); e.stopPropagation(); lastTouchTs = Date.now();
          let added = false;
          for (let i = 0; i < e.changedTouches.length; i++) {
            const t = e.changedTouches[i];
            if (steerTouches.has(t.identifier) || rightTouchOwners.has(t.identifier)) continue;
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

        listen(btn, 'mousedown', (e) => {
          if (this._editingLayout || Date.now() - lastTouchTs <= 500 || e.button !== 0) return;
          e.preventDefault(); e.stopPropagation(); mouseDown = true; sync();
        });
        listen(window, 'mouseup', () => { if (mouseDown) { mouseDown = false; sync(); } });
      });

      wrap.querySelectorAll('[data-touch-edge]').forEach((btn) => {
        const edgeName = btn.dataset.touchEdge, ids = new Set();
        const clearEdge = () => { ids.clear(); btn.classList.remove('is-pressed'); };
        const onStart = (e) => {
          if (this._editingLayout) return;
          e.preventDefault(); e.stopPropagation(); lastTouchTs = Date.now();
          let triggered = false;
          for (let i = 0; i < e.changedTouches.length; i++) {
            const t = e.changedTouches[i];
            if (steerTouches.has(t.identifier) || rightTouchOwners.has(t.identifier)) continue;
            if (!ids.size) triggered = true;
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
          if (this._editingLayout || Date.now() - lastTouchTs <= 500 || e.button !== 0) return;
          e.preventDefault(); e.stopPropagation(); btn.classList.add('is-pressed'); this._onTouch?.(edgeName, true);
        });
        listen(window, 'mouseup', () => btn.classList.remove('is-pressed'));
      });
    }

    const actMap = { camera: 'onCamera', reset: 'onReset', fullscreen: 'onFullscreen', pause: 'onPause' };
    this.root.querySelectorAll('#hud-quick-bar [data-action]').forEach((btn) => {
      listen(btn, 'click', (e) => {
        if (this._editingLayout) return;
        e.preventDefault(); e.stopPropagation();
        this._actions[actMap[btn.dataset.action]]?.();
      });
    });

    const replayActMap = { toggle: 'onReplayToggle', restart: 'onReplayRestart', exit: 'onReplayExit' };
    this.root.querySelectorAll('#hud-replay-bar [data-replay-action]').forEach((btn) => {
      listen(btn, 'click', (e) => {
        e.preventDefault(); e.stopPropagation();
        this._actions[replayActMap[btn.dataset.replayAction]]?.();
      });
    });
  }

  _bindLayoutEditor() {
    const listen = (el, ev, fn, opt) => { el.addEventListener(ev, fn, opt); this._touchCleanup.push(() => el.removeEventListener(ev, fn)); };
    let dragKey = null, dragPid = null, dragOffsetX = 0, dragOffsetY = 0;

    const clampBtnPos = (key, xNorm, yNorm, scale) => {
      const wrap = this.el.touchWrap;
      const btn = this.touchBtns[key];
      if (!wrap || !btn) return { x: clamp(xNorm, 0.04, 0.96), y: clamp(yNorm, 0.08, 0.94) };
      const rect = wrap.getBoundingClientRect();
      const w = Math.max(1, rect.width), h = Math.max(1, rect.height);
      const halfW = (btn.offsetWidth * scale) * 0.5 + 4;
      const halfH = (btn.offsetHeight * scale) * 0.5 + 4;
      const minX = clamp(halfW / w, 0.03, 0.45);
      const maxX = clamp(1 - halfW / w, 0.55, 0.97);
      const minY = clamp(halfH / h, 0.06, 0.45);
      const maxY = clamp(1 - halfH / h, 0.55, 0.96);
      return {
        x: Math.round(clamp(xNorm, minX, maxX) * 1000) / 1000,
        y: Math.round(clamp(yNorm, minY, maxY) * 1000) / 1000,
      };
    };

    for (const key of TOUCH_BUTTON_KEYS) {
      const btn = this.touchBtns[key];
      if (!btn) continue;
      listen(btn, 'pointerdown', (e) => {
        if (!this._editingLayout) return;
        e.preventDefault(); e.stopPropagation();
        this._selectEditorButton(key);
        const rect = this.el.touchWrap.getBoundingClientRect();
        const cfg = this._editorDraft.buttons[key];
        const cx = rect.left + cfg.x * rect.width;
        const cy = rect.top + cfg.y * rect.height;
        dragKey = key;
        dragPid = e.pointerId;
        dragOffsetX = e.clientX - cx;
        dragOffsetY = e.clientY - cy;
        btn.classList.add('is-dragging');
        try { btn.setPointerCapture(e.pointerId); } catch { /* ignore */ }
      });
    }

    listen(window, 'pointermove', (e) => {
      if (!this._editingLayout || !dragKey || e.pointerId !== dragPid) return;
      e.preventDefault();
      const rect = this.el.touchWrap.getBoundingClientRect();
      const w = Math.max(1, rect.width), h = Math.max(1, rect.height);
      const cfg = this._editorDraft.buttons[dragKey];
      const nx = (e.clientX - dragOffsetX - rect.left) / w;
      const ny = (e.clientY - dragOffsetY - rect.top) / h;
      const pos = clampBtnPos(dragKey, nx, ny, cfg.scale);
      cfg.x = pos.x;
      cfg.y = pos.y;
      this.setTouchLayout(this._editorDraft);
    }, { passive: false });

    const endDrag = (e) => {
      if (!dragKey || (e && typeof e.pointerId === 'number' && e.pointerId !== dragPid)) return;
      this.touchBtns[dragKey]?.classList.remove('is-dragging');
      dragKey = null;
      dragPid = null;
    };
    listen(window, 'pointerup', endDrag);
    listen(window, 'pointercancel', endDrag);

    listen(this.el.edScale, 'input', () => {
      if (!this._editingLayout || !this._editorDraft) return;
      const key = this._selectedBtnKey;
      const scale = Math.round(clamp(parseInt(this.el.edScale.value, 10) / 100, 0.7, 1.5) * 100) / 100;
      const cfg = this._editorDraft.buttons[key];
      cfg.scale = scale;
      const pos = clampBtnPos(key, cfg.x, cfg.y, scale);
      cfg.x = pos.x; cfg.y = pos.y;
      this.el.edScaleVal.textContent = `${Math.round(scale * 100)}%`;
      this.setTouchLayout(this._editorDraft);
    });

    listen(this.el.edOpacity, 'input', () => {
      if (!this._editingLayout || !this._editorDraft) return;
      const op = Math.round(clamp(parseInt(this.el.edOpacity.value, 10) / 100, 0.25, 1.0) * 100) / 100;
      this._editorDraft.opacity = op;
      this.el.edOpacityVal.textContent = `${Math.round(op * 100)}%`;
      this.setTouchLayout(this._editorDraft);
    });

    listen(this.el.edReset, 'click', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (!this._editingLayout) return;
      this._editorDraft = clampTouchLayout(DEFAULT_TOUCH_LAYOUT);
      this.setTouchLayout(this._editorDraft);
      this._syncEditorToolbar();
    });

    listen(this.el.edCancel, 'click', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (!this._editingLayout) return;
      const snap = this._editorSnapshot;
      const cb = this._editorCallbacks;
      this.exitLayoutEditor();
      if (snap) this.setTouchLayout(snap);
      cb?.onCancel?.();
    });

    listen(this.el.edSave, 'click', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (!this._editingLayout) return;
      const saved = clampTouchLayout(this._editorDraft);
      const cb = this._editorCallbacks;
      this.exitLayoutEditor();
      this.setTouchLayout(saved);
      cb?.onSave?.(saved);
    });
  }

  _selectEditorButton(key) {
    if (!TOUCH_BUTTON_KEYS.includes(key)) return;
    this._selectedBtnKey = key;
    for (const k of TOUCH_BUTTON_KEYS) {
      this.touchBtns[k]?.classList.toggle('is-selected', k === key);
    }
    this._syncEditorToolbar();
  }

  _syncEditorToolbar() {
    if (!this._editorDraft) return;
    const key = this._selectedBtnKey;
    const cfg = this._editorDraft.buttons[key] || { scale: 1 };
    const scPct = Math.round(cfg.scale * 100);
    const opPct = Math.round(this._editorDraft.opacity * 100);
    this.el.edLabel.textContent = `正在调整：${BTN_LABELS[key] || key}`;
    this.el.edScale.value = String(scPct);
    this.el.edScaleVal.textContent = `${scPct}%`;
    this.el.edOpacity.value = String(opPct);
    this.el.edOpacityVal.textContent = `${opPct}%`;
  }

  enterLayoutEditor(currentLayout, callbacks = {}) {
    this._resetTouchInputs?.();
    this._editorSnapshot = clampTouchLayout(currentLayout || this._touchLayout);
    this._editorDraft = clampTouchLayout(currentLayout || this._touchLayout);
    this._editorCallbacks = callbacks;
    this._editingLayout = true;
    this.root.classList.add('is-editing-layout');
    this.show(true);
    this.setTouchLayout(this._editorDraft);
    this._selectEditorButton('steerLeft');
  }

  exitLayoutEditor() {
    this._editingLayout = false;
    this._editorCallbacks = null;
    this.root.classList.remove('is-editing-layout');
    for (const k of TOUCH_BUTTON_KEYS) {
      this.touchBtns[k]?.classList.remove('is-selected', 'is-dragging');
    }
  }

  setTouchLayout(layout = {}) {
    const clean = clampTouchLayout(layout);
    this._touchLayout = clean;
    const wrap = this.el.touchWrap;
    if (!wrap) return;
    wrap.style.setProperty('--tc-opacity', clean.opacity.toFixed(2));
    for (const key of TOUCH_BUTTON_KEYS) {
      const btn = this.touchBtns[key];
      const cfg = clean.buttons[key];
      if (!btn || !cfg) continue;
      btn.style.setProperty('--btn-x', String(cfg.x));
      btn.style.setProperty('--btn-y', String(cfg.y));
      btn.style.setProperty('--btn-scale', cfg.scale.toFixed(2));
    }
  }

  setTouchHandlers(fn) { this._onTouch = typeof fn === 'function' ? fn : null; }
  setActionHandlers(a = {}) { this._actions = a || {}; }
  setTouchEnabled(on) { this.isTouchDevice = !!on; this.root.classList.toggle('has-touch', this.isTouchDevice); }
  setTouchSteerMode(mode) { this.root.classList.toggle('touch-tilt-mode', mode === 'tilt'); }
  setManualShift(on) { this.root.classList.toggle('manual-shift', !!on); }
  setShowFps(on) {
    this._showFps = !!on;
    this.el.fpsBadge?.classList.toggle('is-hidden', !this._showFps);
    if (this._showFps) this._fpsUpdateAt = 0;
  }
  updateFps(fps) {
    if (!this._showFps || !this.el.fpsBadge) return;
    const now = performance.now();
    if (now - this._fpsUpdateAt < 350) return;
    this._fpsUpdateAt = now;
    const val = Math.max(0, Math.round(Number.isFinite(fps) ? fps : 0));
    const txt = `${val} FPS`;
    if (txt !== this._lastFpsText) {
      this._lastFpsText = txt;
      this.el.fpsBadge.textContent = txt;
    }
    this.el.fpsBadge.classList.toggle('is-fps-warn', val >= 35 && val < 55);
    this.el.fpsBadge.classList.toggle('is-fps-low', val < 35);
  }
  show(visible) { this.root.classList.toggle('is-hidden', !visible); }

  setReplayMode(on) {
    const active = !!on;
    this.root.classList.toggle('is-replay', active);
    this.el.replay?.classList.toggle('visible', active);
    this._c.replay = active;
    if (active) {
      this._resetTouchInputs?.();
      for (const node of [this.el.lights, this.el.go, this.el.elim, this.el.corner, this.el.callout, this.el.bFalse, this.el.bBest, this.el.bWrong]) {
        node?.classList.remove('visible');
      }
      this._c.lVis = this._c.goVis = this._c.elVis = this._c.cVis = this._c.coVis = this._c.fStart = this._c.bBest = this._c.wWay = false;
      this._c.lit = 0;
      this.elPods?.forEach((p) => p.classList.remove('on'));
    }
  }

  _setT(k, node, v) { if (this._c[k] !== v) { this._c[k] = v; node.textContent = v; } }
  _setH(k, node, v) { if (this._c[k] !== v) { this._c[k] = v; node.innerHTML = v; } }
  _setC(k, node, cls, on) { if (this._c[k] !== on) { this._c[k] = on; node.classList.toggle(cls, on); } }

  updateReplay({ currentTime = 0, totalTime = 0, playing = true } = {}) {
    const fmt = (sec) => {
      const s = Math.max(0, Math.floor(Number.isFinite(sec) ? sec : 0));
      return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
    };
    const pct10 = totalTime > 0 ? Math.round(clamp((currentTime / totalTime) * 100, 0, 100) * 10) : 0;
    if (this._c.rPct10 !== pct10 && this.el.replayFill) {
      this._c.rPct10 = pct10;
      this.el.replayFill.style.width = `${(pct10 * 0.1).toFixed(1)}%`;
    }
    const timeTxt = `${fmt(currentTime)} / ${fmt(totalTime)}`;
    if (this._c.rTime !== timeTxt && this.el.replayTime) {
      this._c.rTime = timeTxt;
      this.el.replayTime.textContent = timeTxt;
    }
    const togTxt = playing ? '暂停' : '播放';
    if (this._c.rTog !== togTxt && this.el.replayToggle) {
      this._c.rTog = togTxt;
      this.el.replayToggle.textContent = togTxt;
    }
  }

  _initCanvases() {
    this.minimapW = 154; this.minimapH = 124;
    this.minimapCtx = setupCanvasDPR(this.minimapCanvas, this.minimapW, this.minimapH, false);
    this.gforceSize = 68;
    this.gforceCtx = setupCanvasDPR(this.gforceCanvas, this.gforceSize, this.gforceSize);
    this.tachW = 224; this.tachH = 132;
    this.tachCtx = setupCanvasDPR(this.tachCanvas, this.tachW, this.tachH, false);

    this._tachBgCanvas = document.createElement('canvas');
    this._mapBgCanvas = document.createElement('canvas');
    this._gfBgCanvas = document.createElement('canvas');
    this._bakeTachBg();
    this._bakeGForceBg();
    if (typeof document !== 'undefined' && document.fonts?.ready) {
      document.fonts.ready.then(() => {
        if (this._disposed) return;
        this._bakeTachBg();
        this._lastTachRpm = -1;
      }).catch(() => {});
    }
  }

  _bakeTachBg() {
    if (!this._tachBgCanvas) return;
    const w = this.tachW, h = this.tachH, cx = w * 0.5, cy = h * 0.82, r = Math.min(w * 0.44, h * 0.72);
    const a0 = Math.PI * 0.94, a1 = Math.PI * 2.06, sweep = a1 - a0, redA = a0 + (REDLINE_RPM / MAX_RPM) * sweep;
    const ctx = setupCanvasDPR(this._tachBgCanvas, w, h, false);
    ctx.clearRect(0, 0, w, h);
    ctx.lineWidth = 8;
    ctx.beginPath(); ctx.arc(cx, cy, r, a0, a1); ctx.strokeStyle = 'rgba(255,255,255,0.1)'; ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy, r, redA, a1); ctx.strokeStyle = 'rgba(242,76,39,0.34)'; ctx.stroke();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.font = '600 10px "Chakra Petch",sans-serif';
    for (let i = 0; i <= 18; i++) {
      const val = i * 500, maj = i % 2 === 0, a = a0 + (val / MAX_RPM) * sweep, co = Math.cos(a), si = Math.sin(a);
      ctx.beginPath(); ctx.moveTo(cx + co * (r - 6), cy + si * (r - 6)); ctx.lineTo(cx + co * (maj ? r - 14 : r - 10), cy + si * (maj ? r - 14 : r - 10));
      ctx.strokeStyle = val >= REDLINE_RPM ? '#f24c27' : maj ? 'rgba(244,241,234,0.78)' : 'rgba(244,241,234,0.28)';
      ctx.lineWidth = maj ? 1.8 : 1; ctx.stroke();
      if (maj) { ctx.fillStyle = val >= REDLINE_RPM ? '#f24c27' : 'rgba(244,241,234,0.78)'; ctx.fillText(String(i / 2), cx + co * (r - 25), cy + si * (r - 25)); }
    }
  }

  _bakeGForceBg() {
    if (!this._gfBgCanvas) return;
    const s = this.gforceSize, half = s * 0.5, maxR = half - 5;
    const ctx = setupCanvasDPR(this._gfBgCanvas, s, s, false);
    ctx.clearRect(0, 0, s, s);
    ctx.beginPath(); ctx.arc(half, half, maxR, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,0.03)'; ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.14)'; ctx.lineWidth = 1; ctx.stroke();
  }

  _bakeMinimapBg() {
    if (!this._mapBgCanvas) return;
    const ctx = setupCanvasDPR(this._mapBgCanvas, this.minimapW, this.minimapH, false);
    ctx.clearRect(0, 0, this.minimapW, this.minimapH);
    const pts = this._trackMapPoints;
    if (pts.length < 3) return;
    ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath(); ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = 7.5; ctx.stroke();
    ctx.strokeStyle = 'rgba(244,241,234,0.34)'; ctx.lineWidth = 4; ctx.stroke();
    if (this._startLine) {
      ctx.beginPath(); ctx.moveTo(this._startLine[0], this._startLine[1]); ctx.lineTo(this._startLine[2], this._startLine[3]);
      ctx.strokeStyle = '#f59e0b'; ctx.lineWidth = 2.4; ctx.stroke();
    }
  }

  setTrack(td) {
    this._trackMapPoints = [];
    this._startLine = null;
    if (!td?.samples?.length || !td.bounds) {
      this._bakeMinimapBg();
      this._mapAccum = Infinity;
      return;
    }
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
    this._bakeMinimapBg();
    this._mapAccum = Infinity;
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
    const dt = Number.isFinite(state.dt) ? clamp(state.dt, 0.001, 0.1) : 1 / 60;
    const tel = racer.car.telemetry, c = this._c, el = this.el;
    if (cameraLabel && cameraLabel !== this._lastCameraLabel) { if (this._lastCameraLabel) this.showCameraToast(cameraLabel); this._lastCameraLabel = cameraLabel; }

    this._setC('replay', el.replay, 'visible', !!isReplay);
    let activeN = racers.length;
    if (rm?.mode === 'elimination') {
      activeN = 0;
      for (let i = 0; i < racers.length; i++) if (!racers[i].eliminated) activeN++;
    }
    const placeVal = racer.place || 1, denomN = activeN || 1;
    const posKey = (placeVal << 8) | denomN;
    if (c.posKey !== posKey) {
      c.posKey = posKey;
      el.pos.innerHTML = `P${placeVal}<span class="hud-val-denom">/${denomN}</span>`;
    }
    const totalLaps = rm ? rm.totalLaps : 3, isFree = rm?.mode === 'free' || rm?.mode === 'elimination' || totalLaps >= 900;
    const dispLap = Math.min(racer.lap || 1, isFree ? 999 : totalLaps);
    const lapKey = (dispLap << 12) | (isFree ? 2048 : (totalLaps & 2047));
    if (c.lapKey !== lapKey) {
      c.lapKey = lapKey;
      el.lap.innerHTML = `${dispLap}<span class="hud-val-denom">/${isFree ? '∞' : totalLaps}</span>`;
    }
    const scoreInt = Math.round(rm?.score || 0);
    if (c.scoreInt !== scoreInt) { c.scoreInt = scoreInt; el.score.textContent = String(scoreInt); }

    this._setT('mode', el.mode, isReplay ? '回放' : MODE_LABELS[rm?.mode] || '大奖赛');
    const lapMs = racer.currentLapTime > 0 ? Math.floor(racer.currentLapTime * 1000) : 0;
    if (c.lapMs !== lapMs) {
      c.lapMs = lapMs;
      el.lapTime.textContent = lapMs > 0 ? formatTime(racer.currentLapTime) : '00:00.000';
    }
    const bestVal = Number.isFinite(racer.bestLap) && racer.bestLap > 0 ? racer.bestLap : rm?.savedBestLap || null;
    if (c.bestVal !== bestVal) {
      c.bestVal = bestVal;
      el.bestLap.textContent = bestVal ? formatTime(bestVal) : '--:--.---';
    }

    const delta = racer.deltaBest || 0;
    const deltaMs = Math.abs(delta) > 0.005 ? Math.round(delta * 1000) : 0;
    if (c.deltaMs !== deltaMs) {
      c.deltaMs = deltaMs;
      const dStr = deltaMs !== 0 ? `${delta > 0 ? '+' : '-'}${Math.abs(delta).toFixed(3)}` : '';
      const dCls = deltaMs !== 0 ? (delta <= 0 ? 'hud-delta is-faster' : 'hud-delta is-slower') : 'hud-delta';
      el.delta.textContent = dStr;
      if (c.deltaCls !== dCls) { c.deltaCls = dCls; el.delta.className = dCls; }
    }

    const refSec = bestVal ? bestVal / 3 : null;
    const curSector = racer.sector || 0;
    const isRacingPhase = !rm || rm.phase === 'racing';
    for (let i = 0; i < 3; i++) {
      const st = racer.sectorTimes?.[i];
      const secState = (i === curSector && isRacingPhase)
        ? 1
        : (st != null && Number.isFinite(st) ? (refSec === null || st <= refSec ? 2 : 3) : 0);
      if (this._cSecState[i] !== secState) {
        this._cSecState[i] = secState;
        this.elSectors[i].className = SECTOR_CLASSES[secState];
      }
    }

    const wheels = tel.wheels || [];
    for (let i = 0; i < 4; i++) {
      const w = wheels[i];
      const rawSlip = (w ? Math.max(Math.abs(w.slip || 0), Math.abs(w.kappa || 0) * 1.4, Math.abs(w.alpha || 0) * 1.8) : 0) * 0.9;
      const bucket = Math.round(clamp(rawSlip, 0, 1) * 100);
      if (this._cTireBucket[i] !== bucket) {
        this._cTireBucket[i] = bucket;
        const col = SLIP_COLORS[bucket];
        this.elTires[i].style.backgroundColor = this.elMicroTires[i].style.backgroundColor = col;
      }
    }
    const tInt = Math.round(clamp(tel.throttle || 0, 0, 1) * 100);
    const bInt = Math.round(clamp(tel.brake || 0, 0, 1) * 100);
    if (c.tInt !== tInt) { c.tInt = tInt; el.barT.style.height = `${tInt}%`; }
    if (c.bInt !== bInt) { c.bInt = bInt; el.barB.style.height = `${bInt}%`; }
    for (let i = 0; i < this.elFlags.length; i++) {
      const [k, a, m] = this.elFlags[i];
      const on = !!tel[`${k}Active`];
      if (c[k] !== on) { c[k] = on; a.classList.toggle('active', on); m.classList.toggle('active', on); }
    }

    const isMph = units === 'mph', rpm = clamp(tel.rpm || 0, 0, MAX_RPM);
    const spdInt = Math.round(Math.abs(tel.speedAbs || 0) * (isMph ? 2.23694 : 3.6));
    if (c.spdInt !== spdInt) { c.spdInt = spdInt; el.speed.textContent = String(spdInt); }
    this._setT('unit', el.unit, isMph ? 'mph' : 'km/h');
    const gearVal = tel.gear;
    if (c.gearVal !== gearVal) { c.gearVal = gearVal; el.gear.textContent = gearVal === -1 ? 'R' : gearVal === 0 ? 'N' : String(gearVal); }
    this._setC('redline', el.gear, 'is-redline', rpm >= REDLINE_RPM || !!tel.revLimiter);
    const rpm50 = Math.round(rpm / 50) * 50;
    if (c.rpm50 !== rpm50) { c.rpm50 = rpm50; el.rpm.textContent = `${rpm50} RPM`; }

    const ers = clamp(tel.ers ?? 1, 0, 1), ersPct = Math.round(ers * 100), boosting = !!tel.boosting, ready = ers >= 0.12;
    if (c.ersPctNum !== ersPct) {
      c.ersPctNum = ersPct;
      const pctStr = `${ersPct}%`;
      el.ersFill.style.width = pctStr;
      el.ersPct.textContent = pctStr;
    }
    this._setC('ersR', el.ersRow, 'is-ready', ready);
    this._setC('ersB', el.ersRow, 'is-boosting', boosting);
    const ringOff = Math.round(131.95 * (1 - ers) * 2) * 0.5;
    if (el.tBoostRing && c.ringOff !== ringOff) {
      c.ringOff = ringOff;
      el.tBoostRing.style.strokeDashoffset = ringOff.toFixed(1);
    }
    this._setC('tBoostR', el.tBoost, 'is-ready', ready);
    this._setC('tBoostB', el.tBoost, 'is-boosting', boosting);

    this._updateShiftLeds(rpm, !!tel.revLimiter);
    this._drawTachometer(rpm);
    this._drawGForce(tel.gLat || 0, tel.gLong || 0, dt);
    this._drawMinimap(racers, racer, dt);

    if (rm) {
      const lightsVis = rm.phase === 'countdown';
      this._setC('lVis', el.lights, 'visible', lightsVis);
      if (lightsVis) {
        if (c.lit !== rm.litLights) { c.lit = rm.litLights; this.elPods.forEach((p, i) => p.classList.toggle('on', i < rm.litLights)); }
      } else if (c.lit) {
        c.lit = 0; this.elPods.forEach((p) => p.classList.remove('on'));
      }
      this._setC('goVis', el.go, 'visible', rm.goFlashTimer > 0);
      this._setC('fStart', el.bFalse, 'visible', !!rm.falseStart && (lightsVis || rm.goFlashTimer > 0));
      this._setC('bBest', el.bBest, 'visible', rm.bestLapBannerTimer > 0);
      this._setC('wWay', el.bWrong, 'visible', !!rm.showWrongWay);

      const showElim = rm.mode === 'elimination' && rm.phase === 'racing' && Number.isFinite(rm.elimTimer);
      this._setC('elVis', el.elim, 'visible', showElim);
      if (showElim) {
        const elim10 = Math.round(Math.max(0, rm.elimTimer) * 10);
        if (c.elim10 !== elim10) { c.elim10 = elim10; el.elim.textContent = `淘汰倒计时 ${(elim10 * 0.1).toFixed(1)}s`; }
        this._setC('elUrg', el.elim, 'is-urgent', rm.elimTimer <= 5);
      }

      const co = rm.callout?.timer > 0 ? rm.callout : null;
      this._setC('coVis', el.callout, 'visible', !!co);
      if (co) {
        const key = `${co.text}|${co.accent || ''}`;
        if (c.coKey !== key) { c.coKey = key; el.callout.textContent = co.text; el.callout.className = `hud-callout-pill visible accent-${co.accent || 'amber'}`; }
      }
    }

    const showCorner = !!upcomingCorner && (!rm || rm.phase === 'racing') && !isReplay;
    this._setC('cVis', el.corner, 'visible', showCorner);
    if (showCorner) {
      const distInt = Math.round(upcomingCorner.dist);
      const sev = upcomingCorner.severity || 2;
      if (c.cDir !== upcomingCorner.dir || c.cLbl !== upcomingCorner.label || c.cGear !== upcomingCorner.gear || c.cDist !== distInt || c.cSev !== sev) {
        c.cDir = upcomingCorner.dir; c.cLbl = upcomingCorner.label; c.cGear = upcomingCorner.gear; c.cDist = distInt;
        el.corner.textContent = `${upcomingCorner.dir < 0 ? '◀' : '▶'} ${upcomingCorner.label} · ${upcomingCorner.gear}挡 · ${distInt}m`;
        if (c.cSev !== sev) { c.cSev = sev; el.corner.className = `hud-corner-alert visible sev-${sev}`; }
      }
    }
  }

  _updateShiftLeds(rpm, revLimiter) {
    const lit = Math.round(clamp((rpm - 4200) / 4650, 0, 1) * LED_N);
    const flash = (revLimiter || rpm >= 8600) && Math.floor(performance.now() / 65) % 2 === 0;
    const mask = (lit << 1) | (flash ? 1 : 0);
    if (mask === this._lastLedMask) return;
    this._lastLedMask = mask;
    for (let i = 0; i < LED_N; i++) {
      const cls = flash ? 'hud-shift-led lit-flash' : (i < lit ? LED_LIT_CLASSES[i] : 'hud-shift-led');
      if (this._cLedCls[i] !== cls) {
        this._cLedCls[i] = cls;
        this.elLeds[i].className = cls;
      }
    }
  }

  _drawTachometer(rpm) {
    const band = (rpm > 100 ? 1 : 0) | (rpm >= 6800 ? 2 : 0) | (rpm >= REDLINE_RPM ? 4 : 0);
    if (this._lastTachRpm >= 0 && Math.abs(rpm - this._lastTachRpm) < 12 && band === this._lastTachBand) return;
    this._lastTachRpm = rpm;
    this._lastTachBand = band;

    const ctx = this.tachCtx, w = this.tachW, h = this.tachH, cx = w * 0.5, cy = h * 0.82, r = Math.min(w * 0.44, h * 0.72);
    const a0 = Math.PI * 0.94, a1 = Math.PI * 2.06, sweep = a1 - a0, redA = a0 + (REDLINE_RPM / MAX_RPM) * sweep, rpmA = a0 + clamp(rpm / MAX_RPM, 0, 1) * sweep;
    ctx.clearRect(0, 0, w, h);
    if (this._tachBgCanvas) ctx.drawImage(this._tachBgCanvas, 0, 0, w, h);
    if (rpm > 100) {
      ctx.lineWidth = 8;
      if (Math.min(rpmA, redA) > a0) {
        ctx.beginPath(); ctx.arc(cx, cy, r, a0, Math.min(rpmA, redA));
        ctx.strokeStyle = rpm >= 6800 ? '#f59e0b' : '#f4f1ea'; ctx.stroke();
      }
      if (rpmA > redA) {
        ctx.beginPath(); ctx.arc(cx, cy, r, redA, rpmA);
        ctx.strokeStyle = '#f24c27'; ctx.stroke();
      }
    }
    const co = Math.cos(rpmA), si = Math.sin(rpmA);
    ctx.beginPath(); ctx.moveTo(cx + co * (r - 12), cy + si * (r - 12)); ctx.lineTo(cx + co * (r + 5), cy + si * (r + 5));
    ctx.strokeStyle = rpm >= REDLINE_RPM ? '#f24c27' : '#f4f1ea'; ctx.lineWidth = 2.2; ctx.stroke();
  }

  _drawGForce(gLat, gLong, dt = 1 / 60) {
    const isFirst = !Number.isFinite(this._gfAccum);
    if (!isFirst) this._gfAccum += dt;
    if (!isFirst && this._gfAccum < 1 / 62) return;
    const stepDt = isFirst ? dt : this._gfAccum;
    this._gfAccum = 0;

    const ctx = this.gforceCtx, s = this.gforceSize, half = s * 0.5, maxR = half - 5;
    const smoothK = 1 - Math.exp(-18 * stepDt);
    this._gSmoothLat += (gLat - this._gSmoothLat) * smoothK;
    this._gSmoothLong += (gLong - this._gSmoothLong) * smoothK;
    ctx.clearRect(0, 0, s, s);
    if (this._gfBgCanvas) ctx.drawImage(this._gfBgCanvas, 0, 0, s, s);
    let gx = (this._gSmoothLat / 2.2) * maxR, gy = (this._gSmoothLong / 2.2) * maxR, mag = Math.hypot(gx, gy);
    if (mag > maxR - 3) { gx *= (maxR - 3) / mag; gy *= (maxR - 3) / mag; }
    const px = half + gx, py = half + gy;

    if (this._gTrailLen < G_TRAIL_MAX) {
      const idx = (this._gTrailHead + this._gTrailLen) % G_TRAIL_MAX;
      this._gTrailX[idx] = px; this._gTrailY[idx] = py;
      this._gTrailLen++;
    } else {
      this._gTrailX[this._gTrailHead] = px; this._gTrailY[this._gTrailHead] = py;
      this._gTrailHead = (this._gTrailHead + 1) % G_TRAIL_MAX;
    }

    const len = this._gTrailLen;
    if (len > 1) {
      const pal = G_TRAIL_PAL[len];
      for (let i = 0; i < len - 1; i++) {
        const idx = (this._gTrailHead + i) % G_TRAIL_MAX;
        ctx.beginPath(); ctx.arc(this._gTrailX[idx], this._gTrailY[idx], 2.2, 0, Math.PI * 2);
        ctx.fillStyle = pal[i]; ctx.fill();
      }
    }
    ctx.beginPath(); ctx.arc(px, py, 3.6, 0, Math.PI * 2); ctx.fillStyle = '#f24c27'; ctx.fill(); ctx.strokeStyle = '#f4f1ea'; ctx.lineWidth = 1; ctx.stroke();
  }

  _drawMinimap(racers, player, dt = 1 / 30) {
    const isFirst = !Number.isFinite(this._mapAccum);
    if (!isFirst) this._mapAccum += dt;
    if (!isFirst && this._mapAccum < 1 / 31) return;
    this._mapAccum = 0;

    const ctx = this.minimapCtx;
    ctx.clearRect(0, 0, this.minimapW, this.minimapH);
    if (this._trackMapPoints.length < 3) return;
    if (this._mapBgCanvas) ctx.drawImage(this._mapBgCanvas, 0, 0, this.minimapW, this.minimapH);
    const sc = this._mapScale, ox = this._mapOX, oz = this._mapOZ;
    for (let i = 0; i < racers.length; i++) {
      const r = racers[i];
      if (!r?.car || r === player || r.eliminated) continue;
      ctx.beginPath(); ctx.arc(r.car.pos.x * sc + ox, r.car.pos.z * sc + oz, 3, 0, Math.PI * 2);
      ctx.fillStyle = r.color || 'rgba(244,241,234,0.78)'; ctx.fill();
    }
    if (player?.car) {
      ctx.beginPath(); ctx.arc(player.car.pos.x * sc + ox, player.car.pos.z * sc + oz, 4.6, 0, Math.PI * 2);
      ctx.fillStyle = '#f24c27'; ctx.fill(); ctx.strokeStyle = '#f4f1ea'; ctx.lineWidth = 1.6; ctx.stroke();
    }
  }

  dispose() { this._disposed = true; clearTimeout(this._toastTimer); for (const fn of this._touchCleanup) fn(); this._touchCleanup = []; this._onTouch = null; this.root?.remove(); }
}
