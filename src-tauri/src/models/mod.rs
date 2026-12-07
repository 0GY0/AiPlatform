use serde_json::{Map, Value, json};
use tauri::{AppHandle, Manager};

use crate::db::{self, Db};
use crate::news::{NewsRuntime, SETTING_MODELS_CACHE, SETTING_MODELS_CACHE_AT, data_base};

const SETTING_MODEL_PREFS: &str = "model_prefs";
const MAX_CORRECTION_BYTES: usize = 64 * 1024;

async fn fetch(client: &reqwest::Client, url: &str) -> Result<Value, String> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    response
        .json::<Value>()
        .await
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub async fn models_get(app: AppHandle) -> Result<Value, String> {
    let (base, cached) = {
        let db = app.state::<Db>();
        let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
        (
            data_base(&conn),
            db::get_setting(&conn, SETTING_MODELS_CACHE),
        )
    };
    if base.trim().is_empty() {
        return Err("未配置数据源地址".to_string());
    }
    let client = app.state::<NewsRuntime>().client.clone();
    let url = format!("{}/models/latest.json", base.trim_end_matches('/'));
    match fetch(&client, &url).await {
        Ok(payload) => {
            let db = app.state::<Db>();
            if let Ok(conn) = db.0.lock() {
                let _ = db::set_setting(&conn, SETTING_MODELS_CACHE, &payload.to_string());
                let _ = db::set_setting(
                    &conn,
                    SETTING_MODELS_CACHE_AT,
                    &chrono::Utc::now().to_rfc3339(),
                );
            }
            Ok(json!({ "payload": payload, "cached": false }))
        }
        Err(error) => {
            let cached_at = {
                let db = app.state::<Db>();
                db.0.lock()
                    .ok()
                    .and_then(|conn| db::get_setting(&conn, SETTING_MODELS_CACHE_AT))
            };
            match cached.and_then(|text| serde_json::from_str::<Value>(&text).ok()) {
                Some(payload) => Ok(json!({
                    "payload": payload,
                    "cached": true,
                    "cachedAt": cached_at,
                    "error": error,
                })),
                None => Err(format!("评测数据不可用：{error}")),
            }
        }
    }
}

#[tauri::command]
pub fn models_cached(app: AppHandle) -> Result<Option<Value>, String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    let cached_at = db::get_setting(&conn, SETTING_MODELS_CACHE_AT);
    Ok(db::get_setting(&conn, SETTING_MODELS_CACHE)
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .map(|payload| json!({ "payload": payload, "cachedAt": cached_at })))
}

#[tauri::command]
pub fn models_prefs_get(app: AppHandle) -> Result<Value, String> {
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    Ok(db::get_setting(&conn, SETTING_MODEL_PREFS)
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .unwrap_or_else(|| json!({ "scene": "coding", "weights": null, "compare": [] })))
}

#[tauri::command]
pub fn models_prefs_set(app: AppHandle, prefs: Value) -> Result<(), String> {
    let object = prefs
        .as_object()
        .ok_or_else(|| "偏好参数无效".to_string())?;
    let scene = object
        .get("scene")
        .and_then(Value::as_str)
        .unwrap_or("coding");
    let mut cleaned = Map::new();
    cleaned.insert(
        "scene".into(),
        Value::String(scene.chars().take(32).collect()),
    );
    let weights = object.get("weights").and_then(Value::as_object).map(|map| {
        let mut out = Map::new();
        for (key, value) in map.iter().take(16) {
            if let Some(number) = value.as_f64()
                && number > 0.0
                && number <= 100.0
            {
                out.insert(key.chars().take(32).collect(), json!(number));
            }
        }
        Value::Object(out)
    });
    cleaned.insert(
        "weights".into(),
        match weights {
            Some(map) if !map.as_object().is_some_and(|m| m.is_empty()) => map,
            _ => Value::Null,
        },
    );
    let compare: Vec<String> = object
        .get("compare")
        .and_then(Value::as_array)
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .take(3)
                .map(|id| id.chars().take(128).collect())
                .collect()
        })
        .unwrap_or_default();
    cleaned.insert("compare".into(), json!(compare));
    let text = serde_json::to_string(&Value::Object(cleaned)).map_err(|e| e.to_string())?;
    let db = app.state::<Db>();
    let conn = db.0.lock().map_err(|_| "数据库不可用".to_string())?;
    db::set_setting(&conn, SETTING_MODEL_PREFS, &text).map_err(|error| error.to_string())
}

#[tauri::command]
pub fn models_correction_export(app: AppHandle, snapshot: Value) -> Result<String, String> {
    if !snapshot.is_object() {
        return Err("纠错内容无效".to_string());
    }
    let body = serde_json::to_string_pretty(&json!({
        "kind": "aiplatform-model-correction",
        "submitted_at": chrono::Utc::now().to_rfc3339(),
        "app_version": env!("CARGO_PKG_VERSION"),
        "snapshot": snapshot,
    }))
    .map_err(|error| error.to_string())?;
    if body.len() > MAX_CORRECTION_BYTES {
        return Err("纠错内容过大".to_string());
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|error| error.to_string())?
        .join("exports");
    std::fs::create_dir_all(&dir).map_err(|error| error.to_string())?;
    let path = dir.join(format!(
        "model-correction-{}.json",
        chrono::Local::now().format("%Y%m%d-%H%M%S")
    ));
    std::fs::write(&path, body).map_err(|error| error.to_string())?;
    Ok(path.display().to_string())
}
