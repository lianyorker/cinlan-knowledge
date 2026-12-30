import { existsSync, readFileSync } from "node:fs";
import { briefInstructions, cachedNotice, errorInstructions } from "@cinlan/knowledge-mcp";
import { PrepareError, contextOf, prepare, type AgentSpec, type PreparedLoadout } from "./prepare.js";
import type { ResolvedConfig } from "./config.js";
import { detectGitScope } from "./git.js";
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
  trajectory_id?: string;
  evolved_decisions?: number;
  feedback_recorded?: number;
  hypotheses_resolved?: number;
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

  const detectedScope = detectGitScope();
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
        ...(detectedScope ? { scope: detectedScope } : {}),
        ...(sessionId ? { session_id: sessionId } : {}),
      },
      timeoutMs: options.timeoutMs ?? 12_000,
      fetchImpl: options.fetchImpl,
    });
    const data = env.data as
      | {
          mode?: string;
          candidates?: unknown[];
          created_draft_ids?: string[];
          trajectory_id?: string;
          evolved_decision_ids?: string[];
          feedback_recorded?: number;
          hypotheses_resolved?: unknown[];
        }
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
      ...(typeof data.trajectory_id === "string" ? { trajectory_id: data.trajectory_id } : {}),
      ...(Array.isArray(data.evolved_decision_ids) && data.evolved_decision_ids.length > 0
        ? { evolved_decisions: data.evolved_decision_ids.length }
        : {}),
      ...(typeof data.feedback_recorded === "number" && data.feedback_recorded > 0
        ? { feedback_recorded: data.feedback_recorded }
        : {}),
      ...(Array.isArray(data.hypotheses_resolved) && data.hypotheses_resolved.length > 0
        ? { hypotheses_resolved: data.hypotheses_resolved.length }
        : {}),
    };
  } catch (err) {
    return { exitCode: 0, ok: false, session_id: sessionId, error: (err as Error).message };
  }
}

// ---------------------------------------------------------------------------
// `ck hook prompt-recall`：每轮提问前零督促自动回忆钩子（UserPromptSubmit / pre_llm_call）
// ---------------------------------------------------------------------------

const RECALL_MIN_CHARS = 6;
const RECALL_MAX_QUERY = 180;
const RECALL_CHITCHAT_RE = /^(?:好|好的|可以|行|继续|嗯|谢谢|收到|明白|了解|没问题|ok|okay|yes|no|yep|thanks|thank you|thx|go|continue|done|1|2|3)[。！!.?？\s]*$/i;

