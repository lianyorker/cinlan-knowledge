import test from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { closeDatabase, createUser, createUserKey, openDatabase } from "@cinlan/knowledge-core";
import { createHubServer } from "../src/server.js";
import type { HubConfig } from "../src/config.js";
import { signWebhookPayload } from "../src/notify.js";

function withHub(fn: (base: string, ctx: { dataDir: string; saKey: string; memberKey: string; roMcpKey: string; teamSlug: string }) => Promise<void>) {
  return async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "ck-wave5-"));
    const db = openDatabase({ file: join(dataDir, "knowledge.db") });
    const sa = createUser(db, { name: "sa", display_name: "SA", is_system_admin: true });
    const member = createUser(db, { name: "alice", display_name: "Alice" });
    const saKey = createUserKey(db, sa.id, "sa").key;
    const memberKey = createUserKey(db, member.id, "member").key;
    const roMcpKey = createUserKey(db, member.id, "ro-mcp", null, ["read", "mcp"]).key;

    const config: HubConfig = {
      dataDir,
      listen: { host: "127.0.0.1", port: 0, allowedOrigins: [] },
      limits: { maxBodyBytes: 26214400, maxContentBytes: 262144, maxFileBytes: 5242880 },
      log: { level: "error" },
    };
    const server = createHubServer({ db, config });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;
    try {
      const tRes = await postApi(base, saKey, "team/create", { name: "alpha", title: "Alpha" });
      const teamId = (tRes.json.data["team"] as { id: string }).id;
      await postApi(base, saKey, "team/update", { team_id: teamId, review_mode: "share", allow_self_approve: false });
      await postApi(base, saKey, "team-member/add", { team_id: teamId, user_id: member.id, role: "member" });
      await fn(base, { dataDir, saKey, memberKey, roMcpKey, teamSlug: "alpha" });
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
      closeDatabase(db);
      try {
        rmSync(dataDir, { recursive: true, force: true });
      } catch {
        // ignore Windows handle release race
      }
    }
  };
}

async function postApi(base: string, key: string, action: string, body: Record<string, unknown> = {}) {
  const res = await fetch(`${base}/api/v1/${action}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as { code: number; message: string; data: Record<string, unknown> } };
}

test("Wave 5: webhook hot config-set (0600 secret masking), HMAC-SHA256 test-connection, and real review.pending delivery", withHub(async (base, ctx) => {
  const received: { event: string; sig: string; raw: string; parsed: Record<string, unknown> }[] = [];
  const hookServer: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      received.push({
        event: String(req.headers["x-ck-event"] ?? ""),
        sig: String(req.headers["x-ck-signature"] ?? ""),
        raw,
        parsed: JSON.parse(raw) as Record<string, unknown>,
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise<void>((r) => hookServer.listen(0, "127.0.0.1", r));
  const hookPort = (hookServer.address() as AddressInfo).port;
  const hookUrl = `http://127.0.0.1:${hookPort}/events`;
  const signingSecret = "whsec_cinlan_test_99887766";

  process.env["CK_ALLOW_LOCAL_WEBHOOK"] = "1";
  try {
    // 1. 热保存 Webhook 配置与签名密钥（0600 落盘且脱敏回显，不触发 audit forbidden key）
    const setRes = await postApi(base, ctx.saKey, "cognitive/config-set", {
      webhook: {
        enabled: true,
        url: hookUrl,
        events: ["review.pending", "evolution.reflect"],
        timeout_ms: 3000,
        signing_secret: signingSecret,
      },
    });
    assert.equal(setRes.status, 200);
    assert.equal(setRes.json.code, 0);
    const whCfg = (setRes.json.data["config"] as { webhook: Record<string, unknown> }).webhook;
    assert.equal(whCfg["enabled"], true);
    assert.equal(whCfg["url"], hookUrl);
    assert.equal(whCfg["has_secret"], true);
    assert.ok(typeof whCfg["secret_hint"] === "string" && !String(whCfg["secret_hint"]).includes("9988"));
    assert.equal(readFileSync(join(ctx.dataDir, "webhook.key"), "utf8").trim(), signingSecret);

    // 2. 在线测试推送，校验 HMAC-SHA256 签名一致
    const testRes = await postApi(base, ctx.saKey, "cognitive/test-connection", { target: "webhook" });
    assert.equal(testRes.status, 200);
    assert.equal(testRes.json.data["ok"], true);
    assert.equal(received.length, 1);
    assert.equal(received[0]!.event, "webhook.test");
    assert.equal(received[0]!.sig, signWebhookPayload(received[0]!.raw, signingSecret));

    // 3. 普通成员建私有记忆并申请共享给团队 → 触发 pending_review → 异步投递 review.pending Webhook
    const created = await postApi(base, ctx.memberKey, "asset/create", {
      team: ctx.teamSlug,
      type: "memory",
      title: "需要审批的共享知识",
      content: "这是一条将触发审批 Webhook 的实证记录。",
    });
    assert.equal(created.json.code, 0);
    const assetId = (created.json.data["asset"] as { id: string }).id;

    const shareRes = await postApi(base, ctx.memberKey, "asset/set-visibility", {
      asset_id: assetId,
      visibility: "team",
      note: "请求团队共享",
    });
    assert.equal(shareRes.json.code, 0);
    assert.equal(shareRes.json.data["status"], "pending_review");

    // 等待异步 fire-and-forget 投递完成
    for (let i = 0; i < 30 && received.length < 2; i++) {
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal(received.length, 2);
    assert.equal(received[1]!.event, "review.pending");
    assert.equal(received[1]!.sig, signWebhookPayload(received[1]!.raw, signingSecret));
    const payloadData = received[1]!.parsed["data"] as Record<string, unknown>;
    assert.equal(payloadData["asset_id"], assetId);
    assert.equal(payloadData["review_id"], shareRes.json.data["review_id"]);
  } finally {
    delete process.env["CK_ALLOW_LOCAL_WEBHOOK"];
    await new Promise<void>((r) => hookServer.close(() => r()));
  }
}));

test("Wave 5: restricted key_scopes surfaced in auth/verify and MCP knowledge_status (read-only awareness)", withHub(async (base, ctx) => {
  // 全权 key 不返回 key_scopes（保持历史契约完全兼容）
  const fullVerify = await postApi(base, ctx.memberKey, "auth/verify");
  assert.equal(fullVerify.status, 200);
  assert.equal("key_scopes" in fullVerify.json.data, false);

  // 受限 key 返回精确 key_scopes
  const roVerify = await postApi(base, ctx.roMcpKey, "auth/verify");
  assert.equal(roVerify.status, 200);
  assert.deepEqual(roVerify.json.data["key_scopes"], ["read", "mcp"]);

  // 通过 /mcp 调 knowledge_status 透出 key_scopes 与 access_mode="read-only"
  const mcpRes = await fetch(`${base}/mcp`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${ctx.roMcpKey}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "knowledge_status", arguments: {} },
    }),
  });
  assert.equal(mcpRes.status, 200);
  const rpcOut = (await mcpRes.json()) as {
    result: { content: { type: string; text: string }[] };
  };
  const statusObj = JSON.parse(rpcOut.result.content[0]!.text) as {
    key_scopes?: string[];
    access_mode?: string;
  };
  assert.deepEqual(statusObj.key_scopes, ["read", "mcp"]);
  assert.equal(statusObj.access_mode, "read-only");
}));
