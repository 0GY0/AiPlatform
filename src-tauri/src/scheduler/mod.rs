use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Manager};

use crate::db::Db;
use crate::notify;
use crate::quota;

pub fn start(app: AppHandle) {
    thread::spawn(move || {
        loop {
            run_checks(&app);
            thread::sleep(Duration::from_secs(1800));
        }
    });
}

pub fn run_checks(app: &AppHandle) {
    let today = quota::today_local();
    let hits = {
        let db = app.state::<Db>();
        db.0.lock()
            .map(|conn| quota::fire_due_reminders(&conn, &today))
            .unwrap_or_default()
    };
    for hit in hits {
        notify::push(app, "reminder", &hit.title, &hit.body);
    }
    crate::tray::refresh_tooltip(app);
}
