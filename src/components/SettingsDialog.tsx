import { useEffect, useState } from "react";
import {
  getDataSettings,
  getSummarySettings,
  setDataBase,
  setSummarySettings,
} from "../ipc/news";

interface SettingsDialogProps {
  onClose: () => void;
  onSaved: () => void;
}

export default function SettingsDialog({ onClose, onSaved }: SettingsDialogProps) {
  const [baseUrl, setBaseUrl] = useState("");
  const [defaultBase, setDefaultBase] = useState("");
  const [apiBase, setApiBase] = useState("");
  const [model, setModel] = useState("");
  const [key, setKey] = useState("");
  const [cap, setCap] = useState("20");
  const [hasKey, setHasKey] = useState(false);
  const [usedToday, setUsedToday] = useState(0);
  const [clearKey, setClearKey] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const [data, summary] = await Promise.all([
          getDataSettings(),
          getSummarySettings(),
        ]);
        setBaseUrl(data.dataBaseUrl);
        setDefaultBase(data.defaultBaseUrl);
        setApiBase(summary.base);
        setModel(summary.model);
        setCap(String(summary.cap));
        setHasKey(summary.hasKey);
        setUsedToday(summary.usedToday);
      } catch (err) {
        setError(String(err));
      }
    })();
  }, []);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await setDataBase(baseUrl.trim());
      const parsed = Number(cap);
      await setSummarySettings({
        base: apiBase,
        model,
        cap: Number.isFinite(parsed) ? Math.round(parsed) : 20,
        key: key.trim() || undefined,
        clearKey,
      });
      onSaved();
      onClose();
    } catch (err) {
      setError(String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true">
      <div className="modal">
        <header className="modal-head">
          <h2>数据与摘要设置</h2>
          <button className="icon-btn" onClick={onClose}>
            关闭
          </button>
        </header>
        <div className="modal-body">
          <section className="form-section">
            <h3>数据源</h3>
            <label className="field">
              <span>静态 JSON 根地址</span>
              <input
                value={baseUrl}
                onChange={(event) => setBaseUrl(event.target.value)}
                placeholder={defaultBase || "https://your-cdn.example"}
              />
            </label>
            <p className="hint">
              采集管道产物地址。本地开发默认 {defaultBase || "未配置（打包版需填写 CDN 地址）"}。
            </p>
          </section>
          <section className="form-section">
            <h3>客户端摘要引擎（可选）</h3>
            <p className="hint">
              OpenAI 兼容的免费额度 API。key 仅存本机系统钥匙串，不写数据库、不随缓存导出。今日已用{" "}
              {usedToday} 次。
            </p>
            <label className="field">
              <span>API 地址</span>
              <input
                value={apiBase}
                onChange={(event) => setApiBase(event.target.value)}
                placeholder="https://…/v4"
              />
            </label>
            <label className="field">
              <span>模型名</span>
              <input
                value={model}
                onChange={(event) => setModel(event.target.value)}
                placeholder="例如 glm-4.5-flash"
              />
            </label>
            <label className="field">
              <span>API Key</span>
              <input
                type="password"
                value={key}
                onChange={(event) => setKey(event.target.value)}
                placeholder={hasKey ? "已保存，留空不修改" : "粘贴后保存到系统钥匙串"}
              />
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={clearKey}
                onChange={(event) => setClearKey(event.target.checked)}
              />
              清除已保存的 Key
            </label>
            <label className="field">
              <span>每日摘要上限</span>
              <input
                type="number"
                min={1}
                max={200}
                value={cap}
                onChange={(event) => setCap(event.target.value)}
              />
            </label>
          </section>
          {error && <p className="form-error">{error}</p>}
        </div>
        <footer className="modal-foot">
          <button className="btn ghost" onClick={onClose}>
            取消
          </button>
          <button className="btn primary" onClick={() => void save()} disabled={saving}>
            {saving ? "保存中…" : "保存"}
          </button>
        </footer>
      </div>
    </div>
  );
}
