"""Two isolated Tauri windows sharing one synthetic profile, board and temp root."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

from compatibility import fixture, normalize
from run import ROOT, HERE, prepare, build, replace_once

PROBE = """
;(async () => {
  const invoke = (action, payload = {}) => window.__TAURI__.core.invoke('frame_request', {action, payload});
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const check = (ok, msg) => { if (!ok) throw Error(msg); };
  const {dir, role} = await invoke('bench-options');
  async function sync(phase) {
    const start = performance.now();
    while (!await invoke('bench-peer', {phase})) {
      check(performance.now() - start < 25000, 'Missing peer at ' + phase);
      await delay(20);
    }
  }
  try {
    await delay(450);
    const path = dir + '/source.frame';
    const loaded = await api.openBoard(path);
    loadBoard(loaded);
    check(items.length === 8 && !loaded.scene.skipped, 'Incomplete board');
    const image = items[0];
    await image.media.decode();
    const src = image.media.src;
    const scene = sceneSnapshot();
    scene.elements[4].path = role;
    await sync('ready');
    const [result, exported] = await Promise.all([
      api.saveBoard(dir + '/saved.frame', scene, false),
      drawSelection({bounds:{left:0,top:0},scale:1,cards:[{item:image,x:0,y:0,width:320,height:180}]},
        {width:320,height:180,padding:0}, null, () => false),
      api.copy(scene.elements),
      api.versions('storage-clear', path)
    ]);
    check(result?.diskRevision || result?.conflict, 'Unexpected save response');
    check(!exported.placeholders && exported.canvas.getContext('2d').getImageData(160,90,1,1).data[3] === 255,
      'Export lost image');
    if (result.conflict) {
      const copy = await api.saveBoard(dir + '/converted.frame', scene, false);
      check(copy?.diskRevision, 'Conflict copy failed');
    }
    await sync('saved');
    clearBoard();
    await api.versions('storage-clear', path);
    await sync('cleared');
    const copy = new Image();
    copy.src = src;
    await copy.decode();
    check(copy.naturalWidth === 320 && await invoke('bench-retained'), 'Copy lost pinned media');
    await invoke('bench-log', {stage:'done', conflict:!!result.conflict});
  } catch (err) {
    await invoke('bench-log', {stage:'error', message:String(err), stack:err.stack});
  } finally { await invoke('bench-exit'); }
})();
"""

# Each worker writes only its own status. Keep the native serialization and
# package pinning, but send the last clipboard write to an isolated file.
ACTIONS = '''
        "bench-peer" => {
            let phase = input(&payload, "phase");
            assert!(matches!(phase, "ready" | "saved" | "cleared"));
            let other = if role == "left" { "right" } else { "left" };
            fs::write(format!("{role}-{phase}"), []).map_err(err)?;
            Ok(json!(Path::new(&format!("{other}-{phase}")).exists()))
        }
        "bench-retained" => {
            let data: Value = serde_json::from_slice(&fs::read(format!("{role}.json")).map_err(err)?).map_err(err)?;
            Ok(json!(data["elements"].as_array().unwrap().iter().all(|element|
                board_bundle::external_reference(element) ||
                Path::new(input(element, "path")).is_file())))
        }
'''


def instrument(home):
    prepare(home)
    renderer = home / "out/ui/renderer.js"
    renderer.write_text(replace_once(renderer.read_text(encoding="utf8"),
                        (HERE / "probe.js").read_text(encoding="utf8"), PROBE), encoding="utf8")
    main = home / "src-tauri/src/main.rs"
    src = main.read_text(encoding="utf8")
    src = replace_once(src, '("WEBVIEW2_USER_DATA_FOLDER", "webview")',
                       '("WEBVIEW2_USER_DATA_FOLDER", std::env::var("PAIR_ROLE").unwrap().as_str())')
    src = replace_once(src, '    match action.as_str() {\n        "open-board" | "save-board" => {',
                       '''    let role = std::env::var("PAIR_ROLE").map_err(err)?;
    assert!(matches!(role.as_str(), "left" | "right"));
    match action.as_str() {
        "copy" | "bench-peer" | "bench-retained" => {}
        "open-board" | "save-board" => {''')
    src = replace_once(src, '        "bench-library" => {', ACTIONS + '        "bench-library" => {')
    src = replace_once(src, '.open("events.jsonl")', '.open(format!("{role}.jsonl"))')
    src = replace_once(src, 'set_clipboard(RawData(format.get()), contents).map_err(err)',
                       'fs::write(format!("{}.json", std::env::var("PAIR_ROLE").unwrap()), contents).map_err(err)')
    main.write_text(src, encoding="utf8")


def main():
    parent = ROOT / "out/bench"
    parent.mkdir(parents=True, exist_ok=True)
    if os.name != "nt" or parent.resolve() != parent:
        raise RuntimeError("Requires Windows and workspace-local output")
    home = Path(tempfile.mkdtemp(prefix="pair-", dir=parent))
    print("Output:", home, flush=True)
    instrument(home)
    build(home)
    (home / "temp").mkdir()
    board = home / "source.frame"
    fixture(home).replace(board)
    original = hashlib.sha256(board.read_bytes()).digest()
    children = {}
    try:
        for role in ("left", "right"):
            env = dict(os.environ, FRAME_BENCH_ID=home.name, PAIR_ROLE=role,
                       FRAME_BENCH_SETTINGS=json.dumps(dict(role=role)), TEMP=str(home / "temp"),
                       TMP=str(home / "temp"), WEBVIEW2_USER_DATA_FOLDER=str(home / role))
            children[role] = subprocess.Popen([home / "frame-bench.exe"], env=env, cwd=home)
        deadline = time.monotonic() + 90
        for role, child in children.items():
            if child.wait(timeout=max(1, deadline-time.monotonic())):
                raise RuntimeError(f"Failed worker {role}")
    finally:
        for child in children.values():
            if child.poll() is None:
                child.terminate()
                child.wait(timeout=10)
    if hashlib.sha256(board.read_bytes()).digest() != original:
        raise RuntimeError("The original changed")
    reports = {role: json.loads((home / f"{role}.jsonl").read_text(encoding="utf8")) for role in children}
    if any(r["stage"] != "done" for r in reports.values()) or sum(r["conflict"] for r in reports.values()) != 1:
        raise RuntimeError(reports)
    for role, result in reports.items():
        saved = normalize(home / ("converted.frame" if result["conflict"] else "saved.frame"))
        cards = saved["elements"]
        if len(cards) != 8 or cards[4]["path"] != role:
            raise RuntimeError("Lost an edit")
        for i, card in enumerate(normalize(board)["elements"]):
            if i != 4 and cards[i]["path"] != card["path"]:
                raise RuntimeError(f"Media changed at {i}")
    print("Verified concurrent save, conflict copy, export, cache clearing and retained clipboard paths.")


if __name__ == "__main__":
    main()
