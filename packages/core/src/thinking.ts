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
import { writeAudit } from "./audit.js";
import { alreadyExists, forbidden, invalid, notFound } from "./errors.js";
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
  visibility: "private" | "team";
  success_count: number;
  failure_count: number;
  version: number;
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
  verification_spec?: string;
  claimed_by?: string | null;
  claimed_at?: string | null;
  claim_expires_at?: string | null;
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
  const successCount = Number(r.success_count ?? 0);
  const failureCount = Number(r.failure_count ?? 0);
  const total = successCount + failureCount;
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
    visibility: r.visibility === "private" ? "private" : "team",
    success_count: successCount,
    failure_count: failureCount,
    version: Math.max(1, Number(r.version ?? 1)),
    success_rate: total > 0 ? Math.round((successCount / total) * 1000) / 1000 : null,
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
    ...(r.verification_spec ? { verification_spec: r.verification_spec } : {}),
    claimed_by: r.claimed_by ?? null,
    claimed_at: r.claimed_at ?? null,
    claim_expires_at: r.claim_expires_at ?? null,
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
): { trajectory: Trajectory; evolved_decision_ids?: string[]; warnings?: { guard?: GuardFinding[] } } {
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
  const trajectory = toTrajectory(row);
  // v3.1 闭环：新轨迹写入即刻反向校准匹配的策略决策模型胜率、置信度与反模式（严守 private 不污染 team）
  const evolvedDecisionIds = evolveDecisionFromTrajectory(db, principal, trajectory);
  return {
    trajectory,
    ...(evolvedDecisionIds.length > 0 ? { evolved_decision_ids: evolvedDecisionIds } : {}),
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

function normalizeStrategies(raw: unknown, existingStrategies: DecisionStrategy[] = []): DecisionStrategy[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw invalid("invalid argument", ["strategies must be a non-empty array"]);
  }
  const prevByName = new Map(existingStrategies.map((s) => [s.name.trim().toLowerCase(), s]));
  const out: DecisionStrategy[] = [];
  for (const item of raw.slice(0, 8)) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const name = typeof o["name"] === "string" ? o["name"].trim().slice(0, 120) : "";
    const when = typeof o["when"] === "string" ? o["when"].trim().slice(0, 300) : "";
    const steps = cleanStringList(o["steps"], 10, 260);
    const expected = typeof o["expected_signal"] === "string" ? o["expected_signal"].trim().slice(0, 240) : undefined;
    if (!name || steps.length === 0) continue;
    const prev = prevByName.get(name.toLowerCase());
    const sc =
      typeof o["success_count"] === "number" && Number.isInteger(o["success_count"]) && o["success_count"] >= 0
        ? o["success_count"]
        : prev?.success_count;
    const fc =
      typeof o["failure_count"] === "number" && Number.isInteger(o["failure_count"]) && o["failure_count"] >= 0
        ? o["failure_count"]
        : prev?.failure_count;
    out.push({
      name,
      when,
      steps,
      ...(expected ? { expected_signal: expected } : {}),
      ...(sc !== undefined && sc > 0 ? { success_count: sc } : {}),
      ...(fc !== undefined && fc > 0 ? { failure_count: fc } : {}),
    });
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

  const where = ["team_id = :team_id", "(visibility = 'team' OR created_by = :uid)"];
  const params: Record<string, string | number | null> = { team_id: team.id, uid: principal.user.id, limit };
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
  const visibility = optOneOf(v, body, "visibility", ["private", "team"] as const) ?? "team";
  const status = optOneOf(v, body, "status", DECISION_STATUSES) ?? "active";
  v.done();

  const team = resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
  // 团队共享决策树需 TA/SA；个人私有决策树任意团队成员皆可自演化
  requireTeamRole(db, team.id, principal.user.id, visibility === "private" ? "member" : "admin");
  const scope = normalizeScope(body["scope"]);
  const domainTags = cleanStringList(body["domain_tags"], 12, 32).map((t) => t.toLowerCase());
  const antiPatterns = cleanStringList(body["anti_patterns"], 12, 280);
  const rawConf = typeof body["confidence"] === "number" && Number.isFinite(body["confidence"]) ? body["confidence"] : 0.72;
  const confidence = Math.round(Math.max(0.1, Math.min(0.99, rawConf)) * 100) / 100;
  const now = nowIso();

  const existing = db
    .prepare("SELECT * FROM decision_model WHERE team_id = ? AND scope = ? AND slug = ?")
    .get(team.id, scope, slug) as unknown as DecisionRow | undefined;

  if (existing) {
    // 严格隔离：私有模型仅所有者可更新；普通成员不可覆盖团队模型；不可跨可见域静默篡改
    if (existing.visibility === "private" && existing.created_by !== principal.user.id) {
      throw alreadyExists("decision model slug already in use");
    }
    if (existing.visibility === "team" && visibility === "private") {
      throw alreadyExists("decision model slug already in use by team");
    }
    const prevModel = toDecisionModel(existing);
    const strategies = normalizeStrategies(body["strategies"], prevModel.strategies);
    // 保留已有实证反模式（合并去重，不让一次覆盖抹掉历史血泪负约束）
    const mergedAnti = cleanStringList([...antiPatterns, ...prevModel.anti_patterns], 12, 280);
    db.prepare(
      `UPDATE decision_model
          SET title = ?, domain_tags = ?, preconditions = ?, strategies_json = ?, anti_patterns = ?,
              confidence = ?, evidence_count = evidence_count + 1, version = version + 1,
              visibility = ?, status = ?, updated_at = ?
        WHERE id = ?`,
    ).run(
      title,
      JSON.stringify(domainTags),
      preconditions,
      JSON.stringify(strategies),
      JSON.stringify(mergedAnti),
      confidence,
      existing.visibility,
      status,
      now,
      existing.id,
    );
    const updated = db.prepare("SELECT * FROM decision_model WHERE id = ?").get(existing.id) as unknown as DecisionRow;
    return { decision: toDecisionModel(updated), created: false };
  }

  const strategies = normalizeStrategies(body["strategies"]);
  const id = newId("dec");
  db.prepare(
    `INSERT INTO decision_model (id, team_id, scope, slug, title, domain_tags, preconditions, strategies_json,
                                 anti_patterns, confidence, evidence_count, visibility, success_count, failure_count,
                                 version, status, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, 0, 0, 1, ?, ?, ?, ?)`,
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
    visibility,
    status,
    principal.user.id,
    now,
    now,
  );
  const row = db.prepare("SELECT * FROM decision_model WHERE id = ?").get(id) as unknown as DecisionRow;
  return { decision: toDecisionModel(row), created: true };
}

/**
 * 策略自演化闭环（v3.1）：新任务推理轨迹落库后，自动匹配同域活跃决策模型并更新：
 * 1. 模型与命中策略分支的实证胜败计数（`success_count` / `failure_count`）；
 * 2. Beta-Binomial 贝叶斯平滑置信度（胜升败降，低胜率模型自动暴露给后台 Dreaming 做策略变异/分叉）；
 * 3. 失败/部分成功轨迹的负约束自动并入 `anti_patterns`；
 * 4. 严守隐私边界：`private` 轨迹绝不修改任何 `team` 决策模型！
 */
export function evolveDecisionFromTrajectory(db: Db, principal: Principal, trajectory: Trajectory): string[] {
  const trjText = `${trajectory.goal} ${trajectory.preconditions} ${trajectory.approach} ${trajectory.tags.join(" ")}`;
  const terms = tokenizeTerms(trjText);
  if (terms.length === 0) return [];

  // 严格隐私隔离：private 轨迹只演化本人 private 决策模型；team 轨迹可演化 team 与本人 private 决策模型
  const rows = (
    trajectory.visibility === "private"
      ? db
          .prepare(
            `SELECT * FROM decision_model
              WHERE team_id = ? AND status = 'active' AND visibility = 'private' AND created_by = ?
                AND (scope = ? OR scope = 'global')
              ORDER BY (scope = ?) DESC, updated_at DESC
              LIMIT 24`,
          )
          .all(trajectory.team_id, principal.user.id, trajectory.scope, trajectory.scope)
      : db
          .prepare(
            `SELECT * FROM decision_model
              WHERE team_id = ? AND status = 'active'
                AND (visibility = 'team' OR created_by = ?)
                AND (scope = ? OR scope = 'global')
              ORDER BY (scope = ?) DESC, updated_at DESC
              LIMIT 24`,
          )
          .all(trajectory.team_id, principal.user.id, trajectory.scope, trajectory.scope)
  ) as unknown as DecisionRow[];

  if (rows.length === 0) return [];

  const matched = rows
    .map((r) => {
      const m = toDecisionModel(r);
      const hay = `${m.title} ${m.preconditions} ${m.domain_tags.join(" ")} ${m.strategies.map((s) => `${s.name} ${s.when}`).join(" ")}`;
      const low = hay.toLowerCase();
      let hits = 0;
      for (const t of terms) {
        if (low.includes(t)) hits++;
      }
      const ratio = hits / Math.min(terms.length, 6);
      return { r, m, hits, ratio };
    })
    .filter((x) => x.hits >= 2 || x.ratio >= 0.45)
    .sort((a, b) => b.ratio - a.ratio || b.hits - a.hits)
    .slice(0, 2);

  if (matched.length === 0) return [];

  const approachTerms = tokenizeTerms(`${trajectory.approach} ${trajectory.lessons}`);
  const now = nowIso();
  const evolvedIds: string[] = [];

  for (const { m } of matched) {
    const nextSuccess = m.success_count + (trajectory.outcome === "success" ? 1 : 0);
    const nextFailure = m.failure_count + (trajectory.outcome === "failure" ? 1 : 0);
    const total = nextSuccess + nextFailure;

    // 贝叶斯平滑置信度（先验 Beta(2.1, 0.9)，均值 0.70）：成功稳步抬升，失败可靠拉低
    let nextConf = m.confidence;
    if (total > 0 && trajectory.outcome !== "partial") {
      const posterior = (2.1 + nextSuccess) / (3.0 + total);
      nextConf = Math.round(Math.max(0.15, Math.min(0.98, m.confidence * 0.35 + posterior * 0.65)) * 100) / 100;
    } else if (trajectory.outcome === "partial") {
      nextConf = Math.round(Math.max(0.2, Math.min(0.95, m.confidence * 0.96)) * 100) / 100;
    }

    // 定位命中的策略分支并更新分支胜败计数
    const nextStrategies = m.strategies.map((s) => ({ ...s }));
    if (nextStrategies.length > 0 && approachTerms.length > 0 && trajectory.outcome !== "partial") {
      let bestIdx = -1;
      let bestScore = 0;
      nextStrategies.forEach((s, idx) => {
        const sc = overlapScore(approachTerms, `${s.name} ${s.when} ${s.steps.join(" ")}`);
        if (sc > bestScore) {
          bestScore = sc;
          bestIdx = idx;
        }
      });
      if (bestIdx >= 0 && bestScore >= 0.16) {
        const target = nextStrategies[bestIdx]!;
        if (trajectory.outcome === "success") target.success_count = (target.success_count ?? 0) + 1;
        else if (trajectory.outcome === "failure") target.failure_count = (target.failure_count ?? 0) + 1;
      }
    }

    // 失败或部分成功时，将轨迹负约束自动合入决策模型 anti_patterns
    const nextAnti =
      trajectory.outcome !== "success" && trajectory.constraints.length > 0
        ? cleanStringList([...m.anti_patterns, ...trajectory.constraints], 12, 280)
        : m.anti_patterns;

    db.prepare(
      `UPDATE decision_model
          SET strategies_json = ?, anti_patterns = ?, confidence = ?,
              success_count = ?, failure_count = ?,
              evidence_count = evidence_count + 1, version = version + 1, updated_at = ?
        WHERE id = ?`,
    ).run(
      JSON.stringify(nextStrategies),
      JSON.stringify(nextAnti),
      nextConf,
      nextSuccess,
      nextFailure,
      now,
      m.id,
    );
    evolvedIds.push(m.id);
  }

  return evolvedIds;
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
    verification_spec?: string;
  },
): Hypothesis {
  const id = newId("hyp");
  const now = nowIso();
  const novelty = Math.round(Math.max(0.1, Math.min(0.99, input.novelty_score ?? 0.72)) * 100) / 100;
  const conf = Math.round(Math.max(0.1, Math.min(0.99, input.confidence ?? 0.64)) * 100) / 100;
  const verifSpec = (
    input.verification_spec ??
    input.suggested_paths
      .map((p) => p.verification?.trim())
      .filter(Boolean)
      .slice(0, 2)
      .join("；")
  ).slice(0, 600);

  db.prepare(
    `INSERT INTO hypothesis (id, team_id, scope, title, problem_pattern, reasoning, suggested_paths,
                             novelty_score, confidence, status, visibility, source_ids, created_by,
                             validated_note, verification_spec, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, NULL, ?, ?, ?)`,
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
    verifSpec,
    now,
    now,
  );
  const row = db.prepare("SELECT * FROM hypothesis WHERE id = ?").get(id) as unknown as HypothesisRow;
  return toHypothesis(row);
}

