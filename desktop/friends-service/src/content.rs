use crate::{account, circles::ACTIVE_OFFER, service::*, social, work::Work};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde_json::{json, Value};
use std::collections::HashSet;

const PROFILE: &str = "SELECT a.id,a.public_id,a.name,a.avatar FROM accounts a";

// A new member can read older cards, but unread starts at their join cursor.
const UNREAD_NOTE: &str =
    "n.deleted=0 AND n.author<>m.account AND n.seq>max(m.joined_seq,coalesce(r.seq,0))";
const NOTIFY_CIRCLE: &str = "(m.notify_all=1 OR (m.notify_share=1 AND n.status IS NOT NULL)
    OR (m.notify_reply=1 AND n.reply_to=m.account))";

pub(crate) fn status(db: &Connection, me: &str, include_books: bool) -> Result<Value> {
    let (incoming, sent, circles) = db.query_row(&format!(
        "SELECT count(*) FILTER (WHERE s.kind='direct' AND forward=0),
            count(*) FILTER (WHERE s.kind='direct' AND forward=1),
            count(*) FILTER (WHERE s.kind='circle')
        FROM (SELECT m.*, t.id AS thread FROM members m JOIN threads t ON t.scope=m.scope WHERE m.account=?1
              AND (?2 OR json_extract(t.media,'$.kind') NOT IN ('book','comic'))) m
        JOIN scopes s ON s.id=m.scope JOIN notes n ON n.thread=m.thread
        LEFT JOIN reads r ON r.thread=m.thread AND r.reader=?1
        JOIN (SELECT n2.seq, (n2.status IS NULL AND EXISTS(
            SELECT 1 FROM notes a WHERE a.thread=n2.thread AND a.author=?1 AND a.status IS NOT NULL AND a.deleted=0
        )) AS forward FROM notes n2) dir ON dir.seq=n.seq
        WHERE {UNREAD_NOTE} AND (s.kind='direct' OR (m.muted=0 AND {NOTIFY_CIRCLE}))"),
        params![me,include_books],|r| Ok((r.get::<_,i64>(0)?,r.get::<_,i64>(1)?,r.get::<_,i64>(2)?)))?;
    let circle_requests: i64 = db.query_row(&format!(
        "SELECT (SELECT count(*) FROM circle_requests q JOIN members m ON m.scope=q.scope AND m.account=?1 AND m.role<>'member' AND m.muted=0)
        + (SELECT count(*) FROM circle_offers o WHERE o.recipient=?1 AND {ACTIVE_OFFER})"),
        params![me,now()], |r| r.get(0))?;
    let auto: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM members WHERE account=?1 AND finished_since IS NOT NULL)",
        [me],
        |r| r.get(0),
    )?;
    let recent: bool = db.query_row("SELECT EXISTS(
        SELECT 1 FROM finished f JOIN threads t ON t.id=f.thread JOIN members m ON m.scope=t.scope AND m.account=?1
        LEFT JOIN recent_reads r ON r.account=?1
        WHERE f.viewer<>?1 AND m.muted=0 AND f.id>max(m.joined_finished,coalesce(r.seq,0)))",[me],|r| r.get(0))?;
    let pending_binding: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM account_links WHERE account=?1 AND kind='bind' AND expires>?2)",
        params![me,now()], |r| r.get(0))?;
    Ok(json!({
        "account":person_by_id(db,me)?, "setup":account::configured(db,me)?, "pendingBinding":pending_binding, "auto":auto, "recent":recent,
        "unread":incoming+sent+circles+circle_requests,
        "unreadBy":{"received":incoming,"sent":sent,"circles":circles+circle_requests,"friends":0}
    }))
}

