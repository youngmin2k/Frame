//! WebKitGTK releases without media support for custom URL schemes need HTTP.
use crate::{package_cache::Allowed, scene};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use http_range::HttpRange;
use ring::{hmac, rand::SystemRandom};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Seek, SeekFrom},
    os::{fd::AsRawFd, unix::fs::OpenOptionsExt},
    path::{Path, PathBuf},
};
use tiny_http::{Header, Method, Request, Response, StatusCode};

pub struct LocalMedia {
    key: hmac::Key,
    allowed: Allowed,
}

impl LocalMedia {
    pub fn new(allowed: Allowed) -> io::Result<Self> {
        let key = hmac::Key::generate(hmac::HMAC_SHA256, &SystemRandom::new())
            .map_err(|_| io::Error::other("Could not initialize local media playback"))?;
        Ok(Self { key, allowed })
    }

    pub fn url(&self, origin: &str, path: &Path) -> Option<String> {
        let canonical = path.canonicalize().ok()?;
        let data = format!("{}\0{}", path.to_str()?, canonical.to_str()?);
        let signature = hmac::sign(&self.key, data.as_bytes());
        Some(format!(
            "{origin}/local-media/{}/{}",
            URL_SAFE_NO_PAD.encode(signature.as_ref()),
            URL_SAFE_NO_PAD.encode(data.as_bytes()),
        ))
    }

    fn source(&self, route: &str) -> Option<(PathBuf, PathBuf, &'static str)> {
        let (signature, data) = route.strip_prefix("/local-media/")?.split_once('/')?;
        let signature = URL_SAFE_NO_PAD.decode(signature).ok()?;
        let data = URL_SAFE_NO_PAD.decode(data).ok()?;
        hmac::verify(&self.key, &data, &signature).ok()?;
        let (path, expected) = std::str::from_utf8(&data).ok()?.split_once('\0')?;
        if !self.allowed.lock().ok()?.contains(Path::new(path)) {
            return None;
        }
        Some((
            PathBuf::from(path),
            PathBuf::from(expected),
            content_type(path),
        ))
    }

    pub fn handle(&self, request: Request) {
        if !matches!(request.method(), Method::Get | Method::Head) {
            let _ = request.respond(Response::empty(405));
            return;
        }
        let Some((path, expected, mime)) = self.source(request.url()) else {
            not_found(request);
            return;
        };
        let allowed = self.allowed.clone();
        tauri::async_runtime::spawn_blocking(move || {
            if let Some(file) = open_checked(&expected)
                && allowed.lock().is_ok_and(|paths| paths.contains(&path))
            {
                respond(request, file, mime);
            } else {
                not_found(request);
            }
        });
    }
}

fn not_found(request: Request) {
    let _ = request
        .respond(Response::empty(404).with_header(header("Access-Control-Allow-Origin", "*")));
}

fn open_checked(expected: &Path) -> Option<File> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(expected)
        .ok()?;
    // Verify the opened file, including its parent directories, against the signed target.
    let opened = fs::read_link(format!("/proc/self/fd/{}", file.as_raw_fd())).ok()?;
    if opened != expected || !file.metadata().ok()?.is_file() {
        return None;
    }
    Some(file)
}

fn content_type(path: &str) -> &'static str {
    match scene::extension(path).as_str() {
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mkv" => "video/x-matroska",
        "avi" => "video/x-msvideo",
        "ogg" | "ogv" | "oga" | "opus" => "application/ogg",
        "3gp" => "video/3gpp",
        "3g2" => "video/3gpp2",
        "mpeg" | "mpg" => "video/mpeg",
        "m2ts" | "mts" => "video/mp2t",
        "wmv" => "video/x-ms-wmv",
        "flv" => "video/x-flv",
        "mp2" | "mp3" => "audio/mpeg",
        "aac" => "audio/aac",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "flac" => "audio/flac",
        "aif" | "aiff" | "aifc" => "audio/aiff",
        "caf" => "audio/x-caf",
        "mka" => "audio/x-matroska",
        "wma" => "audio/x-ms-wma",
        "ac3" => "audio/ac3",
        "eac3" => "audio/eac3",
        _ => "application/octet-stream",
    }
}

fn header(name: &str, value: &str) -> Header {
    Header::from_bytes(name, value).unwrap()
}

fn respond(request: Request, file: File, mime: &'static str) {
    let Ok(total) = file.metadata().map(|metadata| metadata.len()) else {
        let _ = request.respond(Response::empty(404));
        return;
    };
    let range = if request.method() == &Method::Get
        && !request
            .headers()
            .iter()
            .any(|header| header.field.equiv("If-Range"))
    {
        request
            .headers()
            .iter()
            .find(|header| header.field.equiv("Range"))
            .map(|header| header.value.as_str())
    } else {
        None
    };
    let mut headers = vec![
        header("Accept-Ranges", "bytes"),
        header("Access-Control-Allow-Origin", "*"),
        header(
            "Access-Control-Expose-Headers",
            "Accept-Ranges, Content-Range",
        ),
        header("Cache-Control", "no-store"),
        header("Content-Type", mime),
        header("X-Content-Type-Options", "nosniff"),
    ];
    let (start, length, status) = match range {
        Some(range) => match HttpRange::parse(range, total).as_deref() {
            Ok([part]) if part.length != 0 => {
                let end = part.start + part.length - 1;
                headers.push(header(
                    "Content-Range",
                    &format!("bytes {}-{end}/{total}", part.start),
                ));
                (part.start, part.length, 206)
            }
            Ok(parts) if parts.len() > 1 => (0, total, 200),
            _ => {
                let _ = request.respond(
                    Response::empty(416)
                        .with_header(header("Content-Range", &format!("bytes */{total}")))
                        .with_header(header("Access-Control-Allow-Origin", "*")),
                );
                return;
            }
        },
        None => (0, total, 200),
    };
    let (mut file, Ok(size)) = (file, usize::try_from(length)) else {
        let _ = request.respond(Response::empty(500));
        return;
    };
    if file.seek(SeekFrom::Start(start)).is_err() {
        let _ = request.respond(Response::empty(500));
        return;
    }
    let response = Response::new(
        StatusCode(status),
        headers,
        file.take(length),
        Some(size),
        None,
    )
    .with_chunked_threshold(usize::MAX);
    let _ = request.respond(response);
}