export interface PromptRecallOptions {
  config: ResolvedConfig;
  agent: AgentSpec;
  host: string;
  /** 输出形状：claude-code（含 gemini-cli / codex）或 hermes-context。 */
  output?: "claude-code" | "hermes-context";
  stdinText?: string;
  directPrompt?: string;
  limit?: number;
  /** 主动上下文编译预算（默认 2800 字符） */
  budgetChars?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface PromptRecallResult {
  exitCode: 0;
  json: Record<string, unknown>;
  hits: number;
  mode?: "compile" | "search";
  decisions?: number;
  hypotheses?: number;
  skipped?: string;
  error?: string;
}

/** 从宿主 UserPromptSubmit / pre_llm_call 的 stdin JSON 或纯文本中抽出当前用户输入的问题。 */
export function extractPromptText(raw: string): string {
  const s = raw.trim();
  if (!s) return "";
  if (s.startsWith("{") && s.endsWith("}")) {
    try {
      const obj = JSON.parse(s) as Record<string, unknown>;
      const candidates = [
        obj["prompt"],
        obj["user_prompt"],
        obj["userPrompt"],
        obj["message"],
        obj["input"],
        obj["text"],
        (obj["extra"] as Record<string, unknown> | undefined)?.["prompt"],
      ];
      for (const c of candidates) {
        if (typeof c === "string" && c.trim()) return c.trim();
      }
      return "";
    } catch {
      return s;
    }
  }
  return s;
}

function wrapRecallContext(
  text: string,
  output: "claude-code" | "hermes-context" = "claude-code",
): Record<string, unknown> {
  if (output === "hermes-context") return { context: text };
  return { hookSpecificOutput: { hookEventName: "UserPromptSubmit", additionalContext: text } };
}

/**
 * 每轮提问前向云脑主动编译上下文（v3.1：优先调用 `context/compile`，旧 Hub 自动降级 `asset/search`，永久 fail-open 退出 0）：
 * - 跳过过短或纯确认类寒暄，零噪声零浪费；
 * - 一次注入匹配的铁律 Directive、常驻活页面、决策策略树（含实证胜率）、后台盲区假设与 4 路召回记忆。
 */
export async function runPromptRecallHook(options: PromptRecallOptions): Promise<PromptRecallResult> {
  if (!options.config.hub || !options.config.key) {
    return { exitCode: 0, json: {}, hits: 0, skipped: "unconfigured" };
  }
  const rawPrompt = (options.directPrompt ?? extractPromptText(options.stdinText ?? "")).replace(/\s+/g, " ").trim();
  if (rawPrompt.length < RECALL_MIN_CHARS || RECALL_CHITCHAT_RE.test(rawPrompt)) {
    return { exitCode: 0, json: {}, hits: 0, skipped: "trivial_prompt" };
  }

  const limit = Math.max(1, Math.min(5, options.limit ?? 3));
  const detectedScope = detectGitScope();
  const timeoutMs = options.timeoutMs ?? 2000;
  try {
    // 1) 优先调用 v2/v3 主动上下文编译器：一并投喂决策模型、盲区假设、活页面与 4 路召回
    try {
      const compileEnv = await rpc({
        hub: options.config.hub,
        key: options.config.key,
        action: "context/compile",
        body: {
          team: options.agent.team,
          task: rawPrompt.slice(0, RECALL_MAX_QUERY),
          scope: detectedScope ?? "global",
          budget_chars: Math.max(800, Math.min(8000, options.budgetChars ?? 2800)),
          max_skills: Math.min(3, limit),
          include_living_pages: true,
          include_proactive: true,
        },
        timeoutMs,
        fetchImpl: options.fetchImpl,
      });

      if (compileEnv.code === 0 && compileEnv.data && typeof (compileEnv.data as Record<string, unknown>)["text"] === "string") {
        const cData = compileEnv.data as {
          text: string;
          items?: unknown[];
          proactive_decisions?: number;
          proactive_hypotheses?: number;
        };
        const itemCount = Array.isArray(cData.items) ? cData.items.length : 0;
        const decCount = typeof cData.proactive_decisions === "number" ? cData.proactive_decisions : 0;
        const hypCount = typeof cData.proactive_hypotheses === "number" ? cData.proactive_hypotheses : 0;
        const totalSignals = itemCount + decCount + hypCount;
        if (totalSignals > 0 && cData.text.trim() !== "") {
          return {
            exitCode: 0,
            json: wrapRecallContext(cData.text.trim(), options.output),
            hits: totalSignals,
            mode: "compile",
            decisions: decCount,
            hypotheses: hypCount,
          };
        }
        return { exitCode: 0, json: {}, hits: 0, mode: "compile", skipped: "no_hits" };
      }
    } catch {
      // 兼容旧版 Hub 或端点瞬时异常：静默降级至 asset/search
    }

    // 2) 兼容旧版 Hub（未注册 context/compile）：自动降级至 asset/search
    const env = await rpc({
      hub: options.config.hub,
      key: options.config.key,
      action: "asset/search",
      body: {
        team: options.agent.team,
        query: rawPrompt.slice(0, RECALL_MAX_QUERY),
        limit,
        soft_or: true,
        ...(detectedScope ? { scope: detectedScope } : {}),
      },
      timeoutMs,
      fetchImpl: options.fetchImpl,
    });
    if (env.code !== 0 || !env.data) {
      return { exitCode: 0, json: {}, hits: 0, error: env.message || `code ${env.code}` };
    }
    const rawHits = (env.data as {
      hits?: {
        asset_id: string;
        title: string;
        type: string;
        version: number;
        summary: string;
        snippet: string;
        score: number;
        superseded_by?: { asset_id: string; title: string };
      }[];
    }).hits ?? [];
    if (rawHits.length === 0) {
      return { exitCode: 0, json: {}, hits: 0, mode: "search", skipped: "no_hits" };
    }

    const topScore = rawHits[0]!.score;
    const picked = rawHits.filter((h, i) => i === 0 || topScore <= 0 || h.score >= topScore * 0.48).slice(0, limit);
    const lines = [
      `<cinlan-recall team="${options.agent.team}" count="${picked.length}">`,
      "以下团队历史记忆与本轮问题高度相关（如需完整操作步骤或命令细节，请直接调用 knowledge_open 读取对应 asset_id）：",
      ...picked.map((h, i) => {
        const desc = (h.summary || h.snippet || "").replace(/\s+/g, " ").trim().slice(0, 140);
        const sup = h.superseded_by ? ` [已被《${h.superseded_by.title}》替代]` : "";
        return `${i + 1}. [${h.asset_id}] 《${h.title}》(v${h.version})${sup}${desc ? ` — ${desc}` : ""}`;
      }),
      "</cinlan-recall>",
    ];
    return {
      exitCode: 0,
      json: wrapRecallContext(lines.join("\n"), options.output),
      hits: picked.length,
      mode: "search",
    };
  } catch (err) {
    return { exitCode: 0, json: {}, hits: 0, error: (err as Error).message };
  }
}
