use crate::{
    book_css, book_fetch, book_json, book_xpath, image_decode, manifest, media_probe, network,
    recommendations,
};
use bytes::Bytes;
use futures_util::TryStreamExt;
use http_body_util::{combinators::UnsyncBoxBody, BodyExt, Full, Limited, StreamBody};
use hyper::{
    body::{Frame, Incoming},
    header::{HeaderMap, HeaderValue, ACCEPT, ACCEPT_LANGUAGE, CONTENT_TYPE, LOCATION, SET_COOKIE},
    server::conn::http1,
    service::service_fn,
    Method, Request, Response, StatusCode,
};
use hyper_util::rt::{TokioIo, TokioTimer};
use reqwest::Client;
use std::{
    convert::Infallible, io, os::unix::fs::PermissionsExt, path::Path, sync::Arc, time::Duration,
};
use tokio::{net::UnixListener, sync::Semaphore};
use url::{form_urlencoded, Url};

type Body = UnsyncBoxBody<Bytes, io::Error>;
const BOOK_BODY_CONCURRENCY: usize = 6;

#[derive(Clone)]
struct Upstream {
    public: Client,
    private_live: Option<Client>,
    rating_jobs: Arc<Semaphore>,
    book_jobs: Arc<Semaphore>,
    book_bodies: Arc<Semaphore>,
    image_jobs: Arc<Semaphore>,
}

pub fn bind(path: &Path) -> io::Result<UnixListener> {
    let listener = UnixListener::bind(path)?;
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o600))?;
    Ok(listener)
}

pub async fn serve(listener: UnixListener, public: Client, private_live: Option<Client>) {
    let clients = Upstream {
        public,
        private_live,
        rating_jobs: Arc::new(Semaphore::new(1)),
        book_jobs: Arc::new(Semaphore::new(3)),
        book_bodies: Arc::new(Semaphore::new(BOOK_BODY_CONCURRENCY)),
        image_jobs: Arc::new(Semaphore::new(2)),
    };
    let limit = Arc::new(Semaphore::new(80));
    loop {
        let Ok(slot) = limit.clone().acquire_owned().await else {
            return;
        };
        let Ok((socket, _)) = listener.accept().await else {
            return;
        };
        let clients = clients.clone();
        tokio::spawn(async move {
            let _slot = slot;
            let _ = http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(10))
                .max_buf_size(64 * 1024)
                .serve_connection(
                    TokioIo::new(socket),
                    service_fn(|request| {
                        let clients = clients.clone();
                        async move { Ok::<_, Infallible>(handle(request, clients).await) }
                    }),
                )
                .await;
        });
    }
}

fn full(bytes: impl Into<Bytes>) -> Body {
    Full::new(bytes.into())
        .map_err(|never| match never {})
        .boxed_unsync()
}

fn error(status: StatusCode, message: &'static str) -> Response<Body> {
    Response::builder()
        .status(status)
        .body(full(message))
        .unwrap()
}

async fn handle(request: Request<Incoming>, clients: Upstream) -> Response<Body> {
    match request.uri().path() {
        "/upstream" => upstream(request, clients).await,
        "/media/probe" if request.method() == Method::POST => {
            let Ok(data) = Limited::new(request.into_body(), 32 * 1024).collect().await else {
                return error(StatusCode::PAYLOAD_TOO_LARGE, "媒体探测请求过大");
            };
            let Ok(probe) = serde_json::from_slice(&data.to_bytes()) else {
                return error(StatusCode::BAD_REQUEST, "媒体探测参数无效");
            };
            let reply = media_probe::probe(&clients.public, probe).await;
            Response::builder()
                .header(CONTENT_TYPE, "application/json")
                .body(full(serde_json::to_vec(&reply).unwrap()))
                .unwrap()
        }
        "/recommend/merge" if request.method() == Method::POST => {
            let Ok(data) = Limited::new(request.into_body(), 8 * 1024 * 1024)
                .collect()
                .await
            else {
                return error(StatusCode::PAYLOAD_TOO_LARGE, "推荐数据过大");
            };
            let Ok(items) = serde_json::from_slice::<Vec<_>>(&data.to_bytes()) else {
                return error(StatusCode::BAD_REQUEST, "推荐数据无效");
            };
            if items.len() > 5000 {
                return error(StatusCode::PAYLOAD_TOO_LARGE, "推荐条目过多");
            }
            match serde_json::to_vec(&recommendations::merge(items)) {
                Ok(json) => Response::builder()
                    .header(CONTENT_TYPE, "application/json")
                    .body(full(json))
                    .unwrap(),
                Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "无法聚合推荐"),
            }
        }
        "/recommend/imdb" if request.method() == Method::POST => {
            imdb(request, clients.rating_jobs).await
        }
        "/library/css" | "/library/json" | "/library/xpath" if request.method() == Method::POST => {
            library_page(request, clients.book_jobs).await
        }
        "/library/fetch" if request.method() == Method::POST => {
            fetch_library_page(request, clients).await
        }
        "/library/image" if request.method() == Method::POST => {
            fetch_library_image(request, clients).await
        }
        _ => error(StatusCode::NOT_FOUND, "无效的本地服务操作"),
    }
}

