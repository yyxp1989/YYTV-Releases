mod bounded_xml;

use bounded_xml::{BoundedXml, OMITTED_FIELD};
use chrono::NaiveDate;
use flate2::bufread::MultiGzDecoder;
use quick_xml::{
    events::{BytesStart, Event},
    Reader, Writer,
};
use serde::Serialize;
use std::io::{self, BufReader, BufWriter, Cursor, Read, Write};

const BUFFER_BYTES: usize = 64 * 1024;
const MAX_XML_BYTES: u64 = 512 * 1024 * 1024;
const MAX_FIELD_BYTES: usize = 256 * 1024;

fn number(text: &str) -> Option<i64> {
    if text.is_empty() || !text.bytes().all(|digit| digit.is_ascii_digit()) {
        return None;
    }
    text.parse().ok()
}

fn parse_time(value: &str) -> Option<i64> {
    let value = value.trim();
    let mut offset = 0;
    let mut stamp = value.strip_suffix('Z').unwrap_or(value);
    if value.len() > 5 && stamp == value {
        let mark = value.len() - 5;
        let sign = value.as_bytes()[mark];
        if matches!(sign, b'+' | b'-') {
            let zone = &value[mark + 1..];
            if !zone.is_ascii() {
                return None;
            }
            offset = (number(&zone[..2])? * 60 + number(&zone[2..])?) * 60_000;
            if sign == b'-' {
                offset = -offset;
            }
            stamp = value[..mark].trim_end();
        }
    }
    let (date, millis) = match stamp.split_once('.') {
        Some((date, fraction)) if (1..=3).contains(&fraction.len()) => (
            date,
            number(fraction)? * 10_i64.pow(3 - fraction.len() as u32),
        ),
        Some(_) => return None,
        None => (stamp, 0),
    };
    if !matches!(date.len(), 8 | 10 | 12 | 14) || !date.is_ascii() {
        return None;
    }
    let year = number(&date[..4])?;
    let month = number(&date[4..6])? - 1;
    let day = number(&date[6..8])? - 1;
    let part = |from| {
        if from < date.len() {
            number(&date[from..from + 2])
        } else {
            Some(0)
        }
    };
    // Normalize components as Date.UTC has always done in the JS parser.
    let year = if year <= 99 { year + 1900 } else { year };
    let first = NaiveDate::from_ymd_opt(
        (year + month.div_euclid(12)) as i32,
        (month.rem_euclid(12) + 1) as u32,
        1,
    )?;
    let start = first.and_hms_opt(0, 0, 0)?.and_utc().timestamp_millis();
    Some(
        start + ((day * 24 + part(8)?) * 3600 + part(10)? * 60 + part(12)?) * 1000 + millis
            - offset,
    )
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Programme {
    channel_id: String,
    start: i64,
    stop: i64,
    title: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    desc: Option<String>,
}

impl Programme {
    fn from_tag(tag: &BytesStart<'_>, now: i64, end: i64) -> Option<Self> {
        let (mut channel, mut start, mut stop) = (None, None, None);
        for attribute in tag.attributes().with_checks(false).flatten() {
            let key = attribute.key.as_ref();
            if key.eq_ignore_ascii_case("channel") {
                channel = Some(attribute.value);
            } else if key.eq_ignore_ascii_case("start") {
                start = parse_time(&attribute.value);
            } else if key.eq_ignore_ascii_case("stop") {
                stop = parse_time(&attribute.value);
            }
        }
        let (start, stop) = (start?, stop?);
        if stop <= now || start >= end {
            return None;
        }
        let channel_id = channel?.into_owned();
        if channel_id.trim().is_empty() {
            return None;
        }
        Some(Self {
            channel_id,
            start,
            stop,
            title: None,
            desc: None,
        })
    }
}

struct Capture {
    depth: usize,
    title: bool,
    raw: Option<Writer<FieldBytes>>,
}

#[derive(Default)]
struct FieldBytes(Vec<u8>);

impl Write for FieldBytes {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if bytes.len() > MAX_FIELD_BYTES - self.0.len() {
            return Err(invalid("节目详情字段超出大小限制"));
        }
        self.0.extend_from_slice(bytes);
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn invalid(message: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}

fn programmes(
    mut input: impl Read,
    mut output: impl Write,
    now: i64,
    window: i64,
) -> io::Result<()> {
    let mut prefix = [0u8; 2];
    let mut count = 0;
    while count < prefix.len() {
        let read = input.read(&mut prefix[count..])?;
        if read == 0 {
            break;
        }
        count += read;
    }
    let input = BufReader::with_capacity(BUFFER_BYTES, Cursor::new(&prefix[..count]).chain(input));
    let decoded: Box<dyn Read> = if prefix == [0x1f, 0x8b] {
        Box::new(MultiGzDecoder::new(input))
    } else {
        Box::new(input)
    };
    let mut bounded = decoded.take(MAX_XML_BYTES + 1);
    let input = BufReader::with_capacity(BUFFER_BYTES, &mut bounded);
    let mut xml = Reader::from_reader(BoundedXml::new(input, MAX_FIELD_BYTES + 16));
    // Real programme descriptions sometimes carry a literal ampersand.
    xml.config_mut().allow_dangling_amp = true;
    let mut event_buffer = Vec::new();
    let mut depth = 0;
    let mut active: Option<(usize, Programme)> = None;
    let mut capture: Option<Capture> = None;
    loop {
        let event = xml
            .read_event_into(&mut event_buffer)
            .map_err(io::Error::other)?;
        if matches!(event, Event::Eof) {
            break;
        }
        if let Event::Start(tag) = &event {
            depth += 1;
            if active.is_none() && tag.name().as_ref() == "programme" {
                active = Programme::from_tag(tag, now, now + window).map(|p| (depth, p));
            }
        }
        if let Some((level, programme)) = &mut active {
            if depth > *level {
                if let Some(field) = &mut capture {
                    if matches!(event, Event::End(_)) && depth == field.depth {
                        let field = capture.take().unwrap();
                        if let Some(raw) = field.raw {
                            let text =
                                String::from_utf8(raw.into_inner().0).map_err(io::Error::other)?;
                            if field.title {
                                programme.title = Some(text);
                            } else {
                                programme.desc = Some(text);
                            }
                        }
                    } else if matches!(&event, Event::PI(tag) if tag.target().as_bytes() == OMITTED_FIELD)
                        || field
                            .raw
                            .as_mut()
                            .is_some_and(|raw| raw.write_event(event.borrow()).is_err())
                    {
                        field.raw = None;
                    }
                } else if let Event::Start(tag) = &event {
                    let name = tag.name();
                    let title =
                        name.as_ref().eq_ignore_ascii_case("title") && programme.title.is_none();
                    let desc =
                        name.as_ref().eq_ignore_ascii_case("desc") && programme.desc.is_none();
                    if title || desc {
                        capture = Some(Capture {
                            depth,
                            title,
                            raw: Some(Writer::new(FieldBytes::default())),
                        });
                    }
                }
            } else if matches!(event, Event::End(_)) {
                let (_, programme) = active.take().unwrap();
                if programme.title.is_some() {
                    serde_json::to_writer(&mut output, &programme)?;
                    output.write_all(b"\n")?;
                }
            }
        }
        if matches!(event, Event::End(_)) {
            depth = depth.saturating_sub(1);
        }
        event_buffer.clear();
    }
    if bounded.limit() == 0 {
        return Err(invalid("节目单解压后超出大小限制"));
    }
    if depth > 0 {
        return Err(invalid("节目单 XML 不完整"));
    }
    output.flush()
}

fn run() -> io::Result<()> {
    let mut args = std::env::args().skip(1);
    let now = args
        .next()
        .and_then(|value| value.parse::<i64>().ok())
        .ok_or_else(|| invalid("时间参数无效"))?;
    let window = args
        .next()
        .and_then(|value| value.parse::<i64>().ok())
        .filter(|&value| value > 0)
        .ok_or_else(|| invalid("时间窗参数无效"))?;
    if now.checked_add(window).is_none() {
        return Err(invalid("时间窗参数无效"));
    }
    programmes(
        io::stdin().lock(),
        BufWriter::with_capacity(BUFFER_BYTES, io::stdout().lock()),
        now,
        window,
    )
}

fn main() {
    if let Err(error) = run() {
        eprintln!("{error}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{write::GzEncoder, Compression};

    #[test]
    fn parses_gzip_and_preserves_fields_for_the_shared_xml_decoder() -> io::Result<()> {
        let xml = br#"<tv><programme START="20240601200000 +0800" stop="20240601210000 +0800" channel="c&amp;1">
            <title lang="en"><![CDATA[A &amp; B]]></title><title>second title</title><desc>About &#x41; & B</desc>
            </programme><programme start="20240601113000Z" stop="20240601120000Z" channel="c2"><title>ended</title></programme></tv>"#;
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(xml)?;
        let gzip = encoder.finish()?;
        let now = parse_time("20240601120000Z").unwrap();
        let mut result = Vec::new();
        programmes(&gzip[..], &mut result, now, 3_600_000)?;
        let record: serde_json::Value = serde_json::from_slice(&result)?;
        assert_eq!(record["channelId"], "c&amp;1");
        assert_eq!(record["title"], "<![CDATA[A &amp; B]]>");
        assert_eq!(record["desc"], "About &#x41; & B");
        assert_eq!(record["start"], now);
        assert_eq!(record["stop"], now + 3_600_000);
        assert!(programmes(&gzip[..gzip.len() - 4], io::sink(), now, 3_600_000).is_err());
        Ok(())
    }

    #[test]
    fn skips_oversized_text_and_cdata_and_keeps_later_programmes() -> io::Result<()> {
        let first = r#"<tv><programme start="20240601120000Z" stop="20240601130000Z" channel="first"><title>First</title><desc><![CDATA["#;
        let second = r#"]]]></desc></programme><programme channel="invalid" start="20240601120000Z" stop="20240601130000Z"><title>"#;
        let third = r#"</title></programme><programme channel="next" start="20240601130000Z" stop="20240601140000Z"><title>Next</title><desc>Still works</desc></programme></tv>"#;
        let oversized = vec![b'x'; MAX_FIELD_BYTES * 3];
        let mut gzip = GzEncoder::new(Vec::new(), Compression::default());
        for chunk in [
            first.as_bytes(),
            &oversized,
            second.as_bytes(),
            &oversized,
            third.as_bytes(),
        ] {
            gzip.write_all(chunk)?;
        }
        let archive = gzip.finish()?;
        let now = parse_time("20240601120000Z").unwrap();
        let mut result = Vec::new();
        programmes(archive.as_slice(), &mut result, now, 7_200_000)?;
        let records: Vec<serde_json::Value> = serde_json::Deserializer::from_slice(&result)
            .into_iter()
            .collect::<Result<_, _>>()?;
        assert_eq!(records.len(), 2);
        assert_eq!(records[0]["title"], "First");
        assert!(records[0].get("desc").is_none());
        assert_eq!(records[1]["channelId"], "next");
        assert_eq!(records[1]["desc"], "Still works");
        Ok(())
    }

    #[test]
    fn keeps_existing_zone_fraction_and_calendar_rules() {
        let noon = parse_time("20240601120000").unwrap();
        assert_eq!(parse_time("20240601070000 -0500"), Some(noon));
        assert_eq!(parse_time("20240601200000.5+0800"), Some(noon + 500));
        assert_eq!(parse_time("20240601"), Some(noon - 43_200_000));
        assert_eq!(parse_time("20241301120000"), parse_time("20250101120000"));
        assert_eq!(parse_time("00990601120000"), parse_time("19990601120000"));
        assert!(parse_time("20240601120000.5invalid").is_none());
    }
}
