const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const backup = require('../payload/zadark-custom-main');
const { readWorkSources, buildWorkExport } = require('../payload/zadark-work-export');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'zadark-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const save = (id, content, name = 'Shop') => backup.saveMessagesBackup(name,
    [{ id: 'bb_msg_id_' + content, content, timestamp: Date.now(), time: '10:00' }], root, id);
  return { root, save };
}

test('same name, independent work exports, stable folder after rename', t => {
  const { root, save } = fixture(t);
  const first = save('A', 'one');
  const second = save('B', 'two');
  assert.notEqual(first.dir, second.dir);
  const inventory = readWorkSources([{ directory: root, key: 'local', label: 'Local' }], backup.readMessagesArchive);
  const ids = inventory.sources.map(s => s.id);
  assert.equal(new Set(ids).size, 2);
  const rows = buildWorkExport(inventory, ids, { days: 7 }).conversations;
  assert.deepEqual(rows.map(c => c.messages.map(m => m.text)).sort(), [['one'], ['two']]);
  assert.notEqual(rows[0].messages[0].ref, rows[1].messages[0].ref);
  assert.equal(save('A', 'three', 'New').count, 2);
  assert.equal(backup.saveLinksBackup('Shop', ['https://example.org'], root, 'B').dir, second.dir);
});

test('unknown ID and name-only archives never merge', t => {
  const { root, save } = fixture(t);
  const dir = path.join(root, 'Shop', 'messages');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'messages.json');
  fs.writeFileSync(file, '{"messages":[{"id":"old"}]}');
  assert.throws(() => save('', 'new'));
  assert.equal(save('A', 'new').count, 1);
  assert.equal(JSON.parse(fs.readFileSync(file)).messages[0].id, 'old');
});

test('damaged files and wrong IDs remain untouched', t => {
  const { root, save } = fixture(t);
  const { dir } = save('A', 'one');
  const file = path.join(dir, 'messages.json');
  for (const raw of ['{"messages":', '{}', '{"conversationId":"B","messages":[]}',
    '{"conversationId":"A","messages":[null]}']) {
    fs.writeFileSync(file, raw);
    assert.throws(() => save('A', 'two'));
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
    assert.equal(backup.readMessagesArchive(dir), null);
  }
  const links = path.join(dir, 'links.json');
  fs.writeFileSync(links, '{');
  assert.throws(() => backup.saveLinksBackup('Shop', ['https://example.org'], root, 'A'));
  assert.equal(fs.readFileSync(links, 'utf8'), '{');
});

test('failed replacement preserves original, cleans temp and allows retry', t => {
  const { save } = fixture(t);
  const { dir } = save('A', 'one');
  const file = path.join(dir, 'messages.json');
  const old = fs.readFileSync(file);
  const rename = t.mock.method(fs, 'renameSync', () => { throw new Error('busy'); });
  assert.throws(() => save('A', 'two'), /busy/);
  rename.mock.restore();
  assert.deepEqual(fs.readFileSync(file), old);
  assert.ok(!fs.readdirSync(dir).some(name => name.endsWith('.tmp')));
  assert.equal(save('A', 'two').count, 2);
});

test('renderer retries failed messages and links, skips confirmed data only', async () => {
  const js = fs.readFileSync(require.resolve('../payload/zadark-custom'), 'utf8');
  const counts = new Map();
  let id = 'A';
  let successes = 0;
  const context = {
    document: { body: { getAttribute: () => id }, getElementById: () => null },
    localStorage: { setItem: () => successes++ },
    collectVisibleMessages(messages, media, links) {
      messages.set('1', { id: '1', content: 'same' });
      links.add('https://example.org');
    },
    listCollectedMessages: map => [...map.values()],
    async sendToMain(action, payload) {
      assert.equal(payload.convId || payload.verifiedConvId, id);
      const n = (counts.get(action) || 0) + 1;
      counts.set(action, n);
      if (n === 1) throw new Error('disk full');
      return { count: 1 };
    }
  };
  const run = vm.runInNewContext("let lastSavedMsgDigest = '', lastSavedLinkDigest = '';\n" +
    js.slice(js.indexOf('  const lastBackupKey'), js.indexOf('  function scheduleAutoBackup')) +
    '\nbackUpVisibleConversation', context);
  await run('Shop');
  assert.equal(successes, 0);
  await run('Shop');
  await run('Shop');
  assert.equal(successes, 1);
  id = 'B';
  await run('Shop');
  assert.deepEqual(Object.fromEntries(counts), { 'save-messages': 3, 'save-links': 3 });
});

test('short temporary write never replaces valid JSON', t => {
  const { save } = fixture(t);
  const { dir } = save('A', 'one');
  const file = path.join(dir, 'messages.json');
  const old = fs.readFileSync(file);
  const write = fs.writeFileSync;
  const stub = t.mock.method(fs, 'writeFileSync', (fd, data) => write(fd, data.slice(0, 8)));
  assert.throws(() => save('A', 'two'), /Ghi thiếu/);
  stub.mock.restore();
  assert.deepEqual(fs.readFileSync(file), old);
});

test('default is local and explicit directory survives settings reload', t => {
  const { root } = fixture(t);
  const settings = path.join(root, 'settings.json');
  assert.equal(backup.resolveBackupRoot(), path.join(require('node:os').homedir(), 'Documents', 'ZaloBackup'));
  const chosen = path.join(root, 'selected');
  backup.setConfiguredBackupRoot(chosen, settings);
  backup.loadCustomSettings(settings);
  assert.equal(backup.resolveBackupRoot(), chosen);
});
