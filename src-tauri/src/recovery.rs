use crate::{board_bundle, err};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, OpenOptions},
    io::{self, BufReader},
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::UNIX_EPOCH,
};
use tempfile::{Builder, NamedTempFile};
use uuid::Uuid;

const SNAPSHOT: &str = "snapshot.json";
const OWNER: &str = "owner.lock";

#[derive(PartialEq)]
struct SourceFile {
    path: PathBuf,
    name: String,
    bytes: u64,
    revision: String,
}

struct Retained {
    directory: Uuid,
    name: String,
    files: Vec<SourceFile>,
}

pub struct Recovery {
    root: PathBuf,
    current: PathBuf,
    _owner: File,
    retained: Mutex<HashMap<PathBuf, Retained>>,
    closed: AtomicBool,
}

fn remove_tree(parent: &Path, path: &Path) -> Result<(), String> {
    if !path.exists() {
        return Ok(());
    }
    let parent = parent.canonicalize().map_err(err)?;
    let resolved = path.canonicalize().map_err(err)?;
    if resolved.parent() != Some(parent.as_path()) || resolved.file_name() != path.file_name() {
        return Err("Invalid recovery directory.".into());
    }
    fs::remove_dir_all(resolved).map_err(err)
}

fn layout(path: &Path) -> Result<Vec<SourceFile>, String> {
    board_bundle::media_layout(path)?
        .into_iter()
        .map(|(path, name)| {
            let file = File::open(&path).map_err(err)?;
            let (revision, bytes) = crate::board_save::file_revision(&file)?;
            Ok(SourceFile {
                path,
                name,
                bytes,
                revision,
            })
        })
        .collect()
}

fn copy_file(source: &Path, target: &Path, bytes: u64) -> Result<(), String> {
    fs::create_dir_all(target.parent().ok_or("Invalid recovery file.")?).map_err(err)?;
    let mut source = File::open(source).map_err(err)?;
    let mut dest = File::create_new(target).map_err(err)?;
    if io::copy(&mut source, &mut dest).map_err(err)? != bytes {
        return Err("A media file changed while creating recovery data.".into());
    }
    dest.sync_all().map_err(err)
}

fn copy_assets(source: &Path, target: &Path) -> Result<(), String> {
    if !fs::symlink_metadata(source)
        .map_err(err)?
        .file_type()
        .is_dir()
        || source.canonicalize().map_err(err)? != source
    {
        return Err("Invalid retained media directory.".into());
    }
    for entry in fs::read_dir(source).map_err(err)? {
        let entry = entry.map_err(err)?;
        let kind = entry.file_type().map_err(err)?;
        let dest = target.join(entry.file_name());
        if kind.is_dir() {
            copy_assets(&entry.path(), &dest)?;
        } else if kind.is_file() {
            copy_file(&entry.path(), &dest, entry.metadata().map_err(err)?.len())?;
        } else {
            return Err("Invalid retained media.".into());
        }
    }
    Ok(())
}

fn manifest(directory: &Path) -> Result<Value, String> {
    let input = File::open(directory.join(SNAPSHOT)).map_err(err)?;
    serde_json::from_reader(BufReader::new(input)).map_err(err)
}

impl Recovery {
    pub fn new(profile: &Path) -> Result<Self, String> {
        let root = profile.join("recovery");
        fs::create_dir_all(&root).map_err(err)?;
        let root = root.canonicalize().map_err(err)?;
        let current = root.join(Uuid::new_v4().to_string());
        fs::create_dir(&current).map_err(err)?;
        let owner = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(current.join(OWNER))
            .map_err(err)?;
        owner.lock().map_err(err)?;
        Ok(Self {
            root,
            current,
            _owner: owner,
            retained: Mutex::default(),
            closed: AtomicBool::new(false),
        })
    }

