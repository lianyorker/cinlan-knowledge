# Cinlan Memory Hub (cinlan-knowledge)

<p>
  <a href="https://github.com/lianyorker/cinlan-knowledge/releases/tag/v1.0.0"><img src="https://img.shields.io/badge/Release-v1.0.0-2563EB?style=flat-square" alt="Release v1.0.0" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-Apache--2.0-0D9488?style=flat-square" alt="Apache-2.0 License" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/Node.js-%E2%89%A524-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 24" /></a>
  <a href="#system-architecture"><img src="https://img.shields.io/badge/Storage-SQLite%20%2B%20FTS5%20%2B%20sqlite--vec-003B57?style=flat-square&logo=sqlite&logoColor=white" alt="SQLite + FTS5 + sqlite-vec" /></a>
  <a href="#13-isomorphic-mcp-tools"><img src="https://img.shields.io/badge/MCP-stdio%20%26%20Streamable%20HTTP-6E56CF?style=flat-square" alt="Dual-Transport MCP" /></a>
  <a href="#supported-host-matrix"><img src="https://img.shields.io/badge/Hosts-8%2B%20Ready-0EA5E9?style=flat-square" alt="8+ Coding Hosts" /></a>
</p>

[简体中文](./README.md) | **English** · [GitHub Repository](https://github.com/lianyorker/cinlan-knowledge)

A **self-evolving, permission-governed Memory & Skill Hub** built for multi-agent workflows and engineering teams.

Running inside **a single Node.js process, one port (`8424` by default), and one SQLite database file**, Cinlan Memory Hub turns scattered session takeaways, coding standards, reusable skills (`SKILL.md`), operational wikis, and codebase graphs into **governed, self-organizing, real-time knowledge assets** delivered across every coding agent your team uses.

---

## Key Capabilities

- **4 Knowledge Primitives + 4-Tier Visibility Governance**
  Unifies `memory` (`core / profile / atom` layers), materialized `skill` packages, structured `wiki` runbooks, and `codegraph` maps under one versioned model. Every newly captured asset starts `private` (visible only to its creator) and is promoted explicitly to `restricted` (fine-grained User / Role / Agent ACL), `team` (team-wide shared), or `agent` (pinned loadout), guarded by configurable `off / share / all` review gates, PII secret detection, and similarity conflict preflight.
- **Hybrid Lexical + Neural Retrieval, Two-Stage NL Reranking & Citation RAG**
  Combines **SQLite FTS5 trigram / short-token matching** with **`sqlite-vec` dense vector recall** (supporting live zero-downtime switching between zero-dependency local bilingual hashing and OpenAI-compatible `1024d+` neural embeddings, automatic dimension negotiation, and 4-way concurrent backfill). Long natural-language queries undergo stop-word stripping, core entity/CJK extraction, and two-stage reranking (RRF + continuous cosine similarity + keyword coverage + knowledge-graph `supersedes` demotion). Built-in `asset/ask` synthesizes grounded answers with `[1][2]` source citations and 1-hop knowledge-graph context.
- **External AGI Self-Evolution & Cognitive Sleep Consolidation**
  - **Zero-Manual Auto-Loadout**: Dynamically ranks active working memory via `layer weight × time-decay curve × 30d open/inject heat × cross-session corroboration × 90d utility feedback`, populating direct-injection and catalog slots while keeping manual pins and team templates protected. Includes **tiered budget compaction** that summarizes overflow items into compact directives instead of dropping them.
  - **Draft Self-Healing & Metabolism**: Drafts corroborated across multiple sessions auto-adopt after maturity (remaining `private`), uncorroborated stale drafts auto-archive, and items flagged `outdated` or `wrong` automatically sink in salience.
  - **Sleep Consolidation (Auto-Tag & Auto-Reflect)**: Periodically or on demand classifies untagged atoms into existing topic clusters, distills fragmented notes into evergreen `core` mental models, and discovers directed semantic graph edges (`supersedes`, `contradicts`, `depends_on`, `derived_from`, `relates_to`).
- **Three-Stage Zero-Prompt Active Memory Loop**
  1. **Session Start (`SessionStart` / MCP `instructions`)**: Delivers core directives in full, a high-salience catalog map, and materialized local `SKILL.md` directories;
  2. **Pre-Turn Auto-Recall (`ck hook prompt-recall`)**: Executes sub-1.5s hybrid recall before each user message hits the model (skipping trivial greetings and failing open on network hiccups), silently injecting relevant historical solutions as `<cinlan-recall>` without manual "search memory first" prompting;
  3. **Session End (`ck hook session-end`)**: Automatically distills root causes, configuration decisions, and engineering guardrails from session transcripts into personal inbox drafts.
- **One Client, 8+ Mainstream Coding Hosts Out of the Box**
  Ships byte-for-byte isomorphic dual-transport MCP (`ck mcp` over local stdio and `POST /mcp` over Streamable HTTP share identical behavior, ACL enforcement, and audit trails), with native adapters for **Claude Code, Windsurf, Codex, Gemini CLI, OpenCode, Hermes, Cinlan Harness, DSH**, and any standard MCP client.
- **Single-Node Autonomous Operations & Bilingual 3D Spiral Nebula Console**
  Built-in Web Console (`/panel/`, with instant **English / 简体中文** `i18n` switching and dark/light themes): interactive 3D co-rotating spiral galaxy topic map, inbox conflict diffing, live loadout budget simulator, one-click superseded/contradicting memory merge governance, hot-reloaded LLM / Embedding / Webhook settings (secrets isolated in `0600` server files and never echoed back), fine-grained `Key Scopes` with atomic zero-downtime key rotation, leak-proof append-only audit logs (CSV UTF-8 BOM & JSON export), one-click `VACUUM INTO` hot backups, full-DB hash/FTS integrity checks, and SQLite space compaction.

---

## System Architecture

```text
       Governance & Collaboration Plane                Multi-Host Runtime Plane (Local Dev / Remote)
  Web Console (/panel/ 3D Nebula & Admin) ─┐        ┌─ Host ── stdio MCP ───────────▶ ck mcp   ─┐
  ck import (--docs / --source) ───────────┤        ├─ Host ── Start/Prompt/End ────▶ ck hook  ─┤
  ck rpc / Async Webhook Subscriptions ────┤        ├─ Host ── Zero-Install HTTP (/mcp) ────────┤
                                           ▼        ▼                                           │
                   ┌────────────────────────────────────────────────────────────────────────────┴┐
                   │ hub   POST /api/v1/<domain>/<action>  │  POST /mcp  │  /panel/  │  /dl/     │
                   │       Bearer Key Auth · Fine-Grained Key Scopes · Rate Limit · Gzip/Brotli  │
                   ├─────────────────────────────────────────────────────────────────────────────┤
                   │ cognitive & evolution                                                       │
                   │       Hybrid Embeddings · Auto-Tag · Auto-Reflect · Graph · RAG · Webhooks  │
                   ├─────────────────────────────────────────────────────────────────────────────┤
                   │ core  meta │ asset │ access │ loadout │ review │ link │ similarity │ pii    │
                   │       search (FTS5 + vec0 + 2-Stage Rerank) │ feedback │ evolution │ audit  │
                   ├─────────────────────────────────────────────────────────────────────────────┤
                   │ Single SQLite File (WAL · Versioned Relational Tables · FTS5 · sqlite-vec)  │
                   └─────────────────────────────────────────────────────────────────────────────┘
```

---

## Quick Start

### 1. Server Deployment & Bootstrap (Admin)

Prerequisites: **Node.js ≥ 24** and **pnpm 10.33.0**.

```bash
# 1. Install dependencies and build all packages (including Web Console & ck client tarball)
pnpm install
pnpm pack:ck

# 2. Create knowledge.config.json
cat > knowledge.config.json << 'EOF'
{
  "dataDir": "./data",
  "listen": { "host": "127.0.0.1", "port": 8424, "allowedOrigins": [] },
  "limits": { "maxBodyBytes": 26214400, "maxContentBytes": 262144, "maxFileBytes": 5242880 },
  "log": { "level": "info" },
  "embedding": { "dims": 256, "provider": "local" },
  "backup": { "every": "24h", "keep": 14 },
  "evolution": {
    "every": "6h",
    "adopt_after_hours": 24,
    "archive_after_days": 14,
    "auto_loadout": true,
    "auto_budget_chars": 12000,
    "auto_inject_max": 6,
    "auto_catalog_max": 25
  }
}
EOF

# 3. Bootstrap the initial System Admin (run once; plaintext key is shown once—save it securely)
node packages/hub/dist/bin.js bootstrap --config ./knowledge.config.json --name admin --display-name "Admin"

# 4. Publish the client tarball for one-command team installation
mkdir -p ./data/dl && cp ./dist/ck.tgz ./data/dl/ck.tgz

# 5. Start the Hub server
node packages/hub/dist/bin.js serve --config ./knowledge.config.json
```

Open `http://127.0.0.1:8424/panel/` in your browser to sign in:
- Under **Teams**, create your team workspace and invite members;
- Under **Evolution & Models**, hot-configure an OpenAI-compatible LLM, neural embedding model (e.g., `baai/bge-m3` `1024d`), and event Webhooks without restarting the server.

---

### 2. 3-Minute Team Member Onboarding (Client)

Once a developer receives a personal key (or issues one under **Access Control**), run:

```bash
# 1. Install the ck CLI globally straight from your team Hub
npm install -g https://<your-hub-domain>/dl/ck.tgz

# 2. Authenticate (paste your personal key; stored at 0600 under ~/.cinlan-knowledge/)
ck login --hub https://<your-hub-domain>

# 3. Preview and write host configuration (omit --write first for a dry-run preview)
ck setup --host claude-code --agent <team-slug>/my-agent --write

# 4. End-to-end health check (connectivity, version parity, hooks, skill directory & loadout)
ck doctor --host claude-code
```

> Restricted environments without local Node.js / `ck` can connect directly via **A0 Zero-Install HTTP MCP** (`/mcp`) — copy ready-to-paste client snippets from `/panel/guide`.

---

### 3. Enable Zero-Prompt Auto-Recall & Session Extraction (Recommended)

In hosts supporting lifecycle hooks (such as Claude Code `~/.claude/settings.json`), register `UserPromptSubmit` and `SessionEnd` so historical solutions are recalled automatically before every prompt and fresh takeaways are captured when a session closes:

```json
{
  "hooks": {
    "UserPromptSubmit": [
      {
        "matcher": "",
        "hooks": [
          {
            "type": "command",
            "command": "ck hook prompt-recall --host claude-code --agent <team-slug>/my-agent",
            "timeout": 5
          }
        ]
      }
    ],
    "SessionEnd": [
      {
        "matcher": "",
        "hooks": [
          {
            "type": "command",
            "command": "ck hook session-end --host claude-code --agent <team-slug>/my-agent",
            "timeout": 15
          }
        ]
      }
    ]
  }
}
```

---

## Supported Host Matrix

| Host ID (`--host`) | Client Name | Integration Transport | Startup Loadout & Skill Materialization |
| --- | --- | --- | --- |
| `claude-code` | Claude Code | `stdio` / `http` MCP + `SessionStart` / `UserPromptSubmit` / `SessionEnd` hooks | Auto-materialized to `~/.claude/skills` |
| `windsurf` | Windsurf (Cascade) | `stdio` / `http` MCP | Auto-materialized to `~/.codeium/windsurf/skills` |
| `codex` | Codex CLI | `stdio` / `http` MCP + `hooks.json` trust signature registration | Auto-materialized to `~/.agents/skills` |
| `gemini-cli` | Gemini CLI | `stdio` / `http` MCP + `SessionStart` hook | Auto-materialized to `~/.gemini/skills` |
| `opencode` | OpenCode | `stdio` (`local`) / `http` (`remote`) MCP | Auto-materialized to `~/.config/opencode/skills` |
| `hermes` | Hermes Agent | `stdio` / `http` MCP + `pre_llm_call` hook & approval sync | Auto-materialized to `~/.hermes/skills` |
| `cinlan-harness` | Cinlan Harness | Structured YAML marker block integration | Auto-materialized to `~/.cinlan-harness/skills` |
| `dsh` | DSH | Structured YAML marker block integration | Auto-materialized to `~/.dsh/skills` |
| `generic` | Any Standard MCP Host | `ck setup --host generic --agent <team>/<name>` prints standard config | Configured per host capability |

---

## 13 Isomorphic MCP Tools

Every tool behaves identically across `ck mcp` (local stdio) and `POST /mcp` (Streamable HTTP):

| Category | Tool Name | Purpose |
| --- | --- | --- |
| **Retrieval & QA** | `knowledge_search` | Hybrid lexical + vector search with two-stage NL reranking; supports `types` / `tags` / `soft_or` and surfaces `superseded_by` & `contradicts_count` graph signals |
| | `knowledge_open` | Fetch full content and attached file manifest by asset ID (and optional historical version), recording authentic open heat |
| | `knowledge_ask` | Grounded RAG synthesis over hybrid recall + 1-hop knowledge-graph neighbors, returning answers with `[1][2]` citations |
| | `knowledge_history` | Inspect committed version history of any readable asset |
| **Capture & Evolution** | `knowledge_save` | Create a private memory (idempotent semantic dedup) or submit a new revision against `base_version` |
| | `knowledge_session_report` | Batch-report 1–5 atomic candidate takeaways into personal inbox drafts while accumulating cross-session corroboration |
| | `knowledge_extract` | Server-side LLM extraction turning raw transcripts or debugging logs into structured inbox drafts (with PII & similarity warnings) |
| | `knowledge_feedback` | Rate assets `helpful` / `outdated` / `wrong`, directly driving retrieval ranking and evolutionary salience |
| **Sharing & Governance** | `knowledge_share` | Request promotion of a private asset to team visibility (direct publish or review ticket per team policy) |
| | `knowledge_link` | Query, create, or delete directed knowledge-graph edges (`supersedes` / `contradicts` / `depends_on` / `derived_from` / `relates_to`) |
| | `knowledge_forget` | Archive a personal private memory in the active team (immediately removed from search and new loadouts) |
| | `knowledge_restore` | Restore an archived personal memory |
| | `knowledge_status` | Self-check connectivity, identity/team/agent, loadout provenance, skill cache parity, pending reviews, and active `key_scopes` |

---

## `ck` CLI Reference

```bash
# Identity & diagnostics
ck login --hub <url> [--no-verify]
ck doctor [--host <host>]
ck --version

# Host wiring & local skill materialization
ck setup --host <host> --agent <team>/<name> [--transport stdio|http] [--rules] [--write]
ck skills sync --host <host> --agent <team>/<name>

# Runtime MCP server & lifecycle hooks
ck mcp --host <host> --agent <team>/<name> [--baseline brief|full]
ck hook session-start --host <host> --agent <team>/<name>
ck hook prompt-recall --host <host> --agent <team>/<name> [--prompt <text>]
ck hook session-end --host <host> --agent <team>/<name> [--file <transcript-path>]

# Bulk import Markdown directory / Wiki runbooks (Frontmatter parsing + --share + incremental --update)
ck import --docs <dir> --team <slug> [--type memory|wiki] [--layer atom|core|profile] [--tags a,b] [--share] [--dry-run] [--update]

# Recursively bulk import multi-file skill trees (SKILL.md + attached scripts/templates, up to 600 files/skill)
ck import --skills <dir> --team <slug> [--tags a,b] [--share] [--yes] [--dry-run] [--update]

# Bulk import existing local host skills (SKILL.md)
ck import --source <host> [--team <slug>] [--workspace <dir>] [--share] [--yes] [--dry-run] [--update]

# External vector sync, mental-model reflection & raw RPC debugging
ck embeddings sync --url <base> --model <model> [--api-key <key>] [--team <slug>] [--dry-run]
ck reflect --team <slug> --url <base> --model <model> [--api-key <key>] [--dry-run]
ck rpc <domain/action> '<json-body>'
```

---

## Security, Governance & Day-2 Operations

- **Least-Privilege Key Scopes & Zero-Downtime Rotation**: Issue keys restricted to subsets of `read`, `write`, `mcp`, and `admin` (e.g., `["read", "mcp"]` for read-only agents); atomically issue a replacement key with identical scopes and revoke the old one via `user-key/rotate`; only SHA-256 digests are persisted in SQLite.
- **Leak-Proof Append-Only Audit**: The `audit` table is strictly append-only, with kernel-level guards blocking any field name carrying body text, file bytes, secrets, or tokens; filter and export logs as **CSV (UTF-8 BOM)** or **JSON** from the console.
- **Signed Async Event Webhooks**: Subscribe HTTP/HTTPS endpoints to `review.pending`, `evolution.reflect`, and `system.error` events with `X-CK-Signature` (HMAC-SHA256) verification and isolated timeouts that never block primary writes.
- **Live Online Maintenance**: Trigger `system/backup` (`VACUUM INTO` consistent hot snapshots with automatic retention pruning), `system/integrity` (full-DB active version hash & FTS index verification), and `system/compact` (orphan vector chunk cleanup, stale rejected-draft pruning, and `VACUUM + PRAGMA optimize` space reclamation) directly from the console.

---

## Monorepo Structure & Quality Gates

```text
cinlan-knowledge/
  packages/
    sdk/       @cinlan/knowledge-sdk    RPC contract types, entity schemas, envelope & error enums
    core/      @cinlan/knowledge-core   Zero-HTTP domain kernel (ACL, loadout, hybrid search, graph, evolution, audit)
    mcp/       @cinlan/knowledge-mcp    13 isomorphic MCP tool definitions & instructions renderer
    hub/       @cinlan/knowledge-hub    HTTP server, /mcp endpoint, cognitive scheduler, hot config, Webhooks & static panel
    cli/       @cinlan/knowledge-cli    ck CLI (setup, doctor, hooks, skill sync, docs & skill importers)
    panel/     @cinlan/knowledge-panel  Web Console (React 19 + TDesign + Three.js 3D Spiral Nebula)
  agents/      8 host descriptors (host.json) & configuration templates
  scripts/     Standalone ck.tgz bundler, memory intelligence benchmark & isolated E2E suites
  docs/        Architecture blueprint, data model, API specification & operational SOPs
```

### Local Build & Verification Suite

```bash
pnpm build          # Full workspace topological build
pnpm typecheck      # Strict TypeScript check across all 6 packages
pnpm test           # Unit test suite (ACL matrix, leak prevention, MCP parity, evolution, importers & hooks)
pnpm eval:memory    # Memory intelligence benchmark (cross-lingual Recall@5, auto-loadout invariants, feedback safety)
pnpm e2e            # Isolated backend lifecycle E2E (loadout, review gates & key revocation)
pnpm e2e:panel      # Headless browser console 11-flow E2E + 320px–1920px zero-overflow responsive audit
pnpm pack:ck        # Bundle standalone dist/ck.tgz client package
```

---

## Documentation Index

- [docs/blueprint.md](docs/blueprint.md) — Architectural invariants, layer boundaries, and non-negotiable guardrails
- [docs/architecture.md](docs/architecture.md) — Component topology, primary data flows, runtime channels, and deployment model
- [docs/hosts.md](docs/hosts.md) — Host adapter matrix, A0–A3 integration tiers, and guide for adding new hosts
- [docs/loadout.md](docs/loadout.md) — Loadout resolution algorithm, budget enforcement, tiered compaction, and Skill materialization
- [docs/data-model.md](docs/data-model.md) — SQLite schema, visibility ACL matrix, version state machine, and review policies
- [docs/api.md](docs/api.md) — HTTP RPC and `/mcp` protocol contract, error codes, and request payloads
- [docs/install.md](docs/install.md) — Production deployment, Systemd service setup, backup/restore, and troubleshooting
- [docs/sop.md](docs/sop.md) — Engineering release gates and daily team knowledge governance SOPs
- [docs/decisions.md](docs/decisions.md) — Architectural decision records (ADRs) and design trade-offs
- [docs/comparison.md](docs/comparison.md) — System positioning, capability boundaries, and evolution roadmap
