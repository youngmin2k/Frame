const documentTextLimit = 256 * 1024;
const documentPreviewJobs = [];
const documentPreviewTasks = new WeakMap();
let documentPreviewObserver;
let documentPreviewActive = 0;

function documentPreviewKind(name) {
  if (/\.pdf$/i.test(name)) return 'pdf';
  if (/\.(csv|tsv)$/i.test(name)) return 'table';
  if (/\.(txt|md|markdown|json|js|ts|rs|py|css|html|toml|yaml|yml|xml)$/i.test(name)) return 'text';
  return '';
}

function documentCardHeight(name) {
  const kind = documentPreviewKind(name);
  return kind === 'pdf' ? 270 : kind ? 210 : 126;
}

function drainDocumentPreviews() {
  while (documentPreviewActive < 2 && documentPreviewJobs.length) {
    const job = documentPreviewJobs.shift();
    documentPreviewActive++;
    Promise.resolve().then(job.run).then(job.resolve, job.reject).finally(() => {
      documentPreviewActive--;
      drainDocumentPreviews();
    });
  }
}

function queueDocumentPreview(run, priority = false) {
  return new Promise((resolve, reject) => {
    const job = { run, resolve, reject };
    if (priority) documentPreviewJobs.unshift(job);
    else documentPreviewJobs.push(job);
    drainDocumentPreviews();
  });
}

function observeDocumentPreview(board, node, load) {
  documentPreviewObserver ||= new IntersectionObserver(entries => {
    for (const entry of entries) {
      const task = documentPreviewTasks.get(entry.target);
      if (!task) continue;
      task.visible = entry.isIntersecting;
      if (!task.visible || task.pending) continue;
      task.pending = true;
      void queueDocumentPreview(() => {
        task.pending = false;
        if (!task.visible || !entry.target.isConnected || entry.target.hidden) return;
        documentPreviewObserver.unobserve(entry.target);
        return task.load();
      });
    }
  }, { root: board });
  const task = { load, visible: false, pending: false };
  documentPreviewTasks.set(node, task);
  documentPreviewObserver.observe(node);
  return () => {
    task.visible = false;
    documentPreviewTasks.delete(node);
    documentPreviewObserver.unobserve(node);
  };
}

async function readDocumentText(src, signal) {
  const response = await fetch(src, {
    headers: { Range: `bytes=0-${documentTextLimit}` }, signal,
  });
  if (!response.ok || !response.body) throw new Error('Could not read the document.');
  const reader = response.body.getReader();
  const bytes = new Uint8Array(documentTextLimit);
  let size = 0;
  let truncated = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      const take = Math.min(value.length, bytes.length - size);
      bytes.set(value.subarray(0, take), size);
      size += take;
      if (take < value.length) {
        truncated = true;
        break;
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' :
    bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  const data = bytes.subarray(0, size);
  try {
    const text = new TextDecoder(encoding, { fatal: true }).decode(data, { stream: truncated });
    return { text, truncated };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(data), truncated };
  }
}

function parseDocumentTable(text, separator, maxRows = 120, maxColumns = 24) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  let truncated = false;
  let rowStart = 0;
  const pushField = () => {
    if (row.length < maxColumns) row.push(field);
    else truncated = true;
    field = '';
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        field += char;
        index++;
      } else if (char === '"') quoted = false;
      else field += char;
    } else if (char === '"' && !field.length) quoted = true;
    else if (char === separator) pushField();
    else if (char === '\n' || char === '\r') {
      pushField();
      rows.push(row);
      row = [];
      if (char === '\r' && text[index + 1] === '\n') index++;
      rowStart = index + 1;
      if (rows.length >= maxRows) return { rows, truncated: truncated || index + 1 < text.length };
    } else field += char;
  }
  if (rowStart < text.length) {
    pushField();
    rows.push(row);
  }
  return { rows, truncated };
}

function documentIconButton(setIcon, icon, label) {
  const button = document.createElement('button');
  button.className = 'ui-btn ui-btn--icon ui-btn--ghost ui-btn--sm';
  button.type = 'button';
  button.setAttribute('aria-label', label);
  button.title = label;
  setIcon(button, icon);
  return button;
}

