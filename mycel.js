// mycel.js — 極簡 data-driven 前端框架（單檔 HTML 組件）
// 一個 .html 檔 = 一個組件，可互相 import。內含：
//   Proxy 響應式 + 樣板指令（含雙向綁定）+ Web Components 簡化層 + 組件載入器
// 無依賴、無建置步驟。

// ---------------------------------------------------------------------------
// 1) 響應式系統 (reactivity)
// ---------------------------------------------------------------------------
let activeEffect = null;
const effectStack = [];
const targetMap = new WeakMap(); // target -> (key -> Set<effect>)

function track(target, key) {
  if (!activeEffect) return;
  let deps = targetMap.get(target);
  if (!deps) targetMap.set(target, (deps = new Map()));
  let dep = deps.get(key);
  if (!dep) deps.set(key, (dep = new Set()));
  dep.add(activeEffect);
  activeEffect.deps.push(dep);
}

function trigger(target, key) {
  const deps = targetMap.get(target);
  if (!deps) return;
  const dep = deps.get(key);
  if (!dep) return;
  [...dep].forEach((eff) => {
    if (eff === activeEffect) return;
    if (eff.scheduler) eff.scheduler(); // computed 等：自訂排程（標記髒、通知下游）
    else queueEffect(eff); // 批次：本輪去重，microtask 才真正重跑
  });
}

// 批次排程：一輪同步變更內，同一 effect 只在 microtask flush 時重跑一次（去重）。
// 避免「一次動作改多個狀態」觸發多次 re-render（例如 swap 改兩個 index → 只 diff 一次）。
const queue = new Set();
let scheduled = false;
const resolved = Promise.resolve();
function queueEffect(eff) {
  queue.add(eff);
  if (!scheduled) {
    scheduled = true;
    resolved.then(flush);
  }
}
function flush() {
  let guard = 0;
  for (const eff of queue) {
    queue.delete(eff);
    // 個別 effect 的例外不可中斷 flush：否則 scheduled 卡在 true，之後所有更新永久死掉
    if (!eff.stopped) {
      try {
        eff.run();
      } catch (err) {
        console.error('[mycel] effect 執行錯誤:', err);
      }
    }
    // ponytail: 上限止血，循環更新不會無限掛住（正常 app 遠不及此）
    if (++guard > 100000) {
      console.error('[mycel] effect 排程超過上限，疑似循環更新');
      break;
    }
  }
  queue.clear();
  scheduled = false;
}
// nextTick：等本輪 DOM 更新刷完。改了狀態後若要立刻讀新 DOM，await nextTick()。
// 雙段 microtask 確保已排程的 flush 必定先於回呼執行。
export function nextTick(fn) {
  return resolved.then().then(fn);
}

function cleanup(eff) {
  eff.deps.forEach((dep) => dep.delete(eff));
  eff.deps.length = 0;
}

// reactive(obj)：回傳深層響應式 Proxy
// 用 WeakMap 快取，確保同一物件永遠回傳同一個 proxy（身份穩定，indexOf / === 才正確）
const proxyCache = new WeakMap();
const RAW = Symbol('mycel.raw'); // 讀此 key 會回傳 proxy 背後的原始物件；也用來辨識「已是自家 proxy」
export function reactive(obj) {
  if (typeof obj !== 'object' || obj === null) return obj;
  if (obj[RAW]) return obj; // 已是自家 proxy → 原樣回傳，避免 proxy-of-proxy（identity 才穩定）
  if (proxyCache.has(obj)) return proxyCache.get(obj);
  const proxy = new Proxy(obj, {
    get(t, k, r) {
      if (k === RAW) return t;
      const res = Reflect.get(t, k, r);
      track(t, k);
      // 不包裝 DOM 節點（如 m-ref 存的元素），否則 this 綁定會失效
      const isNode = typeof Node !== 'undefined' && res instanceof Node;
      return typeof res === 'object' && res !== null && !isNode ? reactive(res) : res;
    },
    set(t, k, v, r) {
      const old = t[k];
      const res = Reflect.set(t, k, v, r);
      if (old !== v || k === 'length') trigger(t, k);
      return res;
    },
    deleteProperty(t, k) {
      const had = k in t;
      const res = Reflect.deleteProperty(t, k);
      if (had) trigger(t, k);
      return res;
    },
  });
  proxyCache.set(obj, proxy);
  return proxy;
}

// 全域共享狀態：任何組件 / m-data 的樣板都能用 $store 讀寫（跨組件共享）
export const store = reactive({});

// 全域路由狀態：樣板可用 $route.path / $route.params
// 支援 base path：頁面放 <base href="/app/"> 時，路由比對會以去掉 base 後的路徑進行
const BASE = (() => {
  if (typeof document === 'undefined') return '';
  const b = document.querySelector('base');
  return b ? (b.getAttribute('href') || '').replace(/\/+$/, '') : '';
})();
const stripBase = (p) => (BASE && p.startsWith(BASE) ? p.slice(BASE.length) || '/' : p);

// hash 路由（#/path）啟用時機：
//   1) file://（origin=null，pushState 被禁、pathname 是檔案路徑比不到 "/"）
//   2) window.__MYCEL_HASH（build 的單檔產物會設此旗標——它可能被放在任意子路徑下
//      如 /app/index.standalone.html，pathname 路由會失準，hash 與路徑無關才穩）
// 其餘（一般 http(s) 多頁）維持 pushState。同一份 mycel，零設定自動切換。
const HASH =
  typeof location !== 'undefined' &&
  (location.protocol === 'file:' || (typeof window !== 'undefined' && window.__MYCEL_HASH));
const readLocation = () =>
  HASH ? location.hash.slice(1) || '/' : stripBase(location.pathname);

