"""Windows-only isolated interaction and dialog ownership checks."""
import argparse
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

from PIL import Image
import run


GUARD = '''        "bench-size" | "bench-monitors" | "select-board" => {}
        "window-action" if input(&payload,"action") == "pin" => {}
        "save-board" if payload["benchCancel"] == true && payload["saveAs"] == true && input(&payload, "path") == "" => {}
'''

SIZE = '''        "bench-size" => {
            let (w,h) = if payload["small"] == true { (520,440) } else { (1366,768) };
            window.set_size(tauri::LogicalSize::new(w,h)).map_err(err)?;
            Ok(json!(window.hwnd().map_err(err)?.0 as usize))
        }
        "bench-monitors" => {
            let monitors = window.available_monitors().map_err(err)?;
            if let Some(index) = payload["index"].as_u64() {
                let monitor = monitors.get(usize::try_from(index).map_err(err)?).ok_or("Missing monitor")?;
                let work = monitor.work_area();
                window.set_position(tauri::PhysicalPosition::new(work.position.x + 20, work.position.y + 20)).map_err(err)?;
                Ok(json!({"x":work.position.x,"y":work.position.y,"width":work.size.width,"height":work.size.height,
                    "scale":monitor.scale_factor()}))
            } else {
                Ok(json!({"hwnd":window.hwnd().map_err(err)?.0 as usize,
                    "count":monitors.len(),"scale":window.scale_factor().map_err(err)?,
                    "position":window.outer_position().map_err(err)?,
                    "pinned":window.is_always_on_top().map_err(err)?}))
            }
        }
'''

