use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use std::borrow::Cow;
use std::collections::HashSet;
use std::sync::LazyLock;

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    Search,
    Actor,
    Detail,
    Catalog,
    Html,
}

pub struct Payload {
    pub body: Value,
    pub videos: Option<Vec<Video>>,
    pub episodes: Option<Episodes>,
    pub catalog_episodes: Option<Vec<Episodes>>,
}

fn trimmed(value: &str) -> &str {
    value.trim_matches(|c| matches!(c, '\t'..='\r' | ' ' | '\u{00a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'))
}

fn js_string(value: &Value) -> Cow<'_, str> {
    match value {
        Value::Null => "".into(),
        Value::String(s) => s.into(),
        Value::Array(items) => items
            .iter()
            .map(js_string)
            .collect::<Vec<_>>()
            .join(",")
            .into(),
        Value::Object(_) => "[object Object]".into(),
        Value::Number(n)
            if n.is_f64()
                && n.as_f64()
                    .is_some_and(|value| value.fract() == 0.0 && value.abs() < 1e21) =>
        {
            format!("{:.0}", n.as_f64().unwrap()).into()
        }
        value => value.to_string().into(),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Video {
    vod_id: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    total_episodes: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    is_end: Option<bool>,
}

fn video(row: &Value) -> Video {
    let total = match &row["vod_total"] {
        Value::Number(n) => n.as_f64(),
        Value::String(n) => trimmed(n).parse().ok(),
        Value::Bool(true) => Some(1.0),
        _ => None,
    };
    Video {
        vod_id: js_string(&row["vod_id"]).into_owned(),
        name: js_string(&row["vod_name"]).into_owned(),
        total_episodes: total
            .filter(|n| n.fract() == 0.0 && (1.0..=100_000.0).contains(n))
            .map(|n| n as u64),
        is_end: (row["vod_isend"].as_f64() == Some(1.0) || row["vod_isend"].as_str() == Some("1"))
            .then_some(true),
    }
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Episodes {
    episodes: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    episode_labels: Option<Vec<String>>,
}

static M3U8: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"\$https?://[^"'\s]+?\.m3u8"#).unwrap());

fn extract_episodes(row: &Value) -> Episodes {
    let text = js_string(&row["vod_play_url"]);
    let mut fallback = None;
    for group in text.split("$$$") {
        let (addresses, labels): (Vec<_>, Vec<_>) = group
            .split('#')
            .filter_map(|item| {
                let mut fields = item.split('$');
                let label = fields.next()?;
                let url = fields.next()?;
                (url.starts_with("http://") || url.starts_with("https://"))
                    .then(|| (url.to_owned(), trimmed(label).to_owned()))
            })
            .unzip();
        if addresses.is_empty() {
            continue;
        }
        let m3u8 = addresses.iter().any(|url| url.contains(".m3u8"));
        let selection = Episodes {
            episodes: addresses,
            episode_labels: Some(labels),
        };
        if m3u8 {
            return selection;
        }
        if fallback.is_none() {
            fallback = Some(selection);
        }
    }
    fallback.unwrap_or_else(|| Episodes {
        episodes: M3U8
            .find_iter(&js_string(&row["vod_content"]))
            .map(|item| item.as_str()[1..].to_owned())
            .collect(),
        episode_labels: None,
    })
}

pub fn parse(mode: Mode, bytes: &[u8]) -> Result<Payload, &'static str> {
    let text = String::from_utf8_lossy(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes));
    if matches!(mode, Mode::Catalog) && std::str::from_utf8(bytes).is_err() {
        return Err("接口返回的 JSON 无效");
    }
    if matches!(mode, Mode::Html) {
        let mut seen = HashSet::new();
        let episodes = M3U8
            .find_iter(&text)
            .filter_map(|item| {
                let address = &item.as_str()[1..];
                seen.insert(address)
                    .then(|| address.split('(').next().unwrap_or(address).to_owned())
            })
            .collect();
        return Ok(Payload {
            body: Value::String(text.into_owned()),
            videos: None,
            episodes: Some(Episodes {
                episodes,
                episode_labels: None,
            }),
            catalog_episodes: None,
        });
    }
    let body: Value = serde_json::from_str(&text).map_err(|_| {
        if trimmed(&text).starts_with('<') {
            "接口返回网页"
        } else {
            "接口返回的 JSON 无效"
        }
    })?;
    let rows = body.get("list").and_then(Value::as_array);
    let videos = match mode {
        Mode::Search | Mode::Actor | Mode::Catalog => {
            rows.map(|rows| rows.iter().map(video).collect())
        }
        Mode::Detail | Mode::Html => None,
    };
    let episodes = if matches!(mode, Mode::Detail) {
        rows.and_then(|rows| rows.first()).map(extract_episodes)
    } else {
        None
    };
    let catalog_episodes = if matches!(mode, Mode::Catalog) {
        rows.map(|rows| rows.iter().take(40).map(extract_episodes).collect())
    } else {
        None
    };
    Ok(Payload {
        body,
        videos,
        episodes,
        catalog_episodes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn selects_the_first_hls_line_and_preserves_episode_order() {
        let row = json!({"vod_play_url":"page$https://example.com/id$$$ 第02集 $https://example.com/two.m3u8#invalid#第01集$https://example.com/one.m3u8#预告$ftp://invalid"});
        assert_eq!(
            serde_json::to_value(extract_episodes(&row)).unwrap(),
            json!({
                "episodes":["https://example.com/two.m3u8","https://example.com/one.m3u8"],
                "episodeLabels":["第02集","第01集"]
            })
        );
    }
}
