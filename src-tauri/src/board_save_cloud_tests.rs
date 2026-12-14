//! Opt-in exchange of one synthetic board through a registered sync folder.
use super::*;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{io::Read, process::Command};
use winreg::{RegKey, enums::HKEY_LOCAL_MACHINE};

#[path = "board_save_cloud_placeholder_tests.rs"]
mod placeholder;

#[derive(Serialize, Deserialize, Debug, PartialEq, Eq)]
struct Marker {
    machine: String,
    archive_sha256: String,
    archive_bytes: u64,
    rehearsal: bool,
}

fn hash(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn read_fixture(path: &Path) -> io::Result<Vec<u8>> {
    const LIMIT: u64 = 1024 * 1024;
    let mut bytes = Vec::new();
    File::open(path)?.take(LIMIT + 1).read_to_end(&mut bytes)?;
    assert!(
        bytes.len() as u64 <= LIMIT,
        "Unexpected size for a synthetic fixture"
    );
    Ok(bytes)
}

fn digest(path: &Path) -> String {
    hash(&read_fixture(path).unwrap())
}

fn wait_for<T>(path: &Path, read: impl Fn(&[u8]) -> Option<T>) -> T {
    let deadline = Instant::now() + Duration::from_secs(180);
    loop {
        if let Ok(bytes) = read_fixture(path)
            && let Some(result) = read(&bytes)
        {
            return result;
        }
        assert!(
            Instant::now() < deadline,
            "Sync did not deliver {}",
            path.display()
        );
        std::thread::sleep(Duration::from_millis(250));
    }
}

fn wait_for_archive(path: &Path, expected: &str) {
    wait_for(path, |bytes| (hash(bytes) == expected).then_some(()));
}

fn marker(path: &Path) -> Marker {
    wait_for(path, |bytes| serde_json::from_slice(bytes).ok())
}

fn publish(dir: &Path, name: &str, data: &Marker) {
    let mut temp = tempfile::Builder::new()
        .prefix(".frame-qa-")
        .suffix(".tmp")
        .tempfile_in(dir)
        .unwrap();
    serde_json::to_writer(temp.as_file_mut(), data).unwrap();
    temp.persist_noclobber(dir.join(name)).unwrap();
}

struct Session {
    dir: PathBuf,
    machine: String,
    rehearsal: bool,
}

impl Session {
    fn announce(&self, name: &str, archive: &Path) -> Marker {
        let data = Marker {
            machine: self.machine.clone(),
            archive_sha256: digest(archive),
            archive_bytes: fs::metadata(archive).unwrap().len(),
            rehearsal: self.rehearsal,
        };
        publish(&self.dir, name, &data);
        data
    }

    fn verify_peer(&self, data: &Marker) {
        assert_eq!(
            data.rehearsal, self.rehearsal,
            "Both roles must use the same QA mode"
        );
        if !self.rehearsal {
            assert_ne!(
                data.machine, self.machine,
                "Cloud QA requires a second Windows machine"
            );
        }
    }

    fn verify_cloud_revision(&self, revision: &str, archive_sha256: &str) {
        if !self.rehearsal || crate::board_save::edit_revision::is_sync_folder(&self.dir) {
            assert_eq!(
                revision.split_once('|').map(|(_, checksum)| checksum),
                Some(archive_sha256),
                "Cloud revision must identify the verified archive bytes"
            );
        }
    }
}

fn run_host(session: &Session, scratch: &Path, clip: &Path, allowed: &HashSet<PathBuf>) {
    fs::create_dir(&session.dir).unwrap();
    let board = session.dir.join("shared.frame");
    let profile = scratch.join("profile");
    let initial = match save(&profile, &board, None, scene(clip, "initial"), allowed).unwrap() {
        Outcome::Saved(revision, None) => revision,
        _ => panic!("Could not create the initial board"),
    };
    let published = session.announce("initial.json", &board);
    session.verify_cloud_revision(&initial, &published.archive_sha256);
    println!(
        "Initial board {}. Waiting for peer.",
        published.archive_sha256
    );
    let ready = marker(&session.dir.join("peer-open.json"));
    session.verify_peer(&ready);
    assert_eq!(ready.archive_sha256, published.archive_sha256);

    assert!(matches!(
        save(
            &profile,
            &board,
            Some(&initial),
            scene(clip, "host edit"),
            allowed
        )
        .unwrap(),
        Outcome::Saved(_, None)
    ));
    let published = session.announce("host-saved.json", &board);
    let peer_copy = marker(&session.dir.join("peer-copy.json"));
    assert_eq!(peer_copy.machine, ready.machine);
    session.verify_peer(&peer_copy);
    let copy = session.dir.join("peer-copy.frame");
    wait_for_archive(&copy, &peer_copy.archive_sha256);
    assert_eq!(digest(&board), published.archive_sha256);
    check_copy(scratch, &board, "host edit");
    check_copy(scratch, &copy, "peer edit");

    let mut history = Versions::open(&profile).unwrap();
    let list = history.info(&board, "version-list", &Value::Null).unwrap();
    assert_eq!(list["versions"].as_array().unwrap().len(), 1);
    let id = list["versions"][0]["id"].as_str().unwrap();
    let (old, media) = history.restore(&board, id, scratch).unwrap();
    assert_eq!(old["elements"][1]["path"], "initial");
    let asset = media.join(old["elements"][0]["path"].as_str().unwrap());
    assert_eq!(fs::read(asset).unwrap(), MEDIA);
    assert_eq!(digest(&board), published.archive_sha256);
    session.announce("complete.json", &copy);
    println!(
        "Verified winning board {} and peer copy {}.",
        published.archive_sha256, peer_copy.archive_sha256
    );
}

fn run_peer(session: &Session, scratch: &Path, clip: &Path, allowed: &HashSet<PathBuf>) {
    let initial = marker(&session.dir.join("initial.json"));
    session.verify_peer(&initial);
    let board = session.dir.join("shared.frame");
    wait_for_archive(&board, &initial.archive_sha256);
    let opened = opening_revision(&board).unwrap();
    session.verify_cloud_revision(&opened, &initial.archive_sha256);
    check_copy(scratch, &board, "initial");
    let ready = session.announce("peer-open.json", &board);
    assert_eq!(ready.archive_sha256, initial.archive_sha256);

    let newer = marker(&session.dir.join("host-saved.json"));
    assert_eq!(newer.machine, initial.machine);
    assert_ne!(newer.archive_sha256, initial.archive_sha256);
    wait_for_archive(&board, &newer.archive_sha256);
    let profile = scratch.join("profile");
    assert!(matches!(
        save(
            &profile,
            &board,
            Some(&opened),
            scene(clip, "peer edit"),
            allowed
        )
        .unwrap(),
        Outcome::Conflict
    ));
    assert_eq!(digest(&board), newer.archive_sha256);
    let copy = session.dir.join("peer-copy.frame");
    assert!(matches!(
        save(&profile, &copy, None, scene(clip, "peer edit"), allowed).unwrap(),
        Outcome::Saved(_, None)
    ));
    let published = session.announce("peer-copy.json", &copy);
    let confirmed = marker(&session.dir.join("complete.json"));
    assert_eq!(confirmed.machine, initial.machine);
    assert_eq!(confirmed.archive_sha256, published.archive_sha256);
    assert_eq!(digest(&board), newer.archive_sha256);
    println!(
        "Stale edit rejected and peer copy {} verified by host.",
        published.archive_sha256
    );
}

fn machine_identity() -> String {
    // Hosted Windows guests can reuse the image's computer name. SMBIOS identifies the guest.
    if let Ok(info) = Command::new("powershell.exe")
        .args([
            "-NoProfile",
            "-NonInteractive",
            "-Command",
            "(Get-CimInstance Win32_ComputerSystemProduct -ErrorAction Stop).UUID",
        ])
        .output()
        && info.status.success()
        && let Ok(id) = Uuid::parse_str(String::from_utf8_lossy(&info.stdout).trim())
        && !id.is_nil()
        && id.as_u128() != u128::MAX
    {
        return format!("smbios:{id}");
    }

    let machine = RegKey::predef(HKEY_LOCAL_MACHINE);
    let names = machine
        .open_subkey(r"SYSTEM\CurrentControlSet\Control\ComputerName")
        .unwrap();
    let key = names
        .open_subkey("ActiveComputerName")
        .or_else(|_| names.open_subkey("ComputerName"))
        .unwrap();
    let name: String = key.get_value("ComputerName").unwrap();
    assert!(!name.is_empty(), "Windows machine name is required");
    let installation: String = machine
        .open_subkey(r"SOFTWARE\Microsoft\Cryptography")
        .and_then(|key| key.get_value("MachineGuid"))
        .unwrap_or_default();
    format!("windows:{}:{installation}", name.to_ascii_lowercase())
}

#[test]
#[ignore = "requires an explicit sync folder, session UUID, and host or peer role"]
fn cloud_pair_rejects_stale_save() {
    let root = fs::canonicalize(std::env::var_os("FRAME_TEST_CLOUD_ROOT").unwrap()).unwrap();
    assert!(root.is_dir());
    let id = Uuid::parse_str(&std::env::var("FRAME_TEST_CLOUD_SESSION").unwrap()).unwrap();
    let rehearsal = std::env::var("FRAME_TEST_CLOUD_REHEARSAL").as_deref() == Ok("1");
    assert!(
        rehearsal || crate::board_save::edit_revision::is_sync_folder(&root),
        "Choose a cloud folder registered with Windows"
    );
    let session = Session {
        dir: root.join(format!("Frame-Cloud-QA-{id}")),
        machine: hash(format!("{id}:{}", machine_identity()).as_bytes()),
        rehearsal,
    };
    println!(
        "{} session {id}",
        if rehearsal {
            "Local rehearsal"
        } else {
            "Two Windows clients"
        }
    );
    let scratch = tempfile::tempdir().unwrap();
    let clip = scratch.path().join("clip.mp4");
    fs::write(&clip, MEDIA).unwrap();
    let allowed = HashSet::from([clip.clone()]);
    let role = std::env::var("FRAME_TEST_CLOUD_ROLE").unwrap();
    match role.as_str() {
        "host" => run_host(&session, scratch.path(), &clip, &allowed),
        "peer" => run_peer(&session, scratch.path(), &clip, &allowed),
        _ => panic!("FRAME_TEST_CLOUD_ROLE must be host or peer"),
    }
    placeholder::verify_peer_hydration(&session, scratch.path(), &clip, &allowed, &role);
}
