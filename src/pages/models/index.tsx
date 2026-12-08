import { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  getModels,
  modelsCorrectionExport,
  modelsPrefsGet,
  modelsPrefsSet,
  type ModelEntry,
  type ModelPrefs,
  type ModelsPayload,
  type ModelsResult,
} from "../../ipc/models";
import {
  dimensionsOf,
  formatCost,
  formatValue,
  scenesOf,
  scoreOf,
  valueIndex,
  weightedScore,
  weightsFor,
} from "../../lib/models";
import { formatContext, formatDateTime, formatPrice } from "../../lib/format";

type SortKey = "score" | "cost" | "value" | "context";

const SORT_LABELS: Record<SortKey, string> = {
  score: "加权分",
  cost: "单次成本",
  value: "性价比",
  context: "上下文",
};

const DIM_COLORS = ["#2f5bff", "#d9662e", "#2f9e6e"];

export default function ModelsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [result, setResult] = useState<ModelsResult | null>(null);
  const [prefs, setPrefs] = useState<ModelPrefs>({ scene: "coding", weights: null, compare: [] });
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sort, setSort] = useState<SortKey>("score");
  const [showAll, setShowAll] = useState(false);
  const [scoredOnly, setScoredOnly] = useState(true);
  const [customOpen, setCustomOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const query = searchParams.get("q") ?? "";
  const setQuery = (value: string) => {
    const next = new URLSearchParams(searchParams);
    if (value.trim()) next.set("q", value);
    else next.delete("q");
    setSearchParams(next, { replace: true });
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setResult(await getModels());
    } catch (err) {
      setError(String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let alive = true;
    getModels()
      .then((next) => {
        if (alive) setResult(next);
      })
      .catch((err) => {
        if (alive) setError(String(err));
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    modelsPrefsGet()
      .then((next) => {
        if (alive && next) setPrefs(next);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const savePrefs = useCallback((next: ModelPrefs) => {
    setPrefs(next);
    void modelsPrefsSet(next).catch((err) => setNotice(String(err)));
  }, []);

  const payload = result?.payload ?? null;
  const dims = useMemo(() => dimensionsOf(payload), [payload]);
  const scenes = useMemo(() => scenesOf(payload), [payload]);
  const weights = useMemo(() => weightsFor(payload, prefs), [payload, prefs]);

  const rows = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const base = (payload?.models ?? []).map((model) => {
      const weighted = weightedScore(model, weights);
      return {
        model,
        score: weighted.score,
        coverage: weighted.coverage,
        value: valueIndex(weighted.score, model),
      };
    });
    const filtered = base.filter(({ model, score }) => {
      if (scoredOnly && score == null) return false;
      if (!keyword) return true;
      return `${model.name} ${model.id} ${model.vendor}`.toLowerCase().includes(keyword);
    });
    return filtered.sort((a, b) => {
      switch (sort) {
        case "cost":
          return (a.model.cost_per_run_usd ?? Infinity) - (b.model.cost_per_run_usd ?? Infinity);
        case "value":
          return (b.value ?? -1) - (a.value ?? -1);
        case "context":
          return (b.model.context_length ?? 0) - (a.model.context_length ?? 0);
        default:
          return (b.score ?? -1) - (a.score ?? -1);
      }
    });
  }, [payload, weights, query, sort, scoredOnly]);

  const visible = showAll || query.trim() ? rows : rows.slice(0, 100);
  const compared = useMemo(() => {
    const byId = new Map((payload?.models ?? []).map((model) => [model.id, model]));
    return prefs.compare
      .map((id) => byId.get(id))
      .filter((model): model is ModelEntry => Boolean(model));
  }, [payload, prefs.compare]);

  const toggleCompare = (id: string) => {
    const exists = prefs.compare.includes(id);
    const next = exists
      ? prefs.compare.filter((item) => item !== id)
      : [...prefs.compare, id].slice(-3);
    savePrefs({ ...prefs, compare: next });
  };

  const switchScene = (scene: string) => {
    setCustomOpen(false);
    savePrefs({ ...prefs, scene });
  };

  const openCustom = () => {
    if (prefs.scene !== "custom") {
      savePrefs({ ...prefs, scene: "custom", weights: { ...weights } });
    }
    setCustomOpen(true);
  };

  const adjustWeight = (dim: string, value: number) => {
    const next = { ...weights, [dim]: value };
    savePrefs({ ...prefs, scene: "custom", weights: next });
  };

  const scoredCount = useMemo(
    () => (payload?.models ?? []).filter((model) => Object.keys(model.scores).length > 0).length,
    [payload],
  );

  return (
    <section className="page">
      <header className="page-header">
        <div>
          <h1>模型评测看板</h1>
          <p>
            榜单快照 {payload?.as_of ?? "—"} · 价格 {payload?.as_of ?? "—"} ·{" "}
            {result?.cached ? "离线缓存" : "已联网更新"} · 有分数 {scoredCount}/
            {payload?.models.length ?? 0}
          </p>
        </div>
        <div className="home-actions">
          <input
            className="search"
            placeholder="搜索模型 / 厂商"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <button className="btn ghost" onClick={() => void load()} disabled={loading}>
            {loading ? "刷新中…" : "刷新"}
          </button>
        </div>
      </header>

      {notice && <div className="banner info">{notice}</div>}
      {error && <div className="banner error">{error}</div>}
      {result?.error && (
        <div className="banner info">
          刷新失败，显示 {formatDateTime(result.cachedAt ?? null)} 的缓存：{result.error}
        </div>
      )}

      {payload && (
        <>
          <div className="board-toolbar">
            <div className="chip-group">
              {Object.entries(scenes).map(([key, scene]) => (
                <button
                  key={key}
                  className={`chip ${prefs.scene === key ? "active" : ""}`}
                  onClick={() => switchScene(key)}
                >
                  {scene.label}
                </button>
              ))}
              <button
                className={`chip ${prefs.scene === "custom" ? "active" : ""}`}
                onClick={openCustom}
              >
                自定义
              </button>
            </div>
            <div className="chip-group">
              {(Object.keys(SORT_LABELS) as SortKey[]).map((key) => (
                <button
                  key={key}
                  className={`chip ${sort === key ? "active" : ""}`}
                  onClick={() => setSort(key)}
                >
                  {SORT_LABELS[key]}
                </button>
              ))}
              <label className="toggle-line">
                <input
                  type="checkbox"
                  checked={scoredOnly}
                  onChange={(event) => setScoredOnly(event.target.checked)}
                />
                仅有分数
              </label>
            </div>
          </div>

          {customOpen && (
            <div className="weight-panel">
              <p className="hint">调整维度权重（0–100），实时重排榜单并保存。</p>
              <div className="weight-grid">
                {dims.map((dim) => (
                  <label key={dim.key} className="weight-row">
                    <span>{dim.label}</span>
                    <input
                      type="range"
                      min={0}
                      max={100}
                      value={Math.round(weights[dim.key] ?? 0)}
                      onChange={(event) => adjustWeight(dim.key, Number(event.target.value))}
                    />
                    <span className="muted">{Math.round(weights[dim.key] ?? 0)}</span>
                  </label>
                ))}
              </div>
            </div>
          )}

          <div className="board-layout">
            <div className="table-wrap board-table">
              <table className="model-table">
                <thead>
                  <tr>
                    <th>模型</th>
                    <th>加权分</th>
                    <th>覆盖</th>
                    <th>单次成本</th>
                    <th>性价比</th>
                    <th>上下文</th>
                    <th>输入/输出 $/M</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map(({ model, score, coverage, value }) => {
                    const selected = prefs.compare.includes(model.id);
                    return (
                      <tr key={model.id} className={selected ? "row-selected" : ""}>
                        <td>
                          <span className="model-name">{model.name}</span>
                          <span className="model-id">{model.id}</span>
                        </td>
                        <td className="score-cell">{score != null ? score.toFixed(1) : "—"}</td>
                        <td className="muted">{coverage}维</td>
                        <td>{formatCost(model.cost_per_run_usd)}</td>
                        <td>{formatValue(value)}</td>
                        <td>{formatContext(model.context_length)}</td>
                        <td>
                          {formatPrice(model.pricing.input_per_m)} /{" "}
                          {formatPrice(model.pricing.output_per_m)}
                        </td>
                        <td>
                          <button
                            className={`link-btn ${selected ? "on" : ""}`}
                            onClick={() => toggleCompare(model.id)}
                          >
                            {selected ? "移除" : "对比"}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <footer className="edition-foot">
                <span>
                  显示 {visible.length} / {rows.length} 个（有分数 {scoredCount}）
                </span>
                {!showAll && !query.trim() && visible.length < rows.length && (
                  <button className="link-btn" onClick={() => setShowAll(true)}>
                    显示全部
                  </button>
                )}
                <span className="muted">
                  覆盖 = 该模型具备的维度数；性价比 = 加权分 ÷ 单次成本（按{" "}
                  {payload.typical_tokens?.input ?? 2000} 输入 +{" "}
                  {payload.typical_tokens?.output ?? 1000} 输出估算）
                </span>
              </footer>
            </div>

            {compared.length > 0 && (
              <aside className="compare-panel">
                <div className="compare-head">
                  <h3>对比（{compared.length}/3）</h3>
                  <button className="link-btn" onClick={() => savePrefs({ ...prefs, compare: [] })}>
                    清空
                  </button>
                </div>
                <RadarChart models={compared} dims={dims} weights={weights} />
                <div className="compare-table">
                  <table>
                    <thead>
                      <tr>
                        <th>维度</th>
                        {compared.map((model, index) => (
                          <th key={model.id} style={{ color: DIM_COLORS[index] }}>
                            {model.name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {dims.map((dim) => (
                        <tr key={dim.key}>
                          <td>{dim.label}</td>
                          {compared.map((model) => {
                            const score = scoreOf(model, dim.key);
                            return (
                              <td key={model.id} className="muted">
                                {score
                                  ? `${score.value.toFixed(1)} · 击败 ${score.percentile.toFixed(0)}%${
                                      score.rank ? ` · #${score.rank}/${score.total}` : ""
                                    }`
                                  : "—"}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="compare-provenance">
                  {compared.map((model, index) => {
                    const first = Object.values(model.scores)[0];
                    const meta = first && typeof first !== "number" ? first : null;
                    return (
                      <div key={model.id} className="prov-row">
                        <span className="prov-dot" style={{ background: DIM_COLORS[index] }} />
                        <span>
                          {model.name}：榜单名 {meta?.arena_model ?? "—"} · as of{" "}
                          {meta?.as_of?.slice(0, 10) ?? "—"}
                        </span>
                      </div>
                    );
                  })}
                  <span className="muted">
                    分数来源 LMArena（CC-BY-4.0）；百分位 = (总数−名次+1)/总数。速度/稳定性暂无官方机器可读来源，留空不编造。
                  </span>
                </div>
              </aside>
            )}
          </div>

          <CorrectionPanel
            payload={payload}
            dims={dims}
            onDone={(path) => setNotice(`纠错快照已导出：${path}`)}
          />

          <footer className="edition-foot">
            {payload.sources.map((source) => (
              <button
                className="link-btn"
                key={source.url}
                onClick={() => void openUrl(source.url)}
              >
                来源：{source.name}（{source.as_of.slice(0, 10)}
                {source.license ? ` · ${source.license}` : ""}）
              </button>
            ))}
            <span className="muted">
              场景权重可调并本地保存；榜单匹配采用严格同名归一化，宁缺毋滥。
            </span>
          </footer>
        </>
      )}

      {!payload && loading && (
        <div className="empty-panel">
          <p className="empty-title">正在加载评测数据…</p>
        </div>
      )}
    </section>
  );
}

function RadarChart({
  models,
  dims,
  weights,
}: {
  models: ModelEntry[];
  dims: { key: string; label: string }[];
  weights: Record<string, number>;
}) {
  const size = 320;
  const center = size / 2;
  const radius = center - 52;
  const point = (index: number, percentile: number) => {
    const angle = (Math.PI * 2 * index) / dims.length - Math.PI / 2;
    const r = (Math.max(0, Math.min(100, percentile)) / 100) * radius;
    return [center + Math.cos(angle) * r, center + Math.sin(angle) * r] as const;
  };
  return (
    <svg viewBox={`0 0 ${size} ${size}`} className="radar" role="img">
      {[25, 50, 75, 100].map((level) => (
        <circle
          key={level}
          cx={center}
          cy={center}
          r={(level / 100) * radius}
          fill="none"
          stroke="rgba(20,24,40,0.12)"
        />
      ))}
      {dims.map((dim, index) => {
        const [x, y] = point(index, 100);
        const [lx, ly] = point(index, 118);
        return (
          <g key={dim.key}>
            <line x1={center} y1={center} x2={x} y2={y} stroke="rgba(20,24,40,0.12)" />
            <text
              x={lx}
              y={ly}
              fill={
                weights[dim.key]
                  ? "rgba(20,24,40,0.82)"
                  : "rgba(20,24,40,0.42)"
              }
              fontSize={10}
              textAnchor="middle"
              dominantBaseline="middle"
            >
              {dim.label}
            </text>
          </g>
        );
      })}
      {models.map((model, index) => {
        const points = dims
          .map((dim, dimIndex) => {
            const score = scoreOf(model, dim.key);
            const [x, y] = point(dimIndex, score ? score.percentile : 0);
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(" ");
        return (
          <polygon
            key={model.id}
            points={points}
            fill={DIM_COLORS[index]}
            fillOpacity={0.16}
            stroke={DIM_COLORS[index]}
            strokeWidth={2}
          />
        );
      })}
    </svg>
  );
}

function CorrectionPanel({
  payload,
  dims,
  onDone,
}: {
  payload: ModelsPayload;
  dims: { key: string; label: string }[];
  onDone: (path: string) => void;
}) {
  const [modelId, setModelId] = useState("");
  const [dimension, setDimension] = useState(dims[0]?.key ?? "overall");
  const [value, setValue] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const model = payload.models.find((item) => item.id === modelId);

  const submit = async () => {
    if (!model) return;
    setBusy(true);
    setError(null);
    try {
      const path = await modelsCorrectionExport({
        models_as_of: payload.as_of,
        model_id: model.id,
        model_name: model.name,
        dimension,
        current: scoreOf(model, dimension)?.value ?? null,
        suggested: value.trim() === "" ? null : Number(value),
        note: note.trim(),
        submitted_from: "models-board",
      });
      onDone(path);
      setNote("");
      setValue("");
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="correction-panel">
      <summary>数据纠错（本地导出，不自动上传）</summary>
      <div className="correction-form">
        <select value={modelId} onChange={(event) => setModelId(event.target.value)}>
          <option value="">选择模型…</option>
          {payload.models.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}（{item.id}）
            </option>
          ))}
        </select>
        <select value={dimension} onChange={(event) => setDimension(event.target.value)}>
          {dims.map((dim) => (
            <option key={dim.key} value={dim.key}>
              {dim.label}
            </option>
          ))}
        </select>
        <input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder="建议分数（可留空）"
          inputMode="decimal"
        />
        <input
          className="wide"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="依据 / 来源链接（如榜单截图、官方说明）"
        />
        <button className="btn ghost" onClick={() => void submit()} disabled={!model || busy}>
          {busy ? "导出中…" : "导出纠错快照"}
        </button>
      </div>
      {error && <div className="banner error">{error}</div>}
    </details>
  );
}
