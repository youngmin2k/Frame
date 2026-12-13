//! Read a bounded set of visible originals from the same handle used for
//! extraction. A preview never grants filesystem access or creates a lease.
use base64::{Engine, engine::general_purpose::STANDARD};
use image::{ImageDecoder, codecs::jpeg::JpegDecoder};
use serde_json::{Value, json};
use std::io::{Cursor, Read, Seek};
use zip::{CompressionMethod, ZipArchive};

const MAX_IMAGES: usize = 40;
const MAX_BYTES: u64 = 3 * 1024 * 1024;
const MAX_PIXELS: u64 = 12_000_000;

pub struct Preview {
    pub width: u32,
    pub height: u32,
    pub send: Box<dyn FnOnce(Value) + Send>,
}

impl Preview {
    pub fn show(self, data: &Value, archive: &mut ZipArchive<impl Read + Seek>) {
        if archive.len() < 1025 || data["format"] != "frame" || data["version"] != 1 {
            return;
        }
        if let Some(images) = visible(data, archive, self.width, self.height) {
            (self.send)(images);
        }
    }
}

fn visible(
    data: &Value,
    archive: &mut ZipArchive<impl Read + Seek>,
    width: u32,
    height: u32,
) -> Option<Value> {
    let scale = data["currentScale"].as_f64()?.clamp(0.01, 8.0);
    let tx = data["translate"]["translateX"].as_f64()?;
    let ty = data["translate"]["translateY"].as_f64()?;
    let mut bytes_left = MAX_BYTES;
    let mut pixels_left = MAX_PIXELS;
    let mut images = Vec::new();
    for card in data["elements"].as_array()? {
        let x = tx + scale * card["x"].as_f64()?;
        let y = ty + scale * card["y"].as_f64()?;
        let w = card["width"].as_f64()? * scale;
        let h = card["height"].as_f64()? * scale;
        if x >= width as f64 || x + w <= 0. || y >= height as f64 || y + h <= 0. {
            continue;
        }
        // Skip the fast path for complex compositions rather than approximating
        // edits, blend modes, hidden sections or the stacking of other media.
        if !(1.0..=16384.0).contains(&w)
            || !(1.0..=16384.0).contains(&h)
            || card["type"] != "image"
            || [
                "imageView",
                "adjustments",
                "blendMode",
                "sectionId",
                "palette",
            ]
            .iter()
            .any(|key| !card[*key].is_null())
            || images.len() >= MAX_IMAGES
        {
            return None;
        }
        let path = card["path"].as_str()?;
        if !matches!(crate::scene::extension(path).as_str(), "jpg" | "jpeg") {
            return None;
        }
        crate::board_bundle::asset_name(path).ok()?;
        let mut file = archive.by_name(path).ok()?;
        let size = file.size();
        if !file.is_file()
            || file.is_symlink()
            || file.compression() != CompressionMethod::Stored
            || file.compressed_size() != size
        {
            return None;
        }
        bytes_left = bytes_left.checked_sub(size)?;
        let mut bytes = vec![0; size as usize];
        file.read_exact(&mut bytes).ok()?;
        if file.read(&mut [0]).ok()? != 0 || !bytes.starts_with(&[0xff, 0xd8]) {
            return None;
        }
        let (iw, ih) = JpegDecoder::new(Cursor::new(&bytes)).ok()?.dimensions();
        pixels_left = pixels_left.checked_sub(iw as u64 * ih as u64)?;
        images.push(json!({"x":x,"y":y,"width":w,"height":h,"jpeg":STANDARD.encode(bytes)}));
    }
    (!images.is_empty()).then(|| json!({"scale":scale,"images":images}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::{ZipWriter, write::SimpleFileOptions};

    const NAME: &str = "assets/one/frame.jpg";

    fn fixture(bytes: &[u8]) -> ZipArchive<Cursor<Vec<u8>>> {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        zip.start_file(
            NAME,
            SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
        )
        .unwrap();
        zip.write_all(bytes).unwrap();
        ZipArchive::new(zip.finish().unwrap()).unwrap()
    }

    #[test]
    fn visible_originals_follow_camera_and_reject_incomplete_views() {
        let mut jpeg = Cursor::new(Vec::new());
        image::RgbImage::new(80, 60)
            .write_to(&mut jpeg, image::ImageFormat::Jpeg)
            .unwrap();
        let bytes = jpeg.into_inner();
        let mut archive = fixture(&bytes);
        let card = json!({"type":"image","path":NAME,"x":125,"y":50,"width":80,"height":60});
        let mut scene = json!({"currentScale":2,"translate":{"translateX":-260,"translateY":-50},
            "elements":[card,{"type":"video","x":0,"y":0,"width":80,"height":60}]});
        let preview = visible(&scene, &mut archive, 300, 200).unwrap();
        let images = preview["images"].as_array().unwrap();
        assert_eq!(images.len(), 1);
        assert_eq!(images[0]["x"], -10.);
        assert_eq!(images[0]["y"], 50.);
        assert_eq!(images[0]["width"], 160.);
        assert_eq!(
            STANDARD
                .decode(images[0]["jpeg"].as_str().unwrap())
                .unwrap(),
            bytes
        );
        for key in [
            "imageView",
            "adjustments",
            "blendMode",
            "sectionId",
            "palette",
        ] {
            scene["elements"][0][key] = json!(true);
            assert!(visible(&scene, &mut archive, 300, 200).is_none());
            scene["elements"][0] = card.clone();
        }
        scene["elements"][1]["x"] = json!(130);
        assert!(visible(&scene, &mut archive, 300, 200).is_none());
        scene["elements"] = json!(vec![card.clone(); MAX_IMAGES + 1]);
        assert!(visible(&scene, &mut archive, 300, 200).is_none());
        scene["elements"] = json!([card]);
        assert!(visible(&scene, &mut fixture(b"not a JPEG"), 300, 200).is_none());
        assert!(
            visible(
                &scene,
                &mut fixture(&vec![0; MAX_BYTES as usize + 1]),
                300,
                200
            )
            .is_none()
        );
        let mut bad = archive.into_inner().into_inner();
        let offset = bad
            .windows(bytes.len())
            .position(|window| window == bytes)
            .unwrap();
        bad[offset + 10] ^= 1;
        let mut damaged = ZipArchive::new(Cursor::new(bad)).unwrap();
        assert!(visible(&scene, &mut damaged, 300, 200).is_none());
    }
}
