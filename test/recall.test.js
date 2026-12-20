const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const main = require('../payload/zadark-custom-main');
const renderer = require('../payload/zadark-custom');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'recall-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, '_recall-cache.json');
  return { root, file };
}

const sample = convId => ({ convId, id: '101', keys: ['alias'], convName: 'Shop', content: 'Order ' + convId });

test('same ID and alias in two chats, including legacy key', t => {
  const { root, file } = fixture(t);
  fs.writeFileSync(file, JSON.stringify({ entries: { 101: sample('A') }, notifications: [] }));
  main.saveRecallCache([sample('B'), sample('A')], root);
  for (const id of ['A', 'B']) {
    const rows = main.readRecallCache('Shop', id, root).entries;
    assert.deepEqual(rows.map(r => r.content), ['Order ' + id]);
  }
  assert.equal(main.readRecallCache('Shop', '', root).entries.length, 0);
});

test('renderer indexes IDs and aliases by conversation', () => {
  const js = fs.readFileSync(require.resolve('../payload/zadark-custom'), 'utf8');
  const cache = vm.runInNewContext(js.slice(js.indexOf('  function recallKey('),
    js.indexOf('  function loadLocalRecallCache(')) + '\n({indexRecallRecord, lookupRecallRecord})',
    { ...renderer, recallEntriesById: new Map(), recallCacheByKey: new Map() });
  for (const id of ['A', 'B']) cache.indexRecallRecord(sample(id));
  for (const id of ['A', 'B']) {
    for (const key of ['101', 'alias']) assert.equal(cache.lookupRecallRecord([key], id).content, 'Order ' + id);
  }
  assert.equal(cache.lookupRecallRecord(['101'], 'C'), null);
});

test('damaged recall JSON, invalid structure and notification writes preserve original', t => {
  const { root, file } = fixture(t);
  for (const data of ['{"entries":', '{}', '{"entries":[],"notifications":[]}', '{"entries":{"a":null},"notifications":[]}']) {
    fs.writeFileSync(file, data);
    assert.throws(() => main.saveRecallCache([sample('A')], root));
    main.recordIncomingNotification('Shop', 'Test', 100000, root);
    assert.equal(fs.readFileSync(file, 'utf8'), data);
  }
  fs.writeFileSync(file, '{"entries":{},"notifications":[]}');
  assert.equal(main.readRecallCache('Shop', 'A', root).notifications.length, 1);
});

test('exact normalized notification title, no partial or sender-only match', () => {
  const match = (title, timestamp = 100000) => renderer.findNotificationFallback(
    [{ title, body: 'Test', timestamp }], { convName: 'Shop 1', sender: 'An', timestamp: 100000 });
  for (const title of ['Shop 10', 'Shop', 'An', 'Nhóm: Shop 11']) assert.equal(match(title), null);
  assert.equal(match('Nhóm: SHOP  1').content, 'Test');
  assert.equal(match('Shop 1', 200000), null);
});

test('in-app disk diagnostic runs in isolation', () => {
  assert.deepEqual(main.checkRecall(), { isolated: true, protectedFile: true });
});
