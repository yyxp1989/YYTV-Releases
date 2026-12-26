use crate::book_css::{clean_text, Field, Rows, Values};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::BTreeMap, sync::LazyLock};

const MAX_DATA: usize = 4 * 1024 * 1024;
const MAX_WORK: usize = 1_000_000;
static PRESENCE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\?\(@\.([A-Za-z_][A-Za-z0-9_]*(?:\.[A-Za-z_][A-Za-z0-9_]*)*)\)$").unwrap()
});
static TEMPLATE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\{\{([\s\S]*?)\}\}").unwrap());

#[derive(Deserialize)]
pub struct Page {
    pub(crate) json: String,
    pub(crate) fields: BTreeMap<String, Field>,
    pub(crate) rows: Option<Rows>,
    #[serde(default)]
    pub(crate) init: String,
    #[serde(default, rename = "objectInput")]
    pub(crate) object_input: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Parsed<'a> {
    fields: Values,
    rows: Vec<Values>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    row_inputs: Vec<Option<&'a Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    initialized: Option<bool>,
}

enum Step<'a> {
    Keys(Vec<&'a str>),
    Any,
    Descend,
    Slice(Option<isize>, Option<isize>, usize),
    Present(Vec<&'a str>),
}

enum Rule<'a> {
    Path(Vec<Step<'a>>),
    First(Vec<Rule<'a>>),
    Join(Vec<Rule<'a>>),
    Template(&'a str, Vec<(usize, usize, Rule<'a>)>),
}

fn key(value: &str) -> Option<&str> {
    let quoted = value.len() >= 2
        && (value.starts_with('\'') && value.ends_with('\'')
            || value.starts_with('"') && value.ends_with('"'));
    let value = if quoted {
        let inner = &value[1..value.len() - 1];
        if inner.contains([
            '.', '\\', '\'', '"', ',', '[', ']', '*', '^', '~', '@', '$', '(', ')',
        ]) {
            return None;
        }
        inner
    } else {
        if !value
            .chars()
            .all(|c| c.is_alphanumeric() || matches!(c, '_' | '-'))
        {
            return None;
        }
        value
    };
    (!value.is_empty() && !matches!(value, "__proto__" | "prototype" | "constructor" | "length"))
        .then_some(value)
}

fn bracket(value: &str) -> Option<Step<'_>> {
    if matches!(value, "*" | "'*'" | "\"*\"") {
        return Some(Step::Any);
    }
    if let Some(captures) = PRESENCE.captures(value) {
        return Some(Step::Present(
            captures
                .get(1)?
                .as_str()
                .split('.')
                .map(key)
                .collect::<Option<_>>()?,
        ));
    }
    if value.contains(':') && !value.starts_with(['\'', '"']) {
        let parts: Vec<_> = value.split(':').collect();
        if !(2..=3).contains(&parts.len()) {
            return None;
        }
        let number = |text: &str| {
            if text.is_empty() {
                Some(None)
            } else {
                text.parse::<isize>().ok().map(Some)
            }
        };
        let step = if let Some(step) = parts.get(2).filter(|s| !s.is_empty()) {
            step.parse::<usize>().ok()?.max(1)
        } else {
            1
        };
        return Some(Step::Slice(number(parts[0])?, number(parts[1])?, step));
    }
    Some(Step::Keys(
        value.split(',').map(key).collect::<Option<_>>()?,
    ))
}

fn path(raw: &str, object_input: bool) -> Option<Vec<Step<'_>>> {
    let explicit = raw.strip_prefix("@json:");
    let mut rest = explicit.unwrap_or(raw);
    if let Some(after) = rest.strip_prefix('$') {
        if explicit.is_none() && !object_input && !after.starts_with(['.', '[']) {
            return None;
        }
        if !after.is_empty() && !after.starts_with(['.', '[']) {
            return None;
        }
        rest = after;
    } else if explicit.is_none()
        && (!object_input
            || raw.starts_with(['.', '['])
            || [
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
            .contains(&raw))
    {
        return None;
    }
    let mut steps = Vec::new();
    while !rest.is_empty() {
        if steps.len() >= 32 {
            return None;
        }
        if let Some(after) = rest.strip_prefix("..") {
            steps.push(Step::Descend);
            rest = after;
            if rest.is_empty() || rest.starts_with('.') {
                return None;
            }
        } else if let Some(after) = rest.strip_prefix('.') {
            rest = after;
            if rest.is_empty() || rest.starts_with(['.', '[']) {
                return None;
            }
        }
        if let Some(after) = rest.strip_prefix('[') {
            let end = after.find(']')?;
            steps.push(bracket(&after[..end])?);
            rest = &after[end + 1..];
            if !rest.is_empty() && !rest.starts_with(['.', '[']) {
                return None;
            }
        } else {
            let end = rest.find(['.', '[']).unwrap_or(rest.len());
            let name = &rest[..end];
            steps.push(if name == "*" {
                Step::Any
            } else {
                Step::Keys(vec![key(name)?])
            });
            rest = &rest[end..];
        }
    }
    Some(steps)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn evaluate(path: &str, input: &Value) -> Vec<Value> {
        compile(path, false, true)
            .unwrap()
            .elements(input, &mut { MAX_WORK })
            .unwrap()
            .into_iter()
            .cloned()
            .collect()
    }

    #[test]
    fn retains_nulls_and_expands_one_array_level_without_reordering_chapters() {
        let data = json!({"blocks":[{"chapters":[["one", null, 0],["two", ["three"]]]}, {"chapters":[["four"]]}]});
        assert_eq!(
            evaluate("$..chapters[*]", &data),
            vec![
                json!("one"),
                Value::Null,
                json!(0),
                json!("two"),
                json!(["three"]),
                json!("four")
            ]
        );
        let rule = compile("$.blocks[0].chapters[0][*]", false, false).unwrap();
        assert_eq!(rule.text(&data, &mut { MAX_WORK }).unwrap(), "one\n\n0");
        assert!(evaluate("$.missing", &data).is_empty());
    }

    #[test]
    fn uses_existing_filter_truthiness_and_explicit_array_order() {
        let data = json!({"items":[{"flags":{"ok":false},"id":"skip"},{"flags":{"ok":0},"id":"skip"},
            {"flags":{"ok":null},"id":"skip"},{"flags":{"ok":true},"id":"first"},
            {"flags":{"ok":[]},"id":"second"}]});
        assert_eq!(
            evaluate("$.items[?(@.flags.ok)].id", &data),
            [json!("first"), json!("second")]
        );
        assert_eq!(
            evaluate("$.items[4,3].id", &data),
            [json!("second"), json!("first")]
        );
        assert_eq!(
            evaluate("$.items[-2:].id", &data),
            [json!("first"), json!("second")]
        );
        assert!(compile("$.items[?(@.id === 2)]", false, true).is_none());
    }

    #[test]
    fn sends_unmodified_rows_only_when_a_field_needs_compatibility() {
        let page = serde_json::from_value(json!({
            "json": r#"{"results":[{"id":7,"name":"<b>Example</b>","rating":2.5}],"empty":null}"#,
            "fields":{"absent":{"rule":"$.empty||$.missing"}},
            "rows":{"rule":"$.results", "limit":2,"fields":{
                "url":{"rule":"/book/{{$.id}}"}, "name":{"rule":"$.name","clean":true},
                "rating":{"rule":"$.rating"}, "script":{"rule":"@js:result.id"}
            }}
        }))
        .unwrap();
        let parsed: Value = serde_json::from_slice(&parse(&page, false).unwrap()).unwrap();
        assert_eq!(parsed["fields"]["absent"], "");
        assert_eq!(parsed["rows"][0], json!({"url":"/book/7","name":"Example"}));
        assert_eq!(parsed["rowInputs"][0]["rating"], 2.5);
    }
}

fn compile(raw: &str, object_input: bool, elements: bool) -> Option<Rule<'_>> {
    let raw = raw.trim();
    let raw = raw.strip_prefix("@@").unwrap_or(raw);
    if raw.is_empty()
        || raw.len() > 4096
        || raw.contains("##")
        || raw.to_ascii_lowercase().contains("<js>")
        || raw.to_ascii_lowercase().contains("js:")
    {
        return None;
    }
    if raw.contains("{{") {
        if elements {
            return None;
        }
        let mut parts = Vec::new();
        for captures in TEMPLATE.captures_iter(raw) {
            if parts.len() >= 16 {
                return None;
            }
            let m = captures.get(0)?;
            let key = captures.get(1)?.as_str().trim();
            if !key.starts_with('$') {
                return None;
            }
            parts.push((m.start(), m.end(), Rule::Path(path(key, object_input)?)));
        }
        return (!parts.is_empty()).then_some(Rule::Template(raw, parts));
    }
    for token in ["||", "&&"] {
        if raw.contains(token) {
            let parts = raw.split(token).take(17).collect::<Vec<_>>();
            if parts.len() > 16 {
                return None;
            }
            let rules = parts
                .into_iter()
                .map(|part| compile(part, object_input, elements))
                .collect::<Option<_>>()?;
            return Some(if token == "||" {
                Rule::First(rules)
            } else {
                Rule::Join(rules)
            });
        }
    }
    Some(Rule::Path(path(raw, object_input)?))
}

