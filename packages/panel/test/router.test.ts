import test from "node:test";
import assert from "node:assert/strict";
import { buildPath, parseRoute } from "../src/lib/router.js";
import { listPath, selected } from "../src/workflow.js";

test("清单详情深链保留团队、中文检索、筛选及分页，关闭只移除条目", () => {
  const filters = new URLSearchParams({ team: "red", visibility: "private", q: "发布 & 核对", cursor: "20" });
  const detail = parseRoute(listPath("assets", filters, { id: "ast_1" }));
  assert.equal(detail.query.get("id"), "ast_1");
  assert.deepEqual(parseRoute(listPath("assets", detail.query, { id: undefined })).query, filters);
  assert.equal(selected("unknown", [{ value: "active" }]), undefined);
  assert.equal(listPath("reviews", new URLSearchParams("kind=share&status=rejected"), { id: "rev_1" }),
    "/panel/reviews?kind=share&status=rejected&id=rev_1");
});

test("根路径进记忆空间，旧资产库入口保留", () => {
  assert.deepEqual(parseRoute("/panel/"), { name: "space", query: new URLSearchParams() });
  assert.deepEqual(parseRoute("/panel"), { name: "space", query: new URLSearchParams() });
  assert.deepEqual(parseRoute("/panel/assets"), { name: "assets", query: new URLSearchParams() });
});

test("顶层页面路由", () => {
  for (const name of ["space", "search", "inbox", "reviews", "agents", "teams", "access", "usage", "audit", "evolution", "guide"] as const) {
    const r = parseRoute(`/panel/${name}`);
    assert.equal(r.name, name);
  }
});

test("详情路由带 id", () => {
  assert.deepEqual(parseRoute("/panel/agents/agt_1"), {
    name: "agent",
    id: "agt_1",
    query: new URLSearchParams(),
  });
  assert.deepEqual(parseRoute("/panel/teams/team_1?tab=members"), {
    name: "team",
    id: "team_1",
    query: new URLSearchParams("tab=members"),
  });
});

test("查询串原样带出，供抽屉使用", () => {
  const r = parseRoute("/panel/assets?id=ast_1&tab=history");
  assert.equal(r.name, "assets");
  assert.equal(r.query.get("id"), "ast_1");
  assert.equal(r.query.get("tab"), "history");
});

test("尾斜杠与重复斜杠归一", () => {
  assert.equal(parseRoute("/panel/assets/").name, "assets");
  assert.equal(parseRoute("/panel//agents//agt_1").name, "agent");
});

test("未知路径进 notFound", () => {
  assert.equal(parseRoute("/panel/nope").name, "notFound");
  assert.equal(parseRoute("/panel/agents/agt_1/extra").name, "notFound");
  assert.equal(parseRoute("/panel/login").name, "login");
});

test("buildPath 与解析互逆", () => {
  const search = parseRoute(buildPath({ name: "search", query: { team: "red", q: "周报 & 时间" } }));
  assert.equal(search.name, "search");
  assert.equal(search.query.get("team"), "red");
  assert.equal(search.query.get("q"), "周报 & 时间");
  assert.equal(buildPath({ name: "assets" }), "/panel/assets");
  assert.equal(buildPath({ name: "agent", id: "agt_1" }), "/panel/agents/agt_1");
  assert.equal(buildPath({ name: "team", id: "team_1" }), "/panel/teams/team_1");
  assert.equal(buildPath({ name: "assets", query: { id: "ast_1" } }), "/panel/assets?id=ast_1");
});
