# Image Blend Modes — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add persisted Photoshop-style blend modes to image references with an Eclipse-icon picker in the Adjust panel and matching selection export.

**Architecture:** A `blendMode` string on image items is validated in JS and Rust, rendered via `mix-blend-mode` on the item node, chosen from a popover built from a shared mode list, and baked into selection exports with `globalCompositeOperation`.

**Tech Stack:** Vanilla JS, Canvas 2D compositing, Rust `serde_json`, lucide `Eclipse` icon, Supply UI popup/menu classes.

**Spec:** `docs/superpowers/specs/2026-12-10-image-blend-modes-design.md`

## Global Constraints

- Modes: multiply, screen, overlay, soft-light, hard-light, darken, lighten, difference, luminosity. Normal/absent is omitted.
- Original files never modified; `blendMode` is board metadata.
- One undo step per mode change; multi-select sets all; mixed shows no tick.
- Overlays, selection frames and handles unblended.
- English copy; no changelog/version changes; no release.
- Selection export matches the canvas when blended; Export image/Copy image stay unblended.

---

### Task 1: Data model, rendering and persistence

**Files:**
- Modify: `image-adjust.js` (mode list + normalizer)
- Modify: `renderer.js` (`addItem`, `renderItem`, `referenceSnapshot`)
- Modify: `src-tauri/src/scene.rs` (whitelist + test)

- [ ] **Step 1: Failing Rust test**

Add to `scene.rs` tests:

```rust
#[test]
fn keeps_only_known_blend_modes() {
    assert_eq!(blend_mode(&json!("multiply")), Some("multiply"));
    assert_eq!(blend_mode(&json!("soft-light")), Some("soft-light"));
    assert_eq!(blend_mode(&json!("luminosity")), Some("luminosity"));
    assert_eq!(blend_mode(&json!("normal")), None);
    assert_eq!(blend_mode(&json!("bogus")), None);
    assert_eq!(blend_mode(&json!(3)), None);
}
```

- [ ] **Step 2: Run it and confirm failure**

```powershell
$env:CARGO_HOME = "$env:LOCALAPPDATA\FrameBuild\cargo"; $env:RUSTUP_HOME = "$env:LOCALAPPDATA\FrameBuild\rustup"; $env:Path = "$env:CARGO_HOME\bin;$env:Path"; cargo test --manifest-path src-tauri/Cargo.toml keeps_only_known_blend_modes
```

- [ ] **Step 3: Implement the Rust whitelist**

Add near `image_view`:

```rust
const BLEND_MODES: &[&str] = &[
    "multiply", "screen", "overlay", "soft-light", "hard-light",
    "darken", "lighten", "difference", "luminosity",
];

fn blend_mode(value: &Value) -> Option<&str> {
    value.as_str().filter(|mode| BLEND_MODES.contains(mode))
}
```

In `items()`, inside the `if result["type"] == "image" { ... }` block add:

```rust
if let Some(mode) = blend_mode(&entry["blendMode"]) {
    result["blendMode"] = json!(mode);
}
```

- [ ] **Step 4: Green**

Run the Step 2 command. Expected: `1 passed`.

- [ ] **Step 5: JS mode list and normalizer**

In `image-adjust.js` after `hasAdjustments`:

```js
const BLEND_MODES = [
  ['normal', 'Normal'], ['multiply', 'Multiply'], ['screen', 'Screen'], ['overlay', 'Overlay'],
  ['soft-light', 'Soft Light'], ['hard-light', 'Hard Light'], ['darken', 'Darken'], ['lighten', 'Lighten'],
  ['difference', 'Difference'], ['luminosity', 'Luminosity'],
];

function normalizeBlendMode(value) {
  return typeof value === 'string' && value !== 'normal' && BLEND_MODES.some(([mode]) => mode === value)
    ? value
    : undefined;
}
```

- [ ] **Step 6: Persist and render**

In `addItem` (near the `adjustments` line) add:

```js
blendMode: data.type === 'image' ? normalizeBlendMode(data.blendMode) : undefined,
```

In `renderItem`, inside the image branch add:

```js
item.node.style.mixBlendMode = item.blendMode || '';
```

In `referenceSnapshot` add `blendMode` to the destructuring and return `blendMode: type === 'image' ? blendMode : undefined,`.

- [ ] **Step 7: Verify and commit**

```powershell
node --check image-adjust.js; if ($?) { node --check renderer.js }; if ($?) { $env:CARGO_HOME = "$env:LOCALAPPDATA\FrameBuild\cargo"; $env:RUSTUP_HOME = "$env:LOCALAPPDATA\FrameBuild\rustup"; $env:Path = "$env:CARGO_HOME\bin;$env:Path"; cargo test --manifest-path src-tauri/Cargo.toml }
```
Quick in-app check after a temporary manual `item.blendMode` is not required; Task 2 exercises it.
```powershell
git add image-adjust.js renderer.js src-tauri/src/scene.rs
git commit -m "Persist and render image blend modes"
```

