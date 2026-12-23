import { randomBytes } from "node:crypto";
import { createConnection, type Socket } from "node:net";
import type { ClusterStatus, SwarmEvent } from "@cinlan/knowledge-sdk";

/**
 * 集群事件总线（ClusterBus — v3.0）：
 * - 单机模式默认 `InMemoryClusterBus`（零外部依赖、零网络开销）；
 * - 多节点集群模式启用 `RedisClusterBus`（基于原生 `node:net` 实现轻量 RESP2 Pub/Sub，零额外 npm 依赖！），
 *   把任意节点产生的 SSE 蜂群事件自动扇出至全集群其他 Hub 节点，并以 `origin_node` 抑制本节点回声重复投递。
 */

const CHANNEL = "cinlan:swarm:events";

export interface ClusterEnvelope {
  origin_node: string;
  event: SwarmEvent;
}

export interface ClusterBus {
  readonly kind: "memory" | "redis";
  readonly nodeId: string;
  readonly connected: boolean;
  publish(event: SwarmEvent): void;
  onRemoteEvent(handler: (event: SwarmEvent) => void): void;
  close(): void;
}

export class InMemoryClusterBus implements ClusterBus {
  readonly kind = "memory" as const;
  readonly nodeId: string;
  readonly connected = false;

  constructor(nodeId?: string) {
    this.nodeId = nodeId ?? `node_${randomBytes(4).toString("hex")}`;
  }

  publish(_event: SwarmEvent): void {
    // 单机模式本地直投即可，无需远端扇出
  }

  onRemoteEvent(_handler: (event: SwarmEvent) => void): void {
    // no-op
  }

  close(): void {
    // no-op
  }
}

function encodeRespCommand(args: string[]): string {
  let out = `*${args.length}\r\n`;
  for (const a of args) {
    const bytes = Buffer.byteLength(a, "utf8");
    out += `$${bytes}\r\n${a}\r\n`;
  }
  return out;
}

/** 解析 Redis RESP2 推送消息流，提取 `["message", channel, payload]` 帧。 */
export function parseRespMessages(buffer: string): { messages: { channel: string; payload: string }[]; rest: string } {
  const messages: { channel: string; payload: string }[] = [];
  let cursor = 0;
  while (cursor < buffer.length) {
    const type = buffer[cursor];
    if (type !== "*") {
      const eol = buffer.indexOf("\r\n", cursor);
      if (eol === -1) break;
      cursor = eol + 2;
      continue;
    }
    const headerEnd = buffer.indexOf("\r\n", cursor);
    if (headerEnd === -1) break;
    const count = Number(buffer.slice(cursor + 1, headerEnd));
    if (!Number.isInteger(count) || count < 0) {
      cursor = headerEnd + 2;
      continue;
    }
    let pos = headerEnd + 2;
    const items: (string | number)[] = [];
    let incomplete = false;
    for (let i = 0; i < count; i++) {
      if (pos >= buffer.length) {
        incomplete = true;
        break;
      }
      const prefix = buffer[pos];
      const lineEnd = buffer.indexOf("\r\n", pos);
      if (lineEnd === -1) {
        incomplete = true;
        break;
      }
      if (prefix === "$") {
        const len = Number(buffer.slice(pos + 1, lineEnd));
        const dataStart = lineEnd + 2;
        const dataEnd = dataStart + len;
        if (dataEnd + 2 > buffer.length) {
          incomplete = true;
          break;
        }
        items.push(buffer.slice(dataStart, dataEnd));
        pos = dataEnd + 2;
      } else if (prefix === ":" || prefix === "+") {
        items.push(buffer.slice(pos + 1, lineEnd));
        pos = lineEnd + 2;
      } else {
        pos = lineEnd + 2;
      }
    }
    if (incomplete) break;
    cursor = pos;
    if (items[0] === "message" && typeof items[1] === "string" && typeof items[2] === "string") {
      messages.push({ channel: items[1], payload: items[2] });
    }
  }
  return { messages, rest: buffer.slice(cursor) };
}

