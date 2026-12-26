use crate::service::{
    bad, denied, digest, flag, hex_id, label, login_required, missing, now, ok, person_by_id,
    public_id, random, rows, text, AccountService, Fault, Result, DAY, MINUTE,
};
use argon2::{
    password_hash::{PasswordHash, SaltString},
    Argon2, PasswordHasher, PasswordVerifier,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{codecs::jpeg::JpegEncoder, ImageFormat, ImageReader, Limits};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{
    fs::{self, OpenOptions},
    io::{Cursor, Write},
    os::unix::fs::OpenOptionsExt,
    path::PathBuf,
    process::{Command, Stdio},
    sync::atomic::{AtomicUsize, Ordering},
    time::{Duration, Instant},
};

pub struct Passwords {
    active: AtomicUsize,
    dummy: String,
}
impl Passwords {
    pub fn new() -> std::result::Result<Self, argon2::password_hash::Error> {
        let salt = SaltString::generate(rand::rngs::OsRng);
        Ok(Self {
            active: AtomicUsize::new(0),
            dummy: Argon2::default()
                .hash_password(random::<32>().as_bytes(), &salt)?
                .to_string(),
        })
    }

    fn work<T>(&self, operation: impl FnOnce() -> Result<T>) -> Result<T> {
        self.active
            .try_update(Ordering::AcqRel, Ordering::Acquire, |n| {
                (n < 2).then_some(n + 1)
            })
            .map_err(|_| Fault::User(429, "登录请求较多，请稍后再试"))?;
        struct Slot<'a>(&'a AtomicUsize);
        impl Drop for Slot<'_> {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Ordering::Release);
            }
        }
        let _slot = Slot(&self.active);
        operation()
    }

    fn hash(&self, password: &str) -> Result<String> {
        self.work(|| {
            let salt = SaltString::generate(rand::rngs::OsRng);
            Ok(Argon2::default()
                .hash_password(password.as_bytes(), &salt)
                .map_err(|_| Fault::Internal)?
                .to_string())
        })
    }

    fn verify(&self, password: &str, digest: Option<&str>) -> Result<bool> {
        self.work(|| {
            let hash =
                PasswordHash::new(digest.unwrap_or(&self.dummy)).map_err(|_| Fault::Internal)?;
            let valid = Argon2::default()
                .verify_password(password.as_bytes(), &hash)
                .is_ok();
            Ok(valid && digest.is_some())
        })
    }
}

pub fn valid_email(value: &str) -> bool {
    let Some((local, host)) = value.split_once('@') else {
        return false;
    };
    value.len() <= 254
        && !local.is_empty()
        && local.len() <= 64
        && local.as_bytes()[0].is_ascii_alphanumeric()
        && local
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._+-".contains(&byte))
        && host.contains('.')
        && host.split('.').all(|label| {
            !label.is_empty()
                && label.len() <= 63
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
        })
}
pub(crate) fn email(value: &Value) -> Result<String> {
    let email = text(value, 254)?.to_ascii_lowercase();
    if !valid_email(&email) {
        return Err(bad("请输入有效的邮箱"));
    }
    Ok(email)
}
fn password(value: &Value, new: bool) -> Result<&str> {
    let value = value
        .as_str()
        .filter(|v| v.len() <= 512 && !v.contains('\0'))
        .ok_or_else(|| bad("请输入有效的密码"))?;
    if new
        && (!(6..=12).contains(&value.len())
            || !value
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'@' | b'_')))
    {
        return Err(bad("密码须为 6～12 位，仅限英文字母、数字、@ 和下划线"));
    }
    Ok(value)
}

#[derive(Clone)]
pub enum Mailer {
    Preview(PathBuf),
    Sendmail { program: PathBuf, from: String },
}
impl Mailer {
    pub fn is_preview(&self) -> bool {
        matches!(self, Self::Preview(_))
    }