PROBE = '''
    const keyAt = (target, key, code, options = {}) => target.dispatchEvent(
      new KeyboardEvent('keydown', { key, code, bubbles: true, cancelable: true, ...options }));
    const checkDialogs = async (scope, hwnd) => {
      await log('dialog-scope', {scope, hwnd});
      const open = await invoke('select-board');
      check(open == null, 'Open did not cancel');
      const save = await invoke('save-board', { path:'', benchCancel:true, saveAs:true });
      check(save == null, 'Save did not cancel');
      check((await invoke('window-state')).pinned, 'Dialog changed pin');
    };
    await document.fonts.ready;
    if ((await invoke('bench-options')).monitors) {
      await openSource();
      const card = items[0];
      setSelection([card]);
      const camera = {...view};
      const initial = await invoke('bench-monitors');
      check(initial.count >= 2, 'Two active displays are required');
      if (!initial.pinned) await invoke('window-action', {action:'pin'});
      const screens = [];
      for (const [leg, index] of [0, 1, 0].entries()) {
        const expected = await invoke('bench-monitors', {index});
        const started = performance.now();
        let current;
        do {
          current = await invoke('bench-monitors');
          if (current.position.x === expected.x + 20 && current.position.y === expected.y + 20 &&
              current.scale === expected.scale && Math.abs(devicePixelRatio - expected.scale) < .01) break;
          check(performance.now() - started < 5000, 'Monitor or DPI did not update');
          await delay(50);
        } while (true);
        check(current.pinned && sameCamera(view, camera) && selected.has(card),
          'Move changed pin, camera or selection');
        element('selection-more').click();
        const menu = element('selection-menu');
        await until(() => menu.matches(':popover-open'), 'Selection menu did not open');
        await tick();
        const box = menu.getBoundingClientRect();
        check(box.width > 0 && box.height > 0 && box.left >= -1 && box.top >= -1 &&
          box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1, 'Selection menu escaped the viewport');
        menu.hidePopover();
        const crop = element('image-crop');
        const original = card.imageView;
        await editImageView(card, 'image-crop');
        await tick();
        const outline = crop.querySelector('.crop-outline');
        const width = outline.getBoundingClientRect().width;
        keyAt(outline.querySelector('[data-crop-handle="e"]'), 'ArrowLeft', 'ArrowLeft');
        check(crop.open && width > 0 && outline.getBoundingClientRect().width < width,
          'Crop handle did not resize the visible selection');
        crop.close();
        check(card.imageView === original, 'Cancelling crop modified the image');
        await checkDialogs('display' + leg, current.hwnd);
        await log('monitor-controls', {leg, index, scale:current.scale, crop:true, menu:true});
        screens.push({index, width:expected.width, height:expected.height, scale:expected.scale});
      }
      await log('monitors', {screens, mixedDpi: new Set(screens.map(screen => screen.scale)).size > 1});
      if (!initial.pinned) await invoke('window-action', {action:'pin'});
      clearBoard();
    }
    for (const small of [true,false]) {
      const hwnd = await invoke('bench-size', { small });
      await until(() => innerWidth === (small ? 520 : 1366) && innerHeight === (small ? 440 : 768), 'Window size');
      await delay(350);
      const capture = async label => {
        await delay(400);
        await log('capture', { hwnd, label: label + innerWidth, dpi: devicePixelRatio, width:innerWidth, height:innerHeight });
        await delay(650);
      };
      await capture('home');
      await openSource();
      setSelection([items[0]]);
      await capture('selection');
      await run('find');
      await capture('find');
      searchDialog.close();
      await tick();
      await run('help');
      await capture('keys');
      element('help').close();
      await tick();
      const pair = items.slice(0, 2);
      const bounds = boundsOf(pair);
      organization.createSection({ x: bounds.left - 10, y: bounds.top - 10,
        width: bounds.right - bounds.left + 20, height: bounds.bottom - bounds.top + 20 },
        { name: 'Lighting study', members: pair });
      const id = pair[0].sectionId;
      for (const compact of [false, true]) {
        if (compact) organization.setCollapsed(id, true);
        const before = { ...view };
        keyAt(board, 'P', 'KeyP', { shiftKey: true });
        await until(() => viewer.active, 'Section shortcut did not open');
        check(element('canvas-viewer').querySelector('output').value === '1 / 1', 'Wrong slide count');
        await capture(compact ? 'cover' : 'section');
        check(!items[2].node.getClientRects().length && !items[2].overview, 'Neighbor covers slide');
        check(pair.every(item => Boolean(item.node.getClientRects().length) !== compact), 'Wrong slide content');
        keyAt(board, 'Escape', 'Escape');
        check(!viewer.active && sameCamera(view, before) && !world.classList.contains('showing-slide') &&
          items[2].node.getClientRects().length, 'Escape lost camera or neighboring card');
      }
      clearBoard();
    }
    check(shortcuts.label('pen').includes('K'), 'Custom shortcut not loaded');
    keyAt(board, 'K', 'KeyK', {ctrlKey:true, altKey:true});
    check(tool === 'pen', 'Shortcut did not reach the tool');
    setTool('select');
    editNote(null, { x:130,y:120 });
    const {item: noteItem, note} = editingNote;
    const phrase = 'Phối cảnh ánh sáng – đường phố';
    note.dispatchEvent(new CompositionEvent('compositionstart', {bubbles:true}));
    note.textContent = phrase;
    note.dispatchEvent(new InputEvent('input',{bubbles:true, isComposing:true, data:phrase}));
    keyAt(note, 'Enter', 'Enter', {ctrlKey:true, isComposing:true});
    check(editingNote?.note === note, 'Composition was interrupted');
    note.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true, data:phrase}));
    keyAt(note, 'K', 'KeyK', {ctrlKey:true,altKey:true});
    check(tool === 'select' && editingNote?.note === note, 'Typing triggered the shortcut');
    keyAt(note, 'Enter', 'Enter', {ctrlKey:true});
    check(noteItem.path === phrase && !editingNote, 'Vietnamese note changed');
    const events = [];
    const site = createWebsiteCards({ setIcon, canInteract: () => true, isPinterestLink, isXPostLink,
      api: {captureWebsite: async () => null, openWebsiteSession: async () => {},
        websiteSessionFrame: async () => { throw Error('No network'); },
        controlWebsiteSession: async (_, type, data) => { if (type === 'key') events.push(data); } } });
    const item = { path:'https://example.invalid/', name:'Focus fixture', node:document.createElement('div'),
      media:document.createElement('div') };
    item.node.append(item.media);
    world.append(item.node);
    site.mount(item);
    item.node.dispatchEvent(new PointerEvent('pointerenter'));
    item.websitePreview.focus();
    keyAt(item.websitePreview, 'K', 'KeyK', {ctrlKey:true,altKey:true});
    await until(() => events.length, 'Website did not receive key');
    check(tool === 'select' && events[0].code === 'KeyK', 'Shortcut leaked through website');
    keyAt(item.websitePreview, 'Escape', 'Escape');
    check(document.activeElement === board, 'Escape did not return to board');
    site.remove(item);
    item.node.remove();
    clearBoard();
    await log('typing', { custom:true, composition:true, note:true, site:true });
    if (!(await invoke('window-state')).pinned) await invoke('window-action',{ action:'pin' });
    check((await invoke('window-state')).pinned, 'Pin failed');
    try {
      const {hwnd} = await invoke('bench-monitors');
      await checkDialogs('initial', hwnd);
    } finally {
      if ((await invoke('window-state')).pinned) await invoke('window-action',{ action:'pin' });
    }
    if ((await invoke('bench-options')).tray) {
      await api.setOverlay(80, true);
      try {
        let state = await invoke('bench-overlay');
        check(state.pass && state.alpha === 204, 'Click-through did not start');
        for (let i = 0; !state.tray && i < 15; i++) {
          await delay(100);
          state = await invoke('bench-overlay');
        }
        check(state.tray, 'The Shell did not register the Frame icon');
        await log('tray-click-ready');
        const deadline = performance.now() + 16000;
        do {
          await delay(120);
          state = await invoke('bench-overlay');
        } while ((state.pass || state.tray) && performance.now() < deadline);
        check(!state.pass && state.alpha === 255 && !state.tray, 'Clicking the notification icon did not restore Frame');
        await log('tray-click-restored', state);
      } finally {
        await api.setOverlay(100, false);
      }
    }
    check(!errors.length, errors.join(' / '));
    await log('done');
    return;
'''


