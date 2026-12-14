"""Explicit Windows-only native smoke/benchmark runner. See README.md."""
import argparse
from contextlib import nullcontext
import json
import math
import os
from pathlib import Path
import shutil
from statistics import median
import subprocess
import tempfile
import time

from fixtures import CASES, generate, jpeg, verify_copy, legacy_boards

try:
    import psutil
except ImportError:
    psutil = None


HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]

# Never permit a copied executable to start on its own, process installer flags,
# associate .frame files, run an update or select a default production profile.
STARTUP = '''fn main() {
    let root = Path::new(r#"@HOME@"#);
    assert_eq!(std::env::args_os().len(), 1);
    assert_eq!(std::env::current_dir().unwrap(), root);
    assert_eq!(std::env::current_exe().unwrap(), root.join("frame-bench.exe"));
    assert_eq!(std::env::var("FRAME_BENCH_ID").unwrap(), "@ID@");
    for (key, folder) in [("TMP", "temp"), ("TEMP", "temp"), ("WEBVIEW2_USER_DATA_FOLDER", "webview")] {
        assert_eq!(PathBuf::from(std::env::var_os(key).unwrap()), root.join(folder));
    }
    assert_eq!(std::env::temp_dir(), root.join("temp"));
    #[cfg(windows)]
    let (startup_board, previous_version) = (None, None);
    #[cfg(windows)]
'''

GUARD = '''    match action.as_str() {
        "open-board" | "save-board" => {
            let root = std::env::current_dir().map_err(err)?;
            let path = Path::new(input(&payload, "path"));
            let valid = if action == "open-board" {
                path == root.join("source.frame") || path == root.join("saved.frame") ||
                    path == root.join("legacy.purgif") || path == root.join("legacy.frame") ||
                    path == root.join("converted.frame") ||
                    path == root.join("src-tauri/src/pur_test_data/S1_redbar.pur") ||
                    path == root.join("src-tauri/src/pur_test_data/S1_redbar-new.pur")
            } else {
                payload["saveAs"] == false &&
                    (path == root.join("saved.frame") || path == root.join("rejected.frame") || path == root.join("converted.frame"))
            };
            if !valid { return Err("Only synthetic benchmark boards are available.".into()); }
        }
        "share-source" if input(&payload, "link") == "https://media.test/source.png" => {}
        "bench-overlay" | "window-overlay" | "share-create" | "share-close" | "board-health"
        | "window-state" | "startup-board" | "installed-release" | "origin" | "dirty"
        | "version-list" | "version-restore" | "version-pin" | "version-limit" | "storage-clear"
        | "document-page" | "release-board-media" | "recovery-write" | "recovery-list" | "recovery-clear"
        | "bench-library" | "library-scan" | "library-locate" | "library-thumbnail" | "library-analyze" | "cancel-job"
        | "bench-options" | "bench-scope" | "bench-log" | "bench-exit" => {}
        _ => return Err("Disabled in benchmark".into()),
    }
'''

