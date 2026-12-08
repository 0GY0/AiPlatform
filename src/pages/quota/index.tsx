import { useCallback, useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  accountAdd,
  accountCampaigns,
  accountConsent,
  accountDelete,
  accountRevoke,
  accountUpdate,
  adapterProbe,
  claimAll,
  claimNow,
  claimToggle,
  getQuotaOverview,
  refreshBalance,
  snapshotAdd,
  type AdapterCampaign,
  type AdapterProbe,
  type ClaimRun,
  type QuotaAccount,
  type QuotaOverview,
  type QuotaPlatform,
} from "../../ipc/quota";
import { formatDateTime } from "../../lib/format";
import ModelPicks from "../../components/ModelPicks";
import { useConfirm } from "../../components/ConfirmDialog";
import {
  launcherLaunch,
  launcherList,
  type LauncherApp,
} from "../../ipc/launcher";

const GROUP_LABELS: Record<string, string> = {
  A: "AI 编程",
  B: "大厂助手",
  C: "创作会员",
};

const HEALTH_LABELS: Record<string, string> = {
  ok: "适配器正常",
  degraded: "降级 · 仅监控",
  down: "登录态失效",
};

const CAMPAIGN_LABELS: Record<string, string> = {
  claimable: "可领取",
  claimed: "已领取",
  unavailable: "不可领",
};

interface AccountFormState {
  mode: "add" | "edit";
  platformId: string;
  account: QuotaAccount | null;
  label: string;
  dailyClaim: boolean;
  enabled: boolean;
}

interface SnapshotFormState {
  account: QuotaAccount;
  amount: string;
  unit: string;
  expiresOn: string;
  note: string;
}

interface ConsentFormState {
  platform: QuotaPlatform;
  account: QuotaAccount;
  probe: AdapterProbe | null;
  agreed: boolean;
}

