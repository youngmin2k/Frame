"""Compare a global MobileNetV2 descriptor with four pooled regions in the same pass."""
import argparse
import json
import os
from pathlib import Path
from time import perf_counter, process_time

os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np
from PIL import Image

from art_search import threshold_for
from motif_search import load, queries, score
from perception_search import color_then_model, flower_images, met_images, verified_file
from photo_search import frame_scores, memory, variants
from similarity import SHA

INDEX_ROW_BYTES = 32 + 1280 * 2 + 4 * 320
LOCAL_NEIGHBORS = 7


def unit(vectors):
    norms = np.linalg.norm(vectors, axis=-1, keepdims=True)
    return vectors / np.maximum(norms, 1e-8)


def regional_encoder(weights):
    import onnx
    import onnxruntime as ort

    verified_file(weights, SHA)
    model = onnx.shape_inference.infer_shapes(onnx.load(weights))
    pool, = (node for node in model.graph.node if node.op_type == "GlobalAveragePool")
    spatial = pool.input[0]
    activation, = (node for node in model.graph.node if spatial in node.output)
    projection, = (node for node in model.graph.node if activation.input[0] in node.output)
    bottleneck = projection.input[0]
    input_name = model.graph.input[0].name
    graph = onnx.utils.Extractor(model).extract_model([input_name], [spatial, bottleneck])
    graph_bytes = graph.SerializeToString()
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(graph_bytes, options, providers=["CPUExecutionProvider"])

    def encode(image):
        pixels = (np.asarray(image.resize((224, 224))) / 255 - [.485, .456, .406]) / [.229, .224, .225]
        tensor = pixels.transpose(2, 0, 1).astype("float32")[None]
        feature, regions = session.run([spatial, bottleneck], {input_name: tensor})
        if feature.shape != (1, 1280, 7, 7) or regions.shape != (1, 320, 7, 7):
            raise ValueError("Unexpected MobileNetV2 feature dimensions")
        whole = unit(feature[0].mean(axis=(1, 2))).astype("float16")
        parts = np.stack([regions[0, :, y:y+4, x:x+4].mean(axis=(1, 2))
                          for y in (0, 3) for x in (0, 3)])
        scale = np.maximum(np.abs(parts).max(axis=1, keepdims=True), 1e-8)
        return whole, np.rint(parts * (127 / scale)).astype("int8")

    return encode, len(graph_bytes)


def distances(encode, images, count):
    started = perf_counter()
    whole, parts = zip(*(encode(image) for image in images))
    encode_time = perf_counter() - started
    whole = np.asarray(whole, dtype=np.float32)
    parts = unit(np.asarray(parts, dtype=np.float32))
    global_distance = 1 - whole @ whole[:count].T
    joined = np.empty_like(global_distance)
    gallery = parts[:count].reshape(-1, 320)
    for first in range(0, len(parts), 128):
        chunk = parts[first:first+128]
        matches = (chunk.reshape(-1, 320) @ gallery.T).reshape(len(chunk), 4, count, 4)
        region_score = (matches.max(axis=3).mean(axis=1) + matches.max(axis=1).mean(axis=2)) / 2
        joined[first:first+len(chunk)] = (global_distance[first:first+len(chunk)] + 1 - region_score) / 2
    return global_distance, joined, dict(encodeSeconds=round(encode_time, 3),
                                       rankSeconds=round(perf_counter()-started-encode_time, 3))


def divide_by_gallery_median(matrix, excluded):
    lower = np.where(excluded, np.nan, matrix)
    return matrix / np.maximum(np.nanmedian(lower, axis=1, keepdims=True), 1e-8)


def calibrated_distances(matrix, labels):
    count = len(labels)
    excluded = np.zeros(matrix.shape, dtype=bool)
    np.fill_diagonal(excluded[:count], True)
    ranked = divide_by_gallery_median(matrix, excluded)
    without_label = divide_by_gallery_median(matrix[:count], labels[:, None] == labels[None, :])
    return ranked, without_label


def neighbor_radius(matrix, neighbors=LOCAL_NEIGHBORS):
    if matrix.shape[1] < neighbors:
        raise ValueError("Too few candidates for local scaling")
    radius = np.partition(matrix, neighbors - 1, axis=1)[:, neighbors - 1]
    if not np.isfinite(radius).all():
        raise ValueError("Too few unmasked candidates for local scaling")
    return np.maximum(radius, 1e-8)


def gallery_radius(matrix):
    gallery = matrix.copy()
    np.fill_diagonal(gallery, np.inf)
    return neighbor_radius(gallery)