def instrument(home):
    main = home / "src-tauri/src/main.rs"
    source = main.read_text(encoding="utf8")
    replace = run.replace_once
    source = replace(source, run.GUARD, run.GUARD.replace('        "open-board" |', GUARD + '        "open-board" |'))
    source = replace(source, run.ACTIONS, SIZE + run.ACTIONS)
    # Even if a human clicks a button, never read or write a selection.
    source = replace(source, "Some(file) => open_board(app, state, file.path().to_path_buf(), &payload).await,",
                     'Some(_) => return Err("Expected cancel".into()),')
    source = replace(source, "        path = selected.path().to_path_buf();",
                     '''        if value["benchCancel"] == true { return Err("Expected cancel".into()); }
        path = selected.path().to_path_buf();''')
    source = replace(source, '.set_title("Open board")',
                     '.set_directory(std::env::current_dir().map_err(err)?)\n            .set_title("Open board")')
    source = replace(source, 'let mut dialog = AsyncFileDialog::new()\n            .set_parent(window)',
                     'let mut dialog = AsyncFileDialog::new()\n            .set_directory(std::env::current_dir().map_err(err)?)\n            .set_parent(window)')
    main.write_text(source, encoding="utf8")
    js = home / "out/ui/renderer.js"
    source = js.read_text(encoding="utf8")
    source = replace(source, "const shortcuts = createFrameShortcuts(",
                     """localStorage.setItem('frame.keyboard-shortcuts', JSON.stringify({pen:'Mod+Alt+K'}));
const shortcuts = createFrameShortcuts(""")
    source = replace(source, "    if (lifetime) {\n      await checkLifetime();", PROBE)
    # Keep the standard probe helpers but drop the normal benchmark body.
    i = source.index("    return;\n", source.index(PROBE) + len(PROBE) - 14)
    js.write_text(source[:i] + source[source.rindex("  } catch (error) {"):], encoding="utf8")


