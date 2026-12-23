import type { ActionName, ActionReq, ActionRes } from "./actions.js";
import type { CompiledContext, SwarmEvent } from "./entities.js";
import type { Envelope } from "./envelope.js";

/**
 * 通用零依赖 TypeScript/JavaScript 云脑客户端 SDK + OpenAI 兼容中间件（wrapOpenAI）。
 * 适用于任意自研 Agent、服务端工作流、桌面或移动端应用，不依赖 MCP 宿主即可获得：
 * - 类型安全的全量 `/api/v1/*` 动作调用；
 * - 主动上下文编译（Directives + 活页面 + 4 路任务召回 + Skill 路由）；
 * - SSE 蜂群共享黑板事件订阅（`GET /api/v1/events`）；
 * - OpenAI 兼容客户端透明记忆包装器（自动前置注入 + 异步经验沉淀）。
 */

export interface BrainClientOptions {
  hubUrl: string;
  apiKey: string;
  agentId?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  userAgent?: string;
}

export class BrainRpcError extends Error {
  readonly code: string;
  readonly status: number;
  readonly requestId: string;
  readonly data: Record<string, unknown>;

  constructor(code: string, message: string, status: number, requestId = "", data: Record<string, unknown> = {}) {
    super(`${code}: ${message}`);
    this.name = "BrainRpcError";
    this.code = code;
    this.status = status;
    this.requestId = requestId;
    this.data = data;
  }
}

export class CinlanBrainClient {
  readonly hubUrl: string;
  private readonly apiKey: string;
  private readonly agentId?: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly userAgent?: string;

  constructor(options: BrainClientOptions) {
    this.hubUrl = options.hubUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.agentId = options.agentId;
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.userAgent = options.userAgent;
  }

  async call<A extends ActionName>(action: A, body: ActionReq<A>, opts?: { signal?: AbortSignal }): Promise<ActionRes<A>> {
    const headers: Record<string, string> = {
      "content-type": "application/json",
      authorization: `Bearer ${this.apiKey}`,
    };
    if (this.agentId) headers["x-ck-agent-id"] = this.agentId;
    if (this.userAgent) headers["user-agent"] = this.userAgent;

    const signal = opts?.signal ?? AbortSignal.timeout(this.timeoutMs);
    const res = await this.fetchImpl(`${this.hubUrl}/api/v1/${action}`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
    const env = (await res.json()) as Envelope<ActionRes<A>>;
    if (!env || env.code !== 0) {
      const errData = (env?.data as Record<string, unknown>) ?? {};
      const detail = typeof errData["detail"] === "string" ? errData["detail"] : env?.message ?? `HTTP ${res.status}`;
      throw new BrainRpcError(
        env?.message ?? "INTERNAL",
        detail,
        res.status,
        env?.request_id ?? "",
        errData,
      );
    }
    return env.data;
  }

  /** 订阅蜂群实时共享黑板事件流（`GET /api/v1/events`，SSE 文本协议，零外部依赖）。 */
  async *subscribeEvents(params: {
    team?: string;
    scope?: string;
    signal?: AbortSignal;
  } = {}): AsyncGenerator<SwarmEvent, void, unknown> {
    const qs = new URLSearchParams();
    if (params.team) qs.set("team", params.team);
    if (params.scope) qs.set("scope", params.scope);
    const url = `${this.hubUrl}/api/v1/events${qs.toString() ? `?${qs.toString()}` : ""}`;
    const headers: Record<string, string> = {
      accept: "text/event-stream",
      authorization: `Bearer ${this.apiKey}`,
    };
    if (this.agentId) headers["x-ck-agent-id"] = this.agentId;
    if (this.userAgent) headers["user-agent"] = this.userAgent;

    const res = await this.fetchImpl(url, { method: "GET", headers, signal: params.signal });
    if (!res.ok || !res.body) {
      throw new BrainRpcError("UNAVAILABLE", `SSE connect failed (${res.status})`, res.status);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let sepIdx = buffer.indexOf("\n\n");
        while (sepIdx >= 0) {
          const frame = buffer.slice(0, sepIdx);
          buffer = buffer.slice(sepIdx + 2);
          const dataLines = frame
            .split(/\r?\n/)
            .filter((l) => l.startsWith("data:"))
            .map((l) => l.slice(5).trim());
          if (dataLines.length > 0) {
            const raw = dataLines.join("\n");
            try {
              const parsed = JSON.parse(raw) as SwarmEvent;
              if (parsed && typeof parsed.type === "string") yield parsed;
            } catch {
              // ignore heartbeat / non-json frames
            }
          }
          sepIdx = buffer.indexOf("\n\n");
        }
      }
    } finally {
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
    }
  }
}

