# Save-all and Recovery Fixes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Close the two data-safety gaps found in Frame 2.9.39: typed note text lost during Save all, and recovery drafts retaining undone content after a tab switch.

**Architecture:** Guard note editing while a board action is busy and re-check dirtiness at the end of `closeWindow`; include in-flight recovery writes in the `suspend()` recapture decision so the sequential queue writes the current revision last.

**Tech Stack:** Vanilla JS classic scripts, `node:test` with `vm` fixtures, Tauri app build.

**Spec:** `docs/superpowers/specs/2026-12-25-save-recovery-fixes-design.md`

## Global Constraints

- Only `renderer.js`, `board-tabs.js`, `board-health.js`, `tests/tabs.test.cjs`, `tests/safety.test.cjs` change.
- No storage/format/key changes; no version bump, changelog or release tag.
- Existing recovery retry tests keep passing.
- Commit per task; do not push until final QA passes. No subagents inside tasks.

---

### Task 1: Save all cannot lose a typed note

**Files:**
- Modify: `renderer.js:6593-6595` (`editNote`)
- Modify: `board-tabs.js:204-213` (`closeWindow`)
- Test: `tests/tabs.test.cjs`

**Interfaces:**
- Consumes existing globals `busy`, `canvasLocked`, `editingNote`, `finishNote`, `dirty`, `tabs`, `save`.
- Produces: `editNote` returns immediately when `busy || canvasLocked`; `closeWindow` aborts closing if `finishNote()`/late edits leave any tab dirty.

- [ ] **Step 1: Write failing tests in `tests/tabs.test.cjs`**

Add after the existing test:

```js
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
```

- [ ] **Step 2: Run them and confirm the open-note test fails**

```powershell
node --test tests/tabs.test.cjs
```
Expected: `Save all commits an open note and stays open if it made the tab dirty` fails (`finishNote` never called, window closes). The first test passes as a regression guard because the loop already re-checks `dirty(tab)` after each save.

- [ ] **Step 3: Guard `editNote`**

In `renderer.js` change the first line of `editNote`:

```js
function editNote(item, position) {
  if (busy || canvasLocked) return;
```

- [ ] **Step 4: Re-check dirtiness before closing**

In `board-tabs.js` `closeWindow()`, after the save loop and the existing `if (tabs.some(dirty)) return;` inside the `answer === 'save'` branch, add before the closing brace of that branch (i.e., right after the loop's own check):

```js
      if (editingNote) finishNote();
      if (tabs.some(dirty)) return;
```

so the branch reads:

```js
    if (answer === 'save') {
      for (const tab of tabs.filter(dirty)) {
        activate(tab);
        await save();
        if (dirty(tab)) return;
      }
      if (editingNote) finishNote();
      if (tabs.some(dirty)) return;
    } else if (answer !== 'discard') return;
```

- [ ] **Step 5: Green and full frontend tests**

```powershell
node --test tests/tabs.test.cjs; if ($?) { node --test "tests/*.test.cjs" }
```
Expected: all pass.

- [ ] **Step 6: Commit (no push)**

```powershell
git add renderer.js board-tabs.js tests/tabs.test.cjs
git commit -m "Keep typed notes safe during Save all"
```

---

### Task 2: Recovery recaptures the current state after Undo during an in-flight write

**Files:**
- Modify: `board-health.js:209-224` (`suspend`)
- Test: `tests/safety.test.cjs`

**Interfaces:**
- Consumes existing `pending`, `lastRevision`, `epoch`, `queue`, `snapshot`, `getRevision`, `isDirty`.
- Produces: `suspend()` enqueues the current snapshot when a recovery write is still in flight, even if the revision equals `lastRevision`.

- [ ] **Step 1: Write failing tests in `tests/safety.test.cjs`**

Add at the end:

```js
test('switching tabs after Undo recaptures while an older write is still in flight', async () => {
  let release;
  const { model, recovery, tick } = harness(n =>
    n === 2 ? new Promise(resolve => { release = resolve; }) : undefined);
  await tick(4500);
  model.revision = 2;
  recovery.update();
  await tick(4500);
  model.revision = 1;
  recovery.update();
  recovery.suspend();
  release();
  await settle();
  await settle();
  assert.deepEqual(model.writes, [1, 2, 1]);
});

test('switching tabs with no write in flight does not rewrite the current revision', async () => {
  const { model, recovery, tick } = harness();
  await tick(4500);
  recovery.suspend();
  await settle();
  assert.deepEqual(model.writes, [1]);
});
```

- [ ] **Step 2: Run and confirm the first new test fails**

```powershell
node --test tests/safety.test.cjs
```
Expected: `switching tabs after Undo...` fails with `[1, 2]` instead of `[1, 2, 1]`; the second passes.

- [ ] **Step 3: Include in-flight writes in the suspend check**

In `board-health.js` `suspend()` replace:

```js
      if (!available || !isDirty() || getRevision() === lastRevision) return;
```
with:
```js
      if (!available || !isDirty() || (getRevision() === lastRevision && !pending)) return;
```

- [ ] **Step 4: Green and full frontend tests**

```powershell
node --test tests/safety.test.cjs; if ($?) { node --test "tests/*.test.cjs" }
```
Expected: all pass.

- [ ] **Step 5: Commit (no push)**

```powershell
git add board-health.js tests/safety.test.cjs
git commit -m "Recapture recovery drafts after Undo during a write"
```

---

### Task 3: QA, build and push

- [ ] **Step 1: Full checks**

```powershell
node --test "tests/*.test.cjs"; if ($?) { $env:CARGO_HOME = "$env:LOCALAPPDATA\FrameBuild\cargo"; $env:RUSTUP_HOME = "$env:LOCALAPPDATA\FrameBuild\rustup"; $env:Path = "$env:CARGO_HOME\bin;$env:Path"; cargo test --locked --manifest-path src-tauri/Cargo.toml }
```

- [ ] **Step 2: Build and smoke-test the packaged app**

Stop Frame first (`Get-Process Frame -ErrorAction SilentlyContinue | Stop-Process -Force`), then `npm.cmd run package`, open `out\frame-2.9.39\Frame.exe`; check that opening/editing a note normally still works, Save all with clean tabs closes, and Save all with an unsaved note commits the note. Leave the build open.

- [ ] **Step 3: Push**

```powershell
git status --short; git push origin main
```

- [ ] **Step 4: Open build for the user**

```powershell
Get-Process Frame -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process -FilePath "D:\PersonalWorks\Frame\out\frame-2.9.39\Frame.exe"
```

## Self-review

- Spec coverage: Bug 1 (Task 1), Bug 2 (Task 2), verification (Task 3).
- Names match existing fixture (`editingNote`, `finishNote`, `pending`, `lastRevision`).
- Existing tests unaffected: `suspend` change only adds a recapture when `pending` is true; no-pending path unchanged.
