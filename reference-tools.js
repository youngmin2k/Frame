'use strict';

const referenceTagLimit = 20;
const offlinePreviewLimit = 1024 * 1024;
const sectionCardGap = 12;
const sectionCardPadding = 24;
const referenceSnapRelease = 11;

function validOfflinePreview(value) {
  return typeof value === 'string' && value.length <= offlinePreviewLimit &&
    /^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(value);
}

async function encodeOfflinePreview(source, maxSide = 1600, maxBytes = offlinePreviewLimit) {
  const [width, height] = exportSourceSize(source);
  if (!width || !height) throw new Error('Wait for the preview to load first.');
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('This preview could not be encoded.');
  let scale = Math.min(1, maxSide / Math.max(width, height));
  for (let attempt = 0; attempt < 4; attempt++) {
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', .88));
    if (!blob || blob.type !== 'image/webp') throw new Error('This preview could not be encoded.');
    if (blob.size <= (maxBytes - 32) * 0.75) {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
    }
    scale *= .72;
  }
  throw new Error('This preview is too large to store offline.');
}

function normalizeReferenceTags(tags) {
  if (!Array.isArray(tags)) return [];
  const unique = new Map();
  for (const value of tags) {
    if (typeof value !== 'string') continue;
    const tag = Array.from(value.trim().replace(/\s+/gu, ' ')).slice(0, 40).join('');
    if (tag && !unique.has(tag.toLowerCase())) unique.set(tag.toLowerCase(), tag);
  }
  return [...unique.values()];
}

function distributedReferencePositions(cards, axis) {
  if (cards.length < 3) return [];
  const size = axis === 'x' ? 'width' : 'height';
  const ordered = [...cards].sort((a, b) => a[axis] - b[axis] || b[size] - a[size]);
  const first = ordered[0];
  const end = card => card[axis] + card[size];
  const last = ordered.reduce((outer, card) => end(card) >= end(outer) ? card : outer);
  if (first === last) return [];
  const total = ordered.reduce((sum, card) => sum + card[size], 0);
  const spacing = (end(last) - first[axis] - total) / (ordered.length - 1);
  if (ordered.some(card => card[size] + spacing < 0)) return [];
  let cursor = end(first) + spacing;
  return ordered.filter(card => card !== first && card !== last).map(item => {
    const position = { item, x: item.x, y: item.y, [axis]: cursor };
    cursor += item[size] + spacing;
    return position;
  });
}

function alignedReferencePositions(cards, axis, anchor) {
  const size = axis === 'x' ? 'width' : 'height';
  const start = cards.reduce((min, card) => Math.min(min, card[axis]), Infinity);
  const end = cards.reduce((max, card) => Math.max(max, card[axis] + card[size]), -Infinity);
  const target = start + (end - start) * anchor;
  return cards.map(item => ({ item, x: item.x, y: item.y, [axis]: target - item[size] * anchor }));
}

function arrangedReferencePositions(cards, mode, gap) {
  if (mode === 'masonry') {
    const { left, top } = boundsOf(cards);
    const { positions } = masonryLayout(cards, gap);
    return positions.map(({ item, x, y }) => ({ item, x: left + x, y: top + y }));
  }
  if (mode === 'horizontal' || mode === 'vertical') {
    return distributedReferencePositions(cards, mode === 'horizontal' ? 'x' : 'y');
  }

  const { left, top } = boundsOf(cards);
  const ordered = [...cards].sort(mode === 'row' ? (a, b) => a.x - b.x || a.y - b.y : (a, b) => a.y - b.y || a.x - b.x);
  const columns = mode === 'row' ? cards.length : mode === 'column' ? 1 : Math.ceil(Math.sqrt(cards.length));
  const widths = Array(columns).fill(0);
  const heights = Array(Math.ceil(cards.length / columns)).fill(0);
  ordered.forEach((item, index) => {
    const column = index % columns;
    const row = Math.floor(index / columns);
    widths[column] = Math.max(widths[column], item.width);
    heights[row] = Math.max(heights[row], item.height);
  });
  const offsets = (sizes, origin) => sizes.map(size => {
    const position = origin;
    origin += size + gap;
    return position;
  });
  const x = offsets(widths, left);
  const y = offsets(heights, top);
  return ordered.map((item, index) => ({ item, x: x[index % columns], y: y[Math.floor(index / columns)] }));
}

