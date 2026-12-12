use crate::{media_inspect, network};
use aes::{
    cipher::{Block, BlockDecrypt, KeyInit},
    Aes128,
};
use reqwest::{
    header::{
        HeaderMap, HeaderValue, ACCEPT, CONTENT_LENGTH, CONTENT_RANGE, CONTENT_TYPE, RANGE, REFERER,
    },
    Client, Method, Response,
};
use serde::{Deserialize, Serialize};
use std::{
    future::Future,
    pin::Pin,
    time::{Duration, Instant},
};
use url::Url;

const PREFIX: usize = 96 * 1024;
type Result<T> = std::result::Result<T, String>;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    url: String,
    #[serde(default)]
    duration: bool,
    #[serde(default)]
    fallback: bool,
    referer: Option<String>,
    #[serde(default)]
    quality: bool,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Reply {
    playable: bool,
    latency_ms: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    height: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duration: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bandwidth: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    kbps: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

struct Session<'a> {
    client: &'a Client,
    headers: HeaderMap,
    started: Instant,
    duration: bool,
    quality: bool,
}

async fn prefix(mut response: Response, limit: usize) -> Result<Vec<u8>> {
    let mut data = Vec::with_capacity(limit.min(8192));
    while data.len() < limit {
        let Some(chunk) = response.chunk().await.map_err(|_| "媒体响应中断")? else {
            break;
        };
        data.extend_from_slice(&chunk[..chunk.len().min(limit - data.len())]);
    }
    Ok(data)
}

fn height(data: &[u8], mp4: bool) -> Option<u32> {
    media_inspect::dimensions(data, if mp4 { "mp4" } else { "ts" }).map(|size| size.height)
}
fn is_mp4(data: &[u8]) -> bool {
    data.len() >= 12 && matches!(data.get(4..8), Some(b"ftyp" | b"styp" | b"moof" | b"moov"))
}
fn u32at(data: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_be_bytes(
        data.get(offset..offset.checked_add(4)?)?.try_into().ok()?,
    ))
}
fn u64at(data: &[u8], offset: usize) -> Option<u64> {
    Some(u64::from_be_bytes(
        data.get(offset..offset.checked_add(8)?)?.try_into().ok()?,
    ))
}
fn movie_duration(data: &[u8]) -> Option<f64> {
    for (offset, kind) in data.windows(4).enumerate().skip(4) {
        if kind != b"moov" {
            continue;
        }
        let start = offset - 4;
        let size = u32at(data, start)? as usize;
        if !(16..=128 * 1024 * 1024).contains(&size) {
            continue;
        }
        let end = (start + size).min(data.len());
        let mut pos = start + 8;
        while pos + 8 <= end {
            let length = u32at(data, pos)? as usize;
            if length < 8 || pos + length > end {
                break;
            }
            if &data[pos + 4..pos + 8] == b"mvhd" {
                let atom = &data[pos..pos + length];
                let (scale, ticks) = match atom.get(8)? {
                    0 => (u32at(atom, 20)?, u32at(atom, 24)? as u64),
                    1 => (u32at(atom, 28)?, u64at(atom, 32)?),
                    _ => return None,
                };
                let duration = (ticks as f64) / f64::from(scale);
                return (duration > 0.0 && duration < 604800.0).then_some(duration);
            }
            pos += length;
        }
    }
    None
}

fn media_end(data: &[u8]) -> Option<u64> {
    let mut pos = 0usize;
    while pos + 8 <= data.len() {
        let size = match u32at(data, pos)? {
            1 => u64at(data, pos + 8)?,
            size => u64::from(size),
        };
        if size < 8 {
            return None;
        }
        let end = (pos as u64).checked_add(size)?;
        if end >= data.len() as u64 {
            return (&data[pos + 4..pos + 8] == b"mdat").then_some(end);
        }
        pos = end as usize;
    }
    None
}

