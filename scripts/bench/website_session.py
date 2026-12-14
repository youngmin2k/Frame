"""Windows WebView2 smoke test for in-canvas interaction with a public website."""
import os
import tempfile
from pathlib import Path

import run
from share_offline import execute

PAGE = "https://www.w3.org/TR/WCAG22/"

PROBE = """
;(async () => {
  const invoke = (action, payload = {}) => window.__TAURI__.core.invoke('frame_request', { action, payload });
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  const require = (ok, message) => { if (!ok) throw Error(message); };
  async function until(test, message) {
    const started = performance.now();
    while (!test()) {
      require(performance.now() - started < 18000, message);
      await delay(50);
    }
  }
  function key(target, value, code, keyCode, modifiers = {}) {
    target.dispatchEvent(new KeyboardEvent('keydown', {
      key: value, code, keyCode, bubbles: true, cancelable: true, ...modifiers,
    }));
    target.dispatchEvent(new KeyboardEvent('keyup', {
      key: value, code, keyCode, bubbles: true, cancelable: true, ...modifiers,
    }));
  }
  try {
    const {role, url} = await invoke('bench-options');
    loadBoard({
      scene: {elements: [{type:'website', path:url, name:'WCAG 2.2', x:80, y:30, width:800, height:450}],
        currentScale:1, translate:{translateX:0, translateY:0}},
    });
    const [item] = items;
    require(item.websitePreview, 'Website card was not mounted');
    const preview = item.websitePreview;
    await until(() => preview.querySelector('.website-snapshot')?.naturalWidth || preview.title,
      'No snapshot or fallback');
    if (!preview.querySelector('.website-snapshot') && preview.title) {
      await api.captureWebsite(url).catch(error => { throw Error(preview.title + '. ' + error); });
    }
    require(preview.querySelector('.website-snapshot')?.naturalWidth, preview.title || 'No snapshot');
    item.node.dispatchEvent(new PointerEvent('pointerenter'));
    const live = () => preview.querySelector('.website-live');
    await until(() => live()?.width || preview.title, 'No live frame or fallback');
    require(live()?.width === 960, preview.title || 'Unexpected live frame width');
    await delay(500);
    preview.focus({preventScroll:true});
    require(document.activeElement === preview, 'Website focus unavailable');
    const camera = {...view};
    const shortcut = {ctrlKey:true, altKey:true};
    key(preview, 'k', 'KeyK', 75, shortcut);
    await delay(200);
    require(tool === 'select', 'Website triggered a Frame shortcut');
    const sample = () => {
      const canvas = live();
      const pixel = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
      return Array.from({length:180}, (_, i) => {
        const offset = (i % 15 * 60 + (Math.trunc(i / 15) * 40 + 20) * canvas.width) * 4;
        return [pixel[offset], pixel[offset + 1], pixel[offset + 2]];
      }).flat();
    };
    const contentChanged = before => sample().filter((v,i) => Math.abs(v-before[i]) > 30).length > 20;
    const before = sample();
    key(preview, 'PageDown', 'PageDown', 34);
    await until(() => contentChanged(before), 'PageDown did not repaint the public page');
    await delay(550);
    const afterKey = sample();
    const rect = preview.getBoundingClientRect();
    preview.dispatchEvent(new WheelEvent('wheel', {bubbles:true, cancelable:true, deltaY:610,
      clientX:rect.left + rect.width / 2, clientY:rect.top + rect.height / 2}));
    await until(() => contentChanged(afterKey), 'Wheel did not repaint the public page');
    require(Object.keys(camera).every(k => camera[k] === view[k]), 'Website input changed the board camera');
    key(preview, 'Escape', 'Escape', 27);
    require(!live() && document.activeElement === board, 'Escape did not return focus to canvas');
    key(board, 'k', 'KeyK', 75, shortcut);
    require(tool === 'pen', 'Custom shortcut unavailable after Escape');
    clearBoard();
    let windows = await invoke('bench-website-windows');
    const started = performance.now();
    while (windows) {
      require(performance.now() - started < 5000, 'Website WebView stayed open after clearing board');
      await delay(100);
      windows = await invoke('bench-website-windows');
    }
    await invoke('bench-log', {stage:'done', role, url, snapshot:true, keyboard:true, wheel:true,
       escape:true, windows, agent:navigator.userAgent});
  } catch (error) {
    await invoke('bench-log', {stage:'error', message:String(error), stack:error.stack});
  } finally { await invoke('bench-exit'); }
})();
"""


def main():
    if os.name != "nt":
        raise SystemExit("Windows with WebView2 is required")
    parent = run.ROOT / "out/bench"
    parent.mkdir(parents=True, exist_ok=True)
    if parent.resolve() != parent:
        raise RuntimeError("Expected local benchmark directory")
    directory = Path(tempfile.mkdtemp(prefix="website-", dir=parent))
    print("Output:", directory, flush=True)
    run.prepare(directory)
    js = directory / "out/ui/renderer.js"
    source = run.replace_once(js.read_text(encoding="utf8"), (run.HERE/"probe.js").read_text(encoding="utf8"), PROBE)
    source = run.replace_once(source, "const shortcuts = createFrameShortcuts(",
        "localStorage.setItem('frame.keyboard-shortcuts',JSON.stringify({pen:'Mod+Alt+K'}));\n"
        "const shortcuts = createFrameShortcuts(")
    js.write_text(source, encoding="utf8")
    backend = directory / "src-tauri/src/main.rs"
    source = backend.read_text(encoding="utf8")
    permit = f'''        "website-preview" if input(&payload, "link") == "{PAGE}" => {{}}
        "website-live-open" if input(&payload, "link") == "{PAGE}" && payload["id"] == 1 => {{}}
        "website-live-control" if payload["id"] == 1 => {{}}
        "bench-website-windows" => {{}}
'''
    fallback = '        _ => return Err("Disabled in benchmark".into()),'
    guard = run.replace_once(run.GUARD, fallback, permit + fallback)
    source = run.replace_once(source, run.GUARD, guard)
    source = run.replace_once(source, run.ACTIONS, '''        "bench-website-windows" => Ok(json!(app.webview_windows().keys()
            .filter(|name| name.starts_with("website-preview-")).count())),
''' + run.ACTIONS)
    backend.write_text(source, encoding="utf8")
    run.build(directory)
    execute(directory, "website", 0, options={"url": PAGE})


if __name__ == "__main__":
    main()
