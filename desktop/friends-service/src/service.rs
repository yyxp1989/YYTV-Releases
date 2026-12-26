use crate::{
    account::{self, Mailer},
    achievements, circles, content, social,
};
use rand::{rngs::OsRng, Rng, RngCore};
use rusqlite::{params, Connection, OptionalExtension, Row, Transaction, TransactionBehavior};
use serde::Serialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::Path,
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub(crate) const MINUTE: i64 = 60_000;
pub(crate) const DAY: i64 = 24 * 60 * MINUTE;
pub(crate) const ID_ALPHABET: &[u8] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

#[derive(Debug)]
pub enum Fault {
    User(u16, &'static str),
    Internal,
}
pub(crate) type Result<T> = std::result::Result<T, Fault>;
impl From<rusqlite::Error> for Fault {
    fn from(_: rusqlite::Error) -> Self {
        Self::Internal
    }
}
impl From<serde_json::Error> for Fault {
    fn from(_: serde_json::Error) -> Self {
        Self::Internal
    }
}

pub(crate) fn bad(reason: &'static str) -> Fault {
    Fault::User(400, reason)
}
pub(crate) fn missing() -> Fault {
    Fault::User(404, "该内容已不可用")
}
pub(crate) fn login_required() -> Fault {
    Fault::User(401, "请登录 YYTV 账号")
}
pub(crate) fn denied() -> Fault {
    Fault::User(403, "你没有权限执行此操作")
}
pub(crate) fn ok() -> Value {
    json!({ "ok": true })
}
pub(crate) fn now() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}
pub(crate) fn random<const N: usize>() -> String {
    let mut bytes = [0; N];
    OsRng.fill_bytes(&mut bytes);
    hex::encode(bytes)
}
pub(crate) fn public_id() -> String {
    (0..8)
        .map(|_| ID_ALPHABET[OsRng.gen_range(0..ID_ALPHABET.len())] as char)
        .collect()
}
pub(crate) fn digest(text: &str) -> String {
    hex::encode(Sha256::digest(text))
}
pub(crate) fn text(value: &Value, limit: usize) -> Result<&str> {
    let value = value.as_str().ok_or_else(|| bad("请检查填写内容"))?.trim();
    if value.chars().count() > limit || value.contains('\0') {
        return Err(bad("填写内容过长或包含无效字符"));
    }
    Ok(value)
}
pub(crate) fn label(value: &Value, limit: usize) -> Result<&str> {
    let value = text(value, limit)?;
    if value.chars().any(char::is_control) {
        return Err(bad("请检查名称"));
    }
    Ok(value)
}
pub(crate) fn flag(value: &Value) -> Result<bool> {
    value.as_bool().ok_or_else(|| bad("请选择要使用的设置"))
}
pub(crate) fn hex_id(value: &str, length: usize) -> bool {
    value.len() == length && value.bytes().all(|byte| byte.is_ascii_hexdigit())
}
pub(crate) fn key(value: &Value) -> Result<&str> {
    let value = text(value, 32)?;
    if !hex_id(value, 32) {
        return Err(bad("操作编号无效"));
    }
    Ok(value)
}

pub(crate) const PERSON_COLUMNS: &str = "a.id,a.public_id,a.name,a.avatar";
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Person {
    pub id: String,
    pub public_id: String,
    pub name: String,
    pub avatar: Option<String>,
}
pub(crate) fn person(row: &Row<'_>) -> rusqlite::Result<Person> {
    Ok(Person {
        id: row.get(0)?,
        public_id: row.get(1)?,
        name: row.get(2)?,
        avatar: row.get(3)?,
    })
}
pub(crate) fn person_by_id(tx: &Connection, id: &str) -> Result<Person> {
    tx.query_row(
        &format!("SELECT {PERSON_COLUMNS} FROM accounts a WHERE a.id=?1"),
        [id],
        person,
    )
    .optional()?
    .ok_or_else(missing)
}

