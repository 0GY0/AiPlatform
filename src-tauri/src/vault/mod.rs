use keyring::Entry;

const SERVICE: &str = "com.aiplatform.app";
const SUMMARY_KEY: &str = "summary_api_key";

fn entry() -> Option<Entry> {
    Entry::new(SERVICE, SUMMARY_KEY).ok()
}

pub fn set_summary_key(value: &str) -> Result<(), String> {
    let entry = entry().ok_or_else(|| "系统钥匙串不可用".to_string())?;
    entry
        .set_password(value)
        .map_err(|_| "写入系统钥匙串失败".to_string())
}

pub fn get_summary_key() -> Option<String> {
    entry()?.get_password().ok()
}

pub fn delete_summary_key() {
    if let Some(entry) = entry() {
        let _ = entry.delete_credential();
    }
}

pub fn has_summary_key() -> bool {
    get_summary_key().is_some()
}
