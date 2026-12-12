const documentTextLimit = 256 * 1024;
const documentTextChunkSize = 64 * 1024;
const documentTextBlockLines = 96;
const documentPreviewJobs = [];
const documentPreviewTasks = new WeakMap();
const documentPageCache = new Map();
const documentPagesInFlight = new Map();
const documentPageCacheLimit = 12 * 1024 * 1024;
const documentPageCacheEntries = 24;
const documentTools = {
  calibre: 'https://calibre-ebook.com/download',
  DjVuLibre: 'https://djvu.sourceforge.net/',
  LibreOffice: 'https://www.libreoffice.org/download/download-libreoffice/',
  MuPDF: 'https://mupdf.com/releases',
};
let documentPageCacheSize = 0;
let documentPreviewObserver;
let documentPreviewActive = 0;

function resetDocumentPreviews() {
  for (const job of documentPreviewJobs.splice(0)) job.resolve();
  documentPageCache.clear();
  documentPagesInFlight.clear();
  documentPageCacheSize = 0;
}

function documentPreviewKind(name) {
  if (/\.(pdf|tiff?|cbz|cbr|djvu?|o?xps|docx|odt|pptx|odp)$/i.test(name)) return 'pages';
  if (/\.(epub|mobi|azw3)$/i.test(name)) return 'book';
  if (/\.(csv|tsv)$/i.test(name)) return 'table';
  if (/\.(txt|md|markdown|json|js|ts|rs|py|css|html|toml|yaml|yml|xml)$/i.test(name)) return 'text';
  return '';
}

function isPagedDocument(name) {
  return ['pages', 'book'].includes(documentPreviewKind(name));
}

function documentCardHeight(name) {
  const kind = documentPreviewKind(name);
  return kind === 'book' ? 360 : kind === 'pages' ? 270 : kind ? 210 : 126;
}

function readDocumentPage(read, item, index) {
  const key = JSON.stringify([item.path, item.documentVersion, index]);
  const previous = documentPageCache.get(key);
  if (previous) {
    documentPageCache.delete(key);
    documentPageCache.set(key, previous);
    return previous.page;
  }
  const inFlight = documentPagesInFlight.get(key);
  if (inFlight) return inFlight;
  const epoch = frameJobs.epoch;
  const request = read(item.path, index).then(page => {
    if (frameJobs.epoch !== epoch) return page;
    const cost = 2 * ((page?.image?.length || 0) + (page?.html?.length || 0) + (page?.coverImage?.length || 0) +
      (page?.bodyAttributes?.length || 0) + (page?.chapters?.reduce((sum, title) => sum + title.length, 0) || 0));
    if (cost > 0 && cost <= documentPageCacheLimit) {
      while (documentPageCache.size >= documentPageCacheEntries || cost + documentPageCacheSize > documentPageCacheLimit) {
        const oldest = documentPageCache.keys().next().value;
        documentPageCacheSize -= documentPageCache.get(oldest).cost;
        documentPageCache.delete(oldest);
      }
      documentPageCache.set(key, { page, cost });
      documentPageCacheSize += cost;
    }
    return page;
  }).finally(() => { if (documentPagesInFlight.get(key) === request) documentPagesInFlight.delete(key); });
  documentPagesInFlight.set(key, request);
  return request;
}

function drainDocumentPreviews() {
  while (documentPreviewActive < 2 && documentPreviewJobs.length) {
    const job = documentPreviewJobs.shift();
    documentPreviewActive++;
    frameJobs.run(job.run, job.priority ? 0 : 1).then(job.resolve, job.reject).finally(() => {
      documentPreviewActive--;
      drainDocumentPreviews();
    });
  }
}

function queueDocumentPreview(run, priority = false) {
  return new Promise((resolve, reject) => {
    const job = { run, resolve, reject, priority };
    if (priority) documentPreviewJobs.unshift(job);
    else documentPreviewJobs.push(job);
    drainDocumentPreviews();
  });
}

function observeDocumentPreview(board, node, load, onVisibility) {
  documentPreviewObserver ||= new IntersectionObserver(entries => {
    for (const entry of entries) {
      const task = documentPreviewTasks.get(entry.target);
      if (!task) continue;
      task.visible = entry.isIntersecting && !entry.target.hidden;
      task.onVisibility?.(task.visible);
      if (!task.visible) task.loaded = false;
      if (!task.visible || task.pending || task.loaded) continue;
      task.pending = true;
      void queueDocumentPreview(async () => {
        try {
          if (!task.visible || !entry.target.isConnected || entry.target.hidden) return;
          if (!task.onVisibility) documentPreviewObserver.unobserve(entry.target);
          await task.load();
          task.loaded = task.visible;
        } finally {
          task.pending = false;
        }
      });
    }
  }, { root: board, rootMargin: '80px' });
  const task = { load, onVisibility, visible: false, pending: false, loaded: false };
  documentPreviewTasks.set(node, task);
  documentPreviewObserver.observe(node);
  return () => {
    task.visible = false;
    documentPreviewTasks.delete(node);
    documentPreviewObserver.unobserve(node);
  };
}

