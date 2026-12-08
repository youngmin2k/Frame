use crate::{board_bundle, err, scene};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use serde::Serialize;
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

#[derive(Clone, Serialize)]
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
    ocr: Option<String>,
}

#[derive(Clone, Copy, Eq, PartialEq)]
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

struct Board {
    stamp: Stamp,
    entries: Vec<Entry>,
}

#[derive(Serialize)]
pub(crate) struct Index {
    root: Option<PathBuf>,
    boards: usize,
    skipped: usize,
    truncated: bool,
    entries: Vec<Entry>,
}

pub(crate) struct Library {
    configuration: PathBuf,
    ocr_cache: PathBuf,
    root: Option<PathBuf>,
    boards: HashMap<PathBuf, Board>,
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
        Ok(())
    }

    pub(crate) fn scan(&mut self) -> Result<Index, String> {
        let mut result = Index {
            root: self.root.clone(),
            boards: 0,
            skipped: 0,
            truncated: false,
            entries: Vec::new(),
        };
        let Some(root) = self.root.clone() else {
            return Ok(result);
        };
        let mut pending = vec![root.clone()];
        let mut seen_dirs = HashSet::new();
        let mut seen_boards = HashSet::new();
        let mut inspected = 0;
        while let Some(folder) = pending.pop() {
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
                if self
                    .boards
                    .get(&path)
                    .is_none_or(|board| board.stamp != stamp)
                {
                    match read_board(&path, stamp, &self.ocr_cache) {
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
                let remaining = MAX_REFERENCES - result.entries.len();
                result.truncated |= board.entries.len() > remaining;
                result
                    .entries
                    .extend(board.entries.iter().take(remaining).cloned());
                result.boards += 1;
            }
            if result.truncated {
                break;
            }
        }
        if !result.truncated {
            self.boards.retain(|path, _| seen_boards.contains(path));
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
        if Stamp::read(&path).map_err(err)? != board.stamp
            || !board.entries.iter().any(|entry| entry.index == index)
        {
            return Err("This board has changed. Refresh the library and try again.".into());
        }
        Ok(path)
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
        if let Some(text) = board
            .entries
            .iter()
            .find(|entry| entry.index == index)
            .and_then(|entry| entry.ocr.clone())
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
            if let Some(entry) = board.entries.iter_mut().find(|entry| entry.index == index) {
                entry.ocr = Some(text.clone());
            }
            if fs::create_dir_all(&self.ocr_cache).is_ok() {
                let _ = fs::write(path_cache, text);
            }
        }
        Ok(text)
    }

    fn image(&self, board: &Path, index: usize) -> Option<image::DynamicImage> {
        let (manifest, packaged) = board_bundle::manifest(board).ok()?;
        let item = manifest["elements"].get(index)?;
        let bytes = if let Some(data) = scene::offline_preview(&item["offlinePreview"]) {
            inline_image(data)?
        } else {
            let path = item["path"].as_str()?;
            if path.starts_with("data:image/") {
                inline_image(path)?
            } else if item["type"] == "image" && packaged {
                board_bundle::read_asset(board, path, MAX_IMAGE_BYTES).ok()?
            } else if item["type"] == "image" && scene::web_url(path).is_none() {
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
                data
            } else {
                return None;
            }
        };
        let mut reader = image::ImageReader::new(Cursor::new(bytes))
            .with_guessed_format()
            .ok()?;
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(16_384);
        limits.max_image_height = Some(16_384);
        limits.max_alloc = Some(96 * 1024 * 1024);
        reader.limits(limits);
        reader.decode().ok()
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

fn read_board(path: &Path, stamp: Stamp, cache: &Path) -> Result<Board, String> {
    let (data, _) = board_bundle::manifest(path)?;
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
    let entries = values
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
            } else if let Some(name) = entry["name"]
                .as_str()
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
            let preview = scene::offline_preview(&entry["offlinePreview"]).is_some()
                || (kind == "image" && (from_clipboard || scene::web_url(source_path).is_none()));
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
            Some(Entry {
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
        .take(MAX_REFERENCES)
        .collect();
    Ok(Board { stamp, entries })
}
