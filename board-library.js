'use strict';

function indexLibraryEntry(entry) {
  const board = entry.board.split(/[\\/]/).at(-1)?.replace(/\.frame$/i, '') || entry.board;
  return {
    entry, board,
    title: normalizeSearchText(entry.title),
    metadata: normalizeSearchText([entry.title, board, entry.section, entry.source, entry.notes, ...entry.tags].join(' ')),
    text: normalizeSearchText(entry.ocr || ''),
  };
}

function findLibraryMatches(entries, query, terms) {
  if (!query) return entries;
  // Four stable buckets preserve board order without allocating a result object per hit.
  const exact = [], title = [], metadata = [], recognized = [];
  for (const row of entries) {
    if (row.title === query) exact.push(row);
    else if (terms.every(term => row.title.includes(term))) title.push(row);
    else if (terms.every(term => row.metadata.includes(term))) metadata.push(row);
    else if (row.text && terms.every(term => row.metadata.includes(term) || row.text.includes(term))) recognized.push(row);
  }
  return exact.concat(title, metadata, recognized);
}

function createLibraryDialog(dialog, { api, setIcon, goTo, add, notify }) {
  const field = name => dialog.querySelector('#library-' + name);
  const input = field('query');
  const list = field('results');
  const status = field('status');
  const pageSize = 7;
  const thumbs = new Map();
  let directory;
  let entries = [];
  let matches = [];
  let terms = [];
  let active = 0;
  let loading = false;
  let scanController;
  let working = false;
  let recognizing = false;
  let recognizeTimer;
  let refreshTimer;
  let revision = 0;
  let ocrUnavailable = false;
  const tools = api.libraryAnalyze ? createLibraryTools({api, dialog, field, thumbnail, search, scan, notify,
    selected: () => matches[active]?.entry, all: () => entries }) : null;

  api.onLibraryProgress?.((boards, entries) => {
    if (dialog.open && loading) status.textContent = 'Reading ' + boards + ' boards · ' + entries + ' references';
  });
  const entryKey = entry => entry.board + '\0' + entry.index;

  function thumbnail(entry) {
    const target = document.createElement('span');
    target.className = 'search-result-preview';
    target.setAttribute('aria-hidden', 'true');
    const icon = document.createElement('i');
    const kind = { image: 'add-media', text: 'note', drawing: 'shape', audio: 'sound-on', website: 'website' };
    setIcon(icon, kind[entry.kind] || (searchItemLabels[entry.kind] === 'Video' ? 'play' : 'folder'));
    target.append(icon);
    if (!entry.preview) return target;
    const key = entryKey(entry);
    if (!thumbs.has(key)) {
      if (thumbs.size >= 72) thumbs.delete(thumbs.keys().next().value);
      thumbs.set(key, api.libraryThumbnail(entry).catch(() => null));
    }
    void thumbs.get(key).then(source => {
      if (!source || !target.isConnected) return;
      const image = new Image();
      image.alt = '';
      image.decoding = 'async';
      image.hidden = true;
      image.addEventListener('load', () => { image.hidden = false; icon.hidden = true; }, { once: true });
      image.src = source;
      target.append(image);
    });
    return target;
  }

  function render() {
    const start = Math.floor(active / pageSize) * pageSize;
    const rows = matches.slice(start, start + pageSize).map(({ entry, board: label, text }, offset) => {
      const index = start + offset;
      const row = document.createElement('li');
      row.id = 'library-result-' + index;
      row.dataset.index = index;
      row.className = 'ui-menu-item search-result';
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(active === index));
      row.setAttribute('aria-posinset', String(index + 1));
      row.setAttribute('aria-setsize', String(matches.length));
      const name = document.createElement('strong');
      name.className = 'search-result-title';
      name.textContent = entry.title || searchItemLabels[entry.kind] || 'Reference';
      const kind = document.createElement('span');
      kind.className = 'search-result-meta';
      kind.textContent = searchItemLabels[entry.kind] || 'Reference';
      const board = document.createElement('small');
      board.className = 'search-result-detail';
      const detail = terms.some(term => text.includes(term)) ? searchExcerpt(entry.ocr, terms) : '';
      board.textContent = [label, entry.section, detail].filter(Boolean).join(' · ');
      row.append(thumbnail(entry), name, kind, board);
      return row;
    });
    list.replaceChildren(...rows);
    if (rows.length && dialog.open) rows[active - start].scrollIntoView?.({block:'nearest'});
    input.setAttribute('aria-expanded', String(Boolean(rows.length)));
    if (rows.length) input.setAttribute('aria-activedescendant', rows[active - start].id);
    else input.removeAttribute('aria-activedescendant');
    field('actions').hidden = !rows.length;
    field('navigation').hidden = matches.length < 2;
    for (const name of ['choose', 'refresh', 'open', 'add']) field(name).disabled = working || loading;
    const message = loading ? 'Reading boards…' : !directory ? 'Choose a folder of Frame boards.' : matches.length ?
      (active + 1) + ' of ' + matches.length + ' references' : entries.length ? 'No matching references' : 'No references found';
    const detail = recognizing && input.value.trim() ? 'Reading image text…' :
      ocrUnavailable && input.value.trim() ? 'Windows OCR language unavailable' : '';
    tools?.render();
    const summary = [message, tools?.progress || detail].filter(Boolean).join(' · ');
    if (status.textContent !== summary) status.textContent = summary;
  }

  function search(preserve = false) {
    clearTimeout(refreshTimer);
    refreshTimer = undefined;
    const chosen = preserve && matches[active];
    const query = normalizeSearchText(input.value.trim());
    terms = query ? query.split(/\s+/u) : [];
    matches = findLibraryMatches(entries, query, terms);
    if (tools) matches = tools.apply(matches);
    active = chosen ? Math.max(0, matches.indexOf(chosen)) : 0;
    render();
  }

  async function readText() {
    if (!api.libraryOcr || recognizing || ocrUnavailable || loading || !entries.some(({ entry }) => entry.preview && entry.ocr == null)) return;
    const current = revision;
    recognizing = true;
    render();
    try {
      for (const row of entries) {
        if (current !== revision || !dialog.open || !input.value.trim()) break;
        const { entry } = row;
        if (!entry.preview || entry.ocr != null) continue;
        const text = await frameJobs.run(() => current === revision && dialog.open ?
          api.libraryOcr(entry) : undefined, 2).catch(() => '');
        if (text === undefined) break;
        if (current !== revision || !dialog.open) break;
        if (text === null) { ocrUnavailable = true; break; }
        entry.ocr = text;
        row.text = normalizeSearchText(text);
        if (!refreshTimer && terms.some(term => row.text.includes(term))) {
          refreshTimer = setTimeout(() => search(true), 120);
        }
        await new Promise(resolve => setTimeout(resolve, 24));
      }
    } finally {
      recognizing = false;
      if (dialog.open) {
        if (refreshTimer) search(true);
        else render();
        if (current !== revision && input.value.trim()) scheduleText();
      }
    }
  }

  function scheduleText() {
    clearTimeout(recognizeTimer);
    if (input.value.trim()) recognizeTimer = setTimeout(() => void readText(), 180);
  }

  async function scan(pick = false, rebuild = false) {
    if (loading || working) return;
    tools?.reset();
    const controller = scanController = new AbortController();
    loading = true;
    revision++;
    clearTimeout(recognizeTimer);
    clearTimeout(refreshTimer);
    refreshTimer = undefined;
    render();
    try {
      if (rebuild) await tools?.clearIndex();
      if (controller.signal.aborted) return;
      const result = await (pick ? api.chooseLibraryFolder(controller.signal) : api.scanLibrary(rebuild, controller.signal));
      if (!result || !dialog.open || controller.signal.aborted) return;
      directory = result.root;
      entries = result.entries.map(indexLibraryEntry);
      thumbs.clear();
      tools?.updateOptions();
      const folder = field('folder');
      folder.hidden = field('refresh').hidden = !directory;
      folder.textContent = directory?.split(/[\\/]/).at(-1) || directory || '';
      folder.title = directory || '';
      if (result.truncated || result.skipped) notify(result.truncated ? 'Library limit reached (2,000 boards, 50,000 references or 100,000 paths). Choose a smaller folder.' : `${result.skipped} library entries could not be read.`);
    } catch (error) {
      if (!controller.signal.aborted) notify(String(error.message || error));
    } finally {
      if (controller === scanController) {
        scanController = undefined;
        loading = false;
        if (dialog.open) { search(); scheduleText(); }
      }
    }
  }

  async function use(action) {
    if (working || loading || !matches[active]) return;
    working = true;
    render();
    try {
      if (await action(matches[active].entry)) dialog.close();
    } catch (error) {
      notify(String(error.message || error));
    } finally {
      working = false;
      if (dialog.open) render();
    }
  }

  function move(direction) {
    if (!matches.length) return;
    active = (active + matches.length + direction) % matches.length;
    render();
    input.focus();
  }

  input.addEventListener('input', event => { if (!event.isComposing) { search(); scheduleText(); } });
  input.addEventListener('compositionend', () => { search(); scheduleText(); });
  input.addEventListener('keydown', event => {
    if (event.isComposing || !['ArrowDown', 'ArrowUp', 'Enter', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Escape') dialog.close();
    else if (event.key === 'Enter') void use(goTo);
    else move(event.key === 'ArrowDown' ? 1 : -1);
  });
  list.addEventListener('click', event => {
    const row = event.target.closest('[data-index]');
    if (!row) return;
    active = Number(row.dataset.index);
    render();
    input.focus({ preventScroll: true });
  });
  field('choose').addEventListener('click', () => void scan(true));
  field('refresh').addEventListener('click', () => void scan());
  field('previous').addEventListener('click', () => move(-1));
  field('next').addEventListener('click', () => move(1));
  field('open').addEventListener('click', () => void use(goTo));
  field('add').addEventListener('click', () => void use(add));
  dialog.addEventListener('close', () => {
    scanController?.abort();
    scanController = undefined;
    loading = false;
    tools?.reset();
    revision++;
    clearTimeout(recognizeTimer);
    clearTimeout(refreshTimer);
    refreshTimer = undefined;
  });

  return { open() {
    if (!api.scanLibrary || dialog.open) return;
    dialog.showModal();
    input.focus();
    input.select();
    void scan();
  } };
}
