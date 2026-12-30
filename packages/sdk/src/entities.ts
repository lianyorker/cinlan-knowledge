export type Id = string;
/** 所有 id 形如 <前缀>_<24hex>；id 永不取自标题或文件名 */
export type Slug = string;

export type UserStatus = "active" | "disabled";
export type TeamRole = "admin" | "member";
export type AgentStatus = "active" | "archived";
export type AssetType = "memory" | "skill" | "wiki" | "codegraph";
export type AssetStatus = "draft" | "active" | "deprecated" | "archived";
export type Visibility = "private" | "team" | "restricted" | "agent";
export type MemoryLayer = "core" | "profile" | "atom";
export type MemoryKind = "directive" | "world" | "experience" | "observation";
export type EntityKind = "service" | "repo" | "tool" | "person" | "host" | "concept" | "file" | "tag";
export type ReflectBudget = "low" | "medium" | "high";
export type RetainStrategy = "verbatim" | "concise" | "exhaustive" | "git";
export type InjectionMode = "inject" | "tool";
export type ReviewMode = "off" | "share" | "all";
export type ReviewKind = "share" | "update" | "retire";
export type ReviewStatus = "pending" | "approved" | "rejected" | "withdrawn" | "stale";
export type AclSubjectType = "user" | "role" | "agent";
export type AclPermission = "read" | "manage";
export type UsageKind = "injected" | "opened";
export type AssetOrigin = "tool" | "panel" | "import" | "capture";
export type FeedbackOutcome = "helpful" | "outdated" | "wrong";
export type LinkRelation = "derived_from" | "supersedes" | "relates_to" | "contradicts" | "depends_on";
export type LinkSource = "manual" | "auto";
export type KeyScope = "read" | "write" | "mcp" | "admin";
export type WebhookEvent = "review.pending" | "evolution.reflect" | "brain.hypothesis" | "system.error";
export type TrajectoryOutcome = "success" | "failure" | "partial";
export type HypothesisStatus = "open" | "validated" | "rejected" | "dismissed";

export interface User {
  id: Id;
  name: Slug;
  display_name: string;
  is_system_admin: boolean;
  status: UserStatus;
  created_at: string;
}

export interface UserKeyInfo {
  id: Id;
  name: string;
  prefix: string;
  expires_at: string | null;
  revoked_at: string | null;
  last_used_at: string | null;
  created_at: string;
  /** 细粒度作用域；null/缺省表示全权限兼容 key */
  scopes?: KeyScope[] | null;
}

export interface Team {
  id: Id;
  name: Slug;
  title: string;
  description: string;
  review_mode: ReviewMode;
  allow_self_approve: boolean;
  template_agent_id: Id | null;
  created_at: string;
}

export interface TeamMember {
  user_id: Id;
  user_name: Slug;
  display_name: string;
  role: TeamRole;
  joined_at: string;
}

export interface Agent {
  id: Id;
  team_id: Id;
  owner_user_id: Id;
  name: Slug;
  /** 宿主 slug；只用于统计，每次 agent/ensure 覆盖 */
  host: string;
  description: string;
  is_template: boolean;
  status: AgentStatus;
  last_seen_at: string | null;
  created_at: string;
  /** 最近接入上报的客户端版本（x-ck-version） */
  client_version?: string | null;
  /** 最近一次 loadout/resolve 下发的摘要前缀 */
  last_digest?: string | null;
}

export interface SkillFile {
  path: string;
  encoding: "utf8" | "base64";
  content: string;
}

export interface AssetSource {
  origin: AssetOrigin;
  host?: string;
  agent_id?: Id;
  session_id?: string;
  import_path?: string;
  /** v2 evidence trail（deep-memory.md §2）：同一事实从多个会话报上来时，累积的 session 列表。 */
  session_ids?: string[];
  /** 新来源首次上报时间；历史记录缺失时不推测。 */
  session_times?: { session_id: string; at: string }[];
  /** v2 evidence trail：同一事实被多个会话独立报上来的次数（信念强度）。 */
  proof_count?: number;
}

