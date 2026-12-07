import { invoke } from "@tauri-apps/api/core";

export interface Snapshot {
  amount: number | null;
  unit: string;
  expiresOn: string | null;
  capturedAt: string;
  note: string;
}

export interface QuotaAccount {
  id: number;
  platformId: string;
  label: string;
  dailyClaim: boolean;
  enabled: boolean;
  snapshot: Snapshot | null;
  claimedToday: boolean;
  consentAt: string | null;
}

export interface QuotaPlatform {
  id: string;
  name: string;
  groupCode: string;
  enabled: boolean;
  adapterKind: "api" | "monitor";
  activityUrl: string;
  health: "ok" | "degraded" | "down";
  accounts: QuotaAccount[];
}

export interface QuotaStats {
  todayPending: number;
  upcoming7: number;
  unread: number;
}

export interface QuotaOverview {
  platforms: QuotaPlatform[];
  stats: QuotaStats;
}

export type ExpiryKind = "credit_batch" | "membership" | "trial" | "renewal";

export interface Expiry {
  id: number;
  accountId: number | null;
  kind: ExpiryKind;
  title: string;
  amount: number | null;
  unit: string;
  expiresOn: string;
  remindOffsets: number[];
  status: string;
}

export interface NotificationItem {
  id: number;
  kind: string;
  title: string;
  body: string;
  createdAt: string;
  readAt: string | null;
}

export interface QuotaSettingsData {
  systemNotify: boolean;
  autostart: boolean;
  autoClaim: boolean;
}

export interface AdapterError {
  code: string;
  message: string;
  retryable: boolean;
}

export interface AdapterProbe {
  platformId: string;
  ok: boolean;
  label: string | null;
  userId: string | null;
  error: AdapterError | null;
}

export interface AdapterCampaign {
  id: string;
  name: string;
  kind: string;
  status: "claimable" | "claimed" | "unavailable";
  amount: number | null;
  actionUrl: string | null;
}

export interface ClaimOutcome {
  campaignId: string;
  status: "claimed" | "pending" | "planned";
  amount: number | null;
  message: string;
}

export interface ClaimRun {
  accountId: number;
  platformId: string;
  dryRun: boolean;
  campaigns: AdapterCampaign[];
  outcomes: ClaimOutcome[];
  error: AdapterError | null;
  note: string;
}

export interface BalancePack {
  id: string;
  name: string;
  unit: string;
  remaining: number | null;
  expiresAt: string | null;
}

export interface BalanceReport {
  packs: BalancePack[];
  total: number | null;
}

export const getQuotaOverview = () => invoke<QuotaOverview>("quota_overview");

export const accountAdd = (platformId: string, label: string, dailyClaim: boolean) =>
  invoke<number>("account_add", { platformId, label, dailyClaim });

export const accountUpdate = (
  id: number,
  label: string,
  dailyClaim: boolean,
  enabled: boolean,
) => invoke<void>("account_update", { id, label, dailyClaim, enabled });

export const accountDelete = (id: number) => invoke<void>("account_delete", { id });

export const snapshotAdd = (args: {
  accountId: number;
  amount: number | null;
  unit: string;
  expiresOn: string | null;
  note: string;
}) =>
  invoke<void>("snapshot_add", {
    accountId: args.accountId,
    amount: args.amount,
    unit: args.unit,
    expiresOn: args.expiresOn,
    note: args.note,
  });

export const claimToggle = (accountId: number, done: boolean) =>
  invoke<void>("claim_toggle", { accountId, done });

export const getExpiries = () => invoke<Expiry[]>("expiry_list");

export const expiryAdd = (args: {
  kind: ExpiryKind;
  title: string;
  amount: number | null;
  unit: string;
  expiresOn: string;
  remindOffsets: number[];
  accountId: number | null;
}) =>
  invoke<number>("expiry_add", {
    kind: args.kind,
    title: args.title,
    amount: args.amount,
    unit: args.unit,
    expiresOn: args.expiresOn,
    remindOffsets: args.remindOffsets,
    accountId: args.accountId,
  });

export const expiryUpdate = (args: {
  id: number;
  kind: ExpiryKind;
  title: string;
  amount: number | null;
  unit: string;
  expiresOn: string;
  remindOffsets: number[];
}) =>
  invoke<void>("expiry_update", {
    id: args.id,
    kind: args.kind,
    title: args.title,
    amount: args.amount,
    unit: args.unit,
    expiresOn: args.expiresOn,
    remindOffsets: args.remindOffsets,
  });

export const expiryDelete = (id: number) => invoke<void>("expiry_delete", { id });

export const getNotifications = () =>
  invoke<NotificationItem[]>("notification_list");

export const markNotificationsRead = (id: number | null) =>
  invoke<void>("notification_mark_read", { id });

export const getUnreadCount = () => invoke<number>("notifications_unread");

export const getQuotaSettings = () => invoke<QuotaSettingsData>("quota_settings_get");

export const setSystemNotify = (enabled: boolean) =>
  invoke<void>("quota_settings_set_system_notify", { enabled });

export const setAutostart = (enabled: boolean) =>
  invoke<void>("quota_settings_set_autostart", { enabled });

export const setAutoClaim = (enabled: boolean) =>
  invoke<void>("quota_settings_set_auto_claim", { enabled });

export const adapterProbe = (platformId: string) =>
  invoke<AdapterProbe>("adapter_probe", { platformId });

export const accountConsent = (accountId: number, remoteUserId: string) =>
  invoke<void>("account_consent", { accountId, remoteUserId });

export const accountRevoke = (accountId: number) =>
  invoke<void>("account_revoke", { accountId });

export const accountCampaigns = (accountId: number) =>
  invoke<AdapterCampaign[]>("account_campaigns", { accountId });

export const refreshBalance = (accountId: number) =>
  invoke<BalanceReport>("refresh_balance", { accountId });

export const claimNow = (accountId: number, dryRun: boolean) =>
  invoke<ClaimRun>("claim_now", { accountId, dryRun });

export const claimAll = (dryRun: boolean) =>
  invoke<ClaimRun[]>("claim_all", { dryRun });

export const platformToggle = (id: string, enabled: boolean) =>
  invoke<void>("platform_toggle", { id, enabled });

export const exportData = () => invoke<string>("data_export");

export const clearData = () => invoke<void>("data_clear");
