use crate::{Runtime, err, input, playable, scene};
use rfd::AsyncFileDialog;
use serde_json::{Value, json};
use std::{
    fs::{self, File},
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
};
use tauri::{
    AppHandle, State, WebviewWindow,
    ipc::{InvokeBody, Request},
};
use uuid::Uuid;

const MAX_CHUNK: usize = 2 * 1024 * 1024;
const MAX_FILE: u64 = 32 * 1024 * 1024 * 1024;

pub struct Transfer {
    path: PathBuf,
    file: File,
    source_size: Option<u64>,
    expected_size: Option<u64>,
}

fn remove(transfer: Transfer) {
    let Transfer { path, file, .. } = transfer;
    drop(file);
    let _ = fs::remove_file(&path);
    let _ = path.parent().map(fs::remove_dir);
}

fn valid_media_name(name: &str) -> bool {
    !name.is_empty()
        && !name.chars().any(|ch| ch.is_control() || "/\\:*?\"<>|".contains(ch))
        && !name.ends_with('.')
        && !scene::is_board(Path::new(name))
        && scene::extension(name) != "pur"
}

pub fn begin(state: &Runtime, value: &Value) -> Result<Value, String> {
    let id = Uuid::new_v4();
    let name = input(value, "name").trim();
    if !valid_media_name(name) {
        return Err("This file type could not be imported.".into());
    }
    let source = input(value, "source");
    let source_size = if source.is_empty() {
        None
    } else {
        let source = Path::new(source);
        if !state.allowed.lock().map_err(err)?.contains(source)
            || scene::media_kind(&source.to_string_lossy()) != Some("video")
            || scene::media_kind(name) != Some("video")
        {
            return Err("Choose a local video from the board first.".into());
        }
        Some(source.metadata().map_err(err)?.len())
    };
    let expected_size = value["size"].as_u64();
    if expected_size.is_some_and(|size| size > MAX_FILE) {
        return Err("Dropped files must be smaller than 32 GB.".into());
    }
    let folder = state.package_cache.join(id.to_string());
    fs::create_dir(&folder).map_err(err)?;
    let path = folder.join(name);
    let file = match File::create_new(&path) {
        Ok(file) => file,
        Err(error) => {
            let _ = fs::remove_dir(folder);
            return Err(err(error));
        }
    };
    state.transfers.lock().map_err(err)?.insert(
        id,
        Transfer {
            path,
            file,
            source_size,
            expected_size,
        },
    );
    Ok(json!(id))
}

#[tauri::command]
pub fn write_media_chunk(
    window: WebviewWindow,
    state: State<'_, Runtime>,
    request: Request<'_>,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("Unavailable outside the Frame canvas.".into());
    }
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|value| value.to_str().ok())
            .ok_or("Invalid transfer header.")
    };
    let id = Uuid::parse_str(header("x-frame-transfer")?).map_err(err)?;
    let position = header("x-frame-position")?.parse::<u64>().map_err(err)?;
    let InvokeBody::Raw(data) = request.body() else {
        return Err("Expected binary media data.".into());
    };
    let mut transfers = state.transfers.lock().map_err(err)?;
    let transfer = transfers.get_mut(&id).ok_or("This transfer has ended.")?;
    let limit = transfer.expected_size.unwrap_or(MAX_FILE);
    if data.len() > MAX_CHUNK
        || position
            .checked_add(data.len() as u64)
            .is_none_or(|end| end > limit)
    {
        return Err("The file exceeded the transfer limit.".into());
    }
    transfer.file.seek(SeekFrom::Start(position)).map_err(err)?;
    transfer.file.write_all(data).map_err(err)
}

fn take(state: &Runtime, value: &Value) -> Result<Option<Transfer>, String> {
    let id = Uuid::parse_str(input(value, "id")).map_err(err)?;
    Ok(state.transfers.lock().map_err(err)?.remove(&id))
}

pub fn cancel(state: &Runtime, value: &Value) -> Result<Value, String> {
    if let Some(transfer) = take(state, value)? {
        remove(transfer);
    }
    Ok(Value::Null)
}

pub fn finish(app: &AppHandle, state: &Runtime, value: &Value) -> Result<Value, String> {
    let transfer = take(state, value)?.ok_or("This transfer has ended.")?;
    let size = transfer.file.metadata().map(|data| data.len());
    if let Ok(size) = size {
        if transfer
            .source_size
            .is_some_and(|original| size >= original)
        {
            remove(transfer);
            return Ok(Value::Null);
        }
        if size > 0
            && transfer
                .expected_size
                .is_none_or(|expected| expected == size)
        {
            let media = scene::describe(&transfer.path.to_string_lossy(), None, None)
                .ok_or("This file type could not be imported.")?;
            drop(transfer.file);
            return Ok(playable(app, state, media));
        }
    }
    remove(transfer);
    Err("The media transfer was incomplete.".into())
}

