#[cfg(test)]
use crate::jobs::Jobs;
use crate::{board_bundle, err, scene};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{Cursor, Read},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

const MAX_BOARDS: usize = 2_000;
const MAX_REFERENCES: usize = 50_000;
const MAX_IMAGE_BYTES: u64 = 24 * 1024 * 1024;
const MAX_DECODED_BYTES: u64 = 96 * 1024 * 1024;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Entry {
    board: PathBuf,
    index: usize,
    title: String,
    kind: String,
    section: String,
    source: String,
    tags: Vec<String>,
    notes: String,
    preview: bool,
    edits: Vec<String>,
    media: bool,
    packed: bool,
    key: String,
    ocr: Option<String>,
}

#[derive(Clone, Copy, Eq, PartialEq, Serialize, Deserialize)]
struct Stamp {
    size: u64,
    modified: u128,
}

impl Stamp {
    fn read(path: &Path) -> std::io::Result<Self> {
        let metadata = fs::metadata(path)?;
        let modified = metadata
            .modified()?
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        Ok(Self {
            size: metadata.len(),
            modified,
        })
    }
}

#[derive(Serialize, Deserialize)]
struct Board {
    stamp: Stamp,
    revision: String,
    truncated: bool,
    assets: HashMap<usize, Box<str>>,
    entries: Vec<Entry>,
    packaged: bool,
    preview_paths: HashMap<usize, Box<str>>,
}

impl Board {
    fn position(&self, index: usize) -> Option<usize> {
        // Entries retain the original element index, including gaps from unsupported cards.
        self.entries
            .binary_search_by_key(&index, |entry| entry.index)
            .ok()
    }
}

#[derive(Serialize)]
pub(crate) struct Index {
    root: Option<PathBuf>,
    boards: usize,
    skipped: usize,
    truncated: bool,
    updated: usize,
    entries: Vec<Entry>,
}

pub(crate) struct Library {
    configuration: PathBuf,
    ocr_cache: PathBuf,
    root: Option<PathBuf>,
    boards: HashMap<PathBuf, Board>,
    index: PathBuf,
    loaded: bool,
    // A cancelled scan can already have refreshed a subset in memory. Persist
    // only after a complete pass, even if that pass needs no further reads.
    pending_index: bool,
}

impl Library {
    pub(crate) fn new(profile: &Path) -> Self {
        let configuration = profile.join("library.json");
        let root = fs::read(&configuration)
            .ok()
            .and_then(|data| serde_json::from_slice(&data).ok());
        Self {
            configuration,
            root,
            ocr_cache: profile.join("library-text"),
            boards: HashMap::new(),
            index: profile.join("library-index-v1.json"),
            loaded: false,
            pending_index: false,
        }
    }

    pub(crate) fn set_root(&mut self, root: &Path) -> Result<(), String> {
        let root = root.canonicalize().map_err(err)?;
        if !root.is_dir() {
            return Err("Choose a folder containing Frame boards.".into());
        }
        let parent = self
            .configuration
            .parent()
            .ok_or("Library storage is unavailable.")?;
        fs::create_dir_all(parent).map_err(err)?;
        let mut file = tempfile::NamedTempFile::new_in(parent).map_err(err)?;
        serde_json::to_writer(file.as_file_mut(), &root).map_err(err)?;
        file.persist(&self.configuration).map_err(err)?;
        self.root = Some(root);
        self.boards.clear();
        self.loaded = false;
        self.pending_index = false;
        Ok(())
    }

    pub(crate) fn rebuild(&mut self) {
        self.boards.clear();
        self.loaded = true;
        self.pending_index = true;
    }

