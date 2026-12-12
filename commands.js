'use strict';

const commandAliases = {
  'media': 'import insert add files anh them tep',
  'link': 'paste url web them lien ket',
  'auto-layout': 'arrange pack normalize distribute sap xep',
  'fit': 'zoom all reset camera toan canh',
  'canvas-only': 'pure mode hide interface full screen an giao dien',
  'pin': 'always on top keep above ghim',
  'organize': 'sections groups',
  'saved-views': 'bookmarks camera goc nhin',
  'board-health': 'missing repair relink fix broken',
  'share-board': 'package portable embed offline download chia se',
  'versions': 'storage cache restore history khoi phuc',
  'open-library': 'search collection thu vien',
  'find': 'search tim kiem',
  'image-adjust': 'contrast brightness levels exposure',
  'image-crop': 'trim cat anh',
  'palette': 'extract colors swatches bang mau',
  'conserve-video': 'performance playback power memory',
  'video-snapshot': 'capture frame still screenshot',
  'isolate': 'focus solo',
  'lock-canvas': 'read only protect freeze khoa',
  'presentation': 'slideshow present trinh chieu',
};

function matchCommands(entries, query, recent) {
  const text = normalizeSearchText(query.trim()).replace(/\s*\+\s*/g, '+');
  const terms = text.split(/\s+/);
  return entries.map(entry => {
    const name = normalizeSearchText(entry.name);
    const searchable = [name, entry.action, commandAliases[entry.action], entry.key?.replace(/\s/g, '').toLowerCase()].join(' ');
    if (!terms.every(word => searchable.includes(word))) return null;
    const order = recent.indexOf(entry.action);
    const score = text ? name === text ? 0 : name.startsWith(text) ? 1 : name.includes(text) ? 2 : 3 :
      entry.reason ? 15 : order < 0 ? 10 : order;
    return { entry, score };
  }).filter(Boolean).sort((a, b) => a.score - b.score).map(row => row.entry);
}

function createCommandPalette(dialog, { commands, execute }) {
  const input = dialog.querySelector('input');
  const list = dialog.querySelector('[role=listbox]');
  const empty = dialog.querySelector('p');
  const key = 'frame.commands.recent';
  let recent = [], all, results, current;
  try {
    const stored = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(stored)) recent = stored.slice(0, 6);
  } catch {}

  function choose(index) {
    const entry = results[index];
    if (!entry || entry.reason) return;
    if (!entry.view) {
      recent = [entry.action, ...recent.filter(action => action !== entry.action)].slice(0, 6);
      try { localStorage.setItem(key, JSON.stringify(recent)); } catch {}
    }
    dialog.close();
    execute(entry);
  }

  function highlight(index) {
    list.children[current]?.setAttribute('aria-selected', 'false');
    current = index;
    const row = list.children[current];
    if (!row) { input.removeAttribute('aria-activedescendant'); return; }
    row.setAttribute('aria-selected', 'true');
    row.scrollIntoView({ block: 'nearest' });
    input.setAttribute('aria-activedescendant', row.id);
  }

  function render() {
    results = matchCommands(all, input.value, recent);
    list.replaceChildren(...results.map(({ name, key, reason, view }, index) => {
      const row = document.createElement('li');
      row.className = 'ui-menu-item';
      row.setAttribute('role', 'option');
      row.id = 'command-' + index;
      row.setAttribute('aria-disabled', String(Boolean(reason)));
      const label = document.createElement('span');
      label.className = 'ui-truncate ui-grow';
      label.textContent = name;
      row.append(label);
      if (reason || key || view) {
        const info = document.createElement(reason || !key ? 'span' : 'kbd');
        info.className = reason || !key ? 'ui-tiny ui-muted' : 'ui-kbd';
        info.textContent = reason || key || 'Saved view';
        row.append(info);
      }
      row.addEventListener('click', () => choose(index));
      return row;
    }));
    empty.hidden = Boolean(results.length);
    list.scrollTop = 0;
    highlight(0);
  }

  input.addEventListener('input', render);
  input.addEventListener('keydown', event => {
    if (event.isComposing || !['Enter','ArrowDown','ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Enter') { if (!event.repeat) choose(current); return; }
    if (results.length) highlight((current + (event.key === 'ArrowUp' ? -1 : 1) + results.length) % results.length);
  });
  dialog.addEventListener('close', () => { all = results = []; list.replaceChildren(); });
  return () => {
    all = commands();
    input.value = '';
    dialog.showModal();
    render();
    input.focus();
  };
}
