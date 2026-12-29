'use strict';

(() => {
  const { core, event } = window.__TAURI__;
  const request = (action, payload = {}) => core.invoke('frame_request', { action, payload });
  async function cancellable(send, signal) {
    if (!signal) return send();
    signal.throwIfAborted();
    const job = crypto.randomUUID();
    const stop = () => { void request('cancel-job', { job }).catch(() => {}); };
    signal.addEventListener('abort', stop, { once: true });
    try {
      const result = await send(job);
      signal.throwIfAborted();
      return result;
    } finally {
      signal.removeEventListener('abort', stop);
    }
  }
  const libraryRequest = (action, payload, signal) => cancellable(job => request(action, { ...payload, job }), signal);
  const call = async (action, payload) => {
    const result = await request(action, payload);
    const convert = item => {
      if (item?.previewPath) item.src = core.convertFileSrc(item.previewPath);
      else if (item && !item.src && ['image', 'video', 'audio', 'model', 'file'].includes(item.type)) {
        item.src = core.convertFileSrc(item.path);
      }
      if (item?.cachedPosterPath) item.cachedPoster = core.convertFileSrc(item.cachedPosterPath);
      return item;
    };
    if (Array.isArray(result)) return result.map(convert);
    if (result?.scene) result.scene.elements = result.scene.elements.map(convert);
    if (result?.items) result.items = result.items.map(convert);
    if (result?.xAttachments) result.xAttachments = result.xAttachments.map(convert);
    if (result?.matches) result.matches.forEach(match => convert(match.media));
    return convert(result);
  };
  let frameCallback;
  const channels = new Map();
  const pendingDrops = new Map();
  const dropListener = event.listen('frame-drop-paths', ({ payload }) => {
    pendingDrops.get(payload.id)?.(payload.paths);
  });
  function dropPaths(files) {
    const webview = window.chrome?.webview;
    if (!webview?.postMessageWithAdditionalObjects) return Promise.resolve([]);
    return new Promise(resolve => {
      const id = crypto.randomUUID();
      const finish = paths => {
        clearTimeout(timeout);
        pendingDrops.delete(id);
        resolve(paths);
      };
      const timeout = setTimeout(() => finish([]), 1200);
      pendingDrops.set(id, finish);
      dropListener.then(() => webview.postMessageWithAdditionalObjects('frame-drop:' + id, files))
        .catch(() => finish([]));
    });
  }
  const writeMediaChunk = (id, position, data) => core.invoke('write_media_chunk', data, {
    headers: { 'x-frame-transfer': id, 'x-frame-position': String(position) },
  });
  async function transferMedia(blob, name, finish) {
    const id = await request('transfer-begin', { name, size: blob.size });
    try {
      const chunkSize = 1024 * 1024;
      for (let position = 0; position < blob.size; position += chunkSize) {
        const data = await blob.slice(position, position + chunkSize).arrayBuffer();
        await writeMediaChunk(id, position, data);
      }
      return await finish(id);
    } catch (error) {
      await request('transfer-cancel', { id }).catch(() => {});
      throw error;
    }
  }
  window.frame = {
    webVideoCanvas: true,
    overviewImages: (paths, signal) => cancellable(job => core.invoke('overview_images', { paths, job }), signal),
    getWindowState: () => request('window-state'),
    setOverlay: (opacity, pass) => request('window-overlay', { opacity, pass }),
    onOverlayReset: callback => event.listen('frame-overlay-reset', callback),
    getWindowBounds: () => request('window-bounds'),
    moveWindow: (x, y) => request('window-move', { x, y }),
    windowAction: action => request('window-action', { action }),
    markDirty: value => request('dirty', { value }).catch(() => {}),
    confirmDiscard: action => request('discard', { action }),
    getPlayerOrigin: () => request('origin'),
    watchBoardPreview: (id, show) => event.listen('board-preview-' + id, ({ payload }) => show(payload)),
    selectBoard: preview => call('select-board', { preview }),
    openBoard: (path, preview) => call('open-board', { path, preview }),
    releaseBoardMedia: lease => request('release-board-media', { lease }).catch(() => {}),
    chooseLibraryFolder: signal => libraryRequest('library-folder', {}, signal),
    onLibraryProgress: callback => event.listen('frame-library-progress', ({ payload }) => callback(...payload)),
    scanLibrary: (rebuild = false, signal) => libraryRequest('library-scan', { rebuild }, signal),
    libraryAnalyze: ({ board, index }, signal, hashOnly = false) => libraryRequest('library-analyze', { board, index, hashOnly }, signal),
    libraryThumbnail: ({ board, index }) => request('library-thumbnail', { board, index }),
    libraryOcr: ({ board, index }) => request('library-ocr', { board, index }),
    libraryReference: ({ board, index }) => call('library-reference', { board, index }),
    locateLibraryReference: ({ board, index }, openRevision) => request('library-locate', { board, index, openRevision }),
    saveBoard: async (path, scene, saveAs, diskRevision, copyOnly, otherBoards, share = false, signal) => {
      const payload = { path, scene, saveAs, diskRevision, copyOnly, otherBoards, share };
      if (!signal) return request('save-board', payload);
      signal.throwIfAborted();
      const job = crypto.randomUUID();
      const stop = () => { void request('cancel-job', { job }).catch(() => {}); };
      signal.addEventListener('abort', stop, { once: true });
      try {
        return await request('save-board', { ...payload, job });
      } catch (error) {
        if (signal.aborted) throw new DOMException('Save cancelled', 'AbortError');
        throw error;
      } finally {
        signal.removeEventListener('abort', stop);
      }
    },
    inspectBoard: (path, scene) => request('board-health', { path, scene }),
    startShare: () => request('share-create'),
    shareSource: (batch, link, kind, download) => request('share-source', { batch, link, kind, download }),
    finishShare: batch => request('share-close', { batch }),
    versions: (action, path, options) => request(action, { path, ...options }),
    restoreVersion: (path, id) => call('version-restore', { path, id }),
    relinkBoard: paths => call('board-relink', { paths }),
    recognizeCardText: pixels => core.invoke('recognize_card_text', pixels),
    translateText: (text, target) => request('translate-text', { text, target }),
    translationPacks: () => request('translation-packs'),
    downloadTranslationPack: target => request('download-translation-pack', { target }),
    removeTranslationPack: target => request('remove-translation-pack', { target }),
    clearTranslationPacks: () => request('clear-translation-packs'),
    pinterestSearchImage: link => core.invoke('pinterest_search_image', { link }),
    importPinterestBoard: link => request('pinterest-board', { link }),
    writeRecovery: (title, scene, tab) => request('recovery-write', { title, scene, tab }),
    clearRecovery: tab => request('recovery-clear', { tab }),
    listRecovery: () => request('recovery-list'),
    openRecovery: id => call('recovery-open', { id }),
    discardRecovery: id => request('recovery-discard', { id }),
    selectMedia: () => call('select-media'),
    dropFiles: async files => {
      const paths = typeof files[0] === 'string' ? files : await dropPaths(files);
      const result = await call('drop-files', { paths: paths.filter(Boolean) });
      if (typeof files[0] !== 'string') {
        for (const [index, file] of files.entries()) {
          if (paths[index]) continue;
          try {
            const item = await transferMedia(file, file.name, id => call('transfer-finish', { id }));
            if (item) result.items.push(item);
            else result.skipped++;
          } catch {
            result.skipped++;
          }
        }
      }
      return result;
    },
    importImage: (blob, name) => transferMedia(blob, name, id => call('transfer-finish', { id })),
    backgroundModelStatus: mode => request('background-model-status', { mode }),
    downloadBackgroundModel: (mode, job, smaller = false) => request('background-model-download', { mode, job, smaller }),
    removeBackground: (source, name, mode, job) => typeof source === 'string' ?
      call('remove-background', { path: source, name, mode, job }) :
      transferMedia(source, name, id => call('remove-background', { id, name, mode, job })),
    onBackgroundProgress: callback => event.listen('frame-background-progress', ({ payload }) => callback(payload)),
    importMediaStream: async (stream, name, limit) => {
      const id = await request('transfer-begin', { name });
      const reader = stream.getReader();
      let position = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (position + value.byteLength > limit) throw new Error('Above 512 MiB. Download in your browser and add the local file.');
          for (let offset = 0; offset < value.byteLength; offset += 1024 * 1024) {
            const data = value.slice(offset, offset + 1024 * 1024);
            await writeMediaChunk(id, position, data.buffer);
            position += data.byteLength;
          }
        }
        return await call('transfer-finish', { id });
      } catch (error) {
        await reader.cancel().catch(() => {});
        await request('transfer-cancel', { id }).catch(() => {});
        throw error;
      } finally {
        reader.releaseLock();
      }
    },
    exportImage: (blob, name) => transferMedia(blob, name, id => request('image-export', { id })),
    copyImage: blob => transferMedia(blob, 'Clipboard image.png', id => request('clipboard-image', { id })),
    dragOriginalFiles: paths => request('drag-original-files', { paths }),
    captureVideoCanvas: id => core.invoke('capture_web_video_frame', { id }),
    captureRemoteVideoFrame: (link, time) => core.invoke('capture_remote_video_frame', { link, time }),
    resolveLink: (link, hint, expandPost = false) => call('resolve-link', { link, hint, expandPost }),
    captureWebsite: link => request('website-preview', { link }),
    openWebsiteSession: (id, link) => request('website-live-open', { id, link }),
    websiteSessionFrame: id => core.invoke('website_frame', { id }),
    controlWebsiteSession: (id, type, value) => request('website-live-control', { id, type, value }),
    openWebsite: link => request('open-website', { link }),
    reportBug: () => request('report-bug'),
    checkUpdate: token => request('check-update', { token }),
    installedRelease: () => request('installed-release'),
    associateBoards: () => request('associate-boards'),
    installUpdate: (version, token, board) => request('install-update', { version, token, board }),
    startupBoard: () => request('startup-board'),
    beginCompression: (name, source) => request('transfer-begin', { name, source }),
    writeMediaChunk,
    finishCompression: id => call('transfer-finish', { id }),
    cancelCompression: id => request('transfer-cancel', { id }),
    openLocalFile: path => request('open-file', { path }),
    documentPage: (path, page) => request('document-page', { path, page }),
    ebookChapter: (path, page) => request('document-ebook-chapter', { path, page }),
    fileThumbnail: async path => {
      const thumbnail = await request('file-thumbnail', { path });
      return thumbnail ? core.convertFileSrc(thumbnail) : null;
    },
    localAsset: path => core.convertFileSrc(path),
    copy: elements => request('copy', { elements }),
    copyColor: color => request('copy-color', { color }),
    pickScreenColor: async signal => {
      const id = crypto.randomUUID();
      const cancel = () => request('cancel-screen-color', { id }).catch(() => {});
      if (signal.aborted) return null;
      signal.addEventListener('abort', cancel, { once: true });
      try {
        return await request('pick-screen-color', { id });
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    },
    paste: () => call('paste'),
    menu: (kind, options) => request('menu', { kind, options }),
    onWindowState: callback => event.listen('frame-window-state', ({ payload }) => callback(payload)),
    onCommand: callback => event.listen('frame-command', ({ payload }) => callback(payload.command, payload.value)),
    startVideoCanvas: (id, link, playing, time, muted, preview) => {
      if (channels.has(id)) return channels.get(id).then(() => request('web-video-control', { id, type: 'show' }));
      const frames = new core.Channel();
      frames.onmessage = data => frameCallback?.(id, data);
      const ready = core.invoke('start_web_video', { id, link, playing, time, muted, preview, frames }).catch(error => {
        channels.delete(id);
        throw error;
      });
      channels.set(id, ready);
      return ready;
    },
    hideVideoCanvas: async id => {
      if (channels.has(id)) {
        await channels.get(id);
        await request('web-video-control', { id, type: 'hide' });
      }
    },
    closeVideoCanvas: async id => {
      const ready = channels.get(id);
      channels.delete(id);
      await ready?.catch(() => {});
      await request('web-video-control', { id, type: 'close' });
    },
    controlVideoCanvas: async (id, type, value) => {
      if (channels.has(id)) {
        await channels.get(id);
        await request('web-video-control', { id, type, value });
      }
    },
    onVideoCanvasFrame: callback => { frameCallback = callback; },
    onVideoCanvasStatus: callback => event.listen('frame-web-video-status', ({ payload }) => callback(payload.id, payload.status)),
    openVideoPanel: link => request('web-video-panel', { link }),
  };

  // Mirror the native cfg(windows) adapters. Feature detection here is for
  // discoverability only. Rust enforces permissions and validates every file.
  if (!navigator.platform.startsWith('Win')) {
    for (const name of [
      'setOverlay', 'onOverlayReset', 'recognizeCardText', 'libraryOcr',
      'captureWebsite', 'openWebsiteSession', 'controlWebsiteSession', 'websiteSessionFrame',
      'pickScreenColor', 'dragOriginalFiles', 'captureVideoCanvas', 'captureRemoteVideoFrame',
      'backgroundModelStatus', 'downloadBackgroundModel', 'removeBackground', 'onBackgroundProgress',
      'associateBoards', 'installedRelease', 'checkUpdate', 'installUpdate',
    ]) delete window.frame[name];
  }
})();
