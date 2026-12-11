use base64::{Engine, engine::general_purpose::STANDARD};
use image::{DynamicImage, ImageFormat, ImageReader};
use quick_xml::{
    Reader as XmlReader, XmlVersion,
    events::{BytesStart, Event},
};
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    cmp::Ordering,
    env,
    ffi::OsStr,
    fs::File,
    io::{self, Cursor, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use zip::ZipArchive;

const PREVIEW_EDGE: u32 = 960;
const MAX_DOCUMENT_BYTES: u64 = 512 * 1024 * 1024;
const MAX_PAGE_BYTES: usize = 32 * 1024 * 1024;
const MAX_PAGE_COUNT: u32 = 16_384;
const MAX_ARCHIVE_ENTRIES: usize = 32_768;
const MAX_INDEX_BYTES: usize = 4 * 1024 * 1024;

pub(crate) fn supports(extension: &str) -> bool {
    matches!(
        extension,
        "tif" | "tiff" | "cbz" | "cbr" | "djvu" | "djv" | "xps" | "oxps"
    ) || is_office(extension)
}

pub(crate) fn is_office(extension: &str) -> bool {
    matches!(extension, "docx" | "odt" | "pptx" | "odp")
}

pub(crate) fn page_with_cache(path: &Path, index: u32, cache: &Path) -> Result<Value, String> {
    let extension = crate::scene::extension(&path.to_string_lossy());
    if !is_office(&extension) {
        return page(path, index);
    }
    office_page(path, index, cache, &extension)
}

pub(crate) fn page(path: &Path, index: u32) -> Result<Value, String> {
    let path = std::path::absolute(path).map_err(|_| "Could not open the document.")?;
    if !path.is_file() || path.metadata().map_err(crate::err)?.len() > MAX_DOCUMENT_BYTES {
        return Err("The document exceeds the 512 MB preview limit.".into());
    }
    let (pixels, count) = match crate::scene::extension(&path.to_string_lossy()).as_str() {
        "tif" | "tiff" => tiff_page(&path, index)?,
        "cbz" => cbz_page(&path, index)?,
        "cbr" => cbr_page(&path, index)?,
        "djvu" | "djv" => djvu_page(&path, index)?,
        "xps" | "oxps" => xps_page(&path, index)?,
        _ => return Err("This document format has no page preview.".into()),
    };
    let (width, height) = (pixels.width(), pixels.height());
    let pixels = if width.max(height) > PREVIEW_EDGE {
        pixels.resize(
            PREVIEW_EDGE,
            PREVIEW_EDGE,
            image::imageops::FilterType::Triangle,
        )
    } else {
        pixels
    };
    let mut output = Cursor::new(Vec::new());
    pixels
        .write_to(&mut output, ImageFormat::Png)
        .map_err(crate::err)?;
    Ok(json!({
        "pageCount": count,
        "width": width,
        "height": height,
        "image": format!("data:image/png;base64,{}", STANDARD.encode(output.into_inner())),
    }))
}

fn validate_index(count: u32, index: u32) -> Result<(), String> {
    if count > MAX_PAGE_COUNT {
        return Err("This document has too many pages to preview.".into());
    }
    if index >= count {
        return Err("Document page not found.".into());
    }
    Ok(())
}

// Read just the first directory's next-IFD pointer, without running the decoder for image imports.
pub(crate) fn is_multipage_tiff(path: &Path) -> bool {
    fn check(path: &Path) -> Option<bool> {
        let mut file = File::open(path).ok()?;
        let len = file.metadata().ok()?.len();
        let mut signature = [0; 4];
        file.read_exact(&mut signature).ok()?;
        let little = match &signature[..2] {
            b"II" => true,
            b"MM" => false,
            _ => return None,
        };
        fn number(file: &mut File, bytes: usize, little: bool) -> Option<u64> {
            let mut data = [0; 8];
            if little {
                file.read_exact(&mut data[..bytes]).ok()?;
                Some(u64::from_le_bytes(data))
            } else {
                file.read_exact(&mut data[8 - bytes..]).ok()?;
                Some(u64::from_be_bytes(data))
            }
        }
        let version = if little {
            u16::from_le_bytes([signature[2], signature[3]])
        } else {
            u16::from_be_bytes([signature[2], signature[3]])
        };
        let (offset_bytes, count_bytes, entry_bytes) = match version {
            42 => (4, 2, 12),
            43 if number(&mut file, 2, little)? == 8 && number(&mut file, 2, little)? == 0 => {
                (8, 8, 20)
            }
            _ => return None,
        };
        let first = number(&mut file, offset_bytes, little)?;
        let header_end = file.stream_position().ok()?;
        if first < header_end || first >= len {
            return None;
        }
        file.seek(SeekFrom::Start(first)).ok()?;
        let count = number(&mut file, count_bytes, little)?;
        let next_at = first
            .checked_add(count_bytes as u64)?
            .checked_add(count.checked_mul(entry_bytes)?)?;
        if next_at.checked_add(offset_bytes as u64)? > len {
            return None;
        }
        file.seek(SeekFrom::Start(next_at)).ok()?;
        let next = number(&mut file, offset_bytes, little)?;
        Some(next != first && next >= header_end && next.checked_add(count_bytes as u64)? <= len)
    }
    check(path).unwrap_or(false)
}

#[cfg(not(windows))]
fn tiff_page(_: &Path, _: u32) -> Result<(DynamicImage, u32), String> {
    Err("Multi-page TIFF previews require Windows.".into())
}

#[cfg(windows)]
fn tiff_page(path: &Path, index: u32) -> Result<(DynamicImage, u32), String> {
    use std::os::windows::ffi::OsStrExt;
    use windows::{
        Graphics::Imaging::{
            BitmapAlphaMode, BitmapDecoder, BitmapPixelFormat, BitmapTransform,
            ColorManagementMode, ExifOrientationMode,
        },
        Storage::{FileAccessMode, StorageFile},
        Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize, RoUninitialize},
        core::HSTRING,
    };

    struct Runtime;
    impl Drop for Runtime {
        fn drop(&mut self) {
            unsafe { RoUninitialize() };
        }
    }
    unsafe { RoInitialize(RO_INIT_MULTITHREADED) }.map_err(crate::err)?;
    let _runtime = Runtime;
    // The WinRT file loader expects ordinary Windows paths, including paths with spaces or Unicode.
    let path = path.as_os_str().encode_wide().collect::<Vec<_>>();
    let verbatim_prefix: Vec<_> = r"\\?\".encode_utf16().collect();
    let unc_prefix: Vec<_> = r"\\?\UNC\".encode_utf16().collect();
    let path = if let Some(unc) = path.strip_prefix(unc_prefix.as_slice()) {
        [r"\\".encode_utf16().collect::<Vec<_>>().as_slice(), unc].concat()
    } else {
        path.strip_prefix(verbatim_prefix.as_slice())
            .unwrap_or(&path)
            .to_vec()
    };
    let file = StorageFile::GetFileFromPathAsync(&HSTRING::from_wide(&path))
        .and_then(|op| op.join())
        .map_err(crate::err)?;
    let stream = file
        .OpenAsync(FileAccessMode::Read)
        .and_then(|op| op.join())
        .map_err(crate::err)?;
    let decoder = BitmapDecoder::CreateAsync(&stream)
        .and_then(|op| op.join())
        .map_err(crate::err)?;
    let count = decoder.FrameCount().map_err(crate::err)?;
    validate_index(count, index)?;
    let frame = decoder
        .GetFrameAsync(index)
        .and_then(|op| op.join())
        .map_err(crate::err)?;
    let width = frame.OrientedPixelWidth().map_err(crate::err)?;
    let height = frame.OrientedPixelHeight().map_err(crate::err)?;
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > 80_000_000 {
        return Err("This TIFF page is too large to preview.".into());
    }
    let scale = (f64::from(PREVIEW_EDGE) / f64::from(width.max(height))).min(1.0);
    let scaled_width = (f64::from(width) * scale).round().max(1.0) as u32;
    let scaled_height = (f64::from(height) * scale).round().max(1.0) as u32;
    let transform = BitmapTransform::new().map_err(crate::err)?;
    transform.SetScaledWidth(scaled_width).map_err(crate::err)?;
    transform
        .SetScaledHeight(scaled_height)
        .map_err(crate::err)?;
    let provider = frame
        .GetPixelDataTransformedAsync(
            BitmapPixelFormat::Rgba8,
            BitmapAlphaMode::Straight,
            &transform,
            ExifOrientationMode::RespectExifOrientation,
            ColorManagementMode::ColorManageToSRgb,
        )
        .and_then(|op| op.join())
        .map_err(crate::err)?;
    let bytes = provider.DetachPixelData().map_err(crate::err)?;
    let image = image::RgbaImage::from_raw(scaled_width, scaled_height, bytes.to_vec())
        .ok_or("Could not read the TIFF page pixels.")?;
    Ok((DynamicImage::ImageRgba8(image), count))
}

