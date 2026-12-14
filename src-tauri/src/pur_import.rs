//! Read-only PureRef import. Legacy Qt layout documented by FyorDev/PureRef-format.
//! https://github.com/FyorDev/PureRef-format

mod v2;

use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{self, BufReader, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
};

const HEADER: u64 = 224;
const PNG: [u8; 8] = *b"\x89PNG\r\n\x1a\n";
const INVALID: &str = "This PureRef scene is incomplete or uses an unsupported legacy layout.";
const LEGACY: &str = "Export the board from PureRef using Save As → Legacy PureRef scene (.pur). Frame supports legacy 1.10 and 1.11 scenes.";

type Result<T> = std::result::Result<T, String>;

struct Reader {
    file: BufReader<File>,
    end: u64,
}

impl Reader {
    fn position(&mut self) -> Result<u64> {
        self.file.stream_position().map_err(crate::err)
    }

    fn seek(&mut self, position: u64) -> Result<()> {
        if position > self.end {
            return Err(INVALID.into());
        }
        self.file
            .seek(SeekFrom::Start(position))
            .map_err(crate::err)?;
        Ok(())
    }

    fn skip(&mut self, size: u64) -> Result<()> {
        let position = self.position()?;
        self.seek(position.checked_add(size).ok_or(INVALID)?)
    }

    fn bytes<const N: usize>(&mut self) -> Result<[u8; N]> {
        let mut bytes = [0; N];
        self.file.read_exact(&mut bytes).map_err(|_| INVALID)?;
        Ok(bytes)
    }

    fn u16(&mut self) -> Result<u16> {
        Ok(u16::from_be_bytes(self.bytes()?))
    }

    fn u32(&mut self) -> Result<u32> {
        Ok(u32::from_be_bytes(self.bytes()?))
    }

    fn u64(&mut self) -> Result<u64> {
        Ok(u64::from_be_bytes(self.bytes()?))
    }

    fn f64(&mut self) -> Result<f64> {
        Ok(f64::from_bits(self.u64()?))
    }

    fn string(&mut self) -> Result<String> {
        let size = self.u32()?;
        self.string_body(size)
    }

    fn string_body(&mut self, size: u32) -> Result<String> {
        if size == u32::MAX {
            return Ok(String::new());
        }
        if size > 256 * 1024 || size % 2 != 0 {
            return Err(INVALID.into());
        }
        let mut words = Vec::with_capacity(size as usize / 2);
        for _ in 0..size / 2 {
            words.push(self.u16()?);
        }
        Ok(String::from_utf16_lossy(&words))
    }
}

#[derive(Clone, Copy)]
enum Asset {
    Png {
        start: u64,
        end: u64,
        width: u32,
        height: u32,
    },
    Duplicate(u32),
    Linked,
}

fn read_asset(reader: &mut Reader) -> Result<Asset> {
    let start = reader.position()?;
    if reader.bytes::<8>()? != PNG {
        reader.seek(start)?;
        return Ok(match reader.u32()? {
            u32::MAX => Asset::Linked,
            target => Asset::Duplicate(target),
        });
    }
    if reader.u32()? != 13 || reader.bytes::<4>()? != *b"IHDR" {
        return Err(INVALID.into());
    }
    let width = reader.u32()?;
    let height = reader.u32()?;
    if width == 0 || height == 0 || width > 65_535 || height > 65_535 {
        return Err(INVALID.into());
    }
    reader.skip(9)?;
    loop {
        let length = reader.u32()? as u64;
        let kind = reader.bytes::<4>()?;
        reader.skip(length + 4)?;
        let end = reader.position()?;
        if end - start > 512 * 1024 * 1024 {
            return Err("An embedded PureRef image exceeds 512 MB.".into());
        }
        if kind == *b"IEND" && length == 0 {
            return Ok(Asset::Png {
                start,
                end,
                width,
                height,
            });
        }
    }
}

struct ImageItem {
    id: u32,
    z: f64,
    name: String,
    source: String,
    matrix: [f64; 6],
    crop: Option<[f64; 4]>,
}