pub(crate) fn rows<T>(
    db: &Connection,
    sql: &str,
    parameters: impl rusqlite::Params,
    map: impl FnMut(&Row<'_>) -> rusqlite::Result<T>,
) -> rusqlite::Result<Vec<T>> {
    db.prepare(sql)?.query_map(parameters, map)?.collect()
}

pub struct AccountService {
    pub(crate) db: Mutex<Connection>,
    pub(crate) mailer: Mailer,
    pub(crate) origin: String,
    pub(crate) passwords: account::Passwords,
}
impl AccountService {
    pub fn open(
        file: &Path,
        mailer: Mailer,
        origin: String,
    ) -> std::result::Result<Self, Box<dyn std::error::Error>> {
        if fs::symlink_metadata(file).is_ok_and(|info| !info.is_file()) {
            return Err("好友数据库路径必须是普通文件".into());
        }
        OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .open(file)?;
        fs::set_permissions(file, fs::Permissions::from_mode(0o600))?;
        let mut db = Connection::open(file)?;
        db.busy_timeout(Duration::from_secs(2))?;
        db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;")?;
        initialize(&mut db, mailer.is_preview())?;
        Ok(Self {
            db: Mutex::new(db),
            mailer,
            origin,
            passwords: account::Passwords::new()?,
        })
    }

    pub(crate) fn transaction<T>(
        &self,
        handler: impl FnOnce(&Transaction<'_>) -> Result<T>,
    ) -> Result<T> {
        let mut db = self.db.lock().map_err(|_| Fault::Internal)?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let value = handler(&tx)?;
        tx.commit()?;
        Ok(value)
    }

    pub(crate) fn limit(
        &self,
        bucket: &str,
        subject: &str,
        duration: i64,
        maximum: i64,
    ) -> Result<()> {
        let hash = digest(&format!("{bucket}:{subject}"));
        let at = now();
        self.transaction(|tx| {
            tx.execute("DELETE FROM rate_windows WHERE since<=?1", [at - DAY])?;
            let count: i64 = tx.query_row(
                "INSERT INTO rate_windows VALUES(?1,?2,1)
                ON CONFLICT(key) DO UPDATE SET count=CASE WHEN since<=?3 THEN 1 ELSE count+1 END,
                since=CASE WHEN since<=?3 THEN ?2 ELSE since END RETURNING count",
                params![hash, at, at - duration],
                |row| row.get(0),
            )?;
            if count > maximum {
                return Err(Fault::User(429, "操作次数较多，请稍后再试"));
            }
            Ok(())
        })
    }

    pub fn call(&self, action: &str, token: &str, input: &Value, peer: &str) -> Result<Value> {
        if !input.is_object() {
            return Err(bad("请求格式无效"));
        }
        match action {
            "identity" => return account::identity(self, input, peer, false),
            "account-register" => return account::identity(self, input, peer, true),
            "password-login" => return account::login(self, input, peer),
            "account-begin" => return account::begin_binding(self, token, input, peer),
            "account-recover" => return account::recover(self, input, peer),
            "account-confirm" => return account::confirm(self, input, peer),
            "account-reset" => return account::reset(self, input, peer),
            "friend-request" | "friend-lookup" | "circle-join" | "circle-preview" => {
                let session = self.transaction(|tx| account::session(tx, token))?;
                self.limit(action, &session.account, MINUTE, 24)?;
                self.limit(action, peer, MINUTE, 90)?;
            }
            _ => {}
        }
        let social_limit = match action {
            "share" | "share-edit" | "finished" | "finished-auto" => Some(("social-sharing", 60)),
            "note" | "react" => Some(("social-interaction", 120)),
            _ => None,
        };
        if let Some((bucket, maximum)) = social_limit {
            let account = self.transaction(|tx| {
                let current = account::session(tx, token)?;
                account::require_configured(tx, &current.account)?;
                Ok(current.account)
            })?;
            self.limit(bucket, &account, MINUTE, maximum)?;
        }

        self.transaction(|tx| {
            let current = account::session(tx, token)?;
            let me = current.account.as_str();
            match action {
                "retire-temporary" => {
                    let temporary = tx
                        .query_row(include_str!("temporary-identity.sql"), [me], |_| Ok(()))
                        .optional()?
                        .is_some();
                    if temporary {
                        tx.execute("DELETE FROM scopes WHERE id=?", [me])?;
                        tx.execute(
                            "DELETE FROM accounts WHERE id=? AND email IS NULL AND password IS NULL",
                            [me],
                        )?;
                    }
                    Ok(json!({"retired":temporary}))
                }
                "status" => {
                    account::touch(tx, &current)?;
                    content::status(tx, me, input["includeBooks"] == true)
                }
                "presence" | "profile" | "profile-update" | "devices" | "device-remove"
                | "logout" => account::manage(tx, &current, action, input),
                "home" => social::home(tx, me),
                _ => {
                    account::require_configured(tx, me)?;
                    if action.starts_with("friend-") {
                        social::call(tx, me, action, input)
                    } else if action.starts_with("achievement-") {
                        achievements::call(tx, me, action, input)
                    } else if action.starts_with("circle-") {
                        circles::call(tx, me, action, input)
                    } else {
                        content::call(tx, me, action, input)
                    }
                }
            }
        })
    }
}

fn initialize(
    db: &mut Connection,
    preview: bool,
) -> std::result::Result<(), Box<dyn std::error::Error>> {
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let version: i64 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
    if version == 0 {
        let legacy: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='accounts')",
            [],
            |row| row.get(0),
        )?;
        if legacy {
            if !preview {
                return Err("旧好友预览库需要在预览模式迁移".into());
            }
            tx.execute_batch("DROP INDEX IF EXISTS notes_thread;")?;
            for name in [
                "accounts", "sessions", "friends", "threads", "notes", "reads", "finished",
            ] {
                tx.execute_batch(&format!("ALTER TABLE {name} RENAME TO old_{name};"))?;
            }
        }
        tx.execute_batch(include_str!("schema.sql"))?;
        if legacy {
            tx.execute_batch(include_str!("legacy.sql"))?;
            for id in rows(&tx, "SELECT id FROM accounts", [], |r| {
                r.get::<_, String>(0)
            })? {
                loop {
                    if tx.execute(
                        "UPDATE accounts SET public_id=?2 WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM accounts WHERE public_id=?2)",
                        params![id, public_id()],
                    )? == 1 { break; }
                }
            }
            for (scope, viewer, media_key, media, at) in rows(
                &tx,
                "SELECT lo||hi,viewer,media_key,media,at FROM old_finished",
                [],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, i64>(4)?,
                    ))
                },
            )? {
                tx.execute(
                    "INSERT INTO threads(id,scope,media_key,media) VALUES(?1,?2,?3,?4)
                    ON CONFLICT(scope,media_key) DO NOTHING",
                    params![random::<16>(), scope, media_key, media],
                )?;
                tx.execute("INSERT INTO finished(thread,viewer,at) SELECT id,?3,?4 FROM threads WHERE scope=?1 AND media_key=?2",
                    params![scope,media_key,viewer,at])?;
            }
            for name in [
                "old_reads",
                "old_notes",
                "old_finished",
                "old_threads",
                "old_friends",
                "old_sessions",
                "invites",
                "login_codes",
                "mail_budget",
                "old_accounts",
            ] {
                tx.execute_batch(&format!("DROP TABLE {name};"))?;
            }
        }
        tx.execute_batch(
            "CREATE TABLE service_mode (preview INTEGER NOT NULL CHECK(preview IN (0,1)));",
        )?;
        tx.execute("INSERT INTO service_mode VALUES(?1)", [preview])?;
        tx.pragma_update(None, "user_version", 1)?;
    } else if !(1..=4).contains(&version) {
        return Err("好友数据库版本不兼容".into());
    }
    if version < 2 {
        tx.execute_batch(include_str!("follows.sql"))?;
        tx.pragma_update(None, "user_version", 2)?;
    }
    if version < 3 {
        tx.execute_batch(include_str!("achievements.sql"))?;
        tx.pragma_update(None, "user_version", 3)?;
    }
    if version < 4 {
        tx.execute_batch(include_str!("achievement-totals.sql"))?;
        tx.pragma_update(None, "user_version", 4)?;
    }
    let local: bool = tx.query_row("SELECT preview FROM service_mode", [], |row| row.get(0))?;
    if local != preview {
        return Err("预览与正式好友服务必须使用不同资料目录".into());
    }
    tx.commit()?;
    Ok(())
}
