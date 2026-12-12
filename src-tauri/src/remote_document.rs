use crate::scene::Media;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use reqwest::{Client, Response, Url, dns, header, redirect};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Write},
    net::{IpAddr, ToSocketAddrs},
    path::Path,
    sync::Arc,
    time::Duration,
};
use tempfile::NamedTempFile;
use zip::ZipArchive;

const MAX_DOCUMENT_BYTES: u64 = 256 * 1024 * 1024;
fn document_size_ok(bytes: u64) -> bool {
    bytes <= MAX_DOCUMENT_BYTES
}
const PROBE_BYTES: usize = 1024;

pub(crate) enum Import {
    NotDocument,
    Local(Media),
    LinkOnly(String),
}

struct PublicDns;

impl dns::Resolve for PublicDns {
    fn resolve(&self, name: dns::Name) -> dns::Resolving {
        let host = name.as_str().to_owned();
        Box::pin(async move {
            let addresses = tauri::async_runtime::spawn_blocking(move || {
                let addresses: Vec<_> = (host.as_str(), 0)
                    .to_socket_addrs()?
                    .filter(|address| public_ip(address.ip()))
                    .collect();
                if addresses.is_empty() {
                    return Err(io::Error::new(
                        io::ErrorKind::PermissionDenied,
                        "Public address required",
                    ));
                }
                Ok(addresses)
            })
            .await??;
            Ok(Box::new(addresses.into_iter()) as dns::Addrs)
        })
    }
}

pub(crate) fn client() -> reqwest::Result<Client> {
    Client::builder()
        .connect_timeout(Duration::from_secs(6))
        .read_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(60))
        .redirect(redirect::Policy::none())
        .no_proxy()
        .dns_resolver(Arc::new(PublicDns))
        .build()
}

pub(crate) fn public_url(url: &Url) -> bool {
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return false;
    }
    let Some(url::Host::Domain(host)) = url.host() else {
        return false;
    };
    let host = host.trim_end_matches('.');
    host.contains('.')
        && ![".local", ".localhost", ".internal", ".test", ".onion"]
            .iter()
            .any(|suffix| host.ends_with(suffix))
}

fn public_ip(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            !(ip.is_private()
                || ip.is_loopback()
                || ip.is_link_local()
                || ip.is_documentation()
                || a == 0
                || a >= 224
                || a == 100 && (64..=127).contains(&b)
                || a == 192 && b == 0 && [0, 2].contains(&c)
                || a == 192 && b == 88 && c == 99
                || a == 198 && [18, 19].contains(&b))
        }
        IpAddr::V6(ip) => {
            let [a, b, ..] = ip.segments();
            (0x2000..0x4000).contains(&a)
                && !(a == 0x2001 && (b < 0x200 || b == 0xdb8)
                    || a == 0x2002
                    || a == 0x3fff && b < 0x1000)
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Format {
    Pdf,
    Epub,
    Tiff,
    Cbz,
    Cbr,
    Djvu,
    Xps,
    Oxps,
    Pptx,
    Odp,
    Docx,
    Odt,
    Mobi,
    Azw3,
}

impl Format {
    fn from_extension(extension: &str) -> Option<Self> {
        Some(match extension.to_ascii_lowercase().as_str() {
            "pdf" => Self::Pdf,
            "epub" => Self::Epub,
            "tif" | "tiff" => Self::Tiff,
            "cbz" => Self::Cbz,
            "cbr" => Self::Cbr,
            "djv" | "djvu" => Self::Djvu,
            "xps" => Self::Xps,
            "oxps" => Self::Oxps,
            "pptx" => Self::Pptx,
            "odp" => Self::Odp,
            "docx" => Self::Docx,
            "odt" => Self::Odt,
            "mobi" => Self::Mobi,
            "azw3" => Self::Azw3,
            _ => return None,
        })
    }

    fn from_mime(mime: &str) -> Option<Self> {
        Some(match mime {
            "application/pdf" | "application/x-pdf" => Self::Pdf,
            "application/epub+zip" => Self::Epub,
            "image/tiff" | "image/x-tiff" => Self::Tiff,
            "application/vnd.comicbook+zip" | "application/x-cbz" => Self::Cbz,
            "application/vnd.comicbook-rar" | "application/x-cbr" => Self::Cbr,
            "image/vnd.djvu" | "image/x-djvu" => Self::Djvu,
            "application/vnd.ms-xpsdocument" => Self::Xps,
            "application/oxps" => Self::Oxps,
            "application/vnd.openxmlformats-officedocument.presentationml.presentation" => {
                Self::Pptx
            }
            "application/vnd.oasis.opendocument.presentation" => Self::Odp,
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => Self::Docx,
            "application/vnd.oasis.opendocument.text" => Self::Odt,
            "application/x-mobipocket-ebook" => Self::Mobi,
            "application/vnd.amazon.mobi8-ebook" => Self::Azw3,
            _ => return None,
        })
    }

    fn extension(self) -> &'static str {
        match self {
            Self::Pdf => "pdf",
            Self::Epub => "epub",
            Self::Tiff => "tiff",
            Self::Cbz => "cbz",
            Self::Cbr => "cbr",
            Self::Djvu => "djvu",
            Self::Xps => "xps",
            Self::Oxps => "oxps",
            Self::Pptx => "pptx",
            Self::Odp => "odp",
            Self::Docx => "docx",
            Self::Odt => "odt",
            Self::Mobi => "mobi",
            Self::Azw3 => "azw3",
        }
    }

    fn from_name(name: &str) -> Option<Self> {
        Self::from_extension(name.rsplit_once('.')?.1)
    }

    fn uses_zip(self) -> bool {
        matches!(
            self,
            Self::Epub
                | Self::Cbz
                | Self::Xps
                | Self::Oxps
                | Self::Pptx
                | Self::Odp
                | Self::Docx
                | Self::Odt
        )
    }
}

