use crate::lan_auth::{Auth, Password};
use bytes::Bytes;
use http::{
    header::{HeaderName, HeaderValue},
    uri::Authority,
};
use http_body_util::{combinators::UnsyncBoxBody, BodyExt, Full, Limited};
use hyper::{
    body::Incoming, client::conn::http1 as client_http1, server::conn::http1, HeaderMap, Method,
    Request, Response, StatusCode, Uri,
};
use hyper_util::{
    client::legacy::{connect::HttpConnector, Client},
    rt::{TokioExecutor, TokioIo, TokioTimer},
};
use percent_encoding::percent_decode_str;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    convert::Infallible,
    future::Future,
    io,
    net::{IpAddr, Ipv4Addr},
    path::PathBuf,
    pin::Pin,
    sync::{Arc, Mutex},
    task::{Context, Poll},
    time::{Duration, Instant},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::{TcpListener, UnixStream},
    sync::Semaphore,
};
use url::Url;

type Body = UnsyncBoxBody<Bytes, io::Error>;
type Reply = Response<Body>;
type Result<T> = std::result::Result<T, StatusCode>;
const VOD: [&str; 3] = ["movie", "tv", "anime"];
const MAX_JSON: usize = 128 * 1024;
const STREAM_IDLE: Duration = Duration::from_secs(120);
const HOP: &[&str] = &[
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Startup {
    port: u16,
    secret: String,
    password: Option<Password>,
    categories: Vec<String>,
    backend_origin: String,
    backend_cookie: String,
    bridge: PathBuf,
    bridge_key: String,
}

struct Server {
    port: u16,
    auth: Auth,
    categories: Vec<String>,
    backend: String,
    backend_host: HeaderValue,
    backend_cookie: HeaderValue,
    client: Client<HttpConnector, Body>,
    bridge: PathBuf,
    bridge_key: HeaderValue,
    addresses: Mutex<Option<(Instant, Vec<Ipv4Addr>)>>,
}

struct BridgeConnection<T>(tokio::task::JoinHandle<T>);
impl<T> Drop for BridgeConnection<T> {
    fn drop(&mut self) {
        self.0.abort();
    }
}

struct IdleBody {
    body: Incoming,
    timeout: Pin<Box<tokio::time::Sleep>>,
}

impl hyper::body::Body for IdleBody {
    type Data = Bytes;
    type Error = io::Error;

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<io::Result<hyper::body::Frame<Bytes>>>> {
        match Pin::new(&mut self.body).poll_frame(cx) {
            Poll::Ready(frame) => {
                self.timeout
                    .as_mut()
                    .reset(tokio::time::Instant::now() + STREAM_IDLE);
                Poll::Ready(frame.map(|frame| frame.map_err(io::Error::other)))
            }
            Poll::Pending if self.timeout.as_mut().poll(cx).is_ready() => Poll::Ready(Some(Err(
                io::Error::new(io::ErrorKind::TimedOut, "局域网传输超时"),
            ))),
            Poll::Pending => Poll::Pending,
        }
    }

    fn is_end_stream(&self) -> bool {
        self.body.is_end_stream()
    }
    fn size_hint(&self) -> hyper::body::SizeHint {
        self.body.size_hint()
    }
}

fn local_ipv4(ip: Ipv4Addr) -> bool {
    matches!(
        ip.octets(),
        [127 | 10, ..] | [192, 168, ..] | [172, 16..=31, ..] | [169, 254, ..] | [100, 64..=127, ..]
    )
}

fn loopback_backend(text: &str) -> Option<HeaderValue> {
    let url = Url::parse(text).ok()?;
    if url.scheme() != "http"
        || url.host_str() != Some("127.0.0.1")
        || !url.path().eq("/")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    HeaderValue::from_str(&format!("127.0.0.1:{}", url.port()?)).ok()
}

impl Server {
    fn new(config: Startup) -> Option<Self> {
        let backend_host = loopback_backend(&config.backend_origin)?;
        let backend = format!("http://{}", backend_host.to_str().ok()?);
        let mut connector = HttpConnector::new();
        connector.set_connect_timeout(Some(Duration::from_secs(3)));
        let client = Client::builder(TokioExecutor::new())
            .pool_idle_timeout(Duration::from_secs(30))
            .pool_max_idle_per_host(32)
            .build(connector);
        Some(Self {
            port: config.port,
            categories: config.categories,
            auth: Auth::new(config.secret, config.password),
            backend,
            backend_host,
            client,
            backend_cookie: HeaderValue::from_str(&config.backend_cookie).ok()?,
            bridge: config.bridge,
            bridge_key: HeaderValue::from_str(&config.bridge_key).ok()?,
            addresses: Mutex::default(),
        })
    }

    fn enabled(&self, kind: &str) -> bool {
        self.categories.iter().any(|v| v == kind)
    }

    fn accepts_host(&self, authority: &Authority) -> bool {
        if authority.port_u16() != Some(self.port) {
            return false;
        }
        let hostname = authority.host();
        if hostname.eq_ignore_ascii_case("localhost") || hostname == "127.0.0.1" {
            return true;
        }
        let Ok(ip) = hostname.parse::<Ipv4Addr>() else {
            return false;
        };
        if !local_ipv4(ip) {
            return false;
        }
        let mut addresses = self.addresses.lock().unwrap();
        let list =
            addresses.get_or_insert_with(|| (Instant::now() - Duration::from_secs(2), Vec::new()));
        if list.0.elapsed() >= Duration::from_secs(1) {
            list.0 = Instant::now();
            list.1 = if_addrs::get_if_addrs()
                .unwrap_or_default()
                .into_iter()
                .filter(|interface| !interface.is_loopback())
                .filter_map(|interface| match interface.ip() {
                    IpAddr::V4(addr) => Some(addr),
                    _ => None,
                })
                .collect();
        }
        list.1.contains(&ip)
    }

    async fn call_bridge(&self, input: Value) -> Option<Value> {
        tokio::time::timeout(Duration::from_secs(18), async {
            let socket = UnixStream::connect(&self.bridge).await.ok()?;
            let (mut send, connection) =
                client_http1::handshake(TokioIo::new(socket)).await.ok()?;
            let _connection = BridgeConnection(tokio::spawn(connection));
            let request = Request::post("/")
                .header("host", "localhost")
                .header("connection", "close")
                .header("content-type", "application/json")
                .header("x-yytv-lan-bridge", self.bridge_key.clone())
                .body(full(serde_json::to_vec(&input).ok()?))
                .ok()?;
            let response = send.send_request(request).await.ok()?;
            if !response.status().is_success() {
                return None;
            }
            let data = Limited::new(response.into_body(), 48 * 1024 * 1024)
                .collect()
                .await
                .ok()?;
            serde_json::from_slice(&data.to_bytes()).ok()
        })
        .await
        .ok()
        .flatten()
    }

    async fn proxy(
        &self,
        method: Method,
        path: &str,
        headers: HeaderMap,
        body: Body,
        seconds: u64,
    ) -> Option<Response<Incoming>> {
        let uri: Uri = format!("{}{}", self.backend, path).parse().ok()?;
        let mut request = Request::new(body);
        *request.method_mut() = method;
        *request.uri_mut() = uri;
        *request.headers_mut() = headers;
        tokio::time::timeout(Duration::from_secs(seconds), self.client.request(request))
            .await
            .ok()?
            .ok()
    }
}

fn full(data: impl Into<Bytes>) -> Body {
    Full::new(data.into())
        .map_err(|never| match never {})
        .boxed_unsync()
}
fn json_reply(status: StatusCode, value: Value) -> Reply {
    Response::builder()
        .status(status)
        .header("content-type", "application/json; charset=utf-8")
        .header("cache-control", "no-store")
        .body(full(
            serde_json::to_vec(&value).expect("JSON Value can be encoded"),
        ))
        .unwrap()
}
fn error(status: StatusCode, text: &'static str) -> Reply {
    json_reply(status, json!({"error":text}))
}
fn unavailable() -> Reply {
    error(StatusCode::BAD_GATEWAY, "本地服务暂不可用，请稍后重试")
}
fn method() -> Reply {
    error(StatusCode::METHOD_NOT_ALLOWED, "不支持此请求方式")
}
fn required() -> Reply {
    error(StatusCode::UNAUTHORIZED, "请输入访问密码")
}
fn not_ready(text: &'static str) -> Reply {
    error(StatusCode::SERVICE_UNAVAILABLE, text)
}
fn json_type() -> Reply {
    error(StatusCode::UNSUPPORTED_MEDIA_TYPE, "请求格式无效")
}
fn restricted() -> Reply {
    error(StatusCode::FORBIDDEN, "此操作仅供本机 App 使用")
}
fn redirect(location: &'static str) -> Reply {
    Response::builder()
        .status(StatusCode::FOUND)
        .header("location", location)
        .header("cache-control", "no-store")
        .body(full(Bytes::new()))
        .unwrap()
}

fn header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|v| v.to_str().ok())
}
fn browser_headers(reply: &mut Reply) {
    for (name, value) in [
        ("x-content-type-options", "nosniff"),
        ("referrer-policy", "no-referrer"),
        ("cross-origin-resource-policy", "same-origin"),
        ("x-frame-options", "DENY"),
    ] {
        reply
            .headers_mut()
            .insert(name, HeaderValue::from_static(value));
    }
}
fn remove_hop(headers: &mut HeaderMap) {
    let names = headers
        .get_all("connection")
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .filter_map(|token| HeaderName::from_bytes(token.trim().as_bytes()).ok())
        .collect::<Vec<_>>();
    for name in HOP {
        headers.remove(*name);
    }
    for name in names {
        headers.remove(name);
    }
}
fn forwarded_headers(mut headers: HeaderMap, server: &Server, authenticated: bool) -> HeaderMap {
    remove_hop(&mut headers);
    for name in [
        "host",
        "cookie",
        "origin",
        "authorization",
        "forwarded",
        "x-real-ip",
        "x-matched-path",
        "x-invoke-path",
        "x-invoke-query",
        "x-invoke-output",
        "x-now-route-matches",
        "expect",
    ] {
        headers.remove(name);
    }
    let stripped = headers
        .keys()
        .filter(|name| {
            [
                "x-forwarded-",
                "x-middleware-",
                "x-yytv-lan-",
                "x-yytv-book-login",
            ]
            .iter()
            .any(|prefix| name.as_str().starts_with(prefix))
        })
        .cloned()
        .collect::<Vec<_>>();
    for name in stripped {
        headers.remove(name);
    }
    headers.insert("host", server.backend_host.clone());
    headers.insert("x-forwarded-proto", HeaderValue::from_static("http"));
    headers.insert(
        "cookie",
        if authenticated {
            server.backend_cookie.clone()
        } else {
            HeaderValue::from_static("")
        },
    );
    headers
}

