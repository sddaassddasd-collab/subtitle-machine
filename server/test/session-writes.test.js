const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createSessionWrites} = require('../src/session-writes');

test('a stale write cannot mark a later change as saved', async () => {
  const session = {};
  const pending = [], changes = [];
  const writes = createSessionWrites({write: () => new Promise(resolve => pending.push(resolve)),
    isCurrent: () => true, notify: (_, status) => changes.push(status)});
  const first = writes.save(session);
  const second = writes.save(session);
  pending.shift()();
  await first;
  assert.equal(writes.status(session), 'saving');
  pending.shift()();
  await second;
  assert.deepEqual(changes, ['saving', 'saved']);
});

test('failed storage reports the error and retries the current version', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const session = {version: 1}, attempts = [];
  const writes = createSessionWrites({notify() {}, isCurrent: () => true,
    write: async () => {
      attempts.push(session.version);
      if (attempts.length === 1) throw new Error('storage failure');
    }});
  await assert.rejects(writes.save(session, {throwOnError: true}), /storage failure/);
  assert.equal(writes.status(session), 'error');
  session.version++;
  t.mock.timers.tick(3000);
  await Promise.resolve();
  assert.equal(writes.status(session), 'saved');
  assert.deepEqual(attempts, [1, 2]);
});

test('superseding an edit cancels any obsolete retry', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  let count = 0;
  const session = {};
  const writes = createSessionWrites({notify() {}, isCurrent: () => true,
    write: async () => { if (++count === 1) throw new Error('failure'); }});
  await assert.rejects(writes.save(session, {throwOnError: true}));
  await writes.save(session);
  t.mock.timers.tick(5000);
  assert.equal(count, 2);
});
