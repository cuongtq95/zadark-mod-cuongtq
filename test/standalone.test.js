const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { saveMessagesBackup } = require('../payload/zadark-custom-main');
const { inventoryFor, selectSources, saveReview } = require('../ra-viec');

function setup(t) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'review-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const id of ['A', 'B']) {
    saveMessagesBackup('Shop', [{ id: '1', content: 'Order ' + id, timestamp: Date.now() }], root, id);
  }
  const bad = path.join(root, 'bad', 'messages');
  fs.mkdirSync(bad, { recursive: true });
  fs.writeFileSync(path.join(bad, 'messages.json'), '{');
  return root;
}

test('standalone review preserves duplicate names, references and unavailable count', t => {
  const root = setup(t);
  execFileSync(process.execPath, [require.resolve('../ra-viec'), root, '*', '7', root], { timeout: 10000 });
  const files = fs.readdirSync(root).filter(file => file.startsWith('Ra-viec-'));
  assert.equal(files.length, 1);
  const report = JSON.parse(fs.readFileSync(path.join(root, files[0])));
  assert.equal(report.scope.unreadableArchiveCount, 1);
  assert.equal(report.scope.totalMessages, 2);
  assert.equal(new Set(report.conversations.map(c => c.messages[0].ref)).size, 2);
  assert.deepEqual(report.conversations.map(c => c.messages[0].text).sort(), ['Order A', 'Order B']);
  assert.equal(fs.readFileSync(path.join(root, 'bad', 'messages', 'messages.json'), 'utf8'), '{');
});

test('standalone review requires explicit valid selection and never overwrites', t => {
  const root = setup(t);
  const inv = inventoryFor(root);
  for (const invalid of ['', '0', '-1', '1,3', '1,', '1.5']) assert.throws(() => selectSources(inv, invalid));
  assert.equal(selectSources(inv, '1,1').length, 1);
  const output = path.join(root, 'report.json');
  assert.throws(() => saveReview(inv, '*', 8, '', output));
  assert.equal(saveReview(inv, '2', 7, '', output).totalMessages, 1);
  const data = fs.readFileSync(output);
  assert.throws(() => saveReview(inv, '*', 30, '', output), { code: 'EEXIST' });
  assert.deepEqual(fs.readFileSync(output), data);
});
