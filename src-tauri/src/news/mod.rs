pub mod store;
mod summary;

use std::collections::HashSet;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use chrono::{DateTime, Local, Utc};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::db::{self, Db};
use crate::vault;

pub const SETTING_DATA_BASE: &str = "data_base_url";
pub const SETTING_LAST_PREPARE: &str = "news_last_prepare_date";
pub const SETTING_FORCE_DATE: &str = "news_force_date";
pub const SETTING_SUMMARY_BASE: &str = "summary_api_base";
pub const SETTING_SUMMARY_MODEL: &str = "summary_api_model";
pub const SETTING_SUMMARY_CAP: &str = "summary_daily_cap";
pub const SETTING_SUMMARY_USED_DATE: &str = "summary_used_date";
pub const SETTING_SUMMARY_USED_COUNT: &str = "summary_used_count";
pub const SETTING_MODELS_CACHE: &str = "models_cache_json";
pub const SETTING_MODELS_CACHE_AT: &str = "models_cache_at";

const DEFAULT_SUMMARY_CAP: u32 = 20;

#[derive(Debug, Deserialize)]
pub struct RemotePayload {
    #[serde(default)]
    pub generated_at: Option<String>,
    #[serde(default)]
    pub summary_engine: Option<String>,
    #[serde(default)]
    pub items: Vec<RemoteItem>,
}