fn attribute<'a>(value: &'a str, target: &str) -> Option<&'a str> {
    let mut quoted = false;
    for part in value.split_inclusive(|c| {
        if c == '"' {
            quoted = !quoted;
        }
        c == ',' && !quoted
    }) {
        let Some((name, value)) = part.trim_end_matches(',').split_once('=') else {
            continue;
        };
        if name.trim().eq_ignore_ascii_case(target) {
            return Some(value.trim().trim_matches('"'));
        }
    }
    None
}
fn guess_height(bps: u64) -> u32 {
    [
        (20_000_000, 4320),
        (10_000_000, 2160),
        (5_000_000, 1080),
        (3_000_000, 720),
        (1_500_000, 540),
        (800_000, 480),
        (400_000, 360),
    ]
    .into_iter()
    .find_map(|(min, h)| (bps >= min).then_some(h))
    .unwrap_or(240)
}
#[derive(Clone)]
struct Variant {
    url: Url,
    bandwidth: u64,
    height: u32,
}
fn variants(text: &str, base: &Url) -> Vec<Variant> {
    let mut rows: Vec<Variant> = Vec::new();
    let mut pending = None;
    for line in text.lines().map(str::trim) {
        if let Some(values) = line.strip_prefix("#EXT-X-STREAM-INF:") {
            let bandwidth = attribute(values, "BANDWIDTH")
                .and_then(|v| v.parse().ok())
                .unwrap_or_default();
            let height = attribute(values, "RESOLUTION")
                .and_then(|v| v.split_once(['x', 'X']))
                .and_then(|(w, h)| Some(w.parse::<u32>().ok()?.min(h.parse().ok()?)))
                .unwrap_or_else(|| guess_height(bandwidth));
            pending = Some((bandwidth, height));
        } else if !line.is_empty() && !line.starts_with('#') {
            if let (Some((bandwidth, height)), Ok(url)) = (pending.take(), base.join(line)) {
                if let Some(row) = rows.iter_mut().find(|row| row.url == url) {
                    if bandwidth > row.bandwidth {
                        *row = Variant {
                            url,
                            bandwidth,
                            height,
                        };
                    }
                } else {
                    rows.push(Variant {
                        url,
                        bandwidth,
                        height,
                    });
                }
            }
        }
    }
    rows.sort_by(|a, b| b.bandwidth.cmp(&a.bandwidth));
    rows
}

struct Media<'a> {
    segment: &'a str,
    init: Option<&'a str>,
    key: Option<&'a str>,
    iv: [u8; 16],
    first_duration: f64,
    duration: Option<f64>,
}
fn media(text: &str) -> Result<Media<'_>> {
    let mut init = None;
    let mut encryption = None;
    let mut sequence = 0u128;
    let mut first_duration = None;
    let mut duration = 0.0;
    let mut segment = None;
    for line in text.lines().map(str::trim) {
        if let Some(value) = line.strip_prefix("#EXTINF:") {
            let seconds = value
                .split(',')
                .next()
                .and_then(|v| v.parse::<f64>().ok())
                .filter(|v| v.is_finite() && *v >= 0.0)
                .unwrap_or(0.0);
            first_duration.get_or_insert(seconds);
            duration += seconds;
        } else if segment.is_none() {
            if let Some(value) = line.strip_prefix("#EXT-X-MAP:") {
                init = attribute(value, "URI");
            } else if let Some(value) = line.strip_prefix("#EXT-X-KEY:") {
                encryption = Some(value);
            } else if let Some(value) = line.strip_prefix("#EXT-X-MEDIA-SEQUENCE:") {
                sequence = value.parse().unwrap_or_default();
            } else if !line.starts_with('#') && !line.is_empty() {
                segment = Some(line);
            }
        }
    }
    let segment = segment.ok_or("播放列表没有视频分片")?;
    let mut iv = sequence.to_be_bytes();
    let key = match encryption
        .and_then(|values| attribute(values, "METHOD").map(|method| (method, values)))
    {
        None | Some(("NONE", _)) => None,
        Some(("AES-128", values)) => {
            if let Some(value) = attribute(values, "IV") {
                let value = value
                    .strip_prefix("0x")
                    .or_else(|| value.strip_prefix("0X"))
                    .unwrap_or(value);
                if value.len() > 32 || value.is_empty() {
                    return Err("视频密钥无效".into());
                }
                iv = u128::from_str_radix(value, 16)
                    .map_err(|_| "视频密钥无效")?
                    .to_be_bytes();
            }
            Some(attribute(values, "URI").ok_or("不支持的加密视频")?)
        }
        _ => return Err("不支持的加密视频".into()),
    };
    Ok(Media {
        segment,
        init,
        key,
        iv,
        first_duration: first_duration.unwrap_or_default(),
        duration: text.contains("#EXT-X-ENDLIST").then_some(duration),
    })
}

