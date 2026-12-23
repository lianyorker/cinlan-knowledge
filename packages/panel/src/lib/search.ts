import type { ActionReq, AssetHit, AssetType, MemoryKind } from "@cinlan/knowledge-sdk";
import { tr } from "./i18n.js";

export const SEARCH_LIMIT = 20;
export const QUERY_LENGTH = 200;

export interface SearchFields {
  query: string;
  type: AssetType | "";
  tags: string;
  scope?: string;
  memoryKind?: MemoryKind | "";
  sinceDays?: "" | "7" | "30";
}

// SDK 允许跨团队查询，面板始终要求当前团队。
export type TeamSearch = ActionReq<"asset/search"> & { team_id: string };

export function prepareSearch(teamId: string, fields: SearchFields): { request: TeamSearch } | { error: string } {
  const query = fields.query.trim();
  if (!teamId.trim()) return { error: tr("请先选择团队。", "Please select a team first.") };
  if (!query) return { error: tr("请输入检索关键词。", "Please enter search keywords.") };
  if (query.length > QUERY_LENGTH) return { error: tr(`关键词不能超过 ${QUERY_LENGTH} 个字符。`, `Query cannot exceed ${QUERY_LENGTH} characters.`) };
  // 服务端只匹配前 8 个不同的词，避免用户误以为后面的条件也生效了。
  if (new Set(query.split(/\s+/)).size > 8) return { error: tr("一次最多检索 8 个不同的关键词。", "At most 8 distinct keywords per search.") };
  const tags = [...new Set(fields.tags.split(/[,，\s]+/).filter(Boolean))];
  if (tags.length > 16) return { error: tr("一次最多筛选 16 个标签。", "At most 16 tags per search.") };
  if (tags.some((tag) => tag.length > 32)) return { error: tr("单个标签不能超过 32 个字符。", "Each tag cannot exceed 32 characters.") };
  const request: TeamSearch = { team_id: teamId, query, limit: SEARCH_LIMIT };
  if (fields.type) request.types = [fields.type];
  if (tags.length) request.tags = tags;
  if (fields.scope && fields.scope.trim()) request.scope = fields.scope.trim();
  if (fields.memoryKind) request.memory_kinds = [fields.memoryKind];
  if (fields.sinceDays) {
    const daysNum = Number(fields.sinceDays);
    if (Number.isFinite(daysNum) && daysNum > 0) {
      request.since = new Date(Date.now() - daysNum * 86_400_000).toISOString();
    }
  }
  return { request };
}

export function teamHits(teamId: string, hits: AssetHit[]): AssetHit[] {
  return hits.filter((hit) => hit.team_id === teamId);
}
