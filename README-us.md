<div align="center">

<img src="./packages/panel/public/cinlan-mark.png" width="76" height="76" alt="Cinlan Memory" />

# Cinlan Memory Hub

**Autonomous Cognitive Cloud Brain & Long-Term Memory OS for Agents and Engineering Swarms**

<p>
  <a href="https://github.com/lianyorker/cinlan-knowledge/releases/tag/v3.2.0"><img src="https://img.shields.io/badge/Release-v3.2.0-2563EB?style=flat-square" alt="Release v3.2.0" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/License-MIT-0D9488?style=flat-square" alt="MIT License" /></a>
  <a href="https://nodejs.org"><img src="https://img.shields.io/badge/Node.js-%E2%89%A524-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js >= 24" /></a>
  <a href="#5-platform-native-support--horizontal-clustering"><img src="https://img.shields.io/badge/Platforms-Linux%20%7C%20macOS%20%7C%20Windows-0284C7?style=flat-square" alt="5 Platforms" /></a>
  <a href="#18-isomorphic-mcp-tools"><img src="https://img.shields.io/badge/MCP-18%20Tools%20stdio%20%26%20HTTP-6E56CF?style=flat-square" alt="18 Isomorphic MCP Tools" /></a>
  <a href="#reproducible-accuracy--performance-benchmarks"><img src="https://img.shields.io/badge/60--Case%20Accuracy-93.3%25-10B981?style=flat-square" alt="93.3% Accuracy" /></a>
</p>

