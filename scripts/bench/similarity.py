"""Offline comparison only. Optional manifest is an array of {file,label} relative to the manifest."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess
import time

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
SHA = "c0c3f76d93fa3fd6580652a45618618a220fced18babf65774ed169de0432ad5"


def fixtures():
    # Eleven per class. The first pair is identical. Others vary crop, color and layout.
    labels = ["circle", "square", "triangle", "cross", "stripes", "ring", "diamond", "x", "wave", "moon", "arrow", "checker"]
    for name in labels:
        for i in range(11):
            im = Image.new("RGB", (224,224), "#eeeeee")
            ink = ["#283544", "#283544", "#283544", "#283544", "#d35a58", "#158473",
                   "#6050c1", "#283544", "#283544", "#283544", "#283544"][i]
            d = ImageDraw.Draw(im)
            box = (42,42,182,182)
            if name == "circle":
                d.ellipse(box, ink)
            elif name == "square":
                d.rectangle(box, ink)
            elif name == "triangle":
                d.polygon([(112,35),(190,180),(34,180)], ink)
            elif name == "cross":
                d.rectangle((90,30,134,194),ink)
                d.rectangle((30,90,194,134),ink)
            elif name == "stripes":
                for x in range(40,180,32):
                    d.rectangle((x,42,x+14,182),ink)
            elif name == "ring":
                d.ellipse(box, outline=ink, width=28)
            elif name == "diamond":
                d.polygon([(112,30),(194,112),(112,194),(30,112)], ink)
            elif name == "x":
                d.line(box,ink,32)
                d.line((42,182,182,42),ink,32)
            elif name == "wave":
                d.line([(x,112+40*np.sin(x/14)) for x in range(30,194)],ink,18)
            elif name == "moon":
                d.ellipse(box, ink)
                d.ellipse((85,22,208,170),"#eeeeee")
            elif name == "arrow":
                d.polygon([(35,90),(115,90),(115,50),(195,112),(115,174),(115,134),(35,134)],ink)
            else:
                for j in range(16):
                    x,y = 40+36*(j%4),40+36*(j//4)
                    if (j+j//4)%2:
                        d.rectangle((x,y,x+35,y+35),ink)
            if i in (2,3):
                im = im.crop((20,5,212,195) if i == 2 else (10,30,200,170))
            if i >= 7:
                pos = [(5,5),(55,55),(10,60),(60,5)][i-7]
                bg = Image.new("RGB",(224,224),"#eeeeee")
                bg.paste(im.resize((160,160)),pos)
                im = bg
            yield name, im


def read_manifest(path):
    for row in json.loads(path.read_text(encoding="utf-8")):
        with Image.open(path.parent / row["file"]) as im:
            yield row["label"], im.convert("RGB")


def evaluate(scores, labels):
    np.fill_diagonal(scores, np.inf)
    order = np.argsort(scores, axis=1, kind="stable")[:, :10]
    print(f"P@10 = {np.mean(labels[order] == labels[:, None]):.4f}")


def run():
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--model", type=Path)
    args = parser.parse_args()
    labels, images = zip(*(read_manifest(args.manifest) if args.manifest else fixtures()))
    if len(images) < 11 or len(images) > 2000:
        raise ValueError("Use 11 to 2000 labeled examples")
    ix = np.random.default_rng(928).permutation(len(images))
    labels = np.asarray(labels)[ix]
    images = [images[i] for i in ix]
    print(f"{len(images)} images · {len(set(labels))} classes")
    js = """
const fs = require('fs'), vm = require('vm');
const source = fs.readFileSync('renderer.js','utf8');
const frame = vm.runInThisContext(source.slice(source.indexOf('function paletteLab('),
  source.indexOf('function renderImagePalette(')) + fs.readFileSync('visual-search.js','utf8') + '\\nFrameVisual;');
const images = JSON.parse(fs.readFileSync(0, 'utf8'));
const start = performance.now();
const features = images.map(([width,height,pixels])=>({width,height,...frame.descriptor(pixels)}));
console.error('Descriptor ms per image', (performance.now()-start)/images.length);
console.log(JSON.stringify(features.map(a => features.map(b=>frame.similarity(a,b)))));
"""
    pixels = [[im.width, im.height, list(im.resize((32,32)).convert("RGBA").tobytes())] for im in images]
    scores = subprocess.check_output(["node","-e",js], cwd=ROOT, input=json.dumps(pixels).encode())
    print("Frame", end=" ")
    evaluate(np.array(json.loads(scores),dtype=float), labels)
    if not args.model:
        return
    import onnx
    import onnxruntime as ort
    data = args.model.read_bytes()
    if hashlib.sha256(data).hexdigest() != SHA:
        raise ValueError("Expected the pinned MobileNetV2-12 file")
    model = onnx.load_from_string(data)
    embedding = model.graph.node[-1].input[0]
    model.graph.output.append(onnx.helper.make_tensor_value_info(embedding, onnx.TensorProto.FLOAT, [1,1280]))
    options = ort.SessionOptions()
    options.intra_op_num_threads = 2
    session = ort.InferenceSession(model.SerializeToString(), options, providers=["CPUExecutionProvider"])
    start = time.perf_counter()
    vectors = []
    for im in images:
        x = (np.asarray(im.resize((224,224)))/255 - [.485,.456,.406]) / [.229,.224,.225]
        inp = x.transpose(2,0,1).astype("float32")[None]
        vec, = session.run([embedding], {session.get_inputs()[0].name: inp})
        vectors.append(vec.ravel()/max(np.linalg.norm(vec), 1e-8))
    vectors = np.array(vectors)
    print(f"MobileNetV2 {1000*(time.perf_counter()-start)/len(images):.2f} ms/image",end=" ")
    evaluate(1 - vectors @ vectors.T, labels)


if __name__ == "__main__":
    run()
