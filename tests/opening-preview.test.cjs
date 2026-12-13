'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const source = fs.readFileSync(require('node:path').join(__dirname, '../image-viewport.js'), 'utf8');

function fixture() {
  const open = Promise.withResolvers(), decode = Promise.withResolvers();
  const board = { clientWidth: 800, clientHeight: 600, inert: false, append(node) { this.layer = node; } };
  const document = { createElement: () => ({
    style: { setProperty() {} }, setAttribute() {}, append() {},
    decode: () => decode.promise, remove() { delete board.layer; },
  }) };
  const read = vm.runInNewContext(source + '\nreadBoardWithPreview', { document, crypto: require('node:crypto') });
  const api = {
    async watchBoardPreview(id, show) {
      this.show = () => show({ scale: 1, images: [{ x: 0, y: 0, width: 25, height: 25, jpeg: 'test' }] });
      return () => { this.stopped = true; };
    },
    openBoard(path, request) { this.request = request; return open.promise; },
  };
  return { board, api, open, decode, read: allowed => read(api, board, 'test.frame', allowed) };
}

const tick = () => new Promise(resolve => setImmediate(resolve));

test('read-only loading layer disappears on a failed open without making partial cards', async () => {
  const f = fixture();
  const result = f.read(() => true);
  await tick();
  assert.equal(f.api.request.width, 800);
  f.api.show();
  f.decode.resolve();
  await tick();
  assert.ok(f.board.layer && f.board.inert);
  f.open.reject(Error('Invalid archive'));
  await assert.rejects(result, /Invalid archive/);
  assert.ok(f.api.stopped && !f.board.layer && !f.board.inert);
});

test('late decode, resizing and editing during load cannot cover the board', async () => {
  for (const reason of ['settled', 'resize', 'edit', 'existing']) {
    const f = fixture();
    let available = reason !== 'existing';
    const result = f.read(() => available);
    await tick();
    if (!available) assert.equal(f.api.request, undefined);
    else f.api.show();
    if (reason === 'settled') { f.open.resolve(42); await result; }
    if (reason === 'resize') f.board.clientWidth++;
    if (reason === 'edit') available = false;
    f.decode.resolve();
    await tick();
    assert.ok(!f.board.inert && !f.board.layer);
    f.open.resolve(42);
    assert.equal(await result, 42);
  }
});
