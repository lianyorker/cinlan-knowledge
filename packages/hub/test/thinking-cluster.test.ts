import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import { createServer as createNetServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import * as core from "@cinlan/knowledge-core";
import { createHubServer } from "../src/server.js";
import type { HubConfig } from "../src/config.js";
import { parseRespMessages, RedisClusterBus } from "../src/cluster.js";
import { parseLlmJsonObject, runConsolidation } from "../src/cognitive.js";
import { extractMemoriesWithStrategy } from "../src/brain.js";

let dir: string;
let base: string;
let server: Server;
let db: core.Db;
let aliceKey: string;
let bobKey: string;
let malloryKey: string;
let teamId: string;

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "ck-think-v3-"));
  db = core.openDatabase({ file: join(dir, "knowledge.db") });
  const alice = core.createUser(db, { name: "alice", display_name: "Alice SA", is_system_admin: true });
  const bob = core.createUser(db, { name: "bob", display_name: "Bob Member" });
  const mallory = core.createUser(db, { name: "mallory", display_name: "Mallory Outsider" });

  aliceKey = core.createUserKey(db, alice.id, "alice").key;
  bobKey = core.createUserKey(db, bob.id, "bob").key;
  malloryKey = core.createUserKey(db, mallory.id, "mallory").key;

  const team = core.createTeam(db, alice, { name: "ops", title: "Ops Team", allow_self_approve: true });
  teamId = team.id;
  core.addMember(db, alice, team, bob, "member");
  const otherTeam = core.createTeam(db, alice, { name: "other", title: "Other" });
  core.addMember(db, alice, otherTeam, mallory, "admin");

  const config: HubConfig = {
    dataDir: dir,
    listen: { host: "127.0.0.1", port: 0, allowedOrigins: [] },
    limits: { maxBodyBytes: 2 * 1024 * 1024, maxContentBytes: 262144, maxFileBytes: 5242880 },
    log: { level: "error" },
  };
  server = createHubServer({ db, config });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((res) => server.close(() => res()));
  core.closeDatabase(db);
  rmSync(dir, { recursive: true, force: true });
});

