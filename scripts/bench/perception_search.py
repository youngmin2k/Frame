"""Qualify a compact Apache-2.0 PE-Core image encoder outside the application."""
import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import csv
import gzip
import hashlib
import io
import json
import os
from pathlib import Path
from time import perf_counter
from urllib.parse import quote, urlsplit
from urllib.request import urlopen

os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np
from PIL import Image

from art_search import LABELS, filtered, threshold_for
from photo_search import ARCHIVE, evaluate, frame_scores, memory, photos, variants
from tinyclip_search import measure

WEIGHTS_SHA = "d97f3436c9bf0cf067d92954d868012df87b74d438d153e386a4d2295166c253"
CATALOG_SHA = "ea654951c5adbef3f73f2f73f58af8aa9c2954eea49dd1dca811362205003914"
SIZES = (384, 256, 224, 192, 160, 128)


def verified_file(path, digest):
    with path.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != digest:
            raise ValueError(f"Unexpected bytes in {path.name}")


def session_for(model):
    import onnxruntime as ort

    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    return ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])


def image_encoder(session):
    input_info, = session.get_inputs()
    _, channels, height, width = input_info.shape
    if channels != 3 or height != width or height not in SIZES:
        raise ValueError("Unexpected PE-Core input shape")

    def encode(image):
        pixels = np.asarray(image.resize((width, height), Image.Resampling.BILINEAR), dtype=np.float32)
        tensor = np.ascontiguousarray((pixels / 127.5 - 1).transpose(2, 0, 1)[None])
        result, = session.run(None, {input_info.name: tensor})
        vector = result.ravel()
        norm = np.linalg.norm(vector)
        if vector.size != 512 or not np.isfinite(norm) or norm == 0:
            raise ValueError("Unexpected PE-Core embedding")
        return vector / norm

    return encode


def export_and_screen(weights, directory):
    import timm
    import torch
    from onnxruntime.quantization import QuantType, quantize_dynamic

    verified_file(weights, WEIGHTS_SHA)
    torch.set_num_threads(2)
    timm.layers.set_fused_attn(False)
    rng = np.random.default_rng(624)
    images = [Image.fromarray(rng.integers(0, 256, (448, 384, 3), dtype=np.uint8)) for _ in range(8)]
    for size in SIZES:
        full = directory / f"pe-{size}.onnx"
        reduced = directory / f"pe-{size}-int8.onnx"
        if full.exists() or reduced.exists():
            raise FileExistsError(f"Use a fresh output directory for {size} px")
        model = timm.create_model(
            "vit_pe_core_tiny_patch16_384.fb", pretrained=True, img_size=size,
            pretrained_cfg_overlay={"file": str(weights.resolve())},
        ).eval()
        with torch.no_grad():
            torch.onnx.export(model, torch.zeros(1, 3, size, size), str(full),
                              dynamo=False, opset_version=17, input_names=["pixels"],
                              output_names=["embedding"])
        del model
        quantize_dynamic(full, reduced, op_types_to_quantize=["MatMul", "Gemm"],
                         weight_type=QuantType.QInt8, per_channel=True)
        reference = image_encoder(session_for(full))
        encode = image_encoder(session_for(reduced))
        agreement = min(float(reference(image) @ encode(image)) for image in images)
        del reference
        for i in range(12):
            encode(images[i % len(images)])
        times = []
        for i in range(160):
            started = perf_counter()
            encode(images[i % len(images)])
            times.append((perf_counter() - started) * 1000)
        median, p95 = np.percentile(times, [50, 95])
        size_bytes = reduced.stat().st_size
        passed = size_bytes < 20 * 2**20 and median < 10 and p95 < 25
        print(json.dumps(dict(size=size, modelBytes=size_bytes, modelHash=hashlib.sha256(
            reduced.read_bytes()).hexdigest(), minCosineToFloat=round(agreement, 4),
            medianMs=round(median, 3), p95Ms=round(p95, 3), passed=bool(passed))), flush=True)
        del encode
        if passed:
            return
    raise ValueError("No candidate passed the short CPU screen")


def met_images(manifest, catalog):
    verified_file(catalog, CATALOG_SHA)
    with manifest.open(encoding="utf8") as file:
        records = [json.loads(line) for line in file]
    expected = Counter({(split, label): 15 for split in (0, 1) for label in LABELS})
    if (Counter((r["split"], r["label"]) for r in records) != expected
            or len({r["id"] for r in records}) != 180
            or len({r["sha256"] for r in records}) != 180):
        raise ValueError("Expected the disjoint 90/90 Met galleries")
    ids = {r["id"] for r in records}
    csv.field_size_limit(8 * 1024**2)
    with gzip.open(catalog, mode="rt", encoding="utf-8-sig", newline="") as file:
        rows = {row["objectID"]: row for row in csv.DictReader(file) if row["objectID"] in ids}

    def load(record):
        row = rows[record["id"]]
        if row["isPublicDomain"] != "true" or row["artistDisplayName"] != record["artist"]:
            raise ValueError(f"Met credits changed for {record['id']}")
        url = urlsplit(row["primaryImageSmall"])
        if url.scheme != "https" or url.netloc != "images.metmuseum.org":
            raise ValueError("Expected a Met image URL")
        with urlopen(url._replace(path=quote(url.path, safe="/%,")).geturl(), timeout=25) as response:
            data = response.read(8 * 1024**2 + 1)
        if len(data) > 8 * 1024**2 or hashlib.sha256(data).hexdigest() != record["sha256"]:
            raise ValueError(f"Image bytes changed for {record['id']}")
        with Image.open(io.BytesIO(data), formats=["JPEG", "PNG"]) as source:
            if source.width * source.height > 8_000_000:
                raise ValueError("Image exceeds pixel budget")
            image = source.convert("RGB")
        image.thumbnail((512, 512))
        return record["label"], image

    with ThreadPoolExecutor(max_workers=6) as executor:
        originals = list(executor.map(load, records))
    return [[item for record, item in zip(records, originals) if record["split"] == split]
            for split in (0, 1)]


