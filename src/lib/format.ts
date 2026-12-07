export const CATEGORY_LABELS: Record<string, string> = {
  model: "模型",
  research: "研究",
  product: "产品",
  industry: "行业",
  tool: "工具",
  policy: "政策",
  other: "其他",
};

const pad = (value: number) => String(value).padStart(2, "0");

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}`;
}

export function formatEditionDate(editionDate: string | null | undefined): string {
  if (!editionDate) return "";
  return editionDate.slice(5);
}

export function formatContext(tokens: number | null): string {
  if (!tokens) return "—";
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M`;
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}K`;
  return String(tokens);
}

export function formatPrice(value: number | null): string {
  if (value == null) return "—";
  return `$${value < 1 ? value.toFixed(3) : value.toFixed(2)}`;
}

export function summarySourceLabel(source: string): string {
  switch (source) {
    case "client":
      return "本机 AI 摘要";
    case "truncated":
      return "截断摘要";
    case "server":
      return "";
    default:
      return "";
  }
}
