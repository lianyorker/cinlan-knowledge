import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomBytes } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, extname, join, normalize, resolve, sep } from "node:path";
import type { Db, Principal } from "@cinlan/knowledge-core";
import { getAgent, isDomainError, notFound } from "@cinlan/knowledge-core";
import type { User } from "@cinlan/knowledge-core";
import { fail, ok } from "@cinlan/knowledge-sdk";
import type { ErrorCode, SchedulerEntry } from "@cinlan/knowledge-sdk";
import { authenticate, clientIpOf, hasKeyScope, originAllowed, requiredScopeForAction } from "./auth.js";
import { isKnownAction } from "./registry.js";
import { getHandler } from "./actions.js";
import type { HubConfig } from "./config.js";
import { readBody, sendJson, sendRateLimited } from "./http.js";
import { handleMcp } from "./mcp.js";
import { closeAllSseSubscribers, handleSseEvents } from "./events.js";
import { servePanel } from "./panel.js";
import { createAuthFailureLimiter, createRateLimiter, DEFAULT_RATE_LIMIT, type AuthFailureLimiter, type RateLimiter } from "./ratelimit.js";

export const SERVER_VERSION = "3.2.0";

export interface SchedulerStatus {
  backup: SchedulerEntry;
  evolution: SchedulerEntry;
  cognitive: SchedulerEntry;
}

export interface ServerDeps {
  db: Db;
  config: HubConfig;
  /** panel 构建产物（`vite build` 的 dist）所在目录；不给或目录里没有 index.html 时 `/panel/` 回 404 */
  panelDir?: string;
  /** 控制台热更新运行时配置后的回调（重设自进化与睡眠整理定时器） */
  onConfigChanged?: () => void;
  /** 后台调度器实时状态读取回调 */
  getSchedulerStatus?: () => SchedulerStatus;
}

/** 处理一个请求要的全套：依赖 + 这个 hub 实例的限流计数（跨请求共用，`/api/v1` 与 `/mcp` 同一份）。 */
export interface RequestDeps extends ServerDeps {
  limiter: RateLimiter;
  authFailureLimiter: AuthFailureLimiter;
}

const MIME: Record<string, string> = {
  ".tgz": "application/gzip",
  ".sha256": "text/plain; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

function requestId(req: IncomingMessage): string {
  const header = req.headers["x-request-id"];
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value === "string" && /^[\w.:-]{1,128}$/.test(value)) return value;
  return `req_${randomBytes(12).toString("hex")}`;
}

function sendError(
  res: ServerResponse,
  code: ErrorCode,
  request_id: string,
  detail: string,
  head = false,
  extra?: Record<string, unknown>,
): void {
  sendJson(res, fail(code, request_id, { detail, ...extra }), head);
}

/** /dl/* 只服务 <dataDir>/dl 下的直接文件，不走子目录、不跟随路径穿越。 */
async function serveDownload(config: HubConfig, name: string, res: ServerResponse, request_id: string, head: boolean): Promise<void> {
  const safeName = basename(normalize(name));
  if (safeName === "" || safeName !== name) {
    sendError(res, "NOT_FOUND", request_id, "not found", head);
    return;
  }
  const root = resolve(join(config.dataDir, "dl"));
  const file = resolve(root, safeName);
  if (!file.startsWith(root + sep)) {
    sendError(res, "NOT_FOUND", request_id, "not found", head);
    return;
  }
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error("not a file");
    res.writeHead(200, {
      "content-type": MIME[extname(safeName)] ?? "application/octet-stream",
      "content-length": info.size,
      "cache-control": "no-cache",
    });
    if (head) {
      res.end();
      return;
    }
    createReadStream(file).pipe(res);
  } catch {
    sendError(res, "NOT_FOUND", request_id, "not found", head);
  }
}