fn own<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    match value {
        Value::Object(map) => map.get(key),
        Value::Array(items) => key
            .parse::<usize>()
            .ok()
            .filter(|n| n.to_string() == key)
            .and_then(|n| items.get(n)),
        _ => None,
    }
}

fn numeric_key(key: &str) -> Option<u32> {
    key.parse::<u32>()
        .ok()
        .filter(|n| *n != u32::MAX && n.to_string() == key)
}

fn children(value: &Value) -> Vec<&Value> {
    match value {
        Value::Array(items) => items.iter().collect(),
        Value::Object(map) => {
            let mut sorted = Vec::new();
            let mut named = Vec::new();
            for (key, value) in map {
                match numeric_key(key) {
                    Some(index) => sorted.push((index, value)),
                    None => named.push(value),
                }
            }
            sorted.sort_unstable_by_key(|&(index, _)| index);
            sorted
                .into_iter()
                .map(|(_, value)| value)
                .chain(named)
                .collect()
        }
        _ => Vec::new(),
    }
}

fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::String(s) => !s.is_empty(),
        Value::Number(n) => n.as_f64().is_some_and(|n| n != 0.0),
        _ => true,
    }
}

fn select<'a>(
    value: &'a Value,
    steps: &[Step<'_>],
    hits: &mut Vec<&'a Value>,
    budget: &mut usize,
) -> Option<()> {
    *budget = budget.checked_sub(1)?;
    let Some((step, tail)) = steps.split_first() else {
        // The legacy rule engine applies Array.flat() once per path evaluation.
        if let Value::Array(items) = value {
            hits.extend(items);
        } else {
            hits.push(value);
        }
        return (hits.len() <= 150_000).then_some(());
    };
    match step {
        Step::Keys(keys) => {
            // JSONPath Plus supports own indexed properties on scalar strings.
            if value.is_string() && keys.iter().any(|key| numeric_key(key).is_some()) {
                return None;
            }
            for key in keys {
                if let Some(child) = own(value, key) {
                    select(child, tail, hits, budget)?;
                }
            }
        }
        Step::Descend => {
            select(value, tail, hits, budget)?;
            for child in children(value)
                .into_iter()
                .filter(|v| v.is_object() || v.is_array() || v.is_null())
            {
                select(child, steps, hits, budget)?;
            }
        }
        Step::Any => {
            for child in children(value) {
                select(child, tail, hits, budget)?;
            }
        }
        Step::Slice(start, end, step) => {
            if let Some(items) = value.as_array() {
                let len = items.len() as isize;
                let bound = |i: isize| {
                    (if i < 0 { len.saturating_add(i) } else { i }).clamp(0, len) as usize
                };
                let begin = bound(start.unwrap_or(0));
                let end = bound(end.unwrap_or(len));
                if let Some(items) = items.get(begin..end) {
                    for child in items.iter().step_by(*step) {
                        select(child, tail, hits, budget)?;
                    }
                }
            }
        }
        Step::Present(keys) => {
            for child in children(value) {
                *budget = budget.checked_sub(1)?;
                if keys
                    .iter()
                    .try_fold(child, |value, key| own(value, key))
                    .is_some_and(truthy)
                {
                    select(child, tail, hits, budget)?;
                }
            }
        }
    }
    Some(())
}

