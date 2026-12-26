use crate::{account, content, service::*, social};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;
use serde_json::{json, Value};

const CAPACITY: i64 = 50;
pub(crate) const ACTIVE_OFFER: &str = "o.expires>?2 AND EXISTS(SELECT 1 FROM friendships f
    WHERE (f.lo=o.sender AND f.hi=o.recipient) OR (f.hi=o.sender AND f.lo=o.recipient))
    AND EXISTS(SELECT 1 FROM members mi JOIN circles ci ON ci.scope=mi.scope
        WHERE mi.scope=o.scope AND mi.account=o.sender AND (mi.role<>'member' OR ci.member_invite=1))";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Circle {
    id: String,
    public_id: String,
    name: String,
    about: String,
    avatar: Option<String>,
    approval: bool,
    member_invite: bool,
    count: i64,
    role: String,
    pending: i64,
}
fn circle(row: &Row<'_>) -> rusqlite::Result<Circle> {
    Ok(Circle {
        id: row.get(0)?,
        public_id: row.get(1)?,
        name: row.get(2)?,
        about: row.get(3)?,
        avatar: row.get(4)?,
        approval: row.get(5)?,
        member_invite: row.get(6)?,
        count: row.get(7)?,
        role: row.get(8)?,
        pending: row.get(9)?,
    })
}
pub(crate) fn list(db: &Connection, me: &str) -> Result<Value> {
    let rows = rows(db,"SELECT c.scope,c.public_id,c.name,c.about,c.avatar,c.approval,c.member_invite,
        (SELECT count(*) FROM members WHERE scope=c.scope),m.role,
        CASE WHEN m.role<>'member' THEN (SELECT count(*) FROM circle_requests WHERE scope=c.scope) ELSE 0 END
        FROM members m JOIN circles c ON c.scope=m.scope WHERE m.account=?1 ORDER BY c.name,c.scope",[me],circle)?;
    Ok(json!(rows))
}
pub(crate) fn offers(db: &Connection, me: &str) -> Result<Value> {
    let rows = rows(
        db,
        &format!(
            "SELECT c.scope,c.public_id,c.name,c.avatar,a.name,o.expires
        FROM circle_offers o JOIN circles c ON c.scope=o.scope JOIN accounts a ON a.id=o.sender
        WHERE o.recipient=?1 AND {ACTIVE_OFFER} ORDER BY o.expires DESC LIMIT 50"
        ),
        params![me, now()],
        |r| {
            Ok(json!({
                "id":r.get::<_,String>(0)?, "publicId":r.get::<_,String>(1)?, "name":r.get::<_,String>(2)?,
                "avatar":r.get::<_,Option<String>>(3)?, "inviter":r.get::<_,String>(4)?, "expires":r.get::<_,i64>(5)?
            }))
        },
    )?;
    Ok(json!(rows))
}

fn role(db: &Connection, id: &str, account: &str) -> Result<Option<String>> {
    Ok(db
        .query_row(
            "SELECT role FROM members WHERE scope=?1 AND account=?2",
            params![id, account],
            |r| r.get(0),
        )
        .optional()?)
}
fn circle_role(db: &Connection, id: &str, account: &str) -> Result<String> {
    let role = db
        .query_row(
            "SELECT m.role FROM members m JOIN circles c ON c.scope=m.scope
        WHERE m.scope=?1 AND m.account=?2",
            params![id, account],
            |r| r.get(0),
        )
        .optional()?;
    role.ok_or_else(missing)
}
fn admin(role: &str) -> Result<()> {
    if role == "member" {
        return Err(denied());
    }
    Ok(())
}
fn owner(role: &str) -> Result<()> {
    if role != "owner" {
        return Err(denied());
    }
    Ok(())
}
fn can_invite(db: &Connection, id: &str, user: &str) -> Result<bool> {
    Ok(db.query_row(
        "SELECT EXISTS(SELECT 1 FROM members m JOIN circles c ON c.scope=m.scope
        WHERE c.scope=?1 AND m.account=?2 AND (m.role<>'member' OR c.member_invite=1))",
        params![id, user],
        |r| r.get(0),
    )?)
}

