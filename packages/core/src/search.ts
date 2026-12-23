import type { AssetHit, AssetType, MemoryKind, Visibility } from "@cinlan/knowledge-sdk";
import type { Db } from "./db.js";
import { vecAvailable } from "./db.js";
import { vecTableExists } from "./embedding.js";
import { entityGraphRecall } from "./entity.js";
import { accessibleParams, ACCESSIBLE_SQL, NOT_EXPIRED_SQL } from "./access.js";
import type { Principal } from "./access.js";
import { invalid } from "./errors.js";
import { feedbackScoresByAsset } from "./feedback.js";
import { nowIso } from "./ids.js";
import { graphSignalMaps } from "./link.js";
import { resolveTeam } from "./meta.js";
import { normalizeScope } from "./pages.js";
import { normalizeIsoBound, parseTemporalQuery } from "./temporal.js";
import { optBool, optInt, optString, optTags, Validator } from "./validate.js";

/**
 * 运行视角检索（api.md §3 `asset/search`）。
 * 范围先收窄再排序：可读集合（ACCESSIBLE_SQL）+ 非过期（NOT_EXPIRED_SQL），
 * 与配装共用同一份 SQL 条件（data-model §4）。`deprecated` 可见但降权。
 */

const TYPES: readonly AssetType[] = ["memory", "skill", "wiki", "codegraph"];
const MEMORY_KINDS: readonly MemoryKind[] = ["directive", "world", "experience", "observation"];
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
  scope?: string;
  memory_kind?: string | null;
  occurred_at?: string | null;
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

const NL_STOP_WORDS = new Set([
  "的", "了", "呢", "吗", "嘛", "吧", "啊", "呀", "么", "是", "在", "和", "与", "及", "或", "把", "被", "给", "对",
  "从", "到", "有", "无", "这", "那", "些", "个", "种", "很", "太", "更", "最", "都", "也", "就", "才", "还", "又",
  "怎么", "如何", "什么", "哪些", "哪里", "为什么", "为啥", "能否", "可以", "请问", "一下", "帮我", "看看", "查下",
  "查一下", "告诉我", "有没有", "不要", "不能", "千万", "千万别", "别跑", "哪些是", "以及", "关于", "目前", "现在",
  "the", "is", "are", "was", "were", "be", "to", "of", "and", "in", "on", "for", "with", "what", "how", "why",
  "which", "can", "could", "should", "do", "does", "did", "please", "help", "me", "my", "our", "not", "no",
]);

const CJK_SPLIT_RE = /(?:有哪些|有什么|为什么|怎么样|不能踩|千万别|怎么|如何|什么|哪些|哪里|请问|一下|帮我|不要|不能|不能用|可以|是否|应该|以及|关于|与|和|及|的|了|吗|嘛|呢|吧|在|是|把|给|对|里|中)/g;

/** 判断查询是否像自然语言问句（而非简短精确关键词）。 */
function isNaturalLanguageQuery(query: string, terms: string[]): boolean {
  const q = query.trim();
  if (/[？?！!，,。；;]/.test(q)) return true;
  if (terms.some((t) => /[\u4e00-\u9fff]{6,}/.test(t))) return true;
  if (terms.length >= 4) return true;
  return false;
}

/**
 * 从自然语言长问句中提取高辨识度核心实体与实词（保留 IP/版本号/英文标识符 + 中文工程实词片段），
 * 解决整句中文问句在 FTS5 trigram 严格 AND 下 0 命中、被迫纯靠向量盲捞的问题。
 */
