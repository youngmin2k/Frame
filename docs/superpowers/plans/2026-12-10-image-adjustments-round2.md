# Image Adjustments Round 2 — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add Hue, editable numeric values, a live luminance histogram, and copy/paste/preset workflows to Frame's Adjust image panel.

**Architecture:** Extend the existing ADJUST_DEFS/shaders with a YIQ hue rotation; replace slider readouts with inline number inputs; render a histogram from the panel preview canvas; store presets and a settings clipboard in localStorage and apply them through the existing adjustment/history machinery.

**Tech Stack:** Vanilla JS, WebGL2, Canvas 2D, Rust `serde_json`, Supply UI inputs/buttons.

**Spec:** `docs/superpowers/specs/2026-12-10-image-adjustments-round2-design.md`

## Global Constraints

- `hue` range −180…+180, step 1, default 0, omitted when zero; all existing keys unchanged.
- Originals never modified; hue is board metadata and appears in exports.
- One undo step per slider drag, numeric commit, paste, preset apply, or reset.
- Mixed values show an empty numeric field with `—` placeholder.
- Presets max 20, same-name replaces; settings clipboard key `frame.adjust.settings`; presets key `frame.adjust.presets`.
- English copy; no changelog/version changes; no release/tag.

---

### Task 1: Hue

**Files:**
- Modify: `image-adjust.js` (ADJUST_DEFS, fragment shader, uniform mapping)
- Modify: `src-tauri/src/scene.rs` (whitelist + test)
- Modify: `index.css` (hue track gradient)

- [ ] **Step 1: Extend the failing Rust test**

In `keeps_valid_adjustments_and_clamps_extremes`, add `"hue": 240` to the input and assert `parsed["hue"] == json!(180.0)`.

- [ ] **Step 2: Run it and confirm failure**

```powershell
$env:CARGO_HOME = "$env:LOCALAPPDATA\FrameBuild\cargo"; $env:RUSTUP_HOME = "$env:LOCALAPPDATA\FrameBuild\rustup"; $env:Path = "$env:CARGO_HOME\bin;$env:Path"; cargo test --manifest-path src-tauri/Cargo.toml keeps_valid_adjustments
```

- [ ] **Step 3: Whitelist hue with a ±180 clamp**

In `scene.rs` `adjustments()` add `("hue", 180.0),` after `("tint", 100.0),`.

- [ ] **Step 4: Green**

Run the same command. Expected: `1 passed`.

- [ ] **Step 5: Add the JS definition**

In `image-adjust.js` `ADJUST_DEFS`, after `tint` add:

```js
  { key: 'hue', label: 'Hue', min: -180, max: 180, step: 1, group: 'color' },
```

- [ ] **Step 6: Map hue to ±1 in the renderer**

In `renderAdjustedToCanvas`, replace:

```js
    gl.uniform1f(uniforms[key], key === 'exposure' ? raw : raw / 100);
```
with:
```js
    const scale = key === 'exposure' ? 1 : key === 'hue' ? 180 : 100;
    gl.uniform1f(uniforms[key], raw / scale);
```

- [ ] **Step 7: Add the shader uniform and rotation**

Add `uniform float uHue;` after `uniform float uVibrance;`. Before the saturation/vibrance block (right after the contrast line), insert:

```glsl
  float hueAngle = uHue * 3.14159265;
  float cosHue = cos(hueAngle);
  float sinHue = sin(hueAngle);
  float hueY = dot(color, vec3(0.299, 0.587, 0.114));
  float hueI = dot(color, vec3(0.596, -0.274, -0.322));
  float hueQ = dot(color, vec3(0.211, -0.523, 0.312));
  float rotatedI = hueI * cosHue - hueQ * sinHue;
  float rotatedQ = hueI * sinHue + hueQ * cosHue;
  color = vec3(
    hueY + 0.956 * rotatedI + 0.621 * rotatedQ,
    hueY - 0.272 * rotatedI - 0.647 * rotatedQ,
    hueY - 1.106 * rotatedI + 1.703 * rotatedQ
  );
```

