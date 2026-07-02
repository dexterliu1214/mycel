# mycel.js

極簡、無依賴、無建置步驟的 data-driven 前端框架。核心只有一個功能：**單檔 HTML 組件**——每個 `.html` 檔就是一個組件，可互相 import，內建響應式與雙向綁定。

## 快速開始

開發時透過 HTTP 提供（瀏覽器不允許 `file://` 的 `fetch` / module import）：

```bash
node server.mjs          # 零依賴靜態伺服器
# 開 http://localhost:5173
```

要離線分享／雙擊直接開，跑一次 build 產出單一 HTML（見「離線單檔」一節）：

```bash
node build.mjs app/index.html   # → app/index.standalone.html，file:// 可直接開
```

## 一個 .html = 一個組件

每個組件就是一個 `.html` 檔，內含 `<template>`、`<style>`、`<script>`：

```html
<!-- components/x-counter.html -->
<template>
  <button @click="n--">−</button> <strong>{{ n }}</strong> <button @click="n++">＋</button>
</template>
<style>
  x-counter { display: inline-flex; gap: 8px; }
</style>
<script>
  export default { data: () => ({ n: 0 }) };   // 組件選項
</script>
```

## 在頁面使用：宣告式 import

用 `<link rel="component">` import，之後標籤即可直接使用。載入 `mycel.js` 時會自動掃描並載入：

```html
<link rel="component" href="./components/x-counter.html" as="x-counter" />
<script type="module" src="./mycel.js"></script>

<x-counter></x-counter>
```

也可用程式碼載入：

```js
import { define } from './mycel.js';
define('x-counter', './components/x-counter.html');
```

## 組件互相 import

組件檔自己也能用 `<link rel="component">` import 別的組件，形成相依樹——頁面只要 import 最上層，其餘會被遞迴載入。例如 `x-panel.html`：

```html
<link rel="component" href="./x-counter.html" as="x-counter" />
<template>
  <h3>{{ title }}</h3>
  <x-counter></x-counter>
</template>
<script>
  export default { props: ['title'] };
</script>
```

## 組件選項（`<script>` 的 `export default`）

| 選項 | 說明 |
|------|------|
| `data()` | 回傳組件狀態（變成響應式） |
| `methods` | 樣板可呼叫的方法（`this` 指向 state） |
| `computed` | 衍生值，樣板直接以名稱讀取（有快取） |
| `props` | 靜態屬性名陣列（從 attribute 讀字串） |
| `mounted(el)` / `unmounted(el)` | 生命週期（`this` 指向 state） |
| `template` / `styles` | 若沒寫 `<template>`/`<style>` 可改用字串 |

> 原理：`fetch` 該 `.html` → `DOMParser` 拆出 template/style/script → `<script>` 經 Blob URL 動態 `import()` 取得 `export default` → 交給 `component()` 定義為自訂元素。`<script>` 只需匯出選項物件，不必 import mycel.js。每個實例狀態獨立。

### 響應式 props（傳物件/陣列給子組件）

在自訂元素上用 `:prop="expr"` 可把**值（含物件、陣列、函式）**傳進子組件，且父層值變動時子組件會更新——值會流入子組件的 state（以該名稱讀取）：

```html
<task-card :task="t"></task-card>     <!-- 子組件樣板用 {{ task.title }} -->
```

對比：靜態 `prop="字串"`（搭配 `props: ['prop']` 選項）只讀一次字串；`:prop="expr"` 才是響應式、可傳非字串。`:class` / `:style` 例外，仍綁定到 host 元素的屬性。

> 子組件之間 / 與 app 層級的共享狀態，仍建議用 `$store`；`:prop` 適合「父 → 子」單向傳資料。

## 直接在 HTML 宣告變數（m-data）

不一定要做成組件。用 `m-data` 在任何元素上就地宣告響應式狀態（含資料與方法），該子樹的綁定都用它。載入 `mycel.js` 時會自動掃描所有 `[m-data]`，**不用寫任何 JavaScript**：

```html
<div m-data="{ count: 0, inc() { this.count++ } }">
  <button @click="count--">−</button>
  <strong>{{ count }}</strong>
  <button @click="inc()">＋</button>
  <p m-show="count > 5">超過 5 了！</p>
</div>

<script type="module" src="./mycel.js"></script>
```

方法內 `this` 指向該 scope。動態插入的片段可手動呼叫 `start(root)` 啟動。