struct Target {
    origin: String,
    url: Url,
    path: String,
}
impl Target {
    fn parse(req: &Request<Incoming>, server: &Server) -> Result<Self> {
        if req.uri().scheme().is_some()
            || req.uri().authority().is_some()
            || req.headers().get_all("host").iter().count() != 1
        {
            return Err(StatusCode::BAD_REQUEST);
        }
        let raw = req
            .uri()
            .path_and_query()
            .ok_or(StatusCode::BAD_REQUEST)?
            .as_str();
        if !raw.starts_with('/')
            || raw.starts_with("//")
            || raw.bytes().any(|b| b == b'\\' || b < 32)
        {
            return Err(StatusCode::BAD_REQUEST);
        }
        let authority: Authority = header(req.headers(), "host")
            .ok_or(StatusCode::BAD_REQUEST)?
            .parse()
            .map_err(|_| StatusCode::BAD_REQUEST)?;
        if !server.accepts_host(&authority) {
            return Err(StatusCode::BAD_REQUEST);
        }
        let origin = format!("http://{authority}");
        let url = Url::parse(&format!("{origin}{raw}")).map_err(|_| StatusCode::BAD_REQUEST)?;
        let encoded = url.path().as_bytes();
        if encoded.iter().enumerate().any(|(index, byte)| {
            *byte == b'%'
                && !encoded
                    .get(index + 1..index + 3)
                    .is_some_and(|hex| hex.iter().all(u8::is_ascii_hexdigit))
        }) {
            return Err(StatusCode::BAD_REQUEST);
        }
        let path = percent_decode_str(url.path())
            .decode_utf8()
            .map_err(|_| StatusCode::BAD_REQUEST)?;
        let path = path
            .strip_suffix('/')
            .filter(|v| !v.is_empty())
            .unwrap_or(&path);
        if path.bytes().any(|byte| byte == b'\\' || byte < 32)
            || path.split('/').any(|segment| segment == "..")
        {
            return Err(StatusCode::BAD_REQUEST);
        }
        let path = path.to_owned();
        let origin = url.origin().ascii_serialization();
        let headers = req.headers();
        if headers
            .get_all("origin")
            .iter()
            .any(|value| value.as_bytes() != origin.as_bytes())
            || header(headers, "sec-fetch-site") == Some("cross-site")
                && header(headers, "sec-fetch-mode") != Some("navigate")
        {
            return Err(StatusCode::FORBIDDEN);
        }
        Ok(Self { origin, url, path })
    }

