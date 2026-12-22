# Changelog

All notable changes to **Cinlan Memory Hub (`cinlan-knowledge`)** are documented in this file.

## [1.0.0] - 2026-12-22

First stable open-source release of **Cinlan Memory Hub (`cinlan-knowledge`)** — a single-process, single-SQLite, permission-governed, self-evolving Memory & Skill Hub for multi-agent workflows and engineering teams.

### Highlights

- **Unified Knowledge & Governance Kernel (`@cinlan/knowledge-core`)**
  - Four versioned asset primitives: `memory` (`core` / `profile` / `atom`), materialized `skill` (`SKILL.md` + up to 600 attached scripts/templates per package), `wiki`, and `codegraph`.
  - Four-tier visibility ACL (`private` → `restricted` User/Role/Agent ACL → `team` → `agent`) with configurable `off` / `share` / `all` review gates, PII secret preflight, and semantic duplicate detection.
  - Least-privilege `Key Scopes` (`read`, `write`, `mcp`, `admin`), atomic zero-downtime `user-key/rotate`, and leak-proof append-only audit logs with CSV (UTF-8 BOM) & JSON export.
- **Hybrid Lexical + Neural Retrieval & Grounded RAG**
  - Dual-path SQLite **FTS5 trigram** + **`sqlite-vec` dense vector** recall with online zero-downtime provider switching (`local` bilingual hash or OpenAI-compatible `1024d+` neural embeddings), dimension auto-negotiation, and 4-way concurrent backfill.
  - Natural-language two-stage reranker (stop-word stripping, entity/CJK segmentation, RRF + continuous cosine similarity + keyword coverage + knowledge-graph `supersedes` demotion).
  - Grounded `asset/ask` / `knowledge_ask` synthesis with `[1][2]` citations and 1-hop knowledge-graph context.
- **External AGI Self-Evolution & Sleep Consolidation (`@cinlan/knowledge-hub`)**
  - Zero-manual working memory scheduler (`auto_loadout`) driven by `layer × decay × 30d usage heat × cross-session corroboration × 90d utility feedback`, with tiered budget compaction and permanent protection for manual/template bindings.
  - Draft self-healing (`evolution/tick`): auto-adopts corroborated private drafts, archives stale unverified drafts, and demotes negatively rated memories.
  - Sleep consolidation (`evolution/consolidate`): automatic topic classification (`auto_tag`), evergreen `core` mental-model distillation (`auto_reflect`), and directed knowledge-graph edge discovery (`supersedes`, `contradicts`, `depends_on`, `derived_from`, `relates_to`).
- **8+ Coding Hosts & Isomorphic Dual-Transport MCP (`@cinlan/knowledge-mcp`, `@cinlan/knowledge-cli`)**
  - 13 byte-for-byte isomorphic MCP tools over local `ck mcp` (`stdio`) and zero-install `POST /mcp` (`Streamable HTTP`).
  - Three-stage zero-prompt active memory loop: `SessionStart` loadout & skill materialization, `ck hook prompt-recall` pre-turn sub-1.5s recall, and `ck hook session-end` transcript extraction.
  - Native adapters for **Claude Code, Windsurf, Codex CLI, Gemini CLI, OpenCode, Hermes, Cinlan Harness, DSH**, plus recursive importers (`ck import --skills`, `ck import --docs`, `ck import --source` with `--share` & `--update`).
- **Bilingual 3D Spiral Nebula Web Console (`@cinlan/knowledge-panel`)**
  - Interactive Three.js 3D co-rotating spiral galaxy topic map, instant **简体中文 / English (`i18n`)** switching, dark/light themes, inbox conflict diffing, live loadout budget simulator, graph conflict merge governance, hot-reloaded LLM / Embedding / Webhook control plane, one-click `VACUUM INTO` hot backups, integrity verification, and SQLite compaction.
