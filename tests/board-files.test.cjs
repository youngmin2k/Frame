'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const renderer = read('renderer.js');
const source = [
  read('board-files.js'),
  renderer.slice(renderer.indexOf('function readBoard('), renderer.indexOf('function loadBoard(')),
  renderer.slice(renderer.indexOf('async function resolveSaveConflict('), renderer.indexOf('function libraryBoardKey(')),
  renderer.slice(renderer.indexOf('const { save, openBoardPath'), renderer.indexOf("document.querySelectorAll('[data-icon]")),
  'Object.assign(globalThis, { save, openBoardPath, recoverBoard, openVersionCopy });',
].join('\n');
function setup(choice = 'cancel') {
  const calls = [], status = {}, reload = {};
  let hideProgressCount = 0, actionHidden = true;
  const toastAction = {
    get hidden() { return actionHidden; },
    set hidden(value) { actionHidden = value; if (value) hideProgressCount++; },
  };
  const modal = {
    addEventListener(name, fn) { this.done = fn; },
    showModal() { this.returnValue = choice; this.done(); },
  };
  const record = name => (...args) => { calls.push([name, ...args]); };
  const session = {
    AbortController, DOMException,
    api: { releaseBoardMedia: record('release') },
    items: [{ id: 1 }], board: {}, boardPath: 'A.frame', packageLease: 'A', diskRevision: 'a',
    restoredVersion: false, revision: 3, revisionCounter: 3, savedRevision: 2, installingUpdate: false, busy: false,
    toast(text, timeout, action) { status.textContent = text; status.hidden = false; status.action = action; },
    element: id => ({ toast: status, 'toast-message': status, 'toast-action': toastAction,
      'save-conflict': modal, 'conflict-reload': reload })[id],
    sceneSnapshot: () => ({ id: 1 }), refreshDirty: record('dirty'), setCanvasLock: record('lock'),
    libraryPositions: { saved: record('positions') },
    boardRecovery: { restored: record('restored'), saved: record('saved') },
    boardTabs: { otherPaths: () => ['B.frame'], open: record('open'), focus: () => false },
    readBoardWithPreview: (api, board, path) => api.read(path),
  };
  session.loadBoard = record('reload');
  vm.runInNewContext(source, session);
  return { s: session, calls, status, reload, hideProgressCount: () => hideProgressCount };
}

test('Save cancellation and errors leave the path, revision and recovery intact', async () => {
  const { s, calls, status } = setup();
  s.api.saveBoard = async () => null;
  await s.save(true);
  assert.equal(status.hidden, true);
  s.api.saveBoard = async () => { throw Error('full'); };
  await assert.rejects(s.save(), /full/);
  assert.equal(status.hidden, true);
  assert.deepEqual([s.boardPath, s.diskRevision, s.savedRevision], ['A.frame', 'a', 2]);
  assert.deepEqual(calls, []);
});

test('Cancelling a save aborts the request, hides progress, and never commits', async () => {
  const { s, calls, status, hideProgressCount } = setup();
  let signalSeen;
  s.api.saveBoard = (path, scene, as, disk, copy, excluded, share, signal) => {
    signalSeen = signal;
    return new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => {
        const error = Error('Background operation cancelled');
        error.name = 'AbortError';
        reject(error);
      }, { once: true });
    });
  };
  const pending = s.save();
  assert.ok(signalSeen);
  assert.equal(signalSeen.aborted, false);
  assert.equal(status.textContent, 'Saving board…');
  assert.equal(status.action.label, 'Cancel');
  assert.equal(typeof status.action.run, 'function');
  status.action.run();
  assert.equal(signalSeen.aborted, true);
  await pending;
  assert.deepEqual([s.boardPath, s.diskRevision, s.savedRevision, s.revision], ['A.frame', 'a', 2, 3]);
  assert.equal(status.textContent, 'Save cancelled');
  assert.ok(hideProgressCount() >= 1);
  assert.deepEqual(calls, []);
  assert.deepEqual(s.items, [{ id: 1 }]);
});

test('A completed save still commits after passing its abort signal', async () => {
  const { s, calls, status } = setup();
  let signalSeen;
  s.api.saveBoard = async (path, scene, as, disk, copy, excluded, share, signal) => {
    signalSeen = signal;
    assert.equal(share, false);
    return { filePath: 'A.frame', diskRevision: 'b' };
  };
  await s.save();
  assert.ok(signalSeen);
  assert.equal(signalSeen.aborted, false);
  assert.deepEqual([s.boardPath, s.diskRevision, s.savedRevision], ['A.frame', 'b', 3]);
  assert.equal(status.textContent, 'Board saved');
  assert.ok(calls.some(([name]) => name === 'positions'));
  assert.ok(calls.some(([name]) => name === 'saved'));
  assert.ok(calls.some(([name]) => name === 'dirty'));
});

test('Save commits the snapshot only, even when edits arrive during IO', async () => {
  const { s, calls } = setup();
  let finish;
  s.api.saveBoard = (path, scene, as, disk, copy, excluded) => {
    assert.deepEqual([path, scene, as, disk, copy, excluded], ['A.frame', { id: 1 }, false, 'a', false, ['B.frame']]);
    return new Promise(resolve => { finish = resolve; });
  };
  const pending = s.save();
  s.items[0].path = 'replacement.jpg';
  s.items.push({ id: 2 });
  s.revision++;
  finish({ filePath: 'A.frame', diskRevision: 'c' });
  await pending;
  assert.deepEqual([s.savedRevision, s.revision, s.diskRevision], [3, 4, 'c']);
  assert.deepEqual(calls.map(([name]) => name), ['positions', 'dirty']);
  assert.equal(calls[0][1].length, 1);
  assert.equal(calls[0][1][0].path, undefined);
  assert.equal(calls[0][2].length, 2);
});

