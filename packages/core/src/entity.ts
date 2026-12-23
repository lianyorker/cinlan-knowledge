import type { AssetType, Entity, EntityDetail, EntityKind, MemoryKind, Visibility } from "@cinlan/knowledge-sdk";
import type { Db } from "./db.js";
import { accessibleParams, ACCESSIBLE_SQL, NOT_EXPIRED_SQL } from "./access.js";
import type { Principal } from "./access.js";
import { invalid, notFound } from "./errors.js";
import { newId, nowIso } from "./ids.js";
import { requireTeamRole, resolveTeam } from "./meta.js";
import { optInt, optOneOf, optString, Validator } from "./validate.js";

/**
 * 轻量高信噪比实体图谱（Entity Graph）：
 * - 零 LLM 确定性抽取核心技术实体（服务/仓库/工具/宿主/文件路径/标签/领域实体），单资产上限 16 个，杜绝边爆炸；
 * - 全部读取与 2-hop 图谱扩散严格内嵌 `ACCESSIBLE_SQL`，确保任何成员无法借实体列表或图谱扩散探测他人私有记忆！
 */

const MAX_ENTITIES_PER_ASSET = 16;
const ENTITY_KINDS: readonly EntityKind[] = ["service", "repo", "tool", "person", "host", "concept", "file", "tag"];

const STOP_ENTITIES = new Set([
  "the", "and", "for", "with", "from", "this", "that", "have", "will", "true", "false", "null", "none",
  "http", "https", "json", "yaml", "text", "string", "number", "boolean", "object", "array", "const",
  "function", "return", "export", "import", "async", "await", "default", "index", "readme", "example",
  "todo", "note", "info", "warn", "error", "data", "type", "name", "title", "value", "item", "items",
  "list", "create", "update", "delete", "status", "version", "config", "default", "global", "local",
  "记忆", "知识", "系统", "问题", "方案", "配置", "测试", "验证", "实证", "文件", "目录", "内容", "使用",
]);

const KNOWN_HOSTS = new Set([
  "claude-code", "windsurf", "codex", "gemini-cli", "opencode", "hermes", "cinlan-harness", "dsh",
]);

const KNOWN_TOOLS = new Set([
  "sqlite", "sqlite-vec", "fts5", "postgres", "pgvector", "redis", "docker", "systemd", "nginx",
  "cloudflare", "pnpm", "vite", "react", "tdesign", "three.js", "typescript", "node", "mcp", "ssh",
  "git", "github", "firewalld", "ipset", "webhook", "openrouter", "openai", "anthropic",
]);

export interface ExtractedEntity {
  canonical: string;
  kind: EntityKind;
  weight: number;
}

function classifyEntity(canonical: string, fromTag: boolean): EntityKind {
  if (fromTag) return KNOWN_HOSTS.has(canonical) ? "host" : KNOWN_TOOLS.has(canonical) ? "tool" : "tag";
  if (KNOWN_HOSTS.has(canonical)) return "host";
  if (KNOWN_TOOLS.has(canonical)) return "tool";
  if (/^[a-z0-9_.-]+\/[a-z0-9_.-]+/.test(canonical) || /\.(?:ts|tsx|js|mjs|cjs|py|go|rs|sql|json|yaml|yml|md|sh)$/.test(canonical)) {
    return "file";
  }
  if (/^project:/.test(canonical)) return "repo";
  if (/^[a-z0-9]+-[a-z0-9-]+$/.test(canonical)) return "service";
  return "concept";
}

