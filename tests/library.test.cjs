'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { setImmediate: settle } = require('node:timers/promises');

const scripts = ['background-work.js', 'board-search.js', 'board-library.js'].map(name =>
  fs.readFileSync(path.join(__dirname, '..', name), 'utf8')).join('\n');

function reference(index, fields = {}) {
  return {
    board: 'C:\\Art\\Phối cảnh.frame', index, kind: 'image', title: 'Reference ' + index,
    tags: [], section: '', source: '', notes: '', ocr: '', ...fields,
  };
}

class Element extends EventTarget {
  value = '';
  dataset = {};
  renders = 0;
  children = [];
  setAttribute(name, value) { this[name] = value; }
  removeAttribute(name) { delete this[name]; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.renders++; this.children = nodes; }
  focus() {}
  select() {}
}

async function openLibrary(entries, api = {}) {
  const dialog = new Element();
  const fields = {};
  dialog.querySelector = selector => fields[selector.slice('#library-'.length)] ??= new Element();
  dialog.showModal = () => { dialog.open = true; };
  dialog.close = () => { dialog.open = false; dialog.dispatchEvent(new Event('close')); };
  const context = { AbortController, setTimeout, clearTimeout, document: { createElement: () => new Element() } };
  vm.runInNewContext(scripts, context);
  context.frameJobs = context.createWorkBudget({ threads: 4, hidden: () => false, focused: () => true,
    now: () => 0, delay: setTimeout, cancel: clearTimeout });
  const library = context.createLibraryDialog(dialog, {
    api: {
      scanLibrary: async () => ({ entries, root: 'C:\\Art' }),
      libraryThumbnail: async () => null, ...api,
    },
    setIcon() {},
    notify: assert.fail,
  });
  library.open();
  await settle();
  function query(text) {
    fields.query.value = text;
    fields.query.dispatchEvent(new Event('input'));
  }
  const titles = () => fields.results.children.map(row => row.children[1].textContent);
  return { query, titles, fields, dialog, library };
}

test('closing and reopening the Library cancels its scan and rejects a late previous result', async () => {
  const pending = Promise.withResolvers();
  const signals = [];
  const { dialog, library, titles } = await openLibrary([], {
    scanLibrary: (_, signal) => {
      signals.push(signal);
      return signals.length === 1 ? pending.promise : { entries:[reference(2)], root:'new' };
    },
  });
  dialog.close();
  assert.equal(signals[0].aborted, true);
  library.open();
  await settle();
  assert.deepEqual(titles(), ['Reference 2']);
  pending.resolve({ entries:[reference(1)], root:'old' });
  await settle();
  assert.deepEqual(titles(), ['Reference 2']);
  assert.equal(signals[1].aborted, false);
  dialog.close();
});

test('Library preserves exact, title, metadata and OCR rank and board order', async () => {
  const entries = [
    reference(0, { ocr: 'Lối đi qua đồi' }),
    reference(1, { tags: ['ĐỒI'] }),
    reference(2, { title: 'Ngọn đồi' }),
    reference(3, { title: 'Đồi' }),
    reference(4, { section: 'Đồi' }),
    reference(5, { notes: 'Đồi', source: 'https://art.example/image' }),
  ];
  const { query, titles, fields } = await openLibrary(entries);
  query('doi');
  assert.deepEqual(titles(), ['Đồi', 'Ngọn đồi', 'Reference 1', 'Reference 4', 'Reference 5', 'Reference 0']);
  query('phoi canh loi');
  assert.deepEqual(titles(), ['Reference 0']);
  assert.match(fields.results.children[0].children[3].textContent, /Phối cảnh · Lối đi qua đồi/);
  query('example doi');
  assert.deepEqual(titles(), ['Reference 5']);
  query('');
  assert.deepEqual(titles(), entries.map(entry => entry.title));
});

