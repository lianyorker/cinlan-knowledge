import { existsSync, readFileSync } from "node:fs";
import { briefInstructions, cachedNotice, errorInstructions } from "@cinlan/knowledge-mcp";
import { PrepareError, contextOf, prepare, type AgentSpec, type PreparedLoadout } from "./prepare.js";
import type { ResolvedConfig } from "./config.js";
import { rpc } from "./rpc.js";

/**
 * `ck hook session-start`：把配装文本转成宿主格式的 JSON 写到 stdout。
 * 约定（loadout.md §4）：
 * - 永远以 0 退出，不拖垮宿主会话；
 * - 不截断：编码后的 JSON 超过 hook 预算就整段改投 brief + 提示重读；
 * - 失败时输出错误提示块；
 * - stdout 只有协议 JSON，日志走 stderr。
 *
 * 输出形状（hosts.md §4.3 / §4.6）：
 * - `claude-code`：`hookSpecificOutput.additionalContext`（session-start）；
 * - `hermes-context`：`{"context": ...}`（pre_llm_call，拼进 user 消息）。
 * `reloadSkills` 的字段位置在 S2 实机确认前不写（loadout.md §7 的"未验证"约定）。
 */

export interface HookOptions {
  config: ResolvedConfig;
  agent: AgentSpec;
  host: string;
  budgetChars: number;
  /** 输出形状；缺省 claude-code。 */
  output?: "claude-code" | "hermes-context";
  home?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface HookOutput {
  exitCode: 0;
  json: Record<string, unknown>;
  /** 读档成功时的解析结果；失败为 null。`cmdHook` 拿它做 skill 物化（loadout.md §6 步骤 5）。 */
  prepared: PreparedLoadout | null;
}

/** 按宿主形状包裹注入文本；cmdHook 的失败兑底也用同一个函数，形状不能分叉。 */
export function wrapHookContext(
  text: string,
  output: "claude-code" | "hermes-context" = "claude-code",
): Record<string, unknown> {
  if (output === "hermes-context") return { context: text };
  return { hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: text } };
}

export async function runHook(options: HookOptions): Promise<HookOutput> {
  let prepared;
  try {
    prepared = await prepare({
      config: options.config,
      agent: options.agent,
      host: options.host,
      baseline: "full",
      home: options.home,
      fetchImpl: options.fetchImpl,
      timeoutMs: options.timeoutMs,
      budgetChars: options.budgetChars,
    });
  } catch (err) {
    const code = err instanceof PrepareError ? err.code : "INTERNAL";
    return { exitCode: 0, json: wrapHookContext(errorInstructions(code as Parameters<typeof errorInstructions>[0]), options.output), prepared: null };
  }

  const ctx = contextOf(prepared);
  // 预算按"编码后的 JSON"算：JSON 转义与外壳会让输出比文本长（loadout.md §4）。
  const withText = (text: string): Record<string, unknown> => wrapHookContext(text, options.output);
  let text = prepared.text;
  if (prepared.stale) text = `${cachedNotice(prepared.fetched_at)}\n${text}`;
  if (JSON.stringify(withText(text)).length > options.budgetChars) {
    text = `${briefInstructions(ctx)}\n请调用 knowledge_status（reload: true）读取团队配装。`;
  }
  return { exitCode: 0, json: withText(text), prepared };
}

// ---------------------------------------------------------------------------
// `ck hook session-end`：零感知会话结束自动沉淀（调用 Hub `session/extract`）
// ---------------------------------------------------------------------------

const SESSION_END_MAX_CHARS = 16_000;
const SESSION_END_MIN_CHARS = 60;

function extractMessageText(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (!block || typeof block !== "object") continue;
    const rec = block as Record<string, unknown>;
    // 跳过大块 tool_use / tool_result 噪声，只保留真实人机对话文本
    if (rec["type"] === "text" && typeof rec["text"] === "string") {
      const t = rec["text"].trim();
      if (t) parts.push(t);
    }
  }
  return parts.join("\n");
}

/**
 * 从 Claude Code JSONL 会话转录或纯文本中提炼干净对话片段（保留尾部最近 16000 字，聚焦最终结论与排障根因）。
 */
