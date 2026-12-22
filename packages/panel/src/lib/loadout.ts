import type { ActionReq, InjectionMode, ResolveItem, ResolveResult } from "@cinlan/knowledge-sdk";
import { delivery } from "../workflow.js";
import { formatNumber, skipReasonLabel } from "./format.js";
import { localizedRecord, tr } from "./i18n.js";

/** 配装表里正在编辑的一行；整表保存时一次性提交（`loadout/set`）。 */
export interface DraftBinding {
  asset_id: string;
  priority: number;
  injection_mode: InjectionMode;
  pin_version: number | null;
}

export interface Budget {
  budget_chars: number;
  max_bytes?: number;
}

/** 各送法的预算（loadout.md §5）；预览时用来看不同宿主下的效果。 */
export const BUDGET_PRESETS = {
  full: { budget_chars: 12000, max_bytes: 24000 },
  hook: { budget_chars: 8000 },
  tool: { budget_chars: 12000 },
  brief: { budget_chars: 1500 },
} as const satisfies Record<string, Budget>;

export type BudgetPreset = keyof typeof BUDGET_PRESETS;

export const BUDGET_PRESET_LABEL: Record<BudgetPreset, string> = localizedRecord(
  {
    full: "instructions full（dsh 系）",
    hook: "SessionStart hook（Claude Code）",
    tool: "工具读档",
    brief: "instructions brief",
  },
  {
    full: "instructions full (DSH / Harness)",
    hook: "SessionStart hook (Claude Code)",
    tool: "On-demand tool read",
    brief: "instructions brief",
  },
);

const STEP = 10;

/** 按当前顺序重排优先级：10、20、30…（数字小的先装）。 */
function renumber(list: DraftBinding[]): DraftBinding[] {
  return list.map((b, i) => ({ ...b, priority: (i + 1) * STEP }));
}

export function sortByPriority(list: DraftBinding[]): DraftBinding[] {
  return [...list].sort((a, b) => a.priority - b.priority);
}

export function move(list: DraftBinding[], assetId: string, direction: "up" | "down"): DraftBinding[] {
  const from = list.findIndex((b) => b.asset_id === assetId);
  const to = direction === "up" ? from - 1 : from + 1;
  if (from === -1 || to < 0 || to >= list.length) return list;
  const next = [...list];
  const [row] = next.splice(from, 1);
  next.splice(to, 0, row!);
  return renumber(next);
}

export function addBinding(
  list: DraftBinding[],
  binding: Pick<DraftBinding, "asset_id" | "injection_mode" | "pin_version">,
): DraftBinding[] {
  if (list.some((b) => b.asset_id === binding.asset_id)) return list;
  const last = list.reduce((max, b) => Math.max(max, b.priority), 0);
  return [...list, { ...binding, priority: last + STEP }];
}

export function removeBinding(list: DraftBinding[], assetId: string): DraftBinding[] {
  return renumber(list.filter((b) => b.asset_id !== assetId));
}

export function updateBinding(
  list: DraftBinding[],
  assetId: string,
  patch: Partial<Pick<DraftBinding, "injection_mode" | "pin_version">>,
): DraftBinding[] {
  return list.map((b) => (b.asset_id === assetId ? { ...b, ...patch } : b));
}

export function isDirty(draft: DraftBinding[], saved: DraftBinding[]): boolean {
  if (draft.length !== saved.length) return true;
  return draft.some((b, i) => {
    const s = saved[i]!;
    return (
      b.asset_id !== s.asset_id ||
      b.priority !== s.priority ||
      b.injection_mode !== s.injection_mode ||
      b.pin_version !== s.pin_version
    );
  });
}

export function toSetRequest(agentId: string, draft: DraftBinding[]): ActionReq<"loadout/set"> {
  return {
    agent_id: agentId,
    bindings: draft.map((b) => ({
      asset_id: b.asset_id,
      priority: b.priority,
      injection_mode: b.injection_mode,
      ...(b.pin_version === null ? {} : { pin_version: b.pin_version }),
    })),
  };
}

