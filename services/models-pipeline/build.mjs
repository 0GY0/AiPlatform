import { writeFile, mkdir, rename } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { asyncBufferFromUrl, parquetReadObjects } from "hyparquet";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const DATA_ROOT = process.env.OUTPUT_DIR ?? path.join(ROOT, "data");
const MODELS_DIR = path.join(DATA_ROOT, "models");

const OPENROUTER_URL = "https://openrouter.ai/api/v1/models";
const HF = (process.env.HF_ENDPOINT ?? "https://hf-mirror.com").replace(/\/$/, "");
const ARENA_DATASET = "lmarena-ai/leaderboard-dataset";
const arenaFile = (table) =>
  `${HF}/datasets/${ARENA_DATASET}/resolve/main/${table}/latest-00000-of-00001.parquet`;
const ARENA_PAGE = `https://huggingface.co/datasets/${ARENA_DATASET}`;
const REVISION = "main";

const DIMENSIONS = [
  { key: "overall", label: "通用", table: "text", category: "overall", metric: "elo" },
  { key: "chinese", label: "中文", table: "text", category: "chinese", metric: "elo" },
  { key: "coding", label: "代码", table: "text", category: "coding", metric: "elo" },
  { key: "math", label: "推理/数学", table: "text", category: "math", metric: "elo" },
  { key: "writing", label: "写作", table: "text", category: "creative_writing", metric: "elo" },
  { key: "instruction", label: "指令遵循", table: "text", category: "instruction_following", metric: "elo" },
  { key: "long_context", label: "长上下文", table: "text", category: "longer_query", metric: "elo" },
  { key: "multimodal", label: "多模态", table: "vision", category: "overall", metric: "elo" },
  { key: "agent", label: "Agent 工具调用", table: "agent", category: "overall", metric: "ips" },
];

const SCENES = {
  coding: {
    label: "编程",
    weights: { coding: 45, agent: 15, math: 15, instruction: 15, overall: 10 },
  },
  writing: {
    label: "创作",
    weights: { writing: 50, chinese: 15, overall: 20, instruction: 15 },
  },
  qa: {
    label: "对话",
    weights: { overall: 30, instruction: 20, chinese: 20, math: 15, long_context: 15 },
  },
};

const TYPICAL_TOKENS = { input: 2000, output: 1000 };

async function fetchJson(url) {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(30000),
    headers: { accept: "application/json", "user-agent": "AiPlatformModelsPipeline/0.2" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function fetchArena(table) {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const file = await asyncBufferFromUrl({ url: arenaFile(table) });
      const rows = await parquetReadObjects({ file });
      return rows.map((row) => {
        const clean = {};
        for (const [key, value] of Object.entries(row)) {
          clean[key] = typeof value === "bigint" ? Number(value) : value;
        }
        return clean;
      });
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 1500 * (attempt + 1)));
    }
  }
  throw lastError;
}

const perMillion = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0
    ? Number((number * 1_000_000).toFixed(4))
    : null;
};

const VARIANT_WORDS = new Set([
  "max", "high", "medium", "low", "thinking", "effort", "extended", "reasoning",
  "preview", "experimental", "exp", "beta", "alpha", "instruct", "chat",
  "batch", "tee", "free",
]);

function normalizeName(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/^.*?:\s*/, (prefix) => (prefix.includes("/") ? prefix : ""))
    .replace(/:[a-z0-9_-]+$/g, "")
    .replace(/\(([^)]*)\)/g, (_, inner) =>
      inner
        .split(/[\s,/]+/)
        .filter((word) => !VARIANT_WORDS.has(word))
        .join(" "),
    )
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
    .split(" ")
    .filter((word) => word && !VARIANT_WORDS.has(word))
    .join(" ")
    .trim();
}

const roundTo = (value, digits) => {
  if (value == null) return null;
  const number = Number(value);
  return Number.isFinite(number) ? Number(number.toFixed(digits)) : null;
};