- [ ] **Step 8: Hue gradient track**

In `index.css` after the vibrance track rules add:

```css
.adjust-row[data-adjust="hue"] .ui-range::-webkit-slider-runnable-track { background: linear-gradient(90deg, #ff5b5b, #ffd25b, #5bff7a, #5bd8ff, #7a5bff, #ff5bd8, #ff5b5b); }
.adjust-row[data-adjust="hue"] .ui-range::-moz-range-track { background: linear-gradient(90deg, #ff5b5b, #ffd25b, #5bff7a, #5bd8ff, #7a5bff, #ff5bd8, #ff5b5b); }
```

- [ ] **Step 9: Verify and commit**

```powershell
node --check image-adjust.js; if ($?) { npm.cmd run package }
```
In the app, Hue +180/−180 visibly rotates colours on canvas, preview and PNG export; 0 leaves pixels unchanged.
```powershell
git add image-adjust.js index.css src-tauri/src/scene.rs
git commit -m "Add a hue rotation adjustment"
```

---

### Task 2: Numeric inputs

**Files:**
- Modify: `renderer.js` (`buildAdjustSliders`, `syncAdjustValues`, helper)
- Modify: `index.css` (number field sizing)

- [ ] **Step 1: Replace the readout with a number field**

In `buildAdjustSliders`, replace the `output` creation with:

```js
      const valueField = document.createElement('input');
      valueField.type = 'number';
      valueField.className = 'ui-input ui-input--sm adjust-number';
      valueField.min = def.min;
      valueField.max = def.max;
      valueField.step = def.step;
      valueField.value = '0';
      valueField.setAttribute('aria-label', def.label + ' value');
      head.append(name, valueField);
```

Replace every `output.textContent = ...` usage in the builder/sync with `valueField.value = ...`:

- slider `input`: `valueField.value = adjustNumberText(def, value);`
- slider `dblclick`: `valueField.value = '0';`
- `syncAdjustValues`: mixed branch sets `valueField.value = ''; valueField.placeholder = '—';`, normal branch sets `valueField.value = adjustNumberText(def, first); valueField.placeholder = '';`

Add helper near `formatAdjustValue`:

```js
function adjustNumberText(def, value) {
  return def.key === 'exposure' ? String(Number(value.toFixed(2))) : String(Math.round(value));
}
```

- [ ] **Step 2: Commit typed values**

After the slider `dblclick` listener add:

```js
      valueField.addEventListener('keydown', event => {
        if (event.key === 'Enter') { event.preventDefault(); valueField.blur(); }
        if (event.key === 'Escape') { syncAdjustValues(); valueField.blur(); }
      });
      valueField.addEventListener('change', () => {
        const images = selectedImages();
        if (!images.length) return;
        const parsed = Number(valueField.value);
        if (!Number.isFinite(parsed)) { syncAdjustValues(); return; }
        const clamped = Math.min(def.max, Math.max(def.min, parsed));
        const rounded = Math.round(clamped / def.step) * def.step;
        const current = images[0].adjustments?.[def.key] || 0;
        if (Math.abs(rounded - current) < 0.0001) { syncAdjustValues(); return; }
        const before = historyState();
        row.removeAttribute('data-mixed');
        input.value = rounded;
        setAdjustFill(input, def, rounded);
        applyAdjustment(def.key, rounded);
        changed(before);
        syncAdjustValues();
      });
```

- [ ] **Step 3: Style the field**

In `index.css` after `.adjust-row .ui-range`:

```css
.adjust-number { inline-size: 4.6rem; padding-inline: var(--ui-space-2); text-align: end; font-variant-numeric: tabular-nums; }
```

- [ ] **Step 4: Verify and commit**

