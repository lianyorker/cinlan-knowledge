import type {
  AgentStatus,
  AssetStatus,
  AssetType,
  InjectionMode,
  ImportStatus,
  MemoryLayer,
  ReviewKind,
  ReviewStatus,
  SkipReason,
  Visibility,
} from "@cinlan/knowledge-sdk";
import { localizedRecord } from "./i18n.js";

const PLACEHOLDER = "-";

export function isValidSlug(value: string): boolean {
  return /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** ISO 时间 → 本地时区 `YYYY-MM-DD HH:mm`；缺省或非法值显示占位符。 */
export function formatTime(iso: string | null | undefined): string {
  if (!iso) return PLACEHOLDER;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return PLACEHOLDER;
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function formatNumber(n: number): string {
  return n.toLocaleString("en-US");
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MiB`;
}

/** UTF-8 字节数；正文上限按字节算（256 KiB）。 */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

const ASSET_TYPE = localizedRecord<AssetType, string>(
  { memory: "记忆", skill: "技能", wiki: "Wiki", codegraph: "代码图" },
  { memory: "Memory", skill: "Skill", wiki: "Wiki", codegraph: "Code Graph" },
);

const ASSET_STATUS = localizedRecord<AssetStatus, string>(
  { draft: "草稿", active: "生效", deprecated: "已弃用", archived: "已归档" },
  { draft: "Draft", active: "Active", deprecated: "Deprecated", archived: "Archived" },
);

const VISIBILITY = localizedRecord<Visibility, string>(
  { private: "私有", team: "团队", restricted: "受限", agent: "仅 Agent" },
  { private: "Private", team: "Team", restricted: "Restricted", agent: "Agent Only" },
);

const INJECTION_MODE = localizedRecord<InjectionMode, string>(
  { inject: "注入", tool: "工具" },
  { inject: "Inject", tool: "Catalog" },
);

const REVIEW_STATUS = localizedRecord<ReviewStatus, string>(
  { pending: "待审", approved: "已通过", rejected: "已驳回", withdrawn: "已撤回", stale: "已失效" },
  { pending: "Pending", approved: "Approved", rejected: "Rejected", withdrawn: "Withdrawn", stale: "Stale" },
);

const REVIEW_KIND = localizedRecord<ReviewKind, string>(
  { share: "共享", update: "修改", retire: "下线" },
  { share: "Share", update: "Update", retire: "Retire" },
);

const SKIP_REASON = localizedRecord<SkipReason, string>(
  {
    no_access: "无读取权限",
    not_active: "资产未生效",
    expired: "已过期",
    name_conflict: "技能名冲突",
    budget: "预算不足",
  },
  {
    no_access: "No read access",
    not_active: "Not active",
    expired: "Expired",
    name_conflict: "Skill name conflict",
    budget: "Over budget",
  },
);

const IMPORT_STATUS = localizedRecord<ImportStatus, string>(
  { created: "新建", unchanged: "未变化", updated: "已更新", conflict: "冲突" },
  { created: "Created", unchanged: "Unchanged", updated: "Updated", conflict: "Conflict" },
);

const AGENT_STATUS = localizedRecord<AgentStatus, string>(
  { active: "在用", archived: "已归档" },
  { active: "Active", archived: "Archived" },
);

const MEMORY_LAYER = localizedRecord<MemoryLayer, string>(
  { core: "核心层", profile: "偏好层", atom: "原子层" },
  { core: "Core", profile: "Profile", atom: "Atom" },
);

/** 宿主显示名；与 agents/<host>/host.json 的 title 一致，未收录的原样显示。 */
const HOST: Record<string, string> = {
  dsh: "DeepSeek Harness",
  "cinlan-harness": "Cinlan Harness",
  "claude-code": "Claude Code",
  codex: "Codex CLI",
  "gemini-cli": "Gemini CLI",
  opencode: "OpenCode",
  hermes: "Hermes",
  windsurf: "Windsurf (Cascade)",
};

export const assetTypeLabel = (v: AssetType): string => ASSET_TYPE[v];
export const assetStatusLabel = (v: AssetStatus): string => ASSET_STATUS[v];
export const visibilityLabel = (v: Visibility): string => VISIBILITY[v];
export const injectionModeLabel = (v: InjectionMode): string => INJECTION_MODE[v];
export const reviewStatusLabel = (v: ReviewStatus): string => REVIEW_STATUS[v];
export const reviewKindLabel = (v: ReviewKind): string => REVIEW_KIND[v];
export const skipReasonLabel = (v: SkipReason): string => SKIP_REASON[v];
export const agentStatusLabel = (v: AgentStatus): string => AGENT_STATUS[v];
export const importStatusLabel = (v: ImportStatus): string => IMPORT_STATUS[v];
export const memoryLayerLabel = (v: MemoryLayer | string | null | undefined): string =>
  v ? (MEMORY_LAYER[v as MemoryLayer] ?? v) : PLACEHOLDER;
export const hostLabel = (v: string): string => HOST[v] ?? v;

export const ASSET_TYPES = Object.keys(ASSET_TYPE) as AssetType[];
export const ASSET_STATUSES = Object.keys(ASSET_STATUS) as AssetStatus[];
export const VISIBILITIES = Object.keys(VISIBILITY) as Visibility[];
export const REVIEW_STATUSES = Object.keys(REVIEW_STATUS) as ReviewStatus[];
export const KNOWN_HOSTS = Object.keys(HOST).filter((host) => host !== "cinlan-harness");