function referenceSnapTarget(start, end, crossStart, crossEnd, candidates, axis, scale, previous) {
  const tolerance = 7 / scale;
  const release = referenceSnapRelease / scale;
  const reach = 160 / scale;
  let best = null;
  let bestScore = Infinity;
  let bestCrossGap = Infinity;
  let before = null;
  let after = null;
  const center = (start + end) / 2;
  const sharesLane = (card, neighbor) => {
    if (card.section) return false;
    let low = Math.max(crossStart, card.crossStart);
    let high = Math.min(crossEnd, card.crossEnd);
    let smallest = Math.min(crossEnd - crossStart, card.crossEnd - card.crossStart);
    if (neighbor) {
      low = Math.max(low, neighbor.crossStart);
      high = Math.min(high, neighbor.crossEnd);
      smallest = Math.min(smallest, neighbor.crossEnd - neighbor.crossStart);
    }
    return high - low >= smallest / 2;
  };
  const consider = (offset, crossGap, kind, a, b, source, target) => {
    const held = previous?.kind === kind && previous.a === a && previous.b === b &&
      previous.source === source && (kind !== 'align' || previous.target === target);
    const distance = Math.abs(offset);
    if (distance > (held ? release : tolerance)) return;
    const score = held ? -1 : distance;
    if (score > bestScore || score === bestScore && crossGap >= bestCrossGap) return;
    bestScore = score;
    bestCrossGap = crossGap;
    best = { offset, kind, a, b, source, target };
  };
  // The axis records are projected once at drag start. Each move scans them at most twice.
  const anchors = [start, center, end];
  for (const card of candidates[axis]) {
    const crossGap = Math.max(0, card.crossStart - crossEnd, crossStart - card.crossEnd);
    if (crossGap > reach) continue;
    if (card.end >= start - release && card.start <= end + release) {
      for (let source = 0; source < anchors.length; source++) {
        const target = card.anchors[source];
        consider(target - anchors[source], crossGap, 'align', card, null, source, target);
      }
      if (start >= card.end - release) consider(card.end - start, crossGap, 'align', card, null, 0, card.end);
      if (end <= card.start + release) consider(card.start - end, crossGap, 'align', card, null, 2, card.start);
    }
    if (!sharesLane(card)) continue;
    if (card.end <= start + release && (!before || card.end > before.end)) before = card;
    if (card.start >= end - release && (!after || card.start < after.start)) after = card;
  }

  const size = end - start;
  if (before && after && after.start - before.end > size && sharesLane(before, after)) {
    const target = (before.end + after.start - size) / 2;
    consider(target - start, 0, 'between', before, after, 0, target);
  }
  let outerBefore = null;
  let outerAfter = null;
  for (const card of (before || after ? candidates[axis] : [])) {
    if (before && card.end < before.start && (!outerBefore || card.end > outerBefore.end) && sharesLane(card, before)) outerBefore = card;
    if (after && card.start > after.end && (!outerAfter || card.start < outerAfter.start) && sharesLane(card, after)) outerAfter = card;
  }
  if (outerBefore) {
    const target = before.end + before.start - outerBefore.end;
    consider(target - start, 0, 'after', outerBefore, before, 0, target);
  }
  if (outerAfter) {
    const target = after.start - (outerAfter.start - after.end) - size;
    consider(target - start, 0, 'before', after, outerAfter, 0, target);
  }
  return best;
}

