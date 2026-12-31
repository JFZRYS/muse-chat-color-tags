const DEFAULT_COLORS = [
  { key: 'ecom', name: '电商', hex: '#ef4444' },
  { key: 'image', name: '图片', hex: '#3b82f6' },
  { key: 'video', name: '视频', hex: '#f97316' },
  { key: 'copy', name: '文案', hex: '#a855f7' },
  { key: 'site', name: '网站', hex: '#22c55e' },
  { key: 'plugin', name: '插件', hex: '#14b8a6' },
];
const DEFAULT_HOTKEYS = { panel: 'Alt+Q', pin: '', rename: '', archive: '', delete: '', color: '', custom: '', clear: '', clearOne: '', timeline: '', locate: 'F' };
const HK_ACTIONS = [
  ['pin', '置顶/取消'],
  ['rename', '重命名'],
  ['archive', '存档'],
  ['delete', '删除'],
  ['clear', '清全部标记'],
  ['clearOne', '清除标记'],
  ['timeline', '时间线锁定'],
  ['locate', '定位当前会话'],
];

let settings = { names: {}, hotkey: 'Alt+Q', hotkeys: { ...DEFAULT_HOTKEYS }, catHotkeys: {}, timelinePinShow: true, uiTheme: 'dark', catPresetV: 5 };
let tags = {};
let aliases = {};

function storageGet(area, keys) {
  return new Promise((resolve) => {
    try { chrome.storage[area].get(keys, (r) => resolve(r || {})); } catch (e) { resolve({}); }
  });
}
let syncSaveTimer = null;
function saveSettings() {
  settings.hotkey = settings.hotkeys.panel || settings.hotkey || 'Alt+Q';
  try { chrome.storage.local.set({ mctSettings: settings }, () => { void chrome.runtime.lastError; }); } catch (e) {}
  clearTimeout(syncSaveTimer);
  syncSaveTimer = setTimeout(() => {
    try { chrome.storage.sync.set({ mctSettings: settings }, () => { void chrome.runtime.lastError; }); } catch (e) {}
  }, 800);
}

// 确保默认 3 色存在（补齐缺失项一次，之后用户自己增删/改名/排序不被覆盖）
function ensureDefaultCats() {
  settings.names = settings.names || {};
  settings.catHotkeys = settings.catHotkeys || {};
  if (!Array.isArray(settings.categories) || !settings.categories.length || settings.catPresetV !== 5) {
    settings.categories = DEFAULT_COLORS.map((c) => ({ ...c }));
    settings.names = {};
    settings.catPresetV = 5;
    return true;
  }
  return false;
}

function getCats() {
  const base = Array.isArray(settings.categories) && settings.categories.length ? settings.categories : DEFAULT_COLORS;
  return base.map((c) => ({ ...c, name: (settings.names && settings.names[c.key]) || c.name }));
}

// 各分类真实标记次数（来自网页端左侧当前真实带色会话行，由 mctRealCatCounts 同步）
let realCounts = {};

const MOON_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';
const SUN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
function applyTheme() {
  const dark = settings.uiTheme !== 'light';
  document.body.dataset.theme = dark ? 'dark' : 'light';
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const btn = document.getElementById('themeBtn');
  btn.innerHTML = dark ? MOON_ICON : SUN_ICON;
  btn.title = dark ? '黑夜模式（点击切换白天）' : '白天模式（点击切换黑夜）';
  btn.setAttribute('aria-label', btn.title);
}
document.getElementById('themeBtn').addEventListener('click', () => {
  settings.uiTheme = settings.uiTheme === 'light' ? 'dark' : 'light';
  applyTheme();
  saveSettings();
});

function renderTimelineSwitch() {
  const el = document.getElementById('tlSwitch');
  const on = settings.timelinePinShow !== false;
  el.classList.toggle('on', on);
  el.setAttribute('aria-checked', on ? 'true' : 'false');
}
document.getElementById('tlSwitch').addEventListener('click', () => {
  settings.timelinePinShow = settings.timelinePinShow === false;
  renderTimelineSwitch();
  saveSettings();
});
// 同步响应「时间线锁定」快捷键触发的翻转：存储事件到达时 renderTimelineSwitch 会自动对齐顶部开关状态