---

### Task 2: Eclipse picker in the Adjust panel

**Files:**
- Modify: `icons/controls.mjs` (Eclipse icon)
- Modify: `index.html` (button + popover)
- Modify: `index.css` (popover styles)
- Modify: `renderer.js` (menu build, selection, undo)

- [ ] **Step 1: Icon**

Import `Eclipse` from `lucide` and map `eclipse: Eclipse,` in `controls`.

- [ ] **Step 2: Markup**

In `.adjust-tools-actions` before the B&W label add:

```html
        <button class="ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost" id="adjust-blend" type="button" aria-label="Blend mode" title="Blend mode" aria-haspopup="dialog"><i data-icon="eclipse"></i></button>
```

After the panel `</aside>` (next to the other popovers) add:

```html
  <div class="ui-popup blend-picker" id="blend-picker" popover role="dialog" aria-label="Blend mode">
    <div id="blend-list" role="listbox" aria-label="Blend modes"></div>
  </div>
```

- [ ] **Step 3: Styles**

```css
.blend-picker { position: fixed; inset: auto; margin: 0; width: 12rem; }
.blend-picker:popover-open { display: grid; gap: 2px; }
.blend-picker .ui-menu-item[aria-selected="true"] { background: var(--ui-ink-soft); }
.blend-picker .ui-menu-item > [data-icon="check"] { margin-inline-start: auto; color: var(--ui-ink); }
```

- [ ] **Step 4: Renderer wiring**

Add refs: `adjustBlend`, `blendPicker`, `blendList`.

Build the menu once:

```js
function buildBlendMenu() {
  if (blendList.childElementCount) return;
  for (const [mode, label] of BLEND_MODES) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'ui-menu-item';
    button.dataset.blend = mode;
    button.setAttribute('role', 'option');
    const text = document.createElement('span');
    text.textContent = label;
    button.append(text);
    button.addEventListener('click', () => {
      setBlendMode(mode);
      blendPicker.hidePopover();
    });
    blendList.append(button);
  }
}

function selectedBlendMode() {
  const modes = selectedImages().map(item => item.blendMode || 'normal');
  return modes.every(mode => mode === modes[0]) ? modes[0] : '';
}

function syncBlendMenu() {
  const current = selectedBlendMode();
  for (const button of blendList.querySelectorAll('[data-blend]')) {
    const selected = button.dataset.blend === current;
    button.setAttribute('aria-selected', String(selected));
    const existing = button.querySelector('[data-icon="check"]');
    if (selected && !existing) {
      const check = document.createElement('i');
      setIcon(check, 'check');
      button.append(check);
    } else if (!selected && existing) {
      existing.remove();
    }
  }
  adjustBlend.title = current && current !== 'normal' ? `Blend mode: ${BLEND_MODES.find(([mode]) => mode === current)?.[1]}` : 'Blend mode';
}

function setBlendMode(mode) {
  const images = selectedImages();
  if (!images.length) return;
  const next = mode === 'normal' ? undefined : mode;
  if (images.every(item => (item.blendMode || 'normal') === mode)) return;
  const before = historyState();
  for (const item of images) {
    item.blendMode = next;
    item.node.style.mixBlendMode = item.blendMode || '';
  }
  syncBlendMenu();
  changed(before);
}
```

In `syncAdjustPanel` after `syncAdjustValues()` add `syncBlendMenu();`.

Open/position:

```js
adjustBlend.addEventListener('click', () => {
  if (!selectedImages().length) return;
  if (blendPicker.matches(':popover-open')) { blendPicker.hidePopover(); return; }
  buildBlendMenu();
  syncBlendMenu();
  blendPicker.showPopover({ source: adjustBlend });
  const rect = adjustBlend.getBoundingClientRect();
  const width = blendPicker.offsetWidth;
  const height = blendPicker.offsetHeight;
  const left = Math.min(Math.max(8, rect.left), Math.max(8, innerWidth - width - 8));
  const above = rect.top - height - 6;
  blendPicker.style.left = left + 'px';
  blendPicker.style.top = Math.max(8, above >= 8 ? above : rect.bottom + 6) + 'px';
});
```

In `closeAdjustPanel` add `if (blendPicker.matches(':popover-open')) blendPicker.hidePopover();`.

- [ ] **Step 5: Verify and commit**

