"""Break down a packaged board open. Only modifies the isolated probe copy."""
import argparse
import os
from pathlib import Path
import tempfile

import run


def instrument(home, replace):
    native = home / "src-tauri/src"
    bundle = native / "board_bundle.rs"
    source = bundle.read_text(encoding="utf8")
    start = source.index("pub(crate) fn open_reusing(")
    head, body = source[:start], source[start:]
    body = replace(body, "    let mut options = File::options();",
                   "    let started = std::time::Instant::now();\n    let mut options = File::options();")
    body = replace(body, "    let manifest = zip.by_name(MANIFEST).map_err(err)?;",
                   "    let zipped = std::time::Instant::now();\n    let manifest = zip.by_name(MANIFEST).map_err(err)?;")
    body = replace(body, "    if let Some(preview) = preview {",
                   """    let validated = std::time::Instant::now();
    let record = |data: &mut Value, hit: bool| {
        data["benchStages"] = serde_json::json!({
            "cacheHit": hit,
            "zip": zipped.duration_since(started).as_secs_f64() * 1000.,
            "manifest": validated.duration_since(zipped).as_secs_f64() * 1000.,
            "assets": validated.elapsed().as_secs_f64() * 1000.
        });
    };
    if let Some(preview) = preview {""")
    for marker, hit in (("    return Ok((data, Some(previous.clone())));", "true"),
                        ("    Ok((\n        data,\n        Some(Arc::new(Extracted {", "false")):
        body = replace(body, marker, f"    record(&mut data, {hit});\n" + marker)
    bundle.write_text(head + body, encoding="utf8")

    main = native / "main.rs"
    source = main.read_text(encoding="utf8")
    for marker, insert in (
        ("    let source = path.clone();\n    let cache = state.package_cache.clone();",
         "    let started = std::time::Instant::now();"),
        ("    let mut response = if let Some((lease, folder)) = handle {",
         "    let extracted = std::time::Instant::now();"),
        ("    remember(state, &path);\n    Ok(response)",
         """    response["benchStages"] = data["benchStages"].clone();
    response["benchStages"]["scene"] = json!(extracted.elapsed().as_secs_f64() * 1000.);
    response["benchStages"]["native"] = json!(started.elapsed().as_secs_f64() * 1000.);"""),
    ):
        source = replace(source, marker, insert + "\n" + marker)
    main.write_text(source, encoding="utf8")

    bridge = home / "out/ui/rust-bridge.js"
    source = bridge.read_text(encoding="utf8")
    source = replace(source, "    const convert = item => {",
                     "    const beforeUrls = performance.now();\n    const convert = item => {")
    source = replace(source, "    return convert(result);",
                     """    if (result?.benchStages) result.benchStages.urls = performance.now() - beforeUrls;
    return convert(result);""")
    bridge.write_text(source, encoding="utf8")

    viewport = home / "out/ui/image-viewport.js"
    source = viewport.read_text(encoding="utf8")
    source = replace(source, "      img.alt = '';",
                     """      img.setAttribute('elementtiming', 'opening-photo');
      img.alt = '';""")
    source = replace(source, "    board.append(layer);",
                     """    board.append(layer);
    window.benchPreview = { attached: performance.now(), count: images.length,
      inert: board.inert, original: [...layer.children].every(img => img.naturalWidth === 320 && img.naturalHeight === 180) };""")
    viewport.write_text(source, encoding="utf8")

    renderer = home / "out/ui/renderer.js"
    source = renderer.read_text(encoding="utf8")
    source = replace(source, "async function openSource() {", "async function openSource(stage = 'opened') {")
    source = replace(source, "    const result = await api.openBoard(dir + '/source.frame');",
                     """    window.benchPreview = null;
    const result = await readBoard(dir + '/source.frame');""")
    source = replace(source, "await log('opened', { backend: read - start,",
                     """const stages = result.benchStages;
    check(stages.cacheHit === (stage === 'warm'), 'Unexpected package cache state');
    check(timings.length > 0, 'No visible image paint recorded');
    const preview = window.benchPreview;
    const early = paints.filter(p => p.identifier === 'opening-photo' && p.renderTime >= start && p.renderTime < read);
    check(!board.inert && !board.querySelector('.opening-photos'), 'Preview layer survived the open');
    if (count >= 1024) check(preview?.inert && preview.original && preview.count === visible.length &&
      early.length > 0, 'Missing preview paint');
    await log(stage, { ...stages, transferEstimate: read - start - stages.native - stages.urls,
      previewAttached: preview ? preview.attached - start : null, previewPaints: early.length,
      previewPaint: early.length ? Math.min(...early.map(p => p.renderTime)) - start : null,
      backend: read - start,""")
    source = replace(source, "    await checkScope();\n    if (soakMinutes)",
                     """    await checkScope();
    const originalPath = items[0].path;
    clearBoard();
    await delay(350);
    await openSource('warm');
    check(items[0].path === originalPath, 'Cached image path changed');
    if (soakMinutes)""")
    source = replace(source, "      await canvasTest();",
                     """      await canvasTest();
      if (name === '10000') {
        clearBoard();
        const opening = run('open-path', dir + '/source.frame');
        await until(() => board.querySelector('.opening-photos'), 'Missing preview in real open command');
        check(busy && board.inert && !items.length && !packageLease, 'Partial board became editable');
        const save = api.saveBoard;
        let earlyWrites = 0;
        api.saveBoard = () => { earlyWrites++; };
        try {
          await run('save');
          await run('save-as');
        } finally {
          api.saveBoard = save;
        }
        await opening;
        check(!earlyWrites && !busy && !board.inert && items.length === count && packageLease,
          'Early save changed the complete board');
        await log('earlySave', { earlyWrites, cards: items.length });
      }""")
    renderer.write_text(source, encoding="utf8")