async fn fetch_library_image(request: Request<Incoming>, clients: Upstream) -> Response<Body> {
    let (parts, body) = request.into_parts();
    let Ok(data) = Limited::new(body, 24 * 1024).collect().await else {
        return error(StatusCode::PAYLOAD_TOO_LARGE, "漫画图片地址过大");
    };
    let Ok(url) = serde_json::from_slice::<String>(&data.to_bytes()) else {
        return error(StatusCode::BAD_REQUEST, "漫画图片地址无效");
    };
    let (response, mut result) = match book_upstream(&clients.public, &url, &parts.headers).await {
        Ok(pair) => pair,
        Err(message) => return error(StatusCode::BAD_GATEWAY, message),
    };
    if !response.status().is_success() || matches!(response.status().as_u16(), 204 | 205) {
        return result
            .header("x-yytv-book-page", "raw")
            .body(full(Bytes::new()))
            .unwrap();
    }
    let authenticated = response.headers().contains_key(SET_COOKIE);
    let Ok(slot) = clients.image_jobs.acquire_owned().await else {
        return error(StatusCode::SERVICE_UNAVAILABLE, "图书解析服务正在停止");
    };
    let data = match network::read_bytes(response, 16 * 1024 * 1024).await {
        Ok(bytes) => bytes,
        Err("点播源返回内容过大") => {
            return error(StatusCode::PAYLOAD_TOO_LARGE, "漫画图片超过 16 MB 限制")
        }
        Err(message) => return error(StatusCode::BAD_GATEWAY, message),
    };
    let validated = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        let kind = if authenticated {
            None
        } else {
            image_decode::validate(&data, 12_000_000)
        };
        (data, kind)
    })
    .await;
    match validated {
        Ok((data, kind)) => {
            if let Some(kind) = kind {
                result
                    .headers_mut()
                    .unwrap()
                    .insert(CONTENT_TYPE, HeaderValue::from_static(kind));
            }
            result
                .header(
                    "x-yytv-book-page",
                    if kind.is_some() { "image" } else { "raw" },
                )
                .body(full(data))
                .unwrap()
        }
        Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "漫画图片验证失败"),
    }
}

async fn book_upstream(
    client: &Client,
    url: &str,
    incoming: &HeaderMap,
) -> Result<(reqwest::Response, http::response::Builder), &'static str> {
    let mut headers = HeaderMap::new();
    headers.insert(ACCEPT, HeaderValue::from_static("*/*"));
    headers.insert(ACCEPT_LANGUAGE, HeaderValue::from_static("*"));
    for name in ["user-agent", "referer", "accept", "accept-language"] {
        if let Some(value) = incoming.get(name) {
            headers.insert(name, value.clone());
        }
    }
    let response = network::book_hop(client, url, headers).await?;
    let mut result = Response::builder().status(response.status());
    for name in [CONTENT_TYPE, LOCATION, SET_COOKIE] {
        for value in response.headers().get_all(&name) {
            result = result.header(&name, value.clone());
        }
    }
    Ok((response, result))
}

