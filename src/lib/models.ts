import type { DimScore, ModelEntry, ModelPrefs, ModelsPayload } from "../ipc/models";

export const FALLBACK_DIMENSIONS = [
  { key: "overall", label: "通用" },
  { key: "chinese", label: "中文" },
  { key: "coding", label: "代码" },
  { key: "math", label: "推理" },
  { key: "writing", label: "写作" },
  { key: "instruction", label: "指令" },
  { key: "long_context", label: "长文" },
  { key: "multimodal", label: "多模态" },
  { key: "agent", label: "Agent" },
];

export const FALLBACK_SCENES: Record<string, { label: string; weights: Record<string, number> }> = {
  coding: {
    label: "编程",
    weights: { coding: 45, agent: 15, math: 15, instruction: 15, overall: 10 },
  },
  writing: {
    label: "创作",
    weights: { writing: 50, chinese: 15, overall: 20, instruction: 15 },
  },
  qa: {
    label: "问答",
    weights: { overall: 30, instruction: 20, chinese: 20, math: 15, long_context: 15 },
  },
};

export function scoreOf(model: ModelEntry, dim: string): DimScore | null {
  const score = model.scores[dim];
  if (score == null) return null;
  if (typeof score === "number") {
    return {
      value: score,
      percentile: score,
      rank: 0,
      total: 0,
      arena_model: "",
      as_of: null,
    };
  }
  return score;
}

export function dimensionsOf(payload: ModelsPayload | null) {
  return payload?.dimensions?.length ? payload.dimensions : FALLBACK_DIMENSIONS;
}

export function scenesOf(payload: ModelsPayload | null) {
  return payload?.scenes && Object.keys(payload.scenes).length
    ? payload.scenes
    : FALLBACK_SCENES;
}

export function weightsFor(payload: ModelsPayload | null, prefs: ModelPrefs) {
  if (prefs.scene === "custom" && prefs.weights) {
    const cleaned: Record<string, number> = {};
    for (const [key, value] of Object.entries(prefs.weights)) {
      if (Number.isFinite(value) && value > 0) cleaned[key] = value;
    }
    if (Object.keys(cleaned).length > 0) return cleaned;
  }
  const scenes = scenesOf(payload);
  return (
    scenes[prefs.scene]?.weights ??
    FALLBACK_SCENES[prefs.scene]?.weights ??
    scenes.coding?.weights ??
    FALLBACK_SCENES.coding.weights
  );
}

export interface WeightedScore {
  score: number | null;
  coverage: number;
}

export function weightedScore(
  model: ModelEntry,
  weights: Record<string, number>,
): WeightedScore {
  let sum = 0;
  let weightSum = 0;
  let coverage = 0;
  for (const [dim, weight] of Object.entries(weights)) {
    if (!(weight > 0)) continue;
    const score = scoreOf(model, dim);
    if (!score) continue;
    coverage += 1;
    sum += weight * score.percentile;
    weightSum += weight;
  }
  return {
    score: weightSum > 0 ? Number((sum / weightSum).toFixed(1)) : null,
    coverage,
  };
}

export function valueIndex(score: number | null, model: ModelEntry): number | null {
  if (score == null) return null;
  const cost = model.cost_per_run_usd;
  if (cost == null || !Number.isFinite(cost) || cost <= 0) return null;
  return Number((score / cost).toFixed(1));
}

export function formatCost(cost: number | null | undefined): string {
  if (cost == null || !Number.isFinite(cost)) return "—";
  if (cost >= 0.01) return `$${cost.toFixed(3)}`;
  if (cost >= 0.0001) return `$${cost.toFixed(4)}`;
  return `$${cost.toExponential(1)}`;
}

export function formatValue(value: number | null): string {
  if (value == null) return "—";
  if (value >= 100000) return `${(value / 1000).toFixed(0)}K`;
  if (value >= 1000) return `${(value / 1000).toFixed(1)}K`;
  if (value >= 100) return value.toFixed(0);
  return value.toFixed(1);
}

export function scoredModels(
  payload: ModelsPayload | null,
  weights: Record<string, number>,
): { model: ModelEntry; score: number; coverage: number; value: number | null }[] {
  if (!payload) return [];
  const rows: { model: ModelEntry; score: number; coverage: number; value: number | null }[] = [];
  for (const model of payload.models) {
    const weighted = weightedScore(model, weights);
    if (weighted.score == null) continue;
    rows.push({
      model,
      score: weighted.score,
      coverage: weighted.coverage,
      value: valueIndex(weighted.score, model),
    });
  }
  return rows.sort((a, b) => b.score - a.score);
}

const GENERIC_TOKENS = new Set([
  "gpt", "glm", "qwen", "claude", "gemini", "llama", "mistral", "deepseek",
  "chat", "pro", "max", "flash", "turbo", "mini", "nano", "plus",
]);

export function matchModelInText(text: string, models: ModelEntry[]): ModelEntry | null {
  const lower = text.toLowerCase();
  let best: { model: ModelEntry; length: number } | null = null;
  for (const model of models) {
    const tokens = model.name
      .toLowerCase()
      .replace(/^[^:]+:\s*/, "")
      .replace(/[()]/g, " ")
      .split(/[\s,/]+/)
      .filter(Boolean);
    if (tokens.length < 2) continue;
    const head = tokens.slice(0, 2).join(" ");
    if (head.length < 8) continue;
    if (tokens.every((word) => GENERIC_TOKENS.has(word))) continue;
    if (!lower.includes(head)) continue;
    if (!best || head.length > best.length) best = { model, length: head.length };
  }
  return best?.model ?? null;
}
