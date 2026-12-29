use crate::{
    scene::{Media, web_url},
    website_metadata,
};
use scraper::{Html, Selector};
use serde_json::Value;
use url::Url;

pub const EMBED_HOST: &str = "platform.twitter.com";

fn x_host(host: &str) -> bool {
    matches!(
        host,
        "x.com"
            | "www.x.com"
            | "mobile.x.com"
            | "twitter.com"
            | "www.twitter.com"
            | "mobile.twitter.com"
    )
}

pub struct Post {
    id: String,
    page: Url,
    video_index: Option<usize>,
}

impl Post {
    pub fn parse(url: &Url) -> Option<Self> {
        if !x_host(url.host_str()?)
            || url.port().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return None;
        }
        let parts: Vec<_> = url
            .path_segments()?
            .filter(|part| !part.is_empty())
            .collect();
        let (user, id, tail) = match parts.as_slice() {
            ["i", "web", "status", id, tail @ ..] => ("i", *id, tail),
            [user, "status" | "statuses", id, tail @ ..] => (*user, *id, tail),
            _ => return None,
        };
        if id.is_empty()
            || id.len() > 25
            || !id.bytes().all(|byte| byte.is_ascii_digit())
            || user.len() > 15
            || !user
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_')
        {
            return None;
        }
        let video_index = match tail {
            [] => None,
            ["video", index] => Some(index.parse::<usize>().ok()?.checked_sub(1)?),
            _ => return None,
        };
        Some(Self {
            id: id.to_owned(),
            page: Url::parse(&format!("https://x.com/{user}/status/{id}")).ok()?,
            video_index,
        })
    }

    pub fn link(&self) -> Url {
        let mut url = self.page.clone();
        if let Some(index) = self.video_index {
            url.path_segments_mut()
                .unwrap()
                .extend(["video", &(index + 1).to_string()]);
        }
        url
    }

    pub fn embed(&self) -> Url {
        let mut url = Url::parse(&format!("https://{EMBED_HOST}/embed/Tweet.html")).unwrap();
        url.query_pairs_mut().append_pair("id", &self.id);
        url
    }
}

fn cdn(value: &str, host: &str) -> Option<Url> {
    web_url(value).filter(|url| {
        url.scheme() == "https"
            && url.host_str() == Some(host)
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
    })
}

fn video_source(value: &str) -> Option<Url> {
    cdn(value, "video.twimg.com").filter(|url| url.path().ends_with(".mp4"))
}

fn poster(value: &str) -> Option<Url> {
    cdn(value, "pbs.twimg.com")
}

// The public post page carries data already delivered to its browser player.
// Decode JSON string literals as data without running the surrounding script.
fn serialized_json(mut script: &str) -> impl Iterator<Item = Value> + '_ {
    std::iter::from_fn(move || {
        loop {
            let tail = &script[script.find('"')?..];
            let mut decoder = serde_json::Deserializer::from_str(tail).into_iter::<String>();
            let Some(Ok(value)) = decoder.next() else {
                script = &tail[1..];
                continue;
            };
            script = &tail[decoder.byte_offset()..];
            if value.starts_with('{') && value.contains("tweet_result_by_rest_id") {
                if let Ok(payload) = serde_json::from_str(&value) {
                    return Some(payload);
                }
            }
        }
    })
}

fn public_tweet(document: &Html, id: &str) -> Option<Value> {
    let scripts = Selector::parse("script").unwrap();
    for element in document.select(&scripts) {
        let script = element.text().collect::<String>();
        if script.contains("tweet_result_by_rest_id") {
            for mut payload in serialized_json(&script) {
                let tweet = payload["data"]["tweet_result_by_rest_id"]["result"].take();
                if tweet["rest_id"].as_str() == Some(id) {
                    return Some(tweet);
                }
            }
        }
        if let Some((_, state)) = script.split_once("window.__INITIAL_STATE__=") {
            let mut parsed = serde_json::Deserializer::from_str(state).into_iter::<Value>();
            if let Some(Ok(mut state)) = parsed.next() {
                let tweet = state["entities"]["tweets"]["entities"][id].take();
                if tweet["id_str"].as_str() == Some(id) {
                    return Some(tweet);
                }
            }
        }
    }
    None
}

