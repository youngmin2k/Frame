#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod board_bundle;
mod board_preview;
mod board_protection;
mod board_save;
mod card_ocr;
#[cfg(windows)]
mod clipboard_media;
mod jobs;
mod library;
#[cfg(windows)]
mod document_association;
#[cfg(windows)]
mod document_preview;
mod ebook_conversion;
mod epub_document;
#[cfg(windows)]
mod eyedropper;
mod file_thumbnail;
#[cfg(target_os = "linux")]
mod local_media;
mod media_session;
mod model_assets;
mod package_cache;
mod overview;
mod paged_document;
mod pinterest;
mod pur_import;
mod recovery;
mod remote_document;
#[cfg(windows)]
mod remove_background;
mod scene;
mod sharing;
mod transfers;
mod translation;
#[cfg(windows)]
mod updater;
mod video_posters;
mod video_optimize;
mod versions;
mod web_video;
#[cfg(windows)]
mod website_preview;
#[cfg(windows)]
mod window_overlay;
mod x_video;

#[cfg(not(windows))]
use base64::{Engine, engine::general_purpose::STANDARD};
use rfd::{AsyncFileDialog, AsyncMessageDialog, MessageButtons, MessageDialogResult, MessageLevel};
use scene::{Media, describe, is_board, web_url};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tauri::menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, WindowEvent};
use uuid::Uuid;

struct Runtime {
    dirty: AtomicBool,
    closing: AtomicBool,
    recent: Mutex<Vec<PathBuf>>,
    partial_boards: Mutex<board_protection::PartialBoards>,
    allowed: package_cache::Allowed,
    packages: Arc<package_cache::PackageCache>,
    previews: Mutex<HashMap<PathBuf, RasterPreview>>,
    file_thumbnails: file_thumbnail::FileThumbnails,
    video_posters: Arc<video_posters::VideoPosters>,
    player_origin: String,
    #[cfg(target_os = "linux")]
    local_media: Arc<local_media::LocalMedia>,
    profile: PathBuf,
    library: Arc<Mutex<library::Library>>,
    jobs: jobs::Jobs,
    package_cache: PathBuf,
    transfers: Mutex<HashMap<Uuid, transfers::Transfer>>,
    share_batches: Mutex<HashMap<Uuid, Arc<sharing::Batch>>>,
    #[cfg(windows)]
    background_removal: remove_background::BackgroundRemoval,
    client: reqwest::Client,
    public_link_client: reqwest::Client,
    recovery: Option<Arc<recovery::Recovery>>,
    tab_recoveries: Mutex<HashMap<Uuid, Arc<recovery::Recovery>>>,
    #[cfg(windows)]
    startup_board: Mutex<Option<PathBuf>>,
    #[cfg(windows)]
    installed_release: Value,
    #[cfg(windows)]
    restart: Arc<Mutex<Option<updater::Restart>>>,
}

fn err(error: impl std::fmt::Display) -> String {
    error.to_string()
}

fn close_previews(app: &AppHandle) {
    web_video::close_all(app);
    #[cfg(windows)]
    website_preview::close_all(app);
}

fn input<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or_default()
}

fn authorize(
    app: &AppHandle,
    state: &Runtime,
    media: &Media,
    result: &mut Value,
    new_import: bool,
    package: Option<&Path>,
) {
    if let Some(path) = video_posters::key(media).and_then(|key| state.video_posters.find(&key)) {
        if app.asset_protocol_scope().allow_file(&path).is_ok() {
            result["cachedPosterPath"] = json!(path);
        }
    }
    let Some(path) = media.local_path() else {
        return;
    };
    // open_board grants the extracted directory once, including model dependencies.
    // Avoid installing thousands of additional per-file patterns in Tauri's scope.
    let package = package.filter(|root| path.starts_with(root));
    if package.is_some() {
        // scene::describe already queried this private file and verified its type.
        if media.size.is_none() {
            return;
        }
    } else {
        if !path.is_file() {
            return;
        }
        if path.starts_with(&state.package_cache) {
            state.packages.pin(path);
        }
        let _ = app.asset_protocol_scope().allow_file(path);
        if media.kind == "model" && let Some(parent) = path.parent() {
            let _ = app.asset_protocol_scope().allow_directory(parent, true);
        }
    }
    if let Ok(mut paths) = state.allowed.lock() {
        paths.insert(path.to_path_buf());
    }
    #[cfg(target_os = "linux")]
    if matches!(media.kind.as_str(), "audio" | "video")
        && let Some(url) = state.local_media.url(&state.player_origin, path)
    {
        result["src"] = json!(url);
    }
    let ext = scene::extension(&media.path);
    if new_import && matches!(ext.as_str(), "tif" | "tiff") && paged_document::is_multipage_tiff(path) {
        result["type"] = json!("file");
    }
    if result["type"] != "file" && matches!(ext.as_str(), "psd" | "tif" | "tiff") {
        match raster_preview(app, state, path, &ext, package) {
            Some(preview) => result["previewPath"] = json!(preview),
            None => result["type"] = json!("file"),
        }
    }
    if matches!(ext.as_str(), "heic" | "heif" | "heics") {
        result["type"] = json!("file");
    }
    if result["type"] == "file" && file_thumbnail::eligible(&ext) {
        result["canPreviewFile"] = json!(true);
    }
    if result["type"] == "file"
        && (matches!(ext.as_str(), "pdf" | "epub" | "mobi" | "azw3") || paged_document::supports(&ext))
        && let Ok(source_metadata) = path.metadata()
    {
        let modified = source_metadata.modified().ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |stamp| stamp.as_nanos());
        result["documentVersion"] = json!(format!("{}:{modified}", source_metadata.len()));
    }
}

struct RasterPreview {
    modified: std::time::SystemTime,
    bytes: u64,
    file: PathBuf,
}

fn raster_preview(
    app: &AppHandle,
    state: &Runtime,
    path: &Path,
    ext: &str,
    package: Option<&Path>,
) -> Option<PathBuf> {
    let mut previews = state.previews.lock().ok()?;
    let metadata = path.metadata().ok()?;
    let modified = metadata.modified().ok();
    if let Some(cached) = previews.get(path)
        && Some(cached.modified) == modified && cached.bytes == metadata.len() && cached.file.is_file()
    {
        return Some(cached.file.clone());
    }
    let pixels = if ext == "psd" {
        let data = fs::read(path).ok()?;
        let doc = psd::Psd::from_bytes(&data).ok()?;
        image::DynamicImage::ImageRgba8(image::RgbaImage::from_raw(
            doc.width(),
            doc.height(),
            doc.rgba(),
        )?)
    } else {
        image::ImageReader::open(path)
            .ok()?
            .with_guessed_format()
            .ok()?
            .decode()
            .ok()?
    };
    let folder = package.unwrap_or(&state.package_cache).join("previews");
    fs::create_dir_all(&folder).ok()?;
    let file = folder.join(format!("{}.png", Uuid::new_v4()));
    if pixels.width() > 1800 || pixels.height() > 1800 {
        pixels.thumbnail(1800, 1800).save(&file).ok()?;
    } else {
        pixels.save(&file).ok()?;
    }
    if package.is_none() {
        app.asset_protocol_scope().allow_file(&file).ok()?;
    }
    if let Some(modified) = modified {
        if previews.len() >= 256 && previews.len().is_multiple_of(256) {
            previews.retain(|_, entry| entry.file.is_file());
        }
        previews.insert(path.to_path_buf(), RasterPreview {
            file: file.clone(),
            modified,
            bytes: metadata.len(),
        });
    }
    Some(file)
}

fn playable(app: &AppHandle, state: &Runtime, media: Media) -> Value {
    let mut result = json!(media);
    authorize(app, state, &media, &mut result, true, None);
    result
}

fn media_paths(app: &AppHandle, state: &Runtime, paths: &[PathBuf]) -> Vec<Value> {
    paths
        .iter()
        .filter(|path| path.is_file() && !is_board(path))
        .filter_map(|path| {
            let media = describe(&path.to_string_lossy(), None, None)?;
            Some(playable(app, state, media))
        })
        .collect()
}

