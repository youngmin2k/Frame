"""Create a blinded, deduplicated candidate pool or score explicit reviewer choices."""
import argparse
import base64
from collections import Counter
import hashlib
import io
import json
import os
from pathlib import Path
import time
from urllib.error import URLError

os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np

SEED = "frame-review-v1:"


def key(value):
    return hashlib.sha256((SEED + value).encode()).digest()


def build_pool(records, distances):
    ids = [str(r["id"]) for r in records]
    if len(set(ids)) != len(ids) or len(ids) < 11:
        raise ValueError("Need at least eleven distinct works")
    cases = []
    for label in sorted({r["label"] for r in records}):
        group = [i for i, r in enumerate(records) if r["label"] == label]
        for index in sorted(group, key=lambda i: key(ids[i]))[:2]:
            ranked = {}
            for method, matrix in distances.items():
                row = matrix[index]
                if len(row) != len(ids) or not np.isfinite(row).all():
                    raise ValueError("Invalid distance row")
                order = sorted((i for i in range(len(ids)) if i != index),
                               key=lambda i: (row[i], ids[i]))
                ranked[method] = [ids[i] for i in order[:10]]
            candidates = set().union(*ranked.values())
            cases.append(dict(query=ids[index], ranked=ranked, candidates=sorted(
                candidates, key=lambda i: key(ids[index] + "/" + i))))
    return sorted(cases, key=lambda case: key("order/" + case["query"]))


def score(cases, choices):
    # A missing answer differs from a reviewer explicitly selecting no images.
    if not isinstance(choices, dict) or set(choices) != {c["query"] for c in cases}:
        raise ValueError("Expected one completed review for every query")
    hits = Counter()
    details = []
    for case in cases:
        chosen = choices[case["query"]]
        if (not isinstance(chosen, list) or not all(isinstance(v, str) for v in chosen)
                or len(set(chosen)) != len(chosen) or not set(chosen).issubset(case["candidates"])):
            raise ValueError("Invalid candidate selection")
        counts = {}
        for method, top in case["ranked"].items():
            if len(set(top)) != 10 or len(top) != 10 or not set(top).issubset(case["candidates"]):
                raise ValueError("Invalid ranked list")
            counts[method] = len(set(top).intersection(chosen))
        hits.update(counts)
        details.append(dict(query=case["query"], hits=counts))
    return dict(queries=len(cases), p10={k: v/(10*len(cases)) for k, v in hits.items()}, details=details)


def collect(path, refresh, split=1):
    from art_search import fetch, LABELS
    records = [json.loads(line) for line in path.read_text(encoding="utf8").splitlines()]
    records = [r for r in records if r["split"] == split]
    if (Counter(r["label"] for r in records) != Counter({label: 15 for label in LABELS})
            or len({r["sha256"] for r in records}) != 90):
        raise ValueError("Expected a Met split with 90 unique works")
    images = []
    for i, record in enumerate(records):
        identity = record["id"]
        if not isinstance(identity, str) or not identity.isascii() or not identity.isdigit():
            raise ValueError("Expected a numeric Met object identifier")
        for attempt in range(3):
            try:
                result = fetch(identity)
                break
            except (TimeoutError, URLError):
                if attempt == 2:
                    raise
                time.sleep(2**attempt)
        if not result or result[1]["title"] != record["title"] or result[1]["artist"] != record["artist"]:
            raise ValueError(f"Artwork {identity} changed or unavailable")
        if result[1]["sha256"] != record["sha256"]:
            if not refresh:
                raise ValueError(f"Image bytes changed for {identity}")
            print("New digest", identity, result[1]["sha256"], flush=True)
        record.update(result[1])
        result[0].thumbnail((512, 512))
        images.append(result[0])
        if (i+1) % 15 == 0:
            print("Verified", i+1, flush=True)
    if len({r["sha256"] for r in records}) != len(records):
        raise ValueError("Duplicate image after refresh")
    return records, images


def prepare(credits, weights, directory, refresh):
    from photo_search import frame_scores, model_encoder
    records, images = collect(credits, refresh)
    encode = model_encoder(weights)
    vectors = np.stack([encode(image) for image in images]).astype("float16").astype("float32")
    frame, _ = frame_scores(images, len(images))
    cases = build_pool(records, dict(frame=frame, mobilenet=1-vectors @ vectors.T))
    needed = {v for c in cases for v in [c["query"], *c["candidates"]]}
    thumbs = {}
    for record, image in zip(records, images):
        if record["id"] in needed:
            image.thumbnail((224, 224))
            buf = io.BytesIO()
            image.save(buf, format="WEBP", quality=73)
            thumbs[record["id"]] = base64.b64encode(buf.getvalue()).decode("ascii")
    tasks = [dict(query=c["query"], candidates=c["candidates"]) for c in cases]
    directory.mkdir()
    with (directory/"credits.jsonl").open("x", encoding="utf8") as file:
        for record in records:
            print(json.dumps(record, ensure_ascii=False), file=file)
    (directory/"review.json").write_text(json.dumps(dict(tasks=tasks, images=thumbs)), encoding="utf8")
    (directory/"key.json").write_text(json.dumps(cases), encoding="utf8")
    print(f"{len(cases)} queries, {len(needed)} images, {sum(len(c['candidates']) for c in cases)} choices")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    make = commands.add_parser("prepare")
    make.add_argument("--credits", type=Path, required=True)
    make.add_argument("--model", type=Path, required=True)
    make.add_argument("--out", type=Path, required=True)
    make.add_argument("--refresh", action="store_true",
                      help="Accept new file digests for the same public works and record changes")
    check = commands.add_parser("score")
    check.add_argument("--key", type=Path, required=True)
    check.add_argument("--choices", type=Path, required=True)
    args = parser.parse_args()
    if args.command == "prepare":
        prepare(args.credits, args.model, args.out, args.refresh)
    else:
        print(json.dumps(score(json.loads(args.key.read_text(encoding="utf8")),
                               json.loads(args.choices.read_text(encoding="utf8"))), indent=2))


if __name__ == "__main__":
    main()