async function api(action: string, key: string, body: Record<string, unknown> = {}) {
  const res = await fetch(`${base}/api/v1/${action}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, json: (await res.json()) as { code: number; message: string; data: Record<string, unknown> } };
}

test("Autonomous Thinking v3: trajectory -> dream -> decision/hypothesis -> proactive compile -> validate loop + strict privacy", async () => {
  // 1. Alice records a PRIVATE trajectory (secret) and 2 TEAM trajectories (1 success, 1 failure)
  await api("trajectory/record", aliceKey, {
    team_id: teamId,
    scope: "project:core",
    goal: "TOP_SECRET_PRIVATE_GOAL_991",
    approach: "Private experiment",
    outcome: "failure",
    visibility: "private",
  });

  await api("trajectory/record", aliceKey, {
    team_id: teamId,
    scope: "project:core",
    goal: "Bypass flaky TLS handshake retries on edge ingress",
    preconditions: "Ingress terminates TLS 1.3 and forwards to internal pool",
    approach: "Enabled session ticket pinning and switched keepalive probe",
    outcome: "success",
    lessons: "Pinning TLS session tickets cuts p99 latency by 40%",
    constraints: ["Never downgrade to TLS 1.1"],
    tags: ["tls", "ingress"],
    visibility: "team",
  });

  await api("trajectory/record", bobKey, {
    team_id: teamId,
    scope: "project:core",
    goal: "Eliminate intermittent ingress socket reset during reload",
    preconditions: "Zero-downtime config reload under burst traffic",
    approach: "Standard reload closed active sockets prematurely",
    outcome: "failure",
    lessons: "Need graceful drain window before closing listener",
    constraints: ["Avoid hard reload during peak burst"],
    tags: ["tls", "ingress"],
    visibility: "team",
  });

  // Security check: Bob (member) cannot run team-level dream (requires TA), gets 403
  const bobTeamDream = await api("brain/dream", bobKey, { team_id: teamId, scope: "project:core" });
  assert.equal(bobTeamDream.status, 403);

  // Outsider Mallory gets 404 across all thinking endpoints
  assert.equal((await api("trajectory/list", malloryKey, { team_id: teamId })).status, 404);
  assert.equal((await api("decision/list", malloryKey, { team_id: teamId })).status, 404);
  assert.equal((await api("hypothesis/list", malloryKey, { team_id: teamId })).status, 404);

  // 2. Alice (TA) triggers team dream cycle -> evolves Decision Model + creates Team Hypothesis (MUST NOT leak private goal!)
  const dream = await api("brain/dream", aliceKey, { team_id: teamId, scope: "project:core" });
  assert.equal(dream.status, 200);
  const decisions = dream.json.data["decisions_evolved"] as { id: string; title: string }[];
  const hyps = dream.json.data["hypotheses_created"] as { id: string; title: string; visibility: string }[];
  assert.ok(decisions.length >= 1, "should synthesize decision model");
  assert.ok(hyps.length >= 1, "should synthesize alternative hypothesis for failure");
  assert.equal(hyps[0]!.visibility, "team");
  assert.ok(!JSON.stringify(dream.json.data).includes("TOP_SECRET_PRIVATE_GOAL_991"), "team dream MUST NOT ingest private trajectory");

  // 3. Alice runs personal dream -> creates private hypothesis invisible to Bob
  const pDream = await api("brain/dream", aliceKey, { team_id: teamId, scope: "project:core", personal: true });
  assert.equal(pDream.status, 200);
  const pHyps = pDream.json.data["hypotheses_created"] as { id: string; visibility: string }[];
  assert.ok(pHyps.length >= 1);
  assert.equal(pHyps[0]!.visibility, "private");

  // Bob sees ONLY the team hypothesis, NOT Alice's private hypothesis
  const bobHyps = await api("hypothesis/list", bobKey, { team_id: teamId });
  assert.equal(bobHyps.status, 200);
  const bobHypIds = (bobHyps.json.data["hypotheses"] as { id: string }[]).map((h) => h.id);
  assert.ok(bobHypIds.includes(hyps[0]!.id));
  assert.ok(!bobHypIds.includes(pHyps[0]!.id));

  // Bob probing Alice's private hypothesis via hypothesis/resolve or hypothesis/claim gets 404
  assert.equal((await api("hypothesis/resolve", bobKey, { hypothesis_id: pHyps[0]!.id, status: "dismissed" })).status, 404);
  assert.equal((await api("hypothesis/claim", bobKey, { hypothesis_id: pHyps[0]!.id })).status, 404);

  // Bob claims team hypothesis via HTTP lease -> Alice gets 409 while lease is held -> Alice/Bob resolves cleanly
  const bobClaim = await api("hypothesis/claim", bobKey, { hypothesis_id: hyps[0]!.id, lease_minutes: 30 });
  assert.equal(bobClaim.status, 200);
  assert.equal(bobClaim.json.data["claimed"], true);
  assert.equal((await api("hypothesis/claim", aliceKey, { hypothesis_id: hyps[0]!.id })).status, 409);

  // 4. Active Context Compiler proactively feeds Decision Models + Open Hypotheses into Bob's task context!
  const compiled = await api("context/compile", bobKey, {
    team_id: teamId,
    scope: "project:core",
    task: "Fix ingress TLS reload socket reset",
    budget_chars: 8000,
  });
  assert.equal(compiled.status, 200);
  const text = compiled.json.data["text"] as string;
  assert.ok(text.includes("<decision_models>"), "compiled context injects decision models");
  assert.ok(text.includes("<proactive_hypotheses>"), "compiled context injects dreamed hypotheses");
  assert.ok(!text.includes("TOP_SECRET_PRIVATE_GOAL_991"), "compiled context never leaks private hypothesis");

  // 5. Alice validates team hypothesis -> auto-promotes verified experience memory!
  const resHyp = await api("hypothesis/resolve", aliceKey, {
    hypothesis_id: hyps[0]!.id,
    status: "validated",
    note: "Verified graceful listener drain solved zero-downtime reload.",
    promote_memory: true,
  });
  assert.equal(resHyp.status, 200);
  assert.ok(typeof resHyp.json.data["promoted_asset_id"] === "string");

  // 6. cluster/status is SA-only
  assert.equal((await api("cluster/status", bobKey)).status, 403);
  const st = await api("cluster/status", aliceKey);
  assert.equal(st.status, 200);
  assert.equal(st.json.data["storage"], "sqlite");
  assert.equal(st.json.data["bus"], "memory");
});

test("ClusterBus: RedisClusterBus delivers cross-node events over RESP2 TCP and suppresses self-echo", async () => {
  // Spin up a minimal in-process RESP2 Pub/Sub broker
  const subs = new Set<Socket>();
  const broker = createNetServer((sock) => {
    let buf = "";
    sock.setEncoding("utf8");
    sock.on("data", (chunk: string) => {
      buf += chunk;
      // Naive RESP2 command parser for SUBSCRIBE and PUBLISH
      while (buf.includes("\r\n")) {
        const lines = buf.split("\r\n");
        if (!lines[0]?.startsWith("*")) {
          buf = "";
          break;
        }
        const argc = Number(lines[0].slice(1));
        if (lines.length < argc * 2 + 2) break;
        const args: string[] = [];
        for (let i = 0; i < argc; i++) args.push(lines[2 + i * 2] ?? "");
        const consumed = lines.slice(0, argc * 2 + 1).join("\r\n") + "\r\n";
        buf = buf.slice(consumed.length);
        const cmd = args[0]?.toUpperCase();
        if (cmd === "SUBSCRIBE") {
          subs.add(sock);
          sock.write(`*3\r\n$9\r\nsubscribe\r\n$${args[1]!.length}\r\n${args[1]}\r\n:1\r\n`);
        } else if (cmd === "PUBLISH") {
          const ch = args[1]!;
          const payload = args[2]!;
          const frame = `*3\r\n$7\r\nmessage\r\n$${Buffer.byteLength(ch)}\r\n${ch}\r\n$${Buffer.byteLength(payload)}\r\n${payload}\r\n`;
          for (const s of subs) {
            if (!s.destroyed) s.write(frame);
          }
          sock.write(`:${subs.size}\r\n`);
        }
      }
    });
    sock.on("close", () => subs.delete(sock));
  });

  await new Promise<void>((res) => broker.listen(0, "127.0.0.1", res));
  const port = (broker.address() as AddressInfo).port;

  const busA = new RedisClusterBus(`redis://127.0.0.1:${port}`, "node-A");
  const busB = new RedisClusterBus(`redis://127.0.0.1:${port}`, "node-B");
  const receivedA: string[] = [];
  const receivedB: string[] = [];
  busA.onRemoteEvent((ev) => receivedA.push(ev.id));
  busB.onRemoteEvent((ev) => receivedB.push(ev.id));

  try {
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(busA.connected, true);
    assert.equal(busB.connected, true);

    busA.publish({
      id: "evt_cross_1",
      type: "hypothesis.dreamed",
      team_id: "team_1",
      visibility: "team",
      summary: "Cross-node broadcast",
      at: new Date().toISOString(),
    });

    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(receivedB, ["evt_cross_1"], "Node B must receive Node A's published event");
    assert.deepEqual(receivedA, [], "Node A must suppress echo of its own published event");
  } finally {
    busA.close();
    busB.close();
    await new Promise<void>((res) => broker.close(() => res()));
  }

  // Unit-check partial chunk reassembly in parseRespMessages
  const partial = parseRespMessages("*3\r\n$7\r\nmessage\r\n$3\r\nfoo\r\n$5\r\nhe");
  assert.equal(partial.messages.length, 0);
  const full = parseRespMessages(partial.rest + "llo\r\n");
  assert.equal(full.messages.length, 1);
  assert.equal(full.messages[0]!.payload, "hello");
});

