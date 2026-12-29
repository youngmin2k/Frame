use crate::{err, model_assets, scene};
use serde_json::Value;
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File},
    io::{self, BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Instant,
};
use tempfile::{Builder, TempDir};
use uuid::Uuid;
use zip::{CompressionMethod, ZipArchive, ZipWriter, result::ZipError, write::SimpleFileOptions};

const MANIFEST: &str = "scene.json";
const LIBRARY_MANIFEST_LIMIT: u64 = 64 * 1024 * 1024;

fn elements_mut(data: &mut Value) -> Result<&mut Vec<Value>, String> {
    data.get_mut("elements")
        .and_then(Value::as_array_mut)
        .ok_or_else(|| "This file is not a Frame board.".into())
}

pub(crate) fn external_reference(element: &Value) -> bool {
    let path = element["path"].as_str().unwrap_or_default();
    matches!(element["type"].as_str(), Some("text" | "drawing"))
        || path.starts_with("data:image/")
        || scene::web_url(path).is_some()
}

pub(crate) fn asset_name(name: &str) -> Result<PathBuf, String> {
    let mut segments = name.split('/');
    if segments.next() != Some("assets") {
        return Err(format!("Invalid packaged asset path: {name}"));
    }
    let mut path = PathBuf::from("assets");
    let mut count = 0;
    for part in segments {
        let reserved = part
            .split('.')
            .next()
            .unwrap_or_default()
            .to_ascii_uppercase();
        if part.is_empty()
            || part == "."
            || part == ".."
            || part.ends_with(['.', ' '])
            || part.contains(['\\', ':', '*', '?', '"', '<', '>', '|'])
            || part.chars().any(char::is_control)
            || matches!(
                reserved.as_str(),
                "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
            )
            || (reserved.starts_with("COM") || reserved.starts_with("LPT"))
                && matches!(
                    reserved.get(3..),
                    Some("1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
                )
        {
            return Err(format!("Invalid packaged asset path: {name}"));
        }
        path.push(part);
        count += 1;
    }
    if count < 2 {
        return Err(format!("Invalid packaged asset path: {name}"));
    }
    Ok(path)
}

// Windows can report a successful seek to the wrong offset after a volume is
// detached. Check offsets before ZIP finalizes an entry using that position.
struct ArchiveWriter<W> {
    inner: W,
    position: u64,
    length: u64,
    failed: bool,
}

impl<W> ArchiveWriter<W> {
    fn new(inner: W) -> Self {
        Self {
            inner,
            position: 0,
            length: 0,
            failed: false,
        }
    }

    fn access<T>(&mut self, operation: impl FnOnce(&mut W) -> io::Result<T>) -> io::Result<T> {
        // ZIP retries finalization on drop. A failed header update can leave its
        // file cursor before the current entry's data, so block any further I/O.
        if self.failed {
            return Err(io::Error::other("An earlier archive operation failed."));
        }
        let result = operation(&mut self.inner);
        if let Err(error) = &result {
            self.failed = error.kind() != io::ErrorKind::Interrupted;
        }
        result
    }
}

impl<W: Write> Write for ArchiveWriter<W> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        let written = self.access(|sink| match sink.write(bytes)? {
            0 if !bytes.is_empty() => Err(io::ErrorKind::WriteZero.into()),
            written => Ok(written),
        })?;
        self.position += written as u64;
        self.length = self.length.max(self.position);
        Ok(written)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.access(Write::flush)
    }
}

impl<W: Seek> Seek for ArchiveWriter<W> {
    fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
        let expected = match from {
            SeekFrom::Start(offset) => Some(offset),
            SeekFrom::Current(offset) => self.position.checked_add_signed(offset),
            SeekFrom::End(offset) => self.length.checked_add_signed(offset),
        };
        let actual = self.access(|sink| {
            let actual = sink.seek(from)?;
            if expected != Some(actual) {
                return Err(io::Error::other(
                    "The archive position changed while saving. Check the destination drive and try again.",
                ));
            }
            Ok(actual)
        })?;
        self.position = actual;
        Ok(actual)
    }
}

fn archive_write_error(error: ZipError) -> String {
    match error {
        ZipError::Io(error) => err(error),
        error => err(error),
    }
}

const CANCEL_COPY_CHUNK: usize = 256 * 1024;

fn check_cancel(cancel: Option<&AtomicBool>) -> Result<(), String> {
    if cancel.is_some_and(|flag| flag.load(Ordering::Relaxed)) {
        return Err(crate::jobs::CANCELLED.into());
    }
    Ok(())
}

fn write_asset(
    zip: &mut ZipWriter<impl Write + Seek>,
    source: &Path,
    name: &str,
    cancel: Option<&AtomicBool>,
) -> Result<(), String> {
    check_cancel(cancel)?;
    asset_name(name)?;
    let mut file = File::open(source)
        .map_err(|error| format!("Could not include {}: {error}", source.display()))?;
    let size = file.metadata().map_err(err)?.len();
    check_cancel(cancel)?;
    zip.start_file(
        name,
        SimpleFileOptions::default()
            .compression_method(CompressionMethod::Stored)
            .large_file(size >= u32::MAX as u64),
    )
    .map_err(archive_write_error)?;
    if copy_asset_bytes(&mut file, zip, size, cancel)? != size {
        return Err(format!("Media changed while saving: {}", source.display()));
    }
    Ok(())
}

