import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDatabase, openDatabase } from "../src/db.js";
import { addMember, createAgent, createTeam, createUser, type User } from "../src/meta.js";
import { createAsset, planVisibility, reloadAsset } from "../src/asset.js";
import { captureCandidate } from "../src/capture.js";
import { recordFeedback } from "../src/feedback.js";
import { createAssetLink } from "../src/link.js";
import { bindAsset, listBindings, resolveLoadout } from "../src/loadout.js";
import { setVisibilityThroughGate } from "../src/review.js";
import { searchAssets } from "../src/search.js";
import { reportUsage } from "../src/usage.js";
import {
  autoScheduleLoadouts,
  computeSalience,
  evolutionTick,
  evolutionTickAsAdmin,
} from "../src/evolution.js";
import type { Principal } from "../src/access.js";

/**
 * 自进化闭环（evolution tick）：带实证的草稿超龄自动采纳（仍 private），
 * 同名捕获冲突跳过等待人工裁决，无实证的陈旧草稿自动归档；未到龄的不动；每步写 audit 留痕。
 */

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "ck-evolution-"));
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

interface Fixture {
  db: ReturnType<typeof openDatabase>;
  dir: string;
  sa: User;
  alice: User;
  team: ReturnType<typeof createTeam>;
}

function fixture(): Fixture {
  const dir = tempDir();
  const db = openDatabase({ file: join(dir, "knowledge.db") });
  const sa = createUser(db, { name: "sa", display_name: "SA", is_system_admin: true });
  const alice = createUser(db, { name: "alice", display_name: "Alice" });
  const team = createTeam(db, sa, { name: "demo", title: "Demo", allow_self_approve: true });
  addMember(db, sa, team, alice);
  return { db, dir, sa, alice, team };
}

function as(user: User): Principal {
  return { user: { id: user.id } };
}

function ageDraft(db: Fixture["db"], id: string, hours: number): void {
  const at = new Date(Date.now() - hours * 3600_000).toISOString();
  db.prepare("UPDATE asset SET created_at = ? WHERE id = ?").run(at, id);
}

test("evolution: evidence draft past adoptAfterHours auto-adopts (stays private, searchable by owner)", () => {
  const { db, dir, alice, team } = fixture();
  try {
    const draft = createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "代理池空时禁止直连",
      content: "实证方式：2026-12-21 会话 probe_failed_task.py 查任务载荷。",
      status: "draft",
    });
    ageDraft(db, draft.asset.id, 30);
    const out = evolutionTick(db, { adoptAfterHours: 24, archiveAfterDays: 14 });
    assert.deepEqual(out.adopted, [draft.asset.id]);
    assert.deepEqual(out.archived, []);
    const after = reloadAsset(db, draft.asset.id);
    assert.equal(after.status, "active");
    assert.equal(after.visibility, "private");
    // 采纳后 owner 可检索
    assert.equal(searchAssets(db, as(alice), { query: "代理池" }).hits.length, 1);
    // audit 留痕
    const audit = db.prepare("SELECT action FROM audit WHERE target_id = ?").all(draft.asset.id) as { action: string }[];
    assert.ok(audit.some((a) => a.action === "evolution/auto-adopt"));
  } finally {
    closeDatabase(db);
    cleanup(dir);
  }
});

test("evolution: evidence draft younger than adoptAfterHours stays draft", () => {
  const { db, dir, alice, team } = fixture();
  try {
    const draft = createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "新鲜草稿",
      content: "实证方式：刚写的。",
      status: "draft",
    });
    ageDraft(db, draft.asset.id, 1);
    const out = evolutionTick(db, { adoptAfterHours: 24, archiveAfterDays: 14 });
    assert.deepEqual(out.adopted, []);
    assert.equal(reloadAsset(db, draft.asset.id).status, "draft");
  } finally {
    closeDatabase(db);
    cleanup(dir);
  }
});

