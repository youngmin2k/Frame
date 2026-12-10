use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use image::{DynamicImage, ImageFormat, ImageReader, Limits};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{BufReader, Cursor, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};
use tauri::async_runtime::Mutex;
use zip::ZipArchive;

const PREVIEW_SIZE: u32 = 768;
const MAX_EMBEDDED_BYTES: u64 = 24 * 1024 * 1024;
const MAX_SOURCE_SIDE: u32 = 8192;

const OPEN_XML: &[&str] = &[
    "docx", "docm", "dotx", "dotm", "pptx", "pptm", "potx", "potm", "ppsx", "ppsm", "xlsx", "xlsm",
    "xltx", "xltm", "xlsb",
];
const OPEN_DOCUMENT: &[&str] = &["odt", "ods", "odp", "odg", "ott", "ots", "otp", "otg"];
const DESIGNS: &[&str] = &[
    "ai", "blend", "ora", "kra", "psd", "psb", "afdesign", "afphoto",
];
const SPECIAL_IMAGES: &[&str] = &[
    "heic", "heics", "heif", "hif", "exr", "dng", "arw", "cr2", "cr3", "nef", "nrw", "orf", "rw2",
    "raf", "pef", "srw", "raw",
];

pub(crate) fn eligible(extension: &str) -> bool {
    OPEN_XML.contains(&extension)
        || OPEN_DOCUMENT.contains(&extension)
        || DESIGNS.contains(&extension)
        || SPECIAL_IMAGES.contains(&extension)
        || matches!(extension, "doc" | "xls" | "ppt")
}

#[derive(Default)]
pub(crate) struct FileThumbnails(Mutex<()>);

impl FileThumbnails {
    pub(crate) async fn get(&self, source: PathBuf, cache: PathBuf) -> Option<PathBuf> {
        let _preview_slot = self.0.lock().await;
        tauri::async_runtime::spawn_blocking(move || generate(&source, &cache))
            .await
            .ok()
            .flatten()
    }
}

fn generate(source: &Path, cache: &Path) -> Option<PathBuf> {
    let extension = source.extension()?.to_str()?.to_ascii_lowercase();
    if !eligible(&extension) {
        return None;
    }
    let metadata = source.metadata().ok()?;
    if !metadata.is_file() {
        return None;
    }
    let mut key = Sha256::new();
    key.update(source.as_os_str().as_encoded_bytes());
    key.update(metadata.len().to_le_bytes());
    key.update(
        metadata
            .modified()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_nanos()
            .to_le_bytes(),
    );
    let preview = cache.join(format!("{}.png", URL_SAFE_NO_PAD.encode(key.finalize())));
    if preview.is_file() {
        return Some(preview);
    }
    let pixels = if extension == "exr" {
        exr_preview(source)
    } else {
        embedded_preview(source, &extension)
    }
    .or_else(|| native_preview(source))?;
    let pixels = if pixels.width() > PREVIEW_SIZE || pixels.height() > PREVIEW_SIZE {
        pixels.thumbnail(PREVIEW_SIZE, PREVIEW_SIZE)
    } else {
        pixels
    };
    fs::create_dir_all(cache).ok()?;
    let mut output = tempfile::NamedTempFile::new_in(cache).ok()?;
    pixels
        .write_to(output.as_file_mut(), ImageFormat::Png)
        .ok()?;
    output.persist(&preview).ok()?;
    Some(preview)
}

fn embedded_preview(source: &Path, extension: &str) -> Option<DynamicImage> {
    let files: &[&str] = match extension {
        "ora" | "kra" => &["Thumbnails/thumbnail.png", "preview.png", "mergedimage.png"],
        "psd" | "psb" => return photoshop_preview(File::open(source).ok()?),
        "blend" => return blender_preview(File::open(source).ok()?),
        _ if OPEN_XML.contains(&extension) => &[
            "docProps/thumbnail.jpeg",
            "docProps/thumbnail.jpg",
            "docProps/thumbnail.png",
        ],
        _ if OPEN_DOCUMENT.contains(&extension) => &["Thumbnails/thumbnail.png"],
        _ => return None,
    };
    let mut zip = ZipArchive::new(File::open(source).ok()?).ok()?;
    for name in files {
        let Ok(entry) = zip.by_name(name) else {
            continue;
        };
        if entry.size() > MAX_EMBEDDED_BYTES {
            continue;
        }
        let mut bytes = Vec::new();
        if entry
            .take(MAX_EMBEDDED_BYTES + 1)
            .read_to_end(&mut bytes)
            .is_ok()
            && let Some(pixels) = decode_embedded(bytes)
        {
            return Some(pixels);
        }
    }
    None
}

