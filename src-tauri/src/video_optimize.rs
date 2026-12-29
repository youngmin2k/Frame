//! Conservative automatic optimization for silent single-track H.264 videos.
//! Decodes with Windows Media Foundation, re-encodes to H.264, verifies timing and
//! luma SSIM, and falls back to the original file whenever a check is not met.

use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicBool;
use std::time::{Duration, Instant};

const SAVE_BUDGET: Duration = Duration::from_secs(20);

pub(crate) fn save_budget() -> Duration {
    SAVE_BUDGET
}

#[cfg(all(test, not(windows)))]
pub(crate) fn optimized_copy_until(
    _profile: &Path,
    _source: &Path,
    _deadline: Instant,
) -> Option<PathBuf> {
    None
}

#[cfg(not(windows))]
pub(crate) fn optimized_copy_until_cancellable(
    _profile: &Path,
    _source: &Path,
    _deadline: Instant,
    _cancel: Option<&AtomicBool>,
) -> Option<PathBuf> {
    None
}

#[cfg(any(windows, test))]
fn sha256_file(path: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    use std::fmt::Write as _;
    use std::io::Read;

    let mut file = std::fs::File::open(path).map_err(|error| error.to_string())?;
    let mut hasher = Sha256::new();
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        let read = file.read(&mut buffer).map_err(|error| error.to_string())?;
        if read == 0 {
            break;
        }
        hasher.update(&buffer[..read]);
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        let _ = write!(hex, "{byte:02x}");
    }
    Ok(hex)
}

