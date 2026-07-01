// app/store.js — MiniBoard 的共享狀態與行為（會合併進 mycel.js 的 $store）
// 由 index.html 的 <link rel="store" href="/app/store.js"> 載入。
// 方法內的 this 指向 $store（樣板以 $store.visible() 等呼叫）。
export default {
  tasks: [],
  draft: { title: '', priority: 'med' },
  filter: { q: '', priority: 'all' },
  theme: localStorage.getItem('mb-theme') || 'light',
  modalOpen: false,
  toast: '',
  cols: [
    { key: 'todo', label: '待辦' },
    { key: 'doing', label: '進行中' },
    { key: 'done', label: '完成' },
  ],

  // 依目前篩選條件取得某欄的任務
  visible(c) {
    const q = (this.filter.q || '').toLowerCase();
    return this.tasks.filter(
      (t) =>
        t.column === c &&
        (this.filter.priority === 'all' || t.priority === this.filter.priority) &&
        (t.title || '').toLowerCase().includes(q)
    );
  },

  count(c) {
    return this.tasks.filter((t) => t.column === c).length;
  },

  byPriority(p) {
    return this.tasks.filter((t) => t.priority === p).length;
  },

  percent(c) {
    return this.tasks.length ? Math.round((this.count(c) / this.tasks.length) * 100) : 0;
  },

  taskById(id) {
    return this.tasks.find((t) => t.id == id);
  },

  // UI 動作（讓樣板只呼叫具名方法，不寫邏輯）
  toggleTheme() {
    this.theme = this.theme === 'light' ? 'dark' : 'light';
    localStorage.setItem('mb-theme', this.theme);
  },
  themeIcon() {
    return this.theme === 'light' ? '🌙' : '☀️';
  },
  openAdd() {
    this.draft = { title: '', priority: 'med' };
    this.modalOpen = true;
  },
  clearFilter() {
    this.filter.q = '';
  },

  // 把伺服器結果套用到本地清單（給 m-then 呼叫，樣板就不必塞邏輯）
  added(t) {
    this.tasks.push(t);
    this.modalOpen = false;
    this.toast = '已新增：' + t.title;
  },
  removed(t) {
    this.tasks = this.tasks.filter((x) => x.id !== t.id);
    this.toast = '已刪除：' + t.title;
  },

  // 移動任務到某欄（拖到欄空白處；樂觀更新 + 背景同步）
  move(t, c) {
    if (!t || t.column === c) return;
    t.column = c;
    fetch('/api/tasks/' + t.id, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ column: c }),
    }).catch(() => {});
  },

  // 重新排序：順序邏輯全在伺服器（含方向感知、跨欄 column）。直接用回傳的新清單覆蓋——
  // 核心的 keyed m-for 會依 id 重用卡片、並讓子組件 :task 橋接重跑到新物件，參照不會過期。
  async reorder(dragged, target) {
    if (!dragged || !target || dragged.id === target.id) return;
    const res = await fetch('/api/tasks/reorder', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: dragged.id, before: target.id }),
    });
    if (res.ok) this.tasks = await res.json();
  },
};
