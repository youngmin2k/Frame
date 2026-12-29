'use strict';

// Native packages stay leased until a tab takes ownership or an open fails.
function createBoardFiles({ api, tabs, session, read, load, snapshot, exclusive, commitSave,
  commitRestore, chooseConflict, toast, hideProgress }) {
  async function progress(message, operation, action) {
    toast(message, 0, action);
    try { return await operation(); }
    finally { hideProgress(message); }
  }

  function releaseUnused(result) {
    if (result.packageLease && result.packageLease !== session().packageLease) {
      api.releaseBoardMedia?.(result.packageLease);
    }
  }

  function accept(result, { reload = false, requireComplete = false } = {}) {
    try {
      if (requireComplete && result.scene.skipped) {
        throw Error('Some cards could not be read. The current board is unchanged.');
      }
      if (reload) load(result);
      else tabs.open(result);
    } catch (error) {
      releaseUnused(result);
      throw error;
    }
  }

  async function openBoardPath(path, reload = false) {
    if (!reload && path && tabs.focus(path)) return true;
    const before = session();
    if (reload && before.dirty && !await api.confirmDiscard('Reload board from disk')) return false;
    const result = await progress('Opening board…', () => read(path));
    if (!result) return false;
    if (reload && (session().revision !== before.revision || session().boardPath !== before.boardPath)) {
      releaseUnused(result);
      toast('The board changed during reload. Your edits were kept.');
      return false;
    }
    accept(result, { reload });
    return true;
  }

  function recoverBoard(id) {
    return exclusive(async () => {
      const result = await api.openRecovery(id);
      if (!result) return false;
      accept(result);
      // A partial save cannot replace the original recovery snapshot.
      const complete = !result.scene.skipped;
      commitRestore({ recovery: complete ? id : undefined });
      if (complete) toast('Recovery copy opened. Save it as a new board.');
      return true;
    });
  }

  async function openVersionCopy(path, id, readOnly = false) {
    if (path !== session().boardPath) return false;
    return exclusive(async () => {
      const result = await api.restoreVersion(path, id);
      accept(result, { requireComplete: true });
      commitRestore({ version: true, readOnly });
      toast(readOnly ? 'Version preview · Unlock to edit a separate copy.' : 'Previous version opened. Save it as a new board.');
      return true;
    });
  }

  async function save(saveAs = false, copyOnly = false) {
    const before = session();
    // Link library offsets to the source that actually went to disk.
    const savedItems = before.items.map(({ id, type, path, sourceUrl }) => ({ id, type, path, sourceUrl }));
    const controller = new AbortController();
    let result;
    try {
      result = await progress('Saving board…', () => api.saveBoard(before.boardPath, snapshot(),
        saveAs, before.diskRevision, copyOnly || before.restoredVersion, tabs.otherPaths(),
        false, controller.signal), { label: 'Cancel', run: () => controller.abort() });
    } catch (error) {
      const cancelled = controller.signal.aborted
        || error?.name === 'AbortError'
        || /cancel/i.test(String(error?.message || error || ''));
      if (!cancelled) throw error;
      toast('Save cancelled');
      return;
    }
    if (!result) return;
    if (result.conflict) {
      const choice = await chooseConflict(result.filePath);
      if (choice === 'copy') return save(true, true);
      if (choice === 'reload') await openBoardPath(result.filePath, true);
      return;
    }
    // The legacy Electron bridge returns just the path.
    commitSave(result.filePath || result, result.diskRevision || null, savedItems, before.revision);
    if (result.historyWarning) toast('Board saved. Previous version unavailable. ' + result.historyWarning, 7500);
    else toast('Board saved');
  }

  return { save, openBoardPath, recoverBoard, openVersionCopy };
}
