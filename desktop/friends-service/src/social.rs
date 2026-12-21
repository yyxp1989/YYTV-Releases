use crate::{account, circles, service::*};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};

pub(crate) fn friendship(db: &Connection, me: &str, other: &str) -> Result<Option<String>> {
    let (lo, hi) = if me < other { (me, other) } else { (other, me) };
    Ok(db
        .query_row(
            "SELECT scope FROM friendships WHERE lo=?1 AND hi=?2",
            params![lo, hi],
            |r| r.get(0),
        )
        .optional()?)
}
fn blocked(db: &Connection, me: &str, other: &str) -> Result<bool> {
    Ok(db.query_row("SELECT EXISTS(SELECT 1 FROM blocks WHERE (owner=?1 AND blocked=?2) OR (owner=?2 AND blocked=?1))",
        params![me,other],|r| r.get(0))?)
}
fn by_public_id(db: &Connection, id: &str) -> Result<Option<Person>> {
    let id = id.to_ascii_uppercase();
    if id.len() != 8 || !id.bytes().all(|b| ID_ALPHABET.contains(&b)) {
        return Err(bad("请输入 8 位好友 ID 或完整邮箱"));
    }
    Ok(db
        .query_row(
            &format!("SELECT {PERSON_COLUMNS} FROM accounts a WHERE public_id=?1 AND password IS NOT NULL"),
            [id],
            person,
        )
        .optional()?)
}
fn lookup(db: &Connection, me: &str, input: &Value) -> Result<Value> {
    let target = by_public_id(db, text(&input["target"], 8)?)?.ok_or_else(missing)?;
    if target.id == me {
        return Err(bad("不能关注自己"));
    }
    if blocked(db, me, &target.id)? {
        return Err(missing());
    }
    Ok(
        json!({"person":target,"alreadyFriends":db.query_row("SELECT EXISTS(SELECT 1 FROM members WHERE scope=?1 AND account=?2)",params![target.id,me],|r|r.get::<_,bool>(0))?}),
    )
}
fn request(db: &Connection, me: &str, input: &Value) -> Result<Value> {
    let target = text(&input["target"], 254)?;
    let via_email = target.contains('@');
    let result = if via_email {
        db.query_row(
            &format!(
                "SELECT {PERSON_COLUMNS} FROM accounts a WHERE email=?1 AND password IS NOT NULL"
            ),
            [account::email(&input["target"])?],
            person,
        )
        .optional()?
    } else {
        by_public_id(db, target)?
    };
    let Some(target) = result else {
        return if via_email { Ok(ok()) } else { Err(missing()) };
    };
    if target.id == me {
        return if via_email {
            Ok(ok())
        } else {
            Err(bad("不能关注自己"))
        };
    }
    if blocked(db, me, &target.id)? {
        return if via_email { Ok(ok()) } else { Err(missing()) };
    }
    let response = connect(db, me, &target.id)?;
    Ok(if via_email { ok() } else { response })
}
fn connect(db: &Connection, me: &str, other: &str) -> Result<Value> {
    let (outgoing,incoming):(bool,bool)=db.query_row("SELECT EXISTS(SELECT 1 FROM members WHERE account=?1 AND scope=?2),EXISTS(SELECT 1 FROM members WHERE account=?2 AND scope=?1)",params![me,other],|r|Ok((r.get(0)?,r.get(1)?)))?;
    if !outgoing {
        db.execute("INSERT INTO members(scope,account,follow_back,joined_seq,joined_finished) VALUES(?1,?2,?3,(SELECT coalesce(max(seq),0) FROM notes),(SELECT coalesce(max(id),0) FROM finished))",params![other,me,incoming])?;
        if incoming {
            let scope = random::<16>();
            db.execute("INSERT INTO scopes VALUES(?1,'direct')", [&scope])?;
            db.execute(
                "INSERT INTO friendships VALUES(?1,min(?2,?3),max(?2,?3))",
                params![scope, me, other],
            )?;
            db.execute(
                "INSERT INTO members(scope,account) VALUES(?1,?2),(?1,?3)",
                params![scope, me, other],
            )?;
        }
    }
    Ok(json!({"ok":true,"state":if incoming {"mutual"}else{"following"}}))
}

