"""Check a Frame note with a Telex input method on a disposable hosted runner."""
import ctypes
from ctypes import wintypes
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

import run


NATIVE = '''
        #[cfg(windows)]
        "bench-telex" => {
            use windows::core::{GUID, Interface};
            use windows::Win32::{
                System::Com::{CoCreateInstance, CLSCTX_INPROC_SERVER},
                UI::TextServices::*,
            };
            if std::env::var("RUNNER_ENVIRONMENT").as_deref() != Ok("github-hosted") {
                return Err("Telex must use a disposable Windows desktop".into());
            }
            window.set_focus().map_err(err)?;
            let hwnd = window.hwnd().map_err(err)?.0 as usize;
            if std::env::var("FRAME_TEST_TELEX_ENGINE").as_deref() == Ok("openkey") {
                return Ok(json!({"hwnd": hwnd, "engine": "OpenKey"}));
            }
            let (tx, mut rx) = tauri::async_runtime::channel(1);
            window.run_on_main_thread(move || {
                let status = (|| -> windows::core::Result<Value> {
                    let service = GUID::from_u128(0xc2cb2cf0_af47_413e_9780_8bc3a3c16068);
                    let telex = GUID::from_u128(0x5fb02ec5_0a77_4684_b4fa_def8a2195628);
                    unsafe {
                        let profiles: ITfInputProcessorProfileMgr =
                            CoCreateInstance(&CLSID_TF_InputProcessorProfiles, None, CLSCTX_INPROC_SERVER)?;
                        let settings = profiles.cast::<ITfInputProcessorProfiles>()?;
                        let language = settings.ChangeCurrentLanguage(0x042a);
                        let activation = profiles.ActivateProfile(
                            TF_PROFILETYPE_INPUTPROCESSOR, 0x042a, &service, &telex,
                            Default::default(), TF_IPPMF_FORSESSION | TF_IPPMF_DONTCARECURRENTINPUTLANGUAGE,
                        );
                        let mut active = TF_INPUTPROCESSORPROFILE::default();
                        let found = profiles.GetActiveProfile(&GUID_TFCAT_TIP_KEYBOARD, &mut active);
                        Ok(json!({
                            "changedLanguage": language.is_ok(), "activated": activation.is_ok(),
                            "activeTelex": found.is_ok() && active.guidProfile == telex,
                        }))
                    }
                })();
                let _ = tx.try_send(json!({"hwnd": hwnd, "tsf": status.map_err(err)}));
            }).map_err(err)?;
            rx.recv().await.ok_or("Frame closed".into())
        }
        #[cfg(windows)]
        "bench-telex-control" => {
            use windows_sys::Win32::UI::{Input::KeyboardAndMouse::{GetFocus, SetFocus}, WindowsAndMessaging::*};
            if std::env::var("RUNNER_ENVIRONMENT").as_deref() != Ok("github-hosted") {
                return Err("Telex must use a disposable Windows desktop".into());
            }
            let read = payload["read"] == true;
            let (tx, mut rx) = tauri::async_runtime::channel(1);
            let target = window.clone();
            window.run_on_main_thread(move || {
                let result = (|| -> Result<Value, String> {
                    const ID: i32 = 17305;
                    let parent = target.hwnd().map_err(err)?.0;
                    unsafe {
                        let control = GetDlgItem(parent, ID);
                        if read {
                            if control.is_null() { return Err("Missing native text control".into()); }
                            let mut text = [0_u16; 128];
                            let length = GetWindowTextW(control, text.as_mut_ptr(), text.len() as i32);
                            DestroyWindow(control);
                            return Ok(json!({"text": String::from_utf16_lossy(&text[..length as usize])}));
                        }
                        if !control.is_null() { return Err("Native text control already open".into()); }
                        let control = CreateWindowExW(
                            0, windows_sys::w!("EDIT"), windows_sys::w!(""),
                            WS_CHILD | WS_VISIBLE | WS_BORDER | ES_AUTOHSCROLL as u32,
                            24, 72, 420, 28, parent, ID as usize as HMENU,
                            std::ptr::null_mut(), std::ptr::null(),
                        );
                        if control.is_null() { return Err(err(std::io::Error::last_os_error())); }
                        SetFocus(control);
                        if GetFocus() != control {
                            DestroyWindow(control);
                            return Err("Native text control did not receive focus".into());
                        }
                        Ok(json!({"hwnd": parent as usize, "focus": control as usize}))
                    }
                })();
                let _ = tx.try_send(result);
            }).map_err(err)?;
            rx.recv().await.ok_or("Frame closed")?
        }
'''

