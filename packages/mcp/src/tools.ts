import { z } from "zod";
import type {
  Asset,
  AssetHit,
  AssetVersion,
  MemoryKind,
  MemoryLayer,
  ReflectBudget,
  ResolveItem,
  RetainStrategy,
  Review,
} from "@cinlan/knowledge-sdk";
import type {
  FeedbackResult,
  McpContext,
  OpenResult,
  SaveResult,
  SearchHit,
  SessionReportResult,
  ShareResult,
  StatusResult,
} from "./types.js";
import { SEARCH_LIMIT_DEFAULT, SEARCH_LIMIT_MAX, type EmbedFn, type KnowledgeRpc } from "./types.js";

/**
 * HTTP / stdio 共用的工具实现。身份与团队取自会话，不能由模型指定。
 */

const TOOL_DESCRIPTIONS = {
  knowledge_search:
    "检索当前团队中本人和当前 Agent 可读的资产（没有团队时按账号权限检索）。命中不代表已绑定或已注入；用 knowledge_open 取全文。",
  knowledge_open:
    "读取可读资产全文。默认现行版本；传 version 读取 knowledge_history 中的已提交版本，不改变现行或绑定版本。skill 附属文件用 path。",
  knowledge_history:
    "列出可读资产的已提交版本、标题、时间和现行版本号，不返回正文。用 knowledge_open(id, version) 查阅。",
  knowledge_forget:
    "仅在用户明确要求遗忘时，归档本人当前团队的私有记忆，停止后续检索和配装，可用 knowledge_restore 恢复。非永久删除；仅让某个 Agent 停用请在面板解除绑定。",
  knowledge_restore:
    "恢复本人当前团队已归档的私有记忆为有效状态，不回滚版本、不新增绑定。",
  knowledge_save:
    "新建当前团队的个人私有记忆（同账号跨 Agent 可检索，不自动绑定）；新版 Hub 对完全相同的创建重试去重。修改须带 id 与现行 base_version，共享资产可能需审批。",
  knowledge_share:
    "把自己的一条资产共享给团队（team）或指定对象（restricted）。可能需要管理员审批，返回 applied 或 pending_review。",
  knowledge_status:
    "自检：hub 连通性、当前用户 / 团队 / Agent / 宿主、配装摘要与来源回执（ID、版本、投递方式）、待我处理的审批。hub 不可达或 key 失效时也照常返回原因。reload=true 时另带完整配装文本。",
  knowledge_session_report:
    "把本轮对话里有沉淀价值的内容报给知识库（自动沉淀）。候选须独立成句、脱离对话也能看懂；落为仅自己可见的草稿，在面板收件箱采纳后才进入检索。单次最多 5 条。",
  knowledge_feedback:
    "对一条可读记忆给出效用反馈（helpful 有用 / outdated 已过时 / wrong 有误），驱动自进化工作记忆自动加权或降权淘汰。",
  knowledge_ask:
    "基于当前团队可读记忆库进行溯源综合问答与多步深度反思（支持 budget=low|medium|high 自主追查实体与证据），返回带 [1][2] 出处编号的答案、推理轨迹与关联边。",
  knowledge_link:
    "在同团队两条可读记忆间建立或查询知识图谱语义关联（derived_from / supersedes / relates_to / contradicts / depends_on）。",
  knowledge_extract:
    "从原始长对话、排障日志或 Git 变更中按指定策略（verbatim/concise/exhaustive/git）自动提炼结构化知识点，可选直落私有草稿并附带 Memory Guard 安全预警。",
  knowledge_compile_context:
    "主动上下文编译器：按当前任务与项目作用域，在预算内动态组合硬铁律（Directive）+ 项目活页面（Living Pages）+ 4 路任务召回 + 匹配技能，彻底替代易溢出的静态配装。",
  knowledge_pages:
    "查看或刷新团队/项目作用域下的常驻活页面（Living Pages，如架构地图、工程红线、关键决策、演进手册），获取自动维护的最新系统全景文档。",
  knowledge_record_trajectory:
    "记录本次任务的领域无关推理轨迹（目标、前提条件、采用方法、成功/失败/部分成功结果、教训与负约束），供后台大脑归纳决策模型与推演备选思路。",
  knowledge_hypotheses:
    "查看大脑后台推演出的盲区假设/备选路径与抽象决策模型，支持认领（claim）一条开放假设进行隔离实验验证，并提交实证结论（resolve: validated/rejected/dismissed）以形成越用越聪明的闭环。",
  knowledge_dream:
    "触发一轮后台自主思考循环（Dreaming）：从近期轨迹与领域记忆中提炼抽象决策模型、推演未探索的备选路径假设，并通过 SSE/Webhook 主动广播。",
} as const;

export interface ToolDeps {
  rpc: KnowledgeRpc;
  ctx: McpContext;
  /** O-9：注入方提供了才会走语义路；hub `/mcp` 不带。 */
  embed?: EmbedFn;
}