    fn category(&self) -> Option<&'static str> {
        let path = self.path.as_str();
        if path == "/adult"
            || path.starts_with("/api/hg/")
            || path.starts_with("/api/lan/h-library")
            || matches!(path, "/api/adult-rankings" | "/api/adult-metadata")
        {
            return Some("adult");
        }
        if matches!(path, "/library" | "/api/books" | "/api/lan/reading")
            || path.starts_with("/library/")
            || path.starts_with("/api/books/")
        {
            return Some("library");
        }
        if path == "/short-drama" {
            return Some("short");
        }
        if path.starts_with("/anime/")
            || matches!(
                path,
                "/api/recommend/calendar"
                    | "/api/recommend/anime-ranking"
                    | "/api/recommend/monthly-anime"
            )
        {
            return Some("anime");
        }
        if path == "/movie/discover" {
            return Some("movie");
        }
        if path == "/tv/discover" {
            return Some("tv");
        }
        if matches!(
            path,
            "/" | "/watch"
                | "/api/detail"
                | "/api/recommend"
                | "/api/recommend/featured"
                | "/api/recommend/discovery"
        ) {
            let (_, value) = self.url.query_pairs().find(|(key, _)| key == "kind")?;
            return ["movie", "tv", "anime", "adult"]
                .into_iter()
                .find(|kind| *kind == value);
        }
        None
    }

    fn public(&self) -> bool {
        matches!(
            self.path.as_str(),
            "/" | "/watch"
                | "/live"
                | "/about"
                | "/following"
                | "/adult"
                | "/movie/discover"
                | "/tv/discover"
                | "/favicon.ico"
                | "/manifest.webmanifest"
                | "/robots.txt"
        ) || self.path.starts_with("/_next/static/")
            || self.path.starts_with("/icons/")
    }
}

