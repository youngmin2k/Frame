'use strict';

const searchItemLabels = {
  image: 'Image', video: 'Video', youtube: 'Video', tiktok: 'Video', webvideo: 'Video',
  text: 'Text note', drawing: 'Drawing', audio: 'Audio', file: 'File', model: '3D model', website: 'Website',
};

function normalizeSearchText(text) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replaceAll('đ', 'd');
}

function searchExcerpt(text, terms) {
  const line = text.trim().replace(/\s+/g, ' ');
  const normalized = normalizeSearchText(line);
  const match = terms.find(term => normalized.includes(term));
  const start = match ? Math.max(0, normalized.indexOf(match) - 24) : 0;
  return (start ? '…' : '') + line.slice(start, start + 140) + (start + 140 < line.length ? '…' : '');
}

function findCanvasMatches(items, query, formatTime, sectionNames, getSource, getText) {
  const terms = query ? query.split(/\s+/) : [];
  const matches = [];
  for (const item of items) {
    const label = searchItemLabels[item.type] || 'Reference';
    const path = item.path || '';
    const source = getSource(item);
    const localPath = ['text', 'drawing'].includes(item.type) || /^(?:data|blob):|[\\/]frame-media-[^\\/]+[\\/]/i.test(path) ? '' : path;
    const title = item.type === 'text' ? String(item.path || '').trim() || label : item.name || label;
    const titleKey = normalizeSearchText(title);
    const recognized = getText(item);
    const section = sectionNames.get(item.sectionId);
    const tags = item.tags || [];
    const fields = normalizeSearchText([title, source || localPath, item.shapeLabel, section, ...tags].join(' '));
    if (terms.every(term => fields.includes(term) || recognized?.normalized.includes(term))) {
      const textMatch = terms.some(term => recognized?.normalized.includes(term));
      const rank = titleKey === query ? 0 : terms.every(term => titleKey.includes(term)) ? 1 :
        terms.every(term => fields.includes(term)) ? 2 : 3;
      const domain = source && new URL(source).hostname.replace(/^www\./, '');
      const matchingTags = tags.filter(tag => terms.some(term => normalizeSearchText(tag).includes(term)));
      const context = [section, domain, ...matchingTags].filter(Boolean).join(' · ');
      matches.push({ item, title, label, detail: textMatch ? recognized.text : item.shapeLabel || context, rank });
    }
    for (const note of item.videoNotes || []) {
      const time = formatTime(note.time);
      const noteKey = normalizeSearchText(note.text) + ' ' + time;
      if (terms.some(term => noteKey.includes(term)) &&
          terms.every(term => noteKey.includes(term) || fields.includes(term))) {
        matches.push({ item, note, title, detail: note.text, label: time, rank: 1 });
      }
    }
  }
  return matches.sort((a, b) => a.rank - b.rank);
}