fn open_zip(path: &Path) -> Result<ZipArchive<File>, String> {
    let archive = ZipArchive::new(File::open(path).map_err(crate::err)?).map_err(crate::err)?;
    if archive.len() > MAX_ARCHIVE_ENTRIES {
        return Err("This document archive has too many entries to preview.".into());
    }
    Ok(archive)
}

fn read_limited(mut reader: impl Read, limit: usize) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    reader
        .by_ref()
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(io::Error::other("Document preview exceeds the byte limit."));
    }
    Ok(bytes)
}

fn read_zip_entry(
    archive: &mut ZipArchive<File>,
    name: &str,
    limit: usize,
) -> Result<Vec<u8>, String> {
    let entry = archive.by_name(name).map_err(crate::err)?;
    if entry.is_dir() || entry.size() > limit as u64 {
        return Err("Document preview exceeds the byte limit.".into());
    }
    read_limited(entry, limit).map_err(crate::err)
}

fn is_comic_page(name: &str) -> bool {
    !name.ends_with(['/', '\\'])
        && !name
            .split(['/', '\\'])
            .any(|part| part.starts_with('.') || part.eq_ignore_ascii_case("__MACOSX"))
        && matches!(
            crate::scene::extension(name).as_str(),
            "png" | "jpeg" | "jpg" | "webp" | "gif" | "bmp" | "tif" | "tiff"
        )
}

