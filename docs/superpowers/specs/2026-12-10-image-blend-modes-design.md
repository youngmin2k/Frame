# Image Blend Modes — Design

**Date:** 2026-12-10
**Extends:** `2026-12-10-image-adjustments-design.md`

## Goal

Let an image reference blend with the references and canvas beneath it, like a Photoshop layer, without touching the original file. The control uses the lucide `Eclipse` icon in the Adjust panel.

## Behaviour

- Per-image property `blendMode`, default absent (Normal). Supported: `multiply`, `screen`, `overlay`, `soft-light`, `hard-light`, `darken`, `lighten`, `difference`, `luminosity`.
- Rendered live with CSS `mix-blend-mode` on the image's `.reference` node, so overlapping references and the board background act as the backdrop.
- Adjust panel tools row gains an icon-only Eclipse button that opens a small popover menu of modes; the current mode is ticked. Multi-select applies one mode to every selected image; mixed modes show no tick. Changing the mode is one undo step.
- Persisted in the board (`blendMode`), copied with references, validated in Rust (unknown/`normal` are dropped). Overlays, selection outlines and handles stay unblended.

## Export

- **Export selection:** cards are drawn in board order with the canvas 2D `globalCompositeOperation` matching the blend mode. When any card is blended, the transparent background option is disabled and the board colour is filled first (a new "Board" background option), so the file matches the canvas.
- **Export image / Copy image:** a single reference has no backdrop; these keep exporting the unblended pixels (documented in the report, not the UI).

## Out of scope

Blend for videos, websites, models, text, drawings; blend-mode opacity; clipping masks; layer isolation controls.

## Testing

- Rust unit test for accepted/rejected blend values.
- Manual: mode changes live on canvas when images overlap; persists through save/reload and copy/paste; undo works; export selection matches the canvas; single export unchanged; 520px layout intact.
