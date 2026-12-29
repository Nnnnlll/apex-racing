import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.join(os.tmpdir(), 'apex-racing-offline-dist');
const OUT_HTML = path.join(ROOT, 'apex-racing-offline.html');

// 1. Build single-chunk IIFE bundle with Vite (explicit import.meta.url prevents DRACOLoader Invalid URL on file:// & content://)
await build({
  root: ROOT,
  base: './',
  configFile: false,
  define: {
    'import.meta.url': JSON.stringify('https://apex.offline/assets/index.js'),
  },
  build: {
    outDir: OUT_DIR,
    emptyOutDir: true,
    assetsInlineLimit: 4096,
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        format: 'iife',
        codeSplitting: false,
        entryFileNames: 'app-entry.js',
        assetFileNames: 'asset-[name]-[hash].[ext]',
      },
    },
  },
});

// 2. Read built HTML, JS, CSS
let html = fs.readFileSync(path.join(OUT_DIR, 'index.html'), 'utf8');
const js = fs.readFileSync(path.join(OUT_DIR, 'app-entry.js'), 'utf8');
const cssFiles = fs.readdirSync(OUT_DIR).filter((f) => f.endsWith('.css'));
const css = cssFiles.map((f) => fs.readFileSync(path.join(OUT_DIR, f), 'utf8')).join('\n');

// 3. Collect all runtime public assets (3D car models + Draco WASM decoder + 8 CC0 PBR WebP surface textures)
const assetEntries = [
  ['models/ferrari.glb', 'model/gltf-binary'],
  ['models/ferrari_lod.glb', 'model/gltf-binary'],
  ['draco/draco_decoder.wasm', 'application/wasm'],
  ['draco/draco_wasm_wrapper.js', 'application/javascript'],
  ['textures/asphalt_albedo.webp', 'image/webp'],
  ['textures/asphalt_normal.webp', 'image/webp'],
  ['textures/asphalt_rough.webp', 'image/webp'],
  ['textures/grass_albedo.webp', 'image/webp'],
  ['textures/grass_normal.webp', 'image/webp'],
  ['textures/grass_rough.webp', 'image/webp'],
  ['textures/gravel_albedo.webp', 'image/webp'],
  ['textures/gravel_normal.webp', 'image/webp'],
  ['models/coastal/pit_complex.glb', 'model/gltf-binary'],
  ['models/coastal/tech_station.glb', 'model/gltf-binary'],
  ['models/coastal/start_gantry.glb', 'model/gltf-binary'],
  ['models/coastal/coastal_bridge.glb', 'model/gltf-binary'],
  ['models/coastal/coastal_lighthouse.glb', 'model/gltf-binary'],
  ['models/coastal/coastal_yacht.glb', 'model/gltf-binary'],
  ['models/coastal/coastal_sailboat.glb', 'model/gltf-binary'],
  ['models/coastal/coastal_palm.glb', 'model/gltf-binary'],
  ['models/coastal/timing_tower.glb', 'model/gltf-binary'],
];

const assetMap = {};
for (const [rel, mime] of assetEntries) {
  const full = path.join(ROOT, 'public', rel);
  if (!fs.existsSync(full)) {
    throw new Error(`Missing required public asset for offline bundle: ${full}`);
  }
  assetMap[rel] = { m: mime, d: fs.readFileSync(full).toString('base64') };
}

