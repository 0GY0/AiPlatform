use chrono::{Local, NaiveDate};
use rusqlite::{Connection, params};
use serde::Serialize;
use serde_json::{Value, json};

pub struct PlatformSeed {
    pub id: &'static str,
    pub name: &'static str,
    pub group_code: &'static str,
    pub sort: i64,
}

pub const PLATFORMS: &[PlatformSeed] = &[
    PlatformSeed {
        id: "qoder_cn",
        name: "Qoder CN",
        group_code: "A",
        sort: 1,
    },
    PlatformSeed {
        id: "minimax_code",
        name: "MiniMax Code",
        group_code: "A",
        sort: 2,
    },
    PlatformSeed {
        id: "workbuddy",
        name: "WorkBuddy",
        group_code: "A",
        sort: 3,
    },
    PlatformSeed {
        id: "trae_cn",
        name: "TRAE CN",
        group_code: "A",
        sort: 4,
    },
    PlatformSeed {
        id: "doubao",
        name: "豆包",
        group_code: "B",
        sort: 5,
    },
    PlatformSeed {
        id: "yuanbao",
        name: "腾讯元宝",
        group_code: "B",
        sort: 6,
    },
    PlatformSeed {
        id: "tongyi",
        name: "通义",
        group_code: "B",
        sort: 7,
    },
    PlatformSeed {
        id: "wenxin",
        name: "文心",
        group_code: "B",
        sort: 8,
    },
    PlatformSeed {
        id: "jimeng",
        name: "即梦",
        group_code: "C",
        sort: 9,
    },
    PlatformSeed {
        id: "keling",
        name: "可灵",
        group_code: "C",
        sort: 10,
    },
    PlatformSeed {
        id: "jianying",
        name: "剪映",
        group_code: "C",
        sort: 11,
    },
    PlatformSeed {
        id: "midjourney",
        name: "Midjourney",
        group_code: "C",
        sort: 12,
    },
];

pub fn seed_platforms(conn: &Connection) {
    for seed in PLATFORMS {
        let _ = conn.execute(
            "INSERT OR IGNORE INTO platform (id, name, group_code, sort) VALUES (?1, ?2, ?3, ?4)",
            params![seed.id, seed.name, seed.group_code, seed.sort],
        );
        let _ = conn.execute(
            "UPDATE platform SET name = ?2, group_code = ?3, sort = ?4 WHERE id = ?1",
            params![seed.id, seed.name, seed.group_code, seed.sort],
        );
    }
    for (id, kind, domain, activity) in ADAPTER_META {
        let _ = conn.execute(
            "UPDATE platform SET adapter_kind = ?2, official_domain = ?3, activity_url = ?4 WHERE id = ?1",
            params![id, kind, domain, activity],
        );
    }
}

