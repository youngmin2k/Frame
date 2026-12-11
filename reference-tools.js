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

function justifiedReferenceLayout(units, width, gap, keepOrder = false) {
  const ordered = keepOrder ? units : [...units].sort((a, b) => (a.orderY ?? a.y) - (b.orderY ?? b.y) ||
    (a.orderX ?? a.x) - (b.orderX ?? b.x));
  const count = ordered.length;
  const ratios = ordered.map(unit => unit.width / unit.height);
  const heights = ordered.map(unit => unit.height).sort((a, b) => a - b);
  const middle = Math.floor(count / 2);
  const targetHeight = Math.min(width, (heights[middle] + heights[Math.floor((count - 1) / 2)]) / 2);
  const costs = Array(count + 1).fill(Infinity);
  const rows = Array(count);
  costs[count] = 0;

  // Pick row breaks together so an earlier row can leave room for a short last row.
  for (let first = count - 1; first >= 0; first--) {
    let ratio = 0;
    let minHeight = 1;
    for (let last = first; last < count; last++) {
      const available = width - (last - first) * gap;
      if (available <= 0) break;
      ratio += ratios[last];
      minHeight = Math.max(minHeight, ordered[last].minHeight ?? 1 / ratios[last]);
      const fullHeight = available / ratio;
      if (fullHeight < minHeight) break;
      const lastRow = last + 1 === count;
      const height = lastRow ? Math.min(fullHeight, Math.max(minHeight, targetHeight)) : fullHeight;
      const unused = (available - height * ratio) / width;
      const cost = Math.log(height / targetHeight) ** 2 + unused ** 2 + costs[last + 1];
      if (cost < costs[first]) {
        costs[first] = cost;
        rows[first] = { end: last + 1, height };
      }
      // Once a viable row is this short, adding more cards only shrinks it further.
      if (rows[first] && height < targetHeight / 2) break;
    }
  }
  if (!rows[0]) return null;
  const positions = [];
  let y = 0;
  let right = 0;
  for (let first = 0; first < count;) {
    const { end, height } = rows[first];
    let x = 0;
    for (let index = first; index < end; index++) {
      const unit = ordered[index];
      positions.push({ unit, x, y, scale: height / unit.height });
      x += height * ratios[index] + gap;
    }
    right = Math.max(right, x - gap);
    y += height + gap;
    first = end;
  }
  return { positions, width: right, height: y - gap };
}

function referenceLayoutRows(units) {
  const rows = [];
  const ordered = [...units].sort((a, b) => a.y - b.y || a.x - b.x);
  for (const unit of ordered) {
    const row = rows.at(-1);
    if (!row || unit.y - row[0].y > .25) rows.push([unit]);
    else row.push(unit);
  }
  return rows.map(row => row.sort((a, b) => a.x - b.x));
}

function referenceLayoutInsertion(rows, point, gap) {
  let nearest = Infinity;
  let rowIndex = 0;
  for (const [index, row] of rows.entries()) {
    const top = row[0].y;
    const bottom = row.reduce((max, unit) => Math.max(max, unit.y + unit.height), top);
    const distance = Math.max(top - point.y, point.y - bottom, 0);
    if (distance < nearest) { nearest = distance; rowIndex = index; }
  }
  const row = rows[rowIndex];
  const next = row.findIndex(unit => point.x < unit.x + unit.width / 2);
  const column = next < 0 ? row.length : next;
  const previous = row[column - 1];
  const following = row[column];
  const x = previous && following ? (previous.x + previous.width + following.x) / 2 :
    previous ? previous.x + previous.width + gap / 2 : following.x - gap / 2;
  return { rowIndex, column, x, y: row[0].y, height: row.reduce((max, unit) => Math.max(max, unit.height), 0) };
}

function referenceGapLayout(units, maximumGap) {
  if (units.length < 2) return null;
  const tolerance = .25;
  const rows = referenceLayoutRows(units);
  let gap;
  const accept = value => {
    if (value < -tolerance || value > maximumGap + tolerance) return false;
    gap ??= Math.max(0, Math.min(maximumGap, value));
    return Math.abs(value - gap) <= tolerance;
  };
  for (const [rowIndex, row] of rows.entries()) {
    const first = row[0];
    if (Math.abs(first.x - rows[0][0].x) > tolerance) return null;
    const previousRow = rows[rowIndex - 1]?.[0];
    if (previousRow && !accept(first.y - previousRow.y - previousRow.height)) return null;
    for (const [column, unit] of row.entries()) {
      if (Math.abs(unit.height - first.height) > tolerance) return null;
      const previous = row[column - 1];
      if (previous && !accept(unit.x - previous.x - previous.width)) return null;
    }
  }
  return { rows, gap };
}

function referenceGapLimits(layout, section, obstacles, maximumGap) {
  let low = -layout.gap;
  let high = maximumGap - layout.gap;
  const overlap = (start, end, obstacleStart, obstacleEnd, step) => {
    if (step) return [(obstacleStart - end) / step, (obstacleEnd - start) / step];
    return start < obstacleEnd && end > obstacleStart ? [-Infinity, Infinity] : null;
  };
  for (const [rowIndex, row] of layout.rows.entries()) {
    for (const [column, unit] of row.entries()) {
      if (!column && !rowIndex) continue;
      const right = unit.x + unit.width;
      const bottom = unit.y + unit.height;
      if (section) {
        if (column) high = Math.min(high, Math.max(0, (section.x + section.width - right) / column));
        if (rowIndex) high = Math.min(high, Math.max(0, (section.y + section.height - bottom) / rowIndex));
      }
      for (const box of obstacles) {
        const x = overlap(unit.x, right, box.x, box.x + box.width, column);
        if (!x || x[1] <= low || x[0] >= high) continue;
        const y = overlap(unit.y, bottom, box.y, box.y + box.height, rowIndex);
        if (!y) continue;
        const enter = Math.max(x[0], y[0]);
        const exit = Math.min(x[1], y[1]);
        if (enter >= exit) continue;
        // Keep the current arrangement valid even if it already overlaps an object.
        if (enter >= 0) high = Math.min(high, enter);
        else if (exit <= 0) low = Math.max(low, exit);
      }
    }
  }
  return { min: layout.gap + low, max: layout.gap + high };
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
