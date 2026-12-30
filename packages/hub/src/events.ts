import type { IncomingMessage, ServerResponse } from "node:http";
import type { SwarmEvent } from "@cinlan/knowledge-sdk";
import * as core from "@cinlan/knowledge-core";
import type { Db, Principal } from "@cinlan/knowledge-core";
import { authenticate, clientIpOf, hasKeyScope, originAllowed } from "./auth.js";
import type { HubConfig } from "./config.js";
import { sendJson, sendRateLimited } from "./http.js";
import { fail } from "@cinlan/knowledge-sdk";
import { InMemoryClusterBus, type ClusterBus } from "./cluster.js";
import type { AuthFailureLimiter } from "./ratelimit.js";

/**
 * 蜂群实时共享黑板事件总线（Swarm SSE Stream — `GET /api/v1/events`）：
 * 安全红线：
 * 1. 强鉴权（Bearer Key + `read` scope + Origin 白名单）；
 * 2. 连接数防 DoS 上限（单 Key ≤ 5 连接，全局 ≤ 100 连接）；
 * 3. 推送前逐连接校验团队成员关系 + `canRead` 资产可见性，私有/受限资产绝不越权广播！
 */

const MAX_PER_KEY = 5;
const MAX_GLOBAL = 100;
const HEARTBEAT_MS = 25_000;

interface Subscriber {
  id: string;
  keyId: string;
  userId: string;
  isSystemAdmin: boolean;
  principal: Principal;
  teamId?: string;
  scope?: string;
  res: ServerResponse;
  timer: NodeJS.Timeout;
}

const subscribers = new Map<string, Subscriber>();
let seq = 0;
let activeBus: ClusterBus = new InMemoryClusterBus();

export function getClusterBus(): ClusterBus {
  return activeBus;
}

export function attachClusterBus(bus: ClusterBus, db: Db): void {
  activeBus.close();
  activeBus = bus;
  bus.onRemoteEvent((ev) => {
    deliverLocalSwarmEvent(db, ev);
  });
}

export function activeSseSubscribers(): number {
  return subscribers.size;
}

export function closeAllSseSubscribers(): void {
  for (const sub of subscribers.values()) {
    clearInterval(sub.timer);
    try {
      sub.res.end();
    } catch {
      // ignore
    }
  }
  subscribers.clear();
}

