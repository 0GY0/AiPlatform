import { useCallback, useEffect, useMemo, useState } from "react";
import {
  launcherAdd,
  launcherLaunch,
  launcherList,
  launcherRemove,
  launcherScan,
  type LauncherApp,
} from "../../ipc/launcher";
import { formatDateTime } from "../../lib/format";
import ModelPicks from "../../components/ModelPicks";
import { useConfirm } from "../../components/ConfirmDialog";

export default function LauncherPage() {
  const [apps, setApps] = useState<LauncherApp[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const { confirm, dialog: confirmDialog } = useConfirm();
  const [form, setForm] = useState<{ name: string; path: string } | null>(null);

  const load = useCallback(async () => {
    try {
      setApps(await launcherList());
    } catch (error) {
      setNotice(String(error));
    }
  }, []);

  useEffect(() => {
    let alive = true;
    launcherList()
      .then((next) => {
        if (alive) setApps(next);
      })
      .catch((error) => {
        if (alive) setNotice(String(error));
      });
    const timer = window.setInterval(() => {
      launcherList()
        .then((next) => {
          if (alive) setApps(next);
        })
        .catch(() => {});
    }, 10000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const groups = useMemo(() => {
    const scanned = apps.filter((app) => app.source === "scan");
    const manual = apps.filter((app) => app.source === "manual");
    return [
      { title: "扫描发现", items: scanned },
      { title: "手动添加", items: manual },
    ].filter((group) => group.items.length > 0);
  }, [apps]);

  const scan = async () => {
    setBusy("scan");
    try {
      const result = await launcherScan();
      await load();
      setNotice(
        result.found === 0
          ? "未发现 AI 应用：可检查开始菜单快捷方式或手动添加路径"
          : `扫描完成：发现 ${result.found} 个，新增 ${result.added} 个`,
      );
    } catch (error) {
      setNotice(String(error));
    } finally {
      setBusy(null);
    }
  };

  const launch = async (app: LauncherApp) => {
    setBusy(`launch:${app.id}`);
    try {
      await launcherLaunch(app.id);
      await load();
    } catch (error) {
      setNotice(String(error));
    } finally {
      setBusy(null);
    }
  };

  const save = async () => {
    if (!form) return;
    try {
      await launcherAdd(form.name, form.path);
      setForm(null);
      await load();
      setNotice("已添加应用");
    } catch (error) {
      setNotice(String(error));
    }
  };

  const remove = async (app: LauncherApp) => {
    if (
      !(await confirm({
        title: "移除应用",
        message: `从启动器移除「${app.name}」？（不会卸载软件）`,
        confirmLabel: "移除",
        danger: true,
      }))
    )
      return;
    try {
      await launcherRemove(app.id);
      await load();
    } catch (error) {
      setNotice(String(error));
    }
  };

  return (
    <section className="page">
      <header className="page-header">
        <div>
          <h1>启动器</h1>
          <p>扫描本机 AI 应用、查看运行状态、一键启动；热键呼出剪贴板浮窗</p>
        </div>
        <div className="home-actions">
          <button className="btn ghost" onClick={() => setForm({ name: "", path: "" })}>
            手动添加
          </button>
          <button
            className="btn primary"
            disabled={busy !== null}
            onClick={() => void scan()}
          >
            {busy === "scan" ? "扫描中…" : "扫描本机应用"}
          </button>
        </div>
      </header>

      {notice && <div className="banner info">{notice}</div>}

      <ModelPicks title="启动前参考 · 当前场景性价比模型" />

      {apps.length === 0 && (
        <div className="empty-panel">
          <p className="empty-title">还没有收录应用</p>
          <p className="hint">
            点击「扫描本机应用」从开始菜单与常见安装目录发现 AI 工具；也可手动添加 exe / lnk
            路径。应用列表与启动记录仅保存在本地。
          </p>
        </div>
      )}

      {groups.map((group) => (
        <section className="launcher-group" key={group.title}>
          <h2 className="group-title">
            {group.title} · {group.items.length}
          </h2>
          <div className="launcher-grid">
            {group.items.map((app) => (
              <article className="launcher-card" key={app.id}>
                <div className="launcher-head">
                  <span className="launcher-name">{app.name}</span>
                  {app.platformId && (
                    <span className="mini-tag">{app.platformId}</span>
                  )}
                  {app.running === true && (
                    <span className="run-dot on">运行中</span>
                  )}
                  {app.running === false && (
                    <span className="run-dot">未运行</span>
                  )}
                </div>
                <p className="launcher-path" title={app.path}>
                  {app.path}
                </p>
                <p className="news-meta">
                  <span>{app.kind.toUpperCase()}</span>
                  {app.lastLaunchedAt && (
                    <span>上次启动 {formatDateTime(app.lastLaunchedAt)}</span>
                  )}
                </p>
                <div className="launcher-actions">
                  <button
                    className="btn primary small"
                    disabled={busy !== null}
                    onClick={() => void launch(app)}
                  >
                    {busy === `launch:${app.id}` ? "启动中…" : "启动"}
                  </button>
                  <button
                    className="btn danger small"
                    onClick={() => void remove(app)}
                  >
                    移除
                  </button>
                </div>
              </article>
            ))}
          </div>
        </section>
      ))}

      {form && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal narrow">
            <header className="modal-head">
              <h2>手动添加应用</h2>
              <button className="icon-btn" onClick={() => setForm(null)}>
                关闭
              </button>
            </header>
            <div className="modal-body">
              <label className="field">
                <span>显示名称（可留空）</span>
                <input
                  value={form.name}
                  onChange={(event) =>
                    setForm({ ...form, name: event.target.value })
                  }
                  placeholder="例如：Qoder CN"
                />
              </label>
              <label className="field">
                <span>exe / lnk / url 完整路径</span>
                <input
                  value={form.path}
                  onChange={(event) =>
                    setForm({ ...form, path: event.target.value })
                  }
                  placeholder="C:\\Users\\...\\App.exe"
                />
              </label>
            </div>
            <footer className="modal-foot">
              <button className="btn ghost" onClick={() => setForm(null)}>
                取消
              </button>
              <button
                className="btn primary"
                disabled={!form.path.trim()}
                onClick={() => void save()}
              >
                保存
              </button>
            </footer>
          </div>
        </div>
      )}

      {confirmDialog}
    </section>
  );
}
