import type {
  Agent,
  Asset,
  AssetType,
  KeyScope,
  Review,
  SchedulerEntry,
  SkillFile,
  User,
  Verification,
} from "@cinlan/knowledge-sdk";
import { join } from "node:path";
import * as core from "@cinlan/knowledge-core";
import type { Db, Principal, UpdateAssetInput } from "@cinlan/knowledge-core";
import type { HubConfig } from "./config.js";
import {
  backfillEmbeddings,
  embedQuerySafe,
  refreshAutoLoadoutIfEnabled,
  runConsolidation,
  schedulePostWriteEmbed,
} from "./cognitive.js";
import {
  askKnowledgeReflect,
  distillSkillsFromExperiences,
  extractMemoriesWithStrategy,
  refreshLivingPages,
} from "./brain.js";
import { publishSwarmEvent, activeSseSubscribers, getClusterBus } from "./events.js";
import { runDreamCycle } from "./dreaming.js";
import { buildClusterStatus } from "./cluster.js";
import {
  applyRuntimeConfig,
  buildCognitiveStatus,
  testCognitiveConnection,
} from "./runtime-config.js";
import { dispatchWebhook } from "./notify.js";

/**
 * 动作注册表（api.md §3）。
 * 每个 handler 只做三件事：校验入参形状 → 调 core → 把结果装成 sdk 契约的形状。
 * 权限判定一律在 core 里，这里绝不自作主张放行。
 *
 * 写动作统一经 `write()`：先执行、后审计，detail 只记元数据（writeAudit 会拦下正文与 key）。
 */

export interface ActionContext {
  db: Db;
  /** 认证后的完整 User；角色判定（SA）需要它 */
  user: User;
  /** 传给 core 的主体；带 x-ck-agent-id 时含 agent */
  principal: Principal;
  request_id: string;
  server_version: string;
  /** hub 的数据目录；只有 `system/backup` 用它定落点 */
  data_dir: string;
  /** hub 配置；用于自进化、向量与大模型运行时能力 */
  config?: HubConfig;
  /** 热更新运行时配置后的调度器重载回调 */
  onConfigChanged?: () => void;
  /** 后台定时调度器实时遥测读取回调 */
  getSchedulerStatus?: () => { backup: SchedulerEntry; evolution: SchedulerEntry; cognitive: SchedulerEntry };
  /** 可选客户端版本头（x-ck-version），用于 Agent 版本遥测 */
  client_version?: string;
  /** 若当前使用的是受限作用域密钥，记录其 scopes；全权密钥为 null/undefined */
  key_scopes?: KeyScope[] | null;
}

export type ActionHandler = (ctx: ActionContext, body: Record<string, unknown>) => unknown | Promise<unknown>;

const handlers = new Map<string, ActionHandler>();

export function register(action: string, handler: ActionHandler): void {
  if (handlers.has(action)) throw new Error(`duplicate action handler: ${action}`);
  handlers.set(action, handler);
}

export function getHandler(action: string): ActionHandler | undefined {
  return handlers.get(action);
}

export function implementedActions(): string[] {
  return [...handlers.keys()].sort();
}

// ---------------------------------------------------------------------------
// 入参取值：只做"形状对不对"，业务校验留给 core
// ---------------------------------------------------------------------------

function reqString(body: Record<string, unknown>, field: string): string {
  const raw = body[field];
  if (typeof raw !== "string" || raw === "") {
    throw core.invalid("invalid argument", [`${field} is required`]);
  }
  return raw;
}

function optString(body: Record<string, unknown>, field: string): string | undefined {
  const raw = body[field];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") throw core.invalid("invalid argument", [`${field} must be a string`]);
  return raw;
}

function optBoolean(body: Record<string, unknown>, field: string): boolean | undefined {
  const raw = body[field];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "boolean") throw core.invalid("invalid argument", [`${field} must be a boolean`]);
  return raw;
}

function optNumber(body: Record<string, unknown>, field: string): number | undefined {
  const raw = body[field];
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    throw core.invalid("invalid argument", [`${field} must be a number`]);
  }
  return raw;
}

function optFiles(body: Record<string, unknown>): SkillFile[] | undefined {
  const raw = body["files"];
  if (raw === undefined || raw === null) return undefined;
  if (!Array.isArray(raw)) throw core.invalid("invalid argument", ["files must be an array"]);
  return raw as SkillFile[];
}

/**
 * 写动作拒绝未知字段（blueprint 不变量 9「不静默失败」）：传了不在白名单里的键
 * 说明调用方预期了不存在的能力（如把 template_agent_id 塞给 team/update）——静默吞掉
 * 会让误用完全隐形。一次性列出全部未知键，调用方一次修完。
 */
function rejectUnknownKeys(body: Record<string, unknown>, allowed: readonly string[]): void {
  const unknown = Object.keys(body).filter((k) => !allowed.includes(k));
  if (unknown.length > 0) {
    throw core.invalid("invalid argument", unknown.map((k) => `unknown field: ${k}`));
  }
}

/** 当前调用者对应的资产（不可见即 NOT_FOUND，由 core 给出）。 */
function assetOf(ctx: ActionContext, body: Record<string, unknown>): Asset {
  return core.getAsset(ctx.db, ctx.principal, reqString(body, "asset_id"));
}

function agentOf(ctx: ActionContext, body: Record<string, unknown>): Agent {
  const id = reqString(body, "agent_id");
  const agent = core.getAgent(ctx.db, id);
  if (!agent) throw core.notFound("agent not found");
  return agent;
}

function self(ctx: ActionContext): Principal {
  return { user: { id: ctx.user.id } };
}

// ---------------------------------------------------------------------------
// 写动作的审计包装
// ---------------------------------------------------------------------------

interface Audited<T> {
  data: T;
  target?: { type: string; id: string };
  detail?: Record<string, unknown>;
  /** 事务提交成功后的非事务轻钩子（自动配装刷新 / 异步补算向量），失败不回滚主写入。 */
  afterCommit?: () => void;
}

type WriteHandler = (ctx: ActionContext, body: Record<string, unknown>) => Audited<unknown>;

/**
 * 审计与业务变更同事务：core 里的 withTx 用 SAVEPOINT 嵌套，
 * 因此这里多包一层不会拆散内层的原子性，而审计失败会连同变更一起回滚。
 */
function write(action: string, handler: WriteHandler): void {
  register(action, (ctx, body) => {
    let afterCommit: (() => void) | undefined;
    const data = core.withTx(ctx.db, () => {
      const out = handler(ctx, body);
      core.writeAudit(ctx.db, {
        action,
        request_id: ctx.request_id,
        actor_user_id: ctx.user.id,
        actor_agent_id: ctx.principal.agent?.id ?? null,
        target_type: out.target?.type ?? null,
        target_id: out.target?.id ?? null,
        detail: out.detail ?? {},
      });
      afterCommit = out.afterCommit;
      return out.data;
    });
    afterCommit?.();
    return data;
  });
}

// ---------------------------------------------------------------------------
// 3.1 身份与团队
// ---------------------------------------------------------------------------

register("auth/verify", (ctx): Verification => ({
  user: ctx.user,
  is_system_admin: ctx.user.is_system_admin,
  teams: core.teamsOfUser(ctx.db, ctx.user.id),
  server_version: ctx.server_version,
  ...(ctx.key_scopes && ctx.key_scopes.length > 0 ? { key_scopes: ctx.key_scopes } : {}),
}));

write("user/create", (ctx, body) => {
  core.requireSystemAdmin(ctx.user);
  const user = core.createUser(ctx.db, {
    name: reqString(body, "name"),
    display_name: reqString(body, "display_name"),
    is_system_admin: optBoolean(body, "is_system_admin"),
  });
  return { data: { user }, target: { type: "user", id: user.id }, detail: { is_system_admin: user.is_system_admin } };
});

write("user/create-with-key", (ctx, body) => {
  core.requireSystemAdmin(ctx.user);
  const expires_at = core.optIso(new core.Validator(), body, "expires_at") ?? null;
  return core.withTx(ctx.db, () => {
    const user = core.createUser(ctx.db, {
      name: reqString(body, "name"),
      display_name: reqString(body, "display_name"),
      is_system_admin: optBoolean(body, "is_system_admin"),
    });
    const issued = core.createUserKeyFor(ctx.db, ctx.user, user, reqString(body, "key_name"), expires_at);
    return {
      data: { user, key: { id: issued.id, prefix: issued.prefix, key: issued.key } },
      target: { type: "user", id: user.id },
      detail: { is_system_admin: user.is_system_admin, key_id: issued.id },
    };
  });
});

register("user/get", (ctx, body) => {
  core.requireSystemAdmin(ctx.user);
  return { user: core.resolveUserRef(ctx.db, body) };
});

register("user/list", (ctx, body) => {
  core.requireSystemAdmin(ctx.user);
  return core.listUsers(ctx.db, body);
});

write("user/disable", (ctx, body) => {
  core.requireSystemAdmin(ctx.user);
  const target = core.resolveUserRef(ctx.db, body);
  const disabled = optBoolean(body, "disabled");
  if (disabled === undefined) throw core.invalid("invalid argument", ["disabled is required"]);
  const user = core.setUserDisabled(ctx.db, ctx.user, target, disabled);
  return {
    data: { user },
    target: { type: "user", id: target.id },
    detail: { status: { from: target.status, to: user.status } },
  };
});

write("user-key/create", (ctx, body) => {
  const target = selfOrResolved(ctx, body);
  const scopes = body["scopes"] !== undefined ? core.normalizeKeyScopes(body["scopes"]) : null;
  const issued = core.createUserKeyFor(
    ctx.db,
    ctx.user,
    target,
    reqString(body, "name"),
    core.optIso(new core.Validator(), body, "expires_at") ?? null,
    scopes,
  );
  return {
    data: {
      key: {
        id: issued.id,
        name: issued.name,
        prefix: issued.prefix,
        key: issued.key,
        expires_at: issued.expires_at,
        ...(issued.scopes !== null ? { scopes: issued.scopes } : {}),
      },
    },
    target: { type: "user-key", id: issued.id },
    // 明文 key 不进审计
    detail: { user_id: target.id, key_name: issued.name, prefix: issued.prefix, scopes: issued.scopes },
  };
});

