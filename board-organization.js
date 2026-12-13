'use strict';

function createBoardOrganization({ panel, layer, viewport, exitButton, view, getItems, getSelection, getSelectedSections, select, fit, center,
  renderView, history, changed, isLocked = () => false, chooseColor, setIcon, visibilityChanged, sectionViewChanged }) {
  const sectionList = panel.querySelector('#section-list');
  const viewList = panel.querySelector('#saved-view-list');
  let sections = [];
  let presentedSection = null;
  let collapsedIds = new Set();
  let sectionColorPreview;
  let savedViews = [];
  let isolation = null;
  let dropTarget;
  let frame = 0;
  let markerScale;
  const markers = new Map();
  const collapsedSize = { width: 240, height: 184 };
  const covers = new WeakMap();
  const coverObserver = new IntersectionObserver(entries => {
    for (const entry of entries) {
      const cover = covers.get(entry.target);
      if (!cover) continue;
      cover.visible = entry.isIntersecting && entry.intersectionRatio > 0 && !entry.target.hidden;
      if (cover.visible) renderCover(entry.target, cover);
    }
  }, { root: viewport });

  function members(id, includeHidden = false) {
    return getItems().filter(item => item.sectionId === id && (includeHidden || !item.node.hidden));
  }

  const sectionById = id => sections.find(section => section.id === id);
  const selectSection = id => select(members(id), id);

  function removeSection(id) {
    if (!sectionById(id)) return;
    const before = history();
    detachSections(new Set([id]));
    if (getSelectedSections().has(id)) select([]);
    changed(before);
    if (panel.open) renderLists();
  }

  function detachSections(ids) {
    sections = sections.filter(section => !ids.has(section.id));
    for (const id of ids) collapsedIds.delete(id);
    for (const item of getItems()) {
      if (!ids.has(item.sectionId)) continue;
      item.sectionId = undefined;
      item.sectionScale = undefined;
      item.node.toggleAttribute('data-locked', item.locked === true);
    }
    updateVisibility();
  }

  function updateSection(id, changes) {
    sections = sections.map(section => section.id === id ? { ...section, ...changes } : section);
    invalidate();
  }

  function copySections(ids, shift) {
    const copies = new Map();
    const names = new Set(sections.map(section => section.name));
    const added = sections.filter(section => ids.has(section.id)).map(section => {
      let suffix;
      let name;
      for (let number = 1; ; number++) {
        suffix = number === 1 ? ' copy' : ' copy ' + number;
        name = Array.from(section.name).slice(0, 80 - suffix.length).join('') + suffix;
        if (!names.has(name)) break;
      }
      names.add(name);
      const id = crypto.randomUUID();
      copies.set(section.id, id);
      if (section.collapsed) collapsedIds.add(id);
      const box = section.box && { ...section.box, x: section.box.x + shift };
      return { ...section, id, name, box };
    });
    sections = [...sections, ...added];
    invalidate();
    return copies;
  }

  function contains(box, item) {
    if (!box) return false;
    const x = item.x + item.width / 2;
    const y = item.y + item.height / 2;
    return x >= box.x && y >= box.y && x <= box.x + box.width && y <= box.y + box.height;
  }

  function assignPosition(item, { keepMembership = false } = {}) {
    let target;
    let area = Infinity;
    for (const section of sections) {
      if (collapsedIds.has(section.id) || (keepMembership && section.id !== item.sectionId) || !contains(section.box, item)) continue;
      const size = section.box.width * section.box.height;
      if (size > area) continue;
      target = section;
      area = size;
    }
    if ((target || sectionById(item.sectionId)?.box) && item.sectionId !== target?.id) {
      item.sectionId = target?.id;
      item.sectionScale = undefined;
    }
    invalidate();
  }

  function refreshMembers(id) {
    if (collapsedIds.has(id)) return;
    const box = sectionById(id)?.box;
    for (const item of getItems()) {
      if (!item.node.hidden && (item.sectionId === id || contains(box, item))) assignPosition(item);
    }
  }

  function setCollapsed(id, collapsed, { selectAfter = true } = {}) {
    if (isLocked()) return;
    const section = sectionById(id);
    if (!section || collapsedIds.has(id) === collapsed || collapsed && !section.box && !members(id, true).length) return;
    const before = history();
    if (collapsed) collapsedIds.add(id);
    else collapsedIds.delete(id);
    updateSection(id, { collapsed: collapsed || undefined });
    updateVisibility();
    if (selectAfter) {
      selectSection(id);
      sectionViewChanged(id, collapsed);
    }
    changed(before);
  }

  function previewSectionMove(id, dx = 0, dy = 0) {
    const marker = markers.get(id);
    if (marker) marker.style.translate = dx || dy ? dx + 'px ' + dy + 'px' : '';
  }

  function createSection(box, { name, before = history(), members: inside } = {}) {
    let index = sections.length + 1;
    while (sections.some(section => section.name === 'Section ' + index)) index++;
    const section = { id: crypto.randomUUID(), name: name || 'Section ' + index, box };
    sections = [...sections, section];
    inside ??= getItems().filter(item => !item.node.hidden && contains(box, item));
    inside.forEach(item => {
      item.sectionId = section.id;
      item.sectionScale = undefined;
    });
    select(inside, section.id);
    changed(before);
    if (!name) requestAnimationFrame(() => editName(section.id));
  }

  function editName(id) {
    if (isLocked()) return;
    const section = sectionById(id);
    const marker = markers.get(id);
    if (!section || !marker || marker.querySelector('input')) return;
    const handle = marker.querySelector('.section-handle');
    const input = document.createElement('input');
    input.className = 'ui-input ui-input--sm section-name';
    input.value = section.name;
    input.maxLength = 80;
    input.setAttribute('aria-label', 'Section name');
    let editing = true;
    const finish = save => {
      if (!editing) return;
      editing = false;
      handle.hidden = false;
      input.remove();
      const name = input.value.trim();
      if (!save || !name || name === section.name) return;
      const before = history();
      updateSection(id, { name });
      changed(before);
    };
    input.addEventListener('blur', () => finish(true), { once: true });
    input.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      finish(event.key === 'Enter');
      handle.focus();
    });
    handle.hidden = true;
    handle.after(input);
    input.focus({ preventScroll: true });
    input.select();
  }

  function renderColor(marker, color) {
    const swatch = marker.querySelector('.section-color');
    swatch.value = color || '#aaaaaa';
    if (color) marker.style.setProperty('--section-color', color);
    else marker.style.removeProperty('--section-color');
  }

  function editColor(id, marker, anchor) {
    if (isLocked()) return;
    const entry = sectionById(id);
    if (!entry) return;
    anchor.value = entry.color || '#aaaaaa';
    chooseColor({ anchor, title: 'Section color', preview: color => {
      sectionColorPreview = { id, color };
      renderColor(marker, color);
    }, cancel: () => {
      sectionColorPreview = undefined;
      renderColor(marker, entry.color);
    }, apply: color => {
        sectionColorPreview = undefined;
        if (entry.color === color) return;
        const before = history();
        updateSection(id, { color });
        changed(before);
      },
    });
  }

  function openSectionColor(id) {
    const marker = markers.get(id);
    const anchor = marker?.querySelector(collapsedIds.has(id) ? '.section-toggle' : '.section-color');
    if (anchor) editColor(id, marker, anchor);
  }

  function displayBox(section, bounds, collapsed = collapsedIds.has(section.id)) {
    const padding = collapsed ? 12 : 12 / view.scale;
    const box = section.box || (bounds && {
      x: bounds.left - padding, y: bounds.top - padding,
      width: bounds.right - bounds.left + 2 * padding, height: bounds.bottom - bounds.top + 2 * padding,
    });
    return box && (collapsed ? { x: box.x, y: box.y, ...collapsedSize } : box);
  }

  function sectionGeometry(id, compact) {
    const section = sectionById(id);
    if (!section) return null;
    const group = section.box ? [] : members(id, collapsedIds.has(id));
    return displayBox(section, group.length ? boundsOf(group) : null, compact);
  }

  const sectionDisplayBox = id => sectionGeometry(id, collapsedIds.has(id));
  const sectionExpandedBox = id => sectionGeometry(id, false);

  function collapsedBoxes() {
    if (!collapsedIds.size) return [];
    return sections.flatMap(section => {
      if (!collapsedIds.has(section.id)) return [];
      if (!sectionVisible(section.id)) return [];
      const box = sectionDisplayBox(section.id);
      return box ? [box] : [];
    });
  }

  function sectionVisible(id) {
    return !isolation || isolation.sections.has(id) || members(id, true).some(visibleInIsolation);
  }

  function sectionSelectionBoxes() {
    return sections.flatMap(({ id }) => {
      if (!sectionVisible(id)) return [];
      const box = sectionDisplayBox(id);
      return box ? [{ id, box, collapsed: collapsedIds.has(id) }] : [];
    });
  }

  function showDropTarget(id) {
    if (dropTarget === id) return;
    markers.get(dropTarget)?.removeAttribute('data-drop-target');
    dropTarget = id;
    markers.get(id)?.setAttribute('data-drop-target', '');
  }

  function coverSource(item) {
    if (item.type === 'image') return item.offlinePreview || item.thumbnail || item.media;
    return item.cachedPoster || item.thumbnail || searchPreview(item) || null;
  }

  function renderCover(preview, cover) {
    const candidates = [];
    for (const item of cover.items) {
      const source = coverSource(item);
      if (source) candidates.push({ item, source });
      if (candidates.length === 3) break;
    }
    for (const item of cover.items) {
      if (candidates.length === 3) break;
      if (!candidates.some(candidate => candidate.item === item)) candidates.push({ item, source: null });
    }
    if (cover.previous && candidates.length === cover.previous.length && candidates.every(({ item, source }, i) =>
      item === cover.previous[i].item && source === cover.previous[i].source)) return;
    cover.previous = candidates;
    const placeholders = candidates.map(({ item, source }) => searchThumbnail(item, setIcon, source, 240));
    if (!placeholders.length) {
      const icon = document.createElement('i');
      setIcon(icon, 'section');
      placeholders.push(icon);
    }
    preview.dataset.tiles = String(candidates.length);
    preview.replaceChildren(...placeholders);
  }

  function renderSections() {
    frame = 0;
    const selectedSections = getSelectedSections();
    const visibleGroups = new Map();
    const collapsedGroups = new Map();
    for (const item of getItems()) {
      if (!item.sectionId) continue;
      if (collapsedIds.has(item.sectionId)) {
        if (!collapsedGroups.has(item.sectionId)) collapsedGroups.set(item.sectionId, []);
        collapsedGroups.get(item.sectionId).push(item);
      } else if (item.node.hidden) continue;
      const bounds = visibleGroups.get(item.sectionId);
      const left = item.x;
      const top = item.y;
      const right = left + item.width;
      const bottom = top + item.height;
      visibleGroups.set(item.sectionId, bounds ? {
        left: Math.min(left, bounds.left), top: Math.min(top, bounds.top),
        right: Math.max(right, bounds.right), bottom: Math.max(bottom, bounds.bottom),
      } : { left, top, right, bottom });
    }
    const current = new Set();
    for (const section of sections) {
      const bounds = visibleGroups.get(section.id);
      if (!bounds && (!section.box || isolation && !isolation.sections.has(section.id))) continue;
      const collapsed = collapsedIds.has(section.id);
      const group = collapsedGroups.get(section.id) || [];
      if (collapsed && isolation && !isolation.sections.has(section.id) && !group.some(visibleInIsolation)) continue;
      current.add(section.id);
      let marker = markers.get(section.id);
      if (!marker) {
        marker = document.createElement('div');
        marker.className = 'section-frame';
        const handle = document.createElement('button');
        handle.type = 'button';
        handle.className = 'ui-btn ui-btn--sm ui-btn--outline section-handle';
        handle.dataset.section = section.id;
        handle.title = 'Drag to move · Double-click to rename';
        handle.addEventListener('click', event => { if (!event.detail) selectSection(section.id); });
        handle.addEventListener('keydown', event => {
          if (event.key === 'F2') { event.preventDefault(); editName(section.id); }
        });
        const header = document.createElement('div');
        header.className = 'section-titlebar';
        const color = document.createElement('button');
        color.type = 'button';
        color.className = 'tool-color section-color';
        color.title = 'Section color';
        color.setAttribute('aria-label', 'Change section color');
        color.setAttribute('aria-haspopup', 'dialog');
        color.addEventListener('click', () => editColor(section.id, marker, color));
        const count = document.createElement('span');
        count.className = 'section-ref-count';
        count.hidden = true;
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost section-toggle';
        toggle.dataset.section = section.id;
        toggle.addEventListener('click', () => setCollapsed(section.id, !collapsedIds.has(section.id)));
        const icon = document.createElement('i');
        toggle.append(icon);
        const preview = document.createElement('button');
        preview.type = 'button';
        preview.className = 'section-cover';
        preview.dataset.section = section.id;
        preview.hidden = true;
        preview.addEventListener('click', event => { if (!event.detail) setCollapsed(section.id, false); });
        covers.set(preview, { items: [], visible: false });
        header.append(handle, count, color, toggle);
        marker.append(preview, header);
        layer.append(marker);
        markers.set(section.id, marker);
      }
      const handle = marker.querySelector('.section-handle');
      if (handle.textContent !== section.name) handle.textContent = section.name;
      const preview = marker.querySelector('.section-cover');
      if (preview.hidden === collapsed) {
        preview.hidden = !collapsed;
        if (collapsed) coverObserver.observe(preview);
        else {
          coverObserver.unobserve(preview);
          const cover = covers.get(preview);
          cover.visible = false;
          cover.items = [];
          cover.previous = null;
          preview.replaceChildren();
        }
      }
      if (collapsed) {
        preview.setAttribute('aria-label', 'Expand section ' + section.name);
        const cover = covers.get(preview);
        cover.items = group;
        if (cover.visible) renderCover(preview, cover);
      }
      const count = marker.querySelector('.section-ref-count');
      count.hidden = !collapsed;
      if (collapsed) {
        const text = group.length + (group.length === 1 ? ' ref' : ' refs');
        if (count.textContent !== text) count.textContent = text;
      }
      const toggle = marker.querySelector('.section-toggle');
      const toggleLabel = collapsed ? 'Expand section' : 'Collapse section';
      toggle.setAttribute('aria-label', toggleLabel + ' ' + section.name);
      toggle.setAttribute('aria-expanded', String(!collapsed));
      toggle.dataset.tip = toggleLabel;
      setIcon(toggle.firstElementChild, collapsed ? 'chevron' : 'up');
      const selected = selectedSections.has(section.id);
      marker.toggleAttribute('data-selected', selected);
      marker.classList.toggle('slide-content', section.id === presentedSection);
      marker.toggleAttribute('data-locked', section.locked === true);
      marker.toggleAttribute('data-collapsed', collapsed);
      marker.toggleAttribute('data-drop-target', dropTarget === section.id);
      handle.setAttribute('aria-pressed', String(selected));
      handle.title = section.locked ? 'Position locked · Double-click to rename' : 'Drag to move · Double-click to rename';
      renderColor(marker, sectionColorPreview?.id === section.id ? sectionColorPreview.color : section.color);
      if (section.box && !marker.querySelector('.section-edge')) {
        for (const edge of ['n', 'e', 's', 'w']) {
          const grip = document.createElement('span');
          grip.className = 'section-edge resize-edge resize-' + edge;
          grip.dataset.sectionEdge = edge;
          grip.dataset.section = section.id;
          marker.append(grip);
        }
      }
      const box = displayBox(section, bounds);
      Object.assign(marker.style, { left: box.x + 'px', top: box.y + 'px', width: box.width + 'px', height: box.height + 'px' });
    }
    for (const [id, marker] of markers) {
      if (current.has(id)) continue;
      coverObserver.unobserve(marker.querySelector('.section-cover'));
      marker.remove();
      markers.delete(id);
    }
  }

  function invalidate() {
    if (!frame && (sections.length || markers.size)) frame = requestAnimationFrame(renderSections);
  }

  function visibleInIsolation(item) {
    return !isolation?.excluded.has(item.id);
  }

  function restoreItemVisibility(item) {
    const hidden = collapsedIds.has(item.sectionId) || !visibleInIsolation(item);
    if (hidden === item.node.hidden) return;
    item.node.hidden = hidden;
    if (hidden) item.videoHovered = false;
  }

  function updateVisibility() {
    const affected = [];
    for (const item of getItems()) {
      const wasHidden = item.node.hidden;
      restoreItemVisibility(item);
      if (item.node.hidden !== wasHidden) affected.push(item);
    }
    visibilityChanged(affected);
    exitButton.hidden = !isolation;
    invalidate();
  }

  function exitIsolation() {
    if (!isolation) return false;
    Object.assign(view, isolation.camera);
    isolation = null;
    updateVisibility();
    renderView();
    return true;
  }

  function toggleIsolation() {
    if (exitIsolation()) return;
    const selected = getSelection();
    const sections = new Set(getSelectedSections());
    if (!selected.size && !sections.size) return;
    isolation = {
      camera: { ...view }, sections,
      excluded: new Set(getItems().filter(item => !selected.has(item) && !sections.has(item.sectionId)).map(item => item.id)),
    };
    updateVisibility();
    fit([...selected, ...[...sections].map(sectionDisplayBox).filter(Boolean)]);
  }

  function button(label, callback, extra = 'ui-btn--ghost') {
    const control = document.createElement('button');
    control.type = 'button';
    control.className = 'ui-btn ui-btn--sm ' + extra;
    control.textContent = label;
    control.addEventListener('click', callback);
    return control;
  }

  function iconButton(control, icon, title) {
    control.classList.add('ui-btn--icon');
    control.title = title;
    control.setAttribute('aria-label', title);
    const glyph = document.createElement('i');
    setIcon(glyph, icon);
    control.replaceChildren(glyph);
    return control;
  }

  function row(entry, rename, controls) {
    const node = document.createElement('li');
    const name = document.createElement('input');
    name.className = 'ui-input ui-input--sm';
    name.value = entry.name;
    let prior = entry.name;
    name.maxLength = 80;
    name.setAttribute('aria-label', 'Name for ' + entry.name);
    name.addEventListener('change', () => {
      const value = name.value.trim();
      if (!value || value === prior) { name.value = prior; return; }
      rename(value);
      prior = name.value = value;
      name.setAttribute('aria-label', 'Name for ' + value);
    });
    node.append(name, ...controls);
    return node;
  }

  function renderLists() {
    sectionList.replaceChildren(...sections.map(section => {
      const group = getItems().filter(item => item.sectionId === section.id);
      const go = button('Go to', () => {
        panel.close();
        exitIsolation();
        select(group, section.id);
        const box = sectionDisplayBox(section.id);
        fit(box ? [box] : group);
      });
      go.disabled = !group.length && !section.box;
      return row(section, name => {
        const before = history();
        sections = sections.map(entry => entry.id === section.id ? { ...entry, name } : entry);
        section = { ...section, name };
        changed(before);
      }, [go, button('Remove', () => removeSection(section.id))]);
    }));
    const locked = panel.hasAttribute('data-readonly');
    viewList.replaceChildren(...savedViews.map((saved, index) => {
      const actions = document.createElement('div');
      actions.className = 'view-actions';
      const go = button('Go to', () => { panel.close(); goToView(index); });
      const key = panel.viewShortcut?.(index);
      if (key) go.title = key;
      actions.append(go);
      if (!locked) {
        const move = step => {
          const control = button(step < 0 ? '↑' : '↓', () => {
            const reordered = savedViews.slice();
            reordered.splice(index + step, 0, ...reordered.splice(index, 1));
            commitViews(reordered);
            viewList.children[index + step]?.querySelector('input')?.focus();
          });
          control.title = (step < 0 ? 'Move up' : 'Move down') + ' · ' + saved.name;
          control.setAttribute('aria-label', control.title);
          control.disabled = !savedViews[index + step];
          return iconButton(control, step < 0 ? 'up' : 'chevron', control.title);
        };
        actions.append(
          button('Update', () => {
            commitViews(savedViews.map((v, i) => i === index ? { ...v, ...camera() } : v));
            viewList.children[index]?.querySelector('input')?.focus();
          }),
          move(-1), move(1), iconButton(button('', () => commitViews(savedViews.filter((_, i) => i !== index))),
            'trash', 'Remove ' + saved.name));
      }
      const node = row(saved, name => {
        const before = history();
        savedViews = savedViews.map((v, i) => i === index ? { ...v, name } : v);
        changed(before);
      }, [actions]);
      node.querySelector('input').readOnly = locked;
      return node;
    }));
  }

  function camera() {
    const screen = center();
    return { x: (screen.x - view.x) / view.scale, y: (screen.y - view.y) / view.scale, scale: view.scale };
  }

  function commitViews(next) {
    if (panel.hasAttribute('data-readonly')) return;
    const before = history();
    savedViews = next;
    changed(before);
    renderLists();
  }

  function goToView(index) {
    const saved = savedViews[index];
    if (!saved) return false;
    exitIsolation();
    const screen = center();
    view.scale = saved.scale;
    view.x = screen.x - saved.x * saved.scale;
    view.y = screen.y - saved.y * saved.scale;
    renderView();
    return true;
  }

  panel.querySelector('#view-create').addEventListener('submit', event => {
    event.preventDefault();
    const input = event.currentTarget.elements.name;
    const name = input.value.trim();
    if (!name || panel.hasAttribute('data-readonly')) return;
    const before = history();
    savedViews = [...savedViews, { id: crypto.randomUUID(), name, ...camera() }];
    input.value = '';
    changed(before);
    renderLists();
  });

  return {
    goToView,
    open(viewsOnly = false, locked = false) {
      panel.toggleAttribute('data-readonly', locked);
      sectionList.closest('section').hidden = viewsOnly;
      viewList.closest('section').querySelector('h3').hidden = viewsOnly;
      panel.querySelector('h2').textContent = viewsOnly ? 'Saved views' : 'Organize board';
      panel.querySelector('#view-create').hidden = locked;
      panel.querySelector('footer').hidden = viewsOnly;
      const isolate = panel.querySelector('#organizer-isolate');
      isolate.disabled = !isolation && !getSelection().size && !getSelectedSections().size;
      isolate.textContent = isolation ? 'Show all' : 'Isolate selection';
      renderLists();
      panel.showModal();
      if (viewsOnly && !locked) panel.querySelector('#view-create input').focus();
    },
    getData: () => ({ sections, savedViews }),
    cameraChanged() {
      if (markerScale === view.scale) return;
      markerScale = view.scale;
      invalidate();
    },
    setData(data) {
      sections = Array.isArray(data.sections) ? data.sections : [];
      collapsedIds = new Set(sections.filter(section => section.collapsed === true).map(section => section.id));
      savedViews = Array.isArray(data.savedViews) ? data.savedViews : [];
      invalidate();
    },
    restoreItemVisibility,
    hasSection: id => sections.some(section => section.id === id),
    hasFixedSections: () => sections.some(section => section.box),
    sectionBox: id => sectionById(id)?.box,
    presentSection(id) {
      markers.get(presentedSection)?.classList.remove('slide-content');
      presentedSection = id;
      markers.get(id)?.classList.add('slide-content');
    },
    sectionLocked: id => Boolean(id && sectionById(id)?.locked),
    setSectionLocked: (id, locked) => updateSection(id, { locked: locked || undefined }),
    updateBox: (id, box) => updateSection(id, { box }),
    createSection, copySections, editName, openSectionColor, assignPosition, refreshMembers, selectSection, removeSection, detachSections, setCollapsed,
    sectionDisplayBox, sectionExpandedBox, sectionSelectionBoxes, collapsedBoxes, previewSectionMove, showDropTarget,
    isCollapsed: id => collapsedIds.has(id),
    cameraForSave: () => isolation?.camera || view,
    invalidate, members, exitIsolation, toggleIsolation,
  };
}
