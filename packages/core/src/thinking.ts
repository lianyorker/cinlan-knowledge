import type {
  DecisionModel,
  DecisionStrategy,
  GuardFinding,
  Hypothesis,
  HypothesisPath,
  HypothesisStatus,
  Trajectory,
  TrajectoryOutcome,
} from "@cinlan/knowledge-sdk";
import type { Db } from "./db.js";
import type { Principal } from "./access.js";
import { createAsset } from "./asset.js";
import { forbidden, invalid, notFound } from "./errors.js";
import { scanMemoryGuard } from "./guard.js";
import { isSlug, newId, nowIso } from "./ids.js";
import { requireTeamRole, resolveTeam, teamRole } from "./meta.js";
import { normalizeScope } from "./pages.js";
import { optBool, optInt, optOneOf, optString, reqString, Validator } from "./validate.js";

/**
 * 自主思考大脑核心存储与匹配引擎（v3.0）：
 * 100% 领域无关：适用于攻防演练、工程排障、系统架构、研发协作、研究推演等任何场景。
 * - `Trajectory`（推理轨迹）：沉淀目标、前提、方法、成败与负约束；
 * - `DecisionModel`（决策模型）：从多条轨迹归纳出的“前提 → 策略分支 → 反模式”抽象树；
 * - `Hypothesis`（主动假设）：后台 Dreaming 发现的盲区与备选路径（支持验证闭环回流记忆）；
 * - 严守多租户与私有边界：私有轨迹/私有假设仅所有者可见，团队决策模型与团队假设永不摄取他人私有数据。
 */

const OUTCOMES: readonly TrajectoryOutcome[] = ["success", "failure", "partial"];
const DECISION_STATUSES = ["active", "superseded", "archived"] as const;
const HYPOTHESIS_STATUSES: readonly HypothesisStatus[] = ["open", "validated", "rejected", "dismissed"];

interface TrajectoryRow {
  id: string;
  team_id: string;
  scope: string;
  actor_user_id: string;
  actor_agent_id: string | null;
  goal: string;
  approach: string;
  preconditions: string;
  outcome: TrajectoryOutcome;
  lessons: string;
  constraints_json: string;
  tags_json: string;
  related_assets: string;
  visibility: "private" | "team";
  status: "active" | "archived";
  created_at: string;
}

interface DecisionRow {
  id: string;
  team_id: string;
  scope: string;
  slug: string;
  title: string;
  domain_tags: string;
  preconditions: string;
  strategies_json: string;
  anti_patterns: string;
  confidence: number;
  evidence_count: number;
  status: "active" | "superseded" | "archived";
  created_by: string;
  created_at: string;
  updated_at: string;
}

interface HypothesisRow {
  id: string;
  team_id: string;
  scope: string;
  title: string;
  problem_pattern: string;
  reasoning: string;
  suggested_paths: string;
  novelty_score: number;
  confidence: number;
  status: HypothesisStatus;
  visibility: "private" | "team";
  source_ids: string;
  created_by: string;
  validated_note: string | null;
  created_at: string;
  updated_at: string;
}

function parseJsonArray<T>(raw: string): T[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

function cleanStringList(raw: unknown, maxItems: number, maxLen: number): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const s = item.trim().slice(0, maxLen);
    if (!s || seen.has(s)) continue;
    seen.add(s);
    out.push(s);
    if (out.length >= maxItems) break;
  }
  return out;
}

function toTrajectory(r: TrajectoryRow): Trajectory {
  return {
    id: r.id,
    team_id: r.team_id,
    scope: r.scope,
    actor_user_id: r.actor_user_id,
    actor_agent_id: r.actor_agent_id,
    goal: r.goal,
    approach: r.approach,
    preconditions: r.preconditions,
    outcome: r.outcome,
    lessons: r.lessons,
    constraints: parseJsonArray<string>(r.constraints_json),
    tags: parseJsonArray<string>(r.tags_json),
    related_asset_ids: parseJsonArray<string>(r.related_assets),
    visibility: r.visibility,
    status: r.status,
    created_at: r.created_at,
  };
}

