//! Run the commit lock, cache leases and draft ownership in independent OS
//! processes. Only the synthetic worker exits without running destructors.
use super::*;
use crate::{
    package_cache::{Allowed, PackageCache},
    recovery::Recovery,
    versions::Versions,
};
use serde_json::json;
use std::{
    process::{Command, Stdio},
    time::{Duration, Instant},
};
use uuid::Uuid;

const WORKER: &str = "FRAME_TEST_SAVE_WORKER";
const MEDIA: &[u8] = b"synthetic shared clip";

#[cfg(windows)]
#[path = "board_save_drive_tests.rs"]
mod drive;

#[cfg(windows)]
#[path = "board_save_cloud_tests.rs"]
mod cloud;

#[cfg(windows)]
#[test]
fn lost_access_to_second_asset_keeps_previous_archive_and_allows_retry() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let profile = root.join("profile");
    let board_dir = root.join("boards");
    fs::create_dir(&board_dir).unwrap();
    let file = board_dir.join("board.frame");
    let clip = board_dir.join("clip.mp4");
    let second = board_dir.join("second.mp4");
    fs::write(&clip, MEDIA).unwrap();
    fs::write(&second, b"additional footage").unwrap();
    let allowed = HashSet::from([clip.clone(), second.clone()]);
    board_bundle::save(&file, scene(&clip, "old"), &allowed).unwrap();
    let old = fs::read(&file).unwrap();
    let version = revision(&file).unwrap();
    let mut edited = scene(&clip, "new");
    edited["elements"]
        .as_array_mut()
        .unwrap()
        .push(json!({"type":"video","path":second}));
    let lock = File::options()
        .read(true)
        .share_mode(0)
        .open(&second)
        .unwrap();
    let result = save(&profile, &file, version.as_deref(), edited.clone(), &allowed);
    drop(lock);
    // This error originates in write_asset, after the first asset was streamed.
    assert!(
        matches!(result, Err(e) if e.starts_with("Could not include ") && e.contains("second.mp4"))
    );
    assert_eq!(fs::read_dir(&board_dir).unwrap().count(), 3);
    assert_eq!(fs::read_dir(profile.join("pending-saves")).unwrap().count(), 0);
    assert_eq!(fs::read(&file).unwrap(), old);
    assert_eq!(revision(&file).unwrap(), version);
    assert!(matches!(
        save(&profile, &file, version.as_deref(), edited, &allowed).unwrap(),
        Outcome::Saved(_, None)
    ));
    let (board, folder) = board_bundle::open(&file, root).unwrap();
    assert_eq!(board["elements"][1]["path"], "new");
    let path = board["elements"][2]["path"].as_str().unwrap();
    assert_eq!(
        fs::read(folder.unwrap().join(path)).unwrap(),
        b"additional footage"
    );
}

fn scene(path: &Path, label: &str) -> Value {
    json!({"format":"frame", "version":1, "elements":[
        {"type":"video","path":path,"loopPairs":[[1,3]],"videoNotes":[{"time":2,"text":"nhịp"}],
         "sourceUrl":"https://example.org/post/123","x":-30,"y":90,"groupId":"g","sectionId":"s"},
        {"type":"text","path":label}
    ]})
}

fn check_copy(root: &Path, path: &Path, label: &str) {
    let (mut data, folder) = board_bundle::open(path, root).unwrap();
    let rel = &mut data["elements"][0]["path"];
    let media = folder.unwrap().join(rel.as_str().unwrap());
    assert_eq!(fs::read(&media).unwrap(), MEDIA);
    assert_eq!(media.file_name().unwrap(), "clip.mp4");
    *rel = json!(media);
    data.as_object_mut().unwrap().remove("packageVersion");
    assert_eq!(data, scene(&media, label));
}

