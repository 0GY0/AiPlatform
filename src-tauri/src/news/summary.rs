use serde_json::json;

use super::RemoteItem;

pub struct SummaryConfig {
    pub base: String,
    pub model: String,
    pub key: String,
}

#[derive(Default)]
pub struct SummaryOutcome {
    pub used: u32,
    pub failed: u32,
}

fn needs_summary(item: &RemoteItem) -> bool {
    !matches!(
        item.summary_source.as_deref(),
        Some("server") | Some("client")
    )
}

async fn summarize(
    client: &reqwest::Client,
    config: &SummaryConfig,
    item: &RemoteItem,
) -> Result<String, String> {
    let text: String = if item.summary.trim().is_empty() {
        item.title.clone()
    } else {
        item.summary.chars().take(1200).collect()
    };
    let body = json!({
        "model": config.model,
        "temperature": 0.2,
        "max_tokens": 160,
        "messages": [
            {
                "role": "system",
                "content": "你是 AI 资讯编辑。把用户给出的标题与正文概括为不超过 80 个字的中文摘要，只输出摘要正文，不要引号与前缀。"
            },
            {
                "role": "user",
                "content": format!("标题：{}\n正文：{}", item.title, text)
            }
        ]
    });
    let response = client
        .post(format!(
            "{}/chat/completions",
            config.base.trim_end_matches('/')
        ))
        .bearer_auth(&config.key)
        .json(&body)
        .send()
        .await
        .map_err(|error| error.to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status()));
    }
    let data: serde_json::Value = response.json().await.map_err(|error| error.to_string())?;
    let content = data["choices"][0]["message"]["content"]
        .as_str()
        .unwrap_or_default()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if content.is_empty() {
        return Err("空摘要".to_string());
    }
    Ok(content.chars().take(80).collect())
}

pub async fn upgrade(
    client: &reqwest::Client,
    config: &SummaryConfig,
    items: &mut [RemoteItem],
    budget: u32,
) -> SummaryOutcome {
    let mut outcome = SummaryOutcome::default();
    if budget == 0 {
        return outcome;
    }
    let mut targets: Vec<usize> = items
        .iter()
        .enumerate()
        .filter(|(_, item)| needs_summary(item))
        .map(|(index, _)| index)
        .collect();
    targets.sort_by(|&a, &b| {
        items[b]
            .heat
            .unwrap_or(0.0)
            .total_cmp(&items[a].heat.unwrap_or(0.0))
    });
    let mut streak = 0;
    for index in targets {
        if outcome.used >= budget {
            break;
        }
        match summarize(client, config, &items[index]).await {
            Ok(summary) => {
                items[index].summary = summary;
                items[index].summary_source = Some("client".to_string());
                outcome.used += 1;
                streak = 0;
            }
            Err(_) => {
                outcome.failed += 1;
                streak += 1;
                if streak >= 3 {
                    break;
                }
            }
        }
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;

    fn item(summary_source: Option<&str>) -> RemoteItem {
        RemoteItem {
            url: "https://example.com/a".to_string(),
            title: "标题".to_string(),
            summary: "正文".to_string(),
            summary_source: summary_source.map(str::to_string),
            source: "src".to_string(),
            category: None,
            published_at: None,
            heat: None,
            headline: None,
            lang: None,
            image: None,
            video: None,
        }
    }

    #[test]
    fn only_non_final_sources_need_summary() {
        assert!(needs_summary(&item(None)));
        assert!(needs_summary(&item(Some("truncated"))));
        assert!(needs_summary(&item(Some("none"))));
        assert!(!needs_summary(&item(Some("server"))));
        assert!(!needs_summary(&item(Some("client"))));
    }
}