register("user-key/list", (ctx, body) => {
  return { keys: core.listUserKeys(ctx.db, ctx.user, selfOrResolved(ctx, body)) };
});

write("user-key/revoke", (ctx, body) => {
  const target = selfOrResolved(ctx, body);
  const key_id = reqString(body, "key_id");
  core.revokeUserKey(ctx.db, ctx.user, target, key_id);
  return { data: { revoked: true as const }, target: { type: "user-key", id: key_id }, detail: { user_id: target.id } };
});

write("user-key/rotate", (ctx, body) => {
  rejectUnknownKeys(body, ["key_id", "user_id", "user", "grace_hours"]);
  const target = selfOrResolved(ctx, body);
  const key_id = reqString(body, "key_id");
  const graceHours = optNumber(body, "grace_hours") ?? 24;
  const out = core.rotateUserKey(ctx.db, ctx.user, target, key_id, graceHours);
  return {
    data: {
      key: {
        id: out.key.id,
        name: out.key.name,
        prefix: out.key.prefix,
        key: out.key.key,
        expires_at: out.key.expires_at,
        ...(out.key.scopes !== null ? { scopes: out.key.scopes } : {}),
      },
      old_key_expires_at: out.old_key_expires_at,
    },
    target: { type: "user-key", id: out.key.id },
    detail: { user_id: target.id, rotated_from: key_id, prefix: out.key.prefix, old_key_expires_at: out.old_key_expires_at },
  };
});

write("team/create", (ctx, body) => {
  const team = core.createTeam(ctx.db, ctx.user, {
    name: reqString(body, "name"),
    title: reqString(body, "title"),
    description: optString(body, "description"),
  });
  return { data: { team }, target: { type: "team", id: team.id } };
});

register("team/get", (ctx, body) => {
  const team = core.resolveTeam(ctx.db, body);
  // 团队外的人不可见；SA 例外
  if (!ctx.user.is_system_admin) core.requireTeamRole(ctx.db, team.id, ctx.user.id, "member");
  return { team };
});

register("team/list", (ctx, body) => {
  return core.listTeams(ctx.db, ctx.user, body);
});

write("team/update", (ctx, body) => {
  rejectUnknownKeys(body, ["team", "team_id", "title", "description", "review_mode", "allow_self_approve"]);
  const team = core.resolveTeam(ctx.db, body);
  const next = core.updateTeam(ctx.db, ctx.user, team, {
    title: optString(body, "title"),
    description: optString(body, "description"),
    review_mode: core.optOneOf(new core.Validator(), body, "review_mode", ["off", "share", "all"] as const),
    allow_self_approve: optBoolean(body, "allow_self_approve"),
  });
  return {
    data: { team: next },
    target: { type: "team", id: team.id },
    detail: {
      review_mode: { from: team.review_mode, to: next.review_mode },
      allow_self_approve: { from: team.allow_self_approve, to: next.allow_self_approve },
    },
  };
});

write("team/delete", (ctx, body) => {
  const team = core.resolveTeam(ctx.db, body);
  core.deleteTeam(ctx.db, ctx.user, team);
  return { data: { deleted: true as const }, target: { type: "team", id: team.id }, detail: { name: team.name } };
});

write("team-member/add", (ctx, body) => {
  const team = core.resolveTeam(ctx.db, body);
  const target = requireUserRef(ctx, body);
  const role = core.optOneOf(new core.Validator(), body, "role", ["admin", "member"] as const) ?? "member";
  const member = core.addMember(ctx.db, ctx.user, team, target, role);
  return {
    data: { member },
    target: { type: "team", id: team.id },
    detail: { user_id: target.id, role: member.role },
  };
});

write("team-member/remove", (ctx, body) => {
  const team = core.resolveTeam(ctx.db, body);
  const target = requireUserRef(ctx, body);
  core.removeMember(ctx.db, ctx.user, team, target);
  return { data: { removed: true as const }, target: { type: "team", id: team.id }, detail: { user_id: target.id } };
});

write("team-member/set-role", (ctx, body) => {
  const team = core.resolveTeam(ctx.db, body);
  const target = requireUserRef(ctx, body);
  const role = core.optOneOf(new core.Validator(), body, "role", ["admin", "member"] as const);
  if (role === undefined) throw core.invalid("invalid argument", ["role is required"]);
  const member = core.setMemberRole(ctx.db, ctx.user, team, target, role);
  return {
    data: { member },
    target: { type: "team", id: team.id },
    detail: { user_id: target.id, role: { to: member.role } },
  };
});

register("team-member/list", (ctx, body) => {
  const team = core.resolveTeam(ctx.db, body);
  return { members: core.listMembers(ctx.db, ctx.user, team) };
});

// ---------------------------------------------------------------------------
// 3.2 Agent
// ---------------------------------------------------------------------------

write("agent/ensure", (ctx, body) => {
  const team = core.resolveTeam(ctx.db, body);
  const out = core.ensureAgent(ctx.db, ctx.user, team, {
    name: reqString(body, "name"),
    host: reqString(body, "host"),
    description: optString(body, "description"),
  });
  return {
    data: out,
    target: { type: "agent", id: out.agent.id },
    detail: { created: out.created, template_applied: out.template_applied, host: out.agent.host },
    afterCommit: out.created
      ? () => refreshAutoLoadoutIfEnabled(ctx.db, ctx.config, { agentIds: [out.agent.id] })
      : undefined,
  };
});

write("agent/create", (ctx, body) => {
  const team = core.resolveTeam(ctx.db, body);
  const agent = core.createAgent(ctx.db, ctx.user, team, {
    name: reqString(body, "name"),
    host: reqString(body, "host"),
    description: optString(body, "description"),
    is_template: optBoolean(body, "is_template"),
  });
  return { data: { agent }, target: { type: "agent", id: agent.id }, detail: { is_template: agent.is_template } };
});

register("agent/get", (ctx, body) => {
  const agent = agentOf(ctx, body);
  core.requireAgentAccess(ctx.db, ctx.user, agent);
  return { agent };
});

write("agent/update", (ctx, body) => {
  const agent = agentOf(ctx, body);
  const next = core.updateAgent(ctx.db, ctx.user, agent, {
    description: optString(body, "description"),
    host: optString(body, "host"),
    is_template: optBoolean(body, "is_template"),
  });
  return {
    data: { agent: next },
    target: { type: "agent", id: agent.id },
    detail: { host: { from: agent.host, to: next.host }, is_template: { from: agent.is_template, to: next.is_template } },
  };
});

write("agent/archive", (ctx, body) => {
  const agent = agentOf(ctx, body);
  const next = core.archiveAgent(ctx.db, ctx.user, agent);
  return {
    data: { agent: next },
    target: { type: "agent", id: agent.id },
    detail: { status: { from: agent.status, to: next.status } },
  };
});

register("agent/list", (ctx, body) => {
  const team = core.resolveTeam(ctx.db, body);
  const assetId = optString(body, "asset_id");
  if (assetId !== undefined) core.getAsset(ctx.db, ctx.principal, assetId);
  // owner / owner_user_id 二选一；core 只认 owner_user_id
  const hasOwner = body["owner_user_id"] !== undefined || body["owner"] !== undefined;
  const patch: Record<string, unknown> = { ...body };
  if (hasOwner) patch["owner_user_id"] = requireUserRef(ctx, body).id;
  return core.listAgents(ctx.db, ctx.user, team, patch);
});

write("agent/set-default-template", (ctx, body) => {
  const team = core.resolveTeam(ctx.db, body);
  const agent = agentOf(ctx, body);
  const next = core.setDefaultTemplate(ctx.db, ctx.user, team, agent);
  return {
    data: { team: next },
    target: { type: "team", id: team.id },
    detail: { template_agent_id: { from: team.template_agent_id, to: agent.id } },
  };
});

register("agent/get-default-template", (ctx, body) => {
  const team = core.resolveTeam(ctx.db, body);
  return { agent: core.getDefaultTemplate(ctx.db, ctx.user, team) };
});

// ---------------------------------------------------------------------------
// 3.3 资产
// ---------------------------------------------------------------------------

