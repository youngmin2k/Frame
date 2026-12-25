//! Explicit, cookie-free checks and bounded downloads for a disposable share copy.
use crate::{Runtime, board_save, err, input, remote_document, scene};
use futures_util::future::{AbortHandle, Abortable};
use reqwest::{Response, Url, header};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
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
            return Err("Import the source before saving or sharing.".into());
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
    transfers: Mutex<HashMap<Uuid, AbortHandle>>,
}

impl Batch {
    fn new(dir: TempDir) -> Self {
        Self {
            dir,
            closed: false.into(),
            files: Mutex::default(),
            transfers: Mutex::default(),
        }
    }

    // Wake pending HTTP reads too. Waiting for the next chunk keeps the
    // temporary file and the batch alive when the server stops sending.
    fn cancel(&self, allowed: &crate::package_cache::Allowed) -> Result<(), String> {
        self.closed.store(true, Ordering::Release);
        let transfers = std::mem::take(&mut *self.transfers.lock().map_err(err)?);
        for (_, handle) in transfers {
            handle.abort();
        }
        let files = self.files.lock().map_err(err)?;
        let mut allowed = allowed.lock().map_err(err)?;
        for path in files.iter() {
            allowed.remove(path);
        }
        Ok(())
    }

    async fn run<T>(&self, work: impl Future<Output = Result<T, String>>) -> Result<T, String> {
        let id = Uuid::new_v4();
        let (handle, registration) = AbortHandle::new_pair();
        {
            let mut running = self.transfers.lock().map_err(err)?;
            if self.closed.load(Ordering::Acquire) {
                return Err("Sharing closed".into());
            }
            running.insert(id, handle);
        }
        let result = Abortable::new(work, registration).await;
        self.transfers.lock().map_err(err)?.remove(&id);
        if self.closed.load(Ordering::Acquire) {
            return Err("Sharing closed".into());
        }
        result.map_err(|_| "Sharing closed")?
    }
}