def capture(hwnd):
    # A BitBlt of the host window alone can omit WebView2's composited child.
    user, gdi = ctypes.windll.user32, ctypes.windll.gdi32
    user.GetDC.restype = gdi.CreateCompatibleDC.restype = gdi.CreateCompatibleBitmap.restype = wintypes.HANDLE
    gdi.SelectObject.restype = wintypes.HANDLE
    rect = wintypes.RECT()
    h = wintypes.HWND(hwnd)
    user.GetClientRect(h, ctypes.byref(rect))
    w, height = rect.right, rect.bottom
    source = wintypes.HDC(user.GetDC(h))
    dc = wintypes.HDC(gdi.CreateCompatibleDC(source))
    bitmap = wintypes.HANDLE(gdi.CreateCompatibleBitmap(source, w, height))
    old = wintypes.HANDLE(gdi.SelectObject(dc, bitmap))
    try:
        if not user.PrintWindow(h, dc, 3):
            raise RuntimeError("PrintWindow failed")
        data = ctypes.create_string_buffer(w*height*4)
        if gdi.GetBitmapBits(bitmap, len(data), data) != len(data):
            raise RuntimeError("Could not read the capture")
        image = Image.frombytes("RGB", (w,height), data.raw, "raw", "BGRX")
        if all(a == b for a,b in image.getextrema()):
            raise RuntimeError("Empty WebView capture")
        return image
    finally:
        gdi.SelectObject(dc, old)
        gdi.DeleteObject(bitmap)
        gdi.DeleteDC(dc)
        user.ReleaseDC(h, source)


def click_tray():
    from pywinauto import Desktop

    desktop = Desktop(backend="uia")
    caption = "Frame · Click to exit click-through (Ctrl+Alt+F9)"
    shell_classes = ("Shell_TrayWnd", "NotifyIconOverflowWindow", "TopLevelWindowForOverflowXamlIsland")
    deadline = time.monotonic() + 12
    opened_overflow = False
    while time.monotonic() < deadline:
        shells = [window for name in shell_classes for window in desktop.windows(class_name=name)]
        icons = [element for window in shells for element in window.descendants()
                 if element.element_info.name == caption and element.is_visible()]
        if len(icons) > 1:
            raise RuntimeError("The desktop exposes more than one matching Frame icon")
        if icons:
            icons[0].click_input()
            return
        if not opened_overflow:
            chevrons = [button for shell in desktop.windows(class_name="Shell_TrayWnd")
                        for button in shell.descendants(control_type="Button")
                        if (button.element_info.name or "").strip().casefold() in ("show hidden icons", "notification chevron")
                        and button.is_visible()]
            if len(chevrons) == 1:
                chevrons[0].click_input()
                opened_overflow = True
        time.sleep(.15)
    raise RuntimeError("Could not locate the Frame notification icon on the hosted desktop")


