import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { ResolvedConfig } from "./config.js";
import { rpc } from "./rpc.js";

/**
 * Git 仓库一键冷启动引擎（`ck import --git <repo>`）+ 项目作用域自动检测（`detectGitScope`）。
 * 安全红线：
 * 1. 全程只调用 `execFileSync("git", [...args])`，绝不拼接 shell 字符串，免疫命令注入；
 * 2. 只读浅层目录结构、README/清单与近期 commit 摘要，绝不读取 `.env` / 密钥文件 / `node_modules`。
 */

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  "dist",
  "lib",
  "build",
  "target",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "coverage",
  "__pycache__",
  ".venv",
  "venv",
]);

export function toProjectScope(rawName: string): string {
  const slug = rawName
    .trim()
    .toLowerCase()
    .replace(/\.git$/i, "")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64);
  return slug ? `project:${slug}` : "global";
}

/** 安全探测指定工作目录所属的 Git 仓库作用域（失败静默返回 undefined，绝不阻断调用）。 */
export function detectGitScope(cwd: string = process.cwd()): string | undefined {
  try {
    const resolved = resolve(cwd);
    if (!existsSync(resolved)) return undefined;
    const top = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: resolved,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 1500,
    }).trim();
    if (!top) return undefined;
    return toProjectScope(basename(top));
  } catch {
    return undefined;
  }
}

export interface GitCommitSummary {
  sha: string;
  date: string;
  author: string;
  subject: string;
  files: string[];
}

export interface ScannedGitRepo {
  root: string;
  repoName: string;
  scope: string;
  branch: string;
  topEntries: string[];
  readmeExcerpt: string;
  manifestSummary: string;
  commits: GitCommitSummary[];
}

function readSafeText(filePath: string, maxChars: number): string {
  try {
    if (!existsSync(filePath)) return "";
    const st = statSync(filePath);
    if (!st.isFile() || st.size > 512 * 1024) return "";
    return readFileSync(filePath, "utf8").slice(0, maxChars).trim();
  } catch {
    return "";
  }
}

function summarizeManifest(root: string): string {
  const lines: string[] = [];
  const pkgPath = join(root, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        name?: string;
        version?: string;
        description?: string;
        scripts?: Record<string, string>;
        dependencies?: Record<string, string>;
      };
      lines.push(`package.json: ${pkg.name ?? "unnamed"}@${pkg.version ?? "0.0.0"}`);
      if (pkg.description) lines.push(`description: ${pkg.description}`);
      if (pkg.scripts) lines.push(`scripts: ${Object.keys(pkg.scripts).slice(0, 12).join(", ")}`);
      if (pkg.dependencies) lines.push(`dependencies: ${Object.keys(pkg.dependencies).slice(0, 16).join(", ")}`);
    } catch {
      // ignore malformed json
    }
  }
  for (const name of ["pyproject.toml", "Cargo.toml", "go.mod", "pom.xml", "pnpm-workspace.yaml"]) {
    const p = join(root, name);
    if (existsSync(p)) {
      lines.push(`${name}:\n${readSafeText(p, 800)}`);
    }
  }
  return lines.join("\n\n").slice(0, 3500);
}

