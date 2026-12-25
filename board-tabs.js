'use strict';

// The DOM belongs to the foreground tab. Park data and keep the native lease,
// not a second live tree of players, object URLs and WebGL canvases.
function createBoardTabs(bar) {
  const tabs = [{}];
  const strip = bar.querySelector('[role=tablist]');
  let active = tabs[0], switching = false, last = '';
  const storage = 'frame.session.paths';
  let previous = [];
  try {
    const saved = JSON.parse(localStorage.getItem(storage));
    if (Array.isArray(saved)) previous = saved.filter(path => typeof path === 'string' && /\.(frame|purgif)$/i.test(path));
  } catch {}

  const dirty = tab => tab === active ? revision !== savedRevision : tab.state.revision !== tab.state.savedRevision;
  const pathOf = tab => tab === active ? boardPath : tab.state.boardPath;
  const label = tab => (tab === active ? restoredVersion : tab.state.restoredVersion) ? 'Previous version' : pathOf(tab)?.split(/[\\/]/).pop().replace(/\.(frame|purgif)$/i, '') || 'Untitled board';
  const anyOtherDirty = () => tabs.some(tab => tab !== active && dirty(tab));

  function render() {
    if (switching) return;
    const paths = tabs.map(pathOf);
    const id = JSON.stringify([tabs.indexOf(active), paths, tabs.map(dirty), tabs.map(label)]);
    if (id === last) return;
    last = id;
    const named = paths.filter(Boolean);
    if (named.length) {
      try { localStorage.setItem(storage, JSON.stringify(named)); } catch {}
    }
    bar.hidden = tabs.length < 2;
    document.body.classList.toggle('multiple-boards', !bar.hidden);
    strip.replaceChildren(...tabs.map((tab, index) => {
      const button = document.createElement('button');
      button.className = 'ui-tab';
      button.type = 'button';
      button.setAttribute('role', 'tab');
      button.setAttribute('aria-selected', String(tab === active));
      button.setAttribute('aria-controls', 'board');
      button.tabIndex = tab === active ? 0 : -1;
      button.title = pathOf(tab) || label(tab);
      button.textContent = (dirty(tab) ? '• ' : '') + label(tab);
      button.addEventListener('click', () => run('switch-tab', index));
      button.addEventListener('auxclick', event => { if (event.button === 1) run('close-tab', index); });
      return button;
    }));
    if (!bar.hidden) strip.children[tabs.indexOf(active)].scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  strip.addEventListener('wheel', event => {
    if (event.deltaY && strip.scrollWidth > strip.clientWidth) {
      event.preventDefault();
      strip.scrollLeft += event.deltaY;
    }
  }, { passive: false });
  strip.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
      (tabs.indexOf(active) + (event.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length;
    run('switch-tab', index).then(() => strip.children[tabs.indexOf(active)]?.focus());
  });

  function capture() {
    const scene = historyState();
    for (const [index, card] of scene.items.entries()) {
      const item = items[index];
      if (isVideo(item)) {
        card.time = item.pausedVideoTime ?? item.resumeVideoAt ?? (item.type === 'video' && item.media.readyState ? item.media.currentTime : item.time);
        card.muted = item.muted;
        card.videoPaused = item.videoPaused;
        card.marqueePlayback = item.marqueePlayback;
        if (item.type === 'video' && card.time > 0) card.resumeVideoAt = card.time;
      } else if (item.type === 'audio') {
        card.resumeAudioAt = item.soundMedia.currentTime || item.resumeAudioAt;
        card.muted = item.muted;
      }
    }
    const state = { scene, camera: { ...view }, boardPath, packageLease, diskRevision, restoredVersion,
      savedRevision, revision, libraryPositions, showCanvasWelcome, boardRecovery, canvasLocked,
      undo: undoStack.slice(), redo: redoStack.slice(), lastRepeatableEdit };
    boardRecovery.suspend();
    return state;
  }

  function restore(state) {
    ({ boardPath, packageLease, diskRevision, restoredVersion, savedRevision, revision, libraryPositions,
       showCanvasWelcome, boardRecovery, lastRepeatableEdit } = state);
    const { scene } = state;
    sectionFocus = scene.sectionFocus;
    organization.setData(scene);
    Object.assign(view, state.camera);
    undoStack.push(...state.undo);
    redoStack.push(...state.redo);
    const ids = new Set(scene.selected);
    const limits = referenceSizeLimits();
    for (const data of scene.items) {
      addItem({ ...data, sourceIndex: libraryPositions.get(data.id) }, undefined, data.id, limits);
    }
    setSelection(items.filter(item => ids.has(item.id)), scene.selectedSections);
    scene.items.forEach((card, i) => {
      if (card.muted === false) {
        items[i].muted = false;
        applySound(items[i]);
        refreshSoundButton(items[i]);
      }
      if (!isVideo(card)) return;
      items[i].time = card.time;
      items[i].videoPaused = card.videoPaused;
      items[i].marqueePlayback = card.marqueePlayback;
      syncVideoPlayback(items[i]);
    });
    if (state.canvasLocked) setCanvasLock(true);
    renderView();
    boardRecovery.resume();
  }

  function allowed() {
    return !switching && !gesture && !layoutGapDrag && !cornerDrag && !pendingAutoLayout &&
      !installingUpdate && !savingOfflinePreview && !capturingFrame && !downloadingOriginal &&
      !items.some(item => item.extractingPalette);
  }

  function activate(next, { discard = false, opened } = {}) {
    if (active === next) return;
    if (!allowed()) throw Error('Finish the current action before switching boards.');
    if (editingNote) finishNote();
    closeLoop();
    if (adjustOpen) closeAdjustPanel({ restoreView: true });
    organization.exitIsolation();
    const current = active;
    const parked = capture();
    const target = next.state;
    switching = true;
    try {
      current.state = parked;
      clearBoard(true);
      active = next;
      if (opened) loadBoard(opened);
      else if (target) restore(target);
      else showCanvasWelcome = false;
      if (!tabs.includes(next)) tabs.push(next);
      delete next.state;
      if (discard) {
        tabs.splice(tabs.indexOf(current), 1);
        dispose(current);
      }
    } catch (error) {
      // Do not release either parked session if rebuilding the foreground fails.
      clearBoard(true);
      active = current;
      restore(parked);
      delete current.state;
      throw error;
    } finally {
      switching = false;
      refreshDirty();
      board.focus({ preventScroll: true });
    }
  }

  function dispose(tab) {
    const { boardRecovery, packageLease } = tab.state;
    boardRecovery.reset();
    if (packageLease) api.releaseBoardMedia?.(packageLease);
    delete tab.state;
  }

  function find(path) {
    return path && tabs.find(tab => libraryBoardKey(pathOf(tab)) === libraryBoardKey(path));
  }

  async function close(index) {
    const tab = tabs[index] || active;
    if (!allowed()) return;
    if (dirty(tab) && !await api.confirmDiscard('Close ' + label(tab) + ' without saving')) return;
    if (tab === active) {
      if (tabs.length === 1) { clearBoard(); return; }
      activate(tabs[tabs.indexOf(tab) + 1] || tabs[tabs.indexOf(tab) - 1], { discard: true });
    } else {
      tabs.splice(tabs.indexOf(tab), 1);
      dispose(tab);
      refreshDirty();
    }
  }

  async function restorePrevious() {
    let failed = 0;
    for (const path of previous) {
      if (find(path)) continue;
      try { await openBoardPath(path); } catch { failed++; }
    }
    if (failed) toast(failed + ' boards unavailable. Other tabs stayed open.');
  }

  async function closeWindow() {
    if (tabs.length < 2 || !tabs.some(dirty)) return api.windowAction('close');
    const dialog = element('close-boards');
    dialog.querySelector('p').textContent = tabs.filter(dirty).map(label).join(' · ');
    dialog.returnValue = '';
    const choice = new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue), { once: true }));
    dialog.showModal();
    const answer = await choice;
    if (answer === 'save') {
      for (const tab of tabs.filter(dirty)) {
        activate(tab);
        await save();
        if (dirty(tab)) return;
      }
      if (editingNote) finishNote();
      if (tabs.some(dirty)) return;
    } else if (answer !== 'discard') return;
    await api.markDirty(false);
    try { await api.windowAction('close'); }
    catch (error) { refreshDirty(); throw error; }
  }

  return {
    render, anyOtherDirty, close, closeWindow, restorePrevious,
    get previous() { return previous.length > 0; },
    get count() { return tabs.length; },
    get switching() { return switching; },
    otherPaths: () => tabs.filter(t => t !== active).map(pathOf).filter(Boolean),
    focus(path) { const tab = find(path); if (!tab) return false; activate(tab); return true; },
    open(result) {
      if (this.focus(result.filePath)) {
        if (result.packageLease) api.releaseBoardMedia?.(result.packageLease);
      } else if (!items.length && !boardPath && !dirty(active) && !undoStack.length && !redoStack.length) {
        loadBoard(result);
      } else activate({}, { opened: result });
    },
    create: () => activate({}),
    select(index) { if (tabs[index]) activate(tabs[index]); },
    cycle(step) { activate(tabs[(tabs.indexOf(active) + step + tabs.length) % tabs.length]); },
  };
}
