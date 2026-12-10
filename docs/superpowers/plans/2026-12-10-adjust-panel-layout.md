# Adjust Panel Space Plan — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reorganize the Adjust image panel into View / Preset / Layer / Adjustments rows without changing behaviour or clipping at 280px.

**Architecture:** Markup moves the compare+B&W into a view row, folds clipboard/preset actions into a `⋯` overflow menu, and puts Blend mode in a labeled Layer group at the top of the scroll body. Renderer handler wiring follows the moved ids.

**Tech Stack:** Vanilla JS, Supply UI menu/button/popover classes.

**Spec:** `docs/superpowers/specs/2026-12-10-adjust-panel-layout-design.md`

## Global Constraints

- Panel behaviour (compare, B&W, presets, clipboard, blend, undo, export) unchanged.
- No clipping or wrapping at 280px width.
- Popovers close with the panel, on empty selection, and after an action.
- English copy; no changelog/version changes; no release.

---

### Task 1: Reorganize the panel rows and actions

**Files:**
- Modify: `index.html` (tools row, preset row, more popover, Layer group)
- Modify: `index.css` (blend button, more picker, preset row)
- Modify: `renderer.js` (refs, more menu handlers, save-form row toggle, blend label, close cleanup)

**Interfaces:**
- Produces: `#adjust-preset-row`, `#adjust-more`, `#adjust-more-picker`, `#adjust-menu-save`, `#adjust-menu-delete`, `#adjust-menu-copy`, `#adjust-menu-paste`, `#adjust-blend-label`, `#adjust-layer`; blend button `#adjust-blend` moves inside `#adjust-sliders`'s Layer group.

- [ ] **Step 1: Update the tools row**

In `index.html`, replace the `.adjust-panel-tools` block with:

```html
    <div class="adjust-panel-tools">
      <div class="ui-segmented" id="adjust-compare" role="group" aria-label="Compare with original">
        <button class="ui-segmented-item" type="button" data-compare="adjusted" aria-pressed="true">Adjusted</button>
        <button class="ui-segmented-item" type="button" data-compare="original" aria-pressed="false">Original</button>
      </div>
      <div class="adjust-tools-actions">
        <label class="adjust-view-toggle" title="Grayscale preview">
          <input class="ui-switch" id="adjust-grayscale" type="checkbox" aria-label="Grayscale preview">
          <span>B&amp;W</span>
        </label>
      </div>
    </div>
```

- [ ] **Step 2: Replace the actions row with the preset row**

Replace the existing `.adjust-actions-row` (presets + five icon buttons) with:

```html
    <div class="adjust-actions-row" id="adjust-preset-row">
      <select class="ui-input ui-input--sm" id="adjust-presets" aria-label="Presets"><option value="">Presets…</option></select>
      <button class="ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost" id="adjust-apply-preset" type="button" aria-label="Apply preset" title="Apply preset" disabled><i data-icon="play"></i></button>
      <button class="ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost" id="adjust-more" type="button" aria-label="More adjustment actions" title="More" aria-haspopup="dialog"><i data-icon="more"></i></button>
    </div>
```

Keep the existing `#adjust-save-form` markup unchanged.

- [ ] **Step 3: Add the more popover**

Next to the blend picker markup (after the panel `</aside>`), add:

```html
  <div class="ui-popup adjust-more-picker" id="adjust-more-picker" popover role="dialog" aria-label="More adjustment actions">
    <button class="ui-menu-item" id="adjust-menu-save" type="button"><i data-icon="plus"></i><span>Save preset…</span></button>
    <button class="ui-menu-item" id="adjust-menu-delete" type="button" disabled><i data-icon="trash"></i><span>Delete preset</span></button>
    <button class="ui-menu-item" id="adjust-menu-copy" type="button"><i data-icon="copy"></i><span>Copy settings</span></button>
    <button class="ui-menu-item" id="adjust-menu-paste" type="button"><i data-icon="paste"></i><span>Paste settings</span></button>
  </div>
```

