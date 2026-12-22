import type { AssetHit, AssetType, Visibility } from "@cinlan/knowledge-sdk";
import type { Db } from "./db.js";
import { vecAvailable } from "./db.js";
import { vecTableExists } from "./embedding.js";
import { accessibleParams, ACCESSIBLE_SQL, NOT_EXPIRED_SQL } from "./access.js";
import type { Principal } from "./access.js";
import { invalid } from "./errors.js";
import { feedbackScoresByAsset } from "./feedback.js";
import { nowIso } from "./ids.js";
import { graphSignalMaps } from "./link.js";
import { resolveTeam } from "./meta.js";
import { optBool, optInt, optTags, Validator } from "./validate.js";

/**
 * 运行视角检索（api.md §3 `asset/search`）。
 * 范围先收窄再排序：可读集合（ACCESSIBLE_SQL）+ 非过期（NOT_EXPIRED_SQL），
 * 与配装共用同一份 SQL 条件（data-model §4）。`deprecated` 可见但降权。
 */

const TYPES: readonly AssetType[] = ["memory", "skill", "wiki", "codegraph"];
const LIMIT_DEFAULT = 8;
const LIMIT_MAX = 20;
/** 候选上限：排序在 JS 里做，先按更新时间取一批，避免全表扫描。 */
const CANDIDATE_CAP = 200;
/** 查询词上限，防止构造超长 MATCH。 */
const MAX_TERMS = 8;
const QUERY_MAX_CHARS = 200;

/** trigram 至少要 3 个字符才能命中；按码点计，2 字中文走 LIKE。 */
const TRIGRAM_MIN = 3;

interface HitRow {
  seq: number;
  id: string;
  team_id: string;
  type: string;
  title: string;
  summary: string;
  tags: string;
  visibility: string;
  status: string;
  current_version: number;
  updated_at: string;
  owner_user_id: string;
  owner_name: string;
  source: string;
  body: string | null;
}

function parseProofCount(sourceJson: string): number {
  try {
    const src = JSON.parse(sourceJson) as { proof_count?: unknown; session_ids?: unknown };
    if (typeof src.proof_count === "number" && Number.isFinite(src.proof_count) && src.proof_count >= 1) {
      return src.proof_count;
    }
    if (Array.isArray(src.session_ids) && src.session_ids.length >= 1) {
      return src.session_ids.length;
    }
  } catch {
    // malformed json fallback
  }
  return 1;
}

/**
 * 显著性与效用质量乘子：
 * - 零信号资产（无反馈、零 30 天打开、单会话来源）严格返回 1.0，保证历史基线与 deprecated 精确折半契约不变；
 * - 有正向反馈 / 高频打开 / 跨会话实证的资产最高获得 +50% 排序增益；
 * - 收到过时/有误负反馈的资产最低衰减至 0.45×，自然沉底。
 */
function qualityMultiplier(
  proofCount: number,
  opened30d: number,
  fb: { helpful: number; outdated: number; wrong: number } | undefined,
): number {
  const h = fb?.helpful ?? 0;
  const o = fb?.outdated ?? 0;
  const w = fb?.wrong ?? 0;
  if (h === 0 && o === 0 && w === 0 && opened30d <= 0 && proofCount <= 1) return 1;
  const fbSignal = h * 1.0 - o * 1.3 - w * 2.0;
  const fbMult = Math.max(0.45, Math.min(1.35, 1 + 0.14 * fbSignal));
  const usageMult = 1 + Math.min(0.18, 0.05 * Math.log1p(Math.max(0, opened30d)));
  const proofMult = 1 + Math.min(0.16, 0.06 * Math.min(3, Math.max(0, proofCount - 1)));
  return Math.min(1.5, fbMult * usageMult * proofMult);
}

