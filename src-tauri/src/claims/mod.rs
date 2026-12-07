use rusqlite::{Connection, params};
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::adapters::{self, AdapterError, Campaign, ClaimOutcome};
use crate::db::{self, Db};
use crate::notify;
use crate::quota;
use crate::tray;

pub const SETTING_AUTO_CLAIM: &str = "auto_claim";
const MAX_ATTEMPTS: i64 = 6;
const BACKOFF_SECS: [i64; 6] = [60, 300, 900, 1800, 3600, 7200];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeDto {
    pub platform_id: String,
    pub ok: bool,
    pub label: Option<String>,
    pub user_id: Option<String>,
    pub error: Option<AdapterError>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimRunDto {
    pub account_id: i64,
    pub platform_id: String,
    pub dry_run: bool,
    pub campaigns: Vec<Campaign>,
    pub outcomes: Vec<ClaimOutcome>,
    pub error: Option<AdapterError>,
    pub note: String,
}

fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

fn lock<'a>(app: &'a AppHandle) -> Result<std::sync::MutexGuard<'a, Connection>, String> {
    let db = app.state::<Db>();
    db.inner().0.lock().map_err(|_| "数据库不可用".to_string())
}

pub fn set_health(conn: &Connection, platform_id: &str, health: &str, error_code: Option<&str>) {
    let previous: Option<String> = conn
        .query_row(
            "SELECT health FROM adapter_state WHERE platform_id = ?1",
            [platform_id],
            |row| row.get(0),
        )
        .ok();
    let degraded_since = if health == "ok" {
        None
    } else if previous.as_deref() == Some("ok") || previous.is_none() {
        Some(now())
    } else {
        conn.query_row(
            "SELECT degraded_since FROM adapter_state WHERE platform_id = ?1",
            [platform_id],
            |row| row.get::<_, Option<String>>(0),
        )
        .ok()
        .flatten()
    };
    let _ = conn.execute(
        "INSERT INTO adapter_state (platform_id, health, last_ok_at, last_error_code, degraded_since)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT(platform_id) DO UPDATE SET
           health = excluded.health,
           last_ok_at = COALESCE(excluded.last_ok_at, adapter_state.last_ok_at),
           last_error_code = excluded.last_error_code,
           degraded_since = excluded.degraded_since",
        params![
            platform_id,
            health,
            if health == "ok" { Some(now()) } else { None },
            error_code,
            degraded_since
        ],
    );
}

pub fn health_map(conn: &Connection) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    if let Ok(mut stmt) = conn.prepare("SELECT platform_id, health FROM adapter_state") {
        let rows = stmt.query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        });
        if let Ok(rows) = rows {
            for (id, health) in rows.flatten() {
                map.insert(id, health);
            }
        }
    }
    map
}

fn record_failure(app: &AppHandle, platform_id: &str, error: &AdapterError) {
    let health = match error.code.as_str() {
        "AUTH_MISSING" | "AUTH_EXPIRED" => "down",
        "RISK_BLOCKED" | "CAPTCHA" => "degraded",
        _ => "degraded",
    };
    let transitioned = {
        let Ok(conn) = lock(app) else { return };
        let previous: Option<String> = conn
            .query_row(
                "SELECT health FROM adapter_state WHERE platform_id = ?1",
                [platform_id],
                |row| row.get(0),
            )
            .ok();
        set_health(&conn, platform_id, health, Some(&error.code));
        previous.as_deref() != Some(health)
    };
    if transitioned {
        let title = match health {
            "down" => "登录态失效",
            _ => "适配器降级为仅监控",
        };
        notify::push(
            app,
            "claim",
            title,
            &format!("{platform_id}：{}（{}）", error.message, error.code),
        );
    }
}

fn record_ok(app: &AppHandle, platform_id: &str) {
    if let Ok(conn) = lock(app) {
        set_health(&conn, platform_id, "ok", None);
    }
}

