'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const createBudget = vm.runInNewContext(readFileSync(require('node:path').join(__dirname, '../background-work.js'), 'utf8') + '\ncreateWorkBudget');

test('only large overview batches can burst, subject to CPU, visibility and interaction', async () => {
  for (const [threads, overview, interacting, focused, expected] of [
    [28, true, false, false, 8], [16, false, false, false, 4],
    [8, true, false, false, 2], [28, true, true, false, 1],
    [4, true, false, false, 2], [4, true, false, true, 3], [4, true, true, true, 1],
    [4, false, false, false, 1], [2, true, false, false, 1],
  ]) {
    let hidden = true, started = 0;
    const jobs = createBudget({ threads, hidden: () => hidden, focused: () => focused, now: () => 10,
      delay: () => 0, cancel: () => {} });
    const hold = Promise.withResolvers();
    const work = Array.from({length: 12}, () => jobs.run(() => { started++; return hold.promise; }, 1, { overview }));
    await Promise.resolve();
    assert.equal(started, 0);
    if (interacting) jobs.interrupt();
    hidden = false;
    jobs.drain();
    await Promise.resolve();
    assert.equal(started, expected);
    jobs.reset();
    hold.resolve();
    await Promise.all(work);
    assert.equal(started, expected);
  }
});

test('background work respects focus, priority, pending cancellation and in-flight limits', async () => {
  let hidden = true;
  const jobs = createBudget({ hidden: () => hidden, focused: () => true, now: () => 1,
    threads: 4, delay: setTimeout, cancel: clearTimeout });
  const started = [];
  const task = (rank, wait) => jobs.run(() => { started.push(rank); return wait; }, rank);
  const old = task(2);
  const hold = Promise.withResolvers();
  const first = task(1, hold.promise);
  await task(0);
  assert.deepEqual(started, [0]);
  hidden = false;
  jobs.drain();
  await Promise.resolve();
  assert.deepEqual(started, [0, 1, 2]);
  await old;
  const second = task(0, hold.promise);
  const third = task(1);
  await Promise.resolve();
  jobs.reset();
  assert.equal(await third, undefined);
  hold.resolve('ok');
  assert.deepEqual(await Promise.all([first, second]), ['ok','ok']);
  assert.deepEqual(started, [0, 1, 2, 0]);
  assert.equal(jobs.epoch, 1);
});