fn json_work(value: String) -> rusqlite::Result<Value> {
    serde_json::from_str(&value).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            value.len(),
            rusqlite::types::Type::Text,
            Box::new(error),
        )
    })
}
fn other_name(db: &Connection, scope: &str, me: &str) -> Result<Option<String>> {
    if me == scope {
        return Ok(Some("我的粉丝".into()));
    }
    if let Some(name) = db
        .query_row("SELECT name FROM accounts WHERE id=?1", [scope], |r| {
            r.get(0)
        })
        .optional()?
    {
        return Ok(Some(name));
    }
    Ok(db
        .query_row(
            "SELECT coalesce(m.alias,p.name) FROM friendships f
        JOIN members m ON m.scope=f.scope AND m.account=?2
        JOIN accounts p ON p.id=CASE WHEN f.lo=?2 THEN f.hi ELSE f.lo END WHERE f.scope=?1",
            params![scope, me],
            |r| r.get(0),
        )
        .optional()?)
}
fn scope_label(circle: Option<String>, peer: Option<String>) -> String {
    circle.or(peer).unwrap_or_default()
}
fn seq_before(input: &Value) -> Result<i64> {
    if input.is_null() {
        return Ok(i64::MAX);
    }
    input
        .as_i64()
        .filter(|n| *n > 0)
        .ok_or_else(|| bad("列表位置无效"))
}
fn feed(db: &Connection, me: &str, input: &Value) -> Result<Value> {
    let view = text(&input["view"], 12)?;
    let circle_id = match input.get("circleId") {
        None | Some(Value::Null) => None,
        Some(value) => Some(key(value)?),
    };
    let before = seq_before(&input["before"])?;
    if view == "finished" {
        return recent(db, me, input, before);
    }
    let filter = match view {
        "received" => "s.kind='direct' AND n.author<>?1",
        "posts" => "t.scope=?1 AND n.author=?1 AND n.status IS NOT NULL",
        "sent" => "n.author=?1",
        "circles" => "s.kind='circle'",
        _ => return Err(bad("此栏目不可用")),
    };
    let mut cards = rows(db,&format!(
        "WITH relevant AS (
            SELECT t.id,t.scope,t.media,n.seq,n.author,n.text,n.status,n.at,n.spoiler,
                (SELECT max(last.seq) FROM notes last WHERE last.thread=t.id AND last.deleted=0) AS activity,
                m.joined_seq,coalesce(r.seq,0) AS read_seq,c.name AS circle,
                row_number() OVER (PARTITION BY t.id ORDER BY n.seq DESC) position
            FROM members m JOIN scopes s ON s.id=m.scope JOIN threads t ON t.scope=m.scope
            JOIN social_notes n ON n.thread=t.id AND n.deleted=0
                AND (n.status IS NOT NULL OR NOT EXISTS(SELECT 1 FROM notes recommendation
                  WHERE recommendation.thread=t.id AND recommendation.status IS NOT NULL AND recommendation.deleted=0))
            LEFT JOIN reads r ON r.thread=t.id AND r.reader=?1
            LEFT JOIN circles c ON c.scope=t.scope
            WHERE m.account=?1 AND (?2 IS NULL OR c.scope=?2) AND ({filter})
                AND (?4 OR json_extract(t.media,'$.kind') NOT IN ('book','comic'))
        )
        SELECT t.id,t.scope,t.media,t.author,coalesce(preview.text,t.text),t.status,t.at,coalesce(preview.spoiler,t.spoiler),t.activity,t.circle,
            (SELECT count(*) FROM notes q WHERE q.thread=t.id AND q.author<>?1 AND q.deleted=0 AND q.seq>max(t.joined_seq,t.read_seq)) unread
        FROM relevant t {preview} WHERE t.position=1 AND t.activity<?3 ORDER BY t.activity DESC LIMIT 19", preview=include_str!("share-preview.sql")),
        params![me,circle_id,before,input["includeBooks"] == true], |r| Ok((
            r.get::<_,String>(0)?,r.get::<_,String>(1)?,json_work(r.get(2)?)?,r.get::<_,String>(3)?,r.get::<_,String>(4)?,
            r.get::<_,Option<String>>(5)?,r.get::<_,i64>(6)?,r.get::<_,bool>(7)?,r.get::<_,i64>(8)?,r.get::<_,Option<String>>(9)?,r.get::<_,i64>(10)?
        )))?;
    let next = (cards.len() > 18).then(|| cards[17].8);
    cards.truncate(18);
    let mut result = Vec::new();
    for (id, scope, work, author, message, status, at, spoiler, _, circle, unread) in cards {
        let scope_name = scope_label(circle.clone(), other_name(db, &scope, me)?);
        let counts = if circle.is_some() {
            Some(reaction_counts(db, &id, me)?)
        } else {
            None
        };
        let recommenders = if circle.is_some() {
            rows(db,&format!("{PROFILE} JOIN (
                SELECT author,max(seq) AS latest FROM notes WHERE thread=?1 AND status IS NOT NULL AND deleted=0
                GROUP BY author ORDER BY latest DESC LIMIT 3) t ON t.author=a.id ORDER BY t.latest DESC"),
                [&id],person)?
        } else {
            vec![]
        };
        let total: i64 = if circle.is_some() {
            db.query_row("SELECT count(DISTINCT author) FROM notes WHERE thread=?1 AND status IS NOT NULL AND deleted=0",
                [&id],|r| r.get(0))?
        } else {
            1
        };
        result.push(json!({"id":id,"scopeId":scope,"circle":circle,"scopeName":scope_name,"work":work,
            "author":person_by_id(db,&author)?,"text":message,"status":status,"at":at,"spoiler":spoiler,"unread":unread,
            "recommenders":recommenders,"recommendationCount":total,"reactions":counts}));
    }
    Ok(json!({"items":result,"next":next}))
}
fn recent(db: &Connection, me: &str, input: &Value, before: i64) -> Result<Value> {
    let kind = input["kind"]
        .as_str()
        .filter(|v| matches!(*v, "movie" | "tv" | "anime" | "short"));
    let mine = input["mine"] == true;
    let mut rows = rows(
        db,
        "SELECT f.id,f.thread,t.scope,t.media,f.viewer,f.at,c.name
        FROM members m JOIN threads t ON t.scope=m.scope JOIN finished f ON f.thread=t.id
        LEFT JOIN circles c ON c.scope=t.scope
        WHERE m.account=?1 AND f.id<?2 AND (?3 IS NULL OR json_extract(t.media,'$.kind')=?3)
        AND (f.viewer=?1)=?4 ORDER BY f.id DESC LIMIT 19",
        params![me, before, kind, mine],
        |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                json_work(r.get(3)?)?,
                r.get::<_, String>(4)?,
                r.get::<_, i64>(5)?,
                r.get::<_, Option<String>>(6)?,
            ))
        },
    )?;
    let next = (rows.len() > 18).then(|| rows[17].0);
    rows.truncate(18);
    let mut items = Vec::new();
    for (id, thread, scope, work, viewer, at, circle) in rows {
        let scope_name = scope_label(circle.clone(), other_name(db, &scope, me)?);
        items.push(
            json!({"id":id,"threadId":thread,"scopeId":scope,"fans":scope==viewer,"work":work,"viewer":person_by_id(db,&viewer)?,"at":at,
            "scopeName":scope_name,"circle":circle}),
        );
    }
    Ok(json!({"items":items,"next":next}))
}
fn recent_read(db: &Connection, me: &str, through: i64) -> Result<()> {
    db.execute(
        "INSERT INTO recent_reads(account,seq) VALUES(?1,
        coalesce((SELECT max(f.id) FROM finished f JOIN threads t ON t.id=f.thread
            JOIN members m ON m.scope=t.scope AND m.account=?1 WHERE f.id<=?2 AND f.viewer<>?1),0))
        ON CONFLICT(account) DO UPDATE SET seq=max(seq,excluded.seq)",
        params![me, through],
    )?;
    Ok(())
}