/** memory 的分层取值（data-model.md §8）；类型钉在 sdk 的 MemoryLayer 上，写错值编译不过。 */
const MEMORY_LAYERS = ["core", "profile", "atom"] as const satisfies readonly MemoryLayer[];
const MEMORY_KINDS = ["directive", "world", "experience", "observation"] as const satisfies readonly MemoryKind[];
const REFLECT_BUDGETS = ["low", "medium", "high"] as const satisfies readonly ReflectBudget[];
const RETAIN_STRATEGIES = ["verbatim", "concise", "exhaustive", "git"] as const satisfies readonly RetainStrategy[];

/** 工具错误：MCP 的 isError 文本固定为「错误枚举: 说明」，不吞错。 */
class ToolError extends Error {}

function rethrow(err: unknown): never {
  if (err instanceof Error) throw err;
  throw new ToolError("INTERNAL: unknown error");
}

async function call(deps: ToolDeps, action: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  try {
    return (await deps.rpc.call(action, body)) as Record<string, unknown>;
  } catch (err) {
    rethrow(err);
  }
}

function toHit(h: AssetHit): SearchHit {
  return {
    id: h.asset_id,
    type: h.type,
    title: h.title,
    summary: h.summary,
    snippet: h.snippet,
    score: h.score,
    version: h.version,
    visibility: h.visibility,
    owner: h.owner?.name ?? null,
    deprecated: h.deprecated,
    ...(h.scope && h.scope !== "global" ? { scope: h.scope } : {}),
    ...(h.memory_kind ? { memory_kind: h.memory_kind } : {}),
    ...(h.matched_entities && h.matched_entities.length > 0 ? { matched_entities: h.matched_entities } : {}),
    ...(h.superseded_by ? { superseded_by: h.superseded_by } : {}),
    ...(h.contradicts_count ? { contradicts_count: h.contradicts_count } : {}),
  };
}

export const searchTool = {
  name: "knowledge_search",
  description: TOOL_DESCRIPTIONS.knowledge_search,
  inputSchema: z.object({
    query: z.string().min(1).describe("检索词；支持中文两字、实体名与自然语言时间词（如'上周'/'last 7 days'）"),
    types: z.array(z.enum(["memory", "skill", "wiki", "codegraph"])).optional().describe("限定资产类型"),
    tags: z.array(z.string()).optional().describe("按标签收窄"),
    scope: z.string().max(80).optional().describe("项目作用域（如 project:my-repo；自动同时匹配 global）"),
    memory_kinds: z.array(z.enum(MEMORY_KINDS)).optional().describe("认识论分型过滤：directive/world/experience/observation"),
    since: z.string().max(40).optional().describe("时间起点（ISO 日期，按发生/创建时间过滤）"),
    until: z.string().max(40).optional().describe("时间终点（ISO 日期）"),
    limit: z.number().int().min(1).max(SEARCH_LIMIT_MAX).optional().describe(`返回条数，默认 ${SEARCH_LIMIT_DEFAULT}`),
    soft_or: z.boolean().optional().describe("多词严格 AND 与向量路均无命中时，允许以折权 OR 回退召回"),
  }),
  async run(
    deps: ToolDeps,
    input: {
      query: string;
      types?: string[];
      tags?: string[];
      scope?: string;
      memory_kinds?: MemoryKind[];
      since?: string;
      until?: string;
      limit?: number;
      soft_or?: boolean;
    },
  ): Promise<{ hits: SearchHit[] }> {
    const body: Record<string, unknown> = {
      query: input.query,
      limit: input.limit ?? SEARCH_LIMIT_DEFAULT,
    };
    if (input.types !== undefined) body["types"] = input.types;
    if (input.tags !== undefined) body["tags"] = input.tags;
    if (input.scope !== undefined) body["scope"] = input.scope;
    if (input.memory_kinds !== undefined) body["memory_kinds"] = input.memory_kinds;
    if (input.since !== undefined) body["since"] = input.since;
    if (input.until !== undefined) body["until"] = input.until;
    if (input.soft_or !== undefined) body["soft_or"] = input.soft_or;
    if (deps.ctx.team_id !== null) body["team_id"] = deps.ctx.team_id;
    // O-9 双路：注入了 embed 就把查询文本转向量，hub 侧 FTS+KNN 做 RRF。
    // 向量化失败（端点暂时不可达）降级纯 FTS——检索可用性优先于语义增益。
    if (deps.embed !== undefined) {
      try {
        body["query_embedding"] = await deps.embed(input.query);
      } catch {
        // 降级；不吞掉检索本身
      }
    }
    const out = await call(deps, "asset/search", body);
    return { hits: (out["hits"] as AssetHit[]).map(toHit) };
  },
};

async function userId(deps: ToolDeps): Promise<string> {
  const { user } = await call(deps, "auth/verify", {});
  const id = (user as { id: string }).id;
  if (!id) throw new ToolError("UNAUTHORIZED: 无法确认当前用户");
  return id;
}

// 仅取有读权限的元数据，不为检查权限或列历史增加 opened 计数。query 为子串匹配，须精确比对 id。
async function* matchingAssets(deps: ToolDeps, filters: Record<string, unknown>) {
  let cursor = "";
  do {
    const page = await call(deps, "asset/list", { ...filters, limit: 100, cursor });
    yield* page["items"] as Asset[];
    cursor = page["next_cursor"] as string;
  } while (cursor);
}

