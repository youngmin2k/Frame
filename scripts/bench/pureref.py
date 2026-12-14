"""Opt-in, local PureRef 2.1.4 to Frame WebView2 interoperability test on Windows."""
import argparse
import base64
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import sqlite3
import struct
import subprocess
import tempfile
from zipfile import ZipFile

from PIL import Image
import psutil

import run
import share_offline

TEMPLATE = run.ROOT / "src-tauri/src/pur_test_data/S1_redbar-new.pur"
TEMPLATE_HASH = "be68753861ff6e922b427029160201b211c8b19a2edb3591ddc3c098b10caaaa"
PROBE = """
;(async () => {
  const invoke = (action, payload = {}) => window.__TAURI__.core.invoke('frame_request', {action, payload});
  const check = (ok, message) => { if (!ok) throw Error(message); };
  try {
    const {dir, role} = await invoke('bench-options');
    let source;
    try { source = await api.openBoard(dir + '/sample.pur'); }
    catch (error) {
      if (!['linked','nested'].includes(role) || !String(error).includes('Legacy') ||
          !String(error).includes(role === 'linked' ? 'linked images' : 'groups')) throw error;
    }
    if (['nested','linked'].includes(role)) {
      check(!source && !items.length && !boardPath, 'Unexpected partial board');
      await invoke('bench-log', {stage:'done', role, legacy:true});
      return;
    }
    check(source.importedPureRef && !source.filePath && !source.scene.skipped, 'Unsafe import');
    const turned = role === 'rotation';
    const expected = turned ? [406.25, 0, 375, 500] : [125, 93.75, 500, 375];
    async function verify() {
      const [a] = items;
      check(items.length === 1 && a.type === 'image', 'Wrong card count');
      const actual = [a.x, a.y, a.width, a.height];
      check(actual.every((v,i) => Math.abs(v - expected[i]) < 0.0001), 'Geometry ' + actual);
      const {crop, rotation} = a.imageView;
      check(crop.x === .125 && crop.y === .125 && crop.w === .5 && crop.h === .5 &&
        rotation === (turned ? 90 : 0), 'Wrong transform ' + JSON.stringify(a.imageView));
      await a.media.decode();
      check(a.media.naturalWidth === 64 && a.media.naturalHeight === 48, 'Resampled source');
      const canvas = document.createElement('canvas');
      canvas.width = turned ? 24 : 32;
      canvas.height = turned ? 32 : 24;
      const ctx = canvas.getContext('2d');
      drawImageView(ctx, a.media, a.imageView, canvas.width, canvas.height);
      return canvas.toDataURL();
    }
    loadBoard(source);
    check(!boardPath && revision !== savedRevision, 'Original board writable');
    const pixels = await verify();
    const copy = await api.saveBoard(dir+'/converted.frame', sceneSnapshot(), false);
    check(copy.diskRevision && !copy.conflict, 'Conversion failed');
    loadBoard(await api.openBoard(copy.filePath));
    check(pixels === await verify(), 'Pixels changed on reopen');
    await invoke('bench-log', {stage:'done', role, pixels});
  } catch (error) {
    await invoke('bench-log', {stage:'error', message:String(error), stack:error.stack});
  } finally { await invoke('bench-exit'); }
})();
"""


def transform(a, b, c, d, x, y):
    return (b"\0\0\0P\0" + struct.pack(">9d", a, b, 0, c, d, 0, x, y, 1)).decode("latin1")


def create_case(folder, case):
    # Construct a disposable test input from the pinned MIT fixture only.
    # Use distinct pixels so a reversed rotation or a shifted crop cannot pass.
    data = TEMPLATE.read_bytes()
    if hashlib.sha256(data).hexdigest() != TEMPLATE_HASH:
        raise RuntimeError("Unexpected test template")
    size = int.from_bytes(data[14:22], "big")
    offset = len(data) - size
    png = io.BytesIO()
    pattern = Image.new("RGB", (64, 48))
    pattern.putdata([(x * 4, y * 5, (x + y) % 256) for y in range(48) for x in range(64)])
    pattern.save(png, format="PNG")
    original = png.getvalue()
    with contextlib.closing(sqlite3.connect(":memory:")) as db:
        db.deserialize(data[size:] + data[offset:size])
        db.execute("UPDATE images SET data=?, checksum=?", (original, hashlib.md5(original).hexdigest()))
        if case in ("crop", "rotation"):
            bounds = db.execute("SELECT image_bounds FROM items_images").fetchone()[0].encode("latin1")
            points = [(-24, -18), (8, -18), (8, 6), (-24, 6), (-24, -18)]
            path = b"".join(struct.pack(">Idd", int(i != 0), x, y) for i, (x, y) in enumerate(points))
            db.execute("UPDATE items_images SET image_bounds=?", ((bounds[:26]+path+bounds[-8:]).decode("latin1"),))
            if case == "rotation":
                db.execute("UPDATE items SET transform=?", (transform(0, 15.625, -15.625, 0, 500, 375),))
        elif case == "nested":
            db.execute("UPDATE items SET parent=1")
            for idx, parent in [(1, 2), (2, -1)]:
                db.execute("""INSERT INTO items(id,parent,opacity,z,locked,transform,name,sort_order)
                    SELECT ?,?,1,?,0,?,?,sort_order FROM items WHERE id=0""",
                           (idx, parent, idx + 1, transform(1, 0, 0, 1, 4, 6), f"Group {idx}"))
                db.execute("INSERT INTO items_groups(id,lock_mode) VALUES(?,1)", (idx,))
        elif case == "linked":
            external = folder / "linked.png"
            external.write_bytes(original)
            db.execute("UPDATE images SET data=NULL,source_type=2,source=?,origin=?", (external.as_posix(),)*2)
        else:
            raise ValueError(case)
        db.commit()
        raw = db.serialize()
    if size != len(raw):
        raise ValueError("Test database size changed")
    payload = data[104:offset] + raw[offset:] + raw[:offset]
    checksum = hashlib.md5(payload).hexdigest().encode("utf-16-be")
    return data[:40] + checksum + payload, original


