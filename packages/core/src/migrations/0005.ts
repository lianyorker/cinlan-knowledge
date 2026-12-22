/**
 * 迁移 0005：补齐高频查询复合索引（audit / acl / agent_asset / usage_daily / asset）。
 * 纯 DDL 索引创建，零数据改动、幂等可重放，消除审计/权限/用量表全表扫描。
 */
export const version = 5;
export const name = "perf_indexes";

export const sql = `
CREATE INDEX IF NOT EXISTS audit_action_id ON audit(action, id DESC);
CREATE INDEX IF NOT EXISTS audit_target ON audit(target_type, target_id, id DESC);
CREATE INDEX IF NOT EXISTS audit_at ON audit(at);
CREATE INDEX IF NOT EXISTS acl_subject ON acl(subject_type, subject_id, asset_id);
CREATE INDEX IF NOT EXISTS agent_asset_asset ON agent_asset(asset_id, agent_id);
CREATE INDEX IF NOT EXISTS usage_daily_asset_day ON usage_daily(asset_id, day);
CREATE INDEX IF NOT EXISTS asset_team_status_updated ON asset(team_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS asset_expires ON asset(expires_at) WHERE expires_at IS NOT NULL;
`;

export default { version, name, sql };
