# Image Adjustments — Design

**Date:** 2026-12-10
**Status:** Approved for planning (v1 scope)

## Goal

Let artists tune selected images on the board the way Camera Raw or Lightroom does — exposure, contrast, colour and tone — without altering the original files. Adjustments live on the board and can be edited again at any time.

## User experience

- Select one or more images; an **Adjust** button appears in the selection actions (and an **Adjust image…** item in the Image submenu, named **Image edit** in copy).
- Clicking it opens a docked panel on the right edge of the canvas, Figma-style. The canvas shrinks to make room; below 800px window width the panel narrows to keep the canvas usable.
- The panel follows the selection: selecting another image keeps it open and switches values; when no image remains selected the panel hides.
- Panel contents:
  - Header: "Adjust image" or "N images", image name(s), close button.
  - Before/After button (press and hold shows the original pixels).
  - Light group: Exposure (−5…+5 EV), Contrast, Highlights, Shadows, Whites, Blacks (−100…+100).
  - Color group: Temperature, Tint, Saturation, Vibrance (−100…+100).
  - Each slider has a numeric readout; double-click resets that slider; **Reset all** resets the selection.
- Multi-edit: a slider that differs across selected images shows "—" (mixed); dragging it assigns the same new value to every selected image.
- Every drag is one undo step (Ctrl+Z). Board save/load, copy/paste and board health keep the adjustments.
- Export image, Export selection and Copy image bake the adjustments so the file matches the canvas.

## Data model

Adjustments are stored per element in the board JSON:

```json
"adjustments": { "exposure": 0.35, "contrast": 12, "saturation": -8 }
```

- Only non-default keys are stored.
- All values are finite numbers; loaded values are clamped (exposure ±5, others ±100) and invalid entries are dropped in Rust so a malformed board can never break rendering.
- No original file is modified; the image itself, crop, rotation and flip stay independent (`imageView`).

## Architecture

- **Engine — `image-adjust.js` (new):** owns the adjustment definitions, normalization, one WebGL2 program with a fragment shader that applies all adjustments in a fixed order, a preview layer inside `.image-window`, and a full-resolution renderer used by exports. Single source of truth for the colour math.
- **Preview:** a `<canvas class="image-adjust-layer">` sits above the `<img>` inside the existing `.image-window`, inherits the same geometry (crop/rotate/flip), and is rendered from a ≤2048px proxy so dragging stays smooth. Hidden when an image has no adjustments. Pressing Before hides it.
- **Export:** `adjustedImageSource(item)` renders the original at up to 16384px through the same shader and returns a canvas; selection export, image export and copy image use it when adjustments exist.
- **Panel — `index.html` + `index.css` + `renderer.js`:** a new `<aside id="adjust-panel">` docked in a new right column of the body grid. `renderer.js` owns open/close state, slider rows, mixed values, history commits and selection synchronization. Slider markup follows Supply UI `.ui-range`.
- **Persistence:** `referenceSnapshot()` writes `adjustments`; `addItem()` normalizes on load; `src-tauri/src/scene.rs` whitelists and validates the field when a board or clipboard payload is read.

## Out of scope (v1)

- GIF animation and videos.
- Clarity, sharpening, grain, vignette, HSL bands, presets (later phases).
- Applying adjustments to cached thumbnails or library previews.
- Panel width resizing.

## Testing

- Rust unit tests for the `adjustments` whitelist/normalization in `scene.rs`.
- `node --check` for JS syntax, `cargo test`, `npm run package`.
- Manual QA in the packaged app: single image, multi-select, mixed values, undo, save/reload, copy/paste, export image, export selection, copy image, 520px window, Before/After.