fn decrypt_prefix(input: &mut Vec<u8>, key: &[u8], mut iv: [u8; 16]) -> Result<()> {
    let cipher = Aes128::new_from_slice(key).map_err(|_| "视频密钥无效")?;
    input.truncate(input.len() / 16 * 16);
    for block in input.chunks_exact_mut(16) {
        let mut value = Block::<Aes128>::clone_from_slice(block);
        let next: [u8; 16] = block.try_into().unwrap();
        cipher.decrypt_block(&mut value);
        for (i, output) in block.iter_mut().enumerate() {
            *output = value[i] ^ iv[i];
        }
        iv = next;
    }
    Ok(())
}

impl Session<'_> {
    async fn request(&self, url: &Url, range: Option<&str>) -> Result<(Response, Url)> {
        let mut headers = self.headers.clone();
        if let Some(range) = range {
            headers.insert(RANGE, HeaderValue::from_str(range).unwrap());
        }
        let (response, base) = tokio::time::timeout(
            Duration::from_secs(6),
            network::open(self.client, url.as_str(), Method::GET, headers, None, false),
        )
        .await
        .map_err(|_| "媒体请求超时")??;
        Ok((response, base))
    }

    async fn sample(&self, base: &Url, url: &str, size: usize) -> Result<Vec<u8>> {
        let target = base.join(url).map_err(|_| "媒体地址无效")?;
        let (response, _) = self
            .request(&target, Some(&format!("bytes=0-{}", size - 1)))
            .await?;
        if !response.status().is_success() {
            return Err(format!("HTTP {}", response.status().as_u16()));
        }
        prefix(response, size).await
    }

    fn inspect<'a>(
        &'a self,
        url: Url,
        depth: usize,
        variant: Option<Variant>,
        fallback: bool,
    ) -> Pin<Box<dyn Future<Output = Result<Reply>> + Send + 'a>> {
        Box::pin(async move {
            if depth >= 5 {
                return Err("播放列表嵌套过深".into());
            }
            let (response, base) = self.request(&url, None).await?;
            if !response.status().is_success() {
                return Err(format!("HTTP {}", response.status().as_u16()));
            }
            let raw = prefix(response, if self.quality { PREFIX } else { 256 * 1024 }).await?;
            if is_mp4(&raw) {
                let mut duration = movie_duration(&raw);
                let mut pixels = height(&raw, true);
                if self.duration && duration.is_none() {
                    let offset = media_end(&raw);
                    let range = offset
                        .and_then(|start| {
                            start
                                .checked_add(262143)
                                .map(|end| format!("bytes={start}-{end}"))
                        })
                        .unwrap_or_else(|| "bytes=-1048576".into());
                    let (tail, _) = self.request(&base, Some(&range)).await?;
                    if tail.status() == 206 {
                        let data = prefix(
                            tail,
                            if offset.is_some() {
                                256 * 1024
                            } else {
                                1024 * 1024
                            },
                        )
                        .await?;
                        duration = movie_duration(&data);
                        pixels = height(&data, true).or(pixels);
                    }
                }
                return Ok(Reply {
                    playable: true,
                    height: pixels,
                    duration,
                    kbps: Some(rate(raw.len(), self.started)),
                    ..Reply::default()
                });
            }
            let text = String::from_utf8_lossy(&raw);
            let text = text.trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
            if !text.starts_with("#EXTM3U") {
                return Err("播放地址未返回有效 HLS 视频".into());
            }
            if text.contains("#EXT-X-STREAM-INF") {
                let options = variants(text, &base);
                if self.quality {
                    return Ok(Reply {
                        playable: true,
                        height: options.iter().map(|v| v.height).max(),
                        ..Reply::default()
                    });
                }
                let primary = options.first().ok_or("没有可播放的清晰度档位")?.clone();
                if let Some(next) = options.get(1).filter(|_| fallback) {
                    match tokio::time::timeout(
                        Duration::from_millis(2800),
                        self.inspect(primary.url.clone(), depth + 1, Some(primary), false),
                    )
                    .await
                    {
                        Ok(Ok(reply)) => return Ok(reply),
                        Ok(Err(error)) if error == "HTTP 429" => return Err(error),
                        _ => {
                            return self
                                .inspect(next.url.clone(), depth + 1, Some(next.clone()), false)
                                .await
                        }
                    }
                }
                return self
                    .inspect(primary.url.clone(), depth + 1, Some(primary), fallback)
                    .await;
            }
            let initial_height = variant.as_ref().map(|v| v.height);
            let bandwidth = variant.and_then(|v| (v.bandwidth > 0).then_some(v.bandwidth));
            let result = self.inspect_segment(&base, text, initial_height, bandwidth);
            if self.quality {
                return Ok(tokio::time::timeout(Duration::from_secs(4), result)
                    .await
                    .ok()
                    .and_then(Result::ok)
                    .unwrap_or(Reply {
                        playable: true,
                        ..Reply::default()
                    }));
            }
            result.await
        })
    }

    async fn inspect_segment(
        &self,
        base: &Url,
        text: &str,
        pixels: Option<u32>,
        bandwidth: Option<u64>,
    ) -> Result<Reply> {
        let info = media(text)?;
        let pixels = match info.init {
            Some(uri) => {
                let init = self.sample(base, uri, 65536);
                if self.quality {
                    if let Ok(Ok(bytes)) =
                        tokio::time::timeout(Duration::from_millis(1400), init).await
                    {
                        if let Some(height) = height(&bytes, true) {
                            return Ok(Reply {
                                playable: true,
                                height: Some(height),
                                ..Reply::default()
                            });
                        }
                    }
                    pixels
                } else {
                    height(&init.await?, true).or(pixels)
                }
            }
            None => pixels,
        };
        let key = match info.key {
            Some(uri) => Some(self.sample(base, uri, 16).await?),
            None => None,
        };
        let start = Instant::now();
        let url = base.join(info.segment).map_err(|_| "媒体地址无效")?;
        let (response, _) = self.request(&url, Some("bytes=0-98303")).await?;
        if !response.status().is_success() {
            return Err(format!("HTTP {}", response.status().as_u16()));
        }
        let headers = response.headers();
        let html = headers
            .get(CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .is_some_and(|v| v.to_ascii_lowercase().contains("text/html"));
        let size = headers
            .get(CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.rsplit_once('/').map(|(_, n)| n))
            .or_else(|| {
                (response.status() == 200)
                    .then(|| headers.get(CONTENT_LENGTH)?.to_str().ok())
                    .flatten()
            })
            .and_then(|v| v.parse::<u64>().ok());
        let mut bytes = prefix(response, PREFIX).await?;
        let kbps = rate(bytes.len(), start);
        if bytes.len() < 188 || html {
            return Err("视频分片无效".into());
        }
        if let Some(key) = key {
            decrypt_prefix(&mut bytes, &key, info.iv)?;
        }
        let mp4 = is_mp4(&bytes);
        let ts = bytes
            .iter()
            .position(|&b| b == 0x47)
            .is_some_and(|pos| bytes.get(pos + 188) == Some(&0x47));
        let audio = bytes[0] == 0xff && bytes[1] & 0xf0 == 0xf0;
        if !mp4 && !ts && !audio {
            return Err("分片不是可识别的视频数据".into());
        }
        let bandwidth = bandwidth.or_else(|| {
            size.filter(|&n| n > 0 && info.first_duration > 0.0)
                .map(|n| (n as f64 * 8.0 / info.first_duration) as u64)
        });
        Ok(Reply {
            playable: true,
            height: height(&bytes, mp4).or(pixels),
            duration: info.duration,
            bandwidth,
            kbps: Some(kbps),
            ..Reply::default()
        })
    }
}
fn rate(bytes: usize, start: Instant) -> f64 {
    (bytes as f64 * 8.0) / (start.elapsed().as_secs_f64() * 1000.0).max(1.0)
}

