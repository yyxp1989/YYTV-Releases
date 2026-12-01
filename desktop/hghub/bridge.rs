use http_body_util::{BodyExt, Full, Limited};
use hyper::{
    body::{Bytes, Incoming},
    http::response::Builder,
    service::service_fn,
    Method, Request, Response, StatusCode,
};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use std::{collections::HashMap, convert::Infallible, sync::Mutex, time::Duration};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder};
use tokio::{
    net::TcpListener,
    sync::{oneshot, Semaphore},
};

const WEB_ORIGIN: &str = "https://hghub.localhost";
type Reply = oneshot::Sender<Result<Value, Value>>;
type Body = Full<Bytes>;

#[derive(Default)]
struct Pending(Mutex<HashMap<u64, Reply>>);

pub fn setup(app: &mut tauri::App) -> Result<(), Box<dyn std::error::Error>> {
    let key = std::env::var("HG_EMBED_KEY")?;
    if key.len() != 64 || !key.bytes().all(|c| c.is_ascii_hexdigit()) {
        return Err("Invalid HGhub host key".into());
    }
    app.manage(Pending::default());
    let worker =
        WebviewWindowBuilder::new(app, "main", WebviewUrl::App("embed-worker.html".into()))
            .visible(false)
            .focused(false)
            .build()?;
    worker.on_window_event(|event| {
        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
            api.prevent_close();
        }
    });
    let handle = app.handle().clone();
    tauri::async_runtime::spawn(async move {
        let Ok(listener) = TcpListener::bind("127.0.0.1:0").await else {
            return;
        };
        let Ok(address) = listener.local_addr() else {
            return;
        };
        println!("HG_EMBED_PORT={}", address.port());
        let permits = std::sync::Arc::new(Semaphore::new(48));
        while let Ok((stream, _)) = listener.accept().await {
            let Ok(permit) = permits.clone().try_acquire_owned() else {
                continue;
            };
            let (app, key) = (handle.clone(), key.clone());
            tauri::async_runtime::spawn(async move {
                let _permit = permit;
                let service = service_fn(move |request| {
                    let (app, key) = (app.clone(), key.clone());
                    async move { Ok::<_, Infallible>(route(app, &key, request).await) }
                });
                let _ = tokio::time::timeout(
                    Duration::from_secs(75),
                    hyper::server::conn::http1::Builder::new()
                        .keep_alive(false)
                        .serve_connection(TokioIo::new(stream), service),
                )
                .await;
            });
        }
    });
    // A closed host pipe also terminates the module after a host crash.
    std::thread::spawn(|| {
        use std::io::Read;
        let _ = std::io::stdin().read(&mut [0u8; 1]);
        std::process::exit(0);
    });
    Ok(())
}

#[tauri::command]
pub fn embed_reply(app: AppHandle, id: u64, ok: bool, value: Value) {
    if let Some(sender) = app.state::<Pending>().0.lock().unwrap().remove(&id) {
        let _ = sender.send(if ok { Ok(value) } else { Err(value) });
    }
}

#[tauri::command]
pub fn embed_ready(app: AppHandle) {
    app.manage(WorkerReady);
}
struct WorkerReady;

async fn invoke(app: &AppHandle, request: Request<Incoming>) -> Response<Body> {
    if app.try_state::<WorkerReady>().is_none() {
        return plain(StatusCode::SERVICE_UNAVAILABLE, "HGhub is starting");
    }
    let Some(worker) = app.get_webview_window("main") else {
        return plain(StatusCode::SERVICE_UNAVAILABLE, "HGhub is unavailable");
    };
    let Ok(bytes) = Limited::new(request.into_body(), 512 * 1024)
        .collect()
        .await
    else {
        return plain(StatusCode::PAYLOAD_TOO_LARGE, "Invalid request size");
    };
    let Ok(payload) = serde_json::from_slice::<Value>(&bytes.to_bytes()) else {
        return plain(StatusCode::BAD_REQUEST, "Invalid request");
    };
    let Some(command) = payload["command"].as_str() else {
        return plain(StatusCode::BAD_REQUEST, "Invalid command");
    };
    let allowed = command.starts_with("api_")
        || command.starts_with("line_")
        || command.starts_with("playback_log_")
        || command.starts_with("proxy_")
        || matches!(
            command,
            "app_boot"
                | "security_set"
                | "debug_log"
                | "net_diag"
                | "check_update"
                | "open_url"
                | "set_orientation"
                | "set_text_interaction"
                | "cache_stats"
                | "cache_clear"
                | "cache_set_limit"
                | "media_http_origin"
                | "media_rx_bytes"
                | "source_state"
                | "source_import"
                | "source_resolve_import"
                | "source_import_subscription"
                | "source_probe_subscription"
                | "source_activate"
                | "source_rollback"
                | "source_remove"
                | "source_remove_many"
                | "source_set_allow_untrusted"
                | "source_export_share_code"
                | "source_check_update"
                | "source_test"
                | "source_take_deep_link"
        );
    if !allowed {
        return plain(StatusCode::FORBIDDEN, "Unsupported command");
    }

    static NEXT_ID: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
    let id = NEXT_ID.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let (sender, receiver) = oneshot::channel();
    let pending = app.state::<Pending>();
    pending.0.lock().unwrap().insert(id, sender);
    let script = format!(
        "window.hgInvoke({id},{},{})",
        json!(command),
        payload["args"]
    );
    let result = match worker.eval(script) {
        Ok(()) => tokio::time::timeout(Duration::from_secs(55), receiver)
            .await
            .ok()
            .and_then(Result::ok),
        Err(_) => None,
    };
    pending.0.lock().unwrap().remove(&id);
    let envelope = match result {
        Some(Ok(result)) => json!({ "ok": true, "result": result }),
        Some(Err(error)) => json!({ "ok": false, "error": error }),
        None => json!({ "ok": false, "error": "HGhub 请求超时，请重试" }),
    };
    response(
        Response::builder().header("content-type", "application/json"),
        envelope.to_string(),
    )
}

