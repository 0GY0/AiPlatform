import { describe, expect, it } from "vitest";
import type { ModelEntry } from "../ipc/models";
import {
  formatCost,
  formatValue,
  matchModelInText,
  scoreOf,
  scoredModels,
  valueIndex,
  weightedScore,
  weightsFor,
} from "./models";

const makeModel = (overrides: Partial<ModelEntry>): ModelEntry => ({
  id: "vendor/model",
  name: "Model",
  vendor: "Vendor",
  context_length: 128000,
  modalities: ["text"],
  pricing: { input_per_m: 1, output_per_m: 2 },
  cost_per_run_usd: 0.004,
  scores: {},
  source: "test",
  as_of: "2026-12-01",
  ...overrides,
});

const dim = (percentile: number) => ({
  value: 1300,
  percentile,
  rank: 10,
  total: 100,
  arena_model: "Model (High)",
  as_of: "2026-12-01",
});

describe("weighted model scoring", () => {
  it("weights only dimensions present on the model", () => {
    const model = makeModel({ scores: { coding: dim(80), overall: dim(60) } });
    expect(weightedScore(model, { coding: 1, overall: 1, math: 2 })).toEqual({
      score: 70,
      coverage: 2,
    });
  });

  it("returns null when no weighted dimension is covered", () => {
    const model = makeModel({ scores: { writing: dim(90) } });
    expect(weightedScore(model, { coding: 1 }).score).toBeNull();
  });

  it("ignores non-positive weights", () => {
    const model = makeModel({ scores: { coding: dim(80) } });
    expect(weightedScore(model, { coding: 0 }).score).toBeNull();
  });

  it("guards value index against missing or zero cost", () => {
    const model = makeModel({ scores: { coding: dim(80) } });
    expect(valueIndex(80, model)).toBe(20000);
    expect(valueIndex(80, { ...model, cost_per_run_usd: null })).toBeNull();
    expect(valueIndex(80, { ...model, cost_per_run_usd: 0 })).toBeNull();
    expect(valueIndex(null, model)).toBeNull();
  });

  it("sorts scored models by weighted score", () => {
    const payload = {
      schema_version: 2,
      generated_at: "2026-12-01",
      as_of: "2026-12-01",
      sources: [],
      models: [
        makeModel({ id: "a/low", scores: { coding: dim(50) } }),
        makeModel({ id: "b/high", scores: { coding: dim(90) } }),
        makeModel({ id: "c/none", scores: {} }),
      ],
    };
    const rows = scoredModels(payload, { coding: 1 });
    expect(rows.map((row) => row.model.id)).toEqual(["b/high", "a/low"]);
  });
});

describe("preference resolution", () => {
  const payload = {
    schema_version: 2,
    generated_at: "2026-12-01",
    as_of: "2026-12-01",
    scenes: {
      writing: { label: "创作", weights: { writing: 50, chinese: 15 } },
    },
    sources: [],
    models: [],
  };

  it("falls back to built-in scenes when payload lacks presets", () => {
    const weights = weightsFor(
      { ...payload, scenes: undefined },
      { scene: "coding", weights: null, compare: [] },
    );
    expect(weights.coding).toBe(45);
  });

  it("uses custom weights only when positive values exist", () => {
    const custom = weightsFor(payload, {
      scene: "custom",
      weights: { coding: 10, math: 0 },
      compare: [],
    });
    expect(custom).toEqual({ coding: 10 });
    const fallback = weightsFor(payload, {
      scene: "custom",
      weights: { coding: 0 },
      compare: [],
    });
    expect(fallback).toEqual({ coding: 45, agent: 15, math: 15, instruction: 15, overall: 10 });
  });

  it("reads scene presets from payload", () => {
    expect(
      weightsFor(payload, { scene: "writing", weights: null, compare: [] }),
    ).toEqual({ writing: 50, chinese: 15 });
  });
});

describe("display formatting", () => {
  it("keeps sub-cent costs visible", () => {
    expect(formatCost(0.011)).toBe("$0.011");
    expect(formatCost(0.0007)).toBe("$0.0007");
    expect(formatCost(0.00001)).toBe("$1.0e-5");
    expect(formatCost(null)).toBe("—");
  });

  it("compresses large value indices", () => {
    expect(formatValue(917000)).toBe("917K");
    expect(formatValue(9495.2)).toBe("9.5K");
    expect(formatValue(88.4)).toBe("88.4");
    expect(formatValue(null)).toBe("—");
  });
});

describe("score shape tolerance", () => {
  it("normalizes legacy numeric scores", () => {
    const model = makeModel({ scores: { coding: 88 } });
    const score = scoreOf(model, "coding");
    expect(score?.percentile).toBe(88);
    expect(score?.arena_model).toBe("");
  });
});

describe("news headline model matching", () => {
  const models = [
    makeModel({ id: "openai/gpt-5", name: "GPT-5" }),
    makeModel({ id: "anthropic/claude-sonnet-4.5", name: "Claude Sonnet 4.5" }),
    makeModel({ id: "google/gemini-3-pro", name: "Gemini 3 Pro" }),
  ];

  it("matches a full model name in a Chinese headline", () => {
    const hit = matchModelInText("Anthropic 发布 Claude Sonnet 4.5，长上下文再升级", models);
    expect(hit?.id).toBe("anthropic/claude-sonnet-4.5");
  });

  it("matches multi-word names without vendor prefix", () => {
    expect(matchModelInText("Gemini 3 Pro 登陆更多地区", models)?.id).toBe(
      "google/gemini-3-pro",
    );
  });

  it("ignores generic single-word mentions", () => {
    expect(matchModelInText("GPT 生态新动向", models)).toBeNull();
  });
});
