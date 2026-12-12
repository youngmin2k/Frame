//! Local version history, independent of both Undo and crash recovery.
//! Store the payloads of an old archive separately from its changing ZIP paths.
//! Chunking the media stream keeps a 10k-image board from creating 10k cache files.
use crate::{board_bundle, board_save, err, media_session};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{self, BufReader, Read, Write},
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;
use uuid::Uuid;
use zip::{CompressionMethod, ZipArchive};

const CHUNK: usize = 4 * 1024 * 1024;
const GIB: u64 = 1 << 30;
const KEEP: usize = 10;
const BUDGETS: [u64; 5] = [0, 1, 2, 5, 10];
const FULL: &str = "Version storage is full. Increase the limit in Versions & storage.";

pub fn usage(profile: &Path, cache: &Path) -> Value {
    fn bytes(path: &Path) -> u64 {
        let Ok(m) = fs::symlink_metadata(path) else {
            return 0;
        };
        if !media_session::regular(&m) {
            return 0;
        }
        if m.is_file() {
            return m.len();
        }
        fs::read_dir(path)
            .into_iter()
            .flatten()
            .flatten()
            .map(|entry| bytes(&entry.path()))
            .fold(0u64, u64::saturating_add)
    }
    json!({"recovery":bytes(&profile.join("recovery")),
        "posters":bytes(&profile.join("video-posters")),
        "library":bytes(&profile.join("library-index-v1.json")).saturating_add(bytes(&profile.join("library-text"))),
        "models":bytes(&profile.join("background-removal")),
        "session":bytes(cache), "free":board_save::free_space(profile)})
}

type Result<T> = std::result::Result<T, String>;

#[derive(Serialize, Deserialize)]
struct Record {
    id: String,
    board: String,
    time: u64,
    pinned: bool,
    count: usize,
    entries: Vec<(String, u64)>,
    chunks: Vec<(String, u64)>,
}

impl Record {
    fn size(&self) -> u64 {
        self.chunks.iter().map(|(_, size)| size).sum()
    }
}

#[derive(Serialize, Deserialize)]
struct Catalog {
    limit: u64,
    records: Vec<Record>,
}

impl Default for Catalog {
    fn default() -> Self {
        Self {
            limit: 2,
            records: Vec::new(),
        }
    }
}

fn key(path: &Path) -> String {
    let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    digest(canonical.to_string_lossy().to_lowercase().as_bytes())
}

fn digest(bytes: &[u8]) -> String {
    use std::fmt::Write;
    Sha256::digest(bytes)
        .iter()
        .fold(String::with_capacity(64), |mut text, byte| {
            write!(text, "{byte:02x}").unwrap();
            text
        })
}

fn folder(path: &Path) -> Result<()> {
    fs::create_dir_all(path).map_err(err)?;
    let meta = fs::symlink_metadata(path).map_err(err)?;
    if !meta.is_dir() || !media_session::regular(&meta) {
        return Err("Invalid version folder.".into());
    }
    Ok(())
}

fn file_path(root: &Path, hash: &str) -> Result<PathBuf> {
    if hash.len() != 64 || !hash.bytes().all(|byte| byte.is_ascii_hexdigit()) {
        return Err("Invalid version identifier.".into());
    }
    Ok(root.join(format!("{hash}.blob")))
}

fn write_atomic(root: &Path, path: &Path, data: &[u8]) -> Result<()> {
    let mut file = NamedTempFile::new_in(root).map_err(err)?;
    file.write_all(data).map_err(err)?;
    file.as_file().sync_all().map_err(err)?;
    file.persist(path).map_err(|e| err(e.error))?;
    Ok(())
}

pub struct Versions {
    root: PathBuf,
    catalog: Catalog,
    _lock: File,
}

impl Versions {
    pub fn warm_limit(profile: &Path) -> u64 {
        fs::read_to_string(profile.join("warm-cache-gib"))
            .ok()
            .and_then(|s| s.parse().ok())
            .filter(|n| BUDGETS.contains(n))
            .unwrap_or(2)
    }
    pub fn open(profile: &Path) -> Result<Self> {
        let root = profile.join("board-versions-v1");
        folder(&root)?;
        let lock = File::options()
            .create(true)
            .read(true)
            .write(true)
            .truncate(false)
            .open(root.join("catalog.lock"))
            .map_err(err)?;
        lock.lock().map_err(err)?;
        let catalog: Catalog = match File::open(root.join("catalog.json")) {
            Ok(file) => serde_json::from_reader(BufReader::new(file)).map_err(err)?,
            Err(e) if e.kind() == io::ErrorKind::NotFound => Catalog::default(),
            Err(e) => return Err(err(e)),
        };
        if !BUDGETS.contains(&catalog.limit) {
            return Err("Invalid version storage limit.".into());
        }
        Ok(Self {
            root,
            catalog,
            _lock: lock,
        })
    }