    fn deliver(&self, email: &str, link: &str, kind: &str) -> std::io::Result<()> {
        match self {
            Self::Preview(directory) => {
                let temporary = directory.join(format!(".{}", random::<16>()));
                let result = (|| {
                    let mut file = OpenOptions::new()
                        .write(true)
                        .create_new(true)
                        .mode(0o600)
                        .open(&temporary)?;
                    writeln!(file, "{link}")?;
                    fs::rename(&temporary, directory.join(format!("{email}.{kind}.link")))
                })();
                if result.is_err() {
                    let _ = fs::remove_file(temporary);
                }
                result
            }
            Self::Sendmail { program, from } => {
                let mut child = Command::new(program)
                    .args(["-oi", "-t"])
                    .stdin(Stdio::piped())
                    .stdout(Stdio::null())
                    .stderr(Stdio::null())
                    .spawn()?;
                let subject = if kind == "bind" {
                    "Confirm your YYTV email"
                } else {
                    "Reset your YYTV password"
                };
                let written = child.stdin.take().ok_or_else(|| std::io::Error::other("邮件投递无法使用"))
                    .and_then(|mut stdin| write!(stdin, "From: {from}\nTo: {email}\nSubject: {subject}\nContent-Type: text/plain; charset=UTF-8\n\n{link}\n\n请在 20 分钟内打开链接并确认。\n"));
                let started = Instant::now();
                while started.elapsed() < Duration::from_secs(4) && written.is_ok() {
                    if let Some(status) = child.try_wait()? {
                        return if status.success() {
                            Ok(())
                        } else {
                            Err(std::io::Error::other("邮件未发送"))
                        };
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
                let _ = child.kill();
                let _ = child.wait();
                Err(std::io::Error::other("邮件投递失败"))
            }
        }
    }

    fn clear_preview(&self, email: &str, kind: &str) {
        if let Self::Preview(directory) = self {
            let _ = fs::remove_file(directory.join(format!("{email}.{kind}.link")));
        }
    }
}

pub(crate) struct Session {
    pub account: String,
    digest: String,
    seen: i64,
}
pub(crate) fn session(db: &Connection, token: &str) -> Result<Session> {
    if !hex_id(token, 64) {
        return Err(login_required());
    }
    let digest = digest(token);
    let (account, seen) = db
        .query_row(
            "SELECT account,seen FROM sessions WHERE digest=?1 AND expires>?2",
            params![digest, now()],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()?
        .ok_or_else(login_required)?;
    Ok(Session {
        account,
        digest,
        seen,
    })
}
pub(crate) fn touch(db: &Connection, session: &Session) -> Result<()> {
    let at = now();
    if session.seen <= at - DAY {
        db.execute(
            "UPDATE sessions SET seen=?2,expires=?3 WHERE digest=?1",
            params![session.digest, at, at + 90 * DAY],
        )?;
    }
    Ok(())
}
pub(crate) fn configured(db: &Connection, id: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT email IS NOT NULL AND password IS NOT NULL FROM accounts WHERE id=?1",
        [id],
        |r| r.get(0),
    )?)
}
pub(crate) fn require_configured(db: &Connection, id: &str) -> Result<()> {
    if !configured(db, id)? {
        return Err(Fault::User(403, "请先设置账号"));
    }
    Ok(())
}

fn start_session(db: &Connection, id: &str, device: &str) -> Result<Value> {
    let at = now();
    let token = random::<32>();
    db.execute("DELETE FROM sessions WHERE expires<=?1", [at])?;
    db.execute(
        "INSERT INTO sessions VALUES(?1,?2,?3,?4,?5)",
        params![digest(&token), id, at + 90 * DAY, device, at],
    )?;
    Ok(json!({ "account": person_by_id(db,id)?, "token":token }))
}
fn device(input: &Value) -> Result<&str> {
    Ok(input
        .get("device")
        .map(|v| label(v, 48))
        .transpose()?
        .filter(|v| !v.is_empty())
        .unwrap_or("Mac"))
}
pub(crate) fn identity(service: &AccountService, input: &Value, peer: &str, register: bool) -> Result<Value> {
    let device = device(input)?;
    service.limit("identity", peer, 60 * MINUTE, 40)?;
    let id = random::<16>();
    let (address, hash) = if register {
        let address = email(&input["email"])?;
        let hash = service.passwords.hash(password(&input["password"], true)?)?;
        (Some(address), Some(hash))
    } else {
        (None, None)
    };
    service.transaction(|db| {
        if let Some(email) = &address {
            email_conflict(db, &id, email)?;
        }
        loop {
            let public = public_id();
            if db.execute(
                "INSERT INTO accounts(id,public_id,name,email,password) VALUES(?1,?2,?3,?4,?5) ON CONFLICT(public_id) DO NOTHING",
                params![id, public, "momo", address, hash],
            )? == 1 { break; }
        }
        db.execute("INSERT INTO scopes VALUES(?1,'direct')",[&id])?;
        db.execute("INSERT INTO members(scope,account) VALUES(?1,?1)",[&id])?;
        start_session(db, &id, device)
    })
}
pub(crate) fn login(service: &AccountService, input: &Value, peer: &str) -> Result<Value> {
    let email = email(&input["email"])?;
    let password = password(&input["password"], false)?;
    let device = device(input)?;
    service.limit("login-ip", peer, 10 * MINUTE, 60)?;
    service.limit("login-email", &email, 10 * MINUTE, 12)?;
    let candidate = service.transaction(|db| {
        Ok(db
            .query_row(
                "SELECT id,password FROM accounts WHERE email=?1 AND password IS NOT NULL",
                [&email],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
            )
            .optional()?)
    })?;
    let invalid = || Fault::User(401, "邮箱或密码不正确");
    if !service
        .passwords
        .verify(password, candidate.as_ref().map(|row| row.1.as_str()))?
    {
        return Err(invalid());
    }
    let (id, hash) = candidate.ok_or_else(invalid)?;
    service.transaction(|db| {
        let unchanged: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM accounts WHERE id=?1 AND email=?2 AND password=?3)",
            params![id, email, hash],
            |r| r.get(0),
        )?;
        if !unchanged {
            return Err(invalid());
        }
        start_session(db, &id, device)
    })
}

