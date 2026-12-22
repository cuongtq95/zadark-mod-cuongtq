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
const MAX_RECALL_INLINE_DATA_URLS = 10;
const MAX_RECALL_NOTIFICATIONS = 500;
const MAX_RECALL_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_RECALL_VIDEO_BYTES = 50 * 1024 * 1024;
const MAX_RECALL_MEDIA_FILES = 200;
const MAX_RECALL_MEDIA_TOTAL_BYTES = 400 * 1024 * 1024;
const CONV_META_FILENAME = '_conv-meta-cache.json';
const CONV_AVATARS_FILENAME = '_conv-avatars-cache.json';
const MAX_CONV_META = 1000;
const MAX_AVATAR_CACHE_ENTRIES = 200;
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
let recallCacheState = null;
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
  configuredBackupRoot = resolved;
  saveMergedCustomSettings({ backupRoot: resolved }, settingsPath);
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
  if (!fs.existsSync(filePath)) return { entries: {}, notifications: [] };
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return {
      entries: raw && typeof raw.entries === 'object' && !Array.isArray(raw.entries) ? raw.entries : {},
      notifications: Array.isArray(raw?.notifications) ? raw.notifications : []
    };
  } catch (_) {
    return { entries: {}, notifications: [] };
  }
}

function writeRecallCacheFile(data, backupRoot = resolveBackupRoot()) {
  fs.mkdirSync(backupRoot, { recursive: true });
  const filePath = path.join(backupRoot, RECALL_CACHE_FILENAME);
  const tmpPath = `${filePath}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data), 'utf8');
  fs.renameSync(tmpPath, filePath);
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
  const pending = recallNotifBuffer.splice(0, recallNotifBuffer.length);
  try {
    const normRoot = path.resolve(backupRoot);
    const state = getRecallCacheState(normRoot);
    const seen = new Set(state.notifications.map(n => `${n.title}|${n.body}|${n.timestamp}`));
    let added = 0;
    for (const item of pending) {
      const sig = `${item.title}|${item.body}|${item.timestamp}`;
      if (!seen.has(sig)) {
        seen.add(sig);
        state.notifications.push(item);
        added++;
      }
    }
    if (state.notifications.length > MAX_RECALL_NOTIFICATIONS) {
      state.notifications = state.notifications.slice(-MAX_RECALL_NOTIFICATIONS);
    }
    if (added > 0) {
      state.dirty = true;
      if (normRoot !== path.resolve(resolveBackupRoot())) {
        flushRecallCacheSync(normRoot);
      } else {
        scheduleRecallCacheFlush(state, 8000);
      }
    }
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

function resolveBackupRoot(preferred = PREFERRED_BACKUP_ROOT, fallback = FALLBACK_BACKUP_ROOT) {
  if (configuredBackupRoot) {
    try {
      if (fs.existsSync(configuredBackupRoot) || fs.existsSync(path.dirname(configuredBackupRoot))) {
        return configuredBackupRoot;
      }
    } catch (_) {}
  }
  try {
    if (preferred && fs.existsSync(path.dirname(preferred))) {
      return preferred;
    }
  } catch (_) {}
  return fallback;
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

function resolveConversationDir(backupRoot, convName) {
  const safeConv = sanitizeName(convName, 'zalo-chat');
  const direct = path.join(backupRoot, safeConv);
  if (fs.existsSync(direct)) return direct;

  try {
    if (fs.existsSync(backupRoot)) {
      const targetNorm = normalizeForMatch(safeConv);
      for (const entry of fs.readdirSync(backupRoot, { withFileTypes: true })) {
        if (entry.isDirectory() && normalizeForMatch(entry.name) === targetNorm) {
          return path.join(backupRoot, entry.name);
        }
      }
    }
  } catch (_) {}
  return direct;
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

function setAvatarDataUrlCache(url, dataUrl) {
  if (!url || !dataUrl) return;
  if (avatarDataUrlCache.has(url)) avatarDataUrlCache.delete(url);
  avatarDataUrlCache.set(url, dataUrl);
  while (avatarDataUrlCache.size > MAX_AVATAR_CACHE_ENTRIES) {
    const oldestKey = avatarDataUrlCache.keys().next().value;
    if (oldestKey === undefined) break;
    avatarDataUrlCache.delete(oldestKey);
  }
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
  const incomingLabel = hasLabelProp ? entry.label.trim().slice(0, 80) : '';
  const allowClearLabel = entry.labelCleared === true;
  const label = incomingLabel || (allowClearLabel ? '' : (prev.label || ''));
  const labelColor = incomingLabel
    ? (typeof entry.labelColor === 'string' && SAFE_COLOR_RE.test(entry.labelColor.trim()) ? entry.labelColor.trim() : (prev.labelColor || ''))
    : (allowClearLabel ? '' : (prev.labelColor || ''));
  const incomingCategory = normalizeCategory(entry.category);
  const prevCategory = normalizeCategory(prev.category);
  let category = incomingCategory || prevCategory || (convId.startsWith('g') ? 'Nhóm' : 'Cá nhân');
  if (prevCategory === 'Cộng đồng' && incomingCategory === 'Nhóm') {
    category = 'Cộng đồng';
  } else if (prevCategory === 'Người lạ' && incomingCategory === 'Cá nhân' && entry.explicitCategory !== true) {
    category = 'Người lạ';
  } else if (convId.startsWith('g') && category === 'Cá nhân') {
    category = prevCategory === 'Cộng đồng' ? 'Cộng đồng' : 'Nhóm';
  }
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
    setAvatarDataUrlCache(merged.avatarUrl, merged.avatarDataUrl);
  }
  return merged;
}

const convAvatarsByKey = new Map();
let convAvatarsDirty = false;

function setConvAvatarEntry(convId, avatarUrl, dataUrl) {
  if (!dataUrl || !SAFE_DATA_IMAGE_RE.test(dataUrl)) return;
  const key = convId || avatarUrl;
  if (key && convAvatarsByKey.get(key) !== dataUrl) {
    convAvatarsByKey.set(key, dataUrl);
    convAvatarsDirty = true;
    while (convAvatarsByKey.size > MAX_CONV_META) {
      const oldest = convAvatarsByKey.keys().next().value;
      if (oldest === undefined) break;
      convAvatarsByKey.delete(oldest);
    }
  }
  if (avatarUrl) {
    setAvatarDataUrlCache(avatarUrl, dataUrl);
  }
}

function loadConvMetaCache(backupRoot = resolveBackupRoot()) {
  const avatarPath = path.join(backupRoot, CONV_AVATARS_FILENAME);
  if (fs.existsSync(avatarPath)) {
    try {
      const avatarRaw = JSON.parse(fs.readFileSync(avatarPath, 'utf8'));
      const mapObj = avatarRaw && typeof avatarRaw.avatars === 'object' ? avatarRaw.avatars : avatarRaw;
      if (mapObj && typeof mapObj === 'object') {
        for (const [k, v] of Object.entries(mapObj)) {
          if (typeof v === 'string' && SAFE_DATA_IMAGE_RE.test(v)) {
            convAvatarsByKey.set(k, v);
          }
        }
      }
      convAvatarsDirty = false;
    } catch (_) {}
  }
  const filePath = path.join(backupRoot, CONV_META_FILENAME);
  if (!fs.existsSync(filePath)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const items = Array.isArray(raw?.items) ? raw.items : (Array.isArray(raw) ? raw : []);
    const loaded = [];
    for (const item of items) {
      const normalized = indexConvMetaEntry(item);
      if (normalized) {
        if (normalized.avatarDataUrl) {
          setConvAvatarEntry(normalized.convId, normalized.avatarUrl, normalized.avatarDataUrl);
        }
        loaded.push(normalized);
      }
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
        setAvatarDataUrlCache(url, dataUrl);
      }
    })
    .catch(() => {})
    .finally(() => avatarFetchInFlight.delete(url));
}

let convMetaDirty = false;
let convMetaFlushTimer = null;
let convMetaFlushRoot = '';

function flushConvMetaCacheSync(backupRoot) {
  if (!convMetaDirty) return false;
  const targetRoot = backupRoot || convMetaFlushRoot || resolveBackupRoot();
  if (convMetaFlushTimer) {
    clearTimeout(convMetaFlushTimer);
    convMetaFlushTimer = null;
  }
  const unique = new Map();
  for (const m of convMetaById.values()) unique.set(m.convId || normalizeForMatch(m.name), m);
  for (const m of convMetaByName.values()) unique.set(m.convId || normalizeForMatch(m.name), m);
  let list = Array.from(unique.values());
  if (list.length > MAX_CONV_META) {
    list.sort((a, b) => (Number(a.updatedAt) || 0) - (Number(b.updatedAt) || 0));
    list = list.slice(-MAX_CONV_META);
  }
  try {
    fs.mkdirSync(targetRoot, { recursive: true });
    const lightList = list.map(({ avatarDataUrl, ...rest }) => rest);
    const filePath = path.join(targetRoot, CONV_META_FILENAME);
    const tmpPath = `${filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify({ updatedAt: new Date().toISOString(), items: lightList }), 'utf8');
    fs.renameSync(tmpPath, filePath);
    if (convAvatarsDirty) {
      const avatarPath = path.join(targetRoot, CONV_AVATARS_FILENAME);
      const avatarTmp = `${avatarPath}.tmp`;
      const avatarsObj = {};
      for (const [k, v] of convAvatarsByKey.entries()) avatarsObj[k] = v;
      fs.writeFileSync(avatarTmp, JSON.stringify({ updatedAt: new Date().toISOString(), avatars: avatarsObj }), 'utf8');
      fs.renameSync(avatarTmp, avatarPath);
      convAvatarsDirty = false;
    }
    convMetaDirty = false;
    return true;
  } catch (_) {
    return false;
  }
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
      if (merged.avatarDataUrl) {
        setConvAvatarEntry(merged.convId, merged.avatarUrl, merged.avatarDataUrl);
      }
      if (merged.avatarUrl && !merged.avatarDataUrl && !avatarDataUrlCache.has(merged.avatarUrl)) {
        scheduleAvatarPrefetch(merged.avatarUrl);
      }
    }
  }
  if (saved > 0) {
    const normRoot = path.resolve(backupRoot);
    convMetaDirty = true;
    convMetaFlushRoot = normRoot;
    if (normRoot !== path.resolve(resolveBackupRoot())) {
      flushConvMetaCacheSync(normRoot);
    } else if (!convMetaFlushTimer) {
      convMetaFlushTimer = setTimeout(() => {
        convMetaFlushTimer = null;
        flushConvMetaCacheSync(convMetaFlushRoot);
      }, 10000);
    }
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
  if (meta?.convId) {
    const byId = convAvatarsByKey.get(meta.convId);
    if (byId && SAFE_DATA_IMAGE_RE.test(byId)) return byId;
  }
  if (meta?.avatarUrl) {
    const cached = avatarDataUrlCache.get(meta.avatarUrl) || convAvatarsByKey.get(meta.avatarUrl);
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

function isGroupMetaEntry(entry) {
  if (!entry) return false;
  return entry.category === 'Nhóm' || entry.category === 'Cộng đồng' || String(entry.convId || '').startsWith('g');
}

function lookupConvMetaByTitle(rawTitle, byNameMap = convMetaByName) {
  const title = String(rawTitle || '').replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
  if (!title || !byNameMap || byNameMap.size === 0) return null;
  const { cleanTitle, prefixCategory } = parseNotificationTitle(title);
  for (const candidate of [title, cleanTitle]) {
    if (!candidate) continue;
    const direct = byNameMap.get(normalizeForMatch(candidate));
    if (direct) return direct;

    // Handle patterns like "Sender (Group Name)"
    const paren = candidate.match(/\(([^()]{1,160})\)\s*$/);
    if (paren) {
      const hit = byNameMap.get(normalizeForMatch(paren[1]));
      if (hit && (isGroupMetaEntry(hit) || prefixCategory === 'Nhóm' || prefixCategory === 'Cộng đồng')) {
        return hit;
      }
    }
    // Only split on " - " when the title explicitly indicates a group/community prefix
    if (prefixCategory === 'Nhóm' || prefixCategory === 'Cộng đồng') {
      const dashIdx = candidate.lastIndexOf(' - ');
      if (dashIdx > 0) {
        const hit = byNameMap.get(normalizeForMatch(candidate.slice(dashIdx + 3)));
        if (hit && isGroupMetaEntry(hit)) return hit;
      }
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
  const metaCategory = normalizeCategory(meta?.category);
  let category = '';
  if (prefixCategory === 'Cộng đồng' || prefixCategory === 'Người lạ') {
    category = prefixCategory;
  } else if (prefixCategory === 'Nhóm') {
    category = metaCategory === 'Cộng đồng' ? 'Cộng đồng' : 'Nhóm';
  } else {
    category = metaCategory || fallbackCategory;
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

function findMainZaloWindow() {
  if (!electron.BrowserWindow || typeof electron.BrowserWindow.getAllWindows !== 'function') return null;
  return electron.BrowserWindow.getAllWindows().find(window =>
    !window.isDestroyed() && /^file:\/\/\/.*\/pc-dist\/index\.html(?:[?#]|$)/i.test(window.webContents.getURL())
  ) || null;
}

function restoreZaloWindow() {
  const main = findMainZaloWindow();
  if (!main) return null;
  try {
    applyWindowThemeToWindow(main);
    if (main.isMinimized()) main.restore();
    if (!main.isVisible()) main.show();
    if (typeof main.moveTop === 'function') main.moveTop();
    const wasOnTop = typeof main.isAlwaysOnTop === 'function' ? main.isAlwaysOnTop() : false;
    if (!wasOnTop && typeof main.setAlwaysOnTop === 'function') {
      main.setAlwaysOnTop(true);
      main.focus();
      setTimeout(() => {
        if (!main.isDestroyed() && !wasOnTop) {
          try { main.setAlwaysOnTop(false); } catch (_) {}
        }
      }, 60);
    } else {
      main.focus();
    }
    if (main.webContents && !main.webContents.isDestroyed() && typeof main.webContents.focus === 'function') {
      main.webContents.focus();
    }
  } catch (_) {}
  return main;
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
    clearTimeout(timer);
    if (compactPopup === win) compactPopup = null;
    try {
      if (typeof win.hide === 'function' && !win.isDestroyed()) win.hide();
    } catch (_) {}
    try {
      if (action === 'open') {
        if (callbacks.click) {
          try { callbacks.click(); } catch (_) {}
        }
        restoreZaloWindow();
      }
    } finally {
      setImmediate(() => {
        if (!win.isDestroyed()) win.destroy();
      });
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
    .message{display:flex;align-items:center;gap:10px;min-width:0;flex:1;height:100%;padding:0 0 0 10px;cursor:pointer;transition:background .1s ease}
    .message:hover{background:#1d302b}
    .message:active{background:#233b34}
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

function readMessagesArchive(msgDir) {
  try {
    const archive = JSON.parse(fs.readFileSync(path.join(msgDir, 'messages.json'), 'utf8'));
    if (archive && Array.isArray(archive.messages)) return archive;
  } catch (_) {}
  return null;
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
  const folder = resolveConversationDir(backupRoot, convName);
  const archive = readMessagesArchive(path.join(folder, 'messages'));
  if (!archive || !Array.isArray(current) || normalizeForMatch(archive.conversation) !== normalizeForMatch(convName)) {
    return { additions: [], verified: false };
  }
  if (archive.conversationId && archive.conversationId !== convId) return { additions: [], verified: false };

  const currentIds = new Set(current.map(renderedMessageId).filter(Boolean));
  const archivedById = new Map(archive.messages.flatMap(message => {
    const key = renderedMessageId(message);
    return key && message.time && typeof message.content === 'string' ? [[key, message]] : [];
  }));
  // Archives made before the conversation ID was stored need matching rendered IDs before use.
  if (!archive.conversationId) {
    const overlap = [...currentIds].filter(id => archivedById.has(id)).length;
    if (overlap < 2) return { additions: [], verified: false };
  }
  const additions = [...archivedById].filter(([id]) => !currentIds.has(id)).map(([id, message]) => ({
    ...message, id, domId: undefined
  }));
  return { additions, verified: true };
}

function saveMessagesBackup(convName, incomingMessages, backupRoot = resolveBackupRoot(), verifiedConvId) {
  const convDir = resolveConversationDir(backupRoot, convName);
  const msgDir = path.join(convDir, 'messages');
  fs.mkdirSync(msgDir, { recursive: true });

  const jsonPath = path.join(msgDir, 'messages.json');
  const archive = readMessagesArchive(msgDir);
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

  fs.writeFileSync(
    jsonPath,
    JSON.stringify(
      {
        conversation: convName,
        ...(archive?.conversationId || verifiedConvId ? {
          conversationId: archive?.conversationId || verifiedConvId
        } : {}),
        updatedAt: new Date().toISOString(),
        count: merged.length,
        messages: merged
      },
      null,
      2
    ),
    'utf8'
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

function saveLinksBackup(convName, incomingLinks, backupRoot = resolveBackupRoot()) {
  if (!Array.isArray(incomingLinks) || incomingLinks.length === 0) return { count: 0 };
  const convDir = resolveConversationDir(backupRoot, convName);
  const msgDir = path.join(convDir, 'messages');
  fs.mkdirSync(msgDir, { recursive: true });

  const jsonPath = path.join(msgDir, 'links.json');
  const linkSet = new Set();
  if (fs.existsSync(jsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      if (parsed && Array.isArray(parsed.links)) {
        parsed.links.forEach((l) => linkSet.add(l));
      }
    } catch (_) {}
  }
  incomingLinks.forEach((l) => {
    if (typeof l === 'string' && /^https?:\/\//i.test(l)) linkSet.add(l);
  });

  const links = Array.from(linkSet);
  fs.writeFileSync(
    jsonPath,
    JSON.stringify({ conversation: convName, count: links.length, links }, null, 2),
    'utf8'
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

async function saveMediaBackup(convName, items, backupRoot = resolveBackupRoot()) {
  const counts = { downloaded: 0, existing: 0, failed: 0, savedUrls: [], failures: [] };
  if (!Array.isArray(items) || items.length === 0) return counts;
  const convDir = resolveConversationDir(backupRoot, convName);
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

function indexRecallEntryKeys(state, entryId, entry) {
  if (!state || !entry) return;
  state.keyIndex.set(String(entryId), entryId);
  if (Array.isArray(entry.keys)) {
    for (const k of entry.keys) {
      if (k !== undefined && k !== null && String(k)) {
        state.keyIndex.set(String(k), entryId);
      }
    }
  }
}

function unindexRecallEntryKeys(state, entryId, entry) {
  if (!state) return;
  if (state.keyIndex.get(String(entryId)) === entryId) {
    state.keyIndex.delete(String(entryId));
  }
  if (entry && Array.isArray(entry.keys)) {
    for (const k of entry.keys) {
      if (state.keyIndex.get(String(k)) === entryId) {
        state.keyIndex.delete(String(k));
      }
    }
  }
}

function compactRecallEntries(entriesObj, limit = MAX_RECALL_ENTRIES, maxInlineDataUrls = MAX_RECALL_INLINE_DATA_URLS) {
  const arr = Object.entries(entriesObj || {}).filter(([, e]) => e && typeof e === 'object');
  const origCount = arr.length;
  arr.sort((a, b) => (Number(b[1].savedAt || b[1].timestamp) || 0) - (Number(a[1].savedAt || a[1].timestamp) || 0));
  const kept = arr.slice(0, limit);
  let inlineUsed = 0;
  let changed = kept.length !== origCount;
  const out = {};
  for (const [eid, entry] of kept) {
    if (entry.mediaDataUrl) {
      if (entry.localMediaPath || inlineUsed >= maxInlineDataUrls) {
        const { mediaDataUrl, ...rest } = entry;
        out[eid] = rest;
        changed = true;
        continue;
      }
      inlineUsed++;
    }
    out[eid] = entry;
  }
  return { entries: out, changed };
}

function getRecallCacheState(backupRoot = resolveBackupRoot()) {
  const normRoot = path.resolve(backupRoot);
  if (recallCacheState && recallCacheState.backupRoot === normRoot) {
    return recallCacheState;
  }
  if (recallCacheState && recallCacheState.dirty) {
    flushRecallCacheSync(recallCacheState.backupRoot);
  }
  const raw = readRecallCacheFile(normRoot);
  const { entries, changed } = compactRecallEntries(raw.entries);
  const state = {
    backupRoot: normRoot,
    entries,
    keyIndex: new Map(),
    notifications: Array.isArray(raw.notifications) ? raw.notifications.slice(-MAX_RECALL_NOTIFICATIONS) : [],
    dirty: changed,
    flushTimer: null
  };
  for (const [eid, entry] of Object.entries(entries)) {
    indexRecallEntryKeys(state, eid, entry);
  }
  recallCacheState = state;
  if (changed && normRoot === path.resolve(resolveBackupRoot())) {
    scheduleRecallCacheFlush(state, 500);
  }
  return state;
}

function flushRecallCacheSync(backupRoot) {
  const state = recallCacheState;
  if (!state) return false;
  if (backupRoot && path.resolve(backupRoot) !== state.backupRoot) return false;
  if (state.flushTimer) {
    clearTimeout(state.flushTimer);
    state.flushTimer = null;
  }
  if (!state.dirty) return false;
  try {
    const compacted = compactRecallEntries(state.entries);
    state.entries = compacted.entries;
    writeRecallCacheFile({ entries: state.entries, notifications: state.notifications }, state.backupRoot);
    state.dirty = false;
    return true;
  } catch (_) {
    return false;
  }
}

function scheduleRecallCacheFlush(state, delayMs = 8000) {
  if (!state) return;
  state.dirty = true;
  if (state.flushTimer) return;
  state.flushTimer = setTimeout(() => {
    state.flushTimer = null;
    flushRecallCacheSync(state.backupRoot);
  }, delayMs);
}

function findRecallEntryByKeys(entriesOrState, id, keys) {
  if (entriesOrState && entriesOrState.keyIndex instanceof Map && entriesOrState.entries) {
    if (entriesOrState.entries[id]) return { entryId: id, entry: entriesOrState.entries[id] };
    for (const k of keys) {
      const hitId = entriesOrState.keyIndex.get(String(k));
      if (hitId && entriesOrState.entries[hitId]) {
        return { entryId: hitId, entry: entriesOrState.entries[hitId] };
      }
    }
    return { entryId: id, entry: null };
  }
  if (entriesOrState[id]) return { entryId: id, entry: entriesOrState[id] };
  const keySet = new Set(keys.map(String));
  for (const [eid, entry] of Object.entries(entriesOrState)) {
    if (!entry) continue;
    if (keySet.has(String(eid))) return { entryId: eid, entry };
    if (Array.isArray(entry.keys) && entry.keys.some(k => keySet.has(String(k)))) {
      return { entryId: eid, entry };
    }
  }
  return { entryId: id, entry: null };
}

function saveRecallCache(entries, backupRoot = resolveBackupRoot()) {
  if (!Array.isArray(entries) || entries.length === 0) return { saved: 0 };
  const normRoot = path.resolve(backupRoot);
  const state = getRecallCacheState(normRoot);
  let saved = 0;
  for (const item of entries) {
    if (!item || !item.id || isRecalledContent(item.content, item.type)) continue;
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
    const { entryId: prevId, entry: prev } = findRecallEntryByKeys(state, id, incomingKeys);
    const nextLocalMediaPath = (typeof item.localMediaPath === 'string' && item.localMediaPath.trim())
      ? item.localMediaPath.trim()
      : (prev?.localMediaPath || '');
    const nextLocalVideoPath = (typeof item.localVideoPath === 'string' && item.localVideoPath.trim())
      ? item.localVideoPath.trim()
      : (prev?.localVideoPath || '');
    const prevMediaDataUrl = typeof prev?.mediaDataUrl === 'string' && SAFE_DATA_IMAGE_RE.test(prev.mediaDataUrl)
      ? prev.mediaDataUrl
      : '';
    const nextMediaDataUrl = nextLocalMediaPath
      ? ''
      : (hasMediaData ? item.mediaDataUrl : prevMediaDataUrl);
    const nextVideoUrl = (typeof item.videoUrl === 'string' && item.videoUrl.trim())
      ? item.videoUrl.trim()
      : (prev?.videoUrl || '');
    const keys = Array.from(new Set([
      ...incomingKeys,
      ...(Array.isArray(prev?.keys) ? prev.keys : [])
    ].filter(Boolean).map(String)));
    if (prev && prevId !== id) {
      unindexRecallEntryKeys(state, prevId, prev);
      delete state.entries[prevId];
    }
    const nextEntry = {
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
    state.entries[id] = nextEntry;
    indexRecallEntryKeys(state, id, nextEntry);
    saved++;
  }
  if (saved > 0) {
    state.dirty = true;
    const isCustomTestRoot = normRoot !== path.resolve(resolveBackupRoot());
    if (isCustomTestRoot) {
      flushRecallCacheSync(normRoot);
    } else {
      scheduleRecallCacheFlush(state, 3000);
    }
  }
  return { saved, total: Object.keys(state.entries).length };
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

async function cacheRecallMedia({ id, keys, kind = 'image', url = '', fallbackUrls = [], posterUrl = '' } = {}, backupRoot = resolveBackupRoot()) {
  const cleanId = String(id || '').trim();
  const normalizedKind = kind === 'video' ? 'video' : 'image';
  if (!cleanId) return { saved: false };
  const flightKey = `${cleanId}|${normalizedKind}`;
  if (recallMediaInFlight.has(flightKey)) {
    return recallMediaInFlight.get(flightKey);
  }
  const job = (async () => {
    const mediaDir = path.join(backupRoot, RECALL_MEDIA_DIRNAME);
    fs.mkdirSync(mediaDir, { recursive: true });
    const safeId = sanitizeName(cleanId, 'media').slice(0, 80);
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
      const normRoot = path.resolve(backupRoot);
      const state = getRecallCacheState(normRoot);
      const searchKeys = Array.from(new Set([cleanId, ...(Array.isArray(keys) ? keys : [])].filter(Boolean).map(String)));
      const { entryId, entry } = findRecallEntryByKeys(state, cleanId, searchKeys);
      if (entry) {
        if (patch.localMediaPath) {
          entry.localMediaPath = patch.localMediaPath;
          delete entry.mediaDataUrl;
        }
        if (patch.localVideoPath) entry.localVideoPath = patch.localVideoPath;
        if (patch.dataUrl && !entry.localMediaPath && !entry.mediaDataUrl) entry.mediaDataUrl = patch.dataUrl;
        state.entries[entryId] = entry;
        indexRecallEntryKeys(state, entryId, entry);
        state.dirty = true;
        if (normRoot !== path.resolve(resolveBackupRoot())) {
          flushRecallCacheSync(normRoot);
        } else {
          scheduleRecallCacheFlush(state, 8000);
        }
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
  const normRoot = path.resolve(backupRoot);
  const state = getRecallCacheState(normRoot);
  const resultMap = new Map();
  const normConv = convName ? normalizeForMatch(convName) : '';
  const hasFilter = Boolean(convId || normConv);

  const allEntries = Object.values(state.entries);
  const matched = [];
  const recent = [];
  for (const entry of allEntries) {
    if (!entry || isRecalledContent(entry.content, entry.type)) continue;
    const cleanContent = sanitizeRecallEntryContent(entry.content, entry.type, entry.sender);
    if (!cleanContent && !entry.mediaDataUrl && !entry.localMediaPath && !entry.localVideoPath) continue;
    let normalizedEntry = cleanContent && cleanContent !== entry.content
      ? { ...entry, content: cleanContent }
      : entry;
    if (normalizedEntry.localMediaPath && normalizedEntry.mediaDataUrl) {
      const { mediaDataUrl, ...rest } = normalizedEntry;
      normalizedEntry = rest;
    }
    const sameConv = (convId && normalizedEntry.convId === convId) ||
      (normConv && normalizedEntry.convName && normalizeForMatch(normalizedEntry.convName) === normConv);
    if (sameConv) matched.push(normalizedEntry);
    else recent.push(normalizedEntry);
  }
  if (hasFilter) {
    recent.sort((a, b) => (Number(b.savedAt || b.timestamp) || 0) - (Number(a.savedAt || a.timestamp) || 0));
    const lightweightRecent = recent.slice(0, 50).map((e) => {
      if (e.mediaDataUrl) {
        const { mediaDataUrl, ...rest } = e;
        return rest;
      }
      return e;
    });
    for (const entry of [...matched, ...lightweightRecent]) {
      resultMap.set(String(entry.id), entry);
    }
  } else {
    recent.sort((a, b) => (Number(b.savedAt || b.timestamp) || 0) - (Number(a.savedAt || a.timestamp) || 0));
    for (const entry of recent.slice(0, 100)) {
      if (entry.mediaDataUrl && entry.localMediaPath) {
        const { mediaDataUrl, ...rest } = entry;
        resultMap.set(String(rest.id), rest);
      } else {
        resultMap.set(String(entry.id), entry);
      }
    }
  }

  if (convName) {
    const folder = resolveConversationDir(normRoot, convName);
    const archive = readMessagesArchive(path.join(folder, 'messages'));
    if (archive && Array.isArray(archive.messages) &&
        (!archive.conversation || normalizeForMatch(archive.conversation) === normConv)) {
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
    notifications: state.notifications.slice(-200)
  };
}

function saveMediaReport(convName, report, backupRoot = resolveBackupRoot()) {
  const msgDir = path.join(resolveConversationDir(backupRoot, convName), 'messages');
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
    title: 'Chọn thư mục sao lưu tự động',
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
    case 'save-media': return saveMediaBackup(payload.convName, payload.items);
    case 'save-media-report': return saveMediaReport(payload.convName, payload.report);
    case 'save-links': return saveLinksBackup(payload.convName, payload.links);
    case 'save-recall-cache': return saveRecallCache(payload.entries);
    case 'save-recall-media': return cacheRecallMedia(payload);
    case 'open-local-file': return openLocalRecallFile(payload.filePath);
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

    let pollInFlight = false;
    const pollTimer = setInterval(() => {
      if (contents.isDestroyed()) {
        clearInterval(pollTimer);
        return;
      }
      if (pollInFlight) return;
      if (compactPopup && compactPopup.webContents === contents) return;
      let url = '';
      try { url = contents.getURL() || ''; } catch (_) {}
      if (!url || !url.includes('index.html')) return;
      pollInFlight = true;
      contents
        .executeJavaScript('window.__zdcDrainQueue && window.__zdcDrainQueue()', true)
        .then((items) => {
          if (Array.isArray(items)) {
            items.forEach(item => replyToBridgeItem(contents, item).catch(() => {}));
          }
        })
        .catch(() => {})
        .finally(() => { pollInFlight = false; });
    }, 1500);

    contents.once('destroyed', () => clearInterval(pollTimer));
  });

  app.on('before-quit', () => {
    flushRecallCacheSync();
    flushConvMetaCacheSync();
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
        payload ? saveMediaBackup(payload.convName, payload.items) : { downloaded: 0 }
      );
      ipcMain.handle('@ZaDarkCustom:BACKUP_SAVE_LINKS', async (_e, payload) =>
        payload ? saveLinksBackup(payload.convName, payload.links) : { count: 0 }
      );
      ipcMain.handle('@ZaDarkCustom:BACKUP_SAVE_MEDIA_REPORT', async (_e, payload) =>
        saveMediaReport(payload.convName, payload.report)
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
  compactRecallEntries,
  flushRecallCacheSync,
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
