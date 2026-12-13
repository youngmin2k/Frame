'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const selection = read('selection-transforms.js');

function setup() {
  const items = [0, 30, 90, 120].map((x, id) => ({ id, x, y: 0, width: 20, height: 10, node: { style: { zIndex: id } } }));
  const notices = [], edits = [], noop = () => {};
  let box = { x: 0, y: 0, width: 200, height: 100 };
  const ctx = {
    items, selected: new Set(items), selectedSections: new Set(), gesture: null, cornerDrag: null,
    renderItem: noop, renderItemPosition: noop, renderSelectionFrame: noop,
    clamp: (n, low, high) => Math.max(low, Math.min(high,n)), view: { scale: 1 },
    noteTextSize: item => item.textSize, noteMinimum: { width: 10, height: 10 },
    organization: { sectionLocked: id => id === 'locked', sectionBox: () => box,
      updateBox(id, next) { box = next; } },
    toast: text => notices.push(text), historyState: () => items.map(v => v.x), changed: state => edits.push(state),
  };
  vm.runInNewContext(read('reference-tools.js') + '\n' + selection, ctx);
  return { ctx, items, notices, edits };
}

test('moving multiple cards preserves order and does not create redundant history', () => {
  const { ctx, items, edits } = setup();
  ctx.selected = new Set([items[3], items[1]]);
  ctx.moveSelectionLayer(false);
  ctx.moveSelectionLayer(false);
  assert.deepEqual(items.map(v => v.id), [1, 3, 0, 2]);
  ctx.moveSelectionLayer(true);
  assert.deepEqual(items.map(v => v.id), [0, 2, 1, 3]);
  assert.ok(items.every((v,i) => v.node.style.zIndex === i));
  assert.equal(edits.length, 2);
});

test('distribution respects group spacing and refuses to move locked units', () => {
  const { ctx, items, notices, edits } = setup();
  items[1].groupId = items[2].groupId = 'pair';
  items[1].x += 5;
  items[2].x += 5;
  items[1].locked = true;
  ctx.alignSelection('distribute-horizontal');
  assert.equal(edits.length, 0);
  assert.equal(notices.length, 1);
  items[1].locked = false;
  ctx.alignSelection('distribute-horizontal');
  assert.deepEqual(items.map(v => v.x), [0,30,90,120]);
  assert.equal(edits.length, 1);
});

test('section resize stops at content and never reflows the cards', () => {
  const { ctx, items } = setup();
  ctx.gesture = { sectionId: 's', sectionEdge: 'e', sectionBox: ctx.organization.sectionBox(),
    sectionContents: ctx.boundsOf(items), viewScale: 1 };
  ctx.resizeSection(-180, 0);
  assert.equal(ctx.organization.sectionBox().width, 140);
  ctx.resizeSection(100, 0);
  assert.equal(ctx.organization.sectionBox().width, 300);
  assert.deepEqual(items.map(v => v.x), [0,30,90,120]);
});

test('group resize preserves the opposite corner and restores text and sizing at origin', () => {
  const { ctx, items } = setup();
  Object.assign(items[0], { textSize: 11, sectionScale: 2, autoSize: true });
  ctx.gesture = { corner: 'nw', minScale: 0.1, positions: items.map(ctx.dragPosition), resizeBounds: ctx.boundsOf(items) };
  ctx.resizeSelectedCards(-140, -10);
  assert.equal(items[0].textSize, 22);
  assert.equal(items[3].x + items[3].width, 140);
  assert.equal(items[0].x, -140);
  ctx.resizeSelectedCards(0, 0);
  assert.deepEqual([items[0].textSize,items[0].autoSize,items[0].sectionScale], [11,true,2]);
});

test('note edge drag changes width without scaling the type or height', () => {
  const { ctx, items } = setup();
  const note = Object.assign(items[0], { type: 'text', textSize: 12, width: 100, height: 64 });
  ctx.gesture = { edge: 'w', positions: [ctx.dragPosition(note)] };
  ctx.resizeReference(-21, 33);
  assert.deepEqual([note.x, note.width, note.height, note.textSize], [-21,121,64,12]);
});
