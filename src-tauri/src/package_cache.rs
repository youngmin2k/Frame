//! Package extractions belong to open canvases, pending I/O and explicit exports.
//! Only the last extraction remains warm after a board is closed. All directories
//! are private TempDirs under this process's media root, never source paths.
use crate::{board_bundle, err};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use uuid::Uuid;

pub type Allowed = Arc<Mutex<HashSet<PathBuf>>>;

pub struct Package {
    source: PathBuf,
    files: Arc<board_bundle::Extracted>,
    allowed: Allowed,
}

impl Package {
    fn path(&self) -> &Path {
        self.files.path()
    }
}

impl Drop for Package {
    fn drop(&mut self) {
        if let Ok(mut allowed) = self.allowed.lock() {
            allowed.retain(|path| !path.starts_with(self.path()));
        }
    }
}

#[derive(Default)]
struct Entries {
    warm: Option<Arc<Package>>,
    // None uses the default budget. Live leases and exports are never evicted.
    warm_limit: Option<u64>,
    leases: HashMap<Uuid, Arc<Package>>,
    // The system clipboard, another Frame window, or an external editor may
    // still be using exported paths even after the clipboard changes.
    exports: HashMap<PathBuf, Arc<Package>>,
}

#[derive(Default)]
pub struct PackageCache {
    openings: Mutex<()>,
    entries: Mutex<Entries>,
}

impl PackageCache {
    pub fn set_warm_limit(&self, bytes: u64) -> Result<(), String> {
        let mut entries = self.entries.lock().map_err(err)?;
        entries.warm_limit = Some(bytes);
        let discard = entries.warm.as_ref().is_some_and(|p|
            !std::fs::metadata(&p.source).is_ok_and(|m| m.len() <= bytes));
        let previous = if discard { entries.warm.take() } else { None };
        drop(entries);
        drop(previous);
        Ok(())
    }

    // Leases, ongoing IPC calls and exports keep their own Arc alive.
    pub fn clear_warm(&self) -> Result<(), String> {
        let warm = self.entries.lock().map_err(err)?.warm.take();
        drop(warm);
        Ok(())
    }

    #[cfg(test)]
    pub(crate) fn open(
        &self,
        path: &Path,
        root: &Path,
        allowed: Allowed,
    ) -> Result<(Value, Option<(Uuid, PathBuf)>), String> {
        self.open_with_preview(path, root, allowed, None)
    }

    // Serialize extraction only. Other commands can take I/O guards immediately
    // while another board is opening on a blocking worker.
    pub fn open_with_preview(
        &self,
        path: &Path,
        root: &Path,
        allowed: Allowed,
        preview: Option<crate::board_preview::Preview>,
    ) -> Result<(Value, Option<(Uuid, PathBuf)>), String> {
        let _opening = self.openings.lock().map_err(err)?;
        let prior = {
            let entries = self.entries.lock().map_err(err)?;
            entries
                .warm
                .iter()
                .chain(entries.leases.values())
                .chain(entries.exports.values())
                .find(|package| package.source == path)
                .cloned()
        };
        let (data, extracted) =
            board_bundle::open_reusing(path, root, None, prior.as_ref().map(|p| &p.files), preview)?;
        let package = extracted.map(|files| {
            prior
                .filter(|p| Arc::ptr_eq(&p.files, &files))
                .unwrap_or_else(|| {
                    Arc::new(Package {
                        source: path.to_owned(),
                        files,
                        allowed,
                    })
                })
        });
        let mut entries = self.entries.lock().map_err(err)?;
        let keep = std::fs::metadata(path)
            .is_ok_and(|m| m.len() <= entries.warm_limit.unwrap_or(2 << 30));
        let previous = std::mem::replace(&mut entries.warm, package.clone().filter(|_| keep));
        let handle = package.map(|p| {
            let id = Uuid::new_v4();
            let directory = p.path().to_owned();
            entries.leases.insert(id, p);
            (id, directory)
        });
        drop(entries);
        drop(previous);
        Ok((data, handle))
    }

    pub fn release(&self, id: Uuid) -> Result<(), String> {
        let package = self.entries.lock().map_err(err)?.leases.remove(&id);
        drop(package);
        Ok(())
    }

    pub fn owns(&self, directory: &Path) -> bool {
        self.entries
            .lock()
            .is_ok_and(|e| e.leases.values().any(|p| p.path() == directory))
    }

    // An IPC call can outlive the canvas it started on. Borrow before its first
    // await, including while save dialogs are pending. Exports already stay alive.
    pub fn borrow_active(&self) -> Result<Vec<Arc<Package>>, String> {
        let e = self.entries.lock().map_err(err)?;
        Ok(e.leases.values().chain(e.warm.iter()).cloned().collect())
    }