    pub fn write(
        &self,
        mut data: Value,
        title: &str,
        allowed: &HashSet<PathBuf>,
    ) -> Result<(), String> {
        let mut cache = self.retained.lock().map_err(err)?;
        if self.closed.load(Ordering::Relaxed) {
            return Ok(());
        }
        let elements = data
            .get_mut("elements")
            .and_then(Value::as_array_mut)
            .ok_or("Invalid board.")?;
        let mut used = HashSet::new();
        // Do not advance the retained-media cache before the manifest commits.
        // A failed write must leave subsequent retries on the last good draft.
        let mut pending = HashMap::new();
        let mut paths = HashMap::<PathBuf, Option<String>>::new();
        for element in elements {
            if board_bundle::external_reference(element) {
                continue;
            }
            let source = PathBuf::from(element["path"].as_str().ok_or("Invalid media path.")?);
            let retained = if let Some(existing) = paths.get(&source) {
                existing.clone()
            } else {
                if allowed.contains(&source) {
                    if let Ok(files) = layout(&source) {
                        if !cache.get(&source).is_some_and(|asset| asset.files == files) {
                            let id = Uuid::new_v4();
                            let prefix = format!("assets/{id}");
                            for file in &files {
                                let name =
                                    board_bundle::asset_name(&format!("{prefix}/{}", file.name))?;
                                copy_file(&file.path, &self.current.join(name), file.bytes)?;
                            }
                            if layout(&source)? != files {
                                return Err(
                                    "Media changed while creating recovery data. Try again.".into(),
                                );
                            }
                            let name =
                                format!("{prefix}/{}", files.first().ok_or("Missing media.")?.name);
                            pending.insert(
                                source.clone(),
                                Retained {
                                    directory: id,
                                    name,
                                    files,
                                },
                            );
                        }
                    }
                }
                let result = pending
                    .get(&source)
                    .or_else(|| cache.get(&source))
                    .map(|asset| asset.name.clone());
                paths.insert(source.clone(), result.clone());
                result
            };
            if let Some(retained) = retained {
                element["path"] = json!(retained);
                used.insert(source);
            }
        }
        let mut temp = NamedTempFile::new_in(&self.current).map_err(err)?;
        serde_json::to_writer(
            &mut temp,
            &json!({"title": title.chars().take(100).collect::<String>(), "scene":data}),
        )
        .map_err(err)?;
        temp.as_file().sync_all().map_err(err)?;
        temp.persist(self.current.join(SNAPSHOT)).map_err(err)?;
        cache.extend(pending);
        cache.retain(|source, _| used.contains(source));
        let live: HashSet<_> = cache
            .values()
            .map(|asset| asset.directory.to_string())
            .collect();
        let assets = self.current.join("assets");
        if let Ok(children) = fs::read_dir(&assets) {
            for child in children.flatten() {
                if !live.contains(&child.file_name().to_string_lossy().into_owned()) {
                    let _ = remove_tree(&assets, &child.path());
                }
            }
        }
        Ok(())
    }

    pub fn clear(&self) -> Result<(), String> {
        let mut cache = self.retained.lock().map_err(err)?;
        match fs::remove_file(self.current.join(SNAPSHOT)) {
            Ok(()) => (),
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => return Err(err(error)),
        }
        cache.clear();
        remove_tree(&self.current, &self.current.join("assets"))
    }

    pub fn close(&self) -> Result<(), String> {
        self.closed.store(true, Ordering::Relaxed);
        self.clear()
    }

    fn closed_session(&self, id: Uuid) -> Result<(PathBuf, File), String> {
        let path = self.root.join(id.to_string());
        if path == self.current || path.canonicalize().map_err(err)? != path {
            return Err("This recovery belongs to an active or invalid session.".into());
        }
        let lock = OpenOptions::new()
            .read(true)
            .write(true)
            .open(path.join(OWNER))
            .map_err(err)?;
        lock.try_lock()
            .map_err(|_| "This recovery belongs to an active session.".to_owned())?;
        Ok((path, lock))
    }

    pub fn list(&self) -> Result<Vec<Value>, String> {
        let mut drafts = Vec::new();
        for child in fs::read_dir(&self.root).map_err(err)?.flatten() {
            let Ok(id) = Uuid::parse_str(&child.file_name().to_string_lossy()) else {
                continue;
            };
            let Ok((folder, lock)) = self.closed_session(id) else {
                continue;
            };
            if !folder.join(SNAPSHOT).is_file() {
                drop(lock);
                let _ = remove_tree(&self.root, &folder);
                continue;
            }
            let Ok(data) = manifest(&folder) else {
                continue;
            };
            let modified = fs::metadata(folder.join(SNAPSHOT))
                .and_then(|m| m.modified())
                .ok()
                .and_then(|date| date.duration_since(UNIX_EPOCH).ok())
                .map(|date| date.as_millis() as u64)
                .unwrap_or(0);
            drafts.push(
                json!({ "id": id.to_string(), "title": data["title"], "modified": modified,
                "references": data["scene"]["elements"].as_array().map_or(0, Vec::len) }),
            );
        }
        drafts.sort_by_key(|entry| std::cmp::Reverse(entry["modified"].as_u64()));
        Ok(drafts)
    }

