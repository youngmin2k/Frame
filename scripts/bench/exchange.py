"""Exchange a synthetic share across isolated Windows, Linux and macOS runners."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
from zipfile import ZipFile

import run
import share_offline as share


EDIT = """
;(async () => {
  const invoke = (action, payload = {}) => window.__TAURI__.core.invoke('frame_request', {action, payload});
  const check = (condition, message) => { if (!condition) throw Error(message); };
  async function until(predicate, message) {
    const started = performance.now();
    while (!predicate()) {
      check(performance.now() - started < 15000, message);
      await new Promise(resolve => setTimeout(resolve, 35));
    }
  }
  async function checkMedia(pdf, model, clip) {
    const media = clip.media;
    let streamed = false;
    if (navigator.platform.startsWith('Linux')) {
      const url = new URL(clip.src);
      check(url.protocol === 'http:' && url.hostname === '127.0.0.1', 'Linux media is not served on loopback');
      const head = await fetch(url, {method: 'HEAD'});
      const size = Number(head.headers.get('Content-Length'));
      check(head.ok && size > 64 && head.headers.get('Accept-Ranges') === 'bytes', 'Media metadata response failed');
      const response = await fetch(url, {headers: {Range: 'bytes=0-63'}});
      check(response.status === 206 && response.headers.get('Content-Range') === 'bytes 0-63/' + size &&
        (await response.arrayBuffer()).byteLength === 64, 'Media byte-range response failed');
      const invalid = await fetch(url, {headers: {Range: 'bytes=' + size + '-'}});
      check(invalid.status === 416, 'Out-of-range media request was accepted');
      const rejected = await fetch(new URL('local-media/invalid/invalid', url.origin));
      check(rejected.status === 404, 'Unauthorized media request was accepted');
      streamed = true;
    }
    check(media.muted && media.paused, 'Video must start muted and paused');
    const playbackEvents = [];
    for (const type of ['playing', 'pause', 'waiting', 'stalled', 'seeking', 'seeked']) {
      media.addEventListener(type, () => {
        if (playbackEvents.length < 24) playbackEvents.push([type, media.currentTime]);
      });
    }
    setSelection([clip]);
    try {
      await until(() => !media.paused && media.videoWidth && media.currentTime > .4, 'H.264 did not play');
    } catch (error) {
      const evidence = {code: media.error?.code, message: media.error?.message,
        ready: media.readyState, network: media.networkState, time: media.currentTime,
        paused: media.paused, seeking: media.seeking, visible: clip.videoVisible, playing: clip.playing,
        buffered: Array.from({length: media.buffered.length}, (_, i) => [media.buffered.start(i), media.buffered.end(i)]),
        playbackEvents,
        h264: media.canPlayType('video/mp4; codecs="avc1.42E01E"')};
      throw new Error(error.message + ': ' + JSON.stringify(evidence));
    }
    check(media.muted, 'Playback changed the default mute state');
    setPlayback(clip, false);
    await until(() => media.paused, 'Pause did not stop the video');
    seekVideo(clip, 55);
    await until(() => !media.seeking && Math.abs(media.currentTime / media.duration - .55) < .025, 'Paused seek failed');
    setPlayback(clip, true);
    await until(() => !media.paused, 'Video did not resume after seeking');
    seekVideo(clip, 95);
    await until(() => !media.seeking && media.currentTime < media.duration * .22, 'Video did not return to its loop start');
    const video = {width: media.videoWidth, height: media.videoHeight, duration: media.duration,
      loop: rangeOf(clip), streamed};
    setSelection([]);
    await until(() => media.paused, 'Video kept playing after deselection');

    let pdfError = '';
    try {
      await api.documentPage(pdf.path, 0);
    } catch (error) {
      pdfError = String(error);
    }
    check(pdfError.includes('This document format has no page preview.'), 'Unexpected PDF preview response');
    check(pdf.path.endsWith('.pdf') && pdf.node.isConnected, 'PDF attachment was lost');

    const modelResources = () => performance.getEntriesByType('resource')
      .map(entry => decodeURIComponent(entry.name))
      .map(url => url.slice(url.lastIndexOf('/') + 1))
      .filter(name => name.endsWith('.obj') || ['paint.mtl', 'orange.png'].includes(name));
    const context = model.media.getContext('2d');
    const orangePixels = () => {
      const {width, height} = model.media;
      const pixels = context.getImageData(0, 0, width, height).data;
      let count = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i+3] > 180 && pixels[i] > pixels[i+1] + 15 && pixels[i+1] > pixels[i+2] + 15) count++;
      }
      return count;
    };
    try {
      await until(() => model.setOrbit && orangePixels() > 10, 'Textured OBJ pixels did not render');
    } catch (error) {
      const evidence = {video, pdf: 'attachment', orbit: Boolean(model.setOrbit), pixels: orangePixels(),
        webgl2: Boolean(document.createElement('canvas').getContext('webgl2')),
        fallback: model.node.querySelector('.error-panel small')?.textContent, resources: modelResources()};
      throw new Error(error.message + ': ' + JSON.stringify(evidence));
    }
    const orbit = model.node.querySelector('button.model-orbit');
    orbit.click();
    check(orbit.getAttribute('aria-pressed') === 'true', 'Orbit control did not activate');
    const beforeZoom = orangePixels();
    model.node.querySelector('button[title="Zoom model in"]').click();
    await until(() => Math.abs(orangePixels() - beforeZoom) > 10, 'Model zoom did not change the preview');
    orbit.click();
    check(orbit.getAttribute('aria-pressed') === 'false', 'Orbit control did not close');
    setSelection([]);
    return {video, orangePixels: beforeZoom, modelResources: modelResources(), pdf: 'attachment'};
  }
  try {
    const {dir, verifyMedia} = await invoke('bench-options');
    const result = await api.openBoard(dir + '/source.frame');
    loadBoard(result);
    check(!result.scene.skipped && items.length === 6, 'Missing references');
    const [image,pdf,model,clip] = items;
    await image.media.decode();
    check(image.x === 20 && clip.videoNotes.length && rangeOf(clip).join() === '5,85', 'Input mismatch');
    const checked = verifyMedia ? await checkMedia(pdf, model, clip) : null;
    const before = historyState();
    image.x += 42;
    renderItem(image);
    changed(before);
    await run('undo');
    check(items[0].x === 20, 'Undo failed');
    await run('redo');
    check(items[0].x === 62, 'Redo failed');
    const scene = sceneSnapshot();
    scene.elements[0].imageView = {crop:{x:.125,y:0,w:.75,h:1}};
    const id = crypto.randomUUID(), groupId = crypto.randomUUID();
    scene.sections = [{id, name:'Ánh sáng', collapsed:true, box:{x:20,y:410,width:500,height:180}}];
    for (const [x,path] of [[40,'Đèn vàng'],[260,'Đường phố']]) {
      scene.elements.push({type:'text',path,x,y:430,width:180,height:100,groupId,sectionId:id,noteFill:'#ffe813'});
    }
    const saved = await api.saveBoard(dir+'/saved.frame', scene, false);
    check(saved.diskRevision && !saved.conflict, 'Save failed');
    loadBoard(await api.openBoard(saved.filePath));
    check(items.length === 8 && items[6].path === 'Đèn vàng' && items[7].node.hidden &&
      items[0].imageView?.crop?.w === .75 && items[0].x === 62, 'Reopened copy lost edits');
    await invoke('bench-log',{stage:'done',role:'edit',agent:navigator.userAgent,cards:items.length,media:checked});
  } catch (error) {
    await invoke('bench-log',{stage:'error',message:String(error),stack:error.stack});
  } finally { await invoke('bench-exit'); }
})();
"""


def signatures(path):
    with ZipFile(path) as z:
        if len(z.infolist()) != 8 or any(i.compress_type or i.file_size > 64 * 1024**2 for i in z.infolist()):
            raise RuntimeError("Unexpected test archive")
        media = {n: hashlib.sha256(z.read(n)).hexdigest() for n in z.namelist() if n.startswith("assets/")}
        cards = json.loads(z.read("scene.json"))["elements"][:6]
        return sorted(media.values()), [(c["type"], media[c["path"]]) for c in cards]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("role", choices=("send", "recipient", "edit", "return"))
    parser.add_argument("--verify-media", action="store_true")
    args = parser.parse_args()
    if os.name != "nt" and args.role != "edit":
        parser.error("Only the editor is platform independent")
    if args.verify_media and (args.role != "edit" or sys.platform not in ("darwin", "linux")):
        parser.error("The media check expects the Linux or macOS editor")
    parent = run.ROOT / "out/bench"
    parent.mkdir(parents=True, exist_ok=True)
    if parent.resolve() != parent:
        raise RuntimeError("Expected local benchmark folder")
    home = Path(tempfile.mkdtemp(prefix="offline-", dir=parent))
    print("Output:", home, flush=True)
    if args.role == "edit":
        run.prepare(home)
        js = home / "out/ui/renderer.js"
        js.write_text(run.replace_once(js.read_text(encoding="utf8"),
                                       (run.HERE/"probe.js").read_text(encoding="utf8"), EDIT), encoding="utf8")
    else:
        share.instrument(home)
    run.build(home)
    if args.role == "send":
        saved = share.send(home)
    else:
        source = home / "source.frame"
        incoming = parent / ("edited.frame" if args.role == "return" else "export.frame")
        if incoming.resolve() != incoming or not incoming.is_file():
            raise RuntimeError("Missing synthetic share")
        shutil.copyfile(incoming, source)
        digest = share.board_digest(source)
        if digest.hex() != os.environ["FRAME_EXCHANGE_SHA"]:
            raise RuntimeError("Unexpected handoff digest")
        before = signatures(source)
        share.execute(home, args.role, 0, options={"verifyMedia": args.verify_media})
        if share.board_digest(source) != digest:
            raise RuntimeError("Source modified")
        if args.role != "edit":
            print("Received", digest.hex(), "in a clean profile with", len(before[0]), "assets")
            return
        saved = home / "saved.frame"
        if signatures(saved) != before:
            raise RuntimeError("Source media, sidecars or layer order changed")
    name = "export.frame" if args.role == "send" else "edited.frame"
    with saved.open("rb") as data, (parent/name).open("xb") as out:
        shutil.copyfileobj(data, out)
    digest = share.board_digest(saved).hex()
    print(name, digest)
    if "GITHUB_OUTPUT" in os.environ:
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf8") as file:
            print("digest=" + digest, file=file)


if __name__ == "__main__":
    main()