/**
 * 假设验真认领协议（v3.2）：供 Agent 或隔离沙盒 Worker 认领一条开放盲区假设并锁定租约，
 * 避免多个 Worker 并发重复实验；租约过期后自动释放，支持显式指定 `hypothesis_id` 或自动领取最高新颖度项。
 */
export function claimHypothesis(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): { hypothesis: Hypothesis | null; claimed: boolean } {
  const v = new Validator();
  const hypothesisId = optString(v, body, "hypothesis_id", 64);
  const scope = optString(v, body, "scope", 80)?.toLowerCase();
  const leaseMinutes = optInt(v, body, "lease_minutes", 5, 240) ?? 30;
  v.done();

  const nowDate = new Date();
  const now = nowDate.toISOString();
  const expiresAt = new Date(nowDate.getTime() + leaseMinutes * 60_000).toISOString();

  let target: HypothesisRow | undefined;
  if (hypothesisId) {
    const row = db.prepare("SELECT * FROM hypothesis WHERE id = ?").get(hypothesisId) as unknown as HypothesisRow | undefined;
    if (!row) throw notFound("hypothesis not found");
    const role = teamRole(db, row.team_id, principal.user.id);
    if (role === "none") throw notFound("hypothesis not found");
    if (row.visibility === "private" && row.created_by !== principal.user.id) {
      throw notFound("hypothesis not found");
    }
    if (row.status !== "open") {
      throw invalid("only open hypotheses can be claimed");
    }
    const activeOtherClaim =
      row.claimed_by !== null &&
      row.claimed_by !== undefined &&
      row.claimed_by !== principal.user.id &&
      typeof row.claim_expires_at === "string" &&
      row.claim_expires_at > now;
    if (activeOtherClaim) {
      throw alreadyExists("hypothesis already claimed by another verifier");
    }
    target = row;
  } else {
    const team = resolveTeam(db, { team_id: body["team_id"], team: body["team"] });
    requireTeamRole(db, team.id, principal.user.id, "member");
    const where = [
      "team_id = :team_id",
      "status = 'open'",
      "(visibility = 'team' OR created_by = :uid)",
      "(claimed_by IS NULL OR claimed_by = :uid OR claim_expires_at IS NULL OR claim_expires_at <= :now)",
    ];
    const params: Record<string, string | number | null> = {
      team_id: team.id,
      uid: principal.user.id,
      now,
    };
    if (scope) {
      where.push("(scope = :scope OR scope = 'global')");
      params["scope"] = scope;
    }
    target = db
      .prepare(`SELECT * FROM hypothesis WHERE ${where.join(" AND ")} ORDER BY novelty_score DESC, confidence DESC, updated_at ASC LIMIT 1`)
      .get(params) as unknown as HypothesisRow | undefined;
    if (!target) {
      return { hypothesis: null, claimed: false };
    }
  }

  db.prepare(
    `UPDATE hypothesis
        SET claimed_by = ?, claimed_at = ?, claim_expires_at = ?, updated_at = ?
      WHERE id = ?`,
  ).run(principal.user.id, now, expiresAt, now, target.id);

  const updated = db.prepare("SELECT * FROM hypothesis WHERE id = ?").get(target.id) as unknown as HypothesisRow;
  return { hypothesis: toHypothesis(updated), claimed: true };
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
  const now = nowIso();
  const isActiveClaimer =
    row.claimed_by === principal.user.id &&
    (!row.claim_expires_at || row.claim_expires_at > now);
  if (row.visibility === "team" && role !== "admin" && row.created_by !== principal.user.id && !isActiveClaimer) {
    throw forbidden("team admin, hypothesis creator, or active claimer required");
  }

  db.prepare(
    "UPDATE hypothesis SET status = ?, validated_note = ?, claimed_by = NULL, claimed_at = NULL, claim_expires_at = NULL, updated_at = ? WHERE id = ?",
  ).run(status!, note || null, now, row.id);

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
  } else if (status === "rejected") {
    // 证伪假设反向写入匹配决策模型的负约束（严守 private 不污染 team）
    const terms = tokenizeTerms(`${row.title} ${row.problem_pattern}`);
    if (terms.length > 0) {
      const decCandidates = (
        row.visibility === "private"
          ? db
              .prepare(
                `SELECT * FROM decision_model
                  WHERE team_id = ? AND status = 'active' AND visibility = 'private' AND created_by = ?
                    AND (scope = ? OR scope = 'global')
                  LIMIT 12`,
              )
              .all(row.team_id, principal.user.id, row.scope)
          : db
              .prepare(
                `SELECT * FROM decision_model
                  WHERE team_id = ? AND status = 'active' AND visibility = 'team'
                    AND (scope = ? OR scope = 'global')
                  LIMIT 12`,
              )
              .all(row.team_id, row.scope)
      ) as unknown as DecisionRow[];
      const antiLine = `[证伪假设] ${row.title.slice(0, 80)}${note ? `：${note.slice(0, 120)}` : ""}`;
      for (const r of decCandidates) {
        const m = toDecisionModel(r);
        const hay = `${m.title} ${m.preconditions} ${m.domain_tags.join(" ")}`;
        if (overlapScore(terms, hay) >= 0.3) {
          const merged = cleanStringList([...m.anti_patterns, antiLine], 12, 280);
          db.prepare("UPDATE decision_model SET anti_patterns = ?, version = version + 1, updated_at = ? WHERE id = ?").run(
            JSON.stringify(merged),
            now,
            m.id,
          );
          break;
        }
      }
    }
  }

  const updated = db.prepare("SELECT * FROM hypothesis WHERE id = ?").get(row.id) as unknown as HypothesisRow;
  return {
    hypothesis: toHypothesis(updated),
    ...(promotedAssetId ? { promoted_asset_id: promotedAssetId } : {}),
  };
}

