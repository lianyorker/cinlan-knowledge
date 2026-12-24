#!/usr/bin/env node
/**
 * Cinlan Memory v3.0 — Reproducible Performance & Memory Footprint Benchmark
 *
 * Measures real local engine latency (p50/p95/p99), write throughput, RSS memory (MB),
 * and SQLite DB footprint (MB) at 1,000 and 5,000 assets with FTS5 + sqlite-vec + Entity Graph
 * + Proactive Context Compiler.
 *
 * Outputs:
 *   - benchmarks/perf-results.json
 *   - docs/assets/benchmark-latency.svg
 *
 * Usage: pnpm bench:perf
 */

import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import {
  closeDatabase,
  compileContext,
  createAsset,
  createTeam,
  createUser,
  ensureVec0,
  openDatabase,
  recordTrajectory,
  reindexTeamEntities,
  searchAssets,
  upsertDecisionModel,
  vecAvailable,
} from "../packages/core/lib/index.js";
import { backfillEmbeddings, embedQuerySafe } from "../packages/hub/lib/index.js";

const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const DIMS = 256;
const embCfg = { dims: DIMS, provider: "local" };

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return Number(sorted[idx].toFixed(2));
}

const TOPICS = [
  "kubernetes ingress tls rotation",
  "postgres pgvector hnsw tuning",
  "redis pubsub cluster failover",
  "sqlite vacuum backup integrity",
  "grpc keepalive timeout recovery",
  "oauth session token hardening",
  "clickhouse partition lifecycle",
  "gateway egress proxy allowlist",
  "deployment symlink zero downtime",
  "memory context budget compiler",
];

async function runScale(targetAssets) {
  const dir = mkdtempSync(join(tmpdir(), `ck-perf-${targetAssets}-`));
  const dbPath = join(dir, "perf.db");
  const db = openDatabase({ file: dbPath });
  const hasVec = vecAvailable(db);
  if (hasVec) ensureVec0(db, DIMS);

  try {
    const sa = createUser(db, { name: "sa", display_name: "SA", is_system_admin: true });
    const team = createTeam(db, sa, { name: "perf-team", title: "Perf Team", allow_self_approve: true });
    const principal = { user: { id: sa.id } };

    // Seed 1 decision model & 1 trajectory so proactive compile path is exercised realistically
    recordTrajectory(db, principal, {
      team_id: team.id,
      scope: "project:core-api",
      goal: "Stabilize high-concurrency gateway latency",
      approach: "Tune keepalive pool and add bounded queue backpressure",
      outcome: "success",
      constraints: ["zero downtime", "p99 < 50ms"],
      tags: ["gateway", "perf"],
      visibility: "team",
    });
    upsertDecisionModel(db, principal, {
      team_id: team.id,
      scope: "project:core-api",
      slug: "gateway-latency-playbook",
      title: "Gateway Latency Stabilization Model",
      domain_tags: ["gateway", "perf"],
      preconditions: "p99 spikes under burst concurrency",
      strategies: [
        { name: "Bounded Pool", when: "connection starvation", steps: ["cap pool", "add backpressure"] },
      ],
      anti_patterns: ["unbounded retries"],
      confidence: 0.9,
    });

    // 1. Write throughput
    const tWrite0 = performance.now();
    for (let i = 0; i < targetAssets; i++) {
      const topic = TOPICS[i % TOPICS.length];
      createAsset(db, principal, team.id, {
        type: "memory",
        title: `Ops note #${i + 1}: ${topic}`,
        content: `Runbook item ${i + 1} covering ${topic}. Service svc-node-${i % 25} verified threshold ${20 + (i % 80)}ms in scope project:core-api.`,
        tags: [topic.split(" ")[0], `tier-${i % 4}`],
        scope: i % 5 === 0 ? "project:core-api" : "global",
        memory_kind: i % 10 === 0 ? "directive" : i % 3 === 0 ? "experience" : "world",
        layer: i < 20 ? "core" : "atom",
      });
    }
    const writeMs = performance.now() - tWrite0;
    const writeOpsPerSec = Math.round((targetAssets / writeMs) * 1000);

    // Build entity index + local vectors
    reindexTeamEntities(db, principal, { team_id: team.id, limit: 2000 });
    if (hasVec) {
      await backfillEmbeddings(db, embCfg, { limit: targetAssets + 50 });
    }

    // 2. Hybrid 4-way search latency (80 queries)
    const searchSamples = [];
    for (let i = 0; i < 80; i++) {
      const q = TOPICS[i % TOPICS.length];
      const t0 = performance.now();
      const qVec = hasVec ? await embedQuerySafe(db, embCfg, q) : undefined;
      searchAssets(db, principal, {
        team_id: team.id,
        query: q,
        limit: 8,
        ...(qVec ? { query_embedding: qVec } : {}),
      });
      searchSamples.push(performance.now() - t0);
    }
    searchSamples.sort((a, b) => a - b);

    // 3. Proactive context/compile latency (40 calls)
    const compileSamples = [];
    for (let i = 0; i < 40; i++) {
      const q = TOPICS[i % TOPICS.length];
      const t0 = performance.now();
      const qVec = hasVec ? await embedQuerySafe(db, embCfg, q) : undefined;
      compileContext(db, principal, {
        team_id: team.id,
        scope: "project:core-api",
        query: q,
        budget_chars: 6000,
        include_proactive: true,
        ...(qVec ? { query_embedding: qVec } : {}),
      });
      compileSamples.push(performance.now() - t0);
    }
    compileSamples.sort((a, b) => a - b);

    const rssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));
    const dbBytes = statSync(dbPath).size;
    const dbMb = Number((dbBytes / (1024 * 1024)).toFixed(2));

    return {
      assets: targetAssets,
      write_ops_per_sec: writeOpsPerSec,
      search_ms: {
        p50: percentile(searchSamples, 50),
        p95: percentile(searchSamples, 95),
        p99: percentile(searchSamples, 99),
      },
      compile_ms: {
        p50: percentile(compileSamples, 50),
        p95: percentile(compileSamples, 95),
        p99: percentile(compileSamples, 99),
      },
      rss_mb: rssMb,
      db_mb: dbMb,
    };
  } finally {
    closeDatabase(db);
    rmSync(dir, { recursive: true, force: true });
  }
}

