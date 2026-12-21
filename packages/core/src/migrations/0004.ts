import type { Migration } from "../db.js";

/**
 * v4：知识图谱关联表（asset_link）。
 * 在同团队记忆/技能/文档间建立显式或自进化发现的语义有向边
 * （derived_from / supersedes / relates_to / contradicts / depends_on），
 * 供星图突触渲染、1-hop 图谱扩展检索与 Auto-Reflect 溯源使用。
 */
const migration: Migration = {
  version: 4,
  name: "asset-link-graph",
  sql: `
CREATE TABLE asset_link (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  from_asset_id TEXT NOT NULL,
  to_asset_id TEXT NOT NULL,
  relation TEXT NOT NULL CHECK (relation IN ('derived_from', 'supersedes', 'relates_to', 'contradicts', 'depends_on')),
  weight REAL NOT NULL DEFAULT 1.0,
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'auto')),
  note TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (from_asset_id, to_asset_id, relation),
  FOREIGN KEY (team_id) REFERENCES team (id) ON DELETE CASCADE,
  FOREIGN KEY (from_asset_id) REFERENCES asset (id) ON DELETE CASCADE,
  FOREIGN KEY (to_asset_id) REFERENCES asset (id) ON DELETE CASCADE,
  FOREIGN KEY (created_by) REFERENCES user (id) ON DELETE CASCADE
);
CREATE INDEX idx_asset_link_team ON asset_link (team_id);
CREATE INDEX idx_asset_link_from ON asset_link (from_asset_id);
CREATE INDEX idx_asset_link_to ON asset_link (to_asset_id);
`,
};

export default migration;