function toDecisionModel(r: DecisionRow): DecisionModel {
  return {
    id: r.id,
    team_id: r.team_id,
    scope: r.scope,
    slug: r.slug,
    title: r.title,
    domain_tags: parseJsonArray<string>(r.domain_tags),
    preconditions: r.preconditions,
    strategies: parseJsonArray<DecisionStrategy>(r.strategies_json),
    anti_patterns: parseJsonArray<string>(r.anti_patterns),
    confidence: Number(r.confidence),
    evidence_count: Number(r.evidence_count),
    status: r.status,
    created_by: r.created_by,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

function toHypothesis(r: HypothesisRow): Hypothesis {
  return {
    id: r.id,
    team_id: r.team_id,
    scope: r.scope,
    title: r.title,
    problem_pattern: r.problem_pattern,
    reasoning: r.reasoning,
    suggested_paths: parseJsonArray<HypothesisPath>(r.suggested_paths),
    novelty_score: Number(r.novelty_score),
    confidence: Number(r.confidence),
    status: r.status,
    visibility: r.visibility,
    source_ids: parseJsonArray<string>(r.source_ids),
    created_by: r.created_by,
    validated_note: r.validated_note,
    created_at: r.created_at,
    updated_at: r.updated_at,
  };
}

// ---------------------------------------------------------------------------
// 1. Trajectories（任务推理轨迹）
// ---------------------------------------------------------------------------

export function recordTrajectory(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): { trajectory: Trajectory; warnings?: { guard?: GuardFinding[] } } {
  const v = new Validator();
  const goal = reqString(v, body, "goal", 300);
  const approach = reqString(v, body, "approach", 4000);
  const preconditions = optString(v, body, "preconditions", 1200) ?? "";
  const outcome = optOneOf(v, body, "outcome", OUTCOMES);
  if (!outcome) v.issue("outcome must be success | failure | partial");
  const lessons = optString(v, body, "lessons", 2400) ?? "";
  const visibility = optOneOf(v, body, "visibility", ["private", "team"] as const) ?? "private";
  v.done();

  const team = resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
  requireTeamRole(db, team.id, principal.user.id, "member");
  const scope = normalizeScope(body["scope"]);
  const constraints = cleanStringList(body["constraints"], 12, 240);
  const tags = cleanStringList(body["tags"], 12, 32).map((t) => t.toLowerCase());
  const related = cleanStringList(body["related_asset_ids"], 16, 64);

  const guard = scanMemoryGuard(`${goal}\n${preconditions}\n${approach}\n${lessons}\n${constraints.join("\n")}`);
  const id = newId("trj");
  const now = nowIso();

  db.prepare(
    `INSERT INTO trajectory (id, team_id, scope, actor_user_id, actor_agent_id, goal, approach, preconditions,
                             outcome, lessons, constraints_json, tags_json, related_assets, visibility, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
  ).run(
    id,
    team.id,
    scope,
    principal.user.id,
    principal.agent?.id ?? null,
    goal,
    approach,
    preconditions,
    outcome!,
    lessons,
    JSON.stringify(constraints),
    JSON.stringify(tags),
    JSON.stringify(related),
    visibility,
    now,
  );

  const row = db.prepare("SELECT * FROM trajectory WHERE id = ?").get(id) as unknown as TrajectoryRow;
  return {
    trajectory: toTrajectory(row),
    ...(guard.length > 0 ? { warnings: { guard } } : {}),
  };
}

export function listTrajectories(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): { trajectories: Trajectory[] } {
  const v = new Validator();
  const scope = optString(v, body, "scope", 80)?.toLowerCase();
  const outcome = optOneOf(v, body, "outcome", OUTCOMES);
  const limit = optInt(v, body, "limit", 1, 100) ?? 30;
  v.done();

  const team = resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
  requireTeamRole(db, team.id, principal.user.id, "member");

  const where = ["team_id = :team_id", "status = 'active'", "(visibility = 'team' OR actor_user_id = :uid)"];
  const params: Record<string, string | number | null> = {
    team_id: team.id,
    uid: principal.user.id,
    limit,
  };
  if (scope) {
    where.push("(scope = :scope OR scope = 'global')");
    params["scope"] = scope;
  }
  if (outcome) {
    where.push("outcome = :outcome");
    params["outcome"] = outcome;
  }

  const rows = db
    .prepare(`SELECT * FROM trajectory WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT :limit`)
    .all(params) as unknown as TrajectoryRow[];

  return { trajectories: rows.map(toTrajectory) };
}

// ---------------------------------------------------------------------------
// 2. Decision Models（抽象策略与决策演化树）
// ---------------------------------------------------------------------------

function normalizeStrategies(raw: unknown): DecisionStrategy[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw invalid("invalid argument", ["strategies must be a non-empty array"]);
  }
  const out: DecisionStrategy[] = [];
  for (const item of raw.slice(0, 8)) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const name = typeof o["name"] === "string" ? o["name"].trim().slice(0, 120) : "";
    const when = typeof o["when"] === "string" ? o["when"].trim().slice(0, 300) : "";
    const steps = cleanStringList(o["steps"], 10, 260);
    const expected = typeof o["expected_signal"] === "string" ? o["expected_signal"].trim().slice(0, 240) : undefined;
    if (!name || steps.length === 0) continue;
    out.push({ name, when, steps, ...(expected ? { expected_signal: expected } : {}) });
  }
  if (out.length === 0) throw invalid("invalid argument", ["strategies must contain at least one valid strategy"]);
  return out;
}

export function listDecisionModels(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): { decisions: DecisionModel[] } {
  const v = new Validator();
  const scope = optString(v, body, "scope", 80)?.toLowerCase();
  const status = optOneOf(v, body, "status", DECISION_STATUSES);
  const limit = optInt(v, body, "limit", 1, 100) ?? 30;
  v.done();

  const team = resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
  requireTeamRole(db, team.id, principal.user.id, "member");

  const where = ["team_id = :team_id"];
  const params: Record<string, string | number | null> = { team_id: team.id, limit };
  if (scope) {
    where.push("(scope = :scope OR scope = 'global')");
    params["scope"] = scope;
  }
  if (status) {
    where.push("status = :status");
    params["status"] = status;
  } else {
    where.push("status != 'archived'");
  }

  const rows = db
    .prepare(`SELECT * FROM decision_model WHERE ${where.join(" AND ")} ORDER BY confidence DESC, updated_at DESC LIMIT :limit`)
    .all(params) as unknown as DecisionRow[];

  return { decisions: rows.map(toDecisionModel) };
}

export function upsertDecisionModel(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): { decision: DecisionModel; created: boolean } {
  const v = new Validator();
  const slug = reqString(v, body, "slug", 64);
  if (slug && !isSlug(slug)) v.issue("slug must be a valid lowercase slug");
  const title = reqString(v, body, "title", 140);
  const preconditions = reqString(v, body, "preconditions", 1200);
  const status = optOneOf(v, body, "status", DECISION_STATUSES) ?? "active";
  v.done();

  const team = resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
  requireTeamRole(db, team.id, principal.user.id, "admin");
  const scope = normalizeScope(body["scope"]);
  const strategies = normalizeStrategies(body["strategies"]);
  const domainTags = cleanStringList(body["domain_tags"], 12, 32).map((t) => t.toLowerCase());
  const antiPatterns = cleanStringList(body["anti_patterns"], 12, 280);
  const rawConf = typeof body["confidence"] === "number" && Number.isFinite(body["confidence"]) ? body["confidence"] : 0.72;
  const confidence = Math.round(Math.max(0.1, Math.min(0.99, rawConf)) * 100) / 100;
  const now = nowIso();

  const existing = db
    .prepare("SELECT * FROM decision_model WHERE team_id = ? AND scope = ? AND slug = ?")
    .get(team.id, scope, slug) as unknown as DecisionRow | undefined;

  if (existing) {
    db.prepare(
      `UPDATE decision_model
          SET title = ?, domain_tags = ?, preconditions = ?, strategies_json = ?, anti_patterns = ?,
              confidence = ?, evidence_count = evidence_count + 1, status = ?, updated_at = ?
        WHERE id = ?`,
    ).run(
      title,
      JSON.stringify(domainTags),
      preconditions,
      JSON.stringify(strategies),
      JSON.stringify(antiPatterns),
      confidence,
      status,
      now,
      existing.id,
    );
    const updated = db.prepare("SELECT * FROM decision_model WHERE id = ?").get(existing.id) as unknown as DecisionRow;
    return { decision: toDecisionModel(updated), created: false };
  }

  const id = newId("dec");
  db.prepare(
    `INSERT INTO decision_model (id, team_id, scope, slug, title, domain_tags, preconditions, strategies_json,
                                 anti_patterns, confidence, evidence_count, status, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
  ).run(
    id,
    team.id,
    scope,
    slug,
    title,
    JSON.stringify(domainTags),
    preconditions,
    JSON.stringify(strategies),
    JSON.stringify(antiPatterns),
    confidence,
    status,
    principal.user.id,
    now,
    now,
  );
  const row = db.prepare("SELECT * FROM decision_model WHERE id = ?").get(id) as unknown as DecisionRow;
  return { decision: toDecisionModel(row), created: true };
}

// ---------------------------------------------------------------------------
// 3. Proactive Hypotheses（后台自主假设与验证闭环）
// ---------------------------------------------------------------------------

export function listHypotheses(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): { hypotheses: Hypothesis[] } {
  const v = new Validator();
  const scope = optString(v, body, "scope", 80)?.toLowerCase();
  const status = optOneOf(v, body, "status", HYPOTHESIS_STATUSES);
  const limit = optInt(v, body, "limit", 1, 100) ?? 30;
  v.done();

  const team = resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
  requireTeamRole(db, team.id, principal.user.id, "member");

  const where = ["team_id = :team_id", "(visibility = 'team' OR created_by = :uid)"];
  const params: Record<string, string | number | null> = {
    team_id: team.id,
    uid: principal.user.id,
    limit,
  };
  if (scope) {
    where.push("(scope = :scope OR scope = 'global')");
    params["scope"] = scope;
  }
  if (status) {
    where.push("status = :status");
    params["status"] = status;
  }

  const rows = db
    .prepare(`SELECT * FROM hypothesis WHERE ${where.join(" AND ")} ORDER BY (status = 'open') DESC, novelty_score DESC, updated_at DESC LIMIT :limit`)
    .all(params) as unknown as HypothesisRow[];

  return { hypotheses: rows.map(toHypothesis) };
}

export function createHypothesisRecord(
  db: Db,
  principal: Principal,
  input: {
    team_id: string;
    scope: string;
    title: string;
    problem_pattern: string;
    reasoning: string;
    suggested_paths: HypothesisPath[];
    novelty_score?: number;
    confidence?: number;
    visibility: "private" | "team";
    source_ids?: string[];
  },
): Hypothesis {
  const id = newId("hyp");
  const now = nowIso();
  const novelty = Math.round(Math.max(0.1, Math.min(0.99, input.novelty_score ?? 0.72)) * 100) / 100;
  const conf = Math.round(Math.max(0.1, Math.min(0.99, input.confidence ?? 0.64)) * 100) / 100;

  db.prepare(
    `INSERT INTO hypothesis (id, team_id, scope, title, problem_pattern, reasoning, suggested_paths,
                             novelty_score, confidence, status, visibility, source_ids, created_by,
                             validated_note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, NULL, ?, ?)`,
  ).run(
    id,
    input.team_id,
    normalizeScope(input.scope),
    input.title.trim().slice(0, 140),
    input.problem_pattern.trim().slice(0, 400),
    input.reasoning.trim().slice(0, 2400),
    JSON.stringify(input.suggested_paths.slice(0, 5)),
    novelty,
    conf,
    input.visibility,
    JSON.stringify((input.source_ids ?? []).slice(0, 12)),
    principal.user.id,
    now,
    now,
  );
  const row = db.prepare("SELECT * FROM hypothesis WHERE id = ?").get(id) as unknown as HypothesisRow;
  return toHypothesis(row);
}

export function resolveHypothesis(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): { hypothesis: Hypothesis; promoted_asset_id?: string } {
  const v = new Validator();
  const hypothesisId = reqString(v, body, "hypothesis_id", 64);
  const status = optOneOf(v, body, "status", ["validated", "rejected", "dismissed"] as const);
  if (!status) v.issue("status must be validated | rejected | dismissed");
  const note = optString(v, body, "note", 1000) ?? "";
  const promoteMemory = optBool(v, body, "promote_memory") ?? true;
  v.done();

  const row = db.prepare("SELECT * FROM hypothesis WHERE id = ?").get(hypothesisId) as unknown as HypothesisRow | undefined;
  if (!row) throw notFound("hypothesis not found");

  const role = teamRole(db, row.team_id, principal.user.id);
  if (role === "none") throw notFound("hypothesis not found");
  if (row.visibility === "private" && row.created_by !== principal.user.id) {
    throw notFound("hypothesis not found");
  }
  if (row.visibility === "team" && role !== "admin" && row.created_by !== principal.user.id) {
    throw forbidden("team admin or hypothesis creator required");
  }

  const now = nowIso();
  db.prepare("UPDATE hypothesis SET status = ?, validated_note = ?, updated_at = ? WHERE id = ?").run(
    status!,
    note || null,
    now,
    row.id,
  );

  let promotedAssetId: string | undefined;
  if (status === "validated" && promoteMemory) {
    const paths = parseJsonArray<HypothesisPath>(row.suggested_paths);
    const md = [
      `# 已实证假设：${row.title}`,
      "",
      `- **问题模式**：${row.problem_pattern}`,
      `- **推演逻辑**：${row.reasoning}`,
      ...(paths.length > 0
        ? [
            "",
            "## 验证通过的替代路径",
            ...paths.map((p, i) => `${i + 1}. **${p.title}** — ${p.rationale}（验证方式：${p.verification}）`),
          ]
        : []),
      ...(note ? ["", `## 实证结论`, note] : []),
    ].join("\n");
    const created = createAsset(
      db,
      principal,
      row.team_id,
      {
        type: "memory",
        title: `[实证假设] ${row.title}`.slice(0, 120),
        summary: (note || row.reasoning).slice(0, 220),
        content: md,
        tags: ["validated-hypothesis"],
        layer: "atom",
        scope: row.scope,
        memory_kind: "experience",
        deduplicate: true,
      },
      { origin: "tool" },
    );
    promotedAssetId = created.asset.id;
  }

  const updated = db.prepare("SELECT * FROM hypothesis WHERE id = ?").get(row.id) as unknown as HypothesisRow;
  return {
    hypothesis: toHypothesis(updated),
    ...(promotedAssetId ? { promoted_asset_id: promotedAssetId } : {}),
  };
}

// ---------------------------------------------------------------------------
// 4. 主动思考上下文匹配（供 Active Context Compiler 零延迟投喂）
// ---------------------------------------------------------------------------

function tokenizeTerms(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.toLowerCase().matchAll(/[a-z0-9_.:-]{2,32}|[\u4e00-\u9fff]{2,6}/g)) {
    out.add(m[0]!);
    if (out.size >= 24) break;
  }
  return [...out];
}

function overlapScore(terms: string[], haystack: string): number {
  if (terms.length === 0) return 0;
  const low = haystack.toLowerCase();
  let hits = 0;
  for (const t of terms) {
    if (low.includes(t)) hits++;
  }
  return hits / Math.min(terms.length, 6);
}

/** 根据当前任务与作用域，快速匹配最相关的抽象决策模型与开放盲区假设（严守私有/团队隔离）。 */
export function matchProactiveIntelligence(
  db: Db,
  principal: Principal,
  opts: { team_id: string; scope: string; task: string; maxDecisions?: number; maxHypotheses?: number },
): { decisions: DecisionModel[]; hypotheses: Hypothesis[] } {
  const terms = tokenizeTerms(opts.task);
  const scope = normalizeScope(opts.scope);

  const decRows = db
    .prepare(
      `SELECT * FROM decision_model
        WHERE team_id = ? AND status = 'active' AND (scope = ? OR scope = 'global')
        ORDER BY (scope = ?) DESC, confidence DESC, evidence_count DESC
        LIMIT 24`,
    )
    .all(opts.team_id, scope, scope) as unknown as DecisionRow[];

  const scoredDecisions = decRows
    .map((r) => {
      const m = toDecisionModel(r);
      const hay = `${m.title} ${m.preconditions} ${m.domain_tags.join(" ")} ${m.strategies.map((s) => `${s.name} ${s.when}`).join(" ")}`;
      const score = (terms.length > 0 ? overlapScore(terms, hay) * 2.0 : 0.5) + m.confidence * 0.4 + (m.scope === scope ? 0.3 : 0);
      return { m, score, matched: terms.length === 0 || overlapScore(terms, hay) > 0 };
    })
    .filter((x) => x.matched)
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.maxDecisions ?? 2)
    .map((x) => x.m);

  const hypRows = db
    .prepare(
      `SELECT * FROM hypothesis
        WHERE team_id = ? AND status = 'open'
          AND (visibility = 'team' OR created_by = ?)
          AND (scope = ? OR scope = 'global')
        ORDER BY (scope = ?) DESC, novelty_score DESC, updated_at DESC
        LIMIT 24`,
    )
    .all(opts.team_id, principal.user.id, scope, scope) as unknown as HypothesisRow[];

  const scoredHypotheses = hypRows
    .map((r) => {
      const h = toHypothesis(r);
      const hay = `${h.title} ${h.problem_pattern} ${h.reasoning} ${h.suggested_paths.map((p) => `${p.title} ${p.rationale}`).join(" ")}`;
      const score = (terms.length > 0 ? overlapScore(terms, hay) * 2.0 : 0.5) + h.novelty_score * 0.4 + (h.scope === scope ? 0.3 : 0);
      return { h, score, matched: terms.length === 0 || overlapScore(terms, hay) > 0 };
    })
    .filter((x) => x.matched)
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.maxHypotheses ?? 2)
    .map((x) => x.h);

  return { decisions: scoredDecisions, hypotheses: scoredHypotheses };
}