register("asset/create", async (ctx, body) => {
  const team = core.resolveTeam(ctx.db, body);
  const input: core.CreateAssetInput = {
    type: reqString(body, "type") as AssetType,
    deduplicate: optBoolean(body, "deduplicate"),
    name: optString(body, "name"),
    title: reqString(body, "title"),
    content: reqString(body, "content"),
    summary: optString(body, "summary"),
    tags: Array.isArray(body["tags"]) ? (body["tags"] as string[]) : undefined,
    layer: optString(body, "layer") as core.CreateAssetInput["layer"],
    scope: optString(body, "scope"),
    memory_kind: optString(body, "memory_kind") as core.CreateAssetInput["memory_kind"],
    occurred_at: optString(body, "occurred_at"),
    files: optFiles(body),
  };
  // 若启用了服务端向量引擎，在事务外先以短超时（1.2s）机会式算一次查询向量，支撑跨措辞语义查重预警；失败自动退回词面检测
  let queryEmbedding: number[] | undefined;
  if (
    (input.type === "memory" || input.type === "wiki") &&
    ctx.config?.embedding?.provider !== undefined
  ) {
    const quickCfg = { ...ctx.config.embedding, timeoutMs: Math.min(ctx.config.embedding.timeoutMs ?? 2500, 1200) };
    queryEmbedding = await embedQuerySafe(ctx.db, quickCfg, `${input.title}\n${input.summary ?? ""}\n${input.content.slice(0, 1200)}`);
  }

  let afterCommit: (() => void) | undefined;
  const data = core.withTx(ctx.db, () => {
    const out = core.createAsset(ctx.db, ctx.principal, team.id, input);
    // PII / secrets / Prompt Injection 预检 + 语义查重/冲突预警（均仅告警不拦截）
    const pii = core.scanAssetPii({ title: out.asset.title, summary: out.asset.summary, content: out.version.content });
    const guard = core.scanAssetGuard({ title: out.asset.title, summary: out.asset.summary, content: out.version.content });
    const similar =
      !out.reused && (out.asset.type === "memory" || out.asset.type === "wiki")
        ? core.findSimilarAssets(ctx.db, ctx.principal, {
            team_id: team.id,
            exclude_id: out.asset.id,
            title: out.asset.title,
            summary: out.asset.summary,
            content: out.version.content,
            tags: out.asset.tags,
            ...(queryEmbedding ? { query_embedding: queryEmbedding } : {}),
          })
        : [];
    const warnings =
      pii.length > 0 || guard.length > 0 || similar.length > 0
        ? {
            ...(pii.length > 0 ? { pii } : {}),
            ...(guard.length > 0 ? { guard } : {}),
            ...(similar.length > 0 ? { similar } : {}),
          }
        : undefined;
    core.writeAudit(ctx.db, {
      action: "asset/create",
      request_id: ctx.request_id,
      actor_user_id: ctx.user.id,
      actor_agent_id: ctx.principal.agent?.id ?? null,
      target_type: "asset",
      target_id: out.asset.id,
      detail: {
        type: out.asset.type,
        visibility: out.asset.visibility,
        ...(out.asset.scope && out.asset.scope !== "global" ? { scope: out.asset.scope } : {}),
        ...(out.asset.memory_kind ? { memory_kind: out.asset.memory_kind } : {}),
        version: out.version.version,
        ...(out.reused ? { reused: true } : {}),
        ...(pii.length > 0 ? { pii_kinds: pii.map((p) => p.kind) } : {}),
        ...(guard.some((g) => g.category === "prompt_injection") ? { prompt_injection_warn: true } : {}),
        ...(similar.length > 0 ? { similar_count: similar.length } : {}),
      },
    });
    afterCommit = () => {
      schedulePostWriteEmbed(ctx.db, ctx.config, out.asset.id);
      refreshAutoLoadoutIfEnabled(ctx.db, ctx.config, { teamId: team.id, ownerUserId: ctx.user.id });
      publishSwarmEvent(ctx.db, {
        type: "asset.created",
        team_id: team.id,
        scope: out.asset.scope ?? "global",
        asset_id: out.asset.id,
        visibility: out.asset.visibility,
        actor_user_id: ctx.user.id,
        summary: out.asset.title,
      });
    };
    return {
      asset: {
        id: out.asset.id,
        version: out.version.version,
        visibility: out.asset.visibility,
        status: out.asset.status,
        content_hash: out.version.content_hash,
      },
      ...(out.reused ? { reused: true } : {}),
      ...(warnings !== undefined ? { warnings } : {}),
    };
  });
  afterCommit?.();
  return data;
});

register("asset/get", (ctx, body) => {
  const det = core.getAssetDetail(
    ctx.db,
    ctx.principal,
    reqString(body, "asset_id"),
    optNumber(body, "version"),
    optString(body, "path"),
  );
  // 运行面读取：带 agent 身份时记一次 opened，记账失败不影响读取
  if (ctx.principal.agent !== undefined) {
    try {
      core.recordOpened(ctx.db, ctx.principal.agent.id, det.asset.id);
    } catch (err) {
      process.stderr.write(`${JSON.stringify({ level: "warn", action: "asset/get", error: (err as Error).message })}\n`);
    }
  }
  return det;
});

write("asset/update", (ctx, body) => {
  const asset = assetOf(ctx, body);
  const input: UpdateAssetInput = {
    base_version: reqNumber(body, "base_version"),
    content: optString(body, "content"),
    title: optString(body, "title"),
    summary: optString(body, "summary"),
    tags: Array.isArray(body["tags"]) ? (body["tags"] as string[]) : undefined,
    scope: optString(body, "scope"),
    memory_kind: optString(body, "memory_kind") as UpdateAssetInput["memory_kind"],
    occurred_at: optString(body, "occurred_at"),
    files: optFiles(body),
    change_note: optString(body, "change_note"),
  };
  const out = core.updateThroughGate(ctx.db, ctx.principal, asset, input);
  const data = out.applied
    ? out.result
    : { status: "pending_review" as const, review_id: out.review!.id, proposed_version: out.result.version };
  return {
    data,
    target: { type: "asset", id: asset.id },
    detail: {
      version: out.applied ? { to: out.result.version } : { proposed: out.result.version },
      review_id: out.review?.id ?? null,
    },
    afterCommit: out.applied
      ? () => {
          schedulePostWriteEmbed(ctx.db, ctx.config, asset.id);
          refreshAutoLoadoutIfEnabled(ctx.db, ctx.config, { teamId: asset.team_id });
          publishSwarmEvent(ctx.db, {
            type: "asset.updated",
            team_id: asset.team_id,
            scope: input.scope ?? asset.scope ?? "global",
            asset_id: asset.id,
            visibility: asset.visibility,
            actor_user_id: ctx.user.id,
            summary: input.title ?? asset.title,
          });
        }
      : out.review
        ? () => {
            void dispatchWebhook(ctx.config, "review.pending", {
              review_id: out.review!.id,
              kind: out.review!.kind,
              asset_id: asset.id,
              team_id: asset.team_id,
              title: asset.title,
              requester_user_id: ctx.user.id,
            });
          }
        : undefined,
  };
});

/** 版本回滚（deep-memory.md §5 #1）：读历史版本 → 回退现行版本。
 *  H-1 安全修复：必须先通过 requireManage 校验；在 review_mode=all 的团队共享资产上走 updateThroughGate 审批门。 */
write("asset/rollback", (ctx, body) => {
  const asset = assetOf(ctx, body);
  core.requireManage(ctx.db, ctx.principal, asset);
  const targetVersion = reqNumber(body, "version");
  const detail = core.getAssetDetail(ctx.db, ctx.principal, asset.id, targetVersion);
  if (detail.version.state !== "committed") {
    throw core.invalid("invalid argument", [`version ${targetVersion} is not a committed version (state: ${detail.version.state})`]);
  }
  // 回滚带现行版本的文件（不清空 skill 附属文件）
  const files = ctx.db
    .prepare("SELECT path, bytes, sha256, data FROM asset_file WHERE asset_id = ? AND version = ? ORDER BY path")
    .all(asset.id, asset.current_version) as unknown as { path: string; bytes: number; sha256: string; data: Uint8Array }[];
  const filesInput = files.map((f) => ({ path: f.path, bytes: f.bytes, sha256: f.sha256, data: Buffer.from(f.data) }));

  const team = core.getTeamById(ctx.db, asset.team_id);
  if (team?.review_mode === "all" && asset.visibility !== "private") {
    const out = core.updateThroughGate(ctx.db, ctx.principal, asset, {
      base_version: asset.current_version,
      title: detail.version.title,
      summary: detail.version.summary,
      content: detail.version.content,
      tags: asset.tags,
      change_note: `rollback to v${targetVersion}`,
    });
    return {
      data: out.applied
        ? { status: "applied" as const, asset: { id: asset.id, version: out.result.version, visibility: asset.visibility, status: asset.status } }
        : { status: "pending_review" as const, review: out.review },
      target: { type: "asset", id: asset.id },
      detail: { from: asset.current_version, to: targetVersion, applied: out.applied },
    };
  }

  const result = core.withTx(ctx.db, () => {
    const { version } = core.appendVersion(ctx.db, asset, "committed", asset.current_version, ctx.user.id, {
      title: detail.version.title,
      summary: detail.version.summary,
      content: detail.version.content,
      tags: asset.tags,
      layer: asset.layer,
      expires_at: asset.expires_at,
      files: filesInput,
    }, `rollback to v${targetVersion}`);
    core.commitVersion(ctx.db, asset, version.version, {
      title: detail.version.title,
      summary: detail.version.summary,
      tags: asset.tags,
      layer: asset.layer,
      expires_at: asset.expires_at,
    });
    return { changed: true, version: version.version };
  });
  return {
    data: { status: "applied" as const, asset: { id: asset.id, version: result.version, visibility: asset.visibility, status: asset.status } },
    target: { type: "asset", id: asset.id },
    detail: { from: asset.current_version, to: targetVersion, applied: true },
  };
});

register("asset/list", (ctx, body) => {
  const target = optString(body, "check_binding_for");
  const eligible = target === undefined ? null : core.bindingCandidateCheck(ctx.db, ctx.principal, target);
  const page = core.listAssets(ctx.db, ctx.principal, body);
  if (body["status"] === "draft") {
    const byTeam = new Map<string, Set<string>>();
    for (const item of page.items) {
      if (item.type !== "memory" || item.source.origin !== "capture") continue;
      const titles = byTeam.get(item.team_id) ?? core.conflictTitles(ctx.db, ctx.user.id, item.team_id);
      byTeam.set(item.team_id, titles);
      if (titles.has(item.title)) Object.assign(item, { conflict: true });
    }
  }
  if (!eligible) return page;
  return { ...page, items: page.items.map((asset) => ({ ...asset, bindable: eligible(asset) })) };
});

