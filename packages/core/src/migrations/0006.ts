/**
 * 迁移 0006：
 * - user_key.scopes：细粒度作用域（JSON 数组，子集为 read / write / mcp / admin；NULL 表示兼容全权限旧 key）；
 * - agent.client_version / agent.last_digest：客户端版本与最近配装摘要遥测（可空，零破坏）。
 */
export const version = 6;
export const name = "key_scopes_and_agent_telemetry";

export const sql = `
ALTER TABLE user_key ADD COLUMN scopes TEXT;
ALTER TABLE agent ADD COLUMN client_version TEXT;
ALTER TABLE agent ADD COLUMN last_digest TEXT;
`;

export default { version, name, sql };