fn available_media(media: &Value) -> bool {
    matches!(
        media["type"].as_str(),
        Some("video" | "animated_gif" | "photo")
    ) && media["ext_media_availability"]["status"]
        .as_str()
        .is_none_or(|status| status == "Available")
        && media["additional_media_info"]["embeddable"].as_bool() != Some(false)
}

fn public_media(tweet: &Value) -> Option<&Vec<Value>> {
    if tweet["__typename"]
        .as_str()
        .is_some_and(|kind| kind != "Tweet")
        || tweet["core"]["user_results"]["result"]["privacy"]["protected"].as_bool() == Some(true)
        || tweet["core"]["user_results"]["result"]["legacy"]["protected"].as_bool() == Some(true)
    {
        return None;
    }
    tweet["media_entities2"]
        .as_array()
        .or_else(|| tweet["legacy"]["extended_entities"]["media"].as_array())
        .or_else(|| tweet["extended_entities"]["media"].as_array())
}

fn best_mp4(media: &Value) -> Option<Url> {
    let variants = media["video_info"]["variants"].as_array()?;
    let urls = variants.iter().filter_map(|variant| {
        let url = video_source(variant["url"].as_str()?)?;
        (variant["content_type"].as_str() == Some("video/mp4"))
            .then(|| (variant["bitrate"].as_u64().unwrap_or(0), url))
    });
    // Prefer the best variant within a desktop preview's streaming budget.
    urls.max_by_key(|(bitrate, _)| {
        if *bitrate <= 5_000_000 {
            (true, *bitrate)
        } else {
            (false, u64::MAX - bitrate)
        }
    })
    .map(|(_, url)| url)
}

pub struct Attachment {
    pub media: Media,
    pub aspect: f64,
}

fn aspect_ratio(entry: &Value) -> f64 {
    let ratio = &entry["video_info"]["aspect_ratio"];
    let original = &entry["original_info"];
    let large = &entry["sizes"]["large"];
    for (w, h) in [
        (&ratio[0], &ratio[1]),
        (&original["width"], &original["height"]),
        (&large["w"], &large["h"]),
    ] {
        if let (Some(width), Some(height)) = (w.as_f64(), h.as_f64()) {
            let aspect = width / height;
            if (0.01..=100.0).contains(&aspect) {
                return aspect;
            }
        }
    }
    if entry["type"] == "photo" {
        1.0
    } else {
        16.0 / 9.0
    }
}

fn photo_source(entry: &Value) -> Option<Url> {
    let mut url = poster(entry["media_url_https"].as_str()?)?;
    if !url.path().starts_with("/media/") {
        return None;
    }
    // Ask for the original, preserving format when the CDN uses query parameters.
    let format = url
        .query_pairs()
        .find(|(k, _)| k == "format")
        .map(|(_, v)| v.into_owned());
    url.set_query(None);
    if let Some(format) = format {
        url.query_pairs_mut().append_pair("format", &format);
    }
    url.query_pairs_mut().append_pair("name", "orig");
    Some(url)
}