fn email_conflict(db: &Connection, id: &str, email: &str) -> Result<()> {
    let taken: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM accounts WHERE email=?1 AND id<>?2)",
        params![email, id],
        |r| r.get(0),
    )?;
    if taken {
        return Err(Fault::User(409, "该邮箱已被使用"));
    }
    Ok(())
}

pub(crate) fn begin_binding(
    service: &AccountService,
    token: &str,
    input: &Value,
    peer: &str,
) -> Result<Value> {
    let email = email(&input["email"])?;
    let proposed = password(&input["password"], true)?;
    let (current, basis) = service.transaction(|db| {
        let current = session(db, token)?;
        let basis: Option<String> = db.query_row(
            "SELECT password FROM accounts WHERE id=?1",
            [&current.account],
            |r| r.get(0),
        )?;
        Ok((current, basis))
    })?;
    service.limit("bind-ip", peer, MINUTE, 20)?;
    service.limit("bind-user", &current.account, MINUTE, 4)?;
    service.transaction(|db| email_conflict(db, &current.account, &email))?;
    if basis.is_some()
        && !service.passwords.verify(
            password(&input["currentPassword"], false)?,
            basis.as_deref(),
        )?
    {
        return Err(Fault::User(403, "当前密码不正确"));
    }
    if basis.is_some() {
        service.limit("mail-email", &email, MINUTE, 1)?;
        service.limit("mail-global", "", MINUTE, 30)?;
    }
    let hash = service.passwords.hash(proposed)?;
    let raw = random::<32>();
    let digest = digest(&raw);
    service.transaction(|db| {
        session(db, token)?;
        let unchanged: bool = db.query_row(
            "SELECT password IS ?2 FROM accounts WHERE id=?1",
            params![current.account, basis],
            |r| r.get(0),
        )?;
        if !unchanged {
            return Err(denied());
        }
        email_conflict(db, &current.account, &email)?;
        if basis.is_none() {
            db.execute(
                "UPDATE accounts SET email=?1,password=?2 WHERE id=?3",
                params![email, hash, current.account],
            )?;
            db.execute(
                "DELETE FROM account_links WHERE account=?1",
                [&current.account],
            )?;
            return Ok(());
        }
        let now = now();
        db.execute(
            "DELETE FROM account_links WHERE expires<=?1 OR (kind='bind' AND account=?2)",
            params![now, current.account],
        )?;
        db.execute(
            "INSERT INTO account_links VALUES(?1,'bind',?2,?3,?4,?5,?6,?7)",
            params![
                digest,
                current.account,
                email,
                hash,
                basis,
                current.digest,
                now + 20 * MINUTE
            ],
        )?;
        Ok(())
    })?;
    if basis.is_none() {
        return Ok(json!({"ok":true,"setup":true}));
    }
    let link = format!("{}/mail/confirm#{}", service.origin, raw);
    if service.mailer.deliver(&email, &link, "bind").is_err() {
        service.transaction(|db| {
            db.execute("DELETE FROM account_links WHERE digest=?1", [&digest])?;
            Ok(())
        })?;
        return Err(Fault::User(503, "确认邮件发送失败，请稍后重试"));
    }
    Ok(ok())
}

