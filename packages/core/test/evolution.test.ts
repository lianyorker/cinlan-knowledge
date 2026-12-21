import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDatabase, openDatabase } from "../src/db.js";
import { addMember, createTeam, createUser, type User } from "../src/meta.js";
import { createAsset, reloadAsset } from "../src/asset.js";
import { captureCandidate } from "../src/capture.js";
import { searchAssets } from "../src/search.js";
import { evolutionTick, evolutionTickAsAdmin } from "../src/evolution.js";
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
  const team = createTeam(db, sa, { name: "demo", title: "Demo" });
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
