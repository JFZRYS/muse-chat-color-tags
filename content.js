
// 蓝色读条压制：运行时注入，防 content.css 缓存
try {
  const st = document.createElement('style');
  st.id = 'mct-kill-bluebar';
  st.textContent = '*:focus,*:focus-visible{outline:none!important}';
  (document.head || document.documentElement).appendChild(st);
} catch (e) {}

try {
  // 点击会话区不抢焦点：拦截 mousedown，焦点不落到 hatch 容器，就不会激发蓝色读条
  document.addEventListener('mousedown', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest('#mct-menu, #mct-panel, #mct-timeline, #mct-toast, input, textarea, select, button, a, [contenteditable="true"], [role="button"], [role="textbox"]')) return;
    if (t.closest('.hatch')) e.preventDefault();
  }, true);
} catch (e) {}

try {
  // 插件自己的按钮不抢焦点，避免焦点链落到 hatch 容器激发蓝条
  document.addEventListener('mousedown', (e) => {
    if (e.target && e.target.closest && e.target.closest('#mct-menu, #mct-panel, #mct-timeline, #mct-toast')) e.preventDefault();
  }, true);
} catch (e) {}

try {
  document.addEventListener('focusin', (e) => {
    if (e.target && e.target.classList && e.target.classList.contains('hatch')) e.target.blur();
  }, true);
  document.addEventListener('keydown', (e) => {
    const ae = document.activeElement;
    if (ae && ae.classList && ae.classList.contains('hatch')) ae.blur();
  }, true);
} catch (e) {}
/* ============================================================
 * Muse 对话颜色标记 content.js v1.0.0
 * 代码树结构（按文件内顺序）：
 *   1. 常量与默认分类/颜色
 *   2. 存储层：tags / aliases / settings / 全局快照
 *   3. 行识别：findRows（hatch-thread-row）/ stableId / rowColor
 *   4. 标记写入：assignTagToRow（ID+标题双写、覆盖无残留）
 *   5. 改名保色：快照差分迁移 / 改名追踪 / 桥接
 *   6. 渲染：applyAll 上色 / 时间线圆点与悬停卡
 *   7. 菜单与面板：右键整合菜单 / Alt+Q 面板 / 色轮与色版
 *   8. 原生桥：withNativeMenu（别针/重命名/存档/删除）
 *   9. 快捷键：runHotkeyAction（含 F 定位当前会话）
 * 验收标准：标记后任意次改名不掉色不串色；右键换色覆盖无残留。
 * ============================================================ */
