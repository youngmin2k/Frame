"""Round-trip synthetic media and card metadata through the v2.9.38 Tauri build."""
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
from zipfile import ZipFile

import run
from fixtures import generate, legacy_boards


RELEASE = "da2b430ea21c2af64d31229cbe3d478764682c20"
PROBE = """
;(async () => {
  const invoke = (action, payload = {}) => window.__TAURI__.core.invoke('frame_request', {action, payload});
  try {
    await new Promise(resolve => setTimeout(resolve, 450));
    const {dir, count, checkAlias} = await invoke('bench-options');
    const opened = await api.openBoard(dir + '/source.frame');
    loadBoard(opened);
    if (opened.scene.skipped || items.length !== count) throw Error('Skipped cards: ' + items.length);
    if (checkAlias) {
      await run('share-board');
      const dialog = document.getElementById('share-board');
      const status = document.getElementById('share-status');
      const save = document.getElementById('share-save');
      if (!dialog.open || !status.textContent.includes('Older versions') || save.disabled ||
          status.getBoundingClientRect().bottom > save.getBoundingClientRect().top ||
          dialog.scrollWidth > dialog.clientWidth) throw Error('Missing or clipped sharing warning');
      dialog.close();
    }
    await api.saveBoard(dir + '/saved.frame', sceneSnapshot(), false);
    await invoke('bench-log', {stage:'done', count:items.length});
  } catch (error) {
    await invoke('bench-log', {stage:'error', message:String(error), stack:error.stack});
  } finally { await invoke('bench-exit'); }
})();
"""


def previous(home):
    root = home / "release"
    raw = subprocess.check_output(["git", "archive", "--format=zip", RELEASE], cwd=run.ROOT)
    with ZipFile(io.BytesIO(raw)) as archive:
        archive.extractall(root)
    # Bundle from the release's sources. Read the same pinned node dependencies
    # without running package installation or linking the real workspace.
    if (root / "package-lock.json").read_text(encoding="utf8") != (run.ROOT / "package-lock.json").read_text(encoding="utf8"):
        raise RuntimeError("Check the release's frontend dependencies before continuing")
    for name in ("lucide/LICENSE", "mediabunny/LICENSE", "nouislider/dist", "@fontsource/courier-prime",
                 "allo-font/fonts/webfonts/AlloVariableFriendly.woff2"):
        source = run.ROOT / "node_modules" / name
        dest = root / "node_modules" / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        if source.is_dir():
            shutil.copytree(source, dest)
        else:
            shutil.copyfile(source, dest)
    subprocess.run(["node", "scripts/build-ui.mjs"], cwd=root, check=True)
    spec = importlib.util.spec_from_file_location("release_runner", root / "scripts/bench/run.py")
    runner = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(runner)
    return runner


def compile_probe(runner, directory):
    directory.mkdir()
    (directory / "temp").mkdir()
    runner.prepare(directory)
    renderer = directory / "out/ui/renderer.js"
    instrumented = run.replace_once(renderer.read_text(encoding="utf8"),
                                    (runner.HERE / "probe.js").read_text(encoding="utf8"), PROBE)
    renderer.write_text(instrumented, encoding="utf8")
    run.build(directory)


def fixture(home):
    generate(home, "mixed")
    legacy_boards(home)
    scene = json.loads((home / "legacy.frame").read_text(encoding="utf8"))
    path = home / "fixture.frame"
    with ZipFile(home / "source.frame") as source, ZipFile(path, "x") as output:
        data = json.loads(source.read("scene.json"))
        for card in data["elements"][:4]:
            output.writestr(card["path"], source.read(card["path"]))
        data["elements"] = data["elements"][:4]
        data["elements"][0]["sourceUrl"] = "https://example.org/post/1"
        scene["elements"][-2]["path"] = data["elements"][0]["path"]
        scene["elements"][-2]["assetLabel"] = "studio.jpg"
        scene["elements"][-1]["path"] = data["elements"][0]["path"]
        data["elements"].extend(scene["elements"])
        for key in ("savedViews", "sections"):
            data[key] = scene[key]
        output.writestr("scene.json", json.dumps(data))
    return path


def round_trip(directory, source, target, *, check_alias=False):
    path = directory / "source.frame"
    shutil.copyfile(source, path)
    env = dict(os.environ, FRAME_BENCH_ID=directory.name,
               FRAME_BENCH_SETTINGS=json.dumps(dict(dir=str(directory), count=8, checkAlias=check_alias)),
               TEMP=str(directory / "temp"), TMP=str(directory / "temp"),
               WEBVIEW2_USER_DATA_FOLDER=str(directory / "webview"))
    log = directory / "events.jsonl"
    offset = log.stat().st_size if log.exists() else 0
    subprocess.run([directory / "frame-bench.exe"], env=env, cwd=directory, check=True, timeout=90)
    with log.open("rb") as stream:
        stream.seek(offset)
        event = json.loads(stream.read())
    if event != {"stage": "done", "count": 8} or source.read_bytes() != path.read_bytes():
        raise RuntimeError((directory, event))
    (directory / "saved.frame").rename(target)


def normalize(path):
    with ZipFile(path) as archive:
        data = json.loads(archive.read("scene.json"))
        for item in data["elements"]:
            if item["path"].startswith("assets/"):
                item["path"] = [Path(item["path"]).name, hashlib.sha256(archive.read(item["path"])).hexdigest()]
        return data


def main():
    parent = run.ROOT / "out/bench"
    parent.mkdir(parents=True, exist_ok=True)
    if os.name != "nt" or parent.resolve() != parent:
        raise RuntimeError("Requires Windows and workspace-local output")
    home = Path(tempfile.mkdtemp(prefix="compat-", dir=parent))
    print("Output:", home, flush=True)
    current, old = home / "new", home / "old"
    compile_probe(run, current)
    compile_probe(previous(home), old)
    before, saved, after = [home / name for name in ("before.frame", "saved.frame", "after.frame")]
    original = fixture(home)
    round_trip(current, original, before, check_alias=True)
    round_trip(old, before, saved)
    round_trip(current, saved, after)
    reference = normalize(before)
    for source, result in zip(normalize(original)["elements"], reference["elements"], strict=True):
        for key in ("path", "sourceUrl", "tags", "loopPairs", "sectionId", "groupId", "layoutId", "layoutGap",
                    "cornerRadius", "noteFill", "type", "width", "height", "x", "y", "blendMode"):
            if key in source and result.get(key) != source[key]:
                raise RuntimeError(f"Unexpected change to {key} during first save")
    if reference["elements"][-2].pop("assetLabel", None) != "studio.jpg":
        raise RuntimeError("The current renderer lost the shared filename")
    for path in (saved, after):
        if normalize(path) != reference:
            raise RuntimeError(f"Unexpected differences after saving {path}")
    print("Verified current -> 2.9.38 -> current, 8 cards. Expected loss: assetLabel on 2.9.38.")


if __name__ == "__main__":
    main()
