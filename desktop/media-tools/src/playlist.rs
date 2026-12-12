use regex::Regex;
use serde::Serialize;
use std::{
    collections::BTreeMap,
    io::{self, BufRead, Read, Write},
};

const MAX_FEED_BYTES: u64 = 64 * 1024 * 1024;
const MAX_LINE_BYTES: u64 = 1024 * 1024;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Context {
    attrs: BTreeMap<String, String>,
    title: String,
    ext_group: String,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Row {
    Name {
        name: String,
    },
    Channel {
        url: String,
        context: Option<Context>,
    },
}

fn trim(text: &str) -> &str {
    text.trim_matches(|ch| matches!(ch, '\t'..='\r' | ' ' | '\u{00a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' | '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}'))
}

fn has_prefix(line: &str, prefix: &str) -> bool {
    line.get(..prefix.len())
        .is_some_and(|start| start.eq_ignore_ascii_case(prefix))
}

pub fn parse(input: impl BufRead, output: impl Write) -> io::Result<()> {
    let attrs = Regex::new(r#"([a-zA-Z0-9_-]+)="([^"]*)""#).expect("valid attribute regex");
    let mut input = input.take(MAX_FEED_BYTES + 1);
    let mut output = io::BufWriter::new(output);
    let mut line = Vec::new();
    let mut rows: Vec<Row> = Vec::with_capacity(128);
    let mut context: Option<Context> = None;
    let mut named = false;
    let mut first_line = true;
    loop {
        line.clear();
        let read = (&mut input)
            .take(MAX_LINE_BYTES + 1)
            .read_until(b'\n', &mut line)?;
        if read == 0 {
            break;
        }
        if input.limit() == 0 || read as u64 > MAX_LINE_BYTES {
            return Err(io::Error::other("直播订阅超过大小限制"));
        }
        let raw = String::from_utf8_lossy(&line);
        let raw = if first_line {
            raw.strip_prefix('\u{feff}').unwrap_or(&raw)
        } else {
            &raw
        };
        first_line = false;
        let raw = raw.trim_end_matches(['\r', '\n']);
        if !named {
            if let Some(name) = raw
                .strip_prefix("#PLAYLIST:")
                .filter(|name| !name.is_empty())
            {
                named = true;
                rows.push(Row::Name {
                    name: trim(name).to_owned(),
                });
            }
        }
        let line = trim(raw);
        if line.is_empty() {
            continue;
        }
        if has_prefix(line, "#EXTINF") {
            let attributes = attrs
                .captures_iter(line)
                .map(|item| (item[1].to_ascii_lowercase(), trim(&item[2]).to_owned()))
                .collect();
            let stripped = attrs.replace_all(line, "");
            let rest = trim(&stripped["#EXTINF".len()..]);
            let stripped = rest.strip_prefix(':').map(trim).unwrap_or(&stripped);
            let title = trim(
                stripped
                    .split_once(',')
                    .map_or(stripped, |(_, after)| after),
            )
            .trim_matches('"')
            .to_owned();
            context = Some(Context {
                attrs: attributes,
                title,
                ext_group: String::new(),
            });
        } else if has_prefix(line, "#EXTGRP:") {
            let group = trim(&line["#EXTGRP:".len()..]);
            if let Some(current) = context.as_mut() {
                if !group.is_empty()
                    && current
                        .attrs
                        .get("group-title")
                        .is_none_or(String::is_empty)
                {
                    current.ext_group = group.to_owned();
                }
            }
        } else if !line.starts_with('#') {
            rows.push(Row::Channel {
                url: line.to_owned(),
                context: context.take(),
            });
        }
        if rows.len() >= 128 {
            serde_json::to_writer(&mut output, &rows)?;
            output.write_all(b"\n")?;
            rows.clear();
        }
    }
    if !rows.is_empty() {
        serde_json::to_writer(&mut output, &rows)?;
        output.write_all(b"\n")?;
    }
    output.flush()
}