fn decode_embedded(data: Vec<u8>) -> Option<DynamicImage> {
    if data.len() as u64 > MAX_EMBEDDED_BYTES {
        return None;
    }
    let mut reader = ImageReader::new(Cursor::new(data))
        .with_guessed_format()
        .ok()?;
    if !matches!(reader.format(), Some(ImageFormat::Png | ImageFormat::Jpeg)) {
        return None;
    }
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SOURCE_SIDE);
    limits.max_image_height = Some(MAX_SOURCE_SIDE);
    limits.max_alloc = Some(96 * 1024 * 1024);
    reader.limits(limits);
    reader.decode().ok()
}

fn exr_preview(source: &Path) -> Option<DynamicImage> {
    let file = File::open(source).ok()?;
    if file.metadata().ok()?.len() > 256 * 1024 * 1024 {
        return None;
    }
    let mut reader = ImageReader::with_format(BufReader::new(file), ImageFormat::OpenExr);
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_SOURCE_SIDE);
    limits.max_image_height = Some(MAX_SOURCE_SIDE);
    limits.max_alloc = Some(160 * 1024 * 1024);
    reader.limits(limits);
    let pixels = reader.decode().ok()?;
    let pixels = if pixels.width() > PREVIEW_SIZE || pixels.height() > PREVIEW_SIZE {
        pixels.thumbnail(PREVIEW_SIZE, PREVIEW_SIZE)
    } else {
        pixels
    };
    let pixels = pixels.into_rgba32f();
    let display = image::RgbaImage::from_fn(pixels.width(), pixels.height(), |x, y| {
        let [r, g, b, alpha] = pixels.get_pixel(x, y).0;
        let alpha = if alpha.is_finite() {
            alpha.clamp(0.0, 1.0)
        } else {
            0.0
        };
        if alpha == 0.0 {
            return image::Rgba([0, 0, 0, 0]);
        }
        // OpenEXR RGBA uses associated alpha. PNG stores straight alpha.
        let [r, g, b] = [r, g, b].map(|value| {
            if value.is_finite() {
                (value / alpha).clamp(0.0, 10000.0)
            } else {
                0.0
            }
        });
        let luminance = r * 0.2126 + g * 0.7152 + b * 0.0722;
        let display_channel = |value: f32| {
            let linear = value / (1.0 + luminance * 0.25);
            let srgb = if linear <= 0.0031308 {
                12.92 * linear
            } else {
                1.055 * linear.powf(1.0 / 2.4) - 0.055
            };
            (srgb.clamp(0.0, 1.0) * 255.0).round() as u8
        };
        image::Rgba([
            display_channel(r),
            display_channel(g),
            display_channel(b),
            (alpha * 255.0).round() as u8,
        ])
    });
    Some(DynamicImage::ImageRgba8(display))
}

fn read<const N: usize>(reader: &mut impl Read) -> Option<[u8; N]> {
    let mut bytes = [0; N];
    reader.read_exact(&mut bytes).ok()?;
    Some(bytes)
}