def round_trip(exe, home, role):
    with tempfile.TemporaryDirectory(dir=home, prefix="scene-") as temp:
        folder = Path(temp)
        data, original = create_case(folder, role)
        source = folder / "input.pur"
        target = folder / "output.pur"
        source.write_bytes(data)
        if any((p.info["name"] or "").lower() == "pureref.exe" for p in psutil.process_iter(["name"])):
            raise RuntimeError("A PureRef instance is already open. Leaving it untouched.")
        startup = subprocess.STARTUPINFO()
        startup.dwFlags |= subprocess.STARTF_USESHOWWINDOW
        startup.wShowWindow = subprocess.SW_HIDE
        # A helper can briefly inherit the working directory after PureRef exits.
        # Keep it outside the scratch scene so the linked file can go offline.
        subprocess.run([exe, "-c", f"load;{source.as_posix()}",
                        "-c", f"exportImages;{folder.as_posix()};true;sample%1",
                        "-c", f"save;{target.as_posix()}", "-c", "exit"],
                       cwd=home, startupinfo=startup, timeout=30, check=True)
        scene = target.read_bytes()
        if source.read_bytes() != data or scene[26:36].decode("utf-16-be") != "2.1.4":
            raise RuntimeError("Expected PureRef 2.1.4 and an unchanged test input")
        expected = (folder / "sample1.png").read_bytes()
        if role == "linked" and (folder / "linked.png").read_bytes() != original:
            raise RuntimeError("Linked source changed")
    # All external paths have gone away by the time Frame opens the saved copy.
    sample = home / "sample.pur"
    sample.write_bytes(scene)
    with contextlib.redirect_stdout(io.StringIO()):
        result = share_offline.execute(home, role, 0)
    if sample.read_bytes() != scene:
        raise RuntimeError("PureRef board modified")
    sample.unlink()
    saved = home / "converted.frame"
    if role in ("nested", "linked"):
        if not result["legacy"] or saved.exists():
            raise RuntimeError("Expected Legacy instructions without a partial copy")
    else:
        with ZipFile(saved) as archive:
            card, = json.loads(archive.read("scene.json"))["elements"]
            if archive.read(card["path"]) != original:
                raise RuntimeError("Original PNG changed")
        saved.unlink()
        pixels = base64.b64decode(result["pixels"].split(",")[1])
        with (Image.open(io.BytesIO(pixels)) as actual, Image.open(io.BytesIO(expected)) as ref,
              Image.open(io.BytesIO(original)) as pattern):
            turned = role == "rotation"
            size = (24, 32) if turned else (32, 24)
            if actual.size != size or ref.size != size:
                raise RuntimeError("Unexpected crop dimensions")
            # No tolerance for Frame vs the original. On this gradient the
            # PureRef 2.1.4 rotated export itself differs by up to 2/255.
            rgba = actual.convert("RGBA")
            exported = ref.convert("RGBA")
            deltas = set()
            for y in range(size[1]):
                for x in range(size[0]):
                    pos = (8+y, 29-x) if turned else (8+x, 6+y)
                    pixel = rgba.getpixel((x, y))
                    if pixel != (*pattern.getpixel(pos), 255):
                        raise RuntimeError(f"Source pixel changed at {pos}")
                    deltas.add(tuple(a-b for a, b in zip(pixel, exported.getpixel((x, y)))))
            if deltas != {(0, 0, 0, 0)} and not (turned and deltas == {(1, 1, 2, 0)}):
                raise RuntimeError("Unexpected difference from PureRef export")
            print(role, "RGBA delta vs PureRef", deltas, flush=True)
    print(role, hashlib.sha256(scene).hexdigest(), "OK", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--pureref", type=Path, required=True)
    args = parser.parse_args()
    if os.name != "nt" or not args.pureref.is_file() or args.pureref.name.lower() != "pureref.exe":
        parser.error("Requires PureRef 2.1.4 on Windows")
    parent = run.ROOT / "out/bench"
    parent.mkdir(parents=True, exist_ok=True)
    if parent.resolve() != parent or any(char in str(parent) for char in ";,"):
        raise RuntimeError("Expected workspace-local path without PureRef command separators")
    home = Path(tempfile.mkdtemp(dir=parent, prefix="puropen-"))
    print("Output:", home, flush=True)
    run.prepare(home)
    js = home / "out/ui/renderer.js"
    js.write_text(run.replace_once(js.read_text(encoding="utf8"),
                                   (run.HERE / "probe.js").read_text(encoding="utf8"), PROBE), encoding="utf8")
    main_rs = home / "src-tauri/src/main.rs"
    main_rs.write_text(run.replace_once(main_rs.read_text(encoding="utf8"),
                       'path == root.join("src-tauri/src/pur_test_data/S1_redbar.pur")',
                       'path == root.join("sample.pur")'), encoding="utf8")
    run.build(home)
    for role in ("crop", "rotation", "nested", "linked"):
        round_trip(args.pureref.resolve(), home, role)


if __name__ == "__main__":
    main()
