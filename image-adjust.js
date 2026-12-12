'use strict';

const ADJUST_DEFS = [
  { key: 'exposure', label: 'Exposure', min: -5, max: 5, step: 0.01, group: 'light' },
  { key: 'contrast', label: 'Contrast', min: -100, max: 100, step: 1, group: 'light' },
  { key: 'highlights', label: 'Highlights', min: -100, max: 100, step: 1, group: 'light' },
  { key: 'shadows', label: 'Shadows', min: -100, max: 100, step: 1, group: 'light' },
  { key: 'whites', label: 'Whites', min: -100, max: 100, step: 1, group: 'light' },
  { key: 'blacks', label: 'Blacks', min: -100, max: 100, step: 1, group: 'light' },
  { key: 'clarity', label: 'Clarity', min: -100, max: 100, step: 1, group: 'detail' },
  { key: 'sharpen', label: 'Sharpen', min: -100, max: 100, step: 1, group: 'detail' },
  { key: 'temperature', label: 'Temperature', min: -100, max: 100, step: 1, group: 'color' },
  { key: 'tint', label: 'Tint', min: -100, max: 100, step: 1, group: 'color' },
  { key: 'hue', label: 'Hue', min: -180, max: 180, step: 1, group: 'color' },
  { key: 'saturation', label: 'Saturation', min: -100, max: 100, step: 1, group: 'color' },
  { key: 'vibrance', label: 'Vibrance', min: -100, max: 100, step: 1, group: 'color' },
];
const ADJUST_KEYS = ADJUST_DEFS.map(def => def.key);

function normalizeAdjustments(value) {
  if (!value || typeof value !== 'object') return undefined;
  const result = {};
  for (const def of ADJUST_DEFS) {
    const number = value[def.key];
    if (typeof number !== 'number' || !Number.isFinite(number)) continue;
    const clamped = Math.min(def.max, Math.max(def.min, number));
    const rounded = Math.round(clamped / def.step) * def.step;
    if (Math.abs(rounded) < 0.0001) continue;
    result[def.key] = Number(rounded.toFixed(3));
  }
  return Object.keys(result).length ? result : undefined;
}

function hasAdjustments(item) {
  return item?.type === 'image' && Boolean(item.adjustments);
}