fn remember(state: &Runtime, path: &Path) {
    if let Ok(mut recent) = state.recent.lock() {
        recent.retain(|entry| entry != path);
        recent.insert(0, path.to_path_buf());
        recent.truncate(8);
        let _ = fs::create_dir_all(&state.profile);
        if let Ok(data) = serde_json::to_vec(&*recent) {
            let _ = fs::write(state.profile.join("recent.json"), data);
        }
    }
}

fn board_items(
    app: &AppHandle,
    state: &Runtime,
    data: &Value,
    directory: Option<&Path>,
) -> Result<Vec<Value>, String> {
    let package = directory.filter(|directory| state.packages.owns(directory));
    Ok(scene::items(data, directory)?
        .into_iter()
        .map(|(mut item, media)| {
            if let Some(media) = media {
                authorize(app, state, &media, &mut item, false, package);
            }
            item
        })
        .collect())
}

fn opening_preview(app: &AppHandle, payload: &Value) -> Option<board_preview::Preview> {
    let request = &payload["preview"];
    let id = Uuid::parse_str(request["id"].as_str()?).ok()?;
    let app = app.clone();
    Some(board_preview::Preview {
        width: request["width"].as_u64()?.min(16384) as u32,
        height: request["height"].as_u64()?.min(16384) as u32,
        send: Box::new(move |images| { let _ = app.emit_to("main", &format!("board-preview-{id}"), images); }),
    })
}

async fn open_board(app: &AppHandle, state: &Runtime, path: PathBuf, payload: &Value) -> Result<Value, String> {
    if scene::extension(&path.to_string_lossy()) == "pur" {
        let cache = state.package_cache.clone();
        let (data, directory, skipped) =
            tauri::async_runtime::spawn_blocking(move || pur_import::import(&path, &cache))
                .await
                .map_err(err)??;
        let mut result = board_response(app, state, &data, Some(&directory), None)?;
        result["importedPureRef"] = json!(true);
        result["scene"]["skipped"] = json!(skipped.notes + skipped.unresolved + skipped.transforms);
        result["pureRefOmissions"] = json!(skipped);
        return Ok(result);
    }
    if !is_board(&path) {
        return Err("Choose a .frame or .purgif board.".into());
    }
    let source = path.clone();
    let cache = state.package_cache.clone();
    let packages = state.packages.clone();
    let preview = opening_preview(app, payload);
    let allowed = state.allowed.clone();
    let (data, handle, revision) =
        tauri::async_runtime::spawn_blocking(move || {
            let version = board_save::opening_revision(&source)?;
            let (data, handle) = packages.open_with_preview(&source, &cache, allowed, preview)?;
            let mut current = board_save::ExpectedRevision::new(Some(&version));
            if !matches!(current.check(&source), Ok(true)) {
                if let Some((id, _)) = handle { let _ = packages.release(id); }
                return Err::<_, String>("The board changed while opening. Open it again.".into());
            }
            Ok((data, handle, current.confirmed_token().unwrap_or(version)))
        })
            .await
            .map_err(err)??;
    let mut response = if let Some((lease, folder)) = handle {
        let opened = app.asset_protocol_scope().allow_directory(&folder, true).map_err(err)
            .and_then(|_| board_response(app, state, &data, Some(&folder), Some(&path)));
        let mut response = opened.inspect_err(|_| { let _ = state.packages.release(lease); })?;
        response["packageLease"] = json!(lease);
        response
    } else {
        board_response(app, state, &data, path.parent(), Some(&path))?
    };
    response["diskRevision"] = json!(revision);
    remember(state, &path);
    Ok(response)
}

fn board_response(
    app: &AppHandle,
    state: &Runtime,
    data: &Value,
    directory: Option<&Path>,
    path: Option<&Path>,
) -> Result<Value, String> {
    let elements = board_items(app, state, data, directory)?;
    let skipped = data["elements"]
        .as_array()
        .map_or(0, Vec::len)
        .saturating_sub(elements.len());
    if let Some(path) = path {
        state.partial_boards.lock().map_err(err)?.record(path, skipped);
    }
    let scale = data["currentScale"]
        .as_f64()
        .unwrap_or(1.0)
        .clamp(0.01, 8.0);
    Ok(json!({"filePath":path, "scene":{
        "elements":elements, "skipped":skipped, "currentScale":scale,
        "sections":scene::board_organization(data, "sections"),
        "savedViews":scene::board_organization(data, "savedViews"),
        "translate":{
            "translateX":data["translate"]["translateX"].as_f64().unwrap_or(0.0),
            "translateY":data["translate"]["translateY"].as_f64().unwrap_or(0.0)
        }
    }}))
}

async fn save_board(
    window: &WebviewWindow,
    state: &Runtime,
    mut value: Value,
) -> Result<Value, String> {
    let job = state.jobs.start(&value)?;
    let previous = PathBuf::from(input(&value, "path"));
    let mut path = previous.clone();
    let partial = state.partial_boards.lock().map_err(err)?.skipped(&previous) > 0;
    let copy_only = value["copyOnly"] == true;
    let share = copy_only && value["share"] == true;
    if partial || copy_only || value["saveAs"].as_bool().unwrap_or(false)
        || scene::extension(&path.to_string_lossy()) != "frame"
    {
        let mut dialog = AsyncFileDialog::new()
            .set_parent(window)
            .set_title(if partial { "Save a copy of the loaded cards" } else { "Save board" })
            .add_filter("Frame board", &["frame"])
            .set_file_name(format!(
                "{}{}.frame",
                previous
                    .file_stem()
                    .and_then(|name| name.to_str())
                    .unwrap_or("Untitled board"),
                if partial || copy_only { " copy" } else { "" }
            ));
        if let Some(parent) = previous.parent().filter(|path| path.is_dir()) {
            dialog = dialog.set_directory(parent);
        }
        let Some(selected) = dialog.save_file().await else {
            return Ok(Value::Null);
        };
        path = selected.path().to_path_buf();
        if scene::extension(&path.to_string_lossy()) != "frame" {
            path.set_extension("frame");
        }
    }
    if value["otherBoards"].as_array().is_some_and(|paths| paths.iter().filter_map(Value::as_str)
        .any(|open| board_protection::same_path(&path, Path::new(open)))) {
        return Err("This board is already open in another tab. Choose a different filename.".into());
    }
    // Validate the final path after dialog selection and extension normalization.
    state.partial_boards.lock().map_err(err)?.check_target(&path)?;
    let target = path.clone();
    let profile = state.profile.clone();
    let expected = value["diskRevision"].as_str().map(str::to_owned);
    let scene = value["scene"].take();
    let allowed = state.allowed.lock().map_err(err)?.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let expected = if copy_only {
            if board_protection::same_path(&previous, &target) || target.try_exists().map_err(err)? {
                return Err("Choose a new filename for the copy to keep both boards.".into());
            }
            None
        } else if board_protection::same_path(&previous, &target) {
            expected
        } else {
            // A different target was explicitly chosen in the native Save As dialog.
            board_save::revision(&target)?
        };
        if share {
            return board_save::save_share_with_cancel(
                &profile, &target, scene, &allowed, Some(job.flag()),
            );
        }
        board_save::save_with_cancel(
            &profile, &target, expected.as_deref(), scene, &allowed, Some(job.flag()),
        )
    })
        .await
        .map_err(err)??;
    let board_save::Outcome::Saved(revision, warning) = outcome else {
        return Ok(json!({"conflict":true,"filePath":path}));
    };
    remember(state, &path);
    Ok(json!({"filePath":path,"diskRevision":revision,"historyWarning":warning}))
}

