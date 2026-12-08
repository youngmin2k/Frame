'use strict';

const fullImageCrop = Object.freeze({ x: 0, y: 0, w: 1, h: 1 });

function normalizeImageView(value) {
  let { x, y, w, h } = value?.crop || fullImageCrop;
  if (![x, y, w, h].every(Number.isFinite) || x < 0 || x >= 1 || y < 0 || y >= 1 || w <= 0 || h <= 0 ||
    x + w > 1.000001 || y + h > 1.000001) {
    ({ x, y, w, h } = fullImageCrop);
  }
  const crop = { x, y, w: Math.min(w, 1 - x), h: Math.min(h, 1 - y) };
  const rotation = Number.isFinite(value?.rotation) ? (value.rotation % 360 + 360) % 360 : 0;
  const flipX = value?.flipX === true;
  const flipY = value?.flipY === true;
  const stretch = Number.isFinite(value?.stretch) ? Math.min(100, Math.max(.01, value.stretch)) : 1;
  if (!rotation && !flipX && !flipY && stretch === 1 && !x && !y && w === 1 && h === 1) return undefined;
  return { crop, rotation, flipX, flipY, stretch };
}

function imageViewGeometry(width, height, view) {
  const crop = view?.crop || fullImageCrop;
  const croppedWidth = crop.w * width * (view?.stretch || 1);
  const croppedHeight = crop.h * height;
  const angle = (view?.rotation || 0) * Math.PI / 180;
  const cosine = Math.abs(Math.cos(angle));
  const sine = Math.abs(Math.sin(angle));
  return {
    crop, croppedWidth, croppedHeight, angle,
    width: croppedWidth * cosine + croppedHeight * sine,
    height: croppedWidth * sine + croppedHeight * cosine,
  };
}

function drawImageView(context, source, view, width, height) {
  const naturalWidth = source.naturalWidth ?? source.width;
  const naturalHeight = source.naturalHeight ?? source.height;
  const geometry = imageViewGeometry(naturalWidth, naturalHeight, view);
  const { crop, croppedWidth, croppedHeight } = geometry;
  const scale = Math.min(width / geometry.width, height / geometry.height);
  context.save();
  context.translate(width / 2, height / 2);
  context.rotate(geometry.angle);
  context.scale(view?.flipX ? -scale : scale, view?.flipY ? -scale : scale);
  context.drawImage(source, crop.x * naturalWidth, crop.y * naturalHeight, crop.w * naturalWidth, crop.h * naturalHeight,
    -croppedWidth / 2, -croppedHeight / 2, croppedWidth, croppedHeight);
  context.restore();
}

function renderImageView(item) {
  const { media, imageWindow, imageView } = item;
  const { naturalWidth, naturalHeight } = media;
  if (!naturalWidth || !naturalHeight) return;
  const geometry = imageViewGeometry(naturalWidth, naturalHeight, imageView);
  const scale = Math.min(item.width / geometry.width, item.height / geometry.height);
  const { crop, croppedWidth, croppedHeight } = geometry;
  const windowStyle = imageWindow.style;
  windowStyle.width = croppedWidth * scale + 'px';
  windowStyle.height = croppedHeight * scale + 'px';
  windowStyle.transform = `translate(-50%, -50%) rotate(${imageView?.rotation || 0}deg) scale(${imageView?.flipX ? -1 : 1}, ${imageView?.flipY ? -1 : 1})`;
  const width = naturalWidth * scale * (imageView?.stretch || 1);
  media.style.width = width + 'px';
  media.style.height = naturalHeight * scale + 'px';
  media.style.left = -crop.x * width + 'px';
  media.style.top = -crop.y * naturalHeight * scale + 'px';
}

function createImageCrop(dialog, apply) {
  const surface = dialog.querySelector('.crop-surface');
  const image = surface.querySelector('img');
  const outline = surface.querySelector('.crop-outline');
  const confirm = dialog.querySelector('[type="submit"]');
  let item;
  let crop;
  let start;

  function update(next) {
    crop = next;
    Object.assign(outline.style, {
      left: crop.x * 100 + '%', top: crop.y * 100 + '%',
      width: crop.w * 100 + '%', height: crop.h * 100 + '%',
    });
  }

  function point(event) {
    const rect = surface.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
  }

  surface.addEventListener('pointerdown', event => {
    if (event.button !== 0 || confirm.disabled) return;
    surface.setPointerCapture(event.pointerId);
    surface.focus();
    start = { ...point(event), id: event.pointerId };
  });
  surface.addEventListener('pointermove', event => {
    if (start?.id !== event.pointerId) return;
    const { x, y } = point(event);
    const w = Math.abs(x - start.x);
    const h = Math.abs(y - start.y);
    if (w >= .005 && h >= .005) update({ x: Math.min(x, start.x), y: Math.min(y, start.y), w, h });
  });
  surface.addEventListener('lostpointercapture', () => { start = undefined; });
  surface.addEventListener('keydown', event => {
    const delta = { ArrowUp: [0, -.01], ArrowDown: [0, .01], ArrowLeft: [-.01, 0], ArrowRight: [.01, 0] }[event.key];
    if (!delta || confirm.disabled) return;
    event.preventDefault();
    const [dx, dy] = delta;
    const { x, y, w, h } = crop;
    update(event.shiftKey ? {
      x, y, w: Math.max(.005, Math.min(1 - x, w + dx)), h: Math.max(.005, Math.min(1 - y, h + dy)),
    } : {
      w, h, x: Math.max(0, Math.min(1 - w, x + dx)), y: Math.max(0, Math.min(1 - h, y + dy)),
    });
  });
  dialog.querySelector('.crop-reset').addEventListener('click', () => update(fullImageCrop));
  dialog.querySelector('form').addEventListener('submit', event => {
    event.preventDefault();
    if (!item || confirm.disabled) return;
    apply(item, crop);
    dialog.close();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    item = start = undefined;
    image.removeAttribute('src');
  });

  return source => {
    item = source;
    const { naturalWidth, naturalHeight } = source.media;
    surface.style.setProperty('--crop-aspect', naturalWidth / naturalHeight);
    image.src = source.media.currentSrc || source.src;
    update(source.imageView?.crop || fullImageCrop);
    dialog.showModal();
    surface.focus();
  };
}