fn reaction_counts(db: &Connection, thread: &str, me: &str) -> Result<Value> {
    let mut values = serde_json::Map::new();
    for kind in ["want", "seen", "tracking"] {
        let (total,mine) = db.query_row("SELECT count(*),coalesce(max(account=?3),0) FROM reactions WHERE thread=?1 AND kind=?2",
            params![thread,kind,me],|r| Ok((r.get::<_,i64>(0)?,r.get::<_,bool>(1)?)))?;
        values.insert(kind.into(), json!({"count":total,"mine":mine}));
    }
    let viewed: i64 = db.query_row(
        "SELECT count(*) FROM finished WHERE thread=?1",
        [thread],
        |r| r.get(0),
    )?;
    values.insert("completed".into(), json!(viewed));
    Ok(Value::Object(values))
}
pub(crate) fn rank(db: &Connection, id: &str, me: &str, input: &Value) -> Result<Value> {
    let (period, category) = match text(&input["mode"], 12)? {
        "week" => (7, "popular"),
        "month" => (30, "popular"),
        "recommended" => (0, "recommended"),
        "completed" => (0, "completed"),
        _ => return Err(bad("榜单类型无效")),
    };
    let since = if period == 0 { 0 } else { now() - period * DAY };
    let results = rows(db,"WITH activity AS (
        SELECT t.id,n.author AS person,n.at,
            CASE WHEN n.status IS NULL THEN 'note' ELSE 'recommended' END AS kind FROM threads t JOIN notes n ON n.thread=t.id
            WHERE t.scope=?1 AND n.deleted=0 AND n.at>=?2
        UNION ALL SELECT t.id,f.viewer,f.at,'completed' FROM threads t JOIN finished f ON f.thread=t.id WHERE t.scope=?1 AND f.at>=?2
        UNION ALL SELECT t.id,r.account,r.at,'reaction' FROM threads t JOIN reactions r ON r.thread=t.id WHERE t.scope=?1 AND r.at>=?2
    ) SELECT t.id,t.media,count(DISTINCT e.person) AS score FROM activity e JOIN threads t ON t.id=e.id
    WHERE (?3='popular' OR e.kind=?3)
    GROUP BY t.id,t.media ORDER BY score DESC,max(e.at) DESC,t.id LIMIT 30",
        params![id,since,category],|r| Ok((r.get::<_,String>(0)?,json_work(r.get(1)?)?,r.get::<_,i64>(2)?)))?;
    let entries = results.into_iter().map(|(thread,work,count)| {
        Ok(json!({"threadId":thread,"work":work,"count":count,"reactions":reaction_counts(db,&thread,me)?}))
    }).collect::<Result<Vec<_>>>()?;
    Ok(json!({"items":entries}))
}