fn is_json(req: &Request<Incoming>) -> bool {
    header(req.headers(), "content-type").is_some_and(|value| {
        value
            .split(';')
            .next()
            .unwrap_or("")
            .trim()
            .eq_ignore_ascii_case("application/json")
    })
}
async fn read_json(body: Incoming, max: usize, deadline: u64) -> Option<Value> {
    let data = tokio::time::timeout(
        Duration::from_secs(deadline),
        Limited::new(body, max).collect(),
    )
    .await
    .ok()?
    .ok()?;
    serde_json::from_slice(&data.to_bytes()).ok()
}

async fn auth(req: Request<Incoming>, server: &Server, peer: Ipv4Addr, verified: bool) -> Reply {
    let clear = match *req.method() {
        Method::GET => {
            return json_reply(StatusCode::OK, json!({"success":true,"verified":verified}))
        }
        Method::DELETE => true,
        Method::POST => {
            let Some(slot) = server.auth.attempt(peer) else {
                return error(StatusCode::TOO_MANY_REQUESTS, "尝试次数过多，请稍后再试");
            };
            let Some(password) = read_json(req.into_body(), 4096, 15)
                .await
                .and_then(|input| {
                    input
                        .get("password")?
                        .as_str()
                        .filter(|p| p.encode_utf16().count() <= 128)
                        .map(str::to_owned)
                })
            else {
                return error(StatusCode::BAD_REQUEST, "请求格式错误");
            };
            if !server.auth.check(peer, password, slot).await {
                return error(StatusCode::UNAUTHORIZED, "密码错误");
            }
            false
        }
        _ => return method(),
    };
    let mut reply = json_reply(StatusCode::OK, json!({"success":true}));
    reply.headers_mut().insert(
        "set-cookie",
        HeaderValue::from_str(&server.auth.cookie(clear)).unwrap(),
    );
    reply
}