export const route = reactive({
  path: typeof location !== 'undefined' ? readLocation() : '/',
  params: {},
});
// 路由守衛：beforeEach(fn) 註冊；fn(to, from) 回傳字串→重導、回傳 false→擋下、其它→放行。
// 注意：這是 UX 層級的導航控制，不是安全機制——真正的授權必須由伺服器拒絕未授權的 API 請求。
const guards = [];
export function beforeEach(fn) {
  guards.push(fn);
}
function applyGuards(to, from) {
  for (const g of guards) {
    const r = g(to, from);
    if (r === false) return null; // 擋下
    if (typeof r === 'string' && r !== to) return r; // 重導
  }
  return to;
}
let guardedNav = false; // navigate() 已跑過守衛 → 其觸發的 hashchange 不再跑一次
function navigate(to, depth = 0) {
  const next = applyGuards(to, route.path);
  if (next == null) return; // 被守衛擋下
  if (next !== to) {
    // ponytail: 重導上限 10 層；超過代表 guard 設定成環，印錯誤止血而非無限遞迴
    if (depth > 10) return console.error('[mycel] 路由守衛重導迴圈:', to);
    return navigate(next, depth + 1);
  }
  if (HASH) {
    // 設 hash 會觸發 hashchange → onNav 更新 route.path；hash 沒變時直接同步。
    // 守衛已在本函式跑過，掛旗標讓 hashchange handler 跳過，避免執行兩次。
    if ((location.hash.slice(1) || '/') === to) route.path = to;
    else {
      guardedNav = true;
      location.hash = to;
    }
  } else {
    history.pushState({}, '', BASE + to);
    route.path = to;
  }
}
// popstate（pushState 模式）/ hashchange（file:// 模式）共用同一處理：讀位置、過守衛、更新 route
if (typeof window !== 'undefined') {
  window.addEventListener(HASH ? 'hashchange' : 'popstate', () => {
    const to = readLocation();
    if (guardedNav) {
      guardedNav = false;
      route.path = to;
      return;
    }
    const next = applyGuards(to, route.path);
    if (typeof next === 'string' && next !== to) navigate(next); // 觸發重導
    else route.path = to; // 即使被擋下也照常顯示，瀏覽器返回鍵不該被困住
  });
}

// effect scope：收集在其下建立的 effect 與子 scope，形成樹。
// 移除 DOM 子樹（m-for 區塊 / m-if / m-route 切換 / 組件卸載）時 stopScope 一次清掉，
// 從 dep set 退訂並把 run 改成 noop，避免死 effect 累積（洩漏 + 對脫離節點空轉）。
const noop = () => {};
let activeScope = null;
function makeScope(parent = activeScope) {
  const s = { effects: [], children: [], parent, idx: -1 };
  if (parent) {
    s.idx = parent.children.length;
    parent.children.push(s);
  }
  return s;
}
// 從父 children 以 swap-pop 移除（O(1)）：大量 m-for 區塊清除時不再是 O(n²)。
function detach(s) {
  const sibs = s.parent && s.parent.children;
  if (!sibs || s.idx < 0) return;
  const last = sibs.pop();
  if (last !== s) {
    sibs[s.idx] = last;
    last.idx = s.idx;
  }
  s.idx = -1;
}
function withScope(scope, fn) {
  const prev = activeScope;
  activeScope = scope;
  try {
    return fn();
  } finally {
    activeScope = prev;
  }
}
function stop(e) {
  if (e.stopped) return;
  e.stopped = true;
  cleanup(e); // 從所有 dep set 移除
  e.run = noop; // 即使仍被殘留引用也不再執行
}
function stopScope(s, fromParent) {
  s.effects.forEach(stop);
  s.children.forEach((c) => stopScope(c, true)); // 遞迴拆子；fromParent=true 跳過 detach
  s.effects.length = s.children.length = 0;
  if (!fromParent) detach(s); // 只有頂層才從父移除，整批拆解 O(n) 而非 O(n²)
}

// effect(fn, opts)：fn 內讀到的響應式資料變動時自動重新執行。
// opts.lazy：建立時不立即執行。opts.scheduler：依賴變動時改呼叫此函式（而非直接 run）。
export function effect(fn, opts = {}) {
  const e = {
    deps: [],
    stopped: false,
    scheduler: opts.scheduler,
    run() {
      cleanup(e);
      try {
        effectStack.push(e);
        activeEffect = e;
        return fn();
      } finally {
        effectStack.pop();
        activeEffect = effectStack[effectStack.length - 1] || null;
      }
    },
  };
  if (activeScope) activeScope.effects.push(e); // 登記到當前 scope，移除子樹時一併停掉
  if (!opts.lazy) e.run();
  return e;
}

// computed(getter)：惰性快取的衍生值。只在被讀取且依賴已變動（髒）時才重算。
export function computed(getter) {
  const box = {};
  let value;
  let dirty = true; // 尚未計算
  const runner = effect(getter, {
    lazy: true,
    scheduler() {
      if (!dirty) {
        dirty = true;
        trigger(box, 'value'); // 通知讀過此 computed 的下游 effect
      }
    },
  });
  return {
    get value() {
      if (dirty) {
        value = runner.run(); // 重新求值並收集依賴
        dirty = false;
      }
      track(box, 'value'); // 讓目前的 effect 訂閱此 computed
      return value;
    },
  };
}

// ---------------------------------------------------------------------------
// 2) 樣板綁定 (template directives)
//    {{ expr }}            文字插值
//    m-text="expr"         textContent
//    m-html="expr"         innerHTML
//    m-show="expr"         顯示/隱藏
//    m-model="key"         雙向綁定（input/textarea/select/checkbox/radio）
//    :attr="expr"          屬性綁定（亦寫作 m-bind:attr；:class 支援物件語法）
//    @event="handler"      事件綁定（亦寫作 m-on:event；$e 為原生事件）
//    m-for="(item,i) in list" 列表渲染
// ---------------------------------------------------------------------------
// 編譯快取：同一段運算式 / 陳述式只 new Function 一次。
// app 的 distinct 樣板字串有限，Map 大小有界，不需淘汰。
const exprCache = new Map();
const stmtCache = new Map();

function evaluate(expr, scope) {
  try {
    let fn = exprCache.get(expr);
    if (!fn)
      exprCache.set(expr, (fn = new Function('$s', '$store', '$route', `with($s){ return (${expr}) }`)));
    return fn(scope, store, route);
  } catch (err) {
    console.error(`[mycel] 表達式錯誤: "${expr}"`, err);
    return undefined;
  }
}

function runStatement(code, scope, extra = {}) {
  try {
    let fn = stmtCache.get(code);
    if (!fn)
      stmtCache.set(code, (fn = new Function('$s', '$e', '$store', '$route', '$item', `with($s){ ${code} }`)));
    return fn(scope, extra.$event, store, route, extra.$item);
  } catch (err) {
    console.error(`[mycel] 陳述式錯誤: "${code}"`, err);
  }
}

// 拖曳：被拖元素的 payload（m-drag 求值結果），由 m-drop 以 $item 取用
let dragPayload = null;

const INTERP = /\{\{([^}]+)\}\}/g;