fn copy_asset_bytes(
    reader: &mut impl Read,
    writer: &mut impl Write,
    size: u64,
    cancel: Option<&AtomicBool>,
) -> Result<u64, String> {
    check_cancel(cancel)?;
    if cancel.is_none() {
        return copy_bytes(reader, writer, size);
    }
    let mut buffered = BufWriter::with_capacity(128 * 1024, writer);
    let mut buffer = vec![0u8; CANCEL_COPY_CHUNK];
    let mut written = 0u64;
    loop {
        check_cancel(cancel)?;
        let count = reader.read(&mut buffer).map_err(err)?;
        if count == 0 {
            break;
        }
        buffered.write_all(&buffer[..count]).map_err(err)?;
        written += count as u64;
    }
    check_cancel(cancel)?;
    buffered.flush().map_err(err)?;
    Ok(written)
}

pub(crate) fn media_layout(path: &Path) -> Result<Vec<(PathBuf, String)>, String> {
    inspect_layout(path, &mut Vec::new())
}

fn inspect_layout(path: &Path, missing: &mut Vec<String>) -> Result<Vec<(PathBuf, String)>, String> {
    let mut files = vec![(path.to_path_buf(), path.to_path_buf())];
    files.extend(model_assets::dependencies(path, missing)?);

    // Preserve model-relative paths, including resources in a sibling directory.
    let mut root = path
        .parent()
        .ok_or("The media path has no parent folder.")?;
    while files
        .iter()
        .any(|(_, location)| !location.starts_with(root))
    {
        root = root
            .parent()
            .ok_or("Linked model files must be on the same drive.")?;
    }
    let mut locations = HashMap::new();
    let mut layout = Vec::new();
    for (source, location) in files {
        let relative = location.strip_prefix(root).map_err(err)?;
        let name = relative.to_string_lossy().replace('\\', "/");
        if let Some(existing) = locations.insert(name.to_lowercase(), source.clone()) {
            if fs::canonicalize(existing).map_err(err)? != fs::canonicalize(&source).map_err(err)? {
                return Err(format!(
                    "Two model resources have the same path: {}",
                    relative.display()
                ));
            }
        } else {
            layout.push((source, name));
        }
    }
    Ok(layout)
}

pub(crate) fn health(data: &Value, allowed: &HashSet<PathBuf>) -> Result<Value, String> {
    let elements = data["elements"].as_array().ok_or("Invalid board.")?;
    let mut inspected = HashSet::new();
    let mut local = Vec::new();
    let mut online = Vec::new();
    let mut offline = Vec::new();
    let mut missing = Vec::new();
    let mut textures = Vec::new();
    let mut manifest = ByteCount(0);
    serde_json::to_writer(&mut manifest, data).map_err(err)?;
    let mut archive = manifest.0;
    let mut bytes = 0_u64;
    for element in elements {
        if matches!(element["type"].as_str(), Some("text" | "drawing")) {
            continue;
        }
        let path = element["path"].as_str().unwrap_or_default();
        let preview = scene::offline_preview(&element["offlinePreview"]);
        if let Some(preview) = preview {
            bytes = bytes.saturating_add(preview.len() as u64);
            offline.push(serde_json::json!({"path": path, "bytes": preview.len()}));
        }
        if scene::web_url(path).is_some() {
            if preview.is_none() || element["type"] != "image" {
                online.push(path);
            }
            continue;
        }
        if path.starts_with("data:image/") {
            bytes = bytes.saturating_add(path.len() as u64);
            local.push(serde_json::json!({ "path": "Clipboard image", "bytes": path.len() }));
            continue;
        }
        let source = Path::new(path);
        if !inspected.insert(source) {
            continue;
        }
        let result = (|| {
            if !allowed.contains(source) || !source.is_file() {
                return Err("File is missing or unavailable.".to_owned());
            }
            let mut unavailable = Vec::new();
            let layout = inspect_layout(source, &mut unavailable)?;
            textures.extend(unavailable.into_iter().map(|name| serde_json::json!({"path":path,"name":name})));
            layout
                .into_iter()
                .try_fold(0_u64, |size, (file, _)| {
                    Ok(size.saturating_add(fs::metadata(file).map_err(err)?.len()))
                })
        })();
        match result {
            Ok(size) => {
                bytes = bytes.saturating_add(size);
                archive = archive.saturating_add(size);
                local.push(serde_json::json!({ "path":path, "bytes":size }));
            }
            Err(reason) => {
                missing.push(serde_json::json!({ "path":path, "reason":reason }));
            }
        }
    }
    Ok(
        serde_json::json!({ "local":local, "online":online, "offline":offline, "missing":missing, "textures":textures, "estimatedBytes":bytes, "estimatedArchiveBytes":archive }),
    )
}

pub(crate) fn relink(
    root: &Path,
    missing: &Value,
) -> Result<(Vec<(String, PathBuf)>, usize, usize), String> {
    fn key(path: &Path) -> Option<String> {
        let name = path.file_name()?.to_str()?;
        scene::media_kind(name)?;
        Some(name.to_lowercase())
    }

    let paths = missing
        .as_array()
        .ok_or("Invalid list of missing references.")?;
    let targets: Vec<_> = paths
        .iter()
        .filter_map(Value::as_str)
        .filter_map(|path| Some((path, key(Path::new(path))?)))
        .collect();
    let mut matches = HashMap::new();
    for (_, name) in &targets {
        matches.insert(name.clone(), Vec::new());
    }
    let mut directories = vec![root.to_path_buf()];
    let mut entries = 0;
    while let Some(directory) = directories.pop() {
        for entry in fs::read_dir(directory).map_err(err)? {
            let entry = entry.map_err(err)?;
            entries += 1;
            if entries > 100_000 {
                return Err("Choose a smaller folder to relink the missing references.".into());
            }
            let kind = entry.file_type().map_err(err)?;
            #[cfg(windows)]
            {
                use std::os::windows::fs::MetadataExt;
                if entry.metadata().map_err(err)?.file_attributes() & 0x400 != 0 {
                    continue;
                }
            }
            let path = entry.path();
            if kind.is_dir() {
                directories.push(path);
            } else if kind.is_file() {
                if let Some(candidates) = key(&path).and_then(|name| matches.get_mut(&name)) {
                    if candidates.len() < 2 {
                        candidates.push(path);
                    }
                }
            }
        }
    }
    let mut found = Vec::new();
    let mut ambiguous = 0;
    let mut unmatched = paths.len() - targets.len();
    for (original, name) in targets {
        match matches[&name].as_slice() {
            [path] => found.push((original.to_owned(), path.clone())),
            [] => unmatched += 1,
            _ => ambiguous += 1,
        }
    }
    Ok((found, ambiguous, unmatched))
}