fn attachments_from_page(post: &Post, html: &str, hint: Option<&str>) -> Vec<Attachment> {
    let document = Html::parse_document(html);
    let metadata = website_metadata(&document);
    let link = post.link();
    let mut fallback = Media::new(
        "website",
        link.as_str(),
        metadata.title.unwrap_or_else(|| "X post".into()),
    );
    fallback.thumbnail = metadata
        .thumbnail
        .as_deref()
        .and_then(poster)
        .map(|url| url.to_string());
    let tweet = public_tweet(&document, &post.id);
    let mut cards = Vec::new();
    if hint != Some("website") {
        if let Some(entries) = tweet.as_ref().and_then(public_media) {
            let multiple_videos = entries
                .iter()
                .filter(|m| matches!(m["type"].as_str(), Some("video" | "animated_gif")))
                .count()
                > 1;
            for (index, entry) in entries.iter().enumerate() {
                if post.video_index.is_some_and(|i| i != index) || !available_media(entry) {
                    continue;
                }
                let mut media = fallback.clone();
                if entry["type"] == "photo" {
                    if post.video_index.is_some() || hint == Some("webvideo") {
                        continue;
                    }
                    let Some(url) = photo_source(entry) else {
                        continue;
                    };
                    media.kind = "image".into();
                    media.path = url.to_string();
                    media.src = Some(media.path.clone());
                    media.thumbnail = None;
                } else {
                    media.src = best_mp4(entry).map(|url| url.to_string());
                    // The generic embed plays the first video. Never duplicate it
                    // for other attachments with no usable direct stream.
                    if multiple_videos && media.src.is_none() {
                        continue;
                    }
                    media.kind = if media.src.is_some() {
                        "video"
                    } else {
                        "webvideo"
                    }
                    .into();
                    if entries.len() > 1 {
                        media.path = format!("{}/video/{}", post.page, index + 1);
                    }
                    media.thumbnail = entry["media_url_https"]
                        .as_str()
                        .and_then(poster)
                        .map(|url| url.to_string())
                        .or_else(|| fallback.thumbnail.clone().filter(|_| entries.len() == 1));
                }
                cards.push(Attachment {
                    media,
                    aspect: aspect_ratio(entry),
                });
            }
        } else if tweet.is_none() && (hint == Some("webvideo") || metadata.video) {
            fallback.kind = "webvideo".into();
        }
    }
    if cards.is_empty() {
        cards.push(Attachment {
            media: fallback,
            aspect: 16.0 / 9.0,
        });
    }
    cards
}

fn single(cards: Vec<Attachment>) -> Media {
    // Replace with link has exactly one destination, even for a mixed post.
    let mut cards = cards.into_iter().map(|card| card.media);
    let first = cards
        .next()
        .expect("post resolver always includes a fallback");
    if first.kind == "image" {
        cards.find(|card| card.kind != "image").unwrap_or(first)
    } else {
        first
    }
}

pub async fn resolve(client: &reqwest::Client, post: Post, hint: Option<&str>) -> Media {
    single(resolve_all(client, &post, hint).await)
}

fn fx_entries(tweet: &Value) -> Vec<&Value> {
    if let Some(all) = tweet["media"]["all"].as_array() {
        return all.iter().collect();
    }
    let mut entries = Vec::new();
    if let Some(photos) = tweet["media"]["photos"].as_array() {
        entries.extend(photos);
    }
    if let Some(videos) = tweet["media"]["videos"].as_array() {
        entries.extend(videos);
    }
    entries
}

fn fx_is_video(entry: &Value) -> bool {
    entry["formats"].is_array()
        || entry["duration"].is_number()
        || matches!(entry["type"].as_str(), Some("video"))
}

fn fx_aspect(entry: &Value, photo: bool) -> f64 {
    match (entry["width"].as_f64(), entry["height"].as_f64()) {
        (Some(width), Some(height)) if width > 0.0 && height > 0.0 => {
            let aspect = width / height;
            if (0.01..=100.0).contains(&aspect) {
                return aspect;
            }
        }
        _ => {}
    }
    if photo { 1.0 } else { 16.0 / 9.0 }
}

fn fx_photo_url(entry: &Value) -> Option<Url> {
    let mut url = poster(entry["url"].as_str()?)?;
    if !url.path().starts_with("/media/") {
        return None;
    }
    let format = url
        .query_pairs()
        .find(|(key, _)| key == "format")
        .map(|(_, value)| value.into_owned());
    url.set_query(None);
    if let Some(format) = format {
        url.query_pairs_mut().append_pair("format", &format);
    }
    url.query_pairs_mut().append_pair("name", "orig");
    Some(url)
}