// 找出 m-let 宣告中分隔「樣式 = 運算式」的那個 = （位於括號外、且非 == => <= >= != 的一部分）
function findAssign(s) {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '{' || c === '[' || c === '(') depth++;
    else if (c === '}' || c === ']' || c === ')') depth--;
    else if (c === '=' && depth === 0) {
      const prev = s[i - 1];
      const next = s[i + 1];
      if (next === '=' || next === '>' || prev === '=' || prev === '!' || prev === '<' || prev === '>') continue;
      return i;
    }
  }
  return -1;
}

// 把一個 DOM 子樹依 scope 綁定起來
function bind(root, scope) {
  walk(root, scope);
}

function walk(node, scope) {
  // 文字節點插值
  if (node.nodeType === 3) {
    const raw = node.textContent;
    if (INTERP.test(raw)) {
      INTERP.lastIndex = 0;
      effect(() => {
        node.textContent = raw.replace(INTERP, (_, ex) => {
          const v = evaluate(ex.trim(), scope);
          return v == null ? '' : v;
        });
      });
    }
    return;
  }
  if (node.nodeType !== 1) return; // 只處理元素
  if (node._mycelHandled) return; // m-else 已被對應的 m-if 接管
  const tag = node.tagName;
  if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEMPLATE') return; // 不處理這些內容

  // m-store：宣告式初始化全域共享狀態（只填入尚未存在的鍵，避免重掛時覆蓋）
  if (node.hasAttribute('m-store')) {
    const obj = evaluate(node.getAttribute('m-store') || '{}', scope || {}) || {};
    for (const k in obj) if (!(k in store)) store[k] = obj[k];
    node.removeAttribute('m-store');
  }

  // m-data：直接在 HTML 就地宣告響應式 scope，此子樹的綁定都用它
  if (node.hasAttribute('m-data') && !node._mycelScope) {
    const obj = evaluate(node.getAttribute('m-data') || '{}', scope || {}) || {};
    // m-persist：開機時從 localStorage 還原（覆蓋預設值）
    const persistKey = node.getAttribute('m-persist');
    if (persistKey) {
      try {
        Object.assign(obj, JSON.parse(localStorage.getItem(persistKey) || '{}'));
      } catch {}
      node.removeAttribute('m-persist');
    }
    const local = reactive(obj);
    local.$refs = {}; // m-ref 收集處
    // 把物件裡的方法 this 綁到 local，讓 inc(){ this.count++ } 能運作
    for (const k in obj) if (typeof obj[k] === 'function') local[k] = obj[k].bind(local);
    node._mycelScope = local;
    node.removeAttribute('m-data');
    scope = local; // 之後此元素與其子節點都用新 scope
    // m-persist：狀態變動時寫回 localStorage（方法除外）
    if (persistKey) {
      effect(() => {
        const out = {};
        for (const k in local) if (typeof local[k] !== 'function') out[k] = local[k];
        try {
          localStorage.setItem(persistKey, JSON.stringify(out));
        } catch {}
      });
    }
  }

  // m-let：就地宣告區域別名（避免重複長運算式），保持響應式。可用 ; 分隔多個。
  //   m-let="task = $store.taskById($route.params.id)"
  //   m-let="{ tasks, cols } = $store"          物件解構（支援 { a: 別名 }）
  //   m-let="[first, second] = items"           陣列解構
  if (node.hasAttribute('m-let')) {
    const child = Object.create(scope);
    const parent = scope;
    // 別名一律用 getter：每次讀取都重新求值 → 保持響應式
    const def = (name, getter) =>
      Object.defineProperty(child, name, { get: getter, configurable: true, enumerable: true });

    node.getAttribute('m-let').split(';').forEach((decl) => {
      const sep = findAssign(decl);
      if (sep < 0) return;
      const lhs = decl.slice(0, sep).trim();
      const rhs = decl.slice(sep + 1).trim();
      if (lhs[0] === '{') {
        // 物件解構：{ a, b: alias } = expr
        lhs.slice(1, -1).split(',').forEach((part) => {
          const [key, alias] = part.split(':').map((s) => s.trim());
          if (key) def(alias || key, () => evaluate(rhs, parent)?.[key]);
        });
      } else if (lhs[0] === '[') {
        // 陣列解構：[a, b] = expr
        lhs.slice(1, -1).split(',').forEach((nm, i) => {
          const name = nm.trim();
          if (name) def(name, () => evaluate(rhs, parent)?.[i]);
        });
      } else {
        // 單一別名：name = expr
        def(lhs, () => evaluate(rhs, parent));
      }
    });
    node.removeAttribute('m-let');
    scope = child;
  }

  // m-if / m-else：真正的條件渲染（加入 / 移除 DOM）
  if (node.hasAttribute('m-if')) {
    bindIf(node, scope);
    return;
  }

  // m-route：路由比對成功才渲染（路由參數寫進 $route.params）
  if (node.hasAttribute('m-route')) {
    bindRoute(node, scope);
    return;
  }

  // m-for 需在處理其它指令前接管整個節點
  const forExpr = node.getAttribute && node.getAttribute('m-for');
  if (forExpr) {
    bindFor(node, scope, forExpr);
    return;
  }

  // m-html 的內容是資料、不是樣板：綁定後不得遞迴子節點（否則注入的 {{ }} / @click
  // 會被求值執行，且僅首次如此、之後更新不會——行為不一致又是注入面）
  const isHtml = node.hasAttribute('m-html');
  bindElement(node, scope);
  if (isHtml) return;

  // 遞迴子節點（複製成陣列，避免動態改動干擾）
  [...node.childNodes].forEach((c) => walk(c, scope));
}

const REQ_METHODS = {
  'm-fetch': 'GET',
  'm-get': 'GET',
  'm-post': 'POST',
  'm-put': 'PUT',
  'm-patch': 'PATCH',
  'm-delete': 'DELETE',
};