pub(crate) fn recover(service: &AccountService, input: &Value, peer: &str) -> Result<Value> {
    let email = email(&input["email"])?;
    service.limit("recover-ip", peer, MINUTE, 20)?;
    for (bucket, subject, limit) in [("mail-email", email.as_str(), 1), ("mail-global", "", 30)] {
        match service.limit(bucket, subject, MINUTE, limit) {
            Ok(()) => {}
            Err(Fault::User(429, _)) => return Ok(ok()),
            Err(error) => return Err(error),
        }
    }
    let raw = random::<32>();
    let digest = digest(&raw);
    let exists = service.transaction(|db| {
        let at = now();
        db.execute("DELETE FROM account_links WHERE expires<=?1 OR (kind='reset' AND email=?2)",params![at,email])?;
        Ok(db.execute("INSERT INTO account_links
            SELECT ?1,'reset',id,email,NULL,password,NULL,?3 FROM accounts WHERE email=?2 AND password IS NOT NULL",
            params![digest,email,at+20*MINUTE])? == 1)
    })?;
    if exists {
        let link = format!("{}/mail/reset#{}", service.origin, raw);
        let mailer = service.mailer.clone();
        if mailer.is_preview() {
            let _ = mailer.deliver(&email, &link, "reset");
        } else {
            // The global mail budget bounds this work. Response timing must not reveal mailbox membership.
            std::thread::spawn(move || {
                let _ = mailer.deliver(&email, &link, "reset");
            });
        }
    }
    Ok(ok())
}

