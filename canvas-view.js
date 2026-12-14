'use strict';

const viewingActions = new Set([
  'lock-canvas', 'peek', 'presentation', 'present-views', 'saved-views', 'commands', 'find', 'board-menu',
  'hand', 'select', 'select-all', 'isolate', 'canvas-only', 'fit', 'zoom-in', 'zoom-out', 'zoom-reset',
  'copy', 'copy-media-image', 'open-original', 'open-local', 'image-export', 'export-selection',
  'switch-tab', 'cycle-tab', 'close-tab', 'restore-tabs', 'new', 'open', 'open-path', 'save', 'save-as', 'share-board', 'dialog-close',
  'pin', 'minimize', 'maximize', 'close', 'help', 'conserve-video', 'report-bug', 'check-updates',
  'open-library', 'versions', 'board-health', 'show-recovery', 'selection-menu', 'window-opacity',
]);
function canUseWhenLocked(action) {
  return viewingActions.has(action) || /^view-[1-9]$/.test(action);
}

function setupWindowOverlay(dialog, api, notify) {
  let opacity = 100, active = false, queue = Promise.resolve();
  const alpha = dialog.querySelector('input[type=range]');
  const pass = dialog.querySelector('input[type=checkbox]');
  const output = dialog.querySelector('output');
  const apply = dialog.querySelector('#overlay-apply');
  const reset = dialog.querySelector('#overlay-reset');
  const set = (value, through) => {
    queue = queue.catch(() => {}).then(() => api.setOverlay(value, through));
    return queue;
  };
  api.onOverlayReset?.(() => {
    const wasActive = active;
    opacity = 100;
    active = false;
    if (wasActive) notify('Click-through off · Opacity 100%', 2200);
  });
  alpha.addEventListener('input', () => {
    output.value = alpha.value + '%';
    set(alpha.valueAsNumber, false).catch(error => notify(String(error)));
  });
  reset.addEventListener('click', () => {
    pass.checked = false;
    alpha.value = '100';
    alpha.dispatchEvent(new Event('input'));
  });
  dialog.addEventListener('cancel', event => {
    if (apply.disabled) event.preventDefault();
    else set(opacity, false).catch(error => notify(String(error)));
  });
  apply.addEventListener('click', async () => {
    const value = alpha.valueAsNumber;
    const through = pass.checked;
    pass.disabled = alpha.disabled = apply.disabled = reset.disabled = true;
    try {
      await set(value, through);
      opacity = value;
      active = through;
      dialog.close();
      if (active) notify('Click-through on · Ctrl+Alt+F9 to exit', 6000);
    } catch (error) {
      await set(opacity, false).catch(() => {});
      dialog.close();
      notify(String(error), 6500);
    } finally {
      pass.disabled = alpha.disabled = apply.disabled = reset.disabled = false;
    }
  });
  return {
    get active() { return active; },
    async reset() { await set(100, false); opacity = 100; active = false; },
    open() {
      if (!api.setOverlay) return;
      alpha.value = String(opacity);
      output.value = opacity + '%';
      pass.checked = false;
      dialog.showModal();
    },
  };
}

function createCanvasViewer({ overlay, camera, getCards, selection, getViews, getSections, showBox, draw, notify, setSlide }) {
  const label = overlay.querySelector('output');
  const previous = overlay.querySelector('[data-step="-1"]');
  const next = overlay.querySelector('[data-step="1"]');
  let session;

  function stop() {
    if (!session) return;
    const { before, focus } = session;
    session = undefined;
    overlay.close();
    document.body.classList.remove('viewing-board');
    setSlide(null);
    Object.assign(camera, before);
    draw();
    focus?.focus({ preventScroll: true });
  }

  function show(index) {
    if (!session) return;
    const { slides, peek, views } = session;
    const card = slides[index];
    if (!card) return;
    session.index = index;
    if (views) {
      const point = session.center();
      Object.assign(camera, { x: point.x - card.x * card.scale, y: point.y - card.y * card.scale, scale: card.scale });
      draw();
    } else {
      setSlide(card);
      showBox([card]);
    }
    label.textContent = peek ? 'Quick Peek' : (index + 1) + ' / ' + slides.length + (views ? ' · ' + card.name : '');
    previous.disabled = !index;
    next.disabled = index === slides.length - 1;
  }

  function start(mode, target, code, center) {
    if (session) return;
    const peek = mode === 'peek', views = mode === 'present-views';
    const selected = selection();
    const boxes = getSections();
    const sectionIds = new Set(boxes.map(box => box.id));
    const cards = getCards().filter(card => !card.node.hidden && !sectionIds.has(card.sectionId) &&
      (selected.has(card) || (!selected.size && !boxes.length)));
    const slides = views ? getViews() : peek ? [target || (selected.size && cards[0]) || boxes[0]].filter(Boolean) :
      boxes.length ? [...boxes, ...cards] : cards;
    if (!slides.length) { notify(views ? 'Save a view first' : 'No visible cards to show'); return; }
    session = { slides, peek, views, code, center, focus: document.activeElement, before: { ...camera } };
    document.body.classList.add('viewing-board');
    overlay.showModal();
    previous.hidden = next.hidden = peek;
    overlay.focus({ preventScroll: true });
    show(0);
  }

  overlay.addEventListener('cancel', event => { event.preventDefault(); stop(); });
  overlay.querySelector('[data-exit]').addEventListener('click', stop);
  previous.addEventListener('click', () => show(session.index - 1));
  next.addEventListener('click', () => show(session.index + 1));
  window.addEventListener('keydown', event => {
    if (!session) return;
    if (event.key === 'Tab' || event.key === 'Enter' && event.target.tagName === 'BUTTON') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (event.key === 'Escape') stop();
    else if (['ArrowRight', 'ArrowDown', ' '].includes(event.key)) show(session.index + 1);
    else if (['ArrowLeft', 'ArrowUp'].includes(event.key)) show(session.index - 1);
  }, true);
  window.addEventListener('keyup', event => {
    if (session?.peek && event.code === session.code) stop();
  }, true);
  window.addEventListener('blur', () => { if (session?.peek) stop(); });
  window.addEventListener('resize', () => { if (session) show(session.index); });
  return { start, stop, get active() { return Boolean(session); } };
}
