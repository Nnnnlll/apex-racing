import { CAR_SPECS } from '../vehicle/carSpecs.js';
import { TRACK_DEFS } from '../world/trackDefs.js';
import { QUALITY_PRESETS } from '../core/settings.js';
import { formatTime } from '../game/raceManager.js';
import { createTrackData } from '../world/trackMath.js';

const BEST_PREFIX = 'apex_bestlap_v1_';
const AI_LEVELS = [['rookie', '新手'], ['pro', '竞速'], ['ace', '极限']];
const TIMES = [['auto', '默认'], ['noon', '正午'], ['dusk', '黄昏'], ['night', '夜晚']];
const WEATHER = [['clear', '晴朗'], ['rain', '雨天']];

const getSavedBest = (tid, cid) => {
  try { const v = parseFloat(localStorage.getItem(`${BEST_PREFIX}${tid}_${cid}`) || ''); return Number.isFinite(v) && v > 5 ? v : null; }
  catch { return null; }
};
const segHtml = (id, items, cur, pfx) =>
  `<div class="seg-group" id="${id}">${items.map(([v, l]) => `<button id="btn-${pfx}-${v}" class="seg-btn ${cur === v ? 'active' : ''}" data-val="${v}">${l}</button>`).join('')}</div>`;

export class UIScreens {
  constructor(container, callbacks) {
    this.container = container;
    this.cb = callbacks;
    this.root = document.createElement('div');
    this.root.id = 'screens-root';
    this.container.appendChild(this.root);
    this._trackPreviews = new Map(TRACK_DEFS.map((d) => [d.id, createTrackData(d)]));
    this._currentScreen = null;
    this._cleanupDrag = null;
    this._mountOrientationGuard();
  }

