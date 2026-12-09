use chromiumoxide::cdp::js_protocol::runtime::EvaluateParams;
use chromiumoxide::{Browser, BrowserConfig};
use futures_util::StreamExt;
use serde_json::Value;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::thread;
use std::time::Duration;

const ENDPOINT: &str = "https://api.mymemory.translated.net/get";
const MAX_CHARS: usize = 5_000;
const CHUNK_BYTES: usize = 480;
const QUOTA_ERROR: &str =
    "The free translation limit for today has been reached. Try again tomorrow.";
const QUOTA_WARNING: &str = "used all available free translations";

fn has_quota_warning(text: &str) -> bool {
    text.to_ascii_lowercase().contains(QUOTA_WARNING)
}

fn quota_finished(value: &Value) -> bool {
    match &value["quotaFinished"] {
        Value::Bool(finished) => *finished,
        Value::String(finished) => finished.eq_ignore_ascii_case("true"),
        _ => false,
    }
}

pub async fn translate(
    client: &reqwest::Client,
    profile: &Path,
    text: &str,
    target: &str,
) -> Result<String, String> {
    let text = validate_text(text)?;
    let target = valid_target(target)?;
    if let Ok(translated) = browser_translate(&profile.join("browser-translation"), text, target).await {
        if !translated.trim().is_empty() {
            return Ok(translated);
        }
    }
    let mut parts = Vec::new();
    for chunk in chunk_text(text, CHUNK_BYTES) {
        parts.push(translate_chunk(client, &chunk, target).await?);
    }
    Ok(parts.join("\n"))
}

pub fn clear_cache(profile: &Path) -> Result<bool, String> {
    let folder = profile.join("browser-translation");
    let meta = match std::fs::symlink_metadata(&folder) {
        Ok(meta) => meta,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(_) => {
            return Err(
                "Could not remove downloaded language packs. Close any running translation and try again."
                    .into(),
            )
        }
    };
    let removed = if meta.file_type().is_symlink() || !meta.is_dir() {
        std::fs::remove_file(&folder)
    } else {
        std::fs::remove_dir_all(&folder)
    };
    removed.map_err(|_| {
        "Could not remove downloaded language packs. Close any running translation and try again."
            .to_string()
    })?;
    Ok(true)
}

fn validate_text(text: &str) -> Result<&str, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("There is no text to translate".into());
    }
    if text.chars().count() > MAX_CHARS {
        return Err(format!("This note is longer than {MAX_CHARS} characters"));
    }
    Ok(text)
}

fn valid_target(target: &str) -> Result<&str, String> {
    let target = target.trim();
    if target.is_empty()
        || target.len() > 7
        || !target
            .chars()
            .all(|c| c.is_ascii_alphabetic() || c == '-')
    {
        return Err("Unsupported target language".into());
    }
    Ok(target)
}

pub(crate) fn chunk_text(text: &str, max_bytes: usize) -> Vec<String> {
    let max_bytes = max_bytes.max(1);
    let mut chunks = Vec::new();
    for paragraph in text.split('\n') {
        let mut rest = paragraph.trim().to_string();
        while rest.len() > max_bytes {
            let mut head = String::new();
            for c in rest.chars() {
                if !head.is_empty() && head.len() + c.len_utf8() > max_bytes {
                    break;
                }
                head.push(c);
            }
            let cut = head
                .char_indices()
                .rev()
                .find(|(_, c)| matches!(c, '.' | '!' | '?' | '。' | '！' | '？' | ';' | ','))
                .map(|(index, c)| head[..index + c.len_utf8()].to_string())
                .unwrap_or(head);
            let used = cut.len();
            chunks.push(cut.trim().to_string());
            rest = rest[used..].trim_start().to_string();
        }
        if !rest.is_empty() {
            chunks.push(rest.to_string());
        }
    }
    if chunks.is_empty() {
        vec![text.trim().to_string()]
    } else {
        chunks
    }
}

async fn translate_chunk(
    client: &reqwest::Client,
    chunk: &str,
    target: &str,
) -> Result<String, String> {
    let langpair = format!("Autodetect|{target}");
    let response = client
        .get(ENDPOINT)
        .query(&[("q", chunk), ("langpair", langpair.as_str())])
        .timeout(Duration::from_secs(20))
        .send()
        .await
        .map_err(|_| "Could not reach the translation service".to_string())?;
    let status = response.status().as_u16();
    let body = response
        .bytes()
        .await
        .map_err(|_| "The translation service returned an unexpected answer".to_string())?;
    let value: Value = serde_json::from_slice(&body)
        .map_err(|_| "The translation service returned an unexpected answer".to_string())?;
    parse_response(&value, status)
}

