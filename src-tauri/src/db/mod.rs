use rusqlite::Connection;
use std::sync::Mutex;
use tauri::{AppHandle, Manager};

pub struct Db(pub Mutex<Connection>);

const MIGRATIONS: &[&str] = &[
    r#"
CREATE TABLE news_edition (
  edition_date TEXT PRIMARY KEY,
  generated_at TEXT NOT NULL,
  summary_engine TEXT,
  item_count INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT NOT NULL
);

CREATE TABLE news_item (
  edition_date TEXT NOT NULL,
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  summary_source TEXT NOT NULL DEFAULT 'none',
  source TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'other',
  published_at TEXT,
  heat REAL NOT NULL DEFAULT 0,
  headline INTEGER NOT NULL DEFAULT 0,
  lang TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (edition_date, url)
);

CREATE INDEX idx_news_item_edition ON news_item (edition_date, heat DESC);

CREATE TABLE news_favorite (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  url TEXT NOT NULL UNIQUE,
  snapshot_json TEXT NOT NULL,
  saved_at TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  note TEXT NOT NULL DEFAULT ''
);

CREATE TABLE setting (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
"#,
    r#"
CREATE TABLE platform (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  group_code TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE account (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform_id TEXT NOT NULL REFERENCES platform(id),
  label TEXT NOT NULL,
  daily_claim INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

CREATE TABLE quota_snapshot (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES account(id),
  captured_at TEXT NOT NULL,
  amount REAL,
  unit TEXT NOT NULL DEFAULT '',
  expires_on TEXT,
  source_kind TEXT NOT NULL DEFAULT 'manual',
  note TEXT NOT NULL DEFAULT ''
);

CREATE TABLE quota_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL,
  ts TEXT NOT NULL,
  delta REAL NOT NULL,
  kind TEXT NOT NULL,
  ref_id TEXT,
  note TEXT NOT NULL DEFAULT ''
);

CREATE TABLE expiry_item (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  amount REAL,
  unit TEXT NOT NULL DEFAULT '',
  expires_on TEXT NOT NULL,
  remind_offsets TEXT NOT NULL DEFAULT '[7,3,1,0]',
  source TEXT NOT NULL DEFAULT 'manual',
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL
);

CREATE TABLE reminder (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  target_kind TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  offset_key TEXT NOT NULL,
  fire_date TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  UNIQUE(target_kind, target_id, offset_key, fire_date)
);

CREATE TABLE notification (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  read_at TEXT
);

CREATE TABLE claim_task (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL,
  campaign_id TEXT NOT NULL,
  claim_date TEXT NOT NULL,
  status TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
"#,
    r#"
ALTER TABLE platform ADD COLUMN adapter_kind TEXT NOT NULL DEFAULT 'monitor';
ALTER TABLE platform ADD COLUMN official_domain TEXT NOT NULL DEFAULT '';
ALTER TABLE platform ADD COLUMN activity_url TEXT NOT NULL DEFAULT '';

ALTER TABLE account ADD COLUMN consent_at TEXT;
ALTER TABLE account ADD COLUMN remote_user_id TEXT;
ALTER TABLE account ADD COLUMN auth_kind TEXT NOT NULL DEFAULT 'local';

ALTER TABLE claim_task ADD COLUMN attempt INTEGER NOT NULL DEFAULT 0;
ALTER TABLE claim_task ADD COLUMN next_retry_at TEXT;
ALTER TABLE claim_task ADD COLUMN error_code TEXT;
ALTER TABLE claim_task ADD COLUMN result_json TEXT;

CREATE TABLE adapter_state (
  platform_id TEXT PRIMARY KEY,
  health TEXT NOT NULL DEFAULT 'ok',
  last_ok_at TEXT,
  last_error_code TEXT,
  degraded_since TEXT
);
"#,
    r#"
CREATE TABLE app_entry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  platform_id TEXT,
  name TEXT NOT NULL,
  exe_path TEXT NOT NULL UNIQUE,
  launch_args TEXT NOT NULL DEFAULT '',
  detected_kind TEXT NOT NULL DEFAULT 'lnk',
  source TEXT NOT NULL DEFAULT 'scan',
  last_launched_at TEXT,
  last_seen_at TEXT NOT NULL
);
"#,
    r#"
ALTER TABLE news_item ADD COLUMN image TEXT;
ALTER TABLE news_item ADD COLUMN video TEXT;
"#,
];

pub fn init(app: &AppHandle) -> rusqlite::Result<Db> {
    let dir = app.path().app_data_dir().expect("app data dir");
    std::fs::create_dir_all(&dir).ok();
    let conn = Connection::open(dir.join("aiplatform.db"))?;
    conn.execute_batch("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;")?;
    migrate(&conn)?;
    Ok(Db(Mutex::new(conn)))
}

pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |row| row.get(0))?;
    for (index, sql) in MIGRATIONS.iter().enumerate() {
        let target = index as i64 + 1;
        if version < target {
            conn.execute_batch(sql)?;
            conn.pragma_update(None, "user_version", target)?;
        }
    }
    Ok(())
}

pub fn get_setting(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row("SELECT value FROM setting WHERE key = ?1", [key], |row| {
        row.get(0)
    })
    .ok()
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO setting (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        [key, value],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migrations_apply_once() {
        let conn = Connection::open_in_memory().unwrap();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();
        let version: i64 = conn
            .query_row("PRAGMA user_version", [], |row| row.get(0))
            .unwrap();
        assert_eq!(version, MIGRATIONS.len() as i64);
    }
}
