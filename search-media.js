'use strict';

function searchPreview(item) {
  if (item.type === 'image') return item.media;
  if (item.type === 'website') return item.websitePreview?.querySelector('.website-snapshot, img');
  if (item.type === 'file') return item.node.querySelector('.document-pdf-page');
  if (item.type === 'drawing') return item.media;
  if (item.type === 'model') return item.disposeMedia ? item.media : null;
  if (!isVideo(item)) return null;
  const still = item.offlineImage || item.node.querySelector('.native-video-still') || item.poster;
  if (still?.naturalWidth || still instanceof HTMLCanvasElement) return still;
  if (item.videoHasFrame || item.media instanceof HTMLVideoElement && item.media.readyState >= 2) return item.media;
  if (item.type === 'youtube' && /^[\w-]{11}$/.test(item.videoId)) return `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg`;
  return still || item.media.poster;
}

function searchThumbnail(item, setIcon, source = searchPreview(item), maxWidth = 128) {
  const thumb = document.createElement('span');
  thumb.className = 'search-result-preview';
  thumb.setAttribute('aria-hidden', 'true');
  const icon = document.createElement('i');
  const kind = { image: 'add-media', text: 'note', drawing: 'shape', audio: 'sound-on', website: 'website' };
  setIcon(icon, isVideo(item) ? 'play' : kind[item.type] || 'folder');
  thumb.append(icon);
  if (typeof source === 'string' || source instanceof HTMLImageElement) {
    const url = typeof source === 'string' ? source : source.currentSrc || source.getAttribute('src');
    if (!url) return thumb;
    const image = new Image();
    image.alt = '';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.hidden = true;
    image.addEventListener('load', () => { image.hidden = false; icon.hidden = true; }, { once: true });
    image.src = url;
    thumb.append(image);
  } else if (source) {
    const [width, height] = exportSourceSize(source);
    if (!width || !height) return thumb;
    const scale = Math.min(maxWidth / width, maxWidth * .75 / height, 1);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
    icon.hidden = true;
    thumb.append(canvas);
  }
  return thumb;
}

function recognitionPixels(context, source, region) {
  const [width, height] = region ? region.slice(2) : exportSourceSize(source);
  if (!width || !height || source instanceof HTMLVideoElement && source.readyState < 2) return null;
  const scale = Math.min(1, 2304 / Math.max(width, height), Math.sqrt(3_200_000 / (width * height)));
  const w = context.canvas.width = Math.max(1, Math.floor(width * scale));
  const h = context.canvas.height = Math.max(1, Math.floor(height * scale));
  context.fillStyle = '#fff';
  context.fillRect(0, 0, w, h);
  try {
    if (region) context.drawImage(source, ...region, 0, 0, w, h);
    else context.drawImage(source, 0, 0, w, h);
    const { data } = context.getImageData(0, 0, w, h);
    const output = new Uint8Array(8 + w * h);
    const header = new DataView(output.buffer);
    header.setUint32(0, w, true);
    header.setUint32(4, h, true);
    for (let i = 0, p = 8; i < data.length; i += 4, p++) {
      output[p] = (77 * data[i] + 150 * data[i + 1] + 29 * data[i + 2]) >> 8;
    }
    return output.buffer;
  } catch {
    return null;
  }
}

async function loadRecognitionImage(url) {
  const image = new Image();
  image.crossOrigin = 'anonymous';
  image.referrerPolicy = 'no-referrer';
  image.src = url;
  let timeout;
  try {
    await Promise.race([image.decode(), new Promise((_, reject) => { timeout = setTimeout(reject, 2500); })]);
    return image;
  } catch {
    image.removeAttribute('src');
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

function createSearchTextIndex(recognize, loadPinterestImage, onProgress) {
  let cache = new WeakMap();
  let pending = [];
  let running = false;
  let unavailable = false;
  let detail = false, epoch = 0;
  let timer;
  let context;

  async function scan() {
    if (running || unavailable || !pending.length) return;
    running = true;
    try {
      while (pending.length) {
        const { item, source, key } = pending.pop();
        if (!onBoard(item) || cache.get(item)?.key === key) continue;
        const job = epoch;
        const current = () => job === epoch && onBoard(item) && searchPreview(item) === source &&
          (!(source instanceof HTMLImageElement) || (source.currentSrc || source.getAttribute('src')) === key);
        let pixels = typeof source === 'string' ? null : recognitionPixels(context, source);
        if (!pixels && typeof key === 'string') {
          if (loadPinterestImage && key.startsWith('https://i.pinimg.com/')) {
            const bytes = await loadPinterestImage(key).catch(() => null);
            if (bytes) {
              const bitmap = await createImageBitmap(new Blob([bytes])).catch(() => null);
              if (bitmap) {
                pixels = recognitionPixels(context, bitmap);
                bitmap.close();
              }
            }
          } else {
            const image = await loadRecognitionImage(key);
            if (image) pixels = recognitionPixels(context, image);
          }
        }
        if (!current()) continue;
        const read = buffer => frameJobs.run(() => current() ? recognize(buffer) : undefined, 2).catch(() => '');
        let text = pixels && recognize ? await read(pixels) : '';
        if (!current() || text === undefined) continue;
        if (text !== null && detail && item.type === 'image' && source instanceof HTMLImageElement) {
          const parts = [text];
          for (const tile of recognitionTiles(...exportSourceSize(source))) {
            if (!current()) break;
            const region = recognitionPixels(context, source, tile);
            if (!region) break;
            const line = await read(region);
            if (line == null) break;
            parts.push(line);
            await new Promise(resolve => setTimeout(resolve, 12));
          }
          if (!current()) continue;
          text = mergeRecognition(parts);
        }
        if (text === null) {
          unavailable = true;
          pending.length = 0;
        } else {
          const clean = text.trim().replace(/\s+/gu, ' ');
          cache.set(item, { key, text: clean, normalized: normalizeSearchText(clean) });
        }
        onProgress();
        if (pending.length) await new Promise(resolve => setTimeout(resolve, 16));
      }
    } finally {
      context.canvas.width = 1;
      running = false;
      onProgress();
    }
  }

  return {
    update(items, smallText = detail) {
      if (detail !== smallText) {
        detail = smallText;
        cache = new WeakMap();
        epoch++;
      }
      if (!items.length) epoch++;
      clearTimeout(timer);
      if (!recognize || unavailable) return;
      pending = [];
      for (const item of items) {
        if (!['image', 'website'].includes(item.type) && !isVideo(item)) continue;
        const source = searchPreview(item);
        const key = source instanceof HTMLImageElement ? source.currentSrc || source.getAttribute('src') : source;
        if (key && cache.get(item)?.key !== key) pending.push({ item, source, key });
      }
      pending.reverse();
      if (!pending.length || running) return;
      context ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      if (context) timer = setTimeout(() => void scan(), 120);
    },
    get(item) { return cache.get(item); },
    get active() { return running || pending.length > 0; },
    get unavailable() { return unavailable; },
    reset() { epoch++; clearTimeout(timer); pending = []; cache = new WeakMap(); },
  };
}
