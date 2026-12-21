import type {
  AgentStatus,
  AssetStatus,
  AssetType,
  InjectionMode,
  ImportStatus,
  ReviewKind,
  ReviewStatus,
  SkipReason,
  Visibility,
} from "@cinlan/knowledge-sdk";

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

const ASSET_TYPE: Record<AssetType, string> = {
  memory: "记忆",
  skill: "技能",
  wiki: "Wiki",
  codegraph: "代码图",
};

const ASSET_STATUS: Record<AssetStatus, string> = {
  draft: "草稿",
  active: "生效",
  deprecated: "已弃用",
  archived: "已归档",
};

const VISIBILITY: Record<Visibility, string> = {
  private: "私有",
  team: "团队",
  restricted: "受限",
  agent: "仅 Agent",
};

const INJECTION_MODE: Record<InjectionMode, string> = {
  inject: "注入",
  tool: "工具",
};

const REVIEW_STATUS: Record<ReviewStatus, string> = {
  pending: "待审",
  approved: "已通过",
  rejected: "已驳回",
  withdrawn: "已撤回",
  stale: "已失效",
};

const REVIEW_KIND: Record<ReviewKind, string> = {
  share: "共享",
  update: "修改",
  retire: "下线",
};

const SKIP_REASON: Record<SkipReason, string> = {
  no_access: "无读取权限",
  not_active: "资产未生效",
  expired: "已过期",
  name_conflict: "技能名冲突",
  budget: "预算不足",
};

const IMPORT_STATUS: Record<ImportStatus, string> = {
  created: "新建",
  unchanged: "未变化",
  updated: "已更新",
  conflict: "冲突",
};

const AGENT_STATUS: Record<AgentStatus, string> = {
  active: "在用",
  archived: "已归档",
};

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
export const hostLabel = (v: string): string => HOST[v] ?? v;

export const ASSET_TYPES = Object.keys(ASSET_TYPE) as AssetType[];
export const ASSET_STATUSES = Object.keys(ASSET_STATUS) as AssetStatus[];
export const VISIBILITIES = Object.keys(VISIBILITY) as Visibility[];
export const REVIEW_STATUSES = Object.keys(REVIEW_STATUS) as ReviewStatus[];
export const KNOWN_HOSTS = Object.keys(HOST);
