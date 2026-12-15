import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ResolveItem } from "@cinlan/knowledge-sdk";
import { defaultBudget, delivery } from "../src/workflow.js";
import {
  addBinding,
  BUDGET_PRESETS,
  compareLoadouts,
  isDirty,
  move,
  removeBinding,
  toSetRequest,
  type DraftBinding,
  type LoadoutResult,
  type LoadoutSnapshot,
} from "../src/lib/loadout.js";

test("预览预算匹配各宿主声明，降级优先于配置的 inject，技能不承诺全文", () => {
  for (const host of ["claude-code", "codex", "dsh", "cinlan-harness", "hermes", "gemini-cli", "opencode"]) {
    const { budgets } = JSON.parse(readFileSync(`../../agents/${host}/host.json`, "utf8"));
    assert.deepEqual(BUDGET_PRESETS[defaultBudget(host)], budgets.hook ?? budgets.instructions ?? budgets.tool);
  }
  assert.equal(delivery({ type: "memory", mode: "inject", downgraded: true }), "按需打开 · 预算降级");
  assert.equal(delivery({ type: "skill", mode: "inject", downgraded: false }), "直接提供技能摘要");
  assert.equal(delivery({ type: "memory", mode: "inject", downgraded: false }), "直接提供全文");
  assert.equal(delivery({ type: "memory", mode: "tool", downgraded: false }), "按需打开 · 仅目录");
});

function draft(): DraftBinding[] {
  return [
    { asset_id: "ast_a", priority: 10, injection_mode: "inject", pin_version: null },
    { asset_id: "ast_b", priority: 20, injection_mode: "tool", pin_version: 3 },
    { asset_id: "ast_c", priority: 30, injection_mode: "inject", pin_version: null },
  ];
}

test("上移下移后优先级重新编号为 10/20/30", () => {
  const moved = move(draft(), "ast_c", "up");
  assert.deepEqual(
    moved.map((b) => `${b.asset_id}:${b.priority}`),
    ["ast_a:10", "ast_c:20", "ast_b:30"],
  );
  const back = move(moved, "ast_a", "down");
  assert.deepEqual(
    back.map((b) => `${b.asset_id}:${b.priority}`),
    ["ast_c:10", "ast_a:20", "ast_b:30"],
  );
});

test("到头不再动", () => {
  const d = draft();
  assert.deepEqual(move(d, "ast_a", "up"), d);
  assert.deepEqual(move(d, "ast_c", "down"), d);
});

test("加入与移除", () => {
  const added = addBinding(draft(), { asset_id: "ast_d", injection_mode: "inject", pin_version: null });
  assert.equal(added.at(-1)!.asset_id, "ast_d");
  assert.equal(added.at(-1)!.priority, 40);
  assert.deepEqual(
    addBinding(draft(), { asset_id: "ast_a", injection_mode: "tool", pin_version: null }).map((b) => b.asset_id),
    ["ast_a", "ast_b", "ast_c"],
    "重复加入不产生重复行",
  );
  assert.deepEqual(removeBinding(draft(), "ast_b").map((b) => b.priority), [10, 20]);
});

test("脏检查与请求体", () => {
  const saved = draft();
  assert.equal(isDirty(saved, draft()), false);
  const changed = move(draft(), "ast_b", "up");
  assert.equal(isDirty(changed, saved), true);
  assert.deepEqual(toSetRequest("agt_1", saved), {
    agent_id: "agt_1",
    bindings: [
      { asset_id: "ast_a", priority: 10, injection_mode: "inject" },
      { asset_id: "ast_b", priority: 20, injection_mode: "tool", pin_version: 3 },
      { asset_id: "ast_c", priority: 30, injection_mode: "inject" },
    ],
  });
});

test("宿主预算预设与 loadout.md 一致", () => {
  assert.deepEqual(BUDGET_PRESETS.full, { budget_chars: 12000, max_bytes: 24000 });
  assert.deepEqual(BUDGET_PRESETS.hook, { budget_chars: 8000 });
  assert.deepEqual(BUDGET_PRESETS.tool, { budget_chars: 12000 });
  assert.deepEqual(BUDGET_PRESETS.brief, { budget_chars: 1500 });
});

