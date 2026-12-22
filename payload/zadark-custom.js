/**
 * ZaDark Custom Patch - Renderer Script
 * 1. Sidebar menu directly above ZaDark tab (#div_Main_TabZaDark)
 * 2. Hide incoming message content on notification popups (znotification.html & Notification API) using ZaDark dots
 * 3. Export & Auto-Backup messages (with DD/MM/YYYY HH:mm), HD media (.jxl -> .jpg), original-name files & links
 */
(function () {
  const STORAGE_KEY_HIDE = '@ZaDarkCustom:HIDE_INCOMING_CONTENT';
  const STORAGE_KEY_COMPACT = '@ZaDarkCustom:COMPACT_NOTIFICATION';
  const STORAGE_KEY_AUTOBACKUP = '@ZaDarkCustom:AUTO_BACKUP';
  const STORAGE_KEY_RECALL = '@ZaDarkCustom:SHOW_RECALLED';
  const STORAGE_KEY_RECALL_CACHE = '@ZaDarkCustom:RECALL_CACHE_V1';
  const MAX_LOCAL_RECALL_CACHE = 500;
  const MAX_LOCAL_INLINE_DATA_URLS = 20;
  const MAX_MEMORY_RECALL_ENTRIES = 1000;
  const RECALLED_TEXT_RE = /^(Tin nhắn đã được thu hồi|Message recalled|Message has been recalled)$/i;
  const REACTION_BAR_RE = /\/-strong\/-heart(?::>|:o|:-\(\(|:-h|\s|\d{1,2}:\d{2})*/gi;
  const PHOTO_SEL = '.chat-message-picture, .card--picture, .card--photo, .card--image, .photo-message, .image-message, .card--group-photo__row__item__img, [data-z-element-type="image"], .card--sticker';
  const VIDEO_SEL = 'video, .videoContainer, .card--video, .video-message, .videoContainer__video--video-message';
  const BUBBLE_CHROME_SEL = '.zdc-recalled-box, .msg-reaction, .reaction-wrapper, .zadark-reaction, [class*="reaction"], [class*="emoji"], .card-send-time, .card-send-time__sendTime, .msg-time, .message-inner-time__content, .card-sender-name, .message-sender-name, .sender-name, .avatar, .zavatar, [class*="avatar"], .chat-message__actions, [class*="message-action"], [class*="send-status"]';
  const MASKED_BODY = '••••••';
  const CUONGTQ_LOGO = `
    <span class="zdc-brand-icon" aria-hidden="true">
      <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="6 7 114 114" focusable="false">
        <path fill="#F5F4EF" d="M 106 30 C 108 28 101 25 91 23 C 74 18 55 18 42 24 C 24 31 14 45 14 64 C 14 87 31 104 54 107 C 74 110 92 104 106 98 C 110 96 109 94 106 95 C 90 100 76 102 60 99 C 41 97 29 83 29 65 C 29 52 36 40 49 33 C 63 26 81 27 95 31 C 101 33 105 33 106 30 Z"/>
        <path fill="#35C7A0" d="M 41 49 C 50 44 63 42 74 44 C 78 45 78 50 74 51 C 70 52 65 51 62 52 C 60 59 60 70 59 78 C 58 83 53 84 51 79 C 49 74 52 60 54 53 C 50 53 46 55 43 55 C 39 55 38 51 41 49 Z"/>
        <path fill="#35C7A0" d="M 91 43 C 103 42 109 49 109 60 C 109 73 100 83 88 83 C 77 84 70 76 71 65 C 72 53 80 44 91 43 Z M 91 51 C 85 51 80 57 79 65 C 78 72 82 76 88 76 C 95 76 101 69 101 61 C 101 53 97 50 91 51 Z M 86 72 C 88 68 92 69 94 73 C 99 81 102 85 109 83 C 114 81 114 85 111 87 C 103 92 93 88 86 77 C 85 75 85 74 86 72 Z"/>
      </svg>
    </span>`;

  function maskNotificationOptions(options, enabled) {
    if (!enabled || !options || typeof options !== 'object') return options;
    const sanitized = { ...options };
    if (sanitized.body !== undefined) {
      sanitized.body = MASKED_BODY;
    } else {
      sanitized.body = MASKED_BODY;
    }
    if (sanitized.subtitle) {
      sanitized.subtitle = '';
    }
    return sanitized;
  }

  function formatDateVN(d) {
    return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(
      2,
      '0'
    )}/${d.getFullYear()}`;
  }

  function formatDateTimeVN(d) {
    return `${formatDateVN(d)} ${String(d.getHours()).padStart(2, '0')}:${String(
      d.getMinutes()
    ).padStart(2, '0')}`;
  }

  function parseDateDividerText(rawText) {
    if (!rawText) return '';
    const t = rawText.trim();
    if (/^hôm nay$/i.test(t)) return formatDateVN(new Date());
    if (/^hôm qua$/i.test(t)) {
      const d = new Date();
      d.setDate(d.getDate() - 1);
      return formatDateVN(d);
    }
    const m = t.match(/(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/);
    if (m) {
      const yr = m[3].length === 2 ? `20${m[3]}` : m[3];
      return `${m[1].padStart(2, '0')}/${m[2].padStart(2, '0')}/${yr}`;
    }
    return '';
  }

  function parseDisplayedTimestamp(value) {
    const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/.exec(value);
    if (!match) return 0;
    const [, day, month, year, hour = 0, minute = 0] = match;
    return new Date(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute)).getTime();
  }

  function getAttachmentName(element) {
    const fileCard = element.querySelector('.card--file, .file-message');
    if (!fileCard) return '';
    const info = fileCard.querySelector('.file-message__content-info-container') || fileCard;
    const namePattern = /[^\r\n\\/]+\.[a-z0-9]{1,12}$/i;
    return Array.from(info.querySelectorAll('[title]'), node => node.getAttribute('title').trim())
      .concat((info.innerText || info.textContent).split(/\r?\n/).map(text => text.trim()))
      .find(text => namePattern.test(text)) || '';
  }

  function isNoiseText(text) {
    if (!text) return true;
    const t = String(text).replace(/\u00A0/g, ' ').trim();
    if (!t) return true;
    const stripped = t
      .replace(/\/-[a-z]+/gi, '')
      .replace(/(?::>|:\(|:o|:-\(\(|:-h)/gi, '')
      .replace(/\b\d{1,2}:\d{2}\b/g, '')
      .trim();
    if (!stripped) return true;
    if (/^(Đã lưu trên máy|Mở thư mục|Tải xuống|Đã gửi|Đã nhận|Đã xem|\d{1,2}:\d{2})$/i.test(t)) {
      return true;
    }
    return false;
  }

  function isPhotoMsgType(type) {
    const t = String(type || '').toLowerCase();
    return Number(type) === 2 || Number(type) === 11 || Number(type) === 2503 || t === 'image' || t === 'chat.photo' || t === 'photo';
  }

  function isVideoMsgType(type) {
    const t = String(type || '').toLowerCase();
    return Number(type) === 18 || t === 'video' || t === 'chat.video.msg';
  }

  function sanitizeRecallContent(text, type, sender) {
    let cleaned = String(text || '').replace(/\u00A0/g, ' ').trim();
    const idx = cleaned.search(/\/-strong\/-heart/i);
    if (idx !== -1) {
      cleaned = cleaned.slice(0, idx).replace(REACTION_BAR_RE, '').trim();
    }
    if (cleaned && sender) {
      const normClean = cleaned.normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
      const normSender = String(sender).replace(/\u00A0/g, ' ').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase();
      if (normSender && (normClean === normSender || (normClean.length === normSender.length + 1 && normClean.endsWith(normSender)))) {
        cleaned = '';
      }
    }
    if (!cleaned || isNoiseText(cleaned)) {
      if (isPhotoMsgType(type)) return '[Hình ảnh]';
      if (isVideoMsgType(type)) return '[Video]';
      const t = String(type || '').toLowerCase();
      if (t === 'audio' || t === 'chat.voice') return '[Âm thanh]';
      return '';
    }
    return cleaned;
  }

  function extractCleanBubbleText(bubbleNode) {
    if (!bubbleNode) return '';
    const clone = bubbleNode.cloneNode(true);
    clone.querySelectorAll?.(BUBBLE_CHROME_SEL).forEach(n => n.remove());
    return (clone.innerText || clone.textContent || '').replace(/\u00A0/g, ' ').trim();
  }

  function parseParamsSafe(raw) {
    if (!raw) return null;
    if (typeof raw === 'object') return raw;
    try {
      return JSON.parse(raw);
    } catch (_) {
      return null;
    }
  }

  function collectUrlsFromObject(obj, outUrls, depth = 0, parentKey = '') {
    if (!obj || depth > 3) return;
    if (/thumb|mini|preview|avatar|icon|emoji|sticker/i.test(parentKey)) return;
    if (typeof obj === 'string') {
      const s = obj.trim();
      if (/^(https?:\/\/|file:\/\/|zfile:\/\/|[a-zA-Z]:[\\/])/i.test(s)) {
        outUrls.push({ key: parentKey, url: s });
      } else if (s.startsWith('{') && s.endsWith('}')) {
        const parsed = parseParamsSafe(s);
        if (parsed) collectUrlsFromObject(parsed, outUrls, depth + 1, parentKey);
      }
      return;
    }
    if (Array.isArray(obj)) {
      obj.forEach((v) => collectUrlsFromObject(v, outUrls, depth + 1, parentKey));
      return;
    }
    if (typeof obj === 'object') {
      for (const k of Object.keys(obj)) {
        if (k === 'parent' || k === 'return' || k === '_owner' || k === 'stateNode') continue;
        collectUrlsFromObject(obj[k], outUrls, depth + 1, k);
      }
    }
  }

  function rankUrls(urlEntries) {
    if (!urlEntries || urlEntries.length === 0) return [];
    const score = (entry) => {
      let s = 0;
      const k = (entry.key || '').toLowerCase();
      const u = (entry.url || '').toLowerCase();
      if (/^(file:|zfile:|[a-z]:[\\/])/.test(u)) s += 100;
      if (/hd|ori|full|fileurl|href/.test(k)) s += 50;
      if (/normal/.test(k)) s += 20;
      if (/\.jxl(\?|$)/.test(u) || /jxlstatus=/.test(u)) s -= 30;
      if (/\.(pptx?|docx?|xlsx?|pdf|zip|rar|7z|mp4|jpg|jpeg|png)(\?|$)/.test(u)) s += 25;
      return s;
    };
    const seen = new Set();
    const out = [];
    for (const entry of [...urlEntries].sort((a, b) => score(b) - score(a))) {
      if (entry && entry.url && !seen.has(entry.url)) {
        seen.add(entry.url);
        out.push(entry.url);
      }
    }
    return out;
  }

  function pickBestUrl(urlEntries) {
    return rankUrls(urlEntries)[0] || null;
  }

  function resolveSenderName({ reactMsg, fiberSenderName, domSender, isMeDom, convName, isGroup }) {
    if (isMeDom || (reactMsg && String(reactMsg.fromUid) === '0')) return 'Tôi';
    if (fiberSenderName && String(fiberSenderName).trim()) return String(fiberSenderName).trim();
    if (reactMsg && (reactMsg.senderName || reactMsg.dName)) {
      return String(reactMsg.senderName || reactMsg.dName).trim();
    }
    if (domSender && String(domSender).trim()) return String(domSender).trim();
    if (!isGroup && convName && convName !== 'zalo-chat') return convName;
    return 'Người gửi';
  }

  function chunkArray(arr, size = 2) {
    if (!Array.isArray(arr) || arr.length === 0) return [];
    const n = Math.max(1, Number(size) || 1);
    const out = [];
    for (let i = 0; i < arr.length; i += n) {
      out.push(arr.slice(i, i + n));
    }
    return out;
  }

  function isRecalledText(text) {
    if (typeof text !== 'string') return false;
    return RECALLED_TEXT_RE.test(text.trim());
  }

  function isRecalledReactMessage(reactMsg) {
    if (!reactMsg || typeof reactMsg !== 'object') return false;
    const numType = Number(reactMsg.msgType);
    return (
      numType === 20 ||
      numType === 36 ||
      numType === -27 ||
      reactMsg.msgType === 'chat.undo' ||
      reactMsg.originMsgType === 'chat.undo' ||
      reactMsg.msgType === 'chat.delete.everyone'
    );
  }

  function isJxlUrl(url) {
    return /\.jxl(\?|$)|jxlstatus=/i.test(String(url || ''));
  }

  function toLocalFileUrl(raw) {
    if (typeof raw !== 'string') return '';
    const s = raw.trim();
    if (!s) return '';
    if (/^(https?:|data:|blob:|file:|zfile:)/i.test(s)) return s;
    if (/^[a-zA-Z]:[\\/]/.test(s)) {
      const normalized = s.replace(/\\/g, '/');
      const encoded = normalized
        .split('/')
        .map((seg, idx) => (idx === 0 && /^[a-zA-Z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
        .join('/');
      return `file:///${encoded}`;
    }
    return '';
  }

  function isDisplayableImageUrl(url) {
    if (typeof url !== 'string') return false;
    const u = url.trim();
    if (!u || isJxlUrl(u)) return false;
    if (!/^(https?:|data:image\/|file:|zfile:|blob:)/i.test(u)) return false;
    if (/\.(pptx?|docx?|xlsx?|pdf|zip|rar|7z|txt|csv|mp4|mov|webm|mp3|wav|m4a)(\?|$)/i.test(u)) return false;
    return true;
  }

  function extractVideoCandidateUrls(reactMsg, cleanEntries, videoEl) {
    const raw = [];
    if (reactMsg && typeof reactMsg === 'object') {
      const msg = reactMsg.message && typeof reactMsg.message === 'object' ? reactMsg.message : null;
      if (msg) {
        raw.push(msg.oriUrl, msg.normalUrl, msg.hdUrl, msg.href);
      }
      raw.push(reactMsg.oriUrl, reactMsg.normalUrl, reactMsg.hdUrl, reactMsg.href);
    }
    if (Array.isArray(cleanEntries)) {
      for (const e of cleanEntries) {
        if (!e || typeof e.url !== 'string') continue;
        const u = e.url.trim();
        const k = (e.key || '').toLowerCase();
        if (
          /\.(mp4|mov|webm)(\?|$)/i.test(u) ||
          /^(file:|zfile:|[a-zA-Z]:[\\/])/i.test(u) ||
          /dlmd\.me|mdchat\.me|zvc/i.test(u) ||
          /ori|video|href|normal|hd/i.test(k)
        ) {
          raw.push(u);
        }
      }
    }
    if (videoEl) {
      const domVideoSrc = videoEl.currentSrc || videoEl.src || videoEl.querySelector('source[src]')?.src || '';
      if (domVideoSrc) raw.push(domVideoSrc);
    }
    const out = [];
    const seen = new Set();
    for (const item of raw) {
      if (typeof item !== 'string') continue;
      const u = item.trim();
      if (!u || seen.has(u)) continue;
      if (/zalo-avatar|emoji|sticker|zadark-reaction/i.test(u)) continue;
      if (/\.(jpe?g|png|webp|gif|jxl)(\?|$)|jxlstatus=/i.test(u)) continue;
      if (!/^(https?:|file:|zfile:|blob:|[a-zA-Z]:[\\/])/i.test(u)) continue;
      seen.add(u);
      out.push(u);
    }
    return out;
  }

  function collectMessageLookupKeys(reactMsg, domId, fallbackId) {
    const raw = [];
    if (reactMsg && typeof reactMsg === 'object') {
      raw.push(reactMsg.msgId, reactMsg.globalMsgId, reactMsg.cliMsgId);
      if (reactMsg.cliMsgId) raw.push(`bb_msg_id_${reactMsg.cliMsgId}`);
    }
    if (domId) {
      raw.push(domId);
      if (typeof domId === 'string' && domId.startsWith('bb_msg_id_')) {
        raw.push(domId.slice('bb_msg_id_'.length));
      }
    }
    if (fallbackId) raw.push(fallbackId);
    const out = [];
    const seen = new Set();
    for (const val of raw) {
      if (val === undefined || val === null) continue;
      const s = String(val).trim();
      if (!s || seen.has(s)) continue;
      seen.add(s);
      out.push(s);
    }
    return out;
  }

  function normalizeNameForRecall(name) {
    return String(name || '')
      .normalize('NFC')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function findNotificationFallback(notifications, { convName, sender, timestamp } = {}) {
    if (!Array.isArray(notifications) || notifications.length === 0) return null;
    const targetNames = [convName, sender]
      .map(normalizeNameForRecall)
      .filter(n => n && n !== 'zalo-chat' && n !== 'tôi' && n !== 'người gửi');
    if (targetNames.length === 0) return null;
    const ts = Number(timestamp) || 0;
    const maxWindowMs = 90000;
    let best = null;
    let bestDiff = Infinity;
    for (const item of notifications) {
      if (!item || !item.title || !item.body || isRecalledText(item.body)) continue;
      const normTitle = normalizeNameForRecall(item.title);
      const matchedName = targetNames.some(name => normTitle === name || normTitle.includes(name) || name.includes(normTitle));
      if (!matchedName) continue;
      const itemTs = Number(item.timestamp) || 0;
      if (ts > 0 && itemTs > 0) {
        const diff = Math.abs(ts - itemTs);
        if (diff <= maxWindowMs && diff < bestDiff) {
          bestDiff = diff;
          best = item;
        }
      } else if (!best) {
        best = item;
      }
    }
    if (!best) return null;
    return {
      id: `notif_${best.timestamp}_${best.title}`,
      sender: sender || best.title,
      time: best.timestamp ? formatDateTimeVN(new Date(best.timestamp)) : '',
      timestamp: best.timestamp || ts,
      type: 'text',
      content: best.body,
      source: 'notification'
    };
  }

  function pickScrollableElement(candidates) {
    if (!candidates || candidates.length === 0) return null;
    return (
      candidates.find((el) => el && el.scrollHeight > el.clientHeight + 20) ||
      candidates[0] ||
      null
    );
  }

  // Export pure helpers when loaded inside Node.js unit test runner
  if (typeof window === 'undefined') {
    if (typeof module === 'object' && module.exports) {
      module.exports = {
        MASKED_BODY,
        maskNotificationOptions,
        formatDateVN,
        formatDateTimeVN,
        parseDateDividerText,
        isNoiseText,
        collectUrlsFromObject,
        rankUrls,
        pickBestUrl,
        resolveSenderName,
        chunkArray,
        pickScrollableElement,
        isRecalledText,
        isRecalledReactMessage,
        isPhotoMsgType,
        isVideoMsgType,
        isJxlUrl,
        toLocalFileUrl,
        isDisplayableImageUrl,
        extractVideoCandidateUrls,
        sanitizeRecallContent,
        collectMessageLookupKeys,
        findNotificationFallback
      };
    }
    return;
  }

  if (window.__ZADARK_CUSTOM_LOADED__) return;
  window.__ZADARK_CUSTOM_LOADED__ = true;

  let ipcRenderer = null;
  try {
    if (typeof require === 'function') {
      ipcRenderer = require('electron').ipcRenderer;
    }
  } catch (_) {}

  window.__zdcQueue = window.__zdcQueue || [];
  const pendingBackupRequests = new Map();
  const backupRequestPrefix = Date.now().toString(36) + Math.random().toString(36).slice(2);
  let nextBackupRequest = 0;
  window.__zdcDrainQueue = function () {
    if (!window.__zdcQueue || window.__zdcQueue.length === 0) return null;
    return window.__zdcQueue.splice(0, window.__zdcQueue.length);
  };
  window.__zdcBackupReply = function (id, result, error) {
    const pending = pendingBackupRequests.get(id);
    if (!pending) return;
    clearTimeout(pending.timeout);
    pendingBackupRequests.delete(id);
    if (error) pending.reject(new Error(error));
    else pending.resolve(result);
  };

  function sendToMain(action, payload) {
    if (ipcRenderer) {
      try {
        if (action === 'open-backup') return ipcRenderer.invoke('@ZaDarkCustom:BACKUP_OPEN_FOLDER');
        if (action === 'set-hide') return ipcRenderer.send('@ZaDarkCustom:SET_HIDE_INCOMING', payload.enabled);
        if (action === 'set-compact-notification') return ipcRenderer.send('@ZaDarkCustom:SET_COMPACT_NOTIFICATION', payload.enabled);
        if (action === 'set-window-theme') return ipcRenderer.send('@ZaDarkCustom:SET_WINDOW_THEME', payload.theme);
        if (action === 'preview-compact-notification') return ipcRenderer.send('@ZaDarkCustom:PREVIEW_COMPACT_NOTIFICATION');
        if (action === 'read-history') return ipcRenderer.invoke('@ZaDarkCustom:BACKUP_READ_HISTORY', payload);
        if (action === 'read-work-conversations') return ipcRenderer.invoke('@ZaDarkCustom:LIST_WORK_CONVERSATIONS');
        if (action === 'save-work-review') return ipcRenderer.invoke('@ZaDarkCustom:EXPORT_WORK_REVIEW', payload);
        if (action === 'save-messages') return ipcRenderer.invoke('@ZaDarkCustom:BACKUP_SAVE_MESSAGES', payload);
        if (action === 'save-media') return ipcRenderer.invoke('@ZaDarkCustom:BACKUP_DOWNLOAD_MEDIA', payload);
        if (action === 'save-media-report') return ipcRenderer.invoke('@ZaDarkCustom:BACKUP_SAVE_MEDIA_REPORT', payload);
        if (action === 'save-links') return ipcRenderer.invoke('@ZaDarkCustom:BACKUP_SAVE_LINKS', payload);
        if (action === 'save-recall-cache') return ipcRenderer.invoke('@ZaDarkCustom:SAVE_RECALL_CACHE', payload);
        if (action === 'save-recall-media') return ipcRenderer.invoke('@ZaDarkCustom:CACHE_RECALL_MEDIA', payload);
        if (action === 'open-local-file') return ipcRenderer.invoke('@ZaDarkCustom:OPEN_LOCAL_FILE', payload);
        if (action === 'read-recall-cache') return ipcRenderer.invoke('@ZaDarkCustom:READ_RECALL_CACHE', payload);
        if (action === 'save-conv-meta') return ipcRenderer.invoke('@ZaDarkCustom:SAVE_CONV_META', payload);
        if (action === 'read-backup-folder') return ipcRenderer.invoke('@ZaDarkCustom:GET_BACKUP_FOLDER');
        if (action === 'save-choose-backup-folder') return ipcRenderer.invoke('@ZaDarkCustom:CHOOSE_BACKUP_FOLDER');
      } catch (_) {}
    }
    if (!action.startsWith('save-') && !action.startsWith('read-')) {
      window.__zdcQueue.push({ action, payload });
      return Promise.resolve();
    }
    return new Promise((resolve, reject) => {
      const id = `${backupRequestPrefix}-${++nextBackupRequest}`;
      const timeout = setTimeout(() => {
        pendingBackupRequests.delete(id);
        reject(new Error('Quá thời gian chờ lưu dữ liệu.'));
      }, 180000);
      pendingBackupRequests.set(id, { resolve, reject, timeout });
      window.__zdcQueue.push({ id, action, payload });
    });
  }

  let backupFolderConfigured = false;
  let backupFolderChecked = false;
  let backupSetupSuggestedPath = '';

  function isAutoBackupEnabled() {
    return backupFolderConfigured && localStorage.getItem(STORAGE_KEY_AUTOBACKUP) !== 'false';
  }

  function applyAutoBackupState(enabled) {
    const val = enabled ? 'true' : 'false';
    localStorage.setItem(STORAGE_KEY_AUTOBACKUP, val);
    const btn = document.getElementById('zdc-menu-toggle-backup');
    if (btn) btn.setAttribute('aria-checked', val);
    const sw = document.getElementById('zdc-switch-backup');
    if (sw) sw.setAttribute('data-checked', val);
  }

  function isShowRecalledEnabled() {
    return localStorage.getItem(STORAGE_KEY_RECALL) !== 'false';
  }

  function applyShowRecalledState(enabled) {
    const val = enabled ? 'true' : 'false';
    localStorage.setItem(STORAGE_KEY_RECALL, val);
    const btn = document.getElementById('zdc-menu-toggle-recall');
    if (btn) btn.setAttribute('aria-checked', val);
    const sw = document.getElementById('zdc-switch-recall');
    if (sw) sw.setAttribute('data-checked', val);
    scanAndDecorateRecalledMessages();
  }

  function isHideEnabled() {
    return localStorage.getItem(STORAGE_KEY_HIDE) !== 'false';
  }

  function syncHideDomAttr(enabled) {
    const val = enabled ? 'true' : 'false';
    document.documentElement.setAttribute('data-zadark-hide-incoming', val);
    if (document.body) {
      document.body.setAttribute('data-zadark-hide-incoming', val);
    }
    const tab = document.getElementById('div_Main_TabZaDarkCustom');
    if (tab) tab.setAttribute('data-hide-active', val);
    const btn = document.getElementById('zdc-menu-toggle-hide');
    if (btn) btn.setAttribute('aria-checked', val);
    const sw = document.getElementById('zdc-switch-hide');
    if (sw) sw.setAttribute('data-checked', val);
  }

  function applyHideState(enabled) {
    const val = enabled ? 'true' : 'false';
    localStorage.setItem(STORAGE_KEY_HIDE, val);
    syncHideDomAttr(enabled);
    sendToMain('set-hide', { enabled });
  }

  // 1. Proxy window.Notification so toast displays sender name + ZaDark dots
  function installNotificationProxy() {
    if (!window.Notification || window.Notification.__zdcProxied) return;
    const OriginalNotification = window.Notification;
    const ProxiedNotification = new Proxy(OriginalNotification, {
      construct(target, args, newTarget) {
        if (isHideEnabled() && args.length >= 1) {
          const title = args[0];
          const opts = maskNotificationOptions(
            args.length >= 2 && args[1] && typeof args[1] === 'object' ? args[1] : {},
            true
          );
          return Reflect.construct(target, [title, opts], newTarget);
        }
        return Reflect.construct(target, args, newTarget);
      }
    });
    ProxiedNotification.__zdcProxied = true;
    window.Notification = ProxiedNotification;
  }

  // 2. Mask Zalo custom notification popup window (znotification.html)
  function initNotificationWindowObserver() {
    if (!location.pathname.includes('znotification')) return;
    const maskDom = () => {
      const enabled = isHideEnabled();
      syncHideDomAttr(enabled);
      if (!enabled) return;
      const bodyEl = document.getElementById('zbody');
      if (
        bodyEl &&
        !bodyEl.classList.contains('empty') &&
        bodyEl.textContent.trim() !== '' &&
        bodyEl.textContent !== MASKED_BODY
      ) {
        bodyEl.textContent = MASKED_BODY;
      }
    };
    const obs = new MutationObserver(maskDom);
    obs.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    window.addEventListener('storage', (e) => {
      if (e.key === STORAGE_KEY_HIDE) maskDom();
    });
    maskDom();
  }

  // 3. Message, Link & HD Media extraction
  function extractReactContext(el) {
    if (!el) return { reactMsg: null, fiberSenderName: '', isGroup: null };
    const key = Object.keys(el).find(
      (k) => k.startsWith('__reactInternalInstance') || k.startsWith('__reactFiber')
    );
    let node = key ? el[key] : null;
    let reactMsg = null;
    let fiberSenderName = '';
    let isGroup = null;
    for (let i = 0; i < 15 && node; i++) {
      const props = node.memoizedProps || node.pendingProps;
      if (props) {
        if (!fiberSenderName && typeof props.senderName === 'string' && props.senderName.trim()) {
          fiberSenderName = props.senderName.trim();
        }
        if (isGroup === null && props.conversation && props.conversation.userId) {
          isGroup = String(props.conversation.userId).startsWith('g');
        }
        if (!reactMsg) {
          const candidate =
            props.message ||
            props.msg ||
            props.msgItem ||
            props.messageInfo ||
            props.item ||
            props.fileInfo ||
            props.data;
          if (candidate && typeof candidate === 'object') reactMsg = candidate;
        }
      }
      node = node.return;
    }
    return { reactMsg, fiberSenderName, isGroup };
  }

  function extractReactTimestamp(reactMsg) {
    if (!reactMsg) return null;
    const raw =
      reactMsg.ts ||
      reactMsg.sendTime ||
      reactMsg.serverTime ||
      reactMsg.createdTime ||
      reactMsg.cliSentTime ||
      reactMsg.time;
    if (!raw) return null;
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) return null;
    return num < 1e12 ? num * 1000 : num;
  }

  function getConversationName() {
    const headerTitle = document.querySelector(
      '#header .header-title, .header-title .truncate, [data-id="txt_Main_ChatName"]'
    );
    return headerTitle ? headerTitle.textContent.trim() : 'zalo-chat';
  }

  function getScrollContainer() {
    const outer = document.querySelector('#messageViewContainer, .message-view__scroll');
    if (!outer) return null;
    const candidates = [outer];
    for (let element = outer.querySelector('#messageViewScroll'); element && element !== outer; element = element.parentElement) {
      candidates.unshift(element);
    }
    return candidates.find(element => /auto|scroll/.test(getComputedStyle(element).overflowY) &&
      element.scrollHeight > element.clientHeight + 1) ||
      candidates.find(element => element.scrollHeight > element.clientHeight + 1) || outer;
  }

  function collectVisibleMessages(map, mediaMap, linkSet) {
    const container =
      document.getElementById('messageViewScroll') || document.getElementById('messageViewContainer');
    if (!container) return;
    const convName = getConversationName();
    const curConvId = document.body ? document.body.getAttribute('data-current-conv-id') || '' : '';
    const hasDomGroupSenders = Boolean(
      container.querySelector('.card-sender-name, .message-sender-name')
    );
    const dateHeaders = Array.from(
      container.querySelectorAll(
        '.chat-date, [class*="chat-date"], [class*="date-divider"], [data-id*="date"]'
      ), node => ({ node, date: parseDateDividerText(node.textContent) })
    ).filter(header => header.date);
    const messageItems = new Set(
      Array.from(container.querySelectorAll('.chat-item, [id^="bb_msg_id_"]'),
        element => element.closest('.chat-item') || element)
    );

    const findNearestDateAbove = (el) => {
      let low = 0;
      let high = dateHeaders.length;
      while (low < high) {
        const mid = (low + high) >>> 1;
        if (dateHeaders[mid].node.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) low = mid + 1;
        else high = mid;
      }
      return dateHeaders[low - 1]?.date || '';
    };

    const skipMediaSel =
      '.avatar, .zavatar, .emoji, .msg-reaction, .reaction-wrapper, .zadark-reaction, .card--file, [class*="file-"], [class*="avatar"], [class*="reaction"], [class*="emoji"], [class*="sticker"]';

    messageItems.forEach((el) => {
      const bubble = el.matches('[id^="bb_msg_id_"]') ? el : el.querySelector('[id^="bb_msg_id_"]');
      const { reactMsg, fiberSenderName, isGroup } = extractReactContext(bubble || el);
      const domId = bubble?.id || el.id || '';
      const msgId =
        (reactMsg && (reactMsg.msgId || reactMsg.cliMsgId || reactMsg.globalMsgId)) || domId;
      const lookupKeys = collectMessageLookupKeys(reactMsg, domId, msgId);
      const isRecalledNode =
        isRecalledReactMessage(reactMsg) || Boolean(el.querySelector('.card--undo, .undo-message'));

      const senderEl = el.querySelector('.card-sender-name, .message-sender-name, .sender-name');
      const timeEl = el.querySelector('.card-send-time__sendTime, .msg-time, .card-send-time, .message-inner-time__content');
      const textEl = el.querySelector(
        '[data-component="message-text-content"], .card--text .text, .text-message__text'
      );
      const fileName = getAttachmentName(el);
      const picture = el.querySelector(PHOTO_SEL);
      const video = el.querySelector('video, .card--video, .video-message');
      const audio = el.querySelector('audio, .card--voice, .voice-message');
      const linkEl = el.querySelector('.card--link .link-title, .card--link a[href^="http"]');

      const isMeDom = el.classList.contains('me') || Boolean(el.querySelector('.me, .me-v2'));
      const resolvedIsGroup =
        isGroup !== null ? isGroup : curConvId.startsWith('g') || hasDomGroupSenders;
      const sender = resolveSenderName({
        reactMsg,
        fiberSenderName,
        domSender: senderEl ? senderEl.textContent.trim() : '',
        isMeDom,
        convName,
        isGroup: resolvedIsGroup
      });

      const reactTimestamp = extractReactTimestamp(reactMsg);
      const rawDomTime = timeEl ? timeEl.textContent.match(/\b\d{1,2}:\d{2}\b/)?.[0] || '' : '';
      const date = findNearestDateAbove(el);
      let timeText = '';
      if (reactTimestamp) {
        timeText = formatDateTimeVN(new Date(reactTimestamp));
      } else if (rawDomTime) {
        timeText = [date, rawDomTime].filter(Boolean).join(' ');
      } else {
        timeText = date;
      }
      const timestamp = reactTimestamp || parseDisplayedTimestamp(timeText);

      const paramsObj = reactMsg ? parseParamsSafe(reactMsg.params) : null;
      const contentObj = reactMsg ? parseParamsSafe(reactMsg.content) : null;

      let content = '';
      if (reactMsg && typeof reactMsg.content === 'string' && !contentObj) {
        content = reactMsg.content;
      } else if (textEl) {
        content = textEl.innerText.trim();
      } else if (linkEl) {
        content = linkEl.href || linkEl.textContent.trim();
      }

      if (isNoiseText(content)) content = '';
      if (fileName) content = fileName;
      const image = picture || Array.from(el.querySelectorAll('img[src]')).find(img =>
        !img.closest(skipMediaSel) && (img.naturalWidth || img.width) >= 80);
      if (!content) content = video ? '[Video]' : audio ? '[Âm thanh]' : (image || isPhotoMsgType(reactMsg?.msgType)) ? '[Hình ảnh]' : '';
      if (!content) {
        const bubbleNode = el.querySelector('.chat-message, .card, [class*="message-content"]');
        const displayText = extractCleanBubbleText(bubbleNode);
        if (!isNoiseText(displayText)) content = displayText;
      }
      if (!content && msgId) content = '[Tin nhắn không có nội dung văn bản]';

      const recalledEntry = (isRecalledNode || isRecalledText(content)) ? lookupRecallRecord(lookupKeys) : null;
      const finalContent = recalledEntry ? recalledEntry.content : content;
      const isRecalledFinal = Boolean(recalledEntry);
      const type = recalledEntry
        ? (recalledEntry.type || 'text')
        : (fileName ? 'file' : (reactMsg && reactMsg.msgType) || (video ? 'video' : audio ? 'audio' : image ? 'image' : 'text'));
      // A rendered album can expose the same parent React message for several message rows.
      const dedupeKey = String(domId || msgId || `${sender}|${timeText}|${finalContent}`);
      const exportId = String(msgId || dedupeKey);

      if (finalContent && !map.has(dedupeKey)) {
        map.set(dedupeKey, {
          id: exportId,
          ...(domId && domId !== exportId ? { domId } : {}),
          sender,
          time: timeText,
          timestamp,
          type,
          content: finalContent,
          ...(isRecalledFinal ? { recalled: true } : {})
        });
      } else if (finalContent && map.has(dedupeKey)) {
        const cur = map.get(dedupeKey);
        if ((!cur.timestamp || cur.time.length < timeText.length) && timestamp) {
          cur.time = timeText;
          cur.timestamp = timestamp;
        }
        if ((!cur.sender || cur.sender === 'Người gửi') && sender !== 'Người gửi') {
          cur.sender = sender;
        }
      }

      // Collect shared web links
      if (linkSet) {
        const textLinks = content.match(/https?:\/\/[^\s<>"')]+/gi) || [];
        textLinks.forEach((u) => linkSet.add(u));
        el.querySelectorAll('.card--link a[href^="http"], a[href^="http"]').forEach((a) => {
          if (a.href && !/zdn\.vn|zadn\.vn/i.test(a.href)) linkSet.add(a.href);
        });
      }

      if (!mediaMap) return;

      // Locate any rendered large DOM image/video inside this specific message bubble
      let domImgNode = null;
      const domImgs = el.querySelectorAll('img[src]');
      for (const img of domImgs) {
        if (img.closest(skipMediaSel)) continue;
        const rect = img.getBoundingClientRect();
        const w = img.naturalWidth || img.width || rect.width || 0;
        const h = img.naturalHeight || img.height || rect.height || 0;
        const src = img.currentSrc || img.src || '';
        if (w >= 80 && h >= 80 && src && !/zalo-avatar|emoji|sticker|zadark-reaction/i.test(src)) {
          domImgNode = img;
          break;
        }
      }

      // Extract real images & files from React props (with ranked fallbacks & DOM imgEl backup)
      let reactMatched = false;
      if (reactMsg) {
        let fname =
          fileName ||
          (contentObj && contentObj.title) ||
          (paramsObj && (paramsObj.fileName || paramsObj.name)) ||
          reactMsg.title ||
          reactMsg.fileName ||
          '';
        if (!fname) {
          const titleNode = Array.from(el.querySelectorAll('[title]')).find((n) =>
            /\.(pptx?|docx?|xlsx?|pdf|zip|rar|7z|txt|csv|mp4|mp3)$/i.test(
              (n.getAttribute('title') || '').trim()
            )
          );
          if (titleNode) fname = titleNode.getAttribute('title').trim();
        }
        if (!fname) {
          const fileMatch = el.innerText.match(
            /[^\r\n\\/]+\.(pptx?|docx?|xlsx?|pdf|zip|rar|7z|txt|csv|mp4|mp3)/i
          );
          if (fileMatch) fname = fileMatch[0].trim();
        }

        const foundEntries = Array.from(el.querySelectorAll('a[download][href]'), node => ({
          key: 'fileUrl', url: node.href
        }));
        collectUrlsFromObject(reactMsg, foundEntries, 0, '');
        const validEntries = foundEntries.filter((e) => {
          const u = e.url;
          if (/zalo-avatar|emoji|sticker|zadark-reaction|\/-strong|\/-heart/i.test(u)) return false;
          if (!/^(https?:|file:|zfile:|[a-zA-Z]:[\\/])/i.test(u)) return false;
          return (
            /\.(png|jpe?g|gif|webp|mp4|mov|avi|mp3|wav|m4a|pdf|docx?|xlsx?|pptx?|zip|rar|7z|txt|csv)(\?|$)/i.test(
              u
            ) ||
            /zdn\.vn|zadn\.vn|dlfl|f\d+\.zdn|file:|zfile:|^[a-zA-Z]:[\\/]/i.test(u) ||
            Boolean(fname)
          );
        });
        const ranked = rankUrls(validEntries);
        if (ranked.length > 0) {
          reactMatched = true;
          const primaryUrl = ranked[0];
          if (!mediaMap.has(primaryUrl)) {
            mediaMap.set(primaryUrl, {
              id: dedupeKey,
              url: primaryUrl,
              fallbackUrls: ranked.slice(1),
              filename: fname || '',
              kind: fname ? 'file' : 'image',
              timestamp: timestamp || Date.now(),
              imgEl: fname ? null : domImgNode
            });
          }
        }
      }

      // Per-message DOM fallback using real dedupeKey + message timestamp (prevents duplicate img_XX files)
      if (!reactMatched) {
        el.querySelectorAll('img[src], video[src], video source[src], audio[src], audio source[src], a[href][download]').forEach((node, idx) => {
          if (node.closest(skipMediaSel)) return;
          const tag = node.tagName.toLowerCase();
          if (tag === 'img') {
            const rect = node.getBoundingClientRect();
            const w = node.naturalWidth || node.width || rect.width || 0;
            const h = node.naturalHeight || node.height || rect.height || 0;
            if (w < 100 || h < 100) return;
          }
          const url = node.currentSrc || node.src || node.href;
          if (!url || /zalo-avatar|emoji|sticker|zadark-reaction/i.test(url)) return;
          if (!mediaMap.has(url)) {
            mediaMap.set(url, {
              id: idx === 0 ? dedupeKey : `${dedupeKey}_${idx}`,
              url,
              fallbackUrls: [],
              filename: node.getAttribute('download') || '',
              kind: tag === 'img' ? 'image' : 'file',
              timestamp: timestamp || Date.now(),
              imgEl: tag === 'img' ? node : null
            });
          }
        });
      }
    });
  }

  async function readUrlAsDataUrl(url, imgEl) {
    try {
      const res = await fetch(url);
      if (res.ok) {
        const blob = await res.blob();
        if (blob && blob.size > 0) {
          return await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(typeof reader.result === 'string' ? reader.result : null);
            reader.onerror = () => resolve(null);
            reader.readAsDataURL(blob);
          });
        }
      }
    } catch (_) {}

    if (imgEl && imgEl.complete && imgEl.naturalWidth > 0) {
      try {
        const c = document.createElement('canvas');
        c.width = imgEl.naturalWidth;
        c.height = imgEl.naturalHeight;
        c.getContext('2d').drawImage(imgEl, 0, 0);
        return c.toDataURL('image/png');
      } catch (_) {}
    }
    return null;
  }

  async function decodeImageToJpegDataUrl(url) {
    try {
      const res = await fetch(url);
      if (!res.ok) return { dataUrl: null, status: res.status };
      const blob = await res.blob();
      if (!blob || blob.size === 0) return { dataUrl: null, status: 200 };
      if (typeof createImageBitmap === 'function') {
        const bmp = await createImageBitmap(blob);
        const c = document.createElement('canvas');
        c.width = bmp.width;
        c.height = bmp.height;
        c.getContext('2d').drawImage(bmp, 0, 0);
        if (typeof bmp.close === 'function') bmp.close();
        return { dataUrl: c.toDataURL('image/jpeg', 0.95), status: 200 };
      }
    } catch (_) {}
    return { dataUrl: null, status: 0 };
  }

  async function resolveMediaItems(rawItems) {
    const out = [];
    for (const item of rawItems) {
      if (!item || !item.url) continue;
      const entry = {
        id: item.id,
        url: item.url,
        originalUrl: item.url,
        filename: item.filename || '',
        kind: item.kind || 'file',
        timestamp: item.timestamp || Date.now(),
        fallbackUrls: item.fallbackUrls || []
      };

      const candidates = [item.url, ...(item.fallbackUrls || [])];
      let deadRemoteOnly = false;

      for (const candUrl of candidates) {
        if (/\.jxl(\?|$)|jxlstatus=/i.test(candUrl)) {
          const decoded = await decodeImageToJpegDataUrl(candUrl);
          if (decoded.dataUrl) {
            entry.dataUrl = decoded.dataUrl;
            entry.url = candUrl;
            entry.filename = entry.filename ? entry.filename.replace(/\.jxl$/i, '.jpg') : '';
            break;
          }
          if (decoded.status === 404 || decoded.status === 410) {
            deadRemoteOnly = true;
            continue;
          }
          entry.url = candUrl;
          deadRemoteOnly = false;
          break;
        } else if (/^(blob:|zfile:|data:)/i.test(candUrl)) {
          const dataUrl = await readUrlAsDataUrl(candUrl, item.imgEl);
          if (dataUrl) {
            entry.dataUrl = dataUrl;
            entry.url = candUrl;
            break;
          }
        } else {
          entry.url = candUrl;
          deadRemoteOnly = false;
          break;
        }
      }

      if (!entry.dataUrl && item.imgEl && (deadRemoteOnly || item.kind === 'image')) {
        const domDataUrl = await readUrlAsDataUrl(item.imgEl.currentSrc || item.imgEl.src, item.imgEl);
        if (domDataUrl) {
          entry.dataUrl = domDataUrl;
          deadRemoteOnly = false;
        }
      }

      entry.fallbackUrls = [...new Set([item.url, ...candidates].filter(url => url !== entry.url))];
      out.push(entry);
    }
    return out;
  }

  let autoBackupTimer = null;
  let autoBackupRunning = false;
  const backedUpMedia = new Set();
  let lastSavedMsgDigest = '';
  let lastSavedLinkDigest = '';

  const recallEntriesById = new Map();
  const recallCacheByKey = new Map();
  const recallMediaJobs = new Set();
  let recentNotifications = [];
  const loadedRecallConvs = new Set();
  const pendingRecallSave = new Map();
  let recallLocalSaveTimer = null;
  let recallMainSaveTimer = null;
  let recallScanTimer = null;
  let recallThrottleTimer = null;
  let lastRecallScanAt = 0;

  function captureRecallImageThumbnail(imgEl) {
    if (!imgEl || !imgEl.complete || !(imgEl.naturalWidth > 0 && imgEl.naturalHeight > 0)) return '';
    try {
      const renderSize = (maxSide, quality) => {
        const scale = Math.min(1, maxSide / Math.max(imgEl.naturalWidth, imgEl.naturalHeight));
        const w = Math.max(1, Math.round(imgEl.naturalWidth * scale));
        const h = Math.max(1, Math.round(imgEl.naturalHeight * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        canvas.getContext('2d').drawImage(imgEl, 0, 0, w, h);
        return canvas.toDataURL('image/jpeg', quality);
      };
      let dataUrl = renderSize(720, 0.8);
      if (dataUrl.length > 180000) dataUrl = renderSize(480, 0.72);
      if (dataUrl.length > 180000) dataUrl = renderSize(320, 0.6);
      return /^data:image\/jpeg;base64,/i.test(dataUrl) && dataUrl.length <= 240000 ? dataUrl : '';
    } catch (_) {
      return '';
    }
  }

  function captureRecallVideoThumbnail(videoEl, posterUrl, onCaptured) {
    try {
      if (videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        const scale = Math.min(1, 720 / Math.max(videoEl.videoWidth, videoEl.videoHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(videoEl.videoWidth * scale));
        canvas.height = Math.max(1, Math.round(videoEl.videoHeight * scale));
        canvas.getContext('2d').drawImage(videoEl, 0, 0, canvas.width, canvas.height);
        const frameUrl = canvas.toDataURL('image/jpeg', 0.78);
        if (/^data:image\/jpeg;base64,/i.test(frameUrl) && frameUrl.length <= 240000) {
          return frameUrl;
        }
      }
    } catch (_) {}

    if (typeof posterUrl === 'string' && posterUrl) {
      if (/^data:image\/(?:png|jpeg|jpg|gif|webp);base64,/i.test(posterUrl) && posterUrl.length <= 240000) {
        return posterUrl;
      }
      if (/^(https?:|file:|zfile:)/i.test(posterUrl) && typeof onCaptured === 'function') {
        const loadPoster = (withCors) => {
          const probe = new Image();
          if (withCors) probe.crossOrigin = 'anonymous';
          probe.onload = () => {
            const thumb = captureRecallImageThumbnail(probe);
            if (thumb) onCaptured(thumb);
          };
          probe.onerror = () => {
            if (withCors) loadPoster(false);
          };
          probe.src = posterUrl;
        };
        loadPoster(true);
      }
    }
    return '';
  }

  function indexRecallRecord(record) {
    if (!record || isRecalledText(record.content)) return false;
    const type = record.type || 'text';
    const cleanContent = sanitizeRecallContent(record.content, type, record.sender);
    const hasMediaData = typeof record.mediaDataUrl === 'string' && /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,/i.test(record.mediaDataUrl);
    const hasVideo = Boolean(
      (typeof record.videoUrl === 'string' && record.videoUrl.trim()) ||
      (typeof record.localVideoPath === 'string' && record.localVideoPath.trim()) ||
      isVideoMsgType(type)
    );
    const hasLocalImg = typeof record.localMediaPath === 'string' && Boolean(record.localMediaPath.trim());
    if (!cleanContent && !hasMediaData && !hasVideo && !hasLocalImg) return false;
    const finalContent = cleanContent || (hasVideo ? '[Video]' : '[Hình ảnh]');
    const id = String(record.id || record.domId || '');
    if (!id) return false;
    const keys = Array.from(new Set([
      id,
      record.domId,
      ...(Array.isArray(record.keys) ? record.keys : [])
    ].filter(Boolean).map(String)));
    let prev = recallEntriesById.get(id);
    if (!prev) {
      for (const k of keys) {
        const hit = recallCacheByKey.get(k);
        if (hit) {
          prev = hit;
          break;
        }
      }
    }
    const mergedKeys = Array.from(new Set([...(prev?.keys || []), ...keys]));
    const nextLocalMediaPath = hasLocalImg ? record.localMediaPath.trim() : (prev?.localMediaPath || '');
    const nextMediaDataUrl = nextLocalMediaPath
      ? ''
      : (hasMediaData ? record.mediaDataUrl : (prev?.mediaDataUrl || ''));
    const nextVideoUrl = (typeof record.videoUrl === 'string' && record.videoUrl.trim())
      ? record.videoUrl.trim()
      : (prev?.videoUrl || '');
    const nextLocalVideoPath = (typeof record.localVideoPath === 'string' && record.localVideoPath.trim())
      ? record.localVideoPath.trim()
      : (prev?.localVideoPath || '');
    const next = {
      id,
      keys: mergedKeys,
      ...(record.domId || prev?.domId ? { domId: record.domId || prev?.domId } : {}),
      convName: record.convName || prev?.convName || '',
      convId: record.convId || prev?.convId || '',
      sender: record.sender && record.sender !== 'Người gửi' ? record.sender : (prev?.sender || record.sender || ''),
      time: record.time || prev?.time || '',
      timestamp: Number(record.timestamp) || Number(prev?.timestamp) || 0,
      type,
      content: finalContent,
      ...(record.fileName || prev?.fileName ? { fileName: record.fileName || prev?.fileName } : {}),
      ...(record.mediaUrl || prev?.mediaUrl ? { mediaUrl: record.mediaUrl || prev?.mediaUrl } : {}),
      ...(nextVideoUrl ? { videoUrl: nextVideoUrl } : {}),
      ...(nextLocalMediaPath ? { localMediaPath: nextLocalMediaPath } : {}),
      ...(nextLocalVideoPath ? { localVideoPath: nextLocalVideoPath } : {}),
      ...(nextMediaDataUrl ? { mediaDataUrl: nextMediaDataUrl } : {}),
      savedAt: Number(record.savedAt) || Number(prev?.savedAt) || Date.now()
    };
    const changed = !prev ||
      prev.id !== next.id ||
      prev.content !== next.content ||
      prev.mediaUrl !== next.mediaUrl ||
      prev.videoUrl !== next.videoUrl ||
      prev.localMediaPath !== next.localMediaPath ||
      prev.localVideoPath !== next.localVideoPath ||
      prev.mediaDataUrl !== next.mediaDataUrl ||
      prev.fileName !== next.fileName ||
      prev.keys.length !== next.keys.length;
    if (prev && prev.id !== id) {
      recallEntriesById.delete(prev.id);
    } else if (recallEntriesById.has(id)) {
      recallEntriesById.delete(id);
    }
    recallEntriesById.set(id, next);
    for (const k of mergedKeys) recallCacheByKey.set(k, next);
    while (recallEntriesById.size > MAX_MEMORY_RECALL_ENTRIES) {
      const oldest = recallEntriesById.entries().next().value;
      if (!oldest) break;
      const [oldId, oldRec] = oldest;
      recallEntriesById.delete(oldId);
      if (recallCacheByKey.get(oldId) === oldRec) recallCacheByKey.delete(oldId);
      if (oldRec && Array.isArray(oldRec.keys)) {
        for (const ok of oldRec.keys) {
          if (recallCacheByKey.get(ok) === oldRec) recallCacheByKey.delete(ok);
        }
      }
    }
    return changed;
  }

  function lookupRecallRecord(keys) {
    for (const key of keys || []) {
      const hit = recallCacheByKey.get(String(key));
      if (hit && (hit.mediaDataUrl || hit.localMediaPath || hit.localVideoPath || (hit.content && !isRecalledText(hit.content)))) return hit;
    }
    return null;
  }

  function loadLocalRecallCache() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY_RECALL_CACHE) || '[]');
      if (Array.isArray(raw)) {
        for (const item of raw) indexRecallRecord(item);
      }
    } catch (_) {}
  }

  function persistLocalRecallCache() {
    try {
      const all = Array.from(recallEntriesById.values());
      all.sort((a, b) => (Number(a.savedAt || a.timestamp) || 0) - (Number(b.savedAt || b.timestamp) || 0));
      const trimmed = all.slice(-MAX_LOCAL_RECALL_CACHE);
      let inlineKept = 0;
      const compact = [];
      for (let i = trimmed.length - 1; i >= 0; i--) {
        const item = trimmed[i];
        if (item.mediaDataUrl && (item.localMediaPath || inlineKept >= MAX_LOCAL_INLINE_DATA_URLS)) {
          const { mediaDataUrl, ...rest } = item;
          compact.push(rest);
        } else {
          if (item.mediaDataUrl) inlineKept++;
          compact.push(item);
        }
      }
      compact.reverse();
      localStorage.setItem(STORAGE_KEY_RECALL_CACHE, JSON.stringify(compact));
    } catch (_) {}
  }

  function flushMainRecallSave() {
    if (pendingRecallSave.size === 0) return;
    const batch = Array.from(pendingRecallSave.values()).map((item) => {
      if (item && item.localMediaPath && item.mediaDataUrl) {
        const { mediaDataUrl, ...rest } = item;
        return rest;
      }
      return item;
    });
    pendingRecallSave.clear();
    sendToMain('save-recall-cache', { entries: batch }).catch(() => {});
  }

  function scheduleRecallPersist(record) {
    if (!record) return;
    pendingRecallSave.set(record.id, record);
    clearTimeout(recallLocalSaveTimer);
    recallLocalSaveTimer = setTimeout(persistLocalRecallCache, 2000);
    clearTimeout(recallMainSaveTimer);
    recallMainSaveTimer = setTimeout(flushMainRecallSave, 8000);
  }

  function ensureRecallHistoryLoaded(convName, convId) {
    const cleanName = convName && convName !== 'zalo-chat' ? convName : '';
    const sig = `${convId || ''}|${cleanName}`;
    if (!cleanName && !convId) return;
    if (loadedRecallConvs.has(sig)) return;
    loadedRecallConvs.add(sig);
    sendToMain('read-recall-cache', { convName: cleanName, convId: convId || '' })
      .then((res) => {
        if (!res) return;
        let updated = false;
        if (Array.isArray(res.entries)) {
          for (const entry of res.entries) {
            if (indexRecallRecord(entry)) updated = true;
          }
        }
        if (Array.isArray(res.notifications)) {
          recentNotifications = res.notifications;
        }
        if (updated || recentNotifications.length > 0) {
          scanAndDecorateRecalledMessages();
        }
      })
      .catch(() => {
        loadedRecallConvs.delete(sig);
      });
  }

  function openRecalledMediaViewer({ kind = 'image', primarySrc = '', hdSrc = '', videoSrc = '', localMediaPath = '', localVideoPath = '', videoFallbacks = [], sender = '', time = '', fileName = '' } = {}) {
    const isVideo = kind === 'video';
    const localVideoUrl = toLocalFileUrl(localVideoPath);
    const localImgUrl = toLocalFileUrl(localMediaPath);
    const videoCandidates = isVideo
      ? Array.from(new Set([localVideoUrl, toLocalFileUrl(videoSrc), ...(Array.isArray(videoFallbacks) ? videoFallbacks : []).map(toLocalFileUrl)].filter(Boolean)))
      : [];
    const imgCandidates = !isVideo
      ? Array.from(new Set([primarySrc, localImgUrl, (!isJxlUrl(hdSrc) ? toLocalFileUrl(hdSrc) : '')].filter(Boolean)))
      : [];
    if (isVideo && !primarySrc && videoCandidates.length === 0) return;
    if (!isVideo && imgCandidates.length === 0 && !isJxlUrl(hdSrc)) return;
    const prevBackdrop = document.getElementById('zdc-img-viewer-backdrop');
    if (prevBackdrop) prevBackdrop.remove();

    const backdrop = document.createElement('div');
    backdrop.id = 'zdc-img-viewer-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');

    const iconRotateLeft = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>';
    const iconRotateRight = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/></svg>';
    const iconZoomIn = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/><path d="M11 8v6"/><path d="M8 11h6"/></svg>';
    const iconZoomOut = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/><path d="M8 11h6"/></svg>';
    const iconReset = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 9V5h4"/><path d="M20 9V5h-4"/><path d="M4 15v4h4"/><path d="M20 15v4h-4"/></svg>';
    const iconCopy = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
    const iconDownload = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>';
    const iconOpenExternal = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>';
    const openableLocalPath = isVideo ? localVideoPath : localMediaPath;

    backdrop.innerHTML = `
      <div class="zdc-viewer-top">
        <span class="zdc-viewer-title">Zalo · ${isVideo ? 'Video đã thu hồi' : 'Ảnh đã thu hồi'}</span>
        <button type="button" class="zdc-viewer-close" id="zdc-viewer-close" title="Đóng (Esc)">×</button>
      </div>
      <div class="zdc-viewer-stage" id="zdc-viewer-stage">
        ${isVideo ? '<div class="zdc-viewer-video-wrap" id="zdc-viewer-video-wrap"></div>' : '<img class="zdc-viewer-img" id="zdc-viewer-img" alt="Ảnh đã thu hồi" draggable="false" />'}
        <div class="zdc-viewer-zoom-toast" id="zdc-viewer-zoom-toast">100%</div>
      </div>
      <div class="zdc-viewer-bottom">
        <div class="zdc-viewer-sender-box">
          <div class="zdc-viewer-sender" id="zdc-viewer-sender"></div>
          <div class="zdc-viewer-time" id="zdc-viewer-time"></div>
        </div>
        <div class="zdc-viewer-center-tools" id="zdc-viewer-center-tools">
          ${isVideo ? '' : `
            <button type="button" class="zdc-viewer-icon-btn" id="zdc-viewer-rotate-left" title="Xoay trái">${iconRotateLeft}</button>
            <button type="button" class="zdc-viewer-icon-btn" id="zdc-viewer-rotate-right" title="Xoay phải (R)">${iconRotateRight}</button>
            <button type="button" class="zdc-viewer-icon-btn" id="zdc-viewer-zoom-in" title="Phóng to (+)">${iconZoomIn}</button>
            <button type="button" class="zdc-viewer-icon-btn" id="zdc-viewer-zoom-out" title="Thu nhỏ (-)">${iconZoomOut}</button>
            <button type="button" class="zdc-viewer-icon-btn" id="zdc-viewer-reset" title="Vừa khung / 1:1 (0)">${iconReset}</button>
          `}
        </div>
        <div class="zdc-viewer-right-tools">
          ${openableLocalPath ? `<button type="button" class="zdc-viewer-icon-btn" id="zdc-viewer-open-local" title="Mở bằng ứng dụng trên máy">${iconOpenExternal}</button>` : ''}
          ${isVideo ? '' : `<button type="button" class="zdc-viewer-icon-btn" id="zdc-viewer-copy" title="Sao chép ảnh">${iconCopy}</button>`}
          <button type="button" class="zdc-viewer-icon-btn" id="zdc-viewer-download" title="Tải về máy">${iconDownload}</button>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);

    const senderEl = backdrop.querySelector('#zdc-viewer-sender');
    const timeEl = backdrop.querySelector('#zdc-viewer-time');
    if (senderEl) senderEl.textContent = sender || (isVideo ? 'Video đã thu hồi' : 'Ảnh đã thu hồi');
    if (timeEl) timeEl.textContent = time || '';

    const stage = backdrop.querySelector('#zdc-viewer-stage');
    const zoomToast = backdrop.querySelector('#zdc-viewer-zoom-toast');
    let toastTimer = null;
    let img = null;
    let scale = 1;
    let rotateDeg = 0;
    let panX = 0;
    let panY = 0;
    let dragging = false;
    let dragStartX = 0;
    let dragStartY = 0;
    let videoFailed = false;

    const showZoomToast = (label) => {
      if (!zoomToast) return;
      zoomToast.textContent = label;
      zoomToast.classList.add('is-visible');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => zoomToast.classList.remove('is-visible'), 900);
    };

    const closeViewer = () => {
      clearTimeout(toastTimer);
      document.removeEventListener('keydown', onKeyDown);
      backdrop.remove();
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeViewer();
        return;
      }
      if (isVideo || !img) return;
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        setScale(scale + 0.25);
      } else if (e.key === '-') {
        e.preventDefault();
        setScale(scale - 0.25);
      } else if (e.key === '0') {
        e.preventDefault();
        resetTransform();
      } else if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        rotateDeg += 90;
        applyTransform();
      }
    };
    document.addEventListener('keydown', onKeyDown);

    const applyTransform = () => {
      if (!img) return;
      img.style.transform = `translate3d(${panX}px, ${panY}px, 0) scale(${scale}) rotate(${rotateDeg}deg)`;
      img.style.cursor = scale > 1 ? (dragging ? 'grabbing' : 'grab') : 'zoom-in';
    };

    const setScale = (next) => {
      const clamped = Math.max(0.5, Math.min(5, Math.round(next * 100) / 100));
      scale = clamped;
      if (scale <= 1) {
        panX = 0;
        panY = 0;
      }
      applyTransform();
      showZoomToast(`${Math.round(scale * 100)}%`);
    };

    const resetTransform = () => {
      scale = 1;
      rotateDeg = 0;
      panX = 0;
      panY = 0;
      applyTransform();
      showZoomToast('100%');
    };

    if (isVideo) {
      const videoWrap = backdrop.querySelector('#zdc-viewer-video-wrap');
      const renderVideoFallback = () => {
        if (!videoWrap || !backdrop.isConnected) return;
        videoFailed = true;
        videoWrap.innerHTML = '';
        const box = document.createElement('div');
        box.className = 'zdc-viewer-video-fallback';
        if (primarySrc || localImgUrl) {
          const thumb = document.createElement('img');
          thumb.src = primarySrc || localImgUrl;
          thumb.alt = 'Ảnh xem trước video đã thu hồi';
          box.appendChild(thumb);
        }
        const msg = document.createElement('div');
        msg.className = 'zdc-viewer-video-notice';
        msg.textContent = videoCandidates.length > 0
          ? 'Video không phát trực tiếp được trong khung xem — đang hiển thị ảnh xem trước đã lưu.'
          : 'Đang hiển thị ảnh xem trước của video đã thu hồi.';
        box.appendChild(msg);
        videoWrap.appendChild(box);
      };

      if (videoCandidates.length > 0) {
        let candIdx = 0;
        const videoEl = document.createElement('video');
        videoEl.className = 'zdc-viewer-video';
        videoEl.controls = true;
        videoEl.autoplay = true;
        videoEl.playsInline = true;
        if (primarySrc || localImgUrl) videoEl.poster = primarySrc || localImgUrl;
        const tryNextVideo = () => {
          if (!backdrop.isConnected) return;
          if (candIdx >= videoCandidates.length) {
            renderVideoFallback();
            return;
          }
          videoEl.src = videoCandidates[candIdx++];
          try { videoEl.load(); } catch (_) {}
        };
        videoEl.addEventListener('error', tryNextVideo);
        videoWrap.appendChild(videoEl);
        tryNextVideo();
      } else {
        renderVideoFallback();
      }
    } else {
      img = backdrop.querySelector('#zdc-viewer-img');
      let imgIdx = 0;
      const tryNextImage = () => {
        if (!backdrop.isConnected || !img) return;
        if (imgIdx < imgCandidates.length) {
          img.src = imgCandidates[imgIdx++];
        }
      };
      img.addEventListener('error', tryNextImage);
      if (imgCandidates.length > 0) {
        tryNextImage();
      }
      if (hdSrc && isJxlUrl(hdSrc)) {
        decodeImageToJpegDataUrl(hdSrc).then((decoded) => {
          if (!backdrop.isConnected || !decoded?.dataUrl) return;
          img.src = decoded.dataUrl;
        }).catch(() => {});
      } else if (
        hdSrc &&
        hdSrc !== primarySrc &&
        /^(https?:|file:|zfile:)/i.test(hdSrc) &&
        !/\.(pptx?|docx?|xlsx?|pdf|zip|rar|7z|txt|csv|mp4|mp3)(\?|$)/i.test(hdSrc)
      ) {
        const hdLoader = new Image();
        hdLoader.onload = () => {
          if (!backdrop.isConnected) return;
          if (hdLoader.naturalWidth > 0 && (hdLoader.naturalWidth > (img.naturalWidth || 0) || !img.getAttribute('src'))) {
            img.src = hdSrc;
          }
        };
        hdLoader.src = hdSrc;
      }

      backdrop.querySelector('#zdc-viewer-rotate-left').addEventListener('click', () => {
        rotateDeg -= 90;
        applyTransform();
      });
      backdrop.querySelector('#zdc-viewer-rotate-right').addEventListener('click', () => {
        rotateDeg += 90;
        applyTransform();
      });
      backdrop.querySelector('#zdc-viewer-zoom-in').addEventListener('click', () => setScale(scale + 0.25));
      backdrop.querySelector('#zdc-viewer-zoom-out').addEventListener('click', () => setScale(scale - 0.25));
      backdrop.querySelector('#zdc-viewer-reset').addEventListener('click', resetTransform);

      backdrop.querySelector('#zdc-viewer-copy').addEventListener('click', async () => {
        try {
          if (!img.complete || !(img.naturalWidth > 0) || !navigator.clipboard?.write || typeof ClipboardItem === 'undefined') {
            throw new Error('Clipboard unavailable');
          }
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          canvas.getContext('2d').drawImage(img, 0, 0);
          const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
          if (!blob) throw new Error('Blob failed');
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          showZaDarkToast('Đã sao chép ảnh');
        } catch (_) {
          showZaDarkToast('Không sao chép được ảnh');
        }
      });

      stage.addEventListener('wheel', (e) => {
        e.preventDefault();
        setScale(scale + (e.deltaY < 0 ? 0.2 : -0.2));
      }, { passive: false });

      img.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        if (scale > 1.05) {
          resetTransform();
        } else {
          setScale(2);
        }
      });

      img.addEventListener('mousedown', (e) => {
        if (e.button !== 0 || scale <= 1) return;
        dragging = true;
        dragStartX = e.clientX - panX;
        dragStartY = e.clientY - panY;
        img.classList.add('is-dragging');
        applyTransform();
      });

      const onMouseMove = (e) => {
        if (!dragging || !backdrop.isConnected) return;
        panX = e.clientX - dragStartX;
        panY = e.clientY - dragStartY;
        applyTransform();
      };
      const onMouseUp = () => {
        if (!dragging) return;
        dragging = false;
        img.classList.remove('is-dragging');
        applyTransform();
      };
      backdrop.addEventListener('mousemove', onMouseMove);
      backdrop.addEventListener('mouseup', onMouseUp);
      backdrop.addEventListener('mouseleave', onMouseUp);
    }

    const openLocalBtn = backdrop.querySelector('#zdc-viewer-open-local');
    if (openLocalBtn && openableLocalPath) {
      openLocalBtn.addEventListener('click', () => {
        sendToMain('open-local-file', { filePath: openableLocalPath }).catch(() => {});
      });
    }
    backdrop.querySelector('#zdc-viewer-close').addEventListener('click', closeViewer);
    backdrop.querySelector('#zdc-viewer-download').addEventListener('click', () => {
      const triggerDownload = (href, name) => {
        const a = document.createElement('a');
        a.href = href;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
      };
      if (isVideo) {
        const activeVideoHref = videoCandidates[0] || toLocalFileUrl(videoSrc);
        if (activeVideoHref && !videoFailed) {
          const vName = (fileName && /\.(mp4|mov|webm)$/i.test(fileName))
            ? fileName
            : `video-da-thu-hoi-${Date.now()}.mp4`;
          triggerDownload(activeVideoHref, vName);
          return;
        }
        if (primarySrc || localImgUrl) {
          triggerDownload(primarySrc || localImgUrl, `video-xem-truoc-${Date.now()}.jpg`);
        }
        return;
      }
      const safeBase = (fileName && /\.(png|jpe?g|gif|webp)$/i.test(fileName))
        ? fileName
        : `anh-da-thu-hoi-${Date.now()}.jpg`;
      const currentSrc = img?.currentSrc || img?.src || '';
      if (/^data:image\//i.test(currentSrc)) {
        triggerDownload(currentSrc, safeBase);
        return;
      }
      try {
        if (img && img.complete && img.naturalWidth > 0) {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth;
          canvas.height = img.naturalHeight;
          canvas.getContext('2d').drawImage(img, 0, 0);
          triggerDownload(canvas.toDataURL('image/jpeg', 0.92), safeBase);
          return;
        }
      } catch (_) {}
      if (localImgUrl || primarySrc) triggerDownload(localImgUrl || primarySrc, safeBase);
    });

    stage.addEventListener('click', (e) => {
      if (e.target === stage) closeViewer();
    });
  }

  function ensureRecallJxlDecoded(record) {
    if (!record || !record.id || !isJxlUrl(record.mediaUrl) || record.mediaDataUrl) return;
    const jobKey = `jxl|${record.id}`;
    if (recallMediaJobs.has(jobKey)) return;
    recallMediaJobs.add(jobKey);
    decodeImageToJpegDataUrl(record.mediaUrl)
      .then((decoded) => {
        if (!decoded?.dataUrl) return;
        const current = recallEntriesById.get(record.id) || record;
        if (indexRecallRecord({ ...current, mediaDataUrl: decoded.dataUrl })) {
          scheduleRecallPersist(recallEntriesById.get(record.id));
          scanAndDecorateRecalledMessages();
        }
      })
      .catch(() => {})
      .finally(() => recallMediaJobs.delete(jobKey));
  }

  function ensureRecallPhotoCached(primaryId, keys, { mediaUrl = '', fallbackUrls = [] } = {}) {
    if (!primaryId) return;
    const jobKey = `img|${primaryId}`;
    if (recallMediaJobs.has(jobKey)) return;
    recallMediaJobs.add(jobKey);
    const finish = () => recallMediaJobs.delete(jobKey);
    if (isJxlUrl(mediaUrl)) {
      decodeImageToJpegDataUrl(mediaUrl)
        .then((decoded) => {
          if (decoded?.dataUrl) {
            const cur = recallEntriesById.get(primaryId);
            if (cur && indexRecallRecord({ ...cur, mediaDataUrl: decoded.dataUrl })) {
              scheduleRecallPersist(recallEntriesById.get(primaryId));
            }
            return;
          }
          return sendToMain('save-recall-media', {
            id: primaryId, keys, kind: 'image', url: mediaUrl, fallbackUrls
          }).then((res) => {
            if (!res?.saved) return;
            const cur = recallEntriesById.get(primaryId);
            if (cur && indexRecallRecord({
              ...cur,
              ...(res.localMediaPath ? { localMediaPath: res.localMediaPath } : {}),
              ...(res.dataUrl && !cur.mediaDataUrl ? { mediaDataUrl: res.dataUrl } : {})
            })) {
              scheduleRecallPersist(recallEntriesById.get(primaryId));
            }
          });
        })
        .catch(() => {})
        .finally(finish);
      return;
    }
    if (!mediaUrl && (!fallbackUrls || fallbackUrls.length === 0)) {
      finish();
      return;
    }
    sendToMain('save-recall-media', {
      id: primaryId, keys, kind: 'image', url: mediaUrl, fallbackUrls
    })
      .then((res) => {
        if (!res?.saved) return;
        const cur = recallEntriesById.get(primaryId);
        if (cur && indexRecallRecord({
          ...cur,
          ...(res.localMediaPath ? { localMediaPath: res.localMediaPath } : {}),
          ...(res.dataUrl && !cur.mediaDataUrl ? { mediaDataUrl: res.dataUrl } : {})
        })) {
          scheduleRecallPersist(recallEntriesById.get(primaryId));
        }
      })
      .catch(() => {})
      .finally(finish);
  }

  function ensureRecallVideoCached(primaryId, keys, { videoUrl = '', fallbackUrls = [], posterUrl = '' } = {}) {
    if (!primaryId || (!videoUrl && (!fallbackUrls || fallbackUrls.length === 0))) return;
    const jobKey = `vid|${primaryId}`;
    if (recallMediaJobs.has(jobKey)) return;
    recallMediaJobs.add(jobKey);
    sendToMain('save-recall-media', {
      id: primaryId, keys, kind: 'video', url: videoUrl, fallbackUrls, posterUrl
    })
      .then((res) => {
        if (!res?.saved) return;
        const cur = recallEntriesById.get(primaryId);
        if (cur && indexRecallRecord({
          ...cur,
          ...(res.localVideoPath ? { localVideoPath: res.localVideoPath } : {}),
          ...(res.localMediaPath ? { localMediaPath: res.localMediaPath } : {}),
          ...(res.dataUrl && !cur.mediaDataUrl ? { mediaDataUrl: res.dataUrl } : {})
        })) {
          scheduleRecallPersist(recallEntriesById.get(primaryId));
        }
      })
      .catch(() => {})
      .finally(() => recallMediaJobs.delete(jobKey));
  }

  function renderRecalledBox(hostEl, record) {
    const cleanText = sanitizeRecallContent(record.content, record.type, record.sender);
    const localImgUrl = toLocalFileUrl(record.localMediaPath || '');
    const remoteImgUrl = !isVideoMsgType(record.type) && isDisplayableImageUrl(record.mediaUrl)
      ? toLocalFileUrl(record.mediaUrl)
      : '';
    const displayImgSrc = record.mediaDataUrl || localImgUrl || remoteImgUrl || '';
    const hasImg = Boolean(displayImgSrc && isDisplayableImageUrl(displayImgSrc));
    const localVideoUrl = toLocalFileUrl(record.localVideoPath || '');
    const remoteVideoUrl = toLocalFileUrl(record.videoUrl || '') ||
      (isVideoMsgType(record.type) && record.mediaUrl && !isDisplayableImageUrl(record.mediaUrl) && !isJxlUrl(record.mediaUrl)
        ? toLocalFileUrl(record.mediaUrl)
        : '');
    const resolvedVideoSrc = localVideoUrl || remoteVideoUrl;
    const isVideo = isVideoMsgType(record.type) || Boolean(resolvedVideoSrc);
    const isPhoto = isPhotoMsgType(record.type) || hasImg;
    if (!hasImg && isPhotoMsgType(record.type) && isJxlUrl(record.mediaUrl)) {
      ensureRecallJxlDecoded(record);
    }
    if (!cleanText && !hasImg && !isVideo && !isPhoto) return;

    const signature = `${record.id}|${cleanText}|${displayImgSrc.slice(0, 64)}|${displayImgSrc.length}|${resolvedVideoSrc.slice(0, 64)}|${isVideo ? 1 : 0}|${record.source || ''}`;
    const existing = hostEl.querySelector(':scope > .zdc-recalled-box');
    if (existing && existing.getAttribute('data-zdc-recall-sig') === signature) return;
    if (existing) existing.remove();

    const box = document.createElement('div');
    box.className = 'zdc-recalled-box';
    box.setAttribute('data-zdc-recall-sig', signature);

    const head = document.createElement('div');
    head.className = 'zdc-recalled-head';
    const badge = document.createElement('span');
    badge.className = 'zdc-recalled-badge';
    badge.textContent = record.source === 'notification'
      ? 'Đã thu hồi · Từ thông báo'
      : 'Đã thu hồi · Nội dung gốc';
    head.appendChild(badge);
    if (record.time) {
      const timeSpan = document.createElement('span');
      timeSpan.className = 'zdc-recalled-time';
      timeSpan.textContent = record.time;
      head.appendChild(timeSpan);
    }
    box.appendChild(head);

    if (cleanText || record.fileName) {
      const body = document.createElement('div');
      body.className = 'zdc-recalled-body';
      body.textContent = record.fileName && cleanText !== record.fileName
        ? `${record.fileName}${cleanText ? ' — ' + cleanText : ''}`
        : cleanText;
      box.appendChild(body);
    }

    if (isVideo) {
      const mediaWrap = document.createElement('div');
      mediaWrap.className = 'zdc-recalled-media zdc-recalled-media--video';
      mediaWrap.title = 'Nhấn để phát / xem video đã thu hồi';
      if (hasImg) {
        const img = document.createElement('img');
        img.src = displayImgSrc;
        img.alt = 'Video đã thu hồi';
        img.loading = 'lazy';
        img.addEventListener('error', () => {
          if (record.mediaDataUrl && img.src !== record.mediaDataUrl) {
            img.src = record.mediaDataUrl;
          } else if (localImgUrl && img.src !== localImgUrl) {
            img.src = localImgUrl;
          } else {
            img.remove();
            const fallback = document.createElement('div');
            fallback.className = 'zdc-recalled-video-fallback';
            mediaWrap.insertBefore(fallback, mediaWrap.firstChild);
          }
        });
        mediaWrap.appendChild(img);
      } else {
        const fallback = document.createElement('div');
        fallback.className = 'zdc-recalled-video-fallback';
        mediaWrap.appendChild(fallback);
      }
      const playBtn = document.createElement('span');
      playBtn.className = 'zdc-recalled-play-btn';
      playBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>';
      const tag = document.createElement('span');
      tag.className = 'zdc-recalled-video-tag';
      tag.textContent = 'Video';
      mediaWrap.appendChild(playBtn);
      mediaWrap.appendChild(tag);
      mediaWrap.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        openRecalledMediaViewer({
          kind: 'video',
          primarySrc: displayImgSrc,
          videoSrc: resolvedVideoSrc,
          localMediaPath: record.localMediaPath || '',
          localVideoPath: record.localVideoPath || '',
          videoFallbacks: [record.videoUrl, record.mediaUrl].filter(Boolean),
          sender: record.sender || '',
          time: record.time || '',
          fileName: record.fileName || ''
        });
      });
      box.appendChild(mediaWrap);
    } else if (hasImg || (isPhoto && (record.localMediaPath || record.mediaUrl))) {
      const mediaWrap = document.createElement('div');
      mediaWrap.className = 'zdc-recalled-media';
      let currentImgSrc = displayImgSrc;
      if (hasImg) {
        const img = document.createElement('img');
        img.src = displayImgSrc;
        img.alt = 'Ảnh đã thu hồi';
        img.title = 'Nhấn để xem ảnh';
        img.loading = 'lazy';
        img.addEventListener('error', () => {
          if (record.mediaDataUrl && img.src !== record.mediaDataUrl) {
            img.src = record.mediaDataUrl;
          } else if (localImgUrl && img.src !== localImgUrl) {
            img.src = localImgUrl;
          } else if (isJxlUrl(record.mediaUrl)) {
            ensureRecallJxlDecoded(record);
          } else {
            img.remove();
          }
        });
        currentImgSrc = img.currentSrc || displayImgSrc;
        mediaWrap.appendChild(img);
      } else {
        const fallback = document.createElement('div');
        fallback.className = 'zdc-recalled-video-fallback';
        mediaWrap.appendChild(fallback);
      }
      mediaWrap.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const renderedImg = mediaWrap.querySelector('img');
        openRecalledMediaViewer({
          kind: 'image',
          primarySrc: renderedImg?.currentSrc || currentImgSrc,
          hdSrc: record.mediaUrl || '',
          localMediaPath: record.localMediaPath || '',
          sender: record.sender || '',
          time: record.time || '',
          fileName: record.fileName || ''
        });
      });
      const hint = document.createElement('span');
      hint.className = 'zdc-recalled-media-hint';
      hint.textContent = 'Xem ảnh';
      mediaWrap.appendChild(hint);
      box.appendChild(mediaWrap);
    }

    hostEl.appendChild(box);
  }

  function scanAndDecorateRecalledMessages() {
    const container =
      document.getElementById('messageViewScroll') || document.getElementById('messageViewContainer');
    if (!container) return;

    const convName = getConversationName();
    const curConvId = document.body ? document.body.getAttribute('data-current-conv-id') || '' : '';
    if (convName && convName !== 'zalo-chat') {
      ensureRecallHistoryLoaded(convName, curConvId);
    }

    const showEnabled = isShowRecalledEnabled();
    if (!showEnabled) {
      container.querySelectorAll('.zdc-recalled-box').forEach(node => node.remove());
    }

    const messageItems = new Set(
      Array.from(container.querySelectorAll('.chat-item, [id^="bb_msg_id_"]'),
        element => element.closest('.chat-item') || element)
    );
    const skipMediaSel =
      '.avatar, .zavatar, .emoji, .msg-reaction, .reaction-wrapper, .zadark-reaction, .card--file, [class*="file-"], [class*="avatar"], [class*="reaction"], [class*="emoji"], [class*="sticker"]';

    messageItems.forEach((el) => {
      const bubble = el.matches('[id^="bb_msg_id_"]') ? el : el.querySelector('[id^="bb_msg_id_"]');
      const { reactMsg, fiberSenderName, isGroup } = extractReactContext(bubble || el);
      const domId = bubble?.id || el.id || '';
      const msgId = (reactMsg && (reactMsg.msgId || reactMsg.cliMsgId || reactMsg.globalMsgId)) || domId;
      const lookupKeys = collectMessageLookupKeys(reactMsg, domId, msgId);
      if (lookupKeys.length === 0) return;

      const undoCard = el.querySelector('.card--undo, .chat-message-picture__photooverlay.undo') ||
        el.querySelector('.undo-message')?.closest('.card, .chat-message');
      const rawBubbleText = (() => {
        const b = el.querySelector('.card--undo, .undo-message');
        if (!b) return '';
        return extractCleanBubbleText(b);
      })();
      const isRecalled = isRecalledReactMessage(reactMsg) || Boolean(undoCard) || isRecalledText(rawBubbleText);

      const senderEl = el.querySelector('.card-sender-name, .message-sender-name, .sender-name');
      const timeEl = el.querySelector('.card-send-time__sendTime, .msg-time, .card-send-time, .message-inner-time__content');
      const isMeDom = el.classList.contains('me') || Boolean(el.querySelector('.me, .me-v2'));
      const resolvedIsGroup = isGroup !== null ? isGroup : curConvId.startsWith('g');
      const sender = resolveSenderName({
        reactMsg,
        fiberSenderName,
        domSender: senderEl ? senderEl.textContent.trim() : '',
        isMeDom,
        convName,
        isGroup: resolvedIsGroup
      });
      const reactTimestamp = extractReactTimestamp(reactMsg);
      const rawDomTime = timeEl ? timeEl.textContent.match(/\b\d{1,2}:\d{2}\b/)?.[0] || '' : '';
      const timeText = reactTimestamp
        ? formatDateTimeVN(new Date(reactTimestamp))
        : (rawDomTime || formatDateVN(new Date()));
      const timestamp = reactTimestamp || parseDisplayedTimestamp(timeText);

      if (isRecalled) {
        if (!showEnabled) return;
        const hostEl = undoCard || el.querySelector('.card, .chat-message') || bubble || el;
        let record = lookupRecallRecord(lookupKeys);
        if (!record) {
          record = findNotificationFallback(recentNotifications, { convName, sender, timestamp });
        }
        if (record) {
          renderRecalledBox(hostEl, record);
        }
        return;
      }

      // Live message: capture original content before it can be recalled
      const existingCached = lookupRecallRecord(lookupKeys);
      const isLiveVideoQuick = Boolean(isVideoMsgType(reactMsg?.msgType) || el.querySelector(VIDEO_SEL));
      const isLivePhotoQuick = !isLiveVideoQuick && Boolean(isPhotoMsgType(reactMsg?.msgType) || el.querySelector(PHOTO_SEL));
      if (existingCached) {
        if (!isLivePhotoQuick && !isLiveVideoQuick && existingCached.content) return;
        if (isLivePhotoQuick && (existingCached.mediaDataUrl || existingCached.localMediaPath)) return;
        if (isLiveVideoQuick && existingCached.localVideoPath && (existingCached.mediaDataUrl || existingCached.localMediaPath)) return;
      }

      const textEl = el.querySelector('[data-component="message-text-content"], .card--text .text, .text-message__text');
      const fileName = getAttachmentName(el);
      const picture = el.querySelector(PHOTO_SEL);
      const video = el.querySelector(VIDEO_SEL);
      const audio = el.querySelector('audio, .card--voice, .voice-message');
      const linkEl = el.querySelector('.card--link .link-title, .card--link a[href^="http"]');
      const paramsObj = reactMsg ? parseParamsSafe(reactMsg.params) : null;
      const contentObj = reactMsg ? parseParamsSafe(reactMsg.content) : null;

      const isVideoMsg = Boolean(video || isVideoMsgType(reactMsg?.msgType));
      const image = !isVideoMsg
        ? (picture || Array.from(el.querySelectorAll('img[src]')).find(img =>
          !img.closest(skipMediaSel) && (img.naturalWidth || img.width) >= 80))
        : null;
      const isPhotoMsg = !isVideoMsg && Boolean(picture || image || isPhotoMsgType(reactMsg?.msgType));

      let content = '';
      if (reactMsg && typeof reactMsg.content === 'string' && !contentObj) {
        content = reactMsg.content;
      } else if ((isPhotoMsg || isVideoMsg) && reactMsg?.message?.title && typeof reactMsg.message.title === 'string') {
        content = reactMsg.message.title;
      } else if (textEl) {
        content = textEl.innerText.trim();
      } else if (linkEl) {
        content = linkEl.href || linkEl.textContent.trim();
      }
      if (isNoiseText(content) || isRecalledText(content)) content = '';
      if (fileName) content = fileName;
      if (!content) content = isVideoMsg ? '[Video]' : audio ? '[Âm thanh]' : isPhotoMsg ? '[Hình ảnh]' : '';
      if (!content) {
        const bubbleNode = el.querySelector('.chat-message, .card, [class*="message-content"]');
        const displayText = extractCleanBubbleText(bubbleNode);
        if (!isNoiseText(displayText) && !isRecalledText(displayText)) content = displayText;
      }
      const type = fileName ? 'file' : (reactMsg && reactMsg.msgType) || (isVideoMsg ? 'video' : audio ? 'audio' : isPhotoMsg ? 'image' : 'text');
      content = sanitizeRecallContent(content, type, sender);
      if (!content && !isPhotoMsg && !isVideoMsg) return;
      if (!content && isVideoMsg) content = '[Video]';
      if (!content && isPhotoMsg) content = '[Hình ảnh]';

      let mediaUrl = existingCached?.mediaUrl || '';
      let videoUrl = existingCached?.videoUrl || '';
      let posterUrl = '';
      let photoFallbacks = [];
      let videoFallbacks = [];
      if (reactMsg && (isPhotoMsg || isVideoMsg)) {
        const foundEntries = [];
        collectUrlsFromObject(reactMsg, foundEntries, 0, '');
        const cleanEntries = foundEntries.filter(e => !/zalo-avatar|emoji|sticker|zadark-reaction/i.test(e.url));
        const rankedPhotoUrls = rankUrls(cleanEntries);
        if (!mediaUrl) mediaUrl = rankedPhotoUrls[0] || '';
        photoFallbacks = rankedPhotoUrls.slice(1);
        if (isVideoMsg) {
          const videoElForUrls = video ? (video.tagName === 'VIDEO' ? video : video.querySelector('video')) : null;
          const videoCandidates = extractVideoCandidateUrls(reactMsg, cleanEntries, videoElForUrls);
          if (!videoUrl) videoUrl = videoCandidates[0] || '';
          videoFallbacks = videoCandidates.slice(1);
          posterUrl = reactMsg.message?.thumbUrl || reactMsg.thumbUrl || reactMsg.thumb || reactMsg.message?.thumb || '';
          if (typeof posterUrl !== 'string' || /zalo-avatar|emoji|sticker/i.test(posterUrl)) posterUrl = '';
        }
        if (!mediaUrl) {
          const fallbackThumb = reactMsg.thumb || reactMsg.message?.thumb || reactMsg.href || reactMsg.message?.href || '';
          if (typeof fallbackThumb === 'string' && /^(https?:|data:image\/|file:)/i.test(fallbackThumb) &&
              !/zalo-avatar|emoji|sticker|zadark-reaction/i.test(fallbackThumb)) {
            mediaUrl = fallbackThumb;
          }
        }
      }

      const primaryId = String(msgId || lookupKeys[0]);
      let imgNode = null;
      if (isPhotoMsg) {
        if (image) {
          imgNode = image.tagName === 'IMG' ? image : image.querySelector('img[src]');
        }
        if (!imgNode) {
          imgNode = Array.from(el.querySelectorAll('img[src]')).find(img =>
            !img.closest(skipMediaSel) && ((img.naturalWidth || img.width || 0) >= 60)
          ) || null;
        }
        if (imgNode && !mediaUrl && imgNode.src && !/zalo-avatar|emoji|sticker|zadark-reaction/i.test(imgNode.src)) {
          mediaUrl = imgNode.currentSrc || imgNode.src;
        }
        if (!mediaUrl) {
          const bgEl = el.querySelector('.chat-message-picture__photo, .card--picture [style*="background-image"], .card--photo [style*="background-image"]');
          const bgMatch = bgEl ? (getComputedStyle(bgEl).backgroundImage || '').match(/url\(["']?([^"')]+)["']?\)/i) : null;
          if (bgMatch && bgMatch[1] && !/zalo-avatar|emoji|sticker/i.test(bgMatch[1])) {
            mediaUrl = bgMatch[1];
          }
        }
      }
      let mediaDataUrl = '';
      const hasSavedThumb = Boolean(existingCached?.mediaDataUrl || existingCached?.localMediaPath);
      if (isPhotoMsg && !fileName && !hasSavedThumb) {
        if (imgNode && imgNode.complete && imgNode.naturalWidth > 0) {
          mediaDataUrl = captureRecallImageThumbnail(imgNode);
        } else if (imgNode && !imgNode.dataset?.zdcRecallLoadHooked) {
          try { imgNode.dataset.zdcRecallLoadHooked = '1'; } catch (_) {}
          imgNode.addEventListener('load', scheduleRecallScan, { once: true });
        }
        if (!mediaDataUrl) {
          const canvasNode = el.querySelector('.chat-message-picture canvas, .card--picture canvas, .card--photo canvas');
          if (canvasNode && canvasNode.width >= 60 && canvasNode.height >= 60) {
            try {
              const cUrl = canvasNode.toDataURL('image/jpeg', 0.8);
              if (/^data:image\/jpeg;base64,/i.test(cUrl) && cUrl.length <= 240000) mediaDataUrl = cUrl;
            } catch (_) {}
          }
        }
      } else if (isVideoMsg && !fileName) {
        const videoEl = video ? (video.tagName === 'VIDEO' ? video : video.querySelector('video')) : null;
        if (videoEl) {
          const domVideoSrc = videoEl.currentSrc || videoEl.src || videoEl.querySelector('source[src]')?.src || '';
          if (!videoUrl && domVideoSrc) videoUrl = domVideoSrc;
          if (!posterUrl && videoEl.getAttribute('poster')) posterUrl = videoEl.getAttribute('poster');
          if (videoEl.readyState < 2 && !videoEl.dataset?.zdcRecallLoadHooked) {
            try { videoEl.dataset.zdcRecallLoadHooked = '1'; } catch (_) {}
            videoEl.addEventListener('loadeddata', scheduleRecallScan, { once: true });
          }
        }
        if (!posterUrl && video) {
          const vImg = video.querySelector('img[src]');
          if (vImg && (vImg.currentSrc || vImg.src)) posterUrl = vImg.currentSrc || vImg.src;
        }
        if (!mediaUrl && posterUrl && /^(https?:|file:)/i.test(posterUrl)) mediaUrl = posterUrl;
        mediaDataUrl = captureRecallVideoThumbnail(videoEl, posterUrl, (asyncThumb) => {
          const existingRec = recallEntriesById.get(primaryId);
          if (existingRec && !existingRec.mediaDataUrl && indexRecallRecord({ ...existingRec, mediaDataUrl: asyncThumb })) {
            scheduleRecallPersist(recallEntriesById.get(primaryId));
          }
        });
      }

      const record = {
        id: primaryId,
        keys: lookupKeys,
        ...(domId ? { domId } : {}),
        convName: convName !== 'zalo-chat' ? convName : '',
        convId: curConvId,
        sender,
        time: timeText,
        timestamp,
        type,
        content,
        ...(fileName ? { fileName } : (paramsObj?.fileName ? { fileName: paramsObj.fileName } : {})),
        ...(mediaUrl ? { mediaUrl } : {}),
        ...(videoUrl ? { videoUrl } : {}),
        ...(mediaDataUrl ? { mediaDataUrl } : {}),
        savedAt: Date.now()
      };
      if (indexRecallRecord(record)) {
        scheduleRecallPersist(recallEntriesById.get(primaryId));
      }
      if (isPhotoMsg && !fileName && !(mediaDataUrl || existingCached?.mediaDataUrl) && !existingCached?.localMediaPath) {
        ensureRecallPhotoCached(primaryId, lookupKeys, { mediaUrl, fallbackUrls: photoFallbacks });
      }
      if (isVideoMsg && !fileName && !existingCached?.localVideoPath && (videoUrl || videoFallbacks.length > 0)) {
        ensureRecallVideoCached(primaryId, lookupKeys, { videoUrl, fallbackUrls: videoFallbacks, posterUrl });
      }
    });
  }

  function captureRawZaloMessage(rawMsg, convIdHint = '', convNameHint = '') {
    if (!rawMsg || typeof rawMsg !== 'object' || isRecalledReactMessage(rawMsg)) return null;
    const lookupKeys = collectMessageLookupKeys(rawMsg, '', '');
    if (lookupKeys.length === 0) return null;

    const msgType = rawMsg.msgType ?? rawMsg.type ?? 'text';
    const isVideoMsg = isVideoMsgType(msgType);
    const isPhotoMsg = !isVideoMsg && isPhotoMsgType(msgType);
    const paramsObj = parseParamsSafe(rawMsg.params);
    const contentObj = parseParamsSafe(rawMsg.content);
    const fileName =
      (contentObj && contentObj.title) ||
      (paramsObj && (paramsObj.fileName || paramsObj.name)) ||
      (isPhotoMsg || isVideoMsg ? '' : (rawMsg.title || rawMsg.fileName || ''));

    let content = '';
    if (typeof rawMsg.content === 'string' && !contentObj) {
      content = rawMsg.content;
    } else if ((isPhotoMsg || isVideoMsg) && rawMsg.message?.title && typeof rawMsg.message.title === 'string') {
      content = rawMsg.message.title;
    } else if (rawMsg.message?.description && typeof rawMsg.message.description === 'string') {
      content = rawMsg.message.description;
    }
    if (isNoiseText(content) || isRecalledText(content)) content = '';
    if (fileName) content = fileName;
    if (!content) {
      const t = String(msgType || '').toLowerCase();
      content = isVideoMsg ? '[Video]' : (t === 'audio' || t === 'chat.voice' || Number(msgType) === 3) ? '[Âm thanh]' : isPhotoMsg ? '[Hình ảnh]' : '';
    }

    const fromUid = rawMsg.fromUid !== undefined && rawMsg.fromUid !== null ? String(rawMsg.fromUid) : '';
    const sender = fromUid === '0'
      ? 'Tôi'
      : String(rawMsg.senderName || rawMsg.dName || rawMsg.fromDName || convNameHint || 'Người gửi').trim();
    content = sanitizeRecallContent(content, msgType, sender);
    if (!content && !isPhotoMsg && !isVideoMsg) return null;
    if (!content && isVideoMsg) content = '[Video]';
    if (!content && isPhotoMsg) content = '[Hình ảnh]';

    const convId = String(
      convIdHint ||
      rawMsg.convId ||
      rawMsg.conversationId ||
      (rawMsg.toUid && String(rawMsg.toUid) !== '0' ? rawMsg.toUid : '') ||
      ''
    );
    const timestamp = extractReactTimestamp(rawMsg) || Date.now();
    const timeText = formatDateTimeVN(new Date(timestamp));

    const foundEntries = [];
    collectUrlsFromObject(rawMsg, foundEntries, 0, '');
    const cleanEntries = foundEntries.filter(e => !/zalo-avatar|emoji|sticker|zadark-reaction/i.test(e.url));
    const rankedPhotoUrls = rankUrls(cleanEntries);
    let mediaUrl = rankedPhotoUrls[0] || '';
    const photoFallbacks = rankedPhotoUrls.slice(1);
    let videoUrl = '';
    let videoFallbacks = [];
    let posterUrl = '';
    if (isVideoMsg) {
      const videoCandidates = extractVideoCandidateUrls(rawMsg, cleanEntries, null);
      videoUrl = videoCandidates[0] || '';
      videoFallbacks = videoCandidates.slice(1);
      posterUrl = rawMsg.message?.thumbUrl || rawMsg.thumbUrl || rawMsg.thumb || rawMsg.message?.thumb || '';
      if (typeof posterUrl !== 'string' || /zalo-avatar|emoji|sticker/i.test(posterUrl)) posterUrl = '';
      if (!mediaUrl && posterUrl && /^(https?:|file:)/i.test(posterUrl)) mediaUrl = posterUrl;
    } else if (!mediaUrl) {
      const fallbackThumb = rawMsg.thumb || rawMsg.message?.thumb || rawMsg.href || rawMsg.message?.href || '';
      if (typeof fallbackThumb === 'string' && /^(https?:|data:image\/|file:)/i.test(fallbackThumb) &&
          !/zalo-avatar|emoji|sticker|zadark-reaction/i.test(fallbackThumb)) {
        mediaUrl = fallbackThumb;
      }
    }

    const primaryId = String(rawMsg.msgId || rawMsg.cliMsgId || rawMsg.globalMsgId || lookupKeys[0]);
    const existingCached = lookupRecallRecord(lookupKeys);
    const record = {
      id: primaryId,
      keys: lookupKeys,
      ...(rawMsg.cliMsgId ? { domId: `bb_msg_id_${rawMsg.cliMsgId}` } : {}),
      ...(convNameHint && convNameHint !== 'zalo-chat' ? { convName: convNameHint } : {}),
      ...(convId ? { convId } : {}),
      sender,
      time: timeText,
      timestamp,
      type: msgType,
      content,
      ...(fileName ? { fileName } : {}),
      ...(mediaUrl ? { mediaUrl } : {}),
      ...(videoUrl ? { videoUrl } : {}),
      savedAt: Date.now()
    };
    if (indexRecallRecord(record)) {
      scheduleRecallPersist(recallEntriesById.get(primaryId));
    }
    if (isPhotoMsg && !fileName && !existingCached?.mediaDataUrl && !existingCached?.localMediaPath && (mediaUrl || photoFallbacks.length > 0)) {
      ensureRecallPhotoCached(primaryId, lookupKeys, { mediaUrl, fallbackUrls: photoFallbacks });
    }
    if (isVideoMsg && !fileName && !existingCached?.localVideoPath && (videoUrl || videoFallbacks.length > 0)) {
      ensureRecallVideoCached(primaryId, lookupKeys, { videoUrl, fallbackUrls: videoFallbacks, posterUrl });
    }
    return record;
  }

  const hookedReceiveProtos = new WeakSet();
  let totalHookedReceiveTargets = 0;

  function wrapOnReceiveTarget(target) {
    if (!target || typeof target.onReceiveNewMessages !== 'function' || hookedReceiveProtos.has(target)) {
      return 0;
    }
    hookedReceiveProtos.add(target);
    totalHookedReceiveTargets++;
    const orig = target.onReceiveNewMessages;
    target.onReceiveNewMessages = function (...args) {
      try {
        const first = args[0];
        const second = args[1];
        const third = args[2];
        const convIdHint = typeof first === 'string' && !/^(server|socket|cloud|local|poll|sync)/i.test(first) ? first : '';
        const msgList = Array.isArray(second) ? second : (Array.isArray(third) ? third : []);
        for (const rawMsg of msgList) {
          captureRawZaloMessage(rawMsg, convIdHint, '');
        }
      } catch (_) {}
      return orig.apply(this, args);
    };
    return 1;
  }

  function inspectCandidateForReceiveHook(cand, modCache) {
    if (!cand || (typeof cand !== 'function' && typeof cand !== 'object')) return 0;
    let count = 0;
    try {
      const target = typeof cand === 'function' ? cand.prototype : cand;
      count += wrapOnReceiveTarget(target);
      if (typeof cand === 'object') {
        const regMap = cand._registry && cand._registry._registryMap;
        if (regMap instanceof Map) {
          for (const regs of regMap.values()) {
            if (!Array.isArray(regs)) continue;
            for (const reg of regs) {
              if (!reg) continue;
              if (reg.instance) count += wrapOnReceiveTarget(reg.instance);
              if (reg.provider?.useValue) count += wrapOnReceiveTarget(reg.provider.useValue);
              if (typeof reg.provider?.useClass === 'function' && reg.provider.useClass.prototype) {
                count += wrapOnReceiveTarget(reg.provider.useClass.prototype);
              }
            }
          }
        }
        if (typeof cand.resolve === 'function' && typeof cand.isRegistered === 'function' && modCache) {
          for (const mId of Object.keys(modCache)) {
            try {
              const mExp = modCache[mId]?.exports;
              if (!mExp || typeof mExp !== 'object') continue;
              for (const k of Object.keys(mExp)) {
                try {
                  const tok = mExp[k];
                  if (tok && typeof tok === 'object' && tok.token !== undefined && tok.service === tok.token) {
                    if (cand.isRegistered(tok)) {
                      count += wrapOnReceiveTarget(cand.resolve(tok));
                    }
                  }
                } catch (_) {}
              }
            } catch (_) {}
          }
        }
      }
    } catch (_) {}
    return count;
  }

  function installBackgroundMessageHook() {
    if (!Array.isArray(window.webpackJsonp)) return 0;
    let hookedCount = 0;
    try {
      const chunkId = `__zdc_hook_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      window.webpackJsonp.push([
        [chunkId],
        {
          [chunkId]: function (_m, _e, req) {
            const cache = req && req.c;
            if (!cache || typeof cache !== 'object') return;
            for (const modId of Object.keys(cache)) {
              try {
                const exp = cache[modId]?.exports;
                if (!exp || (typeof exp !== 'object' && typeof exp !== 'function')) continue;
                hookedCount += inspectCandidateForReceiveHook(exp, cache);
                for (const key of Object.keys(exp)) {
                  try {
                    const val = exp[key];
                    if (!val || (typeof val !== 'function' && typeof val !== 'object')) continue;
                    hookedCount += inspectCandidateForReceiveHook(val, cache);
                    if (typeof val === 'object' && (key === 'GlobalResolver' || key === 'default')) {
                      for (const subKey of Object.keys(val)) {
                        try {
                          const subVal = val[subKey];
                          if (subVal && (typeof subVal === 'function' || typeof subVal === 'object')) {
                            hookedCount += inspectCandidateForReceiveHook(subVal, cache);
                          }
                        } catch (_) {}
                      }
                    }
                  } catch (_) {}
                }
              } catch (_) {}
            }
          }
        },
        [[chunkId]]
      ]);
    } catch (_) {}
    return hookedCount;
  }

  function scheduleRecallScan() {
    const elapsed = Date.now() - lastRecallScanAt;
    if (elapsed >= 120 && !recallThrottleTimer) {
      recallThrottleTimer = setTimeout(() => {
        recallThrottleTimer = null;
        lastRecallScanAt = Date.now();
        scanAndDecorateRecalledMessages();
      }, 30);
    }
    clearTimeout(recallScanTimer);
    recallScanTimer = setTimeout(() => {
      lastRecallScanAt = Date.now();
      scanAndDecorateRecalledMessages();
    }, 180);
  }

  function listCollectedMessages(map) {
    const entries = Array.from(map.values());
    const counts = new Map();
    for (const entry of entries) counts.set(entry.id, (counts.get(entry.id) || 0) + 1);
    return entries.map(entry => {
      if (!entry.domId || counts.get(entry.id) === 1) return entry;
      const { domId, ...fields } = entry;
      return { ...fields, id: domId };
    });
  }

  async function sendMediaChunked(convName, items, onProgress) {
    const totals = { downloaded: 0, existing: 0, failed: 0, failures: [] };
    let processed = 0;
    const batches = chunkArray(items, onProgress ? 1 : 2);
    const queue = batches.values();
    const saveNext = async () => {
      for (const batch of queue) {
        try {
          const result = await sendToMain('save-media', { convName, items: batch });
          totals.downloaded += result.downloaded;
          totals.existing += result.existing;
          totals.failed += result.failed;
          totals.failures.push(...(result.failures || []));
          for (const url of result.savedUrls || []) backedUpMedia.add(`${convName}|${url}`);
        } catch (error) {
          totals.failed += batch.length;
          for (const item of batch) {
            totals.failures.push({
              messageId: item.id, filename: item.filename, kind: item.kind, timestamp: item.timestamp,
              attempts: [{ reason: error.message.includes('Quá thời gian') ? 'BACKUP_TIMEOUT' : 'BACKUP_ERROR' }]
            });
          }
        }
        processed += batch.length;
        onProgress?.(processed);
      }
    };
    await Promise.all(Array.from({ length: onProgress ? Math.min(5, batches.length) : 1 }, saveNext));
    return totals;
  }

  async function runAutoBackupCycle() {
    if (document.hidden || !isAutoBackupEnabled() || exporting || autoBackupRunning) return;
    const convName = getConversationName();
    if (!convName || convName === 'zalo-chat') return;
    autoBackupRunning = true;
    try {
      await backUpVisibleConversation(convName);
    } finally {
      autoBackupRunning = false;
    }
  }

  async function backUpVisibleConversation(convName) {
    const msgMap = new Map();
    const mediaMap = new Map();
    const linkSet = new Set();
    collectVisibleMessages(msgMap, mediaMap, linkSet);

    if (msgMap.size > 0) {
      const msgs = listCollectedMessages(msgMap);
      const last = msgs[msgs.length - 1];
      const msgDigest = `${convName}|${msgs.length}|${last ? last.id : ''}|${last ? last.time : ''}|${last ? last.sender : ''}`;
      if (msgDigest !== lastSavedMsgDigest) {
        lastSavedMsgDigest = msgDigest;
        await sendToMain('save-messages', {
          convName,
          messages: msgs
        }).catch(() => {});
      }
    }

    if (mediaMap.size > 0 && !exporting) {
      const resolved = await resolveMediaItems(
        Array.from(mediaMap.values()).filter(item => !backedUpMedia.has(`${convName}|${item.url}`))
      );
      if (resolved.length > 0 && !exporting) {
        await sendMediaChunked(convName, resolved).catch(() => {});
      }
    }

    if (linkSet.size > 0) {
      const links = Array.from(linkSet);
      const linkDigest = `${convName}|${links.length}|${links[links.length - 1]}`;
      if (linkDigest !== lastSavedLinkDigest) {
        lastSavedLinkDigest = linkDigest;
        await sendToMain('save-links', { convName, links }).catch(() => {});
      }
    }
  }

  function scheduleAutoBackup() {
    if (document.hidden || !isAutoBackupEnabled()) return;
    clearTimeout(autoBackupTimer);
    autoBackupTimer = setTimeout(runAutoBackupCycle, 5000);
  }

  function historyLoaderVisible(edge) {
    const view = document.getElementById('messageViewScroll');
    const key = view && Object.keys(view).find(name => /^__react(?:Fiber|InternalInstance)/.test(name));
    const children = key && view[key]?.memoizedProps?.children;
    return [children].flat(3).some(child => typeof child?.key === 'string' && child.key.startsWith(`${edge}-loader-`));
  }

  async function scanHistory(collect, shouldStop, onProgress) {
    async function sweep(edge) {
      let quietSince = Date.now();
      let lastMovement = quietSince;
      let previousSnapshot = '';
      let scroller;
      while (!shouldStop()) {
        if (!scroller?.isConnected) scroller = getScrollContainer();
        if (!scroller) return false;
        const height = scroller.scrollHeight;
        const maxOffset = height - scroller.clientHeight;
        const offset = scroller.scrollTop;
        const edgeReached = edge === 'top' ? offset <= 2 : maxOffset - offset <= 2;
        const signature = collect();
        const snapshot = `${height}|${offset}|${signature}`;
        const now = Date.now();
        const changed = snapshot !== previousSnapshot;
        if (changed) lastMovement = now;
        if (changed || !edgeReached || historyLoaderVisible(edge)) quietSince = now;
        if (edgeReached && now - quietSince >= (edge === 'top' ? 5000 : 3000)) return true;
        if (now - lastMovement > 25000) return false;
        previousSnapshot = snapshot;
        onProgress();

        if (!edgeReached) {
          const step = Math.max(24, Math.floor(scroller.clientHeight * 0.40));
          scroller.scrollTop = edge === 'top' ? Math.max(0, offset - step) : Math.min(maxOffset, offset + step);
          await sleep(160);
          if (!shouldStop()) collect();
        }
        await sleep(160);
      }
      return false;
    }

    const reachedTop = await sweep('top');
    const reachedBottom = !shouldStop() && await sweep('bottom');
    return reachedTop && reachedBottom;
  }

  // 4. Export formatters & Modal UI
  function formatExport(messages, convName, format) {
    if (format === 'json') {
      return {
        ext: 'json',
        mime: 'application/json;charset=utf-8',
        data: JSON.stringify({ conversation: convName, count: messages.length, messages }, null, 2)
      };
    }
    if (format === 'csv') {
      const esc = (v) => `"${String(v || '').replace(/"/g, '""')}"`;
      const rows = ['"ID","Sender","Time","Type","Content"'];
      messages.forEach((m) =>
        rows.push([esc(m.id), esc(m.sender), esc(m.time), esc(m.type), esc(m.content)].join(','))
      );
      return { ext: 'csv', mime: 'text/csv;charset=utf-8', data: '\uFEFF' + rows.join('\n') };
    }
    if (format === 'txt') {
      const lines = [`Cuộc trò chuyện: ${convName}`, `Tổng: ${messages.length} tin nhắn`, '='.repeat(50), ''];
      messages.forEach((m) => {
        lines.push(`[${m.time}] ${m.sender}: ${m.content}`);
        lines.push('');
      });
      return { ext: 'txt', mime: 'text/plain;charset=utf-8', data: lines.join('\n') };
    }
    const escHtml = (s) =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    const itemsHtml = messages
      .map(
        (m) =>
          `<div class="msg"><div class="meta"><b>${escHtml(m.sender)}</b> <span>${escHtml(
            m.time
          )}</span></div><div class="body">${escHtml(m.content).replace(/\n/g, '<br>')}</div></div>`
      )
      .join('\n');
    return {
      ext: 'html',
      mime: 'text/html;charset=utf-8',
      data: `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>${escHtml(
        convName
      )}</title><style>body{font-family:system-ui,sans-serif;background:#18191c;color:#e4e6eb;max-width:840px;margin:24px auto;padding:0 16px}h1{font-size:20px;border-bottom:1px solid #333;padding-bottom:10px}.msg{background:#24262b;border-radius:10px;padding:10px 14px;margin-bottom:10px}.meta{font-size:12px;color:#9aa0a6;margin-bottom:4px}.meta b{color:#7ab7ff}.body{font-size:14px;line-height:1.45;word-break:break-word}</style></head><body><h1>${escHtml(
        convName
      )} (${messages.length} tin nhắn)</h1>${itemsHtml}</body></html>`
    };
  }

  function downloadFile(filename, mime, content) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let exporting = false;
  let stopRequested = false;

  function ensureModal() {
    if (document.getElementById('zdc-modal-backdrop')) return;
    const backdrop = document.createElement('div');
    backdrop.id = 'zdc-modal-backdrop';
    backdrop.innerHTML = `
      <div id="zdc-modal">
        <h3>Xuất & sao lưu tin nhắn Zalo</h3>
        <p class="zdc-desc">Cuộn thu thập toàn bộ tin nhắn, media, file và link của cuộc trò chuyện đang mở.</p>
        <div class="zdc-field">
          <label for="zdc-scope">Phạm vi thu thập</label>
          <select id="zdc-scope">
            <option value="all">Toàn bộ lịch sử (tự động cuộn lên đầu)</option>
            <option value="visible">Chỉ tin nhắn đang hiển thị</option>
          </select>
        </div>
        <div class="zdc-field">
          <label for="zdc-format">Định dạng tệp tải xuống</label>
          <select id="zdc-format">
            <option value="html">HTML (.html — dễ đọc như khung chat)</option>
            <option value="txt">Văn bản thuần (.txt)</option>
            <option value="json">JSON (.json — đầy đủ dữ liệu)</option>
            <option value="csv">CSV (.csv — mở bằng Excel)</option>
          </select>
        </div>
        <div class="zdc-status" id="zdc-status"></div>
        <div class="zdc-actions">
          <button type="button" class="zdc-btn" id="zdc-stop" style="display:none;">Dừng & Xuất</button>
          <button type="button" class="zdc-btn" id="zdc-close">Đóng</button>
          <button type="button" class="zdc-btn zdc-btn--primary" id="zdc-start">Bắt đầu xuất</button>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);

    const statusEl = backdrop.querySelector('#zdc-status');
    const startBtn = backdrop.querySelector('#zdc-start');
    const stopBtn = backdrop.querySelector('#zdc-stop');

    backdrop.querySelector('#zdc-close').addEventListener('click', () => {
      if (exporting) stopRequested = true;
      backdrop.classList.remove('zdc-open');
    });
    stopBtn.addEventListener('click', () => {
      stopRequested = true;
    });

    startBtn.addEventListener('click', async () => {
      if (exporting) return;
      const scope = backdrop.querySelector('#zdc-scope').value;
      const format = backdrop.querySelector('#zdc-format').value;
      const convName = getConversationName();
      if (convName === 'zalo-chat') {
        statusEl.textContent = 'Mở một hội thoại trước khi xuất.';
        return;
      }
      const convId = document.body.getAttribute('data-current-conv-id');
      const sameConversation = () => getConversationName() === convName &&
        document.body.getAttribute('data-current-conv-id') === convId;
      const map = new Map();
      const mediaMap = new Map();
      const linkSet = new Set();

      exporting = true;
      stopRequested = false;
      startBtn.disabled = true;
      stopBtn.style.display = scope === 'all' ? 'inline-flex' : 'none';

      try {
        const collect = () => {
          if (sameConversation()) collectVisibleMessages(map, mediaMap, linkSet);
          return `${map.size}|${mediaMap.size}|${linkSet.size}`;
        };
        collect();
        const complete = scope === 'all' && await scanHistory(
          collect,
          () => stopRequested || !sameConversation(),
          () => { statusEl.textContent = `Đang đọc lịch sử… ${map.size} tin nhắn, ${mediaMap.size} ảnh/tệp.`; }
        );
        if (!sameConversation()) throw new Error('Hội thoại đã đổi trong lúc xuất.');

        const scanned = listCollectedMessages(map);
        const history = complete
          ? await sendToMain('read-history', { convName, convId, messages: scanned })
          : { additions: [], verified: false };
        if (!sameConversation()) throw new Error('Hội thoại đã đổi trong lúc xuất.');
        const list = [...scanned, ...history.additions].sort((a, b) => a.timestamp - b.timestamp);
        if (list.length === 0 && mediaMap.size === 0 && linkSet.size === 0) {
          statusEl.textContent = 'Không tìm thấy tin nhắn nào trong khung chat hiện tại.';
        } else {
          if (list.length > 0) {
            const out = formatExport(list, convName, format);
            const safeName = convName.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 50) || 'zalo-chat';
            const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
            downloadFile(`${safeName}_${stamp}.${out.ext}`, out.mime, out.data);
          }
          statusEl.textContent = `Đang sao lưu ${list.length} tin nhắn và kiểm tra ${mediaMap.size} ảnh/tệp…`;
          await sendToMain('save-messages', {
            convName,
            messages: scanned,
            verifiedConvId: history.verified ? convId : undefined
          });
          const resolvedMedia = await resolveMediaItems(Array.from(mediaMap.values()));
          const media = await sendMediaChunked(convName, resolvedMedia, processed => {
            statusEl.textContent = `Đã xuất ${list.length} tin nhắn. Đã kiểm tra ${processed}/${resolvedMedia.length} ảnh/tệp.`;
          });
          if (linkSet.size > 0) {
            await sendToMain('save-links', { convName, links: Array.from(linkSet) });
          }
          await sendToMain('save-media-report', {
            convName,
            report: { exportedMessages: list.length, restoredMessages: history.additions.length, ...media }
          });
          const scopeLabel = complete ? 'Đã quét tới đầu lịch sử Zalo tải được.' : 'Đã xuất phần lịch sử thu thập được.';
          const restored = history.additions.length ? `, gồm ${history.additions.length} từ bản sao lưu` : '';
          statusEl.textContent = `${scopeLabel} ${list.length} tin nhắn${restored}, ${linkSet.size} liên kết. Ảnh/tệp: ${media.downloaded} mới, ${media.existing} đã có, ${media.failed} không lưu được.`;
        }
      } catch (err) {
        statusEl.textContent = `Lỗi: ${err && err.message ? err.message : err}`;
      } finally {
        exporting = false;
        stopRequested = false;
        startBtn.disabled = false;
        stopBtn.style.display = 'none';
      }
    });
  }

  function showWorkExportSuccess(result) {
    const backdrop = document.createElement('div');
    backdrop.id = 'zdc-work-success-backdrop';
    backdrop.className = 'zdc-open';
    backdrop.innerHTML = `
      <section id="zdc-work-success" role="alertdialog" aria-modal="true"
          aria-labelledby="zdc-work-success-title" aria-describedby="zdc-work-success-details">
        <h3 id="zdc-work-success-title">Xuất file thành công</h3>
        <p id="zdc-work-success-file"></p>
        <p class="zdc-desc" id="zdc-work-success-details"></p>
        <div class="zdc-actions">
          <button type="button" class="zdc-btn zdc-btn--primary">Đóng</button>
        </div>
      </section>
    `;
    backdrop.querySelector('#zdc-work-success-file').textContent = result.filename;
    let details = `${result.totalMessages} tin nhắn từ ${result.availableConversations} hội thoại đã sao lưu.`;
    if (result.availableConversations < result.requestedConversations) {
      details += ' Một số hội thoại đã chọn không đọc được.';
    }
    backdrop.querySelector('#zdc-work-success-details').textContent = details;
    const close = backdrop.querySelector('button');
    close.addEventListener('click', () => backdrop.remove());
    backdrop.addEventListener('keydown', event => {
      if (event.key === 'Escape') backdrop.remove();
    });
    document.body.appendChild(backdrop);
    close.focus();
  }

  function showWorkExport() {
    const existing = document.getElementById('zdc-work-backdrop');
    if (existing) return;
    const backdrop = document.createElement('div');
    backdrop.id = 'zdc-work-backdrop';
    backdrop.className = 'zdc-open';
    backdrop.innerHTML = `
      <section id="zdc-work-modal" role="dialog" aria-modal="true" aria-labelledby="zdc-work-title">
        <h3 id="zdc-work-title">Xuất file</h3>
        <p class="zdc-desc">Chọn hội thoại đã sao lưu. Tệp JSON gom tin theo nhóm, kèm mã dẫn nguồn và chỉ rõ phần dữ liệu còn thiếu.</p>
        <div class="zdc-work-options">
          <div class="zdc-field">
            <label for="zdc-work-days">Khoảng rà soát</label>
            <select id="zdc-work-days">
              <option value="7">7 ngày gần nhất</option>
              <option value="14" selected>14 ngày gần nhất</option>
              <option value="30">30 ngày gần nhất</option>
              <option value="90">90 ngày gần nhất</option>
            </select>
          </div>
          <div class="zdc-field">
            <label for="zdc-work-names">Tên mọi người gọi bạn (không bắt buộc)</label>
            <input id="zdc-work-names" type="text" maxlength="240" placeholder="Tên Zalo, biệt danh">
          </div>
        </div>
        <div class="zdc-field">
          <label for="zdc-work-search">Tìm hội thoại đã sao lưu</label>
          <input id="zdc-work-search" type="search" placeholder="Nhập tên nhóm hoặc hội thoại">
        </div>
        <div class="zdc-work-tools">
          <button type="button" class="zdc-btn" id="zdc-work-select">Chọn kết quả lọc</button>
          <button type="button" class="zdc-btn" id="zdc-work-clear">Bỏ chọn tất cả</button>
        </div>
        <div class="zdc-work-list" id="zdc-work-list" aria-label="Hội thoại đã sao lưu"></div>
        <div class="zdc-status" id="zdc-work-status" role="status"></div>
        <div class="zdc-actions">
          <button type="button" class="zdc-btn" id="zdc-work-close">Đóng</button>
          <button type="button" class="zdc-btn zdc-btn--primary" id="zdc-work-save" disabled>Xuất file</button>
        </div>
      </section>
    `;
    document.body.appendChild(backdrop);
    const search = backdrop.querySelector('#zdc-work-search');
    const list = backdrop.querySelector('#zdc-work-list');
    const status = backdrop.querySelector('#zdc-work-status');
    const save = backdrop.querySelector('#zdc-work-save');
    const close = backdrop.querySelector('#zdc-work-close');
    const days = backdrop.querySelector('#zdc-work-days');
    const names = backdrop.querySelector('#zdc-work-names');
    const select = backdrop.querySelector('#zdc-work-select');
    const clear = backdrop.querySelector('#zdc-work-clear');
    let preference = {};
    try { preference = JSON.parse(localStorage.getItem('@ZaDarkCustom:WORK_EXPORT') || '{}') || {}; } catch (_) {}
    if ([7, 14, 30, 90].includes(preference.days)) days.value = String(preference.days);
    if (typeof preference.aliases === 'string') names.value = preference.aliases;

    let sources = [];
    let missingArchives = 0;
    let failedArchives = [];
    let saving = false;
    const picked = new Set();
    const selection = () => ({ sources: [...picked], days: Number(days.value), aliases: names.value.trim() });
    const searchable = value => value.toLowerCase().normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '').replaceAll('đ', 'd').replace(/\s+/g, ' ').trim();
    const filtered = () => sources.filter(item => searchable(item.name).includes(searchable(search.value.trim())));
    const refresh = note => {
      save.disabled = saving || picked.size === 0;
      select.disabled = saving || !filtered().length;
      clear.disabled = saving || picked.size === 0;
      const gaps = [
        missingArchives ? `${missingArchives} bản sao lưu không đọc được` : '',
        failedArchives.length ? `Không mở được ${failedArchives.join(', ')}` : ''
      ].filter(Boolean);
      status.textContent = note || `Đã chọn ${picked.size}/${sources.length} hội thoại đã sao lưu.${gaps.length ? ' ' + gaps.join('. ') + '.' : ''}`;
    };
    const paintList = () => {
      list.replaceChildren();
      const visible = filtered();
      for (const item of visible) {
        const row = document.createElement('label');
        row.className = 'zdc-work-row';
        const box = document.createElement('input');
        box.type = 'checkbox';
        box.checked = picked.has(item.id);
        box.disabled = saving;
        const text = document.createElement('span');
        const title = document.createElement('strong');
        title.textContent = item.name;
        const detail = document.createElement('small');
        const lastDay = item.lastDay ? item.lastDay.split('-').reverse().join('/') : 'chưa rõ ngày';
        detail.textContent = `${item.archive} · Tin gần nhất ${lastDay}`;
        text.append(title, detail);
        row.append(box, text);
        list.append(row);
        box.addEventListener('change', () => {
          if (box.checked) picked.add(item.id);
          else picked.delete(item.id);
          refresh();
        });
      }
      if (!visible.length) list.textContent = sources.length ? 'Không có hội thoại nào khớp.' : 'Chưa tìm thấy hội thoại đã sao lưu.';
    };
    close.addEventListener('click', () => {
      if (saving) return;
      localStorage.setItem('@ZaDarkCustom:WORK_EXPORT', JSON.stringify(selection()));
      backdrop.remove();
    });
    search.addEventListener('input', () => { paintList(); refresh(); });
    select.addEventListener('click', () => {
      for (const item of filtered()) picked.add(item.id);
      paintList();
      refresh();
    });
    clear.addEventListener('click', () => { picked.clear(); paintList(); refresh(); });
    save.addEventListener('click', async () => {
      if (!picked.size || saving) return;
      saving = true;
      close.disabled = true;
      search.disabled = true;
      const options = selection();
      localStorage.setItem('@ZaDarkCustom:WORK_EXPORT', JSON.stringify(options));
      paintList();
      refresh('Đang chuẩn bị tệp. Chọn nơi lưu trong hộp thoại Windows.');
      let note;
      try {
        const result = await sendToMain('save-work-review', options);
        if (result.canceled) {
          note = 'Đã hủy lưu tệp.';
        } else {
          backdrop.remove();
          showWorkExportSuccess(result);
        }
      } catch (error) {
        note = `Lỗi: ${error.message}`;
      } finally {
        saving = false;
        close.disabled = false;
        search.disabled = false;
        if (backdrop.isConnected) {
          paintList();
          refresh(note);
        }
      }
    });
    refresh('Đang tìm hội thoại đã sao lưu…');
    sendToMain('read-work-conversations', {}).then(result => {
      sources = result.sources;
      missingArchives = result.unreadableCount;
      failedArchives = result.failedRoots;
      const remembered = new Set(Array.isArray(preference.sources) ? preference.sources : []);
      for (const item of sources) if (remembered.has(item.id)) picked.add(item.id);
      paintList();
      refresh();
    }).catch(error => refresh(`Lỗi khi đọc hội thoại: ${error.message}`));
  }

  function showZaDarkToast(text) {
    if (!text || typeof window.Toastify !== 'function') return;
    try {
      window.Toastify({
        text,
        duration: 2200,
        gravity: 'bottom',
        position: 'center'
      }).showToast();
    } catch (_) {}
  }

  function positionPopover(pop, tab) {
    const rect = tab.getBoundingClientRect();
    pop.style.left = `${Math.round(rect.right + 8)}px`;
    pop.style.bottom = '12px';
  }

  function refreshBackupFolderLabel() {
    const label = document.getElementById('zdc-backup-folder-path');
    sendToMain('read-backup-folder', {})
      .then((info) => {
        if (!info) return;
        backupFolderChecked = true;
        backupFolderConfigured = Boolean(info.isCustom);
        if (info.path) {
          backupSetupSuggestedPath = info.path;
          if (label) {
            label.textContent = info.path;
            label.setAttribute('title', info.path);
          }
        }
        if (!backupFolderConfigured) {
          showBackupFolderSetupModal(info.path || '');
        }
      })
      .catch(() => {});
  }

  function showBackupFolderSetupModal(suggestedPath) {
    if (suggestedPath) backupSetupSuggestedPath = suggestedPath;
    let backdrop = document.getElementById('zdc-backup-setup-backdrop');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'zdc-backup-setup-backdrop';
      backdrop.className = 'zdc-modal-backdrop zdc-open';
      backdrop.style.zIndex = '2147483640';
      backdrop.innerHTML = `
        <div class="zdc-modal" role="dialog" aria-modal="true" style="max-width:440px">
          <div class="zdc-modal-header">
            <span>Chọn vị trí lưu tin nhắn tự động</span>
          </div>
          <div class="zdc-modal-body" style="line-height:1.5">
            <p style="margin:0 0 10px">Bạn chưa chọn thư mục sao lưu tự động cho ZaDark CuongTQ. Vui lòng chọn thư mục lưu trước khi sử dụng tiện ích.</p>
            <div style="font-size:12px;opacity:.8;word-break:break-all;margin-bottom:14px">
              Mặc định hiện tại: <strong id="zdc-setup-default-path"></strong>
            </div>
            <div id="zdc-setup-error" style="display:none;color:#ff6b6b;font-size:12px;margin-bottom:10px"></div>
            <button type="button" id="zdc-setup-choose-btn" style="width:100%;padding:10px 14px;border:none;border-radius:8px;background:#0e70ff;color:#fff;font-weight:600;cursor:pointer">
              Chọn thư mục lưu
            </button>
          </div>
        </div>
      `;
      document.body.appendChild(backdrop);

      const chooseBtn = backdrop.querySelector('#zdc-setup-choose-btn');
      const errEl = backdrop.querySelector('#zdc-setup-error');
      chooseBtn.addEventListener('click', () => {
        chooseBtn.disabled = true;
        errEl.style.display = 'none';
        sendToMain('save-choose-backup-folder', {})
          .then((res) => {
            if (res && !res.canceled && res.path) {
              backupFolderChecked = true;
              backupFolderConfigured = true;
              const label = document.getElementById('zdc-backup-folder-path');
              if (label) {
                label.textContent = res.path;
                label.setAttribute('title', res.path);
              }
              backdrop.classList.remove('zdc-open');
              lastSavedMsgDigest = '';
              lastSavedLinkDigest = '';
              loadedRecallConvs.clear();
              scheduleAutoBackup();
              showZaDarkToast(`Đã chọn thư mục sao lưu: ${res.path}`);
            } else {
              errEl.textContent = 'Bạn cần chọn một thư mục lưu để tiếp tục sử dụng tiện ích.';
              errEl.style.display = 'block';
            }
          })
          .catch(() => {
            errEl.textContent = 'Không mở được hộp thoại chọn thư mục. Vui lòng thử lại.';
            errEl.style.display = 'block';
          })
          .finally(() => {
            chooseBtn.disabled = false;
          });
      });
    }

    const pathEl = backdrop.querySelector('#zdc-setup-default-path');
    if (pathEl) pathEl.textContent = backupSetupSuggestedPath || 'Chưa xác định';
    backdrop.classList.add('zdc-open');
  }

  function requireBackupFolderConfigured() {
    if (backupFolderConfigured) return true;
    showBackupFolderSetupModal(backupSetupSuggestedPath);
    return false;
  }

  let isSyncingZaDark = false;

  function embedZaDarkPopup() {
    const host = document.getElementById('zdc-zadark-host');
    const zaDarkInner = document.getElementById('zadark-popup');
    const placeholder = document.getElementById('zdc-zadark-placeholder');
    if (!host || !zaDarkInner) return false;
    if (zaDarkInner.parentElement !== host) {
      host.appendChild(zaDarkInner);
    }
    if (placeholder) placeholder.style.display = 'none';
    if (!zaDarkInner.__zdcIntroBound) {
      zaDarkInner.__zdcIntroBound = true;
      zaDarkInner.addEventListener('click', (e) => {
        if (e.target && e.target.closest?.('[data-zdk-intro]')) {
          document.getElementById('zdc-menu-popover')?.classList.remove('zdc-open');
          document.getElementById('div_Main_TabZaDarkCustom')?.classList.remove('selected');
        }
      });
    }
    return true;
  }

  function syncZaDarkUiState() {
    embedZaDarkPopup();
    const zaDarkTab = document.getElementById('div_Main_TabZaDark');
    const zaDarkPop = document.getElementById('js-zadark-popup');
    if (!zaDarkTab) return;
    isSyncingZaDark = true;
    try {
      zaDarkTab.click();
    } catch (_) {
    } finally {
      isSyncingZaDark = false;
      if (zaDarkPop) zaDarkPop.removeAttribute('data-visible');
      zaDarkTab.classList.remove('selected');
    }
  }

  function ensurePopover() {
    if (document.getElementById('zdc-menu-popover')) return;
    const pop = document.createElement('div');
    pop.id = 'zdc-menu-popover';
    pop.innerHTML = `
      <div class="zdc-popup__scrollable">
        <div class="zdc-popup__top">
          <div class="zdc-popup__header">
            ${CUONGTQ_LOGO}
            <span class="zdc-popup__title">Tiện ích CuongTQ</span>
          </div>
          <div class="zdc-tabs" role="tablist">
            <button type="button" class="zdc-tab-btn is-active" id="zdc-tab-zadark" data-zdc-tab="zadark" role="tab" aria-selected="true">ZaDark</button>
            <button type="button" class="zdc-tab-btn" id="zdc-tab-cuongtq" data-zdc-tab="cuongtq" role="tab" aria-selected="false">Tiện ích</button>
          </div>
        </div>
        <div class="zdc-popup__main">
          <div class="zdc-tab-pane is-active" id="zdc-pane-zadark" role="tabpanel">
            <div id="zdc-zadark-host">
              <div class="zdc-zadark-placeholder" id="zdc-zadark-placeholder">Đang tải cài đặt ZaDark…</div>
            </div>
          </div>
          <div class="zdc-tab-pane" id="zdc-pane-cuongtq" role="tabpanel">
            <div class="zdc-panel__title">Thông báo &amp; Tin nhắn</div>
            <div class="zdc-panel">
              <div class="zdc-panel__body">
                <button type="button" class="zdc-row" id="zdc-menu-toggle-hide" role="switch" aria-checked="true">
                  <span class="zdc-row-text">
                    <span>Ẩn <strong>Nội dung</strong> popup thông báo</span>
                    <span class="zdc-row-sub">Chỉ hiện tên người gửi (••••••)</span>
                  </span>
                  <span class="zdc-switch" id="zdc-switch-hide" data-checked="true"></span>
                </button>
                <button type="button" class="zdc-row" id="zdc-menu-toggle-compact" role="switch" aria-checked="true">
                  <span class="zdc-row-text">
                    <span><strong>Popup Zalo gọn</strong></span>
                    <span class="zdc-row-sub">Tắt để dùng thông báo Windows</span>
                  </span>
                  <span class="zdc-switch" id="zdc-switch-compact" data-checked="true"></span>
                </button>
                <button type="button" class="zdc-row" id="zdc-menu-toggle-recall" role="switch" aria-checked="true">
                  <span class="zdc-row-text">
                    <span><strong>Xem tin nhắn đã thu hồi</strong></span>
                    <span class="zdc-row-sub">Hiện lại nội dung gốc đã lưu trong khung chat</span>
                  </span>
                  <span class="zdc-switch" id="zdc-switch-recall" data-checked="true"></span>
                </button>
                <button type="button" class="zdc-row" id="zdc-menu-preview-compact">
                  <span class="zdc-row-text">
                    <span>Xem thử popup gọn</span>
                  </span>
                  <span class="zdc-row-action">Xem thử</span>
                </button>
              </div>
            </div>

            <div class="zdc-panel__title">Sao lưu &amp; Xuất dữ liệu</div>
            <div class="zdc-panel">
              <div class="zdc-panel__body">
                <button type="button" class="zdc-row" id="zdc-menu-toggle-backup" role="switch" aria-checked="true">
                  <span class="zdc-row-text">
                    <span><strong>Tự động sao lưu</strong></span>
                    <span class="zdc-row-sub">Tin nhắn, ảnh và tệp đính kèm</span>
                  </span>
                  <span class="zdc-switch" id="zdc-switch-backup" data-checked="true"></span>
                </button>
                <button type="button" class="zdc-row" id="zdc-menu-choose-backup">
                  <span class="zdc-row-text">
                    <span>Thư mục sao lưu</span>
                    <span class="zdc-row-sub zdc-path-sub" id="zdc-backup-folder-path">Đang tải…</span>
                  </span>
                  <span class="zdc-row-action">Chọn</span>
                </button>
                <button type="button" class="zdc-row" id="zdc-menu-export">
                  <span class="zdc-row-text">
                    <span>Xuất &amp; sao lưu toàn bộ</span>
                    <span class="zdc-row-sub">HTML · TXT · JSON · CSV</span>
                  </span>
                  <span class="zdc-hotkey">Ctrl+Shift+E</span>
                </button>
                <button type="button" class="zdc-row" id="zdc-menu-work-export">
                  <span class="zdc-row-text">
                    <span>Xuất file rà việc</span>
                    <span class="zdc-row-sub">Gom tin từ nhiều hội thoại</span>
                  </span>
                  <span class="zdc-row-action">Xuất</span>
                </button>
                <button type="button" class="zdc-row" id="zdc-menu-open-backup">
                  <span class="zdc-row-text">
                    <span>Mở thư mục sao lưu</span>
                  </span>
                  <span class="zdc-row-action">Mở</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(pop);
    refreshBackupFolderLabel();
    embedZaDarkPopup();

    const setActivePopoverTab = (tabName) => {
      const targetTab = tabName === 'zadark' ? 'zadark' : 'cuongtq';
      pop.querySelectorAll('.zdc-tab-btn').forEach((btn) => {
        const active = btn.getAttribute('data-zdc-tab') === targetTab;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', String(active));
      });
      document.getElementById('zdc-pane-cuongtq')?.classList.toggle('is-active', targetTab === 'cuongtq');
      document.getElementById('zdc-pane-zadark')?.classList.toggle('is-active', targetTab === 'zadark');
      const scroller = pop.querySelector('.zdc-popup__scrollable');
      if (scroller) scroller.scrollTop = 0;
      if (targetTab === 'zadark') {
        syncZaDarkUiState();
      }
    };

    pop.querySelectorAll('.zdc-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        setActivePopoverTab(btn.getAttribute('data-zdc-tab'));
      });
    });

    pop.querySelector('#zdc-menu-toggle-hide').addEventListener('click', () => {
      const next = !isHideEnabled();
      applyHideState(next);
      pop.querySelector('#zdc-menu-toggle-hide').setAttribute('aria-checked', String(next));
      showZaDarkToast(next ? 'Đã bật Ẩn nội dung popup thông báo' : 'Đã tắt Ẩn nội dung popup thông báo');
    });
    const compactButton = pop.querySelector('#zdc-menu-toggle-compact');
    const updateCompactSwitch = enabled => {
      compactButton.setAttribute('aria-checked', String(enabled));
      pop.querySelector('#zdc-switch-compact').setAttribute('data-checked', String(enabled));
    };
    updateCompactSwitch(localStorage.getItem(STORAGE_KEY_COMPACT) !== 'false');
    compactButton.addEventListener('click', () => {
      const enabled = compactButton.getAttribute('aria-checked') !== 'true';
      localStorage.setItem(STORAGE_KEY_COMPACT, String(enabled));
      updateCompactSwitch(enabled);
      sendToMain('set-compact-notification', { enabled });
      showZaDarkToast(enabled ? 'Đã bật Popup Zalo gọn' : 'Đã tắt Popup Zalo gọn');
    });
    pop.querySelector('#zdc-menu-preview-compact').addEventListener('click', () => {
      sendToMain('preview-compact-notification', {});
    });
    pop.querySelector('#zdc-menu-toggle-recall').addEventListener('click', () => {
      const next = !isShowRecalledEnabled();
      applyShowRecalledState(next);
      showZaDarkToast(next ? 'Đã bật Xem tin nhắn đã thu hồi' : 'Đã tắt Xem tin nhắn đã thu hồi');
    });

    pop.querySelector('#zdc-menu-toggle-backup').addEventListener('click', () => {
      if (!requireBackupFolderConfigured()) return;
      const next = !isAutoBackupEnabled();
      applyAutoBackupState(next);
      pop.querySelector('#zdc-menu-toggle-backup').setAttribute('aria-checked', String(next));
      if (next) scheduleAutoBackup();
      showZaDarkToast(next ? 'Đã bật Tự động sao lưu' : 'Đã tắt Tự động sao lưu');
    });

    pop.querySelector('#zdc-menu-choose-backup').addEventListener('click', () => {
      sendToMain('save-choose-backup-folder', {})
        .then((res) => {
          if (res && !res.canceled && res.path) {
            backupFolderChecked = true;
            backupFolderConfigured = true;
            const setupBackdrop = document.getElementById('zdc-backup-setup-backdrop');
            if (setupBackdrop) setupBackdrop.classList.remove('zdc-open');
            const label = pop.querySelector('#zdc-backup-folder-path');
            if (label) {
              label.textContent = res.path;
              label.setAttribute('title', res.path);
            }
            lastSavedMsgDigest = '';
            lastSavedLinkDigest = '';
            loadedRecallConvs.clear();
            scheduleAutoBackup();
            showZaDarkToast(`Đã chọn thư mục sao lưu: ${res.path}`);
          }
        })
        .catch(() => {});
    });

    pop.querySelector('#zdc-menu-export').addEventListener('click', () => {
      if (!requireBackupFolderConfigured()) return;
      pop.classList.remove('zdc-open');
      const tab = document.getElementById('div_Main_TabZaDarkCustom');
      if (tab) tab.classList.remove('selected');
      ensureModal();
      document.getElementById('zdc-modal-backdrop').classList.add('zdc-open');
    });

    pop.querySelector('#zdc-menu-open-backup').addEventListener('click', () => {
      if (!requireBackupFolderConfigured()) return;
      sendToMain('open-backup', {});
      pop.classList.remove('zdc-open');
      const tab = document.getElementById('div_Main_TabZaDarkCustom');
      if (tab) tab.classList.remove('selected');
    });

    pop.querySelector('#zdc-menu-work-export').addEventListener('click', () => {
      if (!requireBackupFolderConfigured()) return;
      pop.classList.remove('zdc-open');
      document.getElementById('div_Main_TabZaDarkCustom')?.classList.remove('selected');
      showWorkExport();
    });

    ['click', 'contextmenu'].forEach((evt) => {
      window.addEventListener(evt, (e) => {
        if (isSyncingZaDark) return;
        const tab = document.getElementById('div_Main_TabZaDarkCustom');
        if (!pop.classList.contains('zdc-open')) return;
        if (
          pop.contains(e.target) ||
          (tab && tab.contains(e.target)) ||
          e.target?.closest?.('.tippy-box, [data-tippy-root], .toastify')
        ) {
          return;
        }
        pop.classList.remove('zdc-open');
        if (tab) tab.classList.remove('selected');
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'e') {
        e.preventDefault();
        ensureModal();
        document.getElementById('zdc-modal-backdrop').classList.add('zdc-open');
      }
    });
  }

  function mountSidebarTab() {
    const zaDarkTab = document.getElementById('div_Main_TabZaDark');
    const existing = document.getElementById('div_Main_TabZaDarkCustom');
    if (existing) {
      if (zaDarkTab && zaDarkTab.parentNode && existing.nextElementSibling !== zaDarkTab) {
        zaDarkTab.insertAdjacentElement('beforebegin', existing);
      }
      embedZaDarkPopup();
      return true;
    }
    const bottomTabs = document.querySelector('.nav__tabs__bottom');
    if (!zaDarkTab && !bottomTabs) return false;

    const tab = document.createElement('div');
    tab.id = 'div_Main_TabZaDarkCustom';
    tab.className = 'clickable leftbar-tab flx flx-col flx-al-c flx-center rel';
    tab.setAttribute('data-id', 'div_Main_TabZaDarkCustom');
    tab.setAttribute('title', 'Tiện ích CuongTQ');
    tab.innerHTML = `
      ${CUONGTQ_LOGO}
      <span class="zdc-tab-dot"></span>
      <div class="lb-tab-title truncate">Tiện ích</div>
    `;

    if (zaDarkTab && zaDarkTab.parentNode) {
      zaDarkTab.insertAdjacentElement('beforebegin', tab);
    } else if (bottomTabs) {
      bottomTabs.insertAdjacentElement('afterbegin', tab);
    }

    ensureModal();
    ensurePopover();
    embedZaDarkPopup();
    applyHideState(isHideEnabled());
    applyAutoBackupState(isAutoBackupEnabled());
    applyShowRecalledState(isShowRecalledEnabled());

    tab.addEventListener('click', (e) => {
      e.stopPropagation();
      ensurePopover();
      embedZaDarkPopup();
      const pop = document.getElementById('zdc-menu-popover');
      const open = !pop.classList.contains('zdc-open');
      if (open) {
        const zaDarkPop = document.getElementById('js-zadark-popup');
        if (zaDarkPop) zaDarkPop.removeAttribute('data-visible');
        document.getElementById('div_Main_TabZaDark')?.classList.remove('selected');
      }
      pop.classList.toggle('zdc-open', open);
      if (open) {
        refreshBackupFolderLabel();
        if (document.getElementById('zdc-pane-zadark')?.classList.contains('is-active')) {
          syncZaDarkUiState();
        }
        positionPopover(pop, tab);
      }
      tab.classList.toggle('selected', open);
    });

    return true;
  }

  let lastSentWindowTheme = '';

  function syncNativeWindowTheme() {
    const raw = (document.documentElement.getAttribute('data-zadark-theme') || '').trim().toLowerCase();
    const theme = raw === 'light' || raw === 'dark' ? raw : '';
    if (!theme) return;
    const bg = theme === 'dark' ? '#22262b' : '#ffffff';
    document.documentElement.style.backgroundColor = bg;
    if (document.body) {
      document.body.style.backgroundColor = bg;
    }
    if (theme !== lastSentWindowTheme) {
      lastSentWindowTheme = theme;
      sendToMain('set-window-theme', { theme });
    }
  }

  function init() {
    installNotificationProxy();
    initNotificationWindowObserver();
    if (location.pathname.includes('znotification')) return;

    syncNativeWindowTheme();
    const themeObs = new MutationObserver(syncNativeWindowTheme);
    themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-zadark-theme'] });

    loadLocalRecallCache();
    mountSidebarTab();
    setTimeout(() => {
      if (!backupFolderChecked) refreshBackupFolderLabel();
    }, 2500);
    window.addEventListener('beforeunload', () => {
      flushMainRecallSave();
    });
    installBackgroundMessageHook();
    if (totalHookedReceiveTargets < 3) {
      let hookRetries = 0;
      const hookTimer = setInterval(() => {
        hookRetries++;
        installBackgroundMessageHook();
        if (totalHookedReceiveTargets >= 3 || hookRetries >= 15) clearInterval(hookTimer);
      }, 2000);
    }
    document.addEventListener('@ZaDark:CONV_ID_CHANGE', () => {
      scheduleAutoBackup();
      const convId = document.body ? document.body.getAttribute('data-current-conv-id') || '' : '';
      ensureRecallHistoryLoaded(getConversationName(), convId);
      scheduleRecallScan();
      scheduleConvMetaSync();
    });
    const isRecallBoxNode = (node) => node && node.nodeType === 1 &&
      (node.id === 'zdc-img-viewer-backdrop' ||
        node.classList?.contains('zdc-recalled-box') ||
        Boolean(node.closest?.('.zdc-recalled-box, #zdc-img-viewer-backdrop')));
    const obs = new MutationObserver((mutations) => {
      const onlyRecallUi = mutations.length > 0 && mutations.every(m => {
        if (isRecallBoxNode(m.target)) return true;
        const nodes = [...m.addedNodes, ...m.removedNodes];
        return nodes.length > 0 && nodes.every(isRecallBoxNode);
      });
      if (onlyRecallUi) return;
      if (!document.getElementById('div_Main_TabZaDarkCustom')) {
        mountSidebarTab();
      }
      scheduleAutoBackup();
      scheduleRecallScan();
      scheduleConvMetaSync();
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
    document.addEventListener('scroll', (event) => {
      const target = event.target;
      if (target && target.nodeType === 1 &&
          (target.id === 'conversationListId' || target.querySelector?.('.msg-item, .conv-item'))) {
        scheduleConvMetaSync();
      }
    }, true);
    setInterval(runAutoBackupCycle, 15000);
    scheduleAutoBackup();
    scheduleRecallScan();
    scheduleConvMetaSync();
  }

  let convMetaSyncTimer = null;
  let lastConvMetaDigest = '';

  function findReactFiber(el) {
    if (!el) return null;
    const key = Object.keys(el).find(
      k => k.startsWith('__reactInternalInstance') || k.startsWith('__reactFiber')
    );
    return key ? el[key] : null;
  }

  function extractConvLabelFromElement(row) {
    const labelEl = row.querySelector('.conv__label');
    if (!labelEl) return { label: '', labelColor: '' };
    let labelColor = '';
    try {
      labelColor = labelEl.style?.color || getComputedStyle(labelEl).color || '';
    } catch (_) {}

    let label = labelEl.getAttribute('title') || labelEl.getAttribute('aria-label') || '';
    if (!label) {
      let node = findReactFiber(labelEl);
      for (let i = 0; i < 8 && node; i++) {
        const props = node.memoizedProps || node.pendingProps;
        if (props) {
          if (typeof props.title === 'string' && props.title.trim()) {
            label = props.title.trim();
            break;
          }
          if (props.label && typeof props.label.text === 'string' && props.label.text.trim()) {
            label = props.label.text.trim();
            break;
          }
        }
        node = node.return;
      }
    }
    return { label: label.trim(), labelColor: labelColor.trim() };
  }

  function extractConvFiberMeta(row) {
    let node = findReactFiber(row);
    const out = { convId: '', label: '', labelColor: '', hasLabelField: false, isGroup: null, isCommunity: false, isStranger: false };
    for (let i = 0; i < 12 && node; i++) {
      const props = node.memoizedProps || node.pendingProps;
      if (props && typeof props === 'object') {
        if (!out.convId) {
          const cid = props.id || props.convId || props.userId || props.conversation?.userId || props.target?.userId || node.key;
          if (typeof cid === 'string' && cid.trim() && !cid.startsWith('.')) out.convId = cid.trim();
        }
        if (out.isGroup === null) {
          if (typeof props.isGroup === 'boolean') out.isGroup = props.isGroup;
          else if (typeof props.conversation?.isGroup === 'boolean') out.isGroup = props.conversation.isGroup;
        }
        if (
          props.isCommunity === true ||
          props.conversation?.isCommunity === true ||
          props.cscType === 'community' ||
          props.conversation?.cscType === 'community' ||
          props.groupType === 2 ||
          props.conversation?.groupType === 2
        ) {
          out.isCommunity = true;
        }
        if (
          props.isStranger === true ||
          props.conversation?.isStranger === true ||
          props.type === 'stranger' ||
          props.conversation?.type === 'stranger' ||
          props.isFr === 0 ||
          props.friendInfo?.isFr === 0 ||
          props.conversation?.isFr === 0
        ) {
          out.isStranger = true;
        }
        if (
          Object.prototype.hasOwnProperty.call(props, 'label') ||
          Object.prototype.hasOwnProperty.call(props, 'labelId') ||
          Object.prototype.hasOwnProperty.call(props, 'labels')
        ) {
          out.hasLabelField = true;
        }
        if (!out.label && props.label && typeof props.label === 'object' && typeof props.label.text === 'string') {
          out.label = props.label.text.trim();
        }
      }
      node = node.return;
    }
    return out;
  }

  const capturedAvatarThumbCache = new Map();
  function captureAvatarThumbnail(img) {
    if (!img || !img.complete || !(img.naturalWidth > 0)) return '';
    const src = img.currentSrc || img.src || '';
    if (!src || /zalo-avatar|emoji|sticker|zadark-reaction/i.test(src)) return '';
    if (/^data:image\/(?:png|jpeg|jpg|gif|webp);base64,/i.test(src)) return src;
    if (capturedAvatarThumbCache.has(src)) {
      return capturedAvatarThumbCache.get(src);
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = 40;
      canvas.height = 40;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, 40, 40);
      const dataUrl = canvas.toDataURL('image/png');
      if (/^data:image\/png;base64,/i.test(dataUrl)) {
        capturedAvatarThumbCache.set(src, dataUrl);
        if (capturedAvatarThumbCache.size > 200) {
          const oldest = capturedAvatarThumbCache.keys().next().value;
          if (oldest !== undefined) capturedAvatarThumbCache.delete(oldest);
        }
        return dataUrl;
      }
      return '';
    } catch (_) {
      return '';
    }
  }

  function collectConversationMetadata() {
    const items = [];
    const seen = new Set();
    const rows = document.querySelectorAll('.msg-item, .conv-item');
    rows.forEach((row) => {
      const container = row.closest('[anim-data-id], [data-id]') || row;
      const titleWrap = row.querySelector('.conv-item-title__name');
      const nameNode = titleWrap?.querySelector('.truncate') || titleWrap;
      const name = nameNode ? nameNode.textContent.replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim() : '';
      if (!name) return;

      const fiberMeta = extractConvFiberMeta(row);
      const convId =
        container.getAttribute('anim-data-id') ||
        fiberMeta.convId ||
        (container.getAttribute('data-id') || '').replace(/^div_Conv_/, '');
      if (!convId && seen.has(name)) return;

      const domLabel = extractConvLabelFromElement(row);
      const label = domLabel.label || fiberMeta.label || '';
      const labelColor = domLabel.labelColor || '';

      const isGroupById = Boolean(convId && convId.startsWith('g'));
      const isGroup = fiberMeta.isGroup !== null ? fiberMeta.isGroup : isGroupById;
      const communityIconEl = titleWrap?.querySelector('[class*="community" i], [data-id*="community" i], [title*="cộng đồng" i], [title*="community" i], img[src*="community" i]');
      const hasCommunityDomIcon = Boolean(communityIconEl);
      const isStrangerDom = convId === 'stranger_box' || Boolean(row.querySelector('[data-id*="stranger" i], [class*="stranger" i], [title*="người lạ" i]'));

      let category = 'Cá nhân';
      if (isGroup && (fiberMeta.isCommunity || hasCommunityDomIcon)) {
        category = 'Cộng đồng';
      } else if (isGroup) {
        category = 'Nhóm';
      } else if (fiberMeta.isStranger || isStrangerDom) {
        category = 'Người lạ';
      }

      const avatarImgs = Array.from(row.querySelectorAll('.conv-item__avatar img[src], .zavatar img[src]'));
      const avatarImg = avatarImgs.find(img => {
        const w = img.naturalWidth || img.width || 0;
        return w === 0 || w >= 24;
      }) || avatarImgs[0];
      const avatarUrl = avatarImg ? (avatarImg.currentSrc || avatarImg.src || '') : '';
      const avatarDataUrl = avatarImg ? captureAvatarThumbnail(avatarImg) : '';

      const dedupeKey = convId || name;
      if (seen.has(dedupeKey)) return;
      seen.add(dedupeKey);
      items.push({
        convId,
        name,
        label,
        labelColor,
        ...( !label && fiberMeta.hasLabelField ? { labelCleared: true } : {} ),
        category,
        avatarUrl,
        avatarDataUrl,
        updatedAt: Date.now()
      });
    });

    const curConvId = document.body ? document.body.getAttribute('data-current-conv-id') || '' : '';
    const curName = getConversationName().replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
    if (curName && curName !== 'zalo-chat' && !seen.has(curConvId || curName)) {
      const headerEl = document.getElementById('header');
      let headerSubText = '';
      if (headerEl) {
        const subEl = headerEl.querySelector('.header-subtitle, .header-title-subtitle, .main-title-sub, [class*="subtitle" i]');
        if (subEl) {
          headerSubText = subEl.textContent.replace(/\u00A0/g, ' ');
        } else {
          headerSubText = headerEl.textContent.replace(/\u00A0/g, ' ').replace(curName, '');
        }
      }
      let headerCategory = 'Cá nhân';
      if (/\b(?:Cộng đồng|Community)\b/i.test(headerSubText)) {
        headerCategory = 'Cộng đồng';
      } else if (/\b(?:Người lạ|Stranger)\b/i.test(headerSubText)) {
        headerCategory = 'Người lạ';
      } else if (curConvId.startsWith('g') || /\b(?:thành viên|members?)\b/i.test(headerSubText)) {
        headerCategory = 'Nhóm';
      }
      const headerImg = document.querySelector('#header .zavatar img[src], #header img[src]');
      const headerAvatarUrl = headerImg ? (headerImg.currentSrc || headerImg.src || '') : '';
      const headerAvatarDataUrl = headerImg ? captureAvatarThumbnail(headerImg) : '';
      items.push({
        convId: curConvId,
        name: curName,
        category: headerCategory,
        avatarUrl: headerAvatarUrl,
        avatarDataUrl: headerAvatarDataUrl,
        updatedAt: Date.now()
      });
    }

    return items;
  }

  function syncConversationMetadata() {
    const items = collectConversationMetadata();
    if (!items.length) return;
    const digest = items
      .map(i => `${i.convId}|${i.name}|${i.label}|${i.labelColor}|${i.category}|${Boolean(i.avatarDataUrl)}|${i.avatarUrl}`)
      .join('\n');
    if (digest === lastConvMetaDigest) return;
    lastConvMetaDigest = digest;
    sendToMain('save-conv-meta', { items }).catch(() => {});
  }

  function scheduleConvMetaSync() {
    clearTimeout(convMetaSyncTimer);
    convMetaSyncTimer = setTimeout(() => {
      if (document.hidden) return;
      syncConversationMetadata();
    }, 10000);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