register("asset/search", async (ctx, body) => {
  // M2：调用方没传 query_embedding 且 hub 启用了常驻向量化时，服务端自动补算查询向量（失败优雅降级纯 FTS）
  if (
    body["query_embedding"] === undefined &&
    typeof body["query"] === "string" &&
    body["query"].trim() !== "" &&
    ctx.config?.embedding?.provider !== undefined
  ) {
    const vec = await embedQuerySafe(ctx.db, ctx.config.embedding, body["query"]);
    if (vec !== undefined) {
      return core.searchAssets(ctx.db, ctx.principal, { ...body, query_embedding: vec });
    }
  }
  return core.searchAssets(ctx.db, ctx.principal, body);
});

register("asset/history", (ctx, body) => {
  return { versions: core.getHistory(ctx.db, ctx.principal, reqString(body, "asset_id")) };
});

write("asset/set-visibility", (ctx, body) => {
  const asset = assetOf(ctx, body);
  if (asset.status === "draft" && body["visibility"] !== "private") throw core.invalid("请先在收件箱采纳草稿。");
  const plan = core.planVisibility(ctx.db, ctx.principal, asset, body);
  // PII / secrets 预检 + 语义查重/冲突预警：提升可见性时扫当前正文
  let pii: core.PiiHit[] = [];
  let similar: ReturnType<typeof core.findSimilarAssets> = [];
  if (plan.elevates) {
    try {
      const detail = core.getAssetDetail(ctx.db, ctx.principal, asset.id);
      pii = core.scanAssetPii({ title: detail.asset.title, summary: detail.asset.summary, content: detail.version.content });
      if (detail.asset.type === "memory" || detail.asset.type === "wiki") {
        similar = core.findSimilarAssets(ctx.db, ctx.principal, {
          team_id: detail.asset.team_id,
          exclude_id: detail.asset.id,
          title: detail.asset.title,
          summary: detail.asset.summary,
          content: detail.version.content,
          tags: detail.asset.tags,
        });
      }
    } catch {
      // 预检失败不拦共享（getAssetDetail 在极少数并发下可能拒读）；扫描只是警告
    }
  }
  const out = core.setVisibilityThroughGate(ctx.db, ctx.principal, asset, plan.plan, plan.elevates, optString(body, "note") ?? "");
  const data: Record<string, unknown> = out.applied
    ? { status: "applied" as const }
    : { status: "pending_review" as const, review_id: out.review!.id };
  if (pii.length > 0 || similar.length > 0) {
    data["warnings"] = {
      ...(pii.length > 0 ? { pii } : {}),
      ...(similar.length > 0 ? { similar } : {}),
    };
  }
  return {
    data,
    target: { type: "asset", id: asset.id },
    detail: {
      visibility: { from: asset.visibility, to: plan.plan.visibility },
      acl: plan.plan.acl.length,
      review_id: out.review?.id ?? null,
      ...(pii.length > 0 ? { pii_kinds: pii.map((p) => p.kind) } : {}),
      ...(similar.length > 0 ? { similar_count: similar.length } : {}),
    },
    afterCommit: out.applied
      ? () => {
          refreshAutoLoadoutIfEnabled(ctx.db, ctx.config, { teamId: asset.team_id });
          publishSwarmEvent(ctx.db, {
            type: plan.plan.visibility === "team" ? "asset.shared" : "asset.updated",
            team_id: asset.team_id,
            scope: asset.scope ?? "global",
            asset_id: asset.id,
            visibility: plan.plan.visibility,
            actor_user_id: ctx.user.id,
            summary: asset.title,
          });
        }
      : out.review
        ? () => {
            void dispatchWebhook(ctx.config, "review.pending", {
              review_id: out.review!.id,
              kind: out.review!.kind,
              asset_id: asset.id,
              team_id: asset.team_id,
              title: asset.title,
              requested_visibility: plan.plan.visibility,
              requester_user_id: ctx.user.id,
            });
          }
        : undefined,
  };
});

write("asset/set-status", (ctx, body) => {
  const asset = assetOf(ctx, body);
  const privateTeam = body["private_memory_team_id"];
  if (privateTeam !== undefined && (asset.team_id !== privateTeam || asset.owner_user_id !== ctx.user.id ||
      asset.visibility !== "private" || asset.type !== "memory" || asset.status === "draft")) {
    throw core.notFound("asset not found");
  }
  const action = core.optOneOf(new core.Validator(), body, "action", ["activate", "deprecate", "archive", "restore"] as const);
  if (action === undefined) throw core.invalid("invalid argument", ["action is required"]);
  if ((action === "activate" || action === "restore") && core.captureGroup(ctx.db, asset).some((a) => a.id !== asset.id)) {
    throw core.invalid("存在同名记忆，请在收件箱核对冲突或先归档现有版本。");
  }
  const out = core.setStatusThroughGate(ctx.db, ctx.principal, asset, action, optString(body, "note") ?? "");
  const data = out.applied ? { asset: out.result } : { status: "pending_review" as const, review_id: out.review!.id };
  return {
    data,
    target: { type: "asset", id: asset.id },
    detail: { status: { from: asset.status, to: out.result.status }, review_id: out.review?.id ?? null },
    afterCommit: out.applied
      ? () => {
          if (out.result.status === "active") schedulePostWriteEmbed(ctx.db, ctx.config, asset.id);
          refreshAutoLoadoutIfEnabled(ctx.db, ctx.config, { teamId: asset.team_id });
        }
      : out.review
        ? () => {
            void dispatchWebhook(ctx.config, "review.pending", {
              review_id: out.review!.id,
              kind: out.review!.kind,
              asset_id: asset.id,
              team_id: asset.team_id,
              title: asset.title,
              action,
              requester_user_id: ctx.user.id,
            });
          }
        : undefined,
  };
});

write("asset/purge", (ctx, body) => {
  const asset = assetOf(ctx, body);
  core.purgeAsset(ctx.db, ctx.principal, asset);
  return {
    data: { deleted: true as const },
    target: { type: "asset", id: asset.id },
    detail: { type: asset.type, status: asset.status },
  };
});

write("asset/merge", (ctx, body) => {
  rejectUnknownKeys(body, ["source_asset_id", "target_asset_id", "append_content", "note"]);
  const out = core.mergeAssets(ctx.db, ctx.principal, body);
  return {
    data: out,
    target: { type: "asset", id: out.target.id },
    detail: { source_asset_id: out.source.id, version: out.version, links_migrated: out.links_migrated },
    afterCommit: () => {
      schedulePostWriteEmbed(ctx.db, ctx.config, out.target.id);
      refreshAutoLoadoutIfEnabled(ctx.db, ctx.config, { teamId: out.target.team_id });
    },
  };
});

register("asset/export", (ctx, body) => {
  rejectUnknownKeys(body, ["team_id", "team", "topic", "status", "include_archived", "limit"]);
  return core.exportAssetsMarkdown(ctx.db, ctx.principal, body);
});

// P2：`ck import` 逐个 skill 调一次；unchanged / conflict 也留审计（import_path 是本机路径，不进 detail）
write("asset/import", (ctx, body) => {
  const team = core.resolveTeam(ctx.db, body);
  const host = reqString(body, "host");
  const out = core.importSkill(ctx.db, ctx.principal, team.id, {
    name: reqString(body, "name"),
    title: reqString(body, "title"),
    content: reqString(body, "content"),
    summary: optString(body, "summary"),
    tags: Array.isArray(body["tags"]) ? (body["tags"] as string[]) : undefined,
    files: optFiles(body),
    host,
    import_path: reqString(body, "import_path"),
    on_conflict: optString(body, "on_conflict") as core.ImportSkillInput["on_conflict"],
  });
  return {
    data: out,
    target: { type: "asset", id: out.asset.id },
    detail: { status: out.status, host, version: out.asset.version },
  };
});

write("acl/grant", (ctx, body) => {
  const asset = assetOf(ctx, body);
  const entry = {
    subject_type: reqString(body, "subject_type") as core.AclEntry["subject_type"],
    subject_id: reqString(body, "subject_id"),
    permission: reqString(body, "permission") as core.AclEntry["permission"],
  };
  const acl = core.grantAcl(ctx.db, ctx.principal, asset, entry);
  return {
    data: { acl },
    target: { type: "asset", id: asset.id },
    detail: { subject_type: entry.subject_type, subject_id: entry.subject_id, permission: entry.permission },
  };
});

write("acl/revoke", (ctx, body) => {
  const asset = assetOf(ctx, body);
  const entry = {
    subject_type: reqString(body, "subject_type") as core.AclEntry["subject_type"],
    subject_id: reqString(body, "subject_id"),
  };
  core.revokeAcl(ctx.db, ctx.principal, asset, entry);
  return {
    data: { revoked: true as const },
    target: { type: "asset", id: asset.id },
    detail: { subject_type: entry.subject_type, subject_id: entry.subject_id },
  };
});

register("acl/list", (ctx, body) => {
  return { acl: core.listAcl(ctx.db, ctx.principal, assetOf(ctx, body)) };
});

register("acl/check", (ctx, body) => {
  return core.checkAcl(
    ctx.db,
    ctx.principal,
    reqString(body, "asset_id"),
    optString(body, "agent_id"),
  );
});

// ---------------------------------------------------------------------------
// 3.4 配装
// ---------------------------------------------------------------------------

register("loadout/get", (ctx, body) => {
  const bindings = core.listBindings(ctx.db, ctx.principal, reqString(body, "agent_id"));
  return { bindings, revision: core.bindingRevision(bindings) };
});

write("loadout/set", (ctx, body) => {
  const bindings = core.setBindings(ctx.db, ctx.principal, body);
  return {
    data: { bindings },
    target: { type: "agent", id: reqString(body, "agent_id") },
    detail: { bindings: bindings.map((b) => b.asset_id) },
  };
});

write("loadout/bind", (ctx, body) => {
  const binding = core.bindAsset(ctx.db, ctx.principal, body);
  return {
    data: { binding },
    target: { type: "agent", id: reqString(body, "agent_id") },
    detail: { asset_id: binding.asset_id, priority: binding.priority, injection_mode: binding.injection_mode },
  };
});