fn photoshop_preview(mut file: impl Read + Seek) -> Option<DynamicImage> {
    let header = read::<26>(&mut file)?;
    if &header[..4] != b"8BPS" || !matches!([header[4], header[5]], [0, 1] | [0, 2]) {
        return None;
    }
    let color_data = u32::from_be_bytes(read(&mut file)?);
    file.seek(SeekFrom::Current(i64::from(color_data))).ok()?;
    let resources_size = u64::from(u32::from_be_bytes(read(&mut file)?));
    let end = file.stream_position().ok()?.checked_add(resources_size)?;
    for _ in 0..4096 {
        if end.saturating_sub(file.stream_position().ok()?) < 12
            || read::<4>(&mut file)? != *b"8BIM"
        {
            return None;
        }
        let id = u16::from_be_bytes(read(&mut file)?);
        let [name_length] = read(&mut file)?;
        let name_padding = 1 - name_length % 2;
        file.seek(SeekFrom::Current(
            i64::from(name_length) + i64::from(name_padding),
        ))
        .ok()?;
        let length = u64::from(u32::from_be_bytes(read(&mut file)?));
        let data_start = file.stream_position().ok()?;
        let next = data_start.checked_add(length + length % 2)?;
        if next > end {
            return None;
        }
        if matches!(id, 1033 | 1036) && (28..=MAX_EMBEDDED_BYTES + 28).contains(&length) {
            let format = u32::from_be_bytes(read(&mut file)?);
            if format == 1 {
                file.seek(SeekFrom::Start(data_start + 28)).ok()?;
                let mut bytes = vec![0; (length - 28) as usize];
                file.read_exact(&mut bytes).ok()?;
                if let Some(pixels) = decode_embedded(bytes) {
                    return Some(pixels);
                }
            }
        }
        file.seek(SeekFrom::Start(next)).ok()?;
    }
    None
}

fn blender_preview(mut file: impl Read + Seek) -> Option<DynamicImage> {
    let header = read::<12>(&mut file)?;
    if &header[..7] != b"BLENDER" || !header[9..].iter().all(u8::is_ascii_digit) {
        return None;
    }
    let rest_of_block_header = match header[7] {
        b'_' => 12,
        b'-' => 16,
        _ => return None,
    };
    let integer = match header[8] {
        b'v' => u32::from_le_bytes,
        b'V' => u32::from_be_bytes,
        _ => return None,
    };
    // Uncompressed legacy .blend files keep the generated thumbnail near the header.
    for _ in 0..32 {
        if file.stream_position().ok()? > MAX_EMBEDDED_BYTES {
            return None;
        }
        let code = read::<4>(&mut file)?;
        let size = u64::from(integer(read(&mut file)?));
        file.seek(SeekFrom::Current(rest_of_block_header)).ok()?;
        match &code {
            b"ENDB" => return None,
            b"TEST" if (8..=MAX_EMBEDDED_BYTES).contains(&size) => {
                let width = integer(read(&mut file)?);
                let height = integer(read(&mut file)?);
                if width == 0
                    || height == 0
                    || width > MAX_SOURCE_SIDE
                    || height > MAX_SOURCE_SIDE
                    || u64::from(width) * u64::from(height) * 4 != size - 8
                {
                    return None;
                }
                let mut pixels = vec![0; (size - 8) as usize];
                file.read_exact(&mut pixels).ok()?;
                let pixels = image::RgbaImage::from_raw(width, height, pixels)?;
                return Some(DynamicImage::ImageRgba8(image::imageops::flip_vertical(
                    &pixels,
                )));
            }
            _ => {
                file.seek(SeekFrom::Current(size as i64)).ok()?;
            }
        }
    }
    None
}

#[cfg(not(windows))]
fn native_preview(_: &Path) -> Option<DynamicImage> {
    None
}

