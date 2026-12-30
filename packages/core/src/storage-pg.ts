import type { StorageHealth, StorageKind } from "./storage.js";

/**
 * PostgreSQL 17 + pgvector + pg_trgm 企业级集群存储适配层（v3.0）：
 * - 提供与 SQLite Schema v8 完全同构的 PostgreSQL DDL（含 HNSW 向量索引与 GIN 全文索引）；
 * - 采用运行时按需动态加载 `pg` 驱动，零硬依赖拖累单机 SQLite 用户；
 * - 支持多无状态 Hub 节点共享同一主库/读写分离集群，突破单机写锁瓶颈。
 */

export const POSTGRES_SCHEMA_VERSION = 10;

export function buildPostgresSchemaSql(vectorDims = 1024): string {
  const dims = Number.isInteger(vectorDims) && vectorDims >= 64 && vectorDims <= 4096 ? vectorDims : 1024;
  return `-- Cinlan Memory Hub v3.0 — PostgreSQL + pgvector Cluster Schema (v${POSTGRES_SCHEMA_VERSION})
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE TABLE IF NOT EXISTS ck_schema_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  schema_version INTEGER NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ck_user (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  is_system_admin BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ck_team (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  review_mode TEXT NOT NULL DEFAULT 'share' CHECK (review_mode IN ('off','share','all')),
  allow_self_approve BOOLEAN NOT NULL DEFAULT FALSE,
  template_agent_id TEXT,
  created_by TEXT NOT NULL REFERENCES ck_user(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ck_asset (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES ck_team(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('memory','skill','wiki','codegraph')),
  name TEXT,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  layer TEXT,
  scope TEXT NOT NULL DEFAULT 'global',
  memory_kind TEXT CHECK (memory_kind IS NULL OR memory_kind IN ('directive','world','experience','observation')),
  occurred_at TIMESTAMPTZ,
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('private','team','restricted','agent')),
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','deprecated','archived')),
  owner_user_id TEXT NOT NULL REFERENCES ck_user(id),
  current_version INTEGER NOT NULL DEFAULT 1,
  usage_count INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ,
  source_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ck_asset_team_scope ON ck_asset(team_id, scope, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_ck_asset_trgm ON ck_asset USING GIN ((title || ' ' || summary) gin_trgm_ops);

CREATE TABLE IF NOT EXISTS ck_asset_embedding (
  asset_id TEXT NOT NULL REFERENCES ck_asset(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  chunk_idx INTEGER NOT NULL DEFAULT 0,
  model TEXT NOT NULL,
  embedding vector(${dims}) NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (asset_id, version, chunk_idx)
);

CREATE INDEX IF NOT EXISTS idx_ck_asset_embedding_hnsw
  ON ck_asset_embedding USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);

CREATE TABLE IF NOT EXISTS ck_entity (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES ck_team(id) ON DELETE CASCADE,
  canonical TEXT NOT NULL,
  kind TEXT NOT NULL,
  aliases JSONB NOT NULL DEFAULT '[]'::jsonb,
  mention_count INTEGER NOT NULL DEFAULT 0,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(team_id, canonical)
);

CREATE TABLE IF NOT EXISTS ck_living_page (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES ck_team(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'global',
  source_query TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  asset_id TEXT REFERENCES ck_asset(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'active',
  dirty BOOLEAN NOT NULL DEFAULT TRUE,
  based_on JSONB NOT NULL DEFAULT '[]'::jsonb,
  refreshed_at TIMESTAMPTZ,
  created_by TEXT NOT NULL REFERENCES ck_user(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(team_id, scope, slug)
);

CREATE TABLE IF NOT EXISTS ck_trajectory (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES ck_team(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'global',
  actor_user_id TEXT NOT NULL REFERENCES ck_user(id),
  actor_agent_id TEXT,
  goal TEXT NOT NULL,
  approach TEXT NOT NULL,
  preconditions TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL CHECK (outcome IN ('success','failure','partial')),
  lessons TEXT NOT NULL DEFAULT '',
  constraints_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  tags_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  visibility TEXT NOT NULL DEFAULT 'private',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ck_decision_model (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES ck_team(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'global',
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  domain_tags JSONB NOT NULL DEFAULT '[]'::jsonb,
  preconditions TEXT NOT NULL DEFAULT '',
  strategies_json JSONB NOT NULL DEFAULT '[]'::jsonb,
  anti_patterns JSONB NOT NULL DEFAULT '[]'::jsonb,
  confidence REAL NOT NULL DEFAULT 0.7,
  evidence_count INTEGER NOT NULL DEFAULT 1,
  visibility TEXT NOT NULL DEFAULT 'team' CHECK (visibility IN ('private','team')),
  success_count INTEGER NOT NULL DEFAULT 0,
  failure_count INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'active',
  created_by TEXT NOT NULL REFERENCES ck_user(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(team_id, scope, slug)
);

CREATE TABLE IF NOT EXISTS ck_hypothesis (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL REFERENCES ck_team(id) ON DELETE CASCADE,
  scope TEXT NOT NULL DEFAULT 'global',
  title TEXT NOT NULL,
  problem_pattern TEXT NOT NULL,
  reasoning TEXT NOT NULL,
  suggested_paths JSONB NOT NULL DEFAULT '[]'::jsonb,
  novelty_score REAL NOT NULL DEFAULT 0.7,
  confidence REAL NOT NULL DEFAULT 0.6,
  status TEXT NOT NULL DEFAULT 'open',
  visibility TEXT NOT NULL DEFAULT 'team',
  source_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by TEXT NOT NULL REFERENCES ck_user(id),
  validated_note TEXT,
  verification_spec TEXT NOT NULL DEFAULT '',
  claimed_by TEXT REFERENCES ck_user(id) ON DELETE SET NULL,
  claimed_at TIMESTAMPTZ,
  claim_expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO ck_schema_meta (id, schema_version) VALUES (1, ${POSTGRES_SCHEMA_VERSION})
  ON CONFLICT (id) DO UPDATE SET schema_version = EXCLUDED.schema_version, updated_at = NOW();
`;
}