ACTIONS = '''        "bench-library" => {
            state.library.lock().map_err(err)?.set_root(&std::env::current_dir().map_err(err)?)?;
            Ok(Value::Null)
        }
        "bench-options" => {
            let mut settings: Value = serde_json::from_str(&std::env::var("FRAME_BENCH_SETTINGS").map_err(err)?).map_err(err)?;
            settings["dir"] = json!(std::env::current_dir().map_err(err)?);
            Ok(settings)
        }
        #[cfg(windows)]
        "bench-overlay" => {
            use windows_sys::Win32::Foundation::RECT;
            use windows_sys::Win32::UI::Shell::{NOTIFYICONIDENTIFIER, Shell_NotifyIconGetRect};
            use windows_sys::Win32::UI::WindowsAndMessaging::*;
            let h = window.hwnd().map_err(err)?.0;
            unsafe {
                match input(&payload, "exit") {
                    "key" => { SendMessageW(h, WM_HOTKEY, 0x4652, 0); },
                    "tray" => { SendMessageW(h, WM_APP+0x46, 0x4652, WM_LBUTTONUP as isize); },
                    _ => {}
                }
                let flags = GetWindowLongW(h, GWL_EXSTYLE) as u32;
                let mut alpha = 255;
                let mut mask = 0;
                GetLayeredWindowAttributes(h, std::ptr::null_mut(), &mut alpha, &mut mask);
                let icon = NOTIFYICONIDENTIFIER {
                    cbSize: size_of::<NOTIFYICONIDENTIFIER>() as u32,
                    hWnd: h,
                    uID: 0x4652,
                    ..Default::default()
                };
                let mut bounds = RECT::default();
                let shell = Shell_NotifyIconGetRect(&icon, &mut bounds);
                Ok(json!({"pass":flags & WS_EX_TRANSPARENT != 0, "alpha":alpha,
                    "tray": shell == 0 && bounds.right > bounds.left && bounds.bottom > bounds.top}))
            }
        }
        "bench-scope" => {
            let scope = app.asset_protocol_scope();
            Ok(json!({"inside": scope.is_allowed(input(&payload,"path")),
                "sessionBytes":versions::usage(&state.profile, &state.package_cache)["session"],
                "outside":scope.is_allowed(std::env::current_dir().map_err(err)?.join("outside.jpg"))}))
        }
        "bench-log" => {
            use std::io::Write;
            let mut output = fs::OpenOptions::new().create(true).append(true).open("events.jsonl").map_err(err)?;
            writeln!(output, "{}", payload).map_err(err)?;
            Ok(Value::Null)
        }
        "bench-exit" => { app.exit(0); Ok(Value::Null) }
'''


def replace_once(source, old, new):
    if source.count(old) != 1:
        raise RuntimeError("Unexpected source layout, refusing to build a non-isolated probe: " + old)
    return source.replace(old, new)


def prepare(home, lifetime=False):
    src = home / "src-tauri"
    for name in ("src", "icons", "capabilities"):
        shutil.copytree(ROOT / "src-tauri" / name, src / name)
    for name in ("Cargo.lock", "Cargo.toml", "build.rs", "tauri.conf.json"):
        shutil.copy2(ROOT / "src-tauri" / name, src / name)
    for name in ("youtube.js", "youtube.css", "youtube.html", "changelog.json"):
        shutil.copy2(ROOT / name, home / name)
    shutil.copytree(ROOT / "out/ui", home / "out/ui")
    for name in ("renderer.js", "rust-bridge.js", "board-files.js", "board-tabs.js", "media-lifecycle.js",
                 "drawing.js", "selection-transforms.js", "board-library.js", "board-health.js", "board-sharing.js",
                 "library-tools.js", "library-visual-index.js", "visual-search.js",
                 "board-history.js", "image-viewport.js", "image-overview.js", "background-work.js"):
        if (home / "out/ui" / name).read_bytes() != (ROOT / name).read_bytes():
            raise RuntimeError("Run npm run build:ui before benchmarking: " + name)
    media = home / "out/ui/media-lifecycle.js"
    branch = "if (conserveVideo || now < videoPressureUntil || highDropRate)"
    media.write_text(replace_once(media.read_text(encoding="utf8"), branch,
        """globalThis.__benchVideoBudget?.push({ at: now, late, sampled, frames, dropped, conserveVideo, highDropRate,
      heap: heap ? heap.usedJSHeapSize / heap.jsHeapSizeLimit : null, slowdownMs: Math.max(0, videoPressureUntil - now) });
    """ + branch), encoding="utf8")
    renderer = home / "out/ui/renderer.js"
    instrumented = replace_once(renderer.read_text(encoding="utf8"), "item.media = media;\n  if (item.type === 'image') {",
        "item.media = media;\n  if (item.type === 'image') {\n    media.setAttribute('elementtiming', 'reference');")
    if lifetime:
        jobs = home / "out/ui/background-work.js"
        script = replace_once(jobs.read_text(encoding="utf8"), "get epoch() { return epoch; },",
                              """get epoch() { return epoch; },
    sample() { return {active, queued: queues.reduce((n, q) => n + q.length, 0)}; },""")
        jobs.write_text(script, encoding="utf8")
        instrumented = replace_once(instrumented, "'use strict';",
                                    "'use strict';\n" + (HERE / "lifetime.js").read_text(encoding="utf8"))
    renderer.write_text(instrumented + "\n" + (HERE / "probe.js").read_text(encoding="utf8"), encoding="utf8")
    with (src / "Cargo.toml").open("a", encoding="utf8") as output:
        output.write('\n[[bin]]\nname="frame-bench"\npath="src/main.rs"\n')
    config = src / "tauri.conf.json"
    data = json.loads(config.read_text(encoding="utf8"))
    data["identifier"] = "studio.frame.bench"
    window, = data["app"]["windows"]
    window.update(title="Frame Benchmark", alwaysOnTop=False, focus=False)
    config.write_text(json.dumps(data), encoding="utf8")

    main = src / "src/main.rs"
    source = main.read_text(encoding="utf8")
    startup = source[source.index("fn main() {"):source.index("    let restart = Arc::new(Mutex::new(None));")]
    if "installer_command()" not in startup or "repair_default_icon(" not in startup:
        raise RuntimeError("Verify application startup isolation before continuing.")
    source = replace_once(source, startup, STARTUP.replace("@HOME@", str(home)).replace("@ID@", home.name))
    source = replace_once(source, "let profile = app.path().app_local_data_dir()?;",
                          'let profile = std::env::current_dir()?.join("profile");')
    source = replace_once(source, 'Ok(json!(document_association::associate()?))',
                          'Err("Disabled in benchmark".into())')
    marker = '    match action.as_str() {\n        "window-state" => Ok(window_state(&window)),'
    source = replace_once(source, marker, GUARD + marker + '\n' + ACTIONS)
    if "document_association::" in source or "updater::startup()" in source or "app_local_data_dir(" in source:
        raise RuntimeError("Benchmark isolation failed, refusing to build.")
    main.write_text(source, encoding="utf8")


