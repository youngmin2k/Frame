//! Explicit, cookie-free checks and bounded downloads for a disposable share copy.
use crate::{Runtime, board_save, err, input, remote_document, scene};
use reqwest::{Response, Url, header};
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    io::Write,
    path::PathBuf,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tempfile::{NamedTempFile, TempDir};
use uuid::Uuid;

const MAX_BYTES: u64 = 512 * 1024 * 1024;
fn fits(bytes: u64) -> bool {
    bytes <= MAX_BYTES
}
const TOO_LARGE: &str = "Over 512 MiB. Add a local copy or share the link.";

// A card can carry different annotations and an original display name even if
// its payload is shared. Keep multi-file models and converted documents separate.
pub(crate) fn coalesce(
    data: &mut Value,
    allowed: &HashSet<PathBuf>,
) -> Result<Vec<(PathBuf, String)>, String> {
    use sha2::Digest;
    use std::collections::HashMap;
    use std::io::Read;
    let elements = data["elements"]
        .as_array_mut()
        .ok_or("Missing board elements")?;
    let mut groups = HashMap::new();
    for (index, card) in elements.iter().enumerate() {
        let kind = input(card, "type");
        if !matches!(kind, "image" | "audio" | "video")
            || crate::board_bundle::external_reference(card)
        {
            continue;
        }
        let path = PathBuf::from(input(card, "path"));
        if !allowed.contains(&path) {
            return Err("Import the source before sharing.".into());
        }
        let metadata = std::fs::metadata(&path).map_err(err)?;
        if !metadata.is_file() {
            return Err("Missing media file".into());
        }
        let ext = scene::extension(input(card, "path"));
        groups
            .entry((kind.to_owned(), ext, metadata.len()))
            .or_insert_with(HashMap::new)
            .entry(path)
            .or_insert_with(Vec::new)
            .push(index);
    }
    let mut checked = Vec::new();
    let mut buffer = vec![0u8; 128 * 1024];
    for ((_, _, size), files) in groups {
        if files.len() < 2 {
            continue;
        }
        let mut hashes = HashMap::new();
        let mut sorted: Vec<_> = files.into_iter().collect();
        sorted.sort_by_key(|(_, indices)| indices[0]);
        for (path, indices) in sorted {
            let token = board_save::revision(&path)?.ok_or("Missing original file")?;
            let mut hash = sha2::Sha256::new();
            let mut file = std::fs::File::open(&path).map_err(err)?;
            let mut read = 0;
            loop {
                let n = file.read(&mut buffer).map_err(err)?;
                if n == 0 {
                    break;
                }
                hash.update(&buffer[..n]);
                read += n as u64;
                if read > size {
                    break;
                }
            }
            if read != size {
                return Err("File changed during comparison".into());
            }
            let first = hashes
                .entry(hash.finalize())
                .or_insert_with(|| path.clone());
            if *first != path {
                for i in indices {
                    if elements[i]["assetLabel"].is_null() {
                        elements[i]["assetLabel"] =
                            json!(path.file_name().and_then(|v| v.to_str()));
                    }
                    elements[i]["path"] = json!(first);
                }
            }
            checked.push((path, token));
        }
    }
    Ok(checked)
}

pub struct Batch {
    dir: TempDir,
    closed: AtomicBool,
    files: Mutex<HashSet<PathBuf>>,
}

pub fn create(state: &Runtime) -> Result<Value, String> {
    let dir = tempfile::Builder::new()
        .prefix("sharing-")
        .tempdir_in(&state.package_cache)
        .map_err(err)?;
    let batch = Batch {
        dir,
        closed: false.into(),
        files: Mutex::default(),
    };
    let id = Uuid::new_v4();
    state
        .share_batches
        .lock()
        .map_err(err)?
        .insert(id, Arc::new(batch));
    Ok(json!(id))
}

pub fn close(state: &Runtime, id: Uuid) -> Result<Value, String> {
    if let Some(batch) = state.share_batches.lock().map_err(err)?.remove(&id) {
        batch.closed.store(true, Ordering::Release);
        let files = batch.files.lock().map_err(err)?;
        let mut allowed = state.allowed.lock().map_err(err)?;
        for path in files.iter() {
            allowed.remove(path);
        }
    }
    Ok(Value::Null)
}

fn status(code: u16) -> &'static str {
    match code {
        200..=299 => "Reachable",
        401 | 403 => "Access restricted",
        404 | 410 => "Not found",
        408 | 429 | 500..=599 => "Try again later",
        _ => "Could not verify",
    }
}