#[cfg(windows)]
fn native_preview(path: &Path) -> Option<DynamicImage> {
    use std::os::windows::ffi::OsStrExt;
    use windows::Win32::{
        Foundation::{RPC_E_CHANGED_MODE, SIZE},
        Graphics::Gdi::{
            BI_RGB, BITMAP, BITMAPINFO, BITMAPINFOHEADER, CreateCompatibleDC, DIB_RGB_COLORS,
            DeleteDC, DeleteObject, GetDIBits, GetObjectW, HBITMAP,
        },
        System::Com::{
            COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
        },
        UI::Shell::{IShellItemImageFactory, SHCreateItemFromParsingName, SIIGBF_THUMBNAILONLY},
    };
    use windows::core::PCWSTR;

    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { CoUninitialize() }
        }
    }
    struct Bitmap(HBITMAP);
    impl Drop for Bitmap {
        fn drop(&mut self) {
            let _ = unsafe { DeleteObject(self.0.into()) };
        }
    }

    // Ask Windows for a real thumbnail, never an extension-dependent application icon.
    let status = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) };
    let _apartment = if status.is_ok() {
        Some(Apartment)
    } else if status == RPC_E_CHANGED_MODE {
        None
    } else {
        return None;
    };
    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .map(|unit| {
            if unit == u16::from(b'/') {
                u16::from(b'\\')
            } else {
                unit
            }
        })
        .chain(std::iter::once(0))
        .collect();
    let factory: IShellItemImageFactory =
        unsafe { SHCreateItemFromParsingName(PCWSTR(wide.as_ptr()), None).ok()? };
    let size = PREVIEW_SIZE as i32;
    let bitmap = Bitmap(unsafe {
        factory
            .GetImage(SIZE { cx: size, cy: size }, SIIGBF_THUMBNAILONLY)
            .ok()?
    });
    let mut object = BITMAP::default();
    let bytes = unsafe {
        GetObjectW(
            bitmap.0.into(),
            size_of::<BITMAP>() as i32,
            Some((&mut object as *mut BITMAP).cast()),
        )
    };
    let (width, height) = (object.bmWidth, object.bmHeight);
    if bytes == 0 || !(1..=size).contains(&width) || !(1..=size).contains(&height) {
        return None;
    }
    let mut bgra = vec![0u8; width as usize * height as usize * 4];
    let mut info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width,
            biHeight: -height,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let dc = unsafe { CreateCompatibleDC(None) };
    if dc.is_invalid() {
        return None;
    }
    let rows = unsafe {
        GetDIBits(
            dc,
            bitmap.0,
            0,
            height as u32,
            Some(bgra.as_mut_ptr().cast()),
            &mut info,
            DIB_RGB_COLORS,
        )
    };
    let _ = unsafe { DeleteDC(dc) };
    if rows != height {
        return None;
    }
    let has_alpha = object.bmBitsPixel == 32 && bgra.chunks_exact(4).any(|pixel| pixel[3] != 0);
    for pixel in bgra.chunks_exact_mut(4) {
        pixel.swap(0, 2);
        if !has_alpha {
            pixel[3] = 255;
        } else if pixel[3] != 0 && pixel[3] != 255 {
            let alpha = u16::from(pixel[3]);
            for channel in &mut pixel[..3] {
                *channel = (u16::from(*channel) * 255 / alpha).min(255) as u8;
            }
        }
    }
    Some(DynamicImage::ImageRgba8(image::RgbaImage::from_raw(
        width as u32,
        height as u32,
        bgra,
    )?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::{ZipWriter, write::SimpleFileOptions};

    fn encoded(format: ImageFormat, width: u32, height: u32) -> Vec<u8> {
        let mut output = Cursor::new(Vec::new());
        let pixels = image::RgbImage::from_pixel(width, height, image::Rgb([130, 60, 20]));
        DynamicImage::ImageRgb8(pixels)
            .write_to(&mut output, format)
            .unwrap();
        output.into_inner()
    }

    fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
        let mut zip = ZipWriter::new(File::create(path).unwrap());
        for (name, bytes) in entries {
            zip.start_file(*name, SimpleFileOptions::default()).unwrap();
            zip.write_all(bytes).unwrap();
        }
        zip.finish().unwrap();
    }

    #[test]
    fn office_thumbnail_reuses_cache_without_changing_the_source() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("slides.pptx");
        write_zip(
            &source,
            &[(
                "docProps/thumbnail.jpeg",
                &encoded(ImageFormat::Jpeg, 32, 18),
            )],
        );
        let original = fs::read(&source).unwrap();
        let cache = root.path().join("cache");
        let first = generate(&source, &cache).unwrap();
        assert_eq!(generate(&source, &cache), Some(first.clone()));
        assert_eq!(image::image_dimensions(first).unwrap(), (32, 18));
        assert_eq!(fs::read(&source).unwrap(), original);
    }

    #[test]
    fn drawing_archive_falls_back_to_merged_preview_and_bounds_output() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("study.ora");
        write_zip(
            &source,
            &[
                ("Thumbnails/thumbnail.png", b"invalid thumbnail"),
                ("mergedimage.png", &encoded(ImageFormat::Png, 1536, 768)),
            ],
        );
        let result = generate(&source, &root.path().join("cache")).unwrap();
        assert_eq!(image::image_dimensions(result).unwrap(), (768, 384));
    }

    #[test]
    fn photoshop_reads_bounded_embedded_thumbnail() {
        let jpeg = encoded(ImageFormat::Jpeg, 12, 7);
        let mut resource = b"8BIM".to_vec();
        resource.extend_from_slice(&[4, 12, 0, 0]); // Thumbnail resource and empty Pascal name.
        resource.extend_from_slice(&(28 + jpeg.len() as u32).to_be_bytes());
        resource.extend_from_slice(&1u32.to_be_bytes());
        resource.extend_from_slice(&[0; 24]);
        resource.extend_from_slice(&jpeg);
        if resource.len() % 2 != 0 {
            resource.push(0);
        }
        let mut psb = b"8BPS\0\x02".to_vec();
        psb.extend_from_slice(&[0; 24]); // Rest of file header and the color data length.
        psb.extend_from_slice(&(resource.len() as u32).to_be_bytes());
        psb.extend_from_slice(&resource);
        let thumbnail = photoshop_preview(Cursor::new(&psb)).unwrap();
        assert_eq!((thumbnail.width(), thumbnail.height()), (12, 7));
        assert!(photoshop_preview(Cursor::new(&psb[..40])).is_none());
    }

    #[test]
    fn blender_preview_uses_top_down_rgba_and_rejects_bad_dimensions() {
        let mut blend = b"BLENDER-v306TEST".to_vec();
        blend.extend_from_slice(&16u32.to_le_bytes());
        blend.extend_from_slice(&[0; 16]);
        blend.extend_from_slice(&1u32.to_le_bytes());
        blend.extend_from_slice(&2u32.to_le_bytes());
        blend.extend_from_slice(&[255, 10, 30, 255, 13, 170, 15, 255]);
        let thumbnail = blender_preview(Cursor::new(&blend)).unwrap().to_rgba8();
        assert_eq!(thumbnail.get_pixel(0, 0).0, [13, 170, 15, 255]);
        assert_eq!(thumbnail.get_pixel(0, 1).0, [255, 10, 30, 255]);
        blend[36..40].copy_from_slice(&u32::MAX.to_le_bytes());
        assert!(blender_preview(Cursor::new(blend)).is_none());
    }

    #[test]
    fn exr_preview_preserves_alpha_and_maps_hdr_to_display_pixels() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("lighting.exr");
        let mut samples = image::Rgba32FImage::new(6, 4);
        samples.put_pixel(1, 2, image::Rgba([0.18, 0.12, 0.025, 0.5]));
        samples.put_pixel(2, 2, image::Rgba([3.5, 1.1, 0.45, 1.0]));
        DynamicImage::ImageRgba32F(samples).save(&source).unwrap();
        let output = generate(&source, &root.path().join("cache")).unwrap();
        let pixels = image::open(output).unwrap().to_rgba8();
        assert_eq!(pixels.dimensions(), (6, 4));
        let warm = pixels.get_pixel(1, 2).0;
        assert_eq!(warm[3], 128);
        assert!(warm[0] > warm[1] && warm[1] > warm[2] && warm[2] > 30);
        let bright = pixels.get_pixel(2, 2).0;
        assert_eq!(bright[0], 255);
        assert!(bright[1] > bright[2] && bright[2] > 120);
        assert_eq!(pixels.get_pixel(0, 0).0, [0, 0, 0, 0]);
    }
}