async fn fetch_library_page(request: Request<Incoming>, clients: Upstream) -> Response<Body> {
    let (parts, body) = request.into_parts();
    let Ok(Ok(data)) = tokio::time::timeout(
        Duration::from_secs(3),
        Limited::new(body, 128 * 1024).collect(),
    )
    .await
    else {
        return error(StatusCode::PAYLOAD_TOO_LARGE, "书源解析规则过大");
    };
    let Ok(plan) = serde_json::from_slice::<book_fetch::Plan>(&data.to_bytes()) else {
        return error(StatusCode::BAD_REQUEST, "书源解析规则无效");
    };
    // Keep the request limit separate from the CPU queue so network I/O can overlap parsing.
    let Ok(_body_slot) = clients.book_bodies.acquire_owned().await else {
        return error(StatusCode::SERVICE_UNAVAILABLE, "图书解析服务正在停止");
    };
    let (response, result) = match book_upstream(&clients.public, &plan.url, &parts.headers).await {
        Ok(pair) => pair,
        Err(message) => return error(StatusCode::BAD_GATEWAY, message),
    };
    let status = response.status();
    let original_headers = response.headers();
    // Node owns redirects and the book session. Preserve each Set-Cookie header
    // and let subsequent hops use the existing cookie-aware transport.
    let response_has_cookies = original_headers.contains_key(SET_COOKIE);
    let content_type = original_headers
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_owned();
    if !status.is_success() || matches!(status.as_u16(), 204 | 205) {
        return result
            .header("x-yytv-book-page", "raw")
            .body(full(Bytes::new()))
            .unwrap();
    }
    let bytes = match network::read_bytes(response, book_fetch::MAX_BODY).await {
        Ok(bytes) => bytes,
        Err("点播源返回内容过大") => {
            return error(StatusCode::PAYLOAD_TOO_LARGE, "书源响应超过大小限制")
        }
        Err(message) => return error(StatusCode::BAD_GATEWAY, message),
    };
    let page = if response_has_cookies {
        book_fetch::Page::Raw(bytes)
    } else {
        let Ok(slot) = clients.book_jobs.acquire_owned().await else {
            return error(StatusCode::SERVICE_UNAVAILABLE, "图书解析服务正在停止");
        };
        match tokio::task::spawn_blocking(move || {
            let _slot = slot;
            book_fetch::parse(plan, bytes, &content_type)
        })
        .await
        {
            Ok(page) => page,
            Err(_) => return error(StatusCode::INTERNAL_SERVER_ERROR, "书源解析失败"),
        }
    };
    match page {
        book_fetch::Page::Parsed(data) => result
            .header("x-yytv-book-page", "parsed")
            .body(full(data))
            .unwrap(),
        book_fetch::Page::Raw(data) => result
            .header("x-yytv-book-page", "raw")
            .body(full(data))
            .unwrap(),
    }
}

async fn library_page(request: Request<Incoming>, jobs: Arc<Semaphore>) -> Response<Body> {
    let parser = match request.uri().path() {
        "/library/json" => book_json::parse_json,
        "/library/xpath" => book_xpath::parse_json,
        _ => book_css::parse_json,
    };
    let Ok(slot) = jobs.acquire_owned().await else {
        return error(StatusCode::SERVICE_UNAVAILABLE, "图书解析服务正在停止");
    };
    let data = match tokio::time::timeout(
        Duration::from_secs(3),
        Limited::new(request.into_body(), 9 * 1024 * 1024).collect(),
    )
    .await
    {
        Ok(Ok(data)) => data.to_bytes(),
        _ => return error(StatusCode::PAYLOAD_TOO_LARGE, "图书解析数据不可用"),
    };
    let result = tokio::task::spawn_blocking(move || {
        let _slot = slot;
        let output = parser(&data)?;
        (output.len() <= 8 * 1024 * 1024).then_some(output)
    })
    .await;
    match result {
        Ok(Some(output)) => Response::builder()
            .header(CONTENT_TYPE, "application/json")
            .body(full(output))
            .unwrap(),
        _ => error(
            StatusCode::UNPROCESSABLE_ENTITY,
            "书源规则交由兼容解析器处理",
        ),
    }
}