fn create(db: &Connection, me: &str, input: &Value) -> Result<Value> {
    let name = label(&input["name"], 40)?;
    if name.is_empty() {
        return Err(bad("请输入圈子名称"));
    }
    let about = text(&input["about"], 200)?;
    let approval = flag(&input["approval"])?;
    let avatar = account::avatar(&input["avatar"])?;
    let id = random::<16>();
    db.execute("INSERT INTO scopes VALUES(?1,'circle')", [&id])?;
    loop {
        let public = public_id();
        if db.execute(
            "INSERT INTO circles(scope,public_id,name,about,avatar,approval,created)
            VALUES(?1,?2,?3,?4,?5,?6,?7) ON CONFLICT(public_id) DO NOTHING",
            params![id, public, name, about, avatar, approval, now()],
        )? == 1
        {
            break;
        }
    }
    db.execute(
        "INSERT INTO members(scope,account,role) VALUES(?1,?2,'owner')",
        params![id, me],
    )?;
    Ok(json!({"id":id}))
}
fn join(db: &Connection, id: &str, user: &str, approved: bool) -> Result<Value> {
    if role(db, id, user)?.is_some() {
        return Ok(json!({"state":"joined","id":id}));
    }
    let approval: bool = db
        .query_row("SELECT approval FROM circles WHERE scope=?1", [id], |r| {
            r.get(0)
        })
        .optional()?
        .ok_or_else(missing)?;
    let count: i64 = db.query_row("SELECT count(*) FROM members WHERE scope=?1", [id], |r| {
        r.get(0)
    })?;
    if count >= CAPACITY {
        return Err(Fault::User(409, "这个圈子已满员"));
    }
    if approval && !approved {
        db.execute(
            "INSERT OR IGNORE INTO circle_requests VALUES(?1,?2,?3)",
            params![id, user, now()],
        )?;
        return Ok(json!({"state":"pending","id":id}));
    }
    db.execute("INSERT INTO members(scope,account,joined_seq,joined_finished) VALUES(?1,?2,
        (SELECT coalesce(max(n.seq),0) FROM notes n JOIN threads t ON t.id=n.thread WHERE t.scope=?1),
        (SELECT coalesce(max(f.id),0) FROM finished f JOIN threads t ON t.id=f.thread WHERE t.scope=?1))",params![id,user])?;
    db.execute(
        "DELETE FROM circle_requests WHERE scope=?1 AND account=?2",
        params![id, user],
    )?;
    Ok(json!({"state":"joined","id":id}))
}

fn invitation_summary(db: &Connection, code: &str) -> Result<(String, Value)> {
    let code = code.replace('-', "").to_ascii_lowercase();
    if !hex_id(&code, 24) {
        return Err(bad("邀请码格式无效"));
    }
    let hash = digest(&code);
    db.query_row("SELECT i.scope,c.name,c.public_id,c.approval FROM circle_invites i
        JOIN circles c ON c.scope=i.scope JOIN members m ON m.scope=i.scope AND m.account=i.issuer
        WHERE i.digest=?1 AND i.expires>?2 AND (m.role<>'member' OR c.member_invite=1)",
        params![hash,now()], |r| Ok((r.get::<_,String>(0)?,json!({
            "name":r.get::<_,String>(1)?, "publicId":r.get::<_,String>(2)?, "approval":r.get::<_,bool>(3)?
        })))).optional()?.ok_or_else(|| bad("邀请码无效或已过期"))
}

fn info(db: &Connection, id: &str, me: &str, role: &str) -> Result<Value> {
    let members = rows(db,&format!("SELECT {PERSON_COLUMNS},m.role FROM members m JOIN accounts a ON a.id=m.account
        WHERE m.scope=?1 ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END,a.name"),
        [id],|r| Ok(json!({"person":person(r)?,"role":r.get::<_,String>(4)?})))?;
    let pending = if role == "member" {
        vec![]
    } else {
        rows(db,&format!("SELECT {PERSON_COLUMNS},r.at FROM circle_requests r JOIN accounts a ON a.id=r.account
            WHERE r.scope=?1 ORDER BY r.at LIMIT 50"),[id],|r| Ok(json!({"person":person(r)?,"at":r.get::<_,i64>(4)?})))?
    };
    let prefs = db.query_row("SELECT finished_since IS NOT NULL,tracking,notify_share,notify_reply,notify_all,muted
        FROM members WHERE scope=?1 AND account=?2",params![id,me],|r| Ok(json!({
        "finished":r.get::<_,bool>(0)?,"tracking":r.get::<_,bool>(1)?,"share":r.get::<_,bool>(2)?,
        "reply":r.get::<_,bool>(3)?,"all":r.get::<_,bool>(4)?,"muted":r.get::<_,bool>(5)?
    })))?;
    Ok(json!({"members":members,"pending":pending,"preferences":prefs}))
}

