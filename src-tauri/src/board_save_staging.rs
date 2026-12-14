use std::{fs::File, io, path::Path};
use tempfile::{Builder, NamedTempFile};
use uuid::Uuid;

pub(crate) struct StagedArchive {
    file: Option<NamedTempFile>,
    #[cfg(windows)]
    record: Option<journal::PendingArchive>,
}

fn archive_name(id: Uuid) -> String {
    format!(".frame-save-{id}.tmp")
}

impl StagedArchive {
    pub(crate) fn reap(directory: &Path, profile: Option<&Path>) {
        #[cfg(windows)]
        if let Some(profile) = profile {
            journal::reap(profile, directory);
        }
        #[cfg(not(windows))]
        let _ = (directory, profile);
    }

    pub(crate) fn new(directory: &Path, profile: Option<&Path>) -> io::Result<Self> {
        #[cfg(not(windows))]
        let _ = profile;
        let id = Uuid::new_v4();
        let file = Builder::new()
            .prefix(&archive_name(id))
            .rand_bytes(0)
            .tempfile_in(directory)?;
        #[cfg(windows)]
        let record = profile.and_then(|profile| journal::PendingArchive::new(profile, id, &file));
        Ok(Self {
            file: Some(file),
            #[cfg(windows)]
            record,
        })
    }

    pub(crate) fn path(&self) -> &Path {
        self.file.as_ref().expect("live archive").path()
    }

    pub(crate) fn as_file_mut(&mut self) -> &mut File {
        self.file.as_mut().expect("live archive").as_file_mut()
    }

    pub(crate) fn persist(&mut self, target: &Path, replace: bool) -> io::Result<File> {
        let temp = self.file.take().expect("live archive");
        let result = if replace {
            temp.persist(target)
        } else {
            temp.persist_noclobber(target)
        };
        match result {
            Ok(file) => Ok(file),
            Err(failure) => {
                self.file = Some(failure.file);
                Err(failure.error)
            }
        }
    }
}

#[cfg(windows)]
impl Drop for StagedArchive {
    fn drop(&mut self) {
        let Some(record) = self.record.take() else {
            return;
        };
        match self.file.take() {
            Some(file) => record.discard(file),
            None => record.clear(),
        }
    }
}

#[cfg(windows)]
mod journal {
    use super::*;
    use serde::{Deserialize, Serialize};
    use std::{
        fs::{self, OpenOptions},
        io::Read,
        os::windows::{
            fs::OpenOptionsExt,
            io::{AsRawHandle, FromRawHandle},
        },
        path::PathBuf,
    };
    use windows::Win32::{
        Foundation::HANDLE,
        Storage::FileSystem::{
            DELETE, FILE_ATTRIBUTE_REPARSE_POINT, FILE_DISPOSITION_INFO,
            FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES,
            FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FileDispositionInfo, ReOpenFile,
            SetFileInformationByHandle,
        },
    };

    #[derive(Deserialize, Serialize, PartialEq, Eq)]
    struct ArchiveId {
        volume: u32,
        file: (u32, u32),
        creation: (u32, u32),
    }

    impl ArchiveId {
        fn read(file: &File) -> windows::core::Result<Option<Self>> {
            let info = super::super::file_info(file)?;
            Ok(
                (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT.0 == 0).then_some(Self {
                    volume: info.dwVolumeSerialNumber,
                    file: (info.nFileIndexHigh, info.nFileIndexLow),
                    creation: (
                        info.ftCreationTime.dwHighDateTime,
                        info.ftCreationTime.dwLowDateTime,
                    ),
                }),
            )
        }
    }

    #[derive(Deserialize, Serialize)]
    struct Entry {
        directory: PathBuf,
        archive: ArchiveId,
    }

    const JOURNAL: &str = "pending-saves";

    pub(super) struct PendingArchive {
        path: PathBuf,
        owner: File,
    }

    impl PendingArchive {
        pub(super) fn new(profile: &Path, id: Uuid, file: &NamedTempFile) -> Option<Self> {
            let entry = Entry {
                directory: file.path().parent()?.to_path_buf(),
                archive: ArchiveId::read(file.as_file()).ok()??,
            };
            let folder = profile.join(JOURNAL);
            fs::create_dir_all(&folder).ok()?;
            let path = folder.join(id.to_string());
            let mut owner = OpenOptions::new()
                .read(true)
                .write(true)
                .create_new(true)
                .open(&path)
                .ok()?;
            if owner.lock().is_err() || serde_json::to_writer(&mut owner, &entry).is_err() {
                drop(owner);
                let _ = fs::remove_file(path);
                return None;
            }
            Some(Self { path, owner })
        }

