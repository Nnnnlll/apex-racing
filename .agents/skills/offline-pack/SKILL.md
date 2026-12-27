---
name: offline-pack
description: 打包或修复《APEX · 极境竞速》手机端单文件离线 HTML 时使用。
---

# 离线单文件打包规范（目标路径：`.agents/skills/offline-pack/SKILL.md`）

## 何时使用
仅在导出手机单文件离线 HTML、调整 Vite 打包配置，或排查手机本地打开黑屏/资源加载失败时读取本文件。

## 核心要求
1. **真正单文件免服务器运行**
   - 所有 JS、CSS、Draco 解码器、车辆 3D 模型（含 LOD 变体）均需内联到单个 HTML 中，确保手机浏览器直接打开即可游玩，无需启动本地 HTTP 服务器。
2. **保留 `file://` 与 `content://` 防黑屏补丁（绝对不能删）**
   - 离线 IIFE 打包时，`import.meta.url` 会编译为 `undefined`，导致 Three.js `DRACOLoader` 抛出 `Invalid URL` 并黑屏。
   - 必须保留显式 base URL 注入与离线 `fetch` 拦截逻辑，确保 `file://` 和安卓 `content://` 协议都能正常加载模型与解码器。
3. **打包前检查**
   - 确认触控配置（独立左右方向键、8 键自定义布局、无震动）和最新物理改动均已生效。
   - 确认构建命令执行无报错、无外部 CDN 或相对路径遗漏。
4. **验收清单**
   - [ ] 产出的离线 HTML 文件完整生成且无外部资源依赖
   - [ ] 控制台无 `Invalid URL`、404 或解码器初始化报错
   - [ ] 首屏 3D 车辆模型正常渲染，不黑屏
