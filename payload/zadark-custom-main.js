/**
 * ZaDark Custom Patch - Electron Main Process Hook
 * 1. Intercepts Electron Notification via Module._load Proxy (never redefines non-configurable props)
 * 2. Local Auto-Backup bridge & handlers (messages + HD media + original-name files -> Documents\ZaloBackup)
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const Module = require('module');
const { spawn } = require('child_process');
const { fileURLToPath } = require('node:url');
const { buildWorkExport, readWorkSources } = require('./zadark-work-export');

let electron = {};
try {
  electron = require('electron') || {};
} catch (_) {}

const { app, session, ipcMain, shell, net } = electron;

const PARTITION_NAME = 'persist:zalo';
const COOKIE_DOMAIN = 'zadark.com';
const COOKIE_NAME = '@ZaDarkCustom:HIDE_INCOMING_CONTENT';
const COMPACT_NOTIFICATION_COOKIE = '@ZaDarkCustom:COMPACT_NOTIFICATION';
const MASKED_BODY = '••••••';
const PREFERRED_BACKUP_ROOT = 'G:\\My Drive\\ZaloBackup';
const FALLBACK_BACKUP_ROOT = path.join(os.homedir(), 'Documents', 'ZaloBackup');
const RECALL_CACHE_FILENAME = '_recall-cache.json';
const RECALL_MEDIA_DIRNAME = '_recall-media';
const MAX_RECALL_ENTRIES = 5000;
const MAX_RECALL_NOTIFICATIONS = 500;
const MAX_RECALL_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_RECALL_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_RECALL_MEDIA_FILES = 200;
const MAX_RECALL_MEDIA_TOTAL_BYTES = 400 * 1024 * 1024;
const CONV_META_FILENAME = '_conv-meta-cache.json';
const MAX_CONV_META = 1000;
const VALID_CONV_CATEGORIES = new Set(['Cộng đồng', 'Nhóm', 'Cá nhân', 'Người lạ']);
const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=]+$/i;
const SAFE_COLOR_RE = /^(?:#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\))$/i;
const RECALLED_TEXT_RE = /^(Tin nhắn đã được thu hồi|Message recalled|Message has been recalled)$/i;

const mediaSavesInProgress = new Map();
let hideIncomingEnabled = true;
let compactNotificationsEnabled = true;
let compactPopup = null;
const notificationStates = new WeakMap();
let recallNotifBuffer = [];
let recallNotifFlushTimer = null;
const convMetaByName = new Map();
const convMetaById = new Map();
const avatarDataUrlCache = new Map();
const avatarFetchInFlight = new Set();
const recallMediaInFlight = new Map();
let configuredBackupRoot = '';
let currentWindowTheme = '';

function getSettingsFilePath() {
  try {
    if (app && typeof app.getPath === 'function') {
      return path.join(app.getPath('userData'), 'cuongtq-settings.json');
    }
  } catch (_) {}
  return path.join(os.homedir(), '.zadark-cuongtq', 'cuongtq-settings.json');
}

function readCustomSettingsFile(settingsPath = getSettingsFilePath()) {
  try {
    if (settingsPath && fs.existsSync(settingsPath)) {
      const raw = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
    }
  } catch (_) {}
  return {};
}

function loadCustomSettings(settingsPath = getSettingsFilePath()) {
  const raw = readCustomSettingsFile(settingsPath);
  const candidate = typeof raw.backupRoot === 'string' ? raw.backupRoot.trim() : '';
  configuredBackupRoot = candidate ? path.resolve(candidate) : '';
  const theme = typeof raw.windowTheme === 'string' ? raw.windowTheme.trim().toLowerCase() : '';
  currentWindowTheme = theme === 'dark' || theme === 'light' ? theme : '';
  return configuredBackupRoot;
}

function saveCustomSettings(settings, settingsPath = getSettingsFilePath()) {
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  const tmpPath = `${settingsPath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(settings, null, 2), 'utf8');
  fs.renameSync(tmpPath, settingsPath);
}

function saveMergedCustomSettings(patch = {}, settingsPath = getSettingsFilePath()) {
  const existing = readCustomSettingsFile(settingsPath);
  const merged = {
    ...existing,
    ...patch,
    updatedAt: new Date().toISOString()
  };
  saveCustomSettings(merged, settingsPath);
  return merged;
}

function resolveWindowBgColor(theme = currentWindowTheme) {
  const t = typeof theme === 'string' ? theme.trim().toLowerCase() : '';
  if (t === 'dark') return '#22262b';
  if (t === 'light') return '#ffffff';
  if (electron.nativeTheme && typeof electron.nativeTheme.shouldUseDarkColors === 'boolean') {
    return electron.nativeTheme.shouldUseDarkColors ? '#22262b' : '#ffffff';
  }
  return '#22262b';
}

function applyWindowThemeToWindow(win) {
  if (!win || win.isDestroyed?.() || win === compactPopup) return;
  try {
    if (typeof win.setBackgroundColor === 'function') {
      win.setBackgroundColor(resolveWindowBgColor(currentWindowTheme));
    }
  } catch (_) {}
}

function setWindowThemeState(theme, persist = true, settingsPath = getSettingsFilePath()) {
  const norm = typeof theme === 'string' ? theme.trim().toLowerCase() : '';
  if (norm !== 'dark' && norm !== 'light') return currentWindowTheme;
  currentWindowTheme = norm;
  try {
    if (electron.BrowserWindow && typeof electron.BrowserWindow.getAllWindows === 'function') {
      for (const win of electron.BrowserWindow.getAllWindows()) {
        applyWindowThemeToWindow(win);
      }
    }
  } catch (_) {}
  if (persist) {
    try { saveMergedCustomSettings({ windowTheme: norm }, settingsPath); } catch (_) {}
  }
  return currentWindowTheme;
}

function setConfiguredBackupRoot(dirPath, settingsPath = getSettingsFilePath()) {
  const resolved = dirPath && typeof dirPath === 'string' ? path.resolve(dirPath.trim()) : '';
  if (!resolved) {
    configuredBackupRoot = '';
    saveMergedCustomSettings({ backupRoot: '' }, settingsPath);
    return { path: resolveBackupRoot(), isCustom: false };
  }
  fs.mkdirSync(resolved, { recursive: true });
  saveMergedCustomSettings({ backupRoot: resolved }, settingsPath);
  configuredBackupRoot = resolved;
  loadConvMetaCache(resolved);
  return { path: resolved, isCustom: true };
}

function getBackupFolderInfo() {
  const current = resolveBackupRoot();
  return { path: current, isCustom: Boolean(configuredBackupRoot && current === configuredBackupRoot) };
}

function isRecalledContent(content, type) {
  const numType = Number(type);
  if (numType === 20 || numType === 36 || numType === -27 || /^(chat\.undo|chat\.delete\.everyone)$/i.test(String(type || ''))) {
    return true;
  }
  if (typeof content !== 'string') return false;
  return RECALLED_TEXT_RE.test(content.trim());
}

function isPhotoRecallType(type) {
  const t = String(type || '').toLowerCase();
  return Number(type) === 2 || Number(type) === 11 || Number(type) === 2503 || t === 'image' || t === 'chat.photo' || t === 'photo';
}

function isVideoRecallType(type) {
  const t = String(type || '').toLowerCase();
  return Number(type) === 18 || t === 'video' || t === 'chat.video.msg';
}

function sanitizeRecallEntryContent(content, type, sender) {
  let cleaned = String(content || '').replace(/\u00A0/g, ' ').trim();
  const idx = cleaned.search(/\/-strong\/-heart/i);
  if (idx !== -1) {
    cleaned = cleaned.slice(0, idx).replace(/\/-strong\/-heart(?::>|:o|:-\(\(|:-h|\s|\d{1,2}:\d{2})*/gi, '').trim();
  }
  if (cleaned && sender) {
    const normClean = cleaned.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
    const normSender = String(sender).replace(/\u00A0/g, ' ').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
    if (normSender && (normClean === normSender || (normClean.length === normSender.length + 1 && normClean.endsWith(normSender)))) {
      cleaned = '';
    }
  }
  const strippedNoise = cleaned
    .replace(/\/-[a-z]+/gi, '')
    .replace(/(?::>|:\(|:o|:-\(\(|:-h)/gi, '')
    .replace(/\b\d{1,2}:\d{2}\b/g, '')
    .trim();
  if (!strippedNoise) {
    if (isPhotoRecallType(type)) return '[Hình ảnh]';
    if (isVideoRecallType(type)) return '[Video]';
    const t = String(type || '').toLowerCase();
    if (t === 'audio' || t === 'chat.voice') return '[Âm thanh]';
    return '';
  }
  return cleaned;
}

function readRecallCacheFile(backupRoot = resolveBackupRoot()) {
  const filePath = path.join(backupRoot, RECALL_CACHE_FILENAME);
  let data;
  try {
    data = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return { entries: {}, notifications: [] };
    throw error;
  }
  const cache = JSON.parse(data);
  if (!cache?.entries || typeof cache.entries !== 'object' || Array.isArray(cache.entries) ||
      Object.values(cache.entries).some(row => !row?.id) ||
      !Array.isArray(cache.notifications) || cache.notifications.some(row => !row?.title || !row.body)) {
    throw new Error('Bộ nhớ đệm thu hồi không hợp lệ. Đã giữ nguyên tệp.');
  }
  return cache;
}

function writeRecallCacheFile(data, backupRoot = resolveBackupRoot()) {
  fs.mkdirSync(backupRoot, { recursive: true });
  const filePath = path.join(backupRoot, RECALL_CACHE_FILENAME);
  replaceArchive(filePath, JSON.stringify(data));
}

function trimRecallEntries(entriesMap, limit = MAX_RECALL_ENTRIES) {
  const keys = Object.keys(entriesMap);
  if (keys.length <= limit) return entriesMap;
  keys.sort((a, b) => (Number(entriesMap[a]?.savedAt || entriesMap[a]?.timestamp) || 0) -
    (Number(entriesMap[b]?.savedAt || entriesMap[b]?.timestamp) || 0));
  const trimmed = {};
  for (const key of keys.slice(keys.length - limit)) {
    trimmed[key] = entriesMap[key];
  }
  return trimmed;
}

function flushRecallNotifications(backupRoot = resolveBackupRoot()) {
  if (!recallNotifBuffer.length) return;
  const pending = recallNotifBuffer.slice();
  try {
    const cache = readRecallCacheFile(backupRoot);
    const seen = new Set(cache.notifications.map(n => `${n.title}|${n.body}|${n.timestamp}`));
    for (const item of pending) {
      const sig = `${item.title}|${item.body}|${item.timestamp}`;
      if (!seen.has(sig)) {
        seen.add(sig);
        cache.notifications.push(item);
      }
    }
    if (cache.notifications.length > MAX_RECALL_NOTIFICATIONS) {
      cache.notifications = cache.notifications.slice(-MAX_RECALL_NOTIFICATIONS);
    }
    writeRecallCacheFile(cache, backupRoot);
    recallNotifBuffer.splice(0, pending.length);
  } catch (_) {}
}

function recordIncomingNotification(title, body, timestamp = Date.now(), backupRoot) {
  const cleanTitle = typeof title === 'string' ? title.trim() : '';
  const cleanBody = typeof body === 'string' ? body.trim() : '';
  if (!cleanTitle || !cleanBody || cleanBody === MASKED_BODY || isRecalledContent(cleanBody)) return false;
  recallNotifBuffer.push({
    title: cleanTitle.slice(0, 200),
    body: cleanBody.slice(0, 1000),
    timestamp: Number(timestamp) || Date.now()
  });
  if (recallNotifBuffer.length > MAX_RECALL_NOTIFICATIONS) {
    recallNotifBuffer = recallNotifBuffer.slice(-MAX_RECALL_NOTIFICATIONS);
  }
  if (backupRoot) {
    flushRecallNotifications(backupRoot);
  } else {
    clearTimeout(recallNotifFlushTimer);
    recallNotifFlushTimer = setTimeout(() => flushRecallNotifications(), 1500);
  }
  return true;
}

function resolveBackupRoot() {
  return configuredBackupRoot || FALLBACK_BACKUP_ROOT;
}

function sanitizeName(name, fallback = 'unknown') {
  const cleaned = String(name || '')
    .normalize('NFC')
    .replace(/[\\/:*?"<>|\r\n\t]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

function normalizeForMatch(name) {
  return String(name || '')
    .normalize('NFC')
    .replace(/[\s\u00A0]+/g, ' ')
    .trim()
    .toLowerCase();
}

function resolveConversationDir(backupRoot, convName, convId) {
  const id = String(convId ?? '').trim();
  if (!id || id === 'stranger_box') throw new Error('Chưa xác định được ID hội thoại.');
  const key = require('node:crypto').createHash('sha256').update(id).digest('hex').slice(0, 32);
  return path.join(backupRoot, 'conv-' + key);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function logBackupDebug(line) {
  try {
    const root = resolveBackupRoot();
    fs.mkdirSync(root, { recursive: true });
    fs.appendFileSync(
      path.join(root, 'backup-debug.log'),
      `[${new Date().toISOString()}] ${line}\n`,
      'utf8'
    );
  } catch (_) {}
}

function normalizeCategory(category) {
  return VALID_CONV_CATEGORIES.has(category) ? category : '';
}

function indexConvMetaEntry(entry) {
  if (!entry || typeof entry !== 'object') return null;
  const name = typeof entry.name === 'string'
    ? entry.name.replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200)
    : '';
  const convId = entry.convId ? String(entry.convId).trim().slice(0, 120) : '';
  if (!name && !convId) return null;
  const prev = (convId && convMetaById.get(convId)) || (name && convMetaByName.get(normalizeForMatch(name))) || {};
  const hasLabelProp = Object.prototype.hasOwnProperty.call(entry, 'label') && typeof entry.label === 'string';
  const label = hasLabelProp ? entry.label.trim().slice(0, 80) : (prev.label || '');
  const labelColor = hasLabelProp
    ? (typeof entry.labelColor === 'string' && SAFE_COLOR_RE.test(entry.labelColor.trim()) ? entry.labelColor.trim() : '')
    : (prev.labelColor || '');
  const category = normalizeCategory(entry.category) || prev.category || (convId.startsWith('g') ? 'Nhóm' : 'Cá nhân');
  const avatarUrl = typeof entry.avatarUrl === 'string' ? entry.avatarUrl.trim() : (prev.avatarUrl || '');
  const avatarDataUrl = typeof entry.avatarDataUrl === 'string' && SAFE_DATA_IMAGE_RE.test(entry.avatarDataUrl.trim())
    ? entry.avatarDataUrl.trim()
    : (prev.avatarDataUrl || '');
  const merged = {
    ...(convId ? { convId } : (prev.convId ? { convId: prev.convId } : {})),
    name: name || prev.name || '',
    label,
    ...(label && labelColor ? { labelColor } : {}),
    category,
    ...(avatarUrl ? { avatarUrl } : {}),
    ...(avatarDataUrl ? { avatarDataUrl } : {}),
    updatedAt: Number(entry.updatedAt) || Date.now()
  };
  if (merged.convId) convMetaById.set(merged.convId, merged);
  if (merged.name) convMetaByName.set(normalizeForMatch(merged.name), merged);
  if (merged.avatarUrl && merged.avatarDataUrl) {
    avatarDataUrlCache.set(merged.avatarUrl, merged.avatarDataUrl);
  }
  return merged;
}

function loadConvMetaCache(backupRoot = resolveBackupRoot()) {
  const filePath = path.join(backupRoot, CONV_META_FILENAME);
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const items = Array.isArray(raw?.items) ? raw.items : (Array.isArray(raw) ? raw : []);
    const loaded = [];
    for (const item of items) {
      const normalized = indexConvMetaEntry(item);
      if (normalized) loaded.push(normalized);
    }
    return loaded;
  } catch (_) {
    return [];
  }
}

function scheduleAvatarPrefetch(url) {
  if (!url || !/^https?:\/\//i.test(url) || avatarDataUrlCache.has(url) || avatarFetchInFlight.has(url)) return;
  if (typeof fetchMediaBuffer !== 'function' || typeof waitForDownloadData !== 'function') return;
  avatarFetchInFlight.add(url);
  waitForDownloadData(fetchMediaBuffer(url), 10000)
    .then(source => {
      if (!source?.buffer?.length || source.buffer.length > 512 * 1024) return;
      const mime = /^image\/(?:png|jpeg|jpg|gif|webp)/i.test(source.contentType || '')
        ? source.contentType.split(';')[0].trim().toLowerCase()
        : 'image/jpeg';
      const dataUrl = `data:${mime};base64,${source.buffer.toString('base64')}`;
      if (SAFE_DATA_IMAGE_RE.test(dataUrl)) {
        avatarDataUrlCache.set(url, dataUrl);
      }
    })
    .catch(() => {})
    .finally(() => avatarFetchInFlight.delete(url));
}

function saveConvMetaCache(items, backupRoot = resolveBackupRoot()) {
  if (!Array.isArray(items) || items.length === 0) return { saved: 0 };
  if (convMetaByName.size === 0 && convMetaById.size === 0) {
    loadConvMetaCache(backupRoot);
  }
  let saved = 0;
  for (const item of items) {
    const merged = indexConvMetaEntry(item);
    if (merged) {
      saved++;
      if (merged.avatarUrl && !merged.avatarDataUrl && !avatarDataUrlCache.has(merged.avatarUrl)) {
        scheduleAvatarPrefetch(merged.avatarUrl);
      }
    }
  }
  if (saved > 0) {
    const unique = new Map();
    for (const m of convMetaById.values()) unique.set(m.convId || normalizeForMatch(m.name), m);
    for (const m of convMetaByName.values()) unique.set(m.convId || normalizeForMatch(m.name), m);
    let list = Array.from(unique.values());
    if (list.length > MAX_CONV_META) {
      list.sort((a, b) => (Number(a.updatedAt) || 0) - (Number(b.updatedAt) || 0));
      list = list.slice(-MAX_CONV_META);
    }
    try {
      fs.mkdirSync(backupRoot, { recursive: true });
      const filePath = path.join(backupRoot, CONV_META_FILENAME);
      const tmpPath = `${filePath}.tmp`;
      fs.writeFileSync(tmpPath, JSON.stringify({ updatedAt: new Date().toISOString(), items: list }), 'utf8');
      fs.renameSync(tmpPath, filePath);
    } catch (_) {}
  }
  return { saved, total: convMetaByName.size };
}

function resolveNotificationIconDataUrl(icon, meta) {
  try {
    if (icon && typeof icon === 'object' && typeof icon.toDataURL === 'function') {
      if (typeof icon.isEmpty !== 'function' || !icon.isEmpty()) {
        const url = icon.toDataURL();
        if (typeof url === 'string' && SAFE_DATA_IMAGE_RE.test(url)) return url;
      }
    }
  } catch (_) {}

  if (typeof icon === 'string') {
    const trimmed = icon.trim();
    if (SAFE_DATA_IMAGE_RE.test(trimmed)) return trimmed;
    if (trimmed && !/^https?:/i.test(trimmed)) {
      try {
        if (fs.existsSync(trimmed) && fs.statSync(trimmed).isFile()) {
          if (electron.nativeImage?.createFromPath) {
            const img = electron.nativeImage.createFromPath(trimmed);
            if (img && (!img.isEmpty || !img.isEmpty())) {
              const url = img.toDataURL();
              if (SAFE_DATA_IMAGE_RE.test(url)) return url;
            }
          }
          const ext = path.extname(trimmed).toLowerCase();
          const mimeMap = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
          if (mimeMap[ext]) {
            const buf = fs.readFileSync(trimmed);
            if (buf.length > 0 && buf.length <= 1024 * 1024) {
              const dataUrl = `data:${mimeMap[ext]};base64,${buf.toString('base64')}`;
              if (SAFE_DATA_IMAGE_RE.test(dataUrl)) return dataUrl;
            }
          }
        }
      } catch (_) {}
    }
  }

  if (meta?.avatarDataUrl && SAFE_DATA_IMAGE_RE.test(meta.avatarDataUrl)) {
    return meta.avatarDataUrl;
  }
  if (meta?.avatarUrl) {
    const cached = avatarDataUrlCache.get(meta.avatarUrl);
    if (cached && SAFE_DATA_IMAGE_RE.test(cached)) return cached;
    scheduleAvatarPrefetch(meta.avatarUrl);
  }
  return '';
}

function parseNotificationTitle(rawTitle) {
  const normalized = String(rawTitle || '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
  const rules = [
    { re: /^(?:Cộng đồng|Community)\s*:\s*/i, category: 'Cộng đồng' },
    { re: /^(?:Nhóm|Group)\s*:\s*/i, category: 'Nhóm' },
    { re: /^(?:Người lạ|Stranger)\s*:\s*/i, category: 'Người lạ' }
  ];
  for (const rule of rules) {
    if (rule.re.test(normalized)) {
      const cleanTitle = normalized.replace(rule.re, '').trim();
      return { cleanTitle: cleanTitle || normalized, prefixCategory: rule.category };
    }
  }
  return { cleanTitle: normalized, prefixCategory: '' };
}

function lookupConvMetaByTitle(rawTitle, byNameMap = convMetaByName) {
  const title = String(rawTitle || '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
  if (!title || !byNameMap || byNameMap.size === 0) return null;
  const { cleanTitle } = parseNotificationTitle(title);
  for (const candidate of [title, cleanTitle]) {
    if (!candidate) continue;
    const direct = byNameMap.get(normalizeForMatch(candidate));
    if (direct) return direct;

    // Handle patterns like "Sender (Group Name)" or "Sender - Group Name"
    const paren = candidate.match(/\(([^()]{1,160})\)\s*$/);
    if (paren) {
      const hit = byNameMap.get(normalizeForMatch(paren[1]));
      if (hit) return hit;
    }
    const dashIdx = candidate.lastIndexOf(' - ');
    if (dashIdx > 0) {
      const hit = byNameMap.get(normalizeForMatch(candidate.slice(dashIdx + 3)));
      if (hit) return hit;
    }
  }
  return null;
}

function resolveCompactPopupDisplay(options = {}, byNameMap = convMetaByName) {
  const { cleanTitle, prefixCategory } = parseNotificationTitle(options.title || 'Zalo');
  const rawBody = String(options.rawBody !== undefined ? options.rawBody : (options.body || '')).trim();
  const meta = options.meta || lookupConvMetaByTitle(options.title, byNameMap);
  const displayTitle = (meta?.name || cleanTitle || 'Zalo').slice(0, 200);
  const hasGroupBodySender = rawBody && rawBody !== MASKED_BODY && /^[^:\r\n]{1,40}:\s+\S/.test(rawBody);
  const fallbackCategory = hasGroupBodySender ? 'Nhóm' : 'Cá nhân';
  let category = '';
  if (prefixCategory === 'Cộng đồng' || prefixCategory === 'Người lạ') {
    category = prefixCategory;
  } else {
    category = normalizeCategory(meta?.category) || prefixCategory || fallbackCategory;
  }
  const label = meta?.label ? String(meta.label).trim() : '';
  const displaySub = (label || category).slice(0, 120);
  const labelColor = label && meta?.labelColor && SAFE_COLOR_RE.test(meta.labelColor) ? meta.labelColor : '';
  const iconDataUrl = resolveNotificationIconDataUrl(options.icon, meta);
  const initialMatch = displayTitle.match(/[\p{L}\p{N}]/u);
  const fallbackInitial = initialMatch ? initialMatch[0].toUpperCase() : 'Z';
  return {
    displayTitle,
    displaySub,
    isLabel: Boolean(label),
    labelColor,
    category,
    iconDataUrl,
    fallbackInitial
  };
}

function compactNotificationBounds(workArea) {
  const margin = 12;
  const width = Math.min(268, Math.max(1, workArea.width - 2 * margin));
  const height = Math.min(64, Math.max(1, workArea.height - 2 * margin));
  return {
    width, height,
    x: workArea.x + workArea.width - width - margin,
    y: workArea.y + workArea.height - height - margin
  };
}

function restoreZaloWindow() {
  const main = electron.BrowserWindow.getAllWindows().find(window =>
    !window.isDestroyed() && /^file:\/\/\/.*\/pc-dist\/index\.html(?:[?#]|$)/i.test(window.webContents.getURL())
  );
  if (!main) return;
  if (main.isMinimized()) main.restore();
  if (!main.isVisible()) main.show();
  main.focus();
}

function showCompactNotification(options, callbacks = {}) {
  if (process.platform !== 'win32' || !app?.isReady() || !electron.BrowserWindow || !electron.screen) return null;
  if (electron.powerMonitor?.getSystemIdleState(1) === 'locked') return null;
  const screen = electron.screen;
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const bounds = compactNotificationBounds(display.workArea);
  const win = new electron.BrowserWindow({
    ...bounds, title: 'Thông báo Zalo · CuongTQ', show: false, frame: false,
    backgroundColor: '#162521', hasShadow: false,
    skipTaskbar: true, resizable: false, movable: false, alwaysOnTop: true,
    webPreferences: {
      sandbox: true, contextIsolation: true, nodeIntegration: false, devTools: false,
      backgroundThrottling: false, preload: path.join(__dirname, 'zadark-compact-preload.js')
    }
  });
  const previous = compactPopup;
  compactPopup = win;
  if (previous && !previous.isDestroyed()) previous.destroy();
  let timer;
  let loadFailed = false;
  let actionHandled = false;
  const startTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { if (!win.isDestroyed()) win.destroy(); }, 8000);
  };
  win.once('closed', () => {
    clearTimeout(timer);
    if (compactPopup === win) compactPopup = null;
    if (!loadFailed) callbacks.close?.();
  });
  const actionOrigin = 'https://cuongtq-popup.invalid';
  const handleAction = action => {
    if (win.isDestroyed()) return;
    if (action === 'pause') clearTimeout(timer);
    if (action === 'resume') startTimer();
    if ((action !== 'open' && action !== 'close') || actionHandled) return;
    actionHandled = true;
    try {
      if (action === 'open' && callbacks.click) {
        restoreZaloWindow();
        callbacks.click();
      }
    } finally {
      if (!win.isDestroyed()) win.destroy();
    }
  };
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    event.preventDefault();
    if (url.startsWith(`${actionOrigin}/`)) handleAction(url.slice(actionOrigin.length + 1));
  });
  win.webContents.on('ipc-message', (_event, channel, action) => {
    if (channel === 'cuongtq-compact-popup') handleAction(action);
  });
  const resolved = resolveCompactPopupDisplay(options);
  const title = escapeHtml(resolved.displayTitle);
  const subText = escapeHtml(resolved.displaySub);
  const safeIconUrl = resolved.iconDataUrl && SAFE_DATA_IMAGE_RE.test(resolved.iconDataUrl) ? resolved.iconDataUrl : '';
  const avatarHtml = safeIconUrl
    ? `<img class="avatar" src="${safeIconUrl}" alt="">`
    : `<span class="brand" aria-hidden="true">${escapeHtml(resolved.fallbackInitial)}</span>`;
  const dotHtml = resolved.isLabel && resolved.labelColor
    ? `<span class="tag-dot" style="background:${escapeHtml(resolved.labelColor)}" aria-hidden="true"></span>`
    : '';
  const page = `<!doctype html><html lang="vi"><head><meta charset="utf-8">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
  <style>
    *{box-sizing:border-box} html,body{margin:0;width:100%;height:100%;overflow:hidden}
    body{display:flex;align-items:center;border:1px solid #3d5650;background:#162521;color:#f1fff8;font:13px 'Segoe UI',sans-serif}
    a{color:inherit;text-decoration:none} a:focus-visible{outline:1px solid #68e5b3;outline-offset:-2px}
    .message{display:flex;align-items:center;gap:10px;min-width:0;flex:1;height:100%;padding:0 0 0 10px}
    .brand{display:grid;place-items:center;width:36px;height:36px;border-radius:10px;background:#28594a;color:#b9ffe1;font-size:14px;font-weight:700;flex:none}
    .avatar{display:block;width:36px;height:36px;border-radius:10px;object-fit:cover;flex:none;background:#28594a;border:1px solid rgba(255,255,255,0.12)}
    .copy{min-width:0;flex:1}
    strong,.body{display:block;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
    strong{font-weight:600;line-height:1.25}
    .body{display:flex;align-items:center;gap:5px;margin-top:3px;color:#b9cbc2;font-size:11.5px;line-height:1.2}
    .sub-label{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
    .tag-dot{width:7px;height:7px;border-radius:50%;flex:none;display:inline-block}
    .close{display:grid;place-items:center;align-self:flex-start;margin:4px 4px 0 2px;width:24px;height:24px;flex:none;color:#b9cbc2;font-size:17px;border-radius:6px}
    .close:hover{background:#38534a;color:white}
  </style></head><body><a id="popup-open" class="message" href="${actionOrigin}/open">
  ${avatarHtml}<span class="copy"><strong>${title}</strong><span class="body">${dotHtml}<span class="sub-label">${subText}</span></span></span></a>
  <a id="popup-close" class="close" href="${actionOrigin}/close" aria-label="Đóng thông báo">×</a></body></html>`;
  win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`).then(() => {
    if (win.isDestroyed()) return;
    win.showInactive();
    win.setAlwaysOnTop(true, 'screen-saver');
    win.moveTop();
    if (options.silent !== true) shell?.beep?.();
    startTimer();
    callbacks.show?.();
  }, () => {
    if (win.isDestroyed()) return;
    loadFailed = true;
    win.destroy();
    callbacks.failed?.();
  });
  return win;
}

function notificationShow(nativeShow) {
  return function (...args) {
    const forward = () => Reflect.apply(nativeShow, this, args);
    const state = notificationStates.get(this) || {};
    let options = state.options;
    try {
      options ||= {
        title: this.title, body: this.body, silent: this.silent, subtitle: this.subtitle,
        icon: this.icon, actions: this.actions, hasReply: this.hasReply, toastXml: this.toastXml,
        timeoutType: this.timeoutType
      };
      if (options.title && options.body) {
        recordIncomingNotification(options.title, options.body, Date.now());
      }
      if (compactNotificationsEnabled && options.title && options.body &&
          !options.subtitle && !options.actions?.length && !options.hasReply && !options.toastXml &&
          options.timeoutType !== 'never') {
        notificationStates.set(this, state);
        state.popup = showCompactNotification({
          title: options.title,
          body: hideIncomingEnabled ? MASKED_BODY : options.body,
          rawBody: options.body,
          icon: options.icon,
          meta: options.meta,
          silent: options.silent
        }, {
          show: () => this.emit('show'),
          click: () => this.emit('click'),
          close: () => { state.popup = null; this.emit('close'); },
          failed: () => { state.popup = null; forward(); }
        });
        if (state.popup) return;
      }
      if (!state.options && hideIncomingEnabled && this.body) this.body = MASKED_BODY;
    } catch (_) {}
    return forward();
  };
}

function notificationClose(nativeClose) {
  return function (...args) {
    const popup = notificationStates.get(this)?.popup;
    if (popup && !popup.isDestroyed()) return popup.destroy();
    return Reflect.apply(nativeClose, this, args);
  };
}

const patchedNotificationConstructors = new WeakMap();

function createPatchedNotification(OriginalNotification) {
  if (!OriginalNotification) return OriginalNotification;
  const previous = patchedNotificationConstructors.get(OriginalNotification);
  if (previous) return previous;
  const prototype = OriginalNotification.prototype;
  const routedShow = notificationShow(prototype.show);
  const routedClose = notificationClose(prototype.close);
  // Some Zalo modules hold the original constructor, and native instances can own show/close.
  for (const [name, routed] of [['show', routedShow], ['close', routedClose]]) {
    if (typeof prototype[name] !== 'function') continue;
    const descriptor = Object.getOwnPropertyDescriptor(prototype, name);
    try {
      Object.defineProperty(prototype, name, { configurable: true, writable: true, ...descriptor, value: routed });
    } catch (_) {}
  }
  class PatchedNotification extends OriginalNotification {
    constructor(options = {}) {
      const sanitized = hideIncomingEnabled && options && typeof options === 'object'
        ? { ...options, ...(options.body ? { body: MASKED_BODY } : {}), ...(options.subtitle ? { subtitle: '' } : {}) }
        : options;
      super(sanitized);
      notificationStates.set(this, { options });
      if (this.show !== routedShow) {
        const show = notificationShow(this.show);
        try { Object.defineProperty(this, 'show', { value: show, configurable: true }); } catch (_) {}
      }
      if (this.close !== routedClose) {
        const close = notificationClose(this.close);
        try { Object.defineProperty(this, 'close', { value: close, configurable: true }); } catch (_) {}
      }
    }
  }
  patchedNotificationConstructors.set(OriginalNotification, PatchedNotification);
  return PatchedNotification;
}

let zaloPartitionReadyPromise = null;

function waitForZaloPartitionReady() {
  if (zaloPartitionReadyPromise) return zaloPartitionReadyPromise;
  if (!app || typeof app.whenReady !== 'function') {
    zaloPartitionReadyPromise = Promise.resolve();
    return zaloPartitionReadyPromise;
  }
  zaloPartitionReadyPromise = new Promise((resolve) => {
    let settled = false;
    let settleTimer = null;
    let fallbackTimer = null;
    const isZaloPartitionSession = (ses) =>
      Boolean(ses && typeof ses.storagePath === 'string' && /[\\/]Partitions[\\/]zalo$/i.test(ses.storagePath));

    const finish = (delayMs) => {
      if (settled) return;
      settled = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      try { app.removeListener?.('session-created', onSessionCreated); } catch (_) {}
      try { app.removeListener?.('web-contents-created', onWebContentsCreated); } catch (_) {}
      settleTimer = setTimeout(resolve, delayMs);
      if (typeof settleTimer.unref === 'function') settleTimer.unref();
    };

    const onSessionCreated = (ses) => {
      if (isZaloPartitionSession(ses)) finish(150);
    };
    const onWebContentsCreated = (_event, contents) => {
      if (isZaloPartitionSession(contents?.session)) finish(150);
    };

    try { app.on?.('session-created', onSessionCreated); } catch (_) {}
    try { app.on?.('web-contents-created', onWebContentsCreated); } catch (_) {}

    Promise.resolve(app.whenReady()).then(() => {
      if (settled) return;
      fallbackTimer = setTimeout(() => finish(0), 4000);
      if (typeof fallbackTimer.unref === 'function') fallbackTimer.unref();
    }).catch(() => finish(0));
  });
  return zaloPartitionReadyPromise;
}

function wrapElectronAppForZaDark(rawApp) {
  if (!rawApp || typeof rawApp !== 'object') return rawApp;
  return new Proxy(rawApp, {
    get(target, prop, receiver) {
      if (prop === 'whenReady') {
        return () => waitForZaloPartitionReady();
      }
      const val = Reflect.get(target, prop, receiver);
      return typeof val === 'function' ? val.bind(target) : val;
    }
  });
}

function installElectronHook() {
  if (!electron) return;
  try {
    const PatchedNotification = electron.Notification ? createPatchedNotification(electron.Notification) : null;
    if (!Module.__zdcElectronHooked && (PatchedNotification || electron.app)) {
      Module.__zdcElectronHooked = true;
      const origLoad = Module._load;
      Module._load = function (request, parent, isMain) {
        const exported = origLoad.apply(this, arguments);
        if (request === 'electron' && exported && typeof exported === 'object') {
          const isZaDarkMain = typeof parent?.filename === 'string' && /[\\/]zadark-main\.min\.js$/i.test(parent.filename);
          if (!exported.Notification && !(isZaDarkMain && exported.app)) return exported;
          return new Proxy(exported, {
            get(target, prop, receiver) {
              if (prop === 'Notification' && PatchedNotification) return PatchedNotification;
              if (prop === 'app' && isZaDarkMain && target.app) return wrapElectronAppForZaDark(target.app);
              return Reflect.get(target, prop, receiver);
            }
          });
        }
        return exported;
      };
    }
  } catch (_) {}
}

function parseContentDispositionFilename(headerVal) {
  if (!headerVal || typeof headerVal !== 'string') return '';
  const utf8Match = headerVal.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;\r\n]+)/i);
  if (utf8Match && utf8Match[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
    } catch (_) {}
  }
  const plainMatch = headerVal.match(/filename\s*=\s*"([^"]+)"|filename\s*=\s*([^;\r\n]+)/i);
  const raw = plainMatch ? (plainMatch[1] || plainMatch[2] || '').trim() : '';
  if (!raw) return '';
  try {
    return decodeURIComponent(raw);
  } catch (_) {
    return raw;
  }
}

const HTML_START = /^(?:<!--[^]*?-->\s*)*<(?:!doctype\s+html\b|html\b|head\b|body\b|script\b|title\b)/i;

function inferExtension(urlStr, contentType, fallbackName, buffer) {
  if (!buffer?.length) return '';
  const expected = path.extname(String(fallbackName || '')).toLowerCase();
  const urlExt = path.extname(String(urlStr || '').split(/[?#]/)[0]).toLowerCase();
  const hint = expected || urlExt;
  const hex = buffer.subarray(0, 12).toString('hex');
  const sample = buffer.subarray(0, 2048).toString('utf8').trimStart();
  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  const html = HTML_START.test(sample);
  if (html || mime === 'text/html' || mime === 'application/xhtml+xml') {
    return ['.htm', '.html', '.xhtml'].includes(expected) && html ? expected : '';
  }
  if (/^(?:<\?xml[^>]*>\s*)?<Error\b/i.test(sample)) return '';

  let actual = '';
  if (hex.startsWith('255044462d')) actual = '.pdf';
  else if (hex.startsWith('ffd8ff')) actual = '.jpg';
  else if (hex.startsWith('89504e470d0a1a0a')) actual = '.png';
  else if (/^47494638(?:37|39)61/.test(hex)) actual = '.gif';
  else if (/^52494646[\da-f]{8}57454250/.test(hex)) actual = '.webp';
  else if (hex.startsWith('ff0a') || hex.startsWith('0000000c4a584c20')) actual = '.jxl';
  else if (hex.startsWith('424d')) actual = '.bmp';
  else if (/^52494646[\da-f]{8}57415645/.test(hex)) actual = '.wav';
  else if (/^52494646[\da-f]{8}41564920/.test(hex)) actual = '.avi';
  else if (/^[\da-f]{8}66747970/.test(hex)) actual = ['.mov', '.m4a'].includes(hint) ? hint : '.mp4';
  else if (hex.startsWith('494433') || /^ff[ef][\da-f]{2}/.test(hex)) actual = '.mp3';
  else if (hex.startsWith('1a45dfa3')) actual = hint === '.mkv' ? hint : '.webm';
  else if (hex.startsWith('377abcaf271c')) actual = '.7z';
  else if (hex.startsWith('526172211a07')) actual = '.rar';
  else if (/^504b(?:0304|0506|0708)/.test(hex)) {
    const officeEntry = {
      '.pptx': 'ppt/presentation.xml',
      '.docx': 'word/document.xml',
      '.xlsx': 'xl/workbook.xml'
    };
    actual = Object.keys(officeEntry).find(ext => buffer.includes(officeEntry[ext])) || '.zip';
  } else if (hex.startsWith('d0cf11e0a1b11ae1')) {
    const hasStream = name => buffer.includes(Buffer.from(name, 'utf16le'));
    if (hasStream('PowerPoint Document')) actual = '.ppt';
    else if (hasStream('WordDocument')) actual = '.doc';
    else if (hasStream('Workbook') || hasStream('Book')) actual = '.xls';
    else if (!['.ppt', '.doc', '.xls'].includes(hint)) actual = '.ole';
  } else if (/^(?:<\?xml[^>]*>\s*)?<svg(?:\s|>)/i.test(sample)) {
    actual = '.svg';
  }

  const normalize = ext => ext === '.jpeg' ? '.jpg' : ext;
  const checked = new Set([
    '.pdf', '.jpg', '.png', '.gif', '.webp', '.jxl', '.bmp', '.wav', '.avi', '.mp4', '.mov',
    '.m4a', '.mp3', '.webm', '.mkv', '.7z', '.rar', '.zip', '.pptx', '.docx', '.xlsx',
    '.ppt', '.doc', '.xls', '.svg'
  ]);
  if (expected && checked.has(normalize(expected)) && normalize(expected) !== actual) return '';
  if (actual) return normalize(expected) === actual ? expected : actual;
  if (checked.has(normalize(hint))) return '';
  if (['.htm', '.html', '.xhtml'].includes(hint)) return '';
  return /^\.[a-z0-9]{1,12}$/i.test(hint) ? hint : '.bin';
}

function buildCleanMediaPath(mediaDir, item, ext, buffer) {
  let base;
  if (item.filename) {
    const cleanFile = sanitizeName(item.filename, 'file');
    base = path.basename(cleanFile, path.extname(cleanFile));
  } else {
    const ts = item.timestamp ? new Date(Number(item.timestamp)) : new Date();
    const stamp = isNaN(ts.getTime())
      ? new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19)
      : `${ts.getFullYear()}-${String(ts.getMonth() + 1).padStart(2, '0')}-${String(ts.getDate()).padStart(2, '0')}_${String(ts.getHours()).padStart(2, '0')}-${String(ts.getMinutes()).padStart(2, '0')}-${String(ts.getSeconds()).padStart(2, '0')}`;
    base = `${stamp}_${sanitizeName(item.id, 'item').slice(-6)}`;
  }
  for (let number = 1; ; number++) {
    const suffix = number === 1 ? '' : ` (${number})`;
    const candidate = path.join(mediaDir, `${base}${suffix}${ext}`);
    if (!fs.existsSync(candidate)) return candidate;
    const stat = fs.statSync(candidate);
    if (stat.isFile() && stat.size === buffer.length && fs.readFileSync(candidate).equals(buffer)) return null;
  }
}

function downloadBufferWithNode(urlStr, redirects = 0) {
  return new Promise((resolve, reject) => {
    if (redirects > 5) return reject(new Error('Too many redirects'));
    const client = urlStr.startsWith('https:') ? https : http;
    const req = client.get(urlStr, { timeout: 15000 }, (res) => {
      res.on('error', reject);
      res.on('aborted', () => reject(new Error('Download interrupted')));
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        try {
          const redirect = new URL(res.headers.location, urlStr);
          if (!['http:', 'https:'].includes(redirect.protocol)) throw new Error('Unsupported redirect');
          return downloadBufferWithNode(redirect.href, redirects + 1).then(resolve, reject);
        } catch (error) {
          return reject(error);
        }
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(Object.assign(new Error(`HTTP ${res.statusCode}`), { code: `HTTP_${res.statusCode}` }));
      }
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () =>
        resolve({
          buffer: Buffer.concat(chunks),
          contentType: res.headers['content-type'] || '',
          dispositionName: parseContentDispositionFilename(res.headers['content-disposition'])
        })
      );
    });
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy(Object.assign(new Error('Timeout'), { code: 'DOWNLOAD_TIMEOUT' }));
    });
  });
}

function waitForDownloadData(operation, timeoutMs = 15000) {
  let timer;
  const noProgress = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error('No response data received'), {
      code: 'DOWNLOAD_TIMEOUT'
    })), timeoutMs);
  });
  return Promise.race([operation, noProgress]).finally(() => clearTimeout(timer));
}

async function readResponseBuffer(response) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  const chunks = [];
  try {
    for (;;) {
      const { value, done } = await waitForDownloadData(reader.read());
      if (done) return Buffer.concat(chunks);
      chunks.push(Buffer.from(value));
    }
  } catch (error) {
    reader.cancel().catch(() => {});
    throw error;
  }
}

async function fetchMediaBuffer(urlStr) {
  let sessionFailure;
  if (session && net && typeof net.fetch === 'function') {
    try {
      const ses = session.fromPartition(PARTITION_NAME);
      const pending = ses.fetch(urlStr);
      let res;
      try {
        res = await waitForDownloadData(pending);
      } catch (error) {
        pending.then(response => response.body?.cancel()).catch(() => {});
        throw error;
      }
      if (res.ok) {
        return {
          buffer: await readResponseBuffer(res),
          contentType: res.headers.get('content-type') || '',
          dispositionName: parseContentDispositionFilename(res.headers.get('content-disposition'))
        };
      }
      res.body?.cancel().catch(() => {});
      if (res.status === 404 || res.status === 410) return { httpStatus: res.status };
      sessionFailure = `HTTP_${res.status}`;
    } catch (error) {
      sessionFailure = error.code || 'SESSION_DOWNLOAD_ERROR';
    }
  }
  try {
    return await downloadBufferWithNode(urlStr);
  } catch (error) {
    if (sessionFailure) error.sessionFailure = sessionFailure;
    throw error;
  }
}

function readArchive(file, field, convId) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  const record = JSON.parse(raw);
  const rows = record?.[field];
  if (!Array.isArray(rows) || (record.count != null && record.count !== rows.length) ||
      rows.some(row => field === 'messages' ? !row?.id : typeof row !== 'string') ||
      (convId != null && String(record.conversationId ?? '') !== String(convId))) {
    throw new Error('Kho không hợp lệ hoặc sai ID hội thoại: ' + file);
  }
  return record;
}

// Inventory scans tolerate damaged sources. Writers must propagate every read error.
function readMessagesArchive(msgDir) {
  try {
    const record = readArchive(path.join(msgDir, 'messages.json'), 'messages');
    const folder = path.dirname(msgDir);
    if (/^conv-[0-9a-f]{32}$/.test(path.basename(folder))) {
      const expected = resolveConversationDir(path.dirname(folder), record?.conversation, record?.conversationId);
      if (expected !== folder) return null;
    }
    return record;
  } catch (_) { return null; }
}

function replaceArchive(file, data) {
  const temp = file + '.' + require('node:crypto').randomUUID() + '.tmp';
  const fd = fs.openSync(temp, 'wx');
  try {
    try {
      fs.writeFileSync(fd, data, 'utf8');
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const check = fs.readFileSync(temp, 'utf8');
    if (check !== data) throw new Error('Ghi thiếu dữ liệu sao lưu.');
    JSON.parse(check);
    fs.renameSync(temp, file);
  } finally {
    try { fs.unlinkSync(temp); } catch (_) {}
  }
}

function workInventory() {
  const candidates = [
    { directory: resolveBackupRoot(), key: 'active', label: 'Đang dùng' },
    { directory: PREFERRED_BACKUP_ROOT, key: 'drive', label: 'Google Drive' },
    { directory: FALLBACK_BACKUP_ROOT, key: 'local', label: 'Máy này' }
  ];
  const roots = [];
  const seen = new Set();
  for (const item of candidates) {
    if (!item.directory) continue;
    const norm = path.normalize(item.directory).toLowerCase();
    if (seen.has(norm)) continue;
    seen.add(norm);
    roots.push(item);
  }
  return readWorkSources(roots, readMessagesArchive);
}

function requireZaloWorkPage(url) {
  const expected = path.join(path.dirname(__dirname), 'index.html');
  let actual;
  try { actual = fileURLToPath(url); } catch (_) {}
  if (!actual || path.normalize(actual).toLowerCase() !== expected.toLowerCase()) {
    throw new Error('Mở tính năng xuất từ cửa sổ chính Zalo.');
  }
}

function listWorkConversations() {
  const inventory = workInventory();
  return {
    sources: inventory.sources.map(({ messages, ...source }) => source),
    unreadableCount: inventory.unreadableSources.length,
    failedRoots: inventory.failedRoots
  };
}

async function exportWorkReview({ sources, days, aliases } = {}) {
  const review = buildWorkExport(workInventory(), sources, { days, aliases });
  const day = new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const options = {
    title: 'Xuất file',
    defaultPath: path.join(app.getPath('downloads'), `Zalo-ra-viec-${day}.json`),
    filters: [{ name: 'Dữ liệu rà việc', extensions: ['json'] }]
  };
  const parent = electron.BrowserWindow.getFocusedWindow();
  const selection = parent ? await electron.dialog.showSaveDialog(parent, options) : await electron.dialog.showSaveDialog(options);
  if (selection.canceled || !selection.filePath) return { canceled: true };
  fs.writeFileSync(selection.filePath, JSON.stringify(review, null, 2), 'utf8');
  return { filename: path.basename(selection.filePath), ...review.scope };
}

function renderedMessageId(message) {
  const id = message?.domId || message?.id;
  return typeof id === 'string' && id.startsWith('bb_msg_id_') ? id : '';
}

function getHistoryAdditions(convName, convId, current, backupRoot = resolveBackupRoot()) {
  if (!convId || !Array.isArray(current)) return { additions: [], verified: false };
  const folder = resolveConversationDir(backupRoot, convName, convId);
  const archive = readMessagesArchive(path.join(folder, 'messages'));
  if (!archive || String(archive.conversationId) !== String(convId)) return { additions: [], verified: false };

  const currentIds = new Set(current.map(renderedMessageId).filter(Boolean));
  const archivedById = new Map(archive.messages.flatMap(message => {
    const key = renderedMessageId(message);
    return key && message.time && typeof message.content === 'string' ? [[key, message]] : [];
  }));
  const additions = [...archivedById].filter(([id]) => !currentIds.has(id)).map(([id, message]) => ({
    ...message, id, domId: undefined
  }));
  return { additions, verified: true };
}

function saveMessagesBackup(convName, incomingMessages, backupRoot = resolveBackupRoot(), verifiedConvId) {
  const convDir = resolveConversationDir(backupRoot, convName, verifiedConvId);
  const msgDir = path.join(convDir, 'messages');
  fs.mkdirSync(msgDir, { recursive: true });

  const jsonPath = path.join(msgDir, 'messages.json');
  const archive = readArchive(jsonPath, 'messages', verifiedConvId);
  const existing = archive?.messages || [];

  const byId = new Map();
  for (const m of existing) {
    if (m && m.id) byId.set(String(m.id), m);
  }
  const byDomId = new Map();
  for (const m of byId.values()) {
    if (m.domId) byDomId.set(String(m.domId), String(m.id));
  }
  for (const m of incomingMessages || []) {
    if (!m || !m.id) continue;
    const domId = m.domId || (/^bb_msg_id_/.test(m.id) ? m.id : '');
    const id = String(m.domId ? m.id : byDomId.get(domId) || m.id);
    const original = byId.get(id);
    const prev = original || byId.get(domId);
    if (domId && domId !== id) {
      byId.delete(domId);
      byDomId.set(domId, id);
    }
    if (!prev) {
      byId.set(id, m);
      continue;
    }
    const prevRecalled = isRecalledContent(prev.content, prev.type);
    const nextRecalled = isRecalledContent(m.content, m.type);
    if (!prevRecalled && nextRecalled) {
      if (!prev.recalled) {
        byId.set(id, { ...prev, id, ...(domId && domId !== id ? { domId } : {}), recalled: true });
      }
      continue;
    }
    const betterTime = (!prev.time && m.time) ? m.time : prev.time;
    const betterSender =
      (!prev.sender || prev.sender === 'Người gửi') && m.sender && m.sender !== 'Người gửi'
        ? m.sender
        : prev.sender;
    if ((domId && domId !== id && !original?.domId) || betterTime !== prev.time || betterSender !== prev.sender ||
        (m.type === 'file' && m.content !== prev.content) || (!prev.timestamp && m.timestamp)) {
      byId.set(id, { ...prev, ...m, id, ...(domId && domId !== id ? { domId } : {}),
        time: betterTime, sender: betterSender });
    }
  }

  const merged = Array.from(byId.values()).sort(
    (a, b) => (Number(a.timestamp) || 0) - (Number(b.timestamp) || 0)
  );

  replaceArchive(
    jsonPath,
    JSON.stringify(
      {
        conversation: convName,
        conversationId: String(verifiedConvId),
        updatedAt: new Date().toISOString(),
        count: merged.length,
        messages: merged
      },
      null,
      2
    )
  );

  const txtLines = [
    `Cuộc trò chuyện: ${convName}`,
    `Cập nhật: ${new Date().toLocaleString('vi-VN')}`,
    `Tổng: ${merged.length} tin nhắn`,
    '='.repeat(50),
    ''
  ];
  for (const m of merged) {
    txtLines.push(`[${m.time || ''}] ${m.sender || ''}: ${m.content || ''}`);
    txtLines.push('');
  }
  fs.writeFileSync(path.join(msgDir, 'messages.txt'), txtLines.join('\n'), 'utf8');

  const htmlRows = merged
    .map(
      (m) =>
        `<div class="msg"><div class="meta"><b>${escapeHtml(m.sender)}</b> <span>${escapeHtml(
          m.time
        )}</span></div><div class="body">${escapeHtml(m.content).replace(/\n/g, '<br>')}</div></div>`
    )
    .join('\n');
  const htmlDoc = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>${escapeHtml(
    convName
  )}</title><style>body{font-family:system-ui,sans-serif;background:#18191c;color:#e4e6eb;max-width:840px;margin:24px auto;padding:0 16px}h1{font-size:20px;border-bottom:1px solid #333;padding-bottom:10px}.msg{background:#24262b;border-radius:10px;padding:10px 14px;margin-bottom:10px}.meta{font-size:12px;color:#9aa0a6;margin-bottom:4px}.meta b{color:#7ab7ff}.body{font-size:14px;line-height:1.45;word-break:break-word}</style></head><body><h1>${escapeHtml(
    convName
  )} (${merged.length} tin nhắn)</h1>${htmlRows}</body></html>`;
  fs.writeFileSync(path.join(msgDir, 'messages.html'), htmlDoc, 'utf8');

  return { count: merged.length, dir: msgDir };
}

function saveLinksBackup(convName, incomingLinks, backupRoot = resolveBackupRoot(), convId) {
  if (!Array.isArray(incomingLinks) || incomingLinks.length === 0) return { count: 0 };
  const convDir = resolveConversationDir(backupRoot, convName, convId);
  const msgDir = path.join(convDir, 'messages');
  fs.mkdirSync(msgDir, { recursive: true });

  const jsonPath = path.join(msgDir, 'links.json');
  const linkSet = new Set();
  const parsed = readArchive(jsonPath, 'links', convId);
  parsed?.links.forEach(link => linkSet.add(link));
  incomingLinks.forEach((l) => {
    if (typeof l === 'string' && /^https?:\/\//i.test(l)) linkSet.add(l);
  });

  const links = Array.from(linkSet);
  replaceArchive(
    jsonPath,
    JSON.stringify({ conversation: convName, conversationId: String(convId), count: links.length, links }, null, 2)
  );
  fs.writeFileSync(path.join(msgDir, 'links.txt'), links.join('\n') + '\n', 'utf8');
  return { count: links.length, dir: msgDir };
}

function saveValidatedMedia(mediaDir, item, source, url, rejectSource) {
  const { buffer, contentType, dispositionName } = source;
  if (!buffer?.length) {
    rejectSource(source.httpStatus ? `HTTP_${source.httpStatus}` : 'EMPTY_RESPONSE');
    return '';
  }
  const effective = { ...item, filename: item.filename || dispositionName || '' };
  const ext = inferExtension(url, contentType, effective.filename, buffer);
  if (!ext || (item.kind === 'image' && ext === '.bin')) {
    const sample = buffer.subarray(0, 2048).toString('utf8').trimStart();
    const html = HTML_START.test(sample) || /^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(contentType || '');
    rejectSource(html ? 'HTML_RESPONSE' : 'FORMAT_MISMATCH');
    return '';
  }
  const outPath = buildCleanMediaPath(mediaDir, effective, ext, buffer);
  if (!outPath) return 'existing';
  fs.writeFileSync(outPath, buffer, { flag: 'wx' });
  return 'downloaded';
}

async function saveMediaItem(mediaDir, item) {
  const attempts = [];
  const retryUntil = Date.now() + 90000;
  const rejected = (reason, url = '') => {
    let host;
    try { host = /^https?:/i.test(url) ? new URL(url).hostname : undefined; } catch (_) {}
    const code = /^[A-Z0-9_]+$/.test(reason || '') ? reason : 'DOWNLOAD_ERROR';
    attempts.push({ reason: code, ...(host ? { host } : {}) });
  };
  try {
    const match = typeof item.dataUrl === 'string' && /^data:([^;]+);base64,(.+)$/.exec(item.dataUrl);
    if (match) {
      const result = saveValidatedMedia(mediaDir, item, {
        buffer: Buffer.from(match[2], 'base64'),
        contentType: match[1]
      }, '', reason => rejected(reason));
      if (result) return { status: result };
    }
  } catch (err) {
    if (err.code) throw err;
    rejected('INVALID_RENDERER_DATA');
  }

  const candidates = new Set([item.url, ...(Array.isArray(item.fallbackUrls) ? item.fallbackUrls : [])]);
  for (const url of candidates) {
    if (typeof url !== 'string' || !url) continue;
    const remaining = retryUntil - Date.now();
    if (remaining <= 0) {
      rejected('RETRY_WINDOW_EXPIRED');
      break;
    }
    let source;
    try {
      if (/^https?:\/\//i.test(url)) {
        source = await waitForDownloadData(fetchMediaBuffer(url), Math.min(45000, remaining));
      } else {
        const localPath = /^(file|zfile):\/\//i.test(url)
          ? decodeURIComponent(url.replace(/^(file|zfile):\/\/\/?/i, '')).replace(/\//g, path.sep)
          : /^[a-zA-Z]:[\\/]/.test(url) ? url : '';
        if (localPath && fs.statSync(localPath).isFile()) {
          source = { buffer: fs.readFileSync(localPath), dispositionName: path.basename(localPath) };
        }
        if (!source) rejected(localPath ? 'LOCAL_FILE_UNAVAILABLE' : 'RENDERER_SOURCE_UNAVAILABLE', url);
      }
    } catch (err) {
      if (err.sessionFailure && err.sessionFailure !== err.code) rejected(err.sessionFailure, url);
      rejected(err.code === 'ENOENT' ? 'LOCAL_FILE_UNAVAILABLE' : err.code, url);
      continue;
    }
    if (!source) continue;
    const result = saveValidatedMedia(mediaDir, item, source, url, reason => rejected(reason, url));
    if (result) return { status: result };
  }
  return { status: 'failed', attempts: attempts.length ? attempts : [{ reason: 'NO_SOURCE' }] };
}

async function saveMediaBackup(convName, items, backupRoot = resolveBackupRoot(), convId) {
  const counts = { downloaded: 0, existing: 0, failed: 0, savedUrls: [], failures: [] };
  if (!Array.isArray(items) || items.length === 0) return counts;
  const convDir = resolveConversationDir(backupRoot, convName, convId);
  const mediaDir = path.join(convDir, 'media');
  fs.mkdirSync(mediaDir, { recursive: true });

  for (const item of items) {
    const recordFailure = attempts => counts.failures.push({
      messageId: item?.id || '',
      filename: item?.filename ? sanitizeName(item.filename) : '',
      kind: item?.kind || 'file',
      timestamp: item?.timestamp,
      attempts
    });
    if (!item?.url && !item?.id) {
      counts.failed++;
      recordFailure([{ reason: 'NO_SOURCE' }]);
      continue;
    }
    const key = JSON.stringify([mediaDir, item.url || item.id, item.filename]);
    const pending = mediaSavesInProgress.get(key);
    try {
      const save = pending || saveMediaItem(mediaDir, item);
      if (!pending) mediaSavesInProgress.set(key, save);
      const result = await save;
      counts[pending && result.status === 'downloaded' ? 'existing' : result.status]++;
      if (result.status === 'failed') recordFailure(result.attempts);
      else counts.savedUrls.push(item.originalUrl || item.url);
    } catch (err) {
      counts.failed++;
      recordFailure([{ reason: 'WRITE_ERROR', code: err.code || 'UNKNOWN' }]);
      logBackupDebug(`Không ghi được tệp sao lưu: ${err.code || 'write error'}`);
    } finally {
      if (!pending) mediaSavesInProgress.delete(key);
    }
  }
  return { ...counts, dir: mediaDir };
}

function recallKey(convId, id) {
  return JSON.stringify([String(convId), String(id)]);
}

function findRecallEntryByKeys(entriesObj, id, keys, convId) {
  const key = recallKey(convId, id);
  const direct = entriesObj[key];
  if (direct && String(direct.convId) === String(convId) && String(direct.id) === id) {
    return { entryId: key, entry: direct };
  }
  const keySet = new Set(keys.map(String));
  for (const [eid, entry] of Object.entries(entriesObj)) {
    if (!entry?.convId || String(entry.convId) !== String(convId)) continue;
    if (keySet.has(String(entry.id))) return { entryId: eid, entry };
    if (Array.isArray(entry.keys) && entry.keys.some(k => keySet.has(String(k)))) {
      return { entryId: eid, entry };
    }
  }
  return { entryId: id, entry: null };
}

function saveRecallCache(entries, backupRoot = resolveBackupRoot()) {
  if (!Array.isArray(entries) || entries.length === 0) return { saved: 0 };
  const cache = readRecallCacheFile(backupRoot);
  let saved = 0;
  for (const item of entries) {
    if (!item?.convId || !item.id || isRecalledContent(item.content, item.type)) continue;
    const type = item.type || 'text';
    const cleanContent = sanitizeRecallEntryContent(item.content, type, item.sender);
    const hasMediaData = typeof item.mediaDataUrl === 'string' &&
      item.mediaDataUrl.length <= 250000 &&
      SAFE_DATA_IMAGE_RE.test(item.mediaDataUrl);
    const hasVideoRef = Boolean((typeof item.videoUrl === 'string' && item.videoUrl.trim()) || item.localVideoPath || isVideoRecallType(type));
    if (!cleanContent && !hasMediaData && !hasVideoRef && !item.localMediaPath) continue;
    const finalContent = cleanContent || (hasVideoRef ? '[Video]' : '[Hình ảnh]');
    const id = String(item.id);
    const incomingKeys = Array.from(new Set([
      id,
      item.domId,
      ...(Array.isArray(item.keys) ? item.keys : [])
    ].filter(Boolean).map(String)));
    const { entryId: prevId, entry: prev } = findRecallEntryByKeys(cache.entries, id, incomingKeys, item.convId);
    const storageKey = recallKey(item.convId, id);
    const prevMediaDataUrl = typeof prev?.mediaDataUrl === 'string' && SAFE_DATA_IMAGE_RE.test(prev.mediaDataUrl)
      ? prev.mediaDataUrl
      : '';
    const nextMediaDataUrl = hasMediaData ? item.mediaDataUrl : prevMediaDataUrl;
    const nextVideoUrl = (typeof item.videoUrl === 'string' && item.videoUrl.trim())
      ? item.videoUrl.trim()
      : (prev?.videoUrl || '');
    const nextLocalMediaPath = (typeof item.localMediaPath === 'string' && item.localMediaPath.trim())
      ? item.localMediaPath.trim()
      : (prev?.localMediaPath || '');
    const nextLocalVideoPath = (typeof item.localVideoPath === 'string' && item.localVideoPath.trim())
      ? item.localVideoPath.trim()
      : (prev?.localVideoPath || '');
    const keys = Array.from(new Set([
      ...incomingKeys,
      ...(Array.isArray(prev?.keys) ? prev.keys : [])
    ].filter(Boolean).map(String)));
    if (prev && prevId !== storageKey) {
      delete cache.entries[prevId];
    }
    cache.entries[storageKey] = {
      id,
      keys,
      ...(item.domId || prev?.domId ? { domId: item.domId || prev?.domId } : {}),
      convName: item.convName || prev?.convName || '',
      convId: item.convId || prev?.convId || '',
      sender: item.sender && item.sender !== 'Người gửi' ? item.sender : (prev?.sender || item.sender || ''),
      time: item.time || prev?.time || '',
      timestamp: Number(item.timestamp) || Number(prev?.timestamp) || 0,
      type,
      content: finalContent,
      ...(item.fileName || prev?.fileName ? { fileName: item.fileName || prev?.fileName } : {}),
      ...(item.mediaUrl || prev?.mediaUrl ? { mediaUrl: item.mediaUrl || prev?.mediaUrl } : {}),
      ...(nextVideoUrl ? { videoUrl: nextVideoUrl } : {}),
      ...(nextLocalMediaPath ? { localMediaPath: nextLocalMediaPath } : {}),
      ...(nextLocalVideoPath ? { localVideoPath: nextLocalVideoPath } : {}),
      ...(nextMediaDataUrl ? { mediaDataUrl: nextMediaDataUrl } : {}),
      savedAt: Number(item.savedAt) || Date.now()
    };
    saved++;
  }
  if (saved > 0) {
    cache.entries = trimRecallEntries(cache.entries, MAX_RECALL_ENTRIES);
    writeRecallCacheFile(cache, backupRoot);
  }
  return { saved, total: Object.keys(cache.entries).length };
}

function resolveLocalFilePath(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^file:\/\//i.test(trimmed)) {
    try {
      return fileURLToPath(trimmed);
    } catch (_) {
      return '';
    }
  }
  if (/^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.startsWith('\\\\')) {
    return path.resolve(trimmed);
  }
  return '';
}

function detectMediaExt(buffer, contentType = '', fallbackKind = 'image') {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('text/html')) return null;
  if (!buffer || buffer.length < 4) return null;
  const headText = buffer.slice(0, Math.min(32, buffer.length)).toString('utf8').trimStart().toLowerCase();
  if (headText.startsWith('<!doc') || headText.startsWith('<html') || headText.startsWith('<?xml')) {
    return null;
  }
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return '.jpg';
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47) return '.png';
  if (buffer[0] === 0x47 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x38) return '.gif';
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 && buffer[1] === 0x49 && buffer[2] === 0x46 && buffer[3] === 0x46 &&
    buffer.slice(8, 12).toString('ascii') === 'WEBP'
  ) {
    return '.webp';
  }
  if (buffer[0] === 0xff && buffer[1] === 0x0a) return '.jxl';
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x00 && buffer[1] === 0x00 && buffer[2] === 0x00 && buffer[3] === 0x0c &&
    buffer[4] === 0x4a && buffer[5] === 0x58 && buffer[6] === 0x4c && buffer[7] === 0x20
  ) {
    return '.jxl';
  }
  if (buffer.length >= 8 && buffer.slice(4, 8).toString('ascii') === 'ftyp') return '.mp4';
  if (buffer[0] === 0x1a && buffer[1] === 0x45 && buffer[2] === 0xdf && buffer[3] === 0xa3) return '.webm';
  if (ct.includes('video/mp4')) return '.mp4';
  if (ct.includes('video/webm')) return '.webm';
  if (ct.includes('video/quicktime')) return '.mov';
  if (ct.includes('image/jpeg')) return '.jpg';
  if (ct.includes('image/png')) return '.png';
  if (ct.includes('image/webp')) return '.webp';
  if (ct.includes('image/gif')) return '.gif';
  if (ct.includes('image/jxl')) return '.jxl';
  return fallbackKind === 'video' ? '.mp4' : null;
}

function pruneRecallMediaDir(mediaDir) {
  try {
    if (!fs.existsSync(mediaDir)) return;
    const files = [];
    let totalBytes = 0;
    for (const entry of fs.readdirSync(mediaDir, { withFileTypes: true })) {
      if (!entry.isFile() || entry.name.endsWith('.tmp')) continue;
      const fullPath = path.join(mediaDir, entry.name);
      try {
        const st = fs.statSync(fullPath);
        totalBytes += st.size;
        files.push({ fullPath, size: st.size, mtimeMs: st.mtimeMs });
      } catch (_) {}
    }
    if (files.length <= MAX_RECALL_MEDIA_FILES && totalBytes <= MAX_RECALL_MEDIA_TOTAL_BYTES) return;
    files.sort((a, b) => a.mtimeMs - b.mtimeMs);
    while (files.length > MAX_RECALL_MEDIA_FILES || totalBytes > MAX_RECALL_MEDIA_TOTAL_BYTES) {
      const oldest = files.shift();
      if (!oldest) break;
      try {
        fs.unlinkSync(oldest.fullPath);
        totalBytes -= oldest.size;
      } catch (_) {}
    }
  } catch (_) {}
}

function readHeadBytes(filePath, byteCount = 32) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.alloc(byteCount);
    const bytesRead = fs.readSync(fd, buf, 0, byteCount, 0);
    return buf.slice(0, bytesRead);
  } finally {
    fs.closeSync(fd);
  }
}

