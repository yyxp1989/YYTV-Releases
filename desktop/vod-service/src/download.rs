use crate::network;
use crate::segment_cache::{
    cache_path, partial_path, valid_name, PayloadPrefix, DIGEST_BYTES, MAX_SEGMENT_BYTES,
};
use aes::{
    cipher::{Block, BlockDecrypt, KeyInit},
    Aes128,
};
use reqwest::{
    header::{HeaderMap, HeaderValue, ACCEPT, CACHE_CONTROL, COOKIE},
    Client, Method, Response,
};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    io,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    sync::Arc,
    time::Duration,
};
use tokio::{
    fs::{self, File},
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, AsyncSeekExt, AsyncWriteExt, BufReader},
    sync::{Mutex, OnceCell},
    task::JoinSet,
};
use url::Url;

type Result<T> = std::result::Result<T, Failure>;
#[derive(Debug)]
struct Failure {
    reason: String,
    retryable: bool,
}
impl Failure {
    fn transfer(reason: impl Into<String>) -> Self {
        Self {
            reason: reason.into(),
            retryable: true,
        }
    }
    fn invalid(reason: impl Into<String>) -> Self {
        Self {
            reason: reason.into(),
            retryable: false,
        }
    }
}
impl From<io::Error> for Failure {
    fn from(_: io::Error) -> Self {
        Self::invalid("分片缓存写入失败")
    }
}

#[derive(Deserialize)]
struct Job {
    id: u32,
    name: String,
    url: String,
    encryption: Option<Encryption>,
    fresh: bool,
}
#[derive(Deserialize)]
struct Encryption {
    url: String,
    iv: String,
}

type KeyCache = Mutex<HashMap<String, Arc<OnceCell<[u8; 16]>>>>;
struct Worker {
    client: Client,
    root: PathBuf,
    local: Option<(Url, HeaderValue)>,
    keys: KeyCache,
}

fn local_path(url: &str) -> bool {
    url.starts_with("/api/proxy?url=") || url.starts_with("/api/proxy/")
}

impl Worker {
    async fn request(&self, url: &str, fresh: bool) -> Result<Response> {
        let mut headers = HeaderMap::new();
        headers.insert(ACCEPT, HeaderValue::from_static("*/*"));
        if fresh {
            headers.insert(CACHE_CONTROL, HeaderValue::from_static("no-cache"));
        }
        let response = if local_path(url) {
            let (base, cookie) = self
                .local
                .as_ref()
                .ok_or_else(|| Failure::invalid("本地代理暂不可用"))?;
            let target = base
                .join(url)
                .map_err(|_| Failure::invalid("分片地址无效"))?;
            if base.origin() != target.origin()
                || !(target.path() == "/api/proxy" || target.path().starts_with("/api/proxy/"))
            {
                return Err(Failure::invalid("分片地址无效"));
            }
            headers.insert(COOKIE, cookie.clone());
            self.client
                .get(target)
                .headers(headers)
                .send()
                .await
                .map_err(|_| Failure::transfer("本地代理连接失败"))?
        } else {
            network::open(&self.client, url, Method::GET, headers, None, false)
                .await
                .map_err(Failure::transfer)?
                .0
        };
        let status = response.status().as_u16();
        if !(200..300).contains(&status) {
            return Err(if status >= 500 || matches!(status, 408 | 429) {
                Failure::transfer(format!("HTTP {status}"))
            } else {
                Failure::invalid(format!("HTTP {status}"))
            });
        }
        if status == 206 {
            return Err(Failure::transfer("源站返回的分片不完整"));
        }
        Ok(response)
    }

    async fn key(&self, url: &str) -> Result<[u8; 16]> {
        let cell = {
            let mut keys = self.keys.lock().await;
            if keys.len() >= 256 && !keys.contains_key(url) {
                keys.retain(|_, entry| !entry.initialized());
            }
            keys.entry(url.to_owned()).or_default().clone()
        };
        cell.get_or_try_init(|| async {
            let data = network::read_bytes(self.request(url, false).await?, 16)
                .await
                .map_err(Failure::transfer)?;
            data.try_into()
                .map_err(|_| Failure::transfer("解密密钥长度无效"))
        })
        .await
        .copied()
    }

