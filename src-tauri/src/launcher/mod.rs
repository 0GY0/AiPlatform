use std::collections::HashSet;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, params};
use serde::Serialize;

use crate::quota;

const KEYWORDS: &[(&str, &[&str])] = &[
    ("qoder_cn", &["qoder"]),
    ("minimax_code", &["minimax"]),
    ("workbuddy", &["workbuddy", "work buddy"]),
    ("trae_cn", &["trae"]),
    ("doubao", &["豆包", "doubao"]),
    ("yuanbao", &["元宝", "yuanbao"]),
    ("tongyi", &["通义", "tongyi"]),
    ("wenxin", &["文心", "wenxin"]),
    ("jimeng", &["即梦", "jimeng"]),
    ("keling", &["可灵", "kling"]),
    ("jianying", &["剪映", "jianying", "capcut"]),
    ("midjourney", &["midjourney"]),
];

const SKIP_WORDS: &[&str] = &[
    "uninstall",
    "卸载",
    "readme",
    "help",
    "帮助",
    "文档",
    "更新",
    "update",
    "debug",
];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LauncherAppDto {
    pub id: i64,
    pub name: String,
    pub platform_id: Option<String>,
    pub path: String,
    pub kind: String,
    pub source: String,
    pub running: Option<bool>,
    pub last_launched_at: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    pub found: usize,
    pub added: usize,
}

pub fn match_platform(name: &str) -> Option<&'static str> {
    let lower = name.to_lowercase();
    KEYWORDS
        .iter()
        .find(|(_, words)| words.iter().any(|word| lower.contains(word)))
        .map(|(platform, _)| *platform)
}

fn platform_name(platform_id: &str) -> Option<&'static str> {
    quota::PLATFORMS
        .iter()
        .find(|seed| seed.id == platform_id)
        .map(|seed| seed.name)
}

struct Candidate {
    path: PathBuf,
    kind: &'static str,
}

fn walk(dir: &Path, depth: u8, exts: &[&str], out: &mut Vec<Candidate>) {
    if depth == 0 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(file_type) = entry.file_type() else {
            continue;
        };
        if file_type.is_dir() {
            walk(&path, depth - 1, exts, out);
            continue;
        }
        let Some(ext) = path.extension().and_then(|value| value.to_str()) else {
            continue;
        };
        let ext = ext.to_lowercase();
        if !exts.contains(&ext.as_str()) {
            continue;
        }
        let stem = path
            .file_stem()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_default();
        if stem.is_empty()
            || SKIP_WORDS
                .iter()
                .any(|word| stem.to_lowercase().contains(word))
        {
            continue;
        }
        out.push(Candidate {
            kind: if ext == "exe" { "exe" } else { "lnk" },
            path,
        });
    }
}

fn scan_candidates() -> Vec<Candidate> {
    let mut roots: Vec<(PathBuf, u8, &'static [&'static str])> = Vec::new();
    if let Some(appdata) = std::env::var_os("APPDATA") {
        roots.push((
            PathBuf::from(appdata).join("Microsoft/Windows/Start Menu/Programs"),
            4,
            &["lnk"],
        ));
    }
    if let Some(programdata) = std::env::var_os("PROGRAMDATA") {
        roots.push((
            PathBuf::from(programdata).join("Microsoft/Windows/Start Menu/Programs"),
            4,
            &["lnk"],
        ));
    }
    if let Some(home) = dirs::home_dir() {
        roots.push((home.join("Desktop"), 2, &["lnk"]));
    }
    if let Some(public) = std::env::var_os("PUBLIC") {
        roots.push((PathBuf::from(public).join("Desktop"), 2, &["lnk"]));
    }
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        roots.push((PathBuf::from(local).join("Programs"), 3, &["exe"]));
    }
    let mut out = Vec::new();
    for (dir, depth, exts) in roots {
        walk(&dir, depth, exts, &mut out);
    }
    out
}