function invisible(): never {
  throw new ToolError("NOT_FOUND: asset not found");
}

async function readableAsset(deps: ToolDeps, id: string, restore = false): Promise<Asset> {
  for await (const asset of matchingAssets(deps, { query: id })) {
    if (asset.id !== id) continue;
    if (asset.status === "draft" || (asset.status === "archived" && !restore)) invisible();
    if (asset.visibility === "private" && asset.owner_user_id !== await userId(deps)) invisible();
    return asset;
  }
  return invisible();
}

const assetId = z.string().min(1).max(200).describe("资产 id");

export const historyTool = {
  name: "knowledge_history",
  description: TOOL_DESCRIPTIONS.knowledge_history,
  inputSchema: z.object({ id: assetId }),
  async run(deps: ToolDeps, { id }: { id: string }) {
    const asset = await readableAsset(deps, id);
    const out = await call(deps, "asset/history", { asset_id: id });
    // 管理者也可能拿到未提交版本。不可透传原始记录、正文、base_version 等字段。
    const versions = (out["versions"] as AssetVersion[])
      .filter((v) => v.asset_id === id && v.state === "committed")
      .map(({ version, title, created_at }) => ({ version, title, created_at }));
    return { id, current_version: asset.current_version, versions };
  },
};

function memoryStatusTool(name: "knowledge_forget" | "knowledge_restore") {
  const restore = name === "knowledge_restore";
  return {
    name,
    description: TOOL_DESCRIPTIONS[name],
    inputSchema: z.object({ id: assetId }),
    async run(deps: ToolDeps, { id }: { id: string }) {
      const team = deps.ctx.team_id;
      if (!team) throw new ToolError("INVALID_ARGUMENT: 当前会话未指定团队");
      const asset = await readableAsset(deps, id, restore);
      if (asset.team_id !== team || asset.type !== "memory" || asset.visibility !== "private") invisible();
      if (restore && asset.status !== "archived") invisible();
      const out = await call(deps, "asset/set-status", {
        asset_id: id,
        private_memory_team_id: team,
        action: restore ? "restore" : "archive",
      });
      if (out["status"] === "pending_review") return { id, status: "pending_review", review_id: out["review_id"] };
      return { id, status: (out["asset"] as Asset).status };
    },
  };
}

export const forgetTool = memoryStatusTool("knowledge_forget");
export const restoreTool = memoryStatusTool("knowledge_restore");

export const openTool = {
  name: "knowledge_open",
  description: TOOL_DESCRIPTIONS.knowledge_open,
  inputSchema: z.object({
    id: assetId,
    version: z.number().int().positive().optional().describe("已提交版本号，省略取现行版"),
    path: z.string().min(1).optional().describe("skill 附属文件路径；留空取主文件"),
  }),
  async run(deps: ToolDeps, input: { id: string; version?: number; path?: string }): Promise<OpenResult> {
    const meta = await readableAsset(deps, input.id);
    const body: Record<string, unknown> = { asset_id: input.id };
    if (input.version !== undefined) body["version"] = input.version;
    if (input.path !== undefined) body["path"] = input.path;
    const out = await call(deps, "asset/get", body).catch((err: unknown) => {
      if (err instanceof Error && err.message.startsWith("NOT_FOUND")) invisible();
      rethrow(err);
    });
    const asset = out["asset"] as Asset;
    const version = out["version"] as AssetVersion;
    if (asset.id !== meta.id || asset.visibility !== meta.visibility || asset.status !== meta.status) invisible();
    if (version.asset_id !== asset.id || version.state !== "committed" || version.version !== (input.version ?? asset.current_version)) invisible();
    const result: OpenResult = {
      id: asset.id,
      type: asset.type,
      title: version.title,
      version: version.version,
      content: version.content,
    };
    const file = out["file"] as { path: string; encoding: string; content: string } | undefined;
    if (file !== undefined) {
      // 取单个附属文件：正文是该文件内容，主文件内容让位
      result.content = file.content;
      result.files = [{ path: file.path, size: Buffer.byteLength(file.content, "utf8") }];
    } else if (asset.type === "skill") {
      const files = out["files"] as { path: string; bytes: number }[] | undefined;
      if (files !== undefined && files.length > 0) {
        result.files = files.map((f) => ({ path: f.path, size: f.bytes }));
      }
    }
    return result;
  },
};

