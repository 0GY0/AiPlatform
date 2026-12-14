import { XMLParser } from "fast-xml-parser";
import { readFile, writeFile, mkdir, rename } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import crypto from "node:crypto";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const DATA_ROOT = process.env.OUTPUT_DIR ?? path.join(ROOT, "data");
const NEWS_DIR = path.join(DATA_ROOT, "news");
const MODE = process.argv[2] ?? "all";
const UA = "AiPlatformNewsPipeline/0.1";

const AI_KEYWORDS =
  /(\bai\b|a\.i\.|\bllms?\b|gpt|chatgpt|openai|anthropic|claude|gemini|deepmind|mistral|llama|qwen|deepseek|kimi|minimax|glm|copilot|agents?\b|agentic|multimodal|diffusion|transformer|inference|fine-?tun|machine learning|deep learning|neural|hugging ?face|nvidia|gpu|人工智能|大模型|模型|智能体|多模态|生成式|机器学习|深度学习|算力|芯片|具身|机器人|文心|通义|豆包|元宝|即梦|可灵)/i;

const CATEGORY_RULES = [
  ["event", /((?<!脑)(?<!神经)活动|大赛|挑战赛|竞赛|黑客松|hackathon|参赛|报名|征集|福利|赠送|免费领取|免费领|限时免费|限免|抽奖|奖品|奖金|瓜分|邀请有礼|邀请奖励|体验金|\bgiveaway\b|\bcontest\b|\bsweepstakes\b|\bfree credits?\b)/i],
  ["policy", /(监管|法规|法案|政策|合规|版权|诉讼|禁令|regulation|policy|ai act|lawsuit|copyright)/i],
  ["industry", /(融资|估值|收购|并购|上市|ipo|合作|投资|funding|raises?\b|valuation|acqui|partner|investment)/i],
  ["research", /(论文|研究|基准|评测|榜单|paper|research|benchmark|study|arxiv)/i],
  ["model", /(模型|大模型|多模态|开源|model|\bllm\b|gpt|claude|gemini|llama|qwen|deepseek|kimi|glm|minimax|mistral)/i],
  ["tool", /(工具|插件|编辑器|\bide\b|tool|plugin|extension|copilot|\bcli\b|sdk)/i],
  ["product", /(产品|功能|应用|\bapp\b|feature|launch|update|发布|上线|推出)/i],
];

const XML = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "@_",
  textNodeName: "#text",
  cdataPropName: "__cdata",
  trimValues: true,
});

function asArray(value) {
  if (value == null) return [];
  return Array.isArray(value) ? value : [value];
}