fn resolve_thread(db: &Connection, scope: &str, work: &Work, request: &str) -> Result<String> {
    let identity = work.identity(request);
    let mut statement = db.prepare(
        "SELECT id,media_key,media FROM threads WHERE scope=?1
        AND (media_key=?2 OR json_extract(media,'$.kind')=json_extract(?3,'$.kind') AND (
          json_extract(media,'$.doubanId')=json_extract(?3,'$.doubanId')
          OR json_extract(media,'$.bangumiId')=json_extract(?3,'$.bangumiId')
          OR json_extract(media,'$.imdbId')=json_extract(?3,'$.imdbId')
          OR json_extract(media,'$.year')=json_extract(?3,'$.year')
        )) ORDER BY (media_key=?2) DESC",
    )?;
    let media = serde_json::to_string(work)?;
    let mut rows = statement.query(params![scope, identity, media])?;
    let mut candidate = None;
    let mut ambiguous = false;
    while let Some(row) = rows.next()? {
        let previous_key: String = row.get(1)?;
        let previous: Work = serde_json::from_str(&row.get::<_, String>(2)?)?;
        let id = row.get::<_, String>(0)?;
        if previous_key == identity {
            candidate = Some((id, previous));
            break;
        }
        if work.matches(&previous) {
            ambiguous |= candidate.is_some();
            candidate = Some((id, previous));
        }
    }
    if let Some((id, previous)) = candidate.filter(|_| !ambiguous) {
        let mut merged = work.clone();
        merged.fill_missing(previous);
        db.execute(
            "UPDATE threads SET media=?2 WHERE id=?1",
            params![id, serde_json::to_string(&merged)?],
        )?;
        return Ok(id);
    }
    let id = random::<16>();
    db.execute(
        "INSERT INTO threads VALUES(?1,?2,?3,?4)",
        params![id, scope, identity, media],
    )?;
    Ok(id)
}
fn target_scope(db: &Connection, me: &str, kind: &str, id: &str) -> Result<String> {
    if kind == "fans" && me == id {
        return Ok(me.to_owned());
    }
    if kind == "friend" {
        return social::friendship(db, me, id)?.ok_or_else(missing);
    }
    db.query_row("SELECT c.scope FROM circles c JOIN members m ON m.scope=c.scope WHERE c.scope=?1 AND m.account=?2",
        params![id,me],|r| r.get(0)).optional()?.ok_or_else(missing)
}
struct Share<'a> {
    request: &'a str,
    work: Work,
    status: Option<&'a str>,
    message: &'a str,
    finished: bool,
    spoiler: bool,
}
impl<'a> Share<'a> {
    fn parse(action: &str, input: &'a Value) -> Result<Self> {
        let status = if action == "share" {
            let value = text(&input["status"], 12)?;
            if !matches!(value, "watching" | "watched" | "following" | "shared") {
                return Err(bad("观看状态无效"));
            }
            Some(value)
        } else {
            None
        };
        let work = Work::read(&input["work"])?;
        if work.is_book() && (status != Some("shared") ||
            !input["targets"].as_array().is_some_and(|targets| targets.iter().all(|t| t["kind"] == "fans"))) {
            return Err(bad("书籍仅支持分享给粉丝"));
        }
        Ok(Self {
            request: key(&input["requestId"])?,
            work,
            status,
            message: if status.is_some() {
                text(&input["text"], 300)?
            } else {
                ""
            },
            finished: status.is_none()
                || (status == Some("watched") && input["includeFinished"] == true),
            spoiler: input["spoiler"] == true,
        })
    }

