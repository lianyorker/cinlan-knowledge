import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeDatabase, openDatabase } from "../src/db.js";
import { addMember, createTeam, createUser, type User } from "../src/meta.js";
import { applyVisibility, createAsset, planVisibility } from "../src/asset.js";
import { findSimilarAssets } from "../src/similarity.js";
import { pruneBackups } from "../src/system.js";
import type { Principal } from "../src/access.js";

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function as(user: User): Principal {
  return { user: { id: user.id } };
}

test("similarity: detects near duplicates and possible title conflicts while respecting visibility", () => {
  const dir = tempDir("ck-sim-");
  try {
    const db = openDatabase({ file: join(dir, "knowledge.db") });
    const sa = createUser(db, { name: "sa", display_name: "SA", is_system_admin: true });
    const alice = createUser(db, { name: "alice", display_name: "Alice" });
    const bob = createUser(db, { name: "bob", display_name: "Bob" });
    const team = createTeam(db, sa, { name: "demo", title: "Demo" });
    addMember(db, sa, team, alice, "admin");
    addMember(db, sa, team, bob);

    // 1. 团队共享基线资产
    const { asset: base } = createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "生产发版检查清单与回滚规范",
      content: "发版前必须执行构建测试与备份，出问题立即翻回 current 软链。",
      tags: ["deploy"],
    });
    const plan = planVisibility(db, as(alice), base, { visibility: "team" });
    applyVisibility(db, base, plan.plan, alice.id);

    // 2. Alice 私有资产不应泄露给 Bob 的查重结果
    createAsset(db, as(alice), team.id, {
      type: "memory",
      title: "私人秘密口令记录",
      content: "只有自己能看到的内部测试口令说明。",
    });

    // 高度相似重复
    const dup = findSimilarAssets(db, as(bob), {
      team_id: team.id,
      title: "生产发版检查清单与回滚规范",
      content: "发版前必须执行构建测试与备份，出问题马上翻回 current 软链。",
    });
    assert.equal(dup.length, 1);
    assert.equal(dup[0]!.asset_id, base.id);
    assert.equal(dup[0]!.reason, "near_duplicate");
    assert.ok(dup[0]!.similarity >= 0.68);

    // 同题异述疑似冲突
    const conflict = findSimilarAssets(db, as(bob), {
      team_id: team.id,
      title: "生产发版检查清单与回滚规范",
      content: "完全不需要备份数据库，直接在服务器上覆盖代码即可上线。",
    });
    assert.equal(conflict.length, 1);
    assert.equal(conflict[0]!.asset_id, base.id);
    assert.equal(conflict[0]!.reason, "possible_conflict");

    // 私有资产隔离：Bob 查重看不到 Alice 私有记忆
    const leak = findSimilarAssets(db, as(bob), {
      team_id: team.id,
      title: "私人秘密口令记录",
      content: "只有自己能看到的内部测试口令说明。",
    });
    assert.equal(leak.length, 0);

    closeDatabase(db);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("pruneBackups: keeps newest N backups and removes older ones without touching unrelated files", () => {
  const dir = tempDir("ck-prune-");
  try {
    const names = [
      "knowledge-20261201T000000Z.db",
      "knowledge-20261202T000000Z.db",
      "knowledge-20261203T000000Z.db",
      "knowledge-20261204T000000Z.db",
      "notes.txt",
    ];
    for (const n of names) writeFileSync(join(dir, n), "x");

    const pruned = pruneBackups(dir, 2);
    assert.deepEqual(pruned, ["knowledge-20261202T000000Z.db", "knowledge-20261201T000000Z.db"]);
    const remaining = readdirSync(dir).sort();
    assert.deepEqual(remaining, [
      "knowledge-20261203T000000Z.db",
      "knowledge-20261204T000000Z.db",
      "notes.txt",
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
