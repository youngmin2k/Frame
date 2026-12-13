'use strict';

const api = window.frame;
const element = id => document.getElementById(id);
const board = element('board');
const world = element('world');
const selectionFrame = element('selection-frame');
const empty = element('empty');
const marquee = element('marquee');
const sectionDropOutline = element('section-drop-outline');
const snapGuides = element('snap-guides');
const inkPreview = element('ink-preview');
const boardName = element('board-name');
const dialog = element('editor');
const imageExportDialog = element('image-export-dialog');
const searchDialog = element('board-search');
const shapeDialog = element('shape-style');
const videoNoteDialog = element('video-note-editor');
const videoNoteMenu = element('video-note-menu');
const videoDialog = element('video-preview');
const videoSurface = element('video-preview-surface');
const shelf = element('tool-shelf');
const shelfTools = element('shelf-tools');
const canvasToggle = element('canvas-only');
const selectionMenu = element('selection-menu');
const selectionStyle = element('selection-style');
const layoutGapHandles = element('layout-gap-handles');
const layoutInsertGuide = element('layout-insert-guide');
const maximumLayoutGap = 512;
const autoLayoutWaiting = 'Waiting for image sizes…';
let pendingAutoLayout;
let layoutGap;
let layoutGapDrag;
const adjustPanel = element('adjust-panel');
const adjustPanelHandle = element('adjust-panel-handle');
const adjustResizeHandle = element('adjust-resize-handle');
const adjustSliders = element('adjust-sliders');
const adjustSourceStatus = element('adjust-source-status');
const adjustCompare = element('adjust-compare');
const adjustGrayscale = element('adjust-grayscale');
const adjustGrayscaleField = element('adjust-grayscale-field');
const adjustHistogramToggle = element('adjust-histogram-toggle');
const adjustHistogramPanel = element('adjust-histogram-panel');
const adjustHistogram = element('adjust-histogram');
const adjustPresets = element('adjust-presets');
const adjustApplyPreset = element('adjust-apply-preset');
const adjustMore = element('adjust-more');
const adjustMorePicker = element('adjust-more-picker');
const adjustMenuSave = element('adjust-menu-save');
const adjustMenuDelete = element('adjust-menu-delete');
const adjustMenuCopy = element('adjust-menu-copy');
const adjustMenuPaste = element('adjust-menu-paste');
const adjustMenuReset = element('adjust-reset');
const adjustPresetRow = element('adjust-preset-row');
const adjustSaveForm = element('adjust-save-form');
const adjustPresetName = element('adjust-preset-name');
const adjustPresetCancel = element('adjust-preset-cancel');
const adjustBlend = element('adjust-blend');
const adjustBlendLabel = element('adjust-blend-label');
const blendPicker = element('blend-picker');
const blendList = element('blend-list');
let adjustOpen = false;
let adjustInvoker = null;
let adjustCamera;
const noteTranslateTarget = element('note-translate-target');
const noteTranslateTargetLabel = element('note-translate-target-label');
const noteTranslatePopover = element('note-translate-popover');
const noteTranslateList = element('note-translate-list');
const noteTranslateFooter = element('note-translate-footer');
const noteTranslateClearAll = element('note-translate-clear-all');
const noteTranslateRun = element('note-translate-run');
const noteTranslateRunLabel = element('note-translate-run-label');
const translateClearDialog = element('translate-clear-dialog');
const translateClearTitle = element('translate-clear-title');
const translateClearDescription = element('translate-clear-description');
const translateClearConfirm = element('translate-clear-confirm');
const cornerHandles = element('shape-corner-handles');
let cornerDrag;
const shapePicker = element('shape-picker');
const shapeSearch = element('shape-search');
const loopPanel = element('loop-panel');
const slider = element('loop-slider');
const isMac = navigator.platform.startsWith('Mac');
const view = { x: 0, y: 0, scale: 1 };
const items = [];
const imageViewport = createImageViewport(board, world, view, items);
let selected = new Set();
let selectedSections = new Set();
let selectedSection = null;
let sectionFocus;
let selectionFrameUpdate = 0;
let lastRepeatableEdit;
let boardPath = null;
let diskRevision = null;
let restoredVersion = false;
let packageLease = null;
let libraryPositions = createLibraryPositions();
let showCanvasWelcome = true;
let revision = 0;
let revisionCounter = 0;
let savedRevision = 0;
const undoStack = [];
const redoStack = [];
let tool = 'select';
let inkTool = 'pen';
let shape = 'rectangle';
const defaultInkColor = element('ink-color').value;
let shapeStyle = { stroke: defaultInkColor, width: 3, fill: null, outline: true, cornerRadius: 0 };
const shapeNames = { rectangle: 'Rectangle', ellipse: 'Ellipse', diamond: 'Diamond', triangle: 'Triangle', line: 'Line', arrow: 'Arrow' };
const textSizes = { small: 0.05, medium: 1 / 14, large: 0.10 };
const noteMinimum = { width: 64, height: 32, text: 10 };
let stylePositionFrame = 0;
let shapePickerTarget;
let styledShape;
let eraseContext;
let orbitItem;
let hoveredModel;
let playingModel;
let editedVideoNote;
let shelfOptions;
let shelfDrag;
let shelfPosition;
const inkColors = { pen: defaultInkColor, marker: defaultInkColor };
const inkWidths = { pen: 3, marker: 16 };
const inkWidthInput = element('ink-width');
const inkWidthValue = element('ink-width-value');
const noteColors = {};
const notePickers = { textColor: element('text-color'), noteFill: element('note-fill') };
const defaultNoteColors = Object.fromEntries(Object.entries(notePickers).map(([field, picker]) => [field, picker.value]));
const colorPicker = createFrameColorPicker(element('color-dialog'),
  color => api.copyColor ? api.copyColor(color) : navigator.clipboard.writeText(color), api.pickScreenColor, defaultInkColor);
let noteColorPreview;
let gesture;
const dragReleases = new WeakSet();
let windowGesture;
let suppressContextMenu = false;
let canvasContextPoint;
let canvasContextSource;
let space = false;
let busy = false;
let capturingFrame = false;
let savingOfflinePreview = false;
let editingNote;
let previewItem;
let resumeInlinePreview = false;
let nextID = 0;
let nextVideoID = 0;
let loopItem;
let toastTimer;
let clipboardOffset = 0;
let dragDepth = 0;
const playerOrigin = api.getPlayerOrigin();
const setIcon = frameIcons.mount;
const websiteCards = createWebsiteCards({ api, setIcon, isPinterestLink, isXPostLink, notify: toast,
  canInteract: () => tool === 'select' && !space && !gesture && !document.hidden && !document.querySelector('dialog[open], .status-menu:popover-open'),
});
const boardSearch = createBoardSearch(searchDialog, { getItems: () => items, getSections: () => organization.getData().sections,
  getSource: originalReferenceLink, formatTime: timeLabel, onJump: jumpToSearchResult, setIcon,
  recognizeText: api.recognizeCardText, loadPinterestImage: api.pinterestSearchImage });
const libraryDialog = element('board-library');
const boardLibrary = createLibraryDialog(libraryDialog, { api, setIcon, goTo: goToLibraryReference,
  add: addLibraryReference, notify: toast });
const organizer = element('organizer');
const organization = createBoardOrganization({
  panel: organizer, layer: element('section-layer'), viewport: board, exitButton: element('exit-isolation'),
  view, getItems: () => items, getSelection: () => selected, getSelectedSections: () => selectedSections, select: setSelection,
  fit, center: boardCenter, renderView, history: historyState, changed, isLocked: () => canvasLocked, chooseColor: options => colorPicker.open(options),
  setIcon, visibilityChanged: syncSectionMedia, sectionViewChanged: focusSectionView,
});
const motionReview = createMotionReview(element('motion-review'), timeLabel);
const healthDialog = element('board-health');
const versionsPanel = createVersionsPanel(element('versions'), {
  api, getPath: () => boardPath, openCopy: openVersionCopy,
});
element('version-open').hidden = !api.versions;
const sharingPanel = createSharingPanel(element('share-board'), {
  api, getItems: () => items, getPath: () => boardPath, snapshot: sceneSnapshot,
  sourceLink: originalReferenceLink, formatSize: fileSize, notify: toast,
  jump: item => jumpToSearchResult({ item }),
  repair: () => boardHealth.open(),
});
element('share-open').hidden = !api.startShare;
const boardHealth = createBoardHealth(healthDialog, {
  inspect: api.inspectBoard, getPath: () => boardPath, snapshot: sceneSnapshot, formatSize: fileSize,
  goTo: focusMissingReference, relink: api.relinkBoard && relinkMissingReferences,
});
const makeRecovery = () => createBoardRecovery(element('recovery-dialog'), {
  api, getRevision: () => revision, isDirty: () => revision !== savedRevision,
  snapshot: sceneSnapshot, title: () => boardName.textContent,
  finishRestore: recoverBoard, onError: toast,
});
let boardRecovery = makeRecovery();
const boardTabs = createBoardTabs(element('board-tabs'));

document.querySelectorAll('[data-icon]').forEach(icon => setIcon(icon, icon.dataset.icon));
const shortcuts = createFrameShortcuts(element('help'), { isMac, onChange: refreshShortcutHints, setIcon });
let canvasLocked = false;
let peekPointer;
const windowOverlay = setupWindowOverlay(element('window-overlay'), api, toast);
element('window-opacity').hidden = !api.setOverlay;
const viewer = createCanvasViewer({
  overlay: element('canvas-viewer'), camera: view, getCards: () => items, selection: () => selected,
  getViews: () => organization.getData().savedViews,
  getSections: () => [...selectedSections].map(organization.sectionDisplayBox).filter(Boolean),
  showBox: fit, draw: renderView, notify: toast,
});
board.addEventListener('pointermove', event => { peekPointer = { clientX: event.clientX, clientY: event.clientY }; });
board.addEventListener('pointerleave', () => { peekPointer = undefined; });

function setCanvasLock(locked) {
  if (canvasLocked === locked) return;
  if (locked) {
    closeLoop();
    if (adjustOpen) closeAdjustPanel({ restoreView: true });
    setTool('select');
    cancelPendingAutoLayout();
  }
  canvasLocked = locked;
  document.body.classList.toggle('canvas-locked', locked);
  element('unlock-canvas').hidden = !locked;
  for (const node of document.querySelectorAll('#selection-actions [data-action]')) {
    node.toggleAttribute('data-blocked', locked && !canUseWhenLocked(node.dataset.action));
  }
  refreshStatus();
  board.focus({ preventScroll: true });
}

const commandPalette = createCommandPalette(element('commands'), {
  commands: availableCommands,
  execute: entry => entry.view ? organization.goToView(entry.index) : run(entry.action),
});

organizer.viewShortcut = index => shortcuts.label('view-' + (index + 1));

function availableCommands() {
  const entries = new Map();
  const add = (action, name, reason = '') => {
    entries.set(action, { action, name, key: shortcuts.label(action), reason });
  };
  add('media', 'Add media');
  add('link', 'Add link');
  if (api.scanLibrary) add('open-library', 'Library');
  add('saved-views', 'Saved views');
  if (boardTabs.previous) add('restore-tabs', 'Restore previous tabs');
  if (boardTabs.count > 1) add('close-tab', 'Close current tab');
  add('organize', 'Organize board');
  add('board-health', 'Board Health');
  if (api.startShare) add('share-board', 'Prepare for sharing');
  if (api.versions) add('versions', 'Versions & storage');
  if (api.listRecovery) add('show-recovery', 'Recovery');
  add('conserve-video', conserveVideo ? 'Turn off Video saver' : 'Turn on Video saver');
  add('pin', 'Toggle always on top');
  if (api.setOverlay) add('window-opacity', 'Window opacity and click-through');
  const saved = organization.getData().savedViews;
  add('present-views', 'Present saved views', saved.length ? '' : 'Save a view first');
  for (const { action, name } of shortcuts.commands()) {
    if (action.startsWith('view-') || action === 'commands' || action === 'peek') continue;
    const reason = action === 'undo' && !undoStack.length ? 'Nothing to undo' :
      action === 'redo' && !redoStack.length ? 'Nothing to redo' :
      action.startsWith('loop-') && !loopItem ? 'Open a video loop' :
      ['fit', 'select-all', 'presentation'].includes(action) && !items.length ? 'Empty board' : '';
    add(action, action === 'lock-canvas' && canvasLocked ? 'Unlock canvas' : name, reason);
  }
  const visible = new Map(selectionMenuEntries().flatMap(group => group.items || [group])
    .filter(entry => entry.action).map(entry => [entry.action, entry]));
  for (const button of selectionMenu.querySelectorAll('button[data-action]')) {
    const { action } = button.dataset;
    const live = visible.get(action);
    const name = live?.label || entries.get(action)?.name ||
      [...button.childNodes].filter(node => !node.matches?.('kbd')).map(node => node.textContent).join('').trim();
    if (!name) continue;
    const reason = /^(image-|palette|remove-background)/.test(action) ? 'Select an image' :
      /^(trim|video-|compress|motion-review)/.test(action) ? 'Select a compatible video' :
      !selected.size && !selectedSections.size ? 'Select a card' : 'Unavailable for selection';
    add(action, name, live?.enabled ? '' : reason);
  }
  const commands = [...entries.values()];
  if (canvasLocked) for (const cmd of commands) if (!canUseWhenLocked(cmd.action)) cmd.reason = 'Unlock canvas first';
  return commands.concat(saved.map((view, index) => ({
    action: 'view-' + (index + 1), view, index, name: view.name, key: organizer.viewShortcut(index),
  })));
}

element('view-menu').addEventListener('beforetoggle', () => {
  element('present-views').disabled = !organization.getData().savedViews.length;
  element('lock-canvas').textContent = canvasLocked ? 'Unlock canvas' : 'Lock canvas';
});

const selectionExporter = createFrameSelectionExporter(element('selection-export-dialog'), {
  captureVideo: selectionVideoFrame,
  encodeCanvas,
  save: (blob, format) => api.exportImage(blob, imageFilename(boardName.textContent, ' - selection', format)),
  notify: toast,
});
const openImageCrop = createImageCrop(element('image-crop'), (item, crop) => updateImageView(item, { ...item.imageView, crop }));
const dragOriginal = element('drag-original');
dragOriginal.addEventListener('pointerdown', event => {
  const paths = selectedOriginalPaths();
  if (event.button !== 0 || !paths.length) return;
  const { pointerId, clientX, clientY } = event;
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  dragOriginal.setPointerCapture(pointerId);
  dragOriginal.addEventListener('lostpointercapture', () => listeners.abort(), options);
  dragOriginal.addEventListener('pointermove', move => {
    if (move.pointerId !== pointerId || !(move.buttons & 1) ||
      Math.hypot(move.clientX - clientX, move.clientY - clientY) < 5) return;
    listeners.abort();
    dragOriginal.releasePointerCapture(pointerId);
    api.dragOriginalFiles(paths).catch(error => toast(String(error.message || error)));
  }, options);
});
refreshShortcutHints();

function setShortcutTip(button, label, action) {
  button.title = button.dataset.tip = label + ' (' + shortcuts.label(action) + ')';
  button.setAttribute('aria-keyshortcuts', shortcuts.aria(action));
}

function refreshShortcutHints() {
  for (const [id, action] of [['paste', 'paste'], ['copy', 'copy'], ['duplicate', 'duplicate'], ['group', 'group'],
    ['ungroup', 'ungroup'], ['layer-front', 'layer-front'], ['layer-back', 'layer-back'],
    ['repeat', 'repeat-action'], ['fit', 'fit'], ['section', 'section-tool'], ['auto-layout', 'auto-layout']]) {
    const key = element(id + '-key');
    key.textContent = shortcuts.label(action);
    key.closest('button')?.setAttribute('aria-keyshortcuts', shortcuts.aria(action));
  }
  for (const [id, label, action] of [
    ['ink-tool', element('ink-tool').getAttribute('aria-label'), inkTool], ['shape-tool', 'Shape', 'shape-tool'],
    ['text-tool', 'Text note', 'note'], ['section-tool', 'Section', 'section-tool'],
    ['find-on-canvas', 'Find on canvas', 'find'],
  ]) setShortcutTip(element(id), label, action);
  for (const button of element('ink-modes').querySelectorAll('button')) {
    setShortcutTip(button, button.getAttribute('aria-label'), button.dataset.action);
  }
  refreshCanvasToggleHint();
}

function refreshCanvasToggleHint() {
  const label = document.body.classList.contains('canvas-only') ? 'Show interface' : 'Canvas only';
  canvasToggle.setAttribute('aria-label', label);
  setShortcutTip(canvasToggle, label, 'canvas-only');
}

function toast(message, timeout = 3900) {
  const node = element('toast');
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  if (timeout) toastTimer = setTimeout(() => { node.hidden = true; }, timeout);
}

function rememberEdit(label, accepts, apply) {
  lastRepeatableEdit = { accepts, apply };
  element('repeat-label').textContent = 'Repeat ' + label;
  refreshStatus();
}

function refreshStatus() {
  const name = boardPath ? boardPath.split(/[\\/]/).pop().replace(/\.(frame|purgif)$/i, '') : 'Untitled board';
  boardName.textContent = name;
  document.title = name + ' · Frame';
  element('dirty').hidden = revision === savedRevision;
  const drawingHint = {
    pen: 'Draw on the canvas', marker: 'Highlight on the canvas',
    eraser: 'Erase drawings', note: 'Add a note', section: 'Draw a section',
    shape: 'Draw ' + (shape === 'ellipse' || shape === 'arrow' ? 'an ' : 'a ') + shape,
  }[tool];
  const toolAction = tool === 'hand' ? 'Pan the canvas' : drawingHint;
  const movable = [...selected].filter(item => !isPositionLocked(item));
  const lockedCount = selected.size - movable.length;
  const layout = selectedAutoLayout();
  const looseCount = selectedSections.size ? [...selected].filter(item => !selectedSections.has(item.sectionId)).length : 0;
  const sectionSummary = selectedSections.size + (selectedSections.size === 1 ? ' section' : ' sections') +
    (looseCount ? ' · ' + looseCount + (looseCount === 1 ? ' reference' : ' references') : '');
  const status = element('board-status-label');
  const label = toolAction || (selectedSection ? organization.sectionLocked(selectedSection) ? 'Section locked' : 'Section selected' :
    selectedSections.size ? sectionSummary :
    layout ? 'Auto layout · ' + selected.size + (selected.size === 1 ? ' reference' : ' references') :
    selected.size ? selected.size + ' selected' + (lockedCount ? ` · ${lockedCount} locked` : '') :
    'Select and move');
  if (status.textContent !== label) status.textContent = label;
  status.title = items.length && !toolAction && !selected.size && !selectedSections.size
    ? items.length + (items.length === 1 ? ' reference' : ' references') : label;
  const hasSelection = selected.size > 0;
  const single = !selectedSections.size && selected.size === 1 ? selected.values().next().value : null;
  const image = single?.type === 'image';
  const anyImageSelected = [...selected].some(item => item.type === 'image');
  const reviewPair = selected.size === 2 && [...selected].every(canReview);
  element('selection-delete-label').textContent = selectedSection ? 'Delete section' : single ? 'Delete reference' : 'Delete selection';
  const sectionToggle = element('toggle-section-action');
  sectionToggle.hidden = element('rename-section-action').hidden = element('color-section-action').hidden = !selectedSection;
  const collapsed = organization.isCollapsed(selectedSection);
  sectionToggle.querySelector('span').textContent = collapsed ? 'Expand section' : 'Collapse section';
  setIcon(sectionToggle.querySelector('i'), collapsed ? 'chevron' : 'up');
  element('selection-actions').hidden = !hasSelection && !selectedSections.size;
  if (element('selection-actions').hidden && selectionMenu.matches(':popover-open')) selectionMenu.hidePopover();
  element('open-loop').hidden = element('menu-loop').hidden = !isVideo(single);
  element('add-video-note').hidden = !isVideo(single);
  element('capture-video-frame').hidden = !canCaptureFrame(single);
  element('review-motion').hidden = !reviewPair;
  element('menu-motion-review').hidden = !reviewPair && !canReview(single);
  const note = single?.type === 'text';
  element('menu-edit-note').hidden = !note && !labelShape(single);
  element('menu-edit-note').querySelector('span').textContent = note ? 'Edit note…' : 'Edit shape label…';
  const paletteButton = element('menu-palette');
  paletteButton.hidden = !image;
  const paletteLabel = single?.palette?.length ? 'Image palette' : 'Extract color palette';
  paletteButton.querySelector('span').textContent = paletteLabel + '…';
  const compress = element('compress-video');
  compress.hidden = !canCompress(single);
  compress.lastChild.textContent = single?.videoFailed ? 'Create playback copy…' : 'Compress video…';
  element('crop-image').hidden = element('menu-crop').hidden = !image;
  element('adjust-image').hidden = element('menu-adjust-image').hidden = !anyImageSelected;
  element('remove-background-action').hidden = !image || !api.removeBackground;
  for (const button of selectionMenu.querySelectorAll('[data-action="image-rotate"], [data-action="image-flip-x"], [data-action="image-flip-y"]')) {
    button.hidden = !image;
  }
  element('reset-image').hidden = !single?.imageView && !single?.adjustments;
  element('open-library-button').hidden = !api.scanLibrary;
  dragOriginal.hidden = !selectedOriginalPaths().length;
  const copyMedia = element('copy-media-image');
  copyMedia.hidden = !canCopyMediaImage(single);
  copyMedia.querySelector('span').textContent = isVideo(single) ? 'Copy video frame' : 'Copy image';
  element('export-image').hidden = !api.exportImage || !image;
  element('export-selection').hidden = !api.exportImage || !hasSelection;
  const alignUnits = selected.size + selectedSections.size >= 2 ? selectionAlignmentUnits() : [];
  element('auto-layout-action').hidden = selectedSection || layout ? movable.length < 2 :
    Boolean(selectedSections.size) || alignUnits.filter(unit => !unit.locked).length < 2;
  element('remove-auto-layout').hidden = Boolean(selectedSections.size) || !completeLayoutKeys(selected).size;
  const canAlign = alignUnits.length >= 2 && alignUnits.some(unit => !unit.locked);
  for (const button of element('align-selection-menu').querySelectorAll('button')) {
    button.hidden = !canAlign || (button.dataset.action.startsWith('distribute-') && alignUnits.length < 3);
  }
  element('tag-selection').hidden = !selected.size;
  const source = sourceMenuState(single);
  element('open-original-selection').hidden = source['open-original'].hidden;
  element('open-local-selection').hidden = source['open-local'].hidden;
  const offlineButton = element('offline-reference');
  offlineButton.hidden = source['offline-reference'].hidden;
  offlineButton.disabled = savingOfflinePreview;
  offlineButton.querySelector('span').textContent = source['offline-reference'].label;
  element('save-original-reference').hidden = source['save-original-reference'].hidden;
  const lockButton = element('lock-selection');
  lockButton.hidden = !canTogglePositionLock();
  const unlock = unlocksPosition();
  lockButton.querySelector('span').textContent = unlock ? 'Unlock position' : 'Lock position';
  setIcon(lockButton.querySelector('i'), unlock ? 'unlock' : 'lock');
  element('replace-selection').hidden = !single;
  element('repeat-selection').hidden = !lastRepeatableEdit?.accepts(single);
  element('group-selection').hidden = !canGroup(selected);
  element('ungroup-selection').hidden = ![...selected].some(item => item.groupId && !item.layoutId);
  const duplicate = element('duplicate-selection');
  duplicate.hidden = !hasSelection && !selectedSections.size;
  duplicate.querySelector('span').textContent = selectedSection ? 'Duplicate section' : selectedSections.size ? 'Duplicate selection' :
    layout ? 'Duplicate Auto layout' : 'Duplicate';
  for (const id of ['copy-selection', 'move-to-front', 'move-to-back']) {
    element(id).hidden = !hasSelection;
  }
  element('isolate-selection').hidden = !hasSelection && !selectedSections.size;
  for (const group of selectionMenu.querySelectorAll('details')) {
    group.hidden = !group.querySelector('button:not([hidden], .selection-toolbar-action)');
  }
  for (const item of selected) item.node.classList.toggle('section-member-selected', selectedSections.has(item.sectionId));
  empty.hidden = !showCanvasWelcome || Boolean(boardPath) || items.length > 0 ||
    organization.hasFixedSections() || Boolean(drawingHint);
  refreshSelectionStyle();
}

function setToolSwatch(picker, color) {
  picker.value = color;
  picker.style.setProperty('--tool-swatch', color);
}

function refreshInkOptions() {
  const current = inkColors[inkTool] || inkColors.pen;
  const erasing = inkTool === 'eraser';
  const picker = element('ink-color');
  setToolSwatch(picker, current);
  picker.disabled = erasing;
  inkWidthInput.disabled = erasing;
  if (!erasing) inkWidthInput.value = inkWidths[inkTool];
  inkWidthValue.value = erasing ? '—' : inkWidths[inkTool] + ' px';
  for (const button of element('ink-modes').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.action === inkTool));
  }
  for (const button of element('ink-options').querySelectorAll('[data-color]')) {
    button.disabled = erasing;
    button.setAttribute('aria-pressed', String(!erasing && button.dataset.color === current));
  }
}

function renderNoteColors(item) {
  renderTextAppearance(item, item.media);
  if (item.noteFill) item.media.style.setProperty('--note-fill', item.noteFill);
  else item.media.style.removeProperty('--note-fill');
}

function labelShape(item) {
  return Boolean(item?.shape && !['line', 'arrow'].includes(item.shape));
}

function renderTextAppearance(item, surface) {
  const size = item.type === 'text' ? noteTextSize(item) : item.textSize ?? Math.min(item.width / 14, item.height / 3);
  surface.style.fontSize = size + 'px';
  surface.style.color = item.textColor || '';
  surface.style.fontWeight = item.textBold ? 'var(--ui-weight-bold)' : '';
  surface.style.textAlign = item.textAlign || (item.type === 'text' ? 'left' : 'center');
}

function renderShapeLabel(item) {
  item.node.dataset.shape = item.shape || '';
  if (!labelShape(item)) {
    if (item.labelNode) item.labelNode.hidden = true;
    return;
  }
  if (!item.labelNode) {
    item.labelNode = document.createElement('div');
    item.labelNode.className = 'shape-label';
    item.node.append(item.labelNode);
  }
  const label = typeof item.shapeLabel === 'string' ? item.shapeLabel : '';
  if (editingNote?.item !== item) item.labelNode.textContent = label;
  item.labelNode.hidden = !label && editingNote?.item !== item;
  renderTextAppearance(item, item.labelNode);
}

function clearNoteColorPreview() {
  if (!noteColorPreview) return;
  const { item } = noteColorPreview;
  if (item.type === 'text') renderNoteColors(item);
  else renderShapeLabel(item);
  noteColorPreview = null;
}

function previewNoteColor(item, field, color) {
  noteColorPreview = { item, field };
  if (field === 'noteFill') item.media.style.setProperty('--note-fill', color);
  else (item.labelNode ?? item.media).style.color = color;
}

function refreshNotePickers(item) {
  for (const [field, picker] of Object.entries(notePickers)) {
    const color = noteColorPreview?.field === field ? picker.value : item?.type === 'text' ? item[field] : noteColors[field];
    setToolSwatch(picker, color || defaultNoteColors[field]);
  }
}

function applyNoteColor(field, color) {
  clearNoteColorPreview();
  noteColors[field] = color;
  setToolSwatch(notePickers[field], color);
  const item = selected.size === 1 ? selected.values().next().value : null;
  if (item?.type === 'text') {
    if (setNoteColor(item, field, color)) {
      rememberEdit(field === 'noteFill' ? 'box color' : 'text color', target => target?.type === 'text',
        target => setNoteColor(target, field, color));
    }
  } else {
    setTool('note');
  }
}

function setNoteColor(item, field, color) {
  if (item[field] === color) return false;
  const before = historyState();
  item[field] = color;
  if (item.type === 'text') renderNoteColors(item);
  else renderShapeLabel(item);
  setToolSwatch(notePickers[field], color);
  changed(before);
  return true;
}

function refreshDirty() {
  imageViewport.invalidate();
  refreshStatus();
  boardSearch.refresh();
  organization.invalidate();
  if (!boardTabs.switching) {
    boardTabs.render();
    api.markDirty(revision !== savedRevision || boardTabs.anyOtherDirty());
    boardRecovery.update();
  }
}

function historyState(indices) {
  // Also passed directly as an event callback by other modules.
  if (!Array.isArray(indices)) indices = undefined;
  return {
    revision,
    selected: [...selected].map(item => item.id),
    selectedSections: [...selectedSections],
    sectionFocus,
    ...organization.getData(),
    indices,
    items: indices ? indices.map(index => itemState(items[index])) : items.map(itemState),
  };
}

function itemState(item) {
  const { id, name, src, videoId, cachedPoster, size, canPreviewFile, documentVersion, autoSize, centerOnLoad, maxWidth, maxHeight } = item;
  return { ...referenceSnapshot(item), id, name, src, videoId, cachedPoster, size, canPreviewFile, documentVersion, autoSize, centerOnLoad, maxWidth, maxHeight };
}

function changed(before) {
  cancelPendingAutoLayout();
  undoStack.push(compactHistory(before, items, organization.getData(), itemState));
  if (undoStack.length > 100) undoStack.shift();
  redoStack.length = 0;
  revision = ++revisionCounter;
  refreshDirty();
}

function restoreHistory(from, to) {
  const snapshot = from.pop();
  if (!snapshot) return;
  const { indices } = snapshot;
  to.push(historyState(indices));
  const current = indices ? null : new Map(items.map(item => [item.id, item]));
  organization.setData(snapshot);
  if (!indices) {
    const keep = new Set(snapshot.items.map(item => item.id));
    for (const item of items) if (!keep.has(item.id)) removeReference(item);
    items.length = 0;
  }
  for (const [index, data] of snapshot.items.entries()) {
    const item = indices ? items[indices[index]] : current.get(data.id);
    if (!item || item.type !== data.type || item.path !== data.path && item.type !== 'text') {
      if (item) removeReference(item);
      addItem({ ...data, sourceIndex: libraryPositions.get(data.id) }, undefined, data.id);
      continue;
    }
    const previousOffline = item.offlinePreview;
    const previousSource = item.src;
    Object.assign(item, data);
    organization.restoreItemVisibility(item);
    if (previousOffline !== item.offlinePreview || item.type === 'image' && previousSource !== item.src) refreshOfflinePreview(item);
    if (item.type === 'text') {
      item.media.textContent = item.path;
      renderNoteColors(item);
    }
    if (item.type === 'drawing') paintDrawing(item);
    if (item.type === 'image') renderImagePalette(item);
    if (item.type === 'image') syncAdjustLayer(item);
    if (isVideo(item)) {
      applyVideoSize(item, item.videoWidth, item.videoHeight);
      applyRange(item);
      item.videoNotePopover.hidden = true;
      renderVideoNotes(item);
    }
    if (!indices) items.push(item);
    renderItem(item);
  }
  if (!indices) items.forEach((item, index) => { item.node.style.zIndex = index; });
  syncSectionMedia((indices ? indices.map(i => items[i]) : items).filter(item => item.node.hidden));
  const selection = new Set(snapshot.selected);
  setSelection(items.filter(item => selection.has(item.id)), snapshot.selectedSections);
  if (sectionFocus && !organization.isCollapsed(sectionFocus.id)) {
    focusSectionView(sectionFocus.id, false);
  } else if (!sectionFocus && snapshot.sectionFocus && organization.isCollapsed(snapshot.sectionFocus.id) &&
    sameCamera(view, snapshot.sectionFocus.before)) {
    sectionFocus = snapshot.sectionFocus;
    Object.assign(view, sectionFocus.focused);
    renderView();
  }
  if (loopItem) {
    slider.noUiSlider.set(rangeOf(loopItem));
    refreshLoop();
  }
  revision = snapshot.revision;
  refreshDirty();
}

function sameSelection(a, b) {
  return a.size === b.size && [...a].every(value => b.has(value));
}

function setSelection(next, sections = []) {
  imageViewport.invalidate();
  if (layoutGapDrag) finishLayoutGapDrag(false);
  cancelPendingAutoLayout();
  const sectionIds = new Set((typeof sections === 'string' ? [sections] : [...sections]).filter(organization.hasSection));
  if (!sameSelection(selectedSections, sectionIds)) organization.invalidate();
  selectedSections = sectionIds;
  const previous = selected;
  const former = selected.size === 1 ? selected.values().next().value : null;
  const playbackChanges = new Set();
  selected = new Set([...next].filter(item => !item.node.hidden));
  const section = selectedSections.size === 1 ? selectedSections.values().next().value : null;
  selectedSection = section && [...selected].every(item => item.sectionId === section) ? section : null;
  const single = selected.size === 1 ? selected.values().next().value : null;
  if (noteColorPreview && noteColorPreview.item !== single) clearNoteColorPreview();
  refreshNotePickers(single);
  if (orbitItem && orbitItem !== single) setModelOrbit(null);
  for (const item of previous) {
    if (selected.has(item)) continue;
    if (batchVideoSelected(item)) {
      item.layoutPlayback = item.marqueePlayback = false;
      playbackChanges.add(item);
    }
    item.node.classList.remove('selected', 'section-member-selected');
  }
  const playLayout = gesture?.kind !== 'marquee' && selected.size > 1 && Boolean(selectedAutoLayout());
  for (const item of selected) {
    if (!previous.has(item)) item.node.classList.add('selected');
    if (!isVideo(item) || Boolean(item.layoutPlayback) === playLayout) continue;
    item.layoutPlayback = playLayout;
    if (playLayout && !item.marqueePlayback) setPlayback(item, true, { batch: true });
    else playbackChanges.add(item);
  }
  if (loopItem && (selected.size !== 1 || !selected.has(loopItem))) closeLoop();
  if (former !== single) {
    former?.node.classList.remove('single', 'search-target');
    single?.node.classList.add('single');
    if (former?.type === 'image') former.node.querySelectorAll('.resize-handle').forEach(handle => handle.remove());
    if (single?.type === 'image') appendCornerHandles(single.node);
    if (former?.videoNotePopover) former.videoNotePopover.hidden = true;
    playbackChanges.add(former).add(single);
  }
  playbackChanges.forEach(syncVideoPlayback);
  syncModelPlayback();
  renderSelectionFrame();
  refreshShelfOptions(single);
  refreshStatus();
  if (adjustOpen && !sameSelection(previous, selected)) revealAdjustedImages();
}

function moveSelectionLayer(toFront) {
  if (!selected.size) return;
  const first = toFront ? items.length - selected.size : 0;
  if (items.slice(first, first + selected.size).every(item => selected.has(item))) return;
  const before = historyState();
  const moving = [];
  const remaining = [];
  for (const item of items) {
    (selected.has(item) ? moving : remaining).push(item);
  }
  const order = toFront ? remaining.concat(moving) : moving.concat(remaining);
  order.forEach((item, index) => {
    if (items[index] === item) return;
    items[index] = item;
    item.node.style.zIndex = index;
  });
  changed(before);
}

function isPositionLocked(item) {
  return item.locked === true || organization.sectionLocked(item.sectionId);
}

function eligibleCardLocks() {
  return [...selected].filter(item => !selectedSections.has(item.sectionId) && !organization.sectionLocked(item.sectionId));
}

function canTogglePositionLock() {
  return selectedSections.size > 0 || eligibleCardLocks().length > 0;
}

function unlocksPosition() {
  const cards = eligibleCardLocks();
  return Boolean(selectedSections.size || cards.length) &&
    [...selectedSections].every(organization.sectionLocked) && cards.every(item => item.locked === true);
}

function refreshPositionLocks() {
  for (const item of items) item.node.toggleAttribute('data-locked', isPositionLocked(item));
  renderSelectionFrame();
}

function togglePositionLock() {
  if (gesture || !canTogglePositionLock()) return;
  const before = historyState();
  const locked = !unlocksPosition();
  const cards = eligibleCardLocks();
  for (const id of selectedSections) organization.setSectionLocked(id, locked);
  for (const item of cards) item.locked = locked || undefined;
  refreshPositionLocks();
  changed(before);
}

function layoutKey(card) {
  return card.layoutId ? `${card.layoutId}:${card.sectionId || ''}` : undefined;
}

function movableSelection(cards) {
  const lockedLayouts = new Set(cards.filter(isPositionLocked).map(layoutKey).filter(Boolean));
  return cards.filter(card => !isPositionLocked(card) && !lockedLayouts.has(layoutKey(card)));
}

function selectionUnitKey(card) {
  return layoutKey(card) || card.groupId;
}

function completeLayoutKeys(cards) {
  const references = cards instanceof Set ? cards : new Set(cards);
  const keys = new Set([...references].map(layoutKey).filter(Boolean));
  if (keys.size) for (const item of items) {
    if (!references.has(item)) keys.delete(layoutKey(item));
  }
  return keys;
}

function selectedAutoLayout() {
  if (!selected.size || selectedSections.size) return null;
  const first = selected.values().next().value;
  const key = layoutKey(first);
  return key && [...selected].every(card => layoutKey(card) === key) && completeLayoutKeys(selected).has(key) ? first : null;
}

function groupedReferences(cards, keyFor = selectionUnitKey) {
  const groups = new Map();
  for (const card of cards) {
    const key = keyFor(card) || card;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(card);
  }
  return [...groups.values()];
}

function referenceUnit(cards) {
  const { left, top, right, bottom } = boundsOf(cards);
  return { x: left, y: top, width: right - left, height: bottom - top, cards };
}

function selectionAlignmentUnits() {
  const loose = [...selected].filter(card => !selectedSections.has(card.sectionId));
  const units = groupedReferences(loose).map(cards => ({ ...referenceUnit(cards), locked: cards.some(isPositionLocked) }));
  for (const id of selectedSections) {
    const display = organization.sectionDisplayBox(id);
    if (!display) continue;
    const cards = organization.members(id, true);
    units.push({ ...display, id, box: organization.sectionBox(id), cards,
      locked: organization.sectionLocked(id) || cards.some(card => card.locked) });
  }
  return units;
}

function alignSelection(action) {
  if (gesture || cornerDrag) return;
  const units = selectionAlignmentUnits();
  const distribute = action.startsWith('distribute-');
  if (units.length < (distribute ? 3 : 2)) return;
  const [, direction] = action.split('-');
  const axis = ['left', 'center', 'right', 'horizontal'].includes(direction) ? 'x' : 'y';
  const anchor = ['left', 'top'].includes(direction) ? 0 : ['right', 'bottom'].includes(direction) ? 1 : 0.5;
  const positions = distribute ? distributedReferencePositions(units, axis) : alignedReferencePositions(units, axis, anchor);
  const moves = positions.filter(({ item, x, y }) => Math.abs(item.x - x) > 1e-8 || Math.abs(item.y - y) > 1e-8);
  if (distribute && (!positions.length || moves.some(({ item }) => item.locked))) {
    toast('Cannot space evenly with these positions.');
    return;
  }
  const movable = moves.filter(({ item }) => !item.locked);
  if (!movable.length) return;
  const before = historyState();
  for (const { item, x, y } of movable) {
    const offset = { x: x - item.x, y: y - item.y };
    if (item.box) moveSectionBox(item, offset);
    for (const card of item.cards) {
      if (!item.id) card.autoSize = false;
      moveReference({ item: card, x: card.x, y: card.y }, offset);
    }
  }
  renderSelectionFrame();
  changed(before);
}

function autoLayoutSelection() {
  const scopes = new Set([...selected].map(card => card.sectionId || null));
  if (scopes.size > 1 || selectedSections.size && !selectedSection) return null;
  const groups = groupedReferences(selected, card => card.groupId).filter(cards => !cards.some(isPositionLocked));
  return { groups, sectionId: selectedSection || scopes.values().next().value };
}

function applyAutoLayout() {
  if (gesture || cornerDrag || pendingAutoLayout || document.querySelector('dialog[open]')) return;
  const selection = autoLayoutSelection();
  if (!selection) {
    toast('Select references in one section or on the canvas.');
    return;
  }
  const { groups, sectionId } = selection;
  if (groups.length < 2) {
    toast('Select at least two movable cards or groups.');
    return;
  }
  const cards = new Set(groups.flat());
  const complete = completeLayoutKeys(cards);
  if ([...cards].some(card => card.layoutId && !complete.has(layoutKey(card)))) {
    toast('Select the whole Auto layout before arranging it.');
    return;
  }
  if (adjustOpen) closeAdjustPanel();
  document.querySelector('.status-menu:popover-open')?.hidePopover();
  closeLoop();
  board.focus({ preventScroll: true });
  const request = { groups, cards, sectionId };
  if (![...cards].some(autoLayoutImagePending)) {
    commitAutoLayout(request);
    return;
  }
  // Offscreen members can be detached. An explicit layout command needs the
  // original aspect ratios even when the selection is larger than the viewport.
  for (const item of cards) if (autoLayoutImagePending(item)) item.media.loading = 'eager';
  const { left, top, right, bottom } = boundsOf(cards);
  revealAutoLayout({ x: left, y: top, width: right - left, height: bottom - top });
  toast(autoLayoutWaiting, 0);
  pendingAutoLayout = { ...request, frame: 0, timer: setTimeout(() => {
    cancelPendingAutoLayout();
    toast('Some image sizes are still unavailable. Try Auto layout after the previews load.');
  }, 8000) };
}

function autoLayoutImagePending(item) {
  return item.type === 'image' && !item.media.hidden && item.media.hasAttribute('src') &&
    !item.media.naturalWidth && !item.media.complete;
}

function cancelPendingAutoLayout() {
  if (!pendingAutoLayout) return;
  clearTimeout(pendingAutoLayout.timer);
  if (pendingAutoLayout.frame) cancelAnimationFrame(pendingAutoLayout.frame);
  pendingAutoLayout = null;
  if (element('toast').textContent === autoLayoutWaiting) element('toast').hidden = true;
}

function checkPendingAutoLayout(item) {
  const request = pendingAutoLayout;
  if (!request?.cards.has(item) || request.frame) return;
  request.frame = requestAnimationFrame(() => {
    request.frame = 0;
    if (request !== pendingAutoLayout) return;
    if (gesture || cornerDrag || layoutGapDrag || document.querySelector('dialog[open]')) {
      cancelPendingAutoLayout();
      return;
    }
    if ([...request.cards].some(autoLayoutImagePending)) return;
    cancelPendingAutoLayout();
    commitAutoLayout(request);
  });
}

function commitAutoLayout({ groups, cards, sectionId }) {
  const current = selectedAutoLayout();
  const section = sectionId && organization.sectionBox(sectionId);
  const padding = section ? Math.min(sectionCardPadding, section.width / 6, section.height / 6) : 0;
  const room = section ? { x: section.x + padding, y: section.y + padding,
    width: section.width - 2 * padding, height: section.height - 2 * padding } : null;
  const { left, top, right } = boundsOf(cards);
  const width = Math.max(1, room?.width ?? right - left);
  const state = { groups, cards, room, sectionId, origin: selectedSection && room ? room : { x: left, y: top } };
  const gap = layoutGap?.gap ?? current?.layoutGap ?? sectionCardGap;
  let plan = autoLayoutPlan(state, width, gap);
  if (room && typeof plan === 'string') {
    for (const fraction of [.85, .7, .55]) {
      const narrower = autoLayoutPlan(state, Math.max(1, width * fraction), gap);
      if (typeof narrower === 'string') continue;
      plan = narrower;
      break;
    }
  }
  if (typeof plan === 'string') {
    toast(plan);
    return;
  }
  const updates = plan.positions.filter(({ item, x, y, width, height }) => Math.abs(item.x - x) > 1e-8 ||
    Math.abs(item.y - y) > 1e-8 || Math.abs(item.width - width) > 1e-8 || Math.abs(item.height - height) > 1e-8);
  if (!updates.length && current) return;
  const before = historyState();
  const layoutId = current?.layoutId ?? crypto.randomUUID();
  for (const card of cards) Object.assign(card, { layoutId, layoutGap: gap, autoSize: false });
  applyAutoLayoutPositions(updates);
  revealAutoLayout(plan.box);
  setSelection(cards);
  changed(before);
}

function applyAutoLayoutPositions(positions) {
  for (const { item, x, y, width, height, scale } of positions) {
    Object.assign(item, { x, y, autoSize: false });
    if (Math.abs(item.width - width) <= 1e-8 && Math.abs(item.height - height) <= 1e-8) {
      renderItemPosition(item);
      continue;
    }
    Object.assign(item, { width, height });
    if (item.textSize !== undefined) item.textSize *= scale;
    if (item.cornerRadius !== undefined) item.cornerRadius *= scale;
    item.sectionScale = undefined;
    renderItem(item);
    restyleResizedCard(item);
  }
}

function removeAutoLayout() {
  if (gesture || selectedSections.size) return;
  const layouts = completeLayoutKeys(selected);
  if (!layouts.size) return;
  const before = historyState();
  for (const item of selected) {
    if (layouts.has(layoutKey(item))) item.layoutId = item.layoutGap = undefined;
  }
  setSelection(selected);
  changed(before);
}

function autoLayoutCardBox(item) {
  const { x, y, width, height } = item;
  let mediaWidth;
  let mediaHeight;
  if (item.type === 'image' && !item.media.hidden && item.media.naturalWidth && item.media.naturalHeight) {
    const geometry = imageViewGeometry(item.media.naturalWidth, item.media.naturalHeight, item.imageView);
    mediaWidth = geometry.width;
    mediaHeight = geometry.height;
  } else if (item.type === 'file') {
    const image = item.fileThumbnail?.isConnected ? item.fileThumbnail : item.media.querySelector('.document-pdf-page');
    mediaWidth = image?.naturalWidth;
    mediaHeight = image?.naturalHeight;
  } else if (isVideo(item)) {
    const poster = [item.offlineImage, item.poster].find(image => image && !image.hidden && image.naturalWidth);
    if (poster) {
      mediaWidth = poster.naturalWidth;
      mediaHeight = poster.naturalHeight;
    } else if (item.type === 'video' && !item.media.hidden) {
      mediaWidth = item.videoWidth;
      mediaHeight = item.videoHeight;
    }
  }
  if (!(mediaWidth > 0 && mediaHeight > 0)) return { x, y, width, height };
  const scale = Math.min(width / mediaWidth, height / mediaHeight);
  const visibleWidth = mediaWidth * scale;
  const visibleHeight = mediaHeight * scale;
  return { x: x + (width - visibleWidth) / 2, y: y + (height - visibleHeight) / 2,
    width: visibleWidth, height: visibleHeight };
}

function layoutUnit(surfaces) {
  const unit = referenceUnit(surfaces);
  const shortest = surfaces.reduce((min, card) => Math.min(min, card.width, card.height), Infinity);
  return { ...unit, minHeight: unit.height / shortest };
}

function layoutCardSurface(item) {
  return { item, ...autoLayoutCardBox(item) };
}

function placeLayoutUnit(unit, x, y, scale) {
  return unit.cards.map(surface => ({
    item: surface.item, scale,
    x: x + (surface.x - unit.x) * scale, y: y + (surface.y - unit.y) * scale,
    width: surface.width * scale, height: surface.height * scale,
  }));
}

function placeLayoutRows(layout, origin) {
  return layout.positions.flatMap(({ unit, x, y, scale }) => placeLayoutUnit(unit, origin.x + x, origin.y + y, scale));
}

function autoLayoutPlan(state, width, gap) {
  const units = state.groups.map(cards => {
    const unit = layoutUnit(cards.map(layoutCardSurface));
    const { left, top } = boundsOf(cards);
    return { ...unit, orderX: left, orderY: top };
  });
  const layout = justifiedReferenceLayout(units, width, gap);
  if (!layout) return 'There is not enough width to arrange these references.';
  const group = { ...state.origin, width: layout.width, height: layout.height };
  const obstacles = items.filter(item => !item.node.hidden && !state.cards.has(item));
  if (!state.room) {
    for (const { id, box } of organization.sectionSelectionBoxes()) {
      if (id !== state.sectionId) obstacles.push(box);
    }
  }
  const padded = obstacles.map(({ x, y, width, height }) => ({ x: x - gap, y: y - gap,
    width: width + 2 * gap, height: height + 2 * gap }));
  // On an open canvas, keep the left edge and use the first clear space below it.
  const bottom = !state.room && padded.reduce((end, obstacle) => Math.max(end, obstacle.y + obstacle.height), group.y);
  const room = state.room || { ...group, width: group.width + 1e-8, height: bottom - group.y + group.height + 1e-8 };
  const origin = nearestSectionPlacement(group, room, padded.filter(obstacle => boxesOverlap(room, obstacle)));
  if (!origin) {
    const extra = Math.ceil(layout.height - room.height);
    return extra > 0 ? `This layout needs ${extra} px more height in the section.` :
      'There is no room to arrange these cards around the other references.';
  }
  const box = { ...group, ...origin };
  return { box, positions: placeLayoutRows(layout, box) };
}

function snapshotAutoLayouts(keys) {
  const cards = items.filter(item => !item.node.hidden && item.layoutId && (!keys || keys.has(layoutKey(item))));
  return groupedReferences(cards, layoutKey).map(members => {
    const units = groupedReferences(members, item => item.groupId).map(group => layoutUnit(group.map(layoutCardSurface)));
    const box = referenceUnit(units);
    const [first] = members;
    return { ...box, members, rows: referenceLayoutRows(units), key: layoutKey(first), id: first.layoutId,
      sectionId: first.sectionId, gap: first.layoutGap ?? sectionCardGap, locked: members.some(isPositionLocked) };
  });
}

function planLayoutEdit(layout, removing, insertion, incoming = []) {
  let firstRow = insertion?.rowIndex ?? layout.rows.length;
  const edited = [];
  for (const [rowIndex, row] of layout.rows.entries()) {
    const units = [];
    for (let column = 0; column <= row.length; column++) {
      if (rowIndex === insertion?.rowIndex && column === insertion.column) units.push(...incoming);
      const unit = row[column];
      if (!unit) continue;
      const kept = unit.cards.filter(surface => !removing.has(surface.item));
      if (kept.length < unit.cards.length) firstRow = Math.min(firstRow, rowIndex);
      if (kept.length) units.push(kept.length === unit.cards.length ? unit : layoutUnit(kept));
    }
    edited.push(units);
  }
  const suffix = edited.slice(firstRow).flat();
  if (!suffix.length) return { layout, positions: [] };
  const result = justifiedReferenceLayout(suffix, layout.width, layout.gap, true);
  if (!result) return null;
  const origin = { x: layout.x, y: layout.rows[firstRow][0].y };
  return { layout, positions: placeLayoutRows(result, origin) };
}

function layoutEditsFit(edits, excluded) {
  if (edits.some(edit => !edit)) return false;
  const moving = new Set(edits.flatMap(edit => edit.positions.map(({ item }) => item)));
  const obstacles = items.filter(item => !item.node.hidden && !moving.has(item) && !excluded.has(item));
  const sectionBoxes = organization.sectionSelectionBoxes();
  const epsilon = 1e-7;
  for (const [index, edit] of edits.entries()) {
    const section = edit.layout.sectionId && organization.sectionBox(edit.layout.sectionId);
    const neighbors = section ? obstacles : [...obstacles,
      ...sectionBoxes.filter(({ id }) => id !== edit.layout.sectionId).map(({ box }) => box)];
    for (const position of edit.positions) {
      if (section && (position.x < section.x - epsilon || position.y < section.y - epsilon ||
        position.x + position.width > section.x + section.width + epsilon ||
        position.y + position.height > section.y + section.height + epsilon)) return false;
      const inside = { x: position.x + epsilon, y: position.y + epsilon,
        width: position.width - 2 * epsilon, height: position.height - 2 * epsilon };
      if (neighbors.some(box => boxesOverlap(inside, box))) return false;
      for (let other = 0; other < index; other++) {
        if (edits[other].positions.some(box => boxesOverlap(inside, box))) return false;
      }
    }
  }
  return true;
}

function compactLayout(layout, removing, excluded = removing) {
  if (layout.locked) return;
  const edit = planLayoutEdit(layout, removing);
  if (layoutEditsFit([edit], excluded)) {
    applyAutoLayoutPositions(edit.positions);
    return;
  }
  // If another reference blocks a reflow, close the gaps within the existing rows.
  let y = layout.y;
  const positions = [];
  for (const row of layout.rows) {
    const units = row.flatMap(unit => {
      const kept = unit.cards.filter(surface => !removing.has(surface.item));
      return kept.length ? [kept.length === unit.cards.length ? unit : layoutUnit(kept)] : [];
    });
    if (!units.length) continue;
    let x = layout.x;
    for (const unit of units) {
      positions.push(...placeLayoutUnit(unit, x, y, 1));
      x += unit.width + layout.gap;
    }
    y += units.reduce((height, unit) => Math.max(height, unit.height), 0) + layout.gap;
  }
  if (layoutEditsFit([{ layout, positions }], excluded)) applyAutoLayoutPositions(positions);
}

function pointInAutoLayout(point, layout, margin = 0) {
  return point.x >= layout.x - margin && point.x <= layout.x + layout.width + margin &&
    point.y >= layout.y - margin && point.y <= layout.y + layout.height + margin;
}

function autoLayoutDropTarget(drag, point) {
  if (!drag.layouts) return null;
  const margin = 5 / view.scale;
  let hit;
  for (const layout of drag.layouts) {
    if (layout.locked || !pointInAutoLayout(point, layout, margin)) continue;
    if (!hit || layout.width * layout.height <= hit.width * hit.height) hit = layout;
  }
  return hit ? { layout: hit, ...referenceLayoutInsertion(hit.rows, point, hit.gap) } : null;
}

function showAutoLayoutDrop(target) {
  layoutInsertGuide.hidden = !target;
  if (!target) return;
  for (const guide of snapGuides.children) guide.hidden = true;
  Object.assign(layoutInsertGuide.style, { left: view.x + target.x * view.scale + 'px',
    top: view.y + target.y * view.scale + 'px', height: target.height * view.scale + 'px' });
}

function dropIntoAutoLayout(drag, target) {
  const source = drag.sourceLayout;
  const cards = drag.positions.map(({ item }) => item);
  if (cards.some(autoLayoutImagePending)) return 'loading';
  const moving = new Set(cards);
  const same = source?.key === target.layout.key;
  const incoming = groupedReferences(cards, item => item.groupId).map(group => layoutUnit(group.map(layoutCardSurface)));
  if (same) {
    const order = source.rows.flat().flatMap(unit => unit.cards.map(({ item }) => item));
    const before = source.rows.slice(0, target.rowIndex).flat().concat(source.rows[target.rowIndex].slice(0, target.column));
    const index = before.flatMap(unit => unit.cards).filter(({ item }) => !moving.has(item)).length;
    const edited = order.filter(item => !moving.has(item));
    edited.splice(index, 0, ...cards);
    if (edited.every((item, i) => item === order[i])) return 'unchanged';
  }
  const edit = planLayoutEdit(target.layout, same ? moving : new Set(), target, incoming);
  const edits = [edit];
  if (source && !source.locked && !same) edits.push(planLayoutEdit(source, moving));
  if (!layoutEditsFit(edits, moving)) return 'blocked';
  for (const card of cards) {
    if (source && cards.length === 1) card.groupId = undefined;
    Object.assign(card, { layoutId: target.layout.id, layoutGap: target.layout.gap,
      sectionId: target.layout.sectionId, sectionScale: undefined });
    organization.restoreItemVisibility(card);
  }
  for (const plan of edits) applyAutoLayoutPositions(plan.positions);
  setSelection([...target.layout.members, ...cards]);
  return 'applied';
}

function revealAutoLayout(box) {
  const margin = 24;
  const availableWidth = board.clientWidth - 2 * margin;
  const availableHeight = board.clientHeight - 2 * margin;
  if (availableWidth <= 0 || availableHeight <= 0) return;
  const x = view.x + box.x * view.scale;
  const y = view.y + box.y * view.scale;
  if (x >= margin - 1 && y >= margin - 1 && x + box.width * view.scale <= availableWidth + margin + 1 &&
    y + box.height * view.scale <= availableHeight + margin + 1) return;
  const scale = Math.max(0.01, Math.min(view.scale, availableWidth / box.width, availableHeight / box.height));
  Object.assign(view, { scale, x: board.clientWidth / 2 - (box.x + box.width / 2) * scale,
    y: board.clientHeight / 2 - (box.y + box.height / 2) * scale });
  renderView();
}

function refreshLayoutGap() {
  const selection = selected.size > 1 ? autoLayoutSelection() : null;
  const layout = selectedAutoLayout();
  const direct = layout || ![...selected].some(card => card.layoutId);
  layoutGap = direct && selection?.groups.length > 1 ? referenceGapLayout(selection.groups.map(cards => ({
    ...referenceUnit(cards.map(autoLayoutCardBox)), cards,
  })), maximumLayoutGap) : null;
  if (layoutGap) {
    layoutGap.sectionId = selection.sectionId;
    layoutGap.layoutId = layout?.layoutId;
  }
}

function renderLayoutGapHandles() {
  const layout = layoutGapDrag?.layout ?? layoutGap;
  layoutGapHandles.hidden = !layout || Boolean(gesture);
  if (layoutGapHandles.hidden) return;
  const gap = layoutGapDrag?.value ?? layout.gap;
  const delta = gap - layout.gap;
  const label = `${Number(gap.toFixed(1))} px`;
  const [horizontal, vertical] = layoutGapHandles.children;
  const position = (handle, x, y) => {
    const screenX = view.x + x * view.scale;
    const screenY = view.y + y * view.scale;
    handle.hidden = !Number.isFinite(screenX + screenY) || (layoutGapDrag?.handle !== handle &&
      (screenX < 0 || screenX > board.clientWidth || screenY < 0 || screenY > board.clientHeight));
    if (handle.hidden) return;
    handle.style.left = `${screenX}px`;
    handle.style.top = `${screenY}px`;
    handle.setAttribute('aria-valuemin', String(layoutGapDrag?.min ?? 0));
    handle.setAttribute('aria-valuemax', String(layoutGapDrag?.max ?? maximumLayoutGap));
    handle.setAttribute('aria-valuenow', String(gap));
    handle.setAttribute('aria-valuetext', label);
    handle.dataset.gapValue = label;
  };
  const rowIndex = layout.rows.findIndex(row => row.length > 1);
  const row = layout.rows[rowIndex];
  const first = layout.rows[0][0];
  const second = layout.rows[1]?.[0];
  if (row) position(horizontal, (row[0].x + row[0].width + row[1].x + delta) / 2,
    row[0].y + row[0].height / 2 + rowIndex * delta);
  else horizontal.hidden = true;
  if (second) position(vertical, first.x + Math.min(first.width, second.width) / 2,
    (first.y + first.height + second.y + delta) / 2);
  else vertical.hidden = true;
}

function prepareLayoutGapEdit(layout) {
  const positions = layout.rows.flatMap((row, rowIndex) => row.flatMap((unit, column) =>
    unit.cards.map(item => ({ item, x: item.x, y: item.y, rowIndex, column }))));
  const moving = new Set(positions.map(({ item }) => item));
  const obstacles = items.filter(item => !item.node.hidden && !moving.has(item));
  const room = layout.sectionId && organization.sectionBox(layout.sectionId);
  if (!room) {
    for (const { id, box } of organization.sectionSelectionBoxes()) {
      if (id !== layout.sectionId) obstacles.push(box);
    }
  }
  const limits = referenceGapLimits(layout, room, obstacles, maximumLayoutGap);
  return { layout, positions, value: layout.gap, applied: layout.gap, ...limits };
}

function applyLayoutGap(edit, gap) {
  if (edit.applied === gap) return;
  const delta = gap - edit.layout.gap;
  edit.applied = gap;
  for (const start of edit.positions) {
    const x = start.column * delta;
    const y = start.rowIndex * delta;
    if (start.item.x !== start.x + x || start.item.y !== start.y + y) moveReference(start, { x, y });
  }
  renderLayoutGapHandles();
}

function finishLayoutGapDrag(commit) {
  const edit = layoutGapDrag;
  if (!edit) return;
  if (edit.frame) cancelAnimationFrame(edit.frame);
  applyLayoutGap(edit, commit ? edit.value : edit.layout.gap);
  layoutGapDrag = null;
  edit.handle.removeAttribute('data-dragging');
  if (edit.handle.hasPointerCapture(edit.pointer)) edit.handle.releasePointerCapture(edit.pointer);
  if (commit && edit.layout.layoutId) {
    for (const { item } of edit.positions) item.layoutGap = edit.value;
  }
  renderSelectionFrame();
  if (commit && edit.value !== edit.layout.gap) changed(edit.before);
}

layoutGapHandles.addEventListener('pointerdown', event => {
  const handle = event.target.closest('.layout-gap-handle');
  if (event.button !== 0 || !handle || !layoutGap || gesture || layoutGapDrag || cornerDrag || space) return;
  cancelPendingAutoLayout();
  event.preventDefault();
  event.stopPropagation();
  const axis = handle.dataset.axis;
  const start = axis === 'x' ? event.clientX : event.clientY;
  handle.focus({ preventScroll: true });
  handle.setPointerCapture(event.pointerId);
  handle.setAttribute('data-dragging', '');
  layoutGapDrag = { ...prepareLayoutGapEdit(layoutGap), handle, axis, start,
    pointer: event.pointerId, scale: view.scale, before: historyState(), frame: 0 };
});

function updateLayoutGapDrag(edit, event) {
  const delta = (edit.axis === 'x' ? event.clientX : event.clientY) - edit.start;
  if (!edit.moved && Math.abs(delta) < 2) return;
  edit.moved = true;
  // The grip sits halfway between a stationary edge and a moving edge.
  edit.value = clamp(Math.round(edit.layout.gap + 2 * delta / edit.scale), edit.min, edit.max);
}

layoutGapHandles.addEventListener('pointermove', event => {
  const edit = layoutGapDrag;
  if (!edit || edit.pointer !== event.pointerId) return;
  updateLayoutGapDrag(edit, event);
  if (!edit.frame && edit.value !== edit.applied) edit.frame = requestAnimationFrame(() => {
    edit.frame = 0;
    applyLayoutGap(edit, edit.value);
  });
});
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) layoutGapHandles.addEventListener(type, event => {
  if (layoutGapDrag?.pointer !== event.pointerId) return;
  event.stopPropagation();
  if (type === 'pointerup') updateLayoutGapDrag(layoutGapDrag, event);
  finishLayoutGapDrag(type === 'pointerup');
});
window.addEventListener('blur', () => finishLayoutGapDrag(false));
window.addEventListener('resize', renderLayoutGapHandles);
layoutGapHandles.addEventListener('keydown', event => {
  if (layoutGapDrag || !layoutGap) return;
  const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key];
  if (!step && event.key !== 'Home' && event.key !== 'End') return;
  event.preventDefault();
  event.stopPropagation();
  const edit = prepareLayoutGapEdit(layoutGap);
  const value = event.key === 'Home' ? edit.min : event.key === 'End' ? edit.max :
    clamp(Math.round(layoutGap.gap + step * (event.shiftKey ? 10 : 1)), edit.min, edit.max);
  if (Math.abs(value - layoutGap.gap) < 1e-8) return;
  const before = historyState();
  applyLayoutGap(edit, value);
  if (edit.layout.layoutId) {
    for (const { item } of edit.positions) item.layoutGap = value;
  }
  renderSelectionFrame();
  changed(before);
});

function openReferenceTags() {
  if (!selected.size) return;
  const tags = normalizeReferenceTags([...selected].flatMap(item => item.tags || []));
  const existing = element('reference-existing-tags');
  existing.replaceChildren(...tags.map(tag => {
    const chip = document.createElement('span');
    chip.className = 'ui-chip';
    chip.textContent = tag;
    return chip;
  }));
  existing.hidden = !tags.length;
  element('reference-tags').value = '';
  element('reference-tag-action').value = 'add';
  element('reference-tag-error').hidden = true;
  element('reference-tag-dialog').showModal();
}

element('reference-tag-form').addEventListener('submit', event => {
  event.preventDefault();
  const tags = normalizeReferenceTags(element('reference-tags').value.split(','));
  const error = element('reference-tag-error');
  if (!tags.length) {
    error.textContent = 'Enter at least one tag.';
    error.hidden = false;
    return;
  }
  const removing = element('reference-tag-action').value === 'remove';
  const keys = new Set(tags.map(tag => tag.toLowerCase()));
  const changes = [...selected].map(item => {
    const current = item.tags || [];
    const next = removing ? current.filter(tag => !keys.has(tag.toLowerCase())) : normalizeReferenceTags([...current, ...tags]);
    return { item, next, changed: next.length !== current.length };
  });
  if (changes.some(({ next }) => next.length > referenceTagLimit)) {
    error.textContent = `Use up to ${referenceTagLimit} tags per reference.`;
    error.hidden = false;
    return;
  }
  if (changes.some(change => change.changed)) {
    const before = historyState();
    for (const { item, next, changed: updated } of changes) if (updated) item.tags = next;
    changed(before);
  }
  element('reference-tag-dialog').close();
});

function setTool(next) {
  if (canvasLocked && !['select', 'hand'].includes(next)) return;
  if (next !== 'select' && orbitItem) setModelOrbit(null);
  if (['pen', 'marker', 'eraser'].includes(next)) inkTool = next;
  tool = next;
  board.dataset.tool = tool;
  const inkButton = element('ink-tool');
  const label = { pen: 'Pen', marker: 'Marker', eraser: 'Eraser' }[inkTool];
  inkButton.querySelector('.ui-tabbar-label > span').textContent = label;
  inkButton.setAttribute('aria-label', label);
  setShortcutTip(inkButton, label, inkTool);
  setIcon(inkButton.querySelector('i'), inkTool);
  refreshInkOptions();
  const shapeButton = element('new-shape-picker');
  setIcon(shapeButton.firstElementChild, shape);
  shapeButton.querySelector('span').textContent = shapeNames[shape];
  refreshShapeDefaults();
  for (const [button, active] of [[inkButton, tool === inkTool], [element('shape-tool'), tool === 'shape'],
    [element('text-tool'), tool === 'note'], [element('section-tool'), tool === 'section']]) {
    button.setAttribute('aria-pressed', String(active));
  }
  if (['pen', 'marker', 'eraser', 'shape', 'note', 'section'].includes(tool)) setSelection([]);
  else {
    refreshShelfOptions(selected.size === 1 ? selected.values().next().value : null);
    refreshStatus();
  }
}

function refreshShelfOptions(single) {
  let nextOptions;
  if (tool === inkTool) nextOptions = element('ink-options');
  else if (tool === 'shape') nextOptions = element('shape-options');
  else if (tool === 'note') nextOptions = element('text-options');
  if (nextOptions === shelfOptions) return;
  if (shelfOptions) shelfOptions.hidden = true;
  shelfOptions = nextOptions;
  if (shelfOptions) {
    shelfOptions.hidden = false;
    placeShelfOptions();
  }
}

function styledSelection() {
  if (tool !== 'select' || selected.size !== 1) return null;
  const item = selected.values().next().value;
  return item.type === 'text' || Object.hasOwn(shapeNames, item.shape) ? item : null;
}

function selectedImages() {
  return items.filter(item => selected.has(item) && item.type === 'image');
}

function adjustmentImages(images = selectedImages()) {
  const context = images.length && adjustContext();
  if (!context || context.gl.isContextLost()) return [];
  return images.filter(item => {
    const source = imageAdjustmentSource(item);
    return source && (!item.adjustUnsupported || item.adjustSourceKey !== source.currentSrc);
  });
}

function adjustMediaReady(item) {
  if (!adjustOpen || !selected.has(item)) return;
  syncAdjustValues();
  scheduleAdjustHistogram();
}

function openAdjustPanel() {
  if (!selectedImages().length) return;
  adjustInvoker = document.activeElement;
  adjustOpen = true;
  board.setAttribute('data-adjust-docked', '');
  setAdjustCompare(false);
  syncAdjustPanel();
  placeAdjustPanelOnRight();
  revealAdjustedImages();
  adjustSliders.scrollTop = 0;
  const firstSlider = adjustSliders.querySelector('input[type="range"]:not(:disabled)');
  (firstSlider || adjustCompare.querySelector('[aria-pressed="true"]')).focus({ preventScroll: true });
}

function closeAdjustPanel({ restoreView = false } = {}) {
  const focused = document.activeElement;
  const restoreFocus = [adjustPanel, adjustMorePicker, blendPicker].some(surface => surface.contains(focused));
  const previousView = restoreView && adjustCamera?.before;
  adjustCamera = undefined;
  adjustOpen = false;
  adjustPanel.hidden = true;
  board.removeAttribute('data-adjust-docked');
  board.style.removeProperty('--adjust-panel-reserved');
  placeShelfOptions();
  adjustSaveForm.hidden = true;
  adjustGrayscale.checked = false;
  setAdjustHistogramVisible(false);
  setAdjustCompare(false);
  if (blendPicker.matches(':popover-open')) blendPicker.hidePopover();
  if (adjustMorePicker.matches(':popover-open')) adjustMorePicker.hidePopover();
  if (previousView) {
    Object.assign(view, previousView);
    renderView();
  }
  if (restoreFocus) {
    const adjustButton = element('adjust-image');
    const trigger = [adjustInvoker, adjustButton].find(node => node && node !== document.body && node.getClientRects().length);
    (trigger || board).focus({ preventScroll: true });
  }
  adjustInvoker = null;
}

function syncAdjustPanel() {
  const images = selectedImages();
  if (!images.length) {
    if (adjustOpen) closeAdjustPanel();
    return;
  }
  if (!adjustOpen) {
    adjustPanel.hidden = true;
    return;
  }
  adjustPanel.hidden = false;
  if (!document.body.classList.contains('canvas-only')) clampAdjustPanel();
  syncAdjustValues();
  syncBlendMenu();
  syncAdjustView();
  scheduleAdjustHistogram();
}

const ADJUST_PANEL_SIZE_KEY = 'frame.adjust.panel';
const ADJUST_PANEL_MARGIN = 8;
const ADJUST_PANEL_MIN_WIDTH = 280;
const ADJUST_PANEL_MIN_HEIGHT = 360;

function adjustPanelBounds() {
  const bounds = board.getBoundingClientRect();
  return { left: bounds.left, top: bounds.top, width: bounds.width, height: bounds.height };
}

function adjustPanelLimits() {
  const bounds = adjustPanelBounds();
  return {
    maxWidth: Math.min(bounds.width - 2 * ADJUST_PANEL_MARGIN, clamp(bounds.width * .55, ADJUST_PANEL_MIN_WIDTH, 560)),
    maxHeight: Math.min(860, bounds.height - 2 * ADJUST_PANEL_MARGIN),
  };
}

function saveAdjustPanelSize() {
  localStorage.setItem(ADJUST_PANEL_SIZE_KEY, JSON.stringify({
    width: adjustPanel.offsetWidth, height: adjustPanel.offsetHeight,
  }));
}

function clampAdjustPanel() {
  const margin = ADJUST_PANEL_MARGIN;
  const bounds = adjustPanelBounds();
  const { maxWidth, maxHeight } = adjustPanelLimits();
  const width = Math.min(Math.max(Math.min(ADJUST_PANEL_MIN_WIDTH, maxWidth), adjustPanel.offsetWidth || 304), maxWidth);
  const height = Math.min(Math.max(Math.min(ADJUST_PANEL_MIN_HEIGHT, maxHeight), adjustPanel.offsetHeight || 420), maxHeight);
  adjustPanel.style.width = width + 'px';
  adjustPanel.style.height = height + 'px';
  const minLeft = bounds.left + margin;
  const minTop = bounds.top + margin;
  const right = bounds.left + bounds.width - width - margin;
  const docked = board.hasAttribute('data-adjust-docked');
  const left = docked ? right : clamp(adjustPanel.offsetLeft, minLeft, right);
  const top = Math.min(Math.max(minTop, adjustPanel.offsetTop), Math.max(minTop, bounds.top + bounds.height - height - margin));
  adjustPanel.style.left = left + 'px';
  adjustPanel.style.top = top + 'px';
  if (docked) board.style.setProperty('--adjust-panel-reserved', width + 2 * margin + 'px');
  scheduleAdjustHistogram();
}

function placeAdjustPanelOnRight() {
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem(ADJUST_PANEL_SIZE_KEY) || 'null'); } catch {}
  const bounds = adjustPanelBounds();
  const { maxWidth, maxHeight } = adjustPanelLimits();
  const width = clamp(Number.isFinite(saved?.width) ? saved.width : adjustPanel.offsetWidth,
    Math.min(ADJUST_PANEL_MIN_WIDTH, maxWidth), maxWidth);
  const height = clamp(Number.isFinite(saved?.height) ? saved.height : maxHeight,
    Math.min(ADJUST_PANEL_MIN_HEIGHT, maxHeight), maxHeight);
  adjustPanel.style.width = width + 'px';
  adjustPanel.style.height = height + 'px';
  adjustPanel.style.left = bounds.left + bounds.width - width - ADJUST_PANEL_MARGIN + 'px';
  adjustPanel.style.top = bounds.top + ADJUST_PANEL_MARGIN + 'px';
  board.style.setProperty('--adjust-panel-reserved', width + 2 * ADJUST_PANEL_MARGIN + 'px');
  placeShelfOptions();
}

function revealAdjustedImages() {
  if (!board.hasAttribute('data-adjust-docked') || document.body.classList.contains('canvas-only')) return;
  const images = selectedImages();
  if (!images.length) return;
  const { left, top, right, bottom } = boundsOf(images);
  const margin = 2 * ADJUST_PANEL_MARGIN;
  const availableRight = adjustPanel.offsetLeft - board.offsetLeft - margin;
  const availableBottom = board.clientHeight - shelf.offsetHeight - 2 * margin;
  if (availableRight <= margin || availableBottom <= margin) return;
  const scale = clamp(Math.min(view.scale, (availableRight - margin) / (right - left),
    (availableBottom - margin) / (bottom - top)), 0.01, 8);
  const x = scale === view.scale ? clamp(view.x, margin - left * scale, availableRight - right * scale) :
    (margin + availableRight - (left + right) * scale) / 2;
  const y = scale === view.scale ? clamp(view.y, margin - top * scale, availableBottom - bottom * scale) :
    (margin + availableBottom - (top + bottom) * scale) / 2;
  if (sameCamera(view, { x, y, scale })) return;
  adjustCamera = { before: adjustCamera?.before || { ...view }, revealed: { x, y, scale } };
  Object.assign(view, adjustCamera.revealed);
  renderView();
}

let adjustDrag = null;
adjustPanelHandle.addEventListener('pointerdown', event => {
  if (event.button !== 0 || event.target.closest('button')) return;
  const rect = adjustPanel.getBoundingClientRect();
  adjustDrag = { pointer: event.pointerId, startX: event.clientX, startY: event.clientY, left: rect.left, top: rect.top };
  adjustPanelHandle.setPointerCapture(event.pointerId);
  adjustPanel.classList.add('dragging');
  event.preventDefault();
});
adjustPanelHandle.addEventListener('pointermove', event => {
  if (!adjustDrag || event.pointerId !== adjustDrag.pointer) return;
  if (event.clientX !== adjustDrag.startX || event.clientY !== adjustDrag.startY) {
    board.removeAttribute('data-adjust-docked');
    board.style.removeProperty('--adjust-panel-reserved');
    placeShelfOptions();
  }
  const margin = ADJUST_PANEL_MARGIN;
  const bounds = adjustPanelBounds();
  const minLeft = bounds.left + margin;
  const minTop = bounds.top + margin;
  const left = Math.min(Math.max(minLeft, adjustDrag.left + event.clientX - adjustDrag.startX), Math.max(minLeft, bounds.left + bounds.width - adjustPanel.offsetWidth - margin));
  const top = Math.min(Math.max(minTop, adjustDrag.top + event.clientY - adjustDrag.startY), Math.max(minTop, bounds.top + bounds.height - adjustPanel.offsetHeight - margin));
  adjustPanel.style.left = left + 'px';
  adjustPanel.style.top = top + 'px';
});
for (const type of ['pointerup', 'pointercancel']) {
  adjustPanelHandle.addEventListener(type, event => {
    if (!adjustDrag || event.pointerId !== adjustDrag.pointer) return;
    adjustDrag = null;
    adjustPanel.classList.remove('dragging');
  });
}

let adjustResize = null;
adjustResizeHandle.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  const rect = adjustPanel.getBoundingClientRect();
  adjustResize = { pointer: event.pointerId, startX: event.clientX, startY: event.clientY, width: rect.width, height: rect.height };
  adjustResizeHandle.setPointerCapture(event.pointerId);
  adjustPanel.classList.add('resizing');
  event.preventDefault();
  event.stopPropagation();
});
adjustResizeHandle.addEventListener('pointermove', event => {
  if (!adjustResize || event.pointerId !== adjustResize.pointer) return;
  const { maxWidth, maxHeight } = adjustPanelLimits();
  const minWidth = Math.min(ADJUST_PANEL_MIN_WIDTH, maxWidth);
  const minHeight = Math.min(ADJUST_PANEL_MIN_HEIGHT, maxHeight);
  const horizontal = board.hasAttribute('data-adjust-docked') ? adjustResize.startX - event.clientX : event.clientX - adjustResize.startX;
  const width = Math.min(Math.max(minWidth, adjustResize.width + horizontal), maxWidth);
  const height = Math.min(Math.max(minHeight, adjustResize.height + event.clientY - adjustResize.startY), maxHeight);
  adjustPanel.style.width = width + 'px';
  adjustPanel.style.height = height + 'px';
  clampAdjustPanel();
});
for (const type of ['pointerup', 'pointercancel']) {
  adjustResizeHandle.addEventListener(type, event => {
    if (!adjustResize || event.pointerId !== adjustResize.pointer) return;
    adjustResize = null;
    adjustPanel.classList.remove('resizing');
    saveAdjustPanelSize();
    revealAdjustedImages();
    placeShelfOptions();
  });
}
window.addEventListener('resize', () => {
  if (adjustPanel.hidden || document.body.classList.contains('canvas-only')) return;
  clampAdjustPanel();
  revealAdjustedImages();
  placeShelfOptions();
});

let adjustOriginal = false;
function setAdjustCompare(original) {
  adjustOriginal = original;
  for (const button of adjustCompare.querySelectorAll('[data-compare]')) {
    const pressed = (button.dataset.compare === 'original') === original;
    button.setAttribute('aria-pressed', String(pressed));
    button.tabIndex = pressed ? 0 : -1;
  }
  syncAdjustView();
  scheduleAdjustHistogram();
}
adjustCompare.addEventListener('click', event => {
  const button = event.target.closest('[data-compare]');
  if (button) setAdjustCompare(button.dataset.compare === 'original');
});
adjustCompare.addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  const original = event.key === 'Home' ? false : event.key === 'End' ? true : !adjustOriginal;
  setAdjustCompare(original);
  adjustCompare.querySelector('[aria-pressed="true"]').focus();
});

let adjustHistogramFrame = 0;
function scheduleAdjustHistogram() {
  if (!adjustOpen || adjustHistogramPanel.hidden || adjustHistogramFrame) return;
  adjustHistogramFrame = requestAnimationFrame(() => {
    adjustHistogramFrame = 0;
    drawAdjustHistogram();
  });
}

function setAdjustHistogramVisible(visible) {
  adjustHistogramPanel.hidden = !visible;
  adjustHistogramToggle.setAttribute('aria-expanded', String(visible));
  adjustHistogramToggle.textContent = visible ? 'Hide histogram' : 'Show histogram';
  scheduleAdjustHistogram();
}

adjustHistogramToggle.addEventListener('click', () => {
  setAdjustHistogramVisible(adjustHistogramPanel.hidden);
  adjustMorePicker.hidePopover();
});

function adjustHistogramSource(item) {
  const media = imageAdjustmentSource(item);
  if (!media) return null;
  const key = media.currentSrc || media.getAttribute('src') || '';
  if (item.adjustHistogramSource && item.adjustHistogramSourceKey === key) return item.adjustHistogramSource;
  const scale = Math.min(1, 384 / Math.max(media.naturalWidth, media.naturalHeight));
  const proxy = document.createElement('canvas');
  proxy.width = Math.max(1, Math.round(media.naturalWidth * scale));
  proxy.height = Math.max(1, Math.round(media.naturalHeight * scale));
  try {
    proxy.getContext('2d').drawImage(media, 0, 0, proxy.width, proxy.height);
  } catch {
    return null;
  }
  item.adjustHistogramSource = proxy;
  item.adjustHistogramSourceKey = key;
  return proxy;
}

function drawAdjustHistogram() {
  if (!adjustOpen || adjustHistogramPanel.hidden || document.body.classList.contains('canvas-only')) return;
  const item = adjustmentImages()[0];
  const source = item && adjustHistogramSource(item);
  let output;
  try {
    if (source) output = renderAdjustedToCanvas(source, adjustOriginal ? null : item.adjustments, 384);
  } catch { /* The chart may be unavailable for the selected image. */ }
  renderAdjustHistogram(output);
}

function renderAdjustHistogram(output) {
  const canvas = adjustHistogram;
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, width, height);
  if (!output) return;
  let pixels;
  try {
    pixels = output.getContext('2d').getImageData(0, 0, output.width, output.height).data;
  } catch {
    return;
  }
  const bins = new Uint32Array(64);
  const stride = Math.max(1, Math.floor((output.width * output.height) / 20000));
  for (let index = 0; index < pixels.length; index += 4 * stride) {
    if (!pixels[index + 3]) continue;
    const luma = (0.2126 * pixels[index] + 0.7152 * pixels[index + 1] + 0.0722 * pixels[index + 2]) / 255;
    bins[Math.min(63, Math.floor(luma * 64))]++;
  }
  let maximum = 0;
  for (const count of bins) maximum = Math.max(maximum, count);
  maximum = maximum || 1;
  context.beginPath();
  context.moveTo(0, height);
  for (let index = 0; index < bins.length; index++) {
    const x = index / (bins.length - 1) * width;
    context.lineTo(x, height - bins[index] / maximum * height);
  }
  context.lineTo(width, height);
  context.closePath();
  context.fillStyle = getComputedStyle(canvas).color;
  context.globalAlpha = 0.55;
  context.fill();
  context.globalAlpha = 1;
}

element('adjust-panel-close').addEventListener('click', () => closeAdjustPanel({ restoreView: true }));
adjustPanel.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  if ([blendPicker, adjustMorePicker].some(popup => popup.matches(':popover-open'))) return;
  event.preventDefault();
  event.stopPropagation();
  closeAdjustPanel({ restoreView: true });
});
buildAdjustSliders();
adjustMenuReset.addEventListener('click', () => {
  adjustMorePicker.hidePopover();
  const images = selectedImages();
  if (!images.length || !images.some(item => item.adjustments)) return;
  const before = historyState();
  for (const item of images) {
    delete item.adjustments;
    syncAdjustLayer(item);
  }
  syncAdjustValues();
  scheduleAdjustHistogram();
  changed(before);
});

const ADJUST_PRESETS_KEY = 'frame.adjust.presets';
const ADJUST_CLIPBOARD_KEY = 'frame.adjust.settings';

function loadAdjustPresets() {
  try {
    const list = JSON.parse(localStorage.getItem(ADJUST_PRESETS_KEY) || '[]');
    return Array.isArray(list) ? list.filter(entry => entry && typeof entry.name === 'string').slice(0, 20) : [];
  } catch {
    return [];
  }
}

function storeAdjustPresets(list) {
  localStorage.setItem(ADJUST_PRESETS_KEY, JSON.stringify(list.slice(0, 20)));
}

function renderAdjustPresets(selected = '') {
  adjustPresets.replaceChildren(new Option('Presets…', ''));
  for (const preset of loadAdjustPresets()) adjustPresets.append(new Option(preset.name, preset.name));
  adjustPresets.value = selected;
  syncAdjustPresetAction();
  adjustPresetRow.hidden = adjustPresets.options.length < 2 || !adjustSaveForm.hidden;
  adjustMenuDelete.disabled = !selected;
}

function syncAdjustPresetAction(images = adjustmentImages()) {
  adjustApplyPreset.hidden = !adjustPresets.value;
  adjustApplyPreset.disabled = !images.length || adjustApplyPreset.hidden;
}

function sameAdjustments(a, b) {
  return ADJUST_KEYS.every(key => Math.abs((a?.[key] || 0) - (b?.[key] || 0)) < 0.0001);
}

function applyAdjustmentsToSelection(adjustments, message) {
  const images = adjustmentImages();
  if (!images.length) return;
  const normalized = normalizeAdjustments(adjustments);
  if (images.every(item => sameAdjustments(item.adjustments, normalized))) {
    if (message) toast(message);
    return;
  }
  const before = historyState();
  for (const item of images) {
    item.adjustments = normalized ? { ...normalized } : undefined;
    syncAdjustLayer(item);
  }
  syncAdjustValues();
  scheduleAdjustHistogram();
  changed(before);
  if (message) toast(message);
}

function showAdjustMore() {
  if (adjustMorePicker.matches(':popover-open')) { adjustMorePicker.hidePopover(); return; }
  const first = adjustmentImages()[0];
  adjustMenuSave.disabled = adjustMenuCopy.disabled = !hasAdjustments(first);
  adjustMenuPaste.disabled = !first;
  adjustMenuDelete.disabled = !adjustPresets.value;
  adjustMenuReset.disabled = !selectedImages().some(hasAdjustments);
  adjustHistogramToggle.disabled = adjustHistogramPanel.hidden && !first;
  setAdjustPresetForm(false);
  adjustMorePicker.showPopover({ source: adjustMore });
  positionAdjustMore();
}

function positionAdjustMore() {
  const rect = adjustMore.getBoundingClientRect();
  const width = adjustMorePicker.offsetWidth;
  const height = adjustMorePicker.offsetHeight;
  const left = Math.min(Math.max(8, rect.right - width), Math.max(8, innerWidth - width - 8));
  const above = rect.top - height - 6;
  const top = Math.min(Math.max(8, above >= 8 ? above : rect.bottom + 6), Math.max(8, innerHeight - height - 8));
  adjustMorePicker.style.left = left + 'px';
  adjustMorePicker.style.top = top + 'px';
}

function setAdjustPresetForm(editing) {
  adjustSaveForm.hidden = !editing;
  adjustPresetRow.hidden = editing || adjustPresets.options.length < 2;
  if (adjustMorePicker.matches(':popover-open')) positionAdjustMore();
}

adjustMore.addEventListener('click', showAdjustMore);
adjustMorePicker.addEventListener('toggle', () => {
  adjustMore.setAttribute('aria-expanded', String(adjustMorePicker.matches(':popover-open')));
});

adjustMenuCopy.addEventListener('click', () => {
  const item = adjustmentImages()[0];
  adjustMorePicker.hidePopover();
  if (!hasAdjustments(item)) return;
  localStorage.setItem(ADJUST_CLIPBOARD_KEY, JSON.stringify(item.adjustments));
  toast('Adjustments copied');
});
adjustMenuPaste.addEventListener('click', () => {
  adjustMorePicker.hidePopover();
  if (!adjustmentImages().length) return;
  let adjustments = null;
  try { adjustments = JSON.parse(localStorage.getItem(ADJUST_CLIPBOARD_KEY) || 'null'); } catch {}
  if (!adjustments) { toast('No adjustments copied yet'); return; }
  applyAdjustmentsToSelection(adjustments, 'Adjustments pasted');
});
adjustMenuSave.addEventListener('click', () => {
  const item = adjustmentImages()[0];
  if (!hasAdjustments(item)) return;
  setAdjustPresetForm(true);
  adjustPresetName.value = '';
  adjustPresetName.focus();
});
adjustMenuDelete.addEventListener('click', () => {
  const name = adjustPresets.value;
  adjustMorePicker.hidePopover();
  if (!name) return;
  storeAdjustPresets(loadAdjustPresets().filter(entry => entry.name !== name));
  renderAdjustPresets();
  toast(`Preset “${name}” deleted`);
});
adjustPresets.addEventListener('change', () => {
  syncAdjustPresetAction();
  adjustMenuDelete.disabled = !adjustPresets.value;
});
adjustApplyPreset.addEventListener('click', () => {
  const name = adjustPresets.value;
  if (!name) return;
  const preset = loadAdjustPresets().find(entry => entry.name === name);
  if (!preset) return;
  applyAdjustmentsToSelection(preset.adjustments, `Preset “${name}” applied`);
  adjustMorePicker.hidePopover();
});
adjustPresetCancel.addEventListener('click', () => {
  setAdjustPresetForm(false);
  adjustMenuSave.focus();
});
adjustSaveForm.addEventListener('submit', event => {
  event.preventDefault();
  const name = adjustPresetName.value.trim().slice(0, 40);
  const item = adjustmentImages()[0];
  if (!name || !hasAdjustments(item)) return;
  const list = loadAdjustPresets().filter(entry => entry.name !== name);
  list.unshift({ name, adjustments: { ...item.adjustments } });
  storeAdjustPresets(list);
  renderAdjustPresets(name);
  setAdjustPresetForm(false);
  toast(`Preset “${name}” saved`);
});
renderAdjustPresets();

function formatAdjustValue(def, value) {
  const number = def.key === 'exposure' ? value.toFixed(2) : Math.round(value);
  const units = def.key === 'exposure' ? ' EV' : def.key === 'hue' ? ' degrees' : '';
  return (value > 0 ? '+' : '') + number + units;
}

function adjustNumberText(def, value) {
  return def.key === 'exposure' ? String(Number(value.toFixed(2))) : String(Math.round(value));
}

function setAdjustFill(input, def, value) {
  const percent = (value - def.min) / (def.max - def.min) * 100;
  input.style.setProperty('--value', percent);
  input.setAttribute('aria-valuetext', input.closest('[data-mixed]') ? 'Mixed' : formatAdjustValue(def, value));
}

function buildAdjustSliders() {
  const fragment = document.createDocumentFragment();
  for (const group of ['light', 'color', 'detail']) {
    const section = document.createElement('section');
    section.className = 'adjust-group';
    section.dataset.adjustGroup = group;
    const title = document.createElement('h3');
    title.id = 'adjust-' + group + '-heading';
    title.className = 'adjust-group-title';
    title.textContent = group === 'light' ? 'Light' : group === 'color' ? 'Color' : 'Detail';
    section.setAttribute('aria-labelledby', title.id);
    const content = document.createElement('div');
    content.className = 'adjust-group-content';
    section.append(title, content);
    if (group === 'color') content.append(adjustGrayscaleField);
    for (const def of ADJUST_DEFS.filter(entry => entry.group === group)) {
      const row = document.createElement('div');
      row.className = 'adjust-row';
      row.dataset.adjust = def.key;
      const head = document.createElement('span');
      head.className = 'adjust-row-head';
      const name = document.createElement('span');
      name.textContent = def.label;
      const valueField = document.createElement('input');
      valueField.type = 'number';
      valueField.className = 'ui-input ui-input--sm adjust-number';
      valueField.min = def.min;
      valueField.max = def.max;
      valueField.step = def.step;
      valueField.value = '0';
      valueField.setAttribute('aria-label', def.label + ' value');
      head.append(name, valueField);
      const input = document.createElement('input');
      input.type = 'range';
      input.className = 'ui-range';
      input.min = def.min;
      input.max = def.max;
      input.step = def.step;
      input.value = 0;
      input.setAttribute('aria-label', def.label);
      setAdjustFill(input, def, 0);
      input.addEventListener('input', () => {
        if (!adjustBefore) adjustBefore = historyState();
        const value = Number(input.value);
        row.removeAttribute('data-mixed');
        valueField.value = adjustNumberText(def, value);
        setAdjustFill(input, def, value);
        applyAdjustment(def.key, value);
      });
      input.addEventListener('change', () => {
        if (!adjustBefore) return;
        const before = adjustBefore;
        adjustBefore = null;
        changed(before);
        lastAdjustCommit = { input, time: performance.now(), before };
      });
      input.addEventListener('dblclick', () => {
        const images = adjustmentImages();
        if (!images.length) return;
        const atDefault = images.every(item => !item.adjustments?.[def.key]);
        const recent = lastAdjustCommit?.input === input && performance.now() - lastAdjustCommit.time < 500;
        const before = recent ? lastAdjustCommit.before : historyState();
        input.value = 0;
        valueField.value = '0';
        setAdjustFill(input, def, 0);
        row.removeAttribute('data-mixed');
        applyAdjustment(def.key, 0);
        if (atDefault) return;
        if (recent) undoStack.pop();
        changed(before);
      });
      valueField.addEventListener('keydown', event => {
        if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); valueField.blur(); }
        if (event.key === 'Escape') { event.stopPropagation(); syncAdjustValues(); valueField.blur(); }
      });
      valueField.addEventListener('change', () => {
        const images = adjustmentImages();
        if (!images.length) return;
        const parsed = valueField.valueAsNumber;
        if (!Number.isFinite(parsed)) { syncAdjustValues(); return; }
        const clamped = Math.min(def.max, Math.max(def.min, parsed));
        const rounded = Math.round(clamped / def.step) * def.step;
        const current = images[0].adjustments?.[def.key] || 0;
        const mixed = row.hasAttribute('data-mixed');
        if (!mixed && Math.abs(rounded - current) < 0.0001) { syncAdjustValues(); return; }
        const before = historyState();
        row.removeAttribute('data-mixed');
        input.value = rounded;
        setAdjustFill(input, def, rounded);
        applyAdjustment(def.key, rounded);
        changed(before);
        syncAdjustValues();
      });
      row.append(head, input);
      content.append(row);
    }
    fragment.append(section);
  }
  adjustSliders.append(fragment);
}

let adjustBefore = null;
let lastAdjustCommit = null;
const pendingAdjustLayers = new Set();
let adjustLayerFrame = 0;

function applyAdjustment(key, value) {
  for (const item of adjustmentImages()) {
    item.adjustments = normalizeAdjustments({ ...item.adjustments, [key]: value });
    pendingAdjustLayers.add(item);
  }
  if (pendingAdjustLayers.size && !adjustLayerFrame) {
    adjustLayerFrame = requestAnimationFrame(() => {
      adjustLayerFrame = 0;
      for (const item of pendingAdjustLayers) syncAdjustLayer(item);
      pendingAdjustLayers.clear();
    });
  }
  scheduleAdjustHistogram();
}

function syncAdjustView() {
  imageViewport.invalidate();
  const active = adjustOpen && !document.body.classList.contains('canvas-only');
  for (const item of items) {
    if (item.type !== 'image') continue;
    const previewed = active && selected.has(item);
    item.node.toggleAttribute('data-adjust-original', previewed && adjustOriginal);
    item.node.toggleAttribute('data-grayscale', previewed && adjustGrayscale.checked);
  }
}

adjustGrayscale.addEventListener('change', () => {
  syncAdjustView();
  scheduleAdjustHistogram();
});

function syncAdjustValues() {
  const selection = selectedImages();
  const images = adjustmentImages(selection);
  syncAdjustPresetAction(images);
  adjustSourceStatus.hidden = images.length === selection.length;
  if (!adjustSourceStatus.hidden) {
    if (selection.some(item => !item.media?.naturalWidth || item.adjustNetworkSource?.pending)) {
      adjustSourceStatus.textContent = 'Loading image colors…';
    } else if (images.length) {
      adjustSourceStatus.textContent = `Color adjustments apply to ${images.length} of ${selection.length} images.`;
    } else if (selection.every(isAnimatedAdjustmentImage)) {
      adjustSourceStatus.textContent = 'Color adjustments are available for still images.';
    } else {
      adjustSourceStatus.textContent = 'Color adjustments are unavailable for this image.';
    }
  }
  for (const def of ADJUST_DEFS) {
    const row = adjustSliders.querySelector(`[data-adjust="${def.key}"]`);
    if (!row) continue;
    const values = images.map(item => item.adjustments?.[def.key] || 0);
    const first = values[0] ?? 0;
    const mixed = values.some(value => Math.abs(value - first) > 0.0001);
    const input = row.querySelector('input[type="range"]');
    const valueField = row.querySelector('.adjust-number');
    input.disabled = valueField.disabled = !images.length;
    if (mixed) {
      row.setAttribute('data-mixed', '');
      input.value = 0;
      valueField.value = '';
      valueField.placeholder = '—';
    } else {
      row.removeAttribute('data-mixed');
      input.value = first;
      valueField.value = adjustNumberText(def, first);
      valueField.placeholder = '';
    }
    setAdjustFill(input, def, Number(input.value));
  }
}

function buildBlendMenu() {
  if (blendList.childElementCount) return;
  for (const [mode, label] of BLEND_MODES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-menu-item';
    button.dataset.blend = mode;
    button.setAttribute('role', 'option');
    const text = document.createElement('span');
    text.textContent = label;
    button.append(text);
    button.addEventListener('click', () => {
      setBlendMode(mode);
      blendPicker.hidePopover();
    });
    blendList.append(button);
  }
}

function selectedBlendMode() {
  const modes = selectedImages().map(item => item.blendMode || 'normal');
  return modes.every(mode => mode === modes[0]) ? modes[0] : '';
}

function syncBlendMenu() {
  const current = selectedBlendMode();
  for (const button of blendList.querySelectorAll('[data-blend]')) {
    const selected = button.dataset.blend === current;
    button.setAttribute('aria-selected', String(selected));
    const existing = button.querySelector('[data-icon="check"]');
    if (selected && !existing) {
      const check = document.createElement('i');
      setIcon(check, 'check');
      button.append(check);
    } else if (!selected && existing) {
      existing.remove();
    }
  }
  const label = current === '' ? 'Mixed' : (BLEND_MODES.find(([mode]) => mode === current)?.[1] || 'Normal');
  adjustBlend.title = 'Blend mode · ' + label;
  adjustBlendLabel.textContent = label;
}

function setBlendMode(mode) {
  const images = selectedImages();
  if (!images.length) return;
  const next = mode === 'normal' ? undefined : mode;
  if (images.every(item => (item.blendMode || 'normal') === mode)) return;
  const before = historyState();
  for (const item of images) {
    item.blendMode = next;
    item.node.style.mixBlendMode = item.blendMode || '';
    item.node.toggleAttribute('data-blend', Boolean(item.blendMode));
  }
  syncBlendMenu();
  renderSelectionFrame();
  changed(before);
}

adjustBlend.addEventListener('click', () => {
  if (!selectedImages().length) return;
  if (blendPicker.matches(':popover-open')) { blendPicker.hidePopover(); return; }
  buildBlendMenu();
  syncBlendMenu();
  blendPicker.showPopover({ source: adjustBlend });
  const rect = adjustBlend.getBoundingClientRect();
  const width = blendPicker.offsetWidth;
  const height = blendPicker.offsetHeight;
  const left = Math.min(Math.max(8, rect.left), Math.max(8, innerWidth - width - 8));
  const above = rect.top - height - 6;
  const top = Math.min(Math.max(8, above >= 8 ? above : rect.bottom + 6), Math.max(8, innerHeight - height - 8));
  blendPicker.style.left = left + 'px';
  blendPicker.style.top = top + 'px';
});
blendPicker.addEventListener('toggle', () => {
  adjustBlend.setAttribute('aria-expanded', String(blendPicker.matches(':popover-open')));
});

function shapeCornerGeometry(item) {
  if (item?.shape !== 'rectangle' || item.node.hidden || editingNote) return null;
  const [first, , second] = item.points;
  if (!first || !second) return null;
  const width = Math.abs(second[0] - first[0]) * item.width * view.scale;
  const height = Math.abs(second[1] - first[1]) * item.height * view.scale;
  if (Math.min(width, height) < 60) return null;
  const left = view.x + (item.x + Math.min(first[0], second[0]) * item.width) * view.scale;
  const top = view.y + (item.y + Math.min(first[1], second[1]) * item.height) * view.scale;
  return { left, top, width, height, max: Math.floor(Math.min(4096, Math.min(width, height) / view.scale / 2)) };
}

function positionShapeCorners(item) {
  const geometry = shapeCornerGeometry(item);
  cornerHandles.hidden = !geometry;
  if (!geometry) return;
  const { left, top, width, height, max } = geometry;
  const radius = Math.min(item.cornerRadius || 0, max);
  const inset = Math.min(13 + radius * view.scale, Math.min(width, height) / 2 - 14);
  for (const handle of cornerHandles.children) {
    const [vertical, horizontal] = handle.dataset.radiusCorner;
    handle.style.left = left + (horizontal === 'w' ? inset : width - inset) + 'px';
    handle.style.top = top + (vertical === 'n' ? inset : height - inset) + 'px';
    handle.setAttribute('aria-valuemax', max);
    handle.setAttribute('aria-valuenow', radius);
    handle.setAttribute('aria-valuetext', radius + ' pixels');
  }
}

function renderShapeCornerRadius(item, radius) {
  item.cornerRadius = radius;
  paintDrawing(item);
  positionShapeCorners(item);
}

function finishCornerDrag(commit) {
  if (!cornerDrag) return;
  const { item, handle, pointer, before, original, value, frame } = cornerDrag;
  cornerDrag = undefined;
  cancelAnimationFrame(frame);
  handle.removeAttribute('data-dragging');
  if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
  if (!items.includes(item)) return;
  const radius = commit ? value : original;
  if (item.cornerRadius !== radius) renderShapeCornerRadius(item, radius);
  if (commit && value !== original) changed(before);
}

cornerHandles.addEventListener('pointerdown', event => {
  const handle = event.target.closest('[data-radius-corner]');
  const item = styledSelection();
  const geometry = shapeCornerGeometry(item);
  if (event.button !== 0 || !handle || !geometry || gesture || cornerDrag || space) return;
  event.preventDefault();
  event.stopPropagation();
  const [vertical, horizontal] = handle.dataset.radiusCorner;
  handle.focus({ preventScroll: true });
  handle.setPointerCapture(event.pointerId);
  handle.setAttribute('data-dragging', '');
  cornerDrag = { item, handle, pointer: event.pointerId, original: item.cornerRadius, value: item.cornerRadius,
    max: geometry.max, scale: view.scale, start: screenPoint(event), before: historyState(),
    xSign: horizontal === 'w' ? 1 : -1, ySign: vertical === 'n' ? 1 : -1, frame: 0 };
});
document.addEventListener('pointermove', event => {
  const drag = cornerDrag;
  if (drag?.pointer !== event.pointerId) return;
  if (event.pointerType === 'mouse' && !(event.buttons & 1)) {
    finishCornerDrag(false);
    return;
  }
  const point = screenPoint(event);
  const dx = point.x - drag.start.x;
  const dy = point.y - drag.start.y;
  if (!drag.moved && Math.hypot(dx, dy) < 2) return;
  drag.moved = true;
  const start = Math.min(drag.original || 0, drag.max);
  const value = clamp(Math.round(start + (dx * drag.xSign + dy * drag.ySign) / (2 * drag.scale)), 0, drag.max);
  drag.value = value || (drag.original === undefined ? undefined : 0);
  if (!drag.frame) drag.frame = requestAnimationFrame(() => {
    drag.frame = 0;
    if (drag.item.cornerRadius !== drag.value) renderShapeCornerRadius(drag.item, drag.value);
  });
}, true);
for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, event => {
  if (cornerDrag?.pointer !== event.pointerId) return;
  event.stopPropagation();
  finishCornerDrag(event.type === 'pointerup');
}, true);
window.addEventListener('blur', () => finishCornerDrag(false));
cornerHandles.addEventListener('keydown', event => {
  if (event.key === 'Escape' && cornerDrag) {
    event.stopPropagation();
    finishCornerDrag(false);
    return;
  }
  const item = styledSelection();
  const geometry = shapeCornerGeometry(item);
  if (!geometry || cornerDrag) return;
  const delta = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
  if (!delta && !['Home', 'End'].includes(event.key)) return;
  event.preventDefault();
  event.stopPropagation();
  const old = Math.min(item.cornerRadius || 0, geometry.max);
  const radius = event.key === 'Home' ? 0 : event.key === 'End' ? geometry.max :
    clamp(Math.round(old + delta * (event.shiftKey ? 5 : 1)), 0, geometry.max);
  if (radius === (item.cornerRadius || 0)) return;
  const before = historyState();
  renderShapeCornerRadius(item, radius);
  changed(before);
});

function positionSelectionStyle() {
  if (stylePositionFrame) return;
  stylePositionFrame = requestAnimationFrame(() => {
    stylePositionFrame = 0;
    if (gesture?.snapBounds && gesture.moved) {
      selectionStyle.hidden = cornerHandles.hidden = true;
      return;
    }
    const item = styledSelection();
    if (!item) {
      cornerHandles.hidden = true;
      return;
    }
    const edge = 8;
    const left = view.x + item.x * view.scale;
    const top = view.y + item.y * view.scale;
    const right = left + item.width * view.scale;
    const bottom = top + item.height * view.scale;
    selectionStyle.hidden = item.node.hidden || right <= 0 || bottom <= 0 || left >= board.clientWidth || top >= board.clientHeight;
    positionShapeCorners(selectionStyle.hidden ? null : item);
    if (selectionStyle.hidden) return;
    const width = selectionStyle.offsetWidth;
    const height = selectionStyle.offsetHeight;
    const x = clamp((left + right - width) / 2, edge, Math.max(edge, board.clientWidth - width - edge));
    const y = top >= height + 2 * edge ? top - height - edge : Math.min(bottom + edge, board.clientHeight - height - edge);
    selectionStyle.style.left = x + 'px';
    selectionStyle.style.top = Math.max(edge, y) + 'px';
  });
}

function refreshSelectionStyle() {
  const item = styledSelection();
  if (cornerDrag && cornerDrag.item !== item) finishCornerDrag(false);
  if (!item) {
    selectionStyle.hidden = true;
    cornerHandles.hidden = true;
    element('selected-note-translate').hidden = true;
    if (noteTranslatePopover.matches(':popover-open')) noteTranslatePopover.hidePopover();
    syncAdjustPanel();
    return;
  }
  const shaped = item.type === 'drawing';
  element('selected-shape-style').hidden = !shaped;
  element('selected-text-style').hidden = shaped && !(labelShape(item) && (item.shapeLabel || editingNote?.item === item));
  element('selected-note-translate').hidden = item.type !== 'text' || selectedSections.size > 0;
  if (element('selected-note-translate').hidden && noteTranslatePopover.matches(':popover-open')) {
    noteTranslatePopover.hidePopover();
  }
  element('selected-note-fill').hidden = shaped;
  if (shaped) {
    const picker = element('selected-shape-picker');
    setIcon(picker.firstElementChild, item.shape);
    picker.querySelector('span').textContent = shapeNames[item.shape];
    element('selected-shape-label').hidden = !labelShape(item);
    element('selected-shape-fill').hidden = item.shape === 'line';
    setSelectionSwatch(element('selected-shape-fill'), item.fill);
    setSelectionSwatch(element('selected-shape-outline'), item.outline === false ? null : item.stroke);
  }
  if (!element('selected-text-style').hidden) {
    setSelectionSwatch(element('selected-text-color'), item.textColor || defaultNoteColors.textColor);
    setSelectionSwatch(element('selected-note-fill'), item.noteFill || defaultNoteColors.noteFill);
    const ratio = item.textSize ? item.textSize / item.width : textSizes.medium;
    element('selected-text-size').value = Object.keys(textSizes).reduce((best, key) =>
      Math.abs(textSizes[key] - ratio) < Math.abs(textSizes[best] - ratio) ? key : best, 'medium');
    element('selected-bold').setAttribute('aria-pressed', String(Boolean(item.textBold)));
    const align = item.textAlign || (shaped ? 'center' : 'left');
    for (const button of selectionStyle.querySelectorAll('[data-align]')) {
      button.setAttribute('aria-pressed', String(button.dataset.align === align));
    }
  }
  positionSelectionStyle();
  syncAdjustPanel();
}

const translationLanguages = [
  ['vi', 'Vietnamese'], ['en', 'English'], ['ja', 'Japanese'],
  ['zh-CN', 'Chinese (Simplified)'], ['zh-TW', 'Chinese (Traditional)'], ['ko', 'Korean'],
  ['th', 'Thai'], ['fr', 'French'], ['de', 'German'], ['es', 'Spanish'],
  ['it', 'Italian'], ['pt', 'Portuguese'], ['ru', 'Russian'], ['id', 'Indonesian'],
  ['ms', 'Malay'], ['hi', 'Hindi'], ['ar', 'Arabic'], ['tr', 'Turkish'],
  ['nl', 'Dutch'], ['pl', 'Polish'], ['sv', 'Swedish'], ['uk', 'Ukrainian'],
  ['tl', 'Filipino'], ['cs', 'Czech'], ['da', 'Danish'], ['fi', 'Finnish'],
  ['no', 'Norwegian'], ['el', 'Greek'], ['he', 'Hebrew'], ['hu', 'Hungarian'],
  ['ro', 'Romanian'], ['sk', 'Slovak'], ['bg', 'Bulgarian'], ['hr', 'Croatian'],
];

const storedTarget = localStorage.getItem('frame.translate.target');
let selectedTranslateTarget = translationLanguages.some(([code]) => code === storedTarget) ? storedTarget : 'vi';
let downloadedPacks = new Set();
let hasTranslationCache = false;
let downloadingPack = null;
let pendingPackRemoval = null;

function languageName(code) {
  return translationLanguages.find(([entry]) => entry === code)?.[1] || code;
}

function setTranslateTarget(code) {
  selectedTranslateTarget = translationLanguages.some(([entry]) => entry === code) ? code : 'vi';
  noteTranslateTargetLabel.textContent = languageName(selectedTranslateTarget);
  localStorage.setItem('frame.translate.target', selectedTranslateTarget);
  renderTranslateLanguages();
}

function openClearTranslationDialog(pack = null) {
  pendingPackRemoval = pack;
  if (pack) {
    translateClearTitle.textContent = `Remove ${pack.name} language pack?`;
    translateClearDescription.textContent = `This deletes the downloaded ${pack.name} pack to free disk space. Your notes and boards stay untouched, and you can download it again later.`;
    translateClearConfirm.textContent = 'Remove pack';
  } else {
    translateClearTitle.textContent = 'Remove all downloaded language packs?';
    translateClearDescription.textContent = 'This deletes the entire browser translation cache to free disk space. Your notes and boards stay untouched, and Edge or Chrome can download language packs again when you translate later.';
    translateClearConfirm.textContent = 'Remove all cache';
  }
  if (noteTranslatePopover.matches(':popover-open')) noteTranslatePopover.hidePopover();
  translateClearDialog.showModal();
}

function renderTranslateLanguages() {
  const fragment = document.createDocumentFragment();
  for (const [code, name] of translationLanguages) {
    const row = document.createElement('div');
    row.className = 'translate-lang-row';
    const downloaded = downloadedPacks.has(code);
    row.dataset.downloaded = String(downloaded);

    const selectButton = document.createElement('button');
    selectButton.type = 'button';
    selectButton.className = 'ui-menu-item translate-lang-select';
    selectButton.setAttribute('role', 'option');
    selectButton.setAttribute('aria-selected', String(code === selectedTranslateTarget));
    const label = document.createElement('span');
    label.textContent = name;
    selectButton.append(label);
    if (code === selectedTranslateTarget) {
      const check = document.createElement('i');
      setIcon(check, 'check');
      selectButton.append(check);
    }
    selectButton.addEventListener('click', () => {
      setTranslateTarget(code);
      noteTranslatePopover.hidePopover();
    });
    row.append(selectButton);

    if (api.translationPacks) {
      const action = document.createElement('button');
      action.type = 'button';
      action.className = 'translate-lang-action';
      if (downloaded) {
        setIcon(action, 'trash');
        action.setAttribute('aria-label', `Remove ${name} pack`);
        action.title = `Remove ${name} language pack`;
        action.disabled = Boolean(downloadingPack);
        action.addEventListener('click', event => {
          event.stopPropagation();
          openClearTranslationDialog({ code, name });
        });
      } else {
        setIcon(action, 'download');
        const busy = downloadingPack === code;
        action.disabled = Boolean(downloadingPack);
        action.setAttribute('aria-label', busy ? `Downloading ${name} pack` : `Download ${name} pack`);
        action.title = busy ? 'Downloading…' : `Download ${name} language pack`;
        action.addEventListener('click', event => {
          event.stopPropagation();
          downloadLanguagePack(code, name);
        });
      }
      row.append(action);
    }

    fragment.append(row);
  }
  noteTranslateList.replaceChildren(fragment);
  noteTranslateFooter.hidden = !hasTranslationCache || !api.clearTranslationPacks;
}

async function refreshTranslationPacks() {
  if (!api.translationPacks) return;
  try {
    const info = await api.translationPacks();
    downloadedPacks = new Set(info?.downloaded || []);
    hasTranslationCache = Boolean(info?.hasCache);
    renderTranslateLanguages();
  } catch {}
}

async function downloadLanguagePack(code, name) {
  if (!api.downloadTranslationPack || downloadingPack) return;
  downloadingPack = code;
  renderTranslateLanguages();
  const loading = `Downloading ${name} language pack…`;
  toast(loading, 0);
  try {
    await api.downloadTranslationPack(code);
    await refreshTranslationPacks();
    toast(`${name} language pack downloaded`);
  } catch (error) {
    toast(String(error?.message || error));
  } finally {
    downloadingPack = null;
    if (element('toast').textContent === loading) element('toast').hidden = true;
    renderTranslateLanguages();
  }
}

setTranslateTarget(selectedTranslateTarget);
noteTranslateTarget.addEventListener('click', () => {
  if (noteTranslateTarget.disabled) return;
  if (noteTranslatePopover.matches(':popover-open')) {
    noteTranslatePopover.hidePopover();
    return;
  }
  renderTranslateLanguages();
  noteTranslatePopover.showPopover({ source: noteTranslateTarget });
  const rect = noteTranslateTarget.getBoundingClientRect();
  const width = noteTranslatePopover.offsetWidth;
  const height = noteTranslatePopover.offsetHeight;
  const above = rect.top - height - 6;
  noteTranslatePopover.style.left = clamp(rect.left, 8, Math.max(8, innerWidth - width - 8)) + 'px';
  noteTranslatePopover.style.top = clamp(above >= 8 ? above : rect.bottom + 6, 8, Math.max(8, innerHeight - height - 8)) + 'px';
  refreshTranslationPacks();
});
noteTranslatePopover.addEventListener('toggle', () => {
  noteTranslateTarget.setAttribute('aria-expanded', String(noteTranslatePopover.matches(':popover-open')));
});

async function translateSelectedNote() {
  const item = styledSelection();
  if (item?.type !== 'text' || !api.translateText) return;
  const text = (editingNote?.item === item ? item.media.innerText : item.path).trim();
  if (!text) {
    toast('There is no text to translate');
    return;
  }
  if ([...text].length > 5000) {
    toast('This note is longer than 5,000 characters');
    return;
  }
  const target = selectedTranslateTarget;
  localStorage.setItem('frame.translate.target', target);
  noteTranslateRun.disabled = true;
  noteTranslateTarget.disabled = true;
  if (noteTranslatePopover.matches(':popover-open')) noteTranslatePopover.hidePopover();
  noteTranslateRunLabel.textContent = 'Translating…';
  try {
    const translated = await api.translateText(text, target);
    refreshTranslationPacks();
    if (!items.includes(item)) return;
    const current = (editingNote?.item === item ? item.media.innerText : item.path).trim();
    if (current !== text) {
      toast('The note changed before the translation finished');
      return;
    }
    if (editingNote?.item === item) {
      editingNote.note.textContent = translated;
      resizeNote();
      return;
    }
    const before = historyState();
    item.path = translated;
    item.media.textContent = translated;
    item.height = Math.max(item.height, noteHeight(item, translated));
    renderItem(item);
    changed(before);
  } catch (error) {
    toast(String(error?.message || error));
  } finally {
    noteTranslateRun.disabled = false;
    noteTranslateTarget.disabled = false;
    noteTranslateRunLabel.textContent = 'Translate';
  }
}

noteTranslateRun.addEventListener('click', translateSelectedNote);
noteTranslateClearAll.addEventListener('click', () => {
  if (!api.clearTranslationPacks) return;
  openClearTranslationDialog(null);
});
translateClearConfirm.addEventListener('click', async () => {
  if (translateClearConfirm.disabled) return;
  translateClearConfirm.disabled = true;
  try {
    if (pendingPackRemoval && api.removeTranslationPack) {
      const pack = pendingPackRemoval;
      const result = await api.removeTranslationPack(pack.code);
      translateClearDialog.close();
      await refreshTranslationPacks();
      toast(result?.removed ? `${pack.name} language pack removed` : `${pack.name} language pack was not found`);
    } else if (api.clearTranslationPacks) {
      const result = await api.clearTranslationPacks();
      translateClearDialog.close();
      await refreshTranslationPacks();
      toast(result?.removed ? 'Downloaded language packs removed' : 'No downloaded language packs to remove');
    }
  } catch (error) {
    toast(String(error?.message || error));
  } finally {
    translateClearConfirm.disabled = false;
  }
});

function setSelectionSwatch(picker, color) {
  picker.toggleAttribute('data-unset', !color);
  setToolSwatch(picker, color || defaultNoteColors.textColor);
}

function refreshShapeDefaults() {
  const line = shape === 'line';
  element('new-shape-fill').hidden = line;
  setSelectionSwatch(element('new-shape-fill'), shapeStyle.fill);
  setSelectionSwatch(element('new-shape-stroke'), line || shapeStyle.outline ? shapeStyle.stroke : null);
}

function previewShapeColors(item, fill, stroke, outline) {
  const original = { fill: item.fill, stroke: item.stroke, outline: item.outline };
  Object.assign(item, { fill, stroke, outline });
  try {
    paintDrawing(item);
  } finally {
    Object.assign(item, original);
  }
}

function setTextFormat(item, field, value) {
  if (!item || item[field] === value) return;
  const before = historyState();
  item[field] = value;
  if (item.type === 'text') {
    if (field === 'textSize') item.height = Math.max(item.height, noteHeight(item, item.path));
    renderNoteColors(item);
  } else renderShapeLabel(item);
  renderItem(item);
  changed(before);
}

function placeShelfOptions() {
  if (!shelfOptions) return;
  const edge = 8;
  const boardBounds = board.getBoundingClientRect();
  const shelfBounds = shelf.getBoundingClientRect();
  const width = shelfOptions.getBoundingClientRect().width;
  const left = shelfBounds.left - boardBounds.left;
  const centered = left + (shelfBounds.width - width) / 2;
  const availableWidth = !shelfPosition && board.hasAttribute('data-adjust-docked') ?
    adjustPanel.offsetLeft - boardBounds.left : boardBounds.width;
  const safeLeft = clamp(centered, edge, Math.max(edge, availableWidth - width - edge));
  shelfOptions.style.left = (safeLeft - left - shelf.clientLeft) + 'px';
  shelf.toggleAttribute('data-options-below', shelf.offsetTop < shelfOptions.offsetHeight + 20);
}

function placeShelf(position) {
  if (!position) {
    shelfPosition = null;
    shelf.removeAttribute('data-moved');
    shelf.style.removeProperty('--shelf-x');
    shelf.style.removeProperty('--shelf-y');
    placeShelfOptions();
    return;
  }
  const x = clamp(position.x, 8, Math.max(8, board.clientWidth - shelf.offsetWidth - 8));
  const y = clamp(position.y, 8, Math.max(8, board.clientHeight - shelf.offsetHeight - 8));
  shelfPosition = { x, y };
  shelf.setAttribute('data-moved', '');
  shelf.style.setProperty('--shelf-x', x + 'px');
  shelf.style.setProperty('--shelf-y', y + 'px');
  placeShelfOptions();
}

function currentShelfPosition() {
  const bounds = shelf.getBoundingClientRect();
  return screenPoint({ clientX: bounds.left, clientY: bounds.top });
}

shelf.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || shelfDrag || gesture || event.target.closest('button, .tool-options')) return;
  event.preventDefault();
  shelf.focus({ preventScroll: true });
  shelfDrag = {
    pointer: event.pointerId,
    from: screenPoint(event),
    start: currentShelfPosition(),
    previous: shelfPosition,
  };
  shelf.setAttribute('data-dragging', '');
  shelf.setPointerCapture(event.pointerId);
});

shelf.addEventListener('pointermove', event => {
  if (shelfDrag?.pointer !== event.pointerId) return;
  const point = screenPoint(event);
  const { from, start } = shelfDrag;
  if (!shelfPosition && Math.hypot(point.x - from.x, point.y - from.y) < 3) return;
  placeShelf({ x: start.x + point.x - from.x, y: start.y + point.y - from.y });
});

for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  shelf.addEventListener(type, event => {
    if (shelfDrag?.pointer !== event.pointerId) return;
    if (type === 'lostpointercapture' && (event.target !== shelf || shelf.hasPointerCapture(event.pointerId))) return;
    if (type !== 'pointerup') placeShelf(shelfDrag.previous);
    shelfDrag = null;
    shelf.removeAttribute('data-dragging');
  });
}

shelf.addEventListener('keydown', event => {
  if (event.target !== shelf) return;
  const offsets = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] };
  const delta = offsets[event.key];
  if (!delta && event.key !== 'Home') return;
  event.preventDefault();
  const { x, y } = currentShelfPosition();
  if (delta) placeShelf({ x: x + delta[0], y: y + delta[1] });
  else placeShelf(null);
});
const shelfSizeObserver = new ResizeObserver(() => {
  if (shelfPosition) placeShelf(shelfPosition);
  else placeShelfOptions();
});
shelfSizeObserver.observe(board);
shelfSizeObserver.observe(shelfTools);
for (const options of shelf.querySelectorAll('.tool-options')) shelfSizeObserver.observe(options);

const shelfButtons = [...shelfTools.querySelectorAll('button')];
function updateShelfTabStop(current) {
  for (const button of shelfButtons) {
    button.tabIndex = button === current ? 0 : -1;
  }
}
updateShelfTabStop(shelfButtons[0]);
shelfTools.addEventListener('focusin', event => {
  if (shelfButtons.includes(event.target)) updateShelfTabStop(event.target);
});
shelf.addEventListener('keydown', event => {
  if (event.target === inkWidthInput && event.key !== 'Escape') return;
  const inOptions = event.target.closest('.tool-options');
  const below = shelf.hasAttribute('data-options-below');
  const towardsOptions = below ? 'ArrowDown' : 'ArrowUp';
  const towardsMain = below ? 'ArrowUp' : 'ArrowDown';
  const controls = shelfOptions ? [...shelfOptions.querySelectorAll('button:enabled:not([hidden]), input:enabled:not([hidden])')] : [];
  const mainButton = shelfButtons.find(button => button.getAttribute('aria-controls') === shelfOptions?.id);
  if (inOptions && event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    mainButton?.focus();
    setSelection([]);
    setTool('select');
    return;
  }
  if (inOptions && event.key === towardsMain || event.target === mainButton && event.key === towardsOptions) {
    event.preventDefault();
    (inOptions ? mainButton : controls[0])?.focus();
    return;
  }
  const buttons = inOptions ? controls : shelfButtons;
  const current = buttons.indexOf(event.target);
  if (current < 0) return;
  const offset = { ArrowLeft: -1, ArrowRight: 1 };
  const next = offset[event.key];
  if (!next && event.key !== 'Home' && event.key !== 'End') return;
  event.preventDefault();
  buttons[event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 :
    (current + next + buttons.length) % buttons.length].focus();
});

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
function renderView() {
  imageViewport.cameraChanged();
  if (sectionFocus && !sameCamera(view, sectionFocus.focused)) sectionFocus = undefined;
  if (adjustCamera && !sameCamera(view, adjustCamera.revealed)) adjustCamera = undefined;
  if (videoNoteMenu.matches(':popover-open')) videoNoteMenu.hidePopover();
  if (shapePicker.matches(':popover-open')) shapePicker.hidePopover();
  world.style.transform = 'translate(' + view.x + 'px,' + view.y + 'px) scale(' + view.scale + ')';
  board.style.setProperty('--scale', view.scale);
  renderLayoutGapHandles();
  const gridSize = 22 * (view.scale < 0.75 ? 1 : Math.min(view.scale, 2));
  // Grid position belongs to the board. Inherited variables would invalidate
  // styles on every reference on every pan step.
  board.style.backgroundSize = gridSize + 'px ' + gridSize + 'px';
  board.style.backgroundPosition = (view.x % gridSize) + 'px ' + (view.y % gridSize) + 'px';
  const zoomButton = element('zoom');
  const zoomValue = zoomButton.querySelector('span');
  const percent = Math.round(view.scale * 100) + '%';
  if (zoomValue.textContent !== percent || !zoomButton.hasAttribute('aria-label')) {
    zoomValue.textContent = percent;
    zoomButton.setAttribute('aria-label', 'View and zoom, ' + percent);
  }
  if (selected.size === 1) positionVideoNote(selected.values().next().value);
  organization.cameraChanged();
  if (styledSelection()) positionSelectionStyle();
  scheduleAdjustPreviewDetail();
  const previewScale = videoPreviewScale();
  if (lastVideoPreviewScale !== previewScale) {
    lastVideoPreviewScale = previewScale;
    if (webVideoItems.size) scheduleWebVideoPreviews();
  }
}

function referenceAt(target, event) {
  return target?.overviewCards ? overviewTarget(target.overviewCards, worldPoint(screenPoint(event))) :
    target?.closest('.reference')?.reference;
}

function screenPoint(event) {
  const bounds = board.getBoundingClientRect();
  return { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
}

function toggleCanvasOnly() {
  document.querySelector('.status-menu:popover-open')?.hidePopover();
  const canvasOnly = document.body.classList.toggle('canvas-only');
  canvasToggle.setAttribute('aria-pressed', String(canvasOnly));
  refreshCanvasToggleHint();
  setIcon(canvasToggle.querySelector('i'), canvasOnly ? 'show-interface' : 'hide-interface');
  if (canvasOnly) {
    adjustGrayscale.checked = false;
    setAdjustCompare(false);
    if (tool !== 'select' && tool !== 'hand') setTool('select');
    setModelOrbit(null);
  } else {
    if (adjustOpen) {
      clampAdjustPanel();
      revealAdjustedImages();
      placeShelfOptions();
    }
    scheduleAdjustHistogram();
  }
  if (document.activeElement !== canvasToggle) board.focus({ preventScroll: true });
}

function startWindowGesture(event) {
  if (!api.getWindowBounds || event.button !== 2 || event.target.closest('button, #loop-panel, [contenteditable], .model-canvas.orbiting, .video-card-controls')) return;
  suppressContextMenu = false;
  windowGesture = {
    pointer: event.pointerId,
    x: event.screenX,
    y: event.screenY,
    moved: false,
    bounds: api.getWindowBounds(),
    frame: 0,
  };
  board.setPointerCapture(event.pointerId);
}

board.addEventListener('pointerdown', startWindowGesture);
board.addEventListener('pointermove', event => {
  if (!windowGesture || windowGesture.pointer !== event.pointerId) return;
  const movement = windowGesture;
  movement.dx = event.screenX - movement.x;
  movement.dy = event.screenY - movement.y;
  movement.moved ||= Math.hypot(movement.dx, movement.dy) > 4;
  if (!movement.moved || movement.frame) return;
  board.classList.add('moving-window');
  movement.frame = requestAnimationFrame(async () => {
    movement.frame = 0;
    if (windowGesture !== movement) return;
    try {
      const bounds = await movement.bounds;
      if (windowGesture === movement) await api.moveWindow(bounds.x + movement.dx * bounds.scale, bounds.y + movement.dy * bounds.scale);
    } catch {}
  });
});

function endWindowGesture(event) {
  if (!windowGesture || windowGesture.pointer !== event.pointerId) return;
  const movement = windowGesture;
  windowGesture = null;
  suppressContextMenu = movement.moved;
  board.classList.remove('moving-window');
  if (!movement.moved || event.type !== 'pointerup') return;
  movement.bounds.then(bounds => api.moveWindow(bounds.x + movement.dx * bounds.scale, bounds.y + movement.dy * bounds.scale)).catch(() => {});
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) board.addEventListener(type, endWindowGesture);

function worldPoint(point) {
  return { x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale };
}

function canvasInsertionPoint(point) {
  return point && { x: view.x + point.x * view.scale, y: view.y + point.y * view.scale };
}

function boardCenter() {
  return { x: board.clientWidth / 2, y: board.clientHeight / 2 };
}

function sameCamera(a, b) {
  return a.x === b.x && a.y === b.y && a.scale === b.scale;
}

function focusSectionView(id, collapsed) {
  if (!collapsed) {
    if (sectionFocus?.id !== id) return;
    if (sameCamera(view, sectionFocus.focused)) Object.assign(view, sectionFocus.before);
    sectionFocus = undefined;
    renderView();
    return;
  }
  const box = organization.sectionDisplayBox(id);
  if (!box || box.width * view.scale >= 100) return;
  const scale = 120 / box.width;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  const marginX = Math.min(board.clientWidth / 2, box.width * scale / 2 + 20);
  const marginY = Math.min(board.clientHeight / 2, box.height * scale / 2 + 20);
  const anchorX = clamp(view.x + x * view.scale, marginX, board.clientWidth - marginX);
  const anchorY = clamp(view.y + y * view.scale, marginY, board.clientHeight - marginY);
  const focused = { x: anchorX - x * scale, y: anchorY - y * scale, scale };
  sectionFocus = { id, before: { ...view }, focused };
  Object.assign(view, focused);
  renderView();
}

function zoom(nextScale, screen = boardCenter()) {
  const worldAnchor = worldPoint(screen);
  view.scale = clamp(nextScale, 0.01, 8);
  view.x = screen.x - worldAnchor.x * view.scale;
  view.y = screen.y - worldAnchor.y * view.scale;
  renderView();
}

function boundsOf(group) {
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (const item of group) {
    bounds.left = Math.min(bounds.left, item.x);
    bounds.top = Math.min(bounds.top, item.y);
    bounds.right = Math.max(bounds.right, item.x + item.width);
    bounds.bottom = Math.max(bounds.bottom, item.y + item.height);
  }
  return bounds;
}

function renderSelectionFrame() {
  if (!gesture && !layoutGapDrag) refreshLayoutGap();
  renderLayoutGapHandles();
  if (gesture?.sectionMove?.offset) return;
  const references = [...selected].filter(item => !selectedSections.has(item.sectionId));
  const boxes = [...selectedSections].map(organization.sectionDisplayBox).filter(Boolean);
  const count = references.length + boxes.length;
  const blendedSingle = count === 1 && Boolean(references[0]?.blendMode);
  selectionFrame.hidden = count < 2 && !blendedSingle;
  selectionFrame.toggleAttribute('data-single', blendedSingle);
  if (selectionFrame.hidden) return;
  selectionFrame.toggleAttribute('data-locked', Boolean(boxes.length) || references.some(isPositionLocked));
  const { left, top, right, bottom } = boundsOf([...references, ...boxes]);
  selectionFrame.style.transform = `translate(${left}px, ${top}px)`;
  selectionFrame.style.width = right - left + 'px';
  selectionFrame.style.height = bottom - top + 'px';
}

function snapCandidates(sections) {
  const margin = referenceSnapRelease / view.scale;
  const min = worldPoint({ x: 0, y: 0 });
  const max = worldPoint({ x: board.clientWidth, y: board.clientHeight });
  const visible = item => item.x <= max.x + margin && item.x + item.width >= min.x - margin &&
    item.y <= max.y + margin && item.y + item.height >= min.y - margin;
  const candidates = { x: [], y: [] };
  const add = (box, section) => {
    if (!visible(box)) return;
    const { x, y, width, height } = box;
    candidates.x.push({ start: x, end: x + width, anchors: [x, x + width / 2, x + width],
      crossStart: y, crossEnd: y + height, section });
    candidates.y.push({ start: y, end: y + height, anchors: [y, y + height / 2, y + height],
      crossStart: x, crossEnd: x + width, section });
  };
  for (const item of items) {
    if (!selected.has(item) && !item.node.hidden) add(item, false);
  }
  for (const { id, box } of sections) {
    if (!selectedSections.has(id)) add(box, true);
  }
  return candidates;
}

function showSnapGuide(axis, match, start, end, crossStart, crossEnd) {
  const guide = snapGuides.children[axis === 'x' ? 0 : 1];
  guide.hidden = !match;
  if (!match) return;
  const [first, second] = guide.children;
  const horizontal = axis === 'x';
  const axisToScreen = value => Math.round(value * view.scale + view[axis]);
  const crossToScreen = value => Math.round(value * view.scale + (horizontal ? view.y : view.x));
  const draw = (line, x, y, width, height) => {
    Object.assign(line.style, { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' });
  };
  const { kind, a, b, target } = match;
  guide.toggleAttribute('data-spacing', kind !== 'align');
  second.hidden = kind === 'align';
  if (kind === 'align') {
    const at = axisToScreen(target);
    const min = crossToScreen(Math.min(a.crossStart, crossStart)) - 3;
    const max = crossToScreen(Math.max(a.crossEnd, crossEnd)) + 3;
    if (horizontal) draw(first, at, min, 1, max - min);
    else draw(first, min, at, max - min, 1);
    return;
  }
  const stops = kind === 'between' ? [a.end, start, end, b.start] :
    kind === 'after' ? [a.end, b.start, b.end, start] : [end, a.start, a.end, b.start];
  const cross = crossToScreen((Math.max(a.crossStart, b.crossStart, crossStart) +
    Math.min(a.crossEnd, b.crossEnd, crossEnd)) / 2);
  for (const [i, line] of [first, second].entries()) {
    const low = axisToScreen(stops[i * 2]);
    const size = Math.max(1, axisToScreen(stops[i * 2 + 1]) - low);
    if (horizontal) draw(line, low, cross - 3, size, 7);
    else draw(line, cross - 3, low, 7, size);
  }
}

function moveSelection(dx, dy, bypass) {
  const { positions, snapBounds, candidates } = gesture;
  const left = snapBounds.left + dx;
  const right = snapBounds.right + dx;
  const top = snapBounds.top + dy;
  const bottom = snapBounds.bottom + dy;
  const xSnap = bypass ? null : referenceSnapTarget(left, right, top, bottom, candidates, 'x', view.scale, gesture.xSnap);
  const ySnap = bypass ? null : referenceSnapTarget(top, bottom, left, right, candidates, 'y', view.scale, gesture.ySnap);
  gesture.xSnap = xSnap;
  gesture.ySnap = ySnap;
  const xAdjust = xSnap?.offset ?? 0;
  const yAdjust = ySnap?.offset ?? 0;
  const offset = { x: dx + xAdjust, y: dy + yAdjust };
  if (gesture.sectionMove) {
    gesture.sectionMove.offset = offset;
    selectionFrame.style.translate = offset.x + 'px ' + offset.y + 'px';
    for (const section of gesture.sectionMove.sections) {
      if (section.collapsed) organization.previewSectionMove(section.id, offset.x, offset.y);
      else if (section.box) moveSectionBox(section, offset);
    }
  }
  for (const position of positions) {
    if (!selectedSections.has(position.item.sectionId)) position.item.autoSize = false;
    moveReference(position, offset);
  }
  showSnapGuide('x', xSnap, left + xAdjust, right + xAdjust, top + yAdjust, bottom + yAdjust);
  showSnapGuide('y', ySnap, top + yAdjust, bottom + yAdjust, left + xAdjust, right + xAdjust);
}

function moveReference({ item, x, y }, offset) {
  item.x = x + offset.x;
  item.y = y + offset.y;
  renderItemPosition(item);
}

function moveSectionBox({ id, box }, offset) {
  organization.updateBox(id, { ...box, x: box.x + offset.x, y: box.y + offset.y });
}

function finishSectionMove(completed, commit) {
  const { sections, offset } = completed.sectionMove;
  selectionFrame.style.translate = '';
  for (const section of sections) {
    if (section.collapsed) organization.previewSectionMove(section.id);
  }
  if (!offset) return;
  if (!commit || !offset.x && !offset.y) {
    for (const position of completed.positions) {
      position.item.autoSize = position.autoSize;
      moveReference(position, { x: 0, y: 0 });
    }
    for (const section of sections) {
      if (!section.collapsed && section.box) organization.updateBox(section.id, section.box);
    }
    renderSelectionFrame();
    return;
  }
  for (const section of sections) {
    if (!section.collapsed) continue;
    for (const position of section.deferred) moveReference(position, offset);
    if (section.box) moveSectionBox(section, offset);
  }
  for (const { item } of completed.positions) {
    if (!selectedSections.has(item.sectionId)) {
      organization.assignPosition(item);
      item.node.toggleAttribute('data-locked', isPositionLocked(item));
    }
  }
  keepAutoLayoutsTogether(completed.positions.map(({ item }) => item));
  if (completed.kind === 'section-move' && selectedSection && !organization.isCollapsed(selectedSection)) {
    organization.refreshMembers(selectedSection);
    refreshPositionLocks();
  }
  setSelection(selected, selectedSections);
  changed(completed.before);
}

function fit(group = [...items.filter(item => !item.node.hidden), ...organization.collapsedBoxes()]) {
  if (!group.length) {
    Object.assign(view, { x: 0, y: 0, scale: 1 });
  } else {
    const bounds = boundsOf(group);
    const center = boardCenter();
    view.scale = clamp(Math.min(
      (board.clientWidth - 96) / (bounds.right - bounds.left),
      (board.clientHeight - 88) / (bounds.bottom - bounds.top), 2,
    ), 0.01, 8);
    view.x = center.x - (bounds.left + bounds.right) / 2 * view.scale;
    view.y = center.y - (bounds.top + bounds.bottom) / 2 * view.scale;
  }
  renderView();
}

function jumpToSearchResult({ item, note }) {
  if (item.node.hidden) organization.exitIsolation();
  if (organization.isCollapsed(item.sectionId)) {
    if (canvasLocked) {
      organization.selectSection(item.sectionId);
      fit([organization.sectionDisplayBox(item.sectionId)]);
      toast('Unlock the canvas to expand this section');
      return;
    }
    if (sectionFocus?.id === item.sectionId) sectionFocus = undefined;
    organization.setCollapsed(item.sectionId, false, { selectAfter: false });
  }
  const center = boardCenter();
  const fitScale = clamp(Math.min((board.clientWidth - 96) / item.width, (board.clientHeight - 88) / item.height), 0.01, 8);
  view.scale = Math.min(fitScale, Math.max(view.scale, 0.65));
  view.x = center.x - (item.x + item.width / 2) * view.scale;
  view.y = center.y - (item.y + item.height / 2) * view.scale;
  renderView();
  if (note) {
    openVideoNotes(item, [note]);
  } else {
    setTool('select');
    setSelection([item]);
  }
  item.node.classList.add('search-target');
  board.focus({ preventScroll: true });
}

function renderItemPosition(item) {
  if (item.type === 'image') imageViewport.moved(item);
  item.node.style.transform = `translate(${item.x}px, ${item.y}px)`;
  if (item.sectionId) organization.invalidate();
  if (selected.has(item)) {
    if (!selectionFrameUpdate && (selected.size > 1 || !selectionFrame.hidden)) {
      selectionFrameUpdate = requestAnimationFrame(() => {
        selectionFrameUpdate = 0;
        renderSelectionFrame();
      });
    }
    if (styledSelection() === item) positionSelectionStyle();
  }
  if (item.videoCanvasVisible) scheduleWebVideoPreviews();
  if (item.adjustLayer) scheduleAdjustPreviewDetail();
}

function renderItem(item) {
  item.node.toggleAttribute('data-locked', isPositionLocked(item));
  item.node.style.width = item.width + 'px';
  item.node.style.height = item.height + 'px';
  if (item.type === 'text') item.media.style.fontSize = noteTextSize(item) + 'px';
  if (item.labelNode) renderTextAppearance(item, item.labelNode);
  if (item.type === 'image') {
    renderImageView(item);
    syncAdjustLayer(item);
    item.node.style.mixBlendMode = item.blendMode || '';
    item.node.toggleAttribute('data-blend', Boolean(item.blendMode));
  }
  renderItemPosition(item);
}

function arrowSilhouette([start, tip, upper, , lower]) {
  const dx = tip[0] - start[0];
  const dy = tip[1] - start[1];
  const length = Math.hypot(dx, dy) || 1;
  const halfWidth = Math.hypot(upper[0] - lower[0], upper[1] - lower[1]) * 0.3;
  const nx = -dy / length * halfWidth;
  const ny = dx / length * halfWidth;
  const base = [(upper[0] + lower[0]) / 2, (upper[1] + lower[1]) / 2];
  return [[start[0] + nx, start[1] + ny], [base[0] + nx, base[1] + ny], upper, tip, lower,
    [base[0] - nx, base[1] - ny], [start[0] - nx, start[1] - ny]];
}

function drawPath(context, points, { stroke, width, fill, outline, shape, cornerRadius }) {
  if (shape === 'arrow' && fill && points.length === 5) points = arrowSilhouette(points);
  const path = new Path2D();
  if (shape === 'rectangle' && cornerRadius > 0 && points.length === 5) {
    const [start, , opposite] = points;
    path.roundRect(Math.min(start[0], opposite[0]), Math.min(start[1], opposite[1]),
      Math.abs(opposite[0] - start[0]), Math.abs(opposite[1] - start[1]), cornerRadius);
  } else {
    path.moveTo(points[0][0], points[0][1]);
    for (const [x, y] of points.slice(1)) path.lineTo(x, y);
    if (points.length === 1) path.lineTo(points[0][0] + 0.01, points[0][1]);
    if (shape !== 'line' && (fill || ['rectangle', 'ellipse', 'diamond', 'triangle'].includes(shape))) path.closePath();
  }
  if (fill) {
    context.fillStyle = fill;
    context.fill(path);
  }
  if (outline === false) return path;
  context.strokeStyle = stroke;
  context.lineWidth = width;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.stroke(path);
  return path;
}

function legacyShape(points) {
  if (!points || ![5, 97].includes(points.length)) return null;
  const same = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.000001;
  if (points.length === 97 && same(points[0], points[96]) &&
      Math.abs(points[0][1] - points[48][1]) < 0.000001 && Math.abs(points[24][0] - points[72][0]) < 0.000001) return 'ellipse';
  if (points.length === 5) {
    const [a, b, c, d, e] = points;
    if (same(a, e) && a[1] === b[1] && b[0] === c[0] && c[1] === d[1] && d[0] === a[0]) return 'rectangle';
    if (same(b, d) && !same(a, b) && !same(c, e)) return 'arrow';
  }
  return null;
}

function paintDrawing(item) {
  const canvas = item.media;
  canvas.style.opacity = item.opacity ?? 1;
  const width = Math.max(1, Math.min(3072, Math.ceil(item.width * 2)));
  const height = Math.max(1, Math.min(3072, Math.ceil(item.height * 2)));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext('2d');
  context.resetTransform();
  context.clearRect(0, 0, width, height);
  context.scale(width / item.width, height / item.height);
  item.drawingPath = drawPath(context, item.points.map(([x, y]) => [x * item.width, y * item.height]), {
    stroke: item.stroke, width: item.lineWidth * item.width, fill: item.fill, outline: item.outline, shape: item.shape,
    cornerRadius: item.cornerRadius,
  });
  renderShapeLabel(item);
}

const pinterestPinPath = /^\/pin\/(?:[^/?#]+--)?\d{5,25}(?:[/?#]|$)/;
const pinterestDomain = /(?:^|\.)pinterest\.(?:com(?:\.au|\.br|\.mx)?|co\.uk|ca|de|fr|it|es|jp)$/;
function isPinterestLink(link) {
  if (!/^https?:\/\//i.test(link || '')) return false;
  const url = URL.parse(link);
  if (!url) return false;
  const { hostname, pathname } = url;
  if (hostname === 'pin.it' || hostname === 'www.pin.it') return pathname.length > 1;
  if (hostname === 'assets.pinterest.com' && pathname === '/ext/embed.html') {
    return /^\d{5,25}$/.test(url.searchParams.get('id') || '');
  }
  return pinterestDomain.test(hostname) && pinterestPinPath.test(pathname);
}

function couldBePinterestBoard(link) {
  const url = URL.parse(link || '');
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port) return false;
  if (/^(?:www\.)?pin\.it$/.test(url.hostname)) return url.pathname.length > 1;
  if (!pinterestDomain.test(url.hostname)) return false;
  const parts = /^\/([\w-]+)\/([\w-]+)\/?$/.exec(url.pathname);
  return Boolean(parts && !parts[2].startsWith('_') &&
    !/^(?:pin|ideas|search|today|settings|business|resource|help|explore|login|shopping)$/i.test(parts[1]));
}

function isXPostLink(link) {
  if (!/^https?:\/\//i.test(link || '')) return false;
  const url = URL.parse(link);
  return Boolean(url && /^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(url.hostname)
    && /^\/(?:[\w]{1,15}\/status(?:es)?|i\/web\/status)\/\d{1,25}(?:\/video\/[1-9]\d*)?\/?$/.test(url.pathname));
}

function showMediaError(item, detail) {
  if (isVideo(item)) {
    cancelMarqueeVideo(item);
    cancelIdlePreview(item);
    item.videoFailed = true;
    item.playing = false;
    item.videoControls?.classList.add('preview-failed');
    refreshVideoCard(item);
  }
  const error = item.node.querySelector('.error-panel') || document.createElement('div');
  error.className = 'ui-alert error-panel';
  const title = document.createElement('strong');
  title.textContent = usesVideoCanvas(item) ? 'Canvas preview unavailable' : 'Media unavailable';
  const context = document.createElement('small');
  context.textContent = detail || item.name;
  error.replaceChildren(title, context);
  const sourceLabel = api.openWebsite && (isPinterestLink(item.path) ? 'Open Pin' : isXPostLink(item.path) ? 'Open on X' :
    item.offlinePreview && originalReferenceLink(item) ? 'Open original in browser' : '');
  const hasPoster = item.offlinePreview || (sourceLabel || usesVideoCanvas(item)) && item.poster?.naturalWidth;
  if (usesVideoCanvas(item)) {
    clearTimeout(item.videoLoadingTimer);
    item.videoLoading.remove();
  }
  if (sourceLabel || usesVideoCanvas(item)) {
    const open = document.createElement('button');
    open.className = 'ui-btn ui-btn--sm ui-btn--outline button preview-button';
    open.textContent = sourceLabel || 'Open video page';
    open.addEventListener('click', () => {
      if (sourceLabel) api.openWebsite(originalReferenceLink(item)).catch(err => toast(String(err)));
      else showVideoPreview(item);
    });
    if (hasPoster) {
      if (item.poster) item.poster.hidden = false;
      error.classList.add('poster-error');
      open.title = detail || open.textContent;
      error.replaceChildren();
    }
    error.append(open);
  } else if (canOpenLocal(item)) {
    if (canCompress(item)) {
      const copy = document.createElement('button');
      copy.type = 'button';
      copy.className = 'ui-btn ui-btn--sm ui-btn--default button preview-button';
      copy.textContent = 'Create playback copy…';
      copy.addEventListener('click', () => showCompression(item));
      error.append(copy);
    }
    error.append(fileOpenButton(item));
  }
  item.media.hidden = true;
  if (item.offlineImage) syncOfflineVideoPoster(item);
  checkPendingAutoLayout(item);
  if (item.soundButton) item.soundButton.hidden = true;
  item.node.prepend(error);
}

function previewBounds() {
  const { x, y, width, height } = videoSurface.getBoundingClientRect();
  return { x, y, width, height };
}

function setPreviewMessage(message) {
  const status = element('video-preview-message');
  status.textContent = message;
  status.hidden = !message;
}

async function loadVideoPreview() {
  if (!previewItem) return;
  setPreviewMessage('Loading video preview…');
  try {
    await api.previewTikTok(previewItem.path, previewBounds());
  } catch (error) {
    if (videoDialog.open) setPreviewMessage(error.message || String(error));
  }
}

function showVideoPreview(item) {
  if (!usesVideoCanvas(item) || videoDialog.open) return;
  if (api.openVideoPanel) {
    api.openVideoPanel(item.path).catch(error => toast(error.message || String(error)));
    return;
  }
  previewItem = item;
  resumeInlinePreview = item.playing && !item.media.hidden;
  if (resumeInlinePreview) setPlayback(item, false);
  videoDialog.showModal();
  loadVideoPreview();
}

new ResizeObserver(() => {
  if (videoDialog.open) api.resizeTikTokPreview(previewBounds()).catch(() => {});
}).observe(videoSurface);

videoDialog.addEventListener('close', () => {
  api.closeTikTokPreview().catch(() => {});
  if (resumeInlinePreview && items.includes(previewItem)) setPlayback(previewItem, true);
  previewItem = null;
  resumeInlinePreview = false;
});

api.onTikTokPreview?.(({ state, message }) => {
  if (!videoDialog.open) return;
  if (state === 'close') videoDialog.close();
  else setPreviewMessage(state === 'ready' ? '' : message);
});

function initialMediaSize(item, width, height) {
  if (!item.autoSize || !width || !height || isPositionLocked(item)) return;
  if (deferSelectionMediaSize(item, initialMediaSize, width, height)) return;
  const factor = Math.min(item.maxWidth / width, item.maxHeight / height, 1);
  const nextWidth = Math.max(1, width * factor);
  const nextHeight = Math.max(1, height * factor);
  if (item.centerOnLoad) {
    item.x += (item.width - nextWidth) / 2;
    item.y += (item.height - nextHeight) / 2;
  }
  item.width = nextWidth;
  item.height = nextHeight;
  item.autoSize = false;
  renderItem(item);
}

function fitPdfCover(item, width, height) {
  if (!width || !height || isPositionLocked(item)) return;
  if (deferSelectionMediaSize(item, fitPdfCover, width, height)) return;
  if (item.autoSize) {
    initialMediaSize(item, width, height);
    return;
  }
  const scale = Math.min(item.width / width, item.height / height);
  const nextWidth = Math.max(1, width * scale);
  const nextHeight = Math.max(1, height * scale);
  if (Math.abs(item.width - nextWidth) < 1 && Math.abs(item.height - nextHeight) < 1) return;
  item.width = nextWidth;
  item.height = nextHeight;
  renderItem(item);
}

function applyVideoSize(item, width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
  if (deferSelectionMediaSize(item, applyVideoSize, width, height)) return;
  item.videoWidth = width;
  item.videoHeight = height;
  if (isPositionLocked(item)) return;
  if (item.autoSize) {
    initialMediaSize(item, width, height);
    return;
  }
  if (Math.abs(item.width / item.height / (width / height) - 1) < 0.001) return;
  const scale = Math.min(item.width / width, item.height / height);
  const nextWidth = width * scale;
  const nextHeight = height * scale;
  item.x += (item.width - nextWidth) / 2;
  item.y += (item.height - nextHeight) / 2;
  item.width = nextWidth;
  item.height = nextHeight;
  renderItem(item);
}

function deferSelectionMediaSize(item, apply, width, height) {
  if (!gesture?.mediaSizes || !gesture.base.has(item)) return false;
  gesture.mediaSizes.set(item, { apply, width, height });
  return true;
}

function usesVideoCanvas(item) {
  return item?.type === 'tiktok' || (api.webVideoCanvas && ['youtube', 'webvideo'].includes(item?.type));
}

function controlVideoCanvas(item, type, value) {
  if (!item.canvasPlayerId) return;
  (api.controlVideoCanvas ?? api.controlTikTokCanvas)(item.canvasPlayerId, type, value).catch(() => {});
}

const webVideoItems = new Map();
const idleVideoQueue = new Set();
const idleVideoSlots = new Set();
const parkedVideoPlayers = new Map();
const marqueeVideoQueue = new Set();
const nativeVideoStills = new Map();
const nativeVideoReleases = new Map();
const webVideoPreviewSizes = [192, 256, 384, 512, 700];
const videoHoverDelay = 100;
const parkedVideoLifetime = 4000;
let conserveVideo = globalThis.localStorage?.getItem('frame.conserveVideo') === '1';
const videoQualitySamples = new WeakMap();
let videoPressureUntil = 0;

// Only sample during startup. Slow the queue instead of dropping selected clips.
function videoStartBudget(late) {
  const now = performance.now();
  let sampled = 0, frames = 0, dropped = 0;
  for (const item of selected) {
    if (!item.playing || !item.media?.getVideoPlaybackQuality) continue;
    const q = item.media.getVideoPlaybackQuality();
    const prev = videoQualitySamples.get(item);
    if (prev && now - prev.at < 1500 && q.totalVideoFrames >= prev.frames) {
      frames += q.totalVideoFrames - prev.frames;
      dropped += Math.max(0, q.droppedVideoFrames - prev.dropped);
    }
    videoQualitySamples.set(item, { frames: q.totalVideoFrames, dropped: q.droppedVideoFrames, at: now });
    if (++sampled === 12) break;
  }
  const heap = performance.memory;
  if (late > 48 || frames >= 10 && dropped / frames > .08 ||
      heap && heap.usedJSHeapSize > heap.jsHeapSizeLimit * .82) videoPressureUntil = now + 900;
  if (conserveVideo || now < videoPressureUntil) return { starts: 1, interval: 195 };
  return { starts: 2, interval: frames >= 8 && dropped === 0 ? 75 : 120 };
}
let closingIdlePreviews = 0;
let previewScheduler;
let marqueeVideoScheduler;
let nextMarqueeVideoBatch = 0;
let webVideoPreviewUpdate;
let lastVideoPreviewScale;
let nativeVideoReleaseBatch;

function batchVideoSelected(item) {
  return item.marqueePlayback || item.layoutPlayback;
}

function videoPreviewScale() {
  return view.scale * Math.min(devicePixelRatio, 2);
}

function webVideoPreview(item) {
  const focused = item.videoHovered || loopItem === item || selected.size === 1 && selected.has(item);
  const displayed = Math.max(item.width, item.height) * videoPreviewScale();
  const minimum = focused ? 384 : 192;
  const target = Math.max(minimum, displayed);
  const pixels = webVideoPreviewSizes.find(size => size >= target) ?? 700;
  return { pixels, interval: !item.videoCanvasActive ? 160 : item.videoPaused ? 100 : focused ? 50 : conserveVideo ? 140 : 83 };
}

function updateWebVideoPreview(item) {
  if (!api.webVideoCanvas || !item.videoCanvasVisible) return;
  const preview = webVideoPreview(item);
  if (item.webVideoPreview?.pixels === preview.pixels && item.webVideoPreview.interval === preview.interval) return;
  item.webVideoPreview = preview;
  controlVideoCanvas(item, 'preview', preview);
}

function scheduleWebVideoPreviews() {
  if (!api.webVideoCanvas || document.hidden || webVideoPreviewUpdate) return;
  webVideoPreviewUpdate = requestAnimationFrame(() => {
    webVideoPreviewUpdate = 0;
    webVideoItems.forEach(updateWebVideoPreview);
  });
}

function needsIdleWebVideo(item) {
  const poster = item.poster;
  return !item.offlinePreview && !item.videoHasFrame && !item.videoPreviewDeferred &&
    (!poster || poster.complete && !poster.naturalWidth);
}

function cancelIdlePreview(item) {
  if (!idleVideoQueue.delete(item) || idleVideoQueue.size || !previewScheduler) return;
  cancelAnimationFrame(previewScheduler);
  previewScheduler = null;
}

function scheduleIdlePreviews() {
  if (document.hidden || conserveVideo || previewScheduler || marqueeVideoQueue.size || !idleVideoQueue.size || idleVideoSlots.size + closingIdlePreviews >= 2) return;
  previewScheduler = requestAnimationFrame(() => {
    previewScheduler = null;
    while (!marqueeVideoQueue.size && idleVideoQueue.size && idleVideoSlots.size + closingIdlePreviews < 2) {
      const item = idleVideoQueue.values().next().value;
      idleVideoQueue.delete(item);
      if (!item.node.isConnected || item.node.hidden || !item.videoVisible || document.hidden || item.videoFailed || !needsIdleWebVideo(item)) continue;
      idleVideoSlots.add(item);
      setWebVideoVisibility(item, true, false, false);
    }
  });
}

function cancelMarqueeVideo(item) {
  if (!marqueeVideoQueue.delete(item) || marqueeVideoQueue.size) return;
  clearTimeout(marqueeVideoScheduler);
  marqueeVideoScheduler = null;
  scheduleIdlePreviews();
}

// Pick only the two players that can start this tick. Re-evaluate the current
// camera and keep insertion order for ties without sorting the rest of the board.
function nearestMarqueeVideos(queue, center) {
  let first, second;
  let nearest = Infinity, next = Infinity;
  for (const item of queue) {
    if (!item.node.isConnected || item.node.hidden || !item.videoVisible || item.videoFailed ||
        !batchVideoSelected(item) || item.videoPaused) {
      queue.delete(item);
      continue;
    }
    const distance = (item.x + item.width / 2 - center.x) ** 2 + (item.y + item.height / 2 - center.y) ** 2;
    if (!first || distance < nearest) {
      second = first;
      next = nearest;
      first = item;
      nearest = distance;
    } else if (!second || distance < next) {
      second = item;
      next = distance;
    }
  }
  return second ? [first, second] : first ? [first] : [];
}

function scheduleMarqueeVideos() {
  if (document.hidden || marqueeVideoScheduler || !marqueeVideoQueue.size) return;
  const due = Math.max(performance.now(), nextMarqueeVideoBatch);
  marqueeVideoScheduler = setTimeout(() => {
    marqueeVideoScheduler = null;
    if (document.hidden) return;
    const { starts, interval } = videoStartBudget(performance.now() - due);
    const batch = nearestMarqueeVideos(marqueeVideoQueue, worldPoint(boardCenter())).slice(0, starts);
    if (batch.length) globalThis.frameJobs?.interrupt(interval);
    if (batch.length) nextMarqueeVideoBatch = performance.now() + interval;
    for (const item of batch) {
      marqueeVideoQueue.delete(item);
      item.marqueeBatchReady = true;
      syncVideoPlayback(item);
    }
    scheduleMarqueeVideos();
    scheduleIdlePreviews();
  }, Math.max(0, nextMarqueeVideoBatch - performance.now()));
}

function releaseIdleSlot(item) {
  if (idleVideoSlots.delete(item)) scheduleIdlePreviews();
}

function unparkVideoPlayer(item) {
  clearTimeout(parkedVideoPlayers.get(item));
  parkedVideoPlayers.delete(item);
}

function closeVideoPlayer(item) {
  unparkVideoPlayer(item);
  const id = item.canvasPlayerId;
  item.canvasPlayerId = null;
  item.videoReady = false;
  item.webVideoPreview = null;
  if (!id) {
    releaseIdleSlot(item);
    return;
  }
  webVideoItems.delete(id);
  if (!webVideoItems.size && webVideoPreviewUpdate) {
    cancelAnimationFrame(webVideoPreviewUpdate);
    webVideoPreviewUpdate = 0;
  }
  const idle = idleVideoSlots.delete(item);
  if (idle) closingIdlePreviews++;
  (api.closeVideoCanvas ?? api.closeTikTokCanvas)(id).catch(() => {}).finally(() => {
    if (idle) {
      closingIdlePreviews--;
      scheduleIdlePreviews();
    }
  });
}

const mediaObserver = new IntersectionObserver(entries => {
  for (const entry of entries) {
    const item = entry.target.reference;
    if (!item.node.isConnected) continue;
    const visible = entry.isIntersecting && entry.intersectionRatio > 0 && !item.node.hidden;
    if (item.type === 'website') {
      websiteCards.visibility(item, visible);
      continue;
    }
    if (item.type === 'file') {
      if (visible) {
        mediaObserver.unobserve(item.node);
        void loadFileThumbnail(item);
      }
      continue;
    }
    if (item.type === 'model') {
      item.modelVisible = visible;
      if (visible && !item.modelMounted) {
        item.modelMounted = true;
        mountModelCard(item);
      }
      syncModelPlayback();
      continue;
    }
    item.videoVisible = visible;
    syncVideoPlayback(item);
  }
  void websiteCards.flush();
}, { root: board });

function syncSectionMedia(affected) {
  imageViewport.invalidate();
  for (const item of affected) {
    if (item.type === 'image') imageViewport.moved(item);
    if (!item.node.isConnected || !item.node.hidden) continue;
    if (isVideo(item)) {
      item.videoVisible = item.videoHovered = item.videoHoverReady = item.layoutPlayback = item.marqueePlayback = false;
      clearTimeout(item.videoHoverTimer);
      syncVideoPlayback(item);
    } else if (item.type === 'model') {
      item.modelVisible = false;
      if (hoveredModel === item) hoveredModel = null;
      if (orbitItem === item) setModelOrbit(null);
    } else if (item.type === 'website') {
      websiteCards.visibility(item, false);
    } else if (item.type === 'audio') {
      item.soundMedia?.pause();
    }
  }
  syncModelPlayback();
  void websiteCards.flush();
}

function setWebVideoVisibility(item, visible, active, playing) {
  const wasVisible = item.videoCanvasVisible;
  if (wasVisible === visible && active === item.videoCanvasActive) return;
  item.videoCanvasVisible = visible;
  item.videoCanvasActive = active;
  clearTimeout(item.videoLoadTimeout);
  if (visible && !item.videoHasFrame) {
    item.videoLoadTimeout = setTimeout(() => {
      if (active) {
        failVideoCanvas(item, 'The site did not respond in time.');
      } else {
        item.videoPreviewDeferred = true;
        syncVideoPlayback(item);
      }
    }, active ? 35000 : 9000);
  }
  if (visible) {
    unparkVideoPlayer(item);
    if (wasVisible) return;
    if (!item.canvasPlayerId) {
      item.canvasPlayerId = ++nextVideoID;
      item.webVideoPreview = webVideoPreview(item);
      webVideoItems.set(item.canvasPlayerId, item);
    }
    const id = item.canvasPlayerId;
    (api.startVideoCanvas ?? api.startTikTokCanvas)(id, item.path, playing, item.time, item.muted, item.webVideoPreview)
      .then(() => {
        if (webVideoItems.get(id) !== item || !item.videoCanvasVisible) return;
        applyRange(item);
        applySound(item);
        controlVideoCanvas(item, 'play', item.playing);
      }).catch(error => {
        if (webVideoItems.get(id) === item && item.videoCanvasVisible) failVideoCanvas(item, error.message || String(error));
      });
  } else if (wasVisible) {
    if (idleVideoSlots.has(item) || document.hidden) {
      closeVideoPlayer(item);
    } else {
      (api.hideVideoCanvas ?? api.hideTikTokCanvas)(item.canvasPlayerId).catch(() => {});
      parkedVideoPlayers.set(item, setTimeout(() => closeVideoPlayer(item), parkedVideoLifetime));
      if (parkedVideoPlayers.size > 2) closeVideoPlayer(parkedVideoPlayers.keys().next().value);
    }
  }
}

function updateVideoLoadingCue(item, playing) {
  const loading = item.videoLoading;
  if (!loading?.isConnected) return;
  clearTimeout(item.videoLoadingTimer);
  loading.classList.remove('is-loading');
  loading.textContent = playing || loading.classList.contains('has-poster') ? '' : 'Hover to preview';
  if (playing) {
    item.videoLoadingTimer = setTimeout(() => {
      loading.textContent = 'Loading video…';
      loading.classList.add('is-loading');
    }, 400);
  }
}

function discardNativeVideoStill(item) {
  nativeVideoStills.get(item)?.remove();
  nativeVideoStills.delete(item);
}

function keepNativeVideoStill(item) {
  const { media } = item;
  if (media.readyState < 2 || !media.videoWidth || !media.videoHeight) return;
  const still = document.createElement('canvas');
  const scale = Math.min(1, 320 / Math.max(media.videoWidth, media.videoHeight));
  still.width = Math.max(1, Math.round(media.videoWidth * scale));
  still.height = Math.max(1, Math.round(media.videoHeight * scale));
  still.className = 'native-video-still';
  try {
    still.getContext('2d', { alpha: false }).drawImage(media, 0, 0, still.width, still.height);
  } catch { return; }
  discardNativeVideoStill(item);
  if (nativeVideoStills.size >= 24) discardNativeVideoStill(nativeVideoStills.keys().next().value);
  media.after(still);
  nativeVideoStills.set(item, still);
  if (organization.isCollapsed(item.sectionId)) organization.invalidate();
}

// Equal 4s grace periods keep deadlines in insertion order. One timer covers
// the whole queue even when a large section leaves the viewport in a single tick.
function scheduleNativeVideoRelease(minDelay = 0) {
  if (nativeVideoReleaseBatch || !nativeVideoReleases.size) return;
  const deadline = nativeVideoReleases.values().next().value;
  const delay = Math.max(minDelay, Math.ceil(deadline - performance.now()));
  nativeVideoReleaseBatch = setTimeout(releaseNativeVideos, delay);
}

function cancelNativeVideoRelease(item) {
  if (!nativeVideoReleases.delete(item) || nativeVideoReleases.size) return;
  clearTimeout(nativeVideoReleaseBatch);
  nativeVideoReleaseBatch = null;
}

function releaseNativeVideos() {
  nativeVideoReleaseBatch = null;
  for (let count = 0; count < 3 && nativeVideoReleases.size; count++) {
    const [item, deadline] = nativeVideoReleases.entries().next().value;
    if (deadline > performance.now()) break;
    nativeVideoReleases.delete(item);
    const { media } = item;
    if (!item.node.isConnected || !media.hasAttribute('src')) continue;
    item.resumeVideoAt ??= item.pausedVideoTime ?? media.currentTime;
    keepNativeVideoStill(item);
    media.pause();
    media.removeAttribute('src');
    media.load();
    syncOfflineVideoPoster(item);
  }
  scheduleNativeVideoRelease(32);
}

function syncNativeVideoSource(item, visible) {
  const { media } = item;
  if (visible || !document.hidden && loopItem === item) {
    cancelNativeVideoRelease(item);
    if (!media.hasAttribute('src')) {
      const poster = item.cachedPoster || item.thumbnail;
      if (poster) media.poster = poster;
      media.src = item.src;
    }
  } else if (item.localVideo && media.hasAttribute('src') && !nativeVideoReleases.has(item)) {
    nativeVideoReleases.set(item, performance.now() + 4000);
    scheduleNativeVideoRelease();
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearTimeout(marqueeVideoScheduler);
    marqueeVideoScheduler = null;
    marqueeVideoQueue.clear();
    cancelAnimationFrame(previewScheduler);
    previewScheduler = null;
    idleVideoQueue.clear();
    cancelAnimationFrame(webVideoPreviewUpdate);
    webVideoPreviewUpdate = 0;
    parkedVideoPlayers.forEach((_, item) => closeVideoPlayer(item));
  }
  syncModelPlayback();
  items.forEach(syncVideoPlayback);
  scheduleAdjustPreviewDetail();
});
window.addEventListener('resize', scheduleAdjustPreviewDetail);

function removeReference(item) {
  if (item.type === 'image') {
    imageViewport.remove(item);
    pendingAdjustLayers.delete(item);
    removeAdjustLayer(item);
  }
  if (item.type === 'model') {
    item.modelVisible = false;
    if (hoveredModel === item) hoveredModel = null;
    if (orbitItem === item) setModelOrbit(null);
    else syncModelPlayback();
  }
  if (isVideo(item) || item.type === 'model' || item.type === 'website' || item.type === 'file') mediaObserver.unobserve(item.node);
  if (item.type === 'website') websiteCards.remove(item);
  item.disposeMedia?.();
  if (isVideo(item)) {
    cancelMarqueeVideo(item);
    clearTimeout(item.videoHoverTimer);
    clearTimeout(item.videoCardSeekTimer);
  }
  if (usesVideoCanvas(item)) {
    clearTimeout(item.videoLoadingTimer);
    clearTimeout(item.videoLoadTimeout);
    cancelIdlePreview(item);
    closeVideoPlayer(item);
  }
  item.node.remove();
}

function failVideoCanvas(item, message) {
  clearTimeout(item.videoLoadTimeout);
  item.videoFailed = true;
  item.videoError = message;
  item.playing = false;
  closeVideoPlayer(item);
  showMediaError(item, message);
  if (loopItem === item) closeLoop();
}

(api.onVideoCanvasStatus ?? api.onTikTokCanvasStatus)((id, status) => {
  const item = webVideoItems.get(id);
  if (!item || item.videoFailed) return;
  if (gesture?.kind !== 'resize' || gesture.item !== item) applyVideoSize(item, status.width, status.height);
  if (status.state === 'error') {
    failVideoCanvas(item, status.message);
    return;
  }
  if (!item.videoReady) {
    item.videoReady = true;
    applyRange(item);
    applySound(item);
    controlVideoCanvas(item, 'play', item.playing);
  }
  const durationChanged = item.duration !== status.duration;
  item.duration = status.duration;
  item.time = status.time;
  if (durationChanged) videoNoteDurationChanged(item);
  const stopped = status.ended && item.playing;
  if (stopped) setPlayback(item, false);
  refreshVisibleVideoTimeline(item);
  if (loopItem === item) {
    if (durationChanged) refreshLoop();
    else {
      refreshPlayhead();
      if (stopped) refreshPlay();
    }
  }
});

(api.onVideoCanvasFrame ?? api.onTikTokCanvasFrame)(async (id, image) => {
  const item = webVideoItems.get(id);
  if (!item || item.videoFailed || item.decodingFrame) return;
  item.decodingFrame = true;
  try {
    const bitmap = await createImageBitmap(new Blob([image], { type: 'image/jpeg' }));
    try {
      if (webVideoItems.get(id) !== item || item.videoFailed) return;
      const canvas = item.media;
      if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
      }
      canvas.getContext('2d').drawImage(bitmap, 0, 0);
      const firstFrame = !item.videoHasFrame;
      item.videoHasFrame = true;
      syncOfflineVideoPoster(item);
      if (item.poster) item.poster.hidden = true;
      clearTimeout(item.videoLoadTimeout);
      clearTimeout(item.videoLoadingTimer);
      item.videoLoading.remove();
      if (firstFrame) syncVideoPlayback(item);
    } finally {
      bitmap.close();
    }
  } catch {
    // The next frame can replace a dropped image.
  } finally {
    item.decodingFrame = false;
  }
});

async function attachPlayer(item) {
  const origin = await playerOrigin;
  if (!items.includes(item)) return;
  item.media.src = origin + '/youtube.html?id=' + encodeURIComponent(item.videoId);
  item.media.addEventListener('load', () => applyRange(item));
}

function referenceSizeLimits() {
  return {
    width: Math.max(48, Math.min(420, board.clientWidth * 0.62) / view.scale),
    height: Math.max(48, Math.min(320, board.clientHeight * 0.72) / view.scale),
  };
}

function appendCornerHandles(node) {
  for (const corner of ['nw', 'ne', 'sw', 'se']) {
    const handle = document.createElement('span');
    handle.className = 'resize-handle resize-' + corner;
    handle.dataset.corner = corner;
    node.append(handle);
  }
}

function addItem(data, position, id = ++nextID, sizeLimits) {
  const sectionId = organization.hasSection(data.sectionId) ? data.sectionId : undefined;
  if (data.maxWidth == null || data.maxHeight == null) sizeLimits ??= referenceSizeLimits();
  const defaultHeight = data.type === 'file' ? documentCardHeight(data.name) :
    ({ text: 126, tiktok: 384, audio: 116, model: 220, website: 225 }[data.type] || 180);
  const defaultWidth = data.type === 'file' && documentPreviewKind(data.name) === 'pages' ? 192 :
    ({ text: 240, tiktok: 216, website: 400 }[data.type] || 320);
  const item = {
    ...data,
    id,
    tags: normalizeReferenceTags(data.tags).slice(0, referenceTagLimit),
    locked: data.locked === true,
    offlinePreview: validOfflinePreview(data.offlinePreview) ? data.offlinePreview : undefined,
    imageView: data.type === 'image' ? normalizeImageView(data.imageView) : undefined,
    adjustments: data.type === 'image' ? normalizeAdjustments(data.adjustments) : undefined,
    blendMode: data.type === 'image' ? normalizeBlendMode(data.blendMode) : undefined,
    sectionId,
    sectionScale: sectionId && Number.isFinite(data.sectionScale) && data.sectionScale >= 0.000001 && data.sectionScale < 1 ? data.sectionScale : undefined,
    width: data.width || defaultWidth,
    height: data.height || defaultHeight,
    loopPairs: data.loopPairs || [[0, 100]],
    activeLoopPair: data.activeLoopPair || 0,
    loopEnabled: data.loopEnabled !== false,
    playing: false,
    videoPaused: false,
    marqueePlayback: false,
    videoHovered: false,
    videoVisible: false,
    muted: true,
    duration: 0,
    time: 0,
    autoSize: data.autoSize ?? (!data.width && !data.height),
    centerOnLoad: data.centerOnLoad ?? Boolean(position),
    maxWidth: data.maxWidth ?? sizeLimits.width,
    maxHeight: data.maxHeight ?? sizeLimits.height,
  };
  if (position && item.type !== 'drawing') {
    const factor = Math.min(item.maxWidth / item.width, item.maxHeight / item.height, 1);
    item.width *= factor;
    item.height *= factor;
  }
  item.x = data.x ?? position.x - item.width / 2;
  item.y = data.y ?? position.y - item.height / 2;
  const node = document.createElement('article');
  node.className = 'reference';
  node.setAttribute('aria-label', item.name || 'Drawing');
  node.reference = item;
  item.node = node;
  organization.restoreItemVisibility(item);
  const tags = { image: 'img', video: 'video', text: 'div', drawing: 'canvas', youtube: 'iframe', audio: 'section', file: 'section', model: 'canvas', website: 'section' };
  const media = document.createElement(usesVideoCanvas(item) ? 'canvas' : tags[item.type]);
  item.media = media;
  if (item.type === 'image') {
    item.imageWindow = document.createElement('div');
    item.imageWindow.className = 'image-window';
    item.imageWindow.append(media);
    node.append(item.imageWindow);
  } else node.append(media);
  if (item.type !== 'image') appendCornerHandles(node);
  if (item.type === 'text') {
    for (const edge of ['n', 'e', 's', 'w']) {
      const handle = document.createElement('span');
      handle.className = 'resize-handle resize-edge resize-' + edge;
      handle.dataset.edge = edge;
      node.append(handle);
    }
  }
  node.style.zIndex = items.length;
  items.push(item);
  if (item.type === 'image') imageViewport.add(item);
  else world.append(node);

  if (item.type === 'text') {
    media.className = 'note-body';
    media.textContent = item.path;
    renderNoteColors(item);
  } else if (item.type === 'drawing') {
    if (item.shape === undefined) item.shape = legacyShape(item.points);
    paintDrawing(item);
  } else if (item.type === 'audio') {
    mountAudio(item);
  } else if (item.type === 'file') {
    mountFileCard(item);
    if (!isPagedDocument(item.name)) {
      if (item.offlinePreview) showFileThumbnail(item, item.offlinePreview);
      else if (item.canPreviewFile && api.fileThumbnail) mediaObserver.observe(node);
    }
  } else if (item.type === 'website') {
    if (websiteCards.mount(item)) mediaObserver.observe(node);
  } else if (item.type === 'model') {
    media.className = 'model-canvas';
    node.addEventListener('pointerenter', () => {
      hoveredModel = item;
      syncModelPlayback();
    });
    node.addEventListener('pointerleave', () => {
      if (hoveredModel !== item) return;
      hoveredModel = null;
      syncModelPlayback();
    });
    mediaObserver.observe(node);
  } else if (usesVideoCanvas(item)) {
    media.className = 'web-video-canvas';
    item.decodingFrame = false;
    item.videoCanvasVisible = false;
    item.videoCanvasActive = false;
    item.videoPreviewDeferred = false;
    item.videoReady = false;
    item.videoFailed = false;
    item.videoHasFrame = false;
    const loading = document.createElement('div');
    loading.className = 'video-loading';
    loading.setAttribute('role', 'status');
    loading.textContent = 'Hover to preview';
    item.videoLoading = loading;
    node.append(loading);
    const posterSource = item.cachedPoster || item.thumbnail;
    if (posterSource) {
      const poster = document.createElement('img');
      item.poster = poster;
      poster.alt = '';
      poster.hidden = true;
      poster.className = 'web-video-poster';
      poster.referrerPolicy = 'no-referrer';
      poster.addEventListener('load', () => {
        if (item.videoHasFrame || !item.node.isConnected) return;
        initialMediaSize(item, poster.naturalWidth, poster.naturalHeight);
        if (item.videoFailed) {
          showMediaError(item, item.videoError);
          return;
        }
        poster.hidden = false;
        loading.classList.add('has-poster');
        if (!item.playing) loading.textContent = '';
        syncVideoPlayback(item);
      });
      poster.addEventListener('error', () => {
        if (item.cachedPoster && item.thumbnail && poster.src !== item.thumbnail) poster.src = item.thumbnail;
        else syncVideoPlayback(item);
      });
      node.insertBefore(poster, loading);
      poster.src = posterSource;
    }
  } else if (item.type === 'youtube') {
    media.title = item.name;
    media.sandbox = 'allow-scripts allow-same-origin allow-presentation';
    media.allow = 'autoplay; encrypted-media';
    attachPlayer(item).catch(() => showMediaError(item, item.name + ' player could not start.'));
  } else {
    media.addEventListener('error', () => {
      if (item.type === 'image' && item.src && media.getAttribute('src') === item.src) {
        item.failedImageSource = item.src;
        if (item.offlinePreview && item.offlinePreview !== item.src) {
          refreshImageSource(item);
          return;
        }
      }
      showMediaError(item, /^https?:/.test(item.path) ? 'This media link could not be loaded.' : item.name);
    });
    if (item.type === 'image') {
      media.alt = item.name;
      media.draggable = false;
      media.decoding = 'async';
      if (api.webVideoCanvas && !/^https?:/i.test(item.path)) media.crossOrigin = 'anonymous';
      if (!item.autoSize) media.loading = 'lazy';
      media.addEventListener('load', () => {
        if (!onBoard(item)) return;
        if (item.autoSize) {
          const { width, height } = imageViewGeometry(media.naturalWidth, media.naturalHeight, item.imageView);
          initialMediaSize(item, width, height);
        } else if (item.overview) {
          // A thumbnail load does not move a card. Preserve the original's
          // geometry for zoom-in without rescanning the board on each decode.
          renderImageView(item);
        } else renderItem(item);
        checkPendingAutoLayout(item);
        adjustMediaReady(item);
      });
      refreshImageSource(item);
    } else {
      item.localVideo = !/^https?:\/\//i.test(item.path);
      if (api.importImage && item.localVideo) media.crossOrigin = 'anonymous';
      media.preload = 'metadata';
      media.muted = true;
      media.loop = item.loopEnabled;
      media.playsInline = true;
      trackNativeSound(item, media);
      media.addEventListener('loadedmetadata', () => {
        item.duration = media.duration;
        const resume = item.resumeVideoAt;
        delete item.resumeVideoAt;
        if (resume !== undefined && hasDuration(item)) media.currentTime = clamp(resume, 0, media.duration);
        if (media.audioTracks && !media.audioTracks.length) item.soundButton.hidden = true;
        applyVideoSize(item, media.videoWidth, media.videoHeight);
        videoNoteDurationChanged(item);
        if (loopItem === item) refreshLoop();
        if (resume !== undefined) syncVideoPlayback(item);
      });
      const clearStill = () => {
        if (!media.seeking && media.readyState >= 2 && item.resumeVideoAt === undefined) discardNativeVideoStill(item);
        syncOfflineVideoPoster(item);
      };
      media.addEventListener('loadeddata', clearStill);
      media.addEventListener('seeked', clearStill);
      media.addEventListener('resize', () => applyVideoSize(item, media.videoWidth, media.videoHeight));
      media.addEventListener('timeupdate', () => {
        if (!media.hasAttribute('src') || item.resumeVideoAt !== undefined) return;
        enforceVideoRange(item, media.currentTime);
        item.time = media.currentTime;
        refreshVisibleVideoTimeline(item);
        if (loopItem === item) refreshPlayhead();
      });
      media.addEventListener('ended', () => setPlayback(item, false));
      let frameCallback;
      if (media.requestVideoFrameCallback) {
        const watch = (_, frame) => {
          frameCallback = undefined;
          enforceVideoRange(item, frame.mediaTime);
          item.watchVideoRange();
        };
        item.watchVideoRange = () => {
          const [start, end] = rangeOf(item);
          const watching = item.playing && item.loopEnabled && (start > 0 || end < 100);
          if (watching && frameCallback === undefined) frameCallback = media.requestVideoFrameCallback(watch);
          if (!watching && frameCallback !== undefined) {
            media.cancelVideoFrameCallback(frameCallback);
            frameCallback = undefined;
          }
        };
      }
      item.disposeMedia = () => {
        cancelNativeVideoRelease(item);
        discardNativeVideoStill(item);
        if (frameCallback !== undefined) media.cancelVideoFrameCallback(frameCallback);
        media.pause();
        media.removeAttribute('src');
        media.load();
      };
    }
  }
  if (item.type === 'image') renderImagePalette(item);
  if (isVideo(item)) {
    refreshOfflinePreview(item);
    const overlay = document.createElement('div');
    overlay.className = 'video-overlay';
    node.append(overlay);
    mountSoundButton(item, overlay);
    mountVideoNotes(item, data.videoNotes, overlay);
    mediaObserver.observe(node);
    node.addEventListener('pointerenter', event => {
      if (event.pointerType === 'touch') return;
      item.videoHovered = true;
      const ready = usesVideoCanvas(item) ? item.videoReady || item.canvasPlayerId && !item.videoCanvasVisible :
        item.type !== 'video' || item.localVideo || item.media.readyState >= 2;
      clearTimeout(item.videoHoverTimer);
      item.videoHoverReady = ready;
      if (!ready) item.videoHoverTimer = setTimeout(() => {
        item.videoHoverReady = true;
        syncVideoPlayback(item);
      }, videoHoverDelay);
      syncVideoPlayback(item);
      refreshVideoCard(item);
    });
    node.addEventListener('pointerleave', () => {
      item.videoHovered = false;
      item.videoHoverReady = false;
      clearTimeout(item.videoHoverTimer);
      syncVideoPlayback(item);
    });
  }
  renderItem(item);
  return item;
}
function referenceSnapshot(item) {
  const { type, path, x, y, width, height, points, stroke, lineWidth, opacity, shape, fill, outline, cornerRadius,
    loopPairs, activeLoopPair, loopEnabled, videoNotes, textColor, textSize, noteFill, textBold, textAlign, shapeLabel, palette, groupId, sourceUrl,
    tags, locked, offlinePreview, sectionScale, layoutId, layoutGap, imageView, adjustments, blendMode } = item;
  const sourcedMedia = type === 'image' ? isPinterestLink(path) :
    isVideo(item) && (isPinterestLink(path) || isXPostLink(path));
  return { type, path, x, y, width, height, points, stroke, lineWidth, opacity, shape, fill, outline, cornerRadius: cornerRadius || undefined,
    loopPairs, activeLoopPair, loopEnabled, videoNotes, textColor, textSize, noteFill, textBold, textAlign, shapeLabel, palette, groupId, sourceUrl,
    tags: tags?.length ? tags : undefined, locked: locked === true || undefined, offlinePreview: offlinePreview || item.filePreviewSnapshot,
    sectionId: item.sectionId, sectionScale, layoutId, layoutGap, imageView,
    adjustments: type === 'image' ? adjustments : undefined,
    blendMode: type === 'image' ? blendMode : undefined,
    ...(item.assetLabel && item.assetLabel === item.name && { assetLabel: item.assetLabel }),
    ...(type === 'website' && { name: item.name, thumbnail: item.thumbnail, documentLinkOnly: item.documentLinkOnly || undefined }),
    ...(sourcedMedia && { name: item.name, src: item.src, thumbnail: item.thumbnail }) };
}

function fileOpenButton(item) {
  const button = document.createElement('button');
  button.className = 'ui-btn ui-btn--sm ui-btn--outline button outline';
  button.textContent = 'Open file';
  button.title = 'Open file';
  button.addEventListener('click', () => api.openLocalFile?.(item.path).catch(error => toast(String(error))));
  return button;
}

async function storeFilePreview(item, image) {
  if (item.offlinePreview || item.filePreviewSnapshot || !item.node.isConnected) return;
  const preview = await encodeOfflinePreview(image, 320, 64 * 1024).catch(() => null);
  if (preview && item.node.isConnected) item.filePreviewSnapshot = preview;
}

function showFileThumbnail(item, source) {
  const image = item.fileThumbnail || new Image();
  if (!item.fileThumbnail) {
    image.alt = '';
    image.crossOrigin = 'anonymous';
    image.className = 'file-thumbnail';
    item.fileThumbnail = image;
    item.media.prepend(image);
  }
  image.onload = () => {
    if (!item.node.isConnected) return;
    item.media.classList.add('has-thumbnail');
    void storeFilePreview(item, image);
  };
  image.onerror = () => {
    item.media.classList.remove('has-thumbnail');
    image.remove();
    item.fileThumbnail = null;
    if (item.offlinePreview && item.canPreviewFile && !item.fileThumbnailRequested) void loadFileThumbnail(item);
  };
  image.src = source;
}

async function loadFileThumbnail(item) {
  if (item.fileThumbnailRequested) return;
  item.fileThumbnailRequested = true;
  const path = item.path;
  const source = await frameJobs.run(() => item.node.isConnected && api.fileThumbnail(path)).catch(() => null);
  if (source && item.path === path && item.node.isConnected) showFileThumbnail(item, source);
}

function fileHeading(item, kind) {
  const heading = document.createElement('strong');
  heading.textContent = item.name;
  const type = document.createElement('small');
  const extension = item.name.split('.').pop().toUpperCase();
  const size = item.size >= 1024 * 1024 ? (item.size / (1024 * 1024)).toFixed(1) + ' MB' :
    item.size > 0 ? Math.max(1, Math.round(item.size / 1024)) + ' KB' : '';
  type.textContent = [extension !== item.name.toUpperCase() ? extension : kind, size].filter(Boolean).join(' · ');
  item.media.append(heading, type);
}

function mountAudio(item) {
  item.media.className = 'ui-card mixed-card audio-card';
  fileHeading(item, 'Audio');
  const audio = document.createElement('audio');
  audio.setAttribute('aria-label', item.name);
  audio.className = 'audio-controls';
  audio.controls = true;
  audio.muted = true;
  trackNativeSound(item, audio);
  audio.preload = 'metadata';
  audio.addEventListener('error', () => showMediaError(item, 'This audio codec is unavailable.'));
  if (item.resumeAudioAt > 0) audio.addEventListener('loadedmetadata', () => {
    audio.currentTime = Math.min(item.resumeAudioAt, audio.duration || item.resumeAudioAt);
    delete item.resumeAudioAt;
  }, { once: true });
  audio.src = item.src;
  item.media.append(audio);
  mountSoundButton(item, item.node);
  item.disposeMedia = () => { audio.pause(); audio.removeAttribute('src'); audio.load(); };
}

function mountSoundButton(item, parent) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost media-sound';
  button.setAttribute('aria-label', 'Sound for ' + item.name);
  const icon = document.createElement('i');
  button.append(icon);
  item.soundButton = button;
  item.soundIcon = icon;
  button.addEventListener('click', () => {
    item.muted = !item.muted;
    applySound(item);
    refreshSoundButton(item);
  });
  parent.append(button);
  refreshSoundButton(item);
}

function refreshSoundButton(item) {
  if (!item.soundButton) return;
  item.soundButton.setAttribute('aria-pressed', String(!item.muted));
  item.soundButton.dataset.tip = item.muted ? 'Unmute' : 'Mute';
  setIcon(item.soundIcon, item.muted ? 'sound-off' : 'sound-on');
}

function trackNativeSound(item, media) {
  item.soundMedia = media;
  media.addEventListener('volumechange', () => {
    const muted = media.muted || media.volume === 0;
    if (item.muted === muted) return;
    item.muted = muted;
    refreshSoundButton(item);
  });
}

function applySound(item) {
  if (item.soundMedia) {
    if (!item.muted && item.soundMedia.volume === 0) item.soundMedia.volume = 1;
    item.soundMedia.muted = item.muted;
  } else if (usesVideoCanvas(item)) {
    controlVideoCanvas(item, 'mute', item.muted);
  } else if (item.type === 'youtube') {
    sendPlayer(item, 'mute', item.muted);
  }
}

function mountFileCard(item) {
  const paged = isPagedDocument(item.name);
  item.media.className = paged ? 'pdf-card' : 'ui-card mixed-card file-card';
  if (!paged) fileHeading(item, 'File');
  const source = paged && originalReferenceLink(item);
  const openButton = source ? document.createElement('button') : fileOpenButton(item);
  if (source) {
    openButton.title = 'Open original in browser';
    openButton.addEventListener('click', () => api.openWebsite(source).catch(error => toast(String(error))));
  }
  item.media.append(openButton);
  item.documentPreview = mountDocumentPreview(item, openButton, {
    board, setIcon, documentPage: api.documentPage, ebookChapter: api.ebookChapter, fileThumbnail: api.fileThumbnail,
    openWebsite: url => api.openWebsite?.(url).catch(error => toast(String(error))),
    onCoverSize: fitPdfCover, onFirstPage: storeFilePreview,
  });
}

function mountModelCard(item) {
  const actions = document.createElement('div');
  actions.className = 'model-actions';
  actions.setAttribute('role', 'group');
  actions.setAttribute('aria-label', 'Model view');
  actions.hidden = true;
  const orbit = document.createElement('button');
  orbit.className = 'ui-btn ui-btn--sm ui-btn--default button model-orbit';
  orbit.textContent = 'Orbit';
  orbit.setAttribute('aria-pressed', 'false');
  const zoomControls = document.createElement('div');
  zoomControls.className = 'model-zoom';
  zoomControls.hidden = true;
  actions.append(zoomControls, orbit);
  item.node.append(actions);
  const source = item.src;
  frameJobs.run(async () => {
    const module = await import('./multimedia.js');
    if (item.node.isConnected && item.src === source) return module.mountModel(item.media, source, item.path, api.localAsset);
  })
    .then(model => {
      if (!model || !item.node.isConnected || item.src !== source) { model?.dispose(); return; }
      item.disposeMedia = model.dispose;
      item.setModelPlaying = model.setPlaying;
      if (model.setPlaying) syncModelPlayback();
      else mediaObserver.unobserve(item.node);
      item.setOrbit = enabled => {
        model.setOrbit(enabled);
        orbit.setAttribute('aria-pressed', String(enabled));
        orbit.textContent = enabled ? 'Done' : 'Orbit';
        zoomControls.hidden = !enabled;
      };
      orbit.addEventListener('click', () => {
        if (orbitItem === item) setModelOrbit(null);
        else {
          setTool('select');
          setSelection([item]);
          setModelOrbit(item);
        }
      });
      for (const direction of ['out', 'in']) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--default';
        button.title = 'Zoom model ' + direction;
        button.setAttribute('aria-label', button.title);
        const icon = document.createElement('i');
        setIcon(icon, 'zoom-' + direction);
        button.append(icon);
        button.addEventListener('click', () => model.zoom(direction === 'in'));
        zoomControls.append(button);
      }
      actions.hidden = false;
    }).catch(() => {
      mediaObserver.unobserve(item.node);
      if (item.node.isConnected) showMediaError(item, 'This model or a linked asset could not be loaded.');
    });
}

function syncModelPlayback() {
  const single = selected.size === 1 ? selected.values().next().value : null;
  const next = document.hidden ? null : [orbitItem, hoveredModel, single]
    .find(item => item?.setModelPlaying && item.modelVisible && !item.node.hidden && item.node.isConnected);
  if (playingModel === next) return;
  playingModel?.setModelPlaying(false);
  playingModel = next;
  playingModel?.setModelPlaying(true);
}

function setModelOrbit(item) {
  if (orbitItem === item) return;
  orbitItem?.setOrbit(false);
  orbitItem = item;
  orbitItem?.setOrbit(true);
  syncModelPlayback();
}

function sceneSnapshot() {
  const camera = organization.cameraForSave();
  return {
    format: 'frame', version: 1, currentScale: camera.scale,
    translate: { translateX: camera.x, translateY: camera.y },
    ...organization.getData(),
    elements: items.map(referenceSnapshot),
  };
}

function addPostLayout(attachments, position) {
  const limits = referenceSizeLimits();
  const gap = sectionCardGap;
  const units = attachments.map(({ aspect, ...media }) => {
    const height = Math.min(limits.height, limits.width / aspect);
    return { media, width: height * aspect, height };
  });
  const layout = justifiedReferenceLayout(units, 2 * limits.width + gap, gap, true);
  const box = { x: position.x - layout.width / 2, y: position.y - layout.height / 2,
    width: layout.width, height: layout.height };
  // Use the whole layout to decide section membership. Splitting a post across
  // two sections would break its shared selection and gap controls.
  organization.assignPosition(box);
  const layoutId = crypto.randomUUID();
  const added = layout.positions.map(({ unit, x, y, scale }) => addItem({
    ...unit.media, x: box.x + x, y: box.y + y, width: unit.width * scale, height: unit.height * scale,
    sectionId: box.sectionId, layoutId, layoutGap: gap,
  }));
  revealAutoLayout(box);
  return added;
}

function addGroup(media, point = boardCenter()) {
  if (canvasLocked) return;
  if (!media.length) return;
  const before = historyState();
  const position = worldPoint(point);
  const added = media.flatMap((item, index) => {
    const center = { x: position.x + index * 28 / view.scale, y: position.y + index * 26 / view.scale };
    if (item.xAttachments) return addPostLayout(item.xAttachments, center);
    const card = addItem(item, center);
    organization.assignPosition(card);
    return [card];
  });
  setTool('select');
  setSelection(added);
  changed(before);
  if (added.some(item => item.documentLinkOnly)) {
    toast('Document kept as a link. Direct downloads support up to 256 MiB. Try adding the local file.', 7000);
  }
}

async function importPinterestSection(link, point = boardCenter(), canInsert = () => true) {
  if (!api.importPinterestBoard || !couldBePinterestBoard(link)) return false;
  const loading = 'Reading up to 500 Pinterest pins…';
  toast(loading, 0);
  let result;
  try {
    result = await api.importPinterestBoard(link);
  } finally {
    if (element('toast').textContent === loading) element('toast').hidden = true;
  }
  if (!result) return false;
  if (!canInsert()) return true;

  const padding = sectionCardPadding;
  const title = Array.from(result.name?.trim() || 'Pinterest board').slice(0, 80).join('');
  const { added: fresh, duplicates } = pinterestSelection(result.pins, items, result.limit);
  if (!fresh.length) {
    toast(duplicates ? 'All returned pins are already on this board.' : 'Pinterest returned no readable pins.');
    return true;
  }
  const prepared = fresh.map((pin, index) => {
    const scale = Math.min(176 / pin.width, 150 / pin.height);
    return { ...pin, width: pin.width * scale, height: pin.height * scale, x: index, y: 0 };
  });
  const layout = masonryLayout(prepared, sectionCardGap);
  const origin = worldPoint(point);
  const box = { ...origin, width: layout.width + padding * 2, height: layout.height + padding * 2 };
  const bounds = boundsOf([...items, ...organization.getData().sections.flatMap(section => section.box ? [section.box] : [])]);
  if (box.x < bounds.right + sectionCardGap && box.x + box.width > bounds.left - sectionCardGap &&
      box.y < bounds.bottom + sectionCardGap && box.y + box.height > bounds.top - sectionCardGap) box.x = bounds.right + padding;

  const before = historyState();
  organization.exitIsolation();
  const added = layout.positions.map(({ item, x, y }) => addItem({ ...item, x: box.x + padding + x, y: box.y + padding + y }));
  setTool('select');
  organization.createSection(box, { name: title, before, members: added });
  fit([box]);
  const count = added.length;
  const covered = added.length + duplicates;
  toast(['Imported ' + count + (count === 1 ? ' pin' : ' pins'),
    duplicates && duplicates + ' already on board',
    covered >= result.limit && '500 pin limit',
    result.total > covered && (result.total - covered) + ' outside this feed'].filter(Boolean).join(' · '), 5500);
  return true;
}

function cloneReferences(group, dx, dy, sectionCopies, layoutKeys = completeLayoutKeys(group)) {
  const ids = new Map();
  const layouts = new Map();
  return group.map(item => {
    if (item.groupId && !ids.has(item.groupId)) ids.set(item.groupId, crypto.randomUUID());
    const key = layoutKey(item);
    if (layoutKeys.has(key) && !layouts.has(key)) layouts.set(key, crypto.randomUUID());
    const layoutId = layouts.get(key);
    const sectionId = sectionCopies ? sectionCopies.get(item.sectionId) : item.sectionId;
    const size = sectionCopies ? { autoSize: false, centerOnLoad: false } : {};
    return addItem({ ...itemState(item), ...size, x: item.x + dx, y: item.y + dy, sectionId,
      groupId: ids.get(item.groupId), layoutId, layoutGap: layoutId ? item.layoutGap : undefined });
  });
}

function cloneGroup(group, distance, layoutKeys) {
  if (!group.length) return;
  const before = historyState();
  const shift = distance / view.scale;
  const added = cloneReferences(group, shift, shift, undefined, layoutKeys);
  added.forEach(organization.assignPosition);
  keepAutoLayoutsTogether(added);
  setTool('select');
  setSelection(added);
  changed(before);
}

function nextCopyLeft(bounds, occupied, left = bounds.right + sectionCardPadding) {
  const gap = sectionCardPadding;
  const width = bounds.right - bounds.left;
  for (const box of [...occupied].sort((a, b) => a.x - b.x)) {
    if (box.x >= left + width + gap) break;
    if (box.y >= bounds.bottom + gap || box.y + box.height + gap <= bounds.top) continue;
    left = Math.max(left, box.x + box.width + gap);
  }
  return left;
}

function duplicateAutoLayout(layout) {
  const group = items.filter(item => selected.has(item));
  const bounds = boundsOf(group);
  const section = layout.sectionId && organization.sectionBox(layout.sectionId);
  const otherSections = organization.getData().sections.filter(({ id }) => id !== layout.sectionId)
    .map(({ id }) => organization.sectionExpandedBox(id)).filter(Boolean);
  const occupied = [...items, ...otherSections];
  let left = nextCopyLeft(bounds, occupied);
  const fitsSection = section && bounds.top >= section.y && bounds.bottom <= section.y + section.height &&
    left + bounds.right - bounds.left + sectionCardPadding <= section.x + section.width;
  if (section && !fitsSection) left = nextCopyLeft(bounds, occupied, Math.max(left, section.x + section.width + sectionCardPadding));
  const before = historyState();
  const sections = fitsSection ? new Map([[layout.sectionId, layout.sectionId]]) : new Map();
  const added = cloneReferences(group, left - bounds.left, 0, sections);
  setTool('select');
  setSelection(added);
  revealAutoLayout({ x: left, y: bounds.top, width: bounds.right - bounds.left, height: bounds.bottom - bounds.top });
  changed(before);
}

function duplicateSelection() {
  if (!selectedSections.size) {
    const layout = selectedAutoLayout();
    if (layout) { duplicateAutoLayout(layout); return; }
    cloneGroup(items.filter(item => selected.has(item)), 24);
    return;
  }
  const group = items.filter(item => selected.has(item) || selectedSections.has(item.sectionId));
  const boxes = [...selectedSections].map(organization.sectionExpandedBox).filter(Boolean);
  if (!group.length && !boxes.length) return;
  const bounds = boundsOf([...group, ...boxes]);
  const occupied = [...items, ...organization.getData().sections.map(({ id }) => organization.sectionExpandedBox(id)).filter(Boolean)];
  const left = nextCopyLeft(bounds, occupied);
  const before = historyState();
  const shift = left - bounds.left;
  const copies = organization.copySections(selectedSections, shift);
  const added = cloneReferences(group, shift, 0, copies);
  setTool('select');
  setSelection(added, copies.values());
  changed(before);
}

function clearBoard(parking = false) {
  viewer.stop();
  setCanvasLock(false);
  frameJobs.reset();
  resetDocumentPreviews();
  sectionFocus = undefined;
  boardSearch.reset();
  if (parking) boardRecovery = makeRecovery();
  else boardRecovery.reset();
  organization.exitIsolation();
  organization.setData({});
  setSelection([]);
  for (const item of items) removeReference(item);
  items.length = 0;
  if (parking) libraryPositions = createLibraryPositions();
  else libraryPositions.clear();
  lastRepeatableEdit = null;
  if (!parking && packageLease) api.releaseBoardMedia?.(packageLease);
  packageLease = null;
  Object.assign(view, { x: 0, y: 0, scale: 1 });
  boardPath = null;
  diskRevision = null;
  restoredVersion = false;
  revision = 0;
  savedRevision = 0;
  undoStack.length = 0;
  redoStack.length = 0;
  setTool('select');
  renderView();
  refreshDirty();
}

async function canReplace(action) {
  return revision === savedRevision || api.confirmDiscard(action);
}

function readBoard(path) {
  return readBoardWithPreview(api, board, path, () =>
    !board.inert && !items.length && !boardPath && !gesture && revision === savedRevision);
}

async function open(path, reload = false) {
  if (!reload && path && boardTabs.focus(path)) return true;
  if (reload && !await canReplace('Reload board from disk')) return false;
  const message = 'Opening board…';
  toast(message, 0);
  let result;
  try {
    result = await readBoard(path);
  } finally {
    if (element('toast').textContent === message) element('toast').hidden = true;
  }
  if (!result) return false;
  try {
    if (reload) loadBoard(result);
    else boardTabs.open(result);
  } catch (error) {
    if (result.packageLease && result.packageLease !== packageLease) api.releaseBoardMedia?.(result.packageLease);
    throw error;
  }
  return true;
}

function loadBoard(result) {
  clearBoard();
  packageLease = result.packageLease || null;
  boardPath = result.filePath;
  diskRevision = result.diskRevision || null;
  const scene = result.scene;
  organization.setData(scene);
  Object.assign(view, { x: scene.translate.translateX, y: scene.translate.translateY, scale: scene.currentScale });
  const sizeLimits = referenceSizeLimits();
  for (const item of scene.elements) addItem(item, undefined, undefined, sizeLimits);
  libraryPositions.opened(items);
  renderView();
  if (result.importedPureRef) {
    fit(items);
    revision = ++revisionCounter;
    refreshDirty();
    const { notes, unresolved, transforms } = result.pureRefOmissions || {};
    const omissions = [notes && notes + ' notes', unresolved && unresolved + ' linked or missing images',
      transforms && transforms + ' unsupported transforms'].filter(Boolean);
    toast('PureRef imported · Save as .frame' + (scene.skipped ? ' · Skipped ' +
      (omissions.join(', ') || scene.skipped + ' items') : ''), scene.skipped ? 9000 : 4000);
    return;
  }
  refreshDirty();
  if (scene.skipped) toast(scene.skipped + ' ' + (scene.skipped === 1 ? 'card' : 'cards') +
    ' skipped. Save will create a copy.');
}

async function recoverBoard(id) {
  if (busy) return false;
  busy = true;
  try {
    const result = await api.openRecovery(id);
    if (!result) return false;
    boardTabs.open(result);
    // A partial save cannot replace the original recovery snapshot.
    if (!result.scene.skipped) boardRecovery.restored(id);
    revision = ++revisionCounter;
    refreshDirty();
    if (!result.scene.skipped) toast('Recovery copy opened. Save it as a new board.');
    return true;
  } finally {
    busy = false;
  }
}

async function openVersionCopy(path, id, readOnly = false) {
  if (busy || path !== boardPath) return false;
  busy = true;
  try {
    const result = await api.restoreVersion(path, id);
    if (result.scene.skipped) {
      if (result.packageLease) api.releaseBoardMedia?.(result.packageLease);
      throw Error('Some cards could not be read. The current board is unchanged.');
    }
    boardTabs.open(result);
    restoredVersion = true;
    if (readOnly) setCanvasLock(true);
    else revision = ++revisionCounter;
    refreshDirty();
    toast(readOnly ? 'Version preview · Unlock to edit a separate copy.' : 'Previous version opened. Save it as a new board.');
    return true;
  } finally { busy = false; }
}

async function resolveSaveConflict(target) {
  const modal = element('save-conflict');
  element('conflict-reload').hidden = target !== boardPath || installingUpdate;
  modal.returnValue = 'cancel';
  const choice = new Promise(resolve => modal.addEventListener('close', () => resolve(modal.returnValue), { once: true }));
  modal.showModal();
  switch (await choice) {
    case 'copy': return save(true, true);
    case 'reload': await open(target, true); break;
  }
}

async function save(saveAs = false, copyOnly = false) {
  const snapshotRevision = revision;
  const savedItems = [...items];
  const message = 'Saving board…';
  toast(message, 0);
  let result;
  try {
    result = await api.saveBoard(boardPath, sceneSnapshot(), saveAs, diskRevision, copyOnly || restoredVersion, boardTabs.otherPaths());
  } finally {
    if (element('toast').textContent === message) element('toast').hidden = true;
  }
  if (!result) return;
  if (result.conflict) return resolveSaveConflict(result.filePath);
  // The legacy Electron bridge returns just the path.
  boardPath = result.filePath || result;
  diskRevision = result.diskRevision || null;
  restoredVersion = false;
  libraryPositions.saved(savedItems, items);
  savedRevision = snapshotRevision;
  if (revision === savedRevision) boardRecovery.saved();
  refreshDirty();
  if (result.historyWarning) toast('Board saved. Previous version unavailable. ' + result.historyWarning, 7500);
  else toast('Board saved');
}

function libraryBoardKey(path) {
  return String(path || '').replace(/^\\\\\?\\/, '').replaceAll('\\', '/').toLowerCase();
}

async function goToLibraryReference(entry) {
  if (busy) return false;
  busy = true;
  try {
    const disk = await api.locateLibraryReference?.(entry);
    if (libraryBoardKey(boardPath) !== libraryBoardKey(entry.board) && !await open(entry.board)) return false;
    if (disk && disk !== diskRevision) throw Error('The open tab is a different version of this board.');
    const item = items.find(item => libraryPositions.matches(item, entry.index));
    if (!item) throw new Error('This reference has changed. Refresh the library and try again.');
    libraryDialog.close();
    jumpToSearchResult({ item });
    return true;
  } finally { busy = false; }
}

async function addLibraryReference(entry) {
  if (canvasLocked) throw Error('Unlock the canvas to edit this board');
  if (busy) return false;
  busy = true;
  try {
    const item = await api.libraryReference(entry);
    if (!item) return false;
    addGroup([item]);
    toast('Reference added');
    return true;
  } finally { busy = false; }
}

function deleteSelection() {
  if (selectedSection) {
    organization.removeSection(selectedSection);
    return;
  }
  if (!selected.size && !selectedSections.size) return;
  const before = historyState();
  const removing = new Set([...selected].filter(item => !selectedSections.has(item.sectionId)));
  const layoutKeys = new Set([...removing].map(layoutKey).filter(Boolean));
  const layouts = layoutKeys.size ? snapshotAutoLayouts(layoutKeys) : [];
  if (selectedSections.size) organization.detachSections(selectedSections);
  let index = 0;
  for (const item of items) {
    if (removing.has(item)) {
      removeReference(item);
    } else {
      items[index] = item;
      item.node.style.zIndex = index++;
    }
  }
  items.length = index;
  for (const layout of layouts) {
    if (layout.members.some(item => !removing.has(item))) compactLayout(layout, removing);
  }
  setSelection([]);
  changed(before);
}

async function pasteReferences(point) {
  const input = await api.paste();
  if (!input) return;
  if (input.clipboardSvg) {
    const media = await importClipboardSvg(input.clipboardSvg);
    if (!media) throw new Error('The clipboard image could not be imported.');
    addGroup([media], point);
  } else if (input.pinterestLink) {
    if (!await importPinterestSection(input.pinterestLink, point)) {
      const media = await api.resolveLink(input.pinterestLink);
      if (media) addGroup([media], point);
    }
  } else if (input.items) {
    if (!input.items.length) return;
    const bounds = boundsOf(input.items);
    const visible = worldPoint({ x: 0, y: 0 });
    const far = worldPoint({ x: board.clientWidth, y: board.clientHeight });
    if (point || bounds.right < visible.x || bounds.left > far.x || bounds.bottom < visible.y || bounds.top > far.y) {
      const center = worldPoint(point || boardCenter());
      const dx = center.x - (bounds.left + bounds.right) / 2;
      const dy = center.y - (bounds.top + bounds.bottom) / 2;
      for (const item of input.items) {
        item.x += dx;
        item.y += dy;
      }
    }
    clipboardOffset = point ? 0 : clipboardOffset + 24;
    cloneGroup(input.items, clipboardOffset, new Set(input.items.map(layoutKey).filter(Boolean)));
  } else {
    clipboardOffset = 0;
    addGroup([input], point);
  }
}

async function importClipboardSvg(svg) {
  const image = new Image();
  const vector = new Blob([svg], { type: 'image/svg+xml' });
  const url = URL.createObjectURL(vector);
  try {
    image.src = url;
    await image.decode().catch(() => { throw new Error('This SVG could not be read. Try Copy as PNG.'); });
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height) throw new Error('This SVG has no visible dimensions. Try Copy as PNG.');
    if (isStaticClipboardSvg(svg)) return await api.importImage(vector, 'Pasted SVG.svg');
    const scale = Math.min(1, 8192 / Math.max(width, height), Math.sqrt(24_000_000 / (width * height)));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
    const blob = await encodeCanvas(canvas, 'png');
    return await api.importImage(blob, 'Pasted SVG.png');
  } finally {
    URL.revokeObjectURL(url);
  }
}

function isStaticClipboardSvg(svg) {
  const document = new DOMParser().parseFromString(svg, 'image/svg+xml');
  const namespace = 'http://www.w3.org/2000/svg';
  if (document.documentElement.localName !== 'svg' || document.documentElement.namespaceURI !== namespace ||
      document.doctype || document.createTreeWalker(document, NodeFilter.SHOW_PROCESSING_INSTRUCTION).nextNode()) return false;
  // Preserve self-contained art as a vector. Other SVGs stay isolated in the raster preview path.
  const elements = new Set([
    'svg', 'g', 'defs', 'title', 'desc', 'symbol', 'use', 'image', 'path', 'rect', 'circle', 'ellipse',
    'line', 'polyline', 'polygon', 'text', 'tspan', 'textPath', 'clipPath', 'mask', 'pattern',
    'linearGradient', 'radialGradient', 'stop', 'filter', 'feBlend', 'feColorMatrix', 'feComponentTransfer',
    'feComposite', 'feConvolveMatrix', 'feDiffuseLighting', 'feDisplacementMap', 'feDistantLight',
    'feDropShadow', 'feFlood', 'feFuncA', 'feFuncB', 'feFuncG', 'feFuncR', 'feGaussianBlur', 'feImage',
    'feMerge', 'feMergeNode', 'feMorphology', 'feOffset', 'fePointLight', 'feSpecularLighting',
    'feSpotLight', 'feTile', 'feTurbulence',
  ]);
  const localUrl = /^url\(\s*['"]?#[\w.:-]+['"]?\s*\)$/i;
  const embeddedImage = /^data:image\/(?:png|jpeg|gif|webp);base64,[\sA-Za-z0-9+/]+={0,2}$/i;
  for (const element of document.querySelectorAll('*')) {
    if (element.namespaceURI !== namespace || !elements.has(element.localName)) return false;
    for (const { localName, namespaceURI, value } of element.attributes) {
      if (namespaceURI === 'http://www.w3.org/2000/xmlns/') continue;
      if (/^(?:on|style$|base$)/i.test(localName) || value.includes('\\')) return false;
      if (/url\s*\(/i.test(value) && !localUrl.test(value.trim())) return false;
      if (/^(?:href|src)$/i.test(localName) && !/^#[\w.:-]+$/.test(value) &&
          !(['image', 'feImage'].includes(element.localName) && embeddedImage.test(value))) return false;
    }
  }
  return true;
}

function includeGroups(references) {
  const referenceSet = new Set(references);
  const ids = new Set([...referenceSet].map(selectionUnitKey).filter(Boolean));
  if (!ids.size) return referenceSet;
  return new Set(items.filter(item => !item.node.hidden && (referenceSet.has(item) || ids.has(selectionUnitKey(item)))));
}

function canGroup(references) {
  if (references.size < 2 || [...references].some(item => item.layoutId)) return false;
  const id = references.values().next().value.groupId;
  return !id || [...references].some(item => item.groupId !== id);
}

function groupSelection() {
  const members = includeGroups(selected);
  if (!canGroup(members)) return;
  const before = historyState();
  const id = crypto.randomUUID();
  members.forEach(item => { item.groupId = id; });
  setSelection(members);
  changed(before);
}

function ungroupSelection() {
  const loose = [...selected].filter(item => !item.layoutId);
  const ids = new Set(loose.map(item => item.groupId).filter(Boolean));
  if (!ids.size) return;
  const before = historyState();
  const members = new Set([...selected, ...includeGroups(loose)]);
  items.forEach(item => { if (!item.layoutId && ids.has(item.groupId)) item.groupId = undefined; });
  setSelection(members);
  changed(before);
}

function toggleSelected(group, base) {
  const next = new Set(base);
  const remove = [...group].every(item => next.has(item));
  for (const item of group) {
    if (remove) next.delete(item);
    else next.add(item);
  }
  return next;
}

function showMarquee(start, position) {
  const left = Math.min(start.x, position.x);
  const top = Math.min(start.y, position.y);
  const right = Math.max(start.x, position.x);
  const bottom = Math.max(start.y, position.y);
  Object.assign(marquee.style, { left: left + 'px', top: top + 'px', width: (right - left) + 'px', height: (bottom - top) + 'px' });
  marquee.hidden = false;
  return { left, top, right, bottom };
}

function updateMarquee(start, position, base) {
  const { left, top, right, bottom } = showMarquee(start, position);
  const min = worldPoint({ x: left, y: top });
  const max = worldPoint({ x: right, y: bottom });
  const next = new Set(base);
  const sections = new Set(gesture.additive ? gesture.baseSections : []);
  for (const { id, box, collapsed } of gesture.sectionBoxes) {
    const hit = collapsed
      ? box.x <= max.x && box.x + box.width >= min.x && box.y <= max.y && box.y + box.height >= min.y
      : box.x >= min.x && box.x + box.width <= max.x && box.y >= min.y && box.y + box.height <= max.y;
    if (hit) sections.add(id);
  }
  for (const item of items) {
    if (!item.node.hidden && (sections.has(item.sectionId) ||
      item.x <= max.x && item.x + item.width >= min.x && item.y <= max.y && item.y + item.height >= min.y)) {
      next.add(item);
    }
  }
  const expanded = includeGroups(next);
  if (sameSelection(selected, expanded) && sameSelection(selectedSections, sections)) return;
  setSelection(expanded, sections);
}

function dragPosition(item) {
  return { item, x: item.x, y: item.y, width: item.width, height: item.height,
    textSize: item.textSize, autoSize: item.autoSize, sectionScale: item.sectionScale, sectionId: item.sectionId };
}

function sectionDrag() {
  const loose = movableSelection([...selected].filter(item => !selectedSections.has(item.sectionId)));
  const positions = loose.map(dragPosition);
  const movedBoxes = [...loose];
  const sections = [];
  for (const id of selectedSections) {
    const members = organization.members(id, true);
    if (organization.sectionLocked(id) || members.some(item => item.locked)) continue;
    const box = organization.sectionBox(id);
    const display = organization.sectionDisplayBox(id);
    if (!display) continue;
    const collapsed = organization.isCollapsed(id);
    if (!collapsed) positions.push(...members.map(dragPosition));
    sections.push({ id, box, collapsed, deferred: collapsed ? members.map(dragPosition) : [] });
    movedBoxes.push(display);
  }
  return { sections, positions, movedBoxes };
}

function startDrawing(point) {
  const ratio = window.devicePixelRatio;
  const marker = tool === 'marker';
  const opacity = marker ? 0.38 : 1;
  const style = tool === 'shape' ? { ...shapeStyle, shape } : {
    stroke: inkColors[tool], width: inkWidths[tool], shape: null,
  };
  if (style.shape === 'line') Object.assign(style, { fill: null, outline: true });
  inkPreview.width = Math.max(1, Math.round(board.clientWidth * ratio));
  inkPreview.height = Math.max(1, Math.round(board.clientHeight * ratio));
  inkPreview.style.opacity = opacity;
  inkPreview.hidden = false;
  const context = inkPreview.getContext('2d');
  context.scale(ratio, ratio);
  const points = [[point.x, point.y]];
  if (tool !== 'shape') drawPath(context, points, { ...style, width: style.width * view.scale });
  return { context, points, opacity, style };
}

function shapePoints(kind, start, end) {
  if (kind === 'ellipse') {
    const rx = (end.x - start.x) / 2;
    const ry = (end.y - start.y) / 2;
    return Array.from({ length: 97 }, (_, step) => {
      const angle = step * Math.PI / 48;
      return [start.x + rx + rx * Math.cos(angle), start.y + ry + ry * Math.sin(angle)];
    });
  }
  if (kind === 'arrow') {
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const length = Math.min(19, Math.hypot(dx, dy) * 0.4);
    const angle = Math.atan2(dy, dx);
    const wing = offset => [end.x - length * Math.cos(angle + offset), end.y - length * Math.sin(angle + offset)];
    return [[start.x, start.y], [end.x, end.y], wing(-0.55), [end.x, end.y], wing(0.55)];
  }
  if (kind === 'line') return [[start.x, start.y], [end.x, end.y]];
  if (kind === 'diamond' || kind === 'triangle') {
    const left = Math.min(start.x, end.x), right = Math.max(start.x, end.x);
    const top = Math.min(start.y, end.y), bottom = Math.max(start.y, end.y);
    const midX = (left + right) / 2, midY = (top + bottom) / 2;
    return kind === 'diamond' ? [[midX, top], [right, midY], [midX, bottom], [left, midY], [midX, top]] :
      [[midX, top], [right, bottom], [left, bottom], [midX, top]];
  }
  return [[start.x, start.y], [end.x, start.y], [end.x, end.y], [start.x, end.y], [start.x, start.y]];
}

function drawingGeometry(points, { width, fill, outline, shape, cornerRadius }) {
  const visiblePoints = shape === 'arrow' && fill && points.length === 5 ? arrowSilhouette(points) : points;
  const bounds = boundsOf(visiblePoints.map(([x, y]) => ({ x, y, width: 0, height: 0 })));
  const padding = Math.ceil(width / 2) + 2;
  const x = bounds.left - padding;
  const y = bounds.top - padding;
  const boxWidth = bounds.right - bounds.left + padding * 2;
  const boxHeight = bounds.bottom - bounds.top + padding * 2;
  return { x, y, width: boxWidth, height: boxHeight, lineWidth: width / boxWidth, shape, fill, outline,
    cornerRadius: shape === 'rectangle' && Number.isFinite(cornerRadius) ? clamp(cornerRadius, 0, 4096) : undefined,
    points: points.map(([px, py]) => [(px - x) / boxWidth, (py - y) / boxHeight]),
  };
}

function finishDrawing(points, { style, opacity }) {
  const before = historyState();
  const projected = points.map(([x, y]) => {
    const point = worldPoint({ x, y });
    return [point.x, point.y];
  });
  const item = addItem({
    type: 'drawing', name: 'Drawing', stroke: style.stroke, opacity, ...drawingGeometry(projected, style),
  });
  organization.assignPosition(item);
  if (style.shape) {
    setTool('select');
    setSelection([item]);
  }
  changed(before);
}

function eraseBetween(start, end) {
  const a = worldPoint(start);
  const b = worldPoint(end);
  const radius = 8 / view.scale;
  const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / radius));
  const ctx = eraseContext ??= document.createElement('canvas').getContext('2d');
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item.node.hidden || !item.drawingPath || Math.max(a.x, b.x) < item.x - radius || Math.min(a.x, b.x) > item.x + item.width + radius ||
        Math.max(a.y, b.y) < item.y - radius || Math.min(a.y, b.y) > item.y + item.height + radius) continue;
    ctx.lineWidth = item.lineWidth * item.width + radius * 2;
    for (let step = 0; step <= steps; step++) {
      const x = a.x + (b.x - a.x) * step / steps - item.x;
      const y = a.y + (b.y - a.y) * step / steps - item.y;
      if ((item.fill && ctx.isPointInPath(item.drawingPath, x, y)) ||
          (item.outline !== false && ctx.isPointInStroke(item.drawingPath, x, y))) {
        removeReference(item);
        items.splice(index, 1);
        gesture.erased = true;
        break;
      }
    }
  }
  gesture.lastPoint = end;
}

board.addEventListener('pointerdown', event => {
  const sectionHandle = tool === 'select' ? event.target.closest('.section-handle, .section-edge, .section-cover') : null;
  const sectionId = sectionHandle?.dataset.section;
  const sectionEdge = sectionHandle?.dataset.sectionEdge;
  const control = event.target.closest('button, input, .document-contents, #loop-panel, .tool-shelf, .selection-style, [contenteditable], .audio-controls, .model-canvas.orbiting, .video-card-controls, .video-note-popover');
  if (control && !sectionId || ![0, 1].includes(event.button) || gesture || layoutGapDrag) return;
  cancelPendingAutoLayout();
  if (editingNote) finishNote();
  board.focus({ preventScroll: true });
  const point = screenPoint(event);
  const item = referenceAt(event.target, event);
  const individual = item && selectionUnitKey(item) && !event.shiftKey && (event.ctrlKey || event.metaKey);
  const additive = !individual && (event.shiftKey || event.ctrlKey || event.metaKey);
  const { corner, edge, selectionCorner } = event.target.dataset;
  const base = new Set(selected);
  const baseSections = selectedSections;
  const layoutChild = item?.layoutId && !additive && (individual || base.size === 1 && base.has(item)) &&
    items.some(card => card !== item && !card.node.hidden && layoutKey(card) === layoutKey(item));
  let kind;
  if (event.button === 0 && space && (event.ctrlKey || event.metaKey)) {
    kind = 'zoom-drag';
    board.classList.add('zooming');
  } else if (canvasLocked && event.button === 0 && !space && tool !== 'hand' && (item || sectionId)) {
    if (sectionId) organization.selectSection(sectionId);
    else setSelection(additive ? [...selected, item] : [item]);
    event.preventDefault();
    return;
  } else if (event.button === 1 || space || tool === 'hand' || canvasLocked && !additive) {
    kind = 'pan';
    board.classList.add('panning');
  } else if (tool === 'note') {
    setTool('select');
    editNote(item?.type === 'text' ? item : null, worldPoint(point));
    event.preventDefault();
    return;
  } else if (tool === 'pen' || tool === 'marker') {
    kind = 'ink';
  } else if (tool === 'shape') {
    kind = 'shape';
  } else if (tool === 'section') {
    kind = 'section-draw';
  } else if (tool === 'eraser') {
    kind = 'erase';
  } else if (sectionId) {
    if (sectionEdge || !selectedSections.has(sectionId)) {
      if (!sectionEdge && additive) {
        setSelection([...selected, ...organization.members(sectionId)], [...selectedSections, sectionId]);
      } else organization.selectSection(sectionId);
    }
    if (organization.sectionLocked(sectionId)) { event.preventDefault(); return; }
    kind = sectionEdge ? 'section-resize' : 'section-move';
  } else if (selectionCorner && selected.size > 1) {
    if ([...selected].some(isPositionLocked)) return;
    kind = 'resize-selection';
    if (selectedSection) setSelection(selected);
  } else if (item && (corner || edge) && selected.size === 1) {
    if (isPositionLocked(item)) return;
    kind = 'resize';
  } else if (item) {
    kind = 'move';
    const group = individual || layoutChild ? [item] : [...includeGroups([item])];
    if (individual || layoutChild || !group.every(member => selected.has(member))) {
      setSelection(additive ? [...selected, ...group] : group, additive ? selectedSections : []);
    } else if (selectedSection && !additive) setSelection(selected);
  } else {
    kind = 'marquee';
    if (!additive) setSelection([]);
  }
  const moving = kind === 'move' || kind === 'section-move';
  const sectionMove = moving && selectedSections.size && !(item && isPositionLocked(item)) && sectionDrag();
  const positions = sectionMove ? sectionMove.positions :
    (moving || kind === 'resize' || kind === 'resize-selection') && !(kind === 'move' && isPositionLocked(item))
      ? movableSelection([...selected]).map(dragPosition) : [];
  gesture = {
    kind, corner: selectionCorner || corner, edge, pointer: event.pointerId, start: point, item, additive, individual, base, baseSections, positions,
    sectionId, sectionEdge, sectionMove, sectionBox: sectionId && organization.sectionBox(sectionId),
    viewX: view.x, viewY: view.y, viewScale: view.scale, moved: false,
    before: ['move', 'resize', 'resize-selection', 'erase', 'section-move', 'section-resize'].includes(kind) ? historyState() : null,
  };
  renderLayoutGapHandles();
  if (kind === 'marquee') gesture.sectionBoxes = organization.sectionSelectionBoxes();
  if (moving) {
    const movedBoxes = sectionMove ? sectionMove.movedBoxes : positions;
    if (movedBoxes.length) {
      const sections = organization.sectionSelectionBoxes();
      if (!sectionMove) {
        gesture.sectionDropBoxes = sections;
        gesture.layoutChild = layoutChild;
        gesture.acceptsLayoutDrop = layoutChild || positions.every(({ item }) => !item.layoutId);
      }
      gesture.snapBounds = boundsOf(movedBoxes);
      gesture.candidates = snapCandidates(sections);
    } else gesture.before = null;
  }
  if (kind === 'resize-selection') {
    const { left, top, right, bottom } = boundsOf(positions);
    gesture.resizeBounds = { left, top, right, bottom };
    const minScale = positions.reduce((minimum, start) => Math.max(minimum, 1 / Math.min(start.width, start.height),
      start.item.type === 'text' ? noteMinimumScale(start, view.scale) : 0), 12 / (Math.max(right - left, bottom - top) * view.scale));
    gesture.minScale = Math.min(1, minScale);
    gesture.mediaSizes = new Map();
  }
  if (kind === 'section-resize') {
    gesture.sectionContents = boundsOf(organization.members(sectionId, true));
  }
  if (kind === 'ink' || kind === 'shape') Object.assign(gesture, startDrawing(point));
  if (kind === 'erase') eraseBetween(point, point);
  board.setPointerCapture(event.pointerId);
  event.preventDefault();
});

board.addEventListener('pointermove', event => {
  if (!gesture || gesture.pointer !== event.pointerId) return;
  const point = screenPoint(event);
  const dx = point.x - gesture.start.x;
  const dy = point.y - gesture.start.y;
  gesture.moved ||= Math.hypot(dx, dy) >= 3;
  if (gesture.kind === 'ink') {
    const lastPoint = gesture.points.at(-1);
    if (Math.hypot(point.x - lastPoint[0], point.y - lastPoint[1]) >= 1) {
      const nextPoint = [point.x, point.y];
      gesture.points.push(nextPoint);
      const style = gesture.style;
      drawPath(gesture.context, [lastPoint, nextPoint], { ...style, width: style.width * view.scale });
    }
  } else if (gesture.kind === 'erase') {
    eraseBetween(gesture.lastPoint, point);
  } else if (!gesture.moved) {
    return;
  } else if (gesture.kind === 'shape') {
    gesture.context.clearRect(0, 0, board.clientWidth, board.clientHeight);
    const style = gesture.style;
    drawPath(gesture.context, shapePoints(style.shape, gesture.start, point), {
      ...style, width: style.width * view.scale, cornerRadius: style.cornerRadius * view.scale,
    });
  } else if (gesture.kind === 'zoom-drag') {
    Object.assign(view, { x: gesture.viewX, y: gesture.viewY, scale: gesture.viewScale });
    zoom(gesture.viewScale * Math.exp(dx * .008), gesture.start);
  } else if (gesture.kind === 'pan') {
    view.x = gesture.viewX + dx;
    view.y = gesture.viewY + dy;
    renderView();
  } else if (gesture.kind === 'marquee') {
    updateMarquee(gesture.start, point, gesture.additive ? gesture.base : []);
  } else if (gesture.kind === 'section-draw') {
    showMarquee(gesture.start, point);
  } else if (gesture.kind === 'move' || gesture.kind === 'section-move') {
    if (gesture.acceptsLayoutDrop && !gesture.layouts) {
      gesture.layouts = snapshotAutoLayouts();
      if (gesture.layoutChild) gesture.sourceLayout = gesture.layouts.find(layout => layout.key === layoutKey(gesture.item));
    }
    if (gesture.snapBounds) moveSelection(dx / view.scale, dy / view.scale, event.altKey);
    if (gesture.sectionDropBoxes && gesture.moved) {
      const current = gesture;
      const position = worldPoint(point);
      const layoutDrop = autoLayoutDropTarget(current, position);
      current.sectionDropTarget = layoutDrop ? undefined : sectionForDrop(position, current.sectionDropBoxes);
      showAutoLayoutDrop(layoutDrop);
      if (!current.sectionDropFrame) current.sectionDropFrame = requestAnimationFrame(() => {
        current.sectionDropFrame = 0;
        previewSectionDrop(current.sectionDropTarget, current.positions.map(({ item }) => item));
      });
    }
  } else if (gesture.kind === 'section-resize') {
    const current = gesture;
    current.sectionDelta = [dx / view.scale, dy / view.scale];
    if (!current.sectionFrame) current.sectionFrame = requestAnimationFrame(() => {
      current.sectionFrame = 0;
      resizeSection(...current.sectionDelta);
    });
  } else if (gesture.kind === 'resize-selection') {
    resizeSelectedCards(dx / view.scale, dy / view.scale);
  } else {
    resizeReference(dx / view.scale, dy / view.scale);
  }
});

function restyleResizedCard(item) {
  if (item.type === 'drawing') paintDrawing(item);
  if (isVideo(item)) renderVideoNotes(item);
}

function sectionForDrop(point, sections) {
  let target;
  let smallest = Infinity;
  for (const { id, box } of sections) {
    const area = box.width * box.height;
    if (area > smallest || point.x < box.x || point.x > box.x + box.width || point.y < box.y || point.y > box.y + box.height) continue;
    target = id;
    smallest = area;
  }
  return target;
}

function planSectionDrop(id, cards) {
  if (!id || cards.every(item => item.sectionId === id)) return null;
  if (organization.sectionLocked(id)) return 'Unlock this section before adding references.';
  const box = organization.sectionExpandedBox(id);
  if (!box) return null;
  const { left, top, right, bottom } = boundsOf(cards);
  const group = { x: left, y: top, width: right - left, height: bottom - top };
  const incoming = new Set(cards);
  const residents = [];
  const neighbors = [];
  for (const item of items) {
    if (incoming.has(item)) continue;
    if (item.sectionId === id) residents.push(item);
    else neighbors.push(item);
  }
  const inside = nearestSectionPlacement(group, box, [...residents, ...neighbors.filter(item => boxesOverlap(item, box))]);
  if (inside) return { offset: { x: inside.x - left, y: inside.y - top } };

  for (const section of organization.getData().sections) {
    if (section.id === id) continue;
    const expanded = organization.sectionExpandedBox(section.id);
    if (expanded) neighbors.push(expanded);
    if (organization.isCollapsed(section.id)) {
      const preview = organization.sectionDisplayBox(section.id);
      if (preview) neighbors.push(preview);
    }
  }
  const growth = expandedSectionPlacement(group, box, residents, neighbors);
  if (!growth) return 'There’s no room in this section. Make space and try again.';
  return { offset: { x: growth.x - left, y: growth.y - top }, box: growth.box };
}

function previewSectionDrop(id, cards) {
  const plan = planSectionDrop(id, cards);
  const allowed = plan && typeof plan !== 'string';
  organization.showDropTarget(allowed ? id : undefined);
  sectionDropOutline.hidden = !allowed || !plan.box;
  if (sectionDropOutline.hidden) return;
  const { x, y, width, height } = plan.box;
  Object.assign(sectionDropOutline.style, { left: x + 'px', top: y + 'px', width: width + 'px', height: height + 'px' });
}

function dropReferencesIntoSection(id, cards) {
  const plan = planSectionDrop(id, cards);
  if (!plan || typeof plan === 'string') return plan;
  if (plan.box) organization.updateBox(id, plan.box);
  for (const item of cards) {
    if (item.sectionId !== id) item.sectionScale = undefined;
    item.sectionId = id;
    item.node.toggleAttribute('data-locked', isPositionLocked(item));
    moveReference(dragPosition(item), plan.offset);
  }
  for (const item of cards) organization.restoreItemVisibility(item);
  syncSectionMedia(cards);
  organization.invalidate();
  if (organization.isCollapsed(id)) organization.selectSection(id);
  else setSelection(cards);
  return true;
}

function keepAutoLayoutsTogether(cards) {
  const layouts = groupedReferences(cards.filter(card => card.layoutId), card => card.layoutId);
  for (const members of layouts) {
    if (members.every(card => card.sectionId === members[0].sectionId)) continue;
    for (const card of members) {
      card.sectionId = card.sectionScale = undefined;
      card.node.toggleAttribute('data-locked', isPositionLocked(card));
      organization.restoreItemVisibility(card);
    }
    organization.invalidate();
  }
}

function resizeSection(dx, dy) {
  const { sectionEdge: edge, sectionBox: box, sectionContents: content, viewScale } = gesture;
  const minWidth = Math.min(box.width, 32 / viewScale);
  const minHeight = Math.min(box.height, 32 / viewScale);
  let { x: left, y: top } = box;
  let right = left + box.width;
  let bottom = top + box.height;
  // Keep older boards with existing overflow from jumping when the edge is grabbed.
  if (edge === 'w') left = Math.min(left + dx, right - minWidth, Math.max(left, content.left));
  if (edge === 'e') right = Math.max(right + dx, left + minWidth, Math.min(right, content.right));
  if (edge === 'n') top = Math.min(top + dy, bottom - minHeight, Math.max(top, content.top));
  if (edge === 's') bottom = Math.max(bottom + dy, top + minHeight, Math.min(bottom, content.bottom));
  const next = { x: left, y: top, width: right - left, height: bottom - top };
  const previous = organization.sectionBox(gesture.sectionId);
  if (Object.keys(next).every(key => Math.abs(next[key] - previous[key]) < 1e-8)) return;
  gesture.sectionResized = Object.keys(next).some(key => Math.abs(next[key] - box[key]) >= 1e-8);
  organization.updateBox(gesture.sectionId, gesture.sectionResized ? next : box);
}

function resizeReference(dx, dy) {
  const { corner, edge } = gesture;
  const { item, x, y, width, height, textSize, autoSize, sectionScale } = gesture.positions[0];
  const left = edge === 'w' || corner?.endsWith('w');
  const top = edge === 'n' || corner?.startsWith('n');
  if (edge) {
    const size = noteTextSize({ width, textSize });
    const minWidth = Math.min(width, Math.max(noteMinimum.width / view.scale, size * 3));
    const minHeight = Math.min(height, Math.max(noteMinimum.height / view.scale, size * 2.85));
    item.width = edge === 'w' || edge === 'e' ? Math.max(minWidth, width + (left ? -dx : dx)) : width;
    item.height = edge === 'n' || edge === 's' ? Math.max(minHeight, height + (top ? -dy : dy)) : height;
    item.textSize = item.width === width ? textSize : size;
  } else {
    const directedX = left ? -dx : dx;
    const directedY = top ? -dy : dy;
    const minimum = item.type === 'text' ? noteMinimumScale({ width, height, textSize }, view.scale) : 12 / (width * view.scale);
    const factor = clamp(1 + (directedX * width + directedY * height) / (width ** 2 + height ** 2), Math.min(1, minimum), 100);
    item.width = width * factor;
    item.height = height * factor;
    if (textSize !== undefined) item.textSize = textSize * factor;
  }
  item.autoSize = item.width === width && item.height === height ? autoSize : false;
  item.sectionScale = item.width === width && item.height === height ? sectionScale : undefined;
  item.x = left ? x + width - item.width : x;
  item.y = top ? y + height - item.height : y;
  renderItem(item);
}

function resizeSelectedCards(dx, dy) {
  const { corner, positions, resizeBounds: { left, top, right, bottom }, minScale } = gesture;
  const west = corner.endsWith('w');
  const north = corner.startsWith('n');
  const width = right - left;
  const height = bottom - top;
  const anchorX = west ? right : left;
  const anchorY = north ? bottom : top;
  const factor = clamp(1 + ((west ? -dx : dx) * width + (north ? -dy : dy) * height) / (width ** 2 + height ** 2), minScale, 100);
  for (const start of positions) {
    const { item } = start;
    item.x = factor === 1 ? start.x : anchorX + (start.x - anchorX) * factor;
    item.y = factor === 1 ? start.y : anchorY + (start.y - anchorY) * factor;
    item.width = start.width * factor;
    item.height = start.height * factor;
    if (start.textSize !== undefined) item.textSize = start.textSize * factor;
    item.autoSize = factor === 1 ? start.autoSize : false;
    item.sectionScale = factor === 1 ? start.sectionScale : undefined;
    renderItem(item);
  }
}

function finishGesture(event) {
  if (!gesture || gesture.pointer !== event.pointerId) return;
  if (event.type === 'lostpointercapture' && (event.target !== board || board.hasPointerCapture(event.pointerId))) return;
  const completed = gesture;
  showAutoLayoutDrop();
  if (completed.sectionDropBoxes) {
    if (completed.sectionDropFrame) cancelAnimationFrame(completed.sectionDropFrame);
    organization.showDropTarget();
    sectionDropOutline.hidden = true;
  }
  if (completed.snapBounds && event.type === 'pointerup' && completed.moved) {
    const point = screenPoint(event);
    moveSelection((point.x - completed.start.x) / completed.viewScale, (point.y - completed.start.y) / completed.viewScale, event.altKey);
  }
  if (event.type === 'pointerup' && completed.moved) dragReleases.add(event);
  if (completed.kind === 'erase' && event.type === 'pointerup') eraseBetween(completed.lastPoint, screenPoint(event));
  if (completed.kind === 'section-resize') {
    if (completed.sectionFrame) cancelAnimationFrame(completed.sectionFrame);
    if (event.type === 'pointerup' && completed.moved) {
      const point = screenPoint(event);
      resizeSection((point.x - completed.start.x) / completed.viewScale, (point.y - completed.start.y) / completed.viewScale);
    } else if (completed.sectionResized) organization.updateBox(completed.sectionId, completed.sectionBox);
  }
  gesture = null;
  refreshLayoutGap();
  renderLayoutGapHandles();
  if (completed.snapBounds && completed.moved) positionSelectionStyle();
  board.classList.remove('panning', 'zooming');
  marquee.hidden = true;
  inkPreview.hidden = true;
  for (const guide of snapGuides.children) guide.hidden = true;
  if (completed.kind === 'ink' || completed.kind === 'shape') {
    if (event.type !== 'pointerup') return;
    const end = screenPoint(event);
    if (completed.kind === 'shape') {
      if (Math.hypot(end.x - completed.start.x, end.y - completed.start.y) >= 3) {
        finishDrawing(shapePoints(completed.style.shape, completed.start, end), completed);
      }
    } else {
      if (Math.hypot(end.x - completed.points.at(-1)[0], end.y - completed.points.at(-1)[1]) >= 1) completed.points.push([end.x, end.y]);
      finishDrawing(completed.points, completed);
    }
  } else if (completed.kind === 'section-draw') {
    if (event.type !== 'pointerup' || !completed.moved) return;
    const start = worldPoint(completed.start);
    const end = worldPoint(screenPoint(event));
    const width = Math.abs(end.x - start.x);
    const height = Math.abs(end.y - start.y);
    if (Math.min(width, height) * view.scale < 16) return;
    setTool('select');
    organization.createSection({ x: Math.min(start.x, end.x), y: Math.min(start.y, end.y), width, height });
  } else if (completed.kind === 'erase') {
    if (completed.erased) {
      items.forEach((item, index) => { item.node.style.zIndex = index; });
      changed(completed.before);
    }
  } else if (completed.kind === 'marquee') {
    if (event.type === 'pointerup' && completed.moved) {
      for (const item of selected) {
        if (!isVideo(item) || item.videoFailed || item.marqueePlayback) continue;
        item.marqueePlayback = true;
        setPlayback(item, true, { batch: true });
      }
    } else if (selected.size === 1) {
      syncVideoPlayback(selected.values().next().value);
    }
  } else if (completed.kind === 'move' && !completed.moved) {
    const group = completed.individual ? [completed.item] : includeGroups([completed.item]);
    if (!completed.additive || !selectedSections.has(completed.item.sectionId)) {
      setSelection(completed.additive ? toggleSelected(group, completed.base) : group, completed.additive ? completed.baseSections : []);
    }
  } else if (completed.kind === 'section-move' && !completed.moved) {
    const id = completed.sectionId;
    if (completed.additive && completed.baseSections.has(id)) {
      setSelection([...completed.base].filter(item => item.sectionId !== id), [...completed.baseSections].filter(section => section !== id));
    } else if (!completed.additive) organization.selectSection(id);
  } else if (completed.kind === 'resize-selection') {
    const resized = completed.positions.filter(({ item, width, height }) => item.width !== width || item.height !== height);
    for (const [item, { apply, width, height }] of completed.mediaSizes) apply(item, width, height);
    for (const { item } of resized) restyleResizedCard(item);
    if (resized.length) changed(completed.before);
  } else if (completed.kind === 'section-resize') {
    if (event.type === 'pointerup' && completed.moved && completed.sectionResized) changed(completed.before);
  } else if (completed.sectionMove) {
    finishSectionMove(completed, event.type === 'pointerup' && completed.moved);
  } else if (completed.moved && completed.before) {
    if (completed.kind === 'move') {
      const cards = completed.positions.map(({ item }) => item);
      const restore = () => {
        for (const position of completed.positions) {
          position.item.autoSize = position.autoSize;
          moveReference(position, { x: 0, y: 0 });
        }
        renderSelectionFrame();
      };
      if (event.type !== 'pointerup') { restore(); return; }
      const point = worldPoint(screenPoint(event));
      const layoutDrop = autoLayoutDropTarget(completed, point);
      if (layoutDrop) {
        const result = dropIntoAutoLayout(completed, layoutDrop);
        if (result === 'applied') changed(completed.before);
        else {
          restore();
          if (result === 'blocked') toast('This Auto layout has no room for the change.');
          if (result === 'loading') toast('Wait for the image preview to load before adding it to Auto layout.');
        }
        return;
      }
      const source = completed.sourceLayout;
      if (source && pointInAutoLayout(point, source)) { restore(); return; }
      const target = sectionForDrop(point, completed.sectionDropBoxes || []);
      const dropped = dropReferencesIntoSection(target, cards);
      if (typeof dropped === 'string') {
        restore();
        toast(dropped);
        return;
      }
      if (!dropped) for (const item of cards) {
        organization.assignPosition(item, { keepMembership: true });
        item.node.toggleAttribute('data-locked', isPositionLocked(item));
      }
      if (source) {
        completed.item.layoutId = completed.item.layoutGap = completed.item.groupId = undefined;
        compactLayout(source, new Set(cards), new Set());
      } else if (completed.individual && completed.item.sectionId !== completed.positions[0].sectionId) {
        completed.item.layoutId = completed.item.layoutGap = undefined;
      } else keepAutoLayoutsTogether(cards);
      renderSelectionFrame();
    }
    if (completed.kind === 'resize') {
      const { item, width, height } = completed.positions[0];
      if (item.width === width && item.height === height) return;
    }
    if (completed.kind === 'resize') restyleResizedCard(completed.item);
    changed(completed.before);
  }
}
for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) board.addEventListener(type, finishGesture);

board.addEventListener('wheel', event => {
  if (event.target.closest('#loop-panel, .tool-shelf, .selection-style, .model-canvas.orbiting, .model-actions, .video-card-controls, .video-note-popover')) return;
  if (!space && !event.ctrlKey && !event.metaKey && event.target.closest('.document-scroll')) return;
  event.preventDefault();
  if (gesture || cornerDrag || layoutGapDrag) return;
  const delta = event.deltaY * (event.deltaMode ? 14 : 1);
  zoom(view.scale * Math.exp(-delta * (event.ctrlKey ? 0.011 : 0.0018)), screenPoint(event));
}, { passive: false });

let lastClickItem;
let lastClickAt = 0;
let lastSection;
let lastSectionAt = 0;
let lastSectionSurface;
board.addEventListener('pointerup', event => {
  if (canvasLocked) return;
  if (dragReleases.has(event)) {
    lastClickItem = lastSection = null;
    return;
  }
  if (event.button !== 0 || tool !== 'select' || event.shiftKey || event.ctrlKey || event.metaKey) return;
  const target = document.elementFromPoint(event.clientX, event.clientY);
  const sectionControl = target?.closest('.section-handle, .section-cover');
  const section = sectionControl?.dataset.section;
  if (section) {
    const now = performance.now();
    if (lastSection === section && lastSectionSurface === sectionControl && now - lastSectionAt < 360) {
      if (sectionControl.classList.contains('section-cover')) organization.setCollapsed(section, false);
      else organization.editName(section);
    }
    lastSection = section;
    lastSectionSurface = sectionControl;
    lastSectionAt = now;
    return;
  }
  if (target?.closest('button, [contenteditable], .video-card-controls, .video-note-popover, .model-canvas.orbiting')) return;
  const item = referenceAt(target, event);
  if (!item || !selected.has(item)) return;
  if (lastClickItem === item && performance.now() - lastClickAt < 340) {
    if (selected.size !== 1) setSelection([item]);
    if (item.videoFailed) showVideoPreview(item);
    else if (isVideo(item)) openLoop(item);
    if ((item.type === 'text' || labelShape(item)) && !editingNote) editNote(item);
    lastClickAt = 0;
  } else {
    lastClickItem = item;
    lastClickAt = performance.now();
  }
});

function sourceMenuState(item) {
  return {
    'open-original': { hidden: !api.openWebsite || !originalReferenceLink(item) },
    'open-local': { hidden: !canOpenLocal(item) },
    'offline-reference': {
      hidden: !canSaveOfflinePreview(item),
      label: item?.offlinePreview ? 'Remove offline preview' : 'Save offline preview',
    },
    'save-original-reference': { hidden: !originalDownloadURL(item) },
  };
}

function selectionMenuEntries(sourceItem) {
  refreshIsolationLabel();
  const source = sourceItem && sourceMenuState(sourceItem);
  const entry = button => {
    const action = button.dataset.action;
    if (canvasLocked && !canUseWhenLocked(action)) return null;
    const scoped = source && Object.hasOwn(source, action) ? source[action] : null;
    if (scoped?.hidden ?? button.hidden) return null;
    const label = [...button.childNodes].filter(node => !node.matches?.('kbd')).map(node => node.textContent).join('').trim();
    return {
      action: scoped ? 'source:' + action : action,
      label: scoped?.label ?? label,
      shortcut: button.querySelector('kbd')?.textContent,
      enabled: !button.disabled,
    };
  };
  return [...selectionMenu.children].map(node => {
    if (node.tagName === 'DETAILS') {
      const items = [...node.querySelectorAll('button')].map(entry).filter(Boolean);
      return items.length ? { label: node.querySelector('summary span').textContent, items } : null;
    }
    return node.tagName === 'HR' ? { separator: true } : entry(node);
  }).filter(Boolean);
}

function openCanvasContext(x, y, forSelection, sourceItem) {
  if (canvasLocked && !forSelection) { run('commands'); return; }
  const position = { x, y };
  canvasContextSource = sourceItem;
  if (!forSelection) canvasContextPoint = worldPoint(screenPoint({ clientX: x, clientY: y }));
  api.menu(forSelection ? 'selection' : 'canvas', forSelection ? { ...position, entries: selectionMenuEntries(sourceItem) } : position)
    .catch(error => toast(String(error.message || error)));
}

board.addEventListener('contextmenu', event => {
  if (event.target.closest('#layout-gap-handles')) { event.preventDefault(); return; }
  if (suppressContextMenu || windowGesture?.moved) {
    suppressContextMenu = false;
    event.preventDefault();
    return;
  }
  const target = document.elementFromPoint(event.clientX, event.clientY) || event.target;
  if (target.closest('#loop-panel, [contenteditable], .model-canvas.orbiting, .model-actions, .video-card-controls, .video-note-popover, .tool-shelf, .selection-style')) return;
  const item = referenceAt(target, event);
  const section = target.closest('.section-handle, .section-edge, .section-cover, .section-toggle')?.dataset.section;
  if (section && !selectedSections.has(section)) organization.selectSection(section);
  else if (item && (selectedSection || !selected.has(item))) setSelection(includeGroups([item]));
  event.preventDefault();
  const box = !selectionFrame.hidden && !document.body.classList.contains('canvas-only') && selectionFrame.getBoundingClientRect();
  const inSelection = box && event.clientX >= box.left && event.clientX <= box.right &&
    event.clientY >= box.top && event.clientY <= box.bottom;
  openCanvasContext(event.clientX, event.clientY, Boolean(section || item || inSelection), selected.size > 1 || selectedSections.size ? item : null);
});
const isVideo = item => ['video', 'youtube', 'tiktok', 'webvideo'].includes(item?.type);
const rangeOf = item => item.loopPairs[item.activeLoopPair];
function sendPlayer(item, type, value) {
  playerOrigin.then(origin => {
    if (items.includes(item)) item.media.contentWindow?.postMessage({ source: 'frame-board', type, value }, origin);
  });
}

playerOrigin.then(origin => {
  window.addEventListener('message', event => {
    if (event.origin !== origin) return;
    const item = items.find(candidate => candidate.type === 'youtube' && candidate.media.contentWindow === event.source);
    if (!item || event.data?.source !== 'frame-youtube') return;
    const { type, code, time, duration } = event.data;
    if (type === 'ready') {
      applyRange(item);
      applySound(item);
      sendPlayer(item, 'play', item.playing);
    } else if (type === 'error') {
      const message = {
        2: 'Check the YouTube URL.', 5: 'YouTube could not play this video.',
        100: 'The video is private or unavailable.', 101: 'The owner has disabled embedding.',
        150: 'The owner has disabled embedding.', 153: 'YouTube rejected the embed configuration.',
        network: 'YouTube could not be reached.',
      };
      showMediaError(item, message[code] || item.name + ' playback failed.');
    } else if (type === 'blocked' || type === 'ended') {
      setPlayback(item, false);
    } else if (type === 'time') {
      const durationChanged = item.duration !== duration;
      item.duration = duration;
      item.time = time;
      if (durationChanged) videoNoteDurationChanged(item);
      refreshVideoCard(item);
      if (loopItem === item) {
        if (durationChanged) refreshLoop();
        else refreshPlayhead();
      }
    }
  });
}).catch(() => {});

const startField = element('loop-start');
const endField = element('loop-end');
const scrub = element('loop-scrub');
const minimumRange = 0.001;
noUiSlider.create(slider, {
  start: [0, 100], connect: true, step: 0.001, margin: minimumRange,
  range: { min: 0, max: 100 },
  format: { to: value => Number(value.toFixed(3)), from: Number },
  ariaFormat: { to: value => value.toFixed(1) + '%' },
  handleAttributes: [{ 'aria-label': 'Loop start' }, { 'aria-label': 'Loop end' }],
});
slider.noUiSlider.on('slide', (values, handle, numbers) => {
  if (!hasDuration(loopItem)) return;
  [startField.value, endField.value] = numbers.map(percent => timeLabel(loopItem.duration * percent / 100));
});
slider.noUiSlider.on('change', (values, handle, numbers) => updateRange(numbers, handle === 0));

function hasDuration(item) {
  return Number.isFinite(item?.duration) && item.duration > 0;
}

function timeLabel(seconds = 0, precision = 1) {
  const unitsPerSecond = 10 ** precision;
  const elapsed = Math.round(seconds * unitsPerSecond);
  const minutes = Math.floor(elapsed / (60 * unitsPerSecond));
  const second = String(Math.floor(elapsed / unitsPerSecond) % 60).padStart(2, '0');
  const fraction = String(elapsed % unitsPerSecond).padStart(precision, '0');
  return minutes + ':' + second + '.' + fraction;
}

function canCaptureFrame(item) {
  return Boolean(api.importImage && (item?.type === 'video' || usesVideoCanvas(item) && api.captureVideoCanvas));
}

function imageFilename(name, suffix, extension) {
  const stem = Array.from((name || 'Image').replace(/\.[a-z0-9]{1,6}$/i, '')
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')).slice(0, 80).join('').trim().replace(/[. ]+$/, '');
  const reserved = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem);
  return (stem ? (reserved ? '_' : '') + stem : 'Image') + suffix + '.' + extension;
}

function encodeImage(source, width, height, format, imageView) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (format === 'jpg') {
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
  }
  if (imageView) drawImageView(context, source, imageView, width, height);
  else context.drawImage(source, 0, 0);
  return encodeCanvas(canvas, format);
}

function encodeCanvas(canvas, format) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob && blob.size <= 128 * 1024 * 1024) resolve(blob);
      else reject(new Error('The image could not be encoded at this size.'));
    }, format === 'jpg' ? 'image/jpeg' : 'image/png', 0.98);
  });
}

function waitForVideoFrame(video, ready = () => !video.seeking && video.readyState >= 2 && video.videoWidth > 0) {
  if (ready()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const events = ['loadedmetadata', 'loadeddata', 'seeked', 'error'];
    const finish = error => {
      clearTimeout(timer);
      events.forEach(type => video.removeEventListener(type, check));
      if (error) reject(new Error(error));
      else resolve();
    };
    const check = () => {
      if (video.error) finish('The video source could not be loaded for capture.');
      else if (ready()) finish();
    };
    const timer = setTimeout(() => finish('Wait for the video frame to load.'), 4500);
    events.forEach(type => video.addEventListener(type, check));
    check();
  });
}

async function captureNativeFrame(item) {
  syncNativeVideoSource(item, true);
  const video = item.media;
  await waitForVideoFrame(video);
  const time = video.currentTime;
  const encode = source => encodeImage(source, source.videoWidth, source.videoHeight, 'png');
  try {
    return { time, blob: await encode(video) };
  } catch (error) {
    if (item.localVideo || error.name !== 'SecurityError') throw error;
  }
  // A direct web stream may allow CORS even when its inline player was loaded without it.
  const source = document.createElement('video');
  source.crossOrigin = 'anonymous';
  source.preload = 'auto';
  source.muted = true;
  source.src = item.src;
  try {
    await waitForVideoFrame(source, () => source.readyState >= 1);
    source.currentTime = time;
    await waitForVideoFrame(source);
    return { time, blob: await encode(source) };
  } catch {
    if (api.captureRemoteVideoFrame && /^https:\/\//i.test(item.src)) {
      const image = await api.captureRemoteVideoFrame(item.src, time);
      return { time, blob: new Blob([image], { type: 'image/png' }) };
    }
    throw new Error('This video host restricts frame capture. Add the original video file to capture a frame.');
  } finally {
    source.removeAttribute('src');
    source.load();
  }
}

async function selectionVideoFrame(item) {
  if (item.media instanceof HTMLVideoElement && !item.videoFailed) {
    const { blob } = await captureNativeFrame(item);
    return createImageBitmap(blob);
  }
  if (!item.canvasPlayerId || !api.captureVideoCanvas) return null;
  const bytes = await api.captureVideoCanvas(item.canvasPlayerId);
  return createImageBitmap(new Blob([bytes], { type: 'image/png' }));
}

function selectedOriginalPaths() {
  if (!api.dragOriginalFiles || !selected.size) return [];
  if ([...selected].some(item => !['image', 'video', 'model', 'audio', 'file'].includes(item.type) || item.node.querySelector('.error-panel'))) return [];
  const paths = [...selected].map(item => item.path);
  if (!paths.every(path => /^(?:[a-z]:[\\/]|\\\\)/i.test(path))) return [];
  return [...new Set(paths)];
}

function canCopyMediaImage(item) {
  return Boolean(api.copyImage && (item?.type === 'image' || canCaptureFrame(item)));
}

async function copyMediaImage(item) {
  if (!canCopyMediaImage(item)) return;
  let blob;
  if (isVideo(item)) {
    if (item.videoFailed) throw new Error('Load the video before copying a frame.');
    flushVideoCardSeek(item);
    blob = usesVideoCanvas(item) ?
      new Blob([await api.captureVideoCanvas(item.canvasPlayerId ?? 0)], { type: 'image/png' }) :
      (await captureNativeFrame(item)).blob;
  } else {
    const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const adjusted = hasAdjustments(item) ? await adjustedImageSource(item) : null;
    const source = adjusted || await exportCardSource(item, selectionVideoFrame, probe);
    if (!source) throw new Error('This image could not be read for copying.');
    blob = await encodeReferenceImage(source, item.imageView, 'png');
  }
  if (!items.includes(item)) return;
  await api.copyImage(blob);
  toast(isVideo(item) ? 'Video frame copied' : 'Image copied');
}

async function captureVideoFrame(item) {
  if (canvasLocked) return;
  if (!canCaptureFrame(item) || capturingFrame || item.videoFailed || busy) return;
  capturingFrame = true;
  item.videoCardSnapshot.disabled = true;
  if (loopItem === item) element('loop-snapshot').disabled = true;
  try {
    const timeAtClick = videoCardTime(item);
    flushVideoCardSeek(item);
    const { time, blob } = usesVideoCanvas(item) ? {
      time: timeAtClick,
      blob: new Blob([await api.captureVideoCanvas(item.canvasPlayerId ?? 0)], { type: 'image/png' }),
    } : await captureNativeFrame(item);
    if (!item.node.isConnected) return;
    const header = new DataView(await blob.slice(16, 24).arrayBuffer());
    const width = header.getUint32(0);
    const height = header.getUint32(4);
    const name = imageFilename(item.name, ' - ' + timeLabel(time, 3).replace(':', '-'), 'png');
    const media = await api.importImage(blob, name);
    if (!item.node.isConnected) return;
    if (!media) throw new Error('The captured frame could not be added to the board.');
    const before = historyState();
    const scale = Math.min(item.width / width, item.height / height, 1);
    const snapshot = addItem({ ...media, ...besideCard(item, width * scale, height * scale) });
    organization.assignPosition(snapshot);
    changed(before);
    toast(`Frame captured · ${width} × ${height}`);
  } catch (error) {
    toast(String(error.message || error));
  } finally {
    capturingFrame = false;
    item.videoCardSnapshot.disabled = item.videoFailed;
    if (loopItem) element('loop-snapshot').disabled = loopItem.videoFailed;
  }
}

function besideCard(item, width, height) {
  const gap = 14 / view.scale;
  let x = item.x + item.width + gap;
  for (const other of items.filter(other => other.y < item.y + height &&
    other.y + other.height > item.y).sort((a, b) => a.x - b.x)) {
    if (x < other.x + other.width && x + width > other.x) x = other.x + other.width + gap;
  }
  return { x, y: item.y, width, height };
}

async function exportImage(item, format, isCurrent) {
  if (hasAdjustments(item)) {
    const adjusted = await adjustedImageSource(item);
    if (adjusted) {
      const blob = await encodeReferenceImage(adjusted, item.imageView, format);
      if (blob.size > 128 * 1024 * 1024) throw new Error('The image is too large to export.');
      if (isCurrent()) return api.exportImage(blob, imageFilename(item.name, '', format));
      return;
    }
  }
  const src = new URL(item.src || item.offlinePreview, document.baseURI);
  const matching = format === 'png' ? /\.png$/i : /\.jpe?g$/i;
  let blob;
  if (!item.imageView && matching.test(src.pathname)) {
    const response = await fetch(src, { signal: AbortSignal.timeout(10000) }).catch(() => null);
    if (response?.ok) {
      const original = await response.blob();
      const signature = new Uint8Array(await original.slice(0, 8).arrayBuffer());
      const expected = format === 'png' ? [137, 80, 78, 71, 13, 10, 26, 10] : [255, 216, 255];
      if (expected.every((value, index) => value === signature[index])) blob = original;
    }
  }
  if (!blob) {
    let image = item.media;
    if (/^https?:$/.test(src.protocol) && src.hostname !== 'asset.localhost') {
      image = new Image();
      image.crossOrigin = 'anonymous';
      image.src = src.href;
    }
    try {
      await image.decode();
      blob = await encodeReferenceImage(image, item.imageView, format);
    } catch (error) {
      if (image === item.media) throw error;
      if (!item.offlinePreview || item.media.getAttribute('src') !== item.offlinePreview) {
        throw new Error('This image host restricts export. Add the original image file to export it.');
      }
      await item.media.decode();
      blob = await encodeReferenceImage(item.media, item.imageView, format);
    }
  }
  if (blob.size > 128 * 1024 * 1024) throw new Error('The image is too large to export.');
  if (isCurrent()) return api.exportImage(blob, imageFilename(item.name, '', format));
}

const imageExportForm = imageExportDialog.querySelector('form');
let imageExportTarget;

function openImageExport(item) {
  const submit = imageExportForm.querySelector('[type="submit"]');
  if (submit.disabled) return;
  imageExportTarget = item;
  imageExportForm.reset();
  element('image-export-error').hidden = true;
  imageExportDialog.showModal();
}

imageExportDialog.addEventListener('close', () => {
  if (!imageExportDialog.open) imageExportTarget = null;
});

imageExportForm.addEventListener('submit', async event => {
  event.preventDefault();
  const item = imageExportTarget;
  const submit = imageExportForm.querySelector('[type="submit"]');
  if (!item || submit.disabled) return;
  const format = imageExportForm.elements.namedItem('format').value;
  const errorLabel = element('image-export-error');
  const isCurrent = () => imageExportDialog.open && imageExportTarget === item && items.includes(item);
  submit.disabled = true;
  errorLabel.hidden = true;
  try {
    const path = await exportImage(item, format, isCurrent);
    if (path && isCurrent()) {
      imageExportDialog.close();
      toast('Image exported as ' + format.toUpperCase());
    }
  } catch (error) {
    if (!isCurrent()) return;
    errorLabel.textContent = String(error.message || error);
    errorLabel.hidden = false;
  } finally {
    submit.disabled = false;
  }
});

function encodeReferenceImage(source, imageView, format) {
  const naturalWidth = source.naturalWidth ?? source.width;
  const naturalHeight = source.naturalHeight ?? source.height;
  const { width, height } = imageViewGeometry(naturalWidth, naturalHeight, imageView);
  return encodeImage(source, Math.max(1, Math.round(width)), Math.max(1, Math.round(height)), format, imageView);
}

function updateImageView(item, next) {
  if (!items.includes(item) || !item.media.naturalWidth) return;
  const normalized = normalizeImageView(next);
  if (JSON.stringify(item.imageView) === JSON.stringify(normalized)) return;
  const before = historyState();
  const { naturalWidth, naturalHeight } = item.media;
  const previous = imageViewGeometry(naturalWidth, naturalHeight, item.imageView);
  const geometry = imageViewGeometry(naturalWidth, naturalHeight, normalized);
  const scale = Math.min(item.width / previous.width, item.height / previous.height);
  const width = Math.max(1, geometry.width * scale);
  const height = Math.max(1, geometry.height * scale);
  if (!isPositionLocked(item)) {
    item.x += (item.width - width) / 2;
    item.y += (item.height - height) / 2;
    item.width = width;
    item.height = height;
  }
  item.imageView = normalized;
  renderItem(item);
  changed(before);
}

async function editImageView(item, action) {
  if (item?.type !== 'image' || !items.includes(item)) return;
  if (!item.media.naturalWidth) {
    await item.media.decode().catch(() => {});
    if (!item.media.naturalWidth || !items.includes(item)) throw new Error('The image must load before it can be edited.');
  }
  const current = item.imageView;
  if (action === 'image-crop') openImageCrop(item);
  else if (action === 'image-reset') {
    if (!item.imageView && !item.adjustments) return;
    const before = historyState();
    delete item.adjustments;
    const { naturalWidth, naturalHeight } = item.media;
    const previous = imageViewGeometry(naturalWidth, naturalHeight, item.imageView);
    const geometry = imageViewGeometry(naturalWidth, naturalHeight, undefined);
    const scale = Math.min(item.width / previous.width, item.height / previous.height);
    const width = Math.max(1, geometry.width * scale);
    const height = Math.max(1, geometry.height * scale);
    if (!isPositionLocked(item)) {
      item.x += (item.width - width) / 2;
      item.y += (item.height - height) / 2;
      item.width = width;
      item.height = height;
    }
    item.imageView = undefined;
    renderItem(item);
    syncAdjustPanel();
    changed(before);
  }
  else if (action === 'image-rotate') updateImageView(item, { ...current, rotation: (current?.rotation || 0) + 90 });
  else if (action === 'image-flip-x') updateImageView(item, { ...current, flipX: !current?.flipX });
  else if (action === 'image-flip-y') updateImageView(item, { ...current, flipY: !current?.flipY });
}

function parseTime(input) {
  const parts = input.trim().replace(',', '.').split(':');
  if (!parts.length || parts.length > 3 || parts.some(part => !/^\d+(?:\.\d+)?$/.test(part))) return NaN;
  return parts.reduce((result, part) => result * 60 + Number(part), 0);
}

function setRangeValue(range, percent) {
  range.value = percent;
  range.style.setProperty('--value', percent);
}

function refreshPlayhead() {
  if (!hasDuration(loopItem)) return;
  const time = videoCardTime(loopItem);
  if (!scrub.matches(':active')) setRangeValue(scrub, clamp(time / loopItem.duration * 100, 0, 100));
  else scrub.style.setProperty('--value', scrub.value);
  element('loop-label').textContent = timeLabel(time);
  scrub.setAttribute('aria-valuetext', timeLabel(time));
}

function refreshPlay() {
  const button = element('loop-play');
  button.querySelector('span').textContent = loopItem?.playing ? 'Pause' : 'Play';
  setIcon(button.querySelector('i'), loopItem?.playing ? 'pause' : 'play');
}

function refreshLoop() {
  const item = loopItem;
  if (!item) return;
  const available = hasDuration(item);
  const camera = element('loop-snapshot');
  camera.hidden = !canCaptureFrame(item);
  camera.disabled = capturingFrame || item.videoFailed;
  element('loop-source').textContent = item.name;
  element('loop-duration').textContent = available ? 'Duration ' + timeLabel(item.duration) : 'Waiting for video';
  element('loop-label').textContent = '—';
  element('loop-toggle').setAttribute('aria-pressed', String(item.loopEnabled));
  if (available) slider.noUiSlider.enable();
  else slider.noUiSlider.disable();
  for (const control of [scrub, startField, endField, element('loop-add-note'), ...loopPanel.querySelectorAll('[data-action^="loop-set-"], [data-action="loop-replay"]')]) {
    control.disabled = !available;
  }
  const [start, end] = rangeOf(item).map(percent => available ? timeLabel(item.duration * percent / 100) : '');
  if (document.activeElement !== startField) startField.value = start;
  if (document.activeElement !== endField) endField.value = end;
  refreshPlayhead();
  refreshPlay();
}

function enforceVideoRange(item, currentTime) {
  const [start, end] = rangeOf(item);
  const media = item.media;
  if (!item.loopEnabled || !item.playing || !hasDuration(item) || media.seeking || (start === 0 && end === 100)) return;
  const left = item.duration * start / 100;
  const right = item.duration * end / 100;
  if (currentTime < left - 0.12 || currentTime >= right) media.currentTime = left;
}

function seekVideo(item, percent) {
  if (!hasDuration(item)) return;
  item.time = item.duration * percent / 100;
  if (!item.playing) item.pausedVideoTime = item.time;
  if (usesVideoCanvas(item)) controlVideoCanvas(item, 'seek', percent);
  else if (item.type === 'youtube') sendPlayer(item, 'seek', percent);
  else if (!item.media.hasAttribute('src') || item.resumeVideoAt !== undefined) item.resumeVideoAt = item.time;
  else item.media.currentTime = item.time;
  refreshVideoCard(item);
  if (loopItem === item) refreshPlayhead();
}

function videoCardTime(item) {
  if (Number.isFinite(item.videoCardSeek)) return item.duration * item.videoCardSeek / 100;
  return item.pausedVideoTime ?? item.time;
}

function refreshVisibleVideoTimeline(item) {
  if (item.videoHovered || item.videoControls?.contains(document.activeElement)) refreshVideoCard(item);
}

function refreshVideoCard(item) {
  if (!item.videoControls) return;
  const available = hasDuration(item);
  const time = videoCardTime(item);
  const position = available ? clamp(time / item.duration * 100, 0, 100) : 0;
  const name = item.playing ? 'Pause' : 'Play';
  if (item.videoCardPlay.title !== name) {
    item.videoCardPlay.title = name;
    item.videoCardPlay.setAttribute('aria-label', name + ' video');
    setIcon(item.videoCardPlay.firstElementChild, name.toLowerCase());
  }
  setRangeValue(item.videoCardScrub, position);
  const label = available ? timeLabel(time) + ' / ' + timeLabel(item.duration) : '';
  if (item.videoCardTime.textContent !== label) {
    item.videoCardTime.textContent = label;
    item.videoCardScrub.setAttribute('aria-valuetext', label);
  }
  item.videoCardTime.hidden = !available;
  item.videoCardScrub.disabled = !available || item.videoFailed;
  item.videoCardNote.disabled = !available || item.videoFailed;
  item.videoCardPlay.disabled = item.videoFailed;
}

function selectVideoForControl(item) {
  if (tool !== 'select') setTool('select');
  if (!batchVideoSelected(item) && (selected.size !== 1 || !selected.has(item))) {
    setSelection([item]);
  }
}

function flushVideoCardSeek(item) {
  clearTimeout(item.videoCardSeekTimer);
  item.videoCardSeekTimer = null;
  if (!Number.isFinite(item.videoCardSeek)) return;
  const percent = item.videoCardSeek;
  delete item.videoCardSeek;
  if (item.node.isConnected && !item.videoFailed) seekVideo(item, percent);
}

function mountVideoControls(item, overlay) {
  const controls = document.createElement('div');
  controls.addEventListener('focusin', () => refreshVideoCard(item));
  controls.className = 'video-card-controls';
  controls.setAttribute('role', 'group');
  controls.setAttribute('aria-label', 'Video playback');
  const button = (label, iconName, action) => {
    const control = document.createElement('button');
    control.type = 'button';
    control.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost video-card-button';
    control.title = label;
    control.setAttribute('aria-label', label);
    const icon = document.createElement('i');
    setIcon(icon, iconName);
    control.append(icon);
    control.addEventListener('click', action);
    return control;
  };
  item.videoCardPlay = button('Play video', 'play', () => {
    const playing = !item.playing;
    selectVideoForControl(item);
    setPlayback(item, playing);
  });
  item.videoCardNote = button('Add note at playhead', 'video-note', () => {
    selectVideoForControl(item);
    showVideoNoteEditor(item);
  });
  item.videoCardNote.classList.add('video-card-note');
  if (canCaptureFrame(item)) {
    item.videoCardSnapshot = button('Capture frame', 'snapshot', () => captureVideoFrame(item));
    item.videoCardSnapshot.classList.add('video-card-snapshot');
  }
  const timeline = document.createElement('div');
  timeline.className = 'video-card-timeline';
  const scrub = document.createElement('input');
  scrub.className = 'ui-range media-range video-card-scrub';
  scrub.type = 'range';
  scrub.min = '0';
  scrub.max = '100';
  scrub.step = '0.01';
  scrub.setAttribute('aria-label', 'Video timeline');
  const output = document.createElement('output');
  output.className = 'video-card-time timecode';
  const beginScrub = () => {
    setPlayback(item, false);
    selectVideoForControl(item);
    item.videoNotePopover.hidden = true;
  };
  scrub.addEventListener('pointerdown', beginScrub);
  scrub.addEventListener('input', () => {
    const percent = Number(scrub.value);
    beginScrub();
    item.videoCardSeek = percent;
    refreshVideoCard(item);
    item.videoCardSeekTimer ||= setTimeout(() => flushVideoCardSeek(item), 48);
  });
  scrub.addEventListener('change', () => flushVideoCardSeek(item));
  item.videoCardScrub = scrub;
  item.videoCardTime = output;
  timeline.append(scrub, item.videoNoteTrack, output);
  controls.append(item.videoCardPlay, timeline, item.videoCardNote);
  if (item.videoCardSnapshot) controls.append(item.videoCardSnapshot);
  item.videoControls = controls;
  overlay.append(controls);
  item.node.append(item.videoNotePopover);
  refreshVideoCard(item);
}

function mountVideoNotes(item, entries, overlay) {
  item.videoNotes = Array.isArray(entries) ? entries.flatMap(note => {
    if (!Number.isFinite(note?.time) || note.time < 0 || typeof note.text !== 'string' || !note.text.trim()) return [];
    return [{ id: typeof note.id === 'string' ? note.id : crypto.randomUUID(), time: note.time, text: note.text.slice(0, 1000) }];
  }).sort((a, b) => a.time - b.time) : [];
  item.videoNoteTrack = document.createElement('div');
  item.videoNoteTrack.className = 'video-note-track';
  item.videoNoteTrack.setAttribute('role', 'group');
  item.videoNoteTrack.setAttribute('aria-label', 'Video notes');
  item.videoNotePopover = document.createElement('div');
  item.videoNotePopover.className = 'ui-popup video-note-popover';
  item.videoNotePopover.hidden = true;
  mountVideoControls(item, overlay);
  renderVideoNotes(item);
}

function renderVideoNotes(item) {
  const track = item.videoNoteTrack;
  track.replaceChildren();
  const duration = hasDuration(item) ? item.duration : Math.max(1, item.videoNotes.at(-1)?.time ?? 0);
  const groups = [];
  const minSpacing = 25 / Math.max(item.width - (item.videoCardSnapshot ? 122 : 90), 1);
  for (const note of item.videoNotes) {
    const position = clamp(note.time / duration, 0, 1);
    const previous = groups.at(-1);
    if (previous && position - previous.position < minSpacing) previous.notes.push(note);
    else groups.push({ position, notes: [note] });
  }
  for (const group of groups) {
    const marker = document.createElement('button');
    marker.type = 'button';
    marker.className = 'video-note-marker';
    marker.style.left = group.position * 100 + '%';
    marker.title = group.notes.length === 1 ? timeLabel(group.notes[0].time) + ' · ' + group.notes[0].text.slice(0, 150) :
      group.notes.length + ' notes near ' + timeLabel(group.notes[0].time);
    marker.setAttribute('aria-label', marker.title);
    if (group.notes.length > 1) marker.textContent = group.notes.length;
    else {
      const icon = document.createElement('i');
      setIcon(icon, 'timeline-note');
      icon.firstElementChild.classList.add('ui-icon--sm');
      marker.append(icon);
    }
    marker.addEventListener('click', () => openVideoNotes(item, group.notes));
    marker.addEventListener('contextmenu', event => {
      event.preventDefault();
      event.stopPropagation();
      openVideoNoteMenu(item, group.notes, marker, event);
    });
    track.append(marker);
  }
}

function openVideoNoteMenu(item, notes, marker, event) {
  if (canvasLocked) return;
  const bounds = marker.getBoundingClientRect();
  const x = event.button === 2 ? event.clientX : bounds.left;
  const y = event.button === 2 ? event.clientY : bounds.bottom;
  const place = () => {
    const gap = 8;
    const { width, height } = videoNoteMenu.getBoundingClientRect();
    videoNoteMenu.style.left = clamp(x, gap, innerWidth - width - gap) + 'px';
    videoNoteMenu.style.top = clamp(y, gap, innerHeight - height - gap) + 'px';
  };
  const option = (label, choose, icon, danger = false) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-menu-item';
    button.classList.toggle('ui-menu-item--danger', danger);
    if (icon) {
      const symbol = document.createElement('i');
      setIcon(symbol, icon);
      button.append(symbol);
    }
    button.append(label);
    button.addEventListener('click', choose);
    return button;
  };
  const select = edit => {
    const act = note => {
      videoNoteMenu.hidePopover();
      if (!item.node.isConnected || !item.videoNotes.includes(note)) return;
      if (edit) showVideoNoteEditor(item, note);
      else updateVideoNotes(item, item.videoNotes.filter(entry => entry !== note));
    };
    if (notes.length === 1) {
      act(notes[0]);
    } else {
      videoNoteMenu.replaceChildren(...notes.map(note =>
        option(timeLabel(note.time, 3) + ' · ' + note.text.slice(0, 75), () => act(note))));
      place();
      videoNoteMenu.firstElementChild?.focus({ preventScroll: true });
    }
  };
  if (videoNoteMenu.matches(':popover-open')) videoNoteMenu.hidePopover();
  videoNoteMenu.replaceChildren(option('Edit note', () => select(true), 'pen'),
    option('Delete note', () => select(false), 'trash', true));
  videoNoteMenu.showPopover({ source: marker });
  place();
  videoNoteMenu.firstElementChild.focus({ preventScroll: true });
}

videoNoteMenu.addEventListener('toggle', () => {
  if (!videoNoteMenu.matches(':popover-open')) videoNoteMenu.replaceChildren();
});

function videoNoteDurationChanged(item) {
  renderVideoNotes(item);
  refreshVideoCard(item);
  if (Number.isFinite(item.pendingNoteTime) && hasDuration(item)) {
    seekVideo(item, Math.min(100, item.pendingNoteTime / item.duration * 100));
    delete item.pendingNoteTime;
  }
}

function openVideoNotes(item, notes) {
  setPlayback(item, false);
  setTool('select');
  setSelection([item]);
  const popover = item.videoNotePopover;
  popover.replaceChildren();
  const header = document.createElement('div');
  header.className = 'video-note-row';
  const title = document.createElement('strong');
  title.classList.toggle('timecode', notes.length === 1);
  title.textContent = notes.length === 1 ? timeLabel(notes[0].time) : notes.length + ' notes';
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost';
  close.setAttribute('aria-label', 'Close note');
  const icon = document.createElement('i');
  setIcon(icon, 'close');
  close.append(icon);
  close.addEventListener('click', () => { popover.hidden = true; });
  header.append(title, close);
  popover.append(header);
  if (notes.length === 1) {
    const note = notes[0];
    item.pendingNoteTime = note.time;
    if (hasDuration(item)) {
      seekVideo(item, Math.min(100, note.time / item.duration * 100));
      delete item.pendingNoteTime;
    }
    const content = document.createElement('p');
    content.textContent = note.text;
    const edit = document.createElement('button');
    edit.type = 'button';
    edit.className = 'ui-btn ui-btn--sm ui-btn--ghost';
    edit.textContent = 'Edit note';
    edit.addEventListener('click', () => showVideoNoteEditor(item, note));
    popover.append(content, edit);
  } else {
    for (const note of notes) {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'ui-menu-item';
      option.textContent = timeLabel(note.time) + ' · ' + note.text.slice(0, 80);
      option.addEventListener('click', () => openVideoNotes(item, [note]));
      popover.append(option);
    }
  }
  popover.hidden = false;
  positionVideoNote(item);
}

function positionVideoNote(item) {
  const popover = item.videoNotePopover;
  if (!popover || popover.hidden) return;
  const tile = item.node.getBoundingClientRect();
  const viewport = board.getBoundingClientRect();
  const above = tile.top - viewport.top - 8;
  const below = viewport.bottom - tile.bottom - 8;
  popover.style.maxHeight = '';
  const height = popover.offsetHeight * view.scale;
  if (Math.max(above, below) < Math.min(height, 108 * view.scale)) {
    popover.dataset.side = 'inside';
  } else {
    const top = below < height && above > below;
    popover.dataset.side = top ? 'top' : 'bottom';
    if (height > (top ? above : below)) popover.style.maxHeight = (top ? above : below) / view.scale + 'px';
  }
}

function applyRange(item) {
  const range = { range: rangeOf(item), enabled: item.loopEnabled };
  if (usesVideoCanvas(item)) {
    controlVideoCanvas(item, 'loop', range);
  } else if (item.type === 'youtube') {
    sendPlayer(item, 'loop', range);
  } else {
    item.media.loop = item.loopEnabled;
    item.watchVideoRange?.();
  }
}

function updateRange(range, seekToStart = false) {
  if (!loopItem) return;
  const current = rangeOf(loopItem);
  const changedRange = Math.abs(current[0] - range[0]) > 0.0001 || Math.abs(current[1] - range[1]) > 0.0001;
  if (changedRange) {
    const before = historyState();
    // History and duplicates share previous ranges. Replace the array when editing.
    loopItem.loopPairs = loopItem.loopPairs.with(loopItem.activeLoopPair, range);
    applyRange(loopItem);
    if (seekToStart) seekVideo(loopItem, range[0]);
    changed(before);
  }
  slider.noUiSlider.set(rangeOf(loopItem));
  refreshLoop();
}

function setLoopPoint(index, seconds) {
  if (!hasDuration(loopItem)) return;
  const [start, end] = rangeOf(loopItem);
  const percent = clamp(seconds / loopItem.duration * 100, 0, 100);
  const range = index === 0 ? [percent, end] : [start, percent];
  if (!Number.isFinite(seconds) || range[1] - range[0] < minimumRange) {
    toast('Enter a time between 0 and the video duration, with start before end.');
    [startField.value, endField.value] = rangeOf(loopItem).map(value => timeLabel(loopItem.duration * value / 100));
    return;
  }
  updateRange(range, index === 0);
}

for (const [index, field] of [startField, endField].entries()) {
  field.addEventListener('change', () => setLoopPoint(index, parseTime(field.value)));
  field.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      field.blur();
    }
  });
}

scrub.addEventListener('input', () => {
  if (!hasDuration(loopItem)) return;
  const target = Number(scrub.value);
  setPlayback(loopItem, false);
  seekVideo(loopItem, target);
});

function openLoop(item) {
  if (canvasLocked) return;
  if (!isVideo(item)) return;
  loopItem?.node.removeAttribute('data-loop-editing');
  loopItem = item;
  item.node.setAttribute('data-loop-editing', '');
  item.videoNotePopover.hidden = true;
  syncVideoPlayback(item);
  loopPanel.hidden = false;
  slider.noUiSlider.set(rangeOf(item));
  refreshLoop();
  element('loop-play').focus({ preventScroll: true });
}

function closeLoop() {
  const item = loopItem;
  const restoreFocus = loopPanel.contains(document.activeElement);
  loopItem = null;
  loopPanel.hidden = true;
  if (item) {
    item.node.removeAttribute('data-loop-editing');
    syncVideoPlayback(item);
  }
  if (restoreFocus) {
    const trigger = element('open-loop');
    (selected.size === 1 && selected.has(item) && trigger.getClientRects().length ? trigger : board).focus({ preventScroll: true });
  }
}

function setPlayback(item, playing, { batch = false } = {}) {
  if (!isVideo(item) || item.videoFailed) return;
  if (playing) {
    if (batchVideoSelected(item) && !batch) item.marqueeBatchReady = true;
    flushVideoCardSeek(item);
    if (Number.isFinite(item.pausedVideoTime)) item.time = item.pausedVideoTime;
    delete item.pausedVideoTime;
  }
  item.videoPaused = !playing;
  syncVideoPlayback(item);
}

function syncVideoPlayback(item) {
  if (!isVideo(item) || item.videoFailed || !item.node.isConnected) return;
  const visible = item.videoVisible && !item.node.hidden && !document.hidden;
  const singleSelected = gesture?.kind !== 'marquee' && selected.size === 1 && selected.has(item);
  const focused = visible && (singleSelected || item.videoHovered && item.videoHoverReady);
  const wantsMarquee = visible && batchVideoSelected(item) && !item.videoPaused;
  if (!wantsMarquee) {
    item.marqueeBatchReady = false;
  } else if (focused || item.playing) {
    item.marqueeBatchReady = true;
  }
  if (wantsMarquee && !item.marqueeBatchReady) {
    marqueeVideoQueue.add(item);
    scheduleMarqueeVideos();
  } else {
    cancelMarqueeVideo(item);
  }
  const active = focused || wantsMarquee && item.marqueeBatchReady;
  if (usesVideoCanvas(item)) {
    const wantsIdle = visible && !active &&
      !conserveVideo && (!wantsMarquee && !item.videoHovered || idleVideoSlots.has(item)) && needsIdleWebVideo(item);
    if (!wantsIdle) cancelIdlePreview(item);
    if (active) releaseIdleSlot(item);
    const showIdle = wantsIdle && idleVideoSlots.has(item);
    setWebVideoVisibility(item, active || showIdle, active, active && !item.videoPaused);
    updateWebVideoPreview(item);
    if (wantsIdle && !showIdle) {
      idleVideoQueue.add(item);
      scheduleIdlePreviews();
    }
  } else if (item.type === 'video') {
    syncNativeVideoSource(item, visible);
  }
  const playing = active && !item.videoPaused && item.resumeVideoAt === undefined;
  if (item.playing === playing) return;
  item.playing = playing;
  if (usesVideoCanvas(item)) updateVideoLoadingCue(item, playing);
  item.watchVideoRange?.();
  refreshVideoCard(item);
  if (playing && hasDuration(item)) {
    const [start, end] = item.loopEnabled ? rangeOf(item) : [0, 100];
    const percent = item.time / item.duration * 100;
    if (percent < start || percent >= end) seekVideo(item, start);
  }
  if (usesVideoCanvas(item)) {
    controlVideoCanvas(item, 'play', item.playing);
  } else if (item.type === 'youtube') {
    sendPlayer(item, 'play', item.playing);
  } else if (item.playing) {
    item.media.play().catch(error => {
      if (error.name !== 'AbortError' && item.playing) setPlayback(item, false);
    });
  } else {
    item.media.pause();
  }
  if (loopItem === item) refreshPlay();
}

let linkRequest = 0;
let linkReplacement;
let linkInsertionPoint;
function showLinkEditor(replace, point) {
  linkRequest++;
  linkReplacement = replace;
  linkInsertionPoint = point;
  element('editor-title').textContent = replace ? 'Replace with link' : 'Add a link';
  element('editor-submit').textContent = replace ? 'Replace card' : 'Add to board';
  element('editor-submit').disabled = false;
  element('link-value').value = '';
  element('link-kind').value = '';
  element('link-kind').closest('label').hidden = !api.openWebsite;
  element('editor-error').hidden = true;
  const notes = Boolean(replace?.videoNotes?.length);
  const loop = isVideo(replace) && (!replace.loopEnabled || replace.loopPairs.length > 1 ||
    replace.loopPairs.some(([start, end]) => start !== 0 || end !== 100));
  element('replace-video-options').hidden = !notes && !loop;
  for (const [input, available] of [[element('replace-keep-notes'), notes], [element('replace-keep-loop'), loop]]) {
    input.closest('label').hidden = !available;
    input.checked = false;
  }
  dialog.showModal();
  element('link-value').focus();
}

const updatesDialog = element('updates-dialog');
const updateToken = element('updates-token');
const updatesAction = element('updates-action');
const githubReleases = 'https://github.com/youngmin2k/Frame/releases';
let offeredUpdate;
let installedRelease;
let updateCheck = 0;
let installingUpdate = false;

async function openUpdates() {
  if (!api.checkUpdate || updatesDialog.open) return;
  updatesDialog.showModal();
  await checkForUpdates();
}

function showUpdateNotes(release) {
  const section = element('updates-notes');
  const groups = release?.history?.length ? release.history : release?.notes?.length ? [release] : [];
  const grouped = groups.length > 1;
  section.hidden = !groups.length;
  element('updates-notes-title').textContent = !groups.length ? '' :
    grouped ? "What’s new since " + release.previous : "What’s new in " + groups[0].version;
  const list = element('updates-note-list');
  list.replaceChildren(...groups.map(group => {
    const notes = document.createElement('ul');
    for (const note of group.notes) {
      const item = document.createElement('li');
      item.textContent = note;
      notes.append(item);
    }
    if (!grouped) return notes;
    const block = document.createElement('div');
    const version = document.createElement('h4');
    version.textContent = 'Frame ' + group.version;
    block.append(version, notes);
    return block;
  }));
  list.scrollTop = 0;
}

async function checkForUpdates() {
  const check = ++updateCheck;
  offeredUpdate = null;
  showUpdateNotes(installedRelease);
  if (!installedRelease && api.installedRelease) {
    void api.installedRelease().then(release => {
      installedRelease = release;
      if (!updatesDialog.open || check !== updateCheck || offeredUpdate) return;
      element('updates-version').textContent = 'Installed version ' + release.version;
      element('updates-version').hidden = false;
      showUpdateNotes(release);
    }).catch(() => {});
  }
  updatesAction.disabled = true;
  updatesAction.textContent = 'Check again';
  element('updates-progress').hidden = false;
  element('updates-status').textContent = 'Checking GitHub…';
  try {
    const result = await api.checkUpdate(updateToken.value.trim());
    if (!updatesDialog.open || check !== updateCheck) return;
    element('updates-version').textContent = 'Installed version ' + result.current;
    element('updates-version').hidden = false;
    element('updates-auth').hidden = result.status !== 'sign-in';
    offeredUpdate = result.update;
    if (offeredUpdate) {
      showUpdateNotes(offeredUpdate);
      element('updates-status').textContent = 'Frame ' + offeredUpdate.version + ' is available · ' + fileSize(offeredUpdate.bytes);
      updatesAction.textContent = 'Update and restart';
    } else if (result.status === 'sign-in') {
      element('updates-status').textContent = 'The update file is unavailable. Open GitHub releases to download Frame directly.';
    } else {
      element('updates-status').textContent = 'Frame is up to date.';
    }
  } catch (error) {
    if (updatesDialog.open && check === updateCheck) element('updates-status').textContent = error.message || String(error);
  } finally {
    if (check === updateCheck) {
      updatesAction.disabled = false;
      element('updates-progress').hidden = true;
    }
  }
}

element('updates-releases').addEventListener('click', () => {
  const version = offeredUpdate?.version;
  const page = version ? githubReleases + '/tag/v' + encodeURIComponent(version) : githubReleases;
  api.openWebsite(page).catch(error => toast(String(error)));
});
updatesDialog.addEventListener('cancel', event => { if (installingUpdate) event.preventDefault(); });
updatesDialog.addEventListener('close', () => { updateCheck++; updateToken.value = ''; });
element('updates-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (updatesAction.disabled) return;
  if (!offeredUpdate) { await checkForUpdates(); return; }
  installingUpdate = true;
  updatesAction.disabled = true;
  element('updates-close').disabled = true;
  element('updates-progress').hidden = false;
  try {
    if (boardTabs.anyOtherDirty()) throw Error('Save changes in your other tabs before updating Frame.');
    if (revision !== savedRevision) {
      element('updates-status').textContent = 'Save your board to continue.';
      await save();
      if (revision !== savedRevision) return;
      await api.markDirty(false);
    }
    element('updates-status').textContent = 'Downloading and verifying Frame ' + offeredUpdate.version + '…';
    await api.installUpdate(offeredUpdate.version, updateToken.value.trim(), boardPath);
    element('updates-status').textContent = 'Restarting Frame…';
  } catch (error) {
    element('updates-status').textContent = error.message || String(error);
  } finally {
    installingUpdate = false;
    updatesAction.disabled = false;
    element('updates-close').disabled = false;
    element('updates-progress').hidden = true;
  }
});

async function palettePixels(item) {
  await item.media.decode();
  const canvas = document.createElement('canvas');
  const scale = Math.min(1, 192 / Math.max(item.media.naturalWidth, item.media.naturalHeight));
  canvas.width = Math.max(1, Math.round(item.media.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(item.media.naturalHeight * scale));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const sample = source => {
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    return context.getImageData(0, 0, canvas.width, canvas.height).data;
  };
  if (!/^https?:\/\//i.test(item.path)) return sample(item.media);
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.src = item.src;
  try {
    await image.decode();
    return sample(image);
  } catch {
    throw new Error('This image host restricts color sampling. Add the image file to extract its palette.');
  }
}

function paletteLab(color) {
  const [r, g, b] = color.map(channel => {
    const value = channel / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.41222147 * r + 0.53633254 * g + 0.05144599 * b);
  const m = Math.cbrt(0.21190350 * r + 0.68069955 * g + 0.10739696 * b);
  const s = Math.cbrt(0.08830246 * r + 0.28171884 * g + 0.62997870 * b);
  return [0.21045426 * l + 0.79361779 * m - 0.00407205 * s,
    1.97799850 * l - 2.42859221 * m + 0.45059371 * s,
    0.02590404 * l + 0.78277177 * m - 0.80867577 * s];
}

function paletteColors(pixels) {
  const bins = new Map();
  let visible = 0;
  for (let offset = 0; offset < pixels.length; offset += 4) {
    if (pixels[offset + 3] < 96) continue;
    const r = pixels[offset], g = pixels[offset + 1], b = pixels[offset + 2];
    const key = (r >> 4) * 256 + (g >> 4) * 16 + (b >> 4);
    if (!bins.has(key)) bins.set(key, [0, 0, 0, 0]);
    const group = bins.get(key);
    group[0] += r;
    group[1] += g;
    group[2] += b;
    group[3]++;
    visible++;
  }
  const candidates = Array.from(bins.values(), ([r, g, b, count]) => {
    const color = [r, g, b].map(channel => Math.round(channel / count));
    const lab = paletteLab(color);
    const chroma = Math.hypot(lab[1], lab[2]);
    const hue = (Math.atan2(lab[2], lab[1]) * 180 / Math.PI + 360) % 360;
    return { color, count, lab, chroma, hue };
  }).sort((a, b) => b.count - a.count);
  if (!candidates.length) return [];

  // Pool nearby shades so a small but coherent accent can compete with a flat background.
  const families = Array.from({ length: 24 }, () => ({ count: 0, sample: null, score: 0 }));
  const hueDistance = (a, b) => Math.min(Math.abs(a - b), 360 - Math.abs(a - b));
  for (const entry of candidates) {
    if (entry.chroma < 0.087) continue;
    const center = Math.round(entry.hue / 15);
    const score = Math.cbrt(entry.count) * entry.chroma * (0.35 + entry.lab[0]) ** 2;
    for (const neighbor of [-1, 0, 1]) {
      const index = (center + neighbor + families.length) % families.length;
      if (hueDistance(index * 15, entry.hue) > 20) continue;
      const family = families[index];
      family.count += entry.count;
      if (score > family.score) Object.assign(family, { sample: entry, score });
    }
  }
  const colors = [candidates[0]];
  const distinct = entry => colors.every(existing => existing.lab.reduce((distance, channel, index) =>
    distance + (channel - entry.lab[index]) ** 2, 0) >= 0.085 ** 2);
  const minimumCoverage = Math.max(4, visible * 0.003);
  const accentHues = candidates[0].chroma >= 0.087 ? [candidates[0].hue] : [];
  for (const { count, sample } of families.sort((a, b) => b.count - a.count)) {
    if (count < minimumCoverage || accentHues.length >= 3) break;
    if (!distinct(sample) || accentHues.some(hue => hueDistance(hue, sample.hue) < 24)) continue;
    colors.push(sample);
    accentHues.push(sample.hue);
  }
  for (const entry of candidates) {
    if (colors.length === 6) break;
    if (distinct(entry)) colors.push(entry);
  }
  return colors.sort((a, b) => b.count - a.count).map(({ color }) =>
    '#' + color.map(channel => channel.toString(16).padStart(2, '0')).join(''));
}

function renderImagePalette(item) {
  item.paletteBar?.remove();
  item.paletteBar = null;
  if (!item.palette?.length) return;
  const bar = document.createElement('div');
  bar.className = 'ui-toolbar ui-popup image-palette';
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', 'Image palette');
  for (const color of item.palette) {
    const button = document.createElement('button');
    const hex = color.toUpperCase();
    button.type = 'button';
    button.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost image-swatch';
    button.dataset.tip = button.title = 'Copy ' + hex;
    button.setAttribute('aria-label', button.title);
    button.style.setProperty('--swatch', color);
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(hex);
        toast('Copied ' + hex);
      } catch {
        toast('Color ' + hex);
      }
    });
    bar.append(button);
  }
  const options = document.createElement('button');
  options.type = 'button';
  options.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost';
  options.dataset.tip = options.title = 'Palette options';
  options.setAttribute('aria-label', options.title);
  const icon = document.createElement('i');
  setIcon(icon, 'palette');
  options.append(icon);
  options.addEventListener('click', () => showPaletteOptions(item));
  bar.append(options);
  item.paletteBar = bar;
  item.node.append(bar);
}

function showPaletteOptions(item) {
  if (canvasLocked) return;
  const modal = element('palette-dialog');
  const swatches = element('palette-swatches');
  swatches.replaceChildren();
  element('palette-status').hidden = true;
  const refresh = element('palette-refresh');
  element('palette-remove').onclick = () => {
    if (!onBoard(item) || !item.palette?.length) return;
    const before = historyState();
    item.extractingPalette = null;
    item.palette = undefined;
    renderImagePalette(item);
    changed(before);
    modal.close();
    board.focus({ preventScroll: true });
    toast('Palette removed');
  };
  refresh.disabled = false;
  const refreshPalette = async () => {
    refresh.disabled = true;
    try {
      if (await extractPalette(item) && modal.open && refresh.onclick === refreshPalette) showPaletteOptions(item);
    } finally {
      if (refresh.onclick === refreshPalette) refresh.disabled = false;
    }
  };
  refresh.onclick = refreshPalette;
  for (const color of item.palette) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-btn ui-btn--ghost palette-swatch';
    button.value = color;
    button.style.setProperty('--swatch', color);
    const sample = document.createElement('span');
    const hex = document.createElement('code');
    hex.textContent = color.toUpperCase();
    button.append(sample, hex);
    swatches.append(button);
  }
  if (!modal.open) modal.showModal();
}

function showPalette(item) {
  return item.palette?.length ? showPaletteOptions(item) : extractPalette(item);
}

async function extractPalette(item) {
  if (item.extractingPalette) return;
  const request = Symbol();
  item.extractingPalette = request;
  toast('Extracting image colors…', 0);
  try {
    const colors = paletteColors(await palettePixels(item));
    if (!onBoard(item) || item.extractingPalette !== request) return;
    if (!colors.length) throw new Error('The image has no visible colors.');
    if (colors.join() !== item.palette?.join()) {
      const before = historyState();
      item.palette = colors;
      renderImagePalette(item);
      changed(before);
    }
    toast('Palette extracted');
    return true;
  } catch (error) {
    if (item.extractingPalette === request) toast(error.message || String(error));
  } finally {
    if (item.extractingPalette === request) {
      item.extractingPalette = null;
      if (element('toast').textContent === 'Extracting image colors…') element('toast').hidden = true;
    }
  }
}

element('palette-swatches').addEventListener('click', async event => {
  const color = event.target.closest('button')?.value;
  if (!color) return;
  const target = element('palette-target');
  const status = element('palette-status');
  try {
    switch (target.value) {
      case 'copy': await navigator.clipboard.writeText(color.toUpperCase()); break;
      case 'pen': case 'marker': inkColors[target.value] = color; setTool(target.value); break;
      case 'fill': case 'stroke':
        shapeStyle = { ...shapeStyle, [target.value]: color, ...(target.value === 'stroke' && { outline: true }) };
        setTool('shape');
        break;
      case 'text': applyNoteColor('textColor', color); break;
    }
    status.textContent = target.value === 'copy' ? 'Copied ' + color.toUpperCase() :
      color.toUpperCase() + ' applied to ' + target.selectedOptions[0].text.toLowerCase() + '.';
  } catch {
    status.textContent = 'The clipboard is unavailable. Color: ' + color.toUpperCase();
  }
  status.hidden = false;
});

function canCompress(item) {
  return Boolean(api.beginCompression && item?.type === 'video' && item.size && canOpenLocal(item));
}

function canOpenLocal(item) {
  return Boolean(api.openLocalFile && item?.type !== 'text' && item?.type !== 'drawing' &&
    /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(item?.path || ''));
}

function canReview(item) {
  return item?.type === 'video' && !item.videoFailed;
}

function fileSize(bytes) {
  return bytes >= 1024 ** 2 ? (bytes / 1024 ** 2).toFixed(1) + ' MB' : Math.max(1, Math.round(bytes / 1024)) + ' KB';
}

const backgroundDialog = element('remove-background-dialog');
const backgroundMode = element('remove-background-mode');
const backgroundSubmit = element('remove-background-submit');
const backgroundClose = element('remove-background-close');
const backgroundStatus = element('remove-background-status');
const backgroundProgressBar = element('remove-background-progress');
const smallerBackgroundModel = element('remove-background-smaller');
let backgroundItem;
let backgroundJob;
let backgroundSetup;
let backgroundCheck;

const cutoutFit = element('cutout-fit');
function cutoutTarget(item) {
  const { naturalWidth, naturalHeight } = item.media;
  if (!naturalWidth || !naturalHeight) return null;
  const { width, height } = imageViewGeometry(naturalWidth, naturalHeight, item.imageView);
  return fitRaster(width, height, 32_000_000);
}
function updateCutoutLimit(item) {
  const target = cutoutTarget(item);
  element('cutout-limit').hidden = !target || target.scale === 1;
  if (target?.scale < 1) element('cutout-fit-label').textContent =
    'Over 32 MP or 16,384 px. Process a ' + target.width + ' × ' + target.height + ' px copy. Keep the original.';
  return target;
}
function showBackgroundRemoval(item) {
  if (!api.removeBackground || item?.type !== 'image') return;
  if (backgroundJob) return toast(backgroundJob.message || 'A background removal job is in progress.', 0);
  backgroundItem = item;
  cutoutFit.checked = false;
  updateCutoutLimit(item);
  backgroundDialog.showModal();
  inspectBackgroundModel();
}

const modelMegabytes = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const modelTransferSize = bytes => modelMegabytes.format(bytes / 1_000_000) + '\u00a0MB';

function showBackgroundSetup(setup) {
  backgroundSetup = setup;
  const total = setup.engineBytes + setup.modelBytes;
  backgroundSubmit.disabled = false;
  backgroundSubmit.textContent = total ? 'Download model' : 'Remove background';
  smallerBackgroundModel.hidden = Boolean(total) || !setup.smallerModelBytes;
  if (total) {
    const details = setup.engineBytes && setup.modelBytes ?
      `\nEngine ${modelTransferSize(setup.engineBytes)} · Model ${modelTransferSize(setup.modelBytes)}` :
      '\nAvailable offline after setup.';
    backgroundStatus.textContent = `One-time download · ${modelTransferSize(total)}${details}`;
  } else {
    backgroundStatus.textContent = setup.smallerModelBytes ?
      `Ready offline. Smaller model available as a ${modelTransferSize(setup.smallerModelBytes)} download.` :
      'Ready offline';
  }
}

async function inspectBackgroundModel() {
  const ticket = Symbol();
  backgroundCheck = ticket;
  backgroundSetup = undefined;
  backgroundSubmit.disabled = true;
  smallerBackgroundModel.hidden = true;
  element('remove-background-hint').textContent = backgroundMode.value === 'detailed' ?
    'For hair, fur and fine edges.' : 'For a quick cutout.';
  backgroundStatus.textContent = 'Checking local models…';
  try {
    const setup = await api.backgroundModelStatus(backgroundMode.value);
    if (backgroundDialog.open && backgroundCheck === ticket) showBackgroundSetup(setup);
  } catch (error) {
    if (backgroundDialog.open && backgroundCheck === ticket) {
      backgroundStatus.textContent = String(error.message || error);
    }
  }
}

function backgroundProgress(job, message) {
  job.message = message;
  if (items.includes(job.item)) toast(message, 0);
}

backgroundMode.addEventListener('change', inspectBackgroundModel);
backgroundDialog.addEventListener('close', () => {
  if (!backgroundDialog.open) backgroundItem = undefined;
});
api.onBackgroundProgress?.(({ id, phase, percent }) => {
  if (backgroundJob?.id !== id) return;
  const message = phase === 'processing' ? 'Removing background…' :
    `Downloading ${phase === 'runtime' ? 'the local image engine' : 'the background removal model'}… ${percent}%`;
  if (backgroundDialog.open && phase !== 'processing') {
    backgroundStatus.textContent = message;
    backgroundProgressBar.value = percent;
  } else {
    backgroundProgress(backgroundJob, message);
  }
}).catch(() => {});

async function downloadBackgroundSetup(smaller = false) {
  const job = { id: crypto.randomUUID(), item: backgroundItem };
  const mode = backgroundMode.value;
  backgroundJob = job;
  backgroundMode.disabled = true;
  backgroundSubmit.disabled = true;
  smallerBackgroundModel.hidden = true;
  backgroundClose.textContent = 'Close';
  backgroundStatus.textContent = 'Preparing download…';
  backgroundProgressBar.removeAttribute('value');
  backgroundProgressBar.hidden = false;
  try {
    const setup = await api.downloadBackgroundModel(mode, job.id, smaller);
    if (backgroundDialog.open) showBackgroundSetup(setup);
    else toast('Background removal model ready');
  } catch (error) {
    if (backgroundDialog.open) {
      await inspectBackgroundModel();
      backgroundStatus.textContent = String(error.message || error);
    } else {
      toast(String(error.message || error));
    }
  } finally {
    backgroundJob = undefined;
    backgroundMode.disabled = false;
    backgroundClose.textContent = 'Cancel';
    backgroundProgressBar.hidden = true;
    if (job.message && element('toast').textContent === job.message) element('toast').hidden = true;
  }
}

smallerBackgroundModel.addEventListener('click', () => {
  if (!backgroundJob && backgroundSetup?.smallerModelBytes) void downloadBackgroundSetup(true);
});

element('remove-background-form').addEventListener('submit', async event => {
  event.preventDefault();
  const item = backgroundItem;
  if (backgroundJob || !backgroundSetup || !items.includes(item) || busy) return;
  if (backgroundSetup.modelBytes || backgroundSetup.engineBytes) {
    await downloadBackgroundSetup();
    return;
  }
  const target = updateCutoutLimit(item);
  if (target?.scale < 1 && !cutoutFit.checked) {
    backgroundStatus.textContent = 'Choose a smaller processing copy or crop the image first.';
    cutoutFit.focus();
    return;
  }
  const mode = backgroundMode.value;
  const job = { id: crypto.randomUUID(), item };
  backgroundJob = job;
  backgroundDialog.close();
  backgroundProgress(job, 'Preparing image…');
  const imageView = item.imageView;
  const stillCurrent = () => items.includes(item) && item.imageView === imageView;
  try {
    let source = item.path;
    const localPng = !imageView && /^(?:[a-z]:[\\/]|\\\\).*\.png$/i.test(source) && !item.previewPath;
    if (!localPng || target?.scale !== 1) {
      const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const image = await exportCardSource(item, selectionVideoFrame, probe);
      if (!image) throw new Error('Frame could not read this image. Try adding the image file to the board.');
      const { width, height } = imageViewGeometry(image.naturalWidth, image.naturalHeight, imageView);
      const actual = fitRaster(width, height, 32_000_000);
      if (!actual || actual.scale < 1 && (!cutoutFit.checked || actual.width !== target?.width || actual.height !== target?.height)) {
        throw new Error('Image size changed. Open Remove Background again to confirm the processing size.');
      }
      source = actual.scale === 1 ? await encodeReferenceImage(image, imageView, 'png') :
        await encodeImage(image, actual.width, actual.height, 'png', imageView || {});
    }
    if (!stillCurrent()) return;
    const name = imageFilename(item.name, ' - Cutout', 'png');
    const media = await api.removeBackground(source, name, mode, job.id);
    if (!stillCurrent()) return;
    if (!media) throw new Error('Frame could not add the cutout.');
    const before = historyState();
    const cutout = addItem({
      ...media, ...besideCard(item, item.width, item.height), sourceUrl: originalReferenceLink(item) || undefined,
    });
    organization.assignPosition(cutout);
    changed(before);
    toast('Cutout added to the board');
  } catch (error) {
    if (stillCurrent()) toast(String(error.message || error));
  } finally {
    backgroundJob = undefined;
    if (element('toast').textContent === job.message) element('toast').hidden = true;
  }
});

const compressionDialog = element('compression-dialog');
let compressionItem;
let cancelCompression;

function showCompression(item) {
  if (compressionDialog.open || cancelCompression) return;
  compressionItem = item;
  element('compression-title').textContent = item.videoFailed ? 'Create playback copy' : 'Compress video';
  element('compression-start').textContent = item.videoFailed ? 'Create copy' : 'Compress';
  element('compression-source').textContent = item.name + ' · ' + fileSize(item.size);
  element('compression-status').hidden = true;
  element('compression-progress').hidden = true;
  compressionDialog.showModal();
}

async function compressVideo(item, profile, onProgress, signal, asCopy) {
  const worker = new Worker('video-compression.js', { type: 'module' });
  let transfer;
  let pending = Promise.resolve();
  let stopped = false;
  try {
    return await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      worker.onerror = event => reject(new Error(event.message || 'The video encoder could not start.'));
      worker.onmessage = ({ data }) => {
        if (stopped) return;
        if (data.type === 'progress') onProgress(data.percent);
        else if (data.type === 'error') reject(new Error(data.error));
        else if (data.type === 'done') resolve(api.finishCompression(transfer));
        else {
          pending = pending.then(async () => {
            if (stopped) return;
            if (data.type === 'begin') {
              const suffix = asCopy ? ' (playback).' : ' (compressed).';
              const name = item.name.replace(/\.[^.]+$/, '') + suffix + data.extension;
              transfer = await api.beginCompression(name, asCopy ? undefined : item.path);
            } else if (data.type === 'write') {
              await api.writeMediaChunk(transfer, data.position, data.data);
            }
            if (!stopped) worker.postMessage({ type: 'reply' });
          }).catch(reject);
        }
      };
      worker.postMessage({ src: item.src, profile });
    });
  } finally {
    stopped = true;
    worker.terminate();
    await pending;
    if (transfer) await api.cancelCompression(transfer).catch(() => {});
  }
}

function swapReference(item, data, id) {
  const index = items.indexOf(item);
  if (index < 0) throw new Error('The card is no longer on the canvas.');
  if (loopItem === item) closeLoop();
  removeReference(item);
  items.splice(index, 1);
  const replacement = addItem({ ...data, x: item.x, y: item.y, width: item.width, height: item.height,
    sectionId: item.sectionId, sectionScale: item.sectionScale, groupId: item.groupId, locked: item.locked,
    layoutId: item.layoutId, layoutGap: item.layoutGap,
    sourceIndex: item.sourceIndex, autoSize: false, centerOnLoad: false }, undefined, id);
  items.pop();
  items.splice(index, 0, replacement);
  replacement.node.style.zIndex = index;
  return replacement;
}

function replaceReference(item, data, id) {
  const before = historyState();
  const replacement = swapReference(item, data, id);
  setSelection([replacement]);
  changed(before);
}

function focusMissingReference(path) {
  const item = items.find(entry => entry.path === path);
  if (!item) return;
  healthDialog.close();
  jumpToSearchResult({ item });
}

async function relinkMissingReferences(paths) {
  if (canvasLocked) throw Error('Unlock the canvas to edit this board');
  const candidates = items.filter(item => paths.includes(item.path));
  const result = await api.relinkBoard(paths);
  if (!result) return '';
  const sources = new Map(result.matches.map(match => [match.old, match.media]));
  const replacing = candidates.filter(item => items.includes(item) && sources.get(item.path)?.type === item.type);
  if (replacing.length) {
    const before = historyState();
    const replacements = replacing.map(item => swapReference(item, { ...itemState(item), ...sources.get(item.path) }, item.id));
    setSelection(replacements);
    changed(before);
  }
  const counts = [replacing.length + (replacing.length === 1 ? ' card relinked' : ' cards relinked')];
  if (result.ambiguous) counts.push(result.ambiguous + ' filenames matched multiple files');
  if (result.unmatched) counts.push(result.unmatched + ' files not found');
  return counts.join(' · ');
}

function replaceVideo(item, data) {
  replaceReference(item, { ...itemState(item), sourceUrl: originalReferenceLink(item) || undefined, ...data }, item.id);
}

async function resolveEditorLink({ url, hint }, expandPost = false) {
  const media = await api.resolveLink(url, hint, expandPost);
  if (!media) throw new Error('Enter a valid website or media URL.');
  return media;
}

function replaceWithLink(item, media, { keepNotes, keepLoop }) {
  const retainNotes = isVideo(item) && keepNotes;
  const retainLoop = isVideo(item) && keepLoop;
  if ((retainNotes || retainLoop) && !isVideo(media)) throw new Error('Choose a video link or clear the video options.');
  replaceReference(item, {
    ...media,
    ...(retainNotes && { videoNotes: item.videoNotes }),
    ...(retainLoop && { loopPairs: item.loopPairs, activeLoopPair: item.activeLoopPair, loopEnabled: item.loopEnabled }),
  });
}

element('compression-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (cancelCompression || !compressionItem) return;
  const source = compressionItem;
  const asCopy = source.videoFailed;
  const progress = element('compression-progress');
  const status = element('compression-status');
  const start = element('compression-start');
  const profile = element('compression-profile');
  const controller = new AbortController();
  cancelCompression = () => controller.abort();
  start.disabled = profile.disabled = true;
  progress.value = 0;
  progress.hidden = status.hidden = false;
  status.textContent = 'Preparing video…';
  const wasPlaying = source.playing;
  setPlayback(source, false);
  try {
    const result = await compressVideo(source, profile.value, percent => {
      progress.value = percent;
      status.textContent = (asCopy ? 'Creating copy' : 'Compressing') + ' · ' + percent + '%';
    }, controller.signal, asCopy);
    if (controller.signal.aborted || !items.includes(source)) return;
    if (!result) {
      status.textContent = 'This profile did not make the video smaller. The original stays on the board.';
      return;
    }
    if (asCopy) {
      const before = historyState();
      const copy = addItem({ ...referenceSnapshot(source), ...result, ...besideCard(source, source.width, source.height),
        offlinePreview: undefined, groupId: undefined, sectionId: undefined, sectionScale: undefined,
        layoutId: undefined, layoutGap: undefined, locked: false });
      setSelection([copy]);
      changed(before);
    } else replaceVideo(source, result);
    compressionDialog.close();
    toast(asCopy ? 'Playback copy added' : 'Video compressed · saved ' + fileSize(source.size - result.size));
  } catch (error) {
    if (!controller.signal.aborted) status.textContent = error.message || String(error);
  } finally {
    cancelCompression = null;
    progress.hidden = true;
    start.disabled = profile.disabled = false;
    if (wasPlaying && items.includes(source)) setPlayback(source, true);
  }
});
compressionDialog.addEventListener('close', () => {
  if (compressionDialog.open) return;
  cancelCompression?.();
  compressionItem = null;
});

function openShapePicker(anchor) {
  if (shapePicker.matches(':popover-open')) {
    shapePicker.hidePopover();
    return;
  }
  shapePickerTarget = anchor.id === 'selected-shape-picker' ? styledSelection() : null;
  const grid = shapePicker.querySelector('.shape-grid');
  grid.replaceChildren();
  for (const [kind, label] of Object.entries(shapeNames)) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost';
    button.dataset.shape = kind;
    button.setAttribute('aria-pressed', String((shapePickerTarget?.shape || shape) === kind));
    button.setAttribute('aria-label', label);
    button.title = label;
    const icon = document.createElement('i');
    setIcon(icon, kind);
    button.append(icon);
    button.addEventListener('click', () => chooseShape(kind));
    grid.append(button);
  }
  shapeSearch.value = '';
  element('shape-empty').hidden = true;
  shapePicker.showPopover({ source: anchor });
  const rect = anchor.getBoundingClientRect();
  const width = shapePicker.offsetWidth;
  const height = shapePicker.offsetHeight;
  const above = rect.top - height - 6;
  shapePicker.style.left = clamp(rect.left, 8, Math.max(8, innerWidth - width - 8)) + 'px';
  shapePicker.style.top = clamp(above >= 8 ? above : rect.bottom + 6, 8, Math.max(8, innerHeight - height - 8)) + 'px';
  shapeSearch.focus({ preventScroll: true });
}

function chooseShape(kind) {
  const item = shapePickerTarget;
  shapePicker.hidePopover();
  if (!item) {
    shape = kind;
    setTool('shape');
  } else if (styledSelection() === item && item.shape !== kind) {
    const before = historyState();
    const inset = Math.min(Math.ceil(item.lineWidth * item.width / 2) + 2, Math.min(item.width, item.height) / 3);
    const from = { x: inset, y: inset };
    const to = { x: item.width - inset, y: item.height - inset };
    item.points = shapePoints(kind, from, to).map(([x, y]) => [x / item.width, y / item.height]);
    item.shape = kind;
    if (kind !== 'rectangle') item.cornerRadius = undefined;
    if (kind === 'line') {
      item.fill = null;
      item.outline = true;
    }
    paintDrawing(item);
    changed(before);
  }
}

shapeSearch.addEventListener('input', () => {
  const query = shapeSearch.value.trim().toLowerCase();
  const options = [...shapePicker.querySelectorAll('[data-shape]')];
  for (const option of options) {
    const name = option.dataset.shape === 'ellipse' ? 'Ellipse circle oval' : option.title;
    option.hidden = !name.toLowerCase().includes(query);
  }
  element('shape-empty').hidden = options.some(option => !option.hidden);
});
shapePicker.addEventListener('keydown', event => {
  event.stopPropagation();
  if (event.target === shapeSearch && event.key === 'Enter') shapePicker.querySelector('[data-shape]:not([hidden])')?.click();
  if (event.target === shapeSearch && event.key === 'ArrowDown') shapePicker.querySelector('[data-shape]:not([hidden])')?.focus();
});
shapePicker.addEventListener('toggle', () => {
  if (!shapePicker.matches(':popover-open')) shapePickerTarget = null;
});

for (const [id, field, title] of [
  ['selected-text-color', 'textColor', 'Text color'], ['selected-note-fill', 'noteFill', 'Box color'],
  ['selected-shape-fill', 'fill', 'Shape fill'], ['selected-shape-outline', 'stroke', 'Shape stroke'],
]) {
  const anchor = element(id);
  anchor.addEventListener('click', () => {
    const item = styledSelection();
    if (!item) return;
    const shaped = field === 'stroke' || field === 'fill';
    const previous = item[field] || defaultNoteColors[field] || defaultInkColor;
    anchor.value = previous;
    colorPicker.open({
      anchor, title,
      none: shaped ? { reason: shapeNoneReason(field, item.shape, Boolean(item.fill), item.outline !== false) } : undefined,
      preview: color => {
        setSelectionSwatch(anchor, color);
        if (!shaped) {
          previewNoteColor(item, field, color);
          return;
        }
        previewShapeColors(item, field === 'fill' ? color : item.fill, field === 'stroke' ? color || item.stroke : item.stroke,
          field === 'stroke' ? color !== null : item.outline);
      },
      cancel: () => {
        if (shaped) paintDrawing(item);
        else clearNoteColorPreview();
        refreshSelectionStyle();
      },
      apply: color => {
        if (shaped) {
          const style = { stroke: field === 'stroke' && color ? color : item.stroke, width: item.lineWidth * item.width,
            fill: field === 'fill' ? color : item.fill, outline: field === 'stroke' ? color !== null : item.outline !== false };
          if (!setShapeStyle(item, style)) paintDrawing(item);
        } else {
          clearNoteColorPreview();
          if (item.type === 'text') noteColors[field] = color;
          if (setNoteColor(item, field, color)) {
            const accepts = field === 'noteFill' ? target => target?.type === 'text' : target => target?.type === 'text' || labelShape(target);
            rememberEdit(title.toLowerCase(), accepts, target => setNoteColor(target, field, color));
          }
        }
        refreshSelectionStyle();
      },
    });
  });
}
for (const [id, channel, title] of [['new-shape-fill', 'fill', 'Shape fill'], ['new-shape-stroke', 'stroke', 'Shape stroke']]) {
  const anchor = element(id);
  anchor.addEventListener('click', () => {
    const line = shape === 'line';
    anchor.value = shapeStyle[channel] || defaultInkColor;
    colorPicker.open({
      anchor, title,
      none: { reason: shapeNoneReason(channel, shape, Boolean(shapeStyle.fill), line || shapeStyle.outline) },
      preview: color => setSelectionSwatch(anchor, color),
      cancel: refreshShapeDefaults,
      apply: color => {
        if (channel === 'fill') shapeStyle.fill = color;
        else {
          shapeStyle.outline = color !== null;
          if (color) shapeStyle.stroke = color;
        }
        refreshShapeDefaults();
      },
    });
  });
}
element('selected-text-size').addEventListener('change', event => {
  const item = styledSelection();
  if (item) setTextFormat(item, 'textSize', Math.max(1, item.width * textSizes[event.target.value]));
});
for (const button of selectionStyle.querySelectorAll('[data-align]')) {
  button.addEventListener('click', () => setTextFormat(styledSelection(), 'textAlign', button.dataset.align));
}

function showShapeStyle(item = null) {
  styledShape = item;
  const style = item ? { stroke: item.stroke, width: item.lineWidth * item.width, fill: item.fill, outline: item.outline !== false } : shapeStyle;
  element('shape-style-title').textContent = item ? 'Edit shape style' : 'New shape style';
  const line = (item?.shape || shape) === 'line';
  const corner = element('shape-corner-radius');
  corner.disabled = element('shape-corner-row').hidden = (item?.shape || shape) !== 'rectangle';
  corner.value = (item ? item.cornerRadius : shapeStyle.cornerRadius) || 0;
  element('shape-fill-on').checked = !line && Boolean(style.fill);
  element('shape-fill-on').disabled = line;
  element('shape-fill-color').disabled = line;
  setToolSwatch(element('shape-fill-color'), style.fill || defaultInkColor);
  element('shape-outline-on').checked = line || style.outline;
  element('shape-outline-on').disabled = line;
  setToolSwatch(element('shape-stroke-color'), style.stroke);
  element('shape-stroke-width').value = clamp(Number(style.width.toFixed(2)), 0.5, 64);
  element('shape-style-error').hidden = true;
  shapeDialog.showModal();
}

function shapeNoneReason(channel, kind, hasFill, hasOutline) {
  if (channel === 'stroke' && kind === 'line') return 'A line needs a stroke.';
  if (channel === 'stroke' && hasFill === false) return 'Add a fill before removing the stroke.';
  if (channel === 'fill' && hasOutline === false) return 'Add a stroke before removing the fill.';
  return '';
}

function previewShapeStyleColors(channel, color) {
  if (!styledShape) return;
  const fill = element('shape-fill-on').checked ? element('shape-fill-color').value : null;
  const stroke = element('shape-stroke-color').value;
  const outline = element('shape-outline-on').checked;
  previewShapeColors(styledShape, channel === 'fill' ? color : fill,
    channel === 'stroke' ? color || stroke : stroke, channel === 'stroke' ? color !== null : outline);
}

for (const [channel, title] of [['fill', 'Fill color'], ['stroke', 'Stroke color']]) {
  const picker = element(`shape-${channel}-color`);
  picker.addEventListener('click', () => {
    const previous = picker.value;
    const fill = element('shape-fill-on');
    const outline = element('shape-outline-on');
    const toggle = channel === 'fill' ? fill : outline;
    colorPicker.open({
      anchor: picker, title,
      none: { reason: shapeNoneReason(channel, styledShape?.shape || shape, fill.checked, outline.checked) },
      preview: color => {
        setToolSwatch(picker, color ?? previous);
        previewShapeStyleColors(channel, color);
      },
      cancel: () => {
        setToolSwatch(picker, previous);
        previewShapeStyleColors();
      },
      apply: color => {
        setToolSwatch(picker, color ?? previous);
        toggle.checked = color !== null;
        previewShapeStyleColors();
      },
    });
  });
}
for (const id of ['shape-fill-on', 'shape-outline-on']) {
  element(id).addEventListener('change', () => previewShapeStyleColors());
}

function setShapeStyle(item, style) {
  const radius = style.cornerRadius ?? item.cornerRadius ?? 0;
  if (item.fill === style.fill && item.outline === style.outline && item.stroke === style.stroke &&
      (item.cornerRadius || 0) === radius && Math.abs(item.lineWidth * item.width - style.width) < 0.000001) return false;
  const before = historyState();
  const points = item.points.map(([x, y]) => [item.x + x * item.width, item.y + y * item.height]);
  Object.assign(item, drawingGeometry(points, { ...style, shape: item.shape, cornerRadius: radius }), { stroke: style.stroke });
  paintDrawing(item);
  renderItem(item);
  changed(before);
  return true;
}

element('shape-style-form').addEventListener('submit', event => {
  event.preventDefault();
  const style = {
    fill: element('shape-fill-on').checked ? element('shape-fill-color').value : null,
    outline: element('shape-outline-on').checked,
    stroke: element('shape-stroke-color').value,
    width: element('shape-stroke-width').valueAsNumber,
    cornerRadius: element('shape-corner-radius').valueAsNumber || 0,
  };
  if (!style.fill && !style.outline) {
    element('shape-style-error').hidden = false;
    return;
  }
  const item = styledShape;
  if (item && items.includes(item)) {
    if (setShapeStyle(item, style)) rememberEdit('shape style', target => Boolean(target?.shape), target => setShapeStyle(target, style));
  } else if (!item) {
    shapeStyle = style;
    setTool('shape');
  }
  shapeDialog.close();
});
shapeDialog.addEventListener('close', () => {
  if (shapeDialog.open) return;
  if (styledShape) paintDrawing(styledShape);
  styledShape = null;
});

function showVideoNoteEditor(item, note = null) {
  if (canvasLocked) return;
  if (!hasDuration(item)) {
    toast('Wait for the video duration before adding a note.');
    return;
  }
  flushVideoCardSeek(item);
  setPlayback(item, false);
  editedVideoNote = { item, note };
  element('video-note-title').textContent = note ? 'Edit video note' : 'Add video note';
  element('video-note-time').value = timeLabel(note?.time ?? videoCardTime(item), 3);
  element('video-note-text').value = note?.text || '';
  element('delete-video-note').hidden = !note;
  element('video-note-error').hidden = true;
  videoNoteDialog.showModal();
  element('video-note-text').focus();
}

function updateVideoNotes(item, notes) {
  if (canvasLocked) return;
  const before = historyState();
  item.videoNotes = notes.sort((a, b) => a.time - b.time);
  item.videoNotePopover.hidden = true;
  renderVideoNotes(item);
  changed(before);
}

element('video-note-form').addEventListener('submit', event => {
  event.preventDefault();
  if (!editedVideoNote) return;
  const { item, note } = editedVideoNote;
  const time = parseTime(element('video-note-time').value);
  const text = element('video-note-text').value.trim();
  if (!text || !Number.isFinite(time) || time > item.duration + 0.05) {
    const message = element('video-note-error');
    message.textContent = !text ? 'Enter a note.' : 'Enter a time between 0:00 and ' + timeLabel(item.duration) + '.';
    message.hidden = false;
    return;
  }
  const saved = { id: note?.id ?? crypto.randomUUID(), time: Math.min(time, item.duration), text };
  updateVideoNotes(item, [...item.videoNotes.filter(entry => entry.id !== saved.id), saved]);
  videoNoteDialog.close();
  openVideoNotes(item, [saved]);
});
videoNoteDialog.addEventListener('close', () => { if (!videoNoteDialog.open) editedVideoNote = null; });

function noteTextSize(item) {
  return item.textSize ?? item.width / 14;
}

function noteMinimumScale(item, scale) {
  return Math.max(noteMinimum.width / item.width, noteMinimum.height / item.height, noteMinimum.text / noteTextSize(item)) / scale;
}

function noteHeight(item, text) {
  const size = noteTextSize(item);
  const perLine = Math.max(1, Math.round(23 * item.width / (14 * size)));
  const lineCount = text.split('\n').reduce((count, line) => count + Math.max(1, Math.ceil(line.length / perLine)), 0);
  return Math.max(size * 3.92, (lineCount * 1.35 + 1.5) * size);
}

function revealSmallNote(item) {
  const minimum = noteMinimumScale(item, view.scale);
  if (minimum <= 1) return null;
  const center = boardCenter();
  view.scale = Math.min(8, view.scale * minimum);
  view.x = center.x - (item.x + item.width / 2) * view.scale;
  view.y = center.y - (item.y + item.height / 2) * view.scale;
  renderView();
  const remaining = noteMinimumScale(item, view.scale);
  if (remaining <= 1.00001) return null;
  const originalSize = { width: item.width, height: item.height, textSize: item.textSize };
  item.width = Math.max(item.width, noteMinimum.width / view.scale);
  item.textSize = Math.max(noteTextSize(originalSize), noteMinimum.text / view.scale);
  item.height = Math.max(item.height, noteMinimum.height / view.scale, noteHeight(item, item.path));
  renderItem(item);
  return originalSize;
}

function editNote(item, position) {
  if (canvasLocked) return;
  if (editingNote) finishNote();
  const before = historyState();
  const isNew = !item;
  if (isNew) {
    const width = 235 / view.scale;
    item = addItem({ type: 'text', path: '', name: 'Note', ...noteColors, x: position.x, y: position.y, width, height: width * 0.28 });
    organization.assignPosition(item);
  }
  setSelection([item]);
  const shapeLabel = item.type !== 'text';
  const originalSize = !shapeLabel && !isNew ? revealSmallNote(item) : null;
  const note = shapeLabel ? item.labelNode : item.media;
  editingNote = { item, before, isNew, height: item.height, note, shapeLabel, originalSize };
  note.hidden = false;
  item.node.classList.add('editing');
  note.contentEditable = 'plaintext-only';
  note.dataset.placeholder = shapeLabel ? 'Add a label…' : 'Write a note…';
  note.setAttribute('role', 'textbox');
  note.setAttribute('aria-label', shapeLabel ? 'Shape label' : 'Note text');
  note.setAttribute('aria-multiline', 'true');
  note.addEventListener('input', resizeNote);
  note.addEventListener('blur', commitNote, { once: true });
  note.focus();
  const caret = document.getSelection();
  caret.selectAllChildren(note);
  caret.collapseToEnd();
  refreshSelectionStyle();
}

function resizeNote() {
  const { item, height, shapeLabel } = editingNote;
  if (shapeLabel) return;
  item.height = Math.max(height, noteHeight(item, item.media.innerText));
  renderItem(item);
}

function commitNote() {
  finishNote();
}

function finishNote(cancel = false) {
  if (!editingNote) return;
  const { item, before, isNew, height, note, shapeLabel, originalSize } = editingNote;
  editingNote = null;
  const text = shapeLabel ? note.innerText.trim().slice(0, 500) : note.innerText.trim();
  note.removeEventListener('blur', commitNote);
  note.removeEventListener('input', resizeNote);
  note.removeAttribute('contenteditable');
  note.removeAttribute('role');
  note.removeAttribute('aria-label');
  note.removeAttribute('aria-multiline');
  item.node.classList.remove('editing');
  if (shapeLabel) {
    const changedLabel = !cancel && text !== (item.shapeLabel || '');
    if (changedLabel) item.shapeLabel = text || undefined;
    renderShapeLabel(item);
    if (changedLabel) changed(before);
    else refreshSelectionStyle();
    return;
  }
  if (isNew && (cancel || !text)) {
    item.node.remove();
    items.splice(items.indexOf(item), 1);
    setSelection([]);
    return;
  }
  if (cancel || (text === item.path && !originalSize)) {
    item.height = height;
    if (originalSize) Object.assign(item, originalSize);
    note.textContent = item.path;
    renderItem(item);
    return;
  }
  item.path = text;
  note.textContent = text;
  item.height = Math.max(height, noteHeight(item, text));
  renderItem(item);
  changed(before);
}

element('editor-form').addEventListener('submit', async event => {
  event.preventDefault();
  const token = ++linkRequest;
  const replacement = linkReplacement;
  const point = canvasInsertionPoint(linkInsertionPoint);
  const settings = {
    url: element('link-value').value.trim(), hint: element('link-kind').value || undefined,
    keepNotes: element('replace-keep-notes').checked, keepLoop: element('replace-keep-loop').checked,
  };
  const submit = element('editor-submit');
  submit.disabled = true;
  element('editor-error').hidden = true;
  try {
    if (!replacement && !settings.hint && await importPinterestSection(settings.url, point, () => dialog.open && token === linkRequest)) {
      if (dialog.open && token === linkRequest) dialog.close();
      return;
    }
    const media = await resolveEditorLink(settings, !replacement);
    if (!dialog.open || token !== linkRequest) return;
    if (replacement) {
      replaceWithLink(replacement, media, settings);
      rememberEdit('replace with link', Boolean, async item => {
        const resolved = await resolveEditorLink(settings);
        if (gesture || editingNote || selected.size !== 1 || !selected.has(item) || !items.includes(item)) return;
        replaceWithLink(item, resolved, settings);
      });
    } else addGroup([media], canvasInsertionPoint(linkInsertionPoint));
    dialog.close();
  } catch (error) {
    if (!dialog.open || token !== linkRequest) return;
    const message = element('editor-error');
    message.textContent = error.message || String(error);
    message.hidden = false;
  } finally {
    if (token === linkRequest) submit.disabled = false;
  }
});

async function run(action, value) {
  if (busy) return;
  if (windowOverlay.active) {
    try { await windowOverlay.reset(); }
    catch (error) { toast(String(error)); return; }
  }
  if (viewer.active) {
    if (action === 'close') viewer.stop();
    else return;
  }
  if (canvasLocked && !canUseWhenLocked(action)) {
    if (action !== 'drop') toast('Unlock the canvas to edit this board');
    return;
  }
  if (action === 'lock-canvas' && (capturingFrame || savingOfflinePreview || downloadingOriginal || items.some(item => item.extractingPalette))) {
    toast('Wait for the current edit to finish');
    return;
  }
  if (gesture && ['lock-canvas', 'commands', 'peek', 'presentation', 'present-views'].includes(action)) return;
  if (/^view-[1-9]$/.test(action)) {
    if (!organization.goToView(Number(action.slice(5)) - 1)) toast('No saved view in this position');
    return;
  }
  if (['peek', 'presentation', 'present-views'].includes(action) && (pendingAutoLayout || layoutGapDrag || cornerDrag || editingNote)) return;
  if (layoutGapDrag) finishLayoutGapDrag(false);
  if (!['auto-layout','commands'].includes(action)) cancelPendingAutoLayout();
  if (editingNote && action !== 'note-edit') finishNote();
  const boardActions = ['close', 'close-tab', 'switch-tab', 'cycle-tab', 'restore-tabs', 'new', 'open', 'open-path', 'save', 'save-as', 'media', 'drop', 'paste', 'repeat-action'];
  if (boardActions.includes(action)) busy = true;
  const single = selected.size === 1 ? selected.values().next().value : null;
  try {
    switch (action) {
      case 'switch-tab': boardTabs.select(value); break;
      case 'cycle-tab': boardTabs.cycle(value); break;
      case 'close-tab': await boardTabs.close(value); break;
      case 'restore-tabs': await boardTabs.restorePrevious(); break;
      case 'new': boardTabs.create(); break;
      case 'start-canvas':
        showCanvasWelcome = false;
        refreshStatus();
        board.focus({ preventScroll: true });
        break;
      case 'open': await open(); break;
      case 'open-path': await open(value); break;
      case 'save': await save(); break;
      case 'save-as': await save(true); break;
      case 'media': addGroup(await api.selectMedia(), canvasInsertionPoint(value?.point)); break;
      case 'drop': {
        const files = value.files;
        const links = value.links || [];
        if (links.length === 1 && await importPinterestSection(links[0].url, value.point)) break;
        let skipped = 0;
        const postLink = links.some(link => isPinterestLink(link.url) || isXPostLink(link.url));
        if (files.length && (!postLink || files.some(file => typeof file === 'string' || file.type.startsWith('video/')))) {
          const result = await api.dropFiles(files);
          if (result.board && !await open(result.board)) break;
          if (result.items.length === 1 && links.length === 1) result.items[0].sourceUrl = links[0].sourceUrl || links[0].url;
          addGroup(result.items, value.point);
          if (result.board || result.items.length) {
            if (result.skipped) toast(result.skipped + ' unsupported file(s).');
            break;
          }
          skipped = result.skipped;
        }
        if (links.length) {
          const resolved = await Promise.allSettled(links.map(async ({ url, type, sourceUrl }) => {
            const media = await api.resolveLink(url, isXPostLink(url) ? undefined : type, true);
            return media && sourceUrl ? { ...media, sourceUrl } : media;
          }));
          const media = resolved.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
          addGroup(media, value.point);
          if (media.length !== links.length) toast('Some links could not be added.');
        } else {
          toast(skipped ? skipped + ' unsupported file(s).' : 'Drag a media file, a direct media URL, or a website link.');
        }
        break;
      }
      case 'link': showLinkEditor(undefined, value?.point); break;
      case 'replace-link': if (single) showLinkEditor(single); break;
      case 'repeat-action':
        if (gesture) break;
        if (!lastRepeatableEdit) toast('No repeatable edit yet.');
        else if (!lastRepeatableEdit.accepts(single)) toast('Select one compatible card to repeat the last edit.');
        else await lastRepeatableEdit.apply(single);
        break;
      case 'open-original': {
        const url = originalReferenceLink(value?.source || single);
        if (url && api.openWebsite) await api.openWebsite(url);
        break;
      }
      case 'open-local': {
        const item = value?.source || single;
        if (canOpenLocal(item)) await api.openLocalFile(item.path);
        break;
      }
      case 'note-edit': if ((single?.type === 'text' || labelShape(single)) && !editingNote) editNote(single); break;
      case 'undo': restoreHistory(undoStack, redoStack); break;
      case 'redo': restoreHistory(redoStack, undoStack); break;
      case 'copy':
        if (selected.size) {
          const layouts = completeLayoutKeys(selected);
          await api.copy(items.filter(item => selected.has(item)).map(item => {
            const snapshot = referenceSnapshot(item);
            if (!layouts.has(layoutKey(item))) snapshot.layoutId = snapshot.layoutGap = undefined;
            return snapshot;
          }));
          clipboardOffset = 0;
          toast('Copied ' + selected.size + (selected.size === 1 ? ' reference' : ' references'));
        }
        break;
      case 'paste': await pasteReferences(canvasInsertionPoint(value?.point)); break;
      case 'duplicate': duplicateSelection(); break;
      case 'group': groupSelection(); break;
      case 'align-left': case 'align-center': case 'align-right':
      case 'align-top': case 'align-middle': case 'align-bottom':
      case 'distribute-horizontal': case 'distribute-vertical': alignSelection(action); break;
      case 'auto-layout': applyAutoLayout(); break;
      case 'remove-auto-layout': removeAutoLayout(); break;
      case 'tag-selection': openReferenceTags(); break;
      case 'lock-selection': togglePositionLock(); break;
      case 'offline-reference': await toggleOfflinePreview(value?.source || single); break;
      case 'save-original-reference': await saveOriginalReference(value?.source || single); break;
      case 'copy-media-image': await copyMediaImage(single); break;
      case 'drag-error': toast(String(value)); break;
      case 'ungroup': ungroupSelection(); break;
      case 'layer-front': case 'layer-back':
        if (!gesture) moveSelectionLayer(action === 'layer-front');
        break;
      case 'section-tool':
        if (organizer.open) organizer.close();
        board.focus({ preventScroll: true });
        setTool(tool === 'section' ? 'select' : 'section');
        break;
      case 'section-toggle':
        if (selectedSection) organization.setCollapsed(selectedSection, !organization.isCollapsed(selectedSection));
        break;
      case 'section-rename': if (selectedSection) organization.editName(selectedSection); break;
      case 'section-color': if (selectedSection) organization.openSectionColor(selectedSection); break;
      case 'select-all': setSelection(items); break;
      case 'delete': deleteSelection(); break;
      case 'select': case 'hand': case 'pen': case 'marker': case 'eraser': setTool(action); break;
      case 'note': setTool(tool === 'note' ? 'select' : 'note'); break;
      case 'ink-tool': setTool(tool === inkTool ? 'select' : inkTool); break;
      case 'shape-tool': setTool(tool === 'shape' ? 'select' : 'shape'); break;
      case 'shape': shape = value; setTool('shape'); break;
      case 'shape-picker': openShapePicker(value); break;
      case 'shape-defaults': showShapeStyle(); break;
      case 'shape-edit': if (single?.shape) showShapeStyle(single); break;
      case 'text-bold': {
        const item = styledSelection();
        if (item) setTextFormat(item, 'textBold', !item.textBold);
        break;
      }
      case 'palette': if (single?.type === 'image') await showPalette(single); break;
      case 'remove-background': showBackgroundRemoval(single); break;
      case 'image-export': if (single?.type === 'image' && api.exportImage) openImageExport(single); break;
      case 'image-adjust': openAdjustPanel(); break;
      case 'image-crop': case 'image-reset': case 'image-rotate': case 'image-flip-x': case 'image-flip-y':
        await editImageView(single, action); break;
      case 'export-selection':
        if (api.exportImage && selected.size) selectionExporter.open(items.filter(item => selected.has(item)), boundsOf(selected), view.scale, getComputedStyle(board).backgroundColor);
        break;
      case 'video-snapshot': await captureVideoFrame(single); break;
      case 'loop-snapshot': await captureVideoFrame(loopItem); break;
      case 'compress': if (canCompress(single)) showCompression(single); break;
      case 'video-note-new': if (isVideo(single)) showVideoNoteEditor(single); break;
      case 'video-note-delete':
        if (editedVideoNote?.note) {
          const { item, note } = editedVideoNote;
          updateVideoNotes(item, item.videoNotes.filter(entry => entry.id !== note.id));
          videoNoteDialog.close();
        }
        break;
      case 'color':
        if (inkTool !== 'eraser') {
          inkColors[inkTool] = value;
          refreshInkOptions();
        }
        break;
      case 'fit': fit(); break;
      case 'find': boardSearch.open(); break;
      case 'open-library': boardLibrary.open(); break;
      case 'motion-review': {
        const clips = items.filter(item => selected.has(item));
        if (!clips.length || clips.length > 2 || !clips.every(canReview)) {
          toast('Choose one or two local or direct-link video clips.');
          break;
        }
        const playing = clips.filter(item => item.playing);
        playing.forEach(item => setPlayback(item, false));
        motionReview.open(clips, () => playing.forEach(item => {
          if (items.includes(item)) setPlayback(item, true);
        }));
        break;
      }
      case 'window-opacity': windowOverlay.open(); break;
      case 'commands': commandPalette(); break;
      case 'peek': {
        const target = peekPointer && document.elementFromPoint(peekPointer.clientX, peekPointer.clientY);
        viewer.start(action, target && referenceAt(target, peekPointer), value?.code, boardCenter);
        break;
      }
      case 'presentation': case 'present-views': viewer.start(action, null, null, boardCenter); break;
      case 'lock-canvas': setCanvasLock(!canvasLocked); break;
      case 'saved-views': organization.open(true, canvasLocked); break;
      case 'organize': organization.open(); break;
      case 'versions':
        if (healthDialog.open) healthDialog.close();
        await versionsPanel.open();
        break;
      case 'board-health': await boardHealth.open(); break;
      case 'share-board':
        if (healthDialog.open) healthDialog.close();
        await sharingPanel.open();
        break;
      case 'report-bug': await api.reportBug(); break;
      case 'check-updates': await openUpdates(); break;
      case 'associate-boards':
        if (api.associateBoards) toast(await api.associateBoards() ? 'Windows now uses Frame for .frame boards.' :
          'Choose Frame for .frame files in Windows Settings.', 6500);
        break;
      case 'show-recovery':
        if (healthDialog.open) healthDialog.close();
        await boardRecovery.open();
        break;
      case 'isolate':
        if (organizer.open) organizer.close();
        organization.toggleIsolation();
        items.forEach(syncVideoPlayback);
        board.focus({ preventScroll: true });
        break;
      case 'canvas-only': toggleCanvasOnly(); break;
      case 'zoom-in': zoom(view.scale * 1.25); break;
      case 'zoom-out': zoom(view.scale / 1.25); break;
      case 'zoom-reset': zoom(1); break;
      case 'trim': openLoop(single); break;
      case 'trim-close': closeLoop(); break;
      case 'play': if (loopItem) setPlayback(loopItem, !loopItem.playing); break;
      case 'loop-reset': updateRange([0, 100]); break;
      case 'loop-set-start': if (loopItem) setLoopPoint(0, loopItem.time); break;
      case 'loop-set-end': if (loopItem) setLoopPoint(1, loopItem.time); break;
      case 'loop-replay':
        if (loopItem) {
          seekVideo(loopItem, rangeOf(loopItem)[0]);
          setPlayback(loopItem, true);
        }
        break;
      case 'loop-toggle':
        if (loopItem) {
          const before = historyState();
          loopItem.loopEnabled = !loopItem.loopEnabled;
          applyRange(loopItem);
          refreshLoop();
          changed(before);
        }
        break;
      case 'close': await boardTabs.closeWindow(); break;
      case 'pin': case 'minimize': case 'maximize':
        await api.windowAction(action);
        break;
      case 'conserve-video':
        conserveVideo = !conserveVideo;
        localStorage.setItem('frame.conserveVideo', conserveVideo ? '1' : '0');
        items.forEach(syncVideoPlayback);
        scheduleWebVideoPreviews();
        toast(conserveVideo ? 'Video saver on · Slower group starts, no idle player preload' : 'Video saver off · Adaptive playback');
        break;
      case 'board-menu': {
        const bounds = element('board-title').getBoundingClientRect();
        await api.menu('board', { x: bounds.left, y: bounds.bottom, conserveVideo, restoreTabs: boardTabs.previous, commandShortcut: shortcuts.label('commands'), canUndo: Boolean(undoStack.length), canRedo: Boolean(redoStack.length), helpShortcut: shortcuts.label('help') });
        break;
      }
      case 'help': shortcuts.open(); break;
      case 'preview-reload': await loadVideoPreview(); break;
      case 'dialog-close': value.closest('dialog')?.close(); break;
    }
  } catch (error) {
    toast(String(error.message || error).replace(/^Error invoking remote method '[^']+': Error: /, ''));
  } finally {
    if (boardActions.includes(action)) busy = false;
  }
}

for (const button of document.querySelectorAll('[data-color]')) {
  button.style.setProperty('--swatch', button.dataset.color);
}
inkWidthInput.addEventListener('input', () => {
  if (inkWidthInput.disabled) return;
  inkWidths[inkTool] = inkWidthInput.valueAsNumber;
  inkWidthValue.value = inkWidthInput.value + ' px';
});
element('ink-color').addEventListener('click', event => {
  const picker = event.currentTarget;
  colorPicker.open({
    anchor: picker, title: inkTool === 'marker' ? 'Marker color' : 'Pen color',
    preview: color => setToolSwatch(picker, color),
    cancel: refreshInkOptions,
    apply: color => run('color', color),
  });
});
for (const [field, picker] of Object.entries(notePickers)) {
  picker.addEventListener('click', () => {
    const currentItem = () => selected.size === 1 ? selected.values().next().value : null;
    const item = currentItem();
    const previous = picker.value;
    const cancel = () => {
      clearNoteColorPreview();
      refreshNotePickers(currentItem());
    };
    colorPicker.open({
      anchor: picker, title: field === 'noteFill' ? 'Box color' : 'Text color',
      preview: color => {
        if (currentItem() !== item) return;
        setToolSwatch(picker, color);
        if (item?.type === 'text') previewNoteColor(item, field, color);
      },
      cancel,
      apply: color => {
        if (currentItem() === item && color !== previous.toLowerCase()) applyNoteColor(field, color);
        else cancel();
      },
    });
  });
}
document.addEventListener('click', event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  const menu = button.closest('.status-menu:popover-open');
  if (menu && action !== 'zoom-in' && action !== 'zoom-out') menu.hidePopover();
  run(action, button.dataset.color || button.dataset.shape || button);
});
function refreshIsolationLabel() {
  element('selection-isolation-label').textContent = element('exit-isolation').hidden ? 'Isolate selection' : 'Show all';
}

selectionMenu.addEventListener('beforetoggle', event => {
  if (event.newState !== 'open') return;
  refreshIsolationLabel();
  for (const group of selectionMenu.querySelectorAll('details[open]')) group.open = false;
  selectionMenu.scrollTop = 0;
});
for (const menu of document.querySelectorAll('.status-menu')) {
  const entries = () => [...menu.querySelectorAll('button:not([hidden], :disabled), summary')].filter(entry => entry.getClientRects().length);
  const trigger = document.querySelector(`button[popovertarget="${menu.id}"]`);
  menu.addEventListener('toggle', () => {
    const open = menu.matches(':popover-open');
    trigger?.toggleAttribute('data-open', open);
    if (open && trigger) entries()[0]?.focus();
  });
  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape') return;
    event.stopPropagation();
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const options = entries();
    const index = options.indexOf(document.activeElement);
    const step = event.key === 'ArrowUp' ? -1 : 1;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 :
      (index + step + options.length) % options.length;
    options[next]?.focus();
  });
}

document.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing) return;
  const key = event.key.toLowerCase();
  if (key === 'escape' && gesture?.layouts?.length) {
    event.preventDefault();
    const pointerId = gesture.pointer;
    finishGesture({ type: 'pointercancel', pointerId });
    if (board.hasPointerCapture(pointerId)) board.releasePointerCapture(pointerId);
    return;
  }
  if (pendingAutoLayout && key === 'escape') {
    event.preventDefault();
    cancelPendingAutoLayout();
    return;
  }
  if (layoutGapDrag) {
    event.preventDefault();
    if (key === 'escape') finishLayoutGapDrag(false);
    return;
  }
  if (cornerDrag) {
    event.preventDefault();
    if (key === 'escape') finishCornerDrag(false);
    return;
  }
  const action = shortcuts.action(event);
  const typing = event.target.closest('[contenteditable], input, textarea, select');
  const canInterruptTyping = event.ctrlKey || event.altKey || event.metaKey || /^F\d+$/.test(event.key);
  const modifier = isMac ? event.metaKey : event.ctrlKey;
  const openDialog = document.querySelector('dialog[open]');
  if (action === 'find' && (!typing || canInterruptTyping) && (!openDialog || openDialog === searchDialog)) {
    event.preventDefault();
    if (!event.repeat) run('find');
    return;
  }
  if (openDialog) return;
  if (typing) {
    const sliderUndo = (action === 'undo' || action === 'redo') && event.target.matches('input[type="range"]');
    if (sliderUndo) {
      event.preventDefault();
      if (!event.repeat) run(action);
      return;
    }
    if (editingNote && (key === 'escape' || (key === 'enter' && modifier))) {
      event.preventDefault();
      finishNote(key === 'escape');
      board.focus();
    } else if (editingNote && canInterruptTyping && (action === 'save' || action === 'save-as')) {
      event.preventDefault();
      run(action);
    }
    return;
  }
  if (event.target === board && (key === 'contextmenu' || key === 'f10' && event.shiftKey)) {
    event.preventDefault();
    if (event.repeat) return;
    const rect = board.getBoundingClientRect();
    const card = selected.values().next().value?.node.getBoundingClientRect();
    const x = card ? clamp(card.left + 12, rect.left + 8, rect.right - 8) : rect.left + rect.width / 2;
    const y = card ? clamp(card.top + 12, rect.top + 8, rect.bottom - 8) : rect.top + rect.height / 2;
    openCanvasContext(x, y, Boolean(selected.size || selectedSections.size));
    return;
  }
  if (key === ' ' && !canInterruptTyping && event.target.tagName !== 'BUTTON') {
    event.preventDefault();
    space = true;
    board.classList.add('space');
    return;
  }
  if (key === 'escape') {
    if (document.querySelector('.status-menu:popover-open')) return;
    if (organization.exitIsolation()) {
      event.preventDefault();
      return;
    }
    if (document.body.classList.contains('canvas-only')) {
      event.preventDefault();
      run('canvas-only');
      return;
    }
    if (adjustOpen) {
      event.preventDefault();
      closeAdjustPanel({ restoreView: true });
      return;
    }
    closeLoop();
    setSelection([]);
    setTool('select');
    return;
  }
  if (modifier && event.key === 'Tab' && !event.altKey && boardTabs.count > 1) {
    event.preventDefault();
    if (!event.repeat) run('cycle-tab', event.shiftKey ? -1 : 1);
    return;
  }
  if (!action) return;
  event.preventDefault();
  if (action === 'close' && boardTabs.count > 1) {
    if (!event.repeat) run('close-tab');
    return;
  }
  if (!event.repeat || action.startsWith('zoom')) run(action, action === 'peek' ? { code: event.code } : undefined);
});
function resetSpace() {
  space = false;
  board.classList.remove('space');
}
document.addEventListener('keyup', event => { if (event.key === ' ') resetSpace(); });
window.addEventListener('blur', resetSpace);
document.addEventListener('dragenter', event => {
  event.preventDefault();
  if (canvasLocked || viewer.active) return;
  dragDepth += 1;
  element('drop-target').hidden = false;
});
document.addEventListener('dragover', event => {
  event.preventDefault();
  event.dataTransfer.dropEffect = canvasLocked || viewer.active ? 'none' : 'copy';
});
document.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) element('drop-target').hidden = true;
});

function referenceWebLink(value) {
  const url = URL.parse(value || '');
  return url && ['http:', 'https:'].includes(url.protocol) ? url.href : null;
}

function originalReferenceLink(item) {
  if (!item || item.type === 'text' || item.type === 'drawing') return null;
  return referenceWebLink(item.sourceUrl) || referenceWebLink(item.path);
}

function canSaveOfflinePreview(item) {
  return Boolean(originalReferenceLink(item) && (item.type === 'image' || item.type === 'website' || isVideo(item)));
}

function originalDownloadURL(item) {
  if (!api.importMediaStream || !['image', 'video'].includes(item?.type) || !referenceWebLink(item.path)) return null;
  return referenceWebLink(item.src);
}

let downloadingOriginal = false;
async function saveOriginalReference(item) {
  const source = originalDownloadURL(item);
  if (!source || downloadingOriginal || !items.includes(item)) return;
  const limit = 512 * 1024 * 1024;
  const formats = {
    image: { png: 'png', jpeg: 'jpg', gif: 'gif', webp: 'webp', avif: 'avif', bmp: 'bmp', tiff: 'tiff', 'svg+xml': 'svg' },
    video: { mp4: 'mp4', webm: 'webm', quicktime: 'mov', ogg: 'ogv', 'x-m4v': 'm4v' },
  }[item.type];
  downloadingOriginal = true;
  const loading = 'Downloading original media · Up to 512 MiB…';
  toast(loading, 0);
  try {
    const response = await fetch(source, { credentials: 'omit', signal: AbortSignal.timeout(120000) }).catch(() => null);
    if (!response?.ok || !response.body) throw new Error('This source does not allow Frame to download the original file.');
    if (response.status === 206 || response.headers.has('content-range')) {
      await response.body.cancel();
      throw new Error('Incomplete source. Download in your browser and add the local file.');
    }
    const mime = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    const pathname = new URL(response.url || source).pathname;
    const extension = mime?.startsWith(item.type + '/') && formats[mime.slice(item.type.length + 1)] ||
      ((!mime || mime === 'application/octet-stream') && /\.([a-z0-9]+)$/i.exec(pathname)?.[1].toLowerCase());
    if (!extension || ![...Object.values(formats), ...(item.type === 'image' ? ['jpeg'] : [])].includes(extension)) {
      await response.body.cancel();
      throw new Error('This link did not return an original image or video file.');
    }
    if (Number(response.headers.get('content-length')) > limit) {
      await response.body.cancel();
      throw new Error('Above 512 MiB. Download in your browser and add the local file.');
    }
    const name = imageFilename(item.name, '', extension);
    const media = await api.importMediaStream(response.body, name, limit);
    if (items.includes(item) && media?.type === item.type) {
      replaceReference(item, { ...itemState(item), ...media, sourceUrl: originalReferenceLink(item), offlinePreview: undefined }, item.id);
      toast('Original saved · Save the board to include the file');
    }
  } finally {
    if (element('toast').textContent === loading) element('toast').hidden = true;
    downloadingOriginal = false;
  }
}

function syncOfflineVideoPoster(item) {
  if (!item.offlineImage) return;
  item.offlineImage.hidden = !item.videoFailed && (item.videoHasFrame ||
    item.media instanceof HTMLVideoElement && item.media.readyState >= 2 && item.media.hasAttribute('src'));
}

function refreshImageSource(item, retryOriginal = false) {
  if (retryOriginal) item.failedImageSource = undefined;
  const original = item.src && item.failedImageSource !== item.src ? item.src : undefined;
  const source = original || item.offlinePreview;
  const { media } = item;
  if (!source) {
    media.removeAttribute('src');
    return;
  }
  if (source === media.getAttribute('src')) {
    if (!retryOriginal) return;
    media.removeAttribute('src');
  }
  item.node.querySelector('.error-panel')?.remove();
  media.hidden = false;
  media.src = source;
}

window.addEventListener('online', () => {
  for (const item of items) {
    if (item.type !== 'image' || !referenceWebLink(item.failedImageSource)) continue;
    refreshImageSource(item, true);
  }
});

function refreshOfflinePreview(item) {
  if (item.type === 'website') {
    websiteCards.offlineChanged(item);
  } else if (item.type === 'file') {
    const source = item.offlinePreview || item.filePreviewSnapshot;
    if (source && !isPagedDocument(item.name) && !item.fileThumbnail) showFileThumbnail(item, source);
  } else if (item.type === 'image') {
    refreshImageSource(item, !item.offlinePreview && Boolean(item.failedImageSource));
  } else if (isVideo(item)) {
    if (!item.offlinePreview) {
      item.offlineImage?.remove();
      item.offlineImage = undefined;
      if (item.videoFailed) showMediaError(item, item.videoError);
      return;
    }
    if (!item.offlineImage) {
      item.offlineImage = new Image();
      item.offlineImage.alt = '';
      item.offlineImage.className = 'offline-video-poster';
      item.media.after(item.offlineImage);
    }
    item.offlineImage.src = item.offlinePreview;
    syncOfflineVideoPoster(item);
    if (item.videoFailed) showMediaError(item, item.videoError);
  }
}

async function toggleOfflinePreview(item) {
  if (!canSaveOfflinePreview(item) || savingOfflinePreview || !items.includes(item)) return;
  if (item.offlinePreview) {
    const before = historyState();
    item.offlinePreview = undefined;
    refreshOfflinePreview(item);
    changed(before);
    toast('Offline preview removed');
    return;
  }
  savingOfflinePreview = true;
  refreshStatus();
  const loading = 'Saving offline preview…';
  toast(loading, 0);
  let source;
  try {
    const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    source = await exportCardSource(item, selectionVideoFrame, probe);
    if (!source && item.type === 'website' && api.captureWebsite && item.path.startsWith('https:')) {
      const image = new Image();
      image.src = 'data:image/jpeg;base64,' + await api.captureWebsite(item.path);
      await image.decode();
      source = image;
    }
    if (!source) throw new Error('No preview is available to save. Open the reference and try again once it loads.');
    const preview = await encodeOfflinePreview(source);
    if (!items.includes(item)) return;
    const before = historyState();
    item.offlinePreview = preview;
    refreshOfflinePreview(item);
    changed(before);
    toast('Offline preview saved · Save the board to share it');
  } finally {
    if (source instanceof ImageBitmap) source.close();
    if (element('toast').textContent === loading) element('toast').hidden = true;
    savingOfflinePreview = false;
    refreshStatus();
  }
}

function droppedLinks(transfer) {
  const urls = type => transfer.getData(type).split(/\r?\n/).map(line => line.trim()).filter(line => /^https?:\/\/\S+$/i.test(line));
  const uri = urls('text/uri-list');
  const moz = urls('text/x-moz-url-data').concat(urls('text/x-moz-url').slice(0, 1));
  const text = urls('text/plain');
  const download = /^(application|image|video|audio|model)\/[^:]+:[^:]*:(https?:\/\/\S+)$/i.exec(transfer.getData('DownloadURL'));
  const fragment = document.createElement('template');
  fragment.innerHTML = transfer.getData('text/html');
  const href = fragment.content.querySelector('a[href]')?.getAttribute('href');
  const links = [...new Set([...uri, ...moz, ...text, href].map(referenceWebLink).filter(Boolean))];
  const media = fragment.content.querySelector('img[src], video[src], video[poster]');
  const fromPinterest = [media?.getAttribute('src'), media?.getAttribute('poster'), ...links]
    .some(link => /^https:\/\/(i|v1)\.pinimg\.com\//i.test(link || ''));
  const pinterestHref = fromPinterest && /^\/(?!\/)/.test(href || '') ? new URL(href, 'https://www.pinterest.com/').href : null;
  const boardLink = links.find(couldBePinterestBoard) || (couldBePinterestBoard(pinterestHref) ? pinterestHref : null);
  if (boardLink) return [{ url: boardLink }];
  const pin = links.find(isPinterestLink) || (isPinterestLink(pinterestHref) ? pinterestHref : null);
  const socialPost = pin || links.find(isXPostLink);
  if (socialPost) return [{ url: socialPost, type: fragment.content.querySelector('video') ? 'webvideo' : undefined }];
  const post = links.find(link => {
    const { hostname, pathname } = new URL(link);
    const host = hostname.replace(/^(www|m)\./, '');
    return (host === 'youtu.be' || host === 'dai.ly') && pathname.length > 1 ||
      host === 'youtube.com' && /^\/(watch|shorts|live|embed)\b/.test(pathname) ||
      /^(?:(?:vm|vt)\.)?tiktok\.com$/.test(host) && /\/(?:video\/|t\/|[\w-]+\/$)/.test(pathname) ||
      host === 'vimeo.com' && /\/\d{6,}/.test(pathname) ||
      host === 'dailymotion.com' && pathname.includes('/video/') ||
      host === 'facebook.com' && /\/(reel|watch|videos)\b/.test(pathname) ||
      host === 'instagram.com' && pathname.startsWith('/reel/');
  });
  if (post) return [{ url: post, type: 'webvideo' }];
  const documents = links.filter(link => isPagedDocument(new URL(link).pathname));
  if (documents.length) return documents.slice(0, 20).map(url => ({ url }));
  if (download?.[1].toLowerCase() === 'application') return [{ url: download[2] }];
  for (const type of ['video', 'audio', 'image']) {
    const selector = type === 'image' ? 'img[src]' : type + '[src], ' + type + ' source[src]';
    const media = fragment.content.querySelector(selector);
    const source = media?.getAttribute('src');
    if (!source) continue;
    try {
      const url = new URL(source, links[0]);
      const sourceUrl = referenceWebLink(media.closest('a[href]')?.getAttribute('href') || href);
      if (['http:', 'https:'].includes(url.protocol)) return [{ url: url.href, type, sourceUrl: sourceUrl === url.href ? null : sourceUrl }];
    } catch {
      // An unresolvable relative URL cannot be imported by itself.
    }
  }
  if (download) return [{ url: download[2], type: download[1].toLowerCase() }];
  return links.slice(0, 20).map(url => ({ url }));
}

document.addEventListener('drop', event => {
  event.preventDefault();
  dragDepth = 0;
  element('drop-target').hidden = true;
  run('drop', {
    point: screenPoint(event),
    files: Array.from(event.dataTransfer.files),
    links: droppedLinks(event.dataTransfer),
  });
});

function refreshWindow({ pinned, maximized }) {
  const pin = element('pin');
  pin.setAttribute('aria-pressed', String(pinned));
  pin.querySelector('svg').classList.toggle('ui-icon--solid', pinned);
  const maximize = element('maximize');
  maximize.dataset.tip = maximize.title = maximized ? 'Restore' : 'Maximize';
  maximize.setAttribute('aria-label', maximize.title);
  setIcon(maximize.querySelector('i'), maximized ? 'restore' : 'square');
}
for (const button of document.querySelectorAll('button[title]')) {
  button.dataset.tip = button.title;
  if (button.closest('.titlebar')) button.dataset.tipSide = 'bottom';
}
api.onWindowState(refreshWindow);
api.onCommand((action, value) => {
  if (action.startsWith('canvas:')) {
    const point = canvasContextPoint;
    canvasContextPoint = undefined;
    run(action.slice('canvas:'.length), { point });
  } else if (action.startsWith('source:')) {
    const source = canvasContextSource;
    canvasContextSource = null;
    if (items.includes(source)) run(action.slice('source:'.length), { source });
  } else run(action, value);
});
api.onFilesDropped?.(({ paths, x, y }) => run('drop', { files: paths, point: screenPoint({ clientX: x, clientY: y }) }));
api.getWindowState().then(refreshWindow).catch(error => toast(error.message));
renderView();
refreshStatus();
async function reopenAfterUpdate() {
  try {
    const path = await api.startupBoard?.();
    if (path) await run('open-path', path);
  } catch (error) {
    toast(String(error));
  }
  await boardRecovery.offer(() => !busy && !items.length && !document.querySelector('dialog[open]'));
  if (!api.installedRelease) return;
  try {
    installedRelease ||= await api.installedRelease();
    if (!installedRelease.justUpdated || busy || document.querySelector('dialog[open]')) return;
    const version = element('updates-version');
    version.textContent = 'Installed version ' + installedRelease.version;
    version.hidden = false;
    element('updates-status').textContent = 'Frame has been updated.';
    showUpdateNotes(installedRelease);
    updatesDialog.showModal();
  } catch {
    // Notes remain available the next time Check Update is opened.
  }
}
void reopenAfterUpdate();