async fn imdb(request: Request<Incoming>, queue: Arc<Semaphore>) -> Response<Body> {
    let Some(directory) = std::env::var_os("LIBRETV_METADATA_DIR") else {
        return error(StatusCode::NOT_FOUND, "评分目录未配置");
    };
    let Ok(data) = Limited::new(request.into_body(), 16 * 1024).collect().await else {
        return error(StatusCode::PAYLOAD_TOO_LARGE, "评分请求过大");
    };
    let Ok(ids) = serde_json::from_slice::<Vec<String>>(&data.to_bytes()) else {
        return error(StatusCode::BAD_REQUEST, "评分请求无效");
    };
    if ids.len() > 128
        || ids.iter().any(|id| {
            !id.strip_prefix("tt").is_some_and(|n| {
                (7..=10).contains(&n.len()) && n.bytes().all(|b| b.is_ascii_digit())
            })
        })
    {
        return error(StatusCode::BAD_REQUEST, "评分标识无效");
    }
    let path = Path::new(&directory).join("imdb-title.ratings.tsv.gz");
    let index = std::env::var_os("LIBRETV_IMDB_INDEX_DIR").unwrap_or(directory);
    let Ok(slot) = queue.acquire_owned().await else {
        return error(StatusCode::SERVICE_UNAVAILABLE, "评分服务正在停止");
    };
    match tokio::task::spawn_blocking(move || {
        let _slot = slot;
        recommendations::imdb_ratings(&path, Path::new(&index), ids)
    })
    .await
    {
        Ok(Ok(items)) => match serde_json::to_vec(&items) {
            Ok(json) => Response::builder()
                .header(CONTENT_TYPE, "application/json")
                .body(full(json))
                .unwrap(),
            Err(_) => error(StatusCode::INTERNAL_SERVER_ERROR, "无法生成评分"),
        },
        _ => error(StatusCode::BAD_GATEWAY, "IMDb 评分索引读取失败"),
    }
}

async fn upstream(request: Request<Incoming>, clients: Upstream) -> Response<Body> {
    let query: std::collections::HashMap<_, _> =
        form_urlencoded::parse(request.uri().query().unwrap_or("").as_bytes()).collect();
    let Some(address) = query
        .get("url")
        .filter(|url| url.len() <= 16_384)
        .map(|url| url.to_string())
    else {
        return error(StatusCode::BAD_REQUEST, "上游地址无效");
    };
    let scope = query.get("scope").map(|s| s.as_ref()).unwrap_or("");
    let rewrite = scope == "media" || scope == "live";
    let live_manifest = scope == "live";
    let live = matches!(scope, "live" | "live-data");
    let private = live && clients.private_live.is_some();
    let client = if private {
        clients.private_live.as_ref().unwrap()
    } else {
        &clients.public
    };
    let timeout = Duration::from_millis(
        query
            .get("timeout")
            .and_then(|x| x.parse::<u64>().ok())
            .unwrap_or(8000)
            .clamp(1, 60_000),
    );
    let method = request.method().clone();
    if !matches!(scope, "data" | "live" | "live-data" | "media")
        || !(matches!(method, Method::GET | Method::HEAD)
            || scope == "data" && method == Method::POST)
    {
        return error(StatusCode::METHOD_NOT_ALLOWED, "不支持的上游请求");
    }
    let mut headers = HeaderMap::new();
    for name in [
        "user-agent",
        "referer",
        "accept",
        "range",
        "accept-encoding",
        "content-type",
    ] {
        if let Some(value) = request.headers().get(name) {
            headers.insert(name, value.clone());
        }
    }
    let body = if method == Method::POST {
        let Ok(data) = Limited::new(request.into_body(), 128 * 1024)
            .collect()
            .await
        else {
            return error(StatusCode::PAYLOAD_TOO_LARGE, "上游请求过大");
        };
        Some(data.to_bytes())
    } else {
        None
    };
    let result = tokio::time::timeout(
        timeout,
        network::open(client, &address, method.clone(), headers, body, private),
    )
    .await;
    let (response, final_url) = match result {
        Ok(Ok(value)) => value,
        Ok(Err(message)) => return error(StatusCode::BAD_GATEWAY, message),
        Err(_) => return error(StatusCode::GATEWAY_TIMEOUT, "上游连接超时"),
    };
    let status = response.status();
    let mut result = Response::builder().status(status).header(
        "x-yytv-final-url",
        HeaderValue::from_str(final_url.as_str()).unwrap(),
    );
    for name in [
        "content-type",
        "content-range",
        "accept-ranges",
        "content-encoding",
        "content-length",
        "etag",
        "last-modified",
    ] {
        if let Some(value) = response.headers().get(name) {
            result = result.header(name, value);
        }
    }
    if method == Method::HEAD || matches!(status.as_u16(), 204 | 205 | 304) {
        return result.body(full(Bytes::new())).unwrap();
    }
    let content_type = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|h| h.to_str().ok())
        .unwrap_or("");
    let manifest = rewrite
        && (!live_manifest || status.is_success())
        && (content_type.contains("mpegurl")
            || content_type.contains("x-mpegurl")
            || Url::parse(&address)
                .is_ok_and(|url| url.path().to_ascii_lowercase().ends_with(".m3u8")));
    if manifest {
        let bytes =
            match tokio::time::timeout(timeout, network::read_bytes(response, 8 * 1024 * 1024))
                .await
            {
                Ok(Ok(bytes)) => bytes,
                Ok(Err(message)) => return error(StatusCode::BAD_GATEWAY, message),
                Err(_) => return error(StatusCode::GATEWAY_TIMEOUT, "播放列表读取超时"),
            };
        let bytes = bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes);
        let output = manifest::rewrite(&String::from_utf8_lossy(bytes), &final_url, live_manifest);
        return Response::builder()
            .status(status)
            .header("x-yytv-final-url", final_url.as_str())
            .header("x-yytv-hls", "1")
            .header(CONTENT_TYPE, "application/vnd.apple.mpegurl")
            .body(full(output))
            .unwrap();
    }
    let stream = response
        .bytes_stream()
        .map_ok(Frame::data)
        .map_err(io::Error::other);
    result.body(StreamBody::new(stream).boxed_unsync()).unwrap()
}

