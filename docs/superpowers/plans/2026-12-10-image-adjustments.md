# Image Adjustments Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add non-destructive Camera Raw/Lightroom-style image adjustments to Frame with a Figma-style right panel, multi-image editing, undo, persistence and adjusted exports.

**Architecture:** A new `image-adjust.js` owns the adjustment definitions and a single WebGL2 shader used both for the on-canvas preview layer and for full-resolution exports. `renderer.js` stores adjustments per image item, drives a docked right panel with Supply UI range sliders, and commits one undo step per drag. `src-tauri/src/scene.rs` whitelists and clamps the new field when boards are read.

**Tech Stack:** Vanilla JS (no bundler, classic scripts), WebGL2, Canvas 2D, Tauri 2 / Rust `serde_json`, Supply UI `.ui-range` sliders.

**Spec:** `docs/superpowers/specs/2026-12-10-image-adjustments-design.md`

## Global Constraints

- Image originals must never be modified; adjustments are board metadata only.
- Adjustment keys and limits: `exposure` ±5 (EV), `contrast` ±100, `highlights` ±100, `shadows` ±100, `whites` ±100, `blacks` ±100, `temperature` ±100, `tint` ±100, `saturation` ±100, `vibrance` ±100. Defaults are 0 and are omitted from saved data.
- Panel opens only from the Adjust action / Image edit menu item, follows the selection, and hides when no image is selected.
- Multi-edit assigns the same absolute value to every selected image; mixed values display as `—`.
- One undo step per slider drag or reset action, using the existing `historyState()` / `changed(before)` pattern.
- Export canvas limit: longest side 16384px.
- UI copy is English, matching the rest of Frame.
- No release/tag in this plan; commit and push to `origin` only. Do not touch `changelog.json`.

---

### Task 1: Adjustment data model and persistence

**Files:**
- Create: `image-adjust.js`
- Modify: `index.html:29` (script tag), `scripts/build-ui.mjs:21` (copied files)
- Modify: `renderer.js:2543-2554` (`referenceSnapshot`), `renderer.js:2286-2314` (`addItem`)
- Modify: `src-tauri/src/scene.rs` (parser near `image_view`, whitelist in `items()` image branch)
- Test: `src-tauri/src/scene.rs` new `#[cfg(test)] mod tests`

**Interfaces:**
- Produces: `ADJUST_DEFS` (array of `{key,label,min,max,step,group}`), `ADJUST_KEYS` (string[]), `normalizeAdjustments(value) -> object|undefined`, `hasAdjustments(item) -> boolean`. Later tasks import these globals (classic scripts share scope).
- Consumes: nothing.

- [ ] **Step 1: Write the failing Rust test**

Add at the end of `src-tauri/src/scene.rs`:

```rust
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn keeps_valid_adjustments_and_clamps_extremes() {
        let parsed = adjustments(&json!({
            "exposure": 1.5, "contrast": 250, "saturation": -20, "bogus": 3, "tint": "x"
        }))
        .unwrap();
        assert_eq!(parsed["exposure"], json!(1.5));
        assert_eq!(parsed["contrast"], json!(100.0));
        assert_eq!(parsed["saturation"], json!(-20.0));
        assert!(parsed.get("bogus").is_none());
        assert!(parsed.get("tint").is_none());
        assert!(adjustments(&json!({})).is_none());
        assert!(adjustments(&json!({ "exposure": 0, "contrast": 0 })).is_none());
    }
}
```

- [ ] **Step 2: Run it and confirm it fails**

Run:
```powershell
$env:CARGO_HOME = "$env:LOCALAPPDATA\FrameBuild\cargo"; $env:RUSTUP_HOME = "$env:LOCALAPPDATA\FrameBuild\rustup"; $env:Path = "$env:CARGO_HOME\bin;$env:Path"; cargo test --manifest-path src-tauri/Cargo.toml keeps_valid_adjustments
```
Expected: FAIL with `cannot find function `adjustments``.

- [ ] **Step 3: Implement the parser and whitelist in `scene.rs`**

Add above `pub fn board_organization`:

```rust
fn adjustments(value: &Value) -> Option<Value> {
    let source = value.as_object()?;
    let mut result = serde_json::Map::new();
    for (key, limit) in [
        ("exposure", 5.0), ("contrast", 100.0), ("highlights", 100.0), ("shadows", 100.0),
        ("whites", 100.0), ("blacks", 100.0), ("temperature", 100.0), ("tint", 100.0),
        ("saturation", 100.0), ("vibrance", 100.0),
    ] {
        if let Some(number) = source.get(key).and_then(Value::as_f64).filter(|number| number.is_finite()) {
            let clamped = number.clamp(-limit, limit);
            if clamped.abs() > 0.0001 {
                result.insert(key.to_owned(), json!(clamped));
            }
        }
    }
    (!result.is_empty()).then(|| Value::Object(result))
}
```

