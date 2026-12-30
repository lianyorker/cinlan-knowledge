import type { Migration } from "../db.js";

/**
 * 迁移 0009 — 策略自演化与私有决策树隔离（Self-Evolution Closed Loop v3.1）：
 * 1. `decision_model.visibility`：支持个人私有决策树（`private`）与团队共享决策树（`team`）严格隔离，
 *    让单人用户也能在完全不泄露隐私的前提下自动演化个人策略树；
 * 2. `success_count` / `failure_count` / `version`：记录每次真实任务轨迹验证后的胜败统计与迭代版本，
 *    支撑贝叶斯置信度校准与策略分支自我淘汰/分叉演化。
 */
const migration0009: Migration = {
  version: 9,
  name: "decision_strategy_self_evolution",
  sql: `
ALTER TABLE decision_model ADD COLUMN visibility TEXT NOT NULL DEFAULT 'team' CHECK (visibility IN ('private','team'));
ALTER TABLE decision_model ADD COLUMN success_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE decision_model ADD COLUMN failure_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE decision_model ADD COLUMN version INTEGER NOT NULL DEFAULT 1;

CREATE INDEX idx_decision_team_vis ON decision_model(team_id, visibility, status, confidence DESC);
`,
};

export default migration0009;
