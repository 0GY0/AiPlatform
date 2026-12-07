import { useCallback, useEffect, useMemo, useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  listFavorites,
  removeFavorite,
  updateFavorite,
  type Favorite,
} from "../../ipc/news";
import { formatDateTime } from "../../lib/format";

export default function FavoritesPage() {
  const [items, setItems] = useState<Favorite[]>([]);
  const [query, setQuery] = useState("");
  const [editing, setEditing] = useState<number | null>(null);
  const [tagsDraft, setTagsDraft] = useState("");
  const [noteDraft, setNoteDraft] = useState("");
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setItems(await listFavorites());
    } catch (err) {
      setError(String(err));
    }
  }, []);

  useEffect(() => {
    let alive = true;
    listFavorites()
      .then((rows) => {
        if (alive) setItems(rows);
      })
      .catch((err) => {
        if (alive) setError(String(err));
      });
    return () => {
      alive = false;
    };
  }, []);

  const filtered = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return items;
    return items.filter((item) =>
      [item.title, item.summary, item.note, ...item.tags]
        .join(" ")
        .toLowerCase()
        .includes(keyword),
    );
  }, [items, query]);

  const startEdit = (item: Favorite) => {
    setEditing(item.id);
    setTagsDraft(item.tags.join(", "));
    setNoteDraft(item.note);
  };

  const saveEdit = async (id: number) => {
    try {
      const tags = tagsDraft
        .split(/[,，]/)
        .map((tag) => tag.trim())
        .filter(Boolean);
      await updateFavorite(id, tags, noteDraft);
      setEditing(null);
      await load();
    } catch (err) {
      setError(String(err));
    }
  };

  const remove = async (id: number) => {
    try {
      await removeFavorite(id);
      await load();
    } catch (err) {
      setError(String(err));
    }
  };

  const open = (url: string) => {
    void openUrl(url).catch((err) => setError(String(err)));
  };

  return (
    <section className="page">
      <header className="page-header">
        <div>
          <h1>收藏</h1>
          <p>快照持久化，资讯缓存清理后依然保留</p>
        </div>
        <input
          className="search"
          placeholder="搜索标题 / 摘要 / 标签 / 备注"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </header>
      {error && <div className="banner error">{error}</div>}
      {filtered.length === 0 ? (
        <div className="empty-panel">
          <p className="empty-title">
            {items.length === 0 ? "还没有收藏" : "没有匹配的收藏"}
          </p>
          <p className="hint">在资讯首页点击「收藏」即可加入，快照独立于 7 天资讯缓存。</p>
        </div>
      ) : (
        <ul className="favorite-list">
          {filtered.map((item) => (
            <li className="favorite-card" key={item.id}>
              <div className="favorite-head">
                <button className="news-title" onClick={() => open(item.url)}>
                  {item.title}
                </button>
                <span className="mini-tag">
                  {formatDateTime(item.savedAt)} 收藏
                </span>
              </div>
              <div className="news-meta">
                <span>{item.source}</span>
                {item.publishedAt && (
                  <span>{formatDateTime(item.publishedAt)} 发布</span>
                )}
              </div>
              {item.summary && <p className="news-summary">{item.summary}</p>}
              {item.tags.length > 0 && editing !== item.id && (
                <div className="tag-row">
                  {item.tags.map((tag) => (
                    <span className="tag" key={tag}>
                      {tag}
                    </span>
                  ))}
                </div>
              )}
              {item.note && editing !== item.id && (
                <p className="favorite-note">{item.note}</p>
              )}
              {editing === item.id ? (
                <div className="favorite-edit">
                  <input
                    value={tagsDraft}
                    onChange={(event) => setTagsDraft(event.target.value)}
                    placeholder="标签，用逗号分隔"
                  />
                  <textarea
                    value={noteDraft}
                    onChange={(event) => setNoteDraft(event.target.value)}
                    placeholder="备注"
                    rows={2}
                  />
                  <div className="edit-actions">
                    <button
                      className="btn primary small"
                      onClick={() => void saveEdit(item.id)}
                    >
                      保存
                    </button>
                    <button
                      className="btn ghost small"
                      onClick={() => setEditing(null)}
                    >
                      取消
                    </button>
                  </div>
                </div>
              ) : (
                <div className="card-actions">
                  <button
                    className="btn ghost small"
                    onClick={() => startEdit(item)}
                  >
                    编辑标签/备注
                  </button>
                  <button
                    className="btn danger small"
                    onClick={() => void remove(item.id)}
                  >
                    取消收藏
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
