mod adapters;
mod agent_bridge;
mod claims;
mod db;
mod hotkey;
mod ipc;
mod launcher;
mod models;
mod news;
mod notify;
mod quota;
mod scheduler;
mod tray;
mod vault;

use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            tray::show_main(app);
        }))
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == tauri_plugin_global_shortcut::ShortcutState::Pressed {
                        hotkey::on_pressed(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            tray::init(app)?;
            let db = db::init(app.handle())?;
            app.manage(db);
            app.manage(news::NewsRuntime::default());
            app.manage(hotkey::HotkeyRuntime::default());
            if let Ok(conn) = app.state::<db::Db>().0.lock() {
                quota::seed_platforms(&conn);
            }
            news::startup(app.handle().clone());
            scheduler::start(app.handle().clone());
            claims::start(app.handle().clone());
            hotkey::register(app.handle());
            tray::refresh_tooltip(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })
        .invoke_handler(tauri::generate_handler![
            ipc::get_app_info,
            ipc::news_get_state,
            ipc::news_apply_prepared,
            ipc::news_refresh,
            ipc::news_retry_prepare,
            ipc::news_settings_get,
            ipc::news_settings_set,
            ipc::summary_settings_get,
            ipc::summary_settings_set,
            ipc::favorite_list,
            ipc::favorite_add,
            ipc::favorite_remove,
            ipc::favorite_update,
            ipc::quota_overview,
            ipc::account_add,
            ipc::account_update,
            ipc::account_delete,
            ipc::snapshot_add,
            ipc::claim_toggle,
            ipc::expiry_list,
            ipc::expiry_add,
            ipc::expiry_update,
            ipc::expiry_delete,
            ipc::notification_list,
            ipc::notification_mark_read,
            ipc::notifications_unread,
            ipc::platform_toggle,
            ipc::quota_settings_get,
            ipc::quota_settings_set_system_notify,
            ipc::quota_settings_set_autostart,
            ipc::quota_settings_set_auto_claim,
            ipc::adapter_probe,
            ipc::account_consent,
            ipc::account_revoke,
            ipc::account_campaigns,
            ipc::refresh_balance,
            ipc::claim_now,
            ipc::claim_all,
            ipc::launcher_scan,
            ipc::launcher_list,
            ipc::launcher_add,
            ipc::launcher_remove,
            ipc::launcher_launch,
            ipc::hotkey_get,
            ipc::hotkey_set,
            ipc::clipboard_peek,
            ipc::clipboard_hide,
            ipc::update_settings_get,
            ipc::update_settings_set,
            ipc::update_check,
            ipc::update_install,
            ipc::data_export,
            ipc::data_clear,
            models::models_get,
            models::models_cached,
            models::models_prefs_get,
            models::models_prefs_set,
            models::models_correction_export
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
