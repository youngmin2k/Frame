"""Measure cold and persisted Library analysis on synthetic boards in separate WebView2 processes."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
from zipfile import ZipFile

import run


PROBE = r"""
    await invoke('bench-library');
    const start = now();
    const scan = await api.scanLibrary();
    const scanned = now();
    check(scan.entries.length === count && !scan.truncated && !scan.skipped, 'Unexpected Library contents');
    const rows = scan.entries.map(indexLibraryEntry);
    const indexed = now();
    const timings = [];
    for (let i = 0; i < 9; i++) {
      const t = now();
      const result = findLibraryMatches(rows, 'study', ['study']);
      timings.push(now()-t);
      check(result.length === count, 'Query missed references');
    }
    let samples = 0, hashes = 0;
    const analyze = api.libraryAnalyze;
    api.libraryAnalyze = async (...args) => {
      const info = await analyze(...args);
      if (info.sample) samples++;
      if (info.digest) hashes++;
      return info;
    };
    const field = key => element('library-' + key);
    const visible = () => field('results').children.length && !field('open').disabled;
    const opened = now();
    boardLibrary.open();
    await until(visible, 'Opening Library failed', 60000);
    await tick();
    await tick();
    const painted = now();
    const orientation = field('rules').querySelector('[aria-label="orientation"]');
    const status = () => field('status').textContent;
    const ready = () => status().includes('of ' + count + ' references') && !status().includes('Checking');
    check(orientation, 'Missing visual filter');
    const t0 = now();
    orientation.value = 'landscape';
    orientation.dispatchEvent(new Event('change'));
    await until(ready, 'Index failed: ' + status(), 480000);
    await tick();
    await tick();
    await window.benchIndex.flush();
    const finished = now();
    const first = scan.entries.find(e => e.title === 'study0.jpg');
    const stored = window.benchIndex.get(first);
    check(stored?.digest && stored.width === 64 && stored.height === 40, 'Missing persisted digest');
    // Old revisions may still be in the bounded cache. Only the active scan
    // determines what can be searched or shown.
    const active = new Set(scan.entries.map(e => window.benchIndex.get(e)?.digest));
    check(!active.has(undefined) && active.size === count && window.benchIndex.size <= 50000,
      'Wrong active descriptor count ' + active.size);
    const records = {...stored};
    check(!records.sample && !records.board && !records.title && !records.source, 'Private content in index');
    const result = {name,count,samples,hashes,digest:stored.digest,scan:scanned-start,metadata:indexed-scanned,
      query:timings.sort((a,b)=>a-b)[4],openToRows:painted-opened,analysis:finished-t0,updated:scan.updated};
    if (name === 'rebuild') {
      const initial = samples;
      field('rebuild').click();
      await until(() => samples === count + initial && ready(), 'Index did not rebuild', 90000);
      await window.benchIndex.flush();
      check(window.benchIndex.size === count, 'Rebuild kept old descriptors');
      result.rebuilt = samples - initial;
    }
    if (count === 100) {
      const choose = (id, value) => {
        field(id).value = value;
        field(id).dispatchEvent(new Event('change'));
      };
      const activeTitle = () => field('results').querySelector('[aria-selected=true] strong')?.textContent;
      const favorite = () => field('star').getAttribute('aria-pressed') === 'true';
      check(activeTitle() === 'study0.jpg', 'Wrong initial card');
      if (name === 'cold') {
        field('star').click();
        await until(favorite, 'Favorite was not saved');
        field('name').value = 'Landscape';
        field('save').click();
      }
      const changed = name === 'replaced' || name === 'rebuild';
      check(favorite() === !changed, 'Favorite followed a replaced file');
      choose('collection','favorites');
      await until(() => changed ? !activeTitle() : activeTitle() === 'study0.jpg', 'Favorite mismatch');
      choose('collection','0');
      await until(ready, 'Collection did not restore');
      check(orientation.value === 'landscape', 'Saved filter is missing');
      choose('match','near');
      await until(() => activeTitle() && activeTitle() !== 'study0.jpg', 'No comparison result');
      const target = activeTitle();
      field('compare').click();
      const titles = [...field('pair').querySelectorAll('article strong')].map(el => el.textContent);
      check(titles.length === 2 && titles[0] === 'study0.jpg' && titles[1] === target, 'Compare target mismatch');
      field('pair').close();
      result.personal = true;
    }
    libraryDialog.close();
    await tick();
    check(!errors.length, errors.join(' / '));
    await log('libraryVisual', result);
    await log('done');