function extToImageMime(ext) {
  if (ext === '.png') return 'image/png';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  return 'image/jpeg';
}

async function saveCandidateMediaToRecallDir(candidates, destBase, kind, maxBytes) {
  for (const rawCand of candidates) {
    if (typeof rawCand !== 'string' || !rawCand.trim()) continue;
    const cand = rawCand.trim();
    const localPath = resolveLocalFilePath(cand);
    if (localPath) {
      try {
        if (!fs.existsSync(localPath)) continue;
        const st = fs.statSync(localPath);
        if (!st.isFile() || st.size <= 0 || st.size > maxBytes) continue;
        const headBuf = readHeadBytes(localPath, 32);
        const ext = detectMediaExt(headBuf, '', kind);
        if (!ext) continue;
        const destPath = `${destBase}${ext}`;
        const tmpPath = `${destPath}.tmp`;
        fs.copyFileSync(localPath, tmpPath);
        fs.renameSync(tmpPath, destPath);
        let dataUrl = '';
        if (kind === 'image' && ext !== '.jxl' && st.size <= 180 * 1024) {
          const fullBuf = fs.readFileSync(destPath);
          const candidateDataUrl = `data:${extToImageMime(ext)};base64,${fullBuf.toString('base64')}`;
          if (SAFE_DATA_IMAGE_RE.test(candidateDataUrl)) dataUrl = candidateDataUrl;
        }
        return { savedPath: destPath, ext, size: st.size, dataUrl };
      } catch (_) {
        continue;
      }
    }
    if (/^https?:\/\//i.test(cand)) {
      try {
        const source = await waitForDownloadData(fetchMediaBuffer(cand), 25000);
        if (!source?.buffer?.length || source.buffer.length > maxBytes) continue;
        const ext = detectMediaExt(source.buffer, source.contentType, kind);
        if (!ext) continue;
        const destPath = `${destBase}${ext}`;
        const tmpPath = `${destPath}.tmp`;
        fs.writeFileSync(tmpPath, source.buffer);
        fs.renameSync(tmpPath, destPath);
        let dataUrl = '';
        if (kind === 'image' && ext !== '.jxl' && source.buffer.length <= 180 * 1024) {
          const candidateDataUrl = `data:${extToImageMime(ext)};base64,${source.buffer.toString('base64')}`;
          if (SAFE_DATA_IMAGE_RE.test(candidateDataUrl)) dataUrl = candidateDataUrl;
        }
        return { savedPath: destPath, ext, size: source.buffer.length, dataUrl };
      } catch (_) {
        continue;
      }
    }
  }
  return null;
}