需要在樣板裡重複用到同一個長運算式時，用 `m-let` 取別名（保持響應式，可用 `;` 分隔多個），支援解構：

```html
<div m-let="task = $store.taskById($route.params.id)">  <!-- 單一別名 -->
  <input m-model="task.title" />        <!-- 讀寫都透過別名，雙向綁定照常 -->
</div>

<div m-let="{ tasks, cols } = $store">…</div>          <!-- 物件解構（支援 { a: 別名 }）-->
<div m-let="[first, rest] = items">…</div>             <!-- 陣列解構 -->
```

## 宣告式請求：取資料與寫入（零 JS）

data-driven 框架的關鍵：不用寫 `fetch`/JS 就能讀寫伺服器資料。

**讀取（GET）**：
```html
<div m-data="{ users: [], q: '' }">
  <input m-model="q" />
  <!-- URL 含 {{ }} 插值 → q 變動時自動重抓（搜尋即打即查） -->
  <ul m-fetch="/api/search?q={{ q }}" m-into="users">
    <li m-for="u in users" m-key="u.id">{{ u.name }}</li>
  </ul>
</div>
```

**寫入（POST/PUT/PATCH/DELETE）**：
```html
<div m-data="{ list: [], name: '' }" m-fetch="/api/users" m-into="list">
  <!-- 表單 submit 時 POST；成功後把回傳物件 push 進 list 並清空欄位 -->
  <form m-post="/api/users" m-then="list.push($e); name=''">
    <input name="name" m-model="name" />
    <button>新增</button>
  </form>
  <ul><li m-for="u in list" m-key="u.name">{{ u.name }}</li></ul>
</div>
```

- `m-fetch` / `m-get` / `m-post` / `m-put` / `m-patch` / `m-delete = "url"`：要請求的 URL（可含 `{{ }}` 插值，依賴變動時自動重送）。
- `m-into="var"`：把回應寫進變數（JSON 自動解析）。`m-then="stmt"`：成功後執行陳述式，`$e` = 回應內容。
- `m-body="expr"`：非 GET 時送出的 JSON；省略則自動序列化所在 `<form>` 欄位。
- `m-trigger`：何時送，預設 GET→`load`、表單→`submit`、其它→`click`。送出期間元素加上 `m-loading` class。
- `m-poll="ms"`：每隔 `ms` 毫秒自動重送（輪詢即時資料：通知數、看板、訂單狀態…）。元素被移除即自動停止，不洩漏計時器。

**認證 / 全域請求設定**：所有 `m-fetch`/`m-post`… 共用 `http` 設定（放 token、帶 cookie、設 baseURL）：

```js
import { http } from './mycel.js';
http.baseURL = 'https://api.example.com';        // 相對 URL 自動加前綴（絕對 URL 不受影響）
http.credentials = 'include';                    // 帶 cookie 做認證
http.headers = () => ({ Authorization: 'Bearer ' + localStorage.token });  // 函式版每次請求重讀，登入後即生效
```

> **GET 無 `m-into`/`m-then` 時**：回應 HTML 會以 **morph** 就地差異更新（不整塊換掉），保留焦點、輸入中的值與捲動位置——所以 `m-poll` 重抓伺服器片段不會閃爍或踢掉游標（Livewire / htmx 的手感）。需要時也可 `import { morph } from './mycel.js'` 自行呼叫 `morph(el, html)`。

```html
<!-- 每 3 秒重抓通知區塊；伺服器回 HTML 片段，morph 平滑更新 -->
<div m-fetch="/api/notifications" m-poll="3000"></div>
```

## 路由（m-link / m-route，零 JS）

```html
<nav>
  <a m-link="/">首頁</a>
  <a m-link="/users/42">使用者</a>
</nav>
<div m-route="/">首頁內容</div>
<div m-route="/users/:id">使用者 {{ $route.params.id }}</div>
```

- `m-link="/path"`：前端導航（`pushState`，不重新整理）。
- `m-route="/path"`：路徑符合才渲染（支援 `:param`，參數放進 `$route.params`）。`$route.path` 為目前路徑。
- 伺服器需把未知路徑 fallback 到 `index.html`（`server.mjs` 已內建），重整才不會 404。
- `file://` 開啟或 standalone 產物會**自動改用 hash 路由**（`#/path`，零設定）；頁面有 `<base href="/子路徑/">` 時比對會先去掉 base。

**路由守衛 `beforeEach`**（未登入導去 /login 之類）：

