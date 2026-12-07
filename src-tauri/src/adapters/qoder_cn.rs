use std::path::PathBuf;

use async_trait::async_trait;
use base64::Engine;
use serde_json::{Value, json};

use super::{
    AdapterError, AdapterMeta, BalancePack, BalanceReport, Campaign, ClaimOutcome, Identity,
    LoginState, PlatformAdapter, aes_gcm_decrypt, client, data, dpapi_unprotect, ensure_allowed,
    epoch, num, text,
};

const API: &str = "https://openapi.qoder.com.cn";
const DOMAIN: &str = "qoder.com.cn";

pub struct QoderCn;

fn auth_dirs() -> Vec<PathBuf> {
    let Some(appdata) = std::env::var_os("APPDATA") else {
        return Vec::new();
    };
    let root = PathBuf::from(appdata);
    let Ok(entries) = std::fs::read_dir(&root) else {
        return Vec::new();
    };
    let mut dirs: Vec<PathBuf> = entries
        .flatten()
        .map(|entry| entry.path())
        .filter(|path| {
            path.is_dir()
                && path
                    .file_name()
                    .is_some_and(|name| name.to_string_lossy().starts_with("com.qodercn.app"))
        })
        .collect();
    dirs.sort_by_key(|path| {
        std::fs::metadata(path)
            .and_then(|meta| meta.modified())
            .ok()
    });
    dirs.reverse();
    dirs
}

fn read_session(dir: &std::path::Path) -> Result<Value, AdapterError> {
    let raw = std::fs::read(dir.join("auth.v1.dat"))
        .map_err(|_| AdapterError::auth_missing("读取 Qoder 登录态文件失败"))?;
    if raw.len() < 3 + 12 + 16 + 2 || &raw[..3] != b"v10" {
        return Err(AdapterError::parse("Qoder 登录态格式未知"));
    }
    let state_raw = std::fs::read_to_string(dir.join("Local State"))
        .map_err(|_| AdapterError::auth_missing("缺少 Local State"))?;
    let state: Value = serde_json::from_str(&state_raw)
        .map_err(|_| AdapterError::parse("Local State 不是有效 JSON"))?;
    let encoded = state
        .pointer("/os_crypt/encrypted_key")
        .and_then(Value::as_str)
        .ok_or_else(|| AdapterError::parse("Local State 缺少 os_crypt"))?;
    let blob = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|_| AdapterError::parse("encrypted_key 不是 base64"))?;
    if blob.len() < 5 || &blob[..5] != b"DPAPI" {
        return Err(AdapterError::parse("encrypted_key 结构变化"));
    }
    let key = dpapi_unprotect(&blob[5..]).map_err(AdapterError::auth_expired)?;
    let plain =
        aes_gcm_decrypt(&key, &raw[3..15], &raw[15..]).map_err(AdapterError::auth_expired)?;
    serde_json::from_slice(&plain).map_err(|_| AdapterError::parse("登录态内容不是 JSON"))
}

fn campaign_headers(
    request: reqwest::RequestBuilder,
    login: &LoginState,
) -> reqwest::RequestBuilder {
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    };
    let arch = std::env::consts::ARCH;
    let mut request = request
        .bearer_auth(&login.access_token)
        .header("Accept", "application/json")
        .header("Content-Type", "application/json")
        .header("User-Agent", "Qoder")
        .header("Cosy-ClientType", "10")
        .header("Cosy-Version", "0.4.4")
        .header("Cosy-MachineOS", format!("{arch}_{os}"));
    if let Some(machine) = &login.device_id {
        request = request.header("Cosy-MachineId", machine);
    }
    request
}

fn map_error(status: reqwest::StatusCode, value: &Value) -> AdapterError {
    if let Some(code) = text(value, &["errorCode"]) {
        return match code.as_str() {
            "RISK_BLOCKED" => {
                AdapterError::new("RISK_BLOCKED", "Qoder 设备校验未通过，积分未发放", false)
            }
            "RISK_DEPENDENCY_UNAVAILABLE" => {
                AdapterError::new("RISK_BLOCKED", "Qoder 设备校验服务暂不可用", true)
            }
            "CAMPAIGN_NOT_ACTIVE" => {
                AdapterError::new("WINDOW_CLOSED", "Qoder 活动已结束或尚未开始", false)
            }
            "CAMPAIGN_NOT_FOUND" => AdapterError::new(
                "CAMPAIGN_CHANGED",
                "Qoder 活动不存在，请刷新领取资格",
                false,
            ),
            "GRANT_RESULT_UNKNOWN" => {
                AdapterError::new("RESULT_UNKNOWN", "Qoder 积分发放结果待确认", true)
            }
            _ => AdapterError::new("PARSE", format!("Qoder 请求被拒绝（{code}）"), false),
        };
    }
    match status.as_u16() {
        401 | 403 => AdapterError::auth_expired("Qoder 登录已过期，请重新登录桌面端"),
        429 => AdapterError::new("RATE_LIMITED", "Qoder 请求过于频繁", true),
        _ => AdapterError::network(format!("Qoder HTTP {}", status.as_u16())),
    }
}