fn url_name(url: &Url) -> Option<String> {
    let name = url
        .path_segments()?
        .next_back()
        .filter(|name| !name.is_empty())?;
    Some(
        percent_encoding::percent_decode_str(name)
            .decode_utf8_lossy()
            .into_owned(),
    )
}

pub(crate) fn is_document_url(url: &Url) -> bool {
    url_name(url)
        .as_deref()
        .and_then(Format::from_name)
        .is_some()
}

pub(crate) fn unavailable_name(url: &Url) -> Option<String> {
    let name = url_name(url)?;
    Some(safe_file_name(Some(&name), Format::from_name(&name)?))
}

pub(crate) fn mime(response: &Response) -> String {
    response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .unwrap_or_default()
        .trim()
        .to_ascii_lowercase()
}

pub(crate) fn is_document_mime(mime: &str) -> bool {
    Format::from_mime(mime).is_some()
}

fn disposition_name(value: &str) -> Option<String> {
    let mut parameters = value
        .split(';')
        .skip(1)
        .filter_map(|part| part.trim().split_once('='));
    let mut plain_name = None;
    for (name, value) in &mut parameters {
        let value = value.trim().trim_matches('"');
        if name.trim_end().eq_ignore_ascii_case("filename*") {
            if let Some((encoding, rest)) = value.split_once('\'')
                && encoding.eq_ignore_ascii_case("utf-8")
                && let Some((_, encoded)) = rest.split_once('\'')
                && let Ok(name) = percent_encoding::percent_decode_str(encoded).decode_utf8()
                && !name.is_empty()
            {
                return Some(name.into_owned());
            }
        } else if name.trim_end().eq_ignore_ascii_case("filename") && !value.is_empty() {
            plain_name = Some(value.to_owned());
        }
    }
    plain_name
}