write("loadout/unbind", (ctx, body) => {
  const agent_id = reqString(body, "agent_id");
  const asset_id = reqString(body, "asset_id");
  core.unbindAsset(ctx.db, ctx.principal, body);
  return {
    data: { unbound: true as const },
    target: { type: "agent", id: agent_id },
    detail: { asset_id },
  };
});

register("loadout/resolve", (ctx, body) => {
  const res = core.resolveLoadout(ctx.db, ctx.principal, body);
  const aid = typeof body["agent_id"] === "string" ? body["agent_id"] : null;
  if (aid) {
    try {
      core.touchAgentTelemetry(ctx.db, aid, {
        client_version: ctx.client_version,
        last_digest: res.digest,
      });
    } catch {
      // 遥测回写失败不影响配装解析
    }
  }
  return res;
});
register("loadout/preview", (ctx, body) => core.previewLoadout(ctx.db, ctx.principal, body));

// 模板下发是显式动作，留审计（architecture.md §4、D-06）
write("loadout/sync-template", (ctx, body) => {
  const out = core.syncTemplate(ctx.db, ctx.principal, body);
  return {
    data: out,
    target: { type: "agent", id: reqString(body, "agent_id") },
    detail: {
      mode: body["mode"] ?? null,
      applied: out.applied,
      removed: out.removed,
      template_agent_id: out.template_agent_id,
    },
  };
});

// 释放手工绑定槽位交由自动工作记忆引擎动态调度，原子留审计并立刻对该 Agent 重排一次
write("loadout/release-manual", (ctx, body) => {
  rejectUnknownKeys(body, ["agent_id", "include_pinned"]);
  const out = core.releaseManualBindings(ctx.db, ctx.principal, body);
  let autoLoadout: { agents_scanned: number; agents_updated: number; bound: number; unbound: number } | undefined;
  if (ctx.config?.evolution?.autoLoadout === true) {
    autoLoadout = core.autoScheduleLoadouts(ctx.db, {
      autoBudgetChars: ctx.config.evolution.autoBudgetChars,
      autoInjectMax: ctx.config.evolution.autoInjectMax,
      autoCatalogMax: ctx.config.evolution.autoCatalogMax,
      agentIds: [out.agent.id],
    });
  }
  return {
    data: {
      released: out.released,
      kept_pinned: out.kept_pinned,
      ...(autoLoadout ? { auto_loadout: autoLoadout } : {}),
    },
    target: { type: "agent", id: out.agent.id },
    detail: {
      released: out.released,
      kept_pinned: out.kept_pinned,
      include_pinned: body["include_pinned"] === true,
      auto_bound: autoLoadout?.bound ?? 0,
    },
  };
});

// ---------------------------------------------------------------------------
// 3.5 审批、用量
// ---------------------------------------------------------------------------

register("review/list", (ctx, body) => core.listReviews(ctx.db, ctx.principal, body));

register("review/get", (ctx, body) => {
  const det = core.getReview(ctx.db, ctx.principal, reqString(body, "review_id"));
  return {
    current_visibility: det.current_visibility,
    requested_visibility: det.requested_visibility,
    requested_acl: det.requested_acl,
    requested_status: det.requested_status,
    review: {
      id: det.id,
      team_id: det.team_id,
      asset_id: det.asset_id,
      kind: det.kind,
      status: det.status,
      requester_user_id: det.requester_user_id,
      note: det.note,
      reviewer_user_id: det.reviewer_user_id,
      reason: det.reason,
      created_at: det.created_at,
      decided_at: det.decided_at,
    } satisfies Review,
    base: det.current === null ? null : { version: det.current.version, title: det.current.title, content: det.current.content },
    proposed:
      det.proposed === null
        ? null
        : { version: det.proposed.version, title: det.proposed.title, content: det.proposed.content },
    ...(det.is_stale ? { is_stale: true } : {}),
    ...(det.warnings ? { warnings: det.warnings } : {}),
  };
});

write("review/decide", (ctx, body) => {
  const review = core.decideReview(ctx.db, ctx.principal, body);
  return {
    data: { review },
    target: { type: "review", id: review.id },
    detail: { status: review.status, decision: body["decision"] ?? null, asset_id: review.asset_id },
    afterCommit:
      review.status === "approved"
        ? () => {
            if (review.kind === "update" || review.kind === "share") {
              schedulePostWriteEmbed(ctx.db, ctx.config, review.asset_id);
            }
            refreshAutoLoadoutIfEnabled(ctx.db, ctx.config, { teamId: review.team_id });
          }
        : undefined,
  };
});

write("review/batch-decide", (ctx, body) => {
  rejectUnknownKeys(body, ["review_ids", "decision", "reason"]);
  const out = core.batchDecideReviews(ctx.db, ctx.principal, body);
  const approved = out.decided.filter((r) => r.status === "approved");
  const teamIds = [...new Set(approved.map((r) => r.team_id))];
  return {
    data: out,
    target: { type: "review", id: out.decided[0]?.id ?? "batch" },
    detail: {
      decision: body["decision"] ?? null,
      decided: out.decided.length,
      failed: out.failed.length,
      review_ids: out.decided.map((r) => r.id),
    },
    afterCommit:
      approved.length > 0
        ? () => {
            for (const r of approved) {
              if (r.kind === "update" || r.kind === "share") {
                schedulePostWriteEmbed(ctx.db, ctx.config, r.asset_id);
              }
            }
            for (const tid of teamIds) {
              refreshAutoLoadoutIfEnabled(ctx.db, ctx.config, { teamId: tid });
            }
          }
        : undefined,
  };
});

write("review/withdraw", (ctx, body) => {
  const review = core.withdrawReview(ctx.db, ctx.principal, reqString(body, "review_id"));
  return {
    data: { review },
    target: { type: "review", id: review.id },
    detail: { status: review.status, asset_id: review.asset_id },
  };
});

// 用量是记账而不是变更：逐条事件已经落在 usage_daily，不再写审计（data-model §7）
register("usage/report", (ctx, body) => core.reportUsage(ctx.db, ctx.principal, body));

// 只读汇总：TA 看本团队，SA 看全部
register("usage/summary", (ctx, body) => core.usageSummary(ctx.db, ctx.user, body));

// 审计只读：TA 的边界按目标反查团队（audit 表没有 team 列）
register("audit/list", (ctx, body) => core.listAudit(ctx.db, ctx.user, body));

// system/*：仅 SA（判定在 core）。统计与复算只读，不写审计
register("system/stats", (ctx) => core.systemStats(ctx.db, ctx.user));
register("system/integrity", (ctx) => core.checkIntegrity(ctx.db, ctx.user));

// 效用反馈闭环（M4）：记录对可读资产的效用信号，驱动自进化显著性调整
write("asset/feedback", (ctx, body) => {
  rejectUnknownKeys(body, ["asset_id", "outcome", "note"]);
  const asset = assetOf(ctx, body);
  const out = core.recordFeedback(ctx.db, ctx.principal, body);
  return {
    data: out,
    target: { type: "asset", id: asset.id },
    detail: { outcome: out.feedback.outcome, net: out.summary.net },
    afterCommit: () => refreshAutoLoadoutIfEnabled(ctx.db, ctx.config, { teamId: asset.team_id }),
  };
});

// 自进化闭环（v1/v2）：自动采纳带实证的草稿 + 归档陈旧草稿 + 负反馈降权 + 可选自动工作记忆配装。
// SA 手动触发；hub 定时器（config.evolution）走 core 直调，不经过 HTTP。
register("evolution/tick", (ctx, body) => {
  rejectUnknownKeys(body, [
    "adopt_after_hours",
    "archive_after_days",
    "superseded_archive_after_days",
    "auto_loadout",
    "auto_budget_chars",
    "auto_inject_max",
    "auto_catalog_max",
  ]);
  const evo = ctx.config?.evolution;
  const adoptAfterHours = optNumber(body, "adopt_after_hours") ?? evo?.adoptAfterHours ?? 24;
  const archiveAfterDays = optNumber(body, "archive_after_days") ?? evo?.archiveAfterDays ?? 14;
  const supersededArchiveAfterDays = optNumber(body, "superseded_archive_after_days") ?? evo?.supersededArchiveAfterDays ?? 7;
  const autoLoadout = optBoolean(body, "auto_loadout") ?? evo?.autoLoadout;
  const autoBudgetChars = optNumber(body, "auto_budget_chars") ?? evo?.autoBudgetChars;
  const autoInjectMax = optNumber(body, "auto_inject_max") ?? evo?.autoInjectMax;
  const autoCatalogMax = optNumber(body, "auto_catalog_max") ?? evo?.autoCatalogMax;
  return core.evolutionTickAsAdmin(ctx.db, ctx.user, {
    adoptAfterHours,
    archiveAfterDays,
    supersededArchiveAfterDays,
    ...(autoLoadout !== undefined ? { autoLoadout } : {}),
    ...(autoBudgetChars !== undefined ? { autoBudgetChars } : {}),
    ...(autoInjectMax !== undefined ? { autoInjectMax } : {}),
    ...(autoCatalogMax !== undefined ? { autoCatalogMax } : {}),
  });
});

interface ConsolidateJobState {
  running: boolean;
  job_id: string | null;
  phase: string | null;
  started_at: string | null;
  finished_at: string | null;
  result: Awaited<ReturnType<typeof runConsolidation>> | null;
  error: string | null;
}

const consolidateJob: ConsolidateJobState = {
  running: false,
  job_id: null,
  phase: null,
  started_at: null,
  finished_at: null,
  result: null,
  error: null,
};

