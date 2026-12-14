"""Offline evaluation on a pinned CC BY photo archive, with an optional explicit download."""
import argparse
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time
import urllib.request
import tarfile

os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np
import psutil
from PIL import Image, ImageEnhance
from similarity import ROOT, SHA

URL = "https://storage.googleapis.com/download.tensorflow.org/example_images/flower_photos.tgz"
ARCHIVE = "4c54ace7911aaffe13a365c34f650e71dd5bf1be0a58b464e5a7183e3e595d9c"
CLASSES = ("daisy","dandelion","roses","sunflowers","tulips")
GROUPS = ("copy","crop","color","other")
PROCESS = psutil.Process()


def memory():
    info = PROCESS.memory_info()
    return round(getattr(info,"private",info.rss)/2**20, 2)


def photos(stream):
    if hashlib.file_digest(stream,"sha256").hexdigest() != ARCHIVE:
        raise ValueError("Unexpected Flowers archive")
    stream.seek(0)
    with tarfile.open(fileobj=stream, mode="r:gz") as archive:
        credit = archive.extractfile("flower_photos/LICENSE.txt").read().decode("utf8")
        if "https://creativecommons.org/licenses/by/2.0/" not in credit:
            raise ValueError("Missing license")
        entries = [f for f in archive.getmembers() if f.isfile() and f.name.endswith(".jpg")]
        ordered = sorted(entries, key=lambda e: hashlib.sha256(e.name.encode()).digest())
        # Read in archive order, not random seeks through a gzip stream.
        chosen = {e.name for label in CLASSES for e in [
            e for e in ordered if e.name.startswith("flower_photos/"+label+"/")][:110]}
        raw = {e.name:archive.extractfile(e).read() for e in entries if e.name in chosen}
        seen = set()
        for label in CLASSES:
            count = 0
            for e in ordered:
                if e.name not in raw or not e.name.startswith("flower_photos/"+label+"/"):
                    continue
                data = raw[e.name]
                digest = hashlib.sha256(data).digest()
                if digest in seen:
                    continue
                seen.add(digest)
                name = e.name.split("/",1)[1]
                line = next(row for row in credit.splitlines() if row.startswith(name+" "))
                with Image.open(io.BytesIO(data)) as im:
                    yield label, im.convert("RGB"), line
                count += 1
                if count == 100:
                    break
            if count != 100:
                raise ValueError("Insufficient licensed examples")


def variants(images):
    cropped, tinted = [], []
    for im in images:
        w,h = im.size
        cropped.append(im.crop((round(w*.175),round(h*.175),round(w*.825),round(h*.825))))
        mono = ImageEnhance.Color(im).enhance(.2)
        tinted.append(mono.point([round(i*gain) for gain in (.7,.95,1.15) for i in range(256)]))
    return images + cropped + tinted


def evaluate(scores, labels, threshold):
    n = len(labels)
    output = {}
    mask = labels[:,None] == labels[None,:]
    for group, name in enumerate(GROUPS):
        matrix = scores[(group%3)*n:(group%3+1)*n].copy()
        if name == "other":
            np.fill_diagonal(matrix, np.inf)
        start = time.perf_counter()
        order = np.argsort(matrix,axis=1,kind="stable")[:,:10]
        values = dict(p10=round(float(np.mean(labels[order] == labels[:,None])),4),
                      rankMs=round((time.perf_counter()-start)*1000/n,4))
        if name != "other":
            values["sourceHit10"] = round(float(np.mean((order == np.arange(n)[:,None]).any(axis=1))),4)
        output[name] = values
    rejected = np.min(np.where(mask, np.inf, scores[:n]), axis=1) < threshold
    output["unrelatedHit"] = round(float(np.mean(rejected)),4)
    return output