fn safe_file_name(name: Option<&str>, format: Format) -> String {
    let name = name
        .unwrap_or("Document")
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("Document");
    let (stem, existing_extension) = name.rsplit_once('.').unwrap_or((name, ""));
    let mut stem: String = stem
        .chars()
        .take(64)
        .map(|character| {
            if character.is_control() || "<>:\"/\\|?*".contains(character) {
                '_'
            } else {
                character
            }
        })
        .collect();
    stem = stem.trim_matches(['.', ' ']).to_owned();
    let device = stem
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    if matches!(
        device.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || device
        .strip_prefix("COM")
        .or_else(|| device.strip_prefix("LPT"))
        .is_some_and(|port| port.chars().count() == 1 && "0123456789¹²³".contains(port))
    {
        stem.insert(0, '_');
    }
    if stem.is_empty() {
        stem.push_str("Document");
    }
    let extension = if Format::from_extension(existing_extension) == Some(format) {
        existing_extension
    } else {
        format.extension()
    };
    format!("{stem}.{extension}")
}

fn sniff(bytes: &[u8], expected: Option<Format>) -> Option<Format> {
    let pdf_header = bytes
        .strip_prefix(b"\xef\xbb\xbf")
        .unwrap_or(bytes)
        .trim_ascii_start();
    if pdf_header.starts_with(b"%PDF-") {
        Some(Format::Pdf)
    } else if [b"II*\0", b"MM\0*", b"II+\0", b"MM\0+"]
        .iter()
        .any(|magic| bytes.starts_with(*magic))
    {
        Some(Format::Tiff)
    } else if bytes.starts_with(b"Rar!\x1a\x07\x00") || bytes.starts_with(b"Rar!\x1a\x07\x01\x00") {
        Some(Format::Cbr)
    } else if bytes.starts_with(b"AT&TFORM") && matches!(bytes.get(12..16), Some(b"DJVU" | b"DJVM"))
    {
        Some(Format::Djvu)
    } else if bytes.get(60..68) == Some(b"BOOKMOBI") {
        Some(if expected == Some(Format::Azw3) {
            Format::Azw3
        } else {
            Format::Mobi
        })
    } else if bytes.starts_with(b"PK\x03\x04") {
        let first_is_epub_mimetype = bytes.get(26..30) == Some(b"\x08\0\0\0")
            && bytes.get(30..58) == Some(b"mimetypeapplication/epub+zip");
        if first_is_epub_mimetype {
            Some(Format::Epub)
        } else {
            expected.filter(|format| format.uses_zip())
        }
    } else {
        None
    }
}

fn zip_matches(path: &Path, format: Format) -> Option<bool> {
    let mut archive = ZipArchive::new(File::open(path).ok()?).ok()?;
    match format {
        Format::Epub | Format::Odp | Format::Odt => {
            let mut mime = String::new();
            archive
                .by_name("mimetype")
                .ok()?
                .take(128)
                .read_to_string(&mut mime)
                .ok()?;
            Some(
                Format::from_mime(&mime) == Some(format)
                    && (format != Format::Epub
                        || archive.index_for_name("META-INF/container.xml").is_some()),
            )
        }
        Format::Xps | Format::Oxps => {
            let mut content_types = String::new();
            archive
                .by_name("[Content_Types].xml")
                .ok()?
                .take(64 * 1024)
                .read_to_string(&mut content_types)
                .ok()?;
            Some(
                content_types
                    .to_ascii_lowercase()
                    .contains(if format == Format::Xps {
                        "application/vnd.ms-package.xps-fixeddocumentsequence+xml"
                    } else {
                        "application/oxps-fixeddocumentsequence+xml"
                    })
                    && archive.index_for_name("_rels/.rels").is_some(),
            )
        }
        Format::Docx => Some(archive.index_for_name("word/document.xml").is_some()),
        Format::Pptx => Some(archive.index_for_name("ppt/presentation.xml").is_some()),
        Format::Cbz => Some(archive.file_names().any(|name| {
            matches!(
                name.rsplit_once('.')
                    .map(|(_, extension)| extension.to_ascii_lowercase())
                    .as_deref(),
                Some("jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp")
            )
        })),
        _ => None,
    }
}

pub(crate) async fn import(
    profile: &Path,
    url: &Url,
    content_type: &str,
    response: &mut Response,
    probe: &mut Vec<u8>,
) -> Import {
    let expected_size = response.content_length();
    if matches!(content_type, "text/html" | "application/xhtml+xml") {
        return Import::NotDocument;
    }
    let disposition = response
        .headers()
        .get(header::CONTENT_DISPOSITION)
        .and_then(|value| value.to_str().ok())
        .and_then(disposition_name);
    let url_name = url_name(url);
    let expected = Format::from_mime(content_type)
        .or_else(|| disposition.as_deref().and_then(Format::from_name))
        .or_else(|| url_name.as_deref().and_then(Format::from_name));
    let name = disposition.as_deref().or_else(|| url_name.as_deref());
    if expected.is_none()
        && !matches!(
            content_type,
            "" | "application/octet-stream" | "application/zip" | "binary/octet-stream"
        )
    {
        return Import::NotDocument;
    }
    if let Some(format) = expected
        && expected_size.is_some_and(|n| !document_size_ok(n))
    {
        return Import::LinkOnly(safe_file_name(name, format));
    }
    while probe.len() < PROBE_BYTES {
        match response.chunk().await {
            Ok(Some(chunk)) => probe.extend_from_slice(&chunk),
            Ok(None) => break,
            Err(_) => {
                return expected.map_or(Import::NotDocument, |format| {
                    Import::LinkOnly(safe_file_name(name, format))
                });
            }
        }
    }
    let Some(format) = sniff(&probe[..probe.len().min(PROBE_BYTES)], expected) else {
        return Import::NotDocument;
    };
    let name = safe_file_name(name, format);
    if response.headers().contains_key(header::CONTENT_RANGE)
        || expected_size.is_some_and(|length| !document_size_ok(length))
    {
        return Import::LinkOnly(name);
    }
    let cache = profile.join("remote-documents");
    match persist_document(&cache, response, probe, format, &name, expected_size).await {
        Some(media) => Import::Local(media),
        None => Import::LinkOnly(name),
    }
}

async fn persist_document(
    cache: &Path,
    response: &mut Response,
    first_bytes: &[u8],
    format: Format,
    name: &str,
    expected_size: Option<u64>,
) -> Option<Media> {
    fs::create_dir_all(cache).ok()?;
    let mut temp = NamedTempFile::new_in(cache).ok()?;
    let mut hash = Sha256::new();
    let mut size = first_bytes.len() as u64;
    if !document_size_ok(size) {
        return None;
    }
    hash.update(first_bytes);
    temp.write_all(first_bytes).ok()?;
    while let Some(chunk) = response.chunk().await.ok()? {
        size = size.checked_add(chunk.len() as u64)?;
        if !document_size_ok(size) {
            return None;
        }
        hash.update(&chunk);
        temp.write_all(&chunk).ok()?;
    }
    if expected_size.is_some_and(|expected| expected != size) {
        return None;
    }
    let folder = cache.join(URL_SAFE_NO_PAD.encode(hash.finalize()));
    let name = name.to_owned();
    tauri::async_runtime::spawn_blocking(move || {
        if format.uses_zip() && zip_matches(temp.path(), format) != Some(true) {
            return None;
        }
        fs::create_dir_all(&folder).ok()?;
        let path = folder.join(&name);
        if let Err(error) = temp.persist_noclobber(&path) {
            if error.error.kind() != io::ErrorKind::AlreadyExists
                || !fs::symlink_metadata(&path)
                    .is_ok_and(|metadata| metadata.is_file() && metadata.len() == size)
            {
                return None;
            }
        }
        let mut media = Media::new("file", path.to_string_lossy(), name);
        media.size = Some(size);
        Some(media)
    })
    .await
    .ok()?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn document_bytes_accept_the_boundary_only() {
        for (size, valid) in [
            (MAX_DOCUMENT_BYTES - 1, true),
            (MAX_DOCUMENT_BYTES, true),
            (MAX_DOCUMENT_BYTES + 1, false),
        ] {
            assert_eq!(document_size_ok(size), valid);
        }
    }

    #[test]
    fn identifies_real_document_bytes_without_trusting_extensions() {
        assert_eq!(sniff(b"%PDF-1.7", None), Some(Format::Pdf));
        assert_eq!(sniff(b"\xef\xbb\xbf\n%PDF-1.7", None), Some(Format::Pdf));
        assert_eq!(
            sniff(b"<!DOCTYPE html><title>Sign in</title>", Some(Format::Pdf)),
            None
        );
        assert_eq!(sniff(b"II*\0", None), Some(Format::Tiff));
        assert_eq!(sniff(b"PK\x03\x04", None), None);
        assert_eq!(sniff(b"PK\x03\x04", Some(Format::Docx)), Some(Format::Docx));
        let mut epub = b"PK\x03\x04".to_vec();
        epub.resize(26, 0);
        epub.extend_from_slice(b"\x08\0\0\0mimetypeapplication/epub+zip");
        assert_eq!(sniff(&epub, None), Some(Format::Epub));
    }

    #[test]
    fn accepts_download_names_without_unsafe_paths() {
        let header = "attachment; filename=fallback.pdf; filename*=UTF-8''%C4%90%E1%BB%8Dc%20th%E1%BB%AD.pdf";
        assert_eq!(disposition_name(header).as_deref(), Some("Đọc thử.pdf"));
        assert_eq!(
            safe_file_name(Some("../../draft\\CON.old"), Format::Pdf),
            "_CON.pdf"
        );
        assert_eq!(safe_file_name(Some("Scan.TIF"), Format::Tiff), "Scan.TIF");
    }

    #[test]
    fn public_fetches_filter_local_addresses_and_unsafe_urls() {
        for address in [
            "127.0.0.1",
            "10.2.3.4",
            "169.254.169.254",
            "100.64.0.1",
            "::1",
            "::ffff:127.0.0.1",
            "fd00::1",
            "2001:db8::1",
        ] {
            assert!(!public_ip(address.parse().unwrap()), "{address}");
        }
        assert!(public_ip("8.8.8.8".parse().unwrap()));
        assert!(public_ip("2606:4700::1111".parse().unwrap()));
        for address in [
            "http://127.0.0.1/index.pdf",
            "https://docs.local/",
            "https://user@example.com/",
            "file:///doc.pdf",
        ] {
            assert!(!public_url(&Url::parse(address).unwrap()), "{address}");
        }
        assert!(public_url(
            &Url::parse("https://www.example.com/download").unwrap()
        ));
    }

    #[test]
    fn validates_the_content_of_zip_documents() {
        let mut archive = NamedTempFile::new().unwrap();
        let mut writer = zip::ZipWriter::new(archive.as_file_mut());
        for (name, content) in [
            ("mimetype", "application/epub+zip"),
            ("META-INF/container.xml", "<container/>"),
        ] {
            writer
                .start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            writer.write_all(content.as_bytes()).unwrap();
        }
        writer.finish().unwrap();
        assert_eq!(zip_matches(archive.path(), Format::Epub), Some(true));
        assert_eq!(zip_matches(archive.path(), Format::Docx), Some(false));
    }

    #[test]
    fn imports_a_direct_response_and_preserves_original_bytes() {
        use std::collections::HashSet;

        let server = tiny_http::Server::http("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://{}/download", server.server_addr())).unwrap();
        let pdf = b"%PDF-1.7\n%%EOF\n";
        let server_thread = std::thread::spawn(move || {
            let request = server.recv().unwrap();
            request
                .respond(
                    tiny_http::Response::from_data(pdf).with_header(
                        tiny_http::Header::from_bytes(
                            "Content-Disposition",
                            "attachment; filename=Artbook.pdf",
                        )
                        .unwrap(),
                    ),
                )
                .unwrap();
        });
        let profile = tempfile::tempdir().unwrap();
        let mut probe = Vec::new();
        let imported = tauri::async_runtime::block_on(async {
            let client = Client::builder().no_proxy().build().unwrap();
            let mut response = client.get(url.clone()).send().await.unwrap();
            import(
                profile.path(),
                &url,
                "application/octet-stream",
                &mut response,
                &mut probe,
            )
            .await
        });
        server_thread.join().unwrap();
        let Import::Local(media) = imported else {
            panic!("Expected an imported document")
        };
        assert_eq!(media.name, "Artbook.pdf");
        assert_eq!(media.size, Some(pdf.len() as u64));
        let downloaded = std::path::PathBuf::from(media.path);
        assert_eq!(fs::read(&downloaded).unwrap(), pdf);

        let receiver = tempfile::tempdir().unwrap();
        let board = receiver.path().join("Shared.frame");
        let source_url = "https://example.com/download";
        crate::board_bundle::save(
            &board,
            serde_json::json!({"elements": [{"type": "file", "path": downloaded, "sourceUrl": source_url}]}),
            &HashSet::from([downloaded]),
        )
        .unwrap();
        drop(profile);
        let (manifest, extracted) = crate::board_bundle::open(&board, receiver.path()).unwrap();
        let extracted = extracted.unwrap();
        let opened = crate::scene::items(&manifest, Some(&extracted)).unwrap();
        assert_eq!(opened[0].0["name"], "Artbook.pdf");
        assert_eq!(opened[0].0["sourceUrl"], source_url);
        assert_eq!(
            fs::read(opened[0].0["path"].as_str().unwrap()).unwrap(),
            pdf
        );
    }
}
