//! Optimistic concurrency for .frame files. The revision travels with the
//! opened canvas, not a process-wide map (two views may start at different revisions).
use crate::{board_bundle, err};
use serde_json::Value;
use std::{
    collections::HashSet,
    fs::{self, File},
    io,
    path::{Path, PathBuf},
    sync::atomic::{AtomicBool, Ordering},
};

fn check_cancel(cancel: Option<&AtomicBool>) -> Result<(), String> {
    if cancel.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
        return Err(crate::jobs::CANCELLED.into());
    }
    Ok(())
}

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

#[cfg(test)]
pub fn save(
    profile: &Path,
    target: &Path,
    expected: Option<&str>,
    data: Value,
    allowed: &HashSet<PathBuf>,
) -> Result<Outcome, String> {
    save_with_cancel(profile, target, expected, data, allowed, None)
}

pub fn save_with_cancel(
    profile: &Path,
    target: &Path,
    expected: Option<&str>,
    mut data: Value,
    allowed: &HashSet<PathBuf>,
    cancel: Option<&AtomicBool>,
) -> Result<Outcome, String> {
    check_cancel(cancel)?;
    let mut expected = ExpectedRevision::new(expected);
    if !expected.check(target)? {
        return Ok(Outcome::Conflict);
    }
    let mut sources = HashSet::new();
    for element in data["elements"].as_array().into_iter().flatten() {
        check_cancel(cancel)?;
        if board_bundle::external_reference(element) {
            continue;
        }
        let raw = element["path"]
            .as_str()
            .ok_or("A board item is missing its source.")?;
        let source = PathBuf::from(raw);
        if !source.is_file() {
            return Err(format!("Cannot package missing media: {}", source.display()));
        }
        if !allowed.contains(&source) {
            return Err(format!(
                "Open or import the media before saving: {}",
                source.display()
            ));
        }
        sources.insert(source);
    }
    let mut checked = Vec::with_capacity(sources.len());
    for path in sources {
        check_cancel(cancel)?;
        // A locked source will be reported by staging when it reads the asset.
        if let Some(token) = revision(&path).ok().flatten() {
            checked.push((path, token));
        }
    }
    crate::sharing::coalesce(&mut data, allowed)?;
    check_cancel(cancel)?;
    let staged =
        board_bundle::stage_with_cancel(target, data, allowed, Some(profile), cancel)?;
    for (file, token) in checked {
        check_cancel(cancel)?;
        if revision(&file)?.as_ref() != Some(&token) {
            return Err("A source changed while preparing the save. Try saving again.".into());
        }
    }
    commit(profile, target, expected, staged, cancel)
}

// Only Prepare for sharing pays for a second read of same-size candidates.
// A share target must be new even when another process creates it during staging.
#[cfg(test)]
pub fn save_share(
    profile: &Path,
    target: &Path,
    data: Value,
    allowed: &HashSet<PathBuf>,
) -> Result<Outcome, String> {
    save_share_with_cancel(profile, target, data, allowed, None)
}

pub fn save_share_with_cancel(
    profile: &Path,
    target: &Path,
    mut data: Value,
    allowed: &HashSet<PathBuf>,
    cancel: Option<&AtomicBool>,
) -> Result<Outcome, String> {
    check_cancel(cancel)?;
    let checked = crate::sharing::coalesce(&mut data, allowed)?;
    check_cancel(cancel)?;
    let staged =
        board_bundle::stage_with_cancel(target, data, allowed, Some(profile), cancel)?;
    for (file, token) in checked {
        check_cancel(cancel)?;
        if revision(&file)?.as_ref() != Some(&token) {
            return Err("A source changed while preparing the copy. Try sharing again.".into());
        }
    }
    commit(profile, target, ExpectedRevision::new(None), staged, cancel)
}