#[cfg(test)]
pub fn save(path: &Path, data: Value, allowed: &HashSet<PathBuf>) -> Result<(), String> {
    stage(path, data, allowed, None)?.persist(path, true).map(drop).map_err(err)
}

#[cfg(all(test, windows))]
pub(crate) mod stage_test {
    use super::Path;
    use std::cell::RefCell;

    type Checkpoint = Box<dyn FnOnce(&Path)>;
    thread_local! {
        static PARTIAL_ARCHIVE: RefCell<Option<Checkpoint>> = const { RefCell::new(None) };
    }

    pub(crate) fn after_first_asset(checkpoint: impl FnOnce(&Path) + 'static) {
        PARTIAL_ARCHIVE.with(|slot| assert!(slot.replace(Some(Box::new(checkpoint))).is_none()));
    }

    pub(super) fn take() -> Option<Checkpoint> {
        PARTIAL_ARCHIVE.with(|slot| slot.take())
    }
}

#[cfg(test)]
pub(crate) fn stage(
    path: &Path,
    data: Value,
    allowed: &HashSet<PathBuf>,
    profile: Option<&Path>,
) -> Result<crate::board_save::StagedArchive, String> {
    stage_with_cancel(path, data, allowed, profile, None)
}

pub(crate) fn stage_with_cancel(
    path: &Path,
    mut data: Value,
    allowed: &HashSet<PathBuf>,
    profile: Option<&Path>,
    cancel: Option<&AtomicBool>,
) -> Result<crate::board_save::StagedArchive, String> {
    check_cancel(cancel)?;
    // Let the temp file clean itself up through the resolved path if a drive
    // alias disappears while this package is being written.
    let parent = crate::board_save::save_directory(path)?;
    crate::board_save::StagedArchive::reap(&parent, profile);
    let video_deadline = std::env::var_os("FRAME_VIDEO_OPTIMIZE")
        .is_some()
        .then(|| Instant::now() + crate::video_optimize::save_budget());
    let mut entries = Vec::new();
    let mut required = 4096_u64;
    let mut assets = HashMap::<PathBuf, String>::new();
    let mut optimized_videos = HashMap::<PathBuf, Option<PathBuf>>::new();
    for element in elements_mut(&mut data)? {
        check_cancel(cancel)?;
        if external_reference(element) {
            continue;
        }
        let raw = element["path"]
            .as_str()
            .ok_or("A board item is missing its source.")?;
        let source = Path::new(raw);
        if !source.is_file() {
            return Err(format!(
                "Cannot package missing media: {}",
                source.display()
            ));
        }
        if !allowed.contains(source) {
            return Err(format!(
                "Open or import the media before saving: {}",
                source.display()
            ));
        }
        let key = source.to_path_buf();
        let name = match assets.get(&key) {
            Some(name) => name.clone(),
            None => {
                let prefix = format!("assets/{}", Uuid::new_v4());
                let layout = media_layout(source)?;
                let name = format!("{prefix}/{}", layout.first().ok_or("Missing media.")?.1);
                let packed_source = if element["type"].as_str() == Some("video")
                    && let Some(deadline) = video_deadline
                {
                    match optimized_videos.get(&key) {
                        Some(value) => value.clone(),
                        None => {
                            check_cancel(cancel)?;
                            let value = profile.and_then(|profile| {
                                crate::video_optimize::optimized_copy_until_cancellable(
                                    profile, source, deadline, cancel,
                                )
                            });
                            check_cancel(cancel)?;
                            optimized_videos.insert(key.clone(), value.clone());
                            value
                        }
                    }
                } else {
                    None
                };
                for (file, relative) in layout {
                    let entry = format!("{prefix}/{relative}");
                    let actual = match &packed_source {
                        Some(optimized) if file.as_path() == source => optimized.as_path(),
                        _ => file.as_path(),
                    };
                    let bytes = fs::metadata(actual).map_err(err)?.len();
                    required = required.saturating_add(bytes.saturating_add(256 + 2 * entry.len() as u64));
                    entries.push((actual.to_path_buf(), entry));
                }
                assets.insert(key, name.clone());
                name
            }
        };
        element["path"] = name.into();
    }
    data["packageVersion"] = 1.into();
    // The old board is still present until commit. Budget the whole new archive,
    // counting shared assets once and including data URLs in the manifest.
    let mut manifest_size = ByteCount(0);
    serde_json::to_writer(&mut manifest_size, &data).map_err(err)?;
    crate::board_save::check_space(required.saturating_add(manifest_size.0), crate::board_save::free_space(&parent))?;
    check_cancel(cancel)?;
    let mut temp = crate::board_save::StagedArchive::new(&parent, profile).map_err(err)?;
    #[cfg(all(test, windows))]
    let mut checkpoint = stage_test::take().map(|pause| (pause, temp.path().to_path_buf()));
    let mut zip = ZipWriter::new(ArchiveWriter::new(temp.as_file_mut()));
    for (source, name) in &entries {
        check_cancel(cancel)?;
        write_asset(&mut zip, source, name, cancel)?;
        #[cfg(all(test, windows))]
        if let Some((pause, path)) = checkpoint.take() {
            pause(&path);
        }
    }
    check_cancel(cancel)?;
    zip.start_file(
        MANIFEST,
        SimpleFileOptions::default()
            .compression_method(CompressionMethod::Stored)
            .large_file(true),
    )
    .map_err(archive_write_error)?;
    // Coalesce JSON's many tiny writes while keeping the manifest streaming.
    // Flush explicitly so a final write error cannot replace a good board.
    {
        let mut manifest = BufWriter::with_capacity(64 * 1024, &mut zip);
        serde_json::to_writer(&mut manifest, &data).map_err(err)?;
        manifest.flush().map_err(err)?;
    }
    check_cancel(cancel)?;
    zip.finish().map_err(archive_write_error)?.inner.sync_all().map_err(err)?;
    {
        let mut archive = ZipArchive::new(BufReader::new(temp.as_file_mut())).map_err(err)?;
        if archive.len() != entries.len() + 1 {
            return Err("Could not verify all board entries.".into());
        }
        let mut manifest = archive.by_name(MANIFEST).map_err(err)?;
        if io::copy(&mut manifest, &mut io::sink()).map_err(err)? != manifest_size.0 {
            return Err("Could not verify the board manifest.".into());
        }
    }
    check_cancel(cancel)?;
    Ok(temp)
}

