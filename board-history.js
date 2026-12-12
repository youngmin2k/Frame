'use strict';

// Only use sparse entries when ordering and section membership rules are unchanged.
// The full snapshot remains the fallback for adds, deletes, reordering and section edits.
function compactHistory(before, items, organization, read) {
  if (before.items.length !== items.length || organization.sections !== before.sections ||
      organization.savedViews !== before.savedViews || items.length < 32) return before;
  const indices = [];
  const changes = [];
  for (let i = 0; i < items.length; i++) {
    const prior = before.items[i];
    const item = items[i];
    if (prior.id !== item.id || item.type !== prior.type || prior.path !== item.path) return before;
    const next = read(item);
    for (const key in prior) {
      if (prior[key] === next[key]) continue;
      indices.push(i);
      changes.push(prior);
      break;
    }
  }
  if (changes.length === items.length) return before;
  return { ...before, indices, items: changes };
}

// Library offsets belong to the last on-disk revision, even after deleting, saving and undoing.
function createLibraryPositions() {
  const offsets = new Map();
  const value = (item, index) => ({ index, path: item.path, type: item.type, source: item.sourceUrl });
  return {
    opened(items) {
      offsets.clear();
      for (const item of items) if (item.sourceIndex != null) offsets.set(item.id, value(item, item.sourceIndex));
    },
    saved(snapshot, current) {
      offsets.clear();
      snapshot.forEach((item, index) => offsets.set(item.id, value(item, index)));
      for (const item of current) item.sourceIndex = offsets.get(item.id)?.index;
    },
    get(id) { return offsets.get(id)?.index; },
    matches(item, index) {
      const saved = offsets.get(item.id);
      return saved?.index === index && saved.path === item.path && saved.type === item.type && saved.source === item.sourceUrl;
    },
    clear() { offsets.clear(); },
  };
}
