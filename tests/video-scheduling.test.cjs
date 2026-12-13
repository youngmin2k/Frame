'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

// Exercise the renderer's own scheduling and event handlers with a deterministic clock.
const renderer = fs.readFileSync(path.join(__dirname, '../renderer.js'), 'utf8').replace(/\r\n/g, '\n');
function fragment(start, end) {
  const from = renderer.indexOf(start);
  const to = renderer.indexOf(end, from);
  assert.ok(from >= 0 && to > from, 'Missing renderer fragment ' + start);
  return renderer.slice(from, to);
}
const source = [
  fs.readFileSync(path.join(__dirname, '../selection-transforms.js'), 'utf8'),
  fragment('function removeAutoLayout(', 'function autoLayoutCardBox('),
  fs.readFileSync(path.join(__dirname, '../media-lifecycle.js'), 'utf8'),
  'Object.assign(globalThis, createMediaLifecycle({ board, api }));',
  'function mountNative(item, media) {',
  fragment("media.addEventListener('loadedmetadata'", 'const clearStill ='),
  'let frameCallback;',
  fragment('item.disposeMedia = () => {\n        cancelNativeVideoRelease', '\n    }\n  }\n  if (item.type'),
  '}',
].join('\n');

function harness() {
  let now = 0, id = 0;
  const timers = new Map();
  const later = (fn, ms) => {
    timers.set(++id, { fn, at: now + ms });
    return id;
  };
  const advance = ms => {
    const end = now + ms;
    while (timers.size) {
      const [key, next] = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (next.at > end) break;
      now = next.at;
      timers.delete(key);
      next.fn();
    }
    now = end;
  };
  const starts = [];
  const center = { x: 0, y: 0 };
  const document = new EventTarget();
  document.hidden = false;
  const noop = () => {};
  const ctx = {
    board: {}, document, window: new EventTarget(), gesture: null,
    imageViewport: { invalidate: noop }, layoutGapDrag: null, cancelPendingAutoLayout: noop,
    organization: { hasSection: () => true, invalidate: noop }, selectedSections: new Set(), selectedSection: null,
    noteColorPreview: null, refreshNotePickers: noop, orbitItem: null, adjustOpen: false,
    renderSelectionFrame: noop, refreshShelfOptions: noop, refreshStatus: noop,
    historyState: noop, changed: noop,
    api: { webVideoCanvas: true,
      onVideoCanvasFrame(fn) { ctx.frame = fn; }, onVideoCanvasStatus(fn) { ctx.status = fn; } },
    view: { scale: 1 }, devicePixelRatio: 1, Blob,
    items: [], selected: new Set(), loopItem: null,
    boardCenter: () => center, worldPoint: p => p, isVideo: item => item?.type === 'video' || item?.type === 'webvideo',
    setTimeout: later, clearTimeout: key => timers.delete(key),
    requestAnimationFrame: fn => later(fn, 16), cancelAnimationFrame: key => timers.delete(key),
    performance: { now: () => now }, IntersectionObserver: class { unobserve() {} },
    hasDuration: item => item.duration > 0, clamp: (t, min, max) => Math.max(min, Math.min(t, max)),
    applyVideoSize: noop, refreshVideoCard: noop, videoNoteDurationChanged: noop, syncOfflineVideoPoster: noop,
    syncModelPlayback: noop, refreshPlay: noop, scheduleAdjustPreviewDetail: noop, flushVideoCardSeek: noop,
    websiteCards: { flush: noop },
  };
  vm.runInNewContext(source, ctx);
  function card(x, overrides = {}) {
    const listeners = {};
    const media = {
      src: 'local', readyState: 0, duration: 60, currentTime: 12, paused: true,
      hasAttribute: key => !!media[key],
      removeAttribute: key => { delete media[key]; },
      play: async () => { starts.push(x); media.paused = false; },
      pause: () => { media.paused = true; },
      load: () => { media.currentTime = 0; },
      addEventListener: (name, fn) => { listeners[name] = fn; },
    };
    const item = {
      x, y: 0, width: 2, height: 2, media, time: 12, type: 'video', localVideo: true,
      src: 'local', playing: false, videoVisible: true, videoPaused: false,
      node: { isConnected: true, hidden: false, classList: { add: noop, remove: noop },
        remove() { this.isConnected = false; } },
      metadata: () => listeners.loadedmetadata(), ...overrides,
    };
    if (item.type === 'video') ctx.mountNative(item, media);
    ctx.items.push(item);
    return item;
  }
  function hide(hidden) {
    document.hidden = hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  }
  return { ctx, timers, advance, center, starts, card, hide };
}

