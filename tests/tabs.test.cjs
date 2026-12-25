'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

function setup() {
  const source = fs.readFileSync(path.join(__dirname,'..','board-tabs.js'),'utf8');
  const noop = () => {};
  const actions = [];
  const strip = { addEventListener:noop, replaceChildren(...nodes) { this.children=nodes; } };
  const bar = { querySelector: () => strip };
  let done;
  const dialog = {
    querySelector: () => ({}),
    addEventListener: (_,fn) => {done = fn;},
    showModal() { this.returnValue='save'; done(); },
  };
  const context = {
    api: {
      markDirty: value => actions.push(['dirty',value]),
      windowAction: value => actions.push(['window',value]),
      releaseBoardMedia: value => actions.push(['release',value]),
    },
    localStorage:{ getItem:()=>null, setItem:noop },
    document:{ body:{classList:{toggle:noop}},createElement:()=>({setAttribute:noop,addEventListener:noop,scrollIntoView:noop}) },
    element: () => dialog,
    boardPath:'A.frame', revision:1,savedRevision:0,packageLease:'A',diskRevision:'a',restoredVersion:false,
    libraryPositions:{},showCanvasWelcome:false,boardRecovery:{suspend:noop,resume:noop,reset:noop},canvasLocked:false,
    undoStack:[],redoStack:[],lastRepeatableEdit:null,items:[],view:{},gesture:null, layoutGapDrag:null, cornerDrag:null,
    pendingAutoLayout:null,installingUpdate:false,savingOfflinePreview:false,capturingFrame:false,downloadingOriginal:false,
    editingNote:null,adjustOpen:false,sectionFocus:null,
    board:{focus:noop}, organization:{exitIsolation:noop, setData:noop},closeLoop:noop,renderView:noop,refreshDirty:noop,
    setSelection:noop,referenceSizeLimits:noop,historyState:()=>({items:[],selected:[]}),
    clearBoard() { Object.assign(context,{boardPath:null, revision:0, savedRevision:0, packageLease:null}); },
  };
  const tabs = vm.runInNewContext(source+'\ncreateBoardTabs',context)(bar);
  tabs.create();
  Object.assign(context,{boardPath:'B.frame',revision:2,packageLease:'B'});
  return {context,tabs,actions};
}

for (const error of [false,true]) {
  test('Save all keeps every tab on ' + (error ? 'failure' : 'cancellation') + ' in the second tab', async () => {
    const {context,tabs,actions} = setup();
    const saves = [];
    context.save = async () => {
      saves.push(context.boardPath);
      if (saves.length===2) {
        if (error) throw Error('disk full');
        return;
      }
      context.savedRevision = context.revision;
    };
    if (error) await assert.rejects(tabs.closeWindow(),/disk full/);
    else await tabs.closeWindow();
    assert.deepEqual(saves,['A.frame','B.frame']);
    assert.equal(tabs.count,2);
    assert.equal(context.boardPath,'B.frame');
    assert.equal(context.savedRevision,0);
    assert.equal(context.revision,2);
    assert.equal(context.packageLease,'B');
    assert.deepEqual(actions,[]);
    tabs.select(0);
    assert.equal(context.savedRevision,1);
    assert.equal(context.packageLease,'A');
    assert.ok(tabs.anyOtherDirty());
    await tabs.closeWindow();
    assert.deepEqual(saves,['A.frame','B.frame','B.frame']);
    assert.deepEqual(actions,[['dirty',false],['window','close']]);
  });
}

test('Save all stays open when an edit arrives during the last save', async () => {
  const {context,tabs,actions} = setup();
  const saves = [];
  context.save = async () => {
    saves.push(context.boardPath);
    context.savedRevision = context.revision;
    if (saves.length === 2) context.revision++;
  };
  await tabs.closeWindow();
  assert.deepEqual(saves,['A.frame','B.frame']);
  assert.equal(tabs.count,2);
  assert.deepEqual(actions,[]);
});

test('Save all commits an open note and stays open if it made the tab dirty', async () => {
  const {context,tabs,actions} = setup();
  let finished = 0;
  const saves = [];
  context.finishNote = () => {
    if (!context.editingNote) return;
    context.editingNote = null;
    finished++;
    context.revision++;
  };
  context.save = async () => {
    saves.push(context.boardPath);
    context.savedRevision = context.revision;
    if (saves.length === 2) context.editingNote = {};
  };
  await tabs.closeWindow();
  assert.equal(finished,1);
  assert.equal(context.editingNote,null);
  assert.equal(tabs.count,2);
  assert.deepEqual(actions,[]);
});