def locally_scaled_distances(matrix, labels):
    count = len(labels)
    # Small float16 rounding errors can make the cosine distance negative for an exact match.
    matrix = np.maximum(matrix, 0)
    gallery = matrix[:count]
    query_neighbors = matrix.copy()
    np.fill_diagonal(query_neighbors[:count], np.inf)
    query_radius = neighbor_radius(query_neighbors)[:, None]
    candidate_radius = gallery_radius(gallery)
    both = matrix / np.sqrt(query_radius * candidate_radius)
    # A query that came from the gallery must not help estimate the density of its candidates.
    for index in range(count):
        keep = np.arange(count) != index
        radius = gallery_radius(gallery[np.ix_(keep, keep)])
        both[index, keep] = matrix[index, keep] / np.sqrt(query_radius[index] * radius)
    without_query = np.full_like(gallery, np.inf)
    without_both = np.full_like(gallery, np.inf)
    for label in np.unique(labels):
        missing = labels == label
        remaining = ~missing
        candidates = np.ix_(missing, remaining)
        distances = gallery[candidates]
        query = neighbor_radius(distances)[:, None]
        candidate = gallery_radius(gallery[np.ix_(remaining, remaining)])
        without_query[candidates] = distances / query
        without_both[candidates] = distances / np.sqrt(query * candidate)
    return (("local-query", matrix / query_radius, without_query),
            ("local-both", both, without_both))


def compare_galleries(encode, name, galleries, local_scale=False):
    limits = {}
    for split, originals in enumerate(galleries):
        labels, original_images = zip(*originals)
        labels = np.asarray(labels)
        images = variants(list(original_images))
        count = len(labels)
        frame, _ = frame_scores(images, count)
        full, regional, timing = distances(encode, images, count)
        if not split:
            color_limit = threshold_for(frame, labels)
        print(json.dumps(dict(dataset=name, split=split, encodes=len(images), **timing)), flush=True)
        for method, values in (("global", full), ("regional", regional)):
            median_scaled, without_label = calibrated_distances(values, labels)
            modes = (("absolute", values, values[:count]), ("median", median_scaled, without_label))
            if local_scale:
                modes += locally_scaled_distances(values, labels)
            for mode, ranked, missing in modes:
                if not split:
                    limits[method, mode] = threshold_for(missing, labels)
                limit = limits[method, mode]
                result = color_then_model(frame, ranked, color_limit, limit, labels,
                                          missing_label_distances=missing)
                print(json.dumps(dict(dataset=name, split=split, method=method, mode=mode,
                                      count=count, threshold=limit, **result)), flush=True)


def compare_motifs(encode, archive, labels):
    limits = [None, None]
    for split, fixture in enumerate(load(archive, labels)):
        gallery, rows = queries(fixture)
        inputs, lookup = list(gallery), []
        for kind, source, _, image in rows:
            if kind in ("whole", "copy"):
                lookup.append(source)
            else:
                lookup.append(len(inputs))
                inputs.append(image)
        full, regional, timing = distances(encode, inputs, len(gallery))
        for index, (method, matrix) in enumerate((("global", full), ("regional", regional))):
            limits[index], result = score(rows, matrix[lookup], limits[index])
            print(json.dumps(dict(dataset="Brueghel", split=split, method=method,
                                  gallery=len(gallery), encodes=len(inputs), **timing,
                                  results=result)), flush=True)


def soak(encode, model_bytes, before_model):
    rng = np.random.default_rng(624)
    images = [Image.fromarray(rng.integers(0, 256, (448, 384, 3), dtype=np.uint8)) for _ in range(8)]
    for i in range(12):
        encode(images[i % len(images)])
    warmed = memory()
    times, samples = [], []
    cpu = process_time()
    for i in range(10_000):
        started = perf_counter()
        encode(images[i % len(images)])
        times.append((perf_counter()-started)*1000)
        if (i+1) % 250 == 0:
            samples.append(memory())
    median, p95 = np.percentile(times, (50, 95))
    print(json.dumps(dict(modelBytes=model_bytes, indexBytes50000=INDEX_ROW_BYTES*50_000,
                          medianMs=round(median, 3), p95Ms=round(p95, 3),
                          cpuSeconds=round(process_time()-cpu, 2), beforeModelMiB=before_model,
                          warmedMiB=warmed, peakMiB=max(samples),
                          halfDeltaMiB=round(float(np.median(samples[20:])-np.median(samples[:20])), 2))),
          flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path)
    commands = parser.add_subparsers(dest="command", required=True)
    gallery = commands.add_parser("gallery")
    gallery.add_argument("--met", type=Path, required=True)
    gallery.add_argument("--catalog", type=Path, required=True)
    gallery.add_argument("--flowers", type=Path, required=True)
    gallery.add_argument("--local-scale", action="store_true")
    motifs = commands.add_parser("motifs")
    motifs.add_argument("--archive", type=Path, required=True)
    motifs.add_argument("--labels", type=Path, required=True)
    commands.add_parser("soak")
    args = parser.parse_args()
    before = memory()
    encode, length = regional_encoder(args.model)
    if args.command == "gallery":
        compare_galleries(encode, "Flowers", flower_images(args.flowers), args.local_scale)
        compare_galleries(encode, "Met", met_images(args.met, args.catalog), args.local_scale)
    elif args.command == "motifs":
        compare_motifs(encode, args.archive, args.labels)
    else:
        soak(encode, length, before)


if __name__ == "__main__":
    main()
