'use strict';

const assert = require('node:assert/strict');
const vm = require('node:vm');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const read = f => fs.readFileSync(path.join(__dirname,'..',f),'utf8');
const source = read('renderer.js');
const context = { URL, originalReferenceLink: item => item.sourceUrl || item.path };
vm.runInNewContext(read('resource-limits.js') + '\n' +
  source.slice(source.indexOf('const pinterestPinPath ='), source.indexOf('function couldBePinterestBoard')),context);

test('export and cutout scale down only beyond limits, preserving exact padding', () => {
  for (const max of [32_000_000,64_000_000]) {
    for (const [w,h] of [[16384,1],[8000,max/8000]]) {
      assert.equal(context.fitRaster(w-1,h,max).scale,1);
      assert.equal(context.fitRaster(w,h,max).scale,1);
      const target = context.fitRaster(w+1,h,max);
      assert.ok(target.scale < 1 && target.width * target.height <= max && target.width<=16384);
    }
    const target = context.fitRaster(20000,15000,max,64);
    assert.ok(target.width*target.height<=max);
    assert.equal(target.width,Math.ceil(target.scale*20000)+128);
    assert.equal(target.height,Math.ceil(target.scale*15000)+128);
    assert.equal(context.fitRaster(1,1,max,4096), null);
  }
});

test('Pinterest imports respect the limit, canonical IDs, retries and existing local copies', () => {
  for (const n of [499,500,501]) {
    const pins = Array.from({length:n},(_,i)=>({path:'https://www.pinterest.com/pin/'+(i+10000)+'/'}));
    const result = context.pinterestSelection(pins,[],500);
    assert.equal(result.added.length,Math.min(500,n));
    assert.equal(context.pinterestSelection(pins,result.added,500).added.length,0);
    const partial = context.pinterestSelection(pins,[{path:'local.jpg',sourceUrl:'https://www.pinterest.com/pin/blue--10000/?x=1'}],500);
    assert.equal(partial.duplicates,1);
    assert.equal(partial.added[0].path,pins[1].path);
  }
});

test('OCR windows overlap, cover the sheet, honor per-pass budgets and deduplicate lines', () => {
  assert.equal(context.recognitionTiles(1999,1600).length,0);
  assert.equal(context.recognitionTiles(2000,1600).length,0);
  for (const [width,height] of [[2001,1600],[2305,1],[16000,12000],[800,8000]]) {
    const boxes = context.recognitionTiles(width,height);
    assert.ok(boxes.length>1 && boxes.length<=12);
    assert.equal(boxes[0][0],0);
    const [x,y,w,h] = boxes.at(-1);
    assert.equal(x+w,width);
    assert.equal(y+h,height);
    for (const [left,top,w,h] of boxes) {
      const ratio = Math.min(1,2304/Math.max(w,h),Math.sqrt(3_200_000/(w*h)));
      assert.ok(Math.floor(w*ratio)*Math.floor(h*ratio)<=3_200_000);
      assert.ok(left>=0 && top>=0 && left+w<=width && top+h<=height);
    }
  }
  assert.equal(context.mergeRecognition(['Scene 7\nLight','light\nScene  7']),'Scene 7 light');
});
