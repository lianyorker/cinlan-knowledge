import { isErrorCode, type ActionName, type ActionReq, type ActionRes } from "@cinlan/knowledge-sdk";
import type { ClientErrorCode } from "./errors.js";
import { tr } from "./i18n.js";

export interface ResponseLike {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  json(): Promise<unknown>;
}

export interface RequestInitLike {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
}

export type FetchLike = (url: string, init: RequestInitLike) => Promise<ResponseLike>;

export interface ApiErrorInit {
  code: ClientErrorCode;
  status: number;
  requestId: string;
  detail: string;
  data: Record<string, unknown>;
  retryAfter: number | null;
}

/** 所有失败都走这一个类型；页面按 `code` 分支，`detail` 与 `requestId` 原样展示。 */
export class ApiError extends Error {
  readonly code: ClientErrorCode;
  /** HTTP 状态；网络失败时为 0。 */
  readonly status: number;
  readonly requestId: string;
  readonly detail: string;
  readonly data: Record<string, unknown>;
  /** 429 / 503 时 hub 要求等待的秒数。 */
  readonly retryAfter: number | null;

  constructor(init: ApiErrorInit) {
    super(init.detail || init.code);
    this.name = "ApiError";
    this.code = init.code;
    this.status = init.status;
    this.requestId = init.requestId;
    this.detail = init.detail;
    this.data = init.data;
    this.retryAfter = init.retryAfter;
  }
}

export interface ClientOptions {
  /** hub 根地址；与 panel 同源时留空串。 */
  baseUrl: string;
  getKey(): string | null;
  fetch?: FetchLike;
  /** 收到 401 时先调它（清会话），再抛错。 */
  onUnauthorized?(): void;
}

export interface CallOptions {
  signal?: AbortSignal;
}

export interface Client {
  call<A extends ActionName>(action: A, body: ActionReq<A>, opts?: CallOptions): Promise<ActionRes<A>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function seconds(value: unknown): number | null {
  const n = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) && n >= 0 ? Math.ceil(n) : null;
}

/**
 * `POST /api/v1/<action>` 的浏览器端封装。不自动重试：429 / 503 的等待由页面按
 * `retryAfter` 倒计时后让用户重试（panel-design.md §4），其余错误原样抛出。
 */
export function createClient(options: ClientOptions): Client {
  const doFetch: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));

  return {
    async call(action, body, opts) {
      const headers: Record<string, string> = { "content-type": "application/json" };
      const key = options.getKey();
      if (key) headers.authorization = `Bearer ${key}`;

      let res: ResponseLike;
      try {
        const init: RequestInitLike = { method: "POST", headers, body: JSON.stringify(body) };
        if (opts?.signal) init.signal = opts.signal;
        res = await doFetch(`${options.baseUrl}/api/v1/${action}`, init);
      } catch (cause) {
        if (cause instanceof Error && cause.name === "AbortError") throw cause;
        throw new ApiError({
          code: "NETWORK",
          status: 0,
          requestId: "",
          detail: cause instanceof Error ? cause.message : String(cause),
          data: {},
          retryAfter: null,
        });
      }

      const bad = (detail: string, requestId = ""): ApiError =>
        new ApiError({ code: "BAD_RESPONSE", status: res.status, requestId, detail, data: {}, retryAfter: null });

      let envelope: unknown;
      try {
        envelope = await res.json();
      } catch {
        throw bad(tr(`HTTP ${res.status}：响应不是 JSON`, `HTTP ${res.status}: response is not JSON`));
      }
      if (!isRecord(envelope) || typeof envelope.code !== "number" || typeof envelope.message !== "string") {
        throw bad(tr(`HTTP ${res.status}：响应不是信封`, `HTTP ${res.status}: malformed envelope`));
      }
      const requestId = typeof envelope.request_id === "string" ? envelope.request_id : "";

      if (envelope.code === 0 && envelope.message === "OK") {
        return envelope.data as never;
      }
      if (!isErrorCode(envelope.message)) {
        throw bad(tr(`未知错误码 ${envelope.message}`, `Unknown error code ${envelope.message}`), requestId);
      }

      const data = isRecord(envelope.data) ? envelope.data : {};
      // hub 把可读原因放在 data.issues（如 "team must keep at least one admin"），拼进 detail 让页面提示说清楚。
      const issues = Array.isArray(data.issues) ? data.issues.filter((i) => typeof i === "string") as string[] : [];
      const base = typeof data.detail === "string" ? data.detail : "";
      const detail = [base, ...issues.filter((i) => i !== base)].join(" · ");
      const error = new ApiError({
        code: envelope.message,
        status: res.status,
        requestId,
        detail,
        data,
        retryAfter: seconds(res.headers.get("retry-after")) ?? seconds(data.retry_after),
      });
      if (error.code === "UNAUTHORIZED") options.onUnauthorized?.();
      throw error;
    },
  };
}
