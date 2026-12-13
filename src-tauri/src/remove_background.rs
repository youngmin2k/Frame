use crate::{Runtime, err, playable, scene};
use image::{DynamicImage, GrayImage, ImageDecoder, ImageReader, RgbaImage, imageops::FilterType};
use ort::{
    environment::Environment,
    session::{OutputSelector, RunOptions, Session, builder::GraphOptimizationLevel},
    value::Tensor,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, BufWriter, Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tauri::{Emitter, Manager, WebviewWindow, async_runtime::spawn_blocking};
use tempfile::NamedTempFile;
use uuid::Uuid;

pub const MAX_INPUT_BYTES: u64 = 160 * 1024 * 1024;
const MAX_PIXELS: u64 = 32_000_000;
const MAX_EDGE: u32 = 16_384;

struct Asset {
    url: &'static str,
    bytes: u64,
    sha256: &'static str,
}

const RUNTIME: Asset = Asset {
    url: "https://files.pythonhosted.org/packages/07/ff/c797464da311c580ec477077a5c65d7841599a46c35392b5978c0a5ae9a4/onnxruntime-1.32.0-cp311-cp311-win_amd64.whl",
    bytes: 16_695_880,
    sha256: "d7e0c45cc5f456ad7805e6dd256a7662736cda9c2fd17becae194eb3c2f6df72",
};
const DLL_BYTES: u64 = 22_668_640;
const DLL_SHA256: &str = "e9feebaed867b76f741c14ae64e056a3da64a153a61994f1fb48eadc7f9b3ba8";
const LEGACY_DETAIL_FILE: &str = "birefnet-lite.onnx";
const LEGACY_DETAIL_BYTES: u64 = 224_005_088;
const LEGACY_DETAIL_SHA256: &str =
    "5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333";

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Mode {
    Fast,
    Detailed,
}

impl Mode {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "fast" => Ok(Self::Fast),
            "detailed" => Ok(Self::Detailed),
            _ => Err("Choose a background removal mode.".into()),
        }
    }

    fn size(self) -> usize {
        match self {
            Self::Fast => 320,
            Self::Detailed => 1024,
        }
    }

    fn weights(self) -> (&'static str, Asset) {
        match self {
            Self::Fast => (
                "u2netp.onnx",
                Asset {
                    url: "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx",
                    bytes: 4_574_861,
                    sha256: "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8",
                },
            ),
            Self::Detailed => (
                "birefnet-lite-fp16.onnx",
                Asset {
                    url: "https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/de15b22ba131738a16dff04aab8bdf8dc32e3ac1/onnx/model_fp16.onnx",
                    bytes: 114_538_221,
                    sha256: "d39b897ceb16ae654c1731f3dba0cf9b368d9cae74b5a57459b455cc8bfec402",
                },
            ),
        }
    }
}

#[derive(Default)]
struct Engine {
    environment: Option<Environment>,
    session: Option<(Mode, Session)>,
}

#[derive(Default)]
pub struct BackgroundRemoval {
    running: AtomicBool,
    engine: Arc<Mutex<Engine>>,
}

impl BackgroundRemoval {
    fn begin(&self) -> Result<Job<'_>, String> {
        if self.running.swap(true, Ordering::AcqRel) {
            return Err("Frame is already downloading or using a background removal model.".into());
        }
        Ok(Job(&self.running))
    }
}

struct Job<'a>(&'a AtomicBool);

impl Drop for Job<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::Release);
    }
}

struct ModelCache {
    folder: PathBuf,
    runtime: PathBuf,
    weights: PathBuf,
    legacy: PathBuf,
    asset: Asset,
    mode: Mode,
}

impl ModelCache {
    fn new(profile: &Path, mode: Mode) -> Self {
        let folder = profile.join("background-removal");
        let (filename, asset) = mode.weights();
        Self {
            runtime: folder.join("onnxruntime-1.32.0").join("onnxruntime.dll"),
            weights: folder.join(filename),
            legacy: folder.join(LEGACY_DETAIL_FILE),
            folder,
            asset,
            mode,
        }
    }

    async fn has_runtime(&self) -> Result<bool, String> {
        verified(self.runtime.clone(), DLL_BYTES, DLL_SHA256).await
    }