async fn status(server: &Server, verified: bool) -> Reply {
    let Some(response) = server
        .proxy(
            Method::GET,
            "/api/status",
            forwarded_headers(HeaderMap::new(), server, true),
            full(Bytes::new()),
            5,
        )
        .await
        .filter(|r| r.status().is_success())
    else {
        return not_ready("YYTV 本地服务暂不可用");
    };
    let Some(mut value) = read_json(response.into_body(), 1024 * 1024, 5).await else {
        return unavailable();
    };
    let Some(object) = value.as_object_mut() else {
        return unavailable();
    };
    object.insert("passwordRequired".into(), Value::Bool(true));
    object.insert("verified".into(), Value::Bool(verified));
    object.insert("lanAccess".into(), Value::Bool(true));
    object.insert(
        "lanAdultPageEnabled".into(),
        Value::Bool(server.enabled("adult")),
    );
    object.insert("lanCategories".into(), json!(server.categories));
    json_reply(StatusCode::OK, value)
}

async fn reading(req: Request<Incoming>, server: &Server) -> Reply {
    let input = match *req.method() {
        Method::GET => json!({"part":"reading"}),
        Method::POST => {
            if !is_json(&req) {
                return json_type();
            }
            let Some(change) = read_json(req.into_body(), MAX_JSON, 30).await else {
                return error(StatusCode::BAD_REQUEST, "图书馆操作格式无效");
            };
            json!({"part":"reading-change","change":change})
        }
        _ => return method(),
    };
    match server.call_bridge(input).await {
        Some(value) => json_reply(
            if value.get("error").is_some_and(|v| !v.is_null()) {
                StatusCode::BAD_REQUEST
            } else {
                StatusCode::OK
            },
            value,
        ),
        None => not_ready("暂时无法读取 Mac 上的图书馆，请重试"),
    }
}

async fn sources(server: &Server) -> Reply {
    let Some(snapshot) = server.call_bridge(json!({"part":"vod-sources"})).await else {
        return not_ready("暂时无法读取 Mac 上的点播源，请重试");
    };
    let Some(sources) = snapshot.get("sources").and_then(Value::as_array) else {
        return not_ready("暂时无法读取 Mac 上的点播源，请重试");
    };
    let items = sources
        .iter()
        .filter_map(|source| {
            let mut entry = source.as_object()?.clone();
            let kinds = VOD
                .iter()
                .copied()
                .filter(|kind| {
                    server.enabled(kind)
                        && entry
                            .get("scope")
                            .and_then(Value::as_str)
                            .is_none_or(|v| v.is_empty() || v == *kind)
                        && entry
                            .get("vodKinds")
                            .and_then(Value::as_array)
                            .is_none_or(|v| v.iter().any(|x| x.as_str() == Some(kind)))
                })
                .collect::<Vec<_>>();
            if kinds.is_empty() {
                return None;
            }
            entry.insert("vodKinds".into(), json!(kinds));
            Some(entry)
        })
        .collect::<Vec<_>>();
    json_reply(StatusCode::OK, json!({"sources":items}))
}

async fn adult(req: Request<Incoming>, server: &Server, part: &str) -> Reply {
    let mut input = json!({"part":part});
    match (part, req.method()) {
        ("catalog", &Method::GET) | ("library", &Method::GET) => {}
        ("history" | "library", &Method::POST) => {
            if !is_json(&req) {
                return json_type();
            }
            let Some(change) = read_json(req.into_body(), MAX_JSON, 30)
                .await
                .filter(|change| adult_change(part, change))
            else {
                return error(StatusCode::BAD_REQUEST, "H 资料请求无效");
            };
            input["change"] = change;
        }
        _ => return method(),
    }
    match server.call_bridge(input).await {
        Some(value) => json_reply(StatusCode::OK, value),
        None => not_ready("暂时无法读取 Mac 上的 H 资料，请重试"),
    }
}

