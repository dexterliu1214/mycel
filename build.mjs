// build.mjs — 把分檔 .html 組件內聯成單一檔，讓 file:// 免 server 開啟。
//   node build.mjs [輸入.html]   （預設 index.html）→ 產出 同目錄的 X.standalone.html
// 開發時仍是「一檔一組件」+ node server.mjs；要離線分享/雙擊開就跑一次 build。
// 只內聯組件；打 /api 的 demo（file:// 無後端）仍不會動。
import { readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url)); // = server 根目錄；href 開頭的 / 對齊到這

// href 開頭是 / → 當作 server 根（同 server.mjs）；否則相對於所在檔案目錄
const resolveHref = (href, base) =>
  href.startsWith('/') ? resolve(ROOT, '.' + href) : resolve(base, href);

const attr = (tag, name) => (tag.match(new RegExp(`\\b${name}=["']([^"']+)["']`, 'i')) || [])[1];
const LINK_RE = /<link\b[^>]*\brel=["']component["'][^>]*>/gi;

// 遞迴收集所有組件：tag -> 原始檔內容（含其巢狀 <link>，內聯後由 define 依 id 再解析）
async function collect(html, baseDir, out) {
  for (const link of html.match(LINK_RE) || []) {
    const tag = attr(link, 'as');
    const href = attr(link, 'href');
    if (!tag || !href || out.has(tag)) continue;
    const file = resolveHref(href, baseDir);
    const content = await readFile(file, 'utf8');
    out.set(tag, content);
    await collect(content, dirname(file), out); // 組件檔內部再 import 的組件
  }
  return out;
}

const inputPath = resolve(ROOT, process.argv[2] || 'index.html');
const inputDir = dirname(inputPath);
let html = await readFile(inputPath, 'utf8');

// 拿掉 <base href="/…/">：file:// 下它讓相對 URL 指到 file:///C:/…（資源全內聯了不需要），
// 且會干擾路由。mycel 在 file:// 自動走 hash 路由，不靠 base。
html = html.replace(/<base\b[^>]*>\s*/i, '');

// <link rel="store" href> 是被 import() 的 JS 模組，file:// 擋 module import；改內聯成
// <script type="mycel/store">（type 非 JS → 瀏覽器不執行，start() 讀 textContent 求值）。
const storeLink = html.match(/<link\b[^>]*\brel=["']store["'][^>]*>/i);
if (storeLink) {
  const href = attr(storeLink[0], 'href');
  const src = (await readFile(resolveHref(href, inputDir), 'utf8')).replace(/<\/script>/gi, '<\\/script>');
  html = html.replace(storeLink[0], () => `<script type="mycel/store">\n${src}\n</script>`);
}

// 找入口 mycel script（<script ... src="…mycel.js">），把它內聯成 classic <script>：
// Chrome 在 file:// 下用 CORS 擋 module script，入口不能是 <script type="module" src>。
// 去掉頂層 export（頁面本來就不 import 具名成員，底部會自動 start()），並跳脫 </script>。
const scriptRe = /<script\b[^>]*\bsrc=["']([^"']*mycel\.js)["'][^>]*><\/script>/i;
const scriptTag = html.match(scriptRe);
if (!scriptTag) throw new Error(`找不到 <script src="…mycel.js"> 於 ${basename(inputPath)}`);
const mycel = (await readFile(resolveHref(scriptTag[1], inputDir), 'utf8'))
  .replace(/^export /gm, '')
  .replace(/<\/script>/gi, '<\\/script>');

const comps = await collect(html, inputDir, new Map());
const templates = [...comps]
  .map(([tag, content]) => `  <template id="${tag}">\n${content}\n  </template>`)
  .join('\n');

// 用函式當替換值：mycel / 組件內容含大量 $（$s、$store、$e、${}…），
// 若用字串替換，.replace 會把 $` $' $& 當特殊樣式解讀而重複插入 → 文件錯亂。
// 單檔產物可能被放在任意子路徑（如 /app/index.standalone.html）→ 讓 mycel 走 hash 路由，
// 不依賴 pathname。旗標須在 mycel 執行前設好，故緊接在 mycel script 之前注入。
const out = html
  .replace(scriptRe, () => `<script>window.__MYCEL_HASH=true</script>\n<script>\n${mycel}\n</script>`)
  .replace('</body>', () => `${templates}\n</body>`);

// self-check：mycel 已內聯（無殘留 script src）、每個組件都成 template
if (scriptRe.test(out)) throw new Error('mycel.js 未被內聯');
if (!out.includes('function reactive')) throw new Error('mycel.js 內聯內容異常');
for (const tag of comps.keys())
  if (!out.includes(`<template id="${tag}">`)) throw new Error(`內聯失敗，缺 template: ${tag}`);

const outPath = resolve(inputDir, basename(inputPath).replace(/\.html?$/i, '') + '.standalone.html');
await writeFile(outPath, out);
console.log(`✓ ${basename(outPath)}（內聯 ${comps.size} 個組件：${[...comps.keys()].join(', ')}）`);
if (/\bm-(fetch|get|post|put|patch|delete)=["']\/api/i.test(html))
  console.log('  ℹ 此頁打 /api：用 http 提供（node server.mjs 後開 /…standalone.html）即正常；純 file:// 開才不會動。');
