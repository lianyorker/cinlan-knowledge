import type { LivingPage } from "@cinlan/knowledge-sdk";
import type { Db } from "./db.js";
import { canRead } from "./access.js";
import type { Principal } from "./access.js";
import { findAssetRow, readVersionRow, toAsset } from "./asset.js";
import { alreadyExists, invalid, notFound } from "./errors.js";
import { isSlug, newId, nowIso } from "./ids.js";
import { requireTeamRole, resolveTeam } from "./meta.js";
import { optBool, optOneOf, optString, reqString, Validator } from "./validate.js";

/**
 * 常驻源查询活页面（Living Pages）：
 * - 每个活页面绑定一条 `source_query` + `scope` + `instructions`，底层对应一条可读 `wiki` 资产；
 * - 写入新记忆时自动将同团队同作用域（及 global）活页标为 `dirty = 1`；
 * - 读取 0ms 直取，刷新异步执行且单页失败记录 `consecutive_failures` 绝不拖垮整个库；
 * - `based_on` 证据链按调用者权限二次过滤，防止泄露任何私有资产引用。
 */

interface PageRow {
  id: string;
  team_id: string;
  slug: string;
  title: string;
  scope: string;
  source_query: string;
  instructions: string;
  asset_id: string | null;
  status: string;
  dirty: number;
  last_error: string | null;
  consecutive_failures: number;
  based_on: string;
  refreshed_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export const SCOPE_RE = /^[a-z0-9][a-z0-9:._/-]{0,79}$/;

export function normalizeScope(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "") return "global";
  const s = raw.trim().toLowerCase();
  if (!SCOPE_RE.test(s)) {
    throw invalid("invalid argument", ["scope must match /^[a-z0-9][a-z0-9:._/-]{0,79}$/"]);
  }
  return s;
}

export const DEFAULT_LIVING_PAGE_TEMPLATES = [
  {
    slug: "component-map",
    title: "Component Map · 系统组件与模块地图",
    source_query: "architecture module service entry point 架构 模块 服务 入口 端口",
    instructions:
      "总结本作用域内各核心模块、服务职责、数据流与运行入口；仅列出有明确证据支撑的事实，附带来源编号。",
  },
  {
    slug: "conventions",
    title: "Conventions & Guardrails · 工程规范与避坑红线",
    source_query: "rule convention guardrail directive 规矩 红线 禁止 约定 规范",
    instructions:
      "提炼必须遵守的编码约定、部署纪律、安全红线与常见踩坑清单，按高危优先排列。",
  },
  {
    slug: "key-decisions",
    title: "Key Decisions & Rationale · 关键架构决策",
    source_query: "decision rationale design trade-off 决策 选型 定案 根因 演进",
    instructions:
      "归纳关键技术选型、架构取舍理由与替代历史（若有 supersedes 关系需以新版为准）。",
  },
  {
    slug: "initiatives",
    title: "Initiatives & Runbooks · 近期演进与运维手册",
    source_query: "release deploy sop runbook migration 发版 部署 运维 迭代 手册",
    instructions:
      "整理近期重要发布里程碑、标准运维步骤与待推进事项，保持简明可执行。",
  },
] as const;

function toLivingPage(db: Db, principal: Principal, row: PageRow, includeContent = false): LivingPage {
  let basedOn: { asset_id: string; title: string; version: number }[] = [];
  try {
    const raw = JSON.parse(row.based_on) as { asset_id: string; title: string; version: number }[];
    if (Array.isArray(raw)) {
      basedOn = raw.filter((item) => {
        if (!item?.asset_id) return false;
        const aRow = findAssetRow(db, item.asset_id);
        return aRow ? canRead(db, principal, toAsset(aRow)) : false;
      });
    }
  } catch {
    basedOn = [];
  }

  let content: string | undefined;
  if (includeContent && row.asset_id) {
    const aRow = findAssetRow(db, row.asset_id);
    if (aRow) {
      const asset = toAsset(aRow);
      if (canRead(db, principal, asset)) {
        const vRow = readVersionRow(db, asset.id, asset.current_version);
        content = vRow?.content ?? "";
      }
    }
  }

  return {
    id: row.id,
    team_id: row.team_id,
    slug: row.slug,
    title: row.title,
    scope: row.scope,
    source_query: row.source_query,
    instructions: row.instructions,
    asset_id: row.asset_id,
    status: row.status === "paused" ? "paused" : "active",
    dirty: row.dirty !== 0,
    last_error: row.last_error,
    consecutive_failures: row.consecutive_failures,
    based_on: basedOn,
    refreshed_at: row.refreshed_at,
    created_by: row.created_by,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(includeContent ? { content: content ?? "" } : {}),
  };
}