// 通用按键录入器：功能快捷键和颜色标记快捷键共用，跨两类自动查重
let activeRecBtn = null, activeRecHandler = null, activeRecPrevText = '';
function stopRecording() {
  if (activeRecHandler) document.removeEventListener('keydown', activeRecHandler, true);
  if (activeRecBtn && document.contains(activeRecBtn)) {
    activeRecBtn.classList.remove('rec');
    activeRecBtn.textContent = activeRecPrevText;
  }
  activeRecHandler = null;
  activeRecBtn = null;
  activeRecPrevText = '';
}
function bindRecorder(btn, isEmptyText, onCombo) {
  btn.addEventListener('click', () => {
    stopRecording();
    activeRecPrevText = btn.textContent;
    btn.classList.add('rec');
    btn.textContent = '按新键…';
    activeRecBtn = btn;
    function onKey(e) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        stopRecording();
        renderCategories();
        renderHotkeys();
        return;
      }
      if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
      stopRecording();
      const parts = [];
      if (e.ctrlKey) parts.push('Ctrl');
      if (e.altKey) parts.push('Alt');
      if (e.shiftKey) parts.push('Shift');
      if (e.metaKey) parts.push('Meta');
      parts.push(e.key.length === 1 ? e.key.toUpperCase() : e.key);
      onCombo(parts.join('+'));
    }
    activeRecHandler = onKey;
    document.addEventListener('keydown', onKey, true);
  });
}
// 查找组合键冲突（返回清理后的提示文字）
function clearConflicts(combo, exceptType, exceptKey) {
  let replaced = [];
  if (exceptType !== 'fn') {
    for (const [a, lab] of HK_ACTIONS) {
      if (settings.hotkeys[a] === combo) { settings.hotkeys[a] = ''; replaced.push(lab); }
    }
  } else {
    for (const [a, lab] of HK_ACTIONS) {
      if (a !== exceptKey && settings.hotkeys[a] === combo) { settings.hotkeys[a] = ''; replaced.push(lab); }
    }
  }
  for (const cat of getCats()) {
    if (!(exceptType === 'cat' && cat.key === exceptKey) && settings.catHotkeys[cat.key] === combo) {
      settings.catHotkeys[cat.key] = '';
      replaced.push('颜色「' + cat.name + '」');
    }
  }
  return replaced;
}

