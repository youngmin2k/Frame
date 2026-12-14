// Appended only to a private copy of renderer.js, so this exercises its real handlers.
;(async function benchmarkFrame() {
  const invoke = (action, payload = {}) => window.__TAURI__.core.invoke('frame_request', { action, payload });
  const { name, dir, count, fitAll, soakMinutes, overlay, lifetime, quality, limits } = await invoke('bench-options');
  const log = (stage, fields = {}) => invoke('bench-log', { stage, at: Date.now(), ...fields });
  const now = () => performance.now();
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const tick = () => new Promise(resolve => requestAnimationFrame(() => resolve(now())));
  const check = (ok, message) => { if (!ok) throw Error(message); };
  const errors = [];
  window.addEventListener('error', event => errors.push(event.message));
  window.addEventListener('unhandledrejection', event => errors.push(String(event.reason)));

  async function until(predicate, message, timeout = 15000) {
    const start = now();
    while (!predicate()) {
      check(now() - start < timeout, message);
      await tick();
    }
  }

  async function frames(update) {
    let last = await tick();
    const intervals = [];
    for (let i = 0; i < 24; i++) {
      update(i);
      const current = await tick();
      intervals.push(current - last);
      last = current;
    }
    return intervals;
  }

  async function openSource() {
    const start = now();
    const paints = [];
    const observer = !soakMinutes && PerformanceObserver.supportedEntryTypes.includes('element') ?
      new PerformanceObserver(list => paints.push(...list.getEntries())) : null;
    observer?.observe({type:'element'});
    const result = await api.openBoard(dir + '/source.frame');
    const read = now();
    loadBoard(result);
    const mount = now();
    check(items.length === count && !result.scene.skipped, 'Unexpected card count');
    const visible = items.filter(c => c.type === 'image' && c.x < board.clientWidth && c.y < board.clientHeight);
    const first = visible.length ? Promise.any(visible.map(c => c.media.decode().then(() => now()-start))).catch(()=>null) : null;
    await tick();
    const second = await tick();
    await until(() => visible.every(c => c.node.isConnected && c.media.naturalWidth), 'Visible image did not load');
    await tick();
    const visibleReady = now() - start;
    const firstDecode = await first;
    if (observer && visible.length && !paints.some(p => p.identifier === 'reference')) await delay(180);
    if (observer) paints.push(...observer.takeRecords());
    observer?.disconnect();
    const timings = paints.filter(p => p.identifier === 'reference' && p.renderTime >= start).map(p => p.renderTime-start);
    await log('opened', { backend: read - start, build: mount - read, second: second - start,
      firstDecode, firstPaint: timings.length ? Math.min(...timings) : null, reportedPaints: timings.length, visibleReady, visible: visible.length, dom: world.getElementsByTagName('*').length,
      loaded: items.filter(v => v.type === 'image' && v.media.naturalWidth).length });
  }

  async function checkScope() {
    const { inside, outside, sessionBytes } = await invoke('bench-scope', { path: items[0].path });
    check(inside && !outside, 'Unexpected native asset scope');
    const denied = { type: 'image', path: dir + '/outside.jpg' };
    let rejected = false;
    try {
      await api.saveBoard(dir + '/rejected.frame', { elements: [denied] }, false);
    } catch (error) {
      rejected = String(error).includes('Open or import the media');
    }
    check(rejected, 'Unopened fixture must fail the native save allowlist check');
    await log('scope', { inside, outside, rejected, sessionBytes });
  }

  async function checkConflict() {
    const target = dir + '/saved.frame';
    loadBoard(await api.openBoard(target));
    const initial = diskRevision;
    check(initial, 'Missing on-disk revision');
    await save();
    check(diskRevision && diskRevision !== initial, 'Could not update the same file');
    const external = await api.saveBoard(target, sceneSnapshot(), false, diskRevision);
    check(external.diskRevision && external.diskRevision !== diskRevision, 'Second writer did not save');
    const before = historyState();
    items[0].x += 20;
    changed(before);
    const pending = run('save');
    const conflict = element('save-conflict');
    await until(() => conflict.open, 'Stale save was not blocked');
    check(!element('conflict-reload').hidden, 'Reload unavailable');
    conflict.querySelector('[value="cancel"]').click();
    await pending;
    check(revision !== savedRevision && !conflict.open, 'Conflict dismissed unsaved changes');
    const current = await api.openBoard(target);
    check(current.diskRevision === external.diskRevision &&
      current.scene.elements[0].x === items[0].x - 20, 'Conflicting writer replaced the board');
    await api.releaseBoardMedia(current.packageLease);
    await log('conflict', { preserved: true, keptEdits: true });
    const history = await api.versions('version-list', target);
    check(history.versions.length >= 2 && history.used > 0, 'Missing versions after overwrite');
    const { id } = history.versions[0];
    const pinned = await api.versions('version-pin', target, { id, pinned: true });
    check(pinned.versions[0].pinned, 'Pin was not saved');
    const version = await api.restoreVersion(target, id);
    check(!version.filePath && !version.scene.skipped && version.scene.elements.length === count, 'Version did not open as a copy');
    await api.versions('storage-clear', target);
    const media = new Image();
    media.src = version.scene.elements[0].src;
    await media.decode();
    check(media.naturalWidth && items[0].media.naturalWidth, 'Clearing idle cache removed active media');
    const dirty = revision, x = items[0].x;
    await run('versions');
    const preview = [...element('version-list').querySelectorAll('button')].find(b => b.textContent === 'Preview');
    check(preview, 'No version preview command');
    preview.click();
    await until(() => canvasLocked && !element('versions').open, 'Version preview not locked');
    check(!boardPath && restoredVersion && revision === savedRevision && boardTabs.count === 2, 'Preview was not detached');
    await run('delete');
    check(items.length === count, 'Edited a locked preview');
    await run('close-tab');
    check(boardTabs.count === 1 && !canvasLocked && revision === dirty && items[0].x === x, 'Preview lost edits in current tab');
    await log('versions', { restored: true, pinned: true, activeMedia: true, preview: true });
    await api.releaseBoardMedia(version.packageLease);
  }

  async function checkSharing() {
    const before = JSON.stringify(sceneSnapshot());
    await run('share-board');
    check(element('share-board').open && !element('share-save').disabled, 'Local package not ready');
    check(element('share-summary').textContent.startsWith(count + ' included'), 'Incorrect share count');
    element('share-close').click();
    await tick();
    const batch = await api.startShare();
    for (const download of [true, false]) {
      let denied = '';
      try { await api.shareSource(batch, 'https://media.test/source.png', 'image', download); }
      catch (error) { denied = String(error); }
      check(denied.includes('Not a public link'), 'Share transfer did not reject a private link');
    }
    await api.finishShare(batch);
    check(JSON.stringify(sceneSnapshot()) === before, 'Closing sharing changed board');
    await log('sharing', { local: count, privateDenied: true, untouched: true });
  }

  async function videoTest() {
    const videos = items.slice();
    const playing = v => !v.media.paused && v.media.currentTime > 0;
    await until(() => videos.every(v => v.media.readyState >= 1), 'Video metadata unavailable');
    check(videos.every(v => v.media.muted && v.media.paused), 'Unexpected initial video state');
    setSelection([videos[0]]);
    await until(() => playing(videos[0]), 'Selected video did not play');
    await delay(650);
    const quality = () => videos.map(v => v.media.getVideoPlaybackQuality());
    const initial = quality();
    const budgets = globalThis.__benchVideoBudget = [];
    setSelection(videos);
    const start = now();
    for (const item of selected) {
      item.marqueePlayback = true;
      setPlayback(item, true, { batch: true });
    }
    await until(() => videos.every(playing), 'Some selected videos did not play');
    const groupMs = now() - start;
    const first = quality();
    delete globalThis.__benchVideoBudget;
    const startup = key => first.reduce((sum, q, i) => sum + q[key] - initial[i][key], 0);
    const steadyFrom = Date.now();
    await delay(2500);
    const last = quality();
    const steadyUntil = Date.now();
    const delta = key => last.reduce((sum, q, i) => sum + q[key] - first[i][key], 0);
    const total = delta('totalVideoFrames');
    check(videos.every(playing) && last.every((q, i) => q.totalVideoFrames > first[i].totalVideoFrames),
      'Not all players advanced');
    setSelection([]);
    await until(() => videos.every(v => v.media.paused), 'Deselection did not pause videos');
    view.x = -5000;
    renderView();
    await until(() => videos.every(v => !v.media.hasAttribute('src')), 'Offscreen sources still loaded', 8000);
    view.x = 0;
    renderView();
    await until(() => videos.every(v => v.media.readyState >= 1), 'Video reload failed');
    await log('video', { groupMs, total, dropped: delta('droppedVideoFrames'), steadyFrom, steadyUntil,
      startupTotal: startup('totalVideoFrames'), startupDropped: startup('droppedVideoFrames'), budgets });
    if (lifetime) await checkVideoControls(videos);
  }

  async function checkVideoControls(videos) {
    for (const v of videos) {
      const hover = type => v.node.dispatchEvent(new PointerEvent(type, { pointerType: 'mouse' }));
      hover('pointerenter');
      await until(() => v.playing && !v.media.paused, 'Hover did not play');
      check(v.media.muted && videos.every(other => other === v || other.media.paused), 'Hover started sound or another player');
      hover('pointerleave');
      await until(() => v.media.paused, 'Hover did not pause');
    }
    setSelection(videos);
    for (const v of videos) {
      v.marqueePlayback = true;
      setPlayback(v, false);
      seekVideo(v, 80);
    }
    const atSeek = v => v.media.paused && !v.media.seeking && Math.abs(v.media.currentTime / v.duration - .8) < .01;
    await until(() => videos.every(atSeek), 'Paused seek failed');
    await delay(300);
    check(videos.every(atSeek), 'Playhead moved while paused');
    const looped = new Set();
    for (const v of videos) {
      check(v.loopEnabled && rangeOf(v).join() === '5,85', 'Wrong loop fixture');
      setPlayback(v, true, { batch: true });
    }
    await until(() => {
      for (const v of videos) {
        const ratio = v.media.currentTime / v.duration;
        if (!v.media.paused && !v.media.seeking && ratio >= .049 && ratio < .15) looped.add(v);
      }
      return looped.size === videos.length;
    }, 'Loop failed to return to in-point');
    setSelection([]);
    await until(() => videos.every(v => v.media.paused && v.media.muted), 'Player stayed active after loop');
    await log('controls', { hovered: videos.length, pausedSeek: 80, looped: looped.size });
  }

  async function checkViewing() {
    const pair = items.slice(0, 2);
    setSelection(pair);
    const before = JSON.stringify(sceneSnapshot());
    const oldRevision = revision;
    await run('commands');
    const input = element('commands').querySelector('input');
    input.value = 'tìm kiếm';
    input.dispatchEvent(new Event('input'));
    check(element('command-results').firstChild?.textContent.includes('Find on canvas'), 'Command matches failed');
    element('commands').close();
    await tick();
    await run('lock-canvas');
    for (const action of ['paste','delete','undo','pen','duplicate','layer-front','auto-layout','drop','note']) await run(action);
    check(canvasLocked && tool === 'select' && revision === oldRevision && JSON.stringify(sceneSnapshot()) === before, 'Lock permitted an edit');
    await run('presentation');
    check(viewer.active, 'Presentation did not open');
    const key = (key, code, type = 'keydown') => window.dispatchEvent(new KeyboardEvent(type, { key, code, bubbles: true }));
    key('ArrowRight','ArrowRight');
    check(element('canvas-viewer').querySelector('output').value.startsWith('2 / 2'), 'Presentation order failed');
    key('Escape','Escape');
    peekPointer = null;
    await run('peek', { code: 'KeyQ' });
    check(viewer.active, 'Peek failed');
    key('q', 'KeyQ', 'keyup');
    check(!viewer.active && JSON.stringify(sceneSnapshot()) === before && selected.size === 2 && revision === oldRevision, 'Temporary viewing changed board');
    await run('lock-canvas');
    await run('saved-views');
    const form = element('view-create');
    form.elements.name.value = 'Study';
    form.requestSubmit();
    const { savedViews } = organization.getData();
    check(savedViews.length === 1 && savedViews[0].name === 'Study', 'Could not save view');
    organizer.close();
    view.x += 100;
    await run('view-1');
    check(Math.abs(view.x - JSON.parse(before).translate.translateX) < .001, 'View center did not restore');
    await run('undo');
    check(!organization.getData().savedViews.length, 'Undo failed for Saved Views');
    if (overlay) {
      check(api.setOverlay, 'Windows overlay bridge missing');
      try {
        await api.setOverlay(75, false);
        const result = await invoke('bench-overlay');
        check(!result.pass && result.alpha === 191, 'Opacity failed');
        for (const exit of ['key', 'tray']) {
          await api.setOverlay(80, true);
          const enabled = await invoke('bench-overlay');
          check(enabled.pass && enabled.alpha === 204, 'Overlay did not enable');
          let tray = enabled.tray;
          for (let attempts = 0; !tray && attempts < 15; attempts++) {
            await delay(100);
            tray = (await invoke('bench-overlay')).tray;
          }
          check(tray, 'Shell did not report a notification icon');
          const restored = await invoke('bench-overlay', { exit });
          check(!restored.pass && restored.alpha === 255, 'Exit failed ' + exit);
          let stillRegistered = restored.tray;
          for (let attempts = 0; stillRegistered && attempts < 15; attempts++) {
            await delay(100);
            stillRegistered = (await invoke('bench-overlay')).tray;
          }
          check(!stillRegistered, 'Shell still reports the notification icon');
        }
        await log('overlay', { opacity: true, exits: true, trayRegistration: true });
      } finally { await api.setOverlay(100, false); }
    }
    await log('viewing', { lock: true, peek: true, present: true, views: true, commands: true });
  }

  async function checkLibrary() {
    await invoke('bench-library');
    const stale = new AbortController();
    const interrupted = api.scanLibrary(false, stale.signal);
    stale.abort();
    check(await interrupted.then(() => false, () => true), 'Cancelled scan delivered a result');
    const scan = await api.scanLibrary(true);
    check(scan.boards === 3 && scan.entries.length === 2 * count + 4, 'Library missing boards');
    const next = await api.scanLibrary();
    check(!next.updated && next.entries.length === scan.entries.length, 'Library reindexed stable files');
    const entry = scan.entries.find(item => item.title === 'ref0.jpg');
    const job = new AbortController();
    const analysis = api.libraryAnalyze(entry, job.signal);
    job.abort();
    check(await analysis.then(() => false, () => true), 'Cancelled analysis delivered a result');
    const info = await api.libraryAnalyze(entry);
    check(info.width > 0 && info.digest && info.sample, 'Missing source descriptor');
    await log('cancelLibrary', {scan:true, analysis:true, retry:true});
    const field = name => element('library-' + name);
    const choose = (name, value) => { field(name).value = value; field(name).dispatchEvent(new Event('change')); };
    boardLibrary.open();
    field('query').value = 'ref0.jpg';
    await until(() => field('results').children.length && !field('open').disabled, 'Missing results');
    field('star').click();
    await until(() => field('star').getAttribute('aria-pressed') === 'true', 'Favorite missing');
    choose('collection','favorites');
    await until(() => field('status').textContent.includes('of 2 references') && !field('status').textContent.includes('Checking'), 'Expected two favorite copies');
    choose('match','exact');
    await until(() => field('status').textContent.includes('of 1 references'), 'Exact match failed');
    field('compare').click();
    check(field('pair').open && field('pair').querySelectorAll('article').length === 2, 'Missing comparison');
    field('pair').close();
    field('back').click();
    choose('match','near');
    check(field('results').children.length, 'No similar images found');
    field('back').click();
    choose('collection','');
    field('filter').click();
    choose('kind','image');
    field('name').value = 'Art';
    field('save').click();
    check(field('collection').value === '0', 'Missing collection');
    libraryDialog.close();
    await tick();
    boardSearch.open();
    element('reference-filter-toggle').click();
    const orientation = element('reference-search-filters').querySelector('[aria-label="orientation"]');
    orientation.value = info.width > info.height ? 'landscape' : info.width < info.height ? 'portrait' : 'square';
    orientation.dispatchEvent(new Event('change'));
    await until(() => element('board-search-results').children.length, 'Image filters returned no results');
    boardSearch.reset();
    localStorage.removeItem('frame.library.personal.v1');
    for (const size of [10000, 50000]) {
      const start = now();
      const rows = Array.from({ length: size }, (_, index) => indexLibraryEntry({
        ...entry, index, title: 'Asset ' + index, tags: [index % 3 ? 'sky' : 'ocean'], preview: false,
      }));
      const indexed = now();
      const timings = [];
      let found;
      for (let i = 0; i < 9; i++) {
        const from = now();
        found = findLibraryMatches(rows, 'asset ocean', ['asset','ocean']);
        timings.push(now() - from);
      }
      check(found.length === Math.ceil(size / 3), 'Library query lost results');
      // Measure seven visible rows independently, including layout and frame scheduling.
      const test = libraryDialog.cloneNode(true);
      test.removeAttribute('id');
      document.body.append(test);
      const copy = createLibraryDialog(test, { api: {scanLibrary: async () => ({root:dir, entries:found.slice(0,7).map(r=>r.entry)})}, setIcon, notify: msg => {throw Error(msg);} });
      const renderStart = now();
      copy.open();
      await tick();
      await tick();
      check(test.querySelector('#library-results').children.length === 7 && !libraryDialog.open, 'Result slice failed');
      test.close();
      test.remove();
      await log('query' + size, { index: indexed - start, median: timings.sort((a,b)=>a-b)[4], rows: now()-renderStart });
    }
    await log('library', { boards: scan.boards, favorites: true, exact: true, related: true, filters: true });
  }

  async function checkLegacy() {
    let disk;
    for (const name of ['legacy.purgif','legacy.frame']) {
      const source = await api.openBoard(dir + '/' + name);
      check(!source.scene.skipped, 'Skipped legacy content ' + name);
      loadBoard(source);
      const inspect = () => {
        const scene = sceneSnapshot();
        const [a,b,c,d] = scene.elements;
        if (name.endsWith('.purgif')) {
          check(a.type === 'image' && b.path === 'Đèn vàng', 'AnimRef image or Unicode text missing');
        } else {
          check(a.path === 'Đèn vàng' && a.noteFill?.toLowerCase() === '#ffe813', 'Note fill lost');
          check(b.cornerRadius === 13 && b.shape === 'rectangle' && b.groupId && a.groupId === b.groupId, 'Shape or group lost');
          check(scene.sections[0]?.collapsed && scene.sections[0]?.id === a.sectionId && items[0].node.hidden, 'Collapsed section lost');
          check(scene.savedViews[0]?.scale === 1.25 && scene.currentScale === .75, 'Camera lost');
          check(c.layoutId && d.layoutId === c.layoutId && c.layoutGap === 14, 'Layout lost');
          check(c.imageView?.rotation === 90 && c.imageView?.crop?.w === .7 && c.adjustments?.exposure === .75 && c.blendMode === 'multiply', 'Image edits lost');
        }
        return scene;
      };
      const scene = inspect();
      const copy = await api.saveBoard(dir+'/converted.frame',scene,false,disk);
      check(copy?.diskRevision, 'Legacy save failed');
      disk = copy.diskRevision;
      loadBoard(await api.openBoard(copy.filePath));
      inspect();
    }
    for (const file of ['S1_redbar.pur','S1_redbar-new.pur']) {
      const original = await api.openBoard(dir + '/src-tauri/src/pur_test_data/' + file);
      check(original.importedPureRef && !original.scene.skipped && !original.filePath, 'Unsafe import ' + file);
      loadBoard(original);
      const verify = async () => {
        check(items.length === 1 && items[0].type === 'image' && items[0].width === 1000 &&
          items[0].height === 750 && items[0].x === 0 && items[0].y === 0, 'PureRef geometry ' + file);
        await until(() => items[0].media.naturalWidth === 64 && items[0].media.naturalHeight === 48,
          'Original PureRef PNG missing');
      };
      await verify();
      check(!boardPath && revision !== savedRevision, 'PureRef file associated with Save');
      const copy = await api.saveBoard(dir+'/converted.frame',sceneSnapshot(),false,disk);
      check(copy?.diskRevision, 'PureRef conversion failed');
      disk = copy.diskRevision;
      loadBoard(await api.openBoard(copy.filePath));
      await verify();
    }
    await log('legacy', {purgif:true,frame:true,pur110:true,pur213:true});
  }

  async function checkLargeExports() {
    const dialog = element('selection-export-dialog');
    const padding = element('selection-export-padding');
    const submit = element('selection-export-submit');
    const fit = element('selection-export-fit');
    const error = element('selection-export-error');
    const original = api.exportImage;
    const before = JSON.stringify(sceneSnapshot());
    const oldRevision = revision;
    const blobs = [];
    const encoded = [];
    const open = (width, height) => {
      selectionExporter.open([items[0]], {left:0, top:0, right:width-8, bottom:height-8}, 1, '#111');
      padding.value = 4;
      padding.dispatchEvent(new Event('input', {bubbles:true}));
    };
    try {
      // The real exporter renders and encodes. Intercept only the disk dialog.
      api.exportImage = async blob => { blobs.push(blob); return 'mock-output.png'; };
      for (const [w,h] of [[16383,128],[16384,128],[16385,128],[7999,8000],[8000,8000],[8001,8000]]) {
        const over = w > 16384 || w*h > 64000000;
        open(w,h);
        check(submit.disabled === over && !fit.checked && element('selection-export-limit').hidden === !over,
          'Incorrect export preflight at ' + w);
        if (over) {
          check(error.textContent.includes('64 MP') && !error.hidden, 'Export warning missing');
          fit.click();
        }
        check(!submit.disabled && padding.value === '4', 'Fit changed margins');
        const size = fitRaster(w-8,h-8,64000000,4);
        submit.click();
        await until(() => !dialog.open || !error.hidden, 'PNG encoding hung', 45000);
        check(!dialog.open && blobs.length === 1, 'Failed to export at ' + w + ': ' + error.textContent);
        const blob = blobs.pop();
        const bytes = new DataView(await blob.slice(0,24).arrayBuffer());
        const width = bytes.getUint32(16), height = bytes.getUint32(20);
        check(bytes.getUint32(0) === 0x89504e47 && width === size.width && height === size.height &&
          width <= 16384 && width*height <= 64000000 && (!over ? width === w && height === h : fit.checked),
          'Incorrect encoded PNG bounds');
        encoded.push({w,h,width,height,bytes:blob.size});
        await tick();
      }
      open(8000,8000);
      submit.click();
      dialog.close();
      await tick();
      await delay(250);
      check(!blobs.length && revision === oldRevision && before === JSON.stringify(sceneSnapshot()),
        'Export cancelled too late or changed source');
      await log('largeExports', { encoded, cancelled:true });
    } finally {
      api.exportImage = original;
      if (dialog.open) dialog.close();
    }
  }

  async function checkPinterestSections() {
    const original = api.importPinterestBoard;
    const url = 'https://www.pinterest.com/framefixture/studies/';
    const source = items[0];
    const initial = items.length, sections = organization.getData().sections.length;
    const results = [];
    try {
      for (const total of [499,500,501]) {
        const pins = Array.from({length:total}, (_,i) => ({
          type:'image', name:'Study ' + i, width:320, height:180, path:source.path, src:source.src,
          sourceUrl:'https://www.pinterest.com/pin/' + (100000 + i) + '/',
        }));
        api.importPinterestBoard = async () => ({name:'Study board', pins, total, limit:500});
        const previous = revision;
        await importPinterestSection(url, boardCenter(), () => false);
        check(items.length === initial && revision === previous, 'Late Pinterest import changed the scene');
        await importPinterestSection(url);
        const section = organization.getData().sections.at(-1);
        const expected = Math.min(500,total);
        const message = element('toast').textContent;
        check(section?.name === 'Study board' && items.length === initial + expected &&
          organization.members(section.id).length === expected, 'Pinterest section count failed');
        check(message.includes('Imported ' + expected + ' pins') && message.includes('500 pin limit') === (total >= 500) &&
          message.includes('1 outside this feed') === (total > 500), 'Pinterest message mismatch');
        const snapshot = revision;
        await importPinterestSection(url);
        check(items.length === initial + expected && revision === snapshot &&
          element('toast').textContent.includes('already on this board'), 'Pinterest retry duplicated content');
        await run('undo');
        check(items.length === initial && organization.getData().sections.length === sections, 'Pinterest undo failed');
        results.push({total,expected,message});
      }
      await log('pinSections', {results, cancelled:true, retry:true, undo:true});
    } finally { api.importPinterestBoard = original; }
  }

  async function checkLimits() {
    const before = revision;
    selectionExporter.open([items[0]], {left:0,top:0,right:20000,bottom:5000}, 1, '#111');
    const checkbox = element('selection-export-fit');
    const pad = element('selection-export-padding');
    check(!element('selection-export-limit').hidden && !checkbox.checked && element('selection-export-submit').disabled, 'Oversized export enabled');
    pad.value = 42;
    pad.dispatchEvent(new Event('input', {bubbles:true}));
    checkbox.click();
    check(!element('selection-export-submit').disabled && pad.value === '42', 'Scaled export disabled');
    element('selection-export-dialog').close();
    const selectedItem = items[0];
    const sample = await drawSelection({ bounds: {left:0,top:0}, scale:1,
      cards:[{item:selectedItem,x:0,y:0,width:320,height:180}] },
      {width:180,height:110,padding:10,renderScale:.5}, null, () => false);
    const pixel = (x,y) => sample.canvas.getContext('2d').getImageData(x,y,1,1).data[3];
    check(pixel(20,20) && !pixel(9,50) && !pixel(170,50) && !pixel(60,100), 'Wrong scaled margins');
    const target = updateCutoutLimit({media:{naturalWidth:9000,naturalHeight:6000}});
    check(target.scale < 1 && target.width*target.height <= 32000000 && !element('cutout-limit').hidden, 'Cutout preflight failed');
    const canvas = document.createElement('canvas');
    canvas.width = 3400;
    canvas.height = 1200;
    const context = canvas.getContext('2d');
    context.fillStyle = 'white';
    context.fillRect(0,0,3400,1200);
    context.fillStyle = 'black';
    context.font = '60px Arial';
    context.fillText('FRAME STUDIES', 2300, 580);
    const image = new Image();
    image.src = canvas.toDataURL();
    await image.decode();
    let calls = 0;
    const scan = createSearchTextIndex(async pixels => {
      calls++;
      return api.recognizeCardText(pixels);
    }, null, () => {});
    const item = {type:'image', media:image, parked:true};
    scan.update([item],true);
    await until(() => !scan.active, 'Tiled OCR hung');
    const ocr = scan.unavailable ? 'language unavailable' : /frame/i.test(scan.get(item)?.text || '') ? 'recognized' : 'unrecognized';
    if (!scan.unavailable) check(calls === 4, 'Tiling omitted a region');
    scan.reset();
    check(revision === before, 'Limit check dirtied the board');
    await log('limits', {padding:true,cutout:true,ocr,calls});
  }

  async function checkDrawing() {
    const before = JSON.stringify(sceneSnapshot());
    const count = items.length;
    const a = {x: 50, y: 50}, b = {x: 200, y: 130};
    const style = {shape: 'rectangle', width: 4, cornerRadius: 8, outline: false, fill: '#8b5cf6', stroke: '#ffffff'};
    finishDrawing(shapePoints(style.shape, a, b), { style, opacity: 1 });
    const rect = items.at(-1);
    check(rect.type === 'drawing' && rect.cornerRadius === 8 && selected.has(rect), 'Rectangle not selected');
    const canvas = rect.media;
    const color = canvas.getContext('2d').getImageData(canvas.width >> 1, canvas.height >> 1, 1, 1).data;
    check(color.join() === '139,92,246,255', 'Shape fill was not rendered');
    setSelection([]);
    const previous = historyState();
    gesture = { kind: 'erase' };
    try {
      eraseBetween({x: 10, y: 90}, {x: 230, y: 90});
      check(gesture.erased && items.length === count && !rect.node.isConnected, 'Eraser missed path');
    } finally { gesture = null; }
    changed(previous);
    await run('undo');
    check(items.at(-1).drawingPath && items.length === count + 1, 'Undo lost the path');
    await run('undo');
    check(JSON.stringify(sceneSnapshot()) === before, 'Drawing changed the original scene');
    await log('drawing', { fill: true, eraser: true, undo: true });
  }

  async function checkEdits() {
    await checkDrawing();
    const pair = items.slice(-2);
    check(pair.every(item => item.parked), 'Expected two offscreen image cards');
    const bounds = boundsOf(pair);
    const selection = { bounds, scale: 1, cards: pair.map(item => ({
      item, x: item.x, y: item.y, width: item.width, height: item.height,
    })) };
    const result = await drawSelection(selection, {
      width: bounds.right - bounds.left, height: bounds.bottom - bounds.top, padding: 0,
    }, null, () => false);
    const ctx = result.canvas.getContext('2d');
    check(!result.placeholders && ctx.getImageData(0, 0, 1, 1).data[3] === 0 &&
      ctx.getImageData(100, 50, 1, 1).data[3] === 255, 'Offscreen export lost content or radius');
    gesture = { kind: 'marquee', sectionBoxes: [] };
    updateMarquee({ x: bounds.left, y: bounds.top }, { x: bounds.right, y: bounds.bottom }, new Set());
    gesture = undefined;
    marquee.hidden = true;
    check(selected.size === 2 && pair.every(item => selected.has(item)), 'Marquee missed parked cards');
    await run('group');
    check(pair[0].groupId && pair[0].groupId === pair[1].groupId, 'Group failed');
    await run('undo');
    check(!pair[0].groupId && !pair[1].groupId, 'Undo group failed');
    organization.createSection({ x: bounds.left - 5, y: bounds.top - 5,
      width: bounds.right - bounds.left + 10, height: bounds.bottom - bounds.top + 10 },
      { name: 'Two cards', members: pair });
    const id = pair[0].sectionId;
    const presentSection = async () => {
      const camera = { ...view }, savedRevision = revision;
      const box = organization.sectionDisplayBox(id);
      await run('presentation');
      check(viewer.active && element('canvas-viewer').querySelector('output').value === '1 / 1',
        'Presentation included unrelated cards or repeated section members');
      const center = boardCenter();
      check(Math.abs(view.x + (box.x + box.width / 2) * view.scale - center.x) < .01 &&
        Math.abs(view.y + (box.y + box.height / 2) * view.scale - center.y) < .01, 'Wrong section center');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      check(!viewer.active && sameCamera(camera, view) && revision === savedRevision &&
        selectedSections.has(id), 'Section presentation changed canvas');
    };
    await presentSection();
    const original = { ...view };
    zoom(.1);
    const distant = { ...view };
    organization.setCollapsed(id, true);
    check(pair.every(item => item.node.hidden), 'Section collapse failed');
    check(!sameCamera(view, distant), 'Did not zoom to section cover');
    await presentSection();
    organization.setCollapsed(id, false);
    check(pair.every(item => !item.node.hidden), 'Section expand failed');
    check(sameCamera(view, distant), 'Presentation lost the camera from before collapse');
    Object.assign(view, original);
    renderView();
    await log('section-view', { collapsed: true, expanded: true, restored: true });
    await run('undo');
    await run('undo');
    await run('undo');
    check(!pair[0].sectionId && !pair[1].sectionId, 'Undo section failed');
    const sourceId = items[1].id;
    setSelection([items[1]]);
    deleteSelection();
    await run('undo');
    check(items[1].id === sourceId && items[1].sourceIndex === 1, 'Undo lost Library mapping');
    setSelection(items.slice(0, 5));
    await run('auto-layout');
    await until(() => items[0].layoutId, 'Auto layout not created');
    const key = items[0].layoutId;
    await run('undo');
    check(!items[0].layoutId, 'Undo Auto layout failed');
    await run('redo');
    check(items.slice(0, 5).every(item => item.layoutId === key), 'Redo Auto layout failed');
    await log('edits', { export: true, marquee: true, group: true, section: true, library: true, layout: true });
  }

  async function checkTabs() {
    const original = items[0];
    const clip = items[3];
    setSelection([clip]);
    await until(() => clip.media.currentTime > .25 && !clip.media.paused, 'Playback unavailable before tab change');
    const playhead = clip.media.currentTime;
    const source = boardPath, lease = packageLease;
    const camera = { ...view };
    const x = original.x;
    const refs = items.slice(0, 4).map(itemState);
    const first = historyState();
    original.x += 5;
    changed(first);
    const dirty = revision;
    for (let i = 1; i <= 4; i++) {
      await run('new');
      check(items.length === 0 && !undoStack.length && boardTabs.count === i + 1, 'New tab not empty');
      const before = historyState();
      for (const [n, ref] of refs.entries()) {
        addItem({ ...ref, x: i * 100 + (n % 2) * 240, y: n < 2 ? 20 : 280 });
      }
      view.x = 35 * i;
      changed(before);
    }
    check(clip.media.paused && !clip.node.isConnected, 'Background decoder remained active');
    await api.versions('storage-clear', source);
    const verifyMixed = i => {
      check(items.length === refs.length && items.every((item, n) =>
        item.type === refs[n].type && item.path === refs[n].path && item.x === i * 100 + (n % 2) * 240),
        'Media, order or geometry changed across tabs');
      const saved = sceneSnapshot().elements[3];
      check(JSON.stringify(saved.videoNotes) === JSON.stringify(refs[3].videoNotes) &&
        JSON.stringify(saved.loopPairs) === JSON.stringify(refs[3].loopPairs), 'Video annotations changed');
    };
    const closing = run('close');
    await until(() => element('close-boards').open, 'Missing multi-tab confirmation');
    element('close-boards').close('cancel');
    await closing;
    check(boardTabs.count === 5 && revision !== savedRevision, 'Cancelled window close lost tabs');
    for (let i = 4; i > 0; i--) {
      await run('switch-tab', i);
      verifyMixed(i);
      check(view.x === i * 35, 'Wrong tab camera');
      await until(() => items[0].media.naturalWidth, 'Missing tab image ' + i);
      await until(() => items[3].videoVisible, 'Tab video outside viewport ' + i);
      setSelection([items[3]]);
      await until(() => items[3].media.currentTime > 0 && !items[3].media.paused, 'Missing tab video ' + i);
      setSelection([]);
      await run('undo');
      check(!items.length && revision === savedRevision, 'Undo crossed board boundaries');
      await run('redo');
      verifyMixed(i);
      await run('undo');
      await run('close-tab');
    }
    check(boardTabs.count === 1 && packageLease === lease && selected.has(items[3]) && revision === dirty, 'Session state lost');
    check(view.x === camera.x && items[0].x === x + 5, 'Camera or dirty edit lost');
    await until(() => items[3].media.currentTime >= playhead - .05 && !items[3].media.paused, 'Playhead did not resume');
    await run('open-path', source);
    check(boardTabs.count === 1 && revision === dirty, 'Reopening the same board lost edits');
    await run('undo');
    check(items[0].x === x, 'Original history lost');
    await until(() => items[3].media.readyState >= 1 && items[0].media.naturalWidth, 'Original media not restored');
    setSelection([]);
    await log('tabs', { count: 5, mixedCardsPerTab: refs.length, cacheCleared: true, cancelClose: true, history: true, media: true });
  }

  async function checkMixedBoard() {
    const [, pdf, model, video] = items;
    const page = () => pdf.node.querySelector('.document-pdf-page');
    await until(() => page()?.naturalWidth, 'Missing PDF preview');
    const next = pdf.node.querySelector('button[title="Next page"]');
    check(next, 'Missing PDF navigation');
    next.click();
    await until(() => page()?.alt.endsWith('page 2') && page().naturalWidth, 'PDF page did not change');
    await until(() => model.disposeMedia && model.setOrbit, '3D preview unavailable');
    model.setOrbit(true);
    model.setOrbit(false);
    setSelection([video]);
    await until(() => !video.media.paused && video.media.currentTime > 0, 'Mixed video did not play');
    setSelection([]);
    await until(() => video.media.paused, 'Mixed video did not pause');
    await log('mixed', { page: page().alt, orbit: true, video: true });
    await checkTabs();
  }

  async function checkSourceQuality() {
    const sample = (source, x, y) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(source, x, y, 1, 1, 0, 0, 1, 1);
      return ctx.getImageData(0, 0, 1, 1).data;
    };
    const same = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 2);
    if (name === 'mixed') {
      const clip = items[3];
      setSelection([clip]);
      await until(() => clip.playing && clip.media.readyState >= 2, 'Snapshot source missing');
      setPlayback(clip, false);
      seekVideo(clip, 50);
      await waitForVideoFrame(clip.media);
      const { blob } = await captureNativeFrame(clip);
      const png = await createImageBitmap(blob);
      check(png.width === 1920 && png.height === 1080 && blob.type === 'image/png', 'Snapshot lost source size');
      check(same(sample(png, 901, 454), sample(clip.media, 901, 454)), 'Snapshot pixel changed');
      png.close();
      setSelection([]);
      await log('quality', { originalSnapshot: true });
      return;
    }
    const [crop, blend, adjust, palette] = items.slice(2100, 2104);
    const icc = items[2200], plain = items[2400];
    const edits = [crop, blend, adjust, palette];
    fit();
    await until(() => plain.overviewDimensions && icc.media.naturalWidth && adjust.adjustLayer, 'Overview sources unavailable', 30000);
    check(edits.every(v => v.node.isConnected && !v.overview) && !icc.overviewDimensions, 'Edited or ICC source used native tile');
    check(blend.node.style.mixBlendMode === 'multiply' && palette.palette?.length === 2 &&
      adjust.adjustments?.exposure === .75, 'Edits missing at Fit All');
    const colors = await palettePixels(icc);
    check(same(colors.slice(0, 4), [224, 122, 35, 255]), 'Unexpected ICC palette sample');
    for (const v of [crop, icc, plain]) {
      jumpToSearchResult({ item: v });
      await until(() => !v.overview && v.media.naturalWidth === 320 && v.media.naturalHeight === 180, 'Source did not return at zoom');
      const original = new Image();
      original.crossOrigin = 'anonymous';
      original.src = v.src;
      await original.decode();
      const bitmap = await createImageBitmap(await encodeReferenceImage(v.media, v.imageView, 'png'));
      const factor = v === crop ? .5 : 1;
      check(bitmap.width === 320 * factor && bitmap.height === 180 * factor, 'Wrong PNG dimensions');
      for (const [x, y] of [[0,0],[36,17],[126,80]]) {
        check(same(sample(bitmap, x, y), sample(original, x + 160 * (1-factor), y + 90 * (1-factor))),
          'Export pixel differed from original');
      }
      bitmap.close();
    }
    setSelection([]);
    Object.assign(view, { x: 0, y: 0, scale: 1 });
    renderView();
    await log('quality', { crop: true, icc: true, edited: edits.length, originalPixels: 9 });
  }

  async function canvasTest() {
    if (name === 'mixed') await checkMixedBoard();
    await delay(450);
    const pan = await frames(i => { view.x = -i * 12; renderView(); });
    const zoomMs = await frames(i => zoom(1 - (i % 12) * 0.03));
    await log('interaction', { pan, zoomMs });
    if (fitAll) {
      const start = now();
      fit();
      await tick();
      await tick();
      const elapsed = now() - start;
      const layer = world.querySelector(':scope > canvas[aria-hidden]');
      if (name === '5000' || name === '10000') {
        check(layer, 'No shared overview layer');
        const target = items[items.length / 2];
        const box = board.getBoundingClientRect();
        const x = box.x + view.x + (target.x + target.width / 2) * view.scale;
        const y = box.y + view.y + (target.y + target.height / 2) * view.scale;
        const layerBox = layer.getBoundingClientRect();
        check(layerBox.left < box.left && layerBox.right > box.right &&
          layerBox.top < box.top && layerBox.bottom > box.bottom, 'Overview overscan was clipped');
        const ctx = layer.getContext('2d');
        const px = (x - layerBox.x) * layer.width / layerBox.width;
        const py = (y - layerBox.y) * layer.height / layerBox.height;
        try {
          await until(() => ctx.getImageData(px, py, 1, 1).data[3] > 0, 'Missing overview image', 45000);
        } catch (error) {
          await log('diagnostic', { px, py, x, y, layerBox: layerBox.toJSON(), view, ready: target.media.naturalWidth,
            mounted: target.node.isConnected, shared: target.overview, loaded: items.filter(i => i.media.naturalWidth).length,
            pixels: [...ctx.getImageData(px - 2, py - 2, 5, 5).data].filter((_, i) => i % 4 === 3) });
          throw error;
        }
        check(referenceAt(document.elementFromPoint(x, y), { clientX: x, clientY: y }) === target, 'Overview hit target changed');
        await until(() => items.every(item => item.media.naturalWidth || item.overviewDimensions?.[0]), 'Incomplete overview', 90000);
        const native = items.filter(item => item.overviewDimensions);
        check(native.every(item => item.overviewDimensions[0] === 320 && item.overviewDimensions[1] === 180), 'Wrong source dimensions');
        const dimensionsReady = now() - start;
        const addresses = items.map(card => {
          const px = Math.floor((box.x + view.x + (card.x + card.width / 2) * view.scale - layerBox.x) * layer.width / layerBox.width);
          const py = Math.floor((box.y + view.y + (card.y + card.height / 2) * view.scale - layerBox.y) * layer.height / layerBox.height);
          return 4 * (py * layer.width + px) + 3;
        });
        await until(() => {
          const pixels = ctx.getImageData(0, 0, layer.width, layer.height).data;
          return addresses.every(index => pixels[index] > 0);
        }, 'Not all overview thumbnails were painted', 30000);
        const painted = now() - start;
        await delay(400);
        // Travel beyond both sides of the overscan threshold, returning to
        // the same camera so we can check the original hit target again.
        const scale = view.scale;
        const pan = await frames(i => { view.x += i < 12 ? 20 : -20; renderView(); });
        const zoomMs = await frames(i => zoom(scale * (1 + Math.min(i + 1, 23 - i) * .025)));
        check(referenceAt(document.elementFromPoint(x, y), { clientX: x, clientY: y }) === target,
          'Overview target drifted after pan and zoom');
        setSelection([target]);
        await tick();
        check(target.node.isConnected && target.imageWindow.isConnected && !target.overview, 'Selected card missing original');
        await until(() => target.media.naturalWidth === 320 && target.media.naturalHeight === 180, 'Zoom did not restore original');
        if (api.overviewImages) {
          let denied = false;
          try { await api.overviewImages([dir + '/outside.jpg']); } catch { denied = true; }
          check(denied, 'Overview allowed an unopened image');
        }
        setSelection([]);
        await tick();
        check(target.overview, 'Deselected card did not return to overview');
        await log('overview', { pan, zoomMs, dimensionsReady, painted, native: native.length });
      }
      await log('fit', { elapsed, scale: view.scale, dom: world.getElementsByTagName('*').length, overview: Boolean(layer) });
    }
    const far = items.findLast(item => item.type === 'image');
    const matches = findCanvasMatches(items, normalizeSearchText(far.name), timeLabel, new Map(), originalReferenceLink, () => null);
    check(matches[0]?.item === far, 'Offscreen card missing from search');
    jumpToSearchResult(matches[0]);
    await until(() => far.node.isConnected && far.media.naturalWidth, 'Jump failed to mount the far image');
    const rect = far.node.getBoundingClientRect();
    const viewport = board.getBoundingClientRect();
    check(selected.has(far) && rect.width > 0 && rect.left >= viewport.left && rect.right <= viewport.right &&
      rect.top >= viewport.top && rect.bottom <= viewport.bottom, 'Search target outside viewport');
    await log('jump', { index: far.sourceIndex });
    setSelection([]);
    Object.assign(view, { x: 0, y: 0, scale: 1 });
    renderView();
    await delay(250);

    const first = items[0];
    setSelection([first]);
    const before = historyState();
    const old = first.x;
    first.x += 10;
    renderItem(first);
    changed(before);
    const start = now();
    restoreHistory(undoStack, redoStack);
    const undo = now() - start;
    check(items[0].x === old, 'Undo did not restore position');
    const redoStart = now();
    restoreHistory(redoStack, undoStack);
    const redo = now() - redoStart;
    check(items[0].x === old + 10, 'Redo did not restore position');
    await run('layer-front');
    check(items.at(-1).id === first.id, 'Reorder failed');
    await run('undo');
    check(items[0].id === first.id && items[0].x === old + 10, 'Reorder undo failed');
    await log('history', { undo, redo });

    const saveStart = now();
    let saved = await api.saveBoard(dir + '/saved.frame', sceneSnapshot(), false);
    await log('save', { elapsed: now() - saveStart });
    if (name === 'large') {
      const report = await api.inspectBoard(saved.filePath, sceneSnapshot());
      for (let i = 0; i < 2; i++) {
        const start = now();
        saved = await api.saveBoard(saved.filePath, sceneSnapshot(), false, saved.diskRevision);
        const elapsed = now() - start;
        check(!saved.conflict && !saved.historyWarning, 'Could not save with history');
        const history = await api.versions('version-list', saved.filePath);
        await log('overwrite', { elapsed, bytes: report.archiveBytes, history: history.used });
      }
    }
    if (name === '100') { await checkViewing(); await checkLibrary(); await checkLimits(); await checkEdits(); }
    if (name === '100' || name === 'large') {
      const original = first.path;
      for (let i = 0; i < 2; i++) {
        clearBoard();
        const reopenStart = now();
        const reopened = await api.openBoard(dir + '/source.frame');
        loadBoard(reopened);
        check(items.length === count && items[0].x === old, 'Reopening source changed content');
        await until(() => items[0].media.naturalWidth, 'Reopened image unavailable');
        await log('reopen', { elapsed: now() - reopenStart, reused: items[0].path === original });
      }
    }
  }

  async function checkLateWork(switchTab) {
    const read = api.documentPage, thumb = api.fileThumbnail, runJob = frameJobs.run;
    const pending = Promise.withResolvers();
    let pageReady = false, modelReady = false, thumbReady = false;
    let disposed = 0;
    const heldThumb = {};
    api.documentPage = async (...args) => {
      const page = await read(...args);
      pageReady = !!page?.image;
      await pending.promise;
      return page;
    };
    frameJobs.run = async (...args) => {
      const result = await runJob(...args);
      if (result === heldThumb) {
        thumbReady = true;
        await pending.promise;
        return heldThumb.src;
      }
      if (result?.setOrbit && result.dispose) {
        const dispose = result.dispose;
        result.dispose = () => { disposed++; dispose(); };
        modelReady = true;
        await pending.promise;
      }
      return result;
    };
    try {
      await openSource();
      const [image, pdf, model, video] = items;
      heldThumb.src = image.src;
      api.fileThumbnail = async () => heldThumb;
      const thumbnail = loadFileThumbnail(pdf);
      setSelection([video]);
      await until(() => video.media.currentTime > 0 && pageReady && modelReady && thumbReady,
        'Could not hold all media results');
      setSelection([]);
      if (switchTab) {
        await run('new');
        check(!items.length && boardTabs.count === 2, 'Failed to park mixed board');
        addItem(itemState(image), undefined, image.id);
      } else {
        const data = itemState(items[4]);
        for (const item of [image, pdf, model, video]) swapReference(item, data, item.id);
      }
      const expected = JSON.stringify(sceneSnapshot());
      pending.resolve();
      await thumbnail;
      await until(() => disposed && !documentPreviewActive && !benchLifetime().active, 'Jobs did not settle');
      check(disposed === 1 && !model.setOrbit && !pdf.fileThumbnail && !pdf.node.querySelector('.document-pdf-page'),
        'Detached card accepted late media');
      check(!video.media.hasAttribute('src') && video.media.paused, 'Replaced player survived');
      check(expected === JSON.stringify(sceneSnapshot()), 'Late work changed the replacement board');
      if (switchTab) check(!documentPageCacheSize, 'Old PDF entered new tab cache');
      await log('late', { switchTab, disposed, unchanged: true });
    } finally {
      pending.resolve();
      api.documentPage = read;
      api.fileThumbnail = thumb;
      frameJobs.run = runJob;
      clearBoard();
      if (switchTab && boardTabs.count === 2) {
        await run('close-tab');
        clearBoard();
      }
    }
  }

  // A background WebView only admits a low-priority OCR when all slots are
  // idle. Holding a PDF slot while waiting for OCR would stall the test itself.
  async function checkLateOCR() {
    await openSource();
    const [image, next] = items;
    const pending = Promise.withResolvers();
    let reads = 0, ready = false;
    const scan = createSearchTextIndex(async pixels => {
      reads++;
      const text = await api.recognizeCardText(pixels);
      ready = true;
      await pending.promise;
      return text;
    }, null, () => {});
    try {
      scan.update([image, next], true);
      await until(() => ready, 'OCR reply unavailable');
      const replacement = swapReference(image, itemState(next), image.id);
      scan.update([]);
      pending.resolve();
      await until(() => !scan.active, 'OCR did not settle');
      check(reads === 1 && !scan.get(image) && !scan.get(replacement), 'Stale OCR indexed or continued scanning');
      await log('lateOCR', { reads, unchanged: true });
    } finally {
      pending.resolve();
      clearBoard();
    }
  }

  async function checkLifetime() {
    const baseline = benchLifetime();
    await log('resources', { phase:'blank', ...baseline });
    const { heapBytes, webgl, ...counters } = baseline;
    if (name === '100') await checkLateOCR();
    if (name === 'mixed') {
      await checkLateWork(false);
      await checkLateWork(true);
    }
    for (let cycle = 1; cycle <= lifetime; cycle++) {
      await openSource();
      const overview = api.overviewImages;
      let batches = 0, cancelled = 0;
      if (name === '1080p' || name === '4k') await videoTest();
      else if (name === 'mixed') await checkMixedBoard();
      else if (count > 1024) {
        api.overviewImages = async (paths, signal) => {
          batches++;
          const aborted = new Promise(resolve => signal.addEventListener('abort', () => {
            cancelled++;
            resolve();
          }, { once: true }));
          const result = await overview(paths, signal);
          await aborted;
          return result;
        };
        fit();
        await until(() => batches > 0, 'No native overview requests');
      }
      else {
        fit();
        await delay(1000);
      }
      await log('resources', { phase:'loaded', cycle, ...benchLifetime() });
      clearBoard();
      api.overviewImages = overview;
      if (batches) {
        check(batches === cancelled, 'Native thumbnail batches survived close');
        await log('overviewCancellation', { batches, cancelled });
      }
      await delay(1500);
      const idle = benchLifetime();
      await log('resources', { phase:'closed', cycle, ...idle });
      for (const key of Object.keys(counters)) {
        check(idle[key] <= baseline[key], key + ' after close: ' + idle[key]);
      }
      // Three.js keeps one renderer for all model cards across boards.
      check(idle.webgl <= webgl + (name === 'mixed' ? 1 : 0), 'Extra WebGL contexts');
    }
  }

  try {
    await delay(450);
    check(!document.hidden && !document.querySelector('dialog[open]'), 'Window hidden or modal active');
    await log('start', { name, width: board.clientWidth, height: board.clientHeight, agent: navigator.userAgent });
    if (lifetime) {
      await checkLifetime();
      check(!errors.length, errors.join('\n'));
      await log('done');
      return;
    }
    await openSource();
    if (limits) {
      await checkLargeExports();
      await checkPinterestSections();
      clearBoard();
      await openSource();
    }
    await checkScope();
    if (soakMinutes) {
      const start = now();
      let cycles = 0;
      do {
        await videoTest();
        clearBoard();
        const {releaseQueue, queuedStarts} = mediaLifecycle.resourceCounts();
        check(!items.length && !releaseQueue && !queuedStarts, 'Video state leaked');
        await log('cycle', { cycles: ++cycles, elapsed: now() - start });
        const remaining = soakMinutes * 60000 - (now() - start);
        if (remaining <= 0) break;
        await delay(Math.min(remaining, 50000));
        if (now() - start >= soakMinutes * 60000) break;
        await openSource();
      } while (true);
      await log('soak', { cycles, elapsed: now() - start });
    } else if (name === '1080p' || name === '4k') await videoTest();
    else {
      await canvasTest();
      if (quality) await checkSourceQuality();
      if (name === '100') { await checkSharing(); await checkConflict(); await checkLegacy(); }
    }
    clearBoard();
    await delay(300);
    check(!errors.length, errors.join('\n'));
    await log('done');
  } catch (error) {
    await log('error', { message: String(error), stack: error.stack, errors });
  } finally {
    await invoke('bench-exit');
  }
})();
