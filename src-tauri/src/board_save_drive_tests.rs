use super::*;
use crate::library::Library;
use sha2::{Digest, Sha256};
use windows::{
    Win32::Storage::FileSystem::{
        DDD_EXACT_MATCH_ON_REMOVE, DDD_NO_BROADCAST_SYSTEM, DDD_RAW_TARGET_PATH,
        DDD_REMOVE_DEFINITION, DefineDosDeviceW, GetLogicalDrives, QueryDosDeviceW,
    },
    core::HSTRING,
};

struct DriveLetter {
    name: HSTRING,
    target: Option<HSTRING>,
}

impl DriveLetter {
    fn available() -> Self {
        let occupied = unsafe { GetLogicalDrives() };
        assert_ne!(occupied, 0, "could not enumerate drive letters");
        let name = (b'D'..=b'Z')
            .rev()
            .filter(|&letter| occupied & (1 << (letter - b'A')) == 0)
            .map(|letter| HSTRING::from(format!("{}:", char::from(letter))))
            .find(Self::unused)
            .expect("no free test drive letter");
        Self { name, target: None }
    }

    fn unused(name: &HSTRING) -> bool {
        let mut target = [0_u16; 4096];
        let count = unsafe { QueryDosDeviceW(name, Some(&mut target)) };
        count == 0 && io::Error::last_os_error().kind() == io::ErrorKind::NotFound
    }