// 分类改色内置色轮：在弹窗内展开固定高度编辑区，取色过程不离开弹窗、弹窗不会被浏览器收回
let ccCat = null;
let ccHsv = { h: 0, s: 1, v: 1 };
let ccDragMode = null;
let ccTriKey = -1;
function ccHexToHsv(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(hex || '').trim());
  if (!m) return { h: 0, s: 1, v: 1 };
  const n = parseInt(m[1], 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  h = (h * 60 + 360) % 360;
  return { h, s: mx ? d / mx : 0, v: mx };
}
function ccHsvToRgb(h, s, v) {
  h = ((h % 360) + 360) % 360;
  const c = v * s, x = c * (1 - Math.abs(((h / 60) % 2) - 1)), m = v - c;
  let r = 0, g = 0, b = 0;
  if (h < 60) [r, g, b] = [c, x, 0];
  else if (h < 120) [r, g, b] = [x, c, 0];
  else if (h < 180) [r, g, b] = [0, c, x];
  else if (h < 240) [r, g, b] = [0, x, c];
  else if (h < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  return [Math.round((r + m) * 255), Math.round((g + m) * 255), Math.round((b + m) * 255)];
}
function ccHsvToHex(h, s, v) {
  return '#' + ccHsvToRgb(h, s, v).map((n) => n.toString(16).padStart(2, '0')).join('');
}
const ccCanvas = document.getElementById('ccWheel');
const ccCtx = ccCanvas.getContext('2d');
const ccRing = document.createElement('canvas'); ccRing.width = ccRing.height = 320;
const ccTri = document.createElement('canvas'); ccTri.width = ccTri.height = 320;
const ccP1 = [160, 42], ccP2 = [160 + 118 * Math.cos(2.618), 219], ccP3 = [160 + 118 * Math.cos(0.5236), 219];
// 预生成彩虹外环一次
(function buildCcRing() {
  const ctx = ccRing.getContext('2d'), img = ctx.createImageData(320, 320), d = img.data;
  for (let y = 2; y < 318; y++) for (let x = 2; x < 318; x++) {
    const dx = x - 160, dy = y - 160, r = Math.hypot(dx, dy);
    if (r >= 122 && r <= 156) {
      const h = (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360;
      const [R, G, B] = ccHsvToRgb(h, 1, 1), idx = (y * 320 + x) * 4;
      d[idx] = R; d[idx + 1] = G; d[idx + 2] = B; d[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
})();
const ccDenom = (ccP2[1] - ccP3[1]) * (ccP1[0] - ccP3[0]) + (ccP3[0] - ccP2[0]) * (ccP1[1] - ccP3[1]);
function ccBary(x, y) {
  const w1 = ((ccP2[1] - ccP3[1]) * (x - ccP3[0]) + (ccP3[0] - ccP2[0]) * (y - ccP3[1])) / ccDenom;
  const w2 = ((ccP3[1] - ccP1[1]) * (x - ccP3[0]) + (ccP1[0] - ccP3[0]) * (y - ccP3[1])) / ccDenom;
  return [w1, w2, 1 - w1 - w2];
}
function ccDraw() {
  const hInt = Math.round(ccHsv.h * 2);
  if (ccTriKey !== hInt) {
    ccTriKey = hInt;
    const ctx = ccTri.getContext('2d'), img = ctx.createImageData(320, 320), d = img.data;
    for (let y = 38; y < 224; y++) for (let x = 54; x < 266; x++) {
      const [w1, w2, w3] = ccBary(x, y);
      if (w1 >= -0.002 && w2 >= -0.002 && w3 >= -0.002) {
        const v = Math.min(1, Math.max(0, w1 + w2));
        const s = v > 0 ? Math.min(1, Math.max(0, w1 / v)) : 0;
        const [R, G, B] = ccHsvToRgb(ccHsv.h, s, v), idx = (y * 320 + x) * 4;
        d[idx] = R; d[idx + 1] = G; d[idx + 2] = B; d[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  ccCtx.clearRect(0, 0, 320, 320);
  ccCtx.drawImage(ccRing, 0, 0);
  ccCtx.drawImage(ccTri, 0, 0);
  const ha = ccHsv.h * Math.PI / 180, hx = 160 + Math.cos(ha) * 139, hy = 160 + Math.sin(ha) * 139;
  const sw1 = ccHsv.s * ccHsv.v, sw2 = (1 - ccHsv.s) * ccHsv.v, sw3 = 1 - ccHsv.v;
  const sx = sw1 * ccP1[0] + sw2 * ccP2[0] + sw3 * ccP3[0], sy = sw1 * ccP1[1] + sw2 * ccP2[1] + sw3 * ccP3[1];
  for (const [px, py, pr] of [[hx, hy, 11], [sx, sy, 9]]) {
    ccCtx.beginPath(); ccCtx.arc(px, py, pr + 2.5, 0, Math.PI * 2);
    ccCtx.strokeStyle = 'rgba(0,0,0,0.65)'; ccCtx.lineWidth = 3; ccCtx.stroke();
    ccCtx.beginPath(); ccCtx.arc(px, py, pr, 0, Math.PI * 2);
    ccCtx.strokeStyle = '#fff'; ccCtx.lineWidth = 3.5; ccCtx.stroke();
  }
}
function ccSyncPreview() {
  const hex = ccHsvToHex(ccHsv.h, ccHsv.s, ccHsv.v);
  document.getElementById('ccHex').value = hex;
  document.getElementById('ccPreview').style.background = hex;
  ccDraw();
}
function ccFromPoint(clientX, clientY) {
  const r = ccCanvas.getBoundingClientRect();
  const x = (clientX - r.left) * 320 / r.width, y = (clientY - r.top) * 320 / r.height;
  if (ccDragMode === 'h') {
    ccHsv.h = (Math.atan2(y - 160, x - 160) * 180 / Math.PI + 360) % 360;
  } else {
    let [w1, w2, w3] = ccBary(x, y);
    w1 = Math.max(0, w1); w2 = Math.max(0, w2); w3 = Math.max(0, w3);
    const sum = (w1 + w2 + w3) || 1;
    w1 /= sum; w2 /= sum;
    ccHsv.v = Math.min(1, w1 + w2);
    ccHsv.s = ccHsv.v > 0 ? Math.min(1, w1 / ccHsv.v) : 0;
  }
  ccSyncPreview();
}
ccCanvas.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  const r = ccCanvas.getBoundingClientRect();
  const x = (e.clientX - r.left) * 320 / r.width, y = (e.clientY - r.top) * 320 / r.height;
  const dist = Math.hypot(x - 160, y - 160);
  ccDragMode = (dist >= 114 && dist <= 168) ? 'h' : 'sv';
  try { ccCanvas.setPointerCapture(e.pointerId); } catch (err) {}
  ccFromPoint(e.clientX, e.clientY);
});
ccCanvas.addEventListener('pointermove', (e) => { if (ccDragMode) ccFromPoint(e.clientX, e.clientY); });
ccCanvas.addEventListener('pointerup', () => { ccDragMode = null; });
ccCanvas.addEventListener('pointercancel', () => { ccDragMode = null; });
document.getElementById('ccHex').addEventListener('input', (e) => {
  const v = e.target.value.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(v)) { ccHsv = ccHexToHsv(v); document.getElementById('ccPreview').style.background = v; ccDraw(); }
});
document.getElementById('ccOk').addEventListener('click', () => {
  if (!ccCat) return;
  const hex = ccHsvToHex(ccHsv.h, ccHsv.s, ccHsv.v);
  if (!Array.isArray(settings.categories)) settings.categories = getCats().map((c) => ({ key: c.key, name: c.name, hex: c.hex }));
  const item = settings.categories.find((c) => c.key === ccCat.key);
  if (item) item.hex = hex;
  ccCat.hex = hex;
  settings.catPresetV = 5;
  saveSettings();
  renderCategories();
  ccCat = null;
  document.getElementById('catColorBox').classList.remove('show');
});
// 色版（直方图式：色相列 × 明度行）与色轮切换，复位默认色
(function initCcPalette() {
  const pal = document.getElementById('ccPalette');
  const tabW = document.getElementById('ccTabWheel');
  const tabP = document.getElementById('ccTabPalette');
  if (!pal || !tabW || !tabP) return;
  const hsl = (h, s, l) => {
    const f = (n) => { const k = (n + h / 30) % 12; const a = s * Math.min(l, 1 - l); return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); };
    return '#' + f(0) + f(8) + f(4);
  };
  for (let r = 0; r < 8; r++) for (let c = 0; c < 12; c++) {
    const hex = hsl(c * 30, 0.85, 0.18 + r * 0.09);
    const sw = document.createElement('button');
    sw.type = 'button'; sw.title = hex;
    sw.style.cssText = 'width:100%;aspect-ratio:1;border:none;border-radius:3px;cursor:pointer;padding:0;background:' + hex;
    sw.addEventListener('click', () => { ccHsv = ccHexToHsv(hex); ccSyncPreview(); });
    pal.appendChild(sw);
  }
  const show = (paletteMode) => {
    pal.style.display = paletteMode ? 'grid' : 'none';
    ccCanvas.style.display = paletteMode ? 'none' : '';
    tabW.style.color = paletteMode ? '#8a8f98' : '#f97316';
    tabP.style.color = paletteMode ? '#f97316' : '#8a8f98';
    if (!paletteMode) ccDraw();
  };
  tabW.addEventListener('click', () => show(false));
  tabP.addEventListener('click', () => show(true));
  const reset = document.getElementById('ccReset');
  if (reset) reset.addEventListener('click', () => {
    if (!ccCat) return;
    const def = DEFAULT_COLORS.find((c) => c.key === ccCat.key);
    if (!def) return;
    ccHsv = ccHexToHsv(def.hex);
    ccSyncPreview();
  });
})();
document.getElementById('ccCancel').addEventListener('click', () => {
  ccCat = null;
  document.getElementById('catColorBox').classList.remove('show');
});
function openCatColorEditor(cat) {
  ccCat = cat;
  ccHsv = ccHexToHsv(cat.hex);
  ccTriKey = -1;
  const name = (settings.names && settings.names[cat.key]) || cat.name;
  document.getElementById('ccTitle').textContent = '';
  const box = document.getElementById('catColorBox');
  box.classList.add('show');
  ccSyncPreview();
  box.scrollIntoView({ block: 'nearest' });
}
function renderCategories() {
  const box = document.getElementById('catList');
  const counts = realCounts;
  box.innerHTML = '';
  for (const cat of getCats()) {
    const row = document.createElement('div');
    row.className = 'cat-row';
    const dot = document.createElement('span');
    dot.className = 'cat-dot';
    dot.style.background = cat.hex;
    dot.title = '点击修改「' + cat.name + '」颜色';
    const openCatColorPicker = () => openCatColorEditor(cat);
    dot.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      openCatColorPicker();
    });
    const input = document.createElement('input');
    input.className = 'cat-input';
    input.type = 'text';
    input.value = cat.name;
    input.title = '修改分类名称，点别处保存';
    const commitName = () => {
      const v = input.value.trim();
      if (v) {
        input.value = v;
        cat.name = v;
        settings.names[cat.key] = v;
        if (!Array.isArray(settings.categories)) settings.categories = getCats().map((c) => ({ key: c.key, name: c.name, hex: c.hex }));
        let c = settings.categories.find((x) => x.key === cat.key);
        if (!c) { c = { key: cat.key, name: v, hex: cat.hex }; settings.categories.push(c); }
        c.name = v;
        settings.catPresetV = 5;
        saveSettings();
      } else {
        input.value = cat.name;
      }
    };
    input.addEventListener('change', commitName);
    input.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.keyCode === 13) && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        e.stopPropagation();
        commitName();
        input.blur();
      }
    });

    const hk = settings.catHotkeys[cat.key] || '';
    const hkBtn = document.createElement('button');
    hkBtn.className = 'cat-hk' + (hk ? '' : ' is-empty');
    hkBtn.textContent = hk || '设标记键';
    hkBtn.title = '设置一键标记快捷键（建议 Ctrl+Alt+数字）· 右键此按钮仅清除快捷键';
    hkBtn.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (settings.catHotkeys[cat.key]) {
        settings.catHotkeys[cat.key] = '';
        saveSettings();
        renderCategories();
      }
    });
    bindRecorder(hkBtn, hk, (combo) => {
      const rep = clearConflicts(combo, 'cat', cat.key);
      settings.catHotkeys[cat.key] = combo;
      saveSettings();
      renderCategories();
      renderHotkeys();
      if (rep.length) showHkMsg(`${combo} 已给「${cat.name}」，原占用「${rep.join('、')}」已清空`);
    });

    const badge = document.createElement('span');
    badge.className = 'cat-count';
    badge.textContent = counts[cat.key] || 0;
    badge.title = '该颜色已标记对话数';

    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'cat-del';
    del.textContent = '×';
    del.title = '删除此分类';
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteCategory(cat);
    });

    row.append(dot, input, hkBtn, badge, del);
    row.addEventListener('contextmenu', (e) => {
      if (e.target && e.target.closest && e.target.closest('input, .cat-hk')) return;
      e.preventDefault();
      e.stopPropagation();
      deleteCategory(cat);
    });
    row.addEventListener('dblclick', (e) => {
      if (e.target && e.target.closest && e.target.closest('input, .cat-hk, .cat-del')) return;
      e.preventDefault();
      openCatColorPicker();
    });
    box.appendChild(row);
  }
}