    async fn local_weights(&self) -> Result<Option<PathBuf>, String> {
        if verified(self.weights.clone(), self.asset.bytes, self.asset.sha256).await? {
            return Ok(Some(self.weights.clone()));
        }
        if self.mode == Mode::Detailed
            && verified(
                self.legacy.clone(),
                LEGACY_DETAIL_BYTES,
                LEGACY_DETAIL_SHA256,
            )
            .await?
        {
            return Ok(Some(self.legacy.clone()));
        }
        Ok(None)
    }

    async fn status(&self) -> Result<Value, String> {
        let engine_bytes = if self.has_runtime().await? {
            0
        } else {
            RUNTIME.bytes
        };
        let weights = self.local_weights().await?;
        let model_bytes = if weights.is_some() {
            0
        } else {
            self.asset.bytes
        };
        let smaller_model_bytes = if weights.as_ref() == Some(&self.legacy) {
            self.asset.bytes
        } else {
            0
        };
        Ok(json!({
            "engineBytes": engine_bytes,
            "modelBytes": model_bytes,
            "smallerModelBytes": smaller_model_bytes,
        }))
    }
}

pub async fn model_status(state: &Runtime, mode: Mode) -> Result<Value, String> {
    ModelCache::new(&state.profile, mode).status().await
}

fn emit_progress(window: &WebviewWindow, id: Uuid, phase: &str, percent: Option<u64>) {
    let _ = window.emit(
        "frame-background-progress",
        json!({ "id": id, "phase": phase, "percent": percent }),
    );
}

pub async fn download_model(
    window: &WebviewWindow,
    state: &Runtime,
    id: Uuid,
    mode: Mode,
    smaller: bool,
) -> Result<Value, String> {
    let _job = state.background_removal.begin()?;
    let cache = ModelCache::new(&state.profile, mode);
    let has_runtime = cache.has_runtime().await?;
    let weights = cache.local_weights().await?;
    let needs_weights = weights.is_none() || (smaller && weights.as_ref() == Some(&cache.legacy));
    if has_runtime && !needs_weights {
        return cache.status().await;
    }
    let client = reqwest::Client::builder()
        .https_only(true)
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(30))
        .timeout(Duration::from_secs(600))
        .build()
        .map_err(err)?;
    if !has_runtime {
        let folder = cache
            .runtime
            .parent()
            .ok_or("The runtime folder is unavailable.")?;
        fs::create_dir_all(folder).map_err(err)?;
        let wheel = download(&client, folder, &RUNTIME, |percent| {
            emit_progress(window, id, "runtime", Some(percent))
        })
        .await?;
        let runtime = cache.runtime.clone();
        spawn_blocking(move || unpack_runtime(wheel, &runtime))
            .await
            .map_err(err)??;
    }
    if needs_weights {
        let file = download(&client, &cache.folder, &cache.asset, |percent| {
            emit_progress(window, id, "model", Some(percent))
        })
        .await?;
        file.persist(&cache.weights).map_err(err)?;
        let mut engine = state.background_removal.engine.lock().map_err(err)?;
        if engine
            .session
            .as_ref()
            .is_some_and(|(cached_mode, _)| *cached_mode == mode)
        {
            engine.session = None;
        }
    }
    cache.status().await
}

