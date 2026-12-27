# APEX · 极境竞速（apex-racing）项目规范

## 1. 目录结构（各管各的，改哪里只读哪里）
- `src/vehicle/` — 物理、车辆参数、车模与 AI（`vehiclePhysics.js`、`carSpecs.js`、`carVisual.js`、`ai.js`）
- `src/core/` — 主循环、输入与设置（`loop.js`、`input.js`、`settings.js`）
- `src/world/` — 赛道、地形、PBR 贴图与场景（`trackDefs.js`、`trackMath.js`、`track.js`、`terrain.js`、`textures.js`、`scenery.js`）
- `src/render/` — 渲染管线与天空光照（`renderer.js`、`environment.js`）
- `src/fx/` — 粒子与地面胎印（`particles.js`、`skidmarks.js`）
- `src/game/` — 赛事规则与追尾/座舱镜头（`raceManager.js`、`cameras.js`）
- `src/ui/` — 全中文界面、触控 HUD 与样式（`hud.js`、`screens.js`、`style.css`）
- `src/audio/` — WebAudio 引擎声与音效（`audio.js`）
- `src/main.js` — 应用启动与状态编排入口
- `public/textures/` — 离线内联的 CC0 摄影级地表 PBR WebP 贴图（沥青 / 草皮 / 砂石）
- `scripts/` — 无头验证与离线打包（`physicsTest.mjs`、`checkTracks.mjs`、`packOffline.mjs`）

## 2. 验证与打包命令（改完必跑）
- 物理回归测试：`node scripts/physicsTest.mjs`（或 `npm run test:physics`）
- 赛道几何校验：`npm run check:tracks`
- 生产构建与单文件离线导出：`npm run build && node scripts/packOffline.mjs`（产出 `apex-racing-offline.html` ≤ 5.5 MB）

## 3. 手机端优先规范（严禁电脑好、手机阉割）
- 本项目主运行环境为**安卓手机横屏（高刷 120 FPS）**，验收必须模拟移动端横屏视口（如 `844×390`、`?touch=1`）。
- 严禁按 `isCoarsePointer` 或画质档位（`low`/`medium`/`high`/`ultra`）降级或关闭真实 PBR 贴图、`normalMap`、`roughnessMap`、各向异性过滤或双尺度防重复着色器（仅 3D 草簇数量可按档位缩放，且 `medium` 档须保留 ≥ 60%）。
- WebP / Blob 纹理解码统一使用 `HTMLImageElement` + `URL.createObjectURL(blob)`（`onload`/`onerror` 立即 `revokeObjectURL`），严禁使用 `createImageBitmap` 以防部分安卓浏览器忽略 `flipY` 导致法线反相；法线贴图转码须保持 `quality >= 90`。

## 4. 任务分工与工作流约定
- 架构规划、跨模块排障、物理/Shader 方案设计：先只读目标模块源码并给出简明方案，确认后再动手，禁止盲目整文件推翻重写。
- 日常编码、UI 微调、参数标定：最小化精准改动，改完必跑对应脚本与手机横屏实测，专项细则放入 `.agents/skills/`。

## 5. 绝对底线（不准违反）
- 保持原生 JS + Three.js + Vite 技术栈，严禁引入运行时外部 CDN 依赖。
- 单文件离线打包必须内联 `public/textures/*.webp`、车模与 Draco WASM，并保留 `DRACOLoader` 显式 base URL 与离线 `fetch`/XHR 拦截，确保手机 `file://` 与安卓 `content://` 零报错打开。
- 触控按键保持：独立左右方向键（支持拇指滑过无缝切换）、渐进转向曲线与灵敏度滑块（`0.6x–1.6x`）、极简透明线框纯图标风格（按下微放大发光、无震动）、8 键全屏拖拽自定义位置/缩放及全局透明度。