async fn get_json(url: String, login: &LoginState, campaign: bool) -> Result<Value, AdapterError> {
    ensure_allowed(&url, DOMAIN)?;
    let mut request = client().get(&url);
    request = if campaign {
        campaign_headers(request, login)
    } else {
        request
            .bearer_auth(&login.access_token)
            .header("User-Agent", "Qoder/0.4.3")
            .header("Accept", "application/json")
    };
    let response = request
        .send()
        .await
        .map_err(|error| AdapterError::network(error.to_string()))?;
    let status = response.status();
    let content_type = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .to_string();
    let body = response
        .text()
        .await
        .map_err(|_| AdapterError::parse("Qoder 响应读取失败"))?;
    let value: Value = serde_json::from_str(&body).map_err(|_| {
        AdapterError::parse(format!(
            "Qoder 响应不是 JSON（HTTP {}，{content_type}）",
            status.as_u16()
        ))
    })?;
    if !status.is_success() {
        return Err(map_error(status, &value));
    }
    if let Some(code) = text(&value, &["errorCode"]) {
        return Err(map_error(status, &json!({ "errorCode": code })));
    }
    Ok(value)
}

fn parse_campaigns(value: &Value) -> Vec<Campaign> {
    let d = data(value);
    if d.get("showCampaign").and_then(Value::as_bool) == Some(false) {
        return Vec::new();
    }
    let mut out = Vec::new();
    if let Some(campaigns) = d.get("campaigns").and_then(Value::as_array) {
        for c in campaigns {
            let action = text(c, &["actionType"]).unwrap_or_default();
            let url = text(c, &["campaignUrl", "campaign_url", "activityUrl"]);
            if action != "CLAIM_BENEFIT" {
                if let Some(url) = url {
                    let claimable = c.get("claimable").and_then(Value::as_bool);
                    let hidden = c.get("showCampaign").and_then(Value::as_bool) == Some(false);
                    if hidden && claimable != Some(true) {
                        continue;
                    }
                    out.push(Campaign {
                        id: text(c, &["campaignId", "id"]).unwrap_or_else(|| url.clone()),
                        name: text(c, &["title", "name", "displayName"])
                            .unwrap_or_else(|| "平台活动权益".to_string()),
                        kind: "activity".to_string(),
                        status: match claimable {
                            Some(true) => "claimable".to_string(),
                            Some(false) => "unavailable".to_string(),
                            None => "unknown".to_string(),
                        },
                        amount: None,
                        action_url: Some(url),
                    });
                }
                continue;
            }
            let kind = text(&c["benefit"], &["kind"])
                .unwrap_or_default()
                .to_ascii_uppercase();
            let Some(id) = text(c, &["campaignId", "id"]) else {
                continue;
            };
            let status = text(c, &["claimStatus", "status"]).unwrap_or_default();
            out.push(Campaign {
                id,
                name: text(c, &["title", "name", "displayName"])
                    .unwrap_or_else(|| "平台活动权益".to_string()),
                kind: if kind == "CREDITS" {
                    "credits".to_string()
                } else {
                    "coupon".to_string()
                },
                status: if kind != "CREDITS" {
                    "unavailable".to_string()
                } else if status == "CLAIMED" {
                    "claimed".to_string()
                } else if status == "CLAIMABLE" {
                    "claimable".to_string()
                } else {
                    "unavailable".to_string()
                },
                amount: if kind == "CREDITS" {
                    num(&c["benefit"], &["amount"])
                } else {
                    None
                },
                action_url: None,
            });
        }
    }
    out
}

