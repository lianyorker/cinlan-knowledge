import type { ActionReq, AssetHit, AssetType } from "@cinlan/knowledge-sdk";

export const SEARCH_LIMIT = 20;
export const QUERY_LENGTH = 200;

export interface SearchFields {
  query: string;
  type: AssetType | "";
  tags: string;
}

// SDK 允许跨团队查询，面板始终要求当前团队。
export type TeamSearch = ActionReq<"asset/search"> & { team_id: string };

export function prepareSearch(teamId: string, fields: SearchFields): { request: TeamSearch } | { error: string } {
  const query = fields.query.trim();
  if (!teamId.trim()) return { error: "请先选择团队。" };
  if (!query) return { error: "请输入检索关键词。" };
  if (query.length > QUERY_LENGTH) return { error: `关键词不能超过 ${QUERY_LENGTH} 个字符。` };
  // 服务端只匹配前 8 个不同的词，避免用户误以为后面的条件也生效了。
  if (new Set(query.split(/\s+/)).size > 8) return { error: "一次最多检索 8 个不同的关键词。" };
  const tags = [...new Set(fields.tags.split(/[,，\s]+/).filter(Boolean))];
  if (tags.length > 16) return { error: "一次最多筛选 16 个标签。" };
  if (tags.some((tag) => tag.length > 32)) return { error: "单个标签不能超过 32 个字符。" };
  const request: TeamSearch = { team_id: teamId, query, limit: SEARCH_LIMIT };
  if (fields.type) request.types = [fields.type];
  if (tags.length) request.tags = tags;
  return { request };
}

export function teamHits(teamId: string, hits: AssetHit[]): AssetHit[] {
  return hits.filter((hit) => hit.team_id === teamId);
}
