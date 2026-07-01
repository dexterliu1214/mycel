// server.mjs — 零依賴靜態檔案伺服器
// 單檔組件需透過 HTTP 提供（瀏覽器不允許 file:// 的 fetch / module import）。
// 用法：node server.mjs，然後開 http://localhost:5173
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 5173;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

// 示範用資料
const USERS = [
  { name: 'Linus Torvalds', repo: 'linux' },
  { name: 'Evan You', repo: 'vue' },
  { name: 'Rich Harris', repo: 'svelte' },
  { name: 'Carson Gross', repo: 'htmx' },
  { name: 'Caleb Porzio', repo: 'alpine' },
];

// Kanban 看板用：任務清單（記憶體）
let taskSeq = 4;
let TASKS = [
  { id: 1, title: '設計響應式系統', priority: 'high', column: 'done' },
  { id: 2, title: '實作樣板指令', priority: 'high', column: 'doing' },
  { id: 3, title: '寫複雜 app 壓測框架', priority: 'med', column: 'doing' },
  { id: 4, title: '補上過場動畫', priority: 'low', column: 'todo' },
];

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const { pathname } = url;

  const json = (code, data) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(data));
  };
  const readBody = () =>
    new Promise((resolve) => {
      let s = '';
      req.on('data', (c) => (s += c));
      req.on('end', () => {
        try {
          resolve(JSON.parse(s || '{}'));
        } catch {
          resolve({});
        }
      });
    });

  // echo：把收到的 JSON 原樣回傳（給表單驗證 demo 用）
  if (pathname === '/api/echo' && req.method === 'POST') {
    return json(200, await readBody());
  }

  // Kanban 任務 REST API
  if (pathname === '/api/tasks') {
    if (req.method === 'GET') return json(200, TASKS);
    if (req.method === 'POST') {
      const b = await readBody();
      const t = {
        id: ++taskSeq,
        title: b.title || '',
        priority: b.priority || 'med',
        column: b.column || 'todo',
      };
      TASKS.push(t);
      return json(201, t);
    }
  }
  // 重新排序：body { id, before } → 把 id 這張放到 before 那張的位置（跨欄則採 before 的 column）。
  // 方向感知：往下拖（原本在 target 前面）落在 target 後面、往上拖落在前面——否則相鄰時會 no-op
  //（第1項拖到第2項抽出再插回前面等於沒動）。順序邏輯集中在伺服器，回傳完整清單供前端覆蓋。
  if (pathname === '/api/tasks/reorder' && req.method === 'PUT') {
    const { id, before } = await readBody();
    const from = TASKS.findIndex((t) => t.id === id);
    const targetIdx = TASKS.findIndex((t) => t.id === before);
    if (from < 0 || targetIdx < 0) return json(404, { error: 'not found' });
    const [d] = TASKS.splice(from, 1);
    const target = TASKS.find((t) => t.id === before);
    d.column = target.column;
    const to = TASKS.indexOf(target);
    TASKS.splice(from < targetIdx ? to + 1 : to, 0, d);
    return json(200, TASKS);
  }

  const mTask = pathname.match(/^\/api\/tasks\/(\d+)$/);
  if (mTask) {
    const id = Number(mTask[1]);
    const i = TASKS.findIndex((t) => t.id === id);
    if (i < 0) return json(404, { error: 'not found' });
    if (req.method === 'PUT') {
      Object.assign(TASKS[i], await readBody());
      return json(200, TASKS[i]);
    }
    if (req.method === 'DELETE') {
      const [removed] = TASKS.splice(i, 1);
      return json(200, removed);
    }
  }

  // JSON API
  if (pathname === '/api/users' || pathname === '/api/search') {
    if (req.method === 'POST') {
      // 新增（mutation）：回傳建立後的物件
      const body = await readBody();
      const user = { name: body.name || '(無名)', repo: body.repo || '-' };
      USERS.push(user);
      return json(201, user);
    }
    const q = (url.searchParams.get('q') || '').toLowerCase();
    return json(200, USERS.filter((u) => u.name.toLowerCase().includes(q)));
  }

  try {
    const file = pathname === '/' ? 'index.html' : pathname.slice(1);
    const buf = await readFile(join(ROOT, file));
    res.writeHead(200, { 'Content-Type': MIME[extname(file)] || 'application/octet-stream' });
    res.end(buf);
  } catch {
    // SPA fallback：無副檔名的路徑（前端路由）回傳對應 app 的 index.html
    if (!extname(pathname)) {
      const fallback = pathname.startsWith('/app') ? 'app/index.html' : 'index.html';
      try {
        const buf = await readFile(join(ROOT, fallback));
        res.writeHead(200, { 'Content-Type': MIME['.html'] });
        return res.end(buf);
      } catch {}
    }
    res.writeHead(404, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('Not found');
  }
});

server.listen(PORT, () => console.log(`mycel.js demo: http://localhost:${PORT}`));