export function extractQueryKeywords(query: string): string[] {
  const cleaned = query.replace(/[？?！!，,。；;：:（）()【】[\]「」""''`<>]/g, " ").trim();
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (tok: string): void => {
    const t = tok.trim();
    if (!t || t.length < 2) return;
    const low = t.toLowerCase();
    if (NL_STOP_WORDS.has(low) || seen.has(low)) return;
    seen.add(low);
    out.push(t);
  };

  // 1) 英文 / 数字 / IP / 连字符技术词元优先（高区分度实体）
  for (const m of cleaned.matchAll(/[A-Za-z0-9][A-Za-z0-9._:/-]{1,40}/g)) {
    const raw = m[0]!.replace(/^[:./-]+|[:./-]+$/g, "");
    if (raw.length >= 2) push(raw);
    if (out.length >= 10) return out;
  }

  // 2) 中文按常见问句虚词切分成实词块，较长实词块再补 2-3 字核心词窗
  const cjkRuns = cleaned.match(/[\u4e00-\u9fff]+/g) ?? [];
  for (const run of cjkRuns) {
    const parts = run.split(CJK_SPLIT_RE).map((s) => s.trim()).filter((s) => s.length >= 2);
    for (const part of parts) {
      if (part.length <= 4) {
        push(part);
      } else {
        // 拆出不重叠的 2 字词组 + 首尾 3 字词组，覆盖复合词如 "服务器部署" -> "服务器", "部署"
        const chars = [...part];
        push(chars.slice(0, 3).join(""));
        push(chars.slice(-2).join(""));
        for (let i = 0; i <= chars.length - 2; i += 2) {
          push(chars.slice(i, i + 2).join(""));
        }
        if (chars.length >= 5) {
          push(chars.slice(1, 3).join(""));
          push(chars.slice(2, 4).join(""));
        }
      }
      if (out.length >= 12) return out;
    }
  }
  return out.slice(0, 12);
}

function hitsIn(text: string, term: string): boolean {
  return text.toLowerCase().includes(term.toLowerCase());
}

/** 计算候选文档对核心词集合的覆盖率得分（用于二阶段混合精排）。 */
function keywordCoverageBonus(row: HitRow, keywords: string[]): number {
  if (keywords.length === 0) return 0;
  let matched = 0;
  let titleTagHits = 0;
  const body = row.body ?? "";
  for (const kw of keywords) {
    if (hitsIn(row.title, kw) || hitsIn(row.tags, kw)) {
      matched += 1;
      titleTagHits += 1;
    } else if (hitsIn(row.summary, kw) || hitsIn(body, kw)) {
      matched += 1;
    }
  }
  const ratio = matched / keywords.length;
  const titleRatio = titleTagHits / keywords.length;
  return ratio * 0.65 + titleRatio * 0.45;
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
  const rawScope = optString(v, body, "scope", 80);
  const scope = rawScope !== undefined ? normalizeScope(rawScope) : undefined;
  const rawKinds = body["memory_kinds"];
  let memoryKinds: MemoryKind[] | undefined;
  if (rawKinds !== undefined && rawKinds !== null) {
    if (!Array.isArray(rawKinds)) {
      v.issue("memory_kinds must be an array");
    } else {
      const picked = rawKinds.filter((k): k is MemoryKind => MEMORY_KINDS.includes(k as MemoryKind));
      if (picked.length !== rawKinds.length) v.issue(`memory_kinds must be one of ${MEMORY_KINDS.join(" | ")}`);
      memoryKinds = picked;
    }
  }
  const explicitSince = body["since"] !== undefined && body["since"] !== null && body["since"] !== ""
    ? normalizeIsoBound(body["since"], "start")
    : undefined;
  if (body["since"] !== undefined && body["since"] !== null && body["since"] !== "" && !explicitSince) {
    v.issue("since must be a valid ISO-8601 date/time");
  }
  const explicitUntil = body["until"] !== undefined && body["until"] !== null && body["until"] !== ""
    ? normalizeIsoBound(body["until"], "end")
    : undefined;
  if (body["until"] !== undefined && body["until"] !== null && body["until"] !== "" && !explicitUntil) {
    v.issue("until must be a valid ISO-8601 date/time");
  }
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

  const now = new Date();
  const implicitWindow = !explicitSince && !explicitUntil ? parseTemporalQuery(rawQuery!, now) : null;
  const lexicalQuery = (() => {
    if (!implicitWindow?.matchedText) return rawQuery!;
    const stripped = rawQuery!.replace(implicitWindow.matchedText, " ").replace(/\s+/g, " ").trim();
    return stripped.length >= 2 ? stripped : rawQuery!;
  })();

  const terms = splitTerms(lexicalQuery);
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
  if (scope !== undefined) {
    baseWhere.push("(a.scope = :scope OR a.scope = 'global')");
    baseParams["scope"] = scope;
  }
  if (memoryKinds !== undefined && memoryKinds.length > 0) {
    baseWhere.push(`COALESCE(a.memory_kind, 'world') IN (${memoryKinds.map((_, i) => `:mk${i}`).join(", ")})`);
    memoryKinds.forEach((k, i) => (baseParams[`mk${i}`] = k));
  }
  if (explicitSince !== undefined) {
    baseWhere.push("COALESCE(a.occurred_at, a.updated_at) >= :since_at");
    baseParams["since_at"] = explicitSince;
  }
  if (explicitUntil !== undefined) {
    baseWhere.push("COALESCE(a.occurred_at, a.updated_at) <= :until_at");
    baseParams["until_at"] = explicitUntil;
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

  const queryFts = (clauses: string[], bindParams: Record<string, string | number | null>): HitRow[] =>
    db
      .prepare(
        `SELECT a.seq, a.id, a.team_id, a.type, a.title, a.summary, a.tags, a.visibility, a.status,
                a.current_version, a.updated_at, a.owner_user_id, u.name AS owner_name, a.source,
                a.scope, a.memory_kind, a.occurred_at,
                (SELECT f.body FROM asset_fts f WHERE f.rowid = a.seq) AS body
           FROM asset a JOIN user u ON u.id = a.owner_user_id
          WHERE ${clauses.join(" AND ")}
          ORDER BY (a.status = 'deprecated') ASC, a.updated_at DESC, a.id ASC
          LIMIT :cap`,
      )
      .all(bindParams) as unknown as HitRow[];

  let rows = queryFts([...baseWhere, ...termClauses], params);
  let scoreTerms = terms;
  let usedSoftOr = false;

  // 自然语言长问句（或开启 soft_or）严格 AND 为空时，自动提取高辨识度核心实词跑词法软召回，
  // 让词法信号与语义向量路协同融合，不再让长问句退化为单靠向量盲捞。
  const nlQuery = isNaturalLanguageQuery(lexicalQuery, terms);
  const extractedKeywords = rows.length === 0 && (softOr || nlQuery) ? extractQueryKeywords(lexicalQuery) : [];

  // ---- 向量路（O-9）：KNN overfetch 后在同一 SQL 里过权限/状态/过期/团队/类型/标签 ----
  if (queryVector !== undefined && (!vecAvailable(db) || !vecTableExists(db))) {
    // 调用方显式带了向量，说明它期望语义路存在；静默退化会掩盖「没装扩展 / 没建索引」的事实
    throw invalid("vector search is not enabled on this hub (sqlite-vec or embedding index unavailable)");
  }
  let vecRows: (HitRow & { distance: number })[] = [];
  const vecPoolLimit = Math.max(limit * 3, 24);
  if (queryVector !== undefined) {
    // 多分块资产在 embedding_vec 中占多行：先 overfetch，再按 asset_id 去重取最近分块，避免单条长文挤占多个名额或重复计分。
    const knnK = Math.min(Math.max(vecPoolLimit * 4, 48), 256);
    const rawVecRows = db
      .prepare(
        `SELECT a.seq, a.id, a.team_id, a.type, a.title, a.summary, a.tags, a.visibility, a.status,
                a.current_version, a.updated_at, a.owner_user_id, u.name AS owner_name, a.source,
                a.scope, a.memory_kind, a.occurred_at,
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
      if (vecRows.length >= vecPoolLimit) break;
    }
  }

  // 软召回兜底：
  // 1) 自然语言长问句（或开启 soft_or）且严格 AND 0 命中时，用抽取出的核心词跑词法 OR 召回（与向量路双路融合）；
  // 2) 普通多词查询开启 soft_or 且严格 AND 与向量路均为空时，用原词 OR 兜底。
  if (rows.length === 0) {
    const softTerms =
      extractedKeywords.length >= 2 && (nlQuery || (softOr && vecRows.length === 0))
        ? extractedKeywords
        : softOr && vecRows.length === 0 && terms.length >= 2
          ? terms
          : [];
    if (softTerms.length >= 2) {
      const softClauses: string[] = [];
      const softParams: Record<string, string | number | null> = { ...baseParams, cap: CANDIDATE_CAP };
      softTerms.forEach((kw, i) => {
        if ([...kw].length >= TRIGRAM_MIN) {
          softClauses.push(`a.seq IN (SELECT rowid FROM asset_fts WHERE asset_fts MATCH :smatch${i})`);
          softParams[`smatch${i}`] = ftsPhrase(kw);
        } else {
          softClauses.push(
            `EXISTS (SELECT 1 FROM asset_fts f WHERE f.rowid = a.seq AND
               (f.title LIKE :slike${i} ESCAPE '\\' OR f.summary LIKE :slike${i} ESCAPE '\\'
                OR f.tags LIKE :slike${i} ESCAPE '\\' OR f.body LIKE :slike${i} ESCAPE '\\'))`,
          );
          softParams[`slike${i}`] = `%${escapeLike(kw)}%`;
        }
      });
      rows = queryFts([...baseWhere, `(${softClauses.join(" OR ")})`], softParams);
      if (rows.length > 0) {
        scoreTerms = softTerms;
        usedSoftOr = true;
      }
    }
  }

  // ---- 第 3 路：实体图谱 2-hop 扩散召回（严守 ACCESSIBLE_SQL 权限） ----
  const entityTerms = extractedKeywords.length > 0 ? extractedKeywords : terms;
  const entityRecall = entityGraphRecall(db, principal, {
    terms: entityTerms,
    team_id,
    scope,
    types,
    memory_kinds: memoryKinds,
    limit: Math.max(limit * 2, 16),
  });
  let entityRows: HitRow[] = [];
  if (entityRecall.size > 0) {
    const existingSet = new Set([...rows.map((r) => r.id), ...vecRows.map((r) => r.id)]);
    const extraEntIds = [...entityRecall.entries()]
      .sort((a, b) => b[1].score - a[1].score)
      .map(([id]) => id)
      .filter((id) => !existingSet.has(id))
      .slice(0, 20);
    if (extraEntIds.length > 0) {
      const inPlaceholders = extraEntIds.map((_, i) => `:er${i}`).join(", ");
      const erParams: Record<string, string | number | null> = { ...baseParams, cap: 20 };
      extraEntIds.forEach((id, i) => (erParams[`er${i}`] = id));
      entityRows = queryFts([...baseWhere, `a.id IN (${inPlaceholders})`], erParams);
    }
  }

  // ---- 第 3b 路：知识图谱 1-hop 关联边扩展（relates_to / depends_on / derived_from，严守 ACCESSIBLE_SQL） ----
  const linkNeighborScore = new Map<string, number>();
  const topEntitySeeds = [...entityRecall.entries()]
    .sort((a, b) => b[1].score - a[1].score)
    .slice(0, 6)
    .map(([id]) => id);
  const linkSeedIds = [...new Set([...rows.slice(0, 6).map((r) => r.id), ...topEntitySeeds])];
  let linkRows: HitRow[] = [];
  if (linkSeedIds.length > 0) {
    const seedPh = linkSeedIds.map((_, i) => `:ls${i}`).join(", ");
    const seedParams: Record<string, string | number | null> = {};
    linkSeedIds.forEach((id, i) => (seedParams[`ls${i}`] = id));
    const edges = db
      .prepare(
        `SELECT from_asset_id, to_asset_id, weight
           FROM asset_link
          WHERE relation IN ('relates_to', 'depends_on', 'derived_from')
            AND (from_asset_id IN (${seedPh}) OR to_asset_id IN (${seedPh}))
          ORDER BY weight DESC
          LIMIT 32`,
      )
      .all(seedParams) as unknown as { from_asset_id: string; to_asset_id: string; weight: number }[];
    const seedSet = new Set(linkSeedIds);
    for (const e of edges) {
      const other = seedSet.has(e.from_asset_id) ? e.to_asset_id : e.from_asset_id;
      if (seedSet.has(other)) continue;
      linkNeighborScore.set(other, Math.max(linkNeighborScore.get(other) ?? 0, Number(e.weight ?? 1)));
    }
    const existingAll = new Set([...rows.map((r) => r.id), ...vecRows.map((r) => r.id), ...entityRows.map((r) => r.id)]);
    const extraLinkIds = [...linkNeighborScore.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([id]) => id)
      .filter((id) => !existingAll.has(id))
      .slice(0, 12);
    if (extraLinkIds.length > 0) {
      const ph = extraLinkIds.map((_, i) => `:lr${i}`).join(", ");
      const lrParams: Record<string, string | number | null> = { ...baseParams, cap: 12 };
      extraLinkIds.forEach((id, i) => (lrParams[`lr${i}`] = id));
      linkRows = queryFts([...baseWhere, `a.id IN (${ph})`], lrParams);
    }
  }

  // ---- 第 4 路：自然语言隐式时间窗增益（不硬删无时间旧记忆，但对窗内命中显著提权） ----
  const inTemporalWindow = (row: HitRow): boolean => {
    if (!implicitWindow) return false;
    const ts = row.occurred_at || row.updated_at;
    if (implicitWindow.since && ts < implicitWindow.since) return false;
    if (implicitWindow.until && ts > implicitWindow.until) return false;
    return true;
  };

  // 批量加载候选集的 30 天打开热度、90 天效用反馈与知识图谱替代/冲突信号，驱动排序质量加权
  const candidateIds = [
    ...new Set([
      ...rows.map((r) => r.id),
      ...vecRows.map((r) => r.id),
      ...entityRows.map((r) => r.id),
      ...linkRows.map((r) => r.id),
    ]),
  ];
  const openedMap = opened30dMap(db, candidateIds, now);
  const fbMap = candidateIds.length > 0 ? feedbackScoresByAsset(db, 90, now) : new Map();
  const graphSignals = graphSignalMaps(db, candidateIds, now.toISOString(), principal);
  const multOf = (row: HitRow): number => {
    const baseMult = qualityMultiplier(parseProofCount(row.source), openedMap.get(row.id) ?? 0, fbMap.get(row.id));
    const supMult = graphSignals.supersededBy.has(row.id) ? 0.55 : 1;
    const scopeMult = scope && row.scope === scope && scope !== "global" ? 1.2 : 1;
    const tempMult = implicitWindow ? (inTemporalWindow(row) ? 2.1 : 0.45) : 1;
    const dirMult = row.memory_kind === "directive" ? 1.15 : 1;
    return baseMult * supMult * scopeMult * tempMult * dirMult;
  };
  const softOrDiscount = usedSoftOr ? 0.65 : 1;

  const ranked = rows
    .map((row) => ({
      row,
      score: Math.round(scoreRow(row, scoreTerms) * multOf(row) * softOrDiscount * 100) / 100,
    }))
    .sort(
      (x, y) =>
        y.score - x.score ||
        Number(x.row.status === "deprecated") - Number(y.row.status === "deprecated") ||
        (x.row.updated_at < y.row.updated_at ? 1 : x.row.updated_at > y.row.updated_at ? -1 : 0) ||
        (x.row.id < y.row.id ? -1 : 1),
    );

  // ---- 四路精排融合（FTS + 向量 + 实体 2-hop 扩散 + 时间窗）：纯 FTS 精确查询保持原有单路分数，多路触发走 RRF 精排 ----
  const RRF_K = 60;
  let final: { row: HitRow; score: number }[];
  const useMultiLaneFusion = (queryVector !== undefined && vecRows.length > 0) || entityRows.length > 0 || linkRows.length > 0;
  if (useMultiLaneFusion) {
    const rrf = new Map<string, number>();
    const bump = (rs: HitRow[], weight = 1): void => {
      rs.forEach((row, i) => rrf.set(row.id, (rrf.get(row.id) ?? 0) + weight / (RRF_K + i + 1)));
    };
    const ftsScore = new Map(ranked.map(({ row, score }) => [row.id, score] as const));
    const vecDist = new Map(vecRows.map((row) => [row.id, row.distance] as const));
    const fuseCap = Math.max(limit * 2, 16);
    bump(ranked.slice(0, fuseCap).map((r) => r.row), usedSoftOr ? 0.92 : 1.0);
    if (vecRows.length > 0) bump(vecRows.slice(0, fuseCap), 1.0);

    const all = new Map(ranked.slice(0, fuseCap).map(({ row }) => [row.id, row] as const));
    for (const row of vecRows.slice(0, fuseCap)) all.set(row.id, row);
    for (const row of entityRows) all.set(row.id, row);
    for (const row of linkRows) all.set(row.id, row);

    // 实体图谱路按扩散得分排序注入第 3 路 RRF 票
    const entityRankedRows = [...all.values()]
      .filter((r) => entityRecall.has(r.id))
      .sort((a, b) => (entityRecall.get(b.id)?.score ?? 0) - (entityRecall.get(a.id)?.score ?? 0));
    if (entityRankedRows.length > 0) bump(entityRankedRows.slice(0, fuseCap), 0.72);

    // 知识图谱 1-hop 关联边扩展注入第 3b 路 RRF 票
    const linkRankedRows = [...all.values()]
      .filter((r) => linkNeighborScore.has(r.id))
      .sort((a, b) => (linkNeighborScore.get(b.id) ?? 0) - (linkNeighborScore.get(a.id) ?? 0));
    if (linkRankedRows.length > 0) bump(linkRankedRows.slice(0, fuseCap), 1.15);

    const rerankKeywords = extractedKeywords.length > 0 ? extractedKeywords : scoreTerms;
    final = [...all.values()]
      .map((row) => {
        const baseRrf = rrf.get(row.id) ?? 0;
        const dist = vecDist.get(row.id);
        const simBoost = dist !== undefined ? (1 / (1 + Math.max(0, dist))) * 0.008 : 0;
        const covBoost = keywordCoverageBonus(row, rerankKeywords) * 0.014;
        const raw = (baseRrf + simBoost + covBoost) * multOf(row) * (row.status === "deprecated" ? 0.5 : 1);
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
    const entMatch = entityRecall.get(row.id)?.entities;
    return {
      asset_id: row.id,
      type: row.type as AssetType,
      title: row.title,
      summary: row.summary,
      snippet: snippetOf(row, scoreTerms),
      score,
      version: row.current_version,
      visibility: row.visibility as Visibility,
      owner: { id: row.owner_user_id, name: row.owner_name },
      team_id: row.team_id,
      deprecated: row.status === "deprecated",
      updated_at: row.updated_at,
      scope: row.scope ?? "global",
      memory_kind: (row.memory_kind as MemoryKind | null | undefined) ?? null,
      occurred_at: row.occurred_at ?? null,
      ...(entMatch && entMatch.length > 0 ? { matched_entities: entMatch } : {}),
      ...(sup ? { superseded_by: sup } : {}),
      ...(con > 0 ? { contradicts_count: con } : {}),
    };
  });
  return { hits };
}