```js
import { beforeEach } from './mycel.js';
beforeEach((to, from) => {
  if (to.startsWith('/admin') && !loggedIn()) return '/login'; // 回字串 → 重導
  // 回 false → 擋下；回其它 → 放行
});
```

> 守衛是 **UX 層級**的導航控制，**不是安全機制**——真正的授權必須由伺服器拒絕未授權的 API 請求。守衛涵蓋 `m-link` 點擊與上一頁；首次深連結進受保護頁建議在伺服器或載入時自行擋。

## 組件插槽 `<slot>`（內容投影）

組件可在模板用 `<slot>` 接收使用者寫在標籤內的內容。投影進去的內容仍綁定**外層** scope。

```html
<!-- 組件模板 -->
<header><slot name="title">預設標題</slot></header>
<div><slot>預設內容</slot></div>
```
```html
<!-- 使用：slot="title" 進具名插槽，其餘進預設插槽 -->
<x-card>
  <span slot="title">我的標題</span>
  <p>我的內容</p>
</x-card>
```

## 取得 DOM 元素：`m-ref`

```html
<input m-ref="box" />
<button @click="$refs.box.focus()">聚焦</button>
```
`m-ref="名稱"` 把元素存進 `$refs.名稱`，方法 / 樣板都能取用（存的是原生 DOM 元素，可直接呼叫 `.focus()` 等）。

## 表單驗證（原生 HTML5）

`m-post`/`m-put`/… 在表單 submit 時會先跑瀏覽器原生驗證；未通過則擋下送出並顯示提示。直接用標準屬性即可，零 JS：

```html
<form m-post="/api/users">
  <input name="email" type="email" required />
  <input name="age" type="number" min="18" />
  <button>送出</button>
</form>
```
支援 `required`、`type="email/url"`、`pattern`、`minlength`、`min`/`max` 等。

## 拖曳（m-drag / m-drop）

零 JS 的拖放：`m-drag="expr"` 讓元素可拖（拖曳時把 `expr` 求值結果記為 payload）；`m-drop="stmt"` 是放置區，放下時執行 `stmt`，以 `$item` 取得被拖的 payload。

```html
<article m-drag="task">…</article>
<section m-drop="move($item, 'done')">完成欄</section>
```

拖曳中：被拖元素加上 `m-dragging` class、放置區 hover 時加上 `m-dragover` class，可用來做視覺提示。看板範例（`app/`）即用它在三欄間拖移任務。

## 列表效能：keyed `m-for`

預設 `m-for` 每次整列重建。加 `m-key` 後改為依 key 重用 / 移動節點，保留輸入焦點與捲動位置，適合大型或可編輯清單：

```html
<li m-for="u in users" m-key="u.id">…</li>
```

## 事件修飾子

少寫一點 inline 判斷：`@submit.prevent`、`@click.stop`、`@click.self`、`@keyup.enter`、`@keyup.escape`。

```html
<form @submit.prevent="add()">…</form>
<input @keyup.enter="add()" />
```

## 組件也能完全不寫 JS

單檔組件的 `<script>` 是選用的。把狀態寫在模板根的 `m-data` 上，就是一個零 JS 的可重用組件：

```html
<!-- components/x-toggle.html -->
<template>
  <span m-data="{ open: false }">
    <button @click="open = !open">{{ open ? '收合' : '展開' }}</button>
    <span m-show="open">內容</span>
  </span>
</template>
```

## 條件渲染（m-if / m-else）

真正加入 / 移除 DOM（不像 `m-show` 只切顯示）。`m-else` 要緊接在 `m-if` 元素之後：

```html
<p m-if="vip">VIP 價</p>
<p m-else>一般價</p>
```

## 重整保留狀態（m-persist）

在 `m-data` 元素上加 `m-persist="key"`，狀態會存進 localStorage，重整後自動還原（方法不會被序列化）：

```html
<div m-data="{ count: 0 }" m-persist="counter">
  <button @click="count++">{{ count }}</button>
</div>
```

## 跨組件共享狀態（$store + m-store）

`$store` 是全域響應式狀態，任何組件 / `m-data` 的樣板都能讀寫，達成跨組件共享。

小型狀態用 `m-store` 內聯初始化：

```html
<div m-store="{ likes: 0 }">
  <div m-data="{}"><button @click="$store.likes++">讚</button></div>
  <div m-data="{}">讚數：{{ $store.likes }}</div>   <!-- 另一個 scope 也同步 -->
</div>
```

