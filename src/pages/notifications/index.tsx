import { useCallback, useEffect, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  getNotifications,
  markNotificationsRead,
  type NotificationItem,
} from "../../ipc/quota";
import { formatDateTime } from "../../lib/format";

export default function NotificationsPage() {
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems(await getNotifications());
    } catch (err) {
      setError(String(err));
    }
  }, []);

  useEffect(() => {
    let alive = true;
    getNotifications()
      .then((rows) => {
        if (alive) setItems(rows);
      })
      .catch((err) => {
        if (alive) setError(String(err));
      });
    const unlisten = listen("notifications-changed", () => {
      void load();
    });
    return () => {
      alive = false;
      void unlisten.then((fn) => fn());
    };
  }, [load]);

  const markOne = async (item: NotificationItem) => {
    if (item.readAt) return;
    try {
      await markNotificationsRead(item.id);
      await load();
    } catch (err) {
      setError(String(err));
    }
  };

  const markAll = async () => {
    try {
      await markNotificationsRead(null);
      await load();
    } catch (err) {
      setError(String(err));
    }
  };

  const unread = items.filter((item) => !item.readAt).length;

  return (
    <section className="page">
      <header className="page-header">
        <div>
          <h1>通知</h1>
          <p>到期提醒与应用内通知 · 托盘常驻时也会系统通知</p>
        </div>
        <div className="home-actions">
          <span className="mini-tag">{unread} 条未读</span>
          <button
            className="btn ghost"
            disabled={unread === 0}
            onClick={() => void markAll()}
          >
            全部已读
          </button>
        </div>
      </header>
      {error && <div className="banner error">{error}</div>}
      {items.length === 0 ? (
        <div className="empty-panel">
          <p className="empty-title">暂无通知</p>
          <p className="hint">到期事项触发提醒后会出现在这里。</p>
        </div>
      ) : (
        <ul className="notification-list">
          {items.map((item) => (
            <li
              className={`notification-card ${item.readAt ? "" : "unread"}`}
              key={item.id}
              onClick={() => void markOne(item)}
            >
              <div className="notification-head">
                <span className="notification-title">{item.title}</span>
                <span className="mini-tag">
                  {formatDateTime(item.createdAt)}
                </span>
              </div>
              <p className="notification-body">{item.body}</p>
              {!item.readAt && <span className="unread-dot" />}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