export async function handleRequest(deps: RequestDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const rid = requestId(req);
  const url = new URL(req.url ?? "/", "http://localhost");
  const path = url.pathname;
  const head = req.method === "HEAD";

  if (path === "/healthz") {
    if (req.method !== "GET" && !head) {
      sendError(res, "METHOD_NOT_ALLOWED", rid, "use GET");
      return;
    }
    const body = JSON.stringify({ ok: true });
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "content-length": Buffer.byteLength(body), "cache-control": "no-store" });
    res.end(head ? undefined : body);
    return;
  }

  if (path === "/") {
    res.writeHead(302, { location: "/panel/" });
    res.end();
    return;
  }

  if (path.startsWith("/dl/")) {
    if (req.method !== "GET" && !head) {
      sendError(res, "METHOD_NOT_ALLOWED", rid, "use GET");
      return;
    }
    let rawName: string;
    try {
      rawName = decodeURIComponent(path.slice("/dl/".length));
    } catch {
      sendError(res, "NOT_FOUND", rid, "not found", head);
      return;
    }
    if (!rawName || rawName.includes("/") || rawName.includes("\\") || rawName.includes("..") || !/^[a-zA-Z0-9._-]+$/.test(rawName)) {
      sendError(res, "NOT_FOUND", rid, "not found", head);
      return;
    }
    // M-4 修复：仅公开白名单 CLI 安装包（ck.tgz / ck.tgz.sha256），其余下载文件一律强鉴权 + 限流
    const isPublicCliAsset = rawName === "ck.tgz" || rawName === "ck.tgz.sha256";
    if (!isPublicCliAsset) {
      const ip = clientIpOf(req);
      const preAllowed = deps.authFailureLimiter.check(ip);
      if (!preAllowed.ok) {
        sendRateLimited(res, rid, preAllowed.retry_after);
        return;
      }
      const auth = authenticate(deps.db, req.headers);
      if (!auth.ok) {
        const afterFail = deps.authFailureLimiter.recordFailure(ip);
        if (!afterFail.ok) {
          sendRateLimited(res, rid, afterFail.retry_after);
          return;
        }
        sendError(res, auth.status, rid, auth.detail, head);
        return;
      }
      if (!hasKeyScope(auth.principal.scopes, "read")) {
        sendError(res, "FORBIDDEN", rid, "key lacks required scope: read", head);
        return;
      }
      const admitted = deps.limiter.hit(auth.principal.key_id);
      if (!admitted.ok) {
        sendRateLimited(res, rid, admitted.retry_after);
        return;
      }
    }
    await serveDownload(deps.config, rawName, res, rid, head);
    return;
  }

  if (path === "/panel") {
    res.writeHead(302, { location: "/panel/" });
    res.end();
    return;
  }

  if (path.startsWith("/panel/")) {
    if (req.method !== "GET" && !head) {
      sendError(res, "METHOD_NOT_ALLOWED", rid, "use GET");
      return;
    }
    if (!originAllowed(deps.config.listen, req)) {
      sendError(res, "FORBIDDEN", rid, "origin not allowed", head);
      return;
    }
    const served = await servePanel(deps.panelDir, path.slice("/panel/".length), res, head, req);
    if (served !== "sent") sendError(res, "NOT_FOUND", rid, served === "not_built" ? "panel is not built" : "not found", head);
    return;
  }

  if (path === "/mcp") {
    await handleMcp({ db: deps.db, config: deps.config, limiter: deps.limiter, authFailureLimiter: deps.authFailureLimiter, server_version: SERVER_VERSION }, req, res, rid);
    return;
  }

  if (path === "/api/v1/events") {
    handleSseEvents({ db: deps.db, config: deps.config, authFailureLimiter: deps.authFailureLimiter }, req, res, rid);
    return;
  }

  const apiPrefix = "/api/v1/";
  if (!path.startsWith(apiPrefix)) {
    sendError(res, "NOT_FOUND", rid, "no route");
    return;
  }

  if (req.method !== "POST") {
    sendError(res, "METHOD_NOT_ALLOWED", rid, "business routes are POST only");
    return;
  }

  if (!originAllowed(deps.config.listen, req)) {
    sendError(res, "FORBIDDEN", rid, "origin not allowed");
    return;
  }

  const action = path.slice(apiPrefix.length);
  if (!isKnownAction(action)) {
    sendError(res, "UNKNOWN_ACTION", rid, `unknown action ${action}`);
    return;
  }
  const handler = getHandler(action);
  if (!handler) {
    sendError(res, "UNKNOWN_ACTION", rid, `action not implemented: ${action}`);
    return;
  }

  const ip = clientIpOf(req);
  const preAllowed = deps.authFailureLimiter.check(ip);
  if (!preAllowed.ok) {
    sendRateLimited(res, rid, preAllowed.retry_after);
    return;
  }
  const auth = authenticate(deps.db, req.headers);
  if (!auth.ok) {
    const afterFail = deps.authFailureLimiter.recordFailure(ip);
    if (!afterFail.ok) {
      sendRateLimited(res, rid, afterFail.retry_after);
      return;
    }
    sendError(res, auth.status, rid, auth.detail);
    return;
  }
  const neededScope = requiredScopeForAction(action);
  if (!hasKeyScope(auth.principal.scopes, neededScope)) {
    sendError(res, "FORBIDDEN", rid, `key lacks required scope: ${neededScope}`);
    return;
  }
  // 认出 key 之后、读正文之前：超额的请求不再花读写的成本
  const admitted = deps.limiter.hit(auth.principal.key_id);
  if (!admitted.ok) {
    sendRateLimited(res, rid, admitted.retry_after);
    return;
  }

  const body = await readBody(req, deps.config.limits.maxBodyBytes);
  if (!body.ok) {
    sendError(res, "PAYLOAD_TOO_LARGE", rid, `body exceeds ${deps.config.limits.maxBodyBytes} bytes`);
    return;
  }
  let parsed: unknown;
  try {
    parsed = body.text.trim() === "" ? {} : JSON.parse(body.text);
  } catch {
    sendError(res, "INVALID_ARGUMENT", rid, "body is not valid JSON");
    return;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    sendError(res, "INVALID_ARGUMENT", rid, "body must be a JSON object");
    return;
  }

  try {
    const principal = resolvePrincipal(deps.db, auth.principal.user, req);
    const rawCliVer = req.headers["x-ck-version"];
    const clientVersion = typeof rawCliVer === "string" && rawCliVer.trim() ? rawCliVer.trim().slice(0, 64) : undefined;
    const data = await handler(
      {
        db: deps.db,
        user: auth.principal.user,
        principal,
        request_id: rid,
        server_version: SERVER_VERSION,
        data_dir: deps.config.dataDir,
        config: deps.config,
        onConfigChanged: deps.onConfigChanged,
        getSchedulerStatus: deps.getSchedulerStatus,
        client_version: clientVersion,
        key_scopes: auth.principal.scopes,
      },
      parsed as Record<string, unknown>,
    );
    sendJson(res, ok(data, rid), head, {}, req);
  } catch (err) {
    // DomainError 按业务码原样回传；其余异常一律 INTERNAL，不降级成 400
    if (isDomainError(err)) {
      sendError(res, err.code, rid, err.detail, false, err.data);
      return;
    }
    process.stderr.write(`${JSON.stringify({ level: "error", request_id: rid, action, error: (err as Error).message })}\n`);
    sendError(res, "INTERNAL", rid, "internal error");
  }
}