```powershell
node --check renderer.js; if ($?) { npm.cmd run package }
```
Type values: Enter commits and moves the slider/preview; out-of-range clamps to ±max; Escape reverts; mixed selection shows `—` and typing applies to all with one undo.
```powershell
git add renderer.js index.css
git commit -m "Edit image adjustments with numeric fields"
```

---

### Task 3: Histogram

**Files:**
- Modify: `index.html` (canvas under the preview)
- Modify: `index.css` (histogram strip)
- Modify: `renderer.js` (ref + render function + call)

- [ ] **Step 1: Add the canvas**

After the `.adjust-preview` div in the panel add:

```html
    <canvas class="adjust-histogram" id="adjust-histogram" aria-hidden="true"></canvas>
```

- [ ] **Step 2: Style it**

In `index.css` after `.adjust-preview-badge`:

```css
.adjust-histogram { display: block; inline-size: calc(100% - 2 * var(--ui-space-2)); block-size: 44px; margin: 0 var(--ui-space-2) var(--ui-space-2); color: var(--ui-fg-muted); }
```

- [ ] **Step 3: Render the histogram**

Add a ref near the panel refs: `const adjustHistogram = element('adjust-histogram');`

Add:

```js
function renderAdjustHistogram(output) {
  const canvas = adjustHistogram;
  const rect = canvas.getBoundingClientRect();
  const width = Math.max(1, Math.round(rect.width));
  const height = Math.max(1, Math.round(rect.height));
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const context = canvas.getContext('2d');
  context.clearRect(0, 0, width, height);
  let pixels;
  try {
    pixels = output.getContext('2d').getImageData(0, 0, output.width, output.height).data;
  } catch {
    return;
  }
  const bins = new Uint32Array(64);
  const stride = Math.max(1, Math.floor((output.width * output.height) / 20000));
  for (let index = 0; index < pixels.length; index += 4 * stride) {
    const luma = (0.2126 * pixels[index] + 0.7152 * pixels[index + 1] + 0.0722 * pixels[index + 2]) / 255;
    bins[Math.min(63, Math.floor(luma * 64))]++;
  }
  let maximum = 0;
  for (const count of bins) maximum = Math.max(maximum, count);
  maximum = maximum || 1;
  context.beginPath();
  context.moveTo(0, height);
  for (let index = 0; index < bins.length; index++) {
    const x = index / (bins.length - 1) * width;
    context.lineTo(x, height - bins[index] / maximum * height);
  }
  context.lineTo(width, height);
  context.closePath();
  context.fillStyle = getComputedStyle(canvas).color;
  context.globalAlpha = 0.55;
  context.fill();
  context.globalAlpha = 1;
}
```

At the end of `renderAdjustPreview`, after drawing the output, call `renderAdjustHistogram(output);`. In the early return where `!source`, clear the histogram:

```js
  if (!source) {
    adjustHistogram.getContext('2d').clearRect(0, 0, adjustHistogram.width, adjustHistogram.height);
    return;
  }
```

- [ ] **Step 4: Verify and commit**

```powershell
node --check renderer.js; if ($?) { npm.cmd run package }
```
The strip under the preview draws a histogram; Exposure/Contrast move it live; switching selection/Original updates it; the panel still fits at 520px.
```powershell
git add index.html index.css renderer.js
git commit -m "Show a live luminance histogram in the adjust panel"
```

---

### Task 4: Copy, paste and presets

**Files:**
- Modify: `index.html` (actions row + save form)
- Modify: `index.css` (actions row)
- Modify: `renderer.js` (clipboard/preset logic)
- Modify: `icons/controls.mjs` (paste icon)

- [ ] **Step 1: Add the paste icon**

Import `ClipboardPaste` from `lucide` and map `paste: ClipboardPaste,` in `controls`.

- [ ] **Step 2: Add the actions UI**

After `#adjust-histogram` (before `.adjust-panel-tools`) add:

```html
    <div class="adjust-actions-row">
      <select class="ui-input ui-input--sm" id="adjust-presets" aria-label="Presets"><option value="">Presets…</option></select>
      <button class="ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost" id="adjust-copy" type="button" aria-label="Copy adjustments" title="Copy adjustments"><i data-icon="copy"></i></button>
      <button class="ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost" id="adjust-paste" type="button" aria-label="Paste adjustments" title="Paste adjustments"><i data-icon="paste"></i></button>
      <button class="ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost" id="adjust-save-preset" type="button" aria-label="Save preset" title="Save preset"><i data-icon="plus"></i></button>
      <button class="ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost" id="adjust-delete-preset" type="button" aria-label="Delete preset" title="Delete preset" hidden><i data-icon="trash"></i></button>
    </div>
    <form class="adjust-actions-row" id="adjust-save-form" hidden>
      <input class="ui-input ui-input--sm" id="adjust-preset-name" maxlength="40" placeholder="Preset name" autocomplete="off" required>
      <button class="ui-btn ui-btn--sm ui-btn--primary" type="submit">Save</button>
      <button class="ui-btn ui-btn--sm ui-btn--ghost" id="adjust-preset-cancel" type="button">Cancel</button>
    </form>
```

- [ ] **Step 3: Style the row**

```css
.adjust-actions-row { display: flex; align-items: center; gap: var(--ui-space-1); padding: 0 var(--ui-space-2) var(--ui-space-2); }
.adjust-actions-row .ui-input { flex: 1; min-width: 0; }
```

- [ ] **Step 4: Implement clipboard and presets**

Add refs: `adjustPresets`, `adjustCopy`, `adjustPaste`, `adjustSavePreset`, `adjustDeletePreset`, `adjustSaveForm`, `adjustPresetName`, `adjustPresetCancel`.

Add constants and helpers near the panel logic:

```js
const ADJUST_PRESETS_KEY = 'frame.adjust.presets';
const ADJUST_CLIPBOARD_KEY = 'frame.adjust.settings';

function loadAdjustPresets() {
  try {
    const list = JSON.parse(localStorage.getItem(ADJUST_PRESETS_KEY) || '[]');
    return Array.isArray(list) ? list.filter(entry => entry && typeof entry.name === 'string').slice(0, 20) : [];
  } catch {
    return [];
  }
}

function storeAdjustPresets(list) {
  localStorage.setItem(ADJUST_PRESETS_KEY, JSON.stringify(list.slice(0, 20)));
}

function renderAdjustPresets(selected = '') {
  adjustPresets.replaceChildren(new Option('Presets…', ''));
  for (const preset of loadAdjustPresets()) adjustPresets.append(new Option(preset.name, preset.name));
  adjustPresets.value = selected;
  adjustDeletePreset.hidden = !selected;
}

function applyAdjustmentsToSelection(adjustments, message) {
  const images = selectedImages();
  if (!images.length) return;
  const before = historyState();
  for (const item of images) {
    item.adjustments = normalizeAdjustments(adjustments);
    syncAdjustLayer(item);
  }
  syncAdjustValues();
  scheduleAdjustPreview();
  changed(before);
  if (message) toast(message);
}
```

Wire:

```js
adjustCopy.addEventListener('click', () => {
  const images = selectedImages();
  if (!images.length) return;
  localStorage.setItem(ADJUST_CLIPBOARD_KEY, JSON.stringify(images[0].adjustments || null));
  toast('Adjustments copied');
});
adjustPaste.addEventListener('click', () => {
  if (!selectedImages().length) return;
  let adjustments = null;
  try { adjustments = JSON.parse(localStorage.getItem(ADJUST_CLIPBOARD_KEY) || 'null'); } catch {}
  if (!adjustments) { toast('No adjustments copied yet'); return; }
  applyAdjustmentsToSelection(adjustments, 'Adjustments pasted');
});
adjustPresets.addEventListener('change', () => {
  const name = adjustPresets.value;
  adjustDeletePreset.hidden = !name;
  if (!name) return;
  const preset = loadAdjustPresets().find(entry => entry.name === name);
  if (preset) applyAdjustmentsToSelection(preset.adjustments, `Preset “${name}” applied`);
});
adjustSavePreset.addEventListener('click', () => {
  const images = selectedImages();
  if (!images.length) return;
  if (!images[0].adjustments) { toast('Adjust the image first'); return; }
  adjustSaveForm.hidden = false;
  adjustPresetName.value = '';
  adjustPresetName.focus();
});
adjustPresetCancel.addEventListener('click', () => { adjustSaveForm.hidden = true; });
adjustSaveForm.addEventListener('submit', event => {
  event.preventDefault();
  const name = adjustPresetName.value.trim().slice(0, 40);
  const images = selectedImages();
  if (!name || !images.length || !images[0].adjustments) return;
  const list = loadAdjustPresets().filter(entry => entry.name !== name);
  list.unshift({ name, adjustments: JSON.parse(JSON.stringify(images[0].adjustments)) });
  storeAdjustPresets(list);
  renderAdjustPresets(name);
  adjustSaveForm.hidden = true;
  toast(`Preset “${name}” saved`);
});
adjustDeletePreset.addEventListener('click', () => {
  const name = adjustPresets.value;
  if (!name) return;
  storeAdjustPresets(loadAdjustPresets().filter(entry => entry.name !== name));
  renderAdjustPresets();
  toast(`Preset “${name}” deleted`);
});
renderAdjustPresets();
```

In `closeAdjustPanel`, also hide the save form: `adjustSaveForm.hidden = true;`.

- [ ] **Step 5: Verify and commit**

```powershell
node --check renderer.js; if ($?) { node --check icons/controls.mjs }; if ($?) { npm.cmd run package }
```
Copy adjustments from one image, select another and paste; save a preset, apply it to the same/different images, restart Frame and confirm presets persist; delete one; each action is one undo; multi-select applies to all.
```powershell
git add index.html index.css renderer.js icons/controls.mjs
git commit -m "Add adjustment clipboard and presets"
```

---

### Task 5: Final QA and push

**Files:** verification only; fix defects minimally.

- [ ] **Step 1: Full checks**

```powershell
node --check image-adjust.js; if ($?) { node --check renderer.js }; if ($?) { node --check icons/controls.mjs }; if ($?) { $env:CARGO_HOME = "$env:LOCALAPPDATA\FrameBuild\cargo"; $env:RUSTUP_HOME = "$env:LOCALAPPDATA\FrameBuild\rustup"; $env:Path = "$env:CARGO_HOME\bin;$env:Path"; cargo test --manifest-path src-tauri/Cargo.toml }; if ($?) { npm.cmd run package }
```

- [ ] **Step 2: Manual QA**

1. Hue ±180 rotates colours; export matches; 0 leaves pixels unchanged.
2. Numeric entry: commit/clamp/Escape/mixed `—`/multi-apply/one undo.
3. Histogram updates live with Exposure/Contrast and follows selection/Original.
4. Copy/paste across images; preset save/apply/delete; localStorage survives restart; 20-cap replaces same name; one undo each.
5. Existing clarity/sharpen/grayscale/canvas-only/520px behaviour intact.
6. Save/reload board keeps hue and other adjustments; grayscale still view-only.

- [ ] **Step 3: Push and open**

```powershell
git status --short; git push origin main
Get-Process Frame -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process -FilePath "D:\PersonalWorks\Frame\out\frame-2.9.34\Frame.exe"
```

## Self-review

- Spec coverage: hue (Task 1), numeric inputs (Task 2), histogram (Task 3), clipboard/presets (Task 4), QA (Task 5).
- Names consistent: `adjustNumberText`, `commitAdjustNumber` no — typed commit is inline; `renderAdjustHistogram`, `renderAdjustPresets`, `applyAdjustmentsToSelection`, storage keys.
- Fix in Task 4 Step 5 typo guard: use `if ($?)` consistently.