def instrument_overview(home, replace):
    """Measure worker, IPC and paint times without changing the app build."""
    main = home / "src-tauri/src/main.rs"
    source = main.read_text(encoding="utf8")
    source = replace(source, "overview::atlas(&paths, || job.check()).map(tauri::ipc::Response::new)",
                     """let started = std::time::Instant::now();
        let mut bytes = overview::atlas(&paths, || job.check())?;
        bytes.extend_from_slice(&(started.elapsed().as_secs_f64() * 1000.).to_le_bytes());
        Ok::<_, String>(tauri::ipc::Response::new(bytes))""")
    main.write_text(source, encoding="utf8")

    overview = home / "out/ui/image-overview.js"
    source = overview.read_text(encoding="utf8")
    source = replace(source, "  let nativeJobs = 0;",
                     """  let nativeJobs = 0;
  let running = 0;
  const profile = window.benchOverview = {
    batches: 0, foregroundBatches: 0, cards: 0, peakActive: 0, queuedMs: 0, nativeMs: 0, ipcMs: 0,
    atlasMs: 0, paints: 0, paintMs: 0, longestPaintMs: 0
  };""")
    source = replace(source, "    lastPaint = time || 0;",
                     """    const paintStart = performance.now();
    lastPaint = time || 0;""")
    source = replace(source, "  }\n\n  async function decode(item, entry)",
                     """    const elapsed = performance.now() - paintStart;
    profile.paints++;
    profile.paintMs += elapsed;
    profile.longestPaintMs = Math.max(profile.longestPaintMs, elapsed);
  }

  async function decode(item, entry)""")
    source = replace(source, "      const bytes = await frameJobs.run(() => {",
                     """      const queued = performance.now();
      const bytes = await frameJobs.run(async () => {""")
    source = replace(source, "        return window.frame.overviewImages(batch.map(([item]) => item.path), nativeScope.signal);",
                     """        const started = performance.now();
        profile.queuedMs += started - queued;
        if (document.hasFocus()) profile.foregroundBatches++;
        profile.peakActive = Math.max(profile.peakActive, ++running);
        try {
          const bytes = await window.frame.overviewImages(batch.map(([item]) => item.path), nativeScope.signal);
          const native = new DataView(bytes).getFloat64(bytes.byteLength - 8, true);
          profile.batches++;
          profile.cards += batch.length;
          profile.nativeMs += native;
          profile.ipcMs += Math.max(0, performance.now() - started - native);
          return bytes;
        } finally { running--; }""")
    source = replace(source, "      const offset = 8 * batch.length;",
                     """      const atlasStart = performance.now();
      const offset = 8 * batch.length;""")
    source = replace(source, "new Uint8ClampedArray(bytes, offset)",
                     "new Uint8ClampedArray(bytes, offset, bytes.byteLength - offset - 8)")
    source = replace(source, "      dimensions = new Uint32Array(bytes, 0, 2 * batch.length);",
                     """      dimensions = new Uint32Array(bytes, 0, 2 * batch.length);
      profile.atlasMs += performance.now() - atlasStart;""")
    overview.write_text(source, encoding="utf8")

    renderer = home / "out/ui/renderer.js"
    source = renderer.read_text(encoding="utf8")
    source = replace(source, "        const painted = now() - start;",
                     """        const painted = now() - start;
        await log('overviewProfile', { ...window.benchOverview, threads: navigator.hardwareConcurrency });""")
    renderer.write_text(source, encoding="utf8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repeat", type=int, default=3)
    parser.add_argument("--cases", nargs="+", choices=("1000", "5000", "10000"), default=["10000"])
    parser.add_argument("--profile-overview", action="store_true",
                        help="Also time native JPEG jobs and overview painting in the probe build")
    parser.set_defaults(fit_all=True, soak_minutes=0, overlay=False, lifetime_cycles=0, timeout=300)
    args = parser.parse_args()
    if os.name != "nt" or args.repeat < 1:
        parser.error("Windows and a positive repeat count required")
    parent = run.ROOT / "out/bench"
    parent.mkdir(parents=True, exist_ok=True)
    if parent.resolve() != parent:
        raise RuntimeError("Expected workspace-local benchmark folder")
    home = Path(tempfile.mkdtemp(prefix="open-", dir=parent))
    print("Output:", home, flush=True)
    run.prepare(home)
    instrument(home, run.replace_once)
    if args.profile_overview:
        instrument_overview(home, run.replace_once)
    run.build(home)
    (home / "temp").mkdir()
    (home / "outside.jpg").write_bytes(run.jpeg(10001))
    for name in args.cases:
        run.generate(home, name)
        for trial in range(args.repeat):
            for folder in ("profile", "webview"):
                previous = home / folder
                if previous.exists():
                    previous.rename(home / f"{folder}-before-{name}-{trial}")
            run.execute(home, name, args)
        (home / "source.frame").unlink()


if __name__ == "__main__":
    main()