export const saveTool = {
  name: "knowledge_save",
  description: TOOL_DESCRIPTIONS.knowledge_save,
  inputSchema: z.object({
    title: z.string().min(1).max(120).describe("一句话说清这条记忆是什么"),
    content: z.string().min(1).describe("正文"),
    tags: z.array(z.string()).optional().describe("标签，最多 16 个"),
    layer: z.enum(MEMORY_LAYERS).optional().describe("记忆分层，默认 atom"),
    scope: z.string().max(80).optional().describe("项目作用域（默认 global，或如 project:my-repo）"),
    memory_kind: z.enum(MEMORY_KINDS).optional().describe("认识论分型：directive(铁律) / world(事实) / experience(经历) / observation(观察)"),
    occurred_at: z.string().max(40).optional().describe("事件实际发生时间（ISO 日期，可选）"),
    id: z.string().optional().describe("修改自己已有资产时给 id"),
    base_version: z.number().int().min(1).optional().describe("与 id 同用：我修改时基于的版本号"),
  }),
  async run(
    deps: ToolDeps,
    input: {
      title: string;
      content: string;
      tags?: string[];
      layer?: MemoryLayer;
      scope?: string;
      memory_kind?: MemoryKind;
      occurred_at?: string;
      id?: string;
      base_version?: number;
    },
  ): Promise<SaveResult | Record<string, unknown>> {
    if (input.id !== undefined) {
      if (input.base_version === undefined) {
        throw new ToolError("INVALID_ARGUMENT: 修改已有资产必须带 base_version（先用 knowledge_open 取当前版本）");
      }
      return await call(deps, "asset/update", {
        asset_id: input.id,
        base_version: input.base_version,
        title: input.title,
        content: input.content,
        tags: input.tags,
        ...(input.scope !== undefined ? { scope: input.scope } : {}),
        ...(input.memory_kind !== undefined ? { memory_kind: input.memory_kind } : {}),
        ...(input.occurred_at !== undefined ? { occurred_at: input.occurred_at } : {}),
      });
    }
    if (deps.ctx.team_id === null) {
      throw new ToolError("INVALID_ARGUMENT: 当前身份没有可写入的团队；先用 ck setup 指定 --agent <team>/<name>");
    }
    const out = await call(deps, "asset/create", {
      team_id: deps.ctx.team_id,
      deduplicate: true,
      type: "memory",
      title: input.title,
      content: input.content,
      tags: input.tags,
      layer: input.layer ?? "atom",
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
      ...(input.memory_kind !== undefined ? { memory_kind: input.memory_kind } : {}),
      ...(input.occurred_at !== undefined ? { occurred_at: input.occurred_at } : {}),
    });
    const asset = out["asset"] as { id: string; version: number; visibility: "private" };
    return { id: asset.id, version: asset.version, visibility: asset.visibility };
  },
};

export const shareTool = {
  name: "knowledge_share",
  description: TOOL_DESCRIPTIONS.knowledge_share,
  inputSchema: z.object({
    id: z.string().min(1).describe("资产 id"),
    visibility: z.enum(["team", "restricted"]).describe("共享范围"),
    note: z.string().optional().describe("为什么需要共享；给审批人看"),
    acl: z
      .array(
        z.object({
          subject_type: z.enum(["user", "role", "agent"]),
          subject_id: z.string(),
          permission: z.enum(["read", "manage"]),
        }),
      )
      .optional()
      .describe("visibility=restricted 时必填（已在 restricted 上的可省略）"),
  }),
  async run(
    deps: ToolDeps,
    input: { id: string; visibility: "team" | "restricted"; note?: string; acl?: unknown[] },
  ): Promise<ShareResult> {
    const body: Record<string, unknown> = { asset_id: input.id, visibility: input.visibility };
    if (input.note !== undefined) body["note"] = input.note;
    if (input.acl !== undefined) body["acl"] = input.acl;
    const out = await call(deps, "asset/set-visibility", body);
    if (out["status"] === "pending_review") {
      return { status: "pending_review", review_id: out["review_id"] as string };
    }
    return { status: "applied" };
  },
};

