const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const path = require('node:path');
const fs = require('node:fs');
const source = fs.readFileSync(path.join(__dirname, '../board-sharing.js'), 'utf8');
const { createSharePlan, attachShareOriginal, shareCounts } = vm.runInNewContext(
  source + '\n;({createSharePlan, attachShareOriginal, shareCounts})', { structuredClone, URL });
const link = card => card.sourceUrl || card.path;

test('sharing warns about old filenames only for aliases or matching candidates', () => {
  const warn = vm.runInNewContext(source + '\n;mayShareFilenames');
  const a = { type: 'image', path: 'C:\\refs\\bird.JPG' };
  const b = { type: 'image', path: 'D:/shots/still.jpg' };
  const local = [a, b].map(({path}) => ({path, bytes: 500}));
  assert.equal(warn([a, b], local), true);
  assert.equal(warn([a, a], local), false);
  assert.equal(warn([a, {...b, type: 'file'}], local), false);
  assert.equal(warn([a, b], [local[0], {...local[1], bytes: 499}]), false);
  assert.equal(warn([{...a, assetLabel:'bird-copy.JPG'}], []), true);
});

test('sharing preserves the current scene, per-card metadata, source links and layer order', () => {
  const scene = { sections: [{ name: 'Motion' }], elements: [
    { type: 'text', path: 'https://example.org/plain-text' },
    { type: 'video', path: 'https://example.org/1.mp4', sourceUrl: 'https://example.org/post', x: 10,
      videoNotes: [{ time: 3, text: 'Pose' }], loopPairs: [[3, 5]], sectionId: 's', groupId: 'g' },
    { type: 'video', path: 'https://example.org/1.mp4', sourceUrl: 'https://example.org/second', x: 50 },
    { type: 'image', path: 'C:/photo.jpg', sourceUrl: 'https://example.org/original' },
    { type: 'website', path: 'https://example.org', offlinePreview: 'preview' }
  ] };
  const original = structuredClone(scene);
  const plan = createSharePlan(scene, scene.elements, link);
  assert.equal(plan.rows.length, 2);
  assert.deepEqual({ ...shareCounts(plan) }, { embedded: 2, online: 2, preview: 1 });
  assert.throws(() => attachShareOriginal(plan.rows[0], { bytes: 0 }));
  attachShareOriginal(plan.rows[0], { bytes: 700, path: 'temp.mp4' });
  assert.deepEqual({ ...shareCounts(plan) }, { embedded: 4, online: 0, preview: 1 });
  const expected = structuredClone(scene);
  expected.elements[1].path = expected.elements[2].path = 'temp.mp4';
  assert.deepEqual(plan.copy, expected);
  assert.deepEqual(scene, original);
});

test('different attachments on the same post must not collapse into one file', () => {
  const post = 'https://x.com/user/status/123';
  const scene = {elements: [1, 2].map(i => ({type: 'video', path: post, src: 'https://media.example/' + i + '.mp4'}))};
  const plan = createSharePlan(scene, scene.elements, link);
  assert.equal(plan.rows.length, 2);
  attachShareOriginal(plan.rows[1], {path: 'second.mp4', bytes: 2});
  assert.equal(plan.copy.elements[0].path, post);
  assert.equal(plan.copy.elements[1].sourceUrl, post);
  assert.equal(plan.copy.elements[1].src, undefined);
  assert.equal(scene.elements[1].path, post);
});
