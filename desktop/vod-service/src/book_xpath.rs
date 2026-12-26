use crate::book_css::{self, Field, Page, Values};
use regex::Regex;
use scraper::{ElementRef, Html, Node as HtmlNode};
use serde::Serialize;
use std::{
    collections::{BTreeMap, HashMap},
    sync::LazyLock,
};
use sxd_document::{dom, Package};
use sxd_xpath::{nodeset::Node, Context, Factory, Value, XPath};

const MAX_PAGE: usize = 4 * 1024 * 1024;
const MAX_ELEMENTS: usize = 60_000;
const MAX_WORK: usize = 12_000_000;
static QUOTED: LazyLock<Regex> = LazyLock::new(|| Regex::new(r#"("[^"]*"|'[^']*')"#).unwrap());
static NAMESPACE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\w-]+:[^:]").unwrap());
static NESTED_PREDICATE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\[[^\]]*[\[]").unwrap());

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Parsed {
    fields: Values,
    rows: Vec<Values>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    row_inputs: Vec<Option<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image_urls: Option<Vec<String>>,
}

enum Rule<'a> {
    XPath(CompiledPath),
    Css(book_css::Rule<'a>),
    First(Vec<Rule<'a>>),
    Join(Vec<Rule<'a>>),
}

struct CompiledPath {
    xpath: XPath,
    weight: usize,
    walks_siblings: bool,
}

fn compile(raw: &str, elements: bool) -> Option<Rule<'_>> {
    let raw = book_css::trim(raw);
    let raw = raw.strip_prefix("@@").unwrap_or(raw);
    if raw.len() > 1600
        || raw.contains("##")
        || raw.contains("{{")
        || raw.to_ascii_lowercase().contains("<js")
        || raw.to_ascii_lowercase().contains("js:")
    {
        return None;
    }
    for token in ["||", "&&"] {
        if raw.contains(token) {
            let rules = raw
                .split(token)
                .take(17)
                .map(|part| compile(part, elements))
                .collect::<Option<Vec<_>>>()?;
            if rules.len() > 16 {
                return None;
            }
            return Some(if token == "||" {
                Rule::First(rules)
            } else {
                Rule::Join(rules)
            });
        }
    }
    let xpath = raw
        .strip_prefix("@xpath:")
        .or_else(|| (raw.starts_with("//") || raw.starts_with("./")).then_some(raw));
    let Some(xpath) = xpath else {
        return Some(Rule::Css(book_css::rule(raw, elements)?));
    };
    let code = QUOTED.replace_all(xpath, "''");
    let weight =
        code.matches("//").count() + code.matches("::").count() + code.matches('[').count() + 1;
    // Bound tree walks in user rules. Scoped axes, predicates and positional selectors remain supported.
    if xpath == "/"
        || weight > 18
        || code.matches('(').count() > 32
        || code.contains(['$', '\\'])
        || code.contains("namespace::")
        || code.contains("following::")
        || code.contains("preceding::")
        || code.contains("namespace-uri(")
        || code.contains("lang(")
        || NAMESPACE.is_match(&code.replace("::", "/"))
        || NESTED_PREDICATE.is_match(&code)
        || code.split('[').skip(1).any(|part| {
            part.split(']')
                .next()
                .is_some_and(|test| test.contains("//"))
        })
    {
        return None;
    }
    Some(Rule::XPath(CompiledPath {
        xpath: Factory::new().build(xpath).ok()??,
        weight,
        walks_siblings: code.contains("sibling::"),
    }))
}

struct Tree<'s, 'h> {
    doc: dom::Document<'s>,
    elements: HashMap<dom::Element<'s>, ElementRef<'h>>,
}
impl<'s, 'h> Tree<'s, 'h> {
    fn new(package: &'s Package, page: &'h Html) -> Option<Self> {
        let doc = package.as_document();
        let mut tree = Self {
            doc,
            elements: HashMap::new(),
        };
        for child in page.tree.root().children() {
            match child.value() {
                HtmlNode::Element(_) => doc
                    .root()
                    .append_child(tree.copy_element(ElementRef::wrap(child)?, 0)?),
                HtmlNode::Comment(comment) => doc.root().append_child(doc.create_comment(comment)),
                _ => {}
            }
        }
        Some(tree)
    }

    fn copy_element(&mut self, source: ElementRef<'h>, depth: usize) -> Option<dom::Element<'s>> {
        if depth > 192 || self.elements.len() >= MAX_ELEMENTS {
            return None;
        }
        // The compatibility parser removes default namespaces before evaluating HTML as XML.
        let output = self.doc.create_element(source.value().name());
        self.elements.insert(output, source);
        for (name, value) in source.value().attrs() {
            if name != "xmlns" {
                output.set_attribute_value(name, value);
            }
        }
        for child in source.children() {
            match child.value() {
                HtmlNode::Element(_) => {
                    output.append_child(self.copy_element(ElementRef::wrap(child)?, depth + 1)?)
                }
                HtmlNode::Text(text) => output.append_child(self.doc.create_text(text)),
                HtmlNode::Comment(comment) => output.append_child(self.doc.create_comment(comment)),
                _ => {}
            }
        }
        Some(output)
    }

    fn run(&self, rule: &CompiledPath, budget: &mut usize) -> Option<Value<'s>> {
        let size = self.elements.len() + 1;
        let walks = if rule.walks_siblings {
            1usize.max(size / 32)
        } else {
            1
        };
        *budget = budget.checked_sub(size * rule.weight * walks)?;
        rule.xpath.evaluate(&Context::new(), self.doc.root()).ok()
    }
}

impl Rule<'_> {
    fn uses(&self, xpath: bool) -> bool {
        match self {
            Self::XPath(_) => xpath,
            Self::Css(_) => !xpath,
            Self::First(rules) | Self::Join(rules) => rules.iter().any(|rule| rule.uses(xpath)),
        }
    }

    fn text(
        &self,
        css: Option<ElementRef<'_>>,
        tree: Option<&Tree<'_, '_>>,
        budget: &mut usize,
    ) -> Option<String> {
        match self {
            Self::Css(rule) => Some(book_css::value(rule, css?)),
            Self::XPath(rule) => match tree?.run(rule, budget)? {
                Value::Nodeset(nodes) => {
                    let mut output = String::new();
                    for (i, node) in nodes.document_order().into_iter().enumerate() {
                        if matches!(node, Node::Root(_) | Node::Namespace(_)) {
                            return None;
                        }
                        if i > 0 {
                            output.push('\n');
                        }
                        output.push_str(&node.string_value());
                        if output.len() > MAX_PAGE {
                            return None;
                        }
                    }
                    Some(output)
                }
                Value::Boolean(value) => Some(value.to_string()),
                Value::String(value) => Some(value),
                Value::Number(value) if value.fract() == 0.0 && value.abs() < 1e15 => {
                    Some(if value == 0.0 {
                        "0".into()
                    } else {
                        value.to_string()
                    })
                }
                _ => None,
            },
            Self::First(rules) | Self::Join(rules) => {
                let mut output = String::new();
                for rule in rules {
                    let value = rule.text(css, tree, budget)?;
                    if value.is_empty() {
                        continue;
                    }
                    if matches!(self, Self::First(_)) {
                        return Some(value);
                    }
                    if !output.is_empty() {
                        output.push('\n');
                    }
                    output.push_str(&value);
                    if output.len() > MAX_PAGE {
                        return None;
                    }
                }
                Some(output)
            }
        }
    }

    fn rows<'h>(
        &self,
        css: Option<ElementRef<'h>>,
        tree: Option<&Tree<'_, 'h>>,
        budget: &mut usize,
    ) -> Option<Vec<ElementRef<'h>>> {
        match self {
            Self::Css(choices) => {
                let root = css?;
                Some(
                    choices
                        .iter()
                        .map(|choice| choice.nodes(root))
                        .find(|rows| !rows.is_empty())
                        .unwrap_or_default(),
                )
            }
            Self::XPath(rule) => {
                let tree = tree?;
                let Value::Nodeset(nodes) = tree.run(rule, budget)? else {
                    return None;
                };
                nodes
                    .document_order()
                    .into_iter()
                    .map(|node| {
                        let Node::Element(element) = node else {
                            return None;
                        };
                        // The old HTML reparse can discard standalone table elements.
                        let source = *tree.elements.get(&element)?;
                        (!matches!(
                            source.value().name(),
                            "tr" | "td"
                                | "th"
                                | "tbody"
                                | "thead"
                                | "tfoot"
                                | "col"
                                | "colgroup"
                                | "html"
                                | "head"
                                | "body"
                        ))
                        .then_some(source)
                    })
                    .collect()
            }
            Self::First(rules) | Self::Join(rules) => {
                let mut rows = Vec::new();
                for rule in rules {
                    let result = rule.rows(css, tree, budget)?;
                    if matches!(self, Self::First(_)) && !result.is_empty() {
                        return Some(result);
                    }
                    rows.extend(result);
                    if rows.len() > 120_000 {
                        return None;
                    }
                }
                Some(rows)
            }
        }
    }
}

