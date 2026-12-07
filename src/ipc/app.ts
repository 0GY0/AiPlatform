import { invoke } from "@tauri-apps/api/core";

export interface AppInfo {
  name: string;
  version: string;
}

export interface UpdateStatus {
  configured: boolean;
  available: boolean;
  currentVersion: string;
  version: string | null;
  notes: string | null;
  error: string | null;
}

export const getAppInfo = () => invoke<AppInfo>("get_app_info");

export const updateSettingsGet = () => invoke<string>("update_settings_get");

export const updateSettingsSet = (endpoint: string) =>
  invoke<void>("update_settings_set", { endpoint });

export const updateCheck = () => invoke<UpdateStatus>("update_check");

export const updateInstall = () => invoke<string>("update_install");