function bindElement(el, scope) {
  // 宣告式請求：m-fetch/m-get/m-post/m-put/m-patch/m-delete（先於其它指令設定）
  if (!el._mycelReq) {
    for (const a in REQ_METHODS) {
      if (el.hasAttribute(a)) {
        el._mycelReq = true;
        setupRequest(el, scope, REQ_METHODS[a], el.getAttribute(a));
        break;
      }
    }
  }

  // m-link：宣告式前端導航（不重新整理）；URL 可含 {{ }} 插值（綁定時解析一次）
  if (el.hasAttribute('m-link')) {
    const raw = el.getAttribute('m-link');
    const to = raw.replace(INTERP, (_, ex) => {
      const v = evaluate(ex.trim(), scope);
      return v == null ? '' : v;
    });
    if (el.tagName === 'A') el.setAttribute('href', to);
    el.addEventListener('click', (e) => {
      e.preventDefault();
      navigate(to);
    });
    el.removeAttribute('m-link');
  }

  // m-drag：讓元素可拖曳，拖曳時把 expr 求值結果記成 payload
  if (el.hasAttribute('m-drag')) {
    const expr = el.getAttribute('m-drag');
    el.setAttribute('draggable', 'true');
    el.addEventListener('dragstart', (e) => {
      dragPayload = evaluate(expr, scope);
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/plain', ''); } catch {}
      el.classList.add('m-dragging');
    });
    el.addEventListener('dragend', () => el.classList.remove('m-dragging'));
    el.removeAttribute('m-drag');
  }

  // m-drop：放置區，放下時執行陳述式（$item = 被拖的 payload）
  if (el.hasAttribute('m-drop')) {
    const stmt = el.getAttribute('m-drop');
    el.addEventListener('dragover', (e) => {
      e.preventDefault();
      el.classList.add('m-dragover');
    });
    el.addEventListener('dragleave', () => el.classList.remove('m-dragover'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      el.classList.remove('m-dragover');
      runStatement(stmt, scope, { $event: e, $item: dragPayload });
    });
    el.removeAttribute('m-drop');
  }

  const toRemove = []; // 處理完要移除的指令屬性
  for (const attr of [...el.attributes]) {
    const name = attr.name;
    const value = attr.value;

    // 事件：@click 或 m-on:click，支援修飾子 @submit.prevent、@keyup.enter …
    const evMatch = name.startsWith('@')
      ? name.slice(1)
      : name.startsWith('m-on:')
      ? name.slice(5)
      : null;
    if (evMatch) {
      const [evName, ...mods] = evMatch.split('.');
      el.addEventListener(evName, ($event) => {
        if (mods.includes('prevent')) $event.preventDefault();
        if (mods.includes('stop')) $event.stopPropagation();
        if (mods.includes('self') && $event.target !== el) return;
        if (mods.includes('enter') && $event.key !== 'Enter') return;
        if (mods.includes('escape') && $event.key !== 'Escape') return;
        runStatement(value, scope, { $event });
      });
      toRemove.push(name);
      continue;
    }

    // 屬性綁定：:href 或 m-bind:href
    const bindMatch = name.startsWith(':')
      ? name.slice(1)
      : name.startsWith('m-bind:')
      ? name.slice(7)
      : null;
    if (bindMatch === 'class') {
      // :class 與靜態 class 合併（不覆蓋）；支援字串或 { name: bool } 物件語法
      const base = (el.getAttribute('class') || '').trim();
      effect(() => {
        const v = evaluate(value, scope);
        let dyn = '';
        if (v && typeof v === 'object') dyn = Object.keys(v).filter((k) => v[k]).join(' ');
        else if (v) dyn = String(v);
        el.setAttribute('class', base && dyn ? base + ' ' + dyn : base || dyn);
      });
      toRemove.push(name);
      continue;
    }
    if (bindMatch) {
      // 自訂元素（標籤含「-」）的非 class/style 綁定 → 視為傳給子組件的「響應式 prop」，
      // 而非設 DOM 屬性。可傳物件/陣列/函式，且父層值變動時子組件會更新。
      if (el.tagName.includes('-') && bindMatch !== 'style') {
        (el._mycelProps || (el._mycelProps = [])).push({
          name: bindMatch,
          get: () => evaluate(value, scope),
        });
        toRemove.push(name);
        continue;
      }
      effect(() => {
        const v = evaluate(value, scope);
        if (v === false || v == null) el.removeAttribute(bindMatch);
        else el.setAttribute(bindMatch, v === true ? '' : v);
      });
      toRemove.push(name);
      continue;
    }

    // m-model（含修飾子 .lazy / .debounce[.ms]）→ 名稱會帶點，無法用 switch 完全比對
    if (name === 'm-model' || name.startsWith('m-model.')) {
      bindModel(el, scope, value, name.split('.').slice(1));
      toRemove.push(name);
      continue;
    }

    switch (name) {
      case 'm-text':
        effect(() => {
          const v = evaluate(value, scope);
          el.textContent = v == null ? '' : v;
        });
        toRemove.push(name);
        break;
      case 'm-html':
        effect(() => (el.innerHTML = evaluate(value, scope) ?? ''));
        toRemove.push(name);
        break;
      case 'm-show':
        effect(() => (el.style.display = evaluate(value, scope) ? '' : 'none'));
        toRemove.push(name);
        break;
      case 'm-ref':
        // 把元素存進 scope.$refs[value]，供方法 / 樣板以 $refs.xxx 取用
        (scope.$refs || (scope.$refs = {}))[value] = el;
        toRemove.push(name);
        break;
    }
  }
  toRemove.forEach((n) => el.removeAttribute(n));
}

// 雙向綁定。修飾子（寫成 m-model.lazy / m-model.debounce / m-model.debounce.500）：
//   .lazy             改用 change 事件（失焦 / enter 才更新），而非即時 input
//   .debounce[.ms]    連續輸入只在停手後寫回一次（預設 300ms），即時搜尋少打幾次 API
function bindModel(el, scope, key, mods = []) {
  const type = el.type;
  const isCheckbox = type === 'checkbox';
  const isRadio = type === 'radio';
  const event = mods.includes('lazy') || isCheckbox || isRadio ? 'change' : 'input';

  // data -> view
  effect(() => {
    const v = evaluate(key, scope);
    if (isCheckbox) el.checked = !!v;
    else if (isRadio) el.checked = el.value === v;
    else if (el.value !== v) el.value = v == null ? '' : v;
  });

  const di = mods.indexOf('debounce');
  const wait = di >= 0 ? +mods[di + 1] || 300 : 0;
  let timer;

  // view -> data
  el.addEventListener(event, () => {
    let v;
    if (isCheckbox) v = el.checked;
    else if (isRadio) v = el.value;
    else if (type === 'number' || type === 'range') v = el.valueAsNumber;
    else v = el.value;
    const commit = () => runStatement(`${key} = $e`, scope, { $event: v });
    if (!wait) return commit();
    clearTimeout(timer);
    timer = setTimeout(commit, wait);
  });
}