test('a late web video bitmap is closed without painting after removal', async () => {
  const { ctx, card, timers } = harness();
  const closed = [];
  let finish, released = 0, paints = 0;
  ctx.api.startVideoCanvas = () => Promise.resolve();
  ctx.api.controlVideoCanvas = () => Promise.resolve();
  ctx.api.closeVideoCanvas = async id => { closed.push(id); };
  ctx.createImageBitmap = () => new Promise(resolve => { finish = resolve; });
  const item = card(1, { type: 'webvideo', videoHovered: true, videoHoverReady: true });
  item.media.getContext = () => ({ drawImage() { paints++; } });
  ctx.syncVideoPlayback(item);
  const id = item.canvasPlayerId;
  assert.ok(id);
  const pending = ctx.frame(id, new Uint8Array());
  ctx.removeReference(item);
  finish({ width: 50, height: 40, close() { released++; } });
  await pending;
  ctx.status(id, { state: 'error' });
  assert.equal(item.videoFailed, undefined);
  assert.equal(item.decodingFrame, false);
  assert.deepEqual(closed, [id]);
  assert.equal(released, 1);
  assert.equal(paints, 0);
  assert.equal(timers.size, 0);
});

test('marquee starts the nearest pair every 120ms, preserves ties and follows a moved camera', () => {
  const { card, ctx, starts, center, advance, timers } = harness();
  const group = [80, 20, -2, 0, 100, 300].map(x => card(x, { marqueePlayback: true }));
  group.forEach(item => ctx.setPlayback(item, true, { batch: true }));
  assert.equal(timers.size, 1);
  advance(0);
  assert.deepEqual(starts, [-2, 0]);
  center.x = 301;
  advance(119);
  assert.equal(starts.length, 2);
  advance(1);
  assert.deepEqual(starts, [-2, 0, 300, 100]);
  ctx.removeReference(group[0]);
  ctx.setPlayback(group[1], false);
  assert.equal(timers.size, 0);
  advance(1000);
  assert.equal(starts.length, 4);
});

test('a large queue is visited once and invalid candidates are dropped', () => {
  const { ctx } = harness();
  let reads = 0;
  const queue = new Set(Array.from({ length: 5000 }, (_, i) => ({
    get x() { reads++; return 4999 - i; }, y: 0, width: 2, height: 2, videoVisible: true,
    marqueePlayback: true, node: { isConnected: true }, videoFailed: i === 4999,
  })));
  const pair = ctx.nearestMarqueeVideos(queue, { x: 0, y: 0 });
  assert.equal(reads, 4999);
  assert.equal(queue.size, 4999);
  assert.deepEqual(Array.from(pair, item => item.x), [1, 2]);
});

test('pressure slows startup and recovers without skipping any selected video', () => {
  const { ctx, card, starts, advance } = harness();
  const group = Array.from({ length: 8 }, (_, i) => card(i, { marqueePlayback: true }));
  const first = group[0];
  group.forEach(item => ctx.selected.add(item));
  let frames = 10, dropped = 0;
  first.media.getVideoPlaybackQuality = () => ({ totalVideoFrames: frames, droppedVideoFrames: dropped });
  group.forEach(ctx.syncVideoPlayback);
  advance(120);
  assert.equal(starts.length, 4);
  frames += 20;
  dropped += 5;
  advance(120);
  assert.equal(starts.length, 5);
  advance(194);
  assert.equal(starts.length, 5);
  advance(1200);
  assert.equal(new Set(starts).size, 8);
  assert.equal(ctx.videoStartBudget(0).starts, 2);
  assert.equal(ctx.videoStartBudget(60).starts, 1);
});