fn best_fx_mp4(entry: &Value) -> Option<Url> {
    let mut urls = Vec::new();
    if let Some(formats) = entry["formats"].as_array() {
        for format in formats {
            if format["container"].as_str() != Some("mp4") {
                continue;
            }
            let codec = format["codec"].as_str().unwrap_or("h264");
            if !codec.is_empty() && codec != "h264" {
                continue;
            }
            let Some(url) = format["url"].as_str().and_then(video_source) else {
                continue;
            };
            urls.push((format["bitrate"].as_u64().unwrap_or(0), url));
        }
    }
    if urls.is_empty() {
        if let Some(url) = entry["url"].as_str().and_then(video_source) {
            urls.push((0, url));
        }
    }
    urls.into_iter()
        .max_by_key(|(bitrate, _)| {
            if *bitrate <= 5_000_000 {
                (true, *bitrate)
            } else {
                (false, u64::MAX - bitrate)
            }
        })
        .map(|(_, url)| url)
}

fn attachments_from_fx(
    post: &Post,
    tweet: &Value,
    hint: Option<&str>,
    fallback: Media,
) -> Vec<Attachment> {
    let mut cards = Vec::new();
    if hint != Some("website") && tweet["author"]["protected"].as_bool() != Some(true) {
        let entries = fx_entries(tweet);
        let multiple_videos = entries.iter().filter(|entry| fx_is_video(entry)).count() > 1;
        for (index, entry) in entries.iter().enumerate() {
            if post.video_index.is_some_and(|wanted| wanted != index) {
                continue;
            }
            let mut media = fallback.clone();
            if fx_is_video(entry) {
                media.src = best_fx_mp4(entry).map(|url| url.to_string());
                if multiple_videos && media.src.is_none() {
                    continue;
                }
                media.kind = if media.src.is_some() { "video" } else { "webvideo" }.into();
                if entries.len() > 1 {
                    media.path = format!("{}/video/{}", post.page, index + 1);
                }
                media.thumbnail = entry["thumbnail_url"]
                    .as_str()
                    .and_then(poster)
                    .map(|url| url.to_string())
                    .or_else(|| fallback.thumbnail.clone().filter(|_| entries.len() == 1));
                cards.push(Attachment {
                    media,
                    aspect: fx_aspect(entry, false),
                });
            } else if matches!(entry["type"].as_str(), Some("photo")) {
                if post.video_index.is_some() || hint == Some("webvideo") {
                    continue;
                }
                let Some(url) = fx_photo_url(entry) else {
                    continue;
                };
                media.kind = "image".into();
                media.path = url.to_string();
                media.src = Some(media.path.clone());
                media.thumbnail = None;
                cards.push(Attachment {
                    media,
                    aspect: fx_aspect(entry, true),
                });
            }
        }
    }
    if cards.is_empty() {
        cards.push(Attachment {
            media: fallback,
            aspect: 16.0 / 9.0,
        });
    }
    cards
}

async fn fx_attachments(
    client: &reqwest::Client,
    post: &Post,
    hint: Option<&str>,
    fallback: &Media,
) -> Option<Vec<Attachment>> {
    const LIMIT: usize = 1024 * 1024;
    let user = post.page.path_segments()?.next()?.to_owned();
    let url = Url::parse(&format!(
        "https://api.fxtwitter.com/{user}/status/{}",
        post.id
    ))
    .ok()?;
    let mut response = client
        .get(url)
        .header(
            reqwest::header::USER_AGENT,
            concat!("Frame/", env!("CARGO_PKG_VERSION")),
        )
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let mut bytes = Vec::new();
    while bytes.len() < LIMIT {
        let Ok(Some(chunk)) = response.chunk().await else {
            break;
        };
        let room = LIMIT - bytes.len();
        bytes.extend_from_slice(&chunk[..chunk.len().min(room)]);
    }
    let value: Value = serde_json::from_slice(&bytes).ok()?;
    if value["code"].as_i64() != Some(200) {
        return None;
    }
    let tweet = value.get("tweet")?;
    if tweet["id"].as_str() != Some(post.id.as_str()) {
        return None;
    }
    Some(attachments_from_fx(post, tweet, hint, fallback.clone()))
}