pub async fn probe(app: &AppHandle, platform_id: &str) -> ProbeDto {
    let mut dto = ProbeDto {
        platform_id: platform_id.to_string(),
        ok: false,
        label: None,
        user_id: None,
        error: None,
    };
    let Some(adapter) = adapters::find(platform_id) else {
        dto.error = Some(AdapterError::new(
            "NO_ADAPTER",
            "该平台暂仅支持监控提醒",
            false,
        ));
        return dto;
    };
    let login = match adapter.discover_login().await {
        Ok(login) => login,
        Err(error) => {
            record_failure(app, platform_id, &error);
            dto.error = Some(error);
            return dto;
        }
    };
    match adapter.verify_login(&login).await {
        Ok(identity) => {
            record_ok(app, platform_id);
            dto.ok = true;
            dto.label = Some(identity.label);
            dto.user_id = identity.user_id;
        }
        Err(error) => {
            record_failure(app, platform_id, &error);
            dto.error = Some(error);
        }
    }
    dto
}

pub async fn campaigns(app: &AppHandle, account_id: i64) -> Result<Vec<Campaign>, AdapterError> {
    let platform_id = {
        let conn = lock(app).map_err(|message| AdapterError::new("DB", message, false))?;
        account_row(&conn, account_id)
            .map_err(|message| AdapterError::new("NOT_FOUND", message, false))?
            .platform_id
    };
    let adapter = adapters::find(&platform_id)
        .ok_or_else(|| AdapterError::new("NO_ADAPTER", "该平台暂仅支持监控提醒", false))?;
    let login = adapter.discover_login().await.inspect_err(|error| {
        record_failure(app, &platform_id, error);
    })?;
    let campaigns = adapter.list_campaigns(&login).await.inspect_err(|error| {
        record_failure(app, &platform_id, error);
    })?;
    record_ok(app, &platform_id);
    Ok(campaigns)
}

pub async fn balance(
    app: &AppHandle,
    account_id: i64,
) -> Result<adapters::BalanceReport, AdapterError> {
    let platform_id = {
        let conn = lock(app).map_err(|message| AdapterError::new("DB", message, false))?;
        account_row(&conn, account_id)
            .map_err(|message| AdapterError::new("NOT_FOUND", message, false))?
            .platform_id
    };
    let adapter = adapters::find(&platform_id)
        .ok_or_else(|| AdapterError::new("NO_ADAPTER", "该平台暂仅支持监控提醒", false))?;
    let login = adapter.discover_login().await.inspect_err(|error| {
        record_failure(app, &platform_id, error);
    })?;
    let report = adapter.fetch_balance(&login).await.inspect_err(|error| {
        record_failure(app, &platform_id, error);
    })?;
    record_ok(app, &platform_id);
    let unit = report
        .packs
        .first()
        .map(|pack| pack.unit.clone())
        .unwrap_or_else(|| "credits".to_string());
    if let Ok(conn) = lock(app) {
        let _ = quota::snapshot_record(
            &conn,
            account_id,
            report.total,
            &unit,
            None,
            "手动刷新余额",
            "adapter",
            "refresh",
        );
    }
    Ok(report)
}

