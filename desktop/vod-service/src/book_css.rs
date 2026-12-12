use ego_tree::iter::Edge;
use regex::Regex;
use scraper::{ElementRef, Html, Node, Selector};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashSet},
    sync::LazyLock,
};

static INDEX: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\.(-?[0-9]+)$").unwrap());
static SLICE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[(-?[0-9]*):(-?[0-9]*)\]$").unwrap());
static CHILDREN: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^children(?:\[(-?[0-9]+)\])?$").unwrap());
static IMAGE_MARKUP: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)<img\b").unwrap());
static IMAGE: LazyLock<Selector> = LazyLock::new(|| Selector::parse("img").unwrap());

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub(crate) html: String,
    pub(crate) fields: BTreeMap<String, Field>,
    pub(crate) rows: Option<Rows>,
    #[serde(default)]
    pub(crate) init: String,
    #[serde(default)]
    pub(crate) image_markup: bool,
}

#[derive(Deserialize)]
pub(crate) struct Field {
    pub(crate) rule: String,
    #[serde(default)]
    pub(crate) clean: bool,
}

#[derive(Deserialize)]
pub(crate) struct Rows {
    pub(crate) rule: String,
    pub(crate) limit: usize,
    pub(crate) fields: BTreeMap<String, Field>,
}

pub(crate) type Values = BTreeMap<String, String>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Parsed {
    fields: Values,
    rows: Vec<Values>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image_urls: Option<Vec<String>>,
}

enum Query {
    Css(Selector),
    Children(Option<isize>),
}

struct Step {
    query: Query,
    index: Option<isize>,
    slice: Option<(Option<isize>, Option<isize>)>,
}

enum Value<'a> {
    Text,
    Html,
    OwnText,
    TextNodes,
    Attr(&'a str),
}

pub(crate) struct Selection<'a> {
    steps: Vec<Step>,
    value: Value<'a>,
}

pub(crate) type Rule<'a> = Vec<Selection<'a>>;
type Fields<'a> = Vec<(&'a str, Rule<'a>, bool)>;

pub(crate) fn trim(text: &str) -> &str {
    text.trim_matches(|c: char| {
        matches!(c, '\t'..='\r' | ' ' | '\u{a0}' | '\u{1680}' | '\u{2000}'..='\u{200a}' |
            '\u{2028}' | '\u{2029}' | '\u{202f}' | '\u{205f}' | '\u{3000}' | '\u{feff}')
    })
}

