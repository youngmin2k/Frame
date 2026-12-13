"""Opt-in The Met Open Access evaluation. No board or user images are read."""
import argparse
from collections import Counter
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import tempfile
import time
from urllib.error import HTTPError
from urllib.parse import quote, urlparse
from urllib.request import urlopen

os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np
from PIL import Image
from photo_search import evaluate, frame_scores, model_scores, variants


CATALOG = ("https://media.githubusercontent.com/media/metmuseum/openaccess/"
           "183c7833db6b66300c20ea1c7768abe02540ec66/MetObjects.csv")
DIGEST = "39e4ce0db5b4d8f4ac6200b58eb1291c8697bfde76f252aea2a9abbc56ff2f71"
API = "https://collectionapi.metmuseum.org/public/collection/v1/objects/"
LABELS = ("Birds", "Dancers", "Interiors", "Moon", "Portraits", "Waterfalls")
MEDIA = ("Paintings", "Drawings", "Prints", "Photographs", "Sculpture-Bronze")
EACH = 15


def key(text):
    return hashlib.sha256(text.encode()).digest()


def candidates():
    with tempfile.TemporaryFile() as stream:
        with urlopen(CATALOG, timeout=90) as response:
            for chunk in iter(lambda: response.read(1024**2), b""):
                stream.write(chunk)
                if stream.tell() > 341_223_481:
                    raise ValueError("Catalog size changed")
        stream.seek(0)
        if hashlib.file_digest(stream, "sha256").hexdigest() != DIGEST:
            raise ValueError("Unexpected Met catalog")
        stream.seek(0)
        csv.field_size_limit(8 * 1024**2)
        rows = csv.DictReader(io.TextIOWrapper(stream, encoding="utf-8-sig", newline=""))
        for row in rows:
            tags = set(row["Tags"].split("|")).intersection(LABELS)
            if len(tags) != 1 or row["Is Public Domain"] != "True":
                continue
            label = tags.pop()
            if row["Classification"] not in (("Ceramics-Porcelain",) if label == "Birds" else MEDIA):
                continue
            identity = row["Object ID"]
            artist = row["Artist Display Name"].split("|")[0].strip().lower()
            if not artist or artist.startswith(("unidentified", "unknown", "anonymous")):
                artist = identity
            yield identity, label, artist


def fetch(identity):
    with urlopen(API + identity, timeout=20) as response:
        work = json.load(response)
    url = work.get("primaryImageSmall")
    if not url or work.get("isPublicDomain") is not True or str(work.get("objectID")) != identity:
        return None
    parsed = urlparse(url)
    if parsed.scheme != "https" or parsed.hostname != "images.metmuseum.org":
        return None
    # Some catalog paths contain literal spaces or non-ASCII characters.
    url = parsed._replace(path=quote(parsed.path, safe="/%,")).geturl()
    with urlopen(url, timeout=30) as response:
        data = response.read(8 * 1024**2 + 1)
    if len(data) > 8 * 1024**2:
        return None
    with Image.open(io.BytesIO(data), formats=["JPEG", "PNG"]) as source:
        if source.width * source.height > 8_000_000:
            return None
        image = source.convert("RGB")
    return image, dict(id=identity, title=work["title"], artist=work["artistDisplayName"],
                       url=work["objectURL"], sha256=hashlib.sha256(data).hexdigest())


def collect(records, manifest):
    result = [[], []]
    counts, seen, skipped = Counter(), set(), Counter()
    for identity, label, artist in sorted(records, key=lambda r: key(r[0])):
        split = key(artist)[0] % 2
        if counts[split, label] >= EACH or counts[artist, label] >= 2:
            continue
        try:
            pair = fetch(identity)
        except HTTPError as exc:
            if exc.code in (403, 404, 410):
                skipped[exc.code] += 1
                continue
            raise
        if not pair:
            skipped["unavailable"] += 1
            continue
        image, credit = pair
        digest = hashlib.sha256(image.resize((64,64)).tobytes()).digest()
        if digest in seen:
            continue
        seen.add(digest)
        counts[split, label] += 1
        counts[artist, label] += 1
        image.thumbnail((512, 512))
        result[split].append((label, image))
        print(json.dumps(dict(split=split, label=label, **credit), ensure_ascii=False), file=manifest, flush=True)
        if len(seen) == 2 * len(LABELS) * EACH:
            break
    print(json.dumps(dict(sizes=list(map(len, result)), skipped=skipped)), flush=True)
    if not all(len(items) == len(LABELS) * EACH for items in result):
        raise ValueError("Incomplete split. Do not score partial collections.")
    return result


def threshold_for(scores, labels):
    distances = scores[:len(labels)]
    wrong_only = np.where(labels[:, None] != labels[None, :], distances, np.inf)
    return float(np.sort(wrong_only.min(axis=1))[int(len(labels) * .05)])


def filtered(scores, labels, threshold):
    n = len(labels)
    matrix = scores[:n].copy()
    np.fill_diagonal(matrix, np.inf)
    order = np.argsort(matrix, axis=1, kind="stable")[:, :10]
    hits = (np.take_along_axis(matrix, order, axis=1) < threshold) & (labels[order] == labels[:, None])
    out = dict(relatedHit10=float(hits.any(axis=1).mean()), threshold=threshold)
    for index, name in enumerate(("copy", "crop", "color")):
        block = scores[index*n:(index+1)*n]
        top = np.argsort(block, axis=1, kind="stable")[:, :10]
        hit = (top == np.arange(n)[:, None]).any(axis=1) & (np.diag(block) < threshold)
        out[name] = float(hit.mean())
    return out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--download", action="store_true", required=True)
    parser.add_argument("--model", required=True, type=Path)
    parser.add_argument("--credits", required=True, type=Path)
    args = parser.parse_args()
    started = time.perf_counter()
    with args.credits.open("x", encoding="utf8") as manifest:
        train, test = collect(candidates(), manifest)
    print(json.dumps(dict(loadSeconds=round(time.perf_counter() - started, 2))), flush=True)
    learned = {}
    for split, items in enumerate([train, test]):
        np.random.default_rng(624 + split).shuffle(items)
        labels = np.array([label for label, _ in items])
        images = variants([image for _, image in items])
        for name, default in [("frame", .52), ("mobilenet", .35)]:
            if name == "frame":
                scores, stats = frame_scores(images, len(labels))
            else:
                scores, stats = model_scores(images, len(labels), args.model, 1000 if not split else 10000)
            if not split:
                learned[name] = threshold_for(scores, labels)
            threshold = learned[name]
            print(json.dumps(dict(split=split, method=name, stats=stats,
                                  default=evaluate(scores, labels, default),
                                  adjusted=evaluate(scores, labels, threshold),
                                  retained=filtered(scores, labels, threshold))), flush=True)


if __name__ == "__main__":
    main()