**含方法的較大 store 請寫在獨立 `.js` 模組**（不要塞進 HTML 屬性），用 `<link rel="store">` 載入——框架會在綁定前把 default export 併入 `$store`，方法內的 `this` 即指向 `$store`：

```js
// store.js
export default {
  tasks: [],
  filter: { q: '' },
  visible(c) { return this.tasks.filter(t => t.column === c && t.title.includes(this.filter.q)); },
};
```
```html
<link rel="store" href="./store.js" />
<!-- 樣板：{{ $store.visible('todo') }} -->
```

## 樣板指令

| 指令 | 說明 | 範例 |
|------|------|------|
| `m-data` | 就地宣告響應式 scope（含資料與方法），自動啟動 | `<div m-data="{ n: 0 }">` |
| `m-let` | 就地宣告區域別名（保持響應式），避免重複長運算式 | `<div m-let="task = $store.taskById($route.params.id)">` |
| `m-persist` | 搭配 `m-data`，狀態存 localStorage、重整還原 | `m-data="{n:0}" m-persist="key"` |
| `m-store` | 宣告式初始化全域共享狀態 `$store` | `<div m-store="{ likes: 0 }">` |
| `m-if` / `m-else` | 條件渲染（加入 / 移除 DOM） | `<p m-if="ok">…</p><p m-else>…</p>` |
| `{{ expr }}` | 文字插值（可用 `$store`） | `{{ user.name }}`、`{{ $store.likes }}` |
| `m-model` | **雙向綁定**（input/textarea/select/checkbox/radio/number）；修飾子 `.debounce[.ms]`（停手才寫回，預設 300ms）、`.lazy`（改 `change` 失焦才更新） | `<input m-model.debounce.500="q">` |
| `m-text` / `m-html` | 設定 textContent / innerHTML | `<span m-text="msg">` |
| `m-show` | 顯示/隱藏 | `<p m-show="open">` |
| `m-for` / `m-key` | 列表渲染（加 `m-key` 啟用 keyed diff） | `<li m-for="u in list" m-key="u.id">` |
| `m-fetch`/`m-get`/`m-post`/… | 宣告式請求；`m-into` 寫入變數、`m-then` 後續、`m-body` 內容、`m-poll="ms"` 輪詢 | `<form m-post="/api/u" m-then="list.push($e)">` |
| `m-link` / `m-route` | 前端路由導航 / 條件渲染（`:param`→`$route.params`） | `<a m-link="/x">`、`<div m-route="/x/:id">` |
| `m-ref` | 把 DOM 元素存進 `$refs` | `<input m-ref="box">` → `$refs.box.focus()` |
| `m-drag` / `m-drop` | 拖放（`$item` = 被拖 payload） | `<li m-drag="t">`、`<ul m-drop="move($item,'done')">` |
| `<slot>` | 組件內容投影（具名 / 預設 / fallback） | `<slot name="title">`、`<slot>` |
| `:attr` / `m-bind:attr` | 屬性綁定（`:class` 支援物件語法） | `:class="{ active: on }"` |
| `@event` / `m-on:event` | 事件綁定（`$e` 為原生事件） | `<button @click="save()">` |

## API

| 函式 | 用途 |
|------|------|
| `define(tag, url)` | 載入單檔組件並定義成自訂元素 |
| `start(root?)` | 載入 `<link rel="store">` / `<link rel="component">`、初始化 `[m-store]`，再綁定 `[m-data]` 整份子樹（模組載入時自動執行一次） |
| `component(tag, opts)` | 以選項物件直接定義組件（`define` 底層用它） |
| `store` / `route` | 全域共享狀態 / 路由狀態（樣板裡為 `$store` / `$route`） |
| `reactive` / `effect` / `computed` | 響應式原語 |
| `nextTick(fn?)` | 等本輪批次更新刷完；改狀態後要讀新 DOM 時 `await nextTick()` |
| `morph(el, html)` | 把 `el` 的內容就地差異更新成 `html`（保留焦點/輸入/捲動） |
| `http` | 全域請求設定物件（`baseURL` / `credentials` / `headers`） |
| `beforeEach(fn)` | 註冊路由守衛（回字串重導、`false` 擋下） |

> **更新是批次的**：同一輪同步變更裡，狀態改幾次，DOM 都只在隨後的 microtask 重繪一次（去重）。所以改完狀態若要立刻讀新 DOM（量尺寸、移焦點…），要 `await nextTick()`。computed 例外——它惰性求值，讀取永遠是最新。