test('isolated startup drops slow one batch, repeated drops or high pressure hold the slowdown', () => {
  const { ctx, card, advance } = harness();
  const item = card(0, { playing: true });
  ctx.selected.add(item);
  let totalVideoFrames = 0, droppedVideoFrames = 0;
  item.media.getVideoPlaybackQuality = () => ({ totalVideoFrames, droppedVideoFrames });
  const batch = (ms, frames, drops, late = 0) => {
    advance(ms);
    totalVideoFrames += frames;
    droppedVideoFrames += drops;
    const { starts, interval } = ctx.videoStartBudget(late);
    return [starts, interval];
  };
  batch(0, 0, 0);
  assert.deepEqual(batch(120, 12, 1), [1, 195]);
  assert.deepEqual(batch(195, 48, 1), [2, 120]);
  assert.deepEqual(batch(120, 24, 2), [1, 195]);
  assert.deepEqual(batch(195, 48, 0), [1, 195]);
  assert.deepEqual(batch(720, 48, 0), [2, 75]);
  assert.deepEqual(batch(75, 12, 2), [1, 195]);
  assert.deepEqual(batch(195, 48, 0), [2, 75]);
  assert.deepEqual(batch(905, 10, 2), [1, 195]);
  assert.deepEqual(batch(195, 48, 0), [1, 195]);
  assert.deepEqual(batch(905, 48, 0, 49), [1, 195]);
  assert.deepEqual(batch(195, 48, 0), [1, 195]);
  ctx.performance.memory = { usedJSHeapSize: 83, jsHeapSizeLimit: 100 };
  assert.deepEqual(batch(905, 48, 0), [1, 195]);
  delete ctx.performance.memory;
  assert.deepEqual(batch(195, 48, 0), [1, 195]);
});

test('hidden windows cancel scheduled work and restart visible marquee videos on return', () => {
  const { ctx, hide, card, timers, starts, advance } = harness();
  const group = [0, 1, 2, 3].map(x => card(x, { marqueePlayback: true, localVideo: false }));
  group.forEach(ctx.syncVideoPlayback);
  advance(0);
  assert.equal(starts.length, 2);
  hide(true);
  assert.equal(timers.size, 0);
  assert.ok(group.every(v => v.media.paused));
  advance(5000);
  assert.equal(starts.length, 2);
  assert.ok(group.every(v => v.media.src));
  hide(false);
  advance(120);
  assert.ok(group.every(v => !v.media.paused));
  assert.equal(timers.size, 0);
});

test('idle previews resume when the last queued marquee video leaves, and stop when hidden', () => {
  const { ctx, card, hide, timers } = harness();
  const active = card(0, { marqueePlayback: true });
  const idle = card(1, { type: 'webvideo', videoCanvasVisible: false, videoCanvasActive: false });
  ctx.syncVideoPlayback(active);
  ctx.syncVideoPlayback(idle);
  assert.equal(timers.size, 1);
  ctx.removeReference(active);
  assert.equal(timers.size, 1);
  ctx.removeReference(idle);
  assert.equal(timers.size, 0);
  const another = card(2, { type: 'webvideo', videoCanvasVisible: false, videoCanvasActive: false });
  ctx.syncVideoPlayback(another);
  assert.equal(timers.size, 1);
  hide(true);
  assert.equal(timers.size, 0);
});