fn read_image(reader: &mut Reader, end: u64) -> Result<ImageItem> {
    let size = reader.u32()?;
    let (source, name) = if size == 0 {
        (reader.string()?, String::new())
    } else {
        (reader.string_body(size)?, reader.string()?)
    };
    reader.skip(8)?;
    let a = reader.f64()?;
    let b = reader.f64()?;
    reader.skip(8)?;
    let c = reader.f64()?;
    let d = reader.f64()?;
    reader.skip(8)?;
    let x = reader.f64()?;
    let y = reader.f64()?;
    reader.skip(8)?;
    let id = reader.u32()?;
    let z = reader.f64()?;
    reader.skip(72)?;
    let points = reader.u32()?;
    if points > 4096 || reader.position()? + u64::from(points) * 20 > end {
        return Err(INVALID.into());
    }
    let mut bounds = [
        f64::INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::NEG_INFINITY,
    ];
    for _ in 0..points {
        reader.skip(4)?;
        let x = reader.f64()?;
        let y = reader.f64()?;
        bounds = [
            bounds[0].min(x),
            bounds[1].min(y),
            bounds[2].max(x),
            bounds[3].max(y),
        ];
    }
    Ok(ImageItem {
        id,
        z,
        name,
        source,
        matrix: [a, b, c, d, x, y],
        crop: (points > 0).then_some(bounds),
    })
}

fn resolve(id: u32, assets: &HashMap<u32, Asset>) -> Option<Asset> {
    let mut next = id;
    let mut seen = HashSet::new();
    while seen.insert(next) {
        match *assets.get(&next)? {
            image @ Asset::Png { .. } => return Some(image),
            Asset::Duplicate(id) => next = id,
            Asset::Linked => return None,
        }
    }
    None
}

fn geometry(item: &ImageItem, width: u32, height: u32) -> Option<Value> {
    let width = f64::from(width);
    let height = f64::from(height);
    let [a, b, c, d, x, y] = item.matrix;
    if ![a, b, c, d, x, y, item.z].iter().all(|v| v.is_finite()) {
        return None;
    }
    let sx = a.hypot(b);
    let sy = c.hypot(d);
    let stretch = sx / sy;
    if !(0.01..=100.0).contains(&stretch) || (a * c + b * d).abs() > 0.0001 * sx * sy {
        return None;
    }
    let [left, top, right, bottom] = item
        .crop
        .filter(|bounds| bounds.iter().all(|v| v.is_finite()))
        .map(|[l, t, r, b]| {
            [
                l.max(-width / 2.0),
                t.max(-height / 2.0),
                r.min(width / 2.0),
                b.min(height / 2.0),
            ]
        })
        .filter(|[l, t, r, b]| r > l && b > t)
        .unwrap_or([-width / 2.0, -height / 2.0, width / 2.0, height / 2.0]);
    let w = right - left;
    let h = bottom - top;
    let displayed_w = a.abs() * w + c.abs() * h;
    let displayed_h = b.abs() * w + d.abs() * h;
    let center_x = (left + right) / 2.0;
    let center_y = (top + bottom) / 2.0;
    let left_edge = x + a * center_x + c * center_y - displayed_w / 2.0;
    let top_edge = y + b * center_x + d * center_y - displayed_h / 2.0;
    if ![displayed_w, displayed_h, left_edge, top_edge]
        .iter()
        .all(|v| v.abs() <= 1e8)
        || displayed_w <= 0.0
        || displayed_h <= 0.0
    {
        return None;
    }
    Some(json!({
        "type": "image", "x": left_edge, "y": top_edge, "width": displayed_w, "height": displayed_h,
        "imageView": {
            "crop": {"x": left / width + 0.5, "y": top / height + 0.5, "w": w / width, "h": h / height},
            "rotation": b.atan2(a).to_degrees(), "flipY": a * d - b * c < 0.0, "stretch": stretch,
        }
    }))
}

fn filename(item: &ImageItem) -> String {
    let raw = if item.name.is_empty() {
        &item.source
    } else {
        &item.name
    };
    let name = raw.rsplit(['/', '\\']).next().unwrap_or_default();
    let name = name.rsplit_once('.').map_or(name, |(stem, _)| stem);
    let safe: String = name
        .chars()
        .map(|ch| {
            if ch.is_control() || "\\/:*?\"<>|".contains(ch) {
                ' '
            } else {
                ch
            }
        })
        .take(80)
        .collect();
    let safe = safe.trim_matches(['.', ' ']);
    if safe.is_empty() {
        "Image.png".into()
    } else {
        format!("{safe}.png")
    }
}

