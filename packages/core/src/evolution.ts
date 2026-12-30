import type { Agent, FeedbackSummary, MemoryLayer, User } from "@cinlan/knowledge-sdk";
import type { Principal } from "./access.js";
import { accessibleParams, ACCESSIBLE_SQL, NOT_EXPIRED_SQL } from "./access.js";
import type { Db } from "./db.js";
import { applyStatus, reloadAsset } from "./asset.js";
import { writeAudit } from "./audit.js";
import { captureGroup } from "./capture.js";
import { invalid } from "./errors.js";
import { feedbackScoresByAsset } from "./feedback.js";
import { newId, nowIso } from "./ids.js";
import { graphSignalMaps } from "./link.js";
import { requireSystemAdmin } from "./meta.js";
import { findSimilarAssets } from "./similarity.js";
import { pruneFailingDecisionModels } from "./thinking.js";
import { withTx } from "./tx.js";

/**
 * 自进化闭环（Evolution v1 + v2）：
 *
 * v1（草稿自愈）：
 * - 草稿带实证/实测标记（正文含「实证」/「实测」/「已验证」/「evidence」/「verified」）且年龄 ≥ adoptAfterHours → 自动采纳
 *   （draft → active，仍 private：只对 owner 可检索，且标记 auto_adopted 仅进 catalog，共享仍走审批门）；
 *   存在同名捕获冲突的草稿跳过，留给人工在收件箱裁决。
 * - 草稿无实证标记且年龄 ≥ archiveAfterDays → 自动归档（陈旧候选清出收件箱）。
 *
 * v2（外部 AGI 工作记忆调度 + 负反馈淘汰）：
 * - 效用反馈闭环（M4）：私有资产连续收到负反馈（outdated/wrong ≥ 2 且净负）自动降级为 deprecated；
 *   团队资产不静默改状态（守住人审治理边界），但自动工作记忆调度会立即将其移出 auto 槽位。
 * - 零手工绑定（M1）：按显著性（层级 × 遗忘曲线 × 30天赫布使用强化 × 跨会话实证信念 × 效用反馈）
 *   自动维护每个活跃非模板 Agent 的 `source = 'auto'` 绑定（`inject` 进 `<core>` / `tool` 进 `<catalog>`），
 *   绝不触碰用户手工（`manual`）或团队模板（`template`）固定槽位。
 */

export interface EvolutionOptions {
  /** 带实证标记的草稿超过该小时数 → 自动采纳 */
  adoptAfterHours: number;
  /** 无实证标记的草稿超过该天数 → 自动归档 */
  archiveAfterDays: number;
  /** 私有被替代（supersedes）旧条超过该天数后自动归档；默认 7 天，0 表示关闭。 */
  supersededArchiveAfterDays?: number;
  /** 是否运行自动工作记忆配装调度（M1；缺省 false，保持历史契约兼容） */
  autoLoadout?: boolean;
  /** 自动调度允许占用的总注入字符上限（含已有手工/模板注入估算），默认 4500 */
  autoBudgetChars?: number;
  /** 自动调度最多提拔多少条进入 inject（<core>/<skills>），默认 6 */
  autoInjectMax?: number;
  /** 自动调度最多维护多少条目录条目（<catalog>），默认 25 */
  autoCatalogMax?: number;
  now?: Date;
}

export interface AutoLoadoutSummary {
  agents_scanned: number;
  agents_updated: number;
  bound: number;
  unbound: number;
}

export interface EvolutionResult {
  scanned: number;
  adopted: string[];
  archived: string[];
  demoted?: string[];
  expired?: string[];
  superseded_archived?: string[];
  deduped_drafts?: string[];
  pruned_decisions?: string[];
  implicit_feedback?: number;
  auto_loadout?: AutoLoadoutSummary;
}

export interface SalienceInput {
  type: string;
  layer: MemoryLayer | null;
  status: string;
  visibility: string;
  updated_at: string;
  last_used_at: string | null;
  proof_count?: number;
  usage30d?: { injected: number; opened: number };
  feedback?: Pick<FeedbackSummary, "helpful" | "outdated" | "wrong">;
  /** 是否已被图谱中更新的活跃记忆通过 supersedes 边替代 */
  superseded?: boolean;
  now?: Date;
}

export interface AutoLoadoutOptions {
  autoBudgetChars?: number;
  autoInjectMax?: number;
  autoCatalogMax?: number;
  /** 可选过滤：只刷新指定 Agent 列表 */
  agentIds?: string[];
  /** 可选过滤：只刷新指定团队内（及可选指定所有者）的 Agent */
  teamId?: string;
  ownerUserId?: string;
  now?: Date;
}