pub async fn remove(
    window: &WebviewWindow,
    state: &Runtime,
    id: Uuid,
    source: PathBuf,
    name: String,
    mode: Mode,
) -> Result<Value, String> {
    let removal = &state.background_removal;
    let _job = removal.begin()?;
    let cache = ModelCache::new(&state.profile, mode);
    let (has_environment, has_model) = {
        let engine = removal.engine.lock().map_err(err)?;
        (
            engine.environment.is_some(),
            engine
                .session
                .as_ref()
                .is_some_and(|(cached, _)| *cached == mode),
        )
    };
    if !has_environment && !cache.has_runtime().await? {
        return Err("Download the background removal engine first.".into());
    }
    let weights = if has_model {
        cache.weights
    } else {
        cache
            .local_weights()
            .await?
            .ok_or("Download the selected background removal model first.")?
    };
    let (pixels, color_profile) = spawn_blocking(move || decode_image(&source))
        .await
        .map_err(err)??;
    emit_progress(window, id, "processing", None);
    let engine = removal.engine.clone();
    let package_cache = state.package_cache.clone();
    let path = spawn_blocking(move || {
        let mut engine = engine.lock().map_err(err)?;
        let output = segment(&mut engine, &cache.runtime, &weights, mode, pixels)?;
        let folder = tempfile::tempdir_in(package_cache).map_err(err)?;
        let path = save_output(folder, &name, output, color_profile)?;
        if !has_model && mode == Mode::Detailed && weights != cache.legacy {
            // A successful cutout confirms the smaller model can replace the old cache.
            let _ = fs::remove_file(cache.legacy);
        }
        Ok::<_, String>(path)
    })
    .await
    .map_err(err)??;
    let media = scene::describe(&path.to_string_lossy(), Some("image"), None)
        .ok_or("The cutout could not be added to the board.")?;
    Ok(playable(window.app_handle(), state, media))
}