// 最小 DOM morph：伺服器回傳新 HTML 時就地差異更新（不整塊換掉），保留焦點 / 輸入值 /
// 捲動 / 既有事件。供 m-fetch / m-poll 的「HTML over the wire」用（Livewire 的手感）。
// ponytail: 純位置比對、不做 key 重排；適合「重 render 同結構」的情境（輪詢、伺服器片段）。
//           結構大幅變動時退化為逐節點替換，仍正確、只是非最省。要 key 重排再升級到 morphdom。
export function morph(from, html) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  morphChildren(from, tpl.content);
}

function morphChildren(parent, next) {
  const olds = [...parent.childNodes];
  const news = [...next.childNodes];
  for (let i = 0; i < Math.max(olds.length, news.length); i++) {
    const a = olds[i];
    const b = news[i];
    if (!b) a.remove(); // 舊的多 → 刪
    else if (!a) parent.appendChild(b); // 新的多 → 補（b 由 next 搬入）
    else morphNode(a, b);
  }
}

function morphNode(a, b) {
  if (a.nodeType !== b.nodeType || a.nodeName !== b.nodeName) return void a.replaceWith(b);
  if (a.nodeType === 3) {
    if (a.textContent !== b.textContent) a.textContent = b.textContent;
    return;
  }
  if (a.nodeType !== 1) return;
  const editing = a === document.activeElement; // 別動使用者正在編輯的欄位
  for (const { name } of [...a.attributes]) if (!b.hasAttribute(name)) a.removeAttribute(name);
  for (const { name, value } of [...b.attributes]) {
    if (editing && name === 'value') continue;
    if (a.getAttribute(name) !== value) a.setAttribute(name, value);
  }
  // input/textarea 的 value 是 property 非 attribute，非聚焦時才同步
  if ('value' in a && !editing && b.hasAttribute('value')) a.value = b.getAttribute('value');
  morphChildren(a, b);
}

// 宣告式請求（取資料 / 寫入）：
//   m-fetch / m-get / m-post / m-put / m-patch / m-delete = "url"（url 可含 {{ }} 插值）
//   m-into="var"     把回應寫進 scope 變數（JSON 自動解析；否則為文字）
//   m-then="stmt"    成功後執行的陳述式（$e = 回應內容，例如 users.push($e)、draft=''）
//   m-body="expr"    非 GET 時送出的 JSON 內容；省略則自動序列化所在表單欄位
//   m-trigger="..."  何時送（預設：GET→load 掛載即送、form→submit、其它→click）
//   送出期間元素加上 m-loading class，可用來做 spinner。
function defaultReqTrigger(el, method) {
  if (el.tagName === 'FORM') return 'submit';
  if (method === 'GET') return 'load';
  return 'click';
}

// 全域請求設定：所有 m-fetch/m-get/m-post… 都會套用。
//   baseURL      相對 URL 的前綴（絕對 http(s):// 不受影響）
//   credentials  fetch 的 credentials（'include' 帶 cookie 做認證）
//   headers      物件，或回傳物件的函式（放 Authorization 等；
//                函式版每次請求重讀，登入後更新 token 即生效）
export const http = { baseURL: '', credentials: 'same-origin', headers: {} };

function setupRequest(el, scope, method, urlTpl) {
  const into = el.getAttribute('m-into');
  const thenCode = el.getAttribute('m-then');
  const bodyExpr = el.getAttribute('m-body');
  const trigger = el.getAttribute('m-trigger') || defaultReqTrigger(el, method);
  const pollMs = +el.getAttribute('m-poll') || 0;
  [
    'm-fetch', 'm-get', 'm-post', 'm-put', 'm-patch', 'm-delete',
    'm-into', 'm-then', 'm-body', 'm-trigger', 'm-poll',
  ].forEach((a) => el.removeAttribute(a));

  const resolveUrl = () =>
    urlTpl.replace(INTERP, (_, ex) => {
      const v = evaluate(ex.trim(), scope);
      return v == null ? '' : v;
    });

  const doReq = async (ev) => {
    if (ev && el.tagName === 'FORM') {
      ev.preventDefault();
      // 原生 HTML5 表單驗證（required / type=email / pattern / min…），零 JS
      if (typeof el.checkValidity === 'function' && !el.checkValidity()) {
        el.reportValidity();
        return;
      }
    }
    const raw = resolveUrl();
    const url = /^https?:\/\//.test(raw) ? raw : http.baseURL + raw; // 相對路徑套 baseURL
    const extra = typeof http.headers === 'function' ? http.headers() : http.headers;
    const init = { method, credentials: http.credentials, headers: { ...extra } };
    if (method !== 'GET') {
      let body;
      if (bodyExpr) body = evaluate(bodyExpr, scope);
      else {
        const form = el.tagName === 'FORM' ? el : el.closest('form');
        body = form ? Object.fromEntries(new FormData(form)) : {};
      }
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(body);
    }
    el.classList.add('m-loading');
    try {
      const res = await fetch(url, init);
      const ct = res.headers.get('content-type') || '';
      const data = ct.includes('json') ? await res.json() : await res.text();
      if (into) runStatement(`${into} = $e`, scope, { $event: data });
      if (thenCode) runStatement(thenCode, scope, { $event: data });
      // GET 無目標 → 當 HTML morph 進元素（保留焦點/輸入，適合 m-poll 重抓）
      if (!into && !thenCode && method === 'GET' && typeof data === 'string') morph(el, data);
    } catch (err) {
      console.error('[mycel] 請求失敗:', method, url, err);
    } finally {
      el.classList.remove('m-loading');
    }
  };

  if (trigger === 'load') {
    if (INTERP.test(urlTpl)) {
      INTERP.lastIndex = 0;
      effect(() => {
        resolveUrl(); // 讀取依賴以建立追蹤 → 變動時自動重送
        doReq();
      });
    } else {
      doReq();
    }
  } else {
    el.addEventListener(trigger, doReq);
  }

  // m-poll="ms"：每隔 ms 自動重送（輪詢）。元素移除即停止，避免計時器洩漏。
  // ponytail: 不在背景分頁降頻；要省流量再加 document.hidden 判斷。
  if (pollMs > 0) {
    const id = setInterval(() => (el.isConnected ? doReq() : clearInterval(id)), pollMs);
  }
}

// 路由比對：支援 /a/b 與 /a/:id（參數寫進 $route.params）
function matchRoute(pattern, path) {
  const keys = [];
  // 單趟處理：:param 換捕獲組，其餘 regex 特殊字元轉義（/a.b 的 . 不可當萬用字元）
  const rx = new RegExp(
    '^' +
      pattern.replace(/:[^/]+|[.*+?^${}()|[\]\\]/g, (m) => {
        if (m[0] === ':') {
          keys.push(m.slice(1));
          return '([^/]+)';
        }
        return '\\' + m;
      }) +
      '/?$'
  );
  const m = path.match(rx);
  if (!m) return null;
  const params = {};
  keys.forEach((k, i) => (params[k] = m[i + 1]));
  return params;
}