const EVIDENCE_RE = /(?<![无未没非不])(?:实证|实测)|已验证|(?<!\bno\s)(?<!\bwithout\s)\b(?:evidence|verified)\b/i;

/** 判断草稿标题或正文是否含有效实证/实测标记（排除「无实证」「未实测」「no evidence」「unverified」等否定词）。 */
export function hasEvidenceMarker(title: string, content: string): boolean {
  return EVIDENCE_RE.test(title) || EVIDENCE_RE.test(content);
}
const DEFAULT_AUTO_BUDGET_CHARS = 4500;
const DEFAULT_AUTO_INJECT_MAX = 6;
const DEFAULT_AUTO_CATALOG_MAX = 25;
const DEFAULT_SUPERSEDED_ARCHIVE_DAYS = 7;
/** 单条记忆自动进 <core> 全文注入的最大正文字符数；超长参考文档降级进 <catalog> 按需打开。 */
const AUTO_INJECT_ITEM_MAX_CHARS = 2400;
const AUTO_INJECT_ATOM_MAX_CHARS = 1400;

interface DraftRow {
  id: string;
  title: string;
  created_at: string;
  source: string;
  content: string;
}

interface ActiveAgentRow {
  id: string;
  team_id: string;
  owner_user_id: string;
  name: string;
  host: string;
  description: string;
  is_template: number;
  status: string;
  last_seen_at: string | null;
  created_at: string;
}

interface CandidateAssetRow {
  id: string;
  type: string;
  title: string;
  summary: string;
  layer: string | null;
  visibility: string;
  status: string;
  updated_at: string;
  last_used_at: string | null;
  source: string;
  content_chars: number;
}

interface ExistingBindingRow {
  asset_id: string;
  priority: number;
  injection_mode: string;
  source: string;
  content_chars: number | null;
  asset_type: string | null;
  asset_summary_chars: number | null;
}

/** 是否已因连续负反馈触发自动屏蔽（禁止自动进入工作记忆）。 */
export function isNegativeFeedbackBlocked(fb: Pick<FeedbackSummary, "helpful" | "outdated" | "wrong"> | undefined): boolean {
  if (!fb) return false;
  const neg = fb.outdated + fb.wrong;
  return neg >= 2 && fb.helpful < neg;
}

/**
 * 记忆显著性公式（ACT-R 遗忘曲线 × 赫布强化 × 多会话实证 × 效用反馈）。
 * 纯函数，确定性可测。
 */
export function computeSalience(input: SalienceInput): number {
  const now = input.now ?? new Date();
  let base = 1.1;
  let halfLifeDays = 14;
  if (input.type === "memory") {
    if (input.layer === "core") {
      base = 3.0;
      halfLifeDays = 90;
    } else if (input.layer === "profile") {
      base = 2.2;
      halfLifeDays = 45;
    } else {
      base = 1.1;
      halfLifeDays = 14;
    }
  } else if (input.type === "skill" || input.type === "wiki") {
    base = 1.65;
    halfLifeDays = 60;
  } else {
    base = 1.3;
    halfLifeDays = 30;
  }

  const refIso = input.last_used_at && input.last_used_at > input.updated_at ? input.last_used_at : input.updated_at;
  const refMs = Date.parse(refIso);
  const ageDays = Number.isFinite(refMs) ? Math.max(0, (now.getTime() - refMs) / 86_400_000) : 0;
  const decay = Math.pow(0.5, ageDays / halfLifeDays);
  // 留 0.25 基底，确保高权 core/profile 不会因久未编辑彻底归零，同时让冷 atom 明显衰减
  const recencyFactor = 0.25 + 0.75 * decay;

  const opened = Math.max(0, input.usage30d?.opened ?? 0);
  const injected = Math.max(0, input.usage30d?.injected ?? 0);
  const usageBoost = 1 + 0.55 * Math.log1p(opened) + 0.15 * Math.log1p(injected);

  const proof = Math.max(1, input.proof_count ?? 1);
  const proofBoost = 1 + 0.25 * Math.min(4, proof - 1);

  const fb = input.feedback ?? { helpful: 0, outdated: 0, wrong: 0 };
  const netSignal = fb.helpful * 1.0 - fb.outdated * 1.2 - fb.wrong * 2.0;
  const feedbackMult = Math.max(0.1, Math.min(2.0, 1 + 0.2 * netSignal));

  const visBonus = input.visibility === "team" ? 1.15 : 1.0;
  const statusMult = input.status === "deprecated" ? 0.1 : 1.0;
  const supersededMult = input.superseded ? 0.45 : 1.0;

  return Math.round(base * recencyFactor * usageBoost * proofBoost * feedbackMult * visBonus * statusMult * supersededMult * 10_000) / 10_000;
}

