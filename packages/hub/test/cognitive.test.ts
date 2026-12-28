import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import {
  closeDatabase,
  createUser,
  createUserKey,
  ensureVec0,
  openDatabase,
  vecAvailable,
} from "@cinlan/knowledge-core";
import type { Envelope } from "@cinlan/knowledge-sdk";
import { createHubServer } from "../src/server.js";
import { loadConfig, type HubConfig } from "../src/config.js";
import {
  computeLocalEmbedding,
  embedQuerySafe,
  runConsolidation,
} from "../src/cognitive.js";

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "ck-cognitive-"));
}

function cleanup(dir: string): void {
  for (let i = 0; i < 20; i++) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      // retry on Windows handle release
    }
  }
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!;
  return dot;
}

test("M2 local bilingual embedder aligns cross-lingual engineering concepts", () => {
  const q = computeLocalEmbedding("如何回滚线上发版", 128);
  const related = computeLocalEmbedding("Release 20261221 deploy and symlink rollback procedure", 128);
  const unrelated = computeLocalEmbedding("PostgreSQL schema vacuum maintenance", 128);
  assert.equal(q.length, 128);
  assert.ok(cosine(q, related) > cosine(q, unrelated) + 0.15, `expected related > unrelated: ${cosine(q, related)} vs ${cosine(q, unrelated)}`);
});

test("M1 + M2 + M4 end-to-end on real Hub: auto-loadout on write, local semantic search RRF, feedback loop", async () => {
  const dir = tempDir();
  const db = openDatabase({ file: join(dir, "knowledge.db") });
  const hasVec = vecAvailable(db);
  if (hasVec) ensureVec0(db, 128);

  const config: HubConfig = {
    dataDir: dir,
    listen: { host: "127.0.0.1", port: 0, allowedOrigins: [] },
    limits: { maxBodyBytes: 4 * 1024 * 1024, maxContentBytes: 262144, maxFileBytes: 5242880 },
    log: { level: "error" },
    embedding: { dims: 128, provider: "local" },
    evolution: { every: "6h", adoptAfterHours: 24, archiveAfterDays: 14, autoLoadout: true, autoBudgetChars: 4500 },
    cognitive: { autoTag: true },
  };

  const sa = createUser(db, { name: "sa", display_name: "SA", is_system_admin: true });
  const saKey = createUserKey(db, sa.id, "k").key;
  let configReloaded = 0;
  const server = createHubServer({ db, config, onConfigChanged: () => { configReloaded++; } });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const api = async (action: string, body: unknown = {}): Promise<Record<string, unknown>> => {
    const res = await fetch(`${base}/api/v1/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${saKey}` },
      body: JSON.stringify(body),
    });
    const env = (await res.json()) as Envelope<Record<string, unknown>>;
    assert.equal(env.code, 0, `${action}: ${JSON.stringify(env)}`);
    return env.data;
  };

  try {
    const team = (await api("team/create", { name: "cinlan", title: "Cinlan" }))["team"] as { id: string };
    const agent = (await api("agent/ensure", { team_id: team.id, name: "windsurf", host: "windsurf" }))["agent"] as { id: string };

    // 新建一条 core 记忆（英文正文）——无需手工绑定！
    const created = (await api("asset/create", {
      team_id: team.id,
      type: "memory",
      title: "Production symlink rollout guide",
      content: "Switch current symlink to previous release folder for instant rollback.",
      layer: "core",
    }))["asset"] as { id: string };

    // 1) M1 零手工绑定：创建后立刻自动出现在 Agent 的 loadout/resolve 中
    const resolved = await api("loadout/resolve", { agent_id: agent.id });
    assert.match(resolved["text"] as string, /Production symlink rollout guide/);
    const loadout = (await api("loadout/get", { agent_id: agent.id }))["bindings"] as { asset_id: string; source: string }[];
    assert.equal(loadout.find((b) => b.asset_id === created.id)?.source, "auto");

    // 2) M2 服务端常驻语义检索：用纯中文查询命中纯英文资产（纯字面 FTS 绝不可能命中）
    if (hasVec) {
      // 等异步 post-write embed 完成（local < 5ms）
      await new Promise((r) => setTimeout(r, 30));
      const search = await api("asset/search", { team_id: team.id, query: "线上发版回滚步骤" });
      const hits = search["hits"] as { asset_id: string }[];
      assert.ok(hits.some((h) => h.asset_id === created.id), "server-side local semantic search must recall cross-lingual doc");
    }

    // 3) M3 无标签自动归类（heuristic）
    const cons = await api("evolution/consolidate", { auto_tag: true, embed: true, auto_reflect: false });
    const tagged = cons["tagged"] as { asset_id: string; tags: string[] }[];
    assert.ok(tagged.some((t) => t.asset_id === created.id && t.tags.includes("deploy")), `expected deploy tag, got ${JSON.stringify(tagged)}`);

    // 4) M4 效用反馈：helpful / wrong 都能记账并返回汇总
    const fb = await api("asset/feedback", { asset_id: created.id, outcome: "helpful", note: "准确救命" });
    assert.deepEqual(fb["summary"], { helpful: 1, outdated: 0, wrong: 0, net: 1 });
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase(db);
    cleanup(dir);
  }
});