    pub fn restore(&self, id: Uuid, workspace: &Path) -> Result<(Value, PathBuf), String> {
        let (source, _lock) = self.closed_session(id)?;
        let mut snapshot = manifest(&source)?;
        let data = snapshot["scene"].take();
        let output = Builder::new()
            .prefix("recovered-")
            .tempdir_in(workspace)
            .map_err(err)?;
        let mut copied = HashSet::new();
        for element in data["elements"]
            .as_array()
            .ok_or("Invalid recovery board.")?
        {
            if board_bundle::external_reference(element) {
                continue;
            }
            let path = element["path"]
                .as_str()
                .ok_or("Invalid recovery reference.")?;
            if !path.starts_with("assets/") {
                continue;
            }
            let rel = board_bundle::asset_name(path)?;
            let id = rel.components().nth(1).ok_or("Invalid retained asset.")?;
            let relative = Path::new("assets").join(id);
            if copied.insert(relative.clone()) {
                copy_assets(&source.join(&relative), &output.path().join(relative))?;
            }
        }
        Ok((data, output.keep()))
    }

    pub fn discard(&self, id: Uuid) -> Result<(), String> {
        let (folder, lock) = self.closed_session(id)?;
        fs::remove_file(folder.join(SNAPSHOT)).map_err(err)?;
        drop(lock);
        remove_tree(&self.root, &folder)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replaced_media_with_same_length_and_timestamp_refreshes_recovery() {
        let root = tempfile::tempdir().unwrap();
        let clip = root.path().join("clip.mp4");
        fs::write(&clip, b"first").unwrap();
        let timestamp = clip.metadata().unwrap().modified().unwrap();
        let allowed = HashSet::from([clip.clone()]);
        let board = json!({"elements":[{"type":"video","path":clip}]});
        let writer = Recovery::new(root.path()).unwrap();
        writer.write(board.clone(), "Draft", &allowed).unwrap();
        fs::rename(&clip, root.path().join("original.mp4")).unwrap();
        fs::write(&clip, b"other").unwrap();
        File::options()
            .write(true)
            .open(&clip)
            .unwrap()
            .set_modified(timestamp)
            .unwrap();
        assert_eq!(timestamp, clip.metadata().unwrap().modified().unwrap());
        writer.write(board, "Updated", &allowed).unwrap();
        drop(writer);
        fs::remove_file(&clip).unwrap();
        let reader = Recovery::new(root.path()).unwrap();
        let drafts = reader.list().unwrap();
        let id = Uuid::parse_str(drafts[0]["id"].as_str().unwrap()).unwrap();
        let (restored, dir) = reader.restore(id, root.path()).unwrap();
        assert_eq!(
            fs::read(dir.join(restored["elements"][0]["path"].as_str().unwrap())).unwrap(),
            b"other"
        );
    }

    #[test]
    fn failed_media_write_preserves_last_good_draft_and_allows_retry() {
        let profile = tempfile::tempdir().unwrap();
        let workspace = tempfile::tempdir().unwrap();
        let writer = Recovery::new(profile.path()).unwrap();
        let original = json!({"elements": [{"type":"text", "path":"Before"}]});
        let clip = workspace.path().join("clip.mp4");
        fs::write(&clip, b"media").unwrap();
        let allowed = HashSet::from([clip.clone()]);
        writer.write(original.clone(), "Draft", &allowed).unwrap();
        // A file at the expected directory makes the asset copy fail even as admin.
        let obstacle = writer.current.join("assets");
        fs::write(&obstacle, b"blocked").unwrap();
        let edited = json!({"elements":[{"type":"video","path":clip}]});
        assert!(writer.write(edited.clone(), "Edited", &allowed).is_err());
        assert_eq!(manifest(&writer.current).unwrap()["scene"], original);
        fs::remove_file(&obstacle).unwrap();
        writer.write(edited, "Edited", &allowed).unwrap();
        let saved = manifest(&writer.current).unwrap();
        assert_eq!(saved["title"], "Edited");
        let asset = saved["scene"]["elements"][0]["path"].as_str().unwrap();
        assert_eq!(fs::read(writer.current.join(asset)).unwrap(), b"media");
    }

    #[test]
    fn concurrent_save_and_recovery_keep_media_after_a_board_switch() {
        use crate::package_cache::{Allowed, PackageCache};

        let profile = tempfile::tempdir().unwrap();
        let workspace = tempfile::tempdir().unwrap();
        let root = workspace.path();
        let writer = Recovery::new(profile.path()).unwrap();
        let cache = PackageCache::default();
        let allowed = Allowed::default();
        let original = root.join("source.frame");
        let target = root.join("copy.frame");
        let next = root.join("next.frame");
        let clip = root.join("local.mp4");
        let bytes = vec![42; 1024 * 1024];
        fs::write(&clip, &bytes).unwrap();
        let scene = json!({"elements": [{"type":"video","path":clip}]});
        board_bundle::save(&original, scene, &HashSet::from([clip])).unwrap();
        let (mut data, handle) = cache.open(&original, root, allowed.clone()).unwrap();
        let (lease, folder) = handle.unwrap();
        let path = folder.join(data["elements"][0]["path"].as_str().unwrap());
        data["elements"][0]["path"] = json!(path);
        allowed.lock().unwrap().insert(path.clone());

        // Hold the same guards as the IPC handlers. Switch boards before either
        // worker starts I/O to guarantee the old warm entry has been evicted.
        let saving = cache.borrow_active().unwrap();
        let backing_up = cache.borrow_active().unwrap();
        cache.release(lease).unwrap();
        fs::write(&next, br#"{"elements":[]}"#).unwrap();
        cache.open(&next, root, allowed.clone()).unwrap();
        let approved = allowed.lock().unwrap().clone();
        std::thread::scope(|scope| {
            let task = scope.spawn(|| {
                board_bundle::save(&target, data.clone(), &approved).unwrap();
                drop(saving);
            });
            writer.write(data.clone(), "Draft", &approved).unwrap();
            drop(backing_up);
            task.join().unwrap();
        });
        assert!(!folder.exists());
        let saved = manifest(&writer.current).unwrap();
        let asset = saved["scene"]["elements"][0]["path"].as_str().unwrap();
        assert_eq!(fs::read(writer.current.join(asset)).unwrap(), bytes);
        let (board, copy) = board_bundle::open(&target, root).unwrap();
        let media = copy
            .unwrap()
            .join(board["elements"][0]["path"].as_str().unwrap());
        assert_eq!(fs::read(media).unwrap(), bytes);
    }

    #[test]
    fn snapshots_reuse_assets_and_restore_after_the_original_disappears() {
        let profile = tempfile::tempdir().unwrap();
        let workspace = tempfile::tempdir().unwrap();
        let clip = workspace.path().join("reference.webm");
        fs::write(&clip, b"original video").unwrap();
        let writer = Recovery::new(profile.path()).unwrap();
        let observer = Recovery::new(profile.path()).unwrap();
        let id = Uuid::parse_str(&writer.current.file_name().unwrap().to_string_lossy()).unwrap();
        let allowed = HashSet::from([clip.clone()]);
        let mut scene = json!({"elements": [
            {"type":"video", "path":clip},
            {"type":"video", "path":clip},
            {"type":"website", "path":"https://example.com"},
            {"type":"text", "path":"Before"}
        ]});
        writer.write(scene.clone(), "Draft", &allowed).unwrap();
        assert!(observer.list().unwrap().is_empty());
        assert!(observer.restore(id, workspace.path()).is_err());
        let first = manifest(&writer.current).unwrap();
        scene["elements"][3]["path"] = "After".into();
        writer.write(scene, "Draft", &allowed).unwrap();
        let second = manifest(&writer.current).unwrap();
        assert_eq!(
            first["scene"]["elements"][0]["path"],
            second["scene"]["elements"][0]["path"]
        );
        assert_eq!(
            fs::read_dir(writer.current.join("assets")).unwrap().count(),
            1
        );
        drop(writer);
        fs::remove_file(&clip).unwrap();
        assert_eq!(observer.list().unwrap()[0]["id"], id.to_string());
        let (scene, folder) = observer.restore(id, workspace.path()).unwrap();
        assert_eq!(scene["elements"][3]["path"], "After");
        assert_eq!(scene["elements"][0]["path"], scene["elements"][1]["path"]);
        assert_eq!(
            fs::read(folder.join(scene["elements"][0]["path"].as_str().unwrap())).unwrap(),
            b"original video"
        );
        observer.discard(id).unwrap();
        assert!(observer.list().unwrap().is_empty());
    }

    #[test]
    fn direct_save_health_deduplicates_media_and_reports_unavailable_sources() {
        let folder = tempfile::tempdir().unwrap();
        let clip = folder.path().join("clip.mp4");
        let missing = folder.path().join("missing.png");
        fs::write(&clip, b"12345").unwrap();
        let report = board_bundle::health(
            &json!({"elements": [
                {"type":"video", "path":clip}, {"type":"video", "path":clip},
                {"type":"image", "path":missing}, {"type":"website", "path":"https://example.com"}
            ]}),
            &HashSet::from([clip]),
        )
        .unwrap();
        assert_eq!(report["estimatedBytes"], 5);
        assert_eq!(report["local"].as_array().unwrap().len(), 1);
        assert_eq!(report["missing"].as_array().unwrap().len(), 1);
        assert_eq!(report["online"][0], "https://example.com");
    }

    #[test]
    fn listing_prunes_empty_closed_sessions_and_preserves_live_sessions() {
        let profile = tempfile::tempdir().unwrap();
        let orphan = Recovery::new(profile.path()).unwrap();
        let abandoned = orphan.current.clone();
        drop(orphan);
        let observer = Recovery::new(profile.path()).unwrap();
        let other = Recovery::new(profile.path()).unwrap();
        assert!(observer.list().unwrap().is_empty());
        assert!(!abandoned.exists());
        assert!(other.current.is_dir());
    }
}
