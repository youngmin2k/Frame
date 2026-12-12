'use strict';
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const code = ['board-search.js', 'commands.js', 'canvas-view.js'].map(f => readFileSync(join(__dirname, '..', f), 'utf8')).join('\n');
const { matchCommands, canUseWhenLocked } = runInNewContext(code + '\n;({ matchCommands, canUseWhenLocked })');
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