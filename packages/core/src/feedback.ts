import type { AssetFeedback, FeedbackOutcome, FeedbackSummary } from "@cinlan/knowledge-sdk";
import type { Principal } from "./access.js";
import { getAsset } from "./asset.js";
import type { Db } from "./db.js";
import { newId, nowIso } from "./ids.js";
import { optString, reqOneOf, reqString, Validator } from "./validate.js";

/**
 * 效用反馈（M4）：记录某条记忆在实际会话中的效用（helpful / outdated / wrong）。
 * 读取权即反馈权：只要调用者能读到资产，就能对其给出效用反馈；
 * 不可见资产返回 NOT_FOUND（不泄露存在性）。
 */

const OUTCOMES: readonly FeedbackOutcome[] = ["helpful", "outdated", "wrong"];
const NOTE_MAX_CHARS = 500;

interface FeedbackRow {
  id: string;
  asset_id: string;
  user_id: string;
  agent_id: string | null;
  outcome: string;
  note: string;
  created_at: string;
}

function toFeedback(row: FeedbackRow): AssetFeedback {
  return {
    id: row.id,
    asset_id: row.asset_id,
    user_id: row.user_id,
    agent_id: row.agent_id,
    outcome: row.outcome as FeedbackOutcome,
    note: row.note,
    created_at: row.created_at,
  };
}

export function recordFeedback(
  db: Db,
  actor: Principal,
  body: Record<string, unknown>,
): { feedback: AssetFeedback; summary: FeedbackSummary } {
  const v = new Validator();
  const asset_id = reqString(v, body, "asset_id", 200);
  const outcome = reqOneOf(v, body, "outcome", OUTCOMES);
  const note = optString(v, body, "note", NOTE_MAX_CHARS) ?? "";
  v.done();

  // 必须可读；不可见资产直接 NOT_FOUND
  const asset = getAsset(db, actor, asset_id);

  const row: FeedbackRow = {
    id: newId("fb"),
    asset_id: asset.id,
    user_id: actor.user.id,
    agent_id: actor.agent?.id ?? null,
    outcome,
    note,
    created_at: nowIso(),
  };
  db.prepare(
    `INSERT INTO asset_feedback (id, asset_id, user_id, agent_id, outcome, note, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(row.id, row.asset_id, row.user_id, row.agent_id, row.outcome, row.note, row.created_at);

  return {
    feedback: toFeedback(row),
    summary: feedbackSummary(db, asset.id),
  };
}

/** 汇总单条资产在最近 days 天内的效用反馈。 */
export function feedbackSummary(db: Db, assetId: string, days = 90, now = new Date()): FeedbackSummary {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const rows = db
    .prepare(
      `SELECT outcome, COUNT(*) AS n
         FROM asset_feedback
        WHERE asset_id = ? AND created_at >= ?
        GROUP BY outcome`,
    )
    .all(assetId, since) as unknown as { outcome: string; n: number }[];
  let helpful = 0;
  let outdated = 0;
  let wrong = 0;
  for (const r of rows) {
    if (r.outcome === "helpful") helpful = r.n;
    else if (r.outcome === "outdated") outdated = r.n;
    else if (r.outcome === "wrong") wrong = r.n;
  }
  return { helpful, outdated, wrong, net: helpful - outdated - wrong };
}

/** 批量汇总窗口内全部有反馈记录的资产，供自进化引擎按 asset_id O(1) 查询。 */
export function feedbackScoresByAsset(db: Db, days = 90, now = new Date()): Map<string, FeedbackSummary> {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const rows = db
    .prepare(
      `SELECT asset_id, outcome, COUNT(*) AS n
         FROM asset_feedback
        WHERE created_at >= ?
        GROUP BY asset_id, outcome`,
    )
    .all(since) as unknown as { asset_id: string; outcome: string; n: number }[];
  const map = new Map<string, FeedbackSummary>();
  for (const r of rows) {
    const entry = map.get(r.asset_id) ?? { helpful: 0, outdated: 0, wrong: 0, net: 0 };
    if (r.outcome === "helpful") entry.helpful = r.n;
    else if (r.outcome === "outdated") entry.outdated = r.n;
    else if (r.outcome === "wrong") entry.wrong = r.n;
    entry.net = entry.helpful - entry.outdated - entry.wrong;
    map.set(r.asset_id, entry);
  }
  return map;
}
