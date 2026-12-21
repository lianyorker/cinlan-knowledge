import type { TeamRole, Verification } from "@cinlan/knowledge-sdk";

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
  if (role === "admin") return "团队管理员";
  if (role === "member") return "成员";
  return "非成员";
}

export type MenuGroup = "工作区" | "管理";

export interface MenuItem {
  path: "/space" | "/search" | "/assets" | "/inbox" | "/reviews" | "/usage" | "/audit" | "/evolution" | "/agents" | "/teams" | "/access";
  label: string;
  group: MenuGroup;
}

const MENU: (MenuItem & { adminOnly: boolean; saOnly?: boolean })[] = [
  { path: "/space", label: "记忆空间", group: "工作区", adminOnly: false },
  { path: "/inbox", label: "收件箱", group: "工作区", adminOnly: false },
  { path: "/search", label: "知识检索", group: "工作区", adminOnly: false },
  { path: "/agents", label: "Agent 配装", group: "工作区", adminOnly: false },
  { path: "/assets", label: "资产库", group: "管理", adminOnly: false },
  { path: "/reviews", label: "审批", group: "管理", adminOnly: false },
  { path: "/teams", label: "团队", group: "管理", adminOnly: false },
  { path: "/access", label: "访问控制", group: "管理", adminOnly: false },
  { path: "/usage", label: "用量", group: "管理", adminOnly: true },
  { path: "/audit", label: "审计", group: "管理", adminOnly: true },
  { path: "/evolution", label: "自进化与模型", group: "管理", adminOnly: false, saOnly: true },
];

/** 侧栏菜单（panel-design.md §6.3）。用量与审计对 SA / TA 出现；自进化与模型仅 SA 出现。 */
export function menuFor(v: Verification, team?: string | null): MenuItem[] {
  const admin = team === undefined ? v.is_system_admin || v.teams.some((t) => t.role === "admin") : canManageTeam(v, team);
  return MENU.filter((item) => (!item.adminOnly || admin) && (!item.saOnly || v.is_system_admin)).map(({ path, label, group }) => ({
    path,
    label,
    group,
  }));
}