fn parse_packs(value: &Value) -> Vec<BalancePack> {
    let d = data(value);
    let mut out = Vec::new();
    for (name, key, aliases) in [
        ("套餐积分", "userQuota", &["userQuota", "user_quota"][..]),
        (
            "附加积分",
            "addOnQuota",
            &["addOnQuota", "add_on_quota"][..],
        ),
        (
            "组织积分",
            "orgResourcePackage",
            &[
                "orgResourcePackage",
                "org_resource_package",
                "sharedQuota",
                "shared_quota",
            ][..],
        ),
    ] {
        if let Some(pack) = aliases
            .iter()
            .find_map(|key| d.get(*key).filter(|p| p.is_object()))
        {
            out.push(BalancePack {
                id: key.to_string(),
                name: name.to_string(),
                unit: text(pack, &["unit"])
                    .or_else(|| text(d, &["unit"]))
                    .unwrap_or_else(|| "credits".to_string()),
                remaining: num(pack, &["remaining"]),
                expires_at: epoch(pack.get("expiresAt").or_else(|| pack.get("expires_at"))),
            });
        }
    }
    if let Some(packs) = d
        .get("dedicatedResourcePackages")
        .or_else(|| d.get("dedicated_resource_packages"))
        .and_then(Value::as_array)
    {
        for (index, pack) in packs.iter().enumerate() {
            out.push(BalancePack {
                id: text(pack, &["id"]).unwrap_or_else(|| format!("dedicated-{index}")),
                name: text(pack, &["name"]).unwrap_or_else(|| "赠送积分包".to_string()),
                unit: text(pack, &["unit"])
                    .or_else(|| text(d, &["unit"]))
                    .unwrap_or_else(|| "credits".to_string()),
                remaining: num(pack, &["remaining"]),
                expires_at: epoch(pack.get("expiresAt").or_else(|| pack.get("expires_at"))),
            });
        }
    }
    out
}

fn helper_path() -> Option<PathBuf> {
    let home = super::home_dir()?;
    let os = match std::env::consts::OS {
        "macos" => "darwin",
        "windows" => "win32",
        other => other,
    };
    let arch = match std::env::consts::ARCH {
        "aarch64" => "arm64",
        "x86_64" => "x64",
        other => other,
    };
    let mut candidates = Vec::new();
    for (dir, prefix) in [
        (
            home.join(".qoder-cn/.bin"),
            format!("runtime-info-{os}-{arch}-"),
        ),
        (home.join(".qoder-cn/bin"), format!("umid-{os}-{arch}-")),
        (home.join(".qoder-cn/.bin"), format!("umid-{os}-{arch}-")),
    ] {
        if let Ok(entries) = std::fs::read_dir(dir) {
            candidates.extend(entries.flatten().map(|entry| entry.path()).filter(|path| {
                path.is_file()
                    && path
                        .file_name()
                        .is_some_and(|name| name.to_string_lossy().starts_with(&prefix))
            }));
        }
    }
    candidates.sort_by_key(|path| {
        std::fs::metadata(path)
            .and_then(|meta| meta.modified())
            .ok()
    });
    candidates.pop()
}

async fn device_proof(account: &str) -> Result<reqwest::header::HeaderMap, AdapterError> {
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};

    let path = helper_path().ok_or_else(|| {
        AdapterError::new(
            "DEVICE_HELPER_MISSING",
            "未找到 Qoder 官方设备凭据工具",
            false,
        )
    })?;
    let mut command = tokio::process::Command::new(&path);
    command
        .arg("0")
        .arg("--account-stdin")
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command
        .spawn()
        .map_err(|_| AdapterError::new("DEVICE_HELPER_MISSING", "无法启动设备凭据工具", false))?;
    let result = tokio::time::timeout(std::time::Duration::from_secs(25), async {
        let mut stdin = child
            .stdin
            .take()
            .ok_or_else(|| AdapterError::parse("设备凭据工具无 stdin"))?;
        stdin
            .write_all(format!("{}\n", json!({ "account": account })).as_bytes())
            .await
            .map_err(|_| AdapterError::parse("写入设备凭据请求失败"))?;
        drop(stdin);
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| AdapterError::parse("设备凭据工具无 stdout"))?;
        let mut line = Vec::new();
        BufReader::new(stdout.take(16_384))
            .read_until(b'\n', &mut line)
            .await
            .map_err(|_| AdapterError::parse("读取设备凭据失败"))?;
        let value: Value =
            serde_json::from_slice(&line).map_err(|_| AdapterError::parse("设备凭据不是 JSON"))?;
        let mut headers = reqwest::header::HeaderMap::new();
        for (key, header) in [
            ("machineToken", "cosy-machinetoken"),
            ("machineCode", "cosy-machinecode"),
            ("machineType", "cosy-machinetype"),
        ] {
            let value = value
                .get(key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|value| {
                    !value.is_empty()
                        && value.len() <= 4096
                        && value.bytes().all(|byte| (0x20..=0x7e).contains(&byte))
                })
                .ok_or_else(|| AdapterError::parse("设备凭据格式无效"))?;
            headers.insert(
                header,
                reqwest::header::HeaderValue::from_str(value)
                    .map_err(|_| AdapterError::parse("设备凭据格式无效"))?,
            );
        }
        Ok(headers)
    })
    .await
    .map_err(|_| AdapterError::network("读取设备凭据超时"))?;
    let _ = child.kill().await;
    result
}

