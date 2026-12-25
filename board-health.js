'use strict';

function createBoardHealth(dialog, { inspect, getPath, snapshot, formatSize, goTo, relink }) {
  const status = dialog.querySelector('#health-status');
  const report = dialog.querySelector('#health-report');
  const repair = dialog.querySelector('#health-relink');
  let request = 0;
  let missing = [];

  function fillList(name, entries, format) {
    const section = report.querySelector('[data-health="' + name + '"]');
    const title = section.querySelector('summary');
    title.textContent = title.dataset.title + ' (' + entries.length + ')';
    const list = section.querySelector('ul');
    list.replaceChildren(...entries.map(entry => {
      const row = document.createElement('li');
      if (name === 'missing') {
        const description = document.createElement('span');
        description.textContent = format(entry);
        const show = document.createElement('button');
        show.type = 'button';
        show.className = 'ui-btn ui-btn--sm ui-btn--ghost';
        show.textContent = 'Go to card';
        show.addEventListener('click', () => goTo(entry.path));
        row.append(description, show);
      } else row.textContent = format(entry);
      return row;
    }));
    section.hidden = !entries.length;
  }

  async function open(message = '') {
    const id = ++request;
    status.textContent = 'Checking references…';
    report.hidden = true;
    if (!dialog.open) dialog.showModal();
    try {
      const data = await inspect(getPath(), snapshot());
      if (!dialog.open || id !== request) return;
      report.querySelector('#health-estimate').textContent = formatSize(data.estimatedBytes);
      report.querySelector('#health-saved-size').textContent = data.archiveBytes == null ? '—' : formatSize(data.archiveBytes);
      fillList('local', data.local, entry => entry.path + ' · ' + formatSize(entry.bytes));
      fillList('online', data.online, value => value);
      fillList('offline', data.offline || [], entry => entry.path + ' · ' + formatSize(entry.bytes));
      fillList('missing', data.missing, entry => entry.path + ' · ' + entry.reason);
      fillList('textures', data.textures || [], entry => entry.path + ' · ' + entry.name);
      missing = data.missing.map(entry => entry.path);
      repair.hidden = !relink || !missing.length;
      report.querySelector('[data-health="missing"]').open = Boolean(data.missing.length);
      report.hidden = false;
      status.textContent = message;
    } catch (error) {
      if (dialog.open && id === request) status.textContent = String(error.message || error);
    }
  }

  repair.addEventListener('click', async () => {
    if (!relink || repair.disabled) return;
    const id = request;
    repair.disabled = true;
    status.textContent = 'Finding matching files…';
    try {
      const message = await relink(missing);
      if (id !== request || !dialog.open) return;
      if (message) await open(message);
      else status.textContent = '';
    } catch (error) {
      if (id === request && dialog.open) status.textContent = String(error.message || error);
    } finally {
      repair.disabled = false;
    }
  });

  return { open };
}

