//! TempDir handles normal shutdown. A crashed Windows session can leave its
//! media behind. Reclaim only marked, unlocked and expired Frame directories.
use std::{fs, io, path::Path};
use tempfile::{Builder, TempDir};

pub fn regular(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    if std::os::windows::fs::MetadataExt::file_attributes(meta) & 0x400 != 0 {
        return false;
    }
    meta.is_file() || meta.is_dir()
}

pub struct MediaSession {
    // Release owner lock before the directory is removed, including on Windows.
    _owner: Option<fs::File>,
    directory: TempDir,
}

pub fn clean_idle(cache: &Path) {
    #[cfg(windows)]
    if let Some(root) = cache.parent() {
        managed::prune(root, std::time::Duration::ZERO);
    }
}

impl MediaSession {
    pub fn new() -> io::Result<Self> {
        #[cfg(windows)]
        if let Ok(session) = managed::create(&std::env::temp_dir()) {
            if let Some(parent) = session.directory.path().parent() {
                let root = parent.to_path_buf();
                let _ = std::thread::Builder::new()
                    .name("frame-cache-cleanup".into())
                    .spawn(move || {
                        managed::prune(&root, std::time::Duration::from_secs(7 * 86400))
                    });
            }
            return Ok(session);
        }
        // Shared system temp roots on other platforms or an inaccessible cache
        // should never prevent startup. Do not scan unmarked legacy sessions.
        Ok(Self {
            _owner: None,
            directory: Builder::new().prefix("frame-media-").tempdir()?,
        })
    }

    pub fn path(&self) -> &Path {
        self.directory.path()
    }
}

#[cfg(any(windows, test))]
mod managed {
    use super::*;
    use std::{
        io::{Read, Write},
        time::Duration,
    };

    const ROOT: &str = "FramePackageCache";
    const MARK: &str = ".owner";
    const PREFIX: &str = "frame-media-";
    const MAGIC: &str = "Frame media session v1";

    fn plain(path: &Path, directory: bool) -> bool {
        fs::symlink_metadata(path).is_ok_and(|m| regular(&m) && m.is_dir() == directory)
    }

    fn is_root(path: &Path) -> bool {
        let mark = path.join(MARK);
        path.file_name().is_some_and(|s| s == ROOT)
            && plain(path, true)
            && plain(&mark, false)
            && fs::metadata(&mark).is_ok_and(|m| m.len() == MAGIC.len() as u64)
            && fs::read(mark).is_ok_and(|s| s == MAGIC.as_bytes())
    }

    pub(super) fn create(base: &Path) -> io::Result<MediaSession> {
        let root = base.join(ROOT);
        if fs::create_dir(&root).is_ok() {
            fs::File::create_new(root.join(MARK))?.write_all(MAGIC.as_bytes())?;
        }
        if !is_root(&root) {
            return Err(io::Error::other("Unrecognized media cache directory."));
        }
        let directory = Builder::new()
            .prefix(PREFIX)
            .rand_bytes(16)
            .tempdir_in(root)?;
        let mut owner = fs::File::create_new(directory.path().join(MARK))?;
        owner.try_lock().map_err(io::Error::other)?;
        let name = directory.path().file_name().unwrap().to_string_lossy();
        write!(owner, "{MAGIC}/{name}")?;
        Ok(MediaSession {
            _owner: Some(owner),
            directory,
        })
    }

    fn regular_tree(path: &Path) -> io::Result<bool> {
        let mut pending = vec![path.to_owned()];
        while let Some(dir) = pending.pop() {
            for entry in fs::read_dir(dir)? {
                let path = entry?.path();
                let meta = fs::symlink_metadata(&path)?;
                if !regular(&meta) {
                    return Ok(false);
                }
                if meta.is_dir() {
                    pending.push(path);
                }
            }
        }
        Ok(true)
    }

    fn reclaim(root: &Path, directory: &Path, ttl: Duration) -> io::Result<()> {
        let Some(name) = directory.file_name().and_then(|s| s.to_str()) else {
            return Ok(());
        };
        let owner = directory.join(MARK);
        if !name.strip_prefix(PREFIX).is_some_and(|suffix| {
            suffix.len() == 16 && suffix.bytes().all(|b| b.is_ascii_alphanumeric())
        }) || !plain(directory, true)
            || !plain(&owner, false)
            || directory.canonicalize()? != root.canonicalize()?.join(name)
        {
            return Ok(());
        }
        let mut lock = fs::OpenOptions::new().read(true).write(true).open(owner)?;
        if !lock
            .metadata()?
            .modified()?
            .elapsed()
            .is_ok_and(|age| age >= ttl)
            || lock.try_lock().is_err()
        {
            return Ok(());
        }
        let mut token = String::new();
        (&mut lock).take(128).read_to_string(&mut token)?;
        if token == format!("{MAGIC}/{name}") && regular_tree(directory)? {
            fs::remove_dir_all(directory)?;
        }
        Ok(())
    }

    pub(super) fn prune(root: &Path, ttl: Duration) {
        if !is_root(root) {
            return;
        }
        if let Ok(entries) = fs::read_dir(root) {
            for entry in entries.flatten() {
                let _ = reclaim(root, &entry.path(), ttl);
            }
        }
    }

    #[test]
    fn reclaims_only_expired_marked_and_unlocked_sessions() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join(ROOT);
        let active = create(tmp.path()).unwrap();
        let stale = create(tmp.path()).unwrap();
        let folder = stale.directory.keep();
        fs::write(folder.join("test.png"), b"temporary").unwrap();
        drop(stale._owner);
        let unknown = root.join(format!("{PREFIX}abcdefghijklmnop"));
        fs::create_dir(&unknown).unwrap();
        fs::write(unknown.join(MARK), b"unrelated").unwrap();
        prune(&root, Duration::from_secs(86400));
        assert!(folder.exists());
        prune(&root, Duration::ZERO);
        assert!(!folder.exists());
        assert!(active.path().is_dir());
        assert!(unknown.join(MARK).is_file());
    }

    #[test]
    fn never_claims_existing_unmarked_cache_root() {
        let base = tempfile::tempdir().unwrap();
        let root = base.path().join(ROOT);
        fs::create_dir(&root).unwrap();
        fs::write(root.join("existing"), b"untouched").unwrap();
        assert!(create(base.path()).is_err());
        prune(&root, Duration::ZERO);
        assert!(!root.join(MARK).exists());
        assert_eq!(fs::read(root.join("existing")).unwrap(), b"untouched");
    }
}
