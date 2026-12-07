import { useCallback, useEffect, useMemo, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useNavigate } from "react-router-dom";
import SettingsDialog from "../../components/SettingsDialog";
import { getModelsCached, type ModelEntry } from "../../ipc/models";
import { matchModelInText } from "../../lib/models";
import {
  CATEGORY_LABELS,
  formatDateTime,
  formatEditionDate,
  summarySourceLabel,
} from "../../lib/format";
import {
  addFavorite,
  applyPrepared,
  forceRefresh,
  getNewsState,
  removeFavorite,
  retryPrepare,
  type NewsItem,
  type NewsState,
} from "../../ipc/news";

const ALL = "all";

export default function HomePage() {
  const navigate = useNavigate();
  const [cachedModels, setCachedModels] = useState<ModelEntry[]>([]);
  const [state, setState] = useState<NewsState | null>(null);
  const [category, setCategory] = useState<string>(ALL);
  const [showSettings, setShowSettings] = useState(false);
  const [showCost, setShowCost] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setState(await getNewsState());
    } catch (error) {
      setNotice(String(error));
    }
  }, []);

  useEffect(() => {
    let alive = true;
    getNewsState()
      .then((next) => {
        if (alive) setState(next);
      })
      .catch((error) => {
        if (alive) setNotice(String(error));
      });
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const unlisten = listen("news-status", () => {
      void refresh();
    });
    return () => {
      void unlisten.then((fn) => fn());
    };
  }, [refresh]);

  useEffect(() => {
    let alive = true;
    getModelsCached()
      .then((next) => {
        if (alive && next) setCachedModels(next.payload.models);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 5000);
    return () => clearTimeout(timer);
  }, [notice]);

  const items = useMemo(() => state?.display?.items ?? [], [state]);
  const edition = state?.display ?? null;
  const categories = useMemo(() => {
    const codes = new Set(items.map((item) => item.category));
    return [...codes];
  }, [items]);
  const filtered =
    category === ALL ? items : items.filter((item) => item.category === category);
  const top = useMemo(
    () => [...items].sort((a, b) => b.heat - a.heat).slice(0, 3),
    [items],
  );

  const linkedModel = (item: NewsItem): ModelEntry | null =>
    cachedModels.length
      ? matchModelInText(`${item.title} ${item.summary}`, cachedModels)
      : null;
  const openModel = (model: ModelEntry) =>
    navigate(`/models?q=${encodeURIComponent(model.name)}`);

  const preparing = (state?.phase ?? "idle") === "preparing";
  const failed = state?.phase === "failed";
  const prepared = Boolean(state?.preparedDate);

  const onRefresh = async () => {
    if (!state || preparing || busy) return;
    if (failed) {
      setBusy(true);
      try {
        await retryPrepare();
        setNotice("已重新开始制备");
      } catch (error) {
        setNotice(String(error));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (prepared) {
      setBusy(true);
      try {
        setState(await applyPrepared());
        setNotice("已应用新版（零消耗）");
      } catch (error) {
        setNotice(String(error));
      } finally {
        setBusy(false);
      }
      return;
    }
    if (state.forceUsedToday) {
      setNotice("今日强制刷新已达上限，明日启动将自动制备");
      return;
    }
    setShowCost(true);
  };

  const confirmForce = async () => {
    setShowCost(false);
    setBusy(true);
    try {
      await forceRefresh();
      setNotice("强制制备已开始，完成后自动应用");
    } catch (error) {
      setNotice(String(error));
    } finally {
      setBusy(false);
    }
  };

  const toggleFavorite = async (item: NewsItem) => {
    try {
      if (item.favoriteId != null) {
        await removeFavorite(item.favoriteId);
      } else {
        await addFavorite(item.url);
      }
      await refresh();
    } catch (error) {
      setNotice(String(error));
    }
  };

  const open = (url: string) => {
    void openUrl(url).catch((error) => setNotice(String(error)));
  };

  return (
    <section className="page home">
      <header className="page-header">
        <div>
          <h1>资讯首页</h1>
          <p>
            {edition
              ? `当前展示第 ${formatEditionDate(edition.editionDate)} 版 · ${formatDateTime(
                  edition.generatedAt,
                )} 生成`
              : "尚无已缓存版本"}
          </p>
        </div>
        <div className="home-actions">
          {preparing && (
            <span className="badge preparing">
              <span className="spinner" />
              制备中
            </span>
          )}
          {!preparing && prepared && (
            <span className="badge ready">
              <span className="dot" />
              新版已备好
            </span>
          )}
          {failed && <span className="badge failed">制备失败</span>}
          <button
            className="btn primary"
            onClick={() => void onRefresh()}
            disabled={!state || preparing || busy}
          >
            {preparing ? "制备中…" : failed ? "重试制备" : prepared ? "应用新版" : "刷新资讯"}
          </button>
          <button className="btn ghost" onClick={() => setShowSettings(true)}>
            数据设置
          </button>
        </div>
      </header>

      {notice && <div className="banner info">{notice}</div>}
      {failed && state?.error && (
        <div className="banner error">制备失败：{state.error}</div>
      )}

      {!edition && (
        <div className="empty-panel">
          <p className="empty-title">
            {preparing ? "正在制备第一版资讯…" : "还没有可显示的资讯版本"}
          </p>
          <p className="hint">
            首次启动会自动制备；若失败请检查数据源地址（右上角「数据设置」）。本地开发需先启动{" "}
            <code>npm run data:serve</code> 并运行过采集管道。
          </p>
        </div>
      )}

      {edition && (
        <>
          {category === ALL && top.length > 0 && (
            <div className="headline-grid">
              {top.map((item, index) => (
                <article className="headline-card" key={item.url}>
                  <div className="headline-meta">
                    <span className="rank">{index + 1}</span>
                    <span className="tag">
                      {CATEGORY_LABELS[item.category] ?? item.category}
                    </span>
                  </div>
                  <h2 onClick={() => open(item.url)}>{item.title}</h2>
                  {item.summary && <p>{item.summary}</p>}
                  <div className="card-foot">
                    <span>
                      {item.source} · {formatDateTime(item.publishedAt)}
                    </span>
                    <span className="card-foot-actions">
                      {(() => {
                        const model = linkedModel(item);
                        return model ? (
                          <button className="link-btn" onClick={() => openModel(model)}>
                            模型评测
                          </button>
                        ) : null;
                      })()}
                      <button
                        className={`star ${item.favoriteId != null ? "on" : ""}`}
                        onClick={() => void toggleFavorite(item)}
                      >
                        {item.favoriteId != null ? "已收藏" : "收藏"}
                      </button>
                    </span>
                  </div>
                </article>
              ))}
            </div>
          )}

          <div className="filter-row">
            <button
              className={`chip ${category === ALL ? "active" : ""}`}
              onClick={() => setCategory(ALL)}
            >
              全部
            </button>
            {categories.map((code) => (
              <button
                key={code}
                className={`chip ${category === code ? "active" : ""}`}
                onClick={() => setCategory(code)}
              >
                {CATEGORY_LABELS[code] ?? code}
              </button>
            ))}
          </div>

          <ul className="news-list">
            {filtered.map((item) => (
              <li className="news-row" key={item.url}>
                <div className="news-main">
                  <button className="news-title" onClick={() => open(item.url)}>
                    {item.title}
                  </button>
                  {item.summary && <p className="news-summary">{item.summary}</p>}
                  <div className="news-meta">
                    <span>{item.source}</span>
                    <span>{formatDateTime(item.publishedAt)}</span>
                    <span>热度 {item.heat.toFixed(1)}</span>
                    {summarySourceLabel(item.summarySource) && (
                      <span className="mini-tag">
                        {summarySourceLabel(item.summarySource)}
                      </span>
                    )}
                    {(() => {
                      const model = linkedModel(item);
                      return model ? (
                        <button className="link-btn" onClick={() => openModel(model)}>
                          评测：{model.name}
                        </button>
                      ) : null;
                    })()}
                  </div>
                </div>
                <button
                  className={`star ${item.favoriteId != null ? "on" : ""}`}
                  onClick={() => void toggleFavorite(item)}
                >
                  {item.favoriteId != null ? "已收藏" : "收藏"}
                </button>
              </li>
            ))}
          </ul>

          <footer className="edition-foot">
            <span>
              本版共 {items.length} 条 · 摘要引擎：{edition.summaryEngine ?? "未知"}
            </span>
            {state?.hasSummaryKey ? (
              <span>
                客户端摘要 key 已配置，今日已用 {state.summaryUsedToday}/
                {state.summaryCap}
              </span>
            ) : (
              <span>客户端摘要未配置 key，缺失摘要由本机截断兜底</span>
            )}
          </footer>
        </>
      )}

      {showSettings && (
        <SettingsDialog
          onClose={() => setShowSettings(false)}
          onSaved={() => {
            void refresh();
            setNotice("设置已保存");
          }}
        />
      )}

      {showCost && (
        <div className="modal-overlay" role="dialog" aria-modal="true">
          <div className="modal narrow">
            <header className="modal-head">
              <h2>强制重新制备</h2>
            </header>
            <div className="modal-body">
              <p>将重新拉取并生成本次版本：</p>
              <ul className="upcoming-list">
                <li>
                  已配置摘要 API key 时会消耗你的免费额度（今日已用{" "}
                  {state?.summaryUsedToday ?? 0}/{state?.summaryCap ?? 20}）
                </li>
                <li>未配置 key 时仅做 RSS 截断，零消耗</li>
                <li>每日仅允许强制刷新 1 次，完成后自动应用本版</li>
              </ul>
            </div>
            <footer className="modal-foot">
              <button className="btn ghost" onClick={() => setShowCost(false)}>
                取消
              </button>
              <button className="btn primary" onClick={() => void confirmForce()}>
                继续刷新
              </button>
            </footer>
          </div>
        </div>
      )}
    </section>
  );
}