fn decode_image(path: &Path) -> Result<(RgbaImage, Option<Vec<u8>>), String> {
    if path.metadata().map_err(err)?.len() > MAX_INPUT_BYTES {
        return Err("Background removal supports images up to 160 MB.".into());
    }
    let mut reader = ImageReader::open(path).map_err(err)?;
    reader.set_format(image::ImageFormat::Png);
    let mut limits = image::Limits::default();
    limits.max_alloc = Some(512 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader.into_decoder().map_err(err)?;
    let (width, height) = decoder.dimensions();
    if u64::from(width) * u64::from(height) > MAX_PIXELS || width.max(height) > MAX_EDGE {
        return Err(
            "Background removal supports up to 32 megapixels and 16,384 pixels per side.".into(),
        );
    }
    let color_profile = if decoder.color_type().has_color() {
        decoder.icc_profile().map_err(err)?
    } else {
        None
    };
    let orientation = decoder.orientation().map_err(err)?;
    let mut pixels = DynamicImage::from_decoder(decoder).map_err(err)?;
    pixels.apply_orientation(orientation);
    Ok((pixels.into_rgba8(), color_profile))
}

async fn verified(path: PathBuf, bytes: u64, sha256: &'static str) -> Result<bool, String> {
    spawn_blocking(move || {
        let file = match File::open(path) {
            Ok(file) => file,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
            Err(error) => return Err(err(error)),
        };
        if file.metadata().map_err(err)?.len() != bytes {
            return Ok(false);
        }
        let mut hash = Sha256::new();
        let mut reader = file.take(bytes + 1);
        let mut buffer = [0; 32 * 1024];
        let mut read = 0;
        loop {
            let count = reader.read(&mut buffer).map_err(err)?;
            if count == 0 {
                break;
            }
            read += count as u64;
            hash.update(&buffer[..count]);
        }
        Ok(read == bytes && hex_digest(&hash.finalize()) == sha256)
    })
    .await
    .map_err(err)?
}

fn hex_digest(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

async fn download(
    client: &reqwest::Client,
    directory: &Path,
    asset: &Asset,
    progress: impl Fn(u64),
) -> Result<NamedTempFile, String> {
    let connection_error = |_| {
        "The background removal download failed. Check your connection and try again.".to_owned()
    };
    progress(0);
    let mut response = client
        .get(asset.url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(connection_error)?;
    let mut file = NamedTempFile::new_in(directory).map_err(err)?;
    let mut hash = Sha256::new();
    let mut written = 0;
    let mut last_percent = 0;
    while let Some(chunk) = response.chunk().await.map_err(connection_error)? {
        written += chunk.len() as u64;
        if written > asset.bytes {
            return Err("The background removal download failed verification.".into());
        }
        file.write_all(&chunk).map_err(err)?;
        hash.update(&chunk);
        let percent = written * 100 / asset.bytes;
        if percent >= last_percent + 5 {
            progress(percent);
            last_percent = percent;
        }
    }
    if written != asset.bytes || hex_digest(&hash.finalize()) != asset.sha256 {
        return Err("The background removal download failed verification.".into());
    }
    Ok(file)
}

fn unpack_runtime(wheel: NamedTempFile, runtime: &Path) -> Result<(), String> {
    let mut archive = zip::ZipArchive::new(wheel.reopen().map_err(err)?).map_err(err)?;
    let folder = runtime
        .parent()
        .ok_or("The runtime folder is unavailable.")?;
    for notice in ["LICENSE", "ThirdPartyNotices.txt"] {
        let mut entry = archive
            .by_name(&format!("onnxruntime/{notice}"))
            .map_err(err)?;
        let mut file = NamedTempFile::new_in(folder).map_err(err)?;
        io::copy(&mut entry, &mut file).map_err(err)?;
        file.persist(folder.join(notice)).map_err(err)?;
    }
    let dll = archive
        .by_name("onnxruntime/capi/onnxruntime.dll")
        .map_err(err)?;
    if dll.size() != DLL_BYTES {
        return Err("The ONNX runtime failed verification.".into());
    }
    let mut buffer = Vec::with_capacity(DLL_BYTES as usize);
    dll.take(DLL_BYTES + 1)
        .read_to_end(&mut buffer)
        .map_err(err)?;
    if buffer.len() as u64 != DLL_BYTES || hex_digest(&Sha256::digest(&buffer)) != DLL_SHA256 {
        return Err("The ONNX runtime failed verification.".into());
    }
    let mut file = NamedTempFile::new_in(folder).map_err(err)?;
    file.write_all(&buffer).map_err(err)?;
    file.persist(runtime).map_err(err)?;
    Ok(())
}

// The models only see RGB. Hidden PNG colors must not bleed into the downsample
// or erase an outline expressed entirely by alpha. Composite on read so the
// original pixels remain available for the final mask without a second canvas.
struct ModelView<'a> {
    image: &'a RgbaImage,
    matte: u16,
}

impl image::GenericImageView for ModelView<'_> {
    type Pixel = image::Rgba<u8>;

    fn dimensions(&self) -> (u32, u32) {
        self.image.dimensions()
    }

    fn get_pixel(&self, x: u32, y: u32) -> Self::Pixel {
        let mut pixel = *self.image.get_pixel(x, y);
        let a = u16::from(pixel[3]);
        if a < 255 {
            let background = (255 - a) * self.matte + 127;
            for channel in &mut pixel.0[..3] {
                *channel = ((u16::from(*channel) * a + background) / 255) as u8;
            }
            pixel[3] = 255;
        }
        pixel
    }
}

fn model_input(image: &RgbaImage, side: u32) -> RgbaImage {
    if image.pixels().all(|pixel| pixel[3] == 255) {
        return image::imageops::resize(image, side, side, FilterType::Triangle);
    }
    // Pick a contrasting neutral background from visible colors only.
    let mut brightness = 0i64;
    let stride = (image.as_raw().len() / 4 / 65_536).max(1);
    for pixel in image.pixels().step_by(stride) {
        let [r, g, b, a] = pixel.0.map(i64::from);
        brightness += a * (r + 2 * g + b - 4 * 128);
    }
    let view = ModelView {
        image,
        matte: if brightness < 0 { 240 } else { 24 },
    };
    image::imageops::resize(&view, side, side, FilterType::Triangle)
}

fn segment(
    engine: &mut Engine,
    runtime: &Path,
    weights: &Path,
    mode: Mode,
    mut image: RgbaImage,
) -> Result<RgbaImage, String> {
    let environment = match &engine.environment {
        Some(environment) => environment,
        None => engine
            .environment
            .insert(ort::init_from(runtime).map_err(err)?.build().map_err(err)?),
    };
    if engine
        .session
        .as_ref()
        .is_none_or(|(cached, _)| *cached != mode)
    {
        // Release the previous model's weights before allocating the next session.
        engine.session = None;
        let threads =
            std::thread::available_parallelism().map_or(1, |cores| cores.get().div_ceil(2).min(4));
        let session = Session::builder(environment)
            .map_err(err)?
            .with_intra_threads(threads)
            .map_err(err)?
            .with_intra_op_spinning(false)
            .map_err(err)?
            .with_execution_providers([ort::ep::CPU::default()
                .with_arena_allocator(mode == Mode::Fast)
                .build()])
            .map_err(err)?
            .with_optimization_level(GraphOptimizationLevel::All)
            .map_err(err)?
            .commit_from_file(weights)
            .map_err(err)?;
        engine.session = Some((mode, session));
    }
    let (_, session) = engine
        .session
        .as_mut()
        .ok_or("The background removal model is unavailable.")?;
    let side = mode.size();
    let area = side * side;
    let resized = model_input(&image, side as u32);
    let mut input = vec![0.0; area * 3];
    let mean = [0.485, 0.456, 0.406];
    let std = [0.229, 0.224, 0.225];
    for (i, pixel) in resized.pixels().enumerate() {
        for channel in 0..3 {
            input[channel * area + i] =
                (f32::from(pixel[channel]) / 255.0 - mean[channel]) / std[channel];
        }
    }
    let tensor = Tensor::from_array(([1, 3, side, side], input.into_boxed_slice())).map_err(err)?;
    let output_name = session
        .outputs()
        .first()
        .ok_or("Missing segmentation output.")?
        .name()
        .to_owned();
    let options = RunOptions::new()
        .map_err(err)?
        .with_outputs(OutputSelector::no_default().with(output_name.clone()));
    let result = session
        .run_with_options(ort::inputs![tensor], &options)
        .map_err(err)?;
    let (_, scores) = result[output_name.as_str()]
        .try_extract_tensor::<f32>()
        .map_err(err)?;
    let mask = make_mask(scores, mode, side as u32)?;
    let mask = image::imageops::resize(&mask, image.width(), image.height(), FilterType::Lanczos3);
    apply_mask(&mut image, &mask);
    if image.pixels().all(|pixel| pixel[3] == 0) {
        return Err("Frame could not find a foreground subject. Try the other mode or crop around the subject first.".into());
    }
    Ok(image)
}

fn make_mask(scores: &[f32], mode: Mode, side: u32) -> Result<GrayImage, String> {
    let alpha = scores
        .iter()
        .map(|&score| {
            let probability = match mode {
                Mode::Fast => score,
                Mode::Detailed => 1.0 / (1.0 + (-score).exp()),
            };
            // Snap low-confidence background noise to transparent while keeping soft edges.
            (((probability - 0.015) / 0.97).clamp(0.0, 1.0) * 255.0).round() as u8
        })
        .collect();
    GrayImage::from_raw(side, side, alpha)
        .ok_or_else(|| "Unexpected segmentation output size.".into())
}

fn apply_mask(image: &mut RgbaImage, mask: &GrayImage) {
    for (pixel, alpha) in image.pixels_mut().zip(mask.pixels()) {
        pixel[3] = ((u16::from(pixel[3]) * u16::from(alpha[0]) + 127) / 255) as u8;
        if pixel[3] == 0 {
            pixel.0 = [0; 4];
        }
    }
}

fn save_output(
    folder: tempfile::TempDir,
    name: &str,
    image: RgbaImage,
    color_profile: Option<Vec<u8>>,
) -> Result<PathBuf, String> {
    use image::ImageEncoder;
    let path = folder.path().join(name);
    let mut file = BufWriter::new(File::create(&path).map_err(err)?);
    let mut encoder = image::codecs::png::PngEncoder::new(&mut file);
    if let Some(profile) = color_profile {
        encoder.set_icc_profile(profile).map_err(err)?;
    }
    encoder
        .write_image(
            image.as_raw(),
            image.width(),
            image.height(),
            image::ExtendedColorType::Rgba8,
        )
        .map_err(err)?;
    file.flush().map_err(err)?;
    drop(file);
    Ok(folder.keep().join(name))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn model_ignores_hidden_colors_and_preserves_source_alpha() {
        for tone in [0, 24, 128, 240, 255] {
            let image = RgbaImage::from_fn(4, 4, |x, _| {
                image::Rgba([tone, tone, tone, [0, 0, 128, 255][x as usize]])
            });
            let mut other = image.clone();
            for pixel in other.pixels_mut().filter(|p| p[3] == 0) {
                pixel.0 = [255 - tone, 255, 0, 0];
            }
            let original = image.clone();
            let input = model_input(&image, 4);
            assert_eq!(input.get_pixel(3, 0)[0], tone);
            assert!(input.get_pixel(0, 0)[0].abs_diff(tone) > 90);
            assert_eq!(input.get_pixel(2, 0)[3], 255);
            for size in [2, 4, 8] {
                assert_eq!(model_input(&image, size), model_input(&other, size));
            }
            assert_eq!(image, original);
        }
    }

    #[test]
    fn opaque_model_input_keeps_previous_resampling() {
        let image = RgbaImage::from_fn(32, 17, |x, y| image::Rgba([x as u8, y as u8, 123, 255]));
        assert_eq!(
            model_input(&image, 9),
            image::imageops::resize(&image, 9, 9, FilterType::Triangle)
        );
    }

    #[test]
    #[ignore = "allocates full 32 MP images"]
    fn decode_png_near_cutout_limits() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("edge.png");
        for (width, height, valid) in [
            (7999, 4000, true),
            (8000, 4000, true),
            (8001, 4000, false),
            (1, 16383, true),
            (1, 16384, true),
            (1, 16385, false),
        ] {
            GrayImage::new(width, height).save(&path).unwrap();
            let before = fs::read(&path).unwrap();
            let decoded = decode_image(&path);
            if valid {
                assert_eq!(decoded.unwrap().0.dimensions(), (width, height));
            } else {
                assert!(decoded.err().unwrap().contains("32 megapixels"));
            }
            assert_eq!(fs::read(&path).unwrap(), before);
        }
    }

    #[test]
    #[ignore = "writes PNGs at the 160 MiB file limit"]
    fn accepts_only_png_inputs_within_the_byte_limit() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("input.png");
        // Valid private ancillary chunks let us test byte limits independently
        // from pixel limits. Never allocate a full 160 MiB input buffer.
        let padding = vec![0u8; 4 * 1024 * 1024];
        let make = |mut extra: u64| {
            let mut writer = png::Encoder::new(BufWriter::new(File::create(&path).unwrap()), 1, 1)
                .write_header()
                .unwrap();
            while extra > 0 {
                let data = (extra - 12).min(padding.len() as u64);
                writer
                    .write_chunk(png::chunk::ChunkType(*b"frAm"), &padding[..data as usize])
                    .unwrap();
                extra -= data + 12;
            }
            writer.write_image_data(&[128]).unwrap();
            writer.finish().unwrap();
            fs::metadata(&path).unwrap().len()
        };
        let overhead = make(0);
        for size in MAX_INPUT_BYTES - 1..=MAX_INPUT_BYTES + 1 {
            assert_eq!(make(size - overhead), size);
            let result = decode_image(&path);
            if size > MAX_INPUT_BYTES {
                assert!(result.err().unwrap().contains("160 MB"));
            } else {
                assert_eq!(result.unwrap().0.dimensions(), (1, 1));
            }
            assert_eq!(fs::metadata(&path).unwrap().len(), size);
        }
    }

    #[test]
    fn clean_install_reports_optional_downloads_without_creating_a_cache() {
        let profile = tempfile::tempdir().unwrap();
        for (mode, model_bytes) in [(Mode::Fast, 4_574_861), (Mode::Detailed, 114_538_221)] {
            let cache = ModelCache::new(profile.path(), mode);
            let status = tauri::async_runtime::block_on(cache.status()).unwrap();
            assert_eq!(status["engineBytes"], RUNTIME.bytes);
            assert_eq!(status["modelBytes"], model_bytes);
            assert_eq!(status["smallerModelBytes"], 0);
            assert!(!cache.folder.exists());
        }
    }

    #[test]
    fn soft_mask_preserves_partial_source_alpha_and_discards_hidden_pixels() {
        let mut image = RgbaImage::from_pixel(2, 2, image::Rgba([23, 44, 55, 128]));
        let mask = make_mask(&[0.0, 0.5, 0.8, 1.0], Mode::Fast, 2).unwrap();
        apply_mask(&mut image, &mask);
        assert_eq!(image.get_pixel(0, 0).0, [0, 0, 0, 0]);
        assert_eq!(image.get_pixel(1, 0).0, [23, 44, 55, 64]);
        assert_eq!(image.get_pixel(1, 1).0, [23, 44, 55, 128]);
    }
}