fn commit(
    profile: &Path,
    target: &Path,
    mut expected: ExpectedRevision<'_>,
    mut staged: StagedArchive,
    cancel: Option<&AtomicBool>,
) -> Result<Outcome, String> {
    check_cancel(cancel)?;
    let checksum = if staged.path().parent().is_some_and(edit_revision::is_sync_folder) {
        Some(edit_revision::checksum(staged.as_file_mut()).map_err(err)?)
    } else {
        None
    };
    check_cancel(cancel)?;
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
    check_cancel(cancel)?;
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
    check_cancel(cancel)?;
    let mut warning = None;
    let saved = if expected.is_new() {
        check_cancel(cancel)?;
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
        check_cancel(cancel)?;
        let Some(file) =
            replace_checked(&mut staged, target, &mut expected, checksum.is_some(), cancel)?
        else {
            return Ok(Outcome::Conflict);
        };
        file
    };
    // Once persist succeeds the save is committed; a late cancellation must
    // still report success so the open board matches the file on disk.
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
    cancel: Option<&AtomicBool>,
) -> Result<Option<File>, String> {
    #[cfg(windows)]
    let mut delays = [50, 100, 200, 400].into_iter();
    loop {
        check_cancel(cancel)?;
        // A sync client may deliver different bytes while releasing its handle.
        if !expected.check(target)? {
            return Ok(None);
        }
        check_cancel(cancel)?;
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
                    if external_edit {
                        fs::write(path, b"external save").unwrap();
                    }
                    sleep(Duration::from_millis(120));
                    drop(read);
                });
                let saved = replace_checked(&mut staged, path, &mut expected, true, None).unwrap();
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
                s.spawn(move || commit(args.0, args.1, ExpectedRevision::new(Some(args.2)), temp, None).unwrap())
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
            commit(root.path(), &path, ExpectedRevision::new(old.as_deref()), staged, None).unwrap(),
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

    fn count_assets(path: &Path) -> usize {
        fs::read_dir(path)
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| {
                let path = entry.path();
                if path.is_dir() { count_assets(&path) } else { 1 }
            })
            .sum()
    }

    #[test]
    fn save_and_save_as_pack_equal_media_once_with_their_own_labels() {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join("profile");
        let boards = root.path().join("boards");
        fs::create_dir_all(&boards).unwrap();
        let a = root.path().join("a.png");
        let b = root.path().join("b.png");
        let c = root.path().join("c.png");
        fs::write(&a, b"same-payload").unwrap();
        fs::write(&b, b"same-payload").unwrap();
        fs::write(&c, b"diff-payload").unwrap();
        let allowed: HashSet<PathBuf> = [a.clone(), b.clone(), c.clone()].into_iter().collect();
        let data = json!({"format":"frame","version":1,"elements":[
            {"type":"image","path":a,"name":"a.png","x":10,"y":10,"width":100,"height":100},
            {"type":"image","path":b,"name":"b.png","x":20,"y":10,"width":100,"height":100,
             "tags":["study"],"adjustments":{"exposure":0.5}},
            {"type":"image","path":c,"name":"c.png","x":30,"y":10,"width":100,"height":100}
        ]});
        let target = boards.join("board.frame");
        assert!(matches!(
            save(&profile, &target, None, data.clone(), &allowed).unwrap(),
            Outcome::Saved(_, None)
        ));
        let (scene, extracted) = board_bundle::open(&target, root.path()).unwrap();
        let elements = scene["elements"].as_array().unwrap();
        assert_eq!(elements[0]["path"], elements[1]["path"]);
        assert_ne!(elements[1]["path"], elements[2]["path"]);
        assert_eq!(elements[1]["assetLabel"], "b.png");
        assert_eq!(elements[1]["tags"][0], "study");
        assert_eq!(elements[1]["adjustments"]["exposure"], json!(0.5));
        assert_eq!(elements[1]["x"], 20);
        let extracted = extracted.unwrap();
        assert_eq!(count_assets(&extracted), 2);
        let items = crate::scene::items(&scene, Some(extracted.as_path())).unwrap();
        assert_eq!(items[0].0["name"], "a.png");
        assert_eq!(items[1].0["name"], "b.png");

        let copy = boards.join("copy.frame");
        assert!(matches!(
            save(&profile, &copy, None, data, &allowed).unwrap(),
            Outcome::Saved(_, None)
        ));
        let (copied, _) = board_bundle::open(&copy, root.path()).unwrap();
        let elements = copied["elements"].as_array().unwrap();
        assert_eq!(elements[0]["path"], elements[1]["path"]);
        assert_ne!(elements[1]["path"], elements[2]["path"]);
        assert_eq!(elements[1]["assetLabel"], "b.png");
    }

    #[test]
    fn refuses_unopened_media_with_the_save_scope_message() {
        let root = tempfile::tempdir().unwrap();
        let outside = root.path().join("outside.jpg");
        fs::write(&outside, b"not allowed").unwrap();
        let target = root.path().join("rejected.frame");
        let data = json!({"elements":[{"type":"image","path":outside}]});
        let error = match save(
            &root.path().join("profile"),
            &target,
            None,
            data,
            &HashSet::new(),
        ) {
            Err(error) => error,
            Ok(_) => panic!("save should refuse an unopened source"),
        };
        assert!(error.contains("Open or import the media before saving"));
        assert!(!target.exists());
    }

    #[test]
    #[cfg(windows)]
    fn cancellation_after_first_staged_asset_keeps_target_and_cleans_temp() {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join("profile");
        let target = root.path().join("board.frame");
        let a = root.path().join("a.png");
        let b = root.path().join("b.png");
        fs::write(&a, b"first image").unwrap();
        fs::write(&b, b"second image").unwrap();
        let allowed: HashSet<PathBuf> = [a.clone(), b.clone()].into_iter().collect();
        let data = json!({"format":"frame","version":1,"elements":[
            {"type":"image","path":a,"x":10,"y":10,"width":100,"height":100},
            {"type":"image","path":b,"x":20,"y":10,"width":100,"height":100}
        ]});
        fs::write(&target, b"previous board").unwrap();
        let original = fs::read(&target).unwrap();
        let expected = revision(&target).unwrap();
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let flag = cancel.clone();
        board_bundle::stage_test::after_first_asset(move |_| {
            flag.store(true, Ordering::Relaxed);
        });
        let error = match save_with_cancel(
            &profile,
            &target,
            expected.as_deref(),
            data,
            &allowed,
            Some(&cancel),
        ) {
            Err(error) => error,
            Ok(_) => panic!("cancelled save should fail"),
        };
        assert!(error.contains(crate::jobs::CANCELLED), "{error}");
        assert_eq!(fs::read(&target).unwrap(), original);
        assert_eq!(revision(&target).unwrap(), expected);
        let temp = fs::read_dir(root.path())
            .unwrap()
            .filter_map(Result::ok)
            .map(|entry| entry.file_name().to_string_lossy().into_owned())
            .filter(|name| name.starts_with(".frame-save-") && name.ends_with(".tmp"))
            .count();
        assert_eq!(temp, 0);
    }

    #[test]
    #[cfg(windows)]
    fn source_changed_during_save_keeps_previous_board() {
        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join("profile");
        let target = root.path().join("board.frame");
        let a = root.path().join("a.png");
        let b = root.path().join("b.png");
        fs::write(&a, b"same-payload").unwrap();
        fs::write(&b, b"same-payload").unwrap();
        let allowed: HashSet<PathBuf> = [a.clone(), b.clone()].into_iter().collect();
        let data = json!({"format":"frame","version":1,"elements":[
            {"type":"image","path":a,"x":10,"y":10,"width":100,"height":100},
            {"type":"image","path":b,"x":20,"y":10,"width":100,"height":100}
        ]});
        assert!(matches!(
            save(&profile, &target, None, data.clone(), &allowed).unwrap(),
            Outcome::Saved(_, None)
        ));
        let original = fs::read(&target).unwrap();
        let expected = revision(&target).unwrap();
        let changed = a.clone();
        board_bundle::stage_test::after_first_asset(move |_| {
            fs::write(&changed, b"changed").unwrap();
        });
        let error = match save(&profile, &target, expected.as_deref(), data, &allowed) {
            Err(error) => error,
            Ok(_) => panic!("save should reject a changed source"),
        };
        assert!(error.contains("source changed"), "{error}");
        assert_eq!(fs::read(&target).unwrap(), original);
        assert_eq!(revision(&target).unwrap(), expected);
    }
}