test("v3.1 parseLlmJsonObject repairs raw control characters, unescaped newlines, unescaped inner quotes, and trailing commas in LLM replies", () => {
  const brokenReply =
    "```json\n" +
    '{\n  "summary": "line1\nline2\twith tab\x0bctrl",\n  "title": "排查 "502" 超时根因",\n  "items": ["a", "b",],\n}\n' +
    "```";
  const parsed = parseLlmJsonObject(brokenReply);
  assert.equal(parsed["summary"], "line1\nline2\twith tab\x0bctrl");
  assert.equal(parsed["title"], '排查 "502" 超时根因');
  assert.deepEqual(parsed["items"], ["a", "b"]);
});

test("v3.1 Self-Evolution Closed Loop: session/extract auto-evolves trajectory/feedback/hypothesis + sleep consolidation runs pages, dreaming & skill distillation", async () => {
  const d = mkdtempSync(join(tmpdir(), "ck-v31-loop-"));
  const localDb = core.openDatabase({ file: join(d, "knowledge.db") });
  try {
    const alice = core.createUser(localDb, { name: "alice", display_name: "Alice SA", is_system_admin: true });
    const bob = core.createUser(localDb, { name: "bob", display_name: "Bob Member" });
    const team = core.createTeam(localDb, alice, { name: "evo", title: "Evo Team", allow_self_approve: true });
    core.addMember(localDb, alice, team, bob, "member");
    const aliceP = { user: { id: alice.id } };
    const bobP = { user: { id: bob.id } };

    // Pre-seed: 1 active memory (to receive implicit feedback), 1 private decision model (for win-rate), 1 open hypothesis (to auto-validate)
    const refAsset = core.createAsset(localDb, aliceP, team.id, {
      type: "memory",
      title: "边缘网关防火墙规则操作手册",
      content: "禁止在边缘网关上直接执行 firewall-cmd --reload，必须单条增删规则。",
      tags: ["ops"],
      scope: "project:infra",
      memory_kind: "directive",
    }).asset;
    core.applyVisibility(localDb, refAsset, { visibility: "team", acl: [] }, alice.id);

    const privDm = core.upsertDecisionModel(localDb, aliceP, {
      team_id: team.id,
      scope: "project:infra",
      slug: "p-alice-firewall-ops",
      title: "边缘网关防火墙与端口放行策略",
      domain_tags: ["ops", "firewall", "gateway"],
      preconditions: "在边缘网关服务器上新增或回收防火墙端口规则",
      strategies: [
        { name: "单条规则热更新", when: "需要即时放行端口", steps: ["firewall-cmd --add-port", "同步写 --permanent"] },
      ],
      visibility: "private",
      confidence: 0.72,
    }).decision;

    const openHyp = core.createHypothesisRecord(localDb, aliceP, {
      team_id: team.id,
      scope: "project:infra",
      title: "使用 runtime+permanent 分两次写入可彻底规避 firewalld 断网",
      problem_pattern: "firewall-cmd --reload 触发异常导致整机断网",
      reasoning: "跳过完整重载路径",
      suggested_paths: [{ title: "双写不重载", rationale: "绕开 reload 路径", verification: "放行测试端口验证连通性" }],
      visibility: "private",
    });

    const mockConfig: HubConfig = {
      dataDir: d,
      listen: { host: "127.0.0.1", port: 0, allowedOrigins: [] },
      limits: { maxBodyBytes: 2 * 1024 * 1024, maxContentBytes: 262144, maxFileBytes: 5242880 },
      log: { level: "error" },
      cognitive: {
        autoTag: false,
        autoReflect: false,
        llm: { url: "http://127.0.0.1:9999/v1", model: "mock-v31" },
      },
    };

    // Mock LLM returning raw newline inside string + candidates + trajectory + feedback + hypothesis verdict
    const extractMockFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content:
                  '{"candidates":[{"title":"边缘网关端口放行实测记录","summary":"双写 runtime+permanent 验证稳定","content":"第一行结论\n第二行实测无断网。","layer":"atom","memory_kind":"experience","tags":["ops"]}],' +
                  '"trajectory":{"goal":"在边缘网关服务器安全放行防火墙端口","preconditions":"需要新增端口且不能断网","approach":"执行单条规则热更新（runtime+permanent 分两次写入）","outcome":"success","lessons":"绕开 reload 零断网","constraints":["绝不运行 firewall-cmd --reload"],"tags":["ops","firewall","gateway"]},' +
                  `"feedback":[{"asset_id":"${refAsset.id}","outcome":"helpful","note":"按手册规避了 reload 事故"}],` +
                  `"hypothesis_verdicts":[{"hypothesis_id":"${openHyp.id}","status":"validated","note":"实测双写放行端口零断网"}]}`,
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    const ext = await extractMemoriesWithStrategy(
      localDb,
      aliceP,
      mockConfig,
      {
        team_id: team.id,
        scope: "project:infra",
        save_drafts: true,
        transcript: `参考记忆 ${refAsset.id}，本次在边缘网关服务器上验证了 runtime+permanent 双写单条规则放行端口，结果完全无断网，证实该方案有效。`,
      },
      { allowSave: true, fetchImpl: extractMockFetch },
    );

    assert.equal(ext.mode, "llm");
    assert.equal(ext.created_draft_ids.length, 1);
    assert.ok(ext.trajectory_id, "session/extract must auto-record private trajectory");
    assert.ok(ext.evolved_decision_ids?.includes(privDm.id), "private trajectory must auto-evolve matching private decision model");
    assert.equal(ext.feedback_recorded, 1, "referenced asset must receive implicit helpful feedback");
    assert.equal(ext.hypotheses_resolved?.length, 1, "matching open hypothesis must auto-validate");
    assert.equal(ext.hypotheses_resolved![0]!.status, "validated");
    assert.ok(ext.hypotheses_resolved![0]!.promoted_asset_id, "auto-validated hypothesis must promote verified experience memory");

    // Verify private decision model win-rate increased and remains invisible to Bob
    const aliceDec = core.listDecisionModels(localDb, aliceP, { team_id: team.id }).decisions.find((x) => x.id === privDm.id)!;
    assert.equal(aliceDec.success_count, 1);
    assert.equal(aliceDec.success_rate, 1);
    assert.equal(core.listDecisionModels(localDb, bobP, { team_id: team.id }).decisions.length, 0);

    // Prepare sleep consolidation targets: 1 dirty living page + 3 experience memories + existing private trajectory
    core.createLivingPage(localDb, aliceP, {
      team_id: team.id,
      slug: "ops-overview",
      title: "运维总览",
      scope: "project:infra",
      source_query: "边缘网关 防火墙",
    });
    for (let i = 1; i <= 3; i++) {
      core.createAsset(localDb, aliceP, team.id, {
        type: "memory",
        title: `运维排障实录 ${i}`,
        content: `实测排障步骤 ${i}：检查日志并验证端口规则。`,
        tags: ["ops-playbook"],
        scope: "project:infra",
        memory_kind: "experience",
      });
    }

    // Run full autonomous sleep consolidation (no LLM endpoint needed -> deterministic paths for pages + dream + skill distill)
    const noLlmConfig: HubConfig = { ...mockConfig, cognitive: { autoTag: false, autoReflect: false } };
    const phases: string[] = [];
    const sleep = await runConsolidation(localDb, noLlmConfig, alice, {
      embed: false,
      autoTag: false,
      autoReflect: false,
      refreshPages: true,
      dream: true,
      distillSkills: true,
      onPhase: (p) => phases.push(p),
    });
    assert.equal(sleep.errors.length, 0);
    assert.equal(sleep.pages_refreshed, 1, "sleep cycle must refresh dirty living pages");
    assert.ok(sleep.decisions_evolved >= 1, "sleep cycle must run personal dreaming on new private trajectories");
    assert.equal(sleep.skills_distilled, 1, "sleep cycle must distill SKILL.md draft from >=3 experience memories");
    assert.ok(phases.includes("living_pages"));
    assert.ok(phases.includes("dream"));
    assert.ok(phases.includes("skill_distill"));

    // Personal dreaming during sleep cycle MUST NOT leak Alice's private decision models to Bob
    assert.equal(core.listDecisionModels(localDb, bobP, { team_id: team.id }).decisions.length, 0);
  } finally {
    core.closeDatabase(localDb);
    rmSync(d, { recursive: true, force: true });
  }
});