#[cfg(windows)]
#[test]
#[ignore = "requires an existing writable SMB alias of the local QA directory"]
fn shared_file_rejects_a_stale_edit_through_smb() {
    const TEST: &str = "board_save::process_tests::shared_file_rejects_a_stale_edit_through_smb";
    const CLIENT: &str = "FRAME_TEST_SMB_CLIENT";
    if std::env::var_os(CLIENT).is_some() {
        let root = std::env::current_dir().unwrap();
        assert!(root.join("synthetic-smb-test").is_file());
        let unc = PathBuf::from(std::env::var_os("FRAME_TEST_SMB_BOARD").unwrap());
        let expected = revision(&unc).unwrap().unwrap();
        let (board, extracted) = board_bundle::open(&unc, &root).unwrap();
        assert_eq!(board["elements"][1]["path"], "initial");
        let clip = extracted
            .unwrap()
            .join(board["elements"][0]["path"].as_str().unwrap());
        let allowed = HashSet::from([clip.clone()]);
        fs::write(root.join("client-read"), []).unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        while !root.join("server-saved").exists() {
            assert!(Instant::now() < deadline, "Missing server commit");
            std::thread::sleep(Duration::from_millis(20));
        }
        let profile = root.join("client-profile");
        let edit = scene(&clip, "client edit");
        assert!(matches!(
            save(&profile, &unc, Some(&expected), edit.clone(), &allowed).unwrap(),
            Outcome::Conflict
        ));
        assert!(matches!(
            save(
                &profile,
                &unc.with_file_name("client-copy.frame"),
                None,
                edit,
                &allowed
            )
            .unwrap(),
            Outcome::Saved(_, None)
        ));
        return;
    }

    let local_root = PathBuf::from(std::env::var_os("FRAME_TEST_SMB_LOCAL").unwrap());
    let remote_root = PathBuf::from(std::env::var_os("FRAME_TEST_SMB_UNC").unwrap());
    assert!(remote_root.as_os_str().to_string_lossy().starts_with(r"\\"));
    let dir = tempfile::Builder::new()
        .prefix("smb-qa-")
        .tempdir_in(local_root)
        .unwrap();
    let root = dir.path();
    let file = root.join("shared.frame");
    let unc = remote_root
        .join(root.file_name().unwrap())
        .join("shared.frame");
    fs::write(root.join("synthetic-smb-test"), []).unwrap();
    let clip = root.join("clip.mp4");
    fs::write(&clip, MEDIA).unwrap();
    let allowed = HashSet::from([clip.clone()]);
    board_bundle::save(&file, scene(&clip, "initial"), &allowed).unwrap();
    let before = fs::read(&file).unwrap();
    assert_eq!(
        fs::read(&unc).unwrap(),
        before,
        "SMB alias must see the test archive"
    );
    let revision = revision(&file).unwrap().unwrap();

    let mut client = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", TEST, "--ignored", "--nocapture"])
        .env(CLIENT, "1")
        .env("FRAME_TEST_SMB_BOARD", &unc)
        .current_dir(root)
        .spawn()
        .unwrap();
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let deadline = Instant::now() + Duration::from_secs(15);
        while !root.join("client-read").exists() {
            assert!(Instant::now() < deadline && client.try_wait().unwrap().is_none());
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(matches!(
            save(
                &root.join("server-profile"),
                &file,
                Some(&revision),
                scene(&clip, "server edit"),
                &allowed
            )
            .unwrap(),
            Outcome::Saved(_, None)
        ));
        fs::write(root.join("server-saved"), []).unwrap();
        let deadline = Instant::now() + Duration::from_secs(15);
        loop {
            if let Some(status) = client.try_wait().unwrap() {
                assert!(status.success(), "SMB client failed: {status}");
                break;
            }
            assert!(Instant::now() < deadline, "SMB client stalled");
            std::thread::sleep(Duration::from_millis(20));
        }
        assert_eq!(fs::read(&file).unwrap(), fs::read(&unc).unwrap());
        check_copy(root, &file, "server edit");
        check_copy(root, &root.join("client-copy.frame"), "client edit");
        let mut history = Versions::open(&root.join("server-profile")).unwrap();
        let list = history.info(&file, "version-list", &Value::Null).unwrap();
        let id = list["versions"][0]["id"].as_str().unwrap();
        let (board, restored) = history.restore(&file, id, root).unwrap();
        assert_eq!(board["elements"][1]["path"], "initial");
        let media = restored.join(board["elements"][0]["path"].as_str().unwrap());
        assert_eq!(fs::read(media).unwrap(), MEDIA);
    }));
    if result.is_err() {
        let _ = client.kill();
        let _ = client.wait();
    }
    if let Err(panic) = result {
        std::panic::resume_unwind(panic);
    }
}

fn worker(root: &Path, name: &str) {
    assert!(matches!(name, "left" | "right" | "interrupted"));
    let source = root.join("board.frame");
    let target = root.join("target.frame");
    let expected = revision(&target).unwrap();
    let cache = PackageCache::default();
    let allowed = Allowed::default();
    let (data, lease) = cache.open(&source, root, allowed.clone()).unwrap();
    let (id, dir) = lease.unwrap();
    let path = dir.join(data["elements"][0]["path"].as_str().unwrap());
    let permitted = HashSet::from([path.clone()]);
    *allowed.lock().unwrap() = permitted.clone();
    let draft = Recovery::new(root).unwrap();
    let edited = scene(&path, name);
    draft.write(edited.clone(), name, &permitted).unwrap();
    let saving = cache.borrow_active().unwrap();
    if name == "left" {
        cache.pin(&path);
    }
    cache.clear_warm().unwrap();
    cache.release(id).unwrap();
    let staged = board_bundle::stage(&target, edited.clone(), &permitted, Some(root)).unwrap();
    if name == "interrupted" {
        // Simulate abrupt exit after staging, before replacement or draft cleanup.
        std::process::exit(17);
    }
    fs::write(root.join(name), b"ready").unwrap();
    let deadline = Instant::now() + Duration::from_secs(15);
    while !root.join("go").exists() {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(10));
    }
    match commit(root, &target, ExpectedRevision::new(expected.as_deref()), staged, None).unwrap() {
        Outcome::Saved(_, None) => (),
        Outcome::Conflict => {
            assert!(matches!(
                save(root, &root.join("copy.frame"), None, edited, &permitted).unwrap(),
                Outcome::Saved(_, None)
            ));
        }
        Outcome::Saved(_, Some(message)) => panic!("{message}"),
    }
    draft.close().unwrap();
    drop(saving);
    if name == "left" {
        assert_eq!(fs::read(&path).unwrap(), MEDIA);
        assert!(allowed.lock().unwrap().contains(&path));
    } else {
        assert!(!dir.exists());
    }
}

