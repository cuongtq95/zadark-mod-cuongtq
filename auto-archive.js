'use strict';

// Local, foreground-only inbox. OA files must come from an authenticated upstream.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { createInterface } = require('node:readline/promises');
const { readMessagesArchive } = require('./payload/zadark-custom-main');

const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const mediaPattern = /\.(?:png|jpe?g|mp4)$/i;
function regular(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) throw Error('Không phải tệp độc lập');
  return stat;
}
function folder(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir);
  if (!fs.lstatSync(dir).isDirectory()) throw Error('Thư mục không hợp lệ');
  return dir;
}
function signature(stat) {
  return [stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
}
function fileHash(file) {
  const fd = fs.openSync(file, 'r');
  const hash = crypto.createHash('sha256');
  const buf = Buffer.alloc(1024 * 1024);
  try {
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null))) hash.update(buf.subarray(0, n));
    return hash.digest('hex').toUpperCase();
  } finally { fs.closeSync(fd); }
}
function checkComplete(fd, ext) {
  const size = fs.fstatSync(fd).size;
  const buf = Buffer.alloc(16);
  if (ext !== '.mp4') {
    const suffix = ext === '.png' ? '0000000049454e44ae426082' : 'ffd9';
    const n = suffix.length / 2;
    if (fs.readSync(fd,buf,0,n,size-n) !== n || buf.toString('hex',0,n) !== suffix) {
      throw Error('Ảnh chưa hoàn tất');
    }
    return;
  }
  // Wait until all declared top-level MP4 boxes are present.
  const boxes = new Set();
  let pos = 0;
  while (pos < size) {
    if (fs.readSync(fd,buf,0,8,pos) !== 8) throw Error('Video chưa hoàn tất');
    let length = buf.readUInt32BE(0);
    const type = buf.toString('ascii',4,8);
    if (length === 1) {
      if (fs.readSync(fd,buf,8,8,pos+8) !== 8) throw Error('Video thiếu dữ liệu');
      length = Number(buf.readBigUInt64BE(8));
      if (length < 16) throw Error('Video không hợp lệ');
    }
    if (length < 8 || length > size-pos) throw Error('Video thiếu dữ liệu');
    boxes.add(type);
    pos += length;
  }
  if (!boxes.has('moov') || !boxes.has('mdat')) throw Error('Video chưa hoàn tất');
}

function storeMedia(src, dir) {
  const before = signature(regular(src));
  const ext = path.extname(src).toLowerCase();
  const media = folder(path.join(dir, 'media'));
  const tmp = path.join(media, crypto.randomUUID() + '.tmp');
  fs.copyFileSync(src, tmp, fs.constants.COPYFILE_EXCL);
  try {
    const fd = fs.openSync(tmp, 'r');
    const header = Buffer.alloc(12);
    try {
      if (fs.readSync(fd, header) !== 12) throw Error('Tệp chưa đủ dữ liệu');
      checkComplete(fd, ext);
    }
    finally { fs.closeSync(fd); }
    const hex = header.toString('hex');
    const valid = ext === '.png' ? hex.startsWith('89504e470d0a1a0a') :
      ext === '.mp4' ? header.toString('ascii', 4, 8) === 'ftyp' : hex.startsWith('ffd8ff');
    if (!valid) throw Error('Sai định dạng');
    const hash = fileHash(tmp);
    if (hash !== fileHash(src) || signature(regular(src)) !== before) throw Error('Nguồn đang thay đổi');
    const key = hash + ext;
    const dst = path.join(media, key);
    if (fs.existsSync(dst)) {
      regular(dst);
      if (fileHash(dst) !== hash) throw Error('Bản sao hỏng');
    } else fs.renameSync(tmp, dst);
    return key;
  } finally { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}

function parseEvent(file) {
  if (regular(file).size > 1024 * 1024) throw Error('Sự kiện quá lớn');
  const e = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const validId = s => typeof s === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(s);
  if (e.schema !== 'cuongtq.oa.v1' || ![e.oaId,e.groupId,e.messageId].every(validId) ||
      !['in','out'].includes(e.direction) || !Number.isSafeInteger(e.timestamp) ||
      e.timestamp < 1000000000000 || e.timestamp > Date.now() + 300000 ||
      typeof e.groupName !== 'string' || !e.groupName.trim() ||
      (e.text != null && typeof e.text !== 'string') || (!e.text?.trim() && !e.attachment) ||
      (e.attachment != null && (typeof e.attachment !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,140}\.(?:png|jpe?g|mp4)$/i.test(e.attachment)))) {
    throw Error('Sai định dạng sự kiện');
  }
  return e;
}