async fn resolve_link(
    app: &AppHandle,
    state: &Runtime,
    link: &str,
    hint: Option<&str>,
    expand_post: bool,
) -> Result<Value, String> {
    if expand_post && let Some(post) = web_url(link.trim()).as_ref().and_then(x_video::Post::parse) {
        let source = post.link();
        let cards = x_video::resolve_all(&state.client, &post, hint).await;
        let grouped = cards.len() > 1;
        let mut resolved = Vec::with_capacity(cards.len());
        for card in cards {
            let mut item = playable(app, state, card.media);
            item["sourceUrl"] = json!(source.as_str());
            if grouped {
                item["aspect"] = json!(card.aspect);
            }
            resolved.push(item);
        }
        return Ok(if grouped {
            json!({ "xAttachments": resolved })
        } else {
            resolved.pop().unwrap_or(Value::Null)
        });
    }
    let mut link_only = false;
    let media = resolve_link_media(state, link, hint, &mut link_only).await?;
    Ok(media.map_or(Value::Null, |media| {
        let downloaded_document = media.kind == "file" && media.local_path().is_some();
        let mut item = playable(app, state, media);
        if downloaded_document || (item["type"] == "image"
            && web_url(link.trim()).as_ref().and_then(x_video::Post::parse).is_some()) {
            item["sourceUrl"] = json!(link.trim());
        }
        if link_only {
            item["documentLinkOnly"] = json!(true);
        }
        item
    }))
}

async fn resolve_link_media(
    state: &Runtime,
    link: &str,
    hint: Option<&str>,
    link_only: &mut bool,
) -> Result<Option<Media>, String> {
    let Some(mut url) = web_url(link.trim()) else {
        return Ok(None);
    };
    if pinterest::is_pin_link(&url) {
        return Ok(Some(pinterest::resolve(&state.client, url, hint).await));
    }
    if let Some(post) = x_video::Post::parse(&url) {
        return Ok(Some(x_video::resolve(&state.client, post, hint).await));
    }
    if hint == Some("webvideo") {
        if let Some(media) =
            describe(url.as_str(), None, None).filter(|media| media.kind == "video")
        {
            return Ok(Some(media));
        }
    }
    if let Some(media) = describe(url.as_str(), hint, None)
        .filter(|media| media.kind != "website" && !remote_document::is_document_url(&url))
    {
        return Ok(Some(media));
    }
    if hint != Some("website") && scene::short_tiktok_url(&url) {
        for _ in 0..5 {
            let Ok(response) = state.client.get(url.clone()).send().await else {
                break;
            };
            let Some(target) = response
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())
            else {
                break;
            };
            let Ok(next) = url.join(target) else {
                break;
            };
            url = next;
            if url.scheme() != "https" {
                break;
            }
            if let Some(media) =
                describe(url.as_str(), None, None).filter(|media| media.kind == "tiktok")
            {
                return Ok(Some(media));
            }
            if !scene::short_tiktok_url(&url) {
                break;
            }
        }
        // A browser can still follow a share page that needs JavaScript or cookies.
        return Ok(describe(link.trim(), Some("webvideo"), None));
    }
    let original = url.clone();
    let mut title = None;
    let mut thumbnail = None;
    let mut unavailable = None;
    let documents = hint != Some("website");
    let client = if documents {
        &state.public_link_client
    } else {
        &state.client
    };
    let allow_url = if documents {
        remote_document::public_url
    } else {
        scene::public_video_url
    };
    for _ in 0..4 {
        if !allow_url(&url) {
            break;
        }
        let Ok(mut response) = client.get(url.clone()).send().await else {
            if documents {
                unavailable = remote_document::unavailable_name(&url);
            }
            break;
        };
        if response.status().is_success() {
            let mime = remote_document::mime(&response);
            let mut bytes = Vec::new();
            if documents {
                match remote_document::import(&state.profile, &url, &mime, &mut response, &mut bytes)
                    .await
                {
                    remote_document::Import::Local(media) => return Ok(Some(media)),
                    remote_document::Import::LinkOnly(name) => {
                        unavailable = Some(name);
                        break;
                    }
                    remote_document::Import::NotDocument => {}
                }
                let kind = mime.split('/').next().filter(|kind| {
                    matches!(*kind, "image" | "video" | "audio" | "model")
                        && !remote_document::is_document_mime(&mime)
                });
                if let Some(media) =
                    kind.and_then(|kind| describe(original.as_str(), Some(kind), None))
                {
                    return Ok(Some(media));
                }
            }
            if matches!(mime.as_str(), "text/html" | "application/xhtml+xml" | "") {
                const MAX_HTML: usize = 256 * 1024;
                bytes.truncate(MAX_HTML);
                while bytes.len() < MAX_HTML {
                    let Ok(Some(chunk)) = response.chunk().await else {
                        break;
                    };
                    bytes.extend_from_slice(&chunk[..chunk.len().min(MAX_HTML - bytes.len())]);
                }
                let document = scraper::Html::parse_document(&String::from_utf8_lossy(&bytes));
                let metadata = website_metadata(&document);
                title = metadata.title;
                thumbnail = metadata
                    .thumbnail
                    .and_then(|image| url.join(&image).ok())
                    .filter(scene::public_video_url)
                    .map(|image| image.to_string());
            }
            break;
        }
        if !response.status().is_redirection() {
            if documents {
                unavailable = remote_document::unavailable_name(&url);
            }
            break;
        }
        let Some(next) = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|value| value.to_str().ok())
            .and_then(|target| url.join(target).ok())
            .filter(allow_url)
            .filter(|next| url.scheme() != "https" || next.scheme() == "https")
        else {
            break;
        };
        url = next;
        if let Some(post) = x_video::Post::parse(&url) {
            return Ok(Some(x_video::resolve(&state.client, post, hint).await));
        }
        if let Some(media) = describe(url.as_str(), None, None)
            .filter(|_| documents && !remote_document::is_document_url(&url))
        {
            if media.src.is_some() {
                return Ok(describe(original.as_str(), Some(&media.kind), None));
            }
            return Ok(Some(media));
        }
    }
    *link_only = unavailable.is_some();
    Ok(
        describe(original.as_str(), Some("website"), None).map(|mut media| {
            if let Some(title) = unavailable.or(title) {
                media.name = title;
            }
            media.thumbnail = thumbnail;
            media
        }),
    )
}

struct WebsiteMetadata {
    title: Option<String>,
    thumbnail: Option<String>,
    video: bool,
}

fn website_metadata(document: &scraper::Html) -> WebsiteMetadata {
    use scraper::Selector;

    let first = |selector| document.select(&Selector::parse(selector).unwrap()).next();
    let meta = |selector| {
        first(selector)
            .and_then(|tag| tag.value().attr("content"))
            .filter(|content| !content.trim().is_empty())
    };
    let title = meta("meta[property='og:title']")
        .map(str::to_owned)
        .or_else(|| first("title").map(|tag| tag.text().collect::<String>()))
        .map(|title| {
            title
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(200)
                .collect::<String>()
        })
        .filter(|title| !title.is_empty());
    WebsiteMetadata {
        title,
        thumbnail: meta("meta[property='og:image'], meta[name='twitter:image']").map(str::to_owned),
        video: first("video[src]:not([src='']), video source[src]:not([src=''])").is_some()
            || meta("meta[property='og:video'], meta[property='og:video:url'], meta[property='og:video:secure_url']").is_some()
            || meta("meta[property='og:type']").is_some_and(|kind| kind.starts_with("video")),
    }
}

#[cfg(test)]
mod tests {
    use super::website_metadata;
    use scraper::Html;

    #[test]
    fn detects_video_metadata_and_reads_website_details() {
        let website = website_metadata(&Html::parse_document(
            r#"
            <title>  Research &amp; Design </title>
            <meta property="og:image" content="/card.png">
            <meta property="og:video" content="">
        "#,
        ));
        assert_eq!(website.title.as_deref(), Some("Research & Design"));
        assert_eq!(website.thumbnail.as_deref(), Some("/card.png"));
        assert!(!website.video);
        assert!(
            website_metadata(&Html::parse_document(
                r#"<video><source src="/clip.mp4"></video>"#
            ))
            .video
        );
        assert!(
            website_metadata(&Html::parse_document(
                r#"<meta property="og:type" content="video.other">"#
            ))
            .video
        );
    }
}

async fn clear_tab_drafts(state: &Runtime) {
    let stores = state.tab_recoveries.lock().map(|mut tabs| std::mem::take(&mut *tabs)).unwrap_or_default();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        for store in stores.into_values() { let _ = store.close(); }
    }).await;
}

