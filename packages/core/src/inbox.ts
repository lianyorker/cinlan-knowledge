import type { Asset, Review } from "@cinlan/knowledge-sdk";
import type { Db } from "./db.js";
import type { Principal } from "./access.js";
import { requireManage } from "./access.js";
import { applyStatus, getAssetDetail, planVisibility, reloadAsset } from "./asset.js";
import { captureGroup } from "./capture.js";
import { sha256Hex } from "./ids.js";
import { withTx } from "./tx.js";
import { setVisibilityThroughGate } from "./review.js";
import { optString, Validator } from "./validate.js";
import { invalid } from "./errors.js";

function snapshot(group: Asset[]): string | null {
  if (group.length < 2) return null;
  return sha256Hex(JSON.stringify(group.map((a) => [a.id, a.status, a.visibility, a.current_version, a.source.session_ids])));
}

export function compareDraft(db: Db, principal: Principal, id: string) {
  const draft = requireManage(db, principal, reloadAsset(db, id));
  if (draft.status !== "draft") throw invalid("asset is not a draft");
  const group = captureGroup(db, draft);
  const choices = group.map((asset) => ({ asset, content: getAssetDetail(db, principal, asset.id).version.content }));
  return { choices, snapshot: snapshot(group) };
}

/**
 * 自动沉淀的草稿采纳（O-7，auto-distill.md §3）：
 * draft（仅 owner 可见、不进检索与配装）→ activate（直通——review 门只管 retire 类动作）
 * + 可选共享申请（visibility 提供 → setVisibilityThroughGate，提升按团队策略可能进审批）。
 * 语义全部复用既有状态机与审批门；本文件只把它们组成一个动作。
 */
export function adoptDraft(
  db: Db,
  principal: Principal,
  body: Record<string, unknown>,
): { asset: Asset; review: Review | null; archived: string[] } {
  return withTx(db, () => decide(db, principal, body));
}

function decide(db: Db, principal: Principal, body: Record<string, unknown>) {
  const v = new Validator();
  const assetId = optString(v, body, "asset_id", 64);
  if (assetId === undefined) v.issue("asset_id is required");
  v.done();
  const asset = reloadAsset(db, assetId!);
  requireManage(db, principal, asset);
  const group = captureGroup(db, asset);
  if (asset.owner_user_id !== principal.user.id || !group.some((a) => a.status === "draft") ||
      (asset.status !== "draft" && asset.status !== "active")) throw invalid("asset is not a draft");
  if ((body["snapshot"] ?? null) !== snapshot(group)) {
    throw invalid("同名记忆有冲突或证据已变化，请重新打开并明确选择要保留的版本。");
  }
  const archived: string[] = [];
  for (const other of group) {
    if (other.id === asset.id) continue;
    requireManage(db, principal, other);
    if (other.visibility !== "private") throw invalid("请先在资产库按审批流程归档已共享的版本。");
    applyStatus(db, other, "archived");
    archived.push(other.id);
  }
  if (asset.status === "active") return { asset, review: null, archived };
  if (asset.visibility !== "private") throw invalid("draft must stay private until adopted");

  // 采纳：草稿转正（activate 恒直通，无需过审）
  const activated = applyStatus(db, asset, "active");

  // 可选：同一动作里申请共享（elevate → 按团队策略开审批；direct → 直接生效）
  const wantsVisibility = body["visibility"] !== undefined && body["visibility"] !== null;
  if (!wantsVisibility) return { asset: activated, review: null, archived };
  const plan = planVisibility(db, principal, activated, body);
  const noteV = new Validator();
  const out = setVisibilityThroughGate(db, principal, activated, plan.plan, plan.elevates, optString(noteV, body, "note", 500) ?? "");
  return { asset: out.result, review: out.review, archived };
}
