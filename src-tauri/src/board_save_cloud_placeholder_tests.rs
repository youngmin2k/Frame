//! An opt-in Windows Cloud Files provider for disposable, online-only boards.
use super::*;
use std::{
    io::Write,
    ptr,
    sync::{
        OnceLock,
        atomic::{AtomicBool, AtomicUsize, Ordering},
    },
};
use windows::{
    Win32::{
        Foundation::{STATUS_CLOUD_FILE_NETWORK_UNAVAILABLE, STATUS_SUCCESS},
        Storage::{
            CloudFilters::*,
            FileSystem::{FILE_ATTRIBUTE_NORMAL, FILE_ATTRIBUTE_OFFLINE, GetFileAttributesW},
        },
    },
    core::{GUID, HSTRING, PCWSTR, w},
};

enum Archive {
    Local(Vec<u8>),
    Remote(RemoteArchive),
}

impl From<Vec<u8>> for Archive {
    fn from(bytes: Vec<u8>) -> Self {
        Self::Local(bytes)
    }
}

impl Archive {
    fn size(&self) -> usize {
        match self {
            Self::Local(bytes) => bytes.len(),
            Self::Remote(remote) => remote.size,
        }
    }

    fn bytes(&self) -> Option<&[u8]> {
        match self {
            Self::Local(bytes) => Some(bytes),
            Self::Remote(remote) => remote.fetch(),
        }
    }
}

struct RemoteArchive {
    directory: PathBuf,
    checksum: String,
    size: usize,
    cached: OnceLock<Vec<u8>>,
}

