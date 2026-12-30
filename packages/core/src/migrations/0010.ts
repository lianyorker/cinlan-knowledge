import type { Migration } from "../db.js";

/**
 * 迁移 0010 — 假设自动验真认领协议（Hypothesis Verification Lease v3.2）：
 * - `verification_spec`：可直接交由 Agent / 沙盒 Worker 执行的最小验证规约；
 * - `claimed_by` / `claimed_at` / `claim_expires_at`：多 Agent 并发验真租约锁，防止重复实验。
 */
const migration0010: Migration = {
  version: 10,
  name: "hypothesis_verification_claim",
  sql: `
ALTER TABLE hypothesis ADD COLUMN verification_spec TEXT NOT NULL DEFAULT '';
ALTER TABLE hypothesis ADD COLUMN claimed_by TEXT REFERENCES user(id) ON DELETE SET NULL;
ALTER TABLE hypothesis ADD COLUMN claimed_at TEXT;
ALTER TABLE hypothesis ADD COLUMN claim_expires_at TEXT;

CREATE INDEX idx_hypothesis_claim ON hypothesis(team_id, status, claim_expires_at);
`,
};

export default migration0010;