function stripHtml(input) {
  return decodeEntities(
    String(input ?? "")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

function decodeEntities(text) {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) =>
      String.fromCodePoint(parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(Number(dec)))
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
}

function nodeText(node) {
  if (node == null) return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return nodeText(node[0]);
  if (typeof node === "object") {
    if (node.__cdata != null) return String(node.__cdata);
    if (node["#text"] != null) return String(node["#text"]);
  }
  return "";
}

function pickLink(entry) {
  const link = entry.link;
  if (link == null) return "";
  if (typeof link === "string") return link.trim();
  const candidates = asArray(link);
  const alternate = candidates.find(
    (item) =>
      typeof item === "object" && (item["@_rel"] == null || item["@_rel"] === "alternate"),
  );
  const chosen = alternate ?? candidates[0];
  if (typeof chosen === "string") return chosen.trim();
  return String(chosen?.["@_href"] ?? chosen?.["#text"] ?? chosen?.__cdata ?? "").trim();
}

const IMAGE_EXT = /\.(?:jpe?g|png|webp|gif|avif)(?:[?#]|$)/i;
const VIDEO_EXT = /\.(?:mp4|webm|m3u8|mov)(?:[?#]|$)/i;

function rawText(value) {
  if (value == null) return "";
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(rawText).join(" ");
  if (typeof value === "object") {
    if (value.__cdata != null) return String(value.__cdata);
    if (value["#text"] != null) return String(value["#text"]);
  }
  return "";
}

function attr(node, key) {
  if (node == null) return "";
  if (Array.isArray(node)) return attr(node[0], key);
  if (typeof node !== "object") return key === "href" ? String(node) : "";
  const direct = node[`@_${key}`];
  if (direct != null) return String(direct);
  if (key === "url" && node.href != null) return rawText(node.href);
  return node[key] != null ? rawText(node[key]) : "";
}

function absoluteMedia(raw, base) {
  const text = decodeEntities(String(raw ?? "").trim());
  if (!text || /^data:/i.test(text)) return "";
  try {
    const url = new URL(text, base || undefined);
    return /^https?:$/.test(url.protocol) ? url.toString() : "";
  } catch {
    return "";
  }
}

function isVideoLink(raw) {
  try {
    const url = new URL(raw);
    const host = url.hostname.replace(/^www\./i, "").toLowerCase();
    const path = url.pathname.toLowerCase();
    if (host === "youtu.be") return true;
    if (host.endsWith("youtube.com")) {
      return /\/(watch|shorts|embed|live|v)\b/.test(path);
    }
    if (host.endsWith("bilibili.com")) return /\/video\//.test(path);
    if (host.endsWith("vimeo.com")) return /^\/\d+/.test(path);
    if (host.endsWith("douyin.com") || host.endsWith("ixigua.com")) return true;
    return false;
  } catch {
    return false;
  }
}

function mediaNodes(entry) {
  const out = [];
  const walk = (value, hint) => {
    for (const node of asArray(value)) {
      if (!node || typeof node !== "object") continue;
      if (node["@_url"] || node["@_href"]) out.push({ node, hint });
      for (const key of ["media:content", "media:thumbnail", "media:group", "media:community"]) {
        if (node[key] != null) walk(node[key], key === "media:thumbnail" ? "thumbnail" : hint);
      }
    }
  };
  for (const key of ["media:content", "media:thumbnail", "media:group", "itunes:image", "image", "enclosure"]) {
    const hint = key === "media:thumbnail" || key === "itunes:image" ? "thumbnail" : key;
    walk(entry[key], hint);
  }
  for (const link of asArray(entry.link)) {
    if (link && typeof link === "object" && link["@_rel"] === "enclosure") {
      out.push({ node: link, hint: "enclosure" });
    }
  }
  return out;
}

function imageFromHtml(value, base) {
  const html = rawText(value);
  const match =
    /<img\b[^>]*?\s(?:data-src|data-original|data-lazy-src|src)\s*=\s*["']([^"']+)["']/i.exec(html);
  return match ? absoluteMedia(match[1], base) : "";
}

function videoFromHtml(value, base) {
  const html = rawText(value);
  const match = /<video\b[^>]*?\ssrc\s*=\s*["']([^"']+)["']/i.exec(html);
  return match ? absoluteMedia(match[1], base) : "";
}

function extractMedia(entry, link) {
  let image = "";
  let video = "";
  for (const { node, hint } of mediaNodes(entry)) {
    const raw = node["@_url"] ?? node["@_href"] ?? "";
    const url = absoluteMedia(raw, link);
    if (!url) continue;
    const type = `${node["@_type"] ?? ""} ${node["@_medium"] ?? ""}`.toLowerCase();
    const width = Number(node["@_width"]);
    const height = Number(node["@_height"]);
    const tooSmall = (width > 0 && width < 80) || (height > 0 && height < 80);
    if (!video && (type.includes("video") || VIDEO_EXT.test(url) || (hint === "content" && isVideoLink(url)))) {
      video = url;
    }
    if (
      !image &&
      !tooSmall &&
      (hint === "thumbnail" || type.includes("image") || IMAGE_EXT.test(url))
    ) {
      image = url;
    }
  }
  const htmlFields = [
    entry["content:encoded"],
    entry.content,
    entry.description,
    entry.summary,
  ];
  for (const field of htmlFields) {
    if (!image) image = imageFromHtml(field, link);
    if (!video) video = videoFromHtml(field, link);
    if (image && video) break;
  }
  if (!video && isVideoLink(link)) video = link;
  return { image: image || null, video: video || null };
}

function normalizeUrl(raw) {
  try {
    const url = new URL(String(raw).trim());
    url.hash = "";
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_|spm|ref$|source$|from$|share)/i.test(key)) {
        url.searchParams.delete(key);
      }
    }
    return url.toString().replace(/\/$/, "");
  } catch {
    return String(raw ?? "").trim();
  }
}

function toIso(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function categorize(title, summary) {
  const haystack = `${title} ${summary}`;
  for (const [code, rule] of CATEGORY_RULES) {
    if (rule.test(haystack)) return code;
  }
  return "other";
}

function fnv1a64(text) {
  let hash = 0xcbf29ce484222325n;
  for (let i = 0; i < text.length; i++) {
    hash ^= BigInt(text.charCodeAt(i));
    hash = (hash * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return hash;
}

function simhash(title) {
  const norm = title
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]/gu, "");
  const grams = [];
  for (let i = 0; i < norm.length - 1; i++) grams.push(norm.slice(i, i + 2));
  if (!grams.length) grams.push(norm || title);
  const vector = new Array(64).fill(0);
  for (const gram of grams) {
    const hash = fnv1a64(gram);
    for (let bit = 0; bit < 64; bit++) {
      vector[bit] += (hash >> BigInt(bit)) & 1n ? 1 : -1;
    }
  }
  let out = 0n;
  for (let bit = 0; bit < 64; bit++) {
    if (vector[bit] > 0) out |= 1n << BigInt(bit);
  }
  return out;
}

function hammingDistance(a, b) {
  let x = a ^ b;
  let count = 0;
  while (x) {
    count += Number(x & 1n);
    x >>= 1n;
  }
  return count;
}

async function fetchText(url) {
  const res = await fetch(url, {
    redirect: "follow",
    signal: AbortSignal.timeout(20000),
    headers: {
      "user-agent": UA,
      accept:
        "application/rss+xml, application/atom+xml, application/xml, text/xml, application/json;q=0.9, */*;q=0.5",
      "accept-language": "zh-CN,zh;q=0.9,en;q=0.8",
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buffer = Buffer.from(await res.arrayBuffer());
  const contentType = res.headers.get("content-type") ?? "";
  const charset =
    /charset=([\w-]+)/i.exec(contentType)?.[1] ??
    /encoding=["']([\w-]+)["']/i.exec(buffer.toString("latin1", 0, 300))?.[1] ??
    "utf-8";
  try {
    return new TextDecoder(charset.toLowerCase()).decode(buffer);
  } catch {
    return buffer.toString("utf8");
  }
}

function parseRss(xml, source) {
  const doc = XML.parse(xml);
  const entries = doc.rss?.channel?.item
    ? asArray(doc.rss.channel.item)
    : asArray(doc.feed?.entry);
  const items = [];
  for (const entry of entries) {
    const title = stripHtml(nodeText(entry.title));
    const link = pickLink(entry);
    if (!title || !link) continue;
    const media = extractMedia(entry, link);
    const group = asArray(entry["media:group"])[0];
    const description = stripHtml(
      nodeText(
        entry.description ??
          entry.summary ??
          entry["content:encoded"] ??
          entry.content ??
          group?.["media:description"],
      ),
    );
    items.push({
      title,
      url: normalizeUrl(link),
      summary: description,
      published_at: toIso(
        nodeText(entry.pubDate ?? entry.published ?? entry.updated ?? entry["dc:date"]),
      ),
      source: source.name,
      lang: source.lang,
      weight: source.weight,
      image: media.image,
      video: media.video,
    });
  }
  return items;
}

function parseHn(json, source) {
  const data = JSON.parse(json);
  const items = [];
  for (const hit of asArray(data.hits)) {
    const title = stripHtml(hit.title ?? "");
    if (!title) continue;
    const url = normalizeUrl(
      hit.url ?? `https://news.ycombinator.com/item?id=${hit.objectID}`,
    );
    items.push({
      title,
      url,
      summary: "",
      published_at: toIso(hit.created_at),
      source: source.name,
      lang: "en",
      weight: source.weight,
      image: null,
      video: null,
    });
  }
  return items;
}

function parseJsonUpstream(json, source) {
  const data = JSON.parse(json);
  const items = [];
  for (const item of asArray(data.items)) {
    if (!item.title || !item.url) continue;
    const link = normalizeUrl(item.url);
    const image = [
      item.image,
      item.image_url,
      item.imageUrl,
      item.thumbnail,
      item.thumbnail_url,
      item.picture,
      item.cover,
      item.media?.image,
    ]
      .map((value) => absoluteMedia(value, link))
      .find(Boolean);
    const video = [
      item.video,
      item.video_url,
      item.videoUrl,
      item.media?.video,
    ]
      .map((value) => absoluteMedia(value, link))
      .find(Boolean);
    items.push({
      title: stripHtml(item.title),
      url: link,
      summary: stripHtml(item.summary ?? item.description ?? ""),
      published_at: toIso(item.published_at ?? item.publishedAt),
      source: item.source ?? source.name,
      lang: item.lang ?? source.lang,
      weight: source.weight,
      image: image ?? null,
      video: video ?? (isVideoLink(link) ? link : null),
    });
  }
  return items;
}

function relevant(item, source) {
  if (source.filter === "all") return true;
  return AI_KEYWORDS.test(`${item.title} ${item.summary}`);
}

function clusterItems(items) {
  const clusters = [];
  for (const item of items) {
    item.hash = simhash(item.title);
    let joined = false;
    for (const cluster of clusters) {
      if (
        cluster.urls.has(item.url) ||
        hammingDistance(cluster.hash, item.hash) <= 3
      ) {
        cluster.items.push(item);
        cluster.urls.add(item.url);
        joined = true;
        break;
      }
    }
    if (!joined) {
      clusters.push({ hash: item.hash, urls: new Set([item.url]), items: [item] });
    }
  }
  const now = Date.now();
  return clusters.map((cluster) => {
    const sources = new Set(cluster.items.map((item) => item.source));
    const representative = cluster.items.reduce((best, current) =>
      current.weight > best.weight ||
      (current.weight === best.weight && current.summary.length > best.summary.length)
        ? current
        : best,
    );
    const publishedAt = cluster.items
      .map((item) => new Date(item.published_at).getTime())
      .sort((a, b) => a - b)[0];
    const ageHours = Math.max(0, (now - publishedAt) / 3_600_000);
    const heat =
      cluster.items.reduce((sum, item) => sum + item.weight, 0) +
      3 * Math.max(0, sources.size - 1) +
      Math.exp(-ageHours / 18);
    return {
      id: crypto.createHash("sha1").update(representative.url).digest("hex").slice(0, 16),
      title: representative.title,
      url: representative.url,
      summary: cluster.items
        .map((item) => item.summary)
        .sort((a, b) => b.length - a.length)[0],
      source: representative.source,
      sources: [...sources],
      lang: representative.lang,
      category: categorize(representative.title, representative.summary),
      published_at: new Date(publishedAt).toISOString(),
      heat: Number(heat.toFixed(2)),
      image: representative.image || cluster.items.find((item) => item.image)?.image || null,
      video: representative.video || cluster.items.find((item) => item.video)?.video || null,
    };
  });
}

function withinHours(items, hours) {
  const cutoff = Date.now() - hours * 3_600_000;
  return items.filter((item) => new Date(item.published_at).getTime() >= cutoff);
}

const FULL_RANGE =
  /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日(?:\s*\d{1,2}\s*[:：]\s*\d{2})?\s*(?:至|到|~|～|—|–|-)\s*(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日/g;
const MD_RANGE =
  /(\d{1,2})\s*月\s*(\d{1,2})\s*日?\s*(?:至|到|~|～|—|–|-)\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/g;
const FROM_NOW_RANGE =
  /即日起\s*(?:至|到|~|～|—|–|-)\s*(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*日/g;

function pad2(value) {
  return String(value).padStart(2, "0");
}

function isoDate(year, month, day) {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function validMonthDay(month, day) {
  return month >= 1 && month <= 12 && day >= 1 && day <= 31;
}

function parseDateRange(text, today = shanghaiDate()) {
  const haystack = String(text ?? "");
  const ranges = [];
  for (const match of haystack.matchAll(FULL_RANGE)) {
    const [, sy, sm, sd, ey, em, ed] = match;
    const [startMonth, startDay, endMonth, endDay] = [sm, sd, em, ed].map(Number);
    if (!validMonthDay(startMonth, startDay) || !validMonthDay(endMonth, endDay)) continue;
    const startYear = Number(sy);
    const endYear = ey ? Number(ey) : endMonth < startMonth ? startYear + 1 : startYear;
    ranges.push({
      start: isoDate(startYear, startMonth, startDay),
      end: isoDate(endYear, endMonth, endDay),
    });
  }
  for (const match of haystack.matchAll(MD_RANGE)) {
    const [, sm, sd, em, ed] = match;
    const [startMonth, startDay, endMonth, endDay] = [sm, sd, em, ed].map(Number);
    if (!validMonthDay(startMonth, startDay) || !validMonthDay(endMonth, endDay)) continue;
    const startYear = Number(today.slice(0, 4));
    const endYear = endMonth < startMonth ? startYear + 1 : startYear;
    ranges.push({
      start: isoDate(startYear, startMonth, startDay),
      end: isoDate(endYear, endMonth, endDay),
    });
  }
  for (const match of haystack.matchAll(FROM_NOW_RANGE)) {
    const [, ey, em, ed] = match;
    const [endMonth, endDay] = [em, ed].map(Number);
    if (!validMonthDay(endMonth, endDay)) continue;
    const endYear = ey ? Number(ey) : Number(today.slice(0, 4));
    ranges.push({ start: today, end: isoDate(endYear, endMonth, endDay) });
  }
  if (!ranges.length) return null;
  ranges.sort((a, b) => a.end.localeCompare(b.end));
  return {
    start: ranges.map((range) => range.start).sort()[0],
    end: ranges[ranges.length - 1].end,
  };
}

async function summarize(item) {
  const base = process.env.SUMMARY_API_BASE?.replace(/\/$/, "");
  const key = process.env.SUMMARY_API_KEY;
  const model = process.env.SUMMARY_MODEL;
  if (!base || !key || !model) return null;
  const text = (item.summary || item.title).slice(0, 1200);
  const res = await fetch(`${base}/chat/completions`, {
    method: "POST",
    signal: AbortSignal.timeout(30000),
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      max_tokens: 160,
      messages: [
        {
          role: "system",
          content:
            "你是 AI 资讯编辑。把用户给出的标题与正文概括为不超过 80 个字的中文摘要，只输出摘要正文，不要引号与前缀。",
        },
        { role: "user", content: `标题：${item.title}\n正文：${text}` },
      ],
    }),
  });
  if (!res.ok) throw new Error(`summary HTTP ${res.status}`);
  const data = await res.json();
  const content = String(data.choices?.[0]?.message?.content ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return content ? [...content].slice(0, 80).join("") : null;
}

function truncate(text) {
  return [...text.replace(/\s+/g, " ").trim()].slice(0, 80).join("");
}

async function buildDailyItems(items) {
  let windowed = withinHours(items, 24);
  if (windowed.length < 30) windowed = withinHours(items, 48);
  windowed.sort((a, b) => b.heat - a.heat);
  const hasApi = Boolean(
    process.env.SUMMARY_API_BASE && process.env.SUMMARY_API_KEY && process.env.SUMMARY_MODEL,
  );
  let successCount = 0;
  let failureCount = 0;

  const queue = [...windowed];
  const workers = Array.from({ length: hasApi ? 3 : 0 }, async () => {
    while (queue.length) {
      const item = queue.shift();
      if (!item.summary) continue;
      try {
        const summary = await summarize(item);
        if (summary) {
          item.summary = summary;
          item.summary_source = "server";
          successCount++;
          continue;
        }
        failureCount++;
      } catch {
        failureCount++;
      }
      item.summary = truncate(item.summary);
      item.summary_source = "truncated";
    }
  });
  await Promise.all(workers);
  for (const item of windowed) {
    if (item.summary_source) continue;
    if (item.summary) {
      item.summary = truncate(item.summary);
      item.summary_source = "truncated";
    } else {
      item.summary_source = "none";
    }
  }

  windowed.forEach((item, index) => {
    item.headline = index < 3;
  });
  return {
    items: windowed,
    engine: hasApi ? (successCount > 0 ? "server-api" : "truncation") : "truncation",
    apiStats: hasApi ? { success: successCount, failed: failureCount } : null,
  };
}

function shanghaiDate(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

async function writeJson(file, data) {
  const tmp = `${file}.tmp`;
  await writeFile(tmp, `${JSON.stringify(data, null, 1)}\n`, "utf8");
  await rename(tmp, file);
}

async function collect() {
  const sources = JSON.parse(await readFile(path.join(HERE, "sources.json"), "utf8"));
  const all = [];
  const health = [];
  for (const source of sources) {
    if (!source.enabled || !source.url) continue;
    try {
      const text = await fetchText(source.url);
      const items =
        source.kind === "hn"
          ? parseHn(text, source)
          : source.kind === "json"
            ? parseJsonUpstream(text, source)
            : parseRss(text, source);
      if (!items.length) throw new Error("解析结果为空（源可能已改版或返回非 RSS 内容）");
      const filtered = items.filter((item) => relevant(item, source));
      all.push(...filtered);
      health.push({ name: source.name, ok: true, items: filtered.length });
    } catch (error) {
      health.push({ name: source.name, ok: false, error: String(error.message ?? error) });
    }
  }
  return { clusters: clusterItems(all), health };
}

function activityId(url) {
  return crypto.createHash("sha1").update(url).digest("hex").slice(0, 16);
}

const CHECKIN_TITLE = /每日(?:领取|签到|打卡)|签到(?:领|送|得|有礼|福利|赢)|打卡(?:领|送|得|赢)/;

function isCheckinActivity(title) {
  return CHECKIN_TITLE.test(title);
}

async function fetchDiscourseActivities(source, today) {
  const data = JSON.parse(await fetchText(source.url));
  const topics = asArray(data?.topic_list?.topics);
  const cutoff = Date.now() - (source.max_age_days ?? 90) * 86_400_000;
  const candidates = topics
    .filter((topic) => topic?.id && topic?.title)
    .filter((topic) => !/已结束|已开奖|待开奖/.test(topic.title))
    .filter((topic) => new Date(topic.created_at ?? 0).getTime() >= cutoff)
    .slice(0, source.max_topics ?? 12);
  const items = [];
  for (const topic of candidates) {
    let range = null;
    try {
      const detail = JSON.parse(
        await fetchText(`${source.topic_base}${topic.id}.json`),
      );
      range = parseDateRange(
        stripHtml(detail?.post_stream?.posts?.[0]?.cooked ?? ""),
        today,
      );
    } catch {
      // 正文读不到时按未注明有效期处理
    }
    if (range && range.end < today) continue;
    const url = `${source.topic_base}${topic.id}`;
    items.push({
      id: activityId(url),
      title: stripHtml(topic.title),
      url,
      source: source.name,
      published_at: toIso(topic.created_at),
      expires_at: range?.end ?? null,
    });
  }
  return items;
}

const H1_TAG = /<h1[^>]*>([\s\S]*?)<\/h1>/i;
const TITLE_TAG = /<title[^>]*>([\s\S]*?)<\/title>/i;

async function fetchQoderActivities(source, today) {
  const xml = await fetchText(source.sitemap);
  const lastmods = new Map();
  const urls = [];
  for (const match of xml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const block = match[1];
    const loc = /<loc>([^<]+)<\/loc>/.exec(block)?.[1]?.trim();
    if (!loc || !loc.startsWith(source.prefix)) continue;
    if (/\/(?:list|overview|send|stream)$/.test(loc)) continue;
    lastmods.set(loc, /<lastmod>([^<]+)<\/lastmod>/.exec(block)?.[1]?.trim() ?? null);
    urls.push(loc);
  }
  const items = [];
  for (const url of [...new Set(urls)]) {
    if (items.length >= (source.max_pages ?? 15)) break;
    let html;
    try {
      html = await fetchText(url);
    } catch {
      continue;
    }
    const heading = stripHtml(H1_TAG.exec(html)?.[1] ?? "");
    const title =
      heading ||
      stripHtml(TITLE_TAG.exec(html)?.[1] ?? "").replace(/\s*-\s*Qoder CN$/i, "");
    if (!title || /已结束/.test(title)) continue;
    const range = parseDateRange(stripHtml(html), today);
    if (range && range.end < today) continue;
    items.push({
      id: activityId(url),
      title,
      url,
      source: source.name,
      published_at: lastmods.get(url) ?? null,
      expires_at: range?.end ?? null,
    });
  }
  return items;
}

function staticActivities(source) {
  return asArray(source.entries).map((entry) => ({
    id: activityId(entry.url),
    title: entry.title,
    url: entry.url,
    source: source.name,
    published_at: null,
    expires_at: entry.expires_at ?? null,
  }));
}

async function collectActivities(today) {
  let sources = [];
  try {
    sources = JSON.parse(await readFile(path.join(HERE, "activities.json"), "utf8"));
  } catch {
    return { activities: [], health: [] };
  }
  const activities = [];
  const health = [];
  for (const source of sources) {
    try {
      const items = (
        source.kind === "discourse"
          ? await fetchDiscourseActivities(source, today)
          : source.kind === "qoder-events"
            ? await fetchQoderActivities(source, today)
            : source.kind === "static"
              ? staticActivities(source)
              : []
      ).filter((item) => !isCheckinActivity(item.title) && Boolean(item.expires_at));
      activities.push(...items);
      health.push({ name: source.name, ok: true, items: items.length });
    } catch (error) {
      health.push({ name: source.name, ok: false, error: String(error.message ?? error) });
    }
  }
  activities.sort((a, b) => {
    const aExpires = a.expires_at ?? "9999-12-31";
    const bExpires = b.expires_at ?? "9999-12-31";
    if (aExpires !== bExpires) return aExpires.localeCompare(bExpires);
    return String(b.published_at ?? "").localeCompare(String(a.published_at ?? ""));
  });
  return { activities, health };
}

async function buildHeadlines(clusters, health) {
  const items = withinHours(clusters, 48)
    .sort((a, b) => b.heat - a.heat)
    .slice(0, 60)
    .map((item) => ({ ...item, sources: undefined }));
  const payload = {
    schema_version: 2,
    layer: "headlines",
    generated_at: new Date().toISOString(),
    sources_health: health,
    items,
  };
  await writeJson(path.join(NEWS_DIR, "headlines.json"), payload);
  console.log(`headlines: ${items.length} items, ${health.filter((h) => !h.ok).length} source failures`);
}

async function buildDaily(clusters, health) {
  const { items, engine, apiStats } = await buildDailyItems(
    clusters.map((item) => ({ ...item, sources: undefined })),
  );
  const editionDate = shanghaiDate();
  const { activities, health: activityHealth } = await collectActivities(editionDate);
  const payload = {
    schema_version: 2,
    layer: "daily",
    edition_date: editionDate,
    generated_at: new Date().toISOString(),
    summary_engine: engine,
    summary_api_stats: apiStats,
    sources_health: [...health, ...activityHealth],
    activities,
    items: items.map(({ sources, ...rest }) => rest),
  };
  await writeJson(path.join(NEWS_DIR, `daily-${editionDate}.json`), payload);
  await writeJson(path.join(NEWS_DIR, "latest.json"), payload);
  console.log(
    `daily: ${items.length} items + ${activities.length} activities (${engine}), edition ${editionDate}`,
  );
}

async function main() {
  await mkdir(NEWS_DIR, { recursive: true });
  const { clusters, health } = await collect();
  if (MODE === "headlines" || MODE === "all") await buildHeadlines(clusters, health);
  if (MODE === "daily" || MODE === "all") await buildDaily(clusters, health);
  await writeJson(path.join(NEWS_DIR, "sources-status.json"), {
    generated_at: new Date().toISOString(),
    sources_health: health,
  });
}

export { parseJsonUpstream, parseRss, categorize, parseDateRange, isCheckinActivity };

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
