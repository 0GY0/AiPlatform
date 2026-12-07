import { invoke } from "@tauri-apps/api/core";

export interface DimScore {
  value: number;
  percentile: number;
  rank: number;
  total: number;
  arena_model: string;
  as_of: string | null;
  votes?: number | null;
  ci?: [number, number] | null;
}

export interface ModelEntry {
  id: string;
  name: string;
  vendor: string;
  context_length: number | null;
  modalities: string[];
  pricing: { input_per_m: number | null; output_per_m: number | null };
  cost_per_run_usd?: number | null;
  scores: Record<string, DimScore | number>;
  source: string;
  as_of: string;
}

export interface ModelsSource {
  name: string;
  url: string;
  as_of: string;
  license?: string;
  note?: string;
}

export interface ScenePreset {
  label: string;
  weights: Record<string, number>;
}

export interface ModelsPayload {
  schema_version: number;
  generated_at: string;
  as_of: string;
  arena_as_of?: string[];
  dimensions?: { key: string; label: string }[];
  scenes?: Record<string, ScenePreset>;
  match_stats?: {
    openrouter_models: number;
    matched_models: number;
    arena_names_used: number;
  };
  typical_tokens?: { input: number; output: number };
  sources: ModelsSource[];
  models: ModelEntry[];
}

export interface ModelsResult {
  payload: ModelsPayload;
  cached: boolean;
  cachedAt?: string | null;
  error?: string;
}

export interface ModelPrefs {
  scene: string;
  weights: Record<string, number> | null;
  compare: string[];
}

export interface ModelsCached {
  payload: ModelsPayload;
  cachedAt: string | null;
}

export const getModels = () => invoke<ModelsResult>("models_get");

export const getModelsCached = () =>
  invoke<ModelsCached | null>("models_cached");

export const modelsPrefsGet = () => invoke<ModelPrefs>("models_prefs_get");

export const modelsPrefsSet = (prefs: ModelPrefs) =>
  invoke<void>("models_prefs_set", { prefs });

export const modelsCorrectionExport = (snapshot: unknown) =>
  invoke<string>("models_correction_export", { snapshot });