async function cacheRecallMedia({ id, convId, keys, kind = 'image', url = '', fallbackUrls = [], posterUrl = '' } = {}, backupRoot = resolveBackupRoot()) {
  const cleanId = String(id || '').trim();
  const normalizedKind = kind === 'video' ? 'video' : 'image';
  if (!cleanId || !convId) return { saved: false };
  const flightKey = JSON.stringify([backupRoot, convId, cleanId, normalizedKind]);
  if (recallMediaInFlight.has(flightKey)) {
    return recallMediaInFlight.get(flightKey);
  }
  const job = (async () => {
    const mediaDir = path.join(backupRoot, RECALL_MEDIA_DIRNAME);
    fs.mkdirSync(mediaDir, { recursive: true });
    const safeId = require('node:crypto').createHash('sha256').update(recallKey(convId, cleanId)).digest('hex');
    const maxBytes = normalizedKind === 'video' ? MAX_RECALL_VIDEO_BYTES : MAX_RECALL_IMAGE_BYTES;
    const candidates = Array.from(new Set([url, ...(Array.isArray(fallbackUrls) ? fallbackUrls : [])].filter(Boolean)));
    const mainResult = await saveCandidateMediaToRecallDir(
      candidates,
      path.join(mediaDir, `${safeId}_${normalizedKind}`),
      normalizedKind,
      maxBytes
    );

    let posterResult = null;
    if (normalizedKind === 'video' && posterUrl) {
      posterResult = await saveCandidateMediaToRecallDir(
        [posterUrl],
        path.join(mediaDir, `${safeId}_poster`),
        'image',
        MAX_RECALL_IMAGE_BYTES
      );
    }

    if (!mainResult && !posterResult) return { saved: false };

    const patch = {};
    if (normalizedKind === 'video') {
      if (mainResult?.savedPath) patch.localVideoPath = mainResult.savedPath;
      if (posterResult?.savedPath) patch.localMediaPath = posterResult.savedPath;
      if (posterResult?.dataUrl) patch.dataUrl = posterResult.dataUrl;
    } else if (mainResult?.savedPath) {
      patch.localMediaPath = mainResult.savedPath;
      if (mainResult.dataUrl) patch.dataUrl = mainResult.dataUrl;
    }

    try {
      const cache = readRecallCacheFile(backupRoot);
      const searchKeys = Array.from(new Set([cleanId, ...(Array.isArray(keys) ? keys : [])].filter(Boolean).map(String)));
      const { entryId, entry } = findRecallEntryByKeys(cache.entries, cleanId, searchKeys, convId);
      if (entry) {
        if (patch.localMediaPath) entry.localMediaPath = patch.localMediaPath;
        if (patch.localVideoPath) entry.localVideoPath = patch.localVideoPath;
        if (patch.dataUrl && !entry.mediaDataUrl) entry.mediaDataUrl = patch.dataUrl;
        cache.entries[entryId] = entry;
        writeRecallCacheFile(cache, backupRoot);
      }
    } catch (_) {}

    pruneRecallMediaDir(mediaDir);
    return { saved: true, ...patch };
  })().finally(() => {
    recallMediaInFlight.delete(flightKey);
  });
  recallMediaInFlight.set(flightKey, job);
  return job;
}

