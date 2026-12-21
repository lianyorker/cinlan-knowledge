import { test } from "node:test";
import assert from "node:assert/strict";
import type { Asset } from "@cinlan/knowledge-sdk";
import { deliveryStatus, ORBIT_INNER, ORBIT_OUTER, orbit, preferredView, spaceQuery, topicMass } from "../src/lib/space.js";

test("少量与无标签内容优先列表，显式视图覆盖默认选择", () => {
  assert.equal(preferredView([{ topic: "", count: 90 }], null), "list");
  assert.equal(preferredView([{ topic: "产品", count: 4 }], null), "list");
  assert.equal(preferredView([{ topic: "产品", count: 5 }], null), "map");
  assert.equal(preferredView([], "timeline"), "timeline");
});

test("筛选与切换视图保留团队和空主题，清除主题时恢复全部", () => {
  const q = new URLSearchParams("team=work&q=中文&topic=&cursor=20");
  const next = new URL(spaceQuery(q, { cursor: undefined, view: "map" }), "https://example.test").searchParams;
  assert.equal(next.get("team"), "work");
  assert.equal(next.get("topic"), "");
  assert.equal(next.get("q"), "中文");
  assert.ok(!next.has("cursor"));
  assert.ok(!spaceQuery(next, { topic: undefined }).includes("topic="));
});

test("区分主动目录、受限降级、固定旧版、未绑定与无权读取", () => {
  const asset = { id: "abc", current_version: 2 } as Asset;
  const entry = { asset_id: "abc", type: "memory" as const, version: 2, title: "文档", mode: "tool" as const, chars: 12, downgraded: false };
  const receipt = { items: [entry], chars: 12, skipped: [] };
  assert.equal(deliveryStatus(receipt, asset).label, "仅目录");
  assert.equal(deliveryStatus({ ...receipt, items: [{ ...entry, downgraded: true }] }, asset).label, "降为目录");
  assert.equal(deliveryStatus({ ...receipt, items: [{ ...entry, version: 1 }] }, asset).tone, "warn");
  assert.equal(deliveryStatus({ ...receipt, items: [] }, asset).label, "未绑定");
  assert.equal(deliveryStatus({ ...receipt, items: [], skipped: [{ asset_id: "abc", reason: "no_access" }] }, asset).detail, "无读取权限");
  assert.equal(deliveryStatus(null, asset).label, "—");
});

test("星图坐标落在正圆轨道上有界且不重叠", () => {
  for (let count = 1; count <= 20; count++) {
    const points = Array.from({ length: count }, (_, i) => orbit(count, i));
    assert.equal(new Set(points.map(({ x, y }) => `${x}:${y}`)).size, count);
    assert.ok(points.every(({ x, y }) => x > 0 && x < 100 && y > 0 && y < 100));
    const inner = count > 10 ? Math.floor(count * 0.4) : 0;
    points.forEach(({ x, y }, i) => {
      const r = Math.hypot(x - 50, y - 50);
      assert.ok(Math.abs(r - (i < inner ? ORBIT_INNER : ORBIT_OUTER)) < 1e-9);
    });
  }
});

test("主题质量权重按知识数量单调拉开层级", () => {
  const small = topicMass(1, 5);
  const medium = topicMass(5, 5);
  assert.ok(small >= 0.18 && small < 0.3, `1 条主题质量应偏轻，实际 ${small}`);
  assert.ok(medium > 0.7 && medium <= 1, `5 条主题质量应明显放大，实际 ${medium}`);
  assert.ok(topicMass(1, 1) < topicMass(6, 6));
  assert.equal(topicMass(59, 59), 1);
});
