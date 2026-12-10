# Adjust Panel Space Plan — Design

**Date:** 2026-12-10

## Goal

Reorganize the Adjust image panel into clear rows by purpose so nothing crowds or clips at the minimum width, while keeping the existing behaviours (compare, B&W, presets, clipboard, blend) unchanged.

## Structure (top to bottom)

1. **Header** — "Adjust image" + close; drag/resize unchanged.
2. **Preview** — preview canvas + histogram (unchanged).
3. **View row** — `Adjusted | Original` segmented + `B&W` switch only.
4. **Preset row** — `Presets ▾` select + `Apply` + `⋯` more menu. The menu holds **Save preset…, Delete preset, Copy settings, Paste settings**; Delete is disabled unless a preset is chosen. The inline save form reappears when Save preset is chosen and hides the preset row while open.
5. **Scroll body** — a new **Layer** group at the top: a full-width `Blend mode` button showing the Eclipse icon, current mode name (or "Mixed"), and a chevron; it opens the existing blend popover. Light / Color / Detail follow.
6. **Footer** — Reset + Done (unchanged).

## Rules

- Remove the Eclipse, copy, paste, save-preset and delete-preset icon buttons from the tool rows; their ids move to the more menu (same behaviour, one undo where applicable).
- No element may clip at the 280 px panel width; labels truncate with ellipsis, rows never wrap.
- The more/blend popovers close with the panel, on empty selection, and after choosing an action.
- Blend mode values, presets, clipboard keys, undo and export behaviour are unchanged.