const arenaIndex = new Map();
function indexArena(rows, dim) {
  const metric = dim.metric ?? "elo";
  const digits = metric === "ips" ? 4 : 1;
  const byRank = rows
    .filter((row) => row.category === dim.category)
    .sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
  const total = byRank.length;
  for (const row of byRank) {
    if (!Number.isFinite(row.rank) || total === 0) continue;
    const key = normalizeName(row.model_name);
    if (!key) continue;
    const value =
      metric === "ips"
        ? Number(row.score)
        : row.rating != null
          ? Number(row.rating)
          : Number(row.score) * (dim.scale ?? 1);
    if (!Number.isFinite(value)) continue;
    const entry = {
      arena_model: row.model_name,
      organization: row.organization ?? null,
      value: roundTo(value, digits),
      rank: row.rank,
      total,
      percentile: Number((((total - row.rank + 1) / total) * 100).toFixed(1)),
      ci_low:
        metric === "ips"
          ? roundTo(row.score_ci_lower, digits)
          : (row.rating_lower ?? row.score_ci_lower ?? null),
      ci_high:
        metric === "ips"
          ? roundTo(row.score_ci_upper, digits)
          : (row.rating_upper ?? row.score_ci_upper ?? null),
      votes: row.vote_count ?? row.observation_count ?? null,
      as_of: row.leaderboard_publish_date ?? null,
    };
    const list = arenaIndex.get(key) ?? [];
    list.push({ dim: dim.key, entry });
    arenaIndex.set(key, list);
  }
}

const AGENT_BOARD_DEFS = [
  { key: "overall", table: "agent", label: "总榜", metric: "ips" },
  { key: "bash_reliability", table: "agent_bash_reliability", label: "Bash 可靠性", metric: "ips" },
  { key: "praise_complaint", table: "agent_praise_complaint", label: "好评/抱怨", metric: "ips" },
  { key: "steerability", table: "agent_steerability", label: "可操控性", metric: "ips" },
  { key: "task_outcome", table: "agent_task_outcome_explicit", label: "任务结果", metric: "ips" },
  { key: "tool_hallucination", table: "agent_tool_hallucination", label: "工具幻觉", metric: "ips" },
  {
    key: "capability",
    table: "agent_capability",
    label: "能力指数",
    metric: "index",
    categories: ["overall", "chat", "code", "work"],
  },
  {
    key: "tool_efficiency",
    table: "agent_tool_efficiency",
    label: "工具效率",
    metric: "index",
    categories: ["overall", "chat", "code", "work"],
  },
];

function buildAgentBoard(def, rows) {
  const ips = def.metric === "ips";
  const digits = ips ? 4 : 1;
  const usable = rows.filter((row) => Number.isFinite(row.rank) && row.model_name);
  const categories = ips
    ? []
    : (def.categories ?? [...new Set(usable.map((row) => row.category ?? "overall"))]);
  const totals = new Map();
  for (const row of usable) {
    const category = row.category ?? "overall";
    totals.set(category, (totals.get(category) ?? 0) + 1);
  }
  const sorted = [...usable].sort((a, b) => {
    if (!ips) {
      const diff =
        categories.indexOf(a.category ?? "overall") - categories.indexOf(b.category ?? "overall");
      if (diff !== 0) return diff;
    }
    return a.rank - b.rank;
  });
  const rowsOut = sorted.map((row) => {
    const category = row.category ?? "overall";
    const low = ips ? row.score_ci_lower : row.index_score_ci_lower;
    const high = ips ? row.score_ci_upper : row.index_score_ci_upper;
    return {
      model: String(row.model_name ?? ""),
      organization: row.organization ?? null,
      score: roundTo(ips ? row.score : row.index_score, digits),
      ci: low != null && high != null ? [roundTo(low, digits), roundTo(high, digits)] : null,
      rank: row.rank,
      total: totals.get(category) ?? 0,
      category,
      observations: ips ? (row.observation_count ?? null) : null,
      sessions: row.session_count ?? null,
      cost_per_task_usd:
        ips && row.cost_per_task_p50 != null ? roundTo(row.cost_per_task_p50, 2) : null,
      output_tokens_per_task:
        ips && row.output_tokens_per_task_p50 != null
          ? roundTo(row.output_tokens_per_task_p50, 1)
          : null,
      as_of: row.leaderboard_publish_date ?? null,
    };
  });
  const dates = [...new Set(rowsOut.map((row) => row.as_of).filter(Boolean))].sort();
  return {
    label: def.label,
    metric: def.metric,
    as_of: dates.at(-1) ?? null,
    ...(ips ? {} : { categories }),
    rows: rowsOut,
  };
}