export const statusTool = {
  name: "knowledge_status",
  description: TOOL_DESCRIPTIONS.knowledge_status,
  inputSchema: z.object({
    reload: z.boolean().optional().describe("true 时返回完整配装文本"),
  }),
  async run(deps: ToolDeps, input: { reload?: boolean }): Promise<StatusResult> {
    // 排错入口：任何一步失败都记录原因并继续，绝不整体失败
    const out: StatusResult = {
      hub: { ok: false },
      user: null,
      team: null,
      agent: null,
      host: deps.ctx.host,
    };
    try {
      const verify = await call(deps, "auth/verify", {});
      out.hub = { ok: true, server_version: verify["server_version"] as string };
      const user = verify["user"] as { id: string; name: string; display_name: string };
      out.user = { id: user.id, name: user.name, display_name: user.display_name };
      const teams = verify["teams"] as { team_id: string; team: string; role: string }[];
      if (deps.ctx.team_id !== null) {
        const match = teams.find((t) => t.team_id === deps.ctx.team_id);
        if (match !== undefined) out.team = { id: match.team_id, name: match.team };
      }
      const keyScopes = verify["key_scopes"];
      if (Array.isArray(keyScopes) && keyScopes.length > 0) {
        const scopes = keyScopes.filter((s): s is NonNullable<StatusResult["key_scopes"]>[number] => typeof s === "string");
        if (scopes.length > 0) {
          out.key_scopes = scopes;
          out.access_mode = scopes.includes("write") || scopes.includes("admin") ? "scoped" : "read-only";
        }
      }
    } catch (err) {
      out.hub = { ok: false, error: err instanceof Error ? err.message : String(err) };
      return out;
    }

    if (deps.ctx.agent_id !== null) {
      try {
        const agent = await call(deps, "agent/get", { agent_id: deps.ctx.agent_id });
        const a = agent["agent"] as { id: string; name: string; host: string; status: string };
        out.agent = { id: a.id, name: a.name, host: a.host };
        // 团队名可由 Agent 反查，摆脱 verify.teams 的依赖
        if (out.team === null && deps.ctx.team_id !== null) out.team = { id: deps.ctx.team_id, name: "" };
        const resolved = await call(deps, "loadout/resolve", {
          agent_id: a.id,
          compact: true,
          ...(deps.ctx.baseline_budgets?.budget_chars !== undefined ? { budget_chars: deps.ctx.baseline_budgets.budget_chars } : {}),
          ...(deps.ctx.baseline_budgets?.max_bytes !== undefined ? { max_bytes: deps.ctx.baseline_budgets.max_bytes } : {}),
        });
        // baseline 是会话级快照（loadout.md §4 第 2 条）：digest 是会话开始时投递的那份，
        // current_digest 是 hub 现算的；经远端 /mcp（A0）调用时没有本机状态，`current_digest` /
        // `changed` / `stale` 与 skill 物化结果不出现（loadout.md §5 末条），digest 即当前值。
        const current = typeof resolved["digest"] === "string" ? (resolved["digest"] as string) : null;
        const session = deps.ctx.session;
        if (session === undefined) {
          out.baseline = { delivery: deps.ctx.baseline, digest: current };
        } else {
          const digest = session.digest;
          out.baseline = {
            delivery: deps.ctx.baseline,
            digest,
            current_digest: current,
            changed: digest !== null && current !== null && digest !== current,
            stale: session.stale,
          };
        }
        out.loadout = {
          items: (resolved["items"] as unknown[]).length,
          downgraded: (resolved["downgraded"] as number | undefined) ?? 0,
          skipped: (resolved["skipped"] as { asset_id: string; reason: string }[]).map((s) => ({ asset_id: s.asset_id, reason: s.reason })),
          sources: (resolved["items"] as ResolveItem[]).map((item) => ({
            asset_id: item.asset_id,
            type: item.type,
            title: item.title,
            version: item.version,
            mode: item.mode,
            downgraded: item.downgraded,
          })),
        };
        // skill 物化快照：后台还没跑完（或 A0 没有物化）时不出现这个键（loadout.md §5）
        if (session?.skills != null) out.skills = session.skills;
        if (input.reload === true) out.text = resolved["text"] as string;
      } catch (err) {
        // Agent 不可用不阻塞其余状态
        out.baseline = { delivery: deps.ctx.baseline, digest: null };
        out.text = err instanceof Error ? err.message : String(err);
      }
    }

    try {
      const reviews = await call(deps, "review/list", { mine: true, status: "pending" });
      const items = reviews["items"] as Review[];
      out.reviews = { pending: items.length };
    } catch {
      // 没有审批权限时正常返回，不视为错误
    }
    return out;
  },
};

export const sessionReportTool = {
  name: "knowledge_session_report",
  description: TOOL_DESCRIPTIONS.knowledge_session_report,
  inputSchema: z.object({
    candidates: z
      .array(
        z.object({
          title: z.string().min(1).max(120).describe("一句话说清这条记忆是什么"),
          content: z.string().min(1).describe("正文；独立成句，不带对话上下文指代"),
          layer: z.enum(MEMORY_LAYERS).optional().describe("记忆分层，默认 atom"),
          tags: z.array(z.string()).optional().describe("标签，最多 16 个"),
        }),
      )
      .min(1)
      .max(5)
      .describe("候选记忆；一条只说一件事"),
    session_id: z.string().min(1).max(200).optional().describe("会话标识（证据溯源用，可省略）"),
  }),
  async run(
    deps: ToolDeps,
    input: { candidates: { title: string; content: string; layer?: MemoryLayer; tags?: string[] }[]; session_id?: string },
  ): Promise<SessionReportResult> {
    if (deps.ctx.team_id === null) {
      throw new ToolError("INVALID_ARGUMENT: 当前身份没有可写入的团队；先用 ck setup 指定 --agent <team>/<name>");
    }
    const out = await call(deps, "session/report", {
      team_id: deps.ctx.team_id,
      ...(input.session_id !== undefined ? { session_id: input.session_id } : {}),
      candidates: input.candidates.map((c) => ({
        type: "memory",
        title: c.title,
        content: c.content,
        layer: c.layer ?? "atom",
        ...(c.tags !== undefined ? { tags: c.tags } : {}),
      })),
    });
    return { drafts: out["drafts"] as SessionReportResult["drafts"] };
  },
};

export const feedbackTool = {
  name: "knowledge_feedback",
  description: TOOL_DESCRIPTIONS.knowledge_feedback,
  inputSchema: z.object({
    id: assetId,
    outcome: z.enum(["helpful", "outdated", "wrong"]).describe("效用判定：helpful（有帮助）/ outdated（已过时）/ wrong（事实有误）"),
    note: z.string().max(500).optional().describe("简短原因（可选）"),
  }),
  async run(
    deps: ToolDeps,
    input: { id: string; outcome: "helpful" | "outdated" | "wrong"; note?: string },
  ): Promise<FeedbackResult> {
    const body: Record<string, unknown> = { asset_id: input.id, outcome: input.outcome };
    if (input.note !== undefined) body["note"] = input.note;
    const out = await call(deps, "asset/feedback", body);
    const fb = out["feedback"] as { id: string; asset_id: string; outcome: "helpful" | "outdated" | "wrong" };
    const summary = out["summary"] as FeedbackResult["summary"];
    return { id: fb.id, asset_id: fb.asset_id, outcome: fb.outcome, summary };
  },
};