struct ByteCount(u64);

impl Write for ByteCount {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0 += bytes.len() as u64;
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> { Ok(()) }
}

#[cfg(test)]
pub fn open(path: &Path, cache: &Path) -> Result<(Value, Option<PathBuf>), String> {
    open_items(path, cache, None)
}

pub(crate) fn manifest(path: &Path) -> Result<(Value, bool), String> {
    let mut input = BufReader::new(File::open(path).map_err(err)?);
    if !input.fill_buf().map_err(err)?.starts_with(b"PK\x03\x04") {
        if input.get_ref().metadata().map_err(err)?.len() > LIBRARY_MANIFEST_LIMIT {
            return Err("The board manifest is too large to index.".into());
        }
        return Ok((serde_json::from_reader(input).map_err(err)?, false));
    }
    let mut zip = ZipArchive::new(input).map_err(err)?;
    let scene = zip.by_name(MANIFEST).map_err(err)?;
    if scene.size() > LIBRARY_MANIFEST_LIMIT {
        return Err("The board manifest is too large to index.".into());
    }
    let data: Value = serde_json::from_reader(BufReader::new(scene)).map_err(err)?;
    if data["packageVersion"].as_u64() != Some(1) {
        return Err("This packaged board requires a compatible version of Frame.".into());
    }
    Ok((data, true))
}

pub(crate) fn read_asset(path: &Path, name: &str, limit: u64) -> Result<Vec<u8>, String> {
    asset_name(name)?;
    let mut zip = ZipArchive::new(File::open(path).map_err(err)?).map_err(err)?;
    let mut entry = zip.by_name(name).map_err(err)?;
    if !entry.is_file()
        || entry.is_symlink()
        || entry.size() > limit
        || entry.compression() != CompressionMethod::Stored
    {
        return Err("This packaged asset cannot be read for preview.".into());
    }
    let mut data = Vec::with_capacity(entry.size() as usize);
    entry.read_to_end(&mut data).map_err(err)?;
    Ok(data)
}

fn retain_item(data: &mut Value, index: Option<usize>) -> Result<(), String> {
    if let Some(index) = index {
        let items = elements_mut(data)?;
        let item = items
            .get(index)
            .ok_or("This reference is no longer on the board.")?
            .clone();
        *items = vec![item];
    }
    Ok(())
}

pub(crate) fn open_items(
    path: &Path,
    cache: &Path,
    index: Option<usize>,
) -> Result<(Value, Option<PathBuf>), String> {
    // A Library insertion has its own lifetime, independent of the open board.
    let (data, extracted) = open_reusing(path, cache, index, None, None)?;
    let path = extracted
        .map(|entry| {
            Arc::into_inner(entry)
                .map(|entry| entry.directory.keep())
                .ok_or("Unexpected shared Library extraction.")
        })
        .transpose()?;
    Ok((data, path))
}

pub(crate) struct Extracted {
    directory: TempDir,
    names: Vec<String>,
}

impl Extracted {
    pub fn path(&self) -> &Path {
        self.directory.path()
    }

    // A path, timestamp or CRC alone is not sufficient. Compare the incoming
    // bytes against the actual working files, which external editors can change.
    // A mismatch always creates a fresh directory, never replacing a live file.
    fn matches(&self, zip: &mut ZipArchive<BufReader<File>>) -> Result<bool, String> {
        if zip.len() != self.names.len() {
            return Ok(false);
        }
        let mut original = vec![0; 64 * 1024];
        let mut local = vec![0; original.len()];
        for i in 0..zip.len() {
            let mut entry = zip.by_index(i).map_err(err)?;
            if self.names[i] != entry.name() {
                return Ok(false);
            }
            if entry.name() == MANIFEST {
                continue;
            }
            if !entry.is_file()
                || entry.is_symlink()
                || entry.compression() != CompressionMethod::Stored
                || entry.compressed_size() != entry.size()
            {
                return Ok(false);
            }
            let path = self.path().join(asset_name(entry.name())?);
            for ancestor in path.ancestors().take_while(|p| p.starts_with(self.path())) {
                let Ok(metadata) = fs::symlink_metadata(ancestor) else {
                    return Ok(false);
                };
                if !crate::media_session::regular(&metadata) {
                    return Ok(false);
                }
            }
            let Ok(mut file) = File::open(path) else {
                return Ok(false);
            };
            if !file
                .metadata()
                .is_ok_and(|meta| meta.is_file() && meta.len() == entry.size())
            {
                return Ok(false);
            }
            let mut remaining = entry.size();
            loop {
                let n = entry.read(&mut original).map_err(err)?;
                if n == 0 {
                    if remaining != 0 {
                        return Err("Incomplete packaged media.".into());
                    }
                    break;
                }
                remaining -= n as u64;
                if file.read_exact(&mut local[..n]).is_err() || original[..n] != local[..n] {
                    return Ok(false);
                }
            }
        }
        Ok(true)
    }
}

