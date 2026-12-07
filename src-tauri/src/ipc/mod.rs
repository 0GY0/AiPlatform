use serde::Serialize;
use std::sync::atomic::Ordering;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_autostart::ManagerExt;

use crate::db::{self, Db};
use crate::news::{self, store};
use crate::notify;
use crate::quota;
use crate::tray;
use crate::vault;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    name: String,
    version: String,
}

#[tauri::command]
pub fn get_app_info() -> AppInfo {
    AppInfo {
        name: "AiPlatform".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

#[tauri::command]
pub fn news_get_state(app: AppHandle) -> news::NewsStateDto {
    news::state(&app)
}

#[tauri::command]
pub fn news_apply_prepared(app: AppHandle) -> Result<news::NewsStateDto, String> {
    news::apply_prepared(&app)?;
    Ok(news::state(&app))
}

#[tauri::command]
pub fn news_refresh(app: AppHandle) -> Result<(), String> {
    news::force_refresh(&app)
}

#[tauri::command]
pub fn news_retry_prepare(app: AppHandle) -> Result<(), String> {
    news::retry_prepare(&app)
}

#[tauri::command]
pub fn news_settings_get(app: AppHandle) -> news::DataSettings {
    news::data_settings(&app)
}

#[tauri::command]
pub fn news_settings_set(app: AppHandle, data_base_url: String) -> Result<(), String> {
    news::set_data_base(&app, &data_base_url)
}

#[tauri::command]
pub fn summary_settings_get(app: AppHandle) -> news::SummarySettings {
    news::summary_settings(&app)
}

#[tauri::command]
pub fn summary_settings_set(
    app: AppHandle,
    base: String,
    model: String,
    cap: u32,
    key: Option<String>,
    clear_key: bool,
) -> Result<(), String> {
    news::set_summary_settings(&app, &base, &model, cap, key, clear_key)
}

#[tauri::command]
pub fn favorite_list(db: State<Db>) -> Result<Vec<store::FavoriteDto>, String> {
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    store::list_favorites(&conn)
}

#[tauri::command]
pub fn favorite_add(db: State<Db>, url: String) -> Result<i64, String> {
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    store::add_favorite(&conn, &url)
}

#[tauri::command]
pub fn favorite_remove(db: State<Db>, id: i64) -> Result<(), String> {
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    store::remove_favorite(&conn, id)
}

#[tauri::command]
pub fn favorite_update(
    db: State<Db>,
    id: i64,
    tags: Vec<String>,
    note: String,
) -> Result<(), String> {
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    store::update_favorite(&conn, id, &tags, &note)
}

#[tauri::command]
pub fn quota_overview(app: AppHandle) -> Result<quota::OverviewDto, String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    quota::overview(&conn).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn account_add(
    app: AppHandle,
    platform_id: String,
    label: String,
    daily_claim: bool,
) -> Result<i64, String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    quota::account_add(&conn, &platform_id, &label, daily_claim)
}

#[tauri::command]
pub fn account_update(
    app: AppHandle,
    id: i64,
    label: String,
    daily_claim: bool,
    enabled: bool,
) -> Result<(), String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    quota::account_update(&conn, id, &label, daily_claim, enabled)
}

#[tauri::command]
pub fn account_delete(app: AppHandle, id: i64) -> Result<(), String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    quota::account_delete(&conn, id)?;
    drop(conn);
    tray::refresh_tooltip(&app);
    Ok(())
}

#[tauri::command]
pub fn snapshot_add(
    app: AppHandle,
    account_id: i64,
    amount: Option<f64>,
    unit: String,
    expires_on: Option<String>,
    note: String,
) -> Result<(), String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    quota::snapshot_add(
        &conn,
        account_id,
        amount,
        &unit,
        expires_on.as_deref(),
        &note,
    )
}

#[tauri::command]
pub fn claim_toggle(app: AppHandle, account_id: i64, done: bool) -> Result<(), String> {
    {
        let db = app.state::<Db>();
        let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
        quota::claim_toggle(&conn, account_id, done)?;
    }
    tray::refresh_tooltip(&app);
    Ok(())
}

#[tauri::command]
pub fn expiry_list(app: AppHandle) -> Result<Vec<quota::ExpiryDto>, String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    quota::expiry_list(&conn)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn expiry_add(
    app: AppHandle,
    kind: String,
    title: String,
    amount: Option<f64>,
    unit: String,
    expires_on: String,
    remind_offsets: Vec<i64>,
    account_id: Option<i64>,
) -> Result<i64, String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    quota::expiry_add(
        &conn,
        &kind,
        &title,
        amount,
        &unit,
        &expires_on,
        &remind_offsets,
        account_id,
    )
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub fn expiry_update(
    app: AppHandle,
    id: i64,
    kind: String,
    title: String,
    amount: Option<f64>,
    unit: String,
    expires_on: String,
    remind_offsets: Vec<i64>,
) -> Result<(), String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    quota::expiry_update(
        &conn,
        id,
        &kind,
        &title,
        amount,
        &unit,
        &expires_on,
        &remind_offsets,
    )
}

