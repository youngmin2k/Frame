'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = name => fs.readFileSync(path.resolve(__dirname, '..', name), 'utf8');
const renderer = read('renderer.js');
const api = vm.runInNewContext(renderer.slice(renderer.indexOf('function paletteLab('), renderer.indexOf('function renderImagePalette(')) +
  read('visual-search.js') + '\n({FrameVisual,paletteLab})');
const { matches, descriptor, similarity } = api.FrameVisual;

test('color and ratio use source dimensions, excluding transparent RGB', () => {
  const pixels = new Uint8Array(4096);
  for (let i = 0; i < 1024; i++) pixels.set(i < 512 ? [220,40,50,255] : [0,230,20,0], i*4);
  const info = { width: 3840, height: 2160, ...descriptor(pixels) };
  assert.ok(matches(info, { orientation: 'landscape', ratio: 16/9, resolution:3840, near:api.paletteLab([225,45,50]) }));
  assert.ok(!matches(info, { near:api.paletteLab([0,230,20]) }));
  assert.ok(!matches(info, { resolution:3841 }));
  assert.ok(!matches(info, { ratio: 4/3 }));
  assert.ok(!matches(null,{orientation:'square'}));
  assert.ok(matches(null,{}));
});

test('similarity is symmetric, ignores hidden colors and excludes blank images', () => {
  const values = new Uint8Array(4096);
  const empty = descriptor(values);
  for (let i = 0; i < 512; i++) values.set([0,50,220,255],i*4);
  const a = {width:36,height:24,...descriptor(values)};
  for (let i = 512; i < 1024; i++) values.set([0,50,220,0],i*4);
  const b = {...a,...descriptor(values)};
  assert.equal(similarity(a,b),0);
  assert.equal(similarity(empty,b),Infinity);
  const c = {width:36,height:24,...descriptor(new Uint8Array([...values.slice(2048), ...values.slice(0,2048)]))};
  assert.equal(similarity(a,c),similarity(c,a));
  assert.ok(similarity(a,c)>0);
});
