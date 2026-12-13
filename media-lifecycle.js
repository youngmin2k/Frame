'use strict';

// One scheduler per window. Parked tabs only keep serializable playback state.
// Native replies and timers must resolve against the scheduler that owns the player.
function createMediaLifecycle({ board, api }) {
  let nextVideoID = 0;
  function usesVideoCanvas(item) {
    return item?.type === 'tiktok' || (api.webVideoCanvas && ['youtube', 'webvideo'].includes(item?.type));
  }

  function controlVideoCanvas(item, type, value) {
    if (!item.canvasPlayerId) return;
    (api.controlVideoCanvas ?? api.controlTikTokCanvas)(item.canvasPlayerId, type, value).catch(() => {});
  }

  const webVideoItems = new Map();
  const idleVideoQueue = new Set();
  const idleVideoSlots = new Set();
  const parkedVideoPlayers = new Map();
  const marqueeVideoQueue = new Set();
  const nativeVideoStills = new Map();
  const nativeVideoReleases = new Map();
  const webVideoPreviewSizes = [192, 256, 384, 512, 700];
  const videoHoverDelay = 100;
  const parkedVideoLifetime = 4000;
  let conserveVideo = globalThis.localStorage?.getItem('frame.conserveVideo') === '1';
  const videoQualitySamples = new WeakMap();
  let videoPressureUntil = 0;
  let watchDropsUntil = 0;

  // Only sample during startup. Slow the queue instead of dropping selected clips.
  function videoStartBudget(late) {
    const now = performance.now();
    let sampled = 0, frames = 0, dropped = 0;
    for (const item of selected) {
      if (!item.playing || !item.media?.getVideoPlaybackQuality) continue;
      const q = item.media.getVideoPlaybackQuality();
      const prev = videoQualitySamples.get(item);
      if (prev && now - prev.at < 1500 && q.totalVideoFrames >= prev.frames) {
        frames += q.totalVideoFrames - prev.frames;
        dropped += Math.max(0, q.droppedVideoFrames - prev.dropped);
      }
      videoQualitySamples.set(item, { frames: q.totalVideoFrames, dropped: q.droppedVideoFrames, at: now });
      if (++sampled === 12) break;
    }
    const heap = performance.memory;
    const highDropRate = frames >= 10 && dropped / frames > .08;
    // One dropped frame out of twelve can be a transient decoder start.
    // Ease off immediately, but sample again next batch before holding for
    // 900 ms unless drops are severe, the UI stalls or memory is tight.
    const sustained = highDropRate && (dropped >= 3 || dropped / frames >= .2 || now < watchDropsUntil);
    if (late > 48 || sustained || heap && heap.usedJSHeapSize > heap.jsHeapSizeLimit * .82) {
      videoPressureUntil = now + 900;
    }
    if (highDropRate) watchDropsUntil = now + 900;
    if (conserveVideo || now < videoPressureUntil || highDropRate) return { starts: 1, interval: 195 };
    return { starts: 2, interval: frames >= 8 && dropped === 0 ? 75 : 120 };
  }
  let closingIdlePreviews = 0;
  let previewScheduler;
  let marqueeVideoScheduler;
  let nextMarqueeVideoBatch = 0;
  let webVideoPreviewUpdate;
  let lastVideoPreviewScale;
  let nativeVideoReleaseBatch;

  function batchVideoSelected(item) {
    return item.marqueePlayback || item.layoutPlayback;
  }

  function videoPreviewScale() {
    return view.scale * Math.min(devicePixelRatio, 2);
  }

  function webVideoPreview(item) {
    const focused = item.videoHovered || loopItem === item || selected.size === 1 && selected.has(item);
    const displayed = Math.max(item.width, item.height) * videoPreviewScale();
    const minimum = focused ? 384 : 192;
    const target = Math.max(minimum, displayed);
    const pixels = webVideoPreviewSizes.find(size => size >= target) ?? 700;
    return { pixels, interval: !item.videoCanvasActive ? 160 : item.videoPaused ? 100 : focused ? 50 : conserveVideo ? 140 : 83 };
  }

  function updateWebVideoPreview(item) {
    if (!api.webVideoCanvas || !item.videoCanvasVisible) return;
    const preview = webVideoPreview(item);
    if (item.webVideoPreview?.pixels === preview.pixels && item.webVideoPreview.interval === preview.interval) return;
    item.webVideoPreview = preview;
    controlVideoCanvas(item, 'preview', preview);
  }

  function scheduleWebVideoPreviews() {
    if (!api.webVideoCanvas || document.hidden || webVideoPreviewUpdate) return;
    webVideoPreviewUpdate = requestAnimationFrame(() => {
      webVideoPreviewUpdate = 0;
      webVideoItems.forEach(updateWebVideoPreview);
    });
  }

  function needsIdleWebVideo(item) {
    const poster = item.poster;
    return !item.offlinePreview && !item.videoHasFrame && !item.videoPreviewDeferred &&
      (!poster || poster.complete && !poster.naturalWidth);
  }

  function cancelIdlePreview(item) {
    if (!idleVideoQueue.delete(item) || idleVideoQueue.size || !previewScheduler) return;
    cancelAnimationFrame(previewScheduler);
    previewScheduler = null;
  }

  function scheduleIdlePreviews() {
    if (document.hidden || conserveVideo || previewScheduler || marqueeVideoQueue.size || !idleVideoQueue.size || idleVideoSlots.size + closingIdlePreviews >= 2) return;
    previewScheduler = requestAnimationFrame(() => {
      previewScheduler = null;
      while (!marqueeVideoQueue.size && idleVideoQueue.size && idleVideoSlots.size + closingIdlePreviews < 2) {
        const item = idleVideoQueue.values().next().value;
        idleVideoQueue.delete(item);
        if (!item.node.isConnected || item.node.hidden || !item.videoVisible || document.hidden || item.videoFailed || !needsIdleWebVideo(item)) continue;
        idleVideoSlots.add(item);
        setWebVideoVisibility(item, true, false, false);
      }
    });
  }

  function cancelMarqueeVideo(item) {
    if (!marqueeVideoQueue.delete(item) || marqueeVideoQueue.size) return;
    clearTimeout(marqueeVideoScheduler);
    marqueeVideoScheduler = null;
    scheduleIdlePreviews();
  }

  // Pick only the two players that can start this tick. Re-evaluate the current
  // camera and keep insertion order for ties without sorting the rest of the board.
  function nearestMarqueeVideos(queue, center) {
    let first, second;
    let nearest = Infinity, next = Infinity;
    for (const item of queue) {
      if (!item.node.isConnected || item.node.hidden || !item.videoVisible || item.videoFailed ||
          !batchVideoSelected(item) || item.videoPaused) {
        queue.delete(item);
        continue;
      }
      const distance = (item.x + item.width / 2 - center.x) ** 2 + (item.y + item.height / 2 - center.y) ** 2;
      if (!first || distance < nearest) {
        second = first;
        next = nearest;
        first = item;
        nearest = distance;
      } else if (!second || distance < next) {
        second = item;
        next = distance;
      }
    }
    return second ? [first, second] : first ? [first] : [];
  }

  function scheduleMarqueeVideos() {
    if (document.hidden || marqueeVideoScheduler || !marqueeVideoQueue.size) return;
    const due = Math.max(performance.now(), nextMarqueeVideoBatch);
    marqueeVideoScheduler = setTimeout(() => {
      marqueeVideoScheduler = null;
      if (document.hidden) return;
      const { starts, interval } = videoStartBudget(performance.now() - due);
      const batch = nearestMarqueeVideos(marqueeVideoQueue, worldPoint(boardCenter())).slice(0, starts);
      if (batch.length) globalThis.frameJobs?.interrupt(interval);
      if (batch.length) nextMarqueeVideoBatch = performance.now() + interval;
      for (const item of batch) {
        marqueeVideoQueue.delete(item);
        item.marqueeBatchReady = true;
        syncVideoPlayback(item);
      }
      scheduleMarqueeVideos();
      scheduleIdlePreviews();
    }, Math.max(0, nextMarqueeVideoBatch - performance.now()));
  }

  function releaseIdleSlot(item) {
    if (idleVideoSlots.delete(item)) scheduleIdlePreviews();
  }

  function unparkVideoPlayer(item) {
    clearTimeout(parkedVideoPlayers.get(item));
    parkedVideoPlayers.delete(item);
  }

  function closeVideoPlayer(item) {
    unparkVideoPlayer(item);
    const id = item.canvasPlayerId;
    item.canvasPlayerId = null;
    item.videoReady = false;
    item.webVideoPreview = null;
    if (!id) {
      releaseIdleSlot(item);
      return;
    }
    webVideoItems.delete(id);
    if (!webVideoItems.size && webVideoPreviewUpdate) {
      cancelAnimationFrame(webVideoPreviewUpdate);
      webVideoPreviewUpdate = 0;
    }
    const idle = idleVideoSlots.delete(item);
    if (idle) closingIdlePreviews++;
    (api.closeVideoCanvas ?? api.closeTikTokCanvas)(id).catch(() => {}).finally(() => {
      if (idle) {
        closingIdlePreviews--;
        scheduleIdlePreviews();
      }
    });
  }

  const mediaObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const item = entry.target.reference;
      if (!item.node.isConnected) continue;
      const visible = entry.isIntersecting && entry.intersectionRatio > 0 && !item.node.hidden;
      if (item.type === 'website') {
        websiteCards.visibility(item, visible);
        continue;
      }
      if (item.type === 'file') {
        if (visible) {
          mediaObserver.unobserve(item.node);
          void loadFileThumbnail(item);
        }
        continue;
      }
      if (item.type === 'model') {
        item.modelVisible = visible;
        if (visible && !item.modelMounted) {
          item.modelMounted = true;
          mountModelCard(item);
        }
        syncModelPlayback();
        continue;
      }
      item.videoVisible = visible;
      syncVideoPlayback(item);
    }
    void websiteCards.flush();
  }, { root: board });

  function syncSectionMedia(affected) {
    imageViewport.invalidate();
    for (const item of affected) {
      if (item.type === 'image') imageViewport.moved(item);
      if (!item.node.isConnected || !item.node.hidden) continue;
      if (isVideo(item)) {
        item.videoVisible = item.videoHovered = item.videoHoverReady = item.layoutPlayback = item.marqueePlayback = false;
        clearTimeout(item.videoHoverTimer);
        syncVideoPlayback(item);
      } else if (item.type === 'model') {
        item.modelVisible = false;
        if (hoveredModel === item) hoveredModel = null;
        if (orbitItem === item) setModelOrbit(null);
      } else if (item.type === 'website') {
        websiteCards.visibility(item, false);
      } else if (item.type === 'audio') {
        item.soundMedia?.pause();
      }
    }
    syncModelPlayback();
    void websiteCards.flush();
  }

  function setWebVideoVisibility(item, visible, active, playing) {
    const wasVisible = item.videoCanvasVisible;
    if (wasVisible === visible && active === item.videoCanvasActive) return;
    item.videoCanvasVisible = visible;
    item.videoCanvasActive = active;
    clearTimeout(item.videoLoadTimeout);
    if (visible && !item.videoHasFrame) {
      item.videoLoadTimeout = setTimeout(() => {
        if (active) {
          failVideoCanvas(item, 'The site did not respond in time.');
        } else {
          item.videoPreviewDeferred = true;
          syncVideoPlayback(item);
        }
      }, active ? 35000 : 9000);
    }
    if (visible) {
      unparkVideoPlayer(item);
      if (wasVisible) return;
      if (!item.canvasPlayerId) {
        item.canvasPlayerId = ++nextVideoID;
        item.webVideoPreview = webVideoPreview(item);
        webVideoItems.set(item.canvasPlayerId, item);
      }
      const id = item.canvasPlayerId;
      (api.startVideoCanvas ?? api.startTikTokCanvas)(id, item.path, playing, item.time, item.muted, item.webVideoPreview)
        .then(() => {
          if (webVideoItems.get(id) !== item || !item.videoCanvasVisible) return;
          applyRange(item);
          applySound(item);
          controlVideoCanvas(item, 'play', item.playing);
        }).catch(error => {
          if (webVideoItems.get(id) === item && item.videoCanvasVisible) failVideoCanvas(item, error.message || String(error));
        });
    } else if (wasVisible) {
      if (idleVideoSlots.has(item) || document.hidden) {
        closeVideoPlayer(item);
      } else {
        (api.hideVideoCanvas ?? api.hideTikTokCanvas)(item.canvasPlayerId).catch(() => {});
        parkedVideoPlayers.set(item, setTimeout(() => closeVideoPlayer(item), parkedVideoLifetime));
        if (parkedVideoPlayers.size > 2) closeVideoPlayer(parkedVideoPlayers.keys().next().value);
      }
    }
  }

  function updateVideoLoadingCue(item, playing) {
    const loading = item.videoLoading;
    if (!loading?.isConnected) return;
    clearTimeout(item.videoLoadingTimer);
    loading.classList.remove('is-loading');
    loading.textContent = playing || loading.classList.contains('has-poster') ? '' : 'Hover to preview';
    if (playing) {
      item.videoLoadingTimer = setTimeout(() => {
        loading.textContent = 'Loading video…';
        loading.classList.add('is-loading');
      }, 400);
    }
  }

  function discardNativeVideoStill(item) {
    nativeVideoStills.get(item)?.remove();
    nativeVideoStills.delete(item);
  }

  function keepNativeVideoStill(item) {
    const { media } = item;
    if (media.readyState < 2 || !media.videoWidth || !media.videoHeight) return;
    const still = document.createElement('canvas');
    const scale = Math.min(1, 320 / Math.max(media.videoWidth, media.videoHeight));
    still.width = Math.max(1, Math.round(media.videoWidth * scale));
    still.height = Math.max(1, Math.round(media.videoHeight * scale));
    still.className = 'native-video-still';
    try {
      still.getContext('2d', { alpha: false }).drawImage(media, 0, 0, still.width, still.height);
    } catch { return; }
    discardNativeVideoStill(item);
    if (nativeVideoStills.size >= 24) discardNativeVideoStill(nativeVideoStills.keys().next().value);
    media.after(still);
    nativeVideoStills.set(item, still);
    if (organization.isCollapsed(item.sectionId)) organization.invalidate();
  }

  // Equal 4s grace periods keep deadlines in insertion order. One timer covers
  // the whole queue even when a large section leaves the viewport in a single tick.
  function scheduleNativeVideoRelease(minDelay = 0) {
    if (nativeVideoReleaseBatch || !nativeVideoReleases.size) return;
    const deadline = nativeVideoReleases.values().next().value;
    const delay = Math.max(minDelay, Math.ceil(deadline - performance.now()));
    nativeVideoReleaseBatch = setTimeout(releaseNativeVideos, delay);
  }

  function cancelNativeVideoRelease(item) {
    if (!nativeVideoReleases.delete(item) || nativeVideoReleases.size) return;
    clearTimeout(nativeVideoReleaseBatch);
    nativeVideoReleaseBatch = null;
  }

  function releaseNativeVideos() {
    nativeVideoReleaseBatch = null;
    for (let count = 0; count < 3 && nativeVideoReleases.size; count++) {
      const [item, deadline] = nativeVideoReleases.entries().next().value;
      if (deadline > performance.now()) break;
      nativeVideoReleases.delete(item);
      const { media } = item;
      if (!item.node.isConnected || !media.hasAttribute('src')) continue;
      item.resumeVideoAt ??= item.pausedVideoTime ?? media.currentTime;
      keepNativeVideoStill(item);
      media.pause();
      media.removeAttribute('src');
      media.load();
      syncOfflineVideoPoster(item);
    }
    scheduleNativeVideoRelease(32);
  }

  function syncNativeVideoSource(item, visible) {
    const { media } = item;
    if (visible || !document.hidden && loopItem === item) {
      cancelNativeVideoRelease(item);
      if (!media.hasAttribute('src')) {
        const poster = item.cachedPoster || item.thumbnail;
        if (poster) media.poster = poster;
        media.src = item.src;
      }
    } else if (item.localVideo && media.hasAttribute('src') && !nativeVideoReleases.has(item)) {
      nativeVideoReleases.set(item, performance.now() + 4000);
      scheduleNativeVideoRelease();
    }
  }

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      clearTimeout(marqueeVideoScheduler);
      marqueeVideoScheduler = null;
      marqueeVideoQueue.clear();
      cancelAnimationFrame(previewScheduler);
      previewScheduler = null;
      idleVideoQueue.clear();
      cancelAnimationFrame(webVideoPreviewUpdate);
      webVideoPreviewUpdate = 0;
      parkedVideoPlayers.forEach((_, item) => closeVideoPlayer(item));
    }
    syncModelPlayback();
    items.forEach(syncVideoPlayback);
    scheduleAdjustPreviewDetail();
  });
  window.addEventListener('resize', scheduleAdjustPreviewDetail);

  function removeReference(item) {
    if (item.type === 'image') {
      imageViewport.remove(item);
      pendingAdjustLayers.delete(item);
      removeAdjustLayer(item);
    }
    if (item.type === 'model') {
      item.modelVisible = false;
      if (hoveredModel === item) hoveredModel = null;
      if (orbitItem === item) setModelOrbit(null);
      else syncModelPlayback();
    }
    if (isVideo(item) || item.type === 'model' || item.type === 'website' || item.type === 'file') mediaObserver.unobserve(item.node);
    if (item.type === 'website') websiteCards.remove(item);
    item.disposeMedia?.();
    if (isVideo(item)) {
      cancelMarqueeVideo(item);
      clearTimeout(item.videoHoverTimer);
      clearTimeout(item.videoCardSeekTimer);
    }
    if (usesVideoCanvas(item)) {
      clearTimeout(item.videoLoadingTimer);
      clearTimeout(item.videoLoadTimeout);
      cancelIdlePreview(item);
      closeVideoPlayer(item);
    }
    item.node.remove();
  }

  function failVideoCanvas(item, message) {
    clearTimeout(item.videoLoadTimeout);
    item.videoFailed = true;
    item.videoError = message;
    item.playing = false;
    closeVideoPlayer(item);
    showMediaError(item, message);
    if (loopItem === item) closeLoop();
  }

  (api.onVideoCanvasStatus ?? api.onTikTokCanvasStatus)((id, status) => {
    const item = webVideoItems.get(id);
    if (!item || item.videoFailed) return;
    if (gesture?.kind !== 'resize' || gesture.item !== item) applyVideoSize(item, status.width, status.height);
    if (status.state === 'error') {
      failVideoCanvas(item, status.message);
      return;
    }
    if (!item.videoReady) {
      item.videoReady = true;
      applyRange(item);
      applySound(item);
      controlVideoCanvas(item, 'play', item.playing);
    }
    const durationChanged = item.duration !== status.duration;
    item.duration = status.duration;
    item.time = status.time;
    if (durationChanged) videoNoteDurationChanged(item);
    const stopped = status.ended && item.playing;
    if (stopped) setPlayback(item, false);
    refreshVisibleVideoTimeline(item);
    if (loopItem === item) {
      if (durationChanged) refreshLoop();
      else {
        refreshPlayhead();
        if (stopped) refreshPlay();
      }
    }
  });

  (api.onVideoCanvasFrame ?? api.onTikTokCanvasFrame)(async (id, image) => {
    const item = webVideoItems.get(id);
    if (!item || item.videoFailed || item.decodingFrame) return;
    item.decodingFrame = true;
    try {
      const bitmap = await createImageBitmap(new Blob([image], { type: 'image/jpeg' }));
      try {
        if (webVideoItems.get(id) !== item || item.videoFailed) return;
        const canvas = item.media;
        if (canvas.width !== bitmap.width || canvas.height !== bitmap.height) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
        }
        canvas.getContext('2d').drawImage(bitmap, 0, 0);
        const firstFrame = !item.videoHasFrame;
        item.videoHasFrame = true;
        syncOfflineVideoPoster(item);
        if (item.poster) item.poster.hidden = true;
        clearTimeout(item.videoLoadTimeout);
        clearTimeout(item.videoLoadingTimer);
        item.videoLoading.remove();
        if (firstFrame) syncVideoPlayback(item);
      } finally {
        bitmap.close();
      }
    } catch {
      // The next frame can replace a dropped image.
    } finally {
      item.decodingFrame = false;
    }
  });

  function setPlayback(item, playing, { batch = false } = {}) {
    if (!isVideo(item) || item.videoFailed) return;
    if (playing) {
      if (batchVideoSelected(item) && !batch) item.marqueeBatchReady = true;
      flushVideoCardSeek(item);
      if (Number.isFinite(item.pausedVideoTime)) item.time = item.pausedVideoTime;
      delete item.pausedVideoTime;
    }
    item.videoPaused = !playing;
    syncVideoPlayback(item);
  }

  function syncVideoPlayback(item) {
    if (!isVideo(item) || item.videoFailed || !item.node.isConnected) return;
    const visible = item.videoVisible && !item.node.hidden && !document.hidden;
    const singleSelected = gesture?.kind !== 'marquee' && selected.size === 1 && selected.has(item);
    const focused = visible && (singleSelected || item.videoHovered && item.videoHoverReady);
    const wantsMarquee = visible && batchVideoSelected(item) && !item.videoPaused;
    if (!wantsMarquee) {
      item.marqueeBatchReady = false;
    } else if (focused || item.playing) {
      item.marqueeBatchReady = true;
    }
    if (wantsMarquee && !item.marqueeBatchReady) {
      marqueeVideoQueue.add(item);
      scheduleMarqueeVideos();
    } else {
      cancelMarqueeVideo(item);
    }
    const active = focused || wantsMarquee && item.marqueeBatchReady;
    if (usesVideoCanvas(item)) {
      const wantsIdle = visible && !active &&
        !conserveVideo && (!wantsMarquee && !item.videoHovered || idleVideoSlots.has(item)) && needsIdleWebVideo(item);
      if (!wantsIdle) cancelIdlePreview(item);
      if (active) releaseIdleSlot(item);
      const showIdle = wantsIdle && idleVideoSlots.has(item);
      setWebVideoVisibility(item, active || showIdle, active, active && !item.videoPaused);
      updateWebVideoPreview(item);
      if (wantsIdle && !showIdle) {
        idleVideoQueue.add(item);
        scheduleIdlePreviews();
      }
    } else if (item.type === 'video') {
      syncNativeVideoSource(item, visible);
    }
    const playing = active && !item.videoPaused && item.resumeVideoAt === undefined;
    if (item.playing === playing) return;
    item.playing = playing;
    if (usesVideoCanvas(item)) updateVideoLoadingCue(item, playing);
    item.watchVideoRange?.();
    refreshVideoCard(item);
    if (playing && hasDuration(item)) {
      const [start, end] = item.loopEnabled ? rangeOf(item) : [0, 100];
      const percent = item.time / item.duration * 100;
      if (percent < start || percent >= end) seekVideo(item, start);
    }
    if (usesVideoCanvas(item)) {
      controlVideoCanvas(item, 'play', item.playing);
    } else if (item.type === 'youtube') {
      sendPlayer(item, 'play', item.playing);
    } else if (item.playing) {
      item.media.play().catch(error => {
        if (error.name !== 'AbortError' && item.playing) setPlayback(item, false);
      });
    } else {
      item.media.pause();
    }
    if (loopItem === item) refreshPlay();
  }

  function cameraChanged() {
    const previewScale = videoPreviewScale();
    if (lastVideoPreviewScale !== previewScale) {
      lastVideoPreviewScale = previewScale;
      if (webVideoItems.size) scheduleWebVideoPreviews();
    }
  }

  function toggleSaver() {
    conserveVideo = !conserveVideo;
    localStorage.setItem('frame.conserveVideo', conserveVideo ? '1' : '0');
    items.forEach(syncVideoPlayback);
    scheduleWebVideoPreviews();
  }

  function resourceCounts() {
    return {
      stills: nativeVideoStills.size, releaseQueue: nativeVideoReleases.size,
      queuedStarts: marqueeVideoQueue.size, webPlayers: webVideoItems.size,
      idleStarts: idleVideoQueue.size + idleVideoSlots.size, parked: parkedVideoPlayers.size,
    };
  }

  return {
    usesVideoCanvas, controlVideoCanvas, videoHoverDelay, batchVideoSelected, scheduleWebVideoPreviews,
    cancelIdlePreview, cancelMarqueeVideo, mediaObserver, syncSectionMedia, discardNativeVideoStill,
    cancelNativeVideoRelease, syncNativeVideoSource, removeReference, setPlayback, syncVideoPlayback,
    cameraChanged, toggleSaver, get conserveVideo() { return conserveVideo; },
    resourceCounts, nearestMarqueeVideos, videoStartBudget,
  };
}
