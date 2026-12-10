# Image Adjustments Round 2 — Design Addendum

**Date:** 2026-12-10
**Extends:** `2026-12-10-image-adjustments-design.md` and `2026-12-10-image-detail-grayscale-design.md`

## Scope

Four additions to the floating Adjust image panel:

- **Hue** (−180…+180): rotates the whole image's hue around the luminance axis (YIQ rotation). Persisted, rendered by the shared shader, exported. Gradient track.
- **Numeric inputs:** each slider's readout becomes an editable number field (Enter/blur commits, Escape reverts, values clamped to the slider range). Mixed values show an empty field with a `—` placeholder.
- **Histogram:** a compact luminance histogram under the preview, computed from the current adjusted preview canvas so it updates live with edits.
- **Presets and clipboard:** copy the selected image's adjustments to a local clipboard, paste them onto the current selection, save named presets (localStorage, max 20, replace on same name), apply a preset, delete a preset. All with one undo step per action.

## Architecture

- The panel is a resizable floating window: drag the header to move, drag the bottom-right grip to resize (min 280×360, max 560 px wide / 860 px tall, clamped to the canvas area between the titlebar and statusbar, never over the window chrome). Position and size persist in `localStorage`. The preview has a capped height (104–168 px) so widening the panel does not consume vertical space; the histogram is a 28 px strip; the compare row keeps Adjusted/Original plus a compact B&W switch, and Reset sits in the footer beside Done so the slider area keeps as much height as possible.
- `hue` joins `ADJUST_DEFS` (group `color`, step 1) and the Rust `adjustments()` whitelist with a ±180 clamp. The shader gains a YIQ hue-rotation block after contrast and before saturation. `renderAdjustedToCanvas` maps hue to ±1 by dividing by 180 while the other colour/tone keys divide by 100.
- Numeric fields replace `<output>` in each slider row with an inline `input.ui-input--sm`; the existing input/change/dblclick machinery is reused, adding a numeric commit path that captures one history snapshot.
- The histogram canvas samples the rendered preview output (≤1024px) into 64 luma bins and draws a filled path; it reuses `renderAdjustPreview` so every edit updates it.
- Presets and the settings clipboard live in `localStorage` (`frame.adjust.presets`, `frame.adjust.settings`). Applying replaces the selected images' `adjustments` and commits one undo step. Nothing new is stored in board files beyond the existing `adjustments`.

## Out of scope

HSL bands, tone curve, colour grading, vignette, grain, dehaze, noise reduction, preset import/export, preset thumbnails.

## Testing

- Rust test extended for the `hue` clamp (±180).
- `node --check`, `cargo test`, `npm run package`.
- Manual: hue at ±180 rotates colours and exports match; numeric entry commits/clamps/reverts and shows mixed `—`; histogram changes with edits; copy/paste and presets apply with one undo, survive restart (localStorage), and respect multi-select; existing clarity/sharpen/grayscale and 520px layout unchanged.