  _mountOrientationGuard() {
    if (typeof document === 'undefined') return;
    this._orientCleanup?.();
    this.container.querySelector('#orientation-guard')?.remove();
    this.container.querySelector('#orientation-toast')?.remove();
    const g = document.createElement('div');
    g.id = 'orientation-guard';
    g.className = 'orientation-guard';
    g.setAttribute('role', 'dialog');
    g.setAttribute('aria-modal', 'true');
    g.setAttribute('aria-label', '横屏提示');
    g.innerHTML = `<div class="orientation-card">
      <div class="orientation-icon" aria-hidden="true"><svg viewBox="0 0 64 64" width="52" height="52" fill="none"><rect class="orient-phone" x="20" y="10" width="24" height="44" rx="4" stroke="currentColor" stroke-width="2.2"/><line x1="29" y1="48" x2="35" y2="48" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M51 28A19 19 0 0 1 36 51" stroke="#f24c27" stroke-width="2.2" stroke-linecap="round"/><path d="M40 47.5L35 51.5L40.5 54" stroke="#f24c27" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></div>
      <h2 class="orientation-title">请横置手机体验极境竞速</h2>
      <p class="orientation-sub">横屏模式提供完整多点触控与宽屏赛道视野</p>
      <div class="orientation-actions">
        <button type="button" id="btn-orient-landscape" class="btn btn-primary">全屏横屏进入</button>
        <button type="button" id="btn-orient-dismiss" class="btn-link">暂不旋转，继续</button>
      </div></div>`;
    this.container.appendChild(g);
    this.orientationGuard = g;

    const toast = document.createElement('div');
    toast.id = 'orientation-toast';
    toast.className = 'orientation-toast';
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    this.container.appendChild(toast);

    let toastTimer = null;
    const hideToast = () => {
      if (toastTimer !== null) { clearTimeout(toastTimer); toastTimer = null; }
      toast.classList.remove('visible');
    };
    const showOrientToast = (msg) => {
      toast.textContent = msg;
      toast.classList.add('visible');
      if (toastTimer !== null) clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toast.classList.remove('visible'); toastTimer = null; }, 3600);
    };
    const onResize = () => { if (window.innerWidth > window.innerHeight) hideToast(); };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);
    this._orientCleanup = () => {
      hideToast();
      window.removeEventListener('resize', onResize);
      window.removeEventListener('orientationchange', onResize);
    };

    g.querySelector('#btn-orient-landscape').onclick = this._click(async () => {
      const el = document.documentElement;
      if (!document.fullscreenElement && !document.webkitFullscreenElement) {
        try {
          const req = el.requestFullscreen || el.webkitRequestFullscreen || el.mozRequestFullScreen || el.msRequestFullscreen;
          if (req) await Promise.resolve(req.call(el));
        } catch { /* unsupported */ }
      }
      try {
        await Promise.resolve(screen.orientation?.lock?.('landscape'));
      } catch {
        try {
          await Promise.resolve(screen.orientation?.lock?.('landscape-primary'));
        } catch { /* unsupported */ }
      }
      await new Promise((r) => setTimeout(r, 180));
      if (window.innerWidth <= window.innerHeight) {
        g.classList.add('dismissed');
        showOrientToast('当前浏览器不支持自动旋转，请关闭竖屏锁定并横置手机');
      }
    });
    g.querySelector('#btn-orient-dismiss').onclick = this._click(() => g.classList.add('dismissed'));
  }

  _click(fn) { return (e) => { e.stopPropagation(); this.cb.onUiClick?.(); fn?.(e); }; }
  _on(sel, fn) { const el = this.root.querySelector(sel); if (el) el.onclick = this._click(fn); }
  _cleanupShowroomDrag() { this._cleanupDrag?.(); this._cleanupDrag = null; }
  clear() { this._cleanupShowroomDrag(); this.root.innerHTML = ''; this._currentScreen = null; }

  showLoading(progress = 0, label = '正在初始化引擎...') {
    const pct = `${Math.round(progress * 100)}%`;
    if (this._currentScreen !== 'loading') {
      this._cleanupShowroomDrag();
      this._currentScreen = 'loading';
      this.root.innerHTML = `<div class="screen-overlay loading-screen"><div class="loading-inner">
        <h1 class="loading-title">APEX</h1><div class="loading-sub">极境竞速</div>
        <div class="loading-bar-wrap"><div class="loading-bar-fill" id="loading-bar-fill" style="width:${pct}"></div></div>
        <div class="loading-status" id="loading-status">${label}</div></div></div>`;
    } else {
      const fill = this.root.querySelector('#loading-bar-fill'), st = this.root.querySelector('#loading-status');
      if (fill) fill.style.width = pct;
      if (st) st.textContent = label;
    }
  }

  showMenu(s) {
    this._cleanupShowroomDrag();
    this._currentScreen = 'menu';
    const car = CAR_SPECS.find((c) => c.id === s.selectedCar) || CAR_SPECS[0];
    const track = TRACK_DEFS.find((t) => t.id === s.selectedTrack) || TRACK_DEFS[0];
    this.root.innerHTML = `<div class="screen-overlay menu-screen">
      <div class="menu-left">
        <div class="menu-brand"><h1 class="menu-logo">APEX</h1><div class="menu-sub">极境竞速 · 拟真赛车</div></div>
        <nav class="menu-nav" aria-label="主菜单">
          <button id="btn-mode-gp" class="menu-btn menu-btn-primary"><span class="menu-btn-title">大奖赛</span><span class="menu-btn-desc">6 车同场发车 · ${track.laps} 圈竞速</span></button>
          <div class="menu-sub-modes">
            <button id="btn-mode-elim" class="menu-btn menu-btn-elim"><span class="menu-btn-title">淘汰赛</span><span class="menu-btn-desc">每30秒淘汰末位</span></button>
            <button id="btn-mode-tt" class="menu-btn"><span class="menu-btn-title">计时赛</span><span class="menu-btn-desc">圈速与幽灵车</span></button>
            <button id="btn-mode-free" class="menu-btn"><span class="menu-btn-title">自由驾驶</span><span class="menu-btn-desc">无限磨练走线</span></button>
          </div>
          <div class="menu-divider"></div>
          <div class="menu-secondary-group">
            <button id="btn-open-car" class="menu-btn menu-btn-compact"><span class="menu-btn-title">车库展厅</span><span class="menu-btn-meta">${car.name}</span></button>
            <button id="btn-open-track" class="menu-btn menu-btn-compact"><span class="menu-btn-title">选择赛道</span><span class="menu-btn-meta">${track.name}</span></button>
            <button id="btn-open-settings" class="menu-btn menu-btn-compact"><span class="menu-btn-title">系统设置</span><span class="menu-btn-meta">${s.quality === 'auto' ? `自动(${QUALITY_PRESETS[s._activeQuality]?.label || '高'})` : `${QUALITY_PRESETS[s.quality]?.label || '高'}画质`} · ${s.maxFps || 60}FPS</span></button>
          </div>
          <div class="menu-mini-links"><button id="btn-open-controls" class="btn-link">操作说明</button><button id="btn-open-credits" class="btn-link">制作人员</button></div>
        </nav>
      </div>
      <div class="menu-footer">${s._isTouch ? '<span>横屏触控</span><span>氮气加速</span><span>支持手柄</span>' : '<span>W/S 油门刹车</span><span>A/D 转向</span><span>Shift 氮气</span><span>C 视角</span>'}</div>
    </div>`;
    this._on('#btn-mode-gp', () => this.cb.onStartRace('gp'));
    this._on('#btn-mode-elim', () => this.cb.onStartRace('elimination'));
    this._on('#btn-mode-tt', () => this.cb.onStartRace('time_trial'));
    this._on('#btn-mode-free', () => this.cb.onStartRace('free'));
    this._on('#btn-open-car', () => this.cb.onEnterCarSelect());
    this._on('#btn-open-track', () => this.cb.onEnterTrackSelect());
    this._on('#btn-open-settings', () => this.cb.onOpenSettings('menu'));
    this._on('#btn-open-controls', () => this.showControls(() => this.showMenu(s)));
    this._on('#btn-open-credits', () => this.showCredits(() => this.showMenu(s)));
  }

  showCarSelect(s) {
    this._cleanupShowroomDrag();
    this._currentScreen = 'car_select';
    const selId = s.selectedCar;
    const car = CAR_SPECS.find((c) => c.id === selId) || CAR_SPECS[0];
    const activeColor = (s.carColorOverride || car.color).toLowerCase();
    const specs = [['车重', car.specsText.weight], ['马力', car.specsText.power], ['布局', car.specsText.layout], ['变速箱', car.specsText.gearbox]];
    const stats = [['极速', car.stats.speed], ['加速', car.stats.accel], ['操控', car.stats.handling], ['制动', car.stats.braking], ['下压力', car.stats.downforce]];

    this.root.innerHTML = `<div class="screen-overlay select-screen" id="car-drag-surface">
      <div class="car-select-topbar">
        <button id="btn-car-back" class="btn btn-ghost">← 返回</button>
        <h2 class="select-heading">车库展厅</h2>
        <button id="btn-car-confirm" class="btn btn-primary">前往赛道 →</button>
      </div>
      <div class="car-select-bottom"><div class="panel car-select-panel">
        <div class="car-tabs">${CAR_SPECS.map((c) => `<button id="btn-car-${c.id}" class="car-tab ${c.id === selId ? 'active' : ''}" data-car="${c.id}"><span class="car-tab-name">${c.name}</span><span class="car-tab-sub">${c.subtitle}</span></button>`).join('')}</div>
        <div class="car-details-grid">
          <div class="car-info-col">
            <div class="car-name-row"><span class="car-active-title">${car.name}</span><span class="car-active-tag">${car.subtitle}</span></div>
            <p class="car-desc">${car.description}</p>
            <div class="spec-grid">${specs.map(([l, v]) => `<div><span class="spec-label">${l}</span><span class="spec-val">${v}</span></div>`).join('')}</div>
            <div class="color-row"><span class="spec-label">车漆</span><div class="color-swatches">${car.palette.map((hex, i) => `<button id="btn-color-${i}" class="swatch ${activeColor === hex.toLowerCase() ? 'active' : ''}" data-color="${hex}" style="background:${hex}" aria-label="配色 ${hex}"></button>`).join('')}</div></div>
          </div>
          <div class="stat-bars">${stats.map(([l, v]) => `<div class="stat-row"><span class="stat-label">${l}</span><div class="stat-bar-bg"><div class="stat-bar-fill" style="width:${v}%"></div></div><span class="stat-num">${v}</span></div>`).join('')}</div>
        </div>
      </div></div></div>`;

    const surface = this.root.querySelector('#car-drag-surface');
    let pid = null, lastX = 0;
    const onDown = (e) => { if (e.target === surface) { e.preventDefault(); pid = e.pointerId; lastX = e.clientX; } };
    const onMove = (e) => { if (pid !== null && e.pointerId === pid) { e.preventDefault(); this.cb.onOrbitDrag?.((e.clientX - lastX) * -0.008); lastX = e.clientX; } };
    const onUp = (e) => { if (pid !== null && (!e || typeof e.pointerId !== 'number' || e.pointerId === pid)) pid = null; };
    surface.addEventListener('pointerdown', onDown, { passive: false });
    window.addEventListener('pointermove', onMove, { passive: false });
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('blur', onUp);
    this._cleanupDrag = () => {
      surface.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('blur', onUp);
    };

    this._on('#btn-car-back', () => this.cb.onQuitToMenu());
    this._on('#btn-car-confirm', () => this.cb.onEnterTrackSelect());
    for (const c of CAR_SPECS) this._on(`#btn-car-${c.id}`, () => this.cb.onSelectCar(c.id));
    this.root.querySelectorAll('.swatch').forEach((b) => { b.onclick = this._click(() => this.cb.onSelectColor(b.dataset.color)); });
  }

  showTrackSelect(s) {
    this._cleanupShowroomDrag();
    this._currentScreen = 'track_select';
    const selId = s.selectedTrack, aiDiff = s.aiDifficulty || 'pro';
    const envLbl = (t) => (t === 'noon' ? '正午' : t === 'dusk' ? '黄昏' : '夜晚');

    this.root.innerHTML = `<div class="screen-overlay select-screen modal-backdrop"><div class="panel track-select-panel">
      <div class="panel-header"><button id="btn-track-back" class="btn btn-ghost">← 返回</button><h2 class="panel-title">选择赛道与赛事</h2><button id="btn-track-race" class="btn btn-primary">开始大奖赛 →</button></div>
      <div class="track-cards">${TRACK_DEFS.map((t) => {
        const td = this._trackPreviews.get(t.id), best = getSavedBest(t.id, s.selectedCar);
        return `<button id="btn-track-${t.id}" class="track-card ${t.id === selId ? 'active' : ''}" data-track="${t.id}">
          <canvas class="track-map-canvas" width="320" height="160" data-map-id="${t.id}"></canvas>
          <div class="track-card-body">
            <div class="track-card-head"><span class="track-card-name">${t.name}</span><span class="track-card-env">${envLbl(t.timeOfDay)}</span></div>
            <p class="track-card-desc">${t.description}</p>
            <div class="track-card-meta"><span>${(td.totalLength / 1000).toFixed(2)} km</span><span>${t.laps} 圈</span><span>${t.width} m</span></div>
            <div class="track-card-best">最快圈速 <strong>${best ? formatTime(best) : '--:--.---'}</strong></div>
          </div></button>`;
      }).join('')}</div>
      <div class="track-options">
        <div class="option-row"><span class="option-label">时段</span>${segHtml('seg-time', TIMES, s.timeOfDay, 'time')}</div>
        <div class="option-row"><span class="option-label">天气</span>${segHtml('seg-weather', WEATHER, s.weather, 'weather')}</div>
        <div class="option-row"><span class="option-label">AI 难度</span>${segHtml('seg-ai', AI_LEVELS, aiDiff, 'ai')}</div>
      </div></div></div>`;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.root.querySelectorAll('.track-map-canvas').forEach((cv) => {
      const td = this._trackPreviews.get(cv.dataset.mapId);
      if (!td) return;
      const w = 320, h = 160, pad = 18;
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      const ctx = cv.getContext('2d');
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const sc = Math.min((w - pad * 2) / Math.max(1, td.bounds.maxX - td.bounds.minX), (h - pad * 2) / Math.max(1, td.bounds.maxZ - td.bounds.minZ));
      const ox = w * 0.5 - td.bounds.center.x * sc, oz = h * 0.5 - td.bounds.center.z * sc;
      ctx.beginPath();
      for (let i = 0; i < td.sampleCount; i += 4) {
        const p = td.samples[i].pos;
        i === 0 ? ctx.moveTo(p.x * sc + ox, p.z * sc + oz) : ctx.lineTo(p.x * sc + ox, p.z * sc + oz);
      }
      ctx.closePath(); ctx.lineJoin = 'round';
      ctx.strokeStyle = 'rgba(244,241,234,0.22)'; ctx.lineWidth = 7; ctx.stroke();
      ctx.strokeStyle = cv.dataset.mapId === selId ? '#f24c27' : 'rgba(244,241,234,0.85)'; ctx.lineWidth = 2.6; ctx.stroke();
      const s0 = td.samples[0].pos;
      ctx.fillStyle = '#f59e0b'; ctx.beginPath(); ctx.arc(s0.x * sc + ox, s0.z * sc + oz, 4, 0, Math.PI * 2); ctx.fill();
    });

    this._on('#btn-track-back', () => this.cb.onQuitToMenu());
    this._on('#btn-track-race', () => this.cb.onStartRace('gp'));
    for (const t of TRACK_DEFS) this._on(`#btn-track-${t.id}`, () => this.cb.onSelectTrack(t.id));
    for (const [sel, key] of [['#seg-time', 'timeOfDay'], ['#seg-weather', 'weather'], ['#seg-ai', 'aiDifficulty']]) {
      this.root.querySelectorAll(`${sel} .seg-btn`).forEach((b) => {
        b.onclick = this._click(() => { this.cb.onSettingsChange({ [key]: b.dataset.val }); this.showTrackSelect({ ...s, [key]: b.dataset.val }); });
      });
    }
  }

  showPause(s) {
    this._cleanupShowroomDrag();
    this._currentScreen = 'pause';
    const opPct = Math.round((s?.touchLayout?.opacity ?? 0.55) * 100);
    this.root.innerHTML = `<div class="screen-overlay modal-backdrop pause-backdrop"><div class="panel modal-panel pause-panel pause-panel-compact">
      <h2 class="panel-title">游戏暂停</h2>
      <div class="pause-actions">
        <button id="btn-pause-resume" class="btn btn-primary">继续比赛</button>
        <button id="btn-pause-layout" class="btn">自定义按键布局 <span class="btn-meta-tag">透明度 ${opPct}%</span></button>
        <button id="btn-pause-restart" class="btn">重新开始</button>
        <button id="btn-pause-settings" class="btn">系统设置</button>
        <button id="btn-pause-quit" class="btn btn-ghost">返回主菜单</button>
      </div></div></div>`;
    this._on('#btn-pause-resume', () => this.cb.onResume());
    this._on('#btn-pause-layout', () => this.cb.onOpenLayoutEditor?.('pause'));
    this._on('#btn-pause-restart', () => this.cb.onRestart());
    this._on('#btn-pause-settings', () => this.cb.onOpenSettings('pause'));
    this._on('#btn-pause-quit', () => this.cb.onQuitToMenu());
  }

  showSettings(s, onClose) {
    this._currentScreen = 'settings';
    const a = s.assists;
    const sens = Number.isFinite(Number(s.touchSteerSensitivity)) ? Number(s.touchSteerSensitivity) : 1.0;
    const opPct = Math.round((s?.touchLayout?.opacity ?? 0.55) * 100);
    const qItems = [['auto', '自动'], ...Object.entries(QUALITY_PRESETS).map(([k, v]) => [k, v.label])];
    const rows = [
      ['画质预设', 'set-quality', qItems, s.quality || 'auto', 'q', 'quality'],
      ['帧率上限', 'set-fps', [['30', '30'], ['60', '60'], ['90', '90'], ['120', '120']], String(s.maxFps || 60), 'fps', 'maxFps'],
      ['默认视角', 'set-cam', [['chase', '追尾'], ['hood', '车头盖'], ['bumper', '保险杠'], ['cockpit', '座舱']], s.camera, 'cam', 'camera'],
      ['AI 难度', 'set-ai', AI_LEVELS, s.aiDifficulty || 'pro', 'sai', 'aiDifficulty'],
      ['车速单位', 'set-unit', [['kmh', 'km/h'], ['mph', 'mph']], s.units, 'unit', 'units'],
      ['时段覆盖', 'set-time', TIMES, s.timeOfDay, 'stime', 'timeOfDay'],
      ['天气效果', 'set-weather', WEATHER, s.weather, 'sweather', 'weather'],
      ['触控模式', 'set-touch-mode', [['auto', '自动'], ['on', '开启'], ['off', '关闭']], s.touchMode || 'auto', 'touch', 'touchMode'],
      ['触控转向', 'set-touch-steer', [['buttons', '左右按键'], ['tilt', '陀螺仪']], s.touchSteer || 'buttons', 'tsteer', 'touchSteer'],
    ];
    this.root.innerHTML = `<div class="screen-overlay modal-backdrop"><div class="panel modal-panel settings-panel">
      <div class="panel-header"><h2 class="panel-title">系统设置</h2><button id="btn-settings-close" class="btn btn-primary btn-sm">完成</button></div>
      <div class="settings-grid">
        ${rows.map(([lbl, id, items, cur, pfx]) => `<div class="setting-row"><span>${lbl}</span>${segHtml(id, items, cur, pfx)}</div>`).join('')}
        <div class="setting-row"><span>按键转向灵敏度 (<span id="val-steer-sens">${sens.toFixed(2)}x</span>)</span><input id="slider-steer-sens" class="slider" type="range" min="0.6" max="1.6" step="0.05" value="${sens.toFixed(2)}" /></div>
        <div class="setting-row setting-row-layout"><span>触控按键布局 <em class="setting-sub">透明度 ${opPct}%</em></span><button type="button" id="btn-settings-layout" class="btn btn-sm">进入拖拽编辑 →</button></div>
        <div class="setting-row"><span>主音量 (<span id="val-master">${Math.round(s.masterVolume * 100)}%</span>)</span><input id="slider-master" class="slider" type="range" min="0" max="1" step="0.01" value="${s.masterVolume}" /></div>
        <div class="setting-row"><span>音效音量 (<span id="val-sfx">${Math.round(s.sfxVolume * 100)}%</span>)</span><input id="slider-sfx" class="slider" type="range" min="0" max="1" step="0.01" value="${s.sfxVolume}" /></div>
        <div class="setting-section-title">驾驶辅助与显示</div>
        <div class="assists-grid">${[['abs', 'ABS 防抱死'], ['tcs', 'TCS 牵引力'], ['esc', 'ESC 稳定'], ['autoShift', '自动变速箱'], ['steerAssist', '转向辅助']]
          .map(([k, l]) => `<label class="toggle-row"><span>${l}</span><input id="chk-${k}" type="checkbox" ${a[k] ? 'checked' : ''} data-assist="${k}" /></label>`).join('')}
          <label class="toggle-row"><span>显示帧率</span><input id="chk-show-fps" type="checkbox" ${s.showFps ? 'checked' : ''} /></label>
        </div>
      </div></div></div>`;

    this._on('#btn-settings-close', onClose);
    this._on('#btn-settings-layout', () => this.cb.onOpenLayoutEditor?.('settings'));
    for (const [, id, , , , key] of rows) {
      const btns = this.root.querySelectorAll(`#${id} .seg-btn`);
      btns.forEach((b) => {
        b.onclick = this._click(() => {
          btns.forEach((x) => x.classList.remove('active'));
          b.classList.add('active');
          this.cb.onSettingsChange({ [key]: b.dataset.val });
        });
      });
    }
    const sensEl = this.root.querySelector('#slider-steer-sens');
    sensEl.oninput = () => {
      const v = parseFloat(sensEl.value);
      this.root.querySelector('#val-steer-sens').textContent = `${v.toFixed(2)}x`;
      this.cb.onSettingsChange({ touchSteerSensitivity: v });
    };
    for (const [id, lbl, key] of [['#slider-master', '#val-master', 'masterVolume'], ['#slider-sfx', '#val-sfx', 'sfxVolume']]) {
      const el = this.root.querySelector(id);
      el.oninput = () => { const v = parseFloat(el.value); this.root.querySelector(lbl).textContent = `${Math.round(v * 100)}%`; this.cb.onSettingsChange({ [key]: v }); };
    }
    this.root.querySelectorAll('[data-assist]').forEach((c) => { c.onchange = () => this.cb.onSettingsChange({ assists: { [c.dataset.assist]: c.checked } }); });
    const fpsChk = this.root.querySelector('#chk-show-fps');
    if (fpsChk) fpsChk.onchange = () => this.cb.onSettingsChange({ showFps: fpsChk.checked });
  }

  showResults(rm) {
    this._currentScreen = 'results';
    const pRes = rm.results.find((r) => r.isPlayer);
    const score = Math.round(pRes?.score ?? rm.score ?? 0);
    const rank = pRes?.rank || (pRes?.place === 1 ? 'S' : pRes?.place <= 2 ? 'A' : pRes?.place <= 4 ? 'B' : 'C');
    this.root.innerHTML = `<div class="screen-overlay modal-backdrop"><div class="panel modal-panel results-panel">
      <div class="panel-header">
        <div><h2 class="panel-title">比赛成绩 · ${rm.track.def.name}</h2>${rm.newRecord ? '<div class="record-badge">刷新个人最快圈速纪录！</div>' : ''}</div>
        <div class="results-summary"><div class="results-score"><span>驾驶评分</span><strong>${score}</strong></div><div class="results-rank rank-${rank.toLowerCase()}">${rank}</div><div class="results-place">P${pRes ? pRes.place : '-'}</div></div>
      </div>
      <div class="results-table">
        <div class="results-row results-head"><span>名次</span><span>车手</span><span>最快圈</span><span>总用时</span></div>
        ${rm.results.map((r) => `<div class="results-row ${r.isPlayer ? 'results-row-player' : ''}"><span class="res-pos">${r.place}</span><span class="res-name"><i class="car-dot" style="background:${r.color}"></i>${r.name}${r.isPlayer ? ' (你)' : ''}${r.eliminated ? ' · 已淘汰' : ''}</span><span class="res-time">${r.bestLap ? formatTime(r.bestLap) : '--:--.---'}</span><span class="res-time">${formatTime(r.totalTime)}</span></div>`).join('')}
      </div>
      <div class="results-actions"><button id="btn-results-replay" class="btn">观看回放</button><button id="btn-results-restart" class="btn btn-primary">再来一局</button><button id="btn-results-menu" class="btn btn-ghost">返回主菜单</button></div>
    </div></div>`;
    this._on('#btn-results-replay', () => this.cb.onWatchReplay());
    this._on('#btn-results-restart', () => this.cb.onRestart());
    this._on('#btn-results-menu', () => this.cb.onQuitToMenu());
  }

  showControls(onClose) {
    this._currentScreen = 'controls';
    const items = [
      ['W / ↑', '油门'], ['S / ↓', '刹车 / 倒车'], ['A / D 或 ← / →', '左 / 右转向'], ['Shift / N', '氮气加速 (ERS)'],
      ['Space', '手刹（漂移）'], ['E / Q', '手动升挡 / 降挡'], ['C', '切换视角'], ['B', '按住后视'],
      ['R', '复位车辆'], ['Esc / P', '暂停菜单'], ['手柄', 'RT油门 LT刹车 左摇杆转向 A/X氮气 RB/LB换挡'],
    ];
    this.root.innerHTML = `<div class="screen-overlay modal-backdrop"><div class="panel modal-panel">
      <div class="panel-header"><h2 class="panel-title">操作说明</h2><button id="btn-controls-close" class="btn btn-primary btn-sm">返回</button></div>
      <div class="controls-list">${items.map(([k, v]) => `<div class="control-row"><span class="keycap">${k}</span><span>${v}</span></div>`).join('')}</div>
    </div></div>`;
    this._on('#btn-controls-close', onClose);
  }

  showCredits(onClose) {
    this._currentScreen = 'credits';
    this.root.innerHTML = `<div class="screen-overlay modal-backdrop"><div class="panel modal-panel">
      <div class="panel-header"><h2 class="panel-title">制作人员与鸣谢</h2><button id="btn-credits-close" class="btn btn-primary btn-sm">返回</button></div>
      <div class="credits-body">
        <p><strong>APEX · 极境竞速</strong></p>
        <p>物理引擎：自研 240Hz 3D 刚体 + 射线悬挂 + 联合滑移 Pacejka 轮胎 + ERS 氮气/尾流物理</p>
        <p>音效系统：WebAudio 实时合成 V8 引擎、胎噪、风噪、回火与提示音效</p>
        <p>3D 渲染：Three.js r187（ACESFilmic / PMREM / HDR Bloom / 夜间车灯体积光）</p>
        <p class="credits-license">车辆模型：Ferrari 458 Italia by <strong>vicent091036</strong> (CC-BY 4.0，来源 three.js 官方示例仓库)</p>
      </div></div></div>`;
    this._on('#btn-credits-close', onClose);
  }
}