function documentTextEncoding(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  const pairs = Math.min(Math.floor(bytes.length / 2), 2048);
  let evenZero = 0;
  let oddZero = 0;
  for (let index = 0; index < pairs * 2; index += 2) {
    evenZero += Number(bytes[index] === 0);
    oddZero += Number(bytes[index + 1] === 0);
  }
  if (pairs >= 2) {
    if (oddZero >= Math.max(2, pairs / 4) && evenZero <= oddZero / 8) return 'utf-16le';
    if (evenZero >= Math.max(2, pairs / 4) && oddZero <= evenZero / 8) return 'utf-16be';
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true });
    return 'utf-8';
  } catch {
    return 'windows-1252';
  }
}

async function* readDocumentBody(body) {
  const reader = body.getReader();
  const buffer = new Uint8Array(documentTextChunkSize);
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      let start = 0;
      while (start < value.length) {
        const take = Math.min(value.length - start, buffer.length - length);
        buffer.set(value.subarray(start, start + take), length);
        length += take;
        start += take;
        if (length === buffer.length) {
          yield { bytes: buffer, done: false };
          length = 0;
        }
      }
    }
    yield { bytes: buffer.subarray(0, length), done: true };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

async function* readDocumentRanges(src, knownLength, signal) {
  if (knownLength === 0) return;
  let offset = 0;
  let total;
  for (;;) {
    const response = await fetch(src, {
      headers: { Range: `bytes=${offset}-${offset + documentTextChunkSize - 1}` }, signal,
    });
    if (response.status === 200 && offset === 0 && response.body) {
      yield* readDocumentBody(response.body);
      return;
    }
    if (response.status !== 206) {
      if (offset && response.status === 416 && (total ?? knownLength) === undefined) return;
      throw new Error('Could not read the document.');
    }
    const range = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('Content-Range') || '');
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (!bytes.length || bytes.length > documentTextChunkSize) throw new Error('Invalid text preview range.');
    if (range) {
      const length = Number(range[3]);
      if (Number(range[1]) !== offset || Number(range[2]) !== offset + bytes.length - 1 ||
          !Number.isSafeInteger(length) || offset + bytes.length > length || (total !== undefined && total !== length)) {
        throw new Error('The document changed while it was being read.');
      }
      total = length;
    }
    offset += bytes.length;
    const length = total ?? knownLength;
    const done = length === undefined ? bytes.length < documentTextChunkSize : offset >= length;
    yield { bytes, done };
    if (done) return;
  }
}

async function* readDocumentTextChunks(src, size, signal) {
  let decoder;
  for await (const { bytes, done } of readDocumentRanges(src, size, signal)) {
    decoder ??= new TextDecoder(documentTextEncoding(bytes));
    yield { text: decoder.decode(bytes, { stream: !done }), done };
    if (done) return;
  }
  if (decoder) yield { text: decoder.decode(), done: true };
}