function usage30dMap(db: Db, now: Date): Map<string, { injected: number; opened: number }> {
  const from = new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
  const rows = db
    .prepare(
      `SELECT asset_id, SUM(injected) AS injected, SUM(opened) AS opened
         FROM usage_daily
        WHERE day >= ?
        GROUP BY asset_id`,
    )
    .all(from) as unknown as { asset_id: string; injected: number; opened: number }[];
  const map = new Map<string, { injected: number; opened: number }>();
  for (const r of rows) {
    map.set(r.asset_id, { injected: Number(r.injected ?? 0), opened: Number(r.opened ?? 0) });
  }
  return map;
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

function estimateInjectChars(type: string, contentChars: number, summaryChars: number): number {
  if (type === "skill") {
    return 40 + Math.min(summaryChars, 120);
  }
  return 72 + contentChars;
}

/** 过期私有资产自动治理：已过期满 7 天的私有活跃资产自动标记 deprecated，团队资产不静默修改。 */
function autoExpireStalePrivate(db: Db, now: Date): string[] {
  const cutoff = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const rows = db
    .prepare(
      `SELECT id, expires_at FROM asset
        WHERE status = 'active' AND visibility = 'private'
          AND expires_at IS NOT NULL AND expires_at <= ?`,
    )
    .all(cutoff) as unknown as { id: string; expires_at: string }[];
  const expired: string[] = [];
  for (const r of rows) {
    const asset = reloadAsset(db, r.id);
    if (asset.status !== "active" || asset.visibility !== "private") continue;
    withTx(db, () => {
      applyStatus(db, asset, "deprecated");
      writeAudit(db, {
        action: "evolution/auto-expire",
        actor_user_id: asset.owner_user_id,
        target_type: "asset",
        target_id: asset.id,
        detail: { reason: "expired >= 7d", expires_at: r.expires_at },
      });
    });
    expired.push(asset.id);
  }
  return expired;
}
/**
 * 私有被替代旧条自动归档：
 * - 仅针对 visibility = 'private' 且 status IN ('active', 'deprecated') 的被替代旧条（绝不静默归档团队共享资产）；
 * - supersedes 边已存在 ≥ days 天（给足人工撤销误报窗口）；
 * - 替代新版仍处于 active 且未过期，且旧条所有者可读（同人私有或团队可见）；
 * - 旧条在替代边建立后未被手工修订，且未被活跃 Agent 手工/模板固定绑定；
 * - 归档而非物理删除，可随时通过 knowledge_restore / 资产库恢复，每步写 audit 留痕。
 */
function autoArchiveSupersededPrivate(db: Db, days: number, now: Date): string[] {
  if (days <= 0) return [];
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  const nowStr = now.toISOString();
  const rows = db
    .prepare(
      `SELECT l.id AS link_id, l.from_asset_id AS from_id, l.to_asset_id AS to_id, l.created_at AS linked_at
         FROM asset_link l
         JOIN asset old_a ON old_a.id = l.to_asset_id
         JOIN asset new_a ON new_a.id = l.from_asset_id
        WHERE l.relation = 'supersedes'
          AND l.created_at <= ?
          AND old_a.visibility = 'private'
          AND old_a.status IN ('active', 'deprecated')
          AND old_a.updated_at <= l.created_at
          AND new_a.status = 'active'
          AND (new_a.expires_at IS NULL OR new_a.expires_at > ?)
          AND (new_a.owner_user_id = old_a.owner_user_id OR new_a.visibility = 'team')
          AND NOT EXISTS (
            SELECT 1 FROM agent_asset aa
            JOIN agent ag ON ag.id = aa.agent_id
            WHERE aa.asset_id = old_a.id AND ag.status = 'active' AND aa.source IN ('manual', 'template')
          )
        ORDER BY l.created_at ASC, l.id ASC`,
    )
    .all(cutoff, nowStr) as unknown as { link_id: string; from_id: string; to_id: string; linked_at: string }[];

  const archived: string[] = [];
  const seen = new Set<string>();
  for (const r of rows) {
    if (seen.has(r.to_id)) continue;
    seen.add(r.to_id);
    const asset = reloadAsset(db, r.to_id);
    if (asset.visibility !== "private" || (asset.status !== "active" && asset.status !== "deprecated")) continue;
    withTx(db, () => {
      applyStatus(db, asset, "archived");
      writeAudit(db, {
        action: "evolution/auto-archive-superseded",
        actor_user_id: asset.owner_user_id,
        target_type: "asset",
        target_id: asset.id,
        detail: {
          reason: "superseded private asset past threshold",
          superseded_by: r.from_id,
          link_id: r.link_id,
          linked_at: r.linked_at,
          superseded_archive_after_days: days,
        },
      });
    });
    archived.push(asset.id);
  }
  return archived;
}

function autoDemoteByFeedback(db: Db, feedbackMap: Map<string, FeedbackSummary>): string[] {
  const demoted: string[] = [];
  for (const [assetId, fb] of feedbackMap) {
    const neg = fb.outdated + fb.wrong;
    const shouldDeprecate = neg >= 2 && (fb.helpful === 0 || (fb.wrong >= 2 && fb.wrong > fb.helpful));
    if (!shouldDeprecate) continue;
    const row = db
      .prepare("SELECT id, status, visibility FROM asset WHERE id = ?")
      .get(assetId) as { id: string; status: string; visibility: string } | undefined;
    if (!row || row.status !== "active" || row.visibility !== "private") continue;
    const asset = reloadAsset(db, assetId);
    withTx(db, () => {
      applyStatus(db, asset, "deprecated");
      writeAudit(db, {
        action: "evolution/auto-demote",
        actor_user_id: asset.owner_user_id,
        target_type: "asset",
        target_id: asset.id,
        detail: { reason: "negative feedback", helpful: fb.helpful, outdated: fb.outdated, wrong: fb.wrong },
      });
    });
    demoted.push(asset.id);
  }
  return demoted;
}

/**
 * M1 零手工绑定：自动为活跃非模板 Agent 调度 `source = 'auto'` 工作记忆槽位。
 * - `manual` 与 `template` 绑定永久受保护，绝不改动或覆盖；
 * - 预算受控：默认给自动注入预留至多 autoBudgetChars（减去手工/模板已占用的注入字符）；
 * - 幂等零噪声：当目标 auto 槽位与当前一致时，不写库、不写审计、不改变 loadout digest。
 */
export function autoScheduleLoadouts(db: Db, options: AutoLoadoutOptions = {}): AutoLoadoutSummary {
  const now = options.now ?? new Date();
  const autoBudgetChars = options.autoBudgetChars ?? DEFAULT_AUTO_BUDGET_CHARS;
  const autoInjectMax = options.autoInjectMax ?? DEFAULT_AUTO_INJECT_MAX;
  const autoCatalogMax = options.autoCatalogMax ?? DEFAULT_AUTO_CATALOG_MAX;
  if (!Number.isFinite(autoBudgetChars) || autoBudgetChars < 0) {
    throw invalid("invalid argument", ["auto_budget_chars must be a non-negative number"]);
  }
  if (!Number.isInteger(autoInjectMax) || autoInjectMax < 0 || autoInjectMax > 50) {
    throw invalid("invalid argument", ["auto_inject_max must be an integer in 0..50"]);
  }
  if (!Number.isInteger(autoCatalogMax) || autoCatalogMax < 0 || autoCatalogMax > 50) {
    throw invalid("invalid argument", ["auto_catalog_max must be an integer in 0..50"]);
  }

  const where: string[] = ["status = 'active'", "is_template = 0"];
  const params: Record<string, string> = {};
  if (options.teamId !== undefined) {
    where.push("team_id = :teamId");
    params["teamId"] = options.teamId;
  }
  if (options.ownerUserId !== undefined) {
    where.push("owner_user_id = :ownerUserId");
    params["ownerUserId"] = options.ownerUserId;
  }
  if (options.agentIds !== undefined) {
    if (options.agentIds.length === 0) {
      return { agents_scanned: 0, agents_updated: 0, bound: 0, unbound: 0 };
    }
    const placeholders = options.agentIds.map((id, i) => {
      params[`aid${i}`] = id;
      return `:aid${i}`;
    });
    where.push(`id IN (${placeholders.join(", ")})`);
  }

  const agents = db
    .prepare(`SELECT * FROM agent WHERE ${where.join(" AND ")} ORDER BY id`)
    .all(params) as unknown as ActiveAgentRow[];

  if (agents.length === 0) {
    return { agents_scanned: 0, agents_updated: 0, bound: 0, unbound: 0 };
  }

  const usageMap = usage30dMap(db, now);
  const feedbackMap = feedbackScoresByAsset(db, 90, now);
  const nowStr = now.toISOString();
  const createdAt = nowIso();

  let agentsUpdated = 0;
  let totalBound = 0;
  let totalUnbound = 0;

  const bindingsStmt = db.prepare(
    `SELECT b.asset_id, b.priority, b.injection_mode, b.source,
            LENGTH(v.content) AS content_chars, a.type AS asset_type, LENGTH(a.summary) AS asset_summary_chars
       FROM agent_asset b
       LEFT JOIN asset a ON a.id = b.asset_id
       LEFT JOIN asset_version v ON v.asset_id = a.id AND v.version = COALESCE(b.pin_version, a.current_version)
      WHERE b.agent_id = ?
      ORDER BY b.priority, b.created_at, b.asset_id`,
  );

  const candidatesStmt = db.prepare(
    `SELECT a.id, a.type, a.title, a.summary, a.layer, a.visibility, a.status,
            a.updated_at, a.last_used_at, a.source, LENGTH(v.content) AS content_chars
       FROM asset a
       JOIN asset_version v ON v.asset_id = a.id AND v.version = a.current_version
      WHERE ${ACCESSIBLE_SQL}
        AND a.team_id = :tid
        AND a.status = 'active'
        AND ${NOT_EXPIRED_SQL}`,
  );

  for (const agentRow of agents) {
    const agent: Pick<Agent, "id" | "team_id" | "owner_user_id"> = {
      id: agentRow.id,
      team_id: agentRow.team_id,
      owner_user_id: agentRow.owner_user_id,
    };
    const existing = bindingsStmt.all(agent.id) as unknown as ExistingBindingRow[];
    const pinnedIds = new Set<string>();
    const existingAuto = new Map<string, { priority: number; injection_mode: string }>();
    let pinnedInjectChars = 0;
    let pinnedToolCount = 0;

    for (const row of existing) {
      if (row.source === "auto") {
        existingAuto.set(row.asset_id, { priority: row.priority, injection_mode: row.injection_mode });
      } else {
        pinnedIds.add(row.asset_id);
        if (row.injection_mode === "inject") {
          pinnedInjectChars += estimateInjectChars(
            row.asset_type ?? "memory",
            row.content_chars ?? 0,
            row.asset_summary_chars ?? 0,
          );
        } else {
          pinnedToolCount++;
        }
      }
    }

    const principal: Principal = {
      user: { id: agent.owner_user_id },
      agent: { id: agent.id, owner_user_id: agent.owner_user_id },
    };
    const rawCandidates = candidatesStmt.all({
      ...accessibleParams(principal),
      tid: agent.team_id,
      now: nowStr,
    }) as unknown as CandidateAssetRow[];
    const graphSignals = graphSignalMaps(
      db,
      rawCandidates.map((c) => c.id),
      nowStr,
      principal,
    );

    const scored = rawCandidates
      .filter((c) => !pinnedIds.has(c.id) && !isNegativeFeedbackBlocked(feedbackMap.get(c.id)))
      .map((c) => {
        const salience = computeSalience({
          type: c.type,
          layer: (c.layer as MemoryLayer | null) ?? null,
          status: c.status,
          visibility: c.visibility,
          updated_at: c.updated_at,
          last_used_at: c.last_used_at,
          proof_count: parseProofCount(c.source),
          usage30d: usageMap.get(c.id),
          feedback: feedbackMap.get(c.id),
          superseded: graphSignals.supersededBy.has(c.id),
          now,
        });
        return { row: c, salience };
      })
      .sort(
        (a, b) =>
          b.salience - a.salience ||
          (a.row.updated_at < b.row.updated_at ? 1 : a.row.updated_at > b.row.updated_at ? -1 : 0) ||
          (a.row.id < b.row.id ? -1 : 1),
      );

    const desired: { asset_id: string; priority: number; injection_mode: "inject" | "tool" }[] = [];
    const chosenInject = new Set<string>();
    let usedInjectChars = pinnedInjectChars;
    let autoInjectCount = 0;

    for (const item of scored) {
      if (autoInjectCount >= autoInjectMax) break;
      const c = item.row;
      const est = estimateInjectChars(c.type, c.content_chars, c.summary.length);
      const isSkill = c.type === "skill";
      const isCoreOrProfile = c.type === "memory" && (c.layer === "core" || c.layer === "profile");
      const isHotConciseAtom =
        c.type === "memory" &&
        (c.layer === "atom" || c.layer === null) &&
        item.salience >= 1.35 &&
        c.content_chars <= AUTO_INJECT_ATOM_MAX_CHARS;

      // M-3 修复：未经人工采纳的自进化自动采纳捕获草稿（origin=capture 且 auto_adopted=true）
      // 严禁直接进入 inject 系统提示词，只允许进入 tool 目录，阻断内容驱动型 prompt injection 持久化链路
      let isAutoAdoptedCapture = false;
      try {
        const srcObj = JSON.parse(c.source) as { origin?: string; auto_adopted?: boolean };
        isAutoAdoptedCapture = srcObj.origin === "capture" && srcObj.auto_adopted === true;
      } catch {
        isAutoAdoptedCapture = false;
      }
      const eligibleForInject =
        !isAutoAdoptedCapture &&
        ((isSkill && item.salience >= 0.8) ||
          (isCoreOrProfile && item.salience >= 0.8 && c.content_chars <= AUTO_INJECT_ITEM_MAX_CHARS) ||
          isHotConciseAtom);

      if (!eligibleForInject) continue;
      if (usedInjectChars + est > autoBudgetChars) continue;

      desired.push({
        asset_id: c.id,
        priority: 500 + autoInjectCount * 10,
        injection_mode: "inject",
      });
      chosenInject.add(c.id);
      usedInjectChars += est;
      autoInjectCount++;
    }

    const maxAutoCatalog = Math.max(0, autoCatalogMax - pinnedToolCount);
    let autoCatalogCount = 0;
    for (const item of scored) {
      if (autoCatalogCount >= maxAutoCatalog) break;
      if (chosenInject.has(item.row.id)) continue;
      if (item.salience < 0.2) continue;
      desired.push({
        asset_id: item.row.id,
        priority: 700 + autoCatalogCount * 10,
        injection_mode: "tool",
      });
      autoCatalogCount++;
    }

    // 检查是否发生变化（零变动不落盘、不污染审计）
    const desiredMap = new Map(desired.map((d) => [d.asset_id, d]));
    let addedOrChanged = 0;
    let removed = 0;
    for (const [aid, d] of desiredMap) {
      const prev = existingAuto.get(aid);
      if (!prev || prev.injection_mode !== d.injection_mode || prev.priority !== d.priority) {
        addedOrChanged++;
      }
    }
    for (const aid of existingAuto.keys()) {
      if (!desiredMap.has(aid)) removed++;
    }

    if (addedOrChanged === 0 && removed === 0) continue;

    withTx(db, () => {
      db.prepare("DELETE FROM agent_asset WHERE agent_id = ? AND source = 'auto'").run(agent.id);
      const ins = db.prepare(
        `INSERT OR IGNORE INTO agent_asset (agent_id, asset_id, priority, injection_mode, pin_version, source, bound_by, created_at)
         VALUES (?, ?, ?, ?, NULL, 'auto', ?, ?)`,
      );
      for (const d of desired) {
        ins.run(agent.id, d.asset_id, d.priority, d.injection_mode, agent.owner_user_id, createdAt);
      }
      writeAudit(db, {
        action: "evolution/auto-loadout",
        actor_user_id: agent.owner_user_id,
        actor_agent_id: agent.id,
        target_type: "agent",
        target_id: agent.id,
        detail: {
          bound: addedOrChanged,
          unbound: removed,
          inject_count: autoInjectCount,
          tool_count: autoCatalogCount,
        },
      });
    });

    agentsUpdated++;
    totalBound += addedOrChanged;
    totalUnbound += removed;
  }

  return {
    agents_scanned: agents.length,
    agents_updated: agentsUpdated,
    bound: totalBound,
    unbound: totalUnbound,
  };
}

/**
 * 隐式行为效用反馈（v3.2，补齐纯 MCP 无钩子宿主的自动效用回流）：
 * 1. 跨天复用：过去 30 天内被 Agent 在 ≥3 个不同 UTC 日实际 opened 且无负反馈的活跃资产 → 记 1 条隐式 `helpful`（14 天内最多 1 条防通胀）；
 * 2. 活跃替代：被更新的活跃资产通过 `supersedes` 边替代的旧条 → 记 1 条隐式 `outdated`（30 天内最多 1 条）。
 */
function recordImplicitFeedback(db: Db, now: Date): number {
  const nowStr = now.toISOString();
  const since30dDay = new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10);
  const since14dIso = new Date(now.getTime() - 14 * 86_400_000).toISOString();
  const since30dIso = new Date(now.getTime() - 30 * 86_400_000).toISOString();

  let written = 0;

  // 1) 跨天高频复用 → implicit helpful
  const reusedRows = db
    .prepare(
      `SELECT u.asset_id, a.owner_user_id, COUNT(DISTINCT u.day) AS active_days
         FROM usage_daily u
         JOIN asset a ON a.id = u.asset_id
        WHERE u.day >= ? AND u.opened > 0
          AND a.status = 'active' AND (a.expires_at IS NULL OR a.expires_at > ?)
          AND NOT EXISTS (
            SELECT 1 FROM asset_feedback f
             WHERE f.asset_id = u.asset_id AND f.created_at >= ?
               AND (f.note LIKE 'auto-implicit:reused%' OR f.outcome IN ('outdated', 'wrong'))
          )
        GROUP BY u.asset_id
       HAVING active_days >= 3
        ORDER BY active_days DESC
        LIMIT 20`,
    )
    .all(since30dDay, nowStr, since14dIso) as unknown as { asset_id: string; owner_user_id: string; active_days: number }[];

  const ins = db.prepare(
    `INSERT INTO asset_feedback (id, asset_id, user_id, agent_id, outcome, note, created_at)
     VALUES (?, ?, ?, NULL, ?, ?, ?)`,
  );
  for (const r of reusedRows) {
    ins.run(newId("fb"), r.asset_id, r.owner_user_id, "helpful", `auto-implicit:reused-${r.active_days}d`, nowStr);
    written++;
  }

  // 2) 活跃替代边旧条 → implicit outdated
  const supersededRows = db
    .prepare(
      `SELECT DISTINCT l.to_asset_id AS asset_id, old_a.owner_user_id, l.from_asset_id
         FROM asset_link l
         JOIN asset old_a ON old_a.id = l.to_asset_id
         JOIN asset new_a ON new_a.id = l.from_asset_id
        WHERE l.relation = 'supersedes'
          AND old_a.status = 'active' AND new_a.status = 'active'
          AND (new_a.expires_at IS NULL OR new_a.expires_at > ?)
          AND NOT EXISTS (
            SELECT 1 FROM asset_feedback f
             WHERE f.asset_id = l.to_asset_id AND f.created_at >= ?
               AND f.note LIKE 'auto-implicit:superseded%'
          )
        LIMIT 15`,
    )
    .all(nowStr, since30dIso) as unknown as { asset_id: string; owner_user_id: string; from_asset_id: string }[];

  for (const r of supersededRows) {
    ins.run(newId("fb"), r.asset_id, r.owner_user_id, "outdated", `auto-implicit:superseded-by-${r.from_asset_id}`, nowStr);
    written++;
  }

  return written;
}