test("evolution: unevidenced draft past archiveAfterDays auto-archives", () => {
  const { db, dir, alice, team } = fixture();
  try {
    const draft = createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "陈旧无实证候选",
      content: "听说好像是这样。",
      status: "draft",
    });
    ageDraft(db, draft.asset.id, 15 * 24);
    const out = evolutionTick(db, { adoptAfterHours: 24, archiveAfterDays: 14 });
    assert.deepEqual(out.archived, [draft.asset.id]);
    assert.equal(reloadAsset(db, draft.asset.id).status, "archived");
    const audit = db.prepare("SELECT action FROM audit WHERE target_id = ?").all(draft.asset.id) as { action: string }[];
    assert.ok(audit.some((a) => a.action === "evolution/auto-archive"));
  } finally {
    closeDatabase(db);
    cleanup(dir);
  }
});

test("evolution: unevidenced draft younger than archiveAfterDays stays draft; active assets untouched", () => {
  const { db, dir, alice, team } = fixture();
  try {
    const fresh = createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "新鲜无实证",
      content: "待验证。",
      status: "draft",
    });
    const active = createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "已生效资产",
      content: "无实证标记但已 active。",
      status: "active",
    });
    ageDraft(db, fresh.asset.id, 2 * 24);
    ageDraft(db, active.asset.id, 30 * 24);
    const out = evolutionTick(db, { adoptAfterHours: 24, archiveAfterDays: 14 });
    assert.deepEqual(out.adopted, []);
    assert.deepEqual(out.archived, []);
    assert.equal(reloadAsset(db, fresh.asset.id).status, "draft");
    assert.equal(reloadAsset(db, active.asset.id).status, "active");
  } finally {
    closeDatabase(db);
    cleanup(dir);
  }
});

test("evolution: conflicted capture drafts with evidence are skipped for manual resolution", () => {
  const { db, dir, alice, team } = fixture();
  try {
    const first = captureCandidate(db, as(alice), team.id, {
      type: "memory",
      title: "周报时间",
      content: "实证：周五提交。",
    }, "s1");
    const second = captureCandidate(db, as(alice), team.id, {
      type: "memory",
      title: "周报时间",
      content: "实证：周四提交。",
    }, "s2");
    ageDraft(db, first.id, 48);
    ageDraft(db, second.id, 48);
    const out = evolutionTick(db, { adoptAfterHours: 24, archiveAfterDays: 14 });
    assert.deepEqual(out.adopted, []);
    assert.deepEqual(out.archived, []);
    assert.equal(reloadAsset(db, first.id).status, "draft");
    assert.equal(reloadAsset(db, second.id).status, "draft");
  } finally {
    closeDatabase(db);
    cleanup(dir);
  }
});

test("evolution: evolutionTickAsAdmin requires system admin and rejects negative windows", () => {
  const { db, dir, sa, alice } = fixture();
  try {
    assert.throws(() => evolutionTickAsAdmin(db, alice, { adoptAfterHours: 24, archiveAfterDays: 14 }));
    assert.throws(() => evolutionTickAsAdmin(db, sa, { adoptAfterHours: -1, archiveAfterDays: 14 }));
    assert.throws(() => evolutionTickAsAdmin(db, sa, { adoptAfterHours: 24, archiveAfterDays: -1 }));
    const out = evolutionTickAsAdmin(db, sa, { adoptAfterHours: 24, archiveAfterDays: 14 });
    assert.deepEqual(out, { scanned: 0, adopted: [], archived: [] });
  } finally {
    closeDatabase(db);
    cleanup(dir);
  }
});

