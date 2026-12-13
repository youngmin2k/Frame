'use strict';

// Build a detached scene. Downloads, thumbnails and cancellation must never
// change live items, their undo history or the path used by the next Ctrl+S.
function createSharePlan(scene, items, sourceLink) {
  const copy = structuredClone(scene);
  const groups = new Map();
  for (const [index, card] of copy.elements.entries()) {
    if (['text', 'drawing'].includes(card.type) || !/^https?:\/\//i.test(card.path)) continue;
    const item = items[index];
    const direct = ['image', 'video', 'audio'].includes(card.type);
    const url = direct && /^https?:\/\//i.test(item.src) ? item.src : card.path;
    const key = card.type + '\n' + url;
    if (!groups.has(key)) {
      groups.set(key, {
        url, item, direct, members: [], name: item.name || URL.parse(card.path)?.hostname || card.type,
        status: 'Not checked', embedded: false,
      });
    }
    groups.get(key).members.push({ card, item, original: sourceLink(item) });
  }
  return { copy, rows: [...groups.values()] };
}

function attachShareOriginal(row, media) {
  if (!media?.path || !media.bytes) throw Error('No original available');
  for (const { card, original } of row.members) {
    card.path = media.path;
    card.sourceUrl = original;
    delete card.offlinePreview;
    delete card.src;
    delete card.thumbnail;
  }
  row.embedded = true;
  row.status = 'Original included';
}

function shareCounts(plan) {
  let online = 0;
  let preview = 0;
  for (const row of plan.rows) {
    if (row.embedded) continue;
    for (const { card } of row.members) {
      if (card.offlinePreview) preview++;
      else online++;
    }
  }
  return { online, preview, embedded: plan.copy.elements.length - online - preview };
}

// A size match is only a candidate. The native save still verifies equal
// payloads by SHA-256 before storing them under a shared filename.
function mayShareFilenames(cards, local) {
  if (cards.some(card => card.assetLabel)) return true;
  const sizes = new Map(local.map(file => [file.path, file.bytes]));
  const names = new Map();
  for (const { type, path } of cards) {
    if (!sizes.has(path) || !['image', 'audio', 'video'].includes(type)) continue;
    const name = path.split(/[\\/]/).pop();
    const key = [type, sizes.get(path), name.split('.').pop().toLowerCase()].join('/');
    if (names.has(key) && names.get(key) !== name) return true;
    names.set(key, name);
  }
  return false;
}

async function captureSharePreview(item) {
  // Only use already loaded pixels. Do not spin up a browser or a decoder
  // for every embedded player in a large selection.
  const test = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const candidates = item.type === 'website'
    ? [...item.websitePreview.querySelectorAll('canvas,img:not([hidden])')]
    : [item.media, item.poster, item.node.querySelector('.native-video-still')];
  const source = candidates.find(candidate => candidate && isExportable(candidate, test));
  if (!source) throw Error('Open the card to load a preview');
  return encodeOfflinePreview(source, 960, 192 * 1024);
}

function createSharingPanel(dialog, { api, getItems, getPath, snapshot, sourceLink, formatSize, notify, jump, repair }) {
  const el = key => dialog.querySelector('#share-' + key);
  const list = el('sources');
  const summary = el('summary');
  const message = el('status');
  const save = el('save');
  const pause = el('pause');
  const progress = el('progress');
  const commands = ['check', 'original', 'preview'];
  const edit = document.getElementById('share-link');
  let active;

  function status(value, error = false) {
    message.textContent = value;
    message.toggleAttribute('data-error', error);
  }

  function eligible(row, mode) {
    return !row.embedded && (mode === 'check' || (mode === 'original' && row.direct) ||
      (mode === 'preview' && row.item.type !== 'audio' && row.members.some(({ card }) => !card.offlinePreview)));
  }

  function rowStatus(row) {
    const still = row.members.some(({ card }) => card.offlinePreview);
    if (row.status === 'Preview saved') return row.item.type === 'image' ? 'Preview only' : 'Still preview only';
    return row.status + (still ? ' · Preview only' : '');
  }

  function render(plan) {
    const counts = shareCounts(plan);
    const size = plan.bytes == null ? '' : ' · ~' + formatSize(plan.bytes);
    const ready = Math.max(0, counts.embedded - plan.missing);
    summary.textContent = ready + ' included · ' + counts.preview + ' preview only · ' +
      counts.online + ' online only' + (plan.missing ? ' · ' + plan.missing + ' missing' : '') + size;
    save.disabled = plan.running || plan.saving || Boolean(plan.missing) || plan.bytes == null;
    el('repair').hidden = !plan.missing && !plan.textures;
    el('repair').disabled = plan.running || plan.saving;
    el('online').hidden = !plan.rows.length;
    el('progress-row').hidden = !plan.running;
    for (const mode of commands) {
      el(mode).disabled = plan.running || plan.saving || !plan.rows.some(row => eligible(row, mode));
    }
    list.replaceChildren(...plan.rows.slice(0, plan.limit).map(row => {
      const li = document.createElement('li');
      li.className = 'ui-list-item';
      const info = document.createElement('div');
      info.className = 'share-source-name ui-small';
      const name = document.createElement('div');
      name.className = 'ui-truncate';
      name.textContent = row.name + (row.members.length > 1 ? ' × ' + row.members.length : '');
      row.note = document.createElement('div');
      row.note.className = 'ui-tiny ui-muted';
      row.note.textContent = rowStatus(row);
      info.append(name, row.note);
      const find = document.createElement('button');
      find.className = 'ui-btn ui-btn--sm ui-btn--ghost';
      find.textContent = 'Go to card';
      find.disabled = plan.running || plan.saving;
      find.addEventListener('click', () => {
        dialog.close();
        if (getItems().includes(row.item)) jump(row.item);
      });
      li.append(info);
      if (row.direct && !row.embedded) {
        const replace = document.createElement('button');
        replace.className = find.className;
        replace.textContent = 'Relink';
        replace.disabled = find.disabled || !plan.batch;
        replace.addEventListener('click', () => {
          edit.returnValue = '';
          edit.querySelector('input').value = '';
          edit.querySelector('p').textContent = 'Use a direct ' + row.item.type + ' link for ' +
            row.members.length + (row.members.length === 1 ? ' card' : ' cards') +
            ' in this copy. Original post links, notes and loops stay intact.';
          edit.querySelector('#share-link-cancel').onclick = () => edit.close();
          edit.addEventListener('close', () => {
            if (edit.returnValue !== 'replace' || active !== plan) return;
            row.url = edit.querySelector('input').value.trim();
            run('original', row);
          }, { once: true });
          edit.showModal();
        });
        li.append(replace);
      }
      li.append(find);
      return li;
    }));
    el('more').hidden = plan.rows.length <= plan.limit;
  }

  async function inspect(plan) {
    const report = await api.inspectBoard(plan.path, plan.copy);
    if (active !== plan) return;
    plan.bytes = report.estimatedArchiveBytes ?? report.estimatedBytes;
    plan.textures = report.textures?.length || 0;
    const missing = new Set(report.missing.map(entry => entry.path));
    plan.missing = plan.copy.elements.filter(card =>
      !['text', 'drawing'].includes(card.type) && missing.has(card.path)).length;
    const { online, preview } = shareCounts(plan);
    if (plan.missing) status('Relink missing files in Board Health before saving a copy', true);
    else if (plan.textures) status(plan.textures + ' missing FBX textures · affected surfaces will appear gray', true);
    else {
      const availability = online || preview ? 'Some originals still need an internet connection' :
        'All cards have local content';
      const hint = mayShareFilenames(plan.copy.elements, report.local || []) ?
        'Older versions may show one filename for identical files. Edit a copy to keep the original names.' :
        'Your working board stays unchanged.';
      status(availability + '. ' + hint);
    }
  }

  async function work(plan, mode, row) {
    try {
      if (mode === 'preview') {
        for (const { item, card } of row.members) {
          if (active !== plan) return;
          if (!card.offlinePreview) card.offlinePreview = await captureSharePreview(item);
        }
        row.status = 'Preview saved';
      } else {
        const result = await api.shareSource(plan.batch, row.url, row.item.type, mode === 'original');
        if (mode === 'original') attachShareOriginal(row, result);
        else row.status = result.status;
      }
    } catch (error) {
      row.status = String(error.message || error);
    }
    if (active === plan) {
      if (row.note) row.note.textContent = rowStatus(row);
      progress.value++;
      status(progress.value + ' of ' + progress.max + ' sources processed');
    }
  }

  async function run(mode, only) {
    const plan = active;
    if (!plan || plan.running || plan.saving || !plan.batch) return;
    const queue = plan.rows.filter(row => (!only || row === only) && eligible(row, mode));
    if (!queue.length) return;
    plan.running = true;
    progress.max = queue.length;
    progress.value = 0;
    pause.textContent = 'Pause';
    render(plan);
    let next = 0;
    async function worker() {
      while (active === plan && next < queue.length) {
        if (plan.paused) await plan.paused;
        if (active !== plan || next >= queue.length) return;
        await work(plan, mode, queue[next++]);
      }
    }
    try {
      await Promise.all([worker(), worker()]);
      if (active === plan) await inspect(plan);
    } catch (error) {
      if (active === plan) { plan.bytes = null; status(String(error.message || error), true); }
    } finally {
      plan.running = false;
      plan.resume?.();
      plan.paused = null;
      if (active === plan) render(plan);
    }
  }

  for (const mode of commands) el(mode).addEventListener('click', () => run(mode));
  pause.addEventListener('click', () => {
    if (!active?.running) return;
    if (active.paused) {
      active.resume();
      active.paused = null;
      pause.textContent = 'Pause';
    } else {
      active.paused = new Promise(resolve => { active.resume = resolve; });
      pause.textContent = 'Resume';
      status('Pausing after current transfers');
    }
  });
  el('more').addEventListener('click', () => { active.limit += 40; render(active); });
  el('repair').addEventListener('click', () => { dialog.close(); repair(); });
  el('close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (active?.saving) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    const plan = active;
    active = null;
    plan?.resume?.();
    list.replaceChildren();
    if (plan?.batch) api.finishShare(plan.batch).catch(() => notify('Temporary files will clear on exit'));
  });

  save.addEventListener('click', async () => {
    const plan = active;
    if (!plan || save.disabled) return;
    plan.saving = true;
    el('close').disabled = true;
    render(plan);
    try {
      const result = await api.saveBoard(plan.path, plan.copy, true, null, true, [], true);
      if (!result) return;
      if (result.conflict) throw Error('Choose a new filename to keep the original safe');
      const { online, preview } = shareCounts(plan);
      dialog.close();
      notify('Copy saved · ' + online + ' online only · ' + preview + ' preview only', 6500);
    } catch (error) {
      status(String(error.message || error), true);
    } finally {
      plan.saving = false;
      el('close').disabled = false;
      if (active === plan && dialog.open) render(plan);
    }
  });

  return {
    async open() {
      if (!api.startShare || dialog.open) return;
      const plan = { ...createSharePlan(snapshot(), getItems(), sourceLink), path: getPath(), limit: 40, missing: 0 };
      active = plan;
      status('Checking local files…');
      render(plan);
      for (const mode of commands) el(mode).disabled = true;
      dialog.showModal();
      try {
        const batch = await api.startShare();
        if (active !== plan) { await api.finishShare(batch); return; }
        plan.batch = batch;
        await inspect(plan);
        if (active === plan) render(plan);
      } catch (error) {
        if (active === plan) status(String(error.message || error), true);
      }
    },
  };
}
