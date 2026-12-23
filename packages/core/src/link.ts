import type { Asset, AssetLink, LinkRelation, LinkSource } from "@cinlan/knowledge-sdk";
import { accessibleParams, ACCESSIBLE_SQL, canRead, type Principal } from "./access.js";
import { reloadAsset } from "./asset.js";
import { writeAudit } from "./audit.js";
import type { Db } from "./db.js";
import { forbidden, invalid, notFound } from "./errors.js";
import { newId, nowIso } from "./ids.js";
import { resolveTeam, teamRole } from "./meta.js";
import { withTx } from "./tx.js";
import { optInt, optOneOf, optString, reqString, Validator } from "./validate.js";

/**
 * 知识图谱关联边（v4 `asset_link`）：
 * - 严格边界：两端资产必须同属一个团队，且均通过可读性判定（绝不通过关联边泄露他人私有记忆）；
 * - 支持手工建立（source='manual'）与自进化/Auto-Reflect 自动发现（source='auto'）。
 */

export const LINK_RELATIONS: readonly LinkRelation[] = [
  "derived_from",
  "supersedes",
  "relates_to",
  "contradicts",
  "depends_on",
];

interface LinkRow {
  id: string;
  team_id: string;
  from_asset_id: string;
  to_asset_id: string;
  relation: string;
  weight: number;
  source: string;
  note: string;
  created_by: string;
  created_at: string;
  from_title?: string;
  to_title?: string;
}

function toLink(row: LinkRow): AssetLink {
  return {
    id: row.id,
    team_id: row.team_id,
    from_asset_id: row.from_asset_id,
    to_asset_id: row.to_asset_id,
    relation: row.relation as LinkRelation,
    weight: Number(row.weight ?? 1),
    source: row.source as LinkSource,
    note: row.note,
    created_by: row.created_by,
    created_at: row.created_at,
    ...(row.from_title !== undefined ? { from_title: row.from_title } : {}),
    ...(row.to_title !== undefined ? { to_title: row.to_title } : {}),
  };
}

function loadReadableAsset(db: Db, principal: Principal, assetId: string): Asset {
  const exists = db.prepare("SELECT 1 AS ok FROM asset WHERE id = ?").get(assetId) as { ok: number } | undefined;
  if (!exists) throw notFound(`asset not found: ${assetId}`);
  const asset = reloadAsset(db, assetId);
  if (!canRead(db, principal, asset)) {
    throw notFound(`asset not found: ${assetId}`);
  }
  return asset;
}

export function createAssetLink(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
  requestId?: string,
): { link: AssetLink; created: boolean } {
  const v = new Validator();
  const from_asset_id = reqString(v, body, "from_asset_id", 64);
  const to_asset_id = reqString(v, body, "to_asset_id", 64);
  const relation = optOneOf(v, body, "relation", LINK_RELATIONS);
  if (!relation) v.issue(`relation is required (${LINK_RELATIONS.join(" | ")})`);
  const note = optString(v, body, "note", 500) ?? "";
  let weight = 1.0;
  if (body["weight"] !== undefined) {
    if (typeof body["weight"] !== "number" || !Number.isFinite(body["weight"]) || body["weight"] < 0 || body["weight"] > 1) {
      v.issue("weight: number in [0, 1]");
    } else {
      weight = Math.round(body["weight"] * 1000) / 1000;
    }
  }
  v.done();
  const rel = relation!;

  if (from_asset_id === to_asset_id) {
    throw invalid("cannot link an asset to itself", ["to_asset_id: must differ from from_asset_id"]);
  }

  const fromAsset = loadReadableAsset(db, principal, from_asset_id);
  const toAsset = loadReadableAsset(db, principal, to_asset_id);
  if (fromAsset.team_id !== toAsset.team_id) {
    throw invalid("linked assets must belong to the same team");
  }

  return withTx(db, () => {
    const existing = db
      .prepare(
        `SELECT id, team_id, from_asset_id, to_asset_id, relation, weight, source, note, created_by, created_at
           FROM asset_link
          WHERE from_asset_id = ? AND to_asset_id = ? AND relation = ?`,
      )
      .get(from_asset_id, to_asset_id, rel) as LinkRow | undefined;

    if (existing) {
      db.prepare("UPDATE asset_link SET weight = ?, note = ?, source = 'manual' WHERE id = ?").run(
        weight,
        note || existing.note,
        existing.id,
      );
      const updated = db
        .prepare("SELECT * FROM asset_link WHERE id = ?")
        .get(existing.id) as unknown as LinkRow;
      return {
        link: toLink({ ...updated, from_title: fromAsset.title, to_title: toAsset.title }),
        created: false,
      };
    }

    const id = newId("lnk");
    const createdAt = nowIso();
    db.prepare(
      `INSERT INTO asset_link (id, team_id, from_asset_id, to_asset_id, relation, weight, source, note, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'manual', ?, ?, ?)`,
    ).run(id, fromAsset.team_id, from_asset_id, to_asset_id, rel, weight, note, principal.user.id, createdAt);

    writeAudit(db, {
      request_id: requestId,
      actor_user_id: principal.user.id,
      actor_agent_id: principal.agent?.id ?? null,
      action: "link/create",
      target_type: "asset",
      target_id: from_asset_id,
      detail: { link_id: id, to_asset_id, relation: rel, weight },
    });

    const inserted = db.prepare("SELECT * FROM asset_link WHERE id = ?").get(id) as unknown as LinkRow;
    return {
      link: toLink({ ...inserted, from_title: fromAsset.title, to_title: toAsset.title }),
      created: true,
    };
  });
}

