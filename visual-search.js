'use strict';

// Only source pixels feed these descriptors. A layout resize must never change search results.
const FrameVisual = (() => {
  const color = hex => paletteLab(hex.slice(1).match(/../g).map(value => parseInt(value, 16)));
  const distance = (a, b) => Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]);
  function descriptor(pixels) {
    const colors = paletteColors(pixels).map(color);
    if (!colors.length) return { colors };
    // Compare adjacent luminance blocks on a neutral matte. Ignore hidden RGB.
    const grid = new Float32Array(64);
    for (let i = 0; i < 1024; i++) {
      const offset = i * 4, alpha = pixels[offset + 3] / 255;
      const luma = .2126 * pixels[offset] + .7152 * pixels[offset+1] + .0722 * pixels[offset+2];
      grid[(i >> 7) * 8 + ((i & 31) >> 2)] += (alpha * luma + (1-alpha) * 128) / 16;
    }
    const edges = [];
    for (let i = 0; i < 64; i++) {
      const sign = diff => diff > 6 ? 1 : diff < -6 ? -1 : 0;
      if ((i & 7) < 7) edges.push(sign(grid[i] - grid[i+1]));
      if (i < 56) edges.push(sign(grid[i] - grid[i+8]));
    }
    return { colors, edges };
  }

  function similarity(a, b) {
    if (!a?.edges || !b?.edges || !a.colors?.length || !b.colors?.length) return Infinity;
    let different = 0;
    for (let i = 0; i < a.edges.length; i++) different += Math.abs(a.edges[i] - b.edges[i]);
    const aspect = Math.abs(Math.log((a.width / a.height) / (b.width / b.height)));
    const chroma = distance(a.colors[0], b.colors[0]);
    return different / a.edges.length + .15 * Math.min(2, aspect) + .48 * chroma;
  }

  function matches(data, { orientation, ratio, resolution, near }) {
    if (!orientation && !ratio && !resolution && !near) return true;
    if (!data?.width || !data.height) return false;
    const { width, height } = data;
    if (orientation && orientation !== (width === height ? 'square' : width > height ? 'landscape' : 'portrait')) return false;
    if (ratio && Math.abs(Math.max(width,height) / Math.min(width,height) / Number(ratio) - 1) > .03) return false;
    if (resolution && Math.max(width,height) < Number(resolution)) return false;
    return !near || data.colors?.some(sample => distance(sample, near) <= .155);
  }

  function controls(container, change) {
    const fields = {};
    for (const [key, choices] of Object.entries({
      orientation: [['', 'Any orientation'], ['landscape', 'Landscape'], ['portrait', 'Portrait'], ['square', 'Square']],
      ratio: [['', 'Any ratio'], [1,'1∶1'], [1.25,'5∶4'], [4/3,'4∶3'], [1.5,'3∶2'], [16/9,'16∶9'], [21/9,'21∶9']],
      resolution: [['', 'Any resolution'], [1024,'Long edge ≥ 1024 px'], [1920,'Long edge ≥ 1920 px'], [3840,'Long edge ≥ 3840 px']],
      hue: [['','Any color'], ['#df4040','Red'], ['#f88128','Orange'], ['#fbd72a','Yellow'], ['#46b757','Green'],
        ['#2bcbd0','Cyan'], ['#3267db','Blue'], ['#8b5cf6','Purple'], ['#f486bc','Pink'], ['#161616','Black'],
        ['#888888','Gray'], ['#fafafa','White']],
    })) {
      const field = fields[key] = document.createElement('select');
      field.className = 'ui-input ui-input--sm';
      field.setAttribute('aria-label', choices[0][1].slice(4));
      field.append(...choices.map(([value, label]) => new Option(label, value)));
      field.addEventListener('change', change);
      container.append(field);
    }
    const read = () => Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value]));
    return {
      read,
      set(values) {
        for (const [key, field] of Object.entries(fields)) field.value = values[key] || '';
      },
      active: () => Object.values(fields).some(field => field.value),
      predicate() {
        const rules = read();
        if (rules.hue) rules.near = color(rules.hue);
        return data => matches(data, rules);
      },
    };
  }

  async function fromImage(item) {
    const image = new Image();
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    if (/^https?:/i.test(item.src)) image.crossOrigin = 'anonymous';
    image.src = item.src;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 32;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(image, 0, 0, 32, 32);
    const info = descriptor(ctx.getImageData(0,0,32,32).data);
    return { ...info, width: image.naturalWidth, height: image.naturalHeight };
  }

  function canvas(dialog, container, refresh) {
    const cache = new WeakMap();
    let token = 0, progress = '';
    const fields = controls(container, () => refresh(false));
    async function index(items) {
      const job = ++token;
      progress = '';
      if (!fields.active()) return;
      const needed = items.filter(item => item.type === 'image' && item.src && cache.get(item)?.src !== item.src);
      if (!needed.length) return;
      let count = 0, last = performance.now();
      const current = () => job === token && dialog.open;
      for (const item of needed) {
        const src = item.src;
        const data = await frameJobs.run(() => current() && fromImage(item), 2).catch(() => ({}));
        if (!current()) return;
        if (data && item.src === src) cache.set(item, { src, ...data });
        count++;
        if (performance.now() - last > 200) {
          last = performance.now();
          progress = 'Reading images ' + count + ' / ' + needed.length;
          refresh(true, false);
        }
      }
      progress = '';
      refresh(true, false);
    }
    return { fields, index, data: item => cache.get(item), get progress() { return progress; },
      stop() { token++; progress = ''; } };
  }
  return { descriptor, similarity, matches, controls, canvas };
})();