pub async fn resolve_all(
    client: &reqwest::Client,
    post: &Post,
    hint: Option<&str>,
) -> Vec<Attachment> {
    const LIMIT: usize = 1024 * 1024;
    let mut next = post.page.clone();
    let mut html = None;
    for _ in 0..3 {
        let Ok(mut response) = client.get(next.clone()).send().await else {
            break;
        };
        if response.status().is_success() {
            let mut bytes = Vec::new();
            while bytes.len() < LIMIT {
                let Ok(Some(chunk)) = response.chunk().await else {
                    break;
                };
                bytes.extend_from_slice(&chunk[..chunk.len().min(LIMIT - bytes.len())]);
            }
            html = Some(String::from_utf8_lossy(&bytes).into_owned());
            break;
        }
        if !response.status().is_redirection() {
            break;
        }
        let redirect = response
            .headers()
            .get(reqwest::header::LOCATION)
            .and_then(|location| location.to_str().ok())
            .and_then(|location| next.join(location).ok())
            .filter(|url| url.scheme() == "https")
            .and_then(|url| Post::parse(&url));
        let Some(redirect) = redirect.filter(|target| target.id == post.id) else {
            break;
        };
        next = redirect.page;
    }
    let fallback_media = Media::new("website", post.link().as_str(), "X post");
    let (cards, had_tweet) = match html.as_deref() {
        Some(html) => (
            attachments_from_page(post, html, hint),
            html.contains("tweet_result_by_rest_id") || html.contains("window.__INITIAL_STATE__="),
        ),
        None => (
            vec![Attachment {
                media: fallback_media.clone(),
                aspect: 16.0 / 9.0,
            }],
            false,
        ),
    };
    if had_tweet {
        return cards;
    }
    let fallback = cards
        .first()
        .map(|card| card.media.clone())
        .unwrap_or(fallback_media);
    fx_attachments(client, post, hint, &fallback)
        .await
        .unwrap_or(cards)
}