function mountPdfDocument(item, viewport, status, { pdfPage, setIcon, onCoverSize, onFirstPage }) {
  let current = 0;
  let count = 1;
  let busy = false;
  let image;
  const placeholder = document.createElement('i');
  placeholder.className = 'ui-icon-tile pdf-cover-placeholder';
  placeholder.setAttribute('aria-hidden', 'true');
  setIcon(placeholder, 'pdf-cover');
  placeholder.firstElementChild.classList.add('ui-icon--lg');
  viewport.prepend(placeholder);
  const nav = document.createElement('div');
  nav.className = 'ui-pagination document-pages';
  nav.hidden = true;
  nav.setAttribute('role', 'group');
  nav.setAttribute('aria-label', 'PDF page navigation');
  const back = documentIconButton(setIcon, 'chevron-left', 'Previous page');
  const next = documentIconButton(setIcon, 'chevron-right', 'Next page');
  const pageControl = document.createElement('div');
  pageControl.className = 'document-page-number';
  const pageButton = document.createElement('button');
  pageButton.className = 'ui-btn ui-btn--ghost ui-btn--sm timecode';
  pageButton.type = 'button';
  pageButton.title = 'Go to page';
  const pageField = document.createElement('input');
  pageField.className = 'ui-input ui-input--sm timecode document-page-field';
  pageField.inputMode = 'numeric';
  pageField.autocomplete = 'off';
  pageField.hidden = true;
  const pageAnnouncement = document.createElement('output');
  pageAnnouncement.className = 'ui-sr-only';
  pageControl.append(pageButton, pageField, pageAnnouncement);
  nav.append(back, pageControl, next);
  viewport.append(nav);

  function setImage(source, index) {
    const candidate = new Image();
    candidate.className = 'document-pdf-page';
    candidate.alt = `${item.name}, page ${index + 1}`;
    candidate.draggable = false;
    candidate.src = source;
    return candidate;
  }

  if (item.offlinePreview) {
    const cached = setImage(item.offlinePreview, 0);
    cached.addEventListener('load', () => {
      if (image || !item.node.isConnected) return;
      viewport.prepend(cached);
      image = cached;
      status.hidden = placeholder.hidden = true;
      onCoverSize?.(item, cached.naturalWidth, cached.naturalHeight);
    }, { once: true });
  }

  function updateNavigation() {
    const pageLabel = `Page ${current + 1} of ${count}`;
    pageButton.textContent = `${current + 1} / ${count}`;
    pageControl.style.setProperty('--pdf-page-digits', String(count).length);
    pageButton.setAttribute('aria-label', `Go to page. ${pageLabel}`);
    pageButton.setAttribute('aria-disabled', String(busy));
    if (pageAnnouncement.textContent !== pageLabel) pageAnnouncement.textContent = pageLabel;
    back.setAttribute('aria-disabled', String(busy || current <= 0));
    next.setAttribute('aria-disabled', String(busy || current + 1 >= count));
    nav.hidden = count < 2;
  }

  async function showPage(index) {
    busy = true;
    updateNavigation();
    viewport.setAttribute('aria-busy', 'true');
    try {
      const page = await pdfPage?.(item.path, index);
      if (!item.node.isConnected) return;
      if (!page?.image || !Number.isSafeInteger(page.pageCount) || page.pageCount <= index) {
        throw new Error('PDF preview unavailable.');
      }
      const candidate = setImage(page.image, index);
      await candidate.decode();
      if (!item.node.isConnected) return;
      if (image) image.replaceWith(candidate);
      else viewport.prepend(candidate);
      image = candidate;
      count = page.pageCount;
      current = index;
      status.hidden = placeholder.hidden = true;
      if (index === 0) {
        onCoverSize?.(item, candidate.naturalWidth, candidate.naturalHeight);
        onFirstPage?.(item, candidate);
      }
    } catch {
      if (!image || index !== 0) {
        status.textContent = index === 0 ? 'Preview unavailable' : 'This page could not be opened';
        status.hidden = false;
      }
    } finally {
      busy = false;
      viewport.removeAttribute('aria-busy');
      updateNavigation();
    }
  }

  function navigate(index) {
    if (busy || index === current || index < 0 || index >= count) return;
    busy = true;
    updateNavigation();
    void queueDocumentPreview(() => item.node.isConnected && showPage(index), true);
  }
  function closePageField(restoreFocus) {
    pageButton.hidden = false;
    pageField.hidden = true;
    if (restoreFocus) pageButton.focus({ preventScroll: true });
  }

  pageButton.addEventListener('click', () => {
    if (busy) return;
    pageField.value = current + 1;
    pageField.setAttribute('aria-label', `Page number, 1 to ${count}`);
    pageField.removeAttribute('aria-invalid');
    pageField.setCustomValidity('');
    pageField.hidden = false;
    pageButton.hidden = true;
    pageField.focus({ preventScroll: true });
    pageField.select();
  });
  pageField.addEventListener('blur', () => closePageField(false));
  pageField.addEventListener('input', () => {
    pageField.removeAttribute('aria-invalid');
    pageField.setCustomValidity('');
  });
  pageField.addEventListener('keydown', event => {
    event.stopPropagation();
    if (event.isComposing || !['Enter', 'Escape'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Escape') {
      closePageField(true);
      return;
    }
    const value = pageField.value.trim();
    const page = Number(value);
    if (!/^\d+$/.test(value) || page < 1 || page > count) {
      pageField.setAttribute('aria-invalid', 'true');
      pageField.setCustomValidity(`Enter a page from 1 to ${count}.`);
      pageField.reportValidity();
      return;
    }
    closePageField(true);
    navigate(page - 1);
  });
  back.addEventListener('click', () => navigate(current - 1));
  next.addEventListener('click', () => navigate(current + 1));
  nav.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    navigate(current + (event.key === 'ArrowLeft' ? -1 : 1));
  });
  return () => showPage(0);
}