PROBE = '''
    await document.fonts.ready;
    const native = await invoke('bench-telex');
    await until(() => document.hasFocus(), 'Hosted benchmark window never received focus');
    await delay(250);
    editNote(null, {x:130, y:120});
    const {item, note} = editingNote;
    check(document.activeElement === note, 'Note did not receive focus');
    const observed = {key:0, input:0, composition:0};
    for (const [event, field] of [['keydown','key'], ['input','input'], ['compositionend','composition']]) {
      note.addEventListener(event, e => { if (e.isTrusted) observed[field]++; });
    }
    await log('native-telex-ready', native);
    await until(() => !editingNote, 'Native Ctrl+Enter did not commit the note');
    await log('native-telex-result', {text:item.path, ...observed});
    check(observed.key > 0 && observed.input > 0, 'No trusted Windows key and input events');
    const expected = 'tiếng việt';
    const noteMatches = item.path.normalize('NFC') === expected;
    if (native.engine === 'OpenKey' || !noteMatches) {
      await log('native-control-ready', await invoke('bench-telex-control'));
      await delay(2500);
      const {text} = await invoke('bench-telex-control', {read:true});
      const composed = text.trim().normalize('NFC') === expected;
      await log('native-control-result', {text, composed});
      if (native.engine === 'OpenKey') check(composed, 'OpenKey did not compose in the Windows edit control');
    }
    check(noteMatches, 'Telex did not produce the expected text in the Frame note');
    check(!errors.length, errors.join(' / '));
    clearBoard();
    await log('done');
    return;
'''


def instrument(home):
    config_path = home / "src-tauri/tauri.conf.json"
    config = json.loads(config_path.read_text(encoding="utf8"))
    config["app"]["windows"][0].update(title="Frame Telex QA", focus=True)
    config_path.write_text(json.dumps(config), encoding="utf8")
    manifest = home / "src-tauri/Cargo.toml"
    cargo = manifest.read_text(encoding="utf8")
    native_features = '"Win32_UI_Shell_Common"] }'
    manifest.write_text(run.replace_once(
        cargo, native_features, '"Win32_UI_Shell_Common", "Win32_UI_TextServices", "Win32_UI_Input_KeyboardAndMouse"] }'
    ), encoding="utf8")
    main = home / "src-tauri/src/main.rs"
    source = main.read_text(encoding="utf8")
    source = run.replace_once(source, run.GUARD, run.GUARD.replace(
        '        "bench-overlay"', '        "bench-telex" | "bench-telex-control" | "bench-overlay"'
    ))
    main.write_text(run.replace_once(source, run.ACTIONS, NATIVE + run.ACTIONS), encoding="utf8")
    renderer = home / "out/ui/renderer.js"
    source = renderer.read_text(encoding="utf8")
    marker = "    if (lifetime) {\n      await checkLifetime();"
    start = source.index(marker)
    end = source.rindex("  } catch (error) {")
    assert start < end
    renderer.write_text(source[:start] + PROBE + source[end:], encoding="utf8")