struct Link {
    account: String,
    email: String,
    proposed: Option<String>,
    basis: Option<String>,
    session: Option<String>,
}
fn read_link(db: &Connection, kind: &str, digest: &str) -> Result<Link> {
    db.query_row(
        "SELECT l.account,l.email,l.proposed,l.basis,l.session FROM account_links l
        JOIN accounts a ON a.id=l.account AND a.password IS l.basis
        WHERE l.digest=?1 AND l.kind=?2 AND l.expires>?3",
        params![digest, kind, now()],
        |r| {
            Ok(Link {
                account: r.get(0)?,
                email: r.get(1)?,
                proposed: r.get(2)?,
                basis: r.get(3)?,
                session: r.get(4)?,
            })
        },
    )
    .optional()?
    .ok_or_else(|| bad("链接已使用或失效，请在 YYTV 重新申请"))
}
fn link_digest(input: &Value) -> Result<String> {
    let token = text(&input["token"], 64)?;
    if !hex_id(token, 64) {
        return Err(bad("链接无效"));
    }
    Ok(digest(token))
}
pub(crate) fn confirm(service: &AccountService, input: &Value, peer: &str) -> Result<Value> {
    service.limit("confirm-ip", peer, MINUTE, 30)?;
    let hash = link_digest(input)?;
    let email = service.transaction(|db| {
        let link = read_link(db, "bind", &hash)?;
        let initiator = link.session.ok_or(Fault::Internal)?;
        let active: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sessions WHERE digest=?1 AND account=?2 AND expires>?3)",
            params![initiator, link.account, now()],
            |r| r.get(0),
        )?;
        if !active {
            return Err(bad("绑定操作已取消，请返回 YYTV"));
        }
        email_conflict(db, &link.account, &link.email)?;
        db.execute(
            "UPDATE accounts SET email=?2,password=?3 WHERE id=?1",
            params![
                link.account,
                link.email,
                link.proposed.ok_or(Fault::Internal)?
            ],
        )?;
        if link.basis.is_some() {
            db.execute(
                "DELETE FROM sessions WHERE account=?1 AND digest<>?2",
                params![link.account, initiator],
            )?;
        }
        db.execute("DELETE FROM account_links WHERE account=?1", [link.account])?;
        Ok(link.email)
    })?;
    service.mailer.clear_preview(&email, "bind");
    Ok(ok())
}
pub(crate) fn reset(service: &AccountService, input: &Value, peer: &str) -> Result<Value> {
    service.limit("reset-ip", peer, MINUTE, 30)?;
    let link = link_digest(input)?;
    let new = password(&input["password"], true)?;
    service.transaction(|db| {
        read_link(db, "reset", &link)?;
        Ok(())
    })?;
    let hash = service.passwords.hash(new)?;
    let email = service.transaction(|db| {
        let current = read_link(db, "reset", &link)?;
        db.execute(
            "UPDATE accounts SET password=?2 WHERE id=?1 AND email=?3",
            params![current.account, hash, current.email],
        )?;
        db.execute("DELETE FROM sessions WHERE account=?1", [&current.account])?;
        db.execute(
            "DELETE FROM account_links WHERE account=?1",
            [&current.account],
        )?;
        Ok(current.email)
    })?;
    service.mailer.clear_preview(&email, "reset");
    Ok(ok())
}

pub(crate) fn avatar(input: &Value) -> Result<Option<String>> {
    if input.is_null() {
        return Ok(None);
    }
    let encoded = text(input, 28_000)?;
    if matches!(
        encoded,
        "preset:1" | "preset:2" | "preset:3" | "preset:4" | "preset:5" | "preset:6"
    ) {
        return Ok(Some(encoded.into()));
    }
    let invalid = || bad("请选择有效的 JPG 或 PNG 图片");
    let bytes = STANDARD.decode(encoded).map_err(|_| invalid())?;
    let format = image::guess_format(&bytes).map_err(|_| invalid())?;
    if !matches!(format, ImageFormat::Jpeg | ImageFormat::Png) {
        return Err(invalid());
    }
    let mut reader = ImageReader::with_format(Cursor::new(bytes), format);
    let mut limits = Limits::default();
    limits.max_image_width = Some(256);
    limits.max_image_height = Some(256);
    limits.max_alloc = Some(4 * 1024 * 1024);
    reader.limits(limits);
    let image = reader
        .decode()
        .map_err(|_| invalid())?
        .thumbnail(80, 80)
        .into_rgb8();
    for quality in [78, 55, 35, 20] {
        let mut bytes = Vec::new();
        JpegEncoder::new_with_quality(&mut bytes, quality)
            .encode_image(&image)
            .map_err(|_| invalid())?;
        if bytes.len() <= 2300 {
            return Ok(Some(STANDARD.encode(bytes)));
        }
    }
    Err(invalid())
}