pub(crate) fn parse_response(value: &Value, http_status: u16) -> Result<String, String> {
    let response_status = value["responseStatus"]
        .as_i64()
        .or_else(|| value["responseStatus"].as_str()?.parse().ok())
        .unwrap_or(0);
    let translated = value["responseData"]["translatedText"]
        .as_str()
        .unwrap_or("")
        .trim()
        .to_string();
    if http_status != 200 || response_status != 200 {
        let details = value["responseDetails"].as_str().unwrap_or("");
        let lower = details.to_ascii_lowercase();
        return Err(
            if lower.contains("distinct languages") || has_quota_warning(details) {
                if lower.contains("distinct languages") {
                    "The note is already in the selected language".into()
                } else {
                    QUOTA_ERROR.into()
                }
            } else if has_quota_warning(&translated) {
                QUOTA_ERROR.into()
            } else {
                "The translation service returned an error".into()
            },
        );
    }
    if translated.is_empty() {
        return Err("The translation service returned an empty result".into());
    }
    if quota_finished(value) || has_quota_warning(&translated) {
        return Err(QUOTA_ERROR.into());
    }
    Ok(translated)
}

async fn browser_translate(profile: &Path, text: &str, target: &str) -> Result<String, String> {
    let browser = find_browser().ok_or_else(|| "Edge or Chrome was not found".to_string())?;
    std::fs::create_dir_all(profile)
        .map_err(|_| "Could not prepare browser translation".to_string())?;
    let (port, stop) = start_blank_server()?;
    let result = browser_translate_cdp(&browser, profile, port, text, target).await;
    stop.store(true, Ordering::Relaxed);
    result
}

fn find_browser() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    for variable in ["ProgramFiles(x86)", "ProgramFiles"] {
        if let Some(root) = std::env::var_os(variable) {
            let base = PathBuf::from(root);
            candidates.push(base.join("Microsoft\\Edge\\Application\\msedge.exe"));
            candidates.push(base.join("Google\\Chrome\\Application\\chrome.exe"));
        }
    }
    candidates.into_iter().find(|path| path.is_file())
}

fn browser_language(code: &str) -> &str {
    match code {
        "zh-CN" => "zh",
        "zh-TW" => "zh-Hant",
        other => other,
    }
}

fn start_blank_server() -> Result<(u16, Arc<AtomicBool>), String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|_| "Could not start browser translation".to_string())?;
    listener
        .set_nonblocking(true)
        .map_err(|_| "Could not start browser translation".to_string())?;
    let port = listener
        .local_addr()
        .map_err(|_| "Could not start browser translation".to_string())?
        .port();
    let stop = Arc::new(AtomicBool::new(false));
    let server_stop = stop.clone();
    thread::spawn(move || serve_blank_page(listener, server_stop));
    Ok((port, stop))
}

fn serve_blank_page(listener: TcpListener, stop: Arc<AtomicBool>) {
    while !stop.load(Ordering::Relaxed) {
        match listener.accept() {
            Ok((mut stream, _)) => {
                let _ = stream.set_read_timeout(Some(Duration::from_secs(5)));
                let mut buffer = [0u8; 8192];
                let _ = stream.read(&mut buffer);
                respond(
                    &mut stream,
                    200,
                    "text/html; charset=utf-8",
                    b"<!doctype html><html><body></body></html>",
                );
            }
            Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                thread::sleep(Duration::from_millis(25));
            }
            Err(_) => break,
        }
    }
}

fn respond(stream: &mut TcpStream, status: u16, content_type: &str, body: &[u8]) {
    let reason = match status {
        200 => "OK",
        404 => "Not Found",
        _ => "Error",
    };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    );
    let _ = stream.write_all(head.as_bytes());
    let _ = stream.write_all(body);
    let _ = stream.flush();
}