export function deleteAssetLink(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
  requestId?: string,
): { deleted: boolean } {
  const v = new Validator();
  const link_id = optString(v, body, "link_id", 64);
  const from_asset_id = optString(v, body, "from_asset_id", 64);
  const to_asset_id = optString(v, body, "to_asset_id", 64);
  const relation = optOneOf(v, body, "relation", LINK_RELATIONS);
  v.done();

  let row: LinkRow | undefined;
  if (link_id) {
    row = db.prepare("SELECT * FROM asset_link WHERE id = ?").get(link_id) as LinkRow | undefined;
  } else if (from_asset_id && to_asset_id && relation) {
    row = db
      .prepare("SELECT * FROM asset_link WHERE from_asset_id = ? AND to_asset_id = ? AND relation = ?")
      .get(from_asset_id, to_asset_id, relation) as LinkRow | undefined;
  } else {
    throw invalid("provide link_id or (from_asset_id, to_asset_id, relation)");
  }

  if (!row) return { deleted: false };

  const fromOwner = (
    db.prepare("SELECT owner_user_id FROM asset WHERE id = ?").get(row.from_asset_id) as { owner_user_id: string } | undefined
  )?.owner_user_id;
  const userRow = db
    .prepare("SELECT is_system_admin FROM user WHERE id = ?")
    .get(principal.user.id) as { is_system_admin: number } | undefined;
  const allowed =
    userRow?.is_system_admin === 1 ||
    row.created_by === principal.user.id ||
    fromOwner === principal.user.id ||
    teamRole(db, row.team_id, principal.user.id) === "admin";
  if (!allowed) {
    throw forbidden("only link creator, asset owner, or team admin can delete this link");
  }

  return withTx(db, () => {
    const info = db.prepare("DELETE FROM asset_link WHERE id = ?").run(row!.id) as { changes: number | bigint };
    if (Number(info.changes) > 0) {
      writeAudit(db, {
        request_id: requestId,
        actor_user_id: principal.user.id,
        actor_agent_id: principal.agent?.id ?? null,
        action: "link/delete",
        target_type: "asset",
        target_id: row!.from_asset_id,
        detail: { link_id: row!.id, to_asset_id: row!.to_asset_id, relation: row!.relation },
      });
      return { deleted: true };
    }
    return { deleted: false };
  });
}