fn square(db: &Connection, me: &str, input: &Value) -> Result<Value> {
    let after = match input.get("after") {
        Some(v) => key(v)?,
        None => "",
    };
    let mut people=rows(db,"SELECT p.id,p.public_id,p.name,p.avatar,p.bio,NULL
        FROM social_people p WHERE p.id>?1 AND p.id<>?2 AND p.discover=1 AND EXISTS(SELECT 1 FROM accounts WHERE id=p.id AND password IS NOT NULL)
        AND EXISTS(SELECT 1 FROM sessions WHERE account=p.id AND expires>?3)
        AND NOT EXISTS(SELECT 1 FROM blocks WHERE (owner=?2 AND blocked=p.id) OR (owner=p.id AND blocked=?2))
        ORDER BY p.id LIMIT 25", params![after,me,now()],|r|Ok(json!({"person":person(r)?,"bio":r.get::<_,String>(4)?,"watching":r.get::<_,Option<String>>(5)?})))?;
    let next = (people.len() > 24).then(|| people[23]["person"]["id"].clone());
    people.truncate(24);
    Ok(json!({"items":people,"next":next}))
}

pub(crate) fn call(db: &Connection, me: &str, action: &str, input: &Value) -> Result<Value> {
    if action == "friend-square" {
        return square(db, me, input);
    }
    if action == "friend-request" {
        return request(db, me, input);
    }
    if action == "friend-lookup" {
        return lookup(db, me, input);
    }
    let other = key(&input["friendId"])?;
    match action {
        "friend-remove" => {
            if me == other
                || db.execute(
                    "DELETE FROM members WHERE account=?1 AND scope=?2 AND follow_back IS NOT NULL",
                    params![me, other],
                )? == 0
            {
                return Err(missing());
            }
            db.execute("UPDATE members SET follow_back=0 WHERE account=?2 AND scope=?1 AND follow_back IS NOT NULL",params![me,other])?;
            if let Some(scope) = friendship(db, me, other)? {
                db.execute("DELETE FROM scopes WHERE id=?1", [scope])?;
            }
        }
        "friend-unblock" => {
            db.execute(
                "DELETE FROM blocks WHERE owner=?1 AND blocked=?2",
                params![me, other],
            )?;
        }
        "friend-block" => {
            if me == other {
                return Err(bad("不能屏蔽自己"));
            }
            if let Some(scope) = friendship(db, me, other)? {
                db.execute("DELETE FROM scopes WHERE id=?1", [scope])?;
            } else {
                person_by_id(db, other)?;
            }
            db.execute("DELETE FROM members WHERE follow_back IS NOT NULL AND ((account=?1 AND scope=?2) OR (account=?2 AND scope=?1))",
                params![me,other])?;
            db.execute(
                "INSERT OR IGNORE INTO blocks VALUES(?1,?2)",
                params![me, other],
            )?;
        }
        _ => {
            let scope = friendship(db, me, other)?.ok_or_else(missing)?;
            match action {
                "friend-auto" => {
                    let value = flag(&input["enabled"])?.then(now);
                    db.execute("UPDATE members SET finished_since=CASE WHEN ?3 IS NULL THEN NULL ELSE coalesce(finished_since,?3) END
                        WHERE scope=?1 AND account=?2",params![scope,me,value])?;
                }
                "friend-alias" => {
                    let alias = label(&input["alias"], 32)?;
                    db.execute(
                        "UPDATE members SET alias=nullif(?3,'') WHERE scope=?1 AND account=?2",
                        params![scope, me, alias],
                    )?;
                }
                _ => return Err(missing()),
            }
        }
    }
    Ok(ok())
}

pub(crate) fn home(db: &Connection, me: &str) -> Result<Value> {
    let friends = rows(
        db,
        &format!(
            "SELECT {PERSON_COLUMNS},m.alias,m.finished_since,e.following,e.fan,f.scope IS NOT NULL,a.bio,CASE WHEN e.following THEN a.watching_title END,f.scope
        FROM social_edges e JOIN social_people a ON a.id=e.peer
        LEFT JOIN friendships f ON f.lo=min(e.viewer,e.peer) AND f.hi=max(e.viewer,e.peer)
        LEFT JOIN members m ON m.scope=f.scope AND m.account=e.viewer WHERE e.viewer=?1
        ORDER BY coalesce(m.alias,a.name),a.id"
        ),
        [me],
        |r| {
            Ok(json!({
                "directScope":r.get::<_,Option<String>>(11)?, "following":r.get::<_,bool>(6)?,"fan":r.get::<_,bool>(7)?,"mutual":r.get::<_,bool>(8)?,"bio":r.get::<_,String>(9)?,"watching":r.get::<_,Option<String>>(10)?,"person":person(r)?, "alias":r.get::<_,Option<String>>(4)?, "auto":r.get::<_,Option<i64>>(5)?.is_some()
            }))
        },
    )?;
    let blocks = rows(db,&format!("SELECT {PERSON_COLUMNS} FROM blocks b JOIN accounts a ON a.id=b.blocked WHERE b.owner=?1 ORDER BY a.name"),
        [me],person)?;
    Ok(json!({
        "friends": friends, "requests":[], "blocks":blocks,
        "circles":circles::list(db,me)?, "circleInvitations":circles::offers(db,me)?
    }))
}