function deleteCategory(cat) {
  if (getCats().length <= 1) { showHkMsg('至少保留一个分类'); return; }
  settings.categories = getCats().filter((c) => c.key !== cat.key).map((c) => ({ key: c.key, name: c.name, hex: c.hex }));
  settings.catPresetV = 5; // 用户主动删的（含默认分类）不再自动补齐回来
  if (settings.names && settings.names[cat.key]) {
    const n = { ...settings.names }; delete n[cat.key]; settings.names = n;
  }
  if (settings.catHotkeys && settings.catHotkeys[cat.key]) {
    const h = { ...settings.catHotkeys }; delete h[cat.key]; settings.catHotkeys = h;
  }
  const nextTags = {};
  for (const [k, v] of Object.entries(tags || {})) if (v !== cat.key) nextTags[k] = v;
  tags = nextTags;
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  saveSettings();
  try { chrome.storage.local.set({ mctTags: nextTags }, () => {}); } catch (e) {}
  renderCategories();
  showHkMsg('已删除分类「' + cat.name + '」');
}

// 新增分类（收进扩展弹窗面板统一管理，右键菜单不再提供）
document.getElementById('addCat').addEventListener('click', () => {
  settings.categories = getCats().map((c) => ({ key: c.key, name: c.name, hex: c.hex }));
  const palette = ['#14b8a6', '#eab308', '#ec4899', '#6366f1', '#84cc16', '#f43f5e', '#0ea5e9', '#d946ef'];
  const hex = palette[settings.categories.length % palette.length];
  const key = 'cat_' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36);
  settings.categories.push({ key, name: '新分类', hex });
  settings.catHotkeys = settings.catHotkeys || {};
  settings.catPresetV = 5;
  saveSettings();
  renderCategories();
  const inputs = document.querySelectorAll('#catList .cat-input');
  const last = inputs[inputs.length - 1];
  if (last) { last.focus(); last.select(); }
});

