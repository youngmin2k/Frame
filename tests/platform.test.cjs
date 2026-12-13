'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

function bridge(platform, invoke) {
  const window = { __TAURI__: { core: { invoke }, event: { listen: () => Promise.resolve() } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','rust-bridge.js'),'utf8'), { window, navigator: {platform}, crypto: require('node:crypto') });
  return window.frame;
}

test('aborting Library cancels just the active native request and ignores late success', async () => {
  const messages = [];
  const pending = Promise.withResolvers();
  const api = bridge('Win32', async (_, message) => {
    messages.push(message);
    return message.action === 'library-analyze' ? pending.promise : {};
  });
  const task = new AbortController();
  const other = new AbortController();
  const result = api.libraryAnalyze({ board: 'ref.frame', index: 1 }, task.signal);
  await api.scanLibrary(false, other.signal);
  other.abort();
  assert.equal(messages.length, 2);
  task.abort();
  assert.equal(messages[2].action, 'cancel-job');
  assert.equal(messages[2].payload.job, messages[0].payload.job);
  assert.notEqual(messages[2].payload.job, messages[1].payload.job);
  pending.resolve({ digest: 'stale' });
  await assert.rejects(result, {name: 'AbortError'});
  await assert.rejects(api.scanLibrary(false, task.signal), {name:'AbortError'});
  assert.equal(messages.length, 3);
});

test('closing the overview cancels a native batch and rejects a racing reply', async () => {
  const calls = [];
  const pending = Promise.withResolvers();
  const api = bridge('Win32', async (command, message) => {
    calls.push({command, message});
    if (command === 'overview_images') return pending.promise;
  });
  const scope = new AbortController();
  const result = api.overviewImages(['one.jpg'], scope.signal);
  scope.abort();
  assert.equal(calls[1].message.action, 'cancel-job');
  assert.equal(calls[1].message.payload.job, calls[0].message.job);
  pending.resolve(new ArrayBuffer(0));
  await assert.rejects(result, {name:'AbortError'});
  await assert.rejects(api.overviewImages(['two.jpg'], scope.signal), {name:'AbortError'});
  assert.equal(calls.length, 2);
});

test('Windows-only commands stay out of experimental Linux and Mac bridges', () => {
  const win = bridge('Win32');
  for (const platform of ['Linux x86_64', 'MacIntel']) {
    const api = bridge(platform);
    for (const key of ['setOverlay','recognizeCardText','libraryOcr','pickScreenColor','dragOriginalFiles',
      'captureWebsite','captureVideoCanvas','removeBackground','associateBoards','checkUpdate']) {
      assert.equal(typeof win[key],'function',key);
      assert.equal(api[key],undefined,key);
    }
    for (const key of ['openBoard','saveBoard','paste','scanLibrary','libraryAnalyze','versions','writeRecovery']) {
      assert.equal(typeof api[key],'function',key);
    }
  }
});