export function listAssetLinks(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): { links: AssetLink[] } {
  const v = new Validator();
  const asset_id = optString(v, body, "asset_id", 64);
  const relation = optOneOf(v, body, "relation", LINK_RELATIONS);
  const limit = optInt(v, body, "limit", 1, 500) ?? 200;
  const hasTeam = body["team_id"] !== undefined || body["team"] !== undefined;
  v.done();

  let team_id: string | undefined;
  if (hasTeam) {
    team_id = resolveTeam(db, { team_id: body["team_id"], team: body["team"] }).id;
  }
  if (!asset_id && !team_id) {
    throw invalid("provide asset_id or team/team_id");
  }
  if (asset_id) {
    const a = loadReadableAsset(db, principal, asset_id);
    if (team_id && a.team_id !== team_id) {
      return { links: [] };
    }
    team_id = a.team_id;
  }

  // 两端资产均通过 ACCESSIBLE_SQL 判定（用子查询绑定别名为 a），杜绝经图谱边泄露他人私有记忆。
  const conds: string[] = [
    "l.team_id = :team_id",
    `EXISTS (SELECT 1 FROM asset a WHERE a.id = l.from_asset_id AND a.status != 'archived' AND ${ACCESSIBLE_SQL})`,
    `EXISTS (SELECT 1 FROM asset a WHERE a.id = l.to_asset_id AND a.status != 'archived' AND ${ACCESSIBLE_SQL})`,
  ];
  const params: Record<string, string | number | null> = {
    ...accessibleParams(principal),
    team_id: team_id!,
    lim: limit,
  };
  if (asset_id) {
    conds.push("(l.from_asset_id = :asset_id OR l.to_asset_id = :asset_id)");
    params["asset_id"] = asset_id;
  }
  if (relation) {
    conds.push("l.relation = :relation");
    params["relation"] = relation;
  }

  const rows = db
    .prepare(
      `SELECT l.id, l.team_id, l.from_asset_id, l.to_asset_id, l.relation, l.weight, l.source, l.note,
              l.created_by, l.created_at, af.title AS from_title, at.title AS to_title
         FROM asset_link l
         JOIN asset af ON af.id = l.from_asset_id
         JOIN asset at ON at.id = l.to_asset_id
        WHERE ${conds.join(" AND ")}
        ORDER BY l.weight DESC, l.created_at DESC
        LIMIT CAST(:lim AS INTEGER)`,
    )
    .all(params) as unknown as LinkRow[];

  return { links: rows.map(toLink) };
}

/** 内部自动关联写入（供 Auto-Reflect 与语义近邻自动建图调用；已存在时不覆盖手工边）。 */
export function upsertAutoLink(
  db: Db,
  opts: {
    teamId: string;
    fromAssetId: string;
    toAssetId: string;
    relation: LinkRelation;
    weight?: number;
    note?: string;
    createdBy: string;
  },
): boolean {
  if (opts.fromAssetId === opts.toAssetId) return false;
  const w = Math.max(0, Math.min(1, Math.round((opts.weight ?? 1) * 1000) / 1000));
  const existing = db
    .prepare("SELECT id, source FROM asset_link WHERE from_asset_id = ? AND to_asset_id = ? AND relation = ?")
    .get(opts.fromAssetId, opts.toAssetId, opts.relation) as { id: string; source: string } | undefined;
  if (existing) {
    if (existing.source === "auto") {
      db.prepare("UPDATE asset_link SET weight = ?, note = ? WHERE id = ?").run(w, opts.note ?? "", existing.id);
    }
    return false;
  }
  const id = newId("lnk");
  db.prepare(
    `INSERT INTO asset_link (id, team_id, from_asset_id, to_asset_id, relation, weight, source, note, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'auto', ?, ?, ?)`,
  ).run(id, opts.teamId, opts.fromAssetId, opts.toAssetId, opts.relation, w, opts.note ?? "", opts.createdBy, nowIso());
  return true;
}

export function countAssetLinks(db: Db, teamId?: string): number {
  const row = (
    teamId
      ? db.prepare("SELECT COUNT(*) AS n FROM asset_link WHERE team_id = ?").get(teamId)
      : db.prepare("SELECT COUNT(*) AS n FROM asset_link").get()
  ) as { n: number };
  return Number(row?.n ?? 0);
}