## 壓測範例：MiniBoard 看板 SPA

`app/` 是一個刻意做複雜的 Kanban 看板，用來壓測框架極限。`node server.mjs` 後開 `http://localhost:5173/app/`。

**結構**：`app/index.html` 只負責版面；共享狀態與方法寫在 `app/store.js`（用 `<link rel="store">` 載入）；畫面拆成幾個「區塊」組件（單檔 HTML，放 `app/components/`）：

```
app/index.html              版面（<link rel="store"> + 組件 + 路由 + m-fetch）
app/store.js                $store：tasks/filter/theme + visible/move… 方法
app/components/
  ├── app-header.html        導航 / 搜尋 / 篩選 / 主題 / 新增
  ├── board-view.html        三欄看板（拖放）
  ├── task-card.html         單張卡片（用 :task 響應式 prop 接收任務）
  ├── stats-view.html        統計
  ├── task-edit.html         任務編輯（/task/:id）
  └── task-modal.html        新增對話框（內含 x-modal）
```

> 兩種共享資料的方式都用上了：**`:prop`** 做父→子單向傳值（`board-view` 把任務傳給 `task-card`）；**`$store`** 做 app 層級的跨組件共享狀態（filter/theme + visible/move 等方法）。

它同時用到：

- 多路由含參數（`/`、`/stats`、`/task/:id`）+ base path（`<base href="/app/">`）+ SPA fallback
- GET 載入、POST 新增、PUT 移動/編輯、DELETE 刪除（`m-fetch`/`m-post`/`m-put`/`m-delete` + `m-body` + `m-then`）
- 三欄之間**拖曳**移動任務（`m-drag`/`m-drop` + keyed `m-for`）、即時搜尋/優先篩選、computed 統計
- slot 組件 `<x-modal>`（新增任務對話框）、表單驗證、`m-ref`、主題切換 + `m-persist`、`$store` 放瞬時狀態

> 壓測中發現並修掉一個真 bug：`:class` 之前會**覆蓋**靜態 `class`（`class="task" :class="'pri-'+p"` 會掉 `task`）。已改為**合併**靜態與動態 class。

## 範例

`node server.mjs` 後開 `http://localhost:5173`，見 `index.html`：組件互相 import（`x-panel` → `x-counter`）、單檔組件裡的雙向綁定與列表（`x-todo`）。組件檔在 `components/`。

## 離線單檔（build.mjs）

`node build.mjs [輸入.html]` 把整棵組件樹內聯成單一 `X.standalone.html`，`file://` 雙擊即開、零 server：

- 每個組件內聯成 `<template id="tag">`（`define` 優先取用內聯、免 fetch）；`<link rel="store">` 內聯成 `<script type="mycel/store">`。
- 路由自動切成 hash 模式（`#/path`），與檔案路徑無關，放任意子路徑都能跑。
- 打 `/api` 的頁面仍需後端——用 http 提供 standalone 檔即可正常。
- standalone 是**產物**：改了 `mycel.js` 或組件檔要重跑 build 才會同步。

## 組件樣式（自動 scope）

組件的 `<style>` 會在定義時**自動以 tag 名前綴**做 scope（注入 `<head>` 一次），所以選擇器直接寫相對的就好，不用每行重複 tag 名。用 `:host` 指元素本身：

```html
<!-- task-card.html -->
<style>
  :host { display: block; }          /* → task-card { } */
  .task { cursor: grab; }            /* → task-card .task { } */
  .task.pri-high { border-color: red; }
</style>
```

支援 `@media` / `@supports` / `@container` / `@layer`（遞迴 scope）；`@keyframes` / `@font-face` 原樣保留。

## 限制（刻意保持極簡）

- `m-for` 預設整列重建；大型 / 可編輯清單請加 `m-key` 啟用 keyed diff。
- 無 Shadow DOM 真隔離；組件 `<style>` 用 tag 前綴 scope（自動），非完全封裝。
- 路由為簡易版（`pushState` / hash 自動切換 + 比對），有守衛（`beforeEach`）但無巢狀路由 / 過場。
- 表達式以 `new Function` 求值（依字串快取編譯結果），請勿放入不可信內容。
- slot 投影的內容綁定於外層 scope（非組件內部 scope）；組件需在初始 HTML 中就存在才會被外層 walk 綁定。