export function markPagesDirty(db: Db, teamId: string, scope = "global"): number {
  const now = nowIso();
  const res = db
    .prepare(
      `UPDATE living_page
          SET dirty = 1, updated_at = ?
        WHERE team_id = ? AND status = 'active' AND (scope = ? OR scope = 'global')`,
    )
    .run(now, teamId, scope);
  return Number(res.changes);
}

export function listLivingPages(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): { pages: LivingPage[] } {
  const v = new Validator();
  const scope = optString(v, body, "scope", 80)?.toLowerCase();
  const includeContent = optBool(v, body, "include_content") ?? false;
  v.done();

  const team = resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
  requireTeamRole(db, team.id, principal.user.id, "member");

  const rows = (
    scope
      ? db
          .prepare("SELECT * FROM living_page WHERE team_id = ? AND scope = ? ORDER BY slug ASC")
          .all(team.id, scope)
      : db
          .prepare("SELECT * FROM living_page WHERE team_id = ? ORDER BY scope ASC, slug ASC")
          .all(team.id)
  ) as unknown as PageRow[];

  return { pages: rows.map((r) => toLivingPage(db, principal, r, includeContent)) };
}

export function getLivingPageRow(db: Db, pageId: string): PageRow | null {
  const row = db.prepare("SELECT * FROM living_page WHERE id = ?").get(pageId) as unknown as PageRow | undefined;
  return row ?? null;
}

export function createLivingPage(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): { page: LivingPage } {
  const v = new Validator();
  const slug = reqString(v, body, "slug", 64);
  if (slug && !isSlug(slug)) v.issue("slug must be a valid lowercase slug");
  const title = reqString(v, body, "title", 120);
  const source_query = reqString(v, body, "source_query", 240);
  const instructions = optString(v, body, "instructions", 1200) ?? "";
  v.done();

  const scope = normalizeScope(body["scope"]);
  const team = resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
  requireTeamRole(db, team.id, principal.user.id, "admin");

  const id = newId("pag");
  const now = nowIso();
  try {
    db.prepare(
      `INSERT INTO living_page (id, team_id, slug, title, scope, source_query, instructions, status, dirty,
                                consecutive_failures, based_on, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 1, 0, '[]', ?, ?, ?)`,
    ).run(id, team.id, slug, title, scope, source_query, instructions, principal.user.id, now, now);
  } catch (err) {
    if (String((err as Error).message).includes("UNIQUE")) {
      throw alreadyExists(`living page "${slug}" already exists in scope "${scope}"`);
    }
    throw err;
  }

  const row = getLivingPageRow(db, id)!;
  return { page: toLivingPage(db, principal, row, true) };
}

