'use strict';

// Standalone mode reads only the backup folder explicitly chosen by the user.
const fs = require('node:fs');
const path = require('node:path');
const { createInterface } = require('node:readline/promises');
const { readWorkSources, buildWorkExport } = require('./payload/zadark-work-export');
const { readMessagesArchive } = require('./payload/zadark-custom-main');

function inventoryFor(folder) {
  if (!folder || !fs.statSync(folder).isDirectory()) throw new Error('Cần chọn thư mục sao lưu.');
  const inventory = readWorkSources([{ directory: path.resolve(folder), key: 'active', label: 'Thư mục đã chọn' }], readMessagesArchive);
  if (inventory.failedRoots.length) throw new Error('Không đọc được thư mục sao lưu.');
  return inventory;
}

function selectSources(inventory, input) {
  const sources = inventory.sources;
  if (!sources.length) throw new Error('Không có hội thoại đọc được.');
  if (input === '*') return sources.map(row => row.id);
  const indices = input.split(',').map(item => item.trim());
  if (indices.some(n => !/^[1-9]\d*$/.test(n) || !sources[Number(n) - 1])) {
    throw new Error('Số thứ tự hội thoại không hợp lệ.');
  }
  return [...new Set(indices.map(n => sources[Number(n) - 1].id))];
}

function saveReview(inventory, selection, days, aliases, output) {
  const review = buildWorkExport(inventory, selectSources(inventory, selection), { days, aliases });
  const data = JSON.stringify(review, null, 2);
  // Exclusive creation never replaces a previous export or an archive.
  const fd = fs.openSync(output, 'wx', 0o600);
  try {
    fs.writeFileSync(fd, data, 'utf8');
    fs.fsyncSync(fd);
    if (fs.readFileSync(output, 'utf8') !== data) throw new Error('Gói xuất bị ghi thiếu.');
  } catch (error) {
    fs.closeSync(fd);
    fs.unlinkSync(output);
    throw error;
  }
  fs.closeSync(fd);
  return review.scope;
}

async function main(args) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async prompt => (await rl.question(prompt)).trim().replace(/^"(.*)"$/, '$1');
  try {
    console.log('RÀ VIỆC CUONGTQ  |  Ngoại tuyến • Chỉ dùng dữ liệu đã sao lưu');
    const folder = args[0] || await ask('Kéo thư mục ZaloBackup vào đây rồi nhấn Enter: ');
    const inventory = inventoryFor(folder);
    const { sources, unreadableSources } = inventory;
    console.log('Hội thoại đọc được: %d  |  Nguồn lỗi: %d', sources.length, unreadableSources.length);
    for (const [i, s] of sources.entries()) {
      const name = s.name.replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
      console.log('%d. %s  |  %s  |  %d tin  |  %s', i + 1, name, s.lastDay || 'chưa rõ ngày', s.count, s.id);
    }
    if (!sources.length) throw new Error('Chọn thư mục chứa các thư mục hội thoại có messages/messages.json.');
    const selection = args[1] || await ask('Chọn theo số (ví dụ 1,3) hoặc * để chọn tất cả: ');
    selectSources(inventory, selection);
    const days = Number(args[2] || await ask('Số ngày cần rà (7, 14, 30, 90) [7]: ') || 7);
    const aliases = args.length ? args[4] || '' : await ask('Tên của bạn trong các nhóm (có thể bỏ trống): ');
    const dest = args[3] || await ask('Thư mục lưu JSON trên máy: ');
    if (!dest || !fs.statSync(dest).isDirectory()) throw new Error('Hãy chọn một thư mục lưu có sẵn.');
    const file = path.resolve(dest, 'Ra-viec-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json');
    const scope = saveReview(inventory, selection, days, aliases, file);
    console.log('Đã xuất %d tin từ %d hội thoại.\n%s', scope.totalMessages, scope.availableConversations, file);
    if (!scope.totalMessages) console.log('Không có tin xác định được ngày trong kỳ đã chọn.');
  } finally {
    rl.close();
  }
}

if (require.main === module) main(process.argv.slice(2)).catch(error => {
  console.error('Không thể xuất. %s', error.message);
  process.exitCode = 1;
});
module.exports = { inventoryFor, selectSources, saveReview };
