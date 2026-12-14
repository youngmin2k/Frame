//! Optimistic concurrency for .frame files. The revision travels with the
//! opened canvas, not a process-wide map (two views may start at different revisions).
use crate::{board_bundle, err};
use serde_json::Value;
use std::{
    collections::HashSet,
    fs::{self, File},
    io,
    path::{Path, PathBuf},
};

#[path = "board_save_staging.rs"]
mod staging;
pub(crate) use staging::StagedArchive;

#[path = "board_edit_revision.rs"]
mod edit_revision;
pub(crate) use edit_revision::{ExpectedRevision, opening_revision};

#[cfg(windows)]
fn file_info(
    file: &File,
) -> windows::core::Result<windows::Win32::Storage::FileSystem::BY_HANDLE_FILE_INFORMATION> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{BY_HANDLE_FILE_INFORMATION, GetFileInformationByHandle},
    };
    let mut info = BY_HANDLE_FILE_INFORMATION::default();
    unsafe { GetFileInformationByHandle(HANDLE(file.as_raw_handle()), &mut info) }?;
    Ok(info)
}

#[cfg(windows)]
fn identity(file: &File) -> Result<String, String> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{FILE_BASIC_INFO, FileBasicInfo, GetFileInformationByHandleEx},
    };
    let info = file_info(file).map_err(err)?;
    let handle = HANDLE(file.as_raw_handle());
    let mut basic = FILE_BASIC_INFO::default();
    // The file stays open for both calls. The index changes on atomic replacement,
    // even if an editor preserved the old size and modification time.
    unsafe {
        GetFileInformationByHandleEx(
            handle,
            FileBasicInfo,
            (&raw mut basic).cast(),
            size_of::<FILE_BASIC_INFO>() as u32,
        )
        .map_err(err)?;
    }
    Ok(format!(
        "{}:{}:{}:{}:{}",
        info.dwVolumeSerialNumber,
        info.nFileIndexHigh,
        info.nFileIndexLow,
        basic.CreationTime,
        basic.ChangeTime
    ))
}

#[cfg(not(windows))]
fn identity(file: &File) -> Result<String, String> {
    use std::os::unix::fs::MetadataExt;
    let m = file.metadata().map_err(err)?;
    Ok(format!(
        "{}:{}:{}:{}",
        m.dev(),
        m.ino(),
        m.ctime(),
        m.ctime_nsec()
    ))
}

pub fn revision(path: &Path) -> Result<Option<String>, String> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("Cannot check the board on disk: {e}")),
    };
    file_revision(&file).map(|(revision, _)| Some(revision))
}

pub(crate) fn file_revision(file: &File) -> Result<(String, u64), String> {
    let meta = file.metadata().map_err(err)?;
    let modified = meta.modified().map_err(err)?;
    let size = meta.len();
    Ok((format!("{}:{size}:{modified:?}", identity(file)?), size))
}

pub(crate) fn save_directory(target: &Path) -> Result<PathBuf, String> {
    let directory = target
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    fs::canonicalize(directory).map_err(|e| format!("Cannot access the board folder: {e}"))
}

pub fn check_space(required: u64, available: Option<u64>) -> Result<(), String> {
    if let Some(free) = available.filter(|free| *free < required) {
        return Err(format!(
            "Not enough free space for a safe save. Need about {} MiB, {} MiB available. Choose another drive.",
            required.div_ceil(1 << 20),
            free >> 20
        ));
    }
    Ok(())
}

#[cfg(windows)]
pub fn free_space(dir: &Path) -> Option<u64> {
    use windows::{Win32::Storage::FileSystem::GetDiskFreeSpaceExW, core::HSTRING};
    let mut available = 0;
    unsafe {
        GetDiskFreeSpaceExW(
            &HSTRING::from(dir.as_os_str()),
            Some(&mut available),
            None,
            None,
        )
        .ok()?;
    }
    Some(available)
}

#[cfg(not(windows))]
pub fn free_space(_: &Path) -> Option<u64> {
    None
}

pub enum Outcome {
    Saved(String, Option<String>),
    Conflict,
}

pub fn save(
    profile: &Path,
    target: &Path,
    expected: Option<&str>,
    data: Value,
    allowed: &HashSet<PathBuf>,
) -> Result<Outcome, String> {
    let mut expected = ExpectedRevision::new(expected);
    if !expected.check(target)? {
        return Ok(Outcome::Conflict);
    }
    let staged = board_bundle::stage(target, data, allowed, Some(profile))?;
    commit(profile, target, expected, staged)
}

// Only Prepare for sharing pays for a second read of same-size candidates.
// A share target must be new even when another process creates it during staging.
pub fn save_share(
    profile: &Path,
    target: &Path,
    mut data: Value,
    allowed: &HashSet<PathBuf>,
) -> Result<Outcome, String> {
    let checked = crate::sharing::coalesce(&mut data, allowed)?;
    let staged = board_bundle::stage(target, data, allowed, Some(profile))?;
    for (file, token) in checked {
        if revision(&file)?.as_ref() != Some(&token) {
            return Err("A source changed while preparing the copy. Try sharing again.".into());
        }
    }
    commit(profile, target, ExpectedRevision::new(None), staged)
}

