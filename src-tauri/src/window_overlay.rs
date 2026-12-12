//! Temporary Windows overlay. All Win32 changes and cleanup run on the HWND owner thread.
use std::cell::Cell;
use tauri::{Emitter, WebviewWindow};
use windows_sys::Win32::{
    Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    UI::{Input::KeyboardAndMouse::*, Shell::*, WindowsAndMessaging::*},
};

const ID: usize = 0x4652;
const TRAY: u32 = WM_APP + 0x46;
thread_local! {
    static ACTIVE: Cell<Option<WebviewWindow>> = const { Cell::new(None) };
    static ORIGINAL: Cell<Option<u32>> = const { Cell::new(None) };
}

fn tray(hwnd: HWND) -> NOTIFYICONDATAW {
    let mut data = NOTIFYICONDATAW {
        cbSize: size_of::<NOTIFYICONDATAW>() as u32,
        hWnd: hwnd,
        uID: ID as u32,
        uFlags: NIF_ICON | NIF_MESSAGE | NIF_TIP,
        uCallbackMessage: TRAY,
        ..Default::default()
    };
    // The icon is borrowed from the application, or the system if unavailable.
    unsafe {
        data.hIcon = SendMessageW(hwnd, WM_GETICON, ICON_SMALL as usize, 0) as _;
        if data.hIcon.is_null() {
            data.hIcon = LoadIconW(std::ptr::null_mut(), IDI_APPLICATION);
        }
    }
    let mut tip = [0u16; 128];
    for (dest, ch) in tip
        .iter_mut()
        .zip("Frame · Click to exit click-through (Ctrl+Alt+F9)".encode_utf16())
    {
        *dest = ch;
    }
    data.szTip = tip;
    data
}

fn style(hwnd: HWND, opacity: u8, pass: bool) -> Result<(), String> {
    const MASK: u32 = WS_EX_LAYERED | WS_EX_TRANSPARENT;
    unsafe {
        let current = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        let original = ORIGINAL.get().unwrap_or(current & MASK);
        let clear = !pass && opacity == 100;
        let bits = if clear {
            original
        } else {
            WS_EX_LAYERED | if pass { WS_EX_TRANSPARENT } else { 0 }
        };
        let next = (current & !MASK) | bits;
        SetWindowLongW(hwnd, GWL_EXSTYLE, next as i32);
        let alpha = (255 * u32::from(opacity.clamp(30, 100)) / 100) as u8;
        if GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & MASK != bits
            || bits & WS_EX_LAYERED != 0
                && SetLayeredWindowAttributes(hwnd, 0, alpha, LWA_ALPHA) == 0
        {
            SetWindowLongW(hwnd, GWL_EXSTYLE, current as i32);
            return Err("Windows could not apply the overlay.".into());
        }
        ORIGINAL.set((!clear).then_some(original));
        Ok(())
    }
}

fn exit(hwnd: HWND, destroying: bool) {
    let Some(window) = ACTIVE.take() else { return };
    if !destroying && style(hwnd, 100, false).is_err() {
        // Keep both exits available until Windows accepts the change.
        ACTIVE.set(Some(window));
        return;
    }
    unsafe {
        UnregisterHotKey(hwnd, ID as i32);
        Shell_NotifyIconW(NIM_DELETE, &tray(hwnd));
        RemoveWindowSubclass(hwnd, Some(procedure), ID);
    }
    if !destroying {
        let _ = window.emit("frame-overlay-reset", ());
    }
}

unsafe extern "system" fn procedure(
    hwnd: HWND,
    msg: u32,
    w: WPARAM,
    l: LPARAM,
    _: usize,
    _: usize,
) -> LRESULT {
    if (msg == WM_HOTKEY && w == ID)
        || (msg == TRAY && w == ID && matches!(l as u32, WM_LBUTTONUP | WM_RBUTTONUP))
    {
        exit(hwnd, false);
        return 0;
    }
    if matches!(msg, WM_CLOSE | WM_NCDESTROY) {
        exit(hwnd, msg == WM_NCDESTROY);
    }
    unsafe { DefSubclassProc(hwnd, msg, w, l) }
}

fn apply(window: WebviewWindow, opacity: u8, pass: bool) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(crate::err)?.0;
    exit(hwnd, false);
    if !pass {
        return style(hwnd, opacity, false);
    }
    // A failed hotkey, subclass or tray registration must leave the window clickable.
    unsafe {
        if RegisterHotKey(
            hwnd,
            ID as i32,
            MOD_CONTROL | MOD_ALT | MOD_NOREPEAT,
            VK_F9 as u32,
        ) == 0
        {
            return Err("Ctrl+Alt+F9 is unavailable. Click-through stayed off.".into());
        }
        if SetWindowSubclass(hwnd, Some(procedure), ID, 0) == 0 {
            UnregisterHotKey(hwnd, ID as i32);
            return Err("Could not enable the exit shortcut.".into());
        }
        if Shell_NotifyIconW(NIM_ADD, &tray(hwnd)) == 0 {
            RemoveWindowSubclass(hwnd, Some(procedure), ID);
            UnregisterHotKey(hwnd, ID as i32);
            return Err("The Windows notification area is unavailable.".into());
        }
    }
    ACTIVE.set(Some(window));
    if let Err(error) = style(hwnd, opacity, true) {
        exit(hwnd, false);
        return Err(error);
    }
    Ok(())
}

pub fn restore_access() {
    if let Some(window) = ACTIVE.take() {
        let hwnd = window.hwnd().ok();
        ACTIVE.set(Some(window));
        if let Some(hwnd) = hwnd { exit(hwnd.0, false); }
    }
}

pub async fn set(window: &WebviewWindow, opacity: u8, pass: bool) -> Result<(), String> {
    let (tx, mut rx) = tauri::async_runtime::channel(1);
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let _ = tx.try_send(apply(target, opacity, pass));
        })
        .map_err(crate::err)?;
    rx.recv().await.ok_or("Frame closed")?
}