pub fn scan(conn: &Connection) -> Result<ScanResult, String> {
    let candidates: Vec<(String, String, &'static str, PathBuf)> = scan_candidates()
        .into_iter()
        .filter_map(|candidate| {
            let stem = candidate
                .path
                .file_stem()
                .map(|value| value.to_string_lossy().to_string())?;
            let platform = match_platform(&stem)?;
            Some((
                platform_name(platform).unwrap_or(&stem).to_string(),
                platform.to_string(),
                candidate.kind,
                candidate.path,
            ))
        })
        .collect();
    upsert_scan(conn, &candidates)
}

fn upsert_scan(
    conn: &Connection,
    candidates: &[(String, String, &'static str, PathBuf)],
) -> Result<ScanResult, String> {
    let stamp = chrono::Utc::now().to_rfc3339();
    let mut found = 0usize;
    let mut added = 0usize;
    for (name, platform, kind, path) in candidates {
        found += 1;
        let path_text = path.display().to_string();
        let existed: bool = conn
            .query_row(
                "SELECT 1 FROM app_entry WHERE exe_path = ?1",
                [&path_text],
                |_| Ok(()),
            )
            .is_ok();
        if !existed {
            added += 1;
        }
        conn.execute(
            "INSERT INTO app_entry (platform_id, name, exe_path, detected_kind, source, last_seen_at)
             VALUES (?1, ?2, ?3, ?4, 'scan', ?5)
             ON CONFLICT(exe_path) DO UPDATE SET
               platform_id = CASE WHEN app_entry.source = 'manual' THEN app_entry.platform_id ELSE excluded.platform_id END,
               name = CASE WHEN app_entry.source = 'manual' THEN app_entry.name ELSE excluded.name END,
               detected_kind = excluded.detected_kind,
               last_seen_at = excluded.last_seen_at,
               source = CASE WHEN app_entry.source = 'manual' THEN 'manual' ELSE 'scan' END",
            params![platform, name, path_text, kind, stamp],
        )
        .map_err(|error| error.to_string())?;
    }
    conn.execute(
        "DELETE FROM app_entry WHERE source = 'scan' AND last_seen_at <> ?1",
        [&stamp],
    )
    .map_err(|error| error.to_string())?;
    Ok(ScanResult { found, added })
}

pub fn add(conn: &Connection, name: &str, path: &str) -> Result<i64, String> {
    let path = PathBuf::from(path.trim());
    if !path.is_file() {
        return Err("路径不存在或不是文件".to_string());
    }
    let kind = match path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_lowercase)
        .as_deref()
    {
        Some("exe") => "exe",
        Some("lnk") | Some("url") => "lnk",
        _ => return Err("仅支持 exe / lnk / url".to_string()),
    };
    let name = name.trim();
    let name = if name.is_empty() {
        path.file_stem()
            .map(|value| value.to_string_lossy().to_string())
            .unwrap_or_else(|| "未命名应用".to_string())
    } else {
        name.to_string()
    };
    let platform = match_platform(&name).unwrap_or("");
    conn.execute(
        "INSERT INTO app_entry (platform_id, name, exe_path, detected_kind, source, last_seen_at)
         VALUES (?1, ?2, ?3, ?4, 'manual', ?5)
         ON CONFLICT(exe_path) DO UPDATE SET
           name = excluded.name, platform_id = excluded.platform_id, source = 'manual'",
        params![
            if platform.is_empty() {
                None
            } else {
                Some(platform)
            },
            name,
            path.display().to_string(),
            kind,
            chrono::Utc::now().to_rfc3339()
        ],
    )
    .map_err(|error| error.to_string())?;
    Ok(conn.last_insert_rowid())
}

pub fn remove(conn: &Connection, id: i64) -> Result<(), String> {
    conn.execute("DELETE FROM app_entry WHERE id = ?1", [id])
        .map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(windows)]
fn running_exe_names() -> HashSet<String> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, PROCESSENTRY32W, Process32FirstW, Process32NextW,
        TH32CS_SNAPPROCESS,
    };

    let mut names = HashSet::new();
    unsafe {
        let Ok(snapshot) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return names;
        };
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        if Process32FirstW(snapshot, &mut entry).is_ok() {
            loop {
                let raw = String::from_utf16_lossy(&entry.szExeFile);
                let name = raw.trim_end_matches('\0').to_lowercase();
                if !name.is_empty() {
                    names.insert(name);
                }
                if Process32NextW(snapshot, &mut entry).is_err() {
                    break;
                }
            }
        }
        let _ = CloseHandle(snapshot);
    }
    names
}

#[cfg(not(windows))]
fn running_exe_names() -> HashSet<String> {
    HashSet::new()
}

