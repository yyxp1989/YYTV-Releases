mod achievements;
mod account;
mod circles;
mod content;
mod service;
mod social;
mod work;

use account::Mailer;
use axum::{
    extract::{ConnectInfo, DefaultBodyLimit, Path, Request, State},
    http::{header, HeaderMap, StatusCode},
    middleware::{self, Next},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use service::{AccountService, Fault};
use std::{
    env, fs,
    net::{IpAddr, SocketAddr},
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::{Path as FsPath, PathBuf},
    sync::Arc,
};

#[derive(Clone)]
struct Server {
    service: Arc<AccountService>,
    preview_host: Option<String>,
    trusted_proxy: bool,
}

async fn call(
    State(server): State<Server>,
    ConnectInfo(remote): ConnectInfo<SocketAddr>,
    Path(action): Path<String>,
    headers: HeaderMap,
    Json(input): Json<Value>,
) -> impl IntoResponse {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
        .unwrap_or_default()
        .to_owned();
    let ip = if server.trusted_proxy {
        headers
            .get("x-forwarded-for")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse::<IpAddr>().ok())
            .unwrap_or(remote.ip())
    } else {
        remote.ip()
    };
    let ip = ip.to_canonical().to_string();
    let result =
        tokio::task::spawn_blocking(move || server.service.call(&action, &token, &input, &ip))
            .await;
    let (code, value) = match result {
        Ok(Ok(data)) => (StatusCode::OK, data),
        Ok(Err(Fault::User(status, error))) => (
            StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST),
            json!({ "error": error }),
        ),
        _ => (
            StatusCode::INTERNAL_SERVER_ERROR,
            json!({ "error": "网络或服务连接异常，请稍后再试或联系开发者" }),
        ),
    };
    (code, Json(value))
}

async fn preview_guard(State(server): State<Server>, request: Request, next: Next) -> Response {
    let headers = request.headers();
    if let Some(expected) = server.preview_host.as_deref() {
        let host = headers.get(header::HOST).and_then(|v| v.to_str().ok());
        if host != Some(expected)
            || [
                "forwarded",
                "x-forwarded-host",
                "x-forwarded-for",
                "x-forwarded-proto",
                "cf-connecting-ip",
            ]
            .iter()
            .any(|h| headers.contains_key(*h))
        {
            return StatusCode::FORBIDDEN.into_response();
        }
    }
    // The mail page posts same-origin. Electron RPC has no web origin and uses its own token.
    if let Some(origin) = headers.get(header::ORIGIN) {
        if origin.to_str().ok() != Some(server.service.origin.as_str()) {
            return StatusCode::FORBIDDEN.into_response();
        }
    }
    let mut response = next.run(request).await;
    let headers = response.headers_mut();
    headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    headers.insert(header::REFERRER_POLICY, "no-referrer".parse().unwrap());
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, "nosniff".parse().unwrap());
    headers.insert(header::CONTENT_SECURITY_POLICY,
        "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'".parse().unwrap());
    response
}

async fn mail_page(Path(kind): Path<String>) -> Response {
    if !matches!(kind.as_str(), "confirm" | "reset") {
        return StatusCode::NOT_FOUND.into_response();
    }
    Html(include_str!("mail.html")).into_response()
}
async fn mail_js() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8")],
        include_str!("mail.js"),
    )
}
async fn mail_css() -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/css; charset=utf-8")],
        include_str!("mail.css"),
    )
}

fn private_dir(path: &FsPath) -> std::io::Result<()> {
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)?;
    if fs::symlink_metadata(path)?.is_symlink() {
        return Err(std::io::Error::other("资料目录不能使用符号链接"));
    }
    fs::set_permissions(path, fs::Permissions::from_mode(0o700))
}

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let bind: SocketAddr = env::var("YYTV_FRIENDS_BIND")
        .unwrap_or_else(|_| "127.0.0.1:18489".into())
        .parse()?;
    let preview = env::var("YYTV_FRIENDS_PREVIEW").as_deref() == Ok("1");
    let trusted_proxy = env::var("YYTV_FRIENDS_TRUST_PROXY").as_deref() == Ok("1");
    if !bind.ip().is_loopback() || (preview && trusted_proxy) {
        return Err("好友服务只监听回环地址，预览模式不可启用代理".into());
    }
    let data = PathBuf::from(env::var("YYTV_FRIENDS_DATA")?);
    private_dir(&data)?;
    let listener = tokio::net::TcpListener::bind(bind).await?;
    let address = listener.local_addr()?;
    let (origin, mailer) = if preview {
        if env::var_os("YYTV_FRIENDS_PUBLIC_ORIGIN").is_some() {
            return Err("预览模式不可设置公网地址".into());
        }
        let mail = data.join("mail-preview");
        private_dir(&mail)?;
        (format!("http://{address}"), Mailer::Preview(mail))
    } else {
        let origin = url::Url::parse(&env::var("YYTV_FRIENDS_PUBLIC_ORIGIN")?)?;
        if origin.scheme() != "https"
            || origin.host_str().is_none()
            || !origin.username().is_empty()
            || origin.password().is_some()
            || origin.path() != "/"
            || origin.query().is_some()
            || origin.fragment().is_some()
        {
            return Err("公网地址必须是 HTTPS 源地址".into());
        }
        let from = env::var("YYTV_FRIENDS_MAIL_FROM")?;
        if !account::valid_email(&from) {
            return Err("发件人邮箱无效".into());
        }
        (
            origin.origin().ascii_serialization(),
            Mailer::Sendmail {
                program: PathBuf::from(
                    env::var("YYTV_FRIENDS_SENDMAIL")
                        .unwrap_or_else(|_| "/usr/sbin/sendmail".into()),
                ),
                from,
            },
        )
    };
    let server = Server {
        service: Arc::new(AccountService::open(
            &data.join("friends.sqlite"),
            mailer,
            origin,
        )?),
        preview_host: preview.then(|| address.to_string()),
        trusted_proxy,
    };
    let router = Router::new()
        .route("/v1/{action}", post(call))
        .route("/mail/{kind}", get(mail_page))
        .route("/mail/app.js", get(mail_js))
        .route("/mail/app.css", get(mail_css))
        .layer(DefaultBodyLimit::max(32 * 1024))
        .layer(middleware::from_fn_with_state(
            server.clone(),
            preview_guard,
        ))
        .with_state(server);
    println!("YYTV 好友服务 {address}");
    axum::serve(
        listener,
        router.into_make_service_with_connect_info::<SocketAddr>(),
    )
    .await?;
    Ok(())
}