fn natural_order(left: &str, right: &str) -> Ordering {
    let (left_lower, right_lower) = (left.to_lowercase(), right.to_lowercase());
    let (mut a, mut b) = (left_lower.as_bytes(), right_lower.as_bytes());
    while let (Some(&x), Some(&y)) = (a.first(), b.first()) {
        if x.is_ascii_digit() && y.is_ascii_digit() {
            let run = |digits: &[u8]| {
                digits
                    .iter()
                    .take_while(|byte| byte.is_ascii_digit())
                    .count()
            };
            let (a_end, b_end) = (run(a), run(b));
            let trim_zeroes =
                |digits: &[u8]| digits.iter().take_while(|&&digit| digit == b'0').count();
            let (a_digits, b_digits) = (
                &a[trim_zeroes(&a[..a_end])..a_end],
                &b[trim_zeroes(&b[..b_end])..b_end],
            );
            let order = a_digits
                .len()
                .cmp(&b_digits.len())
                .then_with(|| a_digits.cmp(b_digits));
            if order != Ordering::Equal {
                return order;
            }
            (a, b) = (&a[a_end..], &b[b_end..]);
        } else {
            let order = x.cmp(&y);
            if order != Ordering::Equal {
                return order;
            }
            (a, b) = (&a[1..], &b[1..]);
        }
    }
    a.len().cmp(&b.len()).then_with(|| left.cmp(right))
}

fn decode_page(bytes: Vec<u8>) -> Result<DynamicImage, String> {
    let mut reader = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(crate::err)?;
    if !matches!(
        reader.format(),
        Some(
            ImageFormat::Png
                | ImageFormat::Jpeg
                | ImageFormat::WebP
                | ImageFormat::Gif
                | ImageFormat::Bmp
                | ImageFormat::Tiff
                | ImageFormat::Pnm
        )
    ) {
        return Err("This page uses an unsupported image format.".into());
    }
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16_384);
    limits.max_image_height = Some(16_384);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    reader.decode().map_err(crate::err)
}