    fn blobs(&self) -> HashMap<&str, u64> {
        self.catalog
            .records
            .iter()
            .flat_map(|r| r.chunks.iter().map(|(key, size)| (key.as_str(), *size)))
            .collect()
    }

    fn persist(&self) -> Result<()> {
        write_atomic(
            &self.root,
            &self.root.join("catalog.json"),
            &serde_json::to_vec(&self.catalog).map_err(err)?,
        )?;
        // Only reclaim unreferenced content after the new catalog is durable.
        let kept = self.blobs();
        for entry in fs::read_dir(&self.root).map_err(err)?.flatten() {
            let path = entry.path();
            let Some(name) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if !kept.contains_key(name)
                && file_path(&self.root, name).as_ref() == Ok(&path)
                && fs::symlink_metadata(&path)
                    .is_ok_and(|m| m.is_file() && media_session::regular(&m))
            {
                let _ = fs::remove_file(path);
            }
        }
        Ok(())
    }

    fn retain(&mut self) {
        let budget = self.catalog.limit * GIB;
        if budget == 0 {
            return;
        }
        let mut counts = HashMap::<String, usize>::new();
        let mut seen = HashSet::new();
        let mut used = 0_u64;
        for r in self.catalog.records.iter().filter(|r| r.pinned) {
            for (hash, len) in &r.chunks {
                if seen.insert(hash.clone()) {
                    used += *len;
                }
            }
        }
        self.catalog.records.retain(|r| {
            if r.pinned {
                return true;
            }
            let count = counts.entry(r.board.clone()).or_default();
            if *count >= KEEP {
                return false;
            }
            let mut extra = HashMap::new();
            for (hash, len) in &r.chunks {
                if !seen.contains(hash) {
                    extra.insert(hash.clone(), *len);
                }
            }
            let size = extra.values().sum::<u64>();
            if used.saturating_add(size) > budget {
                return false;
            }
            used += size;
            seen.extend(extra.into_keys());
            *count += 1;
            true
        });
    }

    pub fn capture(&mut self, path: &Path, file: File) -> Result<()> {
        if self.catalog.limit == 0 {
            return Ok(());
        }
        let mut zip = ZipArchive::new(BufReader::new(file)).map_err(err)?;
        let manifest: Value =
            serde_json::from_reader(BufReader::new(zip.by_name("scene.json").map_err(err)?))
                .map_err(err)?;
        let count = manifest["elements"]
            .as_array()
            .ok_or("Missing cards.")?
            .len();
        if manifest["packageVersion"] != 1 {
            return Err("Unsupported board version.".into());
        }
        let mut record = Record {
            id: Uuid::new_v4().to_string(),
            board: key(path),
            time: SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map_err(err)?
                .as_millis() as u64,
            pinned: false,
            count,
            entries: vec![],
            chunks: vec![],
        };
        let budget = self.catalog.limit * GIB;
        let mut remaining = budget;
        let mut buffer = Vec::with_capacity(CHUNK);
        let mut created = Vec::new();
        let result = (|| -> Result<()> {
            for i in 0..zip.len() {
                let mut entry = zip.by_index(i).map_err(err)?;
                if !entry.is_file()
                    || entry.is_symlink()
                    || entry.compression() != CompressionMethod::Stored
                {
                    return Err("Unsupported version entry.".into());
                }
                let name = entry.name().to_owned();
                if name != "scene.json" {
                    board_bundle::asset_name(&name)?;
                }
                // Keep the manifest separate so note-only edits share all media chunks.
                if name == "scene.json" {
                    self.flush_chunk(&mut record, &mut buffer, &mut created)?;
                }
                let size = entry.size();
                remaining = remaining.checked_sub(size).ok_or(FULL)?;
                let mut bytes = 0;
                loop {
                    let take = (CHUNK - buffer.len()) as u64;
                    let n = (&mut entry)
                        .take(take)
                        .read_to_end(&mut buffer)
                        .map_err(err)?;
                    bytes += n as u64;
                    if buffer.len() == CHUNK {
                        self.flush_chunk(&mut record, &mut buffer, &mut created)?;
                    }
                    if n == 0 {
                        break;
                    }
                }
                if bytes != size {
                    return Err("An archived file is incomplete.".into());
                }
                record.entries.push((name, size));
            }
            self.flush_chunk(&mut record, &mut buffer, &mut created)?;
            let id = record.id.clone();
            self.catalog.records.insert(0, record);
            self.retain();
            if !self.catalog.records.iter().any(|r| r.id == id) {
                return Err(FULL.into());
            }
            Ok(())
        })();
        if let Err(e) = result {
            for path in created {
                let _ = fs::remove_file(path);
            }
            return Err(e);
        }
        self.persist()
    }