// 认知睡眠整理（M2/M3）：SA 手动触发向量回填 + 自动归类 + Auto-Reflect 主题心智模型巩固。
// 支持 async:true 立即返回任务句柄并在后台跑完，彻底避免反向代理/网关 100s HTTP 502 超时。
register("evolution/consolidate", async (ctx, body) => {
  core.requireSystemAdmin(ctx.user);
  rejectUnknownKeys(body, ["embed", "auto_tag", "auto_reflect", "refresh_pages", "dream", "distill_skills", "limit", "dry_run", "async"]);
  if (!ctx.config) {
    throw core.invalid("hub config unavailable");
  }
  const limit = optNumber(body, "limit");
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 200)) {
    throw core.invalid("invalid argument", ["limit must be an integer in 1..200"]);
  }
  const dryRun = optBoolean(body, "dry_run");
  const runAsync = optBoolean(body, "async") === true && dryRun !== true;
  const opts = {
    embed: optBoolean(body, "embed"),
    autoTag: optBoolean(body, "auto_tag"),
    autoReflect: optBoolean(body, "auto_reflect"),
    refreshPages: optBoolean(body, "refresh_pages"),
    dream: optBoolean(body, "dream"),
    distillSkills: optBoolean(body, "distill_skills"),
    ...(limit !== undefined ? { limit } : {}),
    dryRun,
  };

  if (runAsync) {
    if (consolidateJob.running) {
      return {
        accepted: true,
        running: true,
        job_id: consolidateJob.job_id ?? undefined,
        started_at: consolidateJob.started_at ?? undefined,
        phase: consolidateJob.phase ?? "starting",
        embedded: 0,
        tagged: [],
        reflected: [],
        links_created: 0,
        pages_refreshed: 0,
        decisions_evolved: 0,
        hypotheses_created: 0,
        skills_distilled: 0,
        errors: [],
      };
    }
    const jobId = `job_${globalThis.crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`;
    const startedAt = core.nowIso();
    consolidateJob.running = true;
    consolidateJob.job_id = jobId;
    consolidateJob.phase = "starting";
    consolidateJob.started_at = startedAt;
    consolidateJob.finished_at = null;
    consolidateJob.result = null;
    consolidateJob.error = null;

    const db = ctx.db;
    const config = ctx.config;
    const actor = ctx.user;
    void (async () => {
      try {
        const res = await runConsolidation(db, config, actor, {
          ...opts,
          onPhase: (phase) => {
            consolidateJob.phase = phase;
          },
        });
        consolidateJob.result = res;
        consolidateJob.phase = "done";
        core.writeAudit(db, {
          action: "evolution/consolidate",
          actor_user_id: actor.id,
          target_type: "system",
          target_id: jobId,
          detail: {
            async: true,
            embedded: res.embedded,
            tagged: res.tagged.length,
            reflected: res.reflected.length,
            links_created: res.links_created,
            pages_refreshed: res.pages_refreshed,
            decisions_evolved: res.decisions_evolved,
            hypotheses_created: res.hypotheses_created,
            skills_distilled: res.skills_distilled,
            errors: res.errors.length,
          },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        consolidateJob.error = message.slice(0, 400);
        consolidateJob.phase = "error";
        try {
          core.writeAudit(db, {
            action: "evolution/consolidate",
            actor_user_id: actor.id,
            target_type: "system",
            target_id: jobId,
            detail: { async: true, ok: false, error: consolidateJob.error },
          });
        } catch {
          // db may be closing during shutdown
        }
      } finally {
        consolidateJob.finished_at = core.nowIso();
        consolidateJob.running = false;
      }
    })();

    return {
      accepted: true,
      running: true,
      job_id: jobId,
      started_at: startedAt,
      phase: "starting",
      embedded: 0,
      tagged: [],
      reflected: [],
      links_created: 0,
      pages_refreshed: 0,
      decisions_evolved: 0,
      hypotheses_created: 0,
      skills_distilled: 0,
      errors: [],
    };
  }

  return await runConsolidation(ctx.db, ctx.config, ctx.user, opts);
});

// SA 控制面：查询后台异步睡眠整理任务进度与最近一次结果（不触发新任务）。
register("evolution/consolidate-status", (ctx, body) => {
  core.requireSystemAdmin(ctx.user);
  rejectUnknownKeys(body, []);
  return {
    running: consolidateJob.running,
    job_id: consolidateJob.job_id,
    phase: consolidateJob.phase,
    started_at: consolidateJob.started_at,
    finished_at: consolidateJob.finished_at,
    result: consolidateJob.result,
    error: consolidateJob.error,
  };
});

// SA 控制面：认知/大模型/向量/自进化状态总览（只读，不含明文密钥）
register("cognitive/status", (ctx, body) => {
  core.requireSystemAdmin(ctx.user);
  rejectUnknownKeys(body, ["team", "team_id"]);
  if (!ctx.config) throw core.invalid("hub config unavailable");
  const hasTeam = body["team"] !== undefined || body["team_id"] !== undefined;
  const teamId = hasTeam ? core.resolveTeam(ctx.db, body).id : undefined;
  const status = buildCognitiveStatus(ctx.db, ctx.config, teamId);
  const scheduler = ctx.getSchedulerStatus?.();
  return scheduler ? { ...status, scheduler } : status;
});

// SA 控制面：热更新运行时配置（持久化到 <dataDir>/cognitive.runtime.json，密钥 0600 落盘）
write("cognitive/config-set", (ctx, body) => {
  core.requireSystemAdmin(ctx.user);
  rejectUnknownKeys(body, ["evolution", "embedding", "cognitive", "webhook"]);
  if (!ctx.config) throw core.invalid("hub config unavailable");
  const out = applyRuntimeConfig(ctx.db, ctx.config, body as Record<string, unknown>);
  return {
    data: {
      saved: out.saved,
      config: out.config,
      ...(out.rebuilt_index ? { rebuilt_index: true } : {}),
      ...(out.backfill_triggered ? { backfill_triggered: true } : {}),
    },
    target: { type: "system", id: "cognitive" },
    detail: out.detail,
    afterCommit: () => ctx.onConfigChanged?.(),
  };
});

// SA 控制面：在线测试 LLM、Embedding 或 Webhook 端点连通性
register("cognitive/test-connection", async (ctx, body) => {
  core.requireSystemAdmin(ctx.user);
  rejectUnknownKeys(body, ["target", "provider", "url", "model", "api_key", "signing_secret", "dims", "timeout_ms"]);
  if (!ctx.config) throw core.invalid("hub config unavailable");
  return await testCognitiveConnection(
    ctx.config,
    body as Parameters<typeof testCognitiveConnection>[1],
  );
});

// SA 控制面：重建 vec0 索引（若维度变更或 force_rebuild=true）并同步执行全量向量回填
register("cognitive/rebuild-embeddings", async (ctx, body) => {
  core.requireSystemAdmin(ctx.user);
  rejectUnknownKeys(body, ["force_rebuild", "limit"]);
  if (!ctx.config?.embedding?.provider) {
    throw core.invalid("embedding provider is not enabled");
  }
  const force = optBoolean(body, "force_rebuild") === true;
  const limit = optNumber(body, "limit") ?? 200;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw core.invalid("invalid argument", ["limit must be an integer in 1..500"]);
  }
  const dims = ctx.config.embedding.dims;
  const curDims = core.getVecDims(ctx.db);
  let rebuilt = false;
  if (force || (curDims !== null && curDims !== dims)) {
    rebuilt = core.rebuildVec0(ctx.db, dims);
  } else {
    core.ensureVec0(ctx.db, dims);
  }
  const out = await backfillEmbeddings(ctx.db, ctx.config.embedding, { limit });
  core.writeAudit(ctx.db, {
    request_id: ctx.request_id,
    actor_user_id: ctx.user.id,
    actor_agent_id: ctx.principal.agent?.id ?? null,
    action: "cognitive/rebuild-embeddings",
    target_type: "system",
    target_id: "embedding",
    detail: { provider: ctx.config.embedding.provider, dims, rebuilt, embedded: out.embedded, errors: out.errors.length },
  });
  return {
    rebuilt,
    dims,
    provider: ctx.config.embedding.provider,
    embedded: out.embedded,
    errors: out.errors,
  };
});

// ---------------------------------------------------------------------------
// 知识图谱关联（link/create, link/delete, link/list）
// ---------------------------------------------------------------------------

register("link/create", (ctx, body) => {
  rejectUnknownKeys(body, ["from_asset_id", "to_asset_id", "relation", "weight", "note"]);
  const out = core.createAssetLink(ctx.db, ctx.principal, body, ctx.request_id);
  publishSwarmEvent(ctx.db, {
    type: "link.created",
    team_id: out.link.team_id,
    asset_id: out.link.from_asset_id,
    actor_user_id: ctx.user.id,
    summary: `${out.link.relation}:${out.link.from_asset_id}->${out.link.to_asset_id}`,
  });
  return out;
});

register("link/delete", (ctx, body) => {
  rejectUnknownKeys(body, ["link_id", "from_asset_id", "to_asset_id", "relation"]);
  return core.deleteAssetLink(ctx.db, ctx.principal, body, ctx.request_id);
});

register("link/list", (ctx, body) => {
  rejectUnknownKeys(body, ["asset_id", "team_id", "team", "relation", "limit"]);
  return core.listAssetLinks(ctx.db, ctx.principal, body);
});

// ---------------------------------------------------------------------------
// AI 综合问答（asset/ask — 支持 low/medium/high 多步反思）与策略化提炼（session/extract）
// ---------------------------------------------------------------------------

register("asset/ask", async (ctx, body) => {
  rejectUnknownKeys(body, ["team_id", "team", "question", "types", "tags", "scope", "memory_kinds", "budget", "limit"]);
  return await askKnowledgeReflect(ctx.db, ctx.principal, ctx.config, body);
});

