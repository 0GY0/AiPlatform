use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_notification::NotificationExt;

use crate::db::{self, Db};
use crate::quota;
use crate::tray;

pub const SETTING_SYSTEM_NOTIFY: &str = "notify_system_enabled";

fn system_notify_enabled(conn: &rusqlite::Connection) -> bool {
    db::get_setting(conn, SETTING_SYSTEM_NOTIFY).as_deref() != Some("0")
}

pub fn push(app: &AppHandle, kind: &str, title: &str, body: &str) {
    let system = {
        let db = app.state::<Db>();
        db.0.lock()
            .map(|conn| system_notify_enabled(&conn))
            .unwrap_or(true)
    };
    if let Ok(conn) = app.state::<Db>().0.lock() {
        let _ = conn.execute(
            "INSERT INTO notification (kind, title, body, created_at) VALUES (?1, ?2, ?3, ?4)",
            rusqlite::params![kind, title, body, chrono::Utc::now().to_rfc3339()],
        );
    }
    if system {
        let _ = app.notification().builder().title(title).body(body).show();
    }
    let _ = app.emit("notifications-changed", ());
    tray::refresh_tooltip(app);
}

pub fn unread_count(app: &AppHandle) -> u32 {
    app.state::<Db>()
        .0
        .lock()
        .map(|conn| quota::notification_unread(&conn))
        .unwrap_or(0)
}
