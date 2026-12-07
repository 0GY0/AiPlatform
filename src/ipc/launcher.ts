import { invoke } from "@tauri-apps/api/core";

export interface LauncherApp {
  id: number;
  name: string;
  platformId: string | null;
  path: string;
  kind: "exe" | "lnk";
  source: "scan" | "manual";
  running: boolean | null;
  lastLaunchedAt: string | null;
}

export interface ScanResult {
  found: number;
  added: number;
}

export interface HotkeyStatus {
  accelerator: string;
  enabled: boolean;
  registered: boolean;
  error: string | null;
}

export const launcherScan = () => invoke<ScanResult>("launcher_scan");

export const launcherList = () => invoke<LauncherApp[]>("launcher_list");

export const launcherAdd = (name: string, path: string) =>
  invoke<number>("launcher_add", { name, path });

export const launcherRemove = (id: number) =>
  invoke<void>("launcher_remove", { id });

export const launcherLaunch = (id: number) =>
  invoke<void>("launcher_launch", { id });

export const hotkeyGet = () => invoke<HotkeyStatus>("hotkey_get");

export const hotkeySet = (accelerator: string, enabled: boolean) =>
  invoke<HotkeyStatus>("hotkey_set", { accelerator, enabled });

export const clipboardPeek = () => invoke<string>("clipboard_peek");

export const clipboardHide = () => invoke<void>("clipboard_hide");
