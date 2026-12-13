'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const createIndex = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'library-visual-index.js'), 'utf8')
  + '\ncreateLibraryVisualIndex', { setTimeout, clearTimeout, Int8Array });
const key = n => String(n).padStart(43, 'a');
const descriptor = {
  digest: key(1), bytes: 2048, width: 80, height: 60,
  colors: [[.34,-.18,.05]], edges: new Array(112).fill(-1),
};

test('visual index deduplicates by digest and never follows paths or stale slots', async () => {
  const index = createIndex(null);
  await index.load();
  const a = { packed: true, key: key(10), board:'old.frame' };
  const b = { packed: true, key: key(11) };
  index.remember(a, {...descriptor, url:'private', name:'example'});
  index.remember(b, descriptor);
  assert.equal(index.size,1);
  assert.equal(index.get(a),index.get(b));
  assert.equal(index.get({...a,board:'renamed.frame'}).digest,descriptor.digest);
  assert.equal(index.get({...a,key:key(12)}),undefined);
  assert.equal(index.get({...a,packed:false}),undefined);
  assert.equal(index.get(a).url,undefined);
  assert.equal(index.get(a).name,undefined);
  assert.deepEqual([...index.get(a).edges],descriptor.edges);
  await index.flush();
  await index.clear();
  assert.equal(index.get(a),undefined);
  assert.equal(index.size,0);
});

test('cache rejects damaged and oversize samples and accepts transparent images', async () => {
  const index = createIndex({open() { throw Error('storage blocked'); }});
  await index.load();
  const entry = {packed:true,key:key(10)};
  for (const bad of [{digest:'invalid'}, {width:16385}, {height:0}, {bytes:24*1024*1024+1},
    {edges:[]}, {colors:[[1,Infinity,1]]}, {edges: new Array(112).fill(2)}]) {
    index.remember(entry,{ ...descriptor,...bad });
    assert.equal(index.size,0);
  }
  index.remember(entry,{...descriptor,colors:[],edges:undefined});
  assert.equal(index.size,1);
  assert.equal(index.byDigest(descriptor.digest).colors.length,0);
  await index.flush();
});

test('moving one board at capacity does not evict descriptors from unchanged boards', async () => {
  const small = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'library-visual-index.js'), 'utf8')
    .replace('limit = 50000', 'limit = 3') + '\ncreateLibraryVisualIndex', {setTimeout, clearTimeout, Int8Array});
  const index = small(null);
  const card = n => ({ packed:true, key:key(n) });
  for (const n of [1,2,3]) index.remember(card(n), {...descriptor,digest:key(n)});
  await index.flush();
  await index.prepare([1,2,4].map(n => ({entry:card(n)})));
  index.remember(card(4), index.byDigest(key(3)));
  assert.deepEqual([1,2,4].map(n => index.get(card(n))?.digest), [1,2,3].map(key));
  assert.equal(index.get(card(3)),undefined);
  assert.equal(index.size,3);
  await index.flush();
});
