'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setTimeout: wait } = require('node:timers/promises');
const { archiveId, commit } = require('./auto-archive');
const { readMessagesArchive } = require('./payload/zadark-custom-main');

const validId = id => typeof id === 'string' && /^[a-z0-9_-]{1,128}$/i.test(id);
const PAGE = 10;
const MAX_PAGES = 10;

async function getBytes(request, url, headers, maxBytes) {
  const response = await request(url, {
    headers, redirect: 'error', signal: AbortSignal.timeout(15000)
  });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel();
    throw Error('Không đọc được phản hồi hoặc vượt giới hạn dung lượng.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw Error('Vượt giới hạn dung lượng.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

async function getPhoto(request, value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || !url.hostname.endsWith('.zdn.vn') ||
      url.username || url.password || url.port) throw Error('Nguồn ảnh không được hỗ trợ.');
  // The OA token must never be sent to the media host.
  const data = await getBytes(request, url, {}, 25 * 1024 * 1024);
  const signature = data.subarray(0,8).toString('hex');
  const ext = signature === '89504e470d0a1a0a' ? '.png' : signature.startsWith('ffd8ff') ? '.jpg' : '';
  if (!ext) throw Error('Ảnh không phải JPEG/PNG.');
  return {data,ext};
}

async function connect({ token, root, request = fetch }) {
  if (!token || !fs.statSync(root).isDirectory()) throw Error('Thiếu quyền hoặc kho đích.');
  async function api(route, params) {
    const url = new URL(route, 'https://openapi.zalo.me');
    if (params) url.search = new URLSearchParams(params);
    const json = await getBytes(request, url, {access_token:token}, 4 * 1024 * 1024);
    const body = JSON.parse(json.toString('utf8'));
    if (body.error !== 0) throw Error('Zalo từ chối yêu cầu. Kiểm tra quyền và hạn mức.');
    return body.data;
  }
  const profile = await api('/v2.0/oa/getoa');
  const oaId = profile.oaid ?? profile.oa_id;
  if (!validId(oaId)) throw Error('Không xác minh được mã OA.');

  // Only stop at a known page after a complete, error-free pass in this session.
  const caughtUp = new Set();
  async function sync(group) {
    if (!validId(group)) throw Error('Mã nhóm không hợp lệ.');
    const namespace = ['oa',oaId,group];
    const dir = path.join(root,archiveId(namespace),'messages');
    const archive = readMessagesArchive(dir);
    if (fs.existsSync(path.join(dir,'messages.json')) &&
        (!archive || archive.conversationId !== archiveId(namespace))) throw Error('Kho lỗi, giữ nguyên.');
    const canStopEarly = caughtUp.delete(group);
    const known = new Set((archive?.messages || []).map(row => row.id));
    const stats = { saved:0, photos:0, skipped:0, failed:0, capped:false };
    const seen = new Set();
    let offset = 0;
    for (let page = 0; page < MAX_PAGES; page++) {
      const data = await api('/v3.0/oa/group/conversation',{group_id:group,offset,count:PAGE});
      if (!Array.isArray(data)) throw Error('Sai cấu trúc dữ liệu nhóm.');
      if (!data.length) break;
      let allKnown = true;
      for (const item of data) {
        if (!item || item.group_id !== group || !validId(item.message_id) ||
            ![0,1].includes(item.src) || !Number.isSafeInteger(item.time) ||
            item.time < 1000000000000 || item.time > Date.now()+300000 ||
            (item.src === 0 && String(item.from_id) !== oaId)) {
          stats.failed++;
          allKnown = false;
          continue;
        }
        const id = item.message_id;
        if (seen.has(id) || known.has(id)) continue;
        seen.add(id);
        allKnown = false;
        const photo = item.type === 'photo';
        if (!photo && !['text','link'].includes(item.type)) { stats.skipped++; continue; }
        const content = photo ? item.description || '[Ảnh]' : item.message;
        if (typeof content !== 'string' || !content.trim()) { stats.skipped++; continue; }
        const row = {
          id, content, timestamp:item.time, source:'oa', fromMe:item.src === 0,
          sender:item.src === 0 ? 'OA' : String(item.from_display_name || 'Thành viên'),
          type:photo ? 'image' : item.type
        };
        let tmp;
        try {
          if (photo) {
            const {data:bytes,ext} = await getPhoto(request,item.url);
            tmp = path.join(root,'.gmf-' + randomUUID() + ext);
            fs.writeFileSync(tmp,bytes,{flag:'wx',mode:0o600});
          }
          if (commit(root,archive?.conversation || 'GMF ' + group,namespace,row,tmp)) {
            stats.saved++;
            if (photo) stats.photos++;
          }
        } catch (_) { stats.failed++; }
        finally { if (tmp && fs.existsSync(tmp)) fs.unlinkSync(tmp); }
      }
      offset += data.length;
      if (data.length < PAGE || (canStopEarly && allKnown)) break;
      if (page === MAX_PAGES-1) stats.capped = true;
    }
    if (!stats.failed && !stats.capped) caughtUp.add(group);
    return stats;
  }
  return {oaId,sync};
}

async function main() {
  const token = fs.readFileSync(0,'utf8').trim();
  const root = process.argv[2];
  const groups = [...new Set((process.argv[3] || '').split(',').map(s=>s.trim()))];
  if (!root || !token || !groups.every(validId)) throw Error('Thiếu cấu hình.');
  const client = await connect({token,root});
  console.log('Đã xác minh OA %s. Ctrl+C để dừng.',client.oaId);
  for (;;) {
    for (const group of groups) {
      const r = await client.sync(group);
      console.log('%s | Nhóm %s | Mới %d (ảnh %d) | Bỏ qua %d | Lỗi %d%s',
        new Date().toLocaleString('vi-VN'),group,r.saved,r.photos,r.skipped,r.failed,
        r.capped ? ' | Chạm giới hạn đọc, lịch sử có thể thiếu' : '');
    }
    await wait(60000);
  }
}
if (require.main === module) main().catch(() => {
  console.error('Đã dừng đồng bộ GMF. Kiểm tra quyền OA, hạn token, mạng, mã nhóm và kho dữ liệu.');
  process.exitCode=1;
});
module.exports = {connect};
