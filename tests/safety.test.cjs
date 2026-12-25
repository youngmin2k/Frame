'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const health = fs.readFileSync(path.join(__dirname, '../board-health.js'), 'utf8');

const settle = () => new Promise(resolve => setImmediate(resolve));

function harness(write, snapshot) {
  const timers = new Map();
  let id = 0;
  const create = vm.runInNewContext(health + '\ncreateBoardRecovery', {
    setTimeout(callback, delay) { timers.set(++id, { callback, delay }); return id; },
    clearTimeout(id) { timers.delete(id); },
  });
  const model = { revision: 1, dirty: true, writes: [], errors: [], cleanups: 0, discarded: [] };
  const recovery = create({ querySelector: () => ({}) }, {
    api: {
      writeRecovery(name, scene) {
        model.writes.push(scene.revision);
        return write?.(model.writes.length);
      },
      clearRecovery() { model.cleanups++; },
      discardRecovery(origin) { model.discarded.push(origin); },
    },
    getRevision: () => model.revision,
    isDirty: () => model.dirty,
    snapshot: snapshot || (() => ({ revision: model.revision })),
    title: () => 'Draft',
    onError(message) { model.errors.push(message); },
  });
  const tick = async expectedDelay => {
    assert.equal(timers.size, 1, 'exactly one timer should be scheduled');
    const [key, timer] = timers.entries().next().value;
    timers.delete(key);
    assert.equal(timer.delay, expectedDelay);
    timer.callback();
    await settle();
  };
  recovery.update();
  return { model, recovery, tick, timers };
}

test('a transient recovery write failure retries the same revision without another edit', async () => {
  const { model, recovery, tick, timers } = harness(async n => {
    if (n === 1) throw new Error('transient I/O failure');
  });
  await tick(4500);
  recovery.update();
  await tick(4500);
  assert.deepEqual(model.writes, [1, 1]);
  assert.equal(model.errors.length, 1);
  assert.equal(model.cleanups, 0);
  recovery.update();
  assert.equal(timers.size, 0);
});

test('persistent failures back off, stop, and a new edit starts a fresh attempt', async () => {
  const { model, recovery, tick, timers } = harness(() => { throw new Error('disk full'); });
  for (const delay of [4500, 4500, 9000, 18000]) await tick(delay);
  recovery.update();
  assert.equal(timers.size, 0);
  assert.equal(model.errors.length, 2);
  assert.equal(model.cleanups, 0);
  model.revision++;
  recovery.update();
  await tick(4500);
  assert.deepEqual(model.writes, [1, 1, 1, 1, 2]);
  model.dirty = false;
  recovery.update();
  await settle();
  assert.equal(timers.size, 0);
  assert.equal(model.cleanups, 1);
});

test('returning to the last good draft keeps its data and cancels obsolete retries', async () => {
  const { model, recovery, tick, timers } = harness(n => {
    if (n === 2) return Promise.reject('write error');
  });
  await tick(4500);
  model.revision = 2;
  recovery.update();
  await tick(4500);
  model.revision = 1;
  recovery.update();
  assert.equal(timers.size, 0);
  assert.equal(model.cleanups, 0);
  assert.deepEqual(model.writes, [1, 2]);
});

test('an old in-flight write cannot mark a new board as saved or retry against it', async () => {
  let reject;
  const { model, recovery, tick, timers } = harness(n =>
    n === 1 ? new Promise((resolve, fail) => { reject = fail; }) : undefined);
  await tick(4500);
  recovery.reset();
  recovery.update();
  reject(new Error('previous board'));
  await settle();
  assert.equal(model.errors.length, 0);
  assert.equal(model.cleanups, 1);
  await tick(4500);
  assert.deepEqual(model.writes, [1, 1]);
  assert.equal(timers.size, 0);
});

test('a save cancels outstanding retries and clears the restored draft only once', async () => {
  const { model, recovery, tick, timers } = harness(() => { throw new Error('locked'); });
  recovery.restored('known-good');
  await tick(4500);
  model.dirty = false;
  recovery.saved();
  recovery.saved();
  await settle();
  assert.equal(timers.size, 0);
  assert.equal(model.cleanups, 1);
  assert.deepEqual(model.discarded, ['known-good']);
});

test('exceptions while preparing the snapshot also trigger a retry', async () => {
  let snapshots = 0;
  const { model, tick, timers } = harness(null, () => {
    if (++snapshots === 1) throw new Error('cannot build snapshot');
    return { revision: 1 };
  });
  await tick(4500);
  await tick(4500);
  assert.equal(model.errors.length, 1);
  assert.deepEqual(model.writes, [1]);
  assert.equal(timers.size, 0);
});

test('switching tabs captures the outgoing draft before the foreground changes', async () => {
  const { model, recovery, timers } = harness();
  recovery.suspend();
  model.revision = 99;
  await settle();
  assert.deepEqual(model.writes, [1]);
  assert.equal(timers.size, 0);
  model.revision = 1;
  recovery.resume();
  assert.equal(timers.size, 0);
  model.revision = 2;
  recovery.update();
  recovery.suspend();
  recovery.reset();
  await settle();
  assert.deepEqual(model.writes, [1]);
  assert.equal(model.cleanups, 1);
});

test('switching tabs after Undo recaptures while an older write is still in flight', async () => {
  let release;
  const { model, recovery, tick } = harness(n =>
    n === 2 ? new Promise(resolve => { release = resolve; }) : undefined);
  await tick(4500);
  model.revision = 2;
  recovery.update();
  await tick(4500);
  model.revision = 1;
  recovery.update();
  recovery.suspend();
  release();
  await settle();
  await settle();
  assert.deepEqual(model.writes, [1, 2, 1]);
});

test('switching tabs with no write in flight does not rewrite the current revision', async () => {
  const { model, recovery, tick } = harness();
  await tick(4500);
  recovery.suspend();
  await settle();
  assert.deepEqual(model.writes, [1]);
});