    fn flush_chunk(
        &self,
        r: &mut Record,
        buffer: &mut Vec<u8>,
        created: &mut Vec<PathBuf>,
    ) -> Result<()> {
        if buffer.is_empty() {
            return Ok(());
        }
        let hash = digest(buffer);
        let path = file_path(&self.root, &hash)?;
        if !path.try_exists().map_err(err)? {
            board_save::check_space(
                buffer.len() as u64 + 8 * 1024 * 1024,
                board_save::free_space(&self.root),
            )?;
            write_atomic(&self.root, &path, buffer)?;
            created.push(path);
        }
        r.chunks.push((hash, buffer.len() as u64));
        buffer.clear();
        Ok(())
    }

    pub fn info(&mut self, path: &Path, action: &str, payload: &Value) -> Result<Value> {
        let board = key(path);
        if action == "version-pin" {
            let r = self
                .catalog
                .records
                .iter_mut()
                .find(|r| r.board == board && r.id == payload["id"])
                .ok_or("This version is no longer available.")?;
            r.pinned = payload["pinned"].as_bool().ok_or("Expected pin state.")?;
            self.persist()?;
        }
        if action == "cache-limit" {
            let limit = payload["limit"]
                .as_u64()
                .filter(|n| BUDGETS.contains(n))
                .ok_or("Unknown cache limit.")?;
            let profile = self.root.parent().ok_or("Invalid profile.")?;
            write_atomic(
                profile,
                &profile.join("warm-cache-gib"),
                limit.to_string().as_bytes(),
            )?;
        }
        if action == "version-limit" {
            let limit = payload["limit"]
                .as_u64()
                .filter(|n| BUDGETS.contains(n))
                .ok_or("Unknown storage limit.")?;
            self.catalog.limit = limit;
            self.persist()?;
        }
        let list: Vec<_> = self
            .catalog
            .records
            .iter()
            .filter(|r| r.board == board)
            .map(|r| {
                json!({
                    "id":r.id,"time":r.time,"count":r.count,"pinned":r.pinned,"bytes":r.size()
                })
            })
            .collect();
        Ok(
            json!({"versions":list,"limit":self.catalog.limit,"used":self.blobs().values().sum::<u64>()}),
        )
    }

