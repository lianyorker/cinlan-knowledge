import type { IncomingMessage, ServerResponse } from "node:http";
import { brotliCompressSync, constants as zlibConstants, gzipSync } from "node:zlib";
import { fail, httpStatusOf } from "@cinlan/knowledge-sdk";
import type { Envelope } from "@cinlan/knowledge-sdk";

/** `/api/v1` 与 `/mcp` 共用的收发原语：统一信封的写出（大包自动 br/gzip 压缩）、带上限的正文读取。 */

const COMPRESS_THRESHOLD = 1024;

export function negotiateEncoding(req?: IncomingMessage): "br" | "gzip" | null {
  const raw = req?.headers["accept-encoding"];
  const header = Array.isArray(raw) ? raw.join(",") : (raw ?? "");
  if (header === "") return null;
  if (/\bbr\b/i.test(header)) return "br";
  if (/\bgzip\b/i.test(header)) return "gzip";
  return null;
}

export function sendJson(
  res: ServerResponse,
  env: Envelope,
  head: boolean,
  headers: Record<string, string> = {},
  req?: IncomingMessage,
): void {
  const raw = Buffer.from(JSON.stringify(env), "utf8");
  const enc = raw.length >= COMPRESS_THRESHOLD ? negotiateEncoding(req) : null;
  let payload: Buffer = raw;
  const extra: Record<string, string> = {};
  if (enc === "br") {
    payload = brotliCompressSync(raw, { params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 4 } });
    extra["content-encoding"] = "br";
    extra["vary"] = "accept-encoding";
  } else if (enc === "gzip") {
    payload = gzipSync(raw, { level: 6 });
    extra["content-encoding"] = "gzip";
    extra["vary"] = "accept-encoding";
  }
  res.writeHead(httpStatusOf(env), {
    "content-type": "application/json; charset=utf-8",
    "content-length": payload.length,
    "cache-control": "no-store",
    ...extra,
    ...headers,
  });
  res.end(head ? undefined : payload);
}

/** 429：`Retry-After` 头与信封里的 `retry_after` 是同一个秒数，客户端读哪个都行。 */
export function sendRateLimited(res: ServerResponse, request_id: string, retry_after: number): void {
  sendJson(res, fail("RATE_LIMITED", request_id, { detail: "rate limit exceeded", retry_after }), false, {
    "retry-after": String(retry_after),
  });
}

/**
 * 超限后继续丢弃的上限：让 413 有机会写回调用方，而不是把还在上传的 socket 直接掐断
 * （掐断会让客户端拿到 ECONNRESET 而不是统一的错误信封）。超过这个量才强制断开。
 */
const DRAIN_AFTER_LIMIT = 4 * 1024 * 1024;

export function readBody(req: IncomingMessage, limit: number): Promise<{ ok: true; text: string } | { ok: false; tooLarge: boolean }> {
  return new Promise((resolvePromise, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let tooLarge = false;
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (tooLarge) {
        if (size > limit + DRAIN_AFTER_LIMIT) req.destroy();
        return;
      }
      if (size > limit) {
        tooLarge = true;
        chunks.length = 0;
        // 立即交出结果，让调用方在正文还没收完时就能回 413；后续数据丢弃。
        resolvePromise({ ok: false, tooLarge: true });
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolvePromise({ ok: true, text: Buffer.concat(chunks).toString("utf8") }));
    req.on("error", reject);
  });
}