In `items()`, inside the existing `if result["type"] == "image" { ... }` block (after the `palette` handling), add:

```rust
if let Some(adjustments) = adjustments(&entry["adjustments"]) {
    result["adjustments"] = adjustments;
}
```

- [ ] **Step 4: Run the Rust test to verify it passes**

Run the same cargo command as Step 2. Expected: `1 passed`.

- [ ] **Step 5: Create `image-adjust.js` with definitions and normalization**

```js
'use strict';

const ADJUST_DEFS = [
  { key: 'exposure', label: 'Exposure', min: -5, max: 5, step: 0.01, group: 'light' },
  { key: 'contrast', label: 'Contrast', min: -100, max: 100, step: 1, group: 'light' },
  { key: 'highlights', label: 'Highlights', min: -100, max: 100, step: 1, group: 'light' },
  { key: 'shadows', label: 'Shadows', min: -100, max: 100, step: 1, group: 'light' },
  { key: 'whites', label: 'Whites', min: -100, max: 100, step: 1, group: 'light' },
  { key: 'blacks', label: 'Blacks', min: -100, max: 100, step: 1, group: 'light' },
  { key: 'temperature', label: 'Temperature', min: -100, max: 100, step: 1, group: 'color' },
  { key: 'tint', label: 'Tint', min: -100, max: 100, step: 1, group: 'color' },
  { key: 'saturation', label: 'Saturation', min: -100, max: 100, step: 1, group: 'color' },
  { key: 'vibrance', label: 'Vibrance', min: -100, max: 100, step: 1, group: 'color' },
];
const ADJUST_KEYS = ADJUST_DEFS.map(def => def.key);

function normalizeAdjustments(value) {
  if (!value || typeof value !== 'object') return undefined;
  const result = {};
  for (const def of ADJUST_DEFS) {
    const number = value[def.key];
    if (typeof number !== 'number' || !Number.isFinite(number)) continue;
    const clamped = Math.min(def.max, Math.max(def.min, number));
    const rounded = Math.round(clamped / def.step) * def.step;
    if (Math.abs(rounded) < 0.0001) continue;
    result[def.key] = Number(rounded.toFixed(3));
  }
  return Object.keys(result).length ? result : undefined;
}

function hasAdjustments(item) {
  return item?.type === 'image' && Boolean(item.adjustments);
}
```

- [ ] **Step 6: Load the script and copy it into the build**

In `index.html` add before the `selection-export.js` script (line 29):

```html
  <script src="image-adjust.js" defer></script>
```

In `scripts/build-ui.mjs`, add `'image-adjust.js'` to the copied file list, after `'selection-export.js'`.

- [ ] **Step 7: Persist adjustments in the renderer**

In `referenceSnapshot` (`renderer.js:2543`), add `adjustments` to the destructuring and to the returned object:

```js
const { type, path, x, y, width, height, points, stroke, lineWidth, opacity, shape, fill, outline, cornerRadius,
  loopPairs, activeLoopPair, loopEnabled, videoNotes, textColor, textSize, noteFill, textBold, textAlign, shapeLabel, palette, groupId, sourceUrl,
  tags, locked, offlinePreview, sectionScale, imageView, adjustments } = item;
```

Return object gains: `adjustments: type === 'image' ? adjustments : undefined,`

In `addItem` (`renderer.js:2286`), add after the `imageView` line:

```js
adjustments: data.type === 'image' ? normalizeAdjustments(data.adjustments) : undefined,
```

- [ ] **Step 8: Verify syntax and tests**

```powershell
node --check image-adjust.js; if ($?) { node --check renderer.js }; if ($?) { $env:CARGO_HOME = "$env:LOCALAPPDATA\FrameBuild\cargo"; $env:RUSTUP_HOME = "$env:LOCALAPPDATA\FrameBuild\rustup"; $env:Path = "$env:CARGO_HOME\bin;$env:Path"; cargo test --manifest-path src-tauri/Cargo.toml }
```
Expected: no JS output, all Rust tests pass.

- [ ] **Step 9: Commit**

```powershell
git add image-adjust.js index.html scripts/build-ui.mjs renderer.js src-tauri/src/scene.rs
git commit -m "Persist image adjustments with boards"
```

---

### Task 2: WebGL adjustment renderer and preview layer

**Files:**
- Modify: `image-adjust.js` (append renderer + layer functions)
- Modify: `index.css:380-382` (layer styles near `.image-window`)
- Modify: `renderer.js:1630-1647` (`renderItem`), `renderer.js:2441-2446` (image load handler), `renderer.js:454-463` (history restore)