pub async fn export_image(
    window: &WebviewWindow,
    state: &Runtime,
    value: &Value,
) -> Result<Value, String> {
    let mut transfer = take(state, value)?.ok_or("This transfer has ended.")?;
    let result = save_image(window, &mut transfer).await;
    remove(transfer);
    result
}

#[cfg(windows)]
pub async fn remove_background(
    window: &WebviewWindow,
    state: &Runtime,
    value: &Value,
) -> Result<Value, String> {
    use crate::remove_background::{MAX_INPUT_BYTES, Mode, remove as cutout};
    let id = Uuid::parse_str(input(value, "job")).map_err(err)?;
    let mode = Mode::parse(input(value, "mode"))?;
    let name = input(value, "name").trim();
    let is_png = |path: &Path| path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("png"));
    if !valid_media_name(name) || !is_png(Path::new(name)) {
        return Err("Choose a PNG name for the cutout.".into());
    }
    if !input(value, "id").is_empty() {
        let transfer = take(state, value)?.ok_or("This transfer has ended.")?;
        let result = match transfer.file.metadata().map(|data| data.len()) {
            Ok(size) if transfer.expected_size == Some(size) && size > 0 && size <= MAX_INPUT_BYTES => {
                cutout(window, state, id, transfer.path.clone(), name.to_owned(), mode).await
            }
            _ => Err("The image exceeds 160 MB or the transfer was incomplete.".into()),
        };
        remove(transfer);
        return result;
    }
    let path = PathBuf::from(input(value, "path"));
    if !is_png(&path) || !state.allowed.lock().map_err(err)?.contains(&path) {
        return Err("Choose a local PNG from the board first.".into());
    }
    cutout(window, state, id, path, name.to_owned(), mode).await
}

pub async fn copy_image(state: &Runtime, value: &Value) -> Result<Value, String> {
    let transfer = take(state, value)?.ok_or("This transfer has ended.")?;
    tauri::async_runtime::spawn_blocking(move || {
        let result = (|| {
            let size = transfer.file.metadata().map_err(err)?.len();
            if transfer.expected_size != Some(size) || size > 128 * 1024 * 1024 {
                return Err("The image is too large or could not be transferred.".into());
            }
            let mut reader = image::ImageReader::new(std::io::BufReader::new(
                File::open(&transfer.path).map_err(err)?,
            ));
            reader.set_format(image::ImageFormat::Png);
            let mut limits = image::Limits::default();
            limits.max_image_width = Some(16_384);
            limits.max_image_height = Some(16_384);
            limits.max_alloc = Some(192 * 1024 * 1024);
            reader.limits(limits);
            let image = reader.decode().map_err(err)?.into_rgba8();
            let (width, height) = image.dimensions();
            let mut clipboard = arboard::Clipboard::new().map_err(err)?;
            clipboard
                .set_image(arboard::ImageData {
                    width: width as usize,
                    height: height as usize,
                    bytes: image.into_raw().into(),
                })
                .map_err(err)?;
            Ok(Value::Null)
        })();
        remove(transfer);
        result
    })
    .await
    .map_err(err)?
}

#[cfg(windows)]
pub fn drag_files(window: &WebviewWindow, state: &Runtime, value: &Value) -> Result<Value, String> {
    let paths = value["paths"].as_array().ok_or("Choose files to drag.")?;
    if paths.is_empty() || paths.len() > 500 {
        return Err("Select between 1 and 500 original files.".into());
    }
    let mut files = Vec::new();
    let allowed = state.allowed.lock().map_err(err)?;
    for path in paths {
        let file = PathBuf::from(path.as_str().ok_or("Invalid file path.")?);
        if !file.is_absolute() || !allowed.contains(&file) || !file.is_file() {
            return Err("A selected original file is unavailable.".into());
        }
        files.push(file);
    }
    drop(allowed);
    let source = window.clone();
    window
        .run_on_main_thread(move || {
            if let Err(error) = start_file_drag(&files) {
                use tauri::Emitter;
                let _ = source.emit(
                    "frame-command",
                    json!({"command":"drag-error","value":error.to_string()}),
                );
            }
        })
        .map_err(err)?;
    Ok(Value::Null)
}