pub fn saved_post(entry: &Value, path: &str) -> Option<Media> {
    let kind = entry["type"].as_str()?;
    if !matches!(kind, "video" | "webvideo") || Post::parse(&web_url(path)?).is_none() {
        return None;
    }
    let src = entry["src"].as_str().and_then(video_source);
    let kind = if kind == "video" && src.is_some() {
        "video"
    } else {
        "webvideo"
    };
    let mut media = Media::new(
        kind,
        path,
        entry["name"]
            .as_str()
            .unwrap_or("X video")
            .chars()
            .take(200)
            .collect::<String>(),
    );
    if kind == "video" {
        media.src = src.map(|url| url.to_string());
    }
    media.thumbnail = entry["thumbnail"]
        .as_str()
        .and_then(poster)
        .map(|url| url.to_string());
    Some(media)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn media_from_page(post: &Post, html: &str, hint: Option<&str>) -> Media {
        single(attachments_from_page(post, html, hint))
    }

    fn video() -> Value {
        json!({
            "type": "video",
            "ext_media_availability": {"status": "Available"},
            "media_url_https": "https://pbs.twimg.com/ext_tw_video_thumb/123/img/preview.jpg",
            "video_info": {"variants": [
                {"bitrate": 600_000, "content_type": "video/mp4", "url": "https://video.twimg.com/clip-360.mp4"},
                {"bitrate": 2_100_000, "content_type": "video/mp4", "url": "https://video.twimg.com/clip-720.mp4"},
                {"bitrate": 25_000_000, "content_type": "video/mp4", "url": "https://video.twimg.com/clip-4k.mp4"},
                {"bitrate": 4_000_000, "content_type": "video/mp4", "url": "https://video.twimg.com.invalid/fake.mp4"}
            ]}
        })
    }

    fn public_page(tweet: Value) -> String {
        let payload = json!({"data":{"tweet_result_by_rest_id":{"result":tweet}}}).to_string();
        format!(
            r#"<meta property="og:title" content="X public post">
            <meta name="twitter:card" content="summary_large_image">
            <script>const data = {};</script>"#,
            serde_json::to_string(&payload).unwrap()
        )
    }

    #[test]
    fn reads_video_and_photo_media_from_fx_payload() {
        let post = Post::parse(&Url::parse("https://x.com/X/status/123").unwrap()).unwrap();
        let fallback = Media::new("website", post.link().as_str(), "X post");
        let tweet = json!({
            "id":"123",
            "author":{"protected": false},
            "media":{"all":[
                {"type":"video","url":"https://video.twimg.com/a/1080.mp4?tag=29",
                 "thumbnail_url":"https://pbs.twimg.com/amplify_video_thumb/1.jpg","duration":6,"width":1080,"height":1080,
                 "formats":[
                    {"url":"https://video.twimg.com/pl.m3u8","container":"m3u8"},
                    {"url":"https://video.twimg.com/a/360.mp4?tag=29","bitrate":432000,"container":"mp4","codec":"h264"},
                    {"url":"https://video.twimg.com/a/720.mp4?tag=29","bitrate":2176000,"container":"mp4","codec":"h264"},
                    {"url":"https://video.twimg.com/a/1080.mp4?tag=29","bitrate":10368000,"container":"mp4","codec":"h264"}
                 ]},
                {"type":"photo","url":"https://pbs.twimg.com/media/abc.jpg?format=jpg&name=small","width":1200,"height":900}
            ]}
        });
        let cards = attachments_from_fx(&post, &tweet, None, fallback);
        assert_eq!(cards.len(), 2);
        assert_eq!(cards[0].media.kind, "video");
        assert_eq!(cards[0].media.src.as_deref(), Some("https://video.twimg.com/a/720.mp4?tag=29"));
        assert_eq!(cards[0].media.path, "https://x.com/X/status/123/video/1");
        assert_eq!(cards[0].media.thumbnail.as_deref(), Some("https://pbs.twimg.com/amplify_video_thumb/1.jpg"));
        assert!((cards[0].aspect - 1.0).abs() < 1e-6);
        assert_eq!(cards[1].media.kind, "image");
        assert_eq!(cards[1].media.path, "https://pbs.twimg.com/media/abc.jpg?format=jpg&name=orig");
        assert!((cards[1].aspect - 4.0 / 3.0).abs() < 1e-6);
    }

    #[test]
    fn selects_requested_fx_video_slot() {
        let post = Post::parse(&Url::parse("https://x.com/X/status/123/video/2").unwrap()).unwrap();
        let fallback = Media::new("website", post.link().as_str(), "X post");
        let tweet = json!({"id":"123","media":{"all":[
            {"type":"video","formats":[{"url":"https://video.twimg.com/one.mp4","container":"mp4","codec":"h264","bitrate":1000000}]},
            {"type":"video","formats":[{"url":"https://video.twimg.com/two.mp4","container":"mp4","codec":"h264","bitrate":2000000}]}
        ]}});
        let media = single(attachments_from_fx(&post, &tweet, None, fallback));
        assert_eq!(media.src.as_deref(), Some("https://video.twimg.com/two.mp4"));
        assert_eq!(media.path, "https://x.com/X/status/123/video/2");
    }

    #[test]
    fn fx_payload_respects_website_hint_and_missing_streams() {
        let post = Post::parse(&Url::parse("https://x.com/X/status/123").unwrap()).unwrap();
        let fallback = Media::new("website", post.link().as_str(), "X post");
        let tweet = json!({"id":"123","media":{"all":[
            {"type":"video","url":"https://video.twimg.com/a.webm","formats":[{"url":"https://video.twimg.com/a.m3u8","container":"m3u8"}]}
        ]}});
        let website = attachments_from_fx(&post, &tweet, Some("website"), fallback.clone());
        assert_eq!(website.len(), 1);
        assert_eq!(website[0].media.kind, "website");
        let cards = attachments_from_fx(&post, &tweet, None, fallback);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].media.kind, "webvideo");
        assert!(cards[0].media.src.is_none());
    }

    #[test]
    fn resolves_live_x_post_when_configured() {
        let Some(link) = std::env::var_os("FRAME_X_LIVE_SAMPLE") else {
            return;
        };
        let url = Url::parse(&link.to_string_lossy()).unwrap();
        let post = Post::parse(&url).unwrap();
        let client = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let cards = tauri::async_runtime::block_on(resolve_all(&client, &post, None));
        for card in &cards {
            println!(
                "live card: kind={} path={} src={:?} thumbnail={:?} aspect={:.3}",
                card.media.kind, card.media.path, card.media.src, card.media.thumbnail, card.aspect
            );
        }
        assert!(cards
            .iter()
            .any(|card| card.media.kind == "video" && card.media.src.is_some()));
    }

    #[test]
    fn normalizes_copied_post_urls_and_rejects_profiles() {
        let post = Post::parse(
            &Url::parse("https://mobile.twitter.com/Name/status/123/video/2?s=20").unwrap(),
        )
        .unwrap();
        assert_eq!(
            post.link().as_str(),
            "https://x.com/Name/status/123/video/2"
        );
        assert_eq!(
            post.embed().as_str(),
            "https://platform.twitter.com/embed/Tweet.html?id=123"
        );
        assert!(Post::parse(&Url::parse("https://x.com/i/web/status/123").unwrap()).is_some());
        for link in [
            "https://x.com/Name",
            "https://x.com/Name/status/123/photo/1",
            "https://x.com.example.org/Name/status/123",
            "https://x.com/Name/status/123/video/0",
        ] {
            assert!(Post::parse(&Url::parse(link).unwrap()).is_none());
        }
    }

    #[test]
    fn detects_exact_video_attachment_and_keeps_the_source_when_saved() {
        let post = Post::parse(&Url::parse("https://x.com/Name/status/123").unwrap()).unwrap();
        let page =
            public_page(json!({"__typename":"Tweet","rest_id":"123","media_entities2":[video()]}));
        let item = media_from_page(&post, &page, None);
        assert_eq!(item.kind, "video");
        assert_eq!(
            item.src.as_deref(),
            Some("https://video.twimg.com/clip-720.mp4")
        );
        assert!(item.thumbnail.is_some());
        assert_eq!(saved_post(&json!(item), &item.path).unwrap().src, item.src);
        assert_eq!(
            media_from_page(&post, &page, Some("website")).kind,
            "website"
        );
    }

    #[test]
    fn mixed_post_keeps_original_slots_and_round_trips_without_collapsing_videos() {
        let post =
            Post::parse(&Url::parse("https://x.com/artist/status/123?s=20").unwrap()).unwrap();
        let photo = json!({
            "type":"photo", "media_url_https":"https://pbs.twimg.com/media/cat?format=png&name=small",
            "original_info":{"width":900,"height":1200}
        });
        let mut unavailable = video();
        unavailable["ext_media_availability"]["status"] = json!("Unavailable");
        let mut gif = video();
        gif["type"] = json!("animated_gif");
        gif["video_info"] = json!({"variants":[{"content_type":"video/mp4","url":"https://video.twimg.com/gif.mp4"}],
            "aspect_ratio":[4,3]});
        let page =
            public_page(json!({"rest_id":"123","media_entities2":[photo,unavailable,video(),gif]}));
        let cards = attachments_from_page(&post, &page, None);
        assert_eq!(cards.len(), 3);
        assert_eq!(
            cards[0].media.path,
            "https://pbs.twimg.com/media/cat?format=png&name=orig"
        );
        assert_eq!(cards[0].aspect, 0.75);
        assert_eq!(
            cards[1].media.path,
            "https://x.com/artist/status/123/video/3"
        );
        assert_eq!(
            cards[2].media.path,
            "https://x.com/artist/status/123/video/4"
        );
        assert_eq!(cards[2].aspect, 4.0 / 3.0);
        assert_eq!(
            cards[2].media.src.as_deref(),
            Some("https://video.twimg.com/gif.mp4")
        );
        let elements = cards
            .iter()
            .map(|card| {
                let mut value = json!(card.media);
                value["sourceUrl"] = json!(post.link().as_str());
                value
            })
            .collect::<Vec<_>>();
        let loaded = crate::scene::items(&json!({"elements":elements}), None).unwrap();
        assert_eq!(loaded.len(), 3);
        for ((entry, _), card) in loaded.iter().zip(&cards) {
            assert_eq!(entry["type"], card.media.kind);
            assert_eq!(entry["src"], card.media.src.as_deref().unwrap());
            assert_eq!(entry["sourceUrl"], "https://x.com/artist/status/123");
        }
        let exact =
            Post::parse(&Url::parse("https://twitter.com/artist/status/123/video/4").unwrap())
                .unwrap();
        let only = attachments_from_page(&exact, &page, None);
        assert_eq!(only.len(), 1);
        assert_eq!(only[0].media.src, cards[2].media.src);
        assert_eq!(media_from_page(&post, &page, None).src, cards[1].media.src);
        assert_eq!(
            attachments_from_page(&post, &page, Some("webvideo")).len(),
            2
        );
        assert_eq!(
            media_from_page(&post, &page, Some("website")).kind,
            "website"
        );
    }

    #[test]
    fn photo_posts_keep_public_originals_without_importing_other_hosts_or_private_media() {
        let post = Post::parse(&Url::parse("https://x.com/artist/status/123").unwrap()).unwrap();
        let mut tweet = json!({"rest_id":"123","legacy":{"extended_entities":{"media":[
            {"type":"photo","media_url_https":"https://pbs.twimg.com/media/first.jpg"},
            {"type":"photo","media_url_https":"https://pbs.twimg.com.invalid/media/fake.jpg"},
            {"type":"photo","media_url_https":"https://pbs.twimg.com/media/last.jpg"}
        ]}}});
        let cards = attachments_from_page(&post, &public_page(tweet.clone()), None);
        assert_eq!(cards.len(), 2);
        assert!(cards[0].media.path.ends_with("first.jpg?name=orig"));
        assert!(cards[1].media.path.ends_with("last.jpg?name=orig"));
        tweet["core"] = json!({"user_results":{"result":{"privacy":{"protected":true}}}});
        let cards = attachments_from_page(&post, &public_page(tweet), None);
        assert_eq!(cards.len(), 1);
        assert_eq!(cards[0].media.kind, "website");
    }

    #[test]
    fn does_not_play_replies_quotes_or_restricted_media() {
        let post = Post::parse(&Url::parse("https://x.com/Name/status/123").unwrap()).unwrap();
        let wrong_tweet =
            public_page(json!({"__typename":"Tweet","rest_id":"999","media_entities2":[video()]}));
        let photo_post = public_page(json!({
            "__typename":"Tweet","rest_id":"123","media_entities2":[{"type":"photo"}],
            "quoted_tweet_results":{"result":{"__typename":"Tweet","rest_id":"999","media_entities2":[video()]}}
        }));
        let mut restricted = video();
        restricted["additional_media_info"] = json!({"embeddable": false});
        let restricted_post = public_page(
            json!({"__typename":"Tweet","rest_id":"123","media_entities2":[restricted]}),
        );
        for page in [wrong_tweet, photo_post, restricted_post] {
            assert_eq!(media_from_page(&post, &page, None).kind, "website");
        }
    }
}