fn cbz_page(path: &Path, index: u32) -> Result<(DynamicImage, u32), String> {
    let mut archive = open_zip(path)?;
    let mut names = archive
        .file_names()
        .filter(|name| is_comic_page(name))
        .map(str::to_owned)
        .collect::<Vec<_>>();
    names.sort_unstable_by(|a, b| natural_order(a, b));
    let count = names.len() as u32;
    validate_index(count, index)?;
    let bytes = read_zip_entry(&mut archive, &names[index as usize], MAX_PAGE_BYTES)?;
    Ok((decode_page(bytes)?, count))
}

fn installed_tool(name: &str) -> Option<PathBuf> {
    let name = if Path::new(name).extension().is_some() {
        name.to_owned()
    } else {
        format!("{name}{}", env::consts::EXE_SUFFIX)
    };
    env::var_os("PATH")
        .into_iter()
        .flat_map(|paths| env::split_paths(&paths).collect::<Vec<_>>())
        .filter(|path| path.is_absolute())
        .map(|path| path.join(&name))
        .find(|path| path.is_file())
}

fn run_tool(tool: &Path, args: &[&OsStr], max_bytes: usize) -> Result<Vec<u8>, String> {
    run_tool_with_timeout(tool, args, max_bytes, Duration::from_secs(12))
}

fn run_tool_with_timeout(
    tool: &Path,
    args: &[&OsStr],
    max_bytes: usize,
    timeout: Duration,
) -> Result<Vec<u8>, String> {
    let mut command = Command::new(tool);
    command
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let mut child = command.spawn().map_err(crate::err)?;
    let stdout = child.stdout.take().expect("subprocess stdout was piped");
    let (send, receive) = mpsc::sync_channel(1);
    thread::spawn(move || {
        let _ = send.send(read_limited(stdout, max_bytes));
    });
    let deadline = Instant::now() + timeout;
    let mut bytes = None;
    loop {
        if bytes.is_none() {
            match receive.try_recv() {
                Ok(Ok(output)) => bytes = Some(output),
                Ok(Err(error)) => {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(crate::err(error));
                }
                Err(mpsc::TryRecvError::Empty) => {}
                Err(mpsc::TryRecvError::Disconnected) => break,
            }
        }
        if let Some(status) = child.try_wait().map_err(crate::err)? {
            if !status.success() {
                return Err("The document renderer could not read this file.".into());
            }
            if let Some(output) = bytes {
                return Ok(output);
            }
        }
        if Instant::now() >= deadline {
            break;
        }
        thread::sleep(Duration::from_millis(15));
    }
    let _ = child.kill();
    let _ = child.wait();
    Err("The document preview took too long.".into())
}

fn cbr_page(path: &Path, index: u32) -> Result<(DynamicImage, u32), String> {
    let mut signature = [0; 7];
    File::open(path)
        .and_then(|mut file| file.read_exact(&mut signature))
        .map_err(crate::err)?;
    if signature != *b"Rar!\x1a\x07\x00" && signature != *b"Rar!\x1a\x07\x01" {
        return Err("This file is not a readable RAR comic archive.".into());
    }
    let tar = system_tar().ok_or("Install bsdtar with RAR support to preview CBR files.")?;
    let list = run_tool(
        &tar,
        &[OsStr::new("-tf"), path.as_os_str()],
        MAX_INDEX_BYTES,
    )?;
    let list = std::str::from_utf8(&list).map_err(|_| "The comic has unsupported file names.")?;
    let mut names = list
        .lines()
        .filter(|name| !name.contains(['*', '?', '[', ']', '\\']) && is_comic_page(name))
        .collect::<Vec<_>>();
    names.sort_unstable_by(|a, b| natural_order(a, b));
    let count = names.len() as u32;
    validate_index(count, index)?;
    let bytes = run_tool(
        &tar,
        &[
            OsStr::new("-xOf"),
            path.as_os_str(),
            OsStr::new("--"),
            OsStr::new(names[index as usize]),
        ],
        MAX_PAGE_BYTES,
    )?;
    Ok((decode_page(bytes)?, count))
}