#[cfg(windows)]
fn start_file_drag(files: &[PathBuf]) -> Result<(), String> {
    use windows::{
        Win32::{
            Foundation::{DRAGDROP_S_CANCEL, DRAGDROP_S_DROP, DRAGDROP_S_USEDEFAULTCURSORS, S_OK},
            System::{
                Ole::{
                    DROPEFFECT, DROPEFFECT_COPY, DoDragDrop, IDropSource, IDropSource_Impl,
                    OleInitialize, OleUninitialize,
                },
                SystemServices::{MK_LBUTTON, MODIFIERKEYS_FLAGS},
            },
        },
        core::{BOOL, HRESULT, implement},
    };

    #[implement(IDropSource)]
    struct FileDropSource;
    #[allow(non_snake_case)]
    impl IDropSource_Impl for FileDropSource_Impl {
        fn QueryContinueDrag(&self, escape: BOOL, keys: MODIFIERKEYS_FLAGS) -> HRESULT {
            if escape.as_bool() {
                DRAGDROP_S_CANCEL
            } else if keys & MK_LBUTTON == MODIFIERKEYS_FLAGS(0) {
                DRAGDROP_S_DROP
            } else {
                S_OK
            }
        }
        fn GiveFeedback(&self, _: DROPEFFECT) -> HRESULT {
            DRAGDROP_S_USEDEFAULTCURSORS
        }
    }

    unsafe {
        OleInitialize(None).map_err(err)?;
        let result = shell_file_data(files).and_then(|data| {
            let drop_source: IDropSource = FileDropSource.into();
            DoDragDrop(&data, &drop_source, DROPEFFECT_COPY, &mut DROPEFFECT(0))
                .ok()
                .map_err(err)
        });
        OleUninitialize();
        result
    }
}

#[cfg(windows)]
fn shell_file_data(files: &[PathBuf]) -> Result<windows::Win32::System::Com::IDataObject, String> {
    use std::{iter::once, os::windows::ffi::OsStrExt};
    use windows::{
        Win32::UI::Shell::{
            BHID_DataObject, Common::ITEMIDLIST, ILCreateFromPathW, ILFree,
            SHCreateShellItemArrayFromIDLists,
        },
        core::PCWSTR,
    };
    struct ItemLists(Vec<*const ITEMIDLIST>);
    impl Drop for ItemLists {
        fn drop(&mut self) {
            for &item in &self.0 {
                unsafe { ILFree(Some(item)) };
            }
        }
    }

    let mut items = ItemLists(Vec::with_capacity(files.len()));
    for file in files {
        let wide: Vec<u16> = file
            .as_os_str()
            .encode_wide()
            .map(|unit| {
                if unit == u16::from(b'/') {
                    u16::from(b'\\')
                } else {
                    unit
                }
            })
            .chain(once(0))
            .collect();
        let item = unsafe { ILCreateFromPathW(PCWSTR(wide.as_ptr())) };
        if item.is_null() {
            return Err("Windows could not locate one of the original files.".into());
        }
        items.0.push(item);
    }
    unsafe {
        SHCreateShellItemArrayFromIDLists(&items.0)
            .and_then(|shell| shell.BindToHandler(None, &BHID_DataObject))
            .map_err(err)
    }
}

#[cfg(all(test, windows))]
#[test]
fn drag_data_contains_files_from_multiple_packaged_asset_folders() {
    use windows::Win32::{
        System::{
            Com::{DVASPECT_CONTENT, FORMATETC, TYMED_HGLOBAL},
            Ole::{CF_HDROP, OleInitialize, OleUninitialize, ReleaseStgMedium},
        },
        UI::Shell::{DragQueryFileW, HDROP},
    };
    let root = tempfile::tempdir().unwrap();
    let image = root.path().join("assets/one/My ref.png");
    let video = root.path().join("assets/two/Video reference.webm");
    for path in [&image, &video] {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, b"original file").unwrap();
    }
    let mut actual = Vec::new();
    unsafe {
        OleInitialize(None).unwrap();
        {
            let data = shell_file_data(&[image.clone(), video.clone()]).unwrap();
            let mut medium = data
                .GetData(&FORMATETC {
                    cfFormat: CF_HDROP.0,
                    dwAspect: DVASPECT_CONTENT.0,
                    lindex: -1,
                    tymed: TYMED_HGLOBAL.0 as u32,
                    ..Default::default()
                })
                .unwrap();
            let handle = HDROP(medium.u.hGlobal.0);
            let count = DragQueryFileW(handle, u32::MAX, None);
            for index in 0..count {
                let length = DragQueryFileW(handle, index, None) as usize;
                let mut buffer = vec![0; length + 1];
                DragQueryFileW(handle, index, Some(&mut buffer));
                actual.push(PathBuf::from(String::from_utf16_lossy(&buffer[..length])));
            }
            ReleaseStgMedium(&mut medium);
        }
        OleUninitialize();
    }
    // Windows Shell expands short (8.3) aliases in TEMP on some hosts.
    // Check both file identities in order, regardless of that spelling.
    assert_eq!(actual.len(), 2);
    for (received, expected) in actual.iter().zip([image, video]) {
        assert!(received.is_absolute());
        assert_eq!(received.canonicalize().unwrap(), expected.canonicalize().unwrap());
    }
}