test('Library batches OCR hits and keeps the active card when new matches appear', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const entries = Array.from({ length: 4 }, (_, i) => reference(i, { preview: true, ocr: null }));
  entries.push(reference(4, { ocr: 'light' }));
  const { query, fields, titles, dialog } = await openLibrary(entries, { libraryOcr: async () => 'light' });
  query('light');
  t.mock.timers.tick(180);
  await settle();
  const renders = fields.results.renders;
  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(24);
    await settle();
  }
  assert.equal(fields.results.renders - renders, 1);
  assert.equal(titles().length, 5);
  assert.equal(fields.query['aria-activedescendant'], 'library-result-4');
  dialog.close();
});

test('Library discards an OCR result that arrives after close', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const entries = [reference(1, { preview: true, ocr: null })];
  const pending = Promise.withResolvers();
  const { query, fields, dialog } = await openLibrary(entries, { libraryOcr: () => pending.promise });
  query('light');
  t.mock.timers.tick(180);
  dialog.close();
  const renders = fields.results.renders;
  pending.resolve('light');
  await settle();
  t.mock.timers.tick(500);
  assert.equal(entries[0].ocr, null);
  assert.equal(fields.results.renders, renders);
});

test('Library Go to verifies the open cloud board when its indexed metadata changes', async () => {
  const renderer = fs.readFileSync(path.join(__dirname, '..', 'renderer.js'), 'utf8');
  const source = renderer.slice(renderer.indexOf('function libraryBoardKey('), renderer.indexOf('async function addLibraryReference('));
  const entry = reference(0);
  const item = {};
  const token = 'open-metadata|' + 'a'.repeat(64);
  const requested = [];
  const jumps = [];
  let replaced = false;
  const context = {
    busy: false, boardPath: entry.board, diskRevision: token, items: [item],
    api: {
      async locateLibraryReference(candidate, openRevision) {
        assert.equal(candidate, entry);
        requested.push(openRevision);
        if (openRevision && replaced) throw Error('The open tab is a different version of this board.');
        return 'updated-metadata';
      },
    },
    libraryPositions: { matches: (candidate, index) => candidate === item && index === 0 },
    libraryDialog: { close() {} },
    jumpToSearchResult: ({ item }) => jumps.push(item),
  };
  const goTo = vm.runInNewContext(source + '\ngoToLibraryReference', context);
  assert.equal(await goTo(entry), true);
  assert.deepEqual(requested, [undefined, token]);
  assert.deepEqual(jumps, [item]);

  replaced = true;
  await assert.rejects(() => goTo(entry), /different version/);
  assert.deepEqual(jumps, [item]);
});

test('Library search on 10,000 indexed references', async t => {
  const entries = Array.from({ length: 10_000 }, (_, i) => reference(i, {
    title: 'Cảnh nền ' + i, tags: ['design', 'study'], section: 'Environment',
    notes: 'Camera hướng đông', ocr: i % 5 === 0 ? 'Ánh sáng buổi chiều' : 'Phác thảo',
  }));
  const start = performance.now();
  const { query, fields, dialog } = await openLibrary(entries);
  const load = performance.now() - start;
  const cases = [['canh nen', 10000], ['design anh sang', 2000], ['phac thao', 8000], ['absent', 0], ['9999', 1]];
  const durations = [];
  for (let round = 0; round < 6; round++) {
    for (const [text, count] of cases) {
      const then = performance.now();
      query(text);
      if (round) durations.push(performance.now() - then);
      assert.equal(fields.status.textContent, count ? '1 of ' + count + ' references' : 'No matching references');
      assert.equal(fields.results.children.length, Math.min(count, 7));
    }
  }
  dialog.close();
  durations.sort((a, b) => a - b);
  t.diagnostic('10k JS with stub DOM, ms: load ' + load.toFixed(2) + ', median query ' +
    durations[12].toFixed(2) + ', p95 ' + durations[23].toFixed(2));
});
