use serde_json::Value;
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
    text: &str,
    target: &str,
) -> Result<String, String> {
    let text = validate_text(text)?;
    let target = valid_target(target)?;
    let mut parts = Vec::new();
    for chunk in chunk_text(text, CHUNK_BYTES) {
        parts.push(translate_chunk(client, &chunk, target).await?);
    }
    Ok(parts.join("\n"))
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
        return Err(if has_quota_warning(details) || has_quota_warning(&translated) {
            QUOTA_ERROR.into()
        } else {
            "The translation service returned an error".into()
        });
    }
    if translated.is_empty() {
        return Err("The translation service returned an empty result".into());
    }
    if quota_finished(value) || has_quota_warning(&translated) {
        return Err(QUOTA_ERROR.into());
    }
    Ok(translated)
}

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
    fn rejects_bad_targets() {
        assert!(valid_target("").is_err());
        assert!(valid_target("vietnamese").is_err());
        assert!(valid_target("vi").is_ok());
        assert!(valid_target("zh-CN").is_ok());
    }
}