// 全局重置（二次确认）：恢复默认3分类、名字、快捷键、时间线开关；保留当前主题与已标颜色
let resetArmed = false, resetTimer = null;
document.getElementById('resetAll').addEventListener('click', () => {
  const btn = document.getElementById('resetAll');
  if (!resetArmed) {
    resetArmed = true;
    btn.classList.add('armed');
    btn.textContent = '确认重置?';
    clearTimeout(resetTimer);
    resetTimer = setTimeout(() => {
      resetArmed = false;
      btn.classList.remove('armed');
      btn.textContent = '全局重置';
    }, 3000);
    return;
  }
  clearTimeout(resetTimer);
  resetArmed = false;
  btn.classList.remove('armed');
  btn.textContent = '全局重置';
  const theme = settings.uiTheme || 'dark';
  settings.categories = DEFAULT_COLORS.map((c) => ({ ...c }));
  settings.names = {};
  settings.catHotkeys = {};
  settings.hotkeys = { ...DEFAULT_HOTKEYS };
  settings.timelinePinShow = true;
  settings.catPresetV = 5;
  settings.uiTheme = theme;
  saveSettings();
  renderAll();
  showHkMsg('已恢复全局默认设置（已标颜色未清除）');
});

function showHkMsg(text) {
  const el = document.getElementById('hkMsg');
  el.textContent = text;
  el.classList.add('show');
  clearTimeout(showHkMsg._t);
  showHkMsg._t = setTimeout(() => el.classList.remove('show'), 1800);
}