#[cfg(windows)]
    mod native {
    use super::*;
    use std::ffi::OsStr;
    use std::fs;
    use std::io::Read;
    use std::os::windows::ffi::OsStrExt;
    use std::sync::atomic::Ordering;
    use std::time::{Duration, Instant};
    use windows::Win32::Media::MediaFoundation::*;
    use windows::core::PCWSTR;

    const CACHE_DIR: &str = "video-optimize-cache";
    const RULES_VERSION: &str = "v1";
    const BITRATE_BITS_PER_PIXEL: f64 = 1.1;
    const MIN_BITRATE: u32 = 180_000;
    const MIN_SOURCE_BYTES: u64 = 64 * 1024;
    const MAX_SOURCE_BYTES: u64 = 512 * 1024 * 1024;
    const MAX_EDGE: u32 = 4096;
    const SIZE_RATIO: f64 = 0.85;
    const SSIM_MEAN_MIN: f64 = 0.985;
    const SSIM_P05_MIN: f64 = 0.965;
    const SSIM_MIN_MIN: f64 = 0.93;
    const ENCODE_BUDGET: Duration = Duration::from_secs(20);
    const VERIFY_BUDGET: Duration = Duration::from_secs(20);
    const TOTAL_ATTEMPT_BUDGET: Duration = Duration::from_secs(30);
    const MAX_ATTEMPTS: usize = 3;
    const TIMING_TOLERANCE: i64 = 100_000;

    #[cfg(test)]
    pub(super) fn optimize_until(
        profile: &Path,
        source: &Path,
        deadline: Instant,
    ) -> Option<PathBuf> {
        optimize_until_cancellable(profile, source, deadline, None)
    }

    pub(super) fn optimize_until_cancellable(
        profile: &Path,
        source: &Path,
        deadline: Instant,
        cancel: Option<&AtomicBool>,
    ) -> Option<PathBuf> {
        optimize_inner(profile, source, deadline, cancel).ok().flatten()
    }

    fn is_cancelled(cancel: Option<&AtomicBool>) -> bool {
        cancel.is_some_and(|flag| flag.load(Ordering::Relaxed))
    }

    fn cancelled_error() -> String {
        crate::jobs::CANCELLED.into()
    }

    pub(super) fn next_bitrate(
        base: u32,
        current: u32,
        too_large: bool,
        quality_ok: bool,
        min_bitrate: u32,
    ) -> Option<u32> {
        let candidate = match (too_large, quality_ok) {
            (false, true) => return None,
            (true, true) => (current * 3 / 4).max(min_bitrate),
            (false, false) => (current * 4 / 3).min(base.saturating_mul(2)),
            (true, false) => return None,
        };
        (candidate != current).then_some(candidate)
    }

    fn optimize_inner(
        profile: &Path,
        source: &Path,
        deadline: Instant,
        cancel: Option<&AtomicBool>,
    ) -> Result<Option<PathBuf>, String> {
        if is_cancelled(cancel) {
            return Ok(None);
        }
        if !eligible(source) {
            return Ok(None);
        }
        let before = crate::board_save::revision(source)?;
        let hash = sha256_file(source)?;
        if is_cancelled(cancel) {
            return Ok(None);
        }
        if crate::board_save::revision(source)? != before {
            return Ok(None);
        }
        let dir = profile.join(CACHE_DIR);
        prune_stale_temps(&dir);
        if dir.join(format!("{hash}.done")).is_file() {
            return Ok(None);
        }
        let cache = dir.join(format!("{hash}-{RULES_VERSION}.mp4"));
        if fs::metadata(&cache).is_ok_and(|meta| meta.len() > 0) {
            return Ok(Some(cache));
        }
        if dir.join(format!("{hash}-{RULES_VERSION}.keep")).is_file() {
            return Ok(None);
        }
        if Instant::now() >= deadline {
            return Ok(None);
        }
        fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
        let info = match probe(source) {
            Ok(info) => info,
            Err(error) => {
                if is_cancelled(cancel) {
                    return Ok(None);
                }
                if deterministic_reject(&error) {
                    let _ = fs::write(dir.join(format!("{hash}-{RULES_VERSION}.keep")), b"");
                }
                if debug_enabled() {
                    eprintln!("video optimize skipped: {error}");
                }
                return Ok(None);
            }
        };
        if is_cancelled(cancel) {
            return Ok(None);
        }
        let base_bitrate = ((info.width as f64 * info.height as f64 * BITRATE_BITS_PER_PIXEL).round()
            as u32)
            .max(MIN_BITRATE);
        let mut bitrate = base_bitrate;
        let started = Instant::now();
        let mut accepted_temp = None;
        let mut budget_stopped = false;
        for attempt in 1..=MAX_ATTEMPTS {
            if is_cancelled(cancel) {
                return Ok(None);
            }
            if started.elapsed() > TOTAL_ATTEMPT_BUDGET || Instant::now() >= deadline {
                if debug_enabled() {
                    eprintln!(
                        "video optimize: attempt budget exceeded after {} attempt(s)",
                        attempt - 1
                    );
                }
                budget_stopped = true;
                break;
            }
            let temp = dir.join(format!(
                "{hash}-{RULES_VERSION}-{}.tmp",
                uuid::Uuid::new_v4()
            ));
            let metrics = match transcode_and_verify(source, &info, bitrate, &temp, deadline, cancel) {
                Ok(metrics) => metrics,
                Err(error) => {
                    let _ = fs::remove_file(&temp);
                    if !is_cancelled(cancel) && deterministic_reject(&error) {
                        let _ = fs::write(dir.join(format!("{hash}-{RULES_VERSION}.keep")), b"");
                    }
                    if debug_enabled() {
                        eprintln!(
                            "video optimize skipped: {error} (attempt={attempt} bitrate={bitrate})"
                        );
                    }
                    return Ok(None);
                }
            };
            if is_cancelled(cancel) {
                let _ = fs::remove_file(&temp);
                return Ok(None);
            }
            let source_len = fs::metadata(source).map_err(|error| error.to_string())?.len();
            let output_len = fs::metadata(&temp).map_err(|error| error.to_string())?.len();
            let size_ok = output_len > 0 && (output_len as f64) <= source_len as f64 * SIZE_RATIO;
            let quality_ok = metrics.frames > 0
                && metrics.mean >= SSIM_MEAN_MIN
                && metrics.p05 >= SSIM_P05_MIN
                && metrics.min >= SSIM_MIN_MIN;
            let revision_unchanged = crate::board_save::revision(source)? == before;
            if is_cancelled(cancel) {
                let _ = fs::remove_file(&temp);
                return Ok(None);
            }
            let accepted = size_ok && quality_ok && revision_unchanged;
            if debug_enabled() {
                eprintln!(
                    "video optimize: attempt={attempt} bitrate={bitrate} frames={} source={} output={} ratio={:.3} ssim mean={:.4} p05={:.4} min={:.4} span={} accepted={}",
                    metrics.frames,
                    source_len,
                    output_len,
                    output_len as f64 / source_len.max(1) as f64,
                    metrics.mean,
                    metrics.p05,
                    metrics.min,
                    metrics.span,
                    accepted
                );
            }
            if accepted {
                accepted_temp = Some(temp);
                break;
            }
            let _ = fs::remove_file(&temp);
            if !revision_unchanged {
                break;
            }
            let Some(next) = next_bitrate(
                base_bitrate,
                bitrate,
                !size_ok,
                quality_ok,
                MIN_BITRATE,
            ) else {
                break;
            };
            bitrate = next;
        }
        let Some(temp) = accepted_temp else {
            if !budget_stopped && !is_cancelled(cancel) {
                let _ = fs::write(dir.join(format!("{hash}-{RULES_VERSION}.keep")), b"");
            }
            return Ok(None);
        };
        if is_cancelled(cancel) {
            let _ = fs::remove_file(&temp);
            return Ok(None);
        }
        if fs::rename(&temp, &cache).is_err() {
            let _ = fs::remove_file(&temp);
            if !fs::metadata(&cache).is_ok_and(|meta| meta.len() > 0) {
                return Err("Could not store the optimized video.".into());
            }
        }
        if let Ok(output_hash) = sha256_file(&cache) {
            let _ = fs::write(dir.join(format!("{output_hash}.done")), b"");
        }
        prune_cache(&dir, &cache);
        Ok(Some(cache))
    }

    fn deterministic_reject(error: &str) -> bool {
        matches!(
            error,
            "not H.264 video"
                | "unsupported frame size"
                | "not progressive"
                | "interlaced source"
                | "rotated source"
                | "non-square pixels"
                | "missing frame rate"
                | "HDR source"
                | "expected a single video stream"
                | "missing video stream"
                | "unsupported pixel stride"
                | "decoder changed frame size"
                | "frame size changed"
                | "frame count changed"
                | "timing changed"
                | "invalid frame timing"
        )
    }

    fn prune_stale_temps(dir: &Path) {
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|value| value.to_str()) != Some("tmp") {
                continue;
            }
            let stale = entry
                .metadata()
                .and_then(|meta| meta.modified())
                .ok()
                .and_then(|modified| modified.elapsed().ok())
                .is_some_and(|age| age > Duration::from_secs(6 * 60 * 60));
            if stale {
                let _ = fs::remove_file(path);
            }
        }
    }

    fn prune_cache(dir: &Path, preserved: &Path) {
        const CACHE_LIMIT: u64 = 1024 * 1024 * 1024;
        let Ok(entries) = fs::read_dir(dir) else {
            return;
        };
        let mut cached: Vec<(std::time::SystemTime, u64, PathBuf)> = entries
            .flatten()
            .filter_map(|entry| {
                let path = entry.path();
                if path != preserved && path.extension().and_then(|value| value.to_str()) != Some("mp4") {
                    return None;
                }
                let meta = entry.metadata().ok()?;
                Some((meta.modified().unwrap_or(std::time::UNIX_EPOCH), meta.len(), path))
            })
            .collect();
        let mut total: u64 = cached.iter().map(|(_, size, _)| size).sum();
        if total <= CACHE_LIMIT {
            return;
        }
        cached.sort_by_key(|(modified, _, _)| *modified);
        for (_, size, path) in cached {
            if total <= CACHE_LIMIT || path == preserved {
                continue;
            }
            if fs::remove_file(&path).is_ok() {
                total = total.saturating_sub(size);
            }
        }
    }

    fn debug_enabled() -> bool {
        std::env::var_os("FRAME_VIDEO_OPTIMIZE_DEBUG").is_some()
    }

    const AVCC_RECORD_BYTES: usize = 6;
    pub(super) const AVCC_SCAN_CHUNK_BYTES: usize = 256 * 1024;

    fn scan_avc_profile_chunk(data: &[u8], found_valid: &mut bool, allowed: &mut bool) {
        for window in data.windows(AVCC_RECORD_BYTES) {
            if &window[..4] == b"avcC" && window[4] == 1 {
                *found_valid = true;
                if !matches!(window[5], 66 | 77 | 88 | 100) {
                    *allowed = false;
                }
            }
        }
    }

    pub(super) struct AvcProfileScan {
        carry: Vec<u8>,
        found_valid: bool,
        allowed: bool,
    }

    impl AvcProfileScan {
        pub(super) fn new() -> Self {
            Self {
                carry: Vec::new(),
                found_valid: false,
                allowed: true,
            }
        }

        pub(super) fn push(&mut self, chunk: &[u8]) {
            if chunk.is_empty() {
                return;
            }
            let mut data = Vec::with_capacity(self.carry.len() + chunk.len());
            data.extend_from_slice(&self.carry);
            data.extend_from_slice(chunk);
            scan_avc_profile_chunk(&data, &mut self.found_valid, &mut self.allowed);
            let keep = data.len().min(AVCC_RECORD_BYTES - 1);
            self.carry.clear();
            self.carry.extend_from_slice(&data[data.len() - keep..]);
        }

        pub(super) fn accepted(&self) -> bool {
            self.found_valid && self.allowed
        }
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) fn avcc_profiles_allowed(data: &[u8]) -> bool {
        let mut scan = AvcProfileScan::new();
        scan.push(data);
        scan.accepted()
    }

    fn avcc_profiles_allowed_file(source: &Path) -> bool {
        let Ok(mut file) = fs::File::open(source) else {
            return false;
        };
        let mut scan = AvcProfileScan::new();
        let mut buffer = vec![0u8; AVCC_SCAN_CHUNK_BYTES];
        loop {
            match file.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => scan.push(&buffer[..read]),
                Err(_) => return false,
            }
        }
        scan.accepted()
    }

    fn eligible(source: &Path) -> bool {
        let extension = source
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or_default()
            .to_ascii_lowercase();
        if extension != "mp4" {
            return false;
        }
        let Ok(metadata) = fs::metadata(source) else {
            return false;
        };
        if !metadata.is_file() || !(MIN_SOURCE_BYTES..=MAX_SOURCE_BYTES).contains(&metadata.len()) {
            return false;
        }
        let Ok(mut file) = fs::File::open(source) else {
            return false;
        };
        let mut header = [0u8; 12];
        if file.read_exact(&mut header).is_err() || &header[4..8] != b"ftyp" {
            return false;
        }
        drop(file);
        avcc_profiles_allowed_file(source)
    }

    struct Frame {
        timestamp: i64,
        duration: i64,
        data: Vec<u8>,
        stride: usize,
        aligned_height: usize,
    }

    struct Decoder {
        reader: IMFSourceReader,
        width: u32,
        height: u32,
        stride: u32,
    }

    struct Metrics {
        frames: usize,
        mean: f64,
        p05: f64,
        min: f64,
        span: i64,
    }

    struct VideoInfo {
        width: u32,
        height: u32,
        frame_rate: u64,
    }

    unsafe fn open_reader(path: &Path) -> Result<IMFSourceReader, String> {
        unsafe {
            let wide: Vec<u16> = OsStr::new(path).encode_wide().chain(Some(0)).collect();
            let mut attributes: Option<IMFAttributes> = None;
            MFCreateAttributes(&mut attributes, 2).map_err(|error| format!("{error:?}"))?;
            let attributes = attributes.unwrap();
            attributes
                .SetUINT32(&MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, 1)
                .map_err(|error| format!("{error:?}"))?;
            MFCreateSourceReaderFromURL(PCWSTR(wide.as_ptr()), &attributes)
                .map_err(|error| format!("{error:?}"))
        }
    }

    unsafe fn inspect(reader: &IMFSourceReader) -> Result<VideoInfo, String> {
        unsafe {
            let mut count = 0;
            let mut info = None;
            for index in 0..4u32 {
                match reader.GetNativeMediaType(index, 0) {
                    Ok(media) => {
                        count += 1;
                        if index == 0 {
                            let major = media
                                .GetGUID(&MF_MT_MAJOR_TYPE)
                                .map_err(|error| format!("{error:?}"))?;
                            let subtype = media
                                .GetGUID(&MF_MT_SUBTYPE)
                                .map_err(|error| format!("{error:?}"))?;
                            if major != MFMediaType_Video || subtype != MFVideoFormat_H264 {
                                return Err("not H.264 video".into());
                            }
                            let size = media
                                .GetUINT64(&MF_MT_FRAME_SIZE)
                                .map_err(|error| format!("{error:?}"))?;
                            let width = (size >> 32) as u32;
                            let height = size as u32;
                            if width < 16
                                || height < 16
                                || width > MAX_EDGE
                                || height > MAX_EDGE
                                || width % 2 != 0
                                || height % 2 != 0
                            {
                                return Err("unsupported frame size".into());
                            }
                            let interlace = media
                                .GetUINT32(&MF_MT_INTERLACE_MODE)
                                .map_err(|_| "not progressive".to_string())?;
                            if interlace != MFVideoInterlace_Progressive.0 as u32
                                && interlace != MFVideoInterlace_MixedInterlaceOrProgressive.0 as u32
                            {
                                return Err("not progressive".into());
                            }
                            if media.GetUINT32(&MF_MT_VIDEO_ROTATION).unwrap_or(0) != 0 {
                                return Err("rotated source".into());
                            }
                            let aspect = media
                                .GetUINT64(&MF_MT_PIXEL_ASPECT_RATIO)
                                .unwrap_or((1u64 << 32) | 1u64);
                            if aspect >> 32 != 1 || aspect as u32 != 1 {
                                return Err("non-square pixels".into());
                            }
                            let transfer = media.GetUINT32(&MF_MT_TRANSFER_FUNCTION).unwrap_or(0);
                            let primaries = media.GetUINT32(&MF_MT_VIDEO_PRIMARIES).unwrap_or(0);
                            if matches!(transfer, 8 | 9 | 10 | 12 | 13 | 15 | 16)
                                || matches!(primaries, 9 | 10 | 11 | 12)
                            {
                                return Err("HDR source".into());
                            }
                            let frame_rate = media
                                .GetUINT64(&MF_MT_FRAME_RATE)
                                .map_err(|_| "missing frame rate".to_string())?;
                            if frame_rate >> 32 == 0 || frame_rate as u32 == 0 {
                                return Err("missing frame rate".into());
                            }
                            info = Some(VideoInfo { width, height, frame_rate });
                        }
                    }
                    Err(_) => break,
                }
            }
            if count != 1 {
                return Err("expected a single video stream".into());
            }
            info.ok_or_else(|| "missing video stream".into())
        }
    }

    unsafe fn open_decoder(path: &Path) -> Result<Decoder, String> {
        unsafe {
            let reader = open_reader(path)?;
            reader
                .SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)
                .map_err(|error| format!("{error:?}"))?;
            reader
                .SetStreamSelection(MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32, true)
                .map_err(|error| format!("{error:?}"))?;
            let output = MFCreateMediaType().map_err(|error| format!("{error:?}"))?;
            output
                .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
                .map_err(|error| format!("{error:?}"))?;
            output
                .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)
                .map_err(|error| format!("{error:?}"))?;
            reader
                .SetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32, None, &output)
                .map_err(|error| format!("{error:?}"))?;
            let current = reader
                .GetCurrentMediaType(MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32)
                .map_err(|error| format!("{error:?}"))?;
            let size = current.GetUINT64(&MF_MT_FRAME_SIZE).unwrap_or(0);
            let width = (size >> 32) as u32;
            let height = size as u32;
            let stride = current.GetUINT32(&MF_MT_DEFAULT_STRIDE).unwrap_or(0);
            if stride == 0 || (stride as i32) < 0 {
                return Err("unsupported pixel stride".into());
            }
            Ok(Decoder { reader, width, height, stride })
        }
    }

    unsafe fn next_frame(decoder: &Decoder) -> Result<Option<Frame>, String> {
        unsafe {
            loop {
                let mut flags = 0u32;
                let mut timestamp = 0i64;
                let mut sample: Option<IMFSample> = None;
                decoder
                    .reader
                    .ReadSample(
                        MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32,
                        0,
                        None,
                        Some(&mut flags),
                        Some(&mut timestamp),
                        Some(&mut sample),
                    )
                    .map_err(|error| format!("{error:?}"))?;
                if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 as u32 != 0 {
                    return Ok(None);
                }
                if flags & MF_SOURCE_READERF_ERROR.0 as u32 != 0 {
                    return Err("decoder error".into());
                }
                if let Some(sample) = sample {
                    if let Ok(attributes) =
                        windows::core::Interface::cast::<IMFAttributes>(&sample)
                        && attributes
                            .GetUINT32(&MFSampleExtension_Interlaced)
                            .unwrap_or(0)
                            != 0
                    {
                        return Err("interlaced source".into());
                    }
                    let duration = sample.GetSampleDuration().unwrap_or(0);
                    let buffer = sample
                        .ConvertToContiguousBuffer()
                        .map_err(|error| format!("{error:?}"))?;
                    let mut pointer = std::ptr::null_mut();
                    let mut length = 0u32;
                    buffer
                        .Lock(&mut pointer, None, Some(&mut length))
                        .map_err(|error| format!("{error:?}"))?;
                    let data = std::slice::from_raw_parts(pointer as *const u8, length as usize).to_vec();
                    let _ = buffer.Unlock();
                    let stride = decoder.stride as usize;
                    let aligned_height = data.len() / (stride * 3 / 2);
                    return Ok(Some(Frame {
                        timestamp,
                        duration,
                        data,
                        stride,
                        aligned_height,
                    }));
                }
            }
        }
    }

    fn copy_nv12(frame: &Frame, width: usize, height: usize) -> Vec<u8> {
        let mut output = vec![0u8; width * height * 3 / 2];
        for row in 0..height {
            let source = row * frame.stride;
            let destination = row * width;
            output[destination..destination + width]
                .copy_from_slice(&frame.data[source..source + width]);
        }
        let chroma = frame.stride * frame.aligned_height;
        for row in 0..height / 2 {
            let source = chroma + row * frame.stride;
            let destination = width * height + row * width;
            output[destination..destination + width]
                .copy_from_slice(&frame.data[source..source + width]);
        }
        output
    }

    fn frame_ssim(a: &[u8], a_stride: usize, b: &[u8], b_stride: usize, width: usize, height: usize) -> f64 {
        const BLOCK: usize = 8;
        const STEP: usize = 2;
        const C1: f64 = 6.5025;
        const C2: f64 = 58.5225;
        let mut total = 0.0;
        let mut blocks = 0usize;
        let mut by = 0;
        while by + BLOCK <= height {
            let mut bx = 0;
            while bx + BLOCK <= width {
                let (mut sa, mut sb, mut saa, mut sbb, mut sab) = (0.0, 0.0, 0.0, 0.0, 0.0);
                let mut count = 0.0;
                for y in (0..BLOCK).step_by(STEP) {
                    let row_a = (by + y) * a_stride + bx;
                    let row_b = (by + y) * b_stride + bx;
                    for x in (0..BLOCK).step_by(STEP) {
                        let va = a[row_a + x] as f64;
                        let vb = b[row_b + x] as f64;
                        sa += va;
                        sb += vb;
                        saa += va * va;
                        sbb += vb * vb;
                        sab += va * vb;
                        count += 1.0;
                    }
                }
                let mean_a = sa / count;
                let mean_b = sb / count;
                let var_a = saa / count - mean_a * mean_a;
                let var_b = sbb / count - mean_b * mean_b;
                let covariance = sab / count - mean_a * mean_b;
                total += ((2.0 * mean_a * mean_b + C1) * (2.0 * covariance + C2))
                    / ((mean_a * mean_a + mean_b * mean_b + C1) * (var_a + var_b + C2));
                blocks += 1;
                bx += BLOCK;
            }
            by += BLOCK;
        }
        if blocks == 0 { 1.0 } else { total / blocks as f64 }
    }

    #[cfg(test)]
    pub(super) fn test_frame_ssim(a: &[u8], b: &[u8], width: usize, height: usize) -> f64 {
        frame_ssim(a, width, b, width, width, height)
    }

    fn probe(source: &Path) -> Result<VideoInfo, String> {
        unsafe {
            MFStartup(MF_VERSION, 0).map_err(|error| format!("MFStartup: {error:?}"))?;
            let result = (|| {
                let reader = open_reader(source)?;
                inspect(&reader)
            })();
            let _ = MFShutdown();
            result
        }
    }

    fn transcode_and_verify(
        source: &Path,
        info: &VideoInfo,
        bitrate: u32,
        temp: &Path,
        deadline: Instant,
        cancel: Option<&AtomicBool>,
    ) -> Result<Metrics, String> {
        if is_cancelled(cancel) {
            return Err(cancelled_error());
        }
        unsafe {
            MFStartup(MF_VERSION, 0).map_err(|error| format!("MFStartup: {error:?}"))?;
            let result = (|| transcode_inner(source, info, bitrate, temp, deadline, cancel))();
            let _ = MFShutdown();
            result
        }
    }

    unsafe fn transcode_inner(
        source: &Path,
        info: &VideoInfo,
        bitrate: u32,
        temp: &Path,
        deadline: Instant,
        cancel: Option<&AtomicBool>,
    ) -> Result<Metrics, String> {
        unsafe {
            // Encode pass.
            let reader = open_reader(source)?;
            let width = info.width as usize;
            let height = info.height as usize;
            reader
                .SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)
                .map_err(|error| format!("{error:?}"))?;
            reader
                .SetStreamSelection(0, true)
                .map_err(|error| format!("{error:?}"))?;
            let nv12 = MFCreateMediaType().map_err(|error| format!("{error:?}"))?;
            nv12.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
                .map_err(|error| format!("{error:?}"))?;
            nv12.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)
                .map_err(|error| format!("{error:?}"))?;
            reader
                .SetCurrentMediaType(0, None, &nv12)
                .map_err(|error| format!("{error:?}"))?;
            let current = reader.GetCurrentMediaType(0).map_err(|error| format!("{error:?}"))?;
            let current_size = current.GetUINT64(&MF_MT_FRAME_SIZE).unwrap_or(0);
            if (current_size >> 32) as u32 != info.width || current_size as u32 != info.height {
                return Err("decoder changed frame size".into());
            }
            let decode_stride = current.GetUINT32(&MF_MT_DEFAULT_STRIDE).unwrap_or(0);
            if decode_stride == 0 || (decode_stride as i32) < 0 {
                return Err("unsupported pixel stride".into());
            }
            let wide: Vec<u16> = OsStr::new(temp).encode_wide().chain(Some(0)).collect();
            let mut attributes: Option<IMFAttributes> = None;
            MFCreateAttributes(&mut attributes, 1).map_err(|error| format!("{error:?}"))?;
            let attributes = attributes.unwrap();
            attributes
                .SetGUID(&MF_TRANSCODE_CONTAINERTYPE, &MFTranscodeContainerType_MPEG4)
                .map_err(|error| format!("{error:?}"))?;
            let writer = MFCreateSinkWriterFromURL(PCWSTR(wide.as_ptr()), None, &attributes)
                .map_err(|error| format!("{error:?}"))?;
            let out_type = MFCreateMediaType().map_err(|error| format!("{error:?}"))?;
            out_type
                .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
                .map_err(|error| format!("{error:?}"))?;
            out_type
                .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_H264)
                .map_err(|error| format!("{error:?}"))?;
            out_type
                .SetUINT32(&MF_MT_AVG_BITRATE, bitrate)
                .map_err(|error| format!("{error:?}"))?;
            out_type
                .SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)
                .map_err(|error| format!("{error:?}"))?;
            out_type
                .SetUINT64(&MF_MT_FRAME_SIZE, ((info.width as u64) << 32) | info.height as u64)
                .map_err(|error| format!("{error:?}"))?;
            out_type
                .SetUINT64(&MF_MT_FRAME_RATE, info.frame_rate)
                .map_err(|error| format!("{error:?}"))?;
            out_type
                .SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, ((1u64) << 32) | 1u64)
                .map_err(|error| format!("{error:?}"))?;
            let stream = writer.AddStream(&out_type).map_err(|error| format!("{error:?}"))?;
            let in_type = MFCreateMediaType().map_err(|error| format!("{error:?}"))?;
            in_type
                .SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)
                .map_err(|error| format!("{error:?}"))?;
            in_type
                .SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_NV12)
                .map_err(|error| format!("{error:?}"))?;
            in_type
                .SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)
                .map_err(|error| format!("{error:?}"))?;
            in_type
                .SetUINT64(&MF_MT_FRAME_SIZE, ((info.width as u64) << 32) | info.height as u64)
                .map_err(|error| format!("{error:?}"))?;
            in_type
                .SetUINT64(&MF_MT_FRAME_RATE, info.frame_rate)
                .map_err(|error| format!("{error:?}"))?;
            in_type
                .SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, ((1u64) << 32) | 1u64)
                .map_err(|error| format!("{error:?}"))?;
            in_type
                .SetUINT32(&MF_MT_DEFAULT_STRIDE, info.width)
                .map_err(|error| format!("{error:?}"))?;
            writer
                .SetInputMediaType(stream, &in_type, None)
                .map_err(|error| format!("{error:?}"))?;
            writer.BeginWriting().map_err(|error| format!("{error:?}"))?;
            let frame_bytes = width * height * 3 / 2;
            let started = Instant::now();
            let mut base_timestamp = None;
            let mut last_timestamp = 0i64;
            let mut last_duration = 0i64;
            let mut encoded = 0usize;
            let mut timing: Vec<(i64, i64)> = Vec::new();
            while let Some(frame) = next_frame(&Decoder {
                reader: reader.clone(),
                width: info.width,
                height: info.height,
                stride: decode_stride,
            })? {
                if is_cancelled(cancel) {
                    return Err(cancelled_error());
                }
                if started.elapsed() > ENCODE_BUDGET || Instant::now() >= deadline {
                    return Err("encode budget exceeded".into());
                }
                if frame.duration <= 0 {
                    return Err("invalid frame timing".into());
                }
                let base = *base_timestamp.get_or_insert(frame.timestamp);
                let shifted = frame.timestamp - base;
                if timing.last().is_some_and(|&(previous, _)| shifted <= previous) {
                    return Err("invalid frame timing".into());
                }
                timing.push((shifted, frame.duration));
                let data = copy_nv12(&frame, width, height);
                let buffer = MFCreateMemoryBuffer(frame_bytes as u32)
                    .map_err(|error| format!("{error:?}"))?;
                let mut pointer = std::ptr::null_mut();
                buffer.Lock(&mut pointer, None, None).map_err(|error| format!("{error:?}"))?;
                std::ptr::copy_nonoverlapping(data.as_ptr(), pointer as *mut u8, frame_bytes);
                buffer.Unlock().map_err(|error| format!("{error:?}"))?;
                buffer
                    .SetCurrentLength(frame_bytes as u32)
                    .map_err(|error| format!("{error:?}"))?;
                let sample = MFCreateSample().map_err(|error| format!("{error:?}"))?;
                sample.AddBuffer(&buffer).map_err(|error| format!("{error:?}"))?;
                last_timestamp = frame.timestamp - base;
                last_duration = frame.duration;
                sample
                    .SetSampleTime(last_timestamp)
                    .map_err(|error| format!("{error:?}"))?;
                sample
                    .SetSampleDuration(last_duration)
                    .map_err(|error| format!("{error:?}"))?;
                writer.WriteSample(stream, &sample).map_err(|error| format!("{error:?}"))?;
                encoded += 1;
            }
            writer.Finalize().map_err(|error| format!("{error:?}"))?;
            let source_span = last_timestamp + last_duration;

            // Verification pass: decode source and output together.
            let source_decoder = open_decoder(source)?;
            let output_decoder = open_decoder(temp)?;
            if output_decoder.width != info.width
                || output_decoder.height != info.height
                || source_decoder.width != info.width
                || source_decoder.height != info.height
            {
                return Err("frame size changed".into());
            }
            let mut decoded = 0usize;
            let mut scores = Vec::with_capacity(encoded);
            let mut first_output = None;
            let (mut last_output, mut last_output_duration) = (0i64, 0i64);
            let verify_started = Instant::now();
            loop {
                if is_cancelled(cancel) {
                    return Err(cancelled_error());
                }
                if verify_started.elapsed() > VERIFY_BUDGET || Instant::now() >= deadline {
                    return Err("verification budget exceeded".into());
                }
                let source_frame = next_frame(&source_decoder)?;
                let output_frame = next_frame(&output_decoder)?;
                match (source_frame, output_frame) {
                    (None, None) => break,
                    (Some(_), None) | (None, Some(_)) => {
                        return Err("frame count changed".into());
                    }
                    (Some(source_frame), Some(output_frame)) => {
                        let Some(&(expected_timestamp, expected_duration)) = timing.get(decoded) else {
                            return Err("frame count changed".into());
                        };
                        if (output_frame.timestamp - expected_timestamp).abs() > TIMING_TOLERANCE
                            || (output_frame.duration - expected_duration).abs() > TIMING_TOLERANCE
                        {
                            return Err("timing changed".into());
                        }
                        let score = frame_ssim(
                            &source_frame.data,
                            source_frame.stride,
                            &output_frame.data,
                            output_frame.stride,
                            width,
                            height,
                        );
                        scores.push(score);
                        first_output.get_or_insert(output_frame.timestamp);
                        last_output = output_frame.timestamp;
                        last_output_duration = output_frame.duration;
                        decoded += 1;
                    }
                }
            }
            if decoded != encoded || decoded != timing.len() || scores.is_empty() {
                return Err("frame count changed".into());
            }
            let output_span = last_output - first_output.unwrap_or(0) + last_output_duration;
            if (output_span - source_span).abs() > TIMING_TOLERANCE {
                return Err("timing changed".into());
            }
            scores.sort_by(|a, b| a.total_cmp(b));
            let mean = scores.iter().sum::<f64>() / scores.len() as f64;
            let p05_index = ((scores.len() as f64 * 0.05).floor() as usize).min(scores.len() - 1);
            let metrics = Metrics {
                frames: decoded,
                mean,
                p05: scores[p05_index],
                min: scores[0],
                span: source_span,
            };
            Ok(metrics)
        }
    }
}

