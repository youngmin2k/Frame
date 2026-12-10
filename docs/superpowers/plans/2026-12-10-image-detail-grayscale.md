# Image Detail Adjustments and Grayscale Preview — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add persisted Clarity and Sharpen sliders plus a view-only Grayscale preview to Frame's image adjustment panel.

**Architecture:** Extend the existing `ADJUST_DEFS`/normalization/Rust whitelist with two keys, extend the single WebGL fragment shader with neighbour-tap detail math, and add a panel switch that desaturates selected images via a node attribute and CSS.

**Tech Stack:** Vanilla JS, WebGL2, Canvas 2D, Rust `serde_json`, Supply UI `.ui-range` and `.ui-switch`.

**Spec:** `docs/superpowers/specs/2026-12-10-image-detail-grayscale-design.md` and the parent spec `docs/superpowers/specs/2026-12-10-image-adjustments-design.md`

## Global Constraints

- Keys/limits: existing ten keys unchanged; new `clarity` and `sharpen` are ±100, step 1, default 0, omitted from saved data when zero.
- Originals never modified; clarity/sharpen are board metadata and appear in all exports.
- Grayscale is view-only: never written to `adjustments`, never exported, cleared when the panel closes.
- One undo step per clarity/sharpen drag (existing slider machinery).
- English UI copy; no changelog/version changes; no release/tag.
- Export size limits unchanged (16384 / MAX_TEXTURE_SIZE).

---

### Task 1: Persist clarity and sharpen

**Files:**
- Modify: `image-adjust.js:3-14` (ADJUST_DEFS)
- Modify: `src-tauri/src/scene.rs` (whitelist + test)

**Interfaces:**
- Produces: `ADJUST_DEFS` entries `{key:'clarity',label:'Clarity',min:-100,max:100,step:1,group:'detail'}` and `{key:'sharpen',label:'Sharpen',...}`; `normalizeAdjustments` and the Rust parser accept both. Later tasks rely on `ADJUST_DEFS` driving the UI and uniforms.

- [ ] **Step 1: Extend the failing Rust test**

In `src-tauri/src/scene.rs` tests, extend `keeps_valid_adjustments_and_clamps_extremes` input with `"clarity": 150, "sharpen": -20` and assert `clarity == 100.0`, `sharpen == -20.0`.

- [ ] **Step 2: Run it and confirm it fails**

```powershell
$env:CARGO_HOME = "$env:LOCALAPPDATA\FrameBuild\cargo"; $env:RUSTUP_HOME = "$env:LOCALAPPDATA\FrameBuild\rustup"; $env:Path = "$env:CARGO_HOME\bin;$env:Path"; cargo test --manifest-path src-tauri/Cargo.toml keeps_valid_adjustments
```
Expected: FAIL because the whitelist ignores the new keys.

- [ ] **Step 3: Add the whitelist entries**

In `scene.rs` `adjustments()` loop add `("clarity", 100.0), ("sharpen", 100.0),` after `("blacks", 100.0),`.

- [ ] **Step 4: Run the Rust test to verify it passes**

Same command. Expected: `1 passed`.

- [ ] **Step 5: Add the JS definitions**

In `image-adjust.js` `ADJUST_DEFS`, after `blacks` add:

```js
  { key: 'clarity', label: 'Clarity', min: -100, max: 100, step: 1, group: 'detail' },
  { key: 'sharpen', label: 'Sharpen', min: -100, max: 100, step: 1, group: 'detail' },
```

- [ ] **Step 6: Render the Detail group in the panel**

In `renderer.js` `buildAdjustSliders`, change `for (const group of ['light', 'color'])` to `for (const group of ['light', 'color', 'detail'])` and change the title line to:

```js
title.textContent = group === 'light' ? 'Light' : group === 'color' ? 'Color' : 'Detail';
```

- [ ] **Step 7: Verify syntax and tests**

```powershell
node --check image-adjust.js; if ($?) { node --check renderer.js }; if ($?) { $env:CARGO_HOME = "$env:LOCALAPPDATA\FrameBuild\cargo"; $env:RUSTUP_HOME = "$env:LOCALAPPDATA\FrameBuild\rustup"; $env:Path = "$env:CARGO_HOME\bin;$env:Path"; cargo test --manifest-path src-tauri/Cargo.toml }
```

- [ ] **Step 8: Commit**