fn commit(
    profile: &Path,
    target: &Path,
    mut expected: ExpectedRevision<'_>,
    mut staged: StagedArchive,
) -> Result<Outcome, String> {
    let checksum = if staged.path().parent().is_some_and(edit_revision::is_sync_folder) {
        Some(edit_revision::checksum(staged.as_file_mut()).map_err(err)?)
    } else {
        None
    };
    // Serialize only the final check and replace across Frame processes for
    // this user. A profile lock leaves no sidecar files next to shared boards.
    fs::create_dir_all(profile).map_err(err)?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(profile.join("board-commit.lock"))
        .map_err(err)?;
    lock.lock().map_err(err)?;
    let directory = save_directory(target)?;
    if staged.path().parent() != Some(directory.as_path()) {
        return Ok(Outcome::Conflict);
    }
    // Use the checked directory for replacement, even if a drive alias is
    // reassigned again while the history copy is being written.
    let target = &directory.join(target.file_name().ok_or("Invalid board path.")?);
    if !expected.check(target)? {
        return Ok(Outcome::Conflict);
    }
    let mut warning = None;
    let saved = if expected.is_new() {
        match staged.persist(target, false) {
            Ok(file) => file,
            Err(e) if e.kind() == io::ErrorKind::AlreadyExists => return Ok(Outcome::Conflict),
            Err(e) => return Err(err(e)),
        }
    } else {
        // Windows may deny replacement while the old file has an open handle.
        // Close the history reader before attempting the replacement.
        warning = crate::versions::Versions::open(profile)
            .and_then(|mut history| history.capture(target, File::open(target).map_err(err)?))
            .err();
        let Some(file) = replace_checked(&mut staged, target, &mut expected, checksum.is_some())?
        else {
            return Ok(Outcome::Conflict);
        };
        file
    };
    let current = edit_revision::token(file_revision(&saved)?.0, checksum.as_deref());
    drop(saved);
    let mut verification = ExpectedRevision::new(Some(&current));
    if !verification.check(target)? {
        return Err("Could not verify the saved board. Save a copy.".into());
    }
    Ok(Outcome::Saved(verification.confirmed_token().unwrap_or(current), warning))
}

fn replace_checked(
    staged: &mut StagedArchive,
    target: &Path,
    expected: &mut ExpectedRevision<'_>,
    _sync_folder: bool,
) -> Result<Option<File>, String> {
    #[cfg(windows)]
    let mut delays = [50, 100, 200, 400].into_iter();
    loop {
        // A sync client may deliver different bytes while releasing its handle.
        if !expected.check(target)? {
            return Ok(None);
        }
        match staged.persist(target, true) {
            Ok(file) => return Ok(Some(file)),
            Err(error) => {
                #[cfg(windows)]
                {
                    use windows::Win32::Foundation::{ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION};
                    // MoveFileExW can also report access denied for a handle that disallows deletion.
                    let code = error.raw_os_error().map(|code| code as u32);
                    if _sync_folder
                        && (code == Some(ERROR_SHARING_VIOLATION.0)
                            || code == Some(ERROR_ACCESS_DENIED.0))
                        && let Some(delay) = delays.next()
                    {
                        std::thread::sleep(std::time::Duration::from_millis(delay));
                        continue;
                    }
                }
                return Err(err(error));
            }
        }
    }
}

