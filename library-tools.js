'use strict';

function createLibraryTools({ api, dialog, field, thumbnail, search, selected, all, scan, notify }) {
  const collection = field('collection'), rules = field('rules'), input = field('query');
  const settings = 'frame.library.personal.v1';
  const key = entry => entry.info?.digest || entry.info?.identity;
  const scopeFields = ['kind', 'tag', 'source'];
  const domain = entry => {
    try { return new URL(entry.source).hostname.replace(/^www\./, ''); } catch { return 'Local'; }
  };
  const cache = new Map();
  const visualIndex = createLibraryVisualIndex();
  let reuseDigests = false;
  let preparation;
  const prepareIndex = () => preparation ??= visualIndex.prepare(all());
  let analysis;
  let favorites = new Set(), saved = [], generation = 0, progress = '', anchor, mode, previous, starring;
  try {
    const data = JSON.parse(localStorage.getItem(settings));
    if (Array.isArray(data?.saved)) saved = data.saved;
    if (Array.isArray(data?.favorites)) favorites = new Set(data.favorites);
  } catch {}
  const visual = FrameVisual.controls(rules, changed);
  function persist() {
    try { localStorage.setItem(settings, JSON.stringify({ saved, favorites: [...favorites] })); }
    catch { notify('Could not save your personal library settings.'); }
  }
  function collections(value = '') {
    collection.replaceChildren(new Option('All references', ''), new Option('Favorites', 'favorites'),
      ...saved.map(({name}, i) => new Option(name, String(i))));
    collection.value = value;
    field('forget').hidden = !saved[value];
  }
  collections();
  function reset() {
    analysis?.abort();
    analysis = undefined;
    starring?.abort();
    starring = undefined;
    generation++;
    mode = anchor = previous = null;
    progress = '';
    void visualIndex.flush();
  }
  function updateOptions() {
    reset();
    preparation = undefined;
    reuseDigests = visualIndex.size > 0;
    const rows = all();
    for (const row of rows) {
      row.domain = domain(row.entry);
      row.entry.info = cache.get(row.entry.key) || visualIndex.get(row.entry);
    }
    const options = {
      kind: rows.map(({entry}) => entry.kind),
      tag: rows.flatMap(({entry}) => entry.tags),
      source: rows.map(row => row.domain),
    };
    for (const name of scopeFields) {
      const select = field(name), current = select.value;
      const labels = {kind: 'All types', tag: 'All tags', source: 'All sources'};
      const choices = new Set(options[name]);
      if (current) choices.add(current);
      select.replaceChildren(new Option(labels[name], ''), ...[...choices].sort().map(v =>
        new Option(name === 'kind' ? (searchItemLabels[v] || v) : v, v)));
      select.value = current;
    }
    start();
  }

  async function analyze(entry, signal) {
    if (entry.info) return entry.info;
    const image = entry.media && entry.kind === 'image';
    if (image) {
      await prepareIndex();
      if (signal?.aborted) return;
      const stored = visualIndex.get(entry);
      if (stored) return entry.info = stored;
      // A linked image can change independently of its board. Check its
      // content on every new scan, even when the path and file size match.
      // For a repacked board the revision changes for every card. Avoid a
      // second decode of unchanged assets, then link the new revision.
      if ((!entry.packed || reuseDigests) && visualIndex.size) {
        const source = await api.libraryAnalyze(entry, signal, true);
        if (signal?.aborted) return;
        const prior = visualIndex.byDigest(source.digest);
        if (prior) {
          if (entry.packed) await visualIndex.remember(entry, prior);
          if (!signal?.aborted) return entry.info = prior;
          return;
        }
      }
    }
    const info = await api.libraryAnalyze(entry, signal);
    if (signal?.aborted) return;
    if (info.sample) {
      Object.assign(info, FrameVisual.descriptor(Uint8Array.from(atob(info.sample), c => c.charCodeAt(0))));
      delete info.sample;
      if (image) {
        await visualIndex.remember(entry, info);
        if (signal?.aborted) return;
        const indexed = visualIndex.byDigest(info.digest);
        if (indexed) return entry.info = indexed;
      }
    }
    if (entry.key && entry.packed) {
      if (cache.size >= 50000) cache.delete(cache.keys().next().value);
      cache.set(entry.key, info);
    }
    return entry.info = info;
  }

  async function start() {
    analysis?.abort();
    analysis = undefined;
    const job = ++generation;
    progress = '';
    const needAll = collection.value === 'favorites' && favorites.size || mode === 'exact';
    const needed = needAll || visual.active() || mode === 'near';
    if (!needed && !favorites.size) return;
    await prepareIndex();
    if (job !== generation || !dialog.open) return;
    reuseDigests ||= visualIndex.size > 0;
    for (const {entry} of all()) entry.info ??= visualIndex.get(entry);
    search(true);
    if (!needed) return;
    const queue = all().map(row => row.entry).filter(entry =>
      !entry.info && (needAll || entry.media && entry.kind === 'image'));
    if (!queue.length) return;
    if (anchor && !anchor.info) {
      const index = queue.indexOf(anchor);
      if (index >= 0) queue.splice(index, 1);
      queue.unshift(anchor);
    }
    const controller = analysis = new AbortController();
    const valid = () => job === generation && dialog.open && !controller.signal.aborted;
    let count = 0, last = performance.now(), failed = 0;
    progress = 'Checking 0 / ' + queue.length;
    for (const entry of queue) {
      if (!valid()) return;
      await frameJobs.run(() => valid() && analyze(entry, controller.signal), 2).catch(() => { failed++; });
      if ((mode === 'near' || visual.active()) && entry.media && entry.kind === 'image' && entry.info && !entry.info.width) failed++;
      if (!valid()) return;
      count++;
      if (performance.now() - last > 300) {
        last = performance.now();
        progress = 'Checking ' + count + ' / ' + queue.length;
        search(true);
      }
    }
    await visualIndex.flush();
    if (!valid()) return;
    progress = failed ? failed + ' unavailable' : '';
    search(true);
  }

  function apply(rows) {
    const [kind, tag, source] = scopeFields.map(k => field(k).value);
    const liked = collection.value === 'favorites';
    const filtered = kind || tag || source || visual.active();
    field('filter').toggleAttribute('data-filtered', Boolean(filtered));
    if (!filtered && !liked && !anchor) return rows;
    const accept = visual.predicate();
    const result = rows.filter(row => {
      const entry = row.entry;
      if (kind && entry.kind !== kind || tag && !entry.tags.includes(tag) || source && source !== row.domain ||
          liked && !favorites.has(key(entry)) || !accept(entry.info)) return false;
      if (!anchor) return true;
      if (entry === anchor) return false;
      if (mode === 'url') return entry.source && entry.source === anchor.source;
      if (mode === 'exact') return entry.info?.digest && entry.info.digest === anchor.info?.digest;
      row.score = FrameVisual.similarity(anchor.info, entry.info);
      return row.score < .52;
    });
    return mode === 'near' ? result.sort((a,b) => a.score-b.score) : result;
  }

  function render() {
    const entry = selected();
    field('anchor').hidden = !anchor;
    field('compare').disabled = !entry;
    field('match').hidden = Boolean(anchor);
    field('star').disabled = Boolean(starring);
    field('star').setAttribute('aria-pressed', String(favorites.has(key(entry || {}))));
    if (!entry) return;
    for (const opt of field('match').options) {
      opt.disabled = opt.value === 'url' ? !entry.source :
        opt.value === 'near' ? !entry.media || entry.kind !== 'image' : opt.value === 'exact' && !entry.media;
    }
  }

  function current() {
    return { ...visual.read(), query: input.value, ...Object.fromEntries(scopeFields.map(k => [k, field(k).value])) };
  }
  function restore(values = {}) {
    input.value = values.query || '';
    for (const k of scopeFields) {
      const fieldValue = values[k] || '';
      if (fieldValue && ![...field(k).options].some(o => o.value === fieldValue)) field(k).add(new Option(fieldValue, fieldValue));
      field(k).value = fieldValue;
    }
    visual.set(values);
  }
  function changed() {
    if (saved[collection.value]) collections();
    start();
    search();
  }
  function clear() {
    reset();
    collections();
    restore();
    field('name').value = '';
    search();
  }
  field('filter').addEventListener('click', () => {
    const panel = field('options');
    panel.hidden = !panel.hidden;
    field('filter').setAttribute('aria-expanded', String(!panel.hidden));
  });
  field('apply').addEventListener('click', () => { field('filter').click(); input.focus(); });
  field('rebuild').addEventListener('click', () => void scan(false, true));
  field('reset').addEventListener('click', clear);
  scopeFields.forEach(k => field(k).addEventListener('change', changed));
  input.addEventListener('input', () => { if (saved[collection.value]) collections(); });
  collection.addEventListener('change', () => {
    reset();
    const values = saved[collection.value];
    restore(values);
    field('forget').hidden = !values;
    field('name').value = values?.name || '';
    start();
    search();
    input.dispatchEvent(new Event('compositionend'));
  });
  field('save').addEventListener('click', () => {
    const name = field('name').value.trim();
    if (!name) { field('name').focus(); return; }
    if (saved.some(rule => rule.name === name)) { notify('Choose another collection name.'); return; }
    saved.push({name, ...current()});
    persist();
    collections(String(saved.length-1));
    collection.dispatchEvent(new Event('change'));
  });
  field('forget').addEventListener('click', async () => {
    const value = collection.value;
    if (!saved[value] || !await api.confirmDiscard('Remove this saved filter')) return;
    saved.splice(Number(value), 1);
    persist();
    clear();
  });
  field('star').addEventListener('click', async () => {
    const entry = selected();
    if (!entry || starring) return;
    const controller = starring = new AbortController();
    render();
    try {
      await analyze(entry, controller.signal);
      await visualIndex.flush();
      if (controller.signal.aborted) return;
      const id = key(entry);
      if (!id) throw Error('Could not identify this reference.');
      if (!favorites.delete(id)) favorites.add(id);
      persist();
    } catch (error) { if (!controller.signal.aborted) notify(String(error)); }
    finally {
      if (controller === starring) {
        starring = undefined;
        if (dialog.open) search(true);
      }
    }
  });
  field('match').addEventListener('change', () => {
    const next = field('match').value;
    field('match').value = '';
    if (!next || !selected()) return;
    previous = {values: current(), collection: collection.value};
    anchor = selected();
    mode = next;
    field('origin').textContent = ({near:'Similar to', url:'Same URL as', exact:'Identical to'})[mode] + ' · ' + anchor.title;
    collections();
    restore();
    start();
    search();
  });
  field('back').addEventListener('click', () => {
    if (!previous) return;
    collections(previous.collection);
    restore(previous.values);
    reset();
    start();
    search();
  });
  field('compare').addEventListener('click', () => {
    const pair = document.getElementById('library-pair');
    const other = selected();
    if (!anchor || !other) return;
    pair.querySelector('.library-comparison').replaceChildren(...[anchor, other].map(entry => {
      const col = document.createElement('article');
      col.append(thumbnail(entry));
      const {width, height, bytes} = entry.info || {};
      for (const [tag, text] of [['strong', entry.title], ['small', entry.board + ' · #' + (entry.index+1)],
        ['small', entry.section], ['small', width && width + ' × ' + height + ' px'],
        ['small', bytes && bytes.toLocaleString() + ' bytes'], ['small', entry.source],
        ['small', entry.edits?.join(' · ')], ['p',entry.notes]]) {
        if (!text) continue;
        const node = document.createElement(tag);
        node.textContent = text;
        col.append(node);
      }
      return col;
    }));
    pair.showModal();
  });
  return { apply, render, updateOptions, reset, get progress() { return progress; },
    async clearIndex() {
      cache.clear();
      for (const {entry} of all()) delete entry.info;
      await visualIndex.clear();
    },
  };
}
