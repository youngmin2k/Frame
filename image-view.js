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

function mapCropRect(crop, turn, flipX, flipY, inverse = false) {
  const flip = ([x, y]) => [flipX ? 1 - x : x, flipY ? 1 - y : y];
  const rotate = ([x, y], quarter) => [[x, y], [1 - y, x], [1 - x, 1 - y], [y, 1 - x]][quarter];
  const transform = point => inverse ? flip(rotate(point, (4 - turn) % 4)) : rotate(flip(point), turn);
  const first = transform([crop.x, crop.y]);
  const second = transform([crop.x + crop.w, crop.y + crop.h]);
  return { x: Math.min(first[0], second[0]), y: Math.min(first[1], second[1]),
    w: Math.abs(first[0] - second[0]), h: Math.abs(first[1] - second[1]) };
}

function moveCropRect(crop, dx, dy) {
  return { ...crop, x: Math.max(0, Math.min(1 - crop.w, crop.x + dx)), y: Math.max(0, Math.min(1 - crop.h, crop.y + dy)) };
}

function resizeCropRect(crop, handle, dx, dy, ratio, limit) {
  const horizontal = handle.includes('e') ? 1 : handle.includes('w') ? -1 : 0;
  const vertical = handle.includes('s') ? 1 : handle.includes('n') ? -1 : 0;
  const right = crop.x + crop.w;
  const bottom = crop.y + crop.h;
  const centerX = crop.x + crop.w / 2;
  const centerY = crop.y + crop.h / 2;
  let width = crop.w + dx * horizontal;
  let height = crop.h + dy * vertical;
  const maximumWidth = horizontal > 0 ? 1 - crop.x : horizontal < 0 ? right : Math.min(centerX, 1 - centerX) * 2;
  const maximumHeight = vertical > 0 ? 1 - crop.y : vertical < 0 ? bottom : Math.min(centerY, 1 - centerY) * 2;
  if (ratio) {
    const target = horizontal && (!vertical || Math.abs(dx) > Math.abs(dy) * ratio) ? width / ratio : height;
    const maxHeight = Math.min(maximumHeight, maximumWidth / ratio);
    const minHeight = Math.min(maxHeight, Math.max(limit.h, limit.w / ratio));
    height = Math.max(minHeight, Math.min(maxHeight, target));
    width = height * ratio;
  } else {
    width = Math.min(maximumWidth, Math.max(limit.w, width));
    height = Math.min(maximumHeight, Math.max(limit.h, height));
  }
  return { x: horizontal > 0 ? crop.x : horizontal < 0 ? right - width : centerX - width / 2,
    y: vertical > 0 ? crop.y : vertical < 0 ? bottom - height : centerY - height / 2, w: width, h: height };
}

function cropRectForRatio(crop, ratio) {
  if (!ratio) return crop;
  const w = Math.min(crop.w, crop.h * ratio);
  const h = w / ratio;
  return { x: crop.x + (crop.w - w) / 2, y: crop.y + (crop.h - h) / 2, w, h };
}