#[cfg(test)]
#[path = "board_save_process_tests.rs"]
mod process_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn board(label: &str) -> Value {
        json!({"elements":[{"type":"text","path":label}]})
    }

    #[test]
    #[cfg(windows)]
    fn sync_replacement_retries_a_shared_reader_and_checks_the_revision_again() {
        use std::{
            io::Write,
            os::windows::fs::OpenOptionsExt,
            thread::{self, sleep},
            time::Duration,
        };
        use windows::Win32::{
            Foundation::{ERROR_ACCESS_DENIED, ERROR_SHARING_VIOLATION},
            Storage::FileSystem::{FILE_SHARE_READ, FILE_SHARE_WRITE},
        };

        for external_edit in [false, true] {
            let root = tempfile::tempdir().unwrap();
            let path = root.path().join("board.frame");
            fs::write(&path, b"original bytes").unwrap();
            let metadata = revision(&path).unwrap().unwrap();
            let checksum = edit_revision::checksum(&mut File::open(&path).unwrap()).unwrap();
            let token = edit_revision::token(metadata, Some(&checksum));
            let mut expected = ExpectedRevision::new(Some(&token));
            let mut staged = StagedArchive::new(root.path(), None).unwrap();
            staged.as_file_mut().write_all(b"frame save").unwrap();
            let read = File::options()
                .read(true)
                .share_mode((FILE_SHARE_READ | FILE_SHARE_WRITE).0)
                .open(&path)
                .unwrap();
            let blocked = staged.persist(&path, true).unwrap_err();
            assert!([
                Some(ERROR_SHARING_VIOLATION.0 as i32),
                Some(ERROR_ACCESS_DENIED.0 as i32)
            ]
            .contains(&blocked.raw_os_error()));

            thread::scope(|scope| {
                let path = &path;
                scope.spawn(move || {
                    sleep(Duration::from_millis(120));
                    if external_edit {
                        fs::write(path, b"external save").unwrap();
                    }
                    drop(read);
                });
                let saved = replace_checked(&mut staged, path, &mut expected, true).unwrap();
                assert_eq!(saved.is_some(), !external_edit);
            });
            if external_edit {
                assert_eq!(fs::read(&path).unwrap(), b"external save");
            } else {
                assert_eq!(fs::read(&path).unwrap(), b"frame save");
            }
        }
    }

    #[test]
    #[cfg(windows)]
    fn read_only_and_exclusively_open_boards_keep_their_last_good_bytes() {
        use std::os::windows::fs::OpenOptionsExt;
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("board.frame");
        board_bundle::save(&path, board("protected"), &Default::default()).unwrap();
        let original = fs::read(&path).unwrap();
        let writable = path.metadata().unwrap().permissions();
        let mut locked = writable.clone();
        locked.set_readonly(true);
        fs::set_permissions(&path, locked).unwrap();
        let attempt = save(
            root.path(),
            &path,
            revision(&path).unwrap().as_deref(),
            board("update"),
            &Default::default(),
        );
        fs::set_permissions(&path, writable).unwrap();
        assert!(attempt.is_err());
        assert_eq!(fs::read(&path).unwrap(), original);
        let id = revision(&path).unwrap();
        let handle = File::options()
            .read(true)
            .share_mode(0)
            .open(&path)
            .unwrap();
        assert!(
            save(
                root.path(),
                &path,
                id.as_deref(),
                board("locked"),
                &Default::default()
            )
            .is_err()
        );
        drop(handle);
        assert_eq!(fs::read(&path).unwrap(), original);
    }

    #[test]
    fn simultaneous_saves_from_one_revision_have_exactly_one_winner() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("board.frame");
        board_bundle::save(&path, board("original"), &Default::default()).unwrap();
        let old = revision(&path).unwrap().unwrap();
        let pending = ["left", "right"]
            .map(|name| board_bundle::stage(&path, board(name), &Default::default(), Some(root.path())).unwrap());
        let outcomes = std::thread::scope(|s| {
            let threads = pending.map(|temp| {
                let args = (root.path(), &path, &old);
                s.spawn(move || commit(args.0, args.1, ExpectedRevision::new(Some(args.2)), temp).unwrap())
            });
            threads.map(|t| t.join().unwrap())
        });
        let winner = match outcomes {
            [Outcome::Saved(token, None), Outcome::Conflict] => ("left", token),
            [Outcome::Conflict, Outcome::Saved(token, None)] => ("right", token),
            _ => panic!("exactly one save should succeed"),
        };
        assert_eq!(
            board_bundle::manifest(&path).unwrap().0["elements"][0]["path"],
            winner.0
        );
        assert_eq!(revision(&path).unwrap().unwrap(), winner.1);
        assert!(matches!(
            save(
                root.path(),
                &path,
                Some(&winner.1),
                board("next"),
                &Default::default()
            )
            .unwrap(),
            Outcome::Saved(_, None)
        ));
    }

    #[test]
    fn detects_replaced_moved_and_new_targets_without_touching_them() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("art.frame");
        fs::write(&path, b"0000").unwrap();
        let old = revision(&path).unwrap().unwrap();
        let modified = fs::metadata(&path).unwrap().modified().unwrap();
        fs::rename(&path, root.path().join("moved.frame")).unwrap();
        let attempt = |expected| {
            save(
                root.path(),
                &path,
                expected,
                board("changed"),
                &Default::default(),
            )
            .unwrap()
        };
        assert!(matches!(attempt(Some(&old)), Outcome::Conflict));
        assert!(!path.exists());
        fs::write(&path, b"1111").unwrap();
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        assert!(matches!(attempt(Some(&old)), Outcome::Conflict));
        assert!(matches!(attempt(None), Outcome::Conflict));
        assert_eq!(fs::read(&path).unwrap(), b"1111");
    }

    #[test]
    fn detects_external_change_during_packaging_and_discards_temp_file() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("board.frame");
        fs::write(&path, b"v1").unwrap();
        let old = revision(&path).unwrap();
        let staged = board_bundle::stage(&path, board("v2"), &Default::default(), Some(root.path())).unwrap();
        let temp_path = staged.path().to_owned();
        fs::write(&path, b"external update").unwrap();
        assert!(matches!(
            commit(root.path(), &path, ExpectedRevision::new(old.as_deref()), staged).unwrap(),
            Outcome::Conflict
        ));
        assert!(!temp_path.exists());
        assert_eq!(fs::read(&path).unwrap(), b"external update");
    }

    #[test]
    fn preflight_allows_unknown_capacity_and_refuses_insufficient_space() {
        assert!(check_space(100, None).is_ok());
        assert!(check_space(100, Some(100)).is_ok());
        assert!(check_space(100, Some(99)).is_err());
    }
}