fn system_tar() -> Option<PathBuf> {
    #[cfg(windows)]
    if let Some(path) = env::var_os("SystemRoot")
        .map(|root| PathBuf::from(root).join("System32/tar.exe"))
        .filter(|path| path.is_file())
    {
        return Some(path);
    }
    installed_tool("bsdtar")
}

fn djvu_page(path: &Path, index: u32) -> Result<(DynamicImage, u32), String> {
    let tool_error = "Install DjVuLibre and add ddjvu and djvused to PATH to preview DjVu files.";
    let decoder = installed_tool("ddjvu").ok_or(tool_error)?;
    let inspector = installed_tool("djvused").ok_or(tool_error)?;
    let count = run_tool(
        &inspector,
        &[OsStr::new("-e"), OsStr::new("n"), path.as_os_str()],
        4096,
    )?;
    let count = std::str::from_utf8(&count)
        .ok()
        .and_then(|count| count.trim().parse().ok())
        .ok_or("Could not read the DjVu page count.")?;
    validate_index(count, index)?;
    let page = format!("-page={}", index + 1);
    let size = format!("-size={PREVIEW_EDGE}x{PREVIEW_EDGE}");
    let bytes = run_tool(
        &decoder,
        &[
            OsStr::new("-format=ppm"),
            OsStr::new(&page),
            OsStr::new(&size),
            path.as_os_str(),
            OsStr::new("-"),
        ],
        MAX_PAGE_BYTES,
    )?;
    Ok((decode_page(bytes)?, count))
}