pub(crate) fn manage(
    db: &Connection,
    current: &Session,
    action: &str,
    input: &Value,
) -> Result<Value> {
    let me = &current.account;
    match action {
        "presence" => {
            require_configured(db, me)?;
            let title = label(&input["title"], 200)?;
            if title.is_empty() {
                db.execute(
                    "DELETE FROM watch_presence WHERE session=?1",
                    [&current.digest],
                )?;
            } else {
                db.execute("INSERT OR REPLACE INTO watch_presence SELECT ?1,?2,?3 WHERE NOT EXISTS(SELECT 1 FROM social_profile WHERE account=?4 AND watching=0)",params![current.digest,title,now()+90000,me])?;
            }
            return Ok(ok());
        }
        "profile" => {
            let email: Option<String> =
                db.query_row("SELECT email FROM accounts WHERE id=?1", [me], |r| r.get(0))?;
            let (bio, discover, watching): (String, bool, bool) = db
                .query_row(
                    "SELECT bio,discover,watching FROM social_profile WHERE account=?1",
                    [me],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
                )
                .optional()?
                .unwrap_or((String::new(), true, true));
            return Ok(
                json!({"account":person_by_id(db,me)?, "email":email,"bio":bio,"discover":discover,"watching":watching}),
            );
        }
        "profile-update" => {
            let name = label(&input["name"], 32)?;
            if name.is_empty() {
                return Err(bad("请输入昵称"));
            }
            if input["watching"] == false {
                db.execute("DELETE FROM watch_presence WHERE session IN (SELECT digest FROM sessions WHERE account=?1)",[me])?;
            }
            if let Some(bio) = input.get("bio") {
                db.execute("INSERT OR REPLACE INTO social_profile(account,bio,discover,watching) VALUES(?1,?2,?3,?4)",params![me,label(bio,120)?,flag(&input["discover"])?,flag(&input["watching"])?])?;
            }
            if let Some(value) = input.get("avatar") {
                db.execute(
                    "UPDATE accounts SET name=?2,avatar=?3 WHERE id=?1",
                    params![me, name, avatar(value)?],
                )?;
            } else {
                db.execute("UPDATE accounts SET name=?2 WHERE id=?1", params![me, name])?;
            }
            return Ok(json!({"account":person_by_id(db,me)?}));
        }
        "devices" => {
            return Ok(json!({"devices":rows(db,
            "SELECT digest,device,seen FROM sessions WHERE account=?1 AND expires>?2 ORDER BY (digest=?3) DESC,seen DESC",
            params![me,now(),current.digest],|r| {
                let id: String = r.get(0)?;
                Ok(json!({"id":id,"name":r.get::<_,String>(1)?,"seen":r.get::<_,i64>(2)?,"current":id==current.digest}))
            })?}))
        }
        "device-remove" => {
            let id = text(&input["id"], 64)?;
            if !hex_id(id, 64) || id == current.digest {
                return Err(bad("请选择其他设备"));
            }
            if db.execute(
                "DELETE FROM sessions WHERE account=?1 AND digest=?2",
                params![me, id],
            )? == 0
            {
                return Err(missing());
            }
            db.execute(
                "DELETE FROM account_links WHERE account=?1 AND session=?2",
                params![me, id],
            )?;
        }
        "logout" => {
            db.execute("DELETE FROM sessions WHERE digest=?1", [&current.digest])?;
            db.execute(
                "DELETE FROM account_links WHERE session=?1",
                [&current.digest],
            )?;
        }
        _ => return Err(missing()),
    }
    Ok(ok())
}