async fn request(state: &Runtime, mut url: Url, download: bool) -> Result<Response, String> {
    for _ in 0..5 {
        if !remote_document::public_url(&url) {
            return Err("Not a public link".into());
        }
        let mut response = state
            .public_link_client
            .get(url.clone())
            .timeout(Duration::from_secs(if download { 120 } else { 10 }));
        if !download {
            response = response.header(header::RANGE, "bytes=0-0");
        }
        let response = response.send().await.map_err(|e| {
            if e.is_timeout() {
                "Timed out"
            } else {
                "Network unavailable or blocked"
            }
        })?;
        if !response.status().is_redirection() {
            return Ok(response);
        }
        url = response
            .headers()
            .get(header::LOCATION)
            .and_then(|h| h.to_str().ok())
            .and_then(|s| url.join(s).ok())
            .ok_or("Invalid redirect")?;
    }
    Err("Too many redirects".into())
}

fn extension(kind: &str, mime: &str) -> Option<&'static str> {
    Some(match (kind, mime) {
        ("image", "image/png") => "png",
        ("image", "image/jpeg") => "jpg",
        ("image", "image/gif") => "gif",
        ("image", "image/webp") => "webp",
        ("image", "image/avif") => "avif",
        ("image", "image/bmp") => "bmp",
        ("image", "image/tiff") => "tiff",
        ("video", "video/mp4") => "mp4",
        ("video", "video/webm") => "webm",
        ("video", "video/quicktime") => "mov",
        ("video", "video/ogg") => "ogv",
        ("video", "video/x-m4v") => "m4v",
        ("audio", "audio/mpeg") => "mp3",
        ("audio", "audio/ogg") => "oga",
        ("audio", "audio/wav") => "wav",
        ("audio", "audio/flac") => "flac",
        ("audio", "audio/mp4") => "m4a",
        _ => return None,
    })
}

fn matches_header(ext: &str, data: &[u8]) -> bool {
    match ext {
        "mp4" | "mov" | "m4v" | "m4a" => {
            matches!(data.get(4..8), Some(b"ftyp" | b"moov" | b"mdat" | b"wide"))
        }
        "webm" => data.starts_with(b"\x1a\x45\xdf\xa3"),
        "oga" | "ogv" => data.starts_with(b"OggS"),
        "mp3" => data.starts_with(b"ID3") || matches!(data, [0xff, 0xe0..=0xff, ..]),
        "wav" => data.starts_with(b"RIFF") && data.get(8..12) == Some(b"WAVE"),
        "flac" => data.starts_with(b"fLaC"),
        _ => image::guess_format(data).is_ok_and(|format| format.extensions_str().contains(&ext)),
    }
}

pub async fn source(state: &Runtime, payload: &Value) -> Result<Value, String> {
    let url = scene::web_url(input(payload, "link")).ok_or("Invalid source")?;
    let download = payload["download"] == true;
    let id = Uuid::parse_str(input(payload, "batch")).map_err(err)?;
    let batch = state
        .share_batches
        .lock()
        .map_err(err)?
        .get(&id)
        .cloned()
        .ok_or("Sharing closed")?;
    let response = request(state, url, download).await?;
    if !download {
        return Ok(json!({"status":status(response.status().as_u16())}));
    }
    receive(&batch, &state.allowed, response, input(payload, "kind")).await
}