/**
 * 重复草稿智能分诊归档（v3.2）：超过 24h 的私有草稿若与同一用户可见的已生效资产高度重复（相似度 ≥ 0.85），
 * 自动归档并记录 `duplicate_of` 审计（可随时恢复），减少收件箱重复积压。
 */
function autoArchiveDuplicateDrafts(db: Db, now: Date): string[] {
  const cutoff = new Date(now.getTime() - 24 * 3600_000).toISOString();
  const drafts = db
    .prepare(
      `SELECT a.id, a.team_id, a.owner_user_id, a.title, v.content
         FROM asset a JOIN asset_version v ON v.asset_id = a.id AND v.version = a.current_version
        WHERE a.status = 'draft' AND a.visibility = 'private' AND a.type = 'memory'
          AND a.created_at <= ?
        ORDER BY a.created_at ASC
        LIMIT 40`,
    )
    .all(cutoff) as unknown as { id: string; team_id: string; owner_user_id: string; title: string; content: string }[];

  const deduped: string[] = [];
  for (const d of drafts) {
    const similar = findSimilarAssets(
      db,
      { user: { id: d.owner_user_id } },
      { team_id: d.team_id, exclude_id: d.id, title: d.title, content: d.content, limit: 1 },
    );
    const top = similar[0];
    if (!top || top.reason !== "near_duplicate" || top.similarity < 0.85) continue;
    const asset = reloadAsset(db, d.id);
    if (asset.status !== "draft" || asset.visibility !== "private") continue;
    withTx(db, () => {
      applyStatus(db, asset, "archived");
      writeAudit(db, {
        action: "evolution/dedup-draft",
        actor_user_id: asset.owner_user_id,
        target_type: "asset",
        target_id: asset.id,
        detail: {
          reason: "duplicate of active asset",
          duplicate_of: top.asset_id,
          similarity: top.similarity,
        },
      });
    });
    deduped.push(asset.id);
  }
  return deduped;
}