test("evolution v2: computeSalience ranks core > profile > atom, decays cold items, boosts opened & feedback", () => {
  const now = new Date("2026-12-21T12:00:00.000Z");
  const freshIso = "2026-12-21T11:00:00.000Z";
  const oldIso = "2026-10-01T11:00:00.000Z";

  const coreScore = computeSalience({ type: "memory", layer: "core", status: "active", visibility: "private", updated_at: freshIso, last_used_at: null, now });
  const profileScore = computeSalience({ type: "memory", layer: "profile", status: "active", visibility: "private", updated_at: freshIso, last_used_at: null, now });
  const atomFresh = computeSalience({ type: "memory", layer: "atom", status: "active", visibility: "private", updated_at: freshIso, last_used_at: null, now });
  const atomCold = computeSalience({ type: "memory", layer: "atom", status: "active", visibility: "private", updated_at: oldIso, last_used_at: null, now });
  const atomHot = computeSalience({
    type: "memory",
    layer: "atom",
    status: "active",
    visibility: "private",
    updated_at: freshIso,
    last_used_at: freshIso,
    usage30d: { injected: 2, opened: 5 },
    feedback: { helpful: 2, outdated: 0, wrong: 0 },
    now,
  });
  const atomWrong = computeSalience({
    type: "memory",
    layer: "atom",
    status: "active",
    visibility: "private",
    updated_at: freshIso,
    last_used_at: null,
    feedback: { helpful: 0, outdated: 0, wrong: 2 },
    now,
  });

  assert.ok(coreScore > profileScore && profileScore > atomFresh, "layer hierarchy core > profile > atom");
  assert.ok(atomFresh > atomCold * 2, "forgetting curve decays cold atom");
  assert.ok(atomHot > atomFresh * 2, "Hebbian opened + positive feedback boosts salience");
  assert.ok(atomWrong < atomFresh * 0.5, "negative feedback sharply reduces salience");
});

test("evolution v2: autoScheduleLoadouts auto-binds core/hot to inject and rest to tool while preserving manual slots", () => {
  const { db, dir, sa, alice, team } = fixture();
  try {
    addMember(db, sa, team, sa, "admin");
    const agent = createAgent(db, alice, team, { name: "alice-windsurf", host: "windsurf" });
    const tmpl = createAgent(db, sa, team, { name: "team-tmpl", host: "panel", is_template: true });

    const manual = createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "手工固定红线",
      content: "这条是用户手工绑定的规则。",
      layer: "atom",
    }).asset;
    bindAsset(db, as(alice), { agent_id: agent.id, asset_id: manual.id, priority: 10, injection_mode: "inject" });

    const coreMem = createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "核心部署规范",
      content: "发版走 symlink 切换，禁止 firewall-cmd --reload。",
      layer: "core",
    }).asset;

    const coldAtom = createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "冷门备忘",
      content: "两个月前的一次临时排查记录。",
      layer: "atom",
    }).asset;
    db.prepare("UPDATE asset SET updated_at = ? WHERE id = ?").run("2026-10-01T00:00:00.000Z", coldAtom.id);

    const hotAtom = createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "高频排障命令",
      content: "ssh prod-hub-direct 查看 journalctl。",
      layer: "atom",
    }).asset;
    reportUsage(db, as(alice), {
      agent_id: agent.id,
      events: [
        { asset_id: hotAtom.id, version: 1, kind: "opened" },
        { asset_id: hotAtom.id, version: 1, kind: "opened" },
        { asset_id: hotAtom.id, version: 1, kind: "opened" },
      ],
    });

    const summary = autoScheduleLoadouts(db, { autoBudgetChars: 4500 });
    assert.equal(summary.agents_scanned, 1, "template agent is skipped");
    assert.equal(summary.agents_updated, 1);
    assert.ok(summary.bound >= 3);

    const bindings = listBindings(db, as(alice), agent.id);
    const byId = new Map(bindings.map((b) => [b.asset_id, b]));
    // 手工绑定完全不动
    assert.equal(byId.get(manual.id)?.source, "manual");
    assert.equal(byId.get(manual.id)?.priority, 10);
    // core 与高频 atom 自动进入 inject
    assert.equal(byId.get(coreMem.id)?.source, "auto");
    assert.equal(byId.get(coreMem.id)?.injection_mode, "inject");
    assert.equal(byId.get(hotAtom.id)?.source, "auto");
    assert.equal(byId.get(hotAtom.id)?.injection_mode, "inject");
    // 冷 atom 自动进入目录（tool）
    assert.equal(byId.get(coldAtom.id)?.source, "auto");
    assert.equal(byId.get(coldAtom.id)?.injection_mode, "tool");
    // 模板 Agent 不被自动调度干扰
    assert.equal(listBindings(db, as(sa), tmpl.id).length, 0);

    // 二次运行完全幂等：零改动、零新审计
    const second = autoScheduleLoadouts(db, { autoBudgetChars: 4500 });
    assert.equal(second.agents_updated, 0);
    assert.equal(second.bound, 0);
    assert.equal(second.unbound, 0);

    // resolve 结果真实包含自动注入内容
    const resolved = resolveLoadout(db, as(alice), { agent_id: agent.id });
    assert.match(resolved.text, /核心部署规范/);
    assert.match(resolved.text, /高频排障命令/);
    assert.match(resolved.text, /冷门备忘/);
  } finally {
    closeDatabase(db);
    cleanup(dir);
  }
});

