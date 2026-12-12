'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const { setImmediate: settle } = require('node:timers/promises');

function load(files, api = {}) {
  const context = vm.createContext(api);
  for (const file of files) vm.runInContext(fs.readFileSync(path.join(__dirname, '..', file + '.js'), 'utf8'), context);
  return context;
}

const { compactHistory, createLibraryPositions } = load(['board-history']);

test('a single position change retains one prior state, with section/order/path changes falling back to full history', () => {
  const initial = Array.from({ length: 5000 }, (_, id) => ({ id, type: 'image', path: id + '.jpg', x: id }));
  const before = { items: initial, sections: [], savedViews: [], selected: [43] };
  const items = initial.map(v => ({ ...v }));
  const entry = () => compactHistory(before, items, before, x => x);
  items[43].x += 10;
  const change = entry();
  assert.deepEqual(Array.from(change.indices), [43]);
  assert.equal(change.items.length, 1);
  assert.equal(change.items[0].x, 43);
  assert.equal(before.items.length, 5000);
  assert.equal(compactHistory(before, items, { ...before, sections: [] }, x => x), before);
  items.reverse();
  assert.equal(entry(), before);
  items.reverse();
  items.at(-1).path = 'replacement.png';
  assert.equal(entry(), before);
  items.pop();
  assert.equal(entry(), before);
});

test('Library positions survive undo, but never give a deleted card its old index after saving', () => {
  const positions = createLibraryPositions();
  const cards = [{ id: 17, sourceIndex: 0 }, { id: 23, sourceIndex: 2 }];
  positions.opened(cards);
  assert.equal(positions.get(23), 2);
  positions.saved([cards[1]], cards);
  assert.equal(cards[0].sourceIndex, undefined);
  assert.equal(positions.get(17), undefined);
  assert.equal(positions.get(23), 0);
  assert.equal(positions.matches(cards[1], 0), true);
  assert.equal(positions.matches({ ...cards[1], path: 'replacement.png' }, 0), false);
  assert.equal(positions.matches({ ...cards[1], sourceUrl: 'https://example.test' }, 0), false);
  positions.clear();
  assert.equal(positions.get(23), undefined);
});

function viewportFixture(count = 1) {
  let resize, settleZoom, id = 0;
  const callbacks = new Map();
  const nodes = new Set();
  const world = { append(...children) { for (const node of children) { nodes.add(node); node.isConnected = true; } } };
  let draws = 0, closed = 0;
  const ctx = { setTransform() {}, clearRect() {}, drawImage() { draws++; } };
  function makeNode() {
    return {
      style: {}, classList: { contains() { return false; } }, hasAttribute() { return false; },
      remove() { nodes.delete(this); this.isConnected = false; }, prepend(child) { child.isConnected = true; },
      append() {}, contains() { return false; }, setAttribute() {}, getContext() { return ctx; },
    };
  }
  const env = load(['image-viewport', 'image-overview'], {
    document: { createElement: makeNode, createElementNS: makeNode }, devicePixelRatio: 1,
    getComputedStyle() { return { borderTopLeftRadius: '0px' }; },
    requestAnimationFrame(fn) { callbacks.set(++id, fn); return id; },
    cancelAnimationFrame(i) { callbacks.delete(i); },
    setTimeout(fn) { settleZoom = fn; return 1; },
    clearTimeout() { settleZoom = undefined; },
    ResizeObserver: class { constructor(fn) { resize = fn; } observe() {} },
    createImageBitmap: async () => ({ close() { closed++; } }),
  });
  const board = { clientWidth: 900, clientHeight: 600 };
  const view = { x: 0, y: 0, scale: 1 };
  const items = Array.from({ length: count }, (_, index) => ({
    id: index, type: 'image', x: index % 20 * 200, y: Math.floor(index / 20) * 125,
    path: index + '.jpg', width: 190, height: 120, node: makeNode(),
    media: { naturalWidth: 320, naturalHeight: 180, decode: async () => {} },
    imageWindow: { isConnected: true, remove() { this.isConnected = false; } },
  }));
  const viewport = env.createImageViewport(board, world, view, items);
  for (const item of items) viewport.add(item);
  function tick() {
    const work = [...callbacks.values()];
    callbacks.clear();
    work.forEach(fn => fn());
  }
  return { viewport, view, board, resize, nodes, items, onBoard: env.onBoard, tick,
    settleZoom: () => settleZoom(), draws: () => draws, closed: () => closed };
}

test('camera, board resize, drag, deletion and pending animation frame keep board membership correct', () => {
  const { items: [item], viewport, board, view, resize, onBoard, tick } = viewportFixture();
  assert.equal(item.node.isConnected, true);
  item.node.hidden = true;
  viewport.moved(item);
  tick();
  assert.equal(item.parked, true);
  item.node.hidden = false;
  viewport.moved(item);
  tick();
  assert.equal(item.node.isConnected, true);
  view.x = -2000;
  viewport.cameraChanged();
  assert.equal(item.parked, true);
  assert.equal(onBoard(item), true);
  item.x = 3700;
  viewport.moved(item);
  tick();
  assert.equal(item.parked, true);
  board.clientWidth = 1500;
  resize();
  assert.equal(item.node.isConnected, true);
  item.x = 5000;
  item.autoSize = true;
  viewport.moved(item);
  tick();
  assert.equal(item.node.isConnected, true);
  item.autoSize = false;
  viewport.moved(item);
  tick();
  item.x = 2010;
  viewport.moved(item);
  viewport.remove(item);
  viewport.moved(item); // A stale media callback must not re-park a disposed item.
  tick();
  assert.equal(onBoard(item), false);
});

