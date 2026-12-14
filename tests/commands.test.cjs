'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const code = ['board-search.js', 'commands.js', 'canvas-view.js'].map(f => readFileSync(join(__dirname, '..', f), 'utf8')).join('\n');
const { matchCommands, canUseWhenLocked } = runInNewContext(code + '\n;({ matchCommands, canUseWhenLocked })');

test('native click-through exit clears the active hint and restores 100% opacity', async () => {
  const setup = runInNewContext(code + '\n;setupWindowOverlay');
  const element = () => ({ addEventListener(key, handler) { this[key] = handler; } });
  const pass = element(), range = element(), apply = element(), output = {};
  const fields = { 'input[type=checkbox]': pass, 'input[type=range]': range,
    '#overlay-apply': apply, '#overlay-reset': element(), output };
  const dialog = { ...element(), querySelector: key => fields[key], showModal() {}, close() {} };
  let exit;
  const calls = [], hints = [];
  const overlay = setup(dialog, {
    setOverlay: async (...args) => calls.push(args),
    onOverlayReset: handler => { exit = handler; },
  }, hint => hints.push(hint));
  overlay.open();
  pass.checked = true;
  range.valueAsNumber = 65;
  await apply.click();
  assert.deepEqual(calls, [[65, true]]);
  assert.equal(overlay.active, true);
  assert.match(hints.at(-1), /Ctrl\+Alt\+F9/);
  exit();
  assert.equal(overlay.active, false);
  assert.match(hints.at(-1), /Click-through off/);
  exit();
  assert.equal(hints.length, 2);
  overlay.open();
  assert.equal(output.value, '100%');
  assert.equal(pass.checked, false);
});
test('commands match Vietnamese names, alternative terms and reassigned shortcuts', () => {
  const entries = [
    { action:'view-1', name:'Đèn trên đường' },
    { action:'auto-layout', name:'Auto layout', key:'Ctrl + Shift + A' },
    { action:'fit', name:'Fit board', key:'F' },
    { action:'copy', name:'Copy references', reason:'Select a card' },
  ];
  const first = query => matchCommands(entries, query, ['fit'])[0]?.action;
  assert.equal(first('den duong'), 'view-1');
  assert.equal(first('pack'), 'auto-layout');
  assert.equal(first('ctrl+shift+a'), 'auto-layout');
  assert.equal(first(''), 'fit');
  assert.equal(first('nothing matches'), undefined);
  assert.equal(first('copy'), 'copy');
});
test('view-only commands do not expose board changes', () => {
  for (const key of ['lock-canvas','presentation','view-2','copy','find','open-original','fit']) assert.ok(canUseWhenLocked(key));
  for (const key of ['delete','redo','paste','drop','duplicate','replace-link','section-tool','loop-toggle','trim','video-snapshot','layer-front']) {
    assert.ok(!canUseWhenLocked(key), key);
  }
});

test('presentation uses selected sections once, excluding unrelated and hidden cards', () => {
  const make = runInNewContext(code + '\n;createCanvasViewer', {
    document: { body: { classList: { add() {}, remove() {} } } },
    window: { addEventListener() {} },
  });
  const label = {};
  const overlay = { querySelector: key => key === 'output' ? label : { addEventListener() {} },
    addEventListener() {}, focus() {}, showModal() {}, close() {} };
  const loose = { node: {} }, inside = { sectionId: 'a', node: {} };
  const section = { id: 'a', width: 234 };
  const slides = [], isolated = [];
  const selection = new Set();
  const boxes = [section];
  const viewer = make({ overlay, camera: {}, getCards: () => [loose, inside],
    selection: () => selection, getSections: () => boxes, showBox: ([box]) => slides.push(box),
    draw() {}, setSlide: item => isolated.push(item) });
  const expect = (first, count) => {
    viewer.start('presentation');
    assert.equal(slides.pop(), first);
    assert.equal(isolated.pop(), first);
    assert.equal(label.textContent, '1 / ' + count);
    viewer.stop();
    assert.equal(isolated.pop(), null);
  };
  inside.node.hidden = true;
  expect(section, 1);
  inside.node.hidden = false;
  selection.add(inside);
  expect(section, 1);
  selection.add(loose);
  expect(section, 2);
  boxes.push({ id: 'b' });
  expect(section, 3);
  boxes.length = 0;
  expect(loose, 2);
  selection.clear();
  expect(loose, 2);
});
