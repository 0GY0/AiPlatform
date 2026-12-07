pub mod minimax_code;
pub mod qoder_cn;

use async_trait::async_trait;
use serde::Serialize;
use serde_json::Value;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdapterMeta {
    pub platform_id: &'static str,
    pub name: &'static str,
    pub capabilities: &'static str,
    pub official_domain: &'static str,
    pub activity_url: &'static str,
}

#[derive(Clone)]
pub struct LoginState {
    pub access_token: String,
    pub user_id: Option<String>,
    pub device_id: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub label: String,
    pub user_id: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BalancePack {
    pub id: String,
    pub name: String,
    pub unit: String,
    pub remaining: Option<f64>,
    pub expires_at: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BalanceReport {
    pub packs: Vec<BalancePack>,
    pub total: Option<f64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Campaign {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub status: String,
    pub amount: Option<f64>,
    pub action_url: Option<String>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimOutcome {
    pub campaign_id: String,
    pub status: String,
    pub amount: Option<f64>,
    pub message: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AdapterError {
    pub code: String,
    pub message: String,
    pub retryable: bool,
}

impl AdapterError {
    pub fn new(code: &str, message: impl Into<String>, retryable: bool) -> Self {
        Self {
            code: code.to_string(),
            message: message.into(),
            retryable,
        }
    }

    pub fn auth_missing(message: impl Into<String>) -> Self {
        Self::new("AUTH_MISSING", message, false)
    }

    pub fn auth_expired(message: impl Into<String>) -> Self {
        Self::new("AUTH_EXPIRED", message, false)
    }

    pub fn network(message: impl Into<String>) -> Self {
        Self::new("NETWORK", message, true)
    }

    pub fn parse(message: impl Into<String>) -> Self {
        Self::new("PARSE", message, false)
    }
}

#[async_trait]
pub trait PlatformAdapter: Send + Sync {
    fn meta(&self) -> AdapterMeta;
    async fn discover_login(&self) -> Result<LoginState, AdapterError>;
    async fn verify_login(&self, login: &LoginState) -> Result<Identity, AdapterError>;
    async fn fetch_balance(&self, login: &LoginState) -> Result<BalanceReport, AdapterError>;
    async fn list_campaigns(&self, login: &LoginState) -> Result<Vec<Campaign>, AdapterError>;
    async fn claim(
        &self,
        login: &LoginState,
        campaign: &Campaign,
    ) -> Result<ClaimOutcome, AdapterError>;
}

pub fn find(platform_id: &str) -> Option<Box<dyn PlatformAdapter>> {
    let adapters: Vec<Box<dyn PlatformAdapter>> = vec![
        Box::new(qoder_cn::QoderCn),
        Box::new(minimax_code::MiniMaxCode),
    ];
    adapters
        .into_iter()
        .find(|adapter| adapter.meta().platform_id == platform_id)
}

pub fn data(value: &Value) -> &Value {
    value.get("data").unwrap_or(value)
}

pub fn text(value: &Value, keys: &[&str]) -> Option<String> {
    keys.iter()
        .find_map(|key| value.get(*key).and_then(Value::as_str))
        .map(str::to_string)
        .filter(|value| !value.is_empty())
}

pub fn num(value: &Value, keys: &[&str]) -> Option<f64> {
    keys.iter()
        .find_map(|key| value.get(*key).and_then(Value::as_f64))
        .filter(|value| value.is_finite())
}

pub fn epoch(value: Option<&Value>) -> Option<String> {
    let raw = value?.as_i64()?;
    let seconds = if raw > 1_000_000_000_000 {
        raw / 1000
    } else {
        raw
    };
    chrono::DateTime::from_timestamp(seconds, 0).map(|time| time.to_rfc3339())
}

pub fn ensure_allowed(url: &str, domain: &str) -> Result<(), AdapterError> {
    let parsed = reqwest::Url::parse(url)
        .map_err(|_| AdapterError::new("DOMAIN_BLOCKED", "请求地址无效", false))?;
    let host = parsed.host_str().unwrap_or_default();
    let allowed = host == domain || host.ends_with(&format!(".{domain}"));
    if parsed.scheme() != "https" || !allowed {
        return Err(AdapterError::new(
            "DOMAIN_BLOCKED",
            "请求越出平台官方域名白名单",
            false,
        ));
    }
    Ok(())
}

pub fn client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .expect("http client")
}

pub fn home_dir() -> Option<std::path::PathBuf> {
    dirs::home_dir()
}

#[cfg(windows)]
pub fn dpapi_unprotect(blob: &[u8]) -> Result<Vec<u8>, String> {
    use windows::Win32::Foundation::{HLOCAL, LocalFree};
    use windows::Win32::Security::Cryptography::{CRYPT_INTEGER_BLOB, CryptUnprotectData};

    let input = CRYPT_INTEGER_BLOB {
        cbData: blob.len() as u32,
        pbData: blob.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB::default();
    unsafe {
        CryptUnprotectData(&input, None, None, None, None, 0x01, &mut output)
            .map_err(|_| "DPAPI 解密失败（需同一 Windows 用户且客户端已登录）".to_string())?;
        let bytes = std::slice::from_raw_parts(output.pbData, output.cbData as usize).to_vec();
        let _ = LocalFree(Some(HLOCAL(output.pbData as *mut core::ffi::c_void)));
        Ok(bytes)
    }
}

#[cfg(not(windows))]
pub fn dpapi_unprotect(_blob: &[u8]) -> Result<Vec<u8>, String> {
    Err("本地登录态解密目前仅支持 Windows".to_string())
}

pub fn aes_gcm_decrypt(key: &[u8], nonce: &[u8], ciphertext: &[u8]) -> Result<Vec<u8>, String> {
    use aes_gcm::aead::Aead;
    use aes_gcm::{Aes256Gcm, KeyInit};

    let cipher = Aes256Gcm::new_from_slice(key).map_err(|_| "AES 密钥长度无效".to_string())?;
    let nonce = aes_gcm::Nonce::try_from(nonce).map_err(|_| "nonce 长度无效".to_string())?;
    cipher
        .decrypt(&nonce, ciphertext)
        .map_err(|_| "登录态解密失败（文件可能正被客户端改写）".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn domain_whitelist_blocks_foreign_hosts() {
        assert!(ensure_allowed("https://openapi.qoder.com.cn/x", "qoder.com.cn").is_ok());
        assert!(ensure_allowed("https://qoder.com.cn/x", "qoder.com.cn").is_ok());
        assert!(ensure_allowed("https://evil.com/x", "qoder.com.cn").is_err());
        assert!(ensure_allowed("https://qoder.com.cn.evil.com/x", "qoder.com.cn").is_err());
        assert!(ensure_allowed("http://openapi.qoder.com.cn/x", "qoder.com.cn").is_err());
    }

    #[test]
    fn aes_gcm_roundtrip() {
        use aes_gcm::aead::Aead;
        use aes_gcm::{Aes256Gcm, KeyInit};

        let key = [7u8; 32];
        let nonce = [1u8; 12];
        let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
        let encrypted = cipher
            .encrypt(
                &aes_gcm::Nonce::try_from(&nonce[..]).unwrap(),
                b"hello".as_ref(),
            )
            .unwrap();
        let plain = aes_gcm_decrypt(&key, &nonce, &encrypted).unwrap();
        assert_eq!(plain, b"hello");
    }

    #[test]
    fn epoch_handles_seconds_and_millis() {
        let seconds = serde_json::json!(1_700_000_000);
        let millis = serde_json::json!(1_700_000_000_000i64);
        assert_eq!(epoch(Some(&seconds)), epoch(Some(&millis)));
    }
}
