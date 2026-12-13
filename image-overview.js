'use strict';

// At Fit All a large board can have thousands of tiny images on screen at once.
// Paint long runs of tiny photos on shared layers. A matching SVG hit region
// preserves gaps and stacking without mounting thousands of empty DOM targets.
// Editing and export always use the original media.
function createImageOverview(world, view, items, invalidate) {
  const layers = [];
  const previews = new Map();
  const failed = new WeakSet();
  const queue = new Set();
  let decoding = 0;
  let paintFrame = 0;
  let lastPaint = 0;
  const overscan = 192;
  let settleTimer;
  let settled = false;
  let width, height, radius;
  let geometryDirty = false;
  let nativeEnabled = false;
  let largeOverview = false;
  let nativeScope;

  function eligible(item, pixels) {
    return item.type === 'image' && !item.parked && !item.node.hidden && !item.autoSize &&
      !item.adjustments && !item.blendMode && !item.imageView && !item.palette?.length &&
      !item.media.hidden && !item.failedImageSource && !failed.has(item) &&
      !item.node.classList.contains('single') && !item.node.hasAttribute('data-grayscale') &&
      Math.max(item.width, item.height) * pixels <= 112 &&
      /\.(jpe?g|png|bmp)$/i.test(item.path) && !/^https?:/i.test(item.path);
  }

  function restore(item, entry, removing = false) {
    delete item.overviewDimensions;
    entry.bitmap?.close();
    queue.delete(item);
    previews.delete(item);
    if (!previews.size) {
      nativeScope?.abort();
      nativeScope = undefined;
    }
    item.overview = false;
    item.node.prepend(item.imageWindow);
    if (!removing && !item.parked && !item.node.isConnected) world.append(item.node);
  }

  function paint(time) {
    // While loading, batch thumbnail updates. Camera and geometry changes
    // always paint synchronously, and the final batch is never deferred.
    if (queue.size && time && time - lastPaint < 100) {
      paintFrame = requestAnimationFrame(paint);
      return;
    }
    lastPaint = time || 0;
    paintFrame = 0;
    for (const { canvas, cards, camera } of layers) {
      const context = canvas.getContext('2d');
      const sx = canvas.width / width, sy = canvas.height / height;
      context.setTransform(sx, 0, 0, sy, 0, 0);
      context.clearRect(0, 0, width, height);
      for (const item of cards) {
        const entry = previews.get(item);
        if (!entry?.bitmap && !entry?.atlas) continue;
        const { bitmap: thumb, sourceWidth, sourceHeight } = entry;
        const { scale } = camera;
        const ratio = Math.min(item.width / sourceWidth, item.height / sourceHeight) * scale;
        const w = sourceWidth * ratio, h = sourceHeight * ratio;
        const x = camera.x + (item.x + item.width / 2) * scale - w / 2;
        const y = camera.y + (item.y + item.height / 2) * scale - h / 2;
        if (x + w <= 0 || y + h <= 0 || x >= width || y >= height) continue;
        const corner = Math.min(radius * scale, w / 2, h / 2);
        if (corner >= .5) {
          context.save();
          context.beginPath();
          context.roundRect(x, y, w, h, corner);
          context.clip();
        }
        if (thumb) context.drawImage(thumb, x, y, w, h);
        else context.drawImage(entry.atlas, 0, 32 * entry.row, 32, 32, x, y, w, h);
        if (corner >= .5) context.restore();
      }
    }
  }

  async function decode(item, entry) {
    decoding++;
    try {
      const image = item.media;
      // Keep a bounded number of decodes in flight when zooming out.
      if (!image.naturalWidth) image.loading = 'eager';
      await image.decode();
      if (entry !== previews.get(item)) return;
      const longest = Math.max(image.naturalWidth, image.naturalHeight);
      const options = longest <= entry.side ? {} : image.naturalWidth >= image.naturalHeight
        ? { resizeWidth: entry.side } : { resizeHeight: entry.side };
      const bitmap = await createImageBitmap(image, options);
      if (entry !== previews.get(item)) { bitmap.close(); return; }
      entry.bitmap?.close();
      entry.bitmap = bitmap;
      entry.atlas = null;
      delete item.overviewDimensions;
      entry.sourceWidth = image.naturalWidth;
      entry.sourceHeight = image.naturalHeight;
      paintFrame ||= requestAnimationFrame(paint);
    } catch {
      // Fall back to the original card and its normal error or offline state.
      if (entry === previews.get(item)) {
        failed.add(item);
        restore(item, entry);
        invalidate();
      }
    } finally {
      decoding--;
      pump();
    }
  }

  let nativeJobs = 0;
  async function fetchBatch(batch) {
    nativeJobs++;
    let atlas, dimensions;
    try {
      const current = () => batch.some(([item, entry]) => previews.get(item) === entry);
      const smallBatch = largeOverview && batch.every(([item]) => item.size <= 256 * 1024);
      const bytes = await frameJobs.run(() => {
        if (!current()) return;
        nativeScope ??= new AbortController();
        return window.frame.overviewImages(batch.map(([item]) => item.path), nativeScope.signal);
      }, 1, { overview: smallBatch });
      if (!bytes || !current()) return;
      const offset = 8 * batch.length;
      const pixels = new ImageData(new Uint8ClampedArray(bytes, offset), 32, 32 * batch.length);
      atlas = new OffscreenCanvas(pixels.width, pixels.height);
      atlas.getContext('2d', { willReadFrequently: true }).putImageData(pixels, 0, 0);
      dimensions = new Uint32Array(bytes, 0, 2 * batch.length);
    } catch { /* Unsupported or unavailable originals use normal browser decoding. */ }
    finally { nativeJobs--; queueMicrotask(pump); }
    for (const [index, [item, entry]] of batch.entries()) {
      if (previews.get(item) !== entry) continue;
      if (!dimensions?.[2 * index]) {
        entry.browserOnly = true;
        queue.add(item);
        continue;
      }
      entry.bitmap?.close();
      entry.bitmap = null;
      entry.atlas = atlas;
      entry.row = index;
      entry.sourceWidth = dimensions[2 * index];
      entry.sourceHeight = dimensions[2 * index + 1];
      item.overviewDimensions = [entry.sourceWidth, entry.sourceHeight];
      paintFrame ||= requestAnimationFrame(paint);
    }
    pump();
  }

  function pump() {
    const batch = [];
    while (queue.size) {
      const item = queue.values().next().value;
      const entry = previews.get(item);
      if (nativeEnabled && !entry.browserOnly && !item.media.naturalWidth && entry.side <= 32 &&
          item.size <= 1024 * 1024 && /\.jpe?g$/i.test(item.path)) {
        if (nativeJobs >= (largeOverview ? 8 : 6)) break;
        queue.delete(item);
        batch.push([item, entry]);
        if (batch.length === 32) void fetchBatch(batch.splice(0));
      } else {
        if (decoding >= 12) break;
        queue.delete(item);
        void decode(item, entry);
      }
    }
    if (batch.length) void fetchBatch(batch);
  }

  function refresh(w, h) {
    width = w + 2 * overscan;
    height = h + 2 * overscan;
    const pixels = view.scale * devicePixelRatio;
    const runs = [];
    let run;
    if (items.length >= 256 && w && h && view.scale < .65) {
      for (const item of items) {
        if (item.parked || item.node.hidden) continue;
        if (!eligible(item, pixels)) { run = null; continue; }
        if (!run) { run = []; runs.push(run); }
        run.push(item);
      }
    }
    // A bounded layer budget avoids allocating one full canvas per isolated photo.
    const batches = runs.filter(cards => cards.length >= 128).sort((a, b) => b.length - a.length).slice(0, 4);
    if (!batches.length && !layers.length) return;
    const active = new Set();
    const dpr = Math.min(devicePixelRatio, Math.sqrt(8_000_000 / (width * height * Math.max(1, batches.length))));
    const cardCount = batches.reduce((total, run) => total + run.length, 0);
    const maxSide = Math.min(128, Math.max(16, Math.floor(Math.sqrt(16_000_000 / Math.max(1, cardCount)))));
    if (cardCount && !layers.length) {
      const sample = batches[0][0].node;
      if (!sample.isConnected) world.append(sample);
      radius = parseFloat(getComputedStyle(sample).borderTopLeftRadius) || 0;
    }
    let count = 0;
    let redraw = geometryDirty;
    let scaled = false;
    for (const cards of batches) {
      let layer = layers[count];
      if (!layer) {
        const canvas = document.createElement('canvas');
        if (!canvas.getContext('2d', { willReadFrequently: true })) break;
        canvas.setAttribute('aria-hidden', 'true');
        // The bitmap includes overscan and device pixels. Supply's responsive
        // canvas limit would shrink it and offset images from their hit regions.
        canvas.style.cssText = 'position:absolute;left:0;top:0;max-width:none;pointer-events:none;transform-origin:0 0;will-change:transform';
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        const hit = document.createElementNS(svg.namespaceURI, 'path');
        svg.setAttribute('aria-hidden', 'true');
        svg.style.cssText = 'position:absolute;left:0;top:0;overflow:visible;width:1px;height:1px;pointer-events:none';
        hit.setAttribute('fill', 'transparent');
        hit.setAttribute('pointer-events', 'fill');
        hit.setAttribute('class', 'overview-hit');
        svg.append(hit);
        world.append(canvas, svg);
        layers.push(layer = { canvas, svg, hit });
      }
      const { canvas } = layer;
      const cw = Math.ceil(width * dpr), ch = Math.ceil(height * dpr);
      const camera = layer.camera;
      // Let the world transform handle small zoom steps while the bitmap
      // still covers the viewport. Repaint at native density when zoom stops.
      const ratio = camera ? view.scale / camera.scale : 1;
      const left = camera && view.x - camera.x * ratio;
      const top = camera && view.y - camera.y * ratio;
      const outside = camera && (left > 0 || top > 0 || left + width * ratio < w || top + height * ratio < h);
      // Fit All can put the entire run in the bitmap. In that case a pan
      // exposes only empty space, even if the viewport moves past overscan.
      const clipped = outside && cards.some(item =>
        camera.x + item.x * camera.scale < 0 || camera.y + item.y * camera.scale < 0 ||
        camera.x + (item.x + item.width) * camera.scale > width ||
        camera.y + (item.y + item.height) * camera.scale > height);
      if (!camera || canvas.width !== cw || canvas.height !== ch || clipped ||
          ratio > 1.4 || ratio < .75 || (settled && ratio !== 1)) {
        if (canvas.width !== cw) canvas.width = cw;
        if (canvas.height !== ch) canvas.height = ch;
        layer.camera = { x: view.x + overscan, y: view.y + overscan, scale: view.scale };
        canvas.style.transform = `scale(${1/view.scale}) translate(${-layer.camera.x}px,${-layer.camera.y}px) scale(${width/cw},${height/ch})`;
        redraw = true;
      }
      if (layer.camera.scale !== view.scale) scaled = true;
      if (geometryDirty || !layer.cards || layer.cards.length !== cards.length ||
          cards.some((item, index) => item !== layer.cards[index])) {
        redraw = true;
        layer.hit.setAttribute('d', cards.map(({ x, y, width, height }) =>
          `M${x} ${y}h${width}v${height}h${-width}Z`).join(''));
        layer.hit.overviewCards = layer.cards = cards;
      }
      canvas.style.zIndex = cards[0].node.style.zIndex;
      // Selected articles still draw outlines. Keep picking above them, so an
      // overlapping, unselected card further up the stack wins as usual.
      layer.svg.style.zIndex = cards.at(-1).node.style.zIndex;
      for (const item of cards) {
        active.add(item);
        const side = Math.min(maxSide, Math.max(32, 2 ** Math.ceil(Math.log2(Math.max(item.width, item.height) * pixels))));
        const entry = previews.get(item);
        if (!entry) {
          item.imageWindow.remove();
          item.overview = true;
        }
        // Multi-selection keeps Frame's existing outline and resize logic.
        if (item.node.classList.contains('selected')) {
          if (!item.node.isConnected) world.append(item.node);
        } else if (item.node.isConnected) item.node.remove();
        if (!entry || entry.side < side || entry.side > maxSide * 1.5) {
          previews.set(item, { ...entry, side, x: item.x, y: item.y, width: item.width, height: item.height });
          queue.add(item);
        }
      }
      count++;
    }
    geometryDirty = false;
    settled = false;
    if (settleTimer) clearTimeout(settleTimer);
    settleTimer = scaled ? setTimeout(() => {
      settleTimer = undefined;
      settled = true;
      invalidate();
    }, 100) : undefined;
    while (layers.length > count) {
      const { canvas, svg } = layers.pop();
      canvas.remove();
      svg.remove();
    }
    for (const [item, entry] of previews) if (!active.has(item)) restore(item, entry);
    if (redraw) {
      if (paintFrame) cancelAnimationFrame(paintFrame);
      paint();
    }
    if (queue.size && redraw) {
      // Keep ready media and the center of the visible camera ahead of overscan.
      const cx = (w / 2 - view.x) / view.scale, cy = (h / 2 - view.y) / view.scale;
      const ordered = [...queue].map(item => ({
        item, distance: item.media.naturalWidth ? -1 :
          (item.x + item.width / 2 - cx) ** 2 + (item.y + item.height / 2 - cy) ** 2,
      })).sort((a, b) => a.distance - b.distance);
      queue.clear();
      for (const { item } of ordered) queue.add(item);
      nativeEnabled = cardCount > 1024 && Boolean(globalThis.window?.frame?.overviewImages);
      largeOverview = cardCount >= 8192;
    }
    pump();
  }

  return {
    refresh,
    position(item) {
      const entry = previews.get(item);
      if (!entry) return;
      if (entry.x !== item.x || entry.y !== item.y || entry.width !== item.width || entry.height !== item.height) {
        geometryDirty = true;
        Object.assign(entry, { x: item.x, y: item.y, width: item.width, height: item.height });
      }
    },
    remove(item) {
      const entry = previews.get(item);
      if (entry) restore(item, entry, true);
    },
  };
}
