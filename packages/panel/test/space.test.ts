import { test } from "node:test";
import assert from "node:assert/strict";
import type { Asset } from "@cinlan/knowledge-sdk";
import { deliveryStatus, ORBIT_INNER, ORBIT_OUTER, orbit, preferredView, spaceQuery, topicMass } from "../src/lib/space.js";
import { computeConstellationLayout, computeStarHeat, mobiusPoint } from "../src/lib/nebula.js";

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

test("莫比乌斯环满足单侧半扭转拓扑闭合，且星座解算器在窄屏与宽屏下均零重叠", () => {
  const start = mobiusPoint(0, 1, 1, 0.3);
  const halfTurn = mobiusPoint(Math.PI * 2, -1, 1, 0.3);
  const fullLoop = mobiusPoint(Math.PI * 4, 1, 1, 0.3);
  assert.ok(Math.hypot(start.x - halfTurn.x, start.y - halfTurn.y, start.z - halfTurn.z) < 1e-9);
  assert.ok(Math.hypot(start.x - fullLoop.x, start.y - fullLoop.y, start.z - fullLoop.z) < 1e-9);

  const topics = [
    ["发布运维", 6], ["工程架构", 6], ["团队协作", 5], ["个人偏好", 5], ["", 2],
  ].map(([topic, count], colorIndex) => ({
    topic: String(topic),
    count: Number(count),
    colorIndex,
    stars: Array.from({ length: Number(count) }, (_, i) => ({ id: `${colorIndex}-${i}`, title: `星点 ${i}`, type: i === 0 ? "wiki" : "memory" })),
  }));

  for (const [width, height] of [[292, 380], [360, 380], [720, 440], [1200, 500]] as const) {
    const layout = computeConstellationLayout({ width, height, topics, grouped: false, compact: false });
    assert.equal(layout.stars.length, 24);
    for (const s of layout.stars) {
      assert.ok(s.x > 0 && s.x < width && s.y > 0 && s.y < height, `越界 (${s.x},${s.y}) in ${width}x${height}`);
      for (const t of layout.topics) {
        const hitPill = Math.abs(s.x - t.x) < t.halfW && Math.abs(s.y - t.y) < t.halfH;
        assert.equal(hitPill, false, `星点 ${s.id} 被主题胶囊 ${t.topic} 遮挡 in ${width}x${height}`);
      }
    }
    for (let i = 0; i < layout.stars.length; i++) {
      for (let j = i + 1; j < layout.stars.length; j++) {
        const d = Math.hypot(layout.stars[i]!.x - layout.stars[j]!.x, layout.stars[i]!.y - layout.stars[j]!.y);
        assert.ok(d >= 18, `星点过近 ${d.toFixed(1)}px in ${width}x${height}`);
      }
    }
  }
});

test("跨主题多标签生成神经突触连线，且显著度随层级与使用热度单调上升", () => {
  const layout = computeConstellationLayout({
    width: 820,
    height: 440,
    grouped: false,
    compact: false,
    topics: [
      { topic: "deploy", count: 2, colorIndex: 0, stars: [
        { id: "a1", title: "发版SOP", type: "memory", tier: "direct", heat: 0.95, tags: ["deploy", "ops", "release"] },
        { id: "a2", title: "打包脚本", type: "memory", tier: "pool", heat: 0.4, tags: ["deploy"] },
      ] },
      { topic: "ops", count: 1, colorIndex: 1, stars: [
        { id: "b1", title: "165巡检", type: "memory", tier: "catalog", heat: 0.7, tags: ["ops", "release"] },
      ] },
    ],
  });
  assert.ok(layout.synapses.some((s) => s.kind === "topic-bridge" && s.fromStarId === "a1" && s.toTopic === "ops"));
  assert.ok(layout.synapses.some((s) => s.kind === "star-bridge" && s.tag === "release"));
  const cold = computeStarHeat({ layer: "atom", tier: "pool", usageCount: 0, updatedAt: "2025-01-01T00:00:00Z", nowMs: Date.parse("2026-12-21T00:00:00Z") });
  const hot = computeStarHeat({ layer: "core", tier: "direct", usageCount: 12, proofCount: 4, updatedAt: "2026-12-21T00:00:00Z", nowMs: Date.parse("2026-12-21T00:00:00Z") });
  assert.ok(hot > cold + 0.5, `hot=${hot} should clearly exceed cold=${cold}`);
});