    async fn fetch(&self, job: Job) -> Result<()> {
        if !valid_name(&job.name) || job.url.len() > 16384 {
            return Err(Failure::invalid("无效的下载分片"));
        }
        let mut decrypt = match &job.encryption {
            Some(config) if config.url.len() <= 16384 => {
                let iv = hex::decode(&config.iv)
                    .ok()
                    .and_then(|v| v.try_into().ok())
                    .ok_or_else(|| Failure::invalid("分片 IV 无效"))?;
                Some(Decrypt::new(self.key(&config.url).await?, iv))
            }
            Some(_) => return Err(Failure::invalid("密钥地址无效")),
            None => None,
        };
        let mut response = self.request(&job.url, job.fresh).await?;
        if response
            .content_length()
            .is_some_and(|size| size > MAX_SEGMENT_BYTES as u64)
        {
            return Err(Failure::invalid("分片体积超过限制"));
        }
        let part = partial_path(&self.root, &job.name, true);
        let target = cache_path(&self.root, &job.name);
        // The host reaps the prior helper before retrying after a forced stop.
        match std::fs::remove_file(&part) {
            Ok(()) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error.into()),
        }
        let output = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&part)?;
        let cleanup = Temporary(part);
        let mut output = File::from_std(output);
        output.write_all(&[0; DIGEST_BYTES]).await?;
        let mut hash = Sha256::new();
        let mut prefix = PayloadPrefix::default();
        let mut size = 0usize;
        while let Some(chunk) = response
            .chunk()
            .await
            .map_err(|_| Failure::transfer("分片连接中断"))?
        {
            size += chunk.len();
            if size > MAX_SEGMENT_BYTES {
                return Err(Failure::invalid("分片体积超过限制"));
            }
            let decrypted = decrypt.as_mut().map(|cipher| cipher.push(&chunk));
            let bytes = decrypted.as_deref().unwrap_or(&chunk);
            prefix.extend(bytes);
            hash.update(bytes);
            output.write_all(bytes).await?;
        }
        if size == 0 {
            return Err(Failure::transfer("源站返回空分片"));
        }
        if let Some(cipher) = decrypt {
            let last = cipher.finish()?;
            if size == 16 && last.is_empty() {
                return Err(Failure::transfer("源站返回空分片"));
            }
            prefix.extend(&last);
            hash.update(&last);
            output.write_all(&last).await?;
        }
        if !prefix.usable() {
            return Err(Failure::transfer("源站返回的内容不是媒体分片"));
        }
        output.rewind().await?;
        output.write_all(&hash.finalize()).await?;
        output.sync_all().await?;
        fs::rename(&cleanup.0, target).await?;
        Ok(())
    }
}