pub async fn probe(client: &Client, probe: Probe) -> Reply {
    let started = Instant::now();
    let mut headers = HeaderMap::new();
    headers.insert(ACCEPT, HeaderValue::from_static("*/*"));
    if let Some(referer) = probe.referer.and_then(|s| HeaderValue::from_str(&s).ok()) {
        headers.insert(REFERER, referer);
    }
    let session = Session {
        client,
        headers,
        started,
        duration: probe.duration,
        quality: probe.quality,
    };
    let result = match Url::parse(&probe.url) {
        Ok(url) => tokio::time::timeout(
            Duration::from_millis(if probe.quality { 10000 } else { 6500 }),
            session.inspect(url, 0, None, probe.fallback),
        )
        .await
        .unwrap_or_else(|_| Err("媒体请求超时".into())),
        Err(_) => Err("媒体地址无效".into()),
    };
    let mut reply = result.unwrap_or_else(|error| Reply {
        error: Some(error),
        ..Reply::default()
    });
    reply.latency_ms = started.elapsed().as_secs_f64() * 1000.0;
    reply
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::Full;
    use hyper::{server::conn::http1, service::service_fn};
    use hyper_util::rt::TokioIo;

    #[tokio::test]
    async fn uses_the_media_sample_when_only_the_quality_probe_loses_the_init_segment() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            loop {
                let (socket, _) = listener.accept().await.unwrap();
                tokio::spawn(async move {
                    let service = service_fn(
                        |req: hyper::Request<hyper::body::Incoming>| async move {
                            let (status, bytes) = match req.uri().path() {
                            "/index.m3u8" => (200, bytes::Bytes::from_static(
                                b"#EXTM3U\n#EXT-X-MAP:URI=\"missing.mp4\"\n#EXTINF:2,\nfirst.mp4\n#EXT-X-ENDLIST\n",
                            )),
                            "/first.mp4" => {
                                let mut fragment = vec![0; 192];
                                fragment[..4].copy_from_slice(&192_u32.to_be_bytes());
                                fragment[4..8].copy_from_slice(b"moov");
                                fragment[8..12].copy_from_slice(&184_u32.to_be_bytes());
                                fragment[12..16].copy_from_slice(b"avc1");
                                fragment[40..42].copy_from_slice(&1280_u16.to_be_bytes());
                                fragment[42..44].copy_from_slice(&720_u16.to_be_bytes());
                                (200, bytes::Bytes::from(fragment))
                            }
                            _ => (404, bytes::Bytes::new()),
                        };
                            Ok::<_, std::convert::Infallible>(
                                hyper::Response::builder()
                                    .status(status)
                                    .body(Full::new(bytes))
                                    .unwrap(),
                            )
                        },
                    );
                    let _ = http1::Builder::new()
                        .serve_connection(TokioIo::new(socket), service)
                        .await;
                });
            }
        });
        let client = Client::builder()
            .no_proxy()
            .resolve("sample.example", address)
            .build()
            .unwrap();
        let make_probe = |quality| Probe {
            url: format!("http://sample.example:{}/index.m3u8", address.port()),
            duration: false,
            fallback: false,
            referer: None,
            quality,
        };
        let quality = probe(&client, make_probe(true)).await;
        assert_eq!(quality.height, Some(720));
        let playback = probe(&client, make_probe(false)).await;
        assert_eq!(playback.error.as_deref(), Some("HTTP 404"));
        server.abort();
    }

    #[test]
    fn uses_first_segment_key_and_resolves_variants() {
        let file = "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:42\n#EXT-X-KEY:METHOD=AES-128,URI=\"keys/t,a\"\n#EXTINF:2,\nx.ts\n#EXT-X-KEY:METHOD=NONE\n#EXTINF:3,\ny.ts\n#EXT-X-ENDLIST";
        let info = media(file).unwrap();
        assert_eq!(
            (info.segment, info.key, info.iv[15], info.duration),
            ("x.ts", Some("keys/t,a"), 42, Some(5.0))
        );
        let base = Url::parse("https://example.com/a/master.m3u8").unwrap();
        let rows = variants(
            "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=100000,RESOLUTION=720x1280\nnext.m3u8",
            &base,
        );
        assert_eq!(
            (rows[0].height, rows[0].url.as_str()),
            (720, "https://example.com/a/next.m3u8")
        );
    }
}