async fn route(app: AppHandle, key: &str, req: Request<Incoming>) -> Response<Body> {
    if req
        .headers()
        .get("x-yy-hg-key")
        .and_then(|v| v.to_str().ok())
        != Some(key)
    {
        return plain(StatusCode::FORBIDDEN, "Host key required");
    }
    let path = req.uri().path();
    if req.method() == Method::POST && path == "/invoke" {
        return invoke(&app, req).await;
    }
    if req.method() != Method::GET && req.method() != Method::HEAD {
        return plain(StatusCode::METHOD_NOT_ALLOWED, "Unsupported method");
    }
    if path == "/ready" {
        return if app.try_state::<WorkerReady>().is_some() {
            plain(StatusCode::OK, "Ready")
        } else {
            plain(StatusCode::SERVICE_UNAVAILABLE, "Starting")
        };
    }
    if let Some(media) = path.strip_prefix("/media") {
        if !matches!(media, "/img" | "/hls" | "/seg") {
            return plain(StatusCode::NOT_FOUND, "Unknown media route");
        }
        let range = if req.method() == Method::GET
            && !req.headers().contains_key("If-Range")
            && req.headers().get_all("range").iter().count() == 1
        {
            req.headers().get("range").and_then(|v| v.to_str().ok())
        } else {
            None
        };
        let view = req
            .headers()
            .get("x-yy-hg-view")
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        if view.len() != 64 || !view.bytes().all(|c| c.is_ascii_hexdigit()) {
            return plain(StatusCode::FORBIDDEN, "HGhub view required");
        }
        let prefix = format!("{WEB_ORIGIN}/media/{view}");
        let (parts, body) =
            crate::media::handle(media, req.uri().query().unwrap_or(""), &prefix, range)
                .await
                .into_parts();
        let mut out = Response::from_parts(
            parts,
            Full::new(if req.method() == Method::HEAD {
                Bytes::new()
            } else {
                Bytes::from(body)
            }),
        );
        for name in ["access-control-allow-origin", "set-cookie", "location"] {
            out.headers_mut().remove(name);
        }
        return out;
    }
    let path = if path == "/" { "/index.html" } else { path };
    if path.starts_with("/embed-worker") {
        return plain(StatusCode::NOT_FOUND, "Unknown resource");
    }
    let Some(asset) = app.asset_resolver().get(path.to_owned()) else {
        return plain(StatusCode::NOT_FOUND, "Unknown resource");
    };
    let builder = Response::builder().header("content-type", asset.mime_type())
        .header("content-security-policy", "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors https://libretv.localhost")
        .header("x-content-type-options", "nosniff").header("referrer-policy", "no-referrer");
    response(
        builder,
        if req.method() == Method::HEAD {
            Bytes::new()
        } else {
            Bytes::copy_from_slice(asset.bytes())
        },
    )
}

fn plain(status: StatusCode, body: &'static str) -> Response<Body> {
    response(
        Response::builder()
            .status(status)
            .header("content-type", "text/plain; charset=utf-8"),
        body,
    )
}

fn response(builder: Builder, data: impl Into<Bytes>) -> Response<Body> {
    builder.body(Full::new(data.into())).unwrap()
}