async fn browser_translate_cdp(
    browser: &Path,
    profile: &Path,
    port: u16,
    text: &str,
    target: &str,
) -> Result<String, String> {
    let chunks = chunk_text(text, 1800);
    let chunks_json =
        serde_json::to_string(&chunks).map_err(|_| "Browser translation failed".to_string())?;
    let target_json = serde_json::to_string(browser_language(target))
        .map_err(|_| "Browser translation failed".to_string())?;
    let mut expression = String::from("(async () => { const chunks = ");
    expression.push_str(&chunks_json);
    expression.push_str("; const target = ");
    expression.push_str(&target_json);
    expression.push_str(BROWSER_TRANSLATE_SCRIPT);
    let config = BrowserConfig::builder()
        .chrome_executable(browser.to_path_buf())
        .user_data_dir(profile.to_path_buf())
        .build()
        .map_err(|_| "Could not open Edge or Chrome".to_string())?;
    let (mut browser, mut handler) = Browser::launch(config)
        .await
        .map_err(|_| "Could not open Edge or Chrome".to_string())?;
    let handler_task = tauri::async_runtime::spawn(async move {
        while handler.next().await.is_some() {}
    });
    let page = browser
        .new_page(format!("http://127.0.0.1:{port}/"))
        .await
        .map_err(|_| "Browser translation failed".to_string())?;
    let mut params = EvaluateParams::new(expression);
    params.await_promise = Some(true);
    params.return_by_value = Some(true);
    params.user_gesture = Some(true);
    let evaluation = page
        .evaluate_expression(params)
        .await
        .map_err(|_| "Browser translation failed".to_string())?;
    let translated: String = evaluation
        .into_value()
        .map_err(|_| "Browser translation failed".to_string())?;
    let _ = browser.close().await;
    handler_task.abort();
    if translated.trim().is_empty() {
        Err("The translation service returned an empty result".into())
    } else {
        Ok(translated)
    }
}

const BROWSER_TRANSLATE_SCRIPT: &str = r##"; let source = 'en'; if (typeof LanguageDetector === 'function') { try { const detector = await LanguageDetector.create(); const detected = await detector.detect(chunks.join('\n')); if (detected?.[0]?.detectedLanguage) source = detected[0].detectedLanguage; } catch {} } const translator = await Translator.create({ sourceLanguage: source, targetLanguage: target }); if (translator.ready) { try { await translator.ready; } catch {} } const parts = []; for (const chunk of chunks) parts.push(await translator.translate(chunk)); return parts.join('\n'); })()"##;


