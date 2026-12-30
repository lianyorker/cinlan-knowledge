import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join, resolve } from "node:path";
import { ckHome, type ResolvedConfig } from "./config.js";
import { parseTranscriptContent } from "./hook.js";
import { rpc } from "./rpc.js";

/**
 * `ck watch` — 本地会话日志后台监听与自进化同步器（v3.2）：
 * 彻底补齐 Windsurf / Cursor / Antigravity 等纯 MCP 宿主无 SessionEnd 钩子的缺口，
 * 并可作为 Claude Code / Codex 会话的离线兜底补采通道。
 * - 自动探测标准本地会话目录（或显式 `--dir`），按文件大小/修改时间/内容摘要去重；
 * - 仅同步已静默（默认 ≥ 30s 未变动）且有实质内容的会话尾部，推送至 `session/extract`；
 * - 单次调用即可完成草稿提炼 + 推理轨迹沉淀 + 策略胜率演化 + 隐式效用反馈 + 假设自动核验。
 */

const WATCH_EXTENSIONS = new Set([".jsonl", ".md", ".txt"]);
const SKIP_DIRS = new Set(["node_modules", ".git", ".obsidian", ".venv", "dist", "lib", "__pycache__"]);
const MAX_SCAN_DEPTH = 4;
const MIN_FILE_BYTES = 240;
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const TAIL_READ_BYTES = 128 * 1024;
const MIN_TRANSCRIPT_CHARS = 80;

export interface WatchFileState {
  size: number;
  mtimeMs: number;
  digest: string;
  syncedAt: string;
}

export interface WatchStateFile {
  version: 1;
  files: Record<string, WatchFileState>;
}

export interface WatchPassOptions {
  config: ResolvedConfig;
  team: string;
  host?: string;
  scope?: string;
  dirs?: string[];
  home?: string;
  stateFile?: string;
  settleSec?: number;
  limit?: number;
  dryRun?: boolean;
  timeoutMs?: number;
  nowMs?: number;
  fetchImpl?: typeof fetch;
}

export interface WatchSyncedItem {
  file: string;
  session_id: string;
  mode?: string;
  candidates: number;
  created_drafts: number;
  trajectory_id?: string;
  evolved_decisions?: number;
  feedback_recorded?: number;
  hypotheses_resolved?: number;
  dry_run?: boolean;
}

export interface WatchPassResult {
  ok: boolean;
  roots: string[];
  scanned: number;
  synced: WatchSyncedItem[];
  skipped: number;
  errors: { file: string; error: string }[];
}

export function defaultWatchDirs(userHome = homedir()): string[] {
  const candidates = [
    join(userHome, ".claude", "projects"),
    join(userHome, ".codex", "sessions"),
    join(userHome, ".gemini", "antigravity", "brain"),
  ];
  return candidates.filter((d) => existsSync(d));
}

export function watchStatePath(home?: string): string {
  return join(home ?? ckHome(), "watch-state.json");
}

function loadWatchState(file: string): WatchStateFile {
  if (!existsSync(file)) return { version: 1, files: {} };
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as Partial<WatchStateFile>;
    if (parsed && typeof parsed.files === "object" && parsed.files !== null) {
      return { version: 1, files: parsed.files };
    }
  } catch {
    // 损坏状态文件时重新建账，不阻断
  }
  return { version: 1, files: {} };
}

function saveWatchState(file: string, state: WatchStateFile): void {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(state, null, 2) + "\n", "utf8");
}

function collectCandidateFiles(root: string, depth: number, out: { file: string; size: number; mtimeMs: number }[]): void {
  if (depth > MAX_SCAN_DEPTH || !existsSync(root)) return;
  let entries;
  try {
    entries = readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue;
    const full = join(root, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      collectCandidateFiles(full, depth + 1, out);
      continue;
    }
    if (!ent.isFile()) continue;
    const ext = extname(ent.name).toLowerCase();
    if (!WATCH_EXTENSIONS.has(ext)) continue;
    // Antigravity brain 目录仅采集紧凑日志 transcript.jsonl，避免把临时产物 Markdown 误当对话
    if (root.includes(".gemini") && ent.name !== "transcript.jsonl") continue;
    try {
      const st = statSync(full);
      if (st.size < MIN_FILE_BYTES || st.size > MAX_FILE_BYTES) continue;
      out.push({ file: resolve(full), size: st.size, mtimeMs: Math.floor(st.mtimeMs) });
    } catch {
      // 忽略瞬时消失文件
    }
  }
}

function readTailUtf8(file: string, size: number): string {
  if (size <= TAIL_READ_BYTES) {
    return readFileSync(file, "utf8");
  }
  const fd = openSync(file, "r");
  try {
    const buf = Buffer.alloc(TAIL_READ_BYTES);
    const bytesRead = readSync(fd, buf, 0, TAIL_READ_BYTES, size - TAIL_READ_BYTES);
    const text = buf.subarray(0, bytesRead).toString("utf8");
    // 丢弃截断的首行碎片，保持 JSONL 行完整
    const nl = text.indexOf("\n");
    return nl >= 0 ? text.slice(nl + 1) : text;
  } finally {
    closeSync(fd);
  }
}

