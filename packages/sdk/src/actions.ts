import type {
  AclEntry,
  AclPermission,
  AclSubjectType,
  Agent,
  AskCitation,
  Asset,
  AssetFeedback,
  AssetHit,
  AssetLink,
  AssetStatus,
  AssetType,
  AssetVersion,
  AssetWarnings,
  AuditRecord,
  BackupInfo,
  ClusterStatus,
  CompactReport,
  CompiledContext,
  DecisionModel,
  DecisionStrategy,
  Entity,
  EntityDetail,
  EntityKind,
  ExtractedCandidate,
  FeedbackOutcome,
  FeedbackSummary,
  GuardFinding,
  Hypothesis,
  HypothesisStatus,
  Id,
  ImportedAsset,
  ImportStatus,
  IngestionTrendPoint,
  InjectionMode,
  IntegrityReport,
  KeyScope,
  LinkRelation,
  LivingPage,
  LlmLogEntry,
  LoadoutBinding,
  MemoryKind,
  MemoryLayer,
  ReflectBudget,
  ResolveResult,
  RetainStrategy,
  Review,
  ReviewMode,
  SchedulerEntry,
  SkillDistillSuggestion,
  SkillFile,
  Slug,
  SystemStats,
  Team,
  TeamMember,
  TeamRole,
  Trajectory,
  TrajectoryOutcome,
  UsageKind,
  UsageGroupBy,
  UsageSummary,
  User,
  UserKeyInfo,
  Verification,
  Visibility,
  WebhookEvent,
} from "./entities.js";

/**
 * P1 动作契约。名称即路由：POST /api/v1/<动作>。
 * 入参里的 team_id / user_id 可改传 slug（team / user），两者同时给且不一致 → 400。
 */
export interface Paged {
  limit?: number;
  cursor?: string;
}

export interface Page<T> {
  items: T[];
  next_cursor: string;
}

export interface RpcActions {
  // ---- 3.1 身份与团队 ----
  "auth/verify": { req: Record<string, never>; res: Verification };

  "user/create": {
    req: { name: string; display_name: string; is_system_admin?: boolean };
    res: { user: User };
  };
  "user/create-with-key": {
    req: {
      name: string;
      display_name: string;
      is_system_admin?: boolean;
      key_name: string;
      expires_at?: string | null;
    };
    res: { user: User; key: { id: Id; prefix: string; key: string } };
  };
  "user/get": {
    req: { user_id?: Id; user?: string };
    res: { user: User };
  };
  "user/list": {
    req: Paged & { query?: string; status?: "active" | "disabled" };
    res: Page<User>;
  };
  "user/disable": {
    req: { user_id?: Id; user?: string; disabled: boolean };
    res: { user: User };
  };
  "user-key/create": {
    req: {
      user_id?: Id;
      user?: string;
      name: string;
      expires_at?: string | null;
      scopes?: KeyScope[] | null;
    };
    res: { key: { id: Id; name: string; prefix: string; key: string; expires_at: string | null; scopes?: KeyScope[] | null } };
  };
  "user-key/list": {
    req: { user_id?: Id; user?: string };
    res: { keys: UserKeyInfo[] };
  };
  "user-key/revoke": {
    req: { key_id: Id; user_id?: Id; user?: string };
    res: { revoked: true };
  };
  "user-key/rotate": {
    req: { key_id: Id; user_id?: Id; user?: string; grace_hours?: number };
    res: {
      key: { id: Id; name: string; prefix: string; key: string; expires_at: string | null; scopes?: KeyScope[] | null };
      old_key_expires_at: string;
    };
  };

  "team/create": {
    req: { name: string; title: string; description?: string };
    res: { team: Team };
  };
  "team/get": {
    req: { team_id?: Id; team?: string };
    res: { team: Team };
  };
  "team/list": {
    req: Paged;
    res: Page<Team>;
  };
  "team/update": {
    req: {
      team_id?: Id;
      team?: string;
      title?: string;
      description?: string;
      review_mode?: ReviewMode;
      allow_self_approve?: boolean;
    };
    res: { team: Team };
  };
  "team/delete": {
    req: { team_id?: Id; team?: string };
    res: { deleted: true };
  };
  "team-member/add": {
    req: { team_id?: Id; team?: string; user_id?: Id; user?: string; role?: TeamRole };
    res: { member: TeamMember };
  };
  "team-member/remove": {
    req: { team_id?: Id; team?: string; user_id?: Id; user?: string };
    res: { removed: true };
  };
  "team-member/set-role": {
    req: { team_id?: Id; team?: string; user_id?: Id; user?: string; role: TeamRole };
    res: { member: TeamMember };
  };
  "team-member/list": {
    req: { team_id?: Id; team?: string };
    res: { members: TeamMember[] };
  };

