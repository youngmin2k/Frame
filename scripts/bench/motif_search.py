"""QA-only image retrieval against ArtMiner's human-annotated Brueghel motifs."""
import argparse
from collections import defaultdict
import hashlib
import io
import json
from pathlib import Path
from time import perf_counter
from urllib.request import urlopen
from zipfile import ZipFile

from tinyclip_search import DOWNLOAD_BYTES, URL, tinyclip_encoder
import numpy as np
from PIL import Image
from photo_search import frame_scores, model_encoder, variants

ARCHIVE_SHA = "202518f2ccc91dbccb4c86996dbb5d7bc355674dc0149606269e216d3b93e2f2"
ANNOTATIONS_SHA = "f3933d8131064e13353c74dcf44ecddb9449d945bab9d07c09edbaad69db84c5"


def load(archive_path, labels_path):
    with archive_path.open("rb") as archive:
        if hashlib.file_digest(archive, "sha256").hexdigest() != ARCHIVE_SHA:
            raise ValueError("Expected the archived ArtMiner Brueghel release")
    annotations = labels_path.read_bytes()
    if hashlib.sha256(annotations).hexdigest() != ANNOTATIONS_SHA:
        raise ValueError("Use the pinned brueghelTest.json")
    boxes = defaultdict(list)
    for motif, instances in json.loads(annotations).items():
        for instance in instances:
            name, bounds = instance["query"]
            boxes[name].append((motif, tuple(bounds)))
    data, seen, found = [[], []], set(), set()
    with ZipFile(archive_path) as archive:
        for entry in sorted(archive.infolist(), key=lambda entry: entry.filename):
            if entry.is_dir():
                continue
            name = entry.filename.removeprefix("Brueghel/")
            jpeg = archive.read(entry)
            content = hashlib.sha256(jpeg).digest()
            found.add(name)
            # A byte-identical copy can never cross the split. A labelled
            # duplicate would need its annotations merged before scoring.
            if content in seen:
                if name in boxes:
                    raise ValueError(f"Duplicate labelled source: {name}")
                continue
            seen.add(content)
            with Image.open(io.BytesIO(jpeg), formats=["JPEG"]) as original:
                if original.width * original.height > 8_000_000:
                    raise ValueError("Unexpected source dimensions")
                patches = []
                for motif, (left, top, right, bottom) in boxes[name]:
                    if not (0 <= left < right <= original.width and 0 <= top < bottom <= original.height):
                        raise ValueError(f"Invalid annotated region: {name}")
                    image = original.crop((left, top, right, bottom)).convert("RGB")
                    image.thumbnail((512, 512))
                    patches.append((motif, image))
                image = original.convert("RGB")
                image.thumbnail((448, 448))
            # Use separate entire galleries and source paintings for tuning and scoring.
            split = int(hashlib.sha256(b"frame-brueghel-v1/" + content).digest()[0] >= 64)
            data[split].append((image, patches))
    if set(boxes) - found:
        raise ValueError("Missing annotated source")
    return data


def queries(gallery):
    labels = [set(motif for motif, _ in patches) for _, patches in gallery]
    images, rows = [image for image, _ in gallery], []
    for index, (image, patches) in enumerate(gallery):
        if not patches:
            continue
        positives = {i for i, motifs in enumerate(labels) if motifs & labels[index]} - {index}
        if positives:
            rows.append(("whole", index, positives, image))
        for motif, detail in patches:
            positives = {i for i, motifs in enumerate(labels) if motif in motifs} - {index}
            if positives:
                rows.append(("motif", index, positives, detail))
        original, crop, color = variants([image])
        rows.extend((kind, index, {index}, variant)
                    for kind, variant in [("copy", original), ("crop", crop), ("color", color)])
    return images, rows


def score(rows, distances, limits=None):
    if len(rows) != len(distances) or not np.isfinite(distances).all():
        raise ValueError("Unexpected distance matrix")
    ranked = defaultdict(list)
    for (kind, source, positives, _), distances in zip(rows, distances):
        order = np.argsort(distances, kind="stable")
        if kind in ("whole", "motif"):
            order = order[order != source]
        nearest_false = next(distances[i] for i in order if i not in positives)
        top = [(i in positives, distances[i]) for i in order[:10]]
        ranked[kind].append((nearest_false, top))
    if limits is None:
        # Strict inequality means at most 5% of calibration rows can emit a
        # false match when no labelled relevant work remains in the gallery.
        limits = {kind: float(sorted(false for false, _ in results)[int(len(results)*.05)])
                  for kind, results in ranked.items()}
    stats = {}
    for kind, results in ranked.items():
        limit = limits[kind]
        count = len(results)
        stats[kind] = dict(count=count, distanceLimit=limit,
            precision10=sum(hit for _, top in results for hit, _ in top)/(10*count),
            hit10=sum(any(hit for hit, _ in top) for _, top in results)/count,
            retained=sum(any(hit and distance < limit for hit, distance in top) for _, top in results)/count,
            unmatchedSuggestions=sum(false < limit for false, _ in results)/count)
    return limits, stats


def compare(name, groups, encode=None):
    limits = None
    for index, (images, rows) in enumerate(groups):
        # Whole-image queries already have gallery embeddings.
        start = perf_counter()
        additional, lookup = [], []
        for kind, source, _, image in rows:
            if kind in ("whole", "copy"):
                lookup.append(source)
            else:
                lookup.append(len(images) + len(additional))
                additional.append(image)
        inputs = images + additional
        if encode is None:
            distances, _ = frame_scores(inputs, len(images))
            distances = distances[lookup]
        else:
            vectors = np.stack([encode(image) for image in inputs]).astype(np.float16).astype(np.float32)
            distances = 1 - vectors[lookup] @ vectors[:len(images)].T
        limits, stats = score(rows, distances, limits)
        print(json.dumps(dict(split=index, method=name, gallery=len(images), encodes=len(inputs),
                              seconds=round(perf_counter()-start, 3), results=stats)), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True)
    parser.add_argument("--labels", type=Path, required=True)
    parser.add_argument("--mobilenet", type=Path, required=True)
    parser.add_argument("--download-tinyclip", action="store_true", required=True)
    args = parser.parse_args()
    fixture = load(args.archive, args.labels)
    groups = [queries(split) for split in fixture]
    compare("frame", groups)
    compare("mobilenet", groups, model_encoder(args.mobilenet))
    with urlopen(URL, timeout=30) as response:
        encoder, _, _ = tinyclip_encoder(response.read(DOWNLOAD_BYTES + 1))
    compare("tinyclip", groups, encoder)


if __name__ == "__main__":
    main()
