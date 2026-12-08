import type { CSSProperties } from "react";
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
const HERO_INTERVAL = 6500;

const GRADIENTS = [
  "linear-gradient(135deg, #dbe5ff 0%, #f2f6ff 52%, #cfddff 100%)",
  "linear-gradient(135deg, #ffe4d4 0%, #fff7f0 52%, #ffd3bb 100%)",
  "linear-gradient(135deg, #d5f3e6 0%, #f1fcf7 52%, #c8ebdb 100%)",
  "linear-gradient(135deg, #e9ddff 0%, #f8f3ff 52%, #dccaff 100%)",
  "linear-gradient(135deg, #d8e9fa 0%, #f2f9ff 52%, #c9e0f5 100%)",
  "linear-gradient(135deg, #ffe0e9 0%, #fff6f9 52%, #ffcddb 100%)",
];

function gradientFor(item: NewsItem): string {
  let hash = 0;
  for (const char of `${item.source}${item.title}`) {
    hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  }
  return GRADIENTS[hash % GRADIENTS.length];
}

function mediaStyle(item: NewsItem): CSSProperties {
  return { "--media-gradient": gradientFor(item) } as CSSProperties;
}

function PlayGlyph() {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M8.5 5.8v12.4L18.5 12z" fill="currentColor" />
    </svg>
  );
}

function SearchGlyph() {
  return (
    <svg
      className="search-glyph"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4.5 4.5" />
    </svg>
  );
}

