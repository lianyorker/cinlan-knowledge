import test from "node:test";
import assert from "node:assert/strict";
import { canSeeAudit, canSeeUsage, findMembership, menuFor, roleLabel } from "../src/lib/roles.js";
import type { Verification } from "@cinlan/knowledge-sdk";
import { mayDecide, shareLabel } from "../src/workflow.js";

const member: Verification = {
  user: {
    id: "usr_1",
    name: "lin",
    display_name: "Lin",
    is_system_admin: false,
    status: "active",
    created_at: "2026-11-12T00:00:00.000Z",
  },
  is_system_admin: false,
  teams: [
    { team_id: "t1", team: "core", role: "member" },
    { team_id: "t2", team: "ops", role: "admin" },
  ],
  server_version: "1.0.0",
};

const admin: Verification = { ...member, is_system_admin: true, teams: [] };

test("审批以申请所属团队为准，系统管理员不继承团队审批权，自批需策略允许", () => {
  assert.ok(mayDecide(member, "t2", "usr_2"));
  assert.ok(!mayDecide(member, "t1", "usr_2"));
  assert.ok(!mayDecide(admin, "t1", "usr_2"));
  assert.ok(!mayDecide(member, "t2", "usr_1", false));
  assert.ok(mayDecide(member, "t2", "usr_1", true));
});

test("区分无记录、免审共享、未提交、待审、退回和通过", () => {
  const asset = { owner_user_id: "me", visibility: "private" } as const;
  assert.equal(shareLabel(asset, null, "me"), "未提交");
  assert.equal(shareLabel(asset, undefined, "me"), "无可见记录");
  assert.equal(shareLabel({ ...asset, visibility: "team" }, null, "me"), "无可见记录");
  assert.equal(shareLabel(asset, "pending", "me"), "待审核");
  assert.equal(shareLabel(asset, "rejected", "me"), "被退回");
  assert.equal(shareLabel(asset, "approved", "me"), "已通过");
});

test("菜单：普通成员看不到用量与审计", () => {
  const plain: Verification = { ...member, teams: [{ team_id: "t1", team: "core", role: "member" }] };
  const names = menuFor(plain).map((i) => i.path);
  assert.deepEqual(names.slice(0, 5), ["/space", "/brain", "/inbox", "/search", "/agents"]);
  assert.deepEqual(names.slice(5), ["/assets", "/reviews", "/teams", "/access"]);
  assert.ok(!names.includes("/usage"));
  assert.ok(!names.includes("/audit"));
});

test("菜单：任一团队管理员能看到用量与审计，SA 永远能看到（含自进化与模型）", () => {
  assert.ok(menuFor(member).map((i) => i.path).includes("/usage"));
  assert.ok(!menuFor(member).map((i) => i.path).includes("/evolution"));
  for (const path of ["/usage", "/audit"] as const) {
    assert.ok(menuFor(member, "ops").some((item) => item.path === path));
    assert.ok(!menuFor(member, "core").some((item) => item.path === path));
    assert.ok(menuFor(admin, null).some((item) => item.path === path));
  }
  assert.ok(menuFor(admin, null).some((item) => item.path === "/evolution"));
  assert.ok(canSeeUsage(member, "ops"));
  assert.ok(!canSeeUsage(member, "core"));
  assert.ok(!canSeeAudit(member, "core"));
  assert.ok(canSeeUsage(admin, "whatever"));
  assert.ok(canSeeAudit(admin, null));
});

test("团队角色查询只认成员表", () => {
  assert.equal(roleLabel(findMembership(member, "ops")?.role), "团队管理员");
  assert.equal(roleLabel(findMembership(member, "core")?.role), "成员");
  assert.equal(findMembership(member, "nope"), null);
  assert.equal(findMembership(admin, "nope"), null);
});