pub(crate) fn open_reusing(
    path: &Path,
    cache: &Path,
    index: Option<usize>,
    cached: Option<&Arc<Extracted>>,
    preview: Option<crate::board_preview::Preview>,
) -> Result<(Value, Option<Arc<Extracted>>), String> {
    let mut options = File::options();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows::Win32::Storage::FileSystem::{FILE_SHARE_DELETE, FILE_SHARE_READ};
        // Allow atomic replacement but reject in-place writers. All workers
        // receive bytes from the same file handle, even across a rename.
        options.share_mode((FILE_SHARE_READ | FILE_SHARE_DELETE).0);
    }
    let mut input = BufReader::new(options.open(path).map_err(err)?);
    if !input.fill_buf().map_err(err)?.starts_with(b"PK\x03\x04") {
        let mut data = serde_json::from_reader(input).map_err(err)?;
        retain_item(&mut data, index)?;
        return Ok((data, None));
    }
    input.rewind().map_err(err)?;
    let mut zip = ZipArchive::new(input).map_err(err)?;
    let manifest = zip.by_name(MANIFEST).map_err(err)?;
    let mut data: Value = serde_json::from_reader(BufReader::new(manifest)).map_err(err)?;
    if data["packageVersion"].as_u64() != Some(1) {
        return Err("This packaged board requires a compatible version of Frame.".into());
    }
    retain_item(&mut data, index)?;
    // Always validate the freshly read manifest, including on a cache hit.
    for element in elements_mut(&mut data)? {
        if !external_reference(element) {
            asset_name(
                element["path"]
                    .as_str()
                    .ok_or("A board item is missing its packaged path.")?,
            )?;
        }
    }
    if let Some(preview) = preview {
        preview.show(&data, &mut zip);
    }
    if index.is_none()
        && let Some(previous) = cached
        && previous.matches(&mut zip)?
    {
        return Ok((data, Some(previous.clone())));
    }
    let prefix = if index.is_some() {
        let item = &data["elements"][0];
        if external_reference(item) {
            return Ok((data, None));
        }
        let name = item["path"]
            .as_str()
            .ok_or("A board item is missing its packaged path.")?;
        asset_name(name)?;
        Some(format!(
            "{}/",
            name.split('/').take(2).collect::<Vec<_>>().join("/")
        ))
    } else {
        None
    };

    let folder = Builder::new()
        .prefix("board-")
        .tempdir_in(cache)
        .map_err(err)?;
    let writers = if index.is_none() && zip.len() >= 128 {
        std::thread::available_parallelism()
            .map_or(1, usize::from)
            .min(if zip.len() >= 1024 { 8 } else { 4 })
    } else {
        0
    };
    let names = extract_assets(&mut zip, folder.path(), prefix.as_deref(), writers)?;
    if index.is_some() {
        let name = data["elements"][0]["path"]
            .as_str()
            .ok_or("Missing packaged path.")?;
        if !folder.path().join(asset_name(name)?).is_file() {
            return Err(format!("The board is missing its packaged media: {name}"));
        }
    }
    Ok((
        data,
        Some(Arc::new(Extracted {
            directory: folder,
            names,
        })),
    ))
}

// Stream large media in larger blocks without allocating a full-size buffer
// for every tiny image. Flush before closing a ZIP entry or publishing a file.
fn copy_bytes(reader: &mut impl Read, writer: &mut impl Write, size: u64) -> Result<u64, String> {
    if size < 128 * 1024 {
        return io::copy(reader, writer).map_err(err);
    }
    let mut buffered = BufWriter::with_capacity(128 * 1024, writer);
    let written = io::copy(reader, &mut buffered).map_err(err)?;
    buffered.flush().map_err(err)?;
    Ok(written)
}

fn copy_asset(output: &Path, mut source: impl Read, expected: u64) -> Result<(), String> {
    fs::create_dir_all(output.parent().ok_or("Invalid asset directory.")?).map_err(err)?;
    let mut file = File::create_new(output).map_err(err)?;
    if copy_bytes(&mut source, &mut file, expected)? != expected {
        return Err("Incomplete packaged media.".into());
    }
    Ok(())
}