pub(crate) fn rule(raw: &str, elements: bool) -> Option<Rule<'_>> {
    let raw = trim(raw);
    if raw.is_empty() {
        return Some(Vec::new());
    }
    if raw.len() > 4096
        || raw.contains("##")
        || raw.contains("{{")
        || raw.contains("&&")
        || raw.contains("<js")
        || raw.to_ascii_lowercase().contains("js:")
        || raw.starts_with(['$', '/'])
    {
        return None;
    }
    let mut choices = Vec::new();
    for part in raw.split("||") {
        let part = trim(part);
        let part = part.strip_prefix("@@").unwrap_or(part);
        if part.is_empty()
            || part.starts_with(['$', '/'])
            || part.starts_with("./")
            || ["@json:", "@xpath:", "@regex:", "@get:", "@put:"]
                .iter()
                .any(|prefix| part.starts_with(prefix))
        {
            return None;
        }
        let shorthand = [
            "text",
            "html",
            "ownText",
            "textNodes",
            "href",
            "src",
            "content",
            "alt",
            "title",
            "value",
            "data-src",
        ]
        .contains(&part);
        let mut parts = part
            .strip_prefix("@css:")
            .unwrap_or(part)
            .split('@')
            .collect::<Vec<_>>();
        let field = if elements {
            "text"
        } else if shorthand {
            parts.clear();
            part
        } else if parts.len() > 1 {
            parts.pop()?
        } else {
            "text"
        };
        let value = match field {
            "text" => Value::Text,
            "" => Value::Attr("text"),
            "html" => Value::Html,
            "ownText" => Value::OwnText,
            "textNodes" => Value::TextNodes,
            field
                if field
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b':')) =>
            {
                Value::Attr(field)
            }
            _ => return None,
        };
        let mut steps = Vec::new();
        for part in parts.into_iter().filter(|p| !p.is_empty() && *p != ":root") {
            let slice = SLICE.captures(part);
            let part = slice
                .as_ref()
                .map_or(part, |m| &part[..m.get(0).unwrap().start()]);
            let index = INDEX.captures(part);
            let part = index
                .as_ref()
                .map_or(part, |m| &part[..m.get(0).unwrap().start()]);
            if part.starts_with("text.")
                || part.to_ascii_lowercase().contains(":has(")
                || steps.len() >= 8
                || part.len() > 512
            {
                return None;
            }
            let query = if let Some(children) = CHILDREN.captures(part) {
                Query::Children(children.get(1).and_then(|m| m.as_str().parse().ok()))
            } else {
                let css = if let Some(class) = part.strip_prefix("class.") {
                    format!(".{class}")
                } else if let Some(id) = part.strip_prefix("id.") {
                    format!("#{id}")
                } else {
                    part.strip_prefix("tag.").unwrap_or(part).to_owned()
                };
                Query::Css(Selector::parse(&css).ok()?)
            };
            steps.push(Step {
                query,
                index: index.and_then(|m| m[1].parse().ok()),
                slice: slice.map(|m| (m[1].parse().ok(), m[2].parse().ok())),
            });
        }
        choices.push(Selection { steps, value });
    }
    Some(choices)
}

fn index_at(index: isize, size: usize) -> Option<usize> {
    let index = if index < 0 {
        (size as isize).checked_add(index)?
    } else {
        index
    };
    (0..size as isize)
        .contains(&index)
        .then_some(index as usize)
}

fn at<T: Copy>(rows: &[T], index: isize) -> Vec<T> {
    index_at(index, rows.len())
        .map(|i| rows[i])
        .into_iter()
        .collect()
}

impl Selection<'_> {
    pub(crate) fn nodes<'a>(&self, root: ElementRef<'a>) -> Vec<ElementRef<'a>> {
        let mut nodes: Vec<_> = root.child_elements().collect();
        for (position, step) in self.steps.iter().enumerate() {
            nodes = match &step.query {
                Query::Css(css) if position == 0 => root.select(css).collect(),
                Query::Css(css) => {
                    let mut seen = HashSet::new();
                    nodes
                        .iter()
                        .flat_map(|node| node.select(css))
                        .filter(|node| seen.insert(node.id()))
                        .collect()
                }
                Query::Children(index) => {
                    let mut seen = HashSet::new();
                    let children: Vec<_> = nodes
                        .iter()
                        .flat_map(|node| node.child_elements())
                        .filter(|node| seen.insert(node.id()))
                        .collect();
                    match index {
                        Some(i) => at(&children, *i),
                        None => children,
                    }
                }
            };
            if let Some(index) = step.index {
                nodes = at(&nodes, index);
            }
            if let Some((start, end)) = step.slice {
                if nodes.is_empty() {
                    break;
                }
                let last = nodes.len() as isize - 1;
                let bound = |index: isize| {
                    let index = if index < 0 { index + last + 1 } else { index };
                    index.clamp(0, last) as usize
                };
                let start = bound(start.unwrap_or(0));
                let end = bound(end.unwrap_or(last));
                let mut selected = nodes[start.min(end)..=start.max(end)].to_vec();
                if start > end {
                    selected.reverse();
                }
                nodes = selected;
            }
        }
        nodes
    }

    fn strings(&self, root: ElementRef<'_>) -> String {
        self.nodes(root)
            .into_iter()
            .map(|node| self.value.render(node))
            .filter(|text| !text.is_empty())
            .collect::<Vec<_>>()
            .join("\n")
    }
}

