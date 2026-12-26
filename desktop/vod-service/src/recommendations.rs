use serde_json::{Map, Value};
use std::collections::HashSet;

type Record = Map<String, Value>;

fn property(item: &Record, name: &str) -> bool {
    match item.get(name) {
        None | Some(Value::Null | Value::Bool(false)) => false,
        Some(Value::String(text)) => !text.is_empty(),
        Some(Value::Number(n)) => n.as_f64() != Some(0.0),
        Some(_) => true,
    }
}

pub fn merge(input: Vec<(String, Record)>) -> Vec<Record> {
    let mut result = Vec::<(String, Record)>::new();
    for (title, item) in input {
        let existing = result.iter_mut().find(|(current_title, current)| {
            (property(current, "doubanId") && current.get("doubanId") == item.get("doubanId"))
                || (property(current, "bangumiId")
                    && current.get("bangumiId") == item.get("bangumiId"))
                || (current.get("kind") == item.get("kind")
                    && current_title == &title
                    && property(current, "year")
                    && current.get("year") == item.get("year")
                    && !["bangumiId", "doubanId"]
                        .iter()
                        .any(|id| property(current, id) && property(&item, id)))
        });
        let Some((current_title, current)) = existing else {
            result.push((title, item));
            continue;
        };
        let old_title = current.get("title").cloned();
        let prefer_bangumi = item.get("kind").and_then(Value::as_str) == Some("anime")
            && property(&item, "bangumiId")
            && !property(current, "bangumiId");
        if prefer_bangumi || (!property(current, "title") && property(&item, "title")) {
            *current_title = title;
        }
        for (key, value) in &item {
            let prefer_display = prefer_bangumi
                && matches!(key.as_str(), "id" | "title" | "cover")
                && property(&item, key);
            if prefer_display
                || (!value.is_array() && value.as_str() != Some("") && !property(current, key))
            {
                current.insert(key.to_owned(), value.clone());
            }
        }
        let mut aliases = Vec::new();
        for name in old_title.iter().chain(item.get("title")).chain(
            [current.get("titleAliases"), item.get("titleAliases")]
                .into_iter()
                .flatten()
                .filter_map(Value::as_array)
                .flatten(),
        ) {
            if name.is_string() && Some(name) != current.get("title") && !aliases.contains(name) {
                aliases.push(name.clone());
            }
        }
        if !aliases.is_empty() {
            current.insert("titleAliases".into(), Value::Array(aliases));
        }
        for field in ["providers", "regions", "genres"] {
            let previous = current
                .get(field)
                .and_then(Value::as_array)
                .into_iter()
                .flatten();
            let more = item
                .get(field)
                .and_then(Value::as_array)
                .into_iter()
                .flatten();
            let mut seen = HashSet::new();
            let values = previous
                .chain(more)
                .filter(|value| seen.insert(*value))
                .cloned()
                .collect();
            current.insert(field.to_owned(), Value::Array(values));
        }
        for (field, value) in [("kind", "anime"), ("tvType", "variety")] {
            if item.get(field).and_then(Value::as_str) == Some(value) {
                current.insert(field.to_owned(), value.into());
            }
        }
    }
    result.into_iter().map(|(_, item)| item).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn prefers_bangumi_display_and_keeps_douban_score() {
        let input = json!([
            ["same", {"title":"A", "id":"douban:1","kind":"anime","year":"2026","doubanId":"1","doubanRating":7.1}],
            ["same", {"title":"B", "id":"bangumi:2","kind":"anime","year":"2026","bangumiId":"2","cover":"bgm","bangumiRating":6.0}]
        ]);
        let result = merge(serde_json::from_value(input).unwrap());
        assert_eq!(result.len(), 1);
        assert_eq!(result[0]["id"], "bangumi:2");
        assert_eq!(result[0]["title"], "B");
        assert_eq!(result[0]["cover"], "bgm");
        assert_eq!(result[0]["titleAliases"], json!(["A"]));
        assert_eq!(result[0]["doubanRating"], 7.1);
        assert_eq!(result[0]["bangumiRating"], 6.0);
    }

    #[test]
    fn distinct_provider_ids_survive_title_and_year_collisions() {
        for kind in ["movie", "tv", "anime"] {
            let rows = json!([
                ["a", {"kind":kind, "year":"2025", "doubanId":"101"}],
                ["a", {"kind":kind, "year":"2025", "doubanId":"102"}]
            ]);
            assert_eq!(merge(serde_json::from_value(rows).unwrap()).len(), 2);
        }
    }

    #[test]
    fn deduplicates_provider_and_title_year_matches_preserving_order() {
        let input = json!([
            ["a", {"title":"A", "kind":"tv", "year":"2020", "doubanId":"01", "providers":["douban"],"genres":[],"regions":[]}],
            ["a", {"title":"A", "kind":"tv", "year":"2021", "providers":["hot-list"],"genres":[],"regions":[]}],
            ["b", {"title":"B", "kind":"anime", "year":"2020", "doubanId":"01", "bangumiId":"1", "providers":["bangumi"],"genres":["动画"],"regions":[]}],
            ["b", {"title":"B", "kind":"anime", "year":"2020", "providers":["hot-list"],"genres":["动画"],"regions":[]}]
        ]);
        let result = merge(serde_json::from_value(input).unwrap());
        assert_eq!(result.len(), 2);
        assert_eq!(result[0]["title"], "B");
        assert_eq!(result[0]["kind"], "anime");
        assert_eq!(
            result[0]["providers"],
            json!(["douban", "bangumi", "hot-list"])
        );
        assert_eq!(result[1]["year"], "2021");
    }
}