async function readDocumentExcerpt(src, signal) {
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
  const data = bytes.subarray(0, size);
  return { text: new TextDecoder(documentTextEncoding(data)).decode(data, { stream: truncated }), truncated };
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

function mountPagedDocument(item, viewport, status, options, book, contents) {
  const { documentPage, ebookChapter, fileThumbnail, openWebsite, setIcon, onCoverSize, onFirstPage } = options;
  let current = 0;
  let count = 1;
  let busy = false;
  let image;
  let reader;
  let disposeReader;
  let chapterMode = false;
  let visible = false;
  const chapterScroll = new Map();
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

  function unit() { return chapterMode ? 'chapter' : 'page'; }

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
      if (!book) onCoverSize?.(item, cached.naturalWidth, cached.naturalHeight);
    }, { once: true });
  }

  function updateNavigation() {
    const label = unit();
    const pageLabel = `${chapterMode ? 'Chapter' : 'Page'} ${current + 1} of ${count}`;
    pageButton.textContent = `${current + 1} / ${count}`;
    pageControl.style.setProperty('--pdf-page-digits', String(count).length);
    pageButton.title = `Go to ${label}`;
    pageButton.setAttribute('aria-label', `${pageButton.title}. ${pageLabel}`);
    pageButton.setAttribute('aria-disabled', String(busy));
    if (pageAnnouncement.textContent !== pageLabel) pageAnnouncement.textContent = pageLabel;
    back.title = `Previous ${label}`;
    next.title = `Next ${label}`;
    back.setAttribute('aria-label', back.title);
    next.setAttribute('aria-label', next.title);
    back.setAttribute('aria-disabled', String(busy || current <= 0));
    next.setAttribute('aria-disabled', String(busy || current + 1 >= count));
    nav.setAttribute('aria-label', `${chapterMode ? 'Chapter' : 'Page'} navigation`);
    if (contents) {
      contents.disabled = busy;
      contents.value = String(current);
    }
    nav.hidden = count < 2;
  }

  function clearReader() {
    if (reader && chapterMode) {
      const position = reader.contentDocument?.scrollingElement?.scrollTop;
      if (position !== undefined) chapterScroll.set(current, position);
    }
    disposeReader?.();
    reader?.remove();
    reader = disposeReader = undefined;
  }

  function presentChapter(page, index) {
    const frame = document.createElement('iframe');
    const fixed = page.fixedLayout === true;
    frame.className = 'document-book-reader';
    frame.title = `${item.name}, ${fixed ? 'page' : 'chapter'} ${index + 1}`;
    frame.setAttribute('sandbox', 'allow-same-origin');
    frame.tabIndex = -1;
    const frameStyle = fixed
      ? 'html,body{margin:0;width:100%;height:100%;overflow:hidden}body{position:relative}'
      : `html{scrollbar-width:none;overscroll-behavior:contain}
         body{box-sizing:border-box;max-width:42rem;margin:0 auto;padding:3.25rem 1.25rem;font:16px/1.55 Georgia,serif;overflow-wrap:anywhere}
         img{max-width:100%;height:auto}pre{white-space:pre-wrap}
         @media(max-width:10rem),(max-height:9rem){body{padding:1rem .65rem;font-size:14px}h1{font-size:1.25em;margin-block:.35em .7em}}`;
    frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><style>html{background:#f8f7f3;color:#242329}${frameStyle}</style></head><body${page.bodyAttributes || ''}>${page.html}</body></html>`;
    frame.addEventListener('load', () => {
      if (frame !== reader) return;
      const scrolling = frame.contentDocument?.scrollingElement;
      if (scrolling && !fixed) scrolling.scrollTop = chapterScroll.get(index) || 0;
    }, { once: true });
    clearReader();
    reader = frame;
    image?.remove();
    image = undefined;
    chapterMode = !fixed;
    viewport.classList.toggle('document-scroll', !fixed);
    viewport.tabIndex = fixed ? -1 : 0;
    viewport.prepend(frame);
    if (fixed) {
      const width = page.width > 0 ? page.width : 720;
      const height = page.height > 0 ? page.height : 1024;
      const fit = () => {
        const scale = Math.min(viewport.clientWidth / width, viewport.clientHeight / height);
        frame.style.transform = `translate(-50%, -50%) scale(${scale})`;
      };
      frame.classList.add('document-book-fixed');
      frame.style.width = `${width}px`;
      frame.style.height = `${height}px`;
      const observer = new ResizeObserver(fit);
      observer.observe(viewport);
      fit();
      disposeReader = () => observer.disconnect();
      if (index === 0) onCoverSize?.(item, width, height);
    }
    if (!contents.options.length && Array.isArray(page.chapters)) {
      page.chapters.forEach((label, chapterIndex) => {
        contents.add(new Option(label || `Chapter ${chapterIndex + 1}`, String(chapterIndex)));
      });
    }
    contents.parentElement.hidden = fixed || contents.options.length < 2;
    if (index === 0 && page.coverImage) {
      const cover = setImage(page.coverImage, 0);
      void cover.decode().then(() => onFirstPage?.(item, cover)).catch(() => {});
    }
  }

  async function showPage(index) {
    busy = true;
    updateNavigation();
    viewport.setAttribute('aria-busy', 'true');
    try {
      const read = book ? ebookChapter : documentPage;
      if (!read) throw new Error('Preview unavailable');
      const page = await readDocumentPage(read, item, index);
      if (!item.node.isConnected) return;
      const total = book ? page?.chapterCount : page?.pageCount;
      if (!Number.isSafeInteger(total) || total <= index) throw new Error('Preview unavailable');
      if (book && typeof page.html === 'string') {
        if (visible) presentChapter(page, index);
      } else {
        if (!page.image) throw new Error('Preview unavailable');
        const candidate = setImage(page.image, index);
        await candidate.decode();
        if (!item.node.isConnected) return;
        if (image) image.replaceWith(candidate);
        else viewport.prepend(candidate);
        image = candidate;
        if (index === 0) {
          onCoverSize?.(item, page.width || candidate.naturalWidth, page.height || candidate.naturalHeight);
          onFirstPage?.(item, candidate);
        }
      }
      count = total;
      current = index;
      status.hidden = placeholder.hidden = true;
    } catch (error) {
      if (!item.node.isConnected) return;
      if (!image && index === 0 && fileThumbnail && item.canPreviewFile) {
        const source = await fileThumbnail(item.path).catch(() => null);
        if (!item.node.isConnected) return;
        if (source) {
          const candidate = setImage(source, 0);
          await candidate.decode().catch(() => {});
          if (item.node.isConnected && candidate.naturalWidth) {
            viewport.prepend(candidate);
            image = candidate;
            placeholder.hidden = true;
            onCoverSize?.(item, candidate.naturalWidth, candidate.naturalHeight);
            onFirstPage?.(item, candidate);
          }
        }
      }
      const reason = String(error?.message || error);
      const pdfError = /^(Password-protected PDF|Unsupported PDF encryption|This PDF could not be opened)/.test(reason);
      if (!image || index !== 0 || pdfError || !/\.pdf$/i.test(item.name)) {
        status.textContent = pdfError || /^(Install |This (?:EPUB|book|document) |Protected )/i.test(reason)
          ? reason : index === 0 ? 'Preview unavailable' : `This ${unit()} could not be opened`;
        const tool = Object.keys(documentTools).find(name => reason.startsWith(`Install ${name}`));
        if (tool && openWebsite) {
          const link = document.createElement('button');
          link.type = 'button';
          link.className = 'ui-btn ui-btn--sm ui-btn--ghost document-get-tool';
          link.textContent = `Get ${tool}`;
          link.title = reason;
          link.addEventListener('click', () => openWebsite(documentTools[tool]));
          status.replaceChildren(link);
        }
        status.title = status.textContent;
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
    pageField.setAttribute('aria-label', `${chapterMode ? 'Chapter' : 'Page'} number, 1 to ${count}`);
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
      pageField.setCustomValidity(`Enter a ${unit()} from 1 to ${count}.`);
      pageField.reportValidity();
      return;
    }
    closePageField(true);
    navigate(page - 1);
  });
  back.addEventListener('click', () => navigate(current - 1));
  next.addEventListener('click', () => navigate(current + 1));
  contents?.addEventListener('change', () => navigate(Number(contents.value)));
  viewport.addEventListener('wheel', event => {
    if (!chapterMode || event.ctrlKey || event.metaKey || nav.contains(event.target)) return;
    const scrolling = reader?.contentDocument?.scrollingElement;
    if (!scrolling) return;
    event.preventDefault();
    scrolling.scrollTop += event.deltaY * (event.deltaMode ? 16 : 1);
  }, { passive: false });
  viewport.addEventListener('keydown', event => {
    if (!chapterMode || event.target !== viewport || event.ctrlKey || event.metaKey || event.altKey) return;
    const scrolling = reader?.contentDocument?.scrollingElement;
    if (!scrolling) return;
    const distance = { ArrowUp: -40, ArrowDown: 40, PageUp: -viewport.clientHeight, PageDown: viewport.clientHeight, ' ': (event.shiftKey ? -1 : 1) * viewport.clientHeight }[event.key];
    if (distance === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    scrolling.scrollTop += distance;
  });
  nav.addEventListener('keydown', event => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    navigate(current + (event.key === 'ArrowLeft' ? -1 : 1));
  });
  return {
    load: () => busy ? undefined : showPage(current),
    onVisibility: book ? inView => {
      visible = inView;
      if (!inView) clearReader();
    } : undefined,
    dispose: clearReader,
  };
}