    fn write(&self, db: &Connection, me: &str, scope: &str) -> Result<()> {
        let action = if self.status.is_some() {
            "share"
        } else {
            "finished"
        };
        if db.execute(
            "INSERT OR IGNORE INTO deliveries VALUES(?1,?2,?3,?4,?5)",
            params![me, scope, self.request, action, now()],
        )? == 0
        {
            return Ok(());
        }
        let thread = resolve_thread(db, scope, &self.work, self.request)?;
        if let Some(status) = self.status {
            if scope == me && db.query_row(
                "SELECT EXISTS(SELECT 1 FROM notes WHERE thread=?1 AND author=?2 AND status IS NOT NULL AND deleted=0)",
                params![thread, me], |r| r.get::<_,bool>(0))? {
                return Ok(());
            }
            db.execute("INSERT INTO notes(thread,author,text,status,at,request_id,spoiler) VALUES(?1,?2,?3,?4,?5,?6,?7)
                ON CONFLICT(thread,author,request_id) DO NOTHING",
                params![thread,me,self.message,status,now(),self.request,self.spoiler])?;
            if status == "following" {
                db.execute(
                    "INSERT OR IGNORE INTO reactions
                    SELECT ?1,?2,'tracking',?4,1 FROM members m JOIN circles c ON c.scope=m.scope
                    WHERE c.scope=?3 AND m.account=?2 AND m.tracking=1",
                    params![thread, me, scope, now()],
                )?;
            }
        }
        if self.finished {
            db.execute(
                "INSERT OR IGNORE INTO finished(thread,viewer,at) VALUES(?1,?2,?3)",
                params![thread, me, now()],
            )?;
        }
        Ok(())
    }
}