function entry(asset_id: string, patch: Partial<ResolveItem> = {}): ResolveItem {
  return { asset_id, type: "memory", title: asset_id, mode: "inject", version: 1, chars: 100, downgraded: false, ...patch };
}

function snapshot(ids: string[], result: Partial<LoadoutResult> = {}): LoadoutSnapshot {
  return {
    bindings: ids.map((asset_id, i) => ({ asset_id, priority: i * 10, injection_mode: "inject", pin_version: null })),
    result: { items: ids.map((id) => entry(id)), skipped: [], skills: [], chars: 1000, bytes: 1900, ...result },
  };
}

test("试算逐项核对新绑定、主动目录、原有跳过与新增跳过，不修改已保存结果", () => {
  const ids = ["a", "b", "c", "d", "e"];
  const before = snapshot([...ids, "old"], {
    items: ids.map((id) => entry(id)), skipped: [{ asset_id: "old", reason: "expired" }],
  });
  const after = snapshot([...ids, "old", "f"], {
    items: [entry("a", { mode: "tool", chars: 35 }), entry("e"), entry("f")],
    skipped: [
      { asset_id: "b", reason: "budget" }, { asset_id: "c", reason: "budget" },
      { asset_id: "d", reason: "budget" }, { asset_id: "old", reason: "expired" },
    ],
    chars: 920, bytes: 1800,
  });
  after.bindings[0]!.injection_mode = "tool";
  const original = structuredClone(before);
  const diff = compareLoadouts(before, after);
  assert.equal(diff.changes.length, 5);
  assert.equal(diff.newlySkipped, 3);
  assert.equal(diff.chars, -80);
  assert.equal(diff.bytes, -100);
  assert.match(diff.changes.find((row) => row.asset_id === "a")!.after, /仅目录/);
  assert.match(diff.changes.find((row) => row.asset_id === "b")!.after, /跳过/);
  assert.equal(diff.changes.find((row) => row.asset_id === "f")!.before, "未绑定");
  assert.deepEqual(before, original);
});

test("版本锁定、跟随、技能物化与受限降级均可独立变化，不臆测限制原因", () => {
  const ids = ["a", "b", "c", "d"];
  const before = snapshot(ids, {
    items: [entry("a"), entry("b"), entry("c", { type: "skill" })],
    skipped: [{ asset_id: "d", reason: "budget" }],
    skills: [{ asset_id: "d", name: "d", version: 1, content_hash: "old" }],
  });
  before.bindings[0]!.pin_version = 1;
  const after = snapshot(ids, {
    items: [entry("a", { version: 2 }), entry("b"), entry("c", { type: "skill", downgraded: true })],
    skipped: [{ asset_id: "d", reason: "budget" }],
    skills: [{ asset_id: "d", name: "d", version: 2, content_hash: "new" }],
  });
  after.bindings[1]!.pin_version = 1;
  const { changes, newlySkipped } = compareLoadouts(before, after);
  assert.equal(newlySkipped, 0);
  assert.equal(changes.length, 4);
  assert.match(changes[0]!.before, /固定 v1/);
  assert.match(changes[0]!.after, /跟随最新.*v2/);
  assert.match(changes[1]!.after, /固定 v1/);
  assert.match(changes[2]!.before, /技能摘要/);
  assert.match(changes[2]!.after, /受限降级/);
  assert.doesNotMatch(changes[2]!.after, /预算降级|字符不足|字节不足/);
  assert.match(changes[3]!.after, /待物化 v2/);
});

test("删除造成的位次前移不计作重排；真正换序可见，失权后不回显旧标题", () => {
  const before = snapshot(["a", "b", "c"]);
  assert.deepEqual(compareLoadouts(before, structuredClone(before)).changes, []);
  const removed = compareLoadouts(before, snapshot(["b", "c"]));
  assert.deepEqual(removed.changes.map((row) => row.asset_id), ["a"]);
  assert.equal(removed.changes[0]?.after, "未绑定");
  const moved = compareLoadouts(before, snapshot(["b", "a", "c"]));
  assert.deepEqual(moved.changes.map((row) => row.asset_id), ["b", "a"]);
  const hidden = snapshot(["a", "b", "c"], {
    items: [entry("a"), entry("c")], skipped: [{ asset_id: "b", reason: "no_access" }],
  });
  assert.equal(compareLoadouts(before, hidden).changes[0]?.title, "不可读条目");
});