test("evolution v2: repeated negative feedback auto-demotes private asset and excludes shared asset from auto-loadout", () => {
  const { db, dir, sa, alice, team } = fixture();
  try {
    addMember(db, sa, team, sa, "admin");
    const agent = createAgent(db, alice, team, { name: "alice-cc", host: "claude-code" });

    const badPriv = createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "错误私有经验",
      content: "旧地址 1.2.3.4",
      layer: "core",
    }).asset;
    const badTeam = createAsset(db, as(sa), team.id, {
      type: "memory",
      title: "过时团队公告",
      content: "旧流程公告",
      layer: "core",
    }).asset;
    const { plan, elevates } = planVisibility(db, as(sa), badTeam, { visibility: "team" });
    setVisibilityThroughGate(db, as(sa), badTeam, plan, elevates);

    // 初始自动调度把两条都绑进去
    autoScheduleLoadouts(db);
    assert.ok(listBindings(db, as(alice), agent.id).some((b) => b.asset_id === badPriv.id));
    assert.ok(listBindings(db, as(alice), agent.id).some((b) => b.asset_id === badTeam.id));

    // 各收 2 次负反馈
    recordFeedback(db, as(alice), { asset_id: badPriv.id, outcome: "wrong", note: "IP 已变更" });
    const fb2 = recordFeedback(db, as(alice), { asset_id: badPriv.id, outcome: "wrong" });
    assert.equal(fb2.summary.wrong, 2);
    assert.equal(fb2.summary.net, -2);

    recordFeedback(db, as(alice), { asset_id: badTeam.id, outcome: "outdated" });
    recordFeedback(db, as(alice), { asset_id: badTeam.id, outcome: "wrong" });

    const out = evolutionTick(db, { adoptAfterHours: 24, archiveAfterDays: 14, autoLoadout: true });
    assert.deepEqual(out.demoted, [badPriv.id]);
    assert.equal(reloadAsset(db, badPriv.id).status, "deprecated");
    // 团队共享资产绝不静默改状态，守住治理红线
    assert.equal(reloadAsset(db, badTeam.id).status, "active");
    // 但两者都会立即移出自动配装槽位，不再污染 Agent
    const afterBindings = listBindings(db, as(alice), agent.id);
    assert.equal(afterBindings.some((b) => b.asset_id === badPriv.id), false);
    assert.equal(afterBindings.some((b) => b.asset_id === badTeam.id), false);
  } finally {
    closeDatabase(db);
    cleanup(dir);
  }
});