test('overview uses bounded layers, keeps original media, ignores special cards and releases bitmaps on zoom in', async () => {
  const fixture = viewportFixture(600);
  const { items, viewport, view, nodes, tick } = fixture;
  items[0].adjustments = { exposure: 2 };
  items[1].imageView = { flipX: true };
  items[2].path = 'moving.gif';
  items[3].node.hidden = true;
  const source = items[400].media;
  view.scale = .1;
  viewport.cameraChanged();
  await settle();
  tick();
  assert.ok(fixture.draws() >= 596);
  assert.equal(nodes.size, 5);
  assert.equal(items[3].parked, true);
  assert.equal(fixture.onBoard(items[400]), true);
  assert.equal(items[400].media, source);
  assert.ok(items.slice(0, 4).every(item => item.imageWindow.isConnected));
  assert.ok(!items[400].imageWindow.isConnected);
  view.scale = 1;
  viewport.cameraChanged();
  assert.equal(items[400].imageWindow.isConnected, true);
  assert.equal(fixture.closed(), 596);
  assert.equal(items[400].media, source);
});

test('late thumbnail completion cannot revive removed images', async () => {
  const fixture = viewportFixture(256);
  const { items, viewport, view, tick } = fixture;
  view.scale = .1;
  viewport.cameraChanged();
  for (const item of items) {
    viewport.remove(item);
    item.node.remove();
  }
  items.length = 0;
  viewport.cameraChanged();
  await settle();
  tick();
  assert.equal(fixture.nodes.size, 0);
  assert.equal(fixture.draws(), 0);
});

test('overview picking respects stacking, empty space, hidden and removed references', () => {
  const { overviewTarget } = load(['image-viewport']);
  const lower = { overview: true, node: {}, x: -20, y: -10, width: 100, height: 50 };
  const upper = { ...lower, x: 10, node: {} };
  const cards = [lower, upper];
  const pick = (x, y) => overviewTarget(cards, { x, y });
  assert.equal(pick(0, 5), lower);
  assert.equal(pick(30, 5), upper);
  assert.equal(pick(30, 50), undefined);
  upper.node.hidden = true;
  assert.equal(pick(30, 5), lower);
  lower.overview = false;
  assert.equal(pick(30, 5), undefined);
});

test('failed overview decodes restore original cards and rebuild shared hit regions', async () => {
  const fixture = viewportFixture(512);
  const { items, viewport, view, tick } = fixture;
  const first = items[0];
  first.media.decode = async () => { throw Error('Decoder unavailable'); };
  view.scale = .1;
  viewport.cameraChanged();
  await settle();
  tick();
  assert.equal(first.overview, false);
  assert.ok(first.node.isConnected && first.imageWindow.isConnected);
  assert.ok(items[1].overview);
});

test('overview reuses a covered layer during zoom and sharpens at rest or outside overscan', async () => {
  const fixture = viewportFixture(512);
  const { viewport, view, tick } = fixture;
  view.scale = .1;
  viewport.cameraChanged();
  await settle();
  tick();
  const initial = fixture.draws();
  assert.ok(initial > 0);
  view.scale = .12;
  viewport.cameraChanged();
  assert.equal(fixture.draws(), initial);
  fixture.settleZoom();
  tick();
  assert.ok(fixture.draws() > initial);
  const afterZoom = fixture.draws();
  view.x = -240;
  viewport.cameraChanged();
  assert.equal(fixture.draws(), afterZoom); // Everything still fits in the bitmap.
  const card = fixture.items.at(-1);
  card.x = 9500;
  viewport.moved(card);
  tick();
  assert.ok(fixture.draws() > afterZoom);
});

test('a mixed X post inserts one ordered, non-overlapping layout with one history entry', () => {
  const renderer = fs.readFileSync(path.join(__dirname, '../renderer.js'), 'utf8');
  const imports = renderer.slice(renderer.indexOf('function addPostLayout('), renderer.indexOf('async function importPinterestSection('));
  let selected, changes = 0, sections = 0;
  const ctx = load(['reference-tools'], {
    canvasLocked: false, crypto: require('node:crypto'), view: { scale: 1 }, worldPoint: point => point,
    referenceSizeLimits: () => ({ width: 420, height: 320 }),
    organization: { assignPosition(box) { sections++; box.sectionId = 'inside'; } },
    revealAutoLayout() {}, historyState: () => 'before',
    addItem: card => card, setTool() {}, setSelection(cards) { selected = cards; },
    changed(before) { assert.equal(before, 'before'); changes++; },
  });
  vm.runInContext(imports, ctx);
  const xAttachments = [1, 16 / 9, 9 / 16, 4 / 3].map((aspect, i) => ({
    aspect, type: i === 0 ? 'image' : 'video', path: 'attachment-' + i,
  }));
  ctx.addGroup([{ xAttachments }], { x: 500, y: 250 });
  assert.equal(changes, 1);
  assert.equal(sections, 1);
  assert.equal(selected.length, 4);
  assert.ok(selected[0].layoutId);
  for (const [i, card] of selected.entries()) {
    assert.equal(card.path, xAttachments[i].path);
    assert.equal(card.sectionId, 'inside');
    assert.equal(card.layoutId, selected[0].layoutId);
    assert.ok(Math.abs(card.width / card.height - xAttachments[i].aspect) < 1e-9);
    for (const earlier of selected.slice(0, i)) {
      assert.ok(earlier.x + earlier.width + card.layoutGap <= card.x + 1e-8 ||
        earlier.y + earlier.height + card.layoutGap <= card.y + 1e-8);
    }
  }
});