fn remove_member(db: &Connection, id: &str, target: &str) -> Result<()> {
    db.execute(
        "DELETE FROM members WHERE scope=?1 AND account=?2",
        params![id, target],
    )?;
    for table in ["reads", "reactions"] {
        let column = if table == "reads" {
            "reader"
        } else {
            "account"
        };
        db.execute(&format!("DELETE FROM {table} WHERE {column}=?2 AND thread IN (SELECT id FROM threads WHERE scope=?1)"),params![id,target])?;
    }
    db.execute(
        "DELETE FROM circle_invites WHERE scope=?1 AND issuer=?2",
        params![id, target],
    )?;
    db.execute(
        "DELETE FROM circle_offers WHERE scope=?1 AND (sender=?2 OR recipient=?2)",
        params![id, target],
    )?;
    Ok(())
}

pub(crate) fn call(db: &Connection, me: &str, action: &str, input: &Value) -> Result<Value> {
    match action {
        "circle-create" => return create(db, me, input),
        "circle-preview" | "circle-join" => {
            let (id, summary) = invitation_summary(db, text(&input["code"], 32)?)?;
            return if action == "circle-preview" {
                Ok(summary)
            } else {
                join(db, &id, me, false)
            };
        }
        _ => {}
    }
    let id = key(&input["circleId"])?;
    if action == "circle-offer-respond" {
        let accept = flag(&input["accept"])?;
        let active: bool = db.query_row(
            &format!(
                "SELECT EXISTS(SELECT 1 FROM circle_offers o
            WHERE o.recipient=?1 AND o.scope=?3 AND {ACTIVE_OFFER})"
            ),
            params![me, now(), id],
            |r| r.get(0),
        )?;
        if !active {
            return Err(missing());
        }
        let result = if accept {
            join(db, id, me, false)?
        } else {
            ok()
        };
        db.execute(
            "DELETE FROM circle_offers WHERE scope=?1 AND recipient=?2",
            params![id, me],
        )?;
        return Ok(result);
    }
    let role_name = circle_role(db, id, me)?;
    match action {
        "circle-info" => return info(db, id, me, &role_name),
        "circle-rank" => return content::rank(db, id, me, input),
        "circle-invite" => {
            if !can_invite(db, id, me)? {
                return Err(denied());
            }
            let code = random::<12>();
            let expires = now() + DAY;
            db.execute(
                "DELETE FROM circle_invites WHERE expires<=?1 OR (scope=?2 AND issuer=?3)",
                params![now(), id, me],
            )?;
            db.execute(
                "INSERT INTO circle_invites VALUES(?1,?2,?3,?4)",
                params![digest(&code), id, me, expires],
            )?;
            return Ok(json!({"code":code,"expires":expires}));
        }
        "circle-revoke-invite" => {
            if role_name == "member" {
                db.execute(
                    "DELETE FROM circle_invites WHERE scope=?1 AND issuer=?2",
                    params![id, me],
                )?;
            } else {
                db.execute("DELETE FROM circle_invites WHERE scope=?1", [id])?;
            }
        }
        "circle-invite-friend" => {
            if !can_invite(db, id, me)? {
                return Err(denied());
            }
            let other = key(&input["friendId"])?;
            social::friendship(db, me, other)?.ok_or_else(missing)?;
            if role(db, id, other)?.is_some() {
                return Ok(ok());
            }
            db.execute("INSERT INTO circle_offers VALUES(?1,?2,?3,?4)
                ON CONFLICT(scope,recipient) DO UPDATE SET sender=excluded.sender,expires=excluded.expires",params![id,other,me,now()+DAY])?;
        }
        "circle-review" => {
            admin(&role_name)?;
            let user = key(&input["accountId"])?;
            let pending: bool = db.query_row(
                "SELECT EXISTS(SELECT 1 FROM circle_requests WHERE scope=?1 AND account=?2)",
                params![id, user],
                |r| r.get(0),
            )?;
            if !pending {
                return Err(missing());
            }
            if flag(&input["accept"])? {
                account::require_configured(db, user)?;
                return join(db, id, user, true);
            }
            db.execute(
                "DELETE FROM circle_requests WHERE scope=?1 AND account=?2",
                params![id, user],
            )?;
        }
        "circle-update" => {
            admin(&role_name)?;
            let name = label(&input["name"], 40)?;
            if name.is_empty() {
                return Err(bad("请输入圈子名称"));
            }
            let about = text(&input["about"], 200)?;
            let approval = flag(&input["approval"])?;
            let member_invite = flag(&input["memberInvite"])?;
            if role_name != "owner" {
                let previous: (bool, bool) = db.query_row(
                    "SELECT approval,member_invite FROM circles WHERE scope=?1",
                    [id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )?;
                if previous != (approval, member_invite) {
                    return Err(denied());
                }
            }
            db.execute(
                "UPDATE circles SET name=?2,about=?3,approval=?4,member_invite=?5 WHERE scope=?1",
                params![id, name, about, approval, member_invite],
            )?;
            if let Some(value) = input.get("avatar") {
                db.execute(
                    "UPDATE circles SET avatar=?2 WHERE scope=?1",
                    params![id, account::avatar(value)?],
                )?;
            }
        }
        "circle-preference" => {
            let enabled = flag(&input["enabled"])?;
            let column = match text(&input["preference"], 12)? {
                "finished" => "finished_since",
                "tracking" => "tracking",
                "share" => "notify_share",
                "reply" => "notify_reply",
                "all" => "notify_all",
                "muted" => "muted",
                _ => return Err(bad("此设置不可用")),
            };
            if column == "finished_since" {
                db.execute("UPDATE members SET finished_since=CASE WHEN ?3 IS NULL THEN NULL ELSE coalesce(finished_since,?3) END
                    WHERE scope=?1 AND account=?2",params![id,me,enabled.then(now)])?;
            } else {
                db.execute(
                    &format!("UPDATE members SET {column}=?3 WHERE scope=?1 AND account=?2"),
                    params![id, me, enabled],
                )?;
            }
            if column == "tracking" && !enabled {
                db.execute(
                    "DELETE FROM reactions WHERE account=?2 AND kind='tracking' AND automatic=1
                    AND thread IN (SELECT id FROM threads WHERE scope=?1)",
                    params![id, me],
                )?;
            }
        }
        "circle-role" | "circle-transfer" | "circle-remove" => {
            let user = key(&input["accountId"])?;
            if user == me {
                return Err(denied());
            }
            let target = role(db, id, user)?.ok_or_else(missing)?;
            match action {
                "circle-role" => {
                    owner(&role_name)?;
                    let new_role = if flag(&input["admin"])? {
                        "admin"
                    } else {
                        "member"
                    };
                    db.execute(
                        "UPDATE members SET role=?3 WHERE scope=?1 AND account=?2",
                        params![id, user, new_role],
                    )?;
                }
                "circle-transfer" => {
                    owner(&role_name)?;
                    db.execute(
                        "UPDATE members SET role='member' WHERE scope=?1 AND account=?2",
                        params![id, me],
                    )?;
                    db.execute(
                        "UPDATE members SET role='owner' WHERE scope=?1 AND account=?2",
                        params![id, user],
                    )?;
                }
                _ => {
                    admin(&role_name)?;
                    if target == "owner" || (role_name == "admin" && target != "member") {
                        return Err(denied());
                    }
                    remove_member(db, id, user)?;
                }
            }
        }
        "circle-leave" => {
            if role_name == "owner" {
                return Err(bad("请先转让圈主或解散圈子"));
            }
            remove_member(db, id, me)?;
        }
        "circle-delete" => {
            owner(&role_name)?;
            db.execute("DELETE FROM scopes WHERE id=?1", [id])?;
        }
        _ => return Err(missing()),
    }
    Ok(ok())
}
