'use strict';

// Selection, section membership and transforms share the foreground scene.
// Pointer capture, menus and rendering stay with the canvas in renderer.js.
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