/** 只对照服务端返回的结果；不在客户端复算顺序、预算或降级原因。 */
export type LoadoutResult = Pick<ResolveResult, "items" | "skipped" | "skills" | "chars" | "bytes">;

export function deliveryLabel(item: ResolveItem) {
  return item.downgraded ? tr("受限降级 · 仅目录", "Downgraded · Catalog only") : delivery(item);
}

interface Outcome {
  label: string;
  title?: string;
  hidden?: boolean;
}

function outcomes(result: LoadoutResult) {
  const byId = new Map<string, Outcome>();
  for (const item of result.items) {
    byId.set(item.asset_id, {
      title: item.title,
      label: `${deliveryLabel(item)} · v${item.version} · ${formatNumber(item.chars)} ${tr("字符", "chars")}`,
    });
  }
  for (const item of result.skipped) {
    byId.set(item.asset_id, { label: `${tr("跳过", "Skipped")} · ${skipReasonLabel(item.reason)}`, hidden: item.reason === "no_access" });
  }
  // 物化清单独立于文本预算；即便摘要被跳过，技能版本仍可能变化。
  for (const skill of result.skills) {
    const outcome = byId.get(skill.asset_id);
    if (outcome) outcome.label += ` · ${tr("待物化", "Materialize")} v${skill.version}`;
  }
  return byId;
}

export interface LoadoutSnapshot {
  bindings: DraftBinding[];
  result: LoadoutResult;
}

interface LoadoutChange {
  asset_id: string;
  title?: string;
  before: string;
  after: string;
}

export function compareLoadouts(before: LoadoutSnapshot, after: LoadoutSnapshot) {
  const previous = outcomes(before.result);
  const current = outcomes(after.result);
  const oldBindings = new Map(before.bindings.map((row) => [row.asset_id, row]));
  const newBindings = new Map(after.bindings.map((row) => [row.asset_id, row]));
  // 新增或移除导致的整体移位不是重排，只比较两边都存在的绑定的相对位置。
  const oldOrder = before.bindings.filter((row) => newBindings.has(row.asset_id));
  const newOrder = after.bindings.filter((row) => oldBindings.has(row.asset_id));
  const moved = new Set(newOrder.filter((row, i) => row.asset_id !== oldOrder[i]?.asset_id).map((row) => row.asset_id));
  const changes: LoadoutChange[] = [];
  for (const id of new Set([...current.keys(), ...previous.keys()])) {
    const old = previous.get(id);
    const next = current.get(id);
    const a = oldBindings.get(id);
    const b = newBindings.get(id);
    const describe = (outcome: Outcome | undefined, row: DraftBinding | undefined) => {
      if (!outcome) return tr("未绑定", "Unbound");
      if (!row || !a || !b) return outcome.label;
      const fields: string[] = [];
      if (moved.has(id)) fields.push(`${tr("优先级", "Priority")} ${row.priority}`);
      if (a.pin_version !== b.pin_version) fields.push(row.pin_version === null ? tr("跟随最新", "Follow latest") : `${tr("固定", "Pinned")} v${row.pin_version}`);
      if (a.injection_mode !== b.injection_mode && old?.label === next?.label) {
        fields.push(row.injection_mode === "inject" ? tr("注入", "Inject") : tr("工具", "Catalog"));
      }
      return [...fields, outcome.label].join(" · ");
    };
    const from = describe(old, a);
    const to = describe(next, b);
    if (from === to) continue;
    const title = old?.hidden || next?.hidden ? tr("不可读条目", "Unreadable item") : next?.title ?? old?.title;
    changes.push({ asset_id: id, title, before: from, after: to });
  }
  const skipped = new Set(before.result.skipped.map((entry) => entry.asset_id));
  return {
    changes,
    newlySkipped: after.result.skipped.filter((entry) => !skipped.has(entry.asset_id)).length,
    chars: after.result.chars - before.result.chars,
    bytes: after.result.bytes - before.result.bytes,
  };
}
