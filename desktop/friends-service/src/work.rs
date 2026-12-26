use crate::service::{bad, Result};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::LazyLock;
use url::Url;

static COVER_HOSTS: LazyLock<Vec<String>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../src/lib/friends-cover-hosts.json"))
        .expect("valid cover hosts")
});

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Work {
    kind: String,
    title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    author: Option<String>,
    #[serde(default)]
    year: Option<u16>,
    #[serde(default)]
    season: Option<u16>,
    #[serde(default)]
    cover: Option<String>,
    #[serde(default)]
    douban_id: Option<String>,
    #[serde(default)]
    imdb_id: Option<String>,
    #[serde(default)]
    bangumi_id: Option<String>,
    #[serde(default)]
    series_id: Option<String>,
}
fn numeric_id(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 30
        && value.bytes().all(|byte| byte.is_ascii_digit())
        && value.bytes().any(|byte| byte != b'0')
}
impl Work {
    pub(crate) fn is_book(&self) -> bool {
        matches!(self.kind.as_str(), "book" | "comic")
    }

    fn book_key(&self) -> String {
        json!([self.title.to_lowercase(), self.author.as_deref().unwrap_or_default().to_lowercase()]).to_string()
    }

    pub(crate) fn read(value: &Value) -> Result<Self> {
        let mut work: Self =
            serde_json::from_value(value.clone()).map_err(|_| bad("作品资料无效"))?;
        work.title = work.title.trim().to_owned();
        if work.is_book() {
            work.author = work.author.map(|a| a.trim().to_owned()).filter(|a| !a.is_empty());
            if work.author.as_ref().is_some_and(|a| a.chars().count() > 120 || a.chars().any(char::is_control))
                || work.year.is_some() || work.season.is_some() || work.series_id.is_some()
                || work.douban_id.is_some() || work.bangumi_id.is_some() || work.imdb_id.is_some()
            {
                return Err(bad("书籍资料无效"));
            }
        } else {
            work.author = None;
        }
        if (!work.is_book() && !matches!(work.kind.as_str(), "movie" | "tv" | "anime" | "short"))
            || work.title.chars().any(char::is_control)
            || work.title.is_empty()
            || work.title.chars().count() > 200
            || work.year.is_some_and(|year| !(1800..=2200).contains(&year))
            || work
                .season
                .is_some_and(|season| !(1..=200).contains(&season))
            || [&work.douban_id, &work.bangumi_id, &work.series_id]
                .iter()
                .any(|value| value.as_deref().is_some_and(|value| !numeric_id(value)))
            || work
                .imdb_id
                .as_deref()
                .is_some_and(|value| !value.strip_prefix("tt").is_some_and(numeric_id))
            || (work.kind == "short" && work.series_id.is_none())
        {
            return Err(bad("作品资料无效"));
        }
        work.cover = work.cover.and_then(|value| {
            if value.len() > 1200 {
                return None;
            }
            let mut url = Url::parse(&value).ok()?;
            let host = url.host_str()?;
            let public = COVER_HOSTS.iter().any(|domain| {
                host == domain
                    || host
                        .strip_suffix(domain)
                        .is_some_and(|prefix| prefix.ends_with('.'))
            });
            if !public
                || url.scheme() != "https"
                || !url.username().is_empty()
                || url.password().is_some()
                || url.port().is_some()
            {
                return None;
            }
            url.set_query(None);
            url.set_fragment(None);
            Some(url.to_string())
        });
        Ok(work)
    }

    pub(crate) fn identity(&self, request_id: &str) -> String {
        if self.is_book() {
            return format!("{}:{}", self.kind, self.book_key());
        }
        let season = self.season.unwrap_or(0);
        if self.kind == "short" {
            return format!("short:{}", self.series_id.as_deref().unwrap_or_default());
        }
        for (provider, id) in [
            ("douban", &self.douban_id),
            ("bangumi", &self.bangumi_id),
            ("imdb", &self.imdb_id),
        ] {
            if let Some(id) = id {
                return format!("{}:{provider}:{id}:{season}", self.kind);
            }
        }
        let title = self.title_key();
        match self.year {
            Some(year) if !title.is_empty() => format!("{}:{year}:{season}:{title}", self.kind),
            _ => format!("{}:unverified:{request_id}", self.kind),
        }
    }

    pub(crate) fn title_key(&self) -> String {
        self.title
            .chars()
            .filter(|ch| ch.is_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect()
    }

    pub(crate) fn matches(&self, other: &Self) -> bool {
        if self.kind != other.kind
            || matches!((self.season, other.season), (Some(a), Some(b)) if a != b)
        {
            return false;
        }
        if self.kind == "short" {
            return self.series_id.is_some() && self.series_id == other.series_id;
        }
        if self.is_book() {
            return self.book_key() == other.book_key();
        }
        let mut same_id = false;
        for (left, right) in [
            (&self.douban_id, &other.douban_id),
            (&self.bangumi_id, &other.bangumi_id),
            (&self.imdb_id, &other.imdb_id),
        ] {
            if let (Some(a), Some(b)) = (left, right) {
                if a != b {
                    return false;
                }
                same_id = true;
            }
        }
        if same_id && self.season == other.season {
            return true;
        }
        let title = self.title_key();
        !title.is_empty()
            && title == other.title_key()
            && self.year.is_some()
            && self.year == other.year
    }

    pub(crate) fn fill_missing(&mut self, prior: Self) {
        self.year = self.year.or(prior.year);
        self.season = self.season.or(prior.season);
        self.cover = self.cover.take().or(prior.cover);
        self.douban_id = self.douban_id.take().or(prior.douban_id);
        self.bangumi_id = self.bangumi_id.take().or(prior.bangumi_id);
        self.imdb_id = self.imdb_id.take().or(prior.imdb_id);
    }
}
