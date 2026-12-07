use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Manager};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

use crate::db::{self, Db};

pub const SETTING_ACCELERATOR: &str = "hotkey_accelerator";
pub const SETTING_ENABLED: &str = "hotkey_enabled";
// Ctrl+Shift+Space 在中文 Windows 上常被输入法占用，默认改用组合更少冲突的一档
pub const DEFAULT_ACCELERATOR: &str = "Ctrl+Alt+Space";
pub const CLIPBOARD_WINDOW: &str = "clipboard";

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyStatus {
    pub accelerator: String,
    pub enabled: bool,
    pub registered: bool,
    pub error: Option<String>,
}

#[derive(Default)]
pub struct HotkeyRuntime(Mutex<Option<HotkeyStatus>>);

fn read_config(app: &AppHandle) -> (String, bool) {
    let db = app.state::<Db>();
    db.0.lock()
        .map(|conn| {
            let accelerator = db::get_setting(&conn, SETTING_ACCELERATOR)
                .filter(|value| !value.trim().is_empty())
                .unwrap_or_else(|| DEFAULT_ACCELERATOR.to_string());
            let enabled = db::get_setting(&conn, SETTING_ENABLED).as_deref() != Some("0");
            (accelerator, enabled)
        })
        .unwrap_or_else(|_| (DEFAULT_ACCELERATOR.to_string(), true))
}

fn store_status(app: &AppHandle, status: &HotkeyStatus) {
    if let Some(runtime) = app.try_state::<HotkeyRuntime>()
        && let Ok(mut guard) = runtime.0.lock()
    {
        *guard = Some(status.clone());
    }
}

fn register_shortcut(app: &AppHandle, accelerator: &str) -> Result<(), String> {
    let shortcut: Shortcut = accelerator
        .trim()
        .parse()
        .map_err(|_| "热键格式无效，例如 Ctrl+Shift+Space".to_string())?;
    let _ = app.global_shortcut().unregister_all();
    app.global_shortcut()
        .register(shortcut)
        .map_err(|error| format!("热键注册失败（可能被占用）：{error}"))
}

pub fn apply(app: &AppHandle, accelerator: &str, enabled: bool) -> Result<HotkeyStatus, String> {
    let previous = app.try_state::<HotkeyRuntime>().and_then(|runtime| {
        runtime
            .0
            .lock()
            .ok()
            .and_then(|guard| guard.clone())
            .filter(|status| status.enabled && status.registered)
    });
    let mut status = HotkeyStatus {
        accelerator: accelerator.trim().to_string(),
        enabled,
        registered: false,
        error: None,
    };
    if enabled {
        if let Err(error) = register_shortcut(app, &status.accelerator) {
            let mut message = error;
            if let Some(previous) = previous
                && register_shortcut(app, &previous.accelerator).is_ok()
            {
                message = format!("{message}；已保留原热键 {}", previous.accelerator);
            }
            status.error = Some(message.clone());
            store_status(app, &status);
            return Err(message);
        }
        status.registered = true;
    } else {
        let _ = app.global_shortcut().unregister_all();
    }
    {
        let db = app.state::<Db>();
        let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
        db::set_setting(&conn, SETTING_ACCELERATOR, &status.accelerator)
            .map_err(|error| error.to_string())?;
        db::set_setting(&conn, SETTING_ENABLED, if enabled { "1" } else { "0" })
            .map_err(|error| error.to_string())?;
    }
    store_status(app, &status);
    Ok(status)
}

pub fn register(app: &AppHandle) -> HotkeyStatus {
    let (accelerator, enabled) = read_config(app);
    match apply(app, &accelerator, enabled) {
        Ok(status) => status,
        Err(error) => {
            let status = HotkeyStatus {
                accelerator,
                enabled,
                registered: false,
                error: Some(error),
            };
            store_status(app, &status);
            status
        }
    }
}

pub fn status(app: &AppHandle) -> HotkeyStatus {
    if let Some(runtime) = app.try_state::<HotkeyRuntime>()
        && let Ok(guard) = runtime.0.lock()
        && let Some(status) = guard.as_ref()
    {
        return status.clone();
    }
    let (accelerator, enabled) = read_config(app);
    HotkeyStatus {
        accelerator,
        enabled,
        registered: false,
        error: None,
    }
}

pub fn on_pressed(app: &AppHandle) {
    toggle_clipboard(app);
}

#[cfg(windows)]
fn cursor_position() -> Option<(i32, i32)> {
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::WindowsAndMessaging::GetCursorPos;

    let mut point = POINT::default();
    unsafe { GetCursorPos(&mut point).ok()? };
    Some((point.x, point.y))
}

#[cfg(not(windows))]
fn cursor_position() -> Option<(i32, i32)> {
    None
}

pub fn toggle_clipboard(app: &AppHandle) {
    let Some(window) = app.get_webview_window(CLIPBOARD_WINDOW) else {
        return;
    };
    if window.is_visible().unwrap_or(false) {
        let _ = window.hide();
        return;
    }
    if let Some((x, y)) = cursor_position() {
        let size = window
            .outer_size()
            .unwrap_or(tauri::PhysicalSize::new(460, 360));
        let (mut x, mut y) = (x + 16, y + 16);
        if let Ok(Some(monitor)) = window.current_monitor() {
            let origin = monitor.position();
            let bounds = monitor.size();
            let max_x = origin.x + bounds.width as i32 - size.width as i32 - 8;
            let max_y = origin.y + bounds.height as i32 - size.height as i32 - 8;
            x = x.clamp(origin.x + 8, max_x.max(origin.x + 8));
            y = y.clamp(origin.y + 8, max_y.max(origin.y + 8));
        }
        let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    }
    let _ = window.show();
    let _ = window.set_focus();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_accelerator_parses() {
        let parsed: Shortcut = DEFAULT_ACCELERATOR.parse().unwrap();
        assert!(
            parsed
                .mods
                .contains(tauri_plugin_global_shortcut::Modifiers::CONTROL)
        );
        assert!(
            parsed
                .mods
                .contains(tauri_plugin_global_shortcut::Modifiers::ALT)
        );
        assert_eq!(parsed.key, tauri_plugin_global_shortcut::Code::Space);
    }

    #[test]
    fn garbage_accelerator_is_rejected() {
        assert!("NotAKey+Space".parse::<Shortcut>().is_err());
        assert!("Ctrl+".parse::<Shortcut>().is_err());
    }
}