register("session/extract", async (ctx, body) => {
  rejectUnknownKeys(body, ["team_id", "team", "transcript", "session_id", "host", "scope", "strategy", "save_drafts", "auto_evolve"]);
  const res = await extractMemoriesWithStrategy(ctx.db, ctx.principal, ctx.config, body, {
    allowSave: true,
    requestId: ctx.request_id,
  });
  return {
    mode: res.mode,
    model: res.model,
    strategy: res.strategy,
    candidates: res.candidates,
    created_draft_ids: res.created_draft_ids,
    skipped: res.skipped,
    ...(res.guard_findings.length > 0 ? { guard_findings: res.guard_findings } : {}),
    ...(res.trajectory_id ? { trajectory_id: res.trajectory_id } : {}),
    ...(res.evolved_decision_ids && res.evolved_decision_ids.length > 0 ? { evolved_decision_ids: res.evolved_decision_ids } : {}),
    ...(res.feedback_recorded ? { feedback_recorded: res.feedback_recorded } : {}),
    ...(res.hypotheses_resolved && res.hypotheses_resolved.length > 0 ? { hypotheses_resolved: res.hypotheses_resolved } : {}),
  };
});

// ---------------------------------------------------------------------------
// 认知大脑 v2：实体图谱 / 活页面 / 主动上下文编译 / 技能蒸馏 / 记忆防护 / 可观测性
// ---------------------------------------------------------------------------

register("entity/list", (ctx, body) => {
  rejectUnknownKeys(body, ["team_id", "team", "query", "kind", "scope", "limit"]);
  return core.listEntities(ctx.db, ctx.principal, body);
});

register("entity/get", (ctx, body) => {
  rejectUnknownKeys(body, ["entity_id", "team_id", "team", "canonical", "limit"]);
  return core.getEntityDetail(ctx.db, ctx.principal, body);
});

write("entity/reindex", (ctx, body) => {
  rejectUnknownKeys(body, ["team_id", "team", "limit"]);
  const team = core.resolveTeam(ctx.db, body);
  const out = core.reindexTeamEntities(ctx.db, ctx.principal, body);
  return {
    data: out,
    target: { type: "team", id: team.id },
    detail: { assets_scanned: out.assets_scanned, entities_upserted: out.entities_upserted, mentions_written: out.mentions_written },
  };
});

register("page/list", (ctx, body) => {
  rejectUnknownKeys(body, ["team_id", "team", "scope", "include_content"]);
  return core.listLivingPages(ctx.db, ctx.principal, body);
});

write("page/create", (ctx, body) => {
  rejectUnknownKeys(body, ["team_id", "team", "slug", "title", "scope", "source_query", "instructions"]);
  const out = core.createLivingPage(ctx.db, ctx.principal, body);
  return {
    data: out,
    target: { type: "living_page", id: out.page.id },
    detail: { team: out.page.team_id, slug: out.page.slug, scope: out.page.scope },
  };
});

write("page/update", (ctx, body) => {
  rejectUnknownKeys(body, ["page_id", "title", "source_query", "instructions", "status", "dirty"]);
  const out = core.updateLivingPage(ctx.db, ctx.principal, body);
  return {
    data: out,
    target: { type: "living_page", id: out.page.id },
    detail: { status: out.page.status, dirty: out.page.dirty },
  };
});

write("page/delete", (ctx, body) => {
  rejectUnknownKeys(body, ["page_id"]);
  const pageId = reqString(body, "page_id");
  const out = core.deleteLivingPage(ctx.db, ctx.principal, body);
  return {
    data: out,
    target: { type: "living_page", id: pageId },
    detail: { deleted: true },
  };
});

register("page/refresh", async (ctx, body) => {
  rejectUnknownKeys(body, ["page_id", "team_id", "team", "scope", "force"]);
  const out = await refreshLivingPages(ctx.db, ctx.principal, ctx.config, body);
  if (out.refreshed.length > 0) {
    core.writeAudit(ctx.db, {
      action: "page/refresh",
      request_id: ctx.request_id,
      actor_user_id: ctx.user.id,
      actor_agent_id: ctx.principal.agent?.id ?? null,
      target_type: "living_page",
      target_id: out.refreshed[0]!.id,
      detail: { refreshed: out.refreshed.length, errors: out.errors.length },
    });
  }
  return out;
});

register("page/bootstrap", async (ctx, body) => {
  rejectUnknownKeys(body, ["team_id", "team", "scope", "refresh"]);
  const out = core.withTx(ctx.db, () => {
    const res = core.bootstrapDefaultPages(ctx.db, ctx.principal, body);
    const sample = res.created[0] ?? res.existing[0];
    if (sample) {
      core.writeAudit(ctx.db, {
        action: "page/bootstrap",
        request_id: ctx.request_id,
        actor_user_id: ctx.user.id,
        actor_agent_id: ctx.principal.agent?.id ?? null,
        target_type: "living_page",
        target_id: sample.id,
        detail: { scope: sample.scope, created: res.created.length, existing: res.existing.length },
      });
    }
    return res;
  });
  if (body["refresh"] === true && (out.created.length > 0 || out.existing.length > 0)) {
    const scope = (out.created[0] ?? out.existing[0])!.scope;
    const teamId = (out.created[0] ?? out.existing[0])!.team_id;
    const ref = await refreshLivingPages(ctx.db, ctx.principal, ctx.config, { team_id: teamId, scope, force: true });
    const byId = new Map(ref.refreshed.map((p) => [p.id, p]));
    return {
      created: out.created.map((p) => byId.get(p.id) ?? p),
      existing: out.existing.map((p) => byId.get(p.id) ?? p),
    };
  }
  return out;
});

register("context/compile", async (ctx, body) => {
  rejectUnknownKeys(body, [
    "team_id",
    "team",
    "agent_id",
    "scope",
    "task",
    "budget_chars",
    "max_skills",
    "include_living_pages",
    "include_proactive",
  ]);
  let queryEmbedding: number[] | undefined;
  if (typeof body["task"] === "string" && body["task"].trim() !== "" && ctx.config?.embedding?.provider !== undefined) {
    queryEmbedding = await embedQuerySafe(ctx.db, ctx.config.embedding, body["task"].trim());
  }
  return core.compileContext(ctx.db, ctx.principal, body, { queryEmbedding });
});

register("evolution/distill-skills", async (ctx, body) => {
  rejectUnknownKeys(body, ["team_id", "team", "scope", "min_experiences", "save_drafts", "dry_run"]);
  return await distillSkillsFromExperiences(ctx.db, ctx.principal, ctx.config, body, ctx.request_id);
});

register("guard/scan", (_ctx, body) => {
  rejectUnknownKeys(body, ["title", "summary", "content"]);
  const content = reqString(body, "content");
  const title = optString(body, "title");
  const summary = optString(body, "summary");
  const findings = core.scanAssetGuard({ title, summary, content });
  const redacted_preview = core.redactSecrets(content).slice(0, 2000);
  return { safe: findings.length === 0, findings, redacted_preview };
});

register("cognitive/llm-logs", (ctx, body) => {
  core.requireSystemAdmin(ctx.user);
  rejectUnknownKeys(body, ["limit", "operation", "only_errors"]);
  return core.listLlmLogs(ctx.db, body);
});

register("cognitive/trends", (ctx, body) => {
  rejectUnknownKeys(body, ["team_id", "team", "days", "scope"]);
  return core.cognitiveTrends(ctx.db, ctx.principal, body);
});

register("cognitive/test-extract", async (ctx, body) => {
  rejectUnknownKeys(body, ["team_id", "team", "transcript", "strategy", "scope"]);
  const res = await extractMemoriesWithStrategy(ctx.db, ctx.principal, ctx.config, body, {
    allowSave: false,
    requestId: ctx.request_id,
  });
  return {
    mode: res.mode,
    model: res.model,
    strategy: res.strategy,
    candidates: res.candidates,
    entities: res.entities,
    guard_findings: res.guard_findings,
  };
});

// ---------------------------------------------------------------------------
// 自主思考大脑 v3.0：轨迹沉淀 / 抽象决策模型 / 后台盲区假设推演 / 集群状态
// ---------------------------------------------------------------------------

write("trajectory/record", (ctx, body) => {
  rejectUnknownKeys(body, [
    "team_id",
    "team",
    "scope",
    "goal",
    "approach",
    "preconditions",
    "outcome",
    "lessons",
    "constraints",
    "tags",
    "related_asset_ids",
    "visibility",
  ]);
  const out = core.recordTrajectory(ctx.db, ctx.principal, body);
  return {
    data: out,
    target: { type: "trajectory", id: out.trajectory.id },
    detail: { team: out.trajectory.team_id, scope: out.trajectory.scope, outcome: out.trajectory.outcome, visibility: out.trajectory.visibility },
    afterCommit: () => {
      publishSwarmEvent(ctx.db, {
        type: "trajectory.recorded",
        team_id: out.trajectory.team_id,
        scope: out.trajectory.scope,
        visibility: out.trajectory.visibility,
        actor_user_id: ctx.user.id,
        summary: out.trajectory.goal.slice(0, 100),
      });
    },
  };
});

register("trajectory/list", (ctx, body) => {
  rejectUnknownKeys(body, ["team_id", "team", "scope", "outcome", "limit"]);
  return core.listTrajectories(ctx.db, ctx.principal, body);
});

register("decision/list", (ctx, body) => {
  rejectUnknownKeys(body, ["team_id", "team", "scope", "status", "limit"]);
  return core.listDecisionModels(ctx.db, ctx.principal, body);
});

write("decision/upsert", (ctx, body) => {
  rejectUnknownKeys(body, [
    "team_id",
    "team",
    "scope",
    "slug",
    "title",
    "domain_tags",
    "preconditions",
    "strategies",
    "anti_patterns",
    "confidence",
    "visibility",
    "status",
  ]);
  const out = core.upsertDecisionModel(ctx.db, ctx.principal, body);
  return {
    data: out,
    target: { type: "decision_model", id: out.decision.id },
    detail: { slug: out.decision.slug, scope: out.decision.scope, visibility: out.decision.visibility, created: out.created },
    afterCommit: () => {
      publishSwarmEvent(ctx.db, {
        type: "decision.evolved",
        team_id: out.decision.team_id,
        scope: out.decision.scope,
        decision_id: out.decision.id,
        visibility: out.decision.visibility,
        actor_user_id: ctx.user.id,
        summary: out.decision.title,
      });
    },
  };
});

