import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import {
  closeDatabase,
  createUser,
  createUserKey,
  ensureVec0,
  openDatabase,
  putEmbeddings,
  vecAvailable,
} from "@cinlan/knowledge-core";
import type { Envelope } from "@cinlan/knowledge-sdk";
import { createHubServer } from "../src/server.js";
import type { HubConfig } from "../src/config.js";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "ck-wave3-"));
}

function cleanup(dir: string): void {
  for (let i = 0; i < 20; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EPERM" && code !== "EBUSY" && code !== "ENOTEMPTY") return;
    }
  }
}

test("wave 3: key scopes, key rotation, batch review + warnings, asset merge/export, agent telemetry & db compaction", async () => {
  const dir = tempDir();
  const db = openDatabase({ file: join(dir, "knowledge.db") });
  if (vecAvailable(db)) ensureVec0(db, 64);

  const config: HubConfig = {
    dataDir: dir,
    listen: { host: "127.0.0.1", port: 0, allowedOrigins: [] },
    limits: { maxBodyBytes: 4 * 1024 * 1024, maxContentBytes: 262144, maxFileBytes: 5242880 },
    log: { level: "error" },
  };

  const sa = createUser(db, { name: "sa", display_name: "SA", is_system_admin: true });
  const bob = createUser(db, { name: "bob", display_name: "Bob" });
  const saKey = createUserKey(db, sa.id, "full-admin").key;
  const bobKey = createUserKey(db, bob.id, "bob-full").key;

  const server = createHubServer({
    db,
    config,
    getSchedulerStatus: () => ({
      backup: { enabled: true, every: "24h", last_run_at: null, last_ok: null, last_error: null, next_run_at: "2026-12-23T00:00:00.000Z" },
      evolution: { enabled: true, every: "6h", last_run_at: null, last_ok: null, last_error: null, next_run_at: "2026-12-22T18:00:00.000Z" },
      cognitive: { enabled: false, every: null, last_run_at: null, last_ok: null, last_error: null, next_run_at: null },
    }),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const rpc = async (action: string, key: string, body: unknown = {}, extraHeaders: Record<string, string> = {}) => {
    const res = await fetch(`${base}/api/v1/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}`, ...extraHeaders },
      body: JSON.stringify(body),
    });
    return { status: res.status, env: (await res.json()) as Envelope<Record<string, unknown>> };
  };

  try {
    // 1) 创建团队并加入成员
    const tRes = await rpc("team/create", saKey, { name: "w3", title: "Wave 3" });
    const teamId = (tRes.env.data["team"] as { id: string }).id;
    await rpc("team-member/add", saKey, { team_id: teamId, user_id: bob.id, role: "member" });

    // 2) 细粒度 Key Scopes：read-only key 只能读，禁止写与 /mcp
    const roRes = await rpc("user-key/create", saKey, { name: "ro-reader", scopes: ["read"] });
    assert.equal(roRes.status, 200);
    const roKeyObj = roRes.env.data["key"] as { id: string; key: string; scopes: string[] };
    assert.deepEqual(roKeyObj.scopes, ["read"]);

    assert.equal((await rpc("auth/verify", roKeyObj.key)).status, 200);
    assert.equal((await rpc("asset/list", roKeyObj.key, { team_id: teamId })).status, 200);
    const deniedWrite = await rpc("asset/create", roKeyObj.key, { team_id: teamId, type: "memory", title: "x", content: "y" });
    assert.equal(deniedWrite.status, 403);
    assert.match(String(deniedWrite.env.data["detail"] ?? ""), /scope: write/);

    const deniedMcp = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: { authorization: `Bearer ${roKeyObj.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    assert.equal(deniedMcp.status, 403);

    // 3) Key 轮换：继承 scopes 签发新 key，旧 key 设 24h 宽限期
    const rotRes = await rpc("user-key/rotate", saKey, { key_id: roKeyObj.id, grace_hours: 24 });
    assert.equal(rotRes.status, 200);
    const newRoKey = rotRes.env.data["key"] as { id: string; key: string; scopes: string[] };
    assert.notEqual(newRoKey.id, roKeyObj.id);
    assert.deepEqual(newRoKey.scopes, ["read"]);
    assert.ok(typeof rotRes.env.data["old_key_expires_at"] === "string");
    assert.equal((await rpc("auth/verify", newRoKey.key)).status, 200);
    assert.equal((await rpc("auth/verify", roKeyObj.key)).status, 200, "old key still works during 24h grace");

    // 4) 批量审批 + 审批详情预警（PII / similar / stale）
    const existingShared = await rpc("asset/create", saKey, {
      team_id: teamId,
      type: "memory",
      title: "部署红线说明",
      content: "在 165 上禁止 firewall-cmd --reload，必须单条增删规则。",
      tags: ["ops"],
    });
    const sharedId = (existingShared.env.data["asset"] as { id: string }).id;
    await rpc("asset/set-visibility", saKey, { asset_id: sharedId, visibility: "team" });

    const b1 = await rpc("asset/create", bobKey, {
      team_id: teamId,
      type: "memory",
      title: "部署红线说明补充",
      content: "在 165 上禁止 firewall-cmd --reload，示例 key sk-1234567890abcdef12345678。",
      tags: ["ops"],
    });
    const b1Id = (b1.env.data["asset"] as { id: string }).id;
    const b2 = await rpc("asset/create", bobKey, {
      team_id: teamId,
      type: "memory",
      title: "备份脚本规范",
      content: "每次迁移前先做 VACUUM INTO 热备份。",
      tags: ["ops"],
    });
    const b2Id = (b2.env.data["asset"] as { id: string }).id;

    const r1 = await rpc("asset/set-visibility", bobKey, { asset_id: b1Id, visibility: "team", note: "share 1" });
    const r2 = await rpc("asset/set-visibility", bobKey, { asset_id: b2Id, visibility: "team", note: "share 2" });
    const rev1 = String(r1.env.data["review_id"]);
    const rev2 = String(r2.env.data["review_id"]);

    const det1 = await rpc("review/get", saKey, { review_id: rev1 });
    assert.equal(det1.status, 200);
    const warns = det1.env.data["warnings"] as { pii?: unknown[]; similar?: unknown[] } | undefined;
    assert.ok(warns && ((warns.pii?.length ?? 0) > 0 || (warns.similar?.length ?? 0) > 0), "expected share review warnings");

    const batch = await rpc("review/batch-decide", saKey, {
      review_ids: [rev1, rev2, "rev_000000000000000000000000"],
      decision: "approve",
      reason: "批量核验通过",
    });
    assert.equal(batch.status, 200);
    assert.equal((batch.env.data["decided"] as unknown[]).length, 2);
    assert.equal((batch.env.data["failed"] as unknown[]).length, 1);

    // 5) 资产合并（asset/merge）：迁移边、建 supersedes、累加用量、合正文、归档源资产
    await rpc("link/create", saKey, { from_asset_id: b1Id, to_asset_id: b2Id, relation: "relates_to" });
    const merged = await rpc("asset/merge", saKey, {
      source_asset_id: b1Id,
      target_asset_id: sharedId,
      append_content: true,
      note: "合并重复红线",
    });
    assert.equal(merged.status, 200, JSON.stringify(merged.env));
    assert.equal((merged.env.data["source"] as { status: string }).status, "archived");
    assert.equal((merged.env.data["target"] as { current_version: number }).current_version, 2);
    assert.equal(merged.env.data["links_migrated"], 1);

    // 6) Markdown 导出（asset/export）：只导可读活跃资产，带 YAML Frontmatter
    const exported = await rpc("asset/export", saKey, { team_id: teamId });
    assert.equal(exported.status, 200);
    assert.equal(exported.env.data["count"], 2);
    const firstMd = (exported.env.data["items"] as { markdown: string }[])[0]!.markdown;
    assert.ok(firstMd.startsWith("---\nid: "));

    // 7) Agent 客户端版本与 digest 遥测
    const ag = await rpc("agent/ensure", saKey, { team_id: teamId, name: "cli-w3", host: "claude-code" });
    const agId = (ag.env.data["agent"] as { id: string }).id;
    const resLoad = await rpc("loadout/resolve", saKey, { agent_id: agId }, { "x-ck-version": "0.1.9-test" });
    assert.equal(resLoad.status, 200);
    const agAfter = await rpc("agent/get", saKey, { agent_id: agId });
    const agObj = agAfter.env.data["agent"] as { client_version?: string; last_digest?: string };
    assert.equal(agObj.client_version, "0.1.9-test");
    assert.equal(agObj.last_digest, String(resLoad.env.data["digest"]).slice(0, 16));

    // 8) 调度器遥测在 cognitive/status 中可见
    const cogSt = await rpc("cognitive/status", saKey, {});
    assert.equal(cogSt.status, 200);
    const sched = cogSt.env.data["scheduler"] as { backup: { enabled: boolean }; evolution: { every: string } };
    assert.equal(sched.backup.enabled, true);
    assert.equal(sched.evolution.every, "6h");

    // 9) 存储空间压缩（system/compact）：清理归档资产遗留向量分块 + 30 天前 rejected 版本，压缩后完整性 100% 通过
    if (vecAvailable(db)) {
      putEmbeddings(db, { asset_id: b1Id, version: 1, model: "test", vectors: [Array(64).fill(0.1)] });
    }
    db.prepare(
      `INSERT INTO asset_version (asset_id, version, state, base_version, title, summary, content, content_hash, author_user_id, change_note, created_at)
       VALUES (?, 99, 'rejected', 1, 'old', '', 'rejected body', '0000', ?, 'old rej', '2020-01-01T00:00:00.000Z')`,
    ).run(sharedId, sa.id);

    const comp = await rpc("system/compact", saKey, {});
    assert.equal(comp.status, 200, JSON.stringify(comp.env));
    if (vecAvailable(db)) {
      assert.ok(Number(comp.env.data["orphan_chunks_removed"]) >= 1);
    }
    assert.equal(comp.env.data["rejected_versions_removed"], 1);

    const integ = await rpc("system/integrity", saKey, {});
    assert.equal(integ.status, 200);
    assert.equal(integ.env.data["ok"], true, JSON.stringify(integ.env.data));
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase(db);
    cleanup(dir);
  }
});