test("evolution wave2: supersedes lowers salience, proof_count>=2 auto-adopts, and expired>=7d private auto-deprecates", () => {
  const { db, dir, sa, alice, team } = fixture();
  try {
    addMember(db, sa, team, sa, "admin");
    const now = new Date("2026-12-22T12:00:00.000Z");
    const freshIso = "2026-12-22T11:00:00.000Z";
    const normalSal = computeSalience({ type: "memory", layer: "core", status: "active", visibility: "private", updated_at: freshIso, last_used_at: null, now });
    const supSal = computeSalience({ type: "memory", layer: "core", status: "active", visibility: "private", updated_at: freshIso, last_used_at: null, superseded: true, now });
    assert.ok(supSal < normalSal * 0.5, `expected superseded salience < 0.5x normal, got ${supSal} vs ${normalSal}`);

    // 跨会话 2 次捕获的草稿（正文不含「实证」关键字）→ 超过 adoptAfterHours 自动采纳
    const c1 = captureCandidate(db, as(alice), team.id, { type: "memory", title: "跨会话共识", content: "端口统一走 22022。" }, "sess-1");
    captureCandidate(db, as(alice), team.id, { type: "memory", title: "跨会话共识", content: "端口统一走 22022。" }, "sess-2");
    db.prepare("UPDATE asset SET created_at = ? WHERE id = ?").run(new Date(now.getTime() - 30 * 3600_000).toISOString(), c1.id);

    // 过期超过 7 天的私有资产 → 自动 deprecate；过期超过 7 天的团队资产 → 保持 active 不静默改
    const privExp = createAsset(db, as(alice), team.id, { type: "memory", title: "过期私有规则", content: "临时测试" }).asset;
    const teamExp = createAsset(db, as(sa), team.id, { type: "memory", title: "过期团队规则", content: "团队活动" }).asset;
    const { plan, elevates } = planVisibility(db, as(sa), teamExp, { visibility: "team" });
    setVisibilityThroughGate(db, as(sa), teamExp, plan, elevates);
    const oldExpIso = new Date(now.getTime() - 10 * 86_400_000).toISOString();
    db.prepare("UPDATE asset SET expires_at = ? WHERE id IN (?, ?)").run(oldExpIso, privExp.id, teamExp.id);

    // supersedes 边使旧记忆在自动配装中排在新记忆之后
    const agent = createAgent(db, alice, team, { name: "alice-w2", host: "windsurf" });
    const oldMem = createAsset(db, as(alice), team.id, { type: "memory", title: "旧部署步骤", content: "旧版命令", layer: "core" }).asset;
    const newMem = createAsset(db, as(alice), team.id, { type: "memory", title: "新部署步骤", content: "新版命令", layer: "core" }).asset;
    createAssetLink(db, as(alice), { from_asset_id: newMem.id, to_asset_id: oldMem.id, relation: "supersedes" });

    const out = evolutionTick(db, { adoptAfterHours: 24, archiveAfterDays: 14, autoLoadout: true, now });
    assert.deepEqual(out.adopted, [c1.id]);
    assert.deepEqual(out.expired, [privExp.id]);
    assert.equal(reloadAsset(db, privExp.id).status, "deprecated");
    assert.equal(reloadAsset(db, teamExp.id).status, "active");

    const bindings = listBindings(db, as(alice), agent.id);
    const newIdx = bindings.findIndex((b) => b.asset_id === newMem.id);
    const oldIdx = bindings.findIndex((b) => b.asset_id === oldMem.id);
    assert.ok(newIdx !== -1 && oldIdx !== -1 && newIdx < oldIdx, "superseding memory must outrank superseded memory in auto-loadout");
  } finally {
    closeDatabase(db);
    cleanup(dir);
  }
});

test("evolution: 实测 and 已验证 markers qualify for auto-adoption after adoptAfterHours while 待验证 stays draft", () => {
  const { db, dir, alice, team } = fixture();
  try {
    const d1 = createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "DoH 实测记录",
      content: "2026-12-23 DoH 实测：dns 解析指向源站。",
      status: "draft",
    }).asset;
    const dTitleOnly = createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "代理缺陷定位（2026-12-25 实测）",
      content: "CONNECT 隧道到 80 端口被上游拒绝，改用直连后通过。",
      status: "draft",
    }).asset;
    const d2 = createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "待核查猜测（未实测 / unverified）",
      content: "待验证，目前无实证，no evidence yet。",
      status: "draft",
    }).asset;
    ageDraft(db, d1.id, 26);
    ageDraft(db, dTitleOnly.id, 26);
    ageDraft(db, d2.id, 26);
    const out = evolutionTick(db, { adoptAfterHours: 24, archiveAfterDays: 14 });
    assert.deepEqual(new Set(out.adopted), new Set([d1.id, dTitleOnly.id]));
    assert.equal(reloadAsset(db, d1.id).status, "active");
    assert.equal(reloadAsset(db, d1.id).visibility, "private");
    assert.equal(reloadAsset(db, dTitleOnly.id).status, "active");
    assert.equal(reloadAsset(db, dTitleOnly.id).visibility, "private");
    assert.equal(reloadAsset(db, d2.id).status, "draft");
  } finally {
    closeDatabase(db);
    cleanup(dir);
  }
});