    pub fn pin(&self, path: &Path) {
        if let Ok(mut e) = self.entries.lock() {
            let package = e
                .leases
                .values()
                .chain(e.warm.iter())
                .find(|p| path.starts_with(p.path()))
                .cloned();
            if let Some(package) = package {
                e.exports.insert(package.path().to_owned(), package);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{fs, io::Write};
    use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

    const ASSET: &str = "assets/id/example.png";

    fn write_board(path: &Path, name: &str, bytes: &[u8]) {
        let mut zip = ZipWriter::new(fs::File::create(path).unwrap());
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        zip.start_file(ASSET, options).unwrap();
        zip.write_all(bytes).unwrap();
        zip.start_file("scene.json", options).unwrap();
        let scene = json!({"packageVersion":1,"elements":[{"type":"image","path":name}]});
        serde_json::to_writer(&mut zip, &scene).unwrap();
        zip.finish().unwrap();
    }

    #[test]
    fn disabling_cache_releases_only_idle_media() {
        let work = tempfile::tempdir().unwrap();
        let source = work.path().join("warm.frame");
        write_board(&source, ASSET, b"active");
        let cache = PackageCache::default();
        let open = || cache.open(&source, work.path(), Allowed::default()).unwrap().1.unwrap();
        let (lease, folder) = open();
        let guard = cache.borrow_active().unwrap();
        cache.set_warm_limit(0).unwrap();
        cache.clear_warm().unwrap();
        assert!(folder.exists());
        cache.release(lease).unwrap();
        assert!(folder.exists());
        drop(guard);
        assert!(!folder.exists());
        let (lease, folder) = open();
        cache.release(lease).unwrap();
        assert!(!folder.exists());
    }

    #[test]
    fn repeated_open_reuses_only_matching_bytes_and_validates_every_manifest() {
        let work = tempfile::tempdir().unwrap();
        let root = work.path();
        let source = root.join("sample.frame");
        let cache = PackageCache::default();
        let open = || {
            cache
                .open(&source, root, Allowed::default())
                .unwrap()
                .1
                .unwrap()
        };
        write_board(&source, ASSET, b"old");
        let (lease, first) = open();
        cache.release(lease).unwrap();
        for _ in 0..20 {
            let (id, directory) = open();
            assert_eq!(directory, first);
            cache.release(id).unwrap();
        }
        assert_eq!(fs::read_dir(root).unwrap().count(), 2);
        let (lease, _) = open();
        write_board(&source, "assets/id/../../private", b"old");
        assert!(cache.open(&source, root, Allowed::default()).is_err());
        write_board(&source, ASSET, b"new");
        let (second_id, second) = open();
        assert_ne!(first, second);
        assert_eq!(fs::read(first.join(ASSET)).unwrap(), b"old");
        assert_eq!(fs::read(second.join(ASSET)).unwrap(), b"new");
        cache.release(lease).unwrap();
        assert!(!first.exists());
        fs::write(second.join(ASSET), b"bad").unwrap();
        let (_, third) = open();
        assert_ne!(second, third);
        assert_eq!(fs::read(third.join(ASSET)).unwrap(), b"new");
        assert_eq!(fs::read(second.join(ASSET)).unwrap(), b"bad");
        cache.release(second_id).unwrap();
        assert!(!second.exists());
    }

    #[test]
    fn different_boards_prune_old_paths_but_keep_exports_library_and_inflight_work() {
        let work = tempfile::tempdir().unwrap();
        let root = work.path();
        let cache = PackageCache::default();
        let allowed = Allowed::default();
        let open = |name: &str| {
            let source = root.join(name);
            write_board(&source, ASSET, name.as_bytes());
            let (id, directory) = cache
                .open(&source, root, allowed.clone())
                .unwrap()
                .1
                .unwrap();
            allowed.lock().unwrap().insert(directory.join(ASSET));
            (id, directory)
        };
        let (lease, first) = open("one.frame");
        let inflight = cache.borrow_active().unwrap();
        let (second_lease, second) = open("two.frame");
        cache.release(lease).unwrap();
        cache.release(lease).unwrap();
        assert!(first.join(ASSET).is_file());
        let scene = json!({"elements":[{"type":"image","path":first.join(ASSET)}]});
        let copy = root.join("copy.frame");
        board_bundle::save(&copy, scene, &allowed.lock().unwrap()).unwrap();
        let (data, library) = board_bundle::open_items(&copy, root, Some(0)).unwrap();
        let library_path = library
            .unwrap()
            .join(data["elements"][0]["path"].as_str().unwrap());
        drop(inflight);
        assert!(!first.exists());
        assert!(!allowed.lock().unwrap().contains(&first.join(ASSET)));
        assert!(allowed.lock().unwrap().contains(&second.join(ASSET)));
        cache.pin(&second.join(ASSET));
        cache.release(second_lease).unwrap();
        for i in 0..20 {
            let (id, _) = open(&format!("{i}.frame"));
            cache.release(id).unwrap();
        }
        assert_eq!(fs::read(second.join(ASSET)).unwrap(), b"two.frame");
        assert_eq!(fs::read(library_path).unwrap(), b"one.frame");
        assert_eq!(allowed.lock().unwrap().len(), 2);
        assert_eq!(
            fs::read_dir(root)
                .unwrap()
                .flatten()
                .filter(|e| e.path().is_dir())
                .count(),
            3
        );
        drop(cache);
        assert!(!second.exists());
        assert!(root.join("one.frame").exists());
        assert!(root.join("two.frame").exists());
    }

    #[test]
    fn concurrent_opens_are_independently_leased() {
        let work = tempfile::tempdir().unwrap();
        let root = work.path();
        let source = root.join("one.frame");
        let cache = PackageCache::default();
        write_board(&source, ASSET, b"concurrent");
        let open = || {
            cache
                .open(&source, root, Allowed::default())
                .unwrap()
                .1
                .unwrap()
        };
        let ((a, first), (b, second)) = std::thread::scope(|s| {
            let thread = s.spawn(open);
            let current = open();
            (thread.join().unwrap(), current)
        });
        assert_eq!(first, second);
        assert_ne!(a, b);
        let next = root.join("next.frame");
        write_board(&next, ASSET, b"other");
        cache.open(&next, root, Allowed::default()).unwrap();
        cache.release(a).unwrap();
        assert!(first.join(ASSET).is_file());
        cache.release(b).unwrap();
        assert!(!first.exists());
    }
}