    // Restore into a private temporary directory. Never link working files to
    // the content store, even when a user edits the extracted media externally.
    pub fn restore(&self, path: &Path, id: &str, cache: &Path) -> Result<(Value, PathBuf)> {
        let r = self
            .catalog
            .records
            .iter()
            .find(|r| r.id == id && r.board == key(path))
            .ok_or("This version is no longer available.")?;
        board_save::check_space(r.size(), board_save::free_space(cache))?;
        let dir = tempfile::tempdir_in(cache).map_err(err)?;
        let mut chunks = r.chunks.iter();
        let mut reader = io::Cursor::new(Vec::new());
        let mut scene = None;
        for (name, len) in &r.entries {
            let target = if name == "scene.json" {
                dir.path().join(name)
            } else {
                dir.path().join(board_bundle::asset_name(name)?)
            };
            fs::create_dir_all(target.parent().ok_or("Invalid version path.")?).map_err(err)?;
            let mut dest = File::create_new(&target).map_err(err)?;
            let mut left = *len;
            while left > 0 {
                if reader.position() == reader.get_ref().len() as u64 {
                    let (hash, size) = chunks.next().ok_or("Incomplete version.")?;
                    let blob = file_path(&self.root, hash)?;
                    let m = fs::symlink_metadata(&blob).map_err(err)?;
                    if *size == 0
                        || *size > CHUNK as u64
                        || m.len() != *size
                        || !m.is_file()
                        || !media_session::regular(&m)
                    {
                        return Err("A version file is unavailable.".into());
                    }
                    let bytes = fs::read(blob).map_err(err)?;
                    if digest(&bytes) != *hash {
                        return Err("Version verification failed.".into());
                    }
                    reader = io::Cursor::new(bytes);
                }
                let n = io::copy(&mut (&mut reader).take(left), &mut dest).map_err(err)?;
                if n == 0 {
                    return Err("Incomplete version.".into());
                }
                left -= n;
            }
            drop(dest);
            if name == "scene.json" {
                scene = Some(
                    serde_json::from_reader::<_, Value>(BufReader::new(
                        File::open(&target).map_err(err)?,
                    ))
                    .map_err(err)?,
                );
            }
        }
        let data = scene.ok_or("Missing version manifest.")?;
        for item in data["elements"].as_array().ok_or("Missing cards.")? {
            if !board_bundle::external_reference(item) {
                board_bundle::asset_name(item["path"].as_str().ok_or("Invalid version path.")?)?;
            }
        }
        if chunks.next().is_some() || reader.position() != reader.get_ref().len() as u64 {
            return Err("Invalid version length.".into());
        }
        Ok((data, dir.keep()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restore_after_source_removal_with_dedup_pin_prune_and_hash_validation() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("test.frame");
        let asset = root.path().join("clip.mp4");
        let source = vec![17; CHUNK + 333];
        fs::write(&asset, &source).unwrap();
        let mut history = Versions::open(root.path()).unwrap();
        let mut first = String::new();
        for i in 0..13 {
            let data = json!({"elements":[{"type":"video","path":asset,"loopEnabled":true,
                "loopPairs":[[5,85]],"videoNotes":[{"time":0.75,"text":format!("Pose {i}")}]}]});
            board_bundle::save(&path, data, &HashSet::from([asset.clone()])).unwrap();
            history.capture(&path, File::open(&path).unwrap()).unwrap();
            if i == 0 {
                first = history.catalog.records[0].id.clone();
                history
                    .info(&path, "version-pin", &json!({"id":first,"pinned":true}))
                    .unwrap();
            }
        }
        assert_eq!(history.catalog.records.len(), KEEP + 1);
        assert_eq!(history.blobs().len(), KEEP + 3);
        drop(history);
        fs::remove_file(&asset).unwrap();
        let history = Versions::open(root.path()).unwrap();
        assert!(history.restore(&asset, &first, root.path()).is_err());
        let (data, folder) = history.restore(&path, &first, root.path()).unwrap();
        let clip = &data["elements"][0];
        assert_eq!(clip["videoNotes"][0]["text"], "Pose 0");
        assert_eq!(clip["loopPairs"], json!([[5, 85]]));
        assert_eq!(
            fs::read(folder.join(clip["path"].as_str().unwrap())).unwrap(),
            source
        );
        let blob = file_path(&history.root, &history.catalog.records[0].chunks[0].0).unwrap();
        fs::write(blob, vec![0; CHUNK]).unwrap();
        assert!(history.restore(&path, &first, root.path()).is_err());
    }

    #[test]
    fn overwrite_captures_old_board_and_disabling_history_keeps_existing_versions() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("test.frame");
        let board = |text| json!({"elements":[{"type":"text","path":text}]});
        board_bundle::save(&path, board("old"), &HashSet::new()).unwrap();
        let before = board_save::revision(&path).unwrap();
        board_save::save(
            root.path(),
            &path,
            before.as_deref(),
            board("new"),
            &HashSet::new(),
        )
        .unwrap();
        let mut history = Versions::open(root.path()).unwrap();
        let info = history
            .info(&path, "version-limit", &json!({"limit":0}))
            .unwrap();
        history.capture(&path, File::open(&path).unwrap()).unwrap();
        assert_eq!(history.catalog.records.len(), 1);
        let id = info["versions"][0]["id"].as_str().unwrap();
        assert_eq!(
            history.restore(&path, id, root.path()).unwrap().0["elements"][0]["path"],
            "old"
        );
        assert_eq!(
            board_bundle::manifest(&path).unwrap().0["elements"][0]["path"],
            "new"
        );
    }
}
