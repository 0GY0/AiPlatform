import { useEffect, useState } from "react";
import { NavLink, Route, Routes } from "react-router-dom";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import BrandMark from "./components/BrandMark";
import NavIcon from "./components/NavIcon";
import CalendarPage from "./pages/calendar";
import ClipboardPage from "./pages/clipboard";
import FavoritesPage from "./pages/favorites";
import HomePage from "./pages/home";
import LauncherPage from "./pages/launcher";
import ModelsPage from "./pages/models";
import NotificationsPage from "./pages/notifications";
import QuotaPage from "./pages/quota";
import SettingsPage from "./pages/settings";
import { NAV_ITEMS } from "./pages/registry";
import { getAppInfo } from "./ipc/app";
import { getUnreadCount } from "./ipc/quota";
import "./App.css";

function windowLabel(): string {
  try {
    return getCurrentWindow().label;
  } catch {
    return "main";
  }
}

export default function App() {
  return windowLabel() === "clipboard" ? <ClipboardPage /> : <MainApp />;
}

function MainApp() {
  const [version, setVersion] = useState<string | null>(null);
  const [unread, setUnread] = useState(0);

  useEffect(() => {
    let alive = true;
    getAppInfo()
      .then((info) => {
        if (alive) setVersion(info.version);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    let alive = true;
    const update = () => {
      getUnreadCount()
        .then((count) => {
          if (alive) setUnread(count);
        })
        .catch(() => {});
    };
    update();
    const unlisten = listen("notifications-changed", update);
    return () => {
      alive = false;
      void unlisten.then((fn) => fn());
    };
  }, []);

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <BrandMark size={30} />
          <span className="brand-text">
            <span className="brand-name">AiPlatform</span>
            <span className="brand-sub">AI 工作台</span>
          </span>
        </div>
        <nav className="sidebar-nav">
          {NAV_ITEMS.map((item) => (
            <NavLink
              key={item.key}
              to={item.path}
              end={item.path === "/"}
              className={({ isActive }) =>
                isActive ? "nav-item active" : "nav-item"
              }
            >
              <NavIcon name={item.key} />
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-tools">
          <NavLink
            to="/notifications"
            className={({ isActive }) =>
              isActive ? "nav-item active" : "nav-item"
            }
          >
            <NavIcon name="notifications" />
            通知
            {unread > 0 && <span className="count-badge">{unread}</span>}
          </NavLink>
        </div>
        <footer className="sidebar-footer">
          <span>v{version ?? "—"}</span>
          <span>P8</span>
        </footer>
      </aside>
      <main className="content">
        <Routes>
          <Route path="/" element={<HomePage />} />
          <Route path="/favorites" element={<FavoritesPage />} />
          <Route path="/models" element={<ModelsPage />} />
          <Route path="/quota" element={<QuotaPage />} />
          <Route path="/calendar" element={<CalendarPage />} />
          <Route path="/launcher" element={<LauncherPage />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/notifications" element={<NotificationsPage />} />
        </Routes>
      </main>
    </div>
  );
}