  // ---- 3.2 Agent ----
  "agent/ensure": {
    req: { team_id?: Id; team?: string; name: string; host: string; description?: string };
    res: { agent: Agent; created: boolean; template_applied: number };
  };
  "agent/create": {
    req: {
      team_id?: Id;
      team?: string;
      name: string;
      host: string;
      description?: string;
      is_template?: boolean;
    };
    res: { agent: Agent };
  };
  "agent/get": {
    req: { agent_id: Id };
    res: { agent: Agent };
  };
  "agent/update": {
    req: {
      agent_id: Id;
      description?: string;
      host?: string;
      is_template?: boolean;
    };
    res: { agent: Agent };
  };
  "agent/archive": {
    req: { agent_id: Id };
    res: { agent: Agent };
  };
  "agent/list": {
    req: Paged & {
      team_id?: Id;
      team?: string;
      asset_id?: Id;
      owner_user_id?: Id;
      owner?: string;
      include_archived?: boolean;
    };
    res: Page<Agent>;
  };
  "agent/set-default-template": {
    req: { team_id?: Id; team?: string; agent_id: Id };
    res: { team: Team };
  };
  "agent/get-default-template": {
    req: { team_id?: Id; team?: string };
    res: { agent: Agent | null };
  };

  // ---- 3.3 资产 ----
  "asset/create": {
    req: {
      team_id?: Id;
      team?: string;
      deduplicate?: boolean;
      type: AssetType;
      name?: string;
      title: string;
      content: string;
      summary?: string;
      tags?: string[];
      layer?: MemoryLayer;
      scope?: string;
      memory_kind?: MemoryKind;
      occurred_at?: string | null;
      files?: SkillFile[];
    };
    res: {
      reused?: boolean;
      warnings?: AssetWarnings;
      asset: {
        id: Id;
        version: number;
        visibility: Visibility;
        status: AssetStatus;
        content_hash: string;
      };
    };
  };
  "asset/get": {
    req: { asset_id: Id; version?: number; path?: string };
    res: {
      asset: Asset;
      version: AssetVersion;
      /** skill 的附属文件清单（路径与字节数）；只在不取 `path` 时有意义 */
      files?: { path: string; bytes: number }[];
      file?: { path: string; encoding: string; content: string };
    };
  };
  "asset/update": {
    req: {
      asset_id: Id;
      base_version: number;
      content?: string;
      title?: string;
      summary?: string;
      tags?: string[];
      scope?: string;
      memory_kind?: MemoryKind;
      occurred_at?: string | null;
      files?: SkillFile[];
      change_note?: string;
    };
    res:
      | { changed: boolean; version: number }
      | { status: "pending_review"; review_id: Id; proposed_version: number };
  };
  "asset/list": {
    req: Paged & {
      team_id?: Id;
      team?: string;
      query?: string;
      include_share_status?: boolean;
      /** 返回按首个已排序标签聚合的可读条数，空字符串代表无标签。 */
      include_topics?: boolean;
      topic?: string;
      check_binding_for?: Id;
      type?: AssetType;
      owner_user_id?: Id;
      owner?: string;
      visibility?: Visibility;
      status?: AssetStatus;
      tags?: string[];
      scope?: string;
      memory_kind?: MemoryKind;
    };
    res: Page<Asset & { share_status?: Review["status"] | null; bindable?: boolean; conflict?: boolean }> & {
      topics?: { topic: string; count: number }[];
    };
  };
  "asset/search": {
    req: {
      query: string;
      team_id?: Id;
      team?: string;
      types?: AssetType[];
      tags?: string[];
      scope?: string;
      memory_kinds?: MemoryKind[];
      since?: string;
      until?: string;
      limit?: number;
      /** 多词严格 AND 无结果时，允许以折权 OR 回退召回（默认 false，保持精确词法语义） */
      soft_or?: boolean;
    };
    res: { hits: AssetHit[] };
  };
  "asset/history": {
    req: { asset_id: Id };
    res: { versions: AssetVersion[] };
  };
  "asset/set-visibility": {
    req: {
      asset_id: Id;
      visibility: Visibility;
      note?: string;
      acl?: { subject_type: AclSubjectType; subject_id: string; permission: AclPermission }[];
    };
    res: { status: "applied"; warnings?: AssetWarnings } | { status: "pending_review"; review_id: Id; warnings?: AssetWarnings };
  };
  "asset/set-status": {
    req: { asset_id: Id; action: "activate" | "deprecate" | "archive" | "restore"; note?: string; private_memory_team_id?: Id };
    res: { asset: Asset } | { status: "pending_review"; review_id: Id };
  };
  "asset/purge": {
    req: { asset_id: Id };
    res: { deleted: true };
  };
  /** 合并两条同团队资产：迁移图谱边、建立 supersedes 关联、累加引用数、可选合并正文并归档源资产。 */
  "asset/merge": {
    req: { source_asset_id: Id; target_asset_id: Id; append_content?: boolean; note?: string };
    res: { target: Asset; source: Asset; links_migrated: number; version: number };
  };
  /** 导出当前可读资产为带 YAML Frontmatter 的结构化 Markdown 归档包。 */
  "asset/export": {
    req: { team_id?: Id; team?: string; topic?: string; status?: AssetStatus; include_archived?: boolean; limit?: number };
    res: { team: string; exported_at: string; count: number; items: { asset_id: Id; filename: string; markdown: string }[] };
  };
  /**
   * P2：导入本机的一个 skill，落成调用者的 private 资产（hosts.md §8、data-model §9）。
   * 匹配键 = 本人在该团队名下的同名 skill；内容是否相同由 hub 按 content_hash 判断。
   * 入参是整份快照而不是补丁：没给的 summary / tags / files 按空算。
   */
  "asset/import": {
    req: {
      team_id?: Id;
      team?: string;
      name: string;
      title: string;
      content: string;
      summary?: string;
      tags?: string[];
      files?: SkillFile[];
      /** 来源宿主（`ck import --source <host>`） */
      host: string;
      /** 本机上该 skill 目录的路径，只作出处记录 */
      import_path: string;
      /** 同名且内容不同时：不给 → `conflict`，资产不动；`new_version` → 出新版本 */
      on_conflict?: "new_version";
    };
    res: { status: ImportStatus; asset: ImportedAsset };
  };
  "acl/grant": {
    req: {
      asset_id: Id;
      subject_type: AclSubjectType;
      subject_id: string;
      permission: AclPermission;
    };
    res: { acl: AclEntry };
  };
  "acl/revoke": {
    req: {
      asset_id: Id;
      subject_type: AclSubjectType;
      subject_id: string;
      permission: AclPermission;
    };
    res: { revoked: true };
  };
  "acl/list": {
    req: { asset_id: Id };
    res: { acl: AclEntry[] };
  };
  "acl/check": {
    req: { asset_id: Id; agent_id?: Id };
    res: { read: boolean; manage: boolean; via: "owner" | "acl" | "role" | "admin" | null };
  };

