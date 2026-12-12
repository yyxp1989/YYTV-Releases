mod book_css;
mod book_fetch;
mod book_json;
mod book_xpath;
mod cms;
mod download;
mod gateway;
mod image_decode;
mod lan;
mod lan_auth;
mod manifest;
#[path = "../../media-tools/src/inspect.rs"]
mod media_inspect;
mod media_probe;
mod network;
mod recommendations;
#[path = "../../media-tools/src/segment_cache.rs"]
mod segment_cache;

use cms::Mode;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, io, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    task::JoinSet,
};

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
enum Command {
    Fetch {
        id: u64,
        url: String,
        mode: Mode,
        timeout: u64,
    },
    Cancel {
        id: u64,
    },
}

#[derive(Default, Serialize)]
struct Reply {
    id: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    body: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    videos: Option<Vec<cms::Video>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    episodes: Option<cms::Episodes>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "catalogEpisodes")]
    catalog_episodes: Option<Vec<cms::Episodes>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    timeout: Option<bool>,
}

async fn request(
    client: reqwest::Client,
    id: u64,
    url: String,
    mode: Mode,
    deadline: u64,
) -> Reply {
    let mut reply = Reply {
        id,
        ..Reply::default()
    };
    let limit = match mode {
        Mode::Catalog => 2,
        Mode::Actor => 4,
        _ => 16,
    } * 1024
        * 1024;
    match tokio::time::timeout(
        Duration::from_millis(deadline.clamp(1, 60_000)),
        network::get(&client, &url, matches!(mode, Mode::Html), limit),
    )
    .await
    {
        Err(_) => {
            reply.error = Some("点播源请求超时");
            reply.timeout = Some(true);
        }
        Ok(Err(error)) => {
            reply.error = Some(error);
            reply.timeout = (error == "点播源请求超时").then_some(true);
        }
        Ok(Ok(page)) => {
            reply.status = Some(page.status);
            if (200..300).contains(&page.status) {
                match cms::parse(mode, &page.bytes) {
                    Ok(parsed) => {
                        reply.body = Some(parsed.body);
                        reply.videos = parsed.videos;
                        reply.episodes = parsed.episodes;
                        reply.catalog_episodes = parsed.catalog_episodes;
                    }
                    Err(error) => reply.error = Some(error),
                }
            }
        }
    }
    reply
}

#[tokio::main(flavor = "multi_thread", worker_threads = 2)]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    if std::env::args_os()
        .nth(1)
        .is_some_and(|arg| arg == "--download")
    {
        let directory = std::env::args_os().nth(2).ok_or("缺少分片缓存目录")?;
        return Ok(download::serve(std::path::Path::new(&directory)).await?);
    }
    if std::env::args_os().nth(1).is_some_and(|arg| arg == "--lan") {
        lan::run().await?;
        return Ok(());
    }
    let client = network::client(false)?;
    let mut input = BufReader::new(tokio::io::stdin()).take(0);
    let mut output = tokio::io::stdout();
    if let Some(socket) = std::env::args_os().nth(1) {
        let listener = gateway::bind(std::path::Path::new(&socket))?;
        let private = if std::env::var("LIVE_ALLOW_PRIVATE").as_deref() == Ok("1") {
            Some(network::client(true)?)
        } else {
            None
        };
        tokio::spawn(gateway::serve(listener, client.clone(), private));
        output.write_all(b"{\"ready\":true}\n").await?;
        output.flush().await?;
    }
    let mut jobs = JoinSet::new();
    let mut pending = HashMap::<u64, tokio::task::AbortHandle>::new();
    let mut line = Vec::new();
    loop {
        input.set_limit((65_537 - line.len()) as u64);
        let reply = tokio::select! {
            read = input.read_until(b'\n', &mut line) => {
                if read? == 0 { break; }
                if line.len() > 65_536 { return Err(io::Error::other("点播请求过大").into()); }
                let command: Command = serde_json::from_slice(&line)?;
                line.clear();
                match command {
                    Command::Fetch { id, url, mode, timeout } if pending.len() < 32 && !pending.contains_key(&id) => {
                        pending.insert(id, jobs.spawn(request(client.clone(), id, url, mode, timeout)));
                        continue;
                    }
                    Command::Fetch { id, .. } => Reply { id, error: Some("点播请求过多"), ..Reply::default() },
                    Command::Cancel { id } => {
                        if let Some(job) = pending.remove(&id) { job.abort(); }
                        continue;
                    }
                }
            }
            completed = jobs.join_next(), if !jobs.is_empty() => {
                match completed {
                    Some(Ok(reply)) => { pending.remove(&reply.id); reply }
                    Some(Err(error)) if error.is_cancelled() => continue,
                    _ => return Err(io::Error::other("点播任务中止").into()),
                }
            }
        };
        output.write_all(&serde_json::to_vec(&reply)?).await?;
        output.write_all(b"\n").await?;
        output.flush().await?;
    }
    jobs.abort_all();
    Ok(())
}