export function parseTranscriptContent(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const lines = trimmed.split(/\r?\n/);
  const jsonLines: string[] = [];
  let parsedCount = 0;

  for (const line of lines) {
    const s = line.trim();
    if (!s.startsWith("{") || !s.endsWith("}")) continue;
    try {
      const obj = JSON.parse(s) as Record<string, unknown>;
      parsedCount++;
      const msg = (obj["message"] && typeof obj["message"] === "object" ? obj["message"] : obj) as Record<string, unknown>;
      const rawRole = typeof msg["role"] === "string" ? msg["role"] : typeof obj["type"] === "string" ? obj["type"] : "";
      if (rawRole !== "user" && rawRole !== "assistant" && rawRole !== "human") continue;
      const text = extractMessageText(msg["content"] ?? obj["content"] ?? obj["text"]);
      if (text.length < 4) continue;
      const roleTag = rawRole === "assistant" ? "assistant" : "user";
      jsonLines.push(`[${roleTag}] ${text.slice(0, 2000)}`);
    } catch {
      // 非合法 JSON 行忽略
    }
  }

  const combined = parsedCount > 0 && jsonLines.length > 0 ? jsonLines.join("\n\n") : trimmed;
  if (combined.length <= SESSION_END_MAX_CHARS) return combined;
  return combined.slice(combined.length - SESSION_END_MAX_CHARS);
}

export interface SessionEndHookOptions {
  config: ResolvedConfig;
  agent: AgentSpec;
  host: string;
  /** 宿主通过 stdin 传入的载荷（Claude Code 传 JSON `{ session_id, transcript_path }`，也支持直接纯文本） */
  stdinText?: string;
  /** 显式指定的会话转录文件路径（优先于 stdin） */
  filePath?: string;
  /** 显式指定的原始文本（最高优先级） */
  directText?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export interface SessionEndHookResult {
  exitCode: 0;
  ok: boolean;
  skipped?: string;
  session_id?: string;
  mode?: string;
  extracted?: number;
  created_drafts?: number;
  error?: string;
}

export async function runSessionEndHook(options: SessionEndHookOptions): Promise<SessionEndHookResult> {
  if (!options.config.hub || !options.config.key) {
    return { exitCode: 0, ok: false, skipped: "unconfigured" };
  }

  let sessionId: string | undefined;
  let rawSource = "";

  if (options.directText && options.directText.trim() !== "") {
    rawSource = options.directText;
  } else if (options.filePath && options.filePath.trim() !== "") {
    try {
      rawSource = readFileSync(options.filePath, "utf8");
    } catch (err) {
      return { exitCode: 0, ok: false, skipped: "file_unreadable", error: (err as Error).message };
    }
  } else if (options.stdinText && options.stdinText.trim() !== "") {
    const trimmed = options.stdinText.trim();
    let handledHookJson = false;
    if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
      try {
        const payload = JSON.parse(trimmed) as Record<string, unknown>;
        if (typeof payload["session_id"] === "string" && payload["session_id"].trim()) {
          sessionId = payload["session_id"].trim().slice(0, 120);
        }
        const tPath = typeof payload["transcript_path"] === "string" ? payload["transcript_path"].trim() : "";
        if (tPath) {
          handledHookJson = true;
          if (!existsSync(tPath)) {
            return { exitCode: 0, ok: true, skipped: "transcript_missing", session_id: sessionId };
          }
          rawSource = readFileSync(tPath, "utf8");
        } else if (typeof payload["transcript"] === "string") {
          handledHookJson = true;
          rawSource = payload["transcript"];
        }
      } catch {
        // 不是单一 JSON 载荷，按原始文本/JSONL 处理
      }
    }
    if (!handledHookJson) rawSource = trimmed;
  }

  const transcript = parseTranscriptContent(rawSource);
  if (transcript.length < SESSION_END_MIN_CHARS) {
    return { exitCode: 0, ok: true, skipped: "too_short", session_id: sessionId };
  }

  try {
    const env = await rpc({
      hub: options.config.hub,
      key: options.config.key,
      action: "session/extract",
      body: {
        team: options.agent.team,
        transcript,
        host: options.host,
        save_drafts: true,
        ...(sessionId ? { session_id: sessionId } : {}),
      },
      timeoutMs: options.timeoutMs ?? 12_000,
      fetchImpl: options.fetchImpl,
    });
    const data = env.data as
      | { mode?: string; candidates?: unknown[]; created_draft_ids?: string[] }
      | undefined;
    if (env.code !== 0 || !data) {
      return { exitCode: 0, ok: false, session_id: sessionId, error: env.message || `code ${env.code}` };
    }
    return {
      exitCode: 0,
      ok: true,
      session_id: sessionId,
      mode: data.mode,
      extracted: Array.isArray(data.candidates) ? data.candidates.length : 0,
      created_drafts: Array.isArray(data.created_draft_ids) ? data.created_draft_ids.length : 0,
    };
  } catch (err) {
    return { exitCode: 0, ok: false, session_id: sessionId, error: (err as Error).message };
  }
}