export interface Asset {
  id: Id;
  team_id: Id;
  type: AssetType;
  name: Slug | null;
  title: string;
  summary: string;
  layer: MemoryLayer | null;
  tags: string[];
  owner_user_id: Id;
  visibility: Visibility;
  status: AssetStatus;
  current_version: number;
  expires_at: string | null;
  usage_count: number;
  last_used_at: string | null;
  source: AssetSource;
  /** 项目/仓库上下文作用域（如 "global"、"project:cinlan-knowledge"）；缺省视为 "global"。 */
  scope?: string;
  /** 认识论记忆分型：directive（硬铁律）/ world（客观事实）/ experience（行动经历）/ observation（综合观察）。 */
  memory_kind?: MemoryKind | null;
  /** 事实实际发生时间（ISO-8601），与录入时间 created_at 解耦。 */
  occurred_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface AssetVersion {
  asset_id: Id;
  version: number;
  state: "committed" | "proposed" | "rejected";
  base_version: number | null;
  title: string;
  summary: string;
  content: string;
  content_hash: string;
  author_user_id: Id;
  change_note: string;
  created_at: string;
}

export interface AclEntry {
  asset_id: Id;
  subject_type: AclSubjectType;
  subject_id: Id | TeamRole;
  permission: AclPermission;
  granted_by: Id;
  created_at: string;
}

export interface LoadoutBinding {
  asset_id: Id;
  priority: number;
  injection_mode: InjectionMode;
  pin_version: number | null;
  source: "manual" | "template" | "auto";
  bound_by: Id;
  created_at: string;
}

export interface AssetFeedback {
  id: Id;
  asset_id: Id;
  user_id: Id;
  agent_id: Id | null;
  outcome: FeedbackOutcome;
  note: string;
  created_at: string;
}

export interface FeedbackSummary {
  helpful: number;
  outdated: number;
  wrong: number;
  net: number;
}

export interface SimilarAssetWarning {
  asset_id: Id;
  title: string;
  visibility: Visibility;
  similarity: number;
  reason: "near_duplicate" | "possible_conflict";
}

export interface AssetWarnings {
  pii?: { kind: string; count: number; sample: string }[];
  similar?: SimilarAssetWarning[];
}

export interface Review {
  id: Id;
  team_id: Id;
  asset_id: Id;
  kind: ReviewKind;
  status: ReviewStatus;
  requester_user_id: Id;
  note: string;
  reviewer_user_id: Id | null;
  reason: string | null;
  created_at: string;
  decided_at: string | null;
}

/** audit/list 的一行（data-model §4）：只读元数据，detail 不含正文与密钥。 */
export interface AuditRecord {
  /** 自增序号，越大越新 */
  id: number;
  at: string;
  request_id: string | null;
  actor_user_id: Id | null;
  actor_agent_id: Id | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  detail: Record<string, unknown>;
}

export interface GuardFinding {
  category: "pii" | "prompt_injection";
  kind: string;
  severity: "high" | "medium" | "low";
  count: number;
}

export interface AssetHit {
  asset_id: Id;
  type: AssetType;
  title: string;
  summary: string;
  snippet: string;
  score: number;
  version: number;
  visibility: Visibility;
  owner: { id: Id; name: Slug };
  team_id: Id;
  deprecated: boolean;
  updated_at: string;
  scope?: string;
  memory_kind?: MemoryKind | null;
  occurred_at?: string | null;
  /** 命中的图谱实体名（来自四路召回中的实体扩散路） */
  matched_entities?: string[];
  /** 若存在更新的活跃资产通过 supersedes 边替代本条，则标注替代项并降权 */
  superseded_by?: { asset_id: Id; title: string };
  /** 与其他活跃资产之间存在的 contradicts 冲突边条数 */
  contradicts_count?: number;
}

export interface ResolveItem {
  asset_id: Id;
  type: AssetType;
  title: string;
  version: number;
  mode: InjectionMode;
  chars: number;
  downgraded: boolean;
  /** 启用分层压缩（compact=true）且全文超预算时，自动以精炼摘要块注入核心段 */
  compacted?: boolean;
}

export interface ResolveSkill {
  asset_id: Id;
  name: Slug;
  version: number;
  content_hash: string;
}

export type SkipReason = "no_access" | "not_active" | "expired" | "name_conflict" | "budget";

export interface ResolveSkipped {
  asset_id: Id;
  reason: SkipReason;
}

export interface ResolveResult {
  not_modified: boolean;
  digest: string;
  chars: number;
  bytes: number;
  text: string;
  items: ResolveItem[];
  skills: ResolveSkill[];
  skipped: ResolveSkipped[];
  downgraded: number;
  /** compact=true 时经分层摘要压缩注入核心段的条目数 */
  compacted?: number;
  generated_at: string;
}

/** usage/summary 的三种分组（api.md §3.5）。 */
export type UsageGroupBy = "asset" | "agent" | "cold";

export interface UsageByAsset {
  asset_id: Id;
  title: string;
  type: AssetType;
  status: AssetStatus;
  owner_user_id: Id;
  injected: number;
  opened: number;
}

export interface UsageByAgentEntry {
  agent_id: Id;
  name: Slug;
  host: string;
  owner_user_id: Id;
  injected: number;
  opened: number;
}

/** 窗口内零用量的活跃 Agent（治理：该退役的 Agent 要归档） */
export interface UsageStaleAgent {
  agent_id: Id;
  name: string;
  host: string;
  owner_user_id: Id;
  last_seen_at: string;
}

/** 窗口内零用量的团队资产（SOP B.6 的治理入口）。 */
export interface UsageColdAsset {
  asset_id: Id;
  title: string;
  type: AssetType;
  status: AssetStatus;
  owner_user_id: Id;
  visibility: Visibility;
  updated_at: string;
}

export interface UsageSummary {
  days: number;
  /** UTC 日期 YYYY-MM-DD；窗口闭区间 [from, to] */
  from: string;
  to: string;
  by_asset: UsageByAsset[];
  by_agent: UsageByAgentEntry[];
  cold: UsageColdAsset[];
  /** P5（optimization-analysis §1.7）：窗口内零用量的活跃 Agent（治理：该退役的 Agent 要归档） */
  agents_stale: UsageStaleAgent[];
}

export type ImportStatus = "created" | "unchanged" | "updated" | "conflict";

/** asset/import 回的资产摘要；`unchanged` / `conflict` 时就是没被动过的那条现有资产。 */
export interface ImportedAsset {
  id: Id;
  name: Slug;
  title: string;
  /** 现行版本号 */
  version: number;
  /** 现行版本的 content_hash */
  content_hash: string;
  visibility: Visibility;
  status: AssetStatus;
  updated_at: string;
}

/** system/stats：库存统计只在这里出，`/healthz` 不带（blueprint §3）。 */
export interface SystemStats {
  generated_at: string;
  /** 已执行到的迁移号 */
  schema_version: number;
  /** 库的逻辑大小 = page_count × page_size，不含 WAL */
  db_bytes: number;
  users: { total: number; active: number; disabled: number };
  teams: number;
  agents: { total: number; active: number; archived: number; templates: number };
  assets: {
    total: number;
    by_type: Record<AssetType, number>;
    by_status: Record<AssetStatus, number>;
    /** 已过期（expires_at 早于当前时间，检索与配装等同不可读） */
    expired: number;
    /** 7 天内将过期（治理提示：需要续期或归档） */
    expiring_7d: number;
  };
  versions: number;
  files: { total: number; bytes: number };
  reviews: { total: number; pending: number };
  usage_rows: number;
  audit_rows: number;
}

export type IntegrityIssueKind =
  /** 现行版本的 content_hash 与复算值不一致 */
  | "hash_mismatch"
  /** 附属文件的 sha256 / bytes 与库里的数据不一致 */
  | "file_mismatch"
  /** asset.current_version 指向不存在或未提交的版本行 */
  | "dangling_version"
  /** 非 archived 资产没有检索行 */
  | "fts_missing"
  /** 检索行与现行版本的标题 / 标签 / 摘要 / 正文不一致 */
  | "fts_stale"
  /** 检索行没有对应资产，或 archived 资产仍在索引里 */
  | "fts_orphan"
  /** PRAGMA integrity_check / foreign_key_check 的原始报告 */
  | "sqlite";

export interface IntegrityIssue {
  kind: IntegrityIssueKind;
  asset_id: Id | null;
  version: number | null;
  path: string | null;
  detail: string;
}

/**
 * system/integrity（data-model §5、sop.md T7）：用写入时的同一个函数对全库复算。
 * `unverifiable` = 非现行版本且按资产当前元数据复算不出原 hash：tags 进了 hash 却没随版本留快照，
 * 这类行无法判定，不算不一致。
 */
export interface IntegrityReport {
  ok: boolean;
  checked_at: string;
  assets: number;
  versions: { total: number; verified: number; unverifiable: number; mismatched: number };
  files: { total: number; mismatched: number };
  fts: { indexed: number; missing: number; stale: number; orphaned: number };
  /** 问题总数；`issues` 超过上限时只回前一段 */
  issue_count: number;
  issues: IntegrityIssue[];
  truncated: boolean;
}

/** system/backup：`VACUUM INTO` 出来的那份副本，落在 hub 的 `<dataDir>/backups/`。 */
export interface BackupInfo {
  file: string;
  path: string;
  bytes: number;
  created_at: string;
}

/** system/compact：清理孤立向量分块与陈旧被拒版本并执行 SQLite 空间压缩与统计优化。 */
export interface CompactReport {
  before_bytes: number;
  after_bytes: number;
  reclaimed_bytes: number;
  orphan_chunks_removed: number;
  rejected_versions_removed: number;
  completed_at: string;
}

/** 后台定时任务实时运行遥测（备份 / 自进化 / 睡眠整理）。 */
export interface SchedulerEntry {
  enabled: boolean;
  every: string | null;
  last_run_at: string | null;
  last_ok: boolean | null;
  last_error: string | null;
  next_run_at: string | null;
}

export interface Verification {
  user: User;
  is_system_admin: boolean;
  teams: { team_id: Id; team: Slug; role: TeamRole }[];
  server_version: string;
  /** 若当前使用的是受限作用域密钥，返回其允许的作用域列表；全权密钥缺省 */
  key_scopes?: KeyScope[] | null;
}

export interface AssetLink {
  id: Id;
  team_id: Id;
  from_asset_id: Id;
  to_asset_id: Id;
  relation: LinkRelation;
  weight: number;
  source: LinkSource;
  note: string;
  created_by: Id;
  created_at: string;
  from_title?: string;
  to_title?: string;
}

export interface AskCitation {
  index: number;
  asset_id: Id;
  title: string;
  type: AssetType;
  version: number;
  visibility: Visibility;
  score: number;
  snippet: string;
  superseded_by?: { asset_id: Id; title: string };
  contradicts_count?: number;
}

export interface ExtractedCandidate {
  title: string;
  summary: string;
  content: string;
  layer: MemoryLayer;
  memory_kind?: MemoryKind;
  scope?: string;
  occurred_at?: string | null;
  tags: string[];
  entities?: string[];
  warnings?: AssetWarnings & { guard?: GuardFinding[] };
}

export interface Entity {
  id: Id;
  team_id: Id;
  canonical: string;
  kind: EntityKind;
  aliases: string[];
  mention_count: number;
  first_seen_at: string;
  last_seen_at: string;
}

export interface EntityMentionAsset {
  asset_id: Id;
  title: string;
  type: AssetType;
  scope: string;
  memory_kind: MemoryKind | null;
  visibility: Visibility;
  weight: number;
  updated_at: string;
}

export interface EntityDetail {
  entity: Entity;
  assets: EntityMentionAsset[];
  co_entities: { id: Id; canonical: string; kind: EntityKind; shared_assets: number }[];
}

export interface LivingPage {
  id: Id;
  team_id: Id;
  slug: Slug;
  title: string;
  scope: string;
  source_query: string;
  instructions: string;
  asset_id: Id | null;
  status: "active" | "paused";
  dirty: boolean;
  last_error: string | null;
  consecutive_failures: number;
  based_on: { asset_id: Id; title: string; version: number }[];
  refreshed_at: string | null;
  created_by: Id;
  created_at: string;
  updated_at: string;
  content?: string;
}

export interface LlmLogEntry {
  id: Id;
  team_id: Id | null;
  operation: string;
  provider: string;
  model: string;
  ok: boolean;
  latency_ms: number;
  prompt_chars: number;
  response_chars: number;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  error: string | null;
  created_at: string;
}

export interface IngestionTrendPoint {
  day: string;
  total: number;
  directive: number;
  world: number;
  experience: number;
  observation: number;
  skill: number;
  wiki: number;
}

export interface CompiledContextItem {
  asset_id: Id;
  section: "directive" | "living_page" | "recall" | "skill";
  title: string;
  type: AssetType;
  scope: string;
  memory_kind: MemoryKind | null;
  version: number;
  chars: number;
  compacted: boolean;
}

export interface CompiledContext {
  team: Slug;
  scope: string;
  budget_chars: number;
  total_chars: number;
  digest: string;
  text: string;
  items: CompiledContextItem[];
  skills: ResolveSkill[];
  skipped_count: number;
  guard_redactions: number;
  breakdown: {
    directives_chars: number;
    pages_chars: number;
    recall_chars: number;
    skills_chars: number;
    proactive_chars?: number;
  };
  proactive_decisions?: number;
  proactive_hypotheses?: number;
  generated_at: string;
}

export interface SkillDistillSuggestion {
  name: Slug;
  title: string;
  summary: string;
  content: string;
  source_asset_ids: Id[];
  created_asset_id?: Id;
  reused?: boolean;
}

/** 通用任务推理轨迹：领域无关地沉淀目标、前提、方法、结果与负约束，驱动决策模型与假设推演。 */
export interface Trajectory {
  id: Id;
  team_id: Id;
  scope: string;
  actor_user_id: Id;
  actor_agent_id: Id | null;
  goal: string;
  approach: string;
  preconditions: string;
  outcome: TrajectoryOutcome;
  lessons: string;
  constraints: string[];
  tags: string[];
  related_asset_ids: Id[];
  visibility: "private" | "team";
  status: "active" | "archived";
  created_at: string;
}

export interface DecisionStrategy {
  name: string;
  when: string;
  steps: string[];
  expected_signal?: string;
  /** v3.1 策略分支实证胜败计数（随轨迹沉淀自动演化） */
  success_count?: number;
  failure_count?: number;
}

/** 可复用的抽象决策模型（策略演化树）：从多次成功与失败轨迹中归纳出前提 → 策略分支 → 负约束反模式。 */
export interface DecisionModel {
  id: Id;
  team_id: Id;
  scope: string;
  slug: Slug;
  title: string;
  domain_tags: string[];
  preconditions: string;
  strategies: DecisionStrategy[];
  anti_patterns: string[];
  confidence: number;
  evidence_count: number;
  /** v3.1 支持私有个人策略演化树与团队共享策略树严格隔离 */
  visibility: "private" | "team";
  /** v3.1 实证成功/失败统计与策略版本号 */
  success_count: number;
  failure_count: number;
  version: number;
  success_rate: number | null;
  status: "active" | "superseded" | "archived";
  created_by: Id;
  created_at: string;
  updated_at: string;
}

export interface HypothesisPath {
  title: string;
  rationale: string;
  verification: string;
}

/** 后台自主推演生成的盲区假设与备选路径：在用户未显式提及思路 B/C 时提前推演并主动投喂。 */
export interface Hypothesis {
  id: Id;
  team_id: Id;
  scope: string;
  title: string;
  problem_pattern: string;
  reasoning: string;
  suggested_paths: HypothesisPath[];
  novelty_score: number;
  confidence: number;
  status: HypothesisStatus;
  visibility: "private" | "team";
  source_ids: Id[];
  created_by: Id;
  validated_note: string | null;
  /** v3.2 可机判验证规约与隔离实验认领租约（支撑假设自动验真闭环） */
  verification_spec?: string;
  claimed_by?: Id | null;
  claimed_at?: string | null;
  claim_expires_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ClusterStatus {
  node_id: string;
  storage: "sqlite" | "postgres";
  bus: "memory" | "redis";
  redis_connected: boolean;
  sse_local_subscribers: number;
  multi_node_ready: boolean;
}

export interface SwarmEvent {
  id: string;
  type:
    | "asset.created"
    | "asset.updated"
    | "asset.shared"
    | "page.refreshed"
    | "link.created"
    | "evolution.tick"
    | "skill.distilled"
    | "review.pending"
    | "trajectory.recorded"
    | "decision.evolved"
    | "hypothesis.dreamed"
    | "hypothesis.resolved";
  team_id: Id;
  scope?: string;
  asset_id?: Id;
  page_id?: Id;
  hypothesis_id?: Id;
  decision_id?: Id;
  visibility?: Visibility;
  actor_user_id?: Id;
  summary?: string;
  at: string;
}