const BLEND_MODES = [
  ['normal', 'Normal'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['overlay', 'Overlay'],
  ['soft-light', 'Soft Light'], ['hard-light', 'Hard Light'], ['darken', 'Darken'], ['lighten', 'Lighten'],
  ['difference', 'Difference'], ['luminosity', 'Luminosity'],
];

function normalizeBlendMode(value) {
  return typeof value === 'string' && value !== 'normal' && BLEND_MODES.some(([mode]) => mode === value)
    ? value
    : undefined;
}

const ADJUST_VERTEX = `#version 300 es
in vec2 aPos;
out vec2 vUV;
void main() {
  vUV = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const ADJUST_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 outColor;
uniform sampler2D uImage;
uniform float uExposure;
uniform float uContrast;
uniform float uHighlights;
uniform float uShadows;
uniform float uWhites;
uniform float uBlacks;
uniform float uTemperature;
uniform float uTint;
uniform float uSaturation;
uniform float uVibrance;
uniform float uHue;
uniform float uClarity;
uniform float uSharpen;
uniform vec2 uTexel;
uniform float uClarityRadius;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
float lumaAt(vec2 uv) {
  return dot(texture(uImage, uv).rgb, LUMA);
}
void main() {
  vec4 texel = texture(uImage, vUV);
  vec3 color = texel.rgb;
  color.r *= 1.0 + 0.25 * uTemperature + 0.05 * uTint;
  color.b *= 1.0 - 0.25 * uTemperature + 0.05 * uTint;
  color.g *= 1.0 - 0.10 * uTint;
  color *= exp2(uExposure);
  color = color * (1.0 + 0.1 * uWhites) + 0.1 * uBlacks;
  float luma = dot(clamp(color, 0.0, 1.0), LUMA);
  color += uShadows * 0.5 * pow(1.0 - luma, 2.0);
  color += uHighlights * 0.5 * pow(luma, 2.0);
  color = (color - 0.5) * (1.0 + uContrast) + 0.5;
  if (abs(uHue) > 0.0001) {
    float hueAngle = uHue * 3.14159265;
    float cosHue = cos(hueAngle);
    float sinHue = sin(hueAngle);
    float hueY = dot(color, vec3(0.299, 0.587, 0.114));
    float hueI = dot(color, vec3(0.596, -0.274, -0.322));
    float hueQ = dot(color, vec3(0.211, -0.523, 0.312));
    float rotatedI = hueI * cosHue - hueQ * sinHue;
    float rotatedQ = hueI * sinHue + hueQ * cosHue;
    color = vec3(
      hueY + 0.956 * rotatedI + 0.621 * rotatedQ,
      hueY - 0.272 * rotatedI - 0.647 * rotatedQ,
      hueY - 1.106 * rotatedI + 1.703 * rotatedQ
    );
  }
  float grey = dot(color, LUMA);
  float chroma = max(max(color.r, color.g), color.b) - min(min(color.r, color.g), color.b);
  float vibrance = uVibrance * (1.0 - clamp(chroma, 0.0, 1.0));
  color = mix(vec3(grey), color, 1.0 + uSaturation + vibrance);
  float centerLuma = clamp(dot(texel.rgb, LUMA), 0.0, 1.0);
  float detail = 0.0;
  if (uSharpen != 0.0) {
    float sharpBlur = (
      lumaAt(vUV + vec2(uTexel.x, 0.0)) + lumaAt(vUV - vec2(uTexel.x, 0.0)) +
      lumaAt(vUV + vec2(0.0, uTexel.y)) + lumaAt(vUV - vec2(0.0, uTexel.y))
    ) * 0.25;
    detail += (centerLuma - sharpBlur) * uSharpen;
  }
  if (uClarity != 0.0) {
    vec2 ring = uTexel * uClarityRadius;
    float clarityBlur = (
      lumaAt(vUV + vec2(ring.x, 0.0)) + lumaAt(vUV - vec2(ring.x, 0.0)) +
      lumaAt(vUV + vec2(0.0, ring.y)) + lumaAt(vUV - vec2(0.0, ring.y)) +
      lumaAt(vUV + ring) + lumaAt(vUV - ring) +
      lumaAt(vUV + vec2(ring.x, -ring.y)) + lumaAt(vUV + vec2(-ring.x, ring.y))
    ) * 0.125;
    float midtone = 1.0 - abs(centerLuma * 2.0 - 1.0);
    detail += (centerLuma - clarityBlur) * uClarity * midtone;
  }
  color += vec3(detail);
  outColor = vec4(clamp(color, 0.0, 1.0), texel.a);
}`;

let adjustContextCache = null;
const adjustPreviewItems = new Set();
const baseAdjustPreviewSide = 2048;
const maxAdjustPreviewPixels = 16 * 1024 * 1024;
let adjustPreviewDetailTimer;

function adjustContext() {
  if (adjustContextCache !== null) return adjustContextCache;
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true, premultipliedAlpha: false });
  if (!gl) return (adjustContextCache = false);
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  };
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, ADJUST_VERTEX));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, ADJUST_FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, 'aPos');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.uniform1i(gl.getUniformLocation(program, 'uImage'), 0);
  const uniforms = {};
  for (const key of ADJUST_KEYS) {
    const name = 'u' + key[0].toUpperCase() + key.slice(1);
    uniforms[key] = gl.getUniformLocation(program, name);
  }
  uniforms.texel = gl.getUniformLocation(program, 'uTexel');
  uniforms.clarityRadius = gl.getUniformLocation(program, 'uClarityRadius');
  return (adjustContextCache = { gl, canvas, uniforms, maxTexture: gl.getParameter(gl.MAX_TEXTURE_SIZE), uploadedSource: null });
}

