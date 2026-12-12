'use strict';

// Membership of a board is independent of whether an image is currently mounted.
// In particular, search, OCR and exports must still work on parked images.
function onBoard(item) {
  return Boolean(item && (item.parked || item.overview || item.node.isConnected));
}

function overviewTarget(cards, point) {
  // Reverse paint order picks the topmost card when images overlap.
  return cards.findLast(card => card.overview && !card.node.hidden &&
    point.x >= card.x && point.x <= card.x + card.width && point.y >= card.y && point.y <= card.y + card.height);
}

function createImageViewport(board, world, view, items) {
  const margin = 450;
  let width = board.clientWidth;
  let height = board.clientHeight;
  let scheduled = 0;
  const dirty = new Set();
  const overview = createImageOverview(world, view, items, invalidate);

  function invalidate() {
    scheduled ||= requestAnimationFrame(flush);
  }

  function near(item) {
    if (item.autoSize) return true;
    if (item.node.hidden) return false;
    const { x, y, scale } = view;
    return item.x * scale + x <= width + margin && (item.x + item.width) * scale + x >= -margin &&
      item.y * scale + y <= height + margin && (item.y + item.height) * scale + y >= -margin;
  }

  function update(item, pending) {
    const mount = near(item);
    if (item.parked === !mount || !mount && item.node.contains(document.activeElement)) return;
    item.parked = !mount;
    if (!mount) item.node.remove();
    else if (pending) pending.push(item);
    else world.append(item.node);
  }

  function flush() {
    scheduled = 0;
    for (const item of dirty) update(item);
    dirty.clear();
    overview.refresh(width, height);
  }

  function cameraChanged() {
    if (scheduled) cancelAnimationFrame(scheduled);
    scheduled = 0;
    dirty.clear();
    // A jump to Fit All may reveal thousands of cards at once. Decide which
    // cards belong to shared layers before inserting their individual nodes.
    const pending = [];
    for (const item of items) if (item.type === 'image') update(item, pending);
    overview.refresh(width, height);
    for (const item of pending) if (!item.overview && !item.node.isConnected) world.append(item.node);
  }

  new ResizeObserver(() => {
    width = board.clientWidth;
    height = board.clientHeight;
    cameraChanged();
  }).observe(board);

  return {
    cameraChanged,
    add(item) {
      item.parked = true;
      update(item);
    },
    invalidate,
    moved(item) {
      if (!onBoard(item)) return;
      dirty.add(item);
      scheduled ||= requestAnimationFrame(flush);
      overview.position(item);
    },
    remove(item) {
      dirty.delete(item);
      item.parked = false;
      overview.remove(item);
    },
  };
}