[简体中文](./README.md) · **English** · [Official Homepage (`site/`)](https://lianyorker.github.io/cinlan-knowledge/) · [GitHub Releases](https://github.com/lianyorker/cinlan-knowledge/releases)

</div>

---

## Why Cinlan Memory?

Most agent memory layers stop at **passive retrieval** — dumping snippets into a vector table and pulling top-k chunks when prompted. Across long-running engineering projects, multi-agent swarms, and unfamiliar problem spaces, agents need a cognitive system that **governs knowledge safely, resolves contradictions over time, and autonomously synthesizes strategies you haven't thought to ask for yet**.

**Cinlan Memory Hub v3.2** unifies long-term memory, active context compilation, and a closed-loop self-evolving autonomous brain:

- **Autonomous Thinking Engine v3.0**: Captures domain-agnostic task reasoning traces (`Trajectory`) → abstracts transferable strategy trees (`Decision Model`) → dreams blind-spot alternative approaches and verification steps offline (`Hypothesis`) → proactively compiles them into future sessions and promotes validated hypotheses into verified experience memories.
- **4-Way Parallel Retrieval + Knowledge Graph + Bilingual Temporal Engine**: Fuses **FTS5 BM25 + dense vector KNN (`sqlite-vec` / `pgvector`) + 2-hop entity & 1-hop semantic link traversal + bilingual natural-language temporal windowing**, with `supersedes` demotion and utility feedback — enforcing `ACCESSIBLE_SQL` RBAC on every hop.
- **Zero-Dependency Embedded Mode → Enterprise Multi-Node HA Cluster**: Start in 10 seconds with a single Node.js process and one SQLite WAL file (**168 MB RSS** at 5,000 vectorized assets), or scale horizontally with **Nginx LB + Multi-Hub + PostgreSQL 17 (`pgvector` HNSW) + zero-dependency TCP Redis 7 Pub/Sub SSE bus**.
- **Enterprise Governance & Memory Guard**: Four-tier visibility (`private / restricted / team / agent`), approval gates, real-time PII & prompt-injection scanning, XML frame-escape sanitization, and append-only metadata audit trails.

---

## Reproducible Accuracy & Performance Benchmarks

Every figure below is produced locally and deterministically on isolated databases — **zero cloud cherry-picking, zero fabricated numbers**. Reproduce in one command:

```bash
pnpm bench:accuracy   # 60-case × 6-category long-horizon accuracy benchmark
pnpm bench:perf       # 1k & 5k vectorized asset throughput, latency & footprint
pnpm eval:memory      # 4-pillar cognitive regression gate
```

<p align="center">
  <img src="./docs/assets/benchmark-accuracy.svg" alt="Cinlan Memory v3.0 Accuracy Benchmark" width="100%" />
</p>

| Evaluation Category (60 Long-Horizon Cases) | Cinlan v3.0 4-Way Engine | Pure FTS5 Baseline | Key Engine Capability |
|---|---:|---:|---|
| 1. Single-Session Fact Recall (R@5) | **100.0%** (10/10) | 100.0% (10/10) | BM25 + title/tag field weighting |
| 2. Multi-Session 2-Hop Entity Synthesis (R@5) | **80.0%** (8/10) | 80.0% (8/10) | Entity graph + 1-hop `asset_link` expansion |
| 3. Temporal Window Reasoning (Top-1) | **100.0%** (10/10) | 40.0% (4/10) | Temporal phrase stripping + `occurred_at` boost |
| 4. Knowledge Update & Superseding (Top-1) | **100.0%** (10/10) | 0.0% (0/10) | `supersedes` edge demotion + utility feedback |
| 5. Zero-API Cross-Lingual Semantic Recall (R@5) | **80.0%** (8/10) | 0.0% (0/10) | Built-in bilingual vectors + RRF reranking |
| 6. Privacy Isolation, Expiration & Guard Defense | **100.0%** (10/10) | 0.0% (0/10) | `ACCESSIBLE_SQL` + TTL + XML frame escape |
| **Overall Score** | **93.3% (56/60)** | **36.7% (22/60)** | **+56.6% absolute gain (100% offline)** |

<p align="center">
  <img src="./docs/assets/benchmark-latency.svg" alt="Cinlan Memory v3.0 Latency and Footprint" width="100%" />
</p>

| Corpus Scale (FTS5 + `sqlite-vec` + Entity Graph) | Write Throughput | 4-Way Search p50 / p95 / p99 | `context/compile` p50 / p95 | Process RSS | SQLite DB Size |
|---:|---:|---:|---:|---:|---:|
| **1,000 assets** | **392 ops/s** | **10.99 / 14.21 / 18.76 ms** | **0.67 / 0.87 ms** | **130.4 MB** | **4.64 MB** |
| **5,000 assets** | **233 ops/s** | **44.36 / 51.72 / 57.45 ms** | **1.60 / 2.52 ms** | **168.4 MB** | **21.43 MB** |

---

## Autonomous Thinking & Self-Evolution Engine v3.2

Domain-agnostic by design — never hardcoded to a single vertical:

```text
  ┌──────────────────────────┐     ┌────────────────────────────────┐
  │ 1. Reasoning Trajectory  │────▶│ 2. Abstract Decision Model     │
  │ Goal · Precond · Outcome │     │ Preconditions → Branches → Anti│
  └──────────────────────────┘     └──────────────┬─────────────────┘
                                                  │  brain/dream (LLM or deterministic fallback)
                                                  ▼
  ┌──────────────────────────┐     ┌────────────────────────────────┐
  │ 4. Validation → Memory   │◀────│ 3. Dreamed Hypotheses          │
  │ Validated → Auto-Promote │     │ Unprompted Paths B/C + Verify  │
  └──────────────────────────┘     └──────────────┬─────────────────┘
                                                  ▼
             Proactive context/compile Injection + SSE / Webhook Broadcast
```

- **Strict Privacy Boundary & Strategy Self-Evolution**: `brain/dream` cleanly separates personal dreaming (`personal=true`, owner's private traces → private decision models & hypotheses) from team dreaming (`personal=false`, admin-only, ingests **only** `visibility = 'team'` rows — zero private leakage). New trajectories update branch win-rates & Bayesian confidence automatically, low-win-rate strategies are pruned by natural selection, and cross-domain structural archetypes enable analogical transfer to unfamiliar tasks.
- **7-Phase Autonomous Sleep Loop & Verification Claim Protocol**: Scheduled sleep consolidation automatically runs auto-tagging, mental-model reflection, embeddings, semantic graph linking, dirty Living Page refresh, isolated personal/team dreaming, and experience-to-skill distillation with webhook digests; Agents can claim open hypotheses with a lease (`hypothesis/claim`) for isolated verification and report outcomes back.
- **Zero-Prompt Ingestion Across All Hosts**: Combines `ck hook prompt-recall` (backed by `context/compile`), `ck hook session-end` (one-pass drafts + trajectories + implicit feedback + hypothesis verdicts), `ck watch` (local session watcher for pure-MCP hosts), and server-side implicit reuse feedback.
- **Works Offline or LLM-Powered**: Automatically falls back to deterministic heuristic induction when no external LLM is configured, and upgrades seamlessly with any OpenAI-compatible LLM (with 3-stage tolerant JSON repair).

---

## 5-Platform Native Support & Horizontal Clustering

| Platform / Architecture | `ck` CLI (Pure JS, Zero Native Deps) | Hub Server (Node ≥ 24 + `sqlite-vec`) | CI Verified |
|---|:---:|:---:|:---:|
| **Linux (x86_64)** | Native | Native (bundled `sqlite-vec`) | `ubuntu-latest` |
| **Linux (ARM64 / aarch64)** | Native | Native (bundled `sqlite-vec`) | `ubuntu-24.04-arm` |
| **macOS (Apple Silicon / arm64)** | Native | Native (bundled `sqlite-vec`) | `macos-14` |
| **macOS (Intel / x86_64)** | Native | Native (bundled `sqlite-vec`) | `macos-13` |
| **Windows (x86_64)** | Native | Native (bundled `sqlite-vec`) | `windows-latest` |
| **Docker Multi-Arch** | Bundled `/dl/ck.tgz` | `linux/amd64` & `linux/arm64` | Buildx CI |

| Dimension | Embedded Single-Node (Default) | Enterprise Multi-Node HA Cluster |
|---|---|---|
| **Storage Engine** | SQLite WAL + FTS5 + `sqlite-vec` (1 file) | PostgreSQL 17 + `pgvector` HNSW + `pg_trgm` (`PostgresStorageAdapter`) |
| **Event Bus** | In-process SSE event stream | Zero-dep TCP **Redis 7 RESP2 Pub/Sub** (cross-node fan-out + echo suppression) |
| **Load Balancing** | Single node / reverse proxy | Nginx `least_conn` + zero-buffering SSE & Streamable HTTP MCP |
| **Quick Launch** | `node packages/hub/lib/bin.js serve` | `docker compose -f docker-compose.cluster.yml up -d --build` |
| **Privacy Guarantee** | Strict RBAC per query | `visibility === "private"` events **never cross the shared Redis bus** |

---

## Quickstart

### 1. Client Setup in 3 Minutes (Any OS)

```bash
npm install -g https://<your-hub-domain>/dl/ck.tgz
ck login --hub https://<your-hub-domain>
ck bind --team <team-slug>
ck import --git . --team <team-slug> --bootstrap-pages
ck watch --team <team-slug> --once --dry-run
```

### 2. Single-Node Server (Node.js ≥ 24, pnpm 10.33.0)

```bash
pnpm install && pnpm pack:ck
node packages/hub/lib/bin.js bootstrap --config ./knowledge.config.json --name admin --display-name "Admin"
mkdir -p ./data/dl && cp ./dist/ck.tgz ./data/dl/ck.tgz
node packages/hub/lib/bin.js serve --config ./knowledge.config.json
```

### 3. Multi-Node HA Cluster (Docker Compose)

```bash
export CK_PG_PASSWORD="change_to_a_strong_secret"
docker compose -f docker-compose.cluster.yml up -d --build
```

### 4. Drop-In TypeScript SDK (`wrapOpenAI`, Fail-Open)

```ts
import OpenAI from "openai";
import { CinlanBrainClient, wrapOpenAI } from "@cinlan/knowledge-sdk";

const brain = new CinlanBrainClient({
  hubUrl: "https://<your-hub-domain>",
  apiKey: process.env.CK_USER_KEY!,
  team: "engineering",
  scope: "project:core-api",
});

const openai = wrapOpenAI(new OpenAI(), brain);
```

---

## 18 Isomorphic MCP Tools

Both local stdio (`ck mcp`) and remote Streamable HTTP (`POST /mcp`) expose the exact same **18 tools**:

| Group | Tools | Purpose |
|---|---|---|
| **Retrieval & Reflect (4)** | `knowledge_search` · `knowledge_open` · `knowledge_history` · `knowledge_ask` | 4-way retrieval, pinned version read, history & multi-step Agentic Reflect Q&A |
| **Ingestion & Guard (4)** | `knowledge_save` · `knowledge_forget` · `knowledge_restore` · `knowledge_extract` | Guarded memory writes, soft-forget/restore & strategy-based transcript extraction |
| **Governance & Graph (5)** | `knowledge_share` · `knowledge_status` · `knowledge_feedback` · `knowledge_link` · `knowledge_session_report` | Visibility review gate, loadout status, utility feedback, knowledge graph links & telemetry |
| **Pages & Compiler (2)** | `knowledge_pages` · `knowledge_compile_context` | Standing-query Living Pages & budgeted `<cinlan_brain>` context compilation |
| **Autonomous Thinking (3)** | `knowledge_record_trajectory` · `knowledge_hypotheses` · `knowledge_dream` | Record traces & evolve strategy win-rates, claim/resolve/promote hypotheses & run Dream cycles |

---

## Console & Standalone Official Homepage

- **Standalone Homepage (`site/`)**: Decoupled static marketing & quickstart site (deployable free to GitHub Pages / Cloudflare Pages) featuring a draggable 4D cognitive graph, live benchmark charts, autonomous thinking pipeline, and copyable quickstart snippets.
- **`/panel/space`**: Interactive 3D spiral galaxy memory map & loadout budget preview.
- **`/panel/brain`**: Cognitive Brain Console (Living Pages, Entity Graph, Autonomous Thinking, Trends & Skill Distillation).
- **`/panel/assets`**: Asset library + Graph Conflicts & Supersedes governance.
- **`/panel/audit`**: Audit & Logs (operation audit trail with quick filters + SA-only LLM Requests).
- **`/panel/evolution`**: Models & Evolution (Models & Vectors · Schedule & Alerts · Sandbox & Ops).

---

## Security & License

- **Security Hardening**: Constant-time `timingSafeEqual` key verification, scoped API keys, SSRF egress protection, Memory Guard PII & prompt-injection detection, XML boundary escaping, and append-only audit logs.
- **License**: Released under the [MIT License](./LICENSE).