#[tauri::command]
pub fn expiry_delete(app: AppHandle, id: i64) -> Result<(), String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    quota::expiry_delete(&conn, id)
}

#[tauri::command]
pub fn notification_list(app: AppHandle) -> Result<Vec<quota::NotificationDto>, String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    quota::notification_list(&conn)
}

#[tauri::command]
pub fn notification_mark_read(app: AppHandle, id: Option<i64>) -> Result<(), String> {
    {
        let db = app.state::<Db>();
        let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
        quota::notification_mark_read(&conn, id)?;
    }
    tray::refresh_tooltip(&app);
    Ok(())
}

#[tauri::command]
pub fn notifications_unread(app: AppHandle) -> u32 {
    notify::unread_count(&app)
}

#[tauri::command]
pub fn platform_toggle(app: AppHandle, id: String, enabled: bool) -> Result<(), String> {
    {
        let db = app.state::<Db>();
        let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
        quota::platform_set_enabled(&conn, &id, enabled)?;
    }
    tray::refresh_tooltip(&app);
    Ok(())
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaSettings {
    system_notify: bool,
    autostart: bool,
    auto_claim: bool,
}

#[tauri::command]
pub fn quota_settings_get(app: AppHandle) -> QuotaSettings {
    let (system_notify, auto_claim) = {
        let db = app.state::<Db>();
        db.0.lock()
            .map(|conn| {
                (
                    db::get_setting(&conn, notify::SETTING_SYSTEM_NOTIFY).as_deref() != Some("0"),
                    db::get_setting(&conn, crate::claims::SETTING_AUTO_CLAIM).as_deref()
                        == Some("1"),
                )
            })
            .unwrap_or((true, false))
    };
    QuotaSettings {
        system_notify,
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
        auto_claim,
    }
}

#[tauri::command]
pub fn quota_settings_set_auto_claim(app: AppHandle, enabled: bool) -> Result<(), String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    db::set_setting(
        &conn,
        crate::claims::SETTING_AUTO_CLAIM,
        if enabled { "1" } else { "0" },
    )
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn adapter_probe(
    app: AppHandle,
    platform_id: String,
) -> Result<crate::claims::ProbeDto, String> {
    Ok(crate::claims::probe(&app, &platform_id).await)
}

#[tauri::command]
pub fn account_consent(
    app: AppHandle,
    account_id: i64,
    remote_user_id: String,
) -> Result<(), String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    crate::claims::consent(&conn, account_id, &remote_user_id)
}

#[tauri::command]
pub fn account_revoke(app: AppHandle, account_id: i64) -> Result<(), String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    crate::claims::revoke(&conn, account_id)
}

#[tauri::command]
pub async fn account_campaigns(
    app: AppHandle,
    account_id: i64,
) -> Result<Vec<crate::adapters::Campaign>, crate::adapters::AdapterError> {
    crate::claims::campaigns(&app, account_id).await
}

#[tauri::command]
pub async fn refresh_balance(
    app: AppHandle,
    account_id: i64,
) -> Result<crate::adapters::BalanceReport, crate::adapters::AdapterError> {
    crate::claims::balance(&app, account_id).await
}

#[tauri::command]
pub async fn claim_now(
    app: AppHandle,
    account_id: i64,
    dry_run: bool,
) -> Result<crate::claims::ClaimRunDto, String> {
    Ok(crate::claims::claim_account(&app, account_id, dry_run).await)
}

#[tauri::command]
pub async fn claim_all(
    app: AppHandle,
    dry_run: bool,
) -> Result<Vec<crate::claims::ClaimRunDto>, String> {
    Ok(crate::claims::claim_all(&app, dry_run).await)
}

#[tauri::command]
pub fn launcher_scan(app: AppHandle) -> Result<crate::launcher::ScanResult, String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    crate::launcher::scan(&conn)
}

#[tauri::command]
pub fn launcher_list(app: AppHandle) -> Result<Vec<crate::launcher::LauncherAppDto>, String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    crate::launcher::list(&conn)
}

#[tauri::command]
pub fn launcher_add(app: AppHandle, name: String, path: String) -> Result<i64, String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    crate::launcher::add(&conn, &name, &path)
}

#[tauri::command]
pub fn launcher_remove(app: AppHandle, id: i64) -> Result<(), String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    crate::launcher::remove(&conn, id)
}

#[tauri::command]
pub fn launcher_launch(app: AppHandle, id: i64) -> Result<(), String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    crate::launcher::launch(&conn, id)
}

#[tauri::command]
pub fn hotkey_get(app: AppHandle) -> crate::hotkey::HotkeyStatus {
    crate::hotkey::status(&app)
}

#[tauri::command]
pub fn hotkey_set(
    app: AppHandle,
    accelerator: String,
    enabled: bool,
) -> Result<crate::hotkey::HotkeyStatus, String> {
    crate::hotkey::apply(&app, &accelerator, enabled)
}