fn share(db: &Connection, me: &str, action: &str, input: &Value) -> Result<Value> {
    let send = Share::parse(action, input)?;
    db.execute("DELETE FROM deliveries WHERE at<?1", [now() - 30 * DAY])?;
    if action == "finished-auto" {
        let at = input["at"]
            .as_i64()
            .filter(|at| *at <= now() + MINUTE && *at >= now() - DAY)
            .ok_or_else(|| bad("观看时间已过期"))?;
        for scope in rows(
            db,
            "SELECT scope FROM members WHERE account=?1 AND finished_since<=?2 AND scope NOT IN (SELECT scope FROM circles)",
            params![me, at],
            |r| r.get::<_, String>(0),
        )? {
            send.write(db, me, &scope)?;
        }
        return Ok(ok());
    }
    let targets = input["targets"]
        .as_array()
        .filter(|v| (1..=20).contains(&v.len()))
        .ok_or_else(|| bad("请选择 1～20 个分享对象"))?;
    let mut checked = HashSet::new();
    let mut result = Vec::new();
    for target in targets {
        let kind = text(&target["kind"], 6)?;
        let id = key(&target["id"])?;
        if !matches!(kind, "friend" | "circle" | "fans") {
            return Err(bad("分享对象类型无效"));
        }
        if !checked.insert((kind, id)) {
            continue;
        }
        let scope = match target_scope(db, me, kind, id) {
            Ok(scope) => scope,
            Err(Fault::User(_, reason)) => {
                result.push(json!({"kind":kind,"id":id,"error":reason}));
                continue;
            }
            Err(error) => return Err(error),
        };
        send.write(db, me, &scope)?;
        result.push(json!({"kind":kind,"id":id}));
    }
    Ok(json!({"results":result}))
}

