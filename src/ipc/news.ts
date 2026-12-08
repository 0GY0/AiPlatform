import { invoke } from "@tauri-apps/api/core";

export interface NewsItem {
  url: string;
  title: string;
  summary: string;
  summarySource: string;
  source: string;
  category: string;
  publishedAt: string | null;
  heat: number;
  headline: boolean;
  image: string | null;
  video: string | null;
  favoriteId: number | null;
}

export interface NewsEdition {
  editionDate: string;
  generatedAt: string;
  summaryEngine: string | null;
  items: NewsItem[];
}

export interface NewsState {
  display: NewsEdition | null;
  preparedDate: string | null;
  phase: string;
  error: string | null;
  lastPrepareDate: string | null;
  forceUsedToday: boolean;
  dataBaseUrl: string;
  isDevDefault: boolean;
  hasSummaryKey: boolean;
  summaryCap: number;
  summaryUsedToday: number;
}

export const getNewsState = () => invoke<NewsState>("news_get_state");
export const applyPrepared = () => invoke<NewsState>("news_apply_prepared");
export const forceRefresh = () => invoke<void>("news_refresh");
export const retryPrepare = () => invoke<void>("news_retry_prepare");

export interface DataSettings {
  dataBaseUrl: string;
  defaultBaseUrl: string;
}

export const getDataSettings = () => invoke<DataSettings>("news_settings_get");
export const setDataBase = (dataBaseUrl: string) =>
  invoke<void>("news_settings_set", { dataBaseUrl });

export interface SummarySettings {
  base: string;
  model: string;
  cap: number;
  hasKey: boolean;
  usedToday: number;
}

export const getSummarySettings = () =>
  invoke<SummarySettings>("summary_settings_get");

export const setSummarySettings = (args: {
  base: string;
  model: string;
  cap: number;
  key?: string;
  clearKey: boolean;
}) =>
  invoke<void>("summary_settings_set", {
    base: args.base,
    model: args.model,
    cap: args.cap,
    key: args.key ?? null,
    clearKey: args.clearKey,
  });

export interface Favorite {
  id: number;
  url: string;
  title: string;
  summary: string;
  source: string;
  category: string;
  publishedAt: string | null;
  savedAt: string;
  tags: string[];
  note: string;
}

export const listFavorites = () => invoke<Favorite[]>("favorite_list");
export const addFavorite = (url: string) => invoke<number>("favorite_add", { url });
export const removeFavorite = (id: number) =>
  invoke<void>("favorite_remove", { id });
export const updateFavorite = (id: number, tags: string[], note: string) =>
  invoke<void>("favorite_update", { id, tags, note });
