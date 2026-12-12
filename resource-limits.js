'use strict';

// Scale just the artwork. User-entered margins are measured in output pixels.
function fitRaster(width, height, maxPixels, padding = 0) {
  const size = scale => ({
    width: Math.max(1, Math.ceil(width * scale)) + 2 * padding,
    height: Math.max(1, Math.ceil(height * scale)) + 2 * padding,
    scale,
  });
  const valid = ({width: w, height: h}) => w <= 16384 && h <= 16384 && w * h <= maxPixels;
  if (![width, height, maxPixels, padding].every(Number.isFinite) || width <= 0 || height <= 0 ||
      !Number.isInteger(padding) || padding < 0 || !valid(size(0))) return null;
  if (valid(size(1))) return size(1);
  let low = 0, high = 1;
  for (let i = 0; i < 48; i++) {
    const mid = (low + high) / 2;
    if (valid(size(mid))) low = mid;
    else high = mid;
  }
  return low ? size(low) : null;
}

function pinterestSelection(pins, existing, limit) {
  const pinKey = url => {
    if (!isPinterestLink(url)) return null;
    const u = new URL(url);
    return u.pathname.match(/\/pin\/(?:[^/]+--)?(\d{5,25})(?:\/|$)/)?.[1] || u.searchParams.get('id');
  };
  const seen = new Set(existing.map(item => pinKey(originalReferenceLink(item))).filter(Boolean));
  const added = [];
  let duplicates = 0;
  for (const pin of pins.slice(0, limit)) {
    const id = pinKey(originalReferenceLink(pin));
    if (id && seen.has(id)) { duplicates++; continue; }
    if (id) seen.add(id);
    added.push(pin);
  }
  return { added, duplicates };
}

// Process a bounded number of overlapping regions even on very large sheets.
// The regular pass remains available for words crossing a tile boundary.
function recognitionTiles(width, height) {
  if (!(width > 0 && height > 0) || width * height <= 3_200_000 && Math.max(width, height) <= 2304) return [];
  let cols = 1, rows = 1;
  while (true) {
    const w = width / cols, h = height / rows;
    if (w <= 1600 && h <= 1600) break;
    if (w >= h) {
      if ((cols + 1) * rows > 12) break;
      cols++;
    } else {
      if ((rows + 1) * cols > 12) break;
      rows++;
    }
  }
  const regions = [];
  for (let i = 0; i < rows; i++) for (let j = 0; j < cols; j++) {
    const x = Math.max(0, Math.floor(width*j/cols) - 64);
    const y = Math.max(0, Math.floor(height*i/rows) - 64);
    regions.push([x, y, Math.min(width, Math.ceil(width*(j+1)/cols)+64)-x,
      Math.min(height, Math.ceil(height*(i+1)/rows)+64)-y]);
  }
  return regions;
}

function mergeRecognition(parts) {
  const lines = new Map();
  for (const text of parts) for (const line of text.split(/\r?\n/)) {
    const clean = line.trim().replace(/\s+/gu, ' ');
    if (clean) lines.set(clean.toLowerCase(), clean);
  }
  return [...lines.values()].join(' ');
}