const sourceNotes = [];
const arenaTables = ["text", "vision", "agent"];
const tableRows = {};
const arenaErrors = [];
for (const table of arenaTables) {
  try {
    tableRows[table] = await fetchArena(table);
  } catch (error) {
    arenaErrors.push(`${table}: ${error?.message ?? error}`);
  }
}
for (const dim of DIMENSIONS) {
  const rows = tableRows[dim.table];
  if (!rows) continue;
  indexArena(rows, dim);
}
const arenaAsOf = [
  ...new Set(
    Object.values(tableRows)
      .flat()
      .map((row) => row.leaderboard_publish_date)
      .filter(Boolean),
  ),
].sort();

const agentArenaBoards = {};
const agentArenaErrors = [];
for (const def of AGENT_BOARD_DEFS) {
  let rows = def.key === "overall" ? tableRows.agent : undefined;
  if (!rows) {
    try {
      rows = await fetchArena(def.table);
    } catch (error) {
      agentArenaErrors.push(`${def.table}: ${error?.message ?? error}`);
      continue;
    }
  }
  if (!Array.isArray(rows) || rows.length === 0) {
    agentArenaErrors.push(`${def.table}: 空表`);
    continue;
  }
  agentArenaBoards[def.key] = buildAgentBoard(def, rows);
}
const agentArenaDates = [
  ...new Set(Object.values(agentArenaBoards).map((board) => board.as_of).filter(Boolean)),
].sort();
const agentArena = {
  as_of: agentArenaDates.at(-1) ?? null,
  source_url: ARENA_PAGE,
  license: "CC-BY-4.0",
  metric_note: "score 为 IPS τ̂（非 Elo，可为负）；index_score 为官方指数分；名次以数据集 rank 为准",
  boards: agentArenaBoards,
};

const openrouter = await fetchJson(OPENROUTER_URL);
const asOf = new Date().toISOString();

const VARIANT_KINDS = new Set(["batch", "tee", "free", "extended"]);
const groups = new Map();
for (const model of openrouter.data ?? []) {
  const pricing = model.pricing ?? {};
  const input = perMillion(pricing.prompt);
  const output = perMillion(pricing.completion);
  if (input == null && output == null) continue;
  const id = String(model.id ?? "");
  const suffix = (id.match(/:([a-z0-9_-]+)$/i)?.[1] ?? "").toLowerCase();
  const idBase = suffix ? id.slice(0, -(suffix.length + 1)) : id;
  const entry = {
    id,
    kind: suffix ? (VARIANT_KINDS.has(suffix) ? suffix : "other") : null,
    name: model.name ?? id,
    context_length: model.context_length ?? null,
    modalities:
      model.architecture?.input_modalities ?? model.architecture?.modality ?? [],
    output_modalities: model.architecture?.output_modalities ?? [],
    pricing: { input_per_m: input, output_per_m: output },
    cost_per_run_usd:
      input != null && output != null
        ? Number(
            (
              (TYPICAL_TOKENS.input / 1_000_000) * input +
              (TYPICAL_TOKENS.output / 1_000_000) * output
            ).toFixed(4),
          )
        : null,
  };
  const list = groups.get(idBase) ?? [];
  list.push(entry);
  groups.set(idBase, list);
}

const models = [];
const matchedArenaNames = new Set();
let variantCount = 0;
for (const [idBase, entries] of groups) {
  const base = entries.find((entry) => entry.kind === null) ?? null;
  const head = base ?? entries[0];
  const vendor = idBase.split("/")[0] || "unknown";
  const displayBase = String(head.name ?? idBase)
    .replace(/^[^:]+:\s*/, "")
    .replace(/\s*\((batch|tee|free|extended)\)\s*$/i, "")
    .trim();
  const candidates = new Set([
    normalizeName(idBase.split("/").slice(1).join("/") || idBase),
    normalizeName(displayBase),
  ]);
  let arenaEntries = [];
  for (const candidate of candidates) {
    if (candidate && arenaIndex.has(candidate)) {
      arenaEntries = arenaIndex.get(candidate);
      break;
    }
  }
  const scores = {};
  for (const { dim, entry } of arenaEntries) {
    if (scores[dim]) continue;
    scores[dim] = {
      value: entry.value,
      percentile: entry.percentile,
      rank: entry.rank,
      total: entry.total,
      arena_model: entry.arena_model,
      as_of: entry.as_of,
      votes: entry.votes,
      ci: entry.ci_low != null ? [entry.ci_low, entry.ci_high] : null,
    };
    matchedArenaNames.add(entry.arena_model);
  }
  const variants = entries
    .filter((entry) => entry.kind !== null)
    .map((entry) => ({
      kind: entry.kind,
      id: entry.id,
      pricing: entry.pricing,
      cost_per_run_usd: entry.cost_per_run_usd,
    }));
  variantCount += variants.length;
  models.push({
    id: idBase,
    name: displayBase || idBase,
    vendor,
    context_length: head.context_length,
    modalities: head.modalities,
    output_modalities: head.output_modalities,
    pricing: base
      ? base.pricing
      : { input_per_m: null, output_per_m: null },
    cost_per_run_usd: base ? base.cost_per_run_usd : null,
    variants,
    scores,
    source: "openrouter+lmarena",
    as_of: asOf,
  });
}
models.sort((a, b) => (a.pricing.input_per_m ?? Infinity) - (b.pricing.input_per_m ?? Infinity));