#[tauri::command]
pub fn clipboard_peek(app: AppHandle) -> Result<String, String> {
    use tauri_plugin_clipboard_manager::ClipboardExt;
    app.clipboard()
        .read_text()
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn clipboard_hide(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(crate::hotkey::CLIPBOARD_WINDOW) {
        window.hide().map_err(|error| error.to_string())?;
    }
    Ok(())
}

const SETTING_UPDATE_ENDPOINT: &str = "update_endpoint";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    configured: bool,
    available: bool,
    current_version: String,
    version: Option<String>,
    notes: Option<String>,
    error: Option<String>,
}

fn update_endpoint(app: &AppHandle) -> Option<String> {
    let db = app.state::<Db>();
    db.0.lock()
        .ok()
        .and_then(|conn| db::get_setting(&conn, SETTING_UPDATE_ENDPOINT))
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
}

#[tauri::command]
pub fn update_settings_get(app: AppHandle) -> String {
    update_endpoint(&app).unwrap_or_default()
}

#[tauri::command]
pub fn update_settings_set(app: AppHandle, endpoint: String) -> Result<(), String> {
    let endpoint = endpoint.trim();
    if !endpoint.is_empty() && !endpoint.starts_with("https://") && !endpoint.starts_with("http://")
    {
        return Err("更新源地址必须以 https:// 或 http:// 开头".to_string());
    }
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    db::set_setting(&conn, SETTING_UPDATE_ENDPOINT, endpoint).map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> UpdateStatus {
    use tauri_plugin_updater::UpdaterExt;

    let mut status = UpdateStatus {
        configured: false,
        available: false,
        current_version: env!("CARGO_PKG_VERSION").to_string(),
        version: None,
        notes: None,
        error: None,
    };
    let Some(endpoint) = update_endpoint(&app) else {
        return status;
    };
    let Ok(url) = reqwest::Url::parse(&endpoint) else {
        status.error = Some("更新源地址无效".to_string());
        return status;
    };
    status.configured = true;
    let updater = match app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|error| error.to_string())
        .and_then(|builder| builder.build().map_err(|error| error.to_string()))
    {
        Ok(updater) => updater,
        Err(error) => {
            status.error = Some(error);
            return status;
        }
    };
    match updater.check().await {
        Ok(Some(update)) => {
            status.available = true;
            status.version = Some(update.version.clone());
            status.notes = update.body.clone();
        }
        Ok(None) => {}
        Err(error) => status.error = Some(error.to_string()),
    }
    status
}

#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<String, String> {
    use tauri_plugin_updater::UpdaterExt;

    let endpoint = update_endpoint(&app).ok_or_else(|| "未配置更新源".to_string())?;
    let url = reqwest::Url::parse(&endpoint).map_err(|_| "更新源地址无效".to_string())?;
    let updater = app
        .updater_builder()
        .endpoints(vec![url])
        .map_err(|error| error.to_string())?
        .build()
        .map_err(|error| error.to_string())?;
    let Some(update) = updater.check().await.map_err(|error| error.to_string())? else {
        return Err("已是最新版本".to_string());
    };
    let version = update.version.clone();
    update
        .download_and_install(|_, _| {}, || {})
        .await
        .map_err(|error| error.to_string())?;
    Ok(format!("已安装 {version}，应用即将重启"))
}

#[tauri::command]
pub fn quota_settings_set_system_notify(app: AppHandle, enabled: bool) -> Result<(), String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    db::set_setting(
        &conn,
        notify::SETTING_SYSTEM_NOTIFY,
        if enabled { "1" } else { "0" },
    )
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn quota_settings_set_autostart(app: AppHandle, enabled: bool) -> Result<(), String> {
    let manager = app.autolaunch();
    let result = if enabled {
        manager.enable()
    } else {
        manager.disable()
    };
    result.map_err(|error| error.to_string())
}

#[tauri::command]
pub fn data_export(app: AppHandle) -> Result<String, String> {
    let value = {
        let db = app.state::<Db>();
        let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
        quota::export_json(&conn)
    };
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("exports");
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let path = dir.join(format!(
        "aiplatform-export-{}.json",
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    ));
    std::fs::write(
        &path,
        serde_json::to_string_pretty(&value).map_err(|error| error.to_string())?,
    )
    .map_err(|error| error.to_string())?;
    Ok(path.display().to_string())
}

#[tauri::command]
pub fn data_clear(app: AppHandle) -> Result<(), String> {
    {
        let db = app.state::<Db>();
        let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
        quota::clear_user_data(&conn)?;
    }
    vault::delete_summary_key();
    if let Ok(mut display) = app.state::<news::NewsRuntime>().display_date.lock() {
        *display = None;
    }
    app.state::<news::NewsRuntime>()
        .running
        .store(false, Ordering::SeqCst);
    tray::refresh_tooltip(&app);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_info_reports_product_name_and_version() {
        let info = get_app_info();
        assert_eq!(info.name, "AiPlatform");
        assert_eq!(info.version, env!("CARGO_PKG_VERSION"));
    }
}
