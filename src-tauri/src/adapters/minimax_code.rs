use std::path::{Path, PathBuf};

use async_trait::async_trait;
use base64::Engine;
use md5::{Digest, Md5};
use serde_json::{Value, json};
use sha2::Sha256;

use super::{
    AdapterError, AdapterMeta, BalancePack, BalanceReport, Campaign, ClaimOutcome, Identity,
    LoginState, PlatformAdapter, client, data, ensure_allowed, num, text,
};

const API: &str = "https://agent.minimaxi.com";
const DOMAIN: &str = "minimaxi.com";
const CLIENT_ID: &str = "mcode-public";
const APP_VERSION: &str = "0.6.9";
const SIGNIN_STATUS: &str = "/minimax-cloud/api/v1/signin/status";
const SIGNIN_CLAIM: &str = "/minimax-cloud/api/v1/signin/claim";

pub struct MiniMaxCode;

fn md5_hex(value: &str) -> String {
    Md5::digest(value.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn encode_component(value: &str) -> String {
    let mut encoded = String::new();
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

fn data_dir() -> Option<PathBuf> {
    std::env::var_os("MINIMAX_DATA_DIR")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .or_else(|| super::home_dir().map(|home| home.join(".minimax")))
}

fn record_key(root: &Path) -> String {
    let auth_home = root.join("auth");
    let account_key = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(Sha256::digest(
        format!("{}\0{CLIENT_ID}", auth_home.display()).as_bytes(),
    ));
    format!("com.minimax.mcode.oauth.prod.cn\0{account_key}")
}

fn signed_request(
    method: &str,
    path: &str,
    body: Option<&str>,
    login: &LoginState,
) -> Result<reqwest::RequestBuilder, AdapterError> {
    let url = format!("{API}{path}");
    ensure_allowed(&url, DOMAIN)?;
    let now = chrono::Utc::now().timestamp_millis();
    let mut parsed = reqwest::Url::parse(&url).map_err(|_| AdapterError::parse("URL 无效"))?;
    let platform = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    };
    parsed.query_pairs_mut().extend_pairs([
        ("device_platform", "web"),
        ("biz_id", "3"),
        ("app_id", "3001"),
        ("version_code", "22201"),
        ("is_desktop", "1"),
        ("desktop_version", APP_VERSION),
        ("unix", &now.to_string()),
        (
            "timezone_offset",
            &chrono::Local::now().offset().local_minus_utc().to_string(),
        ),
        ("sys_language", "zh"),
        ("lang", "zh"),
        ("device_id", "0"),
        ("os_name", platform),
        ("browser_name", "mcode"),
        ("user_id", login.user_id.as_deref().unwrap_or("0")),
        ("client", "mcode"),
    ]);
    let signed_path = format!("{}?{}", parsed.path(), parsed.query().unwrap_or_default());
    let yy_body = body.unwrap_or("{}");
    let yy = md5_hex(&format!(
        "{}_{yy_body}{}ooui",
        encode_component(&signed_path),
        md5_hex(&now.to_string())
    ));
    let second = now / 1000;
    let signature = md5_hex(&format!(
        "{second}I*7Cf%WZ#S&%1RlZJ&C2{}",
        body.unwrap_or_default()
    ));
    let request = match method {
        "POST" => client().post(parsed).body(body.unwrap_or("{}").to_string()),
        _ => client().get(parsed),
    };
    Ok(request
        .bearer_auth(&login.access_token)
        .header("User-Agent", "MiniMaxCode")
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .header("yy", yy)
        .header("x-timestamp", second.to_string())
        .header("x-signature", signature))
}

fn check_response(value: &Value) -> Result<(), AdapterError> {
    for pointer in ["/statusInfo/code", "/base_resp/status_code"] {
        if let Some(code) = value
            .pointer(pointer)
            .and_then(Value::as_i64)
            .filter(|code| *code != 0)
        {
            return if code == 1_000_048 {
                Err(AdapterError::auth_expired(
                    "MiniMax Code 登录已过期，请重新登录客户端",
                ))
            } else {
                Err(AdapterError::new(
                    "PARSE",
                    format!("MiniMax Code 请求被拒绝（代码 {code}）"),
                    false,
                ))
            };
        }
    }
    Ok(())
}

async fn read(
    method: &str,
    path: &str,
    body: Option<&Value>,
    login: &LoginState,
) -> Result<Value, AdapterError> {
    let serialized = body.map(Value::to_string);
    let response = signed_request(method, path, serialized.as_deref(), login)?
        .send()
        .await
        .map_err(|error| AdapterError::network(error.to_string()))?;
    let status = response.status();
    let value: Value = response
        .json()
        .await
        .map_err(|_| AdapterError::parse("MiniMax 响应不是 JSON"))?;
    if status.as_u16() == 401 || status.as_u16() == 403 {
        return Err(AdapterError::auth_expired("MiniMax Code 登录已过期"));
    }
    if !status.is_success() {
        return Err(AdapterError::network(format!(
            "MiniMax HTTP {}",
            status.as_u16()
        )));
    }
    check_response(&value)?;
    Ok(value)
}

fn beijing_day() -> i64 {
    (chrono::Utc::now().timestamp_millis() + 8 * 3_600_000).div_euclid(86_400_000)
}

fn signin_campaign(panel: &Value) -> Result<Campaign, AdapterError> {
    let invalid = || AdapterError::parse("MiniMax Code 签到状态格式无效");
    let days = panel
        .get("days")
        .and_then(Value::as_array)
        .filter(|days| days.len() == 7)
        .ok_or_else(invalid)?;
    if !panel
        .get("scene")
        .and_then(Value::as_u64)
        .is_some_and(|scene| scene <= 4)
    {
        return Err(invalid());
    }
    let mut seen = std::collections::HashSet::new();
    for day in days {
        let Some(number @ 1..=7) = day.get("day_no").and_then(Value::as_u64) else {
            return Err(invalid());
        };
        if !seen.insert(number)
            || !day
                .get("status")
                .and_then(Value::as_u64)
                .is_some_and(|status| (1..=4).contains(&status))
            || !day
                .get("points")
                .and_then(Value::as_f64)
                .is_some_and(|points| points.is_finite() && points >= 0.0)
            || !day.get("is_today").is_some_and(Value::is_boolean)
        {
            return Err(invalid());
        }
    }
    if days
        .iter()
        .filter(|day| day.get("is_today") == Some(&json!(true)))
        .count()
        > 1
        || days
            .iter()
            .filter(|day| day.get("status") == Some(&json!(2)))
            .count()
            > 1
    {
        return Err(invalid());
    }
    let claimed = days.iter().find(|day| {
        day.get("is_today") == Some(&json!(true)) && day.get("status") == Some(&json!(3))
    });
    let current = claimed
        .or_else(|| days.iter().find(|day| day.get("status") == Some(&json!(2))))
        .or_else(|| {
            days.iter()
                .find(|day| day.get("is_today") == Some(&json!(true)))
        });
    Ok(Campaign {
        id: format!("daily-signin-{}", beijing_day()),
        name: current
            .and_then(|day| day.get("day_no").and_then(Value::as_u64))
            .map(|number| format!("每日签到 · 第 {number} 天"))
            .unwrap_or_else(|| "每日签到".to_string()),
        kind: "credits".to_string(),
        status: if claimed.is_some() {
            "claimed".to_string()
        } else if current.is_some_and(|day| day.get("status") == Some(&json!(2))) {
            "claimable".to_string()
        } else {
            "unavailable".to_string()
        },
        amount: current.and_then(|day| day.get("points").and_then(Value::as_f64)),
        action_url: None,
    })
}

#[async_trait]
impl PlatformAdapter for MiniMaxCode {
    fn meta(&self) -> AdapterMeta {
        AdapterMeta {
            platform_id: "minimax_code",
            name: "MiniMax Code",
            capabilities: "api",
            official_domain: DOMAIN,
            activity_url: "https://agent.minimaxi.com/",
        }
    }

    async fn discover_login(&self) -> Result<LoginState, AdapterError> {
        let root = data_dir()
            .ok_or_else(|| AdapterError::auth_missing("无法定位 MiniMax Code 数据目录"))?;
        let path = root.join("auth/prod/cn").join(CLIENT_ID).join("auth.json");
        let raw = match std::fs::read(&path) {
            Ok(raw) => raw,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                return Err(AdapterError::auth_missing(
                    "未找到 MiniMax Code 登录态，请先在客户端登录",
                ));
            }
            Err(_) => return Err(AdapterError::auth_missing("读取 MiniMax Code 登录态失败")),
        };
        let value: Value = serde_json::from_slice(&raw)
            .map_err(|_| AdapterError::parse("MiniMax Code 登录态文件无效"))?;
        let key = record_key(&root);
        let record = value
            .get("records")
            .and_then(|records| records.get(&key))
            .ok_or_else(|| AdapterError::auth_missing("本机 MiniMax Code 凭据记录不存在"))?;
        if value.get("schemaVersion") != Some(&json!(1))
            || record.get("schemaVersion") != Some(&json!(1))
            || record.get("clientId") != Some(&json!(CLIENT_ID))
            || record.get("audience") != Some(&json!("agent-backend"))
            || record.get("tokenType") != Some(&json!("Bearer"))
            || !record
                .get("scopes")
                .and_then(Value::as_array)
                .is_some_and(|scopes| scopes.iter().any(|scope| scope == "agent.default"))
        {
            return Err(AdapterError::parse("本机 MiniMax Code 凭据格式不受支持"));
        }
        let token = text(record, &["accessToken"])
            .ok_or_else(|| AdapterError::auth_missing("本机 MiniMax Code 缺少访问凭据"))?;
        Ok(LoginState {
            access_token: token,
            user_id: None,
            device_id: None,
        })
    }

    async fn verify_login(&self, login: &LoginState) -> Result<Identity, AdapterError> {
        let value = read("GET", "/v1/api/user/info", None, login).await?;
        let user = data(&value)
            .get("userInfo")
            .or_else(|| data(&value).get("user_info"))
            .ok_or_else(|| AdapterError::parse("MiniMax Code 未返回账号身份"))?;
        let id = text(user, &["realUserID", "real_user_id"])
            .ok_or_else(|| AdapterError::parse("MiniMax Code 未返回账号 ID"))?;
        let label = text(user, &["name", "userName", "user_name", "email"])
            .unwrap_or_else(|| "MiniMax Code".to_string());
        Ok(Identity {
            label,
            user_id: Some(id),
        })
    }

    async fn fetch_balance(&self, login: &LoginState) -> Result<BalanceReport, AdapterError> {
        let workspaces = read(
            "POST",
            "/matrix/api/v1/user/get_user_extra_info",
            Some(&json!({})),
            login,
        )
        .await?;
        let workspace = data(&workspaces)
            .get("workspaces")
            .and_then(Value::as_array)
            .and_then(|items| {
                items
                    .iter()
                    .find(|item| item.get("workspace_type").and_then(Value::as_i64) == Some(0))
            });
        let body = workspace
            .and_then(|workspace| workspace.get("workspace_id"))
            .map(|id| json!({ "workspace_id": id }))
            .unwrap_or_else(|| json!({}));
        let membership = read(
            "POST",
            "/matrix/api/v1/commerce/get_membership_info",
            Some(&body),
            login,
        )
        .await?;
        let d = data(&membership);
        let remaining = d
            .get("op_credit_summary")
            .and_then(|summary| num(summary, &["total_remaining_amount"]))
            .or_else(|| num(d, &["opcredit_balance", "total_remains_credit"]))
            .filter(|amount| *amount >= 0.0);
        let Some(remaining) = remaining else {
            return Err(AdapterError::parse("MiniMax Code 未返回可识别的积分余额"));
        };
        Ok(BalanceReport {
            packs: vec![BalancePack {
                id: "opcredit".to_string(),
                name: "MiniMax 积分".to_string(),
                unit: "credits".to_string(),
                remaining: Some(remaining),
                expires_at: None,
            }],
            total: Some(remaining),
        })
    }

    async fn list_campaigns(&self, login: &LoginState) -> Result<Vec<Campaign>, AdapterError> {
        let value = read("GET", SIGNIN_STATUS, None, login).await?;
        let panel = data(&value);
        Ok(vec![signin_campaign(panel)?])
    }

    async fn claim(
        &self,
        login: &LoginState,
        campaign: &Campaign,
    ) -> Result<ClaimOutcome, AdapterError> {
        let live = self.list_campaigns(login).await?;
        let target = live
            .iter()
            .find(|item| item.id == campaign.id && item.status == "claimable")
            .ok_or_else(|| AdapterError::new("CAMPAIGN_CHANGED", "今日签到已不可领取", false))?;
        let submitted = read("POST", SIGNIN_CLAIM, Some(&json!({})), login).await;
        let refreshed = self.list_campaigns(login).await.unwrap_or_default();
        if refreshed
            .iter()
            .any(|item| item.id == target.id && item.status == "claimed")
        {
            return Ok(ClaimOutcome {
                campaign_id: target.id.clone(),
                status: "claimed".to_string(),
                amount: target.amount,
                message: "MiniMax Code 签到已领取".to_string(),
            });
        }
        match submitted {
            Err(error) if !error.retryable => Err(error),
            Err(error) => Ok(ClaimOutcome {
                campaign_id: target.id.clone(),
                status: "pending".to_string(),
                amount: None,
                message: format!("{}；结果待回查", error.message),
            }),
            Ok(_) => Ok(ClaimOutcome {
                campaign_id: target.id.clone(),
                status: "pending".to_string(),
                amount: None,
                message: "签到结果待回查".to_string(),
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn panel(today_status: u64) -> Value {
        json!({
            "scene": 2,
            "days": (1..=7).map(|day| json!({
                "day_no": day,
                "points": 100,
                "status": if day == 3 { today_status } else if day < 3 { 3 } else { 1 },
                "is_today": day == 3
            })).collect::<Vec<_>>()
        })
    }

    #[test]
    fn signin_panel_claimable_and_claimed() {
        let claimable = signin_campaign(&panel(2)).unwrap();
        assert_eq!(claimable.status, "claimable");
        assert_eq!(claimable.amount, Some(100.0));
        let claimed = signin_campaign(&panel(3)).unwrap();
        assert_eq!(claimed.status, "claimed");
    }

    #[test]
    fn signin_panel_rejects_duplicate_today() {
        let mut value = panel(2);
        value["days"][4]["is_today"] = json!(true);
        assert!(signin_campaign(&value).is_err());
    }

    #[test]
    fn record_key_is_stable_and_region_scoped() {
        let root = Path::new("/synthetic/minimax");
        let key = record_key(root);
        assert!(key.starts_with("com.minimax.mcode.oauth.prod.cn\0"));
        assert_eq!(key, record_key(root));
    }

    #[test]
    fn encode_component_matches_js() {
        assert_eq!(encode_component("a b!c'd(e)*"), "a%20b!c'd(e)*");
        assert_eq!(encode_component("/x?y=1&z=2"), "%2Fx%3Fy%3D1%26z%3D2");
    }

    #[tokio::test]
    #[ignore = "live read-only: needs a logged-in MiniMax Code desktop client"]
    async fn live_read_only_never_claims() {
        let adapter = MiniMaxCode;
        let login = adapter.discover_login().await.expect("local login state");
        let identity = adapter.verify_login(&login).await.expect("verify");
        assert!(identity.user_id.is_some());
        let balance = adapter.fetch_balance(&login).await.expect("balance");
        assert!(balance.total.is_some());
        let campaigns = adapter.list_campaigns(&login).await.expect("campaigns");
        assert_eq!(campaigns.len(), 1);
    }
}