function mountScrollableText(item, viewport, status, signal) {
  const body = document.createElement('div');
  body.className = 'document-text-body';
  viewport.prepend(body);
  const chunks = readDocumentTextChunks(item.src, item.size, signal);
  let block;
  let lineCount = 0;
  let trailingReturn = false;
  let started = false;
  let pending = false;
  let finished = false;

  function appendBlock(text, count) {
    if (!text) return;
    if (!block) {
      block = document.createElement('pre');
      body.append(block);
    }
    block.append(text);
    block.style.setProperty('--document-block-lines', Math.max(1, count));
  }

  function appendText(text, done) {
    if (trailingReturn) text = '\r' + text;
    trailingReturn = !done && text.endsWith('\r');
    if (trailingReturn) text = text.slice(0, -1);
    text = text.replace(/\r\n?/g, '\n');
    let start = 0;
    for (let newline = text.indexOf('\n'); newline !== -1; newline = text.indexOf('\n', newline + 1)) {
      if (++lineCount !== documentTextBlockLines) continue;
      appendBlock(text.slice(start, newline + 1), lineCount);
      start = newline + 1;
      block = undefined;
      lineCount = 0;
    }
    appendBlock(text.slice(start), lineCount + 1);
  }

  function checkScroll() {
    if (!started || pending || finished || !item.node.isConnected || signal.aborted ||
        !viewport.clientHeight || viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight > 120) return;
    pending = true;
    void queueDocumentPreview(load, true);
  }

  async function load() {
    try {
      if (!item.node.isConnected || signal.aborted) return;
      status.textContent = started ? 'Loading more…' : 'Loading preview…';
      status.hidden = false;
      const { value, done } = await chunks.next();
      if (!item.node.isConnected || signal.aborted) return;
      finished = done || value.done;
      appendText(value?.text || '', finished);
      if (finished) void chunks.return().catch(() => {});
      started = true;
      status.hidden = body.hasChildNodes() || !finished;
      if (!status.hidden) status.textContent = 'Empty file';
    } catch (error) {
      if (signal.aborted) return;
      finished = true;
      status.textContent = error.message === 'The document changed while it was being read.' ? error.message :
        started ? 'Could not load the rest of this file' : 'Preview unavailable';
      status.hidden = false;
    } finally {
      pending = false;
      checkScroll();
    }
  }

  viewport.addEventListener('scroll', checkScroll, { passive: true });
  const resize = new ResizeObserver(checkScroll);
  resize.observe(viewport);
  return {
    load,
    dispose: () => {
      resize.disconnect();
      void chunks.return().catch(() => {});
    },
  };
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
  if (kind !== 'table') return mountScrollableText(item, viewport, status, signal);
  async function loadTable() {
    try {
      const { text, truncated } = await readDocumentExcerpt(item.src, signal);
      if (!item.node.isConnected) return;
      if (!text.length) {
        status.textContent = 'Empty file';
        return;
      }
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
      status.textContent = 'Preview excerpt';
      status.hidden = !(truncated || preview.truncated);
    } catch {
      if (signal.aborted) return;
      status.textContent = 'Preview unavailable';
    }
  }
  return { load: loadTable };
}

