import { useCallback, useEffect, useMemo, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  clipboardHide,
  clipboardPeek,
  launcherLaunch,
  launcherList,
  type LauncherApp,
} from "../../ipc/launcher";

export default function ClipboardPage() {
  const [text, setText] = useState("");
  const [apps, setApps] = useState<LauncherApp[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<number | null>(null);

  const reload = useCallback(() => {
    clipboardPeek()
      .then((value) => {
        setText(value);
        setError(null);
      })
      .catch((err) => setError(String(err)));
  }, []);

  useEffect(() => {
    reload();
    launcherList()
      .then((list) => setApps(list.slice(0, 8)))
      .catch(() => {});
    const current = getCurrentWindow();
    const unlistenFocus = current.onFocusChanged(({ payload }) => {
      if (payload) reload();
      else void clipboardHide();
    });
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") void clipboardHide();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      void unlistenFocus.then((fn) => fn());
      window.removeEventListener("keydown", onKey);
    };
  }, [reload]);

  const preview = useMemo(() => {
    const trimmed = text.trim();
    if (!trimmed) return "";
    return trimmed.length > 4000 ? `${trimmed.slice(0, 4000)}…` : trimmed;
  }, [text]);

  const openIn = async (app: LauncherApp) => {
    setBusy(app.id);
    try {
      await launcherLaunch(app.id);
      await clipboardHide();
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="float-window">
      <header className="float-head" data-tauri-drag-region>
        <span className="float-title">剪贴板速递</span>
        <button className="icon-btn" onClick={() => void clipboardHide()}>
          关闭
        </button>
      </header>
      <p className="float-hint">
        已读取当前剪贴板；选择应用后内容保留在剪贴板，可在应用内直接粘贴。
      </p>
      {error && <div className="banner error">{error}</div>}
      {text.trim() === "" && !error && (
        <p className="hint">剪贴板为空：先复制一段文本，再按热键呼出。</p>
      )}
      {preview && <textarea className="float-text" readOnly value={preview} />}
      {apps.length > 0 && (
        <div className="float-apps">
          {apps.map((app) => (
            <button
              key={app.id}
              className="chip"
              disabled={busy !== null}
              onClick={() => void openIn(app)}
              title={app.path}
            >
              {app.name}
            </button>
          ))}
        </div>
      )}
      {apps.length === 0 && (
        <p className="hint">
          启动器还没有收录应用：到「启动器」页扫描后，这里会出现一键打开入口。
        </p>
      )}
    </div>
  );
}