const scored = models.filter((model) => Object.keys(model.scores).length > 0);
sourceNotes.push(
  `LMArena 分榜（text/vision/agent latest）经 ${HF} 镜像读取；许可 CC-BY-4.0；各维度分值与该榜 as_of 日期随行附带。`,
);
if (arenaErrors.length > 0) {
  sourceNotes.push(`部分榜表获取失败已跳过：${arenaErrors.join("；")}`);
}

const payload = {
  schema_version: 3,
  generated_at: asOf,
  as_of: asOf.slice(0, 10),
  arena_as_of: arenaAsOf,
  match_stats: {
    openrouter_models: models.length,
    variants: variantCount,
    matched_models: scored.length,
    arena_names_used: matchedArenaNames.size,
  },
  typical_tokens: TYPICAL_TOKENS,
  dimensions: DIMENSIONS.map(({ key, label, metric }) => ({ key, label, metric })),
  scenes: SCENES,
  sources: [
    {
      name: "OpenRouter Models API（价格/上下文/模态）",
      url: OPENROUTER_URL,
      as_of: asOf,
      license: "OpenRouter ToS",
      note: "价格以接口返回为准（美元/百万 token）。",
    },
    {
      name: "LMArena Leaderboard Dataset（人类偏好与 Agent 榜）",
      url: `${ARENA_PAGE}/tree/${REVISION}`,
      as_of: arenaAsOf.join(", "),
      license: "CC-BY-4.0",
      note: sourceNotes.join(" "),
    },
    {
      name: "LMArena Agent Arena（子榜：总榜 / Bash 可靠性 / 好评抱怨 / 可操控性 / 任务结果 / 工具幻觉 / 能力指数 / 工具效率）",
      url: ARENA_PAGE,
      as_of: agentArenaDates.join(", ") || "—",
      license: "CC-BY-4.0",
      note: `经 ${HF} 镜像读取；score 为 IPS τ̂（非 Elo，可为负）；index_score 为官方指数分；名次以数据集 rank 为准；bash 信号 2026-10-12 起改用 bash_reliability（旧表 agent_bash_recovery_steps 不收录）；独立榜，不与 OpenRouter 模型名匹配。${
        agentArenaErrors.length > 0
          ? `部分子榜获取失败已跳过：${agentArenaErrors.join("；")}`
          : ""
      }`.trim(),
    },
  ],
  agent_arena: agentArena,
  models,
};

await mkdir(MODELS_DIR, { recursive: true });
const file = path.join(MODELS_DIR, "latest.json");
await writeFile(`${file}.tmp`, `${JSON.stringify(payload, null, 1)}\n`, "utf8");
await rename(`${file}.tmp`, file);
console.log(
  `models: ${models.length} base models (+${variantCount} variants), ${scored.length} with arena scores, arena_names=${matchedArenaNames.size}`,
);
console.log(
  `agent_arena: ${Object.keys(agentArenaBoards).length}/${AGENT_BOARD_DEFS.length} boards [${Object.entries(
    agentArenaBoards,
  )
    .map(([key, board]) => `${key}=${board.rows.length}`)
    .join(", ")}]${agentArenaErrors.length > 0 ? ` failed: ${agentArenaErrors.join("; ")}` : ""}`,
);
