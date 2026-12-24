import type { TeamRole, Verification } from "@cinlan/knowledge-sdk";
import { tr } from "./i18n.js";

export type Membership = Verification["teams"][number];

export function findMembership(v: Verification, team: string | null): Membership | null {
  return v.teams.find((t) => t.team === team) ?? null;
}

export function isTeamAdmin(v: Verification, team: string | null): boolean {
  return findMembership(v, team)?.role === "admin";
}

/** 对某个团队有管理权：System Admin 或该团队的 Team Admin。 */
export function canManageTeam(v: Verification, team: string | null): boolean {
  return v.is_system_admin || isTeamAdmin(v, team);
}

/** `usage/summary`：SA 或该团队的 TA。 */
export function canSeeUsage(v: Verification, team: string | null): boolean {
  return canManageTeam(v, team);
}

/** `audit/list`：SA 可不带团队看全部；其他人必须是所给团队的 TA。 */
export function canSeeAudit(v: Verification, team: string | null): boolean {
  return canManageTeam(v, team);
}

/** `cognitive/*` 与 `evolution/*` 系统级自进化与模型配置：仅 SA。 */
export function canSeeEvolution(v: Verification): boolean {
  return v.is_system_admin;
}

export function roleLabel(role: TeamRole | undefined): string {
  if (role === "admin") return tr("团队管理员", "Team Admin");
  if (role === "member") return tr("成员", "Member");
  return tr("非成员", "Non-member");
}

export type MenuGroup = "工作区" | "协作与资产" | "系统与观测";

export function menuGroupLabel(group: MenuGroup): string {
  if (group === "协作与资产") return tr("协作与资产", "Collaboration");
  if (group === "系统与观测") return tr("系统与观测", "System & Logs");
  return tr("工作区", "Workspace");
}

export interface MenuItem {
  path: "/space" | "/brain" | "/search" | "/assets" | "/inbox" | "/reviews" | "/usage" | "/audit" | "/evolution" | "/agents" | "/teams" | "/access";
  label: string;
  group: MenuGroup;
}

const MENU: { path: MenuItem["path"]; zh: string; en: string; group: MenuGroup; adminOnly: boolean; saOnly?: boolean }[] = [
  { path: "/space", zh: "记忆空间", en: "Memory Space", group: "工作区", adminOnly: false },
  { path: "/brain", zh: "认知大脑", en: "Cognitive Brain", group: "工作区", adminOnly: false },
  { path: "/search", zh: "知识检索", en: "Search & Ask", group: "工作区", adminOnly: false },
  { path: "/inbox", zh: "收件箱", en: "Inbox", group: "工作区", adminOnly: false },
  { path: "/agents", zh: "Agent 配装", en: "Agent Loadout", group: "工作区", adminOnly: false },
  { path: "/assets", zh: "资产库", en: "Assets", group: "协作与资产", adminOnly: false },
  { path: "/reviews", zh: "审批", en: "Reviews", group: "协作与资产", adminOnly: false },
  { path: "/teams", zh: "团队", en: "Teams", group: "协作与资产", adminOnly: false },
  { path: "/access", zh: "访问控制", en: "Access Control", group: "协作与资产", adminOnly: false },
  { path: "/usage", zh: "用量统计", en: "Usage", group: "系统与观测", adminOnly: true },
  { path: "/audit", zh: "审计与日志", en: "Audit & Logs", group: "系统与观测", adminOnly: true },
  { path: "/evolution", zh: "模型与自进化", en: "Models & Evolution", group: "系统与观测", adminOnly: false, saOnly: true },
];

/** 侧栏菜单：3 个语义分组（工作区 / 协作与资产 / 系统与观测）。用量统计与审计与日志对 SA / TA 出现；模型与自进化仅 SA 出现。 */
export function menuFor(v: Verification, team?: string | null): MenuItem[] {
  const admin = team === undefined ? v.is_system_admin || v.teams.some((t) => t.role === "admin") : canManageTeam(v, team);
  return MENU.filter((item) => (!item.adminOnly || admin) && (!item.saOnly || v.is_system_admin)).map(({ path, zh, en, group }) => ({
    path,
    label: tr(zh, en),
    group,
  }));
}
