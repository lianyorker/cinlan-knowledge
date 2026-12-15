import assert from "node:assert/strict";
import test from "node:test";
import { auditWindow, shortId } from "../src/lib/audit.js";

test("审计按本地时间查询，包含截止分钟内的所有记录", () => {
  assert.deepEqual(auditWindow("2026-12-14T08:00", "2026-12-14T08:00"), {
    since: new Date(2026, 11, 14, 8).toISOString(),
    until: new Date(2026, 11, 14, 8, 0, 59, 999).toISOString(),
  });
  assert.equal(auditWindow("2026-12-14T08:01", "2026-12-14T08:00"), null);
  assert.equal(auditWindow("bad", ""), null);
  assert.deepEqual(auditWindow("", ""), { since: undefined, until: undefined });
});

test("列表标识保留开头和结尾，短标识不缩略", () => {
  assert.equal(shortId("ast_123"), "ast_123");
  assert.equal(shortId("ast_19db441c5e40eeabc123"), "ast_1…abc123");
});