// 4. Offline bootstrap: explicit base + __APEX_OFFLINE_GET__ + fetch & XHR interceptor for file:// and Android content://
const bootstrapScript = `
(function(){
  var ASSETS = ${JSON.stringify(assetMap)};
  var cache = Object.create(null);
  function b64ToBytes(b64){
    var bin = atob(b64), len = bin.length, u8 = new Uint8Array(len);
    for(var i=0;i<len;i++) u8[i] = bin.charCodeAt(i);
    return u8;
  }
  function resolveAssetKey(url){
    if(!url) return null;
    var s = String(url).split('?')[0].split('#')[0].replace(/\\\\/g,'/');
    var keys = Object.keys(ASSETS);
    for(var i=0;i<keys.length;i++){
      var k = keys[i];
      if(s === k || s.endsWith('/' + k) || s.endsWith('./' + k)) return k;
    }
    return null;
  }
  function getBytes(key){
    if(!cache[key]) cache[key] = b64ToBytes(ASSETS[key].d);
    return cache[key];
  }
  window.__APEX_OFFLINE_BASE__ = 'https://apex.offline/';
  window.__APEX_OFFLINE_GET__ = function(key){
    var k = resolveAssetKey(key);
    if(!k) return null;
    var b = getBytes(k);
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
  };
  var OrigRequest = window.Request;
  if(typeof OrigRequest === 'function'){
    window.Request = function(input, init){
      if(typeof input === 'string'){
        var rk = resolveAssetKey(input);
        if(rk) input = 'https://apex.offline/' + rk;
      }
      return new OrigRequest(input, init);
    };
    window.Request.prototype = OrigRequest.prototype;
  }
  var origFetch = window.fetch ? window.fetch.bind(window) : null;
  window.fetch = function(input, init){
    var url = typeof input === 'string' ? input : (input && input.url ? input.url : '');
    var key = resolveAssetKey(url);
    if(key){
      var bytes = getBytes(key);
      var mime = ASSETS[key].m;
      var buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      return Promise.resolve(new Response(buf, { status: 200, statusText: 'OK', headers: { 'Content-Type': mime } }));
    }
    if(origFetch) return origFetch(input, init);
    return Promise.reject(new Error('Offline asset not found: ' + url));
  };
  var OrigXHR = window.XMLHttpRequest;
  if(OrigXHR){
    var origOpen = OrigXHR.prototype.open;
    var origSend = OrigXHR.prototype.send;
    OrigXHR.prototype.open = function(method, url){
      this.__apexKey = resolveAssetKey(url);
      return origOpen.apply(this, arguments);
    };
    OrigXHR.prototype.send = function(){
      if(this.__apexKey){
        var key = this.__apexKey, bytes = getBytes(key), mime = ASSETS[key].m, self = this;
        var buf = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        setTimeout(function(){
          var resp = self.responseType === 'arraybuffer' ? buf
            : self.responseType === 'blob' ? new Blob([buf], { type: mime })
            : new TextDecoder().decode(bytes);
          Object.defineProperty(self, 'status', { value: 200, configurable: true });
          Object.defineProperty(self, 'readyState', { value: 4, configurable: true });
          Object.defineProperty(self, 'response', { value: resp, configurable: true });
          if(self.responseType === '' || self.responseType === 'text'){
            Object.defineProperty(self, 'responseText', { value: typeof resp === 'string' ? resp : '', configurable: true });
          }
          if(typeof self.onreadystatechange === 'function') self.onreadystatechange();
          if(typeof self.onload === 'function') self.onload();
          self.dispatchEvent(new Event('load'));
        }, 0);
        return;
      }
      return origSend.apply(this, arguments);
    };
  }
})();
`;

// 5. Strip external script/css/manifest links and inline everything
html = html
  .replace(/<link[^>]+rel=["']manifest["'][^>]*>/gi, '')
  .replace(/<link[^>]+rel=["']stylesheet["'][^>]*>/gi, '')
  .replace(/<script[^>]+src=["'][^"']+["'][^>]*><\/script>/gi, '');

const safeJs = js.replace(/<\/script>/gi, '<\\/script>');
const safeBoot = bootstrapScript.replace(/<\/script>/gi, '<\\/script>');

html = html.replace('</head>', () => `<style>${css}</style>\n</head>`);
html = html.replace('</body>', () => `<script>${safeBoot}</script>\n<script>${safeJs}</script>\n</body>`);

fs.writeFileSync(OUT_HTML, html, 'utf8');
fs.rmSync(OUT_DIR, { recursive: true, force: true });
const stat = fs.statSync(OUT_HTML);
const mb = stat.size / 1024 / 1024;
console.log(`Built ${OUT_HTML} (${mb.toFixed(2)} MB, ${Object.keys(assetMap).length} embedded assets)`);
if (mb > 5.5) {
  throw new Error(`Offline HTML exceeded 5.5 MB budget (${mb.toFixed(2)} MB)`);
}