pub fn list(conn: &Connection) -> Result<Vec<LauncherAppDto>, String> {
    let running = running_exe_names();
    let mut stmt = conn
        .prepare(
            "SELECT id, name, platform_id, exe_path, detected_kind, source, last_launched_at
             FROM app_entry ORDER BY source DESC, name ASC",
        )
        .map_err(|error| error.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(LauncherAppDto {
                id: row.get(0)?,
                name: row.get(1)?,
                platform_id: row.get(2)?,
                path: row.get(3)?,
                kind: row.get(4)?,
                source: row.get(5)?,
                running: None,
                last_launched_at: row.get(6)?,
            })
        })
        .map_err(|error| error.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|error| error.to_string())?;
    Ok(rows
        .into_iter()
        .map(|mut app| {
            app.running = if app.kind == "exe" {
                let file = Path::new(&app.path)
                    .file_name()
                    .map(|value| value.to_string_lossy().to_lowercase())
                    .unwrap_or_default();
                Some(running.contains(&file))
            } else {
                None
            };
            app
        })
        .collect())
}

pub fn launch(conn: &Connection, id: i64) -> Result<(), String> {
    let (path, args, kind): (String, String, String) = conn
        .query_row(
            "SELECT exe_path, launch_args, detected_kind FROM app_entry WHERE id = ?1",
            [id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .map_err(|_| "应用不存在，请重新扫描".to_string())?;
    let spawn = if kind == "exe" {
        std::process::Command::new(&path)
            .args(args.split_whitespace())
            .spawn()
    } else {
        std::process::Command::new("explorer").arg(&path).spawn()
    };
    spawn.map_err(|error| format!("启动失败：{error}"))?;
    conn.execute(
        "UPDATE app_entry SET last_launched_at = ?2 WHERE id = ?1",
        params![id, chrono::Utc::now().to_rfc3339()],
    )
    .map_err(|error| error.to_string())?;
    Ok(())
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

    #[test]
    fn keywords_map_to_known_platforms() {
        assert_eq!(match_platform("Qoder CN"), Some("qoder_cn"));
        assert_eq!(match_platform("TRAE CN"), Some("trae_cn"));
        assert_eq!(match_platform("豆包"), Some("doubao"));
        assert_eq!(match_platform("剪映专业版"), Some("jianying"));
        assert_eq!(match_platform("Visual Studio Code"), None);
    }

    #[test]
    fn manual_entries_survive_rescan_and_stale_scan_rows_drop() {
        let conn = conn();
        let manual_path = std::env::temp_dir().join("aiplatform-manual-test.exe");
        std::fs::write(&manual_path, b"stub").unwrap();
        add(&conn, "自定义工具", manual_path.to_str().unwrap()).unwrap();
        std::fs::remove_file(&manual_path).ok();
        conn.execute(
            "INSERT INTO app_entry (platform_id, name, exe_path, detected_kind, source, last_seen_at)
             VALUES ('trae_cn', 'TRAE CN', 'C:/Fake/trae.exe', 'exe', 'scan', '2020-01-01T00:00:00+00:00')",
            [],
        )
        .unwrap();
        let manual_name = std::env::temp_dir()
            .join("aiplatform-manual-test.exe")
            .display()
            .to_string();
        let result = upsert_scan(
            &conn,
            &[
                (
                    "Qoder CN".to_string(),
                    "qoder_cn".to_string(),
                    "exe",
                    PathBuf::from("C:/Fake/qoder.exe"),
                ),
                (
                    "Qoder CN".to_string(),
                    "qoder_cn".to_string(),
                    "exe",
                    PathBuf::from(&manual_name),
                ),
            ],
        )
        .unwrap();
        assert_eq!(result.found, 2);
        let names: Vec<String> = conn
            .prepare("SELECT name FROM app_entry ORDER BY name, source")
            .unwrap()
            .query_map([], |row| row.get(0))
            .unwrap()
            .flatten()
            .collect();
        assert_eq!(
            names,
            vec!["Qoder CN".to_string(), "自定义工具".to_string()]
        );
        let manual_source: String = conn
            .query_row(
                "SELECT source FROM app_entry WHERE exe_path = ?1",
                [&manual_name],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(manual_source, "manual");
        let stale: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM app_entry WHERE exe_path = 'C:/Fake/trae.exe'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(stale, 0);
    }

    #[test]
    fn add_rejects_missing_path_and_unsupported_extension() {
        let conn = conn();
        assert!(add(&conn, "x", "C:/不存在/x.exe").is_err());
        let txt = std::env::temp_dir().join("aiplatform-test.txt");
        std::fs::write(&txt, b"x").unwrap();
        assert!(add(&conn, "x", txt.to_str().unwrap()).is_err());
        std::fs::remove_file(&txt).ok();
    }
}
