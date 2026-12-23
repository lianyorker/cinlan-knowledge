import type { Db } from "./db.js";
import { backupTo, closeDatabase, currentVersion, openDatabase, vecAvailable } from "./db.js";
import { withTx } from "./tx.js";

/**
 * 插件化存储适配层（v2.0 扩展接缝）：
 * - 默认开箱即用 `SqliteStorageBackend`（单进程 + 单 SQLite 文件 + FTS5 + sqlite-vec）；
 * - 暴露最小且稳定的 `StorageBackend` 契约，未来接入外部多节点 PostgreSQL / pgvector 集群时
 *   只需实现同一适配器接口，无需改写上层认知、权限与配装领域逻辑。
 */

export type StorageKind = "sqlite" | "postgres";

export interface StorageHealth {
  kind: StorageKind;
  ok: boolean;
  schema_version: number;
  vector_native: boolean;
  detail?: string;
}

export interface StorageBackend {
  readonly kind: StorageKind;
  readonly raw: Db;
  health(): StorageHealth;
  transaction<T>(fn: () => T): T;
  backup(targetFile: string): void;
  close(): void;
}

export class SqliteStorageBackend implements StorageBackend {
  readonly kind: StorageKind = "sqlite";
  readonly raw: Db;

  constructor(file: string) {
    this.raw = openDatabase({ file });
  }

  health(): StorageHealth {
    return {
      kind: "sqlite",
      ok: true,
      schema_version: currentVersion(this.raw),
      vector_native: vecAvailable(this.raw),
    };
  }

  transaction<T>(fn: () => T): T {
    return withTx(this.raw, fn);
  }

  backup(targetFile: string): void {
    backupTo(this.raw, targetFile);
  }

  close(): void {
    closeDatabase(this.raw);
  }
}

export function createStorageBackend(opts: { kind?: StorageKind; file: string }): StorageBackend {
  const kind = opts.kind ?? "sqlite";
  if (kind === "sqlite") return new SqliteStorageBackend(opts.file);
  throw new Error(`Storage backend "${kind}" requires an external driver plugin; use "sqlite" for embedded single-node mode.`);
}
