import test from "node:test";
import assert from "node:assert/strict";
import type { AssetHit } from "@cinlan/knowledge-sdk";
import { prepareSearch, teamHits, type SearchFields } from "../src/lib/search.js";

const fields: SearchFields = { query: "  周报  ", type: "", tags: "" };

test("检索始终指定当前团队，不带空筛选或 Agent 身份", () => {
  assert.deepEqual(prepareSearch("team-a", fields), { request: { query: "周报", team_id: "team-a", limit: 20 } });
  assert.ok("error" in prepareSearch(" ", fields));
  assert.ok("error" in prepareSearch("team-a", { ...fields, query: "  " }));
});

test("类型和多个标签交给服务端筛选，中文逗号、空白和重复标签均可处理", () => {
  assert.deepEqual(prepareSearch("team-b", { ...fields, type: "memory", tags: " 周会，排期, 周会  运营 " }), {
    request: { team_id: "team-b", query: "周报", types: ["memory"], tags: ["周会", "排期", "运营"], limit: 20 },
  });
});

test("提示超长查询、被截断的词和超限标签", () => {
  const check = (patch: Partial<SearchFields>) => prepareSearch("team-a", { ...fields, ...patch });
  assert.ok("request" in check({ query: "a".repeat(200), tags: "中".repeat(32) }));
  assert.ok("error" in check({ query: "a".repeat(201) }));
  assert.ok("request" in check({ query: "1 2 3 4 5 6 7 8 8" }));
  assert.ok("error" in check({ query: "1 2 3 4 5 6 7 8 9" }));
  assert.ok("error" in check({ tags: "中".repeat(33) }));
  assert.ok("error" in check({ tags: Array.from({ length: 17 }, (_, i) => String(i)).join(",") }));
});

test("仅统计当前团队命中，保留后端次序、片段、版本和原始分值", () => {
  const first: AssetHit = {
    asset_id: "id-a", team_id: "team-a", type: "memory", title: "会议", summary: "", snippet: "改至周四",
    score: 3, version: 2, visibility: "team", owner: { id: "u", name: "owner" }, deprecated: false, updated_at: "",
  };
  const other = { ...first, asset_id: "id-b", team_id: "team-b" };
  const last = { ...first, asset_id: "id-c", score: 0.5, deprecated: true };
  assert.deepEqual(teamHits("team-a", [first, other, last]), [first, last]);
  assert.deepEqual(teamHits("team-b", [first, last]), []);
});