test("M3 Auto-Reflect synthesizes 5 topic atoms into a living core mental model via mocked LLM", async () => {
  const dir = tempDir();
  const db = openDatabase({ file: join(dir, "knowledge.db") });
  const keyFile = join(dir, "llm.key");
  writeFileSync(keyFile, "sk-test-key\n", "utf8");

  const config: HubConfig = {
    dataDir: dir,
    listen: { host: "127.0.0.1", port: 0, allowedOrigins: [] },
    limits: { maxBodyBytes: 4 * 1024 * 1024, maxContentBytes: 262144, maxFileBytes: 5242880 },
    log: { level: "error" },
    evolution: { every: "6h", adoptAfterHours: 24, archiveAfterDays: 14, autoLoadout: true },
    cognitive: {
      autoTag: true,
      autoReflect: true,
      minAtomsPerTopic: 5,
      llm: { url: "http://127.0.0.1:9999/v1", model: "mock-flash", apiKeyFile: keyFile },
    },
  };

  try {
    const sa = createUser(db, { name: "sa", display_name: "SA", is_system_admin: true });
    const team = (await import("@cinlan/knowledge-core")).createTeam(db, sa, { name: "cinlan", title: "Cinlan" });
    const core = await import("@cinlan/knowledge-core");
    const principal = { user: { id: sa.id } };

    for (let i = 1; i <= 5; i++) {
      core.createAsset(db, principal, team.id, {
        type: "memory",
        title: `部署经验 ${i}`,
        content: `经验 ${i}：使用 symlink 原子切换，验证 healthz。`,
        tags: ["deploy"],
        layer: "atom",
      });
    }

    let llmCalls = 0;
    const mockFetch: typeof fetch = async (_url, init) => {
      llmCalls++;
      assert.equal((init?.headers as Record<string, string>)["authorization"], "Bearer sk-test-key");
      return new Response(
        JSON.stringify({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: "星澜发布与回滚统一规范",
                  content: "# 发布规范\n\n1. 构建并跑全测\n2. symlink 原子切版本\n3. 实证复验 healthz。",
                  contradictions: [],
                }),
              },
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    const res = await runConsolidation(db, config, sa, { embed: false, autoTag: false, autoReflect: true, fetchImpl: mockFetch });
    assert.equal(llmCalls, 1);
    assert.equal(res.errors.length, 0);
    assert.equal(res.reflected.length, 1);
    assert.equal(res.reflected[0]!.action, "created");
    assert.equal(res.reflected[0]!.topic, "deploy");
    assert.ok(res.reflected[0]!.asset_id);

    const created = core.reloadAsset(db, res.reflected[0]!.asset_id!);
    assert.equal(created.layer, "core");
    assert.equal(created.visibility, "private");
    assert.ok(created.tags.includes("mental-model"));

    // 再次运行（没有新碎片）→ 幂等跳过，不重复调 LLM
    const res2 = await runConsolidation(db, config, sa, { embed: false, autoTag: false, autoReflect: true, fetchImpl: mockFetch });
    assert.equal(llmCalls, 1);
    assert.equal(res2.reflected.length, 0);
  } finally {
    closeDatabase(db);
    cleanup(dir);
  }
});

test("M2 embedQuerySafe degrades gracefully to undefined when remote OpenAI endpoint fails", async () => {
  const dir = tempDir();
  const db = openDatabase({ file: join(dir, "knowledge.db") });
  if (vecAvailable(db)) ensureVec0(db, 4);
  try {
    const brokenFetch: typeof fetch = async () => new Response("upstream down", { status: 502 });
    const vec = await embedQuerySafe(
      db,
      { dims: 4, provider: "openai", url: "http://127.0.0.1:9999/v1", model: "text-embedding-3-small" },
      "query",
      brokenFetch,
    );
    assert.equal(vec, undefined);
  } finally {
    closeDatabase(db);
    cleanup(dir);
  }
});

test("config loader validates evolution v2, embedding provider, and cognitive sections", () => {
  const dir = tempDir();
  try {
    const file = join(dir, "ok.json");
    writeFileSync(
      file,
      JSON.stringify({
        dataDir: join(dir, "data"),
        embedding: { dims: 256, provider: "local" },
        evolution: { every: "6h", adopt_after_hours: 24, archive_after_days: 14, auto_loadout: true, auto_budget_chars: 4800 },
        cognitive: {
          every: "12h",
          auto_tag: true,
          auto_reflect: true,
          min_atoms_per_topic: 5,
          llm: { url: "http://127.0.0.1:8080/v1", model: "deepseek-v4.1-flash", apiKeyFile: "/tmp/k" },
        },
      }),
      "utf8",
    );
    const out = loadConfig(file);
    assert.deepEqual(out.problems, []);
    assert.equal(out.config?.embedding?.provider, "local");
    assert.equal(out.config?.evolution?.autoLoadout, true);
    assert.equal(out.config?.evolution?.autoBudgetChars, 4800);
    assert.equal(out.config?.evolution?.supersededArchiveAfterDays, 7);
    assert.equal(out.config?.cognitive?.autoTag, true);
    assert.equal(out.config?.cognitive?.llm?.model, "deepseek-v4.1-flash");
  } finally {
    cleanup(dir);
  }
});

test("SA cognitive control plane: status telemetry, hot config-set with masked 0600 keyfile, and connection test", async () => {
  const dir = tempDir();
  const db = openDatabase({ file: join(dir, "knowledge.db") });
  if (vecAvailable(db)) ensureVec0(db, 128);
  const config: HubConfig = {
    dataDir: dir,
    listen: { host: "127.0.0.1", port: 0, allowedOrigins: [] },
    limits: { maxBodyBytes: 4 * 1024 * 1024, maxContentBytes: 262144, maxFileBytes: 5242880 },
    log: { level: "error" },
  };
  const sa = createUser(db, { name: "sa", display_name: "SA", is_system_admin: true });
  const saKey = createUserKey(db, sa.id, "k").key;
  const member = createUser(db, { name: "bob", display_name: "Bob" });
  const bobKey = createUserKey(db, member.id, "k").key;
  let configReloaded = 0;
  const server = createHubServer({ db, config, onConfigChanged: () => { configReloaded++; } });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const callRpc = async (action: string, key: string, body: unknown = {}) => {
    const res = await fetch(`${base}/api/v1/${action}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
    return { status: res.status, env: (await res.json()) as Envelope<Record<string, unknown>> };
  };

  try {
    // 非 SA 严格 403
    assert.equal((await callRpc("cognitive/status", bobKey, {})).status, 403);
    assert.equal((await callRpc("cognitive/config-set", bobKey, {})).status, 403);
    assert.equal((await callRpc("cognitive/test-connection", bobKey, { target: "embedding" })).status, 403);

    // 热保存 LLM + Embedding + Auto-Loadout 配置，密钥单独落 0600 文件且绝不回显明文
    const saved = await callRpc("cognitive/config-set", saKey, {
      evolution: { every: "4h", adopt_after_hours: 12, archive_after_days: 7, superseded_archive_after_days: 10, auto_loadout: true, auto_budget_chars: 5000 },
      embedding: { provider: "local", dims: 128 },
      cognitive: {
        every: "8h",
        auto_tag: true,
        auto_reflect: true,
        min_atoms_per_topic: 4,
        llm: { url: "http://127.0.0.1:8080/v1", model: "deepseek-v4.1-flash", api_key: "sk-secret-1234567890abcd" },
      },
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.env));
    const savedStr = JSON.stringify(saved.env);
    assert.equal(savedStr.includes("sk-secret-1234567890abcd"), false, "plaintext key must never be echoed");

    const st = await callRpc("cognitive/status", saKey, {});
    assert.equal(st.status, 200);
    const stData = st.env.data as {
      config: {
        source: string;
        evolution: { auto_loadout: boolean; auto_budget_chars: number; superseded_archive_after_days: number };
        embedding: { provider: string; dims: number };
        cognitive: { llm: { model: string; has_api_key: boolean; api_key_hint: string } };
      };
      recent_runs: { action: string }[];
    };
    assert.equal(stData.config.source, "runtime_override");
    assert.equal(stData.config.evolution.auto_loadout, true);
    assert.equal(stData.config.evolution.auto_budget_chars, 5000);
    assert.equal(stData.config.evolution.superseded_archive_after_days, 10);
    assert.equal(stData.config.embedding.provider, "local");
    assert.equal(stData.config.cognitive.llm.model, "deepseek-v4.1-flash");
    assert.equal(stData.config.cognitive.llm.has_api_key, true);
    assert.equal(stData.config.cognitive.llm.api_key_hint, "sk-s…abcd");
    assert.ok(stData.recent_runs.some((r) => r.action === "cognitive/config-set"));

    // 重启恢复：loadRuntimeOverride 读回完全一致（且 runtime.json 中无明文密钥）
    const { loadRuntimeOverride } = await import("../src/runtime-config.js");
    const freshCfg: HubConfig = { ...config, evolution: undefined, embedding: undefined, cognitive: undefined };
    assert.equal(loadRuntimeOverride(freshCfg), true);
    assert.equal(freshCfg.evolution?.autoLoadout, true);
    assert.equal(freshCfg.evolution?.supersededArchiveAfterDays, 10);
    assert.equal(freshCfg.cognitive?.llm?.model, "deepseek-v4.1-flash");

    // 本地向量连通测试
    const probe = await callRpc("cognitive/test-connection", saKey, { target: "embedding", provider: "local", dims: 128 });
    assert.equal(probe.status, 200);
    assert.equal(probe.env.data["ok"], true);
    assert.equal(probe.env.data["dims"], 128);

    // URL 已包含 /embeddings 或 /chat/completions 后缀时，不重复拼接
    const { embedText } = await import("../src/cognitive.js");
    let seenUrl = "";
    await embedText(
      { dims: 4, provider: "openai", url: "https://example.invalid/api/v1/embeddings", model: "demo" },
      "hi",
      {
        fetchImpl: async (input) => {
          seenUrl = String(input);
          return new Response(JSON.stringify({ data: [{ embedding: [0.5, 0.5, 0.5, 0.5] }] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        },
      },
    );
    assert.equal(seenUrl, "https://example.invalid/api/v1/embeddings");

    // 长文档分块器 + 维度切换自动重建索引 + 图谱 CRUD + asset/ask + session/extract
    const { chunkAssetForEmbedding, askKnowledge, extractSessionMemories } = await import("../src/cognitive.js");
    const longDoc = Array.from({ length: 6 }, (_, i) => `## 小节 ${i + 1}\n${"部署规范与灰度回滚步骤说明。".repeat(35)}`).join("\n\n");
    const chunks = chunkAssetForEmbedding("超长发布手册", "摘要", "deploy ops", longDoc);
    assert.ok(chunks.length >= 2 && chunks.length <= 12, `expected multi chunks, got ${chunks.length}`);
    assert.ok(chunks[0]!.includes("超长发布手册"));

    // 切换本地向量维度 128 -> 64，应自动重建 vec0 并成功回填
    const switchDim = await callRpc("cognitive/config-set", saKey, {
      embedding: { provider: "local", dims: 64 },
    });
    assert.equal(switchDim.status, 200);
    assert.equal(switchDim.env.data["rebuilt_index"], true);

    const rebuilt = await callRpc("cognitive/rebuild-embeddings", saKey, { force_rebuild: true, limit: 50 });
    assert.equal(rebuilt.status, 200);
    assert.equal(rebuilt.env.data["dims"], 64);

    // 建团队与两条记忆，测试 link/create -> link/list -> asset/ask（抽取降级 + 图谱扩展）-> session/extract
    const gTeam = await callRpc("team/create", saKey, { name: "gdemo", title: "图谱演示" });
    const gTeamId = (gTeam.env.data["team"] as { id: string }).id;
    const gA1 = await callRpc("asset/create", saKey, {
      team_id: gTeamId,
      type: "memory",
      title: "165 防火墙操作红线",
      content: "在 165 上绝对禁止执行 firewall-cmd --reload，必须单条增删规则。",
      layer: "core",
      tags: ["ops"],
    });
    const gA2 = await callRpc("asset/create", saKey, {
      team_id: gTeamId,
      type: "memory",
      title: "165 SSH 主通道说明",
      content: "日常连 165 走 22022 端口与 id_ed25519_ops 密钥。",
      layer: "atom",
      tags: ["ops"],
    });
    const a1Id = (gA1.env.data["asset"] as { id: string }).id;
    const a2Id = (gA2.env.data["asset"] as { id: string }).id;

    const lnk = await callRpc("link/create", saKey, {
      from_asset_id: a1Id,
      to_asset_id: a2Id,
      relation: "relates_to",
      note: "同属 165 运维规范",
    });
    assert.equal(lnk.status, 200);
    assert.equal(lnk.env.data["created"], true);

    const lnkList = await callRpc("link/list", saKey, { asset_id: a1Id });
    assert.equal(lnkList.status, 200);
    assert.equal((lnkList.env.data["links"] as unknown[]).length, 1);

    // asset/ask（mock LLM 不可达时应优雅降级为 extractive 且保留 1-hop 关联边）
    const askOut = await askKnowledge(db, { user: { id: sa.id } }, config, {
      team_id: gTeamId,
      question: "165 防火墙操作红线是什么",
    });
    assert.ok(askOut.citations.length >= 1);
    assert.equal(askOut.citations[0]!.asset_id, a1Id);
    assert.ok(askOut.related_links.length >= 1);

    // session/extract（启发式提炼 + 直接落收件箱草稿）
    const extOut = await extractSessionMemories(
      db,
      { user: { id: sa.id } },
      { ...config, cognitive: undefined },
      {
        team_id: gTeamId,
        transcript: "线上排障总结：切勿在生产库直接修改表结构，所有变更必须通过带版本号的迁移脚本执行并提前 VACUUM INTO 备份。\n\nNginx 反代配置要点：upstream 必须开启 keepalive 并设置 60 秒读取超时。",
        save_drafts: true,
      },
    );
    assert.equal(extOut.mode, "heuristic");
    assert.equal(extOut.candidates.length, 2);
    assert.equal(extOut.created_draft_ids.length, 2);

    // autoClassifyGraphRelations：LLM 自动判别 supersedes 与 contradicts 语义边
    const { autoClassifyGraphRelations, backfillEmbeddings } = await import("../src/cognitive.js");
    const gA3 = await callRpc("asset/create", saKey, {
      team_id: gTeamId,
      type: "memory",
      title: "165 防火墙旧方案（已废弃）",
      content: "旧版在 165 上允许使用 firewall-cmd --reload 刷新防火墙规则。",
      layer: "atom",
      tags: ["ops"],
    });
    const a3Id = (gA3.env.data["asset"] as { id: string }).id;
    assert.ok(a3Id);
    await backfillEmbeddings(db, { dims: 64, provider: "local" }, { limit: 50 });

    const llmClassOut = await autoClassifyGraphRelations(
      db,
      sa.id,
      {
        every: "12h",
        autoTag: true,
        autoReflect: false,
        llm: { url: "http://mock.invalid/v1", model: "mock-llm" },
      },
      {
        limit: 10,
        maxDistance: 0.99,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              choices: [
                {
                  message: {
                    content: JSON.stringify({
                      pairs: [
                        { pair: 1, relation: "supersedes", direction: "B_to_A", reason: "新版禁止 reload 取代旧方案" },
                        { pair: 2, relation: "contradicts", direction: "B_to_A", reason: "两条规则对 reload 存在冲突" },
                      ],
                    }),
                  },
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      },
    );
    assert.ok(llmClassOut.created >= 1, `expected >=1 llm-classified link, got ${llmClassOut.created}`);
    const allLinks = await callRpc("link/list", saKey, { team_id: gTeamId, limit: 20 });
    const linkList = allLinks.env.data["links"] as { relation: string; note: string }[];
    assert.ok(
      linkList.some((l) => (l.relation === "supersedes" || l.relation === "contradicts") && l.note.startsWith("llm-classified:")),
      "expected supersedes or contradicts edge created by LLM classifier",
    );

    // loadout/release-manual：释放未锁版本的手工绑定，保留 pin_version 锁版本项，并立即触发自动工作记忆调度
    const agRes = await callRpc("agent/ensure", saKey, { team_id: gTeamId, name: "auto-bot", host: "claude-code" });
    const agId = (agRes.env.data["agent"] as { id: string }).id;
    await callRpc("loadout/bind", saKey, { agent_id: agId, asset_id: a1Id, injection_mode: "inject", pin_version: 1 });
    await callRpc("loadout/bind", saKey, { agent_id: agId, asset_id: a2Id, injection_mode: "inject" });
    await callRpc("cognitive/config-set", saKey, {
      evolution: { auto_loadout: true, auto_budget_chars: 12000, auto_inject_max: 6, auto_catalog_max: 25 },
    });
    const relRes = await callRpc("loadout/release-manual", saKey, { agent_id: agId });
    assert.equal(relRes.status, 200);
    assert.equal(relRes.env.data["released"], 1);
    assert.equal(relRes.env.data["kept_pinned"], 1);
    assert.ok(relRes.env.data["auto_loadout"], "expected immediate auto_loadout summary");
    const afterLoadout = await callRpc("loadout/get", saKey, { agent_id: agId });
    const afterBindings = afterLoadout.env.data["bindings"] as { asset_id: string; source: string; pin_version: number | null }[];
    assert.ok(afterBindings.some((b) => b.asset_id === a1Id && b.source === "manual" && b.pin_version === 1), "pinned manual kept");
    assert.ok(afterBindings.some((b) => b.source === "auto"), "auto bindings immediately scheduled");
    assert.ok(configReloaded >= 1, `expected onConfigChanged callback to fire on config-set, got ${configReloaded}`);

    // HTTP gzip 压缩：超过 1KB 的 JSON 响应带 accept-encoding: gzip 应回 content-encoding: gzip
    const bigRes = await fetch(`${base}/api/v1/cognitive/status`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${saKey}`,
        "accept-encoding": "gzip",
      },
      body: JSON.stringify({}),
    });
    assert.equal(bigRes.status, 200);
    assert.equal(bigRes.headers.get("content-encoding"), "gzip");
    assert.equal(bigRes.headers.get("vary"), "accept-encoding");
    const bigJson = (await bigRes.json()) as { code: number; data: { config: unknown } };
    assert.equal(bigJson.code, 0);

    // 异步睡眠整理：立即返回 job_id + accepted:true，轮询 evolution/consolidate-status 收口完成
    const asyncRes = await callRpc("evolution/consolidate", saKey, {
      auto_tag: true,
      auto_reflect: false,
      embed: false,
      async: true,
    });
    assert.equal(asyncRes.status, 200);
    assert.equal(asyncRes.env.data["accepted"], true);
    assert.equal(asyncRes.env.data["running"], true);
    const jobId = asyncRes.env.data["job_id"] as string;
    assert.ok(typeof jobId === "string" && jobId.startsWith("job_"));

    let finalStatus: Record<string, unknown> | null = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 50));
      const st = await callRpc("evolution/consolidate-status", saKey, {});
      assert.equal(st.status, 200);
      if (st.env.data["running"] === false && st.env.data["job_id"] === jobId) {
        finalStatus = st.env.data;
        break;
      }
    }
    assert.ok(finalStatus, "async consolidate job must settle to running:false");
    assert.equal(finalStatus["phase"], "done");
    assert.ok(finalStatus["result"], "final result must be populated");
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    closeDatabase(db);
    cleanup(dir);
  }
});