export default function QuotaPage() {
  const navigate = useNavigate();
  const [overview, setOverview] = useState<QuotaOverview | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [accountForm, setAccountForm] = useState<AccountFormState | null>(null);
  const [snapshotForm, setSnapshotForm] = useState<SnapshotFormState | null>(null);
  const [consentForm, setConsentForm] = useState<ConsentFormState | null>(null);
  const [campaigns, setCampaigns] = useState<Record<number, AdapterCampaign[]>>(
    {},
  );
  const [busy, setBusy] = useState<string | null>(null);
  const [runs, setRuns] = useState<ClaimRun[] | null>(null);
  const [apps, setApps] = useState<LauncherApp[]>([]);
  const { confirm, dialog: confirmDialog } = useConfirm();

  const load = useCallback(async () => {
    try {
      setOverview(await getQuotaOverview());
    } catch (error) {
      setNotice(String(error));
    }
  }, []);

  useEffect(() => {
    let alive = true;
    getQuotaOverview()
      .then((next) => {
        if (alive) setOverview(next);
      })
      .catch((error) => {
        if (alive) setNotice(String(error));
      });
    launcherList()
      .then((list) => {
        if (alive) setApps(list);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const platforms = useMemo(() => overview?.platforms ?? [], [overview]);
  const groups = useMemo(() => {
    const byGroup = new Map<string, QuotaPlatform[]>();
    for (const platform of platforms) {
      const list = byGroup.get(platform.groupCode) ?? [];
      list.push(platform);
      byGroup.set(platform.groupCode, list);
    }
    return [...byGroup.entries()];
  }, [platforms]);

  const clientByPlatform = useMemo(() => {
    const map = new Map<string, LauncherApp>();
    for (const app of apps) {
      if (app.platformId && !map.has(app.platformId)) {
        map.set(app.platformId, app);
      }
    }
    return map;
  }, [apps]);

  const launchClient = async (platform: QuotaPlatform, app: LauncherApp) => {
    setBusy(`launch:${platform.id}`);
    try {
      await launcherLaunch(app.id);
      setNotice(`已启动 ${app.name}，请在客户端内手动签到 / 领取`);
    } catch (error) {
      setNotice(String(error));
    } finally {
      setBusy(null);
    }
  };

  const pendingItems = useMemo(
    () =>
      platforms
        .filter((platform) => platform.enabled)
        .flatMap((platform) =>
          platform.accounts
            .filter(
              (account) =>
                account.dailyClaim && account.enabled && !account.claimedToday,
            )
            .map((account) => ({ platform, account })),
        ),
    [platforms],
  );

  const toggleClaim = async (account: QuotaAccount) => {
    try {
      await claimToggle(account.id, !account.claimedToday);
      await load();
    } catch (error) {
      setNotice(String(error));
    }
  };

  const removeAccount = async (account: QuotaAccount) => {
    if (
      !(await confirm({
        title: "删除账号",
        message: `删除账号「${account.label}」及其余额记录？`,
        confirmLabel: "删除",
        danger: true,
      }))
    )
      return;
    try {
      await accountDelete(account.id);
      await load();
    } catch (error) {
      setNotice(String(error));
    }
  };

  const saveAccount = async (form: AccountFormState) => {
    try {
      if (form.mode === "add") {
        await accountAdd(form.platformId, form.label, form.dailyClaim);
      } else if (form.account) {
        await accountUpdate(
          form.account.id,
          form.label,
          form.dailyClaim,
          form.enabled,
        );
      }
      setAccountForm(null);
      await load();
      setNotice("已保存账号");
    } catch (error) {
      setNotice(String(error));
    }
  };

  const saveSnapshot = async (form: SnapshotFormState) => {
    const parsed = form.amount.trim() === "" ? null : Number(form.amount);
    try {
      await snapshotAdd({
        accountId: form.account.id,
        amount: parsed != null && Number.isFinite(parsed) ? parsed : null,
        unit: form.unit,
        expiresOn: form.expiresOn.trim() || null,
        note: form.note,
      });
      setSnapshotForm(null);
      await load();
      setNotice("余额已记录");
    } catch (error) {
      setNotice(String(error));
    }
  };

  const probePlatform = async (platform: QuotaPlatform) => {
    setBusy(`probe:${platform.id}`);
    try {
      const probe = await adapterProbe(platform.id);
      setNotice(
        probe.ok
          ? `${platform.name} 登录态有效：${probe.label ?? "已登录"}`
          : `${platform.name}：${probe.error?.message ?? "检测失败"}`,
      );
      await load();
    } catch (error) {
      setNotice(String(error));
    } finally {
      setBusy(null);
    }
  };

  const openConsent = (platform: QuotaPlatform, account: QuotaAccount) => {
    setConsentForm({ platform, account, probe: null, agreed: false });
    adapterProbe(platform.id)
      .then((probe) =>
        setConsentForm((prev) =>
          prev && prev.account.id === account.id ? { ...prev, probe } : prev,
        ),
      )
      .catch((error) => setNotice(String(error)));
  };

  const confirmConsent = async (form: ConsentFormState) => {
    if (!form.probe?.ok || !form.agreed) return;
    try {
      await accountConsent(form.account.id, form.probe.userId ?? "");
      setConsentForm(null);
      await load();
      setNotice(`已授权 ${form.platform.name} · ${form.account.label} 自动领取`);
    } catch (error) {
      setNotice(String(error));
    }
  };

  const revokeConsent = async (account: QuotaAccount) => {
    if (
      !(await confirm({
        title: "撤销授权",
        message: `撤销「${account.label}」的自动领取授权？撤销后仅保留监控提醒。`,
        confirmLabel: "撤销",
        danger: true,
      }))
    )
      return;
    try {
      await accountRevoke(account.id);
      await load();
      setNotice("已撤销授权");
    } catch (error) {
      setNotice(String(error));
    }
  };

  const showCampaigns = async (account: QuotaAccount) => {
    setBusy(`campaigns:${account.id}`);
    try {
      const list = await accountCampaigns(account.id);
      setCampaigns((prev) => ({ ...prev, [account.id]: list }));
    } catch (error) {
      setNotice(
        typeof error === "object" && error && "message" in error
          ? String((error as { message: string }).message)
          : String(error),
      );
    } finally {
      setBusy(null);
    }
  };

  const runClaim = async (account: QuotaAccount, dryRun: boolean) => {
    if (
      !dryRun &&
      !(await confirm({
        title: "真实领取确认",
        message: `对「${account.label}」发起真实领取？这是写操作，可能违反平台服务条款，存在封号/限制风险。`,
        confirmLabel: "确认领取",
        danger: true,
      }))
    )
      return;
    setBusy(`claim:${account.id}:${dryRun}`);
    try {
      const run = await claimNow(account.id, dryRun);
      setRuns([run]);
      await load();
    } catch (error) {
      setNotice(String(error));
    } finally {
      setBusy(null);
    }
  };

  const runAll = async (dryRun: boolean) => {
    if (!dryRun) {
      const due = platforms
        .flatMap((platform) => platform.accounts)
        .filter(
          (account) =>
            account.consentAt && account.enabled && !account.claimedToday,
        );
      if (due.length === 0) {
        setNotice("没有已授权且今日待领的账号，无需发起真实领取。");
        return;
      }
      if (
        !(await confirm({
          title: "一键领取确认",
          message: `将对 ${due.length} 个已授权账号发起真实领取？这是写操作，可能违反平台服务条款，存在封号/限制风险。`,
          confirmLabel: "确认领取",
          danger: true,
        }))
      )
        return;
    }
    setBusy(`all:${dryRun}`);
    try {
      const list = await claimAll(dryRun);
      setRuns(list);
      await load();
    } catch (error) {
      setNotice(String(error));
    } finally {
      setBusy(null);
    }
  };

  const refresh = async (account: QuotaAccount) => {
    setBusy(`balance:${account.id}`);
    try {
      const report = await refreshBalance(account.id);
      setNotice(
        report.total != null
          ? `${account.label} 余额回读：${report.total}`
          : `${account.label} 余额已回读`,
      );
      await load();
    } catch (error) {
      setNotice(
        typeof error === "object" && error && "message" in error
          ? String((error as { message: string }).message)
          : String(error),
      );
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="page">
      <header className="page-header">
        <div>
          <h1>额度管家</h1>
          <p>余额与到期监控 · 已授权平台可自动领取（默认关闭，逐平台显式授权）</p>
        </div>
        <div className="home-actions">
          <button
            className="btn ghost"
            disabled={busy !== null}
            onClick={() => void runAll(true)}
          >
            全部模拟演练
          </button>
          <button
            className="btn primary"
            disabled={busy !== null}
            onClick={() => void runAll(false)}
          >
            一键领取（已授权）
          </button>
          <button
            className="btn ghost"
            onClick={() => {
              const first = platforms[0];
              if (!first) return;
              setAccountForm({
                mode: "add",
                platformId: first.id,
                account: null,
                label: "",
                dailyClaim: first.groupCode !== "C",
                enabled: true,
              });
            }}
          >
            添加账号
          </button>
        </div>
      </header>

      {notice && <div className="banner info">{notice}</div>}

      <div className="stats-row">
        <div className="stat-card">
          <span className="stat-num">{overview?.stats.todayPending ?? 0}</span>
          <span className="stat-label">今日待领</span>
        </div>
        <div className="stat-card">
          <span className="stat-num">{overview?.stats.upcoming7 ?? 0}</span>
          <span className="stat-label">7 天内到期</span>
        </div>
        <button
          className="stat-card stat-link"
          onClick={() => navigate("/notifications")}
        >
          <span className="stat-num">{overview?.stats.unread ?? 0}</span>
          <span className="stat-label">未读提醒 ↗</span>
        </button>
      </div>

      <ModelPicks title="额度性价比参考 · 本月额度可跑的模型" />

      {pendingItems.length > 0 && (
        <div className="pending-panel">
          <p className="empty-title">今日待领清单</p>
          <ul className="pending-list">
            {pendingItems.map(({ platform, account }) => (
              <li key={account.id}>
                <span>
                  {platform.name} · {account.label}
                </span>
                <button
                  className="btn primary small"
                  onClick={() => void toggleClaim(account)}
                >
                  标记已领
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {platforms.every((platform) => platform.accounts.length === 0) && (
        <div className="empty-panel">
          <p className="empty-title">还没有账号</p>
          <p className="hint">
            先添加你在用的平台账号，再记录余额快照与到期事项；收藏与提醒均在本地。
          </p>
        </div>
      )}

      {groups.map(([groupCode, groupPlatforms]) => (
        <section className="platform-group" key={groupCode}>
          <h2 className="group-title">
            {groupCode} · {GROUP_LABELS[groupCode] ?? groupCode}
          </h2>
          <div className="platform-grid">
            {groupPlatforms.map((platform) => (
              <article
                className={`platform-card ${platform.enabled ? "" : "disabled"}`}
                key={platform.id}
              >
                <div className="platform-head">
                  <span className="platform-name">{platform.name}</span>
                  <span className={`mini-tag health-${platform.health}`}>
                    {platform.adapterKind === "api"
                      ? HEALTH_LABELS[platform.health]
                      : "仅监控"}
                  </span>
                  <button
                    className="link-btn"
                    onClick={() => {
                      setAccountForm({
                        mode: "add",
                        platformId: platform.id,
                        account: null,
                        label: "",
                        dailyClaim: platform.groupCode !== "C",
                        enabled: true,
                      });
                    }}
                  >
                    添加账号
                  </button>
                </div>
                {platform.adapterKind === "api" && (
                  <div className="adapter-row">
                    <button
                      className="btn ghost small"
                      disabled={busy !== null}
                      onClick={() => void probePlatform(platform)}
                    >
                      {busy === `probe:${platform.id}`
                        ? "检测中…"
                        : "检测本机登录态"}
                    </button>
                    <span className="hint">
                      只读登录态 · 请求仅发往官方域名 · 凭证不出本机
                    </span>
                  </div>
                )}
                {(clientByPlatform.has(platform.id) || platform.activityUrl) && (
                  <div className="adapter-row">
                    {clientByPlatform.has(platform.id) && (
                      <button
                        className="btn primary small"
                        disabled={busy !== null}
                        onClick={() =>
                          void launchClient(
                            platform,
                            clientByPlatform.get(platform.id)!,
                          )
                        }
                      >
                        {busy === `launch:${platform.id}`
                          ? "启动中…"
                          : "打开客户端"}
                      </button>
                    )}
                    {platform.activityUrl && (
                      <button
                        className="btn ghost small"
                        onClick={() =>
                          void openUrl(platform.activityUrl).catch((error) =>
                            setNotice(String(error)),
                          )
                        }
                      >
                        去官网领取 / 查看
                      </button>
                    )}
                    <span className="hint">
                      {clientByPlatform.has(platform.id)
                        ? "启动本机客户端，手动签到 / 领取"
                        : "未检测到本机客户端 · 去官网手动领取"}
                    </span>
                  </div>
                )}
                {platform.accounts.length === 0 && (
                  <p className="hint">暂无账号</p>
                )}
                {platform.accounts.map((account) => (
                  <div className="account-row" key={account.id}>
                    <div className="account-main">
                      <div className="account-line">
                        <span className="account-label">{account.label}</span>
                        {account.dailyClaim && (
                          <button
                            className={`star ${account.claimedToday ? "on" : ""}`}
                            onClick={() => void toggleClaim(account)}
                          >
                            {account.claimedToday ? "已领" : "待领"}
                          </button>
                        )}
                        {platform.adapterKind === "api" && (
                          <span
                            className={`mini-tag ${account.consentAt ? "tag-ok" : "tag-warn"}`}
                          >
                            {account.consentAt ? "已授权" : "未授权"}
                          </span>
                        )}
                        {!account.enabled && (
                          <span className="mini-tag">已停用</span>
                        )}
                      </div>
                      <div className="news-meta">
                        {account.snapshot ? (
                          <>
                            <span>
                              {account.snapshot.amount ?? "—"}
                              {account.snapshot.unit
                                ? ` ${account.snapshot.unit}`
                                : ""}
                            </span>
                            {account.snapshot.expiresOn && (
                              <span>至 {account.snapshot.expiresOn}</span>
                            )}
                            <span>
                              {formatDateTime(account.snapshot.capturedAt)} 更新
                            </span>
                          </>
                        ) : (
                          <span>尚未记录余额</span>
                        )}
                      </div>
                    </div>
                    <div className="account-actions">
                      {platform.adapterKind === "api" &&
                        (account.consentAt ? (
                          <>
                            <button
                              className="btn ghost small"
                              disabled={busy !== null}
                              onClick={() => void showCampaigns(account)}
                            >
                              查看可领
                            </button>
                            <button
                              className="btn ghost small"
                              disabled={busy !== null}
                              onClick={() => void runClaim(account, true)}
                            >
                              模拟领取
                            </button>
                            <button
                              className="btn primary small"
                              disabled={busy !== null || account.claimedToday}
                              onClick={() => void runClaim(account, false)}
                            >
                              立即领取
                            </button>
                            <button
                              className="btn ghost small"
                              disabled={busy !== null}
                              onClick={() => void refresh(account)}
                            >
                              刷新余额
                            </button>
                            <button
                              className="btn danger small"
                              onClick={() => void revokeConsent(account)}
                            >
                              撤销授权
                            </button>
                          </>
                        ) : (
                          <button
                            className="btn primary small"
                            onClick={() => openConsent(platform, account)}
                          >
                            授权自动领取
                          </button>
                        ))}
                      <button
                        className="btn ghost small"
                        onClick={() =>
                          setSnapshotForm({
                            account,
                            amount:
                              account.snapshot?.amount != null
                                ? String(account.snapshot.amount)
                                : "",
                            unit: account.snapshot?.unit ?? "积分",
                            expiresOn: account.snapshot?.expiresOn ?? "",
                            note: "",
                          })
                        }
                      >
                        记录余额
                      </button>
                      <button
                        className="btn ghost small"
                        onClick={() =>
                          setAccountForm({
                            mode: "edit",
                            platformId: platform.id,
                            account,
                            label: account.label,
                            dailyClaim: account.dailyClaim,
                            enabled: account.enabled,
                          })
                        }
                      >
                        编辑
                      </button>
                      <button
                        className="btn danger small"
                        onClick={() => void removeAccount(account)}
                      >
                        删除
                      </button>
                    </div>
                    {campaigns[account.id] && (
                      <ul className="campaign-list">
                        {campaigns[account.id].map((campaign) => (
                          <li key={campaign.id}>
                            <span>{campaign.name}</span>
                            <span
                              className={`mini-tag ${
                                campaign.status === "claimable"
                                  ? "tag-ok"
                                  : campaign.status === "claimed"
                                    ? ""
                                    : "tag-warn"
                              }`}
                            >
                              {CAMPAIGN_LABELS[campaign.status] ??
                                campaign.status}
                            </span>
                            {campaign.amount != null && (
                              <span className="hint">+{campaign.amount}</span>
                            )}
                          </li>
                        ))}
                        {campaigns[account.id].length === 0 && (
                          <li className="hint">今日无活动</li>
                        )}
                      </ul>
                    )}
                  </div>
                ))}
              </article>
            ))}
          </div>
        </section>
      ))}

      {accountForm && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal narrow">
            <header className="modal-head">
              <h2>{accountForm.mode === "add" ? "添加账号" : "编辑账号"}</h2>
              <button className="icon-btn" onClick={() => setAccountForm(null)}>
                关闭
              </button>
            </header>
            <div className="modal-body">
              <label className="field">
                <span>平台</span>
                <select
                  value={accountForm.platformId}
                  disabled={accountForm.mode === "edit"}
                  onChange={(event) =>
                    setAccountForm({
                      ...accountForm,
                      platformId: event.target.value,
                    })
                  }
                >
                  {platforms.map((platform) => (
                    <option key={platform.id} value={platform.id}>
                      {platform.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>账号标签</span>
                <input
                  value={accountForm.label}
                  onChange={(event) =>
                    setAccountForm({ ...accountForm, label: event.target.value })
                  }
                  placeholder="例如：主账号"
                />
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={accountForm.dailyClaim}
                  onChange={(event) =>
                    setAccountForm({
                      ...accountForm,
                      dailyClaim: event.target.checked,
                    })
                  }
                />
                每日可领（进入今日清单与托盘计数）
              </label>
              {accountForm.mode === "edit" && (
                <label className="checkbox">
                  <input
                    type="checkbox"
                    checked={accountForm.enabled}
                    onChange={(event) =>
                      setAccountForm({
                        ...accountForm,
                        enabled: event.target.checked,
                      })
                    }
                  />
                  启用该账号
                </label>
              )}
            </div>
            <footer className="modal-foot">
              <button className="btn ghost" onClick={() => setAccountForm(null)}>
                取消
              </button>
              <button
                className="btn primary"
                disabled={!accountForm.label.trim()}
                onClick={() => void saveAccount(accountForm)}
              >
                保存
              </button>
            </footer>
          </div>
        </div>
      )}

      {snapshotForm && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal narrow">
            <header className="modal-head">
              <h2>记录余额 · {snapshotForm.account.label}</h2>
              <button className="icon-btn" onClick={() => setSnapshotForm(null)}>
                关闭
              </button>
            </header>
            <div className="modal-body">
              <label className="field">
                <span>数量</span>
                <input
                  type="number"
                  value={snapshotForm.amount}
                  onChange={(event) =>
                    setSnapshotForm({
                      ...snapshotForm,
                      amount: event.target.value,
                    })
                  }
                  placeholder="例如 1200"
                />
              </label>
              <label className="field">
                <span>单位</span>
                <input
                  value={snapshotForm.unit}
                  onChange={(event) =>
                    setSnapshotForm({ ...snapshotForm, unit: event.target.value })
                  }
                  placeholder="积分 / 次数 / tokens"
                />
              </label>
              <label className="field">
                <span>有效期至（可选）</span>
                <input
                  type="date"
                  value={snapshotForm.expiresOn}
                  onChange={(event) =>
                    setSnapshotForm({
                      ...snapshotForm,
                      expiresOn: event.target.value,
                    })
                  }
                />
              </label>
              <label className="field">
                <span>备注（可选）</span>
                <input
                  value={snapshotForm.note}
                  onChange={(event) =>
                    setSnapshotForm({ ...snapshotForm, note: event.target.value })
                  }
                  placeholder="例如：本月赠送"
                />
              </label>
            </div>
            <footer className="modal-foot">
              <button
                className="btn ghost"
                onClick={() => setSnapshotForm(null)}
              >
                取消
              </button>
              <button
                className="btn primary"
                onClick={() => void saveSnapshot(snapshotForm)}
              >
                保存记录
              </button>
            </footer>
          </div>
        </div>
      )}

      {consentForm && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal narrow">
            <header className="modal-head">
              <h2>
                授权自动领取 · {consentForm.platform.name} ·{" "}
                {consentForm.account.label}
              </h2>
              <button
                className="icon-btn"
                onClick={() => setConsentForm(null)}
              >
                关闭
              </button>
            </header>
            <div className="modal-body">
              {consentForm.probe === null && <p className="hint">正在检测本机登录态…</p>}
              {consentForm.probe && !consentForm.probe.ok && (
                <div className="banner warn">
                  {consentForm.probe.error?.message ?? "登录态检测失败"}
                  ；请先在官方桌面客户端登录后再授权。
                </div>
              )}
              {consentForm.probe?.ok && (
                <p className="hint">
                  检测到登录态：{consentForm.probe.label ?? "已登录"}
                </p>
              )}
              <ul className="disclosure-list">
                <li>只读登录态：仅读取本机客户端登录态，不修改、不上传、不打印 token。</li>
                <li>数据不出本机：领取请求仅发往平台官方域名，凭证不进入仓库与日志。</li>
                <li>写操作风险：自动领取可能违反平台服务条款，存在封号 / 限制风险，由你自行承担。</li>
                <li>不绕过风控：遇到人机验证或风控拦截立即停止，并降级为仅监控提醒。</li>
                {consentForm.platform.id === "qoder_cn" && (
                  <li>
                    资格披露：Qoder 每日 100 Credits 自 2026-11-19 起仅面向 Pro
                    试用 / 付费订阅用户，免费档不具备领取资格（平台规则，非本工具限制）。
                  </li>
                )}
                <li>可随时撤销：撤销后自动领取立即停止，仅保留监控提醒。</li>
              </ul>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={consentForm.agreed}
                  onChange={(event) =>
                    setConsentForm({ ...consentForm, agreed: event.target.checked })
                  }
                />
                我已阅读以上披露，同意授权该账号自动领取
              </label>
            </div>
            <footer className="modal-foot">
              <button className="btn ghost" onClick={() => setConsentForm(null)}>
                取消
              </button>
              <button
                className="btn primary"
                disabled={!consentForm.agreed || !consentForm.probe?.ok}
                onClick={() => void confirmConsent(consentForm)}
              >
                确认授权
              </button>
            </footer>
          </div>
        </div>
      )}

      {runs && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal narrow">
            <header className="modal-head">
              <h2>{runs[0]?.dryRun ? "模拟演练结果（未发起写请求）" : "领取结果"}</h2>
              <button className="icon-btn" onClick={() => setRuns(null)}>
                关闭
              </button>
            </header>
            <div className="modal-body">
              {runs.length === 0 && (
                <p className="hint">没有已授权且到期的账号可执行。</p>
              )}
              {runs.map((run) => (
                <div className="run-result" key={`${run.accountId}-${run.dryRun}`}>
                  <p className="empty-title">
                    {run.platformId} · 账号 #{run.accountId}
                  </p>
                  {run.error && (
                    <p className="banner warn">
                      {run.error.message}（{run.error.code}）
                    </p>
                  )}
                  {run.note && <p className="hint">{run.note}</p>}
                  <ul className="campaign-list">
                    {run.outcomes.map((outcome) => (
                      <li key={outcome.campaignId}>
                        <span>{outcome.message}</span>
                        <span className="mini-tag">
                          {outcome.status === "claimed"
                            ? "已领取"
                            : outcome.status === "pending"
                              ? "待回查"
                              : "计划中"}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
            <footer className="modal-foot">
              <button className="btn primary" onClick={() => setRuns(null)}>
                知道了
              </button>
            </footer>
          </div>
        </div>
      )}

      {confirmDialog}
    </section>
  );
}