def build(home):
    env = os.environ.copy()
    local = Path(os.environ.get("LOCALAPPDATA", "")) / "FrameBuild"
    if os.name == "nt" and (local / "cargo/bin/cargo.exe").is_file():
        env.setdefault("CARGO_HOME", str(local / "cargo"))
        env.setdefault("RUSTUP_HOME", str(local / "rustup"))
        env["PATH"] = str(local / "cargo/bin") + os.pathsep + env["PATH"]
    target = ROOT / "src-tauri/target"
    cargo = shutil.which("cargo", path=env["PATH"])
    if not cargo:
        raise RuntimeError("Install Rust or configure the FrameBuild toolchain")
    subprocess.run([cargo, "build", "--release", "--locked", "--bin", "frame-bench",
                    "--manifest-path", home / "src-tauri/Cargo.toml", "--target-dir", target],
                   env=env, cwd=home, check=True)
    executable = "frame-bench.exe" if os.name == "nt" else "frame-bench"
    # Keep the fixed private launch name checked by STARTUP on both systems.
    shutil.copy2(target / "release" / executable, home / "frame-bench.exe")


def memory_groups(group, sizes):
    # Only store role totals for this probe's own children, never command lines.
    by_role = {"native": sizes[0]}
    for child, size in zip(group[1:], sizes[1:]):
        try:
            kind = next((arg for arg in child.cmdline() if arg.startswith("--type=")), "")
            role = {"--type=renderer": "renderer", "--type=gpu-process": "gpu",
                    "--type=utility": "utility", "": "browser"}.get(kind, "other")
        except psutil.Error:
            role = "other"
        by_role[role] = by_role.get(role, 0) + size
    return {key: round(value / 2**20, 2) for key, value in by_role.items()}