```powershell
node --check renderer.js; if ($?) { node --check icons/controls.mjs }; if ($?) { npm.cmd run package }
```
In the app with two overlapping images: the Eclipse button picks Multiply/Screen; canvas blends live; tick follows; multi-select mixed shows no tick; one undo restores; closing the panel closes the picker; layout fits 280px.
```powershell
git add icons/controls.mjs index.html index.css renderer.js
git commit -m "Add an Eclipse blend-mode picker"
```

---

### Task 3: Selection export compositing

**Files:**
- Modify: `index.html` (background option)
- Modify: `selection-export.js` (blend detection, background, compositing)
- Modify: `renderer.js` (pass board background)

- [ ] **Step 1: Add the Board background option**

In `#selection-export-background` add `<option value="board">Board</option>` after White.

- [ ] **Step 2: Pass the board colour**

In `renderer.js` where `selectionExporter.open(...)` is called, add a fourth argument `getComputedStyle(board).backgroundColor`.

- [ ] **Step 3: Blend-aware options**

In `selection-export.js`:

```js
  let selection;
  let exporting = false;
  let boardBackground = '#161616';
```

Extend `open(items, bounds, scale, background)` to store `boardBackground = background || '#161616';`.

Add to `options()`:

```js
    const blended = selection.cards.some(card => card.item.type === 'image' && card.item.blendMode);
    return { padding, width, height, format: format.value,
      white: format.value === 'jpg' || background.value === 'white',
      board: background.value === 'board' || (blended && background.value === 'transparent'),
      blended };
```

In `update()` replace the background handling with:

```js
    const blended = selection.cards.some(card => card.item.type === 'image' && card.item.blendMode);
    background.options[0].disabled = blended || format.value === 'jpg';
    background.options[2].disabled = false;
    if (format.value === 'jpg') background.value = 'white';
    else if (blended && background.value === 'transparent') background.value = 'board';
```

- [ ] **Step 4: Fill the backdrop**

In `drawSelection`, replace the background fill block with:

```js
  if (options.white) {
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
  } else if (options.board) {
    context.fillStyle = options.blendSurface;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
```

Pass `blendSurface: boardBackground` from `open` through to `drawSelection`: in the submit handler, include `blendSurface: boardBackground` in the options passed as the second argument.

- [ ] **Step 5: Composite per card**

In the image branch of the card loop, after the clip and before drawing the source, set:

```js
      if (item.type === 'image' && item.blendMode) {
        context.globalCompositeOperation = item.blendMode;
      }
```

The existing `context.save()`/`context.restore()` per card resets it.

- [ ] **Step 6: Verify and commit**

```powershell
node --check renderer.js; if ($?) { node --check selection-export.js }; if ($?) { npm.cmd run package }
```
Overlap two images, set the top one to Multiply; Export selection with Board background matches the canvas; Transparent is disabled; Export image and Copy image remain unblended; non-blended selections still export transparently.
```powershell
git add index.html selection-export.js renderer.js
git commit -m "Bake blend modes into selection exports"
```

---

### Task 4: Final QA and push

- [ ] **Step 1: Full checks**

```powershell
node --check image-adjust.js; if ($?) { node --check renderer.js }; if ($?) { node --check selection-export.js }; if ($?) { $env:CARGO_HOME = "$env:LOCALAPPDATA\FrameBuild\cargo"; $env:RUSTUP_HOME = "$env:LOCALAPPDATA\FrameBuild\rustup"; $env:Path = "$env:CARGO_HOME\bin;$env:Path"; cargo test --manifest-path src-tauri/Cargo.toml }; if ($?) { npm.cmd run package }
```

- [ ] **Step 2: Manual QA**

1. Two overlapping images, each mode: canvas matches expectation (multiply/screen at least); selection outline/handles stay crisp and unblended.
2. Persistence: save/reload keeps blendMode; copy/paste keeps it; undo per change.
3. Multi-select applies one mode; mixed shows no tick.
4. Selection export with Board background matches; Transparent disabled when blended; JPG white path fine.
5. Export image and Copy image unblended (no backdrop).
6. Existing adjustments/grayscale/presets/520px and short-window layouts intact.

- [ ] **Step 3: Push and open**

```powershell
git status --short; git push origin main
Get-Process Frame -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process -FilePath "D:\PersonalWorks\Frame\out\frame-2.9.34\Frame.exe"
```

## Self-review

- Spec coverage: data/rendering (Task 1), Eclipse picker (Task 2), export compositing (Task 3), QA (Task 4).
- Names consistent: `blendMode`, `normalizeBlendMode`, `BLEND_MODES`, `blend_mode`, `blendPicker`, `syncBlendMenu`, `setBlendMode`, `boardBackground`, `blendSurface`.
- Note: `setIcon` is an existing global used elsewhere in renderer.js.