async fn discard(window: &WebviewWindow, action: &str) -> bool {
    let result = AsyncMessageDialog::new()
        .set_parent(window)
        .set_title("Unsaved board")
        .set_description("This board has unsaved changes.")
        .set_level(MessageLevel::Warning)
        .set_buttons(MessageButtons::OkCancelCustom(
            action.into(),
            "Keep editing".into(),
        ))
        .show()
        .await;
    result == MessageDialogResult::Ok
        || matches!(result, MessageDialogResult::Custom(choice) if choice == action)
}

fn window_state(window: &WebviewWindow) -> Value {
    json!({"pinned":window.is_always_on_top().unwrap_or(false), "maximized":window.is_maximized().unwrap_or(false)})
}

#[derive(serde::Deserialize)]
struct SelectionMenuCommand {
    action: String,
    label: String,
    shortcut: Option<String>,
    enabled: bool,
}

impl SelectionMenuCommand {
    fn build(self, window: &WebviewWindow) -> Result<tauri::menu::MenuItem<tauri::Wry>, String> {
        MenuItemBuilder::with_id(
            self.action,
            native_menu_label(&self.label, self.shortcut.as_deref()),
        )
        .enabled(self.enabled)
        .build(window)
        .map_err(err)
    }
}

#[derive(serde::Deserialize)]
#[serde(untagged)]
enum SelectionMenuEntry {
    Command(SelectionMenuCommand),
    Group {
        label: String,
        items: Vec<SelectionMenuCommand>,
    },
    Separator {
        separator: bool,
    },
}

fn native_menu_label(label: &str, shortcut: Option<&str>) -> String {
    let label = label.replace('&', "&&");
    match shortcut.filter(|text| !text.is_empty()) {
        Some(shortcut) => format!("{label}\t{shortcut}"),
        None => label,
    }
}

fn popup(window: &WebviewWindow, state: &Runtime, value: &Value) -> Result<(), String> {
    let options = &value["options"];
    let mut menu = MenuBuilder::new(window);
    if input(value, "kind") == "board" {
        menu = menu.text("commands", native_menu_label("Find a command…", options["commandShortcut"].as_str()))
            .separator().text("new", "New board").text("open", "Open board…").text("open-library", "Library…");
        if options["restoreTabs"] == true {
            menu = menu.text("restore-tabs", "Restore previous tabs");
        }
        let recent = state.recent.lock().map_err(err)?;
        if !recent.is_empty() {
            let mut submenu = SubmenuBuilder::new(window, "Open recent");
            for (index, path) in recent.iter().enumerate() {
                submenu = submenu.text(
                    format!("recent:{index}"),
                    path.file_name().unwrap_or_default().to_string_lossy(),
                );
            }
            menu = menu.item(&submenu.build().map_err(err)?);
        }
        let undo = MenuItemBuilder::with_id("undo", "Undo")
            .enabled(options["canUndo"].as_bool() == Some(true))
            .build(window)
            .map_err(err)?;
        let redo = MenuItemBuilder::with_id("redo", "Redo")
            .enabled(options["canRedo"].as_bool() == Some(true))
            .build(window)
            .map_err(err)?;
        menu = menu
            .separator()
            .item(&undo)
            .item(&redo)
            .separator()
            .text("save", "Save board")
            .text("save-as", "Save board as…")
            .text("share-board", "Prepare for sharing…")
            .text("versions", "Versions && storage…")
            .separator()
            .text("media", "Add media…")
            .text("link", "Add link…")
            .separator()
            .text("organize", "Organize board…")
            .text("board-health", "Board Health…")
            .text("conserve-video", if options["conserveVideo"] == true { "Turn off Video saver" } else { "Turn on Video saver" })
            .separator()
            .text(
                "help",
                native_menu_label("Keyboard shortcuts…", options["helpShortcut"].as_str()),
            );
        #[cfg(windows)]
        {
            menu = menu
                .text("associate-boards", "Associate .frame files with Windows")
                .text("check-updates", "Check for updates…");
        }
    } else if input(value, "kind") == "canvas" {
        menu = menu
            .text("canvas:paste", "Paste")
            .text("canvas:media", "Add media…")
            .text("canvas:link", "Add link…");
    } else if input(value, "kind") == "selection" {
        let entries: Vec<SelectionMenuEntry> =
            serde_json::from_value(options["entries"].clone()).map_err(err)?;
        for entry in entries {
            match entry {
                SelectionMenuEntry::Command(command) => {
                    menu = menu.item(&command.build(window)?);
                }
                SelectionMenuEntry::Group { label, items } => {
                    let mut submenu = SubmenuBuilder::new(window, label.replace('&', "&&"));
                    for command in items {
                        submenu = submenu.item(&command.build(window)?);
                    }
                    menu = menu.item(&submenu.build().map_err(err)?);
                }
                SelectionMenuEntry::Separator { separator } => {
                    if separator {
                        menu = menu.separator();
                    }
                }
            }
        }
    } else {
        return Err("Unknown Frame menu.".into());
    }
    let menu = menu.build().map_err(err)?;
    window
        .popup_menu_at(
            &menu,
            tauri::LogicalPosition::new(
                options["x"].as_f64().unwrap_or(0.0),
                options["y"].as_f64().unwrap_or(0.0),
            ),
        )
        .map_err(err)
}

#[cfg(windows)]
fn copy_refs(elements: &Value) -> Result<(), String> {
    use clipboard_win::{formats::RawData, register_format, set_clipboard};
    let format =
        register_format("application/x-frame-references").ok_or("Clipboard format unavailable.")?;
    let contents =
        serde_json::to_vec(&json!({"format":"frame","elements":elements})).map_err(err)?;
    set_clipboard(RawData(format.get()), contents).map_err(err)
}

#[cfg(not(windows))]
fn copy_refs(elements: &Value) -> Result<(), String> {
    let mut clipboard = arboard::Clipboard::new().map_err(err)?;
    clipboard
        .set_text(json!({"format":"frame","elements":elements}).to_string())
        .map_err(err)
}

async fn paste(app: &AppHandle, state: &Runtime) -> Result<Value, String> {
    #[cfg(windows)]
    let text = {
        use clipboard_win::{
            formats::{FileList, RawData},
            get_clipboard, register_format,
        };
        if let Some(format) = register_format("application/x-frame-references") {
            if let Ok(contents) = get_clipboard::<Vec<u8>, _>(RawData(format.get())) {
                if let Ok(value) = serde_json::from_slice::<Value>(&contents) {
                    return Ok(json!({"items":board_items(app,state,&value,None)?}));
                }
            }
        }
        if let Ok(files) = get_clipboard::<Vec<PathBuf>, _>(FileList) {
            if let Some(first) = media_paths(app, state, &files).into_iter().next() {
                return Ok(first);
            }
        }
        let cache = state.package_cache.clone();
        match tauri::async_runtime::spawn_blocking(move || clipboard_media::read(&cache))
            .await
            .map_err(err)??
        {
            clipboard_media::PastedMedia::Image(path) => {
                let media = describe(&path.to_string_lossy(), None, None)
                    .ok_or("This clipboard image could not be imported.")?;
                return Ok(playable(app, state, media));
            }
            clipboard_media::PastedMedia::Svg(svg) => return Ok(json!({"clipboardSvg": svg})),
            clipboard_media::PastedMedia::Text(text) => text,
        }
    };
    #[cfg(not(windows))]
    let text = {
        let mut clipboard = arboard::Clipboard::new().map_err(err)?;
        let text = clipboard.get_text().unwrap_or_default();
        if web_url(text.trim()).is_none() {
            if let Ok(image) = clipboard.get_image() {
                let mut bytes = Vec::new();
                let mut encoder = png::Encoder::new(&mut bytes, image.width as u32, image.height as u32);
                encoder.set_color(png::ColorType::Rgba);
                encoder.set_depth(png::BitDepth::Eight);
                encoder.write_header().map_err(err)?.write_image_data(&image.bytes).map_err(err)?;
                return Ok(json!(describe(
                    &format!("data:image/png;base64,{}", STANDARD.encode(bytes)),
                    None,
                    None
                )));
            }
        }
        text
    };
    if let Some(url) = web_url(text.trim()) {
        if pinterest::board_path(&url).is_some() || pinterest::short_link(&url) {
            return Ok(json!({"pinterestLink": url.as_str()}));
        }
        return resolve_link(app, state, &text, None, true).await;
    }
    Ok(json!(describe(&text, Some("text"), None)))
}