register("hypothesis/list", (ctx, body) => {
  rejectUnknownKeys(body, ["team_id", "team", "scope", "status", "limit"]);
  return core.listHypotheses(ctx.db, ctx.principal, body);
});

write("hypothesis/claim", (ctx, body) => {
  rejectUnknownKeys(body, ["team_id", "team", "scope", "hypothesis_id", "lease_minutes"]);
  const out = core.claimHypothesis(ctx.db, ctx.principal, body);
  return {
    data: out,
    target: { type: "hypothesis", id: out.hypothesis?.id ?? "none" },
    detail: { claimed: out.claimed, lease_expires_at: out.hypothesis?.claim_expires_at ?? null },
  };
});

write("hypothesis/resolve", (ctx, body) => {
  rejectUnknownKeys(body, ["hypothesis_id", "status", "note", "promote_memory"]);
  const out = core.resolveHypothesis(ctx.db, ctx.principal, body);
  return {
    data: out,
    target: { type: "hypothesis", id: out.hypothesis.id },
    detail: { status: out.hypothesis.status, promoted_asset_id: out.promoted_asset_id ?? null },
    afterCommit: () => {
      publishSwarmEvent(ctx.db, {
        type: "hypothesis.resolved",
        team_id: out.hypothesis.team_id,
        scope: out.hypothesis.scope,
        hypothesis_id: out.hypothesis.id,
        visibility: out.hypothesis.visibility,
        actor_user_id: ctx.user.id,
        summary: `${out.hypothesis.status}: ${out.hypothesis.title}`,
      });
    },
  };
});

register("brain/dream", async (ctx, body) => {
  rejectUnknownKeys(body, ["team_id", "team", "scope", "personal", "dry_run"]);
  return await runDreamCycle(ctx.db, ctx.principal, ctx.config, body, ctx.request_id);
});

register("cluster/status", (ctx) => {
  core.requireSystemAdmin(ctx.user);
  return buildClusterStatus({
    storage: ctx.config?.cluster?.storage ?? "sqlite",
    bus: getClusterBus(),
    sseLocalSubscribers: activeSseSubscribers(),
  });
});

// VACUUM 不能在事务里跑，所以不经 write()：先出备份，再单独记一条审计。
// 落点固定在 <dataDir>/backups/，请求体里不收路径。
register("system/backup", (ctx) => {
  const dir = join(ctx.data_dir, "backups");
  const backup = core.createBackup(ctx.db, ctx.user, dir);
  const keep = ctx.config?.backup?.keep;
  const pruned = keep !== undefined ? core.pruneBackups(dir, keep) : [];
  core.writeAudit(ctx.db, {
    action: "system/backup",
    request_id: ctx.request_id,
    actor_user_id: ctx.user.id,
    actor_agent_id: ctx.principal.agent?.id ?? null,
    target_type: null,
    target_id: null,
    detail: { name: backup.file, size: backup.bytes, ...(pruned.length > 0 ? { pruned: pruned.length } : {}) },
  });
  return { backup };
});

// VACUUM 不能在事务内执行，因此独立注册并单独记审计。
register("system/compact", (ctx) => {
  const report = core.compactDatabase(ctx.db, ctx.user);
  core.writeAudit(ctx.db, {
    action: "system/compact",
    request_id: ctx.request_id,
    actor_user_id: ctx.user.id,
    actor_agent_id: ctx.principal.agent?.id ?? null,
    target_type: "system",
    target_id: "database",
    detail: {
      size_before: report.before_bytes,
      size_after: report.after_bytes,
      reclaimed: report.reclaimed_bytes,
      orphan_chunks: report.orphan_chunks_removed,
      rejected_versions: report.rejected_versions_removed,
    },
  });
  return report;
});

// ---------------------------------------------------------------------------
// P3：向量检索（O-9，通道 A 外置 worker——模型在宿主侧调，hub 只存结果）
// ---------------------------------------------------------------------------

write("embedding/put", (ctx, body) => {
  const asset = assetOf(ctx, body);
  core.requireManage(ctx.db, ctx.principal, asset);
  const rawVectors = body["vectors"];
  if (
    !Array.isArray(rawVectors) ||
    rawVectors.length === 0 ||
    !rawVectors.every((vec) => Array.isArray(vec) && vec.every((x) => typeof x === "number" && Number.isFinite(x)))
  ) {
    throw core.invalid("invalid argument", ["vectors must be a non-empty array of finite-number arrays"]);
  }
  const version = optNumber(body, "version");
  const written = core.putEmbeddings(ctx.db, {
    asset_id: asset.id,
    ...(version !== undefined ? { version } : { version: asset.current_version }),
    model: reqString(body, "model"),
    vectors: rawVectors as number[][],
  });
  return {
    data: { written },
    target: { type: "asset", id: asset.id },
    detail: { model: reqString(body, "model"), vectors: written, version: version ?? asset.current_version },
  };
});

register("embedding/pending", (ctx, body) => core.pendingEmbeddings(ctx.db, ctx.principal, body));

// ---------------------------------------------------------------------------
// P3：自动沉淀（O-7，通道 A' 客户端抽取——候选直落私有草稿）+ 草稿采纳
// ---------------------------------------------------------------------------

write("session/report", (ctx, body) => {
  const team = core.resolveTeam(ctx.db, body);
  const candidates = body["candidates"];
  if (!Array.isArray(candidates) || candidates.length === 0) {
    throw core.invalid("invalid argument", ["candidates must be a non-empty array"]);
  }
  if (candidates.length > 5) {
    throw core.invalid("invalid argument", ["at most 5 candidates per report"]);
  }
  const sessionId = optString(body, "session_id")?.trim() || undefined;
  const assets = candidates.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw core.invalid("invalid candidate");
    const input = raw as Record<string, unknown>;
    return core.captureCandidate(ctx.db, ctx.principal, team.id, {
      type: reqString(input, "type") as AssetType,
      title: reqString(input, "title"),
      content: reqString(input, "content"),
      name: optString(input, "name"),
      summary: optString(input, "summary"),
      tags: input["tags"] as string[] | undefined,
      layer: optString(input, "layer") as core.CreateAssetInput["layer"],
    }, sessionId);
  });
  // 整批写入后再判定冲突，保证同批的前一条也带标志。
  const conflicts = core.conflictTitles(ctx.db, ctx.user.id, team.id);
  const drafts = assets.map((asset, i) => {
    const { id, title, visibility, status, source } = asset;
    const pii = core.scanAssetPii({ title, summary: asset.summary, content: candidates[i].content });
    return {
      id, title, visibility, status,
      ...(source.session_ids ? { proof_count: source.session_ids.length, session_ids: source.session_ids } : {}),
      ...(asset.type === "memory" && status !== "archived" && conflicts.has(title) ? { conflict: true } : {}),
      ...(pii.length > 0 ? { warnings: { pii } } : {}),
    };
  });
  const allKinds = [...new Set(drafts.flatMap((d) => (d.warnings?.pii ?? []).map((p) => p.kind)))];
  return {
    data: { drafts },
    target: { type: "asset", id: drafts[0]!.id },
    detail: {
      team: team.id,
      count: drafts.length,
      asset_ids: drafts.map((d) => d.id),
      ...(allKinds.length > 0 ? { pii_kinds: allKinds } : {}),
    },
  };
});

register("inbox/compare", (ctx, body) => core.compareDraft(ctx.db, ctx.principal, reqString(body, "asset_id")));

write("inbox/adopt", (ctx, body) => {
  const out = core.adoptDraft(ctx.db, ctx.principal, body);
  return {
    data: {
      asset_id: out.asset.id,
      status: out.asset.status,
      visibility: out.asset.visibility,
      review_id: out.review?.id ?? null,
    },
    target: { type: "asset", id: out.asset.id },
    detail: { status: { to: out.asset.status }, visibility: out.asset.visibility, review_id: out.review?.id ?? null, archived: out.archived },
    afterCommit: () => {
      schedulePostWriteEmbed(ctx.db, ctx.config, out.asset.id);
      refreshAutoLoadoutIfEnabled(ctx.db, ctx.config, { teamId: out.asset.team_id, ownerUserId: out.asset.owner_user_id });
      if (out.review) {
        void dispatchWebhook(ctx.config, "review.pending", {
          review_id: out.review.id,
          kind: out.review.kind,
          asset_id: out.asset.id,
          team_id: out.asset.team_id,
          title: out.asset.title,
          requester_user_id: ctx.user.id,
        });
      }
    },
  };
});

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

/**
 * user-key 系列动作的目标：不给 user_id / user 就是本人。
 * 给了一个就按它解析（SA 可代管；本人以外由 core 的 assertSelfOrAdmin 拦）。
 */
function selfOrResolved(ctx: ActionContext, body: Record<string, unknown>): User {
  if (body["user_id"] === undefined && body["user"] === undefined) return ctx.user;
  return core.resolveUserRef(ctx.db, body);
}

function requireUserRef(ctx: ActionContext, body: Record<string, unknown>): User {
  if (body["user_id"] === undefined && body["user"] === undefined) {
    throw core.invalid("invalid argument", ["user_id or user is required"]);
  }
  return core.resolveUserRef(ctx.db, body);
}

function reqNumber(body: Record<string, unknown>, field: string): number {
  const n = optNumber(body, field);
  if (n === undefined) throw core.invalid("invalid argument", [`${field} is required`]);
  return n;
}