function renderAdjustedToCanvas(source, adjustments, maxSide, previewLayer) {
  const context = adjustContext();
  if (!context) return null;
  const sourceWidth = source.naturalWidth || source.width;
  const sourceHeight = source.naturalHeight || source.height;
  if (!sourceWidth || !sourceHeight) return null;
  const { gl, canvas, uniforms, maxTexture } = context;
  maxSide = Math.min(maxSide, maxTexture);
  let upload = source;
  let uploadWidth = sourceWidth;
  let uploadHeight = sourceHeight;
  if (sourceWidth > maxTexture || sourceHeight > maxTexture) {
    const uploadScale = Math.min(1, maxTexture / Math.max(sourceWidth, sourceHeight));
    uploadWidth = Math.max(1, Math.round(sourceWidth * uploadScale));
    uploadHeight = Math.max(1, Math.round(sourceHeight * uploadScale));
    upload = document.createElement('canvas');
    upload.width = uploadWidth;
    upload.height = uploadHeight;
    upload.getContext('2d').drawImage(source, 0, 0, uploadWidth, uploadHeight);
  }
  const scale = Math.min(1, maxSide / Math.max(uploadWidth, uploadHeight));
  const width = Math.max(1, Math.round(uploadWidth * scale));
  const height = Math.max(1, Math.round(uploadHeight * scale));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  gl.viewport(0, 0, width, height);
  // A card preview's proxy is immutable. Export inputs may change between calls.
  if (!previewLayer || context.uploadedSource !== upload) {
    context.uploadedSource = null;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, upload);
    if (previewLayer) context.uploadedSource = upload;
  }
  for (const key of ADJUST_KEYS) {
    const raw = adjustments?.[key] || 0;
    const uniformScale = key === 'exposure' ? 1 : key === 'hue' ? 180 : 100;
    gl.uniform1f(uniforms[key], raw / uniformScale);
  }
  gl.uniform2f(uniforms.texel, 1 / width, 1 / height);
  gl.uniform1f(uniforms.clarityRadius, Math.max(2, Math.min(width, height) * 0.004));
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  const output = previewLayer || document.createElement('canvas');
  if (output.width !== width) output.width = width;
  if (output.height !== height) output.height = height;
  const pixels = output.getContext('2d');
  if (previewLayer) pixels.clearRect(0, 0, width, height);
  pixels.drawImage(canvas, 0, 0);
  return output;
}

function removeAdjustLayer(item) {
  adjustPreviewItems.delete(item);
  if (item.adjustSource && adjustContextCache?.uploadedSource === item.adjustSource) adjustContextCache.uploadedSource = null;
  item.adjustLayer?.remove();
  item.adjustLayer = null;
  item.adjustKey = null;
  item.adjustDetailScale = 0;
  if (item.adjustPreviewSide > baseAdjustPreviewSide) item.adjustSource = null;
  if (item.media) item.media.style.visibility = '';
}

function scheduleAdjustPreviewDetail() {
  if (!adjustPreviewItems.size || adjustPreviewDetailTimer) return;
  adjustPreviewDetailTimer = setTimeout(() => {
    adjustPreviewDetailTimer = undefined;
    const { x, y, scale } = view;
    const right = board.clientWidth;
    const bottom = board.clientHeight;
    for (const item of adjustPreviewItems) {
      const visible = !item.node.hidden && !document.hidden &&
        x + item.x * scale < right && x + (item.x + item.width) * scale > 0 &&
        y + item.y * scale < bottom && y + (item.y + item.height) * scale > 0;
      const detailScale = visible ? scale * devicePixelRatio : 0;
      if (detailScale === (item.adjustDetailScale || 0)) continue;
      item.adjustDetailScale = detailScale;
      syncAdjustLayer(item);
    }
  }, 80);
}

