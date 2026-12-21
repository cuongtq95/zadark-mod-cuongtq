'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const BLOCK_SIZE = 4 * 1024 * 1024;
const COPY_BUF_SIZE = 4 * 1024 * 1024;

function readAsarHeader(fd) {
  const pre = Buffer.alloc(16);
  let total = 0;
  while (total < 16) {
    const n = fs.readSync(fd, pre, total, 16 - total, total);
    if (n === 0) throw new Error('ASAR header không hợp lệ (file quá ngắn).');
    total += n;
  }

  const u0 = pre.readUInt32LE(0);
  const u1 = pre.readUInt32LE(4);
  const u2 = pre.readUInt32LE(8);
  const jsonLen = pre.readUInt32LE(12);
  if (u0 !== 4 || jsonLen === 0 || u1 < 8 + jsonLen || u2 < 4 + jsonLen) {
    throw new Error('ASAR header Pickle không hợp lệ.');
  }

  const jsonBuf = Buffer.alloc(jsonLen);
  let readJson = 0;
  while (readJson < jsonLen) {
    const n = fs.readSync(fd, jsonBuf, readJson, jsonLen - readJson, 16 + readJson);
    if (n === 0) throw new Error('Không đọc đủ JSON header của ASAR.');
    readJson += n;
  }

  const tree = JSON.parse(jsonBuf.toString('utf8'));
  const dataOffset = 8 + u1;
  return { tree, dataOffset };
}

function getEntry(tree, posixPath) {
  const parts = posixPath.split('/').filter(Boolean);
  let cur = tree;
  for (const part of parts) {
    if (!cur || !cur.files || !Object.prototype.hasOwnProperty.call(cur.files, part)) {
      return null;
    }
    cur = cur.files[part];
  }
  return cur;
}

function readEntryBuffer(fd, dataOffset, entry) {
  if (!entry || entry.unpacked || entry.link !== undefined || entry.offset === undefined) {
    return null;
  }
  const size = Number(entry.size);
  const offset = Number(entry.offset);
  const buf = Buffer.alloc(size);
  let pos = 0;
  while (pos < size) {
    const n = fs.readSync(fd, buf, pos, size - pos, dataOffset + offset + pos);
    if (n === 0) throw new Error('Đọc dữ liệu tệp trong ASAR bị thiếu byte.');
    pos += n;
  }
  return buf;
}

function computeIntegrity(buf) {
  const fullHash = crypto.createHash('sha256').update(buf).digest('hex');
  const blocks = [];
  if (buf.length === 0) {
    blocks.push(fullHash);
  } else {
    for (let off = 0; off < buf.length; off += BLOCK_SIZE) {
      const end = Math.min(off + BLOCK_SIZE, buf.length);
      blocks.push(crypto.createHash('sha256').update(buf.subarray(off, end)).digest('hex'));
    }
  }
  return {
    algorithm: 'SHA256',
    hash: fullHash,
    blockSize: BLOCK_SIZE,
    blocks
  };
}

function toAsciiJson(obj) {
  return JSON.stringify(obj).replace(/[\u007f-\uffff]/g, ch => {
    return '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0');
  });
}

function cmdInspect(asarPath) {
  const fd = fs.openSync(asarPath, 'r');
  try {
    const { tree, dataOffset } = readAsarHeader(fd);
    const readText = rel => {
      const buf = readEntryBuffer(fd, dataOffset, getEntry(tree, rel));
      return buf ? buf.toString('utf8') : null;
    };

    const customHashes = {};
    const customFiles = [
      'zadark-compact-preload.js',
      'zadark-custom-main.js',
      'zadark-custom.css',
      'zadark-custom.js',
      'zadark-work-export.js'
    ];
    for (const file of customFiles) {
      const rel = `pc-dist/zadark-custom/${file}`;
      const buf = readEntryBuffer(fd, dataOffset, getEntry(tree, rel));
      customHashes[rel] = buf ? crypto.createHash('sha256').update(buf).digest('base64') : null;
    }

    const result = {
      packageJson: readText('package.json'),
      bootstrapJs: readText('bootstrap.js'),
      indexHtml: readText('pc-dist/index.html'),
      popupViewerHtml: readText('pc-dist/popup-viewer.html'),
      znotificationHtml: readText('pc-dist/znotification.html'),
      hasZadarkMain: Boolean(readEntryBuffer(fd, dataOffset, getEntry(tree, 'pc-dist/zadark/js/zadark-main.min.js'))),
      hasCustomDir: Boolean(getEntry(tree, 'pc-dist/zadark-custom')),
      customHashes
    };
    process.stdout.write(toAsciiJson(result));
  } finally {
    fs.closeSync(fd);
  }
}