function NewsMedia({
  item,
  variant,
  videoActive = false,
}: {
  item: NewsItem;
  variant: "hero" | "thumb" | "card";
  videoActive?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const showVideo =
    variant === "hero" && videoActive && Boolean(item.video) && !videoFailed;
  const showImage = Boolean(item.image) && !failed;
  return (
    <div
      className={`media-frame ${variant}${showImage || showVideo ? "" : " fallback"}`}
      style={mediaStyle(item)}
    >
      {showVideo ? (
        <video
          src={item.video!}
          poster={item.image ?? undefined}
          muted
          loop
          autoPlay
          playsInline
          preload="metadata"
          onError={() => setVideoFailed(true)}
        />
      ) : showImage ? (
        <img
          src={item.image!}
          alt=""
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <div className="media-fallback" aria-hidden="true">
          <span className="media-fallback-word">
            {CATEGORY_LABELS[item.category] ?? "AI"}
          </span>
          <span className="media-fallback-source">{item.source}</span>
        </div>
      )}
      {item.video && !showVideo && (
        <span className="media-play">
          <PlayGlyph />
        </span>
      )}
    </div>
  );
}

export default function HomePage() {
  const navigate = useNavigate();
  const [cachedModels, setCachedModels] = useState<ModelEntry[]>([]);
  const [state, setState] = useState<NewsState | null>(null);
  const [category, setCategory] = useState<string>(ALL);
  const [query, setQuery] = useState("");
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
  const hotRanked = useMemo(
    () => [...items].sort((a, b) => b.heat - a.heat),
    [items],
  );
  const heroItems = useMemo(() => {
    const withMedia = hotRanked.filter((item) => item.image || item.video);
    const pool = withMedia.length >= 3 ? withMedia : hotRanked;
    return pool.slice(0, 5);
  }, [hotRanked]);
  const heroUrls = useMemo(
    () => new Set(heroItems.map((item) => item.url)),
    [heroItems],
  );
  const sideItems = useMemo(
    () => hotRanked.filter((item) => !heroUrls.has(item.url)).slice(0, 2),
    [hotRanked, heroUrls],
  );
  const carouselUrls = useMemo(
    () => new Set([...heroItems, ...sideItems].map((item) => item.url)),
    [heroItems, sideItems],
  );
  const [slide, setSlide] = useState(0);
  const [hovering, setHovering] = useState(false);
  const activeSlide = heroItems.length
    ? Math.min(slide, heroItems.length - 1)
    : 0;

  useEffect(() => {
    if (hovering || heroItems.length < 2) return;
    const timer = window.setTimeout(() => {
      setSlide((current) => (current + 1) % heroItems.length);
    }, HERO_INTERVAL);
    return () => window.clearTimeout(timer);
  }, [hovering, slide, heroItems.length]);
  const keyword = query.trim().toLowerCase();
  const filtering = category !== ALL || keyword.length > 0;
  const filtered = useMemo(
    () =>
      items.filter((item) => {
        if (category !== ALL && item.category !== category) return false;
        if (!keyword) return true;
        return `${item.title} ${item.summary} ${item.source}`
          .toLowerCase()
          .includes(keyword);
      }),
    [category, items, keyword],
  );
  const gridItems = filtering
    ? filtered
    : items.filter((item) => !carouselUrls.has(item.url));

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

  const resetFilters = () => {
    setCategory(ALL);
    setQuery("");
  };

  const favoriteButton = (item: NewsItem, variant?: "hero") => (
    <button
      className={`star ${variant === "hero" ? "hero-star" : ""} ${
        item.favoriteId != null ? "on" : ""
      }`}
      onClick={(event) => {
        event.stopPropagation();
        void toggleFavorite(item);
      }}
    >
      {item.favoriteId != null ? "已收藏" : "收藏"}
    </button>
  );

  const modelLink = (item: NewsItem) => {
    const model = linkedModel(item);
    if (!model) return null;
    return (
      <button
        className="link-btn"
        onClick={(event) => {
          event.stopPropagation();
          openModel(model);
        }}
      >
        评测：{model.name}
      </button>
    );
  };

  return (
    <section className="page home">
      <header className="home-header">
        <div className="home-heading">
          <p className="home-eyebrow">
            <span className="live-dot" />
            AI DAILY ·{" "}
            {edition ? formatEditionDate(edition.editionDate) : "等待首版"}
          </p>
          <h1>今天，AI 世界发生了什么</h1>
          <p className="home-sub">
            {edition
              ? `第 ${formatEditionDate(edition.editionDate)} 版 · ${formatDateTime(
                  edition.generatedAt,
                )} 生成 · 共 ${items.length} 条精选`
              : "聚合全球 AI 动态，每日自动生成"}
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
          <div className="home-toolbar">
            <label className="home-search">
              <SearchGlyph />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索资讯、模型、公司"
                spellCheck={false}
              />
              {query && (
                <button className="search-clear" onClick={() => setQuery("")}>
                  清除
                </button>
              )}
            </label>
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
          </div>

          {!filtering && heroItems.length > 0 && (
            <div
              className={`news-hero${sideItems.length ? "" : " single"}`}
            >
              <div
                className={`hero-card${hovering ? " paused" : ""}`}
                aria-roledescription="carousel"
                aria-label="今日热点头条"
                onMouseEnter={() => setHovering(true)}
                onMouseLeave={() => setHovering(false)}
              >
                {heroItems.map((item, index) => {
                  const active = index === activeSlide;
                  return (
                    <article
                      className={`hero-slide${active ? " active" : ""}`}
                      key={item.url}
                      aria-roledescription="slide"
                      aria-label={`${index + 1} / ${heroItems.length}`}
                      aria-hidden={!active}
                      inert={!active}
                    >
                      <button
                        className="hero-media-btn"
                        onClick={() => open(item.url)}
                        aria-label={item.title}
                      >
                        <NewsMedia
                          item={item}
                          variant="hero"
                          videoActive={active}
                        />
                      </button>
                      <div className="hero-shade" aria-hidden="true" />
                      <div className="hero-content">
                        <div className="hero-kicker">
                          <span className="hero-badge">
                            {index === 0 ? "头条" : "热榜"}
                          </span>
                          <span className="hero-category">
                            {CATEGORY_LABELS[item.category] ?? item.category}
                          </span>
                          <span className="hero-count">
                            {String(index + 1).padStart(2, "0")} /{" "}
                            {String(heroItems.length).padStart(2, "0")}
                          </span>
                        </div>
                        <button
                          className="hero-title"
                          onClick={() => open(item.url)}
                        >
                          {item.title}
                        </button>
                        {item.summary && (
                          <p className="hero-summary">{item.summary}</p>
                        )}
                        <div className="hero-meta">
                          <span>
                            {item.source} · {formatDateTime(item.publishedAt)}
                          </span>
                          {modelLink(item)}
                          {favoriteButton(item, "hero")}
                        </div>
                        <div className="hero-dots">
                          {heroItems.map((dot, dotIndex) => (
                            <button
                              key={dot.url}
                              className={`hero-dot${
                                dotIndex === activeSlide ? " active" : ""
                              }`}
                              onClick={() => setSlide(dotIndex)}
                              aria-label={`第 ${dotIndex + 1} 页头条`}
                            >
                              <span />
                            </button>
                          ))}
                        </div>
                      </div>
                    </article>
                  );
                })}
                {heroItems.length > 1 && (
                  <>
                    <button
                      className="hero-nav prev"
                      aria-label="上一条头条"
                      onClick={() =>
                        setSlide(
                          (activeSlide - 1 + heroItems.length) %
                            heroItems.length,
                        )
                      }
                    >
                      ‹
                    </button>
                    <button
                      className="hero-nav next"
                      aria-label="下一条头条"
                      onClick={() =>
                        setSlide((activeSlide + 1) % heroItems.length)
                      }
                    >
                      ›
                    </button>
                  </>
                )}
              </div>

              {sideItems.length > 0 && (
                <div className="hero-side">
                  {sideItems.map((item) => (
                    <article className="side-card" key={item.url}>
                      <button
                        className="side-media-btn"
                        onClick={() => open(item.url)}
                        aria-label={item.title}
                      >
                        <NewsMedia item={item} variant="thumb" />
                      </button>
                      <div className="side-body">
                        <div className="side-top">
                          <span className="tag">
                            {CATEGORY_LABELS[item.category] ?? item.category}
                          </span>
                          <span>{formatDateTime(item.publishedAt)}</span>
                        </div>
                        <button
                          className="side-title"
                          onClick={() => open(item.url)}
                        >
                          {item.title}
                        </button>
                        <div className="side-meta">
                          <span>{item.source}</span>
                          {item.video && (
                            <span className="video-label">视频</span>
                          )}
                          {modelLink(item)}
                        </div>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="feed-head">
            <div>
              <h2>{filtering ? "搜索结果" : "更多资讯"}</h2>
              <span>{gridItems.length} 条</span>
            </div>
            <span className="feed-hint">
              {filtering ? "已按关键词与分类筛选" : "点击卡片阅读原文"}
            </span>
          </div>

          {gridItems.length === 0 && filtering && (
            <div className="empty-panel">
              <p className="empty-title">没有匹配的资讯</p>
              <p className="hint">换个关键词，或清除分类筛选后再试。</p>
              <button className="btn small" onClick={resetFilters}>
                查看全部资讯
              </button>
            </div>
          )}

          {gridItems.length > 0 && (
            <div className="news-grid">
              {gridItems.map((item) => (
                <article className="news-card" key={item.url}>
                  <button
                    className="card-media-btn"
                    onClick={() => open(item.url)}
                    aria-label={item.title}
                  >
                    <NewsMedia item={item} variant="card" />
                  </button>
                  <div className="news-card-body">
                    <div className="news-card-top">
                      <span className="tag">
                        {CATEGORY_LABELS[item.category] ?? item.category}
                      </span>
                      {item.video && (
                        <span className="video-label">视频</span>
                      )}
                    </div>
                    <button
                      className="news-card-title"
                      onClick={() => open(item.url)}
                    >
                      {item.title}
                    </button>
                    {item.summary && (
                      <p className="news-card-summary">{item.summary}</p>
                    )}
                    <div className="news-card-meta">
                      <span>
                        {item.source} · {formatDateTime(item.publishedAt)}
                      </span>
                      {summarySourceLabel(item.summarySource) && (
                        <span className="mini-tag">
                          {summarySourceLabel(item.summarySource)}
                        </span>
                      )}
                    </div>
                    <div className="news-card-foot">
                      {modelLink(item) ?? <span />}
                      {favoriteButton(item)}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}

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