type Fields<'a> = Vec<(&'a str, Option<Rule<'a>>, bool)>;

fn compile_fields(raw: &BTreeMap<String, Field>) -> Option<Fields<'_>> {
    (raw.len() <= 24).then(|| {
        raw.iter()
            .map(|(key, field)| (key.as_str(), compile(&field.rule, false), field.clean))
            .collect()
    })
}

fn read_fields(
    fields: &Fields<'_>,
    css: Option<ElementRef<'_>>,
    tree: Option<&Tree<'_, '_>>,
    budget: &mut usize,
) -> Values {
    fields
        .iter()
        .filter_map(|(key, rule, clean)| {
            let text = rule.as_ref()?.text(css, tree, budget)?;
            let text = book_css::trim(&text);
            Some((
                (*key).to_owned(),
                if *clean {
                    book_css::clean_text(text)
                } else {
                    text.to_owned()
                },
            ))
        })
        .collect()
}

pub fn parse(page: &Page) -> Option<Parsed> {
    if page.html.len() > MAX_PAGE
        || page
            .html
            .bytes()
            .filter(|c| *c == b'<')
            .take(90_001)
            .count()
            > 90_000
    {
        return None;
    }
    let page_fields = compile_fields(&page.fields)?;
    let row_plan = match &page.rows {
        Some(rows) if rows.limit <= 15_000 => Some((
            compile(&rows.rule, true)?,
            compile_fields(&rows.fields)?,
            rows.limit,
        )),
        Some(_) => return None,
        None => None,
    };
    let uses = |fields: &Fields<'_>, xpath: bool| {
        fields
            .iter()
            .filter_map(|(_, rule, _)| rule.as_ref())
            .any(|rule| rule.uses(xpath))
    };
    let mut budget = MAX_WORK;
    let init = if page.init.is_empty() {
        String::new()
    } else {
        let rule = compile(&page.init, false)?;
        let document = rule.uses(true).then(|| Html::parse_document(&page.html));
        let package = Package::new();
        let tree = match &document {
            Some(document) => Some(Tree::new(&package, document)?),
            None => None,
        };
        let css = rule.uses(false).then(|| Html::parse_fragment(&page.html));
        rule.text(
            css.as_ref().map(Html::root_element),
            tree.as_ref(),
            &mut budget,
        )?
    };
    let data = if init.is_empty() { &page.html } else { &init };
    let document = (uses(&page_fields, true)
        || row_plan
            .as_ref()
            .is_some_and(|(rule, _, _)| rule.uses(true)))
    .then(|| Html::parse_document(data));
    let package = Package::new();
    let tree = match &document {
        Some(document) => Some(Tree::new(&package, document)?),
        None => None,
    };
    let css = (uses(&page_fields, false)
        || row_plan
            .as_ref()
            .is_some_and(|(rule, _, _)| rule.uses(false)))
    .then(|| Html::parse_fragment(data));
    let css_root = css.as_ref().map(Html::root_element);
    let mut fields = read_fields(&page_fields, css_root, tree.as_ref(), &mut budget);
    // If init changed the input, let the compatibility path recreate it for any unsupported field.
    if !init.is_empty() && fields.len() != page_fields.len() {
        return None;
    }
    let mut rows = Vec::new();
    let mut row_inputs = Vec::new();
    if let Some((rule, rules, limit)) = row_plan {
        let hit_list = rule.rows(css_root, tree.as_ref(), &mut budget)?;
        let need_xpath = uses(&rules, true);
        let need_css = uses(&rules, false);
        let mut bytes = MAX_PAGE * 2;
        for row in hit_list.into_iter().take(limit) {
            let raw = row.html();
            bytes = bytes.checked_sub(raw.len())?;
            let fragment = need_css.then(|| Html::parse_fragment(&raw));
            let document = need_xpath.then(|| Html::parse_document(&raw));
            let package = Package::new();
            let tree = match &document {
                Some(doc) => Some(Tree::new(&package, doc)?),
                None => None,
            };
            let values = read_fields(
                &rules,
                fragment.as_ref().map(Html::root_element),
                tree.as_ref(),
                &mut budget,
            );
            bytes = bytes.checked_sub(values.values().map(String::len).sum())?;
            row_inputs.push((values.len() != rules.len()).then_some(raw));
            rows.push(values);
        }
        if row_inputs.iter().all(Option::is_none) {
            row_inputs.clear();
        }
    } else if fields.is_empty() {
        return None;
    }
    let image_urls = page
        .image_markup
        .then(|| {
            fields
                .get("content")
                .and_then(|raw| book_css::image_urls(raw))
        })
        .flatten();
    if image_urls.is_some() {
        fields.remove("content");
    }
    Some(Parsed {
        fields,
        rows,
        row_inputs,
        image_urls,
    })
}