def frame_scores(images, count):
    js = """
const fs = require('fs'), vm = require('vm');
const source = fs.readFileSync('renderer.js','utf8');
const frame = vm.runInThisContext(source.slice(source.indexOf('function paletteLab('),
  source.indexOf('function renderImagePalette(')) + fs.readFileSync('visual-search.js','utf8') + '\\nFrameVisual;');
const {rows,count} = JSON.parse(fs.readFileSync(0, 'utf8'));
const samples = rows.map(([w,h,b])=>[w,h,Buffer.from(b,'base64')]);
const start = performance.now();
const data = samples.map(([width,height,pixels])=>({width,height,...frame.descriptor(pixels)}));
const feature = performance.now();
const gallery = data.slice(0,count);
const matrix = data.map(a => gallery.map(b => frame.similarity(a,b)));
console.log(JSON.stringify({matrix, featureMs:(feature-start)/rows.length, compareMs:(performance.now()-feature)/rows.length}));
"""
    rows = [[im.width, im.height, base64.b64encode(im.resize((32,32)).convert("RGBA").tobytes()).decode()]
            for im in images]
    raw = subprocess.check_output(["node","-e",js],cwd=ROOT,input=json.dumps(dict(count=count,rows=rows)).encode())
    result = json.loads(raw)
    matrix = np.array(result.pop("matrix"), dtype=np.float64)
    return matrix, result


def model_encoder(weights):
    import onnx
    import onnxruntime as ort
    data = weights.read_bytes()
    if hashlib.sha256(data).hexdigest() != SHA:
        raise ValueError("Expected pinned MobileNetV2-12")
    model = onnx.load_from_string(data)
    embedding = model.graph.node[-1].input[0]
    model.graph.output.append(onnx.helper.make_tensor_value_info(embedding,onnx.TensorProto.FLOAT,[1,1280]))
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(model.SerializeToString(),options,providers=["CPUExecutionProvider"])
    del model, data
    input_id = session.get_inputs()[0].name

    def encode(im):
        x = (np.asarray(im.resize((224,224)))/255 - [.485,.456,.406]) / [.229,.224,.225]
        inp = x.transpose(2,0,1).astype("float32")[None]
        vec, = session.run([embedding], {input_id: inp})
        return vec.ravel()/max(np.linalg.norm(vec),1e-8)

    return encode


def model_scores(images, count, weights, cycles):
    before = memory()
    encode = model_encoder(weights)
    times, samples = [], []
    features = []
    start = time.process_time()
    for i in range(cycles):
        im = images[i%len(images)]
        t = time.perf_counter()
        vector = encode(im)
        if i < len(images):
            features.append(vector.astype("float16"))
        times.append((time.perf_counter()-t)*1000)
        if (i+1)%250 == 0:
            samples.append(memory())
    cpu = time.process_time()-start
    vectors = np.array(features).astype("float32")
    point = time.perf_counter()
    scores = 1 - vectors @ vectors[:count].T
    query = (time.perf_counter()-point)*1000/len(images)
    steady = samples[len(images)//250:]
    mid = len(steady)//2
    return scores, dict(n=cycles,medianMs=round(float(np.median(times)),3),
        p95Ms=round(float(np.percentile(times,95)),3),compareMs=round(query,4),
        cpuSeconds=round(cpu,2),privateBefore=before,privateIncrease=round(max(samples)-before,2),
        steadyDelta=round(float(np.median(steady[mid:])-np.median(steady[:mid])),2),
        vectorBytes50000=50000*1280*2,privateSamples=samples)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    choice = parser.add_mutually_exclusive_group(required=True)
    choice.add_argument("--archive", type=Path)
    choice.add_argument("--download", action="store_true")
    parser.add_argument("--model",type=Path,required=True)
    parser.add_argument("--credits",type=Path,help="Optional text file for the 500 individual credits")
    args = parser.parse_args()
    started = time.perf_counter()
    with (tempfile.TemporaryFile() if args.download else args.archive.open("rb")) as stream:
        if args.download:
            with urllib.request.urlopen(URL,timeout=90) as source:
                shutil.copyfileobj(source,stream)
            stream.seek(0)
        labels, originals, credits = zip(*photos(stream))
    if args.credits:
        with args.credits.open("x",encoding="utf8") as out:
            out.write(URL+"\nhttps://creativecommons.org/licenses/by/2.0/\n"+"\n".join(credits)+"\n")
    print(json.dumps(dict(photos=len(labels),loadSeconds=round(time.perf_counter()-started,2))),flush=True)
    indices = np.random.default_rng(928).permutation(len(labels))
    labels = np.array(labels)[indices]
    images = variants([originals[i] for i in indices])
    scores, stats = frame_scores(images,len(labels))
    print(json.dumps(dict(frame=evaluate(scores,labels,.52),stats=stats)),flush=True)
    scores, stats = model_scores(images,len(labels),args.model,10000)
    print(json.dumps(dict(mobilenet=evaluate(scores,labels,.35),stats=stats)),flush=True)


if __name__ == "__main__":
    main()