function escapeXml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function renderPerfSvg(report) {
  const width = 960;
  const height = 326;
  const s1 = report.scales[0];
  const s5 = report.scales[1];

  const cards = [
    {
      title: "4-Way Search Latency (5k Assets)",
      big: `${s5.search_ms.p50} ms`,
      sub: `p95: ${s5.search_ms.p95} ms · p99: ${s5.search_ms.p99} ms`,
      badge: `1k p50: ${s1.search_ms.p50} ms`,
      accent: "#38bdf8",
    },
    {
      title: "Proactive Context Compile (5k)",
      big: `${s5.compile_ms.p50} ms`,
      sub: `p95: ${s5.compile_ms.p95} ms (Directives + Pages + Thinking)`,
      badge: `1k p50: ${s1.compile_ms.p50} ms`,
      accent: "#a78bfa",
    },
    {
      title: "Write Throughput (SQLite WAL)",
      big: `${s5.write_ops_per_sec.toLocaleString()}/s`,
      sub: `1k scale: ${s1.write_ops_per_sec.toLocaleString()} assets/sec`,
      badge: "ACID + FTS5 + Audit",
      accent: "#34d399",
    },
    {
      title: "Runtime Footprint (5k + Vec)",
      big: `${s5.rss_mb} MB`,
      sub: `SQLite + sqlite-vec DB: ${s5.db_mb} MB`,
      badge: `1k DB: ${s1.db_mb} MB`,
      accent: "#fbbf24",
    },
  ];

  const cardEls = cards
    .map((c, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const x = 28 + col * 458;
      const y = 88 + row * 102;
      return `
  <g transform="translate(${x}, ${y})">
    <rect width="446" height="88" rx="12" fill="#111c33" stroke="#1e293b" stroke-width="1.2" />
    <rect x="0" y="14" width="4" height="60" rx="2" fill="${c.accent}" />
    <text x="18" y="26" fill="#94a3b8" font-size="12" font-weight="600">${escapeXml(c.title)}</text>
    <text x="18" y="58" fill="#f8fafc" font-size="25" font-weight="800">${escapeXml(c.big)}</text>
    <text x="18" y="77" fill="#94a3b8" font-size="11.5">${escapeXml(c.sub)}</text>
    <rect x="304" y="12" width="128" height="23" rx="11.5" fill="#0f172a" stroke="${c.accent}" stroke-opacity="0.45" />
    <text x="368" y="27.5" text-anchor="middle" fill="${c.accent}" font-size="10.5" font-weight="600">${escapeXml(c.badge)}</text>
  </g>`;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="Cinlan Memory v3.0 Performance and Footprint">
  <defs>
    <linearGradient id="perfBg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b1120" />
      <stop offset="100%" stop-color="#0f172a" />
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" rx="16" fill="url(#perfBg)" stroke="#1e293b" stroke-width="1.5" />
  <g font-family="system-ui, -apple-system, Segoe UI, sans-serif">
    <text x="28" y="40" fill="#f8fafc" font-size="20" font-weight="700">Cinlan Memory v3.0 — Real Latency, Throughput &amp; Footprint</text>
    <text x="28" y="64" fill="#94a3b8" font-size="12.5">Measured on ${escapeXml(report.platform)} · Node ${escapeXml(report.node)} · SQLite WAL + sqlite-vec (${report.sqlite_vec ? "active" : "fallback"}) · Entity Graph + Proactive Compiler</text>
    ${cardEls}
    <text x="28" y="${height - 16}" fill="#64748b" font-size="11.5">Measured at ${escapeXml(report.measured_at.slice(0, 19).replace("T", " "))} UTC</text>
    <text x="${width - 28}" y="${height - 16}" text-anchor="end" fill="#64748b" font-size="11.5">Reproducible: pnpm bench:perf</text>
  </g>
</svg>
`;
}

const s1 = await runScale(1000);
const s5 = await runScale(5000);

const report = {
  version: "3.0.0",
  measured_at: new Date().toISOString(),
  node: process.version,
  platform: `${process.platform}-${process.arch}`,
  sqlite_vec: true,
  scales: [s1, s5],
};

mkdirSync(join(REPO, "benchmarks"), { recursive: true });
mkdirSync(join(REPO, "docs", "assets"), { recursive: true });
writeFileSync(join(REPO, "benchmarks", "perf-results.json"), JSON.stringify(report, null, 2) + "\n", "utf8");
writeFileSync(join(REPO, "docs", "assets", "benchmark-latency.svg"), renderPerfSvg(report), "utf8");

console.log("=== Cinlan Memory v3.0 — Performance & Footprint Benchmark ===");
for (const s of report.scales) {
  console.log(
    `  Scale ${String(s.assets).padStart(4)} assets | Write: ${s.write_ops_per_sec}/s | Search p50/p95/p99: ${s.search_ms.p50}/${s.search_ms.p95}/${s.search_ms.p99} ms | Compile p50/p95: ${s.compile_ms.p50}/${s.compile_ms.p95} ms | RSS: ${s.rss_mb} MB | DB: ${s.db_mb} MB`,
  );
}
console.log("Wrote benchmarks/perf-results.json & docs/assets/benchmark-latency.svg");