export interface GraphSignalMaps {
  /** 被某条更新的活跃非过期资产通过 `supersedes` 边替代的资产映射：old_id -> { asset_id: newer_id, title } */
  supersededBy: Map<string, { asset_id: string; title: string }>;
  /** 与其他活跃非过期资产存在 `contradicts` 边的冲突条数映射 */
  contradictsCount: Map<string, number>;
}

/**
 * 批量读取候选资产的知识图谱语义信号（供检索排序、显著性计算与 RAG 溯源预警共用）：
 * - 仅当替代方/冲突对端本身是 active 且未过期资产时生效，避免归档/弃用的旧条目反噬有效记忆。
 */
export function graphSignalMaps(
  db: Db,
  assetIds: readonly string[],
  now = nowIso(),
  principal?: Principal,
): GraphSignalMaps {
  const supersededBy = new Map<string, { asset_id: string; title: string }>();
  const contradictsCount = new Map<string, number>();
  if (assetIds.length === 0) return { supersededBy, contradictsCount };

  const unique = [...new Set(assetIds)];
  const ph = unique.map(() => "?").join(", ");
  const readableCache = new Map<string, boolean>();
  const isReadable = (id: string): boolean => {
    if (!principal) return true;
    const hit = readableCache.get(id);
    if (hit !== undefined) return hit;
    let ok = false;
    try {
      ok = canRead(db, principal, reloadAsset(db, id));
    } catch {
      ok = false;
    }
    readableCache.set(id, ok);
    return ok;
  };

  // 1) supersedes: from_asset_id 替代 to_asset_id（L-3 修复：按 principal 过滤对端可读性，绝不泄露他人私有标题与 ID）
  const supRows = db
    .prepare(
      `SELECT l.to_asset_id AS old_id, af.id AS new_id, af.title AS new_title
         FROM asset_link l
         JOIN asset af ON af.id = l.from_asset_id
        WHERE l.relation = 'supersedes'
          AND l.to_asset_id IN (${ph})
          AND af.status = 'active'
          AND (af.expires_at IS NULL OR af.expires_at > ?)
        ORDER BY af.updated_at DESC, l.created_at DESC`,
    )
    .all(...unique, now) as unknown as { old_id: string; new_id: string; new_title: string }[];
  for (const r of supRows) {
    if (!supersededBy.has(r.old_id) && isReadable(r.new_id)) {
      supersededBy.set(r.old_id, { asset_id: r.new_id, title: r.new_title });
    }
  }

  // 2) contradicts: 任一端命中且对端活跃非过期且对当前调用方可访问
  const conRows = db
    .prepare(
      `SELECT l.from_asset_id, l.to_asset_id,
              af.status AS from_status, af.expires_at AS from_exp,
              at.status AS to_status, at.expires_at AS to_exp
         FROM asset_link l
         JOIN asset af ON af.id = l.from_asset_id
         JOIN asset at ON at.id = l.to_asset_id
        WHERE l.relation = 'contradicts'
          AND (l.from_asset_id IN (${ph}) OR l.to_asset_id IN (${ph}))`,
    )
    .all(...unique, ...unique) as unknown as {
    from_asset_id: string;
    to_asset_id: string;
    from_status: string;
    from_exp: string | null;
    to_status: string;
    to_exp: string | null;
  }[];
  const wanted = new Set(unique);
  const alive = (status: string, exp: string | null) => status === "active" && (exp === null || exp > now);
  for (const r of conRows) {
    if (wanted.has(r.from_asset_id) && alive(r.to_status, r.to_exp) && isReadable(r.to_asset_id)) {
      contradictsCount.set(r.from_asset_id, (contradictsCount.get(r.from_asset_id) ?? 0) + 1);
    }
    if (wanted.has(r.to_asset_id) && alive(r.from_status, r.from_exp) && isReadable(r.from_asset_id)) {
      contradictsCount.set(r.to_asset_id, (contradictsCount.get(r.to_asset_id) ?? 0) + 1);
    }
  }

  return { supersededBy, contradictsCount };
}
