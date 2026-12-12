'use strict';
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

function bridge(platform) {
  const window = { __TAURI__: { core: {}, event: { listen: () => Promise.resolve() } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'..','rust-bridge.js'),'utf8'), { window, navigator: {platform} });
  return window.frame;
}

test('Windows-only commands stay out of experimental Linux and Mac bridges', () => {
  const win = bridge('Win32');
  for (const platform of ['Linux x86_64', 'MacIntel']) {
    const api = bridge(platform);
    for (const key of ['setOverlay','recognizeCardText','libraryOcr','pickScreenColor','dragOriginalFiles',
      'captureWebsite','captureVideoCanvas','removeBackground','associateBoards','checkUpdate']) {
      assert.equal(typeof win[key],'function',key);
      assert.equal(api[key],undefined,key);
    }
    for (const key of ['openBoard','saveBoard','paste','scanLibrary','libraryAnalyze','versions','writeRecovery']) {
      assert.equal(typeof api[key],'function',key);
    }
  }
});
