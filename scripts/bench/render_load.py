"""Compare identical Frame boards with and without a local Blender Cycles render."""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time

import run
from soak_report import metrics, read


# Only the factory startup scene is loaded. Never save user preferences or images.
RENDER = """
import bpy, json, time
from pathlib import Path
scene = bpy.context.scene
scene.render.engine = 'CYCLES'
prefs = bpy.context.preferences.addons['cycles'].preferences
prefs.compute_device_type = 'OPTIX'
prefs.refresh_devices()
chosen = next(d for d in prefs.devices if d.type == 'OPTIX')
for device in prefs.devices:
    device.use = device.id == chosen.id
scene.cycles.device = 'GPU'
scene.cycles.samples = 32
scene.cycles.use_adaptive_sampling = False
scene.cycles.use_denoising = False
scene.render.resolution_x = 1280
scene.render.resolution_y = 720
scene.render.resolution_percentage = 100
bpy.ops.mesh.primitive_plane_add(size=20, location=(0, 0, -1))
stop = Path('stop-render')
deadline = time.monotonic() + 420
with open('renders.jsonl', 'x') as log:
    while not stop.exists() and time.monotonic() < deadline:
        start = time.time_ns() // 1000000
        if 'FINISHED' not in bpy.ops.render.render(write_still=False):
            raise RuntimeError('Cycles failed')
        print(json.dumps(dict(start=start, end=time.time_ns()//1000000,
              gpu=chosen.name, blender=bpy.app.version_string)), file=log, flush=True)
        time.sleep(.20)
"""


@contextlib.contextmanager
def rendering(blender, home):
    env = dict(os.environ, BLENDER_USER_RESOURCES=str(home / "blender-user"),
               TEMP=str(home / "temp"), TMP=str(home / "temp"))
    with (home / "blender.log").open("xb") as output, subprocess.Popen(
            [blender, "--background", "--factory-startup", "--disable-autoexec", "--threads", "2",
             "--python-exit-code", "2", "--python-expr", RENDER],
            env=env, cwd=home, stdout=output, stderr=subprocess.STDOUT,
            creationflags=subprocess.CREATE_NO_WINDOW) as child:
        try:
            log = home / "renders.jsonl"
            until = time.monotonic() + 90
            while not log.exists() or not log.stat().st_size:
                if child.poll() is not None or time.monotonic() >= until:
                    raise RuntimeError("No completed OptiX render. Check blender.log")
                time.sleep(.2)
            yield
            if child.poll() is not None:
                raise RuntimeError("Blender stopped during the test")
        finally:
            (home / "stop-render").touch()
            try:
                child.wait(timeout=20)
            except subprocess.TimeoutExpired:
                child.kill()
                raise
    if child.returncode:
        raise RuntimeError("Blender failed. Check blender.log")


def sample(home, name, active, cycles):
    events = home / "events.jsonl"
    offset = events.stat().st_size if events.exists() else 0
    args = argparse.Namespace(fit_all=False, overlay=False, soak_minutes=0,
                              lifetime_cycles=cycles, timeout=150)
    source = home / "source.frame"
    with source.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    tag = name + ("-render" if active else "-reference")
    trace = home / (tag + ".csv")
    with trace.open("xb") as out, subprocess.Popen([
            "nvidia-smi", "--query-gpu=utilization.gpu,memory.used", "--format=csv,noheader,nounits",
            "--id=0", "--loop=1"], stdout=out, creationflags=subprocess.CREATE_NO_WINDOW) as sampler:
        try:
            run.execute(home, name, args)
        finally:
            if sampler.poll() is None:
                sampler.terminate()
    gpu = [list(map(int, line.split(","))) for line in trace.read_text().splitlines()]
    with events.open("rb") as stream:
        stream.seek(offset)
        records = [json.loads(line) for line in stream]
    videos = [row for row in records if row["stage"] == "video"]
    controls = [row for row in records if row["stage"] == "controls"]
    closed = [row for row in records if row.get("phase") == "closed"]
    if not gpu or any(len(rows) != cycles for rows in (videos, controls, closed)):
        raise RuntimeError(f"Incomplete playback or GPU sample for {tag}")
    first, last = records[0]["at"], records[-1]["at"]
    renders = []
    if active:
        with (home / "renders.jsonl").open() as stream:
            completed = (json.loads(line) for line in stream if line.endswith("\n"))
            renders = [r for r in completed if first <= r["end"] <= last]
        if not renders:
            raise RuntimeError("No Blender render completed during playback")
    summary = read(home / "summary.jsonl")[-1]
    result = dict(tag=tag, sha256=digest, cycles=cycles, renders=len(renders),
                  renderer=renders[0]["gpu"] if renders else None,
                  blender=renders[0]["blender"] if renders else None,
                  gpuPercent=metrics([p for p, _ in gpu]), vramMiB=metrics([m for _, m in gpu]),
                  groupMs=metrics([v["groupMs"] for v in videos]), peakPrivateMiB=summary["peakPrivateMiB"],
                  **{key: sum(v[key] for v in videos) for key in
                     ("dropped", "total", "startupDropped", "startupTotal")})
    with (home / "comparison.jsonl").open("a") as stream:
        print(json.dumps(result), file=stream)
    print(json.dumps(result), flush=True)
    return digest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--blender", type=Path, required=True)
    parser.add_argument("--cycles", type=int, default=4, choices=range(1, 9))
    args = parser.parse_args()
    if os.name != "nt" or not args.blender.is_file() or not run.psutil or not shutil.which("nvidia-smi"):
        parser.error("Requires Windows, Blender, psutil and a single NVIDIA GPU with OptiX")
    if len(subprocess.check_output(["nvidia-smi", "-L"], text=True).splitlines()) != 1:
        parser.error("Specify a machine with one NVIDIA GPU to avoid sampling another adapter")
    parent = run.ROOT / "out/bench"
    parent.mkdir(parents=True, exist_ok=True)
    if parent.resolve() != parent:
        raise RuntimeError("Expected local benchmark directory")
    home = Path(tempfile.mkdtemp(prefix="render-", dir=parent))
    print("Output:", home, flush=True)
    run.prepare(home, lifetime=True)
    run.build(home)
    (home / "temp").mkdir()
    (home / "outside.jpg").write_bytes(run.jpeg(10001))
    boards = {}
    for name in ("1080p", "4k"):
        run.generate(home, name)
        boards[name] = home / (name + ".frame")
        (home / "source.frame").rename(boards[name])

    def compare(name, active):
        source = home / "source.frame"
        boards[name].rename(source)
        try:
            return sample(home, name, active, args.cycles)
        finally:
            source.rename(boards[name])

    first = compare("1080p", False)
    with rendering(args.blender.resolve(), home):
        if compare("1080p", True) != first:
            raise RuntimeError("1080p input changed")
        second = compare("4k", True)
    time.sleep(4)
    if compare("4k", False) != second:
        raise RuntimeError("4K input changed")
    for board in boards.values():
        board.unlink()


if __name__ == "__main__":
    main()