/**
 * 策略自然选择淘汰（v3.2）：连续失败且低胜率的决策模型自动转入 `superseded`，
 * 避免过时或高败率策略持续污染新任务上下文（写审计留痕，随时可恢复）。
 */
export function pruneFailingDecisionModels(db: Db, now = new Date()): string[] {
  const nowStr = now.toISOString();
  const rows = db
    .prepare(
      `SELECT * FROM decision_model
        WHERE status = 'active'
          AND failure_count >= 3
          AND CAST(success_count AS REAL) / NULLIF(success_count + failure_count, 0) < 0.25`,
    )
    .all() as unknown as DecisionRow[];

  const pruned: string[] = [];
  for (const r of rows) {
    const severe = r.failure_count >= 5 && r.success_count / (r.success_count + r.failure_count) < 0.2;
    const hasBetterPeer =
      severe ||
      Boolean(
        db
          .prepare(
            `SELECT 1 FROM decision_model
              WHERE team_id = ? AND scope = ? AND visibility = ? AND status = 'active' AND id != ?
                AND confidence > ? AND (visibility = 'team' OR created_by = ?)
              LIMIT 1`,
          )
          .get(r.team_id, r.scope, r.visibility, r.id, r.confidence, r.created_by),
      );
    if (!hasBetterPeer) continue;
    db.prepare("UPDATE decision_model SET status = 'superseded', updated_at = ? WHERE id = ?").run(nowStr, r.id);
    writeAudit(db, {
      action: "evolution/prune-decision",
      actor_user_id: r.created_by,
      target_type: "decision_model",
      target_id: r.id,
      detail: {
        slug: r.slug,
        visibility: r.visibility,
        success_count: r.success_count,
        failure_count: r.failure_count,
        confidence: r.confidence,
        reason: severe ? "severe failure rate (>=5 fails, <20% win)" : "low win rate superseded by stronger peer",
      },
    });
    pruned.push(r.id);
  }
  return pruned;
}