// 全局快照：设置界面全部配置（分类/名字/快捷键/主题/时间线）+ 颜色标记 + 别名 + 历史，一键存/恢复/导出/导入
const SNAP_KEY = 'mctSettingsSnapshot';
const GLOBAL_SNAP_KEYS = ['mctSettings', 'mctTags', 'mctTitleAliases', 'mctTagHistory', 'mctRealCatCounts', 'mctFirstSeen'];
function updateSnapUI(snap) {
  const ok = !!(snap && (snap.settings || snap.data));
  document.getElementById('snapRestoreBtn').disabled = !ok;
  const info = document.getElementById('snapInfo');
  if (ok && snap.time) {
    const d = new Date(snap.time);
    const pad = (n) => String(n).padStart(2, '0');
    info.textContent = '全局快照 ' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  } else {
    info.textContent = '未保存快照';
  }
}
async function buildGlobalSnapshot() {
  const data = await storageGet('local', GLOBAL_SNAP_KEYS);
  data.mctSettings = JSON.parse(JSON.stringify(settings));
  return { version: 2, time: Date.now(), settings: data.mctSettings, data };
}
async function saveGlobalSnapshot(silent) {
  const snap = await buildGlobalSnapshot();
  await new Promise((resolve) => {
    try { chrome.storage.local.set({ [SNAP_KEY]: snap }, () => { void chrome.runtime.lastError; resolve(); }); }
    catch (e) { resolve(); }
  });
  updateSnapUI(snap);
  if (!silent) showHkMsg('全局快照已保存（设置+快捷键+标记+别名）');
  return snap;
}
async function restoreGlobalSnapshot(snap) {
  if (!snap || (!snap.settings && !snap.data)) { showHkMsg('还没有保存过快照'); return false; }
  stopRecording();
  const data = snap.data || { mctSettings: snap.settings };
  await new Promise((resolve) => {
    try { chrome.storage.local.set(data, () => { void chrome.runtime.lastError; resolve(); }); }
    catch (e) { resolve(); }
  });
  settings = JSON.parse(JSON.stringify(data.mctSettings || snap.settings));
  settings.names = settings.names || {};
  settings.catHotkeys = settings.catHotkeys || {};
  settings.hotkeys = { ...DEFAULT_HOTKEYS, ...(settings.hotkeys || {}) };
  tags = data.mctTags || tags;
  aliases = data.mctTitleAliases || aliases;
  saveSettings();
  renderAll();
  updateSnapUI(snap);
  showHkMsg('已恢复全局快照（设置+快捷键+标记）');
  return true;
}
document.getElementById('snapSaveBtn').addEventListener('click', () => { saveGlobalSnapshot(false); });
document.getElementById('snapRestoreBtn').addEventListener('click', async () => {
  const res = await storageGet('local', [SNAP_KEY]);
  restoreGlobalSnapshot(res && res[SNAP_KEY]);
});
document.getElementById('snapExportBtn').addEventListener('click', async () => {
  const snap = await saveGlobalSnapshot(true);
  const blob = new Blob([JSON.stringify(snap, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'muse-color-tags-global-snapshot.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  showHkMsg('全局快照已导出为 JSON 文件');
});
document.getElementById('snapImportBtn').addEventListener('click', () => {
  document.getElementById('snapImportFile').click();
});
document.getElementById('snapImportFile').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    const snap = JSON.parse(await file.text());
    await new Promise((resolve) => {
      try { chrome.storage.local.set({ [SNAP_KEY]: snap }, () => { void chrome.runtime.lastError; resolve(); }); }
      catch (err) { resolve(); }
    });
    await restoreGlobalSnapshot(snap);
  } catch (err) {
    showHkMsg('导入失败：不是有效的快照 JSON');
  }
});
document.getElementById('resetCatsBtn').addEventListener('click', () => {
  // 重置分类前先把当前配置存进快照，误操作可直接用「恢复快照」找回
  saveGlobalSnapshot(true);
  settings.categories = DEFAULT_COLORS.map((c) => ({ ...c }));
  settings.names = {};
  settings.catHotkeys = {};
  settings.catPresetV = 5;
  saveSettings();
  renderCategories();
  showHkMsg('已恢复默认分类：电商 / 图片 / 视频 / 文案 / 网站 / 插件（可点「恢复快照」撤回）');
});

