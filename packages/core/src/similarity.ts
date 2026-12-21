import type { SimilarAssetWarning, Visibility } from "@cinlan/knowledge-sdk";
import { accessibleParams, ACCESSIBLE_SQL, NOT_EXPIRED_SQL, type Principal } from "./access.js";
import type { Db } from "./db.js";
import { vecAvailable } from "./db.js";
import { vecTableExists } from "./embedding.js";
import { nowIso } from "./ids.js";

/**
 * 写入 / 共享前语义查重与潜在冲突预检（警告不阻断）：
 * - 零外部依赖的双语词元 / CJK 二元组 Jaccard 相似度（始终可用）；
 * - 若启用了 sqlite-vec 且存在可用向量（传入或资产已有），叠加余弦相似度取更强信号；
 * - 区分「高度相似重复（near_duplicate）」与「同题异述疑似冲突（possible_conflict）」。
 */

const STOP_WORDS = new Set([
  "the", "and", "for", "with", "that", "this", "from", "are", "was", "were", "have", "has", "not", "but",
  "的", "了", "在", "是", "和", "与", "及", "对", "将", "为", "由", "按", "后", "前", "中", "上", "下",
]);

function tokenize(text: string): Set<string> {
  const out = new Set<string>();
  const clean = text.toLowerCase().replace(/[`*_#>\[\]()|~"'“”‘’，。、；：！？!?,.:\-/\\]+/g, " ");
  // 英文 / 数字词元
  for (const m of clean.matchAll(/[a-z0-9]{2,}/g)) {
    const w = m[0];
    if (!STOP_WORDS.has(w)) out.add(w);
  }
  // CJK 连续段切 2-gram（兼顾中文词组与短标题）
  for (const m of clean.matchAll(/[\u4e00-\u9fff]{2,}/g)) {
    const seg = m[0];
    if (seg.length === 2) {
      out.add(seg);
    } else {
      for (let i = 0; i < seg.length - 1; i++) {
        out.add(seg.slice(i, i + 2));
      }
    }
  }
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  for (const t of small) {
    if (big.has(t)) inter++;
  }
  const union = a.size + b.size - inter;
  return union === 0 ? 0 : inter / union;
}

export interface SimilarScanInput {
  team_id: string;
  exclude_id?: string;
  title: string;
  content: string;
  summary?: string;
  tags?: string[];
  query_embedding?: number[];
  limit?: number;
}

interface CandidateRow {
  id: string;
  title: string;
  summary: string;
  visibility: string;
  content: string;
}

export function findSimilarAssets(
  db: Db,
  principal: Principal,
  input: SimilarScanInput,
): SimilarAssetWarning[] {
  const limit = Math.min(Math.max(input.limit ?? 3, 1), 10);
  const titleTokens = tokenize(input.title);
  const bodyTokens = tokenize(`${input.summary ?? ""} ${input.content.slice(0, 2400)}`);
  if (titleTokens.size === 0 && bodyTokens.size === 0) return [];

  const params: Record<string, string | number | null> = {
    ...accessibleParams(principal),
    team_id: input.team_id,
    now: nowIso(),
    exclude_id: input.exclude_id ?? "",
  };

  const candidates = db
    .prepare(
      `SELECT a.id, a.title, a.summary, a.visibility, v.content
         FROM asset a
         JOIN asset_version v ON v.asset_id = a.id AND v.version = a.current_version
        WHERE ${ACCESSIBLE_SQL}
          AND a.team_id = :team_id
          AND a.status = 'active'
          AND a.id != :exclude_id
          AND ${NOT_EXPIRED_SQL}
        ORDER BY a.updated_at DESC
        LIMIT 200`,
    )
    .all(params) as unknown as CandidateRow[];

  if (candidates.length === 0) return [];

  // 可选向量余弦相似度补充（若 vec0 已就绪且拿得到查询向量）
  const vecSimById = new Map<string, number>();
  let qvBuf: Buffer | null = null;
  if (input.query_embedding && input.query_embedding.length > 0) {
    qvBuf = Buffer.from(new Float32Array(input.query_embedding).buffer);
  } else if (input.exclude_id && vecAvailable(db) && vecTableExists(db)) {
    const existing = db
      .prepare(
        `SELECT ev.embedding AS emb
           FROM embedding_chunk ec
           JOIN asset a ON a.id = ec.asset_id AND ec.version = a.current_version
           JOIN embedding_vec ev ON ev.rowid = ec.id
          WHERE ec.asset_id = ?
          LIMIT 1`,
      )
      .get(input.exclude_id) as { emb?: Uint8Array } | undefined;
    if (existing?.emb && existing.emb.byteLength > 0) {
      qvBuf = Buffer.from(existing.emb);
    }
  }

  if (qvBuf !== null && vecAvailable(db) && vecTableExists(db)) {
    try {
      const vecRows = db
        .prepare(
          `SELECT a.id, v.distance AS distance
             FROM (SELECT rowid, distance FROM embedding_vec WHERE embedding MATCH :qv AND k = CAST(24 AS INTEGER)) v
             JOIN embedding_chunk ec ON ec.id = v.rowid
             JOIN asset a ON a.id = ec.asset_id
            WHERE ec.version = a.current_version
              AND a.team_id = :team_id
              AND a.status = 'active'
              AND a.id != :exclude_id
              AND ${ACCESSIBLE_SQL}
              AND ${NOT_EXPIRED_SQL}`,
        )
        .all({ ...params, qv: qvBuf }) as unknown as { id: string; distance: number }[];
      for (const r of vecRows) {
        const sim = Math.max(0, Math.min(1, 1 - Number(r.distance)));
        vecSimById.set(r.id, sim);
      }
    } catch {
      // 向量维度不匹配等非致命异常时优雅退回词面检测
    }
  }

  const hits: SimilarAssetWarning[] = [];
  for (const row of candidates) {
    const tSim = jaccard(titleTokens, tokenize(row.title));
    const bSim = jaccard(bodyTokens, tokenize(`${row.summary} ${row.content.slice(0, 2400)}`));
    const lexSim = titleTokens.size > 0 && bodyTokens.size > 0 ? tSim * 0.52 + bSim * 0.48 : Math.max(tSim, bSim);
    const vecSim = vecSimById.get(row.id) ?? 0;
    const combined = Math.max(lexSim, vecSim >= 0.78 ? vecSim * 0.96 : 0);

    let reason: SimilarAssetWarning["reason"] | null = null;
    if (combined >= 0.68 || (tSim >= 0.78 && bSim >= 0.45)) {
      reason = "near_duplicate";
    } else if ((tSim >= 0.6 && bSim < 0.45) || (combined >= 0.48 && combined < 0.68)) {
      reason = "possible_conflict";
    }

    if (reason !== null) {
      hits.push({
        asset_id: row.id,
        title: row.title,
        visibility: row.visibility as Visibility,
        similarity: Math.round(Math.max(combined, tSim * 0.85) * 100) / 100,
        reason,
      });
    }
  }

  hits.sort((a, b) => b.similarity - a.similarity || (a.asset_id < b.asset_id ? -1 : 1));
  return hits.slice(0, limit);
}