impl Value<'_> {
    fn render(&self, node: ElementRef<'_>) -> String {
        match self {
            Self::Text => trim(&text_content(node, false)).to_owned(),
            Self::Html => node.inner_html(),
            Self::OwnText | Self::TextNodes => {
                let separator = if matches!(self, Self::TextNodes) {
                    "\n"
                } else {
                    ""
                };
                node.children()
                    .filter_map(|node| node.value().as_text().map(|text| &**text))
                    .collect::<Vec<_>>()
                    .join(separator)
            }
            Self::Attr(name) => node.attr(name).unwrap_or("").to_owned(),
        }
    }
}

fn text_content(root: ElementRef<'_>, clean: bool) -> String {
    let mut output = String::new();
    let mut skipped = None;
    for edge in root.traverse() {
        match edge {
            Edge::Open(node) if skipped.is_none() => match node.value() {
                Node::Text(text) => output.push_str(text),
                Node::Element(element) if node.id() != root.id() => match element.name() {
                    "script" | "style" | "noscript" => skipped = Some(node.id()),
                    "iframe" | "svg" if clean => skipped = Some(node.id()),
                    "br" | "p" | "div" => output.push('\n'),
                    "section" | "h1" | "h2" | "h3" if clean => output.push('\n'),
                    _ => {}
                },
                _ => {}
            },
            Edge::Close(node) if skipped == Some(node.id()) => skipped = None,
            _ => {}
        }
    }
    output
}

pub(crate) fn clean_text(value: &str) -> String {
    let text;
    let value = if value.contains(['<', '&', '\r', '\0']) {
        let html = Html::parse_fragment(value);
        text = text_content(html.root_element(), true);
        text.as_str()
    } else {
        value
    };
    let mut output = String::with_capacity(value.len());
    let mut newlines = 0;
    let mut space = false;
    for c in value.chars() {
        match c {
            ' ' | '\t' | '\u{a0}' => {
                space = newlines == 0;
            }
            '\n' => {
                if space {
                    output.push(' ');
                }
                newlines += 1;
                if newlines <= 2 {
                    output.push('\n');
                }
                space = false;
            }
            c => {
                if space {
                    output.push(' ');
                }
                output.push(c);
                newlines = 0;
                space = false;
            }
        }
    }
    trim(&output).to_owned()
}

pub(crate) fn value(rule: &Rule<'_>, root: ElementRef<'_>) -> String {
    rule.iter()
        .map(|choice| choice.strings(root))
        .find(|text| !text.is_empty())
        .unwrap_or_default()
}

fn fields(raw: &BTreeMap<String, Field>) -> Option<Fields<'_>> {
    if raw.len() > 24 {
        return None;
    }
    raw.iter()
        .map(|(key, field)| Some((key.as_str(), rule(&field.rule, false)?, field.clean)))
        .collect()
}

fn extract(fields: &Fields<'_>, root: ElementRef<'_>) -> Values {
    fields
        .iter()
        .map(|(name, rule, clean)| {
            let value = value(rule, root);
            let value = if *clean {
                clean_text(trim(&value))
            } else {
                trim(&value).to_owned()
            };
            ((*name).to_owned(), value)
        })
        .collect()
}