def execute(home, name, args):
    settings = dict(name=name, count=CASES[name], fitAll=args.fit_all, soakMinutes=args.soak_minutes,
                    overlay=args.overlay, lifetime=args.lifetime_cycles, quality=getattr(args, "quality", False),
                    limits=getattr(args, "limits", False))
    env = dict(os.environ, FRAME_BENCH_ID=home.name, FRAME_BENCH_SETTINGS=json.dumps(settings),
               TEMP=str(home / "temp"), TMP=str(home / "temp"), WEBVIEW2_USER_DATA_FOLDER=str(home / "webview"))
    log = home / "events.jsonl"
    offset = log.stat().st_size if log.exists() else 0
    start = time.monotonic()
    peak = 0
    cpu = {}
    gpu_tool = shutil.which("nvidia-smi") if args.soak_minutes else None
    next_sample = start
    gpu_capture = nullcontext()
    if getattr(args, "gpu_engines", False):
        from gpu_engines import GpuProbe
        gpu_capture = GpuProbe(home / "gpu.jsonl", name)
    with gpu_capture as gpu, subprocess.Popen([home / "frame-bench.exe"], env=env, cwd=home) as process:
        try:
            while process.poll() is None:
                if time.monotonic() - start > args.timeout + args.soak_minutes * 60:
                    raise TimeoutError(f"{name} exceeded {args.timeout}s")
                if psutil:
                    try:
                        app = psutil.Process(process.pid)
                        group = [app] + app.children(recursive=True)
                        if gpu:
                            gpu.sample({p.pid for p in group})
                        sizes = [p.memory_info().private for p in group]
                        private = sum(sizes)
                        peak = max(peak, private)
                        if not args.soak_minutes:
                            for p in group:
                                cpu[p.pid] = sum(p.cpu_times()[:2])
                        if (args.soak_minutes or args.lifetime_cycles) and time.monotonic() >= next_sample:
                            row = dict(at=time.time_ns() // 1_000_000, elapsed=round(time.monotonic()-start, 1),
                                       privateMiB=round(private / 2**20, 1),
                                       cpuSeconds=round(sum(sum(p.cpu_times()[:2]) for p in group), 2))
                            row.update(name=name, groupsMiB=memory_groups(group, sizes))
                            if gpu_tool:
                                try:
                                    fields = subprocess.check_output([
                                        gpu_tool, "--query-gpu=utilization.gpu,memory.used", "--format=csv,noheader,nounits"
                                    ], text=True, timeout=3, creationflags=subprocess.CREATE_NO_WINDOW)
                                    percent, used = fields.splitlines()[0].split(",")
                                    row.update(systemGpuPercent=int(percent), systemVramMiB=int(used))
                                except (OSError, subprocess.SubprocessError, ValueError, IndexError):
                                    gpu_tool = None
                            output_file = "soak.jsonl" if args.soak_minutes else "lifetime.jsonl"
                            with (home / output_file).open("a", encoding="utf8") as output:
                                print(json.dumps(row), file=output)
                            next_sample += 10 if args.soak_minutes else .5
                    except psutil.Error:
                        pass
                time.sleep(1 if args.soak_minutes else .12)
        finally:
            if process.poll() is None:
                process.terminate()
    if process.returncode or not log.exists():
        raise RuntimeError(f"Benchmark exited {process.returncode}, see {home}")
    with log.open("rb") as events:
        events.seek(offset)
        rows = [json.loads(line) for line in events]
    if not rows or rows[-1]["stage"] != "done" or (home / "rejected.frame").exists():
        raise RuntimeError(f"Failed {name}: {rows[-1:]}, see {home}")
    summary = dict(name=name, peakPrivateMiB=round(peak / 2**20, 1) if peak else None)
    if gpu:
        browser_flags = env.get("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", "").split()
        no_accelerated_decode = "--disable-accelerated-video-decode" in browser_flags
        summary["gpu"] = dict(gpu.report(rows), disableAcceleratedVideoDecode=no_accelerated_decode)
    if cpu:
        summary["sampledCpuSeconds"] = round(sum(cpu.values()), 3)
    for row in rows:
        stage = row.pop("stage")
        del row["at"]
        if stage == "interaction":
            for key, values in row.items():
                summary[key] = dict(median=round(median(values), 2),
                                    p95=round(sorted(values)[math.ceil(.95 * len(values)) - 1], 2))
        elif stage in ("reopen", "overwrite", "resources", "late", "controls"):
            summary.setdefault(stage, []).append(row)
        elif stage not in ("start", "done"):
            summary[stage] = row
    if not args.lifetime_cycles and name not in ("1080p", "4k"):
        summary["verifiedSHA256"] = verify_copy(home, CASES[name])
        (home / "saved.frame").unlink()
    with (home / "summary.jsonl").open("a", encoding="utf8") as output:
        print(json.dumps(summary), file=output)
    print(json.dumps(summary), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--cases", nargs="+", choices=CASES, default=["100"])
    group.add_argument("--full", action="store_true")
    parser.add_argument("--overlay", action="store_true", help="Exercise temporary Windows opacity and both click-through exits on case 100")
    parser.add_argument("--fit-all", action="store_true", help="Also fit every image onto the canvas")
    parser.add_argument("--quality", action="store_true", help="Check source fidelity on 5000 and mixed")
    parser.add_argument("--limits", action="store_true", help="Exercise large selection exports and simulated Pinterest sections")
    parser.add_argument("--lifetime-cycles", type=int, default=0, help="Compare repeated blank and loaded sessions in one process")
    parser.add_argument("--gpu-engines", action="store_true", help="Sample Windows GPU engines for the benchmark process tree")
    parser.add_argument("--soak-minutes", type=int, default=0, help="Repeat playback in one process for this many minutes")
    parser.add_argument("--repeat", type=int, default=1)
    parser.add_argument("--timeout", type=int, default=180, help="Seconds per running native session")
    args = parser.parse_args()
    if args.limits and (args.cases != ["100"] or args.full or args.soak_minutes or args.lifetime_cycles):
        parser.error("Use --limits with --cases 100 only")
    if args.quality and (args.full or args.fit_all or args.lifetime_cycles or
                         args.soak_minutes or set(args.cases) != {"5000", "mixed"}):
        parser.error("Use --quality with --cases 5000 mixed only")
    if args.lifetime_cycles < 0 or args.lifetime_cycles and (args.soak_minutes or args.full or args.overlay):
        parser.error("Use --lifetime-cycles with explicit cases, without --soak-minutes, --overlay or --full")
    if args.soak_minutes and (args.soak_minutes < 0 or args.full or args.repeat != 1 or
                              len(args.cases) != 1 or args.cases[0] not in ("1080p", "4k")):
        parser.error("Soak requires one video case and a positive duration")
    if args.gpu_engines and (psutil is None or args.full or not set(args.cases) <= {"1080p", "4k"}):
        parser.error("GPU engine sampling requires psutil and explicit video cases")
    if os.name != "nt" or args.repeat < 1 or args.timeout < 1:
        parser.error("Windows and positive repeat/timeout values required")
    parent = ROOT / "out/bench"
    parent.mkdir(parents=True, exist_ok=True)
    if parent.resolve() != parent:
        raise RuntimeError("Expected a workspace-local output directory")
    home = Path(tempfile.mkdtemp(prefix="run-", dir=parent))
    print("Output:", home, flush=True)
    prepare(home, lifetime=args.lifetime_cycles > 0)
    build(home)
    (home / "temp").mkdir()
    (home / "outside.jpg").write_bytes(jpeg(10001))
    for name in CASES if args.full else args.cases:
        print("Generating", name, flush=True)
        generate(home, name, quality=args.quality)
        for _ in range(args.repeat):
            if name == "100" and not args.lifetime_cycles:
                legacy_boards(home)
                originals = {p: p.read_bytes() for p in home.glob("legacy.*")}
            execute(home, name, args)
            if name == "100" and not args.lifetime_cycles:
                for path, expected in originals.items():
                    if path.read_bytes() != expected:
                        raise RuntimeError("Legacy input changed")
                    path.unlink()
                (home / "converted.frame").unlink()
        (home / "source.frame").unlink()


if __name__ == "__main__":
    main()