async fn save_image(window: &WebviewWindow, transfer: &mut Transfer) -> Result<Value, String> {
    let name = transfer.path.file_name().ok_or("Invalid image name.")?;
    let extension = scene::extension(&name.to_string_lossy());
    let size = transfer.file.metadata().map_err(err)?.len();
    if transfer.source_size.is_some()
        || transfer.expected_size != Some(size)
        || size > 128 * 1024 * 1024
    {
        return Err("The image is too large or could not be transferred.".into());
    }
    transfer.file.rewind().map_err(err)?;
    let mut signature = [0; 8];
    transfer.file.read_exact(&mut signature).map_err(err)?;
    let (format, extensions): (_, &[_]) = match extension.as_str() {
        "png" if signature == *b"\x89PNG\r\n\x1a\n" => ("PNG image", &["png"]),
        "jpg" if signature.starts_with(&[0xff, 0xd8, 0xff]) => ("JPEG image", &["jpg", "jpeg"]),
        _ => return Err("Choose a valid PNG or JPG image.".into()),
    };
    let Some(chosen) = AsyncFileDialog::new()
        .set_parent(window)
        .set_title("Export image")
        .set_file_name(name.to_string_lossy())
        .add_filter(format, extensions)
        .save_file()
        .await
    else {
        return Ok(Value::Null);
    };
    let mut output = chosen.path().to_owned();
    let appended = output.extension().is_none();
    if appended {
        output.set_extension(&extension);
    }
    if !extensions.contains(&scene::extension(&output.to_string_lossy()).as_str()) {
        return Err(format!("Use the .{extension} extension for this image."));
    }
    let source = transfer.path.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut source = File::open(source).map_err(err)?;
        let parent = output.parent().ok_or("Invalid export folder.")?;
        let mut file = tempfile::NamedTempFile::new_in(parent).map_err(err)?;
        std::io::copy(&mut source, file.as_file_mut()).map_err(err)?;
        file.as_file().sync_all().map_err(err)?;
        if appended {
            file.persist_noclobber(&output).map_err(err)?;
        } else {
            file.persist(&output).map_err(err)?;
        }
        Ok(json!(output))
    })
    .await
    .map_err(err)?
}

// WebView2 can supply Explorer paths for dropped File objects. Virtual files
// without a path go through the same streaming transfer as compression output.
#[cfg(windows)]
pub fn listen_for_file_paths(window: &WebviewWindow) -> tauri::Result<()> {
    use tauri::Emitter;
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{
            ICoreWebView2File, ICoreWebView2WebMessageReceivedEventArgs2,
        },
        WebMessageReceivedEventHandler, take_pwstr,
    };
    use windows_core::{Interface, PWSTR};

    let target = window.clone();
    window.with_webview(move |view| unsafe {
        let Ok(core) = view.controller().CoreWebView2() else {
            return;
        };
        let handler = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let Ok(extra) = args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>() else {
                return Ok(());
            };
            let Ok(files) = extra.AdditionalObjects() else {
                return Ok(());
            };
            let mut count = 0;
            files.Count(&mut count)?;
            if count == 0 {
                return Ok(());
            }
            let mut message = PWSTR::null();
            args.TryGetWebMessageAsString(&mut message)?;
            let message = take_pwstr(message);
            let Some(id) = message
                .strip_prefix("frame-drop:")
                .and_then(|id| Uuid::parse_str(id).ok())
            else {
                return Ok(());
            };
            let paths: Vec<_> = (0..count.min(2048))
                .map(|index| {
                    let file = files
                        .GetValueAtIndex(index)
                        .ok()?
                        .cast::<ICoreWebView2File>()
                        .ok()?;
                    let mut path = PWSTR::null();
                    file.Path(&mut path).ok()?;
                    let path = PathBuf::from(take_pwstr(path));
                    (path.is_absolute() && path.is_file()).then_some(path)
                })
                .collect();
            let _ = target.emit("frame-drop-paths", json!({"id":id,"paths":paths}));
            Ok(())
        }));
        let _ = core.add_WebMessageReceived(&handler, &mut 0);
    })
}