#[tauri::command]
async fn frame_request(
    window: WebviewWindow,
    state: State<'_, Runtime>,
    action: String,
    payload: Value,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("Unavailable outside the Frame canvas.".into());
    }
    let app = window.app_handle();
    let state: &Runtime = &state;
    #[cfg(windows)]
    if matches!(action.as_str(), "save-board" | "select-board" | "select-media" | "discard" | "library-folder" | "board-relink" | "window-action") {
        window.run_on_main_thread(window_overlay::restore_access).map_err(err)?;
    }
    let _media_guard = match action.as_str() {
        "save-board" | "recovery-write" | "board-health" | "document-page"
        | "document-ebook-chapter" | "file-thumbnail" | "remove-background" => {
            Some(state.packages.borrow_active()?)
        }
        _ => None,
    };
    match action.as_str() {
        "window-state" => Ok(window_state(&window)),
        "window-bounds" => {
            let pos = window.outer_position().map_err(err)?;
            Ok(json!({"x":pos.x,"y":pos.y,"scale":window.scale_factor().unwrap_or(1.0)}))
        }
        "window-move" => {
            if let (Some(x), Some(y)) = (payload["x"].as_f64(), payload["y"].as_f64()) {
                window
                    .set_position(tauri::PhysicalPosition::new(
                        x.round() as i32,
                        y.round() as i32,
                    ))
                    .map_err(err)?;
            }
            Ok(Value::Null)
        }
        #[cfg(windows)]
        "window-overlay" => {
            let opacity = payload["opacity"].as_u64().unwrap_or(100).clamp(30,100) as u8;
            window_overlay::set(&window, opacity, payload["pass"] == true).await?;
            Ok(Value::Null)
        }
        "window-action" => {
            match input(&payload, "action") {
                "minimize" => window.minimize().map_err(err)?,
                "maximize" => {
                    if window.is_maximized().map_err(err)? {
                        window.unmaximize().map_err(err)?;
                    } else {
                        window.maximize().map_err(err)?;
                    }
                }
                "pin" => window
                    .set_always_on_top(!window.is_always_on_top().unwrap_or(false))
                    .map_err(err)?,
                "drag" => window.start_dragging().map_err(err)?,
                "close" => {
                    if !state.dirty.load(Ordering::Relaxed)
                        || discard(&window, "Close without saving").await
                    {
                        state.closing.store(true, Ordering::Relaxed);
                        if let Some(recovery) = state.recovery.clone() {
                            let _ = tauri::async_runtime::spawn_blocking(move || recovery.close())
                                .await;
                        }
                        clear_tab_drafts(state).await;
                        close_previews(app);
                        window.close().map_err(err)?;
                    }
                    return Ok(Value::Null);
                }
                _ => {}
            };
            let _ = window.emit("frame-window-state", window_state(&window));
            Ok(Value::Null)
        }
        "dirty" => {
            state.dirty.store(
                payload["value"].as_bool().unwrap_or(false),
                Ordering::Relaxed,
            );
            Ok(Value::Null)
        }
        "discard" => Ok(json!(discard(&window, input(&payload, "action")).await)),
        "origin" => Ok(json!(state.player_origin)),
        #[cfg(windows)]
        "startup-board" => Ok(json!(state.startup_board.lock().map_err(err)?.take())),
        #[cfg(windows)]
        "associate-boards" => Ok(json!(document_association::associate()?)),
        #[cfg(windows)]
        "check-update" => updater::check(input(&payload, "token").trim()).await,
        #[cfg(windows)]
        "installed-release" => Ok(state.installed_release.clone()),
        "translate-text" => translation::translate(
            &state.client,
            &state.profile,
            input(&payload, "text"),
            input(&payload, "target"),
        )
        .await
        .map(Value::String),
        "clear-translation-packs" => {
            let profile = state.profile.clone();
            let removed =
                tauri::async_runtime::spawn_blocking(move || translation::clear_cache(&profile))
                    .await
                    .map_err(err)??;
            Ok(json!({ "removed": removed }))
        }
        "translation-packs" => {
            let profile = state.profile.clone();
            Ok(
                tauri::async_runtime::spawn_blocking(move || translation::list_packs(&profile))
                    .await
                    .map_err(err)?,
            )
        }
        "download-translation-pack" => {
            translation::download_pack(&state.profile, input(&payload, "target")).await?;
            Ok(Value::Null)
        }
        "remove-translation-pack" => {
            let profile = state.profile.clone();
            let target = input(&payload, "target").to_string();
            let removed = tauri::async_runtime::spawn_blocking(move || {
                translation::remove_pack(&profile, &target)
            })
            .await
            .map_err(err)??;
            Ok(json!({ "removed": removed }))
        }
        #[cfg(windows)]
        "install-update" => {
            if state.dirty.load(Ordering::Acquire) || state.closing.load(Ordering::Acquire) {
                return Err("Save your board before updating Frame.".into());
            }
            let board = payload["board"]
                .as_str()
                .map(PathBuf::from)
                .filter(|path| path.is_file() && is_board(path));
            let prepared = updater::prepare(
                &state.profile,
                input(&payload, "version"),
                input(&payload, "token").trim(),
            )
            .await?;
            if state.dirty.load(Ordering::Acquire) || state.closing.swap(true, Ordering::AcqRel) {
                return Err("Save your board before updating Frame.".into());
            }
            let installed = tauri::async_runtime::spawn_blocking(move || prepared.install(board))
                .await
                .map_err(err)
                .and_then(|result| result);
            let restart = match installed {
                Ok(restart) => restart,
                Err(error) => {
                    state.closing.store(false, Ordering::Release);
                    return Err(error);
                }
            };
            *state.restart.lock().map_err(err)? = Some(restart);
            if let Some(recovery) = state.recovery.clone() {
                let _ = tauri::async_runtime::spawn_blocking(move || recovery.close()).await;
            }
            clear_tab_drafts(state).await;
            close_previews(app);
            app.exit(0);
            Ok(Value::Null)
        }
        "select-board" => match AsyncFileDialog::new()
            .set_parent(&window)
            .set_title("Open board")
            .add_filter("Reference boards", &["frame", "purgif", "pur"])
            .add_filter("PureRef scenes", &["pur"])
            .pick_file()
            .await
        {
            Some(file) => open_board(app, state, file.path().to_path_buf(), &payload).await,
            None => Ok(Value::Null),
        },
        "open-board" => open_board(app, state, PathBuf::from(input(&payload, "path")), &payload).await,
        "release-board-media" => {
            let lease = Uuid::parse_str(input(&payload, "lease")).map_err(err)?;
            let packages = state.packages.clone();
            tauri::async_runtime::spawn_blocking(move || packages.release(lease)).await.map_err(err)??;
            Ok(Value::Null)
        }
        "cancel-job" => {
            state.jobs.cancel(Uuid::parse_str(input(&payload, "job")).map_err(err)?)?;
            Ok(Value::Null)
        }
        "library-folder" => {
            let job = state.jobs.start(&payload)?;
            let Some(folder) = AsyncFileDialog::new().set_parent(&window).set_title("Choose a Frame library folder").pick_folder().await else {
                return Ok(Value::Null);
            };
            let folder = folder.path().to_path_buf();
            let library = state.library.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let mut library = library.lock().map_err(err)?;
                job.check()?;
                library.set_root(&folder)?;
                Ok(json!(library.scan_with_progress(|boards, entries| {
                    let _ = window.emit("frame-library-progress", (boards, entries));
                }, || job.check())?))
            }).await.map_err(err)?
        }
        "library-scan" => {
            let job = state.jobs.start(&payload)?;
            let library = state.library.clone();
            tauri::async_runtime::spawn_blocking(move || {
                let mut library = library.lock().map_err(err)?;
                job.check()?;
                if payload["rebuild"] == true { library.rebuild(); }
                Ok(json!(library.scan_with_progress(|boards, entries| {
                    let _ = window.emit("frame-library-progress", (boards, entries));
                }, || job.check())?))
            }).await.map_err(err)?
        }
        "library-thumbnail" | "library-ocr" | "library-reference" | "library-locate" | "library-analyze" => {
            let path = PathBuf::from(input(&payload, "board"));
            let index = payload["index"].as_u64().and_then(|value| usize::try_from(value).ok()).ok_or("Invalid reference index.")?;
            let library = state.library.clone();
            if action == "library-locate" {
                tauri::async_runtime::spawn_blocking(move || {
                    let (path, indexed) = {
                        let library = library.lock().map_err(err)?;
                        let (path, revision) = library.locate(&path, index)?;
                        (path, revision.to_owned())
                    };
                    if let Some(revision) = payload["openRevision"].as_str() {
                        let mut opened = board_save::ExpectedRevision::new(Some(revision));
                        if !opened.check(&path)? || opened.metadata() != Some(indexed.as_str()) {
                            return Err("The open tab is a different version of this board.".into());
                        }
                    }
                    Ok(json!(indexed))
                }).await.map_err(err)?
            } else if action == "library-analyze" {
                let job = state.jobs.start(&payload)?;
                let hash_only = payload["hashOnly"] == true;
                tauri::async_runtime::spawn_blocking(move || {
                    library.lock().map_err(err)?.analyze_with_check(&path, index, hash_only, || job.check())
                }).await.map_err(err)?
            } else if action == "library-reference" {
                let cache = state.package_cache.clone();
                let (data, extracted, board) = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
                    let board = library.lock().map_err(err)?.reference(&path, index)?;
                    let (data, extracted) = board_bundle::open_items(&board, &cache, Some(index))?;
                    Ok((data, extracted, board))
                }).await.map_err(err)??;
                if let Some(folder) = &extracted {
                    app.asset_protocol_scope().allow_directory(folder, true).map_err(err)?;
                }
                let mut items = board_items(app, state, &data, extracted.as_deref().or_else(|| board.parent()))?;
                let mut item = items.pop().ok_or("Frame could not open this reference.")?;
                for key in ["x", "y", "sectionId", "sectionScale", "groupId", "locked", "sourceIndex"] {
                    if let Some(fields) = item.as_object_mut() {
                        fields.remove(key);
                    }
                }
                Ok(item)
            } else {
                tauri::async_runtime::spawn_blocking(move || {
                    let mut library = library.lock().map_err(err)?;
                    let result = if action == "library-thumbnail" { library.thumbnail(&path, index) } else { library.recognize(&path, index) };
                    Ok(json!(result?))
                }).await.map_err(err)?
            }
        }
        "save-board" => save_board(&window, state, payload).await,
        "share-create" => sharing::create(state),
        "share-source" => sharing::source(state, &payload).await,
        "share-close" => sharing::close(state, Uuid::parse_str(input(&payload, "batch")).map_err(err)?),
        "board-health" => {
            let allowed = state.allowed.lock().map_err(err)?.clone();
            let board = PathBuf::from(input(&payload, "path"));
            let known = state.recent.lock().map_err(err)?.contains(&board);
            tauri::async_runtime::spawn_blocking(move || {
                let mut report = board_bundle::health(&payload["scene"], &allowed)?;
                if known {
                    report["archiveBytes"] = json!(fs::metadata(board).ok().map(|meta| meta.len()));
                }
                Ok(report)
            })
            .await
            .map_err(err)?
        }
        "board-relink" => {
            let Some(folder) = AsyncFileDialog::new()
                .set_parent(&window)
                .set_title("Find missing media in folder")
                .pick_folder().await else {
                return Ok(Value::Null);
            };
            let folder = folder.path().to_path_buf();
            let (found, ambiguous, unmatched) = tauri::async_runtime::spawn_blocking(move || {
                board_bundle::relink(&folder, &payload["paths"])
            }).await.map_err(err)??;
            let matches: Vec<_> = found.into_iter().filter_map(|(old, path)| {
                describe(&path.to_string_lossy(), None, None)
                    .map(|media| json!({"old": old, "media": playable(app, state, media)}))
            }).collect();
            Ok(json!({"matches": matches, "ambiguous": ambiguous, "unmatched": unmatched}))
        }
        "version-list" | "version-pin" | "version-limit" | "storage-clear" | "cache-limit" => {
            let profile = state.profile.clone();
            let cache = state.package_cache.clone();
            let packages = state.packages.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if action == "storage-clear" {
                    packages.clear_warm()?;
                    media_session::clean_idle(&cache);
                }
                let path = Path::new(input(&payload, "path"));
                let mut info = versions::Versions::open(&profile)?.info(path, &action, &payload)?;
                let limit = versions::Versions::warm_limit(&profile);
                packages.set_warm_limit(limit << 30)?;
                info["warmLimit"] = json!(limit);
                info["storage"] = versions::usage(&profile, &cache);
                Ok(info)
            }).await.map_err(err)?
        }
        "version-restore" => {
            let profile = state.profile.clone();
            let cache = state.package_cache.clone();
            let (scene, folder) = tauri::async_runtime::spawn_blocking(move || {
                versions::Versions::open(&profile)?.restore(
                    Path::new(input(&payload, "path")), input(&payload, "id"), &cache)
            }).await.map_err(err)??;
            app.asset_protocol_scope().allow_directory(&folder, true).map_err(err)?;
            board_response(app, state, &scene, Some(&folder), None)
        }
        "recovery-write" | "recovery-clear" | "recovery-list" | "recovery-open"
        | "recovery-discard" => {
            let store = if matches!(action.as_str(), "recovery-write" | "recovery-clear") && payload["tab"].is_string() {
                let id = Uuid::parse_str(input(&payload, "tab")).map_err(err)?;
                let mut tabs = state.tab_recoveries.lock().map_err(err)?;
                if action == "recovery-clear" {
                    let Some(store) = tabs.remove(&id) else { return Ok(Value::Null) };
                    store
                } else if let Some(store) = tabs.get(&id) {
                    store.clone()
                } else {
                    let store = Arc::new(recovery::Recovery::new(&state.profile)?);
                    tabs.insert(id, store.clone());
                    store
                }
            } else {
                state.recovery.clone().ok_or("Recovery is unavailable for this installation.")?
            };
            let action = action.to_string();
            let cache = state.package_cache.clone();
            let allowed = if action == "recovery-write" {
                state.allowed.lock().map_err(err)?.clone()
            } else {
                HashSet::new()
            };
            let result = tauri::async_runtime::spawn_blocking(move || -> Result<_, String> {
                match action.as_str() {
                    "recovery-write" => {
                        store.write(
                            payload["scene"].clone(),
                            input(&payload, "title"),
                            &allowed,
                        )?;
                        Ok((Value::Null, None))
                    }
                    "recovery-clear" => {
                        if payload["tab"].is_string() { store.close()?; } else { store.clear()?; }
                        Ok((Value::Null, None))
                    }
                    "recovery-list" => Ok((json!(store.list()?), None)),
                    _ => {
                        let id = Uuid::parse_str(input(&payload, "id")).map_err(err)?;
                        if action == "recovery-discard" {
                            store.discard(id)?;
                            Ok((Value::Null, None))
                        } else {
                            let (scene, folder) = store.restore(id, &cache)?;
                            Ok((scene, Some(folder)))
                        }
                    }
                }
            })
            .await
            .map_err(err)??;
            match result {
                (scene, Some(folder)) => {
                    app.asset_protocol_scope()
                        .allow_directory(&folder, true)
                        .map_err(err)?;
                    board_response(app, state, &scene, Some(&folder), None)
                }
                (value, None) => Ok(value),
            }
        }
        "select-media" => {
            let files = AsyncFileDialog::new()
                .set_parent(&window)
                .set_title("Add media or files")
                .pick_files()
                .await
                .unwrap_or_default();
            let paths: Vec<_> = files
                .into_iter()
                .map(|file| file.path().to_path_buf())
                .collect();
            Ok(json!(media_paths(app, state, &paths)))
        }
        "drop-files" => {
            let paths: Vec<PathBuf> =
                serde_json::from_value(payload["paths"].clone()).unwrap_or_default();
            let board = paths.iter().find(|path| (is_board(path) ||
                scene::extension(&path.to_string_lossy()) == "pur") && path.is_file());
            let items = media_paths(app, state, &paths);
            Ok(
                json!({"board":board,"skipped":paths.len().saturating_sub(items.len()+usize::from(board.is_some())),"items":items}),
            )
        }
        "resolve-link" => {
            resolve_link(
                app, state, input(&payload, "link"), payload["hint"].as_str(),
                payload["expandPost"].as_bool().unwrap_or(false),
            ).await
        }
        "pinterest-board" => {
            let Some(link) = web_url(input(&payload, "link")) else { return Ok(Value::Null); };
            Ok(json!(pinterest::import_board(&state.client, link).await?))
        }
        #[cfg(windows)]
        "website-preview" => {
            if state.closing.load(Ordering::Relaxed) {
                return Err("The Frame canvas is closing.".into());
            }
            Ok(json!(
                website_preview::capture(app, input(&payload, "link")).await?
            ))
        }
        #[cfg(windows)]
        "website-live-open" => {
            if state.closing.load(Ordering::Relaxed) {
                return Err("The Frame canvas is closing.".into());
            }
            website_preview::open_live(app, &payload).await?;
            Ok(Value::Null)
        }
        #[cfg(windows)]
        "website-live-control" => {
            website_preview::control_live(app, &payload).await?;
            Ok(Value::Null)
        }
        "open-website" => {
            let url = web_url(input(&payload, "link")).ok_or("Enter a valid website URL.")?;
            open::that_detached(url.as_str()).map_err(err)?;
            Ok(Value::Null)
        }
        "report-bug" => {
            let mut url = reqwest::Url::parse("https://github.com/youngmin2k/Frame/issues/new")
                .map_err(err)?;
            let body = format!(
                "### Steps to reproduce\n\n1. \n2. \n\n### Expected behavior\n\n\n### What happened\n\n\n### Frame version\n\n{}\n\n### Screenshots or logs (optional)\n",
                app.package_info().version
            );
            url.query_pairs_mut().append_pair("body", &body);
            open::that_detached(url.as_str()).map_err(err)?;
            Ok(Value::Null)
        }
        "transfer-begin" => transfers::begin(state, &payload),
        "transfer-finish" => transfers::finish(app, state, &payload),
        "transfer-cancel" => transfers::cancel(state, &payload),
        #[cfg(windows)]
        "background-model-status" => {
            let mode = remove_background::Mode::parse(input(&payload, "mode"))?;
            remove_background::model_status(state, mode).await
        }
        #[cfg(windows)]
        "background-model-download" => {
            let mode = remove_background::Mode::parse(input(&payload, "mode"))?;
            let job = Uuid::parse_str(input(&payload, "job")).map_err(err)?;
            let smaller = payload["smaller"].as_bool() == Some(true);
            remove_background::download_model(&window, state, job, mode, smaller).await
        }
        #[cfg(windows)]
        "remove-background" => transfers::remove_background(&window, state, &payload).await,
        "image-export" => transfers::export_image(&window, state, &payload).await,
        "clipboard-image" => transfers::copy_image(state, &payload).await,
        #[cfg(windows)]
        "drag-original-files" => {
            for path in payload["paths"].as_array().into_iter().flatten().filter_map(Value::as_str) {
                state.packages.pin(Path::new(path));
            }
            transfers::drag_files(&window, state, &payload)
        }
        "copy" => {
            for item in payload["elements"].as_array().into_iter().flatten() {
                if !board_bundle::external_reference(item) {
                    state.packages.pin(Path::new(input(item, "path")));
                }
            }
            copy_refs(&payload["elements"])?;
            Ok(Value::Null)
        }
        "copy-color" => {
            let color = input(&payload, "color");
            if !color.strip_prefix('#').is_some_and(|hex| {
                hex.len() == 6 && hex.bytes().all(|byte| byte.is_ascii_hexdigit())
            }) {
                return Err("Enter a valid HEX color.".into());
            }
            let mut clipboard = arboard::Clipboard::new().map_err(err)?;
            clipboard.set_text(color).map_err(err)?;
            Ok(Value::Null)
        }
        #[cfg(windows)]
        "pick-screen-color" => {
            let id = Uuid::parse_str(input(&payload, "id")).map_err(err)?;
            Ok(json!(eyedropper::pick(id).await?))
        }
        #[cfg(windows)]
        "cancel-screen-color" => {
            eyedropper::cancel(Uuid::parse_str(input(&payload, "id")).map_err(err)?);
            Ok(Value::Null)
        }
        "paste" => paste(app, state).await,
        "menu" => {
            popup(&window, state, &payload)?;
            Ok(Value::Null)
        }
        "document-page" | "document-ebook-chapter" => {
            let path = PathBuf::from(input(&payload, "path"));
            if !state.allowed.lock().map_err(err)?.contains(&path) {
                return Err("Choose a document from the board first.".into());
            }
            let index = payload["page"].as_u64().and_then(|page| u32::try_from(page).ok())
                .ok_or("Invalid document position.")?;
            let extension = scene::extension(&path.to_string_lossy());
            let cache = state.package_cache.join("document-conversions");
            let ebook = action == "document-ebook-chapter";
            tauri::async_runtime::spawn_blocking(move || {
                if ebook {
                    let input = match extension.as_str() {
                        "epub" => path,
                        "mobi" | "azw3" => ebook_conversion::to_epub(&path, &cache)?,
                        _ => return Err("Unsupported ebook format.".into()),
                    };
                    return serde_json::to_value(epub_document::read(&input, index)?).map_err(err);
                }
                #[cfg(windows)]
                if extension == "pdf" {
                    return document_preview::pdf_page(&path, index);
                }
                if !paged_document::supports(&extension) {
                    return Err("This document format has no page preview.".into());
                }
                paged_document::page_with_cache(&path, index, &cache)
            }).await.map_err(err)?
        }
        "open-file" => {
            let path = PathBuf::from(input(&payload, "path"));
            state.packages.pin(&path);
            if !state.allowed.lock().map_err(err)?.contains(&path) {
                return Err("Choose this file from the board first.".into());
            }
            open::that_detached(path).map_err(err)?;
            Ok(Value::Null)
        }
        "file-thumbnail" => {
            let path = PathBuf::from(input(&payload, "path"));
            if !state.allowed.lock().map_err(err)?.contains(&path) {
                return Err("Choose this file from the board first.".into());
            }
            let cache = state.package_cache.join("file-thumbnails");
            let Some(preview) = state.file_thumbnails.get(path, cache).await else {
                return Ok(Value::Null);
            };
            app.asset_protocol_scope().allow_file(&preview).map_err(err)?;
            Ok(json!(preview))
        }
        "web-video-control" => {
            web_video::control(app, &payload)?;
            Ok(Value::Null)
        }
        "web-video-panel" => {
            web_video::open_panel(app, input(&payload, "link"))?;
            Ok(Value::Null)
        }
        _ => Err("Unknown Frame action.".into()),
    }
}

