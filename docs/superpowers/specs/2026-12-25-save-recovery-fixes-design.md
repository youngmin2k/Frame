# Save-all and Recovery Fixes — Design

**Date:** 2026-12-25
**Findings:** Review of Frame 2.9.39 (`787e2c7`).

## Bug 1 — Save all can close while a note is being typed

**Cause:** `closeWindow()` awaits each tab save. During that await the user can still double-click a note and begin editing. Note text only becomes board state when editing ends (`finishNote`), so after the save returns Frame sees no dirty tab and closes the window; the typed text is lost.

**Fix:**
- `renderer.js` `editNote()`: refuse to start editing while `busy` (board save/open/close in progress) or `canvasLocked`.
- `board-tabs.js` `closeWindow()`: after the save loop and before closing, finish any open note editor (`if (editingNote) finishNote()`) and re-check `tabs.some(dirty)`; if a late change appeared, keep the window open instead of closing.

## Bug 2 — Recovery can keep content the user undid

**Cause:** `boardRecovery.suspend()` returns early when `getRevision() === lastRevision`, but `lastRevision` is only updated after a write finishes. If recovery write R2 is still in flight and the user undoes back to R1 then switches tabs, R2 still lands on disk while the R1 recapture is skipped.

**Fix:**
- `board-health.js` `suspend()`: skip the final recapture only when no write is in flight — add `&& !pending` to the early-return condition. The recovery queue is sequential, so the recapture runs after the in-flight write and writes the current state.

## Scope and constraints

- Only `renderer.js`, `board-tabs.js`, `board-health.js` and tests change.
- No storage format, key, or recovery file changes.
- No version bump, changelog or release tag; push through `origin` after validation.
- Existing recovery retry/backoff tests must keep passing.

## Testing

- `tests/tabs.test.cjs`: Save all aborts close when state changes during the last save or when an open note commits at the end.
- `tests/safety.test.cjs`: switching tabs while an older write is in flight recovers the current (undone) revision; no redundant write when nothing is pending.
- Full `node --test`, `cargo test`, `npm run package`, packaged-app smoke of Save all and recovery.