struct Temporary(PathBuf);
impl Drop for Temporary {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

struct Decrypt {
    cipher: Aes128,
    iv: [u8; 16],
    pending: Vec<u8>,
}
impl Decrypt {
    fn new(key: [u8; 16], iv: [u8; 16]) -> Self {
        Self {
            cipher: Aes128::new(&key.into()),
            iv,
            pending: Vec::new(),
        }
    }
    fn push(&mut self, input: &[u8]) -> Vec<u8> {
        let mut ciphertext = std::mem::take(&mut self.pending);
        ciphertext.extend_from_slice(input);
        let use_bytes = ciphertext.len().saturating_sub(16) / 16 * 16;
        self.pending = ciphertext.split_off(use_bytes);
        self.blocks(&mut ciphertext);
        ciphertext
    }
    fn blocks(&mut self, data: &mut [u8]) {
        for bytes in data.chunks_exact_mut(16) {
            let mut block = Block::<Aes128>::clone_from_slice(bytes);
            let next = bytes.try_into().unwrap();
            self.cipher.decrypt_block(&mut block);
            for i in 0..16 {
                bytes[i] = block[i] ^ self.iv[i];
            }
            self.iv = next;
        }
    }
    fn finish(mut self) -> Result<Vec<u8>> {
        let mut final_block = std::mem::take(&mut self.pending);
        if final_block.len() != 16 {
            return Err(Failure::transfer("加密分片不完整"));
        }
        self.blocks(&mut final_block);
        let padding = final_block[15] as usize;
        if !(1..=16).contains(&padding)
            || !final_block[16 - padding..]
                .iter()
                .all(|&b| b as usize == padding)
        {
            return Err(Failure::transfer("分片解密失败"));
        }
        final_block.truncate(16 - padding);
        Ok(final_block)
    }
}

async fn read_job(
    input: &mut (impl AsyncBufRead + Unpin),
    line: &mut Vec<u8>,
) -> io::Result<usize> {
    let remaining = 48 * 1024 + 1 - line.len();
    input.take(remaining as u64).read_until(b'\n', line).await
}

pub async fn serve(root: &Path) -> io::Result<()> {
    let root = fs::canonicalize(root).await?;
    let local = std::env::var("YYTV_DOWNLOAD_ORIGIN")
        .ok()
        .and_then(|s| Url::parse(&s).ok())
        .filter(|url| url.scheme() == "http" && url.host_str() == Some("127.0.0.1"))
        .zip(
            std::env::var("YYTV_DOWNLOAD_COOKIE")
                .ok()
                .and_then(|s| HeaderValue::from_str(&s).ok()),
        );
    let client = network::download_client().map_err(io::Error::other)?;
    let worker = Arc::new(Worker {
        client,
        root,
        local,
        keys: Mutex::default(),
    });
    let mut input = BufReader::new(tokio::io::stdin());
    let mut output = tokio::io::stdout();
    let mut line = Vec::new();
    let mut jobs = JoinSet::new();
    let mut names = std::collections::HashSet::new();
    let mut requests = HashMap::new();
    loop {
        tokio::select! {
            read = read_job(&mut input, &mut line) => {
                if read? == 0 { break; }
                if line.len() > 48 * 1024 || line.last() != Some(&b'\n') {
                    return Err(io::Error::other("分片请求过大或不完整"));
                }
                let job: Job = serde_json::from_slice(&line)?;
                line.clear();
                if jobs.len() >= 16 || !names.insert(job.name.clone()) { return Err(io::Error::other("分片任务冲突")); }
                let request = (job.id, job.name.clone());
                let owner = worker.clone();
                let handle = jobs.spawn(async move {
                    tokio::time::timeout(Duration::from_secs(18), owner.fetch(job)).await
                        .unwrap_or_else(|_| Err(Failure::transfer("分片请求超时")))
                });
                requests.insert(handle.id(), request);
            }
            Some(next) = jobs.join_next_with_id(), if !jobs.is_empty() => {
                let (task, result) = next.unwrap_or_else(|error| {
                    (error.id(), Err(Failure::transfer("分片下载任务异常终止")))
                });
                let (id, name) = requests.remove(&task).ok_or_else(|| io::Error::other("未知分片任务"))?;
                names.remove(&name);
                let value = match result {
                    Ok(()) => json!({"id":id,"ok":true}),
                    Err(error) => json!({"id":id,"ok":false,"error":error.reason,"retryable":error.retryable}),
                };
                output.write_all(&serde_json::to_vec(&value)?).await?;
                output.write_all(b"\n").await?;
                output.flush().await?;
            }
        }
    }
    jobs.shutdown().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use aes::cipher::BlockEncrypt;

    #[test]
    fn decrypts_rotated_block_boundaries_and_checks_the_final_padding() {
        let key = [21; 16];
        let iv = [7; 16];
        let bytes = b"media bytes across multiple blocks for streaming";
        let padding = 16 - bytes.len() % 16;
        let mut ciphertext = bytes.to_vec();
        ciphertext.extend(std::iter::repeat_n(padding as u8, padding));
        let mut prior = iv;
        let cipher = Aes128::new(&key.into());
        for part in ciphertext.chunks_exact_mut(16) {
            for (byte, previous) in part.iter_mut().zip(prior) {
                *byte ^= previous;
            }
            let mut block = Block::<Aes128>::clone_from_slice(part);
            cipher.encrypt_block(&mut block);
            part.copy_from_slice(&block);
            prior.copy_from_slice(&block);
        }
        let mut decryptor = Decrypt::new(key, iv);
        let mut output: Vec<u8> = ciphertext
            .chunks(19)
            .flat_map(|chunk| decryptor.push(chunk))
            .collect();
        output.extend(decryptor.finish().unwrap());
        assert_eq!(output, bytes);
        let mut truncated = Decrypt::new(key, iv);
        truncated.push(&ciphertext[..ciphertext.len() - 1]);
        assert!(truncated.finish().is_err());
    }
}