def flower_images(archive):
    verified_file(archive, ARCHIVE)
    with archive.open("rb") as file:
        originals = [(label, image) for label, image, _ in photos(file)]
    return [originals[split::2] for split in (0, 1)]


def color_then_model(color, learned, color_limit, model_limit, labels, *, missing_label_distances=None):
    count = len(labels)
    same_label = labels[:, None] == labels[None, :]

    def orders(color_rows, learned_rows, excluded, final_limit):
        for colors, distances, exclude in zip(color_rows, learned_rows, excluded):
            first = np.argsort(colors, kind="stable")
            second = np.argsort(distances, kind="stable")
            accepted = dict.fromkeys(int(i) for i in first if not exclude[i] and colors[i] < color_limit)
            for i in second:
                if len(accepted) >= 10 or distances[i] >= final_limit:
                    break
                if not exclude[i]:
                    accepted[int(i)] = None
            yield list(accepted)[:10]

    def related(order):
        return sum(labels[i] == labels[j] for i, row in enumerate(order) for j in row)

    exclude_self = np.eye(count, dtype=bool)
    originals = slice(0, count)
    ranks = list(orders(color[originals], learned[originals], exclude_self, model_limit))
    unfiltered = orders(color[originals], learned[originals], exclude_self, np.inf)
    missing_distances = learned[originals] if missing_label_distances is None else missing_label_distances
    missing = orders(color[originals], missing_distances, same_label, model_limit)
    output = dict(p10=round(related(unfiltered) / (count * 10), 4),
                  related=sum(any(labels[i] == labels[j] for j in row) for i, row in enumerate(ranks)),
                  withoutRelated=sum(bool(row) for row in missing))
    for block, name in enumerate(("copy", "crop", "color")):
        rows = slice(block * count, (block + 1) * count)
        ranks = orders(color[rows], learned[rows], np.zeros_like(exclude_self), model_limit)
        output[name] = sum(i in row for i, row in enumerate(ranks))
    return output


def score_galleries(model, name, galleries):
    encode = image_encoder(session_for(model))
    for split, originals in enumerate(galleries):
        labels, images = zip(*originals)
        labels = np.asarray(labels)
        queries = variants(list(images))
        color, _ = frame_scores(queries, len(labels))
        vectors = np.stack([encode(image) for image in queries]).astype("float16").astype("float32")
        learned = 1 - vectors @ vectors[:len(labels)].T
        if not split:
            color_limit = threshold_for(color, labels)
            model_limit = threshold_for(learned, labels)
        for method, scores, limit in (("frame", color, color_limit), ("pe", learned, model_limit)):
            quality = evaluate(scores, labels, limit)
            retained = filtered(scores, labels, limit)
            count = len(labels)
            hits = {variant: round(retained[variant] * count) for variant in ("copy", "crop", "color")}
            print(json.dumps(dict(dataset=name, split=split, method=method, count=count,
                                  p10=quality["other"]["p10"], threshold=limit,
                                  related=round(retained["relatedHit10"] * count),
                                  withoutRelated=round(quality["unrelatedHit"] * count),
                                  **hits)), flush=True)
        fallback = color_then_model(color, learned, color_limit, model_limit, labels)
        print(json.dumps(dict(dataset=name, split=split, method="frame_then_pe",
                              count=len(labels), **fallback)), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    screen = commands.add_parser("screen")
    screen.add_argument("weights", type=Path)
    screen.add_argument("directory", type=Path)
    quality = commands.add_parser("quality")
    quality.add_argument("model", type=Path)
    quality.add_argument("--met", type=Path, required=True)
    quality.add_argument("--catalog", type=Path, required=True)
    quality.add_argument("--flowers", type=Path, required=True)
    soak = commands.add_parser("soak")
    soak.add_argument("model", type=Path)
    args = parser.parse_args()
    if args.command == "screen":
        export_and_screen(args.weights, args.directory)
    elif args.command == "quality":
        score_galleries(args.model, "Flowers", flower_images(args.flowers))
        score_galleries(args.model, "Met", met_images(args.met, args.catalog))
    else:
        before = memory()
        encode = image_encoder(session_for(args.model))
        loaded = memory()
        rng = np.random.default_rng(624)
        images = [Image.fromarray(rng.integers(0, 256, (448, 384, 3), dtype=np.uint8)) for _ in range(8)]
        for i in range(12):
            encode(images[i % len(images)])
        _, stats = measure(encode, images, len(images), 10_000)
        print(json.dumps(dict(beforeModelMiB=before, afterModelMiB=loaded, **stats)), flush=True)


if __name__ == "__main__":
    main()
