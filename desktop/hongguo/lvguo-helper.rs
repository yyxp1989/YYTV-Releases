use lvguo_core::config::{CoreInitConfig, UpdateChannelMode, CORE_ABI_VERSION, CORE_VERSION};
use lvguo_core::runtime::{init_core, shutdown_core, AppCore};
use lvguo_core::upstream::account::{Account, LocalProgressRow, check_ok};
use lvguo_core::upstream::device::jstr;
use lvguo_core::upstream::content::{pick_gear, DanmakuItem};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::{self, BufRead, Write};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;
use tokio::time::{sleep, timeout_at, Instant};

const MAX_DANMAKU_ITEMS: usize = 3000;
const MAX_DANMAKU_PAGES: usize = 24;

fn short_id(value: &Value) -> Option<&str> {
    value.as_str().filter(|id| {
        (1..=30).contains(&id.len()) && id.bytes().all(|byte| byte.is_ascii_digit())
    })
}

async fn episode_danmaku(core: &AppCore, id: &str, vid: &str) -> Result<Value, String> {
    let deadline = Instant::now() + Duration::from_secs(14);
    let mut cursor = String::new();
    let mut pages = HashSet::new();
    let mut items: Vec<DanmakuItem> = Vec::new();
    let mut total = 0;
    let mut incomplete = true;
    let mut interrupted = false;
    let owned = HashSet::new();
    for page_index in 0..MAX_DANMAKU_PAGES {
        if page_index > 0 {
            sleep(Duration::from_millis(150)).await;
        }
        let page = match timeout_at(
            deadline,
            core.content.danmaku_page("", id, vid, 0, 0, 150, &cursor, "", &owned),
        ).await {
            Ok(Ok(page)) => page,
            failure if items.is_empty() => return Err(match failure {
                Ok(Err(error)) => error,
                _ => "弹幕加载超时".into(),
            }),
            _ => { interrupted = true; break; }
        };
        total = total.max(page.total);
        let remaining = MAX_DANMAKU_ITEMS - items.len();
        let overflow = page.items.len() > remaining;
        items.extend(page.items.into_iter().take(remaining));
        if !page.has_more && !overflow {
            incomplete = false;
            break;
        }
        if items.len() == MAX_DANMAKU_ITEMS {
            break;
        }
        if page.cursor.is_empty() || !pages.insert(page.cursor.clone()) {
            interrupted = true;
            break;
        }
        cursor = page.cursor;
    }
    items.sort_by_key(|item| item.offset_ms);
    Ok(json!({"items": items, "total": total, "truncated": incomplete, "partial": interrupted}))
}

async fn read_positions(account: &Account, ids: &[i64]) -> Result<Vec<Value>, String> {
    let mut progress = Vec::new();
    for chunk in ids.chunks(50) {
        let data = account.post("/reading/bookapi/read_progress/get/v1/",
            &json!({"book_ids":{"2":chunk}})).await?;
        check_ok(&data, "读取播放进度")?;
        if let Some(rows) = data["video_data"].as_array() {
            for row in rows {
                progress.push(json!({
                    "seriesId": jstr(&row["series_id"]), "vid": jstr(&row["vid"]),
                    "index": row["vid_index"], "positionMs": row["current_play_time"],
                    "time": row["last_watch_time"], "episodeCount": row["episode_count"]
                }));
            }
        } else if !data["video_data"].is_null() {
            return Err("红果播放进度格式异常".into());
        }
    }
    Ok(progress)
}

