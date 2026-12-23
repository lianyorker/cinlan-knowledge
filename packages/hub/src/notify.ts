import { createHmac } from "node:crypto";
import { assertSafeOutboundUrl } from "./ssrf.js";
import { readFileSync } from "node:fs";
import type { WebhookEvent } from "@cinlan/knowledge-sdk";
import type { HubConfig, WebhookConfig } from "./config.js";

/**
 * 异步事件通知 Webhook（审批提醒 / 心智模型蒸馏完成 / 后台调度异常）。
 *
 * 边界原则：
 * - 全部异步 fire-and-forget，超时短（默认 5s），绝不阻塞或回滚业务事务；
 * - 若配置签名密钥，请求头附带 `X-CK-Signature: sha256=<hmac-hex>`；
 * - 支持测试注入 fetchImpl，便于离线单测验证签名与事件投递。
 */

export function resolveWebhookSecret(cfg: Pick<WebhookConfig, "secretEnv" | "secretFile"> | undefined): string | undefined {
  if (!cfg) return undefined;
  if (cfg.secretEnv) {
    const v = process.env[cfg.secretEnv];
    if (v && v.trim() !== "") return v.trim();
  }
  if (cfg.secretFile) {
    try {
      const v = readFileSync(cfg.secretFile, "utf8").trim();
      if (v !== "") return v;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function signWebhookPayload(rawBody: string, secret: string): string {
  const hex = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  return `sha256=${hex}`;
}

export interface WebhookDeliveryResult {
  ok: boolean;
  status: number | null;
  latency_ms: number;
  detail: string;
}

export async function deliverWebhook(params: {
  url: string;
  event: WebhookEvent | "webhook.test";
  payload: Record<string, unknown>;
  secret?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<WebhookDeliveryResult> {
  const start = Date.now();
  const fetchImpl = params.fetchImpl ?? fetch;
  const timestamp = new Date().toISOString();
  const rawBody = JSON.stringify({
    event: params.event,
    timestamp,
    source: "cinlan-knowledge",
    data: params.payload,
  });
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    "user-agent": "cinlan-knowledge-webhook/1.0",
    "x-ck-event": params.event,
    "x-ck-timestamp": timestamp,
  };
  if (params.secret && params.secret.trim() !== "") {
    headers["x-ck-signature"] = signWebhookPayload(rawBody, params.secret.trim());
  }
  try {
    // L-1 SSRF 加固：Webhook 一律校验为公网地址并禁止跟随 3xx 重定向（自定义 mock fetch 单测除外）
    if (params.fetchImpl === undefined) {
      await assertSafeOutboundUrl(params.url);
    }
    const res = await fetchImpl(params.url, {
      method: "POST",
      headers,
      body: rawBody,
      redirect: "manual",
      signal: AbortSignal.timeout(params.timeoutMs ?? 5000),
    });
    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        status: res.status,
        latency_ms: Date.now() - start,
        detail: `HTTP ${res.status}（安全策略拒绝跟随重定向）`,
      };
    }
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        latency_ms: Date.now() - start,
        detail: `HTTP ${res.status}${text ? `: ${text.slice(0, 180)}` : ""}`,
      };
    }
    return {
      ok: true,
      status: res.status,
      latency_ms: Date.now() - start,
      detail: `推送成功（HTTP ${res.status}）`,
    };
  } catch (err) {
    return {
      ok: false,
      status: null,
      latency_ms: Date.now() - start,
      detail: (err as Error).message.slice(0, 220),
    };
  }
}

/** 业务侧 fire-and-forget 派发：仅在已启用且订阅该事件时推送；任何异常吞掉并记 stderr 日志。 */
export async function dispatchWebhook(
  config: HubConfig | undefined,
  event: WebhookEvent,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const wh = config?.webhook;
  if (!wh || wh.enabled === false || !wh.url || !wh.events.includes(event)) {
    return false;
  }
  const secret = resolveWebhookSecret(wh);
  const res = await deliverWebhook({
    url: wh.url,
    event,
    payload,
    secret,
    timeoutMs: wh.timeoutMs ?? 5000,
    fetchImpl,
  });
  if (!res.ok) {
    process.stderr.write(
      `${JSON.stringify({ level: "warn", msg: "webhook delivery failed", event, status: res.status, error: res.detail })}\n`,
    );
  }
  return res.ok;
}