fn adult_change(part: &str, change: &Value) -> bool {
    let valid_id = |value: &Value| {
        value
            .as_str()
            .is_some_and(|id| id.encode_utf16().count() <= 4608)
    };
    if part == "history" {
        let entry = change.get("entry").filter(|v| !v.is_null());
        let remove = change.get("remove").filter(|v| !v.is_null());
        return match (entry, remove) {
            (Some(entry), None) => entry.get("id").is_some_and(valid_id),
            (None, Some(remove)) => valid_id(remove),
            _ => false,
        };
    }
    change.get("item").is_some_and(Value::is_object)
        && change.get("selected").is_some_and(Value::is_boolean)
        && change
            .get("ids")
            .and_then(Value::as_array)
            .is_some_and(|ids| (1..=32).contains(&ids.len()) && ids.iter().all(valid_id))
        && matches!(
            change.get("section").and_then(Value::as_str),
            Some("short" | "movie" | "anime")
        )
}

async fn proxy_request(
    req: Request<Incoming>,
    server: &Server,
    target: Target,
    verified: bool,
) -> Reply {
    let (parts, body) = req.into_parts();
    let mut headers = forwarded_headers(parts.headers, server, verified);
    let body = if target.path == "/api/books" && parts.method == Method::POST {
        if !header(&headers, "content-type").is_some_and(|v| {
            v.split(';')
                .next()
                .unwrap_or("")
                .trim()
                .eq_ignore_ascii_case("application/json")
        }) {
            return json_type();
        }
        let Some(mut input) = read_json(body, MAX_JSON, 30).await else {
            return error(StatusCode::BAD_REQUEST, "书源请求格式无效");
        };
        let Some(id) = input
            .get("sourceId")
            .and_then(Value::as_str)
            .filter(|id| valid_source_id(id))
        else {
            return error(StatusCode::BAD_REQUEST, "请选择 Mac 上已启用的书源");
        };
        let Some(reply) = server
            .call_bridge(json!({"part":"reading-source","sourceId":id}))
            .await
        else {
            return not_ready("暂时无法读取 Mac 上的书源，请重试");
        };
        let Some(source) = reply.get("source").filter(|value| value.is_object()) else {
            return error(StatusCode::NOT_FOUND, "书源已在 Mac 上停用或移除");
        };
        input["source"] = source.clone();
        headers.remove("content-length");
        headers.insert("x-yytv-lan-reading", HeaderValue::from_static("1"));
        full(serde_json::to_vec(&input).unwrap())
    } else {
        body.map_err(io::Error::other).boxed_unsync()
    };

    if target.path == "/api/search" {
        if !server.enabled("adult") {
            headers.insert("x-yytv-lan-h-disabled", HeaderValue::from_static("1"));
        }
        let kinds = VOD
            .into_iter()
            .filter(|kind| server.enabled(kind))
            .collect::<Vec<_>>();
        if kinds.len() < VOD.len() {
            headers.insert(
                "x-yytv-lan-vod-kinds",
                HeaderValue::from_str(&kinds.join(",")).unwrap(),
            );
        }
    }
    let raw = &target.url[url::Position::BeforePath..url::Position::AfterQuery];
    let Some(response) = server.proxy(parts.method, raw, headers, body, 120).await else {
        return unavailable();
    };
    let (mut parts, body) = response.into_parts();
    remove_hop(&mut parts.headers);
    for name in [
        "set-cookie",
        "access-control-allow-origin",
        "access-control-allow-credentials",
    ] {
        parts.headers.remove(name);
    }
    if let Some(suffix) = header(&parts.headers, "location")
        .and_then(|v| v.strip_prefix(&server.backend))
        .filter(|v| v.starts_with('/') || v.is_empty())
    {
        if let Ok(location) = HeaderValue::from_str(&format!("{}{suffix}", target.origin)) {
            parts.headers.insert("location", location);
        }
    }
    let body = IdleBody {
        body,
        timeout: Box::pin(tokio::time::sleep(STREAM_IDLE)),
    };
    Response::from_parts(parts, body.boxed_unsync())
}

fn valid_source_id(id: &str) -> bool {
    id.len() <= 64
        && id
            .strip_prefix("book-source-")
            .or_else(|| id.strip_prefix("comic-source-"))
            .is_some_and(|rest| {
                !rest.is_empty()
                    && rest
                        .bytes()
                        .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
            })
}