test("evolution: superseded private assets auto-archive after threshold while protecting team, fresh, edited, pinned, and disabled (0)", () => {
  const { db, dir, sa, alice, team } = fixture();
  try {
    addMember(db, sa, team, sa, "admin");
    const agent = createAgent(db, alice, team, { name: "alice-sup", host: "claude-code" });
    const now = new Date("2026-12-28T12:00:00.000Z");
    const tenDaysAgo = new Date(now.getTime() - 10 * 86_400_000).toISOString();
    const eightDaysAgo = new Date(now.getTime() - 8 * 86_400_000).toISOString();
    const twoDaysAgo = new Date(now.getTime() - 2 * 86_400_000).toISOString();

    const makePair = (prefix: string, owner: User) => {
      const older = createAsset(db, as(owner), team.id, { type: "memory", title: `${prefix} 旧版`, content: "旧内容", layer: "atom" }).asset;
      const newer = createAsset(db, as(owner), team.id, { type: "memory", title: `${prefix} 新版`, content: "新内容", layer: "atom" }).asset;
      const { link } = createAssetLink(db, as(owner), { from_asset_id: newer.id, to_asset_id: older.id, relation: "supersedes" });
      return { older, newer, link };
    };

    // 1. 满 8 天、未修改、未手工固定的私有旧条 -> 应自动归档
    const p1 = makePair("可归档私有", alice);
    db.prepare("UPDATE asset SET updated_at = ? WHERE id = ?").run(tenDaysAgo, p1.older.id);
    db.prepare("UPDATE asset_link SET created_at = ? WHERE id = ?").run(eightDaysAgo, p1.link.id);

    // 2. 未满 7 天的私有旧条 -> 保留
    const p2 = makePair("新鲜私有", alice);
    db.prepare("UPDATE asset SET updated_at = ? WHERE id = ?").run(tenDaysAgo, p2.older.id);
    db.prepare("UPDATE asset_link SET created_at = ? WHERE id = ?").run(twoDaysAgo, p2.link.id);

    // 3. 团队共享旧条（即使满 8 天） -> 绝不静默归档
    const p3 = makePair("团队共享", sa);
    const { plan, elevates } = planVisibility(db, as(sa), p3.older, { visibility: "team" });
    setVisibilityThroughGate(db, as(sa), p3.older, plan, elevates);
    db.prepare("UPDATE asset SET updated_at = ? WHERE id = ?").run(tenDaysAgo, p3.older.id);
    db.prepare("UPDATE asset_link SET created_at = ? WHERE id = ?").run(eightDaysAgo, p3.link.id);

    // 4. 被手工固定在活跃 Agent 的私有旧条 -> 受保护不归档
    const p4 = makePair("手工固定", alice);
    bindAsset(db, as(alice), { agent_id: agent.id, asset_id: p4.older.id, priority: 10, injection_mode: "inject" });
    db.prepare("UPDATE asset SET updated_at = ? WHERE id = ?").run(tenDaysAgo, p4.older.id);
    db.prepare("UPDATE asset_link SET created_at = ? WHERE id = ?").run(eightDaysAgo, p4.link.id);

    // 5. 在替代边建立后又被手工修订过的私有旧条 -> 不归档
    const p5 = makePair("后续修订", alice);
    db.prepare("UPDATE asset SET updated_at = ? WHERE id = ?").run(twoDaysAgo, p5.older.id);
    db.prepare("UPDATE asset_link SET created_at = ? WHERE id = ?").run(eightDaysAgo, p5.link.id);

    // supersededArchiveAfterDays: 0 关闭时一条都不归档
    const offOut = evolutionTick(db, { adoptAfterHours: 24, archiveAfterDays: 14, supersededArchiveAfterDays: 0, now });
    assert.equal(offOut.superseded_archived, undefined);
    assert.equal(reloadAsset(db, p1.older.id).status, "active");

    // 默认 7 天启用：仅归档 p1.older，其余 4 条全部保留并写审计
    const onOut = evolutionTick(db, { adoptAfterHours: 24, archiveAfterDays: 14, autoLoadout: true, now });
    assert.deepEqual(onOut.superseded_archived, [p1.older.id]);
    assert.equal(reloadAsset(db, p1.older.id).status, "archived");
    assert.equal(reloadAsset(db, p2.older.id).status, "active");
    assert.equal(reloadAsset(db, p3.older.id).status, "active");
    assert.equal(reloadAsset(db, p4.older.id).status, "active");
    assert.equal(reloadAsset(db, p5.older.id).status, "active");

    const audit = db.prepare("SELECT action, detail FROM audit WHERE target_id = ?").all(p1.older.id) as { action: string; detail: string }[];
    assert.ok(audit.some((a) => a.action === "evolution/auto-archive-superseded" && a.detail.includes(p1.newer.id)));
  } finally {
    closeDatabase(db);
    cleanup(dir);
  }
});

