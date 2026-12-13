// Injected only into a private benchmark renderer before it creates media.
// Weak references avoid turning the instrumentation into a retention root.
const benchLifetime = (() => {
  const urls = new Set();
  const players = new Set();
  const contexts = new Set();
  const seen = new WeakSet();
  const track = (set, value) => {
    if (value && !seen.has(value)) {
      seen.add(value);
      set.add(new WeakRef(value));
    }
    return value;
  };
  const live = set => {
    const result = [];
    for (const ref of set) {
      const value = ref.deref();
      if (!value) set.delete(ref);
      else result.push(value);
    }
    return result;
  };
  const make = URL.createObjectURL.bind(URL);
  const release = URL.revokeObjectURL.bind(URL);
  URL.createObjectURL = value => {
    const url = make(value);
    urls.add(url);
    return url;
  };
  URL.revokeObjectURL = url => { urls.delete(url); release(url); };
  const create = Document.prototype.createElement;
  Document.prototype.createElement = function(...args) {
    const value = create.apply(this, args);
    return value instanceof HTMLMediaElement ? track(players, value) : value;
  };
  const get = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function(kind, ...args) {
    const context = get.call(this, kind, ...args);
    return /webgl/.test(kind) ? track(contexts, context) : context;
  };
  const images = new Set();
  const decode = window.createImageBitmap.bind(window);
  window.createImageBitmap = async (...args) => track(images, await decode(...args));
  return () => {
    const media = live(players);
    return {
      ...frameJobs.sample(), urls: urls.size,
      bitmaps: live(images).filter(v => v.width > 0).length,
      webgl: live(contexts).filter(v => !v.isContextLost()).length,
      players: media.filter(v => v.isConnected).length,
      detachedSources: media.filter(v => !v.isConnected && (v.hasAttribute('src') || v.srcObject)).length,
      decoded: media.filter(v => v.readyState >= 2).length,
      playing: media.filter(v => !v.paused).length,
      stills: nativeVideoStills.size, releaseQueue: nativeVideoReleases.size,
      queuedStarts: marqueeVideoQueue.size, webPlayers: webVideoItems.size,
      idleStarts: idleVideoQueue.size + idleVideoSlots.size, parked: parkedVideoPlayers.size,
      heapBytes: performance.memory?.usedJSHeapSize,
    };
  };
})();
