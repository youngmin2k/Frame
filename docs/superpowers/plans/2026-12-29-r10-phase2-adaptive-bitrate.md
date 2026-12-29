# R10 Phase 2 — Autonomous Plan

**Date:** 2026-12-29
**Scope:** Continue the native save-time video optimizer behind the QA flag (`FRAME_VIDEO_OPTIMIZE=1`), keeping it off by default until external QA/A-B is complete.

## Tasks

1. **Adaptive bitrate ladder** in `src-tauri/src/video_optimize.rs`:
   - Probe video info once, start at `pixels * 1.1 bps`.
   - If size is over the 85% cap while quality passes, retry at 75% of the bitrate.
   - If size is under the cap while quality fails, retry at 133% of the bitrate (up to 2x base).
   - Max 3 attempts and a total attempt budget (30 s); every attempt must pass the existing timing + SSIM gates before publishing; fallback keeps the original and writes `.keep`.
   - Update docs and keep existing cache/marker rules.
2. **Tests and verification:** run Rust + JS suites, env-gated synthetic acceptance test, package build, open the local build, commit and push `origin main` without a release tag.

## Still external / later

Audio/multi-track, full 10-bit/HDR/metadata verification, VMAF tooling, cancellation per board, clean-machine QA and A/B thresholds before removing the QA flag.