test('Reload cannot erase edits made while waiting for a new package', async () => {
  const { s, calls } = setup();
  s.api.confirmDiscard = async () => true;
  s.api.read = async () => { s.revision++; return { packageLease: 'late' }; };
  assert.equal(await s.openBoardPath('A.frame', true), false);
  assert.deepEqual(calls, [['release', 'late']]);
  assert.equal(s.revision, 4);
});

test('An unavailable cloud board keeps the open edit available for Save As', async () => {
  const { s, calls, status } = setup();
  const offline = Error('The cloud sync provider is unavailable');
  s.api.confirmDiscard = async () => true;
  s.api.read = async () => { throw offline; };
  s.api.saveBoard = async () => { throw offline; };

  await assert.rejects(s.openBoardPath('A.frame', true), error => error === offline);
  await assert.rejects(s.save(), error => error === offline);
  assert.equal(status.hidden, true);
  assert.deepEqual([s.boardPath, s.packageLease, s.revision, s.savedRevision, s.diskRevision],
    ['A.frame', 'A', 3, 2, 'a']);
  assert.deepEqual(calls, []);

  s.api.saveBoard = async (path, scene, saveAs, revision) => {
    assert.deepEqual([path, scene, saveAs, revision], ['A.frame', { id: 1 }, true, 'a']);
    return { filePath: 'offline-copy.frame', diskRevision: 'copy' };
  };
  await s.save(true);
  assert.deepEqual([s.boardPath, s.packageLease, s.savedRevision, s.diskRevision],
    ['offline-copy.frame', 'A', 3, 'copy']);
});

test('Conflicting save can retry as copy and supports a legacy path result', async () => {
  const { s, calls } = setup('copy');
  const attempts = [];
  s.api.saveBoard = async (path, _, as, disk, copy) => {
    attempts.push([path, as, disk, copy]);
    return copy ? 'copy.frame' : { conflict: true, filePath: path };
  };
  await s.save();
  assert.deepEqual(attempts, [['A.frame', false, 'a', false], ['A.frame', true, 'a', true]]);
  assert.deepEqual([s.boardPath, s.diskRevision, s.savedRevision], ['copy.frame', null, 3]);
  assert.deepEqual(calls.map(([name]) => name), ['positions', 'saved', 'dirty']);
});

test('Reload requires confirmation and bypasses focus, while normal open reuses a tab', async () => {
  const { s, calls, reload } = setup('reload');
  s.boardTabs.focus = () => true;
  assert.equal(await s.openBoardPath('A.frame'), true);
  s.api.saveBoard = async () => ({ conflict: true, filePath: 'A.frame' });
  s.api.confirmDiscard = async () => false;
  await s.save();
  assert.equal(reload.hidden, false);
  assert.deepEqual(calls, []);
  s.api.confirmDiscard = async () => true;
  s.api.read = async path => ({ filePath: path });
  await s.save();
  assert.deepEqual(calls, [['reload', { filePath: 'A.frame' }]]);
});

test('A failed regular open releases only the unclaimed lease', async () => {
  const { s, calls } = setup();
  s.boardTabs.open = () => { throw Error('busy'); };
  for (const lease of ['C', 'A']) {
    s.api.read = async () => ({ packageLease: lease });
    await assert.rejects(s.openBoardPath('C.frame'), /busy/);
  }
  assert.deepEqual(calls, [['release', 'C']]);
});

for (const kind of ['recovery', 'version']) {
  test('Failed ' + kind + ' tab activation releases the new lease and leaves current state alone', async () => {
    const { s, calls } = setup();
    s.api.openRecovery = s.api.restoreVersion = async () => ({ scene: {}, packageLease: 'new' });
    s.boardTabs.open = () => { throw Error('busy'); };
    await assert.rejects(kind === 'recovery' ? s.recoverBoard('r') : s.openVersionCopy('A.frame', 'v'), /busy/);
    assert.equal(s.busy, false);
    assert.deepEqual([s.revision, s.restoredVersion, s.packageLease], [3, false, 'A']);
    assert.deepEqual(calls, [['release', 'new']]);
  });
}

test('Only complete recovery is adopted, both copies start dirty', async () => {
  for (const skipped of [0, 2]) {
    const { s, calls } = setup();
    s.api.openRecovery = async () => ({ scene: { skipped } });
    assert.equal(await s.recoverBoard('r'), true);
    assert.equal(s.busy, false);
    assert.equal(s.revision, 4);
    assert.deepEqual(calls.map(([op]) => op), skipped ? ['open', 'dirty'] : ['open', 'restored', 'dirty']);
  }
});

test('Versions reject wrong tab or partial media and always unlock the command queue', async () => {
  const { s, calls } = setup();
  assert.equal(await s.openVersionCopy('B.frame', 'v'), false);
  s.api.restoreVersion = async () => ({ scene: { skipped: 1 }, packageLease: 'partial' });
  await assert.rejects(s.openVersionCopy('A.frame', 'v'), /could not be read/);
  assert.equal(s.busy, false);
  assert.deepEqual(calls, [['release', 'partial']]);
});

test('Version preview locks without editing and can only save a separate copy', async () => {
  const { s, calls } = setup();
  s.api.restoreVersion = async () => ({ scene: {} });
  assert.equal(await s.openVersionCopy('A.frame', 'v', true), true);
  assert.equal(s.revision, 3);
  assert.deepEqual(calls[1], ['lock', true]);
  assert.equal(s.restoredVersion, true);
  s.api.saveBoard = async (_, __, ___, ____, copy) => {
    assert.equal(copy, true);
    return { filePath: 'new.frame', diskRevision: 'new' };
  };
  await s.save();
  assert.equal(s.restoredVersion, false);
});