export function evolutionTick(db: Db, options: EvolutionOptions): EvolutionResult {
  if (!Number.isFinite(options.adoptAfterHours) || options.adoptAfterHours < 0) {
    throw invalid("invalid argument", ["adopt_after_hours must be a non-negative number"]);
  }
  if (!Number.isFinite(options.archiveAfterDays) || options.archiveAfterDays < 0) {
    throw invalid("invalid argument", ["archive_after_days must be a non-negative number"]);
  }
  const supersededDays = options.supersededArchiveAfterDays ?? DEFAULT_SUPERSEDED_ARCHIVE_DAYS;
  if (!Number.isFinite(supersededDays) || supersededDays < 0) {
    throw invalid("invalid argument", ["superseded_archive_after_days must be a non-negative number"]);
  }
  const now = options.now ?? new Date();
  const rows = db
    .prepare(
      `SELECT a.id AS id, a.title AS title, a.created_at AS created_at, a.source AS source, v.content AS content
       FROM asset a JOIN asset_version v ON v.asset_id = a.id AND v.version = a.current_version
       WHERE a.status = 'draft'`,
    )
    .all() as unknown as DraftRow[];
  const adopted: string[] = [];
  const archived: string[] = [];
  for (const row of rows) {
    const ageMs = now.getTime() - new Date(row.created_at).getTime();
    const hasEvidence = hasEvidenceMarker(row.title, row.content);
    const proofCount = parseProofCount(row.source);
    const qualified = hasEvidence || proofCount >= 2;
    if (qualified && ageMs >= options.adoptAfterHours * 3600_000) {
      const asset = reloadAsset(db, row.id);
      if (asset.status !== "draft" || asset.visibility !== "private") continue;
      // 同名会话记忆存在冲突时绝不静默采纳，留给收件箱人工裁决
      if (captureGroup(db, asset).some((a) => a.id !== asset.id)) continue;
      withTx(db, () => {
        // M-3 标记：自动采纳的捕获记忆写 auto_adopted=true，供 autoScheduleLoadouts 降级为 tool 而非 inject
        const nextSource = { ...asset.source, auto_adopted: true };
        db.prepare("UPDATE asset SET source = ? WHERE id = ?").run(JSON.stringify(nextSource), asset.id);
        applyStatus(db, asset, "active");
        writeAudit(db, {
          action: "evolution/auto-adopt",
          actor_user_id: asset.owner_user_id,
          target_type: "asset",
          target_id: asset.id,
          detail: {
            reason: hasEvidence ? "evidence + age" : "multi-session proof + age",
            proof_count: proofCount,
            adopt_after_hours: options.adoptAfterHours,
          },
        });
      });
      adopted.push(asset.id);
    } else if (!qualified && ageMs >= options.archiveAfterDays * 86400_000) {
      const asset = reloadAsset(db, row.id);
      if (asset.status !== "draft") continue;
      withTx(db, () => {
        applyStatus(db, asset, "archived");
        writeAudit(db, {
          action: "evolution/auto-archive",
          actor_user_id: asset.owner_user_id,
          target_type: "asset",
          target_id: asset.id,
          detail: { reason: "stale without evidence", archive_after_days: options.archiveAfterDays },
        });
      });
      archived.push(asset.id);
    }
  }

  // v3.2：先做隐式效用反馈、重复草稿清理与低胜率策略树自然选择，再算显著性降权与自动配装
  const implicitFeedback = recordImplicitFeedback(db, now);
  const dedupedDrafts = autoArchiveDuplicateDrafts(db, now);
  const prunedDecisions = pruneFailingDecisionModels(db, now);

  const feedbackMap = feedbackScoresByAsset(db, 90, now);
  const demoted = autoDemoteByFeedback(db, feedbackMap);
  const expired = autoExpireStalePrivate(db, now);
  const supersededArchived = autoArchiveSupersededPrivate(db, supersededDays, now);

  const autoSummary =
    options.autoLoadout === true
      ? autoScheduleLoadouts(db, {
          autoBudgetChars: options.autoBudgetChars,
          autoInjectMax: options.autoInjectMax,
          autoCatalogMax: options.autoCatalogMax,
          now,
        })
      : undefined;

  return {
    scanned: rows.length,
    adopted,
    archived,
    ...(demoted.length > 0 || options.autoLoadout === true ? { demoted } : {}),
    ...(expired.length > 0 || options.autoLoadout === true ? { expired } : {}),
    ...(supersededArchived.length > 0 || options.autoLoadout === true ? { superseded_archived: supersededArchived } : {}),
    ...(dedupedDrafts.length > 0 ? { deduped_drafts: dedupedDrafts } : {}),
    ...(prunedDecisions.length > 0 ? { pruned_decisions: prunedDecisions } : {}),
    ...(implicitFeedback > 0 ? { implicit_feedback: implicitFeedback } : {}),
    ...(autoSummary !== undefined ? { auto_loadout: autoSummary } : {}),
  };
}

/** SA 手动触发入口（`evolution/tick` 动作）：权限判定在 core。 */
export function evolutionTickAsAdmin(db: Db, actor: User, options: EvolutionOptions): EvolutionResult {
  requireSystemAdmin(actor);
  return evolutionTick(db, options);
}
