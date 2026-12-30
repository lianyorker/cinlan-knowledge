# Changelog

All notable changes to **Cinlan Memory Hub (`cinlan-knowledge`)** are documented in this file.

## [3.2.0] - 2026-12-30

Full **Autonomous Self-Evolution Closed Loop**, **Strategy Win-Rate Self-Training**, **Hypothesis Verification Claim Protocol**, **Cross-Domain Analogical Retrieval**, **`ck watch` Local Session Watcher**, and **Hub Auth Hardening** (Schema v10, zero-downtime migrations `0009` & `0010`).

### Autonomous Self-Evolution Closed Loop
- **Strategy Win-Rate Self-Evolution & Private Decision Isolation (Migration `0009`)**: Added `visibility` (`private` | `team`), `success_count`, `failure_count`, and `version` to `decision_model` (mirrored in `PostgresStorageAdapter`). Every new `trajectory/record` automatically updates matching decision models and strategy branch win/loss counts, calibrates Beta-Binomial Bayesian confidence, and merges failure constraints into `anti_patterns` — strictly preventing `private` trajectories from mutating `team` models.
- **Hypothesis Verification Claim Lease (Migration `0010`)**: Added `verification_spec`, `claimed_by`, `claimed_at`, and `claim_expires_at` to `hypothesis`, plus `hypothesis/claim` RPC, MCP `knowledge_hypotheses(action="claim")`, and Console **"Claim / 认领验真"** action so Agents or isolated verification workers can lock leases without duplicate experiments and resolve validated/rejected outcomes.
- **Natural Selection Pruning & 10-Archetype Analogical Retrieval**: `pruneFailingDecisionModels` automatically supersedes repeatedly failing low-win-rate strategies with audit trails; `matchProactiveIntelligence` fuses lexical overlap with 10 domain-agnostic structural problem archetypes so proven strategies transfer across unfamiliar projects with zero literal word overlap.
- **One-Pass Session Auto-Evolution + 3-Stage Tolerant JSON Repair**: Upgraded `session/extract` (`ck hook session-end`) to simultaneously distill private drafts, record a private reasoning trajectory, log implicit utility feedback for referenced memories, and verify matching open hypotheses in a single LLM round-trip. Added `parseLlmJsonObject` state-machine repair (control chars / raw newlines, trailing commas, unescaped inner quotes) across `cognitive.ts`, `brain.ts`, and `dreaming.ts`.
- **7-Phase Autonomous Sleep Consolidation & Digest**: `runConsolidation` (`evolution/consolidate` + 12h scheduler) now runs asynchronously (`async: true` + 3s `evolution/consolidate-status` polling to prevent reverse-proxy 502 timeouts) across all 7 phases: `auto_tag` → `auto_reflect` → `embed` → `auto_link` → `living_pages` → `dream` (isolated team & personal modes with strategy mutation & hypothesis dedup) → `skill_distill`, emitting readable `digest_markdown` webhook summaries.
- **Implicit Feedback, Superseded Archiving & Duplicate Draft Triage**: `evolutionTick` now records implicit `helpful` feedback for multi-day reused memories and `outdated` for superseded items, auto-archives superseded private items past `superseded_archive_after_days` (default `7`, `0` to disable, protecting team/pinned/edited assets), and archives >24h near-duplicate private drafts (`>= 0.85` similarity). Also expanded draft evidence matching (`实证` / `实测` / `已验证` / `verified`) across both titles and bodies while excluding negations.

### CLI, Console UX & Official Homepage
- **Pre-Prompt Active Context Compiler (`ck hook prompt-recall`)**: Upgraded from `asset/search` to `context/compile` (with proactive budget floor + automatic fallback to `asset/search` for older hubs), delivering Directives, Living Pages, Decision Models (with version & win-rate), and Open Hypotheses on every turn.
- **Local Session Watcher (`ck watch`)**: New CLI subcommand for pure-MCP hosts without native `SessionEnd` hooks — auto-discovers settled local session transcripts, deduplicates via `~/.cinlan-knowledge/watch-state.json`, and feeds `session/extract` (`--once`, `--dry-run`, `--dir`, `--interval`).
- **Synced Console Guide & UI Polish**: Updated `/panel/guide` to document all 18 isomorphic MCP tools, `context/compile` hooks, `ck watch`, and autonomous vs human-review boundaries; added version/visibility/win-rate badges & Claim button to `/panel/brain`, localized `MemoryLayer` labels across all pages, fixed conflict/log toolbar padding, and upgraded standalone `site/` with zero-dep WebGL2 spiral galaxy and smooth frosted-glass capsule header.

