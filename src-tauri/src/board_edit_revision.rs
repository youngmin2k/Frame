use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    fs::File,
    io::{self, Read, Seek},
    path::Path,
};

use super::{err, file_revision, revision};

pub(super) fn is_sync_folder(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use windows::{
            Win32::Storage::CloudFilters::{
                CF_SYNC_ROOT_BASIC_INFO, CF_SYNC_ROOT_INFO_BASIC, CfGetSyncRootInfoByPath,
            },
            core::HSTRING,
        };
        let mut info = CF_SYNC_ROOT_BASIC_INFO::default();
        unsafe {
            CfGetSyncRootInfoByPath(
                &HSTRING::from(path.as_os_str()),
                CF_SYNC_ROOT_INFO_BASIC,
                (&raw mut info).cast(),
                size_of::<CF_SYNC_ROOT_BASIC_INFO>() as u32,
                None,
            )
            .is_ok()
        }
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

pub(super) fn checksum(file: &mut File) -> io::Result<String> {
    file.rewind()?;
    let mut sha = Sha256::new();
    let mut buffer = [0; 128 * 1024];
    loop {
        let count = file.read(&mut buffer)?;
        if count == 0 {
            break;
        }
        sha.update(&buffer[..count]);
    }
    Ok(sha
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect())
}

pub(super) fn token(metadata: String, checksum: Option<&str>) -> String {
    match checksum {
        Some(sha) => format!("{metadata}|{sha}"),
        None => metadata,
    }
}

// Sync clients can update NTFS metadata after an unchanged archive has been
// opened or saved. Record the bytes of that version and use them only when
// the cheap revision check would otherwise report a conflict.
pub(crate) fn opening_revision(path: &Path) -> Result<String, String> {
    if path.parent().is_some_and(is_sync_folder) {
        if let Some((metadata, sha)) = stable_content_revision(path)? {
            return Ok(token(metadata, Some(&sha)));
        }
        return Err("The board changed or became unavailable while opening. Open it again.".into());
    }
    revision(path)?.ok_or("Board not found.".into())
}

fn stable_content_revision(path: &Path) -> Result<Option<(String, String)>, String> {
    // Reading an online-only file can hydrate it and change its NTFS metadata
    // during the first checksum. Require a stable read after that transition.
    match content_revision(path)? {
        stable @ Some(_) => Ok(stable),
        None => content_revision(path),
    }
}

fn content_revision(path: &Path) -> Result<Option<(String, String)>, String> {
    let mut file = match File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(err(e)),
    };
    let (before, _) = file_revision(&file)?;
    let sha = checksum(&mut file).map_err(err)?;
    let (after, _) = file_revision(&file)?;
    if before != after || revision(path)?.as_deref() != Some(&after) {
        return Ok(None);
    }
    Ok(Some((after, sha)))
}

pub(crate) struct ExpectedRevision<'a> {
    metadata: Option<Cow<'a, str>>,
    checksum: Option<&'a str>,
}

impl<'a> ExpectedRevision<'a> {
    pub(crate) fn new(token: Option<&'a str>) -> Self {
        let (metadata, checksum) = match token.and_then(|value| value.split_once('|')) {
            Some((metadata, checksum)) => (Some(metadata), Some(checksum)),
            None => (token, None),
        };
        Self {
            metadata: metadata.map(Cow::Borrowed),
            checksum,
        }
    }

    pub(super) fn is_new(&self) -> bool {
        self.metadata.is_none()
    }

    pub(crate) fn confirmed_token(&self) -> Option<String> {
        Some(token(self.metadata()?.to_owned(), self.checksum))
    }

    pub(crate) fn metadata(&self) -> Option<&str> {
        self.metadata.as_deref()
    }

    pub(crate) fn check(&mut self, path: &Path) -> Result<bool, String> {
        let current = revision(path)?;
        if current.as_deref() == self.metadata.as_deref() {
            return Ok(true);
        }
        let (Some(_), Some(expected)) = (current, self.checksum) else {
            return Ok(false);
        };
        if let Some((metadata, checksum)) = stable_content_revision(path)?
            && checksum == expected
        {
            self.metadata = Some(Cow::Owned(metadata));
            return Ok(true);
        }
        Ok(false)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, time::Duration};

    #[test]
    fn content_revision_accepts_sync_metadata_changes_and_rejects_changed_bytes() {
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("board.frame");
        fs::write(&path, b"first").unwrap();
        let (metadata, checksum) = content_revision(&path).unwrap().unwrap();
        let previous = token(metadata, Some(&checksum));
        let file = File::options().write(true).open(&path).unwrap();
        let adjusted_time = file.metadata().unwrap().modified().unwrap() - Duration::from_secs(2);
        file.set_modified(adjusted_time).unwrap();
        drop(file);

        let mut expected = ExpectedRevision::new(Some(&previous));
        assert_ne!(
            revision(&path).unwrap().as_deref(),
            expected.metadata.as_deref()
        );
        assert!(expected.check(&path).unwrap());
        assert_eq!(
            revision(&path).unwrap().as_deref(),
            expected.metadata.as_deref()
        );
        assert!(
            !ExpectedRevision::new(Some(previous.split_once('|').unwrap().0))
                .check(&path)
                .unwrap()
        );

        let replacement = root.path().join("second.frame");
        fs::write(&replacement, b"other").unwrap();
        fs::rename(&replacement, &path).unwrap();
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(adjusted_time)
            .unwrap();
        assert!(!expected.check(&path).unwrap());
    }
}