async fn receive(
    batch: &Batch,
    allowed: &crate::package_cache::Allowed,
    mut response: Response,
    kind: &str,
) -> Result<Value, String> {
    if !response.status().is_success() {
        return Err(status(response.status().as_u16()).into());
    }
    if response.status().as_u16() != 200 || response.headers().contains_key(header::CONTENT_RANGE) {
        return Err("Source returned only part of the file".into());
    }
    let ext =
        extension(kind, &remote_document::mime(&response)).ok_or("Original file unavailable")?;
    let expected = response.content_length();
    if expected.is_some_and(|n| !fits(n)) {
        return Err(TOO_LARGE.into());
    }
    let root = batch.dir.path();
    board_save::check_space(expected.unwrap_or_default(), board_save::free_space(root))?;
    let mut file = NamedTempFile::new_in(root).map_err(err)?;
    let mut size = 0u64;
    let mut hasher = sha2::Sha256::default();
    let mut prefix = Vec::with_capacity(64);
    while let Some(data) = response.chunk().await.map_err(|_| "Transfer interrupted")? {
        if batch.closed.load(Ordering::Acquire) {
            return Err("Sharing closed".into());
        }
        size = size.checked_add(data.len() as u64).ok_or(TOO_LARGE)?;
        if !fits(size) {
            return Err(TOO_LARGE.into());
        }
        prefix.extend_from_slice(&data[..data.len().min(64 - prefix.len())]);
        sha2::Digest::update(&mut hasher, &data);
        file.write_all(&data).map_err(err)?;
    }
    if size == 0 || expected.is_some_and(|n| n != size) {
        return Err("Incomplete download".into());
    }
    if !matches_header(ext, &prefix) {
        return Err("Content does not match the media type".into());
    }
    let hash = sha2::Digest::finalize(hasher);
    let name = hash
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>();
    let path = root.join(format!("{name}.{ext}"));
    if scene::media_kind(&path.to_string_lossy()) != Some(kind) {
        return Err("Unsupported file type".into());
    }
    let mut files = batch.files.lock().map_err(err)?;
    if batch.closed.load(Ordering::Acquire) {
        return Err("Sharing closed".into());
    }
    if !files.contains(&path) {
        file.persist_noclobber(&path).map_err(|e| err(e.error))?;
        files.insert(path.clone());
        allowed.lock().map_err(err)?.insert(path.clone());
    }
    Ok(json!({"path":path,"bytes":size}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn streams_share_copy_without_trusting_mime_or_leaving_partial_files() {
        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let address = format!("http://{}", server.server_addr());
        let png = b"\x89PNG\r\n\x1a\nsynthetic payload";
        let thread = std::thread::spawn(move || {
            for (code, data) in [
                (200, b"<html>login".as_slice()),
                (206, png),
                (200, png),
                (200, png),
                (200, png),
            ] {
                let inbound = server
                    .recv_timeout(Duration::from_secs(10))
                    .unwrap()
                    .unwrap();
                let response = tiny_http::Response::from_data(data)
                    .with_status_code(code)
                    .with_header(
                        tiny_http::Header::from_bytes("Content-Type", "image/png").unwrap(),
                    );
                inbound.respond(response).unwrap();
            }
        });
        let batch = Batch {
            dir: tempfile::tempdir().unwrap(),
            closed: false.into(),
            files: Mutex::default(),
        };
        let allowed = crate::package_cache::Allowed::default();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let transfer = || {
            tauri::async_runtime::block_on(async {
                receive(
                    &batch,
                    &allowed,
                    client.get(&address).send().await.unwrap(),
                    "image",
                )
                .await
            })
        };
        assert!(transfer().unwrap_err().contains("match"));
        assert!(transfer().unwrap_err().contains("part"));
        assert_eq!(batch.dir.path().read_dir().unwrap().count(), 0);
        let first = transfer().unwrap();
        assert_eq!(transfer().unwrap(), first);
        assert_eq!(std::fs::read(first["path"].as_str().unwrap()).unwrap(), png);
        batch.closed.store(true, Ordering::Release);
        assert!(transfer().unwrap_err().contains("closed"));
        assert_eq!(batch.dir.path().read_dir().unwrap().count(), 1);
        assert_eq!(allowed.lock().unwrap().len(), 1);
        thread.join().unwrap();
    }
    #[test]
    fn sharing_packs_equal_bytes_once_without_merging_annotations_or_names() {
        let root = tempfile::tempdir().unwrap();
        let a = root.path().join("a.png");
        let b = root.path().join("b.png");
        let c = root.path().join("c.png");
        let target = root.path().join("share.frame");
        std::fs::write(&a, b"one").unwrap();
        std::fs::write(&b, b"one").unwrap();
        std::fs::write(&c, b"two").unwrap();
        let cards = json!({"elements":[
            {"path":a, "type":"image","x":10},
            {"path":b, "type":"image","x":20,"tags":["study"]},
            {"path":c, "type":"image","x":30}
        ]});
        assert!(coalesce(&mut cards.clone(), &HashSet::new()).is_err());
        let allowed = HashSet::from([a, b, c]);
        board_save::save_share(root.path(), &target, cards, &allowed).unwrap();
        let (scene, _) = crate::board_bundle::manifest(&target).unwrap();
        let elements = &scene["elements"];
        assert_eq!(elements[0]["path"], elements[1]["path"]);
        assert_ne!(elements[1]["path"], elements[2]["path"]);
        assert_eq!(elements[1]["tags"][0], "study");
        assert_eq!(elements[1]["x"], 20);
        assert_eq!(elements[1]["assetLabel"], "b.png");
        let local = root.path().join(elements[0]["path"].as_str().unwrap());
        std::fs::create_dir_all(local.parent().unwrap()).unwrap();
        std::fs::write(&local, b"one").unwrap();
        let cards = crate::scene::items(&scene, Some(root.path())).unwrap();
        assert_eq!(cards[1].0["name"], "b.png");
    }

    #[test]
    fn file_limit_includes_the_last_allowed_byte() {
        assert!(fits(MAX_BYTES - 1));
        assert!(fits(MAX_BYTES));
        assert!(!fits(MAX_BYTES + 1));
    }

    #[test]
    fn separates_restricted_missing_temporary_and_wrong_media() {
        assert_eq!(status(206), "Reachable");
        assert_eq!(status(403), "Access restricted");
        assert_eq!(status(410), "Not found");
        assert_eq!(status(429), "Try again later");
        assert_eq!(extension("video", "text/html"), None);
        assert_eq!(extension("image", "video/mp4"), None);
        assert_eq!(extension("image", "image/webp"), Some("webp"));
    }
}