export function handleSseEvents(
  deps: { db: Db; config: HubConfig; authFailureLimiter?: AuthFailureLimiter },
  req: IncomingMessage,
  res: ServerResponse,
  requestId: string,
): void {
  if (req.method !== "GET") {
    sendJson(res, fail("METHOD_NOT_ALLOWED", requestId, { detail: "use GET for event stream" }), false);
    return;
  }
  if (!originAllowed(deps.config.listen, req)) {
    sendJson(res, fail("FORBIDDEN", requestId, { detail: "origin not allowed" }), false);
    return;
  }

  const ip = clientIpOf(req);
  if (deps.authFailureLimiter) {
    const allowed = deps.authFailureLimiter.check(ip);
    if (!allowed.ok) {
      sendRateLimited(res, requestId, allowed.retry_after);
      return;
    }
  }
  const auth = authenticate(deps.db, req.headers);
  if (!auth.ok) {
    if (deps.authFailureLimiter) {
      const afterFail = deps.authFailureLimiter.recordFailure(ip);
      if (!afterFail.ok) {
        sendRateLimited(res, requestId, afterFail.retry_after);
        return;
      }
    }
    sendJson(res, fail(auth.status, requestId, { detail: auth.detail }), false);
    return;
  }
  if (!hasKeyScope(auth.principal.scopes, "read")) {
    sendJson(res, fail("FORBIDDEN", requestId, { detail: "key lacks required scope: read" }), false);
    return;
  }

  // 连接上限防 DoS
  if (subscribers.size >= MAX_GLOBAL) {
    sendJson(res, fail("RATE_LIMITED", requestId, { detail: "global SSE connection limit reached", retry_after: 10 }), false);
    return;
  }
  let perKey = 0;
  for (const s of subscribers.values()) {
    if (s.keyId === auth.principal.key_id) perKey++;
  }
  if (perKey >= MAX_PER_KEY) {
    sendJson(res, fail("RATE_LIMITED", requestId, { detail: "per-key SSE connection limit reached", retry_after: 10 }), false);
    return;
  }

  const url = new URL(req.url ?? "/api/v1/events", "http://localhost");
  const teamParam = url.searchParams.get("team")?.trim() || undefined;
  const scopeParam = url.searchParams.get("scope")?.trim().toLowerCase() || undefined;

  let teamId: string | undefined;
  if (teamParam) {
    try {
      const team = core.resolveTeam(deps.db, { team: teamParam });
      if (core.teamRole(deps.db, team.id, auth.principal.user.id) === "none") {
        sendJson(res, fail("NOT_FOUND", requestId, { detail: "team not found" }), false);
        return;
      }
      teamId = team.id;
    } catch {
      sendJson(res, fail("NOT_FOUND", requestId, { detail: "team not found" }), false);
      return;
    }
  }

  const rawAgentId = req.headers["x-ck-agent-id"];
  let principal: Principal = { user: { id: auth.principal.user.id } };
  if (typeof rawAgentId === "string" && rawAgentId.trim()) {
    const ag = core.getAgent(deps.db, rawAgentId.trim());
    if (ag && ag.owner_user_id === auth.principal.user.id && ag.status === "active") {
      principal = { user: { id: auth.principal.user.id }, agent: { id: ag.id, owner_user_id: ag.owner_user_id } };
    }
  }

  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-store",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.write(`: connected ${requestId}\n\n`);

  const subId = `sse_${++seq}_${Date.now()}`;
  const timer = setInterval(() => {
    if (res.writableEnded) {
      clearInterval(timer);
      subscribers.delete(subId);
      return;
    }
    try {
      res.write(`: ping ${Date.now()}\n\n`);
    } catch {
      clearInterval(timer);
      subscribers.delete(subId);
    }
  }, HEARTBEAT_MS);
  timer.unref();

  const sub: Subscriber = {
    id: subId,
    keyId: auth.principal.key_id,
    userId: auth.principal.user.id,
    isSystemAdmin: auth.principal.user.is_system_admin,
    principal,
    teamId,
    scope: scopeParam,
    res,
    timer,
  };
  subscribers.set(subId, sub);

  const cleanup = () => {
    clearInterval(timer);
    subscribers.delete(subId);
  };
  req.on("close", cleanup);
  req.on("error", cleanup);
  res.on("close", cleanup);
}

function deliverLocalSwarmEvent(db: Db, full: SwarmEvent): void {
  if (subscribers.size === 0) return;

  let assetObj: ReturnType<typeof core.toAsset> | null = null;
  if (full.asset_id) {
    const row = core.findAssetRow(db, full.asset_id);
    assetObj = row ? core.toAsset(row) : null;
  }

  const payload = `id: ${full.id}\nevent: ${full.type}\ndata: ${JSON.stringify(full)}\n\n`;

  for (const sub of subscribers.values()) {
    if (sub.res.writableEnded) {
      clearInterval(sub.timer);
      subscribers.delete(sub.id);
      continue;
    }
    if (sub.teamId && sub.teamId !== full.team_id) continue;
    if (sub.scope && full.scope && full.scope !== sub.scope && full.scope !== "global") continue;

    // 1) 必须属于该团队（严守租户隔离，不存在与无权不可区分）
    if (core.teamRole(db, full.team_id, sub.userId) === "none") continue;

    // 2) 涉及具体资产时，严格走 canRead 判定（私有草稿/私有记忆只推给所有者，绝不推给其他成员！）
    if (assetObj) {
      if (!core.canRead(db, sub.principal, assetObj)) continue;
    } else if (full.visibility === "private" && full.actor_user_id && full.actor_user_id !== sub.userId) {
      continue;
    }

    try {
      sub.res.write(payload);
    } catch {
      clearInterval(sub.timer);
      subscribers.delete(sub.id);
    }
  }
}

/** 按严格团队成员关系与 `canRead` 资产权限广播蜂群事件，并在集群模式下经 Redis 总线跨节点扇出。 */
export function publishSwarmEvent(db: Db, event: Omit<SwarmEvent, "id" | "at"> & { id?: string; at?: string }): void {
  const full: SwarmEvent = {
    ...event,
    id: event.id ?? `evt_${++seq}_${Date.now()}`,
    at: event.at ?? core.nowIso(),
  };
  deliverLocalSwarmEvent(db, full);
  // 私有事件不跨节点明文广播给无关节点（集群模式下由所有者所在节点直推或由接收端二次校验）
  if (full.visibility !== "private") {
    activeBus.publish(full);
  }
}
