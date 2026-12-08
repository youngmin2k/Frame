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
  let timer = 0;
  let pending = false;
  let epoch = 0;
  let lastRevision = null;
  let hasDraft = false;
  let origin = null;
  let queue = Promise.resolve();

  function enqueue(job) {
    const result = queue.then(job);
    queue = result.catch(() => {});
    return result;
  }

  function update() {
    if (!available) return;
    if (!isDirty()) {
      if (timer || hasDraft) reset();
      return;
    }
    if (timer || pending || getRevision() === lastRevision) return;
    timer = setTimeout(() => {
      timer = 0;
      if (!isDirty()) return;
      const current = epoch;
      const revision = getRevision();
      const scene = snapshot();
      const name = title();
      pending = true;
      hasDraft = true;
      enqueue(() => current === epoch ? api.writeRecovery(name, scene) : undefined)
        .catch(error => { if (current === epoch) onError('Recovery could not save: ' + (error.message || error)); })
        .finally(() => {
          pending = false;
          if (current === epoch) lastRevision = revision;
          update();
        });
    }, 4500);
  }

  function reset() {
    epoch++;
    lastRevision = null;
    clearTimeout(timer);
    timer = 0;
    if (!available || !hasDraft) return;
    hasDraft = false;
    enqueue(() => api.clearRecovery()).catch(error => onError('Recovery cleanup failed: ' + (error.message || error)));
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
