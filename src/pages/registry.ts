export type PageKey =
  | "home"
  | "favorites"
  | "models"
  | "quota"
  | "calendar"
  | "launcher"
  | "settings";

export interface NavItem {
  key: PageKey;
  path: string;
  label: string;
  description: string;
}

export const NAV_ITEMS: NavItem[] = [
  {
    key: "home",
    path: "/",
    label: "资讯首页",
    description: "每日 AI 资讯头条、摘要与收藏",
  },
  {
    key: "favorites",
    path: "/favorites",
    label: "收藏",
    description: "快照收藏，资讯缓存清理后依然保留",
  },
  {
    key: "models",
    path: "/models",
    label: "模型评测",
    description: "榜单评分、价格对比与性价比看板",
  },
  {
    key: "quota",
    path: "/quota",
    label: "额度管家",
    description: "每日领取、余额快照与多平台监控",
  },
  {
    key: "calendar",
    path: "/calendar",
    label: "到期日历",
    description: "积分/会员/试用/续费四类到期提醒",
  },
  {
    key: "launcher",
    path: "/launcher",
    label: "启动器",
    description: "本地 AI 软件与 Agent 一键启动",
  },
  {
    key: "settings",
    path: "/settings",
    label: "设置",
    description: "平台开关、通知与数据管理",
  },
];

export function getNavItem(key: PageKey): NavItem {
  return NAV_ITEMS.find((item) => item.key === key)!;
}
