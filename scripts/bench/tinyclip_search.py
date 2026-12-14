"""Compare a compact image-only TinyCLIP encoder against the existing Met baselines."""
import argparse
import hashlib
import json
import os
from pathlib import Path
from time import perf_counter, process_time
from urllib.request import urlopen

os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np
from PIL import Image, ImageOps

from art_search import filtered, threshold_for
from artist_review import collect
from photo_search import evaluate, frame_scores, memory, model_encoder, variants

URL = ("https://huggingface.co/onnx-community/TinyCLIP-ViT-8M-16-Text-3M-YFCC15M-ONNX/"
       "resolve/9463a9c508a344c837ffefe9d724f3827bf2dc79/onnx/model_uint8.onnx")
DOWNLOAD_BYTES = 24_281_512
SHA256 = "10921310ddef06557ec1598d1260470a0a4db53f70ffe0deb60b946dcad6d27a"
MEAN = np.array([0.48145466, 0.4578275, 0.40821073], dtype=np.float32)
STD = np.array([0.26862954, 0.26130258, 0.27577711], dtype=np.float32)


def tinyclip_encoder(model):
    import onnx
    import onnxruntime as runtime

    if len(model) != DOWNLOAD_BYTES or hashlib.sha256(model).hexdigest() != SHA256:
        raise ValueError("Expected the pinned TinyCLIP uint8 export")
    # Only the visual encoder is needed. The QA input has no external weights.
    graph = onnx.utils.Extractor(onnx.load_from_string(model)).extract_model(
        ["pixel_values"], ["image_embeds"])
    image_model = graph.SerializeToString()
    options = runtime.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    session = runtime.InferenceSession(image_model, options, providers=["CPUExecutionProvider"])

    def encode(image):
        crop = ImageOps.fit(image, (224, 224), method=Image.Resampling.BICUBIC)
        pixels = np.asarray(crop, dtype=np.float32) / 255
        tensor = ((pixels - MEAN) / STD).transpose(2, 0, 1)[None]
        features, = session.run(["image_embeds"], {"pixel_values": tensor})
        vector = features.ravel()
        return vector / max(np.linalg.norm(vector), 1e-8)

    return encode, len(image_model), hashlib.sha256(image_model).hexdigest()


def measure(encode, images, count, cycles):
    before = memory()
    vectors, times, samples = [], [], []
    cpu = process_time()
    for i in range(cycles):
        started = perf_counter()
        vector = encode(images[i % len(images)])
        times.append((perf_counter() - started) * 1000)
        if i < len(images):
            vectors.append(vector)
        if (i + 1) % 250 == 0:
            samples.append(memory())
    cpu = process_time() - cpu
    matrix = np.asarray(vectors, dtype=np.float16).astype(np.float32)
    if not np.isfinite(matrix).all():
        raise ValueError("Non-finite embeddings")
    midpoint = len(samples) // 2
    return 1 - matrix @ matrix[:count].T, dict(
        cycles=cycles, cpuSeconds=round(cpu, 2), medianMs=round(float(np.median(times)), 3),
        p95Ms=round(float(np.percentile(times, 95)), 3), beforeInferenceMiB=before,
        peakInferenceMiB=max(samples), halfDeltaMiB=round(
            float(np.median(samples[midpoint:]) - np.median(samples[:midpoint])), 2),
        indexBytes50000=50_000 * (matrix.shape[1] * 2 + 32))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--met", type=Path, required=True)
    parser.add_argument("--mobilenet", type=Path, required=True)
    parser.add_argument("--credits", type=Path, required=True)
    parser.add_argument("--download", action="store_true", required=True)
    args = parser.parse_args()
    with urlopen(URL, timeout=30) as response:
        data = response.read(DOWNLOAD_BYTES+1)
    thresholds = {}
    # Load models one at a time when measuring their personal memory budgets.
    # Report runtime private bytes for the first encoder before loading another.
    base = memory()
    tinyclip, length, digest = tinyclip_encoder(data)
    del data
    print(json.dumps(dict(modelBytes=length, modelHash=digest, privateBeforeModelMiB=base,
                          privateAfterModelMiB=memory())), flush=True)
    all_images, all_labels = [], []
    with args.credits.open("x", encoding="utf8") as file:
        digests = set()
        for split in (0, 1):
            records, originals = collect(args.met, refresh=True, split=split)
            for record in records:
                if record["sha256"] in digests:
                    raise ValueError("Calibration and evaluation images overlap")
                digests.add(record["sha256"])
                print(json.dumps(record, ensure_ascii=False), file=file)
            all_images.append(variants(originals))
            all_labels.append(np.array([r["label"] for r in records]))

    def compare(method, encoder=None):
        for split, (images, labels) in enumerate(zip(all_images, all_labels)):
            if encoder is None:
                scores, stats = frame_scores(images, len(labels))
            else:
                cycles = 10_000 if split and method == "tinyclip" else 1000
                scores, stats = measure(encoder, images, len(labels), cycles)
            if not split:
                thresholds[method] = threshold_for(scores, labels)
            threshold = thresholds[method]
            print(json.dumps(dict(split=split, method=method, stats=stats,
                                  quality=evaluate(scores, labels, threshold),
                                  retained=filtered(scores, labels, threshold))), flush=True)

    compare("tinyclip", tinyclip)
    del tinyclip
    compare("mobilenet", model_encoder(args.mobilenet))
    compare("frame")


if __name__ == "__main__":
    main()