### Security Hardening
- **Per-IP Auth Failure Rate Limiter & Generic 401s**: Added bounded `AuthFailureLimiter` (30 failures / 60s window) across `/api/v1/*`, `/mcp`, `/api/v1/events`, and `/dl/*` with loopback-only forwarded IP parsing (`clientIpOf`); normalized unauthenticated 401 error messages to generic `"unauthorized"` externally (detailed reason logged server-side only); set `cache-control: no-store` on SSE streams; built internal `/mcp` Request URL from configured listen host/port instead of untrusted `Host` header.

## [3.0.1] - 2026-12-24

Console UX reorganization, standalone official homepage extraction, SVG benchmark fixes, and MIT license update.

### License & Benchmark Charts
- **License Update**: Switched repository and all 6 workspace packages from Apache-2.0 to **MIT License** (`LICENSE`, `packages/*/package.json`, `README.md`, `README-us.md`, `site/`).
- **SVG Benchmark Chart Fixes**: Escaped XML `&` in `docs/assets/benchmark-latency.svg` (`aria-label`) to fix strict XML rendering, and widened `docs/assets/benchmark-accuracy.svg` to `960px` with clean spacing to eliminate title/badge and label/bar overlaps.

### Console Layout Reorganization & Alignment
- **Sidebar Icon Alignment**: Unified `.ck-nav-link > .t-icon` and `.ck-nav-link > svg` to `17px` with zero extra margins so `lucide-react` icons align pixel-perfectly with TDesign icons in expanded, collapsed, and mobile drawer views.
- **3-Group Semantic Navigation** (100% existing `/panel/*` routes preserved):
  - **Workspace**: `Memory Space` · `Cognitive Brain` · `Search & Ask` · `Inbox` · `Agent Loadout`
  - **Collaboration & Assets**: `Assets` · `Reviews` · `Teams` · `Access Control`
  - **System & Observability** (admin-only): `Usage` · `Audit & Logs` · `Models & Evolution`
- **Page De-duplication & Tab Cleanup**:
  - `Brain`: Reordered tabs to `Living Pages` · `Entity Graph` · `Autonomous Thinking` · `Trends & Skill Distillation`, with `?tab=` deep-linking.
  - `Inbox`: Focused on personal queues (`Personal Drafts` · `Draft Conflicts` · `My Requests`); removed duplicate nested Team Reviews (unified at `/panel/reviews`).
  - `Assets`: Added `All Assets` / `Graph Conflicts & Supersedes` tabs, relocating `supersedes / contradicts` governance out of SA-only settings.
  - `Audit & Logs`: Upgraded to 2 tabs — `Operation Audit Trail` (with quick category pills: `All` / `Evolution & Models` / `Access & Reviews` / `Asset Changes`) and SA-only `LLM Request Logs`.
  - `Models & Evolution`: Replaced the 11-screen vertical scroll page and right-side floating rail with 3 clean tabs — `Models & Vectors` · `Schedule & Alerts` · `Sandbox & Ops`.

### Standalone Official Homepage (`site/`)
- Extracted the interactive official homepage from `packages/panel` into a decoupled static Vite project under **`site/`** (zero backend dependency, SEO-friendly metadata), removing `Home.tsx` / `home.css` / `/home` coupling from Hub & Console.
- Added `.github/workflows/pages.yml` to automatically build and deploy `site/` to GitHub Pages.

## [3.0.0] - 2026-12-24

Major release introducing the **Domain-Agnostic Autonomous Thinking Brain**, **Enterprise Multi-Node HA Clustering (PostgreSQL 17 `pgvector` + zero-dependency TCP Redis 7 Pub/Sub)**, **5-Platform Native CI & Multi-Arch Docker**, **Reproducible Accuracy & Latency Benchmarks**, and an **Interactive Official Homepage (`/home`)** (Schema v8, zero-downtime migration preserving 100% existing asset hashes).

