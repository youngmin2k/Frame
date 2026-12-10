'use strict';

const ADJUST_DEFS = [
  { key: 'exposure', label: 'Exposure', min: -5, max: 5, step: 0.01, group: 'light' },
  { key: 'contrast', label: 'Contrast', min: -100, max: 100, step: 1, group: 'light' },
  { key: 'highlights', label: 'Highlights', min: -100, max: 100, step: 1, group: 'light' },
  { key: 'shadows', label: 'Shadows', min: -100, max: 100, step: 1, group: 'light' },
  { key: 'whites', label: 'Whites', min: -100, max: 100, step: 1, group: 'light' },
  { key: 'blacks', label: 'Blacks', min: -100, max: 100, step: 1, group: 'light' },
  { key: 'temperature', label: 'Temperature', min: -100, max: 100, step: 1, group: 'color' },
  { key: 'tint', label: 'Tint', min: -100, max: 100, step: 1, group: 'color' },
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