```powershell
git add image-adjust.js renderer.js src-tauri/src/scene.rs docs/superpowers
git commit -m "Add clarity and sharpen adjustment keys"
```

---

### Task 2: Detail math in the shader

**Files:**
- Modify: `image-adjust.js` (fragment shader, uniforms, render uniforms)

**Interfaces:**
- Consumes: `ADJUST_KEYS` now includes clarity/sharpen; `renderAdjustedToCanvas` already loops `ADJUST_KEYS`.
- Produces: visible clarity/sharpen in preview and export. No API changes.

- [ ] **Step 1: Add uniforms to the fragment shader**

In `ADJUST_FRAGMENT`, add after `uniform float uVibrance;`:

```glsl
uniform float uClarity;
uniform float uSharpen;
uniform vec2 uTexel;
uniform float uClarityRadius;
```

Add a luma helper after the `LUMA` constant:

```glsl
float lumaAt(vec2 uv) {
  return dot(texture(uImage, uv).rgb, LUMA);
}
```

- [ ] **Step 2: Apply detail before the final output**

Replace `outColor = vec4(clamp(color, 0.0, 1.0), texel.a);` with:

```glsl
  float centerLuma = clamp(dot(texture(uImage, vUV).rgb, LUMA), 0.0, 1.0);
  float sharpBlur = (
    lumaAt(vUV + vec2(uTexel.x, 0.0)) + lumaAt(vUV - vec2(uTexel.x, 0.0)) +
    lumaAt(vUV + vec2(0.0, uTexel.y)) + lumaAt(vUV - vec2(0.0, uTexel.y))
  ) * 0.25;
  vec2 ring = uTexel * uClarityRadius;
  float clarityBlur = (
    lumaAt(vUV + vec2(ring.x, 0.0)) + lumaAt(vUV - vec2(ring.x, 0.0)) +
    lumaAt(vUV + vec2(0.0, ring.y)) + lumaAt(vUV - vec2(0.0, ring.y)) +
    lumaAt(vUV + ring) + lumaAt(vUV - ring) +
    lumaAt(vUV + vec2(ring.x, -ring.y)) + lumaAt(vUV + vec2(-ring.x, ring.y))
  ) * 0.125;
  float midtone = 1.0 - abs(centerLuma * 2.0 - 1.0);
  float detail = (centerLuma - sharpBlur) * uSharpen +
    (centerLuma - clarityBlur) * uClarity * midtone;
  color += vec3(detail);
  outColor = vec4(clamp(color, 0.0, 1.0), texel.a);
```

- [ ] **Step 3: Set the new uniforms per render**

In `adjustContext()`, add uniform locations:

```js
  for (const key of ['clarity', 'sharpen']) {
    uniforms[key] = gl.getUniformLocation(program, 'u' + key[0].toUpperCase() + key.slice(1));
  }
  uniforms.texel = gl.getUniformLocation(program, 'uTexel');
  uniforms.clarityRadius = gl.getUniformLocation(program, 'uClarityRadius');
```

But the existing loop already resolves every `ADJUST_KEYS` uniform, so only add:

```js
  uniforms.texel = gl.getUniformLocation(program, 'uTexel');
  uniforms.clarityRadius = gl.getUniformLocation(program, 'uClarityRadius');
```

In `renderAdjustedToCanvas`, after the adjustment loop, add:

```js
  gl.uniform2f(uniforms.texel, 1 / width, 1 / height);
  gl.uniform1f(uniforms.clarityRadius, Math.max(2, Math.min(width, height) * 0.004));
```

- [ ] **Step 4: Verify visually in the app**

```powershell
node --check image-adjust.js; if ($?) { npm.cmd run package }
```
Open the app, add `images/motion-reference.webp`, open Adjust, drag Clarity +100 and Sharpen +100: edges/texture sharpen on canvas and in the panel preview; PNG export matches. At −100 clarity the image softens. Confirm Original still shows untouched pixels and transparent PNG still keeps alpha (draw a quick transparent PNG if needed).

- [ ] **Step 5: Commit**

```powershell
git add image-adjust.js
git commit -m "Apply clarity and sharpen detail in the shader"
```

---

### Task 3: Grayscale preview toggle

**Files:**
- Modify: `index.html` (switch row under the compare tools)
- Modify: `index.css` (switch row + grayscale filter)
- Modify: `renderer.js` (state, apply/clear, preview draw)

