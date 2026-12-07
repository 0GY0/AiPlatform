import { useEffect, useMemo, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  getModelsCached,
  modelsPrefsGet,
  type ModelPrefs,
  type ModelsPayload,
} from "../ipc/models";
import {
  formatCost,
  formatValue,
  scenesOf,
  scoredModels,
  weightsFor,
} from "../lib/models";

export default function ModelPicks({ title }: { title?: string }) {
  const navigate = useNavigate();
  const [payload, setPayload] = useState<ModelsPayload | null>(null);
  const [prefs, setPrefs] = useState<ModelPrefs>({
    scene: "coding",
    weights: null,
    compare: [],
  });

  useEffect(() => {
    let alive = true;
    getModelsCached()
      .then((next) => {
        if (alive && next) setPayload(next.payload);
      })
      .catch(() => {});
    modelsPrefsGet()
      .then((next) => {
        if (alive && next) setPrefs(next);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const sceneLabel = scenesOf(payload)[prefs.scene]?.label ?? "综合";
  const picks = useMemo(() => {
    if (!payload) return [];
    return scoredModels(payload, weightsFor(payload, prefs))
      .filter((row) => row.value != null)
      .sort((a, b) => (b.value ?? 0) - (a.value ?? 0))
      .slice(0, 3);
  }, [payload, prefs]);

  if (!payload || picks.length === 0) return null;

  return (
    <aside className="model-picks">
      <div className="model-picks-head">
        <h3>{title ?? `性价比榜 · ${sceneLabel}`}</h3>
        <button className="link-btn" onClick={() => navigate("/models")}>
          全部评测 →
        </button>
      </div>
      <ol>
        {picks.map(({ model, score, value }) => (
          <li key={model.id}>
            <button
              className="pick-row"
              onClick={() => navigate(`/models?q=${encodeURIComponent(model.name)}`)}
            >
              <span className="pick-name">{model.name}</span>
              <span className="muted">
                加权 {score.toFixed(1)} · {formatCost(model.cost_per_run_usd)}/次
              </span>
              <span className="pick-value">{formatValue(value)}</span>
            </button>
          </li>
        ))}
      </ol>
      <span className="muted">
        按「加权分 ÷ 单次成本（2000 输入 + 1000 输出）」估算，快照{" "}
        {payload.as_of}；来源 LMArena / OpenRouter。
      </span>
    </aside>
  );
}