### Autonomous Thinking Brain (Phase A)
- **Schema v8 (`trajectory`, `decision_model`, `hypothesis`)**: Domain-agnostic capture of task goals, preconditions, attempted approaches, outcomes (`success | failure | partial`), lessons, and observed constraints — never hardcoded to any single vertical.
- **Background Autonomous Dreaming (`brain/dream`)**: Synthesizes abstract Decision Models (`preconditions → strategy branches → anti-patterns`) and cross-domain blind-spot Hypotheses (`suggested_paths` + `verification`) offline, with both LLM-powered and deterministic zero-LLM heuristic modes. Strictly isolates `personal=true` (private traces → private hypotheses) from team mode (`personal=false`, admin-only, `visibility = 'team'` inputs only).
- **Proactive Context Compiler & Feedback Promotion**: `context/compile` dynamically injects matched `<decision_models>` and `<proactive_hypotheses>` with XML frame-escape neutralization; `hypothesis/resolve` (`validated` + `promote_memory: true`) automatically promotes proven hypotheses into verified `experience` memories and broadcasts via SSE + `brain.hypothesis` webhook.
- **18 Isomorphic MCP Tools & Autonomous Thinking Console**: Added `knowledge_record_trajectory`, `knowledge_hypotheses`, and `knowledge_dream` to both stdio (`ck mcp`) and Streamable HTTP (`POST /mcp`); added 4th tab **"Autonomous Thinking" / "自主思考与假设"** in `/panel/brain`.
- **4-Way Retrieval Upgrades**: Added temporal phrase stripping + 2.1× in-window ranking boost, 1-hop `asset_link` graph expansion (`relates_to | depends_on | derived_from`, strictly RBAC-guarded), and finer-grained bilingual local embedding concept clusters.

### 5-Platform Native Delivery & Multi-Node HA Cluster (Phase B)
- **PostgreSQL 17 `pgvector` Adapter (`PostgresStorageAdapter`)**: Full Schema v8 DDL (`buildPostgresSchemaSql`) with `pgvector` HNSW cosine indexes and `pg_trgm` full-text indexes.
- **Zero-Dependency TCP Redis 7 RESP2 Pub/Sub Bus (`RedisClusterBus`)**: Cross-node real-time SSE fan-out with `origin_node` echo suppression and strict privacy invariant (`visibility === "private"` events never cross the shared bus), plus read-only `cluster/status` telemetry.
- **Multi-Arch Docker & HA Compose + 5-Platform CI**: Added multi-stage `Dockerfile` (`linux/amd64`, `linux/arm64`), `docker-compose.cluster.yml` + `deploy/nginx-cluster.conf` (2x Hub + Nginx LB with SSE zero-buffering + PG17 + Redis 7), `.github/workflows/ci.yml` (Linux x86_64/ARM64, macOS arm64/x86_64, Windows x86_64), and `.github/workflows/docker.yml`.

### Reproducible Benchmarks & Interactive Official Homepage (Phase C & D)
- **60-Case Long-Horizon Accuracy Benchmark (`pnpm bench:accuracy`)**: Measured **93.3% (56/60)** for Cinlan v3.0 4-Way Engine vs **36.7% (22/60)** Pure FTS5 baseline (100% single-session, 80% 2-hop entity/graph, 100% temporal reasoning, 100% supersedes update, 80% zero-API cross-lingual, 100% privacy/expiration/guard defense), generating `docs/assets/benchmark-accuracy.svg`.
- **Performance & Footprint Benchmark (`pnpm bench:perf`)**: Measured 1k assets (`10.99 ms` search p50, `0.67 ms` compile p50, `392 writes/s`, `130.4 MB` RSS, `4.64 MB` DB) and 5k assets (`44.36 ms` search p50, `1.60 ms` compile p50, `233 writes/s`, `168.4 MB` RSS, `21.43 MB` DB), generating `docs/assets/benchmark-latency.svg`.
- **Interactive Official Homepage (`/home` & `/panel/home`)**: Public no-login landing page featuring a draggable 4D cognitive memory graph canvas, live benchmark charts, autonomous thinking pipeline, 5-platform & HA cluster architecture, copyable quickstart tabs, and bilingual zh/en + dark/light support, alongside upgraded `README.md` & `README-us.md`.

## [2.0.0] - 2026-12-23

