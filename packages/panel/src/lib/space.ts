import type { Asset, ResolveResult } from "@cinlan/knowledge-sdk";
import { formatTime, skipReasonLabel } from "./format.js";
import { tr } from "./i18n.js";

export type SpaceView = "map" | "list" | "timeline";
export type Topic = { topic: string; count: number };
export { ASSET_TYPES as TYPES, VISIBILITIES } from "./format.js";
export const MAX_STARS = 80;
export const PAGE_SIZE = 20;
export const ORBIT_OUTER = 41.4;
export const ORBIT_INNER = 29.9;

export function preferredView(topics: Topic[], choice: string | null): SpaceView {
  if (choice === "map" || choice === "timeline" || choice === "list") return choice;
  return topics.some((t) => t.topic) && total(topics) >= 5 ? "map" : "list";
}

export function total(topics: Topic[]) {
  return topics.reduce((n, t) => n + t.count, 0);
}

export function topicName(tag: string) { return tag || tr("未分类", "Untagged"); }
export function primaryTopic(asset: Asset) { return asset.tags[0] ?? ""; }

export function groupDays(items: Asset[]) {
  const days = new Map<string, Asset[]>();
  for (const asset of items) {
    const date = formatTime(asset.updated_at).slice(0, 10);
    if (!days.has(date)) days.set(date, []);
    days.get(date)!.push(asset);
  }
  return [...days];
}

export type Receipt = Pick<ResolveResult, "items" | "skipped" | "chars">;
export function deliveryStatus(result: Receipt | null, asset: Asset) {
  if (!result) return { label: "—", tone: "muted", detail: tr("尚未解析", "Not resolved yet") };
  const skip = result.skipped.find((s) => s.asset_id === asset.id);
  if (skip) return { label: tr("跳过", "Skipped"), tone: "warn", detail: skipReasonLabel(skip.reason) };
  const hit = result.items.find((i) => i.asset_id === asset.id);
  if (!hit) return { label: tr("未绑定", "Unbound"), tone: "muted", detail: tr("未加入固定配装，可按权限检索。", "Not in pinned loadout; searchable on demand.") };
  const catalog = hit.downgraded || hit.mode === "tool";
  const label = hit.downgraded
    ? tr("降为目录", "Downgraded")
    : catalog
      ? tr("仅目录", "Catalog")
      : hit.type === "skill"
        ? tr("技能摘要", "Skill Summary")
        : tr("全文", "Full Text");
  const difference = hit.version !== asset.current_version;
  const version = difference
    ? tr(`配装 v${hit.version}，最新 v${asset.current_version}`, `Pinned v${hit.version}, latest v${asset.current_version}`)
    : `v${hit.version}`;
  return { label: difference ? `${label} v${hit.version}` : label, tone: difference ? "warn" : catalog ? "catalog" : "direct",
    detail: `${version} · ${label} · ${hit.chars} ${tr("字符", "chars")}` };
}

export function spaceQuery(query: URLSearchParams, changes: Record<string, string | undefined>) {
  const next = new URLSearchParams(query);
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) next.delete(key);
    else next.set(key, value); // topic= 代表无标签，不能和全部主题混为一谈。
  }
  const text = next.toString();
  return "/panel/space" + (text ? "?" + text : "");
}

/** 每个标签一个独立星团，在正方形舞台内按正圆轨道排布。每页最多显示 80 个可交互点。 */
export function orbit(count: number, index: number) {
  // 小星团只用外圈，避免小尺寸舞台上主题按钮挡住内圈节点。
  const inner = count > 10 ? Math.floor(count * 0.4) : 0;
  const inside = index < inner;
  const n = inside ? inner : count - inner;
  const angle = ((inside ? index : index - inner) + (inside ? 0.5 : 0)) * 2 * Math.PI / n - Math.PI / 2;
  const radius = inside ? ORBIT_INNER : ORBIT_OUTER;
  return { x: 50 + radius * Math.cos(angle), y: 50 + radius * Math.sin(angle) };
}

/** 按主题知识数与当前星图最大主题数计算视觉质量权重 [0.18, 1]，驱动光晕与轨道层级。 */
export function topicMass(size: number, maxSize: number): number {
  const abs = Math.min(1, Math.sqrt(Math.max(0, size - 1)) / Math.sqrt(11));
  const rel = maxSize > 1 ? Math.max(0, size - 1) / (maxSize - 1) : 0;
  return Number((0.18 + 0.82 * (0.5 * abs + 0.5 * rel)).toFixed(3));
}