const ADAPTER_META: &[(&str, &str, &str, &str)] = &[
    ("qoder_cn", "api", "qoder.com.cn", "https://qoder.cn/"),
    (
        "minimax_code",
        "api",
        "minimaxi.com",
        "https://agent.minimaxi.com/",
    ),
    (
        "workbuddy",
        "monitor",
        "workbuddy.cn",
        "https://workbuddy.cn/",
    ),
    ("trae_cn", "monitor", "trae.cn", "https://www.trae.cn/"),
    ("doubao", "monitor", "doubao.com", "https://www.doubao.com/"),
    (
        "yuanbao",
        "monitor",
        "tencent.com",
        "https://yuanbao.tencent.com/",
    ),
    (
        "tongyi",
        "monitor",
        "aliyun.com",
        "https://tongyi.aliyun.com/",
    ),
    ("wenxin", "monitor", "baidu.com", "https://yiyan.baidu.com/"),
    (
        "jimeng",
        "monitor",
        "jianying.com",
        "https://jimeng.jianying.com/",
    ),
    ("keling", "monitor", "klingai.com", "https://klingai.com/"),
    ("jianying", "monitor", "capcut.cn", "https://www.capcut.cn/"),
    (
        "midjourney",
        "monitor",
        "midjourney.com",
        "https://www.midjourney.com/",
    ),
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotDto {
    pub amount: Option<f64>,
    pub unit: String,
    pub expires_on: Option<String>,
    pub captured_at: String,
    pub note: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountDto {
    pub id: i64,
    pub platform_id: String,
    pub label: String,
    pub daily_claim: bool,
    pub enabled: bool,
    pub snapshot: Option<SnapshotDto>,
    pub claimed_today: bool,
    pub consent_at: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformDto {
    pub id: String,
    pub name: String,
    pub group_code: String,
    pub enabled: bool,
    pub adapter_kind: String,
    pub activity_url: String,
    pub health: String,
    pub accounts: Vec<AccountDto>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct StatsDto {
    pub today_pending: u32,
    pub upcoming_7: u32,
    pub unread: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OverviewDto {
    pub platforms: Vec<PlatformDto>,
    pub stats: StatsDto,
}

pub fn today_local() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

fn latest_snapshot(conn: &Connection, account_id: i64) -> Option<SnapshotDto> {
    conn.query_row(
        "SELECT amount, unit, expires_on, captured_at, note FROM quota_snapshot
         WHERE account_id = ?1 ORDER BY captured_at DESC, id DESC LIMIT 1",
        [account_id],
        |row| {
            Ok(SnapshotDto {
                amount: row.get(0)?,
                unit: row.get(1)?,
                expires_on: row.get(2)?,
                captured_at: row.get(3)?,
                note: row.get(4)?,
            })
        },
    )
    .ok()
}

fn claimed_today(conn: &Connection, account_id: i64, today: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM claim_task WHERE account_id = ?1 AND claim_date = ?2 AND status = 'success' LIMIT 1",
        params![account_id, today],
        |_| Ok(()),
    )
    .is_ok()
}

pub fn overview(conn: &Connection) -> rusqlite::Result<OverviewDto> {
    let today = today_local();
    let health = crate::claims::health_map(conn);
    let mut platform_stmt = conn.prepare(
        "SELECT id, name, group_code, enabled, adapter_kind, activity_url
         FROM platform ORDER BY sort ASC, id ASC",
    )?;
    let platforms_meta = platform_stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, i64>(3)? != 0,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    let mut platforms = Vec::new();
    let mut today_pending = 0u32;
    let mut account_stmt = conn.prepare(
        "SELECT id, label, daily_claim, enabled, consent_at FROM account WHERE platform_id = ?1 ORDER BY id ASC",
    )?;
    for (id, name, group_code, enabled, adapter_kind, activity_url) in platforms_meta {
        let accounts = account_stmt
            .query_map([&id], |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, i64>(2)? != 0,
                    row.get::<_, i64>(3)? != 0,
                    row.get::<_, Option<String>>(4)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .into_iter()
            .map(
                |(account_id, label, daily_claim, account_enabled, consent_at)| {
                    let claimed = claimed_today(conn, account_id, &today);
                    if enabled && account_enabled && daily_claim && !claimed {
                        today_pending += 1;
                    }
                    AccountDto {
                        id: account_id,
                        platform_id: id.clone(),
                        label,
                        daily_claim,
                        enabled: account_enabled,
                        snapshot: latest_snapshot(conn, account_id),
                        claimed_today: claimed,
                        consent_at,
                    }
                },
            )
            .collect();
        platforms.push(PlatformDto {
            health: health.get(&id).cloned().unwrap_or_else(|| "ok".to_string()),
            id,
            name,
            group_code,
            enabled,
            adapter_kind,
            activity_url,
            accounts,
        });
    }

    let horizon = (Local::now().date_naive() + chrono::Duration::days(7))
        .format("%Y-%m-%d")
        .to_string();
    let upcoming_7: u32 = conn.query_row(
        "SELECT COUNT(*) FROM expiry_item WHERE status = 'active' AND expires_on >= ?1 AND expires_on <= ?2",
        params![today, horizon],
        |row| row.get(0),
    )?;
    let unread: u32 = conn.query_row(
        "SELECT COUNT(*) FROM notification WHERE read_at IS NULL",
        [],
        |row| row.get(0),
    )?;
    Ok(OverviewDto {
        platforms,
        stats: StatsDto {
            today_pending,
            upcoming_7,
            unread,
        },
    })
}

pub fn account_add(
    conn: &Connection,
    platform_id: &str,
    label: &str,
    daily_claim: bool,
) -> Result<i64, String> {
    conn.execute(
        "INSERT INTO account (platform_id, label, daily_claim, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![
            platform_id,
            label.trim(),
            daily_claim as i64,
            chrono::Utc::now().to_rfc3339()
        ],
    )
    .map_err(|error| error.to_string())?;
    Ok(conn.last_insert_rowid())
}

pub fn account_update(
    conn: &Connection,
    id: i64,
    label: &str,
    daily_claim: bool,
    enabled: bool,
) -> Result<(), String> {
    conn.execute(
        "UPDATE account SET label = ?2, daily_claim = ?3, enabled = ?4 WHERE id = ?1",
        params![id, label.trim(), daily_claim as i64, enabled as i64],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn account_delete(conn: &Connection, id: i64) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    for sql in [
        "DELETE FROM quota_snapshot WHERE account_id = ?1",
        "DELETE FROM quota_ledger WHERE account_id = ?1",
        "DELETE FROM claim_task WHERE account_id = ?1",
        "DELETE FROM expiry_item WHERE account_id = ?1",
        "DELETE FROM account WHERE id = ?1",
    ] {
        tx.execute(sql, [id]).map_err(|error| error.to_string())?;
    }
    tx.commit().map_err(|error| error.to_string())
}

pub fn snapshot_add(
    conn: &Connection,
    account_id: i64,
    amount: Option<f64>,
    unit: &str,
    expires_on: Option<&str>,
    note: &str,
) -> Result<(), String> {
    snapshot_record(
        conn, account_id, amount, unit, expires_on, note, "manual", "manual",
    )
}

#[allow(clippy::too_many_arguments)]
pub fn snapshot_record(
    conn: &Connection,
    account_id: i64,
    amount: Option<f64>,
    unit: &str,
    expires_on: Option<&str>,
    note: &str,
    source_kind: &str,
    ledger_kind: &str,
) -> Result<(), String> {
    let previous: Option<f64> =
        latest_snapshot(conn, account_id).and_then(|snapshot| snapshot.amount);
    let delta = match (amount, previous) {
        (Some(current), Some(previous)) => current - previous,
        (Some(current), None) => current,
        _ => 0.0,
    };
    let now = chrono::Utc::now().to_rfc3339();
    conn.execute(
        "INSERT INTO quota_snapshot (account_id, captured_at, amount, unit, expires_on, source_kind, note)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
        params![
            account_id,
            now,
            amount,
            unit.trim(),
            expires_on,
            source_kind,
            note.trim()
        ],
    )
    .map_err(|error| error.to_string())?;
    conn.execute(
        "INSERT INTO quota_ledger (account_id, ts, delta, kind, note) VALUES (?1, ?2, ?3, ?4, ?5)",
        params![account_id, now, delta, ledger_kind, note.trim()],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn claim_toggle(conn: &Connection, account_id: i64, done: bool) -> Result<(), String> {
    let today = today_local();
    if done {
        conn.execute(
            "INSERT OR IGNORE INTO claim_task (account_id, campaign_id, claim_date, status, idempotency_key, created_at)
             VALUES (?1, 'manual-daily', ?2, 'success', ?3, ?4)",
            params![
                account_id,
                today,
                format!("manual|{account_id}|{today}"),
                chrono::Utc::now().to_rfc3339()
            ],
        )
        .map_err(|error| error.to_string())?;
    } else {
        conn.execute(
            "DELETE FROM claim_task WHERE account_id = ?1 AND campaign_id = 'manual-daily' AND claim_date = ?2",
            params![account_id, today],
        )
        .map_err(|error| error.to_string())?;
    }
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExpiryDto {
    pub id: i64,
    pub account_id: Option<i64>,
    pub kind: String,
    pub title: String,
    pub amount: Option<f64>,
    pub unit: String,
    pub expires_on: String,
    pub remind_offsets: Vec<i64>,
    pub status: String,
}

pub fn expiry_list(conn: &Connection) -> Result<Vec<ExpiryDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, account_id, kind, title, amount, unit, expires_on, remind_offsets, status
             FROM expiry_item WHERE status = 'active' ORDER BY expires_on ASC",
        )
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(ExpiryDto {
                id: row.get(0)?,
                account_id: row.get(1)?,
                kind: row.get(2)?,
                title: row.get(3)?,
                amount: row.get(4)?,
                unit: row.get(5)?,
                expires_on: row.get(6)?,
                remind_offsets: serde_json::from_str(&row.get::<_, String>(7)?).unwrap_or_default(),
                status: row.get(8)?,
            })
        })
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    Ok(rows)
}

#[allow(clippy::too_many_arguments)]
pub fn expiry_add(
    conn: &Connection,
    kind: &str,
    title: &str,
    amount: Option<f64>,
    unit: &str,
    expires_on: &str,
    remind_offsets: &[i64],
    account_id: Option<i64>,
) -> Result<i64, String> {
    conn.execute(
        "INSERT INTO expiry_item
         (account_id, kind, title, amount, unit, expires_on, remind_offsets, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
        params![
            account_id,
            kind,
            title.trim(),
            amount,
            unit.trim(),
            expires_on,
            serde_json::to_string(remind_offsets).map_err(|error| error.to_string())?,
            chrono::Utc::now().to_rfc3339()
        ],
    )
    .map_err(|error| error.to_string())?;
    Ok(conn.last_insert_rowid())
}

#[allow(clippy::too_many_arguments)]
pub fn expiry_update(
    conn: &Connection,
    id: i64,
    kind: &str,
    title: &str,
    amount: Option<f64>,
    unit: &str,
    expires_on: &str,
    remind_offsets: &[i64],
) -> Result<(), String> {
    conn.execute(
        "UPDATE expiry_item SET kind = ?2, title = ?3, amount = ?4, unit = ?5, expires_on = ?6, remind_offsets = ?7
         WHERE id = ?1",
        params![
            id,
            kind,
            title.trim(),
            amount,
            unit.trim(),
            expires_on,
            serde_json::to_string(remind_offsets).map_err(|error| error.to_string())?
        ],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn expiry_delete(conn: &Connection, id: i64) -> Result<(), String> {
    conn.execute(
        "UPDATE expiry_item SET status = 'archived' WHERE id = ?1",
        [id],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub struct ReminderHit {
    pub title: String,
    pub body: String,
}

pub fn fire_due_reminders(conn: &Connection, today: &str) -> Vec<ReminderHit> {
    let mut hits = Vec::new();
    let Ok(today_date) = NaiveDate::parse_from_str(today, "%Y-%m-%d") else {
        return hits;
    };
    let mut stmt = match conn.prepare(
        "SELECT id, title, expires_on, remind_offsets FROM expiry_item
         WHERE status = 'active' AND expires_on >= ?1",
    ) {
        Ok(stmt) => stmt,
        Err(_) => return hits,
    };
    let rows = stmt.query_map([today], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
        ))
    });
    let Ok(rows) = rows else { return hits };
    for (id, title, expires_on, offsets_json) in rows.flatten() {
        let Ok(expires) = NaiveDate::parse_from_str(&expires_on, "%Y-%m-%d") else {
            continue;
        };
        let offsets: Vec<i64> = serde_json::from_str(&offsets_json).unwrap_or_default();
        for offset in offsets {
            let Some(fire_date) = expires.checked_sub_signed(chrono::Duration::days(offset)) else {
                continue;
            };
            if fire_date > today_date {
                continue;
            }
            let sent = conn
                .execute(
                    "INSERT OR IGNORE INTO reminder (target_kind, target_id, offset_key, fire_date, sent_at)
                     VALUES ('expiry', ?1, ?2, ?3, ?4)",
                    params![
                        id,
                        format!("d{offset}"),
                        fire_date.format("%Y-%m-%d").to_string(),
                        chrono::Utc::now().to_rfc3339()
                    ],
                )
                .unwrap_or(0);
            if sent == 1 {
                let days_left = (expires - today_date).num_days();
                let body = if days_left <= 0 {
                    format!("「{title}」今天（{expires_on}）到期")
                } else {
                    format!("「{title}」将于 {expires_on} 到期，还有 {days_left} 天")
                };
                hits.push(ReminderHit {
                    title: "到期提醒".to_string(),
                    body,
                });
            }
        }
    }
    hits
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NotificationDto {
    pub id: i64,
    pub kind: String,
    pub title: String,
    pub body: String,
    pub created_at: String,
    pub read_at: Option<String>,
}

pub fn notification_list(conn: &Connection) -> Result<Vec<NotificationDto>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, kind, title, body, created_at, read_at FROM notification
             ORDER BY created_at DESC LIMIT 200",
        )
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(NotificationDto {
                id: row.get(0)?,
                kind: row.get(1)?,
                title: row.get(2)?,
                body: row.get(3)?,
                created_at: row.get(4)?,
                read_at: row.get(5)?,
            })
        })
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    Ok(rows)
}

pub fn notification_mark_read(conn: &Connection, id: Option<i64>) -> Result<(), String> {
    match id {
        Some(id) => conn.execute(
            "UPDATE notification SET read_at = COALESCE(read_at, ?2) WHERE id = ?1",
            params![id, chrono::Utc::now().to_rfc3339()],
        ),
        None => conn.execute(
            "UPDATE notification SET read_at = COALESCE(read_at, ?1) WHERE read_at IS NULL",
            [chrono::Utc::now().to_rfc3339()],
        ),
    }
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn notification_unread(conn: &Connection) -> u32 {
    conn.query_row(
        "SELECT COUNT(*) FROM notification WHERE read_at IS NULL",
        [],
        |row| row.get(0),
    )
    .unwrap_or(0)
}

pub fn pending_claims(conn: &Connection) -> u32 {
    let today = today_local();
    conn.query_row(
        "SELECT COUNT(*) FROM account a JOIN platform p ON p.id = a.platform_id
         WHERE a.enabled = 1 AND a.daily_claim = 1 AND p.enabled = 1
           AND NOT EXISTS (
             SELECT 1 FROM claim_task c
             WHERE c.account_id = a.id AND c.claim_date = ?1 AND c.status = 'success'
           )",
        [today],
        |row| row.get(0),
    )
    .unwrap_or(0)
}

pub fn platform_set_enabled(conn: &Connection, id: &str, enabled: bool) -> Result<(), String> {
    conn.execute(
        "UPDATE platform SET enabled = ?2 WHERE id = ?1",
        params![id, enabled as i64],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

fn table_rows(conn: &Connection, table: &str) -> Vec<Value> {
    let sql = format!("SELECT * FROM {table}");
    let Ok(mut stmt) = conn.prepare(&sql) else {
        return Vec::new();
    };
    let column_names: Vec<String> = stmt.column_names().map(|name| name.to_string()).collect();
    let Ok(rows) = stmt.query_map([], |row| {
        let mut object = serde_json::Map::new();
        for (index, name) in column_names.iter().enumerate() {
            let value = match row.get_ref(index) {
                Ok(rusqlite::types::ValueRef::Null) => Value::Null,
                Ok(rusqlite::types::ValueRef::Integer(number)) => json!(number),
                Ok(rusqlite::types::ValueRef::Real(number)) => json!(number),
                Ok(rusqlite::types::ValueRef::Text(text)) => {
                    json!(String::from_utf8_lossy(text))
                }
                Ok(rusqlite::types::ValueRef::Blob(_)) | Err(_) => Value::Null,
            };
            object.insert(name.clone(), value);
        }
        Ok(Value::Object(object))
    }) else {
        return Vec::new();
    };
    rows.flatten().collect()
}

pub fn export_json(conn: &Connection) -> Value {
    json!({
        "exported_at": chrono::Utc::now().to_rfc3339(),
        "platform": table_rows(conn, "platform"),
        "account": table_rows(conn, "account"),
        "quota_snapshot": table_rows(conn, "quota_snapshot"),
        "quota_ledger": table_rows(conn, "quota_ledger"),
        "expiry_item": table_rows(conn, "expiry_item"),
        "app_entry": table_rows(conn, "app_entry"),
        "notification": table_rows(conn, "notification"),
        "news_favorite": table_rows(conn, "news_favorite"),
        "setting": table_rows(conn, "setting"),
    })
}

pub fn clear_user_data(conn: &Connection) -> Result<(), String> {
    let tx = conn
        .unchecked_transaction()
        .map_err(|error| error.to_string())?;
    for table in [
        "claim_task",
        "adapter_state",
        "app_entry",
        "reminder",
        "notification",
        "expiry_item",
        "quota_ledger",
        "quota_snapshot",
        "account",
        "news_favorite",
        "news_item",
        "news_edition",
        "setting",
    ] {
        tx.execute(&format!("DELETE FROM {table}"), [])
            .map_err(|error| error.to_string())?;
    }
    tx.commit().map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrate;

    fn conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        seed_platforms(&conn);
        conn
    }

    #[test]
    fn reminder_fires_once_per_offset() {
        let conn = conn();
        let account = account_add(&conn, "qoder_cn", "主账号", true).unwrap();
        expiry_add(
            &conn,
            "membership",
            "Qoder 会员",
            None,
            "",
            "2026-12-10",
            &[7, 3, 1, 0],
            Some(account),
        )
        .unwrap();
        let first = fire_due_reminders(&conn, "2026-12-07");
        assert_eq!(first.len(), 2);
        let second = fire_due_reminders(&conn, "2026-12-07");
        assert!(second.is_empty());
        let third = fire_due_reminders(&conn, "2026-12-08");
        assert_eq!(third.len(), 0);
    }

    #[test]
    fn claim_toggle_is_idempotent() {
        let conn = conn();
        let account = account_add(&conn, "minimax_code", "主账号", true).unwrap();
        claim_toggle(&conn, account, true).unwrap();
        claim_toggle(&conn, account, true).unwrap();
        let today = today_local();
        assert!(claimed_today(&conn, account, &today));
        claim_toggle(&conn, account, false).unwrap();
        assert!(!claimed_today(&conn, account, &today));
    }

    #[test]
    fn overview_counts_pending_and_upcoming() {
        let conn = conn();
        let account = account_add(&conn, "qoder_cn", "主账号", true).unwrap();
        snapshot_add(&conn, account, Some(120.0), "积分", Some("2026-12-09"), "").unwrap();
        let horizon = (Local::now().date_naive() + chrono::Duration::days(6))
            .format("%Y-%m-%d")
            .to_string();
        expiry_add(
            &conn,
            "credit_batch",
            "积分批次",
            Some(120.0),
            "积分",
            &horizon,
            &[3],
            None,
        )
        .unwrap();
        let overview = overview(&conn).unwrap();
        assert_eq!(overview.stats.today_pending, 1);
        assert_eq!(overview.stats.upcoming_7, 1);
    }
}
