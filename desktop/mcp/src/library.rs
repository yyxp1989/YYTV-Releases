use reqwest::{redirect::Policy, Client};
use serde::Deserialize;
use serde_json::{json, Value};
use std::time::Duration;

pub type Result<T> = std::result::Result<T, String>;
pub const MAX_CHARS: usize = 24000;

#[derive(Clone)]
pub struct Library {
    client: Client,
    base: String,
}

#[derive(Deserialize)]
pub struct Directory {
    pub chapters: Vec<Chapter>,
}

#[derive(Deserialize, serde::Serialize)]
pub struct Chapter {
    pub index: u32,
    pub title: String,
}

#[derive(Deserialize)]
pub struct Text {
    pub id: String,
    pub index: u32,
    pub title: String,
    pub from: String,
    pub content: String,
}

pub fn valid_id(id: &str) -> Result<&str> {
    if id.is_empty()
        || id.len() > 128
        || !id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err("请传入 list_books 返回的 book_id".into());
    }
    Ok(id)
}

pub fn keyword(value: &str) -> Result<&str> {
    let value = value.trim();
    if value.is_empty() || value.chars().count() > 128 {
        return Err("关键词应为 1 至 128 个字符".into());
    }
    Ok(value)
}

pub fn limit(value: Option<usize>, default: usize, max: usize) -> Result<usize> {
    let n = value.unwrap_or(default);
    if !(1..=max).contains(&n) {
        return Err(format!("数量应在 1 至 {max} 之间"));
    }
    Ok(n)
}

pub fn page<T: serde::Serialize>(
    rows: &[T],
    offset: Option<usize>,
    count: Option<usize>,
    key: &str,
) -> Result<Value> {
    let start = offset.unwrap_or(0);
    let size = limit(count, 30, 100)?;
    let end = start.saturating_add(size).min(rows.len());
    Ok(
        json!({(key): rows.get(start..end).unwrap_or_default(), "total":rows.len(),
        "next_offset": (end < rows.len()).then_some(end)}),
    )
}

impl Library {
    pub fn new(port: u16) -> Result<Self> {
        let client = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .connect_timeout(Duration::from_secs(2))
            .timeout(Duration::from_secs(70))
            .build()
            .map_err(|_| "无法初始化本机连接")?;
        Ok(Self {
            client,
            base: format!("http://127.0.0.1:{port}/api/bookshelf"),
        })
    }

    async fn get<T: serde::de::DeserializeOwned>(&self, suffix: &str) -> Result<T> {
        let mut response = self
            .client
            .get(format!("{}{suffix}", self.base))
            .send()
            .await
            .map_err(|e| {
                if e.is_timeout() {
                    "YYTV 响应超时，请稍后重试"
                } else {
                    "无法连接本机 YYTV，请在「设置 → MCP」中开启 MCP 服务并检查端口"
                }
            })?;
        let status = response.status().as_u16();
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.map_err(|_| "读取 YYTV 响应失败")? {
            if bytes.len() + chunk.len() > 16 * 1024 * 1024 {
                return Err("YYTV 响应过大".into());
            }
            bytes.extend_from_slice(&chunk);
        }
        if status != 200 {
            let reason = serde_json::from_slice::<Value>(&bytes).unwrap_or_default();
            let msg = match (status, reason["reason"].as_str()) {
                (404, _) => "未找到书架小说或章节，请核对 ID 和目录索引",
                (409, Some("unbound")) => "unbound：请在 YYTV 中先选择阅读版本",
                (409, Some("missing")) => "missing：书源已移除，请在 YYTV 换源",
                (409, Some("disabled")) => "disabled：请在 YYTV 启用书源",
                (413, _) => "章节过大",
                (429, _) => "请求过多，请稍后重试",
                (502, _) => "请在 YYTV 检查书源、登录或验证码",
                (503, _) => "图书馆未就绪，请等待首页加载",
                _ => "本机书架请求失败，请检查 YYTV 版本和端口",
            };
            return Err(format!("HTTP {status} {msg}"));
        }
        serde_json::from_slice(&bytes).map_err(|_| "本机书架响应格式异常".into())
    }

    pub async fn books(&self) -> Result<Vec<Value>> {
        #[derive(Deserialize)]
        struct Shelf {
            books: Vec<Value>,
        }
        Ok(self.get::<Shelf>("").await?.books)
    }

    pub async fn detail(&self, id: &str) -> Result<Value> {
        self.get(&format!("/{}", valid_id(id)?)).await
    }

    pub async fn directory(&self, id: &str) -> Result<Vec<Chapter>> {
        Ok(self
            .get::<Directory>(&format!("/{}/chapters", valid_id(id)?))
            .await?
            .chapters)
    }

    pub async fn text(&self, id: &str, index: u32) -> Result<Text> {
        if index > 999999 {
            return Err("章节索引超出范围".into());
        }
        let row: Text = self
            .get(&format!("/{}/chapters/{index}", valid_id(id)?))
            .await?;
        if row.id != id || row.index != index {
            return Err("章节标识不匹配，请重新获取目录".into());
        }
        Ok(row)
    }
}

impl Text {
    pub fn slice(&self, offset: usize, size: usize) -> Result<(Value, usize)> {
        let total = self.content.chars().count();
        if offset > total {
            return Err("offset 超过章节长度".into());
        }
        let content: String = self.content.chars().skip(offset).take(size).collect();
        let end = (offset + size).min(total);
        Ok((
            json!({"id":self.id,"index":self.index,"title":self.title,"from":self.from,"content":content,
            "offset":offset,"total_chars":total,"next_offset":(end < total).then_some(end)}),
            end - offset,
        ))
    }

    pub fn hit(&self, term: &str) -> Option<Value> {
        let (before, after) = self.content.split_once(term)?;
        let start = before.char_indices().rev().nth(59).map_or(0, |(i, _)| i);
        let snippet = format!(
            "{}{term}{}",
            &before[start..],
            after.chars().take(80).collect::<String>()
        );
        Some(
            json!({"index":self.index,"title":self.title,"offset":before.chars().count(),
            "matches":1+after.matches(term).count(),"snippet":snippet}),
        )
    }
}