**Interfaces:**
- Produces: `#adjust-grayscale` checkbox; view-only `data-grayscale` attribute on reference nodes; panel preview desaturation.

- [ ] **Step 1: Add the switch markup**

In `index.html`, after the `.adjust-panel-tools` div (before `#adjust-sliders`):

```html
    <label class="adjust-view-toggle">
      <input class="ui-switch" id="adjust-grayscale" type="checkbox">
      <span>Grayscale preview</span>
    </label>
```

- [ ] **Step 2: Style the row and the filtered images**

In `index.css` after `.adjust-panel-tools`:

```css
.adjust-view-toggle { display: flex; align-items: center; gap: var(--ui-space-2); padding: 0 var(--ui-space-3) var(--ui-space-2); color: var(--ui-fg-muted); font-size: var(--ui-text-sm); }
.reference[data-grayscale] .image-window { filter: grayscale(1); }
```

- [ ] **Step 3: Wire the toggle in `renderer.js`**

Add a ref near the other panel refs:

```js
const adjustGrayscale = element('adjust-grayscale');
```

Add helpers after `applyAdjustment`:

```js
function applyGrayscalePreview() {
  const active = adjustOpen && adjustGrayscale.checked;
  for (const item of items) {
    if (item.type !== 'image') continue;
    item.node.toggleAttribute('data-grayscale', active && selected.has(item));
  }
}

adjustGrayscale.addEventListener('change', () => {
  applyGrayscalePreview();
  scheduleAdjustPreview();
});
```

Call `applyGrayscalePreview()` at the end of `syncAdjustPanel()` after `scheduleAdjustPreview()`.

In `closeAdjustPanel()` add:

```js
  adjustGrayscale.checked = false;
  applyGrayscalePreview();
```

In `renderAdjustPreview`, before drawing the output:

```js
  context.filter = adjustGrayscale.checked ? 'grayscale(1)' : 'none';
  context.drawImage(output, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
  context.filter = 'none';
```

(replacing the existing single drawImage line).

- [ ] **Step 4: Verify**

```powershell
node --check renderer.js; if ($?) { npm.cmd run package }
```
In the app: turn Grayscale on — selected image and panel preview go grey; select a second image — it greys, the first returns to colour when deselected; Original/Adjusted still work; close the panel — colour returns and the switch is off; save the board, reload — no grayscale persisted; PNG export stays coloured.

- [ ] **Step 5: Commit**

```powershell
git add index.html index.css renderer.js
git commit -m "Add a view-only grayscale preview toggle"
```

---

### Task 4: Final QA and push

**Files:** verification only; fix defects minimally if found.

- [ ] **Step 1: Full checks**

```powershell
node --check image-adjust.js; if ($?) { node --check renderer.js }; if ($?) { $env:CARGO_HOME = "$env:LOCALAPPDATA\FrameBuild\cargo"; $env:RUSTUP_HOME = "$env:LOCALAPPDATA\FrameBuild\rustup"; $env:Path = "$env:CARGO_HOME\bin;$env:Path"; cargo test --manifest-path src-tauri/Cargo.toml }; if ($?) { npm.cmd run package }
```
Expected: all Rust tests pass; zip produced.

- [ ] **Step 2: Manual QA**

1. Clarity/Sharpen at ±100 visible on canvas, preview and PNG export; undo per drag.
2. Grayscale toggle behaviour from Task 3 Step 4; exports remain coloured and boards store no grayscale.
3. Multi-select: clarity/sharpen apply to all selected; mixed values show `—`.
4. Transparent PNG keeps alpha with detail at ±100.
5. 520px window: panel still usable, no page overflow.
6. Board save/reload keeps clarity/sharpen.

- [ ] **Step 3: Push and open**

```powershell
git status --short; git push origin main
Get-Process Frame -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process -FilePath "D:\PersonalWorks\Frame\out\frame-2.9.34\Frame.exe"
```

## Self-review

- Spec coverage: data model (Task 1), detail shader (Task 2), grayscale view (Task 3), verification (Task 4).
- No placeholders; names consistent (`clarity`, `sharpen`, `uTexel`, `uClarityRadius`, `data-grayscale`, `applyGrayscalePreview`).
- Note: `uniforms[texel]`/`uniforms[clarityRadius]` are added to the existing context cache; `renderAdjustedToCanvas` sets them every render.
