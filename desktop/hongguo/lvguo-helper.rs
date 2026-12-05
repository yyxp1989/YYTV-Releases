use lvguo_core::config::{CoreInitConfig, UpdateChannelMode, CORE_ABI_VERSION, CORE_VERSION};
use lvguo_core::runtime::{init_core, shutdown_core, AppCore};
use lvguo_core::upstream::account::LocalProgressRow;
use lvguo_core::upstream::content::pick_gear;
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
use std::sync::Arc;
use std::time::Duration;
use tokio::sync::Semaphore;

async fn handle(core: &Arc<AppCore>, call: &Value, request_id: u64) -> Result<Value, String> {
    let params = &call["params"];
    let action = call["action"].as_str().unwrap_or_default();
    match action {
        "offline" => {
            let file = params["file"].as_str().ok_or("离线文件无效")?;
            let path = std::path::Path::new(file);
            let allowed = path.extension().and_then(|s| s.to_str())
                .is_some_and(|s| ["mp4", "m4v", "mov", "webm"].iter().any(|ext| s.eq_ignore_ascii_case(ext)));
            if !path.is_absolute() || !allowed || !tokio::fs::symlink_metadata(path).await.map_err(|_| "离线文件不可读")?.is_file() {
                return Err("离线文件无效".into());
            }
            lvguo_core::media_server::register_yytv_local(request_id, file.to_owned()).await?;
            return Ok(json!({"url": format!("{}/offline/{request_id}", core.media_server.base_url())}));
        }
        "me" | "login.qr.start" | "login.qr.poll" | "login.qr.cancel" | "logout" |
        "favorites.list" | "favorite.set" | "reservations.list" | "reservation.set" => {
            return core.dispatch(action, params.clone()).await;
        }
        "history.cloud" => {
            if !core.user.logged_in() { return Err("SESSION_EXPIRED: 请重新登录".into()); }
            return Ok(json!({"items": core.account.cloud_history(200).await?}));
        }
        "progress.upload" => {
            if !core.user.logged_in() { return Err("SESSION_EXPIRED: 请重新登录".into()); }
            let rows: Vec<LocalProgressRow> = serde_json::from_value(params["rows"].clone()).map_err(|_| "观看进度格式无效")?;
            if rows.len() > 20 { return Err("观看进度数量无效".into()); }
            core.account.upload_progress_rows(&rows).await?;
            return Ok(json!({"ok": true}));
        }
        _ => {}
    }
    let id = params["id"].as_str().unwrap_or_default();
    if id.is_empty() || id.len() > 30 || !id.bytes().all(|b| b.is_ascii_digit()) {
        return Err("短剧编号无效".into());
    }
    match action {
        // Call the catalog directly so browsing never warms the first episode.
        "detail" => serde_json::to_value(core.content.detail("", id).await?)
            .map_err(|_| "短剧目录格式异常".into()),
        "play" => {
            let quality = match params["quality"].as_str() {
                Some(q @ ("1080p" | "720p")) => q,
                _ => "",
            };
            let fresh = params["fresh"].as_bool() == Some(true);
            if fresh { core.media_server.invalidate_vid(id).await; }
            let gears = core.content.play(id, fresh).await?;
            let gear = pick_gear(&gears, quality, 1080).ok_or("本集没有兼容档位")?;
            Ok(json!({
                "url": core.media_server.media_url(id, &gear.definition),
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

fn main() -> Result<(), String> {
    let data_dir = std::env::args().nth(1).ok_or("缺少短剧数据目录")?;
    if std::env::var("YYTV_LVGUO_MEDIA_TOKEN").map_or(true, |value| value.len() != 64) {
        return Err("缺少媒体服务凭据".into());
    }
    let core = init_core(CoreInitConfig {
        data_dir,
        host_kind: "yytv".into(),
        update_mode: Some(UpdateChannelMode::Disabled),
        ..Default::default()
    })?;
    reply(json!({"ready": true, "abi": CORE_ABI_VERSION, "version": CORE_VERSION, "media": core.media_server.base_url()}));

    let details = Arc::new(Semaphore::new(2));
    let playback = Arc::new(Semaphore::new(1));
    let prefetch = Arc::new(Semaphore::new(3));
    let offline = Arc::new(Semaphore::new(8));
    let account = Arc::new(Semaphore::new(1));
    for line in io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        let Ok(call) = serde_json::from_str::<Value>(&line) else { continue };
        let Some(id) = call["requestId"].as_u64() else { continue };
        let slots = match call["action"].as_str() {
            Some("play") if call["params"]["prefetch"] == true => &prefetch,
            Some("play") => &playback,
            Some("detail") => &details,
            Some("offline") => &offline,
            _ => &account,
        };
        let Ok(permit) = slots.clone().try_acquire_owned() else {
            reply(json!({"requestId": id, "ok": false}));
            continue;
        };
        let work = core.clone();
        core.rt.spawn(async move {
            let timeout = if matches!(call["action"].as_str(), Some("play" | "detail" | "offline")) { 5 } else { 25 };
            let result = tokio::time::timeout(Duration::from_secs(timeout), handle(&work, &call, id)).await;
            let response = match result {
                Ok(Ok(data)) => json!({"requestId": id, "ok": true, "data": data}),
                Ok(Err(error)) => {
                    let status = if error.starts_with("SESSION_EXPIRED:") { Some(401) }
                    else { [401, 403, 429].into_iter().find(|n| error.contains(&format!("HTTP {n}"))) };
                    json!({"requestId": id, "ok": false, "status": status})
                }
                Err(_) => json!({"requestId": id, "ok": false}),
            };
            drop(permit);
            reply(response);
        });
    }
    drop(core);
    shutdown_core();
    Ok(())
}