- [ ] **Step 4: Add the Layer group**

Inside `#adjust-sliders` (before the dynamic groups), add:

```html
      <section class="adjust-group" id="adjust-layer" aria-labelledby="adjust-layer-title">
        <h3 class="adjust-group-title" id="adjust-layer-title">Layer</h3>
        <button class="adjust-blend-button" id="adjust-blend" type="button" aria-label="Blend mode" title="Blend mode" aria-haspopup="dialog">
          <i data-icon="eclipse"></i><span id="adjust-blend-label">Normal</span><i data-icon="chevron"></i>
        </button>
      </section>
```

- [ ] **Step 5: Styles**

In `index.css` add after `.adjust-actions-row` rules:

```css
.adjust-blend-button {
  display: flex; align-items: center; gap: var(--ui-space-2); width: 100%; min-height: var(--ui-h-sm);
  padding: 0 var(--ui-space-2); border: 1px solid var(--ui-border); border-radius: var(--ui-radius-sm);
  background: var(--ui-surface-2); color: var(--ui-fg); font-size: var(--ui-text-sm); cursor: pointer;
  transition: border-color var(--ui-dur-fast) var(--ui-ease), background-color var(--ui-dur-fast) var(--ui-ease);
}
.adjust-blend-button:hover { border-color: var(--ui-border-hover); background: var(--ui-surface-3); }
.adjust-blend-button span { flex: 1; min-width: 0; text-align: start; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.adjust-blend-button [data-icon="eclipse"] { color: var(--ui-fg-muted); flex: none; }
.adjust-more-picker { position: fixed; inset: auto; margin: 0; width: 12rem; }
.adjust-more-picker:popover-open { display: grid; gap: 2px; }
```

- [ ] **Step 6: Update refs**

In `renderer.js` replace the removed ids:

```js
const adjustPresets = element('adjust-presets');
const adjustMore = element('adjust-more');
const adjustMorePicker = element('adjust-more-picker');
const adjustMenuSave = element('adjust-menu-save');
const adjustMenuDelete = element('adjust-menu-delete');
const adjustMenuCopy = element('adjust-menu-copy');
const adjustMenuPaste = element('adjust-menu-paste');
const adjustPresetRow = element('adjust-preset-row');
const adjustBlendLabel = element('adjust-blend-label');
```

Remove the old `adjustCopy`, `adjustPaste`, `adjustSavePreset`, `adjustDeletePreset` refs.

- [ ] **Step 7: Rewire the actions**

`renderAdjustPresets` now sets `adjustMenuDelete.disabled = !selected;` instead of toggling `adjustDeletePreset.hidden`.

Replace the old copy/paste/save/delete listeners with:

```js
function showAdjustMore() {
  adjustMenuDelete.disabled = !adjustPresets.value;
  if (adjustMorePicker.matches(':popover-open')) { adjustMorePicker.hidePopover(); return; }
  adjustMorePicker.showPopover({ source: adjustMore });
  const rect = adjustMore.getBoundingClientRect();
  const width = adjustMorePicker.offsetWidth;
  const height = adjustMorePicker.offsetHeight;
  const left = Math.min(Math.max(8, rect.right - width), Math.max(8, innerWidth - width - 8));
  const above = rect.top - height - 6;
  const top = Math.min(Math.max(8, above >= 8 ? above : rect.bottom + 6), Math.max(8, innerHeight - height - 8));
  adjustMorePicker.style.left = left + 'px';
  adjustMorePicker.style.top = top + 'px';
}
adjustMore.addEventListener('click', showAdjustMore);

adjustMenuCopy.addEventListener('click', () => {
  const images = selectedImages();
  adjustMorePicker.hidePopover();
  if (!images.length) return;
  localStorage.setItem(ADJUST_CLIPBOARD_KEY, JSON.stringify(images[0].adjustments || null));
  toast('Adjustments copied');
});
adjustMenuPaste.addEventListener('click', () => {
  adjustMorePicker.hidePopover();
  if (!selectedImages().length) return;
  let adjustments = null;
  try { adjustments = JSON.parse(localStorage.getItem(ADJUST_CLIPBOARD_KEY) || 'null'); } catch {}
  if (!adjustments) { toast('No adjustments copied yet'); return; }
  applyAdjustmentsToSelection(adjustments, 'Adjustments pasted');
});
adjustMenuSave.addEventListener('click', () => {
  const images = selectedImages();
  adjustMorePicker.hidePopover();
  if (!images.length) return;
  if (!images[0].adjustments) { toast('Adjust the image first'); return; }
  adjustPresetRow.hidden = true;
  adjustSaveForm.hidden = false;
  adjustPresetName.value = '';
  adjustPresetName.focus();
});
adjustMenuDelete.addEventListener('click', () => {
  const name = adjustPresets.value;
  adjustMorePicker.hidePopover();
  if (!name) return;
  storeAdjustPresets(loadAdjustPresets().filter(entry => entry.name !== name));
  renderAdjustPresets();
  toast(`Preset “${name}” deleted`);
});
```

