"""Send a synthetic board to a second, offline WebView2 profile on Windows."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
from threading import Thread
from http.server import BaseHTTPRequestHandler, HTTPServer
from zipfile import ZipFile

from fixtures import generate, jpeg
from run import HERE, ROOT, build, prepare, replace_once, psutil


PROBE = """
;(async () => {
  const invoke = (action, payload = {}) => window.__TAURI__.core.invoke('frame_request', {action, payload});
  const check = (ok, reason) => { if (!ok) throw Error(reason); };
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(test, reason) {
    const start = performance.now();
    while (!test()) { check(performance.now() - start < 15000, reason); await delay(30); }
  }
  const {dir, role, port} = await invoke('bench-options');
  try {
    await delay(400);
    const loaded = await api.openBoard(dir + '/source.frame');
    loadBoard(loaded);
    if (role === 'large') {
      check(!loaded.scene.skipped && items.length === 640, 'Large board incomplete');
      const before = JSON.stringify(sceneSnapshot());
      const start = performance.now();
      const saved = await api.saveBoard(boardPath, sceneSnapshot(), true, null, true, [], true);
      const elapsed = performance.now() - start;
      check(saved.diskRevision && !saved.conflict, 'Large share failed');
      const history = await api.versions('version-list', saved.filePath);
      const scope = await invoke('bench-scope', { path: items[0].path });
      check(!history.versions.length && JSON.stringify(sceneSnapshot()) === before, 'Share mutated scene or history');
      await invoke('bench-log', { stage: 'done', role, elapsed, history: history.used,
        sessionBytes:scope.sessionBytes, cards:items.length });
      clearBoard();
      return;
    }
    const sender = role === 'sender';
    check(!loaded.scene.skipped && items.length === (sender ? 5 : role === 'return' ? 8 : 6), 'Wrong card count');
    const [image,pdf,model,clip,alias,remote] = items;
    await image.media.decode();
    const source = 'https://example.org/post/original';
    if (sender) {
      const original = JSON.stringify(sceneSnapshot());
      const scene = sceneSnapshot();
      const url = 'http://media.example.org:' + port + '/original.jpg';
      const link = {type:'image',path:url,src:url,sourceUrl:source,x:290,y:180,width:224,height:126};
      scene.elements.push(link);
      const plan = createSharePlan(scene, [...items,link], item => item.sourceUrl || item.path);
      check(shareCounts(plan).online === 1 && shareCounts(plan).embedded === 5, 'Initial counts');
      const batch = await api.startShare();
      try {
        attachShareOriginal(plan.rows[0], await api.shareSource(batch, url, 'image', true));
        const totals = shareCounts(plan);
        check(totals.embedded === 6 && !totals.online && !totals.preview, 'Final counts');
        const saved = await api.saveBoard(boardPath, plan.copy, true, null, true, [], true);
        check(saved.diskRevision && !saved.conflict, 'No detached copy');
      } finally { await api.finishShare(batch); }
      check(JSON.stringify(sceneSnapshot()) === original, 'Changed sender scene');
    } else {
      check(alias.path === image.path && alias.name === 'second.jpg', 'Lost duplicate name');
      check(remote.sourceUrl === source && !remote.path.startsWith('http'), 'Original link or local media lost');
      await remote.media.decode();
      await until(() => pdf.node.querySelector('.document-pdf-page')?.naturalWidth, 'Missing PDF');
      pdf.node.querySelector('button[title="Next page"]').click();
      await until(() => pdf.node.querySelector('.document-pdf-page')?.alt.endsWith('page 2'), 'PDF page 2 unavailable');
      await until(() => model.setOrbit, 'OBJ unavailable');
      model.setOrbit(true);
      model.setOrbit(false);
      const resources = performance.getEntriesByType('resource').map(e => decodeURIComponent(e.name));
      check(['paint.mtl','orange.png'].every(name => resources.some(url => url.endsWith(name))), 'Texture missing');
      check(clip.videoNotes.length && rangeOf(clip).join() === '5,85', 'Video annotations lost');
      setSelection([clip]);
      await until(() => clip.media.currentTime > .4 && !clip.media.paused, 'Video did not play');
      setSelection([]);
      check(items.slice(0,6).every(item => item.path.includes('board-') && !/^https?:/.test(item.path)), 'External source');
      if (role === 'return') {
        const [a,b] = items.slice(6);
        const section = organization.getData().sections.find(s => s.id === a.sectionId);
        check(a.path === 'Đèn vàng' && a.noteFill?.toLowerCase() === '#ffe813' && b.path === 'Đường phố' &&
          a.groupId && a.groupId === b.groupId && a.sectionId === b.sectionId &&
          section?.collapsed && section.name === 'Ánh sáng' && a.node.hidden && b.node.hidden,
          'Missing group, section or note after exchange');
        check(image.imageView?.crop?.w === .75 && image.x === 62, 'Geometry lost on return');
      }
    }
    await invoke('bench-log',{stage:'done',role,cards:items.length});
    clearBoard();
  } catch(error) {
    await invoke('bench-log',{stage:'error',role,message:String(error),stack:error.stack});
  } finally { await invoke('bench-exit'); }
})();
"""


def instrument(home):
    prepare(home)
    renderer = home / "out/ui/renderer.js"
    renderer.write_text(replace_once(renderer.read_text(encoding="utf8"),
                        (HERE / "probe.js").read_text(encoding="utf8"), PROBE), encoding="utf8")
    main = home / "src-tauri/src/main.rs"
    code = main.read_text(encoding="utf8")
    # Retain save_board's safety checks, replacing only the native dialog with
    # the unique destination inside this synthetic profile.
    start = code.index("    if partial || copy_only ||")
    end = code.index('    if value["otherBoards"]', start)
    code = code[:start] + """
    if partial || !share || path != std::env::current_dir().map_err(err)?.join("source.frame") {
        return Err("Expected a detached synthetic share".into());
    }
    path = std::env::current_dir().map_err(err)?.join("saved.frame");