fn note_row(r: &Row<'_>) -> rusqlite::Result<Value> {
    Ok(
        json!({"id":r.get::<_,i64>(4)?,"author":person(r)?,"text":r.get::<_,String>(5)?,
        "status":r.get::<_,Option<String>>(6)?,"at":r.get::<_,i64>(7)?,"spoiler":r.get::<_,bool>(8)?,
        "replyName":r.get::<_,Option<String>>(9)?}),
    )
}
fn conversation(db: &Connection, me: &str, action: &str, input: &Value) -> Result<Value> {
    let thread = key(&input["threadId"])?;
    let (media, is_circle, role) = db
        .query_row(
            "SELECT t.media,s.kind='circle',m.role FROM threads t JOIN scopes s ON s.id=t.scope
        JOIN members m ON m.scope=t.scope AND m.account=?2 WHERE t.id=?1",
            params![thread, me],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, bool>(1)?,
                    r.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?
        .ok_or_else(missing)?;
    match action {
        "thread" => {
            let before = seq_before(&input["before"])?;
            let mut notes = rows(db,&format!("SELECT {PERSON_COLUMNS},n.seq,n.text,n.status,n.at,n.spoiler,to_user.name
                FROM accounts a JOIN social_notes n ON n.author=a.id LEFT JOIN accounts to_user ON to_user.id=n.reply_to
                WHERE n.thread=?1 AND n.deleted=0 AND n.seq<?2 ORDER BY n.seq DESC LIMIT 41"),params![thread,before],note_row)?;
            let next = (notes.len() > 40).then(|| notes[39]["id"].clone());
            notes.truncate(40);
            notes.reverse();
            return Ok(
                json!({"work":json_work(media)?,"notes":notes,"next":next,"moderator":is_circle && role!="member"}),
            );
        }
        "note" => {
            let note = text(&input["text"], 300)?;
            if note.is_empty() {
                return Err(bad("请输入留言"));
            }
            let reply_to = if let Some(reply) = input["replyTo"].as_i64() {
                Some(
                    db.query_row(
                        "SELECT author FROM notes WHERE thread=?1 AND seq=?2 AND deleted=0",
                        params![thread, reply],
                        |r| r.get::<_, String>(0),
                    )
                    .optional()?
                    .ok_or_else(missing)?,
                )
            } else {
                None
            };
            db.execute("INSERT INTO notes(thread,author,text,at,request_id,spoiler,reply_to) VALUES(?1,?2,?3,?4,?5,?6,?7)
                ON CONFLICT(thread,author,request_id) DO NOTHING",
                params![thread,me,note,now(),key(&input["requestId"])?,input["spoiler"]==true,reply_to])?;
        }
        "share-edit" | "share-remove" => {
            let owned: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM threads t JOIN notes n ON t.id=n.thread WHERE t.id=?1 AND t.scope=?2 AND n.author=?2 AND n.status IS NOT NULL AND n.deleted=0)",
                params![thread, me], |r| r.get(0))?;
            if !owned { return Err(missing()); }
            if action == "share-edit" {
                db.execute("UPDATE notes SET text=?1 WHERE seq=(SELECT max(seq) FROM notes WHERE thread=?2 AND author=?3 AND status IS NOT NULL AND deleted=0)",
                    params![text(&input["text"],300)?,thread,me])?;
            } else {
                db.execute("DELETE FROM notes WHERE thread=?1", [thread])?;
                db.execute("DELETE FROM threads WHERE id=?1 AND NOT EXISTS(SELECT 1 FROM finished WHERE thread=?1)", [thread])?;
            }
        }
        "note-delete" => {
            let seq = input["noteId"]
                .as_i64()
                .ok_or_else(|| bad("留言编号无效"))?;
            if db.execute("UPDATE notes SET deleted=1,text='' WHERE thread=?1 AND seq=?2 AND (author=?3 OR ?4)",
                params![thread,seq,me,is_circle && role!="member"])? == 0 { return Err(missing()); }
        }
        "read" => {
            let through = input["through"]
                .as_i64()
                .filter(|v| *v > 0)
                .ok_or_else(|| bad("已读位置无效"))?;
            db.execute(
                "INSERT INTO reads(thread,reader,seq) VALUES(?1,?2,coalesce(
                (SELECT max(seq) FROM notes WHERE thread=?1 AND seq<=?3),0))
                ON CONFLICT(thread,reader) DO UPDATE SET seq=max(seq,excluded.seq)",
                params![thread, me, through],
            )?;
        }
        "react" if is_circle => {
            let kind = text(&input["kind"], 8)?;
            if !matches!(kind, "want" | "seen" | "tracking") {
                return Err(bad("无效的互动类型"));
            }
            if flag(&input["enabled"])? {
                db.execute(
                    "INSERT INTO reactions VALUES(?1,?2,?3,?4,0) ON CONFLICT(thread,account,kind) DO UPDATE SET automatic=0",
                    params![thread, me, kind, now()],
                )?;
            } else {
                db.execute(
                    "DELETE FROM reactions WHERE thread=?1 AND account=?2 AND kind=?3",
                    params![thread, me, kind],
                )?;
            }
            return reaction_counts(db, thread, me);
        }
        "finished-remove" => {
            db.execute(
                "DELETE FROM finished WHERE thread=?1 AND viewer=?2",
                params![thread, me],
            )?;
        }
        _ => return Err(missing()),
    }
    Ok(ok())
}

pub(crate) fn call(db: &Connection, me: &str, action: &str, input: &Value) -> Result<Value> {
    match action {
        "share-index" => {
            let items = rows(db, include_str!("share-index.sql"), params![me,input["includeBooks"] == true], |r| {
                Ok(json!({"id":r.get::<_,String>(0)?,"work":json_work(r.get(1)?)?}))
            })?;
            Ok(json!({"items":items}))
        }
        "feed" => feed(db, me, input),
        "share" | "finished" | "finished-auto" => share(db, me, action, input),
        "recent-read" => {
            let through = input["through"]
                .as_i64()
                .filter(|v| *v > 0)
                .ok_or_else(|| bad("已读位置无效"))?;
            recent_read(db, me, through)?;
            Ok(ok())
        }
        _ => conversation(db, me, action, input),
    }
}
