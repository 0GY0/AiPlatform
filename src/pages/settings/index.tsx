import { useCallback, useEffect, useState } from "react";
import {
  accountRevoke,
  clearData,
  exportData,
  getQuotaOverview,
  getQuotaSettings,
  platformToggle,
  setAutostart,
  setAutoClaim,
  setSystemNotify,
  type QuotaPlatform,
  type QuotaSettingsData,
} from "../../ipc/quota";
import { hotkeyGet, hotkeySet, type HotkeyStatus } from "../../ipc/launcher";
import {
  updateCheck,
  updateInstall,
  updateSettingsGet,
  updateSettingsSet,
  type UpdateStatus,
} from "../../ipc/app";
import { formatDateTime } from "../../lib/format";
import { useConfirm } from "../../components/ConfirmDialog";

export default function SettingsPage() {
  const [settings, setSettings] = useState<QuotaSettingsData | null>(null);
  const [platforms, setPlatforms] = useState<QuotaPlatform[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [confirmText, setConfirmText] = useState("");
  const [exportPath, setExportPath] = useState<string | null>(null);
  const [hotkey, setHotkey] = useState<HotkeyStatus | null>(null);
  const [hotkeyInput, setHotkeyInput] = useState("");
  const [hotkeyEnabled, setHotkeyEnabled] = useState(true);
  const [updateEndpoint, setUpdateEndpoint] = useState("");
  const [updateStatus, setUpdateStatus] = useState<UpdateStatus | null>(null);
  const [updateBusy, setUpdateBusy] = useState(false);

  const loadPlatforms = useCallback(async () => {
    try {
      const overview = await getQuotaOverview();
      setPlatforms(overview.platforms);
    } catch (error) {
      setNotice(String(error));
    }
  }, []);

  useEffect(() => {
    let alive = true;
    Promise.all([
      getQuotaSettings(),
      getQuotaOverview(),
      hotkeyGet(),
      updateSettingsGet(),
    ])
      .then(([data, overview, keys, endpoint]) => {
        if (!alive) return;
        setSettings(data);
        setPlatforms(overview.platforms);
        setHotkey(keys);
        setHotkeyInput(keys.accelerator);
        setHotkeyEnabled(keys.enabled);
        setUpdateEndpoint(endpoint);
      })
      .catch((error) => {
        if (alive) setNotice(String(error));
      });
    return () => {
      alive = false;
    };
  }, []);

  const togglePlatform = async (platform: QuotaPlatform, enabled: boolean) => {
    try {
      await platformToggle(platform.id, enabled);
      await loadPlatforms();
    } catch (error) {
      setNotice(String(error));
    }
  };

  const toggleSystemNotify = async (enabled: boolean) => {
    try {
      await setSystemNotify(enabled);
      setSettings((prev) => (prev ? { ...prev, systemNotify: enabled } : prev));
    } catch (error) {
      setNotice(String(error));
    }
  };

  const toggleAutostart = async (enabled: boolean) => {
    try {
      await setAutostart(enabled);
      setSettings((prev) => (prev ? { ...prev, autostart: enabled } : prev));
    } catch (error) {
      setNotice(String(error));
    }
  };

  const toggleAutoClaim = async (enabled: boolean) => {
    try {
      await setAutoClaim(enabled);
      setSettings((prev) => (prev ? { ...prev, autoClaim: enabled } : prev));
      setNotice(
        enabled
          ? "自动领取已开启：仅对已授权账号生效"
          : "自动领取已关闭",
      );
    } catch (error) {
      setNotice(String(error));
    }
  };

  const applyHotkey = async () => {
    try {
      const status = await hotkeySet(hotkeyInput, hotkeyEnabled);
      setHotkey(status);
      setNotice(
        status.enabled
          ? `热键已生效：${status.accelerator}（呼出剪贴板浮窗）`
          : "热键已停用",
      );
    } catch (error) {
      setNotice(String(error));
    }
  };

  const saveUpdateEndpoint = async () => {
    try {
      await updateSettingsSet(updateEndpoint);
      setNotice(
        updateEndpoint.trim()
          ? "更新源已保存"
          : "更新源已清空（自动更新停用）",
      );
    } catch (error) {
      setNotice(String(error));
    }
  };

  const checkUpdate = async () => {
    setUpdateBusy(true);
    try {
      setUpdateStatus(await updateCheck());
    } catch (error) {
      setNotice(String(error));
    } finally {
      setUpdateBusy(false);
    }
  };

  const installUpdate = async () => {
    if (
      !(await confirm({
        title: "安装更新",
        message: "下载并安装新版本？安装完成后应用会自动重启。",
        confirmLabel: "安装",
      }))
    )
      return;
    setUpdateBusy(true);
    try {
      const message = await updateInstall();
      setNotice(message);
    } catch (error) {
      setNotice(String(error));
    } finally {
      setUpdateBusy(false);
    }
  };

  const revoke = async (accountId: number, label: string) => {
    if (
      !(await confirm({
        title: "撤销授权",
        message: `撤销「${label}」的自动领取授权？`,
        confirmLabel: "撤销",
        danger: true,
      }))
    )
      return;
    try {
      await accountRevoke(accountId);
      await loadPlatforms();
      setNotice("已撤销授权");
    } catch (error) {
      setNotice(String(error));
    }
  };

  const doExport = async () => {
    try {
      const path = await exportData();
      setExportPath(path);
      setNotice("已导出 JSON（不含任何登录凭证）");
    } catch (error) {
      setNotice(String(error));
    }
  };

  const doClear = async () => {
    if (confirmText !== "清除") return;
    try {
      await clearData();
      setConfirmText("");
      setExportPath(null);
      setNotice("本地数据与摘要 key 已清除");
      await loadPlatforms();
      const data = await getQuotaSettings();
      setSettings(data);
    } catch (error) {
      setNotice(String(error));
    }
  };

  return (
    <section className="page">
      <header className="page-header">
        <div>
          <h1>设置</h1>
          <p>平台开关、通知、开机自启与数据管理</p>
        </div>
      </header>

      {notice && <div className="banner info">{notice}</div>}

      <section className="settings-section">
        <h2 className="group-title">通知</h2>
        <label className="toggle-row">
          <span>
            系统通知
            <small>托盘常驻时窗口隐藏也会提醒；应用内通知中心始终记录</small>
          </span>
          <input
            type="checkbox"
            checked={settings?.systemNotify ?? true}
            onChange={(event) => void toggleSystemNotify(event.target.checked)}
          />
        </label>
      </section>

      <section className="settings-section">
        <h2 className="group-title">启动</h2>
        <label className="toggle-row">
          <span>
            开机自启
            <small>默认关闭；开启后登录系统时自动启动 AiPlatform</small>
          </span>
          <input
            type="checkbox"
            checked={settings?.autostart ?? false}
            onChange={(event) => void toggleAutostart(event.target.checked)}
          />
        </label>
      </section>

      <section className="settings-section">
        <h2 className="group-title">自动领取</h2>
        <label className="toggle-row">
          <span>
            后台自动领取
            <small>
              默认关闭；开启后每分钟检查已授权账号，失败按 1/5/15 分钟退避重试，每日最多 6
              次、23:30 后停止；遇风控立即降级为仅监控
            </small>
          </span>
          <input
            type="checkbox"
            checked={settings?.autoClaim ?? false}
            onChange={(event) => void toggleAutoClaim(event.target.checked)}
          />
        </label>
        <div className="platform-toggle-list">
          {platforms
            .flatMap((platform) =>
              platform.accounts
                .filter((account) => account.consentAt)
                .map((account) => ({ platform, account })),
            )
            .map(({ platform, account }) => (
              <div className="toggle-row compact" key={account.id}>
                <span>
                  {platform.name} · {account.label}
                  <small>
                    授权于 {formatDateTime(account.consentAt ?? "")}
                  </small>
                </span>
                <button
                  className="btn danger small"
                  onClick={() => void revoke(account.id, account.label)}
                >
                  撤销
                </button>
              </div>
            ))}
          {platforms.every((platform) =>
            platform.accounts.every((account) => !account.consentAt),
          ) && (
            <p className="hint">
              尚无授权账号：在额度管家页对支持自动领取的平台完成授权披露后出现。
            </p>
          )}
        </div>
      </section>

      <section className="settings-section">
        <h2 className="group-title">全局热键</h2>
        <p className="hint">
          默认 Ctrl+Alt+Space：呼出剪贴板浮窗（读取当前剪贴板，可一键在已收录应用间打开）。格式如
          Ctrl+Alt+Space 或 Alt+Q；若提示被占用请换一组组合。
        </p>
        <div className="hotkey-row">
          <input
            value={hotkeyInput}
            onChange={(event) => setHotkeyInput(event.target.value)}
            placeholder="Ctrl+Alt+Space"
          />
          <label className="checkbox">
            <input
              type="checkbox"
              checked={hotkeyEnabled}
              onChange={(event) => setHotkeyEnabled(event.target.checked)}
            />
            启用
          </label>
          <button className="btn primary" onClick={() => void applyHotkey()}>
            应用
          </button>
        </div>
        {hotkey && (
          <p className="hint">
            当前状态：
            {hotkey.enabled
              ? hotkey.registered
                ? `已注册 ${hotkey.accelerator}`
                : `未生效（${hotkey.error ?? "未注册"}）`
              : "已停用"}
          </p>
        )}
      </section>

      <section className="settings-section">
        <h2 className="group-title">平台开关</h2>
        <p className="hint">关闭的平台不参与今日待领计数与托盘提示。</p>
        <div className="platform-toggle-list">
          {platforms.map((platform) => (
            <label className="toggle-row compact" key={platform.id}>
              <span>
                {platform.name}
                <small>{platform.groupCode} 组 · {platform.accounts.length} 个账号</small>
              </span>
              <input
                type="checkbox"
                checked={platform.enabled}
                onChange={(event) =>
                  void togglePlatform(platform, event.target.checked)
                }
              />
            </label>
          ))}
        </div>
      </section>

      <section className="settings-section">
        <h2 className="group-title">软件更新</h2>
        <p className="hint">
          填写 latest.json 的地址（签名校验通过才会安装）。未配置时自动更新停用，可从发布页手动下载安装包。
        </p>
        <div className="hotkey-row">
          <input
            value={updateEndpoint}
            onChange={(event) => setUpdateEndpoint(event.target.value)}
            placeholder="https://…/latest.json"
          />
          <button className="btn ghost" onClick={() => void saveUpdateEndpoint()}>
            保存
          </button>
          <button
            className="btn primary"
            disabled={updateBusy}
            onClick={() => void checkUpdate()}
          >
            {updateBusy ? "检查中…" : "检查更新"}
          </button>
        </div>
        {updateStatus && (
          <p className="hint">
            当前版本 v{updateStatus.currentVersion}：
            {!updateStatus.configured
              ? "未配置更新源"
              : updateStatus.error
                ? `检查失败（${updateStatus.error}）`
                : updateStatus.available
                  ? `发现新版本 v${updateStatus.version}`
                  : "已是最新版本"}
          </p>
        )}
        {updateStatus?.available && (
          <>
            {updateStatus.notes && (
              <p className="hint">更新说明：{updateStatus.notes}</p>
            )}
            <button
              className="btn primary"
              disabled={updateBusy}
              onClick={() => void installUpdate()}
            >
              下载并安装 v{updateStatus.version}
            </button>
          </>
        )}
      </section>

      <section className="settings-section">
        <h2 className="group-title">数据</h2>
        <div className="settings-actions">
          <button className="btn ghost" onClick={() => void doExport()}>
            导出 JSON
          </button>
          <span className="hint">
            导出账号、余额、到期、收藏与设置；不含凭证与登录态。
          </span>
        </div>
        {exportPath && <p className="hint">已写入：{exportPath}</p>}
        <div className="danger-zone">
          <p className="empty-title">清除本地数据</p>
          <p className="hint">
            删除全部账号、余额、到期事项、通知、收藏、资讯缓存与已保存的摘要 key（平台清单保留）。此操作不可恢复。
          </p>
          <div className="clear-row">
            <input
              value={confirmText}
              onChange={(event) => setConfirmText(event.target.value)}
              placeholder="输入「清除」以确认"
            />
            <button
              className="btn danger"
              disabled={confirmText !== "清除"}
              onClick={() => void doClear()}
            >
              执行清除
            </button>
          </div>
        </div>
      </section>

      {confirmDialog}
    </section>
  );
}
