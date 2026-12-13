use crate::service::{bad, denied, flag, key, now, ok, rows, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{collections::HashSet, sync::OnceLock};

const CATALOG: &str = include_str!("../../../src/lib/achievement-catalog.json");
const FRIENDS: &str = include_str!("achievement-friends.sql");
const RECOMMENDATIONS: &str = include_str!("achievement-recommendations.sql");
const SHARED: &str = include_str!("achievement-shared.sql");

fn known_badges() -> &'static HashSet<String> {
    static IDS: OnceLock<HashSet<String>> = OnceLock::new();
    IDS.get_or_init(|| {
        serde_json::from_str::<Vec<Value>>(CATALOG)
            .expect("valid achievement catalog")
            .iter()
            .map(|row| row["id"].as_str().expect("badge id").to_owned())
            .collect()
    })
}

fn friend_awards(db: &Connection, me: &str, peer: Option<&str>, limit: u32) -> Result<Vec<Value>> {
    Ok(rows(db, FRIENDS, params![me, peer, limit], |row| {
        let (account, id, at): (String, String, i64) = (row.get(0)?, row.get(1)?, row.get(2)?);
        Ok(json!({"accountId":account,"id":id,"at":at}))
    })?)
}

pub(crate) fn call(db: &Connection, me: &str, action: &str, input: &Value) -> Result<Value> {
    match action {
        "achievement-state" => {
            let awards = rows(
                db,
                "SELECT badge,at FROM achievement_awards WHERE account=? ORDER BY at DESC,badge",
                [me],
                |row| {
                    let (id, at): (String, i64) = (row.get(0)?, row.get(1)?);
                    Ok(json!({"id":id,"at":at}))
                },
            )?;
            let settings: Option<(bool, Option<String>)> = db
                .query_row(
                    "SELECT visible,featured FROM achievement_visibility WHERE account=?",
                    [me],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .optional()?;
            let (visible, featured) = settings.unwrap_or((true, None));
            let featured: Option<Vec<String>> =
                featured.map(|ids| serde_json::from_str(&ids)).transpose()?;
            Ok(
                json!({"awards":awards,"visible":visible,"featured":featured,"friends":friend_awards(db,me,None,48)?}),
            )
        }
        "achievement-profile" => {
            let other = key(&input["friendId"])?;
            let awards = friend_awards(db, me, Some(other), known_badges().len() as u32)?;
            if awards.is_empty() {
                return Ok(json!({"awards":[]}));
            }
            let featured: Option<String> = db
                .query_row(
                    "SELECT featured FROM achievement_visibility WHERE account=?",
                    [other],
                    |row| row.get(0),
                )
                .optional()?
                .flatten();
            let awards: Vec<Value> = match featured {
                Some(ids) => serde_json::from_str::<Vec<String>>(&ids)?
                    .iter()
                    .filter_map(|id| {
                        awards
                            .iter()
                            .find(|row| row["id"].as_str() == Some(id))
                            .cloned()
                    })
                    .collect(),
                None => awards.into_iter().take(3).collect(),
            };
            Ok(json!({"awards":awards}))
        }
        "achievement-evidence" => {
            let media = rows(db, RECOMMENDATIONS, [me], |row| row.get::<_, String>(0))?;
            let recommended: Vec<Value> = media
                .iter()
                .filter_map(|entry| serde_json::from_str(entry).ok())
                .collect();
            let shared = db.query_row(SHARED, [me], |row| row.get::<_, bool>(0))?;
            Ok(json!({"recommended":recommended,"shared":shared}))
        }
        "achievement-update" => {
            if key(&input["accountId"])? != me {
                return Err(denied());
            }
            if let Some(list) = input.get("ids") {
                let ids = list
                    .as_array()
                    .filter(|v| v.len() <= known_badges().len())
                    .ok_or_else(|| bad("徽章列表无效"))?;
                let at = now();
                for id in ids {
                    let id = id
                        .as_str()
                        .filter(|id| known_badges().contains(*id))
                        .ok_or_else(|| bad("徽章编号无效"))?;
                    db.execute(
                        "INSERT OR IGNORE INTO achievement_awards(account,badge,at) VALUES(?,?,?)",
                        params![me, id, at],
                    )?;
                }
            }
            if let Some(visible) = input.get("visible") {
                db.execute(
                    "INSERT INTO achievement_visibility(account,visible) VALUES(?1,?2)
                    ON CONFLICT(account) DO UPDATE SET visible=excluded.visible",
                    params![me, flag(visible)?],
                )?;
            }
            if let Some(value) = input.get("featured") {
                let selected = if value.is_null() {
                    None
                } else {
                    let ids = value
                        .as_array()
                        .filter(|ids| ids.len() <= 3)
                        .ok_or_else(|| bad("最多展示三枚徽章"))?;
                    let mut seen = HashSet::new();
                    for id in ids {
                        let id = id
                            .as_str()
                            .filter(|id| known_badges().contains(*id))
                            .ok_or_else(|| bad("徽章编号无效"))?;
                        let owned = db
                            .query_row(
                                "SELECT 1 FROM achievement_awards WHERE account=? AND badge=?",
                                params![me, id],
                                |_| Ok(()),
                            )
                            .optional()?
                            .is_some();
                        if !owned || !seen.insert(id) {
                            return Err(bad("请选择已获得的不同徽章"));
                        }
                    }
                    Some(serde_json::to_string(value)?)
                };
                db.execute(
                    "INSERT INTO achievement_visibility(account,visible,featured) VALUES(?1,1,?2)
                    ON CONFLICT(account) DO UPDATE SET featured=excluded.featured",
                    params![me, selected],
                )?;
            }
            Ok(ok())
        }
        _ => Err(crate::service::missing()),
    }
}