function renderHotkeys() {
  const box = document.getElementById('hkList');
  box.innerHTML = '';
  for (const [action, label] of HK_ACTIONS) {
    const row = document.createElement('div');
    row.className = 'hk-row';
    const lab = document.createElement('span');
    lab.className = 'hk-label';
    lab.textContent = label;
    const hk = settings.hotkeys[action] || '';
    const btn = document.createElement('button');
    btn.className = 'hk-btn' + (hk ? '' : ' is-empty');
    btn.textContent = hk || '未设置';
    btn.title = label + '（点击自定义组合键）';
    bindRecorder(btn, hk, (combo) => {
      const rep = clearConflicts(combo, 'fn', action);
      settings.hotkeys[action] = combo;
      saveSettings();
      renderCategories();
      renderHotkeys();
      if (rep.length) showHkMsg(`组合键 ${combo} 已分配，原占用「${rep.join('、')}」已清空`);
    });
    const clr = document.createElement('button');
    clr.className = 'hk-mini-clr';
    clr.textContent = hk ? '×' : '';
    clr.style.visibility = hk ? 'visible' : 'hidden';
    clr.title = '清空快捷键';
    clr.addEventListener('click', () => {
      settings.hotkeys[action] = '';
      saveSettings();
      renderHotkeys();
    });
    row.append(lab, btn, clr);
    box.appendChild(row);
  }
}