pub fn consent(conn: &Connection, account_id: i64, remote_user_id: &str) -> Result<(), String> {
    conn.execute(
        "UPDATE account SET consent_at = ?2, remote_user_id = ?3, auth_kind = 'local' WHERE id = ?1",
        params![account_id, now(), remote_user_id],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

pub fn revoke(conn: &Connection, account_id: i64) -> Result<(), String> {
    conn.execute(
        "UPDATE account SET consent_at = NULL, remote_user_id = NULL WHERE id = ?1",
        [account_id],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
}

struct AccountRow {
    platform_id: String,
    consented: bool,
}

fn account_row(conn: &Connection, account_id: i64) -> Result<AccountRow, String> {
    conn.query_row(
        "SELECT a.platform_id, a.consent_at IS NOT NULL
         FROM account a JOIN platform p ON p.id = a.platform_id WHERE a.id = ?1",
        [account_id],
        |row| {
            Ok(AccountRow {
                platform_id: row.get(0)?,
                consented: row.get::<_, i64>(1)? != 0,
            })
        },
    )
    .map_err(|_| "账号不存在".to_string())
}

struct TaskRow {
    status: String,
    attempt: i64,
    next_retry_at: Option<String>,
}

fn task_row(conn: &Connection, account_id: i64, date: &str) -> Option<TaskRow> {
    conn.query_row(
        "SELECT status, attempt, next_retry_at FROM claim_task
         WHERE idempotency_key = ?1",
        [format!("auto|{account_id}|{date}")],
        |row| {
            Ok(TaskRow {
                status: row.get(0)?,
                attempt: row.get(1)?,
                next_retry_at: row.get(2)?,
            })
        },
    )
    .ok()
}

#[allow(clippy::too_many_arguments)]
fn write_task(
    conn: &Connection,
    account_id: i64,
    date: &str,
    campaign_id: &str,
    status: &str,
    attempt: i64,
    next_retry_at: Option<String>,
    error_code: Option<&str>,
    result: &Value,
) {
    let _ = conn.execute(
        "INSERT INTO claim_task
           (account_id, campaign_id, claim_date, status, idempotency_key, created_at,
            attempt, next_retry_at, error_code, result_json)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
         ON CONFLICT(idempotency_key) DO UPDATE SET
           campaign_id = excluded.campaign_id,
           status = excluded.status,
           attempt = excluded.attempt,
           next_retry_at = excluded.next_retry_at,
           error_code = excluded.error_code,
           result_json = excluded.result_json",
        params![
            account_id,
            campaign_id,
            date,
            status,
            format!("auto|{account_id}|{date}"),
            now(),
            attempt,
            next_retry_at,
            error_code,
            result.to_string()
        ],
    );
}

fn backoff_at(attempt: i64) -> String {
    let delay = BACKOFF_SECS[(attempt.max(0) as usize).min(BACKOFF_SECS.len() - 1)];
    (chrono::Utc::now() + chrono::Duration::seconds(delay)).to_rfc3339()
}

pub fn due_accounts(conn: &Connection) -> Vec<(i64, String)> {
    due_accounts_at(conn, chrono::Local::now())
}

fn due_accounts_at(
    conn: &Connection,
    local_now: chrono::DateTime<chrono::Local>,
) -> Vec<(i64, String)> {
    let date = quota::today_local();
    if local_now.format("%H%M").to_string().as_str() >= "2330" {
        return Vec::new();
    }
    let mut stmt = match conn.prepare(
        "SELECT a.id, a.platform_id FROM account a JOIN platform p ON p.id = a.platform_id
         WHERE a.enabled = 1 AND a.daily_claim = 1 AND a.consent_at IS NOT NULL
           AND p.enabled = 1 AND p.adapter_kind = 'api' ORDER BY a.id",
    ) {
        Ok(stmt) => stmt,
        Err(_) => return Vec::new(),
    };
    let rows = stmt.query_map([], |row| {
        Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?))
    });
    let Ok(rows) = rows else { return Vec::new() };
    let now_string = now();
    rows.flatten()
        .filter(|(id, _)| match task_row(conn, *id, &date) {
            None => true,
            Some(task) => {
                task.status != "success"
                    && task.attempt < MAX_ATTEMPTS
                    && task.status != "failed"
                    && task
                        .next_retry_at
                        .as_deref()
                        .is_none_or(|retry| retry <= now_string.as_str())
            }
        })
        .collect()
}

async fn refresh_snapshot(app: &AppHandle, account_id: i64, login: &adapters::LoginState) {
    let platform_id = {
        let Ok(conn) = lock(app) else { return };
        match account_row(&conn, account_id) {
            Ok(row) => row.platform_id,
            Err(_) => return,
        }
    };
    let Some(adapter) = adapters::find(&platform_id) else {
        return;
    };
    if let Ok(report) = adapter.fetch_balance(login).await {
        let total = report.total;
        let unit = report
            .packs
            .first()
            .map(|pack| pack.unit.clone())
            .unwrap_or_else(|| "credits".to_string());
        if let Ok(conn) = lock(app) {
            let _ = quota::snapshot_record(
                &conn,
                account_id,
                total,
                &unit,
                None,
                "自动领取后回读",
                "adapter",
                "claim",
            );
        }
    }
}

pub async fn claim_account(app: &AppHandle, account_id: i64, dry_run: bool) -> ClaimRunDto {
    let date = quota::today_local();
    let (platform_id, consented) = {
        let Ok(conn) = lock(app) else {
            return ClaimRunDto {
                account_id,
                platform_id: String::new(),
                dry_run,
                campaigns: Vec::new(),
                outcomes: Vec::new(),
                error: Some(AdapterError::new("DB", "数据库不可用", false)),
                note: String::new(),
            };
        };
        match account_row(&conn, account_id) {
            Ok(row) => (row.platform_id, row.consented),
            Err(message) => {
                return ClaimRunDto {
                    account_id,
                    platform_id: String::new(),
                    dry_run,
                    campaigns: Vec::new(),
                    outcomes: Vec::new(),
                    error: Some(AdapterError::new("NOT_FOUND", message, false)),
                    note: String::new(),
                };
            }
        }
    };
    let mut run = ClaimRunDto {
        account_id,
        platform_id: platform_id.clone(),
        dry_run,
        campaigns: Vec::new(),
        outcomes: Vec::new(),
        error: None,
        note: String::new(),
    };
    if !consented {
        run.error = Some(AdapterError::new(
            "NO_CONSENT",
            "尚未授权该平台自动领取，请先完成授权确认",
            false,
        ));
        return run;
    }
    let Some(adapter) = adapters::find(&platform_id) else {
        run.error = Some(AdapterError::new(
            "NO_ADAPTER",
            "该平台暂仅支持监控提醒",
            false,
        ));
        return run;
    };
    let login = match adapter.discover_login().await {
        Ok(login) => login,
        Err(error) => {
            if !dry_run {
                record_failure(app, &platform_id, &error);
                if let Ok(conn) = lock(app) {
                    let attempt = task_row(&conn, account_id, &date)
                        .map(|task| task.attempt)
                        .unwrap_or(0);
                    write_task(
                        &conn,
                        account_id,
                        &date,
                        "auto",
                        "failed",
                        attempt + 1,
                        None,
                        Some(&error.code),
                        &json!({ "error": error }),
                    );
                }
            }
            run.error = Some(error);
            return run;
        }
    };
    let campaigns = match adapter.list_campaigns(&login).await {
        Ok(campaigns) => campaigns,
        Err(error) => {
            if !dry_run {
                record_failure(app, &platform_id, &error);
                if let Ok(conn) = lock(app) {
                    let attempt = task_row(&conn, account_id, &date)
                        .map(|task| task.attempt)
                        .unwrap_or(0);
                    let retry = if error.retryable {
                        Some(backoff_at(attempt))
                    } else {
                        None
                    };
                    write_task(
                        &conn,
                        account_id,
                        &date,
                        "auto",
                        if error.retryable { "retry" } else { "failed" },
                        attempt + 1,
                        retry,
                        Some(&error.code),
                        &json!({ "error": error }),
                    );
                }
            }
            run.error = Some(error);
            return run;
        }
    };
    if !dry_run {
        record_ok(app, &platform_id);
    }
    run.campaigns = campaigns.clone();
    let claimable: Vec<Campaign> = campaigns
        .iter()
        .filter(|campaign| campaign.status == "claimable")
        .cloned()
        .collect();
    let already_claimed = campaigns
        .iter()
        .any(|campaign| campaign.status == "claimed");

    if dry_run {
        run.outcomes = claimable
            .iter()
            .map(|campaign| ClaimOutcome {
                campaign_id: campaign.id.clone(),
                status: "planned".to_string(),
                amount: campaign.amount,
                message: format!("将领取：{}", campaign.name),
            })
            .collect();
        run.note = if claimable.is_empty() {
            if already_claimed {
                "今日已领取（dry-run 不写入）".to_string()
            } else {
                "今日无可领活动（dry-run 不写入）".to_string()
            }
        } else {
            format!("dry-run：计划领取 {} 项，未发起任何写请求", claimable.len())
        };
        return run;
    }

    let previous = {
        let Ok(conn) = lock(app) else {
            run.error = Some(AdapterError::new("DB", "数据库不可用", false));
            return run;
        };
        task_row(&conn, account_id, &date)
    };
    let attempt = previous.as_ref().map(|task| task.attempt).unwrap_or(0);
    let readback_only = previous
        .as_ref()
        .is_some_and(|task| task.status == "pending");

    if claimable.is_empty() {
        let status = if already_claimed { "success" } else { "failed" };
        let code = if already_claimed {
            None
        } else {
            Some("WINDOW_CLOSED")
        };
        if let Ok(conn) = lock(app) {
            write_task(
                &conn,
                account_id,
                &date,
                campaigns
                    .first()
                    .map(|campaign| campaign.id.as_str())
                    .unwrap_or("auto"),
                status,
                attempt + 1,
                None,
                code,
                &json!({ "campaigns": campaigns }),
            );
        }
        if already_claimed {
            refresh_snapshot(app, account_id, &login).await;
            run.note = "今日已领取，未重复提交".to_string();
        } else {
            run.note = "今日无可领活动".to_string();
        }
        tray::refresh_tooltip(app);
        return run;
    }

    if readback_only {
        run.note = "上次结果待确认，仅回查不重复提交".to_string();
        if let Ok(conn) = lock(app) {
            write_task(
                &conn,
                account_id,
                &date,
                &claimable[0].id,
                "pending",
                attempt + 1,
                Some(backoff_at(attempt)),
                Some("RESULT_UNKNOWN"),
                &json!({ "campaigns": campaigns }),
            );
        }
        return run;
    }

    let mut outcomes = Vec::new();
    let mut fatal: Option<AdapterError> = None;
    for campaign in &claimable {
        match adapter.claim(&login, campaign).await {
            Ok(outcome) => outcomes.push(outcome),
            Err(error) => {
                fatal = Some(error);
                break;
            }
        }
    }
    run.outcomes = outcomes.clone();
    if let Some(error) = fatal {
        record_failure(app, &platform_id, &error);
        let retry = if error.retryable {
            Some(backoff_at(attempt))
        } else {
            None
        };
        if let Ok(conn) = lock(app) {
            write_task(
                &conn,
                account_id,
                &date,
                &claimable[0].id,
                if error.retryable { "retry" } else { "failed" },
                attempt + 1,
                retry,
                Some(&error.code),
                &json!({ "error": error, "outcomes": outcomes }),
            );
        }
        run.error = Some(error);
        tray::refresh_tooltip(app);
        return run;
    }

    let claimed = outcomes.iter().any(|outcome| outcome.status == "claimed");
    let pending = outcomes.iter().any(|outcome| outcome.status == "pending");
    let status = if claimed && !pending {
        "success"
    } else if pending {
        "pending"
    } else {
        "failed"
    };
    let retry = if status == "success" {
        None
    } else {
        Some(backoff_at(attempt))
    };
    if let Ok(conn) = lock(app) {
        write_task(
            &conn,
            account_id,
            &date,
            &claimable[0].id,
            status,
            attempt + 1,
            retry,
            None,
            &json!({ "outcomes": outcomes }),
        );
    }
    if claimed {
        refresh_snapshot(app, account_id, &login).await;
        let amount: f64 = outcomes
            .iter()
            .filter(|outcome| outcome.status == "claimed")
            .filter_map(|outcome| outcome.amount)
            .sum();
        notify::push(
            app,
            "claim",
            "领取成功",
            &format!(
                "{}：{}{}",
                platform_id,
                outcomes
                    .iter()
                    .find(|outcome| outcome.status == "claimed")
                    .map(|outcome| outcome.message.clone())
                    .unwrap_or_default(),
                if amount > 0.0 {
                    format!("（+{amount}）")
                } else {
                    String::new()
                }
            ),
        );
        run.note = "领取成功".to_string();
    } else if pending {
        run.note = "结果待确认，稍后仅回查".to_string();
    }
    tray::refresh_tooltip(app);
    run
}

pub async fn claim_all(app: &AppHandle, dry_run: bool) -> Vec<ClaimRunDto> {
    let ids: Vec<i64> = {
        let Ok(conn) = lock(app) else {
            return Vec::new();
        };
        if dry_run {
            let mut stmt = match conn.prepare(
                "SELECT a.id FROM account a JOIN platform p ON p.id = a.platform_id
                 WHERE a.enabled = 1 AND a.daily_claim = 1 AND a.consent_at IS NOT NULL
                   AND p.enabled = 1 AND p.adapter_kind = 'api' ORDER BY a.id",
            ) {
                Ok(stmt) => stmt,
                Err(_) => return Vec::new(),
            };
            let rows = stmt.query_map([], |row| row.get::<_, i64>(0));
            match rows {
                Ok(rows) => rows.flatten().collect(),
                Err(_) => Vec::new(),
            }
        } else {
            due_accounts(&conn).into_iter().map(|(id, _)| id).collect()
        }
    };
    let mut runs = Vec::new();
    for id in ids {
        runs.push(claim_account(app, id, dry_run).await);
    }
    runs
}

pub fn start(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let mut timer = tokio::time::interval(std::time::Duration::from_secs(60));
        timer.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        loop {
            timer.tick().await;
            let enabled = {
                let Ok(conn) = lock(&app) else { continue };
                db::get_setting(&conn, SETTING_AUTO_CLAIM).as_deref() == Some("1")
            };
            if !enabled {
                continue;
            }
            let _ = claim_all(&app, false).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::migrate;

    fn conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        quota::seed_platforms(&conn);
        conn
    }

    fn due_accounts(conn: &Connection) -> Vec<(i64, String)> {
        let morning = chrono::Local::now()
            .date_naive()
            .and_hms_opt(10, 0, 0)
            .unwrap()
            .and_local_timezone(chrono::Local)
            .single()
            .unwrap();
        due_accounts_at(conn, morning)
    }

    fn consented_account(conn: &Connection, platform: &str) -> i64 {
        let id = quota::account_add(conn, platform, "主账号", true).unwrap();
        consent(conn, id, "remote-1").unwrap();
        id
    }

    #[test]
    fn due_requires_consent_and_respects_success_and_backoff() {
        let conn = conn();
        let unconsented = quota::account_add(&conn, "qoder_cn", "未授权", true).unwrap();
        let account = consented_account(&conn, "minimax_code");
        let date = quota::today_local();
        let due = due_accounts(&conn);
        assert_eq!(due, vec![(account, "minimax_code".to_string())]);
        assert!(!due.iter().any(|(id, _)| *id == unconsented));
        write_task(
            &conn,
            account,
            &date,
            "daily",
            "retry",
            1,
            Some(backoff_at(5)),
            Some("NETWORK"),
            &json!({}),
        );
        assert!(due_accounts(&conn).is_empty());
        write_task(
            &conn,
            account,
            &date,
            "daily",
            "retry",
            1,
            Some("2000-01-01T00:00:00+00:00".to_string()),
            Some("NETWORK"),
            &json!({}),
        );
        assert_eq!(due_accounts(&conn).len(), 1);
        write_task(
            &conn,
            account,
            &date,
            "daily",
            "success",
            2,
            None,
            None,
            &json!({}),
        );
        assert!(due_accounts(&conn).is_empty());
    }

    #[test]
    fn attempts_cap_and_failed_pause_until_manual() {
        let conn = conn();
        let account = consented_account(&conn, "qoder_cn");
        let date = quota::today_local();
        write_task(
            &conn,
            account,
            &date,
            "daily",
            "retry",
            MAX_ATTEMPTS,
            Some("2000-01-01T00:00:00+00:00".to_string()),
            Some("NETWORK"),
            &json!({}),
        );
        assert!(due_accounts(&conn).is_empty());
        write_task(
            &conn,
            account,
            &date,
            "daily",
            "failed",
            1,
            Some("2000-01-01T00:00:00+00:00".to_string()),
            Some("RISK_BLOCKED"),
            &json!({}),
        );
        assert!(due_accounts(&conn).is_empty());
    }

    #[test]
    fn task_row_is_idempotent_per_account_day() {
        let conn = conn();
        let account = consented_account(&conn, "qoder_cn");
        let date = quota::today_local();
        write_task(
            &conn,
            account,
            &date,
            "a",
            "retry",
            1,
            None,
            None,
            &json!({}),
        );
        write_task(
            &conn,
            account,
            &date,
            "a",
            "success",
            2,
            None,
            None,
            &json!({}),
        );
        let count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM claim_task WHERE account_id = ?1",
                [account],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(count, 1);
        assert_eq!(task_row(&conn, account, &date).unwrap().status, "success");
    }

    #[test]
    fn revoke_clears_consent_and_stops_scheduling() {
        let conn = conn();
        let account = consented_account(&conn, "minimax_code");
        assert_eq!(due_accounts(&conn).len(), 1);
        revoke(&conn, account).unwrap();
        assert!(due_accounts(&conn).is_empty());
    }
}