function opened30dMap(db: Db, assetIds: string[], now: Date): Map<string, number> {
  const map = new Map<string, number>();
  if (assetIds.length === 0) return map;
  const from = new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
  const placeholders = assetIds.map((_, i) => `?`).join(", ");
  const rows = db
    .prepare(
      `SELECT asset_id, SUM(opened) AS opened
         FROM usage_daily
        WHERE day >= ? AND asset_id IN (${placeholders})
        GROUP BY asset_id`,
    )
    .all(from, ...assetIds) as unknown as { asset_id: string; opened: number }[];
  for (const r of rows) {
    map.set(r.asset_id, Number(r.opened ?? 0));
  }
  return map;
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** FTS5 短语：整体加引号，内部双引号成对转义，避免把用户输入当语法。 */
function ftsPhrase(term: string): string {
  return `"${term.replace(/"/g, '""')}"`;
}

function splitTerms(query: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of query.trim().split(/\s+/)) {
    if (t === "" || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
    if (out.length === MAX_TERMS) break;
  }
  return out;
}

function hitsIn(text: string, term: string): boolean {
  return text.toLowerCase().includes(term.toLowerCase());
}

/** 单项得分：同一词取命中的最高权列（标题 > 标签/摘要 > 正文），各词累加。 */
function scoreRow(row: HitRow, terms: string[]): number {
  let score = 0;
  const tags = row.tags;
  const body = row.body ?? "";
  for (const term of terms) {
    if (hitsIn(row.title, term)) score += 3;
    else if (hitsIn(tags, term) || hitsIn(row.summary, term)) score += 2;
    else if (hitsIn(body, term)) score += 1;
  }
  if (row.status === "deprecated") score *= 0.5;
  return Math.round(score * 100) / 100;
}

/** 片段：正文里第一个命中词前后各取一段；没有命中正文时退回首段正文。 */
function snippetOf(row: HitRow, terms: string[]): string {
  const body = (row.body ?? "").replace(/\s+/g, " ").trim();
  if (body === "") return row.summary.slice(0, 80);
  let at = -1;
  for (const term of terms) {
    const i = body.toLowerCase().indexOf(term.toLowerCase());
    if (i !== -1 && (at === -1 || i < at)) at = i;
  }
  const from = at === -1 ? 0 : Math.max(0, at - 30);
  const window = body.slice(from, from + 80);
  return `${from > 0 ? "…" : ""}${window}${from + 80 < body.length ? "…" : ""}`;
}

export function searchAssets(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): { hits: AssetHit[] } {
  const v = new Validator();
  const rawQuery = typeof body["query"] === "string" ? body["query"] : undefined;
  if (rawQuery === undefined || rawQuery.trim() === "") v.issue("query is required");
  if (rawQuery !== undefined && rawQuery.length > QUERY_MAX_CHARS) v.issue(`query exceeds ${QUERY_MAX_CHARS} chars`);

  const rawTypes = body["types"];
  let types: AssetType[] | undefined;
  if (rawTypes !== undefined && rawTypes !== null) {
    if (!Array.isArray(rawTypes)) {
      v.issue("types must be an array");
    } else {
      const picked = rawTypes.filter((t): t is AssetType => TYPES.includes(t as AssetType));
      if (picked.length !== rawTypes.length) v.issue(`types must be one of ${TYPES.join(" | ")}`);
      types = picked;
    }
  }
  const tags = optTags(v, body);
  const limit = optInt(v, body, "limit", 1, LIMIT_MAX) ?? LIMIT_DEFAULT;
  const softOr = optBool(v, body, "soft_or") ?? false;
  // O-9 向量路（可选）：传 query_embedding 才启用。调用方（ck / worker）先用同一模型
  // 把查询文本转向量再送来——hub 自身零 LLM。没传时行为与历史完全一致（纯 FTS）。
  const rawVec = body["query_embedding"];
  let queryVector: number[] | undefined;
  if (rawVec !== undefined && rawVec !== null) {
    if (
      !Array.isArray(rawVec) ||
      rawVec.length < 1 ||
      rawVec.length > 4096 ||
      !rawVec.every((x) => typeof x === "number" && Number.isFinite(x))
    ) {
      v.issue("query_embedding must be an array of 1..4096 finite numbers");
    } else {
      queryVector = rawVec as number[];
    }
  }
  // 团队过滤是收窄而不是授权：越权团队只会在可读集合上再取交集，结果为空，不泄露
  const teamRef = { team_id: body["team_id"], team: body["team"] };
  const hasTeam = teamRef.team_id !== undefined || teamRef.team !== undefined;
  v.done();

  const team_id = hasTeam ? resolveTeam(db, teamRef).id : undefined;

  const terms = splitTerms(rawQuery!);
  if (terms.length === 0) return { hits: [] };

  // 基础过滤（FTS 路与向量路共用）：可读集合 + 状态 + 非过期 + 团队 / 类型 / 标签
  const baseWhere: string[] = [ACCESSIBLE_SQL, "a.status IN ('active', 'deprecated')", NOT_EXPIRED_SQL];
  const baseParams: Record<string, string | number | null> = { ...accessibleParams(principal), now: nowIso() };

  if (team_id !== undefined) {
    baseWhere.push("a.team_id = :team_id");
    baseParams["team_id"] = team_id;
  }

  if (types !== undefined && types.length > 0) {
    baseWhere.push(`a.type IN (${types.map((t, i) => `:type${i}`).join(", ")})`);
    types.forEach((t, i) => (baseParams[`type${i}`] = t));
  }
  // 标签过滤：与 asset/list 同一口径（标签已排序去重，JSON 子串足够）
  for (let i = 0; i < (tags?.length ?? 0); i++) {
    baseWhere.push(`a.tags LIKE :tag${i} ESCAPE '\\'`);
    baseParams[`tag${i}`] = `%${escapeLike(JSON.stringify(tags![i]!).slice(1, -1))}%`;
  }
  // 词条件只属于 FTS 路（语义路不能被词法命中卡死）
  const termClauses: string[] = [];
  const params: Record<string, string | number | null> = { ...baseParams };
  // 每个词一个条件，默认词之间是 AND；≥3 字符走 FTS，短词走 LIKE 兜底
  terms.forEach((term, i) => {
    if ([...term].length >= TRIGRAM_MIN) {
      termClauses.push(`a.seq IN (SELECT rowid FROM asset_fts WHERE asset_fts MATCH :match${i})`);
      params[`match${i}`] = ftsPhrase(term);
    } else {
      const p = `%${escapeLike(term)}%`;
      termClauses.push(
        `EXISTS (SELECT 1 FROM asset_fts f WHERE f.rowid = a.seq AND
           (f.title LIKE :like${i} ESCAPE '\\' OR f.summary LIKE :like${i} ESCAPE '\\'
            OR f.tags LIKE :like${i} ESCAPE '\\' OR f.body LIKE :like${i} ESCAPE '\\'))`,
      );
      params[`like${i}`] = p;
    }
  });
  params["cap"] = CANDIDATE_CAP;

  const queryFts = (clauses: string[]): HitRow[] =>
    db
      .prepare(
        `SELECT a.seq, a.id, a.team_id, a.type, a.title, a.summary, a.tags, a.visibility, a.status,
                a.current_version, a.updated_at, a.owner_user_id, u.name AS owner_name, a.source,
                (SELECT f.body FROM asset_fts f WHERE f.rowid = a.seq) AS body
           FROM asset a JOIN user u ON u.id = a.owner_user_id
          WHERE ${clauses.join(" AND ")}
          ORDER BY (a.status = 'deprecated') ASC, a.updated_at DESC, a.id ASC
          LIMIT :cap`,
      )
      .all(params) as unknown as HitRow[];

  let rows = queryFts([...baseWhere, ...termClauses]);

  // ---- 向量路（O-9）：KNN overfetch 后在同一 SQL 里过权限/状态/过期/团队/类型/标签 ----
  if (queryVector !== undefined && (!vecAvailable(db) || !vecTableExists(db))) {
    // 调用方显式带了向量，说明它期望语义路存在；静默退化会掩盖「没装扩展 / 没建索引」的事实
    throw invalid("vector search is not enabled on this hub (sqlite-vec or embedding index unavailable)");
  }
  let vecRows: (HitRow & { distance: number })[] = [];
  if (queryVector !== undefined) {
    // 多分块资产在 embedding_vec 中占多行：先 overfetch，再按 asset_id 去重取最近分块，避免单条长文挤占多个名额或重复计分。
    const knnK = Math.min(Math.max(limit * 8, 32), 256);
    const rawVecRows = db
      .prepare(
        `SELECT a.seq, a.id, a.team_id, a.type, a.title, a.summary, a.tags, a.visibility, a.status,
                a.current_version, a.updated_at, a.owner_user_id, u.name AS owner_name, a.source,
                (SELECT f.body FROM asset_fts f WHERE f.rowid = a.seq) AS body,
                v.distance AS distance
           FROM (SELECT rowid, distance FROM embedding_vec WHERE embedding MATCH :qv AND k = CAST(:qk AS INTEGER)) v
           JOIN embedding_chunk ec ON ec.id = v.rowid
           JOIN asset a ON a.id = ec.asset_id
           JOIN user u ON u.id = a.owner_user_id
          WHERE ec.version = a.current_version AND ${baseWhere.join(" AND ")}
          ORDER BY v.distance`,
      )
      .all({ ...baseParams, qv: Buffer.from(new Float32Array(queryVector).buffer), qk: knnK }) as unknown as (HitRow & {
      distance: number;
    })[];
    const seenAsset = new Set<string>();
    for (const r of rawVecRows) {
      if (seenAsset.has(r.id)) continue;
      seenAsset.add(r.id);
      vecRows.push(r);
      if (vecRows.length >= limit) break;
    }
  }

  // 当严格 AND 与语义向量路均无命中时（如纯 FTS 降级且自然语言多词查询），再启用折权 OR 回退，不污染已有向量排序
  let usedSoftOr = false;
  if (softOr && rows.length === 0 && vecRows.length === 0 && termClauses.length >= 2) {
    rows = queryFts([...baseWhere, `(${termClauses.join(" OR ")})`]);
    usedSoftOr = rows.length > 0;
  }

  // 批量加载候选集的 30 天打开热度、90 天效用反馈与知识图谱替代/冲突信号，驱动排序质量加权
  const candidateIds = [...new Set([...rows.map((r) => r.id), ...vecRows.map((r) => r.id)])];
  const now = new Date();
  const openedMap = opened30dMap(db, candidateIds, now);
  const fbMap = candidateIds.length > 0 ? feedbackScoresByAsset(db, 90, now) : new Map();
  const graphSignals = graphSignalMaps(db, candidateIds, now.toISOString());
  const multOf = (row: HitRow): number => {
    const baseMult = qualityMultiplier(parseProofCount(row.source), openedMap.get(row.id) ?? 0, fbMap.get(row.id));
    const supMult = graphSignals.supersededBy.has(row.id) ? 0.55 : 1;
    return baseMult * supMult;
  };
  const softOrDiscount = usedSoftOr ? 0.65 : 1;

  const ranked = rows
    .map((row) => ({
      row,
      score: Math.round(scoreRow(row, terms) * multOf(row) * softOrDiscount * 100) / 100,
    }))
    .sort(
      (x, y) =>
        y.score - x.score ||
        Number(x.row.status === "deprecated") - Number(y.row.status === "deprecated") ||
        (x.row.updated_at < y.row.updated_at ? 1 : x.row.updated_at > y.row.updated_at ? -1 : 0) ||
        (x.row.id < y.row.id ? -1 : 1),
    );

  // ---- 融合：双路各取 top-limit，RRF（k=60）合并后乘以质量乘子；单路为空时自然退化为另一路 ----
  const RRF_K = 60;
  let final: { row: HitRow; score: number }[];
  if (queryVector !== undefined && vecRows.length > 0) {
    const rrf = new Map<string, number>();
    const bump = (rs: HitRow[]): void => {
      rs.forEach((row, i) => rrf.set(row.id, (rrf.get(row.id) ?? 0) + 1 / (RRF_K + i + 1)));
    };
    const ftsScore = new Map(ranked.map(({ row, score }) => [row.id, score] as const));
    bump(ranked.slice(0, limit).map((r) => r.row));
    bump(vecRows);
    const all = new Map(ranked.map(({ row }) => [row.id, row] as const));
    for (const row of vecRows) all.set(row.id, row);
    final = [...all.values()]
      .map((row) => {
        const raw = (rrf.get(row.id) ?? 0) * multOf(row) * (row.status === "deprecated" ? 0.5 : 1);
        return {
          row,
          raw,
          score: Math.round(raw * 1e4) / 1e4,
          tie: (ftsScore.get(row.id) ?? 0) - Number(row.status === "deprecated") * 1e-6,
        };
      })
      .sort(
        (x, y) =>
          y.raw - x.raw ||
          y.tie - x.tie ||
          (x.row.updated_at < y.row.updated_at ? 1 : x.row.updated_at > y.row.updated_at ? -1 : 0) ||
          (x.row.id < y.row.id ? -1 : 1),
      )
      .slice(0, limit);
  } else {
    final = ranked.slice(0, limit);
  }

  const hits: AssetHit[] = final.map(({ row, score }) => {
    const sup = graphSignals.supersededBy.get(row.id);
    const con = graphSignals.contradictsCount.get(row.id) ?? 0;
    return {
      asset_id: row.id,
      type: row.type as AssetType,
      title: row.title,
      summary: row.summary,
      snippet: snippetOf(row, terms),
      score,
      version: row.current_version,
      visibility: row.visibility as Visibility,
      owner: { id: row.owner_user_id, name: row.owner_name },
      team_id: row.team_id,
      deprecated: row.status === "deprecated",
      updated_at: row.updated_at,
      ...(sup ? { superseded_by: sup } : {}),
      ...(con > 0 ? { contradicts_count: con } : {}),
    };
  });
  return { hits };
}
