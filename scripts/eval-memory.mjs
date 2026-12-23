#!/usr/bin/env node
/**
 * 星澜记忆智能评测基准（scripts/eval-memory.mjs，M4）：
 *
 * 在完全隔离的临时 SQLite + Hub 实例上，量化评测外部 AGI 记忆引擎的四大核心指标：
 *   1. Recall@5（跨语言/跨词语义召回率：纯 FTS vs M2 常驻双路 RRF）
 *   2. Auto-Loadout Precision（M1 零手工绑定：core/热记忆自动进 inject、冷记忆进 tool、手工/模板 100% 保护、预算零超限）
 *   3. Feedback & Contradiction Protection（M4 效用闭环：连续负反馈自动降权/移出工作记忆，且不静默破坏团队共享资产）
 *   4. Evolution Lifecycle Convergence（v1/v2 草稿自愈：实证草稿自动采纳、冲突草稿人工留守、陈旧无实证自动归档、睡眠整理自动消除未分类）
 *
 * 退出码：全部指标达到 SLO 基线 → 0，任一未达标 → 1。
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  autoScheduleLoadouts,
  bindAsset,
  captureCandidate,
  closeDatabase,
  createAgent,
  createAsset,
  createTeam,
  createUser,
  ensureVec0,
  evolutionTick,
  listBindings,
  openDatabase,
  planVisibility,
  recordFeedback,
  reloadAsset,
  reportUsage,
  resolveLoadout,
  searchAssets,
  setVisibilityThroughGate,
  vecAvailable,
} from "../packages/core/lib/index.js";
import {
  backfillEmbeddings,
  embedQuerySafe,
  runConsolidation,
} from "../packages/hub/lib/index.js";

const dir = mkdtempSync(join(tmpdir(), "ck-eval-"));
const db = openDatabase({ file: join(dir, "eval.db") });
const hasVec = vecAvailable(db);
const DIMS = 256;
if (hasVec) ensureVec0(db, DIMS);

const config = {
  dataDir: dir,
  listen: { host: "127.0.0.1", port: 0, allowedOrigins: [] },
  limits: { maxBodyBytes: 4 * 1024 * 1024, maxContentBytes: 262144, maxFileBytes: 5242880 },
  log: { level: "error" },
  embedding: { dims: DIMS, provider: "local" },
  evolution: { every: "6h", adoptAfterHours: 24, archiveAfterDays: 14, autoLoadout: true, autoBudgetChars: 4500 },
  cognitive: { autoTag: true, autoReflect: false },
};

const results = [];
const record = (name, value, target, pass, detail) => {
  results.push({ name, value, target, pass, detail });
};

try {
  const sa = createUser(db, { name: "sa", display_name: "SA", is_system_admin: true });
  const team = createTeam(db, sa, { name: "bench", title: "Benchmark Team", allow_self_approve: true });
  const principal = { user: { id: sa.id } };
  const agent = createAgent(db, sa, team, { name: "bench-windsurf", host: "windsurf" });

  // =========================================================================
  // 1. Recall@5（跨语言 / 同义词语义检索 vs 纯 FTS）
  // =========================================================================
  const corpus = [
    { key: "deploy", title: "Production symlink release rollout", content: "Switch /opt/app/current symlink to new release dir and restart systemd unit; rollback by flipping symlink back.", tags: ["deploy"], layer: "core" },
    { key: "proxy", title: "Egress socks5h tunnel gateway policy", content: "All external probing traffic must route via debian-ops VM and socks5h proxy with ipset egress_wl allowlist.", tags: ["network"], layer: "core" },
    { key: "auth", title: "Bearer User Key timingSafeEqual verification", content: "API authentication hashes ck_ prefix token and verifies digest with timingSafeEqual without OAuth challenge.", tags: ["security"], layer: "profile" },
    { key: "backup", title: "SQLite VACUUM INTO snapshot maintenance", content: "Never copy live WAL database file directly; create atomic snapshot via VACUUM INTO and run integrity check.", tags: ["ops"], layer: "atom" },
    { key: "ui", title: "Deep space Mobius cosmos canvas layout", content: "Render parametric 3D Mobius ring with volumetric topic nebulae and zero-overlap star nodes on dark backdrop.", tags: ["ui"], layer: "atom" },
    { key: "git", title: "Strict LF line endings in Windows monorepo", content: "Avoid PowerShell Set-Content CRLF corruption; verify w/lf via git ls-files --eol before commit.", tags: ["git"], layer: "atom" },
    { key: "audit", title: "Append-only metadata audit trail rule", content: "Every mutating RPC writes audit row inside same transaction without leaking content or secret tokens.", tags: ["audit"], layer: "atom" },
    { key: "loadout", title: "Working memory budget downgrade discipline", content: "Resolve loadout enforces budget_chars and max_bytes; overflow inject items downgrade to catalog lines.", tags: ["cinlan-knowledge"], layer: "atom" },
  ];

  const docIds = new Map();
  for (const doc of corpus) {
    const out = createAsset(db, principal, team.id, {
      type: "memory",
      title: doc.title,
      content: doc.content,
      tags: doc.tags,
      layer: doc.layer,
    });
    docIds.set(doc.key, out.asset.id);
  }

  // 回填向量
  if (hasVec) {
    await backfillEmbeddings(db, config.embedding, { limit: 100 });
  }

  const queries = [
    { q: "线上发版怎么回滚切换", expect: "deploy" },
    { q: "代理网关出口白名单规则", expect: "proxy" },
    { q: "接口密钥鉴权怎么校验", expect: "auth" },
    { q: "数据库怎么安全做备份", expect: "backup" },
    { q: "星云莫比乌斯环前端界面", expect: "ui" },
    { q: "提交代码换行符规范", expect: "git" },
    { q: "修改动作如何审计留痕", expect: "audit" },
    { q: "上下文配装预算超限怎么降级", expect: "loadout" },
  ];

  let ftsHits = 0;
  let hybridHits = 0;
  for (const item of queries) {
    const targetId = docIds.get(item.expect);
    const fts = searchAssets(db, principal, { team_id: team.id, query: item.q, limit: 5 }).hits;
    if (fts.some((h) => h.asset_id === targetId)) ftsHits++;

    const qVec = hasVec ? await embedQuerySafe(db, config.embedding, item.q) : undefined;
    const hybrid = searchAssets(db, principal, {
      team_id: team.id,
      query: item.q,
      limit: 5,
      ...(qVec ? { query_embedding: qVec } : {}),
    }).hits;
    if (hybrid.some((h) => h.asset_id === targetId)) hybridHits++;
  }

  const recallHybrid = hybridHits / queries.length;
  const recallFts = ftsHits / queries.length;
  record(
    "Recall@5 (cross-lingual hybrid)",
    `${Math.round(recallHybrid * 100)}% (${hybridHits}/${queries.length})`,
    hasVec ? "≥ 85%" : "N/A (no sqlite-vec)",
    hasVec ? recallHybrid >= 0.85 : true,
    `pure FTS baseline: ${Math.round(recallFts * 100)}% (${ftsHits}/${queries.length})`,
  );

  // =========================================================================
  // 2. Auto-Loadout Precision（零手工绑定 + 预算保护 + 手工保护）
  // =========================================================================
  const manualId = docIds.get("git");
  bindAsset(db, principal, { agent_id: agent.id, asset_id: manualId, priority: 5, injection_mode: "inject" });

  // 把 ui 设为两个月前冷记忆，把 backup 刷成高频打开热记忆
  db.prepare("UPDATE asset SET updated_at = ? WHERE id = ?").run("2026-09-15T00:00:00.000Z", docIds.get("ui"));
  reportUsage(db, principal, {
    agent_id: agent.id,
    events: [
      { asset_id: docIds.get("backup"), version: 1, kind: "opened" },
      { asset_id: docIds.get("backup"), version: 1, kind: "opened" },
      { asset_id: docIds.get("backup"), version: 1, kind: "opened" },
      { asset_id: docIds.get("backup"), version: 1, kind: "opened" },
    ],
  });

  const sched = autoScheduleLoadouts(db, { autoBudgetChars: 4500, autoInjectMax: 5, autoCatalogMax: 20 });
  const bindings = listBindings(db, principal, agent.id);
  const byId = new Map(bindings.map((b) => [b.asset_id, b]));
  const resolved = resolveLoadout(db, principal, { agent_id: agent.id, budget_chars: 8000 });

  const manualPreserved = byId.get(manualId)?.source === "manual" && byId.get(manualId)?.priority === 5;
  const coreInjected = byId.get(docIds.get("deploy"))?.injection_mode === "inject" && byId.get(docIds.get("proxy"))?.injection_mode === "inject";
  const hotAtomInjected = byId.get(docIds.get("backup"))?.injection_mode === "inject";
  const coldAtomInCatalog = byId.get(docIds.get("ui"))?.injection_mode === "tool";
  const budgetOk = resolved.chars <= 8000 && resolved.downgraded === 0;
  const autoPass = manualPreserved && coreInjected && hotAtomInjected && coldAtomInCatalog && budgetOk;

  record(
    "Auto-Loadout Precision",
    autoPass ? "100% (5/5 invariants)" : "FAILED",
    "5/5 invariants",
    autoPass,
    `bound=${sched.bound}, chars=${resolved.chars}/8000, manual=${manualPreserved}, core=${coreInjected}, hot=${hotAtomInjected}, coldTool=${coldAtomInCatalog}`,
  );

  // =========================================================================
  // 3. Feedback Demotion & Shared Governance Protection
  // =========================================================================
  const badPriv = createAsset(db, principal, team.id, {
    type: "memory",
    title: "错误旧端口",
    content: "旧 SSH 端口 22 直连。",
    tags: ["ops"],
    layer: "core",
  }).asset;
  const badTeam = createAsset(db, principal, team.id, {
    type: "memory",
    title: "过时共享流程",
    content: "旧人工发布流程。",
    tags: ["deploy"],
    layer: "core",
  }).asset;
  const { plan, elevates } = planVisibility(db, principal, badTeam, { visibility: "team" });
  setVisibilityThroughGate(db, principal, badTeam, plan, elevates);

  recordFeedback(db, principal, { asset_id: badPriv.id, outcome: "wrong" });
  recordFeedback(db, principal, { asset_id: badPriv.id, outcome: "wrong" });
  recordFeedback(db, principal, { asset_id: badTeam.id, outcome: "outdated" });
  recordFeedback(db, principal, { asset_id: badTeam.id, outcome: "wrong" });

  // =========================================================================
  // 4. Evolution Convergence + Auto-Tagging (Zero Uncategorized)
  // =========================================================================
  const agedIso = new Date(Date.now() - 48 * 3600_000).toISOString();
  const staleIso = new Date(Date.now() - 20 * 86_400_000).toISOString();

  const evDraft = createAsset(db, principal, team.id, {
    type: "memory",
    title: "已实证端口规则",
    content: "实证方式：ssh prod-hub-direct 22022 连通。",
    status: "draft",
  }).asset;
  db.prepare("UPDATE asset SET created_at = ? WHERE id = ?").run(agedIso, evDraft.id);

  const staleDraft = createAsset(db, principal, team.id, {
    type: "memory",
    title: "无实证猜测",
    content: "猜测可能是缓存问题。",
    status: "draft",
  }).asset;
  db.prepare("UPDATE asset SET created_at = ? WHERE id = ?").run(staleIso, staleDraft.id);

  const c1 = captureCandidate(db, principal, team.id, { type: "memory", title: "冲突主题", content: "实证：方案 A" }, "s1");
  const c2 = captureCandidate(db, principal, team.id, { type: "memory", title: "冲突主题", content: "实证：方案 B" }, "s2");
  db.prepare("UPDATE asset SET created_at = ? WHERE id IN (?, ?)").run(agedIso, c1.id, c2.id);

  const evoOut = evolutionTick(db, { adoptAfterHours: 24, archiveAfterDays: 14, autoLoadout: true });
  const consOut = await runConsolidation(db, config, sa, { embed: true, autoTag: true, autoReflect: false });

  const afterBindings = listBindings(db, principal, agent.id);
  const feedbackPass =
    reloadAsset(db, badPriv.id).status === "deprecated" &&
    reloadAsset(db, badTeam.id).status === "active" &&
    !afterBindings.some((b) => b.asset_id === badPriv.id || b.asset_id === badTeam.id);

  record(
    "Feedback & Governance Safety",
    feedbackPass ? "100% (3/3 invariants)" : "FAILED",
    "3/3 invariants",
    feedbackPass,
    `demoted=${evoOut.demoted?.length ?? 0}, privDeprecated=${reloadAsset(db, badPriv.id).status}, teamProtected=${reloadAsset(db, badTeam.id).status}`,
  );

  const untaggedLeft = db
    .prepare("SELECT COUNT(*) AS n FROM asset WHERE status = 'active' AND type = 'memory' AND (tags = '[]' OR tags = '')")
    .get().n;
  const lifecyclePass =
    evoOut.adopted.includes(evDraft.id) &&
    evoOut.archived.includes(staleDraft.id) &&
    reloadAsset(db, c1.id).status === "draft" &&
    reloadAsset(db, c2.id).status === "draft" &&
    untaggedLeft === 0;

  record(
    "Evolution Convergence & Auto-Tag",
    lifecyclePass ? "100% (5/5 invariants)" : "FAILED",
    "5/5 invariants",
    lifecyclePass,
    `adopted=${evoOut.adopted.length}, archived=${evoOut.archived.length}, autoTagged=${consOut.tagged.length}, untaggedLeft=${untaggedLeft}`,
  );

  // 打印汇总表
  console.log("\n=== Cinlan Knowledge Memory Intelligence Benchmark ===");
  for (const r of results) {
    console.log(`${r.pass ? "[PASS]" : "[FAIL]"} ${r.name}: ${r.value} (SLO ${r.target}) — ${r.detail}`);
  }
  const allPass = results.every((r) => r.pass);
  console.log(`\nSummary: ${results.filter((r) => r.pass).length}/${results.length} passed (sqlite-vec=${hasVec})`);
  assert.equal(allPass, true, "one or more memory intelligence SLOs failed");
} finally {
  closeDatabase(db);
  rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
}
