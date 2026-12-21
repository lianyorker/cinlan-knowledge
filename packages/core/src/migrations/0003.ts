import type { Migration } from "../db.js";

/**
 * v3：效用反馈闭环（M4）。
 * 记录用户或 Agent 对单条资产的真实效用反馈（helpful / outdated / wrong），
 * 供自进化显著性引擎（computeSalience）做正向强化与负向降权/自动淘汰。
 */
const migration: Migration = {
  version: 3,
  name: "asset-feedback",
  sql: `
CREATE TABLE asset_feedback (
  id TEXT PRIMARY KEY,
  asset_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  agent_id TEXT,
  outcome TEXT NOT NULL CHECK (outcome IN ('helpful', 'outdated', 'wrong')),
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (asset_id) REFERENCES asset (id) ON DELETE CASCADE,
  FOREIGN KEY (user_id) REFERENCES user (id) ON DELETE CASCADE,
  FOREIGN KEY (agent_id) REFERENCES agent (id) ON DELETE SET NULL
);
CREATE INDEX idx_asset_feedback_asset ON asset_feedback (asset_id, created_at);
CREATE INDEX idx_asset_feedback_user ON asset_feedback (user_id, created_at);
`,
};

export default migration;