fn scalar(value: &Value) -> Option<String> {
    match value {
        Value::Null => Some(String::new()),
        Value::String(text) => Some(text.clone()),
        Value::Bool(flag) => Some(flag.to_string()),
        Value::Number(n) => {
            let integer = n.as_i64()?;
            (integer.unsigned_abs() <= 9_007_199_254_740_991).then(|| integer.to_string())
        }
        _ => None,
    }
}

impl Rule<'_> {
    fn elements<'a>(&self, input: &'a Value, budget: &mut usize) -> Option<Vec<&'a Value>> {
        match self {
            Self::Path(steps) => {
                let mut hits = Vec::new();
                select(input, steps, &mut hits, budget)?;
                Some(hits)
            }
            Self::First(rules) | Self::Join(rules) => {
                let mut hits = Vec::new();
                for rule in rules {
                    let items = rule.elements(input, budget)?;
                    if matches!(self, Self::First(_)) && !items.is_empty() {
                        return Some(items);
                    }
                    hits.extend(items);
                    if hits.len() > 150_000 {
                        return None;
                    }
                }
                Some(hits)
            }
            Self::Template(_, _) => None,
        }
    }

    fn text(&self, input: &Value, budget: &mut usize) -> Option<String> {
        match self {
            Self::Path(_) => {
                let mut output = String::new();
                for (i, value) in self.elements(input, budget)?.into_iter().enumerate() {
                    if i > 0 {
                        output.push('\n');
                    }
                    output.push_str(&scalar(value)?);
                    if output.len() > MAX_DATA {
                        return None;
                    }
                }
                Some(output)
            }
            Self::First(rules) | Self::Join(rules) => {
                let mut output = String::new();
                for rule in rules {
                    let result = rule.text(input, budget)?;
                    if result.is_empty() {
                        continue;
                    }
                    if matches!(self, Self::First(_)) {
                        return Some(result);
                    }
                    if !output.is_empty() {
                        output.push('\n');
                    }
                    output.push_str(&result);
                    if output.len() > MAX_DATA {
                        return None;
                    }
                }
                Some(output)
            }
            Self::Template(template, parts) => {
                let mut result = String::new();
                let mut last = 0;
                for (start, end, rule) in parts {
                    let text = rule.text(input, budget)?;
                    // Legacy JavaScript replace expands dollar escapes.
                    if text.contains('$') {
                        return None;
                    }
                    result.push_str(&template[last..*start]);
                    result.push_str(&text);
                    if result.len() > MAX_DATA {
                        return None;
                    }
                    last = *end;
                }
                result.push_str(&template[last..]);
                Some(result)
            }
        }
    }
}

