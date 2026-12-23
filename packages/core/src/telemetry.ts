import type { IngestionTrendPoint, LlmLogEntry } from "@cinlan/knowledge-sdk";
import type { Db } from "./db.js";
import { accessibleParams, ACCESSIBLE_SQL, NOT_EXPIRED_SQL } from "./access.js";
import type { Principal } from "./access.js";
import { redactSecrets } from "./guard.js";
import { newId, nowIso } from "./ids.js";
import { requireTeamRole, resolveTeam } from "./meta.js";
import { optBool, optInt, optString, Validator } from "./validate.js";

/**
 * 认知大脑可观测性：
 * 1. LLM / 向量请求调用日志（严格只落元数据，报错自动脱敏任何密钥，上限自动滚动保留最近 2000 条）；
 * 2. 团队记忆摄入趋势与认识论构成统计（严格按 `ACCESSIBLE_SQL` 过滤，不泄露任何不可见资产）。
 */

const LLM_LOG_RETENTION = 2000;

export interface RecordLlmLogInput {
  team_id?: string | null;
  operation: string;
  provider: string;
  model: string;
  ok: boolean;
  latency_ms: number;
  prompt_chars?: number;
  response_chars?: number;
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  error?: string | null;
}

export function recordLlmLog(db: Db, input: RecordLlmLogInput): string {
  const id = newId("llm");
  const now = nowIso();
  const safeErr = input.error ? redactSecrets(input.error).slice(0, 320) : null;
  try {
    db.prepare(
      `INSERT INTO llm_log (id, team_id, operation, provider, model, ok, latency_ms,
                            prompt_chars, response_chars, prompt_tokens, completion_tokens, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      id,
      input.team_id ?? null,
      input.operation.slice(0, 64),
      input.provider.slice(0, 40),
      input.model.slice(0, 120),
      input.ok ? 1 : 0,
      Math.max(0, Math.round(input.latency_ms)),
      Math.max(0, Math.round(input.prompt_chars ?? 0)),
      Math.max(0, Math.round(input.response_chars ?? 0)),
      input.prompt_tokens ?? null,
      input.completion_tokens ?? null,
      safeErr,
      now,
    );
    // 定期滚动裁剪防止表无限膨胀
    db.prepare(
      `DELETE FROM llm_log WHERE id IN (
         SELECT id FROM llm_log ORDER BY created_at DESC LIMIT -1 OFFSET ?
       )`,
    ).run(LLM_LOG_RETENTION);
  } catch {
    // 遥测写入失败绝不中断主链路
  }
  return id;
}

export function listLlmLogs(
  db: Db,
  body: Record<string, unknown>,
): {
  logs: LlmLogEntry[];
  summary: { total: number; ok: number; failed: number; avg_latency_ms: number; total_tokens: number };
} {
  const v = new Validator();
  const limit = optInt(v, body, "limit", 1, 200) ?? 60;
  const operation = optString(v, body, "operation", 64);
  const onlyErrors = optBool(v, body, "only_errors") ?? false;
  v.done();

  const where: string[] = [];
  const params: Record<string, string | number | null> = { limit };
  if (operation) {
    where.push("operation = :op");
    params["op"] = operation;
  }
  if (onlyErrors) {
    where.push("ok = 0");
  }
  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";

  const rows = db
    .prepare(`SELECT * FROM llm_log ${whereSql} ORDER BY created_at DESC LIMIT :limit`)
    .all(params) as unknown as {
    id: string;
    team_id: string | null;
    operation: string;
    provider: string;
    model: string;
    ok: number;
    latency_ms: number;
    prompt_chars: number;
    response_chars: number;
    prompt_tokens: number | null;
    completion_tokens: number | null;
    error: string | null;
    created_at: string;
  }[];

  const agg = db
    .prepare(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN ok = 1 THEN 1 ELSE 0 END) AS ok_n,
              SUM(CASE WHEN ok = 0 THEN 1 ELSE 0 END) AS fail_n,
              COALESCE(AVG(latency_ms), 0) AS avg_ms,
              COALESCE(SUM(COALESCE(prompt_tokens, 0) + COALESCE(completion_tokens, 0)), 0) AS tokens
         FROM llm_log ${whereSql}`,
    )
    .get(operation ? { op: operation } : {}) as {
    total: number;
    ok_n: number | null;
    fail_n: number | null;
    avg_ms: number;
    tokens: number;
  };

  return {
    logs: rows.map((r) => ({
      id: r.id,
      team_id: r.team_id,
      operation: r.operation,
      provider: r.provider,
      model: r.model,
      ok: r.ok === 1,
      latency_ms: Number(r.latency_ms),
      prompt_chars: Number(r.prompt_chars),
      response_chars: Number(r.response_chars),
      prompt_tokens: r.prompt_tokens,
      completion_tokens: r.completion_tokens,
      error: r.error,
      created_at: r.created_at,
    })),
    summary: {
      total: Number(agg.total ?? 0),
      ok: Number(agg.ok_n ?? 0),
      failed: Number(agg.fail_n ?? 0),
      avg_latency_ms: Math.round(Number(agg.avg_ms ?? 0)),
      total_tokens: Number(agg.tokens ?? 0),
    },
  };
}

export function cognitiveTrends(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): {
  days: number;
  points: IngestionTrendPoint[];
  epistemic_totals: { directive: number; world: number; experience: number; observation: number };
  graph_totals: { entities: number; entity_mentions: number; links: number; living_pages: number; dirty_pages: number };
} {
  const v = new Validator();
  const days = optInt(v, body, "days", 1, 90) ?? 30;
  const scope = optString(v, body, "scope", 80)?.toLowerCase();
  v.done();

  const team = resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
  requireTeamRole(db, team.id, principal.user.id, "member");

  const now = new Date();
  const fromDate = new Date(now.getTime() - (days - 1) * 86_400_000);
  const fromIso = new Date(
    Date.UTC(fromDate.getUTCFullYear(), fromDate.getUTCMonth(), fromDate.getUTCDate(), 0, 0, 0, 0),
  ).toISOString();

  const where = [
    "a.team_id = :team_id",
    ACCESSIBLE_SQL,
    "a.status IN ('active', 'deprecated')",
    NOT_EXPIRED_SQL,
  ];
  const params: Record<string, string | number | null> = {
    ...accessibleParams(principal),
    team_id: team.id,
    now: now.toISOString(),
  };
  if (scope) {
    where.push("a.scope = :scope");
    params["scope"] = scope;
  }

  // 1) 认识论总量构成（仅统计当前主体可读资产）
  const epRows = db
    .prepare(
      `SELECT a.type, COALESCE(a.memory_kind, CASE WHEN a.layer = 'core' THEN 'directive' ELSE 'world' END) AS kind,
              COUNT(*) AS n
         FROM asset a
        WHERE ${where.join(" AND ")}
        GROUP BY a.type, kind`,
    )
    .all(params) as unknown as { type: string; kind: string; n: number }[];

  const epistemic = { directive: 0, world: 0, experience: 0, observation: 0 };
  for (const r of epRows) {
    if (r.type !== "memory") continue;
    const k = r.kind as keyof typeof epistemic;
    if (k in epistemic) epistemic[k] += Number(r.n);
    else epistemic.world += Number(r.n);
  }

  // 2) 每日摄入趋势
  const dayRows = db
    .prepare(
      `SELECT substr(COALESCE(a.occurred_at, a.created_at), 1, 10) AS day,
              a.type,
              COALESCE(a.memory_kind, CASE WHEN a.layer = 'core' THEN 'directive' ELSE 'world' END) AS kind,
              COUNT(*) AS n
         FROM asset a
        WHERE ${where.join(" AND ")} AND COALESCE(a.occurred_at, a.created_at) >= :from_iso
        GROUP BY day, a.type, kind`,
    )
    .all({ ...params, from_iso: fromIso }) as unknown as { day: string; type: string; kind: string; n: number }[];

  const dayMap = new Map<string, IngestionTrendPoint>();
  for (let i = 0; i < days; i++) {
    const d = new Date(fromDate.getTime() + i * 86_400_000).toISOString().slice(0, 10);
    dayMap.set(d, { day: d, total: 0, directive: 0, world: 0, experience: 0, observation: 0, skill: 0, wiki: 0 });
  }
  for (const r of dayRows) {
    const pt = dayMap.get(r.day);
    if (!pt) continue;
    const cnt = Number(r.n);
    pt.total += cnt;
    if (r.type === "skill") pt.skill += cnt;
    else if (r.type === "wiki") pt.wiki += cnt;
    else if (r.type === "memory") {
      if (r.kind === "directive") pt.directive += cnt;
      else if (r.kind === "experience") pt.experience += cnt;
      else if (r.kind === "observation") pt.observation += cnt;
      else pt.world += cnt;
    }
  }

  // 3) 图谱与活页面指标（同样受当前主体可读资产收窄）
  const entAgg = db
    .prepare(
      `SELECT COUNT(DISTINCT em.entity_id) AS entities, COUNT(*) AS mentions
         FROM entity_mention em
         JOIN asset a ON a.id = em.asset_id
        WHERE ${where.join(" AND ")}`,
    )
    .get(params) as { entities: number; mentions: number };

  const accessibleTo = ACCESSIBLE_SQL.replace(/\ba\./g, "b.");
  const linkAgg = db
    .prepare(
      `SELECT COUNT(*) AS n
         FROM asset_link l
         JOIN asset a ON a.id = l.from_asset_id
         JOIN asset b ON b.id = l.to_asset_id
        WHERE l.team_id = :team_id
          AND ${ACCESSIBLE_SQL} AND a.status IN ('active', 'deprecated')
          AND ${accessibleTo} AND b.status IN ('active', 'deprecated')`,
    )
    .get({ ...accessibleParams(principal), team_id: team.id }) as { n: number };

  const pageAgg = db
    .prepare(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN dirty = 1 THEN 1 ELSE 0 END) AS dirty_n
         FROM living_page
        WHERE team_id = ? AND status = 'active' ${scope ? "AND scope = ?" : ""}`,
    )
    .get(...(scope ? [team.id, scope] : [team.id])) as { total: number; dirty_n: number | null };

  return {
    days,
    points: [...dayMap.values()],
    epistemic_totals: epistemic,
    graph_totals: {
      entities: Number(entAgg.entities ?? 0),
      entity_mentions: Number(entAgg.mentions ?? 0),
      links: Number(linkAgg.n ?? 0),
      living_pages: Number(pageAgg.total ?? 0),
      dirty_pages: Number(pageAgg.dirty_n ?? 0),
    },
  };
}