function sessionIdForFile(file: string): string {
  const hash = createHash("sha256").update(file).digest("hex").slice(0, 12);
  const base = basename(file, extname(file))
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32);
  return `watch-${base || "sess"}-${hash}`;
}

export async function runWatchPass(options: WatchPassOptions): Promise<WatchPassResult> {
  if (!options.config.hub || !options.config.key) {
    return { ok: false, roots: [], scanned: 0, synced: [], skipped: 0, errors: [{ file: "", error: "hub or key not configured" }] };
  }
  const roots = (options.dirs && options.dirs.length > 0 ? options.dirs.map((d) => resolve(d)) : defaultWatchDirs()).filter((d) =>
    existsSync(d),
  );
  const statePath = options.stateFile ?? watchStatePath(options.home);
  const state = loadWatchState(statePath);
  const nowMs = options.nowMs ?? Date.now();
  const settleMs = Math.max(0, options.settleSec ?? 30) * 1000;
  const maxPerPass = Math.max(1, Math.min(50, options.limit ?? 10));

  const found: { file: string; size: number; mtimeMs: number }[] = [];
  for (const r of roots) {
    collectCandidateFiles(r, 0, found);
  }
  // 优先处理最新完成的会话
  found.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const synced: WatchSyncedItem[] = [];
  const errors: { file: string; error: string }[] = [];
  let skipped = 0;
  let dirtyState = false;

  for (const entry of found) {
    if (synced.length >= maxPerPass) break;
    if (settleMs > 0 && nowMs - entry.mtimeMs < settleMs) {
      skipped++;
      continue;
    }
    const prev = state.files[entry.file];
    if (prev && prev.size === entry.size && prev.mtimeMs === entry.mtimeMs) {
      skipped++;
      continue;
    }

    let transcript: string;
    try {
      const raw = readTailUtf8(entry.file, entry.size);
      transcript = parseTranscriptContent(raw);
    } catch (err) {
      errors.push({ file: entry.file, error: (err as Error).message });
      continue;
    }
    if (transcript.length < MIN_TRANSCRIPT_CHARS) {
      skipped++;
      continue;
    }

    const digest = createHash("sha256").update(transcript).digest("hex").slice(0, 24);
    if (prev && prev.digest === digest) {
      state.files[entry.file] = { ...prev, size: entry.size, mtimeMs: entry.mtimeMs };
      dirtyState = true;
      skipped++;
      continue;
    }

    const sessionId = sessionIdForFile(entry.file);
    if (options.dryRun) {
      synced.push({ file: entry.file, session_id: sessionId, candidates: 0, created_drafts: 0, dry_run: true });
      continue;
    }

    try {
      const env = await rpc({
        hub: options.config.hub,
        key: options.config.key,
        action: "session/extract",
        body: {
          team: options.team,
          transcript,
          session_id: sessionId,
          host: options.host ?? "watch",
          save_drafts: true,
          auto_evolve: true,
          ...(options.scope ? { scope: options.scope } : {}),
        },
        timeoutMs: options.timeoutMs ?? 60_000,
        fetchImpl: options.fetchImpl,
      });
      if (env.code !== 0 || !env.data) {
        errors.push({ file: entry.file, error: env.message || `code ${env.code}` });
        continue;
      }
      const d = env.data as {
        mode?: string;
        candidates?: unknown[];
        created_draft_ids?: string[];
        trajectory_id?: string;
        evolved_decision_ids?: string[];
        feedback_recorded?: number;
        hypotheses_resolved?: unknown[];
      };
      synced.push({
        file: entry.file,
        session_id: sessionId,
        mode: d.mode,
        candidates: Array.isArray(d.candidates) ? d.candidates.length : 0,
        created_drafts: Array.isArray(d.created_draft_ids) ? d.created_draft_ids.length : 0,
        ...(typeof d.trajectory_id === "string" ? { trajectory_id: d.trajectory_id } : {}),
        ...(Array.isArray(d.evolved_decision_ids) && d.evolved_decision_ids.length > 0
          ? { evolved_decisions: d.evolved_decision_ids.length }
          : {}),
        ...(typeof d.feedback_recorded === "number" && d.feedback_recorded > 0 ? { feedback_recorded: d.feedback_recorded } : {}),
        ...(Array.isArray(d.hypotheses_resolved) && d.hypotheses_resolved.length > 0
          ? { hypotheses_resolved: d.hypotheses_resolved.length }
          : {}),
      });
      state.files[entry.file] = {
        size: entry.size,
        mtimeMs: entry.mtimeMs,
        digest,
        syncedAt: new Date(nowMs).toISOString(),
      };
      dirtyState = true;
    } catch (err) {
      errors.push({ file: entry.file, error: (err as Error).message });
    }
  }

  if (dirtyState && !options.dryRun) {
    saveWatchState(statePath, state);
  }

  return {
    ok: errors.length === 0,
    roots,
    scanned: found.length,
    synced,
    skipped,
    errors,
  };
}