async fn handle(core: &Arc<AppCore>, call: &Value, request_id: u64) -> Result<Value, String> {
    let params = &call["params"];
    let action = call["action"].as_str().unwrap_or_default();
    if matches!(action, "history.cloud" | "progress.upload" | "favorites.list" | "favorite.set" |
        "reservations.list" | "reservation.set") {
        let (slot, account) = core.vault.active_pair();
        if !account.user.logged_in() { return Err("SESSION_EXPIRED: 请重新登录".into()); }
        let expected = short_id(&params["expectedUid"]).ok_or("缺少账号标识")?;
        if !core.vault.slot_meta(&slot).is_some_and(|meta| meta.uid == expected) {
            return Err("账号已变化".into());
        }
    }
    match action {
        "feed.page" | "related.works" | "creator.works" | "user.works" => {
            return core.dispatch(action, params.clone()).await;
        }
        "search" | "suggest" => {
            let q = params["q"].as_str().map(str::trim)
                .filter(|q| (1..=100).contains(&q.chars().count()))
                .ok_or("短剧搜索词无效")?;
            let page = if action == "search" {
                params["page"].as_u64().filter(|page| (1..=50).contains(page))
                    .ok_or("短剧搜索页码无效")?
            } else {
                1
            };
            return core.dispatch(action, json!({"q": q, "page": page})).await;
        }
        "offline" => {
            let file = params["file"].as_str().ok_or("离线文件无效")?;
            let path = std::path::Path::new(file);
            let allowed = path.extension().and_then(|s| s.to_str())
                .is_some_and(|s| ["mp4", "m4v", "mov", "webm"].iter().any(|ext| s.eq_ignore_ascii_case(ext)));
            if !path.is_absolute() || !allowed || !tokio::fs::symlink_metadata(path).await.map_err(|_| "离线文件不可读")?.is_file() {
                return Err("离线文件无效".into());
            }
            lvguo_core::media_server::register_yytv_local(request_id, file.to_owned()).await?;
            return Ok(json!({"url": format!("{}/offline/{request_id}", core.media_base_url())}));
        }
        "me" | "login.qr.start" | "login.qr.poll" | "login.qr.cancel" | "logout" |
        "favorites.list" | "favorite.set" | "reservations.list" | "reservation.set" => {
            return core.dispatch(action, params.clone()).await;
        }
        "history.cloud" => {
            let account = core.vault.active_account();
            // Keep both remote sources intact. Only YYTV has the directory needed to resolve legacy indices.
            let (items, progress) = if let Some(keys) = params["seriesIds"].as_array() {
                if keys.is_empty() || keys.len() > 20 { return Err("查询剧集数量无效".into()); }
                let ids: Vec<i64> = keys.iter().map(|key| short_id(key).and_then(|v| v.parse().ok())
                    .ok_or_else(|| "查询剧集编号无效".to_string())).collect::<Result<_, _>>()?;
                let (mut items, positions) = tokio::try_join!(account.history(200), read_positions(&account, &ids))?;
                items.retain(|row| row.series_id.parse().is_ok_and(|id| ids.contains(&id)));
                (items, positions)
            } else {
                let items = account.history(200).await?;
                let ids: Vec<i64> = items.iter().filter_map(|e| e.series_id.parse().ok()).collect();
                let positions = read_positions(&account, &ids).await?;
                (items, positions)
            };
            return Ok(json!({"items": items, "progress": progress}));
        }
        "progress.upload" => {
            let account = core.vault.active_account();
            let rows: Vec<LocalProgressRow> = serde_json::from_value(params["rows"].clone()).map_err(|_| "观看进度格式无效")?;
            if rows.len() > 20 { return Err("观看进度数量无效".into()); }
            account.upload_progress_rows(&rows).await?;
            return Ok(json!({"ok": true}));
        }
        _ => {}
    }
    let id = short_id(&params["id"]).ok_or("短剧编号无效")?;
    match action {
        "cast.groups" => core.dispatch("celebrity.list", json!({"seriesId": id, "listType":"creators"})).await,
        // Call the catalog directly so browsing never warms the first episode.
        "detail" => serde_json::to_value(core.content.detail("", id).await?)
            .map_err(|_| "短剧目录格式异常".into()),
        "related" => {
            let response = core.content.yytv_related(id).await?;
            let mut rows = Vec::new();
            for block in response["data"].as_array().into_iter().flatten() {
                if block["show_type"].as_i64() != Some(547) { continue; }
                for item in block["video_data"].as_array().into_iter().flatten().take(200) {
                    let number = |v: &Value| v.as_str().map(String::from).unwrap_or_else(|| v.to_string());
                    rows.push(json!({
                        "series_id": number(&item["series_id"]), "title": item["title"], "cover": item["cover"],
                        "content_type": item["content_type"], "season_index": item["season_index"],
                        "episode_cnt": item["episode_cnt"], "disable_play": item["disable_play"],
                        "video_desc": item["video_desc"], "subscribe_item": {"item_id": number(&item["subscribe_item"]["item_id"])}
                    }));
                }
            }
            Ok(json!({"code": response["code"], "data": [{"show_type":547, "video_data":rows}]}))
        }
        "seasons" => Ok(json!({"items": core.content.seasons("", id, false).await?})),
        "comments" => {
            let vid = short_id(&params["vid"]).ok_or("分集编号无效")?;
            let cursor = params["cursor"].as_str().filter(|value| value.len() <= 4096)
                .ok_or("评论分页参数无效")?;
            core.content.comments("", id, vid, cursor).await
        }
        "danmaku" => {
            let vid = short_id(&params["vid"]).ok_or("分集编号无效")?;
            episode_danmaku(core, id, vid).await
        }
        "play" => {
            let quality = match params["quality"].as_str() {
                Some(q @ ("1080p" | "720p")) => q,
                _ => "",
            };
            let fresh = params["fresh"].as_bool() == Some(true);
            if fresh {
                core.media_server.as_ref().ok_or("媒体服务未启动")?.invalidate_vid(id).await;
            }
            let mut gears = core.content.play(id, fresh).await?;
            if quality == "720p" && params["exact720"].as_bool() == Some(true) {
                gears.retain(|gear| gear.width.min(gear.height) == 720);
            }
            let codec = params["codec"].as_str().unwrap_or("");
            let requested = if matches!(codec, "h264" | "h265") {
                let fixed = params["exact720"] == true || params["exact1080"] == true;
                format!("{codec}@{}", if fixed { quality } else { "auto" })
            } else {
                quality.to_string()
            };
            let gear = pick_gear(&gears, &requested, 1080).ok_or("本集没有兼容档位")?;
            let stream = if requested.contains('@') {
                format!("{codec}@{}p", gear.short_side())
            } else {
                gear.definition.clone()
            };
            Ok(json!({
                "url": core.media_url(id, &stream),
                "definition": gear.definition, "codec": gear.codec, "shortSide": gear.short_side()
            }))
        }
        _ => Err("不支持的短剧操作".into()),
    }
}