impl RemoteArchive {
    fn fetch(&self) -> Option<&[u8]> {
        if let Some(bytes) = self.cached.get() {
            return Some(bytes);
        }
        // The host keeps the archive outside the sync folder until it sees
        // this request from the Windows hydration callback.
        let mut request = tempfile::NamedTempFile::new_in(&self.directory).ok()?;
        request.write_all(self.checksum.as_bytes()).ok()?;
        match request.persist_noclobber(self.directory.join("cold-request")) {
            Ok(_) => {}
            Err(error) if error.error.kind() == io::ErrorKind::AlreadyExists => {}
            Err(_) => return None,
        }
        let source = self.directory.join("cold-source.frame");
        let deadline = Instant::now() + Duration::from_secs(35);
        while Instant::now() < deadline {
            if let Ok(file) = File::open(&source) {
                let mut bytes = Vec::with_capacity(self.size);
                if file
                    .take(self.size as u64 + 1)
                    .read_to_end(&mut bytes)
                    .is_ok()
                    && bytes.len() == self.size
                    && hash(&bytes) == self.checksum
                {
                    let _ = self.cached.set(bytes);
                    return self.cached.get().map(Vec::as_slice);
                }
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        None
    }
}

struct Delivery {
    archives: [Archive; 2],
    online: AtomicBool,
    available_bytes: AtomicUsize,
    completed: AtomicUsize,
    unavailable: AtomicUsize,
}

fn transfer(info: &CF_CALLBACK_INFO, offset: i64, length: i64, payload: Option<&[u8]>) -> bool {
    let operation = CF_OPERATION_INFO {
        StructSize: size_of::<CF_OPERATION_INFO>() as u32,
        Type: CF_OPERATION_TYPE_TRANSFER_DATA,
        ConnectionKey: info.ConnectionKey,
        TransferKey: info.TransferKey,
        RequestKey: info.RequestKey,
        ..Default::default()
    };
    let mut data = CF_OPERATION_PARAMETERS {
        ParamSize: (std::mem::offset_of!(CF_OPERATION_PARAMETERS, Anonymous)
            + size_of::<CF_OPERATION_PARAMETERS_0_0>()) as u32,
        Anonymous: CF_OPERATION_PARAMETERS_0 {
            TransferData: CF_OPERATION_PARAMETERS_0_0 {
                Flags: CF_OPERATION_TRANSFER_DATA_FLAG_NONE,
                CompletionStatus: if payload.is_some() {
                    STATUS_SUCCESS
                } else {
                    STATUS_CLOUD_FILE_NETWORK_UNAVAILABLE
                },
                Buffer: payload.map_or(ptr::null(), |bytes| bytes.as_ptr().cast()),
                Offset: offset,
                Length: length,
            },
        },
    };
    if let Err(error) = unsafe { CfExecute(&operation, &mut data) } {
        eprintln!("Cloud Files transfer failed: {error}");
        return false;
    }
    true
}

unsafe extern "system" fn fetch(
    info: *const CF_CALLBACK_INFO,
    params: *const CF_CALLBACK_PARAMETERS,
) {
    // Cloud Files supplies valid structures for the registered FETCH_DATA callback.
    let info = unsafe { &*info };
    let request = unsafe { (*params).Anonymous.FetchData };
    let delivery = unsafe { &*info.CallbackContext.cast::<Delivery>() };
    let mut offset = request.RequiredFileOffset;
    let mut length = request.RequiredLength;
    if delivery.online.load(Ordering::SeqCst)
        && info.FileIdentityLength == 1
        && let Ok(from) = usize::try_from(offset)
        && let Ok(size) = usize::try_from(length)
    {
        let index = usize::from(unsafe { *info.FileIdentity.cast::<u8>() });
        if let Some(bytes) = delivery.archives.get(index).and_then(Archive::bytes) {
            let end = from.saturating_add(size).min(bytes.len());
            let available = end.min(delivery.available_bytes.load(Ordering::SeqCst));
            if let Some(payload) = bytes.get(from..available).filter(|range| !range.is_empty()) {
                let sent = payload.len() as i64;
                if transfer(info, offset, sent, Some(payload)) {
                    delivery.completed.fetch_add(1, Ordering::SeqCst);
                    if available == end {
                        return;
                    }
                    offset += sent;
                    length -= sent;
                }
            }
        }
    }
    if transfer(info, offset, length, None) {
        delivery.unavailable.fetch_add(1, Ordering::SeqCst);
    }
}

const CALLBACKS: [CF_CALLBACK_REGISTRATION; 2] = [
    CF_CALLBACK_REGISTRATION {
        Type: CF_CALLBACK_TYPE_FETCH_DATA,
        Callback: Some(fetch),
    },
    CF_CALLBACK_REGISTRATION {
        Type: CF_CALLBACK_TYPE_NONE,
        Callback: None,
    },
];

struct Provider {
    root: HSTRING,
    delivery: Option<Box<Delivery>>,
    connection: Option<CF_CONNECTION_KEY>,
}

impl Provider {
    fn register(path: &Path, archives: [impl Into<Archive>; 2]) -> Self {
        fs::create_dir(path).unwrap();
        let root = HSTRING::from(path.as_os_str());
        let identity = Uuid::new_v4();
        let registration = CF_SYNC_REGISTRATION {
            StructSize: size_of::<CF_SYNC_REGISTRATION>() as u32,
            ProviderName: w!("Frame online-only QA"),
            ProviderVersion: w!("1"),
            SyncRootIdentity: identity.as_bytes().as_ptr().cast(),
            SyncRootIdentityLength: identity.as_bytes().len() as u32,
            ProviderId: GUID::from_u128(0xb3300892_4d7c_4d48_b1fc_300dd3ba0ad3),
            ..Default::default()
        };
        let mut policies = CF_SYNC_POLICIES {
            StructSize: size_of::<CF_SYNC_POLICIES>() as u32,
            ..Default::default()
        };
        policies.Hydration.Primary = CF_HYDRATION_POLICY_FULL;
        policies.Population.Primary = CF_POPULATION_POLICY_ALWAYS_FULL;
        unsafe { CfRegisterSyncRoot(&root, &registration, &policies, CF_REGISTER_FLAG_NONE) }
            .expect("Could not register the disposable Cloud Files folder");
        let mut provider = Self {
            root,
            delivery: Some(Box::new(Delivery {
                archives: archives.map(Into::into),
                online: AtomicBool::new(true),
                available_bytes: AtomicUsize::new(usize::MAX),
                completed: AtomicUsize::new(0),
                unavailable: AtomicUsize::new(0),
            })),
            connection: None,
        };
        let context = ptr::from_ref(provider.delivery()).cast();
        provider.connection = Some(
            unsafe {
                CfConnectSyncRoot(
                    &provider.root,
                    CALLBACKS.as_ptr(),
                    Some(context),
                    CF_CONNECT_FLAG_NONE,
                )
            }
            .expect("Could not connect the disposable Cloud Files provider"),
        );
        provider
    }

    fn delivery(&self) -> &Delivery {
        self.delivery.as_deref().unwrap()
    }

    fn create(&self, name: &str, index: u8) {
        let name = HSTRING::from(name);
        let mut placeholder = CF_PLACEHOLDER_CREATE_INFO {
            RelativeFileName: PCWSTR(name.as_ptr()),
            FileIdentity: ptr::from_ref(&index).cast(),
            FileIdentityLength: 1,
            Flags: CF_PLACEHOLDER_CREATE_FLAG_MARK_IN_SYNC,
            ..Default::default()
        };
        placeholder.FsMetadata.BasicInfo.FileAttributes = FILE_ATTRIBUTE_NORMAL.0;
        placeholder.FsMetadata.FileSize = self.delivery().archives[index as usize].size() as i64;
        unsafe {
            CfCreatePlaceholders(
                &self.root,
                std::slice::from_mut(&mut placeholder),
                CF_CREATE_FLAG_STOP_ON_ERROR,
                None,
            )
        }
        .unwrap();
        placeholder.Result.ok().unwrap();
    }

    fn cleanup(&mut self) -> windows::core::Result<()> {
        if let Some(connection) = self.connection {
            unsafe { CfDisconnectSyncRoot(connection) }?;
            self.connection = None;
        }
        if !self.root.is_empty() {
            unsafe { CfUnregisterSyncRoot(&self.root) }?;
            self.root = HSTRING::new();
        }
        Ok(())
    }
}

impl Drop for Provider {
    fn drop(&mut self) {
        if let Err(error) = self.cleanup() {
            if self.connection.is_some() {
                // A callback may still use the context if disconnection failed.
                let _ = self.delivery.take().map(Box::leak);
            }
            eprintln!("Could not clean up the Cloud Files fixture: {error}");
        }
    }
}

fn online_only(path: &Path) -> bool {
    let flags = unsafe { GetFileAttributesW(&HSTRING::from(path.as_os_str())) };
    assert_ne!(flags, u32::MAX, "Missing placeholder");
    flags & FILE_ATTRIBUTE_OFFLINE.0 != 0
}

fn dehydrate(path: &Path) {
    let handle = unsafe {
        CfOpenFileWithOplock(
            &HSTRING::from(path.as_os_str()),
            CF_OPEN_FILE_FLAG_WRITE_ACCESS | CF_OPEN_FILE_FLAG_EXCLUSIVE,
        )
    }
    .unwrap();
    let result = unsafe { CfDehydratePlaceholder(handle, 0, -1, CF_DEHYDRATE_FLAG_NONE, None) };
    unsafe { CfCloseHandle(handle) };
    result.unwrap();
    assert!(online_only(path));
}

pub(super) fn verify_peer_hydration(
    session: &Session,
    scratch: &Path,
    clip: &Path,
    allowed: &HashSet<PathBuf>,
    role: &str,
) {
    let published_path = session.dir.join("cold-source.frame");
    let request_path = session.dir.join("cold-request");
    if role == "host" {
        let private = scratch.join("cold.frame");
        board_bundle::save(&private, scene(clip, "loaded on demand"), allowed).unwrap();
        assert!(!published_path.exists());
        let offer = session.announce("cold-offer.json", &private);
        wait_for(&request_path, |request| {
            (request == offer.archive_sha256.as_bytes()).then_some(())
        });
        let mut export = tempfile::NamedTempFile::new_in(&session.dir).unwrap();
        io::copy(&mut File::open(private).unwrap(), export.as_file_mut()).unwrap();
        export.persist_noclobber(&published_path).unwrap();
        let received = marker(&session.dir.join("cold-received.json"));
        session.verify_peer(&received);
        assert_eq!(received.archive_bytes, offer.archive_bytes);
        assert_eq!(received.archive_sha256, offer.archive_sha256);
        println!(
            "Verified on-demand cloud board {} from host.",
            offer.archive_sha256
        );
        return;
    }

    let offer = marker(&session.dir.join("cold-offer.json"));
    session.verify_peer(&offer);
    assert!((1..=1024 * 1024).contains(&offer.archive_bytes));
    assert!(!published_path.exists());
    assert!(!request_path.exists());
    let sync = scratch.join("cold-placeholder");
    let mut provider = Provider::register(
        &sync,
        [
            Archive::Remote(RemoteArchive {
                directory: session.dir.clone(),
                checksum: offer.archive_sha256.clone(),
                size: offer.archive_bytes as usize,
                cached: OnceLock::new(),
            }),
            Archive::Local(Vec::new()),
        ],
    );
    provider.create("cold.frame", 0);
    let board = sync.join("cold.frame");
    assert!(online_only(&board));
    assert_eq!(provider.delivery().completed.load(Ordering::SeqCst), 0);
    let revision = opening_revision(&board).unwrap();
    assert_eq!(revision.split_once('|').unwrap().1, offer.archive_sha256);
    check_copy(scratch, &board, "loaded on demand");
    assert!(request_path.is_file());
    assert!(!online_only(&board));
    assert!(provider.delivery().completed.load(Ordering::SeqCst) > 0);
    session.announce("cold-received.json", &board);
    provider.cleanup().unwrap();
    assert!(!crate::board_save::edit_revision::is_sync_folder(&sync));
    println!(
        "Verified on-demand cloud board {} from peer.",
        offer.archive_sha256
    );
}

#[test]
#[ignore = "registers a disposable NTFS Cloud Files sync root and provider"]
fn online_only_cloud_revision_protects_local_and_remote_edits() {
    const REMOTE_MEDIA: &[u8] = b"replacement clip from the other client";
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path();
    let profile = root.join("profile");
    let clip = root.join("clip.mp4");
    fs::write(&clip, MEDIA).unwrap();
    let allowed = HashSet::from([clip.clone()]);
    let original = root.join("original.frame");
    let remote = root.join("remote.frame");
    let remote_clip = root.join("replacement").join("clip.mp4");
    fs::create_dir(remote_clip.parent().unwrap()).unwrap();
    fs::write(&remote_clip, REMOTE_MEDIA).unwrap();
    board_bundle::save(&original, scene(&clip, "original"), &allowed).unwrap();
    board_bundle::save(
        &remote,
        scene(&remote_clip, "remote edit"),
        &HashSet::from([remote_clip]),
    )
    .unwrap();
    let original_hash = digest(&original);
    let remote_hash = digest(&remote);
    let sync = root.join("online");
    let mut provider = Provider::register(
        &sync,
        [fs::read(original).unwrap(), fs::read(remote).unwrap()],
    );
    assert!(crate::board_save::edit_revision::is_sync_folder(&sync));
    let board = sync.join("shared.frame");
    provider.create("shared.frame", 0);
    assert!(online_only(&board));
    assert_eq!(provider.delivery().completed.load(Ordering::SeqCst), 0);
    let opened = opening_revision(&board).unwrap();
    assert_eq!(opened.split_once('|').unwrap().1, original_hash);
    let packages = PackageCache::default();
    let paths = Allowed::default();
    let (data, lease) = packages.open(&board, root, paths.clone()).unwrap();
    let (lease, directory) = lease.unwrap();
    assert!(ExpectedRevision::new(Some(&opened)).check(&board).unwrap());
    assert_eq!(data["elements"][1]["path"], "original");
    let clip = directory.join(data["elements"][0]["path"].as_str().unwrap());
    assert_eq!(fs::read(&clip).unwrap(), MEDIA);
    let allowed = HashSet::from([clip.clone()]);
    fs::remove_file(root.join("clip.mp4")).unwrap();
    assert!(!online_only(&board));
    assert!(provider.delivery().completed.load(Ordering::SeqCst) > 0);

    dehydrate(&board);
    provider.delivery().online.store(false, Ordering::SeqCst);
    let result = save(
        &profile,
        &board,
        Some(&opened),
        scene(&clip, "resumed"),
        &allowed,
    );
    assert!(result.is_err(), "Do not replace an unavailable placeholder");
    assert!(online_only(&board));
    assert_eq!(fs::read_dir(&sync).unwrap().count(), 1);
    provider.delivery().online.store(true, Ordering::SeqCst);
    let opened = match save(
        &profile,
        &board,
        Some(&opened),
        scene(&clip, "resumed"),
        &allowed,
    )
    .unwrap()
    {
        Outcome::Saved(revision, None) => revision,
        Outcome::Saved(_, Some(warning)) => panic!("Resume lost the previous version: {warning}"),
        Outcome::Conflict => panic!("Hydration left the original archive in conflict"),
    };
    check_copy(root, &board, "resumed");

    // The provider delivers a newer version at the old path, with only metadata
    // on disk. An unavailable provider must leave the old editing token stale.
    let next = sync.join("newer.frame");
    provider.create("newer.frame", 1);
    fs::rename(next, &board).unwrap();
    assert!(online_only(&board));
    provider.delivery().online.store(false, Ordering::SeqCst);
    let unavailable = opening_revision(&board).unwrap_err();
    let interrupted = save(
        &profile,
        &board,
        Some(&opened),
        scene(&clip, "local edit"),
        &allowed,
    );
    assert!(interrupted.is_err());
    assert!(provider.delivery().unavailable.load(Ordering::SeqCst) > 0);
    assert!(online_only(&board));
    assert_eq!(fs::read_dir(&sync).unwrap().count(), 1);
    let copy = root.join("local-copy.frame");
    assert!(matches!(
        save(&profile, &copy, None, scene(&clip, "local edit"), &allowed).unwrap(),
        Outcome::Saved(_, None)
    ));
    check_copy(root, &copy, "local edit");

    provider.delivery().online.store(true, Ordering::SeqCst);
    assert!(matches!(
        save(
            &profile,
            &board,
            Some(&opened),
            scene(&clip, "local edit"),
            &allowed
        )
        .unwrap(),
        Outcome::Conflict
    ));
    assert_eq!(digest(&board), remote_hash);
    let latest = opening_revision(&board).unwrap();
    assert_eq!(latest.split_once('|').unwrap().1, remote_hash);
    let (data, replacement) = packages.open(&board, root, paths).unwrap();
    let (replacement, directory) = replacement.unwrap();
    assert_eq!(data["elements"][1]["path"], "remote edit");
    let remote_clip = directory.join(data["elements"][0]["path"].as_str().unwrap());
    assert_ne!(remote_clip, clip);
    assert_eq!(fs::read(&remote_clip).unwrap(), REMOTE_MEDIA);
    assert_eq!(fs::read(&clip).unwrap(), MEDIA);
    assert!(matches!(
        save(
            &profile,
            &board,
            Some(&latest),
            scene(&remote_clip, "merged"),
            &HashSet::from([remote_clip])
        )
        .unwrap(),
        Outcome::Saved(_, None)
    ));
    let (merged, folder) = board_bundle::open(&board, root).unwrap();
    assert_eq!(merged["elements"][1]["path"], "merged");
    assert_eq!(
        fs::read(
            folder
                .unwrap()
                .join(merged["elements"][0]["path"].as_str().unwrap())
        )
        .unwrap(),
        REMOTE_MEDIA
    );
    packages.release(lease).unwrap();
    packages.release(replacement).unwrap();
    let mut history = Versions::open(&profile).unwrap();
    let list = history.info(&board, "version-list", &Value::Null).unwrap();
    let entries = list["versions"].as_array().unwrap();
    let mut restored = std::collections::HashMap::new();
    for entry in entries {
        let (old, media) = history
            .restore(&board, entry["id"].as_str().unwrap(), root)
            .unwrap();
        let note = old["elements"][1]["path"].as_str().unwrap().to_owned();
        let bytes = fs::read(media.join(old["elements"][0]["path"].as_str().unwrap())).unwrap();
        assert!(restored.insert(note, bytes).is_none());
    }
    assert_eq!(
        restored,
        std::collections::HashMap::from([
            ("original".into(), MEDIA.to_vec()),
            ("remote edit".into(), REMOTE_MEDIA.to_vec()),
        ])
    );
    provider.cleanup().unwrap();
    assert!(!crate::board_save::edit_revision::is_sync_folder(&sync));
    println!(
        "Offline open: {unavailable}. Original {original_hash}; remote {remote_hash}; verified copy and Versions."
    );
}

#[test]
#[ignore = "registers a disposable NTFS Cloud Files sync root and provider"]
fn online_only_cloud_revision_rejects_an_incomplete_transfer() {
    let scratch = tempfile::tempdir().unwrap();
    let root = scratch.path();
    let clip = root.join("clip.mp4");
    let bytes = (0..256 * 1024)
        .map(|value| (value % 251) as u8)
        .collect::<Vec<_>>();
    fs::write(&clip, &bytes).unwrap();
    let archive = root.join("fixture.frame");
    let allowed = HashSet::from([clip.clone()]);
    board_bundle::save(&archive, scene(&clip, "original"), &allowed).unwrap();
    let data = fs::read(archive).unwrap();
    assert!(data.len() > 128 * 1024);
    let checksum = hash(&data);
    let sync = root.join("online");
    let mut provider = Provider::register(&sync, [data, Vec::new()]);
    provider.create("partial.frame", 0);
    let board = sync.join("partial.frame");
    provider
        .delivery()
        .available_bytes
        .store(4096, Ordering::SeqCst);
    let failure = opening_revision(&board).unwrap_err();
    assert!(provider.delivery().completed.load(Ordering::SeqCst) > 0);
    assert!(provider.delivery().unavailable.load(Ordering::SeqCst) > 0);
    assert!(online_only(&board));
    assert!(matches!(
        save(
            &root.join("profile"),
            &board,
            None,
            scene(&clip, "overwrite"),
            &allowed
        )
        .unwrap(),
        Outcome::Conflict
    ));

    provider
        .delivery()
        .available_bytes
        .store(usize::MAX, Ordering::SeqCst);
    let revision = opening_revision(&board).unwrap();
    assert_eq!(revision.split_once('|').unwrap().1, checksum);
    let (data, folder) = board_bundle::open(&board, root).unwrap();
    assert_eq!(data["elements"][1]["path"], "original");
    let media = folder
        .unwrap()
        .join(data["elements"][0]["path"].as_str().unwrap());
    assert_eq!(fs::read(media).unwrap(), bytes);
    provider.cleanup().unwrap();
    assert!(!crate::board_save::edit_revision::is_sync_folder(&sync));
    println!("Partial hydration: {failure}. Retried and verified {checksum}.");
}