"""


def prepare(home):
    run.prepare(home)
    src = home / "src-tauri/src/main.rs"
    src.write_text(run.replace_once(src.read_text(encoding="utf8"),
        'set_root(&std::env::current_dir().map_err(err)?)?',
        'set_root(&std::env::current_dir().map_err(err)?.join("fixtures"))?'), encoding="utf8")
    js = home / "out/ui/renderer.js"
    source = js.read_text(encoding="utf8")
    source = source[:source.index("    if (lifetime) {\n      await checkLifetime();")] + PROBE + source[source.rindex("  } catch (error) {"):]
    js.write_text(source, encoding="utf8")
    tools = home / "out/ui/library-tools.js"
    tools.write_text(run.replace_once(tools.read_text(encoding="utf8"), 'const visualIndex = createLibraryVisualIndex();',
                                   'const visualIndex = window.benchIndex = createLibraryVisualIndex();'), encoding="utf8")
    subprocess.run(["node","--check",js], check=True)
    run.build(home)
    (home/"temp").mkdir()
    (home/"fixtures").mkdir()


def write_board(path, start, length, replace_first=False):
    assets = []
    with ZipFile(path,"x") as z:
        for i in range(start,start+length):
            asset = f"assets/{i:08d}-1234-4321-9012-987654321012/study{i}.jpg"
            data = run.jpeg(900001 if replace_first and not i else i,64,40)
            if i in (1,2):
                # Guarantee a visual match for each version of card zero.
                # A JPEG comment keeps source hashes and Favorites distinct.
                twin = run.jpeg(0 if i == 1 else 900001,64,40)
                data = twin[:2] + b"\xff\xfe\x00\x06twin" + twin[2:]
            z.writestr(asset,data)
            assets.append(dict(type="image",path=asset,x=i*80,y=20,width=64,height=40))
        z.writestr("scene.json",json.dumps(dict(format="frame",version=1,packageVersion=1,
            currentScale=1,translate=dict(translateX=0,translateY=0),elements=assets)))


def execute(home, name, count):
    env = dict(os.environ, FRAME_BENCH_ID=home.name, FRAME_BENCH_SETTINGS=json.dumps(dict(name=name,count=count)),
               TEMP=str(home/"temp"),TMP=str(home/"temp"),WEBVIEW2_USER_DATA_FOLDER=str(home/"webview"))
    log = home/"events.jsonl"
    offset = log.stat().st_size if log.exists() else 0
    started = time.monotonic()
    peak = 0
    with subprocess.Popen([home/"frame-bench.exe"],env=env,cwd=home) as proc:
        try:
            root = run.psutil.Process(proc.pid) if run.psutil else None
            while proc.poll() is None and time.monotonic() - started < 600:
                if root:
                    try:
                        peak = max(peak,sum(p.memory_info().private for p in [root,*root.children(recursive=True)]))
                    except run.psutil.Error:
                        pass
                time.sleep(.15)
        finally:
            if proc.poll() is None:
                proc.terminate()
    rows = [json.loads(line) for line in log.read_bytes()[offset:].splitlines()]
    if proc.returncode or not rows or rows[-1]["stage"] != "done":
        raise RuntimeError((name, rows[-1:]))
    result = next(e for e in rows if e["stage"] == "libraryVisual")
    result["peakMiB"] = round(peak/2**20,1) if peak else None
    result["idbBytes"] = sum(p.stat().st_size for p in (home/"webview").rglob("*")
                             if p.is_file() and "IndexedDB" in p.parts)
    print(json.dumps(result),flush=True)
    return result


def exercise(home,count):
    folder = home/"fixtures"
    size = min(100,count)
    for start in range(0,count,size):
        write_board(folder/f"study{start}.frame",start,size)
    cold = execute(home,"cold",count)
    assert cold["samples"] == count
    moved = folder/"moved"
    moved.mkdir()
    (folder/"study0.frame").rename(moved/"renamed.frame")
    # A rename can advance the Windows file change time. Rehashing the moved
    # board is intentional, but existing pixel descriptors must still be reused.
    renamed = execute(home,"renamed",count)
    assert renamed["samples"] == 0 and renamed["hashes"] <= size and renamed["digest"] == cold["digest"]
    warm = execute(home,"unchanged",count)
    assert warm["samples"] == warm["hashes"] == 0 and warm["digest"] == cold["digest"]
    if count == 100:
        replacement = folder/"swap.tmp"
        write_board(replacement,0,size,True)
        replacement.replace(moved/"renamed.frame")
        before = hashlib.sha256((moved/"renamed.frame").read_bytes()).digest()
        changed = execute(home,"replaced",count)
        assert changed["digest"] != cold["digest"] and changed["samples"] == 1
        rebuilt = execute(home,"rebuild",count)
        assert rebuilt["samples"] == 0 and rebuilt["rebuilt"] == count
        assert hashlib.sha256((moved/"renamed.frame").read_bytes()).digest() == before


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--count",type=int,choices=[100,10000,50000],default=100)
    args = parser.parse_args()
    parent = run.ROOT / "out/bench"
    parent.mkdir(parents=True,exist_ok=True)
    if os.name != "nt" or parent.resolve() != parent:
        raise RuntimeError("Expected Windows and a local benchmark folder")
    home = Path(tempfile.mkdtemp(prefix="visual-",dir=parent))
    print("Output:",home,flush=True)
    prepare(home)
    exercise(home,args.count)
