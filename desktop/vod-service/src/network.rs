use reqwest::{
    dns::{Addrs, Name, Resolve, Resolving},
    header::{HeaderMap, ACCEPT, CONTENT_TYPE, LOCATION},
    Client, Method, Response,
};
use std::{io, net::IpAddr, sync::Arc, time::Duration};
use url::{Host, Url};

const USER_AGENT: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const DENIED: &str = "跳转目标被拒绝: 目标地址不在允许范围内（仅支持公网 http/https）";

fn allows_ip(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(ip) => {
            let [a, b, c, _] = ip.octets();
            a > 0
                && a < 224
                && !ip.is_loopback()
                && !ip.is_private()
                && !ip.is_link_local()
                && !ip.is_documentation()
                && !(a == 100 && (64..=127).contains(&b)
                    || a == 192 && b == 0 && c == 0
                    || a == 198 && (b == 18 || b == 19))
        }
        IpAddr::V6(ip) => {
            if let Some(mapped) = ip.to_ipv4_mapped() {
                return allows_ip(mapped.into());
            }
            let [a, b, ..] = ip.segments();
            a & 0xe000 == 0x2000
                && !(a == 0x2001 && (b == 0 || b == 0xdb8 || b <= 0x01ff))
                && a != 0x2002
        }
    }
}

fn allows_dns_result(address: IpAddr) -> bool {
    // Local or router-side proxy DNS may map public names into its fake-IP range.
    // The URL validator still refuses addresses in this range supplied as literals.
    allows_ip(address)
        || matches!(address, IpAddr::V4(ip) if matches!(ip.octets(), [198, 18 | 19, _, _]))
}

struct PublicResolver;

impl Resolve for PublicResolver {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let addresses: Vec<_> = tokio::net::lookup_host((name.as_str(), 0)).await?.collect();
            if addresses.is_empty() || addresses.iter().any(|addr| !allows_dns_result(addr.ip())) {
                return Err(io::Error::new(io::ErrorKind::PermissionDenied, DENIED).into());
            }
            Ok(Box::new(addresses.into_iter()) as Addrs)
        })
    }
}

fn checked(url: &Url, private: bool) -> Result<(), &'static str> {
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err(DENIED);
    }
    if private {
        return Ok(());
    }
    match url.host() {
        Some(Host::Ipv4(addr)) if allows_ip(addr.into()) => Ok(()),
        Some(Host::Ipv6(addr)) if allows_ip(addr.into()) => Ok(()),
        Some(Host::Domain(host))
            if !host.trim_end_matches('.').eq_ignore_ascii_case("localhost") =>
        {
            Ok(())
        }
        _ => Err(DENIED),
    }
}

pub fn client(private: bool) -> reqwest::Result<Client> {
    client_for_media(private, false)
}

pub fn download_client() -> reqwest::Result<Client> {
    client_for_media(false, true)
}

fn client_for_media(private: bool, http2: bool) -> reqwest::Result<Client> {
    let builder = Client::builder().no_proxy();
    let builder = if private {
        builder
    } else {
        builder.dns_resolver(Arc::new(PublicResolver))
    };
    let builder = if http2 { builder } else { builder.http1_only() };
    builder
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .user_agent(USER_AGENT)
        .pool_idle_timeout(Duration::from_secs(30))
        .pool_max_idle_per_host(2)
        .build()
}

fn network_error(error: reqwest::Error) -> &'static str {
    if error.is_timeout() {
        return "点播源请求超时";
    }
    let mut cause: Option<&dyn std::error::Error> = Some(&error);
    while let Some(error) = cause {
        if error
            .downcast_ref::<io::Error>()
            .is_some_and(|e| e.kind() == io::ErrorKind::PermissionDenied && e.to_string() == DENIED)
        {
            return DENIED;
        }
        cause = error.source();
    }
    "fetch failed"
}

pub struct Page {
    pub status: u16,
    pub bytes: Vec<u8>,
}

pub async fn book_hop(
    client: &Client,
    address: &str,
    headers: HeaderMap,
) -> Result<Response, &'static str> {
    let url = Url::parse(address).map_err(|_| DENIED)?;
    checked(&url, false)?;
    client
        .get(url)
        .headers(headers)
        .timeout(Duration::from_secs(12))
        .send()
        .await
        .map_err(network_error)
}

pub async fn open(
    client: &Client,
    address: &str,
    mut method: Method,
    mut headers: HeaderMap,
    mut body: Option<bytes::Bytes>,
    private: bool,
) -> Result<(Response, Url), &'static str> {
    let mut url = Url::parse(address).map_err(|_| DENIED)?;
    for _ in 0..=5 {
        checked(&url, private)?;
        let request = client
            .request(method.clone(), url.clone())
            .headers(headers.clone());
        let request = if let Some(data) = &body {
            request.body(data.clone())
        } else {
            request
        };
        let response = request.send().await.map_err(network_error)?;
        let status = response.status().as_u16();
        if matches!(status, 301 | 302 | 303 | 307 | 308) {
            if let Some(location) = response.headers().get(LOCATION) {
                let next = url
                    .join(location.to_str().map_err(|_| "重定向地址无效")?)
                    .map_err(|_| "重定向地址无效")?;
                if matches!(status, 301..=303) && method == Method::POST {
                    method = Method::GET;
                    body = None;
                    headers.remove(CONTENT_TYPE);
                }
                url = next;
                continue;
            }
        }
        return Ok((response, url));
    }
    Err("重定向次数过多")
}

pub async fn read_bytes(mut response: Response, limit: usize) -> Result<Vec<u8>, &'static str> {
    let mut bytes = Vec::new();
    if response
        .content_length()
        .is_some_and(|size| size > limit as u64)
    {
        return Err("点播源返回内容过大");
    }
    while let Some(chunk) = response.chunk().await.map_err(network_error)? {
        if bytes.len() + chunk.len() > limit {
            return Err("点播源返回内容过大");
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub async fn get(
    client: &Client,
    address: &str,
    html: bool,
    limit: usize,
) -> Result<Page, &'static str> {
    let mut headers = HeaderMap::new();
    if !html {
        headers.insert(ACCEPT, "application/json".parse().unwrap());
    }
    let (response, _) = open(client, address, Method::GET, headers, None, false).await?;
    let status = response.status().as_u16();
    let bytes = if response.status().is_success() {
        read_bytes(response, limit).await?
    } else {
        Vec::new()
    };
    Ok(Page { status, bytes })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_proxy_dns_while_rejecting_private_and_reserved_destinations() {
        assert!(allows_dns_result("198.18.0.5".parse().unwrap()));
        assert!(!allows_dns_result("192.168.1.1".parse().unwrap()));
        assert!(!allows_dns_result("::ffff:127.0.0.1".parse().unwrap()));
        assert!(checked(&Url::parse("https://198.18.0.5").unwrap(), false).is_err());
        assert!(checked(&Url::parse("https://localhost.").unwrap(), false).is_err());
        assert!(checked(&Url::parse("https://example.com").unwrap(), false).is_ok());
    }
}