fn reply(value: Value) {
    let mut out = io::stdout().lock();
    if writeln!(out, "{value}").is_ok() {
        let _ = out.flush();
    }
}

// Standalone worker. YYTV owns the download list and supplies a private staging path.
fn merge_downloads() -> Result<(), String> {
    use std::path::{Path, PathBuf};
    let (files, output): (Vec<PathBuf>, PathBuf) =
        serde_json::from_reader(io::stdin().lock()).map_err(|_| "合并任务无效")?;
    let inputs: Vec<&Path> = files.iter().map(PathBuf::as_path).collect();
    if output.exists() { return Err("合并文件已存在".into()); }
    lvguo_core::mp4_merge::merge_mp4_files(&inputs, &output, |p| {
        reply(json!({"done": p.completed_episodes, "total": p.total_episodes}));
    })?;
    Ok(())
}

fn main() -> Result<(), String> {
    let data_dir = std::env::args().nth(1).ok_or("缺少短剧数据目录")?;
    if data_dir == "--merge" { return merge_downloads(); }
    if std::env::var("YYTV_LVGUO_MEDIA_TOKEN").map_or(true, |value| value.len() != 64) {
        return Err("缺少媒体服务凭据".into());
    }
    let core = init_core(CoreInitConfig {
        data_dir,
        host_kind: "yytv".into(),
        update_mode: Some(UpdateChannelMode::Disabled),
        ..Default::default()
    })?;
    if core.media_server.is_none() { return Err("媒体服务未启动".into()); }
    reply(json!({"ready": true, "abi": CORE_ABI_VERSION, "version": CORE_VERSION, "media": core.media_base_url()}));

    let details = Arc::new(Semaphore::new(2));
    let search = Arc::new(Semaphore::new(2));
    let suggestions = Arc::new(Semaphore::new(2));
    let seasons = Arc::new(Semaphore::new(2));
    let playback = Arc::new(Semaphore::new(1));
    let prefetch = Arc::new(Semaphore::new(3));
    let offline = Arc::new(Semaphore::new(8));
    let account = Arc::new(Semaphore::new(1));
    let browse = Arc::new(Semaphore::new(4));
    let comments = Arc::new(Semaphore::new(2));
    let danmaku = Arc::new(Semaphore::new(2));
    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(call) = serde_json::from_str::<Value>(&line) else { continue };
        let Some(id) = call["requestId"].as_u64() else { continue };
        let slots = match call["action"].as_str() {
            Some("play") if call["params"]["prefetch"] == true => &prefetch,
            Some("play") => &playback,
            Some("detail" | "related") => &details,
            Some("search") => &search,
            Some("suggest") => &suggestions,
            Some("seasons") => &seasons,
            Some("offline") => &offline,
            Some("cast.groups" | "feed.page" | "related.works" | "creator.works" | "user.works") => &browse,
            Some("comments") => &comments,
            Some("danmaku") => &danmaku,
            _ => &account,
        };
        let is_social = matches!(call["action"].as_str(), Some("comments" | "danmaku"));
        if is_social {
            let slots = slots.clone();
            let work = core.clone();
            core.rt.spawn(async move {
                let deadline = if call["action"] == "comments" { 8 } else { 20 };
                let result = tokio::time::timeout(Duration::from_secs(deadline), async {
                    let _permit = slots.acquire_owned().await.map_err(|_| "短剧服务已停止")?;
                    handle(&work, &call, id).await
                }).await;
                respond(id, result);
            });
            continue;
        }
        let Ok(permit) = slots.clone().try_acquire_owned() else {
            reply(json!({"requestId": id, "ok": false}));
            continue;
        };
        let work = core.clone();
        core.rt.spawn(async move {
            let timeout = match call["action"].as_str() {
                Some("play" | "detail" | "offline" | "suggest") => 5,
                Some("search" | "seasons") => 8,
                _ => 25,
            };
            let result = tokio::time::timeout(Duration::from_secs(timeout), handle(&work, &call, id)).await;
            drop(permit);
            respond(id, result);
        });
    }
    drop(core);
    shutdown_core();
    Ok(())
}

fn respond(id: u64, result: Result<Result<Value, String>, tokio::time::error::Elapsed>) {
    let response = match result {
        Ok(Ok(data)) => json!({"requestId": id, "ok": true, "data": data}),
        Ok(Err(error)) => {
            let status = if error.starts_with("SESSION_EXPIRED:") { Some(401) }
            else { [401, 403, 429].into_iter().find(|n| error.contains(&format!("HTTP {n}"))) };
            json!({"requestId": id, "ok": false, "status": status})
        }
        Err(_) => json!({"requestId": id, "ok": false, "timeout": true}),
    };
    reply(response);
}