#[test]
fn competing_windows_and_interrupted_save() {
    if let Ok(name) = std::env::var(WORKER) {
        let root = std::env::current_dir().unwrap();
        assert!(root.join("synthetic-save-test").is_file());
        return worker(&root, &name);
    }
    for overwrite in [false, true] {
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path();
        fs::write(root.join("synthetic-save-test"), b"").unwrap();
        let source = root.join("board.frame");
        let target = root.join("target.frame");
        let media = root.join("clip.mp4");
        fs::write(&media, MEDIA).unwrap();
        board_bundle::save(
            &source,
            scene(&media, "initial"),
            &HashSet::from([media.clone()]),
        )
        .unwrap();
        fs::remove_file(media).unwrap();
        let original = fs::read(&source).unwrap();
        let spawn = |name: &str| {
            Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "board_save::process_tests::competing_windows_and_interrupted_save",
                    "--nocapture",
                ])
                .env(WORKER, name)
                .current_dir(root)
                .stdout(Stdio::null())
                .spawn()
                .unwrap()
        };
        let observer = Recovery::new(root).unwrap();
        #[cfg(windows)]
        let staging_count = || {
            fs::read_dir(root)
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .filter(|name| {
                    let name = name.to_string_lossy();
                    name.starts_with(".frame-save-") && name.ends_with(".tmp")
                })
                .count()
        };
        if overwrite {
            fs::copy(&source, &target).unwrap();
            assert_eq!(spawn("interrupted").wait().unwrap().code(), Some(17));
            assert_eq!(fs::read(&target).unwrap(), original);
            #[cfg(windows)]
            assert_eq!(staging_count(), 1, "interrupted worker left a staged archive");
            let drafts = observer.list().unwrap();
            assert_eq!(drafts.len(), 1);
            let id = Uuid::parse_str(drafts[0]["id"].as_str().unwrap()).unwrap();
            let (data, dir) = observer.restore(id, root).unwrap();
            assert_eq!(data["elements"][1]["path"], "interrupted");
            assert_eq!(
                fs::read(dir.join(data["elements"][0]["path"].as_str().unwrap())).unwrap(),
                MEDIA
            );
            observer.discard(id).unwrap();
        }
        let mut children = ["left", "right"].map(spawn);
        let deadline = Instant::now() + Duration::from_secs(15);
        while !root.join("left").exists() || !root.join("right").exists() {
            assert!(Instant::now() < deadline);
            assert!(children.iter_mut().all(|c| c.try_wait().unwrap().is_none()));
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(observer.list().unwrap().is_empty());
        #[cfg(windows)]
        assert_eq!(staging_count(), 2, "only the active writers retain their stages");
        fs::write(root.join("go"), b"").unwrap();
        for child in &mut children {
            assert!(child.wait().unwrap().success());
        }
        #[cfg(windows)]
        assert_eq!(staging_count(), 0, "both stages cleared after the saves");
        let data = board_bundle::manifest(&target).unwrap().0;
        let winner = data["elements"][1]["path"].as_str().unwrap();
        let loser = match winner {
            "left" => "right",
            "right" => "left",
            _ => panic!("neither writer won"),
        };
        check_copy(root, &target, winner);
        check_copy(root, &root.join("copy.frame"), loser);
        assert_eq!(fs::read(&source).unwrap(), original);
        assert!(observer.list().unwrap().is_empty());
        let mut versions = Versions::open(root).unwrap();
        let list = versions
            .info(&target, "version-list", &Value::Null)
            .unwrap();
        assert_eq!(
            list["versions"].as_array().unwrap().len(),
            usize::from(overwrite)
        );
        if overwrite {
            let id = list["versions"][0]["id"].as_str().unwrap();
            versions
                .info(&target, "version-pin", &json!({"id":id,"pinned":true}))
                .unwrap();
            drop(versions);
            let mut reopened = Versions::open(root).unwrap();
            let list = reopened
                .info(&target, "version-list", &Value::Null)
                .unwrap();
            assert_eq!(list["versions"][0]["pinned"], true);
            let (data, dir) = reopened.restore(&target, id, root).unwrap();
            assert_eq!(data["elements"][1]["path"], "initial");
            assert_eq!(
                fs::read(dir.join(data["elements"][0]["path"].as_str().unwrap())).unwrap(),
                MEDIA
            );
        }
    }
}