#[cfg(all(test, windows))]
pub(crate) fn optimized_copy(profile: &Path, source: &Path) -> Option<PathBuf> {
    optimized_copy_until(profile, source, Instant::now() + SAVE_BUDGET)
}

#[cfg(all(test, windows))]
pub(crate) fn optimized_copy_until(
    profile: &Path,
    source: &Path,
    deadline: Instant,
) -> Option<PathBuf> {
    native::optimize_until(profile, source, deadline)
}

#[cfg(windows)]
pub(crate) fn optimized_copy_until_cancellable(
    profile: &Path,
    source: &Path,
    deadline: Instant,
    cancel: Option<&AtomicBool>,
) -> Option<PathBuf> {
    native::optimize_until_cancellable(profile, source, deadline, cancel)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn next_bitrate_accepts_acceptable_and_mutually_bad_outcomes() {
        assert_eq!(
            super::native::next_bitrate(1_000_000, 800_000, false, true, 180_000),
            None
        );
        assert_eq!(
            super::native::next_bitrate(1_000_000, 800_000, true, false, 180_000),
            None
        );
    }

    #[test]
    fn next_bitrate_reduces_to_seventy_five_percent_with_minimum_clamp() {
        assert_eq!(
            super::native::next_bitrate(1_000_000, 800_000, true, true, 180_000),
            Some(600_000)
        );
        assert_eq!(
            super::native::next_bitrate(1_000_000, 200_000, true, true, 180_000),
            Some(180_000)
        );
        assert_eq!(
            super::native::next_bitrate(1_000_000, 180_000, true, true, 180_000),
            None
        );
    }

    #[test]
    fn next_bitrate_increases_to_four_thirds_capped_at_twice_base() {
        assert_eq!(
            super::native::next_bitrate(600_000, 600_000, false, false, 180_000),
            Some(800_000)
        );
        assert_eq!(
            super::native::next_bitrate(600_000, 1_000_000, false, false, 180_000),
            Some(1_200_000)
        );
        assert_eq!(
            super::native::next_bitrate(600_000, 1_200_000, false, false, 180_000),
            None
        );
    }

    #[test]
    fn cache_hit_and_optimized_marker_short_circuit_mf() {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path();
        let source = root.path().join("sample.mp4");
        let mut bytes = vec![0u8; 70 * 1024];
        bytes[4..8].copy_from_slice(b"ftyp");
        bytes[8..12].copy_from_slice(b"isom");
        bytes[16..20].copy_from_slice(b"avcC");
        bytes[20] = 1;
        bytes[21] = 100;
        fs::write(&source, &bytes).unwrap();
        let hash = sha256_file(&source).unwrap();
        let dir = profile.join("video-optimize-cache");
        fs::create_dir_all(&dir).unwrap();
        let cached = dir.join(format!("{hash}-v1.mp4"));
        fs::write(&cached, b"cached-output").unwrap();
        assert_eq!(super::optimized_copy(profile, &source), Some(cached.clone()));
        fs::remove_file(&cached).unwrap();
        fs::write(dir.join(format!("{hash}-v1.keep")), b"").unwrap();
        assert_eq!(super::optimized_copy(profile, &source), None);
        fs::remove_file(dir.join(format!("{hash}-v1.keep"))).unwrap();
        fs::write(dir.join(format!("{hash}.done")), b"").unwrap();
        assert_eq!(super::optimized_copy(profile, &source), None);
    }

    #[test]
    fn expired_deadline_returns_none_without_writing_cache_or_keep() {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path();
        let source = root.path().join("sample.mp4");
        let mut bytes = vec![0u8; 70 * 1024];
        bytes[4..8].copy_from_slice(b"ftyp");
        bytes[8..12].copy_from_slice(b"isom");
        bytes[16..20].copy_from_slice(b"avcC");
        bytes[20] = 1;
        bytes[21] = 100;
        fs::write(&source, &bytes).unwrap();
        let deadline = Instant::now()
            .checked_sub(Duration::from_secs(1))
            .unwrap_or_else(Instant::now);
        assert_eq!(optimized_copy_until(profile, &source, deadline), None);
        let dir = profile.join("video-optimize-cache");
        if let Ok(entries) = fs::read_dir(&dir) {
            assert_eq!(entries.count(), 0);
        }
    }

    #[test]
    fn cancelled_optimization_writes_no_cache_or_keep() {
        use std::sync::atomic::{AtomicBool, Ordering};
        let root = tempfile::tempdir().unwrap();
        let profile = root.path();
        let source = root.path().join("sample.mp4");
        let mut bytes = vec![0u8; 70 * 1024];
        bytes[4..8].copy_from_slice(b"ftyp");
        bytes[8..12].copy_from_slice(b"isom");
        bytes[16..20].copy_from_slice(b"avcC");
        bytes[20] = 1;
        bytes[21] = 100;
        fs::write(&source, &bytes).unwrap();
        let cancel = AtomicBool::new(true);
        assert_eq!(
            optimized_copy_until_cancellable(
                profile,
                &source,
                Instant::now() + SAVE_BUDGET,
                Some(&cancel),
            ),
            None
        );
        assert!(cancel.load(Ordering::Relaxed));
        let dir = profile.join("video-optimize-cache");
        if let Ok(entries) = fs::read_dir(&dir) {
            for entry in entries {
                let name = entry.unwrap().file_name().to_string_lossy().into_owned();
                assert!(!name.ends_with(".keep"), "{name}");
                assert!(!name.ends_with(".mp4"), "{name}");
                assert!(!name.ends_with(".tmp"), "{name}");
            }
            assert_eq!(fs::read_dir(&dir).unwrap().count(), 0);
        }
    }

    #[test]
    fn avcc_profile_whitelist_accepts_high_and_rejects_high_ten() {
        let record = |profile: u8| {
            let mut data = vec![0u8; 8];
            data.extend_from_slice(b"avcC");
            data.push(1);
            data.push(profile);
            data
        };
        assert!(super::native::avcc_profiles_allowed(&record(100)));
        assert!(super::native::avcc_profiles_allowed(&record(66)));
        assert!(!super::native::avcc_profiles_allowed(&record(110)));
        assert!(!super::native::avcc_profiles_allowed(b"not a video"));
        let mut mixed = record(100);
        mixed.extend_from_slice(&record(110));
        assert!(!super::native::avcc_profiles_allowed(&mixed));
    }

    #[test]
    fn avcc_profile_scan_detects_record_across_chunk_boundary() {
        let boundary = super::native::AVCC_SCAN_CHUNK_BYTES;
        let mut data = vec![0u8; boundary + 32];
        let start = boundary - 3;
        data[start..start + 4].copy_from_slice(b"avcC");
        data[start + 4] = 1;
        data[start + 5] = 100;
        let mut scan = super::native::AvcProfileScan::new();
        scan.push(&data[..boundary]);
        assert!(!scan.accepted());
        scan.push(&data[boundary..]);
        assert!(scan.accepted());
    }

    #[test]
    fn frame_ssim_is_one_for_identical_luma_and_penalizes_changes() {
        let width = 32usize;
        let height = 32usize;
        let mut a = vec![0u8; width * height];
        for y in 0..height {
            for x in 0..width {
                a[y * width + x] = ((x * 7 + y * 3) % 256) as u8;
            }
        }
        assert!((super::native::test_frame_ssim(&a, &a, width, height) - 1.0).abs() < 1e-9);
        let mut b = a.clone();
        for (i, value) in b.iter_mut().enumerate() {
            if i % 2 == 0 {
                *value = value.wrapping_add(40);
            }
        }
        let score = super::native::test_frame_ssim(&a, &b, width, height);
        assert!(score < 0.95, "changed frame scored {score}");
    }

    #[test]
    fn optimizes_configured_sample_video() {
        let Some(path) = std::env::var_os("FRAME_VIDEO_OPTIMIZE_SAMPLE") else {
            return;
        };
        let root = tempfile::tempdir().unwrap();
        let source = Path::new(&path);
        let source_len = fs::metadata(source).unwrap().len();
        match optimized_copy(root.path(), source) {
            Some(optimized) => {
                assert!(optimized.is_file());
                let output_len = fs::metadata(&optimized).unwrap().len();
                assert!(output_len * 100 <= source_len * 85, "{output_len} vs {source_len}");
                assert_eq!(optimized_copy(root.path(), source).as_ref(), Some(&optimized));
            }
            None => {
                let hash = sha256_file(source).unwrap();
                let keep = root
                    .path()
                    .join("video-optimize-cache")
                    .join(format!("{hash}-v1.keep"));
                assert!(keep.is_file(), "rejected sample must be remembered");
                assert_eq!(optimized_copy(root.path(), source), None);
            }
        }
    }

    #[test]
    fn save_packs_optimized_video_when_configured() {
        let Some(path) = std::env::var_os("FRAME_VIDEO_OPTIMIZE_SAMPLE") else {
            return;
        };
        use serde_json::json;
        use std::collections::HashSet;
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join("profile");
        let boards = root.path().join("boards");
        fs::create_dir_all(&boards).unwrap();
        let source = PathBuf::from(path);
        let target = boards.join("board.frame");
        let allowed: HashSet<PathBuf> = HashSet::from([source.clone()]);
        let data = json!({"format":"frame","version":1,"elements":[
            {"type":"video","path":source,"x":10,"y":10,"width":320,"height":180}
        ]});
        let saved = crate::board_save::save(&profile, &target, None, data, &allowed).unwrap();
        assert!(matches!(saved, crate::board_save::Outcome::Saved(..)));
        let (scene, folder) = crate::board_bundle::open(&target, root.path()).unwrap();
        let extracted = folder.unwrap();
        let asset = extracted.join(scene["elements"][0]["path"].as_str().unwrap());
        let source_len = fs::metadata(&source).unwrap().len();
        let asset_len = fs::metadata(&asset).unwrap().len();
        assert!(
            asset_len == source_len || asset_len * 100 <= source_len * 85,
            "{asset_len} vs {source_len}"
        );
        if std::env::var_os("FRAME_VIDEO_OPTIMIZE_DEBUG").is_some() {
            println!("saved video asset: {source_len} -> {asset_len}");
        }
    }

    #[test]
    fn refuses_unknown_container_or_non_ftyp_files() {
        let root = tempfile::tempdir().unwrap();
        let source = root.path().join("sample.mp4");
        fs::write(&source, b"not a real video").unwrap();
        assert_eq!(optimized_copy(root.path(), &source), None);
        let note = root.path().join("note.txt");
        fs::write(&note, b"text").unwrap();
        assert_eq!(optimized_copy(root.path(), &note), None);
    }

    #[test]
    fn qa_optimizes_configured_directory() {
        let Some(directory) = std::env::var_os("FRAME_VIDEO_OPTIMIZE_QA_DIR") else {
            return;
        };
        let directory = PathBuf::from(directory);
        let mut files: Vec<PathBuf> = fs::read_dir(&directory)
            .unwrap()
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| path.is_file())
            .filter(|path| {
                path.extension()
                    .and_then(|value| value.to_str())
                    .is_some_and(|value| value.eq_ignore_ascii_case("mp4"))
            })
            .collect();
        files.sort_by_key(|path| {
            path.file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default()
        });
        let profile = tempfile::tempdir().unwrap();
        let mut handled = 0usize;
        for source in &files {
            let name = source.file_name().unwrap().to_string_lossy();
            let source_len = fs::metadata(source).unwrap().len();
            let started = Instant::now();
            let result = optimized_copy_until(
                profile.path(),
                source,
                Instant::now() + Duration::from_secs(20),
            );
            let seconds = started.elapsed().as_secs_f64();
            match result {
                Some(output) => {
                    let output_len = fs::metadata(&output).unwrap().len();
                    let ratio = output_len as f64 / source_len.max(1) as f64;
                    println!(
                        "QA video name={name} source={source_len} result=optimized output={output_len} ratio={ratio:.4} seconds={seconds:.2}"
                    );
                }
                None => {
                    println!(
                        "QA video name={name} source={source_len} result=kept output={source_len} seconds={seconds:.2}"
                    );
                }
            }
            handled += 1;
        }
        assert_eq!(handled, files.len());
    }
}