In the save form cancel/submit handlers, after hiding the form add `adjustPresetRow.hidden = false;`.

- [ ] **Step 8: Blend label**

In `syncBlendMenu`, set the label under the icon:

```js
  adjustBlendLabel.textContent = current === '' ? 'Mixed' : (BLEND_MODES.find(([mode]) => mode === current)?.[1] || 'Normal');
```

Keep the existing title update.

- [ ] **Step 9: Close cleanup**

In `closeAdjustPanel` and the no-images branch of `syncAdjustPanel`, add:

```js
  if (adjustMorePicker.matches(':popover-open')) adjustMorePicker.hidePopover();
```

Also restore `adjustPresetRow.hidden = false;` and hide the save form when the panel closes.

- [ ] **Step 10: Verify and commit**

```powershell
node --check renderer.js; if ($?) { npm.cmd run package }
```
In the app at 280px width: View row fits; Preset row fits; `⋯` menu saves/applies/deletes/copies/pastes; Layer shows the current mode and opens the picker; no clipping; all previous behaviours work.
```powershell
git add index.html index.css renderer.js
git commit -m "Reorganize the adjustment panel rows"
```

---

### Task 2: Final QA and push

**Files:** verification only; fix defects minimally.

- [ ] **Step 1: Full checks**

```powershell
node --check image-adjust.js; if ($?) { node --check renderer.js }; if ($?) { $env:CARGO_HOME = "$env:LOCALAPPDATA\FrameBuild\cargo"; $env:RUSTUP_HOME = "$env:LOCALAPPDATA\FrameBuild\rustup"; $env:Path = "$env:CARGO_HOME\bin;$env:Path"; cargo test --manifest-path src-tauri/Cargo.toml }; if ($?) { npm.cmd run package }
```

- [ ] **Step 2: Manual QA**

1. 280px panel: View row, Preset row, Layer button and sliders all fit; no clipped B&W or icons.
2. `⋯`: Save preset… → form replaces the preset row → Cancel/Save restores it; Delete disabled without a preset; Copy/Paste settings work with one undo.
3. Blend: Layer button label updates Normal / mode name / Mixed; popover opens from the new anchor and closes with the panel.
4. Compare, B&W, Reset, Done, sliders, numeric fields, histogram unchanged.
5. 520px window and short window behave; panel still canvas-clamped.

- [ ] **Step 3: Push and open**

```powershell
git status --short; git push origin main
Get-Process Frame -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process -FilePath "D:\PersonalWorks\Frame\out\frame-2.9.34\Frame.exe"
```

## Self-review

- Spec coverage: view row (§1), preset row + more menu (§2), Layer group (§3), width rules and cleanup (§4/§9), behaviour preservation (QA).
- Names consistent: `adjustMorePicker`, `adjustMenuSave/Delete/Copy/Paste`, `adjustPresetRow`, `adjustBlendLabel`, `applyAdjustmentsToSelection`, storage keys.
- No placeholders.