Major release evolving **Cinlan Memory Hub** from a governed Memory & Skill Hub into a full **Cognitive Cloud Brain OS** for super-agents and multi-agent engineering swarms (Schema v7, zero-downtime migration preserving 100% existing asset hashes).

### Cognitive Engine & Retrieval
- **Project Scope, Epistemic Kinds & Dual Timestamps (Schema v7)**: Every asset supports project-level isolation (`scope: "global" | "project:<slug>"`), epistemic classification (`directive | world | experience | observation`), and dual event/ingestion timestamps (`occurred_at` vs `created_at`).
- **High-Signal Entity Graph & 4-Way Parallel Recall**: Deterministic bilingual entity extraction (capped at 16 entities/asset to eliminate edge explosion) powering 4-way retrieval in `asset/search` — **FTS5 lexical + `sqlite-vec` dense vector + 2-hop entity graph activation + bilingual natural-language temporal parsing** (`last 7 days`, `上周`, `2026-12`, explicit `since`/`until`), with strict `ACCESSIBLE_SQL` enforcement at every hop.
- **Standing-Query Living Pages (`page/*`)**: Evergreen structured documentation views (`component-map`, `conventions`, `key-decisions`, `initiatives`, or custom queries) that auto-mark dirty on new writes, refresh strictly from team-visible sources with ACL-filtered `based_on` citations, and gracefully fall back to extractive synthesis when offline.
- **Multi-Step Agentic Reflect (`asset/ask` with `budget: low | medium | high`)**: Autonomous multi-round evidence gathering, entity-graph expansion, and LLM follow-up sub-queries returning full `reasoning_steps` and `entities_consulted`.

### Super-Agent Runtime, Security & Observability
- **Active Context Compiler (`context/compile`)**: Dynamically allocates context budget across Directives + Living Pages + 4-way Task Recall + Skill Routing with XML frame-escape sanitization — solving static loadout budget overflow.
- **Experience → Skill Auto-Distillation (`evolution/distill-skills`)**: Clusters repeated operational experiences into executable `SKILL.md` **private drafts** in the user's Inbox (never auto-published).
- **Swarm Real-Time Shared Blackboard (`GET /api/v1/events`)**: Authenticated SSE event stream enforcing `read` scope, Origin allowlist, per-key (5) & global (100) anti-DoS caps, and per-subscriber team & `canRead` asset ACL filtering.
- **Memory Guard (`guard/scan`) & Full Observability (`cognitive/llm-logs`, `cognitive/trends`, `cognitive/test-extract`)**: Deterministic PII/secret + Prompt Injection scanner, secret-redacted LLM telemetry log, daily ingestion & epistemic trends, and a zero-write Retain Strategy & Guard Sandbox (`concise | exhaustive | verbatim | git`).
- **Universal Zero-Dependency SDK (`CinlanBrainClient` & `wrapOpenAI`) + Pluggable `StorageBackend`**: Drop-in memory injection & SSE subscription for any non-MCP custom agent, plus clean `SqliteStorageBackend` adapter abstraction.
- **15 Isomorphic MCP Tools & Git Cold-Start (`ck import --git`)**: Added `knowledge_compile_context` and `knowledge_pages`, upgraded `knowledge_search`/`save`/`ask`/`extract` with scope, epistemic, temporal, budget, and strategy parameters; added safe shell-free `ck import --git <repo> --bootstrap-pages` and automatic Git scope detection in CLI hooks.
- **Bilingual Web Console (`/panel/brain`)**: New **Cognitive Brain** workspace (Living Pages editor/viewer, Entity Graph explorer + detail drawer, Ingestion Trends SVG chart, Experience→Skill distiller), upgraded Search (scope/epistemic/time filters + Reflect budget & reasoning trace), and upgraded Evolution console (LLM Requests table + Retain & Guard Sandbox).

### White-Box Security Audit Fixes
- Verified end-to-end adversarial test suite (`packages/hub/test/security-whitebox.test.ts`): two-sided `ACCESSIBLE_SQL` enforcement on graph link trends, archived-agent rejection in `context/compile` and SSE streams, `cinlan_brain` XML frame-breakout neutralization, strict tenant isolation on SSE without admin bypass, and automatic secret redaction in `llm_log`.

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
