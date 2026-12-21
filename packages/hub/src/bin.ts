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
  openDatabase,
  pruneBackups,
} from "@cinlan/knowledge-core";
import { createHubServer, SERVER_VERSION } from "./server.js";
import { loadConfig } from "./config.js";
import { backfillEmbeddings, runConsolidation } from "./cognitive.js";
import { loadRuntimeOverride } from "./runtime-config.js";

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
  // P5（optimization-analysis §1.4）：配置了 backup.every 才开自动备份，并按 backup.keep（默认 14）自动轮转清理旧备份
  let backupTimer: ReturnType<typeof setInterval> | null = null;
  if (config.backup !== undefined) {
    const hours = Number(config.backup.every.slice(0, -1));
    const keepCount = config.backup.keep ?? 14;
    backupTimer = setInterval(() => {
      try {
        const dir = join(config.dataDir, "backups");
        const name = `knowledge-${new Date().toISOString().replace(/[:.]/g, "-")}.db`;
        backupTo(db, join(dir, name));
        const pruned = pruneBackups(dir, keepCount);
        process.stderr.write(
          JSON.stringify({ level: "info", msg: "backup written", file: name, ...(pruned.length > 0 ? { pruned } : {}) }) + "\n",
        );
      } catch (err) {
        process.stderr.write(JSON.stringify({ level: "error", msg: "backup failed", error: (err as Error).message }) + "\n");
      }
    }, hours * 3600_000);
  }
  // 自进化闭环（v1/v2）：草稿自愈 + 负反馈降权 + 可选 M1 自动工作记忆调度
  let evolutionTimer: ReturnType<typeof setInterval> | null = null;
  if (config.evolution !== undefined) {
    const evo = config.evolution;
    const hours = Number(evo.every.slice(0, -1));
    evolutionTimer = setInterval(() => {
      const liveEvo = config.evolution;
      if (!liveEvo) return;
      try {
        const out = evolutionTick(db, {
          adoptAfterHours: liveEvo.adoptAfterHours,
          archiveAfterDays: liveEvo.archiveAfterDays,
          autoLoadout: liveEvo.autoLoadout,
          autoBudgetChars: liveEvo.autoBudgetChars,
          autoInjectMax: liveEvo.autoInjectMax,
          autoCatalogMax: liveEvo.autoCatalogMax,
        });
        process.stderr.write(JSON.stringify({ level: "info", msg: "evolution tick", ...out }) + "\n");
      } catch (err) {
        process.stderr.write(JSON.stringify({ level: "error", msg: "evolution tick failed", error: (err as Error).message }) + "\n");
      }
    }, hours * 3600_000);
  }
  // M2 启动轻回填 + M3 睡眠整理定时器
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
  let cognitiveTimer: ReturnType<typeof setInterval> | null = null;
  if (config.cognitive?.every !== undefined) {
    const hours = Number(config.cognitive.every.slice(0, -1));
    cognitiveTimer = setInterval(() => {
      const sa = db
        .prepare("SELECT id, name, display_name, is_system_admin, status, created_at FROM user WHERE is_system_admin = 1 AND status = 'active' ORDER BY created_at LIMIT 1")
        .get() as { id: string; name: string; display_name: string; is_system_admin: number; status: "active" | "disabled"; created_at: string } | undefined;
      if (!sa) return;
      const actor = { ...sa, is_system_admin: true };
      void runConsolidation(db, config, actor)
        .then((out) => {
          process.stderr.write(JSON.stringify({ level: "info", msg: "cognitive consolidation", ...out }) + "\n");
        })
        .catch((err) => {
          process.stderr.write(JSON.stringify({ level: "error", msg: "cognitive consolidation failed", error: (err as Error).message }) + "\n");
        });
    }, hours * 3600_000);
  }
  const server = createHubServer({ db, config, panelDir: PANEL_DIR });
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