export const askTool = {
  name: "knowledge_ask",
  description: TOOL_DESCRIPTIONS.knowledge_ask,
  inputSchema: z.object({
    question: z.string().min(1).max(500).describe("要向记忆库提问的问题"),
    types: z.array(z.enum(["memory", "skill", "wiki", "codegraph"])).optional().describe("限定资产类型"),
    tags: z.array(z.string()).optional().describe("按标签收窄"),
    scope: z.string().max(80).optional().describe("项目作用域（如 project:my-repo）"),
    memory_kinds: z.array(z.enum(MEMORY_KINDS)).optional().describe("认识论分型过滤"),
    budget: z.enum(REFLECT_BUDGETS).optional().describe("反思深度档位：low(快速) / medium(实体追查+1轮深挖) / high(多轮深度反思)"),
    limit: z.number().int().min(1).max(12).optional().describe("参与综合的最多记忆条数，默认 6"),
  }),
  async run(
    deps: ToolDeps,
    input: {
      question: string;
      types?: string[];
      tags?: string[];
      scope?: string;
      memory_kinds?: MemoryKind[];
      budget?: ReflectBudget;
      limit?: number;
    },
  ): Promise<Record<string, unknown>> {
    const body: Record<string, unknown> = {
      question: input.question,
      ...(input.types !== undefined ? { types: input.types } : {}),
      ...(input.tags !== undefined ? { tags: input.tags } : {}),
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
      ...(input.memory_kinds !== undefined ? { memory_kinds: input.memory_kinds } : {}),
      ...(input.budget !== undefined ? { budget: input.budget } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(deps.ctx.team_id !== null ? { team_id: deps.ctx.team_id } : {}),
    };
    return await call(deps, "asset/ask", body);
  },
};

export const linkTool = {
  name: "knowledge_link",
  description: TOOL_DESCRIPTIONS.knowledge_link,
  inputSchema: z.object({
    action: z.enum(["list", "create", "delete"]).describe("操作：list 查关联 / create 建关联 / delete 删关联"),
    asset_id: assetId.optional().describe("list 时必填（要查询其图谱邻居的资产 ID）"),
    from_asset_id: assetId.optional().describe("create/delete 时的起点资产 ID"),
    to_asset_id: assetId.optional().describe("create/delete 时的终点资产 ID"),
    relation: z
      .enum(["derived_from", "supersedes", "relates_to", "contradicts", "depends_on"])
      .optional()
      .describe("关系类型"),
    note: z.string().max(500).optional().describe("关系备注（可选）"),
    link_id: z.string().min(1).max(64).optional().describe("delete 时可直接传 link_id"),
  }),
  async run(
    deps: ToolDeps,
    input: {
      action: "list" | "create" | "delete";
      asset_id?: string;
      from_asset_id?: string;
      to_asset_id?: string;
      relation?: string;
      note?: string;
      link_id?: string;
    },
  ): Promise<Record<string, unknown>> {
    if (input.action === "list") {
      return await call(deps, "link/list", {
        ...(input.asset_id ? { asset_id: input.asset_id } : {}),
        ...(deps.ctx.team_id !== null ? { team_id: deps.ctx.team_id } : {}),
        ...(input.relation ? { relation: input.relation } : {}),
      });
    }
    if (input.action === "create") {
      return await call(deps, "link/create", {
        from_asset_id: input.from_asset_id,
        to_asset_id: input.to_asset_id,
        relation: input.relation,
        ...(input.note !== undefined ? { note: input.note } : {}),
      });
    }
    return await call(deps, "link/delete", {
      ...(input.link_id ? { link_id: input.link_id } : {}),
      ...(input.from_asset_id ? { from_asset_id: input.from_asset_id } : {}),
      ...(input.to_asset_id ? { to_asset_id: input.to_asset_id } : {}),
      ...(input.relation ? { relation: input.relation } : {}),
    });
  },
};

export const extractTool = {
  name: "knowledge_extract",
  description: TOOL_DESCRIPTIONS.knowledge_extract,
  inputSchema: z.object({
    transcript: z.string().min(16).max(60000).describe("原始对话记录或排障日志文本（16..60000 字）"),
    strategy: z.enum(RETAIN_STRATEGIES).optional().describe("提炼策略：concise(默认精炼) / exhaustive(详尽) / verbatim(原样切块) / git(代码演进)"),
    scope: z.string().max(80).optional().describe("目标作用域（默认 global，或如 project:my-repo）"),
    save_drafts: z.boolean().optional().describe("true 时直接将提炼出的候选写入私有草稿收件箱，默认 false（仅预览）"),
    session_id: z.string().max(120).optional().describe("会话 ID（可选，用于多会话实证计数）"),
  }),
  async run(
    deps: ToolDeps,
    input: { transcript: string; strategy?: RetainStrategy; scope?: string; save_drafts?: boolean; session_id?: string },
  ): Promise<Record<string, unknown>> {
    if (deps.ctx.team_id === null) throw new ToolError("INVALID_ARGUMENT: 当前会话未指定团队");
    return await call(deps, "session/extract", {
      team_id: deps.ctx.team_id,
      transcript: input.transcript,
      ...(input.strategy !== undefined ? { strategy: input.strategy } : {}),
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
      ...(input.save_drafts !== undefined ? { save_drafts: input.save_drafts } : {}),
      ...(input.session_id !== undefined ? { session_id: input.session_id } : {}),
      ...(deps.ctx.host ? { host: deps.ctx.host } : {}),
    });
  },
};

export const compileContextTool = {
  name: "knowledge_compile_context",
  description: TOOL_DESCRIPTIONS.knowledge_compile_context,
  inputSchema: z.object({
    task: z.string().max(500).optional().describe("当前任务描述或问题，用于动态 4 路召回最相关的事实与技能"),
    scope: z.string().max(80).optional().describe("当前项目作用域（如 project:my-repo，默认 global）"),
    budget_chars: z.number().int().min(1000).max(120000).optional().describe("总字符预算，默认 12000"),
    max_skills: z.number().int().min(0).max(30).optional().describe("最多路由的技能数，默认 8"),
    include_living_pages: z.boolean().optional().describe("是否纳入当前作用域活页面，默认 true"),
  }),
  async run(
    deps: ToolDeps,
    input: { task?: string; scope?: string; budget_chars?: number; max_skills?: number; include_living_pages?: boolean },
  ): Promise<Record<string, unknown>> {
    if (deps.ctx.team_id === null) throw new ToolError("INVALID_ARGUMENT: 当前会话未指定团队");
    return await call(deps, "context/compile", {
      team_id: deps.ctx.team_id,
      ...(deps.ctx.agent_id !== null ? { agent_id: deps.ctx.agent_id } : {}),
      ...(input.task !== undefined ? { task: input.task } : {}),
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
      ...(input.budget_chars !== undefined ? { budget_chars: input.budget_chars } : {}),
      ...(input.max_skills !== undefined ? { max_skills: input.max_skills } : {}),
      ...(input.include_living_pages !== undefined ? { include_living_pages: input.include_living_pages } : {}),
    });
  },
};

export const pagesTool = {
  name: "knowledge_pages",
  description: TOOL_DESCRIPTIONS.knowledge_pages,
  inputSchema: z.object({
    action: z.enum(["list", "refresh"]).optional().describe("操作：list 查看活页面（默认）/ refresh 刷新脏页（需管理员）"),
    scope: z.string().max(80).optional().describe("按项目作用域过滤（如 global 或 project:my-repo）"),
    include_content: z.boolean().optional().describe("list 时是否返回活页面完整 Markdown 正文，默认 true"),
    page_id: z.string().max(64).optional().describe("refresh 时可选指定单个 page_id"),
    force: z.boolean().optional().describe("refresh 时是否强制刷新未变脏页面"),
  }),
  async run(
    deps: ToolDeps,
    input: { action?: "list" | "refresh"; scope?: string; include_content?: boolean; page_id?: string; force?: boolean },
  ): Promise<Record<string, unknown>> {
    if (deps.ctx.team_id === null) throw new ToolError("INVALID_ARGUMENT: 当前会话未指定团队");
    if (input.action === "refresh") {
      return await call(deps, "page/refresh", {
        team_id: deps.ctx.team_id,
        ...(input.page_id !== undefined ? { page_id: input.page_id } : {}),
        ...(input.scope !== undefined ? { scope: input.scope } : {}),
        ...(input.force !== undefined ? { force: input.force } : {}),
      });
    }
    return await call(deps, "page/list", {
      team_id: deps.ctx.team_id,
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
      include_content: input.include_content !== false,
    });
  },
};

export const recordTrajectoryTool = {
  name: "knowledge_record_trajectory",
  description: TOOL_DESCRIPTIONS.knowledge_record_trajectory,
  inputSchema: z.object({
    goal: z.string().min(1).max(300).describe("任务目标"),
    approach: z.string().min(1).max(4000).describe("采取的方法或关键步骤"),
    outcome: z.enum(["success", "failure", "partial"]).describe("执行结果：success / failure / partial"),
    preconditions: z.string().max(1200).optional().describe("触发前提或环境边界特征"),
    lessons: z.string().max(2400).optional().describe("核心教训或意外发现"),
    constraints: z.array(z.string()).max(12).optional().describe("负约束 / 已证实走不通的死路"),
    tags: z.array(z.string()).max(12).optional().describe("领域标签"),
    scope: z.string().max(80).optional().describe("项目作用域（默认 global）"),
    visibility: z.enum(["private", "team"]).optional().describe("可见性：默认 private；选 team 可供团队大脑推演"),
  }),
  async run(
    deps: ToolDeps,
    input: {
      goal: string;
      approach: string;
      outcome: "success" | "failure" | "partial";
      preconditions?: string;
      lessons?: string;
      constraints?: string[];
      tags?: string[];
      scope?: string;
      visibility?: "private" | "team";
    },
  ): Promise<Record<string, unknown>> {
    if (deps.ctx.team_id === null) throw new ToolError("INVALID_ARGUMENT: 当前会话未指定团队");
    return await call(deps, "trajectory/record", {
      team_id: deps.ctx.team_id,
      goal: input.goal,
      approach: input.approach,
      outcome: input.outcome,
      ...(input.preconditions !== undefined ? { preconditions: input.preconditions } : {}),
      ...(input.lessons !== undefined ? { lessons: input.lessons } : {}),
      ...(input.constraints !== undefined ? { constraints: input.constraints } : {}),
      ...(input.tags !== undefined ? { tags: input.tags } : {}),
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
      ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
    });
  },
};

export const hypothesesTool = {
  name: "knowledge_hypotheses",
  description: TOOL_DESCRIPTIONS.knowledge_hypotheses,
  inputSchema: z.object({
    action: z
      .enum(["list", "decisions", "claim", "resolve"])
      .optional()
      .describe("list 查看假设（默认）/ decisions 查看抽象决策模型 / claim 认领开放假设进行实验验证 / resolve 提交假设验证结论"),
    scope: z.string().max(80).optional().describe("作用域过滤"),
    status: z.enum(["open", "validated", "rejected", "dismissed"]).optional().describe("list 时过滤状态，或 resolve 时填 validated/rejected/dismissed"),
    hypothesis_id: z.string().max(64).optional().describe("resolve 时必填，claim 时可选（省略则自动领取最高新颖度项）"),
    lease_minutes: z.number().int().min(5).max(240).optional().describe("claim 时的验证租约分钟数，默认 30"),
    note: z.string().max(1000).optional().describe("resolve 时的实证说明"),
    promote_memory: z.boolean().optional().describe("validated 时是否自动沉淀为实证记忆，默认 true"),
  }),
  async run(
    deps: ToolDeps,
    input: {
      action?: "list" | "decisions" | "claim" | "resolve";
      scope?: string;
      status?: "open" | "validated" | "rejected" | "dismissed";
      hypothesis_id?: string;
      lease_minutes?: number;
      note?: string;
      promote_memory?: boolean;
    },
  ): Promise<Record<string, unknown>> {
    if (deps.ctx.team_id === null) throw new ToolError("INVALID_ARGUMENT: 当前会话未指定团队");
    if (input.action === "decisions") {
      return await call(deps, "decision/list", {
        team_id: deps.ctx.team_id,
        ...(input.scope !== undefined ? { scope: input.scope } : {}),
      });
    }
    if (input.action === "claim") {
      return await call(deps, "hypothesis/claim", {
        team_id: deps.ctx.team_id,
        ...(input.scope !== undefined ? { scope: input.scope } : {}),
        ...(input.hypothesis_id !== undefined ? { hypothesis_id: input.hypothesis_id } : {}),
        ...(input.lease_minutes !== undefined ? { lease_minutes: input.lease_minutes } : {}),
      });
    }
    if (input.action === "resolve") {
      if (!input.hypothesis_id || !input.status || input.status === "open") {
        throw new ToolError("INVALID_ARGUMENT: resolve 需要 hypothesis_id 与 status (validated|rejected|dismissed)");
      }
      return await call(deps, "hypothesis/resolve", {
        hypothesis_id: input.hypothesis_id,
        status: input.status,
        ...(input.note !== undefined ? { note: input.note } : {}),
        ...(input.promote_memory !== undefined ? { promote_memory: input.promote_memory } : {}),
      });
    }
    return await call(deps, "hypothesis/list", {
      team_id: deps.ctx.team_id,
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
    });
  },
};

export const dreamTool = {
  name: "knowledge_dream",
  description: TOOL_DESCRIPTIONS.knowledge_dream,
  inputSchema: z.object({
    scope: z.string().max(80).optional().describe("聚焦推演的项目作用域，默认 global"),
    personal: z.boolean().optional().describe("true 为个人私有推演（任意成员可用）；false 为团队推演（需管理员）"),
    dry_run: z.boolean().optional().describe("true 时仅预览推演结果不写库"),
  }),
  async run(
    deps: ToolDeps,
    input: { scope?: string; personal?: boolean; dry_run?: boolean },
  ): Promise<Record<string, unknown>> {
    if (deps.ctx.team_id === null) throw new ToolError("INVALID_ARGUMENT: 当前会话未指定团队");
    return await call(deps, "brain/dream", {
      team_id: deps.ctx.team_id,
      ...(input.scope !== undefined ? { scope: input.scope } : {}),
      ...(input.personal !== undefined ? { personal: input.personal } : {}),
      ...(input.dry_run !== undefined ? { dry_run: input.dry_run } : {}),
    });
  },
};

export const TOOLS = [
  searchTool,
  openTool,
  historyTool,
  saveTool,
  forgetTool,
  restoreTool,
  shareTool,
  statusTool,
  sessionReportTool,
  feedbackTool,
  askTool,
  linkTool,
  extractTool,
  compileContextTool,
  pagesTool,
  recordTrajectoryTool,
  hypothesesTool,
  dreamTool,
] as const;