#[derive(Debug, Deserialize)]
pub struct RemoteItem {
    pub url: String,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub summary_source: Option<String>,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub category: Option<String>,
    #[serde(default)]
    pub published_at: Option<String>,
    #[serde(default)]
    pub heat: Option<f64>,
    #[serde(default)]
    pub headline: Option<bool>,
    #[serde(default)]
    pub lang: Option<String>,
    #[serde(default)]
    pub image: Option<String>,
    #[serde(default)]
    pub video: Option<String>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NewsItemDto {
    pub url: String,
    pub title: String,
    pub summary: String,
    pub summary_source: String,
    pub source: String,
    pub category: String,
    pub published_at: Option<String>,
    pub heat: f64,
    pub headline: bool,
    pub image: Option<String>,
    pub video: Option<String>,
    pub favorite_id: Option<i64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditionDto {
    pub edition_date: String,
    pub generated_at: String,
    pub summary_engine: Option<String>,
    pub items: Vec<NewsItemDto>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct NewsStateDto {
    pub display: Option<EditionDto>,
    pub prepared_date: Option<String>,
    pub phase: String,
    pub error: Option<String>,
    pub last_prepare_date: Option<String>,
    pub force_used_today: bool,
    pub data_base_url: String,
    pub is_dev_default: bool,
    pub has_summary_key: bool,
    pub summary_cap: u32,
    pub summary_used_today: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataSettings {
    pub data_base_url: String,
    pub default_base_url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SummarySettings {
    pub base: String,
    pub model: String,
    pub cap: u32,
    pub has_key: bool,
    pub used_today: u32,
}

pub struct PrepareStatus {
    phase: String,
    error: Option<String>,
}

pub struct NewsRuntime {
    pub display_date: Mutex<Option<String>>,
    status: Mutex<PrepareStatus>,
    pub running: AtomicBool,
    pub client: reqwest::Client,
}

impl Default for NewsRuntime {
    fn default() -> Self {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(30))
            .user_agent("AiPlatform/0.1")
            .build()
            .expect("http client");
        Self {
            display_date: Mutex::new(None),
            status: Mutex::new(PrepareStatus {
                phase: "idle".to_string(),
                error: None,
            }),
            running: AtomicBool::new(false),
            client,
        }
    }
}

pub fn today_local() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

fn prepare_due(today: &str, last: Option<&str>) -> bool {
    last.is_none_or(|value| today > value)
}

pub fn default_data_base() -> String {
    if cfg!(debug_assertions) {
        "http://127.0.0.1:8787".to_string()
    } else {
        String::new()
    }
}

pub fn data_base(conn: &rusqlite::Connection) -> String {
    db::get_setting(conn, SETTING_DATA_BASE)
        .filter(|value| !value.trim().is_empty())
        .unwrap_or_else(default_data_base)
}

fn summary_used_today(conn: &rusqlite::Connection, today: &str) -> u32 {
    if db::get_setting(conn, SETTING_SUMMARY_USED_DATE).as_deref() != Some(today) {
        return 0;
    }
    db::get_setting(conn, SETTING_SUMMARY_USED_COUNT)
        .and_then(|value| value.parse().ok())
        .unwrap_or(0)
}

fn summary_cap(conn: &rusqlite::Connection) -> u32 {
    db::get_setting(conn, SETTING_SUMMARY_CAP)
        .and_then(|value| value.parse().ok())
        .unwrap_or(DEFAULT_SUMMARY_CAP)
}

fn set_phase(app: &AppHandle, phase: &str, error: Option<String>) {
    if let Ok(mut status) = app.state::<NewsRuntime>().status.lock() {
        status.phase = phase.to_string();
        status.error = error;
    }
    let _ = app.emit("news-status", serde_json::json!({ "phase": phase }));
}

async fn fetch_payload(client: &reqwest::Client, url: &str) -> Result<RemotePayload, String> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    response
        .json::<RemotePayload>()
        .await
        .map_err(|error| error.to_string())
}

fn merge(daily: Vec<RemoteItem>, headlines: Option<RemotePayload>) -> Vec<RemoteItem> {
    let mut urls: HashSet<String> = daily.iter().map(|item| item.url.clone()).collect();
    let mut items = daily;
    if let Some(payload) = headlines {
        let cutoff = Utc::now() - chrono::Duration::hours(24);
        for item in payload.items {
            if urls.contains(&item.url) {
                continue;
            }
            let recent = item
                .published_at
                .as_deref()
                .and_then(|value| DateTime::parse_from_rfc3339(value).ok())
                .map(|time| time.with_timezone(&Utc) >= cutoff)
                .unwrap_or(true);
            if !recent {
                continue;
            }
            urls.insert(item.url.clone());
            items.push(item);
        }
    }
    items.truncate(300);
    items
}

async fn prepare(app: &AppHandle, force: bool) -> Result<(), String> {
    let client = app.state::<NewsRuntime>().client.clone();
    let today = today_local();
    let (base, summary_config, budget, used_before) = {
        let db = app.state::<Db>();
        let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
        let base = data_base(&conn);
        let key = vault::get_summary_key();
        let api_base = db::get_setting(&conn, SETTING_SUMMARY_BASE).unwrap_or_default();
        let api_model = db::get_setting(&conn, SETTING_SUMMARY_MODEL).unwrap_or_default();
        let used = summary_used_today(&conn, &today);
        let config = match key {
            Some(key) if !api_base.trim().is_empty() && !api_model.trim().is_empty() => {
                Some(summary::SummaryConfig {
                    base: api_base,
                    model: api_model,
                    key,
                })
            }
            _ => None,
        };
        (base, config, summary_cap(&conn).saturating_sub(used), used)
    };
    if base.trim().is_empty() {
        return Err("未配置数据源地址，请在设置中填写".to_string());
    }
    let base = base.trim_end_matches('/');

    let daily = fetch_payload(&client, &format!("{base}/news/latest.json"))
        .await
        .map_err(|error| format!("日榜拉取失败：{error}"))?;
    if daily.items.is_empty() {
        return Err("日榜数据为空".to_string());
    }
    let headlines = fetch_payload(&client, &format!("{base}/news/headlines.json"))
        .await
        .ok();
    let mut items = merge(daily.items, headlines);
    let mut engine = daily.summary_engine.clone();

    if let Some(config) = &summary_config {
        let outcome = summary::upgrade(&client, config, &mut items, budget).await;
        if outcome.used > 0 {
            let db = app.state::<Db>();
            if let Ok(conn) = db.0.lock() {
                let _ = db::set_setting(&conn, SETTING_SUMMARY_USED_DATE, &today);
                let _ = db::set_setting(
                    &conn,
                    SETTING_SUMMARY_USED_COUNT,
                    &(used_before + outcome.used).to_string(),
                );
            }
            engine = Some(format!(
                "{}+client",
                engine.unwrap_or_else(|| "truncation".to_string())
            ));
        }
    }

    let stored: Vec<store::StoredItem> = items
        .into_iter()
        .take(300)
        .map(|item| {
            let summary_source = item.summary_source.unwrap_or_else(|| {
                (if item.summary.is_empty() {
                    "none"
                } else {
                    "truncated"
                })
                .to_string()
            });
            store::StoredItem {
                url: item.url,
                title: item.title,
                summary: item.summary,
                summary_source,
                source: item.source,
                category: item.category.unwrap_or_else(|| "other".to_string()),
                published_at: item.published_at,
                heat: item.heat.unwrap_or(0.0),
                headline: item.headline.unwrap_or(false),
                lang: item.lang.unwrap_or_default(),
                image: item.image,
                video: item.video,
            }
        })
        .collect();

    let edition = store::EditionRecord {
        edition_date: today.clone(),
        generated_at: daily
            .generated_at
            .clone()
            .unwrap_or_else(|| Utc::now().to_rfc3339()),
        summary_engine: engine,
        fetched_at: Utc::now().to_rfc3339(),
        items: stored,
    };
    {
        let db = app.state::<Db>();
        let mut conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
        store::replace_edition(&mut conn, &edition)
            .map_err(|error| format!("写入缓存失败：{error}"))?;
        let _ = db::set_setting(&conn, SETTING_LAST_PREPARE, &today);
        if force {
            let _ = db::set_setting(&conn, SETTING_FORCE_DATE, &today);
        }
    }

    let runtime = app.state::<NewsRuntime>();
    let had_display = runtime
        .display_date
        .lock()
        .map(|value| value.is_some())
        .unwrap_or(false);
    if (force || !had_display)
        && let Ok(mut display) = runtime.display_date.lock()
    {
        *display = Some(today);
    }
    let _ = app.emit("news-status", serde_json::json!({ "phase": "prepared" }));
    Ok(())
}

pub fn spawn_prepare(app: AppHandle, force: bool) {
    let runtime = app.state::<NewsRuntime>();
    if runtime.running.swap(true, Ordering::SeqCst) {
        return;
    }
    set_phase(&app, "preparing", None);
    tauri::async_runtime::spawn(async move {
        let result = prepare(&app, force).await;
        app.state::<NewsRuntime>()
            .running
            .store(false, Ordering::SeqCst);
        match result {
            Ok(()) => set_phase(&app, "idle", None),
            Err(error) => set_phase(&app, "failed", Some(error)),
        }
    });
}

pub fn startup(app: AppHandle) {
    let today = today_local();
    let cutoff = (Local::now().date_naive() - chrono::Duration::days(7))
        .format("%Y-%m-%d")
        .to_string();
    let due = {
        let db = app.state::<Db>();
        let Ok(conn) = db.0.lock() else {
            return;
        };
        let _ = store::purge_before(&conn, &cutoff);
        let max = store::max_edition(&conn).ok().flatten();
        if let Ok(mut display) = app.state::<NewsRuntime>().display_date.lock() {
            *display = max;
        }
        let last = db::get_setting(&conn, SETTING_LAST_PREPARE);
        prepare_due(&today, last.as_deref())
    };
    if due {
        spawn_prepare(app, false);
    }
}

pub fn state(app: &AppHandle) -> NewsStateDto {
    let db = app.state::<Db>();
    let runtime = app.state::<NewsRuntime>();
    let Ok(conn) = db.0.lock() else {
        return NewsStateDto::default();
    };
    let today = today_local();
    let max = store::max_edition(&conn).ok().flatten();
    let display_date = runtime
        .display_date
        .lock()
        .map(|value| value.clone())
        .unwrap_or(None)
        .or_else(|| max.clone());
    let display = display_date
        .as_deref()
        .and_then(|date| store::get_edition(&conn, date).ok().flatten());
    let prepared_date = match (&max, &display_date) {
        (Some(max), Some(display)) if max > display => Some(max.clone()),
        (Some(max), None) => Some(max.clone()),
        _ => None,
    };
    let last_prepare_date = db::get_setting(&conn, SETTING_LAST_PREPARE);
    let force_used_today =
        db::get_setting(&conn, SETTING_FORCE_DATE).as_deref() == Some(today.as_str());
    let base_url = data_base(&conn);
    let is_dev_default = cfg!(debug_assertions)
        && db::get_setting(&conn, SETTING_DATA_BASE)
            .map(|value| value.trim().is_empty())
            .unwrap_or(true);
    let cap = summary_cap(&conn);
    let used_today = summary_used_today(&conn, &today);
    let (phase, error) = runtime
        .status
        .lock()
        .map(|status| (status.phase.clone(), status.error.clone()))
        .unwrap_or_else(|_| ("idle".to_string(), None));
    NewsStateDto {
        display,
        prepared_date,
        phase,
        error,
        last_prepare_date,
        force_used_today,
        data_base_url: base_url,
        is_dev_default,
        has_summary_key: vault::has_summary_key(),
        summary_cap: cap,
        summary_used_today: used_today,
    }
}

pub fn apply_prepared(app: &AppHandle) -> Result<(), String> {
    let max = {
        let db = app.state::<Db>();
        let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
        store::max_edition(&conn).map_err(|error| error.to_string())?
    };
    if let Some(max) = max
        && let Ok(mut display) = app.state::<NewsRuntime>().display_date.lock()
        && display.as_deref() != Some(max.as_str())
    {
        *display = Some(max);
    }
    let _ = app.emit("news-status", serde_json::json!({ "phase": "applied" }));
    Ok(())
}

pub fn force_refresh(app: &AppHandle) -> Result<(), String> {
    let runtime = app.state::<NewsRuntime>();
    if runtime.running.load(Ordering::SeqCst) {
        return Err("正在制备中，请稍候".to_string());
    }
    let today = today_local();
    let reached = {
        let db = app.state::<Db>();
        let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
        db::get_setting(&conn, SETTING_FORCE_DATE).as_deref() == Some(today.as_str())
    };
    if reached {
        return Err("今日强制刷新已达上限（每日 1 次）".to_string());
    }
    spawn_prepare(app.clone(), true);
    Ok(())
}

pub fn retry_prepare(app: &AppHandle) -> Result<(), String> {
    if app.state::<NewsRuntime>().running.load(Ordering::SeqCst) {
        return Err("正在制备中".to_string());
    }
    spawn_prepare(app.clone(), false);
    Ok(())
}

pub fn data_settings(app: &AppHandle) -> DataSettings {
    let db = app.state::<Db>();
    let conn = db.0.lock().ok();
    let configured = conn
        .as_ref()
        .and_then(|conn| db::get_setting(conn, SETTING_DATA_BASE))
        .unwrap_or_default();
    DataSettings {
        data_base_url: configured,
        default_base_url: default_data_base(),
    }
}

pub fn set_data_base(app: &AppHandle, value: &str) -> Result<(), String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    db::set_setting(&conn, SETTING_DATA_BASE, value.trim()).map_err(|error| error.to_string())
}

pub fn summary_settings(app: &AppHandle) -> SummarySettings {
    let db = app.state::<Db>();
    let today = today_local();
    let (base, model, cap, used) = match db.0.lock() {
        Ok(conn) => (
            db::get_setting(&conn, SETTING_SUMMARY_BASE).unwrap_or_default(),
            db::get_setting(&conn, SETTING_SUMMARY_MODEL).unwrap_or_default(),
            summary_cap(&conn),
            summary_used_today(&conn, &today),
        ),
        Err(_) => (String::new(), String::new(), DEFAULT_SUMMARY_CAP, 0),
    };
    SummarySettings {
        base,
        model,
        cap,
        has_key: vault::has_summary_key(),
        used_today: used,
    }
}

pub fn set_summary_settings(
    app: &AppHandle,
    base: &str,
    model: &str,
    cap: u32,
    key: Option<String>,
    clear_key: bool,
) -> Result<(), String> {
    {
        let db = app.state::<Db>();
        let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
        db::set_setting(&conn, SETTING_SUMMARY_BASE, base.trim())
            .map_err(|error| error.to_string())?;
        db::set_setting(&conn, SETTING_SUMMARY_MODEL, model.trim())
            .map_err(|error| error.to_string())?;
        db::set_setting(&conn, SETTING_SUMMARY_CAP, &cap.clamp(1, 200).to_string())
            .map_err(|error| error.to_string())?;
    }
    if clear_key {
        vault::delete_summary_key();
    } else if let Some(key) = key.filter(|value| !value.trim().is_empty()) {
        vault::set_summary_key(key.trim())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prepare_due_when_no_previous() {
        assert!(prepare_due("2026-12-07", None));
    }

    #[test]
    fn prepare_not_due_same_day() {
        assert!(!prepare_due("2026-12-07", Some("2026-12-07")));
    }

    #[test]
    fn prepare_due_next_day() {
        assert!(prepare_due("2026-12-08", Some("2026-12-07")));
    }
}