// Muse 对话颜色标记 v0.7.7
// 在 muse.ai 左侧对话列表上右键，给对话行加颜色标记（类似 PS 图层颜色）。
// v0.3：
// - 筛选条改竖向，贴在侧边栏右边缘（可拖动），不再盖住底部功能按钮
// - 修筛选 bug：默认“淡化”筛选，不再 display:none 整行（旧版会把左侧列表弄消失）；
//   可在弹窗切回“隐藏”，隐藏模式带零匹配自动取消保护
// - 左侧右键=单纯标记颜色；Alt+Q=当前会话操作面板（置顶/标记颜色/重命名/归档）
// - 重命名窗口正下方居中；双击左侧对话=原位重命名（走原生改名，账号同步）
// - 分类名可自定义，设置（分类名/快捷键/筛选方式）经 chrome.storage.sync 同步
// 标记存浏览器本地，不读取、不上传对话内容。
(() => {
  'use strict';

  const COLORS = [
    { key: 'orange', name: '头条 / 鸭鸭', hex: '#f97316', bg: 'rgba(249,115,22,0.18)' },
    { key: 'blue', name: '网络 / 账号', hex: '#3b82f6', bg: 'rgba(59,130,246,0.18)' },
    { key: 'purple', name: 'AI / 音乐', hex: '#a855f7', bg: 'rgba(168,85,247,0.18)' },
    { key: 'green', name: '设计 / 交付', hex: '#22c55e', bg: 'rgba(34,197,94,0.18)' },
    { key: 'red', name: '卡住待处理', hex: '#ef4444', bg: 'rgba(239,68,68,0.20)' },
    { key: 'gray', name: '杂项', hex: '#9ca3af', bg: 'rgba(156,163,175,0.20)' },
  ];
  const DEFAULT_CATS = [
    { key: 'ecom', name: '电商', hex: '#ef4444' },
    { key: 'image', name: '图片', hex: '#3b82f6' },
    { key: 'video', name: '视频', hex: '#f97316' },
    { key: 'copy', name: '文案', hex: '#a855f7' },
    { key: 'site', name: '网站', hex: '#22c55e' },
    { key: 'plugin', name: '插件', hex: '#14b8a6' },
  ];
  const COLOR_BY_KEY = Object.fromEntries([...COLORS, ...DEFAULT_CATS].map((c) => [c.key, c]));
  const STORAGE_KEY = 'mctTags';
  const SETTINGS_KEY = 'mctSettings';
  const ALIASES_KEY = 'mctTitleAliases';
  const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
  const NAV_LABELS = new Set([
    'chat', 'feed', 'ideas', 'goals', 'library', 'search', 'network',
    '聊天', '动态', '想法', '目标', '资料库', '搜索', '连接', '设置',
    'new chat', '新建对话', '新建聊天', 'spaces', '空间',
  ]);

  let tags = {};
  let titleAliases = {}; // { titleKey: canonicalTitleKey } 翻译前后同一对话的别名映射
  let settings = { names: {}, hotkey: 'Alt+Q', hotkeys: { panel: 'Alt+Q', pin: '', rename: '', archive: '', delete: '', color: '', custom: '', clear: '', timeline: '' }, catHotkeys: {}, filterMode: 'dim', railPos: null, timelineHidden: false, timelinePinShow: true, timelineLocked: false };
  let activeFilter = null;
  let menuEl = null;
  let filterEl = null;
  let toastEl = null;
  let lastRowCount = -1;
  let hoverRow = null;
  let hoverRowAt = 0;
  let mousePos = { x: 200, y: 200 };

  function colorName(color) {
    return (settings.names && settings.names[color.key]) || color.name;
  }

  // ---------- 存储 ----------
  function storageGet(area, keys) {
    return new Promise((resolve) => {
      try {
        chrome.storage[area].get(keys, (res) => resolve(res || {}));
      } catch (e) { resolve({}); }
    });
  }
  async function loadAll() {
    const local = await storageGet('local', [STORAGE_KEY, SETTINGS_KEY, ALIASES_KEY, HISTORY_KEY]);
    tags = local[STORAGE_KEY] || {};
    titleAliases = local[ALIASES_KEY] || {};
    // 清理历史版本在输入框替换标题期间误写入的省略号脏键与脏别名
    let dirtyCleaned = false;
    for (const k of Object.keys(tags)) {
      if (k.startsWith('title:') && (!k.slice(6).trim() || k.slice(6).trim().length > 120 || /^[\s.…]+$/.test(k.slice(6)))) { delete tags[k]; dirtyCleaned = true; }
    }
    for (const k of Object.keys(titleAliases)) {
      const v = titleAliases[k];
      const bad = (x) => typeof x === 'string' && x.startsWith('title:') && (!x.slice(6).trim() || /^[\s.…]+$/.test(x.slice(6)));
      if (bad(k) || bad(v)) { delete titleAliases[k]; dirtyCleaned = true; }
    }
    if (dirtyCleaned) {
      try { chrome.storage.local.set({ [STORAGE_KEY]: tags, [ALIASES_KEY]: titleAliases }, () => { void chrome.runtime.lastError; }); } catch (e) { /* 忽略 */ }
    }
    if (local[HISTORY_KEY]) {
      undoStack = Array.isArray(local[HISTORY_KEY].undo) ? local[HISTORY_KEY].undo : [];
      redoStack = Array.isArray(local[HISTORY_KEY].redo) ? local[HISTORY_KEY].redo : [];
    }
    // 以本地最新设置为准；本地已有设置时不再等待 sync 读取，避免云端存储 I/O 拖慢首次上色
    if (local[SETTINGS_KEY]) {
      settings = { ...settings, ...local[SETTINGS_KEY] };
    } else {
      const synced = await storageGet('sync', [SETTINGS_KEY]);
      if (synced[SETTINGS_KEY]) settings = { ...synced[SETTINGS_KEY], ...settings };
    }
    settings.hotkeys = { panel: settings.hotkey || 'Alt+Q', pin: '', rename: '', archive: '', color: '', custom: '', clear: '', locate: 'F', ...(settings.hotkeys || {}) };
    if (!settings.hotkeys.locate) settings.hotkeys.locate = 'F';
    settings.catHotkeys = settings.catHotkeys || {};
    if (settings.catPresetV !== 5 || !Array.isArray(settings.categories) || !settings.categories.length) {
      // 切换为新版 6 项默认分类预设
      settings.categories = DEFAULT_CATS.map((c) => ({ ...c }));
      settings.names = {};
      settings.catPresetV = 5;
      saveSettings();
    }
  }
  const HISTORY_KEY = 'mctTagHistory';
  function saveTags() {
    // 标记数据与历史栈同批写入本地存储，保证所有打开的 Muse 页面和弹窗共享同一份撤销/重做历史
    try { chrome.storage.local.set({ [STORAGE_KEY]: tags, [HISTORY_KEY]: { undo: undoStack, redo: redoStack } }, () => { void chrome.runtime.lastError; }); } catch (e) { /* 忽略 */ }
    scheduleGlobalAutoSnapshot();
  }
  function saveHistoryOnly() {
    try { chrome.storage.local.set({ [HISTORY_KEY]: { undo: undoStack, redo: redoStack } }, () => { void chrome.runtime.lastError; }); } catch (e) { /* 忽略 */ }
  }
  // 标记撤销 / 重做历史栈（最多 40 步）
  let undoStack = [], redoStack = [];
  const cloneTags = (t) => { try { return JSON.parse(JSON.stringify(t || {})); } catch (e) { return {}; } };
  function pushUndoSnapshot() {
    undoStack.push(cloneTags(tags));
    if (undoStack.length > 40) undoStack.shift();
    redoStack = [];
  }
  function undoTags() {
    if (!undoStack.length) return false;
    redoStack.push(cloneTags(tags));
    tags = undoStack.pop();
    saveTags();
    applyAll();
    return true;
  }
  function redoTags() {
    if (!redoStack.length) return false;
    undoStack.push(cloneTags(tags));
    tags = redoStack.pop();
    saveTags();
    applyAll();
    return true;
  }
  // 全局自动快照：设置/标记变化后防抖保存全量数据，换版本/误改可从弹窗恢复
  let autoSnapTimer = null;
  function scheduleGlobalAutoSnapshot() {
    clearTimeout(autoSnapTimer);
    autoSnapTimer = setTimeout(() => {
      try {
        chrome.storage.local.get(['mctRealCatCounts'], (res) => {
          void chrome.runtime.lastError;
          const data = {
            mctSettings: JSON.parse(JSON.stringify(settings)),
            mctTags: JSON.parse(JSON.stringify(tags)),
            mctTitleAliases: JSON.parse(JSON.stringify(titleAliases)),
            mctTagHistory: { undo: undoStack, redo: redoStack },
            mctRealCatCounts: (res && res.mctRealCatCounts) || {},
          };
          chrome.storage.local.set({
            mctGlobalAutoSnapshot: { version: 2, time: Date.now(), settings: data.mctSettings, data },
          }, () => { void chrome.runtime.lastError; });
        });
      } catch (e) { /* 忽略 */ }
    }, 2000);
  }
  function saveAliases() {
    try { chrome.storage.local.set({ [ALIASES_KEY]: titleAliases }); } catch (e) { /* 忽略 */ }
  }
  let syncSaveTimer = null;
  function saveSettings() {
    try { chrome.storage.local.set({ [SETTINGS_KEY]: settings }, () => { void chrome.runtime.lastError; }); } catch (e) { /* 忽略 */ }
    clearTimeout(syncSaveTimer);
    syncSaveTimer = setTimeout(() => {
      try { chrome.storage.sync.set({ [SETTINGS_KEY]: settings }, () => { void chrome.runtime.lastError; }); } catch (e) { /* 忽略 */ }
    }, 800);
  }
  function applyPageTheme() {
    try { document.documentElement.classList.toggle('mct-light', settings.uiTheme === 'light'); } catch (e) { /* 忽略 */ }
  }
  if (typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.onMessage) {
    chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
      if (msg && msg.type === 'mct-open-cat-color' && msg.cat) {
        const live = getCategories().find((c) => c.key === msg.cat.key) || msg.cat;
        closeMenu();
        closePanel();
        const x = 330;
        const y = Math.max(80, Math.min(window.innerHeight * 0.18, window.innerHeight - 520));
        /* 左侧浮动色板块已移除，分类改色在弹窗内完成 */
        try { sendResponse({ ok: true }); } catch (e) { /* 忽略 */ }
      } else if (msg && msg.type === 'mct-get-real-cat-counts') {
        try { sendResponse({ ok: true, counts: syncRealCatCounts(findRows(), true) }); } catch (e) { /* 忽略 */ }
      } else if (msg && msg.type === 'mct-undo-tags') {
        try { sendResponse({ ok: undoTags() }); } catch (e) { sendResponse({ ok: false }); }
      } else if (msg && msg.type === 'mct-redo-tags') {
        try { sendResponse({ ok: redoTags() }); } catch (e) { sendResponse({ ok: false }); }
      }
      return false;
    });
  }
  if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.onChanged) {
    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && changes[HISTORY_KEY] && changes[HISTORY_KEY].newValue) {
        const h = changes[HISTORY_KEY].newValue;
        undoStack = Array.isArray(h.undo) ? h.undo : [];
        redoStack = Array.isArray(h.redo) ? h.redo : [];
      }
      if (area === 'local' && changes[STORAGE_KEY]) {
        const nextTags = changes[STORAGE_KEY].newValue || {};
        // 外部未走历史栈的写入（罕见兼容兜底）也压入撤销并共享出去
        if (!changes[HISTORY_KEY] && JSON.stringify(nextTags) !== JSON.stringify(tags || {})) {
          pushUndoSnapshot();
          saveHistoryOnly();
        }
        tags = nextTags;
        applyAll();
      }
      if (area === 'local' && changes[SETTINGS_KEY] && changes[SETTINGS_KEY].newValue) {
        const prevPin = settings.timelinePinShow;
        settings = { ...settings, ...changes[SETTINGS_KEY].newValue };
        if (prevPin !== settings.timelinePinShow) {
          timelineClickOpen = false;
          timelineSig = '';
        }
        applyPageTheme();
        rebuildFilterBar();
        applyAll();
      }
    });
  }

  // ---------- 工具 ----------
  function rowTitle(el) {
    const text = (el.innerText || el.textContent || '').trim();
    const firstLine = text.split('\n').map((s) => s.trim()).filter(Boolean)[0] || '';
    if (firstLine && el.children && el.children.length >= 2 &&
        !(el.innerText || '').includes('\n')) {
      for (const child of el.children) {
        const ct = (child.innerText || child.textContent || '').trim()
          .split('\n')[0].trim();
        if (ct.length >= 2) return ct;
      }
    }
    return firstLine;
  }
  function lineCount(el) {
    const text = (el.innerText || el.textContent || '').trim();
    return text ? text.split('\n').filter((s) => s.trim()).length : 0;
  }
  function isOurs(el) {
    return !!(el.closest && el.closest('#mct-menu, #mct-filter, #mct-toast, #mct-picker, #mct-fav-panel, #mct-panel, #mct-rename, #mct-inline, #mct-timeline, #mct-tdot-tip'));
  }
  let toastTimer = null;
  function toast(msg, ms, actionLabel, onAction) {
    if (actionLabel !== '撤销' && msg !== '批量标记/删除模式激活') return; // 只保留撤销标记提示，其余提示全部关闭
    if (toastEl) toastEl.remove();
    clearTimeout(toastTimer);
    toastEl = document.createElement('div');
    toastEl.id = 'mct-toast';
    if (actionLabel) {
      toastEl.className = 'mct-has-action';
      const txt = document.createElement('span');
      txt.textContent = msg;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mct-toast-undo';
      btn.textContent = actionLabel;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (toastEl) { toastEl.remove(); toastEl = null; }
        if (onAction) onAction();
      });
      toastEl.append(txt, btn);
    } else {
      toastEl.textContent = msg;
    }
    document.body.appendChild(toastEl);
    toastTimer = setTimeout(() => { if (toastEl) { toastEl.remove(); toastEl = null; } }, ms || 2600);
  }

  function deepCollect(selector) {
    const out = [];
    const seenRoots = new Set();
    function walk(root) {
      if (!root || seenRoots.has(root)) return;
      seenRoots.add(root);
      let nodes = [];
      try { nodes = root.querySelectorAll(selector); } catch (e) { /* 忽略 */ }
      for (const n of nodes) out.push(n);
      let all = [];
      try { all = root.querySelectorAll('*'); } catch (e) { /* 忽略 */ }
      for (const n of all) {
        if (n.shadowRoot) walk(n.shadowRoot);
        if (n.tagName === 'IFRAME') {
          try { if (n.contentDocument) walk(n.contentDocument); } catch (e) { /* 跨源忽略 */ }
        }
      }
    }
    walk(document);
    return out;
  }

  function extractId(el) {
    if (!el || !el.getAttribute) return null;
    for (const attr of ['data-chat-id', 'data-session-id', 'data-thread-id', 'data-id']) {
      const v = el.getAttribute(attr);
      if (v) return v;
    }
    const href = el.getAttribute('href') || '';
    const m = href.match(UUID_RE);
    if (m) return m[0];
    const pm = href.match(/\/(?:chat|session|thread|c)\/([A-Za-z0-9_-]{6,})/);
    if (pm) return pm[1];
    if (el.dataset) {
      for (const v of Object.values(el.dataset)) {
        const dm = String(v).match(UUID_RE);
        if (dm) return dm[0];
      }
    }
    if (el.querySelector) {
      const a = el.querySelector('a[href]');
      if (a && a !== el) return extractId(a);
    }
    // React 内部 props 里通常带会话 id/uuid，表面 DOM 没露出来时从这里挖
    try {
      for (const k of Object.keys(el)) {
        if (!k.startsWith('__reactProps') && !k.startsWith('__reactFiber')) continue;
        const seen = new Set();
        const scan = (o, depth) => {
          if (!o || depth > 4 || typeof o !== 'object' || seen.has(o)) return null;
          seen.add(o);
          for (const [key, v] of Object.entries(o)) {
            if (typeof v === 'string') {
              const m = v.match(UUID_RE);
              if (m && /id|chat|session|thread|key/i.test(key)) return m[0];
            } else if (v && typeof v === 'object' && !v.nodeType) {
              const r = scan(v, depth + 1);
              if (r) return r;
            }
          }
          return null;
        };
        const found = scan(el[k], 0) || scan(el[k] && el[k].memoizedProps, 0) || scan(el[k] && el[k].return && el[k].return.memoizedProps, 0);
        if (found) return found;
      }
    } catch (e) { /* 忽略 */ }
    return null;
  }

  function rowElement(el) {
    const li = el.closest && el.closest('li, [role="listitem"]');
    return li || el;
  }

  function looksLikeRow(el) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 100 || rect.width > 680) return false;
    if (rect.height < 20 || rect.height > 130) return false;
    if (rect.left > window.innerWidth * 0.5) return false;
    if (rect.bottom < 0 || rect.top > window.innerHeight) return false;
    const title = rowTitle(el);
    if (!title || title.length > 90) return false;
    if (NAV_LABELS.has(title.toLowerCase())) return false;
    if (lineCount(el) > 4) return false;
    return true;
  }

  function dedupeRows(rows) {
    const sorted = [...rows].sort((a, b) => {
      const ra = a.el.getBoundingClientRect();
      const rb = b.el.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    });
    const kept = [];
    for (const row of sorted) {
      const r = row.el.getBoundingClientRect();
      const dup = kept.some((k) => {
        if (k.el === row.el || k.el.contains(row.el) || row.el.contains(k.el)) return true;
        const kr = k.el.getBoundingClientRect();
        const overlapY = Math.min(r.bottom, kr.bottom) - Math.max(r.top, kr.top);
        return overlapY > Math.min(r.height, kr.height) * 0.7 &&
          Math.abs(r.left - kr.left) < 24;
      });
      if (!dup) kept.push(row);
    }
    return kept;
  }

  function findRows() {
    // 真实行有 data-testid=hatch-thread-row（诊断数据确认），只认它，避免按钮行污染快照
    const realRows = deepCollect('[data-testid="hatch-thread-row"]').filter(el => !isOurs(el) && looksLikeRow(el));
    if (realRows.length >= 2) {
      return realRows.map(el => ({ id: extractId(el) || ('title:' + rowTitle(el).trim()), el }));
    }
    const idCandidates = deepCollect(
      'a[href], [data-chat-id], [data-session-id], [data-thread-id], li, [role="listitem"]'
    );
    const byId = new Map();
    for (const el of idCandidates) {
      if (isOurs(el)) continue;
      const row = rowElement(el);
      if (!looksLikeRow(row)) continue;
      const id = extractId(el) || extractId(row);
      if (id && !byId.has(id)) byId.set(id, row);
    }
    if (byId.size >= 2) {
      return dedupeRows([...byId.entries()].map(([id, el]) => ({ id, el })));
    }
    const clickables = deepCollect(
      'div, li, a, button, [role="button"], [role="listitem"], [role="option"], [tabindex]'
    );
    const titleRows = [];
    for (const el of clickables) {
      if (isOurs(el)) continue;
      if (!looksLikeRow(el)) continue;
      let cursor = '';
      try { cursor = getComputedStyle(el).cursor; } catch (e) { /* 忽略 */ }
      const clickable = cursor === 'pointer' ||
        el.tagName === 'A' || el.tagName === 'BUTTON' ||
        el.getAttribute('role') === 'button' ||
        el.hasAttribute('tabindex');
      if (!clickable) continue;
      const title = rowTitle(el);
      titleRows.push({ id: 'title:' + title, el });
    }
    const deduped = dedupeRows(titleRows);
    if (deduped.length >= 3) {
      const seen = new Map();
      for (const r of deduped) if (!seen.has(r.id)) seen.set(r.id, r);
      return [...seen.values()];
    }
    if (byId.size === 1) {
      return [...byId.entries()].map(([id, el]) => ({ id, el }));
    }
    return deduped;
  }

  function findRowFromEvent(target) {
    const rows = findRows();
    for (const r of rows) {
      if (r.el === target || r.el.contains(target)) return r;
    }
    let node = target;
    while (node && node !== document.body) {
      if (isOurs(node)) return null;
      const id = extractId(node);
      const row = rowElement(node);
      if (id && looksLikeRow(row)) return { id, el: row };
      if (looksLikeRow(node) && rowTitle(node).length >= 2) {
        const rect = node.getBoundingClientRect();
        if (rect.width >= 130 && rect.height <= 100) {
          return { id: 'title:' + rowTitle(node), el: node };
        }
      }
      node = node.parentElement ||
        (node.getRootNode && node.getRootNode().host) || null;
    }
    return null;
  }

  // ---------- 双语/多语言标题别名（应对谷歌翻译改写标题导致标记丢失） ----------
  function canonTitleKey(k) {
    let cur = k;
    for (let i = 0; i < 12 && titleAliases[cur]; i++) {
      if (titleAliases[cur] === cur) break;
      cur = titleAliases[cur];
    }
    return cur;
  }
  function expandAliasKeys(keys) {
    const out = [...new Set(keys.filter(Boolean))];
    const titleKeys = out.filter((k) => String(k).startsWith('title:'));
    const roots = new Set(titleKeys.map((k) => canonTitleKey(k)));
    for (const k of Object.keys(titleAliases)) {
      if (roots.has(canonTitleKey(k)) && !out.includes(k)) out.push(k);
    }
    for (const r of roots) if (!out.includes(r)) out.push(r);
    return out;
  }
  // 同一行元素的标题从 prevTk 变成 newTk：绑定为同一对话的别名并把颜色镜像到两边键上
  function linkTitleKeys(prevTk, newTk, curVal) {
    if (!prevTk || !newTk || prevTk === newTk) return false;
    if (!prevTk.startsWith('title:') || !newTk.startsWith('title:')) return false;
    if (prevTk.length < 8 || newTk.length < 8) return false;
    const cA = canonTitleKey(prevTk), cB = canonTitleKey(newTk);
    if (cA === cB) return false;
    titleAliases[prevTk] = cA;
    titleAliases[newTk] = cA;
    for (const k of Object.keys(titleAliases)) {
      if (k === cB || canonTitleKey(k) === cB) titleAliases[k] = cA;
    }
    // 优先沿用切换语言前已经有的颜色
    const val = curVal || tags[prevTk] || tags[cA] || tags[newTk] || tags[cB];
    if (val) {
      for (const mk of [cA, prevTk, newTk]) tags[mk] = val; // 只写精确键，不扩散到别名组
      saveTags();
    }
    saveAliases();
    return true;
  }
  const lastTitleKeyByEl = new WeakMap();
  let rowColorMemory = new WeakMap();

  // 一行可能同时有 ID 键和标题键，并带上所有语言别名键
  function isJunkTitle(v) {
    const t = String(v || '').trim();
    return !t || t.length > 120 || /^[\s.…]+$/.test(t);
  }
  function rowKeys(row) {
    const keys = [row.id];
    const title = rowTitle(row.el);
    if (!isJunkTitle(title)) keys.push('title:' + title.trim());
    const id = extractId(row.el);
    if (id && !keys.includes(id)) keys.push(id);
    const sp = row.el && row.el.querySelector ? row.el.querySelector('span[title]') : null;
    const ot = sp && sp.getAttribute('title') ? sp.getAttribute('title').trim() : '';
    if (!isJunkTitle(ot) && !keys.includes('title:' + ot)) keys.push('title:' + ot);
    return expandAliasKeys(keys).filter((k) => !(k.startsWith('title:') && isJunkTitle(k.slice(6))));
  }
  // 稳定会话 ID：颜色只绑它，改名不影响。标题键仅作旧数据迁移兜底，永不扩散写别名组。
  const stableIdCache = new WeakMap();
  function stableIdForRow(row) {
    if (!row || !row.el) return null;
    // 不用元素缓存：React 会复用 DOM 节点给别的对话，缓存 ID 会串标记
    let id = extractId(row.el);
    if (!id && row.el.closest) {
      const li = row.el.closest('li, [role="listitem"]');
      if (li) id = extractId(li);
    }
    if (!id && row.id && !String(row.id).startsWith('title:')) id = row.id;
    // 当前打开的会话：aria-current + 网址里的 thread UUID 就是不变 ID
    if (!id && row.el.getAttribute && row.el.getAttribute('aria-current') === 'page') {
      const m = location.pathname.match(UUID_RE);
      if (m) id = m[0];
    }
    return id || null;
  }
  function writeTagForRow(row, val, extraTitle) {
    const id = stableIdForRow(row);
    if (id) tags[id] = val;
    const t = (extraTitle || rowTitle(row.el) || '').trim();
    if (t && !isJunkTitle(t)) tags['title:' + t] = val;
    return id;
  }
  function assignTagToRow(row, val) {
    pushUndoSnapshot();
    // 菜单行可能没带 ID：先到真实行列表里按元素包含关系找回带 ID 的同一行再写死
    let target = row;
    if (!stableIdForRow(row)) {
      const found = findRows().find((r) => r.el === row.el || r.el.contains(row.el) || row.el.contains(r.el));
      if (found && stableIdForRow(found)) target = found;
    }
    // 覆盖不留残余：先删该行旧标题/别名键，再写唯一记录
    const t = rowTitle(target.el).trim();
    for (const k of Object.keys(titleAliases)) {
      if (canonTitleKey(k) === canonTitleKey('title:' + t)) delete tags[k];
    }
    writeTagForRow(target, val);
    saveTags();
  }
  function removeTagFromRow(row) {
    pushUndoSnapshot();
    const id = stableIdForRow(row);
    if (id) delete tags[id];
    const t = rowTitle(row.el).trim();
    if (t) delete tags['title:' + t];
    try {
      delete row.el.dataset.mctColor;
      const box = row.el.closest && row.el.closest('li, [role="listitem"]');
      if (box) delete box.dataset.mctColor;
      row.el.dataset.mctClearedAt = String(Date.now());
    } catch (e) { /* 忽略 */ }
    renameBridges.length = 0;
    rowColorMemory = new WeakMap();
    saveTags();
  }
  // 改名桥接：记录改名过程中的新旧标题，rowColor 在真实查询行上现场认领并固化到该行自己的键
  const renameBridges = [];
  function pushRenameBridge(oldTitle, names, color) {
    if (!oldTitle || !color) return;
    const clean = [...new Set((names || []).map((s) => String(s || '').trim()).filter((s) => s && s !== oldTitle && s.length <= 80))];
    if (!clean.length) return;
    for (const b of renameBridges) {
      if (b.oldTitle === oldTitle) {
        for (const n of clean) if (!b.names.includes(n)) b.names.push(n);
        b.at = Date.now();
        b.color = b.color || color;
        return;
      }
    }
    renameBridges.push({ oldTitle, names: clean, color, at: Date.now() });
    while (renameBridges.length > 12) renameBridges.shift();
  }
  function bridgeMatches(t, n) {
    return t === n; // 精确匹配，禁止前缀认领串色
  }
  function rowColor(row) {
    const id = stableIdForRow(row);
    if (id && tags[id]) return tags[id];
    const t = rowTitle(row.el).trim();
    if (t && tags['title:' + t]) {
      const val = tags['title:' + t];
      if (id) { tags[id] = val; saveTags(); } // 旧标题标记迁移写死到 ID，之后改名不再依赖标题
      return val;
    }
    if (t && renameBridges.length) {
      const now = Date.now();
      for (let i = renameBridges.length - 1; i >= 0; i--) {
        const b = renameBridges[i];
        if (now - b.at > 20 * 60 * 1000) continue;
        if (t === b.oldTitle) continue;
        if (b.names.some((n) => bridgeMatches(t, n))) {
          writeTagForRow(row, b.color, t);
          saveTags();
          return b.color;
        }
      }
    }
    return null;
  }

  function hexBg(hex, a) {
    const n = parseInt(String(hex).replace('#', ''), 16);
    if (isNaN(n)) return 'rgba(156,163,175,0.20)';
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a || 0.20})`;
  }
  // 分类列表（支持增删、改名、上下排序），存在 settings.categories 并同步
  function getCategories() {
    if (Array.isArray(settings.categories) && settings.categories.length) {
      return settings.categories.map((c) => ({
        ...c,
        name: (settings.names && settings.names[c.key]) || c.name,
      }));
    }
    return DEFAULT_CATS.map((c) => ({ ...c }));
  }
  function colorOf(value) {
    if (!value) return null;
    if (String(value).startsWith('custom:')) {
      const hex = value.slice(7);
      return { key: value, hex, bg: hexBg(hex) };
    }
    const cat = getCategories().find((c) => c.key === value);
    if (cat) return { key: cat.key, hex: cat.hex, bg: hexBg(cat.hex) };
    return COLOR_BY_KEY[value] || null;
  }
  function matchFilter(row) {
    if (!activeFilter) return true;
    const key = rowColor(row);
    if (activeFilter === 'custom') return !!key && String(key).startsWith('custom:');
    if (String(activeFilter).startsWith('custom:')) return key === activeFilter;
    return key === activeFilter;
  }

  // ---------- 应用标记与筛选 ----------
  function applyToRow(row, hideMode) {
    const el = row.el;
    if (el.dataset.mctOrigBg === undefined) {
      el.dataset.mctOrigBg = el.style.backgroundColor || '';
      el.dataset.mctOrigShadow = el.style.boxShadow || '';
      el.dataset.mctOrigDisplay = el.style.display || '';
      el.dataset.mctOrigOpacity = el.style.opacity || '';
      el.dataset.mctOrigFilter = el.style.filter || '';
    }
    const key = rowColor(row);
    const color = colorOf(key);
    if (color) {
      el.style.backgroundColor = color.bg;
      el.style.boxShadow = `inset 4px 0 0 0 ${color.hex}`;
      el.dataset.mctColor = color.key;
      try { const box = el.closest && el.closest('li, [role="listitem"]'); if (box) box.dataset.mctColor = color.key; } catch (e) { /* 忽略 */ }
    } else {
      el.style.backgroundColor = el.dataset.mctOrigBg;
      el.style.boxShadow = el.dataset.mctOrigShadow;
      delete el.dataset.mctColor;
    }
    const match = matchFilter(row);
    if (match) {
      el.style.display = el.dataset.mctOrigDisplay;
      el.style.opacity = el.dataset.mctOrigOpacity;
      el.style.filter = el.dataset.mctOrigFilter;
    } else if (hideMode) {
      el.style.display = 'none';
      el.style.opacity = el.dataset.mctOrigOpacity;
      el.style.filter = el.dataset.mctOrigFilter;
    } else {
      // 灰掉其他对话，但仍可点击选择；再点同色圆点或 Esc 恢复
      el.style.display = el.dataset.mctOrigDisplay;
      el.style.opacity = '0.35';
      el.style.filter = 'grayscale(1)';
      el.style.pointerEvents = 'auto';
    }
  }

  // 行快照差分：改名后 React 常重挂载整行，按元素追踪会失效；
  // 恰好一个带色标题消失 + 一个无色新标题出现在相邻位置 => 判定改名并迁移颜色（覆盖手动原生改名）
  let prevRowSnapshot = null;
  function migrateRenamedBySnapshot(rows) {
    const cur = rows.map((r) => ({ title: rowTitle(r.el).trim(), color: rowColor(r), row: r }));
    if (prevRowSnapshot && prevRowSnapshot.length === cur.length && cur.length >= 2) {
      const prevTitles = new Set(prevRowSnapshot.map((x) => x.title));
      const curTitles = new Set(cur.map((x) => x.title));
      const gone = prevRowSnapshot.filter((x) => x.title && x.color && !curTitles.has(x.title));
      const appeared = cur.filter((x) => x.title && !x.color && !prevTitles.has(x.title) && !isJunkTitle(x.title));
      if (gone.length === 1 && appeared.length === 1) {
        const g = gone[0], a = appeared[0];
        if (true) { // 唯一消失+唯一出现即改名，行移位不影响
          if (g.color) writeTagForRow(a.row, g.color, a.title);
          delete tags['title:' + g.title]; // 旧键删除，不留残余
          pushRenameBridge(g.title, [a.title], g.color);
          saveTags();
          a.color = g.color;
        }
      }
    }
    // 改名编辑中/标题异常时不更新快照，避免中间态污染差分基准（回车瞬间颜色掉的根因之一）
    const editing = typeof isNativeRenameQuiet === 'function' && isNativeRenameQuiet();
    const hasJunk = cur.some((x) => !x.title || isJunkTitle(x.title));
    const coloredGonePending = prevRowSnapshot && prevRowSnapshot.some(x => x.title && x.color && !cur.some(c => c.title === x.title)) &&
      !cur.some(c => c.title && !c.color && !prevRowSnapshot.some(p => p.title === c.title));
    if (!editing && !hasJunk && !coloredGonePending) {
      prevRowSnapshot = cur.map((x) => ({ title: x.title, color: x.color }));
    }
  }
  function applyAll() {
    const rows = findRows();
    migrateRenamedBySnapshot(rows);
    // 先检测同一行 DOM 元素的标题是否因翻译/改名发生变化，自动绑定别名并同步颜色
    for (const row of rows) {
      const t = rowTitle(row.el);
      if (!t) continue;
      const tk = 'title:' + t;
      const memBox = row.el.closest('li, [role="listitem"]') || row.el;
      const curCol = rowColor(row);
      if (curCol) {
        rowColorMemory.set(memBox, { color: curCol, title: t });
      } else {
        const mem = rowColorMemory.get(memBox);
        if (mem && mem.title && mem.title !== t && renameBridges.some((b) => b.oldTitle === mem.title && Date.now() - b.at < 10 * 60 * 1000)) {
          pushRenameBridge(mem.title, [t], mem.color);
          writeTagForRow(row, mem.color, t);
          linkTitleKeys('title:' + mem.title, tk, mem.color);
          saveTags();
          rowColorMemory.set(memBox, { color: mem.color, title: t });
        }
      }
      const prev = lastTitleKeyByEl.get(row.el);
      if (prev && prev !== tk) {
        const prevTitle = prev.slice(6);
        const stillElsewhere = rows.some((r2) => r2.el !== row.el && rowTitle(r2.el) === prevTitle);
        if (!stillElsewhere) linkTitleKeys(prev, tk, curCol);
      }
      lastTitleKeyByEl.set(row.el, tk);
    }
    let hideMode = settings.filterMode === 'hide';
    if (activeFilter && hideMode) {
      const matches = rows.filter((r) => matchFilter(r)).length;
      if (rows.length > 0 && matches === 0) {
        // 隐藏模式下零匹配会把列表全藏掉，自动取消筛选
        activeFilter = null;
        hideMode = false;
        toast('这个颜色还没有标记，已恢复全部');
      }
    }
    for (const row of rows) applyToRow(row, hideMode);
    if (rows.length !== lastRowCount) {
      lastRowCount = rows.length;
      console.debug('[颜色标记] 识别到对话行:', rows.length);
    }
    ensureTimeline(rows);
    syncRealCatCounts(rows, false);
    return rows;
  }

  // 按左侧当前真实存在的会话行统计各分类标记数：一行只算一次，与左侧实际显示的标记颜色对齐
  let lastRealCountsJson = '';
  function syncRealCatCounts(rows, force) {
    const counts = {};
    const seen = new Set();
    for (const r of rows || []) {
      if (!r || !r.el) continue;
      const idKey = r.id || extractId(r.el) || ('title:' + rowTitle(r.el));
      if (seen.has(idKey)) continue;
      seen.add(idKey);
      const val = rowColor(r);
      if (!val) continue;
      let ck = val;
      if (String(val).startsWith('custom:')) {
        const hex = String(val).slice(7).toLowerCase();
        const mc = getCategories().find((c) => String(c.hex || '').toLowerCase() === hex);
        if (!mc) continue;
        ck = mc.key;
      }
      counts[ck] = (counts[ck] || 0) + 1;
    }
    const json = JSON.stringify(counts);
    if (force || json !== lastRealCountsJson) {
      lastRealCountsJson = json;
      try { chrome.storage.local.set({ mctRealCatCounts: counts }, () => { void chrome.runtime.lastError; }); } catch (e) { /* 忽略 */ }
    }
    return counts;
  }

  // ---------- 原生右键功能桥接 ----------
  // 顺序尝试：行内“…”菜单按钮（完整 pointerdown 序列，兼容 Radix 菜单）
  // 仅通过行内「…」按钮打开原生下拉菜单。
  function isVisibleEl(el) {
    if (!el || !el.getBoundingClientRect) return false;
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom < 0 || r.right < 0 || r.top > window.innerHeight || r.left > window.innerWidth) return false;
    try {
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    } catch (e) { /* 忽略 */ }
    return true;
  }
  function hoverEl(el) {
    const r = el.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, view: window,
      clientX: Math.round(r.left + Math.min(40, r.width / 2)), clientY: Math.round(r.top + r.height / 2) };
    for (const t of ['pointerover', 'mouseover', 'pointermove', 'mousemove']) {
      try {
        const Ev = t.startsWith('pointer') && window.PointerEvent ? PointerEvent : MouseEvent;
        el.dispatchEvent(new Ev(t, { ...opts, pointerId: 1, isPrimary: true }));
      } catch (e) { /* 忽略 */ }
    }
  }
  // 完整按下一次（pointerdown→click 各一次），Radix 触发器靠 pointerdown 打开；
  // 不能再额外调 el.click()，否则菜单开了又被 toggle 关掉
  function pressEl(el) {
    const r = el.getBoundingClientRect();
    const opts = { bubbles: true, cancelable: true, view: window,
      clientX: Math.round(r.left + r.width / 2), clientY: Math.round(r.top + r.height / 2),
      button: 0, buttons: 1, pointerId: 1, isPrimary: true, pointerType: 'mouse' };
    try { el.dispatchEvent(new PointerEvent('pointerdown', opts)); } catch (e) { /* 忽略 */ }
    try { el.dispatchEvent(new MouseEvent('mousedown', opts)); } catch (e) { /* 忽略 */ }
    try { el.dispatchEvent(new PointerEvent('pointerup', { ...opts, buttons: 0 })); } catch (e) { /* 忽略 */ }
    try { el.dispatchEvent(new MouseEvent('mouseup', { ...opts, buttons: 0 })); } catch (e) { /* 忽略 */ }
  }
  function findRowOptionsBtn(row) {
    const rowRect = row.el.getBoundingClientRect();
    // 行自身若就是菜单触发器（aria-haspopup=menu），直接可用
    if (row.el.getAttribute && row.el.getAttribute('aria-haspopup') === 'menu') return row.el;
    const scopes = [row.el];
    if (row.el.parentElement && row.el.parentElement.querySelectorAll) scopes.push(row.el.parentElement);
    let btns = [];
    for (const sc of scopes) {
      for (const b of sc.querySelectorAll('button, [role="button"], [aria-haspopup="menu"]')) {
        if (!btns.includes(b)) btns.push(b);
      }
    }
    let fallback = null;
    for (const b of btns) {
      if (isOurs(b)) continue;
      // 非悬停时“…”按钮常处于 opacity:0 / visibility:hidden，仍保留占位与点击能力，此处只排除 display:none
      const bcs = (() => { try { return getComputedStyle(b); } catch (e) { return null; } })();
      if (bcs && bcs.display === 'none') continue;
      if (!b.getBoundingClientRect) continue;
      const label = ((b.getAttribute('aria-label') || '') + ' ' + (b.title || '') + ' ' + (b.textContent || '')).trim();
      const br = b.getBoundingClientRect();
      // 必须纵向与本行重叠、尺寸是行内小按钮且在行的横向范围内，防止父级搜索误拿相邻行的「…」按钮
      const inRowVert = br.height > 0 && br.bottom > rowRect.top + 2 && br.top < rowRect.bottom - 2;
      const smallBtn = br.width > 0 && br.width <= 48;
      const inRowHoriz = br.left >= rowRect.left - 4 && br.right <= rowRect.right + 16;
      if (!inRowVert || !smallBtn || !inRowHoriz) continue;
      const rightEdge = br.left >= rowRect.right - 72;
      if (b.getAttribute('aria-haspopup') === 'menu' || /更多|选项|菜单|more|options|menu|\.\.\.|…|Side chat/i.test(label)) return b;
      if (rightEdge) fallback = b;
    }
    return fallback;
  }
  // 只走行内「…」下拉按钮，不发 contextmenu（避免原生右键菜单闪现）
  function openNativeMenu(row) {
    hoverEl(row.el);
    const btn = findRowOptionsBtn(row);
    if (!btn) return null;
    const prevCss = { opacity: btn.style.opacity, visibility: btn.style.visibility, pointerEvents: btn.style.pointerEvents };
    btn.style.opacity = '1';
    btn.style.visibility = 'visible';
    btn.style.pointerEvents = 'auto';
    try { pressEl(btn); } finally {
      btn.style.opacity = prevCss.opacity;
      btn.style.visibility = prevCss.visibility;
      btn.style.pointerEvents = prevCss.pointerEvents;
      try { if (document.activeElement && !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName) && btn.contains(document.activeElement)) document.activeElement.blur(); } catch (e) { /* 忽略 */ }
      try { btn.blur(); } catch (e) { /* 忽略 */ }
    }
    return 'options-btn';
  }
  // 只在已弹出的菜单/浮层里找菜单项，优先 role=menuitem 或按钮本体，避免误点内部小 span 或页面其他文字
  function findNativeMenuItem(labels) {
    const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
    const pools = [];
    const push = (el, inMenu) => { if (el && !pools.some((p) => p.el === el)) pools.push({ el, inMenu }); };

    for (const el of deepCollect('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]')) push(el, true);
    for (const el of deepCollect('[role="menu"], [data-radix-menu-content], [data-radix-popper-content-wrapper]')) {
      if (!isVisibleEl(el)) continue;
      for (const b of el.querySelectorAll('button, [role="button"], li, a')) push(b, true);
    }
    // 兜底：固定/绝对定位且高 z-index 的小菜单按钮（不在侧栏对话行里）
    for (const el of deepCollect('button, li[role], div[role="menu"] button')) {
      if (!isOurs(el)) push(el, false);
    }

    let best = null;
    for (const { el, inMenu } of pools) {
      if (isOurs(el) || !isVisibleEl(el)) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width > 420 || rect.height > 90) continue;
      const text = norm([el.getAttribute('aria-label') || '', el.innerText || el.textContent || ''].join(' ')).split('\n')[0].trim();
      const fullText = norm(el.textContent || '');
      if (!text && !fullText) continue;
      if (!inMenu) {
        const cs = getComputedStyle(el);
        let floatPopup = cs.position === 'fixed' || cs.position === 'absolute';
        let p = el.parentElement, depth = 0;
        while (!floatPopup && p && depth++ < 6) {
          const pcs = getComputedStyle(p);
          if ((pcs.position === 'fixed' || pcs.position === 'absolute') && Number(pcs.zIndex) > 100) { floatPopup = true; break; }
          p = p.parentElement;
        }
        if (!floatPopup) continue;
      }
      for (let i = 0; i < labels.length; i++) {
        const l = labels[i];
        const candidates = [...new Set([text, fullText, norm(el.getAttribute('aria-label') || '')].filter(Boolean))];
        let score = 0;
        for (const candRaw of candidates) {
          const tl = candRaw.toLowerCase(), ll = l.toLowerCase();
          if (tl.length > 40) continue;
          let sc = 0;
          if (tl === ll) sc = 1000 - i * 5;
          else if (tl.startsWith(ll)) sc = 700 - i * 5;
          else if (tl.includes(ll)) sc = 400 - i * 5;
          if (sc > score) score = sc;
        }
        if (score > 0) {
          if (el.getAttribute('role') === 'menuitem' || el.tagName === 'BUTTON') score += 50;
          if (!best || score > best.score || (score === best.score && text.length < best.text.length)) {
            best = { el, score, text };
          }
          break;
        }
      }
    }
    return best ? best.el : null;
  }
  // 打开原生菜单：优先行内「…」下拉；仅在确认菜单未打开时才补 click（避免把已开的菜单点关）；再退到 Shift+contextmenu
  function isNativeMenuOpen() {
    return deepCollect('[role="menu"], [data-radix-menu-content], [data-radix-dropdown-menu-content], [role="menuitem"]').some((el) => isVisibleEl(el) && !isOurs(el));
  }
  let menuClipTimer = null;
  function setMenuClip(on) {
    clearTimeout(menuClipTimer);
    document.documentElement.classList.toggle('mct-menu-clip', !!on);
    if (on) menuClipTimer = setTimeout(() => document.documentElement.classList.remove('mct-menu-clip'), 2500);
  }
  function withNativeMenu(row, labels, onFound, onFail) {
    closeMenu();
    closePanel();
    setMenuClip(true);
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    // 记录打开前已存在的菜单项，之后只认新出现的，避免点到残留菜单/别的对话的菜单
    const preExistingItems = new Set(deepCollect('[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]'));
    const waitItem = async (timeoutMs) => {
      const start = Date.now();
      while (Date.now() - start < timeoutMs) {
        const foundItem = findNativeMenuItem(labels);
        const item = (foundItem && !preExistingItems.has(foundItem)) ? foundItem : null;
        if (item) return item;
        await sleep(50);
      }
      return null;
    };
    const escClose = () => {
      try { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); } catch (e) { /* 忽略 */ }
    };
    (async () => {
      openNativeMenu(row);
      let item = await waitItem(500);
      if (!item && !isNativeMenuOpen()) {
        // 只有确认菜单确实没打开时才补一次 click，绝不在菜单已展开时再 click 把它关掉
        const btn = findRowOptionsBtn(row);
        if (btn) {
          const prevOpacity = btn.style.opacity, prevVis = btn.style.visibility;
          btn.style.opacity = '1'; btn.style.visibility = 'visible';
          try { btn.click(); } finally { btn.style.opacity = prevOpacity; btn.style.visibility = prevVis; }
          item = await waitItem(450);
        }
      }
      if (!item) {
        // 备用：带 Shift 的 contextmenu 会绕过我们自己的右键菜单拦截，直接触发 Muse 原生右键菜单
        if (isNativeMenuOpen()) escClose();
        await sleep(120);
        const r = row.el.getBoundingClientRect();
        const ev = new MouseEvent('contextmenu', {
          bubbles: true, cancelable: true, view: window, button: 2, buttons: 2, shiftKey: true,
          clientX: Math.round(r.left + Math.min(80, r.width / 3)), clientY: Math.round(r.top + r.height / 2)
        });
        row.el.dispatchEvent(ev);
        item = await waitItem(650);
      }
      // 下拉菜单关闭后 Radix 会把焦点还给触发按钮，导致蓝框常亮；分两次延迟 blur 清掉焦点残留
      const clearTriggerFocus = () => {
        try {
          const ae = document.activeElement;
          if (ae && /^(INPUT|TEXTAREA)$/.test(ae.tagName)) return;
          const btn = findRowOptionsBtn(row);
          if (btn && ae && (ae === btn || btn.contains(ae))) ae.blur();
        } catch (e) { /* 忽略 */ }
      };
      if (item) {
        rlog('menu-item-found', { label: (item.textContent || '').trim().slice(0, 30) });
        item.click();
        clearTriggerFocus();
        setTimeout(() => setMenuClip(false), 400);
        setTimeout(clearTriggerFocus, 40);
        setTimeout(clearTriggerFocus, 220);
        onFound && onFound(item);
      } else {
        rlog('menu-item-not-found', { menuOpen: isNativeMenuOpen() });
        if (isNativeMenuOpen()) escClose();
        setTimeout(() => setMenuClip(false), 180);
        setTimeout(clearTriggerFocus, 40);
        setTimeout(clearTriggerFocus, 220);
        onFail && onFail();
      }
    })().catch((err) => {
      setMenuClip(false);
      console.warn('[颜色标记] 原生菜单调用异常:', err);
      onFail && onFail();
    });
  }
  let lastMenuFailToastAt = 0;
  function menuFailToast(msg, ms) {
    const now = Date.now();
    if (now - lastMenuFailToastAt < 8000) return;
    lastMenuFailToastAt = now;
    toast(msg, ms);
  }
  function nativeAction(row, labels, doneMsg) {
    const opTitle = rowTitle(row.el).trim();
    const isPin = labels === PIN_LABELS || (Array.isArray(labels) && labels.some((l) => /别针|pin/i.test(l)));
    withNativeMenu(row, labels, () => {
      if (doneMsg) toast(doneMsg);
      setTimeout(applyAll, 600);
    }, () => {
      menuFailToast('没打开原生菜单，可 Shift+右键 在原生菜单里手动操作', 4000);
    });
  }
  // 存档/取消存档双向切换：菜单里哪个文案存在就点哪个；刚存档消失的会话在短时间内再按快捷键自动找回恢复
  const ARCHIVE_LABELS = ['取消存档', '取消归档', '取消封存', 'Unarchive', '存档', '归档', 'Archive'];
  let lastArchivedInfo = null;
  function archiveRowToggle(row) {
    if (!row) return;
    const title = rowTitle(row.el).trim();
    withNativeMenu(row, ARCHIVE_LABELS, (item) => {
      const t = ((item && item.textContent) || '').trim();
      if (/取消|unarchive/i.test(t)) {
        lastArchivedInfo = null;
        toast('已取消存档');
      } else {
        lastArchivedInfo = { title, at: Date.now() };
        toast('已存档（再按一次存档键可恢复）');
      }
      setTimeout(applyAll, 600);
    }, () => {
      menuFailToast('没打开原生菜单，可 Shift+右键 手动操作', 4000);
    });
  }
  function restoreLastArchived() {
    const info = lastArchivedInfo;
    if (!info) return;
    const findRowByTitle = () => findRows().find((r) => rowTitle(r.el).trim() === info.title) || null;
    const finishOnRow = (found) => {
      if (!found) return false;
      archiveRowToggle(found);
      return true;
    };
    if (finishOnRow(findRowByTitle())) return;
    // 侧栏「已存档 / Archived」入口：点开归档列表后再找原标题
    const entry = deepCollect('button, a, [role="button"], [role="menuitem"], li, div').find((el) => {
      if (!el || !isVisibleEl(el) || isOurs(el)) return false;
      const r = el.getBoundingClientRect();
      if (r.left > window.innerWidth * 0.5 || r.width === 0) return false;
      const t = (el.textContent || '').replace(/\d+/g, '').trim();
      return /(已存档|已归档|Archived|存档)/i.test(t) && t.length <= 12 && r.height < 60;
    });
    if (entry) entry.click();
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      let found = findRowByTitle();
      if (!found) {
        const titleEl = deepCollect('li, [role="listitem"], button, a, div').find((el) => !isOurs(el) && isVisibleEl(el) && (el.textContent || '').trim() === info.title);
        if (titleEl) found = { el: titleEl.closest('li, [role="listitem"]') || titleEl, id: extractId(titleEl) };
      }
      if (found || tries >= 25) {
        clearInterval(timer);
        if (found) finishOnRow(found);
        else toast('没找到刚存档的那条会话，可在左侧已存档列表里点该行再按一次存档键', 5000);
      }
    }, 200);
  }
  // 原生改名期间保持安静：暂停全量重绘与别名自动绑定，避免改名框位置/行布局抖动
  let nativeRenameQuietUntil = 0;
  let renameLaunchAt = 0;
  function isNativeRenameQuiet() {
    const ae = document.activeElement;
    if (ae && /^(INPUT|TEXTAREA)$/.test(ae.tagName) && !isOurs(ae) &&
        !(ae.closest && ae.closest('[role="search"], form[role="search"]')) &&
        !(ae.getAttribute && /search|搜索|message|消息|输入|chat/i.test(ae.getAttribute('placeholder') || ''))) {
      const r = ae.getBoundingClientRect();
      // 只认左侧栏内的改名框；右侧聊天输入框聚焦不能算改名中，否则刷新后上色被一直堵住
      if (r.left < Math.min(480, window.innerWidth * 0.35) && r.width > 40 && r.height < 60 && r.top < window.innerHeight * 0.85) return true;
    }
    return Date.now() < nativeRenameQuietUntil;
  }
  // 原生改名完成后迁移颜色标记：侧栏行无稳定 id 时 row.id 为 'title:标题'，
  // 改标题后键随之改变，这里监听该行输入框退出、新标题落定后把原颜色写到新键并关联别名
  const trackedInputs = new WeakSet();
  const activeRenameRows = new Map(); // rowEl -> cleanup，新改名会话替换旧会话，禁止因重入保护漏追踪第二次改名
  function readEditValue(t) {
    if (!t) return '';
    const raw = (t.isContentEditable || t.getAttribute('contenteditable') === 'true') ? (t.innerText || t.textContent || '') : String(t.value ?? '');
    return raw.trim();
  }
  function isRenameEditable(t) {
    if (!t || t.nodeType !== 1 || isOurs(t)) return false;
    const editable = t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable || t.getAttribute('contenteditable') === 'true';
    if (!editable) return false;
    const type = String(t.type || '').toLowerCase();
    if (['search', 'hidden', 'submit', 'button', 'checkbox', 'radio'].includes(type)) { return false; }
    if (/search|搜索/i.test(String(t.placeholder || '') + ' ' + String(t.getAttribute('aria-label') || ''))) return false;
    if (t.closest && t.closest('[role="search"], form[role="search"]')) return false;
    const r = t.getBoundingClientRect();
    const ok = r.left < window.innerWidth * 0.6 && r.width > 30 && r.height >= 8 && r.bottom > 0 && r.top < window.innerHeight;
    if (!ok)
    return ok;
  }
  function trackNativeRenameColor(oldTitle, oldColor, rowEl, knownInput) {
    if (!oldTitle || !oldColor) return;
    if (knownInput) {
      if (trackedInputs.has(knownInput)) return;
      trackedInputs.add(knownInput);
    }
    const prevCleanup = activeRenameRows.get(rowEl);
    if (prevCleanup) prevCleanup(false); // 同一行再次改名：结束旧追踪，立刻追踪这次
    const oldTk = 'title:' + oldTitle;
    const sessionStart = Date.now();
    const startIdx = (() => { try { return findRows().findIndex((r) => r.el === rowEl); } catch (e) { return -1; } })();
    let inputEl = knownInput || null, lastVal = (inputEl && readEditValue(inputEl)) || oldTitle, inputClosedAt = 0, finished = false, cleaned = false;
    const timers = new Set();
    const later = (ms, fn) => {
      const id = setTimeout(() => { timers.delete(id); fn(); }, ms);
      timers.add(id);
    };
    if (lastVal && lastVal !== oldTitle) pushRenameBridge(oldTitle, [lastVal], oldColor);
    const eventEditTarget = (e) => {
      const path = e.composedPath ? e.composedPath() : [];
      for (const n of path) {
        if (n && n.nodeType === 1 && (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.isContentEditable || (n.getAttribute && n.getAttribute('contenteditable') === 'true'))) return n;
      }
      return e.target;
    };
    const belongsToSession = (t) => {
      if (!t || !isRenameEditable(t)) return false;
      if (inputEl) {
        if (t === inputEl) return true;
        if (inputEl.isConnected) return false;
      }
      const v = readEditValue(t);
      if (v && (v === oldTitle || v === lastVal)) return true;
      if (rowEl && rowEl.isConnected && rowEl.contains(t)) return true;
      const li = rowEl && rowEl.closest ? rowEl.closest('li, [role="listitem"]') : null;
      if (li && li.contains(t)) return true;
      return false;
    };
    const noteValue = (v) => {
      const val = String(v || '').trim();
      if (val) {
        lastVal = val;
        if (val !== oldTitle) pushRenameBridge(oldTitle, [val], oldColor);
      }
    };
    const findTargetRow = () => {
      const rows = findRows();
      if (inputEl && inputEl.isConnected) {
        const host = rows.find((r) => r.el.contains(inputEl) || (inputEl.closest && inputEl.closest('li') === r.el.closest('li')));
        if (host) return host;
      }
      if (lastVal && lastVal !== oldTitle) {
        const exact = rows.find((r) => rowTitle(r.el).trim() === lastVal);
        if (exact) return exact;
        const pref = rows.find((r) => {
          const t = rowTitle(r.el).trim();
          return t && t !== oldTitle && t.length >= 2 && lastVal.length >= 2 && (lastVal.startsWith(t) || t.startsWith(lastVal));
        });
        if (pref) return pref;
      }
      if (startIdx >= 0 && rows[startIdx]) {
        const oldStillThere = rows.some((r) => rowTitle(r.el).trim() === oldTitle);
        if (!oldStillThere && rowTitle(rows[startIdx].el).trim() !== oldTitle) return rows[startIdx];
      }
      return null;
    };
    const paintSessionRow = () => {
      const c = colorOf(oldColor);
      if (!c) return;
      const rows = findRows();
      const liHost = inputEl && inputEl.closest ? inputEl.closest('li, [role="listitem"]') : null;
      const target = (inputEl && inputEl.isConnected && rows.find((r) => r.el.contains(inputEl) || (liHost && (r.el === liHost || liHost.contains(r.el))))) ||
        (lastVal !== oldTitle && rows.find((r) => rowTitle(r.el).trim() === lastVal)) ||
        (rowEl && rowEl.isConnected && rows.find((r) => r.el === rowEl || r.el.contains(rowEl)));
      if (target && target.el && target.el.isConnected) {
        target.el.style.backgroundColor = c.bg;
        target.el.style.boxShadow = 'inset 4px 0 0 0 ' + c.hex;
      }
    };
    const onDocInput = (e) => {
      const t = eventEditTarget(e);
      const b = belongsToSession(t);
      if (!b) return;
      if (!inputEl || !inputEl.isConnected || t === inputEl) inputEl = t;
      inputClosedAt = 0;
      noteValue(readEditValue(t));
      paintSessionRow();
    };
    const onDocKey = (e) => {
      if (e.key !== 'Enter') return;
      const t = eventEditTarget(e);
      const b = belongsToSession(t);
      if (!b) return;
      if (!inputEl || !inputEl.isConnected) inputEl = t;
      noteValue(readEditValue(t));
      for (const d of [30, 120, 300, 600, 1200, 2000]) later(d, () => { nativeRenameQuietUntil = 0; commitNow(); paintSessionRow(); });
    };
    const onDocFocusOut = (e) => {
      const t = eventEditTarget(e);
      if (!belongsToSession(t)) return;
      noteValue(readEditValue(t));
      if (!inputClosedAt) inputClosedAt = Date.now();
      for (const d of [50, 200, 500, 1000, 2000]) later(d, () => { nativeRenameQuietUntil = 0; commitNow(); paintSessionRow(); });
    };
    function cleanup(release) {
      if (cleaned) return;
      cleaned = true;
      document.removeEventListener('input', onDocInput, true);
      document.removeEventListener('keydown', onDocKey, true);
      document.removeEventListener('focusout', onDocFocusOut, true);
      clearInterval(poll);
      try { sessionObs.disconnect(); } catch (e) { /* ignore */ }
      for (const id of timers) clearTimeout(id);
      timers.clear();
      if (activeRenameRows.get(rowEl) === cleanup) activeRenameRows.delete(rowEl);
      if (release && inputEl && inputEl.isConnected) trackedInputs.delete(inputEl);
    }
    activeRenameRows.set(rowEl, cleanup);
    function commitNow() {
      if (finished || cleaned) return;
      // 改名框还开着且可见时不提前提交，避免把替换期的占位文字当成新标题写库
      if (inputEl && inputEl.isConnected && inputEl.getBoundingClientRect().width > 0) return;
      const found = findTargetRow();
      const visT = found ? rowTitle(found.el).trim() : '';
      const newT = [lastVal, visT].find((t) => t && !isJunkTitle(t) && t !== oldTitle) || '';
      if (!newT || isJunkTitle(newT)) return;
      finished = true;
      nativeRenameQuietUntil = 0;
      const newTk = 'title:' + newT;
      pushRenameBridge(oldTitle, [newT], oldColor);
      const keySet = new Set([oldTk, newTk, canonTitleKey(oldTk)]);
      if (visT && !isJunkTitle(visT)) keySet.add('title:' + visT);
      if (found) { const fid = stableIdForRow(found); if (fid) keySet.add(fid); }
      for (const k of [...keySet]) if (k.startsWith('title:') && isJunkTitle(k.slice(6))) keySet.delete(k);
      for (const k of keySet) tags[k] = oldColor;
      if (found) {
        lastTitleKeyByEl.set(found.el, newTk);
        const box = found.el.closest('li, [role="listitem"]') || found.el;
        rowColorMemory.set(box, { color: oldColor, title: newT });
      }
      titleAliases[newTk] = canonTitleKey(oldTk);
      titleAliases[canonTitleKey(oldTk)] = canonTitleKey(oldTk);
      saveTags();
      saveAliases();
      cleanup(false);
      applyAll();
      for (const d of [100, 300, 700, 1500, 3000]) {
        setTimeout(() => {
          nativeRenameQuietUntil = 0;
          // 若标题后来被谷歌翻译替换显示文本，把该行新出现的标题键也同步为同一颜色（用户期间手动改色则不覆盖）
          if (tags[newTk] === oldColor) {
            const cur = findRows().find((r) => rowKeys(r).includes(newTk) || rowTitle(r.el).trim() === newT);
            if (cur) { writeTagForRow(cur, oldColor); saveTags(); }
          }
          applyAll();
        }, d);
      }
    }
    document.addEventListener('input', onDocInput, true);
    document.addEventListener('keydown', onDocKey, true);
    document.addEventListener('focusout', onDocFocusOut, true);
    const sessionObs = new MutationObserver(() => {
      if (inputEl && inputEl.isConnected) {
        if (!inputClosedAt) {
          const v = readEditValue(inputEl);
          if (v && v !== lastVal) noteValue(v);
          paintSessionRow();
        }
      } else if (inputEl && !inputEl.isConnected && !inputClosedAt) {
        inputClosedAt = Date.now();
        for (const d of [60, 200, 500, 1200]) later(d, () => { nativeRenameQuietUntil = 0; commitNow(); });
      }
    });
    sessionObs.observe(document.body, { childList: true, subtree: true, characterData: true });
    const poll = setInterval(() => {
      const now = Date.now();
      if (finished || now - sessionStart > 60000) { cleanup(false); return; }
      if (!inputEl || !inputEl.isConnected) {
        const cands = deepCollect('input, textarea, [contenteditable="true"]').filter((t) => belongsToSession(t));
        const chosen = cands.find((t) => { const v = readEditValue(t); return v && (v === lastVal || v === oldTitle); });
        if (chosen) { inputEl = chosen; trackedInputs.add(chosen); noteValue(readEditValue(chosen)); }
      }
      if (inputEl && (!inputEl.isConnected || !isVisibleEl(inputEl)) && !inputClosedAt) {
        inputClosedAt = now;
        noteValue(readEditValue(inputEl));
      }
      if (inputClosedAt) {
        commitNow();
        if (now - inputClosedAt > 5000 && !cleaned) cleanup(false);
      } else if (inputEl) {
        paintSessionRow();
      }
    }, 200);
  }
  let autoDetectTimer = null;
  function scheduleAutoDetect() {
    if (autoDetectTimer) return;
    autoDetectTimer = setTimeout(() => { autoDetectTimer = null; autoDetectRenameInputs(); }, 100);
  }
  function autoDetectRenameInputs() {
    const eds = deepCollect('input, textarea, [contenteditable="true"]').filter((t) => !trackedInputs.has(t) && isRenameEditable(t));
    if (!eds.length) return;
    const rows = findRows();
    for (const ed of eds) {
      const v = readEditValue(ed);
      if (!v) continue;
      const owner = rows.find((r) => r.el.contains(ed)) || rows.find((r) => rowTitle(r.el).trim() === v);
      if (!owner) continue;
      const prevTk = lastTitleKeyByEl.get(owner.el) || '';
      const prevTitle = prevTk.startsWith('title:') ? prevTk.slice(6) : '';
      const domTitle = rowTitle(owner.el).trim();
      const cleanV = !isJunkTitle(v) ? v.trim() : '';
      const validPrev = !isJunkTitle(prevTitle) ? prevTitle.trim() : '';
      const oldTitle = validPrev || cleanV || (!isJunkTitle(domTitle) ? domTitle.trim() : '');
      const col = rowColor(owner) || tags['title:' + oldTitle] || (prevTk && tags[prevTk]) || null;
      if (oldTitle && col) trackNativeRenameColor(oldTitle, col, owner.el, ed);
    }
  }
  const onEditFocusOrInput = (e) => {
    const path = e.composedPath ? e.composedPath() : [e.target];
    for (const n of path) {
      if (!n || n.nodeType !== 1) continue;
      if (n.tagName === 'INPUT' || n.tagName === 'TEXTAREA' || n.isContentEditable || (n.getAttribute && n.getAttribute('contenteditable') === 'true')) {
        if (!trackedInputs.has(n) && isRenameEditable(n)) autoDetectRenameInputs();
        break;
      }
    }
  };
  document.addEventListener('focusin', onEditFocusOrInput, true);
  document.addEventListener('input', onEditFocusOrInput, true);

  // 只弹 Muse 原生原位改名框，不弹插件自己的橙色框，避免“跳两次”
  function triggerNativeRename(row) {
    if (Date.now() - renameLaunchAt < 1500) {
      // 重入保护：正在呼出或刚呼出时只聚焦现有输入框，不重复点开菜单
      const existing = findRenameInput(rowTitle(row.el).trim());
      if (existing) { try { existing.focus({ preventScroll: true }); } catch (e) { try { existing.focus(); } catch (e2) {} } }
      return;
    }
    renameLaunchAt = Date.now();
    const startTitle = rowTitle(row.el).trim();
    const startColor = rowColor(row);
    trackNativeRenameColor(startTitle, startColor, row.el);
    nativeRenameQuietUntil = 0;
    closeRename();
    closeMenu();
    closePanel();
    withNativeMenu(row, ['重命名', 'Rename', '改名', '编辑标题', '编辑名称'], () => {
      const oldTitle = rowTitle(row.el).trim();
      let tries = 0;
      const timer = setInterval(() => {
        tries += 1;
        const input = findRenameInput(oldTitle);
        if (input) {
          clearInterval(timer);
          rlog('native-input-shown', { tries, value: input.value });
          let wt = 0;
          const watch = setInterval(() => {
            wt += 1;
            if (!input.isConnected) { rlog('native-input-gone', { afterMs: wt * 200, active: document.activeElement && document.activeElement.tagName }); clearInterval(watch); }
            else if (wt >= 25) clearInterval(watch);
          }, 200);
          nativeRenameQuietUntil = 0;
          try { input.focus({ preventScroll: true }); } catch (e) { try { input.focus(); } catch (e2) {} }
          try { input.select(); } catch (e) { /* 忽略 */ }
        } else if (tries >= 80) { // 原生框出现慢，等足 9.6 秒
          clearInterval(timer);
        }
      }, 80);
    }, () => {
      menuFailToast('没打开原生重命名，可手动选重命名', 4000);
    });
  }
  function doNativeRename(row, newName) {
    const oldTitle = rowTitle(row.el);
    if (!newName || newName.trim() === oldTitle) return;
    newName = newName.trim();
    // 标记迁移：迁移该行全部键（ID键/标题键/别名键）且不删旧键，改名失败标记还在；
    // 同时建别名+桥接并启动追踪，React 重挂载新行也能认领颜色
    const renameColor = rowColor(row);
    if (renameColor) {
      writeTagForRow(row, renameColor, newName);
      titleAliases['title:' + newName] = canonTitleKey('title:' + oldTitle);
      titleAliases[canonTitleKey('title:' + oldTitle)] = canonTitleKey('title:' + oldTitle);
      pushRenameBridge(oldTitle, [newName], renameColor);
      saveTags();
      saveAliases();
      trackNativeRenameColor(oldTitle, renameColor, row.el);
    }
    withNativeMenu(row, ['重命名', 'Rename', '改名', '编辑标题', '编辑名称'], () => {
      fillRenameInput(newName, oldTitle);
    }, () => {
      menuFailToast('没找到原生重命名入口，可手动改名', 4000);
    });
  }
  // 找到真正的改名输入框：优先当前焦点框 / 值等于旧标题的框 / 弹窗或列表行内的输入框，
  // 严格排除侧栏 Search 搜索框与底部消息输入框
  function findRenameInput(oldTitle) {
    const bad = (i) => {
      if (isOurs(i) || !isVisibleEl(i)) return true;
      if (i.closest && i.closest('#mct-menu, #mct-panel, #mct-inline, #mct-rename')) return true;
      const type = String(i.type || '').toLowerCase();
      if (['search', 'hidden', 'submit', 'button', 'checkbox', 'radio'].includes(type)) return true;
      const ph = i.getAttribute('placeholder') || '';
      const aria = i.getAttribute('aria-label') || '';
      if (/search|搜索/i.test(ph + ' ' + aria) && !oldTitle) return true;
      if (i.closest && i.closest('form[role="search"], [role="search"]')) return true;
      return false;
    };
    const okBox = (i) => {
      const r = i.getBoundingClientRect();
      return r.width > 40 && r.height > 0 && r.left < window.innerWidth * 0.7;
    };
    const active = document.activeElement;
    if (active && active.tagName === 'INPUT' && !bad(active) && okBox(active) && active.closest && active.closest('[data-testid="hatch-thread-row"], [role="dialog"], [data-radix-dialog-content]')) return active;

    const inputs = deepCollect('input').filter((i) => !bad(i) && okBox(i) &&
      ((i.closest && i.closest('[data-testid="hatch-thread-row"], [role="dialog"], [data-radix-dialog-content]')) ||
       String(i.className || '').includes('text-subheadline')));
    // 预填了旧标题的输入框最可信（改名框通常自带原标题）
    const byOld = inputs.find((i) => oldTitle && String(i.value || '').trim() === oldTitle.trim());
    if (byOld) return byOld;
    // 弹窗里的输入框其次
    const byDialog = inputs.find((i) => i.closest && i.closest('[role="dialog"], [role="alertdialog"], [data-radix-dialog-content]'));
    if (byDialog) return byDialog;
    // 左侧列表区域内的输入框（原位改名）最后兜底
    const bySidebar = inputs.find((i) => {
      const r = i.getBoundingClientRect();
      if (r.left > window.innerWidth * 0.45) return false;
      const row = i.closest && i.closest('li, [role="listitem"], button, [data-testid="hatch-thread-row"]');
      return !!row;
    });
    return bySidebar || null;
  }
  function fillRenameInput(newName, oldTitle) {
    rlog('fill-start', { newName, oldTitle });
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      const input = findRenameInput(oldTitle || '');
      if (input) {
        rlog('fill-input-found', { tries, cls: String(input.className || '').slice(0, 80), value: input.value });
        clearInterval(timer);
        try { input.focus(); } catch (e) { /* 忽略 */ }
        try { input.select && input.select(); } catch (e) { /* 忽略 */ }
        const proto = input.tagName === 'TEXTAREA' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value');
        if (setter && setter.set) setter.set.call(input, newName);
        else input.value = newName;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        for (const type of ['keydown', 'keypress', 'keyup']) {
          input.dispatchEvent(new KeyboardEvent(type, {
            key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true,
          }));
        }
        // 原生框靠失焦提交：合成回车后补 blur/focusout，避免跳出原生框要打第二次
        setTimeout(() => {
          try { input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); } catch (e) {}
          try { input.blur(); } catch (e) {}
        }, 120);
        // 若 500ms 后输入框仍在（弹窗式改名），补点确定/保存按钮
        setTimeout(() => {
          rlog('fill-500ms-check', { connected: input.isConnected, value: input.value });
          if (!input.isConnected) { applyAll(); return; }
          const scope = input.closest('[role="dialog"], [data-radix-dialog-content], form') || input.parentElement;
          const btns = scope && scope.querySelectorAll ? scope.querySelectorAll('button') : [];
          for (const b of btns) {
            if (isOurs(b) || !isVisibleEl(b)) continue;
            const t = (b.innerText || b.textContent || '').trim();
            if (/^(确定|保存|确认|Rename|Save|OK)$/i.test(t)) { b.click(); break; }
          }
          applyAll();
        }, 500);
        rlog('fill-submitted', { value: input.value });
        toast('已提交重命名：' + newName);
        setTimeout(applyAll, 800);
      } else if (tries >= 20) {
        clearInterval(timer);
        rlog('fill-input-never-appeared');
        toast('改名框没出现，可手动输入后回车');
      }
    }, 120);
  }


  // ---------- 三角圆形色轮（PS 式：外圈色相 + 内三角饱和度/明度） ----------
  let pickerEl = null;
  function hsvToRgb(h, s, v) {
    const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
    let r = 0, g = 0, b = 0;
    if (h < 60) { r = c; g = x; } else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; } else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; } else { r = c; b = x; }
    return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
  }
  function hsvToHex(h, s, v) {
    return '#' + hsvToRgb(h, s, v).map((n) => n.toString(16).padStart(2, '0')).join('');
  }
  function hexToHsv(hex) {
    const n = parseInt(hex.slice(1), 16);
    const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
    let h = 0;
    if (d) {
      if (max === r) h = 60 * (((g - b) / d) % 6);
      else if (max === g) h = 60 * ((b - r) / d + 2);
      else h = 60 * ((r - g) / d + 4);
    }
    if (h < 0) h += 360;
    return { h, s: max ? d / max : 0, v: max };
  }
  let activePickerGetHex = null;
  let pickerDragCleanup = null;
  let activePickerKey = null;
  function closePicker() {
    activePickerGetHex = null;
    activePickerKey = null;
    if (pickerDragCleanup) { try { pickerDragCleanup(); } catch (e) { /* 忽略 */ } pickerDragCleanup = null; }
    if (pickerEl) { pickerEl.remove(); pickerEl = null; }
  }
  function showColorPicker(row, x, y, getRow, editCat) {
    const pkKey = editCat ? ('cat:' + editCat.key) : ('row:' + ((row && row.id) || 'current'));
    // 再按一次同一入口（同一分类双击 / 同一会话自定义色快捷键）直接取消并关闭色轮
    if (pickerEl && activePickerKey === pkKey) { closePicker(); return; }
    closePicker();
    activePickerKey = pkKey;
    const current = row && row.el ? rowColor(row) : null;
    const initHex = editCat && editCat.hex
      ? editCat.hex
      : (current
        ? (String(current).startsWith('custom:')
          ? current.slice(7)
          : ((getCategories().find((c) => c.key === current) || {}).hex || '#a855f7'))
        : '#a855f7');
    const hsv = hexToHsv(initHex);
    pickerEl = document.createElement('div');
    pickerEl.id = 'mct-picker';
    // 点击网页上的色轮时阻止默认焦点转移，避免右侧 Chrome 扩展弹窗因失焦被浏览器强制收起
    // 放在冒泡阶段且只 preventDefault（不 stopPropagation），画布自身的 pointerdown 选色与按钮 click 照常执行
    pickerEl.addEventListener('pointerdown', (ev) => {
      if (ev.target !== hexInputRef.el) ev.preventDefault();
    });
    pickerEl.addEventListener('mousedown', (ev) => {
      if (ev.target === hexInputRef.el) return;
      ev.preventDefault();
      ev.stopPropagation();
    });
    const hexInputRef = { el: null };
    const title = document.createElement('div');
    title.className = 'mct-picker-title';
    title.textContent = editCat
      ? ('修改分类颜色 · ' + editCat.name)
      : ('自定义颜色 · ' + (row && row.el ? rowTitle(row.el).slice(0, 24) : '当前会话'));
    pickerEl.appendChild(title);
    const tabs = document.createElement('div');
    tabs.className = 'mct-picker-tabs';
    const tabWheel = document.createElement('button');
    tabWheel.textContent = '色轮';
    tabWheel.className = 'mct-on';
    tabWheel.type = 'button';
    tabWheel.setAttribute('aria-label', '色轮');
    tabWheel.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="2.2"/><path d="M12 3.5v6.3M12 14.2v6.3M4.64 7.75l5.52 3.19M13.84 13.06l5.52 3.19M4.64 16.25l5.52-3.19M13.84 10.94l5.52-3.19"/></svg>';
    const tabPalette = document.createElement('button');
    tabPalette.type = 'button';
    tabPalette.setAttribute('aria-label', '色版');
    tabPalette.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3.5" y="3.5" width="6.5" height="6.5" rx="1.5"/><rect x="14" y="3.5" width="6.5" height="6.5" rx="1.5"/><rect x="3.5" y="14" width="6.5" height="6.5" rx="1.5"/><rect x="14" y="14" width="6.5" height="6.5" rx="1.5"/></svg>';
    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'mct-reset';
    resetBtn.setAttribute('aria-label', '复位色轮位置');
    resetBtn.innerHTML = '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>';
    resetBtn.addEventListener('click', () => {
      settings.pickerPos = null;
      applyPos(dockX, dockY);
      saveSettings();
    });
    tabs.append(tabWheel, tabPalette, resetBtn);
    pickerEl.appendChild(tabs);
    const palette = document.createElement('div');
    palette.className = 'mct-palette';
    palette.style.display = 'none';
    pickerEl.appendChild(palette);
    const canvas = document.createElement('canvas');
    canvas.width = 696; canvas.height = 696; canvas.style.width = '232px'; canvas.style.height = '232px';
    canvas.className = 'mct-wheel-canvas';
    pickerEl.appendChild(canvas);
    // 直方图式色版：色相列 × 明度行色块
    for (const light of [88, 74, 60, 47, 35, 24, 15]) {
      for (let hue = 0; hue < 360; hue += 30) {
        const sw = document.createElement('button');
        sw.className = 'mct-swatch';
        sw.style.background = `hsl(${hue},85%,${light}%)`;
        sw.title = `hsl(${hue},85%,${light}%)`;
        sw.addEventListener('click', () => {
          const c = document.createElement('canvas').getContext('2d');
          c.fillStyle = `hsl(${hue},85%,${light}%)`;
          Object.assign(hsv, hexToHsv(c.fillStyle));
          draw();
        });
        palette.appendChild(sw);
      }
    }
    for (let i = 0; i < 12; i++) {
      const g = Math.round(i * 255 / 11);
      const sw = document.createElement('button');
      sw.className = 'mct-swatch';
      sw.style.background = `rgb(${g},${g},${g})`;
      sw.addEventListener('click', () => {
        Object.assign(hsv, hexToHsv('#' + g.toString(16).padStart(2, '0').repeat(3)));
        draw();
      });
      palette.appendChild(sw);
    }
    tabWheel.addEventListener('click', () => {
      canvas.style.display = ''; palette.style.display = 'none';
      tabWheel.classList.add('mct-on'); tabPalette.classList.remove('mct-on');
    });
    tabPalette.addEventListener('click', () => {
      canvas.style.display = 'none'; palette.style.display = 'grid';
      tabPalette.classList.add('mct-on'); tabWheel.classList.remove('mct-on');
    });
    const foot = document.createElement('div');
    foot.className = 'mct-picker-foot';
    const preview = document.createElement('span');
    preview.className = 'mct-preview';
    const hexInput = document.createElement('input');
    hexInput.type = 'text';
    hexInput.className = 'mct-hex';
    hexInput.maxLength = 7;
    hexInputRef.el = hexInput;
    const okBtn = document.createElement('button');
    okBtn.textContent = '确定';
    okBtn.className = 'mct-ok';
    const cancelBtn = document.createElement('button');
    cancelBtn.textContent = '关闭';
    foot.append(preview, hexInput, okBtn, cancelBtn);
    pickerEl.appendChild(foot);
    const catSync = document.createElement('div');
    catSync.className = 'mct-cat-sync';
    pickerEl.appendChild(catSync);

    document.body.appendChild(pickerEl);
    // 固定锁定位置：始终紧贴左侧对话栏右边缘外侧 8px、距窗口顶部 20px（不随鼠标位置或入口变化）
    const initPr = pickerEl.getBoundingClientRect();
    let anchorRight = 0;
    for (const el of document.querySelectorAll('aside, nav, [role="navigation"]')) {
      if (isOurs(el)) continue;
      const sr = el.getBoundingClientRect();
      if (sr.width >= 180 && sr.width < window.innerWidth * 0.45 && sr.right < window.innerWidth * 0.6 && sr.height > window.innerHeight * 0.5) {
        anchorRight = Math.max(anchorRight, sr.right);
      }
    }
    if (!anchorRight && row && row.el && document.contains(row.el)) {
      const rr = row.el.getBoundingClientRect();
      if (rr.width > 100 && rr.left < window.innerWidth * 0.5) anchorRight = rr.right;
    }
    const dockX = Math.max(8, Math.min(anchorRight ? Math.round(anchorRight + 8) : 8, window.innerWidth - initPr.width - 8));
    const dockY = Math.max(10, Math.min(20, window.innerHeight - initPr.height - 10));
    const applyPos = (lx, ty) => {
      const nl = Math.max(0, Math.min(lx, window.innerWidth - initPr.width));
      const nt = Math.max(0, Math.min(ty, window.innerHeight - initPr.height));
      pickerEl.style.left = nl + 'px';
      pickerEl.style.top = nt + 'px';
      return { left: Math.round(nl), top: Math.round(nt) };
    };
    if (settings.pickerPos && typeof settings.pickerPos.left === 'number' && typeof settings.pickerPos.top === 'number') {
      applyPos(settings.pickerPos.left, settings.pickerPos.top);
    } else {
      applyPos(dockX, dockY);
    }

    // 标题栏拖放移动色轮，松手记住位置；双击标题栏复位到默认锁定位置
    title.title = '按住拖动移动色轮 · 双击复位到默认位置';
    let dragState = null;
    const onDragMove = (ev) => {
      if (!dragState || !pickerEl) return;
      const dx = ev.clientX - dragState.x, dy = ev.clientY - dragState.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) dragState.moved = true;
      if (dragState.moved) applyPos(dragState.left + dx, dragState.top + dy);
    };
    const endDrag = () => {
      window.removeEventListener('pointermove', onDragMove, true);
      window.removeEventListener('pointerup', endDrag, true);
      window.removeEventListener('pointercancel', endDrag, true);
      if (dragState && dragState.moved && pickerEl) {
        const r = pickerEl.getBoundingClientRect();
        settings.pickerPos = { left: Math.round(r.left), top: Math.round(r.top) };
        saveSettings();
      }
      dragState = null;
      pickerDragCleanup = null;
    };
    pickerDragCleanup = () => {
      window.removeEventListener('pointermove', onDragMove, true);
      window.removeEventListener('pointerup', endDrag, true);
      window.removeEventListener('pointercancel', endDrag, true);
      dragState = null;
    };
    title.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || !pickerEl) return;
      ev.preventDefault();
      ev.stopPropagation();
      const r = pickerEl.getBoundingClientRect();
      dragState = { x: ev.clientX, y: ev.clientY, left: r.left, top: r.top, moved: false };
      window.addEventListener('pointermove', onDragMove, true);
      window.addEventListener('pointerup', endDrag, true);
      window.addEventListener('pointercancel', endDrag, true);
    });
    title.addEventListener('dblclick', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      settings.pickerPos = null;
      applyPos(dockX, dockY);
      saveSettings();
    });

    const CX = 116, CY = 116, RING_R = 100, RING_W = 20, TRI_R = 80;
    function triVertices() {
      const a = (hsv.h - 90) * Math.PI / 180;
      return [0, 1, 2].map((i) => {
        const ang = a + i * 2 * Math.PI / 3;
        return [CX + TRI_R * Math.cos(ang), CY + TRI_R * Math.sin(ang)];
      }); // [纯色相, 白, 黑]
    }
    function draw() {
      const ctx = canvas.getContext && canvas.getContext('2d');
      const hex = hsvToHex(hsv.h, hsv.s, hsv.v);
      preview.style.background = hex;
      if (document.activeElement !== hexInput) hexInput.value = hex;
      if (!ctx) return;
      ctx.setTransform(3, 0, 0, 3, 0, 0); // 3倍超采样 + 渐变绘制，无锯齿
      ctx.clearRect(0, 0, 232, 232);
      // 外圈色相环：conic 渐变一次成型
      ctx.beginPath();
      ctx.arc(CX, CY, RING_R + RING_W / 2, 0, Math.PI * 2);
      ctx.arc(CX, CY, RING_R - RING_W / 2, 0, Math.PI * 2, true);
      if (ctx.createConicGradient) {
        const conic = ctx.createConicGradient(-Math.PI / 2, CX, CY);
        for (let i = 0; i <= 12; i++) conic.addColorStop(i / 12, `hsl(${i * 30},100%,50%)`);
        ctx.fillStyle = conic;
      } else {
        ctx.fillStyle = '#888';
      }
      ctx.fill();
      // 内三角：纯色相底 + 白/黑线性渐变叠加，边缘抗锯齿
      const [pH, pW, pB] = triVertices();
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(pH[0], pH[1]);
      ctx.lineTo(pW[0], pW[1]);
      ctx.lineTo(pB[0], pB[1]);
      ctx.closePath();
      ctx.clip();
      ctx.fillStyle = `hsl(${hsv.h},100%,50%)`;
      ctx.fillRect(0, 0, 232, 232);
      const midWB = [(pW[0] + pB[0]) / 2, (pW[1] + pB[1]) / 2];
      let grad = ctx.createLinearGradient(pW[0], pW[1], (pH[0] + pB[0]) / 2, (pH[1] + pB[1]) / 2);
      grad.addColorStop(0, 'rgba(255,255,255,1)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 232, 232);
      grad = ctx.createLinearGradient(pB[0], pB[1], (pH[0] + pW[0]) / 2, (pH[1] + pW[1]) / 2);
      grad.addColorStop(0, 'rgba(0,0,0,1)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 232, 232);
      ctx.restore();
      // 色相标记
      const ha = (hsv.h - 90) * Math.PI / 180;
      ctx.beginPath();
      ctx.arc(CX + RING_R * Math.cos(ha), CY + RING_R * Math.sin(ha), 9, 0, 7);
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; ctx.stroke();
      const wB = 1 - hsv.v, wH = hsv.v * hsv.s, wW = hsv.v * (1 - hsv.s);
      const sx = pH[0] * wH + pW[0] * wW + pB[0] * wB;
      const sy = pH[1] * wH + pW[1] * wW + pB[1] * wB;
      ctx.beginPath();
      ctx.arc(sx, sy, 7, 0, 7);
      ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5; ctx.stroke();
      ctx.beginPath();
      ctx.arc(sx, sy, 7, 0, 7);
      ctx.strokeStyle = 'rgba(0,0,0,0.45)'; ctx.lineWidth = 1; ctx.stroke();
      syncCatUI(hex);
    }
    function syncCatUI(hex) {
      const mc = getCategories().find((c) => String(c.hex || '').toLowerCase() === hex.toLowerCase());
      catSync.classList.toggle('mct-has-cat', !!mc);
      catSync.innerHTML = '';
      const dot = document.createElement('i');
      dot.style.background = mc ? mc.hex : hex;
      const txt = document.createElement('span');
      txt.textContent = editCat
        ? ('对应分类：' + editCat.name + '（正在改分类色）')
        : (mc ? ('对应分类：' + mc.name + ' · 确定后归入该分类') : '未对应现有分类 · 确定后作为自定义色');
      catSync.append(dot, txt);
    }
    function pick(ev) {
      const rect = canvas.getBoundingClientRect();
      const px = (ev.clientX - rect.left) * 232 / rect.width;
      const py = (ev.clientY - rect.top) * 232 / rect.height;
      const dx = px - CX, dy = py - CY;
      const dist = Math.hypot(dx, dy);
      if (dist > TRI_R + 6) {
        hsv.h = (Math.atan2(dy, dx) * 180 / Math.PI + 90 + 360) % 360;
      } else {
        const [pH, pW, pB] = triVertices();
        const den = (pW[1] - pB[1]) * (pH[0] - pB[0]) + (pB[0] - pW[0]) * (pH[1] - pB[1]);
        let wH = ((pW[1] - pB[1]) * (px - pB[0]) + (pB[0] - pW[0]) * (py - pB[1])) / den;
        let wW = ((pB[1] - pH[1]) * (px - pB[0]) + (pH[0] - pB[0]) * (py - pB[1])) / den;
        let wB = 1 - wH - wW;
        wH = Math.max(0, wH); wW = Math.max(0, wW); wB = Math.max(0, wB);
        const sum = wH + wW + wB || 1;
        wH /= sum; wW /= sum; wB /= sum;
        hsv.v = 1 - wB;
        hsv.s = (wH + wW) > 0 ? wH / (wH + wW) : 0;
      }
      draw();
    }
    let dragging = false;
    canvas.addEventListener('pointerdown', (ev) => {
      dragging = true;
      try { canvas.setPointerCapture(ev.pointerId); } catch (e) { /* 忽略 */ }
      pick(ev);
    });
    canvas.addEventListener('pointermove', (ev) => { if (dragging) pick(ev); });
    canvas.addEventListener('pointerup', () => { dragging = false; });
    canvas.addEventListener('pointercancel', () => { dragging = false; });
    hexInput.addEventListener('change', () => {
      const v = hexInput.value.trim();
      if (/^#[0-9a-fA-F]{6}$/.test(v)) {
        Object.assign(hsv, hexToHsv(v));
        draw();
      }
    });
    okBtn.addEventListener('click', () => {
      const hex = hsvToHex(hsv.h, hsv.s, hsv.v);
      if (editCat) {
        settings.categories = getCategories().map((c) => ({ key: c.key, name: c.name, hex: c.hex }));
        const item = settings.categories.find((c) => c.key === editCat.key);
        if (item) item.hex = hex;
        editCat.hex = hex;
        settings.catPresetV = 5;
        saveSettings();
        applyAll();
        toast('已把「' + editCat.name + '」的颜色改为 ' + hex);
        closePicker();
        return;
      }
      const target = (getRow && getRow()) || row;
      const matchedCat = getCategories().find((c) => String(c.hex || '').toLowerCase() === hex.toLowerCase());
      if (matchedCat) {
        assignTagToRow(target, matchedCat.key);
        applyAll();
        toast('已归入分类「' + matchedCat.name + '」并同步颜色');
      } else {
        assignTagToRow(target, 'custom:' + hex);
        applyAll();
        toast('已标记自定义颜色 ' + hex);
      }
      closePicker();
    });
    cancelBtn.addEventListener('click', closePicker);
    activePickerGetHex = () => hsvToHex(hsv.h, hsv.s, hsv.v);
    draw();
  }

  // 与 Alt+Q 面板共用的横向色点排：单击=标记该分类（延时 240ms 以便区分双击），双击=修改该分类本身的颜色
  function buildColorDotsBar(getTarget, onDone) {
    const bar = document.createElement('div');
    bar.className = 'mct-panel-colors';
    bar.style.flexWrap = 'wrap';
    bar._dotEntries = [];
    const curRow = getTarget();
    const curColor = curRow ? rowColor(curRow) : null;
    for (const cat of getCategories()) {
      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'mct-panel-dot' + (curColor === cat.key ? ' mct-on' : '');
      dot.style.setProperty('background', cat.hex, 'important');
      dot.dataset.catKey = cat.key;
      dot.title = '单击标记「' + cat.name + '」 · 双击修改这个分类的颜色';
      let clickTimer = null;
      dot.addEventListener('click', (e) => {
        e.stopPropagation();
        clearTimeout(clickTimer);
        clickTimer = setTimeout(() => {
          clickTimer = null;
          const target = getTarget();
          if (!target) return;
          assignTagToRow(target, cat.key);
          applyAll();
          if (onDone) onDone();
          toast('已标记：' + cat.name);
        }, 240);
      });
      dot.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        clearTimeout(clickTimer);
        clickTimer = null;
        const live = getCategories().find((c) => c.key === cat.key) || cat;
        const target = getTarget();
        const rect = dot.getBoundingClientRect();
        const px = Math.max(12, Math.min(rect.left, window.innerWidth - 268));
        const py = Math.max(12, Math.min(window.innerHeight * 0.18, window.innerHeight - 520));
        if (onDone) onDone();
        toast('改分类颜色请点扩展弹窗里的分类圆点');
      });
      bar._dotEntries.push({ dot, key: cat.key });
      bar.appendChild(dot);
    }
    const wheel = document.createElement('button');
    wheel.type = 'button';
    wheel.className = 'mct-panel-dot mct-wheel';
    wheel.title = '自定义颜色（标记为任意颜色）…';
    wheel.addEventListener('click', (e) => {
      e.stopPropagation();
      const target = getTarget();
      const rect = wheel.getBoundingClientRect();
      const px = Math.max(12, Math.min(rect.left, window.innerWidth - 268));
      if (onDone) onDone();
      toast('自定义颜色已移到扩展弹窗');
    });
    bar.appendChild(wheel);
    return bar;
  }

  // ---------- 右键菜单 ----------
  function closeMenu() {
    if (menuEl) {
      menuEl.remove();
      menuEl = null;
    }
  }
  function menuButton(label, onClick, opts = {}) {
    const btn = document.createElement('button');
    if (opts.dot) {
      const dot = document.createElement('span');
      dot.className = 'mct-dot';
      dot.style.background = opts.dot;
      btn.appendChild(dot);
    }
    btn.appendChild(document.createTextNode(label));
    if (opts.check) {
      const check = document.createElement('span');
      check.className = 'mct-check';
      check.textContent = '✓';
      btn.appendChild(check);
    }
    if (opts.key) {
      const k = document.createElement('span');
      k.className = 'mct-key';
      k.textContent = opts.key;
      btn.appendChild(k);
    }
    btn.addEventListener('click', onClick);
    return btn;
  }

  // 统一的“置顶”原生菜单匹配词（Muse 原生菜单可能显示“别针”或“置顶”）
  const PIN_LABELS = ['取消置顶', '置顶', '取消别针', '别针', 'Unpin', 'Pin'];
  // 面板内二次点击确认，替代原生 window.confirm（原生弹窗会阻塞定时器或被浏览器拦截）
  function confirmPanelBtn(label, confirmText, onConfirm, extraClass) {
    const btn = document.createElement('button');
    btn.className = 'mct-panel-btn' + (extraClass ? ' ' + extraClass : '');
    btn.textContent = label;
    let armed = false, timer = null;
    const reset = () => { armed = false; btn.textContent = label; btn.classList.remove('mct-armed'); };
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!armed) {
        armed = true;
        btn.textContent = typeof confirmText === 'function' ? confirmText() : confirmText;
        btn.classList.add('mct-armed');
        timer = setTimeout(reset, 3500);
      } else {
        clearTimeout(timer);
        reset();
        onConfirm();
      }
    });
    return btn;
  }

  function renderMenuCategories(wrap, row, editKey) {
    if (wrap._ct) { clearTimeout(wrap._ct); wrap._ct = null; }
    wrap.innerHTML = '';
    const cats = getCategories();
    const current = rowColor(row);
    cats.forEach((cat, idx) => {
      const item = document.createElement('div');
      item.className = 'mct-cat-row' + (current === cat.key ? ' mct-on' : '');
      item.dataset.catKey = cat.key;
      item.title = '点击标记此颜色；双击重命名分类';

      const dot = document.createElement('span');
      dot.className = 'mct-cat-dot';
      dot.style.background = cat.hex;
      item.appendChild(dot);

      if (editKey === cat.key) {
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'mct-cat-input';
        input.value = cat.name;
        input.dataset.mctEdit = '1';
        item.appendChild(input);
        item.addEventListener('click', (e) => e.stopPropagation());
        let done = false;
        const finish = (save) => {
          if (done) return;
          done = true;
          const v = input.value.trim();
          if (save && v) {
            const list = Array.isArray(settings.categories) ? settings.categories : [];
            const target = list.find((c) => c.key === cat.key);
            if (target) target.name = v;
            settings.names = { ...(settings.names || {}), [cat.key]: v };
            saveSettings();
          }
          renderMenuCategories(wrap, row);
        };
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); finish(true); }
          else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
          e.stopPropagation();
        }, true);
        input.addEventListener('blur', () => finish(true));
        setTimeout(() => { if (input.isConnected) { input.focus(); input.select(); } }, 0);
        wrap.appendChild(item);
        return; // 编辑状态下不挂载普通点击和右侧按钮
      }

      const name = document.createElement('span');
      name.className = 'mct-cat-name';
      name.textContent = cat.name;
      item.appendChild(name);

      const tools = document.createElement('span');
      tools.className = 'mct-cat-tools';
      const mkTool = (txt, tip, fn) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'mct-cat-tool'; b.textContent = txt; b.title = tip;
        b.addEventListener('click', (e) => { e.stopPropagation(); e.preventDefault(); fn(); });
        b.addEventListener('pointerdown', (e) => e.stopPropagation());
        return b;
      };
      const persistList = () => {
        // 以当前显示顺序为基准写回 settings.categories
        settings.categories = getCategories().map((c) => ({ key: c.key, name: c.name, hex: c.hex }));
      };
      tools.appendChild(mkTool('↑', '上移分类', () => {
        if (idx <= 0) return;
        persistList();
        const arr = settings.categories;
        [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
        saveSettings();
        renderMenuCategories(wrap, row);
      }));
      tools.appendChild(mkTool('↓', '下移分类', () => {
        if (idx >= cats.length - 1) return;
        persistList();
        const arr = settings.categories;
        [arr[idx + 1], arr[idx]] = [arr[idx], arr[idx + 1]];
        saveSettings();
        renderMenuCategories(wrap, row);
      }));
      tools.appendChild(mkTool('×', '删除此分类（对话上该颜色标记会一并清除）', () => {
        persistList();
        settings.categories = settings.categories.filter((c) => c.key !== cat.key);
        if (settings.names && settings.names[cat.key]) {
          const nn = { ...settings.names }; delete nn[cat.key]; settings.names = nn;
        }
        let changed = false;
        for (const k of Object.keys(tags)) if (tags[k] === cat.key) { delete tags[k]; changed = true; }
        if (changed) { renameBridges.length = 0; rowColorMemory = new WeakMap(); saveTags(); }
        saveSettings();
        applyAll();
        renderMenuCategories(wrap, row);
      }));
      item.appendChild(tools);

      item.addEventListener('click', (e) => {
        if (e.detail >= 2) return;
        if (wrap._ct) clearTimeout(wrap._ct);
        wrap._ct = setTimeout(() => {
          wrap._ct = null;
          assignTagToRow(row, cat.key);
          applyAll();
          closeMenu();
        }, 230);
      });
      item.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (wrap._ct) { clearTimeout(wrap._ct); wrap._ct = null; }
        renderMenuCategories(wrap, row, cat.key);
      });
      wrap.appendChild(item);
    });

    // 新增分类项
    const addBtn = document.createElement('button');
    addBtn.type = 'button';
    addBtn.className = 'mct-panel-btn mct-cat-add';
    addBtn.textContent = '＋ 新增分类';
    addBtn.title = '新增一个颜色分类（新增后可直接输入名称）';
    addBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const extraColors = ['#14b8a6', '#eab308', '#ec4899', '#6366f1', '#84cc16', '#f43f5e', '#0ea5e9', '#d946ef'];
      const palette = COLORS.map((c) => c.hex).concat(extraColors);
      const hex = palette[cats.length % palette.length];
      const key = 'cat_' + Date.now().toString(36) + Math.floor(Math.random() * 999).toString(36);
      settings.categories = getCategories().map((c) => ({ key: c.key, name: c.name, hex: c.hex }));
      settings.categories.push({ key, name: '新分类', hex });
      saveSettings();
      renderMenuCategories(wrap, row, key);
    });
    wrap.appendChild(addBtn);
  }

  function showMenu(x, y, row, colorOnly) {
    closeMenu();
    closePanel();
    closeRename();
    menuEl = document.createElement('div');
    menuEl.id = 'mct-menu';

    // 与 Alt+Q「当前会话」面板一致的头部：标题 + 清除按钮
    const headRow = document.createElement('div');
    headRow.className = 'mct-menu-head';
    const head = document.createElement('div');
    head.className = 'mct-panel-title';
    head.textContent = '当前会话 · ' + (rowTitle(row.el).slice(0, 36) || '');
    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'mct-panel-clear';
    clearBtn.textContent = '清除';
    clearBtn.title = '清除此对话的颜色标记';
    clearBtn.addEventListener('click', () => {
      removeTagFromRow(row);
      applyAll();
      closeMenu();
    });
    headRow.append(head, clearBtn);
    menuEl.appendChild(headRow);

    // 颜色区：与 Alt+Q 一致的横向圆点排（单击标记、双击圆点改该分类颜色），不再放分类管理列表
    menuEl.appendChild(buildColorDotsBar(() => row, closeMenu));

    if (!colorOnly) {
    const sep = document.createElement('div');
    sep.className = 'mct-sep';
    menuEl.appendChild(sep);

    // 与 Alt+Q 面板一致的操作项
    const pinBtn = document.createElement('button');
    pinBtn.className = 'mct-panel-btn';
    pinBtn.textContent = '置顶 / 取消置顶';
    pinBtn.addEventListener('click', () => {
      nativeAction(row, PIN_LABELS, '已切换置顶');
    });
    const renBtn = document.createElement('button');
    renBtn.className = 'mct-panel-btn';
    renBtn.textContent = '重命名';
    renBtn.addEventListener('click', () => triggerNativeRename(row));
    const arcBtn = confirmPanelBtn('存档', () => '再点一次确认存档「' + rowTitle(row.el).trim().slice(0, 16) + '」', () => {
      nativeAction(row, ['存档', '归档', 'Archive'], '已存档');
    });
    const delBtn = confirmPanelBtn('删除', () => '再点一次确认删除「' + rowTitle(row.el).trim().slice(0, 16) + '」', () => {
      nativeAction(row, ['删除', 'Delete']);
    });
    menuEl.append(pinBtn, renBtn, arcBtn, delBtn);

    }

    document.body.appendChild(menuEl);
    const rect = menuEl.getBoundingClientRect();
    menuEl.style.left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8)) + 'px';
    menuEl.style.top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8)) + 'px';
    menuEl.dataset.rowId = row.id;
  }


  // ---------- 当前会话操作面板（Alt+Q） ----------
  let panelEl = null;
  let renameEl = null;
  function closePanel() { if (panelEl) { panelEl.remove(); panelEl = null; } }
  function closeRename() { if (renameEl) { renameEl.remove(); renameEl = null; } }

  function findCurrentRow() {
    const rows = findRows();
    if (!rows.length) return null;
    const urlId = (location.pathname.match(UUID_RE) || [])[0];
    for (const row of rows) {
      const el = row.el;
      if (urlId && (row.id === urlId || extractId(el) === urlId || (el.innerHTML && el.innerHTML.includes(urlId)))) return row;
      if (el.getAttribute && (el.getAttribute('aria-current') === 'true' ||
          el.getAttribute('aria-current') === 'page' ||
          el.getAttribute('aria-selected') === 'true' ||
          el.getAttribute('data-state') === 'active' ||
          el.dataset.active === 'true' || el.dataset.selected === 'true')) return row;
      const cls = String(el.className || '');
      if (/(^|\s)(active|selected|current|is-active)(\s|$)/i.test(cls)) return row;
      if (el.querySelector && el.querySelector('[aria-current="true"], [aria-current="page"], [aria-selected="true"], [data-state="active"]')) return row;
      if (el.closest && el.closest('[data-state="active"], [aria-current="true"], [aria-current="page"], [aria-selected="true"]')) return row;
      const link = (el.tagName === 'A' && el.getAttribute('href')) ? el : (el.querySelector && el.querySelector('a[href]'));
      if (link && location.pathname && (link.getAttribute('href') === location.pathname || (urlId && String(link.getAttribute('href') || '').includes(urlId)))) return row;
    }
    const ae = document.activeElement;
    if (ae) {
      for (const row of rows) if (row.el === ae || (row.el.contains && row.el.contains(ae))) return row;
    }
    return null;
  }

  function showActionPanel(row) {
    closePanel(); closeMenu();
    // 面板内所有操作统一作用在“当前打开的会话”上，实时解析防止切换会话后落到旧行
    const resolveRow = () => {
      const cur = findCurrentRow();
      return (cur && document.contains(cur.el)) ? cur : row;
    };
    const myPanel = document.createElement('div');
    panelEl = myPanel;
    myPanel.id = 'mct-panel';
    const head = document.createElement('div');
    head.className = 'mct-panel-title';
    head.textContent = '当前会话 · ' + (rowTitle(row.el).slice(0, 36) || '');
    myPanel.appendChild(head);

    const colorRow = buildColorDotsBar(resolveRow, closePanel);
    const dotEntries = colorRow._dotEntries;
    myPanel.appendChild(colorRow);

    const pinBtn = document.createElement('button');
    pinBtn.className = 'mct-panel-btn';
    pinBtn.textContent = '置顶 / 取消置顶';
    pinBtn.addEventListener('click', () => nativeAction(resolveRow(), PIN_LABELS, '已切换置顶'));
    const renBtn = document.createElement('button');
    renBtn.className = 'mct-panel-btn';
    renBtn.textContent = '重命名';
    renBtn.addEventListener('click', () => triggerNativeRename(resolveRow()));
    const arcBtn = confirmPanelBtn('存档', () => '再点一次确认存档「' + rowTitle(resolveRow().el).trim().slice(0, 16) + '」', () => {
      nativeAction(resolveRow(), ['存档', '归档', 'Archive'], '已存档');
    });
    const delBtn = confirmPanelBtn('删除', () => '再点一次确认删除「' + rowTitle(resolveRow().el).trim().slice(0, 16) + '」', () => {
      nativeAction(resolveRow(), ['删除', 'Delete']);
    });
    myPanel.append(pinBtn, renBtn, arcBtn, delBtn);
    document.body.appendChild(myPanel);
    // 面板开着期间若切换了会话，标题与当前色点自动跟随更新
    const followTimer = setInterval(() => {
      if (!document.body.contains(myPanel)) { clearInterval(followTimer); return; }
      const cur = resolveRow();
      if (!cur || !document.contains(cur.el)) return;
      const txt = '当前会话 · ' + (rowTitle(cur.el).slice(0, 36) || '');
      if (head.textContent !== txt) head.textContent = txt;
      const c = rowColor(cur);
      for (const { dot, key } of dotEntries) dot.classList.toggle('mct-on', c === key);
    }, 400);
  }

  // 重命名：只有一个橙色窗口，出现在鼠标/悬停位置，无提示无按钮
  function showRenameDialog(row, x, y) {
    closeRename();
    renameEl = document.createElement('div');
    renameEl.id = 'mct-rename';
    const input = document.createElement('input');
    input.type = 'text';
    input.value = rowTitle(row.el);
    renameEl.appendChild(input);
    document.body.appendChild(renameEl);
    const r = renameEl.getBoundingClientRect();
    const px = typeof x === 'number' ? x : window.innerWidth / 2 - r.width / 2;
    const py = typeof y === 'number' ? y : window.innerHeight - 160;
    renameEl.style.left = Math.max(8, Math.min(px, window.innerWidth - r.width - 8)) + 'px';
    renameEl.style.top = Math.max(8, Math.min(py, window.innerHeight - r.height - 8)) + 'px';
    renameEl.style.transform = 'none';
    renameEl.style.bottom = 'auto';
    input.focus();
    input.select();
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const v = input.value;
      closeRename();
      if (save) doNativeRename(row, v);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
      e.stopPropagation();
    });
    input.addEventListener('blur', () => finish(true));
  }

  // 双击左侧对话：原位重命名（编辑框盖在标题原位置）
  function inlineRename(row) {
    closeRename();
    const rect = row.el.getBoundingClientRect();
    renameEl = document.createElement('div');
    renameEl.id = 'mct-inline';
    renameEl.style.left = rect.left + 'px';
    renameEl.style.top = rect.top + 'px';
    renameEl.style.width = rect.width + 'px';
    renameEl.style.height = Math.max(rect.height, 36) + 'px';
    const input = document.createElement('input');
    input.type = 'text';
    input.value = rowTitle(row.el);
    renameEl.appendChild(input);
    document.body.appendChild(renameEl);
    input.focus();
    input.select();
    let done = false;
    const finish = (save) => {
      if (done) return;
      done = true;
      const v = input.value;
      closeRename();
      if (save) doNativeRename(row, v);
    };
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
      e.stopPropagation();
    });
    input.addEventListener('blur', () => finish(true));
  }
  document.addEventListener('dblclick', (e) => {
    if (e.clientX > window.innerWidth * 0.5) return;
    if (isOurs(e.target)) return;
    const row = findRowFromEvent(e.target);
    if (!row) return;
    e.preventDefault();
    e.stopPropagation();
    triggerNativeRename(row);
  }, true);

  document.addEventListener('contextmenu', (e) => {
    if (e.target && e.target.closest && e.target.closest('#mct-timeline')) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);

  document.addEventListener('contextmenu', (e) => {
    if (e.shiftKey) return; // Shift+右键=原生菜单
    if (e.clientX > window.innerWidth * 0.5) return;
    const row = findRowFromEvent(e.target);
    if (!row) return;
    e.preventDefault();
    e.stopPropagation();
    hoverRow = row;
    hoverRowAt = Date.now();
    showMenu(e.clientX, e.clientY, row);
  }, true);

  document.addEventListener('click', (e) => {
    if (menuEl && !menuEl.contains(e.target)) closeMenu();
    if (panelEl && !panelEl.contains(e.target)) closePanel();
  }, true);

  // 悬停行跟踪（供快捷键呼出）
  let hoverTimer = null;
  document.addEventListener('mousemove', (e) => { mousePos = { x: e.clientX, y: e.clientY }; }, true);
  document.addEventListener('mouseover', (e) => {
    if (e.clientX > window.innerWidth * 0.5) return;
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(() => {
      const row = findRowFromEvent(e.target);
      if (row) { hoverRow = row; hoverRowAt = Date.now(); }
    }, 60);
  }, true);

  function parseHotkey(hk) {
    const parts = String(hk || 'Alt+Q').split('+').map((s) => s.trim());
    return {
      ctrl: parts.includes('Ctrl'),
      alt: parts.includes('Alt'),
      shift: parts.includes('Shift'),
      meta: parts.includes('Meta'),
      key: (parts[parts.length - 1] || 'Q').toLowerCase(),
    };
  }
  function runHotkeyAction(action) {
    // 时间线锁定开关不依赖任何会话行，快捷键与弹窗开关共用同一 settings.timelinePinShow 并经 storage 双向同步
    if (action === 'timeline') {
      settings.timelinePinShow = !settings.timelinePinShow;
      saveSettings();
      timelineClickOpen = false;
      timelineSig = '';
      ensureTimeline(findRows());
      toast(settings.timelinePinShow ? '时间线：显示并锁定位置' : '时间线：悬停展开模式');
      return;
    }
    if (action === 'locate') {
      const cur = findCurrentRow();
      if (!cur) { toast('没定位到当前会话'); return; }
      // 手动滚左侧列表容器，避免 scrollIntoView 触发整页焦点蓝条
      let sc = cur.el.parentElement;
      while (sc && sc !== document.body && !(sc.scrollHeight > sc.clientHeight && /auto|scroll/.test(getComputedStyle(sc).overflowY))) sc = sc.parentElement;
      if (sc && sc !== document.body) {
        const sr = sc.getBoundingClientRect(), er = cur.el.getBoundingClientRect();
        sc.scrollTop += (er.top - sr.top) - (sc.clientHeight - er.height) / 2;
      }
      const el = cur.el;
      const prevShadow = el.style.boxShadow;
      el.style.setProperty('box-shadow', 'inset 0 0 0 2px #f97316', 'important');
      setTimeout(() => { el.style.boxShadow = prevShadow; }, 1800);
      return;
    }
    // 只有鼠标真实悬停在左侧行上（或刚划过上 0.6 秒）才按悬停行处理，否则优先当前打开的会话
    // 鼠标真实悬停在左侧行上才按悬停行处理；否则一律作用于当前打开的会话，无需悬停
    const freshHover = (hoverRow && document.contains(hoverRow.el) &&
      hoverRow.el.matches && hoverRow.el.matches(':hover')) ? hoverRow : null;
    const row = action === 'panel'
      ? (findCurrentRow() || findRows()[0] || null)
      : (freshHover || findCurrentRow() || null);
    if (!row) {
      if (action === 'archive' && lastArchivedInfo) { // 开关式：再按 C 恢复，不限时间
        restoreLastArchived();
        return;
      }
      if (action === 'panel') toast('暂时没有可定位的会话列表，请先打开一个会话');
      else toast('没定位到当前会话，请先打开一个对话');
      return;
    }
    const { x, y } = mousePos;
    if (action === 'panel') {
      // 标准开关切换：已开着再按一次直接关闭，不销毁重建；固定 CSS 锚点呼出，位置不随鼠标漂移
      if (panelEl) closePanel();
      else showActionPanel(row);
    }
    else if (action === 'pin') nativeAction(row, PIN_LABELS, '已切换置顶');
    else if (action === 'rename') triggerNativeRename(row); // M=左侧悬停时接管原生重命名
    else if (action === 'archive') {
      if (lastArchivedInfo) restoreLastArchived(); // 开关式：再按 C 恢复，不限时间
      else archiveRowToggle(row);
    } else if (action === 'delete') {
      if (typeof mctQ !== 'undefined' && mctQ) return; // Q 批量模式只走批量删除，避免双提示
      const key = row.el.dataset.mctColor;
      const batch = key ? findRows().filter(r=>r.el.dataset.mctColor===key) : [row];
      const titles = batch.map(r=>'「'+rowTitle(r.el).trim()+'」').join(' ');
      if (window.confirm('批量删除同色标记的 '+batch.length+' 个对话？'+titles+' 走原生删除，可能无法恢复。')) {
        // 静默队列：逐个原生删除，二级原生确认自动点掉
        const autoConfirm = setInterval(()=>{
          document.querySelectorAll('button').forEach(b=>{
            if(/^(删除|Delete|确认删除)$/.test((b.textContent||'').trim()) && b.closest('[role="dialog"],[role="alertdialog"]')) b.click();
          });
        }, 300);
        batch.forEach((r,i)=>setTimeout(()=>nativeAction(r,['删除','Delete']), i*1200));
        setTimeout(()=>clearInterval(autoConfirm), batch.length*1200+3000);
      }
    } else if (action === 'clearOne') { removeTagFromRow(row); saveTags(); applyAll(); }
    else if (action === 'color') showMenu(x, y, row, true);
    else if (action === 'custom') toast('自定义颜色已移到扩展弹窗');
    else if (action === 'clear') {
      // 快捷键「清除标记」= 取消全部标记：清空所有对话的颜色标记并退出筛选（支持撤销恢复）
      if (!Object.keys(tags || {}).length) { toast('当前本来就没有标记'); return; }
      pushUndoSnapshot();
      tags = {};
      renameBridges.length = 0;
      rowColorMemory = new WeakMap();
      saveTags();
      activeFilter = null;
      timelineSig = '';
      applyAll();
      toast('已取消全部标记', 6000, '撤销', () => {
        if (undoTags()) toast('已恢复清空前的标记');
      });
    }
  }
  // Esc 退出：挂在 window 捕获阶段最顶层，绕过一切输入框的 stopPropagation，无论什么状态都能关掉
  // Esc 退出：window 捕获阶段监听 keydown + keyup 双路，不限制输入法组合态，任何状态下都能关掉
  const handleEscExit = (e) => {
    if (e.key !== 'Escape' && e.keyCode !== 27) return;
    const hadAny = !!(pickerEl || menuEl || panelEl || renameEl || activeFilter);
    if (!hadAny) return; // 插件没有任何窗口/状态时，Esc 交还给 Muse 页面自身处理
    e.preventDefault();
    e.stopPropagation();
    if (e.stopImmediatePropagation) e.stopImmediatePropagation();
    closePicker();
    closeMenu();
    closePanel();
    closeRename();
    try { hideDotTip(); } catch (err) { /* 忽略 */ }
    if (activeFilter) setFilter(null);
  };
  window.addEventListener('keydown', handleEscExit, true);
  window.addEventListener('keyup', handleEscExit, true);
  const mctKeyLog = [];
  const mctRenameLog = [];
  const rlog = (step, extra) => { try { mctRenameLog.push({ at: Date.now(), step, ...(extra || {}) }); while (mctRenameLog.length > 40) mctRenameLog.shift(); } catch (e) {} };
  document.addEventListener('keydown', (e) => {
    try {
      mctKeyLog.push({
        key: e.key, code: e.code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey,
        target: e.target && e.target.tagName, targetClass: String((e.target && e.target.className) || '').slice(0, 120),
        targetEditable: !!(e.target && e.target.isContentEditable),
        active: document.activeElement && document.activeElement.tagName,
        activeClass: String((document.activeElement && document.activeElement.className) || '').slice(0, 120),
        activeEditable: !!(document.activeElement && document.activeElement.isContentEditable),
        hotkeys: settings.hotkeys, catHotkeys: settings.catHotkeys,
      });
      while (mctKeyLog.length > 20) mctKeyLog.shift();
    } catch (err) {}
  }, true);
  document.addEventListener('keydown', (e) => {
    const inCatEdit = e.target && e.target.dataset && e.target.dataset.mctEdit === '1';
    if (inCatEdit) return; // 分类改名输入框自己处理 Enter/Esc
    if (e.key === 'Escape') { closePicker(); closeMenu(); closePanel(); closeRename(); if (activeFilter) setFilter(null); return; }
    if (e.repeat) return;
    // 打字/输入法组合中：任何快捷键都不触发，避免跟打字打架
    if (e.isComposing || e.key === 'Process' || e.keyCode === 229) return;
    const typingGuard = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '') || document.activeElement?.isContentEditable ||
      (e.target && e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'));
    if (typingGuard) return;
    // 所有快捷键只在鼠标位于左侧列表时触发，中间按不触发；时间线键除外
    const overRow = (() => { try { const at = document.elementFromPoint(mousePos.x, mousePos.y); return !!(at && at.closest && (at.closest('[data-testid="hatch-thread-row"]') || at.closest('#mct-menu, #mct-panel, #mct-timeline'))); } catch (err) { return false; } })();
    if (!overRow) {
      const hk0 = settings.hotkeys || {};
      const tl = hk0.timeline;
      const match0 = (combo) => {
        if (!combo) return false;
        const p = parseHotkey(combo);
        const ek0 = String(e.key || '').toLowerCase();
        const ec0 = String(e.code || '').toLowerCase();
        const ck0 = ec0.startsWith('key') && ec0.length === 4 ? ec0.slice(3) : (ec0.startsWith('digit') && ec0.length === 6 ? ec0.slice(5) : '');
        return e.ctrlKey === p.ctrl && e.altKey === p.alt && e.shiftKey === p.shift && e.metaKey === p.meta && (ek0 === p.key || (!!ck0 && ck0 === p.key));
      };
      // 所有快捷键（含时间线）只在左侧对话区生效
      // 中间区域：不触发动作，但吞掉已绑定的快捷键，避免页面收到按键画出蓝色焦点条；打字时不吞
      const typing0 = /INPUT|TEXTAREA/.test(document.activeElement?.tagName || '') || document.activeElement?.isContentEditable ||
        (e.target && e.target.closest && e.target.closest('input, textarea, [contenteditable="true"], [role="textbox"]'));
      if (!typing0) {
        const bound = [...Object.values(hk0), ...Object.values(settings.catHotkeys || {})];
        if (bound.some(match0)) {
          e.preventDefault(); e.stopPropagation();
          const ae = document.activeElement;
          if (ae && ae.classList && ae.classList.contains('hatch')) ae.blur();
        }
      }
      return;
    }
    const hotkeys = settings.hotkeys || { panel: settings.hotkey };
    const matchesCombo = (combo) => {
      if (!combo) return false;
      const hk = parseHotkey(combo);
      const ek = String(e.key || '').toLowerCase();
      const ec = String(e.code || '').toLowerCase();
      const codeKey = ec.startsWith('key') && ec.length === 4 ? ec.slice(3) : (ec.startsWith('digit') && ec.length === 6 ? ec.slice(5) : '');
      return e.ctrlKey === hk.ctrl && e.altKey === hk.alt &&
        e.shiftKey === hk.shift && e.metaKey === hk.meta &&
        (ek === hk.key || (!!codeKey && codeKey === hk.key));
    };
    const typingNow = /INPUT|TEXTAREA/.test(document.activeElement?.tagName || '') || document.activeElement?.isContentEditable ||
      (e.target && e.target.closest && e.target.closest('input, textarea, [contenteditable="true"], [role="textbox"]'));
    if (typingNow && !e.ctrlKey && !e.altKey && !e.metaKey) return; // 打字时单字母不触发任何快捷键
    const typing = /INPUT|TEXTAREA/.test(document.activeElement?.tagName || '') ||
      document.activeElement?.isContentEditable;
    // 输入框打字时保留普通单字母输入；带 Ctrl/Alt/Meta 的组合键即使在输入框中也可触发当前会话操作
    if (typing && !e.ctrlKey && !e.altKey && !e.metaKey) return;
    let matched = false;
    for (const [action, combo] of Object.entries(hotkeys)) {
      if (action === 'panel' || action === 'color' || !combo) continue; // 颜色菜单快捷键已撤掉
      if (matchesCombo(combo)) {
        // 单字母快捷键（重命名M/置顶K/存档C等）只在鼠标停在左侧列表时生效，右侧页面按字母不触发
        const noMod = !e.ctrlKey && !e.altKey && !e.metaKey;
        if (noMod && ['pin','archive','delete','rename','locate'].includes(action) && mousePos.x > 460) continue;
        matched = true;
        e.preventDefault();
        runHotkeyAction(action);
        const ae2 = document.activeElement; if (ae2 && ae2.classList && ae2.classList.contains('hatch')) ae2.blur();
        break;
      }
    }
    // 颜色分类专属快捷键：按一下标记该色，已经是该色再按一下取消标记（开关切换）
    if (!matched) {
      for (const [catKey, combo] of Object.entries(settings.catHotkeys || {})) {
        if (!combo || !matchesCombo(combo)) continue;
        // 每次按键按鼠标实际位置重新解析行，避免 React 复用节点后缓存行串到别的对话
        let target = null;
        try {
          const at = document.elementFromPoint(mousePos.x, mousePos.y);
          const rowEl = at && at.closest ? at.closest('[data-testid="hatch-thread-row"]') : null;
          if (rowEl) target = findRows().find((r) => r.el === rowEl) || null;
        } catch (err) {}
        if (!target) {
          const freshHover = (hoverRow && document.contains(hoverRow.el) && hoverRow.el.matches && hoverRow.el.matches(':hover')) ? hoverRow : null;
          target = freshHover || findCurrentRow() || null;
        }
        e.preventDefault();
        e.stopPropagation();
        const cat = getCategories().find((c) => c.key === catKey);
        if (target) {
          assignTagToRow(target, catKey);
          applyAll();
          toast('已标记：' + (cat ? cat.name : catKey));
        } else {
          toast('先把鼠标移到要标记的对话上，或先点选该对话');
        }
        break;
      }
    }
  }, true);
  window.addEventListener('scroll', closeMenu, true);

  // ---------- 竖向筛选条（贴侧边栏右边缘，可拖动） ----------
  // 时间线：已标记对话在侧边栏边缘对齐一个颜色圆点
  let timelineEl = null;
  let suppressDotClick = false;
  let timelineSig = '';
  let lockedEdge = null; // 锁定固定：点视频/图片时布局变化也不跳位
  window.addEventListener('resize', () => { if (!settings.timelinePinShow) lockedEdge = null; timelineSig = ''; });
  function mediaViewerOpen() {
    // 打开图片/视频查看器时收起时间线：大尺寸媒体盖住大半屏
    for (const el of document.querySelectorAll('img, video')) {
      if (isOurs(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width > window.innerWidth * 0.45 && r.height > window.innerHeight * 0.5) return true;
    }
    return false;
  }
  let timelineClickOpen = false; // 点一下小箭头/线身向右推出并停住展开，再点收回
  let justDraggedTimeline = false;
  function ensureTimeline(rows) {
    if (mediaViewerOpen() || settings.timelineHidden) {
      if (timelineEl) timelineEl.style.display = 'none';
      return;
    }
    if (timelineEl) {
      timelineEl.style.display = '';
      timelineEl.classList.toggle('mct-keep-open', !!activeFilter && !!settings.timelinePinShow);
      timelineEl.classList.toggle('mct-always-open', !!settings.timelinePinShow);
      timelineEl.classList.toggle('mct-locked', !!settings.timelinePinShow);
      timelineEl.classList.toggle('mct-click-open', timelineClickOpen);
    }
    if (lockedEdge === null) {
      let edge = 0;
      for (const r of rows) {
        const rect = r.el.getBoundingClientRect();
        if (rect.right > edge && rect.right < Math.min(560, window.innerWidth * 0.45)) edge = rect.right;
      }
      if (edge > 100 && rows.length >= 3) lockedEdge = edge;
    }
    const left = (lockedEdge || 320) + 34 + (settings.timelineOffset || 0);
    const marked = rows.map((r) => ({ row: r, color: colorOf(rowColor(r)) })).filter((m) => m.color);
    const sig = left + '|' + activeFilter + '|' + (settings.timelinePinShow ? '1' : '0') + '|' + (timelineClickOpen ? '1' : '0') + '|' + marked.map((m) => {
      const rect = m.row.el.getBoundingClientRect();
      return m.row.id + ':' + m.color.hex + ':' + Math.round(rect.top + rect.height / 2);
    }).join(',');
    if (sig === timelineSig && timelineEl) return;
    timelineSig = sig;
    if (!timelineEl) {
      timelineEl = document.createElement('div');
      timelineEl.id = 'mct-timeline';
      timelineEl.classList.toggle('mct-keep-open', !!activeFilter && !!settings.timelinePinShow);
      timelineEl.classList.toggle('mct-click-open', timelineClickOpen);
      timelineEl.classList.toggle('mct-always-open', !!settings.timelinePinShow);
      timelineEl.classList.toggle('mct-locked', !!settings.timelinePinShow);
      document.body.appendChild(timelineEl);
      // 横向拖放：按住线身拖动，圆点只负责点击筛选（不做 setPointerCapture，避免吞掉圆点 click）
      let drag = null;
      const endDragCursor = () => {
        timelineEl.classList.remove('mct-dragging');
        document.documentElement.classList.remove('mct-tl-dragging');
        if (document.body) document.body.style.userSelect = '';
        document.documentElement.style.userSelect = '';
      };
      timelineEl.addEventListener('pointerdown', (e) => {
        if (settings.timelinePinShow) return; // 锁定位置后禁止拖动
        if (e.target && e.target.closest && e.target.closest('.mct-tdot')) return; // 圆点不进入拖线
        drag = { x: e.clientX, offset: settings.timelineOffset || 0, moved: false, pointerId: e.pointerId };
      });
      window.addEventListener('pointermove', (e) => {
        if (!drag) return;
        if (drag.pointerId !== undefined && e.pointerId !== undefined && e.pointerId !== drag.pointerId) return;
        const dx = e.clientX - drag.x;
        if (Math.abs(dx) > 4) drag.moved = true;
        if (drag.moved) {
          e.preventDefault();
          settings.timelineOffset = Math.max(-(lockedEdge || 320), Math.min(window.innerWidth - (lockedEdge || 320) - 60, drag.offset + dx)); // 适配：时间线不出屏
          document.body && (document.body.style.userSelect = 'none');
          document.documentElement.style.userSelect = 'none';
          timelineEl.classList.add('mct-dragging');
          document.documentElement.classList.add('mct-tl-dragging');
          timelineSig = '';
          ensureTimeline(findRows());
        }
      });
      window.addEventListener('pointerup', (e) => {
        if (!drag) return;
        if (drag.pointerId !== undefined && e.pointerId !== undefined && e.pointerId !== drag.pointerId) return;
        const moved = drag.moved;
        drag = null;
        endDragCursor();
        if (moved) {
          saveSettings();
          suppressDotClick = true;
          justDraggedTimeline = true;
          setTimeout(() => { suppressDotClick = false; justDraggedTimeline = false; }, 150);
        }
      });
      // 点击小箭头/线身：向右推出展开（再点收回）；点在圆点上不触发
      timelineEl.addEventListener('click', (e) => {
        if (e.target && e.target.closest && e.target.closest('.mct-tdot')) return;
        if (justDraggedTimeline || suppressDotClick) return;
        timelineClickOpen = !timelineClickOpen;
        timelineEl.classList.toggle('mct-click-open', timelineClickOpen);
      });
      window.addEventListener('pointercancel', () => { if (drag) { drag = null; endDragCursor(); } });
      timelineEl.addEventListener('dblclick', (e) => {
        if (e.target && e.target.closest && e.target.closest('.mct-tdot')) return;
        if (settings.timelinePinShow) return;
        settings.timelineOffset = 0;
        saveSettings();
        timelineSig = '';
        ensureTimeline(findRows());
      });
    }
    hideDotTip();
    timelineEl.style.left = left + 'px';
    timelineEl.innerHTML = '';
    for (const m of marked) {
      const rect = m.row.el.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) continue;
      const dot = document.createElement('button');
      dot.className = 'mct-tdot';
      dot.style.background = m.color.hex;
      dot.style.top = (rect.top + rect.height / 2) + 'px';
      const filterKey = rowColor(m.row);
      const refId = m.row.id;
      const refTitle = rowTitle(m.row.el).trim();
      const linkInRow = (m.row.el.tagName === 'A' && m.row.el.getAttribute('href')) ? m.row.el : (m.row.el.querySelector && m.row.el.querySelector('a[href]'));
      const refHref = linkInRow ? linkInRow.getAttribute('href') : '';
      let clickTimer = null;
      // 不再用原生 title（会弹系统白框且带后缀说明），改用与圆点同色的玻璃发光浮窗
      dot.removeAttribute('title');
      dot.style.cursor = 'pointer';
      if (activeFilter === filterKey) dot.classList.add('mct-on');
      dot.addEventListener('pointerdown', (e) => { e.stopPropagation(); });
      dot.addEventListener('mouseenter', () => scheduleDotTip(dot, m.row, m.color));
      dot.addEventListener('mouseleave', () => hideDotTip());
      dot.addEventListener('click', (e) => {
        e.stopPropagation();
        hideDotTip();
        if (suppressDotClick) return;
        // 延迟 240ms 执行单击筛选，若紧接着双击进入会话则取消这次筛选切换
        clearTimeout(clickTimer);
        clickTimer = setTimeout(() => {
          clickTimer = null;
          setFilter(activeFilter === filterKey ? null : filterKey);
        }, 240);
      });
      dot.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        clearTimeout(clickTimer);
        clickTimer = null;
        hideDotTip();
        openRowConversation(m.row, refId, refTitle, refHref);
      });
      timelineEl.appendChild(dot);
    }
    const hint = document.createElement('div');
    hint.className = 'mct-tl-hint';
    timelineEl.appendChild(hint);
  }
  // 去掉插件面板/开关/时间线上所有原生 title 功能说明悬停框（保留圆点的玻璃名字提示框）
  document.addEventListener('mouseover', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    const root = t.closest('#mct-menu, #mct-panel, #mct-timeline, #mct-picker, #mct-fav-panel, #mct-filter, #mct-rename, #mct-inline');
    if (!root) return;
    if (t.nodeType === 1 && t.hasAttribute('title')) t.removeAttribute('title');
    const p = t.closest('[title]');
    if (p && root.contains(p)) p.removeAttribute('title');
  }, true);

  // ---------- 时间线圆点玻璃发光悬停提示 ----------
  let dotTipEl = null, dotTipTimer = null;
  function dotTipText(row, color) {
    const t = (rowTitle(row.el) || '').trim();
    const generic = /^(untitled|new (side )?chat|new conversation|side chat|chat|新对话|新聊天|新的对话|未命名(对话|聊天)?)(\s*#?\d+)?$/i.test(t);
    if (t && !generic) return t.length > 88 ? t.slice(0, 86) + '…' : t;
    // 无正式名字：优先取行内副标题/简介文本或 aria-label，最后退回一句简短说明
    const lines = String(row.el.innerText || row.el.textContent || '').split('\n').map((s) => s.trim()).filter(Boolean);
    const extra = lines.find((s) => s !== t) ||
      (row.el.getAttribute && row.el.getAttribute('aria-label')) ||
      (row.el.querySelector && (row.el.querySelector('[aria-label]')?.getAttribute('aria-label') || '')) || '';
    let brief = extra.trim();
    if (brief) brief = brief.slice(0, 72);
    else {
      const catName = (getCategories().find((c) => c.key === color.key) || {}).name || '已标记';
      brief = '未命名对话 · 标记色：' + catName;
    }
    return brief.length > 88 ? brief.slice(0, 86) + '…' : brief;
  }
  // 会话产生日期：优先行内 time/datetime/数据属性/文本日期，找不到用插件首次见到该会话的日期兜底并持久化
  let firstSeenDates = {};
  try {
    chrome.storage.local.get(['mctFirstSeen'], (res) => {
      void chrome.runtime.lastError;
      firstSeenDates = (res && res.mctFirstSeen) || {};
    });
  } catch (e) { /* 忽略 */ }
  function formatDateText(d) {
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function rowDateText(row) {
    const el = row.el;
    const cands = [];
    try {
      const timeEl = el.querySelector && el.querySelector('time[datetime], [datetime]');
      if (timeEl) cands.push(timeEl.getAttribute('datetime'));
      for (const a of ['data-created-at', 'data-created', 'data-timestamp', 'data-date', 'title', 'aria-label']) {
        if (el.getAttribute && el.getAttribute(a)) cands.push(el.getAttribute(a));
      }
      if (el.querySelectorAll) {
        for (const n of el.querySelectorAll('[data-created-at], [data-timestamp], [title]')) {
          cands.push(n.getAttribute('data-created-at') || n.getAttribute('data-timestamp') || n.getAttribute('title'));
        }
      }
      cands.push(el.innerText || el.textContent || '');
    } catch (e) { /* 忽略 */ }
    for (const c of cands) {
      if (!c) continue;
      const str = String(c);
      const iso = str.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
      if (iso) return iso[1] + '-' + iso[2].padStart(2, '0') + '-' + iso[3].padStart(2, '0');
      const ts = str.match(/\b(1[6-9]\d{11}|1[6-9]\d{8})\b/);
      if (ts) {
        const n = Number(ts[1]);
        return formatDateText(new Date(n > 1e11 ? n : n * 1000));
      }
      const parsed = Date.parse(str);
      if (!isNaN(parsed) && parsed > Date.UTC(2020, 0, 1)) return formatDateText(new Date(parsed));
    }
    const key = row.id || ('title:' + rowTitle(el).trim());
    if (!firstSeenDates[key]) {
      firstSeenDates[key] = formatDateText(new Date());
      try { chrome.storage.local.set({ mctFirstSeen: firstSeenDates }, () => { void chrome.runtime.lastError; }); } catch (e) { /* 忽略 */ }
    }
    return firstSeenDates[key];
  }
  function scheduleDotTip(dot, row, color) {
    clearTimeout(dotTipTimer);
    dotTipTimer = setTimeout(() => {
      if (!document.contains(dot)) return;
      const text = dotTipText(row, color);
      const dateText = rowDateText(row);
      if (!dotTipEl) {
        dotTipEl = document.createElement('div');
        dotTipEl.id = 'mct-tdot-tip';
        document.body.appendChild(dotTipEl);
      }
      const hex = (color.hex || '#f97316').replace('#', '');
      const n = parseInt(hex, 16);
      const rgb = isNaN(n) ? '249, 115, 22' : `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`;
      // 上下堆叠：上概要（重命名优先）下日期，整体在圆点右侧不挡圆点；中英文按内容自适应宽度
      dotTipEl.innerHTML = '';
      const pill = document.createElement('div');
      pill.className = 'mct-tip-pill mct-tip-stack';
      pill.style.setProperty('--mct-tip-rgb', rgb);
      const mainLine = document.createElement('span');
      mainLine.className = 'mct-tip-main';
      mainLine.textContent = text;
      const dateLine = document.createElement('span');
      dateLine.className = 'mct-tip-date';
      dateLine.textContent = dateText;
      const catName2 = (getCategories().find((c) => c.key === color.key) || {}).name || '自定义';
      const catMid = document.createElement('span');
      catMid.className = 'mct-tip-date';
      catMid.textContent = catName2;
      catMid.style.setProperty('color', '#ffffff', 'important');
      catMid.style.setProperty('font-weight', '600', 'important');
      pill.append(mainLine, catMid, dateLine);
      // 左侧同色分类名标签：同样式玻璃发光，文字用分类色
      const catPill = document.createElement('div');
      catPill.className = 'mct-tip-pill mct-tip-cat';
      catPill.style.setProperty('--mct-tip-rgb', rgb);
      const catName = (getCategories().find((c) => c.key === color.key) || {}).name || '自定义';
      const catLine = document.createElement('span');
      catLine.className = 'mct-tip-main';
      catLine.textContent = catName;
      catLine.style.setProperty('color', '#ffffff', 'important');
      catPill.append(catLine);
      dotTipEl.append(pill);
      dotTipEl.classList.add('mct-show');
      const dr = dot.getBoundingClientRect();
      const cy = dr.top + dr.height / 2;
      const pr = pill.getBoundingClientRect();
      pill.style.setProperty('position', 'fixed', 'important');
      // 右侧空间够放右边，不够（时间线拉太靠右）自动翻到圆点左侧，永不压圆点
      const availRight = window.innerWidth - dr.right - 18;
      const availLeft = dr.left - 18;
      pill.style.setProperty('width', 'fit-content', 'important');
      pill.style.setProperty('max-width', Math.max(160, Math.min(340, Math.max(availRight, availLeft))) + 'px', 'important');
      void pill.offsetWidth; // 强制重排后再量真实宽度，中文翻译后贴合圆点不留大空隙
      const pr2 = pill.getBoundingClientRect();
      const fitsRight = dr.right + 10 + pr2.width <= window.innerWidth - 8;
      const pillLeft = fitsRight ? dr.right + 10 : Math.max(8, dr.left - 10 - pr2.width);
      pill.style.setProperty('left', pillLeft + 'px', 'important');
      // 翻译插件可能在显示后改文本宽度，延后两帧再贴合一次
      const refit = () => {
        if (!document.contains(pill) || !document.contains(dot)) return;
        const d2 = dot.getBoundingClientRect();
        const p2 = pill.getBoundingClientRect();
        const fitR = d2.right + 10 + p2.width <= window.innerWidth - 8;
        pill.style.setProperty('left', (fitR ? d2.right + 10 : Math.max(8, d2.left - 10 - p2.width)) + 'px', 'important');
      };
      requestAnimationFrame(refit);
      setTimeout(refit, 350);
      pill.style.setProperty('top', Math.max(8, Math.min(window.innerHeight - pr2.height - 8, cy - pr2.height / 2)) + 'px', 'important');
      pill.style.setProperty('transform', 'none', 'important');
      pill.style.setProperty('margin', '0', 'important');
      // 分类标签贴圆点左侧，垂直居中对齐圆点
      const cr = catPill.getBoundingClientRect();
      catPill.style.setProperty('position', 'fixed', 'important');
      catPill.style.setProperty('width', 'fit-content', 'important');
      void catPill.offsetWidth;
      const cr2 = catPill.getBoundingClientRect();
      catPill.style.setProperty('left', (fitsRight ? Math.max(8, dr.left - 10 - cr2.width) : pillLeft) + 'px', 'important');
      catPill.style.setProperty('top', (fitsRight ? Math.max(8, Math.min(window.innerHeight - cr2.height - 8, cy - cr2.height / 2)) : Math.max(8, cy - pr2.height / 2 - cr2.height - 8)) + 'px', 'important');
      catPill.style.setProperty('transform', 'none', 'important');
      catPill.style.setProperty('margin', '0', 'important');
    }, 70);
  }
  function hideDotTip() {
    clearTimeout(dotTipTimer);
    dotTipTimer = null;
    if (dotTipEl) dotTipEl.classList.remove('mct-show');
  }

  let timelineTimer = null;
  window.addEventListener('scroll', () => {
    hideDotTip();
    clearTimeout(timelineTimer);
    timelineTimer = setTimeout(() => { timelineSig = ''; ensureTimeline(findRows()); }, 120);
  }, true);

  function openRowConversation(refRow, refId, refTitle, refHref) {
    const rows = findRows();
    let target = (refId && rows.find((r) => r.id === refId)) ||
      (refId && rows.find((r) => extractId(r.el) === refId)) ||
      (refHref && rows.find((r) => {
        const l = r.el.tagName === 'A' ? r.el : (r.el.querySelector && r.el.querySelector('a[href]'));
        return l && l.getAttribute('href') === refHref;
      })) ||
      (refRow && refRow.el && document.contains(refRow.el) ? refRow : null) ||
      (refTitle && rows.find((r) => rowTitle(r.el).trim() === refTitle));
    // 最贴近原生点击：只发一次原生 el.click()（bubbles 交给 React 路由接管），
    // 绝不发 pointerdown/mousedown 序列、绝不碰行内 <button> 或 [aria-haspopup]（那是右侧 ··· 菜单触发器）
    const clickNative = (el) => {
      if (!el) return;
      try { el.click(); } catch (e) { /* 忽略 */ }
    };
    const isUnsafeBtn = (el) => !!(el && (el.tagName === 'BUTTON' || el.getAttribute('aria-haspopup') || (el.closest && el.closest('button, [aria-haspopup]'))));
    if (target && document.contains(target.el)) {
      try { target.el.scrollIntoView({ block: 'nearest' }); } catch (e) { /* 忽略 */ }
      const link = (target.el.tagName === 'A' && target.el.getAttribute('href')) ? target.el : (target.el.querySelector && target.el.querySelector('a[href]'));
      let clickEl = (link && !isUnsafeBtn(link)) ? link : null;
      if (!clickEl) {
        // 找正文标题文本元素（非按钮），找不到就用行容器自身
        const texts = Array.from(target.el.querySelectorAll('span, p, div')).filter((n) =>
          !isUnsafeBtn(n) && ((n.innerText || n.textContent || '').trim().length > 0) && n.children.length <= 2);
        clickEl = texts[0] || target.el;
      }
      clickNative(clickEl);
      const href = (link && link.getAttribute('href')) || refHref;
      const uuidMatch = String(refId || '').match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
      const fallbackUrl = href
        ? (new URL(href, location.href)).href
        : (uuidMatch && location.protocol.startsWith('http')
          ? (location.origin + (location.pathname.includes('/chat/') ? location.pathname.split('/chat/')[0] : '') + '/chat/' + refId)
          : null);
      if (fallbackUrl && location.protocol.startsWith('http')) {
        setTimeout(() => {
          if (location.href !== fallbackUrl) {
            try { location.assign(fallbackUrl); } catch (e) { /* 忽略 */ }
          }
        }, 400);
      }
      return;
    }
    if (refHref && location.protocol.startsWith('http')) {
      try { location.assign(new URL(refHref, location.href).href); return; } catch (e) { /* 忽略 */ }
    }
    toast('没在左侧列表找到该对话，可能尚未加载出来');
  }
  function rebuildFilterBar() {
    if (filterEl) { filterEl.remove(); filterEl = null; }
  }
  function ensureFilterBar(rows) {
    if (!filterEl) {
      filterEl = document.createElement('div');
      filterEl.id = 'mct-filter';
      const all = document.createElement('button');
      all.className = 'mct-all';
      all.textContent = '全部';
      all.title = '显示全部对话';
      all.addEventListener('click', () => setFilter(null));
      filterEl.appendChild(all);
      for (const color of getCategories()) {
        const dot = document.createElement('button');
        dot.className = 'mct-fdot';
        dot.style.background = color.hex;
        dot.title = '只看：' + colorName(color);
        dot.dataset.color = color.key;
        dot.addEventListener('click', () =>
          setFilter(activeFilter === color.key ? null : color.key));
        filterEl.appendChild(dot);
      }
      const wheel = document.createElement('button');
      wheel.className = 'mct-fdot mct-wheel';
      wheel.title = '只看：自定义颜色';
      wheel.dataset.color = 'custom';
      wheel.addEventListener('click', () =>
        setFilter(activeFilter === 'custom' ? null : 'custom'));
      filterEl.appendChild(wheel);
      const count = document.createElement('span');
      count.className = 'mct-count';
      count.title = '识别到的对话行数（可拖动这条）';
      filterEl.appendChild(count);
      makeDraggable(filterEl);
      document.body.appendChild(filterEl);
    }
    const countEl = filterEl.querySelector('.mct-count');
    if (countEl) countEl.textContent = String(rows.length);
    for (const btn of filterEl.querySelectorAll('.mct-fdot')) {
      btn.classList.toggle('mct-on', btn.dataset.color === activeFilter);
    }
    const allBtn = filterEl.querySelector('.mct-all');
    if (allBtn) allBtn.classList.toggle('mct-on', activeFilter === null);
    positionRail(rows);
  }
  function positionRail(rows) {
    if (!filterEl || filterEl.dataset.dragging) return;
    if (settings.railPos) {
      filterEl.style.left = settings.railPos.left + 'px';
      filterEl.style.top = settings.railPos.top + 'px';
      filterEl.style.transform = 'none';
      filterEl.classList.remove('mct-docked');
      return;
    }
    // 贴在侧边栏右边缘外侧：以识别行的最大右边缘为准
    let edge = 0;
    for (const r of rows) {
      const rect = r.el.getBoundingClientRect();
      if (rect.right > edge && rect.right < window.innerWidth * 0.6) edge = rect.right;
    }
    const left = edge > 40 ? edge + 8 : 76;
    filterEl.style.left = left + 'px';
    filterEl.style.top = '50%';
    filterEl.style.transform = '';
    filterEl.classList.add('mct-docked');
  }
  function makeDraggable(el) {
    el.addEventListener('mousedown', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const dx = e.clientX - rect.left;
      const dy = e.clientY - rect.top;
      el.dataset.dragging = '1';
      function move(ev) {
        el.style.left = (ev.clientX - dx) + 'px';
        el.style.top = (ev.clientY - dy) + 'px';
        el.style.transform = 'none';
      }
      function up() {
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', up);
        delete el.dataset.dragging;
        const r = el.getBoundingClientRect();
        settings.railPos = { left: Math.round(r.left), top: Math.round(r.top) };
        saveSettings();
      }
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', up);
    });
    el.addEventListener('dblclick', (e) => {
      if (e.target.tagName === 'BUTTON') return;
      settings.railPos = null;
      saveSettings();
      applyAll();
      toast('筛选条已回到侧边栏边缘');
    });
  }

  function setFilter(key) {
    activeFilter = key;
    applyAll();
  }

  // ---------- 页面变化时重新应用 ----------
  // 节流而非纯防抖：DOM 持续变动时也保证至少每 350ms 刷一次，不会因反复 clearTimeout 一直不上色
  let scanTimer = null, lastApplyAt = 0;
  const scheduleScan = () => {
    if (scanTimer) return;
    const wait = Math.max(40, 350 - (Date.now() - lastApplyAt));
    scanTimer = setTimeout(() => {
      scanTimer = null;
      lastApplyAt = Date.now();
      if (!isNativeRenameQuiet()) applyAll();
    }, wait);
  };
  const observer = new MutationObserver((mutations) => {
    const onlyOurs = mutations.every((m) =>
      [...m.addedNodes, ...m.removedNodes].every(
        (n) => n.nodeType !== 1 || ['mct-menu','mct-filter','mct-toast','mct-picker','mct-fav-panel','mct-panel','mct-rename','mct-inline','mct-timeline','mct-tdot-tip'].includes(n.id)
      )
    );
    scheduleAutoDetect();
    if (onlyOurs || isNativeRenameQuiet()) return;
    scheduleScan();
  });

  loadAll().then(() => {
    applyPageTheme();
    lastApplyAt = Date.now();
    applyAll();
    observer.observe(document.body, { childList: true, subtree: true });
    scheduleAutoDetect();
    // 启动早期 SPA 侧栏分批渲染行，每 500ms 补刷一次持续 20 秒，确保新行一挂载就有颜色
    const earlyStart = Date.now();
    const earlyTimer = setInterval(() => {
      if (Date.now() - earlyStart > 20000) { clearInterval(earlyTimer); return; }
      if (!document.hidden && !isNativeRenameQuiet()) applyAll();
    }, 500);
    setInterval(() => {
      if (!document.hidden && !isNativeRenameQuiet()) applyAll();
    }, 3000);
  });


  // Q 批量模式：按 Q 激活，再按颜色标记键后鼠标移动批量标记；按删除键批量删除划过的
  let mctQ=false, mctQColor=null, mctQTouched=new Set();
  document.addEventListener('keydown',(e)=>{
    const t=e.target; if(t&&t.closest&&t.closest('input,textarea,[contenteditable="true"],[role="textbox"]'))return;
    if(e.key&&e.key.toLowerCase()==='q'&&!e.ctrlKey&&!e.altKey&&!e.metaKey){
      mctQ=!mctQ; mctQColor=null; mctQTouched.clear(); if(mctQ) toast('批量标记/删除模式激活');
      e.preventDefault(); e.stopPropagation(); return;
    }
    if(e.key==='Escape'&&mctQ){ mctQ=false; mctQColor=null; mctQTouched.forEach(el=>{el.style.outline='';}); mctQTouched.clear(); e.preventDefault(); e.stopPropagation(); return; }
    if(!mctQ) return;
    const cat=getCategories().find(c=>(settings.catHotkeys||{})[c.key]&&String(settings.catHotkeys[c.key]).toLowerCase()===String(e.key).toLowerCase());
    if(cat){ mctQColor=cat.key; e.preventDefault(); e.stopPropagation(); return; }
    if(e.key==='Delete'&&mctQTouched.size){
      const rows=findRows().filter(r=>mctQTouched.has(r.el));
      e.preventDefault(); e.stopPropagation();
      if(!window.confirm('批量删除划过的 '+rows.length+' 个对话？走原生删除，可能无法恢复。'))return;
      mctQ=false; mctQTouched.clear();
      const ac=setInterval(()=>{document.querySelectorAll('button').forEach(b=>{if(/^(删除|Delete|确认删除)$/.test((b.textContent||'').trim())&&b.closest('[role="dialog"],[role="alertdialog"]'))b.click();});},300);
      rows.forEach((r,i)=>setTimeout(()=>nativeAction(r,['删除','Delete']),i*1200));
      setTimeout(()=>clearInterval(ac),rows.length*1200+3000);
    }
  },true);
  document.addEventListener('mouseover',(e)=>{
    if(!mctQ)return;
    const rowEl=e.target.closest&&e.target.closest('[data-testid="hatch-thread-row"]');
    if(!rowEl||mctQTouched.has(rowEl))return;
    mctQTouched.add(rowEl);
    rowEl.style.outline='2px solid #f97316'; rowEl.style.outlineOffset='-2px';
    if(mctQColor){
      const row=findRows().find(r=>r.el===rowEl);
      if(row){assignTagToRow(row,mctQColor);applyAll();}
    }
  },true);
})();