/** 扫描本地 Git 仓库目录结构、README/Manifest 与最近 N 条提交（全程 execFileSync，无 shell）。 */
export function scanGitRepo(repoDir: string, opts: { commits?: number; scope?: string } = {}): ScannedGitRepo {
  const abs = resolve(repoDir);
  if (!existsSync(abs)) throw new Error(`git repo directory not found: ${abs}`);
  const top = execFileSync("git", ["rev-parse", "--show-toplevel"], {
    cwd: abs,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 5000,
  }).trim();
  const root = resolve(top);
  const repoName = basename(root);
  const scope = opts.scope ? (opts.scope.startsWith("project:") || opts.scope === "global" ? opts.scope : toProjectScope(opts.scope)) : toProjectScope(repoName);

  let branch = "HEAD";
  try {
    branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 3000,
    }).trim() || "HEAD";
  } catch {
    // detached or empty repo
  }

  // 浅层扫描根目录及一级子目录（跳过 IGNORED_DIRS，绝不递归 node_modules）
  const topEntries: string[] = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (IGNORED_DIRS.has(entry.name) || entry.name.startsWith(".env")) continue;
    if (entry.isDirectory()) {
      const sub = readdirSync(join(root, entry.name), { withFileTypes: true })
        .filter((e) => !IGNORED_DIRS.has(e.name) && !e.name.startsWith(".env"))
        .slice(0, 12)
        .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
      topEntries.push(`${entry.name}/ (${sub.join(", ")})`);
    } else {
      topEntries.push(entry.name);
    }
  }

  const readmeExcerpt =
    readSafeText(join(root, "README.md"), 4500) ||
    readSafeText(join(root, "readme.md"), 4500) ||
    readSafeText(join(root, "AGENTS.md"), 3500);
  const manifestSummary = summarizeManifest(root);

  const commitLimit = Math.max(1, Math.min(200, opts.commits ?? 40));
  const commits: GitCommitSummary[] = [];
  try {
    const rawLog = execFileSync(
      "git",
      ["log", "-n", String(commitLimit), "--no-merges", "--date=iso-strict", "--name-only", "--format=@@@%H|%cI|%an|%s"],
      {
        cwd: root,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 10_000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    for (const block of rawLog.split("@@@").map((s) => s.trim()).filter(Boolean)) {
      const lines = block.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const header = lines[0] ?? "";
      const [sha = "", date = "", author = "", ...subjParts] = header.split("|");
      const subject = subjParts.join("|").trim();
      if (!sha || !subject) continue;
      commits.push({
        sha: sha.slice(0, 10),
        date,
        author,
        subject,
        files: lines.slice(1).slice(0, 12),
      });
    }
  } catch {
    // 仓库尚无 commit 时允许仅导入目录与文档
  }

  return { root, repoName, scope, branch, topEntries: topEntries.slice(0, 40), readmeExcerpt, manifestSummary, commits };
}

export interface GitImportOptions {
  config: ResolvedConfig;
  repoDir: string;
  team?: string;
  scope?: string;
  commits?: number;
  tags?: string[];
  share?: boolean;
  bootstrapPages?: boolean;
  dryRun?: boolean;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface GitImportReport {
  ok: boolean;
  dry_run: boolean;
  repo: string;
  scope: string;
  branch: string;
  commits_scanned: number;
  created: number;
  shared: number;
  pages_bootstrapped: number;
  asset_ids: string[];
  errors: string[];
}

export async function runGitImport(options: GitImportOptions): Promise<GitImportReport> {
  const scanned = scanGitRepo(options.repoDir, { commits: options.commits, scope: options.scope });
  const baseTags = [...new Set(["git-import", scanned.repoName.toLowerCase().slice(0, 28), ...(options.tags ?? [])])];

  // 构建 2~4 条高信噪比结构化初始记忆：1) 架构与目录全景 2) 近期演进与关键提交脉络（分批）
  const docs: { title: string; summary: string; content: string; memory_kind: "world" | "experience"; occurred_at?: string; tags: string[] }[] = [];

  const archContent = [
    `# ${scanned.repoName} — 仓库结构与技术栈概览`,
    "",
    `- **作用域**: \`${scanned.scope}\` · 分支: \`${scanned.branch}\``,
    "",
    "## 目录与模块布局",
    ...scanned.topEntries.map((e) => `- ${e}`),
    ...(scanned.manifestSummary ? ["", "## 项目清单与脚本", "```", scanned.manifestSummary, "```"] : []),
    ...(scanned.readmeExcerpt ? ["", "## README 摘录", scanned.readmeExcerpt] : []),
  ].join("\n");

  docs.push({
    title: `[${scanned.repoName}] 仓库模块结构与入口地图`,
    summary: `${scanned.repoName} (${scanned.scope}) 目录布局、技术栈清单与 README 概览`,
    content: archContent.slice(0, 24_000),
    memory_kind: "world",
    occurred_at: scanned.commits[0]?.date,
    tags: [...baseTags, "architecture"],
  });

  // 按每批 15 条 commit 汇总近期迭代演进脉络
  const batchSize = 15;
  for (let i = 0; i < scanned.commits.length; i += batchSize) {
    const slice = scanned.commits.slice(i, i + batchSize);
    if (slice.length === 0) continue;
    const newest = slice[0]!;
    const oldest = slice[slice.length - 1]!;
    const batchIdx = Math.floor(i / batchSize) + 1;
    const lines = [
      `# ${scanned.repoName} 演进历史（批次 #${batchIdx}：${oldest.date.slice(0, 10)} ~ ${newest.date.slice(0, 10)}）`,
      "",
      ...slice.map((c) => {
        const filesHint = c.files.length > 0 ? ` — 改动: ${c.files.slice(0, 5).join(", ")}` : "";
        return `- \`${c.sha}\` (${c.date.slice(0, 10)} · ${c.author}) **${c.subject}**${filesHint}`;
      }),
    ];
    docs.push({
      title: `[${scanned.repoName}] Git 演进记录 #${batchIdx} (${oldest.date.slice(0, 10)}~${newest.date.slice(0, 10)})`,
      summary: `包含 ${slice.length} 条提交：${slice.slice(0, 3).map((c) => c.subject).join("；")}`.slice(0, 220),
      content: lines.join("\n"),
      memory_kind: "experience",
      occurred_at: newest.date,
      tags: [...baseTags, "git-history"],
    });
  }

  const report: GitImportReport = {
    ok: true,
    dry_run: options.dryRun === true,
    repo: scanned.repoName,
    scope: scanned.scope,
    branch: scanned.branch,
    commits_scanned: scanned.commits.length,
    created: 0,
    shared: 0,
    pages_bootstrapped: 0,
    asset_ids: [],
    errors: [],
  };

  if (options.dryRun) {
    report.created = docs.length;
    process.stdout.write(JSON.stringify({ ...report, preview_titles: docs.map((d) => d.title) }, null, 2) + "\n");
    return report;
  }

  const hub = options.config.hub;
  const key = options.config.key;
  if (!hub || !key) throw new Error("hub url or user key not configured");

  // 若未显式指定 team，自动从 auth/verify 取唯一团队
  let team = options.team;
  if (!team) {
    const verify = await rpc({ hub, key, action: "auth/verify", body: {}, timeoutMs: options.timeoutMs, fetchImpl: options.fetchImpl });
    if (verify.code !== 0) throw new Error(`auth/verify failed: ${verify.message}`);
    const teams = ((verify.data as { teams?: { team: string }[] }).teams ?? []).map((t) => t.team);
    if (teams.length === 1) team = teams[0];
    else throw new Error(`--team is required (available teams: ${teams.join(", ") || "none"})`);
  }

  for (const doc of docs) {
    const res = await rpc({
      hub,
      key,
      action: "asset/create",
      body: {
        team,
        type: "memory",
        title: doc.title,
        summary: doc.summary,
        content: doc.content,
        tags: doc.tags,
        layer: "atom",
        scope: scanned.scope,
        memory_kind: doc.memory_kind,
        deduplicate: true,
        ...(doc.occurred_at ? { occurred_at: doc.occurred_at } : {}),
      },
      timeoutMs: options.timeoutMs ?? 15_000,
      fetchImpl: options.fetchImpl,
    });
    if (res.code !== 0) {
      report.errors.push(`${doc.title}: ${res.message}`);
      continue;
    }
    const id = ((res.data as { asset?: { id?: string } }).asset?.id) ?? "";
    if (id) {
      report.created++;
      report.asset_ids.push(id);
      if (options.share) {
        const sh = await rpc({
          hub,
          key,
          action: "asset/set-visibility",
          body: { asset_id: id, visibility: "team", note: `ck import --git (${scanned.scope})` },
          timeoutMs: options.timeoutMs ?? 10_000,
          fetchImpl: options.fetchImpl,
        });
        if (sh.code === 0) report.shared++;
      }
    }
  }

  if (options.bootstrapPages) {
    const boot = await rpc({
      hub,
      key,
      action: "page/bootstrap",
      body: { team, scope: scanned.scope, refresh: true },
      timeoutMs: Math.max(options.timeoutMs ?? 30_000, 30_000),
      fetchImpl: options.fetchImpl,
    });
    if (boot.code === 0) {
      const d = boot.data as { created?: unknown[]; existing?: unknown[] };
      report.pages_bootstrapped = (d.created?.length ?? 0) + (d.existing?.length ?? 0);
    } else {
      report.errors.push(`page/bootstrap: ${boot.message}`);
    }
  }

  report.ok = report.errors.length === 0;
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  return report;
}
