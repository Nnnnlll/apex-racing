import fs from 'node:fs';
import path from 'node:path';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'dist_esbuild');
fs.mkdirSync(DIST, { recursive: true });

// 1. Bundle with esbuild IIFE + explicit import.meta.url
execSync(
  `npx esbuild src/main.js --bundle --format=iife --minify --define:import.meta.url='"https://apex.offline/assets/index.js"' --outfile="${path.join(DIST, 'app-entry.js')}"`,
  { cwd: ROOT, stdio: 'inherit' }
);

// 2. Collect JS, CSS, HTML
const js = fs.readFileSync(path.join(DIST, 'app-entry.js'), 'utf8').replace(/<\/script/gi, '<\\/script');
const cssPath = path.join(DIST, 'app-entry.css');
const css = fs.existsSync(cssPath) ? fs.readFileSync(cssPath, 'utf8') : fs.readFileSync(path.join(ROOT, 'src/style.css'), 'utf8');
let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

// Strip module script & external stylesheet links
html = html.replace(/<script[^>]*type="module"[^>]*>[\s\S]*?<\/script>/gi, '');
html = html.replace(/<link[^>]*rel="stylesheet"[^>]*>/gi, '');

// 3. Embed all 12 base assets + all 9 coastal Blender PBR GLB assets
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
  if (!fs.existsSync(full)) throw new Error(`Missing asset: ${full}`);
  assetMap[rel] = { m: mime, d: fs.readFileSync(full).toString('base64') };
}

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
  var origOpen = XMLHttpRequest.prototype.open;
  var origSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(method, url){
    this.__offlineKey = resolveAssetKey(url);
    return origOpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function(){
    if(this.__offlineKey){
      var self = this, key = this.__offlineKey;
      var bytes = getBytes(key), mime = ASSETS[key].m;
      setTimeout(function(){
        var resp;
        if(self.responseType === 'arraybuffer'){
          resp = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
        } else if(self.responseType === 'blob'){
          resp = new Blob([bytes], { type: mime });
        } else {
          resp = new TextDecoder().decode(bytes);
        }
        Object.defineProperty(self, 'readyState', { value: 4, configurable: true });
        Object.defineProperty(self, 'status', { value: 200, configurable: true });
        Object.defineProperty(self, 'response', { value: resp, configurable: true });
        if(typeof resp === 'string') Object.defineProperty(self, 'responseText', { value: resp, configurable: true });
        if(typeof self.onreadystatechange === 'function') self.onreadystatechange();
        if(typeof self.onload === 'function') self.onload();
        self.dispatchEvent(new Event('load'));
      }, 0);
      return;
    }
    return origSend.apply(this, arguments);
  };
})();
`.replace(/<\/script/gi, '<\\/script');

html = html.replace('</head>', () => `<style>\n${css}\n</style>\n</head>`);
html = html.replace('</body>', () => `<script>\n${bootstrapScript}\n</script>\n<script>\n${js}\n</script>\n</body>`);

const outPath = path.resolve(ROOT, '../../output/apex-racing-offline.html');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, html, 'utf8');
const mb = (fs.statSync(outPath).size / (1024 * 1024)).toFixed(2);
console.log(`[OFFLINE BUILD] ${outPath}: ${mb} MB (21 embedded assets)`);