export interface OpenAiLikeMessage {
  role: string;
  content: string | unknown;
}

export interface OpenAiLikeChatParams {
  model: string;
  messages: OpenAiLikeMessage[];
  [key: string]: unknown;
}

export interface OpenAiLikeClient {
  chat: {
    completions: {
      create(params: OpenAiLikeChatParams, ...rest: unknown[]): Promise<unknown>;
    };
  };
}

export interface WrapOpenAiOptions {
  brain: CinlanBrainClient;
  team: string;
  scope?: string;
  agentId?: string;
  budgetChars?: number;
  /** 是否在每次用户提问前自动调用 context/compile 注入记忆上下文（默认 true） */
  autoRecall?: boolean;
  /** 是否在对话回复后异步将有价值交互沉淀至个人草稿箱（默认 false，显式开启） */
  autoCapture?: boolean;
  sessionId?: string;
  onCompiled?: (ctx: CompiledContext) => void;
}

function extractLastUserText(messages: OpenAiLikeMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role === "user" && typeof m.content === "string" && m.content.trim()) {
      return m.content.trim();
    }
  }
  return "";
}

/**
 * OpenAI 兼容客户端透明云脑包装器：
 * 包装 `client.chat.completions.create`，在请求发出前 fail-open 注入编译后的云端记忆与铁律上下文，
 * 可选在响应返回后异步沉淀经验草稿，零侵入赋能任意非 MCP 自研 Agent。
 */
export function wrapOpenAI<T extends OpenAiLikeClient>(openai: T, opts: WrapOpenAiOptions): T {
  const origCreate = openai.chat.completions.create.bind(openai.chat.completions);
  const autoRecall = opts.autoRecall !== false;

  const wrappedCompletions = new Proxy(openai.chat.completions, {
    get(target, prop, receiver) {
      if (prop !== "create") return Reflect.get(target, prop, receiver);
      return async (params: OpenAiLikeChatParams, ...rest: unknown[]): Promise<unknown> => {
        let nextParams = params;
        const userText = extractLastUserText(params.messages ?? []);

        if (autoRecall && userText.length >= 2) {
          try {
            const compiled = await opts.brain.call("context/compile", {
              team: opts.team,
              scope: opts.scope,
              agent_id: opts.agentId,
              task: userText.slice(0, 300),
              budget_chars: opts.budgetChars ?? 6000,
              include_living_pages: true,
            });
            opts.onCompiled?.(compiled);
            if (compiled.text.trim()) {
              nextParams = {
                ...params,
                messages: [{ role: "system", content: compiled.text }, ...(params.messages ?? [])],
              };
            }
          } catch {
            // 永久 fail-open：云脑抖动绝不阻断主对话
          }
        }

        const response = await origCreate(nextParams, ...rest);

        if (opts.autoCapture && userText.length >= 16) {
          const choices = (response as { choices?: { message?: { content?: string } }[] } | null)?.choices;
          const reply = choices?.[0]?.message?.content;
          if (typeof reply === "string" && reply.trim().length >= 32) {
            const transcript = `User:\n${userText}\n\nAssistant:\n${reply.slice(0, 4000)}`;
            void opts.brain
              .call("session/extract", {
                team: opts.team,
                scope: opts.scope,
                strategy: "concise",
                session_id: opts.sessionId ?? "wrap-openai",
                transcript,
                save_drafts: true,
              })
              .catch(() => {
                // 异步沉淀静默失败，不干扰主调用
              });
          }
        }

        return response;
      };
    },
  });

  const wrappedChat = new Proxy(openai.chat, {
    get(target, prop, receiver) {
      if (prop === "completions") return wrappedCompletions;
      return Reflect.get(target, prop, receiver);
    },
  });

  return new Proxy(openai, {
    get(target, prop, receiver) {
      if (prop === "chat") return wrappedChat;
      return Reflect.get(target, prop, receiver);
    },
  });
}