function openLocalRecallFile(filePath, backupRoot = resolveBackupRoot()) {
  if (typeof filePath !== 'string' || !filePath.trim()) return { opened: false };
  const mediaRoot = path.resolve(backupRoot, RECALL_MEDIA_DIRNAME);
  const resolved = path.resolve(filePath.trim());
  const normRoot = (mediaRoot.endsWith(path.sep) ? mediaRoot : mediaRoot + path.sep).toLowerCase();
  if (!resolved.toLowerCase().startsWith(normRoot)) {
    return { opened: false, error: 'INVALID_PATH' };
  }
  try {
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      return { opened: false, error: 'NOT_FOUND' };
    }
    if (shell && typeof shell.openPath === 'function') {
      shell.openPath(resolved).catch(() => {});
    }
    return { opened: true, path: resolved };
  } catch (_) {
    return { opened: false };
  }
}

function readRecallCache(convName = '', convId = '', backupRoot = resolveBackupRoot()) {
  flushRecallNotifications(backupRoot);
  return readRecallHistory(convName, convId, backupRoot);
}

// The diagnostic must never flush pending user notifications to its test directory.
function checkRecall() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zadark-check-'));
  const file = path.join(root, RECALL_CACHE_FILENAME);
  try {
    const entries = ['A', 'B'].map(convId => ({
      convId, convName: 'Shop', id: '101', keys: ['same'], content: 'Test ' + convId
    }));
    saveRecallCache(entries, root);
    const isolated = entries.every(sample => {
      const rows = readRecallHistory('Shop', sample.convId, root).entries;
      return rows.length === 1 && rows[0].content === sample.content;
    });
    const broken = '{"entries":';
    fs.writeFileSync(file, broken);
    let rejected = false;
    try { saveRecallCache(entries, root); }
    catch (error) { rejected = error instanceof SyntaxError; }
    return { isolated, protectedFile: rejected && fs.readFileSync(file, 'utf8') === broken };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function readRecallHistory(convName, convId, backupRoot) {
  const cache = readRecallCacheFile(backupRoot);
  const resultMap = new Map();
  if (!convId || convId === 'stranger_box') return { entries: [], notifications: [] };
  const allEntries = Object.values(cache.entries);
  for (const entry of allEntries) {
    if (!entry || isRecalledContent(entry.content, entry.type)) continue;
    const cleanContent = sanitizeRecallEntryContent(entry.content, entry.type, entry.sender);
    if (!cleanContent && !entry.mediaDataUrl && !entry.localMediaPath && !entry.localVideoPath) continue;
    const normalizedEntry = cleanContent && cleanContent !== entry.content
      ? { ...entry, content: cleanContent }
      : entry;
    if (String(normalizedEntry.convId || '') === String(convId)) {
      resultMap.set(String(entry.id), normalizedEntry);
    }
  }

  if (convName && convId && convId !== 'stranger_box') {
    const folder = resolveConversationDir(backupRoot, convName, convId);
    const archive = readMessagesArchive(path.join(folder, 'messages'));
    if (archive && String(archive.conversationId) === String(convId)) {
      for (const m of archive.messages) {
        if (!m || !m.id || isRecalledContent(m.content, m.type)) continue;
        const id = String(m.id);
        if (resultMap.has(id)) continue;
        const keys = Array.from(new Set([id, m.domId].filter(Boolean).map(String)));
        resultMap.set(id, {
          id,
          keys,
          ...(m.domId ? { domId: m.domId } : {}),
          convName,
          convId: archive.conversationId || convId || '',
          sender: m.sender || '',
          time: m.time || '',
          timestamp: Number(m.timestamp) || 0,
          type: m.type || 'text',
          content: m.content
        });
      }
    }
  }

  return {
    entries: Array.from(resultMap.values()),
    notifications: cache.notifications.slice(-200)
  };
}

function saveMediaReport(convName, report, backupRoot = resolveBackupRoot(), convId) {
  const msgDir = path.join(resolveConversationDir(backupRoot, convName, convId), 'messages');
  fs.mkdirSync(msgDir, { recursive: true });
  fs.writeFileSync(path.join(msgDir, 'media-report.json'), JSON.stringify({
    conversation: convName,
    completedAt: new Date().toISOString(),
    ...report
  }, null, 2), 'utf8');
  return { saved: true };
}
function openBackupFolder() {
  const root = resolveBackupRoot();
  fs.mkdirSync(root, { recursive: true });
  if (process.platform === 'win32') {
    const child = spawn('explorer.exe', [root], { detached: true, stdio: 'ignore' });
    child.unref();
  } else if (shell && typeof shell.openPath === 'function') {
    shell.openPath(root).catch(() => {});
  }
  return root;
}

async function chooseBackupFolder() {
  const current = resolveBackupRoot();
  try { fs.mkdirSync(current, { recursive: true }); } catch (_) {}
  if (!electron.dialog || typeof electron.dialog.showOpenDialog !== 'function') {
    return { canceled: true, ...getBackupFolderInfo() };
  }
  const options = {
    title: 'Chọn nơi lưu trên máy hoặc thư mục đồng bộ (có thể tải dữ liệu lên đám mây)',
    defaultPath: current,
    properties: ['openDirectory', 'createDirectory']
  };
  const parent = electron.BrowserWindow?.getFocusedWindow?.();
  const selection = parent
    ? await electron.dialog.showOpenDialog(parent, options)
    : await electron.dialog.showOpenDialog(options);
  if (selection.canceled || !Array.isArray(selection.filePaths) || !selection.filePaths[0]) {
    return { canceled: true, ...getBackupFolderInfo() };
  }
  const confirm = {
    type: 'question',
    buttons: ['Lưu tại đây', 'Hủy'],
    cancelId: 1,
    message: 'Xác nhận thư mục sao lưu',
    detail: selection.filePaths[0] + '\nNếu thư mục này được đồng bộ, dữ liệu trò chuyện có thể được tải lên đám mây.'
  };
  const answer = parent ? await electron.dialog.showMessageBox(parent, confirm)
    : await electron.dialog.showMessageBox(confirm);
  if (answer.response !== 0) return { canceled: true, ...getBackupFolderInfo() };
  const saved = setConfiguredBackupRoot(selection.filePaths[0]);
  return { canceled: false, ...saved };
}

function saveNotificationPreference(name, enabled) {
  if (!session) return;
  try {
    const ses = session.fromPartition(PARTITION_NAME);
    ses.cookies
      .set({
        url: 'https://zadark.com',
        name,
        value: enabled ? 'true' : 'false',
        expirationDate: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 365 * 5
      })
      .catch(() => {});
  } catch (_) {}
}

function setHideIncomingState(enabled) {
  const hide = Boolean(enabled);
  if (hide && !hideIncomingEnabled && compactPopup && !compactPopup.isDestroyed()) compactPopup.destroy();
  hideIncomingEnabled = hide;
  saveNotificationPreference(COOKIE_NAME, hide);
}

function setCompactNotificationState(enabled) {
  compactNotificationsEnabled = Boolean(enabled);
  if (!compactNotificationsEnabled && compactPopup && !compactPopup.isDestroyed()) compactPopup.destroy();
  saveNotificationPreference(COMPACT_NOTIFICATION_COOKIE, compactNotificationsEnabled);
}

function previewCompactNotification() {
  const firstSample = Array.from(convMetaByName.values())[0];
  const options = {
    title: firstSample?.name || 'Nhóm Công Việc',
    body: hideIncomingEnabled ? MASKED_BODY : 'Đây là popup CuongTQ gọn.',
    meta: firstSample || {
      name: 'Nhóm Công Việc',
      label: 'Công việc',
      labelColor: '#0e70ff',
      category: 'Nhóm'
    },
    silent: true
  };
  if (compactNotificationsEnabled && electron.Notification) {
    const Notification = createPatchedNotification(electron.Notification);
    return new Notification(options).show();
  }
  return showCompactNotification(options);
}

async function handleBridgeItem(msg, callerUrl) {
  if (!msg?.action) return;
  const payload = msg.payload || {};
  switch (msg.action) {
    case 'open-backup': return openBackupFolder();
    case 'set-hide': return setHideIncomingState(msg.enabled ?? payload.enabled);
    case 'set-compact-notification': return setCompactNotificationState(payload.enabled);
    case 'set-window-theme': setWindowThemeState(payload.theme); return;
    case 'preview-compact-notification': previewCompactNotification(); return;
    case 'read-history': return getHistoryAdditions(payload.convName, payload.convId, payload.messages);
    case 'read-work-conversations':
      requireZaloWorkPage(callerUrl);
      return listWorkConversations();
    case 'save-work-review':
      requireZaloWorkPage(callerUrl);
      return exportWorkReview(payload);
    case 'save-messages': return saveMessagesBackup(payload.convName, payload.messages, undefined, payload.verifiedConvId);
    case 'save-media': return saveMediaBackup(payload.convName, payload.items, undefined, payload.convId);
    case 'save-media-report': return saveMediaReport(payload.convName, payload.report, undefined, payload.convId);
    case 'save-links': return saveLinksBackup(payload.convName, payload.links, undefined, payload.convId);
    case 'save-recall-cache': return saveRecallCache(payload.entries);
    case 'save-recall-media': return cacheRecallMedia(payload);
    case 'open-local-file': return openLocalRecallFile(payload.filePath);
    case 'read-recall-check':
      requireZaloWorkPage(callerUrl);
      return checkRecall();
    case 'read-recall-cache': return readRecallCache(payload.convName, payload.convId);
    case 'save-conv-meta': return saveConvMetaCache(payload.items);
    case 'read-backup-folder': return getBackupFolderInfo();
    case 'save-choose-backup-folder': return chooseBackupFolder();
  }
}

async function replyToBridgeItem(contents, msg) {
  let result = null;
  let error = null;
  try {
    result = await handleBridgeItem(msg, contents.getURL()) ?? null;
  } catch (err) {
    error = err.message;
  }
  if (typeof msg?.id !== 'string' || contents.isDestroyed()) return;
  const args = [msg.id, result, error].map(value => JSON.stringify(value)).join(',');
  await contents.executeJavaScript(`window.__zdcBackupReply?.(${args})`);
}

function handleBridgeMessage(raw, callerUrl) {
  if (typeof raw !== 'string' || !raw.startsWith('__ZDC_BRIDGE__:')) return;
  try {
    handleBridgeItem(JSON.parse(raw.slice('__ZDC_BRIDGE__:'.length)), callerUrl).catch(() => {});
  } catch (_) {}
}

if (app && typeof app.on === 'function') {
  installElectronHook();

  app.on('browser-window-created', (_event, win) => {
    applyWindowThemeToWindow(win);
    try {
      win.once('ready-to-show', () => applyWindowThemeToWindow(win));
      win.on('show', () => applyWindowThemeToWindow(win));
      win.on('restore', () => applyWindowThemeToWindow(win));
    } catch (_) {}
  });

  app.on('web-contents-created', (_event, contents) => {
    contents.on('console-message', (e, _level, message) => {
      const msg =
        typeof message === 'string'
          ? message
          : e && typeof e.message === 'string'
            ? e.message
            : '';
      handleBridgeMessage(msg, contents.getURL());
    });

    if (process.env.ZADARK_CHECK_RECALL === '1') {
      contents.once('did-finish-load', async () => {
        try { requireZaloWorkPage(contents.getURL()); } catch (_) { return; }
        const report = { isolated: false, protectedFile: false, exactTitle: false };
        try {
          const result = await contents.executeJavaScript('window.__zdcCheckRecall()');
          for (const key of Object.keys(report)) report[key] = result?.[key] === true;
        } catch (_) { report.failed = true; }
        try {
          const file = path.join(os.tmpdir(), 'zadark-check-' + process.pid + '.json');
          fs.writeFileSync(file, JSON.stringify(report), { flag: 'wx' });
        } catch (_) {}
      });
    }

    const pollTimer = setInterval(() => {
      if (contents.isDestroyed()) {
        clearInterval(pollTimer);
        return;
      }
      if (compactPopup && compactPopup.webContents === contents) return;
      contents
        .executeJavaScript('window.__zdcDrainQueue && window.__zdcDrainQueue()', true)
        .then((items) => {
          if (Array.isArray(items)) {
            items.forEach(item => replyToBridgeItem(contents, item).catch(() => {}));
          }
        })
        .catch(() => {});
    }, 400);

    contents.once('destroyed', () => clearInterval(pollTimer));
  });

  app.whenReady().then(() => {
    try {
      loadCustomSettings();
      fs.mkdirSync(resolveBackupRoot(), { recursive: true });
      loadConvMetaCache();
    } catch (_) {}

    waitForZaloPartitionReady().then(() => {
      try {
        const ses = session.fromPartition(PARTITION_NAME);
        ses.cookies
          .get({ domain: COOKIE_DOMAIN, name: COOKIE_NAME })
          .then((cookies = []) => {
            if (cookies.length > 0) {
              hideIncomingEnabled = cookies[0].value !== 'false';
            }
          })
          .catch(() => {});
        ses.cookies.get({ domain: COOKIE_DOMAIN, name: COMPACT_NOTIFICATION_COOKIE })
          .then(([cookie]) => { if (cookie) compactNotificationsEnabled = cookie.value !== 'false'; })
          .catch(() => {});
        ses.cookies.get({ domain: COOKIE_DOMAIN, name: '@ZaDark:THEME' })
          .then(([cookie]) => {
            if (!cookie || currentWindowTheme) return;
            const raw = String(cookie.value || '').toLowerCase();
            if (raw === 'dark' || raw === 'light') {
              setWindowThemeState(raw, true);
            } else if (raw === 'auto') {
              const autoTheme = electron.nativeTheme?.shouldUseDarkColors ? 'dark' : 'light';
              setWindowThemeState(autoTheme, false);
            }
          })
          .catch(() => {});
      } catch (_) {}
    }).catch(() => {});

    if (ipcMain && typeof ipcMain.on === 'function') {
      ipcMain.on('@ZaDarkCustom:SET_HIDE_INCOMING', (_event, enabled) => {
        setHideIncomingState(enabled);
      });
      ipcMain.on('@ZaDarkCustom:SET_COMPACT_NOTIFICATION', (_event, enabled) => {
        setCompactNotificationState(enabled);
      });
      ipcMain.on('@ZaDarkCustom:SET_WINDOW_THEME', (_event, theme) => {
        setWindowThemeState(theme);
      });
      ipcMain.on('@ZaDarkCustom:PREVIEW_COMPACT_NOTIFICATION', () => {
        try { previewCompactNotification(); } catch (_) {}
      });
      ipcMain.handle('@ZaDarkCustom:BACKUP_OPEN_FOLDER', async () => openBackupFolder());
      ipcMain.handle('@ZaDarkCustom:BACKUP_READ_HISTORY', async (_e, payload) =>
        getHistoryAdditions(payload.convName, payload.convId, payload.messages)
      );
      ipcMain.handle('@ZaDarkCustom:LIST_WORK_CONVERSATIONS', event => {
        requireZaloWorkPage(event.senderFrame?.url);
        return listWorkConversations();
      });
      ipcMain.handle('@ZaDarkCustom:EXPORT_WORK_REVIEW', (event, payload) => {
        requireZaloWorkPage(event.senderFrame?.url);
        return exportWorkReview(payload);
      });
      ipcMain.handle('@ZaDarkCustom:BACKUP_SAVE_MESSAGES', async (_e, payload) =>
        payload ? saveMessagesBackup(payload.convName, payload.messages, undefined, payload.verifiedConvId) : { count: 0 }
      );
      ipcMain.handle('@ZaDarkCustom:BACKUP_DOWNLOAD_MEDIA', async (_e, payload) =>
        payload ? saveMediaBackup(payload.convName, payload.items, undefined, payload.convId) : { downloaded: 0 }
      );
      ipcMain.handle('@ZaDarkCustom:BACKUP_SAVE_LINKS', async (_e, payload) =>
        payload ? saveLinksBackup(payload.convName, payload.links, undefined, payload.convId) : { count: 0 }
      );
      ipcMain.handle('@ZaDarkCustom:BACKUP_SAVE_MEDIA_REPORT', async (_e, payload) =>
        saveMediaReport(payload.convName, payload.report, undefined, payload.convId)
      );
      ipcMain.handle('@ZaDarkCustom:SAVE_RECALL_CACHE', async (_e, payload) =>
        payload ? saveRecallCache(payload.entries) : { saved: 0 }
      );
      ipcMain.handle('@ZaDarkCustom:CACHE_RECALL_MEDIA', async (_e, payload) =>
        payload ? cacheRecallMedia(payload) : { saved: false }
      );
      ipcMain.handle('@ZaDarkCustom:OPEN_LOCAL_FILE', async (_e, payload) =>
        openLocalRecallFile(payload?.filePath)
      );
      ipcMain.handle('@ZaDarkCustom:CHECK_RECALL', async event => {
        requireZaloWorkPage(event.senderFrame?.url);
        return checkRecall();
      });
      ipcMain.handle('@ZaDarkCustom:READ_RECALL_CACHE', async (_e, payload) =>
        readRecallCache(payload?.convName, payload?.convId)
      );
      ipcMain.handle('@ZaDarkCustom:SAVE_CONV_META', async (_e, payload) =>
        payload ? saveConvMetaCache(payload.items) : { saved: 0 }
      );
      ipcMain.handle('@ZaDarkCustom:GET_BACKUP_FOLDER', async () => getBackupFolderInfo());
      ipcMain.handle('@ZaDarkCustom:CHOOSE_BACKUP_FOLDER', async () => chooseBackupFolder());
    }
  });
}

module.exports = {
  MASKED_BODY,
  PREFERRED_BACKUP_ROOT,
  resolveBackupRoot,
  loadCustomSettings,
  saveMergedCustomSettings,
  setWindowThemeState,
  setConfiguredBackupRoot,
  getBackupFolderInfo,
  resolveConversationDir,
  readMessagesArchive,
  sanitizeName,
  parseContentDispositionFilename,
  inferExtension,
  buildCleanMediaPath,
  getHistoryAdditions,
  saveMessagesBackup,
  saveLinksBackup,
  saveMediaBackup,
  isRecalledContent,
  isPhotoRecallType,
  saveRecallCache,
  readRecallCache,
  checkRecall,
  cacheRecallMedia,
  openLocalRecallFile,
  detectMediaExt,
  recordIncomingNotification,
  saveConvMetaCache,
  loadConvMetaCache,
  parseNotificationTitle,
  resolveNotificationIconDataUrl,
  resolveCompactPopupDisplay,
  createPatchedNotification,
  compactNotificationBounds
};