    fn mount(&mut self, directory: &Path) -> PathBuf {
        assert!(self.target.is_none() && Self::unused(&self.name));
        assert!(directory.is_dir() && directory.is_absolute());
        let mut path = std::ffi::OsString::from(r"\??\");
        path.push(directory);
        let target = HSTRING::from(path.as_os_str());
        unsafe {
            DefineDosDeviceW(
                DDD_RAW_TARGET_PATH | DDD_NO_BROADCAST_SYSTEM,
                &self.name,
                &target,
            )
        }
        .unwrap();
        self.target = Some(target);
        PathBuf::from(format!("{}\\", self.name))
    }

    fn unmount(&mut self) -> windows::core::Result<()> {
        if let Some(target) = &self.target {
            unsafe {
                DefineDosDeviceW(
                    DDD_RAW_TARGET_PATH
                        | DDD_REMOVE_DEFINITION
                        | DDD_EXACT_MATCH_ON_REMOVE
                        | DDD_NO_BROADCAST_SYSTEM,
                    &self.name,
                    target,
                )
            }?;
            self.target = None;
        }
        Ok(())
    }
}

impl Drop for DriveLetter {
    fn drop(&mut self) {
        if let Err(error) = self.unmount() {
            eprintln!("Could not remove synthetic drive {}: {error}", self.name);
        }
    }
}

fn check_assets(data: &Value, folder: &Path, expected: &Value, sources: [&Path; 2]) {
    let mut actual = data.clone();
    actual.as_object_mut().unwrap().remove("packageVersion");
    for (index, source) in [0, 2].into_iter().zip(sources) {
        let relative = data["elements"][index]["path"].as_str().unwrap();
        let asset = folder.join(relative);
        assert_eq!(asset.file_name(), source.file_name());
        assert_eq!(
            Sha256::digest(fs::read(asset).unwrap()),
            Sha256::digest(fs::read(source).unwrap())
        );
        actual["elements"][index]["path"] = json!(source);
    }
    assert_eq!(&actual, expected);
}

fn drive_scene(clip: &Path, image: &Path, label: &str) -> Value {
    let mut board = scene(clip, label);
    board["elements"].as_array_mut().unwrap().push(json!({
        "type":"image","path":image,"x":280,"y":34,"sectionId":"s",
        "sourceUrl":"https://example.org/post/456"
    }));
    board["sections"] = json!([{"id":"s","name":"References","x":-60,"y":10,"w":700,"h":400}]);
    board
}

fn test_media(root: &Path) -> (PathBuf, PathBuf, HashSet<PathBuf>) {
    let clip = root.join("clip.mp4");
    let image = root.join("reference.png");
    fs::write(&clip, MEDIA).unwrap();
    image::RgbaImage::from_pixel(7, 5, image::Rgba([24, 80, 191, 170]))
        .save(&image)
        .unwrap();
    let allowed = HashSet::from([clip.clone(), image.clone()]);
    (clip, image, allowed)
}

fn use_extracted_assets(board: &mut Value, folder: &Path) -> HashSet<PathBuf> {
    [0, 2]
        .into_iter()
        .map(|index| {
            let item = &mut board["elements"][index]["path"];
            let path = folder.join(item.as_str().unwrap());
            *item = json!(path);
            path
        })
        .collect()
}

#[test]
#[ignore = "briefly assigns a free Windows drive letter to an isolated temporary directory"]
fn disconnected_drive_preserves_board_and_recovers_edits() {
    let work = tempfile::Builder::new()
        .prefix("frame-drive-qa-")
        .tempdir()
        .unwrap();
    let root = work.path();
    let volume = root.join("volume");
    let other = root.join("other-volume");
    let hidden = root.join("offline-volume");
    for path in [&volume, &other] {
        fs::create_dir(path).unwrap();
    }
    let profile = root.join("profile");
    let (clip, image, originals) = test_media(root);
    let make_scene = |label| drive_scene(&clip, &image, label);
    let filename = "references.frame";
    let initial = volume.join(filename);
    let replacement = other.join(filename);
    board_bundle::save(&initial, make_scene("original"), &originals).unwrap();
    board_bundle::save(&replacement, make_scene("different volume"), &originals).unwrap();
    let initial_hash = Sha256::digest(fs::read(&initial).unwrap());
    let replacement_hash = Sha256::digest(fs::read(&replacement).unwrap());
    let mut drive = DriveLetter::available();
    let target = drive.mount(&volume).join(filename);
    assert_eq!(Sha256::digest(fs::read(&target).unwrap()), initial_hash);
    let expected = revision(&target).unwrap().unwrap();

    let mut library = Library::new(&profile);
    library.set_root(target.parent().unwrap()).unwrap();
    library.scan().unwrap();
    assert_eq!(library.locate(&target, 2).unwrap().1, expected);
    let cache = PackageCache::default();
    let (mut edit, lease) = cache.open(&target, root, Allowed::default()).unwrap();
    let (lease, media) = lease.unwrap();
    edit["elements"][1]["path"] = json!("editing while offline");
    let permitted = use_extracted_assets(&mut edit, &media);
    let draft = Recovery::new(&profile).unwrap();
    draft.write(edit.clone(), "References", &permitted).unwrap();
    let staged = board_bundle::stage(&target, edit.clone(), &permitted, Some(&profile)).unwrap();
    let temporary = volume.join(staged.path().file_name().unwrap());
    assert!(temporary.is_file());
    drive.unmount().unwrap();
    assert!(!target.try_exists().unwrap_or(false));
    assert!(!matches!(
        commit(&profile, &target, ExpectedRevision::new(Some(&expected)), staged, None),
        Ok(Outcome::Saved(..))
    ));
    assert!(
        !temporary.exists(),
        "interrupted commit left its staging file"
    );
    assert!(!matches!(
        save(&profile, &target, Some(&expected), edit.clone(), &permitted),
        Ok(Outcome::Saved(..))
    ));
    assert_eq!(Sha256::digest(fs::read(&initial).unwrap()), initial_hash);

    // Library canonicalizes its root. Hide the disposable directory as well so
    // the canonical path is unavailable, then check that neither path resolves.
    fs::rename(&volume, &hidden).unwrap();
    assert!(library.scan().is_err());
    assert!(library.locate(&target, 2).is_err());
    drop(draft);
    let recovery = Recovery::new(&profile).unwrap();
    let snapshots = recovery.list().unwrap();
    assert_eq!(snapshots.len(), 1);
    let id = Uuid::parse_str(snapshots[0]["id"].as_str().unwrap()).unwrap();
    let (mut restored, folder) = recovery.restore(id, root).unwrap();
    let final_scene = make_scene("editing while offline");
    check_assets(&restored, &folder, &final_scene, [&clip, &image]);
    let local_assets = use_extracted_assets(&mut restored, &folder);
    let copy = root.join("local-copy.frame");
    assert!(matches!(
        save(&profile, &copy, None, restored, &local_assets).unwrap(),
        Outcome::Saved(_, None)
    ));
    let (copied, extracted) = board_bundle::open(&copy, root).unwrap();
    check_assets(&copied, &extracted.unwrap(), &final_scene, [&clip, &image]);

    fs::rename(&hidden, &volume).unwrap();
    drive.mount(&volume);
    let new_target = target.with_file_name("new-board.frame");
    let staged = board_bundle::stage(&new_target, edit.clone(), &permitted, Some(&profile)).unwrap();
    let new_temp = staged.path().to_path_buf();
    drive.unmount().unwrap();
    assert_eq!(drive.mount(&other).join(filename), target);
    assert!(matches!(
        commit(&profile, &new_target, ExpectedRevision::new(None), staged, None).unwrap(),
        Outcome::Conflict
    ));
    assert!(!new_temp.exists());
    assert!(!other.join("new-board.frame").exists());
    assert!(!volume.join("new-board.frame").exists());
    assert!(matches!(
        save(&profile, &target, Some(&expected), edit.clone(), &permitted).unwrap(),
        Outcome::Conflict
    ));
    assert_eq!(
        Sha256::digest(fs::read(&replacement).unwrap()),
        replacement_hash
    );
    drive.unmount().unwrap();

    assert_eq!(drive.mount(&volume).join(filename), target);
    assert_eq!(Sha256::digest(fs::read(&target).unwrap()), initial_hash);
    library.scan().unwrap();
    assert_eq!(library.locate(&target, 2).unwrap().1, expected);
    let revision = match save(&profile, &target, Some(&expected), edit, &permitted).unwrap() {
        Outcome::Saved(revision, None) => revision,
        _ => panic!("save after reconnect failed"),
    };
    assert!(library.locate(&target, 2).is_err());
    library.scan().unwrap();
    assert_eq!(library.locate(&target, 2).unwrap().1, revision);
    let (saved, directory) = board_bundle::open(&target, root).unwrap();
    check_assets(&saved, &directory.unwrap(), &final_scene, [&clip, &image]);
    let mut history = Versions::open(&profile).unwrap();
    let versions = history.info(&target, "version-list", &Value::Null).unwrap();
    let version_id = versions["versions"][0]["id"].as_str().unwrap();
    let (previous, assets) = history.restore(&target, version_id, root).unwrap();
    check_assets(&previous, &assets, &make_scene("original"), [&clip, &image]);
    recovery.discard(id).unwrap();
    cache.release(lease).unwrap();
    drive.unmount().unwrap();
    assert!(DriveLetter::unused(&drive.name));
}

#[test]
#[ignore = "requires the disposable GitHub-hosted Windows VHD fixture"]
fn detached_vhd_preserves_board_and_recovers_edits() {
    assert_eq!(
        std::env::var("RUNNER_ENVIRONMENT").as_deref(),
        Ok("github-hosted")
    );
    check_volume_interruption(Duration::from_secs(75));
}

#[test]
#[ignore = "requires the dedicated NTFS USB fixture from windows_removable.ps1"]
fn detached_usb_preserves_board_and_recovers_edits() {
    assert_ne!(std::env::var("GITHUB_ACTIONS").as_deref(), Ok("true"));
    check_volume_interruption(Duration::from_secs(180));
}

fn check_volume_interruption(timeout: Duration) {
    use std::os::windows::fs::MetadataExt;
    use windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;

    fn wait_for(folder: &Path, name: &str, timeout: Duration) {
        let deadline = Instant::now() + timeout;
        while !folder.join(name).is_file() {
            assert!(Instant::now() < deadline, "host did not signal {name}");
            std::thread::sleep(Duration::from_millis(30));
        }
    }

    let root = PathBuf::from(std::env::var_os("FRAME_TEST_VOLUME_QA").unwrap());
    let volume = PathBuf::from(std::env::var_os("FRAME_TEST_VOLUME_ROOT").unwrap());
    let during_write = match std::env::var("FRAME_TEST_VOLUME_PHASE").unwrap().as_str() {
        "writing" => true,
        "staged" => false,
        phase => panic!("unknown volume interruption phase: {phase}"),
    };
    assert!(root.is_absolute() && volume.is_absolute() && volume.parent().is_none());
    let marker = fs::read_to_string(root.join("fixture-id")).unwrap();
    let id = Uuid::parse_str(&marker).unwrap();
    assert_eq!(marker, id.simple().to_string());
    let fixture = volume.join(format!("Frame-Volume-QA-{marker}"));
    let attributes = fs::symlink_metadata(&fixture).unwrap();
    assert!(attributes.is_dir());
    assert_eq!(
        attributes.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT.0,
        0,
        "the volume fixture must be a real directory"
    );
    assert_eq!(
        fs::read_to_string(fixture.join("fixture-id")).unwrap(),
        marker
    );
    let profile = root.join("profile");
    let board = fixture.join("board.frame");
    let (clip, image, originals) = test_media(&root);
    let initial = drive_scene(&clip, &image, "original volume QA board");
    assert!(
        matches!(
            save(&profile, &board, None, initial.clone(), &originals).unwrap(),
            Outcome::Saved(_, None)
        ),
        "the volume fixture must contain no existing board"
    );
    let digest = Sha256::digest(fs::read(&board).unwrap());
    let revision_before = revision(&board).unwrap().unwrap();

    let mut library = Library::new(&profile);
    library.set_root(&fixture).unwrap();
    library.scan().unwrap();
    assert_eq!(library.locate(&board, 2).unwrap().1, revision_before);
    let cache = PackageCache::default();
    let (mut edited, lease) = cache.open(&board, &root, Allowed::default()).unwrap();
    let (lease, directory) = lease.unwrap();
    let label = "continue editing while detached";
    edited["elements"][1]["path"] = json!(label);
    let allowed = use_extracted_assets(&mut edited, &directory);
    let draft = Recovery::new(&profile).unwrap();
    draft.write(edited.clone(), "Volume QA draft", &allowed).unwrap();
    let pending = if during_write {
        let signals = root.clone();
        board_bundle::stage_test::after_first_asset(move |path| {
            let bytes = fs::metadata(path).unwrap().len();
            assert!(bytes > MEDIA.len() as u64);
            println!("Partial ZIP contains {bytes} bytes before the second asset");
            fs::write(
                signals.join("pending-name"),
                path.file_name().unwrap().to_str().unwrap(),
            )
            .unwrap();
            fs::write(signals.join("interruption-ready"), []).unwrap();
            wait_for(&signals, "volume-offline", timeout);
        });
        let interrupted = board_bundle::stage(&board, edited.clone(), &allowed, Some(&profile));
        let Err(error) = interrupted else {
            panic!("archive staging succeeded after the volume went offline");
        };
        println!("Archive write failed before commit: {error}");
        fixture.join(fs::read_to_string(root.join("pending-name")).unwrap())
    } else {
        let staged = board_bundle::stage(&board, edited.clone(), &allowed, Some(&profile)).unwrap();
        let pending = fixture.join(staged.path().file_name().unwrap());
        assert!(pending.is_file());
        fs::write(root.join("interruption-ready"), []).unwrap();
        wait_for(&root, "volume-offline", timeout);
        assert!(!matches!(
            commit(&profile, &board, ExpectedRevision::new(Some(&revision_before)), staged, None),
            Ok(Outcome::Saved(..))
        ));
        pending
    };
    assert!(!volume.is_dir());
    assert!(library.scan().is_err() && library.locate(&board, 2).is_err());

    drop(draft);
    let recovery = Recovery::new(&profile).unwrap();
    let entries = recovery.list().unwrap();
    assert_eq!(entries.len(), 1);
    let id = Uuid::parse_str(entries[0]["id"].as_str().unwrap()).unwrap();
    let (mut restored, directory) = recovery.restore(id, &root).unwrap();
    let edited_reference = drive_scene(&clip, &image, label);
    check_assets(&restored, &directory, &edited_reference, [&clip, &image]);
    let recovered_assets = use_extracted_assets(&mut restored, &directory);
    let copy = root.join("detached-copy.frame");
    assert!(matches!(
        save(&profile, &copy, None, restored, &recovered_assets).unwrap(),
        Outcome::Saved(_, None)
    ));
    let (reopened, folder) = board_bundle::open(&copy, &root).unwrap();
    check_assets(
        &reopened,
        &folder.unwrap(),
        &edited_reference,
        [&clip, &image],
    );
    fs::write(root.join("local-copy-ready"), []).unwrap();
    wait_for(&root, "volume-online", timeout);
    assert_eq!(
        fs::read_to_string(fixture.join("fixture-id")).unwrap(),
        marker
    );
    assert_eq!(Sha256::digest(fs::read(&board).unwrap()), digest);
    let staging_survived = pending.is_file();
    let hex: String = digest.iter().map(|byte| format!("{byte:02x}")).collect();
    println!("Original SHA-256 {hex}, staging file after reconnect: {staging_survived}");
    library.scan().unwrap();
    assert_eq!(library.locate(&board, 2).unwrap().1, revision_before);
    let revision_after =
        match save(&profile, &board, Some(&revision_before), edited, &allowed).unwrap() {
            Outcome::Saved(revision, None) => revision,
            _ => panic!("save after reconnect failed"),
        };
    assert!(!pending.exists(), "save retry left an abandoned staging file");
    println!("Save retry removed abandoned staging: {staging_survived}");
    library.scan().unwrap();
    assert_eq!(library.locate(&board, 2).unwrap().1, revision_after);
    let (saved, folder) = board_bundle::open(&board, &root).unwrap();
    check_assets(&saved, &folder.unwrap(), &edited_reference, [&clip, &image]);
    let mut history = Versions::open(&profile).unwrap();
    let versions = history.info(&board, "version-list", &Value::Null).unwrap();
    let old = versions["versions"][0]["id"].as_str().unwrap();
    let (restored, folder) = history.restore(&board, old, &root).unwrap();
    check_assets(&restored, &folder, &initial, [&clip, &image]);
    recovery.discard(id).unwrap();
    cache.release(lease).unwrap();
}