function ensureAndSetFile(tree, posixPath, replacementBuf) {
  const parts = posixPath.split('/').filter(Boolean);
  if (parts.length === 0) throw new Error(`Đường dẫn không hợp lệ: ${posixPath}`);
  let cur = tree;
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i];
    if (!cur.files) cur.files = {};
    if (!Object.prototype.hasOwnProperty.call(cur.files, seg)) {
      cur.files[seg] = { files: {} };
    }
    cur = cur.files[seg];
    if (!cur.files) throw new Error(`Nút cha không phải thư mục tại: ${parts.slice(0, i + 1).join('/')}`);
  }
  const leaf = parts[parts.length - 1];
  if (!cur.files) cur.files = {};
  const prev = Object.prototype.hasOwnProperty.call(cur.files, leaf) ? cur.files[leaf] : {};
  const nextEntry = {};
  if (prev && prev.executable) nextEntry.executable = true;
  nextEntry.size = replacementBuf.length;
  nextEntry.offset = '0';
  nextEntry.integrity = computeIntegrity(replacementBuf);
  cur.files[leaf] = nextEntry;
}

function removeEntry(tree, posixPath) {
  const parts = posixPath.split('/').filter(Boolean);
  if (parts.length === 0) return false;
  let cur = tree;
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i];
    if (!cur || !cur.files || !Object.prototype.hasOwnProperty.call(cur.files, seg)) {
      return false;
    }
    cur = cur.files[seg];
  }
  const leaf = parts[parts.length - 1];
  if (cur && cur.files && Object.prototype.hasOwnProperty.call(cur.files, leaf)) {
    delete cur.files[leaf];
    return true;
  }
  return false;
}

function writeAllSync(fd, buf, position) {
  let written = 0;
  while (written < buf.length) {
    const n = fs.writeSync(fd, buf, written, buf.length - written, position + written);
    if (n === 0) throw new Error('Không thể ghi đủ byte vào tệp ASAR đích.');
    written += n;
  }
}

function readExactSync(fd, buf, offset, length, position) {
  let total = 0;
  while (total < length) {
    const n = fs.readSync(fd, buf, offset + total, length - total, position + total);
    if (n === 0) throw new Error('Không thể đọc đủ byte từ tệp ASAR nguồn.');
    total += n;
  }
}