def type_telex(window, pid, control=None):
    # This runs only on the dedicated GitHub runner and targets its own foreground window.
    user = ctypes.WinDLL("user32", use_last_error=True)
    user.GetForegroundWindow.restype = wintypes.HWND
    user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user.GetKeyboardLayout.argtypes = [wintypes.DWORD]
    user.GetKeyboardLayout.restype = wintypes.HANDLE
    user.MapVirtualKeyExW.argtypes = [wintypes.UINT, wintypes.UINT, wintypes.HANDLE]
    user.MapVirtualKeyExW.restype = wintypes.UINT

    class GuiThreadInfo(ctypes.Structure):
        _fields_ = [("size", wintypes.DWORD), ("flags", wintypes.DWORD),
                    ("active", wintypes.HWND), ("focus", wintypes.HWND), ("capture", wintypes.HWND),
                    ("menu_owner", wintypes.HWND), ("move_size", wintypes.HWND),
                    ("caret", wintypes.HWND), ("caret_rect", wintypes.RECT)]

    class KeyboardInput(ctypes.Structure):
        _fields_ = [("vk", wintypes.WORD), ("scan", wintypes.WORD), ("flags", wintypes.DWORD),
                    ("time", wintypes.DWORD), ("extra", ctypes.c_size_t)]

    class MouseInput(ctypes.Structure):
        _fields_ = [("dx", wintypes.LONG), ("dy", wintypes.LONG), ("data", wintypes.DWORD),
                    ("flags", wintypes.DWORD), ("time", wintypes.DWORD), ("extra", ctypes.c_size_t)]

    class InputData(ctypes.Union):
        _fields_ = [("keyboard", KeyboardInput), ("mouse", MouseInput)]

    class Input(ctypes.Structure):
        _fields_ = [("type", wintypes.DWORD), ("data", InputData)]

    user.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(Input), ctypes.c_int]
    user.SendInput.restype = wintypes.UINT
    input_keyboard, vk_to_scan = 1, 0
    key_up, use_scan_code = 0x0002, 0x0008

    owner = wintypes.DWORD()
    ui_thread = user.GetWindowThreadProcessId(window, ctypes.byref(owner))
    if owner.value != pid:
        raise RuntimeError("The foreground window does not belong to the benchmark")
    info = GuiThreadInfo(size=ctypes.sizeof(GuiThreadInfo))
    if not user.GetGUIThreadInfo(ui_thread, ctypes.byref(info)) or not info.focus:
        raise RuntimeError("The benchmark did not have an active Windows text target")
    if control is not None and info.focus != control:
        raise RuntimeError("The Windows text control lost focus before input")
    focus_thread = user.GetWindowThreadProcessId(info.focus, ctypes.byref(owner))
    layout = user.GetKeyboardLayout(focus_thread)
    print({"host_language": hex((user.GetKeyboardLayout(ui_thread) or 0) & 0xffff),
           "focus_language": hex((layout or 0) & 0xffff),
           "focus_in_frame_process": owner.value == pid, "transport": "SendInput scan codes"}, flush=True)

    def keys(*virtual_keys):
        if user.GetForegroundWindow() != window:
            raise RuntimeError("Frame lost focus before input")
        scans = [user.MapVirtualKeyExW(key, vk_to_scan, layout) for key in virtual_keys]
        if not all(0 < scan < 0x100 for scan in scans):
            raise RuntimeError(f"Unexpected scan codes for the Telex fixture: {scans}")
        events = (Input * (len(scans) * 2))()
        for index, scan in enumerate(scans + scans[::-1]):
            events[index].type = input_keyboard
            flags = use_scan_code if index < len(scans) else use_scan_code | key_up
            events[index].data.keyboard = KeyboardInput(scan=scan, flags=flags)
        inserted = user.SendInput(len(events), events, ctypes.sizeof(Input))
        if inserted != len(events):
            raise RuntimeError(f"Windows queued {inserted}/{len(events)} key events: {ctypes.get_last_error()}")
        time.sleep(.075)

    for character in "TIEENGS VIEETJ ":
        keys(ord(character))
    if control is None:
        keys(0x11, 0x0D)


def execute(home):
    options = json.dumps({"name": "telex", "count": 0})
    env = dict(os.environ, FRAME_BENCH_ID=home.name, FRAME_BENCH_SETTINGS=options,
               TEMP=str(home / "temp"), TMP=str(home / "temp"), WEBVIEW2_USER_DATA_FOLDER=str(home / "webview"))
    logfile = home / "events.jsonl"
    with subprocess.Popen([home / "frame-bench.exe"], env=env, cwd=home) as child:
        deadline = time.monotonic() + 45
        count = 0
        try:
            while time.monotonic() < deadline:
                exit_code = child.poll()
                if logfile.is_file():
                    lines = logfile.read_text(encoding="utf8").splitlines(keepends=True)
                    for line in lines[count:]:
                        if not line.endswith("\n"):
                            break
                        count += 1
                        event = json.loads(line)
                        print(event, flush=True)
                        if event["stage"] == "native-telex-ready":
                            type_telex(event["hwnd"], child.pid)
                        if event["stage"] == "native-control-ready":
                            type_telex(event["hwnd"], child.pid, event["focus"])
                        if event["stage"] == "done":
                            if child.wait(5) != 0:
                                raise RuntimeError("Frame exited unsuccessfully after the Telex check")
                            return
                        if event["stage"] == "error":
                            raise RuntimeError(event)
                if exit_code is not None:
                    raise RuntimeError(f"Frame exited with code {exit_code} before verification")
                time.sleep(.1)
            raise TimeoutError("Frame did not report the Telex result")
        finally:
            if child.poll() is None:
                child.terminate()


if __name__ == "__main__":
    if os.name != "nt" or os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("RUNNER_ENVIRONMENT") != "github-hosted":
        raise SystemExit("Run this keyboard test on a disposable GitHub-hosted Windows runner")
    parent = run.ROOT / "out/bench"
    parent.mkdir(parents=True, exist_ok=True)
    if parent.resolve() != parent:
        raise RuntimeError("Expected workspace-local benchmark folder")
    home = Path(tempfile.mkdtemp(prefix="telex-", dir=parent))
    run.prepare(home)
    instrument(home)
    subprocess.run(["node", "--check", home / "out/ui/renderer.js"], check=True)
    run.build(home)
    (home / "temp").mkdir()
    execute(home)