fn player_server(
    #[cfg(target_os = "linux")] local_media: Arc<local_media::LocalMedia>,
) -> Result<String, String> {
    let server = tiny_http::Server::http("127.0.0.1:0").map_err(err)?;
    let address = server
        .server_addr()
        .to_ip()
        .ok_or("Could not open local player.")?;
    std::thread::spawn(move || {
        for request in server.incoming_requests() {
            #[cfg(target_os = "linux")]
            if request.url().starts_with("/local-media/") {
                local_media.handle(request);
                continue;
            }
            let asset = match request.url().split('?').next() {
                Some("/youtube.html") => Some((include_str!("../../youtube.html"), "text/html")),
                Some("/youtube.js") => Some((include_str!("../../youtube.js"), "text/javascript")),
                Some("/youtube.css") => Some((include_str!("../../youtube.css"), "text/css")),
                _ => None,
            };
            let response = if let Some((content, mime)) =
                asset.filter(|_| request.method() == &tiny_http::Method::Get)
            {
                tiny_http::Response::from_string(content)
                    .with_header(tiny_http::Header::from_bytes("Content-Type",format!("{mime}; charset=utf-8")).unwrap())
                    .with_header(tiny_http::Header::from_bytes("Content-Security-Policy","default-src 'none'; script-src 'self' https://www.youtube.com https://s.ytimg.com; style-src 'self'; frame-src https://www.youtube.com; base-uri 'none'").unwrap())
                    .with_header(tiny_http::Header::from_bytes("Referrer-Policy","strict-origin-when-cross-origin").unwrap())
            } else {
                tiny_http::Response::from_string("").with_status_code(404)
            };
            let _ = request.respond(response);
        }
    });
    Ok(format!("http://{address}"))
}