**Interfaces:**
- Consumes: `ADJUST_KEYS`, `normalizeAdjustments`, `hasAdjustments` from Task 1.
- Produces: `syncAdjustLayer(item)` (called after geometry changes), `refreshAdjustPreview(item)`, `adjustedImageSource(item) -> Promise<HTMLCanvasElement|null>`, `removeAdjustLayer(item)`. Task 4 calls `syncAdjustLayer`; Task 5 calls `adjustedImageSource`.

- [ ] **Step 1: Append the shader and renderer to `image-adjust.js`**

```js
const ADJUST_VERTEX = `#version 300 es
in vec2 aPos;
out vec2 vUV;
void main() {
  vUV = vec2(aPos.x * 0.5 + 0.5, 0.5 - aPos.y * 0.5);
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const ADJUST_FRAGMENT = `#version 300 es
precision highp float;
in vec2 vUV;
out vec4 outColor;
uniform sampler2D uImage;
uniform float uExposure;
uniform float uContrast;
uniform float uHighlights;
uniform float uShadows;
uniform float uWhites;
uniform float uBlacks;
uniform float uTemperature;
uniform float uTint;
uniform float uSaturation;
uniform float uVibrance;
const vec3 LUMA = vec3(0.2126, 0.7152, 0.0722);
void main() {
  vec3 color = texture(uImage, vUV).rgb;
  color.r *= 1.0 + 0.25 * uTemperature + 0.05 * uTint;
  color.b *= 1.0 - 0.25 * uTemperature + 0.05 * uTint;
  color.g *= 1.0 - 0.10 * uTint;
  color *= exp2(uExposure);
  color = (color - 0.1 * uBlacks) / max(0.0001, 1.0 + 0.1 * uWhites - 0.1 * uBlacks);
  float luma = dot(clamp(color, 0.0, 1.0), LUMA);
  color += uShadows * 0.5 * pow(1.0 - luma, 2.0);
  color += uHighlights * 0.5 * pow(luma, 2.0);
  color = (color - 0.5) * (1.0 + uContrast) + 0.5;
  float grey = dot(color, LUMA);
  float chroma = max(max(color.r, color.g), color.b) - min(min(color.r, color.g), color.b);
  float vibrance = uVibrance * (1.0 - clamp(chroma, 0.0, 1.0));
  color = mix(vec3(grey), color, 1.0 + uSaturation + vibrance);
  outColor = vec4(clamp(color, 0.0, 1.0), 1.0);
}`;

let adjustContextCache = null;

function adjustContext() {
  if (adjustContextCache !== null) return adjustContextCache;
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { preserveDrawingBuffer: true });
  if (!gl) return (adjustContextCache = false);
  const compile = (type, source) => {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    return shader;
  };
  const program = gl.createProgram();
  gl.attachShader(program, compile(gl.VERTEX_SHADER, ADJUST_VERTEX));
  gl.attachShader(program, compile(gl.FRAGMENT_SHADER, ADJUST_FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const buffer = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  const position = gl.getAttribLocation(program, 'aPos');
  gl.enableVertexAttribArray(position);
  gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
  const texture = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.uniform1i(gl.getUniformLocation(program, 'uImage'), 0);
  const uniforms = {};
  for (const key of ADJUST_KEYS) {
    const name = 'u' + key[0].toUpperCase() + key.slice(1);
    uniforms[key] = gl.getUniformLocation(program, name);
  }
  return (adjustContextCache = { gl, canvas, program, texture, uniforms });
}

function renderAdjustedToCanvas(source, adjustments, maxSide) {
  const context = adjustContext();
  if (!context) return null;
  const sourceWidth = source.naturalWidth || source.width;
  const sourceHeight = source.naturalHeight || source.height;
  if (!sourceWidth || !sourceHeight) return null;
  const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const { gl, canvas, program, texture, uniforms } = context;
  canvas.width = width;
  canvas.height = height;
  gl.viewport(0, 0, width, height);
  gl.useProgram(program);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  for (const key of ADJUST_KEYS) {
    const raw = adjustments?.[key] || 0;
    gl.uniform1f(uniforms[key], key === 'exposure' ? raw : raw / 100);
  }
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  const output = document.createElement('canvas');
  output.width = width;
  output.height = height;
  output.getContext('2d').drawImage(canvas, 0, 0);
  return output;
}

function removeAdjustLayer(item) {
  item.adjustLayer?.remove();
  item.adjustLayer = null;
  item.adjustKey = null;
}

function refreshAdjustPreview(item) {
  if (!item.adjustments || !item.adjustLayer) return;
  const key = (item.src || item.offlinePreview) + '|' + JSON.stringify(item.adjustments);
  if (item.adjustKey === key && item.adjustLayer.width) return;
  const media = item.media;
  if (!media?.naturalWidth) return;
  if (!item.adjustSource || item.adjustSourceKey !== (item.src || item.offlinePreview)) {
    const scale = Math.min(1, 2048 / Math.max(media.naturalWidth, media.naturalHeight));
    const proxy = document.createElement('canvas');
    proxy.width = Math.max(1, Math.round(media.naturalWidth * scale));
    proxy.height = Math.max(1, Math.round(media.naturalHeight * scale));
    proxy.getContext('2d').drawImage(media, 0, 0, proxy.width, proxy.height);
    item.adjustSource = proxy;
    item.adjustSourceKey = item.src || item.offlinePreview;
  }
  const output = renderAdjustedToCanvas(item.adjustSource, item.adjustments, 2048);
  if (!output) {
    removeAdjustLayer(item);
    return;
  }
  item.adjustLayer.width = output.width;
  item.adjustLayer.height = output.height;
  item.adjustLayer.getContext('2d').drawImage(output, 0, 0);
  item.adjustKey = key;
}

function syncAdjustLayer(item) {
  if (item.type !== 'image') return;
  if (!item.adjustments) {
    removeAdjustLayer(item);
    return;
  }
  if (!item.imageWindow || !item.media.style.width) return;
  if (!item.adjustLayer) {
    item.adjustLayer = document.createElement('canvas');
    item.adjustLayer.className = 'image-adjust-layer';
    item.adjustLayer.setAttribute('aria-hidden', 'true');
    item.imageWindow.append(item.adjustLayer);
  }
  const media = item.media;
  item.adjustLayer.style.width = media.style.width;
  item.adjustLayer.style.height = media.style.height;
  item.adjustLayer.style.left = media.style.left;
  item.adjustLayer.style.top = media.style.top;
  refreshAdjustPreview(item);
}

async function adjustedImageSource(item) {
  if (!item?.adjustments) return null;
  let source = item.media;
  if (!source?.naturalWidth) {
    source = new Image();
    source.crossOrigin = 'anonymous';
    source.src = item.src || item.offlinePreview;
    await source.decode().catch(() => {});
  }
  if (!source.naturalWidth) return null;
  return renderAdjustedToCanvas(source, item.adjustments, 16384);
}
```

- [ ] **Step 2: Style the layer**

In `index.css` after the `.image-window` rules (line 382) add:

```css
.reference .image-window canvas.image-adjust-layer {
  position: absolute; max-width: none; max-height: none; width: auto; height: auto;
  display: block; border: 0; pointer-events: none; border-radius: 0;
}
body.adjust-showing-original .image-adjust-layer { visibility: hidden; }
```

- [ ] **Step 3: Hook the layer into rendering and restoring**

In `renderItem` (`renderer.js:1638`) change:

```js
if (item.type === 'image') renderImageView(item);
```
to:
```js
if (item.type === 'image') {
  renderImageView(item);
  syncAdjustLayer(item);
}
```

In the image `load` handler (`renderer.js:2441`), after `initialMediaSize(item, width, height);` / `else renderItem(item);` logic, add at the end of the handler:

```js
if (item.adjustments) syncAdjustLayer(item);
```

In `restoreHistory` (`renderer.js:462`), add after `if (item.type === 'image') renderImagePalette(item);`:

```js
if (item.type === 'image') syncAdjustLayer(item);
```

- [ ] **Step 4: Verify syntax**

```powershell
node --check image-adjust.js; if ($?) { node --check renderer.js }
```
Expected: no output.

- [ ] **Step 5: Commit**

```powershell
git add image-adjust.js index.css renderer.js
git commit -m "Render WebGL image adjustment previews"
```

---

### Task 3: Docked panel shell, entry points, selection synchronization

**Files:**
- Modify: `index.html:197-200` (statusbar button), `index.html:213-221` (Image submenu), body of `<body>` after `</main>` (aside markup)
- Modify: `index.css:2` (body grid), append panel styles
- Modify: `renderer.js:27-35` (element refs), `renderer.js:240-259` (selection action visibility), `renderer.js:870-883` (`refreshSelectionStyle`), `renderer.js:5933` (action switch)
- Modify: `icons/controls.mjs` (SlidersHorizontal icon)

**Interfaces:**
- Consumes: `selectedImages()` helper defined here; `syncAdjustPanel()`.
- Produces: `adjustOpen` state, `selectedImages() -> item[]`, `syncAdjustPanel()`, `openAdjustPanel()`, `closeAdjustPanel()`; element ids `adjust-panel`, `adjust-panel-title`, `adjust-panel-subtitle`, `adjust-panel-close`, `adjust-compare`, `adjust-reset`, `adjust-sliders`.

- [ ] **Step 1: Read the Supply UI Slider docs**

Fetch `https://supply.family/ui/components/slider/` and confirm the native markup used by Frame (`input.ui-range` with visible label and value). Do not restyle the component.

- [ ] **Step 2: Add the icon**

In `icons/controls.mjs` add `SlidersHorizontal` to the lucide import list and `adjust: SlidersHorizontal,` to the `controls` map (next to `palette`).

- [ ] **Step 3: Add the panel markup**

Insert after `</main>` and before `<footer class="statusbar">`:

```html
  <aside class="adjust-panel" id="adjust-panel" aria-label="Image adjustments" hidden>
    <header class="adjust-panel-header">
      <div>
        <h2 class="adjust-panel-title" id="adjust-panel-title">Adjust image</h2>
        <p class="adjust-panel-subtitle" id="adjust-panel-subtitle"></p>
      </div>
      <button class="ui-btn ui-btn--sm ui-btn--icon ui-btn--ghost" id="adjust-panel-close" type="button" aria-label="Close image adjustments"><i data-icon="close"></i></button>
    </header>
    <div class="adjust-panel-tools">
      <button class="ui-btn ui-btn--sm ui-btn--ghost" id="adjust-compare" type="button">Before</button>
      <button class="ui-btn ui-btn--sm ui-btn--ghost" id="adjust-reset" type="button">Reset all</button>
    </div>
    <div class="adjust-panel-body" id="adjust-sliders"></div>
  </aside>
```

Add the statusbar button after `#crop-image` (line 197):

```html
      <button class="ui-btn ui-btn--sm ui-btn--ghost" id="adjust-image" data-action="image-adjust" hidden><i data-icon="adjust"></i>Adjust</button>
```

Add the menu item inside the Image submenu before `#menu-palette` (line 215):

```html
          <button class="ui-menu-item" id="menu-adjust-image" type="button" data-action="image-adjust"><i data-icon="adjust"></i><span>Adjust image…</span></button>
```

- [ ] **Step 4: Add the docked layout and panel styles**

Change `body` on `index.css:2` from

```css
body { margin: 0; height: 100dvh; display: grid; grid-template: auto minmax(0, 1fr) auto / minmax(0, 1fr); overflow: hidden; user-select: none; }
```
to:
```css
body { margin: 0; height: 100dvh; display: grid; grid-template: auto minmax(0, 1fr) auto / minmax(0, 1fr) auto; overflow: hidden; user-select: none; }
```

Append:

```css
.adjust-panel {
  grid-row: 2; grid-column: 2; display: flex; flex-direction: column; width: 272px; min-width: 0;
  border-inline-start: 1px solid var(--ui-border); background: var(--ui-surface);
  overflow-y: auto; overscroll-behavior: contain;
}
.adjust-panel[hidden] { display: none; }
.adjust-panel-header { display: flex; align-items: start; justify-content: space-between; gap: var(--ui-space-2); padding: var(--ui-space-3); border-bottom: 1px solid var(--ui-border); }
.adjust-panel-title { margin: 0; font-size: var(--ui-text-lg); font-weight: var(--ui-weight-heading); }
.adjust-panel-subtitle { margin: 2px 0 0; color: var(--ui-fg-muted); font-size: var(--ui-text-xs); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 13rem; }
.adjust-panel-tools { display: flex; gap: var(--ui-space-1); padding: var(--ui-space-2) var(--ui-space-3); border-bottom: 1px solid var(--ui-border); }
.adjust-panel-body { display: grid; gap: var(--ui-space-4); padding: var(--ui-space-3); }
.adjust-group { display: grid; gap: var(--ui-space-2); }
.adjust-group-title { margin: 0; color: var(--ui-fg-muted); font-size: var(--ui-text-xs); font-weight: var(--ui-weight-medium); text-transform: uppercase; letter-spacing: .04em; }
.adjust-row { display: grid; gap: var(--ui-space-1); }
.adjust-row-head { display: flex; align-items: center; justify-content: space-between; gap: var(--ui-space-2); font-size: var(--ui-text-sm); }
.adjust-row output { color: var(--ui-fg-muted); font-variant-numeric: tabular-nums; }
.adjust-row[data-mixed] output { color: var(--ui-fg-subtle); }
.adjust-row .ui-range { width: 100%; margin: 0; }
@media (max-width: 800px) { .adjust-panel { width: min(272px, 45vw); } }
body.canvas-only .adjust-panel { display: none; }
```

- [ ] **Step 5: Wire refs, state and synchronization in `renderer.js`**

Add refs near line 35:

```js
const adjustPanel = element('adjust-panel');
const adjustPanelTitle = element('adjust-panel-title');
const adjustPanelSubtitle = element('adjust-panel-subtitle');
const adjustSliders = element('adjust-sliders');
const adjustCompare = element('adjust-compare');
let adjustOpen = false;
```

Add helpers after `function styledSelection()` (search for it) or near `refreshSelectionStyle`:

```js
function selectedImages() {
  return items.filter(item => selected.has(item) && item.type === 'image');
}

function openAdjustPanel() {
  if (!selectedImages().length) return;
  adjustOpen = true;
  syncAdjustPanel();
}

function closeAdjustPanel() {
  adjustOpen = false;
  adjustPanel.hidden = true;
}

function syncAdjustPanel() {
  const images = selectedImages();
  if (!images.length) {
    adjustOpen = false;
    adjustPanel.hidden = true;
    return;
  }
  if (!adjustOpen) {
    adjustPanel.hidden = true;
    return;
  }
  adjustPanel.hidden = false;
  adjustPanelTitle.textContent = images.length > 1 ? `Adjust ${images.length} images` : 'Adjust image';
  adjustPanelSubtitle.textContent = images.map(item => item.name).join(', ');
  syncAdjustValues();
}
```

At the end of `refreshSelectionStyle` (after the last statement) add `syncAdjustPanel();`.

In the selection-action visibility block (around line 254) add:

```js
element('adjust-image').hidden = element('menu-adjust-image').hidden = !image;
```

In the action switch, before `case 'image-crop':` (line 5933) add:

```js
      case 'image-adjust': openAdjustPanel(); break;
```

Wire close/compare now (sliders come in Task 4):

```js
element('adjust-panel-close').addEventListener('click', closeAdjustPanel);
adjustPanel.addEventListener('keydown', event => {
  if (event.key === 'Escape') closeAdjustPanel();
});
adjustCompare.addEventListener('pointerdown', () => document.body.classList.add('adjust-showing-original'));
for (const type of ['pointerup', 'pointerleave', 'pointercancel']) {
  adjustCompare.addEventListener(type, () => document.body.classList.remove('adjust-showing-original'));
}
```

Add a temporary placeholder so the panel is testable:

```js
function syncAdjustValues() {}
```

- [ ] **Step 6: Build and test the shell in the app**

```powershell
node --check renderer.js; if ($?) { npm.cmd run package }
```
Then launch `out\frame-2.9.34\Frame.exe`, add an image (`Set-Clipboard -Path "D:\PersonalWorks\Frame\images\motion-reference.webp"` then Ctrl+V), select it, press **Adjust**: panel opens at the right, canvas shrinks; deselect: panel hides; reopen and press Esc: hides.

- [ ] **Step 7: Commit**

```powershell
git add index.html index.css renderer.js icons/controls.mjs
git commit -m "Add docked image adjustment panel shell"
```

---

### Task 4: Sliders, multi-edit, mixed values, undo, reset, before/after

**Files:**
- Modify: `renderer.js` (replace placeholder `syncAdjustValues`, add slider builder and handlers)

**Interfaces:**
- Consumes: `ADJUST_DEFS`, `normalizeAdjustments`, `syncAdjustLayer`, `selectedImages()`, `syncAdjustPanel()`, `historyState()`, `changed(before)`.
- Produces: `buildAdjustSliders()`, `syncAdjustValues()`, `formatAdjustValue(def, value)`; panel fully functional.

- [ ] **Step 1: Build the slider rows once**

Add near the panel helpers:

```js
function formatAdjustValue(def, value) {
  if (def.key === 'exposure') return value.toFixed(2);
  return value > 0 ? `+${Math.round(value)}` : String(Math.round(value));
}

function buildAdjustSliders() {
  const fragment = document.createDocumentFragment();
  for (const group of ['light', 'color']) {
    const section = document.createElement('section');
    section.className = 'adjust-group';
    const title = document.createElement('h3');
    title.className = 'adjust-group-title';
    title.textContent = group === 'light' ? 'Light' : 'Color';
    section.append(title);
    for (const def of ADJUST_DEFS.filter(entry => entry.group === group)) {
      const row = document.createElement('label');
      row.className = 'adjust-row';
      row.dataset.adjust = def.key;
      const head = document.createElement('span');
      head.className = 'adjust-row-head';
      const name = document.createElement('span');
      name.textContent = def.label;
      const output = document.createElement('output');
      output.textContent = formatAdjustValue(def, 0);
      head.append(name, output);
      const input = document.createElement('input');
      input.type = 'range';
      input.className = 'ui-range';
      input.min = def.min;
      input.max = def.max;
      input.step = def.step;
      input.value = 0;
      input.setAttribute('aria-label', def.label);
      input.addEventListener('input', () => {
        if (!adjustBefore) adjustBefore = historyState();
        row.removeAttribute('data-mixed');
        output.textContent = formatAdjustValue(def, Number(input.value));
        applyAdjustment(def.key, Number(input.value));
      });
      input.addEventListener('change', () => {
        if (!adjustBefore) return;
        const before = adjustBefore;
        adjustBefore = null;
        changed(before);
      });
      input.addEventListener('dblclick', () => {
        const before = historyState();
        input.value = 0;
        output.textContent = formatAdjustValue(def, 0);
        row.removeAttribute('data-mixed');
        applyAdjustment(def.key, 0);
        changed(before);
      });
      row.append(head, input);
      section.append(row);
    }
    fragment.append(section);
  }
  adjustSliders.append(fragment);
}

let adjustBefore = null;

function applyAdjustment(key, value) {
  for (const item of selectedImages()) {
    item.adjustments = normalizeAdjustments({ ...item.adjustments, [key]: value });
    syncAdjustLayer(item);
  }
}

function syncAdjustValues() {
  const images = selectedImages();
  if (!images.length) return;
  for (const def of ADJUST_DEFS) {
    const row = adjustSliders.querySelector(`[data-adjust="${def.key}"]`);
    if (!row) continue;
    const values = images.map(item => item.adjustments?.[def.key] || 0);
    const first = values[0];
    const mixed = values.some(value => Math.abs(value - first) > 0.0001);
    const input = row.querySelector('input');
    const output = row.querySelector('output');
    if (mixed) {
      row.setAttribute('data-mixed', '');
      input.value = 0;
      output.textContent = '—';
    } else {
      row.removeAttribute('data-mixed');
      input.value = first;
      output.textContent = formatAdjustValue(def, first);
    }
  }
}
```

Call `buildAdjustSliders();` once, immediately after the close/compare wiring in Task 3. Replace the Task 3 placeholder `function syncAdjustValues() {}` with the implementation above (delete the placeholder).

- [ ] **Step 2: Reset all**

```js
element('adjust-reset').addEventListener('click', () => {
  const images = selectedImages();
  if (!images.length) return;
  const before = historyState();
  for (const item of images) {
    delete item.adjustments;
    syncAdjustLayer(item);
  }
  syncAdjustValues();
  changed(before);
});
```

- [ ] **Step 3: Verify syntax and manual behaviour**

```powershell
node --check renderer.js; if ($?) { npm.cmd run package }
```
Launch the app, add the test image, open Adjust, drag Exposure: image brightens live; Ctrl+Z restores. Add a second image, select both: sliders show `—` where values differ; drag Contrast: both change. Double-click a slider: returns to 0. Reset all: both images return to original and one undo restores. Hold **Before**: adjusted pixels hide while held.

- [ ] **Step 4: Commit**

```powershell
git add renderer.js
git commit -m "Add image adjustment sliders with multi-edit and undo"
```

---

### Task 5: Export integration and Reset image edits

**Files:**
- Modify: `selection-export.js:131-155` (`drawSelection` image branch)
- Modify: `renderer.js:4024-4058` (`exportImage`), `renderer.js:3959-3977` (`copyMediaImage`), `renderer.js:4128-4140` (`editImageView`), `renderer.js:259` (`reset-image` visibility)

**Interfaces:**
- Consumes: `hasAdjustments(item)`, `adjustedImageSource(item)`.
- Produces: exports and copies bake adjustments; Reset image edits also clears them.

- [ ] **Step 1: Selection export uses adjusted pixels**

In `drawSelection` replace:

```js
      const source = await exportCardSource(item, captureVideo, test);
```
with:

```js
      let source = item.type === 'image' && typeof hasAdjustments === 'function' && hasAdjustments(item)
        ? await adjustedImageSource(item)
        : null;
      if (!source) source = await exportCardSource(item, captureVideo, test);
```

- [ ] **Step 2: Single image export**

At the start of `exportImage` (before the `src` fast path), add:

```js
  if (hasAdjustments(item)) {
    const adjusted = await adjustedImageSource(item);
    if (!adjusted) throw new Error('The adjusted image could not be rendered.');
    const blob = await encodeReferenceImage(adjusted, item.imageView, format);
    if (blob.size > 128 * 1024 * 1024) throw new Error('The image is too large to export.');
    if (isCurrent()) return api.exportImage(blob, imageFilename(item.name, '', format));
    return;
  }
```

- [ ] **Step 3: Copy image**

In `copyMediaImage` (`renderer.js:3970`) replace:

```js
    const source = await exportCardSource(item, selectionVideoFrame, probe);
```
with:

```js
    const source = hasAdjustments(item) ? await adjustedImageSource(item) : await exportCardSource(item, selectionVideoFrame, probe);
```

- [ ] **Step 4: Reset image edits clears adjustments**

In `editImageView`, replace the `image-reset` line with:

```js
  else if (action === 'image-reset') {
    if (!item.imageView && !item.adjustments) return;
    const before = historyState();
    delete item.adjustments;
    const { naturalWidth, naturalHeight } = item.media;
    const previous = imageViewGeometry(naturalWidth, naturalHeight, item.imageView);
    const geometry = imageViewGeometry(naturalWidth, naturalHeight, undefined);
    const scale = Math.min(item.width / previous.width, item.height / previous.height);
    const width = Math.max(1, geometry.width * scale);
    const height = Math.max(1, geometry.height * scale);
    if (!isPositionLocked(item)) {
      item.x += (item.width - width) / 2;
      item.y += (item.height - height) / 2;
      item.width = width;
      item.height = height;
    }
    item.imageView = undefined;
    renderItem(item);
    syncAdjustPanel();
    changed(before);
  }
```

Change the reset-button visibility at `renderer.js:259` from

```js
  element('reset-image').hidden = !single?.imageView;
```
to:
```js
  element('reset-image').hidden = !single?.imageView && !single?.adjustments;
```

- [ ] **Step 5: Verify in the app**

```powershell
node --check renderer.js; if ($?) { node --check selection-export.js }; if ($?) { npm.cmd run package }
```
Apply strong Exposure/Contrast, then Export image as PNG: the saved file matches the canvas. Select Image → Copy image → paste back: pasted copy keeps adjustments. Export selection with the adjusted image: matches. Image → Reset image edits: original returns and Ctrl+Z restores the edit.

- [ ] **Step 6: Commit**

```powershell
git add selection-export.js renderer.js
git commit -m "Bake image adjustments into exports and resets"
```

---

### Task 6: Save/reload, copy/paste, narrow window, final QA, push

**Files:**
- Verify only (no expected code changes); adjust if QA finds defects.

**Interfaces:**
- Consumes everything above.

- [ ] **Step 1: Full automated checks**

```powershell
node --check image-adjust.js; if ($?) { node --check renderer.js }; if ($?) { node --check selection-export.js }; if ($?) { $env:CARGO_HOME = "$env:LOCALAPPDATA\FrameBuild\cargo"; $env:RUSTUP_HOME = "$env:LOCALAPPDATA\FrameBuild\rustup"; $env:Path = "$env:CARGO_HOME\bin;$env:Path"; cargo test --manifest-path src-tauri/Cargo.toml }; if ($?) { npm.cmd run package }
```
Expected: all Rust tests pass; `out\frame-2.9.34\Frame-win32-x64-2.9.34.zip` produced.

- [ ] **Step 2: Manual QA checklist in the packaged app**

1. Apply adjustments, save the board, close Frame, reopen the board: values and pixels persist.
2. Select the adjusted image, Ctrl+C, paste: pasted copy keeps adjustments; adjust differently.
3. Ctrl+Z / Ctrl+Shift+Z across adjustment edits, copy, and reset.
4. Two images with different values: mixed sliders show `—`; changing one assigns it to both.
5. Select a note while the panel is open: panel hides; select an image again and press Adjust: values reload.
6. Resize to 520px wide: panel narrows, sliders usable, no horizontal page overflow.
7. Board Health and recovery still open the board (adjustments field is whitelisted, not fatal).
8. Export image PNG/JPG, export selection, copy image all match on-canvas pixels.

- [ ] **Step 3: Commit any QA fixes, then push**

```powershell
git status --short
git push origin main
```

- [ ] **Step 4: Open the new build for the user**

```powershell
Get-Process Frame -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process -FilePath "D:\PersonalWorks\Frame\out\frame-2.9.34\Frame.exe"
```

---

## Self-review

- Spec coverage: data model (Task 1), preview engine (Task 2), Figma-style docked panel + entry points (Task 3), sliders/multi-edit/before-after/undo (Task 4), exports/reset (Task 5), persistence + QA (Tasks 1, 6).
- No placeholders; placeholder `syncAdjustValues` from Task 3 is explicitly replaced in Task 4.
- Naming consistency: `adjustOpen`, `selectedImages`, `syncAdjustPanel`, `syncAdjustLayer`, `adjustedImageSource`, `hasAdjustments`, `normalizeAdjustments`, `ADJUST_DEFS`, `ADJUST_KEYS` used identically across tasks.
