import type { Agent, Asset, ResolveItem, ReviewStatus, Verification, Visibility } from "@cinlan/knowledge-sdk";
import type { BudgetPreset } from "./lib/loadout.js";
import { buildPath } from "./lib/router.js";
import { localizedRecord, tr } from "./lib/i18n.js";

export type ListName = "assets" | "reviews" | "agents" | "inbox";
export type Filters = Record<string, string | undefined>;

export function listPath(name: ListName, query: URLSearchParams, changes: Filters) {
  return buildPath({ name, query: { ...Object.fromEntries(query), ...changes } });
}

export function selected<Value extends string>(raw: string | null, options: readonly { value: Value }[]) {
  return options.find((option) => option.value === raw)?.value;
}

export const reviewLabels: Record<ReviewStatus, string> = localizedRecord(
  { pending: "待审核", approved: "已通过", rejected: "被退回", withdrawn: "已撤回", stale: "已失效" },
  { pending: "Pending", approved: "Approved", rejected: "Rejected", withdrawn: "Withdrawn", stale: "Stale" },
);

export function shareLabel(asset: Pick<Asset, "visibility" | "owner_user_id">, status: ReviewStatus | null | undefined, userId: string) {
  if (status) return reviewLabels[status];
  if (status === null && asset.visibility === "private" && asset.owner_user_id === userId) return tr("未提交", "Not submitted");
  return tr("无可见记录", "No visible record");
}

export const scopes: Record<Visibility, string> = localizedRecord(
  {
    private: "仅自己可读，团队成员无法检索。",
    team: "团队成员可读，不会自动绑定到 Agent。",
    restricted: "按授权名单开放，所有者和团队管理员可管理。",
    agent: "向指定的已绑定 Agent 开放，所有者和团队管理员可管理。",
  },
  {
    private: "Visible only to you; other team members cannot search or read it.",
    team: "Readable by all team members; not bound to Agents automatically.",
    restricted: "Open only to granted ACL subjects; managed by owner and team admins.",
    agent: "Open to explicitly bound Agents; managed by owner and team admins.",
  },
);

export function mayDecide(verification: Verification, teamId: string, requester: string, selfApprove?: boolean) {
  return verification.teams.some((team) => team.team_id === teamId && team.role === "admin") &&
    (verification.user.id !== requester || selfApprove === true);
}

export function defaultBudget(host: Agent["host"]): BudgetPreset {
  if (host === "dsh" || host === "cinlan-harness") return "full";
  return ["claude-code", "codex", "gemini-cli", "hermes"].includes(host) ? "hook" : "tool";
}

export function delivery(item: Pick<ResolveItem, "type" | "downgraded" | "mode">) {
  if (item.downgraded) return tr("按需打开 · 预算降级", "On-demand · Budget downgraded");
  if (item.mode === "tool") return tr("按需打开 · 仅目录", "On-demand · Catalog only");
  return item.type === "skill" ? tr("直接提供技能摘要", "Direct skill summary") : tr("直接提供全文", "Direct full content");
}
