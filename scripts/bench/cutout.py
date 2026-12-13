"""Windows-only 32 MP cutout comparison. Requires both verified optional models."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
from urllib.request import urlopen

import numpy as np
from PIL import Image
import psutil

from run import HERE, ROOT


# scikit-image 0.25.2, _fetchers.py and _registry.py. NASA public domain
# portrait and Chelsea by Stefan van der Walt (CC0). No personal input files.
IMAGES = {
    "astronaut": "88431cd9653ccd539741b555fb0a46b61558b301d4110412b5bc28b5e3ea6cb5",
    "chelsea": "596aa1e7cb875eb79f437e310381d26b338a81c2da23439704a73c4651e8c4bb",
}


def fixtures(home):
    for name, digest in IMAGES.items():
        path = f"https://raw.githubusercontent.com/scikit-image/scikit-image/v0.25.2/skimage/data/{name}.png"
        with urlopen(path, timeout=30) as response:
            data = response.read(2**20)
        if hashlib.sha256(data).hexdigest() != digest:
            raise ValueError("Unexpected fixture " + name)
        size = (6400, 5000)
        with Image.open(io.BytesIO(data)) as source:
            # Preserve proportions. Pad with edge colors instead of a blank frame.
            photo = source.convert("RGB")
            scale = min(size[0] / photo.width, size[1] / photo.height)
            photo = photo.resize((round(photo.width * scale), round(photo.height * scale)))
            dx, dy = size[0] - photo.width, size[1] - photo.height
            padded = np.pad(np.asarray(photo), ((dy//2, dy-dy//2), (dx//2, dx-dx//2), (0, 0)), mode="edge")
            Image.fromarray(padded).save(home / (name + ".png"), compress_level=1)
            del padded
    # A known semi-transparent silhouette, then nearly the same RGB on an
    # opaque background. Both edges cross the tile joins in four locations.
    y, x = np.ogrid[-2000:2000, -4000:4000]
    alpha = np.clip((1.02 - np.hypot(x.astype("f") / 2650, y.astype("f") / 1700)) * 25, 0, 1)
    rgba = np.empty((4000, 8000, 4), dtype=np.uint8)
    rgba[:, :, :3] = [220, 140, 40]
    rgba[:, :, 3] = np.rint(255 * alpha)
    Image.fromarray(rgba).save(home / "soft.png", compress_level=1)
    for i, channel in enumerate([220, 140, 40]):
        rgba[:, :, i] = channel - 10 + np.rint(10 * alpha)
    rgba[:, :, 3] = 255
    Image.fromarray(rgba).save(home / "low-contrast.png", compress_level=1)
    return np.rint(255 * alpha).astype(np.uint8)


def build(home):
    src = home / "src-tauri"
    for name in ("src", "icons", "capabilities"):
        shutil.copytree(ROOT / "src-tauri" / name, src / name)
    for name in ("Cargo.lock", "Cargo.toml", "build.rs", "tauri.conf.json"):
        shutil.copy2(ROOT / "src-tauri" / name, src / name)
    for name in ("youtube.js", "youtube.css", "youtube.html", "changelog.json"):
        shutil.copy2(ROOT / name, home / name)
    shutil.copytree(ROOT / "out/ui", home / "out/ui")
    with (src / "src/remove_background.rs").open("a", encoding="utf8") as out:
        out.write("\n" + (HERE / "cutout.rs").read_text(encoding="utf8"))
    target = ROOT / "src-tauri/target"
    output = subprocess.check_output([
        "cargo", "test", "--release", "--offline", "--locked", "--bin", "frame", "--no-run",
        "--message-format=json", "--target-dir", target,
    ], cwd=src, text=True, encoding="utf8")
    artifacts = [json.loads(line) for line in output.splitlines()]
    binary, = [Path(row["executable"]) for row in artifacts if row.get("executable") and row["target"]["name"] == "frame"]
    return binary


def measure(home, name, target):
    path = home / (name + "-alpha.png")
    if not path.exists():
        return {}
    with Image.open(path) as image:
        a = np.array(image)
    path.unlink()
    h, w = a.shape
    vertical = np.abs(a[:, w//2].astype(int) - a[:, w//2-1])
    horizontal = np.abs(a[h//2].astype(int) - a[h//2-1])
    values = dict(meanJoin=round(float(np.concatenate([vertical, horizontal]).mean()), 3),
                  softPixels=int(((a > 0) & (a < 255)).sum()))
    if name not in IMAGES:
        edge = (target > 0) & (target < 255)
        values["edgeMAE"] = round(float(np.abs(a[edge].astype(int) - target[edge]).mean()), 3)
        values["maskMAE"] = round(float(np.abs(a.astype(np.int16) - target).mean()), 3)
        if name == "soft" and (a > target).any():
            raise AssertionError("Source opacity exceeded")
    return values


def compare(home, binary, target, mode, tiles):
    env = dict(os.environ, FRAME_CUTOUT_HOME=str(home), FRAME_CUTOUT_MODE=mode, FRAME_CUTOUT_TILES=str(tiles))
    with subprocess.Popen([binary, "remove_background::compare_cutout_tiles", "--exact", "--nocapture"],
                          cwd=home, env=env, stdout=subprocess.PIPE, text=True, encoding="utf8") as test:
        proc = psutil.Process(test.pid)
        peak = 0
        while test.poll() is None:
            try:
                peak = max(peak, proc.memory_info().private)
            except psutil.NoSuchProcess:
                break
            time.sleep(.025)
        log = test.communicate()[0]
        if test.returncode or "1 passed" not in log:
            raise RuntimeError(log)
    rows = [line.split(" ", 3) for line in log.splitlines() if line.startswith("RESULT ")]
    if len(rows) != 4:
        raise RuntimeError(log)
    for _, name, ms, status in rows:
        metrics = measure(home, name, target)
        print(json.dumps(dict(mode=mode, tiles=tiles, name=name, ms=float(ms), peakMiB=round(peak/2**20, 1),
                              status=status, **metrics)), flush=True)
        if not tiles and (status != "ok" or not metrics):
            raise AssertionError(f"{mode} failed to recover {name}")
        if not tiles and name == "soft" and (metrics["maskMAE"] > 10 or metrics["softPixels"] == 0):
            raise AssertionError("Lost semi-transparent silhouette")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--whole-only", action="store_true", help="Skip the experimental tile comparison")
    args = parser.parse_args()
    cache = Path(os.environ["LOCALAPPDATA"]) / "studio.frame.reference/background-removal"
    with tempfile.TemporaryDirectory(dir=ROOT / "out/bench", prefix="cutout-") as tmp:
        home = Path(tmp)
        for name in ("onnxruntime-1.32.0/onnxruntime.dll", "birefnet-lite-fp16.onnx", "u2netp.onnx"):
            copy = home / "background-removal" / name
            copy.parent.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(cache / name, copy)
        target = fixtures(home)
        originals = {p: hashlib.sha256(p.read_bytes()).digest() for p in home.glob("*.png")}
        binary = build(home)
        for mode in ("fast", "detailed"):
            for tiles in ((0,) if args.whole_only else (0, 1)):
                compare(home, binary, target, mode, tiles)
                for path, digest in originals.items():
                    if hashlib.sha256(path.read_bytes()).digest() != digest:
                        raise AssertionError("Input changed")


if __name__ == "__main__":
    main()