/**
 * `x-ck-agent-id` 只在本请求内生效：必须是该用户名下的 active Agent，否则 NOT_FOUND
 * （与 api.md 一致——不可见的资源不确认存在）。
 */
function resolvePrincipal(db: Db, user: User, req: IncomingMessage): Principal {
  const header = req.headers["x-ck-agent-id"];
  const raw = Array.isArray(header) ? header[0] : header;
  if (typeof raw !== "string" || raw === "") return { user: { id: user.id } };
  const agent = getAgent(db, raw);
  if (!agent || agent.owner_user_id !== user.id || agent.status !== "active") {
    throw notFound("agent not found");
  }
  return { user: { id: user.id }, agent: { id: agent.id, owner_user_id: agent.owner_user_id } };
}

export function createHubServer(deps: ServerDeps): Server {
  const full: RequestDeps = {
    ...deps,
    limiter: createRateLimiter(deps.config.limits.rateLimit ?? DEFAULT_RATE_LIMIT),
    authFailureLimiter: createAuthFailureLimiter(30, 60),
  };
  const server = createServer((req, res) => {
    handleRequest(full, req, res).catch((err: Error) => {
      if (!res.headersSent) {
        sendJson(res, fail("INTERNAL", requestId(req), { detail: "internal error" }), false);
      }
      process.stderr.write(`${JSON.stringify({ level: "error", error: err.message })}\n`);
    });
  });
  // 慢连接与僵尸连接超时防护（同时允许 LLM 整理/问答长请求正常完成）
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 30_000;
  server.requestTimeout = 120_000;
  server.on("close", () => closeAllSseSubscribers());
  return server;
}