  // ---- 3.4 配装 ----
  "loadout/get": {
    req: { agent_id: Id };
    res: {
      revision: string;
      bindings: (LoadoutBinding & { asset: Asset | null; available: boolean })[];
    };
  };
  "loadout/set": {
    req: {
      agent_id: Id;
      /** 传入读取时的绑定快照，已被他人修改则拒绝整表覆盖。 */
      expected_revision?: string;
      bindings: {
        asset_id: Id;
        priority: number;
        injection_mode: InjectionMode;
        pin_version?: number | null;
      }[];
    };
    res: { bindings: LoadoutBinding[] };
  };
  "loadout/bind": {
    req: {
      agent_id: Id;
      asset_id: Id;
      priority?: number;
      injection_mode?: InjectionMode;
      pin_version?: number | null;
    };
    res: { binding: LoadoutBinding };
  };
  "loadout/unbind": {
    req: { agent_id: Id; asset_id: Id };
    res: { unbound: true };
  };
  "loadout/resolve": {
    req: {
      agent_id: Id;
      if_digest?: string;
      budget_chars?: number;
      max_bytes?: number;
      max_items?: number;
      /** 启用上下文分层压缩：全文超预算时先尝试以结构化摘要块注入 <core>，而非直接降为 80 字目录行 */
      compact?: boolean;
      /** 可选当前项目作用域（如 "project:cinlan-knowledge"）：同作用域与 global 条目优先分配预算 */
      scope?: string;
    };
    res: ResolveResult;
  };
  /** 在当前读取权限与预算下试算一份未保存的绑定，不修改 Agent。 */
  "loadout/preview": {
    req: RpcActions["loadout/set"]["req"] & {
      budget_chars?: number;
      max_bytes?: number;
      max_items?: number;
      compact?: boolean;
    };
    res: ResolveResult;
  };
  /**
   * P2：团队默认模板下发到已有 Agent（api.md §3.4、architecture.md §4）。
   * `add-missing` 只补目标 Agent 没有的绑定；`replace` 先删目标上 `source = template`
   * 的行再整份拷贝，手工加的绑定不动。requires team admin。
   */
  "loadout/sync-template": {
    req: {
      agent_id: Id;
      mode: "add-missing" | "replace";
    };
    res: {
      /** 新增的绑定条数 */
      applied: number;
      /** replace 时删掉的旧模板绑定条数，add-missing 恒为 0 */
      removed: number;
      template_agent_id: Id;
      bindings: LoadoutBinding[];
    };
  };
  /** 把指定 Agent 上未固定版本的手工绑定释放，交由自动工作记忆引擎动态托管（保留模板与锁版本项）。 */
  "loadout/release-manual": {
    req: {
      agent_id: Id;
      include_pinned?: boolean;
    };
    res: {
      released: number;
      kept_pinned: number;
      auto_loadout?: { agents_scanned: number; agents_updated: number; bound: number; unbound: number };
    };
  };

