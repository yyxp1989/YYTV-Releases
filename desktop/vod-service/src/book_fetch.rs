use crate::{
    book_css::{self, Field, Rows},
    book_json, book_xpath,
};
use regex::Regex;
use serde::Deserialize;
use std::{collections::BTreeMap, sync::LazyLock};

pub const MAX_BODY: usize = 3 * 1024 * 1024;
const MAX_RESULT: usize = 8 * 1024 * 1024;
static HEADER_CHARSET: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)charset\s*=\s*["']?([^\s;"']+)"#).unwrap());
static PAGE_CHARSET: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)charset\s*=\s*["']?([a-z0-9_-]+)"#).unwrap());
static CHALLENGE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)<title[^>]*>\s*(?:Just a moment|Attention Required|安全验证|人机验证)|<form[^>]+id=["']challenge-form["']"#).unwrap()
});
static LOGIN_TITLE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)<title[^>]*>[^<]*(?:用户登录|会员登录)[^<]*</title>").unwrap()
});
static PASSWORD_FIELD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(?i)type=["']password["']"#).unwrap());

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum HtmlMode {
    Css,
    XPath,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub url: String,
    fields: BTreeMap<String, Field>,
    rows: Option<Rows>,
    #[serde(default)]
    image_markup: bool,
    html_mode: Option<HtmlMode>,
    json: bool,
}

pub enum Page {
    Parsed(Vec<u8>),
    Raw(Vec<u8>),
}

fn utf8(text: &str, content_type: &str) -> bool {
    let prefix_end = text.floor_char_boundary(text.len().min(1000));
    let charset = HEADER_CHARSET
        .captures(content_type)
        .or_else(|| PAGE_CHARSET.captures(&text[..prefix_end]));
    charset.is_none_or(|value| {
        let label = value[1].to_ascii_lowercase();
        matches!(
            label.as_str(),
            "utf-8"
                | "utf8"
                | "unicode-1-1-utf-8"
                | "unicode11utf8"
                | "unicode20utf8"
                | "x-unicode20utf8"
        )
    })
}

pub fn parse(plan: Plan, data: Vec<u8>, content_type: &str) -> Page {
    let text = match String::from_utf8(data) {
        Ok(text) => text,
        Err(error) => return Page::Raw(error.into_bytes()),
    };
    if !utf8(&text, content_type)
        || CHALLENGE.is_match(&text)
        || LOGIN_TITLE.is_match(&text) && PASSWORD_FIELD.is_match(&text)
    {
        return Page::Raw(text.into_bytes());
    }
    let mut text = text;
    // TextDecoder removes a UTF-8 BOM before the compatibility parsers see it.
    if text.starts_with('\u{feff}') {
        text.drain(..3);
    }
    let json = book_css::trim(&text).starts_with(['{', '[']);
    let (text, output) = if json && plan.json {
        let page = book_json::Page {
            json: text,
            fields: plan.fields,
            rows: plan.rows,
            init: String::new(),
            object_input: false,
        };
        let output = book_json::parse(&page, true);
        (page.json, output)
    } else if !json && text.contains('<') {
        let page = book_css::Page {
            html: text,
            fields: plan.fields,
            rows: plan.rows,
            init: String::new(),
            image_markup: plan.image_markup,
        };
        let output = match plan.html_mode {
            Some(HtmlMode::Css) => {
                book_css::parse(&page).and_then(|parsed| serde_json::to_vec(&parsed).ok())
            }
            Some(HtmlMode::XPath) => book_xpath::parse_complete(&page),
            None => None,
        };
        (page.html, output)
    } else {
        (text, None)
    };
    match output {
        Some(data) if data.len() <= MAX_RESULT => Page::Parsed(data),
        _ => Page::Raw(text.into_bytes()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn plan(row_rule: &str, field_rule: &str) -> Plan {
        serde_json::from_value(json!({
            "url": "https://reading.example/catalog",
            "htmlMode": "css",
            "json": true,
            "fields": {},
            "rows": { "rule": row_rule, "limit": 30, "fields": { "url": { "rule": field_rule } } }
        }))
        .unwrap()
    }

    #[test]
    fn returns_only_complete_rows_with_relative_links_in_document_order() {
        let html = b"<li><a href='b'>B</a></li><li><a href='a'>A</a></li>".to_vec();
        let Page::Parsed(data) = parse(plan("li", "a@href"), html, "text/html") else {
            panic!("standard HTML should be parsed");
        };
        let value: Value = serde_json::from_slice(&data).unwrap();
        assert_eq!(value["rows"], json!([{ "url": "b" }, { "url": "a" }]));
    }

    #[test]
    fn returns_lazy_comic_links_without_sending_chapter_markup() {
        let plan = serde_json::from_value(json!({
            "url": "https://reading.example/chapter",
            "htmlMode": "xpath",
            "json": true,
            "imageMarkup": true,
            "fields": { "content": { "rule": "#chapter@html" }, "nextContentUrl": { "rule": "//a/@href" } }
        })).unwrap();
        let html = br#"<div id="chapter"><img src="placeholder.png" data-lazy-src="a.png"><img src="b.png"></div><a href="next">Continue</a>"#;
        let Page::Parsed(data) = parse(plan, html.to_vec(), "text/html") else {
            panic!("chapter should be parsed")
        };
        let value: Value = serde_json::from_slice(&data).unwrap();
        assert_eq!(value["imageUrls"], json!(["a.png", "b.png"]));
        assert_eq!(value["fields"], json!({"nextContentUrl":"next"}));
    }

    #[test]
    fn keeps_the_already_fetched_bytes_for_incomplete_plans_and_unhandled_responses() {
        let cases: [(&str, &str, &str, &[u8]); 4] = [
            (
                "$.items",
                "@get:{stored}",
                "application/json",
                br#"{"items":[{"url":"a"}]}"#,
            ),
            (
                "li",
                "a@href",
                "text/html; charset=gbk",
                b"<li>\xd6\xd0</li>",
            ),
            (
                "li",
                "a@href",
                "text/html",
                b"<title>Just a moment</title><li>Continue</li>",
            ),
            (
                "li",
                "a@href",
                "text/html",
                b"<meta charset=windows-1252><li>Title</li>",
            ),
        ];
        for (list, field, content_type, bytes) in cases {
            let Page::Raw(returned) = parse(plan(list, field), bytes.to_vec(), content_type) else {
                panic!("response should use the compatibility parser");
            };
            assert_eq!(returned, bytes);
        }
    }
}