function renderAll() {
  applyTheme();
  renderTimelineSwitch();
  renderCategories();
  renderHotkeys();
}

async function load() {
  const local = await storageGet('local', ['mctTags', 'mctSettings', 'mctTitleAliases', 'mctRealCatCounts', SNAP_KEY]);
  const synced = await storageGet('sync', ['mctSettings']);
  if (local.mctSettings) settings = { ...settings, ...local.mctSettings };
  if (synced.mctSettings && !local.mctSettings) settings = { ...settings, ...synced.mctSettings };
  settings.names = settings.names || {};
  settings.catHotkeys = settings.catHotkeys || {};
  settings.hotkeys = { ...DEFAULT_HOTKEYS, ...(settings.hotkeys || {}) };
  settings.timelinePinShow = settings.timelinePinShow !== false;
  settings.uiTheme = settings.uiTheme === 'light' ? 'light' : 'dark';
  tags = local.mctTags || {};
  aliases = local.mctTitleAliases || {};
  realCounts = local.mctRealCatCounts || {};
  if (ensureDefaultCats()) saveSettings();
  updateSnapUI(local[SNAP_KEY]);
  renderAll();
  // 打开弹窗时主动拉一次当前页真实计数（非 Muse 页无响应则沿用缓存）
  try {
    chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      const tab = tabs && tabs[0];
      if (!tab || !tab.id) return;
      chrome.tabs.sendMessage(tab.id, { type: 'mct-get-real-cat-counts' }, (res) => {
        if (chrome.runtime.lastError || !res || !res.counts) return;
        realCounts = res.counts;
        renderCategories();
      });
    });
  } catch (e) {}
}

// 外部改动时同步刷新弹窗（录入按键过程中不重建，避免录入按钮被替换）
try {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[SNAP_KEY]) updateSnapUI(changes[SNAP_KEY].newValue);
    if (area === 'local' && changes.mctRealCatCounts) { realCounts = changes.mctRealCatCounts.newValue || {}; if (!activeRecHandler) renderCategories(); }
    if (area === 'local' && changes.mctSettings && changes.mctSettings.newValue) {
      const typingInput = document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('cat-input');
      settings = { ...settings, ...changes.mctSettings.newValue };
      settings.names = settings.names || {};
      settings.catHotkeys = settings.catHotkeys || {};
      settings.hotkeys = { ...DEFAULT_HOTKEYS, ...(settings.hotkeys || {}) };
      applyTheme();
      renderTimelineSwitch();
      if (!activeRecHandler) {
        renderHotkeys();
        if (!typingInput) renderCategories();
      }
    } else if (!activeRecHandler) {
      if (changes.mctTags) { tags = changes.mctTags.newValue || {}; renderCategories(); }
      if (changes.mctTitleAliases) { aliases = changes.mctTitleAliases.newValue || {}; renderCategories(); }
    }
  });
} catch (e) {}

load();