#[tauri::command]
async fn overview_images(window: WebviewWindow, state: State<'_, Runtime>, paths: Vec<PathBuf>, job: Option<Uuid>) -> Result<tauri::ipc::Response, String> {
    if window.label() != "main" || paths.len() > 32 {
        return Err("Invalid overview request".into());
    }
    let lease = state.packages.borrow_active()?;
    {
        let allowed = state.allowed.lock().map_err(err)?;
        if paths.iter().any(|path| !allowed.contains(path) || !matches!(scene::extension(&path.to_string_lossy()).as_str(), "jpg" | "jpeg" | "png" | "bmp")) {
            return Err("Only images from this board can be previewed".into());
        }
    }
    let job = state.jobs.register(job.unwrap_or_else(Uuid::new_v4))?;
    tauri::async_runtime::spawn_blocking(move || {
        let _lease = lease;
        overview::atlas(&paths, || job.check()).map(tauri::ipc::Response::new)
    }).await.map_err(err)?
}

#[tauri::command]
async fn pinterest_search_image(window: WebviewWindow, state: State<'_, Runtime>, link: String) -> Result<tauri::ipc::Response, String> {
    if window.label() != "main" {
        return Err("Unavailable outside the Frame canvas.".into());
    }
    let url = pinterest::cdn_image(&link).ok_or("Choose a Pinterest image on the board.")?;
    let mut response = state.client.get(url).send().await.map_err(err)?.error_for_status().map_err(err)?;
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(err)? {
        if bytes.len() + chunk.len() > 5 * 1024 * 1024 {
            return Err("The Pinterest image is too large to scan.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn website_frame(window: WebviewWindow, id: u32) -> Result<tauri::ipc::Response, String> {
    if window.label() != "main" {
        return Err("Unavailable outside the Frame canvas.".into());
    }
    #[cfg(windows)]
    return website_preview::live_frame(window.app_handle(), id).await;
    #[cfg(not(windows))]
    {
        let _ = id;
        Err("Interactive website previews are available on Windows.".into())
    }
}

fn main() {
    #[cfg(windows)]
    if let Some(result) = document_association::installer_command() {
        if result.is_err() {
            std::process::exit(1);
        }
        return;
    }
    #[cfg(windows)]
    let (startup_board, previous_version) = updater::startup();
    #[cfg(windows)]
    document_association::repair_default_icon(previous_version.is_some());
    #[cfg(windows)]
    let restart = Arc::new(Mutex::new(None));
    #[cfg(windows)]
    let pending_restart = restart.clone();
    let package_cache = media_session::MediaSession::new()
        .expect("Could not create the Frame media cache");
    let cache_path = package_cache.path().to_path_buf();
    let app = tauri::Builder::default()
        .setup(move |app| {
            let allowed = package_cache::Allowed::default();
            #[cfg(target_os = "linux")]
            let local_media = Arc::new(local_media::LocalMedia::new(allowed.clone())?);
            let origin = player_server(
                #[cfg(target_os = "linux")]
                local_media.clone(),
            ).map_err(std::io::Error::other)?;
            let profile = app.path().app_local_data_dir()?;
            #[cfg(windows)]
            let installed_release = updater::install_history(&profile, previous_version.clone());
            let recovery = recovery::Recovery::new(&profile).ok().map(Arc::new);
            let recent = fs::read(profile.join("recent.json"))
                .ok()
                .and_then(|data| serde_json::from_slice(&data).ok())
                .unwrap_or_default();
            let packages = Arc::new(package_cache::PackageCache::default());
            let _ = packages.set_warm_limit(versions::Versions::warm_limit(&profile) << 30);
            app.manage(Runtime {
                dirty: false.into(),
                closing: false.into(),
                recent: Mutex::new(recent),
                partial_boards: Mutex::default(),
                allowed,
                packages,
                previews: Mutex::new(HashMap::new()),
                file_thumbnails: file_thumbnail::FileThumbnails::default(),
                video_posters: Arc::new(video_posters::VideoPosters::new(&profile)),
                player_origin: origin,
                #[cfg(target_os = "linux")]
                local_media,
                library: Arc::new(Mutex::new(library::Library::new(&profile))),
                jobs: jobs::Jobs::default(),
                profile,
                package_cache: cache_path,
                transfers: Mutex::default(),
                share_batches: Mutex::default(),
                #[cfg(windows)]
                background_removal: remove_background::BackgroundRemoval::default(),
                recovery,
                tab_recoveries: Mutex::default(),
                #[cfg(windows)]
                startup_board: Mutex::new(startup_board),
                #[cfg(windows)]
                installed_release,
                #[cfg(windows)]
                restart: pending_restart,
                client: reqwest::Client::builder()
                    .timeout(Duration::from_secs(6))
                    .redirect(reqwest::redirect::Policy::none())
                    .build()?,
                public_link_client: remote_document::client()?,
            });
            #[cfg(windows)]
            transfers::listen_for_file_paths(&app.get_webview_window("main").unwrap())?;
            Ok(())
        })
        .on_menu_event(|app, event| {
            let command = event.id().as_ref();
            if let Some(index) = command
                .strip_prefix("recent:")
                .and_then(|s| s.parse::<usize>().ok())
            {
                let state = app.state::<Runtime>();
                if let Ok(recent) = state.recent.lock() {
                    if let Some(path) = recent.get(index) {
                        let _ = app.emit_to(
                            "main",
                            "frame-command",
                            json!({"command":"open-path","value":path}),
                        );
                    }
                }
            } else {
                let _ = app.emit_to("main", "frame-command", json!({"command":command}));
            }
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    let state = window.state::<Runtime>();
                    if state.dirty.load(Ordering::Relaxed) && !state.closing.load(Ordering::Relaxed)
                    {
                        api.prevent_close();
                        let _ = window.emit("frame-command", json!({"command":"close"}));
                    } else {
                        state.closing.store(true, Ordering::Relaxed);
                        let app = window.app_handle().clone();
                        std::thread::spawn(move || close_previews(&app));
                    }
                }
                WindowEvent::Resized(_) => {
                    if let Some(main) = window.app_handle().get_webview_window("main") {
                        let _ = main.emit("frame-window-state", window_state(&main));
                    }
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            card_ocr::recognize_card_text,
            overview_images,
            pinterest_search_image,
            frame_request,
            transfers::write_media_chunk,
            web_video::capture_web_video_frame,
            web_video::capture_remote_video_frame,
            web_video::start_web_video,
            website_frame
        ])
        .build(tauri::generate_context!())
        .expect("Frame could not start");
    let exit_code = app.run_return(|_, _| {});
    drop(package_cache);
    #[cfg(windows)]
    if let Some(restart) = restart.lock().ok().and_then(|mut pending| pending.take()) {
        if let Err(error) = restart.launch() {
            rfd::MessageDialog::new()
                .set_title("Frame update")
                .set_description(error)
                .show();
        }
    }
    std::process::exit(exit_code);
}