pub fn parse(page: &Page) -> Option<Parsed> {
    if page.html.len() > 4 * 1024 * 1024
        || page
            .html
            .bytes()
            .filter(|c| *c == b'<')
            .take(140_001)
            .count()
            > 140_000
    {
        return None;
    }
    let page_rules = fields(&page.fields)?;
    let init = rule(&page.init, false)?;
    let row_rules = match &page.rows {
        Some(rows) if rows.limit <= 15_000 => {
            Some((rule(&rows.rule, true)?, fields(&rows.fields)?, rows.limit))
        }
        Some(_) => return None,
        None => None,
    };
    let html = Html::parse_fragment(&page.html);
    let initial = value(&init, html.root_element());
    let selected = (!initial.is_empty()).then(|| Html::parse_fragment(&initial));
    let root = selected.as_ref().unwrap_or(&html).root_element();
    let mut fields = extract(&page_rules, root);
    let mut rows = Vec::new();
    if let Some((selection, row_rules, limit)) = row_rules {
        let mut remaining = 8 * 1024 * 1024usize;
        let nodes = selection
            .iter()
            .map(|choice| choice.nodes(root))
            .find(|nodes| !nodes.is_empty())
            .unwrap_or_default();
        for node in nodes.into_iter().take(limit) {
            // Row fields see the matched fragment as their document, just as in Legado.
            let fragment = node.html();
            remaining = remaining.checked_sub(fragment.len())?;
            let html = Html::parse_fragment(&fragment);
            let row = extract(&row_rules, html.root_element());
            remaining = remaining.checked_sub(row.values().map(String::len).sum())?;
            rows.push(row);
        }
    }
    let image_urls = if page.image_markup {
        fields.get("content").and_then(|raw| image_urls(raw))
    } else {
        None
    };
    if image_urls.is_some() {
        fields.remove("content");
    }
    Some(Parsed {
        fields,
        rows,
        image_urls,
    })
}

pub(crate) fn image_urls(raw: &str) -> Option<Vec<String>> {
    if raw.starts_with(['[', '{']) || !IMAGE_MARKUP.is_match(raw) {
        return None;
    }
    let html = Html::parse_document(raw);
    let mut urls = Vec::new();
    for image in html.select(&IMAGE) {
        let url = ["data-src", "data-original", "data-lazy-src", "src"]
            .iter()
            .find_map(|attr| image.attr(attr).filter(|value| !value.is_empty()))
            .unwrap_or("");
        // Keep uncommon attributes and over-limit lists on the existing URL parser.
        if urls.len() >= 500 || url.contains(['\r', '\n']) || trim(url).starts_with(['[', '{']) {
            return None;
        }
        urls.push(url.to_owned());
    }
    Some(urls)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn extracts_rows_fields_in_document_order_and_preserves_reading_layout() {
        let page = serde_json::from_value(json!({
            "html": "<a id='next' href='/next'>Next</a><div class='row'><a href='one'>A &amp; B</a><div class='body'><p>First<br>second</p><script>extra</script><div> Third  item</div></div></div><div class='row'><a href='two'>C</a></div>",
            "fields": {"next":{"rule":"#next@href"}},
            "rows":{"rule":"class.row[1:0]", "limit":10, "fields":{
                "title":{"rule":".missing@text||a@text","clean":true}, "url":{"rule":"a@href"},
                "body":{"rule":".body@html","clean":true}
            }}
        })).unwrap();
        let parsed = parse(&page).unwrap();
        assert_eq!(parsed.fields["next"], "/next");
        assert_eq!(parsed.rows[0]["url"], "two");
        assert_eq!(parsed.rows[1]["title"], "A & B");
        assert_eq!(parsed.rows[1]["body"], "First\nsecond\nThird item");
    }

    #[test]
    fn retains_comic_lazy_image_order_and_declines_non_css_rules() {
        let page = serde_json::from_value(json!({
            "html": "<p class='pages'><img src='preview' data-src='one'><img data-original='two'><img src='three'></p>",
            "fields": {"content":{"rule":".pages@html"}}, "imageMarkup": true
        })).unwrap();
        assert_eq!(
            parse(&page).unwrap().image_urls.unwrap(),
            ["one", "two", "three"]
        );
        assert!(rule(".pages@html##replace", false).is_none());
        assert!(rule("@xpath://img", false).is_none());
        assert!(rule(".pages@html||$.results", false).is_none());
    }
}

pub fn parse_json(data: &[u8]) -> Option<Vec<u8>> {
    serde_json::to_vec(&parse(&serde_json::from_slice(data).ok()?)?).ok()
}