  // ---- 3.5 审批、用量 ----
  "review/list": {
    req: Paged & {
      team_id?: Id;
      team?: string;
      asset_id?: Id;
      mine?: boolean;
      status?: Review["status"];
      kind?: Review["kind"];
    };
    res: Page<Review & { asset_title: string }>;
  };
  "review/get": {
    req: { review_id: Id };
    res: {
      review: Review;
      current_visibility: Visibility;
      requested_visibility: Visibility | null;
      requested_acl: NonNullable<RpcActions["asset/set-visibility"]["req"]["acl"]>;
      requested_status: AssetStatus | null;
      base: { version: number; title: string; content: string } | null;
      /** update 类审批才有拟议版本；share / retire 为 null */
      proposed: { version: number; title: string; content: string } | null;
      /** pending 的 update 审批若现行版本已变化，提前标明 stale */
      is_stale?: boolean;
      /** pending 的 share 审批附带 PII 与相似重复预警 */
      warnings?: AssetWarnings;
    };
  };
  "review/decide": {
    req: { review_id: Id; decision: "approve" | "reject"; reason?: string; expected_version?: number };
    res: { review: Review };
  };
  "review/batch-decide": {
    req: { review_ids: Id[]; decision: "approve" | "reject"; reason?: string };
    res: { decided: Review[]; failed: { review_id: Id; code: string; detail: string }[] };
  };
  "review/withdraw": {
    req: { review_id: Id };
    res: { review: Review };
  };
  "usage/report": {
    req: {
      agent_id: Id;
      events: { asset_id: Id; version: number; kind: UsageKind }[];
    };
    res: { recorded: number };
  };
  /** P2：TA 看本团队，SA 看全部；按 UTC 天聚合的窗口统计。 */
  "usage/summary": {
    req: {
      team_id?: Id;
      team?: string;
      /** 窗口天数，闭区间 [今天-days, 今天]；默认 90，范围 1..180 */
      days?: number;
      group_by?: UsageGroupBy;
    };
    res: UsageSummary;
  };
  /**
   * P2：TA 看本团队，SA 看全部。audit 表没有 team 列，TA 的边界按目标反查：
   * 目标落在本团队的 asset / agent / team / review 才算本团队（SA 不受此限）。
   */
  "audit/list": {
    req: Paged & {
      team_id?: Id;
      team?: string;
      action?: string;
      actor_user_id?: Id;
      actor_agent_id?: Id;
      target_type?: string;
      target_id?: Id;
      /** 闭区间，ISO 时间；按 audit.at 比较 */
      since?: string;
      until?: string;
    };
    res: Page<AuditRecord>;
  };
  /** P2：仅 SA。全库库存统计。 */
  "system/stats": {
    req: Record<string, never>;
    res: SystemStats;
  };
  /** P2：仅 SA。只读复算，不修任何行；恢复备份后必跑（sop.md B.8）。 */
  "system/integrity": {
    req: Record<string, never>;
    res: IntegrityReport;
  };
  /** P2：仅 SA。落点由 hub 定（`<dataDir>/backups/`），调用方不能指定路径；同名文件已存在即拒绝。 */
  "system/backup": {
    req: Record<string, never>;
    res: { backup: BackupInfo };
  };
  /** 仅 SA。清理孤立向量分块与陈旧被拒版本并执行 SQLite 空间压缩（VACUUM + optimize）。 */
  "system/compact": {
    req: Record<string, never>;
    res: CompactReport;
  };
  /** P3（O-9，通道 A 外置 worker）：把算好的向量写回 hub。owner / 团队管理员 / SA。
   *  version 缺省取资产现行版本；覆盖式写入（旧向量先删）。 */
  "embedding/put": {
    req: { asset_id: Id; version?: number; model: string; vectors: number[][] };
    res: { written: number };
  };
  /** P3（O-9）：回填差集清单——调用者可读、现行版本没有向量的 active 资产。 */
  "embedding/pending": {
    req: Paged & { team?: string; team_id?: Id };
    res: {
      items: {
        asset_id: Id;
        version: number;
        title: string;
        type: AssetType;
        visibility: Visibility;
        updated_at: string;
      }[];
    };
  };
  /** 版本回滚：把资产的现行版本恢复到某个历史版本（内容/标题/摘要/标签/层）。
   *  与 `asset/update` 同门：需要审批的团队走 review 门，直通团队直接生效。
   *  回滚本身也走 update 审批（review kind=update），人审裁决——模型永不全权直写。 */
  "asset/rollback": {
    req: { asset_id: Id; version: number };
    res:
      | { status: "applied"; asset: { id: Id; version: number; visibility: Visibility; status: AssetStatus } }
      | { status: "pending_review"; review_id: Id };
  };
  /** P3（O-7，通道 A' 客户端抽取）：宿主侧模型抽好的候选直落私有草稿。
   *  单次 ≤5 条、整批原子（一条失败全部回滚）；source 记 origin=capture + session_id。 */
  "session/report": {
    req: {
      team?: string;
      team_id?: Id;
      session_id?: string;
      candidates: {
        type: AssetType;
        name?: string;
        title: string;
        content: string;
        summary?: string;
        tags?: string[];
        layer?: MemoryLayer;
      }[];
    };
    res: { drafts: { id: Id; title: string; visibility: Visibility; status: AssetStatus; proof_count?: number; session_ids?: string[]; conflict?: boolean }[] };
  };
  /** 仅草稿所有者可比较；快照绑定整组版本与来源，避免误归档新到的证据。 */
  "inbox/compare": {
    req: { asset_id: Id };
    res: { choices: { asset: Asset; content: string }[]; snapshot: string | null };
  };
  /** P3（O-7）：草稿采纳。activate 直通；带 visibility 时按团队策略可能开共享审批。 */
  "inbox/adopt": {
    req: { asset_id: Id; visibility?: Visibility; note?: string; acl?: AclEntry[]; snapshot?: string };
    res: { asset_id: Id; status: AssetStatus; visibility: Visibility; review_id: Id | null };
  };
  /** 效用反馈（M4）：标记一条可读资产对本次任务是否有用、过时或有误，驱动自进化显著性调整。 */
  "asset/feedback": {
    req: { asset_id: Id; outcome: FeedbackOutcome; note?: string };
    res: { feedback: AssetFeedback; summary: FeedbackSummary };
  };
  /** 自进化闭环（v1/v2）：自动采纳带实证标记的草稿 + 归档陈旧草稿 + 负反馈自动降权 + 自动工作记忆配装调度。
   *  SA 手动触发或 hub 定时器（config.evolution）调用；每步写 audit 留痕。 */
  "evolution/tick": {
    req: {
      adopt_after_hours?: number;
      archive_after_days?: number;
      superseded_archive_after_days?: number;
      auto_loadout?: boolean;
      auto_budget_chars?: number;
      auto_inject_max?: number;
      auto_catalog_max?: number;
    };
    res: {
      scanned: number;
      adopted: Id[];
      archived: Id[];
      demoted?: Id[];
      expired?: Id[];
      superseded_archived?: Id[];
      deduped_drafts?: Id[];
      pruned_decisions?: Id[];
      implicit_feedback?: number;
      auto_loadout?: { agents_scanned: number; agents_updated: number; bound: number; unbound: number };
    };
  };
  /** 认知睡眠整理：SA 手动触发一轮向量回填 + 自动归类 + 碎片主题摘要巩固 + 图谱语义关系 + 活页面刷新 + 自主推演 + 技能蒸馏（async:true 秒回任务句柄防网关超时）。 */
  "evolution/consolidate": {
    req: {
      embed?: boolean;
      auto_tag?: boolean;
      auto_reflect?: boolean;
      refresh_pages?: boolean;
      dream?: boolean;
      distill_skills?: boolean;
      limit?: number;
      dry_run?: boolean;
      async?: boolean;
    };
    res: {
      embedded: number;
      tagged: { asset_id: Id; tags: string[] }[];
      reflected: { team_id: Id; topic: string; asset_id: Id | null; action: "created" | "updated" | "pending_review" | "dry_run"; review_id?: Id | null }[];
      links_created?: number;
      pages_refreshed?: number;
      decisions_evolved?: number;
      hypotheses_created?: number;
      skills_distilled?: number;
      errors: string[];
      accepted?: boolean;
      running?: boolean;
      job_id?: string;
      started_at?: string;
      phase?: string;
    };
  };
  /** 查询后台异步睡眠整理任务的当前状态与最近一次结果（SA）。 */
  "evolution/consolidate-status": {
    req: Record<string, never>;
    res: {
      running: boolean;
      job_id: string | null;
      phase: string | null;
      started_at: string | null;
      finished_at: string | null;
      result: {
        embedded: number;
        tagged: { asset_id: Id; tags: string[] }[];
        reflected: { team_id: Id; topic: string; asset_id: Id | null; action: "created" | "updated" | "pending_review" | "dry_run"; review_id?: Id | null }[];
        links_created?: number;
        pages_refreshed?: number;
        decisions_evolved?: number;
        hypotheses_created?: number;
        skills_distilled?: number;
        errors: string[];
      } | null;
      error: string | null;
    };
  };
  /** SA 控制面：查询当前认知/大模型/向量/自进化运行时配置、健康指标、显著性 Top 榜与最近自进化流水（绝不回显明文密钥）。 */
  "cognitive/status": {
    req: { team?: string; team_id?: Id };
    res: {
      config: {
        source: "file" | "runtime_override";
        evolution: {
          enabled: boolean;
          every: string;
          adopt_after_hours: number;
          archive_after_days: number;
          superseded_archive_after_days: number;
          auto_loadout: boolean;
          auto_budget_chars: number;
          auto_inject_max: number;
          auto_catalog_max: number;
        };
        embedding: {
          enabled: boolean;
          dims: number;
          provider: "none" | "local" | "openai";
          url: string;
          model: string;
          timeout_ms: number;
          has_api_key: boolean;
          api_key_hint: string | null;
        };
        cognitive: {
          enabled: boolean;
          every: string;
          auto_tag: boolean;
          auto_reflect: boolean;
          min_atoms_per_topic: number;
          llm: {
            url: string;
            model: string;
            timeout_ms: number;
            has_api_key: boolean;
            api_key_hint: string | null;
          };
        };
        webhook?: {
          enabled: boolean;
          url: string;
          events: WebhookEvent[];
          timeout_ms: number;
          has_secret: boolean;
          secret_hint: string | null;
        };
      };
      telemetry: {
        sqlite_vec_available: boolean;
        vec_table_ready: boolean;
        vec_dims: number | null;
        active_assets: number;
        embedded_assets: number;
        pending_embeddings: number;
        untagged_memories: number;
        drafts_total: number;
        drafts_with_evidence: number;
        mental_models: number;
        links_total: number;
        trajectories_total?: number;
        decision_models_total?: number;
        hypotheses_open?: number;
        hypotheses_validated?: number;
        bindings: { manual: number; template: number; auto_inject: number; auto_tool: number };
        feedback_90d: { helpful: number; outdated: number; wrong: number };
      };
      salience_top: {
        asset_id: Id;
        title: string;
        type: AssetType;
        layer: MemoryLayer | null;
        visibility: Visibility;
        tags: string[];
        salience: number;
        usage_30d: number;
        feedback_net: number;
        auto_bound_agents: number;
      }[];
      recent_runs: AuditRecord[];
      scheduler?: {
        backup: SchedulerEntry;
        evolution: SchedulerEntry;
        cognitive: SchedulerEntry;
      };
    };
  };
  /** SA 控制面：热更新自进化/向量/大模型运行时配置，持久化到 <dataDir>/cognitive.runtime.json，密钥独立落 0600 文件。 */
  "cognitive/config-set": {
    req: {
      evolution?: {
        every?: string;
        adopt_after_hours?: number;
        archive_after_days?: number;
        superseded_archive_after_days?: number;
        auto_loadout?: boolean;
        auto_budget_chars?: number;
        auto_inject_max?: number;
        auto_catalog_max?: number;
      };
      embedding?: {
        dims?: number;
        provider?: "none" | "local" | "openai";
        url?: string;
        model?: string;
        timeout_ms?: number;
        api_key?: string;
        clear_api_key?: boolean;
      };
      cognitive?: {
        every?: string;
        auto_tag?: boolean;
        auto_reflect?: boolean;
        min_atoms_per_topic?: number;
        llm?: {
          url?: string;
          model?: string;
          timeout_ms?: number;
          api_key?: string;
          clear_api_key?: boolean;
        };
      };
      webhook?: {
        enabled?: boolean;
        url?: string;
        events?: WebhookEvent[];
        timeout_ms?: number;
        signing_secret?: string;
        clear_signing_secret?: boolean;
      };
    };
    res: {
      saved: true;
      config: RpcActions["cognitive/status"]["res"]["config"];
      rebuilt_index?: boolean;
      backfill_triggered?: boolean;
    };
  };
  /** SA 控制面：测试 LLM、Embedding 或 Webhook 端点连通性（支持传入未保存草稿参数或复用已保存密钥）。 */
  "cognitive/test-connection": {
    req: {
      target: "llm" | "embedding" | "webhook";
      provider?: "local" | "openai";
      url?: string;
      model?: string;
      api_key?: string;
      signing_secret?: string;
      dims?: number;
      timeout_ms?: number;
    };
    res: {
      ok: boolean;
      latency_ms: number;
      detail: string;
      model?: string;
      dims?: number;
      dims_mismatch?: boolean;
      requested_dims?: number;
    };
  };
  /** SA 控制面：按当前配置重建 vec0 索引（若维度变更或 force_rebuild=true）并同步执行全量向量回填。 */
  "cognitive/rebuild-embeddings": {
    req: {
      force_rebuild?: boolean;
      limit?: number;
    };
    res: {
      rebuilt: boolean;
      dims: number;
      provider: string;
      embedded: number;
      errors: string[];
    };
  };
  /** 知识图谱关联：在同团队两条可读资产间建立有向语义关系。 */
  "link/create": {
    req: {
      from_asset_id: Id;
      to_asset_id: Id;
      relation: LinkRelation;
      weight?: number;
      note?: string;
    };
    res: { link: AssetLink; created: boolean };
  };
  /** 知识图谱关联：删除一条关联边。 */
  "link/delete": {
    req: {
      link_id?: Id;
      from_asset_id?: Id;
      to_asset_id?: Id;
      relation?: LinkRelation;
    };
    res: { deleted: boolean };
  };
  /** 知识图谱关联：按资产或团队列出当前主体可读的关联边（两端均过 ACCESSIBLE_SQL）。 */
  "link/list": {
    req: {
      asset_id?: Id;
      team_id?: Id;
      team?: string;
      relation?: LinkRelation;
      limit?: number;
    };
    res: { links: AssetLink[] };
  };
  /** AI 记忆综合问答（RAG + 多步 Agentic Reflect 反思循环：low / medium / high 预算档位）。 */
  "asset/ask": {
    req: {
      team_id?: Id;
      team?: string;
      question: string;
      types?: AssetType[];
      tags?: string[];
      scope?: string;
      memory_kinds?: MemoryKind[];
      budget?: ReflectBudget;
      limit?: number;
    };
    res: {
      answer: string;
      mode: "llm" | "agentic" | "extractive";
      model: string | null;
      citations: AskCitation[];
      related_links: AssetLink[];
      reasoning_steps?: { step: number; query: string; hits: number; note: string }[];
      entities_consulted?: string[];
    };
  };
  /** 原始对话/记录自动提炼记忆草稿 + 自动推理轨迹 + 隐式效用反馈 + 假设自动验证（v3.1 零额外轮次自进化闭环）。 */
  "session/extract": {
    req: {
      team_id?: Id;
      team?: string;
      transcript: string;
      session_id?: string;
      host?: string;
      scope?: string;
      strategy?: RetainStrategy;
      save_drafts?: boolean;
      /** 默认 true（当 save_drafts=true 时自动沉淀轨迹、记录效用反馈并自动核验开放假设） */
      auto_evolve?: boolean;
    };
    res: {
      mode: "llm" | "heuristic" | "verbatim";
      model: string | null;
      strategy: RetainStrategy;
      candidates: ExtractedCandidate[];
      created_draft_ids: Id[];
      skipped: number;
      guard_findings?: GuardFinding[];
      trajectory_id?: Id;
      evolved_decision_ids?: Id[];
      feedback_recorded?: number;
      hypotheses_resolved?: { hypothesis_id: Id; status: "validated" | "rejected"; promoted_asset_id?: Id }[];
    };
  };
  /** 实体图谱：列出当前主体在团队内可读资产关联的实体（严守 ACCESSIBLE_SQL 隔离）。 */
  "entity/list": {
    req: {
      team_id?: Id;
      team?: string;
      query?: string;
      kind?: EntityKind;
      scope?: string;
      limit?: number;
    };
    res: { entities: Entity[] };
  };
  /** 实体图谱：查看单个实体详情、共现邻居及当前主体可读的相关记忆列表。 */
  "entity/get": {
    req: {
      entity_id?: Id;
      team_id?: Id;
      team?: string;
      canonical?: string;
      limit?: number;
    };
    res: EntityDetail;
  };
  /** 实体图谱：重建团队活跃资产的实体索引（TA / SA）。 */
  "entity/reindex": {
    req: { team_id?: Id; team?: string; limit?: number };
    res: { assets_scanned: number; entities_upserted: number; mentions_written: number };
  };
  /** 活页面（Living Pages）：列出团队或项目作用域下的常驻源查询知识页。 */
  "page/list": {
    req: { team_id?: Id; team?: string; scope?: string; include_content?: boolean };
    res: { pages: LivingPage[] };
  };
  /** 活页面：新建一条常驻源查询知识页（TA / SA）。 */
  "page/create": {
    req: {
      team_id?: Id;
      team?: string;
      slug: Slug;
      title: string;
      scope?: string;
      source_query: string;
      instructions?: string;
    };
    res: { page: LivingPage };
  };
  /** 活页面：更新源查询、标题、指令或暂停状态（TA / SA）。 */
  "page/update": {
    req: {
      page_id: Id;
      title?: string;
      source_query?: string;
      instructions?: string;
      status?: "active" | "paused";
      dirty?: boolean;
    };
    res: { page: LivingPage };
  };
  /** 活页面：删除一条活页面定义（TA / SA）。 */
  "page/delete": {
    req: { page_id: Id };
    res: { deleted: true };
  };
  /** 活页面：立即按源查询刷新单页或某作用域下所有脏页，回写 backing wiki 并记录 based_on 证据链。 */
  "page/refresh": {
    req: { page_id?: Id; team_id?: Id; team?: string; scope?: string; force?: boolean };
    res: { refreshed: LivingPage[]; errors: { page_id: Id; error: string }[] };
  };
  /** 活页面：为指定项目作用域一键初始化 4 份标准架构活页（component-map / conventions / key-decisions / initiatives）。 */
  "page/bootstrap": {
    req: { team_id?: Id; team?: string; scope: string; refresh?: boolean };
    res: { created: LivingPage[]; existing: LivingPage[] };
  };
  /** 主动上下文编译器：按 Directive 硬铁律 + 当前项目活页 + 4 路任务召回 + Skill 路由在预算内动态编译最优上下文。 */
  "context/compile": {
    req: {
      team_id?: Id;
      team?: string;
      agent_id?: Id;
      scope?: string;
      task?: string;
      budget_chars?: number;
      max_skills?: number;
      include_living_pages?: boolean;
      include_proactive?: boolean;
    };
    res: CompiledContext;
  };
  /** 经历→技能进化引擎：从已复现的排障/作业经历自动提炼可执行 SKILL.md 草稿进入个人收件箱。 */
  "evolution/distill-skills": {
    req: {
      team_id?: Id;
      team?: string;
      scope?: string;
      min_experiences?: number;
      save_drafts?: boolean;
      dry_run?: boolean;
    };
    res: {
      mode: "llm" | "heuristic";
      suggestions: SkillDistillSuggestion[];
      created_draft_ids: Id[];
    };
  };
  /** 记忆防护扫描：检测文本中的 PII 凭据与 Prompt Injection 提示词投毒模式。 */
  "guard/scan": {
    req: { title?: string; summary?: string; content: string };
    res: { safe: boolean; findings: GuardFinding[]; redacted_preview: string };
  };
  /** SA 可观测：查看近期大模型与外部向量调用日志（绝不记录密钥或私有正文）。 */
  "cognitive/llm-logs": {
    req: { limit?: number; operation?: string; only_errors?: boolean };
    res: {
      logs: LlmLogEntry[];
      summary: { total: number; ok: number; failed: number; avg_latency_ms: number; total_tokens: number };
    };
  };
  /** 团队记忆构成与按日摄入趋势统计（按认识论分型与资产类型聚合，仅统计当前主体可读资产）。 */
  "cognitive/trends": {
    req: { team_id?: Id; team?: string; days?: number; scope?: string };
    res: {
      days: number;
      points: IngestionTrendPoint[];
      epistemic_totals: { directive: number; world: number; experience: number; observation: number };
      graph_totals: { entities: number; entity_mentions: number; links: number; living_pages: number; dirty_pages: number };
    };
  };
  /** 在线抽取与记忆防护沙盒：零落库预览指定策略（verbatim/concise/exhaustive/git）的候选、实体与防护预警。 */
  "cognitive/test-extract": {
    req: {
      team_id?: Id;
      team?: string;
      transcript: string;
      strategy?: RetainStrategy;
      scope?: string;
    };
    res: {
      mode: "llm" | "heuristic" | "verbatim";
      model: string | null;
      strategy: RetainStrategy;
      candidates: ExtractedCandidate[];
      entities: { canonical: string; kind: EntityKind }[];
      guard_findings: GuardFinding[];
    };
  };
  /** 自主思考内核：记录领域无关的任务推理轨迹（目标、前提、方法、成败与负约束），并自动更新匹配决策模型的实证胜率。 */
  "trajectory/record": {
    req: {
      team_id?: Id;
      team?: string;
      scope?: string;
      goal: string;
      approach: string;
      preconditions?: string;
      outcome: TrajectoryOutcome;
      lessons?: string;
      constraints?: string[];
      tags?: string[];
      related_asset_ids?: Id[];
      visibility?: "private" | "team";
    };
    res: { trajectory: Trajectory; evolved_decision_ids?: Id[]; warnings?: { guard?: GuardFinding[] } };
  };
  /** 自主思考内核：列出当前主体在团队内可读的推理轨迹。 */
  "trajectory/list": {
    req: {
      team_id?: Id;
      team?: string;
      scope?: string;
      outcome?: TrajectoryOutcome;
      limit?: number;
    };
    res: { trajectories: Trajectory[] };
  };
  /** 自主思考内核：列出团队/作用域下已沉淀的抽象决策模型。 */
  "decision/list": {
    req: { team_id?: Id; team?: string; scope?: string; status?: "active" | "superseded" | "archived"; limit?: number };
    res: { decisions: DecisionModel[] };
  };
  /** 自主思考内核：创建或演化更新一条决策模型（team 需 TA/SA，private 成员可自演）。 */
  "decision/upsert": {
    req: {
      team_id?: Id;
      team?: string;
      scope?: string;
      slug: Slug;
      title: string;
      domain_tags?: string[];
      preconditions: string;
      strategies: DecisionStrategy[];
      anti_patterns?: string[];
      confidence?: number;
      visibility?: "private" | "team";
      status?: "active" | "superseded" | "archived";
    };
    res: { decision: DecisionModel; created: boolean };
  };
  /** 自主思考内核：列出后台自主推演生成的盲区假设与备选路径。 */
  "hypothesis/list": {
    req: {
      team_id?: Id;
      team?: string;
      scope?: string;
      status?: HypothesisStatus;
      limit?: number;
    };
    res: { hypotheses: Hypothesis[] };
  };
  /** 自主思考内核：认领一条开放盲区假设以执行隔离对照验证（带租约防多 Agent 并发重复验证）。 */
  "hypothesis/claim": {
    req: {
      team_id?: Id;
      team?: string;
      scope?: string;
      hypothesis_id?: Id;
      lease_minutes?: number;
    };
    res: { hypothesis: Hypothesis | null; claimed: boolean };
  };
  /** 自主思考内核：验证/采纳/驳回一条后台假设（验证通过可自动沉淀为实证记忆，形成学习闭环）。 */
  "hypothesis/resolve": {
    req: {
      hypothesis_id: Id;
      status: Exclude<HypothesisStatus, "open">;
      note?: string;
      promote_memory?: boolean;
    };
    res: { hypothesis: Hypothesis; promoted_asset_id?: Id };
  };
  /** 自主思考内核：触发一轮后台自主思考循环（Trajectory → Decision Model + 跨领域盲区假设推演 + SSE/Webhook 主动推送）。 */
  "brain/dream": {
    req: {
      team_id?: Id;
      team?: string;
      scope?: string;
      personal?: boolean;
      dry_run?: boolean;
    };
    res: {
      mode: "llm" | "heuristic";
      model: string | null;
      trajectories_analyzed: number;
      decisions_evolved: DecisionModel[];
      hypotheses_created: Hypothesis[];
    };
  };
  /** 集群与存储总线运行时状态（SA 只读遥测）。 */
  "cluster/status": {
    req: Record<string, never>;
    res: ClusterStatus;
  };
}

export type ActionName = keyof RpcActions;
export type ActionReq<A extends ActionName> = RpcActions[A]["req"];
export type ActionRes<A extends ActionName> = RpcActions[A]["res"];