export class RedisClusterBus implements ClusterBus {
  readonly kind = "redis" as const;
  readonly nodeId: string;
  private readonly host: string;
  private readonly port: number;
  private readonly password?: string;
  private pubSock: Socket | null = null;
  private subSock: Socket | null = null;
  private subBuf = "";
  private handler: ((event: SwarmEvent) => void) | null = null;
  private closed = false;
  private _pubConnected = false;
  private _subConnected = false;

  constructor(redisUrl: string, nodeId?: string) {
    const u = new URL(redisUrl);
    if (u.protocol !== "redis:") throw new Error("redisUrl must use redis:// scheme");
    this.host = u.hostname || "127.0.0.1";
    this.port = u.port ? Number(u.port) : 6379;
    this.password = u.password ? decodeURIComponent(u.password) : undefined;
    this.nodeId = nodeId ?? `node_${randomBytes(4).toString("hex")}`;
    this.connectPub();
    this.connectSub();
  }

  get connected(): boolean {
    return this._pubConnected && this._subConnected;
  }

  private connectPub(): void {
    if (this.closed) return;
    const sock = createConnection({ host: this.host, port: this.port });
    this.pubSock = sock;
    sock.on("connect", () => {
      if (this.password) sock.write(encodeRespCommand(["AUTH", this.password]));
      this._pubConnected = true;
    });
    sock.on("error", () => {
      this._pubConnected = false;
    });
    sock.on("close", () => {
      this._pubConnected = false;
      if (!this.closed) setTimeout(() => this.connectPub(), 2000).unref();
    });
  }

  private connectSub(): void {
    if (this.closed) return;
    const sock = createConnection({ host: this.host, port: this.port });
    this.subSock = sock;
    this.subBuf = "";
    sock.setEncoding("utf8");
    sock.on("connect", () => {
      if (this.password) sock.write(encodeRespCommand(["AUTH", this.password]));
      sock.write(encodeRespCommand(["SUBSCRIBE", CHANNEL]));
      this._subConnected = true;
    });
    sock.on("data", (chunk: string) => {
      this.subBuf += chunk;
      const parsed = parseRespMessages(this.subBuf);
      this.subBuf = parsed.rest;
      for (const m of parsed.messages) {
        if (m.channel !== CHANNEL) continue;
        try {
          const env = JSON.parse(m.payload) as ClusterEnvelope;
          if (!env || env.origin_node === this.nodeId || !env.event) continue;
          this.handler?.(env.event);
        } catch {
          // ignore malformed payload
        }
      }
    });
    sock.on("error", () => {
      this._subConnected = false;
    });
    sock.on("close", () => {
      this._subConnected = false;
      if (!this.closed) setTimeout(() => this.connectSub(), 2000).unref();
    });
  }

  publish(event: SwarmEvent): void {
    if (!this.pubSock || !this._pubConnected) return;
    const env: ClusterEnvelope = { origin_node: this.nodeId, event };
    try {
      this.pubSock.write(encodeRespCommand(["PUBLISH", CHANNEL, JSON.stringify(env)]));
    } catch {
      // fail-open
    }
  }

  onRemoteEvent(handler: (event: SwarmEvent) => void): void {
    this.handler = handler;
  }

  close(): void {
    this.closed = true;
    this._pubConnected = false;
    this._subConnected = false;
    try {
      this.pubSock?.destroy();
    } catch {}
    try {
      this.subSock?.destroy();
    } catch {}
    this.pubSock = null;
    this.subSock = null;
  }
}

export function buildClusterStatus(opts: {
  storage: "sqlite" | "postgres";
  bus: ClusterBus;
  sseLocalSubscribers: number;
}): ClusterStatus {
  return {
    node_id: opts.bus.nodeId,
    storage: opts.storage,
    bus: opts.bus.kind,
    redis_connected: opts.bus.connected,
    sse_local_subscribers: opts.sseLocalSubscribers,
    multi_node_ready: opts.storage === "postgres" && opts.bus.kind === "redis" && opts.bus.connected,
  };
}