// Read and CRC-check entries on a single archive handle. For image-heavy boards,
// overlap NTFS creates with reading the next asset. The first available writer
// gets the next buffer. The queue holds at most one buffer per requested
// worker, and larger files always stream directly from the archive.
fn extract_assets(
    zip: &mut ZipArchive<BufReader<File>>,
    folder: &Path,
    prefix: Option<&str>,
    writers: usize,
) -> Result<Vec<String>, String> {
    use std::{
        sync::{Mutex, mpsc::sync_channel},
        thread,
    };
    const BUFFER_LIMIT: u64 = 512 * 1024;
    thread::scope(|scope| {
        let (sender, receiver) = sync_channel::<(PathBuf, Vec<u8>)>(writers);
        let receiver = Arc::new(Mutex::new(receiver));
        let mut tasks = Vec::new();
        for _ in 0..writers {
            let inbox = receiver.clone();
            let worker = thread::Builder::new().spawn_scoped(scope, move || {
                loop {
                    // Release the receiver lock before starting any disk I/O.
                    let message = inbox.lock().map_err(err)?.recv();
                    let Ok((output, bytes)) = message else { break };
                    copy_asset(&output, bytes.as_slice(), bytes.len() as u64)?;
                }
                Ok::<_, String>(())
            });
            let Ok(task) = worker else { break };
            tasks.push(task);
        }
        // If all writers fail, a blocked send must wake and abort extraction.
        drop(receiver);
        let result = (|| {
            let mut seen = HashSet::with_capacity(zip.len());
            let mut names = Vec::with_capacity(zip.len());
            for index in 0..zip.len() {
                let mut entry = zip.by_index(index).map_err(err)?;
                if !seen.insert(entry.name().to_lowercase()) {
                    return Err(format!("Duplicate packaged path: {}", entry.name()));
                }
                names.push(entry.name().to_owned());
                if entry.name() == MANIFEST {
                    continue;
                }
                if prefix.is_some_and(|prefix| !entry.name().starts_with(prefix)) {
                    continue;
                }
                if !entry.is_file()
                    || entry.is_symlink()
                    || entry.compression() != CompressionMethod::Stored
                    || entry.compressed_size() != entry.size()
                {
                    return Err(format!("Invalid packaged asset: {}", entry.name()));
                }
                let output = folder.join(asset_name(entry.name())?);
                let size = entry.size();
                if size <= BUFFER_LIMIT && !tasks.is_empty() {
                    let mut bytes = vec![0; size as usize];
                    entry.read_exact(&mut bytes).map_err(err)?;
                    if entry.read(&mut [0]).map_err(err)? != 0 {
                        return Err("Invalid packaged media length.".into());
                    }
                    sender.send((output, bytes)).map_err(err)?;
                } else {
                    copy_asset(&output, entry, size)?;
                }
            }
            Ok(names)
        })();
        drop(sender);
        for task in tasks {
            task.join()
                .map_err(|_| "Media extraction was interrupted.")??;
        }
        result
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_archive_io_operation_prevents_zip_from_retrying_finalization() {
        use std::cell::Cell;

        struct Volume<'a> {
            file: io::Cursor<Vec<u8>>,
            detached: &'a Cell<bool>,
            wrong_seek_position: bool,
        }

        impl Write for Volume<'_> {
            fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
                if self.detached.get() {
                    return Err(io::Error::other("The drive disappeared."));
                }
                self.file.write(bytes)
            }

            fn flush(&mut self) -> io::Result<()> {
                self.file.flush()
            }
        }

        impl Seek for Volume<'_> {
            fn seek(&mut self, from: SeekFrom) -> io::Result<u64> {
                if self.detached.get() && self.wrong_seek_position {
                    return Ok(0);
                }
                self.file.seek(from)
            }
        }

        for (wrong_seek_position, expected_error) in [
            (true, "archive position changed"),
            (false, "The drive disappeared"),
        ] {
            let detached = Cell::new(false);
            let mut zip = ZipWriter::new(ArchiveWriter::new(Volume {
                file: io::Cursor::default(),
                detached: &detached,
                wrong_seek_position,
            }));
            zip.start_file(
                "first",
                SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
            )
            .unwrap();
            zip.write_all(b"original bytes").unwrap();
            detached.set(true);
            let error = zip
                .finish()
                .map_err(archive_write_error)
                .err()
                .expect("an unavailable drive must fail staging");
            assert!(error.contains(expected_error), "{error}");
        }
    }
    use serde_json::json;
    use std::io::Write;

    fn many_assets(board: &Path, extra: &str) {
        let mut zip = ZipWriter::new(File::create(board).unwrap());
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        zip.start_file(MANIFEST, options).unwrap();
        zip.write_all(br#"{"packageVersion":1,"elements":[]}"#)
            .unwrap();
        for i in 0..160 {
            zip.start_file(format!("assets/group/{i}.png"), options)
                .unwrap();
            zip.write_all(&[i; 512]).unwrap();
        }
        zip.start_file(extra, options).unwrap();
        zip.write_all(&[240; 64]).unwrap();
        zip.start_file("assets/group/large.mp4", options).unwrap();
        zip.write_all(&vec![42; 600 * 1024]).unwrap();
        zip.finish().unwrap();
    }

    #[test]
    fn parallel_extraction_preserves_bytes_and_rejects_corruption() {
        let work = tempfile::tempdir().unwrap();
        let board = work.path().join("large.frame");
        let cache = tempfile::tempdir().unwrap();
        many_assets(&board, "assets/group/extra.png");
        let (_, files) = open_reusing(&board, cache.path(), None, None, None).unwrap();
        let files = files.unwrap();
        for i in 0..160 {
            let file = files.path().join(format!("assets/group/{i}.png"));
            assert_eq!(fs::read(file).unwrap(), [i; 512]);
        }
        assert_eq!(
            fs::read(files.path().join("assets/group/large.mp4")).unwrap(),
            vec![42; 600 * 1024]
        );
        drop(files);
        let mut bytes = fs::read(&board).unwrap();
        let position = bytes.windows(64).position(|w| w == [240; 64]).unwrap();
        bytes[position] ^= 1;
        fs::write(&board, bytes).unwrap();
        assert!(open(&board, cache.path()).is_err());
        assert_eq!(fs::read_dir(cache.path()).unwrap().count(), 0);
    }

    #[test]
    fn failed_parallel_extraction_never_publishes_partial_or_overlapping_assets() {
        let work = tempfile::tempdir().unwrap();
        let board = work.path().join("bad.frame");
        let cache = tempfile::tempdir().unwrap();
        for name in [
            "assets/group/12.png/file",
            "assets/group/12.PNG",
            "assets/group/../escape",
        ] {
            many_assets(&board, name);
            assert!(open(&board, cache.path()).is_err());
            assert_eq!(fs::read_dir(cache.path()).unwrap().count(), 0);
        }
    }

    #[test]
    fn damaged_package_opens_and_reports_missing_media_for_relink() {
        let directory = tempfile::tempdir().unwrap();
        let board = directory.path().join("Damaged.frame");
        let mut zip = ZipWriter::new(File::create(&board).unwrap());
        zip.start_file(
            MANIFEST,
            SimpleFileOptions::default().compression_method(CompressionMethod::Stored),
        )
        .unwrap();
        let path = "assets/id/Missing.png";
        serde_json::to_writer(
            &mut zip,
            &json!({"packageVersion":1,"elements":[{"type":"image","path":path}]}),
        )
        .unwrap();
        zip.finish().unwrap();
        let (scene, extracted) = open(&board, directory.path()).unwrap();
        let item = scene::items(&scene, extracted.as_deref())
            .unwrap()
            .remove(0)
            .0;
        assert_eq!(item["type"], "image");
        let report = health(&json!({"elements":[item.clone()]}), &HashSet::new()).unwrap();
        assert_eq!(report["missing"][0]["path"], item["path"]);
        assert!(open_items(&board, directory.path(), Some(0)).is_err());
    }

    #[test]
    fn relink_uses_unique_matching_names_and_reports_ambiguity() {
        let directory = tempfile::tempdir().unwrap();
        for folder in ["a", "b"] {
            fs::create_dir(directory.path().join(folder)).unwrap();
            fs::write(directory.path().join(folder).join("Duplicate.png"), b"file").unwrap();
        }
        fs::write(directory.path().join("Source.MP4"), b"video").unwrap();
        let missing = json!(["old/duplicate.png", "old/source.mp4", "old/unknown.png"]);
        let (found, ambiguous, unmatched) = relink(directory.path(), &missing).unwrap();
        assert_eq!(
            found,
            vec![("old/source.mp4".into(), directory.path().join("Source.MP4"))]
        );
        assert_eq!((ambiguous, unmatched), (1, 1));
    }

    #[test]
    fn package_reopens_without_originals_and_deduplicates_references() {
        let source = tempfile::tempdir().unwrap();
        let destination = tempfile::tempdir().unwrap();
        let video = source.path().join("clip.mp4");
        let model = source.path().join("model/Example.gltf");
        let texture = source.path().join("textures/Blue tile.png");
        fs::create_dir_all(model.parent().unwrap()).unwrap();
        fs::create_dir_all(texture.parent().unwrap()).unwrap();
        fs::write(&video, b"video bytes").unwrap();
        fs::write(&texture, b"texture bytes").unwrap();
        fs::write(
            &model,
            r#"{"images":[{"uri":"../textures/Blue%20tile.png"}]}"#,
        )
        .unwrap();
        let board = destination.path().join("Portable.frame");
        let link = "https://www.youtube.com/watch?v=M7lc1UVf-VE";
        let original = "https://x.com/example/status/1234567890123456789";
        save(
            &board,
            json!({"elements":[
                {"type":"video","path":video,"sourceUrl":original,"videoNotes":[{"id":"1","time":0.25,"text":"Pose"}]},
                {"type":"video","path":video,"sourceUrl":"file:///private.txt"}, {"type":"model","path":model},
                {"type":"youtube","path":link}, {"type":"text","path":"Reference note"}
            ]}),
            &HashSet::from([video, model]),
        )
        .unwrap();
        drop(source);

        let (manifest, unpacked) = open(&board, destination.path()).unwrap();
        let unpacked = unpacked.unwrap();
        let elements = manifest["elements"].as_array().unwrap();
        assert_eq!(elements[0]["path"], elements[1]["path"]);
        assert_eq!(elements[0]["videoNotes"][0]["text"], "Pose");
        let clip = unpacked.join(elements[0]["path"].as_str().unwrap());
        let mesh = unpacked.join(elements[2]["path"].as_str().unwrap());
        assert_eq!(fs::read(&clip).unwrap(), b"video bytes");
        assert_eq!(
            fs::read(mesh.parent().unwrap().join("../textures/Blue tile.png")).unwrap(),
            b"texture bytes"
        );
        assert_eq!(elements[3]["path"], link);
        assert_eq!(elements[4]["path"], "Reference note");
        let reopened = crate::scene::items(&manifest, Some(&unpacked)).unwrap();
        assert_eq!(reopened[0].0["sourceUrl"], original);
        assert!(reopened[1].0.get("sourceUrl").is_none());
    }

    #[test]
    fn package_preserves_reference_metadata_and_offline_previews() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("References.frame");
        let section_id = "4ea0ea22-6bb3-46e4-8813-a10000000001";
        let layout_id = "4ea0ea22-6bb3-46e4-8813-a10000000002";
        let source_image = "https://example.org/study.png";
        let source_website = "https://example.org/study";
        let preview = "data:image/webp;base64,UklGRjgAAABXRUJQVlA4ICwAAACwAQCdASoQAAkAAUAmJaACdLoABGaAAP7vdtfxbSOhU6v/npn9bfx/4yAAAA==";
        let legacy = "https://example.org/legacy.png";
        let allowed = HashSet::new();
        save(
            &path,
            json!({"elements":[
                {"type":"image","path":source_image,"sourceUrl":source_website,
                 "offlinePreview":preview,"tags":["  Color   study ","color study","Warm"],
                 "locked":true,"sectionId":section_id,"sectionScale":0.65,"layoutId":layout_id,"layoutGap":18.5},
                {"type":"website","path":source_website,"offlinePreview":preview,
                 "sectionId":section_id,"layoutId":layout_id,"layoutGap":18.5},
                {"type":"image","path":legacy,"layoutId":"invalid","layoutGap":800}
            ],"sections":[{"id":section_id,"name":"Studies","locked":true,"collapsed":true,
                "box":{"x":24,"y":36,"width":600,"height":440}}]}),
            &allowed,
        )
        .unwrap();

        let (manifest, unpacked) = open(&path, folder.path()).unwrap();
        let reopened = scene::items(&manifest, unpacked.as_deref()).unwrap();
        assert_eq!(reopened[0].0["sourceUrl"], source_website);
        assert_eq!(reopened[0].0["offlinePreview"], preview);
        assert_eq!(reopened[0].0["tags"], json!(["Color study", "Warm"]));
        assert_eq!(reopened[0].0["locked"], true);
        assert_eq!(reopened[0].0["sectionId"], section_id);
        assert_eq!(reopened[0].0["sectionScale"], 0.65);
        assert_eq!(reopened[0].0["layoutId"], layout_id);
        assert_eq!(reopened[0].0["layoutGap"], 18.5);
        assert_eq!(reopened[1].0["offlinePreview"], preview);
        assert_eq!(reopened[1].0["layoutId"], layout_id);
        assert_eq!(reopened[1].0["layoutGap"], 18.5);
        assert!(reopened[2].0.get("offlinePreview").is_none());
        assert!(reopened[2].0.get("sectionScale").is_none());
        assert!(reopened[2].0.get("layoutId").is_none());
        assert!(reopened[2].0.get("layoutGap").is_none());
        let sections = scene::board_organization(&manifest, "sections");
        assert_eq!(sections[0]["locked"], true);
        assert_eq!(sections[0]["collapsed"], true);
        assert_eq!(sections[0]["box"], json!({"x":24.0,"y":36.0,"width":600.0,"height":440.0}));
        let details = health(&manifest, &allowed).unwrap();
        assert_eq!(details["offline"].as_array().unwrap().len(), 2);
        assert_eq!(details["online"], json!([source_website, legacy]));
        assert_eq!(details["estimatedBytes"], preview.len() * 2);
        assert_eq!(details["estimatedArchiveBytes"], serde_json::to_vec(&manifest).unwrap().len());
        assert!(scene::offline_preview(&json!("data:image/webp;base64,====")).is_none());
    }

    #[test]
    fn fbx_packages_existing_textures_when_another_texture_is_missing() {
        let source = tempfile::tempdir().unwrap();
        let output = tempfile::tempdir().unwrap();
        let fbx = source.path().join("Pose.fbx");
        let texture = source.path().join("valid.png");
        let missing = "absent.png";
        fs::write(&texture, b"linked texture").unwrap();
        fs::write(
            &fbx,
            format!(
                r#"; FBX 7.4.0 project file
Objects: {{
    Video: 1, "Video::Diffuse", "Clip" {{
        RelativeFilename: "valid.png"
    }}
    Video: 2, "Video::Unavailable", "Clip" {{
        RelativeFilename: "{missing}"
    }}
}}
"#
            ),
        )
        .unwrap();
        let board = output.path().join("Model.frame");
        let data = json!({"elements":[{"type":"model","path":fbx}]});
        let allowed = HashSet::from([fbx]);
        assert_eq!(health(&data, &allowed).unwrap()["textures"][0]["name"], missing);
        assert!(
            health(&data, &allowed).unwrap()["missing"]
                .as_array()
                .unwrap()
                .is_empty()
        );
        save(&board, data, &allowed).unwrap();
        drop(source);

        let (manifest, imported) = open(&board, output.path()).unwrap();
        let model = imported
            .unwrap()
            .join(manifest["elements"][0]["path"].as_str().unwrap());
        assert!(model.is_file());
        assert_eq!(
            fs::read(model.with_file_name("valid.png")).unwrap(),
            b"linked texture"
        );
        assert!(!model.with_file_name(missing).exists());
    }

    #[test]
    fn failed_save_leaves_previous_board_intact() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("Board.frame");
        let missing = folder.path().join("missing.mp4");
        fs::write(&path, b"previous board").unwrap();
        let result = save(
            &path,
            json!({"elements":[{"type":"video","path":missing}]}),
            &HashSet::from([missing]),
        );
        assert!(result.unwrap_err().contains("missing media"));
        assert_eq!(fs::read(path).unwrap(), b"previous board");
    }

    #[test]
    fn rejects_paths_that_leave_the_asset_directory() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("Bad.frame");
        let mut archive = ZipWriter::new(File::create(&path).unwrap());
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        archive.start_file(MANIFEST, options).unwrap();
        archive
            .write_all(br#"{"packageVersion":1,"elements":[]}"#)
            .unwrap();
        archive
            .start_file("assets/test/../../../escaped.txt", options)
            .unwrap();
        archive.write_all(b"must stay in archive").unwrap();
        drop(archive.finish().unwrap());
        assert!(
            open(&path, folder.path())
                .unwrap_err()
                .contains("Invalid packaged asset path")
        );
        assert!(!folder.path().join("escaped.txt").exists());
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    }
}