function cmdPatch(srcAsarPath, dstAsarPath, manifestJsonPath, emitProgress = false) {
  let lastReportedPct = -1;
  const reportProgress = (pct, stage) => {
    if (!emitProgress) return;
    const clamped = Math.max(0, Math.min(100, Math.round(pct)));
    if (clamped === lastReportedPct && clamped !== 100) return;
    lastReportedPct = clamped;
    process.stdout.write(`PROGRESS:${clamped}:${stage}\n`);
  };

  const manifestRaw = fs.readFileSync(manifestJsonPath, 'utf8').replace(/^\uFEFF/, '');
  const manifest = JSON.parse(manifestRaw);

  const replacements = new Map();
  const removals = new Set();
  for (const [relPath, diskPath] of Object.entries(manifest)) {
    const normRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (diskPath === null) {
      removals.add(normRel);
    } else {
      const buf = fs.readFileSync(diskPath);
      replacements.set(normRel, {
        buf,
        sha256: crypto.createHash('sha256').update(buf).digest('hex')
      });
    }
  }

  const srcFd = fs.openSync(srcAsarPath, 'r');
  try {
    const { tree: origTree, dataOffset: oldDataOffset } = readAsarHeader(srcFd);
    reportProgress(0, 'Đang đọc cấu trúc app.asar...');
    const newTree = JSON.parse(JSON.stringify(origTree));

    for (const relPath of removals) {
      removeEntry(newTree, relPath);
    }
    for (const [relPath, info] of replacements.entries()) {
      ensureAndSetFile(newTree, relPath, info.buf);
    }

    let nextOffset = 0;
    const ops = [];

    function walk(node, prefix) {
      if (!node.files) return;
      for (const name of Object.keys(node.files)) {
        const child = node.files[name];
        const rel = prefix ? `${prefix}/${name}` : name;
        if (child.files) {
          walk(child, rel);
        } else {
          if (child.unpacked || child.link !== undefined) {
            continue;
          }
          const rep = replacements.get(rel);
          if (rep) {
            child.offset = String(nextOffset);
            child.size = rep.buf.length;
            ops.push({ type: 'buf', buf: rep.buf });
            nextOffset += rep.buf.length;
          } else {
            const oldOff = Number(child.offset);
            const size = Number(child.size);
            child.offset = String(nextOffset);
            if (size > 0) {
              const last = ops.length > 0 ? ops[ops.length - 1] : null;
              if (last && last.type === 'copy' && last.oldOffset + last.size === oldOff) {
                last.size += size;
              } else {
                ops.push({ type: 'copy', oldOffset: oldOff, size });
              }
            }
            nextOffset += size;
          }
        }
      }
    }

    walk(newTree, '');

    const jsonBuf = Buffer.from(JSON.stringify(newTree), 'utf8');
    const padLen = (4 - (jsonBuf.length % 4)) % 4;
    const u0 = 4;
    const u1 = 8 + jsonBuf.length + padLen;
    const u2 = 4 + jsonBuf.length + padLen;
    const newDataOffset = 8 + u1;

    const headerPre = Buffer.alloc(16);
    headerPre.writeUInt32LE(u0, 0);
    headerPre.writeUInt32LE(u1, 4);
    headerPre.writeUInt32LE(u2, 8);
    headerPre.writeUInt32LE(jsonBuf.length, 12);

    const expectedTotal = newDataOffset + nextOffset;
    fs.mkdirSync(path.dirname(dstAsarPath), { recursive: true });
    const dstFd = fs.openSync(dstAsarPath, 'w+');
    try {
      let writePos = 0;
      writeAllSync(dstFd, headerPre, writePos);
      writePos += headerPre.length;
      writeAllSync(dstFd, jsonBuf, writePos);
      writePos += jsonBuf.length;
      if (padLen > 0) {
        writeAllSync(dstFd, Buffer.alloc(padLen, 0), writePos);
        writePos += padLen;
      }

      if (writePos !== newDataOffset) {
        throw new Error(`Sai lệch newDataOffset: ${writePos} != ${newDataOffset}`);
      }
      reportProgress(Math.min(92, Math.floor((writePos / Math.max(1, expectedTotal)) * 92)), 'Đang đóng gói app.asar...');

      const copyBuf = Buffer.allocUnsafe(COPY_BUF_SIZE);
      for (const op of ops) {
        if (op.type === 'buf') {
          writeAllSync(dstFd, op.buf, writePos);
          writePos += op.buf.length;
          reportProgress(Math.min(92, Math.floor((writePos / Math.max(1, expectedTotal)) * 92)), 'Đang đóng gói app.asar...');
        } else {
          let remaining = op.size;
          let srcPos = oldDataOffset + op.oldOffset;
          while (remaining > 0) {
            const chunk = Math.min(remaining, COPY_BUF_SIZE);
            readExactSync(srcFd, copyBuf, 0, chunk, srcPos);
            writeAllSync(dstFd, copyBuf.subarray(0, chunk), writePos);
            srcPos += chunk;
            writePos += chunk;
            remaining -= chunk;
            reportProgress(Math.min(92, Math.floor((writePos / Math.max(1, expectedTotal)) * 92)), 'Đang đóng gói app.asar...');
          }
        }
      }

      const stat = fs.fstatSync(dstFd);
      if (stat.size !== expectedTotal) {
        throw new Error(`Kích thước tệp ASAR sau ghi không khớp: ${stat.size} != ${expectedTotal}`);
      }

      reportProgress(95, 'Đang kiểm chứng toàn vẹn app.asar...');
      // Self-verify written ASAR header and replaced file hashes
      const verifyHeader = readAsarHeader(dstFd);
      for (const [relPath, info] of replacements.entries()) {
        const entry = getEntry(verifyHeader.tree, relPath);
        const actualBuf = readEntryBuffer(dstFd, verifyHeader.dataOffset, entry);
        if (!actualBuf) {
          throw new Error(`Không tìm thấy tệp sau khi đóng gói ASAR: ${relPath}`);
        }
        const actualHash = crypto.createHash('sha256').update(actualBuf).digest('hex');
        if (actualHash !== info.sha256) {
          throw new Error(`Hash không khớp sau khi đóng gói ASAR: ${relPath}`);
        }
      }
      for (const relPath of removals) {
        if (getEntry(verifyHeader.tree, relPath) !== null) {
          throw new Error(`Chưa gỡ được mục khỏi ASAR: ${relPath}`);
        }
      }
      reportProgress(100, 'Đóng gói app.asar hoàn tất');
    } finally {
      fs.closeSync(dstFd);
    }
  } finally {
    fs.closeSync(srcFd);
  }
}

function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];
  if (cmd === 'inspect' && args[1]) {
    cmdInspect(args[1]);
    return;
  }
  if (cmd === 'patch' && args[1] && args[2] && args[3]) {
    const emitProgress = args.includes('--progress');
    cmdPatch(args[1], args[2], args[3], emitProgress);
    return;
  }
  throw new Error('Cú pháp: node scripts/asar-patch.js <inspect|patch> ...');
}

main();