function archiveId(namespace) {
  return 'auto-' + digest(JSON.stringify(namespace)).slice(0,32);
}

function commit(root, name, namespace, row, file) {
  const id = archiveId(namespace);
  const parent = folder(path.join(root, id));
  const dir = folder(path.join(parent, 'messages'));
  const lock = path.join(dir, 'write.lock');
  const fd = fs.openSync(lock, 'wx');
  const dest = path.join(dir, 'messages.json');
  const tmp = path.join(dir, crypto.randomUUID() + '.tmp');
  try {
    let archive = { conversationId: id, conversation: name, messages: [] };
    if (fs.existsSync(dest)) {
      regular(dest);
      archive = readMessagesArchive(dir);
      if (!archive || archive.conversationId !== id) throw Error('Lịch sử không hợp lệ');
    }
    const old = archive.messages.find(m => m.id === row.id);
    if (old) {
      if (old.content !== row.content || old.fromMe !== row.fromMe || old.timestamp !== row.timestamp ||
          old.attachment !== row.attachment) throw Error('Xung đột mã tin');
      return false;
    }
    if (file) row.mediaKey = storeMedia(file, dir);
    archive.messages.push({ ...row, savedAt: new Date().toISOString() });
    archive.count = archive.messages.length;
    archive.updatedAt = new Date().toISOString();
    const json = JSON.stringify(archive);
    fs.writeFileSync(tmp, json, { flag: 'wx', flush: true });
    if (fs.readFileSync(tmp, 'utf8') !== json) throw Error('Ghi thiếu dữ liệu');
    fs.renameSync(tmp, dest);
    return true;
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}

function createInbox(mode, input, output, stableMs = 0) {
  if (!['media','oa'].includes(mode)) throw Error('Chọn media hoặc oa');
  const src = fs.realpathSync(input);
  const root = fs.realpathSync(output);
  if (!fs.statSync(src).isDirectory() || !fs.statSync(root).isDirectory() ||
      [path.relative(src,root), path.relative(root,src)].some(s => !s || (!path.isAbsolute(s) && !s.startsWith('..' + path.sep)))) {
    throw Error('Cần hai thư mục riêng biệt, không lồng nhau');
  }
  const known = new Map();
  const pending = new Map();
  function scan(initial = false) {
    const result = { saved: 0, failed: 0, pending: 0 };
    const listed = new Set();
    for (const entry of fs.readdirSync(src, {withFileTypes:true})) {
      const name = entry.name;
      if (!entry.isFile() || !(mode === 'media' ? mediaPattern : /\.zdc\.json$/i).test(name)) continue;
      const file = path.join(src, name);
      listed.add(name);
      try {
        const sig = signature(regular(file));
        if (initial && mode === 'media') { known.set(name, sig); continue; }
        if (known.get(name) === sig) continue;
        const candidate = pending.get(name);
        if (candidate?.sig !== sig) {
          pending.set(name, {sig, since:performance.now()});
          result.pending++;
          continue;
        }
        if (performance.now() - candidate.since < stableMs) { result.pending++; continue; }
        let saved;
        if (mode === 'oa') {
          const e = parseEvent(file);
          const fromMe = e.direction === 'out';
          const media = e.attachment ? path.join(src,e.attachment) : null;
          saved = commit(root, e.groupName, ['oa', e.oaId, e.groupId], {
            id: e.messageId, source: 'oa', sender: fromMe ? 'OA' : String(e.sender || 'Thành viên'),
            fromMe, timestamp: e.timestamp, content: e.text?.trim() || e.attachment,
            type: !media ? 'text' : /\.mp4$/i.test(media) ? 'video' : 'image', attachment: e.attachment
          }, media);
        } else {
          saved = commit(root, 'Tệp tải về • chưa rõ hội thoại', ['media',src], {
            id: digest(JSON.stringify([name,sig])), source: 'folder', sender: 'Không rõ',
            timestamp: 0, content: name, type: /\.mp4$/i.test(name) ? 'video' : 'image'
          }, file);
        }
        if (saved) result.saved++;
        pending.delete(name);
        known.set(name, sig);
      } catch (_) { result.failed++; }
    }
    for (const map of [known,pending]) for (const key of map.keys()) if (!listed.has(key)) map.delete(key);
    return result;
  }
  scan(true);
  return () => scan();
}

// Coalesce write bursts. Keep polling for missed events and transient read failures.
function monitorMedia(input, output, onResult, onError, onFallback) {
  const stableMs = 250;
  const scan = createInbox('media',input,output,stableMs);
  let watcher, burst, settle, closed = false;
  const interval = setInterval(run,1000);
  function stop() {
    closed = true;
    clearInterval(interval);
    clearTimeout(burst);
    clearTimeout(settle);
    watcher?.close();
  }
  function run() {
    if (closed) return;
    try {
      const result = scan();
      onResult(result);
      if (!closed && result.pending && !settle) {
        settle = setTimeout(() => { settle = null; run(); }, stableMs + 10);
      }
    } catch (error) { stop(); onError(error); }
  }
  function fallback() {
    watcher?.close();
    if (!closed) onFallback();
  }
  try {
    watcher = fs.watch(input, (_,name) => {
      if (closed || burst || (name && !mediaPattern.test(name))) return;
      burst = setTimeout(() => { burst = null; run(); }, 25);
    });
    watcher.once('error',fallback);
  } catch (_) { fallback(); }
  run();
  return stop;
}

async function main() {
  const rl = createInterface({input:process.stdin,output:process.stdout});
  const ask = async prompt => (await rl.question(prompt)).trim().replace(/^"(.*)"$/, '');
  try {
    console.log('Lưu tự động • Chỉ dùng thư mục riêng có dữ liệu được phép lưu.');
    const mode = await ask('media = ảnh/video mới trong thư mục tải riêng | oa = nguồn OA đã xác thực: ');
    const src = await ask('Thư mục nguồn: ');
    const dst = await ask('Thư mục kho đích: ');
    if (!src || !dst) return;
    console.log('Nguồn: %s\nKho không mã hóa: %s', fs.realpathSync(src), fs.realpathSync(dst));
    if (await ask('Nhập LUU để bắt đầu. Ctrl+C để dừng: ') !== 'LUU') return;
    let errors = 0;
    function report(result) {
      if (result.saved || errors !== result.failed) {
        console.log('Đã thêm %d • lỗi chờ thử lại %d', result.saved, result.failed);
        errors = result.failed;
      }
    }
    function failed() { console.error('Mất kết nối thư mục. Đã dừng.'); process.exitCode=1; }
    if (mode === 'media') {
      monitorMedia(src,dst,report,failed,()=>console.warn('Không nhận được sự kiện thư mục. Vẫn quét mỗi giây.'));
    } else {
      const scan = createInbox(mode,src,dst);
      const timer = setInterval(() => {
        try { report(scan()); }
        catch (_) { clearInterval(timer); failed(); }
      },1000);
    }
    console.log('Đang chạy. Không tự tải tệp từ máy chủ Zalo. Giữ cửa sổ mở.');
  } finally { rl.close(); }
}
if (require.main === module) main().catch(e => {console.error(e.message);process.exitCode=1;});
module.exports = {createInbox, archiveId, commit, monitorMedia};