export function updateLivingPage(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): { page: LivingPage } {
  const v = new Validator();
  const pageId = reqString(v, body, "page_id", 64);
  const title = optString(v, body, "title", 120);
  const sourceQuery = optString(v, body, "source_query", 240);
  const instructions = optString(v, body, "instructions", 1200);
  const status = optOneOf(v, body, "status", ["active", "paused"] as const);
  const dirty = optBool(v, body, "dirty");
  v.done();

  const row = getLivingPageRow(db, pageId);
  if (!row) throw notFound("living page not found");
  requireTeamRole(db, row.team_id, principal.user.id, "admin");

  const now = nowIso();
  const nextDirty = dirty !== undefined ? (dirty ? 1 : 0) : sourceQuery !== undefined || instructions !== undefined ? 1 : row.dirty;
  db.prepare(
    `UPDATE living_page
        SET title = ?, source_query = ?, instructions = ?, status = ?, dirty = ?,
            consecutive_failures = CASE WHEN ? = 'active' THEN 0 ELSE consecutive_failures END,
            updated_at = ?
      WHERE id = ?`,
  ).run(
    title ?? row.title,
    sourceQuery ?? row.source_query,
    instructions ?? row.instructions,
    status ?? row.status,
    nextDirty,
    status ?? row.status,
    now,
    row.id,
  );

  return { page: toLivingPage(db, principal, getLivingPageRow(db, row.id)!, true) };
}

export function deleteLivingPage(db: Db, principal: Principal, body: Record<string, unknown>): { deleted: true } {
  const v = new Validator();
  const pageId = reqString(v, body, "page_id", 64);
  v.done();

  const row = getLivingPageRow(db, pageId);
  if (!row) throw notFound("living page not found");
  requireTeamRole(db, row.team_id, principal.user.id, "admin");

  db.prepare("DELETE FROM living_page WHERE id = ?").run(row.id);
  return { deleted: true };
}

export function bootstrapDefaultPages(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): { created: LivingPage[]; existing: LivingPage[] } {
  const team = resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
  requireTeamRole(db, team.id, principal.user.id, "admin");
  const scope = normalizeScope(body["scope"]);

  const created: LivingPage[] = [];
  const existing: LivingPage[] = [];
  const now = nowIso();

  for (const tpl of DEFAULT_LIVING_PAGE_TEMPLATES) {
    const found = db
      .prepare("SELECT * FROM living_page WHERE team_id = ? AND scope = ? AND slug = ?")
      .get(team.id, scope, tpl.slug) as unknown as PageRow | undefined;
    if (found) {
      existing.push(toLivingPage(db, principal, found, true));
      continue;
    }
    const id = newId("pag");
    const titlePrefix = scope === "global" ? "" : `[${scope.replace(/^project:/, "")}] `;
    db.prepare(
      `INSERT INTO living_page (id, team_id, slug, title, scope, source_query, instructions, status, dirty,
                                consecutive_failures, based_on, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 1, 0, '[]', ?, ?, ?)`,
    ).run(
      id,
      team.id,
      tpl.slug,
      `${titlePrefix}${tpl.title}`.slice(0, 120),
      scope,
      tpl.source_query,
      tpl.instructions,
      principal.user.id,
      now,
      now,
    );
    created.push(toLivingPage(db, principal, getLivingPageRow(db, id)!, true));
  }

  return { created, existing };
}

export function recordPageRefreshSuccess(
  db: Db,
  principal: Principal,
  pageId: string,
  assetId: string,
  basedOn: { asset_id: string; title: string; version: number }[],
): LivingPage {
  const now = nowIso();
  db.prepare(
    `UPDATE living_page
        SET asset_id = ?, dirty = 0, last_error = NULL, consecutive_failures = 0,
            based_on = ?, refreshed_at = ?, updated_at = ?
      WHERE id = ?`,
  ).run(assetId, JSON.stringify(basedOn), now, now, pageId);
  return toLivingPage(db, principal, getLivingPageRow(db, pageId)!, true);
}

export function recordPageRefreshFailure(db: Db, pageId: string, errorMessage: string): void {
  const now = nowIso();
  db.prepare(
    `UPDATE living_page
        SET last_error = ?, consecutive_failures = consecutive_failures + 1, updated_at = ?
      WHERE id = ?`,
  ).run(errorMessage.slice(0, 300), now, pageId);
}

export function hydrateLivingPage(db: Db, principal: Principal, row: PageRow, includeContent = true): LivingPage {
  return toLivingPage(db, principal, row, includeContent);
}