function adjustPreviewSide(item, media) {
  const width = media.naturalWidth;
  const height = media.naturalHeight;
  const longest = Math.max(width, height);
  const vector = /(?:\.svg(?:[?#]|$)|^data:image\/svg\+xml[;,])/i.test(media.currentSrc || item.path);
  const displaySide = Math.max(parseFloat(item.media.style.width), parseFloat(item.media.style.height));
  const screenPixels = displaySide * (item.adjustDetailScale || 0);
  const baseSide = vector ? Math.min(longest, baseAdjustPreviewSide) : baseAdjustPreviewSide;
  const requested = Math.max(baseSide, Math.ceil(screenPixels / 512) * 512);
  const areaLimit = Math.floor(Math.sqrt(maxAdjustPreviewPixels * longest / Math.min(width, height)));
  return Math.min(requested, areaLimit, adjustContext().maxTexture, vector ? Infinity : longest);
}

function isAnimatedAdjustmentImage(item) {
  return [item.path, item.src, item.name].some(value => typeof value === 'string' &&
    (/\.(gif|apng)(?:[?#]|$)/i.test(value) || /^data:image\/(gif|apng)[;,]/i.test(value)));
}

function imageAdjustmentSource(item) {
  const media = item.media;
  if (!media?.naturalWidth || isAnimatedAdjustmentImage(item)) return null;
  const key = media.currentSrc || media.getAttribute('src') || '';
  if (!/^https?:/i.test(item.path) || !/^https?:/i.test(key) || media.crossOrigin) return media;
  if (item.adjustNetworkSource?.key !== key) {
    const entry = { key };
    item.adjustNetworkSource = entry;
    const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    entry.pending = exportCardSource(item, null, probe).then(source => {
      entry.source = source;
      entry.pending = null;
      if (item.adjustNetworkSource === entry && onBoard(item)) {
        syncAdjustLayer(item);
        adjustMediaReady(item);
      }
      return source;
    });
  }
  return item.adjustNetworkSource.source || null;
}

function refreshAdjustPreview(item, media) {
  if (!item.adjustments || !item.adjustLayer) return;
  const sourceKey = media.currentSrc || media.getAttribute('src') || item.src || '';
  if (item.adjustSourceKey !== sourceKey) item.adjustUnsupported = false;
  if (item.adjustUnsupported && item.adjustSourceKey === sourceKey) {
    removeAdjustLayer(item);
    return;
  }
  const maxSide = adjustPreviewSide(item, media);
  const key = sourceKey + '|' + maxSide + '|' + JSON.stringify(item.adjustments);
  if (item.adjustKey === key && item.adjustLayer.width) return;
  try {
    if (!item.adjustSource || item.adjustSourceKey !== sourceKey || item.adjustPreviewSide !== maxSide) {
      item.adjustUnsupported = false;
      const scale = maxSide / Math.max(media.naturalWidth, media.naturalHeight);
      const proxy = document.createElement('canvas');
      proxy.width = Math.max(1, Math.round(media.naturalWidth * scale));
      proxy.height = Math.max(1, Math.round(media.naturalHeight * scale));
      proxy.getContext('2d').drawImage(media, 0, 0, proxy.width, proxy.height);
      item.adjustSource = proxy;
      item.adjustSourceKey = sourceKey;
      item.adjustPreviewSide = maxSide;
    }
    const output = renderAdjustedToCanvas(item.adjustSource, item.adjustments, maxSide, item.adjustLayer);
    if (!output) {
      removeAdjustLayer(item);
      return;
    }
    item.adjustKey = key;
  } catch {
    removeAdjustLayer(item);
    item.adjustUnsupported = true;
  }
}

function syncAdjustLayer(item) {
  if (item.type !== 'image') return;
  if (!item.adjustments) {
    removeAdjustLayer(item);
    return;
  }
  if (!item.imageWindow || !item.media.style.width) return;
  const source = imageAdjustmentSource(item);
  if (!source) {
    removeAdjustLayer(item);
    return;
  }
  try {
    if (!item.adjustLayer) {
      item.adjustLayer = document.createElement('canvas');
      item.adjustLayer.className = 'image-adjust-layer';
      item.adjustLayer.setAttribute('aria-hidden', 'true');
      item.imageWindow.append(item.adjustLayer);
      adjustPreviewItems.add(item);
      scheduleAdjustPreviewDetail();
    }
    const media = item.media;
    item.adjustLayer.style.width = media.style.width;
    item.adjustLayer.style.height = media.style.height;
    item.adjustLayer.style.left = media.style.left;
    item.adjustLayer.style.top = media.style.top;
    refreshAdjustPreview(item, source);
    if (item.adjustLayer) media.style.visibility = 'hidden';
  } catch {
    removeAdjustLayer(item);
  }
}

async function adjustedImageSource(item) {
  if (!item?.adjustments || isAnimatedAdjustmentImage(item)) return null;
  if (item.media && !item.media.naturalWidth) {
    item.media.loading = 'eager';
    await item.media.decode().catch(() => {});
  }
  const source = imageAdjustmentSource(item) || await item.adjustNetworkSource?.pending;
  if (!source) return null;
  try {
    return renderAdjustedToCanvas(source, item.adjustments, 16384);
  } catch {
    return null;
  }
}