export interface PostgresPoolLike {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, unknown>[] }>;
  end(): Promise<void>;
}

export interface PostgresAdapterOptions {
  connectionString: string;
  vectorDims?: number;
  poolFactory?: (connectionString: string) => Promise<PostgresPoolLike>;
}

/** 集群模式 PostgreSQL + pgvector 适配器（支持真连接与可注入 mock pool 单元测试）。 */
export class PostgresStorageAdapter {
  readonly kind: StorageKind = "postgres";
  private readonly connectionString: string;
  private readonly vectorDims: number;
  private readonly poolFactory?: (connectionString: string) => Promise<PostgresPoolLike>;
  private pool: PostgresPoolLike | null = null;

  constructor(opts: PostgresAdapterOptions) {
    if (!opts.connectionString || !/^postgres(?:ql)?:\/\//i.test(opts.connectionString)) {
      throw new Error("postgres connectionString must start with postgres:// or postgresql://");
    }
    this.connectionString = opts.connectionString;
    this.vectorDims = opts.vectorDims ?? 1024;
    this.poolFactory = opts.poolFactory;
  }

  async connect(): Promise<void> {
    if (this.pool) return;
    if (this.poolFactory) {
      this.pool = await this.poolFactory(this.connectionString);
      return;
    }
    const modName = "pg";
    const pgMod = (await import(modName).catch(() => null)) as {
      Pool?: new (opts: { connectionString: string; max?: number; idleTimeoutMillis?: number }) => PostgresPoolLike;
    } | null;
    if (!pgMod?.Pool) {
      throw new Error("Optional driver 'pg' is not installed. Run `pnpm add pg` to enable PostgreSQL cluster storage.");
    }
    this.pool = new pgMod.Pool({ connectionString: this.connectionString, max: 20, idleTimeoutMillis: 30_000 });
  }

  async migrate(): Promise<void> {
    await this.connect();
    await this.pool!.query(buildPostgresSchemaSql(this.vectorDims));
  }

  async health(): Promise<StorageHealth> {
    try {
      await this.connect();
      const ver = await this.pool!.query("SELECT schema_version FROM ck_schema_meta WHERE id = 1");
      const ext = await this.pool!.query("SELECT extname FROM pg_extension WHERE extname = 'vector'");
      return {
        kind: "postgres",
        ok: true,
        schema_version: Number(ver.rows[0]?.["schema_version"] ?? POSTGRES_SCHEMA_VERSION),
        vector_native: ext.rows.length > 0,
      };
    } catch (err) {
      return {
        kind: "postgres",
        ok: false,
        schema_version: 0,
        vector_native: false,
        detail: (err as Error).message,
      };
    }
  }

  async query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]> {
    await this.connect();
    const res = await this.pool!.query(sql, params);
    return res.rows as T[];
  }

  async close(): Promise<void> {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
  }
}
