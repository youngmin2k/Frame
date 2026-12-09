use serde_json::Value;
use std::time::Duration;

const ENDPOINT: &str = "https://api.mymemory.translated.net/get";
const MAX_CHARS: usize = 5_000;
const CHUNK_CHARS: usize = 480;

pub async fn translate(
    client: &reqwest::Client,
    text: &str,
    target: &str,
) -> Result<String, String> {
    let text = text.trim();
    if text.is_empty() {
        return Err("There is no text to translate".into());
    }
    if text.chars().count() > MAX_CHARS {
        return Err(format!("This note is longer than {MAX_CHARS} characters"));
    }
    let target = valid_target(target)?;
    let mut parts = Vec::new();
    for chunk in chunk_text(text, CHUNK_CHARS) {
        parts.push(translate_chunk(client, &chunk, target).await?);
    }
    Ok(parts.join("\n"))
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

pub(crate) fn chunk_text(text: &str, limit: usize) -> Vec<String> {
    let limit = limit.max(1);
    let mut chunks = Vec::new();
    for paragraph in text.split('\n') {
        let mut rest = paragraph.trim().to_string();
        while rest.chars().count() > limit {
            let head: String = rest.chars().take(limit).collect();
            let cut = head
                .char_indices()
                .rev()
                .find(|(_, c)| matches!(c, '.' | '!' | '?' | '。' | '！' | '？' | ';' | ','))
                .map(|(index, c)| head[..index + c.len_utf8()].to_string())
                .unwrap_or(head);
            let used = cut.chars().count();
            chunks.push(cut.trim().to_string());
            rest = rest.chars().skip(used).collect::<String>();
            rest = rest.trim_start().to_string();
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
        let detail = value["responseDetails"]
            .as_str()
            .filter(|detail| !detail.is_empty())
            .unwrap_or(translated.as_str())
            .trim();
        let lower = detail.to_ascii_lowercase();
        return Err(if lower.contains("free translations") || lower.contains("quota") {
            "The free translation limit for today has been reached. Try again tomorrow.".into()
        } else if detail.is_empty() {
            "The translation service returned an error".into()
        } else {
            detail.to_string()
        });
    }
    if translated.is_empty() {
        return Err("The translation service returned an empty result".into());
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
        assert!(chunks.iter().all(|chunk| chunk.chars().count() <= 120));
        assert_eq!(chunks.join(" ").split_whitespace().collect::<Vec<_>>(), text.split_whitespace().collect::<Vec<_>>());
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
    fn rejects_bad_targets() {
        assert!(valid_target("").is_err());
        assert!(valid_target("vietnamese").is_err());
        assert!(valid_target("vi").is_ok());
        assert!(valid_target("zh-CN").is_ok());
    }
}