test('offscreen native videos share one timer, keep 4s grace, and release at most three per 32ms', () => {
  const { ctx, card, advance, timers } = harness();
  const videos = Array.from({ length: 10 }, (_, x) => card(x, { videoVisible: false }));
  videos.forEach(ctx.syncVideoPlayback);
  assert.equal(timers.size, 1);
  advance(3999);
  assert.ok(videos.every(v => v.media.src));
  videos[0].videoVisible = true;
  ctx.syncVideoPlayback(videos[0]);
  advance(1);
  assert.equal(videos.filter(v => !v.media.src).length, 3);
  assert.equal(videos[0].media.src, 'local');
  advance(31);
  assert.equal(videos.filter(v => !v.media.src).length, 3);
  advance(33);
  assert.equal(videos.filter(v => !v.media.src).length, 9);
  assert.equal(timers.size, 0);
});

test('a later card keeps its full grace period after removal of the first pending release', () => {
  const { ctx, card, advance, timers } = harness();
  const first = card(1, { videoVisible: false });
  ctx.syncVideoPlayback(first);
  advance(1500);
  const second = card(2, { videoVisible: false });
  ctx.syncVideoPlayback(second);
  ctx.removeReference(first);
  advance(3999);
  assert.ok(second.media.src);
  advance(1);
  assert.ok(!second.media.src);
  assert.equal(timers.size, 0);
});

test('a paused playhead survives unloading, and playing videos resume only after metadata', () => {
  const { ctx, card, advance, hide } = harness();
  const paused = card(0, { videoPaused: true, pausedVideoTime: 23 });
  const playing = card(1, { videoHovered: true, videoHoverReady: true });
  ctx.selected.add(paused);
  ctx.items.forEach(ctx.syncVideoPlayback);
  assert.equal(playing.media.paused, false);
  hide(true);
  advance(4000);
  assert.equal(paused.resumeVideoAt, 23);
  assert.equal(playing.resumeVideoAt, 12);
  hide(false);
  assert.ok(ctx.items.every(v => v.media.src && v.media.paused));
  ctx.items.forEach(v => v.metadata());
  assert.equal(paused.media.currentTime, 23);
  assert.equal(paused.media.paused, true);
  assert.equal(playing.media.currentTime, 12);
  assert.equal(playing.media.paused, false);
  assert.ok(ctx.items.every(v => v.resumeVideoAt === undefined));
});

test('a whole Auto Layout starts only visible videos, respects manual pause and stops on detach', () => {
  const { ctx, card, advance, starts } = harness();
  const layout = { layoutId: 'layout' };
  const a = card(1, layout);
  const b = card(2, layout);
  const c = card(3, { ...layout, videoVisible: false });
  const photo = card(4, { ...layout, type: 'image' });
  const group = [a, b, c, photo];
  ctx.setSelection([a, b]);
  advance(200);
  assert.deepEqual(starts, []);
  ctx.setSelection(group);
  advance(0);
  assert.deepEqual(starts, [1, 2]);
  ctx.setPlayback(b, false);
  ctx.setSelection(group);
  c.videoVisible = true;
  ctx.syncVideoPlayback(c);
  advance(200);
  assert.deepEqual(starts, [1, 2, 3]);
  assert.ok(b.media.paused);
  ctx.removeAutoLayout();
  advance(200);
  assert.ok(group.every(i => !i.layoutId && i.media.paused));
});

test('layout playback cancels queued starts and avoids section, partial and marquee-in-progress selections', () => {
  const { ctx, card, advance, starts } = harness();
  const group = [1, 2, 3, 4].map(x => card(x, { layoutId: 'same', sectionId: 's' }));
  const outsider = card(5);
  ctx.setSelection(group, ['s']);
  advance(500);
  ctx.gesture = { kind: 'marquee' };
  ctx.setSelection(group);
  advance(500);
  ctx.gesture = null;
  ctx.setSelection([...group, outsider]);
  advance(500);
  assert.deepEqual(starts, []);
  ctx.setSelection(group);
  advance(0);
  assert.deepEqual(starts, [1, 2]);
  ctx.setSelection(group.slice(0, 3));
  advance(1000);
  assert.deepEqual(starts, [1, 2]);
  assert.ok(group.every(i => i.media.paused));
  ctx.setSelection(group);
  advance(120);
  ctx.setSelection([]);
  advance(1000);
  assert.ok(group.every(i => i.media.paused));
});
