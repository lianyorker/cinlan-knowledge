import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  backupTo,
  closeDatabase,
  countUsers,
  createUser,
  createUserKey,
  ensureVec0,
  evolutionTick,
  formatBackupFilename,
  openDatabase,
  pruneBackups,
} from "@cinlan/knowledge-core";
import { createHubServer, SERVER_VERSION, type SchedulerStatus } from "./server.js";
import { loadConfig } from "./config.js";
import { backfillEmbeddings, runConsolidation } from "./cognitive.js";
import { dispatchWebhook } from "./notify.js";
import { loadRuntimeOverride } from "./runtime-config.js";
import { attachClusterBus, getClusterBus } from "./events.js";
import { InMemoryClusterBus, RedisClusterBus } from "./cluster.js";

/** 发布目录与仓库同构（install.md §3）：panel 的构建产物在兄弟包 `packages/panel/dist`。 */
const PANEL_DIR = fileURLToPath(new URL("../../panel/dist", import.meta.url));

const USAGE = `usage:
  cinlan-knowledge bootstrap --config <file> [--name <slug>] [--display-name <text>]
  cinlan-knowledge serve --config <file>
  cinlan-knowledge backup --config <file> --out <file>`;

function die(message: string): never {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function flag(argv: string[], name: string): string | undefined {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined;
}

function mustConfig(argv: string[]) {
  const file = flag(argv, "--config");
  if (!file) die(USAGE);
  const { config, problems } = loadConfig(file);
  if (!config) die(`config invalid:\n  - ${problems.join("\n  - ")}`);
  return config;
}

async function bootstrap(argv: string[]): Promise<void> {
  const config = mustConfig(argv);
  const name = flag(argv, "--name") ?? "admin";
  const displayName = flag(argv, "--display-name") ?? name;

  mkdirSync(config.dataDir, { recursive: true });
  mkdirSync(join(config.dataDir, "dl"), { recursive: true });
  const db = openDatabase({ file: join(config.dataDir, "knowledge.db") });
  if (config.cluster?.redisUrl) {
    attachClusterBus(new RedisClusterBus(config.cluster.redisUrl, config.cluster.nodeId), db);
  } else if (config.cluster?.nodeId) {
    attachClusterBus(new InMemoryClusterBus(config.cluster.nodeId), db);
  }
  try {
    if (countUsers(db) > 0) die(`already bootstrapped: ${config.dataDir} has users`);
    const user = createUser(db, { name, display_name: displayName, is_system_admin: true });
    const key = createUserKey(db, user.id, "bootstrap");
    process.stdout.write(
      JSON.stringify(
        {
          user: { id: user.id, name: user.name, is_system_admin: user.is_system_admin },
          key: key.key,
          dataDir: config.dataDir,
          note: "key is shown once; store it outside the repo",
        },
        null,
        2,
      ) + "\n",
    );
  } finally {
    closeDatabase(db);
  }
}

async function serve(argv: string[]): Promise<void> {
  const config = mustConfig(argv);
  mkdirSync(config.dataDir, { recursive: true });
  // 合并控制台热保存的运行时覆盖配置（<dataDir>/cognitive.runtime.json）
  loadRuntimeOverride(config);
  const db = openDatabase({ file: join(config.dataDir, "knowledge.db") });
  if (config.cluster?.redisUrl) {
    attachClusterBus(new RedisClusterBus(config.cluster.redisUrl, config.cluster.nodeId), db);
  } else if (config.cluster?.nodeId) {
    attachClusterBus(new InMemoryClusterBus(config.cluster.nodeId), db);
  }
  // O-9：配置了 embedding 才建 vec0 索引；扩展加载失败时纯 FTS 降级启动（openDatabase 已尽力加载）
  if (config.embedding !== undefined && !ensureVec0(db, config.embedding.dims)) {
    process.stderr.write(
      JSON.stringify({
        level: "warn",
        msg: "sqlite-vec unavailable; vector search disabled, hub runs pure-FTS",
        dims: config.embedding.dims,
      }) + "\n",
    );
  }
  // P5（optimization-analysis §1.4）：配置了 backup.every 才开自动备份，统一使用 formatBackupFilename 避免轮转排序冲突
  const schedulerState: SchedulerStatus = {
    backup: { enabled: false, every: null, last_run_at: null, last_ok: null, last_error: null, next_run_at: null },
    evolution: { enabled: false, every: null, last_run_at: null, last_ok: null, last_error: null, next_run_at: null },
    cognitive: { enabled: false, every: null, last_run_at: null, last_ok: null, last_error: null, next_run_at: null },
  };
  let backupTimer: ReturnType<typeof setInterval> | null = null;
  if (config.backup !== undefined) {
    const hours = Number(config.backup.every.slice(0, -1));
    const intervalMs = hours * 3600_000;
    const keepCount = config.backup.keep ?? 14;
    schedulerState.backup = {
      enabled: true,
      every: config.backup.every,
      last_run_at: null,
      last_ok: null,
      last_error: null,
      next_run_at: new Date(Date.now() + intervalMs).toISOString(),
    };
    backupTimer = setInterval(() => {
      const started = new Date().toISOString();
      try {
        const dir = join(config.dataDir, "backups");
        const name = formatBackupFilename();
        backupTo(db, join(dir, name));
        const pruned = pruneBackups(dir, keepCount);
        schedulerState.backup.last_run_at = started;
        schedulerState.backup.last_ok = true;
        schedulerState.backup.last_error = null;
        schedulerState.backup.next_run_at = new Date(Date.now() + intervalMs).toISOString();
        process.stderr.write(
          JSON.stringify({ level: "info", msg: "backup written", file: name, ...(pruned.length > 0 ? { pruned } : {}) }) + "\n",
        );
      } catch (err) {
        const message = (err as Error).message;
        schedulerState.backup.last_run_at = started;
        schedulerState.backup.last_ok = false;
        schedulerState.backup.last_error = message;
        schedulerState.backup.next_run_at = new Date(Date.now() + intervalMs).toISOString();
        process.stderr.write(JSON.stringify({ level: "error", msg: "backup failed", error: message }) + "\n");
        void dispatchWebhook(config, "system.error", { component: "scheduler.backup", error: message });
      }
    }, intervalMs);
  }
  // 可热重载的自进化与认知睡眠整理调度器：控制台修改 every 或开关后免重启立即重排定时器
  let evolutionTimer: ReturnType<typeof setInterval> | null = null;
  let cognitiveTimer: ReturnType<typeof setInterval> | null = null;
  const rescheduleTimers = (): void => {
    if (evolutionTimer !== null) {
      clearInterval(evolutionTimer);
      evolutionTimer = null;
    }
    if (config.evolution?.every) {
      const hours = Number(config.evolution.every.slice(0, -1));
      if (Number.isFinite(hours) && hours > 0) {
        const intervalMs = hours * 3600_000;
        schedulerState.evolution = {
          ...schedulerState.evolution,
          enabled: true,
          every: config.evolution.every,
          next_run_at: new Date(Date.now() + intervalMs).toISOString(),
        };
        evolutionTimer = setInterval(() => {
          const liveEvo = config.evolution;
          if (!liveEvo) return;
          const started = new Date().toISOString();
          try {
            const out = evolutionTick(db, {
              adoptAfterHours: liveEvo.adoptAfterHours,
              archiveAfterDays: liveEvo.archiveAfterDays,
              supersededArchiveAfterDays: liveEvo.supersededArchiveAfterDays ?? 7,
              autoLoadout: liveEvo.autoLoadout,
              autoBudgetChars: liveEvo.autoBudgetChars,
              autoInjectMax: liveEvo.autoInjectMax,
              autoCatalogMax: liveEvo.autoCatalogMax,
            });
            schedulerState.evolution.last_run_at = started;
            schedulerState.evolution.last_ok = true;
            schedulerState.evolution.last_error = null;
            schedulerState.evolution.next_run_at = new Date(Date.now() + intervalMs).toISOString();
            process.stderr.write(JSON.stringify({ level: "info", msg: "evolution tick", ...out }) + "\n");
          } catch (err) {
            const message = (err as Error).message;
            schedulerState.evolution.last_run_at = started;
            schedulerState.evolution.last_ok = false;
            schedulerState.evolution.last_error = message;
            schedulerState.evolution.next_run_at = new Date(Date.now() + intervalMs).toISOString();
            process.stderr.write(JSON.stringify({ level: "error", msg: "evolution tick failed", error: message }) + "\n");
            void dispatchWebhook(config, "system.error", { component: "scheduler.evolution", error: message });
          }
        }, intervalMs);
      }
    } else {
      schedulerState.evolution = { ...schedulerState.evolution, enabled: false, every: null, next_run_at: null };
    }

    if (cognitiveTimer !== null) {
      clearInterval(cognitiveTimer);
      cognitiveTimer = null;
    }
    if (config.cognitive?.every) {
      const hours = Number(config.cognitive.every.slice(0, -1));
      if (Number.isFinite(hours) && hours > 0) {
        const intervalMs = hours * 3600_000;
        schedulerState.cognitive = {
          ...schedulerState.cognitive,
          enabled: true,
          every: config.cognitive.every,
          next_run_at: new Date(Date.now() + intervalMs).toISOString(),
        };
        cognitiveTimer = setInterval(() => {
          const sa = db
            .prepare("SELECT id, name, display_name, is_system_admin, status, created_at FROM user WHERE is_system_admin = 1 AND status = 'active' ORDER BY created_at LIMIT 1")
            .get() as { id: string; name: string; display_name: string; is_system_admin: number; status: "active" | "disabled"; created_at: string } | undefined;
          if (!sa) return;
          const started = new Date().toISOString();
          const actor = { ...sa, is_system_admin: true };
          void runConsolidation(db, config, actor)
            .then((out) => {
              schedulerState.cognitive.last_run_at = started;
              schedulerState.cognitive.last_ok = out.errors.length === 0;
              schedulerState.cognitive.last_error = out.errors[0] ?? null;
              schedulerState.cognitive.next_run_at = new Date(Date.now() + intervalMs).toISOString();
              process.stderr.write(JSON.stringify({ level: "info", msg: "cognitive consolidation", ...out }) + "\n");
            })
            .catch((err) => {
              const message = (err as Error).message;
              schedulerState.cognitive.last_run_at = started;
              schedulerState.cognitive.last_ok = false;
              schedulerState.cognitive.last_error = message;
              schedulerState.cognitive.next_run_at = new Date(Date.now() + intervalMs).toISOString();
              process.stderr.write(JSON.stringify({ level: "error", msg: "cognitive consolidation failed", error: message }) + "\n");
              void dispatchWebhook(config, "system.error", { component: "scheduler.cognitive", error: message });
            });
        }, intervalMs);
      }
    } else {
      schedulerState.cognitive = { ...schedulerState.cognitive, enabled: false, every: null, next_run_at: null };
    }
  };
  rescheduleTimers();

  // 启动轻回填（仅配置了服务端向量引擎时）
  if (config.embedding?.provider !== undefined) {
    void backfillEmbeddings(db, config.embedding, { limit: 100 })
      .then((out) => {
        if (out.embedded > 0 || out.errors.length > 0) {
          process.stderr.write(JSON.stringify({ level: "info", msg: "startup embedding backfill", ...out }) + "\n");
        }
      })
      .catch((err) => {
        process.stderr.write(JSON.stringify({ level: "warn", msg: "startup embedding backfill failed", error: (err as Error).message }) + "\n");
      });
  }

  const server = createHubServer({
    db,
    config,
    panelDir: PANEL_DIR,
    onConfigChanged: rescheduleTimers,
    getSchedulerStatus: () => ({
      backup: { ...schedulerState.backup },
      evolution: { ...schedulerState.evolution },
      cognitive: { ...schedulerState.cognitive },
    }),
  });
  if (!existsSync(join(PANEL_DIR, "index.html"))) {
    process.stderr.write(
      JSON.stringify({ level: "warn", msg: "panel is not built; /panel/ returns 404", panelDir: PANEL_DIR, fix: "pnpm -F @cinlan/knowledge-panel build" }) + "\n",
    );
  }
  server.listen(config.listen.port, config.listen.host, () => {
    process.stdout.write(
      JSON.stringify({
        level: "info",
        msg: "hub listening",
        host: config.listen.host,
        port: config.listen.port,
        version: SERVER_VERSION,
      }) + "\n",
    );
  });
  server.on("error", (err) => {
    process.stderr.write(JSON.stringify({ level: "error", msg: "listen failed", error: err.message }) + "\n");
    closeDatabase(db);
    process.exit(1);
  });
  const shutdown = () => {
    if (backupTimer !== null) clearInterval(backupTimer);
    if (evolutionTimer !== null) clearInterval(evolutionTimer);
    if (cognitiveTimer !== null) clearInterval(cognitiveTimer);
    getClusterBus().close();
    server.close(() => {
      closeDatabase(db);
      process.exit(0);
    });
    // 强制退出兜底：10 秒内未完成优雅关闭就结束进程
    setTimeout(() => process.exit(0), 10_000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function backup(argv: string[]): Promise<void> {
  const config = mustConfig(argv);
  const out = flag(argv, "--out");
  if (!out) die("backup requires --out <file>");
  if (existsSync(out)) die(`refusing to overwrite existing file: ${out}`);
  mkdirSync(config.dataDir, { recursive: true });
  const db = openDatabase({ file: join(config.dataDir, "knowledge.db") });
  if (config.cluster?.redisUrl) {
    attachClusterBus(new RedisClusterBus(config.cluster.redisUrl, config.cluster.nodeId), db);
  } else if (config.cluster?.nodeId) {
    attachClusterBus(new InMemoryClusterBus(config.cluster.nodeId), db);
  }
  try {
    backupTo(db, out);
    process.stdout.write(JSON.stringify({ backed_up: out }) + "\n");
  } finally {
    closeDatabase(db);
  }
}

const [command, ...rest] = process.argv.slice(2);
if (command === "bootstrap") await bootstrap(rest);
else if (command === "serve") await serve(rest);
else if (command === "backup") await backup(rest);
else die(USAGE);