        pub(super) fn discard(self, mut file: NamedTempFile) {
            file.disable_cleanup(true);
            let removed = unsafe {
                ReOpenFile(
                    HANDLE(file.as_file().as_raw_handle()),
                    DELETE.0,
                    FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                    Default::default(),
                )
                .map(|handle| mark_for_deletion(&File::from_raw_handle(handle.0)))
                .unwrap_or(false)
            };
            drop(file);
            // Keep the journal if the volume could not mark this file for deletion.
            if removed {
                self.clear();
            }
        }

        pub(super) fn clear(self) {
            drop(self.owner);
            let _ = fs::remove_file(self.path);
        }
    }

    pub(super) fn reap(profile: &Path, directory: &Path) {
        let Ok(pending) = fs::read_dir(profile.join(JOURNAL)) else {
            return;
        };
        let Ok(folder) = OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES.0)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS.0)
            .open(directory)
        else {
            return;
        };
        let Ok(device) = super::super::file_info(&folder) else {
            return;
        };
        for record in pending.flatten() {
            let Ok(id) = Uuid::parse_str(&record.file_name().to_string_lossy()) else {
                continue;
            };
            let Ok(mut owner) = OpenOptions::new()
                .read(true)
                .write(true)
                .open(record.path())
            else {
                continue;
            };
            if owner.try_lock().is_err() {
                continue;
            }
            let Ok(entry) = serde_json::from_reader::<_, Entry>(owner.by_ref().take(65_536)) else {
                continue;
            };
            if entry.directory != directory || entry.archive.volume != device.dwVolumeSerialNumber {
                continue;
            }
            if remove_abandoned(&directory.join(archive_name(id)), &entry.archive, &folder) {
                drop(owner);
                let _ = fs::remove_file(record.path());
            }
        }
    }

    fn remove_abandoned(path: &Path, expected: &ArchiveId, directory: &File) -> bool {
        let file = match OpenOptions::new()
            .access_mode((DELETE | FILE_READ_ATTRIBUTES).0)
            .custom_flags(FILE_FLAG_OPEN_REPARSE_POINT.0)
            .open(path)
        {
            Ok(file) => file,
            Err(e) => {
                return e.kind() == io::ErrorKind::NotFound
                    && super::super::file_info(directory)
                        .is_ok_and(|info| info.dwVolumeSerialNumber == expected.volume);
            }
        };
        let Ok(actual) = ArchiveId::read(&file) else {
            return false;
        };
        if actual
            .as_ref()
            .is_some_and(|id| id.volume != expected.volume)
        {
            return false;
        }
        if actual.as_ref() != Some(expected) {
            // An unrelated file now occupies this path. Never delete by name.
            return true;
        }
        mark_for_deletion(&file)
    }

    fn mark_for_deletion(file: &File) -> bool {
        let disposition = FILE_DISPOSITION_INFO { DeleteFile: true };
        unsafe {
            SetFileInformationByHandle(
                HANDLE(file.as_raw_handle()),
                FileDispositionInfo,
                (&raw const disposition).cast(),
                size_of::<FILE_DISPOSITION_INFO>() as u32,
            )
            .is_ok()
        }
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn reaps_only_abandoned_staging_files_created_by_frame() {
            fn abandon(directory: &Path, profile: &Path) -> PathBuf {
                let mut archive = StagedArchive::new(directory, Some(profile)).unwrap();
                let (file, path) = archive.file.take().unwrap().keep().unwrap();
                drop(file);
                drop(archive.record.take().unwrap());
                path
            }

            let root = tempfile::tempdir().unwrap();
            let profile = root.path().join("profile");
            let active = StagedArchive::new(root.path(), Some(&profile)).unwrap();
            let replaced = abandon(root.path(), &profile);
            fs::rename(&replaced, root.path().join("moved")).unwrap();
            fs::write(&replaced, b"kept from another writer").unwrap();
            let orphan = abandon(root.path(), &profile);
            let unrelated = root.path().join(archive_name(Uuid::new_v4()));
            fs::write(&unrelated, b"never tracked").unwrap();
            StagedArchive::reap(root.path(), Some(&profile));
            assert!(active.path().is_file());
            assert!(!orphan.exists());
            assert_eq!(fs::read(replaced).unwrap(), b"kept from another writer");
            assert_eq!(fs::read(unrelated).unwrap(), b"never tracked");
        }
    }
}
