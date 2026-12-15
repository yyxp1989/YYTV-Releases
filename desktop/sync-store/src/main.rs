use rusqlite::{params, Connection, OpenFlags, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::{
    env, fs,
    io::{self, BufRead, Read, Write},
    os::unix::fs::OpenOptionsExt,
    path::Path,
};

type Result<T> = std::result::Result<T, Box<dyn std::error::Error>>;
const MAX_MESSAGE: u64 = 128 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
enum Request {
    Load,
    Commit {
        metadata: Map<String, Value>,
        documents: Vec<(String, Value)>,
    },
    Begin {
        metadata: Map<String, Value>,
    },
    Append {
        documents: Vec<(String, Value)>,
    },
    Finish,
}

fn load(db: &Connection) -> Result<Value> {
    let transaction = db.unchecked_transaction()?;
    let metadata = transaction
        .query_row("SELECT payload FROM state WHERE id = 1", [], |row| {
            row.get::<_, String>(0)
        })
        .optional()?;
    let Some(metadata) = metadata else {
        return Ok(Value::Null);
    };
    let mut state: Map<String, Value> = serde_json::from_str(&metadata)?;
    let mut documents = Map::new();
    {
        let mut query = transaction.prepare("SELECT key, payload FROM documents ORDER BY rowid")?;
        let rows = query.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })?;
        for row in rows {
            let (key, payload) = row?;
            documents.insert(key, serde_json::from_str(&payload)?);
        }
    }
    transaction.commit()?;
    state.insert("documents".into(), Value::Object(documents));
    Ok(Value::Object(state))
}

fn store_metadata(db: &Connection, metadata: Map<String, Value>) -> Result<()> {
    db.execute(
        "INSERT INTO state (id, payload) VALUES (1, ?1)
         ON CONFLICT(id) DO UPDATE SET payload=excluded.payload",
        [serde_json::to_string(&metadata)?],
    )?;
    Ok(())
}

fn store_documents(db: &Connection, documents: Vec<(String, Value)>) -> Result<()> {
    let mut upsert = db.prepare(
        "INSERT INTO documents (key, payload) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET payload=excluded.payload",
    )?;
    for (key, payload) in documents {
        upsert.execute(params![key, serde_json::to_string(&payload)?])?;
    }
    Ok(())
}

fn handle(db: &mut Connection, request: Request) -> Result<Value> {
    match request {
        Request::Load if db.is_autocommit() => return load(db),
        Request::Commit {
            metadata,
            documents,
        } if db.is_autocommit() => {
            let transaction = db.transaction()?;
            store_metadata(&transaction, metadata)?;
            store_documents(&transaction, documents)?;
            transaction.commit()?;
        }
        Request::Begin { metadata } if db.is_autocommit() => {
            db.execute_batch("BEGIN IMMEDIATE")?;
            store_metadata(db, metadata)?;
        }
        Request::Append { documents } if !db.is_autocommit() => store_documents(db, documents)?,
        Request::Finish if !db.is_autocommit() => db.execute_batch("COMMIT")?,
        _ => return Err(io::Error::other("同步数据库事务状态无效").into()),
    }
    Ok(Value::Null)
}

fn run(path: &Path, create: bool) -> Result<()> {
    if create {
        fs::OpenOptions::new()
            .mode(0o600)
            .write(true)
            .create_new(true)
            .open(path)?;
    }
    let mut db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    if create {
        let tx = db.transaction()?;
        tx.execute_batch(
            "CREATE TABLE state (id INTEGER PRIMARY KEY CHECK (id = 1), payload TEXT NOT NULL);
             CREATE TABLE documents (key TEXT NOT NULL UNIQUE, payload TEXT NOT NULL);
             PRAGMA user_version=1;",
        )?;
        tx.commit()?;
    }
    let version: i64 = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version != 1 {
        return Err(io::Error::other("同步数据库格式无效").into());
    }
    db.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA synchronous=EXTRA;")?;
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let mut buffer = Vec::new();
    loop {
        buffer.clear();
        let read = (&mut input)
            .take(MAX_MESSAGE + 1)
            .read_until(b'\n', &mut buffer)?;
        if read == 0 {
            return Ok(());
        }
        if read as u64 > MAX_MESSAGE {
            return Err(io::Error::other("同步请求超过大小限制").into());
        }
        let result = serde_json::from_slice(&buffer)
            .map_err(Into::into)
            .and_then(|request| handle(&mut db, request));
        let response = match result {
            Ok(result) => json!({ "result": result }),
            Err(error) => {
                if !db.is_autocommit() {
                    db.execute_batch("ROLLBACK")?;
                }
                json!({ "error": error.to_string() })
            }
        };
        serde_json::to_writer(&mut output, &response)?;
        output.write_all(b"\n")?;
        output.flush()?;
    }
}

fn main() -> Result<()> {
    let mut args = env::args_os().skip(1);
    let path = args
        .next()
        .ok_or_else(|| io::Error::other("缺少同步数据库路径"))?;
    let create = match args.next() {
        None => false,
        Some(value) if value == "--create" => true,
        _ => return Err(io::Error::other("未知同步数据库参数").into()),
    };
    run(Path::new(&path), create)
}
