"""Synthetic .frame archives matching the 85da428 audit, never a user's board."""

import hashlib
import io
import json
from pathlib import Path
import subprocess
from zipfile import ZipFile

import numpy as np
from PIL import Image


CASES = {"100": 100, "500": 500, "1000": 1000, "5000": 5000, "10000": 10000,
         "large": 640, "1080p": 16, "4k": 4, "mixed": 128}


def jpeg(seed, width=320, height=180):
    rng = np.random.default_rng(seed)
    pixels = rng.integers(0, 256, (height, width, 3), dtype=np.uint8)
    output = io.BytesIO()
    Image.fromarray(pixels).save(output, format="JPEG", quality=80)
    return output.getvalue()


def video(directory, resolution):
    import imageio_ffmpeg

    clip = directory / "clip.mp4"
    subprocess.run([
        imageio_ffmpeg.get_ffmpeg_exe(), "-loglevel", "error", "-f", "lavfi",
        "-i", "testsrc2=size=" + resolution + ":rate=30", "-t", "6", "-an",
        "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast",
        "-crf", "21", "-threads", "4", "-movflags", "+faststart", "-n", str(clip),
    ], check=True)
    data = clip.read_bytes()
    clip.unlink()
    return data


def legacy_boards(directory):
    group = "399018de-9332-4b7f-8ffe-4cc98b364611"
    layout = "34df35be-6cd7-4b62-9b27-91749f1b96ae"
    section = "23ca3422-a8fe-45df-89ac-5c10d8d365e6"
    def card(kind, path, x, **options):
        return dict(type=kind, path=path, x=x, y=40, width=180, height=100, **options)
    import base64
    image = "data:image/jpeg;base64," + base64.b64encode(jpeg(313)).decode()
    old = dict(elements=[card("dataURL", image, 0), card("text", "Đèn vàng", 240)])
    (directory / "legacy.purgif").write_text(json.dumps(old), encoding="utf8")
    scene = dict(format="frame", version=1, currentScale=0.75,
                 translate=dict(translateX=25,translateY=12),
                 sections=[dict(id=section, name="Study", collapsed=True, color="#8b5cf6",
                                box=dict(x=0,y=0,width=480,height=260))],
                 savedViews=[dict(id=group, name="Camera", x=415, y=42, scale=1.25)],
                 elements=[
        card("text", "Đèn vàng", 20, noteFill="#ffe813", textSize=19, sectionId=section, groupId=group),
        card("drawing", "", 230, points=[[0,0],[1,1]], shape="rectangle", cornerRadius=13,
             lineWidth=3, stroke="#112233", fill="#8b5cf6", sectionId=section, groupId=group),
        card("image", image, 520, layoutId=layout, layoutGap=14, tags=["Light"],
             imageView=dict(crop=dict(x=0.1,y=0.1,w=0.7,h=0.6),flipX=True,rotation=90),
             adjustments=dict(exposure=0.75),blendMode="multiply"),
        card("image", image, 714, layoutId=layout, layoutGap=14)])
    (directory / "legacy.frame").write_text(json.dumps(scene), encoding="utf8")


def generate(directory, name, quality=False):
    count = CASES[name]
    mixed = name == "large"
    clips = count if name in ("1080p", "4k") else 16 if mixed else int(name == "mixed")
    columns = 4 if clips == count else 25
    clip = video(directory, "3840x2160" if name == "4k" else "1920x1080") if clips else None
    elements = []
    if quality and name == "5000":
        from PIL import ImageCms
        icc = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB")).tobytes()
    with ZipFile(directory / "source.frame", "x") as archive:
        for i in range(count):
            kind = "video" if i >= count - clips else "image"
            if name == "mixed":
                kind = {1: "file", 2: "model", 3: "video"}.get(i, "image")
            suffix = {"image": "jpg", "file": "pdf", "model": "obj", "video": "mp4"}[kind]
            path = f"assets/{i:08d}-1234-4321-9012-987654321012/ref{i}.{suffix}"
            if kind == "file":
                output = io.BytesIO()
                cover = Image.new("RGB", (448, 252), "#8b5cf6")
                page = Image.new("RGB", (448, 252), "#d5613a")
                cover.save(output, "PDF", save_all=True, append_images=[page])
                data = output.getvalue()
            elif kind == "model":
                data = b"v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n"
            elif kind == "video":
                data = clip
            elif quality and name == "5000" and i == 2200:
                output = io.BytesIO()
                Image.new("RGB", (320, 180), "#e07a23").save(output, format="JPEG", icc_profile=icc)
                data = output.getvalue()
            else:
                data = jpeg(i, 1920, 1080) if mixed else jpeg(i)
            archive.writestr(path, data)
            card = dict(type=kind, path=path,
                        x=20 + (i % columns) * 240, y=30 + (i // columns) * 137, width=224, height=126)
            if kind == "video":
                card.update(loopPairs=[[5, 85]], loopEnabled=True, videoNotes=[dict(time=0.75, text="review")])
            if quality and name == "5000":
                card.update({
                    2100: dict(imageView=dict(crop=dict(x=.25, y=.25, w=.5, h=.5))),
                    2101: dict(blendMode="multiply"),
                    2102: dict(adjustments=dict(exposure=.75)),
                    2103: dict(palette=["#e07a23", "#ffffff"]),
                }.get(i, {}))
            elements.append(card)
        scene = dict(format="frame", version=1, packageVersion=1, currentScale=1,
                     translate=dict(translateX=0, translateY=0), elements=elements)
        archive.writestr("scene.json", json.dumps(scene))


def verify_copy(directory, count):
    with ZipFile(directory / "source.frame") as source, ZipFile(directory / "saved.frame") as saved:
        before = json.loads(source.read("scene.json"))["elements"]
        after = json.loads(saved.read("scene.json"))["elements"]
        if len(before) != count or len(after) != count:
            raise RuntimeError("Card count changed on save")
        for i, (a, b) in enumerate(zip(before, after)):
            if i == 0:
                a["x"] += 10  # one edit, reversed and redone
            if Path(a["path"]).name != Path(b["path"]).name:
                raise RuntimeError(f"Unexpected layer order at {i}")
            for key in ("adjustments", "palette", "blendMode"):
                if key in a and a[key] != b.get(key):
                    raise RuntimeError(f"Image property {key} changed at {i}")
            if "imageView" in a and a["imageView"]["crop"] != b["imageView"]["crop"]:
                raise RuntimeError(f"Crop changed at {i}")
            if any(a[key] != b[key] for key in ("type", "width", "height", "x", "y")):
                raise RuntimeError(f"Geometry changed at {i}")
            if a["type"] == "video":
                notes = [{"time": n["time"], "text": n["text"]} for n in b["videoNotes"]]
                if (a["loopPairs"], a["loopEnabled"], a["videoNotes"]) != (b["loopPairs"], b["loopEnabled"], notes):
                    raise RuntimeError(f"Loop or note changed at {i}")
            if hashlib.sha256(source.read(a["path"])).digest() != hashlib.sha256(saved.read(b["path"])).digest():
                raise RuntimeError(f"Media bytes changed at {i}")
    return count