    fn persist(&self) -> Result<(), String> {
        let parent = self.index.parent().ok_or("No Library cache")?;
        let mut file = tempfile::NamedTempFile::new_in(parent).map_err(err)?;
        let mut output = std::io::BufWriter::new(file.as_file_mut());
        serde_json::to_writer(&mut output, &(&self.root, &self.boards)).map_err(err)?;
        std::io::Write::flush(&mut output).map_err(err)?;
        drop(output);
        if file.as_file().metadata().map_err(err)?.len() <= 64 * 1024 * 1024 {
            file.persist(&self.index).map_err(err)?;
        }
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn scan(&mut self) -> Result<Index, String> {
        self.scan_with_progress(|_, _| {}, || Ok(()))
    }

    pub(crate) fn scan_with_progress(
        &mut self,
        report: impl Fn(usize, usize),
        check: impl Fn() -> Result<(), String>,
    ) -> Result<Index, String> {
        check()?;
        let mut result = Index {
            root: self.root.clone(),
            boards: 0,
            skipped: 0,
            truncated: false,
            updated: 0,
            entries: Vec::new(),
        };
        let Some(root) = self.root.clone() else {
            return Ok(result);
        };
        if !self.loaded {
            self.loaded = true;
            if let Ok(file) = File::open(&self.index)
                && let Ok((cached, boards)) =
                    serde_json::from_reader::<_, (PathBuf, HashMap<PathBuf, Board>)>(
                        std::io::BufReader::new(file.take(64 * 1024 * 1024)),
                    )
                && cached == root
            {
                self.boards = boards;
            }
        }
        let mut pending = vec![root.clone()];
        let mut seen_dirs = HashSet::new();
        let mut seen_boards = HashSet::new();
        let mut last_report = std::time::Instant::now();
        let mut inspected = 0;
        let mut reachable = HashSet::new();
        while let Some(folder) = pending.pop() {
            check()?;
            if !seen_dirs.insert(folder.clone()) {
                continue;
            }
            let contents = match fs::read_dir(&folder) {
                Ok(contents) => contents,
                Err(error) if folder == root => {
                    return Err(format!("Could not open the library folder: {error}"));
                }
                Err(_) => {
                    result.skipped += 1;
                    continue;
                }
            };
            for item in contents.flatten() {
                check()?;
                inspected += 1;
                if inspected > 100_000 {
                    result.truncated = true;
                    break;
                }
                let Ok(kind) = item.file_type() else {
                    continue;
                };
                if !kind.is_dir()
                    && (!kind.is_file()
                        || scene::extension(&item.path().to_string_lossy()) != "frame")
                {
                    continue;
                }
                let Ok(path) = item.path().canonicalize() else {
                    continue;
                };
                if !path.starts_with(&root) {
                    continue;
                }
                if kind.is_dir() {
                    pending.push(path);
                    continue;
                }
                if result.boards >= MAX_BOARDS || result.entries.len() >= MAX_REFERENCES {
                    result.truncated = true;
                    break;
                }
                let Ok(stamp) = Stamp::read(&path) else {
                    result.skipped += 1;
                    continue;
                };
                if !seen_boards.insert(path.clone()) {
                    continue;
                }
                let Ok(Some(revision)) = crate::board_save::revision(&path) else {
                    result.skipped += 1;
                    continue;
                };
                if self
                    .boards
                    .get(&path)
                    .is_none_or(|board| board.stamp != stamp || board.revision != revision)
                {
                    self.pending_index = true;
                    result.updated += 1;
                    match read_board(&path, stamp, &self.ocr_cache, revision) {
                        Ok(board) => {
                            self.boards.insert(path.clone(), board);
                        }
                        Err(_) => {
                            self.boards.remove(&path);
                            result.skipped += 1;
                            continue;
                        }
                    }
                }
                let board = &self.boards[&path];
                reachable.insert(path);
                let remaining = MAX_REFERENCES - result.entries.len();
                result.truncated |= board.truncated;
                result.truncated |= board.entries.len() > remaining;
                result
                    .entries
                    .extend(board.entries.iter().take(remaining).cloned());
                result.boards += 1;
                if last_report.elapsed().as_millis() >= 120 {
                    report(result.boards, result.entries.len());
                    last_report = std::time::Instant::now();
                }
            }
            if result.truncated {
                break;
            }
        }
        check()?;
        self.pending_index |= self.boards.len() != reachable.len();
        self.boards.retain(|path, _| reachable.contains(path));
        if self.pending_index && self.persist().is_ok() {
            self.pending_index = false;
        }
        result
            .entries
            .sort_by(|a, b| a.board.cmp(&b.board).then(a.index.cmp(&b.index)));
        Ok(result)
    }

    pub(crate) fn reference(&self, path: &Path, index: usize) -> Result<PathBuf, String> {
        let path = path.canonicalize().map_err(err)?;
        let board = self
            .boards
            .get(&path)
            .ok_or("Refresh the library to find this board.")?;
        if !self
            .root
            .as_ref()
            .is_some_and(|root| path.starts_with(root))
            || crate::board_save::revision(&path)?.as_ref() != Some(&board.revision)
            || board.position(index).is_none()
        {
            return Err("This board has changed. Refresh the library and try again.".into());
        }
        Ok(path)
    }

    pub(crate) fn locate(&self, board: &Path, index: usize) -> Result<(PathBuf, &str), String> {
        let path = self.reference(board, index)?;
        let revision = self.boards[&path].revision.as_str();
        Ok((path, revision))
    }

    #[cfg(test)]
    pub(crate) fn analyze(&self, board: &Path, index: usize) -> Result<Value, String> {
        self.analyze_with_check(board, index, false, || Ok(()))
    }

    // Hash source bytes, never the offline poster. Limit decoding independently.
    pub(crate) fn analyze_with_check(
        &self,
        board: &Path,
        index: usize,
        hash_only: bool,
        check: impl Fn() -> Result<(), String>,
    ) -> Result<Value, String> {
        check()?;
        let path = self.reference(board, index)?;
        let board = &self.boards[&path];
        let entry = &board.entries[board.position(index).ok_or("Unknown reference")?];
        let mut result = serde_json::json!({});
        if !entry.media {
            let identity = if entry.source.is_empty() {
                let (data, _) = board_bundle::manifest(&path)?;
                let item = &data["elements"][index];
                format!("{}:{}:{}", entry.kind, item["path"], item["shapeLabel"])
            } else {
                entry.source.clone()
            };
            result["identity"] = Value::String(format!(
                "source:{}",
                URL_SAFE_NO_PAD.encode(Sha256::digest(identity))
            ));
            return Ok(result);
        }
        let image = !hash_only
            && matches!(
                entry.kind.as_str(),
                "image" | "img" | "dataURL" | "filePath"
            );
        let mut hash = Sha256::new();
        let mut sample = Vec::new();
        let mut consume = |input: &mut dyn Read, size: u64| -> Result<(), String> {
            let mut bytes = [0_u8; 64 * 1024];
            let mut total = 0u64;
            loop {
                check()?;
                let n = input.read(&mut bytes).map_err(err)?;
                if n == 0 {
                    break;
                }
                total += n as u64;
                if total > size {
                    return Err("Source changed while reading.".into());
                }
                hash.update(&bytes[..n]);
                if image && size <= MAX_IMAGE_BYTES {
                    sample.extend_from_slice(&bytes[..n]);
                }
            }
            if total != size {
                return Err("Source changed while reading.".into());
            }
            result["bytes"] = Value::from(size);
            Ok(())
        };
        if let Some(name) = board.assets.get(&index) {
            if board.packaged {
                board_bundle::asset_name(name)?;
                let mut zip =
                    zip::ZipArchive::new(std::io::BufReader::new(File::open(&path).map_err(err)?))
                        .map_err(err)?;
                let mut source = zip.by_name(name).map_err(err)?;
                if !source.is_file()
                    || source.is_symlink()
                    || source.compression() != zip::CompressionMethod::Stored
                {
                    return Err("Cannot read packed source".into());
                }
                let size = source.size();
                consume(&mut source, size)?;
            } else {
                let local = path
                    .parent()
                    .ok_or("Missing parent")?
                    .join(name.as_ref())
                    .canonicalize()
                    .map_err(err)?;
                if !local.starts_with(self.root.as_ref().ok_or("Missing folder")?)
                    || !local.is_file()
                {
                    return Err("Outside Library folder".into());
                }
                let mut source = File::open(local).map_err(err)?;
                let size = source.metadata().map_err(err)?.len();
                consume(&mut source, size)?;
            }
        } else {
            let (data, _) = board_bundle::manifest(&path)?;
            let data = inline_image(data["elements"][index]["path"].as_str().unwrap_or_default())
                .ok_or("No local image")?;
            consume(&mut data.as_slice(), data.len() as u64)?;
        }
        check()?;
        result["digest"] = Value::String(URL_SAFE_NO_PAD.encode(hash.finalize()));
        if !sample.is_empty()
            && let Some(image) = Self::decode(sample)
        {
            result["width"] = Value::from(image.width());
            result["height"] = Value::from(image.height());
            result["sample"] =
                Value::String(STANDARD.encode(image.thumbnail_exact(32, 32).to_rgba8().as_raw()));
        }
        check()?;
        self.reference(&path, index)?;
        Ok(result)
    }

    pub(crate) fn thumbnail(&self, path: &Path, index: usize) -> Result<Option<String>, String> {
        let path = self.reference(path, index)?;
        let Some(image) = self.image(&path, index) else {
            return Ok(None);
        };
        let mut bytes = Cursor::new(Vec::new());
        image
            .thumbnail(160, 110)
            .write_to(&mut bytes, image::ImageFormat::Png)
            .map_err(err)?;
        Ok(Some(format!(
            "data:image/png;base64,{}",
            STANDARD.encode(bytes.into_inner())
        )))
    }

    pub(crate) fn recognize(
        &mut self,
        path: &Path,
        index: usize,
    ) -> Result<Option<String>, String> {
        let path = self.reference(path, index)?;
        let board = &self.boards[&path];
        let position = board
            .position(index)
            .ok_or("Refresh the library to find this reference.")?;
        if let Some(text) = &board.entries[position].ocr {
            return Ok(Some(text.clone()));
        }
        // Index snapshots can predate OCR work performed after the last scan.
        if let Ok(text) = fs::read_to_string(cache_path(&self.ocr_cache, &path, board.stamp, index))
        {
            return Ok(Some(text));
        }
        let text = match self.image(&path, index) {
            Some(image) => {
                #[cfg(windows)]
                {
                    let image = image.thumbnail(1750, 1750).into_luma8();
                    crate::card_ocr::recognize(image.as_raw(), image.width(), image.height())?
                }
                #[cfg(not(windows))]
                {
                    let _ = image;
                    None
                }
            }
            None => Some(String::new()),
        };
        if let Some(text) = &text {
            let path_cache = cache_path(&self.ocr_cache, &path, board.stamp, index);
            let board = self
                .boards
                .get_mut(&path)
                .ok_or("Refresh the library to find this board.")?;
            board.entries[position].ocr = Some(text.clone());
            if fs::create_dir_all(&self.ocr_cache).is_ok() {
                let _ = fs::write(path_cache, text);
            }
        }
        Ok(text)
    }

    fn image(&self, board: &Path, index: usize) -> Option<image::DynamicImage> {
        let indexed = self.boards.get(board)?;
        let bytes = if let Some(path) = indexed.preview_paths.get(&index) {
            self.image_file(board, path, indexed.packaged)?
        } else {
            // Keep large inline previews out of the long-lived search index.
            let (manifest, packaged) = board_bundle::manifest(board).ok()?;
            let item = manifest["elements"].get(index)?;
            let path = item["path"].as_str().unwrap_or_default();
            if let Some(data) = scene::offline_preview(&item["offlinePreview"]) {
                inline_image(data)?
            } else if path.starts_with("data:image/") {
                inline_image(path)?
            } else if item["type"] == "image" && scene::web_url(path).is_none() {
                self.image_file(board, path, packaged)?
            } else {
                return None;
            }
        };
        Self::decode(bytes)
    }

    fn decode(bytes: Vec<u8>) -> Option<image::DynamicImage> {
        use image::ImageDecoder;
        let mut reader = image::ImageReader::new(Cursor::new(bytes))
            .with_guessed_format()
            .ok()?;
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(16_384);
        limits.max_image_height = Some(16_384);
        limits.max_alloc = Some(MAX_DECODED_BYTES);
        reader.limits(limits);
        let mut decoder = reader.into_decoder().ok()?;
        // Unlike ImageReader::decode, into_decoder doesn't reserve the output
        // buffer. We need the decoder to read orientation before conversion.
        if decoder.total_bytes() > MAX_DECODED_BYTES {
            return None;
        }
        let orientation = decoder.orientation().ok()?;
        let mut image = image::DynamicImage::from_decoder(decoder).ok()?;
        image.apply_orientation(orientation);
        Some(image)
    }

    fn image_file(&self, board: &Path, path: &str, packaged: bool) -> Option<Vec<u8>> {
        if packaged {
            return board_bundle::read_asset(board, path, MAX_IMAGE_BYTES).ok();
        }
        let path = board.parent()?.join(path).canonicalize().ok()?;
        if !path.starts_with(self.root.as_ref()?) {
            return None;
        }
        let file = File::open(path).ok()?;
        if file.metadata().ok()?.len() > MAX_IMAGE_BYTES {
            return None;
        }
        let mut data = Vec::new();
        file.take(MAX_IMAGE_BYTES).read_to_end(&mut data).ok()?;
        Some(data)
    }
}

fn inline_image(data: &str) -> Option<Vec<u8>> {
    let (header, bytes) = data.split_once(',')?;
    if !header.starts_with("data:image/")
        || !header.ends_with(";base64")
        || bytes.len() as u64 > MAX_IMAGE_BYTES * 4 / 3
    {
        return None;
    }
    STANDARD.decode(bytes).ok()
}

fn cache_path(cache: &Path, board: &Path, stamp: Stamp, index: usize) -> PathBuf {
    let key = format!(
        "{}\n{}\n{}\n{index}",
        board.display(),
        stamp.size,
        stamp.modified
    );
    cache.join(URL_SAFE_NO_PAD.encode(Sha256::digest(key.as_bytes())) + ".txt")
}

fn trimmed(value: &str, length: usize) -> String {
    value.trim().chars().take(length).collect()
}

fn read_board(path: &Path, stamp: Stamp, cache: &Path, revision: String) -> Result<Board, String> {
    let (data, packaged) = board_bundle::manifest(path)?;
    if data["format"]
        .as_str()
        .is_some_and(|format| format != "frame")
        || data["version"].as_u64().unwrap_or(1) > 1
    {
        return Err("This board requires another version of Frame.".into());
    }
    let values = data["elements"].as_array().ok_or("Invalid Frame board.")?;
    let sections: HashMap<String, String> = scene::board_organization(&data, "sections")
        .into_iter()
        .filter_map(|section| {
            Some((
                section["id"].as_str()?.to_owned(),
                section["name"].as_str()?.to_owned(),
            ))
        })
        .collect();
    let mut preview_paths = HashMap::new();
    let mut assets = HashMap::new();
    let mut entries: Vec<_> = values
        .iter()
        .enumerate()
        .filter_map(|(index, entry)| {
            let kind = entry["type"].as_str()?.to_owned();
            if !matches!(
                kind.as_str(),
                "image"
                    | "img"
                    | "dataURL"
                    | "filePath"
                    | "video"
                    | "youtube"
                    | "tiktok"
                    | "webvideo"
                    | "audio"
                    | "model"
                    | "file"
                    | "website"
                    | "text"
                    | "drawing"
            ) {
                return None;
            }
            let source_path = entry["path"].as_str().unwrap_or_default();
            let from_clipboard = source_path.starts_with("data:image/");
            let source = if matches!(kind.as_str(), "text" | "drawing") {
                String::new()
            } else {
                entry["sourceUrl"]
                    .as_str()
                    .and_then(scene::web_url)
                    .or_else(|| scene::web_url(source_path))
                    .map(|url| trimmed(url.as_str(), 1024))
                    .unwrap_or_default()
            };
            let title = if kind == "text" {
                trimmed(source_path, 180)
            } else if let Some(name) = entry["assetLabel"]
                .as_str()
                .or_else(|| entry["name"].as_str())
                .filter(|name| !name.trim().is_empty())
            {
                trimmed(name, 180)
            } else if from_clipboard {
                "Pasted image".into()
            } else if kind == "drawing" {
                trimmed(entry["shapeLabel"].as_str().unwrap_or("Drawing"), 180)
            } else {
                trimmed(
                    source_path
                        .split('?')
                        .next()?
                        .rsplit(['/', '\\'])
                        .find(|part| !part.is_empty())
                        .unwrap_or(&kind),
                    180,
                )
            };
            let offline = scene::offline_preview(&entry["offlinePreview"]).is_some();
            let preview = offline
                || (kind == "image" && (from_clipboard || scene::web_url(source_path).is_none()));
            if preview && !offline && !from_clipboard && source_path.len() <= 1024 {
                preview_paths.insert(index, Box::from(source_path));
            }
            let ocr = preview
                .then(|| fs::read_to_string(cache_path(cache, path, stamp, index)).ok())
                .flatten();
            let tags = entry["tags"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .take(20)
                .map(|tag| trimmed(tag, 40))
                .collect();
            let notes = entry["videoNotes"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|note| note["text"].as_str())
                .take(20)
                .map(|note| trimmed(note, 100))
                .collect::<Vec<_>>()
                .join(" ");
            let section = entry["sectionId"]
                .as_str()
                .and_then(|id| sections.get(id))
                .cloned()
                .unwrap_or_default();
            let media = !matches!(kind.as_str(), "text" | "drawing")
                && !source_path.is_empty()
                && scene::web_url(source_path).is_none();
            if media && !from_clipboard && source_path.len() <= 4096 {
                assets.insert(index, Box::from(source_path));
            }
            let edits = [
                ("imageView", "Crop / transform"),
                ("adjustments", "Adjustments"),
                ("blendMode", "Blend"),
                ("loopPairs", "Video loop"),
                ("videoNotes", "Timed notes"),
            ]
            .into_iter()
            .filter(|(key, _)| !entry[*key].is_null())
            .map(|(_, title)| title.to_owned())
            .collect();
            let key = URL_SAFE_NO_PAD.encode(Sha256::digest(format!("{revision}:{index}")));
            Some(Entry {
                key,
                media,
                packed: packaged,
                edits,
                board: path.to_path_buf(),
                index,
                title,
                kind,
                section,
                source,
                tags,
                notes,
                preview,
                ocr,
            })
        })
        .take(MAX_REFERENCES + 1)
        .collect();
    let truncated = entries.len() > MAX_REFERENCES;
    entries.truncate(MAX_REFERENCES);
    Ok(Board {
        stamp,
        revision,
        assets,
        truncated,
        entries,
        packaged,
        preview_paths,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn linked_image_changes_are_detected_even_when_the_board_and_file_size_are_stable() {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp.path().join("linked");
        fs::create_dir(&folder).unwrap();
        let path = folder.join("study.frame");
        let source = folder.join("photo.bmp");
        let original = r#"{"elements":[{"type":"image","path":"photo.bmp"}]}"#;
        fs::write(&path, original).unwrap();
        let mut library = Library::new(temp.path());
        library.set_root(&folder).unwrap();
        let mut last = String::new();
        for value in [10, 87] {
            let pixels = image::RgbImage::from_pixel(24, 18, image::Rgb([value, 0, 1]));
            pixels.save(&source).unwrap();
            let scan = library.scan().unwrap();
            assert_eq!(scan.updated, usize::from(last.is_empty()));
            assert!(!scan.entries[0].packed);
            let hash = library
                .analyze_with_check(&path, 0, true, || Ok(()))
                .unwrap();
            let info = library.analyze(&path, 0).unwrap();
            assert!(hash["sample"].is_null());
            assert_eq!(hash["digest"], info["digest"]);
            assert_ne!(hash["digest"], last);
            last = hash["digest"].as_str().unwrap().to_owned();
        }
        fs::remove_file(&source).unwrap();
        assert!(library.analyze(&path, 0).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), original);
    }

    #[test]
    fn decode_respects_both_dimension_limits() {
        for long in [16_383, 16_384, 16_385] {
            for (w, h) in [(long, 1), (1, long)] {
                let mut bytes = Cursor::new(Vec::new());
                image::DynamicImage::new_rgb8(w, h)
                    .write_to(&mut bytes, image::ImageFormat::Png)
                    .unwrap();
                assert_eq!(
                    Library::decode(bytes.into_inner()).is_some(),
                    long <= 16_384
                );
            }
        }
    }

    #[test]
    #[ignore = "allocates a full-size 96 MiB test image"]
    fn full_size_library_images_respect_input_and_output_limits() {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp.path().join("limits");
        fs::create_dir(&folder).unwrap();
        let path = folder.join("study.frame");
        let source = folder.join("photo.bmp");
        fs::write(
            &path,
            r#"{"elements":[{"type":"image","path":"photo.bmp"}]}"#,
        )
        .unwrap();
        let mut library = Library::new(temp.path());
        library.set_root(&folder).unwrap();
        library.scan().unwrap();
        for size in [MAX_IMAGE_BYTES - 1, MAX_IMAGE_BYTES, MAX_IMAGE_BYTES + 1] {
            // A BMP can place the pixel array after an arbitrary header gap.
            let mut bytes = Cursor::new(Vec::new());
            image::DynamicImage::new_rgb8(2, 2)
                .write_to(&mut bytes, image::ImageFormat::Bmp)
                .unwrap();
            let mut bytes = bytes.into_inner();
            let offset = u32::from_le_bytes(bytes[10..14].try_into().unwrap());
            let pixels = bytes.split_off(offset as usize);
            let new_offset = size as usize - pixels.len();
            bytes[2..6].copy_from_slice(&(size as u32).to_le_bytes());
            bytes[10..14].copy_from_slice(&(new_offset as u32).to_le_bytes());
            bytes.resize(new_offset, 0);
            bytes.extend(pixels);
            fs::write(&source, bytes).unwrap();
            let info = library.analyze(&path, 0).unwrap();
            assert_eq!(info["bytes"], size);
            assert_eq!(info["sample"].is_string(), size <= MAX_IMAGE_BYTES);
            assert_eq!(
                library.thumbnail(&path, 0).unwrap().is_some(),
                size <= MAX_IMAGE_BYTES
            );
        }
        for width in [6143, 6144, 6145] {
            let mut data = Cursor::new(Vec::new());
            image::DynamicImage::new_rgba8(width, 4096)
                .write_to(&mut data, image::ImageFormat::Png)
                .unwrap();
            let decoded = Library::decode(data.into_inner());
            assert_eq!(decoded.is_some(), width <= 6144, "width {width}");
        }
    }

    #[test]
    fn cancelled_scan_and_hash_are_isolated_and_retryable() {
        use std::cell::Cell;
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("media");
        fs::create_dir(&root).unwrap();
        let source = tmp.path().join("clip.mp4");
        let board = root.join("board.frame");
        let bytes = vec![42u8; 512 * 1024];
        fs::write(&source, &bytes).unwrap();
        board_bundle::save(
            &board,
            json!({"elements":[{"type":"video","path":source}]}),
            &HashSet::from([source]),
        )
        .unwrap();
        let mut library = Library::new(tmp.path());
        library.set_root(&root).unwrap();
        let jobs = Jobs::default();
        let scan = jobs.start(&Value::Null).unwrap();
        let hash = jobs.start(&Value::Null).unwrap();
        assert!(jobs.start(&json!({"job":hash.id.to_string()})).is_err());
        let calls = Cell::new(0);
        let result = library.scan_with_progress(
            |_, _| {},
            || {
                calls.set(calls.get() + 1);
                if calls.get() == 4 {
                    jobs.cancel(scan.id)?;
                }
                scan.check()
            },
        );
        assert!(result.is_err() && library.pending_index);
        assert!(!library.index.exists());
        assert_eq!(library.scan().unwrap().boards, 1);
        assert!(library.index.exists());
        let mut restarted = Library::new(tmp.path());
        assert_eq!(restarted.scan().unwrap().updated, 0);
        calls.set(0);
        assert!(hash.check().is_ok());
        let result = restarted.analyze_with_check(&board, 0, false, || {
            calls.set(calls.get() + 1);
            if calls.get() == 4 {
                jobs.cancel(hash.id)?;
            }
            hash.check()
        });
        assert!(result.is_err());
        assert_eq!(calls.get(), 4);
        drop((scan, hash));
        assert!(jobs.is_empty());
        assert_eq!(
            restarted.analyze(&board, 0).unwrap()["digest"],
            URL_SAFE_NO_PAD.encode(Sha256::digest(&bytes))
        );
    }

    #[test]
    fn thumbnails_follow_sparse_indices_and_reject_changed_boards() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("References.frame");
        let asset = dir.path().join("asset.png");
        image::DynamicImage::new_rgb8(12, 12).save(&asset).unwrap();
        board_bundle::save(
            &path,
            json!({"elements":[{"type":"unknown","path":"https://example.org/other"}, {"type":"image","path":asset}]}),
            &HashSet::from([asset]),
        )
        .unwrap();
        let mut library = Library::new(dir.path());
        library.set_root(dir.path()).unwrap();
        let scan = library.scan().unwrap();
        assert_eq!(scan.entries.len(), 1);
        let board = &library.boards[&scan.entries[0].board];
        assert!(board.packaged && board.preview_paths.contains_key(&1));
        assert!(library.thumbnail(&path, 0).is_err());
        assert!(library.thumbnail(&path, 1).unwrap().is_some());
        let hash = library
            .analyze_with_check(&path, 1, true, || Ok(()))
            .unwrap();
        let full = library.analyze(&path, 1).unwrap();
        assert_eq!(hash["digest"], full["digest"]);
        assert!(hash["sample"].is_null() && full["sample"].is_string());
        fs::write(&path, r#"{"elements":[]}"#).unwrap();
        assert!(library.thumbnail(&path, 1).is_err());
        assert!(library.scan().unwrap().entries.is_empty());
    }

    #[test]
    fn library_caps_report_truncation_only_for_an_extra_entry() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("boards");
        fs::create_dir(&root).unwrap();
        let mut library = Library::new(dir.path());
        library.set_root(&root).unwrap();
        let source = root.join("scene.frame");
        for count in [MAX_REFERENCES - 1, MAX_REFERENCES, MAX_REFERENCES + 1] {
            let card = r#"{"type":"text","path":"hi"}"#;
            fs::write(
                &source,
                format!(r#"{{"elements":[{}]}}"#, vec![card; count].join(",")),
            )
            .unwrap();
            let scan = library.scan().unwrap();
            assert_eq!(scan.truncated, count > MAX_REFERENCES);
            assert_eq!(scan.entries.len(), count.min(MAX_REFERENCES));
        }
        fs::remove_file(&source).unwrap();
        let mut added = 0;
        for count in [MAX_BOARDS - 1, MAX_BOARDS, MAX_BOARDS + 1] {
            while added < count {
                fs::write(root.join(format!("{added}.frame")), r#"{"elements":[]}"#).unwrap();
                added += 1;
            }
            let scan = library.scan().unwrap();
            assert_eq!(scan.boards, count.min(MAX_BOARDS));
            assert_eq!(scan.truncated, count > MAX_BOARDS);
        }
    }

    #[test]
    fn persisted_scan_handles_restart_rename_copy_unplug_and_rebuild() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("references");
        fs::create_dir(&root).unwrap();
        let path = root.join("original.frame");
        let asset = dir.path().join("photo.png");
        image::DynamicImage::new_rgb8(17, 23).save(&asset).unwrap();
        board_bundle::save(
            &path,
            json!({"elements":[{"type":"image","path":asset,"width":123}]}),
            &HashSet::from([asset.clone()]),
        )
        .unwrap();
        let mut library = Library::new(dir.path());
        library.set_root(&root).unwrap();
        assert_eq!(library.scan().unwrap().updated, 1);
        let mut library = Library::new(dir.path());
        assert_eq!(library.scan().unwrap().updated, 0);
        let info = library.analyze(&path, 0).unwrap();
        assert_eq!(info["width"], 17);
        assert_eq!(info["height"], 23);
        assert_eq!(
            info["digest"],
            URL_SAFE_NO_PAD.encode(Sha256::digest(fs::read(asset).unwrap()))
        );
        let moved = root.join("moved.frame");
        fs::rename(&path, &moved).unwrap();
        fs::copy(&moved, root.join("copy.frame")).unwrap();
        assert!(library.locate(&path, 0).is_err());
        assert_eq!(library.scan().unwrap().boards, 2);
        assert_eq!(library.analyze(&moved, 0).unwrap(), info);
        library.rebuild();
        assert_eq!(library.scan().unwrap().updated, 2);
        let gone = dir.path().join("missing");
        fs::rename(&root, &gone).unwrap();
        assert!(library.scan().is_err());
        assert!(library.locate(&moved, 0).is_err());
        fs::rename(gone, &root).unwrap();
        assert_eq!(library.scan().unwrap().entries.len(), 2);
    }

    #[test]
    fn local_paths_stay_in_root_and_inline_previews_win() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("library");
        fs::create_dir(&root).unwrap();
        let path = root.join("Photos.frame");
        let asset = root.join("asset.png");
        image::DynamicImage::new_rgb8(12, 12).save(&asset).unwrap();
        fs::copy(&asset, dir.path().join("outside.png")).unwrap();
        let pasted = format!(
            "data:image/png;base64,{}",
            STANDARD.encode(fs::read(asset).unwrap())
        );
        let preview = "data:image/webp;base64,UklGRjgAAABXRUJQVlA4ICwAAACwAQCdASoQAAkAAUAmJaACdLoABGaAAP7vdtfxbSOhU6v/npn9bfx/4yAAAA==";
        fs::write(
            &path,
            json!({"elements":[
                {"type":"image","path":"asset.png"},
                {"type":"image","path":"../outside.png"},
                {"type":"image","path":"missing.png","offlinePreview":preview},
                {"type":"image","path":pasted}
            ]})
            .to_string(),
        )
        .unwrap();
        let mut library = Library::new(dir.path());
        library.set_root(&root).unwrap();
        let scan = library.scan().unwrap();
        let board = &library.boards[&scan.entries[0].board];
        assert_eq!(board.preview_paths.len(), 2);
        assert!(!board.packaged);
        assert!(library.thumbnail(&path, 0).unwrap().is_some());
        assert!(library.thumbnail(&path, 1).unwrap().is_none());
        assert!(library.thumbnail(&path, 2).unwrap().is_some());
        assert!(library.thumbnail(&path, 3).unwrap().is_some());
        assert_eq!(
            library.analyze(&path, 0).unwrap(),
            library.analyze(&path, 3).unwrap()
        );
        assert!(library.analyze(&path, 1).is_err());
        assert!(library.analyze(&path, 2).is_err());
    }
}
