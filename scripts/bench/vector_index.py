"""Measure a temporary 50k-vector index. This is not part of Frame's Library."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import tempfile
import time
from urllib.request import urlopen

os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np
from photo_search import URL, memory, model_encoder, photos

WIDTH = 1280
ROW = np.dtype([("key", "S32"), ("vector", "<f2", (WIDTH,))])
BLOCK = 512


def stats(values):
    return {k: round(float(f(values)), 3) for k, f in (
        ("median", np.median), ("p95", lambda v: np.percentile(v, 95)), ("max", np.max))}


def variations(images, grid):
    # For load measurements only. All 100 views of one photograph are correlated.
    for row in range(grid):
        for col in range(grid):
            for image in images:
                width, height = image.size
                dx, dy = width // 5, height // 5
                x = round(col * dx / max(grid - 1, 1))
                y = round(row * dy / max(grid - 1, 1))
                yield image.crop((x, y, width - dx + x, height - dy + y))


def build(path, images, grid, encode):
    before = memory()
    timings, samples = [], []
    started, cpu = time.perf_counter(), time.process_time()
    record = np.empty(1, dtype=ROW)
    content = hashlib.sha256()
    with path.open("xb") as out:
        for i, image in enumerate(variations(images, grid), 1):
            key = hashlib.sha256(image.tobytes()).digest()
            start = time.perf_counter()
            vec = encode(image)
            timings.append((time.perf_counter()-start)*1000)
            if vec.shape != (WIDTH,) or not np.isfinite(vec).all():
                raise ValueError("Invalid embedding")
            record[0] = key, vec
            data = record.tobytes()
            content.update(data)
            out.write(data)
            if i % 250 == 0:
                samples.append(memory())
            if i % 10000 == 0:
                print(json.dumps(dict(written=i, privateMiB=samples[-1])), flush=True)
        out.flush()
        os.fsync(out.fileno())
    middle = len(samples)//2
    return content.digest(), dict(seconds=round(time.perf_counter()-started, 3),
        cpuSeconds=round(time.process_time()-cpu, 3), encodeMs=stats(timings),
        beforeMiB=before, sampledPeakMiB=max(samples),
        steadyDeltaMiB=round(float(np.median(samples[middle:])-np.median(samples[:middle])), 2))


def top_ten(path, count, target):
    if path.stat().st_size != ROW.itemsize * count:
        raise ValueError("Incomplete index")
    scores = np.empty(count, dtype=np.float32)
    with path.open("rb") as src:
        for first in range(0, count, BLOCK):
            batch = np.fromfile(src, dtype=ROW, count=min(BLOCK, count-first))
            vectors = batch["vector"].astype(np.float32)
            scores[first:first+len(batch)] = vectors @ target
    if not np.isfinite(scores).all():
        raise ValueError("Invalid scores")
    return np.argsort(-scores, kind="stable")[:10]


def reopen(path, count, digest):
    samples, latencies = [], []
    ids = np.linspace(0, count-1, 32, dtype=int)
    with path.open("rb") as src:
        records = []
        for idx in ids:
            src.seek(int(idx)*ROW.itemsize)
            records.append(np.fromfile(src, dtype=ROW, count=1)[0])
    cpu = time.process_time()
    for idx, record in zip(ids, records):
        start = time.perf_counter()
        matches = top_ten(path, count, record["vector"].astype(np.float32))
        latencies.append((time.perf_counter()-start)*1000)
        if idx not in matches:
            raise ValueError(f"Source not in top ten for row {idx}")
        samples.append(memory())
    cpu = time.process_time()-cpu
    with path.open("rb") as src:
        if hashlib.file_digest(src, "sha256").digest() != digest:
            raise ValueError("Index changed on disk")
    return dict(queries=len(ids), firstMs=round(latencies[0], 3), subsequentMs=stats(latencies[1:]),
                sampledPeakMiB=max(samples), cpuSeconds=round(cpu, 3))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    origin = parser.add_mutually_exclusive_group(required=True)
    origin.add_argument("--archive", type=Path)
    origin.add_argument("--download", action="store_true")
    parser.add_argument("--model", type=Path, required=True)
    parser.add_argument("--grid", type=int, choices=(1, 10), default=10)
    args = parser.parse_args()
    with (tempfile.TemporaryFile() if args.download else args.archive.open("rb")) as stream:
        if args.download:
            with urlopen(URL, timeout=90) as remote:
                shutil.copyfileobj(remote, stream)
            stream.seek(0)
        originals = [image for _, image, _ in photos(stream)]
    count = len(originals)*args.grid**2
    base = memory()
    start = time.perf_counter()
    encode = model_encoder(args.model)
    loaded = time.perf_counter()-start
    with tempfile.TemporaryDirectory(prefix="frame-vectors-") as temp:
        path = Path(temp) / "features"
        digest, generation = build(path, originals, args.grid, encode)
        queries = reopen(path, count, digest)
        print(json.dumps(dict(photos=len(originals), count=count, bytes=path.stat().st_size,
                              beforeModelMiB=base, modelLoadSeconds=round(loaded, 3),
                              generation=generation, reopen=queries)), flush=True)


if __name__ == "__main__":
    main()
