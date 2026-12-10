# Image Detail Adjustments and Grayscale Preview — Design Addendum

**Date:** 2026-12-10
**Extends:** `2026-12-10-image-adjustments-design.md`

## Scope

Add two persisted detail controls and one view-only aid for reference work:

- **Clarity** (−100…+100): local-contrast adjustment for reading texture, anatomy and material. Persisted in `adjustments`, rendered on canvas, included in exports.
- **Sharpen** (−100…+100): small-radius edge enhancement for low-resolution references. Persisted, rendered, exported.
- **Grayscale preview** (on/off): view-only value check that desaturates the selected images on the canvas and in the panel preview. Never saved to the board and never included in exports. Resets when the panel closes.

## Architecture

- `ADJUST_DEFS` gains `clarity` and `sharpen` (group `detail`, range ±100, step 1). `normalizeAdjustments` handles them automatically; the Rust `adjustments()` whitelist gains the same two keys with the same ±100 clamp.
- The existing single fragment shader gains `uClarity`, `uSharpen`, `uTexel`, `uClarityRadius`. Detail is computed from the original texture's luma via neighbour taps and added to the adjusted colour as luminance: a 4-tap cross for sharpen (1 pixel) and an 8-tap ring for clarity (radius ≈ max(2px, 0.4% of the short side)), with a midtone mask on clarity. This keeps one pass and one source of truth for preview and export.
- The panel body gains a third group, **Detail**, rendered automatically from `ADJUST_DEFS`.
- The panel gains a `Grayscale preview` switch (`input.ui-switch`) under the compare row. The renderer toggles a `data-grayscale` attribute on the selected images' nodes; CSS applies `filter: grayscale(1)` to their `.image-window`, and the panel preview draws with `context.filter = 'grayscale(1)'`. Nothing is written to `adjustments`, exports or the board.

## Out of scope

Grain, vignette, dehaze, HSL, tone curve, presets, copy settings.

## Testing

- Rust unit test extends the whitelist test with `clarity`/`sharpen` clamp assertions.
- `node --check`, `cargo test`, `npm run package`.
- Manual: clarity/sharpen visible on canvas + panel preview + PNG export; grayscale toggles canvas and preview, survives selection change, clears on panel close, and never appears in exports or saved boards; 520px window still usable.