pub fn create(state: &Runtime) -> Result<Value, String> {
    let dir = tempfile::Builder::new()
        .prefix("sharing-")
        .tempdir_in(&state.package_cache)
        .map_err(err)?;
    let batch = Batch::new(dir);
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
        batch.cancel(&state.allowed)?;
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

async fn request(
    client: &reqwest::Client,
    mut url: Url,
    download: bool,
) -> Result<Response, String> {
    for _ in 0..5 {
        if !remote_document::public_url(&url) {
            return Err("Not a public link".into());
        }
        let mut response = client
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
    batch
        .run(async {
            let response = request(&state.public_link_client, url, download).await?;
            if !download {
                return Ok(json!({"status":status(response.status().as_u16())}));
            }
            receive(&batch, &state.allowed, response, input(payload, "kind")).await
        })
        .await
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

    // Exercise actual disk writes with synthetic signatures. Neither path needs
    // a decoder here. Omit Content-Length above the limit to test late cleanup.
    #[test]
    #[ignore = "streams 2304 MiB on loopback"]
    fn bounded_http_streams_clean_up_after_crossing_limits() {
        use std::io::{Read, repeat};
        use tiny_http::{Header, Response, Server, StatusCode};

        let server = Server::http("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://{}/ref.pdf", server.server_addr())).unwrap();
        let client = reqwest::Client::builder().no_proxy().build().unwrap();
        let documents = 256 * 1024 * 1024;
        let cases = [
            (documents, "application/pdf", b"%PDF-1.7\n".as_slice()),
            (MAX_BYTES, "image/png", b"\x89PNG\r\n\x1a\n".as_slice()),
        ];
        let sender = std::thread::spawn(move || {
            for (limit, mime, prefix) in cases {
                for size in limit - 1..=limit + 1 {
                    let data = prefix.chain(repeat(0)).take(size);
                    let response = Response::new(
                        StatusCode(200),
                        vec![Header::from_bytes("Content-Type", mime).unwrap()],
                        data,
                        (size <= limit).then_some(size as usize),
                        None,
                    )
                    .with_chunked_threshold(usize::MAX);
                    server
                        .recv_timeout(Duration::from_secs(30))
                        .unwrap()
                        .unwrap()
                        .respond(response)
                        .unwrap();
                }
            }
        });
        tauri::async_runtime::block_on(async {
            for (limit, mime, _) in cases {
                for size in limit - 1..=limit + 1 {
                    let mut response = client.get(url.clone()).send().await.unwrap();
                    assert_eq!(response.content_length(), (size <= limit).then_some(size));
                    let dir = tempfile::tempdir().unwrap();
                    if limit == documents {
                        let result = remote_document::import(
                            dir.path(),
                            &url,
                            mime,
                            &mut response,
                            &mut Vec::new(),
                        )
                        .await;
                        if size > limit {
                            assert!(matches!(result, remote_document::Import::LinkOnly(_)));
                            assert_eq!(
                                dir.path()
                                    .join("remote-documents")
                                    .read_dir()
                                    .unwrap()
                                    .count(),
                                0
                            );
                        } else {
                            let remote_document::Import::Local(media) = result else {
                                panic!("Document missing")
                            };
                            assert_eq!(std::fs::metadata(media.path).unwrap().len(), size);
                        }
                    } else {
                        let batch = Batch::new(dir);
                        let allowed = crate::package_cache::Allowed::default();
                        let result = receive(&batch, &allowed, response, "image").await;
                        if size > limit {
                            assert_eq!(result.unwrap_err(), TOO_LARGE);
                            assert!(allowed.lock().unwrap().is_empty());
                            assert_eq!(batch.dir.path().read_dir().unwrap().count(), 0);
                        } else {
                            let value = result.unwrap();
                            assert_eq!(
                                std::fs::metadata(value["path"].as_str().unwrap())
                                    .unwrap()
                                    .len(),
                                size
                            );
                            assert_eq!(allowed.lock().unwrap().len(), 1);
                        }
                    }
                }
            }
        });
        sender.join().unwrap();
    }

    // Only this client resolves the example hostname to the fixture. Production
    // DNS and redirect validation remain in force outside this test.
    #[test]
    fn redirects_restrictions_dropped_connections_and_retries_are_isolated() {
        use std::io::{BufRead, BufReader};
        let server = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let address = server.local_addr().unwrap();
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .resolve("media.example.org", address)
            .build()
            .unwrap();
        let png = b"\x89PNG\r\n\x1a\nsynthetic";
        let thread = std::thread::spawn(move || {
            for expected in [
                "/login",
                "/expired",
                "/private",
                "/interrupted",
                "/retry",
                "/direct",
            ] {
                let (mut socket, _) = server.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut lines = BufReader::new(&socket).lines().map(Result::unwrap);
                let first = lines.next().unwrap();
                assert_eq!(first.split_whitespace().nth(1), Some(expected));
                let headers: Vec<_> = lines
                    .take_while(|s| !s.is_empty())
                    .map(|s| s.to_lowercase())
                    .collect();
                assert!(!headers.iter().any(|s| s.starts_with("cookie:")));
                let probe = matches!(expected, "/login" | "/expired");
                assert_eq!(headers.iter().any(|s| s == "range: bytes=0-0"), probe);
                let status = match expected {
                    "/login" => "401 Unauthorized",
                    "/expired" => "410 Gone",
                    "/private" => "302 Found\r\nLocation: http://127.0.0.1/blocked",
                    "/retry" => "302 Found\r\nLocation: /direct",
                    _ => "200 OK",
                };
                let length = if status.starts_with("200") {
                    png.len()
                } else {
                    0
                };
                write!(socket, "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: image/png\r\nContent-Length: {length}\r\n\r\n").unwrap();
                if length > 0 {
                    let body = if expected == "/interrupted" {
                        &png[..8]
                    } else {
                        png.as_slice()
                    };
                    socket.write_all(body).unwrap();
                }
            }
        });
        let batch = Batch::new(tempfile::tempdir().unwrap());
        let allowed = crate::package_cache::Allowed::default();
        tauri::async_runtime::block_on(async {
            let link = |path: &str| {
                Url::parse(&format!(
                    "http://media.example.org:{}{path}",
                    address.port()
                ))
                .unwrap()
            };
            for (path, expected) in [("/login", "Access restricted"), ("/expired", "Not found")] {
                let response = request(&client, link(path), false).await.unwrap();
                assert_eq!(status(response.status().as_u16()), expected);
            }
            assert_eq!(
                request(&client, link("/private"), true).await.unwrap_err(),
                "Not a public link"
            );
            let broken = request(&client, link("/interrupted"), true).await.unwrap();
            assert!(
                batch
                    .run(receive(&batch, &allowed, broken, "image"))
                    .await
                    .is_err()
            );
            assert!(batch.transfers.lock().unwrap().is_empty());
            assert_eq!(batch.dir.path().read_dir().unwrap().count(), 0);
            assert!(allowed.lock().unwrap().is_empty());
            let retry = request(&client, link("/retry"), true).await.unwrap();
            let result = batch
                .run(receive(&batch, &allowed, retry, "image"))
                .await
                .unwrap();
            assert_eq!(
                std::fs::read(result["path"].as_str().unwrap()).unwrap(),
                png
            );
            assert_eq!(allowed.lock().unwrap().len(), 1);
        });
        thread.join().unwrap();
        batch.cancel(&allowed).unwrap();
        assert!(allowed.lock().unwrap().is_empty());
    }

    #[test]
    fn close_wakes_suspended_transfers_and_removes_partial_downloads() {
        use futures_util::FutureExt;
        let batch = Batch::new(tempfile::tempdir().unwrap());
        let allowed = crate::package_cache::Allowed::default();
        let waiting = || {
            batch
                .run(async {
                    let mut file = NamedTempFile::new_in(batch.dir.path()).unwrap();
                    file.write_all(b"partial").unwrap();
                    std::future::pending::<Result<(), String>>().await
                })
                .boxed()
        };
        let mut first = waiting();
        let mut second = waiting();
        assert!(first.as_mut().now_or_never().is_none());
        assert!(second.as_mut().now_or_never().is_none());
        assert_eq!(batch.dir.path().read_dir().unwrap().count(), 2);
        batch.cancel(&allowed).unwrap();
        for transfer in [first, second, waiting()] {
            assert_eq!(
                transfer.now_or_never().unwrap().unwrap_err(),
                "Sharing closed"
            );
        }
        assert!(batch.transfers.lock().unwrap().is_empty());
        assert_eq!(batch.dir.path().read_dir().unwrap().count(), 0);
    }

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
        let batch = Batch::new(tempfile::tempdir().unwrap());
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