// 條件渲染 m-route="/path"：比對成功才渲染（類似 m-if，但比對的是 $route.path）
function bindRoute(node, scope) {
  const pattern = node.getAttribute('m-route');
  node.removeAttribute('m-route');
  const tpl = node;
  const anchor = document.createComment('m-route');
  node.replaceWith(anchor);

  const owner = activeScope; // 渲染出的 clone 之 effect 掛在此 scope 下，移除時一併停掉
  let current = null;
  let currentScope = null;
  effect(() => {
    const params = matchRoute(pattern, route.path);
    const show = !!params;
    if (show && !current) {
      route.params = params; // 提供給樣板讀取
      const clone = tpl.cloneNode(true);
      currentScope = makeScope(owner);
      withScope(currentScope, () => walk(clone, scope));
      anchor.parentNode.insertBefore(clone, anchor.nextSibling);
      current = clone;
    } else if (show && current) {
      route.params = params; // 同一路由、參數改變
    } else if (!show && current) {
      current.remove();
      stopScope(currentScope);
      current = currentScope = null;
    }
  });
}

// 條件渲染 m-if="expr"，可搭配緊鄰的 m-else
function bindIf(node, scope) {
  const expr = node.getAttribute('m-if');
  node.removeAttribute('m-if');

  // 找緊鄰的 m-else 兄弟（作為替代模板）
  let elseTpl = node.nextElementSibling;
  if (elseTpl && elseTpl.hasAttribute('m-else')) {
    elseTpl.removeAttribute('m-else');
    elseTpl._mycelHandled = true; // 避免之後被 walk 重複處理
    elseTpl.remove();
  } else {
    elseTpl = null;
  }

  const ifTpl = node;
  const anchor = document.createComment('m-if');
  node.replaceWith(anchor);

  const owner = activeScope; // 同 bindRoute：clone 內的 effect 掛在此 scope 下
  let current = null;
  let currentScope = null;
  let last;
  effect(() => {
    const show = !!evaluate(expr, scope);
    if (show === last) return; // 條件未變則不重建
    last = show;
    if (current) {
      current.remove();
      stopScope(currentScope);
      current = currentScope = null;
    }
    const tpl = show ? ifTpl : elseTpl;
    if (tpl) {
      const clone = tpl.cloneNode(true);
      currentScope = makeScope(owner);
      withScope(currentScope, () => walk(clone, scope));
      anchor.parentNode.insertBefore(clone, anchor.nextSibling);
      current = clone;
    }
  });
}

// own property 賦值：外層 m-for / m-let 可能在原型鏈留下同名 getter-only 屬性，
// 普通賦值在 strict mode（本檔是 module）會丟 TypeError → 一律用 defineProperty 蓋 own property
const defVal = (o, k, v) =>
  Object.defineProperty(o, k, { value: v, writable: true, enumerable: true, configurable: true });

// 列表渲染 m-for="item in list" / "(item, i) in list"
// 可加 m-key="item.id" 啟用 keyed diff：依 key 重用 / 移動節點，保留輸入焦點與狀態。
function bindFor(node, scope, expr) {
  const m = expr.match(/^\s*\(?\s*([\w$]+)\s*(?:,\s*([\w$]+)\s*)?\)?\s+in\s+(.+)$/);
  if (!m) return console.error(`[mycel] m-for 語法錯誤: "${expr}"`);
  const [, itemName, idxName, listExpr] = m;
  const keyExpr = node.getAttribute('m-key');
  node.removeAttribute('m-key');

  const anchor = document.createComment('m-for');
  node.replaceWith(anchor);
  node.removeAttribute('m-for');
  const tpl = node;
  const owner = activeScope; // 每個區塊的 effect 掛在此 scope 下，區塊移除時一併停掉
  let blocks = []; // [{ key?, el, scope, sc }]

  const makeBlock = (item, i) => {
    const child = Object.create(scope); // 子 scope：原 scope 為原型，覆寫迴圈變數
    let cell;
    if (keyExpr) {
      // keyed 重用時迴圈變數會被換掉：用響應式格子承載，讓「讀迴圈變數的 effect / 子組件 :prop 橋接」
      // 建立依賴，換 item 時（cell.item=…）自動重跑，子組件才不會抓到過期物件。
      cell = reactive({ item, i });
      Object.defineProperty(child, itemName, { get: () => cell.item, enumerable: true, configurable: true });
      if (idxName) Object.defineProperty(child, idxName, { get: () => cell.i, enumerable: true, configurable: true });
    } else {
      defVal(child, itemName, item); // 無 key：整列重建，迴圈變數不會被換
      if (idxName) defVal(child, idxName, i);
    }
    const el = tpl.cloneNode(true);
    const sc = makeScope(owner);
    withScope(sc, () => walk(el, child));
    return { el, scope: child, sc, cell };
  };
  const drop = (b) => {
    b.el.remove();
    stopScope(b.sc);
  };

  effect(() => {
    const list = Array.from(evaluate(listExpr, scope) || []);

    // 無 m-key：整列重建（簡單）
    if (!keyExpr) {
      blocks.forEach(drop);
      const frag = document.createDocumentFragment();
      blocks = list.map((item, i) => {
        const b = makeBlock(item, i);
        frag.appendChild(b.el);
        return b;
      });
      anchor.parentNode.insertBefore(frag, anchor);
      return;
    }

    // 有 m-key：依 key 重用 / 移動節點
    const oldByKey = new Map(blocks.map((b) => [b.key, b]));
    const probe = Object.create(scope); // 共用一個求 key 用的 scope，避免每列 new 一個
    const seen = new Set(); // ponytail: 重複 key 只警告不修（會漏 DOM）；資料端修 key 才是正解
    let reused = 0;
    const next = list.map((item, i) => {
      defVal(probe, itemName, item);
      const key = evaluate(keyExpr, probe);
      if (seen.has(key)) console.warn(`[mycel] m-for 重複 key（會導致節點洩漏）: ${key}`);
      seen.add(key);
      let b = oldByKey.get(key);
      if (b) {
        oldByKey.delete(key);
        b.cell.item = item;
        if (idxName) b.cell.i = i;
        reused++;
      } else {
        b = makeBlock(item, i);
        b.key = key;
      }
      return b;
    });
    oldByKey.forEach(drop); // 移除已消失的（並停掉其 effect）

    if (reused === 0) {
      // 全新（create / replace / clear）：整批用一個 fragment 一次插入，
      // 不對 live DOM 逐一 insertBefore（10k 列建立的主要成本）。
      if (next.length) {
        const frag = document.createDocumentFragment();
        for (const b of next) frag.appendChild(b.el);
        anchor.parentNode.insertBefore(frag, anchor);
      }
    } else {
      // 有重用：由右往左放，只搬移不在正確位置的節點（remove/swap 不動整列）。
      let ref = anchor;
      for (let i = next.length - 1; i >= 0; i--) {
        const el = next[i].el;
        if (el.nextSibling !== ref) anchor.parentNode.insertBefore(el, ref);
        ref = el;
      }
    }
    blocks = next;
  });
}