function masonryOrder(cards) {
  return [...cards].sort((a, b) => a.y - b.y || a.x - b.x);
}

function boxesOverlap(a, b) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

function nearestSectionPlacement(group, box, residents) {
  const maxX = box.x + box.width - group.width;
  const maxY = box.y + box.height - group.height;
  if (maxX < box.x || maxY < box.y) return null;
  if (group.x >= box.x && group.x <= maxX && group.y >= box.y && group.y <= maxY &&
    !residents.some(item => boxesOverlap(group, item))) return { x: group.x, y: group.y };

  const obstacles = residents.map(item => ({
    left: item.x - group.width, right: item.x + item.width,
    top: item.y - group.height, bottom: item.y + item.height,
  })).sort((a, b) => a.top - b.top);
  const preferredX = clamp(group.x, box.x, maxX);
  const preferredY = clamp(group.y, box.y, maxY);
  const columns = new Set([preferredX, box.x, maxX]);
  for (const { left, right } of obstacles) {
    if (left > box.x && left < maxX) columns.add(left);
    if (right > box.x && right < maxX) columns.add(right);
  }
  let best = null;
  let distance = Infinity;
  for (const x of [...columns].sort((a, b) => Math.abs(group.x - a) - Math.abs(group.x - b))) {
    const dxSquared = (x - group.x) ** 2;
    if (dxSquared >= distance) break;
    const consider = y => {
      const next = dxSquared + (y - group.y) ** 2;
      if (next >= distance) return;
      best = { x, y };
      distance = next;
    };
    let freeFrom = box.y;
    // At each candidate column, merge the blocked y intervals as we scan them.
    for (const { left, right, top, bottom } of obstacles) {
      if (x <= left || x >= right || bottom <= freeFrom) continue;
      if (top >= freeFrom) consider(clamp(preferredY, freeFrom, Math.min(top, maxY)));
      freeFrom = bottom;
      if (freeFrom > maxY) break;
    }
    if (freeFrom <= maxY) consider(Math.max(freeFrom, preferredY));
  }
  return best;
}

function expandedSectionPlacement(group, box, residents, neighbors) {
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const padding = sectionCardPadding;
  const outside = boundsOf([box, ...residents]);
  const candidates = [
    { x: Math.max(right + padding, outside.right + sectionCardGap), y: clamp(group.y, box.y, Math.max(box.y, bottom - group.height - padding)) },
    { x: clamp(group.x, box.x, Math.max(box.x, right - group.width - padding)), y: Math.max(bottom + padding, outside.bottom + sectionCardGap) },
  ];
  let best = null;
  let addedArea = Infinity;
  for (const position of candidates) {
    const width = Math.max(box.width, position.x + group.width + (position.x >= right ? padding : 0) - box.x);
    const height = Math.max(box.height, position.y + group.height + (position.y >= bottom ? padding : 0) - box.y);
    const area = width * height - box.width * box.height;
    if (area >= addedArea) continue;
    const addedRight = { x: right, y: box.y, width: width - box.width, height };
    const addedBottom = { x: box.x, y: bottom, width: box.width, height: height - box.height };
    if (neighbors.some(item =>
      (addedRight.width > 0 && boxesOverlap(addedRight, item)) || (addedBottom.height > 0 && boxesOverlap(addedBottom, item)))) continue;
    best = { ...position, box: { ...box, width, height } };
    addedArea = area;
  }
  return best;
}