function createBoardSearch(dialog, { getItems, getSections, getSource, formatTime, onJump, setIcon, recognizeText, loadPinterestImage }) {
  const input = dialog.querySelector('input');
  const list = dialog.querySelector('[role="listbox"]');
  const status = dialog.querySelector('[role="status"]');
  const actions = dialog.querySelector('.search-navigation');
  const previous = actions.querySelector('[data-previous]');
  const next = actions.querySelector('[data-next]');
  const filters = Object.fromEntries([...dialog.querySelectorAll('[data-filter]')].map(field => [field.dataset.filter, field]));
  const filterToggle = dialog.querySelector('#reference-filter-toggle');
  const advancedFilters = dialog.querySelector('#reference-search-filters');
  const filterCount = dialog.querySelector('#reference-filter-count');
  const filterTags = dialog.querySelector('#reference-filter-tags');
  const pageSize = 6;
  let matches = [];
  let terms = [];
  let active = 0;
  let sectionNames = new Map();
  let refreshTimer;
  const textIndex = createSearchTextIndex(recognizeText, loadPinterestImage, () => {
    if (!dialog.open || !terms.length || refreshTimer) return;
    refreshTimer = setTimeout(() => {
      refreshTimer = undefined;
      if (dialog.open) refresh(true, false);
    }, 90);
  });
  const typeOf = item => searchItemLabels[item.type] || 'Reference';
  const sourceOf = item => {
    const source = getSource(item);
    return source ? new URL(source).hostname.replace(/^www\./, '') :
      ['text', 'drawing'].includes(item.type) ? 'Canvas' : item.path?.startsWith('data:') ? 'Clipboard' : 'Local files';
  };

  function showAdvancedFilters(visible) {
    advancedFilters.hidden = !visible;
    filterToggle.setAttribute('aria-expanded', String(visible));
  }

  function refreshFilterTags() {
    const activeFilters = Object.entries(filters).filter(([key, field]) => key !== 'type' && field.value);
    filterCount.textContent = activeFilters.length;
    filterCount.hidden = filterTags.hidden = !activeFilters.length;
    const chips = activeFilters.map(([key, field]) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ui-chip ui-chip--sm';
      button.dataset.clearFilter = key;
      const label = document.createElement('span');
      label.textContent = field.selectedOptions[0].label;
      button.setAttribute('aria-label', 'Clear ' + field.getAttribute('aria-label').toLowerCase() + ' filter: ' + label.textContent);
      const icon = document.createElement('i');
      setIcon(icon, 'close');
      icon.firstElementChild.classList.add('ui-icon--sm');
      button.append(label, icon);
      return button;
    });
    filterTags.replaceChildren(...chips);
  }

  function refreshOptions() {
    const items = getItems();
    sectionNames = new Map(getSections().map(({ id, name }) => [id, name]));
    const options = {
      type: new Map(items.map(item => [typeOf(item), typeOf(item)])),
      section: new Map([['unsectioned', 'Unsectioned'], ...sectionNames]),
      source: new Map(items.map(item => [sourceOf(item), sourceOf(item)])),
      tag: new Map(items.flatMap(item => (item.tags || []).map(tag => [tag.toLowerCase(), tag]))),
    };
    for (const [key, field] of Object.entries(filters)) {
      const selected = field.value;
      const sorted = [...options[key]].sort((a, b) => a[1].localeCompare(b[1]));
      field.replaceChildren(field.options[0], ...sorted.map(([value, label]) => new Option(label, value)));
      field.value = options[key].has(selected) ? selected : '';
    }
    refreshFilterTags();
  }

  function render() {
    list.hidden = !matches.length;
    actions.hidden = matches.length < 2;
    input.setAttribute('aria-expanded', String(Boolean(matches.length)));
    const summary = matches.length ? (active + 1) + ' of ' + matches.length : terms.length && textIndex.active ? '' :
      terms.length || Object.values(filters).some(field => field.value) ? 'No matching references' : 'Search or filter references';
    const indexing = terms.length && textIndex.active ? 'Reading card text…' :
      terms.length && textIndex.unavailable ? 'Text recognition needs a Windows OCR language.' : '';
    const message = [summary, indexing].filter(Boolean).join(' · ');
    if (status.textContent !== message) status.textContent = message;
    const start = Math.floor(active / pageSize) * pageSize;
    const rows = matches.slice(start, start + pageSize).map(({ item, title, label, detail }, index) => {
      const position = start + index;
      const row = document.createElement('li');
      row.className = 'ui-menu-item search-result';
      row.id = 'search-result-' + position;
      row.dataset.index = position;
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', String(position === active));
      row.setAttribute('aria-posinset', String(position + 1));
      row.setAttribute('aria-setsize', String(matches.length));
      const name = document.createElement('strong');
      name.className = 'search-result-title';
      name.textContent = searchExcerpt(title, terms);
      const meta = document.createElement('span');
      meta.className = 'search-result-meta';
      meta.textContent = label;
      row.append(searchThumbnail(item, setIcon), name, meta);
      if (detail) {
        const excerpt = document.createElement('small');
        excerpt.className = 'search-result-detail';
        excerpt.textContent = searchExcerpt(detail, terms);
        row.append(excerpt);
      }
      return row;
    });
    list.replaceChildren(...rows);
    if (matches.length) {
      const current = rows[active - start];
      input.setAttribute('aria-activedescendant', current.id);
      current.scrollIntoView({ block: 'nearest' });
    } else {
      input.removeAttribute('aria-activedescendant');
    }
  }

  function refresh(keepSelection = false, scanText = true) {
    const current = keepSelection ? matches[active] : null;
    const query = normalizeSearchText(input.value.trim());
    terms = query ? query.split(/\s+/) : [];
    const { type, section, source, tag } = Object.fromEntries(Object.entries(filters).map(([key, field]) => [key, field.value]));
    const filtered = terms.length || type || section || source || tag ? getItems().filter(item =>
      (!type || typeOf(item) === type) && (!section || (item.sectionId || 'unsectioned') === section) &&
      (!source || sourceOf(item) === source) && (!tag || item.tags?.some(value => value.toLowerCase() === tag))) : [];
    if (scanText) textIndex.update(terms.length ? filtered : []);
    matches = findCanvasMatches(filtered, query, formatTime, sectionNames, getSource, textIndex.get);
    active = current ? Math.max(0, matches.findIndex(result => result.item === current.item && result.note === current.note)) : 0;
    render();
  }

  function move(direction) {
    if (matches.length < 2) return;
    active = (active + matches.length + direction) % matches.length;
    render();
    input.focus();
  }

  function jump(position) {
    const match = matches[position];
    if (!match?.item.node.isConnected) return;
    active = position;
    dialog.close();
    onJump(match);
  }

  input.addEventListener('input', event => { if (!event.isComposing) refresh(); });
  input.addEventListener('compositionend', () => refresh());
  for (const field of Object.values(filters)) field.addEventListener('change', () => {
    refreshFilterTags();
    refresh();
  });
  filterToggle.addEventListener('click', () => showAdvancedFilters(advancedFilters.hidden));
  filterTags.addEventListener('click', event => {
    const chip = event.target.closest('[data-clear-filter]');
    if (!chip) return;
    filters[chip.dataset.clearFilter].value = '';
    refreshFilterTags();
    filterToggle.focus();
    refresh();
  });
  input.addEventListener('keydown', event => {
    if (event.isComposing || !['ArrowUp', 'ArrowDown', 'Enter', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Escape') dialog.close();
    else if (event.key === 'Enter') jump(active);
    else move(event.key === 'ArrowUp' ? -1 : 1);
  });
  list.addEventListener('click', event => {
    const row = event.target.closest('[data-index]');
    if (row) jump(Number(row.dataset.index));
  });
  previous.addEventListener('click', () => move(-1));
  next.addEventListener('click', () => move(1));
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    showAdvancedFilters(false);
    textIndex.update([]);
  });

  return {
    open() {
      if (!dialog.open) dialog.showModal();
      refreshOptions();
      refresh(true);
      input.focus();
      input.select();
    },
    refresh() {
      if (dialog.open) { refreshOptions(); refresh(true); }
    },
    reset() {
      if (dialog.open) dialog.close();
      textIndex.reset();
      input.value = '';
      for (const field of Object.values(filters)) field.value = '';
      matches = [];
      active = 0;
    },
  };
}
