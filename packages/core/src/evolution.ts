import type { User } from "@cinlan/knowledge-sdk";
import type { Db } from "./db.js";
import { applyStatus, reloadAsset } from "./asset.js";
import { writeAudit } from "./audit.js";
import { captureGroup } from "./capture.js";
import { invalid } from "./errors.js";
import { requireSystemAdmin } from "./meta.js";
import { withTx } from "./tx.js";

/**
 * 自进化闭环（evolution tick）：让记忆系统不依赖人手动审收件箱也能闭环。
 *
 * 规则（v1）：
 * - 草稿带实证标记（正文含「实证」/「evidence」）且年龄 ≥ adoptAfterHours → 自动采纳
 *   （draft → active，仍 private：只对 owner 可检索，共享仍走审批门）；
 *   存在同名捕获冲突的草稿跳过，留给人工在收件箱裁决。
 * - 草稿无实证标记且年龄 ≥ archiveAfterDays → 自动归档（陈旧候选清出收件箱）。
 *
 * 语义全部复用既有状态机（applyStatus）；每步在单事务内写 audit 留痕。
 * 调用方：hub 定时器（config.evolution）或 SA 手动触发 `evolution/tick`。
 */

export interface EvolutionOptions {
  /** 带实证标记的草稿超过该小时数 → 自动采纳 */
  adoptAfterHours: number;
  /** 无实证标记的草稿超过该天数 → 自动归档 */
  archiveAfterDays: number;
  now?: Date;
}

export interface EvolutionResult {
  scanned: number;
  adopted: string[];
  archived: string[];
}

const EVIDENCE_RE = /实证|evidence/i;

interface DraftRow {
  id: string;
  created_at: string;
  content: string;
}

export function evolutionTick(db: Db, options: EvolutionOptions): EvolutionResult {
  if (!Number.isFinite(options.adoptAfterHours) || options.adoptAfterHours < 0) {
    throw invalid("invalid argument", ["adopt_after_hours must be a non-negative number"]);
  }
  if (!Number.isFinite(options.archiveAfterDays) || options.archiveAfterDays < 0) {
    throw invalid("invalid argument", ["archive_after_days must be a non-negative number"]);
  }
  const now = options.now ?? new Date();
  const rows = db
    .prepare(
      `SELECT a.id AS id, a.created_at AS created_at, v.content AS content
       FROM asset a JOIN asset_version v ON v.asset_id = a.id AND v.version = a.current_version
       WHERE a.status = 'draft'`,
    )
    .all() as unknown as DraftRow[];
  const adopted: string[] = [];
  const archived: string[] = [];
  for (const row of rows) {
    const ageMs = now.getTime() - new Date(row.created_at).getTime();
    const hasEvidence = EVIDENCE_RE.test(row.content);
    if (hasEvidence && ageMs >= options.adoptAfterHours * 3600_000) {
      const asset = reloadAsset(db, row.id);
      if (asset.status !== "draft" || asset.visibility !== "private") continue;
      // 同名会话记忆存在冲突时绝不静默采纳，留给收件箱人工裁决
      if (captureGroup(db, asset).some((a) => a.id !== asset.id)) continue;
      withTx(db, () => {
        applyStatus(db, asset, "active");
        writeAudit(db, {
          action: "evolution/auto-adopt",
          actor_user_id: asset.owner_user_id,
          target_type: "asset",
          target_id: asset.id,
          detail: { reason: "evidence + age", adopt_after_hours: options.adoptAfterHours },
        });
      });
      adopted.push(asset.id);
    } else if (!hasEvidence && ageMs >= options.archiveAfterDays * 86400_000) {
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
  return { scanned: rows.length, adopted, archived };
}

/** SA 手动触发入口（`evolution/tick` 动作）：权限判定在 core。 */
export function evolutionTickAsAdmin(db: Db, actor: User, options: EvolutionOptions): EvolutionResult {
  requireSystemAdmin(actor);
  return evolutionTick(db, options);
}
