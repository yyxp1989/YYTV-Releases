use crate::service::{bad, denied, flag, key, now, ok, rows, Result};
use rusqlite::{params, Connection, OptionalExtension};
use serde_json::{json, Value};
use std::{collections::HashSet, sync::OnceLock};

const CATALOG: &str = include_str!("../../../src/lib/achievement-catalog.json");
const FRIENDS: &str = include_str!("achievement-friends.sql");
const RECOMMENDATIONS: &str = include_str!("achievement-recommendations.sql");
const SHARED: &str = include_str!("achievement-shared.sql");
const SHARED_BADGE: &str = "shared-finish";
const PROFILE_BADGE_LIMIT: usize = 8;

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

fn shared_accounts(db: &Connection, accounts: &[&str]) -> Result<HashSet<String>> {
    if accounts.is_empty() {
        return Ok(HashSet::new());
    }
    Ok(rows(db, SHARED, [serde_json::to_string(accounts)?], |row| {
        row.get::<_, String>(0)
    })?
    .into_iter()
    .collect())
}

fn friend_awards(db: &Connection, me: &str, peer: Option<&str>, limit: u32) -> Result<Vec<Value>> {
    let awards: Vec<(String, String, i64)> = rows(db, FRIENDS, params![me, peer, limit], |row| {
        Ok((row.get(0)?, row.get(1)?, row.get(2)?))
    })?;
    let candidates: Vec<_> = awards
        .iter()
        .filter(|(_, badge, _)| badge == SHARED_BADGE)
        .map(|(account, _, _)| account.as_str())
        .collect();
    let shared = shared_accounts(db, &candidates)?;
    Ok(awards
        .into_iter()
        .map(|(account, id, at)| {
            let verified = id == SHARED_BADGE && shared.contains(&account);
            json!({"accountId":account,"id":id,"at":at,"verified":verified})
        })
        .collect())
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
            let finished: Option<i64> = db
                .query_row(
                    "SELECT finished FROM achievement_totals WHERE account=?",
                    [me],
                    |row| row.get(0),
                )
                .optional()?;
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
                json!({"awards":awards,"visible":visible,"featured":featured,"friends":friend_awards(db,me,None,48)?,
                    "finishedCount":finished,"badgeIds":known_badges()}),
            )
        }
        "achievement-profile" => {
            let other = key(&input["friendId"])?;
            let profile: Option<(Option<String>, Option<i64>, bool, i64)> = db
                .query_row(
                    include_str!("achievement-profile.sql"),
                    params![me, other],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
                )
                .optional()?;
            let Some((featured, finished, following, earned)) = profile else {
                return Ok(json!({"awards":[]}));
            };
            let awards = friend_awards(db, me, Some(other), known_badges().len() as u32)?;
            if following && input["all"] == true {
                return Ok(json!({"awards":awards,"finishedCount":finished,"achievementCount":earned}));
            }
            let awards: Vec<Value> = match featured {
                Some(ids) => serde_json::from_str::<Vec<String>>(&ids)?
                    .iter()
                    .filter_map(|id| {
                        awards
                            .iter()
                            .find(|row| row["id"].as_str() == Some(id))
                            .cloned()
                    })
                    .take(PROFILE_BADGE_LIMIT)
                    .collect(),
                None => awards.into_iter().take(PROFILE_BADGE_LIMIT).collect(),
            };
            Ok(json!({"awards":awards,"finishedCount":finished,"achievementCount":earned}))
        }
        "achievement-evidence" => {
            let media = rows(db, RECOMMENDATIONS, [me], |row| row.get::<_, String>(0))?;
            let recommended: Vec<Value> = media
                .iter()
                .filter_map(|entry| serde_json::from_str(entry).ok())
                .collect();
            let shared = shared_accounts(db, &[me])?.contains(me);
            Ok(json!({"recommended":recommended,"shared":shared}))
        }
        "achievement-update" => {
            if key(&input["accountId"])? != me {
                return Err(denied());
            }
            if let Some(value) = input.get("finishedCount") {
                let count = value
                    .as_i64()
                    .filter(|n| (0..=1_000_000).contains(n))
                    .ok_or_else(|| bad("看完部数无效"))?;
                db.execute(include_str!("achievement-finished.sql"), params![me, count])?;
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
                        .filter(|ids| ids.len() <= PROFILE_BADGE_LIMIT)
                        .ok_or_else(|| bad("最多展示 8 枚徽章"))?;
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
