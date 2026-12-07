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
  { key: "overall", label: "通用", table: "text", category: "overall" },
  { key: "chinese", label: "中文", table: "text", category: "chinese" },
  { key: "coding", label: "代码", table: "text", category: "coding" },
  { key: "math", label: "推理/数学", table: "text", category: "math" },
  { key: "writing", label: "写作", table: "text", category: "creative_writing" },
  { key: "instruction", label: "指令遵循", table: "text", category: "instruction_following" },
  { key: "long_context", label: "长上下文", table: "text", category: "longer_query" },
  { key: "multimodal", label: "多模态", table: "vision", category: "overall" },
  { key: "agent", label: "Agent 工具调用", table: "agent", category: "overall", scale: 100 },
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
    label: "问答",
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

const arenaIndex = new Map();
function indexArena(rows, dim, scale = 1) {
  const byRank = rows
    .filter((row) => row.category === dim.category)
    .sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
  const total = byRank.length;
  for (const row of byRank) {
    if (!Number.isFinite(row.rank) || total === 0) continue;
    const key = normalizeName(row.model_name);
    if (!key) continue;
    const value =
      row.rating != null ? Number(row.rating) : Number(row.score) * scale;
    if (!Number.isFinite(value)) continue;
    const entry = {
      arena_model: row.model_name,
      organization: row.organization ?? null,
      value: Number(value.toFixed(1)),
      rank: row.rank,
      total,
      percentile: Number((((total - row.rank + 1) / total) * 100).toFixed(1)),
      ci_low: row.rating_lower ?? row.score_ci_lower ?? null,
      ci_high: row.rating_upper ?? row.score_ci_upper ?? null,
      votes: row.vote_count ?? row.observation_count ?? null,
      as_of: row.leaderboard_publish_date ?? null,
    };
    const list = arenaIndex.get(key) ?? [];
    list.push({ dim: dim.key, entry });
    arenaIndex.set(key, list);
  }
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
  indexArena(rows, dim, dim.scale ?? 1);
}
const arenaAsOf = [
  ...new Set(
    Object.values(tableRows)
      .flat()
      .map((row) => row.leaderboard_publish_date)
      .filter(Boolean),
  ),
].sort();

const openrouter = await fetchJson(OPENROUTER_URL);
const asOf = new Date().toISOString();

const models = [];
const matchedArenaNames = new Set();
for (const model of openrouter.data ?? []) {
  const pricing = model.pricing ?? {};
  const input = perMillion(pricing.prompt);
  const output = perMillion(pricing.completion);
  if (input == null && output == null) continue;
  const id = String(model.id ?? "");
  const vendor = id.split("/")[0] || "unknown";
  const idBase = id.replace(/:[a-z0-9_-]+$/i, "");
  const displayBase = String(model.name ?? "").replace(/^[^:]+:\s*/, "");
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
  models.push({
    id,
    name: model.name ?? id,
    vendor,
    context_length: model.context_length ?? null,
    modalities: model.architecture?.input_modalities ?? model.architecture?.modality ?? [],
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
  schema_version: 2,
  generated_at: asOf,
  as_of: asOf.slice(0, 10),
  arena_as_of: arenaAsOf,
  match_stats: {
    openrouter_models: models.length,
    matched_models: scored.length,
    arena_names_used: matchedArenaNames.size,
  },
  typical_tokens: TYPICAL_TOKENS,
  dimensions: DIMENSIONS.map(({ key, label }) => ({ key, label })),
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
  ],
  models,
};

await mkdir(MODELS_DIR, { recursive: true });
const file = path.join(MODELS_DIR, "latest.json");
await writeFile(`${file}.tmp`, `${JSON.stringify(payload, null, 1)}\n`, "utf8");
await rename(`${file}.tmp`, file);
console.log(
  `models: ${models.length} models, ${scored.length} with arena scores, arena_names=${matchedArenaNames.size}`,
);