def execute(home, monitors=False, tray=False):
    user = ctypes.windll.user32
    user.GetWindow.restype = wintypes.HWND
    user.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
    user.MonitorFromWindow.restype = wintypes.HANDLE
    user.MonitorFromWindow.argtypes = [wintypes.HWND, wintypes.DWORD]
    user.GetDpiForWindow.argtypes = [wintypes.HWND]
    user.GetDpiForWindow.restype = wintypes.UINT
    user.SetProcessDPIAware()
    env = dict(os.environ, FRAME_BENCH_ID=home.name,
               FRAME_BENCH_SETTINGS=json.dumps(dict(name="100", count=100, monitors=monitors, tray=tray)),
               TEMP=str(home/"temp"), TMP=str(home/"temp"), WEBVIEW2_USER_DATA_FOLDER=str(home/"webview"))
    log = home / "events.jsonl"
    consumed = log.stat().st_size if log.exists() else 0
    dialogs = set()
    images = set()
    owner = None
    dialog_scope = None
    tray_clicked = False
    with subprocess.Popen([home/"frame-bench.exe"], env=env, cwd=home) as proc:
        def owned(hwnd):
            pid = wintypes.DWORD()
            user.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            return pid.value == proc.pid

        def cancel_dialog(hwnd, _):
            if not owned(hwnd) or not user.IsWindowVisible(hwnd) or user.GetWindow(hwnd, 4) != owner:
                return True
            name = ctypes.create_unicode_buffer(128)
            user.GetClassNameW(hwnd, name, 128)
            if name.value != "#32770":
                return True
            user.GetWindowTextW(hwnd, name, 128)
            case = (dialog_scope, name.value)
            if name.value not in ("Save board", "Open board") or case in dialogs or dialog_scope is None:
                return True
            if user.IsWindowEnabled(owner) or not user.IsWindowEnabled(hwnd):
                return True
            above = user.GetWindow(hwnd, 2)
            while above and above != owner:
                above = user.GetWindow(above, 2)
            if above == owner and user.MonitorFromWindow(hwnd, 2) == user.MonitorFromWindow(owner, 2):
                dialogs.add(case)
                print({"scope": dialog_scope, "dialog": name.value, "owner_dpi": user.GetDpiForWindow(owner),
                       "dialog_dpi": user.GetDpiForWindow(hwnd)}, flush=True)
                user.PostMessageW(hwnd, 0x10, 0, 0)
            return True

        callback = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)(cancel_dialog)
        deadline = time.monotonic()+75
        try:
            while proc.poll() is None and time.monotonic() < deadline:
                if log.exists():
                    with log.open("rb") as stream:
                        stream.seek(consumed)
                        for line in stream:
                            if not line.endswith(b"\n"):
                                break
                            consumed += len(line)
                            row = json.loads(line)
                            print(row, flush=True)
                            if row["stage"] == "capture":
                                owner = row["hwnd"]
                                assert owned(owner)
                                label = row["label"]
                                assert label.isalnum()
                                capture(owner).save(home/(label+".png"))
                                images.add(label)
                            if row["stage"] == "dialog-scope":
                                owner = row["hwnd"]
                                assert owned(owner)
                                dialog_scope = row["scope"]
                            if row["stage"] == "tray-click-ready":
                                if not tray or tray_clicked:
                                    raise RuntimeError("Unexpected Frame tray click request")
                                click_tray()
                                tray_clicked = True
                if owner:
                    user.EnumWindows(callback, 0)
                time.sleep(.06)
        finally:
            if proc.poll() is None:
                proc.terminate()
    last = json.loads(log.read_text(encoding="utf8").splitlines()[-1])
    expected_dialogs = 8 if monitors else 2
    if last["stage"] != "done" or len(dialogs) != expected_dialogs or len(images) != 12 or tray != tray_clicked:
        raise RuntimeError((last, dialogs, images))
    print("Owned modal dialogs above pinned parent, cancelled:", sorted(dialogs))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--monitors", action="store_true", help="Move the pinned test board between two displays")
    parser.add_argument("--tray", action="store_true", help="Click the real Frame notification icon on a hosted runner")
    args = parser.parse_args()
    if os.name != "nt":
        raise SystemExit("Windows required")
    if args.tray and (os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted"):
        raise SystemExit("Run the tray mouse test on a disposable GitHub-hosted Windows runner")
    parent = run.ROOT / "out/bench"
    parent.mkdir(parents=True, exist_ok=True)
    if parent.resolve() != parent:
        raise RuntimeError("Expected workspace-local benchmark folder")
    home = Path(tempfile.mkdtemp(prefix="interaction-", dir=parent))
    print("Output:", home, flush=True)
    run.prepare(home)
    instrument(home)
    subprocess.run(["node","--check",home/"out/ui/renderer.js"], check=True)
    run.build(home)
    (home/"temp").mkdir()
    run.generate(home, "100")
    execute(home, monitors=args.monitors, tray=args.tray)