// ---------------------------------------------------------------------------
// 4. 主动思考上下文匹配（字面词元 + 跨领域结构原型的双路类比检索，供 Active Context Compiler 零延迟投喂）
// ---------------------------------------------------------------------------

/** 领域无关的结构性问题原型：支持“完全陌生服务/业务，但底层结构瓶颈相同”时的跨领域策略迁移。 */
const STRUCTURAL_ARCHETYPES: readonly { id: string; re: RegExp }[] = [
  { id: "timeout-reset", re: /timeout|超时|502|504|keepalive|econnreset|socket|断连|卡死|hang|reset/i },
  { id: "memory-pressure", re: /memory|oom|rss|leak|内存|堆|mmap|gc|膨胀|驻留/i },
  { id: "auth-isolation", re: /auth|rbac|401|403|acl|token|permission|权限|越权|隔离|隐私|泄露|租户/i },
  { id: "concurrency-race", re: /race|lock|deadlock|concurrent|并发|竞态|死锁|争用|busy|wal|双写/i },
  { id: "parse-encoding", re: /json|utf8|crlf|encoding|parse|escape|regex|转义|换行|编码|乱码|控制字符/i },
  { id: "deploy-migration", re: /deploy|rollback|migration|schema|symlink|release|发版|回滚|迁移|热切|升级/i },
  { id: "network-routing", re: /proxy|dns|tls|ssl|firewall|port|route|防火墙|代理|端口|证书|网关|隧道/i },
  { id: "retrieval-ranking", re: /search|rank|recall|vector|embedding|fts|temporal|检索|召回|排序|向量|时序|幻觉/i },
  { id: "rate-retry", re: /429|retry|backoff|throttle|quota|限流|重试|熔断|背压|配额/i },
  { id: "cache-consistency", re: /cache|stale|dirty|invalidat|sync|drift|缓存|脏页|漂移|一致性|过期/i },
];