type Fields<'a> = Vec<(&'a str, Option<Rule<'a>>, bool)>;

fn compile_fields(raw: &BTreeMap<String, Field>, object_input: bool) -> Option<Fields<'_>> {
    (raw.len() <= 24).then(|| {
        raw.iter()
            .map(|(name, field)| {
                (
                    name.as_str(),
                    compile(&field.rule, object_input, false),
                    field.clean,
                )
            })
            .collect()
    })
}

fn extract<'a>(
    fields: &Fields<'_>,
    input: &'a Value,
    budget: &mut usize,
) -> (Values, Option<&'a Value>) {
    let values: Values = fields
        .iter()
        .filter_map(|(name, rule, clean)| {
            let value = rule.as_ref()?.text(input, budget)?;
            let trimmed = value
                .trim_matches(|c: char| c != '\u{85}' && (c.is_whitespace() || c == '\u{feff}'));
            let value = if *clean {
                clean_text(trimmed)
            } else {
                trimmed.to_owned()
            };
            Some(((*name).to_owned(), value))
        })
        .collect();
    let needs_input = values.len() != fields.len();
    (values, needs_input.then_some(input))
}

fn complex_rows(input: &Value) -> bool {
    !matches!(input, Value::Object(_) | Value::Array(_))
}

pub fn parse(page: &Page, complete: bool) -> Option<Vec<u8>> {
    if page.json.len() > MAX_DATA {
        return None;
    }
    let document: Value = serde_json::from_str(&page.json).ok()?;
    let mut budget = MAX_WORK;
    let input = if page.init.is_empty() {
        &document
    } else {
        let rule @ Rule::Path(_) = compile(&page.init, page.object_input, false)? else {
            return None;
        };
        match rule.elements(&document, &mut budget)?.as_slice() {
            [object] if object.is_object() => *object,
            _ => return None,
        }
    };
    if complex_rows(input) {
        return None;
    }
    // Plain root keys are JSON only if the caller already held parsed data.
    let object_input = page.object_input && page.init.is_empty();
    let fields = compile_fields(&page.fields, object_input)?;
    let (fields, fallback) = extract(&fields, input, &mut budget);
    if complete && fallback.is_some() {
        return None;
    }
    let mut output = Parsed {
        fields,
        rows: Vec::new(),
        row_inputs: Vec::new(),
        initialized: (!page.init.is_empty() && fallback.is_some()).then_some(true),
    };
    if let Some(Rows {
        rule,
        limit,
        fields,
    }) = &page.rows
    {
        if *limit > 15_000 {
            return None;
        }
        let rule = compile(rule, object_input, true)?;
        let fields = compile_fields(fields, true)?;
        let hits = rule.elements(input, &mut budget)?;
        let mut left = MAX_DATA * 2;
        for row in hits.into_iter().take(*limit) {
            let (values, raw) = if complex_rows(row) {
                (Values::new(), Some(row))
            } else {
                extract(&fields, row, &mut budget)
            };
            let mut bytes: usize = values.values().map(String::len).sum();
            if let Some(raw) = raw {
                if complete {
                    return None;
                }
                bytes += serde_json::to_vec(raw).ok()?.len();
            }
            left = left.checked_sub(bytes)?;
            output.rows.push(values);
            output.row_inputs.push(raw);
        }
        if output.row_inputs.iter().all(Option::is_none) {
            output.row_inputs.clear();
        }
    } else if output.fields.is_empty() {
        return None;
    }
    serde_json::to_vec(&output).ok()
}

pub fn parse_json(data: &[u8]) -> Option<Vec<u8>> {
    parse(&serde_json::from_slice(data).ok()?, false)
}