function createBoardRecovery(dialog, { api, getRevision, isDirty, snapshot, title, finishRestore, onError }) {
  const list = dialog.querySelector('ul');
  const status = dialog.querySelector('#recovery-status');
  const available = Boolean(api.writeRecovery);
  const tab = globalThis.crypto?.randomUUID();
  let suspended = false;
  let timer = 0;
  let pending = false;
  let epoch = 0;
  let lastRevision = null;
  const saveDelay = 4500;
  const retryDelays = [4500, 9000, 18000];
  let failedRevision = null;
  let failures = 0;
  let hasDraft = false;
  let origin = null;
  let queue = Promise.resolve();

  function enqueue(job) {
    const result = queue.then(job);
    queue = result.catch(() => {});
    return result;
  }

  function update() {
    if (suspended || !available) return;
    if (!isDirty()) {
      if (timer || hasDraft) reset();
      return;
    }
    if (failures && getRevision() !== failedRevision) {
      // New edits get their own attempts without waiting for an old backoff.
      clearTimeout(timer);
      timer = 0;
      failures = 0;
      failedRevision = null;
    }
    if (timer || pending || getRevision() === lastRevision || failures > retryDelays.length) return;
    timer = setTimeout(() => {
      timer = 0;
      if (!isDirty() || getRevision() === lastRevision) return;
      const current = epoch;
      const revision = getRevision();
      pending = true;
      hasDraft = true;
      enqueue(async () => {
        if (current !== epoch || revision !== getRevision()) return;
        await api.writeRecovery(title(), snapshot(), tab);
        if (current !== epoch) return;
        lastRevision = revision;
        failedRevision = null;
        failures = 0;
      })
        .catch(error => {
          if (current !== epoch || revision !== getRevision()) return;
          failedRevision = revision;
          failures++;
          if (failures === 1) onError('Recovery will retry. ' + (error?.message || error));
          if (failures > retryDelays.length) onError('Recovery failed. Save your board manually.');
        })
        .finally(() => {
          pending = false;
          update();
        });
    }, failures ? retryDelays[failures - 1] : saveDelay);
  }

  function reset() {
    epoch++;
    lastRevision = null;
    failedRevision = null;
    failures = 0;
    clearTimeout(timer);
    timer = 0;
    if (!available || !hasDraft) return;
    hasDraft = false;
    enqueue(() => api.clearRecovery(tab)).catch(error => onError('Recovery cleanup failed: ' + (error.message || error)));
  }

  function render(drafts) {
    let working = false;
    status.textContent = drafts.length ? '' : 'No recovery copies available.';
    list.replaceChildren(...drafts.map(entry => {
      const row = document.createElement('li');
      const description = document.createElement('div');
      const name = document.createElement('strong');
      name.textContent = entry.title || 'Untitled board';
      const detail = document.createElement('small');
      detail.textContent = new Date(entry.modified).toLocaleString() + ' · ' + entry.references + ' references';
      const restore = document.createElement('button');
      restore.type = 'button';
      restore.className = 'ui-btn ui-btn--sm ui-btn--primary';
      restore.textContent = 'Restore copy';
      restore.addEventListener('click', async () => {
        if (working) return;
        working = true;
        restore.disabled = true;
        status.textContent = 'Opening recovery copy…';
        try {
          if (await finishRestore(entry.id)) dialog.close();
          status.textContent = '';
        } catch (error) {
          status.textContent = String(error.message || error);
        } finally {
          working = false;
          restore.disabled = false;
        }
      });
      const discard = document.createElement('button');
      discard.type = 'button';
      discard.className = 'ui-btn ui-btn--sm ui-btn--ghost';
      discard.textContent = 'Discard';
      discard.addEventListener('click', async () => {
        if (working) return;
        working = true;
        try {
          if (await api.confirmDiscard('Discard this recovery copy')) {
            await api.discardRecovery(entry.id);
            render(await api.listRecovery());
          }
        } catch (error) {
          status.textContent = String(error.message || error);
        } finally { working = false; }
      });
      description.append(name, detail);
      row.append(description, restore, discard);
      return row;
    }));
  }

  return {
    update,
    suspend() {
      suspended = true;
      clearTimeout(timer);
      timer = 0;
      const current = ++epoch;
      if (!available || !isDirty() || (getRevision() === lastRevision && !pending)) return;
      const data = snapshot(), name = title(), saved = getRevision();
      hasDraft = true;
      enqueue(async () => {
        if (epoch !== current) return;
        await api.writeRecovery(name, data, tab);
        if (epoch === current) lastRevision = saved;
      }).catch(error => {
        if (current === epoch) onError(name + ' · Background recovery failed. ' + (error?.message || error));
      });
    },
    resume() { suspended = false; update(); },
    reset() { reset(); origin = null; },
    saved() {
      const id = origin;
      origin = null;
      reset();
      if (id) enqueue(() => api.discardRecovery(id)).catch(() => {});
    },
    restored(id) { origin = id; },
    async open() {
      status.textContent = available ? 'Checking for recovery copies…' : 'Recovery requires the Windows portable version.';
      list.replaceChildren();
      if (!dialog.open) dialog.showModal();
      if (!available) return;
      try {
        const drafts = await api.listRecovery();
        if (dialog.open) render(drafts);
      } catch (error) { status.textContent = String(error.message || error); }
    },
    async offer(shouldOpen) {
      if (!available) return;
      try {
        const drafts = await api.listRecovery();
        if (drafts.length && shouldOpen()) {
          render(drafts);
          dialog.showModal();
        }
      } catch {}
    },
  };
}