// 把 computed 選項安裝成 state 上的唯讀屬性（樣板可直接以名稱讀取）
function installComputed(state, defs) {
  for (const k in defs || {}) {
    const c = computed(defs[k].bind(state));
    Object.defineProperty(state, k, {
      get: () => c.value,
      enumerable: true,
      configurable: true,
    });
  }
}

// ---------------------------------------------------------------------------
// 3) 元件定義 (Web Components 簡化層)
// 把 light DOM 投影進模板的 <slot>：
//   <slot></slot>            預設插槽（接收沒有 slot 屬性的節點）
//   <slot name="title">      具名插槽（接收 slot="title" 的節點）
//   <slot>fallback</slot>    無對應內容時顯示 slot 內的預設內容
function applySlots(host, lightNodes) {
  const slots = host.querySelectorAll('slot');
  if (!slots.length) return; // 模板沒有 slot：忽略 light DOM
  const bucket = {};
  lightNodes.forEach((n) => {
    const name = (n.nodeType === 1 && n.getAttribute('slot')) || 'default';
    (bucket[name] || (bucket[name] = [])).push(n);
  });
  slots.forEach((slot) => {
    const projected = bucket[slot.getAttribute('name') || 'default'];
    if (projected && projected.length) slot.replaceWith(...projected);
    else slot.replaceWith(...slot.childNodes); // 保留 fallback 內容
  });
}

// 把組件的 <style> 自動加上 tag 前綴做 scope（沒有 Shadow DOM 也不外漏）。
// 組件裡只要寫 `.task { }`，會變成 `task-card .task { }`；用 `:host` 指元素本身。
// 支援 @media / @supports 等巢狀區塊（遞迴）；@keyframes / @font-face 原樣保留。
function scopeCss(css, scope) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, ''); // 去註解
  const out = [];
  let i = 0;
  const n = css.length;
  while (i < n) {
    let sel = '';
    while (i < n && css[i] !== '{' && css[i] !== '}') sel += css[i++];
    if (i >= n) break;
    if (css[i] === '}') {
      i++;
      continue;
    }
    i++; // 跳過 '{'
    let depth = 1;
    let body = '';
    while (i < n && depth > 0) {
      const ch = css[i];
      if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          i++;
          break;
        }
      }
      body += ch;
      i++;
    }
    sel = sel.trim();
    if (!sel) continue;
    if (sel[0] === '@') {
      if (/^@(media|supports|container|layer)/i.test(sel))
        out.push(sel + ' {\n' + scopeCss(body, scope) + '\n}');
      else out.push(sel + ' {' + body + '}'); // @keyframes / @font-face 等原樣
    } else {
      const scoped = sel
        .split(',')
        .map((s) => {
          s = s.trim();
          if (!s) return '';
          if (s === ':host') return scope;
          if (s.startsWith(':host(')) {
            // :host(.x):hover → tag.x:hover（去掉函式括號，否則是無效 selector）
            const end = s.indexOf(')');
            return scope + s.slice(6, end) + s.slice(end + 1);
          }
          if (s.startsWith(':host')) return scope + s.slice(5); // :host:hover 之類
          return scope + ' ' + s;
        })
        .filter(Boolean)
        .join(', ');
      out.push(scoped + ' {' + body + '}');
    }
  }
  return out.join('\n');
}

// ---------------------------------------------------------------------------
// component(tagName, {
//   template, styles,            // HTML / CSS 字串（selector 自動以 tag 做 scope）
//   data() { return {...} },      // 元件狀態（會變成響應式）
//   methods, computed,            // 可在樣板用的方法 / 衍生值
//   props: ['name'],              // 從 attribute 讀入
//   mounted(el), unmounted(el),   // 生命週期（this 指向 state）
// })
export function component(tagName, opts = {}) {
  // 樣式只在定義時注入一次到 <head>（已做 scope，不會外漏）
  if (opts.styles) {
    const style = document.createElement('style');
    style.textContent = scopeCss(opts.styles, tagName);
    (document.head || document.documentElement).appendChild(style);
  }
  customElements.define(
    tagName,
    class extends HTMLElement {
      connectedCallback() {
        if (this._mycel) return; // 避免重複初始化
        this._mycel = true;

        // 先擷取使用者寫在標籤內的內容（light DOM），供 <slot> 投影
        // （這些節點在 start() 時已用外層 scope 綁定過，這裡只搬移、不重綁）
        const lightNodes = [...this.childNodes];
        lightNodes.forEach((n) => this.removeChild(n));

        // 建立狀態
        const base = opts.data ? opts.data.call(this) : {};
        // 靜態 props：從 attribute 讀入字串
        (opts.props || []).forEach((p) => {
          if (this.hasAttribute(p)) base[p] = this.getAttribute(p);
        });
        const state = reactive(base);
        state.$refs = {}; // m-ref 收集處
        this._state = state;

        // 本組件建立的所有 effect（props 橋接 / computed / 樣板綁定 / mounted）都收進此 scope，
        // 卸載時 disconnectedCallback 一次停掉，避免洩漏。
        this._scope = makeScope(null);
        withScope(this._scope, () => {
          // 響應式 props：父層 :prop="expr" 的值（可為物件/陣列/函式）流入 state，
          // 並在父層依賴變動時自動更新（每個綁定一個 effect 做橋接）
          (this._mycelProps || []).forEach((b) => {
            effect(() => {
              state[b.name] = b.get();
            });
          });

          // methods 綁到 state，使樣板可直接呼叫
          const methods = opts.methods || {};
          for (const k in methods) state[k] = methods[k].bind(state);

          // computed 衍生值（綁定前安裝）
          installComputed(state, opts.computed);

          // 注入樣板（樣式已於定義時注入到 <head>）。先在脫離文件的 holder 內綁定＋投影，
          // 最後才接進 this：如此模板裡的自訂子元素（如掛 m-for 的 <task-card>）會等 mycel
          // 處理完 m-for/m-if（複製、換 anchor）後、隨節點接進文件時才 upgrade。若先 appendChild
          // 再 bind，已定義的自訂元素會在 walk 之前就 upgrade，搶走結構指令 → 子項渲染不出來。
          const holder = document.createElement('div');
          holder.innerHTML = opts.template || '';

          bind(holder, state); // 綁定模板（此時 slot 仍是空佔位，light DOM 尚未放入）
          applySlots(holder, lightNodes); // 把 light DOM 投影進 <slot>
          while (holder.firstChild) this.appendChild(holder.firstChild); // 綁定完才接進文件
          opts.mounted && opts.mounted.call(state, this);
        });
      }
      disconnectedCallback() {
        // keyed m-for reorder 靠 insertBefore 搬動節點，會先 disconnect 再 connect（此時
        // connectedCallback 因 _mycel 已設而早退、不重建）。若在此立即 stopScope，搬移過的
        // 組件 effect（含 :prop 橋接）會被誤殺、之後父層更新再也傳不進去。故延到 microtask，
        // 屆時仍離線才真的卸載——單純搬移到時已重新接上，跳過。
        queueMicrotask(() => {
          if (this.isConnected) return;
          opts.unmounted && opts.unmounted.call(this._state, this);
          if (this._scope) stopScope(this._scope); // 停掉本組件所有 effect
        });
      }
    }
  );
}