pub fn parse_complete(page: &Page) -> Option<Vec<u8>> {
    let parsed = parse(page)?;
    let extracted_images = usize::from(parsed.image_urls.is_some());
    if !parsed.row_inputs.is_empty() || parsed.fields.len() + extracted_images != page.fields.len()
    {
        return None;
    }
    serde_json::to_vec(&parsed).ok()
}

pub fn parse_json(data: &[u8]) -> Option<Vec<u8>> {
    serde_json::to_vec(&parse(&serde_json::from_slice(data).ok()?)?).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn reads_namespace_free_attributes_predicates_and_chapter_order() {
        let page = serde_json::from_value(json!({
            "html": r#"<html xmlns="http://www.w3.org/1999/xhtml"><head>
                <meta property="og:title" content="A &amp; B">
                <meta property="og:author" content="Writer">
                </head><body><dl><dt>Old</dt><dd><a href="zero">Zero</a>
                <dt>Current</dt><dd><a href="one">First</a>
                <dd><a href="two"><b>Second</b></a></dl></body></html>"#,
            "fields": {
                "heading":{"rule":"//meta[@property='og:title' or @property='og:author']/@content"},
                "count":{"rule":"@xpath:count(//dd)"}
            },
            "rows":{"rule":"//dl/dt[last()]/following-sibling::dd/a","limit":10,"fields":{
                "title":{"rule":"//a","clean":true},
                "url":{"rule":"//@href"}
            }}
        }))
        .unwrap();
        let page = parse(&page).unwrap();
        assert_eq!(page.fields["heading"], "A & B\nWriter");
        assert_eq!(page.fields["count"], "3");
        assert_eq!(
            (&page.rows[0]["title"][..], &page.rows[0]["url"][..]),
            ("First", "one")
        );
        assert_eq!(
            (&page.rows[1]["title"][..], &page.rows[1]["url"][..]),
            ("Second", "two")
        );
    }

    #[test]
    fn supports_css_fields_and_retains_the_input_for_compatibility_fields() {
        let page = serde_json::from_value(json!({
            "html":"<div class='images'><img data-src='real' src='preview'><img src='two'></div><ul><li><a>Title</a></li></ul>",
            "fields":{"content":{"rule":".images@html"},"missing":{"rule":"//img[@id='absent']/@src"}},
            "imageMarkup":true,
            "rows":{"rule":"//li/a","limit":10,"fields":{
                "title":{"rule":"text","clean":true},"script":{"rule":"@js:result"}
            }}
        })).unwrap();
        let page = parse(&page).unwrap();
        assert_eq!(page.fields["missing"], "");
        assert_eq!(page.image_urls.unwrap(), ["real", "two"]);
        assert_eq!(page.rows[0]["title"], "Title");
        assert!(!page.rows[0].contains_key("script"));
        assert_eq!(page.row_inputs[0].as_deref(), Some("<a>Title</a>"));
        assert!(compile("//ul[//li]", false).is_none());
        assert!(compile("//x:item", false).is_none());
    }
}
