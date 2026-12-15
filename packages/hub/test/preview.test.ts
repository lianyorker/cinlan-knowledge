import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import {
  addMember, bindAsset, closeDatabase, createAgent, createAsset, createTeam, createUser, createUserKey, openDatabase,
} from "@cinlan/knowledge-core";
import type { ActionReq, Envelope, ResolveResult } from "@cinlan/knowledge-sdk";
import { createHubServer } from "../src/server.js";

test("HTTP loadout/preview 使用目标 Agent 权限，成功与失败均不保存、不记用量和变更审计", async (t) => {
  const db = openDatabase({ file: ":memory:" });
  const server = createHubServer({ db, config: {
    dataDir: "",
    listen: { host: "127.0.0.1", port: 0, allowedOrigins: [] },
    limits: { maxBodyBytes: 8 * 1024 * 1024, maxContentBytes: 262144, maxFileBytes: 5242880 },
    log: { level: "error" },
  } });
  t.after(async () => {
    await new Promise<void>((done) => server.close(() => done()));
    closeDatabase(db);
  });
  const admin = createUser(db, { name: "admin", display_name: "Admin", is_system_admin: true });
  const owner = createUser(db, { name: "owner", display_name: "Owner" });
  const member = createUser(db, { name: "member", display_name: "Member" });
  const key = createUserKey(db, owner.id, "owner").key;
  const memberKey = createUserKey(db, member.id, "member").key;
  const team = createTeam(db, admin, { name: "demo", title: "Demo" });
  addMember(db, admin, team, owner);
  addMember(db, admin, team, member);
  const agent = createAgent(db, owner, team, { name: "editor", host: "dsh" });
  const memory = (title: string, content: string) =>
    createAsset(db, { user: owner }, team.id, { type: "memory", title, content }).asset;
  const saved = memory("原配装", "保存时绑定的原文");
  const added = memory("未保存的条目", "长文".repeat(1500));
  bindAsset(db, { user: owner }, { agent_id: agent.id, asset_id: saved.id });
  const body: ActionReq<"loadout/preview"> = {
    agent_id: agent.id, budget_chars: 1500, max_items: 1,
    bindings: [{ asset_id: added.id, priority: 10, injection_mode: "inject", pin_version: 1 }],
  };
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1/loadout`;
  async function rpc(action: string, request: unknown, token = key, expected = 200) {
    const response = await fetch(`${base}/${action}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`, "content-type": "application/json",
        ...(token === key ? { "x-ck-agent-id": agent.id } : {}),
      },
      body: JSON.stringify(request),
    });
    const env = await response.json() as Envelope<ResolveResult>;
    assert.equal(response.status, expected, env.message);
    assert.equal(env.code, expected === 200 ? 0 : expected);
    return env;
  }
  const snapshot = () => ({
    bindings: db.prepare("SELECT * FROM agent_asset").all(),
    usage: db.prepare("SELECT * FROM usage_daily").all(),
    assets: db.prepare("SELECT id, usage_count, last_used_at FROM asset ORDER BY id").all(),
    audit: db.prepare("SELECT * FROM audit").all(),
  });
  const before = snapshot();
  const result = (await rpc("preview", body)).data;
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0]?.asset_id, added.id);
  assert.equal(result.items[0]?.downgraded, true);
  assert.doesNotMatch(result.text, /保存时绑定的原文|长文/);
  assert.equal((await rpc("preview", body, memberKey, 403)).message, "FORBIDDEN");
  assert.equal((await rpc("preview", { ...body, bindings: [{ ...body.bindings[0], pin_version: 99 }] }, key, 400)).message, "INVALID_ARGUMENT");
  const live = (await rpc("resolve", { agent_id: agent.id })).data;
  assert.match(live.text, /保存时绑定的原文/);
  assert.doesNotMatch(live.text, /未保存的条目/);
  assert.deepEqual(snapshot(), before);

  const baseline = (await rpc("get", { agent_id: agent.id })).data as unknown as { revision: string };
  assert.match(baseline.revision, /^[0-9a-f]{64}$/);
  await rpc("set", { ...body, expected_revision: baseline.revision });
  const changed = snapshot();
  assert.equal((await rpc("set", { agent_id: agent.id, expected_revision: baseline.revision, bindings: [] }, key, 409)).message, "VERSION_CONFLICT");
  assert.deepEqual(snapshot(), changed);
});