// ---------------------------------------------------------------------------
// 4) 單檔 HTML 組件：一個 .html 檔 = 一個組件，可互相 import
//    檔案內容：<template>…</template> <style>…</style>
//             <script>export default { data, methods, computed, props }</script>
//    用法：define('my-tag', './my-comp.html')
//      或宣告式：<link rel="component" href="./my-comp.html" as="my-tag">
//    組件檔自己也能用 <link rel="component"> import 其它組件（遞迴載入）。
// ---------------------------------------------------------------------------
const _defined = new Map(); // tag -> Promise，避免重複載入

export function define(tag, url) {
  if (_defined.has(tag)) return _defined.get(tag);
  const abs = new URL(url, location.href).href;

  const p = (async () => {
    // 內聯組件：頁面裡有 <template id="tag"> 就直接用其內容，免 fetch → 可 file:// 直接開，免 server。
    // 找不到才 fetch（需 server）。整棵組件樹都內聯時即可零 server 執行。
    const inlineEl = document.getElementById(tag);
    const inline = !!(inlineEl && inlineEl.tagName === 'TEMPLATE'); // id 撞名的非 template 元素不算內聯
    const html = inline ? inlineEl.innerHTML : await (await fetch(abs)).text();
    const doc = new DOMParser().parseFromString(html, 'text/html');

    // 組件檔內若再 import 其它組件，遞迴載入（href 相對於此組件檔）
    doc.querySelectorAll('link[rel="component"]').forEach((l) => {
      const t = l.getAttribute('as');
      const href = l.getAttribute('href');
      if (t && href) define(t, new URL(href, abs).href);
    });

    const tpl = doc.querySelector('template');
    const styleEl = doc.querySelector('style');
    const scriptEl = doc.querySelector('script');

    let opts = {};
    const code = scriptEl && scriptEl.textContent.trim();
    if (code && inline) {
      // 內聯（file://）：blob module import 在 file:// 是 opaque origin 會被擋，
      // 改用 new Function 直接取 default（腳本形如 export default {…} → return {…}）。
      // 不支援 top-level import，但內聯組件用不到。
      opts = new Function(code.replace(/export\s+default/, 'return')) () || {};
    } else if (code) {
      // fetch（server）：走 blob module import，保留完整 ES module 語意
      const blobUrl = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
      try {
        opts = (await import(blobUrl)).default || {};
      } finally {
        URL.revokeObjectURL(blobUrl);
      }
    }

    component(tag, {
      ...opts,
      template: tpl ? tpl.innerHTML : opts.template || '',
      styles: opts.styles || (styleEl ? styleEl.textContent : ''),
    });
  })();

  _defined.set(tag, p);
  return p;
}

// ---------------------------------------------------------------------------
// 5) 自動啟動：載入 store / 組件、初始化 $store、綁定整份文件
// ---------------------------------------------------------------------------
// 複雜的共享狀態建議寫在獨立 .js 檔（default export 一個物件），用
//   <link rel="store" href="./store.js">
// 載入後會合併進 $store；方法內的 this 即指向 $store。
export async function start(root = document) {
  // 先載入 store（在綁定前完成，確保 $store 的資料與方法都就緒）。
  // 優先用內聯 store（build 內聯成 <script type="mycel/store">，file:// 可用，免 module import）；
  // 否則 import 外部模組（需 server）。內聯腳本形如 export default {…} → 轉 return 後求值。
  const inlineStore = root.querySelector('script[type="mycel/store"]');
  const storeLink = root.querySelector('link[rel="store"]');
  if (inlineStore && inlineStore.textContent.trim()) {
    try {
      Object.assign(store, new Function(inlineStore.textContent.replace(/export\s+default/, 'return'))() || {});
    } catch (err) {
      console.error('[mycel] 內聯 store 求值失敗:', err);
    }
  } else if (storeLink && storeLink.getAttribute('href')) {
    try {
      const mod = await import(new URL(storeLink.getAttribute('href'), location.href).href);
      Object.assign(store, mod.default || {});
    } catch (err) {
      console.error('[mycel] store 載入失敗:', err);
    }
  }
  // 宣告式組件載入
  root.querySelectorAll('link[rel="component"]').forEach((l) => {
    const tag = l.getAttribute('as');
    const href = l.getAttribute('href');
    if (tag && href) define(tag, href);
  });
  // 小型共享狀態也可用內聯 m-store 初始化
  root.querySelectorAll('[m-store]').forEach((el) => {
    const obj = evaluate(el.getAttribute('m-store') || '{}', {}) || {};
    for (const k in obj) if (!(k in store)) store[k] = obj[k];
    el.removeAttribute('m-store');
  });
  // 綁定整份文件；過程中遇到 m-data 會自動建立巢狀 scope
  const target = root.body || root;
  if (target) walk(target, { $refs: {} });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading')
    document.addEventListener('DOMContentLoaded', () => start());
  else start();
}
