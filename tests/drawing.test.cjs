'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const drawing = read('drawing.js');

function setup(scale = 1) {
  const items = [], events = [];
  const noop = () => {};
  const context = {
    clearRect: noop, resetTransform: noop, scale: noop,
    stroke() { events.push(['stroke', this.lineWidth]); },
    fill() { events.push(['fill', this.fillStyle]); },
    isPointInStroke: (_, x) => x >= 15 && x <= 23,
  };
  const canvas = () => ({ style: {}, getContext: () => context });
  const ctx = {
    items, view: { scale }, gesture: {}, document: { createElement: canvas },
    worldPoint: ({ x,y }) => ({ x: x / scale, y: y / scale }),
    clamp: (n,low,high) => Math.max(low,Math.min(n,high)), renderShapeLabel: noop,
    addItem(card) { items.push({ ...card, media: canvas(), node: {} }); return items.at(-1); },
    Path2D: class {
      lineTo() {} moveTo() {} closePath() {}
      roundRect(...args) { events.push(['round', ...args]); }
    },
    historyState: noop, changed() { events.push(['changed']); }, organization: { assignPosition: noop },
    setTool: noop, setSelection: noop, removeReference: item => events.push(['remove', item]),
  };
  const { boundsOf } = vm.runInNewContext(read('selection-transforms.js') + '\n({boundsOf})');
  vm.runInNewContext(drawing, Object.assign(ctx, { boundsOf }));
  return { ctx, items, events };
}

test('stroke width and geometry round trip in board units at every zoom', () => {
  for (const scale of [0.125, 1, 4]) {
    const {ctx,items,events} = setup(scale);
    ctx.finishDrawing([[0,0],[100*scale,20*scale]], {style: {stroke: '#abc', width: 6}, opacity: .38});
    const item = items[0];
    assert.equal(item.width,110);
    assert.equal(item.height,30);
    ctx.paintDrawing(item);
    assert.equal(item.media.style.opacity, .38);
    assert.deepEqual(events, [['changed'],['stroke',6]]);
  }
});

test('old shapes are recognized and a fill-only rounded rectangle does not stroke', () => {
  const {ctx,items,events} = setup();
  for (const kind of ['rectangle','ellipse','arrow']) {
    const points = ctx.shapePoints(kind, {x:100,y:100}, {x:20,y:60});
    assert.equal(ctx.legacyShape(points),kind);
    if (kind !== 'rectangle') continue;
    ctx.finishDrawing(points,{style:{width:2,shape:kind,fill:'#f00',outline:false,cornerRadius:5}});
    ctx.paintDrawing(items[0]);
  }
  assert.deepEqual(events, [['changed'],['round',3,3,80,40,5],['fill','#f00']]);
});

test('eraser samples along a fast sweep and skips hidden cards and non-drawings', () => {
  const {ctx,items,events} = setup();
  const line = {x:0,y:0,width:100,height:20,lineWidth:.03,drawingPath:{},node:{}};
  const hidden = {...line,node:{hidden:true}};
  const photo = {node:{}};
  items.push(line,hidden,photo);
  ctx.eraseBetween({x:0,y:8},{x:80,y:8});
  assert.deepEqual(items,[hidden,photo]);
  assert.deepEqual(events,[['remove',line]]);
  assert.equal(ctx.gesture.erased,true);
});