function packMasonry(cards, width, gap) {
  // Each span records the first clear y coordinate across that part of the row.
  const skyline = [{ left: 0, right: width + gap, bottom: 0 }];
  let right = 0;
  let bottom = 0;
  const positions = cards.map(item => {
    const spanWidth = item.width + gap;
    let index = 0;
    let end = 0;
    let y = Infinity;
    for (let i = 0; i < skyline.length && skyline[i].left + spanWidth <= width + gap + 1e-8; i++) {
      const edge = skyline[i].left + spanWidth;
      let depth = skyline[i].bottom;
      let j = i;
      while (skyline[j].right < edge - 1e-8 && depth < y) {
        j++;
        depth = Math.max(depth, skyline[j].bottom);
      }
      if (depth >= y) continue;
      index = i;
      end = j;
      y = depth;
      if (y === 0) break;
    }
    const x = skyline[index].left;
    const edge = Math.min(width + gap, x + spanWidth);
    const covered = skyline[end];
    const occupied = { left: x, right: edge, bottom: y + item.height + gap };
    const tail = covered.right - edge > 1e-8 ? [{ left: edge, right: covered.right, bottom: covered.bottom }] : [];
    skyline.splice(index, end - index + 1, occupied, ...tail);
    right = Math.max(right, x + item.width);
    bottom = Math.max(bottom, y + item.height);
    return { item, x, y };
  });
  return { positions, width: right, height: bottom };
}

function masonryLayout(cards, gap) {
  const ordered = masonryOrder(cards);
  const area = cards.reduce((sum, item) => sum + (item.width + gap) * (item.height + gap), 0);
  const minWidth = cards.reduce((max, item) => Math.max(max, item.width), 0);
  const oneRow = cards.reduce((sum, item) => sum + item.width + gap, -gap);
  const target = Math.sqrt(area * 1.25);
  let best;
  let lowest = Infinity;
  for (const factor of [.8, 1, 1.25, 1.6]) {
    const layout = packMasonry(ordered, Math.max(minWidth, Math.min(oneRow, target * factor)), gap);
    const cost = layout.width * layout.height * (1 + .4 * Math.abs(Math.log(layout.width / layout.height / 1.25)));
    if (cost >= lowest) continue;
    best = layout;
    lowest = cost;
  }
  return best;
}

function fitMasonry(cards, box, gap) {
  const padding = Math.min(sectionCardPadding, box.width / 6, box.height / 6);
  const width = box.width - 2 * padding;
  const height = box.height - 2 * padding;
  const widest = cards.reduce((max, item) => Math.max(max, item.width), 0);
  const stack = cards.reduce((sum, item) => sum + item.height + gap, -gap);
  const maxScale = Math.min(1, width / widest);
  let low = Math.min(maxScale, height / stack);
  let high = maxScale;
  let layout = packMasonry(cards, Math.max(widest, width / high), gap);
  if (layout.height * high > height + 1e-8) {
    layout = packMasonry(cards, width / low, gap);
    for (let attempt = 0; attempt < 10 && high - low > .0001; attempt++) {
      const scale = (low + high) / 2;
      const trial = packMasonry(cards, width / scale, gap);
      if (trial.height * scale <= height + 1e-8) {
        low = scale;
        layout = trial;
      } else high = scale;
    }
  } else low = high;
  return layout.positions.map(({ item, x, y }) => ({ start: item.start, scale: low,
    x: box.x + padding + x * low, y: box.y + padding + y * low }));
}

function sectionMasonry(cards, box, fixed, gap = sectionCardGap) {
  if (!cards.length) return [];
  const dimensions = cards.map(start => {
    const scale = start.sectionScale || 1;
    return { start, width: start.width / scale, height: start.height / scale };
  });
  const fit = room => fitMasonry(dimensions, room, gap);
  if (!fixed) return fit(box);
  const right = box.x + box.width;
  const bottom = box.y + box.height;
  const rooms = [
    { ...box, height: fixed.top - box.y },
    { ...box, y: fixed.bottom, height: bottom - fixed.bottom },
    { ...box, width: fixed.left - box.x },
    { ...box, x: fixed.right, width: right - fixed.right },
  ];
  let best = [];
  for (const room of rooms) {
    if (room.width <= 0 || room.height <= 0) continue;
    const layout = fit(room);
    if (!best.length || layout[0].scale > best[0].scale) best = layout;
  }
  return best;
}