function createVersionsPanel(dialog, { api, getPath, openCopy }) {
  const list = dialog.querySelector('#version-list');
  const message = dialog.querySelector('#version-message');
  const limit = dialog.querySelector('#version-limit');
  const cache = dialog.querySelector('#cache-limit');
  cache.replaceChildren(...Array.from(limit.options, option => option.cloneNode(true)));
  const usage = dialog.querySelector('#storage-usage');
  const clear = dialog.querySelector('#clear-idle-cache');
  const options = dialog.querySelector('#version-options');
  const sizes = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
  function bytes(size) {
    if (!size) return '0 B';
    const unit = Math.min(4, Math.floor(Math.log2(size) / 10));
    return sizes.format(size / 1024 ** unit) + ' ' + ['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit];
  }
  let request = 0;

  function text(tag, className, value) {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = value;
    return node;
  }

  function renderVersion(version) {
    const row = document.createElement('li');
    row.className = 'ui-list-item';
    const label = text('div', 'version-date ui-small', date.format(version.time));
    label.append(text('div', 'ui-tiny ui-muted', version.count + (version.count === 1 ? ' card' : ' cards') +
      ' · ' + bytes(version.bytes)));
    const pin = text('button', 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost', '');
    const icon = document.createElement('i');
    setIcon(icon, 'pin');
    pin.append(icon);
    pin.setAttribute('aria-label', 'Keep version from ' + date.format(version.time));
    pin.setAttribute('aria-pressed', String(version.pinned));
    pin.title = version.pinned ? 'Unpin this version' : 'Keep this version';
    pin.addEventListener('click', () => refresh('version-pin', { id: version.id, pinned: !version.pinned }));
    const preview = text('button', 'ui-btn ui-btn--sm ui-btn--ghost', 'Preview');
    const restore = text('button', 'ui-btn ui-btn--sm ui-btn--default', 'Open copy');
    const open = async readOnly => {
      preview.disabled = restore.disabled = true;
      try {
        if (await openCopy(getPath(), version.id, readOnly)) dialog.close();
      } catch (error) {
        message.textContent = error.message || String(error);
      } finally { preview.disabled = restore.disabled = false; }
    };
    preview.addEventListener('click', () => open(true));
    restore.addEventListener('click', () => open(false));
    row.append(label, pin, preview, restore);
    return row;
  }

  async function refresh(action = 'version-list', args = {}) {
    const id = ++request;
    const path = getPath();
    limit.disabled = cache.disabled = clear.disabled = true;
    list.inert = true;
    try {
      const result = await api.versions(action, path, args);
      if (id !== request || path !== getPath() || !dialog.open) return;
      const { versions, used, storage } = result;
      limit.value = String(result.limit);
      cache.value = String(result.warmLimit);
      list.replaceChildren(...versions.map(renderVersion));
      list.hidden = !versions.length;
      message.textContent = action === 'storage-clear' ? 'Idle board cache cleared' :
        !path ? 'Save a board to start keeping local versions' :
        !result.limit ? 'Automatic history is off. Existing versions are still available.' :
        !versions.length ? 'The next time you save this board, its previous version will appear here' :
        'Open an earlier save as a separate board. Pinned versions stay on this computer.';
      const rows = [['Version history', used], ['Recovery copies', storage.recovery], ['Active session', storage.session],
        ['Video posters', storage.posters], ['Library index and OCR', storage.library], ['Background removal', storage.models], ['Free space on profile drive', storage.free]];
      usage.replaceChildren(...rows.filter(([, size]) => size != null).flatMap(([name, size]) =>
        [text('dt', '', name), text('dd', '', bytes(size))]));
    } catch (error) {
      if (id === request) message.textContent = error.message || String(error);
    } finally {
      if (id === request) {
        limit.disabled = cache.disabled = clear.disabled = false;
        list.inert = false;
      }
    }
  }

  limit.addEventListener('change', () => refresh('version-limit', { limit: Number(limit.value) }));
  cache.addEventListener('change', () => refresh('cache-limit', { limit: Number(cache.value) }));
  clear.addEventListener('click', () => refresh('storage-clear'));
  return {
    async open() {
      if (!api.versions) return;
      list.hidden = true;
      list.replaceChildren();
      usage.replaceChildren();
      message.textContent = 'Checking local versions…';
      options.open = !getPath();
      if (!dialog.open) dialog.showModal();
      await refresh();
    },
  };
}
