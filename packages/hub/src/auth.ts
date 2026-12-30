import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import type { Db } from "@cinlan/knowledge-core";
import { verifyUserKey, type VerifiedPrincipal } from "@cinlan/knowledge-core";
import type { ErrorCode, KeyScope } from "@cinlan/knowledge-sdk";
import type { HubConfig } from "./config.js";

/** 只读动作白名单：仅需要 read 作用域（write/admin 亦隐含 read）。 */
const READ_ACTIONS = new Set([
  "auth/verify",
  "user/get",
  "user/list",
  "user-key/list",
  "team/get",
  "team/list",
  "team-member/list",
  "agent/get",
  "agent/list",
  "agent/get-default-template",
  "asset/get",
  "asset/list",
  "asset/search",
  "asset/history",
  "asset/ask",
  "asset/export",
  "acl/list",
  "acl/check",
  "loadout/get",
  "loadout/resolve",
  "loadout/preview",
  "review/list",
  "review/get",
  "usage/summary",
  "audit/list",
  "embedding/pending",
  "inbox/compare",
  "link/list",
  "entity/list",
  "entity/get",
  "page/list",
  "context/compile",
  "guard/scan",
  "cognitive/trends",
  "cognitive/test-extract",
  "trajectory/list",
  "decision/list",
  "hypothesis/list",
]);

/** 管理面动作：需要 admin 作用域（旧版 scopes=null 全权限 key 自动放行）。 */
const ADMIN_ACTION_PREFIXES = ["user/", "user-key/", "system/", "evolution/", "cognitive/", "cluster/"];
const ADMIN_EXACT = new Set(["team/create", "team/delete"]);

export function requiredScopeForAction(action: string): KeyScope {
  if (READ_ACTIONS.has(action)) return "read";
  if (action === "evolution/distill-skills") return "write";
  if (ADMIN_EXACT.has(action) || ADMIN_ACTION_PREFIXES.some((p) => action.startsWith(p))) return "admin";
  return "write";
}

/** 判断 key 作用域是否满足所需权限；null/undefined 表示全权限兼容旧 key；admin 包含全部；write 包含 read。 */
export function hasKeyScope(scopes: KeyScope[] | null | undefined, needed: KeyScope): boolean {
  if (scopes === null || scopes === undefined) return true;
  if (scopes.includes("admin")) return true;
  if (scopes.includes(needed)) return true;
  if (needed === "read" && (scopes.includes("write") || scopes.includes("mcp"))) return true;
  return false;
}

export interface Denied {
  ok: false;
  status: ErrorCode;
  detail: string;
}

export type GateResult = { ok: true; principal: VerifiedPrincipal } | Denied;

/**
 * 认证只认 Authorization: Bearer <user-key>，不看 cookie。
 * 401 不带 OAuth 元数据（不发 WWW-Authenticate），避免客户端跳 OAuth 发现。
 * 2026-12-24 L-2：对外统一返回 "unauthorized"，具体失败原因仅写服务端日志。
 */
export function authenticate(db: Db, headers: IncomingHttpHeaders): GateResult {
  const auth = headers.authorization;
  if (typeof auth !== "string" || !auth.startsWith("Bearer ")) {
    return { ok: false, status: "UNAUTHORIZED", detail: "unauthorized" };
  }
  const result = verifyUserKey(db, auth.slice("Bearer ".length).trim());
  if (!result.ok) {
    process.stderr.write(`${JSON.stringify({ level: "warn", msg: "auth rejected", reason: result.reason })}\n`);
    return { ok: false, status: "UNAUTHORIZED", detail: "unauthorized" };
  }
  return { ok: true, principal: result.principal };
}

/** 从入站请求提取来源 IP（仅当对端为回环反代时才采信 Cloudflare/转发头）。 */
export function clientIpOf(req: IncomingMessage): string {
  const peer = req.socket?.remoteAddress ?? "";
  const isLoopbackPeer = peer === "127.0.0.1" || peer === "::1" || peer === "::ffff:127.0.0.1";
  if (isLoopbackPeer) {
    const cf = req.headers["cf-connecting-ip"];
    const cfVal = Array.isArray(cf) ? cf[0] : cf;
    if (typeof cfVal === "string" && cfVal.trim()) return cfVal.trim().slice(0, 64);
    const xff = req.headers["x-forwarded-for"];
    const xffVal = Array.isArray(xff) ? xff[0] : xff;
    if (typeof xffVal === "string" && xffVal.trim()) {
      const parts = xffVal.split(",").map((s) => s.trim()).filter(Boolean);
      const last = parts[parts.length - 1];
      if (last) return last.slice(0, 64);
    }
  }
  return peer || "unknown";
}

/**
 * 带 Origin 头且不在白名单 → 403。不带 Origin 的客户端（ck、服务端 MCP 客户端）放行。
 * 认证只认 Authorization 头，因此这条只防浏览器跨站请求。
 */
export function checkOrigin(origin: string | undefined, allowed: readonly string[]): boolean {
  if (origin === undefined) return true;
  return allowed.includes(origin);
}

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]"];
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1"]);
const WILDCARD_HOSTS = new Set(["0.0.0.0", "::"]);

/**
 * hub 自己的源（install.md §1：`allowedOrigins` 留空表示只允许 hub 自己）——panel 由 hub 托管，
 * 浏览器里的同源 POST 也带 Origin。从监听配置推，不看请求的 Host 头：Host 是对方给的，
 * 照它放行等于没防 DNS rebinding。
 * 监听回环或通配地址时只认回环名；经别的主机名访问的，把那个源写进 `allowedOrigins`。
 */
export function ownOrigins(listenHost: string, port: number): string[] {
  const names = LOOPBACK_HOSTS.has(listenHost) || WILDCARD_HOSTS.has(listenHost) ? LOOPBACK : [listenHost.includes(":") ? `[${listenHost}]` : listenHost];
  return names.flatMap((name) => (port === 80 ? [`http://${name}`, `http://${name}:80`] : [`http://${name}:${port}`]));
}

/** `/api/v1`、`/mcp`、`/panel` 共用的 Origin 闸；端口取这条连接实际落在的那个（配置里可以是 0）。 */
export function originAllowed(listen: HubConfig["listen"], req: IncomingMessage): boolean {
  const origin = typeof req.headers.origin === "string" ? req.headers.origin : undefined;
  return checkOrigin(origin, [...listen.allowedOrigins, ...ownOrigins(listen.host, req.socket.localPort ?? listen.port)]);
}