#[cfg(test)]
mod book_gateway_tests {
    use super::*;

    #[tokio::test]
    async fn queues_book_requests_before_fetching_more_bodies() {
        let source = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = source.local_addr().unwrap();
        let release = Arc::new(Semaphore::new(0));
        let (arrived, mut upstream) = tokio::sync::mpsc::channel(BOOK_BODY_CONCURRENCY + 1);
        let upstream_server = tokio::spawn({
            let release = release.clone();
            async move {
                loop {
                    let (socket, _) = source.accept().await.unwrap();
                    let (arrived, release) = (arrived.clone(), release.clone());
                    tokio::spawn(async move {
                        let service = service_fn(move |_: Request<Incoming>| {
                            let (arrived, release) = (arrived.clone(), release.clone());
                            async move {
                                arrived.send(()).await.unwrap();
                                release.acquire().await.unwrap().forget();
                                Ok::<_, Infallible>(Response::new(Full::new(Bytes::from_static(
                                    b"<li><a href='b'>Second</a></li><li><a href='a'>First</a></li>",
                                ))))
                            }
                        });
                        let _ = http1::Builder::new()
                            .serve_connection(TokioIo::new(socket), service)
                            .await;
                    });
                }
            }
        });

        let work = tempfile::tempdir().unwrap();
        let socket = work.path().join("test.sock");
        let resolver = Client::builder()
            .no_proxy()
            .resolve("book.example", address)
            .build()
            .unwrap();
        let gateway = tokio::spawn(serve(bind(&socket).unwrap(), resolver, None));
        let client = Client::builder().unix_socket(socket).build().unwrap();
        let plan = serde_json::json!({
            "url": format!("http://book.example:{}/catalog", address.port()),
            "htmlMode": "css", "json": false, "fields": {},
            "rows": { "rule": "li", "limit": 10, "fields": { "url": { "rule": "a@href" } } }
        })
        .to_string();

        let mut pending = tokio::task::JoinSet::new();
        for _ in 0..=BOOK_BODY_CONCURRENCY {
            let request = client
                .post("http://localhost/library/fetch")
                .body(plan.clone());
            pending.spawn(async move {
                let response = request.send().await.unwrap().error_for_status().unwrap();
                assert_eq!(response.headers()["x-yytv-book-page"], "parsed");
                let result: serde_json::Value =
                    serde_json::from_slice(&response.bytes().await.unwrap()).unwrap();
                assert_eq!(
                    result["rows"],
                    serde_json::json!([{ "url": "b" }, { "url": "a" }])
                );
            });
        }
        tokio::time::timeout(Duration::from_secs(3), async {
            for _ in 0..BOOK_BODY_CONCURRENCY {
                assert!(upstream.recv().await.is_some());
            }
        })
        .await
        .unwrap();
        assert!(
            tokio::time::timeout(Duration::from_millis(100), upstream.recv())
                .await
                .is_err()
        );
        release.add_permits(BOOK_BODY_CONCURRENCY + 1);
        tokio::time::timeout(Duration::from_secs(3), async {
            while let Some(result) = pending.join_next().await {
                result.unwrap();
            }
        })
        .await
        .unwrap();
        gateway.abort();
        upstream_server.abort();
    }
}