#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn chunks_never_exceed_the_limit() {
        let text = "The quick brown fox. ".repeat(60);
        let chunks = chunk_text(&text, 120);
        assert!(chunks.iter().all(|chunk| chunk.len() <= 120));
        assert_eq!(chunks.join(" ").split_whitespace().collect::<Vec<_>>(), text.split_whitespace().collect::<Vec<_>>());
    }

    #[test]
    fn chunks_fit_the_byte_budget_without_splitting_characters() {
        let cjk = "你好世界。".repeat(200);
        let unpunctuated = "你好世界".repeat(200);
        let accented = "Tiếng Việt có dấu. ".repeat(200);
        for text in [cjk, unpunctuated, accented] {
            let chunks = chunk_text(&text, CHUNK_BYTES);
            assert!(chunks.iter().all(|chunk| chunk.len() <= CHUNK_BYTES));
            let joined: String = chunks
                .concat()
                .chars()
                .filter(|c| !c.is_whitespace())
                .collect();
            let original: String = text.chars().filter(|c| !c.is_whitespace()).collect();
            assert_eq!(joined, original);
        }
    }

    #[test]
    fn parses_a_successful_response() {
        let value = json!({
            "responseData": { "translatedText": "Xin chào" },
            "responseStatus": 200,
            "responseDetails": ""
        });
        assert_eq!(parse_response(&value, 200).unwrap(), "Xin chào");
    }

    #[test]
    fn parses_a_quota_error() {
        let value = json!({
            "responseData": { "translatedText": "" },
            "responseStatus": 403,
            "responseDetails": "MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY"
        });
        let error = parse_response(&value, 200).unwrap_err();
        assert!(error.contains("free translation limit"));
    }

    #[test]
    fn parses_a_string_quota_status() {
        let value = json!({
            "responseData": { "translatedText": "" },
            "responseStatus": "403",
            "responseDetails": "MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY"
        });
        assert_eq!(parse_response(&value, 200).unwrap_err(), QUOTA_ERROR);
    }

    #[test]
    fn treats_quota_flags_and_warnings_in_success_responses_as_a_quota_error() {
        let flagged = json!({
            "responseData": { "translatedText": "Xin chào" },
            "responseStatus": 200,
            "quotaFinished": true
        });
        assert_eq!(parse_response(&flagged, 200).unwrap_err(), QUOTA_ERROR);
        let flagged_string = json!({
            "responseData": { "translatedText": "Xin chào" },
            "responseStatus": 200,
            "quotaFinished": "true"
        });
        assert_eq!(parse_response(&flagged_string, 200).unwrap_err(), QUOTA_ERROR);
        let warned = json!({
            "responseData": { "translatedText": "MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY" },
            "responseStatus": 200,
            "quotaFinished": true
        });
        assert_eq!(parse_response(&warned, 200).unwrap_err(), QUOTA_ERROR);
        let warned_text = json!({
            "responseData": { "translatedText": "MYMEMORY WARNING: YOU USED ALL AVAILABLE FREE TRANSLATIONS FOR TODAY" },
            "responseStatus": 200,
            "responseDetails": ""
        });
        assert_eq!(parse_response(&warned_text, 200).unwrap_err(), QUOTA_ERROR);
    }

    #[test]
    fn keeps_a_translation_that_mentions_quota() {
        let value = json!({
            "responseData": { "translatedText": "The quota is the maximum allowed amount." },
            "responseStatus": 200,
            "responseDetails": ""
        });
        assert_eq!(
            parse_response(&value, 200).unwrap(),
            "The quota is the maximum allowed amount."
        );
    }

    #[test]
    fn maps_provider_failures_to_a_generic_error() {
        let value = json!({
            "responseData": { "translatedText": "" },
            "responseStatus": 403,
            "responseDetails": "QUERY LENGTH LIMIT EXCEEDED. MAX ALLOWED QUERY : 500 CHARS"
        });
        let error = parse_response(&value, 200).unwrap_err();
        assert_eq!(error, "The translation service returned an error");
        assert!(!error.ends_with('.'));
        let http = json!({
            "responseData": { "translatedText": "" },
            "responseStatus": 200,
            "responseDetails": ""
        });
        assert_eq!(
            parse_response(&http, 502).unwrap_err(),
            "The translation service returned an error"
        );
    }

    #[test]
    fn rejects_an_empty_translation() {
        let value = json!({
            "responseData": { "translatedText": "   " },
            "responseStatus": 200,
            "responseDetails": ""
        });
        assert_eq!(
            parse_response(&value, 200).unwrap_err(),
            "The translation service returned an empty result"
        );
    }

    #[test]
    fn rejects_empty_text_and_notes_past_the_character_cap() {
        assert_eq!(validate_text("   ").unwrap_err(), "There is no text to translate");
        let allowed = "a".repeat(MAX_CHARS);
        assert_eq!(validate_text(&allowed).unwrap().chars().count(), MAX_CHARS);
        let too_long = "a".repeat(MAX_CHARS + 1);
        assert_eq!(
            validate_text(&too_long).unwrap_err(),
            format!("This note is longer than {MAX_CHARS} characters")
        );
    }

    #[test]
    fn maps_the_distinct_languages_error() {
        let value = json!({
            "responseData": { "translatedText": "PLEASE SELECT TWO DISTINCT LANGUAGES" },
            "responseStatus": 403,
            "responseDetails": "PLEASE SELECT TWO DISTINCT LANGUAGES"
        });
        assert_eq!(
            parse_response(&value, 200).unwrap_err(),
            "The note is already in the selected language"
        );
    }

    #[test]
    fn rejects_bad_targets() {
        assert!(valid_target("").is_err());
        assert!(valid_target("vietnamese").is_err());
        assert!(valid_target("vi").is_ok());
        assert!(valid_target("zh-CN").is_ok());
    }

    #[test]
    fn maps_browser_languages() {
        assert_eq!(browser_language("zh-CN"), "zh");
        assert_eq!(browser_language("zh-TW"), "zh-Hant");
        assert_eq!(browser_language("vi"), "vi");
    }

    #[test]
    fn clears_only_the_browser_translation_cache() {
        let dir = tempfile::tempdir().unwrap();
        let profile = dir.path();
        assert!(!clear_cache(profile).unwrap());

        let cache = profile.join("browser-translation");
        std::fs::create_dir_all(cache.join("EdgeTranslateKitLanguagePack")).unwrap();
        std::fs::write(cache.join("EdgeTranslateKitLanguagePack").join("pack.bin"), b"123").unwrap();
        let recent = profile.join("recent.json");
        std::fs::write(&recent, b"[]").unwrap();
        let recovery = profile.join("recovery");
        std::fs::create_dir_all(&recovery).unwrap();
        std::fs::write(recovery.join("draft.json"), b"{}").unwrap();

        assert!(clear_cache(profile).unwrap());
        assert!(!cache.exists());
        assert!(recent.is_file());
        assert!(recovery.join("draft.json").is_file());
    }

}