function mountTextDocument(item, viewport, status, kind, signal) {
  viewport.classList.add('document-scroll');
  viewport.tabIndex = 0;
  viewport.setAttribute('role', 'region');
  viewport.setAttribute('aria-label', `${item.name} preview`);
  viewport.addEventListener('keydown', event => {
    if (!event.ctrlKey && !event.altKey && !event.metaKey &&
      [' ', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'PageDown', 'PageUp', 'Home', 'End'].includes(event.key)) {
      event.stopPropagation();
    }
  });
  return async () => {
    try {
      const { text, truncated } = await readDocumentText(item.src, signal);
      if (!item.node.isConnected) return;
      if (!text.length) {
        status.textContent = 'Empty file';
        return;
      }
      let previewTruncated = truncated;
      if (kind === 'table') {
        const separator = /\.tsv$/i.test(item.name) ? '\t' : ',';
        const preview = parseDocumentTable(text, separator);
        const wrap = document.createElement('div');
        wrap.className = 'ui-table-wrap document-table-wrap';
        const table = document.createElement('table');
        table.className = 'ui-table';
        table.setAttribute('aria-label', item.name);
        const tableBody = table.createTBody();
        for (const row of preview.rows) {
          const tableRow = tableBody.insertRow();
          for (const cell of row) tableRow.insertCell().textContent = cell;
        }
        wrap.append(table);
        viewport.prepend(wrap);
        previewTruncated ||= preview.truncated;
      } else {
        const pre = document.createElement('pre');
        pre.textContent = text;
        viewport.prepend(pre);
      }
      status.textContent = 'Preview excerpt';
      status.hidden = !previewTruncated;
    } catch {
      if (signal.aborted) return;
      status.textContent = 'Preview unavailable';
    }
  };
}

function mountDocumentPreview(item, openButton, options) {
  const kind = documentPreviewKind(item.name);
  if (!kind) return false;
  if (kind !== 'pdf') item.media.classList.add('document-card');
  openButton.className = 'ui-btn ui-btn--icon ui-btn--ghost ui-btn--sm document-open';
  openButton.type = 'button';
  openButton.setAttribute('aria-label', 'Open file');
  openButton.title = 'Open file';
  options.setIcon(openButton, 'open-link');
  if (kind === 'pdf') {
    const heading = document.createElement('div');
    heading.className = 'pdf-card-heading';
    const name = document.createElement('span');
    name.className = 'ui-badge pdf-card-name';
    const filename = document.createElement('span');
    filename.textContent = name.title = item.name;
    name.append(filename);
    heading.append(name, openButton);
    item.media.append(heading);
  }

  const viewport = document.createElement('div');
  viewport.className = `document-viewport document-${kind}`;
  const status = document.createElement('p');
  status.className = 'ui-muted ui-small document-status';
  status.setAttribute('role', 'status');
  status.textContent = 'Loading preview…';
  viewport.append(status);
  item.media.append(viewport);

  const controller = new AbortController();
  const load = kind === 'pdf' ? mountPdfDocument(item, viewport, status, options) :
    mountTextDocument(item, viewport, status, kind, controller.signal);
  const stopObserving = observeDocumentPreview(options.board, item.node, load);
  item.disposeMedia = () => {
    controller.abort();
    stopObserving();
  };
  return true;
}