function extractArchetypes(text: string): Set<string> {
  const out = new Set<string>();
  for (const a of STRUCTURAL_ARCHETYPES) {
    if (a.re.test(text)) out.add(a.id);
  }
  return out;
}

function archetypeOverlap(taskTypes: Set<string>, hay: string): number {
  if (taskTypes.size === 0) return 0;
  const hayTypes = extractArchetypes(hay);
  let hits = 0;
  for (const t of taskTypes) {
    if (hayTypes.has(t)) hits++;
  }
  return hits / Math.min(taskTypes.size, 3);
}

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

/** 根据当前任务与作用域，快速匹配最相关的抽象决策模型与开放盲区假设（支持字面匹配 + 跨领域结构类比迁移，严守私有/团队隔离）。 */
export function matchProactiveIntelligence(
  db: Db,
  principal: Principal,
  opts: { team_id: string; scope: string; task: string; maxDecisions?: number; maxHypotheses?: number },
): { decisions: DecisionModel[]; hypotheses: Hypothesis[] } {
  const terms = tokenizeTerms(opts.task);
  const taskArch = extractArchetypes(opts.task);
  const scope = normalizeScope(opts.scope);

  const decRows = db
    .prepare(
      `SELECT * FROM decision_model
        WHERE team_id = ? AND status = 'active'
          AND (visibility = 'team' OR created_by = ?)
          AND (scope = ? OR scope = 'global')
        ORDER BY (scope = ?) DESC, confidence DESC, evidence_count DESC
        LIMIT 24`,
    )
    .all(opts.team_id, principal.user.id, scope, scope) as unknown as DecisionRow[];

  const scoredDecisions = decRows
    .map((r) => {
      const m = toDecisionModel(r);
      const hay = `${m.title} ${m.preconditions} ${m.domain_tags.join(" ")} ${m.strategies.map((s) => `${s.name} ${s.when}`).join(" ")} ${m.anti_patterns.join(" ")}`;
      const lex = terms.length > 0 ? overlapScore(terms, hay) : 0;
      const analog = archetypeOverlap(taskArch, hay);
      const winBonus = m.success_rate !== null ? m.success_rate * 0.35 : 0.2;
      const failPenalty = m.failure_count >= 3 && (m.success_rate ?? 1) < 0.25 ? -0.8 : 0;
      const score =
        (terms.length > 0 ? lex * 2.0 + analog * 0.65 : 0.5) +
        m.confidence * 0.4 +
        winBonus +
        failPenalty +
        (m.scope === scope ? 0.3 : 0);
      return { m, score, matched: terms.length === 0 || lex > 0 || analog > 0 };
    })
    .filter((x) => x.matched && x.score > 0.1)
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
      const lex = terms.length > 0 ? overlapScore(terms, hay) : 0;
      const analog = archetypeOverlap(taskArch, hay);
      const score =
        (terms.length > 0 ? lex * 2.0 + analog * 0.6 : 0.5) +
        h.novelty_score * 0.4 +
        (h.scope === scope ? 0.3 : 0);
      return { h, score, matched: terms.length === 0 || lex > 0 || analog > 0 };
    })
    .filter((x) => x.matched)
    .sort((a, b) => b.score - a.score)
    .slice(0, opts.maxHypotheses ?? 2)
    .map((x) => x.h);

  return { decisions: scoredDecisions, hypotheses: scoredHypotheses };
}
