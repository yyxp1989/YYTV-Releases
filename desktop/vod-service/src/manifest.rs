use regex::{Captures, Regex};
use std::{fmt::Write, sync::LazyLock};
use url::Url;

static URI: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"URI="([^"]+)""#).unwrap());

fn proxied(s: &str) -> bool {
    s.starts_with("/api/proxy") || s.starts_with("/api/live/stream")
}

fn proxy(uri: &str, base: &Url, prefix: &str) -> String {
    let resolved = base.join(uri).ok();
    let address = resolved.as_ref().map_or(uri, Url::as_str);
    let mut output = prefix.to_owned();
    for byte in address.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            output.push(char::from(byte));
        } else {
            let _ = write!(output, "%{byte:02X}");
        }
    }
    output
}

pub fn rewrite(text: &str, base: &Url, live: bool) -> String {
    let prefix = if live {
        "/api/live/stream?url="
    } else {
        "/api/proxy?url="
    };
    let mut output = String::with_capacity(text.len());
    for (index, line) in text.split('\n').enumerate() {
        if index != 0 {
            output.push('\n');
        }
        if line.starts_with("#EXT-X-KEY") || line.starts_with("#EXT-X-MAP") {
            let line = URI.replace_all(line, |item: &Captures| {
                if proxied(&item[1]) {
                    item[0].to_owned()
                } else {
                    format!("URI=\"{}\"", proxy(&item[1], base, prefix))
                }
            });
            output.push_str(&line);
        } else if line.starts_with('#') || line.trim().is_empty() || proxied(line) {
            output.push_str(line);
        } else {
            output.push_str(&proxy(line, base, prefix));
        }
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_relative_urls_and_preserves_existing_proxy_paths() {
        let root = Url::parse("https://cdn.example/current/level.m3u8").unwrap();
        assert_eq!(rewrite("#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"../secret?k=1\"\nchunk.ts\n/api/proxy?url=current\n", &root, true),
            "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"/api/live/stream?url=https%3A%2F%2Fcdn.example%2Fsecret%3Fk%3D1\"\n/api/live/stream?url=https%3A%2F%2Fcdn.example%2Fcurrent%2Fchunk.ts\n/api/proxy?url=current\n");
    }
}