fn opc_path(base: &str, name: &str) -> Option<String> {
    let decoded = percent_encoding::percent_decode_str(name)
        .decode_utf8()
        .ok()?;
    if decoded.starts_with("//") || decoded.contains(['\\', ':', '?', '#', '\0']) {
        return None;
    }
    let directory = if decoded.starts_with('/') {
        ""
    } else {
        base.rsplit_once('/').map_or("", |(directory, _)| directory)
    };
    let mut parts = directory
        .split('/')
        .filter(|part| !part.is_empty())
        .collect::<Vec<_>>();
    for part in decoded.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            _ => parts.push(part),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn xml_attribute(element: &BytesStart<'_>, key: &str) -> Option<String> {
    element
        .attributes()
        .filter_map(Result::ok)
        .find(|attribute| attribute.key.as_ref() == key)?
        .normalized_value(XmlVersion::Implicit1_0)
        .ok()
        .map(Cow::into_owned)
}

fn visit_xml(
    bytes: &[u8],
    tag: &str,
    mut visit: impl FnMut(&BytesStart<'_>) -> Result<(), String>,
) -> Result<(), String> {
    let bad_encoding = "Could not read the XPS document index encoding.";
    let text = match bytes {
        [0xff, 0xfe, rest @ ..] | [0xfe, 0xff, rest @ ..] if rest.len().is_multiple_of(2) => {
            let decode = if bytes[0] == 0xff {
                u16::from_le_bytes
            } else {
                u16::from_be_bytes
            };
            let units = rest
                .chunks_exact(2)
                .map(|pair| decode([pair[0], pair[1]]))
                .collect::<Vec<_>>();
            Cow::Owned(String::from_utf16(&units).map_err(|_| bad_encoding)?)
        }
        _ => Cow::Borrowed(std::str::from_utf8(bytes).map_err(|_| bad_encoding)?),
    };
    let mut xml = XmlReader::from_str(&text);
    loop {
        match xml.read_event().map_err(crate::err)? {
            Event::Start(element) | Event::Empty(element)
                if element.local_name().as_ref() == tag =>
            {
                visit(&element)?
            }
            Event::DocType(_) => {
                return Err("This XPS index uses an unsupported document type.".into());
            }
            Event::Eof => return Ok(()),
            _ => {}
        }
    }
}

fn xps_page_count(path: &Path) -> Result<u32, String> {
    let mut archive = open_zip(path)?;
    let root = read_zip_entry(&mut archive, "_rels/.rels", MAX_INDEX_BYTES)?;
    let mut sequence = None;
    visit_xml(&root, "Relationship", |element| {
        if sequence.is_none()
            && xml_attribute(element, "Type")
                .is_some_and(|kind| kind.ends_with("/fixedrepresentation"))
            && xml_attribute(element, "TargetMode").as_deref() != Some("External")
        {
            sequence = xml_attribute(element, "Target").and_then(|target| opc_path("", &target));
        }
        Ok(())
    })?;
    let sequence = sequence.ok_or("This XPS file has no document sequence.")?;
    let index = read_zip_entry(&mut archive, &sequence, MAX_INDEX_BYTES)?;
    let mut remaining = 4 * MAX_INDEX_BYTES;
    let mut count = 0;
    visit_xml(&index, "DocumentReference", |reference| {
        let source = xml_attribute(reference, "Source")
            .and_then(|source| opc_path(&sequence, &source))
            .ok_or("This XPS file contains an invalid document reference.")?;
        let document = read_zip_entry(&mut archive, &source, MAX_INDEX_BYTES.min(remaining))?;
        remaining -= document.len();
        visit_xml(&document, "PageContent", |page| {
            if xml_attribute(page, "Source").is_some() {
                count += 1;
                if count > MAX_PAGE_COUNT {
                    return Err("This XPS file has too many pages to preview.".into());
                }
            }
            Ok(())
        })
    })?;
    Ok(count)
}

fn xps_page(path: &Path, index: u32) -> Result<(DynamicImage, u32), String> {
    let tool = installed_tool("mutool")
        .ok_or("Install MuPDF and add mutool to PATH to preview XPS files.")?;
    let count = xps_page_count(path)?;
    validate_index(count, index)?;
    let page = (index + 1).to_string();
    let edge = PREVIEW_EDGE.to_string();
    let options = [
        "draw", "-q", "-F", "png", "-o", "-", "-w", &edge, "-h", &edge,
    ];
    let mut args = options.into_iter().map(OsStr::new).collect::<Vec<_>>();
    args.extend([path.as_os_str(), OsStr::new(&page)]);
    let bytes = run_tool(&tool, &args, MAX_PAGE_BYTES)?;
    Ok((decode_page(bytes)?, count))
}

#[cfg(not(windows))]
fn office_page(_: &Path, _: u32, _: &Path, _: &str) -> Result<Value, String> {
    Err("Office page previews require Windows and LibreOffice.".into())
}

#[cfg(windows)]
fn office_tool() -> Option<PathBuf> {
    let installed = ["ProgramFiles", "ProgramFiles(x86)", "LocalAppData"]
        .into_iter()
        .filter_map(env::var_os)
        .map(|root| PathBuf::from(root).join("LibreOffice/program/soffice.com"))
        .find(|path| path.is_file());
    installed.or_else(|| installed_tool("soffice.com"))
}

#[cfg(windows)]
fn office_page(path: &Path, index: u32, cache: &Path, extension: &str) -> Result<Value, String> {
    let tool = office_tool().ok_or("Install LibreOffice to preview Office documents by page.")?;
    let pdf = office_pdf(&tool, path, cache, extension)?;
    crate::document_preview::pdf_page(&pdf, index)
}

// A disposable profile keeps preview conversion separate from the user's settings and documents.
#[cfg(windows)]
const OFFICE_PROFILE: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry">
  <item oor:path="/org.openoffice.Office.Common/Security/Scripting">
    <prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop>
    <prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop>
    <prop oor:name="DisableActiveContent" oor:op="fuse"><value>true</value></prop>
    <prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Writer/Content/Update">
    <prop oor:name="Link" oor:op="fuse"><value>2</value></prop>
  </item>
  <item oor:path="/org.openoffice.Office.Calc/Content/Update">
    <prop oor:name="Link" oor:op="fuse"><value>1</value></prop>
  </item>
</oor:items>"#;

#[cfg(windows)]
fn office_pdf(tool: &Path, path: &Path, cache: &Path, extension: &str) -> Result<PathBuf, String> {
    use base64::engine::general_purpose::URL_SAFE_NO_PAD;
    use sha2::{Digest, Sha256};
    use std::{fs, sync::Mutex, time::UNIX_EPOCH};

    static CONVERSIONS: Mutex<()> = Mutex::new(());
    let source = File::open(path).map_err(crate::err)?;
    let metadata = source.metadata().map_err(crate::err)?;
    if !metadata.is_file() || metadata.len() > MAX_DOCUMENT_BYTES {
        return Err("The document exceeds the 512 MB preview limit.".into());
    }
    let mut key = Sha256::new();
    key.update(OFFICE_PROFILE.as_bytes());
    key.update(tool.as_os_str().as_encoded_bytes());
    if let Some(tool_version) = fs::metadata(tool)
        .ok()
        .and_then(|info| info.modified().ok())
        .and_then(|date| date.duration_since(UNIX_EPOCH).ok())
    {
        key.update(tool_version.as_nanos().to_le_bytes());
    }
    key.update(path.as_os_str().as_encoded_bytes());
    key.update(metadata.len().to_le_bytes());
    if let Some(modified) = metadata
        .modified()
        .ok()
        .and_then(|date| date.duration_since(UNIX_EPOCH).ok())
    {
        key.update(modified.as_nanos().to_le_bytes());
    }
    let pdf = cache.join(format!("{}.pdf", URL_SAFE_NO_PAD.encode(key.finalize())));
    if pdf.is_file() {
        return Ok(pdf);
    }
    let _conversion = CONVERSIONS.lock().map_err(crate::err)?;
    if pdf.is_file() {
        return Ok(pdf);
    }

    fs::create_dir_all(cache).map_err(crate::err)?;
    let work = tempfile::Builder::new()
        .prefix("office-")
        .tempdir_in(cache)
        .map_err(crate::err)?;
    let source_path = work.path().join(format!("document.{extension}"));
    let mut isolated_file = File::create(&source_path).map_err(crate::err)?;
    let bytes = io::copy(&mut source.take(MAX_DOCUMENT_BYTES + 1), &mut isolated_file)
        .map_err(crate::err)?;
    drop(isolated_file);
    if bytes > MAX_DOCUMENT_BYTES {
        return Err("The document exceeds the 512 MB preview limit.".into());
    }
    let profile = work.path().join("profile");
    let settings = profile.join("user");
    fs::create_dir_all(&settings).map_err(crate::err)?;
    fs::write(settings.join("registrymodifications.xcu"), OFFICE_PROFILE).map_err(crate::err)?;
    let profile_url = url::Url::from_directory_path(&profile)
        .map_err(|_| "Could not create the isolated LibreOffice profile.")?;
    let profile_arg = format!("-env:UserInstallation={profile_url}");
    let options = [
        &profile_arg,
        "--headless",
        "--norestore",
        "--nodefault",
        "--convert-to",
        "pdf",
        "--outdir",
    ];
    let mut args = options.into_iter().map(OsStr::new).collect::<Vec<_>>();
    args.extend([work.path().as_os_str(), source_path.as_os_str()]);
    run_tool_with_timeout(tool, &args, 64 * 1024, Duration::from_secs(40))?;

    let converted = work.path().join("document.pdf");
    let mut output = File::open(&converted)
        .map_err(|_| "LibreOffice could not convert this document to pages.")?;
    let mut signature = [0; 5];
    output.read_exact(&mut signature).map_err(crate::err)?;
    if &signature != b"%PDF-" || output.metadata().map_err(crate::err)?.len() > MAX_DOCUMENT_BYTES {
        return Err("LibreOffice returned an invalid or oversized preview.".into());
    }
    drop(output);
    fs::rename(converted, &pdf).map_err(crate::err)?;
    Ok(pdf)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::{ZipWriter, write::SimpleFileOptions};

    #[test]
    fn reads_cbz_in_natural_order_ignoring_macos_metadata() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("comic.cbz");
        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        for (name, width) in [
            ("folder/p10.png", 10),
            ("folder/p2.png", 2),
            ("__MACOSX/extra.png", 4),
            ("folder/p001.png", 1),
        ] {
            let mut png = Cursor::new(Vec::new());
            DynamicImage::new_rgba8(width, 3)
                .write_to(&mut png, ImageFormat::Png)
                .unwrap();
            zip.start_file(name, SimpleFileOptions::default()).unwrap();
            zip.write_all(&png.into_inner()).unwrap();
        }
        zip.finish().unwrap();
        let page = super::page(&path, 1).unwrap();
        assert_eq!(page["pageCount"], 3);
        assert_eq!(page["width"], 2);
        assert_eq!(page["height"], 3);
        assert!(super::page(&path, 3).is_err());
    }

    fn tiff_fixture(second_frame: bool) -> Vec<u8> {
        let directory_size = 2u32 + 9 * 12 + 4;
        let second = 8 + directory_size;
        let strip = if second_frame {
            second + directory_size
        } else {
            second
        };
        let mut bytes = Vec::from(*b"II*\x00\x08\x00\x00\x00");
        for frame in 0..if second_frame { 2 } else { 1 } {
            bytes.extend(9u16.to_le_bytes());
            let tags = [
                (256, 4, 1),
                (257, 4, 1),
                (258, 3, 8),
                (259, 3, 1),
                (262, 3, 1),
                (273, 4, strip + frame),
                (277, 3, 1),
                (278, 4, 1),
                (279, 4, 1),
            ];
            for (tag, kind, value) in tags {
                bytes.extend((tag as u16).to_le_bytes());
                bytes.extend((kind as u16).to_le_bytes());
                bytes.extend(1u32.to_le_bytes());
                bytes.extend(value.to_le_bytes());
            }
            bytes.extend(
                if frame == 0 && second_frame {
                    second
                } else {
                    0
                }
                .to_le_bytes(),
            );
        }
        bytes.push(30);
        if second_frame {
            bytes.push(220);
        }
        bytes
    }

    #[test]
    fn distinguishes_single_frame_and_multipage_tiff_headers() {
        let folder = tempfile::tempdir().unwrap();
        let single = folder.path().join("single.tif");
        let multiple = folder.path().join("multiple.tiff");
        std::fs::write(&single, tiff_fixture(false)).unwrap();
        std::fs::write(&multiple, tiff_fixture(true)).unwrap();
        assert!(!is_multipage_tiff(&single));
        assert!(is_multipage_tiff(&multiple));
        #[cfg(windows)]
        {
            let (first, count) = tiff_page(&multiple.canonicalize().unwrap(), 0).unwrap();
            let (second, _) = tiff_page(&multiple.canonicalize().unwrap(), 1).unwrap();
            assert_eq!(count, 2);
            assert_ne!(first.to_rgba8(), second.to_rgba8());
        }
    }

    #[test]
    fn counts_xps_manifest_pages_from_package_relationships() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("fixed.oxps");
        let mut zip = ZipWriter::new(File::create(&path).unwrap());
        for (name, xml) in [
            (
                "_rels/.rels",
                r#"<Relationships><Relationship Type="http://schemas.openxps.org/oxps/v1.0/fixedrepresentation" Target="/FixedDocumentSequence.fdseq"/></Relationships>"#,
            ),
            (
                "FixedDocumentSequence.fdseq",
                r#"<FixedDocumentSequence><DocumentReference Source="Documents/First%20Document.fdoc"/><DocumentReference Source="/Other.fdoc"/></FixedDocumentSequence>"#,
            ),
            (
                "Documents/First Document.fdoc",
                r#"<FixedDocument><PageContent Source="Pages/1.fpage"/><PageContent Source="Pages/2.fpage"/></FixedDocument>"#,
            ),
            (
                "Other.fdoc",
                r#"<FixedDocument><PageContent Source="Other.fpage"/></FixedDocument>"#,
            ),
        ] {
            zip.start_file(name, SimpleFileOptions::default()).unwrap();
            zip.write_all(xml.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        assert_eq!(xps_page_count(&path).unwrap(), 3);
        assert!(opc_path("a/b", "../../escaped").is_none());
    }
}