function createImageCrop(dialog, apply) {
  const surface = dialog.querySelector('.crop-surface');
  const image = surface.querySelector('img');
  const outline = surface.querySelector('.crop-outline');
  const form = dialog.querySelector('form');
  const ratioField = dialog.querySelector('#crop-ratio');
  const size = dialog.querySelector('#crop-size');
  let item;
  let crop;
  let initial;
  let gesture;
  let turn;
  let flipX;
  let flipY;
  let aspect;
  let minimum;

  for (const [handle, label] of Object.entries({
    nw: 'Top left', n: 'Top edge', ne: 'Top right', e: 'Right edge',
    se: 'Bottom right', s: 'Bottom edge', sw: 'Bottom left', w: 'Left edge',
  })) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-cropper-handle ui-cropper-handle--' + handle;
    button.dataset.cropHandle = handle;
    button.setAttribute('aria-label', label + ' crop handle. Use arrow keys to resize.');
    button.style.left = handle.includes('w') ? '0%' : handle.includes('e') ? '100%' : '50%';
    button.style.top = handle.includes('n') ? '0%' : handle.includes('s') ? '100%' : '50%';
    outline.append(button);
  }

  function sourceCrop(value) {
    return mapCropRect(value, turn, flipX, flipY, true);
  }

  function cropRatio() {
    if (ratioField.value === 'free') return 0;
    if (ratioField.value === 'original') return 1;
    const [width, height = 1] = ratioField.value.split('/').map(Number);
    return width / height / aspect;
  }

  function update(next) {
    crop = next;
    Object.assign(outline.style, {
      left: crop.x * 100 + '%', top: crop.y * 100 + '%',
      width: crop.w * 100 + '%', height: crop.h * 100 + '%',
    });
    const output = imageViewGeometry(item.media.naturalWidth, item.media.naturalHeight,
      { ...item.imageView, crop: sourceCrop(crop) });
    size.value = Math.max(1, Math.round(output.width)) + ' × ' + Math.max(1, Math.round(output.height)) + ' px';
  }

  function point(event) {
    const rect = surface.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height)),
    };
  }

  surface.addEventListener('pointerdown', event => {
    if (event.button !== 0 || !item || gesture) return;
    const handle = event.target.closest('[data-crop-handle]');
    const mode = handle?.dataset.cropHandle || (outline.contains(event.target) ? 'move' : 'draw');
    event.preventDefault();
    surface.setPointerCapture(event.pointerId);
    (handle || surface).focus({ preventScroll: true });
    outline.setAttribute('data-dragging', '');
    gesture = { ...point(event), id: event.pointerId, crop, mode };
  });
  surface.addEventListener('pointermove', event => {
    if (gesture?.id !== event.pointerId) return;
    const { x, y } = point(event);
    const dx = x - gesture.x;
    const dy = y - gesture.y;
    const ratio = cropRatio();
    if (gesture.mode === 'move') update(moveCropRect(gesture.crop, dx, dy));
    else if (gesture.mode === 'draw') {
      const next = cropRectForRatio({ x: Math.min(x, gesture.x), y: Math.min(y, gesture.y), w: Math.abs(dx), h: Math.abs(dy) }, ratio);
      if (next.w >= minimum.w && next.h >= minimum.h) update(next);
    } else update(resizeCropRect(gesture.crop, gesture.mode, dx, dy, ratio, minimum));
  });
  surface.addEventListener('pointercancel', event => {
    if (gesture?.id === event.pointerId) update(gesture.crop);
  });
  surface.addEventListener('lostpointercapture', () => {
    gesture = undefined;
    outline.removeAttribute('data-dragging');
  });
  surface.addEventListener('keydown', event => {
    if (!item) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      form.requestSubmit();
      return;
    }
    const delta = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[event.key];
    if (!delta) return;
    event.preventDefault();
    const bounds = surface.getBoundingClientRect();
    const dx = delta[0] * 3 / bounds.width;
    const dy = delta[1] * 3 / bounds.height;
    const handle = event.target.dataset.cropHandle || (event.shiftKey ? 'se' : '');
    update(handle ? resizeCropRect(crop, handle, dx, dy, cropRatio(), minimum) : moveCropRect(crop, dx, dy));
  });
  ratioField.addEventListener('change', () => update(cropRectForRatio(crop, cropRatio())));
  dialog.querySelector('.crop-reset').addEventListener('click', () => {
    ratioField.value = 'free';
    update(fullImageCrop);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!item) return;
    if (['x', 'y', 'w', 'h'].some(key => Math.abs(crop[key] - initial[key]) > 1e-8)) apply(item, sourceCrop(crop));
    dialog.close();
  });
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    item = gesture = undefined;
    image.removeAttribute('src');
  });

  return source => {
    item = source;
    const { naturalWidth, naturalHeight } = source.media;
    const view = source.imageView;
    const quarter = (view?.rotation || 0) / 90;
    turn = Number.isInteger(quarter) ? quarter : 0;
    flipX = view?.flipX === true;
    flipY = view?.flipY === true;
    const width = naturalWidth * (view?.stretch || 1);
    aspect = turn % 2 ? naturalHeight / width : width / naturalHeight;
    minimum = turn % 2 ? { w: 1 / naturalHeight, h: 1 / naturalWidth } : { w: 1 / naturalWidth, h: 1 / naturalHeight };
    surface.style.setProperty('--crop-aspect', aspect);
    image.style.width = (turn % 2 ? 100 / aspect : 100) + '%';
    image.style.height = (turn % 2 ? 100 * aspect : 100) + '%';
    image.style.transform = `rotate(${turn * 90}deg) scale(${flipX ? -1 : 1}, ${flipY ? -1 : 1})`;
    image.src = source.media.currentSrc || source.src;
    ratioField.value = 'free';
    initial = mapCropRect(view?.crop || fullImageCrop, turn, flipX, flipY);
    update(initial);
    dialog.showModal();
    surface.focus();
  };
}
