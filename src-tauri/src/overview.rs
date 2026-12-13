//! Small local JPEGs only. Never replace the renderer's source URL or full image.
use image::{ImageDecoder, codecs::jpeg::JpegDecoder};
use std::{
    fs::File,
    io::{Cursor, Read},
    path::{Path, PathBuf},
};

const SIDE: u32 = 32;
const STRIDE: usize = (SIDE * SIDE * 4) as usize;

fn thumbnail(path: &Path, pixels: &mut [u8]) -> Option<(u32, u32)> {
    let file = File::open(path).ok()?;
    let size = file.metadata().ok()?.len();
    if size > 1024 * 1024 {
        return None;
    }
    let mut bytes = Vec::with_capacity(size as usize);
    if file.take(size).read_to_end(&mut bytes).ok()? != size as usize {
        return None;
    }
    let mut decoder = JpegDecoder::new(Cursor::new(bytes)).ok()?;
    let (w, h) = decoder.dimensions();
    if w.saturating_mul(h) > 4_000_000 || decoder.icc_profile().ok()?.is_some() {
        return None;
    }
    let orientation = decoder.orientation().ok()?;
    let mut image = image::DynamicImage::from_decoder(decoder).ok()?;
    image.apply_orientation(orientation);
    let thumb = image.thumbnail_exact(SIDE, SIDE).into_rgba8();
    pixels.copy_from_slice(thumb.as_raw());
    Some((image.width(), image.height()))
}

// Each entry has a pair of original dimensions followed, after all pairs,
// by its fixed-size RGBA tile. Zero dimensions request a normal browser decode.
pub fn atlas(paths: &[PathBuf], check: impl Fn() -> Result<(), String>) -> Result<Vec<u8>, String> {
    let mut output = vec![0; (8 + STRIDE) * paths.len()];
    let (header, pixels) = output.split_at_mut(8 * paths.len());
    for ((path, dimensions), tile) in paths
        .iter()
        .zip(header.chunks_exact_mut(8))
        .zip(pixels.chunks_exact_mut(STRIDE))
    {
        check()?;
        if let Some((w, h)) = thumbnail(path, tile) {
            dimensions[..4].copy_from_slice(&w.to_le_bytes());
            dimensions[4..].copy_from_slice(&h.to_le_bytes());
        }
    }
    check()?;
    Ok(output)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn tiles_retain_positions_dimensions_and_original_bytes() {
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("small.jpg");
        image::RgbImage::new(80, 60).save(&file).unwrap();
        let original = std::fs::read(&file).unwrap();
        let bytes = atlas(&[temp.path().join("missing.jpg"), file.clone()], || Ok(())).unwrap();
        assert_eq!(bytes.len(), 2 * (STRIDE + 8));
        assert_eq!(&bytes[..8], &[0; 8]);
        assert_eq!(&bytes[8..16], &[80, 0, 0, 0, 60, 0, 0, 0]);
        assert_eq!(bytes[16 + STRIDE + 3], 255);
        assert_eq!(std::fs::read(&file).unwrap(), original);
    }

    #[test]
    fn cancellation_discards_partial_tiles_before_the_next_decode() {
        use std::cell::Cell;
        let temp = tempfile::tempdir().unwrap();
        let file = temp.path().join("small.jpg");
        image::RgbImage::new(80, 60).save(&file).unwrap();
        let count = Cell::new(0);
        let jobs = crate::jobs::Jobs::default();
        let job = jobs.start(&serde_json::Value::Null).unwrap();
        let result = atlas(&vec![file; 32], || {
            count.set(count.get() + 1);
            if count.get() == 2 {
                jobs.cancel(job.id)?;
            }
            job.check()
        });
        assert!(result.is_err());
        assert_eq!(count.get(), 2);
    }
}
