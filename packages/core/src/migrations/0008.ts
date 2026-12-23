import type { Migration } from "../db.js";

/**
 * 迁移 0008 — 自主思考大脑（Autonomous Thinking Brain v3.0）：
 * 1. `trajectory`：领域无关的任务执行轨迹（目标、前提、方法、成败结果、教训与负约束）；
 * 2. `decision_model`：从轨迹与实证归纳出的可复用抽象决策模型（前提 → 策略分支 → 负约束反模式）；
 * 3. `hypothesis`：后台自主推演（Dreaming）生成的盲区假设与备选思路（支持验证闭环回流记忆库）。
 */
const migration0008: Migration = {
  version: 8,
  name: "autonomous_thinking_brain",
  sql: `
CREATE TABLE trajectory (
  id                TEXT PRIMARY KEY,
  team_id           TEXT NOT NULL REFERENCES team(id) ON DELETE CASCADE,
  scope             TEXT NOT NULL DEFAULT 'global',
  actor_user_id     TEXT NOT NULL REFERENCES user(id),
  actor_agent_id    TEXT REFERENCES agent(id) ON DELETE SET NULL,
  goal              TEXT NOT NULL,
  approach          TEXT NOT NULL,
  preconditions     TEXT NOT NULL DEFAULT '',
  outcome           TEXT NOT NULL CHECK (outcome IN ('success','failure','partial')),
  lessons           TEXT NOT NULL DEFAULT '',
  constraints_json  TEXT NOT NULL DEFAULT '[]',
  tags_json         TEXT NOT NULL DEFAULT '[]',
  related_assets    TEXT NOT NULL DEFAULT '[]',
  visibility        TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','team')),
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
  created_at        TEXT NOT NULL
);

CREATE INDEX idx_trajectory_team_scope ON trajectory(team_id, scope, created_at DESC);
CREATE INDEX idx_trajectory_outcome ON trajectory(team_id, outcome, created_at DESC);

CREATE TABLE decision_model (
  id                TEXT PRIMARY KEY,
  team_id           TEXT NOT NULL REFERENCES team(id) ON DELETE CASCADE,
  scope             TEXT NOT NULL DEFAULT 'global',
  slug              TEXT NOT NULL,
  title             TEXT NOT NULL,
  domain_tags       TEXT NOT NULL DEFAULT '[]',
  preconditions     TEXT NOT NULL DEFAULT '',
  strategies_json   TEXT NOT NULL DEFAULT '[]',
  anti_patterns     TEXT NOT NULL DEFAULT '[]',
  confidence        REAL NOT NULL DEFAULT 0.65,
  evidence_count    INTEGER NOT NULL DEFAULT 1,
  status            TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','superseded','archived')),
  created_by        TEXT NOT NULL REFERENCES user(id),
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  UNIQUE(team_id, scope, slug)
);

CREATE INDEX idx_decision_team_scope ON decision_model(team_id, scope, status, confidence DESC);

CREATE TABLE hypothesis (
  id                TEXT PRIMARY KEY,
  team_id           TEXT NOT NULL REFERENCES team(id) ON DELETE CASCADE,
  scope             TEXT NOT NULL DEFAULT 'global',
  title             TEXT NOT NULL,
  problem_pattern   TEXT NOT NULL,
  reasoning         TEXT NOT NULL,
  suggested_paths   TEXT NOT NULL DEFAULT '[]',
  novelty_score     REAL NOT NULL DEFAULT 0.7,
  confidence        REAL NOT NULL DEFAULT 0.6,
  status            TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','validated','rejected','dismissed')),
  visibility        TEXT NOT NULL DEFAULT 'team' CHECK (visibility IN ('private','team')),
  source_ids        TEXT NOT NULL DEFAULT '[]',
  created_by        TEXT NOT NULL REFERENCES user(id),
  validated_note    TEXT,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL
);

CREATE INDEX idx_hypothesis_team_status ON hypothesis(team_id, status, updated_at DESC);
`,
};

export default migration0008;