test("evolution v3.2: implicit feedback (3-day reuse helpful + superseded outdated) and duplicate draft auto-triage", () => {
  const { db, dir, alice, team } = fixture();
  try {
    const now = new Date("2026-12-30T12:00:00.000Z");
    const agent = createAgent(db, alice, team, { name: "alice-v32", host: "windsurf" });

    // 1) Asset opened on 3 distinct UTC days → implicit helpful feedback (capped 1/14d)
    const hot = createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "生产部署标准回滚手册",
      content: "使用 symlink 原子切换当前版本目录并校验 healthz 与完整性复算。",
      layer: "core",
    }).asset;
    for (const day of ["2026-12-26", "2026-12-27", "2026-12-28"]) {
      db.prepare("INSERT INTO usage_daily (day, asset_id, agent_id, injected, opened) VALUES (?, ?, ?, 1, 1)").run(
        day,
        hot.id,
        agent.id,
      );
    }

    // 2) Duplicate draft (>24h old) nearly identical to already-active `hot` → auto-archived with dedup-draft audit
    const dupDraft = createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "生产部署标准回滚手册",
      content: "使用 symlink 原子切换当前版本目录并校验 healthz 与完整性复算。",
      status: "draft",
    }).asset;
    db.prepare("UPDATE asset SET created_at = ? WHERE id = ?").run("2026-12-28T06:00:00.000Z", dupDraft.id);

    // 3) Superseded older asset → implicit outdated feedback
    const oldMem = createAsset(db, as(alice), team.id, { type: "memory", title: "旧端口规则", content: "旧端口 22" }).asset;
    const newMem = createAsset(db, as(alice), team.id, { type: "memory", title: "新端口规则", content: "新端口 43921" }).asset;
    createAssetLink(db, as(alice), { from_asset_id: newMem.id, to_asset_id: oldMem.id, relation: "supersedes" });

    const out = evolutionTick(db, { adoptAfterHours: 24, archiveAfterDays: 14, now });
    assert.ok((out.implicit_feedback ?? 0) >= 2, `expected >= 2 implicit feedbacks, got ${out.implicit_feedback}`);
    assert.deepEqual(out.deduped_drafts, [dupDraft.id]);
    assert.equal(reloadAsset(db, dupDraft.id).status, "archived");

    const fbRows = db.prepare("SELECT asset_id, outcome, note FROM asset_feedback").all() as {
      asset_id: string;
      outcome: string;
      note: string;
    }[];
    assert.ok(fbRows.some((r) => r.asset_id === hot.id && r.outcome === "helpful" && r.note.startsWith("auto-implicit:reused")));
    assert.ok(fbRows.some((r) => r.asset_id === oldMem.id && r.outcome === "outdated" && r.note.startsWith("auto-implicit:superseded")));

    // Second tick on same day must NOT duplicate implicit feedbacks!
    const out2 = evolutionTick(db, { adoptAfterHours: 24, archiveAfterDays: 14, now });
    assert.equal(out2.implicit_feedback, undefined);
  } finally {
    closeDatabase(db);
    cleanup(dir);
  }
});
