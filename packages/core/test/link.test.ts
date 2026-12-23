import { test } from "node:test";
import assert from "node:assert/strict";
import {
  closeDatabase,
  createAsset,
  createAssetLink,
  createTeam,
  createUser,
  deleteAssetLink,
  ensureVec0,
  getVecDims,
  listAssetLinks,
  openDatabase,
  planVisibility,
  putEmbeddings,
  rebuildVec0,
  searchAssets,
  setVisibilityThroughGate,
  addMember,
  upsertAutoLink,
  vecAvailable,
} from "../src/index.js";

test("asset_link graph: CRUD, same-team rule, and strict visibility isolation", () => {
  const db = openDatabase({ file: ":memory:" });
  try {
    const alice = createUser(db, { name: "alice", display_name: "Alice", is_system_admin: true });
    const bob = createUser(db, { name: "bob", display_name: "Bob" });
    const team = createTeam(db, alice, { name: "gteam", title: "Graph Team", allow_self_approve: true });
    addMember(db, alice, team, alice, "admin");
    addMember(db, alice, team, bob, "member");

    const pa = { user: { id: alice.id } };
    const pb = { user: { id: bob.id } };

    const a1 = createAsset(db, pa, team.id, { type: "memory", title: "公共部署规矩", content: "先备份再切链", layer: "core" }).asset;
    const a2 = createAsset(db, pa, team.id, { type: "memory", title: "公共回滚步骤", content: "回切 symlink", layer: "atom" }).asset;
    const aPriv = createAsset(db, pa, team.id, { type: "memory", title: "Alice 私人笔记", content: "仅自己可见", layer: "atom" }).asset;

    const p1 = planVisibility(db, pa, a1, { visibility: "team" });
    setVisibilityThroughGate(db, pa, a1, p1.plan, p1.elevates);
    const p2 = planVisibility(db, pa, a2, { visibility: "team" });
    setVisibilityThroughGate(db, pa, a2, p2.plan, p2.elevates);

    // 建边：a1 -> a2 (derived_from) 与 a1 -> aPriv (relates_to)
    const r1 = createAssetLink(db, pa, { from_asset_id: a1.id, to_asset_id: a2.id, relation: "derived_from", note: "test" });
    assert.equal(r1.created, true);
    assert.equal(r1.link.from_title, "公共部署规矩");
    assert.equal(r1.link.to_title, "公共回滚步骤");

    // 重复建同边应幂等更新
    const r1Again = createAssetLink(db, pa, { from_asset_id: a1.id, to_asset_id: a2.id, relation: "derived_from", weight: 0.8 });
    assert.equal(r1Again.created, false);
    assert.equal(r1Again.link.weight, 0.8);

    // 私有边：Alice 看得见，Bob 绝不能看到
    createAssetLink(db, pa, { from_asset_id: a1.id, to_asset_id: aPriv.id, relation: "relates_to" });

    const aliceLinks = listAssetLinks(db, pa, { team_id: team.id }).links;
    assert.equal(aliceLinks.length, 2);

    const bobLinks = listAssetLinks(db, pb, { team_id: team.id }).links;
    assert.equal(bobLinks.length, 1);
    assert.equal(bobLinks[0]!.to_asset_id, a2.id);

    // 自环应报错
    assert.throws(() => createAssetLink(db, pa, { from_asset_id: a1.id, to_asset_id: a1.id, relation: "relates_to" }));

    // 自动建边不覆盖已有手工边，新增自动边可查到
    const autoCreated = upsertAutoLink(db, {
      teamId: team.id,
      fromAssetId: a2.id,
      toAssetId: a1.id,
      relation: "depends_on",
      weight: 0.9,
      createdBy: alice.id,
    });
    assert.equal(autoCreated, true);

    // 删除边
    const del = deleteAssetLink(db, pa, { link_id: r1.link.id });
    assert.equal(del.deleted, true);
    assert.equal(listAssetLinks(db, pb, { asset_id: a1.id }).links.length, 1);
  } finally {
    closeDatabase(db);
  }
});

test("vec0 rebuildVec0 switches dimensions cleanly and searchAssets deduplicates multi-chunk hits", () => {
  const db = openDatabase({ file: ":memory:" });
  try {
    if (!vecAvailable(db)) return;
    assert.equal(getVecDims(db), null);
    ensureVec0(db, 4);
    assert.equal(getVecDims(db), 4);

    const sa = createUser(db, { name: "sa", display_name: "SA", is_system_admin: true });
    const team = createTeam(db, sa, { name: "vteam", title: "Vec Team" });
    addMember(db, sa, team, sa, "admin");
    const p = { user: { id: sa.id } };

    const a1 = createAsset(db, p, team.id, { type: "memory", title: "长文档 Alpha", content: "多段正文" }).asset;
    const a2 = createAsset(db, p, team.id, { type: "memory", title: "短文档 Beta", content: "对比正文" }).asset;

    // 切维 4 -> 8，重建 vec0 并写入多分块向量
    assert.equal(rebuildVec0(db, 8), true);
    assert.equal(getVecDims(db), 8);

    putEmbeddings(db, {
      asset_id: a1.id,
      version: 1,
      model: "test-8d",
      vectors: [
        [1, 0, 0, 0, 0, 0, 0, 0],
        [0.98, 0.1, 0, 0, 0, 0, 0, 0],
        [0.95, 0.2, 0, 0, 0, 0, 0, 0],
      ],
    });
    putEmbeddings(db, {
      asset_id: a2.id,
      version: 1,
      model: "test-8d",
      vectors: [[0.5, 0.5, 0, 0, 0, 0, 0, 0]],
    });

    // 搜索 limit=2 应返回两条不同资产，不能被 a1 的 3 个分块占满
    const res = searchAssets(db, p, {
      team_id: team.id,
      query: "不存在的词",
      query_embedding: [1, 0, 0, 0, 0, 0, 0, 0],
      limit: 2,
    });
    assert.equal(res.hits.length, 2);
    assert.equal(res.hits[0]!.asset_id, a1.id);
    assert.equal(res.hits[1]!.asset_id, a2.id);
  } finally {
    closeDatabase(db);
  }
});