#[derive(Default, serde::Serialize)]
pub struct Omissions {
    pub notes: usize,
    pub unresolved: usize,
    pub transforms: usize,
}

pub fn import(path: &Path, cache: &Path) -> Result<(Value, PathBuf, Omissions)> {
    let file = File::open(path).map_err(crate::err)?;
    let end = file.metadata().map_err(crate::err)?.len();
    let mut reader = Reader {
        file: BufReader::new(file),
        end,
    };
    let version = reader.string().map_err(|_| LEGACY)?;
    if version == "2.1" {
        return v2::import(reader, cache);
    }
    if !["1.10", "1.11"]
        .iter()
        .any(|old| version == *old || version.starts_with(&format!("{old}.")))
    {
        return Err(LEGACY.into());
    }
    reader.seek(12)?;
    let record_count = usize::from(reader.u16()?);
    let image_count = usize::from(reader.u16()?);
    if image_count > 8192 {
        return Err("Import a PureRef scene with 8,192 images or fewer.".into());
    }
    reader.seek(HEADER)?;
    let mut indexed = HashMap::new();
    for _ in 0..image_count {
        let address = reader.position()?;
        indexed.insert(address, read_asset(&mut reader)?);
    }
    let mut images = Vec::new();
    let mut skipped = Omissions::default();
    loop {
        let start = reader.position()?;
        if reader.end - start < 12 {
            break;
        }
        let end = reader.u64()?;
        let size = reader.u32()?;
        if !(size == 34 || size == 32) || end <= start + 12 + u64::from(size) || end > reader.end {
            reader.seek(start)?;
            break;
        }
        match reader.string_body(size)?.as_str() {
            "GraphicsImageItem" => images.push(read_image(&mut reader, end)?),
            "GraphicsTextItem" => skipped.notes += 1,
            _ => return Err(INVALID.into()),
        }
        if images.len() > image_count
            || skipped.notes > record_count + 8192
            || reader.position()? > end
        {
            return Err(INVALID.into());
        }
        reader.seek(end)?;
    }
    if images.len() != image_count {
        return Err(INVALID.into());
    }
    reader.string()?; // Source folder metadata is never followed.
    let mut assets = HashMap::new();
    for _ in 0..image_count {
        let id = reader.u32()?;
        let start = reader.u64()?;
        reader.u64()?; // Redundant end address. PNG ranges were validated above.
        let asset = *indexed.get(&start).ok_or(INVALID)?;
        if assets.insert(id, asset).is_some() {
            return Err(INVALID.into());
        }
    }
    images.sort_by(|left, right| left.z.total_cmp(&right.z));
    let directory = tempfile::Builder::new()
        .prefix("pur-")
        .tempdir_in(cache)
        .map_err(crate::err)?;
    let mut extracted = HashMap::new();
    let mut elements = Vec::new();
    for image in images {
        let Some(Asset::Png {
            start,
            end,
            width,
            height,
        }) = resolve(image.id, &assets)
        else {
            skipped.unresolved += 1;
            continue;
        };
        let Some(mut entry) = geometry(&image, width, height) else {
            skipped.transforms += 1;
            continue;
        };
        let file = if let Some(file) = extracted.get(&start) {
            file
        } else {
            let folder = directory.path().join(start.to_string());
            std::fs::create_dir(&folder).map_err(crate::err)?;
            // Keep the original display name while avoiding reserved Windows basenames.
            let file = folder.join(format!("Ref - {}", filename(&image)));
            reader.seek(start)?;
            let length = end - start;
            let written = io::copy(
                &mut reader.file.by_ref().take(length),
                &mut File::create_new(&file).map_err(crate::err)?,
            )
            .map_err(crate::err)?;
            if written != length {
                return Err(INVALID.into());
            }
            extracted.entry(start).or_insert(file)
        };
        entry["path"] = json!(file);
        if let Some(source) = crate::scene::web_url(&image.source) {
            entry["sourceUrl"] = json!(source.as_str());
        }
        elements.push(entry);
    }
    if elements.is_empty() {
        return Err("There are no supported embedded images in this PureRef scene.".into());
    }
    Ok((
        json!({"format":"frame", "version":1, "elements":elements}),
        directory.keep(),
        skipped,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    // These external interoperability samples are not distributed with Frame.
    // See pur_test_data/README.md for revisions and opt-in instructions.
    #[test]
    #[ignore = "requires external PureRef samples in FRAME_PUR_SAMPLES"]
    fn external_pureref_interop() {
        use sha2::{Digest, Sha256};
        let inputs = PathBuf::from(std::env::var_os("FRAME_PUR_SAMPLES").unwrap());
        let scratch = tempfile::tempdir().unwrap();
        let read = |name: &str, digest: &str| {
            let path = inputs.join(format!("{name}.pur"));
            assert!(std::fs::metadata(&path).unwrap().len() < 65536);
            let bytes = std::fs::read(&path).unwrap();
            let actual: String = Sha256::digest(&bytes)
                .iter()
                .map(|b| format!("{b:02x}"))
                .collect();
            assert_eq!(actual, digest);
            let result = import(&path, scratch.path());
            assert_eq!(std::fs::read(path).unwrap(), bytes);
            (bytes, result)
        };
        let (bytes, result) = read(
            "test-scene-note",
            "d997774e0f15544b0d077d66f9b269af56d70a77f5cb22a62ce2492eb6c6576c",
        );
        // The application writes version 1.11.1 in a format 1.10 container.
        assert_eq!(&bytes[28..40], b"\x001\x00.\x001\x001\x00.\x001");
        let (scene, _, skipped) = result.unwrap();
        assert_eq!(skipped.notes, 1);
        assert_eq!(skipped.unresolved + skipped.transforms, 0);
        let cards = scene["elements"].as_array().unwrap();
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0]["x"], 34.5);
        assert_eq!(cards[0]["y"], -221.5);
        let (bytes, result) = read(
            "test-scene-rot-90-2item",
            "2243315d93836a9b14624150138891bb15e7362623163201de3cb6a266a27699",
        );
        let (scene, _, skipped) = result.unwrap();
        assert_eq!(skipped.notes + skipped.unresolved + skipped.transforms, 0);
        let cards = scene["elements"].as_array().unwrap();
        assert_eq!(cards.len(), 5);
        // Expected x centers in paint order, not serialization order.
        for (card, (x, start)) in cards.iter().zip([
            (-6.1847, 224),
            (-3.5013, 224),
            (1.5343, 314),
            (2.6645, 314),
            (5.6284, 314),
        ]) {
            let center = card["x"].as_f64().unwrap() + card["width"].as_f64().unwrap() / 2.;
            assert!((center - x).abs() < 0.0001);
            let png = std::fs::read(card["path"].as_str().unwrap()).unwrap();
            assert_eq!(png, &bytes[start..start + 90]);
        }
        for (name, digest) in [
            (
                "20-note",
                "699c3feeadcf6421d542f0f1dde8eb8d1393e7a990ea678e60fa153c2a31ba3a",
            ),
            (
                "21-group",
                "ca1b69555b415d093c01be5c3b7ac32d690d3602d1b9851bee57f4d7274f0f4d",
            ),
            (
                "22-drawing",
                "3cf19a167500d046873cf4f67ecedde47ff501a21e4997c566f65dcd2a15cd45",
            ),
        ] {
            let before = std::fs::read_dir(scratch.path()).unwrap().count();
            let (_, result) = read(name, digest);
            let message = result.err().expect("Unsupported scene was imported");
            let kind = name.split_once('-').unwrap().1;
            assert!(
                message.contains(kind) && message.contains("Save As → Legacy"),
                "{name}: {message}"
            );
            assert_eq!(std::fs::read_dir(scratch.path()).unwrap().count(), before);
        }
    }

    #[test]
    fn imports_external_legacy_redbar_without_modifying_scene_or_png() {
        // Independent PureRef 1.10 fixture and transform measurements. See
        // pur_test_data/README.md for the source, expected range and license.
        let bytes = include_bytes!("pur_test_data/S1_redbar.pur");
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("redbar.pur");
        std::fs::write(&path, bytes).unwrap();
        let (data, _, skipped) = import(&path, folder.path()).unwrap();
        assert_eq!(skipped.notes + skipped.unresolved + skipped.transforms, 0);
        let cards = data["elements"].as_array().unwrap();
        assert_eq!(cards.len(), 1);
        let card = &cards[0];
        assert_eq!(
            (card["x"].as_f64(), card["y"].as_f64()),
            (Some(0.), Some(0.))
        );
        assert_eq!(card["width"], 1000.);
        assert_eq!(card["height"], 750.);
        assert_eq!(card["imageView"]["rotation"], 0.);
        assert_eq!(card["imageView"]["crop"]["w"], 1.);
        assert_eq!(card["imageView"]["crop"]["h"], 1.);
        assert!(card.get("sourceUrl").is_none());
        let extracted = std::fs::read(card["path"].as_str().unwrap()).unwrap();
        assert_eq!(extracted, bytes[224..381]);
        let png = image::load_from_memory(&extracted).unwrap();
        assert_eq!((png.width(), png.height()), (64, 48));
        assert_eq!(std::fs::read(path).unwrap(), bytes.as_slice());
    }

    fn string(bytes: &mut Vec<u8>, value: &str) {
        bytes.extend((value.encode_utf16().count() as u32 * 2).to_be_bytes());
        bytes.extend(value.encode_utf16().flat_map(u16::to_be_bytes));
    }

    // Synthetic Qt records. No PureRef installation or third-party assets required.
    fn fixture(version: &str) -> Vec<u8> {
        let mut bytes = Vec::new();
        string(&mut bytes, version);
        bytes.extend(4u16.to_be_bytes());
        bytes.extend(3u16.to_be_bytes());
        bytes.resize(HEADER as usize, 0);
        let mut png = io::Cursor::new(Vec::new());
        image::RgbImage::new(20, 10)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        bytes.extend(png.into_inner());
        let duplicate = bytes.len() as u64;
        bytes.extend(1u32.to_be_bytes());
        bytes.extend(u32::MAX.to_be_bytes());
        for id in 1..=4u32 {
            let start = bytes.len();
            bytes.extend([0; 8]);
            if id == 4 {
                string(&mut bytes, "GraphicsTextItem");
                string(&mut bytes, "Ghi chú");
            } else {
                string(&mut bytes, "GraphicsImageItem");
                string(&mut bytes, &format!("https://example.org/{id}"));
                string(&mut bytes, "Reference");
                bytes.extend([0; 8]);
                for v in [0f64, 1., 0., 1., 0., 0., 50., 90., 1.] {
                    bytes.extend(v.to_be_bytes());
                }
                bytes.extend(id.to_be_bytes());
                bytes.extend((-f64::from(id)).to_be_bytes());
                bytes.extend([0; 72]);
                bytes.extend(2u32.to_be_bytes());
                for point in [-5f64, 5.] {
                    bytes.extend([0; 4]);
                    bytes.extend(point.to_be_bytes());
                    bytes.extend(point.to_be_bytes());
                }
            }
            let end = bytes.len() as u64;
            bytes[start..start + 8].copy_from_slice(&end.to_be_bytes());
        }
        string(&mut bytes, "ignored");
        for (id, address) in [HEADER, duplicate, duplicate + 4].into_iter().enumerate() {
            bytes.extend((id as u32 + 1).to_be_bytes());
            bytes.extend(address.to_be_bytes());
            bytes.extend(duplicate.to_be_bytes());
        }
        bytes
    }

    #[test]
    fn legacy_preserves_order_shared_png_and_transforms_and_reports_omissions() {
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("legacy.pur");
        for version in ["1.10", "1.11"] {
            let bytes = fixture(version);
            std::fs::write(&file, &bytes).unwrap();
            let (scene, _, omitted) = import(&file, folder.path()).unwrap();
            assert_eq!(
                (omitted.notes, omitted.unresolved, omitted.transforms),
                (1, 1, 0)
            );
            let cards = scene["elements"].as_array().unwrap();
            assert_eq!(cards.len(), 2);
            assert_eq!(cards[0]["sourceUrl"], "https://example.org/2");
            assert_eq!(cards[0]["path"], cards[1]["path"]);
            assert_eq!(cards[0]["imageView"]["rotation"], 90.);
            assert_eq!(cards[0]["imageView"]["flipY"], true);
            assert_eq!(cards[0]["imageView"]["crop"]["w"], 0.5);
            assert_eq!(std::fs::read(&file).unwrap(), bytes);
            std::fs::write(&file, &bytes[..bytes.len() - 1]).unwrap();
            assert!(import(&file, folder.path()).is_err());
        }
        std::fs::write(&file, fixture("2.10")).unwrap();
        assert!(
            import(&file, folder.path())
                .err()
                .unwrap()
                .contains("Save As")
        );
    }
}