function normalizeCanonical(raw: string): string {
  return raw
    .trim()
    .replace(/^[`"'([{<【《「]+|[`"'.)\]}>】》」:,;]+$/g, "")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/** 确定性中英双语技术实体抽取器（零 LLM，单资产最多 16 个高信噪比实体）。 */
export function extractEntities(input: {
  title: string;
  summary?: string;
  tags?: string[];
  scope?: string;
  content: string;
}): ExtractedEntity[] {
  const scores = new Map<string, { kind: EntityKind; weight: number }>();
  const bump = (raw: string, weight: number, fromTag = false, forcedKind?: EntityKind): void => {
    const canonical = normalizeCanonical(raw);
    if (canonical.length < 2 || canonical.length > 64) return;
    if (STOP_ENTITIES.has(canonical)) return;
    if (/^\d+$/.test(canonical)) return; // 纯数字不作实体，防止无意义噪声
    const kind = forcedKind ?? classifyEntity(canonical, fromTag);
    const prev = scores.get(canonical);
    if (!prev) {
      scores.set(canonical, { kind, weight });
    } else {
      scores.set(canonical, {
        kind: prev.kind === "tag" && kind !== "tag" ? kind : prev.kind,
        weight: Math.min(5, prev.weight + weight),
      });
    }
  };

  // 1) 项目作用域实体
  if (input.scope && input.scope !== "global") {
    const repo = input.scope.replace(/^project:/i, "");
    if (repo) bump(repo, 2.4, false, "repo");
  }

  // 2) 显式标签（高置信度）
  for (const tag of input.tags ?? []) {
    bump(tag, 2.0, true);
  }

  const headText = `${input.title}\n${input.summary ?? ""}`;
  const bodySlice = input.content.slice(0, 8000);

  // 3) 带连字符/斜杠/点号的技术服务、仓库、工具与文件名（如 cinlan-knowledge, sqlite-vec, package.json, /api/v1/asset）
  const techRe = /\b(?:@?[a-zA-Z][a-zA-Z0-9_-]{1,30}(?:\/[a-zA-Z0-9_.-]{1,30})+|[a-zA-Z][a-zA-Z0-9]*-[a-zA-Z0-9-]{2,36}|[a-zA-Z][a-zA-Z0-9_]{1,28}\.(?:ts|tsx|js|mjs|py|go|sql|json|yaml|yml|md|sh))\b/g;
  for (const m of headText.matchAll(techRe)) bump(m[0]!, 1.8);
  for (const m of bodySlice.matchAll(techRe)) bump(m[0]!, 0.7);

  // 4) 已知核心技术工具与宿主词（即使无连字符，如 sqlite, docker, nginx, webhook, mcp）
  const wordRe = /\b[a-zA-Z][a-zA-Z0-9_.-]{2,28}\b/g;
  for (const m of headText.matchAll(wordRe)) {
    const low = m[0]!.toLowerCase();
    if (KNOWN_TOOLS.has(low) || KNOWN_HOSTS.has(low)) bump(low, 1.6);
  }
  for (const m of bodySlice.matchAll(wordRe)) {
    const low = m[0]!.toLowerCase();
    if (KNOWN_TOOLS.has(low) || KNOWN_HOSTS.has(low)) bump(low, 0.5);
  }

  // 4b) PascalCase / 驼峰类与服务专名（如 AuthService, EdgeGateway, CinlanBrainClient）
  const pascalRe = /\b[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]{1,32}\b/g;
  for (const m of headText.matchAll(pascalRe)) bump(m[0]!, 1.4, false, "service");
  for (const m of bodySlice.matchAll(pascalRe)) bump(m[0]!, 0.7, false, "service");

  // 5) 反引号包裹的高权重代码/命令/实体标识符
  for (const m of `${headText}\n${bodySlice}`.matchAll(/`([a-zA-Z0-9_./:-]{3,42})`/g)) {
    const cand = m[1]!;
    if (!/\s/.test(cand) && !cand.startsWith("http")) bump(cand, 1.1);
  }

  // 6) 中文引号/书名号内的专名（如《...》、「...」）
  for (const m of headText.matchAll(/[《「]([\u4e00-\u9fffA-Za-z0-9_-]{2,24})[》」]/g)) {
    bump(m[1]!, 1.5, false, "concept");
  }

  return [...scores.entries()]
    .map(([canonical, v]) => ({ canonical, kind: v.kind, weight: Math.round(v.weight * 100) / 100 }))
    .sort((a, b) => b.weight - a.weight || (a.canonical < b.canonical ? -1 : 1))
    .slice(0, MAX_ENTITIES_PER_ASSET);
}

/** 原子同步单条资产的实体关联，并维护实体计数（可在事务内或外调用）。 */
export function syncAssetEntities(
  db: Db,
  assetId: string,
  teamId: string,
  input: { title: string; summary?: string; tags?: string[]; scope?: string; content: string; status?: string },
): number {
  const prevEntities = (
    db.prepare("SELECT entity_id FROM entity_mention WHERE asset_id = ?").all(assetId) as { entity_id: string }[]
  ).map((r) => r.entity_id);

  db.prepare("DELETE FROM entity_mention WHERE asset_id = ?").run(assetId);

  const now = nowIso();
  const touched = new Set<string>(prevEntities);

  if (input.status !== "archived") {
    const entities = extractEntities(input);
    for (const ent of entities) {
      let row = db
        .prepare("SELECT id FROM entity WHERE team_id = ? AND canonical = ?")
        .get(teamId, ent.canonical) as { id: string } | undefined;
      if (!row) {
        const id = newId("ent");
        db.prepare(
          `INSERT INTO entity (id, team_id, canonical, kind, aliases, mention_count, first_seen_at, last_seen_at)
           VALUES (?, ?, ?, ?, '[]', 0, ?, ?)`,
        ).run(id, teamId, ent.canonical, ent.kind, now, now);
        row = { id };
      } else {
        db.prepare("UPDATE entity SET last_seen_at = ? WHERE id = ?").run(now, row.id);
      }
      db.prepare(
        "INSERT OR REPLACE INTO entity_mention (entity_id, asset_id, weight, created_at) VALUES (?, ?, ?, ?)",
      ).run(row.id, assetId, ent.weight, now);
      touched.add(row.id);
    }
  }

  // 刷新受影响实体的准确引用数，清理 0 引用的孤儿实体
  for (const eid of touched) {
    const cnt = (
      db
        .prepare(
          `SELECT COUNT(*) AS n
             FROM entity_mention em
             JOIN asset a ON a.id = em.asset_id
            WHERE em.entity_id = ? AND a.status IN ('active', 'deprecated')`,
        )
        .get(eid) as { n: number }
    ).n;
    if (cnt === 0) {
      db.prepare("DELETE FROM entity WHERE id = ?").run(eid);
    } else {
      db.prepare("UPDATE entity SET mention_count = ? WHERE id = ?").run(cnt, eid);
    }
  }

  return touched.size;
}

/**
 * 实体图谱 2-hop 扩散召回（供 search.ts 4 路并行召回调用）：
 * 1) 按查询关键词命中实体表；
 * 2) Hop-1（权重 1.0）：直接提及命中实体的可读活跃资产；
 * 3) Hop-2（权重 0.45 衰减）：与 Hop-1 实体高频共现的邻居实体所关联的可读活跃资产；
 * 4) 每一步 SQL 均强制挂 `ACCESSIBLE_SQL` + `NOT_EXPIRED_SQL`，杜绝跨用户/跨团队侧信道！
 */
export function entityGraphRecall(
  db: Db,
  principal: Principal,
  opts: {
    terms: string[];
    team_id?: string;
    scope?: string;
    types?: AssetType[];
    memory_kinds?: MemoryKind[];
    limit?: number;
  },
): Map<string, { score: number; entities: string[] }> {
  const result = new Map<string, { score: number; entities: string[] }>();
  const cleanTerms = [...new Set(opts.terms.map((t) => normalizeCanonical(t)).filter((t) => t.length >= 2))].slice(0, 8);
  if (cleanTerms.length === 0) return result;

  // 1) 找到与查询词匹配的实体（精确或子串）
  const entParams: Record<string, string | number | null> = {};
  const entConds: string[] = [];
  cleanTerms.forEach((t, i) => {
    entConds.push(`(e.canonical = :eq${i} OR instr(e.canonical, :eq${i}) > 0)`);
    entParams[`eq${i}`] = t;
  });
  const teamClause = opts.team_id ? "e.team_id = :team_id AND " : "";
  if (opts.team_id) entParams["team_id"] = opts.team_id;

  const seedEntities = db
    .prepare(
      `SELECT e.id, e.canonical
         FROM entity e
        WHERE ${teamClause}(${entConds.join(" OR ")})
        ORDER BY e.mention_count DESC
        LIMIT 12`,
    )
    .all(entParams) as unknown as { id: string; canonical: string }[];

  if (seedEntities.length === 0) return result;

  const now = nowIso();
  const baseWhere: string[] = [ACCESSIBLE_SQL, "a.status IN ('active', 'deprecated')", NOT_EXPIRED_SQL];
  const baseParams: Record<string, string | number | null> = { ...accessibleParams(principal), now };
  if (opts.team_id) {
    baseWhere.push("a.team_id = :team_id");
    baseParams["team_id"] = opts.team_id;
  }
  if (opts.scope) {
    baseWhere.push("(a.scope = :scope OR a.scope = 'global')");
    baseParams["scope"] = opts.scope;
  }
  if (opts.types && opts.types.length > 0) {
    baseWhere.push(`a.type IN (${opts.types.map((_, i) => `:et${i}`).join(", ")})`);
    opts.types.forEach((t, i) => (baseParams[`et${i}`] = t));
  }
  if (opts.memory_kinds && opts.memory_kinds.length > 0) {
    baseWhere.push(`a.memory_kind IN (${opts.memory_kinds.map((_, i) => `:ek${i}`).join(", ")})`);
    opts.memory_kinds.forEach((k, i) => (baseParams[`ek${i}`] = k));
  }

  const seedIds = seedEntities.map((e) => e.id);
  const seedIn = seedIds.map((_, i) => `:se${i}`).join(", ");
  const hop1Params: Record<string, string | number | null> = { ...baseParams };
  seedIds.forEach((id, i) => (hop1Params[`se${i}`] = id));

  // Hop-1 直接实体命中
  const hop1Rows = db
    .prepare(
      `SELECT a.id AS asset_id, e.canonical, em.weight
         FROM entity_mention em
         JOIN entity e ON e.id = em.entity_id
         JOIN asset a ON a.id = em.asset_id
        WHERE em.entity_id IN (${seedIn}) AND ${baseWhere.join(" AND ")}
        ORDER BY em.weight DESC, a.updated_at DESC
        LIMIT 80`,
    )
    .all(hop1Params) as unknown as { asset_id: string; canonical: string; weight: number }[];

  const addHit = (assetId: string, delta: number, entityName: string): void => {
    const prev = result.get(assetId);
    if (!prev) {
      result.set(assetId, { score: delta, entities: [entityName] });
    } else {
      prev.score += delta;
      if (!prev.entities.includes(entityName) && prev.entities.length < 5) prev.entities.push(entityName);
    }
  };

  for (const r of hop1Rows) {
    addHit(r.asset_id, Math.max(0.5, Number(r.weight)) * 1.0, r.canonical);
  }

  // Hop-2 共现实体扩散（仅从当前主体可读的 Hop-1 资产出发，杜绝通过他人私有资产做桥接泄露！）
  const hop1AssetIds = [...new Set(hop1Rows.map((r) => r.asset_id))].slice(0, 20);
  if (hop1AssetIds.length > 0) {
    const aIn = hop1AssetIds.map((_, i) => `:ha${i}`).join(", ");
    const hop2FindParams: Record<string, string | number | null> = {};
    hop1AssetIds.forEach((id, i) => (hop2FindParams[`ha${i}`] = id));
    seedIds.forEach((id, i) => (hop2FindParams[`se${i}`] = id));

    const coEntities = db
      .prepare(
        `SELECT em.entity_id, e.canonical, COUNT(*) AS shared
           FROM entity_mention em
           JOIN entity e ON e.id = em.entity_id
          WHERE em.asset_id IN (${aIn})
            AND em.entity_id NOT IN (${seedIn})
          GROUP BY em.entity_id
          ORDER BY shared DESC, e.mention_count DESC
          LIMIT 6`,
      )
      .all(hop2FindParams) as unknown as { entity_id: string; canonical: string; shared: number }[];

    if (coEntities.length > 0) {
      const ceIn = coEntities.map((_, i) => `:ce${i}`).join(", ");
      const hop2Params: Record<string, string | number | null> = { ...baseParams };
      coEntities.forEach((c, i) => (hop2Params[`ce${i}`] = c.entity_id));

      const hop2Rows = db
        .prepare(
          `SELECT a.id AS asset_id, e.canonical, em.weight
             FROM entity_mention em
             JOIN entity e ON e.id = em.entity_id
             JOIN asset a ON a.id = em.asset_id
            WHERE em.entity_id IN (${ceIn}) AND ${baseWhere.join(" AND ")}
            ORDER BY em.weight DESC, a.updated_at DESC
            LIMIT 40`,
        )
        .all(hop2Params) as unknown as { asset_id: string; canonical: string; weight: number }[];

      for (const r of hop2Rows) {
        addHit(r.asset_id, Math.max(0.4, Number(r.weight)) * 0.45, r.canonical);
      }
    }
  }

  return result;
}

/** 列出当前主体在指定团队可读资产覆盖的实体（mention_count 按当前主体可读数实时聚合，严禁泄露他人私有实体）。 */
export function listEntities(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): { entities: Entity[] } {
  const v = new Validator();
  const query = optString(v, body, "query", 80)?.toLowerCase();
  const kind = optOneOf(v, body, "kind", ENTITY_KINDS);
  const scope = optString(v, body, "scope", 80);
  const limit = optInt(v, body, "limit", 1, 200) ?? 50;
  v.done();

  const team = resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
  requireTeamRole(db, team.id, principal.user.id, "member");

  const where: string[] = [
    "e.team_id = :team_id",
    ACCESSIBLE_SQL,
    "a.status IN ('active', 'deprecated')",
    NOT_EXPIRED_SQL,
  ];
  const params: Record<string, string | number | null> = {
    ...accessibleParams(principal),
    team_id: team.id,
    now: nowIso(),
    limit,
  };
  if (kind) {
    where.push("e.kind = :kind");
    params["kind"] = kind;
  }
  if (scope) {
    where.push("(a.scope = :scope OR a.scope = 'global')");
    params["scope"] = scope;
  }
  if (query) {
    where.push("(instr(e.canonical, :q) > 0 OR instr(lower(e.aliases), :q) > 0)");
    params["q"] = query;
  }

  const rows = db
    .prepare(
      `SELECT e.id, e.team_id, e.canonical, e.kind, e.aliases,
              COUNT(DISTINCT a.id) AS visible_count,
              e.first_seen_at, e.last_seen_at
         FROM entity e
         JOIN entity_mention em ON em.entity_id = e.id
         JOIN asset a ON a.id = em.asset_id
        WHERE ${where.join(" AND ")}
        GROUP BY e.id
        ORDER BY visible_count DESC, e.last_seen_at DESC, e.canonical ASC
        LIMIT :limit`,
    )
    .all(params) as unknown as {
    id: string;
    team_id: string;
    canonical: string;
    kind: string;
    aliases: string;
    visible_count: number;
    first_seen_at: string;
    last_seen_at: string;
  }[];

  return {
    entities: rows.map((r) => ({
      id: r.id,
      team_id: r.team_id,
      canonical: r.canonical,
      kind: r.kind as EntityKind,
      aliases: JSON.parse(r.aliases) as string[],
      mention_count: Number(r.visible_count),
      first_seen_at: r.first_seen_at,
      last_seen_at: r.last_seen_at,
    })),
  };
}

/** 实体详情：仅展示当前主体可读资产与由此推导出的共现实体；若当前主体对该实体 0 条可读资产则直接 404（不泄露存在性）。 */
export function getEntityDetail(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): EntityDetail {
  const v = new Validator();
  const entityId = optString(v, body, "entity_id", 64);
  const canonical = optString(v, body, "canonical", 80)?.toLowerCase();
  const limit = optInt(v, body, "limit", 1, 100) ?? 30;
  if (!entityId && !canonical) v.issue("entity_id or canonical is required");
  v.done();

  let row:
    | {
        id: string;
        team_id: string;
        canonical: string;
        kind: string;
        aliases: string;
        first_seen_at: string;
        last_seen_at: string;
      }
    | undefined;

  if (entityId) {
    row = db.prepare("SELECT * FROM entity WHERE id = ?").get(entityId) as typeof row;
  } else {
    const team = resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
    row = db
      .prepare("SELECT * FROM entity WHERE team_id = ? AND canonical = ?")
      .get(team.id, canonical!) as typeof row;
  }
  if (!row) throw notFound("entity not found");

  const params: Record<string, string | number | null> = {
    ...accessibleParams(principal),
    eid: row.id,
    now: nowIso(),
    limit,
  };

  const assets = db
    .prepare(
      `SELECT a.id AS asset_id, a.title, a.type, a.scope, a.memory_kind, a.visibility, em.weight, a.updated_at
         FROM entity_mention em
         JOIN asset a ON a.id = em.asset_id
        WHERE em.entity_id = :eid AND ${ACCESSIBLE_SQL} AND a.status IN ('active', 'deprecated') AND ${NOT_EXPIRED_SQL}
        ORDER BY em.weight DESC, a.updated_at DESC
        LIMIT :limit`,
    )
    .all(params) as unknown as {
    asset_id: string;
    title: string;
    type: AssetType;
    scope: string;
    memory_kind: MemoryKind | null;
    visibility: Visibility;
    weight: number;
    updated_at: string;
  }[];

  // 零可读资产即视为不存在，彻底阻止他人探测私有实体存在性
  if (assets.length === 0) throw notFound("entity not found");

  const visibleIds = assets.map((a) => a.asset_id);
  const inClause = visibleIds.map((_, i) => `:va${i}`).join(", ");
  const coParams: Record<string, string | number | null> = { eid: row.id };
  visibleIds.forEach((id, i) => (coParams[`va${i}`] = id));

  const coEntities = db
    .prepare(
      `SELECT e.id, e.canonical, e.kind, COUNT(DISTINCT em.asset_id) AS shared_assets
         FROM entity_mention em
         JOIN entity e ON e.id = em.entity_id
        WHERE em.asset_id IN (${inClause}) AND em.entity_id != :eid
        GROUP BY e.id
        ORDER BY shared_assets DESC, e.mention_count DESC
        LIMIT 12`,
    )
    .all(coParams) as unknown as { id: string; canonical: string; kind: EntityKind; shared_assets: number }[];

  return {
    entity: {
      id: row.id,
      team_id: row.team_id,
      canonical: row.canonical,
      kind: row.kind as EntityKind,
      aliases: JSON.parse(row.aliases) as string[],
      mention_count: assets.length,
      first_seen_at: row.first_seen_at,
      last_seen_at: row.last_seen_at,
    },
    assets,
    co_entities: coEntities.map((c) => ({ ...c, shared_assets: Number(c.shared_assets) })),
  };
}

/** 重建指定团队的实体索引（TA / SA）。 */
export function reindexTeamEntities(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): { assets_scanned: number; entities_upserted: number; mentions_written: number } {
  const v = new Validator();
  const limit = optInt(v, body, "limit", 1, 2000) ?? 1000;
  v.done();

  const team = resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
  requireTeamRole(db, team.id, principal.user.id, "admin");

  const rows = db
    .prepare(
      `SELECT a.id, a.title, a.summary, a.tags, a.scope, a.status, v.content
         FROM asset a
         JOIN asset_version v ON v.asset_id = a.id AND v.version = a.current_version
        WHERE a.team_id = ? AND a.status IN ('active', 'deprecated')
        ORDER BY a.updated_at DESC
        LIMIT ?`,
    )
    .all(team.id, limit) as unknown as {
    id: string;
    title: string;
    summary: string;
    tags: string;
    scope: string;
    status: string;
    content: string;
  }[];

  let mentionsWritten = 0;
  for (const r of rows) {
    const tags = JSON.parse(r.tags) as string[];
    const extracted = extractEntities({ title: r.title, summary: r.summary, tags, scope: r.scope, content: r.content });
    syncAssetEntities(db, r.id, team.id, {
      title: r.title,
      summary: r.summary,
      tags,
      scope: r.scope,
      content: r.content,
      status: r.status,
    });
    mentionsWritten += extracted.length;
  }

  const totalEnts = (
    db.prepare("SELECT COUNT(*) AS n FROM entity WHERE team_id = ?").get(team.id) as { n: number }
  ).n;

  return {
    assets_scanned: rows.length,
    entities_upserted: Number(totalEnts),
    mentions_written: mentionsWritten,
  };
}