fn credits_confirmed(value: &Value) -> bool {
    text(value, &["status"]).as_deref() == Some("CLAIMED")
        && text(&value["benefit"], &["kind"]).is_none_or(|kind| kind == "CREDITS")
}

#[async_trait]
impl PlatformAdapter for QoderCn {
    fn meta(&self) -> AdapterMeta {
        AdapterMeta {
            platform_id: "qoder_cn",
            name: "Qoder CN",
            capabilities: "api",
            official_domain: DOMAIN,
            activity_url: "https://qoder.cn/",
        }
    }

    async fn discover_login(&self) -> Result<LoginState, AdapterError> {
        for dir in auth_dirs() {
            if !dir.join("auth.v1.dat").is_file() || !dir.join("Local State").is_file() {
                continue;
            }
            let session = read_session(&dir)?;
            let token = text(&session, &["token", "accessToken"]).ok_or_else(|| {
                AdapterError::auth_missing("登录态中没有 token，请重新登录桌面端")
            })?;
            let user_id = session
                .pointer("/user/id")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| text(&session, &["userId", "user_id", "uid"]));
            let device_id = std::fs::read_to_string(dir.join("auth.machine-id"))
                .ok()
                .map(|value| value.trim().to_string())
                .filter(|value| !value.is_empty());
            return Ok(LoginState {
                access_token: token,
                user_id,
                device_id,
            });
        }
        Err(AdapterError::auth_missing(
            "未找到 Qoder CN 登录态，请先在桌面端登录",
        ))
    }

    async fn verify_login(&self, login: &LoginState) -> Result<Identity, AdapterError> {
        get_json(format!("{API}/api/v2/quota/usage"), login, false).await?;
        Ok(Identity {
            label: "Qoder CN 账号".to_string(),
            user_id: login.user_id.clone(),
        })
    }

    async fn fetch_balance(&self, login: &LoginState) -> Result<BalanceReport, AdapterError> {
        let value = get_json(format!("{API}/api/v2/quota/usage"), login, false).await?;
        let packs = parse_packs(&value);
        let total = packs.iter().filter_map(|pack| pack.remaining).sum::<f64>();
        Ok(BalanceReport {
            total: if packs.is_empty() { None } else { Some(total) },
            packs,
        })
    }

    async fn list_campaigns(&self, login: &LoginState) -> Result<Vec<Campaign>, AdapterError> {
        let value = get_json(format!("{API}/sash/api/v1/me/campaigns"), login, true).await?;
        let d = data(&value);
        if !d.get("campaigns").is_some_and(Value::is_array)
            && !d.get("showCampaign").is_some_and(Value::is_boolean)
        {
            return Err(AdapterError::parse("Qoder 未返回有效的活动领取资格"));
        }
        Ok(parse_campaigns(&value))
    }

    async fn claim(
        &self,
        login: &LoginState,
        campaign: &Campaign,
    ) -> Result<ClaimOutcome, AdapterError> {
        let live = self.list_campaigns(login).await?;
        let target = live
            .iter()
            .find(|item| {
                item.id == campaign.id && item.status == "claimable" && item.kind == "credits"
            })
            .ok_or_else(|| {
                AdapterError::new("CAMPAIGN_CHANGED", "活动已不可领取，请刷新资格", false)
            })?;
        let proof = device_proof(login.user_id.as_deref().unwrap_or_default())
            .await
            .unwrap_or_default();
        let id = urlencoding::encode(&target.id);
        let claim_url = format!("{API}/sash/api/v1/me/campaigns/{id}/claim");
        ensure_allowed(&claim_url, DOMAIN)?;
        let response = campaign_headers(client().post(&claim_url), login)
            .headers(proof.clone())
            .send()
            .await;
        let submitted: Result<Value, AdapterError> = match response {
            Ok(response) => {
                let status = response.status();
                let value: Value = response
                    .json()
                    .await
                    .map_err(|_| AdapterError::parse("Qoder 领取响应不是 JSON"))?;
                if status.is_success() && credits_confirmed(data(&value)) {
                    Ok(value)
                } else {
                    Err(map_error(status, &value))
                }
            }
            Err(error) => Err(AdapterError::network(error.to_string())),
        };
        if let Ok(value) = &submitted {
            return Ok(ClaimOutcome {
                campaign_id: target.id.clone(),
                status: "claimed".to_string(),
                amount: num(&data(value)["benefit"], &["amount"]).or(target.amount),
                message: "Qoder 确认积分已领取".to_string(),
            });
        }
        let reward_url = format!("{API}/sash/api/v1/me/campaigns/{id}/reward");
        ensure_allowed(&reward_url, DOMAIN)?;
        if let Ok(response) = campaign_headers(client().get(&reward_url), login)
            .headers(proof.clone())
            .header("Cache-Control", "no-cache")
            .send()
            .await
            && let Ok(value) = response.json::<Value>().await
            && credits_confirmed(data(&value))
        {
            return Ok(ClaimOutcome {
                campaign_id: target.id.clone(),
                status: "claimed".to_string(),
                amount: num(&data(&value)["benefit"], &["amount"]).or(target.amount),
                message: "回查 Qoder 确认积分已领取".to_string(),
            });
        }
        let refreshed = self.list_campaigns(login).await.unwrap_or_default();
        if refreshed
            .iter()
            .any(|item| item.id == target.id && item.status == "claimed")
        {
            return Ok(ClaimOutcome {
                campaign_id: target.id.clone(),
                status: "claimed".to_string(),
                amount: target.amount,
                message: "回查活动列表确认已领取".to_string(),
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
                message: "领取结果待回查".to_string(),
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn campaigns_only_credits_claim_benefit_are_claimable() {
        let value = json!({
            "data": {
                "showCampaign": true,
                "campaigns": [
                    { "campaignId": "daily", "actionType": "CLAIM_BENEFIT", "claimStatus": "CLAIMABLE",
                      "benefit": { "kind": "CREDITS", "amount": 100 }, "title": "每日 100 Credits" },
                    { "campaignId": "pro", "actionType": "VIEW_DETAILS", "campaignUrl": "https://qoder.cn/pro",
                      "claimable": false, "title": "升级 Pro" },
                    { "campaignId": "coupon", "actionType": "CLAIM_BENEFIT", "claimStatus": "CLAIMABLE",
                      "benefit": { "kind": "COUPON" } }
                ]
            }
        });
        let campaigns = parse_campaigns(&value);
        assert_eq!(campaigns.len(), 3);
        assert_eq!(campaigns[0].status, "claimable");
        assert_eq!(campaigns[0].amount, Some(100.0));
        assert_eq!(campaigns[1].status, "unavailable");
        assert_eq!(campaigns[2].status, "unavailable");
    }

    #[test]
    fn hidden_campaign_container_yields_nothing() {
        let value = json!({ "data": { "showCampaign": false, "campaigns": [] } });
        assert!(parse_campaigns(&value).is_empty());
    }

    #[test]
    fn packs_parse_aliases_and_dedicated() {
        let value = json!({
            "data": {
                "userQuota": { "remaining": 120, "unit": "credits", "expiresAt": 1_800_000_000_000i64 },
                "dedicatedResourcePackages": [ { "id": "gift", "remaining": 30, "name": "赠送" } ]
            }
        });
        let packs = parse_packs(&value);
        assert_eq!(packs.len(), 2);
        assert_eq!(packs[0].remaining, Some(120.0));
        assert!(packs[0].expires_at.is_some());
        assert_eq!(packs[1].id, "gift");
    }

    #[tokio::test]
    #[ignore = "live read-only: needs a logged-in Qoder CN desktop client"]
    async fn live_read_only_never_claims() {
        let adapter = QoderCn;
        let login = adapter.discover_login().await.expect("local login state");
        let identity = adapter.verify_login(&login).await.expect("verify");
        assert!(!identity.label.is_empty());
        let balance = adapter.fetch_balance(&login).await.expect("balance");
        assert!(balance.total.is_some());
        let campaigns = adapter.list_campaigns(&login).await.expect("campaigns");
        assert!(campaigns.iter().all(|c| c.status != "planned"));
    }
}
