"""Time the 1 GiB fixture's saves without relaxing durability or validation."""
import argparse
import os
from pathlib import Path
import tempfile

import run


def instrument(home):
    src = home / "src-tauri/src"
    bundle = src / "board_bundle.rs"
    code = bundle.read_text(encoding="utf8")
    code = run.replace_once(code, "    let mut entries = Vec::new();\n    let mut required = 4096_u64;",
                            """    let started = std::time::Instant::now();
    let mut entries = Vec::new();
    let mut required = 4096_u64;""")
    code = run.replace_once(code, "    for (source, name) in &entries {",
                            """    let ready = std::time::Instant::now();
    for (source, name) in &entries {""")
    code = run.replace_once(code, "    zip.finish().map_err(err)?.sync_all().map_err(err)?;",
                            """    let file = zip.finish().map_err(err)?;
    let packaged = std::time::Instant::now();
    file.sync_all().map_err(err)?;
    let synced = std::time::Instant::now();""")
    code = run.replace_once(code, "    Ok(temp)\n}",
                            """    let checked = std::time::Instant::now();
    let log = std::fs::OpenOptions::new().create(true).append(true).open("save-timing.jsonl").unwrap();
    writeln!(&log, "{}", serde_json::json!({
        "prepare": (ready - started).as_secs_f64() * 1000.,
        "package": (packaged - ready).as_secs_f64() * 1000.,
        "sync": (synced - packaged).as_secs_f64() * 1000.,
        "verify": (checked - synced).as_secs_f64() * 1000.
    })).unwrap();
    Ok(temp)
}""")
    bundle.write_text(code, encoding="utf8")
    save = src / "board_save.rs"
    code = run.replace_once(save.read_text(encoding="utf8"), "    let mut warning = None;",
                            """    let started = std::time::Instant::now();
    let mut history_ms = 0.;
    let mut warning = None;""")
    code = run.replace_once(code, "        warning = crate::versions::Versions::open(profile)",
                            """        let capturing = std::time::Instant::now();
        warning = crate::versions::Versions::open(profile)""")
    code = run.replace_once(code, "            .err();\n        if revision(target)?",
                            """            .err();
        history_ms = capturing.elapsed().as_secs_f64() * 1000.;
        if revision(target)?""")
    code = run.replace_once(code, "    Ok(Outcome::Saved(current, warning))",
                            """    let elapsed = started.elapsed().as_secs_f64() * 1000.;
    use std::io::Write;
    let log = std::fs::OpenOptions::new().create(true).append(true).open("save-timing.jsonl").unwrap();
    writeln!(&log, "{}", serde_json::json!({
        "history": history_ms, "replace": elapsed - history_ms
    })).unwrap();
    Ok(Outcome::Saved(current, warning))""")
    save.write_text(code, encoding="utf8")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repeat", type=int, default=3)
    parser.set_defaults(fit_all=True, soak_minutes=0, overlay=False, lifetime_cycles=0, timeout=300)
    args = parser.parse_args()
    if os.name != "nt" or args.repeat < 1:
        parser.error("Windows and a positive repeat count required")
    parent = run.ROOT / "out/bench"
    parent.mkdir(parents=True, exist_ok=True)
    if parent.resolve() != parent:
        raise RuntimeError("Expected workspace-local benchmark folder")
    home = Path(tempfile.mkdtemp(prefix="run-", dir=parent))
    print("Output:", home, flush=True)
    run.prepare(home)
    instrument(home)
    run.build(home)
    (home / "temp").mkdir()
    (home / "outside.jpg").write_bytes(run.jpeg(10001))
    run.generate(home, "large")
    for _ in range(args.repeat):
        run.execute(home, "large", args)
    (home / "source.frame").unlink()


if __name__ == "__main__":
    main()