""" + code[end:]
    code = replace_once(code, '''payload["saveAs"] == false &&
                    (path == root.join("saved.frame") || path == root.join("rejected.frame") || path == root.join("converted.frame"))''',
                        'payload["share"] == true && path == root.join("source.frame")')
    code = replace_once(code, 'input(&payload, "link") == "https://media.test/source.png"',
                        'input(&payload, "link") == format!("http://media.example.org:{}/original.jpg", std::env::var("SHARE_PORT").unwrap())')
    code = replace_once(code, 'public_link_client: remote_document::client()?,',
                        '''public_link_client: reqwest::Client::builder().no_proxy()
                            .redirect(reqwest::redirect::Policy::none())
                            .resolve("media.example.org", format!("127.0.0.1:{}", std::env::var("SHARE_PORT")?).parse()?)
                            .build()?,''')
    main.write_text(code, encoding="utf8")


def fixture(home):
    generate(home, "mixed")
    source = home / "source.frame"
    with ZipFile(source) as original, ZipFile(home / "small.frame", "x") as dest:
        scene = json.loads(original.read("scene.json"))
        cards = scene["elements"] = scene["elements"][:4]
        for i in (0, 1, 3):
            dest.writestr(cards[i]["path"], original.read(cards[i]["path"]))
        name = cards[2]["path"]
        root = name.rsplit("/", 1)[0]
        dest.writestr(name, "mtllib paint.mtl\nv 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvt 1 0\nvt 0 1\nusemtl paint\nf 1/1 2/2 3/3\n")
        dest.writestr(root + "/paint.mtl", "newmtl paint\nKd 1 1 1\nmap_Kd orange.png\n")
        from PIL import Image
        with dest.open(root + "/orange.png", "w") as output:
            Image.new("RGB", (64, 64), "#ea7819").save(output, format="PNG")
        alias = "assets/alias/second.jpg"
        dest.writestr(alias, original.read(cards[0]["path"]))
        cards.append(dict(cards[0], path=alias, y=180))
        dest.writestr("scene.json", json.dumps(scene))
    (home / "small.frame").replace(source)
    return source


def execute(home, role, port, *, options=None):
    (home / "temp").mkdir(exist_ok=True)
    log = home / "events.jsonl"
    offset = log.stat().st_size if log.exists() else 0
    env = dict(os.environ, FRAME_BENCH_ID=home.name, SHARE_PORT=str(port),
               FRAME_BENCH_SETTINGS=json.dumps(dict(role=role, port=port, **(options or {}))),
               TEMP=str(home / "temp"), TMP=str(home / "temp"), TMPDIR=str(home / "temp"),
               WEBVIEW2_USER_DATA_FOLDER=str(home / "webview"))
    if os.name != "nt":
        env.update(XDG_CACHE_HOME=str(home/"cache"), XDG_CONFIG_HOME=str(home/"config"),
                   XDG_DATA_HOME=str(home/"data"))
    if role in ("recipient", "return"):
        env["WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS"] = (
            '--disable-background-networking --proxy-server="http://127.0.0.1:9" '
            '--proxy-bypass-list="asset.localhost;tauri.localhost;localhost;127.0.0.1"')
    peak = staging = 0
    with subprocess.Popen([home / "frame-bench.exe"], cwd=home, env=env) as child:
        deadline = time.monotonic() + 120
        try:
            while child.poll() is None:
                if time.monotonic() > deadline:
                    raise TimeoutError(role)
                if psutil and role == "large":
                    try:
                        app = psutil.Process(child.pid)
                        group = [app] + app.children(recursive=True)
                        peak = max(peak, sum(p.memory_info().private for p in group))
                    except psutil.Error:
                        pass
                    for path in home.glob(".tmp*"):
                        try:
                            staging = max(staging, path.stat().st_size)
                        except FileNotFoundError:
                            pass
                time.sleep(.1)
        finally:
            if child.poll() is None:
                child.terminate()
    if child.returncode:
        raise RuntimeError((role, child.returncode))
    with log.open("rb") as stream:
        stream.seek(offset)
        event = json.loads(stream.read())
    if event["stage"] != "done" or event["role"] != role:
        raise RuntimeError(event)
    if role == "large":
        event.update(peakPrivateMiB=round(peak / 2**20, 1), sampledStagingBytes=staging)
    print(event, flush=True)
    return event


def board_digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").digest()


def assets_by_card(path):
    with ZipFile(path) as z:
        if any(e.compress_type for e in z.infolist()):
            raise RuntimeError("Unexpected compression")
        files = {}
        total = 0
        for entry in z.infolist():
            if entry.filename != "scene.json":
                with z.open(entry) as file:
                    files[entry.filename] = hashlib.file_digest(file, "sha256").digest()
                total += entry.file_size
        cards = json.loads(z.read("scene.json"))["elements"]
        return [(files[c["path"]], c.get("assetLabel") or Path(c["path"]).name) for c in cards], total, len(files)


def large_shares(home):
    (home / "source.frame").rename(home / "small-share.frame")
    generate(home, "large")
    source, saved = home / "source.frame", home / "saved.frame"
    digest = board_digest(source)
    cards, total, files = assets_by_card(source)
    for _ in range(3):
        event = execute(home, "large", 0)
        copied, packed, unique = assets_by_card(saved)
        if copied != cards or files - unique != 15 or board_digest(source) != digest:
            raise RuntimeError("Card identity, duplicate count or original changed")
        event.update(beforeBytes=total, afterBytes=packed, archive=saved.stat().st_size, unique=unique)
        with (home / "large-shares.jsonl").open("a", encoding="utf8") as out:
            print(json.dumps(event), file=out)
        saved.unlink()
    source.unlink()


def send(home):
    source = fixture(home)
    original = source.read_bytes()
    sent = jpeg(20001)

    class Media(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path != "/original.jpg":
                return self.send_error(404)
            self.send_response(200)
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Content-Length", str(len(sent)))
            self.end_headers()
            self.wfile.write(sent)

    with HTTPServer(("127.0.0.1", 0), Media) as server:
        worker = Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            execute(home, "sender", server.server_port)
        finally:
            server.shutdown()
            worker.join()
    if source.read_bytes() != original:
        raise RuntimeError("Sender changed original")
    saved = home / "saved.frame"
    with ZipFile(source) as before, ZipFile(saved) as after:
        def assets(archive):
            return [archive.read(name) for name in archive.namelist() if name.startswith("assets/")]
        old, new = assets(before), assets(after)
        if len(new) != 7 or set(new) != set(old) | {sent} or any(entry.compress_type for entry in after.infolist()):
            raise RuntimeError("Missing sidecar, duplicate payload, or changed bytes")
        print(dict(beforeBytes=sum(map(len, old)) + len(sent), afterBytes=sum(map(len, new)),
                   archive=saved.stat().st_size), flush=True)
    return saved


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--large", action="store_true", help="Measure three detached 640-card shares")
    args = parser.parse_args()
    if args.large and not psutil:
        parser.error("Install psutil for process memory sampling")
    parent = ROOT / "out/bench"
    parent.mkdir(parents=True, exist_ok=True)
    if os.name != "nt" or parent.resolve() != parent:
        raise RuntimeError("Windows and a local benchmark folder required")
    home = Path(tempfile.mkdtemp(prefix="offline-", dir=parent))
    print("Output:", home, flush=True)
    instrument(home)
    build(home)
    saved = send(home)
    source = home / "source.frame"
    digest = board_digest(saved)
    for name in ("profile", "temp", "webview"):
        (home / name).rename(home / ("sender-" + name))
    saved.replace(source)
    execute(home, "recipient", 0)
    if hashlib.sha256(source.read_bytes()).digest() != digest:
        raise RuntimeError("Recipient changed share")
    if args.large:
        large_shares(home)


if __name__ == "__main__":
    main()