async fn handle(request: Request<Incoming>, server: &Server, peer: IpAddr) -> Reply {
    let IpAddr::V4(peer) = peer else {
        return error(StatusCode::FORBIDDEN, "仅支持局域网访问");
    };
    if !local_ipv4(peer) {
        return error(StatusCode::FORBIDDEN, "仅支持局域网访问");
    }
    let target = match Target::parse(&request, server) {
        Ok(target) => target,
        Err(StatusCode::FORBIDDEN) => {
            return error(StatusCode::FORBIDDEN, "请从服务器页面发起操作")
        }
        Err(_) => return error(StatusCode::BAD_REQUEST, "请使用 App 中显示的局域网地址访问"),
    };
    let verified = server.auth.accepts(request.headers());
    let path = target.path.as_str();
    if path == "/api/auth" {
        return auth(request, server, peer, verified).await;
    }
    if path == "/api/books/login" {
        return error(StatusCode::FORBIDDEN, "网站登录仅供本机 App 使用");
    }
    if path == "/api/status" {
        return if request.method() == Method::GET {
            status(server, verified).await
        } else {
            method()
        };
    }
    if !verified && !(matches!(*request.method(), Method::GET | Method::HEAD) && target.public()) {
        return required();
    }
    if let Some(kind) = target.category() {
        if !server.enabled(kind) {
            return error(StatusCode::NOT_FOUND, "该栏目未在局域网服务器启用");
        }
        if kind == "short" {
            if !verified {
                return required();
            }
            return if matches!(*request.method(), Method::GET | Method::HEAD) {
                redirect("https://hongguoduanju.com/")
            } else {
                method()
            };
        }
    }
    match path {
        "/api/lan/reading" => return reading(request, server).await,
        "/api/lan/vod-sources" => {
            return if request.method() == Method::GET {
                sources(server).await
            } else {
                method()
            }
        }
        "/api/lan/h-library" => return adult(request, server, "library").await,
        "/api/lan/h-library/catalog" => return adult(request, server, "catalog").await,
        "/api/lan/h-library/history" => return adult(request, server, "history").await,
        "/api/javdb-accounts" | "/api/javdb-app" => return restricted(),
        "/api/adult-metadata" if request.method() == Method::DELETE => return restricted(),
        _ if path.starts_with("/api/javdb-app/") => return restricted(),
        _ => {}
    }
    proxy_request(request, server, target, verified).await
}

pub async fn run() -> io::Result<()> {
    let mut input = BufReader::new(tokio::io::stdin()).take(16_384);
    let mut line = Vec::new();
    input.read_until(b'\n', &mut line).await?;
    let startup: Startup = serde_json::from_slice(&line).map_err(io::Error::other)?;
    let server = Arc::new(Server::new(startup).ok_or_else(|| io::Error::other("局域网配置无效"))?);
    let mut output = tokio::io::stdout();
    let listener = match TcpListener::bind((Ipv4Addr::UNSPECIFIED, server.port)).await {
        Ok(socket) => socket,
        Err(error) => {
            let event = match error.kind() {
                io::ErrorKind::AddrInUse => b"{\"error\":\"EADDRINUSE\"}\n".as_slice(),
                io::ErrorKind::PermissionDenied => b"{\"error\":\"EACCES\"}\n".as_slice(),
                _ => b"{\"error\":\"BIND\"}\n".as_slice(),
            };
            output.write_all(event).await?;
            output.flush().await?;
            return Err(error);
        }
    };
    output.write_all(b"{\"ready\":true}\n").await?;
    output.flush().await?;
    let slots = Arc::new(Semaphore::new(256));
    let mut stop = [0; 1];
    loop {
        let received =
            tokio::select!(result=listener.accept()=>result, _=input.read(&mut stop)=>break);
        let (socket, peer) = received?;
        let Ok(slot) = slots.clone().try_acquire_owned() else {
            continue;
        };
        let _ = socket.set_nodelay(true);
        let state = server.clone();
        tokio::spawn(async move {
            let _slot = slot;
            let service = hyper::service::service_fn(move |req| {
                let state = state.clone();
                async move {
                    let mut reply = handle(req, &state, peer.ip()).await;
                    browser_headers(&mut reply);
                    Ok::<_, Infallible>(reply)
                }
            });
            let _ = http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(15))
                .max_buf_size(64 * 1024)
                .serve_connection(TokioIo::new(socket), service)
                .await;
        });
    }
    Ok(())
}
