const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { createHash } = require('node:crypto');

const revision = 'b6a23b0757f5fe77a451a5925133aeba0f00e45a';
const sha256 = 'b50272066858db812ee83e7832be33788adbcb9a5d7bc6b91a23c6d3af423b4d';
const url = `https://codeload.github.com/Amor5207/lvguo-core/tar.gz/${revision}`;
const root = path.resolve(__dirname, '../..');
const work = path.join(root, '.desktop/lvguo-core-build');
const output = path.join(root, '.desktop/lvguo-core');
const helper = path.join(__dirname, 'lvguo-helper.rs');
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

async function patch(directory, file, edits) {
  const target = path.join(directory, 'core/src', file);
  let text = await fs.readFile(target, 'utf8');
  for (const [before, after] of edits) {
    if (text.split(before).length !== 2) throw new Error(`绿果适配点已变化：${file}`);
    text = text.replace(before, after);
  }
  await fs.writeFile(target, text);
}

async function buildLvguo() {
  const source = await fs.readFile(helper);
  const stamp = digest(Buffer.concat([source, await fs.readFile(__filename)]));
  const binary = path.join(output, 'yytv-lvguo');
  if (await fs.readFile(path.join(output, 'build-id'), 'utf8').catch(() => '') === stamp
      && (await fs.stat(binary).catch(() => null))?.isFile()) return;

  await fs.mkdir(work, { recursive: true });
  const archive = path.join(work, `${revision}.tar.gz`);
  if (!await fs.stat(archive).catch(() => null)) {
    const partial = `${archive}.${process.pid}.tmp`;
    try {
      execFileSync('/usr/bin/curl', ['-fLsS', '--retry', '2', '--max-time', '90', '-o', partial, url], { stdio: 'inherit' });
      if (digest(await fs.readFile(partial)) !== sha256) throw new Error('绿果源代码校验失败');
      await fs.rename(partial, archive);
    } finally { await fs.rm(partial, { force: true }); }
  }
  if (digest(await fs.readFile(archive)) !== sha256) throw new Error('绿果源代码校验失败');
  const staging = await fs.mkdtemp(path.join(work, 'build-'));
  try {
    execFileSync('/usr/bin/tar', ['-xzf', archive, '-C', staging]);
    const directory = path.join(staging, `lvguo-core-${revision}`);
    await patch(directory, 'runtime.rs', [
      ['cfg.host_kind != "web",', 'cfg.host_kind != "web" && cfg.host_kind != "yytv",'],
      ['    // 提前预热设备身份、推荐首页；已登录用户顺便对齐脏进度，消除首屏冷启动卡顿\n    {',
        '    // YYTV owns prefetch and uses the Core only for interactive requests.\n    if cfg.host_kind != "yytv" {'],
      ['            "login.qr.poll" => self.act_qr_poll(acct, sid, &params).await,', `            "login.qr.poll" => self.act_qr_poll(acct, sid, &params).await,
            "login.qr.cancel" => {
                let token = pstr(&params, "token");
                let mut sessions = self.qr_sessions.lock().await;
                if sessions.get(&token).is_some_and(|(owner, _)| owner == sid) {
                    sessions.remove(&token);
                }
                Ok(json!({"ok": true}))
            }`],
      ['        acct.set_reservation(&series_id, add).await?;', `        let kind = params["itemType"].as_i64().unwrap_or(1);
        acct.set_reservation(&series_id, add, kind).await?;`],
    ]);
    // Preserve rollback to the previous YYTV bundle, which reads these files as JSON.
    await patch(directory, 'secret.rs', [
      ['pub fn write(path: &Path, plain: &[u8]) -> bool {', 'pub fn write(path: &Path, plain: &[u8], encrypt: bool) -> bool {'],
      ['    let body = seal(&key_dir(path), plain);', `    let body = if encrypt {
        std::borrow::Cow::Owned(seal(&key_dir(path), plain).into_bytes())
    } else {
        std::borrow::Cow::Borrowed(plain)
    };`],
      ['std::fs::write(&tmp, body.as_bytes())', 'std::fs::write(&tmp, body.as_ref())'],
      ['assert!(write(&p, msg));', 'assert!(write(&p, msg, true));'],
    ]);
    await patch(directory, 'upstream/device.rs', [
      ['        // 登录态（上游 cookie）落盘加密；旧明文会在下次写入时自动迁移。\n', ''],
      [`            .or_else(|| {
                let bak = path.with_extension("json.bak");
                crate::secret::read(&bak)
                    .and_then(|b| serde_json::from_slice::<HashMap<String, String>>(&b).ok())
            })
`, ''],
      [`            let _ = crate::secret::write(&self.path, &json);
            let bak = self.path.with_extension("json.bak");
            let _ = crate::secret::write(&bak, &json);`,
        '            let _ = crate::secret::write(&self.path, &json, false);'],
    ]);
    await patch(directory, 'upstream/account.rs', [
      ['        // 历史/进度本地库加密落盘；旧明文读取后下次写入自动迁移。\n', ''],
      ['crate::secret::write(&self.lib_path, &json)', 'crate::secret::write(&self.lib_path, &json, false)'],
      ['    async fn upload_progress_rows(&self,', '    pub async fn upload_progress_rows(&self,'],
      ['pub struct Reservation {\n    pub series_id: String,', `pub struct Reservation {
    pub series_id: String,
    pub item_id: String,
    pub actual_series_id: String,`],
      ['                out.push(Reservation {\n                    series_id: id,', `                out.push(Reservation {
                    series_id: id,
                    item_id: jstr(&row["item_id"]),
                    actual_series_id: jstr(&sd["series_id"]),`],
      ['pub async fn set_reservation(&self, series_id: &str, add: bool)',
        'pub async fn set_reservation(&self, series_id: &str, add: bool, kind: i64)'],
      ['            "item_id": series_id, "item_type": 1, "op_type": op, "item_id_str": series_id',
        `            "item_id": if kind == 3 {
                serde_json::Value::from(series_id.parse::<i64>().map_err(|_| "预约编号无效")?)
            } else { serde_json::Value::from(series_id) },
            "item_type": if kind == 3 { 3 } else { 1 }, "op_type": op, "item_id_str": series_id`],
    ]);
    await patch(directory, 'http_server.rs', [
      ['async fn stream_local_file(\n    stream: &mut TcpStream,',
        'pub(crate) async fn stream_local_file<W: tokio::io::AsyncWrite + Unpin>(\n    stream: &mut W,'],
    ]);
    await patch(directory, 'upstream/content.rs', [
      ['    pub duration: i32,\n', '    pub duration: i32,\n    pub locked: bool,\n'],
      ['                    cover: ep_cov,\n', '                    cover: ep_cov,\n                    locked: eo["locked"].as_bool() == Some(true),\n'],
      ['        let title = jstr(&vd["series_title"]);\n        let mut intro', `        let actual_id = jstr(&vd["series_id"]);
        if !actual_id.is_empty() && actual_id != id {
            return Err("分集目录与请求剧集不一致".into());
        }
        let title = jstr(&vd["series_title"]);
        let mut intro`],
      ['                Err(e) => last_err = Some(e),\n            }\n        }\n\n        Err(last_err.unwrap_or_else(|| "本集暂时无法播放',
        `                Err(e) if [401, 403, 429].iter().any(|status| e.contains(&format!("HTTP {status}"))) => return Err(e),
                Err(e) => last_err = Some(e),
            }
        }

        Err(last_err.unwrap_or_else(|| "本集暂时无法播放`],
    ]);
    await patch(directory, 'media_server.rs', [
      ['impl MediaServer {', `static YYTV_LOCAL: std::sync::LazyLock<Mutex<HashMap<u64, (String, Instant)>>> =
    std::sync::LazyLock::new(|| Mutex::new(HashMap::new()));

pub async fn register_yytv_local(id: u64, file: String) -> Result<(), String> {
    let mut files = YYTV_LOCAL.lock().await;
    files.retain(|_, (_, at)| at.elapsed() < Duration::from_secs(10));
    if files.len() >= 64 { return Err("离线文件请求过多".into()); }
    files.insert(id, (file, Instant::now()));
    Ok(())
}

impl MediaServer {`],
      ['    let mut range_header: Option<String> = None;',
        '    let mut range_header: Option<String> = None;\n    let mut media_token = None;\n    let mut send_cached_head = false;'],
      ['                range_header = Some(v.trim().to_string());\n            }', `                range_header = Some(v.trim().to_string());
            } else if k.trim().eq_ignore_ascii_case("x-yytv-media-token") {
                media_token = Some(v.trim().to_string());
            } else if k.trim().eq_ignore_ascii_case("x-yytv-prefetched") {
                send_cached_head = v.trim() == "1";
            }`],
      ['    let parts: Vec<&str> = request_line.split_whitespace().collect();', `    if let Ok(expected) = std::env::var("YYTV_LVGUO_MEDIA_TOKEN") {
        if media_token.as_deref() != Some(expected.as_str()) {
            write_simple_resp(&mut writer, 403, "Forbidden").await;
            return Ok(());
        }
    }
    let parts: Vec<&str> = request_line.split_whitespace().collect();`],
      ['        write_simple_resp(&mut writer, 502, &err).await;', `        let status = [401, 403, 429].into_iter().find(|n| err.contains(&format!("HTTP {n}"))).unwrap_or(502);
        write_simple_resp(&mut writer, status, "Media unavailable").await;`],
      ["    let (path, query) = target.split_once('?').unwrap_or((target, \"\"));", `    let (path, query) = target.split_once('?').unwrap_or((target, ""));
    if let Some(id) = path.strip_prefix("/offline/").and_then(|value| value.parse::<u64>().ok()) {
        let entry = YYTV_LOCAL.lock().await.remove(&id);
        if let Some((file, at)) = entry.filter(|(_, at)| at.elapsed() < Duration::from_secs(10)) {
            let _ = at;
            if crate::http_server::stream_local_file(&mut writer, &file, range_header.as_deref(), method == "HEAD").await.is_err() {
                write_simple_resp(&mut writer, 404, "Local media unavailable").await;
            }
        } else {
            write_simple_resp(&mut writer, 404, "Not Found").await;
        }
        return Ok(());
    }`],
      ['            is_head,\n            &self.content,', '            is_head,\n            false,\n            &self.content,'],
      ['        method == "HEAD",\n        &content,', '        method == "HEAD",\n        send_cached_head,\n        &content,'],
      ['    is_head: bool,\n    content: &Arc<Content>,', '    is_head: bool,\n    send_cached_head: bool,\n    content: &Arc<Content>,'],
      ['    if !is_head && upstream_start <= end {', `    // A cached prefix can be sent before opening the next CDN range.
    let send_head_first = send_cached_head && !is_head && start == 0 && upstream_start > start && upstream_start <= end;
    if !send_head_first && !is_head && upstream_start <= end {`],
      ['    // 2) 剩余字节直接按上游 Range 分块拉流，边收边 AES-CTR 原地解密并吐给客户端', `    if send_head_first {
        // Headers and media bytes are already on the wire. Retry this rendition's URLs only;
        // a failed tail must truncate the stream so the player can reconnect by playback time.
        upstream_resp = open_range_stream(&meta.urls, cur, end, http, Some(total)).await.ok();
    }

    // 2) 剩余字节直接按上游 Range 分块拉流，边收边 AES-CTR 原地解密并吐给客户端`],
      ['open_range_stream(&meta.urls, upstream_start, end, http)', 'open_range_stream(&meta.urls, upstream_start, end, http, None)'],
      ['open_range_stream(&meta.urls, retry_start, end, http)', 'open_range_stream(&meta.urls, retry_start, end, http, None)'],
      ['open_range_stream(urls, start, end, http)', 'open_range_stream(urls, start, end, http, None)'],
      ['    http: &Client,\n) -> Result<reqwest::Response, (bool, String)>', '    http: &Client,\n    exact_total: Option<usize>,\n) -> Result<reqwest::Response, (bool, String)>'],
      ['    let range_val = format!("bytes={start}-{end}");\n    for url in urls {', `    let range_val = format!("bytes={start}-{end}");
    let expected_range = exact_total.map(|total| format!("bytes {start}-{end}/{total}"));
    for url in urls {`],
      ['                return Ok(resp);', `                if let Some(expected) = expected_range.as_deref() {
                    let actual = resp.headers().get(reqwest::header::CONTENT_RANGE).and_then(|value| value.to_str().ok());
                    if code != 206 || actual != Some(expected) {
                        last_err = "上游返回的分段范围不匹配".into();
                        continue;
                    }
                }
                return Ok(resp);`],
    ]);
    const bin = path.join(directory, 'core/src/bin');
    await fs.mkdir(bin, { recursive: true });
    await fs.writeFile(path.join(bin, 'yytv-lvguo.rs'), source);
    const target = path.join(work, 'target');
    execFileSync('cargo', ['build', '--locked', '--release', '--target', 'aarch64-apple-darwin', '-p', 'lvguo-core', '--bin', 'yytv-lvguo'], {
      cwd: directory, env: { ...process.env, CARGO_TARGET_DIR: target }, stdio: 'inherit',
    });
    const built = path.join(target, 'aarch64-apple-darwin/release/yytv-lvguo');
    execFileSync('/usr/bin/lipo', [built, '-verify_arch', 'arm64']);
    await fs.mkdir(output, { recursive: true });
    await fs.copyFile(built, binary);
    await fs.copyFile(path.join(directory, 'LICENSE'), path.join(output, 'LICENSE'));
    await fs.writeFile(path.join(output, 'build-id'), stamp);
  } finally { await fs.rm(staging, { recursive: true, force: true }); }
}

if (require.main === module) buildLvguo().catch(error => { console.error(error.message); process.exitCode = 1; });
module.exports = { buildLvguo };