function mountDocumentPreview(item, openButton, options) {
  const kind = documentPreviewKind(item.name);
  if (!kind) return false;
  const paged = isPagedDocument(item.name);
  const book = kind === 'book';
  if (!paged) item.media.classList.add('document-card');
  openButton.className = 'ui-btn ui-btn--icon ui-btn--ghost ui-btn--sm document-open';
  openButton.type = 'button';
  openButton.setAttribute('aria-label', openButton.title);
  options.setIcon(openButton, 'open-link');
  let contents;
  if (paged) {
    const heading = document.createElement('div');
    heading.className = 'pdf-card-heading';
    const name = document.createElement('span');
    name.className = 'ui-badge pdf-card-name';
    const filename = document.createElement('span');
    filename.textContent = name.title = item.name;
    name.append(filename);
    const actions = document.createElement('div');
    actions.className = 'document-heading-actions';
    if (book) {
      const toggle = document.createElement('label');
      toggle.className = 'ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost document-contents-toggle';
      toggle.hidden = true;
      contents = document.createElement('select');
      contents.className = 'document-contents';
      contents.setAttribute('aria-label', 'Table of contents');
      contents.title = 'Table of contents';
      const icon = document.createElement('i');
      options.setIcon(icon, 'table-of-contents');
      toggle.append(icon, contents);
      actions.append(toggle);
    }
    actions.append(openButton);
    heading.append(name, actions);
    item.media.append(heading);
  }

  const viewport = document.createElement('div');
  viewport.className = `document-viewport document-${paged ? 'pdf' : kind}`;
  if (book) viewport.setAttribute('aria-label', `${item.name} preview`);
  const status = document.createElement('p');
  status.className = 'ui-muted ui-small document-status';
  status.setAttribute('role', 'status');
  status.textContent = 'Loading preview…';
  viewport.append(status);
  item.media.append(viewport);

  const controller = new AbortController();
  const preview = paged ? mountPagedDocument(item, viewport, status, options, book, contents) :
    mountTextDocument(item, viewport, status, kind, controller.signal);
  const stopObserving = observeDocumentPreview(options.board, item.node, preview.load, preview.onVisibility);
  item.disposeMedia = () => {
    controller.abort();
    preview.dispose?.();
    stopObserving();
  };
  return true;
}
