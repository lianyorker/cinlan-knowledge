/**
 * 迁移 0007（v1.1–v2.0 云端认知大脑内核）：
 * - asset.scope：项目/仓库上下文作用域（默认 'global'，支持 'project:<slug>' 等），彻底解决跨项目上下文挤占；
 * - asset.memory_kind：认识论分型（directive / world / experience / observation / NULL）；
 * - asset.occurred_at：事件实际发生时间（双时间轴，与录入时间 created_at 解耦）；
 * - entity / entity_mention：轻量级高信噪比实体图谱表（供 4 路并行召回的实体 2-hop 扩散使用）；
 * - living_page：常驻源查询活页面（Component Map / Conventions / Key Decisions / Initiatives）；
 * - llm_log：大模型与外部向量调用可观测日志表（仅存元数据，绝不存密钥或私有正文）。
 */
export const version = 7;
export const name = "cognitive_brain_v2";

export const sql = `
ALTER TABLE asset ADD COLUMN scope TEXT NOT NULL DEFAULT 'global';
ALTER TABLE asset ADD COLUMN memory_kind TEXT;
ALTER TABLE asset ADD COLUMN occurred_at TEXT;

CREATE INDEX IF NOT EXISTS idx_asset_team_scope_status ON asset (team_id, scope, status);
CREATE INDEX IF NOT EXISTS idx_asset_team_kind_status ON asset (team_id, memory_kind, status);
CREATE INDEX IF NOT EXISTS idx_asset_team_occurred ON asset (team_id, occurred_at);

CREATE TABLE IF NOT EXISTS entity (
  id            TEXT PRIMARY KEY,
  team_id       TEXT NOT NULL REFERENCES team(id) ON DELETE CASCADE,
  canonical     TEXT NOT NULL,
  kind          TEXT NOT NULL DEFAULT 'concept',
  aliases       TEXT NOT NULL DEFAULT '[]',
  mention_count INTEGER NOT NULL DEFAULT 0,
  first_seen_at TEXT NOT NULL,
  last_seen_at  TEXT NOT NULL,
  UNIQUE (team_id, canonical)
);

CREATE INDEX IF NOT EXISTS idx_entity_team_mentions ON entity (team_id, mention_count DESC, canonical);
CREATE INDEX IF NOT EXISTS idx_entity_team_kind ON entity (team_id, kind, mention_count DESC);

CREATE TABLE IF NOT EXISTS entity_mention (
  entity_id  TEXT NOT NULL REFERENCES entity(id) ON DELETE CASCADE,
  asset_id   TEXT NOT NULL REFERENCES asset(id) ON DELETE CASCADE,
  weight     REAL NOT NULL DEFAULT 1.0,
  created_at TEXT NOT NULL,
  PRIMARY KEY (entity_id, asset_id)
);

CREATE INDEX IF NOT EXISTS idx_entity_mention_asset ON entity_mention (asset_id);
CREATE INDEX IF NOT EXISTS idx_entity_mention_entity ON entity_mention (entity_id, weight DESC);

CREATE TABLE IF NOT EXISTS living_page (
  id                   TEXT PRIMARY KEY,
  team_id              TEXT NOT NULL REFERENCES team(id) ON DELETE CASCADE,
  slug                 TEXT NOT NULL,
  title                TEXT NOT NULL,
  scope                TEXT NOT NULL DEFAULT 'global',
  source_query         TEXT NOT NULL,
  instructions         TEXT NOT NULL DEFAULT '',
  asset_id             TEXT REFERENCES asset(id) ON DELETE SET NULL,
  status               TEXT NOT NULL DEFAULT 'active',
  dirty                INTEGER NOT NULL DEFAULT 1,
  last_error           TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  based_on             TEXT NOT NULL DEFAULT '[]',
  refreshed_at         TEXT,
  created_by           TEXT NOT NULL REFERENCES user(id),
  created_at           TEXT NOT NULL,
  updated_at           TEXT NOT NULL,
  UNIQUE (team_id, scope, slug)
);

CREATE INDEX IF NOT EXISTS idx_living_page_team_scope ON living_page (team_id, scope, status);
CREATE INDEX IF NOT EXISTS idx_living_page_dirty ON living_page (team_id, dirty, status);

CREATE TABLE IF NOT EXISTS llm_log (
  id                TEXT PRIMARY KEY,
  team_id           TEXT,
  operation         TEXT NOT NULL,
  provider          TEXT NOT NULL,
  model             TEXT NOT NULL,
  ok                INTEGER NOT NULL,
  latency_ms        INTEGER NOT NULL,
  prompt_chars      INTEGER NOT NULL DEFAULT 0,
  response_chars    INTEGER NOT NULL DEFAULT 0,
  prompt_tokens     INTEGER,
  completion_tokens INTEGER,
  error             TEXT,
  created_at        TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_llm_log_created ON llm_log (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_llm_log_op ON llm_log (operation, created_at DESC);
`;

export default { version, name, sql };