#[derive(serde::Serialize)]
pub struct Rating {
    rating: f64,
    votes: u64,
}

fn source_identity(path: &std::path::Path) -> std::io::Result<String> {
    use std::os::unix::fs::MetadataExt;
    let meta = std::fs::metadata(path)?;
    if !meta.is_file() || meta.len() > 25 * 1024 * 1024 {
        return Err(std::io::Error::other("IMDb 评分索引超出限制"));
    }
    Ok(format!(
        "1:{}:{}:{}:{}",
        meta.ino(),
        meta.mtime(),
        meta.mtime_nsec(),
        meta.len()
    ))
}

fn scan_ratings(
    path: &std::path::Path,
    mut insert: impl FnMut(&str, f64, u64) -> std::io::Result<()>,
) -> std::io::Result<()> {
    use std::io::{BufRead, BufReader, Read};
    let file = std::fs::File::open(path)?;
    let mut input = BufReader::new(flate2::read::MultiGzDecoder::new(
        file.take(25 * 1024 * 1024 + 1),
    ));
    let mut line = Vec::new();
    let mut read_total = 0;
    loop {
        line.clear();
        let read = (&mut input).take(4097).read_until(b'\n', &mut line)?;
        if read == 0 {
            return Ok(());
        }
        read_total += read;
        if read > 4096 || read_total > 200 * 1024 * 1024 {
            return Err(std::io::Error::other("IMDb 评分索引超出限制"));
        }
        let Ok(text) = std::str::from_utf8(&line) else {
            continue;
        };
        let mut fields = text.trim_end_matches(['\r', '\n']).split('\t');
        let Some(id) = fields.next() else { continue };
        if !id.strip_prefix("tt").is_some_and(|id| {
            (7..=10).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_digit())
        }) {
            continue;
        }
        let (Some(rating), Some(votes)) = (
            fields.next().and_then(|score| score.parse::<f64>().ok()),
            fields.next().and_then(|votes| votes.parse::<u64>().ok()),
        ) else {
            continue;
        };
        if (0.0..=10.0).contains(&rating)
            && rating > 0.0
            && (1..=9_007_199_254_740_991).contains(&votes)
        {
            insert(id, rating, votes)?;
        }
    }
}

fn open_ratings(index: &std::path::Path) -> rusqlite::Result<rusqlite::Connection> {
    let db =
        rusqlite::Connection::open_with_flags(index, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.pragma_update(None, "trusted_schema", "OFF")?;
    Ok(db)
}

fn build_ratings(
    path: &std::path::Path,
    index: &std::path::Path,
    expected: &str,
) -> std::io::Result<()> {
    let sqlite_error = std::io::Error::other;
    let temp = tempfile::NamedTempFile::new_in(
        index.parent().unwrap_or_else(|| std::path::Path::new(".")),
    )?;
    let mut db = rusqlite::Connection::open(temp.path()).map_err(sqlite_error)?;
    db.execute_batch("PRAGMA cache_size=-4096; CREATE TABLE revision (source TEXT NOT NULL); CREATE TABLE rating (id TEXT PRIMARY KEY, rating REAL NOT NULL, votes INTEGER NOT NULL) WITHOUT ROWID;").map_err(sqlite_error)?;
    let tx = db.transaction().map_err(sqlite_error)?;
    {
        let mut write = tx
            .prepare("INSERT OR IGNORE INTO rating VALUES (?1,?2,?3)")
            .map_err(sqlite_error)?;
        scan_ratings(path, |id, rating, votes| {
            write
                .execute(rusqlite::params![id, rating, votes as i64])
                .map_err(sqlite_error)?;
            Ok(())
        })?;
    }
    if source_identity(path)? != expected {
        return Err(std::io::Error::other("IMDb 评分文件已更新"));
    }
    tx.execute("INSERT INTO revision VALUES (?1)", [expected])
        .map_err(sqlite_error)?;
    tx.commit().map_err(sqlite_error)?;
    drop(db);
    temp.as_file().sync_all()?;
    temp.persist(index).map_err(|error| error.error)?;
    Ok(())
}

pub fn imdb_ratings(
    path: &std::path::Path,
    directory: &std::path::Path,
    ids: Vec<String>,
) -> std::io::Result<std::collections::HashMap<String, Rating>> {
    let expected = source_identity(path)?;
    std::fs::create_dir_all(directory)?;
    let index = directory.join("imdb-title.ratings.sqlite");
    let existing = open_ratings(&index).ok().filter(|db| {
        db.query_row("SELECT source FROM revision", [], |r| r.get::<_, String>(0))
            .is_ok_and(|version| version == expected)
    });
    let db = match existing {
        Some(db) => db,
        None => {
            build_ratings(path, &index, &expected)?;
            open_ratings(&index).map_err(std::io::Error::other)?
        }
    };
    let mut query = db
        .prepare("SELECT rating,votes FROM rating WHERE id=?1")
        .map_err(std::io::Error::other)?;
    let mut result = std::collections::HashMap::with_capacity(ids.len());
    for id in ids {
        use rusqlite::OptionalExtension;
        if let Some(rating) = query
            .query_row([&id], |row| {
                Ok(Rating {
                    rating: row.get(0)?,
                    votes: row.get::<_, i64>(1)? as u64,
                })
            })
            .optional()
            .map_err(std::io::Error::other)?
        {
            result.insert(id, rating);
        }
    }
    Ok(result)
}
